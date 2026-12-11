# Fix: agent replies render twice when they carry `CEZ:ASK-CLOSE`

## Goal

A reply that withdraws a question with a `CEZ:ASK-CLOSE <id> <reason>` line renders once in the task thread, without the protocol line.

## Root cause

#2310 (a358834a2) made the server strip `CEZ:ASK-CLOSE` lines from the v1 `text` twin
(`withoutAskCloseMarkers`, `packages/cezar/src/workflows/run.ts`), while the v2 `item.completed`
twin keeps the raw text. The cockpit's v1/v2 message dedup compares both through
`stripDoneMarker` (`packages/web/src/routes/task-thread/thread-state.ts`), which does not know
`CEZ:ASK-CLOSE`, so the texts differ and both messages render; the v2 copy also shows the line.
Reproduced on run 619ccfa2 (open-mercato): 3 of 11 messages unmatched, all with `CEZ:ASK-CLOSE`.

## Scope

- `packages/web/src/routes/task-thread/thread-state.ts` — `stripDoneMarker` drops `CEZ:ASK-CLOSE` lines the way the server's `stripAskCloseMarkers` does.
- `packages/web/src/routes/task-thread/thread-state.test.ts` — regression tests.

## Non-goals

- Server-side marker handling, the Questions inbox, ask cards.

## Risks

- Only lines starting with `CEZ:ASK-CLOSE <token>` are removed — the same rule the server already applies to the v1 twin.

## Progress

PR: #2648

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Fix and regression test

- [x] 1.1 Strip CEZ:ASK-CLOSE lines in the thread fold and cover it with tests — 729362c97
