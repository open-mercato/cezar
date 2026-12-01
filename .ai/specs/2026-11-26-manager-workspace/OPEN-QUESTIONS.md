# Open Questions — Manager Workspace Data Layer

Decisions made during the data-layer build while the user is away. Each entry records the question, the sensible default chosen, and why.

## 1. Where are goal links to tasks and routines stored?
- **Question:** Should goal links be written onto existing `runs.json` / `automations.json` / `managers.json` records, or stored on the goal record itself (`~/.cezar/managers/<id>/goals.json`)?
- **Default chosen:** Stored on the goal record (`taskRefs` and `routineRefs` in `~/.cezar/managers/<id>/goals.json`), enforcing at most one goal per task/routine within a workspace when linking.
- **Why:** Reuses existing stores with zero storage rewrite of `runs.json` or `automations.json`, keeps Classic view 100% untouched, and keeps `pausedWithGoal` state right next to the goal link.

## 2. How does `deriveTaskState` classify `waiting` with `idleClosedAt`?
- **Question:** In cezar, an inactivity-closed waiting session stays `status: 'waiting'` with `idleClosedAt` set (while older records have `status: 'failed'` with `idleClosedAt`). Should both map to `closed_after_inactivity`?
- **Default chosen:** Yes — both `waiting` with `idleClosedAt` (when not `parked`, not `awaitingAnswerSince`, and no open question) and legacy `failed` with `idleClosedAt` (without `awaitingAnswerSince`) map to `closed_after_inactivity`, never `failed`.
- **Why:** Matches the prototype's 7-state rule ("Closed after inactivity is not a failure: reopen it to carry on") and unifies legacy and current idle-close records under one rule.

## 3. Does `POST /goals/:goalId/resume` automatically re-enable paused routines?
- **Question:** When reopening a paused or completed goal, should linked routines that were paused with the goal turn back on automatically, or wait for explicit confirmation?
- **Default chosen:** `resumeRoutines` defaults to `false`; the endpoint returns `pausedRoutineIds` (routines paused with the goal) and accepts `{ resumeRoutines: true }` to re-enable them.
- **Why:** Matches the prototype (`jobsOnReopen` asks "Turn its N routines back on?") and cezar's safety rule that unattended routines should not silently re-arm without user intent.

## 4. Should goal chat messages automatically start a manager model turn?
- **Question:** Should `POST /workspace/managers/:id/goals/:goalId/messages` immediately invoke a model turn on the manager engine, or persist the message cleanly for the view shell / follow-up PR to wire turns?
- **Default chosen:** Persist the user message to `~/.cezar/managers/<id>/goals/<goalId>/chat.ndjson` (using the same `ManagerMessage` schema and secret redaction) and return `201 { message }` without starting an unprompted model turn yet.
- **Why:** Keeps the data-layer PR focused on storage, read models, and API contracts without altering the manager engine's turn-scheduling/session-key state machine before the view shell defines goal-scoped turn prompts.

## 5. Workspace config `schemaVersion` migration vs additive-zod storage
- **Question:** Should adding workspace settings (`mergeProposals`, `autonomy`, `notifyMode`) and `goals.json` bump `WORKSPACE_MIGRATIONS` (`schemaVersion` in `~/.cezar/config.json`)?
- **Default chosen:** Use additive-zod optional fields on `managerSchema` (preserving unknown keys via `mergeRow` in `managers.json`) and a versioned `goals.json` (`version: 1`, `.passthrough()`) without adding a no-op `config.json` migration.
- **Why:** Follows `packages/cezar/src/workspace/migrations.ts`'s documented rule ("config-files-only — state files keep the existing additive-zod convention and never migrate") and zero-config ("missing files read as empty; absent settings use defaults without writing them").

## 6. Default values for workspace settings (`mergeProposals`, `autonomy`, `notifyMode`)
- **Question:** What should existing managers default to when `mergeProposals`, `autonomy`, or `notifyMode` are absent?
- **Default chosen:** `mergeProposals: 'card'`, `autonomy: 'routine'`, `notifyMode: 'decisions'`. Goals default each setting to `'inherit'` (follows the workspace).
- **Why:** Matches the prototype's defaults (`m.mergeStyle || 'card'`, `autonomy: 'routine'`, `notify: 'decisions'`, goal settings inheriting from workspace).
