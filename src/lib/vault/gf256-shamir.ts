/**
 * Exact Shamir Secret Sharing & Proactive Zero-Constant Refresh over GF(2^8)
 * using the AES irreducible polynomial x^8 + x^4 + x^3 + x + 1 (0x11b).
 *
 * Works identically in modern browsers and Node 22+ via globalThis.crypto.
 */

const GF_POLY = 0x11b;

/** Constant-time-style Russian peasant multiplication in GF(2^8). */
export function gfMul(a: number, b: number): number {
  let x = a & 0xff;
  let y = b & 0xff;
  let p = 0;
  for (let i = 0; i < 8; i++) {
    const mask = -(y & 1);
    p ^= x & mask;
    const hiBit = x & 0x80;
    x = (x << 1) & 0xff;
    if (hiBit) x ^= GF_POLY & 0xff;
    y >>= 1;
  }
  return p & 0xff;
}

/** Multiplicative inverse in GF(2^8) via Fermat's little theorem: a^254 = a^(-1). */
export function gfInv(a: number): number {
  const v = a & 0xff;
  if (v === 0) throw new Error("Division by zero in GF(2^8)");
  let res = 1;
  let base = v;
  let exp = 254;
  while (exp > 0) {
    if (exp & 1) res = gfMul(res, base);
    base = gfMul(base, base);
    exp >>= 1;
  }
  return res;
}

export function gfDiv(a: number, b: number): number {
  return gfMul(a, gfInv(b));
}

export interface ShamirShare {
  /** Evaluation x-coordinate in 1..255 (never 0). */
  readonly x: number;
  /** Raw share bytes (same length as secret). */
  readonly y: Uint8Array;
}

function evalPoly(coeffs: Uint8Array, x: number): number {
  // Horner's method: c[0] + c[1]x + ... + c[k-1]x^(k-1)
  let acc = 0;
  for (let i = coeffs.length - 1; i >= 0; i--) {
    acc = gfMul(acc, x) ^ coeffs[i]!;
  }
  return acc & 0xff;
}

/**
 * Split a secret byte array into `n` shares with reconstruction threshold `k`.
 * Any `< k` shares reveal zero information about the secret.
 */
export function splitSecret(secret: Uint8Array, k: number, n: number): ShamirShare[] {
  if (k < 2 || k > n || n > 255) {
    throw new Error(`Invalid Shamir parameters: threshold k=${k}, total n=${n}`);
  }
  const len = secret.length;
  const shares: ShamirShare[] = Array.from({ length: n }, (_, idx) => ({
    x: idx + 1,
    y: new Uint8Array(len),
  }));

  const coeffs = new Uint8Array(k);
  const randBuf = new Uint8Array((k - 1) * len);
  globalThis.crypto.getRandomValues(randBuf);

  try {
    for (let byteIdx = 0; byteIdx < len; byteIdx++) {
      coeffs[0] = secret[byteIdx]!;
      for (let j = 1; j < k; j++) {
        coeffs[j] = randBuf[(j - 1) * len + byteIdx]!;
      }
      for (let i = 0; i < n; i++) {
        shares[i]!.y[byteIdx] = evalPoly(coeffs, i + 1);
      }
    }
  } finally {
    coeffs.fill(0);
    randBuf.fill(0);
  }

  return shares;
}

/**
 * Reconstruct the secret F(0) via Lagrange interpolation over GF(2^8).
 */
export function combineShares(shares: readonly ShamirShare[]): Uint8Array {
  if (shares.length < 2) {
    throw new Error("At least 2 shares are required for Lagrange interpolation");
  }
  const len = shares[0]!.y.length;
  const seenX = new Set<number>();
  for (const s of shares) {
    if (s.x < 1 || s.x > 255) throw new Error(`Invalid share x-coordinate: ${s.x}`);
    if (seenX.has(s.x)) throw new Error(`Duplicate share x-coordinate: ${s.x}`);
    if (s.y.length !== len) throw new Error("Mismatched share lengths");
    seenX.add(s.x);
  }

  // Precompute Lagrange basis weights L_i(0) = prod_{j != i} x_j / (x_j ^ x_i)
  const weights = new Uint8Array(shares.length);
  for (let i = 0; i < shares.length; i++) {
    const xi = shares[i]!.x;
    let num = 1;
    let den = 1;
    for (let j = 0; j < shares.length; j++) {
      if (i === j) continue;
      const xj = shares[j]!.x;
      num = gfMul(num, xj);
      den = gfMul(den, xj ^ xi);
    }
    weights[i] = gfDiv(num, den);
  }

  const out = new Uint8Array(len);
  for (let byteIdx = 0; byteIdx < len; byteIdx++) {
    let acc = 0;
    for (let i = 0; i < shares.length; i++) {
      acc ^= gfMul(shares[i]!.y[byteIdx]!, weights[i]!);
    }
    out[byteIdx] = acc & 0xff;
  }
  return out;
}

/**
 * Proactive Share Refresh ("Circulating Equilibrium"):
 * Adds a fresh random zero-constant polynomial Z(z) = 0 + r_1 z + ... + r_{k-1} z^{k-1}
 * to every share without ever reconstructing the secret F(0).
 *
 * Old-epoch shares cannot be combined with new-epoch shares, yet any k new shares
 * still interpolate to the exact same F(0).
 */
export function refreshShares(
  shares: readonly ShamirShare[],
  k: number,
): ShamirShare[] {
  if (shares.length < k) {
    throw new Error(`Need at least ${k} shares to refresh`);
  }
  const len = shares[0]!.y.length;
  const coeffs = new Uint8Array(k);
  const randBuf = new Uint8Array((k - 1) * len);
  globalThis.crypto.getRandomValues(randBuf);

  const refreshed: ShamirShare[] = shares.map((s) => ({
    x: s.x,
    y: new Uint8Array(len),
  }));

  try {
    for (let byteIdx = 0; byteIdx < len; byteIdx++) {
      coeffs[0] = 0; // Z(0) = 0 preserves F(0) identically!
      for (let j = 1; j < k; j++) {
        coeffs[j] = randBuf[(j - 1) * len + byteIdx]!;
      }
      for (let i = 0; i < shares.length; i++) {
        const delta = evalPoly(coeffs, shares[i]!.x);
        refreshed[i]!.y[byteIdx] = (shares[i]!.y[byteIdx]! ^ delta) & 0xff;
      }
    }
  } finally {
    coeffs.fill(0);
    randBuf.fill(0);
  }

  return refreshed;
}

/**
 * Generates local zero-constant polynomial deltas Z_j(i) for i = 1..n where Z_j(0) = 0.
 * Used by true Distributed Zero-Dealer Refresh: each Chart runs this locally without
 * ever revealing its own share to any dealer or peer.
 */
export function generateZeroConstantDeltas(
  byteLength: number,
  k: number,
  n: number,
): ShamirShare[] {
  if (k < 2 || k > n || n > 255) {
    throw new Error(`Invalid parameters for zero-constant deltas: k=${k}, n=${n}`);
  }
  const coeffs = new Uint8Array(k);
  const randBuf = new Uint8Array((k - 1) * byteLength);
  globalThis.crypto.getRandomValues(randBuf);
  const deltas: ShamirShare[] = Array.from({ length: n }, (_, idx) => ({
    x: idx + 1,
    y: new Uint8Array(byteLength),
  }));

  try {
    for (let byteIdx = 0; byteIdx < byteLength; byteIdx++) {
      coeffs[0] = 0;
      for (let j = 1; j < k; j++) {
        coeffs[j] = randBuf[(j - 1) * byteLength + byteIdx]!;
      }
      for (let i = 0; i < n; i++) {
        deltas[i]!.y[byteIdx] = evalPoly(coeffs, i + 1);
      }
    }
  } finally {
    coeffs.fill(0);
    randBuf.fill(0);
  }

  return deltas;
}

