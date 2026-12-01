# Open questions: manager workspace

Each question names the default being built, so work never waits for an answer. The prototype shows them in its
**Open questions** panel; `src/sync_questions.py` reads every `## <id> · <question>` section below, so keep that format:

```
## <id> · <the question>
- default: <what is being built now>
- options: <option> | <option> | …
- scenario: <prototype scenario id it affects>
- from: <who asked: prototype, or a branch>
- status: open | decided
<one or two lines of context>
```

## nv-data-goal-links · Where are a goal's links to its tasks and routines stored?
- default: On the goal record (`taskRefs`, `routineRefs` in `~/.cezar/managers/<id>/goals.json`), at most one goal per task or routine in a workspace
- options: On the goal record | On each task, automation and job record
- scenario: taskview
- from: cez/9cf88e49 (data layer)
- status: open
No rewrite of `runs.json` or `automations.json`; Classic stays untouched, and `pausedWithGoal` sits next to the link.

## nv-data-idle-closed · Is a session closed for inactivity a failure?
- default: No: a waiting session with `idleClosedAt` (and legacy failed ones with it) read as closed after inactivity, never failed
- options: Closed after inactivity | Failed
- scenario: task-states
- from: cez/9cf88e49 (data layer)
- status: open
Matches the prototype's rule: “Closed after inactivity is not a failure: reopen it to carry on.”

## nv-data-resume-routines · Does reopening a goal turn its paused routines back on?
- default: No, it asks: resume returns the routines paused with the goal and turns them on only with `resumeRoutines: true`
- options: Ask first | Turn them back on | Leave them off
- scenario: goalreached
- from: cez/9cf88e49 (data layer)
- status: open
As the prototype's reopen question (“Turn its N routines back on?”); unattended routines never re-arm silently.

## nv-data-goal-turns · Does a message in a goal's chat start a manager turn?
- default: Not yet: the message is stored in the goal's chat and answered once goal turns exist (known gap in F1)
- options: Store only for now | Start a turn on every message
- scenario: goalchat
- from: cez/9cf88e49 (data layer)
- status: open
Keeps the manager engine's turn scheduling unchanged until goal-scoped prompts are designed.

## nv-data-migration · Do workspace settings and goals need a config migration?
- default: No: optional fields on the manager record and a versioned `goals.json`, no `schemaVersion` bump
- options: Additive fields, no migration | A config migration
- scenario: settings
- from: cez/9cf88e49 (data layer)
- status: open
Follows `workspace/migrations.ts`: state files keep the additive-zod convention and never migrate.

## nv-data-setting-defaults · What do existing workspaces default to?
- default: Merge proposals as a card, autonomy “routine”, notify on decisions; goals inherit the workspace
- options: Card · routine · decisions | Chip · ask · everything
- scenario: merge
- from: cez/9cf88e49 (data layer)
- status: open
The prototype's defaults (`mergeStyle || 'card'`, `autonomy: 'routine'`, `notify: 'decisions'`).
