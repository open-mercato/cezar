import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AutomationConversionProposal } from '@open-mercato/cezar-contract';
import { AutomationConversionStore } from '../automations/conversion-store.ts';
import { PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

// The Cost card's script view and "Run script" for a converter's proposal.
describe('automation API — proposal script', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let lifecycle: PrepareLifecycle;
  const saved = { automations: process.env.CEZ_AUTOMATIONS, remote: process.env.CEZ_REMOTE };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const SCRIPT = '.ai/cezar/scripts/sample-gate.sh';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cezar-proposal-script-'));
    home = mkdtempSync(join(tmpdir(), 'cezar-proposal-script-home-'));
    process.env.CEZ_HOME = home;
    delete process.env.CEZ_AUTOMATIONS;
    delete process.env.CEZ_REMOTE;
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'Test');
    writeFileSync(join(root, 'README.md'), 'sample\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    // The converter's branch carries the script and the helper it sources.
    git('checkout', '-qb', 'cez/sample-converter');
    mkdirSync(join(root, '.ai/cezar/scripts/lib'), { recursive: true });
    writeFileSync(join(root, SCRIPT), '. "$(dirname "$0")/lib/out.sh"\nsay \'[{"key":"one"}]\'\n');
    writeFileSync(join(root, '.ai/cezar/scripts/lib/out.sh'), 'say() { printf "%s\\n" "$1"; }\n');
    git('add', '-f', '.ai/cezar/scripts');
    git('commit', '-qm', 'script');
    git('checkout', '-q', 'main');
    rmSync(join(root, '.ai/cezar/scripts'), { recursive: true, force: true });
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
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

  const app = () => createApp({ repoRoot: root, store, manager: {} as RunManager, version: 'test', prepareLifecycle: lifecycle });
  const post = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const withProposal = async (server: ReturnType<typeof app>) => {
    const created = await apiRequest(server, '/api/v1/automations', post({
      name: 'Sample routine', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
      task: { prompt: 'Look at the sample items.' },
    }));
    const automation = ((await created.json()) as any).automation;
    const proposal: AutomationConversionProposal = {
      automationId: automation.id, baseRevision: automation.revision, choice: 'gate', summary: 'A sample gate.',
      change: { prepare: { run: `bash ${SCRIPT}`, output: 'json' }, prompt: 'Handle:\n{{script.output}}' },
      scriptFiles: [{ path: SCRIPT, branch: 'cez/sample-converter' }],
      replay: [], estimate: { tokensPerOccurrenceNow: 10, tokensPerOccurrenceAfter: [1, 2], agentRunsPerWeekAfter: 1, confidence: 'low' },
      risks: [], sideEffects: false, converterRunId: 'sample-run', createdAt: new Date().toISOString(),
    };
    new AutomationConversionStore(join(root, '.ai/cezar')).setProposal(proposal);
    return automation.id as string;
  };

  it('shows the files the command runs and sources, from the converter branch before they land', async () => {
    const server = app();
    const id = await withProposal(server);
    const res = await apiRequest(server, `/api/v1/automations/${id}/proposal/script`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ source: 'branch', branch: 'cez/sample-converter', runsIn: 'checkout', command: `bash ${SCRIPT}` });
    expect(body.files.map((f: any) => [f.path, f.calledBy])).toEqual([
      [SCRIPT, undefined],
      ['.ai/cezar/scripts/lib/out.sh', SCRIPT],
    ]);
    expect(body.files[0].content).toContain('say ');
  });

  it('runs the proposal script once in a checkout of the converter branch, and starts nothing', async () => {
    const server = app();
    const id = await withProposal(server);
    const res = await apiRequest(server, `/api/v1/automations/${id}/proposal/try`, post({}));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ verdict: 'work', agentStarts: true, exitCode: 0 });
    expect(JSON.parse(body.stdout)).toEqual([{ key: 'one' }]);
    expect(body.prompt).toContain('Handle:');
    expect(existsSync(join(root, SCRIPT))).toBe(false);
    expect(store.listRuns()).toHaveLength(0);
  });

  it('reads and runs a landed script from the project itself', async () => {
    const server = app();
    const id = await withProposal(server);
    git('checkout', '-q', 'cez/sample-converter', '--', '.ai/cezar/scripts');
    const body = (await (await apiRequest(server, `/api/v1/automations/${id}/proposal/script`)).json()) as any;
    expect(body).toMatchObject({ source: 'project', runsIn: 'project', cwd: root });
    expect(body.files).toHaveLength(2);
  });

  it('refuses a hosted cockpit, an agent run and a routine without a script proposal', async () => {
    const server = app();
    const id = await withProposal(server);
    const byAgent = await apiRequest(server, `/api/v1/automations/${id}/proposal/try`, post({}, { 'x-cez-agent': 'task' }));
    expect(byAgent.status).toBe(409);
    const none = await apiRequest(server, '/api/v1/automations/missing/proposal/script');
    expect(none.status).toBe(404);
    process.env.CEZ_REMOTE = '1';
    expect((await apiRequest(app(), `/api/v1/automations/${id}/proposal/script`)).status).toBe(409);
    expect((await apiRequest(app(), `/api/v1/automations/${id}/proposal/try`, post({}))).status).toBe(409);
  });
});
