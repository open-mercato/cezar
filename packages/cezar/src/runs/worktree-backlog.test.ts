import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorktree, localBranchExists, pruneOrphans, WORKTREES_DIR } from '../git-worktree.ts';
import { SPOTLIGHT_MARKER } from '../spotlight-exclusion.ts';
import { enforceWorktreeRetention, sweepWorktreeBacklog } from './retention.ts';
import { RunStore, type RunRecord } from './store.ts';
import { ignoredUserFiles } from '../worktree-removal.ts';
import { slimWorktree } from './worktree-slim.ts';

// Resource-caution goal: the EXISTING backlog of trees is swept on a timer, orphans with nothing
// to lose go, orphans with work stay, every tree leaves Spotlight, and kept trees are slimmed.
const exec = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

let repo: string;
let store: RunStore;

beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), 'cez-backlog-'));
  await exec('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, '.gitignore'), 'dist/\ncoverage/\nnode_modules/\n.cache/\n.ai/cezar/\n');
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  await exec('git', ['add', '-A'], { cwd: repo });
  await exec('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repo });
  mkdirSync(join(repo, '.ai/cezar'), { recursive: true });
  store = RunStore.open(join(repo, '.ai/cezar'));
});
afterEach(() => {
  store.flush();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
});

async function commit(dir: string, file: string): Promise<void> {
  writeFileSync(join(dir, file), `${file}\n`);
  await exec('git', ['add', '-A'], { cwd: dir });
  await exec('git', [...GIT_ID, 'commit', '-q', '-m', file], { cwd: dir });
}

async function seed(status: RunRecord['status'], opts: { commit?: boolean; extra?: Partial<RunRecord> } = {}): Promise<RunRecord> {
  const run = store.createRun({ title: status, workflow: 'w', task: 't', steps: [] });
  const wt = await createWorktree(repo, run.id, 'main');
  if (opts.commit) await commit(wt.path, `${run.id.slice(0, 8)}.txt`);
  return store.updateRun(run.id, {
    status, finishedAt: new Date().toISOString(), worktreePath: wt.path, branch: wt.branch, baseBranch: 'main', ...opts.extra,
  })!;
}

const base = { isLive: () => false, holders: async () => [], graceMs: 0, log: () => undefined, slimIdleMs: 0, orphanMinAgeMs: 0, platform: 'linux' as NodeJS.Platform };

describe('sweepWorktreeBacklog', () => {
  it('reclaims a pre-existing finished tree with no commits of its own, keeping its branch', async () => {
    const done = await seed('done');
    const unpushed = await seed('failed', { commit: true });
    const result = await sweepWorktreeBacklog(repo, store, base);
    expect(result.reclaimed).toEqual([done.id]);
    expect(existsSync(done.worktreePath!)).toBe(false);
    expect(await localBranchExists(repo, done.branch!)).toBe(true);
    expect(existsSync(unpushed.worktreePath!)).toBe(true);
    expect(store.getRun(unpushed.id)?.worktreeKeptReason).toBe('unpushed');
  });

  it('removes an orphan with nothing to lose and keeps one holding unpushed commits', async () => {
    const empty = '11111111-1111-4111-8111-111111111111';
    const busy = '22222222-2222-4222-8222-222222222222';
    await createWorktree(repo, empty, 'main');
    const kept = await createWorktree(repo, busy, 'main');
    await commit(kept.path, 'unpushed.txt');
    const lines: string[] = [];
    const result = await sweepWorktreeBacklog(repo, store, { ...base, log: (l) => lines.push(l) });
    expect(result.orphans).toEqual([empty]);
    expect(result.keptOrphans).toEqual([{ runId: busy, reason: 'unpushed' }]);
    expect(existsSync(kept.path)).toBe(true);
    expect(await localBranchExists(repo, kept.branch)).toBe(true);
    expect(lines.some((l) => l.includes('kept orphaned worktree 22222222'))).toBe(true);
  });

  it('leaves a freshly created orphan alone (another process may own it)', async () => {
    const id = '66666666-6666-4666-8666-666666666666';
    const wt = await createWorktree(repo, id, 'main');
    const result = await sweepWorktreeBacklog(repo, store, { ...base, orphanMinAgeMs: 60 * 60_000 });
    expect(result.orphans).toEqual([]);
    expect(existsSync(wt.path)).toBe(true);
  });

  it('marks every existing tree and the worktrees folder never-index (macOS)', async () => {
    const run = await seed('review', { commit: true });
    const parent = join(repo, WORKTREES_DIR);
    for (const path of [join(run.worktreePath!, SPOTLIGHT_MARKER), join(parent, SPOTLIGHT_MARKER)]) {
      if (existsSync(path)) unlinkSync(path);
    }
    const result = await sweepWorktreeBacklog(repo, store, { ...base, platform: 'darwin' });
    expect(result.marked).toEqual([run.worktreePath]);
    expect(existsSync(join(run.worktreePath!, SPOTLIGHT_MARKER))).toBe(true);
    expect(existsSync(join(parent, SPOTLIGHT_MARKER))).toBe(true);
    // The marker never shows up as work in the tree.
    const { stdout } = await exec('git', ['status', '--porcelain'], { cwd: run.worktreePath! });
    expect(stdout.trim()).toBe('');
  });

  it('slims a settled kept tree once, and never a live one', async () => {
    const review = await seed('review', { commit: true });
    const live = await seed('waiting', { commit: true });
    for (const dir of [review.worktreePath!, live.worktreePath!]) {
      for (const out of ['dist', 'packages/a/dist']) {
        mkdirSync(join(dir, out), { recursive: true });
        writeFileSync(join(dir, out, 'app.js'), 'x');
      }
    }
    const result = await sweepWorktreeBacklog(repo, store, { ...base, isLive: (id) => id === live.id });
    expect(result.slimmed).toEqual([{ runId: review.id, removed: expect.arrayContaining(['dist', 'packages/a/dist']) }]);
    expect(existsSync(join(review.worktreePath!, 'dist'))).toBe(false);
    expect(existsSync(join(live.worktreePath!, 'dist/app.js'))).toBe(true);
    const notes = store.readEvents(review.id).filter((e) => e.type === 'note').map((e) => String((e as { message?: string }).message));
    expect(notes).toContain('worktree slimmed: removed 2 regenerable directories (dist) — a rebuild restores them');
    // Not recently idle enough: left alone.
    mkdirSync(join(review.worktreePath!, 'coverage'));
    const fresh = await sweepWorktreeBacklog(repo, store, { ...base, slimIdleMs: 60 * 60_000 });
    expect(fresh.slimmed).toEqual([]);
    expect(existsSync(join(review.worktreePath!, 'coverage'))).toBe(true);
  });
});

describe('never-reclaim opt-out (worktreeRetention: 0)', () => {
  const optOut = (extra: Record<string, unknown> = {}) =>
    writeFileSync(join(repo, '.ai/cezar/config.json'), JSON.stringify({ worktreeRetention: 0, ...extra }));

  it('the default reclaims a finished task with no commits right after it settles', async () => {
    // Settled seconds ago: well inside the default age (7 days) and keep-count (10).
    const done = await seed('done');
    expect(await enforceWorktreeRetention(repo, store, { isLive: () => false, holders: async () => [], graceMs: 0 })).toEqual([done.id]);
    expect(existsSync(done.worktreePath!)).toBe(false);
  });

  it('keeps a landed tree and an unslimmed tree, and drops a stale kept flag', async () => {
    optOut();
    const done = await seed('done');
    const review = await seed('review', { commit: true });
    const flagged = await seed('failed', { commit: true, extra: { worktreeKeptReason: 'unpushed' } });
    mkdirSync(join(review.worktreePath!, 'dist'), { recursive: true });
    writeFileSync(join(review.worktreePath!, 'dist/app.js'), 'x');
    expect(await enforceWorktreeRetention(repo, store, { isLive: () => false, holders: async () => [], graceMs: 0 })).toEqual([]);
    expect(existsSync(done.worktreePath!)).toBe(true);
    expect(store.getRun(flagged.id)?.worktreeKeptReason).toBeUndefined();
    expect(existsSync(join(review.worktreePath!, 'dist/app.js'))).toBe(true);
  });

  it('the sweep honours it: no landed reclaim, no slimming; orphans only reported', async () => {
    optOut();
    const done = await seed('done');
    const review = await seed('review', { commit: true });
    mkdirSync(join(review.worktreePath!, 'dist'), { recursive: true });
    writeFileSync(join(review.worktreePath!, 'dist/app.js'), 'x');
    const orphan = '77777777-7777-4777-8777-777777777777';
    await createWorktree(repo, orphan, 'main');
    // A clock a minute ahead: the orphan's fresh mtime must not race the settle check.
    const result = await sweepWorktreeBacklog(repo, store, { ...base, nowMs: () => Date.now() + 60_000 });
    expect(result.reclaimed).toEqual([]);
    expect(result.slimmed).toEqual([]);
    expect(existsSync(done.worktreePath!)).toBe(true);
    expect(existsSync(join(review.worktreePath!, 'dist/app.js'))).toBe(true);
    expect(result.orphans).toEqual([]);
    expect(result.keptOrphans).toEqual([{ runId: orphan, reason: 'never-reclaim' }]);
    expect(existsSync(join(repo, '.ai/cezar/worktrees', orphan))).toBe(true);
  });

  it('worktreeIdleDays: 0 turns off only age reclaim: a landed tree still goes', async () => {
    writeFileSync(join(repo, '.ai/cezar/config.json'), JSON.stringify({ worktreeIdleDays: 0 }));
    const done = await seed('done');
    const result = await sweepWorktreeBacklog(repo, store, base);
    expect(result.reclaimed).toEqual([done.id]);
  });
});

describe('pruneOrphans guards', () => {
  it('keeps an orphan with uncommitted changes and one with unpushed commits', async () => {
    const dirty = '33333333-3333-4333-8333-333333333333';
    const ahead = '44444444-4444-4444-8444-444444444444';
    const dirtyWt = await createWorktree(repo, dirty, 'main');
    writeFileSync(join(dirtyWt.path, 'wip.txt'), 'wip\n');
    const aheadWt = await createWorktree(repo, ahead, 'main');
    await commit(aheadWt.path, 'ahead.txt');
    const kept: string[] = [];
    expect(await pruneOrphans(repo, new Set(), undefined, { graceMs: 0, onKept: (id, reason) => kept.push(`${id}:${reason}`) })).toEqual([]);
    expect(kept.sort()).toEqual([`${dirty}:untracked`, `${ahead}:unpushed`]);
    expect(existsSync(join(dirtyWt.path, 'wip.txt'))).toBe(true);
    expect(await localBranchExists(repo, aheadWt.branch)).toBe(true);
  });

  it('removes an orphan whose commits are merged elsewhere', async () => {
    const id = '55555555-5555-4555-8555-555555555555';
    const wt = await createWorktree(repo, id, 'main');
    await commit(wt.path, 'merged.txt');
    await exec('git', [...GIT_ID, 'merge', '-q', '--ff-only', wt.branch], { cwd: repo });
    expect(await pruneOrphans(repo, new Set(), undefined, { graceMs: 0 })).toEqual([id]);
    expect(existsSync(wt.path)).toBe(false);
  });
});

describe('slimWorktree', () => {
  it('removes ignored Swift and Xcode build output (#842)', async () => {
    const run = await seed('review', { commit: true });
    const dir = run.worktreePath!;
    writeFileSync(join(dir, '.gitignore'), '.build/\nDerivedData/\n');
    await exec('git', ['add', '.gitignore'], { cwd: dir });
    await exec('git', [...GIT_ID, 'commit', '-q', '-m', 'ignore'], { cwd: dir });
    for (const rel of ['.build/debug', 'ios/DerivedData/Build']) {
      mkdirSync(join(dir, rel), { recursive: true });
      writeFileSync(join(dir, rel, 'app.o'), 'o');
    }

    expect(await ignoredUserFiles(dir, repo)).toEqual([]);
    expect((await slimWorktree(dir)).sort()).toEqual(['.build', 'ios/DerivedData']);
  });

  it('removes only ignored regenerable dirs, never tracked files', async () => {
    const run = await seed('review', { commit: true });
    const dir = run.worktreePath!;
    mkdirSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'dist/a.js'), 'a');
    mkdirSync(join(dir, 'packages/web/coverage'), { recursive: true });
    writeFileSync(join(dir, 'packages/web/coverage/lcov'), 'c');
    mkdirSync(join(dir, 'node_modules/.cache'), { recursive: true });
    writeFileSync(join(dir, 'node_modules/.cache/x'), 'x');
    mkdirSync(join(dir, 'node_modules/pkg/dist'), { recursive: true });
    writeFileSync(join(dir, 'node_modules/pkg/dist/index.js'), 'p');
    // `build/` is not ignored: tracked source, must stay.
    mkdirSync(join(dir, 'build'));
    writeFileSync(join(dir, 'build/script.sh'), 'echo\n');
    // An ignored `.cache/` holding a force-added tracked file stays too.
    mkdirSync(join(dir, '.cache'));
    writeFileSync(join(dir, '.cache/tracked.txt'), 't');
    await exec('git', ['add', '-A'], { cwd: dir });
    await exec('git', ['add', '-f', '.cache/tracked.txt'], { cwd: dir });
    await exec('git', [...GIT_ID, 'commit', '-q', '-m', 'sources'], { cwd: dir });

    const removed = await slimWorktree(dir);
    expect(removed.sort()).toEqual(['dist', 'node_modules/.cache', 'packages/web/coverage']);
    expect(existsSync(join(dir, 'node_modules/pkg/dist/index.js'))).toBe(true);
    expect(existsSync(join(dir, 'build/script.sh'))).toBe(true);
    expect(existsSync(join(dir, '.cache/tracked.txt'))).toBe(true);

    expect(await slimWorktree(dir, { canRecloneNodeModules: async () => true })).toEqual(['node_modules']);
    expect(existsSync(join(dir, 'node_modules'))).toBe(false);
  });
});
