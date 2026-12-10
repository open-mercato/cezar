# The workspace chat: journeys first

The workspace chat is where you tell a workspace what you need without first deciding where it belongs. Its job is to
**understand what a message means for the workspace's goals and propose the right move**: add it to a goal, start and
track a new goal, close or finish a goal, move work, or find a goal. Every proposal is answered in the reply line
(the approved question design), recommended choice first. Nothing happens silently, and each thing you said shows what
became of it.

Prototype: scenarios `wc-chat` (recommended) and `wc-list`; each journey below is also its own scenario (`wcj-*`) that
opens the chat with the message typed in. Workspace “Delivery”: goals Ship the checkout redesign, Fix the flaky checkout
test, Keep pull requests reviewed, Keep main green, Make search faster, Design offline mode, Keep dependencies current.

| # | You type | The manager understands | It proposes (recommended first) |
| --- | --- | --- | --- |
| 1 | “The coupon field on checkout rejects lowercase codes.” (`wcj-bug`) | A bug in code an open goal already owns. | **Add to Ship the checkout redesign** (a task starts there) · Make it a quick task · Start a new goal |
| 2 | “We should make the product pages feel faster on phones.” (`wcj-idea`) | A vague idea, bigger than one task; no goal owns it (search speed is close). | **Start the goal and track it** · Add to Make search faster · Just a quick task |
| 3 | “Drop the offline thing, the mobile team postponed it.” (`wcj-drop`) | A goal is no longer wanted. | **Close Design offline mode** (its draft stays in Done) · Pause it instead · Keep it going |
| 4 | “The checkout redesign shipped yesterday, we're done with it.” (`wcj-shipped`) | A goal is finished. | **Mark it done** · Keep it open |
| 5 | “For search, try caching the facet counts too.” (`wcj-follow`) | A follow-up for work a goal is already doing. | **Pass it to Make search faster** (into its chat) · Make it a separate task · Start a new goal |
| 6 | “What's going on with checkout?” (`wcj-status`) | A status question. | Nothing to decide: a short answer with the goal linked. |
| 7 | A pasted test failure, “FAIL tests/cart.spec.ts › cart badge shows 0 after reload …” (`wcj-log`) | The same failure the nightly run hit; Keep main green owns it. | **Add it to Keep main green** · Investigate as a quick task · Ignore it |
| 8 | “Bump vite in storefront, and the release notes for 2.15 need the new payment SDK.” (`wcj-multi`) | Two requests: a dependency bump, and docs work another workspace already tracks. | 1 of 2: **Add to Keep dependencies current** · … then 2 of 2: **Pass it to “Release notes for 2.15” in Docs site** · Start a goal here · Not now |
| 9 | “Move the cart tasks to the checkout goal.” (`wcj-move`) | Two Quick tasks about the cart belong in checkout. | **Move them** · Not now |
| 10 | “Where is the dependency work?” | Find a goal. | Nothing to decide: the matching goals, each with Open. |

## What each message shows

Under each thing you said, one quiet line says what became of it: *Waiting for your answer below*, then *Added to
Ship the checkout redesign*, *New goal “…”, tracking it*, *Closed Design offline mode*, *Answered*, with the goal linked.
Several requests in one message get one line each. That line is the page's whole record: no side panel, no list of
goals (the sidebar has them), no cards under the reply box.

When the message started a task in this workspace, the line ends with a quiet **Move** (item-a7bf0f): another open goal
of the workspace, Quick tasks, or New goal (named after the request). The task is re-filed through the goal link route,
and the line follows it: *Moved to “Search speed”*. Do something's answer card has the same Move; Classic's manager chat
shows the line, read-only.

## Chat messages are conversation (item-61b916, 2026-12-10)

**Superseded for typed chat messages.** A message typed in a workspace chat or a goal chat goes straight to its
manager as conversation: no proposal card, no work-router card. Follow-ups, clarifications, short replies and
corrections are never read as new work; the manager reads the context and decides itself (task say, task create,
goal create). The journeys below now run only from Do something (and the workspace Brief's say line), and only an
answer to an existing routing card still goes through the router.

## Do something decides (item-7fb3fc, 2026-12-10)

Do something no longer leaves a proposal waiting in the workspace chat. The send carries `decide`, and every routing
move the rules below are sure of runs at once: the task starts, and the answer card shows the outcome line
(*Added to “…”, a task started*, *Started as a quick task*, *New goal “…”, tracking it*) with Move. Only a truly
unclear one asks: a request bigger than one task that shares a title topic word with a goal (journey 2), or work
another workspace's goal tracks (journey 8). The router (`POST /workspace/say/route`) returns that as `ask`, and the
choices show inside the modal; nothing is sent until the pick, which goes with the send as `decide.choice`. Close,
done and move still confirm.

The phone's Do something sheet and the workspace home's text box use the same router: the choices show in the sheet
or under the box, and only the pick sends. The home box no longer creates a goal or a quick task by its own rules;
questions still go to the manager as conversation, and a routine still waits for its own approval.

A PR review (“review #484”, “review <PR url>”) is filed by its own rule: the goal whose tasks or checklist reference
that PR, else the workspace's review goal, else Quick tasks. Its task runs in the project whose git remote owns the
PR's repository (for a bare number: the project of the goal that owns it, else the only GitHub project), with the
`review-pr` workflow and the PR's URL as its objective (`managers/pr-review.ts`).

## How it decides (cheap first, no extra model call)

1. Split the message into requests (sentences joined by “and”, lines, semicolons); “give it to …” stays with its request.
2. For each: find, status and other questions are answered; a pasted log is matched by test names and known failures;
   “drop / no longer / postponed” with a goal match proposes closing; “shipped / done with / finished” proposes done;
   “for X, …” with a goal match, or “also / try” with a clear one, is a follow-up; a **clear** match is “add”: the
   message says the goal's whole title, or is it near word for word (every topic word of the title, at most one more).
   A topic word or two in common is not a match (item-a7bf0f): task-sized work is a quick task and anything bigger a
   new goal, with the closest goal as the alternative. Another workspace's goal is offered only when the message says
   its whole title (journey 8), and its card asks first; shared words never reach across workspaces. Do something's
   router (`say-route.ts`) follows the same rule: it picks a goal only in the workspace it sends to, on a clear match.
3. In cezar this guess comes from the same digests as `AI-SORTING.md`; the workspace manager's turn only writes the
   wording. A proposal is a manager action answered through the decision route; applying it is the normal API call.

## Variants

- **Conversation** (`wc-chat`, recommended): the chat as you know it; each of your messages carries its outcome line.
  It reads like talking to someone, and the outcome lines answer “what happened to what I said” in place.
- **Requests** (`wc-list`): the same page as a list of what you asked, one row each with its outcome; a row opens to
  the conversation about it. Faster to scan for heavy use, but it hides the conversation one click away.
