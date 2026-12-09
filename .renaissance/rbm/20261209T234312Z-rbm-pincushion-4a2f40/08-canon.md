# 08 — Canon

Run: `20261209T234312Z-rbm-pincushion-4a2f40`  
Repo: `jedisherpa/pincushion` at `c7c16379cab204417c04b0a59f4782f8c25dd87f`

Humans attest. This document records what the files and this run’s commands show. It does not ratify the cryptography, the PII heuristics, or production readiness. `README.md` and `src/lib/vault/hollow-center-vault.ts` already say the same: standardized primitives do not prove whole-system security, and the vault is an un-audited prototype.

## What this repo is

A local-first browser prototype plus two Node CLIs for a personal timeline memory (“Mnemonic Pincushion”) that can bias a read-only in-memory index of Obsidian-style Markdown.

Four layers, as named in `README.md` and the source headers:

1. **Tier 1 pins.** `MemoryPin` records encrypted one-by-one with AES-256-GCM under a 32-byte Memory Vault Master Key held in an `MvmkSession` (`src/lib/pincushion/pin-crypto.ts`). Ciphertext records are the persistence shape (`EncryptedPinRecord` in `src/lib/pincushion/types.ts`).
2. **Hollow Center recovery.** The MVMK can be sealed into a `hollow-center-v1` envelope: GF(2^8) Shamir 3-of-4, hybrid ML-KEM-768 + X25519, hybrid ML-DSA-65 + Ed25519 audit signatures (`src/lib/vault/hollow-center-vault.ts`, `src/lib/vault/gf256-shamir.ts`).
3. **Tier 2 search.** `ObsidianReadOnlyIndex` builds an in-memory BM25 index and fuses three lanes with Reciprocal Rank Fusion, `RRF_K = 60` (`src/lib/pincushion/obsidian-index.ts`). The planner is `expandQueryFromPins` (`src/lib/pincushion/query-planner.ts`). The UI loads a folder with `webkitdirectory` and skips `.obsidian/` (`pincushion-desk.tsx`). Nothing in this repo writes an Obsidian vault.
4. **Ingest.** A four-stage pipeline in `runIngestPipeline` (`src/lib/pincushion/ingest-orchestrator.ts`): local scan and classification, optional LAN LLM extraction, optional Clef synthesis, then a staged candidate list. The desk copies an approved candidate into an encrypted pin only after an explicit approve action. The CLI writes a `pincushion-ingest-v1` JSON bundle and does not open IndexedDB.

The desk is the product surface: Search, Pins, Ingest, and LAN/PQ tabs inside one component.

## What works today (verified this run)

On Node `v22.23.5`, after `npm ci --ignore-scripts`:

- `npm test`: 36 passed, 0 failed, 0 skipped, 0 todo.
- `npm run typecheck`: `tsc --noEmit` exit 0.

Those tests exercise the library paths named in their titles, including:

- AES-256-GCM encrypt/decrypt, AAD bound to `JSON([memoryVaultId, pinId, schemaVersion])`, `dropRawKey`, and `zeroize`.
- Hollow Center seal/unseal rejecting a 2-of-4 quorum; epoch refresh; single-bit tamper failing closed; RFC 7748 and RFC 8032 vectors for X25519 and Ed25519.
- Planner default-off: `allowPincushion: false` does not expand from pins; `vault-only-never-prompt` is excluded from coarse facets; `anchorNote` is not copied into facets (`extractCoarseFacets`).
- LAN allowlist rejects public hosts, metadata IP `169.254.169.254`, credentials in the URL, and IPv4-mapped IPv6 before `fetch` (`src/lib/pincushion/local-llm.ts`). Fetch options asserted in tests include `redirect: "error"` and `credentials: "omit"`.
- Ingest refuses to send vault-only bytes to a remote Clef URL when `allowRemoteEndpoint` is false, and `mergeCandidatePins` does not downgrade sensitivity.
- `InMemoryPinStore` plus `exportPinsToMarkdown`.

`npm run build`, `npm run dev`, both CLIs against a real folder or Ollama/Clef, and the browser desk were not executed. UI behavior below is from reading `pincushion-desk.tsx`, not from a click-through.

## Verified gaps

1. **Every desk load wipes the vault and reseeds samples.** `useEffect` calls `startFreshUnlockedSession`, which `clearVault(MEMORY_VAULT_ID)` and then `encryptPin`s `createSampleMemoryPins()`. IndexedDB can hold ciphertext during a session (`handleLockAndZeroize` says encrypted records remain), but the next mount deletes them. Sample notes also replace any chosen folder until the user picks a directory again (`useState(() => createSampleObsidianNotes())`).
2. **UI recovery is an in-session demo.** `handleSealMvmkPq` keeps chart keypairs in React state and passes `dropRawKeyAfterSeal: false`. Download writes the recovery envelope JSON only, not the chart secret keys. `handleRunLivePqRecovery` unseals with in-memory charts 1, 2, and 4. The durable keygen/seal/unseal path is the CLI (`scripts/hollow-vault-cli.mjs`), which is not covered by `npm test`.
3. **Lock does not clear chart secrets.** `handleLockAndZeroize` zeroizes `MvmkSession`, clears pin plaintext and the Clef API key from state, and does not call `setPqKeypairs([])`. Chart secret fields can remain in component state after the lock notice.
4. **Passphrase handling is inconsistent.** Ingest CLI throws if `--api-key`, `--clef-key`, or `--clef-api-key` is passed (`scripts/pincushion-ingest-cli.mjs`). Vault CLI reads `--passphrase` from argv for keygen, seal, unseal, and refresh (`scripts/hollow-vault-cli.mjs`). Keygen writes plaintext chart JSON when `--passphrase` is omitted.
5. **No automated coverage of the desk, IndexedDB, or CLIs.** `IndexedDbPinStore` is untested. The 3273-line desk has no component test. `tsconfig.json` does not include `scripts/`.
6. **No CI, license, linter, or deploy config** in the tree. A green local `npm test` is the only check this run observed.
7. **Page shell is not offline.** `index.html` preconnects to Google Fonts.
8. **Small contract drift.** CLI default Clef model is `clef-synth` (`pincushion-ingest-cli.mjs`). Desk state initializes `clefModel` to `clef-default`. Library LLM timeout default is 4000 ms (`local-llm.ts`); desk `llmConfig.timeoutMs` starts at 3500.
9. **PII classification is a local regex heuristic** (`classifyChunkSensitivity` in `ingest-scanner.ts`). Tests show the patterns that are flagged. They do not show that every sensitive document will be flagged.
10. **`npm run build` was not run**, so Vite emit is unverified even though `tsc --noEmit` passed.

## Key invariants (as written in source)

These are the rules the code and tests encode. They are invariants of this prototype, not a completed audit.

1. **Plaintext pins are not the stored form.** `PinRecordStore` implementations must not persist plaintext pins or the raw MVMK (`pin-storage.ts` header). `sanitizeEncryptedRecord` writes only `pinId`, `memoryVaultId`, `schemaVersion`, `nonceB64`, `ciphertextB64`, `updatedAt`. Schema constant: `mnemonic-pincushion-v1`.
2. **MVMK is 32 bytes in RAM.** `MvmkSession` holds it beside a non-extractable AES-GCM `CryptoKey`. `zeroize()` drops the raw bytes, drops the `CryptoKey` reference, and sets `locked`. Encrypt and decrypt throw if locked (`pin-crypto.ts`).
3. **Per-pin AAD.** `buildPinAad` is UTF-8 of `JSON.stringify([memoryVaultId, pinId, schemaVersion])`. Nonce length constant: 12 bytes.
4. **Three sensitivity classes.** `vault-only-never-prompt`, `core-timeline`, `explicit-approve` (`types.ts`). Coarse facets exclude vault-only pins and omit `anchorNote`. `allowPincushion` defaults false in the type comment and in desk state. `explicit-approve` facets wait on `approvedExplicitPinIds`.
5. **Obsidian stays read-only.** Index methods add or replace notes in RAM. Ingest CLI `SKIP_DIRS` includes `.git`, `.obsidian`, and `node_modules`. Max file size in that CLI: 5 MB.
6. **Search fusion.** Three lanes: `scoped` (only when a date window exists), `unscoped-entity` (only when expanded terms exist), `broad-raw`. RRF denominator is `RRF_K + rank` with `RRF_K = 60`. Scoped lane weight is `1.3`. When scoped hits are fewer than 3 and a date window is active, `autoPromotedBroad` raises `unscoped-entity` and `broad-raw` weights from `1.0` to `1.35`.
7. **LAN egress gate.** `isAllowedLocalLanUrl` allows `http:`/`https:` to localhost, 127.0.0.0/8, `::1`, RFC1918, `*.local`, and IPv6 ULA, and rejects the cases named in `local-llm.test.ts`. Query rewrite serializes only `{ chapter, startDate, endDate, aliases, tags }` and caps at 8 terms (`MAX_TERMS`).
8. **Ingest does not commit by itself.** `runIngestPipeline` returns an `IngestStagingBundle`. Remote Clef requires `allowRemoteEndpoint`. `localOnly` and vault-only chunks are counted as blocked from remote. `mergeCandidatePins` is tested not to downgrade sensitivity.
9. **Threshold custody.** `VAULT_VERSION` is `hollow-center-v1`. Policy in the product path is 3-of-4. Unseal checks audit chain and AAD before decryption (`hollow-center-vault.ts`). Keyfiles at rest: `hollow-center-keyfile-v1`, PBKDF2-SHA512, default 600_000 iterations, passphrase length at least 8. Distributed refresh is implemented (`createLocalRefreshDeltas`, `applyLocalRefreshDeltas`, `finalizeDistributedRefresh`) and covered by the adversarial test that refreshes epoch 1 to 2 without pooling shares.
10. **Single vault id in the desk.** All UI store calls use `prism-desk-default-vault`. There is no account switcher in this tree.
