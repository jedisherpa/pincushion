# Ecosystem brief — jedisherpa/pincushion

## 1. Identity

Public GitHub repository jedisherpa/pincushion. Local checkout `/agent/repos/pincushion`. Default branch `main`. Resolved commit `c7c16379cab204417c04b0a59f4782f8c25dd87f`. License field on the repository object is null, and no LICENSE file is in the tree.

source: connector get_repository; `01-source.md`; inventory omission list has no LICENSE path
confidence: observed

## 2. Declared purpose

The root README is the only vision document the walk found. Verbatim:

"Local-first, end-to-end encrypted personal timeline memory vault (Tier 1) that drives faster, more coherent, timeline-aware searches over a read-only Obsidian Markdown vault (Tier 2), backed by Hollow Center 3-of-4 Post-Quantum Recovery and a Local LLM + Clef multi-agent document & transcript ingestion pipeline."

"Standardized post-quantum and symmetric primitives do not by themselves prove whole-system security or bug-free implementation. Treat this repository as an engineering prototype ready for integration, local testing, and external cryptographic review."

`package.json` description repeats the same product sentence in one line.

source: `README.md` lines 3–7; `package.json` field `description`
confidence: observed

## 3. Domain and problem space

The tree is a browser desk plus a TypeScript library for a single person's timeline memory. Private "pins" are encrypted, a folder of Markdown notes is indexed only in memory, and search can optionally borrow coarse pin facts (chapter, dates, aliases, tags) without copying the private note body. A second layer splits the master key into four shares. A separate pipeline turns documents and transcripts into staged pin candidates that stay uncommitted until a person approves them.

source: `README.md`; `src/lib/pincushion/types.ts`; `src/lib/pincushion/pin-crypto.ts`; `src/lib/pincushion/obsidian-index.ts`; `src/lib/vault/hollow-center-vault.ts`; `src/lib/pincushion/ingest-orchestrator.ts`
confidence: observed

## 4. Who it is for

One person operating their own browser and, optionally, the Node command-line tools. The desk hardcodes one vault id, `prism-desk-default-vault`. There is no account system, no server process in the tree, and no multi-tenant schema.

source: `src/components/pincushion/pincushion-desk.tsx` (`MEMORY_VAULT_ID`); `package.json` scripts
confidence: observed

## 5. Runtime and platform

TypeScript library, React 19 interface built with Vite, Tailwind, and a single mount in `src/main.tsx`. README names Node.js 22+. `package.json` scripts: `dev` on port 5175, `preview` on port 4175, `typecheck` via `tsc --noEmit`, `test` via `node --test` on `src/lib/pincushion/*.test.ts` and `src/lib/vault/*.test.ts`, plus `ingest` and `vault` CLIs. Browser storage is IndexedDB database `mnemonic-pincushion-db`. Cryptography uses Web Crypto and `@noble/curves` / `@noble/post-quantum`. `node_modules` is not in the checkout. This run did not install it.

source: `package.json`; `README.md` lines 36–50; `src/lib/pincushion/pin-storage.ts` lines 3–7; inventory
confidence: observed

## 6. Adjacent ecosystem

Direct dependencies: `@noble/curves`, `@noble/post-quantum`, `lucide-react`, `react`, `react-dom`. Dev dependencies: Tailwind 4, Vite 7, TypeScript 5.8, React types. Named neighbors that are not npm packages: an Obsidian vault treated as a passive `.md` directory; an OpenAI-compatible local model defaulting to `http://localhost:11434/v1` and `llama3.2:3b`; an optional Clef endpoint defaulting to `http://localhost:3100/v1/chat/completions`. Primitives named in the vault file: ML-KEM-768, X25519, HKDF-SHA256, ML-DSA-65, Ed25519, AES-256-GCM, Shamir over GF(2^8).

source: `package.json`; `README.md` lines 21–32 and 54–66; `src/lib/vault/hollow-center-vault.ts` lines 12–24; `src/lib/pincushion/local-llm.ts` lines 1–14
confidence: observed

## 7. Paper trail

| Path | Gist |
| --- | --- |
| `README.md` | Four-layer architecture, security-boundary paragraph, quick start, ingest CLI example |
| `package.json` | Same purpose sentence and the scripts that would build, test, and ingest |
| `src/lib/pincushion/types.ts` | DEC-GATE-01 invariants at the top of the shared contract |
| `src/lib/vault/hollow-center-vault.ts` | Header states the vault is an un-audited prototype |
| `src/lib/pincushion/sample-data.ts` | Comment describes 6 sample pins and 10 sample notes |
| `scripts/hollow-vault-cli.mjs` | CLI help repeats "un-audited prototype" |
| `scripts/pincushion-ingest-cli.mjs` | Staging CLI; refuses API keys on the command line |
| `index.html` | Page title "Prism Desk · Mnemonic Pincushion" and a Google Fonts stylesheet link |

No `docs/`, `VISION`, `ROADMAP`, `ADR`, `CONTRIBUTING`, `AGENTS.md`, or `.github/` tree exists in the commit.

source: vision walk of the 29 tracked paths; file reads listed in `03-context-pack.md`
confidence: observed

## 8. What we did not read

Inventory included 28 regular files and omitted `.git` and `package-lock.json`. The lockfile body was not read. `src/components/pincushion/pincushion-desk.tsx` is 3274 lines; this pass read the state model, mount effect, vault-folder loader, pin save/export, ingest approval writes, and the seal/recover/download handlers, not every presentational line. `hollow-center-vault.ts` seal, unseal, epoch refresh, keyfile, and distributed-refresh functions were read; the share-wrapping helper body was not line-read. `gf256-shamir.ts` was identified by its exports, not line-read. Sample Markdown bodies inside `sample-data.ts` were not copied. No issue template exists in the tree. Draft PR #1 was read as connector context only.

source: inventory; this run's read set
confidence: observed
