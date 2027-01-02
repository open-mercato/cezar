import { fireDeferred } from './deferred-lifecycle.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { PREPARE_SHUTDOWN, PrepareLifecycle, samePrepareRun } from './prepare-lifecycle.ts';
import { nextScheduleOccurrence, scheduleOccurrencesBetween, scheduleZoneOf } from '@open-mercato/cezar-contract';
import type { AutomationInFlightRun } from './paused-work.ts';
import { ITEM_EVENT_PREFIX, itemEventId, type AutomationLease, type AutomationStore } from './store.ts';
import { isLogUrl, isScheduleAutomation, type AutomationLogRecord, type AutomationReceipt, type AutomationRuntimeState, type ScheduleAutomationDefinition } from './types.ts';
import { PREPARE_ITEMS_DEFAULT_PER_ROUND, prepareItems, type AutomationScriptChange, type PrepareItem } from '@open-mercato/cezar-contract';
import { itemContext, type PrepareContext, type PrepareOutcome } from './prepare.ts';
import { changedStepPin } from './step-kinds.ts';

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
  /** A prepare automation's script result, for `{{script.*}}` in the prompt. */
  prepared?: PrepareContext;
}

/** One prepare round: the script ran, or a pinned file changed and nothing ran. */
export type PrepareRound =
  | { kind: 'ran'; outcome: PrepareOutcome }
  | { kind: 'changed'; change: Omit<AutomationScriptChange, 'at'> }
  /** A fan-out script (spec 2026-12-16-multi-project-automations § 5): one leg per covered project.
   *  `skipped`: items of a one-run script that named none of the routine's repos. */
  | { kind: 'items'; legs: PrepareLeg[]; skipped?: PrepareItem[] };

/** One project's run of a fan-out script: its outcome, why it could not run, or a changed pin. */
export interface PrepareLeg {
  projectId: string;
  outcome?: PrepareOutcome;
  error?: string;
  change?: Omit<AutomationScriptChange, 'at'>;
}

export type PrepareExecutor = (
  definition: ScheduleAutomationDefinition,
  occurrence: ScheduleOccurrence,
  state: AutomationRuntimeState,
  signal?: AbortSignal,
) => Promise<PrepareRound>;

/** A fan-out item's failed launches before it stops retrying on its own (spec 2026-12-16 § 5). */
export const ITEM_LAUNCH_ATTEMPTS = 3;
/** A fan-out item's tasks that may fail or be cancelled in a row before it stops starting again. */
export const ITEM_RELAUNCH_LIMIT = 3;
/** How often a still-printed item's receipt is refreshed, so it ages out 90 days after the last print. */
const SEEN_REFRESH_MS = 24 * 60 * 60 * 1_000;

/** A round's options: `forceItem` retries one fan-out item by hand, past its attempt limit. */
type RoundOptions = { advance: boolean; forceItem?: string };

/** How long a prepared round waits for the launch lease before it gives up (retryable). */
const PREPARED_LEASE_WAIT_MS = 60_000;

export type ScheduleLauncher = (
  definition: ScheduleAutomationDefinition,
  occurrence: ScheduleOccurrence,
  receiptId: string,
) => Promise<{ runId: string }>;

/** A fan-out item's task as the runner needs it: `autoResumeAt` = a failed run that resumes itself;
 *  `awaitingAnswer` = a failed run that still owes the user a question or an idle park (still live). */
export type ItemRunStatus = { status: string; autoResumeAt?: string; awaitingAnswer?: boolean };

/** Start one fan-out item's task in the project that printed it. */
export type ScheduleItemLauncher = (
  definition: ScheduleAutomationDefinition,
  occurrence: ScheduleOccurrence,
  receiptId: string,
  projectId: string,
) => Promise<{ runId: string }>;

export interface ScheduleRunnerHandle {
  projectId: string;
  store: AutomationStore;
  /** The zone every schedule is evaluated in — the server's own. */
  timeZone: string;
  /** Absent = detection only (tests, or a cockpit that cannot launch): nothing is launched. */
  launch?: ScheduleLauncher;
  /** A fan-out item's launch, in any covered project. Absent = items are detected, not launched. */
  launchItem?: ScheduleItemLauncher;
  /** A fan-out item's task status in the project that printed it; undefined when unknown. Absent = an
   *  item with a task never starts again; with it, a task that ended for good (failed with no pending
   *  auto-resume, or cancelled) frees its item. */
  itemRunStatus?: (projectId: string, runId: string) => ItemRunStatus | undefined | Promise<ItemRunStatus | undefined>;
  onChange?: (automationId: string, revision: number) => void;
  /** The earlier run of this automation still queued or running, if any: a due round skips behind
   *  it and a by-hand run refuses, so runs never pile up (#2094). Independent of the schedule type. */
  inFlightRun?: (automationId: string) => AutomationInFlightRun | undefined | Promise<AutomationInFlightRun | undefined>;
  now?: () => number;
  /** Runs a prepare automation's script. Absent = such an automation fails its rounds here. */
  prepare?: PrepareExecutor;
  prepareLifecycle?: PrepareLifecycle;
  validateDeferred?: (definition: ScheduleAutomationDefinition) => Promise<void>;
  deferredHoldUntil?: (definition: ScheduleAutomationDefinition) => Promise<number | null>;
  deferredRunIds?: (automationId: string, ids: string[]) => Promise<string[]>;
}

export type ScheduleFireOutcome =
  | { result: 'launched' | 'catch-up' | 'manual'; runId: string; occurrenceAt: string }
  | { result: 'skipped' | 'duplicate' | 'lease-held' | 'failed' | 'detection-only' | 'nothing-to-do' | 'script-ok'; occurrenceAt?: string; reason?: string }
  /** A prepare automation's script started; `done` settles with what the round did. */
  | { result: 'preparing'; occurrenceAt: string; done: Promise<ScheduleFireOutcome> }
  /** A by-hand run refused: an earlier run of this automation is still in flight. */
  | { result: 'already-running'; runId?: string; reason: string }
  /** A `once` occurrence due behind an in-flight run: kept due, retried on the next tick. */
  | { result: 'held'; occurrenceAt: string; reason: string };

/** How many missed occurrences a late fire counts before it stops walking (#1818). */
const MISSED_COUNT_CAP = 4_000;

export class ScheduleRunner {
  private readonly prepareLifecycle: PrepareLifecycle;

  constructor(private readonly handle: ScheduleRunnerHandle) {
    this.prepareLifecycle = handle.prepareLifecycle ?? new PrepareLifecycle();
  }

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
    const at = new Date(due).toISOString();
    const state = this.handle.store.state(definition.id);
    // A one-time run waits for an earlier real run to settle. A preview hold expires with the catch-up window.
    const waitingForRun = definition.schedule.type === 'once' && state?.heldOccurrenceAt === at;
    const heldByPreview = state?.previewHeldOccurrenceAt === at && age <= SCHEDULE_CATCH_UP_MS;
    if (age <= SCHEDULE_GRACE_MS || waitingForRun || heldByPreview) {
      return this.launch(definition, { at, trigger: 'schedule' }, now);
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
    // A fan-out item's failed launch: a fresh round that starts that item, if the script still prints it.
    if (receipt.eventId.startsWith(ITEM_EVENT_PREFIX)) {
      if (receipt.status !== 'launch-error' || receipt.runId) return { result: 'skipped', reason: 'The receipt is no longer retryable.' };
      return this.launch(definition, { at: new Date(now).toISOString(), trigger: 'manual' }, now, { advance: false, forceItem: receipt.eventId });
    }
    const occurrence: ScheduleOccurrence = { at: receipt.occurrenceAt ?? new Date(now).toISOString(), trigger: 'manual' };
    const { store } = this.handle;
    let preparation: AutomationLease | undefined;
    const lease = this.handle.store.acquireLease();
    if (!lease) return { result: 'lease-held', occurrenceAt: occurrence.at };
    try {
      if (!lease.isValid()) return { result: 'lease-held', occurrenceAt: occurrence.at };
      // Re-checked under the lease: a timer fire may have launched since the fast path.
      const inFlight = await this.inFlight(definition);
      if (inFlight) return this.busy(definition, inFlight);
      if (store.get(definition.id)?.revision !== definition.revision) return { result: 'skipped', reason: 'The automation changed before retry.' };
      if (definition.prepare) {
        preparation = store.acquirePrepareLease(definition.id, { occurrenceAt: occurrence.at, trigger: occurrence.trigger });
        if (!preparation) return { result: 'lease-held', occurrenceAt: occurrence.at };
      }
      const reserved = store.reserveRetry(receipt.receiptId);
      if (!reserved) {
        preparation?.release();
        return { result: 'skipped', reason: 'The receipt is no longer retryable.' };
      }
      const stepChange = changedStepPin(definition);
      if (stepChange) {
        preparation?.release();
        return this.pauseForChange(definition, reserved, stepChange);
      }
      if (preparation) return this.startPrepare(definition, occurrence, reserved, now, { advance: false }, preparation);
      return await this.launchReserved(definition, occurrence, reserved, now, { advance: false }, lease);
    } catch (error) {
      preparation?.release();
      throw error;
    } finally {
      lease.release();
    }
  }

  private async launch(
    definition: ScheduleAutomationDefinition,
    occurrence: ScheduleOccurrence,
    now: number,
    options: RoundOptions & { missedBefore?: number; missedTruncated?: boolean } = { advance: true },
  ): Promise<ScheduleFireOutcome> {
    const { store } = this.handle;
    let preparation: AutomationLease | undefined;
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
      // A prepare script still running counts too: its task may not exist yet.
      // A fan-out routine's tasks never block its next round: dedupe, not overlap, stops a relaunch.
      const inFlight = await this.inFlight(definition);
      if (inFlight && occurrence.trigger === 'manual') return this.busy(definition, inFlight);
      if (inFlight?.status === 'previewing') {
        // Keep nextRunAt so a deferred catch-up still counts from the original missed round.
        if (occurrence.trigger === 'schedule' && store.state(definition.id)?.previewHeldOccurrenceAt !== occurrence.at) {
          store.setState(definition.id, current => ({ ...current, revision: definition.revision, previewHeldOccurrenceAt: occurrence.at }));
        }
        return { result: 'lease-held', occurrenceAt: occurrence.at, reason: 'Waiting for the script preview to finish.' };
      }
      const missed = options.missedBefore ?? 0;
      if (inFlight && definition.schedule.type === 'once' && options.advance) return this.hold(definition, occurrence, inFlight);
      if (inFlight) {
        if (missed > 0) this.logSkipped(definition, missed, null, options.missedTruncated);
        const reason = overlapReason(occurrence.at, inFlight, this.zone(definition));
        store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'skipped', reason, ...(inFlight.runId ? { overlapRunId: inFlight.runId } : {}) });
        if (options.advance) this.advance(definition, Date.parse(occurrence.at), now);
        return { result: 'skipped', occurrenceAt: occurrence.at, reason };
      }
      if (missed > 0) this.logSkipped(definition, missed, Date.parse(occurrence.at), options.missedTruncated);
      const eventId = occurrence.trigger === 'manual' ? `manual:${occurrence.at}` : `schedule:${occurrence.at}`;
      if (definition.prepare) {
        preparation = store.acquirePrepareLease(definition.id, { occurrenceAt: occurrence.at, trigger: occurrence.trigger });
        if (!preparation) return { result: 'lease-held', occurrenceAt: occurrence.at };
      }
      const receipt = store.reserveReceipt({ automationId: definition.id, revision: definition.revision, eventId, occurrenceAt: occurrence.at });
      if (!receipt) {
        preparation?.release();
        store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'duplicate', reason: `Already handled: the ${occurrence.at} occurrence already ran.` });
        if (options.advance) {
          this.advance(definition, Date.parse(occurrence.at), now);
          // The receipt already consumed this occurrence, so a `once` has nothing left to fire.
          this.retireOnce(definition);
        }
        return { result: 'duplicate', occurrenceAt: occurrence.at };
      }
      const stepChange = changedStepPin(definition);
      if (stepChange) {
        preparation?.release();
        if (options.advance) this.advance(definition, Date.parse(occurrence.at), now);
        return this.pauseForChange(definition, receipt, stepChange);
      }
      if (!preparation) return await this.launchReserved(definition, occurrence, receipt, now, options, lease);
      // The script runs outside the lease: it may take minutes, and the lease is the project's.
      // Advance now, so the timer never fires this occurrence again while the script runs.
      if (options.advance) this.advance(definition, Date.parse(occurrence.at), now);
      return this.startPrepare(definition, occurrence, receipt, now, options, preparation);
    } catch (error) {
      preparation?.release();
      throw error;
    } finally {
      lease.release();
      try { store.maybeCompact(); } catch { /* append-only state remains readable; next fire retries */ }
    }
  }

  /** A fan-out routine's tasks never block it: dedupe, not overlap, stops a relaunch. Only its script does. */
  private async inFlight(definition: ScheduleAutomationDefinition): Promise<AutomationInFlightRun | undefined> {
    const preparing = this.handle.store.preparingRun(definition.id);
    if (preparing || definition.prepare?.fanOut) return preparing;
    return await this.handle.inFlightRun?.(definition.id);
  }

  /** Start the script in the background: a timer tick or a Run now never waits minutes for it. */
  private startPrepare(
    definition: ScheduleAutomationDefinition,
    occurrence: ScheduleOccurrence,
    receipt: AutomationReceipt,
    now: number,
    options: RoundOptions,
    preparation: AutomationLease,
  ): ScheduleFireOutcome {
    const done = this.prepareLifecycle.run(this.handle.store, definition, signal =>
      this.prepareAndLaunch(definition, occurrence, receipt, now, options, preparation, signal))
      .catch((error): ScheduleFireOutcome => ({ result: 'failed', occurrenceAt: occurrence.at, reason: error instanceof Error ? error.message : String(error) }))
      .finally(() => preparation.release());
    return { result: 'preparing', occurrenceAt: occurrence.at, done };
  }

  /** The script, the gate, then the agent launch (or a log row saying why none started). */
  private async prepareAndLaunch(
    definition: ScheduleAutomationDefinition,
    occurrence: ScheduleOccurrence,
    receipt: AutomationReceipt,
    now: number,
    options: RoundOptions,
    preparation: AutomationLease,
    signal: AbortSignal,
  ): Promise<ScheduleFireOutcome> {
    const { store } = this.handle;
    const started = Date.now();
    let round: PrepareRound | { kind: 'error'; reason: string };
    try {
      signal.throwIfAborted();
      if (!preparation.isValid()) throw new Error('The prepare script lost its execution lease.');
      if (!this.handle.prepare) throw new Error('This cockpit cannot run prepare scripts.');
      round = await this.handle.prepare(definition, occurrence, store.state(definition.id) ?? {}, signal);
    } catch (error) {
      round = { kind: 'error', reason: error instanceof Error ? error.message : String(error) };
    }
    if (signal.aborted) return this.stopPrepared(definition, receipt, signal, options.advance);
    const currentDefinition = this.currentPrepareDefinition(definition);
    if (!preparation.isValid() || !currentDefinition) {
      return this.skipPrepared(definition, receipt, 'The automation changed while its prepare script was running.');
    }
    definition = currentDefinition;
    if (round.kind === 'error') {
      const { reason: message } = round;
      store.appendReceipt({ ...receipt, status: 'launch-error', error: message, updatedAt: new Date(this.now()).toISOString() });
      store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'failed', reason: message, receiptId: receipt.receiptId, durationMs: Date.now() - started });
      this.recordFailure(definition, occurrence, now, false);
      if (options.advance) this.retireOnce(definition);
      return { result: 'failed', occurrenceAt: occurrence.at, reason: message };
    }
    if (round.kind === 'changed') return this.pauseForChange(definition, receipt, round.change);
    if (round.kind === 'items') {
      const changed = round.legs.find((leg) => leg.change);
      if (changed?.change) return this.pauseForChange(definition, receipt, { ...changed.change, path: `${changed.projectId}: ${changed.change.path}` });
      const stepChange = changedStepPin(definition);
      if (stepChange) return this.pauseForChange(definition, receipt, stepChange);
      return this.launchItems(definition, occurrence, receipt, now, options, round.legs, signal, round.skipped ?? []);
    }
    const { outcome } = round;
    if (!outcome.agentStarts) {
      const result = outcome.verdict === 'failed' ? 'failed' as const : outcome.verdict === 'nothing' ? 'nothing-to-do' as const : 'script-ok' as const;
      const reason = scriptReason(outcome);
      store.appendReceipt({
        ...receipt,
        status: result === 'failed' ? 'launch-error' : 'skipped',
        ...(result === 'failed' ? { error: reason.slice(0, 2_000) } : {}),
        updatedAt: new Date(this.now()).toISOString(),
      });
      store.appendLog({
        automationId: definition.id, revision: definition.revision, result, reason,
        receiptId: receipt.receiptId, durationMs: outcome.process.durationMs, script: { ...outcome.logSummary, agentStarted: false },
      });
      if (result === 'failed') {
        this.recordFailure(definition, occurrence, now, false);
      } else {
        store.setState(definition.id, (current) => ({
          ...current,
          revision: definition.revision,
          ...(occurrence.trigger !== 'manual' ? { lastRunAt: occurrence.at } : {}),
          lastSuccessAt: new Date(this.now()).toISOString(),
          consecutiveFailures: 0,
        }));
        this.handle.onChange?.(definition.id, definition.revision);
      }
      if (options.advance) this.retireOnce(definition);
      return { result, occurrenceAt: occurrence.at, reason };
    }
    const lease = await this.waitForLease(signal);
    try {
      if (signal.aborted) return this.stopPrepared(definition, receipt, signal, options.advance);
      const current = this.currentPrepareDefinition(definition);
      if (!preparation.isValid() || !current) {
        return this.skipPrepared(definition, receipt, 'The automation changed before the agent could start.');
      }
      if (!lease) {
        const result = this.skipPrepared(current, receipt, 'Another launch held the automation lease after the script finished. Retry it from the log.', {
          result: 'lease-held', script: { ...outcome.logSummary, agentStarted: false },
        });
        if (options.advance) this.retireOnce(current);
        return result;
      }
      return await this.launchReserved(current, { ...occurrence, prepared: outcome.context }, receipt, now, options, lease, outcome);
    } finally {
      lease?.release();
    }
  }

  /**
   * A fan-out round (spec 2026-12-16-multi-project-automations § 5): every new item starts its own
   * task in its project, up to the per-round cap. An item key that already has a receipt (a task,
   * a seeded "already reviewed", or one being launched) never starts again; a failed launch is
   * retried next round, and so is an item whose task failed or was cancelled, up to
   * ITEM_RELAUNCH_LIMIT in a row. A failed leg is logged and the other legs still launch.
   */
  private async launchItems(
    definition: ScheduleAutomationDefinition,
    occurrence: ScheduleOccurrence,
    receipt: AutomationReceipt,
    now: number,
    options: RoundOptions,
    legs: PrepareLeg[],
    signal: AbortSignal,
    skipped: readonly PrepareItem[] = [],
  ): Promise<ScheduleFireOutcome> {
    const { store } = this.handle;
    // Never started in another repo: said once a round, so the script's author can fix the item.
    if (skipped.length) {
      const names = skipped.slice(0, 5).map((item) => item.title ?? item.key).join(', ');
      store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'skipped', receiptId: receipt.receiptId,
        reason: `Skipped ${skipped.length === 1 ? '1 item' : `${skipped.length} items`} (${names}${skipped.length > 5 ? ', …' : ''}): ${skipped.length === 1 ? 'it names' : 'they name'} no repo of this routine.`.slice(0, 2_000) });
    }
    const cap = definition.prepare?.maxItemsPerRound ?? PREPARE_ITEMS_DEFAULT_PER_ROUND;
    const at = new Date(this.now()).toISOString();
    const perLeg: Array<Array<{ projectId: string; item: PrepareItem; outcome: PrepareOutcome; eventId: string; relaunch?: AutomationReceipt }>> = [];
    const refresh: AutomationReceipt[] = [];
    let forced: typeof perLeg[number][number] | undefined;
    let seen = 0;
    const gaveUp: string[] = [];
    const capNoted: AutomationReceipt[] = [];
    let failedLegs = 0;
    let found = 0;
    const ranLegs = new Set<string>();
    for (const leg of legs) {
      const mine: typeof perLeg[number] = [];
      perLeg.push(mine);
      if (leg.error || !leg.outcome || leg.outcome.verdict === 'failed') {
        failedLegs++;
        const reason = `${leg.projectId}: ${leg.error ?? scriptReason(leg.outcome!)}`;
        store.appendLog({
          automationId: definition.id, revision: definition.revision, result: 'failed', reason: reason.slice(0, 2_000), receiptId: receipt.receiptId,
          projectId: leg.projectId, ...(leg.outcome ? { script: { ...leg.outcome.logSummary, agentStarted: false }, durationMs: leg.outcome.process.durationMs } : {}),
        });
        continue;
      }
      ranLegs.add(leg.projectId);
      if (leg.outcome.verdict !== 'work') continue;
      for (const item of prepareItems(leg.outcome.context.json)) {
        found++;
        const eventId = itemEventId(leg.projectId, item.key);
        const entry = { projectId: leg.projectId, item, outcome: leg.outcome, eventId };
        const prior = store.receiptFor(definition.id, eventId);
        // Printed again: the key's 90 days start over (refreshed at most once a day).
        if (prior && prior.status !== 'reserved' && now - Date.parse(prior.seenAt ?? prior.updatedAt) > SEEN_REFRESH_MS) refresh.push(prior);
        if (eventId === options.forceItem && prior?.status === 'launch-error') { forced = entry; continue; }
        if (prior?.status === 'launched' && prior.runId && await this.endedUnsuccessfully(leg.projectId, prior.runId)) {
          if ((prior.relaunches ?? 0) >= ITEM_RELAUNCH_LIMIT) {
            // Said once, on the round it hits the cap; after that it reads like any item with a task.
            if (prior.capNotedAt) { seen++; continue; }
            gaveUp.push(item.title ?? item.key);
            // This write also refreshes its 90 days, so it replaces the refresh row (which would undo it).
            const refreshing = refresh.indexOf(prior);
            if (refreshing >= 0) refresh.splice(refreshing, 1);
            capNoted.push({ ...prior, capNotedAt: at, ...(refreshing >= 0 ? { seenAt: at } : {}) });
            continue;
          }
          mine.push({ ...entry, relaunch: prior });
          continue;
        }
        if (prior && (prior.status !== 'launch-error' || (prior.attempts ?? 1) >= ITEM_LAUNCH_ATTEMPTS)) { seen++; continue; }
        mine.push(entry);
      }
    }
    if (refresh.length) store.touchReceipts(refresh, at);
    for (const noted of capNoted) store.appendReceipt(noted);
    if (options.forceItem && !forced) {
      store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'nothing-to-do', receiptId: receipt.receiptId,
        reason: 'Nothing to retry: the script no longer prints that item.' });
    }
    // "Start from now" (spec § 5): each project's first successful round marks what exists as seen and
    // starts nothing there; a project whose script failed stays waiting, so its backlog never launches.
    const baseline = store.state(definition.id)?.itemsBaseline;
    const waitingFor = new Set(baseline === 'pending' ? legs.map((leg) => leg.projectId) : baseline ?? []);
    const marking = [...waitingFor].filter((projectId) => ranLegs.has(projectId));
    if (marking.length) {
      const backlog = perLeg.flat().filter((entry) => marking.includes(entry.projectId) && !store.receiptFor(definition.id, entry.eventId));
      store.seedReceipts(definition.id, definition.revision, backlog.map((entry) => entry.eventId));
      const still = [...waitingFor].filter((projectId) => !ranLegs.has(projectId));
      store.setState(definition.id, (current) => ({ ...current, itemsBaseline: still.length ? still : undefined }));
      const later = still.length ? ` ${still.join(', ')} ${still.length === 1 ? 'is' : 'are'} marked when ${still.length === 1 ? 'its' : 'their'} script runs.` : '';
      store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'baseline', receiptId: receipt.receiptId,
        reason: (backlog.length ? `Started from now: ${backlog.length === 1 ? '1 item' : `${backlog.length} items`} found are marked as seen. Only new ones start a task.` : 'Started from now: nothing to mark as seen.') + later });
      for (const list of perLeg) if (list[0] && marking.includes(list[0].projectId)) list.length = 0;
    }
    // Round-robin across projects, so one project never takes every slot of the round.
    const fresh: typeof perLeg[number] = forced ? [forced] : [];
    for (let index = 0; perLeg.some((list) => index < list.length); index++) {
      for (const list of perLeg) if (index < list.length) fresh.push(list[index]!);
    }
    // Retry on one item's log row starts that item only.
    const picked = options.forceItem ? (forced ? [forced] : []) : fresh.slice(0, cap);
    const waiting = options.forceItem ? 0 : fresh.length - picked.length;
    const launched: string[] = [];
    let launchFailures = 0;
    const lease = picked.length ? await this.waitForLease(signal) : undefined;
    try {
      if (picked.length && signal.aborted) return this.stopPrepared(definition, receipt, signal, options.advance);
      if (picked.length && (!lease || !this.handle.launchItem)) {
        const why = !this.handle.launchItem ? 'This cockpit cannot launch tasks.' : 'Another launch held the automation lease after the script finished. Retry it from the log.';
        return this.skipPrepared(definition, receipt, why, { result: 'lease-held' });
      }
      const result: AutomationLogRecord['result'] = occurrence.trigger === 'schedule' ? 'launched' : occurrence.trigger;
      for (const { projectId, item, outcome, eventId, relaunch } of picked) {
        const prior = store.receiptFor(definition.id, eventId);
        const reserved = relaunch
          ? store.reserveRelaunch(relaunch, definition.revision)
          : prior?.status === 'launch-error'
            ? store.reserveRetry(prior.receiptId)
            : store.reserveReceipt({ automationId: definition.id, revision: definition.revision, eventId, occurrenceAt: occurrence.at });
        if (!reserved) continue;
        const label = item.title ?? item.key;
        let started: { runId: string };
        try {
          if (!lease!.isValid()) throw new Error('automation schedule lease was lost');
          started = await this.handle.launchItem!(definition, { ...occurrence, prepared: itemContext(outcome.context, item.data) }, reserved.receiptId, projectId);
        } catch (error) {
          launchFailures++;
          const attempts = (reserved.attempts ?? 0) + 1;
          const message = error instanceof Error ? error.message : String(error);
          const gaveUp = attempts >= ITEM_LAUNCH_ATTEMPTS ? ` Stopped after ${attempts} tries; Retry it from the log.` : '';
          store.appendReceipt({ ...reserved, status: 'launch-error', attempts, seenAt: at, error: message.slice(0, 2_000), updatedAt: new Date(this.now()).toISOString() });
          store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'failed', reason: `${projectId}: ${label}: ${message}${gaveUp}`.slice(0, 2_000), receiptId: reserved.receiptId, projectId, itemKey: item.key.slice(0, 200) });
          continue;
        }
        // The task exists from here on: nothing below may turn this receipt back into a launch error.
        store.appendReceipt({ ...reserved, status: 'launched', runId: started.runId, attempts: undefined, error: undefined, seenAt: at, updatedAt: new Date(this.now()).toISOString() });
        launched.push(started.runId);
        const row = {
          automationId: definition.id, revision: definition.revision, result, reason: `${projectId}: ${label}`.slice(0, 2_000),
          receiptId: reserved.receiptId, runId: started.runId, projectId, itemKey: item.key.slice(0, 200),
        };
        try {
          store.appendLog({ ...row, ...(isLogUrl(item.url) ? { githubUrl: item.url } : {}), ...(item.pr ? { githubNumber: item.pr } : {}), githubTitle: label.slice(0, 500) });
        } catch {
          try { store.appendLog(row); } catch { /* the receipt already records the task */ }
        }
      }
    } finally {
      lease?.release();
    }
    const projects = legs.length;
    const gaveUpNote = gaveUp.length ? giveUpReason(gaveUp) : '';
    const quiet = launched.length === 0 && launchFailures === 0;
    if (quiet && !options.forceItem) {
      const reason = found === 0
        ? `Nothing to do in ${projects === 1 ? 'the project' : `${projects} projects`}.`
        : [seen || !gaveUp.length ? haveTaskReason(seen || found, found) : '', gaveUpNote].filter(Boolean).join(' ');
      if (failedLegs < projects && !store.logs({ automationId: definition.id, limit: 1 }).some((row) => row.result === 'baseline' && row.receiptId === receipt.receiptId)) {
        store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'nothing-to-do', reason, receiptId: receipt.receiptId });
      }
    } else if (waiting > 0) {
      store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'script-ok', reason: `${launched.length} started, ${waiting} left for the next round.${gaveUpNote ? ` ${gaveUpNote}` : ''}`, receiptId: receipt.receiptId });
    } else if (gaveUpNote) {
      store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'skipped', reason: gaveUpNote.slice(0, 2_000), receiptId: receipt.receiptId });
    }
    const allFailed = failedLegs === projects;
    store.appendReceipt({
      ...receipt,
      status: allFailed ? 'launch-error' : 'skipped',
      ...(allFailed ? { error: 'The script failed in every project.' } : {}),
      updatedAt: new Date(this.now()).toISOString(),
    });
    if (allFailed) {
      this.recordFailure(definition, occurrence, now, false);
    } else {
      store.setState(definition.id, (current) => ({
        ...current,
        revision: definition.revision,
        ...(launched.length ? { lastWorkAt: occurrence.at } : {}),
        ...(occurrence.trigger !== 'manual' ? { lastRunAt: occurrence.at } : {}),
        lastSuccessAt: new Date(this.now()).toISOString(),
        consecutiveFailures: 0,
      }));
      this.handle.onChange?.(definition.id, definition.revision);
    }
    if (options.advance) this.retireOnce(definition);
    if (launched.length) {
      const result = occurrence.trigger === 'schedule' ? 'launched' as const : occurrence.trigger;
      return { result, runId: launched[0]!, occurrenceAt: occurrence.at };
    }
    if (allFailed) return { result: 'failed', occurrenceAt: occurrence.at, reason: 'The script failed in every project.' };
    const quietReason = [seen ? haveTaskReason(seen, found) : '', gaveUpNote].filter(Boolean).join(' ');
    return { result: 'nothing-to-do', occurrenceAt: occurrence.at, ...(quietReason ? { reason: quietReason } : {}) };
  }

  /** Only a task that ended for good frees its item: a failed run with a pending auto-resume comes back
   *  under the same id (usage limit, transient error), and one still waiting on the user's answer is
   *  not over either. An unknown or unreadable status keeps it taken. */
  private async endedUnsuccessfully(projectId: string, runId: string): Promise<boolean> {
    if (!this.handle.itemRunStatus) return false;
    try {
      const run = await this.handle.itemRunStatus(projectId, runId);
      return run?.status === 'cancelled' || (run?.status === 'failed' && !run.autoResumeAt && !run.awaitingAnswer);
    } catch {
      return false;
    }
  }

  private currentPrepareDefinition(definition: ScheduleAutomationDefinition): ScheduleAutomationDefinition | undefined {
    const current = this.handle.store.get(definition.id);
    return current && isScheduleAutomation(current) && samePrepareRun(definition, current) ? current : undefined;
  }

  private stopPrepared(definition: ScheduleAutomationDefinition, receipt: AutomationReceipt, signal: AbortSignal, scheduled: boolean): ScheduleFireOutcome {
    if (signal.reason === PREPARE_SHUTDOWN) {
      const current = this.currentPrepareDefinition(definition);
      if (current) {
        const skipped = this.skipPrepared(current, receipt, 'The cockpit stopped during preparation. Retry this round from the log.', { result: 'skipped' });
        if (scheduled) this.retireOnce(current);
        return skipped;
      }
    }
    const current = this.handle.store.get(definition.id);
    const at = Date.parse(receipt.occurrenceAt ?? '');
    const stillPaused = scheduled && definition.schedule.type === 'once' && current && !current.enabled && isScheduleAutomation(current)
      && current.schedule.type === 'once' && nextScheduleOccurrence(current, at - 1, this.zone(current)) === at;
    const skipped = this.skipPrepared(stillPaused ? current : definition, receipt, 'The prepare script was stopped before the agent could start.');
    if (stillPaused) this.retireOnce(current, true);
    return skipped;
  }

  private skipPrepared(definition: ScheduleAutomationDefinition, receipt: AutomationReceipt, reason: string,
    retry?: { result: 'lease-held' | 'skipped'; script?: PrepareOutcome['logSummary'] }): ScheduleFireOutcome {
    const { store } = this.handle;
    store.appendReceipt({ ...receipt, status: retry ? 'launch-error' : 'skipped', ...(retry ? { error: reason } : {}), updatedAt: new Date(this.now()).toISOString() });
    store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'skipped', reason, receiptId: receipt.receiptId, ...(retry?.script ? { script: retry.script } : {}) });
    this.handle.onChange?.(definition.id, definition.revision);
    return { result: retry?.result ?? 'skipped', occurrenceAt: receipt.occurrenceAt, reason };
  }

  private async waitForLease(signal: AbortSignal): Promise<ReturnType<AutomationStore['acquireLease']>> {
    const deadline = Date.now() + PREPARED_LEASE_WAIT_MS;
    while (!signal.aborted) {
      const lease = this.handle.store.acquireLease();
      if (lease || Date.now() >= deadline) return lease;
      try { await delay(250, undefined, { signal }); }
      catch { return undefined; }
    }
    return undefined;
  }

  /** A pinned script file changed since it was approved: pause and say so; nothing runs. */
  private pauseForChange(definition: ScheduleAutomationDefinition, receipt: AutomationReceipt, change: Omit<AutomationScriptChange, 'at'>): ScheduleFireOutcome {
    const { store } = this.handle;
    const reason = change.currentSha256
      ? `Paused: ${change.path} changed since this automation was enabled. Review the new script and enable it again.`
      : `Paused: ${change.path} is gone since this automation was enabled. Fix the command and enable it again.`;
    const at = new Date(this.now()).toISOString();
    store.appendReceipt({ ...receipt, status: 'skipped', error: reason, updatedAt: at });
    store.setState(definition.id, (current) => ({ ...current, revision: definition.revision, scriptChange: { ...change, at } }));
    let revision = definition.revision;
    try {
      const current = store.get(definition.id);
      if (current?.enabled) {
        const { id, revision: currentRevision, createdAt: _c, updatedAt: _u, ...editable } = current;
        revision = store.update(id, currentRevision, { ...editable, enabled: false }).revision;
      }
    } catch { /* a concurrent edit wins; the log row still says why nothing ran */ }
    store.appendLog({ automationId: definition.id, revision, result: 'failed', reason, receiptId: receipt.receiptId });
    this.handle.onChange?.(definition.id, revision);
    return { result: 'failed', reason };
  }

  private async launchReserved(
    definition: ScheduleAutomationDefinition,
    occurrence: ScheduleOccurrence,
    receipt: AutomationReceipt,
    now: number,
    options: { advance: boolean },
    lease: { isValid(): boolean },
    prepared?: PrepareOutcome,
  ): Promise<ScheduleFireOutcome> {
    const { store } = this.handle;
    const script = prepared ? { script: { ...prepared.logSummary, agentStarted: true } } : {};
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
    // A stored script a step runs changed since it was approved: pause, like a changed prepare script.
    const stepChange = changedStepPin(definition);
    if (stepChange) {
      if (options.advance) this.advance(definition, Date.parse(occurrence.at), now);
      return this.pauseForChange(definition, receipt, stepChange);
    }
    try {
      if (!lease.isValid()) throw new Error('automation schedule lease was lost');
      const launched = await this.handle.launch(definition, occurrence, receipt.receiptId);
      // The task side effect is now real. Even if the lease heartbeat was lost
      // while awaiting it, persist the run id so a successor cannot retry it.
      store.appendReceipt({ ...receipt, status: 'launched', runId: launched.runId, updatedAt: new Date(this.now()).toISOString() });
      if (!lease.isValid()) return { result, runId: launched.runId, occurrenceAt: occurrence.at };
      const zone = this.zone(definition);
      const reason = reasonFor(occurrence, zone);
      store.appendLog({
        automationId: definition.id, revision: definition.revision, result,
        reason: prepared ? `${reason} ${scriptReason(prepared)}` : reason,
        receiptId: receipt.receiptId, runId: launched.runId, durationMs: Date.now() - started, ...script,
      });
      store.setState(definition.id, (current) => ({
        ...current,
        revision: definition.revision,
        // "Since the last run" moves only when work was handed to an agent that started.
        ...(prepared?.verdict === 'work' ? { lastWorkAt: occurrence.at } : {}),
        ...(options.advance && !prepared ? { nextRunAt: nextIso(definition, Math.max(Date.parse(occurrence.at), now), zone) } : {}),
        ...(options.advance ? { lastRunAt: occurrence.at, heldOccurrenceAt: undefined, previewHeldOccurrenceAt: undefined } : {}),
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
      store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'failed', reason: message, receiptId: receipt.receiptId, durationMs: Date.now() - started,
        ...(prepared ? { script: { ...prepared.logSummary, agentStarted: false } } : {}) });
      this.recordFailure(definition, occurrence, now, options.advance && !prepared);
      if (options.advance && prepared) this.retireOnce(definition);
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
      store.appendLog({ automationId: id, revision: paused.revision, result: 'failed', reason: definition.prepare
        ? `Paused after ${SCHEDULE_AUTO_PAUSE_AFTER} consecutive failures; fix the script or the task and enable it again.`
        : `Paused after ${SCHEDULE_AUTO_PAUSE_AFTER} consecutive launch failures; fix the task and enable it again.` });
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
  private retireOnce(definition: ScheduleAutomationDefinition, logIfPaused = false): void {
    if (definition.schedule.type !== 'once' || (!definition.enabled && !logIfPaused)) return;
    const { store } = this.handle;
    const { id, revision, createdAt: _c, updatedAt: _u, ...editable } = definition;
    let row: Parameters<AutomationStore['appendLog']>[0];
    try {
      const paused = definition.enabled ? store.update(id, revision, { ...editable, enabled: false }) : definition;
      if (definition.enabled) this.handle.onChange?.(id, paused.revision);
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
    const inFlight = await this.inFlight(definition);
    return inFlight ? this.busy(definition, inFlight) : undefined;
  }

  /** A by-hand run never starts beside one still in flight; the caller tells the user. */
  private busy(definition: ScheduleAutomationDefinition, inFlight: AutomationInFlightRun): ScheduleFireOutcome {
    if (inFlight.status === 'previewing') return { result: 'already-running', reason: 'A script preview is running. Wait for it to finish.' };
    const when = inFlight.occurrenceAt ? ` the ${clock(inFlight.occurrenceAt, this.zone(definition))} run` : ' an earlier run';
    const what = inFlight.status === 'preparing' ? `${when}'s script` : when;
    return { result: 'already-running', ...(inFlight.runId ? { runId: inFlight.runId } : {}), reason: `Already running:${what} is still ${inFlight.status === 'queued' ? 'queued' : 'running'}. Wait for it to finish.` };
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
      store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'skipped', reason, ...(inFlight.runId ? { overlapRunId: inFlight.runId } : {}) });
      this.handle.onChange?.(definition.id, definition.revision);
    }
    return { result: 'held', occurrenceAt: occurrence.at, reason };
  }

  private advance(definition: ScheduleAutomationDefinition, fromMs: number, now: number): void {
    this.handle.store.setState(definition.id, (current) => ({
      ...current,
      revision: definition.revision,
      nextRunAt: nextIso(definition, Math.max(fromMs, now), this.zone(definition)),
      heldOccurrenceAt: undefined,
      previewHeldOccurrenceAt: undefined,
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
  if (inFlight.status === 'preparing') return `Skipped the ${clock(occurrenceAt, timeZone)} run: ${previous}'s script was still running.`;
  return `Skipped the ${clock(occurrenceAt, timeZone)} run: ${previous} was still ${inFlight.status === 'queued' ? 'queued' : 'running'}.`;
}

/** The log reason for a prepare round: what the script said, in its own words when it gave any. */
export function scriptReason(outcome: PrepareOutcome): string {
  const said = outcome.summary ? `: ${outcome.summary}` : '';
  switch (outcome.verdict) {
    case 'nothing': return `Nothing to do${said || '.'}`;
    case 'work': return `The script found work${said || '.'}`;
    case 'failed': return outcome.process.timedOut ? outcome.summary ?? 'The script timed out.' : `The script failed with exit code ${outcome.process.exitCode}${said || '.'}`;
  }
}

function reasonFor(occurrence: ScheduleOccurrence, timeZone: string): string {
  const when = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(occurrence.at));
  switch (occurrence.trigger) {
    case 'schedule': return `Scheduled run at ${when}.`;
    case 'catch-up': return `Caught up the ${when} occurrence missed while cezar was not running.`;
    case 'manual': return `Started by hand at ${when}.`;
  }
}

/** "1 item already has a task." / "All 3 items already have a task." / "2 of 3 items already have a task." */
function haveTaskReason(seen: number, found: number): string {
  if (seen === 1) return found === 1 ? '1 item already has a task.' : `1 of ${found} items already has a task.`;
  return seen === found ? `All ${seen} items already have a task.` : `${seen} of ${found} items already have a task.`;
}

function giveUpReason(labels: readonly string[]): string {
  const shown = labels.slice(0, 3).join(', ') + (labels.length > 3 ? `, and ${labels.length - 3} more` : '');
  const subject = labels.length === 1 ? '1 item was' : `${labels.length} items were`;
  return `${subject} skipped after ${ITEM_RELAUNCH_LIMIT} failed or cancelled tasks in a row: ${shown}.`;
}
