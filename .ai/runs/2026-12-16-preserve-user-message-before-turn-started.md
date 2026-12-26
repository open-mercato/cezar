# Execution Plan: Preserve `user-message` before `turn.started` in event history

## Goal

Ensure that a turn's opening `user-message` event is never dropped when `turn.started` sits between `user-message` and the paged items in `packages/cezar/src/runs/event-history.ts`.

## Scope

- `packages/cezar/src/runs/event-history.ts` — update `pageEventSlice`, `readEventsAfter`, and `pruneSettledHistory` so that hitting `turn.started` when scanning backwards for a turn boundary also preserves an immediately preceding `user-message` from the same turn (stopping at any prior turn boundary: `turn.completed`, `session.ended`, `session.error`, `turn.started`, or prior `user-message`).
- `packages/cezar/src/runs/event-history.test.ts` — add regression tests covering `readRunHistoryPage`, `readEventsAfter`, and `readRunHistoryContext` when a turn begins with `user-message` → `session.started` → `turn.started` and spans multiple history pages.

## Non-goals

- Changing history pagination size (`100` canonical items) or pinning earlier turns' `user-message` bubbles above `hasOlder`.
- Modifying frontend `thread-state.ts` or `session-transcript.tsx`.

## Implementation Plan

### Phase 1: Preserve `user-message` across turn boundaries

1. **1.1** Extract a small helper in `packages/cezar/src/runs/event-history.ts` to pair `turn.started` with its immediately preceding same-turn `user-message` (if any) in `pageEventSlice`, `readEventsAfter`, and `pruneSettledHistory`.
2. **1.2** Add regression tests in `packages/cezar/src/runs/event-history.test.ts` for paged turns opened by `user-message` + `session.started` + `turn.started`, and verify with targeted unit tests and full validation gate.

## Risks

- Scanning backwards past `turn.started` must stop at any prior turn boundary (`turn.completed`, `session.ended`, `session.error`, `turn.started`, or prior `user-message`) so an autonomous/nudge turn without a `user-message` never pulls in an earlier turn's `user-message`.

## Progress

PR: #2890

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Preserve `user-message` across turn boundaries

- [x] 1.1 Update boundary selection in `event-history.ts` — 13e5c6149
- [x] 1.2 Add regression tests and run validation gate — 13e5c6149
