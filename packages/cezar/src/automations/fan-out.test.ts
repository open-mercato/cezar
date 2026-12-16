import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareItems, SELF_REVIEW_PREPARE_COMMAND } from '@open-mercato/cezar-contract';
import { AutomationStore, itemEventId } from './store.ts';
import { ScheduleRunner, type PrepareExecutor, type PrepareLeg, type ScheduleItemLauncher } from './schedule-runner.ts';
import { judgePrepare } from './prepare.ts';
import { combinedDefinition, combineIssue, combineRoutines, routinePrs, seenEventIds, type CombineProject } from './combine.ts';
import type { AutomationDefinition, ScheduleAutomationDefinition } from './types.ts';
import type { RunRecord } from '../runs/store.ts';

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

async function setup(legs: () => PrepareLeg[], maxItemsPerRound = 2) {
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
  const launchItem = vi.fn<ScheduleItemLauncher>(async () => ({ runId: `run-${++launched}` }));
  const launch = vi.fn(async () => ({ runId: 'never' }));
  const prepare = vi.fn<PrepareExecutor>(async () => ({ kind: 'items', legs: legs() }));
  const runner = new ScheduleRunner({ projectId: 'web', store, timeZone: 'UTC', launch, launchItem, prepare, now: clock.now });
  runner.dueAt(definition);
  clock.set(FIRST_RUN + 1_000);
  const fire = async () => {
    const outcome = await runner.fire(store.get('self-review') as ScheduleAutomationDefinition);
    return outcome.result === 'preparing' ? outcome.done : outcome;
  };
  return { store, definition, launch, launchItem, fire, clock };
}

describe('fan-out rounds', () => {
  it('starts one task per new item in its own project, capped per round, and never repeats an item', async () => {
    const { store, launch, launchItem, fire, clock } = await setup(() => [leg('web', [pr('web', 1), pr('web', 2)]), leg('api', [pr('api', 3)])]);
    await expect(fire()).resolves.toMatchObject({ result: 'launched', runId: 'run-1' });
    expect(launch).not.toHaveBeenCalled();
    expect(launchItem.mock.calls.map((call) => call[3])).toEqual(['web', 'web']);
    expect(store.logs({ automationId: 'self-review' })).toEqual(expect.arrayContaining([
      expect.objectContaining({ result: 'launched', projectId: 'web', itemKey: pr('web', 1).key }),
    ]));
    // The next round starts what the cap left; the items already started are seen.
    clock.set(FIRST_RUN + DAY + 1_000);
    await fire();
    expect(launchItem.mock.calls.map((call) => call[3])).toEqual(['web', 'web', 'api']);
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

  it('skips items Combine marked as seen', async () => {
    const { store, launchItem, fire, definition } = await setup(() => [leg('web', [pr('web', 1), pr('web', 2)]), leg('api', [])]);
    store.seedReceipts(definition.id, definition.revision, [itemEventId('web', pr('web', 1).key)]);
    await fire();
    expect(launchItem).toHaveBeenCalledTimes(1);
    expect(launchItem.mock.calls[0]![1]).toBeDefined();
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

  it('builds one paused routine across the projects with the template, a union of schedules and the old pace', () => {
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
    expect(combined.schedules).toHaveLength(2);
    expect(combinedDefinition(originals, 'keep')).toMatchObject({ prepare: { run: 'scripts/next-ready-pr.sh' } });
  });

  it('refuses routines in one project, without a script, or already replaced', () => {
    expect(combineIssue([{ projectId: 'web', definition: base('a') }, { projectId: 'web', definition: base('b') }])).toMatch(/different project/);
    expect(combineIssue([{ projectId: 'web', definition: base('a', { prepare: undefined }) }, { projectId: 'api', definition: base('b') }])).toMatch(/with a script/);
    expect(combineIssue([{ projectId: 'web', definition: base('a', { replacedBy: { projectId: 'api', automationId: 'x' } }) }, { projectId: 'api', definition: base('b') }])).toMatch(/already combined/);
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
      pause: (project, id) => { const current = project.store.get(id)!; project.store.update(id, current.revision, { ...current, enabled: false }); },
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
      refs: [], inScope: () => true, project: async () => undefined, pause: () => {}, editable: (d) => d, unlink: () => {}, link: () => {}, changed: () => {},
    });
    expect(result).toMatchObject({ status: 400 });
  });
});
