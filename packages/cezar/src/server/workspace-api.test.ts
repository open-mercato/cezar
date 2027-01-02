import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { diskGuardReclaimResponseSchema, diskGuardStatusSchema, hostUsageSchema, setWorkspaceConfigInputSchema, type WorkspaceConfigResponse } from '@open-mercato/cezar-contract';
import { workspaceConfigPath, workspaceUiStatePath } from '../paths.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { DiskGuard } from '../runs/disk-guard.ts';
import { runRetentionLimits, setConfiguredRunRetention } from '../runs/history-pools.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

/**
 * The workspace settings API (multi-project spec, step 2.7):
 * `GET/PUT /api/v1/workspace/config` — the settings slice of `~/.cezar/config.json`
 * with the `projectsDir` writability probe and the semaphore `refresh()` hook —
 * and `GET/PUT /api/v1/workspace/ui-state`, the global GUI state with the same
 * merge/key-cap semantics as the per-repo ui-state route. All workspace-level:
 * single-mount, never under `/api/v1/p/`.
 */
describe('the workspace settings API (step 2.7)', () => {
  const savedHome = process.env.CEZ_HOME;
  const savedBrowseRoot = process.env.CEZ_BROWSE_ROOT;
  const savedProjectsDir = process.env.CEZ_PROJECTS_DIR;
  const savedSkillsAutoUpdate = process.env.CEZ_SKILLS_AUTO_UPDATE;
  const savedAutonomousDefault = process.env.CEZ_AUTONOMOUS_DEFAULT;
  const savedWorktreeDefault = process.env.CEZ_WORKTREE_DEFAULT;
  let home: string;
  let repoRoot: string;
  let store: RunStore;
  let semaphore: WorkspaceSemaphore;
  let app: Hono;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-workspace-api-'));
    process.env.CEZ_HOME = home; // paths.ts sends all workspace paths here
    delete process.env.CEZ_BROWSE_ROOT;
    delete process.env.CEZ_PROJECTS_DIR;
    delete process.env.CEZ_SKILLS_AUTO_UPDATE;
    delete process.env.CEZ_AUTONOMOUS_DEFAULT;
    delete process.env.CEZ_WORKTREE_DEFAULT;
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-workspace-api-repo-'));
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    // The REAL semaphore with its production loader (which reads the CEZ_HOME
    // config), so the PUT → refresh() → cached-limits chain is observed end to
    // end. The routes never touch the manager — an empty stub is honest.
    semaphore = new WorkspaceSemaphore();
    app = createApp({
      repoRoot,
      store,
      manager: {} as RunManager,
      version: '0.0.0-test',
      semaphore,
    });
  });

  afterEach(() => {
    store.flush();
    if (savedHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = savedHome;
    if (savedBrowseRoot === undefined) delete process.env.CEZ_BROWSE_ROOT;
    else process.env.CEZ_BROWSE_ROOT = savedBrowseRoot;
    if (savedProjectsDir === undefined) delete process.env.CEZ_PROJECTS_DIR;
    else process.env.CEZ_PROJECTS_DIR = savedProjectsDir;
    if (savedSkillsAutoUpdate === undefined) delete process.env.CEZ_SKILLS_AUTO_UPDATE;
    else process.env.CEZ_SKILLS_AUTO_UPDATE = savedSkillsAutoUpdate;
    if (savedAutonomousDefault === undefined) delete process.env.CEZ_AUTONOMOUS_DEFAULT;
    else process.env.CEZ_AUTONOMOUS_DEFAULT = savedAutonomousDefault;
    if (savedWorktreeDefault === undefined) delete process.env.CEZ_WORKTREE_DEFAULT;
    else process.env.CEZ_WORKTREE_DEFAULT = savedWorktreeDefault;
    for (const dir of [home, repoRoot]) rmSync(dir, { recursive: true, force: true });
  });

  const rawConfig = () => JSON.parse(readFileSync(workspaceConfigPath(), 'utf8')) as Record<string, unknown>;

  const getConfig = () => apiRequest(app, '/api/v1/workspace/config');
  const putConfig = (body: unknown) =>
    apiRequest(app, '/api/v1/workspace/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  // ---- GET/PUT /api/v1/workspace/config ---------------------------------------

  it('GET answers the zero-config defaults when no file exists — and never the registry', async () => {
    const res = await getConfig();
    expect(res.status).toBe(200);
    const body = (await res.json()) as WorkspaceConfigResponse & Record<string, unknown>;
    expect(body).toEqual({
      branding: { name: 'cezar', logoUrl: null },
      computerName: expect.any(String),
      browseRoot: '~/',
      projectsDir: '~/cezar/projects',
      skillsAutoUpdate: null,
      effectiveSkillsAutoUpdate: true,
      orgSkillsRepos: [],
      systemPrompt: null,
      responseStyle: 'short',
      workStyle: 'lean',
      composerDefaults: {
        autonomous: null,
        worktree: null,
        inheritedAutonomous: 'source-dependent',
        inheritedWorktree: true,
      },
      resources: {
        maxParallel: 2,
        maxMonitoringSessions: 2,
        maxActiveWorktrees: 6,
        maxHeavyRuns: 2,
        idleTimeoutMinutes: 15,
        stallTimeoutMinutes: 10,
        monitoringWakeIntervalMinutes: 5,
        autoResumeOnUsageLimit: true,
        autoReclaimOnLowDisk: true,
        memoryLimitMb: null,
        worktreeRetentionDefault: 10,
        worktreeIdleDaysDefault: 7,
        archivedTaskDeleteDaysDefault: 90,
        taskFinishDefault: 'stop',
        runsKept: 300,
        automationRunsKept: 300,
        worktreeRemoveGraceHours: 24,
        diskGuard: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
      },
      // Machine-wide agent defaults (spec 2026-07-29-agent-profiles). EMPTY, not populated: absent
      // keys mean "this machine has no opinion", which is what makes them defaults a repo can be
      // silent about rather than settings every checkout inherits a value from.
      agentDefaults: {},
    });
    // Absolute project roots belong on /api/v1/projects; schemaVersion is a
    // migration cursor, not a setting.
    expect(body.projects).toBeUndefined();
    expect(body.schemaVersion).toBeUndefined();
  });

  it('GET resolves both zero-config roots from the environment', async () => {
    process.env.CEZ_BROWSE_ROOT = '~/source';
    process.env.CEZ_PROJECTS_DIR = '~/clones';
    const body = (await (await getConfig()).json()) as WorkspaceConfigResponse;
    expect(body).toMatchObject({ browseRoot: '~/source', projectsDir: '~/clones' });
  });

  it('updates and clears the instance name through the workspace config', async () => {
    const updated = await putConfig({ branding: { name: 'Acme Studio' } });
    expect(updated.status).toBe(200);
    expect((await updated.json() as WorkspaceConfigResponse).branding.name).toBe('Acme Studio');
    expect((await (await getConfig()).json() as WorkspaceConfigResponse).branding.name).toBe('Acme Studio');
    expect(rawConfig().branding).toEqual({ name: 'Acme Studio' });
    const cleared = await putConfig({ branding: { name: null } });
    expect((await cleared.json() as WorkspaceConfigResponse).branding.name).toBe('cezar');
    expect(setWorkspaceConfigInputSchema.safeParse({ branding: { name: '  ' } }).success).toBe(false);
    expect((await putConfig({ branding: { name: '  ' } })).status).toBe(400);
  });

  it('stores, serves, and removes an uploaded workspace logo', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const form = new FormData();
    form.set('file', new File([png], 'logo.png', { type: 'image/png' }));
    const uploaded = await apiRequest(app, '/api/v1/workspace/branding-logo', { method: 'POST', body: form });
    expect(uploaded.status).toBe(200);
    expect(existsSync(join(home, 'branding-logo'))).toBe(true);
    const logoUrl = (await (await getConfig()).json() as WorkspaceConfigResponse).branding.logoUrl!;
    expect(logoUrl).toMatch(/^\/api\/v1\/workspace\/branding-logo\?v=[a-f0-9]{12}$/);
    const served = await apiRequest(app, logoUrl);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect([...new Uint8Array(await served.arrayBuffer())]).toEqual([...png]);
    expect((await apiRequest(app, '/api/v1/workspace/branding-logo', { method: 'DELETE' })).status).toBe(200);
    expect(existsSync(join(home, 'branding-logo'))).toBe(false);
  });

  it('accepts safe vector logos and rejects SVG with active or remote content', async () => {
    const safeSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10H0z" fill="#000000"/></svg>'
    const form = new FormData();
    form.set('file', new File([safeSvg], 'logo.svg', { type: 'image/svg+xml' }));
    const uploaded = await apiRequest(app, '/api/v1/workspace/branding-logo', { method: 'POST', body: form });
    expect(uploaded.status).toBe(200);
    expect(existsSync(join(home, 'branding-logo'))).toBe(true);
    const unsafe = new FormData();
    unsafe.set('file', new File(['<svg><script>alert(1)</script></svg>'], 'bad.svg', { type: 'image/svg+xml' }));
    expect((await apiRequest(app, '/api/v1/workspace/branding-logo', { method: 'POST', body: unsafe })).status).toBe(400);
  });

  it('refuses a declared type borrowed from Object.prototype, with a 400 and no file written', async () => {
    // `f.type in BRANDING_LOGO_TYPES` matched inherited keys, so these passed the type gate and
    // the content sniff then read `.signature` off `Object` — undefined — and threw. A throw
    // inside an async Zod refine is not caught by `safeParseAsync`, so the route answered 500
    // instead of the message below, and did it for anything a client cared to declare.
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const declared of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      const form = new FormData();
      form.set('file', new File([png], 'logo.png', { type: declared }));
      const answer = await apiRequest(app, '/api/v1/workspace/branding-logo', { method: 'POST', body: form });
      expect(answer.status, `declared type ${declared}`).toBe(400);
      expect(await answer.text()).toContain('Use PNG, JPEG, WebP, GIF, AVIF, or a safe SVG image');
      expect(existsSync(join(home, 'branding-logo'))).toBe(false);
    }
  });

  it('keeps one valid logo when uploads in different formats race', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10H0z"/></svg>';
    const pngForm = new FormData();
    pngForm.set('file', new File([png], 'logo.png', { type: 'image/png' }));
    const svgForm = new FormData();
    svgForm.set('file', new File([svg], 'logo.svg', { type: 'image/svg+xml' }));

    const results = await Promise.all([
      apiRequest(app, '/api/v1/workspace/branding-logo', { method: 'POST', body: pngForm }),
      apiRequest(app, '/api/v1/workspace/branding-logo', { method: 'POST', body: svgForm }),
    ]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    const stored = readFileSync(join(home, 'branding-logo'));
    expect(stored.equals(Buffer.from(png)) || stored.toString('utf8') === svg).toBe(true);
    const logoUrl = (await (await getConfig()).json() as WorkspaceConfigResponse).branding.logoUrl!;
    const served = await apiRequest(app, logoUrl);
    expect(served.status).toBe(200);
    expect(['image/png', 'image/svg+xml']).toContain(served.headers.get('content-type'));
    expect(Buffer.from(await served.arrayBuffer()).equals(stored)).toBe(true);
  });

  it('continues to serve logos saved by the extension-based implementation', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10H0z"/></svg>');
    writeFileSync(join(home, 'branding-logo.svg'), svg);
    const logoUrl = (await (await getConfig()).json() as WorkspaceConfigResponse).branding.logoUrl!;
    const served = await apiRequest(app, logoUrl);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/svg+xml');
    expect(Buffer.from(await served.arrayBuffer()).equals(svg)).toBe(true);
  });

  it('linearizes a concurrent upload and removal to either a valid logo or no logo', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const form = new FormData();
    form.set('file', new File([png], 'logo.png', { type: 'image/png' }));
    const [uploaded, removed] = await Promise.all([
      apiRequest(app, '/api/v1/workspace/branding-logo', { method: 'POST', body: form }),
      apiRequest(app, '/api/v1/workspace/branding-logo', { method: 'DELETE' }),
    ]);
    expect(uploaded.status).toBe(200);
    expect(removed.status).toBe(200);
    const current = await apiRequest(app, '/api/v1/workspace/branding-logo');
    if (existsSync(join(home, 'branding-logo'))) {
      expect(current.status).toBe(200);
      expect([...new Uint8Array(await current.arrayBuffer())]).toEqual([...png]);
    } else {
      expect(current.status).toBe(404);
    }
  });

  it('rejects an oversized multipart logo request before parsing it', async () => {
    const response = await apiRequest(app, '/api/v1/workspace/branding-logo', {
      method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-length': String(3 * 1024 * 1024) },
      body: 'x'.repeat(3 * 1024 * 1024),
    });
    expect(response.status).toBe(413);
  });

  it('rejects logo bytes whose signature does not match their declared image type', async () => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' }));
    const response = await apiRequest(app, '/api/v1/workspace/branding-logo', { method: 'POST', body: form });
    expect(response.status).toBe(400);
    expect(existsSync(join(home, 'branding-logo.png'))).toBe(false);
  });

  // ---- GET /api/v1/workspace/host-usage ---------------------------------------

  it('GET host-usage answers a contract-valid sample from read-only OS facts', async () => {
    const res = await apiRequest(app, '/api/v1/workspace/host-usage');
    expect(res.status).toBe(200);
    const body: unknown = await res.json();
    // The schema is the whole contract: required facts always present, optional ones absent
    // rather than zeroed (a CI container may legitimately have no swap and no /proc load).
    expect(hostUsageSchema.safeParse(body).success).toBe(true);
    const sample = hostUsageSchema.parse(body);
    expect(sample.memTotalBytes).toBeGreaterThan(0);
    expect(sample.memUsedBytes).toBeLessThanOrEqual(sample.memTotalBytes);
    expect(sample.cpuCount).toBeGreaterThanOrEqual(1);
    expect(Number.isNaN(Date.parse(sample.sampledAt))).toBe(false);
    // cpuPct is a delta: it may be absent on a cold sampler, but it is never out of range.
    if (sample.cpuPct !== undefined) {
      expect(sample.cpuPct).toBeGreaterThanOrEqual(0);
      expect(sample.cpuPct).toBeLessThanOrEqual(100);
    }
  });

  // ---- GET /api/v1/workspace/disk-guard ---------------------------------------

  it('GET disk-guard answers the configured thresholds before any pass has run', async () => {
    const res = await apiRequest(app, '/api/v1/workspace/disk-guard');
    expect(res.status).toBe(200);
    const body = diskGuardStatusSchema.parse(await res.json());
    expect(body).toEqual({ thresholds: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 } });
  });

  it('POST disk-guard/reclaim starts a workspace-wide reclaim pass and guards concurrent POSTs', async () => {
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
    let passDone!: () => void;
    const finished = new Promise<void>((resolve) => { passDone = resolve; });
    const gatedGuard = new DiskGuard(
      {
        roots: async () => [],
        thresholds: async () => {
          await gate;
          return { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 };
        },
        open: async () => undefined,
      },
      60_000,
      () => {},
      (st) => {
        if (st.reclaim?.state === 'idle' && st.reclaim.lastResult) passDone();
      },
    );
    const gatedApp = createApp({
      repoRoot,
      store,
      manager: {} as RunManager,
      version: '0.0.0-test',
      semaphore,
      diskGuard: gatedGuard,
    });

    try {
      const first = await apiRequest(gatedApp, '/api/v1/workspace/disk-guard/reclaim', { method: 'POST' });
      expect(first.status).toBe(200);
      const firstBody = diskGuardReclaimResponseSchema.parse(await first.json());
      expect(firstBody.started).toBe(true);
      expect(firstBody.status.reclaim?.state).toBe('running');
      expect(firstBody.status.thresholds).toEqual({ minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 });

      // Held deterministically open by `gate`: second POST must return started: false and running state
      const second = await apiRequest(gatedApp, '/api/v1/workspace/disk-guard/reclaim', { method: 'POST' });
      expect(second.status).toBe(200);
      const secondBody = diskGuardReclaimResponseSchema.parse(await second.json());
      expect(secondBody.started).toBe(false);
      expect(secondBody.status.reclaim?.state).toBe('running');

      // GET /workspace/disk-guard exposes the running reclaim state shape too
      const statusRes = await apiRequest(gatedApp, '/api/v1/workspace/disk-guard');
      expect(statusRes.status).toBe(200);
      const statusBody = diskGuardStatusSchema.parse(await statusRes.json());
      expect(statusBody.reclaim?.state).toBe('running');
    } finally {
      const wasRunning = gatedGuard.status().reclaim?.state === 'running';
      releaseGate();
      if (wasRunning) await finished;
    }

    // After completion, GET reports idle with lastResult
    const afterRes = await apiRequest(gatedApp, '/api/v1/workspace/disk-guard');
    expect(afterRes.status).toBe(200);
    const afterBody = diskGuardStatusSchema.parse(await afterRes.json());
    expect(afterBody.reclaim?.state).toBe('idle');
    expect(afterBody.reclaim?.lastResult).toBeDefined();
  });

  it('PUT resources round-trips, persists to disk, and refreshes the semaphore cache', async () => {
    expect(semaphore.maxParallel()).toBe(2); // the pre-PUT snapshot
    const res = await putConfig({
      resources: {
        maxParallel: 5,
        maxMonitoringSessions: 3,
        maxActiveWorktrees: 9,
        maxHeavyRuns: 1,
        idleTimeoutMinutes: 15,
        stallTimeoutMinutes: 10,
        monitoringWakeIntervalMinutes: 5,
        autoResumeOnUsageLimit: false,
        autoReclaimOnLowDisk: false,
        memoryLimitMb: 2048,
      },
    });
    expect(res.status).toBe(200);
    expect((await res.json()) as WorkspaceConfigResponse).toEqual({
      branding: { name: 'cezar', logoUrl: null },
      computerName: expect.any(String),
      browseRoot: '~/',
      projectsDir: '~/cezar/projects',
      skillsAutoUpdate: null,
      effectiveSkillsAutoUpdate: true,
      orgSkillsRepos: [],
      systemPrompt: null,
      responseStyle: 'short',
      workStyle: 'lean',
      composerDefaults: {
        autonomous: null,
        worktree: null,
        inheritedAutonomous: 'source-dependent',
        inheritedWorktree: true,
      },
      resources: {
        maxParallel: 5,
        maxMonitoringSessions: 3,
        maxActiveWorktrees: 9,
        maxHeavyRuns: 1,
        idleTimeoutMinutes: 15,
        stallTimeoutMinutes: 10,
        monitoringWakeIntervalMinutes: 5,
        autoResumeOnUsageLimit: false,
        autoReclaimOnLowDisk: false,
        memoryLimitMb: 2048,
        worktreeRetentionDefault: 10,
        worktreeIdleDaysDefault: 7,
        archivedTaskDeleteDaysDefault: 90,
        taskFinishDefault: 'stop',
        runsKept: 300,
        automationRunsKept: 300,
        worktreeRemoveGraceHours: 24,
        diskGuard: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
      },
      // Untouched by a resources write, and still empty — the two live in the same file but answer
      // unrelated questions, so one must never materialize the other.
      agentDefaults: {},
    });
    // Round-trip through GET and the raw file.
    expect(((await (await getConfig()).json()) as WorkspaceConfigResponse).resources.maxParallel).toBe(5);
    expect((rawConfig().resources as Record<string, unknown>).maxParallel).toBe(5);
    // The step-2.5 hook fired: the new cap applies WITHOUT a restart.
    expect(semaphore.maxParallel()).toBe(5);
    expect(semaphore.maxMonitoringSessions()).toBe(3);
    expect(semaphore.maxActiveWorktrees()).toBe(9);
    expect(semaphore.maxHeavyRuns()).toBe(1);
    expect((rawConfig().resources as Record<string, unknown>).maxActiveWorktrees).toBe(9);
    expect(semaphore.monitoringWakeIntervalMinutes()).toBe(5);
    // Default-ON, so the write worth pinning is the one that turns it OFF (spec
    // 2026-08-03-auto-resume-after-usage-limit) — and it reaches the shared cache the engine
    // asks, not just the file.
    expect(semaphore.autoResumeOnUsageLimit()).toBe(false);
    expect(semaphore.memoryLimitMb()).toBe(2048);
  });

  it('#1232 PUT idle timeout persists, reloads, and reaches the live semaphore', async () => {
    expect(semaphore.idleTimeoutMinutes()).toBe(15);

    const res = await putConfig({ resources: { idleTimeoutMinutes: 30 } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as WorkspaceConfigResponse).resources.idleTimeoutMinutes).toBe(30);
    expect(((await (await getConfig()).json()) as WorkspaceConfigResponse).resources.idleTimeoutMinutes).toBe(30);
    expect((rawConfig().resources as Record<string, unknown>).idleTimeoutMinutes).toBe(30);
    expect(semaphore.idleTimeoutMinutes()).toBe(30);

    const disabled = await putConfig({ resources: { idleTimeoutMinutes: null } });
    expect(disabled.status).toBe(200);
    expect(((await disabled.json()) as WorkspaceConfigResponse).resources.idleTimeoutMinutes).toBeNull();
    expect(semaphore.idleTimeoutMinutes()).toBeNull();
  });

  it('#2670 PUT stall timeout persists and reaches the live semaphore; 0 turns the watchdog off', async () => {
    expect(semaphore.stallTimeoutMinutes()).toBe(10);
    const res = await putConfig({ resources: { stallTimeoutMinutes: 0 } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as WorkspaceConfigResponse).resources.stallTimeoutMinutes).toBe(0);
    expect((rawConfig().resources as Record<string, unknown>).stallTimeoutMinutes).toBe(0);
    expect(semaphore.stallTimeoutMinutes()).toBe(0);
  });

  /** #810 — the cadence now ships ON, so the write worth pinning is the one that turns it
   *  OFF. `null` must survive the round-trip and reach the semaphore as `null`; re-defaulting
   *  it to 5 would silently overrule an operator who chose "Park until resumed". */
  it('PUT null parks monitoring and is never re-defaulted back to the shipped cadence', async () => {
    expect(semaphore.monitoringWakeIntervalMinutes()).toBe(5); // the zero-config default
    const res = await putConfig({ resources: { monitoringWakeIntervalMinutes: null } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as WorkspaceConfigResponse).resources.monitoringWakeIntervalMinutes).toBeNull();
    expect(
      ((await (await getConfig()).json()) as WorkspaceConfigResponse).resources.monitoringWakeIntervalMinutes,
    ).toBeNull();
    expect((rawConfig().resources as Record<string, unknown>).monitoringWakeIntervalMinutes).toBeNull();
    expect(semaphore.monitoringWakeIntervalMinutes()).toBeNull();
  });

  it('partial updates leave the other keys untouched', async () => {
    await putConfig({ resources: { maxParallel: 5 } });
    await putConfig({ resources: { worktreeRetentionDefault: 3 } });
    expect(((await (await getConfig()).json()) as WorkspaceConfigResponse).resources).toEqual({
      maxParallel: 5,
      maxMonitoringSessions: 2,
      maxActiveWorktrees: 6,
      maxHeavyRuns: 2,
      idleTimeoutMinutes: 15,
      stallTimeoutMinutes: 10,
      monitoringWakeIntervalMinutes: 5,
      autoResumeOnUsageLimit: true,
      autoReclaimOnLowDisk: true,
      memoryLimitMb: null,
      worktreeRetentionDefault: 3,
      worktreeIdleDaysDefault: 7,
      archivedTaskDeleteDaysDefault: 90,
      taskFinishDefault: 'stop',
      runsKept: 300,
      automationRunsKept: 300,
      worktreeRemoveGraceHours: 24,
      diskGuard: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
    });
  });

  it('PUT resources.taskFinishDefault persists and rejects an unknown value', async () => {
    expect((await putConfig({ resources: { taskFinishDefault: 'pr' } })).status).toBe(200);
    expect(((await (await getConfig()).json()) as WorkspaceConfigResponse).resources.taskFinishDefault).toBe('pr');
    expect((await putConfig({ resources: { taskFinishDefault: 'merge' } })).status).toBe(400);
    expect(((await (await getConfig()).json()) as WorkspaceConfigResponse).resources.taskFinishDefault).toBe('pr');
  });

  it('PUT sets each task history pool and rejects a size below 1', async () => {
    const res = await putConfig({ resources: { runsKept: 1200, automationRunsKept: 150 } });
    expect(res.status).toBe(200);
    const body = (await (await getConfig()).json()) as WorkspaceConfigResponse;
    expect(body.resources).toMatchObject({ runsKept: 1200, automationRunsKept: 150 });
    // Live, without a restart: the semaphore refresh hands the sizes to every project's store.
    expect(runRetentionLimits()).toMatchObject({ regular: 1200, automation: 150 });
    setConfiguredRunRetention({});
    expect((await putConfig({ resources: { automationRunsKept: 0 } })).status).toBe(400);
  });

  it('PUT stores explicit auto-update values and null clears back to the inherited env value', async () => {
    process.env.CEZ_SKILLS_AUTO_UPDATE = '0';
    expect((await (await getConfig()).json()) as WorkspaceConfigResponse).toMatchObject({
      skillsAutoUpdate: null,
      effectiveSkillsAutoUpdate: false,
      orgSkillsRepos: [],
    });

    const explicit = (await (await putConfig({ skillsAutoUpdate: true })).json()) as WorkspaceConfigResponse;
    expect(explicit).toMatchObject({ skillsAutoUpdate: true, effectiveSkillsAutoUpdate: true });
    expect(rawConfig().skillsAutoUpdate).toBe(true);

    const inherited = (await (await putConfig({ skillsAutoUpdate: null })).json()) as WorkspaceConfigResponse;
    expect(inherited).toMatchObject({ skillsAutoUpdate: null, effectiveSkillsAutoUpdate: false });
    expect(rawConfig().skillsAutoUpdate).toBeUndefined();
  });

  it('PUT stores the global system prompt trimmed; null and empty both clear it', async () => {
    expect(((await (await getConfig()).json()) as WorkspaceConfigResponse).systemPrompt).toBeNull();

    const saved = (await (await putConfig({ systemPrompt: '  Always add tests.  ' })).json()) as WorkspaceConfigResponse;
    expect(saved.systemPrompt).toBe('Always add tests.');
    expect(rawConfig().systemPrompt).toBe('Always add tests.');

    await putConfig({ systemPrompt: '' });
    expect(rawConfig().systemPrompt).toBeUndefined();
    await putConfig({ systemPrompt: 'Again' });
    const cleared = (await (await putConfig({ systemPrompt: null })).json()) as WorkspaceConfigResponse;
    expect(cleared.systemPrompt).toBeNull();
    expect(rawConfig().systemPrompt).toBeUndefined();
  });

  it('response style defaults to short and PUT stores native', async () => {
    expect(((await (await getConfig()).json()) as WorkspaceConfigResponse).responseStyle).toBe('short');
    const saved = (await (await putConfig({ responseStyle: 'native' })).json()) as WorkspaceConfigResponse;
    expect(saved.responseStyle).toBe('native');
    expect(rawConfig().responseStyle).toBe('native');
  });

  it('PUT stores and independently clears composer defaults while exposing env inheritance', async () => {
    process.env.CEZ_AUTONOMOUS_DEFAULT = '1';
    process.env.CEZ_WORKTREE_DEFAULT = '0';
    const inherited = (await (await getConfig()).json()) as WorkspaceConfigResponse;
    expect(inherited.composerDefaults).toEqual({
      autonomous: null,
      worktree: null,
      inheritedAutonomous: true,
      inheritedWorktree: false,
    });

    const explicit = (await (await putConfig({
      composerDefaults: { autonomous: false, worktree: true },
    })).json()) as WorkspaceConfigResponse;
    expect(explicit.composerDefaults).toMatchObject({ autonomous: false, worktree: true });
    expect(rawConfig().composerDefaults).toMatchObject({ autonomous: false, worktree: true });

    await putConfig({ composerDefaults: { worktree: null } });
    expect(rawConfig().composerDefaults).toEqual({ autonomous: false });
  });

  it('rejects invalid auto-update values without writing', async () => {
    expect((await putConfig({ skillsAutoUpdate: 'false' })).status).toBe(400);
    expect(() => readFileSync(workspaceConfigPath(), 'utf8')).toThrow();
  });

  it('rejects out-of-bounds resources with 400 and writes nothing', async () => {
    for (const resources of [{ maxParallel: 0 }, { maxParallel: 17 }, { memoryLimitMb: -1 }, { maxActiveWorktrees: 0 }, { maxHeavyRuns: 17 }]) {
      const res = await putConfig({ resources });
      expect(res.status, JSON.stringify(resources)).toBe(400);
      expect((await res.json()) as { error: string }).toHaveProperty('error');
    }
    expect(() => readFileSync(workspaceConfigPath(), 'utf8')).toThrow(); // never created
    expect(semaphore.maxParallel()).toBe(2);
  });

  it('a merge-written PUT never clobbers the registry or unknown keys (passthrough)', async () => {
    writeFileSync(
      workspaceConfigPath(),
      JSON.stringify({
        projects: [{ id: 'cezar', root: '/tmp/projects/cezar' }],
        futureKey: true,
      }),
      'utf8',
    );
    await putConfig({ resources: { maxParallel: 4 } });
    const raw = rawConfig();
    // The merge-write materializes the entry's schema defaults (name, dates…) —
    // what matters is the registration itself survives a settings PUT.
    expect(raw.projects).toMatchObject([{ id: 'cezar', root: '/tmp/projects/cezar' }]);
    expect(raw.futureKey).toBe(true);
    expect((raw.resources as Record<string, unknown>).maxParallel).toBe(4);
  });

  it('PUT projectsDir creates the directory, probes it, and stores the path as written', async () => {
    const dir = join(home, 'checkouts');
    const res = await putConfig({ projectsDir: dir });
    expect(res.status).toBe(200);
    expect(((await res.json()) as WorkspaceConfigResponse).projectsDir).toBe(dir);
    expect(rawConfig().projectsDir).toBe(dir);
    // mkdir -p happened; the probe file was cleaned up.
    expect(readdirSync(dir)).toEqual([]);
  });

  it('PUT browseRoot accepts and persists an existing independent browse directory', async () => {
    const browseRoot = join(home, 'source', 'repos');
    mkdirSync(browseRoot, { recursive: true });
    const res = await putConfig({ browseRoot });
    expect(res.status).toBe(200);
    expect(((await res.json()) as WorkspaceConfigResponse).browseRoot).toBe(browseRoot);
    expect(rawConfig().browseRoot).toBe(browseRoot);
    expect(readdirSync(browseRoot)).toEqual([]);
    expect(((await (await getConfig()).json()) as WorkspaceConfigResponse).projectsDir).toBe(
      '~/cezar/projects',
    );
  });

  it('PUT browseRoot warns for a missing directory without creating or persisting it', async () => {
    const existing = join(home, 'existing-source');
    mkdirSync(existing);
    expect((await putConfig({ browseRoot: existing })).status).toBe(200);

    const missing = join(home, 'missing', 'source');
    const res = await putConfig({ browseRoot: missing });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toEqual({
      error: `browse folder does not exist: ${missing}`,
    });
    expect(existsSync(missing)).toBe(false);
    expect(rawConfig().browseRoot).toBe(existing);
  });

  it('an unwritable projectsDir answers 400 "not writable: …" and persists NO change', async () => {
    await putConfig({ projectsDir: join(home, 'checkouts') }); // a known-good value first
    // A path under a regular file can never be created — fails on every
    // platform and uid (unlike a chmod 0500 dir, which root would ignore).
    writeFileSync(join(home, 'blocker'), 'not a directory', 'utf8');
    const res = await putConfig({ projectsDir: join(home, 'blocker', 'sub') });
    expect(res.status).toBe(400);
    const { error } = (await res.json()) as { error: string };
    expect(error).toMatch(/^not writable: /);
    // The config on disk still holds the previous value.
    expect(rawConfig().projectsDir).toBe(join(home, 'checkouts'));
  });

  it('a relative projectsDir is refused before any probe touches the filesystem', async () => {
    const res = await putConfig({ projectsDir: 'relative/path' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/^not writable: /);
  });

  it('a relative browseRoot is refused before any probe touches the filesystem', async () => {
    const res = await putConfig({ browseRoot: 'relative/path' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/^not writable: /);
  });

  it('a malformed body answers 400 {error}', async () => {
    const res = await apiRequest(app, '/api/v1/workspace/config', {
      method: 'PUT',
      body: 'nonsense',
    });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toHaveProperty('error');
  });

  // ---- GET/PUT /api/v1/workspace/ui-state -------------------------------------

  const getUiState = () => apiRequest(app, '/api/v1/workspace/ui-state');
  const putUiState = (body: unknown) =>
    apiRequest(app, '/api/v1/workspace/ui-state', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const rawUiState = () => JSON.parse(readFileSync(workspaceUiStatePath(), 'utf8')) as Record<string, unknown>;

  it('keeps layouts saved by name for every task, and refuses an arrangement past the column cap', async () => {
    const review = { name: 'Review', columns: [{ view: 'session', width: 50 }, { view: 'changes', width: 50 }] };
    expect((await putUiState({ savedLayouts: [review] })).status).toBe(200);
    expect(rawUiState().savedLayouts).toEqual([review]);
    const four = { name: 'Wide', columns: Array.from({ length: 4 }, () => ({ view: 'files', width: 25 })) };
    expect((await putUiState({ savedLayouts: [four] })).status).toBe(400);
    expect((await putUiState({ savedLayouts: [{ name: ' ', columns: review.columns }] })).status).toBe(400);
    expect(rawUiState().savedLayouts).toEqual([review]);
  });

  it('keeps the picked view (spec 2026-11-26-manager-workspace), and reads an unknown one as absent', async () => {
    expect((await putUiState({ view: 'new' })).status).toBe(200);
    expect(rawUiState().view).toBe('new');
    expect(await (await getUiState()).json()).toMatchObject({ view: 'new' });
    expect((await putUiState({ view: 'classic' })).status).toBe(200);
    expect(rawUiState().view).toBe('classic');
    // A newer cockpit's view id never fails a write; this cezar reads it as Classic (absent).
    expect((await putUiState({ view: 'later' })).status).toBe(200);
    expect(await (await getUiState()).json()).not.toHaveProperty('view');
  });

  it('keeps the last merge method picked on a merge card, and refuses an unknown one', async () => {
    expect((await putUiState({ lastMergeMethod: 'rebase' })).status).toBe(200);
    expect(rawUiState().lastMergeMethod).toBe('rebase');
    expect(await (await getUiState()).json()).toMatchObject({ lastMergeMethod: 'rebase' });
    expect((await putUiState({ lastMergeMethod: 'fast-forward' })).status).toBe(400);
    expect(rawUiState().lastMergeMethod).toBe('rebase');
  });

  it('GET answers {} when no file exists yet', async () => {
    const res = await getUiState();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({});
  });

  it('PUT merges shallowly into ~/.cezar/ui-state.json — later keys never drop earlier ones', async () => {
    expect((await putUiState({ appearance: { accent: 'violet' } })).status).toBe(200);
    const res = await putUiState({ sidebar: { collapsed: { cezar: true } } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      appearance: { accent: 'violet' },
      sidebar: { collapsed: { cezar: true } },
    });
    expect(rawUiState()).toEqual({
      appearance: { accent: 'violet' },
      sidebar: { collapsed: { cezar: true } },
    });
    // The workspace file, not the boot repo's — the per-repo twin stays empty.
    expect(await (await apiRequest(app, '/api/v1/ui-state')).json()).toEqual({});
  });

  it('round-trips future dashboard widget IDs and nested preferences through the file and API', async () => {
    const dashboard = {
      order: ['overview', 'future-widget', 'portfolio'],
      tiles: { fleet: false, futureWidget: false },
      futureSetting: { enabled: true },
    };
    expect((await putUiState({ dashboard })).status).toBe(200);
    expect(rawUiState()).toEqual({ dashboard });
    expect(await (await getUiState()).json()).toEqual({ dashboard });
    expect((await putUiState({ appearance: { accent: 'violet' } })).status).toBe(200);
    expect(rawUiState().dashboard).toEqual(dashboard);
    expect((await putUiState({ dashboard: { order: ['overview', 'overview'] } })).status).toBe(400);
    expect(rawUiState().dashboard).toEqual(dashboard);
  });

  it('round-trips the sidebar project order beside the legacy collapse map', async () => {
    // #952. Both sidebar keys share one object, and the merge is TOP-LEVEL only — so the
    // cockpit sends the whole `sidebar`, and this proves the route stores exactly that.
    const sidebar = { collapsed: { cezar: true }, projectOrder: ['shop', 'cezar', 'blog'] };
    const res = await putUiState({ sidebar });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sidebar });
    expect(rawUiState()).toEqual({ sidebar });

    // Reset is the key going away, which a whole-object write expresses by omitting it.
    expect((await putUiState({ sidebar: { collapsed: { cezar: true } } })).status).toBe(200);
    expect(rawUiState()).toEqual({ sidebar: { collapsed: { cezar: true } } });
  });

  it.each([
    ['a non-string id', ['shop', 7]],
    ['an empty id', ['shop', '']],
    ['an overlong id', ['shop', 'x'.repeat(65)]],
    ['more than 200 entries', Array.from({ length: 201 }, (_, index) => `p-${index}`)],
    ['a value that is not a list', { shop: 1 }],
  ])('rejects a project order with %s without writing state', async (_case, projectOrder) => {
    const res = await putUiState({ sidebar: { projectOrder } });

    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toHaveProperty('error');
    expect(() => readFileSync(workspaceUiStatePath(), 'utf8')).toThrow();
  });

  it('round-trips task-table choices and preserves unknown nested siblings', async () => {
    const res = await putUiState({
      taskTable: {
        expandedColumns: { branch: false, workflow: true, futureColumn: false },
        futurePreference: { compact: true },
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      taskTable: {
        expandedColumns: { branch: false, workflow: true, futureColumn: false },
        futurePreference: { compact: true },
      },
    });
    expect(rawUiState()).toEqual({
      taskTable: {
        expandedColumns: { branch: false, workflow: true, futureColumn: false },
        futurePreference: { compact: true },
      },
    });
  });

  it.each([
    ['a non-boolean value', { branch: 'yes' }],
    ['an empty id', { '': true }],
    ['an overlong id', { ['x'.repeat(65)]: true }],
    [
      'more than 50 entries',
      Object.fromEntries(Array.from({ length: 51 }, (_, index) => [`column-${index}`, true])),
    ],
  ])('rejects task-table expanded columns with %s without writing state', async (_case, expandedColumns) => {
    const res = await putUiState({ taskTable: { expandedColumns } });

    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toHaveProperty('error');
    expect(() => readFileSync(workspaceUiStatePath(), 'utf8')).toThrow();
  });

  it('round-trips a bounded last project location including query and hash', async () => {
    const lastLocation = {
      projectId: 'storefront',
      pathname: '/p/storefront/runs/run-123',
      search: '?tab=events',
      hash: '#tool-call-9',
    };

    const res = await putUiState({ lastLocation });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ lastLocation });
    expect(await (await getUiState()).json()).toMatchObject({ lastLocation });
    expect(rawUiState()).toMatchObject({ lastLocation });
  });

  it.each([
    ['an empty project id', { projectId: '', pathname: '/p/storefront/' }],
    ['an overlong project id', { projectId: 'p'.repeat(65), pathname: '/p/storefront/' }],
    ['a non-project pathname', { projectId: 'storefront', pathname: '/settings/global' }],
    ['an overlong pathname', { projectId: 'storefront', pathname: `/p/storefront/${'x'.repeat(2035)}` }],
    ['a search without its prefix', { projectId: 'storefront', pathname: '/p/storefront/', search: 'tab=runs' }],
    [
      'an overlong search',
      { projectId: 'storefront', pathname: '/p/storefront/', search: `?${'x'.repeat(4096)}` },
    ],
    ['a hash without its prefix', { projectId: 'storefront', pathname: '/p/storefront/', hash: 'run-1' }],
    [
      'an overlong hash',
      { projectId: 'storefront', pathname: '/p/storefront/', hash: `#${'x'.repeat(2048)}` },
    ],
    ['a non-string field', { projectId: 'storefront', pathname: 42 }],
    ['an unknown field', { projectId: 'storefront', pathname: '/p/storefront/', extra: true }],
  ])('rejects lastLocation with %s without writing state', async (_case, lastLocation) => {
    const res = await putUiState({ lastLocation });

    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toHaveProperty('error');
    expect(() => readFileSync(workspaceUiStatePath(), 'utf8')).toThrow();
  });

  // Every Settings → Appearance preference has to be listed in `appearanceSchema`: the top-level
  // `.passthrough()` does NOT reach inside `appearance`, so an unlisted key is stripped here and
  // then wiped from the file by the shallow merge. The cockpit adopts this response as
  // authoritative, so a stripped key visibly reverts the control the user just touched — which is
  // exactly what happened to `width` before it was added. The client-side settings test stubs
  // `fetch` with an echo, so this route-level round-trip is the only place that can catch it.
  it('round-trips every appearance preference — accent, density AND reading width', async () => {
    const res = await putUiState({ appearance: { accent: 'violet', density: 'compact', width: 'wide' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      appearance: { accent: 'violet', density: 'compact', width: 'wide' },
    });
    expect(rawUiState()).toEqual({
      appearance: { accent: 'violet', density: 'compact', width: 'wide' },
    });
  });

  it('rejects an out-of-enum reading width instead of silently dropping it', async () => {
    const res = await putUiState({ appearance: { width: 'ultrawide' } });
    expect(res.status).toBe(400);
    expect(() => readFileSync(workspaceUiStatePath(), 'utf8')).toThrow();
  });

  it('accepts bounded provider auth failure dismissals', async () => {
    const response = await putUiState({
      dismissedProviderAuthFailures: {
        claude: 'incident-1',
        opencode: 'incident-9',
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      dismissedProviderAuthFailures: {
        claude: 'incident-1',
        opencode: 'incident-9',
      },
    });
  });

  it.each([
    ['an unknown provider', { future: 'incident-1' }],
    ['an empty incident ID', { claude: '' }],
    ['a non-string incident ID', { claude: 1 }],
    ['an overlong incident ID', { claude: 'a'.repeat(129) }],
  ])('rejects provider auth failure dismissals with %s without writing state', async (_case, dismissals) => {
    const response = await putUiState({ dismissedProviderAuthFailures: dismissals });
    expect(response.status).toBe(400);
    expect(() => readFileSync(workspaceUiStatePath(), 'utf8')).toThrow();
  });

  it('unknown keys pass through and survive later PUTs (additive, like the per-repo route)', async () => {
    await putUiState({ futurePref: { nested: 1 } });
    await putUiState({ notifications: { enabled: true } });
    expect(rawUiState()).toEqual({
      futurePref: { nested: 1 },
      notifications: { enabled: true },
    });
  });

  it('rejects a malformed known key instead of writing garbage', async () => {
    const res = await putUiState({ sidebar: { collapsed: { cezar: 'yes' } } });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toHaveProperty('error');
    expect(() => readFileSync(workspaceUiStatePath(), 'utf8')).toThrow(); // nothing written
  });

  it('caps the top-level key count at 200, same as the per-repo route', async () => {
    const keysOf = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`pref-${i}`, true]));
    expect((await putUiState(keysOf(200))).status).toBe(200);
    const over = await putUiState(keysOf(201));
    expect(over.status).toBe(400);
    expect(((await over.json()) as { error: string }).error).toContain('too many keys');
    // The at-cap state from the previous PUT still stands.
    expect(Object.keys(rawUiState())).toHaveLength(200);
  });
});
