# Periodically wake monitoring sessions

> Issue: #654 · Depends on: `2026-07-24-long-running-waiting-sessions.md`

## TLDR

Monitoring wakes the same live agent every 5 minutes by default after it emits `CEZ:MONITORING`. Each wake creates a model turn, never overlaps another turn, and counts toward the 40-wakeup cap per monitoring epoch. A childless monitor that keeps re-parking hands off as `waiting` after 40 × 5 = 200 minutes; an unanswered hand-off's session closes after the default 15-minute idle timeout (215 minutes total) and the run stays `waiting` as an idle park (spec 2026-11-04-idle-closed-attention-state § Revision). Setting `monitoringWakeIntervalMinutes` to `null` explicitly selects park mode with no automatic model turns: the hand-off bound is four times the configured idle timeout (60 minutes at the default 15, also the fallback when idle timeout is disabled). A dispatched child still in flight postpones the hand-off.

## Resolved assumptions (autonomous defaults)

| # | Question | Applied default | Why | Confirm? |
|---|----------|-----------------|-----|----------|
| Q1 | Fixed or adaptive cadence? | Fixed 1–60 minute interval; default 5 minutes. | It is predictable across backends and easy to explain, test, and budget. | ok |
| Q2 | Default behavior? | `monitoringWakeIntervalMinutes` defaults to `5`. A childless monitor that keeps re-parking is handed to the user as `waiting` after 40 wakeups; an unanswered hand-off's session closes after the configured idle timeout (40 × 5 + 15 = 215 minutes by default), leaving it `waiting` until a message reopens it. Explicit `null` selects park mode: hand-off after four times `resources.idleTimeoutMinutes` (60 minutes at the default 15, or when idle timeout is disabled), followed by the configured idle timeout (75 minutes total with idle timeout 15). With idle timeout `null` or `0`, either hand-off raises attention and rests at `waiting` with the session open. | The default cadence gives monitoring an exit that needs no human; explicit park mode spends no model turns, and disabling idle timeout deliberately leaves the hand-off open. | ok |
| Q3 | Native backend scheduler or cezar timer? | Cezar timer using `AgentSession.sendMessage`. | Claude has `/loop`, but Codex CLI/app-server has no documented equivalent; parity belongs at the runner seam. | ok |
| Q4 | Safety bound? | 40 automatic wakeups per monitoring epoch. | Reuses cezar's existing autonomous continuation ceiling and prevents forgotten loops from spending indefinitely. | ok |

## Problem Statement

The foundational spec keeps agent-declared monitoring sessions alive and bounds their process capacity. A parked session, however, has no event source that tells the agent CI completed. A user can manually reply, and an external integration may eventually steer it, but stabilization workflows commonly need local polling on a modest cadence.

Automatic wake-ups default to five minutes (#810); setting the interval to `null` explicitly chooses park mode. Every wake creates a real model turn, so the UI must explain the cost and the 40-wakeup cap. The behavior must be identical across Claude, Codex, and OpenCode rather than exposing a capability only when a backend happens to ship its own scheduler.

## Research

Claude Code's session-scoped [`/loop`](https://code.claude.com/docs/en/scheduled-tasks) is explicitly designed to poll deployments, PRs, and long builds. It supports fixed or adaptive intervals with one-minute minimum granularity, fires only between turns, restores unexpired jobs on resume, and expires recurring loops after seven days. Codex documents [scheduled tasks inside an existing chat](https://learn.chatgpt.com/docs/automations) for checking long-running operations at minute intervals, but that management surface is in ChatGPT web/desktop rather than Codex CLI; cezar drives Codex through app-server. Both validate returning to the same conversation on a cadence, but neither supplies a portable runner contract cezar can delegate to.

The shared subset is small: schedule while idle, send a normal follow-up into the same session, never replay missed ticks, and bound forgotten loops. Cezar can implement that once through `AgentSession.sendMessage` without importing vendor cron state or commands.

## Proposed Solution

Add nullable workspace resource `monitoringWakeIntervalMinutes`:

- `null` (explicit user choice): durable monitoring stays parked with no automatic wake-ups until user/external input, a dispatched child's report, or the liveness bound below;
- integer 1–60 (default `5`): after a turn parks with `CEZ:MONITORING`, schedule a wake after N minutes;
- wake prompt: “Re-check the downstream work you were monitoring. Continue toward the task goal; emit `CEZ:MONITORING` again only if it is still pending.”;
- when the next turn monitors again, schedule one new timer;
- after 40 automatic wakeups in the current monitoring epoch, emit a lifecycle note and hand the run to the user as an ordinary `waiting` park (idle timer armed if enabled, session left open for a reply); a run with a dispatched child still in flight stays parked for that child's report instead. A real user follow-up starts a new epoch; a child's report does not;
- while a dispatched child is `queued` or `running`, a due wake-up is skipped (not counted) and re-armed: the child's settle report wakes the run on its own. A child parked `waiting` on a human does not defer it (spec 2026-09-10-dispatch, A15), so the commander can still notice it;
- a monitoring park with nothing in flight that hears nothing for four times the configured `resources.idleTimeoutMinutes` (default 15 minutes; `MONITORING_LIVENESS_MS` = 4 × `DEFAULT_IDLE_TIMEOUT_MINUTES` = 60 minutes is the fallback for `null` or `0`) is handed to the user as `waiting` the same way, which is the bound when the interval is null. At the wake-up cap the same bound is armed as a fallback; if a dispatched child is still in flight when it expires, it re-arms and waits for that child;
- a hand-off is parked like a mid-workflow `CEZ:ASK` (`askParked`): the second half of the fuse follows the configured idle timeout. When enabled, the idle timer closes the session without a reply and the run stays `waiting` as an idle park (`idleClosedAt`, no process), never `done`/`review` on work the agent said was still pending; the next message reopens it (spec 2026-11-04-idle-closed-attention-state § Revision). With idle timeout `null` or `0`, no idle timer closes it: the hand-off raises attention and rests at `waiting` with the session open rather than settling. A cezar restart still settles a handed-off run `failed` the same way. With no dispatched child in flight, the default total fuse is 40 × 5 + 15 = 215 minutes; explicitly selecting park mode with interval `null` gives 60 + 15 = 75 minutes at the default idle timeout.

Immediate autonomous mode keeps precedence and existing behavior. The timed mode starts only after the run actually parks as monitoring, including after immediate autonomous continuation reaches its own cap.

## Architecture

### Configuration and API

Extend the workspace `resources` schema and existing GET/PUT contract:

```ts
monitoringWakeIntervalMinutes: z.number().int().min(1).max(60).nullable().default(DEFAULT_MONITORING_WAKE_MINUTES).catch(DEFAULT_MONITORING_WAKE_MINUTES)
```

The key is additive, live-refreshable, `.passthrough()` safe, and requires no migration or environment variable. `DEFAULT_MONITORING_WAKE_MINUTES` is `5`; absent or invalid/corrupt values use that cadence. API PUT accepts `1..60 | null`; explicit `null` cancels automatic wakeups and selects park mode, whose liveness bound still applies.

### Wake coordinator

Add one unref'd timer and `monitoringWakeups` counter to each relevant `ActiveRun`, plus an optional persisted `RunRecord.monitoringWakeAt` ISO-8601 timestamp:

1. Schedule only after a completed turn parks as monitoring and the interval is non-null.
2. Compute the deadline once from the scheduling instant, store the same `new Date(deadline).toISOString()` in `monitoringWakeAt`, and arm the timer from that deadline. The persisted field is display/observability state, not a second scheduler.
3. At expiry, synchronously verify the run is still monitoring and the session is open, then clear `monitoringWakeAt` before delivery so the UI never shows an already-fired deadline.
4. Deliver the fixed prompt through a private internal follow-up helper built on `AgentSession.sendMessage`; reuse state/slot cleanup but do not persist a fake user-authored message.
5. Increment and append an observable `automatic monitoring wake-up (N/40)` note.
6. Schedule the next timer only if that turn ends in monitoring again.
7. Cancel the timer and clear `monitoringWakeAt` on user follow-up, non-monitoring turn, done, cancel, finish, failure, backend end, recovery cleanup, config switching to null, or reaching the cap.

No concurrent turn or catch-up queue exists: a timer is only present between turns, and missed intervals collapse into the next possible single wake. A rejected send follows the existing backend-end path and never retry-spins.

### Compatibility

The backend seam already supports live follow-ups for Claude stream-json stdin, Codex app-server turns, and OpenCode HTTP sessions. No runner-specific API, marker, status, or new event kind is added. `monitoringWakeAt?: string` is an additive `RunRecord`/API field carried by the existing run update event; old records and clients continue to parse. The in-memory counter intentionally resets after process restart; existing session recovery governs whether a timer can be rebuilt for a genuinely live/recoverable monitor. A stale persisted deadline is cleared unless recovery proves the session is live and deliberately schedules a fresh future deadline.

### Change-aware wakes on a watched PR (#2040)

A wake-up turn re-reads the agent's whole context to learn, most of the time, that CI is still
running. A run that parks with a declared PR (`RunRecord.prNumber`, from the task text, `CEZ:PR=`
or an opened PR) therefore watches that PR instead of waking blind:

| # | Question | Applied default | Why |
|---|----------|-----------------|-----|
| W1 | What marks a CI wait? | Any monitoring park on a run with a declared PR, when an interval is configured. | No new marker or runner change; the fingerprint below includes reviews and comments, so a review wait is covered too. |
| W2 | What is "changed"? | PR state, head OID, conflicting flag, review decision, each check's (workflow, name, status, conclusion/state), review and comment counts — timings excluded. | Everything the woken agent could act on; `UNKNOWN`↔`MERGEABLE` flips are not. |
| W3 | Does a quiet tick count? | Yes, toward the same 40, with its own note. | The cap's load-bearing job is the park's wall-clock bound (200 min at 5); counting keeps it exact. |
| W4 | Unreadable forge? | `gh` absent, logged out, offline, `CEZ_DRY_RUN=1`, bad JSON: the tick wakes as before. | Degrades to today; never a silent park. |
| W5 | Waits the fingerprint cannot see? | After `MONITORING_PR_QUIET_CHECKS` (5) quiet ticks in a row the next tick wakes anyway. | A PR run may be monitoring a local process; it still gets a turn every ~30 min. |
| W6 | Default? | On; `CEZ_MONITORING_PR_WATCH=0` restores a turn per tick. | Owner-approved in AGENTS.md (2026-11-10): one `gh pr view` per tick replaces the agent's own `gh pr checks`. |

Mechanism: arming the wake timer for a park starts the watch and probes the baseline fingerprint.
At a due tick (after the supervision skip, which keeps precedence) the timer probes again: equal
→ count, note `automatic monitoring check (N/40): PR #n unchanged — no model turn`, re-arm;
otherwise the unchanged wake-up path. Leaving monitoring drops the watch, so the next park
re-baselines on what the woken turn saw. One check is in flight per watch; clearing the wake
timer (a message, a cancel, a re-arm, park mode) drops it, and arming returns early while one is
pending, so a late `gh` answer can never wake a run twice. Restart recovery re-arms through
`reconcileMonitoringWakeTimers`, which starts a fresh watch. Exits are unchanged: user message,
child report, cancel, cap hand-off, liveness in park mode and at the cap.

**Since #2981 (2026-12-19)** the same park also reads its PR between ticks, every 15–30 s
(`pr-watch.ts`, shared with manager PR watches; 5 min back-off when `gh` fails), and wakes the run
once per head and condition when its checks pass or fail, it conflicts, a review approves or requests
changes, or it merges or closes (`monitoredPrEvent`, `workflows/run.ts`). Each such wake counts toward
the 40. `CEZ_MONITORING_PR_WATCH=0` turns it off with the per-tick check; `CEZ_PR_EVENTS=1` adds
`gh event listen` on top. Recorded in AGENTS.md as pending owner ratification.

## UI/UX

Add a Settings → Resources field below Extra monitoring sessions:

- title: **Monitoring wake-up**;
- mode select: **Park until resumed** or **Re-check on an interval**;
- interval mode reveals a 1–60 minute numeric input and Save button; the default is 5 minutes, also the initial value when switching back from park mode;
- hint: **Park uses no model turns. Re-check sends the same agent a follow-up on this cadence until work completes or the 40-wakeup safety cap is reached.**;
- helper: **Claude offers a similar `/loop`; cezar applies this consistently to Claude, Codex, and OpenCode.**

The control uses the existing resource mutation, cache update, toast, keyboard, mobile, and validation patterns. Proposed mockup: `assets/long-running-waiting-sessions/mockup-01-resources-monitoring-capacity.png`.

### Session view

When a run has `status: running`, `activity: monitoring`, and `monitoringWakeAt`, the session/thread view shows the exact local wake deadline beside the monitoring state:

- label: **Next automatic check**;
- value: locale date and time including seconds and short time-zone name, rendered with `<time dateTime={monitoringWakeAt}>` (for example, **Jul 25, 2026, 10:15:00 UTC**);
- supporting relative text may update client-side (for example, **in 4m 12s**) but the absolute timestamp remains visible and is the accessible name/source of truth;
- no refetch interval is added—the existing global run event updates the field when a timer is scheduled, replaced, fired, or cancelled.

Monitoring without a scheduled wake shows **Parked — no automatic check scheduled** rather than inventing a time. After the 40-wakeup cap a childless run leaves monitoring for `waiting`, so the monitoring schedule line disappears with it; **Automatic checks paused — 40/40 reached** is shown only for a run that reached the cap while a dispatched child is still in flight and stays monitoring for that child's report. During an automatic turn, `activity` and `monitoringWakeAt` are cleared, so a stale deadline is never displayed while the agent is active. Invalid timestamps degrade to the parked copy and never render `Invalid Date`.

The same deadline should appear in the compact run status/header when space permits; on mobile it wraps beneath the monitoring pill. It must not exist only as a tooltip, and screen readers should announce a changed deadline through the existing status region without a continuously ticking live announcement.

## Edge Cases & Failure Scenarios

- Enabling interval mode for parked sessions schedules from the config-change time; no retroactive burst.
- Changing N cancels/replaces pending timers using the full new interval.
- Switching to Park cancels timers but leaves sessions alive.
- Client/server clock skew affects only optional relative copy; the exact server-computed ISO deadline remains authoritative.
- Refreshing or opening the session on another browser reconstructs the same exact deadline from `RunRecord.monitoringWakeAt`.
- A slow agent turn cannot overlap the cadence; no timer exists during the turn.
- A timer racing with terminal state re-checks synchronously and becomes a no-op.
- Wake #40 runs normally; if it monitors again, cezar emits the cap note and parks it `waiting` (or keeps it monitoring while a dispatched child is in flight).
- A user message resets the epoch; a config refresh alone does not.
- Backend disconnect uses the existing visible error/terminal path.
- Cezar restart does not promise vendor-process resurrection or missed-wake replay.

## Risks & Impact Review

- **Cost/network:** each tick is a model request. Default null, explicit UI copy, one-minute floor, and 40-wakeup cap bound surprise.
- **Race risk:** timer/turn lifecycle can double-send if cleanup is scattered. One coordinator/helper and fake-timer tests are mandatory.
- **Cost/network:** each wake creates a model turn. The default is a 5-minute interval; explicit `null` selects park mode with no automatic model turns. UI copy explains the cost, the one-minute floor, the 40-wakeup cap, and skipped wakeups while a dispatched child is in flight.
- **Rollback:** reverting removes timers and ignores the passthrough config key; durable parked monitoring from the foundational spec remains functional.

## Phasing

- **Phase 1 — backend-neutral coordinator:** config, timer lifecycle, synthetic follow-up helper, safety cap.
- **Phase 2 — operator control:** Resources mode/interval UI and live reconfiguration.
- **Phase 3 — verification:** cross-runner fakes, browser persistence flow, docs and screenshots.

## Implementation Plan

1. **Add the resource and run-record keys.** Extend workspace schema/load/response/input/web types with nullable range 1–60/default 5; invalid values fall back to 5 and explicit null selects park mode. Add optional `monitoringWakeAt` to the run schema and web API type. *Tests:* absent/null/valid/invalid config, merge-write/passthrough, API validation/live refresh, old run records without the field, valid ISO round-trip, and clearing through `updateRun`.
2. **Extract internal follow-up delivery.** Refactor `RunManager.sendMessage` so user-authored persistence stays at the public boundary while a private system follow-up reuses delivery/state/slot logic. *Tests:* user events remain byte-compatible; synthetic wake text never appears as a user message.
3. **Implement timer lifecycle and deadline publication.** Schedule only for parked monitoring, persist the exact deadline, cancel/clear on every exit or config change, and use unref. *Tests:* fake timers cover timestamp calculation, fire/clear, cancel, replace, race, no overlap, no catch-up, closed session, and stale recovery data.
4. **Enforce the safety epoch.** Count automatic wakes, stop after 40, append lifecycle notes, and reset only on real user input. *Tests:* 40th/41st boundary and config-refresh non-reset.
5. **Prove backend parity.** Run the same manager-level wake contract against Claude, Codex, and OpenCode fake sessions; no vendor scheduler/command is invoked.
6. **Add Resources UI.** Implement mode select, conditional interval editor, validation, Save, helper text, and accessibility. *Tests:* null/interval payloads, cache, pending/error states, boundaries, accessible names.
7. **Display the exact next wake.** Add the session/header presentation for scheduled, parked, active-turn, capped, and malformed-timestamp states using the existing run cache/event stream. *Tests:* exact localized date/time with time-zone and `<time dateTime>`, deadline replacement/removal, accessible status behavior, mobile wrapping, and no polling subscription.
8. **Add browser evidence and docs.** Persist both modes through reload; open a monitoring session and capture the exact next-check time in the session view; verify it changes after a wake and disappears on completion. Capture the Resources control and document cost/cap semantics. Run the full validation and package gates.
