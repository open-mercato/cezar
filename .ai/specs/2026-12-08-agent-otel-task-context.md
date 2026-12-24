# Agent OTel task context — label agents' own telemetry with their cezar task

Status: proposed (2026-12-08). Code: `packages/cezar/src/core/agent-otel-context.ts`, wired in
`RunManager.agentEnvForStep` (`packages/cezar/src/workflows/run.ts`) and the manager engine's agent
launches (`packages/cezar/src/managers/engine.ts`). Opt-in: `CEZ_AGENT_OTEL_CONTEXT=1`.

## Problem

Claude Code, Codex and Copilot CLI can export their own usage over OpenTelemetry (OTLP) to a
collector the user runs: one record per model call with model, tokens and cost. Teams use this to
see what their agents spend across machines. What a record cannot say is **which task** the call
was for. The agent does not know: it was handed a prompt in a worktree. cezar knows (task id,
project, issue, workflow, step), but nothing carries that knowledge into the agent's export, so
usage from cezar tasks cannot be attributed to the issue, PR or customer it served.

The standard carrier exists. Every OpenTelemetry SDK reads `OTEL_RESOURCE_ATTRIBUTES` at start and
copies it into each record's resource; verified on Codex 0.171 (Rust SDK, logs) and Copilot CLI
1.0.121 (traces), and part of Claude Code's documented OTel configuration. cezar cannot pass it
today: the curated agent environment (#427, `agent-env.ts`) forwards an allowlist, and `OTEL_*` is
not on it. That is the right default, because `OTEL_EXPORTER_OTLP_HEADERS` usually holds a
credential. The escape hatches do not fit either: `CEZ_ENV_PASSTHROUGH` and `CEZ_AGENT_ENV_FULL`
forward one static host value to every agent, while the label must differ per task.

## Shape

- **One variable, built by cezar per launch.** With `CEZ_AGENT_OTEL_CONTEXT` on, `agentEnvForStep`
  adds `OTEL_RESOURCE_ATTRIBUTES` to the launch's explicit env (the per-run `extraEnv`, which
  `buildChildEnv` always applies). It is the only `OTEL_*` name cezar writes; the allowlist is not
  widened and host `OTEL_*` values (endpoint, headers) are still dropped. With the toggle on, the
  one exception is the host `OTEL_RESOURCE_ATTRIBUTES` itself, merged in (see below): the
  operator put it there to label telemetry, so it must not hold a secret.
- **Keys, all under `cezar.*`:** `task_id` (run id), `project` (registry id), `repo` (`owner/name`
  from the automation item URL or the PR URL; never from running git), `issue`, `pr` (the run's
  `issueNumber`/`prNumber`, else the automation item's number), `workflow`, `step`, `branch`.
  Absent values are omitted. Text is trimmed and capped at 200 characters; numbers must be
  positive integers.
- **Encoding.** Only the characters that would split the variable or fall outside the spec's
  printable set are percent-encoded: `%` `,` `;` `=` `"` `\`, whitespace, control and non-ASCII.
  A branch such as `a,b=c` stays one attribute. Not a blanket `encodeURIComponent`: the Rust SDK
  Codex uses does not decode values, and in a live run `cez/e177f71b` reached the collector as
  `cez%2Fe177f71b`. Ordinary values (`owner/name`, branch names) now arrive verbatim. A consumer
  percent-decodes a value that contains `%` (a literal `%` is sent as `%25`, so decoding is exact).
  Text is capped at 200 characters (400 once encoded), cut by whole character, and a broken character becomes U+FFFD:
  a label never makes a launch fail.
- **Merge, not replace.** A host `OTEL_RESOURCE_ATTRIBUTES` (an operator's
  `deployment.environment=…`) is kept, minus any `cezar.*` entry in it, so a cezar started inside
  another cezar task never reports the outer task. A value the agent account's own env sets is
  merged too, after the host one, and wins for a key both set.
- **Every launch path that resolves an agent account**: new steps and Continue (both pass the step
  id), and the task-naming call (no step: its cost belongs to the task too). The auto-land
  commit-message helper does not go through `agentEnvForStep` and is unchanged.
- **A manager's own agent.** Manager turns (chat, watch, routine job) and the manager's connector
  probe and approved connector calls have no task. They carry `cezar.manager_id` instead, plus
  `cezar.goal_id` for a goal thread, `cezar.job_id` for a routine job and `cezar.turn` (the turn
  kind). A task a manager dispatches is a run like any other and carries `cezar.task_id`.
- **Next to cezar's own cost accounting, not instead of it.** cezar's usage ledger and Cost views
  attribute spend inside the cockpit. These labels serve a team that already collects agent
  telemetry outside cezar (alongside agent use cezar never sees) and wants it split by task.

## Zero config and exposure

Off by default (§ Zero config: a feature that changes what leaves the machine is opt-in). With it
on, cezar itself still sends nothing: an agent exports only if the user configured its OTel
exporter, and only to that user's destination. What the destination additionally receives is the
labels above: identifiers of the work, never prompts, paths, file contents or credentials.

Why opt-in rather than default-on: a collector set up for one purpose (say, latency) should not
start receiving project, repository and issue names because cezar was upgraded.

## Live check

`cezar run` from this branch on a scratch repo, Codex 0.171 with its own `[otel]` exporter pointed
at a local OTLP receiver, `CEZ_AGENT_OTEL_CONTEXT=1`: every exported log record (conversation
start, API request, SSE events) carried `cezar.task_id=<run id>`, `cezar.workflow=quick-task`,
`cezar.step=task`, `cezar.branch=cez/<id8>` next to Codex's own `service.name`. Headless
`cezar run` has no project id and no GitHub item, so `cezar.project`/`repo`/`issue` were absent,
as designed.

## Tests

`core/agent-otel-context.test.ts` (toggle, encoding, merge, caps) and
`workflows/agent-profile-wiring.test.ts` (off by default, values from the run record, handed to the
child by `buildChildEnv`), `managers/engine.test.ts` (a manager's chat, watch and job turns carry
its manager id, job id and turn kind, only with the toggle on). The zero-config env pin in the same file is unchanged.

## Not in this change

- A cezar-side OTLP exporter (task records, quota readings). Out of scope: this only labels what
  the agents already export.
- Settings UI. One env toggle, like the other agent-env switches.
