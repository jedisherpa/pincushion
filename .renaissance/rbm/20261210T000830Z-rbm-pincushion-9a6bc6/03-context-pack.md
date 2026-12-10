# Context pack — jedisherpa/pincushion @ c7c16379cab204417c04b0a59f4782f8c25dd87f

Budgeted excerpts for the Sanctum seat. Quotes are short. Line ranges are from the bound checkout.

## README purpose and boundary

`README.md` lines 3–7:

> Local-first, end-to-end encrypted personal timeline memory vault (**Tier 1**) that drives faster, more coherent, timeline-aware searches over a read-only **Obsidian** Markdown vault (**Tier 2**), backed by **Hollow Center 3-of-4 Post-Quantum Recovery** and a **Local LLM + Clef** multi-agent document & transcript ingestion pipeline.

> Standardized post-quantum and symmetric primitives do not by themselves prove whole-system security or bug-free implementation. Treat this repository as an engineering prototype ready for integration, local testing, and external cryptographic review.

Layer list in the same file names `pin-crypto.ts`, `pin-storage.ts`, `hollow-center-vault.ts`, `gf256-shamir.ts`, `obsidian-index.ts`, `query-planner.ts`, `local-llm.ts`, `ingest-scanner.ts`, and `ingest-orchestrator.ts`. The quick start says `npm test` runs "all 36" tests. This run counted 36 `test(` / `it(` declarations and did not execute them.

## Manifest

`package.json` name `pincushion`, version `1.0.0`, private true. Test script:

`node --test src/lib/pincushion/*.test.ts src/lib/vault/*.test.ts`

Dev script binds Vite to `0.0.0.0` port 5175. Direct runtime dependencies are the two `@noble` packages, `lucide-react`, `react`, and `react-dom`.

## Privacy contract

`src/lib/pincushion/types.ts` lines 5–11. Tier 1 plaintext must not leave the device to cloud LLMs or be written to `.obsidian/`. `vault-only-never-prompt` pins are barred from query expansion. `core-timeline` pins expose only coarse facets, never raw `anchorNote`. `explicit-approve` pins need pre-flight approval. Tier 2 note text must not trigger Tier 1 reads.

Schema constant: `mnemonic-pincushion-v1`.

## What the desk does on open

`src/components/pincushion/pincushion-desk.tsx` lines 483–531. `startFreshUnlockedSession` zeroizes any session, calls `store.clearVault(MEMORY_VAULT_ID)`, encrypts `createSampleMemoryPins()`, and clears React PQ state. A mount effect calls that function. Notes begin as `createSampleObsidianNotes()` with label "Sample Vault (10 notes)". A folder input can replace notes in RAM and skips `.obsidian/` and non-`.md` files (lines 912–962).

## Recovery surface in the desk

Lines 1266–1363 and 3220–3245. Seal generates four `ChartKeypair` values, calls `sealMvmkToHollowVault` with `dropRawKeyAfterSeal: false`, and saves the envelope. Live recovery uses three of the four keypairs still held in React state, omitting the third chart. The download button writes the recovery envelope JSON, not the chart secret keys. `encryptChartKeypair`, `refreshVaultEpoch`, and `createLocalRefreshDeltas` are not referenced in this file.

## Library recovery and CLIs

`sealVault` defaults `thresholdK` to 3 and requires `totalN >= thresholdK` (`hollow-center-vault.ts` lines 608–619). The file header says the construction is an un-audited prototype. `encryptChartKeypair` uses PBKDF2-SHA512 with 600,000 iterations. `scripts/hollow-vault-cli.mjs` exposes keygen, seal, unseal, refresh, and verify, and can read passphrase keyfiles. `scripts/pincushion-ingest-cli.mjs` writes a staging JSON file and rejects `--api-key` style flags.

## Search and ingest

`obsidian-index.ts` sets `RRF_K = 60` and weights the scoped lane at 1.3 (lines 20 and 509–518). `expandQueryFromPins` returns no expanded terms when `allowPincushion` is false (`query-planner.ts` lines 435–446). `extractCoarseFacets` drops `vault-only-never-prompt` pins (lines 395–401). `isAllowedLocalLanUrl` rejects public hosts before fetch (`local-llm.ts` lines 50–172). `runIngestPipeline` returns a staging bundle; the comment lists scan, local LLM, optional Clef, and merge. The desk's approve handler is what calls `encryptPin` and `putRecord`.

## Page shell

`index.html` lines 6–12 request IBM Plex from `fonts.googleapis.com` and `fonts.gstatic.com`. `src/main.tsx` renders only `PincushionDesk`.

## Sample world

`sample-data.ts` documents 6 pins: 3 `core-timeline`, 2 `explicit-approve`, 1 `vault-only-never-prompt`. Ten `path:` entries follow, from `Journal/2021-08-14-austin-landing.md` through `Essays/2025-02-18-local-first-manifesto.md`. Bodies were not copied into this pack.

## Absent from the tree

No LICENSE, no `.github/` workflows, no `docs/`, no UI test file. The test script glob does not include `src/components/`.
