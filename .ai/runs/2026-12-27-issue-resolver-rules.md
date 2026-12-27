# Ground rules for issue-resolver children (2026-12-27)

Repo: open-mercato/cezar. Read AGENTS.md (Validation, Comments sections) first.

## Setup
- Run `npm ci` in your worktree first (it has no node_modules).
- Logs/scratch go under your own `.ai/cezar/tmp/<your runId>/` or a dir OUTSIDE any git repo,
  never shared `/tmp/<fixed name>`.
- Run tests with the env cleared, or ~10 unrelated tests fail:
  `env -u TMPDIR -u TMP -u TEMP $(env | grep -o '^CEZ_[A-Z_]*' | sed 's/^/-u /' | tr '\n' ' ') npm test -- <paths>`
- Lean: run only the test files covering your change plus `npm run typecheck`. No full suite.
- Use `npm test`, never `npx vitest`.

## New-fix children
1. Confirm the bug still exists on `origin/main` and that no open PR already fixes it
   (`gh pr list --state open --search "<keyword>"`). If one does, verify that PR instead (below).
2. Find the ROOT cause (server side too, not only the toast). Explain it in the PR body.
3. Fix minimal, add a regression test, and prove it red without the fix / green with it.
4. Commit as the repo's git user, conventional commit subject; push a `fix/<slug>` branch;
   open a ready PR against `main` with labels: `bug`, one `priority-*`, one `risk-*`,
   `skip-qa` or `needs-qa`, `review`. Add `backport release/v0.21.x` if the code exists on
   `origin/release/v0.21.x`, else say why not in the body. Body ends with
   `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
5. Telemetry: after opening the PR, if the telemetry MCP tools are available, call
   `mark_fix_ready` with the PR URL for the fingerprints you were given. Do not resolve.

## Verify children (existing PR)
1. `gh pr checkout <n>` in your worktree (fork PRs: `git fetch origin refs/pull/<n>/head`).
2. Confirm the root cause the PR claims against the issue and code on `origin/main`.
3. Red/green: run the PR's regression test against the unfixed source (revert only the source
   files in a scratch commit or separate worktree — never bare `git stash`), confirm red; then
   green on the PR head. Run typecheck.
4. If the branch is behind/conflicting with `main` AND it is a same-repo branch, merge
   `origin/main` in (no rebase, no force push), re-run the tests, push normally. Never push to a
   fork. Never force-push.
5. Post exactly ONE comment per PR headed `🤖 Issue resolver verification (2026-12-27)` with: root
   cause confirmed (yes/no), red/green evidence (commands + counts), head SHA verified, any
   defects found. Do not approve, merge, or change labels other than noting findings.
6. If you find a real defect in a same-repo PR, fix it with a new commit (tests included) and
   say so in the comment.

## Never
Merge any PR, push to `main` or `release/*`, force-push, delete branches, or touch other PRs.

## Report
`node "$CEZ_BIN" task report --status done|partial|failed|blocked --result "..." --evidence "..."`
Result ≤ 4000 chars; EACH evidence string ≤ 400 chars. Include PR numbers/URLs and head SHAs.
If `cez task` says `unknown project` or `fetch failed`, retry with `CEZ_API_URL=http://172.17.0.1:4321`.
