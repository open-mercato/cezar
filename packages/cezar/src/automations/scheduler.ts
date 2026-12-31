import { appendDuplicateOnce, runEventPollCycle, launchEventCandidate } from './event-poll-cycle.ts';
import type { AutomationCoordinator } from './coordinator.ts';
import { POLL_RECORD_CEILING } from './github-poller.ts';
import type { GithubCandidate, GithubPoller, GithubPollResult } from './github-poller.ts';
import { ScheduleRunner, type ScheduleLauncher, type ScheduleItemLauncher } from './schedule-runner.ts';
import type { AutomationStore } from './store.ts';
import type { TrackerDriver } from '../server/tracker/types.ts';
import type { TrackerFailure } from '@open-mercato/cezar-contract';
import { TrackerPoller, type TrackerAutomationCandidate } from './tracker-poller.ts';
import { isGithubAutomation, isScheduleAutomation, isTrackerAutomation, type AutomationRuntimeState, type GithubAutomationDefinition, type TrackerAutomationDefinition } from './types.ts';

const CURSOR_OVERLAP_MS = 120_000;
const MAX_CURSOR_OVERLAP_MS = 600_000;

function cursorOverlapMs(definition: GithubAutomationDefinition): number {
  return Math.min(MAX_CURSOR_OVERLAP_MS, Math.max(CURSOR_OVERLAP_MS, definition.intervalSeconds * 1_000));
}

export { LeaseHeldError } from './event-poll-cycle.ts';

export interface AutomationLaunchResult { runId: string }
export type AutomationLauncher = (
  definition: GithubAutomationDefinition,
  candidate: GithubCandidate,
  receiptId: string,
) => Promise<AutomationLaunchResult>;
export type TrackerAutomationLauncher = (
  definition: TrackerAutomationDefinition,
  candidate: TrackerAutomationCandidate,
  receiptId: string,
) => Promise<AutomationLaunchResult>;

/**
 * One project as the schedulers see it. `github` is present only for a project whose remote is
 * on github.com (spec 2026-09-14-automations-redesign): a project without it still gets a
 * handle, so its scheduled automations fire — only the poll kind is skipped. `tracker` mirrors
 * this for a project with no Jira/Linear connection configured (2026-09-19 discussion).
 */
export interface ProjectAutomationHandle {
  validateDeferred?: import('./schedule-runner.ts').ScheduleRunnerHandle['validateDeferred'];
  deferredHoldUntil?: import('./schedule-runner.ts').ScheduleRunnerHandle['deferredHoldUntil'];
  deferredRunIds?: import('./schedule-runner.ts').ScheduleRunnerHandle['deferredRunIds'];
  inFlightRun?: import('./schedule-runner.ts').ScheduleRunnerHandle['inFlightRun'];
  itemRunStatus?: import('./schedule-runner.ts').ScheduleRunnerHandle['itemRunStatus'];
  projectId: string;
  store: AutomationStore;
  /** The zone every schedule is evaluated in — the server's own. */
  timeZone: string;
  /** `onPullRequestClosed` hears every merged or closed PR a poll saw, so managers close its merge cards. */
  github?: {
    owner: string;
    repo: string;
    poller: GithubPoller;
    onPullRequestClosed?: (number: number, state: 'merged' | 'closed') => void;
    onPullRequestObserved?: (candidate: GithubCandidate) => void;
  };
  /** `getDriver` re-resolves the project's tracker connection on every poll (it can be added,
   *  removed or reconnected between ticks) rather than being captured once at handle build time. */
  tracker?: { getDriver: () => Promise<TrackerDriver | TrackerFailure>; poller: TrackerPoller };
  launch?: AutomationLauncher;
  launchSchedule?: ScheduleLauncher;
  /** A fan-out routine's item, launched in the project that printed it. */
  launchScheduleItem?: ScheduleItemLauncher;
  /** Runs a prepare automation's script (`prepare.ts`). */
  prepareSchedule?: import('./schedule-runner.ts').PrepareExecutor;
  prepareLifecycle?: import('./prepare-lifecycle.ts').PrepareLifecycle;
  launchTracker?: TrackerAutomationLauncher;
  onChange?: (automationId: string, revision: number) => void;
  now?: () => number;
}

/** One request chain process-wide. The promise tail also prevents a failed request from
 * poisoning later projects. */
class GithubRequestArbiter {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(operation: () => Promise<T>): Promise<T> {
    const current = this.tail.then(operation, operation);
    this.tail = current.catch(() => undefined);
    return current;
  }
}
const githubRequests = new GithubRequestArbiter();

export class ProjectAutomationScheduler {
  constructor(private readonly handle: ProjectAutomationHandle) {}

  async check(definition: GithubAutomationDefinition, mode: 'preview' | 'execute' = 'execute'): Promise<GithubPollResult> {
    const github = this.handle.github;
    if (!github) throw new Error('No GitHub remote is configured');
    const detectionOnly = mode === 'execute' && !this.handle.launch;
    if (detectionOnly) mode = 'preview';
    /** This call is the scheduler's own turn, not a by-hand preview from the API. */
    const scheduled = mode === 'execute' || detectionOnly;
    const { store } = this.handle;
    /**
     * A poll whose whole budget lands inside the overlap band (120–600s, sized from the poll
     * interval) hands back the cursor it was given, and the next interval derives the identical
     * window from that same cursor: the automation is pinned, logs `no-match` forever, and never
     * fires again (#982). Only the scheduler holds the stored cursor, so only it can tell "this
     * poll made no progress" from "this poll found nothing new" — and `laterCursor` answers that
     * by reference, returning its `current` argument unchanged when the observation is not later.
     */
    let climbedTo: number | undefined;
    let exhausted = false;
    let stillPinned = false;
    let polledState: AutomationRuntimeState = {};
    const overlapMs = cursorOverlapMs(definition);
    return runEventPollCycle({
      store, definition, mode, scheduled, onChange: this.handle.onChange,
      poll: async state => {
        polledState = state;
        const since = state.cursor?.timestamp ?? state.baselineAt;
        const overlapSince = since ? new Date(Date.parse(since) - overlapMs).toISOString() : undefined;
        const drain = (maxRecords?: number) => githubRequests.run(() => github.poller.poll(github.owner, github.repo, definition,
          maxRecords === undefined ? { since: overlapSince } : { since: overlapSince, maxRecords }));
        const pinned = (observed: GithubPollResult): boolean =>
          !observed.incomplete && observed.truncated && laterCursor(state.cursor, observed.cursor) === state.cursor;
        let result = await drain();
        let budget = Math.min(definition.filters.maxRecords, POLL_RECORD_CEILING);
        /**
         * A band still saturated at the ceiling is at the search API's own limit and stays pinned,
         * so the climb is paid ONCE per pinned cursor: `pinnedCursor` records the cursor the ladder
         * failed at, and the cursor moving off it is the recovery path that clears it.
         */
        stillPinned = sameCursor(state.pinnedCursor, state.cursor);
        if (mode === 'execute' && state.cursor && !stillPinned) {
          // Safe to widen: `poll()` evaluates a contiguous prefix and takes its cursor from the last
          // evaluated observation, so a bigger budget only reaches further into the same ordered run.
          while (pinned(result) && budget < POLL_RECORD_CEILING) {
            budget = Math.min(budget * 2, POLL_RECORD_CEILING);
            result = await drain(budget);
            climbedTo = budget;
          }
          exhausted = pinned(result);
        }
        for (const candidate of result.candidates) {
          if (candidate.event.startsWith('pull_request.')) github.onPullRequestObserved?.(candidate);
          if (candidate.event === 'pull_request.merged') github.onPullRequestClosed?.(candidate.number, 'merged');
          else if (candidate.event === 'pull_request.closed') github.onPullRequestClosed?.(candidate.number, 'closed');
        }
        return result;
      },
      eligible: (candidate, state) => !state.cursor || Date.parse(candidate.timestamp) >= Date.parse(state.cursor.timestamp) - overlapMs,
      launch: (candidate: GithubCandidate) => this.launch(definition, candidate),
      persist: (result, current) => {
        const cursor = result.incomplete ? current.cursor : laterCursor(current.cursor, result.cursor);
        return {
          ...current, revision: definition.revision, cursor,
          frozenHighWatermark: result.truncated && !result.incomplete && cursor?.tieBreaker
            ? { timestamp: cursor.timestamp, tieBreaker: cursor.tieBreaker }
            : undefined,
          pinnedCursor: exhausted
            ? cursor
            : sameCursor(current.pinnedCursor, cursor) ? current.pinnedCursor : undefined,
          lastSuccessAt: new Date().toISOString(),
          nextCheckAt: new Date(Date.now() + definition.intervalSeconds * 1000).toISOString(),
          consecutiveFailures: 0,
          backoffUntil: undefined,
        };
      },
      reason: result => pollReason({
        climbedTo,
        exhausted,
        incomplete: Boolean(result.incomplete),
        // The marker only still describes this poll if the cursor did not move after all.
        stillPinned: !result.incomplete && stillPinned && laterCursor(polledState.cursor, result.cursor) === polledState.cursor,
        cursor: polledState.cursor,
        overlapSeconds: Math.round(overlapMs / 1_000),
      }),
    }).then(result => {
      if (detectionOnly && store.get(definition.id)?.revision === definition.revision) {
        store.setState(definition.id, current => ({
          ...current,
          nextCheckAt: new Date(Date.now() + definition.intervalSeconds * 1000).toISOString(),
        }));
      }
      return result;
    });
  }

  private async launch(definition: GithubAutomationDefinition, candidate: GithubCandidate): Promise<void> {
    if (this.hasRecentReviewRequestReceipt(definition, candidate)) {
      appendDuplicateOnce(this.handle.store, { automationId: definition.id, revision: definition.revision, event: candidate.event, reason: 'Already handled: a review was already requested on this pull request.', githubNumber: candidate.number, githubTitle: candidate.title, githubUrl: candidate.url });
      return;
    }
    await launchEventCandidate({ store: this.handle.store, definition,
      receipt: { eventId: candidate.eventId, candidate },
      log: { event: candidate.event, githubNumber: candidate.number, githubTitle: candidate.title, githubUrl: candidate.url },
      launch: receiptId => this.handle.launch!(definition, candidate, receiptId),
    });
  }

  private hasRecentReviewRequestReceipt(definition: GithubAutomationDefinition, candidate: GithubCandidate): boolean {
    if (!isReviewRequestEvent(candidate.event)) return false;
    const candidateAt = Date.parse(candidate.timestamp);
    if (!Number.isFinite(candidateAt)) return false;
    // The poller collapses all visible reviewer rows per PR. If GitHub indexes the next row just
    // after a poll, the following poll sees a new raw event id; keep the per-PR burst contract here.
    const burstWindowMs = Math.max(definition.intervalSeconds * 1_000, CURSOR_OVERLAP_MS);
    for (const receipt of this.handle.store.latestReceipts().values()) {
      const previous = receipt.candidate;
      if (receipt.automationId !== definition.id || !previous || !isReviewRequestEvent(previous.event)) continue;
      if (previous.repo !== candidate.repo || previous.nodeId !== candidate.nodeId) continue;
      const previousAt = Date.parse(previous.timestamp);
      if (Number.isFinite(previousAt) && Math.abs(candidateAt - previousAt) <= burstWindowMs) return true;
    }
    return false;
  }
}

/** Tracker facade for the shared event cycle; provider adapters own history and checkpoints. */
export class ProjectTrackerAutomationScheduler {
  constructor(private readonly handle: ProjectAutomationHandle) {}

  async check(definition: TrackerAutomationDefinition, mode: 'preview' | 'execute' = 'execute') {
    const tracker = this.handle.tracker;
    if (!tracker || !definition.trackerTrigger) {
      throw new Error('Choose an event to finish configuring this automation');
    }
    if (!definition.trackerTrigger.access) {
      // Visible once in the log, never a silent stop; the checkpoint is kept so polling resumes after review.
      const reason = `Tracker access needs review: agents no longer receive tracker tokens. Open this automation, confirm its access and save; polling resumes from where it stopped, or from now when it last polled more than its ${definition.filters?.lookbackDays ?? 7}-day lookback ago.`;
      if (mode === 'execute' && this.handle.store.logs({ automationId: definition.id, limit: 1 })[0]?.reason !== reason) {
        this.handle.store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'error', reason });
        this.handle.onChange?.(definition.id, definition.revision);
      }
      throw new Error(reason);
    }
    const association = definition.trackerTrigger.association;
    const isCurrent = async () => {
      const driver = await tracker.getDriver();
      return !('available' in driver) && JSON.stringify(driver.association) === JSON.stringify(association);
    };
    return runEventPollCycle({
      store: this.handle.store, definition,
      mode: this.handle.launchTracker ? mode : 'preview',
      scheduled: mode === 'execute',
      onChange: this.handle.onChange, isCurrent,
      prepareState: state => {
        if (state.baselineAt) return;
        // Missing runtime state cannot safely replay historical events. Persist the
        // replacement before polling so every checkpoint shares this same baseline.
        const baselineAt = new Date().toISOString();
        this.handle.store.setState(definition.id, current => ({
          ...current, revision: definition.revision, baselineAt,
          checkpoint: undefined, consecutiveFailures: 0, backoffUntil: undefined,
        }));
        this.handle.store.appendLog({
          automationId: definition.id, revision: definition.revision, result: 'baseline',
          reason: `Tracker runtime baseline was missing; continuity gap before ${baselineAt}. Historical backlog was skipped.`,
        });
      },
      poll: async state => {
        const driver = await tracker.getDriver();
        if ('available' in driver) throw new Error(driver.reason);
        if (JSON.stringify(driver.association) !== JSON.stringify(association)) {
          throw new Error('Tracker connection or scope changed; save this automation again');
        }
        const fallbackBaseline = Date.now()
          - (mode === 'preview' ? definition.filters.lookbackDays * 86_400_000 : 0);
        const result = await tracker.poller.poll(driver, definition, {
          baselineAt: state.baselineAt ?? new Date(fallbackBaseline).toISOString(),
          checkpoint: state.checkpoint,
        });
        for (const gap of result.gaps ?? []) {
          this.handle.store.appendLog({
            automationId: definition.id, revision: definition.revision,
            result: 'skipped', trackerKey: gap.key,
            reason: `Tracker history continuity gap: ${gap.reason}`,
          });
        }
        return result;
      },
      launch: (candidate: TrackerAutomationCandidate) => this.launch(definition, candidate),
      persist: (result, current) => ({
        ...current, revision: definition.revision, checkpoint: result.checkpoint,
        lastSuccessAt: new Date().toISOString(),
        nextCheckAt: new Date(Date.now() + definition.intervalSeconds * 1000).toISOString(),
        consecutiveFailures: 0,
        backoffUntil: undefined,
      }),
    });
  }

  private async launch(definition: TrackerAutomationDefinition, candidate: TrackerAutomationCandidate): Promise<void> {
    await launchEventCandidate({ store: this.handle.store, definition,
      receipt: { eventId: candidate.eventId, trackerCandidate: candidate },
      log: { event: candidate.event, trackerKey: candidate.key, trackerTitle: candidate.title, trackerUrl: candidate.url },
      launch: receiptId => this.handle.launchTracker!(definition, candidate, receiptId),
    });
  }
}

function isReviewRequestEvent(event: GithubCandidate['event']): boolean {
  return event === 'pull_request.review_requested' || event === 'pull_request.rereview_requested';
}

/**
 * What the `no-match` row says. A pinned cursor used to be invisible — the only trace anywhere was
 * `frozenHighWatermark` in `automation-state.json` (#982) — so the poll log now names it.
 */
function pollReason(poll: {
  climbedTo?: number;
  exhausted: boolean;
  incomplete?: boolean;
  stillPinned: boolean;
  cursor?: { timestamp: string };
  overlapSeconds: number;
}): string {
  if (poll.incomplete) {
    return 'GitHub search returned incomplete results; cursor was held so omitted items are retried next poll.';
  }
  if (poll.exhausted || poll.stillPinned) {
    return `The ${poll.overlapSeconds}-second overlap band at ${poll.cursor?.timestamp} holds ${POLL_RECORD_CEILING} or more records, `
      + 'so the cursor cannot advance past it. Narrow the automation\'s filter to let it move again; '
      + 'until it does, the widening re-poll is skipped.';
  }
  if (poll.climbedTo !== undefined) {
    return `The overlap band was saturated; a ${poll.climbedTo}-record re-poll moved the cursor past it.`;
  }
  return 'Scheduled check completed.';
}

/** Cursor identity — the marker only holds while the stored cursor is still the one it recorded. */
function sameCursor(
  a: { timestamp: string; tieBreaker?: string } | undefined,
  b: { timestamp: string; tieBreaker?: string } | undefined,
): boolean {
  if (!a || !b) return false;
  return a.timestamp === b.timestamp && (a.tieBreaker ?? '') === (b.tieBreaker ?? '');
}

function laterCursor(
  current: { timestamp: string; tieBreaker?: string } | undefined,
  observed: { timestamp: string; tieBreaker: string } | undefined,
): { timestamp: string; tieBreaker?: string } | undefined {
  if (!observed) return current;
  if (!current) return observed;
  const ot = Date.parse(observed.timestamp);
  const ct = Date.parse(current.timestamp);
  const timeOrder = Number.isFinite(ot) && Number.isFinite(ct)
    ? ot - ct
    : observed.timestamp.localeCompare(current.timestamp);
  const order = timeOrder || observed.tieBreaker.localeCompare(current.tieBreaker ?? '');
  return order > 0 ? observed : current;
}

/** The shortest a failed item is ever pushed out; a poll interval is at least this anyway. */
const MIN_RETRY_MS = 60_000;
/** Larger delays overflow Node's timer and become a 1ms wait. */
const MAX_TIMER_WAIT_MS = 2_147_483_647;

export interface WorkspaceAutomationSchedulerOptions {
  coordinator: AutomationCoordinator;
  handle: (projectId: string, store: AutomationStore) => ProjectAutomationHandle | undefined;
  /** Builds the handle for a project the server never heard being added — e.g. registered by
   *  `cez projects add` from another process (#2041). `reschedule()` awaits it on a miss. */
  resolveHandle?: (projectId: string) => Promise<void>;
  warn?: (message: string) => void;
  now?: () => number;
}

/** One workspace timer, created only while at least one enabled definition exists. */
export class WorkspaceAutomationScheduler {
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = true;
  private scheduleGeneration = 0;
  /** `projectId:automationId` → the instant a just-failed item may be tried again. */
  private readonly retryAfter = new Map<string, number>();
  /** Projects already warned about as unschedulable, so each miss is logged once, not per arm. */
  private readonly unarmed = new Set<string>();
  constructor(private readonly options: WorkspaceAutomationSchedulerOptions) {}

  async start(): Promise<void> {
    this.stopped = false;
    await this.reschedule();
  }

  async reschedule(): Promise<void> {
    if (this.stopped) return;
    const generation = ++this.scheduleGeneration;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.options.coordinator.refresh();
    if (this.stopped || generation !== this.scheduleGeneration) return;
    await this.resolveMissingHandles();
    if (this.stopped || generation !== this.scheduleGeneration) return;
    this.schedule();
  }

  private async resolveMissingHandles(): Promise<void> {
    const { coordinator, handle, resolveHandle } = this.options;
    if (!resolveHandle) return;
    await Promise.all(coordinator.enabledProjectIds().map(async (projectId) => {
      const store = coordinator.store(projectId);
      if (!store || handle(projectId, store)) return;
      try {
        await resolveHandle(projectId);
      } catch (error) {
        this.options.warn?.(`Automations for project ${projectId}: resolving its handle failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }));
  }

  stop(): void {
    this.stopped = true;
    this.scheduleGeneration += 1;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  hasTimer(): boolean { return this.timer !== undefined; }

  /**
   * Arm ONE timer for the earliest due item across every project and both kinds: a poll is due
   * at its `nextCheckAt`, a schedule at its `nextRunAt` (computed and persisted on first sight by
   * `ScheduleRunner.dueAt`). A poll whose project has no GitHub remote is skipped — the handle
   * says so — and a schedule needs no remote at all.
   */
  private schedule(): void {
    if (this.stopped) return;
    const now = this.options.now?.() ?? Date.now();
    const due: Array<{ key: string; at: number; retryAfterMs: number; fire: () => Promise<unknown> }> = [];
    const live = new Set<string>();
    for (const projectId of this.options.coordinator.enabledProjectIds()) {
      const store = this.options.coordinator.store(projectId);
      if (!store) continue;
      const handle = this.options.handle(projectId, store);
      if (!handle) {
        // Never a silent skip (#2041): the cockpit still shows these automations as scheduled.
        if (!this.unarmed.has(projectId)) this.options.warn?.(`Automations for project ${projectId} are enabled but cannot be scheduled: no automation handle for the project.`);
        this.unarmed.add(projectId);
        continue;
      }
      this.unarmed.delete(projectId);
      for (const definition of store.list().filter((item) => item.enabled)) {
        const key = `${projectId}:${definition.id}`;
        live.add(key);
        if (isGithubAutomation(definition)) {
          if (!handle.github) continue;
          const scheduler = new ProjectAutomationScheduler(handle);
          const at = Date.parse(store.state(definition.id)?.nextCheckAt ?? new Date(now).toISOString());
          const retryAfterMs = Math.max(definition.intervalSeconds * 1_000, MIN_RETRY_MS);
          due.push({ key, at: this.notBefore(key, at, now, retryAfterMs), retryAfterMs, fire: () => scheduler.check(definition) });
        } else if (isScheduleAutomation(definition)) {
          const runner = new ScheduleRunner({ ...handle, launch: handle.launchSchedule, ...(handle.launchScheduleItem ? { launchItem: handle.launchScheduleItem } : {}), prepare: handle.prepareSchedule, now: this.options.now });
          const at = runner.dueAt(definition);
          if (at === null) continue;
          due.push({ key, at: this.notBefore(key, at, now, MIN_RETRY_MS), retryAfterMs: MIN_RETRY_MS, fire: async () => {
            const outcome = await runner.fire(definition);
            // Schedules retain their due instant on contention. Use the workspace's
            // existing retry floor so a busy project cannot starve every other due item.
            if (outcome.result === 'lease-held') throw new Error('Scheduled task lease is held');
            // A held one-time occurrence stays due; retry it on the floor, not at its past instant.
            if (outcome.result === 'held') throw new Error(outcome.reason);
            return outcome;
          } });
        } else if (isTrackerAutomation(definition)) {
          if (!handle.tracker) continue;
          const scheduler = new ProjectTrackerAutomationScheduler(handle);
          const at = Date.parse(store.state(definition.id)?.nextCheckAt ?? new Date(now).toISOString());
          const retryAfterMs = Math.max(definition.intervalSeconds * 1000, MIN_RETRY_MS);
          due.push({ key, at: this.notBefore(key, at, now, retryAfterMs), retryAfterMs, fire: () => scheduler.check(definition) });
        }
      }
    }
    for (const key of this.retryAfter.keys()) if (!live.has(key)) this.retryAfter.delete(key);
    if (!due.length) return;
    due.sort((a, b) => a.at - b.at);
    const next = due[0]!;
    const wait = Math.max(0, next.at - now);
    // A check armed under an older generation may finish but never re-arm (#1736): its
    // `definition` is the superseded revision, and a second chain would escape `reschedule()`.
    const generation = this.scheduleGeneration;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (wait > MAX_TIMER_WAIT_MS) {
        // This is only an intermediate wake. Re-read due times and retry floors;
        // invoking fire here could consume an occurrence before its real due date.
        this.schedule();
        return;
      }
      void next.fire().then(
        () => { this.retryAfter.delete(next.key); },
        // Never re-arm a rejected item at its own past `at` (#983): that is a zero-delay spin, and
        // because one timer serves the whole workspace it also starves every other project until
        // something else moves the item forward. The floor is this workspace's own memory of the
        // failure — independent of whatever the project's store did or did not manage to persist.
        () => { this.retryAfter.set(next.key, (this.options.now?.() ?? Date.now()) + next.retryAfterMs); },
      ).finally(() => { if (generation === this.scheduleGeneration) this.schedule(); });
    }, Math.min(MAX_TIMER_WAIT_MS, wait));
  }

  /**
   * An item that just failed waits out its retry floor, however due its persisted state looks —
   * but never longer than its CURRENT retry span, so an edit that shortens the interval applies (#1736).
   */
  private notBefore(key: string, at: number, now: number, retryAfterMs: number): number {
    let floor = this.retryAfter.get(key);
    if (floor !== undefined && floor > now + retryAfterMs) this.retryAfter.set(key, floor = now + retryAfterMs);
    return Math.max(at, floor ?? 0);
  }
}
