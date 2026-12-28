# Execution Plan: Prevent `du -k -d 1` I/O thrashing across worktrees

## Goal

Prevent concurrent and looping `du -k -d 1` worktree scans from saturating disk I/O by serializing scans process-wide, backing off retries after slow timeouts/failures and child entries, capping `du` runtime at 2 minutes, and removing the single-worktree `du` fallback in `disk-guard`.

## Scope

- `packages/cezar/src/disk-space.ts` — process-wide single-concurrency queue for `refreshDirSize`, `tookMs` recording on failed/timed-out scans and `onChild` cache entries, queue reset in `resetDirSizeCacheForTests()`.
- `packages/cezar/src/git-worktree.ts` — lower `DU_TIMEOUT_MS` from `15 * 60_000` to `2 * 60_000`.
- `packages/cezar/src/runs/disk-guard.ts` — remove `await size(path)` single-worktree `du` fallback before candidate removal.
- `packages/cezar/src/disk-space.test.ts`, `packages/cezar/src/runs/disk-guard.test.ts`, `packages/cezar/src/git-worktree.test.ts` — unit tests covering max-1 concurrent `du`, timeout/child `tookMs` backoff, `DU_TIMEOUT_MS`, and no single-worktree `du` in `runDiskGuard`.

## Non-goals

- Touching `server.ts`, `provider-auth.ts`, `runs/store.ts`, or `projects.ts` (owned by sibling Wave-1 tasks).
- Changing `GET /api/v1/workspace/disk-guard` response schema or `BACKWARD_COMPATIBILITY.md` contracts.

## Implementation Plan

### Phase 1: Serialize `du`, bound timeout, and drop single-worktree fallback

- 1.1 Serialize `refreshDirSize` behind a process-wide single-concurrency queue, record `tookMs` on failed/timed-out scans and `onChild` entries, and reset queue state in `resetDirSizeCacheForTests()`.
- 1.2 Lower `DU_TIMEOUT_MS` to 2 minutes (`2 * 60_000`) and remove the single-worktree `await size(path)` fallback in `runDiskGuard`.
- 1.3 Add/update unit tests in `disk-space.test.ts`, `disk-guard.test.ts`, and `git-worktree.test.ts`.

### Phase 2: Full validation gate and PR review

- 2.1 Run full `validation.commands` gate (`typecheck`, `test`, `test:unit`, `build`, `test:package`).
- 2.2 Run `om-auto-review-pr` pass and finalize ready PR with normalized labels.

## Risks

- Serializing `refreshDirSize` means a second project's scan waits behind an active scan instead of running concurrently; capturing `started` when the scan actually starts (not when enqueued) prevents queue wait time from inflating `tookMs`.
- Dropping the single-worktree `du` fallback means an uncached reclaimed tree sets `worktreesBytes = undefined` and drops the folder total for that pass; `probe(dir)` still immediately updates free space and the next pass rescans the folder once.

## Progress

PR: #3121

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Serialize `du`, bound timeout, and drop single-worktree fallback

- [x] 1.1 Serialize `refreshDirSize` queue and record `tookMs` on timeouts and children — cbcdc4389
- [x] 1.2 Lower `DU_TIMEOUT_MS` to 2 minutes and remove single-worktree `du` fallback in `disk-guard` — cbcdc4389
- [x] 1.3 Update and add unit tests for concurrency cap, backoff, timeout, and disk-guard — cbcdc4389

### Phase 2: Full validation gate and PR review

- [x] 2.1 Run full validation gate (`typecheck`, `test`, `test:unit`, `build`, `test:package`) — cbcdc4389
- [x] 2.2 Complete `om-auto-review-pr` pass and finalize PR — b79cffafd
