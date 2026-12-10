# Canon — jedisherpa/pincushion @ c7c16379cab204417c04b0a59f4782f8c25dd87f

## Purpose

This repository is a local desk and library for one person's timeline memory. Private pins are encrypted per record. A Markdown folder, described as an Obsidian vault, is indexed in memory and not written. Search can stay on the raw notes, or the person can allow coarse pin facts (chapter, dates, aliases, tags) to widen it. Vault-only pins and the private anchor text are excluded from that widening. Documents and transcripts can be scanned into a staging bundle, including an optional local model, and stay uncommitted until approval. A 3-of-4 share envelope can wrap the 32-byte master key. The README and the vault file both call the cryptography an un-audited prototype.

The desk does contain those four surfaces. The disagreement is about durability: the storage module can keep ciphertext, and the desk's first action on mount deletes that store and writes sample pins.

A person keeps private timeline notes encrypted on their own computer, can let the non-secret parts of those notes widen a read-only search of a Markdown folder, and can rebuild the encryption key only when three of four local recovery charts agree.

## Finished state

Inference / proposal for this same system. The person opens the existing Vite desk. It restores their encrypted pins instead of reseeding samples. Sample notes remain available as an explicit reset, which the desk already has for the note index. Search still defaults off. The ingest CLI still writes `staged-pins.json`, and the Ingest tab still encrypts only approved candidates. The Markdown folder stays read-only. Chart secrets move to the passphrase keyfiles the vault CLI already creates, and recovery uses any three of those files. Epoch refresh stays in the library. The UI keeps the prototype warning until a human review exists. The tests already written get executed outside this research rite.

## Gap

Product gap: `startFreshUnlockedSession` calls `clearVault("prism-desk-default-vault")` and encrypts `createSampleMemoryPins()` on mount (`src/components/pincushion/pincushion-desk.tsx` lines 483–531). PQ keys stay in component state. The download button saves the envelope only (lines 3222–3235). Live recovery uses three in-memory keypairs and omits chart index 2 (lines 1326–1332). `dropRawKeyAfterSeal` is false. The library functions `encryptChartKeypair`, `refreshVaultEpoch`, and `createLocalRefreshDeltas` are not referenced by the desk.

Polish gap: no LICENSE, no `.github` workflows, no UI test file, Google Fonts URLs in `index.html`, dev server on `0.0.0.0`, single hardcoded vault id. README "36" tests: SUPPORTED as a count of declarations (36). Execution: NOT_TESTED. External review: absent, and the authors say it is still required.

Library pieces that match the paper as source text: AES-256-GCM pins, IndexedDB ciphertext store, default-off expansion, RRF k = 60 with scoped weight 1.3, LAN allowlist, staging ingest. Those matches are file reads, not a green test run.

## Child sequence

### First

- See: a search box sitting on a stack of ordinary notes.
- Hear: This looks through your notes on your own computer.

### Second

- See: a locked reminder that the search does not open unless you allow it.
- Hear: The private words stay locked until you say yes.

### Third

- See: four keys, with a rule that any three can open the lock.
- Hear: If the everyday key is lost, three of the four spare keys can open it again.

## Evidence

- `README.md` — purpose, prototype boundary, layer map, "36" tests, ingest example
- `package.json` — scripts and direct dependencies
- `src/lib/pincushion/types.ts` — DEC-GATE-01 rules and schema `mnemonic-pincushion-v1`
- `src/lib/pincushion/pin-crypto.ts` — session, encrypt/decrypt, markdown export, hollow-vault bridge
- `src/lib/pincushion/pin-storage.ts` — `IndexedDbPinStore` and `InMemoryPinStore`
- `src/components/pincushion/pincushion-desk.tsx` — sample mount, read-only folder load, approval encrypt, in-session 3-of-4
- `src/lib/pincushion/query-planner.ts` — coarse facets and default-off plan
- `src/lib/pincushion/obsidian-index.ts` — three lanes and RRF
- `src/lib/pincushion/local-llm.ts` — loopback / RFC1918 / `.local` allowlist
- `src/lib/pincushion/ingest-orchestrator.ts` — four-stage function returning a bundle
- `src/lib/vault/hollow-center-vault.ts` — seal/unseal threshold, keyfiles, refresh
- `scripts/hollow-vault-cli.mjs` and `scripts/pincushion-ingest-cli.mjs`
- `index.html` — font host links
- `src/lib/pincushion/sample-data.ts` — 6 pins, 10 note paths
- `02-inventory.md` — helper language table, not rewritten here

## Inferences

- A real browser load would request Google Fonts because `index.html` links those hosts. NOT_TESTED.
- The dev script's `0.0.0.0` bind is a wider listen address than loopback. NOT_TESTED as a network exposure.
- Finished-state paragraphs are proposals. They are not claims that the desk already restores a vault.
- Draft PR #1 on GitHub describes an earlier RBM pass and claims a test run. That claim was not repeated here and is not evidence for this run.

## What we did not read

- lockfile body, shamir implementation line-by-line, share-wrapping internals, unread JSX, sample note bodies
- no dependency install, no `npm test`, no typecheck, no build, no browser session
- full-mode council was not run; this page is one Sanctum seat

## Next ring

- Full mode only when requested and separate execution is available. Not requested.
- Language experts only after G5 and an explicit commission. Not commissioned.
- Publish only the explicitly authorized mode and content; never merge or write to default. Authorized mode is a draft pull request of this ledger on `renaissance/rbm/20261210T000830Z-rbm-pincushion-9a6b`.
