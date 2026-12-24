import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareItems, SELF_REVIEW_PREPARE_COMMAND, type PrepareItem } from '@open-mercato/cezar-contract';
import { AutomationStore, itemEventId } from './store.ts';
import { ITEM_RELAUNCH_LIMIT, ScheduleRunner, type ItemRunStatus, type PrepareExecutor, type PrepareLeg, type ScheduleItemLauncher } from './schedule-runner.ts';
import { judgePrepare } from './prepare.ts';
import { reconcileAutomationReceipts, renderScheduleTask } from './task-template.ts';
import { combinedDefinition, combineIssue, combineRoutines, routinePrs, seenEventIds, type CombineProject } from './combine.ts';
import type { AutomationDefinition, ScheduleAutomationDefinition } from './types.ts';
import type { RunRecord, RunStore } from '../runs/store.ts';

// A script that prints items, in several projects (spec 2026-12-16-multi-project-automations § 5, § 6).
const dirs: string[] = [];
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))));

const T0 = Date.parse('2026-09-14T03:59:30Z');
const FIRST_RUN = Date.parse('2026-09-14T04:00:00Z');
const DAY = 86_400_000;

const leg = (projectId: string, items: unknown): PrepareLeg => ({
  projectId,
  outcome: judgePrepare({ agentWhen: 'output', output: 'json' }, { exitCode: 0, timedOut: false, durationMs: 900, stdout: JSON.stringify(items), stdoutOverflow: false, stderr: '' }),
});
const pr = (repo: string, number: number) => ({ key: `https://example.test/${repo}/pull/${number}`, pr: number, url: `https://example.test/${repo}/pull/${number}`, title: `Self-review #${number}` });

async function setup(legs: () => PrepareLeg[] | { legs: PrepareLeg[]; skipped: PrepareItem[] }, maxItemsPerRound = 2, launchImpl?: ScheduleItemLauncher, inFlightRun?: () => { runId: string; status: 'running' },
  itemRunStatus?: (projectId: string, runId: string) => ItemRunStatus | undefined) {
  const dir = await mkdtemp(join(tmpdir(), 'cezar-fan-out-'));
  dirs.push(dir);
  let now = T0;
  const clock = { now: () => now, set: (ms: number) => { now = ms; } };
  const store = AutomationStore.open(dir, { now: () => new Date(now) });
  const definition = store.create({
    name: 'Self-review my PRs', enabled: true, kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
    task: { prompt: 'Review {{item.url}}' },
    prepare: { run: 'scripts/ready-prs.sh', output: 'json', fanOut: 'items', maxItemsPerRound },
    projects: ['web', 'api'],
  }, 'self-review') as ScheduleAutomationDefinition;
  let launched = 0;
  const launchItem = vi.fn<ScheduleItemLauncher>(launchImpl ?? (async () => ({ runId: `run-${++launched}` })));
  const launch = vi.fn(async () => ({ runId: 'never' }));
  const prepare = vi.fn<PrepareExecutor>(async () => { const out = legs(); return Array.isArray(out) ? { kind: 'items', legs: out } : { kind: 'items', ...out }; });
  const runner = new ScheduleRunner({ projectId: 'web', store, timeZone: 'UTC', launch, launchItem, prepare, now: clock.now, ...(inFlightRun ? { inFlightRun } : {}), ...(itemRunStatus ? { itemRunStatus } : {}) });
  runner.dueAt(definition);
  clock.set(FIRST_RUN + 1_000);
  const fire = async () => {
    const outcome = await runner.fire(store.get('self-review') as ScheduleAutomationDefinition);
    return outcome.result === 'preparing' ? outcome.done : outcome;
  };
  const retry = async (eventId: string) => {
    const receipt = store.receiptFor('self-review', eventId)!;
    const outcome = await runner.retry(store.get('self-review') as ScheduleAutomationDefinition, receipt);
    return outcome.result === 'preparing' ? outcome.done : outcome;
  };
  return { store, definition, launch, launchItem, fire, retry, clock };
}

describe('fan-out rounds', () => {
  describe('an item whose task ended badly', () => {
    const statuses = new Map<string, ItemRunStatus>();
    afterEach(() => statuses.clear());
    const item = pr('web', 1);
    const eventId = itemEventId('web', item.key);
    const start = (launchImpl?: ScheduleItemLauncher) => setup(() => [leg('web', [item]), leg('api', [])], 2, launchImpl, undefined, (_project, runId) => statuses.get(runId));
    // The run store reconciliation reads: each listed run carries the receipt id it was started under.
    const runStore = (runs: Array<{ id: string; receiptId: string }>) => {
      const records = runs.map(({ id, receiptId }) => ({ id, automation: { receiptId } })) as unknown as RunRecord[];
      return { listPersistedRuns: () => records, listRuns: () => records } as unknown as RunStore;
    };

    it.each(['failed', 'cancelled'])('starts again next round after its task %s, under a new receipt', async (status) => {
      const { store, launchItem, fire, clock } = await start();
      await fire();
      const first = store.receiptFor('self-review', eventId)!;
      statuses.set('run-1', { status });
      clock.set(FIRST_RUN + DAY + 1_000);
      await expect(fire()).resolves.toMatchObject({ result: 'launched', runId: 'run-2' });
      expect(launchItem).toHaveBeenCalledTimes(2);
      const second = store.receiptFor('self-review', eventId)!;
      expect(second).toMatchObject({ status: 'launched', runId: 'run-2', relaunches: 1 });
      expect(second.receiptId).not.toBe(first.receiptId);
    });

    it.each(['queued', 'running', 'waiting', 'review', 'done'])('stays taken while its task is %s', async (status) => {
      const { store, launchItem, fire, clock } = await start();
      await fire();
      statuses.set('run-1', { status });
      clock.set(FIRST_RUN + DAY + 1_000);
      await expect(fire()).resolves.toMatchObject({ result: 'nothing-to-do', reason: '1 item already has a task.' });
      expect(launchItem).toHaveBeenCalledTimes(1);
      expect(store.logs({ automationId: 'self-review', limit: 1 })[0]).toMatchObject({ result: 'nothing-to-do', reason: '1 item already has a task.' });
    });

    it('stays taken when the task status cannot be read', async () => {
      const { launchItem, fire, clock } = await start();
      await fire();
      clock.set(FIRST_RUN + DAY + 1_000);
      await fire();
      expect(launchItem).toHaveBeenCalledTimes(1);
    });

    it(`stops after ${ITEM_RELAUNCH_LIMIT} failed tasks in a row and says why, once`, async () => {
      const { store, launchItem, fire, clock } = await start();
      for (let round = 0; round <= ITEM_RELAUNCH_LIMIT + 1; round++) {
        clock.set(FIRST_RUN + round * DAY + 1_000);
        await fire();
        for (const call of launchItem.mock.results) statuses.set((await call.value).runId, { status: 'failed' });
      }
      expect(launchItem).toHaveBeenCalledTimes(ITEM_RELAUNCH_LIMIT + 1);
      expect(store.receiptFor('self-review', eventId)).toMatchObject({ relaunches: ITEM_RELAUNCH_LIMIT });
      expect(store.logs({ automationId: 'self-review', limit: 1 })[0]).toMatchObject({
        result: 'nothing-to-do',
        reason: `1 item was skipped after ${ITEM_RELAUNCH_LIMIT} failed or cancelled tasks in a row: ${item.title}.`,
      });
      expect(store.receiptFor('self-review', eventId)!.capNotedAt).toBeDefined();
      // The next round, still printed: no note again, and no relaunch.
      clock.set(FIRST_RUN + (ITEM_RELAUNCH_LIMIT + 2) * DAY + 1_000);
      await expect(fire()).resolves.toMatchObject({ result: 'nothing-to-do', reason: '1 item already has a task.' });
      expect(store.logs({ automationId: 'self-review', limit: 1 })[0]).toMatchObject({ result: 'nothing-to-do', reason: '1 item already has a task.' });
      expect(store.logs({ automationId: 'self-review' }).filter((row) => /skipped after/.test(row.reason ?? ''))).toHaveLength(1);
      expect(launchItem).toHaveBeenCalledTimes(ITEM_RELAUNCH_LIMIT + 1);
    });

    it('stays taken while its failed task waits to resume itself, without using up a relaunch', async () => {
      const { store, launchItem, fire, clock } = await start();
      await fire();
      const first = store.receiptFor('self-review', eventId)!;
      statuses.set('run-1', { status: 'failed', autoResumeAt: '2026-09-15T06:00:00.000Z' });
      for (let round = 1; round <= ITEM_RELAUNCH_LIMIT + 1; round++) {
        clock.set(FIRST_RUN + round * DAY + 1_000);
        await expect(fire()).resolves.toMatchObject({ result: 'nothing-to-do', reason: '1 item already has a task.' });
      }
      expect(launchItem).toHaveBeenCalledTimes(1);
      const receipt = store.receiptFor('self-review', eventId)!;
      expect(receipt).toMatchObject({ receiptId: first.receiptId, status: 'launched', runId: 'run-1' });
      expect(receipt.relaunches).toBeUndefined();
    });

    it('stays taken while its failed task still waits on the user\'s answer', async () => {
      const { store, launchItem, fire, clock } = await start();
      await fire();
      statuses.set('run-1', { status: 'failed', awaitingAnswer: true });
      clock.set(FIRST_RUN + DAY + 1_000);
      await expect(fire()).resolves.toMatchObject({ result: 'nothing-to-do', reason: '1 item already has a task.' });
      expect(launchItem).toHaveBeenCalledTimes(1);
      expect(store.receiptFor('self-review', eventId)).toMatchObject({ status: 'launched', runId: 'run-1' });
    });

    it('stays taken when reading the task status throws', async () => {
      const dir = await setup(() => [leg('web', [item]), leg('api', [])], 2, undefined, undefined, () => { throw new Error('project store unreadable'); });
      await dir.fire();
      dir.clock.set(FIRST_RUN + DAY + 1_000);
      await expect(dir.fire()).resolves.toMatchObject({ result: 'nothing-to-do', reason: '1 item already has a task.' });
      expect(dir.launchItem).toHaveBeenCalledTimes(1);
    });

    it('never ties a reserved relaunch back to the dead run when reconciling', async () => {
      const { store, definition, fire } = await start();
      await fire();
      const first = store.receiptFor('self-review', eventId)!;
      const reserved = store.reserveRelaunch(first, definition.revision)!;
      // No prepare script holds the reservation here, so reconciliation settles it on its own.
      reconcileAutomationReceipts(store, runStore([{ id: 'run-1', receiptId: first.receiptId }]));
      expect(store.receiptFor('self-review', eventId)).toMatchObject({ receiptId: reserved.receiptId, status: 'launch-error', relaunches: 1 });
      expect(store.receiptFor('self-review', eventId)!.runId).toBeUndefined();
    });

    it('keeps a relaunch whose launch failed apart from the dead run, and retries it next round', async () => {
      let calls = 0;
      const { store, launchItem, fire, clock } = await start(async () => {
        calls++;
        if (calls === 2) throw new Error('worktree busy');
        return { runId: `run-${calls}` };
      });
      await fire();
      const first = store.receiptFor('self-review', eventId)!;
      statuses.set('run-1', { status: 'failed' });
      clock.set(FIRST_RUN + DAY + 1_000);
      await fire();
      const failed = store.receiptFor('self-review', eventId)!;
      expect(failed).toMatchObject({ status: 'launch-error', attempts: 1, relaunches: 1 });
      expect(failed.receiptId).not.toBe(first.receiptId);
      expect(reconcileAutomationReceipts(store, runStore([{ id: 'run-1', receiptId: first.receiptId }]))).toBe(0);
      expect(store.receiptFor('self-review', eventId)!.runId).toBeUndefined();
      clock.set(FIRST_RUN + 2 * DAY + 1_000);
      await expect(fire()).resolves.toMatchObject({ result: 'launched', runId: 'run-3' });
      expect(store.receiptFor('self-review', eventId)).toMatchObject({ receiptId: failed.receiptId, status: 'launched', runId: 'run-3', relaunches: 1 });
      expect(launchItem).toHaveBeenCalledTimes(3);
    });

    it('counts the other items out of all printed on the round one hits the cap', async () => {
      const other = pr('web', 2);
      const { store, launchItem, fire, clock } = await setup(() => [leg('web', [item, other]), leg('api', [])], 2, undefined, undefined, (_project, runId) => statuses.get(runId));
      for (let round = 0; round <= ITEM_RELAUNCH_LIMIT + 1; round++) {
        clock.set(FIRST_RUN + round * DAY + 1_000);
        await fire();
        // Only the first item's tasks fail; the other one's stays running (unknown status = taken).
        for (const [index, call] of launchItem.mock.calls.entries()) {
          if ((call[1].prepared?.item as { key?: string } | undefined)?.key === item.key) statuses.set((await launchItem.mock.results[index]!.value).runId, { status: 'failed' });
        }
      }
      expect(store.logs({ automationId: 'self-review', limit: 1 })[0]).toMatchObject({
        result: 'nothing-to-do',
        reason: `1 of 2 items already has a task. 1 item was skipped after ${ITEM_RELAUNCH_LIMIT} failed or cancelled tasks in a row: ${item.title}.`,
      });
    });

    it('notes an item that hit the cap beside the ones that start, and counts the rest', async () => {
      const capped = item;
      let printed = [capped];
      const { store, launchItem, fire, clock } = await setup(() => [leg('web', printed), leg('api', [])], 1, undefined, undefined, (_project, runId) => statuses.get(runId));
      let round = 0;
      const next = async () => { clock.set(FIRST_RUN + round++ * DAY + 1_000); await fire(); };
      for (let tries = 0; tries <= ITEM_RELAUNCH_LIMIT; tries++) {
        await next();
        for (const call of launchItem.mock.results) statuses.set((await call.value).runId, { status: 'failed' });
      }
      const note = `1 item was skipped after ${ITEM_RELAUNCH_LIMIT} failed or cancelled tasks in a row: ${capped.title}.`;
      const latest = () => store.logs({ automationId: 'self-review', limit: 1 })[0];
      // Two new items, one slot: one starts, one waits, and the capped item is named.
      printed = [capped, pr('web', 2), pr('web', 3)];
      await next();
      expect(latest()).toMatchObject({ result: 'script-ok', reason: `1 started, 1 left for the next round. ${note}` });
      // The last one starts; the capped item was already named, so no skipped row repeats it.
      await next();
      expect(latest()).toMatchObject({ result: 'launched', itemKey: pr('web', 3).key });
      await next();
      expect(latest()).toMatchObject({ result: 'nothing-to-do', reason: 'All 3 items already have a task.' });
      expect(store.logs({ automationId: 'self-review' }).filter((row) => row.reason?.includes(note))).toHaveLength(1);
      expect(launchItem).toHaveBeenCalledTimes(ITEM_RELAUNCH_LIMIT + 3);
    });
  });

  it('counts the items that already have a task in the quiet reason', async () => {
    const { store, fire, clock } = await setup(() => [leg('web', [pr('web', 1), pr('web', 2)]), leg('api', [pr('api', 3)])], 5);
    await fire();
    clock.set(FIRST_RUN + DAY + 1_000);
    await fire();
    expect(store.logs({ automationId: 'self-review', limit: 1 })[0]).toMatchObject({ result: 'nothing-to-do', reason: 'All 3 items already have a task.' });
  });

  it('starts one task per new item in its own project, capped per round, and never repeats an item', async () => {
    const { store, launch, launchItem, fire, clock } = await setup(() => [leg('web', [pr('web', 1), pr('web', 2)]), leg('api', [pr('api', 3)])]);
    await expect(fire()).resolves.toMatchObject({ result: 'launched', runId: 'run-1' });
    expect(launch).not.toHaveBeenCalled();
    // Round-robin: one project never takes every slot of the round.
    expect(launchItem.mock.calls.map((call) => call[3])).toEqual(['web', 'api']);
    expect(store.logs({ automationId: 'self-review' })).toEqual(expect.arrayContaining([
      expect.objectContaining({ result: 'launched', projectId: 'web', itemKey: pr('web', 1).key }),
      expect.objectContaining({ result: 'script-ok', reason: '2 started, 1 left for the next round.' }),
    ]));
    // The next round starts what the cap left; the items already started are seen.
    clock.set(FIRST_RUN + DAY + 1_000);
    await fire();
    expect(launchItem.mock.calls.map((call) => call[3])).toEqual(['web', 'api', 'web']);
    clock.set(FIRST_RUN + 2 * DAY + 1_000);
    await expect(fire()).resolves.toMatchObject({ result: 'nothing-to-do' });
    expect(launchItem).toHaveBeenCalledTimes(3);
  });

  it('runs the other projects when one leg fails, and logs the failed one with its project', async () => {
    const { store, launchItem, fire } = await setup(() => [{ projectId: 'web', error: 'gh: not signed in' }, leg('api', [pr('api', 9)])]);
    await fire();
    expect(launchItem.mock.calls.map((call) => call[3])).toEqual(['api']);
    expect(store.logs({ automationId: 'self-review' })).toEqual(expect.arrayContaining([
      expect.objectContaining({ result: 'failed', projectId: 'web' }),
    ]));
  });

  it('logs the items a one-run script printed for no repo of the routine, and starts the rest', async () => {
    const stray = prepareItems([pr('elsewhere', 3)]);
    const { store, launchItem, fire } = await setup(() => ({ legs: [leg('web', []), leg('api', [pr('api', 9)])], skipped: stray }));
    await fire();
    expect(launchItem.mock.calls.map((call) => call[3])).toEqual(['api']);
    expect(store.logs({ automationId: 'self-review' })).toEqual(expect.arrayContaining([
      expect.objectContaining({ result: 'skipped', reason: expect.stringMatching(/^Skipped 1 item .*Self-review #3.*names no repo of this routine/) }),
    ]));
  });

  it('skips items Combine marked as seen', async () => {
    const { store, launchItem, fire, definition } = await setup(() => [leg('web', [pr('web', 1), pr('web', 2)]), leg('api', [])]);
    store.seedReceipts(definition.id, definition.revision, [itemEventId('web', pr('web', 1).key)]);
    await fire();
    expect(launchItem).toHaveBeenCalledTimes(1);
    expect((launchItem.mock.calls[0]![1].prepared?.item as { key?: string } | undefined)?.key).toBe(pr('web', 2).key);
  });

  it('gives up on an item after three failed launches, and Retry starts it again', async () => {
    let fail = true;
    const { store, launchItem, fire, retry, clock } = await setup(() => [leg('web', [pr('web', 1)]), leg('api', [])], 2,
      async () => { if (fail) throw new Error('worktree busy'); return { runId: 'run-ok' }; });
    const eventId = itemEventId('web', pr('web', 1).key);
    for (let round = 0; round < 4; round++) {
      clock.set(FIRST_RUN + round * DAY + 1_000);
      await fire();
    }
    expect(launchItem).toHaveBeenCalledTimes(3);
    expect(store.receiptFor('self-review', eventId)).toMatchObject({ status: 'launch-error', attempts: 3 });
    expect(store.logs({ automationId: 'self-review' }).some((row) => /Stopped after 3 tries/.test(row.reason ?? ''))).toBe(true);
    fail = false;
    await expect(retry(eventId)).resolves.toMatchObject({ result: 'manual', runId: 'run-ok' });
    expect(store.receiptFor('self-review', eventId)).toMatchObject({ status: 'launched', runId: 'run-ok' });
  });

  it('retries nothing when the script no longer prints the item', async () => {
    let items = [pr('web', 1)];
    const { store, launchItem, fire, retry, clock } = await setup(() => [leg('web', items), leg('api', [])], 2,
      async () => { throw new Error('worktree busy'); });
    await fire();
    items = [];
    clock.set(FIRST_RUN + DAY + 1_000);
    await retry(itemEventId('web', pr('web', 1).key));
    expect(launchItem).toHaveBeenCalledTimes(1);
    expect(store.logs({ automationId: 'self-review' })).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: 'Nothing to retry: the script no longer prints that item.' }),
    ]));
  });

  it('keeps a launched receipt when the item URL is not one the log accepts', async () => {
    const odd = { key: 'odd', url: 'http://exa mple', title: 'Odd item' };
    const { store, fire } = await setup(() => [leg('web', [odd]), leg('api', [])]);
    await fire();
    expect(store.receiptFor('self-review', itemEventId('web', 'odd'))).toMatchObject({ status: 'launched', runId: 'run-1' });
    expect(store.logs({ automationId: 'self-review' })).toEqual(expect.arrayContaining([
      expect.objectContaining({ result: 'launched', itemKey: 'odd' }),
    ]));
  });

  it('starts from now: the first round only marks the current items as seen', async () => {
    const { store, launchItem, fire, clock } = await setup(() => [leg('web', [pr('web', 1)]), leg('api', [pr('api', 2)])]);
    store.setState('self-review', (current) => ({ ...current, itemsBaseline: 'pending' }));
    await fire();
    expect(launchItem).not.toHaveBeenCalled();
    expect(store.state('self-review')?.itemsBaseline).toBeUndefined();
    expect(store.logs({ automationId: 'self-review' })).toEqual(expect.arrayContaining([
      expect.objectContaining({ result: 'baseline', reason: expect.stringMatching(/^Started from now: 2 items/) }),
    ]));
    clock.set(FIRST_RUN + DAY + 1_000);
    await expect(fire()).resolves.toMatchObject({ result: 'nothing-to-do' });
  });

  it('keeps "start from now" open for a project whose script failed, so its backlog never launches', async () => {
    let webFails = true;
    const { store, launchItem, fire, clock } = await setup(() => [
      webFails ? { projectId: 'web', error: 'gh: not signed in' } : leg('web', [pr('web', 1), pr('web', 2)]),
      leg('api', [pr('api', 3)]),
    ]);
    store.setState('self-review', (current) => ({ ...current, itemsBaseline: 'pending' }));
    await fire();
    expect(launchItem).not.toHaveBeenCalled();
    expect(store.state('self-review')?.itemsBaseline).toEqual(['web']);
    webFails = false;
    clock.set(FIRST_RUN + DAY + 1_000);
    await fire();
    // web's first good round marks its backlog as seen; nothing starts.
    expect(launchItem).not.toHaveBeenCalled();
    expect(store.state('self-review')?.itemsBaseline).toBeUndefined();
    expect(store.receiptFor('self-review', itemEventId('web', pr('web', 2).key))).toBeDefined();
  });

  it('Retry starts only the failed item, not the other new ones', async () => {
    let fail = true;
    let items = [pr('web', 1)];
    const { launchItem, fire, retry, clock } = await setup(() => [leg('web', items), leg('api', [])], 2,
      async () => { if (fail) throw new Error('worktree busy'); return { runId: 'run-ok' }; });
    await fire();
    fail = false;
    items = [pr('web', 1), pr('web', 2)];
    clock.set(FIRST_RUN + 1_000 + 60_000);
    await retry(itemEventId('web', pr('web', 1).key));
    expect(launchItem.mock.calls.map((call) => (call[1].prepared?.item as { key?: string } | undefined)?.key)).toEqual([pr('web', 1).key, pr('web', 1).key]);
  });

  it('logs a failed round when every project\'s script fails, and starts nothing', async () => {
    const { store, launchItem, fire } = await setup(() => [{ projectId: 'web', error: 'gh: not signed in' }, { projectId: 'api', error: 'gh: not signed in' }]);
    await fire();
    expect(launchItem).not.toHaveBeenCalled();
    const receipts = store.receipts().filter((row) => !row.eventId.startsWith('item:'));
    expect(receipts.at(-1)).toMatchObject({ status: 'launch-error', error: 'The script failed in every project.' });
    expect(store.logs({ automationId: 'self-review' }).filter((row) => row.result === 'failed').map((row) => row.projectId).sort()).toEqual(['api', 'web']);
  });

  it('runs a round while earlier item tasks are still running', async () => {
    const { launchItem, fire } = await setup(() => [leg('web', [pr('web', 1)]), leg('api', [])], 2, undefined, () => ({ runId: 'still-going', status: 'running' }));
    await fire();
    expect(launchItem).toHaveBeenCalledTimes(1);
  });

  it('pauses the whole routine when a pinned file changed in one project, naming that project', async () => {
    const { store, launchItem, fire } = await setup(() => [leg('web', [pr('web', 1)]), { projectId: 'api', change: { path: 'scripts/ready-prs.sh', approvedSha256: 'a'.repeat(64), currentSha256: 'b'.repeat(64) } }]);
    await expect(fire()).resolves.toMatchObject({ result: 'failed', reason: expect.stringContaining('Paused: api: scripts/ready-prs.sh changed') });
    expect(launchItem).not.toHaveBeenCalled();
    expect(store.get('self-review')?.enabled).toBe(false);
    expect(store.state('self-review')?.scriptChange).toMatchObject({ path: 'api: scripts/ready-prs.sh' });
  });

  it('renders the task prompt from the item through {{item.*}}', async () => {
    const { store, launchItem, fire } = await setup(() => [leg('web', [pr('web', 7)]), leg('api', [])]);
    await fire();
    const occurrence = launchItem.mock.calls[0]![1];
    expect(renderScheduleTask(store.get('self-review') as ScheduleAutomationDefinition, occurrence, { projectName: 'web', timeZone: 'UTC' }))
      .toContain(`Review ${pr('web', 7).url}`);
  });

  it('refreshes a re-printed item so its 90 days start over, and compaction keeps it', async () => {
    const { store, fire, clock } = await setup(() => [leg('web', [pr('web', 1)]), leg('api', [])]);
    await fire();
    const eventId = itemEventId('web', pr('web', 1).key);
    clock.set(FIRST_RUN + 80 * DAY);
    await fire();
    clock.set(FIRST_RUN + 120 * DAY);
    store.compact();
    expect(store.receiptFor('self-review', eventId)).toMatchObject({ status: 'launched' });
    clock.set(FIRST_RUN + 171 * DAY);
    store.compact();
    expect(store.receiptFor('self-review', eventId)).toBeUndefined();
  });
});

const hasJq = (() => { try { execFileSync('jq', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

describe('the self-review template', () => {
  it.skipIf(!hasJq)('prints green, non-draft PRs only, and never a PR with no checks', () => {
    const filter = /--jq '(.*)'$/.exec(SELF_REVIEW_PREPARE_COMMAND)![1]!;
    const prs = [
      { number: 1, title: 'No checks', url: 'https://example.test/o/web/pull/1', isDraft: false, statusCheckRollup: [] },
      { number: 2, title: 'Green', url: 'https://example.test/o/web/pull/2', isDraft: false, statusCheckRollup: [{ conclusion: 'SUCCESS' }, { conclusion: 'SKIPPED' }] },
      { number: 3, title: 'Pending', url: 'https://example.test/o/web/pull/3', isDraft: false, statusCheckRollup: [{ state: 'PENDING' }] },
      { number: 4, title: 'Draft', url: 'https://example.test/o/web/pull/4', isDraft: true, statusCheckRollup: [{ conclusion: 'SUCCESS' }] },
    ];
    const out = JSON.parse(execFileSync('jq', ['-c', filter], { input: JSON.stringify(prs), encoding: 'utf8' }));
    expect(out).toEqual([{ key: 'https://example.test/o/web/pull/2', pr: 2, number: 2, url: 'https://example.test/o/web/pull/2', title: 'Self-review #2: Green' }]);
  });
});

describe('prepareItems', () => {
  it('reads a list, an { items } object or one object, keyed by key, url or PR number', () => {
    expect(prepareItems([{ url: 'https://example.test/a/pull/1' }, { pr: 2 }, { title: 'no key' }]).map((item) => item.key))
      .toEqual(['https://example.test/a/pull/1', '#2']);
    expect(prepareItems({ items: [{ key: 'k1' }, { key: 'k1' }] }).map((item) => item.key)).toEqual(['k1']);
    expect(prepareItems({ number: 5 }).map((item) => item.key)).toEqual(['#5']);
    expect(prepareItems('nope')).toEqual([]);
  });
});

describe('combine', () => {
  const base = (id: string, extra: Partial<AutomationDefinition> = {}): AutomationDefinition => ({
    id, revision: 1, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-01T00:00:00.000Z',
    name: 'Review next ready PR', enabled: true, kind: 'schedule', schedule: { type: 'daily', hour: 9, minute: 0 },
    task: { prompt: 'Review {{script.json.pr}}' }, prepare: { run: 'scripts/next-ready-pr.sh', output: 'json' }, ...extra,
  } as AutomationDefinition);

  it('builds one paused routine across the projects with the template, the first schedule and the old pace', () => {
    const originals = [
      { projectId: 'web', definition: base('a') },
      { projectId: 'api', definition: base('b', { schedule: { type: 'daily', hour: 15, minute: 0 } }) },
    ];
    expect(combineIssue(originals)).toBeUndefined();
    const combined = combinedDefinition(originals, 'template');
    expect(combined).toMatchObject({
      enabled: false, projects: ['web', 'api'], task: { prompt: 'Review {{script.json.pr}}' },
      prepare: { run: SELF_REVIEW_PREPARE_COMMAND, output: 'json', fanOut: 'items', maxItemsPerRound: 2 },
    });
    // Not a union: offset schedules (:00 and :10) would double the rounds.
    expect(combined.schedules).toBeUndefined();
    expect(combined.schedule).toEqual({ type: 'daily', hour: 9, minute: 0 });
    expect(combinedDefinition(originals, 'keep')).toMatchObject({ prepare: { run: 'scripts/next-ready-pr.sh' } });
  });

  it('refuses routines in one project, without a script, or already replaced', () => {
    expect(combineIssue([{ projectId: 'web', definition: base('a') }, { projectId: 'web', definition: base('b') }])).toMatch(/different project/);
    expect(combineIssue([{ projectId: 'web', definition: base('a', { prepare: undefined }) }, { projectId: 'api', definition: base('b') }])).toMatch(/with a script/);
    expect(combineIssue([{ projectId: 'web', definition: base('a', { replacedBy: { projectId: 'api', automationId: 'x' } }) }, { projectId: 'api', definition: base('b') }])).toMatch(/already combined/);
  });

  it('keeps a script only when it prints JSON and every original runs the same one', () => {
    const text = base('a', { prepare: { run: 'scripts/next-ready-pr.sh', output: 'text' } } as Partial<AutomationDefinition>);
    expect(combineIssue([{ projectId: 'web', definition: text }, { projectId: 'api', definition: base('b', { prepare: text.prepare }) }], 'keep')).toMatch(/prints text/);
    expect(combineIssue([{ projectId: 'web', definition: text }, { projectId: 'api', definition: base('b', { prepare: text.prepare }) }], 'template')).toBeUndefined();
    const other = base('b', { prepare: { run: 'scripts/next-ready-pr.sh', output: 'json', env: { LIMIT: '3' } } } as Partial<AutomationDefinition>);
    expect(combineIssue([{ projectId: 'web', definition: base('a') }, { projectId: 'api', definition: other }], 'keep')).toMatch(/scripts differ/);
    expect(combineIssue([{ projectId: 'web', definition: base('a') }, { projectId: 'api', definition: base('b') }], 'keep')).toBeUndefined();
  });

  it('marks the PRs the originals already handled under both key shapes', () => {
    const runs = [
      { id: 'r1', automationTrigger: { automationId: 'a' }, prNumber: 4 },
      { id: 'r2', automationTrigger: { automationId: 'a' }, prRefs: [{ number: 5, url: 'https://example.test/o/web/pull/5' }] },
      { id: 'r3', automationTrigger: { automationId: 'other' }, prNumber: 6 },
    ] as unknown as RunRecord[];
    const prs = routinePrs(runs, 'a');
    expect(prs).toEqual(expect.arrayContaining([{ number: 4 }, { number: 5, url: 'https://example.test/o/web/pull/5' }]));
    expect(seenEventIds('web', prs, 'https://example.test/o/web')).toEqual(expect.arrayContaining([
      itemEventId('web', '#4'), itemEventId('web', 'https://example.test/o/web/pull/4'),
      itemEventId('web', '#5'), itemEventId('web', 'https://example.test/o/web/pull/5'),
    ]));
  });
});

describe('combineRoutines', () => {
  async function originals() {
    const projects: CombineProject[] = [];
    for (const projectId of ['web', 'api']) {
      const dir = await mkdtemp(join(tmpdir(), `cezar-combine-${projectId}-`));
      dirs.push(dir);
      const store = AutomationStore.open(dir);
      store.create({
        name: 'Review next ready PR', enabled: true, kind: 'schedule', schedule: { type: 'daily', hour: 9, minute: 0 },
        task: { prompt: 'Review {{script.json.pr}}' }, prepare: { run: 'scripts/next-ready-pr.sh', output: 'json' },
      }, `orig-${projectId}`);
      projects.push({ projectId, dataDir: dir, store, runs: () => [], repoUrl: async () => undefined });
    }
    const pause = (project: CombineProject, id: string) => { const current = project.store.get(id)!; project.store.update(id, current.revision, { ...current, enabled: false }); return true; };
    const deps = {
      refs: projects.map((project) => ({ routineId: `automation:${project.projectId}:orig-${project.projectId}`, projectId: project.projectId, automationId: `orig-${project.projectId}` })),
      inScope: () => true,
      project: async (id: string) => projects.find((project) => project.projectId === id),
      pause,
      resume: async (project: CombineProject, id: string) => { const current = project.store.get(id)!; project.store.update(id, current.revision, { ...current, enabled: true }); return true; },
      editable: ({ id: _id, revision: _revision, createdAt: _createdAt, updatedAt: _updatedAt, ...rest }: AutomationDefinition) => rest,
      unlink: () => {}, link: () => {}, changed: () => {},
    };
    return { projects, deps, ids: ['automation:web:orig-web', 'automation:api:orig-api'] };
  }

  it('stops and turns the paused originals back on when one cannot be paused', async () => {
    const { projects, deps, ids } = await originals();
    const result = await combineRoutines(ids, 'template', { ...deps, pause: (project, id) => project.projectId === 'web' ? deps.pause(project, id) : false });
    expect(result).toMatchObject({ status: 409, error: expect.stringMatching(/nothing was combined/) });
    for (const project of projects) expect(project.store.list()).toEqual([expect.objectContaining({ enabled: true })]);
  });

  it('names an original it could not turn back on after a failed Combine', async () => {
    const { deps, ids } = await originals();
    const result = await combineRoutines(ids, 'template', { ...deps, pause: (project, id) => project.projectId === 'web' ? deps.pause(project, id) : false, resume: async () => false });
    expect(result).toMatchObject({ status: 409, error: expect.stringMatching(/nothing was combined\. “Review next ready PR” in web stayed paused/) });
  });

  it('refuses a project this manager cannot write to', async () => {
    const { projects, deps, ids } = await originals();
    const result = await combineRoutines(ids, 'template', { ...deps, inScope: (id) => id === 'web' });
    expect(result).toMatchObject({ status: 403 });
    expect(projects[0]!.store.list()).toHaveLength(1);
  });

  it('reports an original it could not mark as replaced', async () => {
    const { projects, deps, ids } = await originals();
    const api = projects[1]!;
    const update = api.store.update.bind(api.store);
    let calls = 0;
    // The pause succeeds; the replacedBy write fails both attempts.
    api.store.update = ((...args: Parameters<typeof update>) => { if (++calls > 1) throw new Error('disk full'); return update(...args); }) as typeof update;
    const result = await combineRoutines(ids, 'template', deps);
    if ('error' in result) throw new Error(result.error);
    expect(result.warnings).toEqual([expect.stringMatching(/in api is paused but not marked as replaced/)]);
  });

  it('creates one paused routine in the first project, seeds seen PRs, pauses the originals and relinks the goal', async () => {
    const projects: CombineProject[] = [];
    for (const projectId of ['web', 'api']) {
      const dir = await mkdtemp(join(tmpdir(), `cezar-combine-${projectId}-`));
      dirs.push(dir);
      const store = AutomationStore.open(dir);
      store.create({
        name: 'Review next ready PR', enabled: true, kind: 'schedule', schedule: { type: 'daily', hour: 9, minute: 0 },
        task: { prompt: 'Review {{script.json.pr}}' }, prepare: { run: 'scripts/next-ready-pr.sh', output: 'json' },
      }, `orig-${projectId}`);
      const runs = [{ id: `r-${projectId}`, automationTrigger: { automationId: `orig-${projectId}` }, prNumber: projectId === 'web' ? 11 : 12 }] as unknown as RunRecord[];
      projects.push({ projectId, dataDir: dir, store, runs: () => runs, repoUrl: async () => `https://example.test/o/${projectId}` });
    }
    const linked: unknown[] = [];
    const unlinked: string[] = [];
    const result = await combineRoutines(['automation:web:orig-web', 'automation:api:orig-api'], 'template', {
      refs: projects.map((project) => ({ routineId: `automation:${project.projectId}:orig-${project.projectId}`, projectId: project.projectId, automationId: `orig-${project.projectId}` })),
      inScope: () => true,
      project: async (id) => projects.find((project) => project.projectId === id),
      pause: (project, id) => { const current = project.store.get(id)!; project.store.update(id, current.revision, { ...current, enabled: false }); return true; },
      resume: async () => true,
      editable: ({ id: _id, revision: _revision, createdAt: _createdAt, updatedAt: _updatedAt, ...rest }) => rest,
      unlink: (id) => { unlinked.push(id); },
      link: (ref) => { linked.push(ref); },
      changed: () => {},
    });
    if ('error' in result) throw new Error(result.error);
    expect(result).toMatchObject({ projectId: 'web', seen: 2 });
    const [web, api] = projects as [CombineProject, CombineProject];
    expect(web.store.get(result.automationId)).toMatchObject({ enabled: false, projects: ['web', 'api'], prepare: { fanOut: 'items', maxItemsPerRound: 2 } });
    expect(web.store.receiptFor(result.automationId, itemEventId('api', 'https://example.test/o/api/pull/12'))).toBeDefined();
    for (const project of projects) {
      expect(project.store.get(`orig-${project.projectId}`)).toMatchObject({ enabled: false, replacedBy: { projectId: 'web', automationId: result.automationId } });
    }
    expect(api.store.list()).toHaveLength(1);
    expect(unlinked).toEqual(['automation:web:orig-web', 'automation:api:orig-api']);
    expect(linked).toEqual([{ projectId: 'web', automationId: result.automationId, projectIds: ['web', 'api'] }]);
  });

  it('refuses a routine that is not this goal\'s', async () => {
    const result = await combineRoutines(['automation:web:x', 'automation:api:y'], 'keep', {
      refs: [], inScope: () => true, project: async () => undefined, pause: () => true, resume: async () => true, editable: (d) => d, unlink: () => {}, link: () => {}, changed: () => {},
    });
    expect(result).toMatchObject({ status: 400 });
  });
});
