# Run forecast before Start

**Status:** implemented · **Date:** 2026-11-30

## Problem

The `/new` composer says nothing about what a task will cost until it has run. The project's own
`runs.json` already knows: tokens, cost and duration of every finished run, with its workflow,
agent and model.

## Decision

- `GET /api/v1/p/:projectId/run-forecast?source&ref&runner&model&chars` (also on the boot mount)
  answers `{ available: false }` or `{ available: true, basis, samples, tokens, durationMs, costUsd? }`,
  each a `{ p25, median, p75 }` range. Schema: `packages/contract/src/run-forecast.ts`.
- Samples are runs in `review` or `done` (ended at `finishedAt`) or parked in `waiting` (ended at
  `waitingSince`; quick-task ends its turn there), with `startedAt` and `tokensUsed > 0`.
  Failed and cancelled runs are left out: their spend is not the price of the task.
- A skill run is matched by its inline chain (`workflow: '(planned)'`, one step named for the skill).
- Tiers, tightest first, each needing 3 samples: source + agent + model, source + agent, source,
  agent, whole project. Within a tier, the 30 prompts nearest in length (log scale) are used.
- `costUsd` appears only when 3 of those samples reported a cost.
- Time is the agent's working time: each `turn.started` to the turn event that closes it, from the
  run's NDJSON log, read only for the chosen samples and cached by the log's mtime. Wall clock
  would count a human reading the reply (a `done` run closed a day later). A log with no closed
  turn falls back to the wall-clock span.
- The path is `/run-forecast`, not `/runs/forecast`, so it can never be read as `GET /runs/:id`.

## Cockpit

A muted chip beside Start: `~180.0k tok · ~12 min · ~$0.90`, with quartiles and the basis in its
tooltip. It shows only once text is typed and a forecast is available; it hides while a schedule
is chosen. The prompt length is bucketed to powers of two so typing does not refetch per key.

## Zero config

No model call, no network, no new state, no setting. A project without history shows nothing.

## Not now

Showing the actual result beside the forecast on the finished run (forecast accuracy), and a
forecast for multi-variant starts.
