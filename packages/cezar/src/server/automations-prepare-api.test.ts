import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationScriptFilesResponse } from '@open-mercato/cezar-contract';
import { PrepareLifecycle, prepareStatePath } from '../automations/prepare-lifecycle.ts';
import { AutomationStore } from '../automations/store.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp, startServer } from './server.ts';

// Prepare scripts on scheduled automations (spec 2026-12-15-automation-prepare-scripts).
describe('automation API — prepare scripts', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let lifecycle: PrepareLifecycle;
  const saved = { automations: process.env.CEZ_AUTOMATIONS, remote: process.env.CEZ_REMOTE };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cezar-prepare-api-'));
    home = mkdtempSync(join(tmpdir(), 'cezar-prepare-api-home-'));
    process.env.CEZ_HOME = home;
    delete process.env.CEZ_AUTOMATIONS;
    delete process.env.CEZ_REMOTE;
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts/check.sh'), 'echo found one\n');
    store = RunStore.open(join(root, '.ai/cezar'));
    lifecycle = new PrepareLifecycle();
  });
  afterEach(async () => {
    await lifecycle.shutdown();
    store.flush();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    delete process.env.CEZ_HOME;
    for (const [key, name] of [['automations', 'CEZ_AUTOMATIONS'], ['remote', 'CEZ_REMOTE']] as const) {
      if (saved[key] === undefined) delete process.env[name];
      else process.env[name] = saved[key];
    }
  });

  const app = (prepareLifecycle = lifecycle) => createApp({ repoRoot: root, store, manager: {} as RunManager, version: 'test', prepareLifecycle });
  const json = (body: unknown, method = 'POST', headers: Record<string, string> = {}): RequestInit => ({
    method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const scripted = {
    name: 'Nightly check', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
    prepare: { run: 'bash scripts/check.sh' },
    task: { prompt: 'Act on this:\n{{script.output}}' },
  };
  const create = async (server: ReturnType<typeof app>, body: unknown = scripted) =>
    ((await (await apiRequest(server, '/api/v1/automations', json(body))).json()) as any).automation;
  const waitForLog = async (server: ReturnType<typeof app>, id: string) => {
    for (let i = 0; i < 100; i += 1) {
      const rows = ((await (await apiRequest(server, `/api/v1/automation-log?automationId=${id}`)).json()) as any).records ?? [];
      if (rows.length) return rows;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('no log row');
  };

  it('refuses a prepare script on a poll and a script placeholder without one', async () => {
    const server = app();
    const poll = await apiRequest(server, '/api/v1/automations', json({ ...scripted, kind: 'github', schedule: undefined, events: ['issue.opened'], intervalSeconds: 300 }));
    expect(poll.status).toBe(400);
    const bare = await apiRequest(server, '/api/v1/automations', json({ ...scripted, prepare: undefined }));
    expect(bare.status).toBe(400);
    expect(((await bare.json()) as any).error).toContain('{{script.output}}');
  });

  it('refuses scripts from a hosted cockpit', async () => {
    process.env.CEZ_REMOTE = '1';
    const refused = await apiRequest(app(), '/api/v1/automations', json(scripted));
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as any).error).toContain('local cockpit');
    const tried = await apiRequest(app(), '/api/v1/automations/prepare/try', json({ prepare: { run: 'echo hi' } }));
    expect(tried.status).toBe(409);
  });

  it('pins script files on enable, refuses an agent enabling, and pauses on an agent edit', async () => {
    const server = app();
    const created = await create(server);
    expect(created.enabled).toBe(false);
    const byAgent = await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST', headers: { 'x-cez-agent': 'task' } });
    expect(byAgent.status).toBe(409);

    const enabled = await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST' });
    expect(enabled.status).toBe(200);
    const pinned = ((await (await apiRequest(server, `/api/v1/automations/${created.id}`)).json()) as any).automation;
    expect(pinned.prepare.pins).toEqual([{ path: 'scripts/check.sh', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);

    // A rename keeps the approved pins.
    const { prepare: _, ...rest } = scripted;
    const renamed = await apiRequest(server, `/api/v1/automations/${created.id}`, json({ ...rest, prepare: scripted.prepare, name: 'Renamed', enabled: true, expectedRevision: pinned.revision }, 'PUT'));
    expect(renamed.status).toBe(200);
    const kept = ((await renamed.json()) as any).automation;
    expect(kept.prepare.pins).toEqual(pinned.prepare.pins);

    const edited = await apiRequest(server, `/api/v1/automations/${created.id}`, json({ ...rest, prepare: { run: 'echo changed' }, enabled: true, expectedRevision: kept.revision }, 'PUT', { 'x-cez-agent': 'task' }));
    expect(edited.status).toBe(200);
    expect(((await edited.json()) as any).automation).toMatchObject({ enabled: false });
  });

  it('shows the files before approval and hides receipt Retry while an edited script awaits approval', async () => {
    const server = app();
    const saved = await create(server, { ...scripted, enable: true, prepare: { run: 'exit 2', agentWhen: 'never' } });
    const route = `/api/v1/automations/${saved.id}`;
    const logPath = `/api/v1/automation-log?automationId=${saved.id}`;
    expect((await apiRequest(server, `${route}/run`, { method: 'POST' })).status).toBe(202);
    const [run] = await waitForLog(server, saved.id);
    expect(run).toMatchObject({ result: 'failed', receiptId: expect.any(String) });
    const retry = `/api/v1/automation-log/${run.receiptId}/retry`;
    expect(await (await apiRequest(server, logPath)).json()).toMatchObject({ retryableReceiptIds: [run.receiptId] });

    expect((await apiRequest(server, route, json({ ...scripted, enabled: false, expectedRevision: saved.revision }, 'PUT'))).status).toBe(200);
    expect(await (await apiRequest(server, `${route}/script`)).json()).toMatchObject({ files: [{ path: 'scripts/check.sh', content: 'echo found one\n', sha256: expect.any(String), changed: false }] });
    expect((await apiRequest(server, `${route}/run`, { method: 'POST' })).status).toBe(409);
    expect((await apiRequest(server, retry, { method: 'POST' })).status).toBe(409);
    expect(await (await apiRequest(server, logPath)).json()).toMatchObject({ records: [expect.objectContaining({ receiptId: run.receiptId })], retryableReceiptIds: [] });

    expect((await apiRequest(server, `${route}/enable`, { method: 'POST' })).status).toBe(200);
    expect(await (await apiRequest(server, logPath)).json()).toMatchObject({ retryableReceiptIds: [run.receiptId] });
  });

  it('shows the current script contents beside the approved hash', async () => {
    const server = app();
    const created = await create(server, { ...scripted, enable: true });
    writeFileSync(join(root, 'scripts/check.sh'), 'echo something else\n');
    const files = ((await (await apiRequest(server, `/api/v1/automations/${created.id}/script`)).json()) as any).files;
    expect(files[0]).toMatchObject({ path: 'scripts/check.sh', content: 'echo something else\n', changed: true });
  });

  it('rejects approval if a reviewed file changed and accepts the refreshed hashes', async () => {
    const server = app();
    const { id, revision } = await create(server);
    const route = `/api/v1/automations/${id}`;
    const review = async () => {
      const { files } = (await (await apiRequest(server, `${route}/script`)).json()) as AutomationScriptFilesResponse;
      return { revision, pins: files.map(({ path, sha256 }) => ({ path, sha256 })) };
    };
    const scriptReview = await review();
    expect(scriptReview.pins).toEqual([{ path: 'scripts/check.sh', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    writeFileSync(join(root, 'scripts/check.sh'), 'echo revised sample\n');

    const rejected = await apiRequest(server, `${route}/enable`, json({ scriptReview }));
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: expect.stringMatching(/review the current script/i) });
    const { automation } = await (await apiRequest(server, route)).json() as any;
    expect(automation).toMatchObject({ revision, enabled: false });
    expect(automation.prepare.pins).toBeUndefined();

    const freshReview = await review();
    expect(freshReview.pins).not.toEqual(scriptReview.pins);
    const approved = await apiRequest(server, `${route}/enable`, json({ scriptReview: freshReview }));
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ automation: { enabled: true, prepare: { pins: freshReview.pins } } });
  });

  it('refuses a stale Classic enable when an agent schedule was converted to a script', async () => {
    const server = app();
    const { id, revision } = await create(server, { ...scripted, prepare: undefined, task: { prompt: 'Summarize sample results.' } });
    const route = `/api/v1/automations/${id}`;
    const edited = await apiRequest(server, route, json({ ...scripted, enabled: false, expectedRevision: revision }, 'PUT'));
    expect(edited.status).toBe(200);
    const stale = await apiRequest(server, `${route}/enable`, json({ expectedRevision: revision }));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: expect.stringMatching(/reload it before enabling/i) });
    expect(await (await apiRequest(server, route)).json()).toMatchObject({ automation: { enabled: false, revision: revision + 1 } });
  });

  it('runs a script by hand in the background and logs nothing to do', async () => {
    const server = app();
    const created = await create(server, { ...scripted, prepare: { run: 'true' } });
    const unapproved = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect(unapproved.status).toBe(409);
    expect((await apiRequest(server, `/api/v1/automations/${created.id}/enable`, { method: 'POST' })).status).toBe(200);
    expect((await apiRequest(server, `/api/v1/automations/${created.id}/pause`, { method: 'POST' })).status).toBe(200);
    const run = await apiRequest(server, `/api/v1/automations/${created.id}/run`, { method: 'POST' });
    expect(run.status).toBe(202);
    expect(await run.json()).toEqual({ preparing: true });
    const rows = await waitForLog(server, created.id);
    expect(rows[0]).toMatchObject({ result: 'nothing-to-do', script: { verdict: 'nothing', agentStarted: false } });
  });

  it('approval lifts a script-change pause until the script changes again', async () => {
    const server = app();
    const created = await create(server, { ...scripted, enable: true, prepare: { run: 'bash scripts/check.sh', agentWhen: 'never' } });
    const route = `/api/v1/automations/${created.id}`;
    const read = async () => (await (await apiRequest(server, route)).json()) as any;
    const logs = async () => ((await (await apiRequest(server, `/api/v1/automation-log?automationId=${created.id}`)).json()) as any).records as any[];
    const runAndWait = async (count: number) => {
      expect((await apiRequest(server, `${route}/run`, { method: 'POST' })).status).toBe(202);
      for (let i = 0; i < 100 && (await logs()).length < count; i += 1) await new Promise(resolve => setTimeout(resolve, 50));
      return (await logs())[0];
    };

    writeFileSync(join(root, 'scripts/check.sh'), 'echo first edit\n');
    expect(await runAndWait(1)).toMatchObject({ result: 'failed', reason: expect.stringContaining('scripts/check.sh changed since') });
    expect(await read()).toMatchObject({ automation: { enabled: false }, state: { scriptChange: { path: 'scripts/check.sh' } } });

    // Approving the current file clears the pause, and the next run goes ahead.
    expect((await apiRequest(server, `${route}/enable`, { method: 'POST' })).status).toBe(200);
    expect((await read()).state?.scriptChange).toBeUndefined();
    expect(await runAndWait(2)).toMatchObject({ result: 'script-ok' });

    // A second change pauses again; the first pause stays in the history.
    writeFileSync(join(root, 'scripts/check.sh'), 'echo second edit\n');
    expect(await runAndWait(3)).toMatchObject({ result: 'failed', reason: expect.stringContaining('changed since') });
    expect(await read()).toMatchObject({ automation: { enabled: false }, state: { scriptChange: { path: 'scripts/check.sh' } } });
    expect((await logs()).filter(row => row.result === 'failed')).toHaveLength(2);
  });

  it('refuses to try a command from a task or manager', async () => {
    const server = app();
    for (const agent of ['task', 'manager']) {
      const response = await apiRequest(server, '/api/v1/automations/prepare/try', json({ prepare: { run: 'true' } }, 'POST', { 'x-cez-agent': agent }));
      expect(response.status).toBe(409);
    }
  });

  it('tries a script and renders the prompt the agent would get', async () => {
    const response = await apiRequest(app(), '/api/v1/automations/prepare/try', json({ prepare: { run: 'echo two findings' }, prompt: 'Fix:\n{{script.output}}' }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body).toMatchObject({ verdict: 'work', agentStarts: true, exitCode: 0, stdout: 'two findings\n' });
    expect(body.prompt).toContain('Fix:\ntwo findings');
    const empty = (await (await apiRequest(app(), '/api/v1/automations/prepare/try', json({ prepare: { run: 'true' } }))).json()) as any;
    expect(empty).toMatchObject({ verdict: 'nothing', agentStarts: false });
  });

  it('previews a long output the way a launch saves it, never as an unsaved copy', async () => {
    const response = await apiRequest(app(), '/api/v1/automations/prepare/try', json({ prepare: { run: 'seq 1 4000' }, prompt: 'Fix:\n{{script.output}}' }));
    const body = (await response.json()) as any;
    expect(body.prompt).toContain('SHORTENED');
    expect(body.prompt).toContain('script-output.txt');
    expect(body.prompt).not.toContain('could not be saved');
  });

  it('uses the saved identity and checkpoints with a disposable copy of scratch state for Try it', async () => {
    const server = app();
    const saved = await create(server);
    const dataDir = join(root, '.ai/cezar');
    const lastRunAt = '2026-09-10T00:00:00.000Z';
    const lastWorkAt = '2026-09-09T00:00:00.000Z';
    AutomationStore.open(dataDir).setState(saved.id, () => ({ lastRunAt, lastWorkAt }));
    const scratch = prepareStatePath(dataDir, saved.id);
    mkdirSync(scratch, { recursive: true });
    writeFileSync(join(scratch, 'fixture'), 'cached input');
    const run = 'printf "%s|%s|%s|%s|" "$CEZ_AUTOMATION_ID" "$CEZ_AUTOMATION_NAME" "$CEZ_LAST_RUN_AT" "$CEZ_LAST_WORK_AT"; cat "$CEZ_STATE_DIR/fixture"; printf "preview input" > "$CEZ_STATE_DIR/fixture"';
    const result = await apiRequest(server, '/api/v1/automations/prepare/try', json({ automationId: saved.id, prepare: { run } }));
    expect(await result.json()).toMatchObject({ stdout: `${saved.id}|Nightly check|${lastRunAt}|${lastWorkAt}|cached input` });
    expect(readFileSync(join(scratch, 'fixture'), 'utf8')).toBe('cached input');
    expect(AutomationStore.open(dataDir).logs({ automationId: saved.id })).toEqual([]);
  });

  it('refuses oversized scratch copies and removes the temporary preview', async () => {
    const server = app();
    const saved = await create(server);
    const dataDir = join(root, '.ai/cezar');
    const scratch = prepareStatePath(dataDir, saved.id);
    mkdirSync(scratch, { recursive: true });
    const file = join(scratch, 'large-fixture');
    writeFileSync(file, '');
    truncateSync(file, 32 * 1024 ** 2 + 1);
    const response = await apiRequest(server, '/api/v1/automations/prepare/try', json({
      automationId: saved.id, prepare: { run: 'touch preview-started' },
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('copy limit is 32 MiB') });
    expect(existsSync(join(root, 'preview-started'))).toBe(false);
    expect(readdirSync(join(dataDir, 'automation-state'))).toEqual([saved.id]);
    expect(AutomationStore.open(dataDir).preparingRun(saved.id)).toBeUndefined();
  });

  const longScript = { ...scripted, enable: true, prepare: { run: 'printf "%s" "$$" > "$CEZ_STATE_DIR/pid"; exec sleep 30' } };
  const scriptPid = async (id: string) => {
    const path = join(prepareStatePath(join(root, '.ai/cezar'), id), 'pid');
    return vi.waitFor(() => {
      const pid = Number(readFileSync(path, 'utf8'));
      expect(pid).toBeGreaterThan(1);
      return pid;
    }, { timeout: 4_000 });
  };
  const expectStopped = (pid: number) => {
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  };

  it('refuses Try it while a round is preparing and prevents Run now during a saved preview', async () => {
    const server = app();
    const saved = await create(server, { ...scripted, enable: true });
    const dataDir = join(root, '.ai/cezar');
    const automationStore = AutomationStore.open(dataDir);
    const lease = automationStore.acquirePrepareLease(saved.id, { occurrenceAt: new Date().toISOString(), trigger: 'schedule' })!;
    const tryPath = '/api/v1/automations/prepare/try';
    const runPath = `/api/v1/automations/${saved.id}/run`;
    try {
      const refused = await apiRequest(server, tryPath, json({ automationId: saved.id, prepare: { run: 'true' } }));
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: expect.stringContaining('already preparing') });
    } finally { lease.release(); }
    const preview = apiRequest(server, tryPath, json({ automationId: saved.id, prepare: { run: 'printf "%s" "$$" > preview.pid; exec sleep 30' } }));
    try {
      await vi.waitFor(() => expect(existsSync(join(root, 'preview.pid'))).toBe(true), { timeout: 4_000 });
      expect(automationStore.preparingRun(saved.id)?.status).toBe('previewing');
      expect((await apiRequest(server, runPath, { method: 'POST' })).status).toBe(409);
    } finally {
      lifecycle.abort(dataDir, saved.id);
      expect((await preview).status).toBe(409);
    }
    expect(automationStore.preparingRun(saved.id)).toBeUndefined();
  });

  it('keeps a preparing round alive through a rename and report-link edit', async () => {
    const server = app();
    const prepare = { run: 'printf "%s" "$$" > "$CEZ_STATE_DIR/pid"; while [ ! -f "$CEZ_STATE_DIR/ready" ]; do sleep 0.05; done' };
    const saved = await create(server, { ...scripted, prepare, enable: true });
    const path = `/api/v1/automations/${saved.id}`;
    expect((await apiRequest(server, `${path}/run`, { method: 'POST' })).status).toBe(202);
    await scriptPid(saved.id);
    const rename = await apiRequest(server, path, json({
      ...scripted, name: 'Renamed audit', prepare, enabled: true, expectedRevision: saved.revision,
    }, 'PUT'));
    expect(rename.status).toBe(200);
    AutomationStore.open(join(root, '.ai/cezar')).setReport(saved.id, { managerId: 'fixture-manager', mode: 'post-result' });
    writeFileSync(join(prepareStatePath(join(root, '.ai/cezar'), saved.id), 'ready'), '');
    expect((await waitForLog(server, saved.id))[0]).toMatchObject({ result: 'nothing-to-do', revision: saved.revision + 1 });
  });

  it.each([
    ['agent prompt', { task: { prompt: 'Summarize the synthetic findings.' } }],
    ['time zone', { timeZone: 'Asia/Tokyo' }],
  ] as const)('stops a preparing round when its %s changes', async (_field, patch) => {
    const server = app();
    const saved = await create(server, longScript);
    const path = `/api/v1/automations/${saved.id}`;
    expect((await apiRequest(server, `${path}/run`, { method: 'POST' })).status).toBe(202);
    const pid = await scriptPid(saved.id);
    const updated = await apiRequest(server, path, json({
      ...scripted, prepare: longScript.prepare, ...patch, enabled: true, expectedRevision: saved.revision,
    }, 'PUT'));
    expect(updated.status).toBe(200);
    expect((await waitForLog(server, saved.id))[0]).toMatchObject({ result: 'skipped', reason: expect.stringContaining('stopped') });
    expectStopped(pid);
  });

  it.each(['pause', 'peer-pause', 'delete'] as const)('stops an in-flight script on %s and clears scratch state on delete', async (action) => {
    const server = app();
    const saved = await create(server, longScript);
    const path = `/api/v1/automations/${saved.id}`;
    expect((await apiRequest(server, `${path}/run`, { method: 'POST' })).status).toBe(202);
    const pid = await scriptPid(saved.id);
    const target = action === 'peer-pause' ? app(new PrepareLifecycle()) : server;
    if (action === 'delete') {
      expect((await apiRequest(target, path, { method: 'DELETE' })).status).toBe(204);
    } else {
      expect((await apiRequest(target, `${path}/pause`, { method: 'POST' })).status).toBe(200);
    }
    expect((await waitForLog(server, saved.id))[0]).toMatchObject({ result: 'skipped', reason: expect.stringContaining('stopped') });
    expectStopped(pid);
    if (action === 'delete') expect(existsSync(prepareStatePath(join(root, '.ai/cezar'), saved.id))).toBe(false);
  });

  it('drains an in-flight script during server shutdown and offers retry after restart', async () => {
    const manager = { lifecycle: { shutdown: async () => {} }, dispose: () => {} } as unknown as RunManager;
    const server = startServer({ repoRoot: root, store, manager, version: 'test', prepareLifecycle: lifecycle, bindHost: '127.0.0.1' }, 0);
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected an HTTP listener');
      const base = `http://127.0.0.1:${address.port}/api/v1/automations`;
      const response = await fetch(base, json({ ...longScript, prepare: {
        run: 'if [ -e "$CEZ_STATE_DIR/pid" ]; then exit 0; fi; printf "%s" "$$" > "$CEZ_STATE_DIR/pid"; exec sleep 30',
      } }));
      expect(response.status).toBe(201);
      const { automation } = await response.json() as { automation: { id: string } };
      expect((await fetch(`${base}/${automation.id}/run`, { method: 'POST' })).status).toBe(202);
      const pid = await scriptPid(automation.id);
      await server.shutdownLifecycle();
      expectStopped(pid);
      const restarted = app(new PrepareLifecycle());
      const logPath = `/api/v1/automation-log?automationId=${automation.id}`;
      const log = await (await apiRequest(restarted, logPath)).json() as { records: { receiptId: string; reason: string }[]; retryableReceiptIds: string[] };
      expect(log.records[0]?.reason).toContain('Retry this round');
      const receiptId = log.records[0]!.receiptId;
      expect(log.retryableReceiptIds).toEqual([receiptId]);
      expect((await apiRequest(restarted, `/api/v1/automation-log/${receiptId}/retry`, { method: 'POST' })).status).toBe(202);
      await vi.waitFor(async () => {
        const reply = await (await apiRequest(restarted, logPath)).json();
        expect(reply).toMatchObject({ records: [expect.objectContaining({ result: 'nothing-to-do' }), expect.objectContaining({ result: 'skipped' })], retryableReceiptIds: [] });
      }, { timeout: 4_000 });
    } finally { await server.shutdownLifecycle(); }
  });

  it('sweeps an abandoned prepare tree at boot while automations are off', async () => {
    process.env.CEZ_AUTOMATIONS = '0';
    const dir = join(root, '.ai/cezar/automation-worktrees/prep-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}.owner`, JSON.stringify({ pid: 2_147_483_647 }));
    const server = startServer({ repoRoot: root, store, manager: {} as RunManager, version: 'test', bindHost: '127.0.0.1' }, 0);
    try {
      await once(server, 'listening');
      await vi.waitFor(() => expect(existsSync(dir)).toBe(false), { timeout: 4_000 });
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });

  it('sweeps abandoned preview copies at boot and keeps live preview scratch', async () => {
    process.env.CEZ_AUTOMATIONS = '0';
    const dataDir = join(root, '.ai/cezar');
    const abandoned = prepareStatePath(dataDir, 'try-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    const legacy = prepareStatePath(dataDir, 'try-bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee');
    const live = prepareStatePath(dataDir, 'try-cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee');
    const saved = prepareStatePath(dataDir, 'saved-audit');
    for (const dir of [abandoned, legacy, live, saved]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'fixture'), 'cached input');
    }
    writeFileSync(`${abandoned}.owner`, JSON.stringify({ pid: 2_147_483_647 }));
    writeFileSync(`${live}.owner`, JSON.stringify({ pid: process.pid }));
    utimesSync(legacy, 1, 1);
    const server = startServer({ repoRoot: root, store, manager: {} as RunManager, version: 'test', bindHost: '127.0.0.1' }, 0);
    try {
      await once(server, 'listening');
      await vi.waitFor(() => {
        expect(existsSync(abandoned)).toBe(false);
        expect(existsSync(`${abandoned}.owner`)).toBe(false);
        expect(existsSync(legacy)).toBe(false);
      }, { timeout: 4_000 });
      expect(readFileSync(join(live, 'fixture'), 'utf8')).toBe('cached input');
      expect(readFileSync(join(saved, 'fixture'), 'utf8')).toBe('cached input');
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });
});
