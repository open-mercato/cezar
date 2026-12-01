# Base-branch CI status, "also failing on main" checks, and a wake when main turns green

Source doc: .ai/specs/2026-12-01-base-branch-ci-status.md

## Goal

A contributor on a repo without a merge queue (open-mercato) cannot tell whether a red PR is their
own fault or inherited from a red `main`, nor when `main` is fixed. Show the base branch's CI
verdict in the cockpit, mark PR failures that also fail on the base branch, and wake a task
monitoring its PR once the base branch turns green so it merges the base in and pushes.

## Scope

- Server: one `gh run list` read of push-triggered runs on the base branch, summarised to the last
  *decisive* run per workflow (cancelled and in-progress runs never decide), cached; failing job
  names for failing workflows. Route `GET /api/v1/github/base-ci`.
- Cockpit: a base-CI chip in the GitHub tab; an "also failing on <base>" tag on failing checks in
  the PR merge panel.
- Monitoring PR watch (#2040): a red→green flip of the PR's base branch wakes the parked task
  with a specific nudge. Rides the existing `CEZ_MONITORING_PR_WATCH` switch; no new env var.

## Non-goals

- No merge-queue, no auto-merge, no automatic rebase by cezar itself (the agent decides).
- No new WebSocket topic; the chip refetches while visible.
- No branch-protection "required checks" lookup (needs admin rights).
- GitLab/other forges: GitHub only; others report unavailable.

## Implementation Plan

### Phase 1: Server
- 1.1 `forge/github-base-ci.ts`: summariser (pure) + gh-backed cached fetch + dry-run mock, tests.
- 1.2 Contract schema + chained `/github/base-ci` route + BACKWARD_COMPATIBILITY inventory.

### Phase 2: Cockpit
- 2.1 Query hook and base-CI chip in the GitHub tab.
- 2.2 "also failing on <base>" tag in the merge panel.

### Phase 3: Monitoring wake
- 3.1 Base-CI probe in the monitoring PR watch: wake with a "base is green, merge it in" nudge on a red→green flip.
- 3.2 AGENTS.md exception text and `.env.example` description for `CEZ_MONITORING_PR_WATCH`.

### Phase 4: Docs
- 4.1 Spec and docs/site page.

## Risks

- Cost: one extra `gh run list` per wake tick for watched PRs; shared 2-minute cache across runs of a project.
- Matching PR checks to base failures is by job name; a renamed job simply does not match (no false "inherited").
- Repos where push CI is cancelled most of the time (open-mercato: ~85%) — handled by only counting decisive runs.

## Progress

PR: #2592

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Server

- [x] 1.1 Base-CI summariser and cached gh fetch — 6a4322078
- [x] 1.2 Contract schema and /github/base-ci route — be3ff6313

### Phase 2: Cockpit

- [x] 2.1 Base-CI chip in the GitHub tab — 8b57a0321
- [x] 2.2 Also-failing-on-base tag in the merge panel — 8b57a0321

### Phase 3: Monitoring wake

- [x] 3.1 Wake a watched PR's task when its base turns green — 3666fe9c5
- [x] 3.2 Env and AGENTS.md documentation — 93fc6e370

### Phase 4: Docs

- [x] 4.1 Spec and docs page — 93fc6e370
