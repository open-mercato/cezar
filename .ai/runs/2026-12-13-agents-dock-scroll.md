# Agents dock: cap the expanded list height

Goal: an expanded Agents dock with many sub-agents (20+) must not grow past the thread and push its own collapse toggle out of view.

Scope: `packages/web/src/routes/task-thread/agents-dock.tsx` — the expanded `<ul data-slot="agents-list">` gets a max height and its own vertical scroll; a unit test pins it.

Non-goals: the plan and skills docks (same pattern, not reported); any redesign of the dock.

Risks: CSS-only; jsdom cannot measure layout, so the test pins the classes and browser QA confirms the toggle stays visible.

## Progress

PR: #2804

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Fix

- [x] 1.1 Cap the agents list height with its own scroll, plus regression test — b3444097c

### Phase 2: QA follow-up

- [x] 2.1 Shrink the docks to the room under the run header — 194629d9e
