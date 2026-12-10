import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorktree, localBranchExists, pruneOrphans, WORKTREES_DIR } from '../git-worktree.ts';
import { deleteExpiredArchivedTasks } from './archived-cleanup.ts';
import { enforceWorktreeRetention, previewConfiguredReclaim, reclaimIdleWorktrees, reclaimRunWorktrees, reclaimSelectedWorktrees, rematerializeReclaimedWorktree, sweepWorktreeBacklog } from './retention.ts';
import { RunStore, type RunRecord } from './store.ts';

// Safety audit 676767d5: every automatic removal path keeps the user's work. Each case removed the
// tree before the shared removal verdict.
const exec = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const DAY = 86_400_000;

let repo: string;
let store: RunStore;
beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), 'cez-safety-'));
  await exec('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, '.gitignore'), 'dist/\n.env\n.ai/cezar/\n');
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
async function seed(status: RunRecord['status'], finishedAgoMs = 30 * DAY, extra: Partial<RunRecord> = {}): Promise<RunRecord> {
  const run = store.createRun({ title: status, workflow: 'w', task: 't', steps: [] });
  const wt = await createWorktree(repo, run.id, 'main');
  const at = new Date(Date.now() - finishedAgoMs).toISOString();
  return store.updateRun(run.id, { status, createdAt: at, startedAt: at, finishedAt: at, worktreePath: wt.path, branch: wt.branch, baseBranch: 'main', ...extra })!;
}
const optOut = () => writeFileSync(join(repo, '.ai/cezar/config.json'), JSON.stringify({ worktreeRetention: 0 }));
const activity = (run: RunRecord) => run.finishedAt ?? run.createdAt; // the event log is written now
const idle = { isLive: () => false, holders: async () => [], activity, graceMs: 0 };
const notes = (id: string) => store.readEvents(id).filter((e) => e.type === 'note').map((e) => String((e as { message?: string }).message));

describe('automatic worktree removal keeps the user\'s work', () => {
  it('waits the grace period (Settings default 24 h) after the task ends', async () => {
    const run = await seed('done', 60_000);
    const { graceMs: _omit, ...defaultGrace } = idle;
    expect(await reclaimRunWorktrees(repo, store, [run.id], () => true, defaultGrace)).toEqual([]);
    expect(existsSync(run.worktreePath!)).toBe(true);
    expect(await reclaimRunWorktrees(repo, store, [run.id], () => true, idle)).toEqual([run.id]);
  });

  it('keeps gitignored user files (.env) the count, age and archive passes would have deleted', async () => {
    const run = await seed('done');
    writeFileSync(join(run.worktreePath!, '.env'), 'SECRET=mine\n');
    mkdirSync(join(run.worktreePath!, 'dist'));
    writeFileSync(join(run.worktreePath!, 'dist/app.js'), 'x');
    expect(await reclaimIdleWorktrees(repo, store, 7, idle)).toEqual([]);
    expect(existsSync(join(run.worktreePath!, '.env'))).toBe(true);
    expect(store.getRun(run.id)?.worktreeKeptReason).toBe('uncommitted');
    expect(notes(run.id).some((m) => m.includes('.env'))).toBe(true);
  });

  it('discards local changes of finished tasks only, and only on a local opt-in', async () => {
    const done = await seed('done');
    const review = await seed('review');
    for (const run of [done, review]) writeFileSync(join(run.worktreePath!, 'draft.txt'), 'mine\n');
    const config = join(repo, '.ai/cezar/config.json');
    writeFileSync(config, JSON.stringify({ worktreeDiscardLocalChanges: true }));
    // Committed with the repo: a clone must not arrive with deletion already switched on.
    await exec('git', ['add', '-f', '.ai/cezar/config.json'], { cwd: repo });
    expect(await reclaimIdleWorktrees(repo, store, 7, idle)).toEqual([]);

    await exec('git', ['rm', '-q', '--cached', '.ai/cezar/config.json'], { cwd: repo });
    expect(await reclaimIdleWorktrees(repo, store, 7, idle)).toEqual([done.id]);
    expect(existsSync(review.worktreePath!)).toBe(true);
    expect(notes(done.id).some((m) => m.includes('were discarded'))).toBe(true);
  });

  it('"Reclaim now" previews the landed pass with the discard opt-in as the real pass removes (PR #2743 review)', async () => {
    // Landed (no commits past main), dirty, and too recent for the age pass: only the landed pass can take it.
    const run = await seed('done', 60_000);
    writeFileSync(join(run.worktreePath!, 'draft.txt'), 'mine\n');
    const now = { ...idle, isLive: () => false };
    expect(await previewConfiguredReclaim(repo, store, now.isLive)).toEqual([]);

    writeFileSync(join(repo, '.ai/cezar/config.json'), JSON.stringify({ worktreeDiscardLocalChanges: true }));
    expect(await previewConfiguredReclaim(repo, store, now.isLive)).toEqual([run.id]);
    expect(await enforceWorktreeRetention(repo, store, now)).toEqual([run.id]);
    expect(existsSync(run.worktreePath!)).toBe(false);
  });

  it('removes a tree whose unpushed commits are on its kept branch (PR #2657 finding 1)', async () => {
    const run = await seed('failed');
    await commit(run.worktreePath!, 'feature.txt');
    const tip = (await exec('git', ['rev-parse', run.branch!], { cwd: repo })).stdout.trim();
    expect(await reclaimIdleWorktrees(repo, store, 7, idle)).toEqual([run.id]);
    expect(existsSync(run.worktreePath!)).toBe(false);
    expect((await exec('git', ['rev-parse', run.branch!], { cwd: repo })).stdout.trim()).toBe(tip);
  });

  it('slimming claims the run: a Continue meanwhile waits for it (PR #2657 finding 5)', async () => {
    const run = await seed('done', 60 * 60_000); // inside the 24 h grace: kept, so slimmed
    let release!: () => void;
    let slimStarted!: () => void;
    const started = new Promise<void>((resolve) => { slimStarted = resolve; });
    const slim = () => { slimStarted(); return new Promise<string[]>((resolve) => { release = () => resolve([]); }); };
    const sweep = sweepWorktreeBacklog(repo, store, { ...idle, graceMs: DAY, slim, slimIdleMs: 0, log: () => undefined, platform: 'linux' });
    await started;
    let resumed = false;
    const resume = rematerializeReclaimedWorktree(repo, store, run.id).then(() => { resumed = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(resumed).toBe(false);
    release();
    await resume;
    await sweep;
    expect(resumed).toBe(true);
  });

  it('keeps a tree with a stash made on its branch', async () => {
    const run = await seed('done');
    writeFileSync(join(run.worktreePath!, 'base.txt'), 'wip\n');
    await exec('git', [...GIT_ID, 'stash', 'push', '-q', '-m', 'wip'], { cwd: run.worktreePath! });
    expect(await reclaimIdleWorktrees(repo, store, 7, idle)).toEqual([]);
    expect(existsSync(run.worktreePath!)).toBe(true);
  });

  it('never touches a waiting task\'s tree', async () => {
    const run = await seed('waiting', 60 * DAY);
    expect(await reclaimIdleWorktrees(repo, store, 7, idle)).toEqual([]);
    expect(await reclaimSelectedWorktrees(repo, store, [run.id], idle)).toEqual([]);
    expect(existsSync(run.worktreePath!)).toBe(true);
  });

  it('never-reclaim (worktreeRetention 0) stops age, archive and disk-guard removal; an explicit reclaim still works', async () => {
    optOut();
    const run = await seed('done');
    expect(await reclaimIdleWorktrees(repo, store, 7, idle)).toEqual([]);
    expect(await reclaimSelectedWorktrees(repo, store, [run.id], idle)).toEqual([]);
    expect(existsSync(run.worktreePath!)).toBe(true);
    expect(await reclaimSelectedWorktrees(repo, store, [run.id], { ...idle, explicit: true })).toEqual([run.id]);
  });

  it('logs the removal on the task with the branch it can be recreated from, and Continue restores it', async () => {
    const run = await seed('done');
    await commit(run.worktreePath!, 'landed.txt');
    await exec('git', ['merge', '-q', '--ff-only', run.branch!], { cwd: repo });
    expect(await reclaimIdleWorktrees(repo, store, 7, idle)).toEqual([run.id]);
    expect(existsSync(run.worktreePath!)).toBe(false);
    expect(notes(run.id).some((m) => m.includes('worktree removed') && m.includes(run.branch!))).toBe(true);
    expect(await localBranchExists(repo, run.branch!)).toBe(true);
    expect(await rematerializeReclaimedWorktree(repo, store, run.id)).toBe(true);
    expect(existsSync(join(run.worktreePath!, 'landed.txt'))).toBe(true);
  });
});

describe('orphaned worktrees', () => {
  const ORPHAN = '77777777-7777-4777-8777-777777777777';

  it('keep gitignored user files and are reported', async () => {
    const wt = await createWorktree(repo, ORPHAN, 'main');
    writeFileSync(join(wt.path, '.env'), 'SECRET=mine\n');
    const kept: string[] = [];
    expect(await pruneOrphans(repo, new Set(), undefined, { graceMs: 0, onKept: (id, reason) => kept.push(`${id}:${reason}`) })).toEqual([]);
    expect(kept).toEqual([`${ORPHAN}:ignored-user-files`]);
    expect(existsSync(join(wt.path, '.env'))).toBe(true);
  });

  it('wait the grace period after they were last touched', async () => {
    const wt = await createWorktree(repo, ORPHAN, 'main');
    const kept: string[] = [];
    expect(await pruneOrphans(repo, new Set(), undefined, { graceMs: DAY, onKept: (_id, reason) => kept.push(reason) })).toEqual([]);
    expect(kept).toEqual(['grace']);
    expect(existsSync(wt.path)).toBe(true);
  });

  it('are only reported under never-reclaim, by every caller', async () => {
    optOut();
    const wt = await createWorktree(repo, ORPHAN, 'main');
    expect(await pruneOrphans(repo, new Set(), undefined, { graceMs: 0 })).toEqual([]);
    const result = await sweepWorktreeBacklog(repo, store, { ...idle, log: () => undefined, orphanMinAgeMs: 0, nowMs: () => Date.now() + 60_000, platform: 'linux' });
    expect(result.keptOrphans).toEqual([{ runId: ORPHAN, reason: 'never-reclaim' }]);
    expect(existsSync(wt.path)).toBe(true);
    expect(existsSync(join(repo, WORKTREES_DIR, ORPHAN))).toBe(true);
  });
});

describe('archived-task deletion', () => {
  it('keeps a task whose tree holds gitignored user files', async () => {
    const run = await seed('done', 200 * DAY, { archived: true, archivedAt: new Date(Date.now() - 200 * DAY).toISOString() } as Partial<RunRecord>);
    writeFileSync(join(run.worktreePath!, '.env'), 'SECRET=mine\n');
    const result = await deleteExpiredArchivedTasks(repo, store, 90, { isLive: () => false, openPr: async () => false });
    expect(result.deleted).toEqual([]);
    expect(existsSync(join(run.worktreePath!, '.env'))).toBe(true);
  });
});
