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

## routines-unlinked-groups · How does the Routines page group routines that serve no goal?
- default: One line per project for automations, one “The workspace itself” line for manager jobs
- options: One line per project for automations, one “The workspace itself” line for manager jobs | All of them under “The workspace itself”
- scenario: maint-routines
- from: cez/nv-routines
- status: open
Existing routines have no goal yet, so one workspace line would hold all of them; a line per project keeps the page readable until they are linked from each routine’s “Serves”.

## routine-run-now-job · Can a manager job be run by hand?
- default: No Run now for manager jobs; only scheduled automations have it
- options: No Run now for manager jobs; only scheduled automations have it | Add a run-job-now route
- scenario: maint-routines
- from: cez/nv-routines
- status: open
There is no route that runs one job now. Asking the manager in its chat does the same thing today.

## routine-ask-schedule · Can “ask the manager” run at a time of day?
- default: No, manager jobs repeat every N minutes; a time of day needs “run a workflow”
- options: No, manager jobs repeat every N minutes; a time of day needs “run a workflow” | Add daily and weekday times to manager jobs
- scenario: declare-routine
- from: cez/nv-routines
- status: open
Manager jobs store only `everyMinutes`. The prototype’s “Every weekday at 08:30 → ask the manager” needs a schedule on jobs.

## routine-event-editor · Where is a routine on a GitHub event set up?
- default: In the automation editor of its project, linked from the routine sentence
- options: In the automation editor of its project, linked from the routine sentence | In the routine sentence, with event chips
- scenario: declare-routine
- from: cez/nv-routines
- status: open
The new sentence editor covers schedules. Events need filters (author, labels) that the automation editor already handles.

## routine-merge · What does “Merge into one” do?
- default: Keeps the busiest routine as it is and pauses the others, which keep their history
- options: Keeps the busiest routine as it is and pauses the others, which keep their history | Creates one new routine and deletes the others
- scenario: rt-overlap
- from: cez/nv-routines
- status: open
Pausing can be undone and loses nothing. Overlaps are found by the same workflow on a timer, or the same GitHub events; “Keep them apart” is remembered in this browser only.

## routine-new-report · Where do reports of a new automation routine go?
- default: The workspace chat, linked to this workspace’s manager; “only on failure” by default
- options: The workspace chat, linked to this workspace’s manager; “only on failure” by default | After every run by default
- scenario: declare-routine
- from: cez/nv-routines
- status: open
A routine added for a goal is linked to that goal at once, so its reports belong to the goal once goal chats receive them.

## settings-timed-pause · Does workspace pause support timed durations ("for an hour", "until tomorrow")?
- default: Pause until resumed (`active: false`), reusing the existing manager deactivation toggle
- options: Pause until resumed | Add a `pausedUntil` wake timer on managers
- scenario: pause
- from: cez/nv-settings-workflows
- status: open
The manager store currently persists `active: boolean`. Reusing it avoids adding a new wake-timer field now; timed pause can layer on top later.

## wf-capabilities-edit · Are workflow capabilities edited as flags or derived from step tools?
- default: Displayed as server-derived badges (Read only, Pushes a branch, Opens pull requests, Posts on GitHub); the editor offers Standard vs Read only (`allowedTools: ['Read', 'Grep', 'Glob', 'LS']`)
- options: Standard vs Read only mapped to step tools | Independent capability flags stored in workflow YAML
- scenario: workflows
- from: cez/nv-settings-workflows
- status: open
Keeps what the UI promises honest with what the runner and `workflows/capabilities.ts` actually enforce.

## wf-v2-graph-edit · How should the new view edit `version: 2` graph workflows?
- default: Show derived steps and capabilities, with "Open in graph editor" as the only edit action
- options: Open in graph editor only | Also offer "Edit as steps" (saves a linear file over the graph)
- scenario: workflows
- from: cez/nv-settings-workflows
- status: open
Saving a step list over a `version: 2` file would drop its graph, so the new view never offers it; every workflow can still be inspected from one place.
