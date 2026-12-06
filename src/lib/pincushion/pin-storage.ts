import type { HollowCenterVault } from "../vault/hollow-center-vault.ts";
import type { EncryptedPinRecord } from "./types.ts";

const IDB_NAME = "mnemonic-pincushion-db";
const IDB_VERSION = 1;
const STORE_PINS = "pins";
const STORE_ENVELOPES = "envelopes";
const INDEX_PINS_BY_VAULT = "by_vault";

interface RecoveryEnvelopeRow {
  readonly memoryVaultId: string;
  readonly vault: HollowCenterVault;
}

/**
 * Persistence contract for encrypted Tier 1 pin records and Layer 2 Hollow Center
 * recovery envelopes. Implementations MUST NEVER persist plaintext MemoryPins or raw MVMK.
 */
export interface PinRecordStore {
  getAllRecords(memoryVaultId: string): Promise<EncryptedPinRecord[]>;
  putRecord(record: EncryptedPinRecord): Promise<void>;
  deleteRecord(memoryVaultId: string, pinId: string): Promise<void>;
  clearVault(memoryVaultId: string): Promise<void>;
  saveRecoveryEnvelope(
    memoryVaultId: string,
    vault: HollowCenterVault,
  ): Promise<void>;
  loadRecoveryEnvelope(
    memoryVaultId: string,
  ): Promise<HollowCenterVault | null>;
}

/**
 * Strip any extraneous properties so only the encrypted envelope fields are ever written.
 */
function sanitizeEncryptedRecord(record: EncryptedPinRecord): EncryptedPinRecord {
  return {
    pinId: record.pinId,
    memoryVaultId: record.memoryVaultId,
    schemaVersion: record.schemaVersion,
    nonceB64: record.nonceB64,
    ciphertextB64: record.ciphertextB64,
    updatedAt: record.updatedAt,
  };
}

/**
 * In-memory implementation of `PinRecordStore` for Node tests and non-IndexedDB environments.
 */
export class InMemoryPinStore implements PinRecordStore {
  private readonly vaults = new Map<string, Map<string, EncryptedPinRecord>>();
  private readonly envelopes = new Map<string, HollowCenterVault>();

  async getAllRecords(memoryVaultId: string): Promise<EncryptedPinRecord[]> {
    const bucket = this.vaults.get(memoryVaultId);
    if (!bucket) return [];
    return Array.from(bucket.values(), (rec) => sanitizeEncryptedRecord(rec));
  }

  async putRecord(record: EncryptedPinRecord): Promise<void> {
    let bucket = this.vaults.get(record.memoryVaultId);
    if (!bucket) {
      bucket = new Map<string, EncryptedPinRecord>();
      this.vaults.set(record.memoryVaultId, bucket);
    }
    bucket.set(record.pinId, sanitizeEncryptedRecord(record));
  }

  async deleteRecord(memoryVaultId: string, pinId: string): Promise<void> {
    const bucket = this.vaults.get(memoryVaultId);
    if (!bucket) return;
    bucket.delete(pinId);
    if (bucket.size === 0) {
      this.vaults.delete(memoryVaultId);
    }
  }

  async clearVault(memoryVaultId: string): Promise<void> {
    this.vaults.delete(memoryVaultId);
    this.envelopes.delete(memoryVaultId);
  }

  async saveRecoveryEnvelope(
    memoryVaultId: string,
    vault: HollowCenterVault,
  ): Promise<void> {
    this.envelopes.set(memoryVaultId, structuredClone(vault));
  }

  async loadRecoveryEnvelope(
    memoryVaultId: string,
  ): Promise<HollowCenterVault | null> {
    const found = this.envelopes.get(memoryVaultId);
    return found ? structuredClone(found) : null;
  }
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error("IndexedDB request failed."));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () =>
      reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });
}

/**
 * Browser IndexedDB implementation of `PinRecordStore`.
 * Database: "mnemonic-pincushion-db" (v1)
 * Object stores:
 *  - "pins" keyed by ["memoryVaultId", "pinId"] (ciphertext only)
 *  - "envelopes" keyed by "memoryVaultId" (HollowCenterVault recovery envelopes only)
 */
export class IndexedDbPinStore implements PinRecordStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    let settledWithError = false;
    const openPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const fail = (err: unknown) => {
        settledWithError = true;
        if (this.dbPromise === openPromise) {
          this.dbPromise = null;
        }
        reject(err);
      };

      if (typeof indexedDB === "undefined") {
        fail(new Error("IndexedDB is not available in this environment."));
        return;
      }

      let openReq: IDBOpenDBRequest;
      try {
        openReq = indexedDB.open(IDB_NAME, IDB_VERSION);
      } catch (err) {
        fail(err);
        return;
      }

      openReq.onupgradeneeded = () => {
        const db = openReq.result;
        if (!db.objectStoreNames.contains(STORE_PINS)) {
          const pinStore = db.createObjectStore(STORE_PINS, {
            keyPath: ["memoryVaultId", "pinId"],
          });
          pinStore.createIndex(INDEX_PINS_BY_VAULT, "memoryVaultId", {
            unique: false,
          });
        }
        if (!db.objectStoreNames.contains(STORE_ENVELOPES)) {
          db.createObjectStore(STORE_ENVELOPES, {
            keyPath: "memoryVaultId",
          });
        }
      };

      openReq.onsuccess = () => {
        const db = openReq.result;
        db.onclose = () => {
          if (this.dbPromise === openPromise) {
            this.dbPromise = null;
          }
        };
        db.onversionchange = () => {
          if (this.dbPromise === openPromise) {
            this.dbPromise = null;
          }
          db.close();
        };
        resolve(db);
      };

      openReq.onerror = () => {
        fail(openReq.error ?? new Error("Failed to open IndexedDB."));
      };

      openReq.onblocked = () => {
        fail(
          new Error(
            "IndexedDB open request was blocked by another connection.",
          ),
        );
      };
    });

    if (!settledWithError) {
      this.dbPromise = openPromise;
    }

    return openPromise;
  }

  async getAllRecords(memoryVaultId: string): Promise<EncryptedPinRecord[]> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PINS, "readonly");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_PINS);
    const index = store.index(INDEX_PINS_BY_VAULT);
    const [rows] = await Promise.all([
      requestToPromise(
        index.getAll(IDBKeyRange.only(memoryVaultId)) as IDBRequest<
          EncryptedPinRecord[]
        >,
      ),
      done,
    ]);
    return rows.map((rec) => sanitizeEncryptedRecord(rec));
  }

  async putRecord(record: EncryptedPinRecord): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PINS, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_PINS);
    store.put(sanitizeEncryptedRecord(record));
    await done;
  }

  async deleteRecord(memoryVaultId: string, pinId: string): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_PINS, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_PINS);
    store.delete([memoryVaultId, pinId]);
    await done;
  }

  async clearVault(memoryVaultId: string): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction([STORE_PINS, STORE_ENVELOPES], "readwrite");
    const done = transactionDone(tx);
    const pinStore = tx.objectStore(STORE_PINS);
    const index = pinStore.index(INDEX_PINS_BY_VAULT);
    const getAllKeysReq = index.getAllKeys(IDBKeyRange.only(memoryVaultId));
    getAllKeysReq.onsuccess = () => {
      for (const key of getAllKeysReq.result) {
        pinStore.delete(key);
      }
      tx.objectStore(STORE_ENVELOPES).delete(memoryVaultId);
    };
    await done;
  }

  async saveRecoveryEnvelope(
    memoryVaultId: string,
    vault: HollowCenterVault,
  ): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_ENVELOPES, "readwrite");
    const done = transactionDone(tx);
    const row: RecoveryEnvelopeRow = {
      memoryVaultId,
      vault: structuredClone(vault),
    };
    tx.objectStore(STORE_ENVELOPES).put(row);
    await done;
  }

  async loadRecoveryEnvelope(
    memoryVaultId: string,
  ): Promise<HollowCenterVault | null> {
    const db = await this.openDb();
    const tx = db.transaction(STORE_ENVELOPES, "readonly");
    const done = transactionDone(tx);
    const [row] = await Promise.all([
      requestToPromise(
        tx
          .objectStore(STORE_ENVELOPES)
          .get(memoryVaultId) as IDBRequest<RecoveryEnvelopeRow | undefined>,
      ),
      done,
    ]);
    return row ? structuredClone(row.vault) : null;
  }
}

/**
 * Returns `IndexedDbPinStore` in browser environments and `InMemoryPinStore` otherwise.
 */
export function createDefaultPinStore(): PinRecordStore {
  if (typeof indexedDB !== "undefined") {
    return new IndexedDbPinStore();
  }
  return new InMemoryPinStore();
}
