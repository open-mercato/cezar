import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorktreeWithOutcome, WORKTREES_DIR } from './git-worktree.ts';
import { cloneWorktreeDeps, depsCloneNote } from './worktree-deps.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try { execFileSync('chmod', ['-R', 'u+rwx', d]); } catch { /* best effort */ }
    rmSync(d, { recursive: true, force: true });
  }
});

const ok = () => ({ freeBytes: 100 * 2 ** 30, totalBytes: 500 * 2 ** 30 });

/** A committed npm workspace repo (root + packages/app) with an untracked, completed install. */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cez-deps-'));
  dirs.push(dir);
  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  run('init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(dir, 'package.json'), '{"workspaces":["packages/*"]}');
  writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3}');
  mkdirSync(join(dir, 'packages/app'), { recursive: true });
  writeFileSync(join(dir, 'packages/app/package.json'), '{}');
  run('add', '.');
  run('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  mkdirSync(join(dir, 'node_modules/left-pad'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/left-pad/index.js'), 'module.exports = 1;');
  writeFileSync(join(dir, 'node_modules/.package-lock.json'), '{}');
  mkdirSync(join(dir, 'packages/app/node_modules/dep'), { recursive: true });
  writeFileSync(join(dir, 'packages/app/node_modules/dep/index.js'), 'x');
  return dir;
}

const darwin = process.platform === 'darwin';

describe('cloneWorktreeDeps', () => {
  it.runIf(darwin)('clones root and workspace node_modules with clonefile when the lockfile matches', async () => {
    const root = repo();
    const wt = await createWorktreeWithOutcome(root, 'run-deps-1', 'main');
    expect(wt.deps).toMatchObject({ status: 'cloned', method: 'clonefile', fromMainCheckout: true, dirs: ['.', 'packages/app'] });
    expect(readFileSync(join(wt.path, 'node_modules/left-pad/index.js'), 'utf8')).toBe('module.exports = 1;');
    expect(existsSync(join(wt.path, 'packages/app/node_modules/dep/index.js'))).toBe(true);
    // A copy, not a link: writing in the clone leaves the source alone.
    writeFileSync(join(wt.path, 'node_modules/left-pad/index.js'), 'changed');
    expect(readFileSync(join(root, 'node_modules/left-pad/index.js'), 'utf8')).toBe('module.exports = 1;');
    expect(statSync(join(wt.path, 'node_modules')).isDirectory()).toBe(true);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: wt.path, encoding: 'utf8' })).toBe('');
    expect(depsCloneNote(wt.deps!)).toMatch(/^dependencies cloned from the main checkout \(node_modules, packages\/app\/node_modules; clonefile/);
  });

  it('skips when the worktree lockfile differs from every installed checkout', async () => {
    const root = repo();
    const wt = await createWorktreeWithOutcome(root, 'run-deps-2', 'main');
    rmSync(join(wt.path, 'node_modules'), { recursive: true, force: true });
    rmSync(join(wt.path, 'packages/app/node_modules'), { recursive: true, force: true });
    writeFileSync(join(wt.path, 'package-lock.json'), '{"lockfileVersion":3,"changed":true}');
    const outcome = await cloneWorktreeDeps(wt.path, root, join(root, WORKTREES_DIR), { probe: ok });
    expect(outcome).toEqual({ status: 'skipped', reason: 'no installed checkout with the same package-lock.json' });
    expect(existsSync(join(wt.path, 'node_modules'))).toBe(false);
  });

  it('skips a source whose install never completed, and a node_modules that is not gitignored', async () => {
    const root = repo();
    const worktree = join(root, WORKTREES_DIR, 'manual');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'manual', worktree], { cwd: root });
    rmSync(join(root, 'node_modules/.package-lock.json'));
    expect(await cloneWorktreeDeps(worktree, root, join(root, WORKTREES_DIR), { probe: ok, clone: async () => {} }))
      .toMatchObject({ status: 'skipped', reason: expect.stringMatching(/no installed checkout/) });
    writeFileSync(join(root, 'node_modules/.package-lock.json'), '{}');
    writeFileSync(join(worktree, '.gitignore'), '');
    expect(await cloneWorktreeDeps(worktree, root, join(root, WORKTREES_DIR), { probe: ok, clone: async () => {} }))
      .toEqual({ status: 'skipped', reason: 'node_modules is not gitignored' });
  });

  it('honours the off switch, low disk and unsupported platforms', async () => {
    const root = repo();
    const worktree = join(root, WORKTREES_DIR, 'manual');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'manual', worktree], { cwd: root });
    const parent = join(root, WORKTREES_DIR);
    expect(await cloneWorktreeDeps(worktree, root, parent, { env: { CEZ_WORKTREE_DEPS: '0' } })).toMatchObject({ status: 'skipped', reason: 'CEZ_WORKTREE_DEPS=0' });
    expect(await cloneWorktreeDeps(worktree, root, parent, { platform: 'win32', env: {} })).toMatchObject({ status: 'skipped' });
    expect(await cloneWorktreeDeps(worktree, root, parent, { env: {}, probe: () => ({ freeBytes: 2 ** 30, totalBytes: 500 * 2 ** 30 }), clone: async () => {} }))
      .toEqual({ status: 'skipped', reason: 'low disk space' });
  });

  it('falls back to a sibling worktree with the same lockfile', async () => {
    const root = repo();
    const parent = join(root, WORKTREES_DIR);
    const sibling = join(parent, 'sibling');
    const worktree = join(parent, 'manual');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'sibling', sibling], { cwd: root });
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'manual', worktree], { cwd: root });
    execFileSync('mv', [join(root, 'node_modules'), join(sibling, 'node_modules')]);
    const calls: string[] = [];
    const outcome = await cloneWorktreeDeps(worktree, root, parent, {
      env: {}, probe: ok,
      clone: async (src, dest) => { calls.push(src); mkdirSync(dest); },
    });
    expect(outcome).toMatchObject({ status: 'cloned', source: sibling, fromMainCheckout: false, dirs: ['.'] });
    expect(calls).toEqual([join(sibling, 'node_modules')]);
  });

  it('a failed clone leaves no partial tree and the worktree is still created', async () => {
    const root = repo();
    // Unreadable source content makes `cp` fail midway.
    chmodSync(join(root, 'node_modules/left-pad'), 0o000);
    const wt = await createWorktreeWithOutcome(root, 'run-deps-3', 'main');
    expect(existsSync(join(wt.path, '.git'))).toBe(true);
    expect(wt.deps).toBeUndefined();
    if (darwin || process.platform === 'linux') {
      const worktree = join(root, WORKTREES_DIR, 'manual');
      execFileSync('git', ['worktree', 'add', '-q', '-b', 'manual', worktree], { cwd: root });
      expect(await cloneWorktreeDeps(worktree, root, join(root, WORKTREES_DIR), { env: {}, probe: ok }))
        .toEqual({ status: 'skipped', reason: 'clone failed for node_modules' });
      expect(readdirSync(worktree).filter((n) => n.includes('node_modules'))).toEqual([]);
    }
    expect(existsSync(join(wt.path, 'node_modules'))).toBe(false);
    expect(readdirSync(wt.path).filter((n) => n.includes('cez-clone'))).toEqual([]);
  });

  it('a throwing clone seam degrades to skipped and cleans its temp dir', async () => {
    const root = repo();
    const worktree = join(root, WORKTREES_DIR, 'manual');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'manual', worktree], { cwd: root });
    let staged = '';
    const outcome = await cloneWorktreeDeps(worktree, root, join(root, WORKTREES_DIR), {
      env: {}, probe: ok,
      clone: async (_src, dest) => { staged = dest; mkdirSync(dest); throw new Error('boom'); },
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'clone failed for node_modules' });
    expect(readdirSync(worktree).filter((n) => n.includes('node_modules'))).toEqual([]);
    // Staged outside the worktree, so a crash mid-clone never leaves a tree autosave would commit.
    expect(staged.startsWith(`${worktree}/`)).toBe(false);
    expect(existsSync(staged)).toBe(false);
  });
});
