import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { automationProposalScriptResponseSchema, prepareTryResponseSchema, PROPOSAL_SCRIPT_CHANGED, unsafePrepareEnvName, type AutomationConversionProposal } from '@open-mercato/cezar-contract';
import { AutomationConversionStore } from '../automations/conversion-store.ts';
import { PrepareLifecycle } from '../automations/prepare-lifecycle.ts';
import { resolveCommit } from '../automations/prepare.ts';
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
  const withProposal = async (server: ReturnType<typeof app>, change: Partial<AutomationConversionProposal> = {}) => {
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
      ...change,
    };
    new AutomationConversionStore(join(root, '.ai/cezar')).setProposal(proposal);
    return automation.id as string;
  };
  // Every answer is checked against the contract, so the route can never send a wider or narrower shape.
  const view = async (server: ReturnType<typeof app>, id: string) =>
    automationProposalScriptResponseSchema.strict().parse(await (await apiRequest(server, `/api/v1/automations/${id}/proposal/script`)).json()) as any;
  const tryIt = async (server: ReturnType<typeof app>, id: string, body: Record<string, unknown> = {}) =>
    apiRequest(server, `/api/v1/automations/${id}/proposal/try`, post({ version: (await view(server, id)).version, ...body }));
  const gateRun = (run: string, extra: Partial<NonNullable<AutomationConversionProposal['change']>['prepare']> = {}) =>
    ({ change: { prepare: { run, output: 'json' as const, ...extra }, prompt: 'Handle:\n{{script.output}}' } });

  it('shows the files the command runs and sources, from the converter branch before they land', async () => {
    const server = app();
    const id = await withProposal(server);
    const res = await apiRequest(server, `/api/v1/automations/${id}/proposal/script`);
    expect(res.status).toBe(200);
    const body = automationProposalScriptResponseSchema.strict().parse(await res.json());
    expect(body).toMatchObject({ source: 'branch', branch: 'cez/sample-converter', runsIn: 'checkout', command: `bash ${SCRIPT}` });
    expect(body.files.map((f: any) => [f.path, f.calledBy])).toEqual([
      [SCRIPT, undefined],
      ['.ai/cezar/scripts/lib/out.sh', SCRIPT],
    ]);
    expect(body.files[0]?.content).toContain('say ');
  });

  it('runs the proposal script once in a checkout of the converter branch, and starts nothing', async () => {
    const server = app();
    const id = await withProposal(server);
    const res = await tryIt(server, id);
    expect(res.status).toBe(200);
    const body = prepareTryResponseSchema.strict().parse(await res.json());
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
    const byAgent = await apiRequest(server, `/api/v1/automations/${id}/proposal/try`, post({ version: 'any' }, { 'x-cez-agent': 'task' }));
    expect(byAgent.status).toBe(409);
    const none = await apiRequest(server, '/api/v1/automations/missing/proposal/script');
    expect(none.status).toBe(404);
    process.env.CEZ_REMOTE = '1';
    expect((await apiRequest(app(), `/api/v1/automations/${id}/proposal/script`)).status).toBe(409);
    expect((await apiRequest(app(), `/api/v1/automations/${id}/proposal/try`, post({ version: 'any' }))).status).toBe(409);
  });
  it('passes CEZ_REPLAY=1 only when the try asks for it', async () => {
    const server = app();
    const id = await withProposal(server, { ...gateRun(`printf '[{"key":"%s"}]' "\${CEZ_REPLAY:-unset}"`), scriptFiles: undefined });
    const quiet = (await (await tryIt(server, id)).json()) as any;
    expect(JSON.parse(quiet.stdout)).toEqual([{ key: 'unset' }]);
    const replayed = (await (await tryIt(server, id, { replay: true })).json()) as any;
    expect(JSON.parse(replayed.stdout)).toEqual([{ key: '1' }]);
  });

  it('uses the converter branch when a file it calls differs from the project, and runs that version', async () => {
    const server = app();
    const id = await withProposal(server);
    // Both files are on main, but the helper there prints something else.
    git('checkout', '-q', 'cez/sample-converter', '--', '.ai/cezar/scripts');
    writeFileSync(join(root, '.ai/cezar/scripts/lib/out.sh'), 'say() { printf "%s\\n" "[]"; }\n');
    const body = await view(server, id);
    expect(body).toMatchObject({ source: 'branch', runsIn: 'checkout' });
    expect(body.files.find((f: any) => f.path.endsWith('out.sh')).content).toContain('"$1"');
    const ran = (await (await tryIt(server, id)).json()) as any;
    expect(JSON.parse(ran.stdout)).toEqual([{ key: 'one' }]);
  });

  it('shows and runs main\'s copy when main changed a file after the converter branch forked', async () => {
    const server = app();
    const id = await withProposal(server);
    git('merge', '-q', '--no-ff', '-m', 'land', 'cez/sample-converter');
    // Main moves on: its helper wraps the output. The branch then changes only the script.
    writeFileSync(join(root, '.ai/cezar/scripts/lib/out.sh'), 'say() { printf \'{"items":%s}\\n\' "$1"; }\n');
    git('commit', '-qam', 'main edit');
    git('checkout', '-q', 'cez/sample-converter');
    writeFileSync(join(root, SCRIPT), '. "$(dirname "$0")/lib/out.sh"\nsay \'[{"key":"two"}]\'\n');
    git('commit', '-qam', 'branch edit');
    git('checkout', '-q', 'main');
    const body = await view(server, id);
    expect(body).toMatchObject({ source: 'branch', base: 'main', runsIn: 'checkout' });
    expect(body.files.find((f: any) => f.path.endsWith('out.sh')).content).toContain('items');
    expect(body.files.find((f: any) => f.path === SCRIPT).content).toContain('two');
    const ran = (await (await tryIt(server, id)).json()) as any;
    expect(JSON.parse(ran.stdout)).toEqual({ items: [{ key: 'two' }] });
    // With no branch change left, main's copy is all there is.
    git('checkout', '-q', 'cez/sample-converter');
    git('reset', '-q', '--hard', 'HEAD~1');
    git('checkout', '-q', 'main');
    const landed = await view(server, id);
    expect(landed).toMatchObject({ source: 'project', runsIn: 'project' });
    expect(landed.files.find((f: any) => f.path.endsWith('out.sh')).content).toContain('items');
  });

  it('shows and runs the base commit, not uncommitted project edits, under the branch\'s changes', async () => {
    const server = app();
    const id = await withProposal(server);
    git('merge', '-q', '--no-ff', '-m', 'land', 'cez/sample-converter');
    git('checkout', '-q', 'cez/sample-converter');
    writeFileSync(join(root, SCRIPT), '. "$(dirname "$0")/lib/out.sh"\nsay \'[{"key":"two"}]\'\n');
    git('commit', '-qam', 'branch edit');
    git('checkout', '-q', 'main');
    writeFileSync(join(root, '.ai/cezar/scripts/lib/out.sh'), 'say() { printf "%s\\n" "[]"; }\n');
    const body = await view(server, id);
    expect(body).toMatchObject({ source: 'branch', base: 'main' });
    expect(body.files.find((f: any) => f.path.endsWith('out.sh')).content).toContain('"$1"');
    const ran = (await (await tryIt(server, id)).json()) as any;
    expect(JSON.parse(ran.stdout)).toEqual([{ key: 'two' }]);
  });

  it('shows and runs main\'s copy of a helper only the branch\'s script sources', async () => {
    const server = app();
    const id = await withProposal(server);
    const EXTRA = '.ai/cezar/scripts/extra.sh';
    mkdirSync(join(root, '.ai/cezar/scripts'), { recursive: true });
    writeFileSync(join(root, EXTRA), 'say() { printf "%s\\n" "[{\\"from\\":\\"old\\"}]"; }\n');
    git('add', '-f', EXTRA);
    git('commit', '-qm', 'extra');
    git('checkout', '-q', 'cez/sample-converter');
    git('merge', '-q', '--no-edit', 'main');
    writeFileSync(join(root, SCRIPT), '. "$(dirname "$0")/extra.sh"\nsay x\n');
    git('commit', '-qam', 'use extra');
    git('checkout', '-q', 'main');
    writeFileSync(join(root, EXTRA), 'say() { printf "%s\\n" "[{\\"from\\":\\"new\\"}]"; }\n');
    git('commit', '-qam', 'extra edit');
    const body = await view(server, id);
    expect(body.files.find((f: any) => f.path === EXTRA).content).toContain('new');
    const ran = (await (await tryIt(server, id)).json()) as any;
    expect(JSON.parse(ran.stdout)).toEqual([{ from: 'new' }]);
  });

  it('shows and runs the whole branch when it shares no history with the base', async () => {
    const server = app();
    git('checkout', '-q', 'cez/sample-converter', '--', '.ai/cezar/scripts');
    writeFileSync(join(root, '.ai/cezar/scripts/lib/out.sh'), 'say() { printf "%s\\n" "[]"; }\n');
    git('add', '-f', '.ai/cezar/scripts');
    git('commit', '-qm', 'main copy');
    git('checkout', '-q', '--orphan', 'cez/orphan-converter');
    writeFileSync(join(root, '.ai/cezar/scripts/lib/out.sh'), 'say() { printf "%s\\n" "[{\\"from\\":\\"orphan\\"}]"; }\n');
    git('add', '-f', '.ai/cezar/scripts');
    git('commit', '-qm', 'orphan');
    git('checkout', '-q', '-f', 'main');
    const id = await withProposal(server, { scriptFiles: [{ path: SCRIPT, branch: 'cez/orphan-converter' }] });
    const body = await view(server, id);
    expect(body).toMatchObject({ source: 'branch', branch: 'cez/orphan-converter' });
    expect(body.base).toBeUndefined();
    expect(body.files.find((f: any) => f.path.endsWith('out.sh')).content).toContain('orphan');
    const ran = (await (await tryIt(server, id)).json()) as any;
    expect(JSON.parse(ran.stdout)).toEqual([{ from: 'orphan' }]);
  });

  it('shows a landed helper a new branch script sources, as the try runs it', async () => {
    const server = app();
    git('checkout', '-q', 'cez/sample-converter', '--', '.ai/cezar/scripts/lib/out.sh');
    git('commit', '-qm', 'helper on main');
    git('branch', '-qf', 'cez/sample-converter', 'main');
    git('checkout', '-q', 'cez/sample-converter');
    mkdirSync(join(root, '.ai/cezar/scripts'), { recursive: true });
    writeFileSync(join(root, SCRIPT), '. "$(dirname "$0")/lib/out.sh"\nsay \'[{"key":"new"}]\'\n');
    git('add', '-f', SCRIPT);
    git('commit', '-qm', 'new script');
    git('checkout', '-q', 'main');
    const id = await withProposal(server);
    const body = await view(server, id);
    expect(body).toMatchObject({ source: 'branch', base: 'main' });
    expect(body.files.map((f: any) => f.path)).toEqual([SCRIPT, '.ai/cezar/scripts/lib/out.sh']);
    const ran = (await (await tryIt(server, id)).json()) as any;
    expect(JSON.parse(ran.stdout)).toEqual([{ key: 'new' }]);
  });

  it('keeps a file main deleted out of the view when the branch never touched it', async () => {
    const server = app();
    const id = await withProposal(server);
    git('merge', '-q', '--no-ff', '-m', 'land', 'cez/sample-converter');
    git('rm', '-q', '.ai/cezar/scripts/lib/out.sh');
    git('commit', '-qm', 'drop helper');
    const body = await view(server, id);
    expect(body).toMatchObject({ source: 'project', runsIn: 'project' });
    expect(body.files.map((f: any) => f.path)).toEqual([SCRIPT]);
  });

  it('finds the converter branch through its run record', async () => {
    const server = app();
    const run = store.createRun({ title: 'Sample converter', workflow: 'quick-task', task: 'convert', steps: [] });
    store.updateRun(run.id, { branch: 'cez/sample-converter' });
    const id = await withProposal(server, { scriptFiles: undefined, converterRunId: run.id });
    expect(await view(server, id)).toMatchObject({ source: 'branch', branch: 'cez/sample-converter' });
  });

  it('reads and runs a worktree script from a checkout of the base branch, then removes the checkout', async () => {
    const server = app();
    git('checkout', '-q', 'cez/sample-converter', '--', '.ai/cezar/scripts');
    git('commit', '-qm', 'land');
    const id = await withProposal(server, { ...gateRun(`bash ${SCRIPT}`, { cwd: 'worktree' }), scriptFiles: undefined });
    const body = await view(server, id);
    expect(body).toMatchObject({ source: 'project', runsIn: 'checkout', cwd: 'main' });
    expect(body.files).toHaveLength(2);
    const ran = (await (await tryIt(server, id)).json()) as any;
    expect(JSON.parse(ran.stdout)).toEqual([{ key: 'one' }]);
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  });

  it('removes the converter branch checkout after a try', async () => {
    const server = app();
    const id = await withProposal(server);
    expect((await tryIt(server, id)).status).toBe(200);
    expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  });

  it('never shows a file a script reaches outside the repository or inside .git', async () => {
    const server = app();
    const outside = join(root, '..', `outside-${root.split('/').pop()}.sh`);
    writeFileSync(outside, 'echo outside\n');
    try {
      writeFileSync(join(root, 'gate.sh'), `. ../outside-${root.split('/').pop()}.sh\n. .git/config\nsource ./README.md\n`);
      const id = await withProposal(server, { ...gateRun('bash gate.sh'), scriptFiles: undefined });
      expect((await view(server, id)).files.map((f: any) => f.path)).toEqual(['gate.sh', 'README.md']);
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it('finds the script past more than six other words in the command', async () => {
    const server = app();
    const id = await withProposal(server, gateRun(`cd . && true one two three four five six seven && bash ${SCRIPT}`));
    const body = await view(server, id);
    expect(body.files.map((f: any) => f.path)).toContain(SCRIPT);
  });

  it('refuses a try once the proposal or its files changed after they were shown', async () => {
    const server = app();
    const id = await withProposal(server);
    const { version } = await view(server, id);
    const store = new AutomationConversionStore(join(root, '.ai/cezar'));
    store.setProposal({ ...store.getProposal(id)!, createdAt: new Date(Date.now() + 1_000).toISOString() });
    const moved = await apiRequest(server, `/api/v1/automations/${id}/proposal/try`, post({ version }));
    expect(moved.status).toBe(409);
    expect(((await moved.json()) as any).error).toBe(PROPOSAL_SCRIPT_CHANGED);
    const fresh = await view(server, id);
    git('checkout', '-q', 'cez/sample-converter');
    writeFileSync(join(root, SCRIPT), 'echo changed\n');
    git('commit', '-qam', 'edit');
    git('checkout', '-q', 'main');
    expect((await apiRequest(server, `/api/v1/automations/${id}/proposal/try`, post({ version: fresh.version }))).status).toBe(409);
    expect((await apiRequest(server, `/api/v1/automations/${id}/proposal/try`, post({}))).status).toBe(400);
  });

  it('refuses loader and shell-startup env names on the proposal and on a try', async () => {
    const server = app();
    const id = await withProposal(server, gateRun('echo []', { env: { BASH_ENV: '/tmp/x' } }));
    const res = await tryIt(server, id);
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toContain('BASH_ENV');
    expect((await view(server, id)).env).toEqual({ BASH_ENV: '/tmp/x' });
    const automation = (await (await apiRequest(server, `/api/v1/automations/${id}`)).json()) as any;
    for (const name of ['PATH', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'GIT_SSH_COMMAND', 'NODE_OPTIONS', 'XDG_CONFIG_HOME', 'GIT_PAGER', 'npm_config_script_shell', 'JAVA_TOOL_OPTIONS', 'PYTHONSTARTUP', 'PERL5OPT', 'GCONV_PATH']) {
      const put = await apiRequest(server, `/api/v1/automations/${id}/proposal`, { ...post({
        automationId: id, baseRevision: automation.automation?.revision ?? automation.revision, choice: 'gate', summary: 'A sample gate.',
        change: { prepare: { run: 'echo []', output: 'json', env: { [name]: 'x' } } },
        replay: [], estimate: { tokensPerOccurrenceNow: 10, tokensPerOccurrenceAfter: [1, 2], agentRunsPerWeekAfter: 1, confidence: 'low' },
        risks: [], sideEffects: false,
      }), method: 'PUT' });
      expect(put.status, name).toBe(400);
    }
    expect(unsafePrepareEnvName('SAMPLE_LEVEL')).toBe(false);
    for (const name of ['PAGER', '_JAVA_OPTIONS', 'PYTHONHOME', 'PYTHONPATH', 'PERL5LIB', 'RUBYOPT', 'RUSTFLAGS', 'CC', 'CXX', 'MAVEN_OPTS', 'GRADLE_OPTS', 'PHPRC', 'PHP_INI_SCAN_DIR', 'LUA_INIT', 'OPENSSL_CONF', 'DOTNET_STARTUP_HOOKS', 'GLIBC_TUNABLES', 'TCLLIBPATH', 'R_PROFILE_USER', 'PYTHONWARNINGS', 'PERL5DB', 'CONFIG_SITE']) expect(unsafePrepareEnvName(name), name).toBe(true);
    const viaTry = await withProposal(server, gateRun('echo []', { env: { XDG_CONFIG_HOME: '/tmp/x' } }));
    expect((await tryIt(server, viaTry)).status).toBe(400);
    expect(unsafePrepareEnvName('TMPDIR')).toBe(false);
  });

  it('reads and runs from the project when the converter branch is gone or its name is not a plain ref', async () => {
    const server = app();
    for (const branch of ['cez/gone', '--upload-pack=x', 'a b']) {
      const id = await withProposal(server, { scriptFiles: [{ path: SCRIPT, branch }] });
      const body = await view(server, id);
      expect(body, branch).toMatchObject({ source: 'project', runsIn: 'project', files: [] });
    }
    expect(await resolveCommit(root, '--upload-pack=x')).toBeUndefined();
    expect(await resolveCommit(root, 'main;true')).toBeUndefined();
    expect(await resolveCommit(root, 'cez/gone')).toBeUndefined();
    expect(await resolveCommit(root, 'cez/sample-converter')).toMatch(/^[a-f0-9]{40}$/);
  });

  it('shows an inline command with no files and runs it in the project', async () => {
    const server = app();
    const id = await withProposal(server, { ...gateRun('echo \'[{"key":"inline"}]\''), scriptFiles: undefined });
    expect(await view(server, id)).toMatchObject({ source: 'project', runsIn: 'project', cwd: root, files: [] });
    const ran = (await (await tryIt(server, id)).json()) as any;
    expect(JSON.parse(ran.stdout)).toEqual([{ key: 'inline' }]);
  });
});
