import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PROVIDER_IDS,
  ProviderAuthService,
  type ProviderConnectionState,
  type ProviderId,
  type RunProviderCommand,
} from '../core/provider-auth.ts';
import type { InstallEnv, InstalledCli } from '../core/agent-install.ts';
import { RUNNER_IDS } from '../core/agent-runner.ts';
import { RunStore } from '../runs/store.ts';
import { runInRelayScope } from '../relay/scope.ts';
import { defaultWorkspaceConfig, type WorkspaceConfig } from '../workspace/config.ts';
import { RunManager } from '../workflows/run.ts';
import { ProjectContexts } from './project-context.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { WorkspaceEventBus, createApp } from './server.ts';

// `resolveClaudeBin` probes the real machine for an install that is off PATH, so the claude
// executable these cases assert on would otherwise be whatever the DEVELOPER has. Pinned to the
// env-only resolution so the suite reads the same on every host; `claude-bin.test.ts` tests
// discovery for real.
vi.mock('../core/claude-bin.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/claude-bin.ts')>()),
  resolveClaudeBin: () => process.env.CEZ_CLAUDE_BIN ?? 'claude',
}));

// Junie has no read-only auth-status command, so `ProviderAuthService` probes it through a real
// ACP session instead of `runCommand`. Left unmocked, every status probe in this suite spawned a
// real `junie` process — authenticating against JetBrains for real on a machine that has it
// installed and logged in (#M3 review). Every test here expects junie 'connected', so a constant
// stub matches every case.
vi.mock('../core/junie-auth-probe.ts', () => ({
  probeJunieAuthentication: vi.fn(async () => ({ connected: true })),
}));

/** One status command per provider — the size of a full probe round. Junie is probed through
 *  `probeJunieAuthentication` (mocked above), never `runCommand`, so it is not counted. */
const PROBE_ROUND = PROVIDER_IDS.filter((provider) => provider !== 'junie').length;

const CONNECTED_OUTPUT: Record<ProviderId, string> = {
  claude: '{"loggedIn":true}',
  codex: 'Logged in using ChatGPT',
  opencode: [
    '┌  Credentials ~/.local/share/opencode/auth.json',
    '●  Anthropic oauth',
    '└  1 credential',
  ].join('\n'),
  cursor: JSON.stringify({
    status: 'authenticated',
    isAuthenticated: true,
    userInfo: { email: 'dev@example.com' },
  }),
  pi: 'provider  model  context  max-out  thinking  images\nanthropic  claude  200K  64K  yes  yes',
  // junie never reaches `runCommand`/`parse` at all — `probe()` special-cases it onto
  // `probeJunieAuthentication` (mocked above), so this value is only here to satisfy
  // `Record<ProviderId, string>` and is never read.
  junie: 'Junie version: 26.9.22 (3419.7)',
  // Copilot's probe drives its ACP server, so its "connected" evidence is the `session/new`
  // answer (`.ai/runs/2026-09-27-copilot-cli-runner/copilot-acp-notes.md`).
  copilot: '{"jsonrpc":"2.0","id":1,"result":{"sessionId":"3f1b6f2e-0000-4000-8000-1f2e3d4c5b6a"}}',
  omp: '18.4.2',
  // `agy models` lists the signed-in account's models (live agy 1.4.0 output).
  antigravity: 'Fetching available models...\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)',
  // `gemini --version`; connected-ness comes from the credentials it can see (gemini-credentials.ts).
  gemini: '0.60.0',
  kimi: 'kimi-code  type=oauth  models=3  source=default',
  vibe: 'vibe-acp 3.2.4',
};

const DISCONNECTED_OUTPUT: Record<ProviderId, string> = {
  claude: '{"loggedIn":false}',
  codex: 'Not logged in',
  opencode: [
    '┌  Credentials ~/.local/share/opencode/auth.json',
    '└  0 credentials',
  ].join('\n'),
  cursor: JSON.stringify({
    status: 'unauthenticated',
    isAuthenticated: false,
  }),
  pi: 'No models available. Use /login to authenticate.',
  junie: 'Junie version: 26.9.22 (3419.7)',
  copilot: '{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"Authentication required"}}',
  // omp has no disconnected answer: `--version` is the only probe and it says nothing about a
  // login. Its credential evidence is read off the injected env / agent dir (pinned in
  // `beforeEach` below), so the state map's `disconnected` for omp exercises the exit-1 path only
  // (→ `unknown`); the unknown/connected branches live in `core/provider-auth.test.ts`.
  omp: '18.4.2',
  antigravity: 'Please sign in',
  gemini: '0.60.0',
  kimi: 'No providers configured.',
  vibe: 'vibe-acp 3.2.4',
};

const providerForExecutable = (executable: string): ProviderId => {
  const name = basename(executable);
  if (name === 'claude' || name === 'codex' || name === 'opencode' || name === 'pi' || name === 'junie' || name === 'copilot' || name === 'omp' || name === 'kimi') return name as ProviderId;
  if (name === 'vibe-acp') return 'vibe';
  if (name === 'agy') return 'antigravity';
  if (name === 'gemini') return 'gemini';
  // `resolveCursorAgentBin` prefers `cursor-agent` (on PATH or `~/.local/bin`) when the host has
  // Cursor installed (#1503), so match it too or the suite fails only on such machines.
  if (name === 'agent' || name === 'cursor-agent') return 'cursor';
  throw new Error(`unexpected executable: ${executable}`);
};

const memoryWorkspaceConfig = (disabledProviders: ProviderId[] = []) => {
  let config: WorkspaceConfig = {
    ...defaultWorkspaceConfig(),
    disabledProviders,
  };
  return {
    load: async () => config,
    mergeWrite: async (mutator: (current: WorkspaceConfig) => WorkspaceConfig | void) => {
      config = mutator(config) ?? config;
      return config;
    },
  };
};

describe('workspace provider API', () => {
  let root: string;
  let store: RunStore;
  const savedModelsLocked = process.env.CEZ_AGENT_MODELS_LOCKED;
  const savedDryRun = process.env.CEZ_DRY_RUN;
  const savedRemote = process.env.CEZ_REMOTE;
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  let ompAgentDir: string;
  const savedGeminiKey = process.env.GEMINI_API_KEY;
  const savedMistralKey = process.env.MISTRAL_API_KEY;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-providers-api-'));
    store = RunStore.open(join(root, '.ai/cezar'));
    delete process.env.CEZ_AGENT_MODELS_LOCKED;
    delete process.env.CEZ_DRY_RUN;
    delete process.env.CEZ_REMOTE;
    // omp reads its login evidence off the host: pin an agent.db so the suite is hermetic.
    ompAgentDir = mkdtempSync(join(tmpdir(), 'cez-omp-agent-'));
    writeFileSync(join(ompAgentDir, 'agent.db'), '');
    process.env.PI_CODING_AGENT_DIR = ompAgentDir;
    // Gemini's connected-ness is an environment read, not a probe output: give it a key so the
    // stubbed "every provider connected" host really is one.
    process.env.GEMINI_API_KEY = 'AIza-test-key';
    process.env.MISTRAL_API_KEY = 'mistral-test-key';
  });

  afterEach(() => {
    store.flush();
    rmSync(root, { recursive: true, force: true });
    if (savedModelsLocked === undefined) delete process.env.CEZ_AGENT_MODELS_LOCKED;
    else process.env.CEZ_AGENT_MODELS_LOCKED = savedModelsLocked;
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    rmSync(ompAgentDir, { recursive: true, force: true });
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    if (savedRemote === undefined) delete process.env.CEZ_REMOTE;
    else process.env.CEZ_REMOTE = savedRemote;
    if (savedGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedGeminiKey;
    if (savedMistralKey === undefined) delete process.env.MISTRAL_API_KEY;
    else process.env.MISTRAL_API_KEY = savedMistralKey;
  });

  /** No install found: an update test names its install method itself, never this machine's. */
  const nowhere = (executable: string): InstalledCli => ({ executable, path: null, method: null });
  const service = (
    states: Partial<Record<ProviderId, ProviderConnectionState>> = {},
    onRun?: RunProviderCommand,
    createAuthFailureId?: () => string,
    locateCli: (executable: string) => InstalledCli = nowhere,
    platform: NodeJS.Platform = 'linux',
  ) => new ProviderAuthService({
    platform,
    createAuthFailureId,
    locateCli,
    runCommand: onRun ?? (async (executable) => {
      const provider = providerForExecutable(executable);
      const state = states[provider] ?? 'connected';
      if (state === 'not-installed') {
        return { stdout: 'secret output', stderr: 'secret error', exitCode: null, errorCode: 'ENOENT' };
      }
      if (state === 'unknown') {
        return { stdout: 'secret output', stderr: 'secret error', exitCode: 17 };
      }
      return {
        stdout: state === 'connected' ? CONNECTED_OUTPUT[provider] : DISCONNECTED_OUTPUT[provider],
        stderr: '',
        exitCode: state === 'connected' || provider === 'opencode' ? 0 : 1,
      };
    }),
  });

  const app = (options: {
    providerAuth?: ProviderAuthService;
    openTerminal?: (cwd: string, command: string) => Promise<boolean>;
    bindHost?: string;
    workspaceEvents?: WorkspaceEventBus;
    workspaceConfig?: ReturnType<typeof memoryWorkspaceConfig>;
    contexts?: ProjectContexts;
    loginWatchOffsetsMs?: readonly number[];
    installEnv?: InstallEnv;
  } = {}) => createApp({
    repoRoot: root,
    store,
    manager: {} as RunManager,
    version: 'test',
    providerAuth: options.providerAuth ?? service(),
    openTerminal: options.openTerminal,
    bindHost: options.bindHost,
    workspaceEvents: options.workspaceEvents,
    workspaceConfig: options.workspaceConfig,
    contexts: options.contexts,
    loginWatchOffsetsMs: options.loginWatchOffsetsMs ?? [],
    // A fixed machine: the developer's own npm prefix must not change an update's command.
    agentSetupProbeEnv: async () => options.installEnv ?? { platform: 'linux', npm: true, npmGlobalWritable: true, curl: true, sudo: false, brew: true },
  });

  const connect = (server: ReturnType<typeof app>, provider: unknown) => apiRequest(
    server,
    '/api/v1/providers/connect',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider }),
    },
  );

  const retry = (server: ReturnType<typeof app>, provider: string, body: unknown) => apiRequest(
    server,
    `/api/v1/providers/${provider}/retry`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
  );

  it('GET /api/v1/providers/status returns all provider rows with global enablement', async () => {
    const workspaceConfig = memoryWorkspaceConfig(['codex']);
    const response = await apiRequest(app({
      providerAuth: service({ claude: 'connected', codex: 'disconnected', opencode: 'not-installed' }),
      workspaceConfig,
    }), '/api/v1/providers/status');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      providers: [
        { provider: 'claude', status: 'connected', enabled: true },
        { provider: 'codex', status: 'disconnected', enabled: false },
        {
          provider: 'opencode',
          status: 'not-installed',
          hint: 'Install OpenCode (npm install -g opencode-ai@1), then run `opencode auth login`.',
          enabled: true,
        },
        { provider: 'cursor', status: 'connected', enabled: true },
        { provider: 'pi', status: 'connected', enabled: true },
        { provider: 'junie', status: 'connected', enabled: true },
        { provider: 'copilot', status: 'connected', enabled: true },
        { provider: 'omp', status: 'connected', enabled: true },
        { provider: 'antigravity', status: 'connected', enabled: true },
        { provider: 'gemini', status: 'connected', enabled: true },
        { provider: 'kimi', status: 'connected', enabled: true },
        { provider: 'vibe', status: 'connected', enabled: true },
      ],
    });
  });

  it('GET /api/v1/providers/status skips probes and provider preferences under the explicit model lock', async () => {
    process.env.CEZ_AGENT_MODELS_LOCKED = '1';
    const runCommand = vi.fn<RunProviderCommand>();
    const workspaceConfig = memoryWorkspaceConfig(['claude', 'codex', 'opencode', 'cursor', 'pi', 'copilot', 'kimi']);
    const response = await apiRequest(app({
      providerAuth: service({}, runCommand),
      workspaceConfig,
    }), '/api/v1/providers/status?refresh=1');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      providers: [
        { provider: 'claude', status: 'connected', enabled: true },
        { provider: 'codex', status: 'connected', enabled: true },
        { provider: 'opencode', status: 'connected', enabled: true },
        { provider: 'cursor', status: 'connected', enabled: true },
        { provider: 'pi', status: 'connected', enabled: true },
        { provider: 'junie', status: 'connected', enabled: true },
        { provider: 'copilot', status: 'connected', enabled: true },
        { provider: 'omp', status: 'connected', enabled: true },
        { provider: 'antigravity', status: 'connected', enabled: true },
        { provider: 'gemini', status: 'connected', enabled: true },
        { provider: 'kimi', status: 'connected', enabled: true },
        { provider: 'vibe', status: 'connected', enabled: true },
      ],
    });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('PUT /api/v1/providers/:provider/enabled updates the global preference and emits one enriched row', async () => {
    const workspaceConfig = memoryWorkspaceConfig(['codex']);
    const workspaceEvents = new WorkspaceEventBus();
    const seen: unknown[] = [];
    workspaceEvents.on((event, data) => {
      if (event === 'provider-status') seen.push(data);
    });
    const server = app({ workspaceConfig, workspaceEvents });

    const disabled = await apiRequest(server, '/api/v1/providers/claude/enabled', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });

    expect(disabled.status).toBe(200);
    const body = await disabled.json() as { providers: unknown[] };
    expect(body.providers).toContainEqual({
      provider: 'claude',
      status: 'connected',
      enabled: false,
    });
    expect((await workspaceConfig.load()).disabledProviders).toEqual(['claude', 'codex']);
    expect(seen).toEqual([{
      provider: 'claude',
      status: 'connected',
      enabled: false,
    }]);

    const enabled = await apiRequest(server, '/api/v1/providers/claude/enabled', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });

    expect(enabled.status).toBe(200);
    const enabledBody = await enabled.json() as { providers: unknown[] };
    expect(enabledBody.providers).toContainEqual({
      provider: 'claude',
      status: 'connected',
      enabled: true,
    });
    expect((await workspaceConfig.load()).disabledProviders).toEqual(['codex']);
    expect(seen).toEqual([
      { provider: 'claude', status: 'connected', enabled: false },
      { provider: 'claude', status: 'connected', enabled: true },
    ]);
  });

  it.each([
    ['/api/v1/providers/future/enabled', { enabled: false }],
    ['/api/v1/providers/claude/enabled', { enabled: 'no' }],
    ['/api/v1/providers/claude/enabled', undefined],
    ['/api/v1/providers/claude/enabled', { enabled: false, extra: true }],
  ])('PUT /api/v1/providers/:provider/enabled rejects invalid input %#', async (path, body) => {
    const response = await apiRequest(app(), path, {
      method: 'PUT',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'provider and enabled boolean are required' });
  });

  it('PUT /api/v1/providers/:provider/enabled returns a fixed error and emits nothing when preference saving fails', async () => {
    const workspaceConfig = memoryWorkspaceConfig();
    const mergeWrite = vi.spyOn(workspaceConfig, 'mergeWrite').mockRejectedValue(new Error('read-only home'));
    const workspaceEvents = new WorkspaceEventBus();
    const seen: unknown[] = [];
    workspaceEvents.on((event, data) => {
      if (event === 'provider-status') seen.push(data);
    });

    const response = await apiRequest(app({ workspaceConfig, workspaceEvents }), '/api/v1/providers/claude/enabled', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Provider preference could not be saved.' });
    expect(mergeWrite).toHaveBeenCalledOnce();
    expect(seen).toEqual([]);
  });

  it('GET ?refresh=1 bypasses the completed provider cache', async () => {
    const runCommand = vi.fn<RunProviderCommand>(async (executable) => ({
      stdout: CONNECTED_OUTPUT[providerForExecutable(executable)],
      stderr: '',
      exitCode: 0,
    }));
    const server = app({ providerAuth: service({}, runCommand) });

    await apiRequest(server, '/api/v1/providers/status');
    await apiRequest(server, '/api/v1/providers/status?refresh=1');

    expect(runCommand).toHaveBeenCalledTimes(PROBE_ROUND * 2);
  });

  it('GET without refresh reuses the completed provider cache', async () => {
    const runCommand = vi.fn<RunProviderCommand>(async (executable) => ({
      stdout: CONNECTED_OUTPUT[providerForExecutable(executable)],
      stderr: '',
      exitCode: 0,
    }));
    const server = app({ providerAuth: service({}, runCommand) });

    await apiRequest(server, '/api/v1/providers/status');
    await apiRequest(server, '/api/v1/providers/status');

    expect(runCommand).toHaveBeenCalledTimes(PROBE_ROUND);
  });

  it('POST /api/v1/providers/:provider/retry clears only the current incident without enabling a disabled provider', async () => {
    const providerAuth = service({}, undefined, () => 'auth-incident-1');
    const incident = providerAuth.reportRuntimeAuthFailure('claude')?.status.authFailureId;
    const workspaceConfig = memoryWorkspaceConfig(['claude']);
    const workspaceEvents = new WorkspaceEventBus();
    const seen: unknown[] = [];
    workspaceEvents.on((event, data) => {
      if (event === 'provider-status') seen.push(data);
    });

    const response = await retry(app({ providerAuth, workspaceConfig, workspaceEvents }), 'claude', {
      authFailureId: incident,
    });
    const raw = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(raw)).toMatchObject({
      providers: expect.arrayContaining([{
        provider: 'claude',
        status: 'connected',
        enabled: false,
      }]),
    });
    expect((await workspaceConfig.load()).disabledProviders).toEqual(['claude']);
    expect(seen).toEqual([{
      provider: 'claude',
      status: 'connected',
      enabled: false,
    }]);
    expect(raw).not.toContain('secret output');
    expect(raw).not.toContain('secret error');
  });

  it('POST /api/v1/providers/:provider/retry rejects a stale incident and retains the latch', async () => {
    const providerAuth = service({}, undefined, () => 'auth-incident-1');
    providerAuth.reportRuntimeAuthFailure('claude');
    const server = app({ providerAuth });

    const response = await retry(server, 'claude', { authFailureId: 'stale-incident' });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'Authentication incident changed. Refresh and try again.',
    });
    await expect((await apiRequest(server, '/api/v1/providers/status')).json()).resolves.toMatchObject({
      providers: expect.arrayContaining([
        expect.objectContaining({ provider: 'claude', authFailureId: 'auth-incident-1' }),
      ]),
    });
  });

  it.each([
    ['/api/v1/providers/future/retry', { authFailureId: 'auth-incident-1' }],
    ['/api/v1/providers/claude/retry', {}],
    ['/api/v1/providers/claude/retry', { authFailureId: '' }],
    ['/api/v1/providers/claude/retry', { authFailureId: 'auth-incident-1', extra: true }],
  ])('POST /api/v1/providers/:provider/retry rejects malformed input %#', async (path, body) => {
    const response = await apiRequest(app(), path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'provider and current authFailureId are required',
    });
  });

  it('changes API truth immediately after a runtime auth rejection', async () => {
    // A CLI that agrees the credentials are gone, so the latch's self-check confirms the rejection
    // and this case stays about its own subject: the API tells the truth the moment one is raised.
    const providerAuth = service({ claude: 'disconnected' }, undefined, () => 'auth-incident-1');
    const bus = new WorkspaceEventBus();
    const seen: unknown[] = [];
    bus.on((event, data) => {
      if (event === 'provider-status') seen.push(data);
    });
    const server = app({ providerAuth, workspaceEvents: bus });
    const run = store.createRun({
      title: 'auth',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [{ id: 'work', name: 'Work', kind: 'agent' }],
    });
    store.updateStep(run.id, 'work', { backend: 'claude' });

    store.appendEvent(run.id, {
      type: 'error',
      stepId: 'work',
      message: 'Failed to authenticate. API Error: 401 OAuth access token has been revoked.',
    });

    expect(seen).toEqual([{
      provider: 'claude',
      status: 'disconnected',
      hint: 'Authentication was rejected during a run. Reconnect, then try again.',
      authFailureId: 'auth-incident-1',
    }]);
    await expect((await apiRequest(server, '/api/v1/providers/status')).json()).resolves
      .toMatchObject({
        providers: expect.arrayContaining([
          expect.objectContaining({
            provider: 'claude',
            status: 'disconnected',
            authFailureId: 'auth-incident-1',
          }),
        ]),
      });
  });

  it('observes a lazy-project auth failure emitted during recovery', async () => {
    const lazyRoot = mkdtempSync(join(tmpdir(), 'cez-providers-lazy-'));
    const lazyStore = RunStore.open(join(lazyRoot, '.ai/cezar'), { keepLive: true });
    const run = lazyStore.createRun({
      title: 'lazy recovery',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });
    lazyStore.flush();
    lazyStore.removeAllListeners();

    const contexts = new ProjectContexts({
      listProjects: async () => [{ id: 'lazy', root: lazyRoot, status: 'not-git' }],
    });
    // As above: the subject is that a lazily built project's store is observed at all, so the CLI
    // must confirm the rejection rather than let the self-check clear it.
    const providerAuth = service({ claude: 'disconnected' });
    const recover = vi.spyOn(RunManager.prototype, 'recover').mockImplementationOnce(
      async function recoveryFailure(this: RunManager) {
        const recoveringStore = (
          this as unknown as { store: RunStore }
        ).store;
        recoveringStore.appendEvent(run.id, {
          type: 'error',
          message: 'Failed to authenticate. API Error: 401 OAuth access token has been revoked.',
        });
      },
    );

    try {
      const server = app({ providerAuth, contexts });
      expect((await apiRequest(server, '/api/v1/p/lazy/runs')).status).toBe(200);
      await expect((await apiRequest(server, '/api/v1/providers/status')).json()).resolves
        .toMatchObject({
          providers: expect.arrayContaining([
            expect.objectContaining({ provider: 'claude', status: 'disconnected' }),
          ]),
        });
    } finally {
      recover.mockRestore();
      contexts.disposeAll();
      rmSync(lazyRoot, { recursive: true, force: true });
    }
  });

  it('POST still opens Claude login when a runtime latch overlays a connected probe', async () => {
    const providerAuth = service();
    providerAuth.reportRuntimeAuthFailure('claude');
    const openTerminal = vi.fn(async () => true);

    const response = await connect(app({ providerAuth, openTerminal }), 'claude');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ opened: true, command: "'claude' auth login" });
    expect(openTerminal).toHaveBeenCalledWith(root, "'claude' auth login");
  });

  it('POST opens login when a runtime rejection arrives during its status probe', async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const runCommand = vi.fn<RunProviderCommand>(async (executable) => {
      await waiting;
      return {
        stdout: CONNECTED_OUTPUT[providerForExecutable(executable)],
        stderr: '',
        exitCode: 0,
      };
    });
    const providerAuth = service({}, runCommand);
    const openTerminal = vi.fn(async () => true);
    const pending = connect(app({ providerAuth, openTerminal }), 'claude');

    await vi.waitFor(() => expect(runCommand).toHaveBeenCalledTimes(PROBE_ROUND));
    providerAuth.reportRuntimeAuthFailure('claude');
    release();

    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ opened: true, command: "'claude' auth login" });
    expect(openTerminal).toHaveBeenCalledWith(root, "'claude' auth login");
  });

  it('GET ?refresh=1 retains a runtime latch after a fresh connected probe', async () => {
    const providerAuth = service();
    const failure = providerAuth.reportRuntimeAuthFailure('claude');
    const server = app({ providerAuth });

    const response = await apiRequest(server, '/api/v1/providers/status?refresh=1');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      providers: expect.arrayContaining([
        {
          provider: 'claude',
          status: 'disconnected',
          enabled: true,
          hint: 'Authentication was rejected during a run. Reconnect, then try again.',
          authFailureId: failure?.status.authFailureId,
        },
      ]),
    });
  });

  it('is workspace-level rather than project-scoped', async () => {
    const server = app();
    const status = await apiRequest(server, '/api/v1/p/default/providers/status');
    const connectResponse = await apiRequest(server, '/api/v1/p/default/providers/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'claude' }),
    });
    const enabledResponse = await apiRequest(server, '/api/v1/p/default/providers/claude/enabled', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    const retryResponse = await apiRequest(server, '/api/v1/p/default/providers/claude/retry', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ authFailureId: 'auth-incident-1' }),
    });

    expect(status.status).toBe(404);
    expect(connectResponse.status).toBe(404);
    expect(enabledResponse.status).toBe(404);
    expect(retryResponse.status).toBe(404);
  });

  it('does not add provider fields or calls to /api/v1/health', async () => {
    const runCommand = vi.fn<RunProviderCommand>();
    const response = await apiRequest(app({ providerAuth: service({}, runCommand) }), '/api/v1/health');
    const body = await response.json() as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(runCommand).not.toHaveBeenCalled();
    expect(body).not.toHaveProperty('providers');
    expect(body).not.toHaveProperty('providerAuth');
  });

  it('POST opens the fixed login command for a disconnected provider', async () => {
    const openTerminal = vi.fn(async () => true);
    const response = await connect(app({
      providerAuth: service({ codex: 'disconnected' }),
      openTerminal,
    }), 'codex');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ opened: true, command: "'codex' login" });
    expect(openTerminal).toHaveBeenCalledOnce();
    expect(openTerminal).toHaveBeenCalledWith(root, "'codex' login");
  });

  it('POST returns opened false and does not open a terminal when already connected', async () => {
    const openTerminal = vi.fn(async () => true);
    const response = await connect(app({ providerAuth: service(), openTerminal }), 'claude');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      opened: false,
      connected: true,
      command: "'claude' auth login",
    });
    expect(openTerminal).not.toHaveBeenCalled();
  });

  it('POST returns 409 plus install guidance when not installed', async () => {
    const openTerminal = vi.fn(async () => true);
    const response = await connect(app({
      providerAuth: service({ opencode: 'not-installed' }),
      openTerminal,
    }), 'opencode');

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'Install OpenCode (npm install -g opencode-ai@1), then run `opencode auth login`.',
      command: "'opencode' auth login",
    });
    expect(openTerminal).not.toHaveBeenCalled();
  });

  it('POST opens the login command when status is unknown, so an unreadable probe is not a dead end', async () => {
    const openTerminal = vi.fn(async () => true);
    const response = await connect(app({
      providerAuth: service({ claude: 'unknown' }),
      openTerminal,
    }), 'claude');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ opened: true, command: "'claude' auth login" });
    expect(openTerminal).toHaveBeenCalledWith(root, "'claude' auth login");
  });

  it('POST re-checks the login it opened and tells the cockpit once it is connected', async () => {
    const states: Partial<Record<ProviderId, ProviderConnectionState>> = { codex: 'disconnected' };
    const workspaceEvents = new WorkspaceEventBus();
    const events: unknown[] = [];
    workspaceEvents.on((event, data) => {
      if (event === 'provider-status') events.push(data);
    });
    const server = app({
      providerAuth: service(states),
      openTerminal: async () => {
        states.codex = 'connected';
        return true;
      },
      workspaceEvents,
      loginWatchOffsetsMs: [0],
    });

    expect((await connect(server, 'codex')).status).toBe(200);
    await vi.waitFor(() => expect(events).toEqual([
      expect.objectContaining({ provider: 'codex', status: 'connected' }),
    ]));
  });

  it('POST returns 409 plus command for an unknown status when localHandoff is false', async () => {
    const openTerminal = vi.fn(async () => true);
    const response = await connect(app({
      providerAuth: service({ claude: 'unknown' }),
      openTerminal,
      bindHost: '0.0.0.0',
    }), 'claude');

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'Run this command on the machine hosting cezar.',
      command: "'claude' auth login",
    });
    expect(openTerminal).not.toHaveBeenCalled();
  });

  it('POST returns a sanitized JSON error when provider status omits the requested row', async () => {
    const providerAuth = service();
    vi.spyOn(providerAuth, 'status').mockResolvedValue({
      providers: [{
        provider: 'claude',
        status: 'unknown',
        hint: 'private provider probe output',
      }],
    });
    const openTerminal = vi.fn(async () => true);

    const response = await connect(app({ providerAuth, openTerminal }), 'codex');
    const raw = await response.text();

    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(JSON.parse(raw)).toEqual({ error: 'Authentication could not be verified. Try again.' });
    expect(raw).not.toContain('private provider probe output');
    expect(openTerminal).not.toHaveBeenCalled();
  });

  it('POST returns 409 plus command when localHandoff is false', async () => {
    const openTerminal = vi.fn(async () => true);
    const response = await connect(app({
      providerAuth: service({ codex: 'disconnected' }),
      openTerminal,
      bindHost: '0.0.0.0',
    }), 'codex');

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'Run this command on the machine hosting cezar.',
      command: "'codex' login",
    });
    expect(openTerminal).not.toHaveBeenCalled();
  });

  describe('POST /api/v1/providers/:provider/update', () => {
    const update = (server: ReturnType<typeof app>, provider: string) =>
      apiRequest(server, `/api/v1/providers/${provider}/update`, { method: 'POST' });

    it('opens a terminal running the CLI\'s own update', async () => {
      const openTerminal = vi.fn(async () => true);
      const response = await update(app({ openTerminal }), 'opencode');

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ opened: true, command: "'opencode' upgrade" });
      expect(openTerminal).toHaveBeenCalledWith(homedir(), "'opencode' upgrade");
    });

    it('answers 409 without a command for a CLI that cannot update itself', async () => {
      const openTerminal = vi.fn(async () => true);
      // With no install found, Kimi has neither a method's update nor one of its own.
      const response = await update(app({ openTerminal }), 'kimi');

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: 'This agent has no update command of its own. Update it the way you installed it.',
      });
      expect(openTerminal).not.toHaveBeenCalled();
    });

    it('shows, and does not run, an update cezar has not verified (spec 2026-11-25)', async () => {
      const openTerminal = vi.fn(async () => true);
      // An npm install of Gemini CLI: its upgrade is not verified yet, so it is copy-only.
      const npm = (executable: string): InstalledCli => ({ executable, path: '/usr/lib/node_modules/@google/gemini-cli/dist/index.js', method: 'npm' });
      const response = await update(app({ openTerminal, providerAuth: service({}, undefined, undefined, npm) }), 'gemini');

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: 'cezar does not run this update itself. Run it in a terminal.',
        command: 'npm install -g @google/gemini-cli@latest',
      });
      expect(openTerminal).not.toHaveBeenCalled();
    });

    it('updates a Homebrew cask Codex with brew on a Mac', async () => {
      const openTerminal = vi.fn(async () => true);
      const brew = (executable: string): InstalledCli => ({ executable, path: '/opt/homebrew/bin/codex', method: 'brew', brewKind: 'cask' });
      const response = await update(app({ openTerminal, providerAuth: service({}, undefined, undefined, brew, 'darwin') }), 'codex');

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ opened: true, command: 'brew upgrade --cask codex' });
      expect(openTerminal).toHaveBeenCalledWith(homedir(), 'brew upgrade --cask codex');
    });

    it('shows a Linuxbrew formula Codex its upgrade to copy, never the macOS-only cask', async () => {
      const openTerminal = vi.fn(async () => true);
      const formula = (executable: string): InstalledCli => ({ executable, path: '/home/linuxbrew/.linuxbrew/bin/codex', method: 'brew', brewKind: 'formula' });
      const response = await update(app({ openTerminal, providerAuth: service({}, undefined, undefined, formula) }), 'codex');

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ command: 'brew upgrade codex' });
      expect(openTerminal).not.toHaveBeenCalled();
    });

    it.each([
      ['native', 'linux', "'claude' update"],
      ['npm', 'linux', 'npm install -g @anthropic-ai/claude-code@latest'],
      ['brew', 'darwin', 'brew upgrade claude-code'],
      // No cask on Linux: a Linuxbrew Claude Code updates itself.
      ['brew', 'linux', "'claude' update"],
    ] as const)('updates a %s Claude Code install on %s the way it was installed', async (method, platform, command) => {
      const openTerminal = vi.fn(async () => true);
      const found = (executable: string): InstalledCli => ({ executable, path: '/x/claude', method, ...(method === 'brew' ? { brewKind: platform === 'darwin' ? 'cask' as const : 'formula' as const } : {}) });
      const response = await update(app({ openTerminal, providerAuth: service({}, undefined, undefined, found, platform) }), 'claude');

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ opened: true, command });
      expect(openTerminal).toHaveBeenCalledWith(homedir(), command);
    });

    it('never runs sudo npm for Claude Code, even when npm needs root', async () => {
      const openTerminal = vi.fn(async () => true);
      const npm = (executable: string): InstalledCli => ({ executable, path: '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js', method: 'npm' });
      const response = await update(app({
        openTerminal,
        providerAuth: service({}, undefined, undefined, npm),
        installEnv: { platform: 'linux', npm: true, npmGlobalWritable: false, curl: true, sudo: true, brew: false },
      }), 'claude');

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ command: 'npm install -g @anthropic-ai/claude-code@latest' });
      expect(openTerminal).not.toHaveBeenCalled();
    });

    it('answers 409 plus command when localHandoff is false', async () => {
      const openTerminal = vi.fn(async () => true);
      const response = await update(app({ openTerminal, bindHost: '0.0.0.0' }), 'opencode');

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: 'Run this command on the machine hosting cezar.',
        command: "'opencode' upgrade",
      });
      expect(openTerminal).not.toHaveBeenCalled();
    });

    it('strips host binary paths from the 409 command for hosted clients as well as paired phones', async () => {
      const prev = process.env.CEZ_CLAUDE_BIN;
      process.env.CEZ_CLAUDE_BIN = '/Users/someone/.local/bin/claude';
      try {
        const openTerminal = vi.fn(async () => true);
        const found = (executable: string): InstalledCli => ({ executable, path: executable, method: 'native' });
        const hosted = app({ openTerminal, bindHost: '0.0.0.0', providerAuth: service({}, undefined, undefined, found) });
        const response = await update(hosted, 'claude');

        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({
          error: 'Run this command on the machine hosting cezar.',
          command: "'claude' update",
        });
        expect(openTerminal).not.toHaveBeenCalled();
      } finally {
        if (prev === undefined) delete process.env.CEZ_CLAUDE_BIN;
        else process.env.CEZ_CLAUDE_BIN = prev;
      }
    });

    it('strips host binary paths from the 409 command for a paired phone', async () => {
      const prev = process.env.CEZ_CLAUDE_BIN;
      process.env.CEZ_CLAUDE_BIN = '/Users/someone/.local/bin/claude';
      try {
        const openTerminal = vi.fn(async () => true);
        const found = (executable: string): InstalledCli => ({ executable, path: executable, method: 'native' });
        const instance = app({ openTerminal, providerAuth: service({}, undefined, undefined, found) });
        const response = await runInRelayScope({ deviceId: 'phone-1' }, () => update(instance, 'claude'));

        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({
          error: 'Run this command on the machine hosting cezar.',
          command: "'claude' update",
        });
        expect(openTerminal).not.toHaveBeenCalled();
      } finally {
        if (prev === undefined) delete process.env.CEZ_CLAUDE_BIN;
        else process.env.CEZ_CLAUDE_BIN = prev;
      }
    });

    it('answers 409 plus command when no terminal opens', async () => {
      const response = await update(app({ openTerminal: async () => false }), 'claude');

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: 'No terminal emulator could be opened. Run this command manually.',
        command: "'claude' update",
      });
    });

    it('rejects an unknown provider', async () => {
      expect((await update(app(), 'nope')).status).toBe(400);
    });
  });

  it('POST returns 409 plus command when the terminal launcher returns false', async () => {
    const openTerminal = vi.fn(async () => false);
    const response = await connect(app({
      providerAuth: service({ codex: 'disconnected' }),
      openTerminal,
    }), 'codex');

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'No terminal emulator could be opened. Run this command manually.',
      command: "'codex' login",
    });
    expect(openTerminal).toHaveBeenCalledOnce();
  });

  it('POST returns the manual command when the terminal launcher rejects', async () => {
    const openTerminal = vi.fn(async () => {
      throw new Error('private launcher failure');
    });
    const response = await connect(app({
      providerAuth: service({ codex: 'disconnected' }),
      openTerminal,
    }), 'codex');

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'No terminal emulator could be opened. Run this command manually.',
      command: "'codex' login",
    });
    expect(openTerminal).toHaveBeenCalledOnce();
  });

  it.each([{}, { provider: 'other' }, { provider: 1 }])('rejects invalid body %# with 400', async (body) => {
    const response = await apiRequest(app(), '/api/v1/providers/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: `provider must be one of ${RUNNER_IDS.join(', ')}` });
  });

  it('never places request-controlled text in the opened command', async () => {
    const openTerminal = vi.fn(async () => true);
    const injected = 'codex; touch /tmp/request-controlled';
    const response = await connect(app({ openTerminal }), injected);

    expect(response.status).toBe(400);
    expect(openTerminal).not.toHaveBeenCalled();
  });
});
