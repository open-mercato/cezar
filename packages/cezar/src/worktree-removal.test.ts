import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorktree } from './git-worktree.ts';
import { SLIM_DIR_NAMES } from './runs/worktree-slim.ts';
import { resetWorktreeHoldersMemo, worktreeInUse } from './worktree-in-use.ts';
import { TASK_SKILL_IGNORE_MARK } from './skill-dirs.ts';
import { isRegenerablePath, REGENERABLE_OUTPUT_DIRS, worktreeHoldsUserWork, worktreeRemovalVerdict } from './worktree-removal.ts';

// Safety audit 676767d5: the one "may this tree go?" answer every automatic removal asks.
const exec = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const ID = '12345678-1234-4234-8234-123456789abc';

let repo: string;
beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), 'cez-verdict-'));
  await exec('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, '.gitignore'), 'dist/\nnode_modules/\n.env\n.DS_Store\nnotes/\n.ai/cezar/\n');
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  await exec('git', ['add', '-A'], { cwd: repo });
  await exec('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repo });
});
afterEach(() => rmSync(repo, { recursive: true, force: true, maxRetries: 5 }));

async function tree(): Promise<{ path: string; branch: string }> {
  return createWorktree(repo, ID, 'main');
}
async function commit(dir: string, file: string): Promise<void> {
  writeFileSync(join(dir, file), `${file}\n`);
  await exec('git', ['add', '-A'], { cwd: dir });
  await exec('git', [...GIT_ID, 'commit', '-q', '-m', file], { cwd: dir });
}
const verdict = (path: string, branch: string, extra: Partial<Parameters<typeof worktreeRemovalVerdict>[1]> = {}) =>
  worktreeRemovalVerdict(path, { repoRoot: repo, branch, into: ['main'], holders: async () => [], ...extra });

describe('worktreeRemovalVerdict', () => {
  it('removes a clean tree whose work is on its base', async () => {
    const wt = await tree();
    expect(await verdict(wt.path, wt.branch)).toEqual({ remove: true, reasons: [], details: [] });
  });

  it('keeps tracked changes and untracked files', async () => {
    const wt = await tree();
    writeFileSync(join(wt.path, 'base.txt'), 'edited\n');
    writeFileSync(join(wt.path, 'new.txt'), 'new\n');
    expect((await verdict(wt.path, wt.branch)).reasons).toEqual(['uncommitted', 'untracked']);
  });

  it('keeps gitignored user files (.env, notes), but not regenerable output or a copy of the main checkout', async () => {
    const wt = await tree();
    mkdirSync(join(wt.path, 'dist'));
    writeFileSync(join(wt.path, 'dist/app.js'), 'x');
    mkdirSync(join(wt.path, 'node_modules/pkg'), { recursive: true });
    writeFileSync(join(wt.path, 'node_modules/pkg/index.js'), 'x');
    writeFileSync(join(wt.path, '.DS_Store'), 'x');
    // The same `.env` the main checkout has: seeded, nothing lost.
    writeFileSync(join(repo, '.env'), 'TOKEN=1\n');
    writeFileSync(join(wt.path, '.env'), 'TOKEN=1\n');
    expect((await verdict(wt.path, wt.branch)).remove).toBe(true);

    writeFileSync(join(wt.path, '.env'), 'TOKEN=changed-here\n');
    const env = await verdict(wt.path, wt.branch);
    expect(env.reasons).toEqual(['ignored-user-files']);
    expect(env.details[0]).toContain('.env');

    writeFileSync(join(wt.path, '.env'), 'TOKEN=1\n');
    mkdirSync(join(wt.path, 'notes'));
    writeFileSync(join(wt.path, 'notes/plan.md'), 'my plan');
    const notes = await verdict(wt.path, wt.branch);
    expect(notes.reasons).toEqual(['ignored-user-files']);
    expect(notes.details[0]).toContain('notes/plan.md');
  });

  it('the repo lists its own generated paths; only ignored files there stop holding the tree', async () => {
    writeFileSync(join(repo, '.gitignore'), 'gen/go/\ndocs/dist-*/\nnotes/\n.ai/cezar/\n');
    await exec('git', [...GIT_ID, 'commit', '-qam', 'ignore'], { cwd: repo });
    const wt = await tree();
    for (const dir of ['gen/go/iam', 'docs/dist-root']) {
      mkdirSync(join(wt.path, dir), { recursive: true });
      writeFileSync(join(wt.path, dir, 'out.txt'), 'generated');
    }
    expect((await verdict(wt.path, wt.branch)).reasons).toEqual(['ignored-user-files']);

    const config = (dir: string, paths: unknown) => {
      mkdirSync(join(dir, '.ai/cezar'), { recursive: true });
      writeFileSync(join(dir, '.ai/cezar/config.json'), JSON.stringify({ worktreeRegenerablePaths: paths }));
    };
    config(repo, ['gen/go', 'docs/dist-*/']);
    expect(await verdict(wt.path, wt.branch)).toEqual({ remove: true, reasons: [], details: [] });
    // An invalid list counts as none, and never half of it.
    for (const bad of [['gen/go', 'docs/*'], ['gen/go', 'docs/dist-*', '../x'], 'gen']) {
      config(repo, bad);
      expect((await verdict(wt.path, wt.branch)).reasons).toEqual(['ignored-user-files']);
    }
    // Everything else still holds the tree: other ignored files, and untracked ones under a listed path.
    config(repo, ['gen', 'docs/dist-*']);
    writeFileSync(join(wt.path, 'gen/mine.txt'), 'mine');
    mkdirSync(join(wt.path, 'notes'));
    writeFileSync(join(wt.path, 'notes/plan.md'), 'mine');
    expect((await verdict(wt.path, wt.branch)).reasons).toEqual(['untracked', 'ignored-user-files']);
  });

  it('keeps a tree with a stash made on its branch (the stash list is repo-wide)', async () => {
    const wt = await tree();
    writeFileSync(join(wt.path, 'base.txt'), 'wip\n');
    await exec('git', [...GIT_ID, 'stash', 'push', '-q', '-m', 'wip'], { cwd: wt.path });
    const kept = await verdict(wt.path, wt.branch);
    expect(kept.reasons).toEqual(['stash']);
    // A stash made in the main checkout on `main` is not this tree's.
    await exec('git', ['stash', 'drop', '-q'], { cwd: repo });
    writeFileSync(join(repo, 'base.txt'), 'main wip\n');
    await exec('git', [...GIT_ID, 'stash', 'push', '-q', '-m', 'main wip'], { cwd: repo });
    expect((await verdict(wt.path, wt.branch)).remove).toBe(true);
  });

  it('keeps commits that are on no remote branch and not merged; removes once pushed or merged', async () => {
    const wt = await tree();
    await commit(wt.path, 'feature.txt');
    expect((await verdict(wt.path, wt.branch)).reasons).toEqual(['unpushed']);
    const remote = mkdtempSync(join(tmpdir(), 'cez-verdict-remote-'));
    try {
      await exec('git', ['init', '-q', '--bare'], { cwd: remote });
      await exec('git', ['remote', 'add', 'origin', remote], { cwd: repo });
      await exec('git', ['push', '-q', 'origin', wt.branch], { cwd: wt.path });
      expect((await verdict(wt.path, wt.branch)).remove).toBe(true);
      expect((await verdict(wt.path, wt.branch, { remotes: false })).reasons).toEqual(['unpushed']);
      await exec('git', ['merge', '-q', '--ff-only', wt.branch], { cwd: repo });
      expect((await verdict(wt.path, wt.branch, { remotes: false })).remove).toBe(true);
    } finally {
      rmSync(remote, { recursive: true, force: true });
    }
  });

  it('branchKept: commits on the kept branch are preserved, a HEAD that left it is not', async () => {
    const wt = await tree();
    await commit(wt.path, 'feature.txt');
    expect((await verdict(wt.path, wt.branch)).reasons).toEqual(['unpushed']);
    expect((await verdict(wt.path, wt.branch, { branchKept: true })).remove).toBe(true);
    await exec('git', ['checkout', '-q', '--detach'], { cwd: wt.path });
    await commit(wt.path, 'detached.txt');
    expect((await verdict(wt.path, wt.branch, { branchKept: true })).reasons).toEqual(['unpushed']);
  });

  it('waits out the grace period; an unknown activity stamp counts as recent', async () => {
    const wt = await tree();
    const now = Date.now();
    const hour = 3_600_000;
    expect((await verdict(wt.path, wt.branch, { graceMs: 24 * hour, lastActivityMs: now - hour, nowMs: now })).reasons).toEqual(['grace']);
    expect((await verdict(wt.path, wt.branch, { graceMs: 24 * hour, lastActivityMs: Number.NaN, nowMs: now })).reasons).toEqual(['grace']);
    expect((await verdict(wt.path, wt.branch, { graceMs: 24 * hour, lastActivityMs: now - 25 * hour, nowMs: now })).remove).toBe(true);
    expect((await verdict(wt.path, wt.branch, { graceMs: 0, lastActivityMs: now, nowMs: now })).remove).toBe(true);
  });

  it('keeps a tree a process uses', async () => {
    const wt = await tree();
    const kept = await verdict(wt.path, wt.branch, { holders: async () => [{ path: join(wt.path, 'src'), reason: 'an editor' }] });
    expect(kept).toEqual({ remove: false, reasons: ['in-use'], details: ['an editor'] });
  });

  it('keeps a tree git cannot read', async () => {
    const wt = await tree();
    writeFileSync(join(wt.path, '.git'), 'gitdir: /nowhere\n');
    expect((await verdict(wt.path, wt.branch)).reasons).toContain('unreadable');
  });

  it('a half-removed tree with only listed generated files is removable', async () => {
    const half = join(repo, '.ai/cezar/worktrees/half');
    mkdirSync(join(half, 'gen/go'), { recursive: true });
    writeFileSync(join(half, 'gen/go/out.go'), 'generated');
    expect((await verdict(half, 'half')).remove).toBe(false);
    writeFileSync(join(repo, '.ai/cezar/config.json'), JSON.stringify({ worktreeRegenerablePaths: ['gen/go'] }));
    expect(await verdict(half, 'half')).toMatchObject({ remove: true });
    writeFileSync(join(half, 'gen/mine.go'), 'mine');
    expect((await verdict(half, 'half')).remove).toBe(false);
  });

  it('allows cezar-provisioned skill dirs, husky/yarn/tool caches and verbatim root README copies', async () => {
    const wt = await tree();
    writeFileSync(join(wt.path, '.gitignore'), 'dist/\nnode_modules/\n.env\n.DS_Store\nnotes/\n.ai/cezar/\n.husky/_/\n.yarn/install-state.gz\n.jestcache/\n.fallow/\npackages/app/README.md\n');
    writeFileSync(join(wt.path, 'README.md'), '# Repo\n');
    await exec('git', ['add', '-A'], { cwd: wt.path });
    await exec('git', [...GIT_ID, 'commit', '-q', '-m', 'ignore-rules'], { cwd: wt.path });
    await exec('git', ['merge', '-q', '--ff-only', wt.branch], { cwd: repo });

    // Cezar-provisioned skills `.gitignore` and its listed skill directory
    mkdirSync(join(wt.path, '.agents/skills/demo-skill'), { recursive: true });
    writeFileSync(join(wt.path, '.agents/skills/.gitignore'), `${TASK_SKILL_IGNORE_MARK}\n/.gitignore\n/demo-skill\n`);
    writeFileSync(join(wt.path, '.agents/skills/demo-skill/SKILL.md'), '# Demo\n');
    // Package-manager & tool caches
    mkdirSync(join(wt.path, '.husky/_'), { recursive: true });
    writeFileSync(join(wt.path, '.husky/_/pre-commit'), '#!/bin/sh\n');
    mkdirSync(join(wt.path, '.yarn'), { recursive: true });
    writeFileSync(join(wt.path, '.yarn/install-state.gz'), 'gz');
    mkdirSync(join(wt.path, '.jestcache'), { recursive: true });
    writeFileSync(join(wt.path, '.jestcache/haste'), 'x');
    mkdirSync(join(wt.path, '.fallow'), { recursive: true });
    writeFileSync(join(wt.path, '.fallow/cache.bin'), 'x');
    // Verbatim subpackage README copy
    mkdirSync(join(wt.path, 'packages/app'), { recursive: true });
    writeFileSync(join(wt.path, 'packages/app/README.md'), '# Repo\n');

    expect((await verdict(wt.path, wt.branch)).remove).toBe(true);

    // Editing the subpackage README away from root README marks it as user work
    writeFileSync(join(wt.path, 'packages/app/README.md'), '# Custom package notes\n');
    const edited = await verdict(wt.path, wt.branch);
    expect(edited.reasons).toEqual(['ignored-user-files']);
    expect(edited.details[0]).toContain('packages/app/README.md');
    writeFileSync(join(wt.path, 'packages/app/README.md'), '# Repo\n');

    // An unlisted ignored file inside `.agents/skills/` is still treated as user work
    writeFileSync(join(wt.path, '.gitignore'), 'dist/\nnode_modules/\n.env\n.DS_Store\nnotes/\n.ai/cezar/\n.husky/_/\n.yarn/install-state.gz\n.jestcache/\n.fallow/\npackages/app/README.md\n.agents/skills/personal.md\n');
    await exec('git', ['add', '.gitignore'], { cwd: wt.path });
    await exec('git', [...GIT_ID, 'commit', '-q', '-m', 'ignore-personal'], { cwd: wt.path });
    await exec('git', ['merge', '-q', '--ff-only', wt.branch], { cwd: repo });
    writeFileSync(join(wt.path, '.agents/skills/personal.md'), 'my notes\n');
    const unlisted = await verdict(wt.path, wt.branch);
    expect(unlisted.reasons).toEqual(['ignored-user-files']);
    expect(unlisted.details[0]).toContain('.agents/skills/personal.md');
    rmSync(join(wt.path, '.agents/skills/personal.md'));

    // A `.agents/skills/.gitignore` WITHOUT `TASK_SKILL_IGNORE_MARK` is treated as user work
    writeFileSync(join(wt.path, '.agents/skills/.gitignore'), '/.gitignore\n/demo-skill\n');
    const unmarked = await verdict(wt.path, wt.branch);
    expect(unmarked.reasons).toEqual(['ignored-user-files']);
    expect(unmarked.details[0]).toContain('.agents/skills/.gitignore');
  });

  it('a content-only check ignores commits (archive deletion keeps the branch) but not user files', async () => {
    const wt = await tree();
    await commit(wt.path, 'feature.txt');
    expect(await worktreeHoldsUserWork(wt.path, repo, wt.branch)).toBe(false);
    writeFileSync(join(wt.path, '.env'), 'mine\n');
    expect(await worktreeHoldsUserWork(wt.path, repo, wt.branch)).toBe(true);
  });
});

describe('the regenerable allowlist', () => {
  it('is the slimmer\'s list too', () => {
    expect(SLIM_DIR_NAMES).toBe(REGENERABLE_OUTPUT_DIRS);
    for (const name of ['dist', 'build', 'out', '.next', 'coverage', 'test-results', 'playwright-report', '.turbo', '.vite', '.cache']) {
      expect(REGENERABLE_OUTPUT_DIRS.has(name)).toBe(true);
    }
  });
  it('matches build output and dependencies, never user files', () => {
    expect(isRegenerablePath('packages/web/node_modules/x/y.js')).toBe(true);
    expect(isRegenerablePath('apps/site/.next')).toBe(true);
    expect(isRegenerablePath('ios/.build')).toBe(true);
    expect(isRegenerablePath('DerivedData/Build/Products')).toBe(true);
    expect(isRegenerablePath('tsconfig.tsbuildinfo')).toBe(true);
    expect(isRegenerablePath('.env')).toBe(false);
    expect(isRegenerablePath('.env.local')).toBe(false);
    expect(isRegenerablePath('notes/todo.md')).toBe(false);
  });
});

describe('worktree-in-use', () => {
  it('a terminal or editor whose working directory is inside the tree holds it', async () => {
    if (process.platform !== 'darwin' && process.platform !== 'linux') return;
    const wt = await tree();
    mkdirSync(join(wt.path, 'src'));
    const child = spawn('sleep', ['30'], { cwd: join(wt.path, 'src'), stdio: 'ignore' });
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      resetWorktreeHoldersMemo();
      expect(await worktreeInUse(wt.path)).toMatch(/sleep.*working directory/);
    } finally {
      child.kill('SIGKILL');
    }
    await new Promise((resolve) => child.once('exit', resolve));
    resetWorktreeHoldersMemo();
    expect(await worktreeInUse(wt.path)).toBeNull();
  });
});
