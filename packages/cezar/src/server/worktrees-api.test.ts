import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorktree } from '../git-worktree.ts';
import { resetWorktreeHoldersMemo } from '../worktree-in-use.ts';
import { RunStore } from '../runs/store.ts';
import { rematerializeReclaimedWorktree } from '../runs/retention.ts';
import type { RunManager } from '../workflows/run.ts';
import type { TerminalSessions } from './terminal/sessions.ts';
import { createApp } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

/**
 * The worktree management panel API (#483 Phase 2). `GET /api/v1/worktrees` lists
 * materialized worktrees with disk usage + retention state; `POST
 * /api/v1/worktrees/reclaim` force-runs the enforcer. Both additive and
 * best-effort — never error.
 */
describe('the worktrees API', () => {
  let repoRoot: string;
  let cezHome: string;
  let store: RunStore;
  let app: Hono;
  const savedHome = process.env.CEZ_HOME;

  beforeEach(async () => {
    // `keep` now falls back to the workspace default, so pin CEZ_HOME at an
    // empty temp dir — the suite must never read the developer's real ~/.cezar.
    cezHome = mkdtempSync(join(tmpdir(), 'cez-wtapi-home-'));
    process.env.CEZ_HOME = cezHome;
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-wtapi-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'base.txt'), 'base\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    app = createApp({ repoRoot, store, manager: { isActive: () => false } as unknown as RunManager, version: '0.0.0-test' });
  });

  afterEach(() => {
    store.flush();
    if (savedHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = savedHome;
    rmSync(repoRoot, { recursive: true, force: true });
    rmSync(cezHome, { recursive: true, force: true });
  });

  async function seed(
    id: string,
    status: 'done' | 'review' | 'running',
    finishedAt?: string,
  ): Promise<string> {
    const wt = await createWorktree(repoRoot, id, 'main');
    const rec = store.createRun({ title: `run ${id.slice(0, 4)}`, workflow: 'w', task: 't', steps: [] });
    store.updateRun(rec.id, { status, finishedAt, worktreePath: wt.path, branch: wt.branch });
    return rec.id;
  }

  const getWorktrees = async () =>
    (await (
      await apiRequest(app, '/api/v1/worktrees')
    ).json()) as {
      worktrees: Array<{
        runId: string;
        title: string;
        status: string;
        branch: string | null;
        sizeBytes: number | null;
        finishedAt: string | null;
        reclaimable: boolean;
      }>;
      totalBytes: number | null;
      keep: number;
      sizesPending?: true;
    };

  it('lists materialized worktrees with sizes, the keep-limit, and a reclaimable flag', async () => {
    const doneId = await seed('11111111-1111-4111-8111-111111111111', 'done', '2026-07-01T00:00:00Z');
    const reviewId = await seed('22222222-2222-4222-8222-222222222222', 'review', '2026-07-02T00:00:00Z');
    const runningId = await seed('33333333-3333-4333-8333-333333333333', 'running');

    const body = await getWorktrees();
    expect(body.keep).toBe(10); // schema default
    expect(body.worktrees).toHaveLength(3);

    const byRun = Object.fromEntries(body.worktrees.map((w) => [w.runId, w]));
    // reclaimable flag matches the selector's rule: finished + has dir + not stamped.
    expect(byRun[doneId]!.reclaimable).toBe(true);
    expect(byRun[reviewId]!.reclaimable).toBe(true); // review is restorable from its branch
    expect(byRun[runningId]!.reclaimable).toBe(false); // live work

    // The first load answers before the background `du` (null sizes, null total); a later one has real sizes.
    expect(byRun[doneId]!.branch).toMatch(/^cez\//);
    expect(byRun[doneId]!.sizeBytes).toBeNull();
    expect(body.totalBytes).toBeNull();
    expect(body.sizesPending).toBe(true);
    await vi.waitFor(async () => {
      const later = await getWorktrees();
      expect(later.worktrees.every((w) => typeof w.sizeBytes === 'number')).toBe(true);
      expect(later.totalBytes).not.toBeNull();
      expect(later).not.toHaveProperty('sizesPending');
    }, { timeout: 10_000 });
  }, 15_000);

  it('reflects the configured keep-limit', async () => {
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ worktreeRetention: 2 }), 'utf8');
    expect((await getWorktrees()).keep).toBe(2);
  });

  it('inherits the workspace default when the repo sets no retention of its own', async () => {
    writeFileSync(
      join(cezHome, 'config.json'),
      JSON.stringify({ resources: { worktreeRetentionDefault: 4 } }),
      'utf8',
    );
    expect((await getWorktrees()).keep).toBe(4);
    // A repo that sets its own still wins — the workspace value only seeds.
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ worktreeRetention: 2 }), 'utf8');
    expect((await getWorktrees()).keep).toBe(2);
  });

  it('POST /reclaim reclaims down to the limit and returns the reclaimed ids', async () => {
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ worktreeRetention: 1 }), 'utf8');
    const oldId = await seed('44444444-4444-4444-8444-444444444444', 'done', '2026-07-01T00:00:00Z');
    await seed('55555555-5555-4555-8555-555555555555', 'done', '2026-07-09T00:00:00Z');

    const res = await apiRequest(app, '/api/v1/worktrees/reclaim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(200);
    const { reclaimed } = (await res.json()) as { reclaimed: string[] };
    expect(reclaimed).toEqual([oldId]); // the oldest over the keep=1 budget

    // The reclaimed worktree drops out of the listing (its dir is gone).
    const body = await getWorktrees();
    expect(body.worktrees.map((w) => w.runId)).not.toContain(oldId);
  });

  it('the Reclaim now dry run lists exactly what the real pass removes, fresh and archived trees included', async () => {
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ worktreeRetention: 1 }), 'utf8');
    // Finished minutes ago: inside the default 24 h grace, which Reclaim now skips.
    const recent = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const oldId = await seed('66666666-6666-4666-8666-666666666666', 'done', recent(30));
    await seed('77777777-7777-4777-8777-777777777777', 'done', recent(10));
    const archivedId = await seed('88888888-8888-4888-8888-888888888888', 'review', recent(20));
    store.updateRun(archivedId, { archived: true, archivedAt: recent(5) });
    const post = async (body: object) => (await (await apiRequest(app, '/api/v1/worktrees/reclaim', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })).json()) as { reclaimed: string[] };

    const preview = await post({ dryRun: true });
    const real = await post({});
    expect(real.reclaimed.sort()).toEqual([oldId, archivedId].sort());
    expect(preview.reclaimed.sort()).toEqual(real.reclaimed.sort());
  });

  describe('the Reclaim now dry run against the real pass (#2666 review)', () => {
    const recent = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const git = async (cwd: string, ...args: string[]) => (await run('git', [...GIT_ID, ...args], { cwd })).stdout.trim();
    const wtOf = (id: string) => store.getRun(id)!.worktreePath!;
    const commitIn = async (cwd: string, name: string) => {
      writeFileSync(join(cwd, name), `${name}\n`);
      await git(cwd, 'add', '-A');
      await git(cwd, 'commit', '-q', '-m', name);
      return git(cwd, 'rev-parse', 'HEAD');
    };
    const seedRun = (status: 'done' | 'review', min: number) => seed(randomUUID(), status, recent(min));
    const reclaimOn = async (target: Hono, body: object) => ((await (await apiRequest(target, '/api/v1/worktrees/reclaim', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })).json()) as { reclaimed: string[] }).reclaimed;
    /** Preview first, then the real pass; both answers, sorted. */
    const both = async (target: Hono = app) => {
      const preview = (await reclaimOn(target, { dryRun: true })).sort();
      return { preview, real: (await reclaimOn(target, {})).sort() };
    };
    const keep = (n: number) => writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ worktreeRetention: n }), 'utf8');

    it('a landed tree is listed and stops counting toward keep', async () => {
      keep(1);
      const older = await seedRun('done', 30);
      await seedRun('done', 20);
      // Newest, and its work is already in its base branch: the landed pass takes it first.
      const landed = await seedRun('done', 5);
      store.updateRun(landed, { baseBranch: 'main' });
      const { preview, real } = await both();
      expect(real).toEqual([landed, older].sort());
      expect(preview).toEqual(real);
    });

    it('the landed pass counts a push only for an ended task (remotes: ended)', async () => {
      keep(10);
      const ended = await seedRun('done', 30);
      const reviewed = await seedRun('review', 30);
      store.updateRun(reviewed, { baseBranch: 'main' });
      for (const [id, name] of [[ended, 'd'], [reviewed, 'r']] as const) {
        const sha = await commitIn(wtOf(id), `${name}.txt`);
        await git(repoRoot, 'update-ref', `refs/remotes/origin/${name}`, sha);
      }
      const { preview, real } = await both();
      expect(real).toEqual([ended]);
      expect(preview).toEqual(real);
    });

    it('a commit only on a remote-tracking ref is preserved; an unpushed one keeps the tree', async () => {
      keep(10);
      const pushed = await seedRun('review', 30);
      const unpushed = await seedRun('review', 30);
      for (const [id, name] of [[pushed, 'p'], [unpushed, 'u']] as const) {
        await git(wtOf(id), 'checkout', '-q', '--detach');
        const sha = await commitIn(wtOf(id), `${name}.txt`);
        if (id === pushed) await git(repoRoot, 'update-ref', 'refs/remotes/origin/p', sha);
        store.updateRun(id, { archived: true, archivedAt: recent(5) });
      }
      const { preview, real } = await both();
      expect(real).toEqual([pushed]);
      expect(preview).toEqual(real);
    });

    it('a count candidate with an untracked file or an unpushed commit is left out of both', async () => {
      keep(1);
      const untracked = await seedRun('done', 40);
      writeFileSync(join(wtOf(untracked), 'notes.txt'), 'mine\n');
      const unpushed = await seedRun('done', 30);
      await git(wtOf(unpushed), 'checkout', '-q', '--detach');
      await commitIn(wtOf(unpushed), 'u.txt');
      await seedRun('done', 5);
      const { preview, real } = await both();
      expect(real).toEqual([]);
      expect(preview).toEqual([]);
      expect(existsSync(wtOf(untracked)) && existsSync(wtOf(unpushed))).toBe(true);
    });

    it('a removal a lifecycle hook gates is left out of the preview, as the real pass leaves it out', async () => {
      keep(1);
      const older = await seedRun('done', 30);
      await seedRun('done', 5);
      const handed: string[] = [];
      const lifecycle = { requiresGate: async () => true, reclaim: async (id: string) => { handed.push(id); return true; } };
      const gated = createApp({ repoRoot, store, manager: { isActive: () => false, lifecycle } as unknown as RunManager, version: '0.0.0-test' });
      const { preview, real } = await both(gated);
      expect(real).toEqual([]);
      expect(handed).toEqual([older]);
      expect(preview).toEqual([]);
    });

    it('a hook-gated landed tree still counts toward keep, in the preview as in the real pass', async () => {
      keep(1);
      const older = await seedRun('done', 30);
      const newer = await seedRun('done', 20);
      const landed = await seedRun('done', 5);
      store.updateRun(landed, { baseBranch: 'main' });
      // The coordinator only queues a gated removal: the run is not stamped reclaimed when it returns.
      const handed: string[] = [];
      const lifecycle = { requiresGate: async (id: string) => id === landed, reclaim: async (id: string) => { handed.push(id); return false; } };
      const gated = createApp({ repoRoot, store, manager: { isActive: () => false, lifecycle } as unknown as RunManager, version: '0.0.0-test' });
      const { preview, real } = await both(gated);
      expect(handed).toContain(landed);
      expect(real).toEqual([older, newer].sort());
      expect(preview).toEqual(real);
    });

    it('a tree a resume has claimed is left out of the preview, as the real pass skips it', async () => {
      keep(1);
      const older = await seedRun('done', 30);
      await seedRun('done', 5);
      // The claim Continue takes first. It lives in module state for 10 minutes and cannot be released
      // from outside; harmless, because every run here has a fresh random id no other test reuses.
      await rematerializeReclaimedWorktree(repoRoot, store, older);
      const { preview, real } = await both();
      expect(real).toEqual([]);
      expect(preview).toEqual([]);
      expect(existsSync(wtOf(older))).toBe(true);
    });
  });

  it('POST /reclaim is a 200 no-op on empty state', async () => {
    const res = await apiRequest(app, '/api/v1/worktrees/reclaim', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reclaimed: [] });
  });

  it('GET returns an empty listing when there are no materialized worktrees', async () => {
    const body = await getWorktrees();
    expect(body.worktrees).toEqual([]);
    expect(body.totalBytes).toBe(0);
  });

  it('omits worktrees whose directory no longer exists on disk', async () => {
    const id = await seed('66666666-6666-4666-8666-666666666666', 'done', '2026-07-01T00:00:00Z');
    const wtPath = store.getRun(id)?.worktreePath as string;
    rmSync(wtPath, { recursive: true, force: true });
    expect(existsSync(wtPath)).toBe(false);
    expect((await getWorktrees()).worktrees.map((w) => w.runId)).not.toContain(id);
  });

  it('a worktree this cezar runs from is shown as protected and an explicit remove or delete is refused', async () => {
    const id = await seed('77777777-7777-4777-8777-777777777777', 'done', '2026-07-01T00:00:00Z');
    const wtPath = store.getRun(id)?.worktreePath as string;
    const cwd = process.cwd();
    resetWorktreeHoldersMemo();
    process.chdir(wtPath);
    try {
      const row = (await getWorktrees()).worktrees.find((w) => w.runId === id) as { reclaimable: boolean; inUse?: string };
      expect(row.inUse).toBe('this cezar runs from it (working directory)');
      expect(row.reclaimable).toBe(false);

      const guarded = createApp({ repoRoot, store, manager: { isActive: () => false } as unknown as RunManager, version: '0.0.0-test' });
      for (const [method, path] of [['POST', `/api/v1/runs/${id}/remove-worktree`], ['DELETE', `/api/v1/runs/${id}`]] as const) {
        const res = await apiRequest(guarded, path, { method });
        expect(res.status).toBe(409);
        expect(((await res.json()) as { error: string }).error).toMatch(/^worktree is in use — this cezar runs from it/);
      }
      expect(existsSync(wtPath)).toBe(true);
      expect(store.getRun(id)?.worktreePath).toBe(wtPath);
    } finally {
      process.chdir(cwd);
      resetWorktreeHoldersMemo();
    }
    // Eligible again once nothing runs from it.
    expect((await getWorktrees()).worktrees.find((w) => w.runId === id)).toMatchObject({ reclaimable: true });
  });
  it.skipIf(process.platform === 'win32')("a dev server the task's own terminal started does not block that task's delete", async () => {
    const id = await seed('88888888-8888-4888-8888-888888888888', 'done', '2026-07-01T00:00:00Z');
    const wtPath = store.getRun(id)?.worktreePath as string;
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: wtPath, stdio: 'ignore' });
    await new Promise((done) => child.once('spawn', done));
    let open = true;
    const terminalSessions = {
      listFor: (runId: string) => (open && runId === id ? [{ id: 'shell-1' }] : []),
      kill: () => { open = false; child.kill('SIGTERM'); return true; },
      closeAll: () => undefined,
    } as unknown as TerminalSessions;
    resetWorktreeHoldersMemo();
    try {
      const withShell = createApp({ repoRoot, store, manager: { isActive: () => false } as unknown as RunManager, version: '0.0.0-test', terminalSessions });
      const res = await apiRequest(withShell, `/api/v1/runs/${id}`, { method: 'DELETE' });
      expect(res.status).toBe(200);
      expect(open).toBe(false);
      expect(existsSync(wtPath)).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      resetWorktreeHoldersMemo();
    }
  });
});
