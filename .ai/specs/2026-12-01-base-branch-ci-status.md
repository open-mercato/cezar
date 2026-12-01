# Base-branch CI status

> Depends on: `2026-07-24-monitoring-session-auto-wake.md` (#2040 PR watch)

## TLDR

On a repository without a merge queue the base branch is often red, and a contributor cannot tell
whether a failing PR broke CI or inherited a red base, or when the base is fixed. Cezar reads the
base branch's CI verdict with one `gh run list`. The cockpit shows it, tags PR checks that also fail
on the base, and a task monitoring its PR wakes once the base turns from red to green.

## The verdict

- Source: `gh run list --branch=<base> --event=push --limit=100` with the user's own `gh` auth.
- Per workflow, the newest **decisive** run decides: `success` → passing; `failure`,
  `timed_out`, `startup_failure` → failing. Cancelled, skipped, neutral and unfinished runs never
  decide. On open-mercato's `main`, 85 of the latest 100 CI runs were cancelled by a newer push,
  so the tip's own state is almost never a verdict.
- A workflow whose newest run of any kind is more than 7 days older than the window's newest run
  is dropped as retired or renamed, so a dead workflow's last failure cannot pin the branch red.
- Branch state: `failing` if any workflow fails, `passing` if at least one decided and none fails,
  `unknown` otherwise. `failingSince` is the oldest failure of the current streak; `running` marks
  a newer run in flight.
- Failed job names: one `gh run view <id> --json jobs` per failing workflow, at most 3; an
  unreadable job list keeps the verdict and drops the names.
- Cache: 2 minutes per project and branch, in-flight requests shared, failures never cached. The
  cockpit and every parked monitor in a project cost one `gh run list` per window.

`GET /api/v1/github/base-ci?branch=<name>&refresh=1` serves it (`githubBaseCiResponseSchema`);
`branch` defaults to the repo's default branch. An unreadable forge gives `{ available: false, reason }`.
A branch name is refused when it has what `git check-ref-format` forbids or a leading dash, so it can
never reach `gh` as a flag.

## Cockpit

- GitHub tab header: a status pill `main · green` / `main · red since 18:29`, linking to the
  deciding run, pulsing while a newer run is in flight. It re-reads every 3 minutes while mounted
  and visible. That polls instead of using a WebSocket topic because topics are workspace-level and
  this verdict is per project.
- Merge panel: requested only when an open PR has a failing check. Failing checks whose name is a
  failed job on the base get an **also failing on <base>** tag, and one line says how many are
  inherited, or that the base is green and the fix arrives only by merging it in. Matching is by job
  name, so a renamed job never shows as inherited.

## Monitoring wake

The #2040 watch now also probes the PR's base branch CI (`fetchPrBaseRef` + the cached verdict) when
the task parks and on each tick. A `failing → passing` flip on the same branch wakes the task when the PR
still has a failing check (`fingerprintHasFailingCheck`), even when the PR's own fingerprint is
unchanged. A green PR has nothing to inherit, so it never pays a turn for the flip. The note reads `automatic monitoring wake-up (n/40):
base branch main turned green`, and the nudge says to merge the latest base in and push, because
re-running the old checks would test the same commit. Other transitions don't wake. The woken turn
re-parks on a green base, which becomes the new baseline, so the task wakes once per flip. The flip
wake counts toward the 40 wake-ups like any other.

Cost per tick: one `gh pr view --json baseRefName` (cached 10 minutes per PR, so a retargeted PR
is noticed), and the shared 2-minute verdict cache (one `gh run list` plus up to three `gh run view`).
Each flip costs one model turn per parked task whose PR still fails. That cost is recorded in
AGENTS.md as pending owner ratification. Switch: `CEZ_MONITORING_PR_WATCH=0` turns it off with the rest
of the PR watch, so there is no new env var. `CEZ_DRY_RUN=1` never probes.

## Non-goals

No merge queue, no automatic merge or rebase by cezar itself, no branch-protection lookup for
"required" workflows (that needs admin rights), GitHub only.
