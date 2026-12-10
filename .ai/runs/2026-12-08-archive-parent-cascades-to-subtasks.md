# Execution Plan: Cascade archive from parent task to dispatched subtasks

## Goal

Ensure archiving a parent task via `POST /runs/:id/archive` or `POST /runs/bulk-archive` also archives its unarchived dispatched descendants (`dispatch.parentRunId`), preventing orphaned subtasks from appearing as top-level rows in the Active task list.

## Scope

- `packages/cezar/src/server/server.ts` (`archiveRun`)
- `packages/cezar/src/server/reclaimed-worktree-api.test.ts` (regression tests)

## Non-goals

- Changing `buildTaskTree` in `packages/web/src/lib/task-tree.ts` (its orphan-as-root rule is intentional for search/cross-project views).
- Changing unarchive (`{ archived: false }`) or `store.archiveFinished()`.

## Implementation Plan

### Phase 1: Cascade archive to dispatched descendants

- Update `archiveRun` in `packages/cezar/src/server/server.ts` to collect unarchived descendants via `childrenOf` with a cycle guard, cancel any active descendants, archive each descendant, stop their processes, retire any pending questions, and pass all newly archived IDs to `manager.reclaimWorktreesOf`.
- Add regression tests in `packages/cezar/src/server/reclaimed-worktree-api.test.ts` covering nested subtasks (children and grandchildren), cycle safety, and skipping already-archived descendants.

## Risks

- Archiving an active descendant requires cancelling it first so an archived run does not remain live in `RunManager`.

## Progress

PR: #2729

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Cascade archive to dispatched descendants

- [x] 1.1 Update `archiveRun` to cascade to unarchived dispatched descendants — 14422e83d
- [x] 1.2 Add regression tests for cascading archive — 14422e83d
