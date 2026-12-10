# Source identity — jedisherpa/pincushion

- source kind: `local-git`
- connector role: preflight metadata and commit corroboration only. A connector read is not a clone. This run did not clone pincushion.
- local path: `/agent/repos/pincushion`
- requested ref: `main`
- resolved commit: `c7c16379cab204417c04b0a59f4782f8c25dd87f`
- tree: `7fbd84ba20fe82b7af497c1b202461c70bbf2eae`
- parents: none (root commit)
- author date: 2026-12-06T23:23:49Z
- subject: feat: initial standalone Prism Desk Mnemonic Pincushion (Phases 1-3 + Hollow Center 3-of-4 PQ + Local LLM & Clef ingestion)
- default branch: `main`

## Ref check

Read-only Git, with `core.fsmonitor` blanked for the status read:

- `git rev-parse HEAD` = `c7c16379cab204417c04b0a59f4782f8c25dd87f`
- `git rev-parse main` = the same SHA
- `git rev-parse origin/main` = the same SHA
- connector `get_commit` for that SHA returned the same SHA, the same tree, and no parents
- `git status --porcelain=v1 --untracked-files=all` was empty at this bind
- `git ls-tree -r --name-only HEAD` listed 29 paths, matching the working tree before any ledger file was added

The checkout branch at inspection was already `renaissance/rbm/20261210T000830Z-rbm-pincushion-9a6b`, pointing at the same commit as `main`. This run did not checkout, reset, pull, or install dependencies. That branch name is the publication branch required by the dispatch. It is not a different product ref.

## Dirty state

Clean at G1. Inventory ran after this check and before ledger pages were added. Pages written afterward are research artifacts on the publication branch. They are not part of commit `c7c16379cab204417c04b0a59f4782f8c25dd87f`.

## What this identity is not

The snapshot fingerprint in `02-inventory.json` is not this commit SHA. Git metadata was omitted from the inventory by the helper's directory exclusion, which is expected.
