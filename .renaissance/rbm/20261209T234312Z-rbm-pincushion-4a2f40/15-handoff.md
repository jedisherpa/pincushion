# 15 — Handoff

Run: `20261209T234312Z-rbm-pincushion-4a2f40`  
Stage: RBM  
Repo: `jedisherpa/pincushion`  
Base: `c7c16379cab204417c04b0a59f4782f8c25dd87f` on `main`  
Feature branch: `renaissance/rbm/20261209T234312Z-rbm-pincushion-4a2f`  
Output directory: `.renaissance/rbm/20261209T234312Z-rbm-pincushion-4a2f40/`

Prepared for a Da Vinci briefing. This handoff is not a ratification.

## Readiness

The repository is a single-commit engineering prototype with a coherent library and a large untested desk. Library tests and the TypeScript check are green in this environment. Product persistence, browser behavior, production bundle emit, CI, and cryptographic review are not established.

Use the briefing to decide demo-versus-durable behavior before any feature work. The highest-leverage fact is that the desk deletes and reseeds the default vault on every mount, so IndexedDB is not yet a user archive.

## What to open first

1. `08-canon.md` in this directory — what the repo is, what this run verified, the gaps, the invariants.
2. `src/lib/pincushion/types.ts` — DEC-GATE-01 comments and the pin / search types.
3. `src/components/pincushion/pincushion-desk.tsx` — `startFreshUnlockedSession`, `handleLockAndZeroize`, `handleSealMvmkPq`.
4. `README.md` — the security boundary paragraph. Keep that boundary in the briefing.
5. `14-when-done.md` — the five decisions that close the next stage.

## Verified in this run

| Check | Observation |
| --- | --- |
| `npm ci --ignore-scripts` | Exit 0. npm audit line: `found 0 vulnerabilities`. |
| `npm test` | 36 pass, 0 fail, 0 skipped. |
| `npm run typecheck` | Exit 0. |
| Browser, Computer Use, `npm run build`, live LLM | Not run. |

No application source, package manifest, or CI file was modified. `node_modules/` is gitignored.

## Carry forward, do not soften

- Prototype crypto only. `hollow-center-v1` tests passed, including tamper and RFC vector cases. That is not an external review.
- Vault-only pins and `anchorNote` stay out of query expansion and LAN prompt bodies. Tests cover the library path. The desk was not executed.
- Ingest stages candidates. Approval is a separate UI step.
- Vault CLI passphrase-on-argv and optional plaintext key files are a different secret policy than the ingest CLI.
- No license and no CI. The next implementation stage needs a human choice before adding either.

## Suggested briefing outline

1. One-sentence product: local encrypted timeline pins that steer a read-only Markdown search, with optional LAN models and 3-of-4 recovery.
2. What is already proven by `npm test` (canon section “What works today”).
3. Decision A/B on mount wipe and decision on where chart secrets live (`14-when-done.md`).
4. Explicit non-goals: no Obsidian writes, no cloud pin plaintext, no security ratification from this RBM packet.
5. First implementation slice, only after those decisions: persistence that survives reload, plus a test that mounts the store without `clearVault`, still outside any claim of a finished crypto audit.
