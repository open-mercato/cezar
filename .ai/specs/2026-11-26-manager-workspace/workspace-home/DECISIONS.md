# Workspace home — decisions

## Round 3 (2026-12-11): the workspace home is removed

The user: "remove this screen from workspace, leave only open manager chat instead."

- **Opening a workspace shows its manager chat**, on desktop and phone. The home page is gone: the Today
  line (changes since you last looked, Mark as seen), its "What do you want done?" box and the
  "N questions waiting · open" link, and the phone's home (Questions entry, activity, recent goals).
- `/ws/:id` stays a working URL: it redirects to `/ws/:id/chat`, search and hash kept. Every link that
  led to the home (sidebar rows, the phone's Workspaces list and tab, the palette, back links, deep links,
  onboarding, merges) goes to the chat directly. The sub-page crumb reads "‹ Chat · Routines".
- The desktop chat carries the workspace's header actions (⋯ menu, settings); its way back is Workspaces.
- A workspace id with no manager behind it shows a calm empty state with *Open a workspace* and
  *New workspace*, never a blank page.
- The Do something composer and its next-action box (Round 2) stay in the ＋ modal, unchanged.


## Round 2 (2026-12-06, after trying it on the phone)

The user, from a phone screenshot: "Remove this from manager view. It meant to be additionally added to
+ sign. Also prefilled things are not useful, if you don't detect useful prefills don't show them at all."

- **The V1 block lives in the ＋ (Do something) composer, not on the workspace page.** The workspace
  page goes back to what it was before V1 (its top calm and minimal, "Active and recent goals" and the
  rest below). The composer gains the V1 Stacked layout on phone and desktop: the input that never
  moves, the answer card under it (Open / Move / Back to suggestions) and the predicted shortcuts under
  the input. Everything Do something already does stays: routing and its destination picker, the
  runner/model/workflow options, attachments, the send window.
- **A shortcut is shown only when it is a concrete, timely action backed by real state.** Allowed:
  failing CI on a PR of the workspace's work ("Fix failing CI on PR N"), requested changes on such a PR,
  a task that finished with an obvious, evidenced follow-up. Never: an echo of the current draft or of
  the last sent request, a repeat of an old one-off question, a generic "Continue: <goal>" or
  "Open: <goal>" row. High bar; when nothing qualifies there is **no** suggestion section at all — no
  heading, no placeholder, no empty state.

## Round 1 (2026-12-06)

The user picked **V1 · Stacked** from `index.html` (round 2 of the prototype). Built directly in
`cez/new-view` (PR 2616).

- Suggestions are predicted next actions, never waiting items (questions, decisions, merges, reviews,
  proposals live in To-dos and the goal chats).
- About three rows (`MAX_PREDICTIONS`), each naming the action and what a click does. A click prefills
  the input (normal Say routing on Send) or opens a place.
- No "N more waiting" count.
- Kept from the prototype: one input that never moves, the answer card under it with "Back to
  suggestions"; loose-fit requests ask "Which goal?" only when two goals match, otherwise file and
  offer Move.
