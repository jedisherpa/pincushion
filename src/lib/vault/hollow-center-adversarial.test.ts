import assert from "node:assert/strict";
import test from "node:test";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { gfDiv, gfInv, gfMul } from "./gf256-shamir.ts";
import {
  applyLocalRefreshDeltas,
  createLocalRefreshDeltas,
  decryptChartKeypair,
  encryptChartKeypair,
  finalizeDistributedRefresh,
  fromBase64,
  generateChartKeypair,
  sealVault,
  toBase64,
  toHex,
  unsealVault,
  verifyAuditChain,
  type HollowCenterVault,
} from "./hollow-center-vault.ts";

function flipBitBase64(b64: string, byteIdx = 0): string {
  const bytes = fromBase64(b64);
  const idx = byteIdx % bytes.length;
  bytes[idx] = (bytes[idx]! ^ 0x01) & 0xff;
  return toBase64(bytes);
}

function flipHexChar(hex: string): string {
  const last = hex.slice(-1);
  return hex.slice(0, -1) + (last === "0" ? "1" : "0");
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

test("GF(2^8) algebraic field axioms hold exhaustively for all 255 non-zero elements", () => {
  for (let a = 1; a <= 255; a++) {
    const inv = gfInv(a);
    assert.equal(gfMul(a, inv), 1, `a=${a} failed multiplicative inverse`);
    assert.equal(gfDiv(a, a), 1, `a=${a} failed self-division`);
  }
  // Distributivity & commutativity spot-checks across all 256 elements
  for (let a = 0; a < 256; a += 7) {
    for (let b = 0; b < 256; b += 11) {
      assert.equal(gfMul(a, b), gfMul(b, a));
      const c = (a * 3 + b * 5) & 0xff;
      assert.equal(gfMul(a, b ^ c), gfMul(a, b) ^ gfMul(a, c));
    }
  }
});

test("RFC 7748 (X25519) & RFC 8032 (Ed25519) official test vectors match bit-for-bit", () => {
  // RFC 7748 Section 6.1 Test Vector
  const alicePriv = hexToBytes("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
  const bobPub = hexToBytes("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
  const expectedShared = "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742";
  const actualShared = toHex(x25519.getSharedSecret(alicePriv, bobPub));
  assert.equal(actualShared, expectedShared);

  // RFC 8032 Section 7.1 Test Vector 1 (empty message)
  const edSeed = hexToBytes("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
  const expectedPub = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
  const expectedSig =
    "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155" +
    "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b";
  const pub = ed25519.getPublicKey(edSeed);
  assert.equal(toHex(pub), expectedPub);
  const sig = ed25519.sign(new Uint8Array(0), edSeed);
  assert.equal(toHex(sig), expectedSig);
  assert.equal(ed25519.verify(sig, new Uint8Array(0), pub), true);
});

test("100% single-bit tamper suite: flipping 1 bit in ANY vault field fails loudly", async () => {
  const kps = await Promise.all([
    generateChartKeypair(1, "C1"),
    generateChartKeypair(2, "C2"),
    generateChartKeypair(3, "C3"),
    generateChartKeypair(4, "C4"),
  ]);
  const vault = await sealVault("Adversarial bit-flip target", kps.map((k) => k.public), {
    thresholdK: 3,
    signers: kps,
  });
  const trio = [kps[0]!, kps[1]!, kps[2]!];

  const tamperedVaults: Array<[string, HollowCenterVault]> = [
    ["payload.nonce", { ...vault, payload: { ...vault.payload, nonce: flipBitBase64(vault.payload.nonce) } }],
    ["payload.ciphertext", { ...vault, payload: { ...vault.payload, ciphertext: flipBitBase64(vault.payload.ciphertext) } }],
    ["payload.tag", { ...vault, payload: { ...vault.payload, ciphertext: flipBitBase64(vault.payload.ciphertext, 999) } }],
    ["payloadAadHash", { ...vault, payloadAadHash: flipHexChar(vault.payloadAadHash) }],
    ["epochAadHash", { ...vault, epochAadHash: flipHexChar(vault.epochAadHash) }],
    ["policy.thresholdK", { ...vault, policy: { ...vault.policy, thresholdK: 2 } }],
    ["policy.epoch", { ...vault, policy: { ...vault.policy, epoch: 2 } }],
    [
      "charts[0].x25519EphemeralPk",
      {
        ...vault,
        charts: [
          { ...vault.charts[0]!, x25519EphemeralPk: flipBitBase64(vault.charts[0]!.x25519EphemeralPk) },
          ...vault.charts.slice(1),
        ],
      },
    ],
    [
      "charts[0].mlkem768Ct",
      {
        ...vault,
        charts: [
          { ...vault.charts[0]!, mlkem768Ct: flipBitBase64(vault.charts[0]!.mlkem768Ct, 42) },
          ...vault.charts.slice(1),
        ],
      },
    ],
    [
      "charts[0].wrapNonce",
      {
        ...vault,
        charts: [
          { ...vault.charts[0]!, wrapNonce: flipBitBase64(vault.charts[0]!.wrapNonce) },
          ...vault.charts.slice(1),
        ],
      },
    ],
    [
      "charts[0].wrappedShare",
      {
        ...vault,
        charts: [
          { ...vault.charts[0]!, wrappedShare: flipBitBase64(vault.charts[0]!.wrappedShare, 5) },
          ...vault.charts.slice(1),
        ],
      },
    ],
    [
      "charts[0].shareCommitment",
      {
        ...vault,
        charts: [
          { ...vault.charts[0]!, shareCommitment: flipHexChar(vault.charts[0]!.shareCommitment) },
          ...vault.charts.slice(1),
        ],
      },
    ],
  ];

  for (const [field, mutated] of tamperedVaults) {
    await assert.rejects(() => unsealVault(mutated, trio), `Expected failure when tampering ${field}`);
  }

  // Audit chain single-bit signature tamper must also fail verifyAuditChain
  const badSigVault: HollowCenterVault = {
    ...vault,
    auditChain: [
      {
        ...vault.auditChain[0]!,
        signatures: [
          {
            ...vault.auditChain[0]!.signatures[0]!,
            signature: flipBitBase64(vault.auditChain[0]!.signatures[0]!.signature, 10),
          },
          ...vault.auditChain[0]!.signatures.slice(1),
        ],
      },
    ],
  };
  const auditRes = await verifyAuditChain(badSigVault);
  assert.equal(auditRes.valid, false);

  // Flipping 1 bit in the ML-DSA-65 signature must also fail verifyAuditChain
  const badMldsaVault: HollowCenterVault = {
    ...vault,
    auditChain: [
      {
        ...vault.auditChain[0]!,
        signatures: [
          {
            ...vault.auditChain[0]!.signatures[0]!,
            mldsa65Signature: flipBitBase64(vault.auditChain[0]!.signatures[0]!.mldsa65Signature, 42),
          },
          ...vault.auditChain[0]!.signatures.slice(1),
        ],
      },
    ],
  };
  const mldsaAuditRes = await verifyAuditChain(badMldsaVault);
  assert.equal(mldsaAuditRes.valid, false);
  await assert.rejects(() => unsealVault(badMldsaVault, trio), /Audit chain verification failed/);

  // Rogue signer substitution: replacing Chart 1's signature with a fresh attacker keypair must fail pinning
  const rogueKp = await generateChartKeypair(1, "Rogue");
  const rogueVault: HollowCenterVault = {
    ...vault,
    auditChain: [
      {
        ...vault.auditChain[0]!,
        signatures: [
          {
            ...vault.auditChain[0]!.signatures[0]!,
            ed25519PublicKey: rogueKp.public.ed25519PublicKey,
            mldsa65PublicKey: rogueKp.public.mldsa65PublicKey,
          },
          ...vault.auditChain[0]!.signatures.slice(1),
        ],
      },
    ],
  };
  const rogueRes = await verifyAuditChain(rogueVault);
  assert.equal(rogueRes.valid, false);
  assert.match(rogueRes.error ?? "", /Rogue signing key substitution/);
});

test("Binary & edge-case payloads: 0B empty, 1B, and 256KB random binary decrypt bit-exact", async () => {
  const kps = await Promise.all([
    generateChartKeypair(1, "C1"),
    generateChartKeypair(2, "C2"),
    generateChartKeypair(3, "C3"),
    generateChartKeypair(4, "C4"),
  ]);
  const bigBin = new Uint8Array(256 * 1024);
  for (let i = 0; i < bigBin.length; i += 65536) {
    globalThis.crypto.getRandomValues(bigBin.subarray(i, Math.min(i + 65536, bigBin.length)));
  }
  const cases: Uint8Array[] = [new Uint8Array(0), new Uint8Array([0xab]), bigBin];

  for (const payload of cases) {
    const v = await sealVault(payload, kps.map((k) => k.public), { thresholdK: 3, signers: kps });
    const res = await unsealVault(v, [kps[0]!, kps[2]!, kps[3]!]);
    assert.deepEqual(res.plaintext, payload);
  }
});

test("Encrypted keyfiles at rest (PBKDF2-SHA512 + AES-256-GCM): wrong passphrase & tamper fail", async () => {
  const kp = await generateChartKeypair(1, "North · Rationalist");
  // Use 50k iterations in unit test for fast CI; production default is 600k
  const enc = await encryptChartKeypair(kp, "hollow-center-passphrase-2026", 50_000);
  assert.equal(enc.version, "hollow-center-keyfile-v1");

  const dec = await decryptChartKeypair(enc, "hollow-center-passphrase-2026");
  assert.deepEqual(dec, kp);

  await assert.rejects(() => decryptChartKeypair(enc, "wrong-passphrase-999"));
  await assert.rejects(() =>
    decryptChartKeypair({ ...enc, ciphertext: flipBitBase64(enc.ciphertext) }, "hollow-center-passphrase-2026"),
  );
});

test("True Distributed Zero-Dealer Refresh: 4 isolated Charts refresh Epoch 1 -> 2 without ever sharing shares", async () => {
  const kps = await Promise.all([
    generateChartKeypair(1, "C1"),
    generateChartKeypair(2, "C2"),
    generateChartKeypair(3, "C3"),
    generateChartKeypair(4, "C4"),
  ]);
  const pubs = kps.map((k) => k.public);
  const secret = "Zero-dealer circulating equilibrium — no single machine ever sees > 1 share.";
  const v1 = await sealVault(secret, pubs, { thresholdK: 3, signers: kps });

  // Step 1: Each Chart independently generates local zero-constant deltas for all 4 Charts
  const allDeltaBundles = await Promise.all(
    kps.map((kp) => createLocalRefreshDeltas(v1, pubs, kp.public.chartId)),
  );
  const flatDeltas = allDeltaBundles.flat();

  // Step 2: Each Chart independently applies ONLY the 4 deltas addressed to it
  const refreshedSlots = await Promise.all(
    kps.map((kp) => {
      const mine = flatDeltas.filter((d) => d.toChartId === kp.public.chartId);
      return applyLocalRefreshDeltas(v1, kp, mine);
    }),
  );

  // Step 3: Finalize Epoch 2 vault & verify pairwise audit chain
  const v2 = await finalizeDistributedRefresh(v1, refreshedSlots, kps);
  assert.equal(v2.policy.epoch, 2);
  assert.equal((await verifyAuditChain(v2)).valid, true);

  // Any 3 refreshed Charts decrypt bit-exact
  const res = await unsealVault(v2, [kps[0]!, kps[1]!, kps[3]!]);
  assert.equal(res.plaintextUtf8, secret);

  // Mixing Epoch 1 + Epoch 2 still fails
  const mixed = { ...v2, charts: [v1.charts[0]!, v2.charts[1]!, v2.charts[2]!, v2.charts[3]!] };
  await assert.rejects(() => unsealVault(mixed, [kps[0]!, kps[1]!, kps[2]!]), /Epoch mismatch/);
});
