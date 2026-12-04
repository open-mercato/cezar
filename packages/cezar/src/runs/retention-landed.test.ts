import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorktree, localBranchExists } from '../git-worktree.ts';
import { reclaimLandedWorktrees, rematerializeReclaimedWorktree } from './retention.ts';
import { RunStore, type RunRecord } from './store.ts';

// Brief item 1: a tree goes as soon as its work has landed or the ended task's work is pushed;
// anything that would be lost stays and is flagged.
const exec = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

describe('reclaimLandedWorktrees', () => {
  let repo: string;
  let store: RunStore;

  beforeEach(async () => {
    repo = mkdtempSync(join(tmpdir(), 'cez-landed-'));
    await exec('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    await exec('git', ['add', '-A'], { cwd: repo });
    await exec('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repo });
    mkdirSync(join(repo, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repo, '.ai/cezar'));
  });
  afterEach(() => {
    store.flush();
    rmSync(repo, { recursive: true, force: true });
  });

  async function commit(dir: string, file: string): Promise<void> {
    writeFileSync(join(dir, file), `${file}\n`);
    await exec('git', ['add', '-A'], { cwd: dir });
    await exec('git', [...GIT_ID, 'commit', '-q', '-m', file], { cwd: dir });
  }

  async function seed(status: RunRecord['status'], base: string, extra: Partial<RunRecord> = {}): Promise<RunRecord> {
    const run = store.createRun({ title: status, workflow: 'w', task: 't', steps: [] });
    const wt = await createWorktree(repo, run.id, base);
    await commit(wt.path, `${run.id.slice(0, 8)}.txt`);
    const at = new Date().toISOString();
    return store.updateRun(run.id, { status, finishedAt: at, worktreePath: wt.path, branch: wt.branch, baseBranch: base, ...extra })!;
  }

  const opts = { isLive: () => false, holders: async () => [], graceMs: 0 };
  const notes = (id: string) => store.readEvents(id).filter((e) => e.type === 'note').map((e) => String((e as { message?: string }).message));

  it('reclaims a child whose work landed in its parent, and Continue brings its tree back', async () => {
    const parent = await seed('running', 'main');
    const child = await seed('review', parent.branch!, { dispatch: { rootRunId: parent.id, parentRunId: parent.id } } as Partial<RunRecord>);
    const other = await seed('review', parent.branch!, { dispatch: { rootRunId: parent.id, parentRunId: parent.id } } as Partial<RunRecord>);

    // Not merged yet: both children keep their trees, and a review run is never flagged.
    expect(await reclaimLandedWorktrees(repo, store, opts)).toEqual([]);
    expect(store.getRun(child.id)?.worktreeKeptReason).toBeUndefined();

    await exec('git', [...GIT_ID, 'merge', '-q', '--no-ff', '-m', 'merge child', child.branch!], { cwd: parent.worktreePath! });
    expect(await reclaimLandedWorktrees(repo, store, opts)).toEqual([child.id]);
    expect(existsSync(child.worktreePath!)).toBe(false);
    expect(store.getRun(child.id)?.worktreeReclaimedAt).toBeDefined();
    expect(await localBranchExists(repo, child.branch!)).toBe(true);
    expect(existsSync(other.worktreePath!)).toBe(true);
    expect(existsSync(parent.worktreePath!)).toBe(true); // running

    expect(await rematerializeReclaimedWorktree(repo, store, child.id)).toBe(true);
    expect(existsSync(join(child.worktreePath!, `${child.id.slice(0, 8)}.txt`))).toBe(true);
    expect(store.getRun(child.id)?.worktreeReclaimedAt).toBeUndefined();
  });

  it('reclaims an ended task whose branch is pushed', async () => {
    const remote = mkdtempSync(join(tmpdir(), 'cez-landed-remote-'));
    try {
      await exec('git', ['init', '-q', '--bare'], { cwd: remote });
      await exec('git', ['remote', 'add', 'origin', remote], { cwd: repo });
      const run = await seed('done', 'main');
      await exec('git', ['push', '-q', 'origin', run.branch!], { cwd: run.worktreePath! });
      expect(await reclaimLandedWorktrees(repo, store, opts)).toEqual([run.id]);
      expect(existsSync(run.worktreePath!)).toBe(false);
      expect(await localBranchExists(repo, run.branch!)).toBe(true);
    } finally {
      rmSync(remote, { recursive: true, force: true });
    }
  });

  it('keeps and flags an ended task with unpushed commits, once, and clears the flag after it lands', async () => {
    const run = await seed('failed', 'main');
    expect(await reclaimLandedWorktrees(repo, store, opts)).toEqual([]);
    expect(existsSync(run.worktreePath!)).toBe(true);
    expect(store.getRun(run.id)?.worktreeKeptReason).toBe('unpushed');
    expect(await reclaimLandedWorktrees(repo, store, opts)).toEqual([]);
    expect(notes(run.id).filter((m) => m.startsWith('worktree kept'))).toHaveLength(1);

    await exec('git', [...GIT_ID, 'merge', '-q', '--ff-only', run.branch!], { cwd: repo });
    expect(await reclaimLandedWorktrees(repo, store, opts)).toEqual([run.id]);
    expect(store.getRun(run.id)?.worktreeKeptReason).toBeUndefined();
  });

  it('keeps and flags an ended task with uncommitted changes, even when its commits are merged', async () => {
    const run = await seed('done', 'main');
    await exec('git', [...GIT_ID, 'merge', '-q', '--ff-only', run.branch!], { cwd: repo });
    writeFileSync(join(run.worktreePath!, 'unsaved.txt'), 'x');
    expect(await reclaimLandedWorktrees(repo, store, opts)).toEqual([]);
    expect(existsSync(join(run.worktreePath!, 'unsaved.txt'))).toBe(true);
    expect(store.getRun(run.id)?.worktreeKeptReason).toBe('uncommitted');
    expect(notes(run.id).some((m) => m.includes('uncommitted'))).toBe(true);
  });

  it('a review run is reclaimed only once merged, never on a push alone; live and pinned runs stay', async () => {
    const remote = mkdtempSync(join(tmpdir(), 'cez-landed-remote-'));
    try {
      await exec('git', ['init', '-q', '--bare'], { cwd: remote });
      await exec('git', ['remote', 'add', 'origin', remote], { cwd: repo });
      const review = await seed('review', 'main');
      await exec('git', ['push', '-q', 'origin', review.branch!], { cwd: review.worktreePath! });
      const live = await seed('done', 'main');
      const pinned = await seed('done', 'main', { pinned: true });
      await exec('git', ['push', '-q', 'origin', live.branch!, pinned.branch!], { cwd: repo });
      expect(await reclaimLandedWorktrees(repo, store, { ...opts, isLive: (id) => id === live.id })).toEqual([]);
      for (const run of [review, live, pinned]) expect(existsSync(run.worktreePath!)).toBe(true);
    } finally {
      rmSync(remote, { recursive: true, force: true });
    }
  });
});
