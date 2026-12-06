#!/usr/bin/env node
/**
 * Hollow Center Post-Quantum Vault CLI (hollow-center-v1)
 *
 * Commands:
 *   npm run vault -- demo
 *   npm run vault -- keygen --out ./vault-keys
 *   npm run vault -- seal --pub ./vault-keys/charts.pub.json --text "Secret" --out ./vault.json
 *   npm run vault -- unseal --vault ./vault.json --keys ./vault-keys/chart-1.key.json,./vault-keys/chart-2.key.json,./vault-keys/chart-3.key.json
 *   npm run vault -- refresh --vault ./vault.json --keys ./vault-keys/chart-1.key.json,./vault-keys/chart-2.key.json,./vault-keys/chart-3.key.json,./vault-keys/chart-4.key.json --out ./vault.json
 *   npm run vault -- verify --vault ./vault.json
 */

import fs from "node:fs";
import path from "node:path";
import {
  decryptChartKeypair,
  encryptChartKeypair,
  generateChartKeypair,
  KEYFILE_VERSION,
  refreshVaultEpoch,
  sealVault,
  unsealVault,
  verifyAuditChain,
} from "../src/lib/vault/hollow-center-vault.ts";

const DEFAULT_LABELS = [
  "North · Rationalist",
  "East · Skeptic",
  "South · Ethicist",
  "West · Synthesizer",
];

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return { cmd: cmd || "help", flags };
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

async function loadKeypair(p, passphrase) {
  const raw = readJson(p);
  if (raw && raw.version === KEYFILE_VERSION) {
    if (!passphrase) {
      throw new Error(`Keyfile ${p} is encrypted at rest — pass --passphrase "<secret>"`);
    }
    return decryptChartKeypair(raw, String(passphrase));
  }
  return raw;
}

function printHelp() {
  console.log(`
Hollow Center Threshold Vault CLI Prototype (hollow-center-v1)
Key establishment: ML-KEM-768 + X25519 (hybrid PQ) | Audit signatures: ML-DSA-65 + Ed25519 (hybrid PQ)
Payload: AES-256-GCM | Threshold: GF(2^8) Shamir | Note: un-audited prototype

Usage:
  node scripts/hollow-vault-cli.mjs demo
  node scripts/hollow-vault-cli.mjs keygen --out <dir>
  node scripts/hollow-vault-cli.mjs seal --pub <charts.pub.json> (--text <str> | --in <file>) --out <vault.json> [--keys <k1,k2,k3,k4>]
  node scripts/hollow-vault-cli.mjs unseal --vault <vault.json> --keys <k1,k2,k3> [--out <file>]
  node scripts/hollow-vault-cli.mjs refresh --vault <vault.json> --keys <k1,k2,k3,k4> --out <vault.json>
  node scripts/hollow-vault-cli.mjs verify --vault <vault.json>
`);
}

async function runDemo() {
  console.log("╔════════════════════════════════════════════════════════════════════════╗");
  console.log("║  HOLLOW CENTER THRESHOLD VAULT · LIVE CLI DEMO (v1 prototype)         ║");
  console.log("║  KEM: ML-KEM-768+X25519 | Sigs: ML-DSA-65+Ed25519 | AES-256-GCM       ║");
  console.log("╚════════════════════════════════════════════════════════════════════════╝\n");

  console.log("1. Generating 4 independent Hybrid PQ Chart keypairs...");
  const kps = await Promise.all(
    DEFAULT_LABELS.map((label, i) => generateChartKeypair(i + 1, label)),
  );
  for (const kp of kps) {
    console.log(`   Chart ${kp.public.chartId} (${kp.public.label}) -> fp:${kp.public.fingerprint}`);
  }

  const secret = "The center stays hollow (⋀⁴ = ∅); coherence lives in the seams.";
  console.log(`\n2. Sealing secret into 3-of-4 Hybrid PQ Vault...`);
  const v1 = await sealVault(
    secret,
    kps.map((k) => k.public),
    { thresholdK: 3, signers: kps },
  );
  console.log(`   vaultId: ${v1.vaultId}`);
  console.log(`   epoch:   ${v1.policy.epoch} | quorum: ${v1.policy.thresholdK}-of-${v1.policy.totalN}`);
  console.log(`   aadHash: ${v1.payloadAadHash.slice(0, 24)}...`);

  console.log("\n3. Testing 2-of-4 Unseal (must fail — Hollow Center ⋀⁴ = ∅)...");
  try {
    await unsealVault(v1, [kps[0], kps[1]]);
  } catch (err) {
    console.log(`   ✓ Blocked as expected: ${err.message}`);
  }

  console.log("\n4. Testing Corrupted Share (Čech cocycle defect δg ≠ 1)...");
  try {
    await unsealVault(v1, [kps[0], kps[1], kps[2]], { corruptChartId: 2 });
  } catch (err) {
    console.log(`   ✓ Caught before reconstruction: ${err.message}`);
  }

  console.log("\n5. Unsealing with valid 3-of-4 quorum (Charts 1, 3, 4)...");
  const res1 = await unsealVault(v1, [kps[0], kps[2], kps[3]]);
  console.log(`   ✓ Decrypted in ${res1.elapsedMs}ms: "${res1.plaintextUtf8}"`);

  console.log("\n6. Running Proactive Zero-Constant Epoch Refresh (Epoch 1 -> Epoch 2)...");
  const v2 = await refreshVaultEpoch(v1, kps);
  const res2 = await unsealVault(v2, [kps[1], kps[2], kps[3]]);
  console.log(`   ✓ Epoch ${v2.policy.epoch} unsealed with Charts 2, 3, 4 in ${res2.elapsedMs}ms: "${res2.plaintextUtf8}"`);

  console.log("\n7. Testing Mixed-Epoch Attack (Chart 1 from Epoch 1 + Charts 2,3 from Epoch 2)...");
  const mixed = { ...v2, charts: [v1.charts[0], v2.charts[1], v2.charts[2], v2.charts[3]] };
  try {
    await unsealVault(mixed, [kps[0], kps[1], kps[2]]);
  } catch (err) {
    console.log(`   ✓ Blocked as expected: ${err.message}`);
  }

  console.log("\n8. Verifying Pairwise Local Audit Chain (H_0 -> H_1 + Ed25519 quorum sigs)...");
  const audit = await verifyAuditChain(v2);
  console.log(`   ✓ Audit chain valid: ${audit.valid} (${audit.checkedTransitions} pairwise transitions verified)\n`);
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }

  if (cmd === "demo") {
    await runDemo();
    return;
  }

  if (cmd === "keygen") {
    const outDir = flags.out || "./vault-keys";
    fs.mkdirSync(outDir, { recursive: true });
    const kps = await Promise.all(
      DEFAULT_LABELS.map((label, i) => generateChartKeypair(i + 1, label)),
    );
    for (const kp of kps) {
      const f = path.join(outDir, `chart-${kp.public.chartId}.key.json`);
      const outObj = flags.passphrase
        ? await encryptChartKeypair(kp, String(flags.passphrase))
        : kp;
      fs.writeFileSync(f, JSON.stringify(outObj, null, 2), { mode: 0o600 });
    }
    const pubPath = path.join(outDir, "charts.pub.json");
    fs.writeFileSync(
      pubPath,
      JSON.stringify(
        kps.map((k) => k.public),
        null,
        2,
      ),
    );
    console.log(
      `Generated 4 Hybrid PQ Chart keypairs in ${outDir}${flags.passphrase ? " (PBKDF2-SHA512 600k + AES-256-GCM encrypted)" : ""}`,
    );
    console.log(`Public bundle: ${pubPath}`);
    return;
  }

  if (cmd === "seal") {
    if (!flags.pub || !flags.out || (!flags.text && !flags.in)) {
      throw new Error("seal requires --pub <charts.pub.json> (--text <str> | --in <file>) --out <vault.json>");
    }
    const charts = readJson(flags.pub);
    const plaintext = flags.in ? fs.readFileSync(flags.in) : String(flags.text);
    const signers = flags.keys
      ? await Promise.all(
          String(flags.keys)
            .split(",")
            .map((p) => loadKeypair(p.trim(), flags.passphrase)),
        )
      : undefined;
    const vault = await sealVault(plaintext, charts, {
      thresholdK: Number(flags.k || 3),
      signers,
    });
    fs.writeFileSync(flags.out, JSON.stringify(vault, null, 2));
    console.log(`Sealed vault ${vault.vaultId} (epoch ${vault.policy.epoch}, ${vault.policy.thresholdK}-of-${vault.policy.totalN}) -> ${flags.out}`);
    return;
  }

  if (cmd === "unseal") {
    if (!flags.vault || !flags.keys) {
      throw new Error("unseal requires --vault <vault.json> --keys <k1,k2,k3>");
    }
    const vault = readJson(flags.vault);
    const keypairs = await Promise.all(
      String(flags.keys)
        .split(",")
        .map((p) => loadKeypair(p.trim(), flags.passphrase)),
    );
    const res = await unsealVault(vault, keypairs);
    if (flags.out) {
      fs.writeFileSync(flags.out, res.plaintext);
      console.log(`Unsealed (${res.elapsedMs}ms, Charts [${res.participatingChartIds.join(", ")}]) -> ${flags.out}`);
    } else {
      console.log(`Unsealed (${res.elapsedMs}ms, Charts [${res.participatingChartIds.join(", ")}]):\n`);
      console.log(res.plaintextUtf8);
    }
    return;
  }

  if (cmd === "refresh") {
    if (!flags.vault || !flags.keys || !flags.out) {
      throw new Error("refresh requires --vault <vault.json> --keys <k1,k2,k3,k4> --out <vault.json>");
    }
    const vault = readJson(flags.vault);
    const keypairs = await Promise.all(
      String(flags.keys)
        .split(",")
        .map((p) => loadKeypair(p.trim(), flags.passphrase)),
    );
    const next = await refreshVaultEpoch(vault, keypairs);
    fs.writeFileSync(flags.out, JSON.stringify(next, null, 2));
    console.log(`Proactive refresh complete: Epoch ${vault.policy.epoch} -> Epoch ${next.policy.epoch} (${flags.out})`);
    return;
  }

  if (cmd === "verify") {
    if (!flags.vault) {
      throw new Error("verify requires --vault <vault.json>");
    }
    const vault = readJson(flags.vault);
    const res = await verifyAuditChain(vault);
    console.log(JSON.stringify(res, null, 2));
    if (!res.valid) process.exit(1);
    return;
  }

  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error("Error:", err.message || err);
  process.exit(1);
});
