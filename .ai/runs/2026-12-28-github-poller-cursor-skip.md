# Execution Plan: Fix GithubPoller cursor skip on truncated or incomplete polls

- **Slug:** `github-poller-cursor-skip`
- **Branch:** `fix/github-poller-cursor-skip`
- **Base:** `main`
- **Created:** 2026-12-28

## Goal

Prevent `GithubPoller` and `ProjectAutomationScheduler` from permanently advancing the poll cursor past unscanned or omitted pull request / issue events when `/search/issues` returns `incomplete_results: true`, when non-matching label/review timeline events exhaust `maxRecords`, when live `/timeline` timestamps jump ahead of the search page's `updated_at` watermark, or when GitHub Search eventual consistency exceeds the 120-second overlap band.

## Scope

- `packages/cezar/src/automations/github-poller.ts`:
  - Parse `incomplete_results` from `/search/issues`; return `incomplete: true`, `truncated: true`, and `cursor: undefined` when incomplete while still returning discovered candidates.
  - In `source.labels` and `source.reviews`, stop counting non-matching timeline events (`candidate === undefined`) against `maxRecords`; emit matching candidates plus at most one `activity:<node_id>` (or last-event) watermark per scanned item.
  - When a poll is truncated (full search page or early candidate cap), clamp `cursor.timestamp` to `<=` the last fully scanned item's `updated_at` so live `/timeline` rows cannot leapfrog unscanned items (including across multiple sources).
  - Compare timestamps numerically (`Date.parse`) in `atOrAfter` and `compareObservation`.
- `packages/cezar/src/automations/scheduler.ts`:
  - Widen the GitHub poll overlap window from fixed `120_000` ms to `Math.min(600_000, Math.max(120_000, definition.intervalSeconds * 1_000))` in both `overlapSince` and `eligible` (and reflect the active window in `pollReason`).
  - Do not enter the `#982` pinned-cursor widening ladder or mark `pinnedCursor` when `result.incomplete` is true; log a clear reason that the cursor was held due to incomplete GitHub search results.
- `packages/cezar/src/automations/github-poller.test.ts` and `packages/cezar/src/automations/scheduler.test.ts`:
  - Add unit regression tests for each failure mode and update the overlap expectation test.

### Non-goals

- Multi-page pagination for `source.labels` / `source.reviews` (like `closedSource`'s 10-page scan), which would multiply `/timeline` API calls.
- Schema changes to `automation-state.json` or `automations.json`, or new user-facing configuration flags.

## Implementation Plan

### Phase 1: GithubPoller cursor safety and non-matching timeline filtering

- **1.1** Update `packages/cezar/src/automations/github-poller.ts` to handle `incomplete_results`, keep non-matching label/review timeline rows out of the `maxRecords` budget, clamp `cursor` on truncation to the last fully scanned item's `updated_at`, and use numeric timestamp comparisons.
- **1.2** Add regression tests in `packages/cezar/src/automations/github-poller.test.ts` covering `incomplete_results: true`, noisy non-matching label/review events, live-timeline-ahead-of-search truncation clamping, and multi-source truncation ceiling.

### Phase 2: Scheduler overlap window and incomplete-search handling

- **2.1** Update `packages/cezar/src/automations/scheduler.ts` to compute a bounded interval-aware overlap window (`min(600s, max(120s, intervalSeconds))`) and preserve cursor without pinned-ladder escalation on `result.incomplete`.
- **2.2** Update existing overlap assertions and add regression tests in `packages/cezar/src/automations/scheduler.test.ts`.

## Risks

- Widening the overlap window from 120s to `min(600s, max(120s, intervalSeconds))` re-reads slightly more recent PRs per poll; capping at 10 minutes and excluding non-matching timeline rows from `maxRecords` bounds both API cost and `#982` saturation risk.
- Holding `cursor` when GitHub returns `incomplete_results: true` keeps the cursor stationary until a complete search response arrives, while receipts prevent duplicate launches for candidates already seen.

## Progress

PR: #3171

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: GithubPoller cursor safety and non-matching timeline filtering

- [x] 1.1 Harden GithubPoller incomplete_results, filtering, and truncated cursor clamping — 826643fa6
- [x] 1.2 Add GithubPoller regression tests — 826643fa6
- [x] Post-review fix: remove non-null assertion, deduplicate timeline watermark helper, add multi-source truncation ceiling test — 8b8030ce2

### Phase 2: Scheduler overlap window and incomplete-search handling

- [x] 2.1 Update ProjectAutomationScheduler overlap window and incomplete-search handling — d2630b4cb
- [x] 2.2 Update and add ProjectAutomationScheduler regression tests — d2630b4cb
