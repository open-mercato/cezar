# For you: the two manager signals

Server side of For you (item-a18b49). The design is [index.html](index.html); the prototype scenarios
`fy-escalated` and `fy-try` are the source of truth for what the user sees. Shapes live in
`packages/contract/src/attention.ts` and `packages/contract/src/goals.ts`.

## 1. Failure call: "needs you" or "retrying"

A failed task is not news on its own: the manager often retries it. For you's Decide shows a failure
only when the manager says the user must act.

- **Who sets it:** the manager, from a chat or follow-up turn. A watch check is read-only and is refused
  (`409`). The user never sets it.
- **CLI:**
  - `cez manager task needs-you [--project <id>] --why "…" <run>`: the why is required, one line (≤ 300).
  - `cez manager task retrying [--project <id>] [--why "…"] <run>`.
  - `cez manager task clear-call [--project <id>] <run>`.
- **Route:** `POST /api/v1/workspace/managers/:id/failure-call`.
  - Body `{projectId, runId, call: 'needs-you' | 'retrying' | null, why?}`. `null` clears.
  - Answers `{projectId, runId, key, failureCall}`.
  - A task that is not `failed` is `409`. A project the manager is not connected to is `403`.
- **Storage:** `~/.cezar/attention-failure-calls.json`, one entry per run with the failed attention item's
  key when the call was made. It is never under `.ai/cezar`. Entries expire after 30 days, at most 500 are
  kept, and deleting the file just drops every call.
- **Read side:** `GET /api/v1/workspace/attention` puts `failureCall: {call, why?, at}` on the `kind: 'failed'`
  item whose key matches. A newer failure of the same run has a new key (`task-failed:<project>:<run>:<finishedAt>`),
  so an old call never covers it.
- **What For you does:** only `needs-you` puts the failure in Decide, with the why as the row's reason.
  `retrying` and no call keep it out, counted in the quiet "handled" line.

## 2. Ready to try, and the user's verdict

A manager points the user at the exact place to check a checklist item.

> Since the checklist removal (#2924, `../implemented/2026-12-17-goal-checklist-removal.md`) Try it sits on a
> goal's **task**, not a checklist item: `cez manager goal task try [--goal <id>] <run> --target … | --clear <run>`,
> `POST /api/v1/workspace/managers/:id/goals/:goalId/tasks/:projectId/:runId/try` and `…/try-verdict`. The item
> forms below are gone: the CLI exits 1 with "removed…" and the item routes answer `410`.

- **Who sets it:** the manager (or any cockpit `PATCH`). A watch check is refused by the CLI.
- **CLI:**
  - `cez manager goal item try [--goal <id>] <item id> --target <path-or-url> [--label "…"] [--note "…"]`.
  - `cez manager goal item try [--goal <id>] --clear <item id>`.
- **Target:** an in-app path starting with `/` (never `//host`) or an `http(s)` URL. Anything else is refused
  by the CLI and by the route (`400`, `isGoalTryItTarget`).
- **Route (set/clear):** `PATCH /api/v1/workspace/managers/:id/goals/:goalId/items/:itemId` with the additive
  `tryIt: {target, label?, note?} | null`. The server stamps `at`. Setting or clearing it drops any
  `tryVerdict`, so a new Try it asks again.
- **Route (verdict):** `POST /api/v1/workspace/managers/:id/goals/:goalId/items/:itemId/try-verdict`.
  - Body `{verdict: 'good' | 'not-yet', note?}`. Answers `{goal, item}`.
  - **User only:** a request carrying a manager turn token is `403`, as `/removal` is.
  - An item without `tryIt` is `409`.
  - It records `tryVerdict` and posts a user message into the goal's chat: `Looks good: <title>` or
    `Not yet: <title> — <note>`. The manager reads it on its turn (a paused workspace holds it for Resume).
  - **Looks good never ticks the item.** The item ticks the usual way: its linked task's work lands, or
    the manager confirms with the user and runs `goal item done`.
- **What For you does:** an open item with `tryIt` and no `tryVerdict` is a Try it row, unless a decision
  already covers it. The row's one button opens `target`, labelled `label`, and Looks good / Not yet sit
  under the preview.

## Teaching the manager

Both commands are in `cez manager --help`, each has its own `--help`, and the manager's system prompt
lists them next to `task retry` and the checklist commands, with one follow-up rule. When only the user
can fix a failure, mark it needs-you. When the manager retries it, mark it retrying first.
