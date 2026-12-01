# Rules for every child of the 2026-12-01 issue-resolver run

You were dispatched by the orchestrator task 999ac9f8. Read this whole file first.

## Setup
- Your worktree is fresh: run `npm ci` before any test or build.
- Before `npm test`, clear the temp/env vars that break unrelated tests:
  `env -u TMPDIR -u TMP -u TEMP $(env | grep -o '^CEZ_[A-Z_]*' | sed 's/^/-u /') npm test ...`
  Never write logs into a shared `/tmp`; use a directory under your own worktree's ignored `temp/`.
- Read `AGENTS.md` (repo rules: zero config, HTTP contract in `packages/contract`, comment style, `.env.example` for any `CEZ_*`).

## The work, per issue
1. **Root cause.** Reproduce or confirm on current `origin/main` (read the code the issue names; it may have moved). If the issue is already fixed on main, or no longer valid, do NOT write code: comment the evidence on the issue and report `done` with "no change needed".
2. **Fix.** Smallest change that removes the root cause. No scope creep. Follow the specs under `.ai/specs/` that cover the area.
3. **Test.** Add a regression test that fails without the fix (prove it: revert source files only, run the test, see red, restore). Run the targeted tests, then the full gate in order: `npm run typecheck`, `npm test`, `npm run test:unit`, `npm run build`. Run `npm run test:package` too if you touched the CLI/packaging. Re-run any red unrelated test file in isolation on both `origin/main` and your branch before blaming or excusing it.
4. **PR.** Branch `fix/<issue>-<slug>` (or `feat/…` for features) off `origin/main` — your worktree branch is fine to rename/push. Commit as the configured git user, conventional commit subject, end the message with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Push and open a **ready (non-draft)** PR against `main` with `gh pr create`. Body: what changed (few lines), root cause, tests run with results, `Fixes #<n>` (or `Refs #<n>` when partial), backport decision (see AGENTS.md § Validation: find newest `origin/release/v*`; if the bug exists there, add label `backport release/vX.Y.x`, else say why not), and end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
   Labels: `review`, one category (`bug`/`feature`/`refactor`/`security`/`documentation`), exactly one `priority-*`, exactly one `risk-*`, and `skip-qa` (low-risk, no user-facing change) XOR `needs-qa` (user-facing behaviour changed). Also add `do-not-merge` — the orchestrator lifts nothing; a maintainer reviews it.
   One PR per issue unless your order says to bundle.
5. **Check for collisions** before opening: `gh pr list --state open --search "<issue number>"`. If someone opened a PR for the same issue meanwhile, stop and report `blocked` with the PR number.

## Never
- Never push to `main` or `release/*`, never merge any PR, never force-push someone else's branch.
- Never open a PR whose gate you did not run; if a gate step is blocked, say so in the PR body and in your report.
- Never paste secrets or env values.

## Report
Finish with `node "$CEZ_BIN" task report --status done|partial|failed|blocked --result "<what, PR URL, root cause in one line>" --evidence "<command → result>" ...`
(result ≤4000 chars, each evidence ≤400 chars). Be honest: `done` only when the PR is open and the gate is green.
