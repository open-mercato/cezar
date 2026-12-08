# Execution Plan: Allow archiving active tasks without stopping them

- **Branch:** `feat/archive-active-tasks`
- **Base:** `main`
- **Slug:** `archive-active-tasks`
- **Engine:** `om-auto-create-pr (steps: 5, --loop: no)`

## Goal

Allow users to archive a task at any time — including while it is `running`, `queued`, `waiting`, or `monitoring` — without cancelling it, while surfacing the task's live status on the Archive control (e.g., `Archive (running)`, `Archive (monitoring)`).

## Use case

A user gives an agent a final fire-and-forget instruction (for example, "post a comment on the PR", "push the last fix", or "finish monitoring CI and wrap up") and already knows they no longer need to watch the task in their active list. Today the cockpit forces them to either wait for the task to finish or stop it first (`"Stop the task first"`). With this change, they can archive the task immediately out of their active workspace while the agent finishes in the background — accepting responsibility if it later fails, and letting cezar reclaim its worktree once it settles.

## Scope

- **Backend (`packages/cezar`):**
  - `POST /api/v1/p/:projectId/runs/:id/archive` already accepts active runs and leaves the agent running while `reclaimWorktreesOf`, `sweepWorktreeBacklog`, `prune`, and `archived-cleanup` already protect live runs (`isActive(id)`).
  - Guard `releaseCheckState` in `packages/cezar/src/workflows/run.ts` so archiving an active run does not clear its transient check state mid-flight.
  - Guard `stopTaskProcesses` in `archiveRun` (`packages/cezar/src/server/server.ts`) so interactive terminals/detected URLs of an active run are not killed while the agent is still running (they still stop once the run settles/reclaims).
- **Frontend (`packages/web`):**
  - Shared helpers in `packages/web/src/lib/archive-copy.ts` for active archive labels (`Archive (running)`, `Archive (monitoring)`, etc.), details, and tooltips.
  - Unlock `archive` in `run-actions.ts`, `task-palette/commands.tsx` (task header `⋯` menu and `⌘P`), `current-tasks.tsx`, `task-quick-list.tsx`, `tasks-overview-actions.tsx`, and `global-tasks.tsx`.
  - Keep `StatusMark` / `StatusDot` showing live status (`running`, `monitoring`, `queued`, etc.) in the Archived list (already supported by `StatusMark showLabel={archived}`).
- **Non-goals:**
  - Do not change bulk Archive (`POST /runs/bulk-archive`), which explicitly confirms and cancels active runs before archiving.
  - Do not change `Delete` gating (deleting an active run still requires stopping it first).
  - Do not change `maxParallel` or `CEZ:MONITORING` wake semantics for archived runs.

## Implementation Plan

### Phase 1: Backend safety for archiving active tasks
1.1 Guard `releaseCheckState` in `packages/cezar/src/workflows/run.ts` and `stopTaskProcesses` in `packages/cezar/src/server/server.ts` so archiving an active run keeps its live execution, check state, and terminals intact until it settles.
1.2 Add backend unit tests verifying an active run archived via `POST /runs/:id/archive` keeps its check state and terminals while active and reclaims normally once settled.

### Phase 2: Unlock UI archiving for active tasks with live status labels
2.1 Add shared active-archive label/detail/tooltip helpers in `packages/web/src/lib/archive-copy.ts` and unlock `runActionFlags.archive` + `packages/web/src/components/task-palette/commands.tsx` with `Archive (<status>)` and background-run detail copy.
2.2 Unlock row-level Archive in `current-tasks.tsx`, `task-quick-list.tsx`, `tasks-overview-actions.tsx`, and `global-tasks.tsx` with active status tooltips and aria-labels.
2.3 Update and add frontend unit tests for active-task archiving across `run-actions`, `commands`, `run-header`, `archive-toggle`, `tasks-overview-actions`, and `global-tasks`.

## Risks

- An archived `running` task still consumes a `maxParallel` slot and an archived `monitoring` task continues its bounded wake-ups until it finishes — this is intentional for fire-and-forget completion and is surfaced via the live status in Archived views.
- Existing tests explicitly assert `"Stop the task first"` on `archive` for active runs (`run-actions.test.ts`, `commands.test.tsx`, `run-header.test.tsx`); these will be updated to assert the new unlocked behavior while keeping `"Stop the task first"` on `delete`.

## Progress

PR: #2730

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Backend safety for archiving active tasks

- [x] 1.1 Guard `releaseCheckState` and `stopTaskProcesses` when archiving an active run — 6ea76db4b
- [x] 1.2 Add backend unit tests for archiving an active run — 6ea76db4b

### Phase 2: Unlock UI archiving for active tasks with live status labels

- [x] 2.1 Add active-archive copy helpers and unlock task header menu and palette — 07288b982
- [x] 2.2 Unlock row-level Archive in sidebar, tasks overview, and global tasks — 07288b982
- [x] 2.3 Update and add frontend unit tests for active-task archiving — 07288b982
