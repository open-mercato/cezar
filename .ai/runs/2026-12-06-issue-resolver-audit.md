# Issue resolver audit — 2026-12-06

Scheduled `Issue resolver` run. Audited all 189 open issues against open PRs (`main` @ `d7ccaf1b0`).

## Finding

Almost every open bug already has an open fix PR. The high-priority ones (#2382 → #2675,
#2296 → #2301, #2289 → #2298, #2105 → #2106, #798 → #2676) are **mergeable and waiting
for review**, not for a new fix. Writing duplicate PRs for them would only add noise, so this
run targets the urgent issues that have **no working fix in flight**.

Not actionable on `main` today: #2558 (code only on unmerged #2447), #1308 (code only on
unmerged #1289), #2095 (duplicate of #1752 → PR #1754), #1483 (already implemented on main),
#2006 (PR #2008 claimed `in-progress` by the maintenance bot).

## Selected work (one dispatched child each)

| # | Issue | Kind | Approach |
|---|-------|------|----------|
| 1 | #2678 Tasks table PR/issue chip inert when known only by number | bug | new fix PR |
| 2 | #2658 CEZ:ASK option label limit 60 chars | feature (ready) | new PR |
| 3 | #2660 per-run `baseBranch` on `POST /runs` | feature | new PR |
| 4 | #2557 Windows cleanup skill dirs from `PROVISION_SKILL_DIRS` | refactor | new PR |
| 5 | #2368 Codex read-only reviews on Windows (priority-high, security) | bug | rescue conflicting PR #2418 |
| 6 | #2619 macOS privacy prompts for cezar-spawned sessions | bug | rescue conflicting PR #2622 |
| 7 | #1499 interactive runs have no liveness bound mid-turn | bug | verify vs #2670 stall watchdog, pin with tests / fix gap |

## Rules every child follows

1. Read `AGENTS.md` first. Work only inside your own worktree; never touch other worktrees,
   `main`, `release/v*`, or the shared `~/.cezar`.
2. Root cause first: reproduce or prove the defect from the code on current `origin/main`
   (cite file:line). If it is already fixed or not actionable, report `blocked`/`done` with
   evidence instead of inventing work.
3. Fix minimally. Every code change gets a unit test; prove the regression test fails without
   the fix (`git stash push -u -m <unique-tag>` only with the SHA recipe from AGENTS, or a WIP
   commit — never bare `git stash pop`).
4. Validation: `npm ci` first (dispatched worktrees have no node_modules). Run targeted tests,
   then `npm run typecheck`, `npm test`, `npm run test:unit`. Before `npm test`, unset
   `TMPDIR TMP TEMP` and every `CEZ_*` var: `env -u TMPDIR -u TMP -u TEMP $(env | grep -o '^CEZ_[A-Z_]*' | sed 's/^/-u /') npm test`.
   Re-run any failing file on `origin/main` too before blaming your diff. `npm run build` +
   `npm run test:package` when you touched packaging/CLI.
5. Commit as the configured git user (do not change git identity). Conventional commit
   subject. End messages with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
6. Open the PR yourself against `main` with `gh pr create` from a branch named
   `fix/<slug>` or `feat/<slug>` (push your cezar branch under that name). Body: what changed
   in a few lines, root cause, tests, `Fixes #N`, backport decision (newest line:
   `git branch -r --list 'origin/release/v*'`; label `backport release/vX.Y.x` if the bug's code
   is on that line, else say why not). Apply labels: `review`, one `priority-*`, one `risk-*`,
   `skip-qa` or `needs-qa`. Add `do-not-merge` (owner's auto-merge automations can outrun review).
   End the body with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
7. Rescue children (existing PR): do NOT open a second PR. Merge `origin/main` into the PR
   branch (no force-push, no history rewrite), resolve conflicts preserving both sides' intent,
   re-run validation, push, and post one comment summarising the rescue.
8. Temp files: use your task's own TMP dir, never shared `/tmp`. Kill only processes you
   started, by pid.
9. Report with `node "$CEZ_BIN" task report` (result ≤4000 chars, each evidence ≤400 chars):
   root cause, fix, tests run and their output, PR URL.
