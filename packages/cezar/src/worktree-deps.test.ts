import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorktreeWithOutcome, WORKTREES_DIR } from './git-worktree.ts';
import { cloneWorktreeDeps, depsCloneNote, hasCachedDeps, populateDepsCache } from './worktree-deps.ts';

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
    const outcome = await cloneWorktreeDeps(worktree, root, join(root, WORKTREES_DIR), {
      env: {}, probe: ok,
      clone: async (_src, dest) => { mkdirSync(dest); throw new Error('boom'); },
    });
    expect(outcome).toEqual({ status: 'skipped', reason: 'clone failed for node_modules' });
    expect(readdirSync(worktree).filter((n) => n.includes('node_modules'))).toEqual([]);
  });
});

describe('lockfile-keyed dependency cache', () => {
  /** Portable stand-in for clonefile/reflink (CI filesystems may not reflink). */
  const copy = async (src: string, dest: string) => { execFileSync('cp', ['-R', src, dest]); };
  const opts = (cacheDir: string) => ({ env: {}, probe: ok, clone: copy, cacheDir });

  /** A repo whose main checkout has NO install, plus a cache dir and a worktree factory. */
  function setup() {
    const root = repo();
    rmSync(join(root, 'node_modules'), { recursive: true, force: true });
    rmSync(join(root, 'packages/app/node_modules'), { recursive: true, force: true });
    const cacheDir = mkdtempSync(join(tmpdir(), 'cez-deps-cache-'));
    dirs.push(cacheDir);
    const parent = join(root, WORKTREES_DIR);
    const worktree = (name: string) => {
      const path = join(parent, name);
      execFileSync('git', ['worktree', 'add', '-q', '-b', name, path], { cwd: root });
      return path;
    };
    return { root, cacheDir, parent, worktree };
  }

  /** What `npm install` leaves: root + workspace node_modules, marker written last. */
  function install(wt: string, content = 'v1') {
    mkdirSync(join(wt, 'node_modules/left-pad'), { recursive: true });
    writeFileSync(join(wt, 'node_modules/left-pad/index.js'), content);
    mkdirSync(join(wt, 'packages/app/node_modules/dep'), { recursive: true });
    writeFileSync(join(wt, 'packages/app/node_modules/dep/index.js'), content);
    writeFileSync(join(wt, 'node_modules/.package-lock.json'), '{}');
  }

  const entries = (cacheDir: string) => readdirSync(cacheDir).filter((n) => !n.startsWith('.'));

  it('miss → populate after the install → the next worktree hits the cache', async () => {
    const { root, cacheDir, parent, worktree } = setup();
    const a = worktree('a');
    expect(await cloneWorktreeDeps(a, root, parent, opts(cacheDir))).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/no installed checkout/) });
    expect(await populateDepsCache(a, opts(cacheDir))).toEqual({ status: 'skipped', reason: 'no completed install' });
    expect(await hasCachedDeps(a, opts(cacheDir))).toBe(false);

    install(a);
    const populated = await populateDepsCache(a, opts(cacheDir));
    expect(populated).toMatchObject({ status: 'populated', dirs: ['.', 'packages/app'], evicted: 0 });
    expect(existsSync(join(cacheDir, '.metadata_never_index'))).toBe(true);
    expect(entries(cacheDir)).toHaveLength(1);
    expect(await hasCachedDeps(a, opts(cacheDir))).toBe(true);
    expect(await populateDepsCache(a, opts(cacheDir))).toMatchObject({ status: 'present' });

    const b = worktree('b');
    const hit = await cloneWorktreeDeps(b, root, parent, opts(cacheDir));
    expect(hit).toMatchObject({ status: 'cloned', fromCache: true, fromMainCheckout: false, dirs: ['.', 'packages/app'] });
    expect(readFileSync(join(b, 'node_modules/left-pad/index.js'), 'utf8')).toBe('v1');
    expect(readFileSync(join(b, 'packages/app/node_modules/dep/index.js'), 'utf8')).toBe('v1');
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: b, encoding: 'utf8' })).toBe('');
    expect(depsCloneNote(hit as Extract<typeof hit, { status: 'cloned' }>)).toMatch(/^dependencies cloned from cezar's dependency cache/);
    // Writing in the clone leaves the cache entry alone.
    writeFileSync(join(b, 'node_modules/left-pad/index.js'), 'changed');
    const c = worktree('c');
    await cloneWorktreeDeps(c, root, parent, opts(cacheDir));
    expect(readFileSync(join(c, 'node_modules/left-pad/index.js'), 'utf8')).toBe('v1');
  });

  it.runIf(darwin)('hits with real clonefile', async () => {
    const { root, cacheDir, worktree } = setup();
    const a = worktree('a');
    install(a);
    expect(await populateDepsCache(a, { env: {}, probe: ok, cacheDir })).toMatchObject({ status: 'populated' });
    const b = worktree('b');
    expect(await cloneWorktreeDeps(b, root, join(root, WORKTREES_DIR), { env: {}, probe: ok, cacheDir }))
      .toMatchObject({ status: 'cloned', fromCache: true, method: 'clonefile' });
    expect(readFileSync(join(b, 'node_modules/left-pad/index.js'), 'utf8')).toBe('v1');
  });

  it('a lockfile change is a miss, and an install older than its lockfile is never cached', async () => {
    const { root, cacheDir, parent, worktree } = setup();
    const a = worktree('a');
    install(a);
    expect(await populateDepsCache(a, opts(cacheDir))).toMatchObject({ status: 'populated' });
    const b = worktree('b');
    writeFileSync(join(b, 'package-lock.json'), '{"lockfileVersion":3,"changed":true}');
    expect(await cloneWorktreeDeps(b, root, parent, opts(cacheDir)))
      .toEqual({ status: 'skipped', reason: 'no installed checkout with the same package-lock.json' });
    expect(existsSync(join(b, 'node_modules'))).toBe(false);
    // Edited after the install: node_modules no longer matches the lockfile.
    install(b);
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(b, 'node_modules/.package-lock.json'), past, past);
    expect(await populateDepsCache(b, opts(cacheDir))).toEqual({ status: 'skipped', reason: 'lockfile changed after the install' });
    expect(await hasCachedDeps(b, opts(cacheDir))).toBe(false);
    // Another Node major keys differently.
    expect(await hasCachedDeps(a, { ...opts(cacheDir), nodeVersion: '999.0.0' })).toBe(false);
  });

  it('keeps the three most recently used entries per project', async () => {
    const { root, cacheDir, parent, worktree } = setup();
    const a = worktree('a');
    install(a);
    const marker = join(a, 'node_modules/.package-lock.json');
    const keys: string[] = [];
    for (let i = 0; i < 3; i++) {
      writeFileSync(join(a, 'package-lock.json'), `{"lockfileVersion":3,"v":${i}}`);
      const later = new Date(Date.now() + 60_000);
      utimesSync(marker, later, later);
      const out = await populateDepsCache(a, opts(cacheDir));
      expect(out).toMatchObject({ status: 'populated', evicted: 0 });
      keys.push((out as { key: string }).key);
      // Distinct LRU clocks, oldest first.
      const at = new Date(Date.now() - (10 - i) * 60_000);
      utimesSync(join(cacheDir, keys[i]!, 'meta.json'), at, at);
    }
    // A hit on the oldest entry makes it the most recent.
    const b = worktree('b');
    writeFileSync(join(b, 'package-lock.json'), '{"lockfileVersion":3,"v":0}');
    expect(await cloneWorktreeDeps(b, root, parent, opts(cacheDir))).toMatchObject({ status: 'cloned', fromCache: true });

    writeFileSync(join(a, 'package-lock.json'), '{"lockfileVersion":3,"v":3}');
    const later = new Date(Date.now() + 120_000);
    utimesSync(marker, later, later);
    expect(await populateDepsCache(a, opts(cacheDir))).toMatchObject({ status: 'populated', evicted: 1 });
    const left = entries(cacheDir);
    expect(left).toHaveLength(3);
    expect(left).toContain(keys[0]);
    expect(left).not.toContain(keys[1]);
  });

  it('a failing populate leaves no partial entry, and a broken entry never blocks a worktree', async () => {
    const { root, cacheDir, parent, worktree } = setup();
    const a = worktree('a');
    install(a);
    expect(await populateDepsCache(a, { ...opts(cacheDir), clone: async (_s, d) => { mkdirSync(d); throw new Error('boom'); } }))
      .toEqual({ status: 'skipped', reason: 'boom' });
    expect(entries(cacheDir)).toEqual([]);
    expect(await populateDepsCache(a, { ...opts(cacheDir), budgetMs: 0 })).toEqual({ status: 'skipped', reason: 'time budget exhausted' });
    expect(entries(cacheDir)).toEqual([]);
    expect(await populateDepsCache(a, { ...opts(cacheDir), env: { CEZ_WORKTREE_DEPS: '0' } })).toEqual({ status: 'skipped', reason: 'CEZ_WORKTREE_DEPS=0' });
    expect(await hasCachedDeps(a, { ...opts(cacheDir), env: { CEZ_WORKTREE_DEPS: '0' } })).toBe(false);

    expect(await populateDepsCache(a, opts(cacheDir))).toMatchObject({ status: 'populated' });
    // The entry's clone fails (an eviction racing the hit): it degrades to the installed sibling.
    const failCache = async (s: string, d: string) => { if (s.startsWith(cacheDir)) throw new Error('gone'); await copy(s, d); };
    const b = worktree('b');
    expect(await cloneWorktreeDeps(b, root, parent, { ...opts(cacheDir), clone: failCache }))
      .toMatchObject({ status: 'cloned', source: a, fromMainCheckout: false });
    // …and with no sibling either, to a plain checkout.
    for (const wt of [a, b]) rmSync(join(wt, 'node_modules'), { recursive: true, force: true });
    const c = worktree('c');
    expect(await cloneWorktreeDeps(c, root, parent, { ...opts(cacheDir), clone: failCache })).toMatchObject({ status: 'skipped' });
    expect(readdirSync(c).filter((n) => n.includes('node_modules'))).toEqual([]);
    expect(existsSync(join(c, '.git'))).toBe(true);
  });
});
