import { mkdtemp, rm } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutomationStore } from './store.ts';
import { ONCE_RETIRED_REASON, SCHEDULE_AUTO_PAUSE_AFTER, ScheduleRunner } from './schedule-runner.ts';
import type { AutomationInFlightRun } from './paused-work.ts';
import type { ScheduleAutomationDefinition } from './types.ts';

const dirs: string[] = [];
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))));

const DAY = 86_400_000;
const HOUR = 3_600_000;
// A daily at 04:00 UTC. The clock starts on Monday 2026-09-14 at 03:59:30 UTC.
const T0 = Date.parse('2026-09-14T03:59:30Z');
const FIRST_RUN = Date.parse('2026-09-14T04:00:00Z');

async function setup(schedule: ScheduleAutomationDefinition['schedule'] = { type: 'daily', hour: 4, minute: 0 }, extra: { timeZone?: string } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cezar-schedule-runner-'));
  dirs.push(dir);
  let now = T0;
  const clock = { now: () => now, set: (ms: number) => { now = ms; } };
  const store = AutomationStore.open(dir, { now: () => new Date(now) });
  const definition = store.create({ name: 'Nightly', enabled: true, kind: 'schedule', schedule, ...extra, task: { prompt: 'Bump deps' } }, 'nightly') as ScheduleAutomationDefinition;
  const launch = vi.fn(async () => ({ runId: `run-${launch.mock.calls.length}` }));
  const changes: string[] = [];
  const runner = new ScheduleRunner({ projectId: 'p', store, timeZone: 'UTC', launch, now: clock.now, onChange: (id) => changes.push(id) });
  return { dir, store, definition, launch, runner, clock, changes };
}

describe('ScheduleRunner', () => {
  it('computes and persists the next occurrence on first sight', async () => {
    const { store, definition, runner } = await setup();
    expect(runner.dueAt(definition)).toBe(FIRST_RUN);
    expect(store.state('nightly')?.nextRunAt).toBe(new Date(FIRST_RUN).toISOString());
    // A second call reads the persisted instant rather than recomputing.
    expect(runner.dueAt(definition)).toBe(FIRST_RUN);
  });

  it('fires on time: receipt, launch, log, next occurrence advanced', async () => {
    const { store, definition, runner, launch, clock } = await setup();
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 2_000);
    const outcome = await runner.fire(definition);
    expect(outcome).toMatchObject({ result: 'launched', runId: 'run-1', occurrenceAt: new Date(FIRST_RUN).toISOString() });
    expect(launch).toHaveBeenCalledWith(definition, { at: new Date(FIRST_RUN).toISOString(), trigger: 'schedule' }, expect.any(String));
    expect(store.latestReceipts().get(`nightly:schedule:${new Date(FIRST_RUN).toISOString()}`)).toMatchObject({ status: 'launched', runId: 'run-1', occurrenceAt: new Date(FIRST_RUN).toISOString() });
    expect(store.logs({ automationId: 'nightly' })[0]).toMatchObject({ result: 'launched', runId: 'run-1', reason: expect.stringContaining('Scheduled run at') });
    expect(store.state('nightly')).toMatchObject({
      nextRunAt: new Date(FIRST_RUN + DAY).toISOString(),
      lastRunAt: new Date(FIRST_RUN).toISOString(),
      consecutiveFailures: 0,
    });
  });

  it('keeps a successful run id when the guard is compromised during awaited launch', async () => {
    const { dir, store, definition, clock } = await setup();
    const launch = vi.fn(async () => {
      rmSync(join(dir, 'automation-poll.lock.guard'), { recursive: true, force: true });
      await new Promise(resolve => setTimeout(resolve, 1_300));
      return { runId: 'run-after-guard-loss' };
    });
    const runner = new ScheduleRunner({ projectId: 'p', store, timeZone: 'UTC', launch, now: clock.now });
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    const outcome = await runner.fire(definition);
    expect(outcome).toMatchObject({ result: 'launched', runId: 'run-after-guard-loss' });
    expect(store.latestReceipts().get(`nightly:schedule:${new Date(FIRST_RUN).toISOString()}`)).toMatchObject({ status: 'launched', runId: 'run-after-guard-loss' });
  }, 6_000);

  it('catches up ONE missed occurrence after a gap and never bursts — daily', async () => {
    const { store, definition, runner, launch, clock } = await setup();
    runner.dueAt(definition);
    // Asleep for three days: the due instant is FIRST_RUN, now is 3 days + 1 h later.
    clock.set(FIRST_RUN + 3 * DAY + HOUR);
    const outcome = await runner.fire(definition);
    expect(outcome).toMatchObject({ result: 'catch-up', runId: 'run-1', occurrenceAt: new Date(FIRST_RUN + 3 * DAY).toISOString() });
    expect(launch).toHaveBeenCalledTimes(1);
    const logs = store.logs({ automationId: 'nightly' });
    expect(logs.map((row) => row.result)).toEqual(['catch-up', 'skipped']);
    expect(logs[1]?.reason).toContain('Missed 3 older occurrence');
    // Advanced from NOW, not from the missed occurrence — the timer will not re-fire at once.
    expect(store.state('nightly')?.nextRunAt).toBe(new Date(FIRST_RUN + 4 * DAY).toISOString());
    // And firing again right away is a no-op wait, not a launch.
    expect(runner.dueAt(definition)).toBeGreaterThan(clock.now());
  });

  it('catches up ONE missed occurrence after a gap and never bursts — hourly', async () => {
    const { store, definition, runner, launch, clock } = await setup({ type: 'hours', every: 1 });
    const due = runner.dueAt(definition)!;
    clock.set(due + 3 * DAY + 30 * 60_000);
    await runner.fire(definition);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(store.logs({ automationId: 'nightly' }).map((row) => row.result)).toEqual(['catch-up', 'skipped']);
    expect(Date.parse(store.state('nightly')!.nextRunAt!)).toBeGreaterThan(clock.now());
  });

  it('skips an occurrence older than a day and launches nothing', async () => {
    // Only a weekly can be more than a day late without a newer occurrence to catch up: every
    // other shape recurs within 24 h, so its latest miss is always young enough.
    const { store, definition, runner, launch, clock } = await setup({ type: 'weekly', day: 1, hour: 4, minute: 0 });
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 3 * DAY);
    const outcome = await runner.fire(definition);
    expect(outcome.result).toBe('skipped');
    expect(launch).not.toHaveBeenCalled();
    expect(store.logs({ automationId: 'nightly' })[0]).toMatchObject({ result: 'skipped', reason: expect.stringContaining('Missed 1 occurrence ') });
    expect(store.state('nightly')?.nextRunAt).toBe(new Date(FIRST_RUN + 7 * DAY).toISOString());
  });

  it('meets an existing receipt with duplicate, advances, and counts no failure', async () => {
    const { store, definition, runner, launch, clock } = await setup();
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    store.reserveReceipt({ automationId: 'nightly', revision: 1, eventId: `schedule:${new Date(FIRST_RUN).toISOString()}` });
    const outcome = await runner.fire(definition);
    expect(outcome.result).toBe('duplicate');
    expect(launch).not.toHaveBeenCalled();
    expect(store.state('nightly')).toMatchObject({ nextRunAt: new Date(FIRST_RUN + DAY).toISOString() });
    expect(store.state('nightly')?.consecutiveFailures).toBeUndefined();
  });

  it('yields to a held lease without a failure or a log row', async () => {
    const { store, definition, runner, launch, clock } = await setup();
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    const lease = store.acquireLease()!;
    try {
      const outcome = await runner.fire(definition);
      expect(outcome.result).toBe('lease-held');
      expect(launch).not.toHaveBeenCalled();
      expect(store.logs({ automationId: 'nightly' })).toEqual([]);
      expect(store.state('nightly')?.nextRunAt).toBe(new Date(FIRST_RUN).toISOString());
    } finally {
      lease.release();
    }
    expect((await runner.fire(definition)).result).toBe('launched');
    expect(launch).toHaveBeenCalledOnce();
  });

  it('records a failed launch, advances, and auto-pauses after three in a row', async () => {
    const { store, definition, runner, launch, clock, changes } = await setup();
    launch.mockRejectedValue(new Error('unknown workflow: nope'));
    let current = definition;
    for (let attempt = 1; attempt <= SCHEDULE_AUTO_PAUSE_AFTER; attempt += 1) {
      const due = runner.dueAt(current)!;
      clock.set(due + 1_000);
      const outcome = await runner.fire(current);
      expect(outcome.result).toBe('failed');
      current = store.get('nightly') as ScheduleAutomationDefinition;
    }
    expect(store.get('nightly')?.enabled).toBe(false);
    const logs = store.logs({ automationId: 'nightly' });
    expect(logs[0]).toMatchObject({ result: 'failed', reason: expect.stringContaining('Paused after 3 consecutive launch failures') });
    expect(logs.filter((row) => row.reason === 'unknown workflow: nope')).toHaveLength(3);
    expect(store.latestReceipts().size).toBe(3);
    expect([...store.latestReceipts().values()].every((receipt) => receipt.status === 'launch-error')).toBe(true);
    expect(changes.length).toBeGreaterThanOrEqual(3);
  });

  it('runs now by hand while paused, without touching the timer', async () => {
    const { store, definition, runner, launch, clock } = await setup();
    const paused = store.update('nightly', 1, { name: 'Nightly', enabled: false, kind: 'schedule', schedule: definition.schedule, task: definition.task }) as ScheduleAutomationDefinition;
    runner.dueAt(paused);
    const before = store.state('nightly')?.nextRunAt;
    clock.set(T0 + 5 * 60_000);
    const outcome = await runner.runNow(paused);
    expect(outcome).toMatchObject({ result: 'manual', runId: 'run-1' });
    expect(launch).toHaveBeenCalledWith(paused, { at: new Date(clock.now()).toISOString(), trigger: 'manual' }, expect.any(String));
    expect(store.logs({ automationId: 'nightly' })[0]).toMatchObject({ result: 'manual', runId: 'run-1', reason: expect.stringContaining('Started by hand') });
    expect(store.state('nightly')?.nextRunAt).toBe(before);
    expect(store.get('nightly')?.enabled).toBe(false);
  });

  describe('overlap guard: runs never pile up', () => {
    // Hourly from 04:00 UTC; the 04:00 run is still running when 05:00 and 06:00 come due.
    async function overlapping() {
      const ctx = await setup({ type: 'hours', every: 1 });
      let inFlight: AutomationInFlightRun | undefined;
      const runner = new ScheduleRunner({ projectId: 'p', store: ctx.store, timeZone: 'UTC', launch: ctx.launch, now: ctx.clock.now, inFlightRun: async () => inFlight });
      return { ...ctx, runner, setInFlight: (next: AutomationInFlightRun | undefined) => { inFlight = next; } };
    }
    const RUNNING: AutomationInFlightRun = { runId: 'run-1', status: 'running', occurrenceAt: new Date(FIRST_RUN).toISOString(), trigger: 'schedule' };

    it('skips a round due while the previous run is still running and logs a warning', async () => {
      const { store, definition, runner, launch, clock, setInFlight } = await overlapping();
      runner.dueAt(definition);
      clock.set(FIRST_RUN + 1_000);
      expect(await runner.fire(definition)).toMatchObject({ result: 'launched', runId: 'run-1' });
      setInFlight(RUNNING);
      clock.set(FIRST_RUN + HOUR + 1_000);
      const outcome = await runner.fire(definition);
      expect(outcome).toMatchObject({ result: 'skipped', reason: 'Skipped the 05:00 run: the 04:00 run was still running.' });
      expect(launch).toHaveBeenCalledTimes(1);
      expect(store.logs({ automationId: 'nightly' })[0]).toMatchObject({ result: 'skipped', overlapRunId: 'run-1', reason: 'Skipped the 05:00 run: the 04:00 run was still running.' });
      // Skipped, not queued: the timer moves on to the next round, and no receipt is reserved for 05:00.
      expect(store.state('nightly')?.nextRunAt).toBe(new Date(FIRST_RUN + 2 * HOUR).toISOString());
      expect(store.latestReceipts().has(`nightly:schedule:${new Date(FIRST_RUN + HOUR).toISOString()}`)).toBe(false);
    });

    it('starts the next round normally once the previous run finishes', async () => {
      const { store, definition, runner, launch, clock, setInFlight } = await overlapping();
      runner.dueAt(definition);
      clock.set(FIRST_RUN + 1_000);
      await runner.fire(definition);
      setInFlight(RUNNING);
      clock.set(FIRST_RUN + HOUR + 1_000);
      await runner.fire(definition);
      setInFlight(undefined);
      clock.set(FIRST_RUN + 2 * HOUR + 1_000);
      expect(await runner.fire(definition)).toMatchObject({ result: 'launched', runId: 'run-2', occurrenceAt: new Date(FIRST_RUN + 2 * HOUR).toISOString() });
      expect(launch).toHaveBeenCalledTimes(2);
      expect(store.logs({ automationId: 'nightly' })[0]).toMatchObject({ result: 'launched', runId: 'run-2' });
      expect(store.state('nightly')?.nextRunAt).toBe(new Date(FIRST_RUN + 3 * HOUR).toISOString());
    });

    it('also skips a catch-up behind a queued run', async () => {
      const { store, definition, runner, launch, clock, setInFlight } = await overlapping();
      runner.dueAt(definition);
      setInFlight({ ...RUNNING, status: 'queued' });
      clock.set(FIRST_RUN + 30 * 60_000);
      expect(await runner.fire(definition)).toMatchObject({ result: 'skipped' });
      expect(launch).not.toHaveBeenCalled();
      expect(store.logs({ automationId: 'nightly' })[0]).toMatchObject({ reason: 'Skipped the 04:00 run: the 04:00 run was still queued.' });
    });

    it('reports the missed rounds truthfully when the catch-up itself is skipped behind a run', async () => {
      const { store, definition, runner, launch, clock, setInFlight } = await overlapping();
      runner.dueAt(definition);
      setInFlight(RUNNING);
      // 04:00, 05:00 and 06:00 missed; the 06:00 catch-up is due behind the still-running 04:00 run.
      clock.set(FIRST_RUN + 2 * HOUR + 30 * 60_000);
      expect(await runner.fire(definition)).toMatchObject({ result: 'skipped' });
      expect(launch).not.toHaveBeenCalled();
      const [overlap, missed] = store.logs({ automationId: 'nightly' });
      expect(overlap).toMatchObject({ overlapRunId: 'run-1', reason: 'Skipped the 06:00 run: the 04:00 run was still running.' });
      expect(missed!.reason).toBe('Missed 2 occurrences while cezar was not running; nothing was launched for them.');
      expect(store.logs({ automationId: 'nightly' }).some((row) => row.reason?.includes('only the latest one caught up'))).toBe(false);
    });

    it('re-checks under the lease: a run started after the fast path still refuses Run now and Retry', async () => {
      const { store, definition, launch, clock } = await setup({ type: 'hours', every: 1 });
      // The fast path sees nothing; by the time the lease is held, a timer fire has launched a run.
      let calls = 0;
      const inFlightRun = async () => (calls++ % 2 === 0 ? undefined : RUNNING);
      const runner = new ScheduleRunner({ projectId: 'p', store, timeZone: 'UTC', launch, now: clock.now, inFlightRun });
      expect(await runner.runNow(definition)).toMatchObject({ result: 'already-running', runId: 'run-1' });
      const receipt = { receiptId: 'r', receiptKey: 'k', automationId: 'nightly', revision: 1, eventId: 'e', status: 'launch-error', createdAt: '', updatedAt: '' } as never;
      expect(await runner.retry(definition, receipt)).toMatchObject({ result: 'already-running', runId: 'run-1' });
      expect(launch).not.toHaveBeenCalled();
      expect(store.latestReceipts().size).toBe(0);
    });

    it('refuses a by-hand run (and a retry) while a run is in flight, without logging', async () => {
      const { store, definition, runner, launch, setInFlight } = await overlapping();
      setInFlight({ ...RUNNING, trigger: 'manual' });
      const before = store.logs({ automationId: 'nightly' }).length;
      expect(await runner.runNow(definition)).toEqual({ result: 'already-running', runId: 'run-1', reason: 'Already running: the 04:00 run is still running. Wait for it to finish.' });
      expect(await runner.retry(definition, { receiptId: 'r', receiptKey: 'k', automationId: 'nightly', revision: 1, eventId: 'e', status: 'launch-error', createdAt: '', updatedAt: '' } as never)).toMatchObject({ result: 'already-running' });
      expect(launch).not.toHaveBeenCalled();
      expect(store.logs({ automationId: 'nightly' })).toHaveLength(before);
      setInFlight(undefined);
      expect(await runner.runNow(definition)).toMatchObject({ result: 'manual', runId: 'run-1' });
    });
  });

  it('retries a launch-error receipt under the same receipt id', async () => {
    const { store, definition, runner, launch, clock } = await setup();
    launch.mockRejectedValueOnce(new Error('boom'));
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    await runner.fire(definition);
    const failed = [...store.latestReceipts().values()][0]!;
    expect(failed.status).toBe('launch-error');
    const outcome = await runner.retry(definition, failed);
    expect(outcome).toMatchObject({ result: 'manual', runId: 'run-2' });
    const retried = store.latestReceipts().get(failed.receiptKey)!;
    expect(retried).toMatchObject({ receiptId: failed.receiptId, status: 'launched', runId: 'run-2' });
    expect(launch).toHaveBeenLastCalledWith(definition, { at: failed.occurrenceAt, trigger: 'manual' }, failed.receiptId);
  });

  it('reports detection-only when the cockpit cannot launch', async () => {
    const { store, definition, clock } = await setup();
    const runner = new ScheduleRunner({ projectId: 'p', store, timeZone: 'UTC', now: clock.now });
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    expect((await runner.fire(definition)).result).toBe('detection-only');
    expect(store.state('nightly')?.nextRunAt).toBe(new Date(FIRST_RUN + DAY).toISOString());
  });
});

describe('ScheduleRunner — once (#771)', () => {
  // Same clock as above; the one-time occurrence is the FIRST_RUN instant, 2026-09-14 04:00 UTC.
  const ONCE = { type: 'once', date: '2026-09-14', hour: 4, minute: 0 } as const;

  it('fires on time, arms nothing after, and pauses itself', async () => {
    const { store, definition, runner, launch, clock } = await setup(ONCE);
    expect(runner.dueAt(definition)).toBe(FIRST_RUN);
    clock.set(FIRST_RUN + 2_000);
    expect(await runner.fire(definition)).toMatchObject({ result: 'launched', runId: 'run-1' });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(store.state('nightly')?.nextRunAt).toBeUndefined();
    expect(store.get('nightly')).toMatchObject({ enabled: false, revision: definition.revision + 1 });
    // The log says why it paused, right after the launch.
    expect(store.logs({ automationId: 'nightly' }).map((row) => [row.result, row.reason])).toEqual([
      ['skipped', ONCE_RETIRED_REASON],
      ['launched', expect.stringContaining('Scheduled run at')],
    ]);
    // Paused and spent: nothing is due any more, even if the timer asked.
    expect(runner.dueAt(store.get('nightly') as ScheduleAutomationDefinition)).toBeNull();
  });

  it('catches up once within a day of a missed instant, then pauses', async () => {
    const { store, definition, runner, launch, clock } = await setup(ONCE);
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 5 * HOUR);
    expect(await runner.fire(definition)).toMatchObject({ result: 'catch-up' });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(store.get('nightly')?.enabled).toBe(false);
  });

  it('skips an instant missed by more than a day — no paid run on boot — and pauses', async () => {
    const { store, definition, runner, launch, clock } = await setup(ONCE);
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 3 * DAY);
    expect((await runner.fire(definition)).result).toBe('skipped');
    expect(launch).not.toHaveBeenCalled();
    expect(store.logs({ automationId: 'nightly' }).map((row) => row.reason)).toEqual([
      ONCE_RETIRED_REASON,
      expect.stringContaining('Missed 1 occurrence '),
    ]);
    expect(store.get('nightly')?.enabled).toBe(false);
  });

  it('pauses after a failed launch instead of waiting for three strikes; the receipt stays retryable', async () => {
    const { store, definition, runner, launch, clock } = await setup(ONCE);
    launch.mockRejectedValueOnce(new Error('boom'));
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    expect((await runner.fire(definition)).result).toBe('failed');
    expect(store.get('nightly')?.enabled).toBe(false);
    expect([...store.latestReceipts().values()][0]).toMatchObject({ status: 'launch-error' });
  });

  it('pauses when an existing receipt already consumed the occurrence (duplicate)', async () => {
    const { store, definition, runner, launch, clock } = await setup(ONCE);
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    store.reserveReceipt({ automationId: 'nightly', revision: 1, eventId: `schedule:${new Date(FIRST_RUN).toISOString()}` });
    expect((await runner.fire(definition)).result).toBe('duplicate');
    expect(launch).not.toHaveBeenCalled();
    expect(store.get('nightly')?.enabled).toBe(false);
    expect(store.logs({ automationId: 'nightly' }).map((row) => row.result)).toEqual(['skipped', 'duplicate']);
  });

  it('pauses when the cockpit cannot launch (detection-only); the receipt stays retryable', async () => {
    const { store, definition, clock } = await setup(ONCE);
    const runner = new ScheduleRunner({ projectId: 'p', store, timeZone: 'UTC', now: clock.now });
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    expect((await runner.fire(definition)).result).toBe('detection-only');
    expect(store.get('nightly')?.enabled).toBe(false);
    expect([...store.latestReceipts().values()][0]).toMatchObject({ status: 'launch-error' });
  });

  it('logs an error, not silence, when the pause itself is blocked by a held mutation lease', async () => {
    const { store, definition, runner, launch, clock } = await setup(ONCE);
    let mutation: ReturnType<AutomationStore['acquireMutationLease']>;
    launch.mockImplementationOnce(async () => {
      mutation = store.acquireMutationLease();
      return { runId: 'run-1' };
    });
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    try {
      expect(await runner.fire(definition)).toMatchObject({ result: 'launched', runId: 'run-1' });
    } finally {
      mutation?.release();
    }
    expect(mutation).toBeDefined();
    // The launch stands; the automation could not be paused, and the log says so.
    expect(store.latestReceipts().get(`nightly:schedule:${new Date(FIRST_RUN).toISOString()}`)).toMatchObject({ status: 'launched', runId: 'run-1' });
    expect(store.get('nightly')?.enabled).toBe(true);
    expect(store.logs({ automationId: 'nightly' })[0]).toMatchObject({
      result: 'error',
      reason: expect.stringContaining('automation mutation conflict'),
    });
  });

  it('stays silent when the user changed it first — their write wins', async () => {
    const { store, definition, runner, launch, clock } = await setup(ONCE);
    launch.mockImplementationOnce(async () => {
      store.update('nightly', 1, { name: 'Renamed', enabled: true, kind: 'schedule', schedule: { ...ONCE, date: '2026-09-20' }, task: definition.task });
      return { runId: 'run-1' };
    });
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    expect((await runner.fire(definition)).result).toBe('launched');
    expect(store.get('nightly')).toMatchObject({ enabled: true, name: 'Renamed' });
    expect(store.logs({ automationId: 'nightly' }).map((row) => row.result)).toEqual(['launched']);
  });

  it('Run now launches it by hand without pausing or consuming it', async () => {
    const { store, definition, runner, launch } = await setup(ONCE);
    expect((await runner.runNow(definition)).result).toBe('manual');
    expect(launch).toHaveBeenCalledTimes(1);
    expect(store.get('nightly')?.enabled).toBe(true);
    expect(runner.dueAt(definition)).toBe(FIRST_RUN);
  });
});

describe('ScheduleRunner — a one-time run due behind an in-flight run', () => {
  it('holds the occurrence instead of using it up, then launches it once the run finishes', async () => {
    const { store, definition, launch, clock } = await setup({ type: 'once', date: '2026-09-14', hour: 4, minute: 0 });
    let inFlight: AutomationInFlightRun | undefined = { runId: 'by-hand', status: 'running', occurrenceAt: new Date(T0 - HOUR).toISOString(), trigger: 'manual' };
    const runner = new ScheduleRunner({ projectId: 'p', store, timeZone: 'UTC', launch, now: clock.now, inFlightRun: async () => inFlight });
    runner.dueAt(definition);
    clock.set(FIRST_RUN + 1_000);
    expect(await runner.fire(definition)).toMatchObject({ result: 'held', reason: 'Holding the 04:00 one-time run: the 02:59 run started by hand is still running. It starts when that run finishes.' });
    // Not retired, still due, logged once however many ticks it waits.
    expect(store.get('nightly')?.enabled).toBe(true);
    expect(store.state('nightly')).toMatchObject({ nextRunAt: new Date(FIRST_RUN).toISOString(), heldOccurrenceAt: new Date(FIRST_RUN).toISOString() });
    clock.set(FIRST_RUN + 2 * DAY);
    expect(await runner.fire(definition)).toMatchObject({ result: 'held' });
    expect(store.logs({ automationId: 'nightly' }).filter((row) => row.overlapRunId === 'by-hand')).toHaveLength(1);
    expect(launch).not.toHaveBeenCalled();
    // The run ends; the next tick launches the held occurrence even though it is days late, then retires.
    inFlight = undefined;
    clock.set(FIRST_RUN + 2 * DAY + 60_000);
    expect(await runner.fire(definition)).toMatchObject({ result: 'launched', occurrenceAt: new Date(FIRST_RUN).toISOString() });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(store.state('nightly')?.heldOccurrenceAt).toBeUndefined();
    expect(store.get('nightly')?.enabled).toBe(false);
  });
});

describe('ScheduleRunner — cron schedules (spec 2026-12-15-cron-schedules)', () => {
  const MONTHLY = { type: 'cron', expr: '0 4 14 * *' } as const;

  it('a monthly cron asleep for weeks skips its one missed occurrence and arms next month', async () => {
    const { store, definition, runner, launch, clock } = await setup(MONTHLY);
    expect(runner.dueAt(definition)).toBe(FIRST_RUN);
    clock.set(FIRST_RUN + 20 * DAY);
    expect((await runner.fire(definition)).result).toBe('skipped');
    expect(launch).not.toHaveBeenCalled();
    expect(store.logs({ automationId: 'nightly' }).map((row) => row.reason)).toContainEqual(expect.stringContaining('Missed 1 occurrence '));
    expect(store.state('nightly')?.nextRunAt).toBe('2026-10-14T04:00:00.000Z');
  });

  it('a monthly cron asleep for three months counts every missed occurrence, with no "omitted" row', async () => {
    const { store, definition, runner, launch, clock } = await setup(MONTHLY);
    runner.dueAt(definition);
    // 14 Sep, 14 Oct, 14 Nov, 14 Dec missed; woken on 20 Dec.
    clock.set(Date.parse('2026-12-20T12:00:00Z'));
    expect((await runner.fire(definition)).result).toBe('skipped');
    expect(launch).not.toHaveBeenCalled();
    expect(store.logs({ automationId: 'nightly' }).map((row) => [row.result, row.reason])).toEqual([
      ['skipped', 'Missed 4 occurrences while cezar was not running; nothing was launched for them.'],
    ]);
    expect(store.state('nightly')?.nextRunAt).toBe('2027-01-14T04:00:00.000Z');
  });

  it.each([
    [4_000, 'Missed 3999 older occurrences while cezar was not running; only the latest one caught up.'],
    [4_001, 'Missed 4000 older occurrences while cezar was not running; only the latest one caught up.'],
    [4_002, 'Missed at least 4000 older occurrences while cezar was not running; only the latest one caught up. Older missed occurrences omitted.'],
  ])('reports whether the missed-occurrence count was truncated at %i runs', async (count, reason) => {
    const { store, definition, runner, clock } = await setup({ type: 'cron', expr: '*/5 * * * *' });
    const first = runner.dueAt(definition)!;
    clock.set(first + (count - 1) * 5 * 60_000 + 2 * 60_000);
    expect((await runner.fire(definition)).result).toBe('catch-up');
    const skipped = store.logs({ automationId: 'nightly' }).filter((row) => row.result === 'skipped');
    expect(skipped.map((row) => row.reason)).toEqual([reason]);
  });

  it('a monthly cron missed by an hour still catches up once', async () => {
    const { definition, runner, launch, clock } = await setup(MONTHLY);
    runner.dueAt(definition);
    clock.set(FIRST_RUN + HOUR);
    expect(await runner.fire(definition)).toMatchObject({ result: 'catch-up', occurrenceAt: new Date(FIRST_RUN).toISOString() });
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('runs on the automation\'s pinned zone, not the server\'s', async () => {
    const { store, definition, runner, clock } = await setup({ type: 'daily', hour: 4, minute: 0 }, { timeZone: 'Asia/Tokyo' });
    // 04:00 in Tokyo is 19:00 UTC the day before.
    expect(runner.dueAt(definition)).toBe(Date.parse('2026-09-14T19:00:00Z'));
    clock.set(Date.parse('2026-09-14T19:00:01Z'));
    await runner.fire(definition);
    expect(store.state('nightly')?.nextRunAt).toBe('2026-09-15T19:00:00.000Z');
  });

  it('keeps the overlap guard (#2860): a cron round due behind a running run is skipped', async () => {
    const { store, definition, launch, clock } = await setup({ type: 'cron', expr: '*/30 * * * *' });
    const inFlight: AutomationInFlightRun = { runId: 'earlier', status: 'running', occurrenceAt: new Date(T0).toISOString(), trigger: 'schedule' };
    const runner = new ScheduleRunner({ projectId: 'p', store, timeZone: 'UTC', launch, now: clock.now, inFlightRun: async () => inFlight });
    const due = runner.dueAt(definition)!;
    clock.set(due + 1_000);
    expect(await runner.fire(definition)).toMatchObject({ result: 'skipped' });
    expect(launch).not.toHaveBeenCalled();
    expect(store.logs({ automationId: 'nightly' }).some((row) => row.overlapRunId === 'earlier')).toBe(true);
  });
});
