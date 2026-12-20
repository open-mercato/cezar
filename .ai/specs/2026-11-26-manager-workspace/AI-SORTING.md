# Sorting work into goals: data and AI calls

Three features share one job, “which goal does this work belong to?”. Prototype scenarios: `prep`, `prep-fail`
(migration, a background job from Classic), `hint-say` (workspace page hints, under the say line), `split-card`, `split-chip` (goal chat).
Defaults taken here are in `OPEN-QUESTIONS.md` (`sort-*`, `hint-*`, `split-*`).

## Shared building blocks

- **Work item digest**: per task or pull request, a short line made locally, no AI: title, project, branch, changed
  paths (top 5 directories from the run's diff stat or the PR's files), status, dates, PR number, author. Tasks come from
  `runs.json` (`GET /workspace/runs-index`), PRs from `GET /api/v1/p/:projectId/github` (open and last 30 days merged).
- **Goal digest**: title, purpose, `keys`-like topic words, and the digests of its last 20 items.
- **Where it runs**: the server, as a manager-style model turn on the workspace manager's agent and account
  (`packages/cezar/src/managers/engine.ts`), with a small, cheap model (the workspace's “namer” model, the one branch
  naming and check instructions already use). Never in the browser. `CEZ_DRY_RUN=1` returns a canned answer.
- **Output is structured**: a zod schema in `packages/contract` (`goalProposalSchema`), validated before use; anything
  that does not parse falls back to “no suggestion”.
- **Nothing changes without a click**: AI output is stored as a proposal; applying it is a normal API call.

## 1. Migration: a background job from Classic, no review (3 Dec)

- **Entry**: Classic › ⚙ › Try new view opens a small panel: agent and account (the shared select, preselected from
  manager settings) and Start. New users with no tasks keep the plain onboarding; nothing to sort.
- **Job**: server-side and persisted (`~/.cezar/migrations/<workspaceId>.json`): survives closing the panel, a reload
  and a server restart. Batches of about 25 run in parallel (four at once), then one merge pass names and de-duplicates
  goals; about a minute for a few hundred items.
- **Progress events** to the page: one per batch (`read n of N`), one per goal placement (goal, count, the titles just
  placed), one per merge (`merged k goals into X`). The panel shows only these; reopening Try new view shows them again.
- **Ready**: a quiet banner in Classic, “Your new view is ready” · Switch. Switch applies the grouping as is: tasks
  created after the sort are placed into their best goal at that moment, unsure items go to their best goal, and no
  counts of unsure items are shown. You land on your goals; Classic stays one click away and loses nothing.
- **Failure**: panel and banner say which account and why, in plain words, with the account select and Try again.
- **Editing later**: rename and merge from a goal's ⋯; move a task from its view (`goalId` on runs).

## 2. Hints on the workspace page

- **Trigger**: when a task lands or a PR opens in the workspace, at most once an hour per workspace, and only if there
  are at least 3 loose tasks (no goal; before #2961 also the workspace's Quick tasks) or a goal with 8+ items.
- **Cheap first pass, no AI**: cluster loose items by shared changed paths and title words; propose only clusters of
  3+ items. A goal is a split candidate when its items form two clusters with little overlap.
- **AI only to name and explain** a candidate cluster (one small call, a few hundred tokens): title and the “why” lines.
- **Stored**: hints in the workspace record (`hints: [{id, kind, itemIds, title, why, state}]`); dismissing stores the
  item set so the same hint never returns; acting creates the goal and moves the items (`goalId` on each run).
- **Shown**: under the say line, one hint at a time (“1 of 2”), with Why? one click away.

## 3. The goal manager suggests a split

- **Trigger**: a message you write in a goal's chat, or a task that lands in the goal.
- **Cheap first pass, no AI**: compare the message or the task's digest with each active goal's topic words; or a lead
  word like “also”, “separately”. Only when that flags something does the goal manager decide, inside the turn it
  already runs for the message (no extra call: the suggestion is part of its reply, as a `split` action).
- **Output**: a manager action `{kind: 'split', targetGoalId | null, title}` shown in the reply box (or as a chip).
  Answers: make it its own goal, move it, keep it. Uses the existing decision route
  (`POST /workspace/managers/:id/actions/:actionId/decision`).
- **Stored**: the action like any manager action; moving a task sets its `goalId`; moving a message copies it to the
  target goal's chat with a link back.

## What the data layer needs (#2599)

- `goalId` on runs (optional) and a way to move a run between goals.
- `hints` and `migration proposal` storage in `~/.cezar`.
- A `split` manager action type, and goal topic words kept on the goal (from the title, purpose and recent items).
