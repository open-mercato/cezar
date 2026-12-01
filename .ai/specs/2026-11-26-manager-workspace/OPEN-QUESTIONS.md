# Open questions: manager workspace (data layer)

Decisions made during the data-layer build (`cez/9cf88e49`) while the user is away. Formatted for `src/sync_questions.py` so the prototype's Open questions panel picks them up.

## goal-links-storage · Where are goal links to tasks and routines stored?
- default: On the goal record (`taskRefs` and `routineRefs` in `~/.cezar/managers/<id>/goals.json`)
- options: On the goal record (`taskRefs` and `routineRefs` in `~/.cezar/managers/<id>/goals.json`) | Written onto `runs.json` / `automations.json` / `managers.json`
- scenario: maint-routines
- from: cez/9cf88e49
- status: open
Enforces at most one goal per task/routine within a workspace when linking, avoids rewriting `runs.json` or `automations.json`, keeps Classic view untouched, and keeps `pausedWithGoal` next to the link.

## idle-close-status · How does `deriveTaskState` classify `waiting` with `idleClosedAt`?
- default: Both `waiting` with `idleClosedAt` (when not parked or awaiting an answer) and legacy `failed` with `idleClosedAt` map to `closed_after_inactivity`
- options: Both `waiting` with `idleClosedAt` (when not parked or awaiting an answer) and legacy `failed` with `idleClosedAt` map to `closed_after_inactivity` | Only `failed` with `idleClosedAt` maps to `closed_after_inactivity`
- scenario: task-states
- from: cez/9cf88e49
- status: open
In cezar, an inactivity-closed waiting session stays `status: 'waiting'` with `idleClosedAt` set while older records have `status: 'failed'`. Unifying both guarantees closed after inactivity is never shown as a failure.

## resume-goal-routines · Does `POST /goals/:goalId/resume` automatically re-enable paused routines?
- default: No — `resumeRoutines` defaults to `false`; the response lists `pausedRoutineIds` and callers pass `{ resumeRoutines: true }` after confirmation
- options: No — `resumeRoutines` defaults to `false`; the response lists `pausedRoutineIds` and callers pass `{ resumeRoutines: true }` after confirmation | Yes — re-enable all routines paused with the goal immediately
- scenario: maint-routines
- from: cez/9cf88e49
- status: open
Matches the prototype (`jobsOnReopen` asks "Turn its N routines back on?") and cezar's safety rule that unattended routines should not silently re-arm without explicit confirmation.

## goal-chat-turn · Should `POST /goals/:goalId/messages` immediately start a manager model turn?
- default: Yes — immediately wake the workspace manager with the goal as context, stream live `manager-message`/`manager-delta` events with `goalId`, and persist only to the goal's `chat.ndjson`
- options: Yes — immediately wake the workspace manager with the goal as context, stream live `manager-message`/`manager-delta` events with `goalId`, and persist only to the goal's `chat.ndjson` | Persist only without starting a model turn
- scenario: goalchat
- from: cez/9cf88e49
- status: decided
Updated after F1 walkthrough: goal turns run on an isolated per-goal session (`goals/<goalId>/session.json`) and never write to the Classic manager chat.

## workspace-settings-migration · How should new workspace settings and `goals.json` evolve storage?
- default: Additive-zod optional fields on `managerSchema` and versioned `goals.json` (`version: 1`) with no `config.json` `schemaVersion` bump
- options: Additive-zod optional fields on `managerSchema` and versioned `goals.json` (`version: 1`) with no `config.json` `schemaVersion` bump | Bump `WORKSPACE_MIGRATIONS` in `~/.cezar/config.json`
- scenario: settings
- from: cez/9cf88e49
- status: open
Follows `packages/cezar/src/workspace/migrations.ts`'s rule that state files use additive-zod rather than config migrations, and zero-config defaults when files or keys are absent.

## workspace-settings-defaults · What should existing managers default to for `mergeProposals`, `autonomy`, and `notifyMode`?
- default: `mergeProposals: 'card'`, `autonomy: 'routine'`, `notifyMode: 'decisions'`, with goals inheriting from the workspace by default
- options: `mergeProposals: 'card'`, `autonomy: 'routine'`, `notifyMode: 'decisions'`, with goals inheriting from the workspace by default | `mergeProposals: 'chip'`, `autonomy: 'ask'`, `notifyMode: 'decisions'`
- scenario: settings
- from: cez/9cf88e49
- status: open
Matches the prototype's defaults (`mergeStyle: 'card'`, `autonomy: 'routine'`, `notify: 'decisions'`) and lets each goal override or inherit from its workspace.

## nv-goal-decisions · Which decisions show in a goal’s reply box?
- default: The goal’s own open questions and approvals, plus the workspace’s that name one of its tasks or pull requests
- options: The goal’s own, plus the workspace’s that name its tasks or pull requests | Only the goal’s own | Every open decision of the workspace
- scenario: merge
- from: cez/nv-goal
- status: open
The engine does not file decisions under goals yet, so a merge proposal or question reaches a goal when it names one of the goal’s pull requests or tasks. The rest stay in the workspace chat.

## nv-goal-chat-reply · Who answers what you write in a goal’s chat?
- default: The workspace manager, in the goal’s own chat (`POST /goals/:goalId/messages` starts a goal turn)
- options: The workspace manager, in the goal’s own chat | Also sent to the workspace manager’s chat, prefixed with the goal | Hide the box until goal turns exist
- scenario: goalchat
- from: cez/nv-goal
- status: decided
Follows the data layer’s `goal-chat-turn`: goal turns run on their own session and never write to the Classic manager chat.

## nv-goal-task-open · Where does a task open from the goal’s panel?
- default: Inside the goal page, in place of the chat (its changes when it has a pull request)
- options: Its Classic task page | Inside the goal page, in place of the chat | A side sheet over the goal page
- scenario: taskview
- from: cez/nv-goal
- status: decided
As the prototype does: `/ws/:id/goals/:goal/tasks/:project/:run` mounts the task workspace in place of the chat, with a way back to it.

## nv-goal-settings · One ⚙ for the goal, or ⚙ and ⋯?
- default: One ⚙ that opens the goal’s settings page (F5): kind, does alone, merges, notify me, memory, status
- options: One ⚙ to the goal settings page | ⚙ for settings and ⋯ for memory and reopen
- scenario: merge
- from: cez/nv-goal
- status: decided
Goal settings live in one place, F5’s page; the merge proposal’s ⚙ opens its Merges section and Reopen its Status section.

## nv-goal-close-proposal · Who proposes closing a goal that looks reached?
- default: Nobody yet: you mark it done from the title row
- options: Nobody yet | The manager proposes it as a decision in the reply box
- scenario: goalreached
- from: cez/nv-goal
- status: open
The prototype’s “looks reached, mark it as done?” needs the engine to judge a goal reached; the data layer has no such decision kind yet.

## nv-goal-stack · Is a pull request stack shown in the task panel?
- default: No: code changes are listed newest first, live ones on top, without “stacked on #N”
- options: No stack yet | Show “↳ on #N” from the pull request’s base branch
- scenario: taskview
- from: cez/nv-goal
- status: open
Goal tasks carry a pull request number but not its base, so a stack needs one more read per pull request.
