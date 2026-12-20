# For you, Next up

Status: built on PR 2924 (2026-12-18). Supersedes the Decide / Try it / Since you looked layout of
`2026-12-10-for-you`. Design: task asset `for-you-phone.html`, variant A with variant C's one-line
briefing as the header, as the user picked it.

## What the user sees

- **Header**: "N for you · Since 09:12 · #409 merged · 3 goals moving". The briefing comes from the
  list's own data (`briefing`), never a model turn: PRs of goal tasks merged since the mark, goals
  done since the mark, open goals with a running task. The mark moves when the user leaves the page.
- **Focus card**: the first item of the ranked list, with its one primary action, the source line
  (workspace · goal, opening the goal chat at the message it came from) and Details (the task beside
  the goal chat). Later sends it to the end of the queue (local).
- **Progress bar**: today's acted items, then the open ones.
- **Up next**: the rest, one row each; a tap brings it to the front.
- **Calm state**: "Nothing needs you", how many goals are moving, and what the user did here today.
- **Moving on its own**: running tasks, and the failures, hand-backs and restarts the managers hold,
  one tap from See all tasks.

## Workspace stack (phone, PR 3010)

Design variant C. With two or more workspaces, the phone's For you opens on one card per workspace:
its count, its next item and a short briefing line ("#409 merged · 2 moving", else "Since HH:MM").
Busy cards sort by their top item's rank, then the larger count (Later and focus move the queue,
not the cards); workspaces with nothing for you sit last and dimmed. Items in no listed workspace
get an "Elsewhere" card (`?workspace=-`). A tap opens that workspace's own queue: same focus card,
Up next and quiet lines, its own header and retrying count, "‹ For you" going Back to the stack,
and "today here" opening the history filtered to it (`GET …/for-you/history?workspace=`), whose
back link returns there. The queue is never remembered: the For you tab always reopens on the
stack, and `/w/for-you?workspace=<id>` deep-links into one (History's "Open in For you" and the
Reopen toast use it); an unknown id shows the stack. Once an action on a workspace's last item
succeeds, the page returns to the stack with an "is clear" toast; a failed one stays. One
workspace, or desktop: no stack. The tab badge still counts every workspace. The response's
additive `workspaces[]` carries each workspace's `briefing`, `running`, `retrying` and `today`, in
the managers' order.

## Ranking (`FOR_YOU_RANK`)

approve (merge cards) · ask · publish · wait · try · restart · failed (unless the manager called it retrying) · branch; oldest
first within a kind. A run asked about once (a card, a restart, a try) never shows twice.

## Rules

- A merge takes two presses.
- A review draft is never published from a one-line row: Read the draft opens the Questions page's
  own card (`SingleQuestionCard`), with its item selection, state and body choice.
- A branch's CI, conflict or pull-request need and a failed task offer "Let <manager> handle
  it" (`POST /workspace/for-you/hand-back`): the manager gets a goal-chat message, the task records
  `handedBack`, and the item leaves until the task has newer activity (or fails again).
- Preview ready (`cez manager goal task preview-ready`) shows Restart preview. Restart asks the
  manager in the goal chat and stamps `restartRequestedAt`; the manager restarts it and marks the
  task ready to try, which clears `previewReady`.

## Server

`GET /api/v1/workspace/for-you?since=` builds the list (`managers/for-you.ts`) from the attention
list and every workspace's goal list. Branch rows come from the contract's shared
`groupGoalBranches`/`branchesNeedingYou`, which the goal panel uses too. Attention question items
carry their review `preview`, which is how a publish is told from a question.

## Room for history

The browser records each action (`acted` in `cez.forYou`: key, since, kind, what, goal, message).
A history view (design asset `for-you-history.html`, not built) needs a server action log; the
item `key` and `source.messageId` are already stable for it.
