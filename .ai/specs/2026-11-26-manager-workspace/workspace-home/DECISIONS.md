# Workspace home — decisions (2026-12-06)

The user picked **V1 · Stacked** from `index.html` (round 2). Built directly in `cez/new-view` (PR 2616).

## Changed from the prototype

- **Suggestions are predicted next actions, not waiting items.** The rows under the input never list
  questions, decisions, merges, reviews waiting on the user or proposals; those live in To-dos and
  the goal chats. Each row is a dynamic shortcut built from the workspace's state, for example
  "Fix failing CI on PR 2616", "Continue the Say something work", "Review PR 2690",
  "Open the mobile app goal". Sources: recent activity, goals with open checklist items, PRs with
  failing checks, recently finished tasks with an obvious follow-up, and the user's frequent requests.
- **About three rows** (`MAX_PREDICTIONS`), each naming the action and what a click does. A click
  either prefills the input (the request then takes the normal Say routing on Send) or opens a place.
- **No "N more waiting" count.** Waiting items are not on this screen at all.

## Kept from the prototype

- "What should <workspace> do next?", one input that never moves, the answer card under it, and
  "Back to suggestions" to return to the rows.
- Loose-fit requests: ask "Which goal?" only when two goals match; otherwise file the request and
  offer Move.
