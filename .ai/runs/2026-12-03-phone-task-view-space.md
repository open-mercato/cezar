# Phone task view: give the conversation the screen

Goal: on a phone, the task view leaves only two lines for the conversation. Let the user fold the whole header (tabs included) and keep an idle reply box on one line.

Scope: `packages/web` only — `run-header.tsx`, `composer.tsx`, `task-composer.tsx`, `task-thread.tsx` and their tests.

Non-goals: the workspace window bar ("Chat ▾") and the multi-window switcher; desktop behavior; the /new composer.

## Implementation Plan

### Phase 1: Header fold on phones
- The collapse button shows on every width; on a phone it also folds the view tabs, the status/dispatch lines and the step rail.
- The #765 details disclosure moves to a "More" button at the end of the meta line (phones only).

### Phase 2: Resting composer on phones
- `Composer` gets `restOnPhone`: an empty, unfocused box shows only the field and Send/Stop; focusing the field brings back the controls. The task dock hides the usage line while resting.

## Risks
- Focus tracking on iOS Safari (blur on tap elsewhere). Send keeps working while resting because only a focused FIELD expands the box.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Header fold on phones

- [x] 1.1 Fold the header, tabs included, on phones — 0219b8a82

### Phase 2: Resting composer on phones

- [x] 2.1 Rest an idle empty composer on one line — a2bfe4280
