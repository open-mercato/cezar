import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentAccountStatusResponseSchema, agentFallbackPolicySchema, agentProfileSchema } from '@open-mercato/cezar-contract';
import type { AgentAccountStatusResponse, AgentProfilesResponse, AgentProfileResponse } from '@open-mercato/cezar-contract';
import { agentAccountsPath } from '../paths.ts';
import { runInRelayScope } from '../relay/scope.ts';
import { RunStore } from '../runs/store.ts';
import { RunManager } from '../workflows/run.ts';
import { loadAgentAccounts, mergeWriteAgentAccounts } from '../workspace/agent-accounts.ts';
import * as agentAccounts from '../workspace/agent-accounts.ts';
import { replaceApiKeyAccount } from '../workspace/agent-api-keys.ts';
import { putAgentFallbackPolicy } from '../workspace/agent-fallback.ts';
import { clearProjectProbeCache, listProjects, registerProject } from '../workspace/projects.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { resolveProfileEnvForRoot } from '../workspace/agent-profiles.ts';
import { buildChildEnv } from '../core/agent-env.ts';
import { managedClaudeLaunchAuth } from '../core/process-launch.ts';
import { apiKeySession } from '../core/api-key-session.ts';
import { managerAccountLimit } from '../managers/account-limit.ts';
import { PROFILE_CAPABLE_PROVIDERS } from '../core/agent-profiles.ts';
import { ProviderAuthService } from '../core/provider-auth.ts';
import { RunnerModelCatalog } from '../core/runner-model-catalog.ts';
import { ProjectContexts } from './project-context.ts';
import { unavailableProviderMessage, withSelectedAccounts } from './provider-action-gate.ts';
import { createApp, WorkspaceEventBus, type ServerDeps } from './server.ts';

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
// real `junie` process — on a machine with Junie installed and logged in, that handshake is slow
// enough to blow past `vi.waitFor`'s default timeout before the boot warm-up settles (#M3 review,
// same bug as providers-api.test.ts / provider-auth-runtime.test.ts / provider-action-gating.test.ts).
vi.mock('../core/junie-auth-probe.ts', () => ({
  probeJunieAuthentication: vi.fn(async () => ({ connected: true })),
}));

/**
 * `/api/v1/workspace/agent-profiles` (spec 2026-07-29-agent-profiles): extra config dirs for a
 * second login of the same agent CLI.
 *
 * Workspace-level and single-mount — an account belongs to the person and the machine. Writing is
 * a local-machine capability on the same terms as `PUT /api/v1/agent-config/:id`.
 */
describe('agent profiles API', () => {
  const saved = {
    home: process.env.CEZ_HOME,
    remote: process.env.CEZ_REMOTE,
    remoteAgentAccounts: process.env.CEZ_REMOTE_AGENT_ACCOUNTS,
    browseRoot: process.env.CEZ_BROWSE_ROOT,
    dryRun: process.env.CEZ_DRY_RUN,
  };
  let home: string;
  let repoRoot: string;
  let store: RunStore;

  beforeEach(() => {
    home = mkdtempSync(join(realpathSync(tmpdir()), 'cez-profiles-home-'));
    repoRoot = mkdtempSync(join(realpathSync(tmpdir()), 'cez-profiles-repo-'));
    process.env.CEZ_HOME = home;
    process.env.CEZ_BROWSE_ROOT = home;
    delete process.env.CEZ_REMOTE;
    delete process.env.CEZ_REMOTE_AGENT_ACCOUNTS;
    // Deterministic on any machine: no real agent CLIs are probed.
    process.env.CEZ_DRY_RUN = '1';
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    clearProjectProbeCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    store.flush();
    // Boot warming can still be writing into `home` as the test ends; retry instead of ENOTEMPTY.
    for (const dir of [home, repoRoot]) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    for (const [key, value] of [
      ['CEZ_HOME', saved.home],
      ['CEZ_REMOTE', saved.remote],
      ['CEZ_REMOTE_AGENT_ACCOUNTS', saved.remoteAgentAccounts],
      ['CEZ_BROWSE_ROOT', saved.browseRoot],
      ['CEZ_DRY_RUN', saved.dryRun],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const makeApp = (over: Partial<ServerDeps> = {}) =>
    createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test', ...over });

  const list = async (): Promise<AgentProfilesResponse> => {
    const res = await apiRequest(makeApp(), '/api/v1/workspace/agent-profiles');
    expect(res.status).toBe(200);
    return (await res.json()) as AgentProfilesResponse;
  };

  const send = async (method: string, path: string, body?: unknown) => {
    const res = await apiRequest(makeApp(), path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as AgentProfileResponse & { error?: string } };
  };

  /** A directory that looks like a real Claude config dir, so `looksValid` is true. */
  const claudeDir = (name: string): string => {
    const dir = join(home, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), '{}', 'utf8');
    return dir;
  };

  describe('API-key account', () => {
    const route = '/api/v1/workspace/agent-profiles/api-key';
    const endpoint = 'https://api.openai.com/v1';
    const gateway = 'https://gateway.example.test/v1';
    const key = 'fixture-original-key';
    const replacement = 'fixture-replacement-key';
    const model = 'vendor/model';
    const fetcher = vi.fn<typeof fetch>();
    const models = () => Response.json({ data: [{ id: model }] });
    const inference = () => Response.json({
      id: 'resp_fixture', object: 'response', status: 'completed', model,
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }],
    });

    beforeEach(() => {
      fetcher.mockReset();
      fetcher.mockImplementation(async (_url, init) => new Headers(init?.headers).get('authorization') === `Bearer ${key}`
        ? models()
        : Response.json({ message: 'Bad key' }, { status: 403 }));
      vi.stubGlobal('fetch', fetcher);
    });

    it('refuses task admission when the vault belongs to an older account incarnation', async () => {
      const { body: { profile } } = await send('POST', route, {
        provider: 'codex', endpoint, key, label: 'Gateway',
      });
      const auth = { profileStatus: vi.fn(), forgetProfileStatus: vi.fn() };
      const judge = () => withSelectedAccounts({ providers: [{ provider: 'codex', status: 'connected' }] },
        ['codex'], { profileFor: () => profile.id }, auth);
      expect(unavailableProviderMessage(['codex'], await judge())).toBeNull();
      await mergeWriteAgentAccounts((accounts) => {
        accounts.accounts.find(({ id }) => id === profile.id)!.apiKeyIncarnation = '5eb4a489-0fde-4916-9791-ecf20f493511';
      });
      expect(unavailableProviderMessage(['codex'], await judge())).toEqual(expect.stringContaining('account "Gateway" is not signed in'));
      expect(auth.profileStatus).not.toHaveBeenCalled();
    });

    it('uses the project backup for a held implicit account and honors an explicit pick', async () => {
      const create = (label: string, key: string, saveWithoutCredit = false) =>
        send('POST', route, { provider: 'codex', endpoint, key, label, saveWithoutCredit });
      fetcher.mockImplementation(async (_url, init) => {
        const auth = new Headers(init?.headers).get('authorization');
        if (auth === `Bearer ${key}`) return models();
        return new Response(null, { status: auth?.startsWith('Bearer fixture-held-') ? 402 : 401 });
      });
      const primary = (await create('Primary', 'fixture-held-primary', true)).body.profile;
      const heldBackup = (await create('Held backup', 'fixture-held-backup', true)).body.profile;
      const backup = (await create('Backup', key)).body.profile;
      await mergeWriteAgentAccounts((accounts) => { accounts.defaults.codex = primary.id; });

      const startRun = vi.fn((_workflow: unknown, input: { task: string }) =>
        store.createRun({ title: input.task, workflow: 'quick-task', task: input.task, steps: [] }));
      const app = makeApp({ manager: { startRun, accountHolds: () => ({ deadline: new Set<string>() }) } as unknown as RunManager });
      const start = (agentProfile?: string) => apiRequest(app, '/api/v1/runs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ task: 'Do the work', workflow: 'quick-task', runner: 'codex', model: 'primary/model', agentProfile }),
      });

      expect((await start()).status).toBe(409);
      await putAgentFallbackPolicy(repoRoot, {
        expectedRevision: 0, expectedIncarnation: null, enabled: true,
        candidates: [
          { provider: 'codex', profileId: heldBackup.id },
          { provider: 'codex', profileId: backup.id, model: 'backup/model' },
        ],
      });
      expect((await start(primary.id)).status).toBe(409);
      expect(startRun).not.toHaveBeenCalled();
      expect((await start()).status).toBe(201);
      const { addedAt: agentProfileAddedAt, apiKeyIncarnation: agentProfileIncarnation } =
        (await loadAgentAccounts()).accounts.find((account) => account.id === backup.id)!;
      expect(startRun).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        runner: 'codex', agentProfile: backup.id, agentProfileAddedAt, agentProfileIncarnation, model: 'backup/model',
        startupFallback: { from: 'codex · Primary', to: 'codex · Backup' },
      }));
      expect((await start(backup.id)).status).toBe(201);
      expect(startRun).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
        runner: 'codex', agentProfile: backup.id, agentProfileAddedAt, agentProfileIncarnation, model: 'primary/model',
      }));

      await mergeWriteAgentAccounts((accounts) => { accounts.defaults.codex = backup.id; });
      expect((await start()).status).toBe(201);
      expect(startRun).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
        runner: 'codex', agentProfile: backup.id, agentProfileAddedAt, agentProfileIncarnation, model: 'primary/model',
      }));
    });

    it('checks before creating, isolates the key and keeps it through a failed replacement', async () => {
      const bad = await send('POST', route, { provider: 'codex', endpoint, key: replacement, label: 'Gateway' });
      expect(bad).toMatchObject({ status: 422, body: { problem: 'invalid-key' } });
      expect((await loadAgentAccounts()).accounts).toEqual([]);

      const created = await send('POST', route, { provider: 'codex', endpoint, key, label: 'Gateway' });
      expect(created.status).toBe(201);
      expect(fetcher.mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true);
      const profile = created.body.profile;
      expect(profile.apiKey).toEqual({ endpoint, state: 'connected', lastFour: '-key', models: [model] });
      expect(agentProfileSchema.parse(profile)).toHaveProperty('endpointModels', [model]);
      expect(profile.status).toMatchObject({ status: 'connected', profileId: profile.id });
      expect(JSON.stringify(await list())).not.toContain(key);
      const file = join(profile.path, 'config.toml');
      expect(readFileSync(file, 'utf8')).toContain('wire_api = "responses"');
      expect(readFileSync(file, 'utf8')).not.toContain(key);
      const vaultFile = join(home, 'agent-credentials', `codex-${profile.id}.json`);
      expect(readFileSync(vaultFile, 'utf8')).not.toContain(key);
      const { env } = await resolveProfileEnvForRoot(repoRoot, 'codex', profile.id);
      expect(env.CEZAR_ENDPOINT_API_KEY).toBe(key);
      expect(buildChildEnv({ backend: 'codex', extraEnv: env }).CEZAR_ENDPOINT_API_KEY).toBeUndefined();
      expect(buildChildEnv({ backend: 'codex', source: { CEZ_AGENT_ENV_FULL: '1', ...env } }).CEZAR_ENDPOINT_API_KEY).toBeUndefined();
      expect((await resolveProfileEnvForRoot(repoRoot, 'claude')).env).toEqual({});
      const replaceRoute = `/api/v1/workspace/agent-profiles/${profile.id}/api-key`;
      expect((await send('PUT', replaceRoute, { endpoint, key: replacement })).body).toMatchObject({ problem: 'probe-required' });
      fetcher.mockImplementationOnce(async () => models());
      expect(await send('PUT', replaceRoute, { endpoint, key: replacement, model, allowInference: true }))
        .toMatchObject({ status: 422, body: { problem: 'model-check-failed' } });
      for (const [status, problem] of [[401, 'invalid-key'], [402, 'no-credit'], [403, 'invalid-key']] as const) {
        fetcher.mockImplementationOnce(async () => new Response(null, { status }));
        const failed = await send('PUT', replaceRoute, { endpoint, key: replacement, model, allowInference: true, saveWithoutCredit: true });
        expect(failed).toMatchObject({ status: 422, body: { problem } });
      }
      expect((await resolveProfileEnvForRoot(repoRoot, 'codex', profile.id)).env.CEZAR_ENDPOINT_API_KEY).toBe(key);

      const events: unknown[] = [];
      const session = apiKeySession('codex', { cwd: repoRoot, env, userPrompt: 'test' }, (event) => events.push(event));
      session?.onEvent({ type: 'error', message: `unexpected status 402 Payment Required: ${key}` });
      await expect(session?.settle(Promise.reject(new Error(`unexpected status 402: ${key}`)))).rejects.toThrow('credit balance is too low');
      expect(JSON.stringify(events)).not.toContain(key);
      expect((await managerAccountLimit(() => undefined, 'codex', profile.id)).endpointState).toBe('no-credit');
      expect((await list()).profiles.find((item) => item.id === profile.id)?.apiKey?.state).toBe('no-credit');
      expect(() => apiKeySession('codex', { cwd: repoRoot, env: { CEZAR_ENDPOINT_STATE: 'no-credit' }, userPrompt: 'test' })).toThrow('credit balance is too low');

      const statusRoute = `/api/v1/workspace/agent-profiles/${profile.id}/status?refresh=1&recheck=1`;
      const recheckRoute = `${replaceRoute}/recheck`;
      fetcher.mockClear();
      expect(await (await apiRequest(makeApp(), statusRoute)).json()).toMatchObject({ status: { status: 'disconnected' } });
      expect(fetcher).not.toHaveBeenCalled();
      fetcher.mockImplementationOnce(async () => models());
      expect(await send('POST', recheckRoute, { allowInference: true, model })).toMatchObject({ status: 422, body: { problem: 'model-check-failed' } });
      fetcher.mockImplementationOnce(async () => new Response(null, { status: 402 }));
      expect(await send('POST', recheckRoute, { allowInference: true, model })).toMatchObject({ status: 422, body: { problem: 'no-credit' } });
      expect((await managerAccountLimit(() => undefined, 'codex', profile.id)).endpointState).toBe('no-credit');
      fetcher.mockImplementationOnce(async () => inference());
      expect((await send('POST', recheckRoute, { allowInference: true, model })).body.profile.apiKey?.state).toBe('connected');

      fetcher.mockImplementationOnce(async () => inference());
      const changed = await send('PUT', replaceRoute, { endpoint: 'https://other.example.test/api', key: replacement, model, allowInference: true });
      expect(changed.body.profile.apiKey?.state).toBe('connected');
      session?.onEvent({ type: 'error', message: 'unexpected status 403 Forbidden' });
      await session?.settle(Promise.resolve({ text: '', toolCalls: [], tokensUsed: 0 }));
      expect((await managerAccountLimit(() => undefined, 'codex', profile.id)).endpointState).toBe('connected');

      const latest = await resolveProfileEnvForRoot(repoRoot, 'codex', profile.id);
      const rejected = apiKeySession('codex', { cwd: repoRoot, env: latest.env, userPrompt: 'test' });
      await expect(rejected?.settle(Promise.reject(new Error('unexpected status 401 Unauthorized')))).rejects.toThrow('authentication failed');
      expect((await list()).profiles.find((item) => item.id === profile.id)?.apiKey?.state).toBe('key-rejected');
      expect(await (await apiRequest(makeApp(), statusRoute)).json()).toMatchObject({ status: { status: 'disconnected' } });
      fetcher.mockImplementationOnce(async () => inference());
      expect((await send('POST', recheckRoute, { allowInference: true, model })).body.profile.apiKey?.state).toBe('connected');

      const out = await send('DELETE', replaceRoute);
      expect(out.body.profile.apiKey?.state).toBe('signed-out');
      expect(out.body.profile.apiKey).not.toHaveProperty('lastFour');
      expect(readFileSync(vaultFile, 'utf8')).not.toContain('ciphertext');
      expect(readFileSync(file, 'utf8')).not.toContain('base_url');
      expect((await loadAgentAccounts()).accounts.map((entry) => entry.id)).toContain(profile.id);
    });

    it('uses Anthropic x-api-key for a compatible Messages endpoint', async () => {
      fetcher.mockImplementation(async (url, init) => {
        expect(String(url)).toBe('https://gateway.example.test/v1/messages');
        const headers = new Headers(init?.headers);
        expect(headers.get('anthropic-version')).toBe('2023-06-01');
        return headers.get('x-api-key') === key
          ? Response.json({ content: [{ type: 'text', text: 'OK' }] })
          : new Response(null, { status: 401 });
      });
      const created = await send('POST', route, {
        provider: 'claude', endpoint: 'https://gateway.example.test/', key, label: 'Endpoint', model, allowInference: true,
      });
      expect(created.status).toBe(201);
      const { id, path } = created.body.profile;
      const { env } = await resolveProfileEnvForRoot(repoRoot, 'claude', id);
      expect(env).toMatchObject({ CLAUDE_CONFIG_DIR: path, ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: '' });
      expect(JSON.parse(readFileSync(join(path, 'settings.json'), 'utf8'))).toEqual({ env: { ANTHROPIC_BASE_URL: 'https://gateway.example.test' } });
      const child = buildChildEnv({ backend: 'claude', extraEnv: env });
      expect(child.ANTHROPIC_API_KEY).toBeUndefined();
      expect(managedClaudeLaunchAuth(env)).toEqual({ provider: 'claude', auth: 'x-api-key', key, baseUrl: 'https://gateway.example.test' });
    });

    it.each(['malformed config', 'missing folder'])('revokes the key despite a %s', async (failure) => {
      const created = await send('POST', route, { provider: 'codex', endpoint, key, label: 'Gateway' });
      const { id, path } = created.body.profile;
      const config = join(path, 'config.toml');
      if (failure === 'malformed config') writeFileSync(config, '[invalid');
      else rmSync(path, { recursive: true, force: true });

      const out = await send('DELETE', `/api/v1/workspace/agent-profiles/${id}/api-key`);
      expect(out).toMatchObject({ status: 200, body: { profile: { apiKey: { state: 'signed-out' } } } });
      expect(readFileSync(join(home, 'agent-credentials', `codex-${id}.json`), 'utf8')).not.toContain('ciphertext');
      expect((await resolveProfileEnvForRoot(repoRoot, 'codex', id)).env).not.toHaveProperty('CEZAR_ENDPOINT_API_KEY');
      if (failure === 'malformed config') {
        expect(out.body).toHaveProperty('warning', expect.any(String));
        expect(readFileSync(config, 'utf8')).toBe('[invalid');
      }
    });

    it.each(['local', 'paired phone'])('revokes the key when %s removes an account whose missing folder cannot be verified', async (client) => {
      const input = { provider: 'codex', endpoint, key, label: 'Gateway' };
      const created = await send('POST', route, input);
      expect(created.status).toBe(201);
      const { id, path } = created.body.profile;
      const vaultFile = join(home, 'agent-credentials', `codex-${id}.json`);
      const { addedAt } = (await loadAgentAccounts()).accounts.find((account) => account.id === id)!;
      expect(existsSync(vaultFile)).toBe(true);
      rmSync(path, { recursive: true, force: true });
      await mergeWriteAgentAccounts((accounts) => {
        accounts.accounts.find((account) => account.id === id)!.configDir = join(home, 'old-agent-homes', id);
      });

      const remove = () => send('DELETE', `/api/v1/workspace/agent-profiles/${id}`);
      expect(await (client === 'paired phone' ? runInRelayScope({ deviceId: 'phone' }, remove) : remove())).toEqual({
        status: 200, body: { removed: true, id },
      });
      expect(existsSync(vaultFile)).toBe(false);
      fetcher.mockClear();
      await expect(replaceApiKeyAccount({ provider: 'codex', id, path, addedAt }, {
        endpoint, key: replacement, model, allowInference: true,
      })).resolves.toBe('check-failed');
      expect(fetcher).not.toHaveBeenCalled();
      expect(existsSync(vaultFile)).toBe(false);
      expect(await send('POST', route, input)).toMatchObject({ status: 201, body: { profile: { id } } });
    });

    it('a paired phone can revoke a managed key without deleting an unverified folder', async () => {
      const created = await send('POST', route, { provider: 'codex', endpoint, key, label: 'Gateway' });
      const { id } = created.body.profile;
      const outside = claudeDir('outside-agent-homes');
      await mergeWriteAgentAccounts((accounts) => {
        accounts.accounts.find((account) => account.id === id)!.configDir = outside;
      });
      const removed = await runInRelayScope({ deviceId: 'phone' }, () => send('DELETE', `/api/v1/workspace/agent-profiles/${id}`));
      expect(removed).toEqual({ status: 200, body: { removed: true, id } });
      expect(existsSync(join(outside, 'settings.json'))).toBe(true);
      expect(existsSync(join(home, 'agent-credentials', `codex-${id}.json`))).toBe(false);
    });

    it('leaves a pre-existing vault record intact when enrollment collides', async () => {
      const input = { provider: 'codex', endpoint, key, label: 'Gateway' };
      const created = await send('POST', route, input);
      const { id, path } = created.body.profile;
      const vaultFile = join(home, 'agent-credentials', `codex-${id}.json`);
      const previous = readFileSync(vaultFile, 'utf8');
      await mergeWriteAgentAccounts((store) => { store.accounts = []; });
      rmSync(path, { recursive: true, force: true });

      expect((await send('POST', route, input)).status).toBe(500);
      expect(existsSync(vaultFile)).toBe(true);
      expect(readFileSync(vaultFile, 'utf8')).toBe(previous);
      expect(existsSync(path)).toBe(false);
    });

    it('checks a custom endpoint only with a model and consent, and can save without credit', async () => {
      fetcher.mockImplementation(async (url, init) => {
        expect(String(url)).toBe(`${gateway}/responses`);
        expect(JSON.parse(String(init?.body))).toEqual({ model, input: 'Hi', max_output_tokens: 16, store: false });
        return Response.json({ message: 'Insufficient funds' }, { status: 402 });
      });
      const input = { provider: 'codex', endpoint: gateway, key, label: 'Endpoint' };
      expect((await send('POST', route, input)).body).toEqual({ problem: 'model-required' });
      for (const allowInference of [undefined, false]) {
        expect((await send('POST', route, { ...input, model, allowInference })).body).toEqual({ problem: 'probe-required' });
      }
      expect(fetcher).not.toHaveBeenCalled();
      expect((await send('POST', route, { ...input, model, allowInference: true })).body).toEqual({ problem: 'no-credit' });
      expect((await loadAgentAccounts()).accounts).toHaveLength(0);
      const saved = await send('POST', route, { ...input, model, allowInference: true, saveWithoutCredit: true });
      expect(saved.body.profile.apiKey).toMatchObject({ state: 'no-credit', models: [model] });
    });

    it.each(['missing', 'public'])('keeps catalog refresh separate from confirmed inference for a %s catalog', async (catalog) => {
      const listedModel = 'new/from-catalog';
      fetcher.mockImplementation(async (url) => String(url).endsWith('/models')
        ? catalog === 'public' ? Response.json({ data: [{ id: listedModel }] }) : new Response(null, { status: 404 })
        : inference());
      const created = await send('POST', route, {
        provider: 'codex', endpoint: gateway, key, model, allowInference: true, label: 'Endpoint',
      });
      expect(created).toMatchObject({ status: 201, body: { profile: { apiKey: { state: 'connected' } } } });

      fetcher.mockClear();
      const { id } = created.body.profile;
      const status = await apiRequest(makeApp(), `/api/v1/workspace/agent-profiles/${id}/status?recheck=1`);
      expect(status.status).toBe(200);
      const body = agentAccountStatusResponseSchema.parse(await status.json());
      expect(body).toMatchObject({ status: { status: 'connected' } });
      expect(body.inferenceRequired).toBe(catalog === 'missing' ? true : undefined);
      expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([[`${gateway}/models`, undefined]]);
      expect((await list()).profiles.find((item) => item.id === id)?.endpointModels).toEqual([catalog === 'public' ? listedModel : model]);
      const paid = await send('POST', `/api/v1/workspace/agent-profiles/${id}/api-key/recheck`, { allowInference: true });
      expect(paid).toMatchObject({ status: 200, body: { profile: { apiKey: { state: 'connected' } } } });
      expect(fetcher.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
    });

    it.each([
      [401, 'invalid-key'],
      [403, 'invalid-key'],
      [402, 'no-credit'],
    ] as const)('reports catalog HTTP %s without changing account sign-in or its models', async (status, problem) => {
      fetcher.mockImplementation(async (url) => String(url).endsWith('/models')
        ? new Response(null, { status })
        : inference());
      const created = await send('POST', route, {
        provider: 'codex', endpoint: gateway, key, model, allowInference: true, label: 'Endpoint',
      });
      expect(created.status).toBe(201);
      fetcher.mockClear();

      const { id } = created.body.profile;
      const response = await apiRequest(makeApp(), `/api/v1/workspace/agent-profiles/${id}/status?recheck=1`);
      expect(response.status).toBe(200);
      expect(agentAccountStatusResponseSchema.parse(await response.json())).toMatchObject({
        status: { status: 'connected' }, modelRefreshProblem: problem,
      });
      expect((await list()).profiles.find((item) => item.id === id)?.apiKey).toMatchObject({
        state: 'connected', models: [model],
      });
      expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([[`${gateway}/models`, undefined]]);
    });

    it('refuses invalid URLs and does not send keys across redirects', async () => {
      const input = { provider: 'codex', key };
      for (const endpoint of ['http://gateway.example.test/api', 'https://user:pass@gateway.example.test', 'https://gateway.example.test/?key=abc']) {
        expect((await send('POST', route, { ...input, endpoint })).body).toEqual({ problem: 'invalid-url' });
      }
      expect(fetcher).not.toHaveBeenCalled();
      fetcher.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://elsewhere.test' } }));
      expect((await send('POST', route, { ...input, endpoint })).body).toEqual({ problem: 'invalid-url' });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledWith(`${endpoint}/models`, expect.objectContaining({ redirect: 'manual' }));
    });
  });

  describe('fallback policy project availability', () => {
    const path = '/api/v1/workspace/agent-profiles/fallback-policy';
    const request = (app: ReturnType<typeof makeApp>, method: 'GET' | 'PUT', projectId: string, revision = 0, incarnation: string | null = null) =>
      apiRequest(app, method === 'GET' ? `${path}?projectId=${projectId}` : path, {
        method,
        ...(method === 'PUT' ? {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId, expectedRevision: revision, expectedIncarnation: incarnation,
            enabled: false, candidates: [] }),
        } : {}),
      });

    it.each([['missing', 'GET'], ['missing', 'PUT'], ['file', 'GET'], ['file', 'PUT']] as const)('rejects a %s root on %s without changing policy', async (state, method) => {
      const project = await registerProject(repoRoot);
      const app = makeApp();
      const saved = await request(app, 'PUT', project.id);
      expect(saved.status).toBe(200);
      const policy = agentFallbackPolicySchema.parse(await saved.json());
      const before = readFileSync(join(home, 'agent-fallback.json'), 'utf8');
      rmSync(repoRoot, { recursive: true, force: true });
      if (state === 'file') writeFileSync(repoRoot, 'not a directory');

      const response = await request(app, method, project.id, policy.revision, policy.incarnation);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: `project folder not found: ${project.id}` });
      expect(readFileSync(join(home, 'agent-fallback.json'), 'utf8')).toBe(before);

      // The gate checks current disk state: restoring the directory restores access.
      rmSync(repoRoot, { force: true });
      mkdirSync(repoRoot);
      expect((await request(app, 'GET', project.id)).status).toBe(200);
      expect((await request(app, 'PUT', project.id, policy.revision, policy.incarnation)).status).toBe(200);
    });

    it.each(['GET', 'PUT'] as const)('preserves unknown-project 404 and hosted 409 for %s', async (method) => {
      const app = makeApp();
      const unknown = await request(app, method, 'unknown-project');
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toEqual({ error: 'unknown project: unknown-project' });
      process.env.CEZ_REMOTE = '1';
      const hosted = await request(makeApp(), method, 'unknown-project');
      expect(hosted.status).toBe(409);
      expect(await hosted.json()).toEqual({ error: 'agent fallback is local-only' });
    });

    it.each(['GET', 'PUT'] as const)('lets an opted-in hosted cockpit (CEZ_REMOTE_AGENT_ACCOUNTS=1) past the gate for %s (#2332)', async (method) => {
      process.env.CEZ_REMOTE = '1';
      process.env.CEZ_REMOTE_AGENT_ACCOUNTS = '1';
      const res = await request(makeApp(), method, 'unknown-project');
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'unknown project: unknown-project' });
    });
  });

  describe('GET', () => {
    it('lists only the discovered defaults out of the box - the zero-config state', async () => {
      const body = await list();
      expect(body.editable).toBe(true);
      expect(body.profiles.every((p) => p.isDefault)).toBe(true);
      expect(body.profiles.map((p) => p.provider)).toEqual(['claude', 'codex', 'opencode', 'cursor', 'pi', 'junie', 'copilot', 'omp', 'antigravity', 'gemini', 'kimi', 'vibe']);
      expect(body.profiles.every((p) => p.id === 'default')).toBe(true);
    });

    it('names the providers that can carry an account at all - OpenCode cannot', async () => {
      expect((await list()).profileCapableProviders).toEqual(['claude', 'codex', 'omp', 'kimi']);
    });

    it('reports each account\'s folder state, and does not refuse one that is missing', async () => {
      const real = claudeDir('claude-klaudiusz');
      await send('POST', '/api/v1/workspace/agent-profiles', { provider: 'claude', configDir: real });
      await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label: 'not yet',
        configDir: join(home, 'claude-later'),
      });
      const stored = (await list()).profiles.filter((p) => !p.isDefault);
      expect(stored.find((p) => p.path === real)).toMatchObject({ exists: true, looksValid: true });
      // "Add account → Connect → the CLI creates the folder" is the real first-run flow, so a
      // dir that is not there yet is listed honestly rather than rejected.
      expect(stored.find((p) => p.label === 'not yet')).toMatchObject({ exists: false, looksValid: false });
    });

    it('never spawns a CLI for the listing — auth arrives from the per-account route', async () => {
      const { body: created } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: claudeDir('claude-klaudiusz'),
      });
      // Under CEZ_DRY_RUN the peek answers from its own short-circuit, so assert the SHAPE
      // contract instead: whatever the listing carries, the dedicated route is what probes.
      const res = await apiRequest(
        makeApp(),
        `/api/v1/workspace/agent-profiles/${created.profile.id}/status`,
      );
      expect(res.status).toBe(200);
      const { status } = (await res.json()) as { status: { provider: string; profileId?: string } };
      expect(status.provider).toBe('claude');
      expect(status.profileId).toBe(created.profile.id);
    });
  });

  describe('POST', () => {
    it('allocates a slug from the label, echoing the folder as written', async () => {
      const { status, body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label: 'Work account',
        configDir: '~/.claude-klaudiusz',
      });
      expect(status).toBe(201);
      expect(body.profile).toMatchObject({
        id: 'work-account',
        provider: 'claude',
        label: 'Work account',
        configDir: '~/.claude-klaudiusz',
        isDefault: false,
      });
      // `~` is stored as written and expanded only for `path`.
      expect(body.profile.path.startsWith('~')).toBe(false);
    });

    it('falls back to the folder name when no label is given', async () => {
      const { body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: '~/.claude-klaudiusz',
      });
      expect(body.profile.id).toBe('claude-klaudiusz');
    });

    it('never allocates the reserved `default` id', async () => {
      const { body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label: 'default',
        configDir: claudeDir('somewhere'),
      });
      expect(body.profile.id).not.toBe('default');
    });

    it('refuses OpenCode — its credentials do not follow its config dir', async () => {
      const { status, body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'opencode',
        configDir: claudeDir('oc'),
      });
      expect(status).toBe(400);
      expect(body.error).toContain('more than one account');
      expect((await loadAgentAccounts()).accounts).toEqual([]);
    });

    it('refuses a relative folder — it would resolve against a throwaway worktree', async () => {
      const { status, body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: 'relative/dir',
      });
      expect(status).toBe(400);
      expect(body.error).toContain('absolute');
    });

    it('refuses the agent\'s own default folder — that is not a second account', async () => {
      const { status, body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: (await list()).profiles.find((p) => p.provider === 'claude')!.path,
      });
      expect(status).toBe(409);
      expect(body.error).toContain('default folder');
    });

    it('refuses a folder another account already uses, seeing through the spelling', async () => {
      const dir = claudeDir('claude-klaudiusz');
      await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label: 'Work',
        configDir: dir,
      });
      // Same directory, different string — two accounts sharing one session store would make
      // "which account am I on?" unanswerable.
      const { status, body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label: 'Also work',
        configDir: `${dir}/`,
      });
      expect(status).toBe(409);
      expect(body.error).toContain('already used by "Work"');
    });

    it('lets two DIFFERENT providers be added independently', async () => {
      expect((await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: claudeDir('claude-klaudiusz'),
      })).status).toBe(201);
      expect((await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'codex',
        configDir: claudeDir('codex-klaudiusz'),
      })).status).toBe(201);
      expect((await loadAgentAccounts()).accounts).toHaveLength(2);
    });

    it('400s an unknown key rather than dropping it silently', async () => {
      const { status } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: '/tmp/x',
        totalNonsense: 12345,
      });
      expect(status).toBe(400);
    });
  });

  describe('PATCH', () => {
    const create = async (label: string, dir: string) => {
      const { body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label,
        configDir: dir,
      });
      return body.profile;
    };

    it('renames without touching the folder', async () => {
      const profile = await create('Work', claudeDir('claude-klaudiusz'));
      const { status, body } = await send('PATCH', `/api/v1/workspace/agent-profiles/${profile.id}`, {
        label: 'Client A',
      });
      expect(status).toBe(200);
      expect(body.profile).toMatchObject({ id: profile.id, label: 'Client A', configDir: profile.configDir });
    });

    it('repoints the folder', async () => {
      const profile = await create('Work', claudeDir('claude-klaudiusz'));
      const moved = claudeDir('claude-moved');
      const { status, body } = await send('PATCH', `/api/v1/workspace/agent-profiles/${profile.id}`, {
        configDir: moved,
      });
      expect(status).toBe(200);
      expect(body.profile.path).toBe(moved);
    });

    it.each(['folder', 'label'])('does not patch a replacement API-key account’s %s', async (field) => {
      const profile = await create('Work', claudeDir('claude-old'));
      const configDir = claudeDir('new-api-key-account');
      const realWrite = mergeWriteAgentAccounts;
      const replace = vi.spyOn(agentAccounts, 'mergeWriteAgentAccounts').mockImplementationOnce(async (mutate) => {
        await realWrite((store) => {
          const entry = store.accounts.find(({ id }) => id === profile.id)!;
          // A replacement may reuse both the slug and timestamp.
          Object.assign(entry, { configDir, label: 'New account', apiKeyAccount: true,
            apiKeyIncarnation: '5eb4a489-0fde-4916-9791-ecf20f493511' });
        });
        return realWrite(mutate);
      });
      try {
        const change = field === 'folder' ? { configDir: claudeDir('claude-moved') } : { label: 'Stale label' };
        expect((await send('PATCH', `/api/v1/workspace/agent-profiles/${profile.id}`, change)).status).toBe(409);
        expect((await loadAgentAccounts()).accounts.find(({ id }) => id === profile.id))
          .toMatchObject({ configDir, label: 'New account', apiKeyAccount: true });
      } finally {
        replace.mockRestore();
      }
    });

    it('refuses a folder another account already uses', async () => {
      await create('Work', claudeDir('claude-klaudiusz'));
      const second = await create('Client', claudeDir('claude-client'));
      const { status } = await send('PATCH', `/api/v1/workspace/agent-profiles/${second.id}`, {
        configDir: join(home, 'claude-klaudiusz'),
      });
      expect(status).toBe(409);
    });

    it('allows a no-op repoint of an account onto its OWN folder', async () => {
      const dir = claudeDir('claude-klaudiusz');
      const profile = await create('Work', dir);
      const { status } = await send('PATCH', `/api/v1/workspace/agent-profiles/${profile.id}`, {
        configDir: dir,
      });
      expect(status).toBe(200);
    });

    it('404s an unknown id and rewrites nothing (read-first)', async () => {
      await create('Work', claudeDir('claude-klaudiusz'));
      const before = readFileSync(agentAccountsPath(), 'utf8');
      const { status, body } = await send('PATCH', '/api/v1/workspace/agent-profiles/nope', { label: 'x' });
      expect(status).toBe(404);
      expect(body.error).toContain('unknown account');
      expect(readFileSync(agentAccountsPath(), 'utf8')).toBe(before);
    });

    it('400s an empty body', async () => {
      const profile = await create('Work', claudeDir('claude-klaudiusz'));
      expect((await send('PATCH', `/api/v1/workspace/agent-profiles/${profile.id}`, {})).status).toBe(400);
    });
  });

  describe('DELETE', () => {
    it('deregisters, leaving the folder untouched', async () => {
      const dir = claudeDir('claude-klaudiusz');
      const { body: created } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: dir,
      });
      const { status, body } = await send('DELETE', `/api/v1/workspace/agent-profiles/${created.profile.id}`);
      expect(status).toBe(200);
      expect(body).toEqual({ removed: true, id: created.profile.id });
      expect((await loadAgentAccounts()).accounts).toEqual([]);
      expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{}');
    });

    it('scrubs every project reference in the SAME write, so no dangling id is observable', async () => {
      const first = await registerProject(repoRoot);
      const { body: created } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: claudeDir('claude-klaudiusz'),
      });
      await mergeWriteAgentAccounts((s) => {
        s.selections[first.root] = { claude: created.profile.id, codex: 'kept' };
      });

      await send('DELETE', `/api/v1/workspace/agent-profiles/${created.profile.id}`);

      expect((await loadAgentAccounts()).selections[first.root]).toEqual({ codex: 'kept' });
    });

    it('drops the whole selection object when the deleted account was its only key', async () => {
      const first = await registerProject(repoRoot);
      const { body: created } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: claudeDir('claude-klaudiusz'),
      });
      await mergeWriteAgentAccounts((store) => {
        store.selections[first.root] = { claude: created.profile.id };
      });
      await send('DELETE', `/api/v1/workspace/agent-profiles/${created.profile.id}`);
      const raw = JSON.parse(readFileSync(agentAccountsPath(), 'utf8')) as {
        selections: Record<string, unknown>;
      };
      // The whole row goes when its last account does — no empty object left behind.
      expect(raw.selections[first.root]).toBeUndefined();
    });

    it('404s an unknown id', async () => {
      expect((await send('DELETE', '/api/v1/workspace/agent-profiles/nope')).status).toBe(404);
    });
  });

  describe('PUT selection — which account a project uses', () => {
    const create = async (label: string) => {
      const { body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label,
        configDir: claudeDir(`claude-${label}`),
      });
      return body.profile;
    };
    const select = (projectId: string, provider: string, profileId: string | null) =>
      send('PUT', '/api/v1/workspace/agent-profiles/selection', { projectId, provider, profileId });

    it('stores the choice keyed by the project\'s ROOT, not its slug', async () => {
      const project = await registerProject(repoRoot);
      const account = await create('work');

      const { status, body } = await select(project.id, 'claude', account.id);
      expect(status).toBe(200);
      // Keyed by root, so the selection survives the registry being rebuilt under a new slug.
      expect((body as unknown as { selections: Record<string, unknown> }).selections).toEqual({
        [project.root]: { claude: account.id },
      });
      expect((await loadAgentAccounts()).selections[project.root]).toEqual({ claude: account.id });
    });

    it('is carried back by the listing, so one query serves every account surface', async () => {
      const project = await registerProject(repoRoot);
      const account = await create('work');
      await select(project.id, 'claude', account.id);
      expect((await list()).selections).toEqual({ [project.root]: { claude: account.id } });
    });

    it('clears to the discovered account on null, storing absence rather than "default"', async () => {
      const project = await registerProject(repoRoot);
      const account = await create('work');
      await select(project.id, 'claude', account.id);

      await select(project.id, 'claude', null);
      const raw = JSON.parse(readFileSync(agentAccountsPath(), 'utf8')) as {
        selections: Record<string, unknown>;
      };
      // The row goes entirely when its last provider is cleared — never `{"claude":"default"}`.
      expect(raw.selections[project.root]).toBeUndefined();
    });

    it('treats the reserved `default` id as "clear" too', async () => {
      const project = await registerProject(repoRoot);
      const account = await create('work');
      await select(project.id, 'claude', account.id);
      await select(project.id, 'claude', 'default');
      expect((await loadAgentAccounts()).selections[project.root]).toBeUndefined();
    });

    it('leaves the other providers alone — one key per write', async () => {
      const project = await registerProject(repoRoot);
      const claude = await create('work');
      const { body: codex } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'codex',
        label: 'cx',
        configDir: claudeDir('codex-klaudiusz'),
      });
      await select(project.id, 'claude', claude.id);
      await select(project.id, 'codex', codex.profile.id);
      await select(project.id, 'claude', null);
      expect((await loadAgentAccounts()).selections[project.root]).toEqual({ codex: codex.profile.id });
    });

    it('accepts the reserved `default` boot alias as the project', async () => {
      const project = await registerProject(repoRoot);
      const account = await create('work');
      const { status } = await select('default', 'claude', account.id);
      expect(status).toBe(200);
      expect((await loadAgentAccounts()).selections[project.root]).toEqual({ claude: account.id });
    });

    // Telemetry d81f8db7: booted into a non-empty registry, the repo is served under a fallback
    // slug with no registry row — the scope resolver accepts it, so this route must too.
    it('accepts the boot project\'s id when the boot repo is not in the registry', async () => {
      const other = mkdtempSync(join(realpathSync(tmpdir()), 'cez-profiles-other-'));
      try {
        await registerProject(other);
        const account = await create('work');
        const { bootProject: bootId, projects } = await (await apiRequest(makeApp(), '/api/v1/projects')).json() as {
          bootProject: string;
          projects: { id: string }[];
        };
        expect(projects.map((p) => p.id)).not.toContain(bootId);

        const { status } = await select(bootId, 'claude', account.id);
        expect(status).toBe(200);
        expect((await loadAgentAccounts()).selections).toEqual({ [realpathSync(repoRoot)]: { claude: account.id } });
      } finally {
        rmSync(other, { recursive: true, force: true });
      }
    });

    it('404s an unknown project rather than storing an orphan row', async () => {
      await create('work');
      const { status, body } = await select('nope', 'claude', 'work');
      expect(status).toBe(404);
      expect(body.error).toContain('unknown project');
      expect((await loadAgentAccounts()).selections).toEqual({});
    });

    it('400s an unknown account rather than silently degrading to the default', async () => {
      const project = await registerProject(repoRoot);
      const { status, body } = await select(project.id, 'claude', 'never-added');
      expect(status).toBe(400);
      expect(body.error).toContain('unknown claude account');
      expect((await loadAgentAccounts()).selections).toEqual({});
    });

    it('400s an account belonging to a DIFFERENT provider', async () => {
      const project = await registerProject(repoRoot);
      const account = await create('work');
      expect((await select(project.id, 'codex', account.id)).status).toBe(400);
    });
  });

  describe('the listing never pays a CLI spawn (perf contract)', () => {
    // Dry-run short-circuits provider auth entirely, which would make "no spawns" true for the
    // wrong reason. These two cases need the real probe path, with an injected command runner.
    beforeEach(() => {
      delete process.env.CEZ_DRY_RUN;
    });

    it('probes NOTHING while building the listing', async () => {
      // The regression this guards: auth used to be probed inline, costing one shell-out per
      // provider PLUS one per account on every cold load — 2.5s on a real machine with 4 accounts.
      const spawns: string[] = [];
      const app = makeApp({
        providerAuth: new ProviderAuthService({
          runCommand: async (executable) => {
            spawns.push(executable);
            return executable === 'omp'
              ? { stdout: '18.4.2', stderr: '', exitCode: 0 }
              : { stdout: '{"loggedIn":true}', stderr: '', exitCode: 0 };
          },
        }),
      });
      await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: claudeDir('claude-klaudiusz'),
      });

      const res = await apiRequest(app, '/api/v1/workspace/agent-profiles');
      expect(res.status).toBe(200);
      expect(spawns).toEqual([]);
      // …and it says so honestly: no row claims a status it never checked.
      const body = (await res.json()) as { profiles: Array<{ status?: unknown }> };
      expect(body.profiles.every((p) => p.status === undefined)).toBe(true);
    });

    it('the per-account status route is what actually probes', async () => {
      const spawns: string[] = [];
      const app = makeApp({
        providerAuth: new ProviderAuthService({
          runCommand: async (executable) => {
            spawns.push(executable);
            return executable === 'omp'
              ? { stdout: '18.4.2', stderr: '', exitCode: 0 }
              : { stdout: '{"loggedIn":true}', stderr: '', exitCode: 0 };
          },
        }),
      });
      const res = await apiRequest(app, '/api/v1/workspace/agent-profiles/default:claude/status');
      expect(res.status).toBe(200);
      expect(((await res.json()) as { status: { status: string } }).status.status).toBe('connected');
      expect(spawns.length).toBeGreaterThan(0);
    });

    /**
     * …and the reason the listing may serve cache-only is that the cache is WARM by then.
     *
     * The live-server path pre-warms every account at boot — the same `socketHub` gate
     * `refreshHealth` uses, which is why no other suite here spawns anything. Without this the
     * first reader of each row still paid a shell-out; it had only moved off the listing.
     */
    it.each([
      { mode: 'local', remote: false },
      { mode: 'opted-in hosted', remote: true },
    ])('warms every account at boot in $mode mode, extra accounts included', async ({ remote }) => {
      await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label: 'work',
        configDir: claudeDir('claude-klaudiusz'),
      });
      if (remote) {
        process.env.CEZ_REMOTE = '1';
        process.env.CEZ_REMOTE_AGENT_ACCOUNTS = '1';
      }
      const spawns: string[] = [];
      const app = makeApp({
        socketHub: { registerTopic: () => () => undefined, attach: () => undefined, close: () => undefined },
        providerAuth: new ProviderAuthService({
          runCommand: async (executable) => {
            spawns.push(executable);
            return executable === 'omp'
              ? { stdout: '18.4.2', stderr: '', exitCode: 0 }
              : { stdout: '{"loggedIn":true}', stderr: '', exitCode: 0 };
          },
        }),
      });

      // The warm is fire-and-forget, so wait for the account row — the last thing it learns.
      let body: AgentProfilesResponse | undefined;
      await vi.waitFor(async () => {
        const res = await apiRequest(app, '/api/v1/workspace/agent-profiles');
        body = (await res.json()) as AgentProfilesResponse;
        expect(body.profiles.every((p) => p.status !== undefined)).toBe(true);
      });
      // Including the extra account, which `providerAuth.status()` alone would never have covered.
      expect(body!.profiles.find((p) => p.label === 'work')?.status).toMatchObject({
        status: 'connected',
        profileId: 'work',
      });

      // And the listings that follow are served from memory: no further spawn, ever.
      const after = spawns.length;
      for (let i = 0; i < 3; i += 1) await apiRequest(app, '/api/v1/workspace/agent-profiles');
      expect(spawns.length).toBe(after);
    });

    it('re-checking one account does not throw away what it knows about the others', async () => {
      // The regression: a single `forgetProfileStatus()` cleared the whole per-account cache, so
      // "Check again" on one row — or repointing it — made every other account cold again.
      for (const label of ['work', 'other']) {
        await send('POST', '/api/v1/workspace/agent-profiles', {
          provider: 'claude',
          label,
          configDir: claudeDir(`claude-${label}`),
        });
      }
      const spawns: string[] = [];
      const app = makeApp({
        providerAuth: new ProviderAuthService({
          runCommand: async (executable) => {
            spawns.push(executable);
            return executable === 'omp'
              ? { stdout: '18.4.2', stderr: '', exitCode: 0 }
              : { stdout: '{"loggedIn":true}', stderr: '', exitCode: 0 };
          },
        }),
      });
      for (const id of ['work', 'other']) {
        expect((await apiRequest(app, `/api/v1/workspace/agent-profiles/${id}/status`)).status).toBe(200);
      }
      const warmed = spawns.length;

      // Force a re-probe of `work` only.
      await apiRequest(app, '/api/v1/workspace/agent-profiles/work/status?refresh=1');
      expect(spawns.length).toBe(warmed + 1);
      // `other` is still known, so it costs nothing.
      await apiRequest(app, '/api/v1/workspace/agent-profiles/other/status');
      expect(spawns.length).toBe(warmed + 1);
    });

    // New task's verify-before-refuse re-probes with `refresh=1`; only the pane's Check again
    // (`recheck=1`) is the user's word that a dead login was replaced (telemetry 9e4a95db).
    it('lifts a dead login on recheck=1 only, never on a bare refresh=1', async () => {
      await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label: 'work',
        configDir: claudeDir('claude-work'),
      });
      const providerAuth = new ProviderAuthService({
        runCommand: async () => ({ stdout: '{"loggedIn":true}', stderr: '', exitCode: 0 }),
      });
      const app = makeApp({ providerAuth });
      providerAuth.reportProfileAuthFailure('claude', 'work', { definitive: true });

      const statusOf = async (query: string) => {
        const res = await apiRequest(app, `/api/v1/workspace/agent-profiles/work/status?${query}`);
        expect(res.status).toBe(200);
        return ((await res.json()) as AgentAccountStatusResponse).status.status;
      };
      expect(await statusOf('refresh=1')).toBe('disconnected');
      expect(await statusOf('recheck=1')).toBe('connected');
    });
  });

  describe('auth park recovery', () => {
    it.each(['work', 'default'])('rechecks a %s account parked in an unopened project with a partially unreadable index', async (profileId) => {
      if (profileId === 'work') {
        await send('POST', '/api/v1/workspace/agent-profiles', {
          provider: 'claude', label: 'work', configDir: claudeDir('claude-work'),
        });
      }
      const projectRoot = join(home, 'unopened');
      mkdirSync(projectRoot);
      const project = await registerProject(projectRoot);
      const dataDir = join(project.root, '.ai/cezar');
      const parkedStore = RunStore.open(dataDir);
      const run = parkedStore.createRun({ title: 'Parked task', task: 'work', workflow: 'quick-task', steps: [] });
      const at = new Date(Date.now() - 1_000).toISOString();
      parkedStore.updateRun(run.id, { status: 'waiting', idleClosedAt: at, parked: { kind: 'auth', provider: 'claude', profileId, at } });
      parkedStore.flush();
      const indexPath = join(dataDir, 'runs.json');
      const savedRuns = JSON.parse(readFileSync(indexPath, 'utf8')) as unknown[];
      writeFileSync(indexPath, JSON.stringify([...savedRuns, { id: 'unreadable', createdAt: at }]));

      const contexts = new ProjectContexts({ listProjects });
      const workspaceEvents = new WorkspaceEventBus();
      const emit = vi.spyOn(workspaceEvents, 'emit');
      const continueRun = vi.spyOn(RunManager.prototype, 'continueRun').mockReturnValue({ ok: true });
      const disposers: Array<() => void> = [];
      try {
        const app = makeApp({
          contexts, workspaceEvents, onDispose: (dispose) => disposers.push(dispose),
          manager: { resumeAuthParked: () => [] } as unknown as RunManager,
        });
        const routeId = profileId === 'default' ? 'default:claude' : profileId;
        const statusUrl = `/api/v1/workspace/agent-profiles/${routeId}/status`;
        await expect((await apiRequest(app, `${statusUrl}?refresh=1`)).json()).resolves.toMatchObject({ status: { status: 'connected' } });
        expect(emit).not.toHaveBeenCalledWith('account-reconnected', expect.anything());
        expect((await apiRequest(app, `${statusUrl}?recheck=1`)).status).toBe(200);
        await vi.waitFor(() => expect(emit).toHaveBeenCalledWith('account-reconnected', expect.objectContaining({ provider: 'claude', profileId })));
        expect(contexts.peek(project.id)).toBeUndefined();

        const opened = await contexts.context(project.id);
        expect(opened.store.getRun(run.id)?.parked).toBeUndefined();
        expect(continueRun).toHaveBeenCalledWith(run.id, expect.objectContaining({ text: expect.any(String) }), true);
      } finally {
        for (const dispose of disposers.reverse()) dispose();
        contexts.disposeAll();
        continueRun.mockRestore();
      }
    });
  });

  describe('per-account details and files', () => {
    /** A Claude account dir signed in as someone, with a settings.json beside it. */
    const signedIn = (name: string): string => {
      const dir = claudeDir(name);
      writeFileSync(join(dir, '.claude.json'), JSON.stringify({
        oauthAccount: { emailAddress: 'me@example.com', organizationName: 'Acme' },
        primaryApiKey: 'sk-should-not-surface',
      }), 'utf8');
      return dir;
    };
    const create = async (label: string, dir: string) => {
      const { body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label,
        configDir: dir,
      });
      return body.profile;
    };

    it('lists each account\'s OWN user-scope config files', async () => {
      const account = await create('work', signedIn('claude-klaudiusz'));
      const row = (await list()).profiles.find((p) => p.id === account.id)!;
      // Resolved inside THIS account's folder, not the default one's.
      const settings = row.files.find((f) => f.label === 'settings.json');
      expect(settings?.path.startsWith(row.path)).toBe(true);
      expect(settings?.exists).toBe(true);
      // A file the agent has not written yet is listed honestly rather than omitted.
      expect(row.files.find((f) => f.label === 'CLAUDE.md')?.exists).toBe(false);
    });

    it('answers the identity on demand, and only the named fields', async () => {
      const account = await create('work', signedIn('claude-klaudiusz'));
      const res = await apiRequest(makeApp(), `/api/v1/workspace/agent-profiles/${account.id}/details`);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain('me@example.com');
      expect(body).toContain('Acme');
      // The same file holds an api key; it must not ride along.
      expect(body).not.toContain('sk-should-not-surface');
    });

    it('addresses the DISCOVERED account as `default:<provider>`', async () => {
      const res = await apiRequest(makeApp(), '/api/v1/workspace/agent-profiles/default:claude/details');
      expect(res.status).toBe(200);
      // A bare `default` cannot say WHICH agent, so it is not an account.
      const bare = await apiRequest(makeApp(), '/api/v1/workspace/agent-profiles/default/details');
      expect(bare.status).toBe(404);
    });

    it('404s an unknown account', async () => {
      const res = await apiRequest(makeApp(), '/api/v1/workspace/agent-profiles/nope/details');
      expect(res.status).toBe(404);
    });

    it('opens a file named by its catalog id, never by a path', async () => {
      const opened: string[] = [];
      const account = await create('work', signedIn('claude-klaudiusz'));
      const app = makeApp({ openFile: async (path) => { opened.push(path); return true; } });
      const res = await apiRequest(app, `/api/v1/workspace/agent-profiles/${account.id}/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ file: 'claude.user.settings' }),
      });
      expect(res.status).toBe(200);
      expect(opened).toEqual([join(account.path, 'settings.json')]);
    });

    it('opens the account folder itself', async () => {
      const opened: string[] = [];
      const account = await create('work', signedIn('claude-klaudiusz'));
      const app = makeApp({ openFile: async (path) => { opened.push(path); return true; } });
      await apiRequest(app, `/api/v1/workspace/agent-profiles/${account.id}/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ file: 'folder' }),
      });
      expect(opened).toEqual([account.path]);
    });

    it('404s a file id this account does not have — the only addressing the route accepts', async () => {
      const account = await create('work', signedIn('claude-klaudiusz'));
      for (const file of ['codex.user.config', '../../../etc/passwd', '/etc/passwd']) {
        const res = await apiRequest(makeApp(), `/api/v1/workspace/agent-profiles/${account.id}/open`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ file }),
        });
        expect(res.status, file).toBe(404);
      }
    });

    it('refuses a target that cannot act on what is being opened', async () => {
      const account = await create('work', signedIn('claude-klaudiusz'));
      const cases = [
        // A terminal runs `cd <path>`, which is meaningless for a file…
        [{ file: 'claude.user.settings', target: 'terminal' }, 'a terminal opens a folder'],
        // …an agent CLI opens a task worktree, never a config folder…
        [{ file: 'folder', target: 'cli:claude' }, 'agent CLIs open a task worktree'],
        // …and an app this machine does not have cannot be launched.
        [{ file: 'folder', target: 'not-installed-editor' }, 'no such app on this machine'],
      ] as const;
      for (const [body, reason] of cases) {
        const res = await apiRequest(makeApp(), `/api/v1/workspace/agent-profiles/${account.id}/open`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(((await res.json()) as { error: string }).error).toContain(reason);
      }
    });

    it('allows a terminal for the FOLDER, which is the case it does apply to', async () => {
      const account = await create('work', signedIn('claude-klaudiusz'));
      // #820: this reached the REAL launcher and opened a Terminal on whoever ran the suite,
      // sitting in a `cez-profiles-home-*` fixture that `afterEach` had already deleted. Inject
      // the launcher instead — which also lets the assertion say what it means: `not.toBe(400)`
      // passed whether the target was accepted OR the launcher blew up behind it.
      const launched: Array<[string, string]> = [];
      const app = makeApp({
        openApp: async (target, path) => {
          launched.push([target, path]);
          return true;
        },
      });
      const res = await apiRequest(app, `/api/v1/workspace/agent-profiles/${account.id}/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ file: 'folder', target: 'terminal' }),
      });
      expect(res.status).toBe(200);
      expect(launched).toEqual([['terminal', account.path]]);
    });

    it('409s a file the agent has not written yet rather than reporting a false success', async () => {
      const account = await create('work', signedIn('claude-klaudiusz'));
      const res = await apiRequest(makeApp(), `/api/v1/workspace/agent-profiles/${account.id}/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ file: 'claude.user.memory' }),
      });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toContain('CLAUDE.md');
    });
  });

  describe('hosted mode (CEZ_REMOTE)', () => {
    beforeEach(() => {
      process.env.CEZ_REMOTE = '1';
    });

    it('withholds the listing — the absolute paths are the host disclosure', async () => {
      const body = await list();
      expect(body).toMatchObject({ editable: false, profiles: [] });
    });

    it('refuses the identity read — an email is host state a hosted client is not trusted with', async () => {
      const res = await apiRequest(makeApp(), '/api/v1/workspace/agent-profiles/default:claude/details');
      expect(res.status).toBe(409);
    });

    it('409s every mutator and persists nothing', async () => {
      for (const [method, path, payload] of [
        ['POST', '/api/v1/workspace/agent-profiles', { provider: 'claude', configDir: '/tmp/x' }],
        ['PATCH', '/api/v1/workspace/agent-profiles/work', { label: 'x' }],
        ['DELETE', '/api/v1/workspace/agent-profiles/work', undefined],
        ['PUT', '/api/v1/workspace/agent-profiles/selection',
          { projectId: 'default', provider: 'claude', profileId: null }],
        ['POST', '/api/v1/workspace/agent-profiles/default:claude/open', { file: 'folder' }],
      ] as const) {
        const { status, body } = await send(method, path, payload);
        expect(status, `${method} ${path}`).toBe(409);
        expect(body.error).toContain('hosted mode');
      }
      expect((await loadAgentAccounts()).accounts).toEqual([]);
    });

    it('allows account management when the authenticated deployment explicitly opts in', async () => {
      process.env.CEZ_REMOTE_AGENT_ACCOUNTS = '1';
      const { status, body } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude', label: 'Work', configDir: claudeDir('claude-work'),
      });
      expect(status).toBe(201);
      expect(await list()).toMatchObject({
        editable: true,
        profiles: expect.arrayContaining([
          expect.objectContaining({ id: body.profile.id, label: 'Work' }),
        ]),
      });

      const selected = await send('PUT', '/api/v1/workspace/agent-profiles/selection', {
        projectId: null, provider: 'claude', profileId: body.profile.id,
      });
      expect(selected.status).toBe(200);
      expect((selected.body as unknown as { defaults: Record<string, string> }).defaults)
        .toEqual({ claude: body.profile.id });

      const opened = await send('POST', `/api/v1/workspace/agent-profiles/${body.profile.id}/open`, {
        file: 'folder',
      });
      expect(opened.status).toBe(409);
      expect(opened.body.error).toContain('opening account files is disabled');

      const details = await apiRequest(
        makeApp(),
        `/api/v1/workspace/agent-profiles/${body.profile.id}/details`,
      );
      expect(details.status).toBe(200);
    });

    it.each(['POST', 'PATCH'])('rejects live, dead and ancestor symlink escapes through %s', async (method) => {
      process.env.CEZ_REMOTE_AGENT_ACCOUNTS = '1';
      const created = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude', configDir: claudeDir('safe'),
      });
      expect(created.status).toBe(201);
      const before = await loadAgentAccounts();
      const live = join(home, 'live');
      const dead = join(home, 'dead');
      symlinkSync(repoRoot, live, 'dir');
      symlinkSync(join(repoRoot, 'absent'), dead, 'dir');
      for (const configDir of [live, dead, join(live, 'new', 'account'), join(dead, 'new')]) {
        const result = await send(method, method === 'POST'
          ? '/api/v1/workspace/agent-profiles'
          : `/api/v1/workspace/agent-profiles/${created.body.profile.id}`, {
          ...(method === 'POST' ? { provider: 'claude' } : {}), configDir,
        });
        expect(result).toEqual({ status: 400, body: { error: 'folder is outside the browsable root' } });
      }
      expect(await loadAgentAccounts()).toEqual(before);
    });

    it('allows new remote folders and symlinks whose existing ancestor stays inside the root', async () => {
      process.env.CEZ_REMOTE_AGENT_ACCOUNTS = '1';
      const safe = claudeDir('safe-target');
      const link = join(home, 'safe-link');
      symlinkSync(safe, link, 'dir');
      for (const configDir of [join(home, 'new', 'account'), join(link, 'new', 'account')]) {
        const result = await send('POST', '/api/v1/workspace/agent-profiles', {
          provider: 'claude', configDir,
        });
        expect(result.status).toBe(201);
      }
    });

    it('confines remotely supplied folders to CEZ_BROWSE_ROOT without probing outside paths', async () => {
      process.env.CEZ_REMOTE_AGENT_ACCOUNTS = '1';
      const outside = join(realpathSync(tmpdir()), `outside-${Date.now()}`);
      mkdirSync(outside);
      try {
        const missing = `${outside}-missing`;
        const presentResult = await send('POST', '/api/v1/workspace/agent-profiles', {
          provider: 'claude', configDir: outside,
        });
        const missingResult = await send('POST', '/api/v1/workspace/agent-profiles', {
          provider: 'claude', configDir: missing,
        });
        expect(presentResult).toMatchObject({ status: 400 });
        expect(missingResult).toMatchObject({ status: 400 });
        expect(presentResult.body.error).toBe(missingResult.body.error);
        expect((await loadAgentAccounts()).accounts).toEqual([]);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });
  });

  /**
   * The machine-wide default account (spec 2026-07-29-agent-profiles): `projectId: null` on the
   * selection route, so a second login is set up once instead of per checkout.
   */
  describe('PUT selection — the machine-wide default', () => {
    const put = (body: unknown) =>
      send('PUT', '/api/v1/workspace/agent-profiles/selection', body);

    it('writes a default with no project involved, and lists it back', async () => {
      const { body: created } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: claudeDir('claude-klaudiusz'),
      });
      const { status, body } = await put({
        projectId: null,
        provider: 'claude',
        profileId: created.profile.id,
      });
      expect(status).toBe(200);
      expect((body as unknown as { defaults: Record<string, string> }).defaults)
        .toEqual({ claude: created.profile.id });
      // …and it rides on the listing every reader already fetches.
      expect((await list()).defaults).toEqual({ claude: created.profile.id });
      // It is a DEFAULT, so it must not have invented a per-repo selection on the way.
      expect((await list()).selections).toEqual({});
    });

    it('stores a cleared default as ABSENCE, never the reserved id', async () => {
      await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: claudeDir('claude-klaudiusz'),
      });
      await put({ projectId: null, provider: 'claude', profileId: 'claude-klaudiusz' });
      const { body } = await put({ projectId: null, provider: 'claude', profileId: null });
      expect((body as unknown as { defaults: Record<string, string> }).defaults).toEqual({});
      expect(JSON.stringify(await loadAgentAccounts())).not.toContain('"claude":"default"');
    });

    it('refuses an account that does not exist, exactly as the per-repo write does', async () => {
      const { status, body } = await put({
        projectId: null,
        provider: 'claude',
        profileId: 'nope',
      });
      expect(status).toBe(400);
      expect(body.error).toContain('unknown claude account');
    });

    it('leaves a repo that has chosen alone — a default never overrules a choice', async () => {
      const { body: work } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: claudeDir('claude-klaudiusz'),
      });
      const { body: other } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        label: 'Client',
        configDir: claudeDir('claude-client'),
      });
      const project = await registerProject(repoRoot);
      await put({ projectId: project.id, provider: 'claude', profileId: other.profile.id });
      await put({ projectId: null, provider: 'claude', profileId: work.profile.id });

      const listed = await list();
      expect(listed.defaults).toEqual({ claude: work.profile.id });
      expect(listed.selections[project.root]).toEqual({ claude: other.profile.id });
    });
  });

  /**
   * `POST /api/v1/providers/connect` aimed at a NAMED account — the last mile of "add → Connect →
   * signed in", and the branch the cockpit now calls. Connect creates a missing folder (#1918).
   */
  describe('connect, aimed at one account', () => {
    it('opens Cursor sign-in again only on explicit reconnect, preserving normal connected behaviour', async () => {
      const openTerminal = vi.fn(async () => true);
      const app = makeApp({ openTerminal });
      const connect = (reconnect?: unknown) => apiRequest(app, '/api/v1/providers/connect', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'cursor', ...(reconnect === undefined ? {} : { reconnect }) }),
      });
      const normal = await connect();
      expect(await normal.json()).toMatchObject({ opened: false, connected: true });
      expect(openTerminal).not.toHaveBeenCalled();
      const again = await connect(true);
      expect(again.status).toBe(200);
      expect(await again.json()).toMatchObject({ opened: true, command: expect.stringContaining('login') });
      expect(openTerminal).toHaveBeenCalledTimes(1);
      expect((await connect('true')).status).toBe(400);
    });

    it('returns the login command when Cursor reconnect cannot open a terminal', async () => {
      const app = makeApp({ openTerminal: async () => false });
      const result = await apiRequest(app, '/api/v1/providers/connect', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'cursor', reconnect: true }),
      });
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({ error: expect.stringContaining('manually'), command: expect.stringContaining('login') });
    });

    it('keeps Cursor reconnect behind the hosted terminal boundary', async () => {
      const openTerminal = vi.fn(async () => true);
      const app = makeApp({ bindHost: '0.0.0.0', openTerminal });
      const result = await apiRequest(app, '/api/v1/providers/connect', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'cursor', reconnect: true }),
      });
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({ error: expect.stringContaining('hosting cezar') });
      expect(openTerminal).not.toHaveBeenCalled();
    });

    it('refreshes Cursor models on explicit verification after a cached discovery failure', async () => {
      const discover = vi.fn().mockRejectedValueOnce(new Error('signed out')).mockResolvedValueOnce([
        { id: 'composer', label: 'Composer', description: '' },
      ]);
      const modelCatalog = new RunnerModelCatalog({ adapters: { cursor: { discover } } });
      const app = makeApp({ modelCatalog });
      await expect(modelCatalog.get('cursor')).resolves.toMatchObject({ source: 'unavailable' });
      await apiRequest(app, '/api/v1/workspace/agent-profiles/default:cursor/status?refresh=1');
      expect(discover).toHaveBeenCalledTimes(1);
      const verified = await apiRequest(app, '/api/v1/workspace/agent-profiles/default:cursor/status?refresh=1&recheck=1');
      expect(verified.status).toBe(200);
      expect(discover).toHaveBeenCalledTimes(2);
      const models = await apiRequest(app, '/api/v1/models?runner=cursor');
      expect(await models.json()).toMatchObject({ models: [{ id: 'composer' }], stale: false });
    });

    it('re-probes rather than answering "already connected" from a warm cache', async () => {
      // The trap: `profileStatus` serves the per-account cache, and a CONNECTED answer stands for
      // ten minutes. Without an eviction, Connect after a `claude /logout` opens nothing and says
      // "already connected" — and contradicts this module's own claim that opening a login is an
      // explicit invalidation point rather than something that waits out a window.
      delete process.env.CEZ_DRY_RUN;
      let loggedIn = true;
      let spawns = 0;
      const providerAuth = new ProviderAuthService({
        platform: 'linux',
        runCommand: async (executable) => {
          spawns += 1;
          if (executable !== 'claude') return { stdout: 'unrecognized', stderr: '', exitCode: 0 };
          return loggedIn
            ? { stdout: '{"loggedIn":true}', stderr: '', exitCode: 0 }
            : { stdout: '{"loggedIn":false}', stderr: '', exitCode: 1 };
        },
      });
      const app = makeApp({ providerAuth, openTerminal: async () => true });
      const { body: created } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: claudeDir('claude-klaudiusz'),
      });
      // Warm the account's cache with the connected answer…
      await providerAuth.profileStatus('claude', {
        id: created.profile.id,
        configDir: claudeDir('claude-klaudiusz'),
      });
      const warmed = spawns;
      loggedIn = false; // …then log out behind cezar's back, as a terminal would.

      const res = await apiRequest(app, '/api/v1/providers/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'claude', profileId: created.profile.id }),
      });
      expect(res.status).toBe(200);
      // Opened a terminal for the logout it actually found — not "already connected".
      expect(await res.json()).toMatchObject({ opened: true });
      expect(spawns).toBeGreaterThan(warmed);
    });

    it('refuses a named account in hosted mode BEFORE resolving it', async () => {
      // Every sibling route gates first. Resolving first would read the store, build a command
      // carrying the account's absolute path — which both the success body and the hosted 409 echo —
      // and answer `unknown account: <id>` for a wrong id, an enumeration oracle for ids the hosted
      // listing deliberately withholds.
      const { body: created } = await send('POST', '/api/v1/workspace/agent-profiles', {
        provider: 'claude',
        configDir: claudeDir('claude-klaudiusz'),
      });
      process.env.CEZ_REMOTE = '1';
      for (const profileId of [created.profile.id, 'no-such-account']) {
        const res = await apiRequest(makeApp(), '/api/v1/providers/connect', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider: 'claude', profileId }),
        });
        expect(res.status).toBe(409);
        const answer = (await res.json()) as { error: string; command?: string };
        // No host path, and the same words whether or not the id exists.
        expect(answer.command).toBeUndefined();
        expect(answer.error).toContain('CEZ_REMOTE_AGENT_ACCOUNTS=1');
        expect(JSON.stringify(answer)).not.toContain(home);
      }
    });

    /** Connect with an injected probe and terminal, recording whether the folder existed at each. */
    const connect = async (provider: string, profileId: string, dir: string) => {
      delete process.env.CEZ_DRY_RUN;
      const seen = { probe: [] as boolean[], terminal: [] as boolean[] };
      const app = makeApp({
        providerAuth: new ProviderAuthService({
          platform: 'linux',
          runCommand: async () => {
            seen.probe.push(existsSync(dir));
            return { stdout: '', stderr: 'not logged in', exitCode: 1 };
          },
        }),
        openTerminal: async () => {
          seen.terminal.push(existsSync(dir));
          return true;
        },
      });
      const res = await apiRequest(app, '/api/v1/providers/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider, profileId }),
      });
      return { status: res.status, body: (await res.json()) as { opened?: boolean; error?: string; command?: string }, seen };
    };

    it.each(PROFILE_CAPABLE_PROVIDERS)('creates a missing %s account folder, parents included, before probing', async (provider) => {
      const dir = join(home, 'a', 'b', `${provider}-missing`);
      const { status, body: created } = await send('POST', '/api/v1/workspace/agent-profiles', { provider, configDir: dir });
      expect(status).toBe(201);
      expect(existsSync(dir)).toBe(false);

      const result = await connect(provider, created.profile.id, dir);
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ opened: true });
      expect(statSync(dir).isDirectory()).toBe(true);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      // The CLI never saw a missing home: not in the status probe, not in the login.
      expect(result.seen.probe.every(Boolean)).toBe(true);
      expect(result.seen.terminal).toEqual([true]);
    });

    it('leaves an existing account folder untouched', async () => {
      const dir = claudeDir('claude-existing');
      chmodSync(dir, 0o755);
      const { body: created } = await send('POST', '/api/v1/workspace/agent-profiles', { provider: 'claude', configDir: dir });
      const result = await connect('claude', created.profile.id, dir);
      expect(result.status).toBe(200);
      expect(statSync(dir).mode & 0o777).toBe(0o755);
      expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe('{}');
    });

    it('409s with the command as fallback when the folder cannot be created', async () => {
      const blocker = join(home, 'not-a-dir');
      writeFileSync(blocker, '', 'utf8');
      const dir = join(blocker, 'codex');
      const { body: created } = await send('POST', '/api/v1/workspace/agent-profiles', { provider: 'codex', configDir: dir });
      const result = await connect('codex', created.profile.id, dir);
      expect(result.status).toBe(409);
      expect(result.body.error).toContain('could not be created');
      expect(result.body.command).toContain('CODEX_HOME');
      expect(result.seen).toEqual({ probe: [], terminal: [] });
    });

    it('never creates a host folder in hosted mode, even with accounts opted in', async () => {
      const dir = join(home, 'hosted', 'codex');
      const { body: created } = await send('POST', '/api/v1/workspace/agent-profiles', { provider: 'codex', configDir: dir });
      process.env.CEZ_REMOTE = '1';
      process.env.CEZ_REMOTE_AGENT_ACCOUNTS = '1';
      const result = await connect('codex', created.profile.id, dir);
      expect(result.status).toBe(409);
      expect(existsSync(dir)).toBe(false);
    });
  });
});
