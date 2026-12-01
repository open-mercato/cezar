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

## <id> · <the question>
- default: <what is being built now>
- options: <option> | <option> | …
- scenario: <prototype scenario id it affects>
- from: <who asked: prototype, or a branch>
- status: open | decided
<one or two lines of context>
```

## nv-now-placement · Which workspace and goal does a task belong to in Now and Tasks?
- default: A goal's link wins, then a workspace that started or follows it, then the smallest workspace whose projects cover its project (shown under “Started in the classic view”)
- options: Goal link, follow, smallest covering workspace | Only goal links and follows | Every workspace that sees the project
- scenario: classic-same
- from: cez/nv-now-tasks (F6)
- status: open
Read-only placement in the web app (`workspace-index.ts` `placeTasks`); nothing is written to goals until you hand a task over.

## nv-now-unplaced · Do Now and Tasks show work no workspace looks after?
- default: Yes: Tasks lists it under “Not in a workspace”, Now lists its items without a workspace name
- options: Show it | Hide it in the new view (Classic only)
- scenario: tour
- from: cez/nv-now-tasks (F6)
- status: open
Hiding it would make a question or failure from an unconnected project invisible in the new view.

## nv-now-handoff · What does “Hand to another workspace” create?
- default: A new goal in the chosen workspace (title from the task, editable), or an open goal you pick; the task's old goal link is removed; only workspaces that see the task's project are offered
- options: New goal by default | Pick an existing goal first | Ask the target workspace's manager to place it
- scenario: handoff
- from: cez/nv-now-tasks (F6)
- status: open
Offered from a task row's ⋯ on Tasks. The manager-proposed hand-off card (prototype “Hand the fix to Delivery?”) needs a decision kind on the server and is not built.

## nv-now-failing-routine · When does a routine show in Now?
- default: When it is on and its newest run failed; the row opens the workspace's Routines
- options: Newest run failed | Two failures in a row | Any failure this week
- scenario: rt-failing
- from: cez/nv-now-tasks (F6)
- status: open
Not counted in the Now badge (the attention list's count stays the server's).

## nv-now-backup · How does a workspace on a backup account show in Now?
- default: One row per workspace “answers with backup #N”, with its reason and when #1 is back; the ⓘ opens Switch back now and Agent settings
- options: A row in Now | Only in the workspace header
- scenario: limit
- from: cez/nv-now-tasks (F6)
- status: open
Reuses Classic's `ActiveAgentInfo`; not counted in the badge, since nothing is blocked.

## nv-now-palette · What does ⌘K list in the new view?
- default: Now, Tasks and workspaces first; goals, routines and “New goal in …” once you type; tasks as in Classic; settings, New workspace and Switch to Classic. Classic's Views and Projects groups step aside
- options: New-view groups only | New-view groups plus Classic's Views and Projects
- scenario: palette
- from: cez/nv-now-tasks (F6)
- status: open
Pull requests are found through their task (Classic's task search matches `#2318`).

## nv-now-bulk · Do bulk Stop, Archive and Delete work across projects in the new view's Tasks?
- default: Yes: one bulk call per project, Classic's confirmation and result toast; archived tasks are not listed
- options: Across projects | One project at a time
- scenario: manytasks
- from: cez/nv-now-tasks (F6)
- status: open
