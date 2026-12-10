# Preflight — jedisherpa/pincushion

- retrieval: GitHub connector `get_repository` and `get_commit` in this run. The commit object was confirmed at local clock 2026-12-10T00:11:49Z. The repository object was read earlier in the same run, before that clock read.
- access method: cursor-github authenticated read (not a clone performed by this run) plus an approved local Git checkout already present at `/agent/repos/pincushion`
- result: repository object and commit object both returned. Not a 404.

## Repository object

| Field | Value |
| --- | --- |
| full_name | jedisherpa/pincushion |
| visibility | public |
| private | false |
| default_branch | main |
| html_url | https://github.com/jedisherpa/pincushion |
| description | Prism Desk × Mnemonic Pincushion — Local-first E2EE personal timeline memory vault with read-only Obsidian 3-lane RRF search, Hollow Center 3-of-4 PQ recovery, and Local LLM + Clef multi-agent ingestion pipeline. |
| license | null |
| language | TypeScript |
| created_at | 2026-12-06T23:21:31Z |
| pushed_at | 2026-12-09T23:46:02Z |
| size | 127 |
| open_issues_count | 1 |
| archived | false |
| fork | false |

The open item counted by GitHub is draft pull request #1, titled "RBM audit: pincushion library canon and desk gaps", from an earlier run id `20261209T234312Z-rbm-pincushion-4a2f40`. That pull request is connector context. It is not in commit `c7c16379cab204417c04b0a59f4782f8c25dd87f`. This run does not treat that pull request's test-pass sentence as execution evidence.

## Requested ref

Default branch `main`. No tag or alternate SHA was requested. Ref verification is recorded in `01-source.md` after local Git inspection. The normalizer's `ref_verified: false` is the helper's default before that inspection, not the G1 result.
