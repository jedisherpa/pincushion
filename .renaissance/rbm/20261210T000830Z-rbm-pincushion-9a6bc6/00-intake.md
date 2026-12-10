# Intake — jedisherpa/pincushion

- run_id: 20261210T000830Z-rbm-pincushion-9a6bc6
- stage: RBM / Roman Bridge Method
- skill: roman-bridge-method-bot 1.1.0
- skill source: jedisherpa/renaissance-skills @ a95caa25570067ee5220822680ec3cabfb48aade
- skill file check: PACKAGE_MANIFEST.json records SKILL.md sha256 9964141ec0302ca74062b2e16f4c2a05831f889cc71c06d57d355d3cf9bbcf52, which matches the dispatch prefix 9964141ec030
- helper check: scripts copied for local execution matched the manifest hashes for common.py, inventory.py, languages.py, ledger.py, and normalize_target.py

## Normalized target

`scripts/normalize_target.py jedisherpa/pincushion` returned kind `github`, full_name `jedisherpa/pincushion`, url `https://github.com/jedisherpa/pincushion`, access_verified false, ref_verified false. The normalizer does not prove access.

`scripts/normalize_target.py /agent/repos/pincushion` returned kind `local`, path `/agent/repos/pincushion`, access_verified false. The directory exists and was used as the approved local checkout.

## Inputs accepted

| Input | Value |
| --- | --- |
| target | jedisherpa/pincushion |
| requested product ref | default branch `main` (no other ref was named) |
| scope | repository root |
| mode | sanctum (default; full was not requested) |
| publish | pr-branch |
| publish_consent | yes, bounded by the dispatch contract: research documents only, feature branch `renaissance/rbm/20261210T000830Z-rbm-pincushion-9a6b`, draft pull request, no merge and no application-source edits |
| output directory | `.renaissance/rbm/20261210T000830Z-rbm-pincushion-9a6bc6/` |

## Mode and execution

One assistant performed Sanctum. No separate code-reading agents were launched. Full-mode council seats and the three extra finished-picture letters are NOT_RUN for that reason, not because they failed. Language experts were not commissioned.

## Deviations from the skill default (disclosed)

1. The skill's default ledger location is outside the researched repository, and the adapter says not to write into that repository. The dispatch requires this ledger at the output directory above and a draft pull request of those documents. Application source, package manifests, and CI configs were not edited.
2. `ledger.py init` always mints a new run id and subdirectory. The dispatch already assigned this run id and directory. `run.json` was written with the init schema fields (`run_id`, `created_utc`, `supersedes`, `schema_version`, `skill_version`). Later pages use `ledger.py add`. `ledger.py seal` and `ledger.py verify` are used after the pages are final. `supersedes` is null: this is a new dispatch, not a revision of an older ledger's pages.
3. `inventory.py` refuses an `--out-dir` inside the source tree. Inventory was written to `/tmp/rbm-inventory-out` on the clean tree, then added into this run with `ledger.py add`.
4. `studio-cards.json` is an extra page required by the dispatch so Renaissance Visual Studio can render the walkthrough. It is not one of the skill's required ledger names.

## Human gate (no interactive wait)

Humans attest. This agent does not ratify the aim, the security boundary, or a merge. Open choices are listed in `15-handoff.md` and on the amber studio cards. The run stops after the draft pull request of research documents.
