import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AutomationCoordinator } from '../automations/coordinator.ts';
import { WorkspaceAutomationScheduler } from '../automations/scheduler.ts';
import { AutomationStore } from '../automations/store.ts';
import { automationKindIssue } from '../automations/validate-input.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp, WorkspaceEventBus } from './server.ts';

describe('GitHub automation API', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  // #801 turned the whole family into an opt-in capability. This suite is about what the routes
  // DO, so it opts in explicitly; what they answer while the flag is off is `automations-gate.test.ts`.
  const savedAutomations = process.env.CEZ_AUTOMATIONS;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cezar-automation-api-'));
    home = mkdtempSync(join(tmpdir(), 'cezar-automation-home-'));
    process.env.CEZ_HOME = home;
    process.env.CEZ_AUTOMATIONS = '1';
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(root, '.ai/cezar'));
  });
  afterEach(() => {
    store.flush();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    delete process.env.CEZ_HOME;
    if (savedAutomations === undefined) delete process.env.CEZ_AUTOMATIONS;
    else process.env.CEZ_AUTOMATIONS = savedAutomations;
  });

  const input = {
    name: 'Review new issues',
    events: ['issue.opened'],
    intervalSeconds: 300,
    filters: { lookbackDays: 7, maxRecords: 25 },
    task: { prompt: 'Review {{github.url}}' },
  };
  const app = (over: Partial<Parameters<typeof createApp>[0]> = {}) =>
    createApp({ repoRoot: root, store, manager: {} as RunManager, version: 'test', ...over });
  const json = (body: unknown, method = 'POST'): RequestInit => ({
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  it('reports unavailable tracker event options without exposing credentials', async () => {
    const response = await apiRequest(app(), '/api/v1/tracker/automation-options');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ available: false, code: 'not_configured' });
  });

  it('requires an explicit tracker event and refuses an unbound association', async () => {
    const missing = await apiRequest(app(), '/api/v1/automations', json({ name: 'tracker', kind: 'tracker', task: { prompt: 'test' } }));
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: expect.stringContaining('Choose an event') });
    const invalid = await apiRequest(app(), '/api/v1/automations', json({ name: 'tracker', kind: 'tracker', task: { prompt: 'test' }, trackerTrigger: { events: ['pull_request.opened'], association: { kind: 'jira', externalId: 'P', externalName: 'Project', source: { id: 's', webUrl: 'https://example.atlassian.net' } } } }));
    expect(invalid.status).toBe(400);
  });

  it('creates paused definitions and rejects malformed bounds', async () => {
    const bad = await apiRequest(app(), '/api/v1/automations', json({ ...input, intervalSeconds: 5 }));
    expect(bad.status).toBe(400);
    const response = await apiRequest(app(), '/api/v1/automations', json(input));
    expect(response.status).toBe(201);
    expect(((await response.json()) as any).automation).toMatchObject({ enabled: false, revision: 1 });
  });

  it('enforces optimistic concurrency and establishes a baseline on enable', async () => {
    const created = ((await (await apiRequest(app(), '/api/v1/automations', json(input))).json()) as any).automation;
    const stale = await apiRequest(
      app(),
      `/api/v1/automations/${created.id}`,
      json({ ...input, expectedRevision: 9 }, 'PUT'),
    );
    expect(stale.status).toBe(409);
    const enabled = await apiRequest(app(), `/api/v1/automations/${created.id}/enable`, { method: 'POST' });
    expect(enabled.status).toBe(200);
    const detail = await apiRequest(app(), `/api/v1/automations/${created.id}`);
    expect(((await detail.json()) as any).state).toMatchObject({ revision: 2, baselineAt: expect.any(String) });
  });

  it('establishes a baseline when an edit switches a paused poll on, and not on a later edit', async () => {
    const created = ((await (await apiRequest(app(), '/api/v1/automations', json(input))).json()) as any).automation;
    const updated = await apiRequest(app(), `/api/v1/automations/${created.id}`, json({ ...input, enabled: true, expectedRevision: 1 }, 'PUT'));
    expect(updated.status).toBe(200);
    const first = ((await (await apiRequest(app(), `/api/v1/automations/${created.id}`)).json()) as any).state;
    expect(first).toMatchObject({ baselineAt: expect.any(String), cursor: { timestamp: first.baselineAt } });

    await apiRequest(app(), `/api/v1/automations/${created.id}`, json({ ...input, name: 'Renamed', enabled: true, expectedRevision: 2 }, 'PUT'));
    const second = ((await (await apiRequest(app(), `/api/v1/automations/${created.id}`)).json()) as any).state;
    expect(second.baselineAt).toBe(first.baselineAt);
  });

  it('pulls an enabled poll\'s next check in when an edit shortens its interval, but not past a backoff (#1736)', async () => {
    const slow = { ...input, intervalSeconds: 3600, enabled: true };
    const draft = ((await (await apiRequest(app(), '/api/v1/automations', json(slow))).json()) as any).automation;
    // Already enabled before the edit, so the edit is not an Enable that re-arms from scratch.
    const created = ((await (await apiRequest(app(), `/api/v1/automations/${draft.id}`, json({ ...slow, expectedRevision: draft.revision }, 'PUT'))).json()) as any).automation;
    expect(created.enabled).toBe(true);
    const nextCheck = async () => Date.parse(((await (await apiRequest(app(), `/api/v1/automations/${created.id}`)).json()) as any).state.nextCheckAt);
    const automations = AutomationStore.open(join(root, '.ai/cezar'));
    // As a completed poll leaves it: the next check one old interval out.
    automations.setState(created.id, (state) => ({ ...state, nextCheckAt: new Date(Date.now() + 3_600_000).toISOString() }));
    expect(await nextCheck()).toBeGreaterThan(Date.now() + 3_000_000);

    const shortened = await apiRequest(app(), `/api/v1/automations/${created.id}`, json({ ...slow, intervalSeconds: 60, filters: { ...slow.filters, anyLabels: ['v2'] }, expectedRevision: created.revision }, 'PUT'));
    expect(shortened.status).toBe(200);
    expect(await nextCheck()).toBeLessThanOrEqual(Date.now() + 60_000);

    const backoffUntil = new Date(Date.now() + 1_800_000).toISOString();
    automations.setState(created.id, (state) => ({ ...state, nextCheckAt: backoffUntil, backoffUntil }));
    const renamed = await apiRequest(app(), `/api/v1/automations/${created.id}`, json({ ...slow, intervalSeconds: 60, name: 'Renamed', expectedRevision: created.revision + 1 }, 'PUT'));
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as any).automation.revision).toBe(created.revision + 2);
    expect(await nextCheck()).toBe(Date.parse(backoffUntil));
  });

  it('refuses an unknown agent account on create and on update, like POST /runs does', async () => {
    const withAccount = { ...input, task: { ...input.task, agentProfile: 'nope' } };
    const created = await apiRequest(app(), '/api/v1/automations', json(withAccount));
    expect(created.status).toBe(400);
    expect(((await created.json()) as any).error).toContain('nope');

    const ok = ((await (await apiRequest(app(), '/api/v1/automations', json(input))).json()) as any).automation;
    const updated = await apiRequest(app(), `/api/v1/automations/${ok.id}`, json({ ...withAccount, expectedRevision: 1 }, 'PUT'));
    expect(updated.status).toBe(400);
    // The default account is always resolvable, so it saves and round-trips.
    const fine = await apiRequest(app(), `/api/v1/automations/${ok.id}`, json({ ...input, task: { ...input.task, agentProfile: 'default' }, expectedRevision: 1 }, 'PUT'));
    expect(fine.status).toBe(200);
    expect(((await fine.json()) as any).automation.task.agentProfile).toBe('default');
  });

  it('runs preview checks asynchronously without writing receipts', async () => {
    const server = app();
    const created = ((await (await apiRequest(server, '/api/v1/automations', json(input))).json()) as any).automation;
    const queued = await apiRequest(server, `/api/v1/automations/${created.id}/check`, json({ mode: 'preview' }));
    expect(queued.status).toBe(202);
    const { checkId } = (await queued.json()) as { checkId: string };
    let check: { status: string } = { status: 'queued' };
    // Up to 2s, exiting the moment the check fails. The background pass shells out to `git` to
    // read the repo's remote before it can decide there is none, and 200ms of budget was under
    // that spawn's cost whenever the rest of the server suites were running beside this one.
    for (let attempt = 0; attempt < 200 && check.status !== 'error'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      check = (await (await apiRequest(server, `/api/v1/automation-checks/${checkId}`)).json()) as { status: string };
    }
    expect(check.status).toBe('error');
    const list = await apiRequest(server, '/api/v1/automations');
    expect(((await list.json()) as any).automations).toHaveLength(1);
    expect(readFileOrEmpty(join(root, '.ai/cezar/automation-receipts.ndjson'))).toBe('');
  });

  it('shares API mutations with the workspace scheduler store', async () => {
    const coordinator = new AutomationCoordinator({
      listProjects: async () => [{ id: 'default', root, status: 'ok' }],
    });
    const automationStore = coordinator.store('default', root)!;
    let rescheduled: Promise<void> | undefined;
    const scheduler = new WorkspaceAutomationScheduler({
      coordinator,
      handle: (_projectId, sharedStore) => ({
        projectId: 'default',
        timeZone: 'UTC',
        store: sharedStore,
        github: { owner: 'open-mercato', repo: 'cezar', poller: { poll: async () => ({ candidates: [], truncated: false, pages: 1 }) } as never },
      }),
    });
    const server = app({
      automationStore,
      automationsChanged: () => {
        rescheduled = scheduler.reschedule();
      },
    });

    await scheduler.start();
    const created = ((await (await apiRequest(server, '/api/v1/automations', json(input))).json()) as any).automation;
    expect(scheduler.hasTimer()).toBe(false);

    const enabled = await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST' });
    expect(enabled.status).toBe(200);
    await rescheduled;
    expect(coordinator.store('default')).toBe(automationStore);
    expect(coordinator.store('default')?.get(created.id)?.enabled).toBe(true);
    expect(scheduler.hasTimer()).toBe(true);

    coordinator.store('default')?.setState(created.id, (current) => ({
      ...current,
      revision: 2,
      lastSuccessAt: '2026-07-27T00:00:00.000Z',
    }));
    const detail = await apiRequest(server, `/api/v1/automations/${created.id}`);
    expect(((await detail.json()) as any).state.lastSuccessAt).toBe('2026-07-27T00:00:00.000Z');
    scheduler.stop();
  });

  it('accepts preview as an automation-log result filter', async () => {
    const automationStore = AutomationStore.open(join(root, '.ai/cezar'));
    automationStore.appendLog({
      automationId: 'previewed',
      revision: 1,
      result: 'preview',
      reason: 'test preview',
    });
    const response = await apiRequest(
      app({ automationStore }),
      '/api/v1/automation-log?result=preview',
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as any).records).toEqual([
      expect.objectContaining({ automationId: 'previewed', result: 'preview' }),
    ]);
  });

  it('marks delete events explicitly while retaining a positive revision', async () => {
    const bus = new WorkspaceEventBus();
    const changes: unknown[] = [];
    bus.on((event, data) => {
      if (event === 'automation-change') changes.push(data);
    });
    const server = app({ workspaceEvents: bus });
    const created = ((await (await apiRequest(server, '/api/v1/automations', json(input))).json()) as any).automation;
    const response = await apiRequest(server, `/api/v1/automations/${created.id}`, { method: 'DELETE' });
    expect(response.status).toBe(204);
    expect(changes.at(-1)).toEqual({
      project: 'default',
      automationId: created.id,
      revision: 1,
      deleted: true,
    });
  });
});

describe('automation API — kinds, run, templates (spec 2026-09-14)', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let manager: RunManager;
  const savedAutomations = process.env.CEZ_AUTOMATIONS;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cezar-automation-kinds-'));
    home = mkdtempSync(join(tmpdir(), 'cezar-automation-kinds-home-'));
    process.env.CEZ_HOME = home;
    delete process.env.CEZ_AUTOMATIONS;
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(root, '.ai/cezar'));
    manager = {
      startRun: (workflow: { name: string; steps: Array<{ id: string; name?: string; command?: string }> }, input: { task: string }) =>
        store.createRun({ title: 'automation', workflow: workflow.name, task: input.task, steps: workflow.steps.map((step) => ({ id: step.id, name: step.name ?? step.id, kind: step.command ? 'check' as const : 'agent' as const })) }),
    } as unknown as RunManager;
  });
  afterEach(() => {
    store.flush();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    delete process.env.CEZ_HOME;
    if (savedAutomations === undefined) delete process.env.CEZ_AUTOMATIONS;
    else process.env.CEZ_AUTOMATIONS = savedAutomations;
  });

  const app = () => createApp({ repoRoot: root, store, manager, version: 'test' });
  const json = (body: unknown, method = 'POST'): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const schedule = { name: 'Nightly deps', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 }, task: { prompt: 'Bump deps on {{date}}', workflow: 'quick-task' } };
  const poll = { name: 'Review new issues', events: ['issue.opened'], intervalSeconds: 300, filters: { lookbackDays: 7, maxRecords: 25 }, task: { prompt: 'Review {{github.url}}' } };

  it('creates a schedule paused, arms it on enable, and refuses a GitHub filter on it', async () => {
    const server = app();
    const bad = await apiRequest(server, '/api/v1/automations', json({ ...schedule, intervalSeconds: 300 }));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).error).toContain('no GitHub filter');
    const noSchedule = await apiRequest(server, '/api/v1/automations', json({ name: 'x', kind: 'schedule', task: { prompt: 'x' } }));
    expect(noSchedule.status).toBe(400);
    const wrongPlaceholder = await apiRequest(server, '/api/v1/automations', json({ ...schedule, task: { prompt: '{{github.url}}' } }));
    expect(wrongPlaceholder.status).toBe(400);

    const created = ((await (await apiRequest(server, '/api/v1/automations', json(schedule))).json()) as any).automation;
    expect(created).toMatchObject({ kind: 'schedule', enabled: false, schedule: { type: 'daily', hour: 4, minute: 0 } });
    expect(created.intervalSeconds).toBeUndefined();
    expect(created.filters).toBeUndefined();

    const enabled = await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST' });
    expect(enabled.status).toBe(200);
    const detail = (await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any;
    expect(detail.state).toMatchObject({ revision: 2, nextRunAt: expect.any(String) });
    expect(detail.state.baselineAt).toBeUndefined();
    expect(Date.parse(detail.state.nextRunAt)).toBeGreaterThan(Date.now());

    const list = (await (await apiRequest(server, '/api/v1/automations')).json()) as any;
    expect(list).toMatchObject({ timeZone: expect.any(String), stats: { runs: 0, failed: 0, agentSeconds: 0, costUsd: 0 } });
    expect(list.automations[0]).toMatchObject({ id: created.id, nextRunAt: detail.state.nextRunAt, runs7d: 0, costUsd7d: 0 });
  });

  it('keeps the stored kind on a PUT without one and refuses a kind switch', async () => {
    const server = app();
    const created = ((await (await apiRequest(server, '/api/v1/automations', json(schedule))).json()) as any).automation;
    const edited = await apiRequest(server, `/api/v1/automations/${created.id}`, json({ name: 'Nightly deps v2', schedule: { type: 'weekdays', hour: 7, minute: 30 }, task: schedule.task, expectedRevision: 1 }, 'PUT'));
    expect(edited.status).toBe(200);
    expect(((await edited.json()) as any).automation).toMatchObject({ kind: 'schedule', schedule: { type: 'weekdays' }, revision: 2 });
    const switched = await apiRequest(server, `/api/v1/automations/${created.id}`, json({ ...poll, kind: 'github', expectedRevision: 2 }, 'PUT'));
    expect(switched.status).toBe(409);
  });

  it('arms a one-time schedule at its instant and refuses to enable one that has passed (#771)', async () => {
    const server = app();
    const future = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const once = (date?: string) => ({ ...schedule, schedule: { type: 'once', hour: 23, minute: 0, ...(date ? { date } : {}) } });

    const undated = await apiRequest(server, '/api/v1/automations', json(once()));
    expect(undated.status).toBe(400);
    expect(((await undated.json()) as any).error).toContain('needs a date');
    const pastEnabled = await apiRequest(server, '/api/v1/automations', json({ ...once('2020-01-01'), enable: true }));
    expect(pastEnabled.status).toBe(400);
    expect(((await pastEnabled.json()) as any).error).toContain('not in the future');

    // Saved paused, a past one is a draft: accepted, but it cannot be enabled until its date moves.
    const draft = ((await (await apiRequest(server, '/api/v1/automations', json(once('2020-01-01')))).json()) as any).automation;
    expect((await apiRequest(server, `/api/v1/automations/${draft.id}/enable`, { method: 'POST' })).status).toBe(409);
    const moved = await apiRequest(server, `/api/v1/automations/${draft.id}`, json({ ...once(future), enabled: true, expectedRevision: draft.revision }, 'PUT'));
    expect(moved.status).toBe(200);

    const created = ((await (await apiRequest(server, '/api/v1/automations', json({ ...once(future), enable: true }))).json()) as any).automation;
    expect(created).toMatchObject({ enabled: true, schedule: { type: 'once', date: future, hour: 23, minute: 0 } });
    const state = ((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).state;
    expect(Date.parse(state.nextRunAt)).toBeGreaterThan(Date.now() + 28 * 86_400_000);
  });

  it('clears the next occurrence when the schedule changes, so the timer recomputes', async () => {
    const server = app();
    const created = ((await (await apiRequest(server, '/api/v1/automations', json({ ...schedule, enable: true }))).json()) as any).automation;
    const before = ((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).state.nextRunAt;
    expect(before).toEqual(expect.any(String));
    await apiRequest(server, `/api/v1/automations/${created.id}`, json({ name: schedule.name, schedule: { type: 'hours', every: 6 }, task: schedule.task, enabled: true, expectedRevision: 1 }, 'PUT'));
    const after = ((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).state;
    expect(after.nextRunAt).toBeUndefined();
    // An unrelated edit keeps it.
    await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST' });
    const armed = ((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).state.nextRunAt;
    await apiRequest(server, `/api/v1/automations/${created.id}`, json({ name: 'Renamed', schedule: { type: 'hours', every: 6 }, task: schedule.task, enabled: true, expectedRevision: 3 }, 'PUT'));
    expect(((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).state.nextRunAt).toBe(armed);
  });

  it('stores a cron schedule with a pinned zone, re-arms on a zone change, and refuses bad timing (spec 2026-12-15-cron-schedules)', async () => {
    const server = app();
    const cron = { ...schedule, schedule: { type: 'cron', expr: '0 18 L * *' }, timeZone: 'Asia/Tokyo' };
    for (const [body, reason] of [
      [{ ...cron, schedule: { type: 'cron', expr: '* * * * *' } }, 'every 5 minutes'],
      [{ ...cron, schedule: { type: 'cron', expr: '0 0 30 2 *' } }, 'never runs'],
      [{ ...cron, schedule: { type: 'cron', expr: '0 9 * *' } }, 'cron needs 5'],
      [{ ...cron, timeZone: 'Mars/Olympus' }, 'unknown time zone'],
    ] as const) {
      const refused = await apiRequest(server, '/api/v1/automations', json(body));
      expect(refused.status, reason).toBe(400);
      expect(JSON.stringify(await refused.json())).toContain(reason);
    }
    const created = ((await (await apiRequest(server, '/api/v1/automations', json({ ...cron, enable: true }))).json()) as any).automation;
    expect(created).toMatchObject({ schedule: { type: 'cron', expr: '0 18 L * *' }, timeZone: 'Asia/Tokyo' });
    const armed = ((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).state.nextRunAt;
    // 18:00 in Tokyo is 09:00 UTC, on the month's last day.
    expect(armed).toMatch(/T09:00:00\.000Z$/);
    await apiRequest(server, `/api/v1/automations/${created.id}`, json({ name: cron.name, schedule: cron.schedule, timeZone: 'UTC', task: schedule.task, enabled: true, expectedRevision: created.revision }, 'PUT'));
    expect(((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).state.nextRunAt).toBeUndefined();
    // A schedule edit without a zone unpins it: back on the machine's clock.
    const unpinned = await apiRequest(server, `/api/v1/automations/${created.id}`, json({ name: cron.name, schedule: cron.schedule, task: schedule.task, enabled: true, expectedRevision: created.revision + 1 }, 'PUT'));
    expect(((await unpinned.json()) as any).automation.timeZone).toBeUndefined();
  });

  it('enable and pause keep a pinned zone and its armed time (spec 2026-12-15-cron-schedules)', async () => {
    const server = app();
    const body = { ...schedule, schedule: { type: 'cron', expr: '0 18 L * *' }, timeZone: 'Asia/Tokyo' };
    const created = ((await (await apiRequest(server, '/api/v1/automations', json(body))).json()) as any).automation;
    const enabled = ((await (await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST' })).json()) as any).automation;
    expect(enabled).toMatchObject({ enabled: true, timeZone: 'Asia/Tokyo' });
    expect(((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).state.nextRunAt).toMatch(/T09:00:00\.000Z$/);
    const paused = ((await (await apiRequest(server, `/api/v1/automations/${created.id}/pause`, { method: 'POST' })).json()) as any).automation;
    expect(paused).toMatchObject({ enabled: false, timeZone: 'Asia/Tokyo' });
  });

  it('refuses a time zone on a tracker automation', () => {
    expect(automationKindIssue({ trackerTrigger: {} as never, timeZone: 'Asia/Tokyo' } as never, 'tracker')).toBe('a tracker automation has no time zone');
  });

  it('runs a schedule by hand while paused, links the run in the log, and refuses run/check across kinds', async () => {
    const server = app();
    const created = ((await (await apiRequest(server, '/api/v1/automations', json(schedule))).json()) as any).automation;
    const ran = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect(ran.status).toBe(202);
    const { runId } = (await ran.json()) as { runId: string };
    expect(store.getRun(runId)?.automationTrigger).toMatchObject({ automationId: created.id, trigger: 'manual' });
    expect(store.getRun(runId)?.task).toContain('trigger: started by hand');
    const log = (await (await apiRequest(server, `/api/v1/automation-log?automationId=${created.id}`)).json()) as any;
    expect(log.records[0]).toMatchObject({ result: 'manual', runId });
    expect(log.runs[runId]).toMatchObject({ title: 'automation', status: expect.any(String), children: [] });
    const list = (await (await apiRequest(server, '/api/v1/automations')).json()) as any;
    expect(list.automations[0]).toMatchObject({ enabled: false, runs7d: 1, lastRun: { runId } });
    expect(list.stats.runs).toBe(1);

    expect((await apiRequest(server, `/api/v1/automations/${created.id}/check`, json({ mode: 'preview' }))).status).toBe(409);
    const pollDef = ((await (await apiRequest(server, '/api/v1/automations', json(poll))).json()) as any).automation;
    expect((await apiRequest(server, `/api/v1/automations/${pollDef.id}/run`, { method: 'POST' })).status).toBe(409);
  });

  // telemetry 411fac74: the 409 named only "see the execution log", never why the launch failed.
  it('says why a by-hand schedule launch failed', async () => {
    const server = app();
    const created = ((await (await apiRequest(server, '/api/v1/automations', json({ ...schedule, task: { ...schedule.task, workflow: 'no-such-workflow' } }))).json()) as any).automation;
    const ran = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect(ran.status).toBe(409);
    const { error } = (await ran.json()) as { error: string };
    expect(error).toMatch(/^the launch failed: .*no-such-workflow/);
  });

  it('refuses Run now and Retry with 409 "Already running" while the automation\'s run is in flight', async () => {
    const server = app();
    const created = ((await (await apiRequest(server, '/api/v1/automations', json({ ...schedule, task: { ...schedule.task, workflow: 'no-such-workflow' } }))).json()) as any).automation;
    // A failed by-hand launch leaves a retryable launch-error receipt.
    expect((await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' })).status).toBe(409);
    const failed = ((await (await apiRequest(server, `/api/v1/automation-log?automationId=${created.id}`)).json()) as any).records[0];
    expect(failed).toMatchObject({ result: 'failed', receiptId: expect.any(String) });
    // An earlier scheduled run of this automation is still queued.
    const busy = store.createRun({ title: 'automation', workflow: 'quick-task', task: 't', steps: [{ id: 'task', name: 'Task', kind: 'agent' }] });
    store.updateRun(busy.id, { automationTrigger: { automationId: created.id, automationRevision: 1, receiptId: 'r-busy', trigger: 'schedule', occurrenceAt: '2026-09-14T04:00:00.000Z' } });
    const ran = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect(ran.status).toBe(409);
    expect(((await ran.json()) as { error: string }).error).toMatch(/^Already running: the \d\d:\d\d run is still queued/);
    const retried = await apiRequest(server, `/api/v1/automation-log/${failed.receiptId}/retry`, { method: 'POST' });
    expect(retried.status).toBe(409);
    expect(((await retried.json()) as { error: string }).error).toMatch(/^Already running/);
    expect(store.listRuns().filter((run) => run.automationTrigger?.automationId === created.id)).toHaveLength(1);
  });

  it('lists the other registered projects\' automations as templates', async () => {
    const server = app();
    await apiRequest(server, '/api/v1/automations', json(schedule));
    const res = await apiRequest(server, '/api/v1/workspace/automation-templates?exclude=nobody');
    expect(res.status).toBe(200);
    const { templates } = (await res.json()) as any;
    expect(Array.isArray(templates)).toBe(true);
    // The boot project is registered under CEZ_HOME; excluding it empties the palette.
    const projects = (await (await apiRequest(server, '/api/v1/projects')).json()) as any;
    const mine = projects.projects.find((project: { root: string }) => project.root === root)?.id ?? projects.bootProject;
    const excluded = (await (await apiRequest(server, `/api/v1/workspace/automation-templates?exclude=${mine}`)).json()) as any;
    expect(excluded.templates.some((template: { project: { id: string } }) => template.project.id === mine)).toBe(false);
  });

  it('is off only for CEZ_AUTOMATIONS=0', async () => {
    process.env.CEZ_AUTOMATIONS = '0';
    const off = await apiRequest(app(), '/api/v1/workspace/automation-templates');
    expect(off.status).toBe(409);
    expect(((await off.json()) as any).error).toContain('CEZ_AUTOMATIONS=0');
  });
});

function readFileOrEmpty(path: string): string {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}
