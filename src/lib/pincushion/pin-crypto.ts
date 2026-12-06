import {
  PINCUSHION_SCHEMA_VERSION,
  type EncryptedPinRecord,
  type MemoryPin,
  type PinSensitivityClass,
} from "./types.ts";
import {
  fromBase64,
  sealVault,
  toBase64,
  unsealVault,
  type ChartKeypair,
  type ChartPublicKey,
  type HollowCenterVault,
} from "../vault/hollow-center-vault.ts";

const MVMK_BYTE_LENGTH = 32;
const AES_GCM_NONCE_BYTES = 12;

const VALID_SENSITIVITIES: ReadonlySet<string> = new Set<PinSensitivityClass>([
  "vault-only-never-prompt",
  "core-timeline",
  "explicit-approve",
]);

const te = new TextEncoder();
const td = new TextDecoder();

function asBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

function buildPinAad(
  memoryVaultId: string,
  pinId: string,
  schemaVersion: string,
): Uint8Array<ArrayBuffer> {
  return asBufferSource(
    te.encode(JSON.stringify([memoryVaultId, pinId, schemaVersion])),
  );
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function validateDecryptedMemoryPin(
  value: unknown,
  expectedPinId: string,
): MemoryPin {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      `Decrypted MemoryPin payload is not an object for record "${expectedPinId}".`,
    );
  }
  const candidate = value as Record<string, unknown>;

  if (typeof candidate.id !== "string" || candidate.id !== expectedPinId) {
    throw new Error(
      `Decrypted MemoryPin id mismatch for record "${expectedPinId}".`,
    );
  }
  if (
    typeof candidate.sensitivity !== "string" ||
    !VALID_SENSITIVITIES.has(candidate.sensitivity)
  ) {
    throw new Error(
      `Decrypted MemoryPin has invalid sensitivity "${String(candidate.sensitivity)}" for record "${expectedPinId}".`,
    );
  }
  if (typeof candidate.chapter !== "string") {
    throw new Error(
      `Decrypted MemoryPin has non-string chapter for record "${expectedPinId}".`,
    );
  }
  if (typeof candidate.anchorNote !== "string") {
    throw new Error(
      `Decrypted MemoryPin has non-string anchorNote for record "${expectedPinId}".`,
    );
  }
  if (typeof candidate.updatedAt !== "string") {
    throw new Error(
      `Decrypted MemoryPin has non-string updatedAt for record "${expectedPinId}".`,
    );
  }
  if (!isStringArray(candidate.aliases)) {
    throw new Error(
      `Decrypted MemoryPin has invalid aliases array for record "${expectedPinId}".`,
    );
  }
  if (!isStringArray(candidate.tags)) {
    throw new Error(
      `Decrypted MemoryPin has invalid tags array for record "${expectedPinId}".`,
    );
  }
  if (
    candidate.startDate !== undefined &&
    typeof candidate.startDate !== "string"
  ) {
    throw new Error(
      `Decrypted MemoryPin has non-string startDate for record "${expectedPinId}".`,
    );
  }
  if (
    candidate.endDate !== undefined &&
    typeof candidate.endDate !== "string"
  ) {
    throw new Error(
      `Decrypted MemoryPin has non-string endDate for record "${expectedPinId}".`,
    );
  }

  return candidate as unknown as MemoryPin;
}

async function importMvmkCryptoKey(raw32: Uint8Array): Promise<CryptoKey> {
  const buf = asBufferSource(raw32);
  try {
    return await globalThis.crypto.subtle.importKey(
      "raw",
      buf,
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    buf.fill(0);
  }
}

/**
 * In-memory Tier 1 Memory Vault Master Key (MVMK) session.
 *
 * Holds the 32-byte MVMK in RAM alongside a non-extractable Web Crypto AES-256-GCM
 * `CryptoKey` for fast per-pin authenticated encryption/decryption.
 * Call `dropRawKey()` once Layer 2 sealing is complete to minimize raw key residence,
 * and call `zeroize()` on lock/unmount to clear all key material from RAM.
 */
export class MvmkSession {
  private rawKey: Uint8Array | null;
  private cryptoKey: CryptoKey | null;
  private locked = false;

  private constructor(rawKey: Uint8Array, cryptoKey: CryptoKey) {
    this.rawKey = rawKey;
    this.cryptoKey = cryptoKey;
  }

  /** Generate a fresh 256-bit MVMK using CSPRNG. */
  static async createFresh(): Promise<MvmkSession> {
    const raw = new Uint8Array(MVMK_BYTE_LENGTH);
    globalThis.crypto.getRandomValues(raw);
    try {
      const cryptoKey = await importMvmkCryptoKey(raw);
      return new MvmkSession(raw, cryptoKey);
    } catch (err) {
      raw.fill(0);
      throw err;
    }
  }

  /**
   * Construct an active session from a 32-byte raw MVMK.
   * Makes an internal defensive copy so the caller may immediately zeroize `raw32`.
   */
  static async fromRawKey(raw32: Uint8Array): Promise<MvmkSession> {
    if (!(raw32 instanceof Uint8Array) || raw32.byteLength !== MVMK_BYTE_LENGTH) {
      throw new Error(
        `Invalid MVMK length: expected ${MVMK_BYTE_LENGTH} bytes, received ${raw32?.byteLength ?? 0}.`,
      );
    }
    const copy = new Uint8Array(MVMK_BYTE_LENGTH);
    copy.set(raw32);
    try {
      const cryptoKey = await importMvmkCryptoKey(copy);
      return new MvmkSession(copy, cryptoKey);
    } catch (err) {
      copy.fill(0);
      throw err;
    }
  }

  isLocked(): boolean {
    return this.locked || this.cryptoKey === null;
  }

  /**
   * Zeroize and clear the raw 32-byte MVMK copy while keeping the non-extractable
   * Web Crypto `CryptoKey` active for Layer 1 encrypt/decrypt operations.
   */
  dropRawKey(): void {
    if (this.rawKey !== null) {
      this.rawKey.fill(0);
      this.rawKey = null;
    }
  }

  /**
   * Return a defensive copy of the 32-byte MVMK.
   * Intended strictly for sealing into a Layer 2 Hollow Center Vault.
   * Callers MUST zeroize the returned buffer in a `finally` block.
   */
  exportRawBytesCopy(): Uint8Array {
    if (this.locked) {
      throw new Error("MvmkSession is locked; cannot export raw key bytes.");
    }
    if (this.rawKey === null) {
      throw new Error(
        "MvmkSession raw key has been dropped; cannot export raw key bytes.",
      );
    }
    const copy = new Uint8Array(MVMK_BYTE_LENGTH);
    copy.set(this.rawKey);
    return copy;
  }

  /**
   * Encrypt a single MemoryPin with AES-256-GCM, a fresh 12-byte random nonce,
   * and AAD = UTF8(JSON.stringify([memoryVaultId, pin.id, PINCUSHION_SCHEMA_VERSION])).
   */
  async encryptPin(
    memoryVaultId: string,
    pin: MemoryPin,
  ): Promise<EncryptedPinRecord> {
    if (this.locked || this.cryptoKey === null) {
      throw new Error("MvmkSession is locked; cannot encrypt pin.");
    }
    if (!memoryVaultId) {
      throw new Error("memoryVaultId must be a non-empty string.");
    }
    if (!pin.id) {
      throw new Error("pin.id must be a non-empty string.");
    }

    const nonce = new Uint8Array(AES_GCM_NONCE_BYTES);
    globalThis.crypto.getRandomValues(nonce);

    const aad = buildPinAad(memoryVaultId, pin.id, PINCUSHION_SCHEMA_VERSION);
    const encodedPlaintext = te.encode(JSON.stringify(pin));
    let plaintextBytes: Uint8Array<ArrayBuffer>;
    try {
      plaintextBytes = asBufferSource(encodedPlaintext);
    } finally {
      encodedPlaintext.fill(0);
    }

    try {
      const ciphertextBuf = await globalThis.crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv: asBufferSource(nonce),
          additionalData: aad,
        },
        this.cryptoKey,
        plaintextBytes,
      );

      return {
        pinId: pin.id,
        memoryVaultId,
        schemaVersion: PINCUSHION_SCHEMA_VERSION,
        nonceB64: toBase64(nonce),
        ciphertextB64: toBase64(new Uint8Array(ciphertextBuf)),
        updatedAt: pin.updatedAt,
      };
    } finally {
      plaintextBytes.fill(0);
    }
  }

  /**
   * Decrypt and authenticate an EncryptedPinRecord.
   * Verifies `schemaVersion`, recomputes AAD from `JSON.stringify([memoryVaultId, pinId, schemaVersion])`,
   * strictly validates the decrypted `MemoryPin` schema, and throws on any tamper or shape mismatch.
   */
  async decryptPin(record: EncryptedPinRecord): Promise<MemoryPin> {
    if (this.locked || this.cryptoKey === null) {
      throw new Error("MvmkSession is locked; cannot decrypt pin.");
    }
    if (record.schemaVersion !== PINCUSHION_SCHEMA_VERSION) {
      throw new Error(
        `Unsupported pincushion schemaVersion: "${String(record.schemaVersion)}".`,
      );
    }

    const nonce = fromBase64(record.nonceB64);
    if (nonce.byteLength !== AES_GCM_NONCE_BYTES) {
      throw new Error(
        `Invalid AES-GCM nonce length: expected ${AES_GCM_NONCE_BYTES} bytes, received ${nonce.byteLength}.`,
      );
    }

    const ciphertext = fromBase64(record.ciphertextB64);
    const aad = buildPinAad(
      record.memoryVaultId,
      record.pinId,
      record.schemaVersion,
    );

    const plaintextBuf = await globalThis.crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: asBufferSource(nonce),
        additionalData: aad,
      },
      this.cryptoKey,
      asBufferSource(ciphertext),
    );

    const plaintextBytes = new Uint8Array(plaintextBuf);
    try {
      const parsed: unknown = JSON.parse(td.decode(plaintextBytes));
      return validateDecryptedMemoryPin(parsed, record.pinId);
    } finally {
      plaintextBytes.fill(0);
    }
  }

  /** Best-effort RAM zeroization: wipes raw key bytes, clears CryptoKey reference, marks locked. */
  zeroize(): void {
    this.dropRawKey();
    this.cryptoKey = null;
    this.locked = true;
  }
}

/**
 * Layer 2 Hollow Center bridge: seals the session's 32-byte MVMK into a
 * post-quantum threshold `HollowCenterVault` recovery envelope.
 */
export async function sealMvmkToHollowVault(
  session: MvmkSession,
  chartPublicKeys: readonly ChartPublicKey[],
  signerKeypairs?: readonly ChartKeypair[],
  options?: { readonly dropRawKeyAfterSeal?: boolean },
): Promise<HollowCenterVault> {
  const rawCopy = session.exportRawBytesCopy();
  try {
    const sealed = await sealVault(
      rawCopy,
      chartPublicKeys,
      signerKeypairs ? { signers: signerKeypairs } : undefined,
    );
    if (options?.dropRawKeyAfterSeal) {
      session.dropRawKey();
    }
    return sealed;
  } finally {
    rawCopy.fill(0);
  }
}

/**
 * Layer 2 Hollow Center bridge: reconstructs the 32-byte MVMK from a threshold
 * quorum of Charts and opens a live `MvmkSession`.
 */
export async function unsealMvmkFromHollowVault(
  vault: HollowCenterVault,
  chartKeypairs: readonly ChartKeypair[],
): Promise<MvmkSession> {
  const unsealed = await unsealVault(vault, chartKeypairs);
  try {
    return await MvmkSession.fromRawKey(unsealed.plaintext);
  } finally {
    unsealed.plaintext.fill(0);
  }
}

/**
 * Clean, human-readable Markdown export of MemoryPins so users always own
 * a portable copy of their timeline outside the encrypted store.
 */
export function exportPinsToMarkdown(pins: readonly MemoryPin[]): string {
  const lines: string[] = [
    "# Mnemonic Pincushion Export",
    "",
    `Total pins: ${pins.length}`,
    "",
  ];

  if (pins.length === 0) {
    lines.push("_No memory pins recorded._", "");
    return lines.join("\n");
  }

  for (const pin of pins) {
    lines.push(`## ${pin.chapter}`);
    lines.push("");

    const dateRange =
      pin.startDate && pin.endDate
        ? `${pin.startDate} to ${pin.endDate}`
        : pin.startDate
          ? `From ${pin.startDate}`
          : pin.endDate
            ? `Until ${pin.endDate}`
            : null;

    if (dateRange) {
      lines.push(`- **Dates:** ${dateRange}`);
    }
    lines.push(`- **Sensitivity:** \`${pin.sensitivity}\``);
    if (pin.aliases.length > 0) {
      lines.push(`- **Aliases:** ${pin.aliases.join(", ")}`);
    }
    if (pin.tags.length > 0) {
      lines.push(`- **Tags:** ${pin.tags.map((t) => `#${t}`).join(" ")}`);
    }
    lines.push(`- **Pin ID:** \`${pin.id}\``);
    lines.push(`- **Updated:** ${pin.updatedAt}`);

    const note = pin.anchorNote.trim();
    if (note.length > 0) {
      lines.push("", note);
    }
    lines.push("");
  }

  return lines.join("\n");
}
