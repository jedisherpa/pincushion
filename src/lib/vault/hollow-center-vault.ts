import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import {
  combineShares,
  generateZeroConstantDeltas,
  refreshShares,
  splitSecret,
  type ShamirShare,
} from "./gf256-shamir.ts";

/**
 * Hollow Center Threshold Vault Prototype (hollow-center-v1)
 *
 * Uses standardized primitives:
 *   - Hybrid PQ Key Establishment: X25519 + NIST FIPS 203 ML-KEM-768
 *   - Hybrid PQ Audit Signatures: Ed25519 + NIST FIPS 204 ML-DSA-65
 *   - Authenticated Encryption: Web Crypto AES-256-GCM
 *   - Key Derivation & Hashing: Web Crypto HKDF-SHA256 & SHA-256
 *   - Threshold Splitting & Zero-Dealer Refresh: Exact Shamir over GF(2^8)
 *
 * NOTE: Using post-quantum primitives does not by itself prove whole-system
 * quantum resistance or implementation correctness; this is an un-audited prototype.
 */

export const VAULT_VERSION = "hollow-center-v1" as const;

export interface ChartPublicKey {
  readonly chartId: number;
  readonly label: string;
  readonly fingerprint: string;
  readonly x25519PublicKey: string; // base64 (32B)
  readonly mlkem768PublicKey: string; // base64 (1184B)
  readonly ed25519PublicKey: string; // base64 (32B)
  readonly mldsa65PublicKey: string; // base64 (1952B)
}

export interface ChartKeypair {
  readonly public: ChartPublicKey;
  readonly x25519SecretKey: string; // base64 (32B)
  readonly mlkem768SecretKey: string; // base64 (2400B)
  readonly ed25519SecretKey: string; // base64 (32B)
  readonly mldsa65SecretKey: string; // base64 (4032B)
}

export interface VaultPolicy {
  readonly thresholdK: number;
  readonly totalN: number;
  readonly epoch: number;
}

export interface WrappedChartSlot {
  readonly chartId: number;
  readonly label: string;
  readonly recipientFp: string;
  readonly ed25519PublicKey: string; // pinned signer key (base64, 32B)
  readonly mldsa65PublicKey: string; // pinned PQ signer key (base64, 1952B)
  readonly epoch: number;
  readonly x25519EphemeralPk: string; // base64 (32B)
  readonly mlkem768Ct: string; // base64 (1088B)
  readonly wrapNonce: string; // base64 (12B)
  readonly wrappedShare: string; // base64 (AES-256-GCM of 32B share || 16B salt + 16B tag)
  readonly shareCommitment: string; // hex SHA-256(aadHash || epoch || chartId || share || salt)
}

export interface AuditChainSignature {
  readonly chartId: number;
  readonly ed25519PublicKey: string; // base64 (32B)
  readonly signature: string; // base64 Ed25519 (64B)
  readonly mldsa65PublicKey: string; // base64 (1952B)
  readonly mldsa65Signature: string; // base64 ML-DSA-65 (3309B)
}

export interface AuditChainEntry {
  readonly index: number;
  readonly timestamp: string;
  readonly event: "VAULT_SEALED" | "EPOCH_REFRESH";
  readonly epoch: number;
  readonly prevHash: string; // hex ("00...00" for genesis)
  readonly eventHash: string; // hex SHA-256(canonical event body)
  readonly entryHash: string; // hex SHA-256(prevHash || epoch || eventHash)
  readonly signatures: readonly AuditChainSignature[];
}

export interface HollowCenterVault {
  readonly version: typeof VAULT_VERSION;
  readonly vaultId: string;
  readonly createdAt: string;
  readonly policy: VaultPolicy;
  /** Immutable AAD hash bound to payload AES-GCM (vaultId + thresholdK + totalN + version). */
  readonly payloadAadHash: string;
  /** Epoch-specific AAD hash bound to current wrapped shares & commitments. */
  readonly epochAadHash: string;
  readonly payload: {
    readonly cipher: "AES-256-GCM";
    readonly nonce: string; // base64 (12B)
    readonly ciphertext: string; // base64 (ct || 16B tag)
  };
  readonly charts: readonly WrappedChartSlot[];
  readonly auditChain: readonly AuditChainEntry[];
}

export interface UnsealResult {
  readonly plaintext: Uint8Array;
  readonly plaintextUtf8: string;
  readonly participatingChartIds: readonly number[];
  readonly elapsedMs: number;
}

export interface AuditVerificationResult {
  readonly valid: boolean;
  readonly checkedTransitions: number;
  readonly error?: string;
}

// ---------- Byte / Base64 / Hex Helpers (Isomorphic Browser + Node) ----------

const te = new TextEncoder();
const td = new TextDecoder();

export function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

export function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    s += bytes[i]!.toString(16).padStart(2, "0");
  }
  return s;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function asBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", asBufferSource(data));
  return new Uint8Array(digest);
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? te.encode(data) : data;
  return toHex(await sha256(bytes));
}

async function hkdfAesKey(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array): Promise<CryptoKey> {
  const baseKey = await globalThis.crypto.subtle.importKey(
    "raw",
    asBufferSource(ikm),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: asBufferSource(salt),
      info: asBufferSource(info),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function aesGcmEncrypt(
  keyOrRaw: CryptoKey | Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  const key =
    keyOrRaw instanceof Uint8Array
      ? await globalThis.crypto.subtle.importKey(
          "raw",
          asBufferSource(keyOrRaw),
          { name: "AES-GCM" },
          false,
          ["encrypt"],
        )
      : keyOrRaw;
  const ct = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv: asBufferSource(nonce), additionalData: asBufferSource(aad) },
    key,
    asBufferSource(plaintext),
  );
  return new Uint8Array(ct);
}

async function aesGcmDecrypt(
  keyOrRaw: CryptoKey | Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  const key =
    keyOrRaw instanceof Uint8Array
      ? await globalThis.crypto.subtle.importKey(
          "raw",
          asBufferSource(keyOrRaw),
          { name: "AES-GCM" },
          false,
          ["decrypt"],
        )
      : keyOrRaw;
  const pt = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: asBufferSource(nonce), additionalData: asBufferSource(aad) },
    key,
    asBufferSource(ciphertext),
  );
  return new Uint8Array(pt);
}

function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

function makeUuid(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return toHex(randomBytes(16));
}

// ---------- Key Generation (Hybrid X25519 + ML-KEM-768 + Ed25519 + ML-DSA-65) ----------

export async function generateChartKeypair(
  chartId: number,
  label: string,
): Promise<ChartKeypair> {
  const xKeys = x25519.keygen();
  const pqKeys = ml_kem768.keygen();
  const edKeys = ed25519.keygen();
  const dsaKeys = ml_dsa65.keygen();

  const fp = await sha256Hex(
    concatBytes(xKeys.publicKey, pqKeys.publicKey, edKeys.publicKey, dsaKeys.publicKey),
  );

  return {
    public: {
      chartId,
      label,
      fingerprint: fp.slice(0, 16),
      x25519PublicKey: toBase64(xKeys.publicKey),
      mlkem768PublicKey: toBase64(pqKeys.publicKey),
      ed25519PublicKey: toBase64(edKeys.publicKey),
      mldsa65PublicKey: toBase64(dsaKeys.publicKey),
    },
    x25519SecretKey: toBase64(xKeys.secretKey),
    mlkem768SecretKey: toBase64(pqKeys.secretKey),
    ed25519SecretKey: toBase64(edKeys.secretKey),
    mldsa65SecretKey: toBase64(dsaKeys.secretKey),
  };
}

// ---------- Hybrid PQ Share Wrapping & Unwrapping ----------

async function computeShareCommitment(
  epochAadHash: string,
  epoch: number,
  chartId: number,
  shareBytes: Uint8Array,
  salt: Uint8Array,
): Promise<string> {
  return sha256Hex(
    concatBytes(
      te.encode(`${epochAadHash}|${epoch}|${chartId}|`),
      shareBytes,
      salt,
    ),
  );
}

async function wrapShareForChart(
  chart: ChartPublicKey,
  shareBytes: Uint8Array,
  epochAadHash: string,
  epoch: number,
): Promise<WrappedChartSlot> {
  // 1. Ephemeral X25519 ECDH
  const eph = x25519.keygen();
  const recX25519Pk = fromBase64(chart.x25519PublicKey);
  const ssX25519 = x25519.getSharedSecret(eph.secretKey, recX25519Pk);

  // 2. Post-Quantum ML-KEM-768 Encapsulation
  const recPqPk = fromBase64(chart.mlkem768PublicKey);
  const { cipherText: pqCt, sharedSecret: ssPq } = ml_kem768.encapsulate(recPqPk);

  // 3. Combine hybrid shared secrets via HKDF-SHA256 bound to epochAadHash & chartId
  const ikm = concatBytes(ssX25519, ssPq);
  const hkdfSalt = te.encode(`${VAULT_VERSION}|${epochAadHash}`);
  const info = te.encode(`chart-wrap|${chart.chartId}|epoch-${epoch}|${chart.fingerprint}`);
  const wrapKey = await hkdfAesKey(ikm, hkdfSalt, info);

  const shareSalt = randomBytes(16);
  const commitment = await computeShareCommitment(
    epochAadHash,
    epoch,
    chart.chartId,
    shareBytes,
    shareSalt,
  );
  const wrapNonce = randomBytes(12);
  const wrapAad = te.encode(`${epochAadHash}|chart-${chart.chartId}|epoch-${epoch}`);
  const wrappedShare = await aesGcmEncrypt(
    wrapKey,
    wrapNonce,
    concatBytes(shareBytes, shareSalt),
    wrapAad,
  );

  // Zeroize ephemeral secrets
  eph.secretKey.fill(0);
  ssX25519.fill(0);
  ssPq.fill(0);
  ikm.fill(0);
  shareSalt.fill(0);

  return {
    chartId: chart.chartId,
    label: chart.label,
    recipientFp: chart.fingerprint,
    ed25519PublicKey: chart.ed25519PublicKey,
    mldsa65PublicKey: chart.mldsa65PublicKey,
    epoch,
    x25519EphemeralPk: toBase64(eph.publicKey),
    mlkem768Ct: toBase64(pqCt),
    wrapNonce: toBase64(wrapNonce),
    wrappedShare: toBase64(wrappedShare),
    shareCommitment: commitment,
  };
}

async function unwrapShareForChart(
  slot: WrappedChartSlot,
  keypair: ChartKeypair,
  epochAadHash: string,
  expectedEpoch: number,
  corruptShareForDemo = false,
): Promise<ShamirShare> {
  if (slot.epoch !== expectedEpoch) {
    throw new Error(
      `Epoch mismatch on Chart ${slot.chartId}: slot is epoch ${slot.epoch}, vault is epoch ${expectedEpoch} (mixed-epoch attack blocked).`,
    );
  }

  const skX25519 = fromBase64(keypair.x25519SecretKey);
  const ephPk = fromBase64(slot.x25519EphemeralPk);
  const ssX25519 = x25519.getSharedSecret(skX25519, ephPk);

  const skPq = fromBase64(keypair.mlkem768SecretKey);
  const pqCt = fromBase64(slot.mlkem768Ct);
  const ssPq = ml_kem768.decapsulate(pqCt, skPq);

  const ikm = concatBytes(ssX25519, ssPq);
  const hkdfSalt = te.encode(`${VAULT_VERSION}|${epochAadHash}`);
  const info = te.encode(
    `chart-wrap|${slot.chartId}|epoch-${expectedEpoch}|${keypair.public.fingerprint}`,
  );
  const wrapKey = await hkdfAesKey(ikm, hkdfSalt, info);
  const wrapAad = te.encode(`${epochAadHash}|chart-${slot.chartId}|epoch-${expectedEpoch}`);

  let raw: Uint8Array;
  try {
    raw = await aesGcmDecrypt(
      wrapKey,
      fromBase64(slot.wrapNonce),
      fromBase64(slot.wrappedShare),
      wrapAad,
    );
  } finally {
    skX25519.fill(0);
    skPq.fill(0);
    ssX25519.fill(0);
    ssPq.fill(0);
    ikm.fill(0);
  }

  if (raw.length !== 48) {
    raw.fill(0);
    throw new Error(`Invalid unwrapped share length on Chart ${slot.chartId}`);
  }

  const shareBytes = raw.slice(0, 32);
  const shareSalt = raw.slice(32, 48);
  raw.fill(0);

  if (corruptShareForDemo) {
    // Flip a bit to simulate a malicious/corrupted Chart (Čech cocycle defect δg ≠ 1)
    shareBytes[0] = (shareBytes[0]! ^ 0xff) & 0xff;
  }

  const actualCommitment = await computeShareCommitment(
    epochAadHash,
    expectedEpoch,
    slot.chartId,
    shareBytes,
    shareSalt,
  );
  shareSalt.fill(0);

  if (actualCommitment !== slot.shareCommitment) {
    shareBytes.fill(0);
    throw new Error(
      `Čech cocycle defect (δg ≠ 1) detected on Chart ${slot.chartId} (${slot.label}): share commitment mismatch — rejected before reconstruction.`,
    );
  }

  return { x: slot.chartId, y: shareBytes };
}

// ---------- Pairwise Local Audit Chain ----------

async function appendAuditEntry(
  prevHash: string,
  index: number,
  event: "VAULT_SEALED" | "EPOCH_REFRESH",
  epoch: number,
  eventCanonicalBody: string,
  signers: readonly ChartKeypair[],
): Promise<AuditChainEntry> {
  const timestamp = new Date().toISOString();
  const eventHash = await sha256Hex(`${event}|${epoch}|${timestamp}|${eventCanonicalBody}`);
  const entryHash = await sha256Hex(`${prevHash}|${epoch}|${eventHash}`);
  const msgBytes = te.encode(entryHash);

  const signatures: AuditChainSignature[] = signers.map((kp) => {
    const edSk = fromBase64(kp.ed25519SecretKey);
    const dsaSk = fromBase64(kp.mldsa65SecretKey);
    try {
      const edSig = ed25519.sign(msgBytes, edSk);
      const dsaSig = ml_dsa65.sign(msgBytes, dsaSk);
      return {
        chartId: kp.public.chartId,
        ed25519PublicKey: kp.public.ed25519PublicKey,
        signature: toBase64(edSig),
        mldsa65PublicKey: kp.public.mldsa65PublicKey,
        mldsa65Signature: toBase64(dsaSig),
      };
    } finally {
      edSk.fill(0);
      dsaSk.fill(0);
    }
  });

  return {
    index,
    timestamp,
    event,
    epoch,
    prevHash,
    eventHash,
    entryHash,
    signatures,
  };
}

export async function verifyAuditChain(
  vault: HollowCenterVault,
): Promise<AuditVerificationResult> {
  if (vault.auditChain.length === 0) {
    return { valid: false, checkedTransitions: 0, error: "Audit chain is empty" };
  }

  let expectedPrev = "0".repeat(64);
  for (let i = 0; i < vault.auditChain.length; i++) {
    const entry = vault.auditChain[i]!;
    if (entry.index !== i) {
      return { valid: false, checkedTransitions: i, error: `Non-sequential index at ${i}` };
    }
    if (entry.prevHash !== expectedPrev) {
      return {
        valid: false,
        checkedTransitions: i,
        error: `Broken pairwise link H_${i - 1} -> H_${i}`,
      };
    }
    const recomputed = await sha256Hex(
      `${entry.prevHash}|${entry.epoch}|${entry.eventHash}`,
    );
    if (recomputed !== entry.entryHash) {
      return {
        valid: false,
        checkedTransitions: i,
        error: `Entry hash tampered at index ${i}`,
      };
    }
    if (entry.signatures.length < vault.policy.thresholdK) {
      return {
        valid: false,
        checkedTransitions: i,
        error: `Insufficient quorum signatures at index ${i} (${entry.signatures.length} < ${vault.policy.thresholdK})`,
      };
    }
    const msgBytes = te.encode(entry.entryHash);
    const seenSigners = new Set<number>();
    for (const s of entry.signatures) {
      if (seenSigners.has(s.chartId)) {
        return { valid: false, checkedTransitions: i, error: `Duplicate signer Chart ${s.chartId}` };
      }
      seenSigners.add(s.chartId);
      const registered = vault.charts.find((c) => c.chartId === s.chartId);
      if (!registered) {
        return {
          valid: false,
          checkedTransitions: i,
          error: `Unregistered signer Chart ${s.chartId} at index ${i}`,
        };
      }
      if (
        s.ed25519PublicKey !== registered.ed25519PublicKey ||
        s.mldsa65PublicKey !== registered.mldsa65PublicKey
      ) {
        return {
          valid: false,
          checkedTransitions: i,
          error: `Rogue signing key substitution detected for Chart ${s.chartId} at index ${i}`,
        };
      }
      const edOk = ed25519.verify(
        fromBase64(s.signature),
        msgBytes,
        fromBase64(registered.ed25519PublicKey),
      );
      if (!edOk) {
        return {
          valid: false,
          checkedTransitions: i,
          error: `Invalid Ed25519 signature from Chart ${s.chartId} at index ${i}`,
        };
      }
      if (!s.mldsa65PublicKey || !s.mldsa65Signature) {
        return {
          valid: false,
          checkedTransitions: i,
          error: `Missing ML-DSA-65 signature from Chart ${s.chartId} at index ${i}`,
        };
      }
      const dsaOk = ml_dsa65.verify(
        fromBase64(s.mldsa65Signature),
        msgBytes,
        fromBase64(registered.mldsa65PublicKey),
      );
      if (!dsaOk) {
        return {
          valid: false,
          checkedTransitions: i,
          error: `Invalid ML-DSA-65 signature from Chart ${s.chartId} at index ${i}`,
        };
      }
    }
    expectedPrev = entry.entryHash;
  }

  return { valid: true, checkedTransitions: vault.auditChain.length };
}

// ---------- Public Vault Operations: Seal, Unseal, Proactive Refresh ----------

async function computePayloadAadHash(
  version: string,
  vaultId: string,
  thresholdK: number,
  totalN: number,
  chartSigners: readonly { chartId: number; recipientFp: string; ed25519PublicKey: string; mldsa65PublicKey: string }[],
): Promise<string> {
  const canonicalCharts = [...chartSigners]
    .sort((a, b) => a.chartId - b.chartId)
    .map((c) => `${c.chartId}:${c.recipientFp}:${c.ed25519PublicKey}:${c.mldsa65PublicKey}`)
    .join("|");
  return sha256Hex(`${version}|${vaultId}|k=${thresholdK}|n=${totalN}|${canonicalCharts}`);
}

export async function sealVault(
  plaintext: string | Uint8Array,
  charts: readonly ChartPublicKey[],
  options?: {
    thresholdK?: number;
    signers?: readonly ChartKeypair[];
  },
): Promise<HollowCenterVault> {
  const thresholdK = options?.thresholdK ?? 3;
  const totalN = charts.length;
  if (totalN < thresholdK || thresholdK < 2) {
    throw new Error(`Invalid quorum: thresholdK=${thresholdK}, totalN=${totalN}`);
  }

  const vaultId = makeUuid();
  const createdAt = new Date().toISOString();
  const epoch = 1;
  const policy: VaultPolicy = { thresholdK, totalN, epoch };

  const payloadAadHash = await computePayloadAadHash(
    VAULT_VERSION,
    vaultId,
    thresholdK,
    totalN,
    charts.map((c) => ({
      chartId: c.chartId,
      recipientFp: c.fingerprint,
      ed25519PublicKey: c.ed25519PublicKey,
      mldsa65PublicKey: c.mldsa65PublicKey,
    })),
  );
  const epochAadHash = await sha256Hex(`${payloadAadHash}|epoch=${epoch}`);

  const ptBytes = typeof plaintext === "string" ? te.encode(plaintext) : plaintext;
  const dek = randomBytes(32);
  const nonce = randomBytes(12);
  let shares: ShamirShare[] = [];

  try {
    const ciphertext = await aesGcmEncrypt(dek, nonce, ptBytes, te.encode(payloadAadHash));
    shares = splitSecret(dek, thresholdK, totalN);

    const wrappedCharts: WrappedChartSlot[] = [];
    for (let i = 0; i < totalN; i++) {
      const slot = await wrapShareForChart(charts[i]!, shares[i]!.y, epochAadHash, epoch);
      wrappedCharts.push(slot);
    }

    const auditChain: AuditChainEntry[] = options?.signers
      ? [
          await appendAuditEntry(
            "0".repeat(64),
            0,
            "VAULT_SEALED",
            epoch,
            `${vaultId}|${payloadAadHash}|${epochAadHash}`,
            options.signers,
          ),
        ]
      : [];

    return {
      version: VAULT_VERSION,
      vaultId,
      createdAt,
      policy,
      payloadAadHash,
      epochAadHash,
      payload: {
        cipher: "AES-256-GCM",
        nonce: toBase64(nonce),
        ciphertext: toBase64(ciphertext),
      },
      charts: wrappedCharts,
      auditChain,
    };
  } finally {
    // Best-effort memory clearing of DEK and raw Shamir shares
    dek.fill(0);
    for (const s of shares) s.y.fill(0);
  }
}

export async function unsealVault(
  vault: HollowCenterVault,
  participatingKeypairs: readonly ChartKeypair[],
  options?: { corruptChartId?: number },
): Promise<UnsealResult> {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();

  const uniqueKeypairs: ChartKeypair[] = [];
  const seenChartIds = new Set<number>();
  for (const kp of participatingKeypairs) {
    if (!seenChartIds.has(kp.public.chartId)) {
      seenChartIds.add(kp.public.chartId);
      uniqueKeypairs.push(kp);
    }
  }

  if (uniqueKeypairs.length < vault.policy.thresholdK) {
    throw new Error(
      `Hollow Center (⋀⁴ = ∅) enforced: received ${uniqueKeypairs.length} distinct of ${vault.policy.thresholdK} required Charts. No single Chart or minority subset can unseal.`,
    );
  }

  // Re-verify immutable payload AAD hash (binding policy + registered Chart signer keys)
  const expectedPayloadAad = await computePayloadAadHash(
    vault.version,
    vault.vaultId,
    vault.policy.thresholdK,
    vault.policy.totalN,
    vault.charts,
  );
  if (expectedPayloadAad !== vault.payloadAadHash) {
    throw new Error("Vault policy/AAD tamper detected before decryption.");
  }

  // Re-verify epoch AAD hash against current epoch
  const expectedEpochAad = await sha256Hex(`${vault.payloadAadHash}|epoch=${vault.policy.epoch}`);
  if (expectedEpochAad !== vault.epochAadHash) {
    throw new Error("Vault epoch AAD tamper detected before decryption.");
  }

  // Automatically verify pinned hybrid ML-DSA-65 + Ed25519 audit chain when present
  if (vault.auditChain.length > 0) {
    const audit = await verifyAuditChain(vault);
    if (!audit.valid) {
      throw new Error(`Audit chain verification failed before decryption: ${audit.error}`);
    }
  }

  const shares: ShamirShare[] = [];
  const participatingChartIds: number[] = [];
  let dek: Uint8Array | null = null;

  try {
    for (const kp of uniqueKeypairs.slice(0, vault.policy.thresholdK)) {
      const slot = vault.charts.find((c) => c.chartId === kp.public.chartId);
      if (!slot) {
        throw new Error(`Chart ${kp.public.chartId} is not part of this vault.`);
      }
      const share = await unwrapShareForChart(
        slot,
        kp,
        vault.epochAadHash,
        vault.policy.epoch,
        options?.corruptChartId === kp.public.chartId,
      );
      shares.push(share);
      participatingChartIds.push(kp.public.chartId);
    }

    dek = combineShares(shares);
    const plaintext = await aesGcmDecrypt(
      dek,
      fromBase64(vault.payload.nonce),
      fromBase64(vault.payload.ciphertext),
      te.encode(vault.payloadAadHash),
    );
    const elapsedMs = Number(
      ((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0).toFixed(2),
    );

    return {
      plaintext,
      plaintextUtf8: td.decode(plaintext),
      participatingChartIds,
      elapsedMs,
    };
  } finally {
    if (dek) dek.fill(0);
    for (const s of shares) s.y.fill(0);
  }
}

/**
 * Proactive Epoch Refresh ("Circulating Equilibrium" / Sweat Lodge Renewal):
 * Unwraps all N shares, adds a fresh random zero-constant polynomial Z(0)=0
 * WITHOUT reconstructing the DEK, re-wraps under fresh Hybrid PQ ciphertexts,
 * and appends a pairwise-signed EPOCH_REFRESH transition to the audit chain.
 */
export async function refreshVaultEpoch(
  vault: HollowCenterVault,
  allKeypairs: readonly ChartKeypair[],
): Promise<HollowCenterVault> {
  if (allKeypairs.length !== vault.policy.totalN) {
    throw new Error(`Proactive refresh requires all ${vault.policy.totalN} Charts.`);
  }

  const currentShares: ShamirShare[] = [];
  let refreshedShares: ShamirShare[] = [];

  try {
    for (const slot of vault.charts) {
      const kp = allKeypairs.find((k) => k.public.chartId === slot.chartId);
      if (!kp) throw new Error(`Missing keypair for Chart ${slot.chartId}`);
      currentShares.push(
        await unwrapShareForChart(slot, kp, vault.epochAadHash, vault.policy.epoch),
      );
    }

    // Zero-constant polynomial refresh: DEK is NEVER reconstructed!
    refreshedShares = refreshShares(currentShares, vault.policy.thresholdK);
    const nextEpoch = vault.policy.epoch + 1;
    const nextEpochAadHash = await sha256Hex(`${vault.payloadAadHash}|epoch=${nextEpoch}`);

    const nextCharts: WrappedChartSlot[] = [];
    for (let i = 0; i < vault.charts.length; i++) {
      const kp = allKeypairs.find((k) => k.public.chartId === refreshedShares[i]!.x)!;
      nextCharts.push(
        await wrapShareForChart(kp.public, refreshedShares[i]!.y, nextEpochAadHash, nextEpoch),
      );
    }

    const prevHash =
      vault.auditChain.length > 0
        ? vault.auditChain[vault.auditChain.length - 1]!.entryHash
        : "0".repeat(64);
    const nextEntry = await appendAuditEntry(
      prevHash,
      vault.auditChain.length,
      "EPOCH_REFRESH",
      nextEpoch,
      `${vault.vaultId}|epoch=${nextEpoch}|${nextEpochAadHash}`,
      allKeypairs,
    );

    return {
      ...vault,
      policy: { ...vault.policy, epoch: nextEpoch },
      epochAadHash: nextEpochAadHash,
      charts: nextCharts,
      auditChain: [...vault.auditChain, nextEntry],
    };
  } finally {
    for (const s of currentShares) s.y.fill(0);
    for (const s of refreshedShares) s.y.fill(0);
  }
}

// ---------- Encrypted Keyfiles at Rest (PBKDF2-SHA512 600k + AES-256-GCM) ----------

export const KEYFILE_VERSION = "hollow-center-keyfile-v1" as const;
const KEYFILE_PBKDF2_ITERATIONS = 600_000;

export interface EncryptedChartKeyfile {
  readonly version: typeof KEYFILE_VERSION;
  readonly kdf: "PBKDF2-SHA512";
  readonly iterations: number;
  readonly salt: string; // base64 (16B)
  readonly nonce: string; // base64 (12B)
  readonly public: ChartPublicKey;
  readonly ciphertext: string; // base64 AES-256-GCM of secret keys JSON
}

async function derivePassphraseKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const baseKey = await globalThis.crypto.subtle.importKey(
    "raw",
    asBufferSource(te.encode(passphrase)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-512",
      salt: asBufferSource(salt),
      iterations,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Encrypts a ChartKeypair at rest using PBKDF2-HMAC-SHA512 (600,000 iterations) + AES-256-GCM.
 */
export async function encryptChartKeypair(
  keypair: ChartKeypair,
  passphrase: string,
  iterations = KEYFILE_PBKDF2_ITERATIONS,
): Promise<EncryptedChartKeyfile> {
  if (!passphrase || passphrase.length < 8) {
    throw new Error("Passphrase must be at least 8 characters.");
  }
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const key = await derivePassphraseKey(passphrase, salt, iterations);
  const aad = te.encode(
    `${KEYFILE_VERSION}|${keypair.public.chartId}|${keypair.public.fingerprint}|${iterations}`,
  );
  const secretPayload = te.encode(
    JSON.stringify({
      x25519SecretKey: keypair.x25519SecretKey,
      mlkem768SecretKey: keypair.mlkem768SecretKey,
      ed25519SecretKey: keypair.ed25519SecretKey,
      mldsa65SecretKey: keypair.mldsa65SecretKey,
    }),
  );
  try {
    const ct = await aesGcmEncrypt(key, nonce, secretPayload, aad);
    return {
      version: KEYFILE_VERSION,
      kdf: "PBKDF2-SHA512",
      iterations,
      salt: toBase64(salt),
      nonce: toBase64(nonce),
      public: keypair.public,
      ciphertext: toBase64(ct),
    };
  } finally {
    secretPayload.fill(0);
  }
}

export async function decryptChartKeypair(
  encrypted: EncryptedChartKeyfile,
  passphrase: string,
): Promise<ChartKeypair> {
  if (encrypted.version !== KEYFILE_VERSION) {
    throw new Error(`Unsupported keyfile version: ${String(encrypted.version)}`);
  }
  const salt = fromBase64(encrypted.salt);
  const nonce = fromBase64(encrypted.nonce);
  const key = await derivePassphraseKey(passphrase, salt, encrypted.iterations);
  const aad = te.encode(
    `${KEYFILE_VERSION}|${encrypted.public.chartId}|${encrypted.public.fingerprint}|${encrypted.iterations}`,
  );
  const pt = await aesGcmDecrypt(key, nonce, fromBase64(encrypted.ciphertext), aad);
  try {
    const parsed = JSON.parse(td.decode(pt)) as {
      x25519SecretKey: string;
      mlkem768SecretKey: string;
      ed25519SecretKey: string;
      mldsa65SecretKey: string;
    };
    return {
      public: encrypted.public,
      x25519SecretKey: parsed.x25519SecretKey,
      mlkem768SecretKey: parsed.mlkem768SecretKey,
      ed25519SecretKey: parsed.ed25519SecretKey,
      mldsa65SecretKey: parsed.mldsa65SecretKey,
    };
  } finally {
    pt.fill(0);
  }
}

// ---------- True Distributed Zero-Dealer Proactive Refresh ----------

export interface EncryptedRefreshDelta {
  readonly fromChartId: number;
  readonly toChartId: number;
  readonly targetEpoch: number;
  readonly wrappedSlot: WrappedChartSlot;
}

/**
 * Step 1 (Run independently on Chart j's own device):
 * Generates a fresh local zero-constant polynomial Z_j(0) = 0 and encrypts
 * each peer's delta Z_j(i) to peer i's hybrid PQ public key.
 * No device ever sees another Chart's share.
 */
export async function createLocalRefreshDeltas(
  vault: HollowCenterVault,
  allPublicKeys: readonly ChartPublicKey[],
  fromChartId: number,
): Promise<EncryptedRefreshDelta[]> {
  const targetEpoch = vault.policy.epoch + 1;
  const deltaAad = await sha256Hex(
    `${vault.payloadAadHash}|distributed-delta|from=${fromChartId}|targetEpoch=${targetEpoch}`,
  );
  const deltas = generateZeroConstantDeltas(32, vault.policy.thresholdK, vault.policy.totalN);
  const out: EncryptedRefreshDelta[] = [];

  try {
    for (let i = 0; i < deltas.length; i++) {
      const targetPub = allPublicKeys.find((p) => p.chartId === deltas[i]!.x);
      if (!targetPub) throw new Error(`Missing public key for Chart ${deltas[i]!.x}`);
      const wrappedSlot = await wrapShareForChart(targetPub, deltas[i]!.y, deltaAad, targetEpoch);
      out.push({
        fromChartId,
        toChartId: targetPub.chartId,
        targetEpoch,
        wrappedSlot,
      });
    }
    return out;
  } finally {
    for (const d of deltas) d.y.fill(0);
  }
}

/**
 * Step 2 (Run independently on Chart i's own device):
 * Locally unwraps ONLY Chart i's own share and its N incoming encrypted deltas,
 * XOR-combines them in GF(2^8), and re-wraps ONLY Chart i's refreshed share for Epoch t+1.
 */
export async function applyLocalRefreshDeltas(
  vault: HollowCenterVault,
  myKeypair: ChartKeypair,
  incomingDeltasForMe: readonly EncryptedRefreshDelta[],
): Promise<WrappedChartSlot> {
  const myId = myKeypair.public.chartId;
  const targetEpoch = vault.policy.epoch + 1;
  if (incomingDeltasForMe.length !== vault.policy.totalN) {
    throw new Error(
      `Chart ${myId} expected ${vault.policy.totalN} incoming deltas, got ${incomingDeltasForMe.length}`,
    );
  }
  const myCurrentSlot = vault.charts.find((c) => c.chartId === myId);
  if (!myCurrentSlot) throw new Error(`Chart ${myId} not found in vault`);

  const myShare = await unwrapShareForChart(
    myCurrentSlot,
    myKeypair,
    vault.epochAadHash,
    vault.policy.epoch,
  );
  const updated = new Uint8Array(myShare.y);
  myShare.y.fill(0);

  try {
    const seenFrom = new Set<number>();
    for (const msg of incomingDeltasForMe) {
      if (msg.toChartId !== myId || msg.targetEpoch !== targetEpoch) {
        throw new Error(`Invalid refresh delta routing for Chart ${myId}`);
      }
      if (seenFrom.has(msg.fromChartId)) {
        throw new Error(`Duplicate refresh delta from Chart ${msg.fromChartId}`);
      }
      seenFrom.add(msg.fromChartId);
      const deltaAad = await sha256Hex(
        `${vault.payloadAadHash}|distributed-delta|from=${msg.fromChartId}|targetEpoch=${targetEpoch}`,
      );
      const deltaShare = await unwrapShareForChart(
        msg.wrappedSlot,
        myKeypair,
        deltaAad,
        targetEpoch,
      );
      for (let b = 0; b < updated.length; b++) {
        updated[b] = (updated[b]! ^ deltaShare.y[b]!) & 0xff;
      }
      deltaShare.y.fill(0);
    }

    const nextEpochAadHash = await sha256Hex(`${vault.payloadAadHash}|epoch=${targetEpoch}`);
    return await wrapShareForChart(myKeypair.public, updated, nextEpochAadHash, targetEpoch);
  } finally {
    updated.fill(0);
  }
}

/**
 * Step 3: Assembles the independently refreshed Chart slots into the Epoch t+1 vault
 * and appends the pairwise-signed EPOCH_REFRESH transition.
 */
export async function finalizeDistributedRefresh(
  vault: HollowCenterVault,
  refreshedSlots: readonly WrappedChartSlot[],
  signers: readonly ChartKeypair[],
): Promise<HollowCenterVault> {
  const nextEpoch = vault.policy.epoch + 1;
  if (refreshedSlots.length !== vault.policy.totalN) {
    throw new Error(`Expected ${vault.policy.totalN} refreshed slots`);
  }
  const sorted = [...refreshedSlots].sort((a, b) => a.chartId - b.chartId);
  const nextEpochAadHash = await sha256Hex(`${vault.payloadAadHash}|epoch=${nextEpoch}`);
  const prevHash =
    vault.auditChain.length > 0
      ? vault.auditChain[vault.auditChain.length - 1]!.entryHash
      : "0".repeat(64);
  const nextEntry = await appendAuditEntry(
    prevHash,
    vault.auditChain.length,
    "EPOCH_REFRESH",
    nextEpoch,
    `${vault.vaultId}|epoch=${nextEpoch}|${nextEpochAadHash}|distributed`,
    signers,
  );
  return {
    ...vault,
    policy: { ...vault.policy, epoch: nextEpoch },
    epochAadHash: nextEpochAadHash,
    charts: sorted,
    auditChain: [...vault.auditChain, nextEntry],
  };
}

