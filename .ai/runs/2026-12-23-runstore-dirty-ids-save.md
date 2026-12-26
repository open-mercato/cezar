# Execution Plan: RunStore `dirtyIds` fast-path saves

## Goal

Track mutated run IDs (`dirtyIds`) on `RunStore` so debounced and explicit `runs.json` saves on the fast path (`mergeWithOwnWrite`) avoid synchronously calling `JSON.stringify` on all unchanged runs in memory while preserving exact byte-for-byte output and all cross-process merge invariants.

## Scope

- `packages/cezar/src/runs/store.ts` — `dirtyIds` set, write-site tracking (`touch`, `reopenTaskAsks`, `nextSeq`, `open` reconciliation, `forget`, `flushCreatedRun`), `mergeWithOwnWrite` fast-path filtering, scoped `this.persisted` updates, and post-rename `dirtyIds.clear()`.
- `packages/cezar/src/runs/store.test.ts` — unit tests covering skipped `JSON.stringify` on unchanged runs, byte-for-byte parity, all mutating store operations, open-time reconciliation, cross-process stamp mismatch fallback, and failed-save retry / rollback.

### Non-goals

- Changing `runs.json` on-disk schema or `mergeWithIndexOnDisk()` cross-process conflict semantics.
- Touching files outside `packages/cezar/src/runs/store.ts` and `packages/cezar/src/runs/store.test.ts` (aside from this tracking plan).

## Implementation Plan

### Phase 1: `dirtyIds` tracking and fast-path saves

1.1 Track `dirtyIds` across all `RunRecord` creation, mutation, reconciliation, and removal paths in `packages/cezar/src/runs/store.ts`.
1.2 Skip `JSON.stringify` / `mergeLocalChanges` for untouched runs in `mergeWithOwnWrite()` and update `this.persisted` / clear `dirtyIds` only after the atomic rename succeeds.

### Phase 2: Unit test coverage

2.1 Add unit tests in `packages/cezar/src/runs/store.test.ts` proving skipped serialization, parity, mutation coverage, cross-process fallback, and failed-save retention.

### Phase 3: Validation gate and code review

3.1 Run the full configured validation gate (`npm run typecheck`, `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package`).
3.2 Run the `om-auto-review-pr` / `om-code-review` pass against `CODE_REVIEW.md` and `BACKWARD_COMPATIBILITY.md`, apply any fixes, and finalize the PR.

## Risks

- Missing a mutation site on `RunRecord` would silently drop updates on subsequent fast-path saves; mitigated by auditing every method in `RunStore` (including `nextSeq`, `reopenTaskAsks`, and `reconcileLoadedRun`) and testing every mutating operation on the fast path.
- Clearing `dirtyIds` before `renameSyncWithRetry` would drop pending writes after a failed save; mitigated by clearing only after rename succeeds and asserting retry retention in tests.

## Progress
PR: #3122

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: `dirtyIds` tracking and fast-path saves

- [x] 1.1 Track `dirtyIds` across all `RunRecord` mutation, reconciliation, and deletion paths — 3eb133f5e
- [x] 1.2 Skip re-serializing unchanged runs in `mergeWithOwnWrite()` and scope `persisted` updates — 3eb133f5e

### Phase 2: Unit test coverage

- [x] 2.1 Add `dirtyIds` fast-path unit tests in `packages/cezar/src/runs/store.test.ts` — 3eb133f5e

### Phase 3: Validation gate and code review

- [x] 3.1 Run full configured validation gate — 4e8a45fb4
- [x] 3.2 Run `om-auto-review-pr` code review pass and finalize PR
