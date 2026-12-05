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

- Any server, contract or event-shape change (no idempotency key on `user-message`).
- Making the provider gate stale-while-revalidate for named accounts (separate follow-up).
- Attachment previews in the pending bubble (it shows the attachment count).
- The review panel's Send back and the Questions/ask-card replies.

## Reconcile rule

A pending entry records the highest turn seq the thread had shown for that run when it was sent
(`baseline`). It is retired by the first not-yet-claimed user turn whose seq is above it (FIFO);
when no baseline was known (thread never mounted) it needs an identical text. Failure removes it;
a `queued` answer removes it (the queued stack renders from the record); an accepted send that
never surfaces is dropped after 2 minutes so a lost event cannot leave a ghost.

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
