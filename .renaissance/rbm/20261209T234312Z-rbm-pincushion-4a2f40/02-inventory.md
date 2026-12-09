# 02 — Inventory

Run: `20261209T234312Z-rbm-pincushion-4a2f40`  
Repo: `jedisherpa/pincushion`  
Observed HEAD: `c7c16379cab204417c04b0a59f4782f8c25dd87f`  
Branch audited: `renaissance/rbm/20261209T234312Z-rbm-pincushion-4a2f`  
Scope: files present in the working tree. No application source, package manifests, or CI configs were edited.

This audit does not ratify security. Claims below are file paths, script names, and command results observed in this run.

## What the tree is

Private npm package `pincushion` `1.0.0` (`package.json`). One commit on `main` history at audit time:

`c7c1637` — `feat: initial standalone Prism Desk Mnemonic Pincushion (Phases 1-3 + Hollow Center 3-of-4 PQ + Local LLM & Clef ingestion)`

No `LICENSE`. No `.github/`. No Dockerfile, `vercel.json`, ESLint, or Prettier config. `.gitignore` ignores `node_modules/`, `dist/`, `*.vault.json`, `staged-pins.json`, `.env`, and `.env.*`.

```
index.html
package.json
package-lock.json
README.md
tsconfig.json
vite.config.ts
scripts/hollow-vault-cli.mjs
scripts/pincushion-ingest-cli.mjs
src/main.tsx
src/styles.css
src/components/pincushion/pincushion-desk.tsx
src/lib/pincushion/          # pin crypto, storage, search, ingest, tests
src/lib/vault/               # GF(2^8) Shamir + hollow-center-v1, tests
```

Line counts observed with `wc -l` (selected): `pincushion-desk.tsx` 3273, `hollow-center-vault.ts` 1095, `ingest-orchestrator.ts` 1091, `ingest-scanner.ts` 930, `obsidian-index.ts` 603, `query-planner.ts` 592.

## Entry points

| Surface | Path | How it starts |
| --- | --- | --- |
| Browser shell | `index.html` | Loads `/src/main.tsx` into `#root`. Title: Prism Desk · Mnemonic Pincushion. |
| React root | `src/main.tsx` | `createRoot` renders `<PincushionDesk />` in `StrictMode`. |
| Desk UI | `src/components/pincushion/pincushion-desk.tsx` | Single component. Tabs: `search`, `pins`, `ingest`, `lan-pq`. Hard-coded vault id `prism-desk-default-vault`. |
| Dev / build | `package.json` scripts | `dev`: Vite `--host 0.0.0.0 --port 5175`. `build`: `vite build`. `preview`: port `4175`. |
| Unit tests | `package.json` `test` | `node --test src/lib/pincushion/*.test.ts src/lib/vault/*.test.ts`. |
| Ingest CLI | `scripts/pincushion-ingest-cli.mjs` | `npm run ingest` and `npm run pincushion:ingest`. Imports `src/lib/pincushion/*.ts` directly. |
| Vault CLI | `scripts/hollow-vault-cli.mjs` | `npm run vault`. Commands: `demo`, `keygen`, `seal`, `unseal`, `refresh`, `verify`. |

`tsconfig.json` includes `src/**/*` and `vite.config.ts` only. The two `.mjs` CLIs are outside `tsc` `include`.

## Frameworks and libraries

From `package.json` and `vite.config.ts`:

- UI: React 19, `react-dom`, Vite 7, `@vitejs/plugin-react`, Tailwind CSS 4 via `@tailwindcss/vite`. Path alias `@` → `./src`.
- Icons: `lucide-react`.
- Crypto libraries: `@noble/curves` (X25519, Ed25519), `@noble/post-quantum` (ML-KEM-768, ML-DSA-65). AES-GCM, HKDF-SHA256, SHA-256, and PBKDF2-SHA512 go through Web Crypto (`src/lib/vault/hollow-center-vault.ts`).
- TypeScript 5.8, `strict: true`, `noEmit: true`, target ES2022, `jsx: react-jsx`.
- Node requirement stated in `README.md`: Node.js 22+. This run used Node `v22.23.5`.

`index.html` requests IBM Plex Sans and IBM Plex Mono from `fonts.googleapis.com` / `fonts.gstatic.com`. That is a network fetch for page chrome, separate from the pin-plaintext egress rules in `src/lib/pincushion/types.ts`.

## Tests

Five files, 36 node:test cases (3 suites). README’s “36 tests” matches the runner summary from this run.

| File | What the case names cover |
| --- | --- |
| `src/lib/pincushion/pincushion.test.ts` | Per-pin AES-256-GCM, 3-of-4 MVMK roundtrip, `InMemoryPinStore`, DEC-GATE-01 planner privacy, date windows, 3-lane RRF. |
| `src/lib/pincushion/local-llm.test.ts` | LAN URL allow/deny, no fetch when disabled or public, facet stripping, term cap, fallback, `redirect` / `credentials`. |
| `src/lib/pincushion/ingest.test.ts` | Format detection, VTT/SRT/JSON normalize, chunking, PII classes, remote Clef block, merge, staging bundle parse. |
| `src/lib/vault/hollow-center-vault.test.ts` | 3-of-4 unseal, share tamper before reconstruction, epoch refresh and audit chain. |
| `src/lib/vault/hollow-center-adversarial.test.ts` | GF(2^8) axioms, RFC 7748 / RFC 8032 vectors, single-bit tamper, empty/1B/256KB payloads, keyfile passphrase, distributed refresh. |

Not in the test glob: `src/components/**`, `scripts/**`, `IndexedDbPinStore` (`src/lib/pincushion/pin-storage.ts`). The keyfile test comment says it uses 50k PBKDF2 iterations; production default in `hollow-center-vault.ts` is `KEYFILE_PBKDF2_ITERATIONS = 600_000`.

## Build and deploy configs

Present:

- `vite.config.ts` — Tailwind + React plugins, `@` alias. No `base`, no environment injection, no server proxy.
- `tsconfig.json` — typecheck only (`npm run typecheck` → `tsc --noEmit`).
- `package-lock.json` — lockfile present. `npm ci --ignore-scripts` in this run installed 89 packages (96 audited) and npm reported `found 0 vulnerabilities`. That npm report is not a security attestation.

Absent:

- CI workflows, deploy manifests, container files, lint config, license, browser or end-to-end tests.

## Commands run in this audit

| Command | Result |
| --- | --- |
| `npm ci --ignore-scripts` | Exit 0. `node_modules/` created and remains gitignored. |
| `npm test` | `# tests 36` `# pass 36` `# fail 0` `# skipped 0`. Duration about 1.3s. |
| `npm run typecheck` | `tsc --noEmit` exit 0. |
| `npm run build` | Not run. |
| `npm run dev` / browser | Not run. Cost guardrail: no browser or Computer Use session. |

## Persistence surfaces (code-read)

- `IndexedDbPinStore`: database `mnemonic-pincushion-db` v1, stores `pins` (ciphertext fields only via `sanitizeEncryptedRecord`) and `envelopes` (`src/lib/pincushion/pin-storage.ts`).
- `createDefaultPinStore()` uses IndexedDB when `indexedDB` exists, otherwise `InMemoryPinStore`.
- Sample seed: 6 pins and 10 notes in `src/lib/pincushion/sample-data.ts`.
- Desk mount calls `startFreshUnlockedSession`, which `clearVault("prism-desk-default-vault")` then writes the sample pins (`pincushion-desk.tsx`).
