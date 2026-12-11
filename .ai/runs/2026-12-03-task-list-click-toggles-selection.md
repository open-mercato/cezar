# Task list: a row click toggles selection while selecting

## Goal

While tasks are being selected on the Tasks list, a click on the row (or card) body toggles that
row's checkbox instead of opening the task, so a missed checkbox never discards the selection.

## Scope

- `packages/web/src/routes/tasks-overview.tsx` — `TableRow` and `TaskCard` click handlers; pass
  `selectionMode` to `TaskCard`.
- `packages/web/src/routes/tasks-overview-actions.test.tsx` — regression tests.

Cause: selection is local state in `useTasksOverviewSelection`; navigating to `/tasks/:id`
unmounts the list, so a stray row click (the row's `onClick` only skips `a, button, input`)
throws the selection away.

## Non-goals

- Persisting the selection across navigation (option B).
- Changing the title link: it stays a real `<Link>`, so a click on the title (or a middle-click)
  still opens the task in selection mode.

## Implementation Plan

### Phase 1: Toggle on row click in selection mode

1.1 In selection mode (toolbar Select on, or one row picked) the row/card body click calls
    `onSelect(run.id)` instead of `navigate(to)`; outside it, behaviour is unchanged. Tests:
    row click toggles in selection mode, card too, title link still navigates, plain click
    without selection still navigates.

## Risks

- Users relying on row click to open a task while something is selected must use the title.
  This matches common bulk-select lists (Gmail).

## Progress

PR: #2646

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Toggle on row click in selection mode

- [x] 1.1 Row and card click toggle selection in selection mode — 52e90e8ef
