# For you history: the Timeline

Status: implemented on PR 2924, 2026-12-18. Design: variant 1, Timeline (asset `for-you-history.html`).

## What it is

The Timeline is one chronological list of what the user decided in For you, with what came of
each decision and whether it can still change. It lives inside the For you tab, at
`/w/for-you/history`. It is not a fifth tab and has no badge.

There are three ways in:
- the quiet line under the queue, "You did N things today ›"
- the calm state, "See what you did today (N) ›"
- the History action on the toast after every action

## Record

Each workspace has its own append-only `~/.cezar/managers/<id>/for-you-actions.ndjson`. Actions
that no workspace owns go in a `for-you-actions.ndjson` file beside those directories. The files
are `0600`, a missing file means an empty history, and a corrupt line is skipped. Retention is 90
days: the first append in a process drops older actions.

The file has three line types:
- `action`: written by the route that acted, but only when the request carried For you's `forYou`
  context (`{itemKey, title, device, workspace, goal, sourceMessageId, task}`). Chat cards send no
  context, so they log nothing.
- `outcome`: appended by a read the first time it sees the work move on.
- `closed`: appended when the window to change a decision ends (`manager-read`, `task-moved`,
  `merged`, `kept`, `replaced`).

The exact decision is stored as it went out:
- an answer stores the question, its options, the chosen chip and the text
- a published review stores its state, its body (when kept), the posted comments verbatim with
  edits applied, and the comments the user unticked
- "Don't post" keeps the draft
- a Try it verdict stores the verdict and its note
- a hand-back stores what it handed back

Each of these routes answers an additive `actionId`: question answer, manager decision,
try-verdict, hand-back and preview-restart.

## Outcomes

Outcomes come from what cezar already reads: no polling and no model call. They are:
- the manager's first reply in the goal chat after the action
- a task the action's message started (`fromMessageIds`)
- the task finishing or failing
- its PR opening or merging
- a new Try it

## Can it still change?

This is computed on read; the UI never guesses.

| Kind | Changeable until | Reopen does |
| --- | --- | --- |
| Answer | the manager replies in the goal chat | brings a For you card back with the old options; a new answer goes to the chat as "I am changing my answer to …" |
| Try it verdict | the PR merges, or a new Try it arrives | clears the verdict, so the Try it card asks again |
| Hand-back | the manager acts on the task | clears the hand-back and tells the manager the user is taking it back |
| Approve, publish, don't post, restart | never | the receipt offers the honest next step in the chat: ask for a revert, or follow up |

Keep after a Reopen puts the earlier verdict or hand-back back, with its original time. Keep on a
decision that was not reopened locks it in (`closed: kept`).

## Routes (workspace-level, managers gate, user only for writes)

- `GET /api/v1/workspace/for-you/history?goal=<ws>~<goal>&kind=&changeable=true&cursor=`
  returns `{entries, nextCursor?, changeableCount, goals}`, 50 to a page.
- `POST /api/v1/workspace/for-you/history/:actionId/{reopen,keep,change}` returns
  `{actionId, entry}`. A decision that can no longer change gets `409`.
- For you's response gains `history: {today, changeable}`. Items gain `reopenedFrom` (and
  `options` and `questionDetails` on a reopened answer).

## Decided

- Later stays local to the phone and is not logged.
- A live WebSocket topic for the history was skipped: the history is keyed under the attention
  query, so the same `attention-change` / `goal-change` refresh it.
- Desktop For you is still hidden (item-fe5429). The Timeline URL works on desktop, with the
  receipt in a side panel and J / K / R keys.
