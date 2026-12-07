# Thread: show a sent message at once, as a pending bubble

## Goal

A message sent from a task's composer appears in the thread immediately, marked as sending,
instead of vanishing from the composer and only showing up once the server has written its
`user-message` event.

## Why

The thread renders only server events. Before `user-message` is written the server awaits the
provider gate (`server.ts` `/runs/:id/messages` → `providerActionError`, a blocking CLI probe for
a named account whose 10-minute cache lapsed), and a Continue runs the whole `runContinuation`
preparation first (lifecycle gate, worktree rematerialize, agent lease, config). A message held
in a session gap (`deferMessage`) writes nothing until the next session opens.

## Scope

- `packages/web/src/routes/task-thread/pending-messages.ts` (new) — a per-run client store of
  in-flight sends, the reconcile rule that retires them, and the hook the thread reads.
- `packages/web/src/routes/task-thread/task-composer.tsx` — register a pending entry around every
  non-empty send; drop it on failure or a `queued` answer.
- `packages/web/src/routes/task-thread/task-thread.tsx` — render the pending bubbles after the
  transcript, publish the thread's latest turn seq.
- Unit tests for the store/reconcile and the rendered bubble.

## Non-goals

- Any server, contract or event-shape change (no idempotency key on `user-message`). The companion
  `deferredMessages` field is only read, defensively.
- Making the provider gate stale-while-revalidate for named accounts (separate follow-up).
- Attachment previews in the pending bubble (it shows the attachment count).
- The review panel's Send back and the Questions/ask-card replies.

## Reconcile rule

A pending entry records the highest event seq the thread had seen when it was sent (`baseline`).
It is retired by the first not-yet-claimed user turn above it (FIFO); a turn or notice answers once,
so the entries left behind move their baseline past it. With no baseline (thread never mounted) it
needs an identical text from a turn no older than the send. Failure removes it; a `queued` answer
removes it (the queued stack renders from the record); an accepted send that never surfaces is
dropped after 2 minutes so a lost event cannot leave a ghost.

A `deferred` answer has no TTL while the run is active (a turn can run 10+ minutes). It is kept in
`sessionStorage` and retired by its user turn (loaded, or from the run's user-message index; several
may land as one joined turn), a cancel, a "could not be delivered" note, or the server's own
`run.deferredMessages` taking over. `done`/`review`/`failed` start the 2-minute bound instead of
retiring it, because an ordinary settle re-sends held messages as a Continue.

Known limit: a follow-up sent while a Continue is preparing goes through `/continue`, which does not
answer `deferred`, so it reads "Sent" and keeps the 2-minute bound. A server list of held messages
(the companion backend, #2720) would lift that.

## Implementation Plan

### Phase 1: Pending store and rendering

- 1.1 `pending-messages.ts`: store, reconcile, hooks + unit tests.
- 1.2 Wire `TaskComposer` sends and render the bubbles in `ThreadView` + component test.

## Risks

- A message sent from another device in the same instant can retire ours a beat early (the real
  bubble follows immediately). Acceptable.
- A Continue whose preparation exceeds 2 minutes loses the pending bubble before its real one
  appears; the lifecycle card covers that wait.

## Progress

PR: #2668

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Pending store and rendering

- [x] 1.1 pending-messages store, reconcile and tests — 9c23bc79c
- [x] 1.2 Wire composer sends and render pending bubbles — 7bb94c8c4

### Phase 2: QA fixes and deferred sends

- [x] 2.1 Right-align the bubble and keep a pinned thread pinned — 810d5fa1a
- [x] 2.2 State labels, no TTL for deferred sends, reload persistence, server list — 810d5fa1a
- [x] 2.3 Unit and E2E coverage — 810d5fa1a
- [x] Post-QA fix: anchor a send on the newest event seq (a first turn has no numbered turn) — 74901cc47
- [x] Post-QA fix: a press in the composer dock no longer unpins the thread — 5d61220c8
- [x] Post-review fix: one turn retires one bubble, a settle no longer drops a re-sent message, buried and server-listed sends reconcile
