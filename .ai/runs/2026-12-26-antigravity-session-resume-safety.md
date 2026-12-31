# Execution Plan: Fix Antigravity session ID clobbering and missing-session resume fallback

## Goal

Prevent backend-minted session runners (such as `antigravity`, `codex`, `opencode`, etc.) from persisting a phantom caller-generated `randomUUID()` as `step.sessionId` before a fresh session actually opens, and add Antigravity missing-conversation recovery (`conversation "<id>" not found`) to `ResumeFallback` (including holding terminal `session.ended` error events while a resume is unproven) and manager failure classification.

## Scope

- **In scope:**
  - `packages/cezar/src/core/antigravity-runner.ts` — export `isAntigravityMissingSessionError(message)` matching `agy`'s `conversation "<id>" not found` error.
  - `packages/cezar/src/workflows/resume-fallback.ts` — recognize `antigravity` in `isMissingSessionError`, and hold `session.ended` UI events while an unproven resume has failed/errored so the fallback drops the dead attempt cleanly instead of settling prematurely.
  - `packages/cezar/src/managers/failure.ts` — recognize Antigravity's `conversation "<id>" not found` in `SESSION_RE`.
  - `packages/cezar/src/workflows/run.ts` — introduce `acceptsCallerSessionId(backend)` (`claude`, `claude-cli`, `pi`) and avoid pre-persisting a generated `randomUUID()` on fresh starts or missing-session fallbacks for backends that mint their own session IDs (both `runAgentStep` and `runContinuation`); preserve an earlier iteration's real `sessionId` on the same backend and account until the restarted session emits its own `session` event, while clearing `sessionId` if backend or account changes.
  - Targeted unit and workflow regression tests covering all of the above.
- **Non-goals:**
  - Changing `claude`, `claude-cli`, or `pi` caller-chosen `--session-id` behavior.
  - Changing stall watchdog timeout/restart policy or `agy` offline model-catalog behavior.
  - UI changes or config/schema changes.

## Implementation Plan

### Phase 1: Antigravity missing-session detection & ResumeFallback guard
1.1 Export `isAntigravityMissingSessionError` in `packages/cezar/src/core/antigravity-runner.ts`, wire it into `isMissingSessionError` and `ResumeFallback.holdUi` (for failing `session.ended` events) in `packages/cezar/src/workflows/resume-fallback.ts`, and include the pattern in `SESSION_RE` in `packages/cezar/src/managers/failure.ts`.

### Phase 2: Avoid pre-persisting phantom session IDs for backend-minted runners
2.1 Update `runAgentStep` and `runContinuation` (and both missing-session fallback paths) in `packages/cezar/src/workflows/run.ts` so only backends accepting a caller-supplied `--session-id` (`claude`, `claude-cli`, `pi`) generate and persist `randomUUID()` up front; backend-minted runners keep `sessionId` unset on new steps, preserve an existing step's `sessionId` across same-backend/same-account restarts until a real `session` event arrives, and clear `sessionId` when backend or account changes.

### Phase 3: Regression tests & full validation
3.1 Add unit tests in `packages/cezar/src/workflows/resume-fallback.test.ts` and `packages/cezar/src/managers/failure.test.ts` (if present) for Antigravity missing-conversation detection and `session.ended` holding.
3.2 Add workflow regression tests in `packages/cezar/src/workflows/continuation-missing-session.test.ts` and `packages/cezar/src/workflows/stalled-run.test.ts` verifying: (a) a failed stall restart on `antigravity` does not clobber the iteration-1 `sessionId` with a phantom UUID, (b) a failed fresh start/continuation on `antigravity` does not persist a phantom UUID, and (c) resuming a missing Antigravity conversation falls back cleanly to a fresh session seeded with saved context.
3.3 Run the full validation gate (`typecheck`, `test`, `test:unit`, `build`, `test:package`).

## Risks

- Existing workflow tests that mock non-Claude runners without emitting `{ type: 'session' }` might inspect `step.sessionId` or `spec.sessionId`; running the workflow test suite will immediately surface any test assumptions.
- When switching backend or account on an existing step in `runAgentStep`, clearing stale `sessionId` is essential so an old backend/account session handle is never paired with the new backend/account.

## Progress

PR: #3161

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Antigravity missing-session detection & ResumeFallback guard

- [x] 1.1 Add Antigravity missing-session detection and hold failing session.ended in ResumeFallback — 01c6fa477

### Phase 2: Avoid pre-persisting phantom session IDs for backend-minted runners

- [x] 2.1 Guard fresh sessionId persistence in runAgentStep and runContinuation for backend-minted runners — 5950a8db6

### Phase 3: Regression tests & full validation

- [x] 3.1 Add unit tests for Antigravity missing-session detection, ResumeFallback, and manager failure classification — 6a986f8d4
- [x] 3.2 Add workflow regression tests for Antigravity stall-restart session preservation and missing-conversation fallback — 6a986f8d4
- [x] 3.3 Run full validation gate — 53f50c7d3
- [x] Post-review fix: tighten missing-conversation regex, reuse helper in manager failure, clear untyped legacy sessionId on backend switch — 0e639db54
