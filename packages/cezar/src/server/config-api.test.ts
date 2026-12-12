import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RUNNER_IDS } from '../core/agent-runner.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';

/**
 * `GET/PUT /api/v1/config` (R6 Step 1.5 — Settings → Agents). The contract under
 * test: GET answers every Settings-editable knob in one shape; PUT merges into
 * the RAW config.json (user keys survive, defaults never materialize); the R6
 * keys (`systemPrompt`, `defaultModels`) are additive — `null`/`''` clears,
 * per-runner model writes merge instead of clobbering; and the pre-R6 answer
 * fields (`baseBranch`, `defaultRunner`) stay exactly as they were
 * (BACKWARD_COMPATIBILITY.md §2 — additive only).
 */
describe('the config API', () => {
  let repoRoot: string;
  let homeRoot: string;
  const savedHome = process.env.HOME;
  const savedCezHome = process.env.CEZ_HOME;
  const savedCodexHome = process.env.CODEX_HOME;
  const savedXdgConfigHome = process.env.XDG_CONFIG_HOME;
  const savedModelsLocked = process.env.CEZ_AGENT_MODELS_LOCKED;
  let store: RunStore;
  let app: Hono;
  let retentionPasses = 0;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-configapi-'));
    homeRoot = mkdtempSync(join(tmpdir(), 'cez-configapi-home-'));
    process.env.HOME = homeRoot;
    process.env.CEZ_HOME = join(homeRoot, '.cezar');
    process.env.CODEX_HOME = join(homeRoot, '.codex');
    process.env.XDG_CONFIG_HOME = join(homeRoot, '.config');
    delete process.env.CEZ_AGENT_MODELS_LOCKED;
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    mkdirSync(join(homeRoot, '.cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    // The config routes touch the manager only to start a retention pass (#2003).
    retentionPasses = 0;
    const manager = { scheduleRetention: () => { retentionPasses++; } } as unknown as RunManager;
    app = createApp({ repoRoot, store, manager, version: '0.0.0-test' });
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    rmSync(homeRoot, { recursive: true, force: true });
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedCezHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = savedCezHome;
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = savedCodexHome;
    if (savedXdgConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = savedXdgConfigHome;
    if (savedModelsLocked === undefined) delete process.env.CEZ_AGENT_MODELS_LOCKED;
    else process.env.CEZ_AGENT_MODELS_LOCKED = savedModelsLocked;
  });

  const configPath = () => join(repoRoot, '.ai/cezar', 'config.json');
  const rawFile = () => JSON.parse(readFileSync(configPath(), 'utf8')) as Record<string, unknown>;

  const get = () => apiRequest(app, '/api/v1/config');
  const getBody = async () => (await (await get()).json()) as Record<string, unknown>;
  const put = (body: unknown) =>
    apiRequest(app, '/api/v1/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('GET answers the zero-config defaults when no file exists', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      baseBranch: null,
      defaultRunner: 'claude',
      systemPrompt: null,
      branchNaming: null,
      defaultModels: {},
      modelsLocked: false,
      maxParallel: 2,
      memoryLimitMb: null,
      worktreeRetention: 10,
      worktreeIdleDays: 7,
      worktreeIdleDaysOwn: false,
      archivedTaskDeleteDays: 90,
      archivedTaskDeleteDaysOwn: false,
      liveTitleUpdates: null,
      reviewGate: null,
      profile: null,
      taskWorkspace: null,
      landing: null,
      landingBlocked: null,
      requiredChecks: [],
      defaultSkill: null,
      askSkill: null,
      teamSkills: true,
      bypassPermissions: false,
      bypassPermissionsBlocked: null,
      claudePermissionMode: null,
      claudePermissionModeOwn: false,
    });
  });

  it("uses the coding agents' native model settings as the initial defaults", async () => {
    mkdirSync(join(homeRoot, '.claude'), { recursive: true });
    mkdirSync(join(homeRoot, '.codex'), { recursive: true });
    mkdirSync(join(homeRoot, '.config', 'opencode'), { recursive: true });
    writeFileSync(join(homeRoot, '.claude', 'settings.json'), '{"model":"sonnet"}');
    writeFileSync(join(homeRoot, '.codex', 'config.toml'), 'model = "gpt-5-codex"\n');
    writeFileSync(join(homeRoot, '.config', 'opencode', 'opencode.json'), '{"model":"openai/gpt-5.1"}');

    expect((await getBody()).defaultModels).toEqual({
      claude: 'sonnet',
      codex: 'gpt-5-codex',
      opencode: 'openai/gpt-5.1',
    });
    expect((await getBody()).modelsLocked).toBe(false);
  });

  it('locks native defaults and rejects Cezar model overrides', async () => {
    process.env.CEZ_AGENT_MODELS_LOCKED = '1';
    mkdirSync(join(homeRoot, '.codex'), { recursive: true });
    writeFileSync(join(homeRoot, '.codex', 'config.toml'), 'model = "gpt-5-codex"\n');
    writeFileSync(configPath(), JSON.stringify({ defaultModels: { codex: 'cezar-codex' } }), 'utf8');

    const body = await getBody();
    expect(body.modelsLocked).toBe(true);
    expect(body.defaultModels).toEqual({ codex: 'gpt-5-codex' });

    const res = await put({ defaultModels: { codex: 'other-model' } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('models are locked');
    expect(rawFile().defaultModels).toEqual({ codex: 'cezar-codex' });
  });

  it('supports the same lock through the optional repository config key', async () => {
    mkdirSync(join(homeRoot, '.codex'), { recursive: true });
    writeFileSync(join(homeRoot, '.codex', 'config.toml'), 'model = "native-codex"\n');
    writeFileSync(
      configPath(),
      JSON.stringify({ modelsLocked: true, defaultModels: { codex: 'cezar-codex' } }),
      'utf8',
    );

    const body = await getBody();
    expect(body.modelsLocked).toBe(true);
    expect(body.defaultModels).toEqual({ codex: 'native-codex' });
    expect((await put({ defaultModels: { codex: 'other-model' } })).status).toBe(409);
  });

  it('supports a global workspace config lock across repositories', async () => {
    writeFileSync(
      join(homeRoot, '.cezar', 'config.json'),
      JSON.stringify({ modelsLocked: true }),
      'utf8',
    );

    expect((await getBody()).modelsLocked).toBe(true);
    expect((await put({ defaultModels: { claude: 'opus' } })).status).toBe(409);
  });

  it('PUT systemPrompt trims, persists, and round-trips through GET', async () => {
    const res = await put({ systemPrompt: '  Answer in bullet points.  ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ systemPrompt: 'Answer in bullet points.' });
    expect((await getBody()).systemPrompt).toBe('Answer in bullet points.');
  });

  it('PUT systemPrompt null and "" both clear the raw key', async () => {
    await put({ systemPrompt: 'Be brief.' });
    expect(rawFile().systemPrompt).toBe('Be brief.');
    await put({ systemPrompt: null });
    expect(rawFile().systemPrompt).toBeUndefined();
    await put({ systemPrompt: 'Be brief.' });
    await put({ systemPrompt: '' });
    expect(rawFile().systemPrompt).toBeUndefined();
    expect((await getBody()).systemPrompt).toBeNull();
  });

  it('PUT defaultModels merges per runner instead of clobbering', async () => {
    await put({ defaultModels: { claude: 'opus' } });
    await put({ defaultModels: { codex: 'gpt-5.1-codex' } });
    expect((await getBody()).defaultModels).toEqual({
      claude: 'opus',
      codex: 'gpt-5.1-codex',
    });
    // Clearing one runner leaves the other; clearing the last drops the key.
    await put({ defaultModels: { codex: null } });
    expect(rawFile().defaultModels).toEqual({ claude: 'opus' });
    await put({ defaultModels: { claude: '' } });
    expect(rawFile().defaultModels).toBeUndefined();
  });

  // A runner missing from the PUT schema is stripped silently: the request answers 200 and
  // nothing is saved.
  it.each(RUNNER_IDS)('PUT defaultModels persists and clears a %s model', async (runner) => {
    expect((await put({ defaultModels: { [runner]: 'some-model' } })).status).toBe(200);
    expect(rawFile().defaultModels).toEqual({ [runner]: 'some-model' });
    await put({ defaultModels: { [runner]: null } });
    expect(rawFile().defaultModels).toBeUndefined();
  });

  it('an explicit auto default beats the coding agent\'s own configured model (#906)', async () => {
    mkdirSync(join(homeRoot, '.claude'), { recursive: true });
    mkdirSync(join(homeRoot, '.codex'), { recursive: true });
    writeFileSync(join(homeRoot, '.claude', 'settings.json'), '{"model":"opus"}');
    writeFileSync(join(homeRoot, '.codex', 'config.toml'), 'model = "gpt-5-codex"\n');

    // The defect: clearing the preset is indistinguishable from never setting one, so the
    // native file shows straight back through and the picker snaps back to its model.
    await put({ defaultModels: { claude: null } });
    expect((await getBody()).defaultModels).toMatchObject({ claude: 'opus' });

    // The override says "ignore that default" — answered as '', which IS auto in every picker.
    const res = await put({ defaultModelsAuto: { claude: true } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ defaultModels: { claude: '', codex: 'gpt-5-codex' } });
    // Only the runner asked for: codex still shows its own native default.
    expect((await getBody()).defaultModels).toEqual({ claude: '', codex: 'gpt-5-codex' });

    // Naming a real preset later simply wins over the override.
    await put({ defaultModels: { claude: 'sonnet' } });
    expect((await getBody()).defaultModels).toMatchObject({ claude: 'sonnet' });
  });

  it('PUT defaultModelsAuto merges per runner and stores only a real opinion (#906)', async () => {
    await put({ defaultModelsAuto: { claude: true } });
    await put({ defaultModelsAuto: { codex: true } });
    expect(rawFile().defaultModelsAuto).toEqual({ claude: true, codex: true });
    // false and null both mean "no opinion", so they delete rather than persist.
    await put({ defaultModelsAuto: { codex: false } });
    expect(rawFile().defaultModelsAuto).toEqual({ claude: true });
    await put({ defaultModelsAuto: { claude: null } });
    expect(rawFile().defaultModelsAuto).toBeUndefined();
    expect((await getBody()).defaultModels).toEqual({});
  });

  it('PUT defaultModelsAuto accepts omp — it reads a native default (`modelRoles.default`) too', async () => {
    await put({ defaultModelsAuto: { omp: true } });
    expect(rawFile().defaultModelsAuto).toEqual({ omp: true });
    await put({ defaultModelsAuto: { omp: null } });
    expect(rawFile().defaultModelsAuto).toBeUndefined();
  });

  it('the fixed-model policy refuses an auto override too (#906)', async () => {
    process.env.CEZ_AGENT_MODELS_LOCKED = '1';
    mkdirSync(join(homeRoot, '.claude'), { recursive: true });
    writeFileSync(join(homeRoot, '.claude', 'settings.json'), '{"model":"opus"}');

    expect((await put({ defaultModelsAuto: { claude: true } })).status).toBe(409);
    // Refused before any write — the config file was never even created.
    expect(existsSync(configPath())).toBe(false);
    expect((await getBody()).defaultModels).toEqual({ claude: 'opus' });
  });

  it('a config written before #906 round-trips untouched — the new key stays absent', async () => {
    writeFileSync(
      configPath(),
      JSON.stringify({ skillsRepos: [{ repo: 'me/skills' }], defaultModels: { claude: 'opus' } }),
      'utf8',
    );
    await put({ baseBranch: 'develop' });
    expect(rawFile()).toEqual({
      skillsRepos: [{ repo: 'me/skills' }],
      defaultModels: { claude: 'opus' },
      baseBranch: 'develop',
    });
  });

  it('PUT merges into the raw file — user keys survive, defaults never materialize', async () => {
    writeFileSync(
      configPath(),
      JSON.stringify({ skillsRepos: [{ repo: 'me/skills' }], maxParallel: 5 }),
      'utf8',
    );
    await put({ systemPrompt: 'Be brief.', defaultModels: { claude: 'opus' }, baseBranch: 'develop' });
    const raw = rawFile();
    expect(raw.skillsRepos).toEqual([{ repo: 'me/skills' }]);
    expect(raw.maxParallel).toBe(5);
    // No schema defaults leaked into the user's file.
    expect(raw.defaultRunner).toBeUndefined();
    expect(raw.plannerModel).toBeUndefined();
    expect(await (await get()).json()).toEqual({
      baseBranch: 'develop',
      defaultRunner: 'claude',
      systemPrompt: 'Be brief.',
      branchNaming: null,
      defaultModels: { claude: 'opus' },
      modelsLocked: false,
      maxParallel: 5,
      memoryLimitMb: null,
      worktreeRetention: 10,
      worktreeIdleDays: 7,
      worktreeIdleDaysOwn: false,
      archivedTaskDeleteDays: 90,
      archivedTaskDeleteDaysOwn: false,
      liveTitleUpdates: null,
      reviewGate: null,
      profile: null,
      taskWorkspace: null,
      landing: null,
      landingBlocked: null,
      requiredChecks: [],
      defaultSkill: null,
      askSkill: null,
      teamSkills: true,
      bypassPermissions: false,
      bypassPermissionsBlocked: null,
      claudePermissionMode: null,
      claudePermissionModeOwn: false,
    });
  });

  it('PUT worktreeRetention persists, keeps 0 (unlimited), and null clears back to the default', async () => {
    const res = await put({ worktreeRetention: 3 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ worktreeRetention: 3 });
    expect(rawFile().worktreeRetention).toBe(3);
    // 0 is a meaningful value (unlimited) — stored, not treated as "clear".
    await put({ worktreeRetention: 0 });
    expect(rawFile().worktreeRetention).toBe(0);
    expect((await getBody()).worktreeRetention).toBe(0);
    // null drops the key so it degrades to the schema default (10).
    await put({ worktreeRetention: null });
    expect(rawFile().worktreeRetention).toBeUndefined();
    expect((await getBody()).worktreeRetention).toBe(10);
  });

  it('a saved or cleared worktreeRetention starts a retention pass; other keys do not (#2003)', async () => {
    await put({ systemPrompt: 'x' });
    expect(retentionPasses).toBe(0);
    await put({ worktreeRetention: 5 });
    expect(retentionPasses).toBe(1);
    await put({ worktreeRetention: null });
    expect(retentionPasses).toBe(2);
  });

  it('rejects a negative or over-limit worktreeRetention with 400', async () => {
    expect((await put({ worktreeRetention: -1 })).status).toBe(400);
    expect((await put({ worktreeRetention: 1001 })).status).toBe(400);
  });

  it('PUT keeps the pre-R6 answer fields (protected shape) alongside the additive ones', async () => {
    const res = await put({ baseBranch: 'develop', defaultRunner: 'codex' });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.baseBranch).toBe('develop');
    expect(body.defaultRunner).toBe('codex');
  });

  it('rejects an over-limit systemPrompt and a malformed defaultModels with 400 + reason', async () => {
    const tooLong = await put({ systemPrompt: 'x'.repeat(20_001) });
    expect(tooLong.status).toBe(400);
    expect(((await tooLong.json()) as { error: string }).error).toContain('20000');
    const badModels = await put({ defaultModels: { claude: 42 } });
    expect(badModels.status).toBe(400);
  });
});

describe('liveTitleUpdates round-trip (task auto-naming spec)', () => {
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-configapi-title-'));
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test' });
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const put = (body: unknown) =>
    apiRequest(app, '/api/v1/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const rawFile = () =>
    JSON.parse(readFileSync(join(repoRoot, '.ai/cezar', 'config.json'), 'utf8')) as Record<string, unknown>;

  it('sets, answers and clears the key (null → env default decides)', async () => {
    const off = (await (await put({ liveTitleUpdates: false })).json()) as Record<string, unknown>;
    expect(off.liveTitleUpdates).toBe(false);
    expect(rawFile().liveTitleUpdates).toBe(false);

    const cleared = (await (await put({ liveTitleUpdates: null })).json()) as Record<string, unknown>;
    expect(cleared.liveTitleUpdates).toBeNull();
    expect(rawFile().liveTitleUpdates).toBeUndefined();
  });
});

describe('branchNaming round-trip (spec 2026-10-11-branch-naming-instructions)', () => {
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-configapi-branch-'));
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test' });
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const put = (body: unknown) =>
    apiRequest(app, '/api/v1/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const rawFile = () =>
    JSON.parse(readFileSync(join(repoRoot, '.ai/cezar', 'config.json'), 'utf8')) as Record<string, unknown>;

  it('stores the instructions trimmed, answers them, and clears on null or ""', async () => {
    const set = (await (await put({ branchNaming: '  start with feature/  ' })).json()) as Record<string, unknown>;
    expect(set.branchNaming).toBe('start with feature/');
    expect(rawFile().branchNaming).toBe('start with feature/');

    const emptied = (await (await put({ branchNaming: '' })).json()) as Record<string, unknown>;
    expect(emptied.branchNaming).toBeNull();
    expect(rawFile().branchNaming).toBeUndefined();

    await put({ branchNaming: 'x' });
    const cleared = (await (await put({ branchNaming: null })).json()) as Record<string, unknown>;
    expect(cleared.branchNaming).toBeNull();
    expect(rawFile().branchNaming).toBeUndefined();
  });

  it('refuses instructions over the cap with the limit in the message', async () => {
    const res = await put({ branchNaming: 'x'.repeat(4_001) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('4000');
  });
});

describe('reviewGate round-trip (optional review gate, #489)', () => {
  let repoRoot: string;
  let cezHome: string;
  const savedCezHome = process.env.CEZ_HOME;
  let store: RunStore;
  let app: Hono;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-configapi-gate-'));
    // The machine default lives in `~/.cezar`: a sandbox home of its own for these cases.
    cezHome = mkdtempSync(join(tmpdir(), 'cez-configapi-gate-home-'));
    process.env.CEZ_HOME = cezHome;
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test' });
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    rmSync(cezHome, { recursive: true, force: true });
    if (savedCezHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = savedCezHome;
  });

  const put = (body: unknown) =>
    apiRequest(app, '/api/v1/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const rawFile = () =>
    JSON.parse(readFileSync(join(repoRoot, '.ai/cezar', 'config.json'), 'utf8')) as Record<string, unknown>;

  it('PUT round-trips the trunk-based keys and clears them on null (spec 2026-10-20-trunk-based-projects)', async () => {
    const on = (await (await put({
      profile: 'trunk',
      taskWorkspace: 'in-place',
      landing: 'auto',
      requiredChecks: ['node scripts/kb.ts validate'],
      defaultSkill: 'ingest',
      askSkill: 'ask',
      teamSkills: false,
    })).json()) as Record<string, unknown>;
    expect(on).toMatchObject({
      profile: 'trunk',
      taskWorkspace: 'in-place',
      landing: 'auto',
      landingBlocked: null,
      requiredChecks: ['node scripts/kb.ts validate'],
      defaultSkill: 'ingest',
      askSkill: 'ask',
      teamSkills: false,
    });
    expect(rawFile().skillsRepos).toEqual([]);

    const off = (await (await put({
      profile: null,
      taskWorkspace: null,
      landing: null,
      requiredChecks: null,
      defaultSkill: '',
      askSkill: null,
      teamSkills: true,
    })).json()) as Record<string, unknown>;
    expect(off).toMatchObject({ profile: null, taskWorkspace: null, landing: null, requiredChecks: [], defaultSkill: null, teamSkills: true });
    expect(Object.keys(rawFile()).sort()).toEqual([]);
  });

  it('PUT bypassPermissions stores only true, and a git-tracked config.json cannot grant it', async () => {
    const on = (await (await put({ bypassPermissions: true })).json()) as Record<string, unknown>;
    expect(on).toMatchObject({ bypassPermissions: true, bypassPermissionsBlocked: null });
    expect(rawFile().bypassPermissions).toBe(true);

    execFileSync('git', ['init', '-q'], { cwd: repoRoot });
    execFileSync('git', ['add', '-f', '.ai/cezar/config.json'], { cwd: repoRoot });
    const tracked = (await (await apiRequest(app, '/api/v1/config')).json()) as Record<string, unknown>;
    expect(tracked.bypassPermissions).toBe(true);
    expect(tracked.bypassPermissionsBlocked).toMatch(/tracked by git/);

    const off = (await (await put({ bypassPermissions: false })).json()) as Record<string, unknown>;
    expect(off).toMatchObject({ bypassPermissions: false, bypassPermissionsBlocked: null });
    expect('bypassPermissions' in rawFile()).toBe(false);
  });

  const machineMode = (mode: unknown) =>
    writeFileSync(join(cezHome, 'config.json'), JSON.stringify({ agentDefaults: { claudePermissionMode: mode } }));
  const modeFields = async () => {
    const body = (await (await apiRequest(app, '/api/v1/config')).json()) as Record<string, unknown>;
    return { mode: body.claudePermissionMode, own: body.claudePermissionModeOwn };
  };

  it('claudePermissionMode round-trips: PUT sets it, null deletes the raw key, an unknown value is a 400', async () => {
    expect(await modeFields()).toEqual({ mode: null, own: false });
    for (const mode of ['manual', 'acceptEdits'] as const) {
      const set = (await (await put({ claudePermissionMode: mode })).json()) as Record<string, unknown>;
      expect(set).toMatchObject({ claudePermissionMode: mode, claudePermissionModeOwn: true });
      expect(rawFile().claudePermissionMode).toBe(mode);
      expect(await modeFields()).toEqual({ mode, own: true });
    }
    const cleared = (await (await put({ claudePermissionMode: null })).json()) as Record<string, unknown>;
    expect(cleared).toMatchObject({ claudePermissionMode: null, claudePermissionModeOwn: false });
    expect('claudePermissionMode' in rawFile()).toBe(false);
    const bad = await put({ claudePermissionMode: 'auto' });
    expect(bad.status).toBe(400);
    expect('claudePermissionMode' in rawFile()).toBe(false);
  });

  it('PUT "off" is stored verbatim, reads as no prompts with an own key, and null deletes it', async () => {
    const off = (await (await put({ claudePermissionMode: 'off' })).json()) as Record<string, unknown>;
    expect(off).toMatchObject({ claudePermissionMode: null, claudePermissionModeOwn: true });
    expect(rawFile().claudePermissionMode).toBe('off');
    expect(await modeFields()).toEqual({ mode: null, own: true });
    await put({ claudePermissionMode: null });
    expect('claudePermissionMode' in rawFile()).toBe(false);
    expect(await modeFields()).toEqual({ mode: null, own: false });
  });

  it('GET answers the machine default as the effective mode when the repo is silent (own = false)', async () => {
    machineMode('manual');
    expect(await modeFields()).toEqual({ mode: 'manual', own: false });
    // The repo's own value wins, and its 'off' is the explicit opt-out.
    await put({ claudePermissionMode: 'acceptEdits' });
    expect(await modeFields()).toEqual({ mode: 'acceptEdits', own: true });
    await put({ claudePermissionMode: 'off' });
    expect(await modeFields()).toEqual({ mode: null, own: true });
    // null deletes the key outright (no `{}`/placeholder left) and the machine answers again.
    await put({ claudePermissionMode: null });
    expect('claudePermissionMode' in rawFile()).toBe(false);
    expect(await modeFields()).toEqual({ mode: 'manual', own: false });
  });

  it('a hand-edited invalid own value is no opinion: the machine default answers and own is false', async () => {
    machineMode('manual');
    writeFileSync(join(repoRoot, '.ai/cezar', 'config.json'), JSON.stringify({ claudePermissionMode: 'auto' }));
    expect(await modeFields()).toEqual({ mode: 'manual', own: false });
    writeFileSync(join(repoRoot, '.ai/cezar', 'config.json'), JSON.stringify({ claudePermissionMode: 'off' }));
    expect(await modeFields()).toEqual({ mode: null, own: true });
  });

  it('an unrelated PUT leaves claudePermissionMode alone, and a hand-edited bad value reads as the default', async () => {
    await put({ claudePermissionMode: 'manual' });
    await put({ maxParallel: 3 });
    expect(rawFile().claudePermissionMode).toBe('manual');
    writeFileSync(join(repoRoot, '.ai/cezar', 'config.json'), JSON.stringify({ claudePermissionMode: 'auto' }));
    expect(await modeFields()).toEqual({ mode: null, own: false });
  });

  // #2259 review: a hosted operator may rely on Claude's own sandbox to contain agents.
  it('a hosted cockpit cannot turn bypassPermissions on, can turn it off, and says why', async () => {
    const prevRemote = process.env.CEZ_REMOTE;
    writeFileSync(join(repoRoot, '.ai/cezar', 'config.json'), JSON.stringify({ bypassPermissions: true }));
    process.env.CEZ_REMOTE = '1';
    try {
      const refused = await put({ bypassPermissions: true });
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as { error: string }).error).toMatch(/local-only/);
      const shown = (await (await apiRequest(app, '/api/v1/config')).json()) as Record<string, unknown>;
      expect(shown.bypassPermissionsBlocked).toMatch(/local-only/);
      const off = await put({ bypassPermissions: null });
      expect(off.status).toBe(200);
      expect('bypassPermissions' in rawFile()).toBe(false);
    } finally {
      if (prevRemote === undefined) delete process.env.CEZ_REMOTE;
      else process.env.CEZ_REMOTE = prevRemote;
    }
  });

  it('GET exposes reviewGate; PUT true/false/null round-trips and clears the raw key', async () => {
    // Default (no config key) is null — the CEZ_REVIEW_GATE env (OFF) decides.
    expect(((await (await apiRequest(app, '/api/v1/config')).json()) as Record<string, unknown>).reviewGate).toBeNull();

    const on = (await (await put({ reviewGate: true })).json()) as Record<string, unknown>;
    expect(on.reviewGate).toBe(true);
    expect(rawFile().reviewGate).toBe(true);

    const off = (await (await put({ reviewGate: false })).json()) as Record<string, unknown>;
    expect(off.reviewGate).toBe(false);
    expect(rawFile().reviewGate).toBe(false);

    const cleared = (await (await put({ reviewGate: null })).json()) as Record<string, unknown>;
    expect(cleared.reviewGate).toBeNull();
    expect(rawFile().reviewGate).toBeUndefined();
  });
});
