import assert from "node:assert/strict";
import test from "node:test";
import {
  generateChartKeypair,
  refreshVaultEpoch,
  sealVault,
  unsealVault,
  verifyAuditChain,
} from "./hollow-center-vault.ts";

test("Hollow Center 3-of-4 PQ Vault: any 3 of 4 charts unseal, <3 rejected", async () => {
  const kps = await Promise.all([
    generateChartKeypair(1, "North · Rationalist"),
    generateChartKeypair(2, "East · Skeptic"),
    generateChartKeypair(3, "South · Ethicist"),
    generateChartKeypair(4, "West · Synthesizer"),
  ]);
  const secretMsg = "The center stays hollow (⋀⁴ = ∅); coherence lives in the seams.";
  const vault = await sealVault(
    secretMsg,
    kps.map((k) => k.public),
    { thresholdK: 3, signers: kps },
  );

  assert.equal(vault.policy.thresholdK, 3);
  assert.equal(vault.policy.totalN, 4);
  assert.equal(vault.policy.epoch, 1);

  // 1-of-4 and 2-of-4 must be rejected
  await assert.rejects(() => unsealVault(vault, [kps[0]!]), /Hollow Center/);
  await assert.rejects(() => unsealVault(vault, [kps[0]!, kps[1]!]), /Hollow Center/);

  // All four 3-of-4 combinations must decrypt bit-exact
  const combos = [
    [kps[0]!, kps[1]!, kps[2]!],
    [kps[0]!, kps[1]!, kps[3]!],
    [kps[0]!, kps[2]!, kps[3]!],
    [kps[1]!, kps[2]!, kps[3]!],
  ];
  for (const trio of combos) {
    const res = await unsealVault(vault, trio);
    assert.equal(res.plaintextUtf8, secretMsg);
  }
});

test("Čech cocycle defect (δg ≠ 1): corrupted share is caught before reconstruction", async () => {
  const kps = await Promise.all([
    generateChartKeypair(1, "Chart 1"),
    generateChartKeypair(2, "Chart 2"),
    generateChartKeypair(3, "Chart 3"),
    generateChartKeypair(4, "Chart 4"),
  ]);
  const vault = await sealVault("Top-secret geometric witness", kps.map((k) => k.public), {
    thresholdK: 3,
    signers: kps,
  });

  await assert.rejects(
    () => unsealVault(vault, [kps[0]!, kps[1]!, kps[2]!], { corruptChartId: 2 }),
    /Čech cocycle defect/,
  );
});

test("Proactive Epoch Refresh: Epoch 2 decrypts identically, mixed Epoch 1+2 fails, audit chain verifies", async () => {
  const kps = await Promise.all([
    generateChartKeypair(1, "Chart 1"),
    generateChartKeypair(2, "Chart 2"),
    generateChartKeypair(3, "Chart 3"),
    generateChartKeypair(4, "Chart 4"),
  ]);
  const secret = "Circulating equilibrium keeps living orbits aloft.";
  const v1 = await sealVault(secret, kps.map((k) => k.public), {
    thresholdK: 3,
    signers: kps,
  });
  const v2 = await refreshVaultEpoch(v1, kps);

  assert.equal(v2.policy.epoch, 2);
  assert.equal(v2.auditChain.length, 2);

  // Epoch 2 decrypts identically
  const res = await unsealVault(v2, [kps[1]!, kps[2]!, kps[3]!]);
  assert.equal(res.plaintextUtf8, secret);

  // Mixed-epoch attack (swapping Chart 1 from Epoch 1 into Epoch 2 vault) must fail
  const mixed = {
    ...v2,
    charts: [v1.charts[0]!, v2.charts[1]!, v2.charts[2]!, v2.charts[3]!],
  };
  await assert.rejects(() => unsealVault(mixed, [kps[0]!, kps[1]!, kps[2]!]), /Epoch mismatch/);

  // Pairwise audit chain verifies cleanly and catches tampering
  const ok = await verifyAuditChain(v2);
  assert.equal(ok.valid, true);
  assert.equal(ok.checkedTransitions, 2);

  const tamperedAudit = {
    ...v2,
    auditChain: [
      v2.auditChain[0]!,
      { ...v2.auditChain[1]!, prevHash: "f".repeat(64) },
    ],
  };
  const bad = await verifyAuditChain(tamperedAudit);
  assert.equal(bad.valid, false);
});

test("unsealVault rejects duplicate-chart pseudo-quorum and deduplicates valid redundant charts", async () => {
  const kps = await Promise.all([
    generateChartKeypair(1, "Chart 1"),
    generateChartKeypair(2, "Chart 2"),
    generateChartKeypair(3, "Chart 3"),
    generateChartKeypair(4, "Chart 4"),
  ]);
  const secret = "Distinct threshold quorum required.";
  const vault = await sealVault(secret, kps.map((k) => k.public), {
    thresholdK: 3,
    signers: kps,
  });

  // Duplicate chartId [1, 1, 2] only has 2 distinct charts (< 3)
  await assert.rejects(
    () => unsealVault(vault, [kps[0]!, kps[0]!, kps[1]!]),
    /Hollow Center/,
  );

  // [1, 1, 2, 3] has 3 distinct charts and unseals cleanly
  const res = await unsealVault(vault, [kps[0]!, kps[0]!, kps[1]!, kps[2]!]);
  assert.equal(res.plaintextUtf8, secret);
  assert.deepEqual(res.participatingChartIds, [1, 2, 3]);
});
