import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Real thresholds need gigabytes; the fixtures use bytes. Only the plan's thresholds change —
// every other export is the real module.
vi.mock('./worktree-light.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./worktree-light.ts')>();
  return {
    ...real,
    planLightCheckout: (repoRoot: string, ref: string) =>
      real.planLightCheckout(repoRoot, ref, { largeFileBytes: 1000, minTotalBytes: 1500 }),
  };
});

const { autosaveCommit, createWorktree, removeWorktree, worktreeHasUnpreservedWork } = await import('./git-worktree.ts');
const { parseLargeBlobs, skippedLargeFiles } = await import('./worktree-light.ts');
const { worktreeRemovalVerdict } = await import('./worktree-removal.ts');
const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];

async function git(cwd: string, args: string[]): Promise<string> {
  return (await run('git', args, { cwd })).stdout;
}

describe('parseLargeBlobs', () => {
  it('selects blobs at or over the limit and ignores submodules and small files', () => {
    const out = [
      '100644 blob aaa    2000\tmedia/film v1.mp4',
      '100644 blob bbb      10\tREADME.md',
      '160000 commit ccc       -\tvendor/sub',
      '100644 blob ddd    1000\texact.bin',
      '',
    ].join('\0');
    expect(parseLargeBlobs(out, 1000)).toEqual({ paths: ['media/film v1.mp4', 'exact.bin'], bytes: 3000 });
  });
});

describe('light task worktrees (media-heavy repos)', () => {
  let repo: string | undefined;
  afterEach(() => {
    delete process.env.CEZ_WORKTREE_SKIP_LARGE;
    if (repo) rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    repo = undefined;
  });

  async function fixture(bigFiles: number): Promise<string> {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cez-wt-light-')));
    await git(dir, ['init', '-q', '-b', 'main']);
    mkdirSync(join(dir, 'media'));
    writeFileSync(join(dir, 'notes.md'), 'small\n');
    for (let i = 0; i < bigFiles; i++) writeFileSync(join(dir, 'media', `clip ${i}.mp4`), 'x'.repeat(1200));
    await git(dir, ['add', '-A']);
    await git(dir, [...GIT_ID, 'commit', '-q', '-m', 'base']);
    return dir;
  }

  it('leaves large files out of a new worktree without deleting them from the branch', async () => {
    repo = await fixture(2);
    const info = await createWorktree(repo, 'run-light', 'main');
    expect(info.skippedLarge).toEqual({ count: 2, bytes: 2400 });
    expect(existsSync(join(info.path, 'notes.md'))).toBe(true);
    expect(existsSync(join(info.path, 'media', 'clip 0.mp4'))).toBe(false);
    expect((await git(info.path, ['status', '--porcelain'])).trim()).toBe('');
    // The agent's own work commits normally and the skipped files survive in the branch tree.
    writeFileSync(join(info.path, 'notes.md'), 'edited\n');
    expect(await autosaveCommit(info.path, 'turn end')).toBe('committed');
    const tree = await git(info.path, ['ls-tree', '-r', '--name-only', 'HEAD']);
    expect(tree).toContain('media/clip 0.mp4');
    expect(tree).toContain('media/clip 1.mp4');
  });

  it('commits a skipped file the agent wrote back', async () => {
    repo = await fixture(2);
    const info = await createWorktree(repo, 'run-revive', 'main');
    writeFileSync(join(info.path, 'media', 'clip 0.mp4'), 'rerendered');
    expect(await worktreeHasUnpreservedWork(info.path)).toBe(true);
    expect(await autosaveCommit(info.path, 'turn end')).toBe('committed');
    expect(await git(info.path, ['show', 'HEAD:media/clip 0.mp4'])).toBe('rerendered');
    expect(skippedLargeFiles(info.path)).toEqual(['media/clip 1.mp4']);
  });

  it('never removes a tree whose skipped file the agent wrote back', async () => {
    repo = await fixture(2);
    const info = await createWorktree(repo, 'run-keep', 'main');
    const verdict = (extra = {}) =>
      worktreeRemovalVerdict(info.path, { repoRoot: repo!, branch: info.branch, into: ['main'], holders: async () => [], ...extra });
    expect((await verdict()).remove).toBe(true); // a clean light tree is reclaimable as before
    writeFileSync(join(info.path, 'media', 'clip 1.mp4'), 'only copy of a new render');
    const kept = await verdict();
    expect(kept.remove).toBe(false);
    expect(kept.reasons).toContain('uncommitted');
  });

  it('rematerializes a reclaimed worktree light too', async () => {
    repo = await fixture(2);
    const first = await createWorktree(repo, 'run-again', 'main');
    await removeWorktree(repo, first.path); // branch kept, as retention does
    const again = await createWorktree(repo, 'run-again', 'main', { branch: first.branch });
    expect(again.skippedLarge?.count).toBe(2);
    expect(existsSync(join(again.path, 'media', 'clip 1.mp4'))).toBe(false);
    expect(readFileSync(join(again.path, 'notes.md'), 'utf8')).toBe('small\n');
  });

  it('checks out everything when the large files stay under the total', async () => {
    repo = await fixture(1);
    const info = await createWorktree(repo, 'run-full', 'main');
    expect(info.skippedLarge).toBeUndefined();
    expect(existsSync(join(info.path, 'media', 'clip 0.mp4'))).toBe(true);
  });

  it('checks out everything with CEZ_WORKTREE_SKIP_LARGE=0', async () => {
    repo = await fixture(2);
    process.env.CEZ_WORKTREE_SKIP_LARGE = '0';
    const info = await createWorktree(repo, 'run-optout', 'main');
    expect(info.skippedLarge).toBeUndefined();
    expect(existsSync(join(info.path, 'media', 'clip 1.mp4'))).toBe(true);
  });
});
