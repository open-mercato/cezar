import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CodeHostResponse } from '@open-mercato/cezar-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceAutomationScheduler, type ProjectAutomationHandle } from '../automations/scheduler.ts';
import { AutomationStore } from '../automations/store.ts';
import { workspaceConfigPath } from '../paths.ts';
import { forgeHosts } from '../workspace/forge-hosts.ts';
import { RunStore } from '../runs/store.ts';
import { clearProjectProbeCache, registerProject } from '../workspace/projects.ts';
import type { RunManager } from '../workflows/run.ts';
import { checkGitlab } from './forge/gitlab/probe.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp, startServer, WorkspaceEventBus } from './server.ts';

vi.mock('./forge/gitlab/probe.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./forge/gitlab/probe.ts')>()),
  checkGitlab: vi.fn(async () => ({ ok: true, text: 'Signed in as sam' })),
}));

const VARS = ['CEZ_HOME', 'CEZ_DRY_RUN', 'CEZ_FORGE_PROBE', 'CEZ_REMOTE', 'CEZ_SINGLE_PROJECT', 'CEZ_AUTOMATIONS', 'GH_CONFIG_DIR', 'GH_HOST',
  'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'GLAB_CONFIG_DIR',
  'GLAB_TOKEN', 'GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN', 'GLAB_HOST', 'GITLAB_HOST', 'GITLAB_URI', 'GITLAB_URL', 'GL_HOST'] as const;
const GITLAB = { kind: 'gitlab', host: 'git.example.com' } as const;

/** The Code host setting over HTTP: the two routes, and what saving it sets off. */
describe('the Code host routes', () => {
  const saved = Object.fromEntries(VARS.map((name) => [name, process.env[name]]));
  let dir: string;
  let root: string;
  let store: RunStore;
  let id: string;

  beforeEach(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'cez-code-host-api-')));
    root = mkdtempSync(join(dir, 'repo-'));
    for (const name of VARS) delete process.env[name];
    process.env.CEZ_HOME = mkdtempSync(join(dir, 'home-'));
    process.env.CEZ_DRY_RUN = '1';
    process.env.CEZ_FORGE_PROBE = '0';
    process.env.GLAB_CONFIG_DIR = dir;
    process.env.GH_CONFIG_DIR = dir;
    clearProjectProbeCache();
    vi.mocked(checkGitlab).mockClear();
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/widget.git'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: root });
    store = RunStore.open(join(root, '.ai/cezar'));
    id = (await registerProject(root)).id;
  });
  afterEach(() => {
    store.flush();
    vi.restoreAllMocks();
    for (const name of VARS) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const deps = () => ({ repoRoot: root, store, manager: { isActive: () => false } as unknown as RunManager, version: '0.0.0-test', bootProjectId: id });
  const json = (method: string, body: unknown) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('GET answers the remote, what was detected and the saved setting', async () => {
    const app = createApp(deps());
    const read = async () => (await (await apiRequest(app, '/api/v1/code-host')).json()) as CodeHostResponse;
    const detected = { remote: { host: 'github.com', path: 'acme/widget' }, detected: { kind: 'github', host: 'github.com', via: 'remote' } };
    expect(await read()).toEqual({ ...detected, setting: null });
    expect((await apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { forge: GITLAB }))).status).toBe(200);
    expect(await read()).toEqual({ ...detected, setting: GITLAB });
  });

  it('only starts detection from the guarded POST and emits an update when an unknown probe settles', async () => {
    delete process.env.CEZ_DRY_RUN;
    process.env.CEZ_FORGE_PROBE = '1';
    const host = 'probe.example.test';
    execFileSync('git', ['remote', 'set-url', 'origin', `git@${host}:acme/widget.git`], { cwd: root });
    const workspaceEvents = new WorkspaceEventBus();
    const events: unknown[] = [];
    workspaceEvents.on((event, data) => events.push([event, data]));
    const app = createApp({ ...deps(), workspaceEvents });
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    const fetcher = vi.spyOn(globalThis, 'fetch').mockReturnValue(pending);
    const foreign = { origin: 'https://other.example.test' };
    const read = await apiRequest(app, '/api/v1/code-host', { headers: foreign });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ probeNeeded: true });
    expect((await apiRequest(app, '/api/v1/code-host/detect', { method: 'POST', headers: foreign })).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();

    const response = await apiRequest(app, '/api/v1/code-host/detect', { method: 'POST' });
    const checking = await response.json();
    expect(checking).toMatchObject({ question: 'checking' });
    expect(checking).not.toHaveProperty('probeNeeded');
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`https://${host}/api/v4/version`, expect.any(Object));
    finish(new Response(null, { status: 404 }));
    await vi.waitFor(() => expect(events).toContainEqual(['project-updated', { id }]));
    const after = await apiRequest(app, '/api/v1/code-host');
    const settled = await after.json();
    expect(settled).toMatchObject({ question: 'ask' });
    expect(settled).not.toHaveProperty('probeNeeded');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('uses the GitLab read driver for a changed remote and drops an equivalent override', async () => {
    const app = createApp(deps());
    execFileSync('git', ['remote', 'set-url', 'origin', 'git@gitlab.com:acme/platform/widget.git'], { cwd: root });
    const read = async () => (await (await apiRequest(app, '/api/v1/code-host')).json()) as CodeHostResponse;
    expect(await (await apiRequest(app, '/api/v1/github')).json()).toMatchObject({
      available: true, prs: expect.arrayContaining([expect.objectContaining({ url: expect.stringContaining('/-/merge_requests/') })]),
    });
    expect(await read()).toEqual({
      remote: { host: 'gitlab.com', path: 'acme/platform/widget' },
      detected: { kind: 'gitlab', host: 'gitlab.com', via: 'remote' },
      setting: null,
    });
    expect((await apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { forge: { kind: 'gitlab', host: 'gitlab.com' } }))).status).toBe(200);
    expect((await read()).setting).toBeNull();
  });

  it('asks about an unknown remote once and reuses the saved answer for that host', async () => {
    execFileSync('git', ['remote', 'set-url', 'origin', 'git@unrecognised.example.test:acme/widget.git'], { cwd: root });
    const app = createApp(deps());
    const read = async () => (await (await apiRequest(app, '/api/v1/code-host')).json()) as CodeHostResponse;
    expect((await read()).question).toBe('ask');
    const answer = { forge: { kind: 'none' }, rememberForgeFor: 'unrecognised.example.test' };
    expect((await apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { ...answer, rememberForgeFor: 'previous.example.test' }))).status).toBe(409);
    expect((await apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', answer))).status).toBe(200);
    expect(await read()).toMatchObject({ setting: { kind: 'none' } });
    expect((await read()).question).toBeUndefined();
    const other = mkdtempSync(join(dir, 'other-'));
    execFileSync('git', ['init', '-q'], { cwd: other });
    execFileSync('git', ['remote', 'add', 'origin', 'git@unrecognised.example.test:acme/other.git'], { cwd: other });
    const otherStore = RunStore.open(join(other, '.ai/cezar'));
    try {
      const otherApp = createApp({ ...deps(), repoRoot: other, store: otherStore });
      const info = await (await apiRequest(otherApp, '/api/v1/code-host')).json() as CodeHostResponse;
      expect(info).toEqual({ remote: { host: 'unrecognised.example.test', path: 'acme/other' }, detected: null, setting: null, detectedNone: true });
    } finally {
      otherStore.flush();
    }
  });

  it('check refuses what is not a server name, and asks nobody', async () => {
    const app = createApp(deps());
    for (const host of ['', 'not a server', 'https://git.example.com', 'git.example.com/acme', '-x', 'git.example.com;id', '$(id)']) {
      expect((await apiRequest(app, '/api/v1/code-host/check', json('POST', { host }))).status, host).toBe(400);
    }
    expect(checkGitlab).not.toHaveBeenCalled();
    expect((await apiRequest(app, '/api/v1/code-host/check', json('POST', { host: 'gitlab' }))).status).toBe(200);
  });

  it('a project setting provides no credential trust to a local check', async () => {
    const app = createApp(deps());
    await apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { forge: GITLAB }));
    await apiRequest(app, '/api/v1/code-host/check', json('POST', { host: GITLAB.host, refresh: true }));
    expect(checkGitlab).toHaveBeenLastCalledWith({ root, host: GITLAB.host, refresh: true, hosted: false });
  });

  it('blocks hosted checks of unconfigured hosts and rejects overrides to other servers', async () => {
    process.env.CEZ_REMOTE = '1';
    const app = createApp(deps());
    const patch = (host: string) => apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { forge: { kind: 'gitlab', host } }));
    const check = (host: string) => apiRequest(app, '/api/v1/code-host/check', json('POST', { host }));
    expect((await patch('other.example.test')).status).toBe(403);
    expect((await check('other.example.test')).status).toBe(403);
    execFileSync('git', ['remote', 'set-url', 'origin', 'https://127.0.0.1:6379/acme/widget.git'], { cwd: root });
    expect((await check('127.0.0.1:6379')).status).toBe(403);
    expect(checkGitlab).not.toHaveBeenCalled();
    expect((await patch('gitlab.com')).status).toBe(200);
    expect((await check('gitlab.com')).status).toBe(200);
    expect(checkGitlab).toHaveBeenLastCalledWith({ root, host: 'gitlab.com', refresh: undefined, hosted: true });
  });

  it('accepts hosted GitHub overrides to GitHub.com, GH_HOST or a configured web host behind an SSH alias', async () => {
    process.env.CEZ_REMOTE = '1';
    process.env.GH_HOST = 'operator.example.test';
    writeFileSync(join(dir, 'hosts.yml'), 'enterprise.example.test:\n  user: fixture\n');
    const app = createApp(deps());
    const patch = (host: string) => apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { forge: { kind: 'github', host } }));
    const useRemote = (url: string) => execFileSync('git', ['remote', 'set-url', 'origin', url], { cwd: root });
    useRemote('git@enterprise-ssh:acme/widget.git');
    expect((await patch('enterprise.example.test')).status).toBe(200);
    expect(await (await apiRequest(app, '/api/v1/code-host')).json()).toMatchObject({
      remote: { host: 'enterprise-ssh' },
      setting: { kind: 'github', host: 'enterprise.example.test' },
    });
    const refused = await patch('other.example.test');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining('gh hosts.yml') });
    useRemote('https://other.example.test/acme/widget.git');
    expect((await patch('other.example.test')).status).toBe(403);
    expect((await patch('github.com')).status).toBe(200);
    expect((await patch('operator.example.test')).status).toBe(200);
  });

  it.each(['GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'])('scopes hosted GitHub overrides to GH_HOST and github.com when %s is set', async (name) => {
    process.env.CEZ_REMOTE = '1';
    process.env.GH_HOST = 'primary.example.test';
    process.env[name] = 'synthetic-enterprise-token';
    writeFileSync(join(dir, 'hosts.yml'), 'primary.example.test:\n  user: fixture\nsecondary.example.test:\n  user: fixture\n');
    const app = createApp(deps());
    const patch = (host: string) => apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { forge: { kind: 'github', host } }));
    const refused = await patch('secondary.example.test');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining(name) });
    expect((await patch('primary.example.test')).status).toBe(200);
    delete process.env.GH_HOST;
    expect((await patch('primary.example.test')).status).toBe(403);
    expect((await patch('github.com')).status).toBe(200);
  });

  it.each(['GH_TOKEN', 'GITHUB_TOKEN'])('scopes hosted ghe.com overrides to GH_HOST when %s is set', async (name) => {
    process.env.CEZ_REMOTE = '1';
    process.env.GH_HOST = 'primary.ghe.com';
    process.env[name] = 'synthetic-public-token';
    writeFileSync(join(dir, 'hosts.yml'), 'secondary.ghe.com:\n  user: fixture\nenterprise.example.test:\n  user: fixture\n');
    const app = createApp(deps());
    const patch = (host: string) => apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { forge: { kind: 'github', host } }));
    const refused = await patch('secondary.ghe.com');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining(name) });
    expect((await patch('primary.ghe.com')).status).toBe(200);
    expect((await patch('github.com')).status).toBe(200);
    expect((await patch('enterprise.example.test')).status).toBe(200);
  });

  it('refuses to use a previously saved GitHub host when the hosted environment changes', async () => {
    const host = 'saved.example.test';
    writeFileSync(join(dir, 'hosts.yml'), `${host}:\n  user: fixture\n`);
    const app = createApp({ ...deps(), bindHost: '0.0.0.0' });
    expect((await apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { forge: { kind: 'github', host } }))).status).toBe(200);
    process.env.GH_HOST = 'operator.example.test';
    process.env.GH_ENTERPRISE_TOKEN = 'synthetic-enterprise-token';
    const health = await (await apiRequest(app, '/api/v1/health')).json();
    expect(health).toMatchObject({ forge: { kind: 'github', available: false, reason: expect.stringContaining('GH_HOST') } });
    expect(await (await apiRequest(app, '/api/v1/github')).json()).toMatchObject({
      available: false, reason: expect.stringContaining('GH_HOST'),
    });
  });

  it('does not start anonymous detection from a hosted cockpit', async () => {
    delete process.env.CEZ_DRY_RUN;
    process.env.CEZ_FORGE_PROBE = '1';
    process.env.CEZ_REMOTE = '1';
    execFileSync('git', ['remote', 'set-url', 'origin', 'https://127.0.0.1:6379/acme/widget.git'], { cwd: root });
    const check = vi.spyOn(forgeHosts, 'check').mockImplementation(() => undefined);
    const app = createApp(deps());
    const state = await apiRequest(app, '/api/v1/code-host');
    expect(await state.json()).not.toHaveProperty('probeNeeded');
    expect((await apiRequest(app, '/api/v1/code-host/detect?refresh=1', { method: 'POST' })).status).toBe(200);
    expect(check).not.toHaveBeenCalled();
  });

  it('checking a GitLab host discovered by the anonymous probe does not trust its remote for an environment token', async () => {
    const app = createApp(deps());
    execFileSync('git', ['remote', 'set-url', 'origin', 'git@git.example.test:acme/widget.git'], { cwd: root });
    const host = 'git.example.test';
    const detected = vi.spyOn(forgeHosts, 'detect').mockReturnValue({ kind: 'gitlab', host, via: 'server' });
    try {
      expect((await apiRequest(app, '/api/v1/code-host/check', json('POST', { host }))).status).toBe(200);
      expect(checkGitlab).toHaveBeenLastCalledWith({ root, host, refresh: undefined, hosted: false });
    } finally {
      detected.mockRestore();
    }
  });

  it('starts, reads and cancels a GitLab sign-in without opening a browser', async () => {
    const openUrl = vi.fn();
    const app = createApp({ ...deps(), openUrl });
    const path = '/api/v1/code-host/login';
    const start = () => apiRequest(app, path, json('POST', { host: `${GITLAB.host}:443` }));
    expect((await apiRequest(app, path, json('POST', { host: 'https://git.example.com' }))).status).toBe(400);
    const pending = { status: 'pending', host: GITLAB.host, code: 'DRY1RUN2', url: `https://${GITLAB.host}/oauth/device` };
    expect(await (await start()).json()).toEqual(pending);
    const read = await apiRequest(app, path);
    expect(read.headers.get('Cache-Control')).toBe('no-store');
    expect(await read.json()).toEqual(pending);
    expect(await (await apiRequest(app, path, { method: 'DELETE' })).json()).toEqual({ status: 'idle' });
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('requires host-side confirmation before login could add a recipient for an unscoped token', async () => {
    process.env.GITLAB_TOKEN = 'synthetic-token';
    const app = createApp(deps());
    const path = '/api/v1/code-host/login';
    const response = await apiRequest(app, path, json('POST', { host: 'new.example.test' }));
    expect(await response.json()).toMatchObject({ status: 'failed', error: expect.stringContaining('Confirm this server on the computer running cezar') });
    expect(await (await apiRequest(app, path)).json()).toEqual({ status: 'idle' });
  });

  it('saving emits project-updated and drops the cached health; another edit does neither', async () => {
    const workspaceEvents = new WorkspaceEventBus();
    const events: unknown[] = [];
    workspaceEvents.on((event, data) => events.push([event, data]));
    const app = createApp({ ...deps(), workspaceEvents });
    const health = async () => ((await (await apiRequest(app, '/api/v1/health')).json()) as { forge: { kind: string } | null }).forge?.kind;
    expect(await health()).toBe('github');
    await apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { maxParallel: 2 }));
    expect(events.filter((entry) => (entry as string[])[0] === 'project-updated')).toEqual([]);
    await apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { forge: GITLAB }));
    expect(events).toContainEqual(['project-updated', { id }]);
    expect(await health()).toBe('gitlab');
  });

  it('keeps a kind only a newer cezar knows, through other edits', async () => {
    const newer = { kind: 'forgejo', host: 'git.example.com' };
    const config = JSON.parse(readFileSync(workspaceConfigPath(), 'utf8')) as { projects: Record<string, unknown>[] };
    config.projects[0]!.forge = newer;
    writeFileSync(workspaceConfigPath(), JSON.stringify(config));
    const app = createApp(deps());
    expect((await apiRequest(app, `/api/v1/projects/${id}`, json('PATCH', { maxParallel: 2 }))).status).toBe(200);
    const [entry] = (JSON.parse(readFileSync(workspaceConfigPath(), 'utf8')) as typeof config).projects;
    expect(entry).toMatchObject({ maxParallel: 2, forge: newer });
    expect(((await (await apiRequest(app, '/api/v1/code-host')).json()) as CodeHostResponse).setting).toBeNull();
  });

  it('moving a project off GitHub takes its GitHub polls away without a restart', async () => {
    let scheduler: { options: { handle: (id: string, store: AutomationStore) => ProjectAutomationHandle | undefined } } | undefined;
    const start = WorkspaceAutomationScheduler.prototype.start;
    vi.spyOn(WorkspaceAutomationScheduler.prototype, 'start').mockImplementation(async function (this: WorkspaceAutomationScheduler) {
      scheduler = this as unknown as typeof scheduler;
      await start.call(this);
    });
    const automations = AutomationStore.open(join(root, '.ai/cezar'));
    const github = () => scheduler?.options.handle(id, automations)?.github;
    const server = startServer(deps(), 0);
    try {
      await new Promise<void>((resolve) => server.once('listening', () => resolve()));
      await vi.waitFor(() => expect(github()).toMatchObject({ owner: 'acme', repo: 'widget' }), { timeout: 4000, interval: 10 });
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/projects/${id}`, json('PATCH', { forge: GITLAB }));
      expect(response.status).toBe(200);
      await vi.waitFor(() => expect(github()).toBeUndefined(), { timeout: 4000, interval: 10 });
    } finally {
      server.close();
    }
  });

  it('explains why a refused GitHub host blocks routine checks and scheduled polls', async () => {
    const host = 'saved.example.test';
    writeFileSync(join(dir, 'hosts.yml'), `${host}:\n  user: fixture\n`);
    const local = createApp(deps());
    expect((await apiRequest(local, `/api/v1/projects/${id}`, json('PATCH', { forge: { kind: 'github', host } }))).status).toBe(200);
    const definition = AutomationStore.open(join(root, '.ai/cezar')).create({
      name: 'Check new issues', kind: 'github', enabled: true, events: ['issue.opened'], intervalSeconds: 300,
      filters: { lookbackDays: 7, maxRecords: 25 }, task: { prompt: 'Check the issue' },
    });
    process.env.CEZ_REMOTE = '1';
    process.env.CEZ_AUTOMATIONS = '1';
    process.env.GH_HOST = 'operator.example.test';
    process.env.GH_ENTERPRISE_TOKEN = 'synthetic-enterprise-token';
    const app = createApp(deps());
    const check = await apiRequest(app, `/api/v1/automations/${definition.id}/check`, json('POST', { mode: 'preview' }));
    expect(check.status).toBe(202);
    const { checkId } = await check.json() as { checkId: string };
    await vi.waitFor(async () => {
      expect(await (await apiRequest(app, `/api/v1/automation-checks/${checkId}`)).json())
        .toMatchObject({ status: 'error', error: expect.stringContaining('A hosted cockpit accepts github.com and its GH_HOST') });
    });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = startServer(deps(), 0);
    try {
      await new Promise<void>((resolve) => server.once('listening', () => resolve()));
      await vi.waitFor(() => {
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(`GitHub polls for project ${id} cannot be scheduled. A hosted cockpit accepts`));
      }, { timeout: 4_000, interval: 20 });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
