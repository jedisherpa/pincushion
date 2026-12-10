# Seat

## Q1 Purpose

What is the core purpose this piece of software is built to achieve?

The README, the package description, and the TypeScript contracts describe one job: a person keeps a private timeline of "memory pins" encrypted on their own machine, optionally uses the coarse parts of those pins to improve search over a read-only folder of Markdown notes, and can recover the master key with a 3-of-4 local share set. Ingestion of documents and transcripts is part of that job, and it stops at a review queue until the person approves a candidate. `README.md` lines 5–7 and `src/lib/vault/hollow-center-vault.ts` lines 22–23 both say the cryptographic construction is a prototype and is not itself a proof of whole-system security. The desk implements the four named surfaces (search, pins, ingest, LAN/PQ), so this is not a brochure for a product the tree lacks. The rupture is narrower: the README's persistence sentence ("persisted ciphertext-only in IndexedDB") describes the storage module, while `startFreshUnlockedSession` in `pincushion-desk.tsx` clears that database and writes sample pins on every mount.

Purpose test: A person keeps private timeline notes encrypted on their own computer, can let the non-secret parts of those notes widen a read-only search of a Markdown folder, and can rebuild the encryption key only when three of four local recovery charts agree.

## Q2 Finished state

What would this repository's software stack work like in its finished state?

Inference, as a completion of this same stack, not a replacement: the person opens the Vite desk on their own computer. The page restores the encrypted pin store instead of deleting it, and sample pins are loaded only when asked. Search of the Markdown folder still starts with the pincushion toggle off. Turning it on shows removable chips and still withholds `anchorNote` and vault-only pins. A local LAN model may suggest extra search terms; a public model URL is still refused. Dropping documents or running the ingest CLI produces a staging bundle; nothing new is encrypted into the store until the person approves it. The Markdown folder is never written. The four chart secrets live in passphrase keyfiles, which `hollow-vault-cli.mjs` and `encryptChartKeypair` already know how to make, and the desk can recover with any three of those files. Epoch refresh stays available from the library. The screen still says the vault is un-audited until a human cryptographer says otherwise. The 36 tests already in the tree have been run by a person on a machine they trust.

## Q3 Gap

What is the gap between where we are now and that finished state?

Missing product, supported by the desk file: startup calls `clearVault` and reseeds sample pins (`pincushion-desk.tsx` lines 483–531), so IndexedDB is not yet a durable personal archive in the running UI. The storage class itself can persist ciphertext (`pin-storage.ts` `IndexedDbPinStore`). Chart secret keypairs are held in React state, the download control saves only the envelope JSON (lines 3222–3235), and the live recovery demo uses three of those in-memory keys (lines 1326–1332). Passphrase keyfiles and epoch refresh exist in `hollow-center-vault.ts` and the vault CLI and are not called by the desk.

Missing polish, not a new product: no LICENSE file; no CI workflow directory; no component test in the `npm test` glob; `index.html` requests Google Fonts; `package.json` publishes the dev server on `0.0.0.0`; one vault id is hardcoded. The README's "36" tests match 36 declarations in five `*.test.ts` files. Execution of those tests, typecheck, build, and the browser desk is NOT_TESTED in this run. External cryptographic review is requested by the README and is not in the tree. That absence is a review gap, not evidence that the primitives are absent.

Pieces that exist and already match the paper for library behavior, as source, not as a passed run: per-pin AES-256-GCM with AAD (`pin-crypto.ts`), default-off query expansion (`query-planner.ts`), 3-lane fusion with `RRF_K = 60` (`obsidian-index.ts`), LAN URL allowlist (`local-llm.ts`), and a pipeline that returns a staging bundle (`ingest-orchestrator.ts`).

## Q4 Child sequence

What would a child with no context need to see and or hear first, then second, then third, in order to understand what this is for?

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

- `README.md` lines 3–33 — four layers, prototype boundary, IndexedDB persistence claim, 36 tests, ingest CLI
- `package.json` — scripts, dependencies, dev host `0.0.0.0:5175`
- `src/lib/pincushion/types.ts` lines 5–11 — DEC-GATE-01 rules
- `src/lib/pincushion/pin-crypto.ts` — `MvmkSession`, AES-GCM, `sealMvmkToHollowVault`, markdown export
- `src/lib/pincushion/pin-storage.ts` lines 116–122 and 292–296 — IndexedDB store and browser-or-memory factory
- `src/components/pincushion/pincushion-desk.tsx` lines 380–386, 483–531, 912–962, 1266–1363, 3222–3245 — sample startup, clear-on-mount, read-only folder load, in-memory 3-of-4 demo, envelope download
- `src/lib/pincushion/query-planner.ts` lines 395–446 — vault-only exclusion and default-off expansion
- `src/lib/pincushion/obsidian-index.ts` lines 20 and 509–543 — RRF k and lane weights
- `src/lib/pincushion/local-llm.ts` lines 1–14 and 50–172 — LAN allowlist
- `src/lib/vault/hollow-center-vault.ts` lines 12–24, 608–619, 691–701, 839–888, 1064–1094 — prototype header, 3-of-4 default, keyfiles, distributed refresh
- `scripts/hollow-vault-cli.mjs` lines 1–12 — keygen, seal, unseal, refresh, verify
- `scripts/pincushion-ingest-cli.mjs` lines 1–21 and 81–92 — staging output, no CLI API keys
- `index.html` lines 6–12 — Google Fonts links
- `src/lib/pincushion/sample-data.ts` — 6 sample pins and 10 note paths
- five `*.test.ts` files — 36 declared cases (8 + 6 + 13 + 6 + 3)

## Inferences

- Opening the page in a browser would contact Google for fonts — inferred from the stylesheet URLs in `index.html`. A browser pass would confirm it. NOT_TESTED.
- Binding Vite to `0.0.0.0` makes the dev server reachable on other interfaces of the machine — inferred from the script flag. NOT_TESTED.
- A reload today cannot be a person's long-term vault, because the mount path clears the store before any restore — inferred by reading `startFreshUnlockedSession` against `IndexedDbPinStore`. The inference is about behavior of that call sequence, not about a run of the UI.
- Finished-state bullets in Q2 are proposals for this same system. They are not current behavior.

## What I did not read

- `package-lock.json` body (inventory omitted it as a lockfile)
- every JSX line of `pincushion-desk.tsx`
- the body of share wrapping inside `hollow-center-vault.ts`
- `gf256-shamir.ts` line by line
- sample note Markdown bodies
- any installed `node_modules`
- test, typecheck, or build output
- the running browser desk
