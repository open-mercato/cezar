import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { pruneOrphans as PruneOrphans } from '../git-worktree.ts';
import type { getRepoInfo as GetRepoInfo } from './git.ts';

const mocks = vi.hoisted(() => ({ enforce: vi.fn(), prune: vi.fn(), repoInfo: vi.fn() }));
vi.mock('../runs/retention.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../runs/retention.ts')>()),
  enforceWorktreeRetention: mocks.enforce,
}));
vi.mock('../git-worktree.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git-worktree.ts')>()),
  pruneOrphans: mocks.prune,
}));
vi.mock('./git.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./git.ts')>()),
  getRepoInfo: mocks.repoInfo,
}));

const { ProjectContexts } = await import('./project-context.ts');
const { RunManager } = await import('../workflows/run.ts');
const realPrune = (await vi.importActual<typeof import('../git-worktree.ts')>('../git-worktree.ts')).pruneOrphans;
const realRepoInfo = (await vi.importActual<typeof import('./git.ts')>('./git.ts')).getRepoInfo;

/** The worktree sweeps spawn git per worktree: the first read of a project must not wait on them. */
describe('ProjectContexts worktree sweep', () => {
  let root: string;
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=test', ...args], { cwd: root });
  const contextsFor = () => new ProjectContexts({ listProjects: async () => [{ id: 'a', root, status: 'ok' }] });

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'cez-ctx-sweep-')));
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    mocks.enforce.mockReset().mockResolvedValue([]);
    mocks.prune.mockReset().mockResolvedValue([]);
    mocks.repoInfo.mockReset().mockImplementation(realRepoInfo as typeof GetRepoInfo);
    // The manager's own archived-task backlog also prunes; only the build's sweep is under test here.
    vi.spyOn(RunManager.prototype, 'scheduleRetention').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('answers the first read before retention finishes, then runs it', async () => {
    let finish!: () => void;
    mocks.enforce.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const contexts = contextsFor();
    const ctx = await contexts.context('a');
    expect(ctx.id).toBe('a');
    await vi.waitFor(() => expect(mocks.enforce).toHaveBeenCalledOnce(), { timeout: 5000 });
    expect(mocks.enforce.mock.calls[0]?.[0]).toBe(root);
    finish();
    await contexts.shutdownAll();
  });

  it('skips orphan cleanup and retention for a context disposed while the repo was being read', async () => {
    let answer!: (info: Awaited<ReturnType<typeof GetRepoInfo>>) => void;
    mocks.repoInfo.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const contexts = contextsFor();
    await contexts.context('a');
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    const info = await realRepoInfo(root);
    contexts.dispose('a');
    answer(info);
    // Nothing else is awaited between the repo read and the cleanup: one macrotask settles the sweep.
    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.prune).not.toHaveBeenCalled();
    expect(mocks.enforce).not.toHaveBeenCalled();
  });

  it('stops retention and treats every run as live once the context is disposed mid-retention', async () => {
    let isLive!: (id: string) => boolean;
    let aborted!: () => boolean;
    let finish!: () => void;
    mocks.enforce.mockImplementation((_root: string, _store: unknown, opts: { isLive: (id: string) => boolean; aborted: () => boolean }) => {
      ({ isLive, aborted } = opts);
      return new Promise<void>((resolve) => { finish = resolve; });
    });
    const contexts = contextsFor();
    await contexts.context('a');
    await vi.waitFor(() => expect(mocks.enforce).toHaveBeenCalledOnce(), { timeout: 5000 });
    expect([isLive('idle-run'), aborted()]).toEqual([false, false]);
    contexts.dispose('a');
    expect([isLive('idle-run'), aborted()]).toEqual([true, true]);
    finish();
  });

  it('waits for a running sweep before shutdown settles', async () => {
    let finish!: () => void;
    mocks.enforce.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const contexts = contextsFor();
    await contexts.context('a');
    await vi.waitFor(() => expect(mocks.enforce).toHaveBeenCalledOnce(), { timeout: 5000 });
    let settled = false;
    const shutdown = contexts.shutdownAll().then(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    finish();
    await shutdown;
    expect(settled).toBe(true);
  });

  it('keeps the worktree of a task created while the sweep runs, even with no grace', async () => {
    const contexts = contextsFor();
    let worktree = '';
    mocks.prune.mockImplementation(async (...[repoRoot, validIds, canRemove]: Parameters<typeof PruneOrphans>) => {
      // The sweep took its snapshot of run ids; a task is created now, with its worktree.
      const ctx = contexts.peek('a')!;
      const run = ctx.store.createRun({ title: 'new task', workflow: 'quick-task', task: 'x', steps: [] });
      worktree = join(root, '.ai/cezar/worktrees', run.id);
      git('worktree', 'add', '-q', '-b', `cez/${run.id.slice(0, 8)}`, worktree);
      expect(validIds.has(run.id)).toBe(false);
      return realPrune(repoRoot, validIds, canRemove, { graceMs: 0, autoReclaim: true });
    });
    await contexts.context('a');
    await vi.waitFor(() => expect(mocks.enforce).toHaveBeenCalledOnce(), { timeout: 10_000 });
    expect(existsSync(worktree)).toBe(true);
    await contexts.shutdownAll();
  });
});
