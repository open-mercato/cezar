# Loredesk plan execution: ready tasks start runs, merged PRs mark them done

Extends: .ai/specs/2026-12-26-loredesk-tracker-provider.md

## 📝 TLDR

With the Loredesk provider connected, a person can launch a desk task by hand. But the desk's dependency graph only
moves when someone sets each task to `done` after its PR merges. **Proposed:** an enabled automation runs each desk
task that becomes **ready**. The run claims the task and holds the claim while the run is in review. When the run's
PR merges, cezar marks the task `done`, with the PR attached. Loredesk then emits `task.ready` for the dependent tasks,
and the next poll launches them. The desk stores the dependency graph, and cezar never copies it.

## 📝 Problem Statement

- Cezar's tracker automations fire on creation and status events (`issue.opened`, `issue.status_changed`). Loredesk's
  `ready` flag is not a status: it is derived from `depends_on`. Verified live on 0.3.0, a dependent task stayed `open`
  with `ready:false` until its dependency was set to `done`, and then `task.ready` arrived.
- Nothing in cezar notices when a PR merges for a run that has settled in `review`:
  - `prEndState` is read only by the merged-branch refork on Continue;
  - `pr-watch` covers tasks parked on `CEZ:MONITORING` and manager watches only.

  So done-on-merge needs a trigger of its own.

## Resolved assumptions (autonomous defaults)

| # | Question | Applied default | Why | Confirm? |
|---|----------|-----------------|-----|----------|
| Q1 | How does "ready" reach the automation engine? | A new event, `issue.ready`, added to `trackerAutomationEventSchema` and advertised only by Loredesk. It fires on `task.ready`, and on `task.created` when the task is still `open` and `ready` when it is read. | Mapping it onto `issue.status_changed` would claim a transition that never happened. | reversible (additive enum value) |
| Q2 | Epics and stories also report `ready:true` | Filter on the provider's synthetic label `kind:<kind>`. The template preselects `kind:task`, and every claim sends `kind`. | Reuses the existing label filter. A claim without `kind` was seen live returning an epic. | reversible |
| Q3 | Webhooks or polling for desk events? | Polling `GET /api/v1/events?since=<seq>` in the existing tracker event cycle. Never webhooks. | Loredesk lets only `human:*` actors manage webhooks and blocks loopback URLs (verified live), and cezar has no inbound endpoint. | reversible |
| Q4 | Claim the task, given the 7200 s maximum lease? | Yes, but only for runs this automation launched. Claim at launch, and renew on every cycle of that automation until the PR merges or closes, the run ends with no PR, or the automation is paused or deleted. Runs launched by hand never claim. | The lease is what stops another desk agent from taking the task. The automation's own cycle renews it, so no new timer is needed. | reversible |
| Q5 | Write `done` back when the PR merges? | Yes, through a per-automation switch, "Mark the desk task done when its PR merges", on by default for Loredesk automations. It applies only to runs that hold a claim. | Without it the graph never advances, which is the whole point of the automation. Enabling the automation is the opt-in. | ⚠ NEEDS HUMAN CONFIRMATION (unattended write to an external system; to be listed under AGENTS.md "Pending owner ratification" when implemented) |
| Q6 | What notices the merge? | The same automation cycle: for each run it holds a claim for and that has a PR, one `prEndState` read per cycle through the forge. | It is bounded by the number of claimed runs, ends when the PR merges or closes, and adds no new poller. | reversible |

## 📝 Proposed Solution

Everything runs inside the existing tracker event cycle (`automations/event-poll-cycle.ts`) of an **enabled** Loredesk
automation:

1. **Poll:** `pollEvents` maps `task.ready` (and `task.created` when the task is ready) to `issue.ready`, and
   `task.created` to `issue.opened`. The desk's `seq` is the stable event identity and the receipt watermark.
2. **Launch:**
   - Before the agent starts, call `POST /tasks/claim {id, kind, lease_seconds: 7200}`.
   - On `CONFLICT`, the launch is logged as skipped and names the holder.
   - The claim is recorded on the run's tracker operation ledger with origin `system`.
3. **Hold:** each cycle extends the lease (`extend_lease_seconds: 7200`) for every run the automation holds a claim
   for, through `running`, `waiting` and `review`.
4. **Settle:** each cycle reads `prEndState` for held runs that have a PR.
   - **Merged:** `act` transition to `done` with `result` = "Merged <PR URL> (cezar run <id8>)" and
     `refs_add:[{type:"pr", url}]`. Release the hold.
   - **Closed without merge, or the run ends with no PR:** `act` transition to `open` (release) with a comment linking
     the run.
   - **Automation paused or deleted:** stop renewing, and let the leases lapse by themselves.

**Alternatives that lost:**
- **Arming a PR watch on every claimed run** (`pr-watch.ts`). Its subscriptions belong to parked monitoring sessions
  and managers. Adding a third subscriber kind costs more than one read per cycle.
- **Agent-written done** (`cez tracker transition` at the end of the run). The agent finishes before the merge, so the
  task would read `done` while the PR could still be rejected.

## 📝 Delta

### Capability: tracker-automations

**ADDED — `issue.ready` event.**
- WHEN a Loredesk task in the associated project becomes ready, THEN an enabled automation with `issue.ready` and
  matching label filters launches exactly one run for that event `seq`.
- WHEN Jira or Linear lists its automation options, THEN `issue.ready` is absent.

**ADDED — Claim hold.**
- WHEN an automation launches a run for a desk task, THEN cezar claims the task first. On conflict, no run starts and
  the automation log names the holder.
- WHILE the run is not ended, or is in `review` with an open PR, THEN each cycle extends the lease.
- WHEN a renewal returns `CONFLICT` because the lease lapsed and another actor claimed the task, THEN the hold is
  dropped, the run gets a notice, and no `done` is written later.

**ADDED — Done on merge.**
- WHEN a held run's PR is merged and `markDoneOnMerge` is on, THEN cezar sets the task to `done` with `result` and the
  PR ref, and records it in the ledger.
- WHEN the write fails, THEN the run shows "Desk not updated" with Retry, which re-reads before writing. The write is
  never retried silently.
- WHEN a held run's PR closes unmerged, or the run ends with no PR, THEN cezar releases the task (`state: open`) with a
  comment.

## 📝 Architecture

```mermaid
flowchart LR
  EV[desk /events seq — existing in Loredesk] --> PE[pollEvents — NEW in loredesk-events.ts]
  PE --> CY[tracker event cycle — existing]
  CY -->|issue.ready| L[launch + claim — NEW]
  CY -->|each cycle| H[renew + prEndState — NEW]
  H -->|merged| D[act done + PR ref]
  D --> EV
```

Takeaway: the trigger, the renewal and the merge check all ride the one poll loop an enabled automation already has.
When the automation is paused, all three stop.

- **New:**
  - `packages/cezar/src/server/tracker/loredesk-events.ts`
  - a small `automations/tracker-hold.ts`, which picks the held runs for an automation and runs renew, settle and
    release through the provider's `act`
- **Contract:**
  - `trackerAutomationEventSchema` gains `'issue.ready'`;
  - the tracker trigger of the automation definition gains an optional `markDoneOnMerge` (read as `true` when absent,
    and accepted only for Loredesk).
- **Ledger:** `receiptSchema` in `server/tracker/task-access.ts` gains an optional `origin: 'agent' | 'system'`. Old
  receipts, which lack the field, read as `agent`.
- **Run record:** an optional `automationTracker.hold` of `{ claimedAt, releasedAt?, outcome? }` marks a held run, and
  the hold selector reads it. Older records do not have it and are never held.

## 📝 Edge Cases & Failure Scenarios

| Scenario | Behaviour |
|---|---|
| Desk is unreachable for longer than the lease | The renewal misses and the lease lapses. On reconnect, the renewal either succeeds (nobody took the task) or hits `CONFLICT` (the hold is dropped and a notice is shown) |
| A task is cancelled on the desk mid-run | The renewal sees `cancelled`, drops the hold and shows a notice. The run is not stopped automatically |
| `gh` is unavailable | `prEndState` returns null, so this cycle does no settle work. The hold persists and is retried next cycle |
| Done write gets no answer | The ledger records `unknown`. Retry re-reads the task first, so it never writes `done` twice |
| Desk restored from a backup with a lower `seq` | The watermark is ahead of `max(seq)`. The cycle re-baselines without launching a backlog and logs it once |
| The automation edited to another project | Holds for the old project are released through `act` before the edit applies |

## 📝 Risks & Impact Review

- **Unattended writes and spend (Q5, Q6).** An enabled Loredesk automation does the following on its own:
  - writes claim, extend, release and done to the desk;
  - makes one `gh` read per held run per cycle;
  - starts runs, which spend model tokens.

  Per AGENTS.md, the implementation PR adds a "Pending owner ratification" entry. The opt-in version is
  `markDoneOnMerge` defaulting to false.
- **Reversibility.** Every desk write appears in Loredesk's history and can be undone with `loredesk revert`. Pausing
  the automation stops all cezar writes. Leases then lapse by themselves within 2 h.
- **Contract.** All changes are additive (one enum value and optional fields), so old run and automation files still
  parse.

## 📋 Phasing

1. **Ready automation:** `issue.ready`, the template and launch with claim.
2. **Hold and settle:** renew, `prEndState` settle, done or release, the notice with Retry.

## 📋 Implementation Plan

### Phase 1 — Ready automation

1.1 Add `'issue.ready'` to the contract enum, advertised only by Loredesk's `automationOptions`. Cover it in
    `event-capabilities.test.ts`.
1.2 Add `loredesk-events.ts` with the `pollEvents` mapping and the `seq` watermark. Test the regression re-baseline,
    timed continuations and a slow first page.
1.3 Claim at launch, recording `automationTracker.hold`. On conflict, skip the launch and log the holder. Test with a
    fake desk.
1.4 Add the template "Run ready Loredesk tasks" (`issue.ready`, label `kind:task`).

### Phase 2 — Hold and settle

2.1 Add `receiptSchema.origin`, with a test that old receipts parse as `agent`.
2.2 Add `tracker-hold.ts` and call it from the cycle:
    - renewals, with the `CONFLICT` drop;
    - the `prEndState` settle, with tests for the merged, closed and no-PR cases;
    - a regression test that fails without the cycle call.
2.3 Add `markDoneOnMerge`: the contract field, the editor switch and parity tests. Add the AGENTS.md
    "Pending owner ratification" entry in the same commit.
2.4 Add the run-page "Desk not updated" notice with Retry, plus a scenarios file and design sheets.
2.5 Archive step: once both phases land, move this spec to `.ai/specs/implemented/`.
