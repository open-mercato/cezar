# New task button on the phone Tasks tab

Engine: om-auto-create-pr (steps: 2, --loop: no)

## Goal

A phone user can create a task from the Tasks tab when Manager is on.

## Scope

`tasks-overview.tsx` renders the floating button regardless of `managersAvailable`, plus its test, the mobile docs page and the managers spec.

Non-goals: the empty states' "Ask a manager" actions, the bottom bar, the Now page.

## Implementation Plan

### Phase 1: Restore the button

1. Render the button and update the regression test.
2. Update the docs page and the spec.

## Risks

Reverses part of #2272, which let Manager own mobile task creation. The button must not cover the last card or the manager heads.

## Progress

PR: #2731

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Restore the button

- [x] 1.1 Render the button and update the regression test — 3f20f9b31
- [x] 1.2 Update the docs page and the spec — 6e3dd7412
