# Toggle autonomous mode on a started task

## Goal
The user can switch a task between autonomous and supervised after it was started.

## Scope
- `PATCH /api/v1/runs/:id` accepts `autonomous: boolean`; 409 for a dispatched subtask (its parent waits for its report).
- The change applies to the next turn end. Nothing is resumed or nudged by the toggle itself.
- Turning it off adds a one-time note to the next user message or Continue prompt.
- The task header shows the mode and switches it.

Non-goals: waking a parked task on enable, subtasks, CLI flag.

## Implementation Plan
### Phase 1: service
Record + live state update; queued runs read the record at start; off-note.
### Phase 2: cockpit
Mode control in the run header, with scenarios and screenshots.

## Risks
- PR #2121 also edits the turn-end handlers.
- Trunk-based runs carry the landing wording of the start mode in their system prompt; the off-note restates it.

## Progress

PR: #2833

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: service

- [x] 1.1 API and run manager toggle with tests — a4c145a4f

### Phase 2: cockpit

- [x] 2.1 Run header mode control with tests and scenarios — 4235112b2
