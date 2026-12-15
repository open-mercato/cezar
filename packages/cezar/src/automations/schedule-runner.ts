import { fireDeferred } from './deferred-lifecycle.ts';
import { nextScheduleOccurrence, scheduleOccurrencesBetween, scheduleZoneOf } from '@open-mercato/cezar-contract';
import type { AutomationInFlightRun } from './paused-work.ts';
import type { AutomationStore } from './store.ts';
import type { AutomationLogRecord, AutomationReceipt, ScheduleAutomationDefinition } from './types.ts';

/**
 * The schedule kind's evaluator (spec 2026-09-14-automations-redesign § Lifecycle): what fires
 * when a scheduled automation's occurrence comes due, by the timer or by hand.
 *
 * The one rule that matters is the AGE rule in `fire`: how late the occurrence is decides what
 * happens — on time (within the grace window) it is `scheduled`; late but within a day, the
 * LATEST missed occurrence fires once as `catch-up`; older, nothing fires and the log says how
 * many were skipped. The same rule applies whether the timer fired on time, the laptop slept, or
 * cezar just booted, and `nextRunAt` always advances from `max(occurrence, now)` — which is what
 * makes a burst impossible: a daily that slept three days fires one catch-up, not three.
 *
 * Receipts are per occurrence (`schedule:<instant>`), so a second cockpit on the same project,
 * or a re-armed timer, meets the receipt and logs `duplicate` — never a second launch. A held
 * lease and a duplicate are not failures and do not count towards the three-strike auto-pause.
 * Only a duplicate consumes the occurrence; contention retains it for a bounded retry.
 *
 * A `once` schedule (#771) has a single occurrence: the same age rule fires it on time, as a
 * catch-up within a day, or skips it — and whichever of those consumed it, the automation is then
 * paused (`retireOnce`) with a log row saying why, so it never sits "enabled" with nothing left to
 * fire. That covers a `duplicate` and a detection-only fire too: both consume the occurrence's
 * receipt. Edit the date and enable it again to reuse it.
 */

export const SCHEDULE_GRACE_MS = 10 * 60_000;
export const SCHEDULE_CATCH_UP_MS = 24 * 60 * 60_000;
export const SCHEDULE_AUTO_PAUSE_AFTER = 3;
/** The log row that explains why a consumed `once` is paused (`retireOnce`). */
export const ONCE_RETIRED_REASON = 'Paused: this one-time schedule has used its only occurrence. Pick a later date and enable it again to reuse it.';

export type ScheduleTrigger = 'schedule' | 'catch-up' | 'manual';

export interface ScheduleOccurrence {
  /** The scheduled wall-time instant (UTC ISO); for `manual`, the launch time. */
  at: string;
  trigger: ScheduleTrigger;
}

export type ScheduleLauncher = (
  definition: ScheduleAutomationDefinition,
  occurrence: ScheduleOccurrence,
  receiptId: string,
) => Promise<{ runId: string }>;

export interface ScheduleRunnerHandle {
  projectId: string;
  store: AutomationStore;
  /** The zone every schedule is evaluated in — the server's own. */
  timeZone: string;
  /** Absent = detection only (tests, or a cockpit that cannot launch): nothing is launched. */
  launch?: ScheduleLauncher;
  onChange?: (automationId: string, revision: number) => void;
  /** The earlier run of this automation still queued or running, if any: a due round skips behind
   *  it and a by-hand run refuses, so runs never pile up (#2094). Independent of the schedule type. */
  inFlightRun?: (automationId: string) => AutomationInFlightRun | undefined | Promise<AutomationInFlightRun | undefined>;
  now?: () => number;
  validateDeferred?: (definition: ScheduleAutomationDefinition) => Promise<void>;
  deferredHoldUntil?: (definition: ScheduleAutomationDefinition) => Promise<number | null>;
  deferredRunIds?: (automationId: string, ids: string[]) => Promise<string[]>;
}

export type ScheduleFireOutcome =
  | { result: 'launched' | 'catch-up' | 'manual'; runId: string; occurrenceAt: string }
  | { result: 'skipped' | 'duplicate' | 'lease-held' | 'failed' | 'detection-only'; occurrenceAt?: string; reason?: string }
  /** A by-hand run refused: an earlier run of this automation is still in flight. */
  | { result: 'already-running'; runId: string; reason: string }
  /** A `once` occurrence due behind an in-flight run: kept due, retried on the next tick. */
  | { result: 'held'; occurrenceAt: string; reason: string };

/** How many missed occurrences a late fire counts before it stops walking (#1818). */
const MISSED_COUNT_CAP = 4_000;

export class ScheduleRunner {
  constructor(private readonly handle: ScheduleRunnerHandle) {}

  private now(): number {
    return this.handle.now?.() ?? Date.now();
  }

  /** The automation's own zone when it pins one (spec 2026-12-15-cron-schedules), else the server's. */
  private zone(definition: ScheduleAutomationDefinition): string {
    return scheduleZoneOf(definition, this.handle.timeZone);
  }

  /**
   * When the timer should next fire this definition: the stored `nextRunAt`, or — for a
   * definition never armed, or whose schedule was edited (the PUT clears `nextRunAt`) — the next
   * occurrence after now, which is then persisted so every process agrees on it.
   */
  dueAt(definition: ScheduleAutomationDefinition): number | null {
    // #1818: another cockpit may have edited/removed a secondary trigger since this timer
    // captured its definition. Never repopulate its cleared due state from the stale union.
    const current = this.handle.store.get(definition.id);
    if (!current || current.revision !== definition.revision) return null;
    if (definition.deferredStart) {
      const saved = definition.deferredStart;
      return definition.enabled ? Math.max(saved.manualRequested ? 0 : Date.parse(saved.notBefore), saved.holdUntil ? Date.parse(saved.holdUntil) : 0) : null;
    }
    const state = this.handle.store.state(definition.id) ?? {};
    if (state.nextRunAt) return Date.parse(state.nextRunAt);
    const next = nextScheduleOccurrence(definition, this.now(), this.zone(definition));
    if (next === null) return null;
    this.handle.store.setState(definition.id, (current) => ({ ...current, revision: definition.revision, nextRunAt: new Date(next).toISOString() }));
    return next;
  }

  /** The timer fired (or boot found a past-due occurrence): apply the age rule and launch. */
  async fire(definition: ScheduleAutomationDefinition): Promise<ScheduleFireOutcome> {
    if (definition.deferredStart) return fireDeferred(this.handle, definition, false);
    const now = this.now();
    const due = this.dueAt(definition);
    if (due === null) return { result: 'skipped' };
    const age = now - due;
    // A held one-time occurrence launches whenever the run it waited behind ends, however late.
    const held = definition.schedule.type === 'once' && this.handle.store.state(definition.id)?.heldOccurrenceAt === new Date(due).toISOString();
    if (age <= SCHEDULE_GRACE_MS || held) {
      return this.launch(definition, { at: new Date(due).toISOString(), trigger: 'schedule' }, now);
    }
    // Late. Every occurrence from the due one up to now was missed; the newest may catch up.
    // Count from the actual due time, including sparse monthly schedules. Leave room for a
    // catch-up and an extra occurrence that proves some were omitted. Beyond the cap only
    // the last day matters for the launch decision.
    const zone = this.zone(definition);
    const missed = scheduleOccurrencesBetween(definition, due, now + 1, zone, MISSED_COUNT_CAP + 2);
    const truncated = missed.length > MISSED_COUNT_CAP + 1;
    const latest = truncated
      ? scheduleOccurrencesBetween(definition, now - SCHEDULE_CATCH_UP_MS, now + 1, zone, MISSED_COUNT_CAP).at(-1)
      : missed.at(-1) ?? due;
    if (latest !== undefined && now - latest <= SCHEDULE_CATCH_UP_MS) {
      // The missed-occurrences row is written after the overlap check, so it says what really happened.
      return this.launch(definition, { at: new Date(latest).toISOString(), trigger: 'catch-up' }, now, {
        advance: true, missedBefore: truncated ? MISSED_COUNT_CAP : missed.length - 1, missedTruncated: truncated,
      });
    }
    this.logSkipped(definition, truncated ? MISSED_COUNT_CAP : Math.max(1, missed.length), null, truncated);
    this.advance(definition, now, now);
    this.retireOnce(definition);
    return { result: 'skipped', ...(latest !== undefined ? { occurrenceAt: new Date(latest).toISOString() } : {}) };
  }

  /** `POST /automations/:id/run`: fire now, by hand, paused or not; `nextRunAt` is untouched. */
  async runNow(definition: ScheduleAutomationDefinition): Promise<ScheduleFireOutcome> {
    if (definition.deferredStart) return fireDeferred(this.handle, definition, true);
    const busy = await this.alreadyRunning(definition);
    if (busy) return busy;
    const now = this.now();
    return this.launch(definition, { at: new Date(now).toISOString(), trigger: 'manual' }, now, { advance: false });
  }

  /** Retry a `launch-error` receipt of this kind: the same receipt, fired again by hand. */
  async retry(definition: ScheduleAutomationDefinition, receipt: AutomationReceipt): Promise<ScheduleFireOutcome> {
    if (definition.deferredStart) return fireDeferred(this.handle, definition, true);
    const busy = await this.alreadyRunning(definition);
    if (busy) return busy;
    const now = this.now();
    const occurrence: ScheduleOccurrence = { at: receipt.occurrenceAt ?? new Date(now).toISOString(), trigger: 'manual' };
    const lease = this.handle.store.acquireLease();
    if (!lease) return { result: 'lease-held', occurrenceAt: occurrence.at };
    try {
      if (!lease.isValid()) return { result: 'lease-held', occurrenceAt: occurrence.at };
      // Re-checked under the lease: a timer fire may have launched since the fast path.
      const inFlight = await this.handle.inFlightRun?.(definition.id);
      if (inFlight) return this.busy(inFlight);
      const reserved: AutomationReceipt = { ...receipt, status: 'reserved', error: undefined, updatedAt: new Date(now).toISOString() };
      this.handle.store.appendReceipt(reserved);
      return await this.launchReserved(definition, occurrence, reserved, now, { advance: false }, lease);
    } finally {
      lease.release();
    }
  }

  private async launch(
    definition: ScheduleAutomationDefinition,
    occurrence: ScheduleOccurrence,
    now: number,
    options: { advance: boolean; missedBefore?: number; missedTruncated?: boolean } = { advance: true },
  ): Promise<ScheduleFireOutcome> {
    const { store } = this.handle;
    const lease = store.acquireLease();
    if (!lease) {
      // The holder may only be editing a composer start, not launching this occurrence.
      // Keep it due; the workspace scheduler applies its retry floor on contention.
      return { result: 'lease-held', occurrenceAt: occurrence.at };
    }
    try {
      if (!lease.isValid()) return { result: 'lease-held', occurrenceAt: occurrence.at };
      const current = store.get(definition.id);
      if (!current || current.revision !== definition.revision) return { result: 'skipped', reason: 'The automation changed before this occurrence was reserved.' };
      // Never pile up (#2094): checked under the lease for every trigger, so a by-hand run and a
      // timer fire cannot both pass. A due round is skipped, not queued, with a warning row.
      const inFlight = await this.handle.inFlightRun?.(definition.id);
      if (inFlight && occurrence.trigger === 'manual') return this.busy(inFlight);
      const missed = options.missedBefore ?? 0;
      if (inFlight && definition.schedule.type === 'once' && options.advance) return this.hold(definition, occurrence, inFlight);
      if (inFlight) {
        if (missed > 0) this.logSkipped(definition, missed, null, options.missedTruncated);
        const reason = overlapReason(occurrence.at, inFlight, this.zone(definition));
        store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'skipped', reason, overlapRunId: inFlight.runId });
        if (options.advance) this.advance(definition, Date.parse(occurrence.at), now);
        return { result: 'skipped', occurrenceAt: occurrence.at, reason };
      }
      if (missed > 0) this.logSkipped(definition, missed, Date.parse(occurrence.at), options.missedTruncated);
      const eventId = occurrence.trigger === 'manual' ? `manual:${occurrence.at}` : `schedule:${occurrence.at}`;
      const receipt = store.reserveReceipt({ automationId: definition.id, revision: definition.revision, eventId, occurrenceAt: occurrence.at });
      if (!receipt) {
        store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'duplicate', reason: `Already handled: the ${occurrence.at} occurrence already ran.` });
        if (options.advance) {
          this.advance(definition, Date.parse(occurrence.at), now);
          // The receipt already consumed this occurrence, so a `once` has nothing left to fire.
          this.retireOnce(definition);
        }
        return { result: 'duplicate', occurrenceAt: occurrence.at };
      }
      return await this.launchReserved(definition, occurrence, receipt, now, options, lease);
    } finally {
      lease.release();
      try { store.maybeCompact(); } catch { /* append-only state remains readable; next fire retries */ }
    }
  }

  private async launchReserved(
    definition: ScheduleAutomationDefinition,
    occurrence: ScheduleOccurrence,
    receipt: AutomationReceipt,
    now: number,
    options: { advance: boolean },
    lease: { isValid(): boolean },
  ): Promise<ScheduleFireOutcome> {
    const { store } = this.handle;
    if (!this.handle.launch) {
      store.appendReceipt({ ...receipt, status: 'launch-error', error: 'This cockpit cannot launch tasks.', updatedAt: new Date(now).toISOString() });
      if (options.advance) {
        this.advance(definition, Date.parse(occurrence.at), now);
        // The `launch-error` receipt stays retryable from the log, as for a failed launch.
        this.retireOnce(definition);
      }
      return { result: 'detection-only', occurrenceAt: occurrence.at, reason: 'This cockpit cannot launch tasks.' };
    }
    const started = Date.now();
    const result: AutomationLogRecord['result'] = occurrence.trigger === 'schedule' ? 'launched' : occurrence.trigger;
    try {
      if (!lease.isValid()) throw new Error('automation schedule lease was lost');
      const launched = await this.handle.launch(definition, occurrence, receipt.receiptId);
      // The task side effect is now real. Even if the lease heartbeat was lost
      // while awaiting it, persist the run id so a successor cannot retry it.
      store.appendReceipt({ ...receipt, status: 'launched', runId: launched.runId, updatedAt: new Date(this.now()).toISOString() });
      if (!lease.isValid()) return { result, runId: launched.runId, occurrenceAt: occurrence.at };
      store.appendLog({
        automationId: definition.id, revision: definition.revision, result,
        reason: reasonFor(occurrence, this.zone(definition)),
        receiptId: receipt.receiptId, runId: launched.runId, durationMs: Date.now() - started,
      });
      store.setState(definition.id, (current) => ({
        ...current,
        revision: definition.revision,
        ...(options.advance ? { nextRunAt: nextIso(definition, Math.max(Date.parse(occurrence.at), now), this.zone(definition)), lastRunAt: occurrence.at, heldOccurrenceAt: undefined } : {}),
        lastSuccessAt: new Date(this.now()).toISOString(),
        consecutiveFailures: 0,
      }));
      this.handle.onChange?.(definition.id, definition.revision);
      if (options.advance) this.retireOnce(definition);
      return { result, runId: launched.runId, occurrenceAt: occurrence.at };
    } catch (error) {
      // Do not let an owner that lost its guard publish failure state after a
      // successor has taken over. The reserved receipt remains the successor's
      // durable hand-off rather than being rewritten by the stale process.
      if (!lease.isValid()) return { result: 'lease-held', occurrenceAt: occurrence.at };
      const message = error instanceof Error ? error.message : String(error);
      store.appendReceipt({ ...receipt, status: 'launch-error', error: message, updatedAt: new Date(this.now()).toISOString() });
      store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'failed', reason: message, receiptId: receipt.receiptId, durationMs: Date.now() - started });
      this.recordFailure(definition, occurrence, now, options.advance);
      return { result: 'failed', occurrenceAt: occurrence.at, reason: message };
    }
  }

  private recordFailure(definition: ScheduleAutomationDefinition, occurrence: ScheduleOccurrence, now: number, advance: boolean): void {
    const { store } = this.handle;
    let failures = 0;
    store.setState(definition.id, (current) => {
      failures = (current.consecutiveFailures ?? 0) + 1;
      return {
        ...current,
        revision: definition.revision,
        consecutiveFailures: failures,
        ...(advance ? { nextRunAt: nextIso(definition, Math.max(Date.parse(occurrence.at), now), this.zone(definition)) } : {}),
      };
    });
    if (failures >= SCHEDULE_AUTO_PAUSE_AFTER && definition.enabled) {
      const { id, revision, createdAt: _c, updatedAt: _u, ...editable } = definition;
      const paused = store.update(id, revision, { ...editable, enabled: false });
      store.appendLog({ automationId: id, revision: paused.revision, result: 'failed', reason: `Paused after ${SCHEDULE_AUTO_PAUSE_AFTER} consecutive launch failures; fix the task and enable it again.` });
      this.handle.onChange?.(id, paused.revision);
      return;
    }
    this.handle.onChange?.(definition.id, definition.revision);
    if (advance) this.retireOnce(definition);
  }

  /**
   * Pause a `once` automation whose single occurrence was just consumed, and say so in the log.
   * Best-effort: a revision conflict (or a delete) means another process or the user changed it
   * first, and their write wins. Any other failure — a mutation lease held by a launch elsewhere —
   * leaves it enabled with nothing left to fire, so that state gets an `error` row explaining it.
   * Never throws: it runs inside `launchReserved`'s try, after the task already launched.
   */
  private retireOnce(definition: ScheduleAutomationDefinition): void {
    if (definition.schedule.type !== 'once' || !definition.enabled) return;
    const { store } = this.handle;
    const { id, revision, createdAt: _c, updatedAt: _u, ...editable } = definition;
    let row: Parameters<AutomationStore['appendLog']>[0];
    try {
      const paused = store.update(id, revision, { ...editable, enabled: false });
      this.handle.onChange?.(id, paused.revision);
      row = { automationId: id, revision: paused.revision, result: 'skipped', reason: ONCE_RETIRED_REASON };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === 'automation revision conflict' || message === 'automation not found') return;
      row = { automationId: id, revision, result: 'error', reason: `Could not pause this one-time schedule after its occurrence (${message}); it stays enabled with nothing left to fire. Pause it, or pick a later date.` };
    }
    try { store.appendLog(row); } catch { /* an unwritable log must not undo a launch that already happened */ }
  }

  /** Fast path before the lease; `launch` and `retry` re-check under it. */
  private async alreadyRunning(definition: ScheduleAutomationDefinition): Promise<ScheduleFireOutcome | undefined> {
    const inFlight = await this.handle.inFlightRun?.(definition.id);
    return inFlight ? this.busy(inFlight) : undefined;
  }

  /** A by-hand run never starts beside one still in flight; the caller tells the user. */
  private busy(inFlight: AutomationInFlightRun): ScheduleFireOutcome {
    const when = inFlight.occurrenceAt ? ` the ${clock(inFlight.occurrenceAt, this.handle.timeZone)} run` : ' an earlier run';
    return { result: 'already-running', runId: inFlight.runId, reason: `Already running:${when} is still ${inFlight.status === 'queued' ? 'queued' : 'running'}. Wait for it to finish.` };
  }

  /**
   * A `once` has no later round to wait for, so its occurrence is held rather than skipped: kept
   * due (and not retired), logged once, and launched by the first tick after the run ends.
   */
  private hold(definition: ScheduleAutomationDefinition, occurrence: ScheduleOccurrence, inFlight: AutomationInFlightRun): ScheduleFireOutcome {
    const { store } = this.handle;
    const reason = `Holding the ${clock(occurrence.at, this.zone(definition))} one-time run: ${previousRun(inFlight, this.zone(definition))} is still ${inFlight.status === 'queued' ? 'queued' : 'running'}. It starts when that run finishes.`;
    if (store.state(definition.id)?.heldOccurrenceAt !== occurrence.at) {
      store.setState(definition.id, (current) => ({ ...current, revision: definition.revision, heldOccurrenceAt: occurrence.at }));
      store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'skipped', reason, overlapRunId: inFlight.runId });
      this.handle.onChange?.(definition.id, definition.revision);
    }
    return { result: 'held', occurrenceAt: occurrence.at, reason };
  }

  private advance(definition: ScheduleAutomationDefinition, fromMs: number, now: number): void {
    this.handle.store.setState(definition.id, (current) => ({
      ...current,
      revision: definition.revision,
      nextRunAt: nextIso(definition, Math.max(fromMs, now), this.zone(definition)),
    }));
    this.handle.onChange?.(definition.id, definition.revision);
  }

  private logSkipped(definition: ScheduleAutomationDefinition, count: number, firedInstead: number | null, truncated = false): void {
    const quantity = truncated ? `at least ${count}` : String(count);
    const ending = firedInstead === null ? 'nothing was launched for them.' : 'only the latest one caught up.';
    this.handle.store.appendLog({
      automationId: definition.id,
      revision: definition.revision,
      result: 'skipped',
      reason: `Missed ${quantity} ${firedInstead === null ? '' : 'older '}occurrence${count === 1 ? '' : 's'} while cezar was not running; ${ending}${truncated ? ' Older missed occurrences omitted.' : ''}`,
    });
  }
}

function nextIso(definition: ScheduleAutomationDefinition, afterMs: number, timeZone: string): string | undefined {
  const next = nextScheduleOccurrence(definition, afterMs, timeZone);
  return next === null ? undefined : new Date(next).toISOString();
}

function clock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

/** e.g. "Skipped the 14:00 run: the 13:30 run was still running." */
function previousRun(inFlight: AutomationInFlightRun, timeZone: string): string {
  return inFlight.occurrenceAt
    ? `the ${clock(inFlight.occurrenceAt, timeZone)}${inFlight.trigger === 'manual' ? ' run started by hand' : ' run'}`
    : 'the previous run';
}

export function overlapReason(occurrenceAt: string, inFlight: AutomationInFlightRun, timeZone: string): string {
  const previous = previousRun(inFlight, timeZone);
  return `Skipped the ${clock(occurrenceAt, timeZone)} run: ${previous} was still ${inFlight.status === 'queued' ? 'queued' : 'running'}.`;
}

function reasonFor(occurrence: ScheduleOccurrence, timeZone: string): string {
  const when = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(occurrence.at));
  switch (occurrence.trigger) {
    case 'schedule': return `Scheduled run at ${when}.`;
    case 'catch-up': return `Caught up the ${when} occurrence missed while cezar was not running.`;
    case 'manual': return `Started by hand at ${when}.`;
  }
}
