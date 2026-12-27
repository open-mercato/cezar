# Issue resolver audit — 2026-12-27

Orchestrator run dfb1be52. Every open priority-high/medium GitHub bug already has an open fix PR
(checked with `gh pr list --state open --search <n>`), all stuck at REVIEW_REQUIRED. So this run
splits the 10 most urgent targets into:

- **New fixes (new PRs)** for the most frequent unclaimed telemetry error groups that are code bugs.
- **Independent verification** of the stuck fix PRs for the most urgent GitHub bugs: root cause
  confirmed, red/green regression proof, merge of `main` when behind, one evidence comment.

## Targets

| # | Target | Kind | Existing PR |
|---|--------|------|-------------|
| 1 | telemetry 03d889bc + 91eee20e — `cannot reach the cezar server (/api/v1/workspace/ui-state)` toast at page load (16×, 7 users) | new fix | — |
| 2 | telemetry 66ee23e3 — `run is not queued` 409 toast | new fix | — |
| 3 | telemetry 986180ce + f5c5ee85 — `gh: <detail>` 409 toast on a workspace route (Windows) | new fix | — |
| 4 | #3132 missing Codex executable leaves stalled runs queued | verify | #3133 |
| 5 | #3127 process sampling stops when one `ps` hangs | verify | #3128 |
| 6 | #3134 terminal snapshots freeze on one hung `ps` | verify | #3135 |
| 7 | #2928 memory limit counts shared memory per process | verify | #2929 |
| 8 | #3086 worktree cleanup backlog blocks health | verify | #3105 |
| 9 | #2296 run stays waiting after an unanswered ask | verify | #2301 |
| 10 | #3076 / #3075 unbounded fixture logging; #2930 release/v0.21.x red | verify | #3078, #3079, #3129 |

Skipped: #2006/#2008 (claimed `in-progress`, risk-high), #2368/#2418 (draft, needs Windows),
feature requests and blocked items.

## Child rules

See `.ai/runs/2026-12-27-issue-resolver-rules.md`.
