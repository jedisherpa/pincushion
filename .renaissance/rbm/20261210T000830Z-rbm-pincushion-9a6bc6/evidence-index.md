# Evidence index — 20261210T000830Z-rbm-pincushion-9a6bc6

| id | claim | label | source | notes |
| --- | --- | --- | --- | --- |
| E-001 | Repository is public jedisherpa/pincushion, default branch main, license null | SUPPORTED | connector get_repository | preflight |
| E-002 | Resolved commit c7c16379cab204417c04b0a59f4782f8c25dd87f equals HEAD, main, origin/main, and the connector commit | SUPPORTED | local git rev-parse; connector get_commit | tree 7fbd84ba20fe82b7af497c1b202461c70bbf2eae; no parent |
| E-003 | Working tree was clean at bind and listed the same 29 paths as git ls-tree | SUPPORTED | git status with fsmonitor disabled; git ls-tree | before ledger writes |
| E-004 | Inventory coverage complete_with_declared_exclusions, exit 0, 28 files, omissions .git and package-lock.json | SUPPORTED | 02-inventory.md | fingerprint is not a Git SHA |
| E-005 | README describes encrypted pins, read-only Markdown search, 3-of-4 recovery, and staged ingest, and calls the work an un-audited prototype | SUPPORTED | README.md lines 3–33 | agrees with vault header lines 22–23 |
| E-006 | DEC-GATE-01 excludes vault-only pins and anchorNote from expansion | SUPPORTED | src/lib/pincushion/types.ts lines 5–11; query-planner.ts extractCoarseFacets and allowPincushion false branch | file read, not a test run |
| E-007 | Desk mount clears prism-desk-default-vault and writes sample pins | SUPPORTED | src/components/pincushion/pincushion-desk.tsx lines 483–531 | contradicts a durable-archive reading of the UI |
| E-008 | IndexedDB store can persist ciphertext records | SUPPORTED | src/lib/pincushion/pin-storage.ts IndexedDbPinStore | capability of the class, not proof the desk uses it across reloads |
| E-009 | Desk recovery keeps four chart secrets in React state and downloads the envelope only | SUPPORTED | pincushion-desk.tsx lines 1266–1332 and 3222–3245 | dropRawKeyAfterSeal false |
| E-010 | Passphrase keyfiles and epoch refresh exist and are wired in the vault CLI, not in the desk | SUPPORTED | hollow-center-vault.ts encryptChartKeypair, refreshVaultEpoch, createLocalRefreshDeltas; scripts/hollow-vault-cli.mjs | desk has no references |
| E-011 | Three-lane search uses RRF k = 60 and scoped weight 1.3 | SUPPORTED | src/lib/pincushion/obsidian-index.ts lines 20 and 509–518 | |
| E-012 | Local LLM fetch is refused for public hosts before fetch | SUPPORTED | src/lib/pincushion/local-llm.ts isAllowedLocalLanUrl | source of the check |
| E-013 | index.html requests fonts from fonts.googleapis.com and fonts.gstatic.com | SUPPORTED | index.html lines 6–12 | browser contact NOT_TESTED |
| E-014 | Dev server script binds 0.0.0.0 port 5175 | SUPPORTED | package.json scripts.dev | reachability NOT_TESTED |
| E-015 | README "36" tests matches 36 test( or it( declarations | SUPPORTED | five *.test.ts files; package.json test script | execution NOT_TESTED |
| E-016 | npm test, typecheck, build, and the browser desk passed | NOT_TESTED | not run; node_modules absent | skill forbids install and repository scripts |
| E-017 | Draft PR #1 reported a passing test run for an earlier RBM id | SUPPORTED | connector list of open PR #1 body | that sentence is not E-016 |
| E-018 | Sample set is 6 pins and 10 markdown paths | SUPPORTED | src/lib/pincushion/sample-data.ts | bodies not copied into the ledger |
| E-019 | No LICENSE file and no .github workflow directory | SUPPORTED | git ls-tree; connector license null | |
| E-020 | Purpose-test sentence is attested by a human | NOT_TESTED | 12-aim.md | agent draft only |
| E-021 | Finished picture (restore on open, keyfiles, review still labeled) | Inference | 14-when-done.md | proposal, not current behavior |
| E-022 | Draft PR #2 was opened for this ledger | SUPPORTED | publication tool result | https://github.com/jedisherpa/pincushion/pull/2 |
| E-023 | Skill helpers matched manifest hashes and SKILL.md hash prefix 9964141ec030 | SUPPORTED | PACKAGE_MANIFEST.json at renaissance-skills a95caa25570067ee5220822680ec3cabfb48aade; local sha256 of fetched scripts | |
| E-024 | Two materially different repositories have proven this skill | NOT_RUN | this run studied only pincushion | same-repo draft PR #1 is not a second target |
