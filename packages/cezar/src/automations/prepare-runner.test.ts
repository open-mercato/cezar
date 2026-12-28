import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrepareAgentWhen } from '@open-mercato/cezar-contract';
import { AutomationStore } from './store.ts';
import { ONCE_RETIRED_REASON, ScheduleRunner, type PrepareExecutor, type PrepareRound } from './schedule-runner.ts';
import { judgePrepare } from './prepare.ts';
import { PrepareLifecycle } from './prepare-lifecycle.ts';
import type { ScheduleAutomationDefinition } from './types.ts';

// Prepare scripts in the schedule runner (spec 2026-12-15-automation-prepare-scripts).
const dirs: string[] = [];
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))));

const T0 = Date.parse('2026-09-14T03:59:30Z');
const FIRST_RUN = Date.parse('2026-09-14T04:00:00Z');
const DAY = 86_400_000;

const ran = (stdout: string, exitCode = 0, agentWhen: PrepareAgentWhen = 'output', stderr = '', output: 'text' | 'json' = 'text'): PrepareRound => ({
  kind: 'ran',
  outcome: judgePrepare({ agentWhen, output }, { exitCode, timedOut: false, durationMs: 1_200, stdout, stdoutOverflow: false, stderr }),
});

async function setup(options: { agentWhen?: PrepareAgentWhen; prompt?: string; round?: PrepareExecutor; lifecycle?: PrepareLifecycle; schedule?: ScheduleAutomationDefinition['schedule']; timeZone?: string } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cezar-prepare-runner-'));
  dirs.push(dir);
  let now = T0;
  const clock = { now: () => now, set: (ms: number) => { now = ms; } };
  const store = AutomationStore.open(dir, { now: () => new Date(now) });
  const definition = store.create({
    name: 'Review new PRs', enabled: true, kind: 'schedule', schedule: options.schedule ?? { type: 'daily', hour: 4, minute: 0 },
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    task: { prompt: options.prompt ?? 'Review these: {{script.output}}' },
    prepare: { run: 'scripts/new-prs.sh', agentWhen: options.agentWhen ?? 'output' },
  }, 'prs') as ScheduleAutomationDefinition;
  const launch = vi.fn(async () => ({ runId: `run-${launch.mock.calls.length}` }));
  const prepare = vi.fn<PrepareExecutor>(options.round ?? (async () => ran('[{"number": 7}]')));
  const runner = new ScheduleRunner({ projectId: 'p', store, timeZone: 'UTC', launch, prepare, now: clock.now, prepareLifecycle: options.lifecycle });
  runner.dueAt(definition);
  clock.set(FIRST_RUN + 1_000);
  return { store, definition, launch, prepare, runner, clock };
}

async function settle(outcome: Awaited<ReturnType<ScheduleRunner['fire']>>) {
  expect(outcome.result).toBe('preparing');
  return outcome.result === 'preparing' ? outcome.done : outcome;
}

describe('ScheduleRunner with a prepare script', () => {
  it('leaves a recurring occurrence due while a preview holds the lock', async () => {
    const { store, definition, runner, prepare, clock } = await setup({ round: async () => ran('') });
    const at = new Date(FIRST_RUN).toISOString();
    const lease = AutomationStore.open(store.dataDir).acquirePrepareLease(definition.id, { occurrenceAt: at, trigger: 'manual', preview: true })!;
    try {
      await expect(runner.fire(definition)).resolves.toMatchObject({ result: 'lease-held', occurrenceAt: at });
      expect(store.state(definition.id)?.nextRunAt).toBe(at);
      expect(store.logs()).toEqual([]);
      expect(store.latestReceipts().size).toBe(0);
      expect(prepare).not.toHaveBeenCalled();
      // Even if another timer's backoff pushes us past the grace window, retain this instant.
      clock.set(FIRST_RUN + 11 * 60_000);
      await expect(runner.fire(definition)).resolves.toMatchObject({ result: 'lease-held', occurrenceAt: at });
    } finally { lease.release(); }
    await expect(settle(await runner.fire(definition))).resolves.toMatchObject({ result: 'nothing-to-do', occurrenceAt: at });
    expect(store.state(definition.id)?.nextRunAt).toBe(new Date(FIRST_RUN + DAY).toISOString());
  });

  it('catches up only the latest recurring round after restarting beyond a preview hold', async () => {
    const { store, definition, runner, prepare, launch, clock } = await setup();
    const at = new Date(FIRST_RUN).toISOString();
    const lease = store.acquirePrepareLease(definition.id, { occurrenceAt: at, trigger: 'manual', preview: true })!;
    try {
      await expect(runner.fire(definition)).resolves.toMatchObject({ result: 'lease-held', occurrenceAt: at });
    } finally { lease.release(); }

    clock.set(FIRST_RUN + 3 * DAY + 1_000);
    const reopened = AutomationStore.open(store.dataDir);
    const restarted = new ScheduleRunner({ projectId: 'p', store: reopened, timeZone: 'UTC', now: clock.now, prepare, launch });
    const newPreview = reopened.acquirePrepareLease(definition.id, {
      occurrenceAt: new Date(clock.now()).toISOString(), trigger: 'manual', preview: true,
    })!;
    try {
      await expect(restarted.fire(definition)).resolves.toMatchObject({ result: 'lease-held' });
      expect(restarted.dueAt(definition)).toBe(FIRST_RUN);
      expect(reopened.logs()).toEqual([]);
    } finally { newPreview.release(); }

    await expect(settle(await restarted.fire(definition))).resolves.toMatchObject({
      result: 'catch-up', occurrenceAt: new Date(FIRST_RUN + 3 * DAY).toISOString(),
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(launch).toHaveBeenCalledTimes(1);
    expect([...reopened.latestReceipts().values()]).toHaveLength(1);
    expect(reopened.logs()).toMatchObject([
      { result: 'catch-up' },
      { result: 'skipped', reason: 'Missed 3 older occurrences while cezar was not running; only the latest one caught up.' },
    ]);
    expect(restarted.dueAt(definition)).toBe(FIRST_RUN + 4 * DAY);
    expect(reopened.state(definition.id)?.previewHeldOccurrenceAt).toBeUndefined();
  });

  it('counts an expired one-time preview hold as missed and retires it on restart', async () => {
    const { store, definition, runner, prepare, launch, clock } = await setup({
      schedule: { type: 'once', date: '2026-09-14', hour: 4, minute: 0 },
    });
    const at = new Date(FIRST_RUN).toISOString();
    const lease = store.acquirePrepareLease(definition.id, { occurrenceAt: at, trigger: 'manual', preview: true })!;
    try {
      await expect(runner.fire(definition)).resolves.toMatchObject({ result: 'lease-held', occurrenceAt: at });
    } finally { lease.release(); }

    clock.set(FIRST_RUN + 2 * DAY);
    const reopened = AutomationStore.open(store.dataDir);
    const restarted = new ScheduleRunner({ projectId: 'p', store: reopened, timeZone: 'UTC', now: clock.now, prepare, launch });
    const outcome = await restarted.fire(definition);
    if (outcome.result === 'preparing') await outcome.done;
    expect(outcome).toMatchObject({ result: 'skipped', occurrenceAt: at });
    expect(prepare).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(reopened.latestReceipts().size).toBe(0);
    expect(reopened.logs().map(row => row.reason)).toEqual([
      ONCE_RETIRED_REASON, 'Missed 1 occurrence while cezar was not running; nothing was launched for them.',
    ]);
    expect(reopened.get(definition.id)?.enabled).toBe(false);
    expect(reopened.state(definition.id)?.previewHeldOccurrenceAt).toBeUndefined();
  });

  it.each(['pause', 'shutdown'] as const)('retires a stopped pinned one-time schedule on %s and preserves only a shutdown retry', async (stop) => {
    const lifecycle = new PrepareLifecycle();
    const { store, definition, runner, launch } = await setup({
      lifecycle,
      schedule: { type: 'once', date: '2026-09-14', hour: 13, minute: 0 },
      timeZone: 'Asia/Tokyo',
      round: async (_definition, _occurrence, _state, signal) =>
        new Promise(resolve => signal!.addEventListener('abort', () => resolve(ran('partial output')), { once: true })),
    });
    expect(runner.dueAt(definition)).toBe(FIRST_RUN);
    const running = await runner.fire(definition);
    if (stop === 'pause') {
      store.update(definition.id, definition.revision, { ...definition, enabled: false });
      lifecycle.abort(store.dataDir, definition.id);
    } else await lifecycle.shutdown();
    await expect(settle(running)).resolves.toMatchObject({ result: 'skipped' });
    const current = store.get(definition.id) as ScheduleAutomationDefinition;
    expect(current.enabled).toBe(false);
    expect(store.logs()).toContainEqual(expect.objectContaining({ reason: ONCE_RETIRED_REASON, revision: current.revision }));
    expect(launch).not.toHaveBeenCalled();
    const receipt = [...store.latestReceipts().values()][0]!;
    expect(receipt.status).toBe(stop === 'shutdown' ? 'launch-error' : 'skipped');
    if (stop === 'shutdown') {
      const restarted = new ScheduleRunner({ projectId: 'p', store, timeZone: 'UTC', prepare: async () => ran(''), launch });
      await expect(settle(await restarted.retry(current, receipt))).resolves.toMatchObject({ result: 'nothing-to-do' });
      expect(store.get(definition.id)?.enabled).toBe(false);
    }
  });

  it('keeps an already advanced scheduled occurrence retryable through shutdown', async () => {
    const lifecycle = new PrepareLifecycle();
    const { store, definition, runner, launch } = await setup({
      lifecycle,
      round: async (_definition, _occurrence, _state, signal) =>
        new Promise(resolve => signal!.addEventListener('abort', () => resolve(ran('partial output')), { once: true })),
    });
    const running = await runner.fire(definition);
    expect(store.state(definition.id)?.nextRunAt).toBe(new Date(FIRST_RUN + DAY).toISOString());
    await lifecycle.shutdown();
    await expect(settle(running)).resolves.toMatchObject({ result: 'skipped', reason: expect.stringContaining('Retry this round') });
    expect(launch).not.toHaveBeenCalled();
    const reopened = AutomationStore.open(store.dataDir);
    const receipt = [...reopened.latestReceipts().values()][0]!;
    expect(receipt).toMatchObject({ status: 'launch-error', occurrenceAt: new Date(FIRST_RUN).toISOString() });
    const later = new ScheduleRunner({ projectId: 'p', store: reopened, timeZone: 'UTC', prepare: async () => ran(''), launch });
    await expect(settle(await later.retry(definition, receipt))).resolves.toMatchObject({ result: 'nothing-to-do' });
    expect(reopened.state(definition.id)?.nextRunAt).toBe(new Date(FIRST_RUN + DAY).toISOString());
  });
  it('keeps a lease contention retryable without counting it as a third failure', async () => {
    let contended = false;
    const now = vi.spyOn(Date, 'now');
    try {
      const { store, definition, launch, runner } = await setup({ round: async () => {
        contended = true;
        now.mockReturnValueOnce(1).mockReturnValueOnce(60_002);
        return ran('synthetic work');
      } });
      store.setState(definition.id, state => ({ ...state, consecutiveFailures: 2 }));
      const acquire = store.acquireLease.bind(store);
      vi.spyOn(store, 'acquireLease').mockImplementation(() => contended ? undefined : acquire());
      await expect(settle(await runner.fire(definition))).resolves.toMatchObject({ result: 'lease-held' });
      expect(launch).not.toHaveBeenCalled();
      expect(store.get(definition.id)?.enabled).toBe(true);
      expect(store.state(definition.id)?.consecutiveFailures).toBe(2);
      expect([...store.latestReceipts().values()][0]).toMatchObject({ status: 'launch-error' });
      expect(store.logs()[0]).toMatchObject({ result: 'skipped', reason: expect.stringContaining('Retry it from the log') });
    } finally { now.mockRestore(); }
  });
  it('starts no agent when the script prints nothing, and logs "nothing to do"', async () => {
    const { store, definition, launch, runner } = await setup({ round: async () => ran('', 0, 'output', 'checked 12 PRs\n0 new PRs since Mon 09:00\n') });
    const done = await settle(await runner.fire(definition));
    expect(done).toMatchObject({ result: 'nothing-to-do', reason: 'Nothing to do: 0 new PRs since Mon 09:00' });
    expect(launch).not.toHaveBeenCalled();
    const row = store.logs({ automationId: 'prs' })[0];
    expect(row).toMatchObject({ result: 'nothing-to-do', script: { verdict: 'nothing', exitCode: 0, agentStarted: false } });
    expect(row?.runId).toBeUndefined();
    expect([...store.latestReceipts().values()][0]).toMatchObject({ status: 'skipped' });
    expect(store.state('prs')).toMatchObject({ nextRunAt: new Date(FIRST_RUN + DAY).toISOString(), consecutiveFailures: 0 });
    expect(store.state('prs')?.lastWorkAt).toBeUndefined();
  });

  it('starts the agent with the script output on a pinned cron and moves lastWorkAt', async () => {
    const { store, definition, launch, runner } = await setup({
      schedule: { type: 'cron', expr: '0 13 14,15 9 *' },
      timeZone: 'Asia/Tokyo',
    });
    expect(runner.dueAt(definition)).toBe(FIRST_RUN);
    const done = await settle(await runner.fire(definition));
    expect(done).toMatchObject({ result: 'launched', runId: 'run-1' });
    expect(launch).toHaveBeenCalledWith(definition, expect.objectContaining({ prepared: expect.objectContaining({ verdict: 'work', output: '[{"number": 7}]' }) }), expect.any(String));
    expect(store.logs({ automationId: 'prs' })[0]).toMatchObject({
      result: 'launched', runId: 'run-1',
      reason: expect.stringMatching(/13:00.*The script found work/),
      script: { verdict: 'work', agentStarted: true },
    });
    expect(store.state('prs')?.lastWorkAt).toBe(new Date(FIRST_RUN).toISOString());
    expect(runner.dueAt(definition)).toBe(FIRST_RUN + DAY);
  });

  it('fails without an agent when the script exits non-zero and the agent waits for output', async () => {
    const { store, definition, launch, runner } = await setup({ round: async () => ran('', 4, 'output', 'gh: HTTP 401: Bad credentials\n') });
    const done = await settle(await runner.fire(definition));
    expect(done).toMatchObject({ result: 'failed', reason: 'The script failed with exit code 4: gh: HTTP 401: Bad credentials' });
    expect(launch).not.toHaveBeenCalled();
    expect(store.logs({ automationId: 'prs' })[0]).toMatchObject({ result: 'failed', script: { verdict: 'failed', exitCode: 4 } });
    // Retryable from the log, and counted towards the three-strike pause.
    expect([...store.latestReceipts().values()][0]).toMatchObject({ status: 'launch-error' });
    expect(store.state('prs')?.consecutiveFailures).toBe(1);
  });

  it('escalates a failure to the agent with "only if it fails", and starts nothing on success', async () => {
    const failing = await setup({ agentWhen: 'failure', prompt: 'The backup failed (exit {{script.exitCode}}).', round: async () => ran('', 3, 'failure', 'access denied\n') });
    expect(await settle(await failing.runner.fire(failing.definition))).toMatchObject({ result: 'launched' });
    expect(failing.launch).toHaveBeenCalledWith(failing.definition, expect.objectContaining({ prepared: expect.objectContaining({ verdict: 'failed', exitCode: 3 }) }), expect.any(String));

    const passing = await setup({ agentWhen: 'failure', prompt: 'The backup failed.', round: async () => ran('uploaded', 0, 'failure') });
    expect(await settle(await passing.runner.fire(passing.definition))).toMatchObject({ result: 'script-ok' });
    expect(passing.launch).not.toHaveBeenCalled();
  });

  it('starts the agent on work and on failure with "always", never on nothing to do', async () => {
    for (const [round, launched] of [[ran('{"merged": 9}', 0, 'always', '', 'json'), true], [ran('', 2, 'always'), true], [ran('{}', 0, 'always', '', 'json'), false]] as const) {
      const { definition, launch, runner } = await setup({ agentWhen: 'always', round: async () => round });
      await settle(await runner.fire(definition));
      expect(launch.mock.calls.length > 0).toBe(launched);
    }
  });

  it('shares the in-flight script across stores and refuses Run now and Retry', async () => {
    let release!: (round: PrepareRound) => void;
    const { store, definition, launch, runner, clock } = await setup({ round: () => new Promise((resolve) => { release = resolve; }) });
    const first = await runner.fire(definition);
    expect(first.result).toBe('preparing');
    const peerStore = AutomationStore.open(store.dataDir);
    const peer = new ScheduleRunner({ projectId: 'p', store: peerStore, timeZone: 'UTC', now: clock.now });
    expect(peerStore.preparingRun('prs')).toMatchObject({ status: 'preparing', occurrenceAt: new Date(FIRST_RUN).toISOString() });
    const reserved = [...store.latestReceipts().values()][0]!;
    await expect(peer.runNow(definition)).resolves.toMatchObject({ result: 'already-running', reason: expect.stringContaining("run's script is still running") });
    await expect(peer.retry(definition, reserved)).resolves.toMatchObject({ result: 'already-running' });
    clock.set(FIRST_RUN + DAY + 1_000);
    await expect(runner.fire(definition)).resolves.toMatchObject({ result: 'skipped', reason: expect.stringContaining("'s script was still running") });
    expect(store.logs({ automationId: 'prs' })[0]).toMatchObject({ result: 'skipped' });
    release(ran('[{"number": 1}]'));
    if (first.result === 'preparing') await first.done;
    expect(launch).toHaveBeenCalledTimes(1);
    expect(peerStore.preparingRun('prs')).toBeUndefined();
    expect(store.state('prs')?.nextRunAt).toBe(new Date(FIRST_RUN + 2 * DAY).toISOString());
  });

  it('pauses the automation and runs nothing when a pinned script file changed', async () => {
    const { store, definition, launch, runner } = await setup({ round: async () => ({ kind: 'changed', change: { path: 'scripts/new-prs.sh', approvedSha256: 'a'.repeat(64), currentSha256: 'b'.repeat(64) } }) });
    const done = await settle(await runner.fire(definition));
    expect(done).toMatchObject({ result: 'failed', reason: expect.stringContaining('scripts/new-prs.sh changed since this automation was enabled') });
    expect(launch).not.toHaveBeenCalled();
    expect(store.get('prs')?.enabled).toBe(false);
    expect(store.get('prs')?.prepare?.run).toBe('scripts/new-prs.sh');
    expect(store.state('prs')?.scriptChange).toMatchObject({ path: 'scripts/new-prs.sh', currentSha256: 'b'.repeat(64) });
  });

  it('a Run now of a prepare automation returns at once and leaves the schedule alone', async () => {
    const { store, definition, launch, runner } = await setup();
    const before = store.state('prs')?.nextRunAt;
    const outcome = await runner.runNow(definition);
    expect(outcome.result).toBe('preparing');
    if (outcome.result === 'preparing') await expect(outcome.done).resolves.toMatchObject({ result: 'manual' });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(store.state('prs')?.nextRunAt).toBe(before);
  });
});
