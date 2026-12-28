# Execution Plan — Show Sending… → Starting… → Running on Tasks lists for accepted Continue

Stacked on: PR #2668 (`fix/thread-pending-message-bubble`)

## Goal

When a user sends a follow-up message to a settled task (`done`, `review`, `failed`, `cancelled`) and navigates back to the Tasks list before the agent session opens, show the real progression in the `STATUS` column and `CURRENT TASKS` sidebar instead of leaving the task reading `Done`:

1. **`sending…` (before HTTP 200)** — client-only render override in the `STATUS` column and `CURRENT TASKS` sidebar driven by PR #2668's `pending-messages` store (`!entry.accepted`), without mutating server status in the query cache.
2. **`starting` / `Starting…` (after HTTP 200, while session prepares)** — server writes `status: 'running', activity: 'starting'` synchronously on Continue acceptance before worktree/deps/lease awaits, so every tab, reload, and mobile client sees it at once.
3. **`running` / `In progress` (once session opens)** — `activity` is cleared as the session starts.

## Scope

- **Contract & Store (`packages/contract/src/runs.ts`, `packages/cezar/src/runs/store.ts`):**
  - Extend `runActivitySchema` / `RunActivity` with `'starting'` (with `.catch(undefined)` in store for forward-safe deserialization).
- **Workflow Engine (`packages/cezar/src/workflows/run.ts`):**
  - Write `status: 'running', activity: 'starting'` synchronously at the start of `runContinuation` for direct (non-queued) continuations before any `await`.
  - Keep `settledRun` snapshot from before the mark so Stop during preparation restores the prior settled state and `freshContinuationContext` / `recordBeforeTurn` describe the pre-Continue state.
  - Treat `activity === 'starting'` as resumable when folding a repeat Continue during run-up.
  - Clear `activity` on `parkLifecycle`, pre-owner crash failure, and server restart recovery (`recover()` fails a `starting` run with a clear "send your message again" error instead of spending an unattended restart turn).
- **Web UI (`packages/web/src/routes/task-thread/pending-messages.ts`, `packages/web/src/lib/attention.ts`, `packages/web/src/routes/task-thread/run-header.tsx`, `packages/web/src/routes/tasks-overview.tsx`, `packages/web/src/routes/global-tasks.tsx`, `packages/web/src/components/current-tasks.tsx`):**
  - Export `useHasSendingMessage(runId)` from `pending-messages.ts` (true while an unaccepted send is in flight for `runId`).
  - Map `status: 'running', activity: 'starting'` to `{ bucket: 'running', tone: 'violet', pulse: true, label: 'starting' }` in `deriveAttention`, and `'Starting…'` in `run-header.tsx`.
  - In `tasks-overview.tsx`, `global-tasks.tsx`, and `current-tasks.tsx`, when `useHasSendingMessage(run.id)` is true and `run.status !== 'running'`, render a `sending…` pill (with spinner) in the `STATUS` cell and spinner indicator in `CURRENT TASKS`.
- **Tests:**
  - Server unit/integration tests for immediate `running`/`starting` write, restart recovery, queued continuation guard, and existing continuation/lease tests.
  - Web unit tests for `useHasSendingMessage`, `deriveAttention`, and Tasks list `sending…` / `starting` rendering.

## Non-goals

- Changing `continueOnDrop` teardown status transitions (deferred teardown still decides review acceptance based on status).
- Optimistically mutating TanStack Query run status cache or slot counts before HTTP 200.

## Risks

- Pre-existing tests that assert `status` stays terminal while a direct Continue awaits its lease/gate need their wait condition updated to wait for `activity !== 'starting'`.
- Every early exit before session start (`cancel`, `parkLifecycle`, crash before owner registration, server restart) must clear `activity: 'starting'` so no run is ever stranded.

## Implementation Plan

### Phase 1: Contract, store, and workflow engine (`starting` state)

- **Step 1.1:** Extend `runActivitySchema` / `RunActivity` with `'starting'` in `packages/contract/src/runs.ts` and `packages/cezar/src/runs/store.ts`.
- **Step 1.2:** Update `RunManager` in `packages/cezar/src/workflows/run.ts` to mark direct continuations `running`/`starting` synchronously, preserve `settledRun` for Stop/context, fold repeat Continues during `starting`, and handle restart recovery + cleanup exits.
- **Step 1.3:** Add `packages/cezar/src/workflows/continue-starting-status.test.ts` and update affected continuation tests.

### Phase 2: Web UI (`sending…` before 200 → `starting` after 200 → `running`)

- **Step 2.1:** Add `useHasSendingMessage(runId)` to `packages/web/src/routes/task-thread/pending-messages.ts` and unit tests in `pending-messages.test.ts`.
- **Step 2.2:** Handle `activity: 'starting'` in `packages/web/src/lib/attention.ts` and `packages/web/src/routes/task-thread/run-header.tsx`, and render `sending…` (before 200) in `tasks-overview.tsx`, `global-tasks.tsx`, and `current-tasks.tsx`, with tests.

### Phase 3: Validation, review, and PR finalization

- **Step 3.1:** Run full validation gate (`npm run typecheck`, `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package`).
- **Step 3.2:** Normalize PR body and labels, run `om-auto-review-pr` autofix pass, post summary comment, and mark PR ready.

## Progress
PR: #2752

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Contract, store, and workflow engine (`starting` state)

- [x] 1.1 Extend `runActivitySchema` and store schema with `'starting'` — 331cf20f0
- [x] 1.2 Mark accepted direct Continue `running`/`starting` synchronously in `RunManager` with rollback and recovery — 331cf20f0
- [x] 1.3 Add regression tests and update affected continuation tests — 331cf20f0

### Phase 2: Web UI (`sending…` before 200 → `starting` after 200 → `running`)

- [x] 2.1 Add `useHasSendingMessage` selector and tests in `pending-messages` — 8a9f9e513
- [x] 2.2 Render `sending…` and `starting` in `attention`, `run-header`, `tasks-overview`, `global-tasks`, and `current-tasks` with tests — 8a9f9e513

### Phase 3: Validation, review, and PR finalization

- [x] 3.1 Run full validation gate — 807b2ee9a
- [x] 3.2 Run code review pass and finalize PR — 807b2ee9a
