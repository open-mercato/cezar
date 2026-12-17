# Issue resolver audit — 2026-12-17

Scheduled run (automation "Issue resolver"). Orchestrator task `951f2d6f`; fixes ship from
dispatched child tasks, one PR each, against `main`.

## Method

1. All open GitHub issues (`gh issue list --state open --limit 500`), filtered to unblocked ones.
2. Cross-checked every candidate against all ~220 open PRs (body/title `#N` references).
   An issue with a live, maintained PR is **not** re-fixed: a second PR would only compete with it.
3. Checked CI health of `main` (Nightly) and the release line `release/v0.20.x` (the newest line is
   `release/v0.21.x`; its backport label does not exist yet — see Outcome).
4. Supplemented with unclaimed crash-report groups from telemetry (last 7 days), since most open
   GitHub bugs are already covered.

## Not re-fixed (already handled)

| Issue | Why skipped |
| --- | --- |
| #2877 memory-limit stop recorded as done | Fixed by merged #2878; issue only needs closing |
| #2296, #2006, #2368, #2180, #2102, #2036, #2183, #1735, #1923, #1622, #2216, #2331, #2468, #2587, #2395, #2738, #2824, #2904, #2887 | Each has an open, recently updated PR (#2301, #2008, #2418, #2234, #2121, #2064, #2275, #2300, #2278, #1814, #2879, #2751, #2656, #2611, #2397, #2739, #2825, #2910, #2909) |
| #2226 release line red (webhook suite timeouts on `release/v0.20.x`, 2026-12-16) | PR #2233 open for exactly this |
| #1308, #1170, #2750 | Code exists only on unmerged PRs (#1289, #1162 chain, #2743); patches already posted on the issues |
| #1483 | Already implemented on `main` (sidebar version chip + self-update dialog) |

## Selected (10 bugs, 7 child tasks)

| # | Source | Item | Priority |
| --- | --- | --- | --- |
| 1 | GH #2886 | `runs/event-history` history reads go quadratic (45–90 s CPU per page) | high |
| 2 | CI | Nightly publish blocked: unhandled `ReferenceError: window is not defined` after `review-panel.test.tsx` teardown (run 49966623950) | high (blocks nightly) |
| 3 | telemetry f5c8a47a | `opencode serve exited before it started listening (exit code 1)` — 939×, every ~73 s with zero runs: a retry loop | high |
| 4 | telemetry 0196da15 | OpenCode `ECONNREFUSED` (same area as 3, same child) | medium |
| 5 | telemetry 5af5aec6 | Desktop: cockpit sidecar exits (status 0/1) before answering — regressed after #2652, 14 users | high |
| 6 | telemetry 5e8a4cbb | Antigravity: `gemini-3.8-flash-high` sent as model id, CLI rejects it | medium |
| 7 | telemetry 2cdce9ae | OpenCode: "timed out after 30m without any output" — 201× | medium |
| 8 | telemetry dfaf1373 | Claude: same 30 m idle kill (same child as 7) | medium |
| 9 | GH #2842 | Cockpit's own `gh` calls cannot be pointed at a wrapper (`CEZ_GH_BIN`) | low (reporter blocked on Windows) |
| 10 | telemetry 9306b861 | `claude not found on PATH` on 0.21.0-nightly, 2 users (same child as 6: runner resolution) | medium |

## Rules every child follows

- Your PR must NOT contain this audit file: `git rm .ai/runs/2026-12-17-issue-audit.md` on the PR
  branch and confirm with `gh pr diff <n> --name-only`.
- Work in your own worktree; first `npm ci`. Never `cd` to the main checkout.
- Root cause first (cite file:line), then the minimal fix, then a regression test that FAILS without
  the fix (`git stash push -- <src files>` → red → restore; see AGENTS.md "Prove the regression test
  fails without the fix").
- If the root cause is outside cezar (user's network, provider outage, the user's own CLI), do NOT
  invent a fix: report `partial`/`blocked` with the evidence. An honest "not a cezar bug" is a result.
- Validation gate, env-cleared (the cockpit leaks TMPDIR/TMP/TEMP and CEZ_* into the shell):
  ```bash
  E="env -u TMPDIR -u TMP -u TEMP $(env | grep -o '^CEZ_[A-Z_]*' | sed 's/^/-u /' | tr '\n' ' ')"
  $E npm run typecheck && $E npm test && $E npm run test:unit
  ```
  Run `npm run build && npm run test:package` too when you touched packaging, CLI or desktop code.
  Log to your run-scoped tmp dir, never a shared `/tmp/x.log`. A failure in a file you did not touch:
  re-run it alone on your branch and on `origin/main` before blaming or excusing it.
- Commit as `pat-lewczuk` (the repo's configured identity), conventional-commit subjects, end commit
  messages with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Branch `fix/<slug>`; push; open ONE **ready** PR against `main` with `gh pr create`. Body: root cause,
  fix, test proof (the red-without-fix run), validation results, `Fixes #N` for GitHub issues or the
  telemetry fingerprint for crash groups, and the backport decision. The newest line is
  `origin/release/v0.21.x`; its `backport release/v0.21.x` label does not exist yet (the label
  taxonomy is maintainer-owned, so do not create it): when the bug is on that line, write
  "Needs `backport release/v0.21.x` (label missing)" in the body; otherwise say why not. End the body with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- Labels: `bug`, `review`, exactly one `priority-*`, exactly one `risk-*`, `skip-qa` (no UI change)
  or `needs-qa` (UI change), plus `do-not-merge` (lifted after the orchestrator's final review).
- A new or changed `CEZ_*` env var updates `.env.example` (and `docs/reference.md` if user-facing)
  in the same commit.
- Telemetry: claim the group with the telemetry MCP `claim_error` (note: your branch) when you start,
  `mark_fix_ready` with the PR link when it is open; `release_error` if you stop without a fix.
  Never `resolve_error` (that is for after merge).
- Never merge, never push to `main` or `release/*`, never force-push someone else's branch.
- Report with `cez task report` (result ≤4000 chars, each evidence ≤400 chars): status, PR URL,
  root cause in one paragraph, the red/green test proof, gate results.

## Outcome

| Item | PR | Final review |
| --- | --- | --- |
| 1 #2886 history quadratic | #2912 | approve (CI re-run: timeout in untouched `relay/authorization.test.ts`) |
| 2 nightly blocker (issue #2911) | #2913 | approve |
| 3 opencode serve restart loop (f5c8a47a) | #2915 | **changes**: stderr tail inside `message` is read by auth latch / usage-limit parser; user Continue refused for up to 15 min after a fix. Kept `do-not-merge` + `changes-requested` |
| 4 ECONNREFUSED (0196da15) | — | not a cezar bug: OpenCode could not reach its provider |
| 5 desktop sidecar exit (5af5aec6) | #2914 | approve (ships with the next desktop-v* release; exit-1 cases undiagnosable from telemetry) |
| 6 antigravity stale model (5e8a4cbb) | #2916 | approve |
| 7+8 30 m no-output kills (2cdce9ae, dfaf1373) | #2917 | approve (Claude + OpenCode only; other runners likely share the parked-kill bug) |
| 9 #2842 CEZ_GH_BIN | #2918 | approve (minor: strip `{owner}/{repo}/{branch}` expansion in `gh api` path) |
| 10 claude not on PATH (9306b861) | — | not a nightly regression; possible misreport of a missing spawn cwd as "not on PATH" (unproven) |

Maintainer follow-ups: create the `backport release/v0.21.x` label and add it to #2912–#2917.
