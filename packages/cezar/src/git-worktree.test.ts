import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  branchFor,
  checkedOutWorktreeBranches,
  chooseForkBase,
  createWorktree,
  parseShortstat,
  pruneOrphans,
  remoteDefaultBranch,
  resolveBaseRef,
  staleBaseNote,
  uniqueBranchName,
  worktreeChangedFiles,
  worktreeChangedPaths,
  worktreeDiff,
  worktreeDiffStat,
  worktreeShortstat,
  folderSizeBytes,
} from './git-worktree.ts';
import { pinWorktreeGitDir } from './git-pin.ts';

const run = promisify(execFile);

/** Commit as a fixed identity so the fixture repo works on bare CI machines. */
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

const worktreeRoots: string[] = [];

function scratchIndexFiles(): string[] {
  return readdirSync(tmpdir())
    .filter((name) => name.startsWith(`cez-wt-scratch-${process.pid}-`))
    .sort();
}

async function fixtureRepo(prefix: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), prefix));
  worktreeRoots.push(root);
  await run('git', ['init', '-q', '-b', 'main'], { cwd: root });
  writeFileSync(join(root, 'base.txt'), 'base\n');
  await run('git', ['add', '-A'], { cwd: root });
  await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: root });
  return root;
}

afterEach(() => {
  // `maxRetries` is the point: git detaches background maintenance after a clone or a
  // commit, so a fixture's `.git` can still gain files while the removal walks it, and the
  // rmdir fails with ENOTEMPTY. It is load-dependent — this teardown reddened CI while
  // passing locally every time. Retrying lets the stray writer finish instead.
  for (const root of worktreeRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe('parseShortstat', () => {
  const cases: Array<{ name: string; input: string; expected: { adds: number; dels: number; files: number } }> = [
    {
      name: 'full form',
      input: ' 3 files changed, 10 insertions(+), 2 deletions(-)',
      expected: { adds: 10, dels: 2, files: 3 },
    },
    {
      name: 'singulars',
      input: ' 1 file changed, 1 insertion(+), 1 deletion(-)',
      expected: { adds: 1, dels: 1, files: 1 },
    },
    {
      name: 'insertions only',
      input: ' 2 files changed, 7 insertions(+)',
      expected: { adds: 7, dels: 0, files: 2 },
    },
    {
      name: 'deletions only',
      input: ' 1 file changed, 5 deletions(-)',
      expected: { adds: 0, dels: 5, files: 1 },
    },
    {
      name: 'empty diff prints nothing at all',
      input: '',
      expected: { adds: 0, dels: 0, files: 0 },
    },
    {
      name: 'trailing newline (raw git stdout)',
      input: ' 4 files changed, 12 insertions(+), 3 deletions(-)\n',
      expected: { adds: 12, dels: 3, files: 4 },
    },
    {
      // Mode-only / rename-only changes: files changed without either counter.
      name: 'files changed with no line counters',
      input: ' 1 file changed, 0 insertions(+), 0 deletions(-)',
      expected: { adds: 0, dels: 0, files: 1 },
    },
  ];

  // Note on locales: `--shortstat` is porcelain whose wording git never
  // localizes, so matching the English words is stable by contract.
  it.each(cases)('$name', ({ input, expected }) => {
    expect(parseShortstat(input)).toEqual(expected);
  });
});

describe('folderSizeBytes (#483)', () => {
  it('returns a positive byte count for a real directory and reports each direct child', async () => {
    const repo = await fixtureRepo('cez-du-');
    const children = new Map<string, number>();
    const size = await folderSizeBytes(repo, (child, bytes) => children.set(child, bytes));
    expect(size).not.toBeNull();
    expect(size!).toBeGreaterThan(0);
    expect(children.get(join(repo, '.git'))).toBeGreaterThan(0);
  });

  it('degrades to null for a path that does not exist (du errors)', async () => {
    expect(await folderSizeBytes(join(tmpdir(), 'cez-du-nope-does-not-exist-12345'))).toBeNull();
  });
});

describe('createWorktree recovery (real git)', () => {
  it('creates from a remote base while the shared config is locked (#1301)', async () => {
    const repo = await fixtureRepo('cez-worktree-config-lock-');
    const runId = '44444444-4444-4444-8444-444444444444';
    const head = (await run('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
    await run('git', ['remote', 'add', 'origin', repo], { cwd: repo });
    await run('git', ['update-ref', 'refs/remotes/origin/main', head], { cwd: repo });
    const configLock = join(repo, '.git', 'config.lock');
    writeFileSync(configLock, 'held by another concurrent task\n');

    try {
      const created = await createWorktree(repo, runId, 'origin/main');
      expect(created.branch).toBe(branchFor(runId));
      expect((await run('git', ['rev-parse', 'HEAD'], { cwd: created.path })).stdout.trim()).toBe(head);

      // The task branch must not depend on repository-wide upstream metadata.
      await expect(run('git', ['config', '--get', `branch.${created.branch}.remote`], { cwd: repo })).rejects.toMatchObject({
        code: 1,
      });
    } finally {
      rmSync(configLock, { force: true });
    }
  });

  it('forks on a named branch and reattaches it only when told the name (spec 2026-10-11-branch-naming-instructions)', async () => {
    const repo = await fixtureRepo('cez-worktree-named-');
    const runId = '55555555-5555-4555-8555-555555555555';
    const created = await createWorktree(repo, runId, 'main', { branch: 'feature/fix-login' });
    expect(created.branch).toBe('feature/fix-login');
    const head = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: created.path });
    expect(head.stdout.trim()).toBe('feature/fix-login');

    rmSync(created.path, { recursive: true, force: true });
    await run('git', ['worktree', 'prune'], { cwd: repo });
    // Recovery callers pass the record's branch; without it the fork would mint cez/<id8>.
    const recovered = await createWorktree(repo, runId, 'main', { branch: 'feature/fix-login' });
    expect(recovered.path).toBe(created.path);
    expect(recovered.branch).toBe('feature/fix-login');
  });

  it('refuses an option-like branch name', async () => {
    const repo = await fixtureRepo('cez-worktree-dash-');
    await expect(createWorktree(repo, '66666666-6666-4666-8666-666666666666', 'main', { branch: '--upload-pack=x' })).rejects.toThrow(
      /option-like branch/,
    );
  });

  it('is idempotent when the task worktree is already registered', async () => {
    const repo = await fixtureRepo('cez-worktree-idempotent-');
    const runId = '11111111-1111-4111-8111-111111111111';

    const first = await createWorktree(repo, runId, 'main');
    const second = await createWorktree(repo, runId, 'main');

    expect(second).toEqual(first);
    expect(first.baseBranch).toBe('main');
    const listed = await run('git', ['worktree', 'list', '--porcelain'], { cwd: repo });
    expect(listed.stdout.match(new RegExp(`branch refs/heads/${branchFor(runId)}`, 'g'))).toHaveLength(1);
  });

  it('reattaches a surviving task branch after its worktree directory is deleted', async () => {
    const repo = await fixtureRepo('cez-worktree-reattach-');
    const runId = '22222222-2222-4222-8222-222222222222';
    const first = await createWorktree(repo, runId, 'main');
    writeFileSync(join(first.path, 'progress.txt'), 'preserved\n');
    await run('git', ['add', '-A'], { cwd: first.path });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'task progress'], { cwd: first.path });

    rmSync(first.path, { recursive: true, force: true });
    await run('git', ['worktree', 'prune'], { cwd: repo });

    const recovered = await createWorktree(repo, runId, 'main');
    const log = await run('git', ['log', '-1', '--format=%s'], { cwd: recovered.path });
    expect(recovered.path).toBe(first.path);
    expect(log.stdout.trim()).toBe('task progress');
    expect(() => writeFileSync(join(recovered.path, 'still-usable.txt'), 'yes\n')).not.toThrow();
  });

  it('preserves an unregistered non-empty managed path instead of deleting it', async () => {
    const repo = await fixtureRepo('cez-worktree-preserve-');
    const runId = '33333333-3333-4333-8333-333333333333';
    const path = join(repo, '.ai/cezar/worktrees', runId);
    const marker = join(path, 'uncommitted.txt');
    mkdirSync(path, { recursive: true });
    writeFileSync(marker, 'do not delete\n');

    await expect(createWorktree(repo, runId, 'main')).rejects.toThrow(
      'managed worktree path already exists and could not be repaired',
    );
    expect(readFileSync(marker, 'utf8')).toBe('do not delete\n');
  });
});

describe('createWorktree on a run whose agent switched branches (real git)', () => {
  /** A task worktree whose agent then checked out a PR branch, as `gh pr checkout` does. */
  async function switchedTask(prefix: string, runId: string) {
    const repo = await fixtureRepo(prefix);
    await run('git', ['branch', 'pr-7'], { cwd: repo });
    const first = await createWorktree(repo, runId, 'main');
    await run('git', ['checkout', '-q', 'pr-7'], { cwd: first.path });
    return { repo, first };
  }
  const head = async (dir: string) => (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })).stdout.trim();

  it('matching ref: reuses the worktree unchanged', async () => {
    const repo = await fixtureRepo('cez-worktree-match-');
    const runId = '77777777-7777-4777-8777-777777777777';
    const first = await createWorktree(repo, runId, 'main');
    expect(await createWorktree(repo, runId, 'main')).toEqual(first);
    expect(await head(first.path)).toBe(branchFor(runId));
  });

  it('clean, on another branch: a restart reuses it in place and keeps the recorded branch', async () => {
    const runId = '88888888-8888-4888-8888-888888888888';
    const { repo, first } = await switchedTask('cez-worktree-switched-clean-', runId);

    const resumed = await createWorktree(repo, runId, 'main');

    expect(resumed).toEqual(first);
    expect(resumed.branch).toBe(branchFor(runId));
    expect(await head(resumed.path)).toBe('pr-7');
    expect((await checkedOutWorktreeBranches(repo, [resumed.path])).get(resumed.path)).toBe('pr-7');
  });

  it('dirty, on another branch: never discards the uncommitted work', async () => {
    const runId = '99999999-9999-4999-8999-999999999999';
    const { repo, first } = await switchedTask('cez-worktree-switched-dirty-', runId);
    writeFileSync(join(first.path, 'base.txt'), 'edited by the agent\n');
    writeFileSync(join(first.path, 'untracked.txt'), 'new file\n');

    const resumed = await createWorktree(repo, runId, 'main');

    expect(resumed.path).toBe(first.path);
    expect(await head(resumed.path)).toBe('pr-7');
    expect(readFileSync(join(resumed.path, 'base.txt'), 'utf8')).toBe('edited by the agent\n');
    expect(readFileSync(join(resumed.path, 'untracked.txt'), 'utf8')).toBe('new file\n');
  });

  it('detached HEAD: reuses it too', async () => {
    const repo = await fixtureRepo('cez-worktree-switched-detached-');
    const runId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const first = await createWorktree(repo, runId, 'main');
    await run('git', ['checkout', '-q', '--detach'], { cwd: first.path });

    expect(await createWorktree(repo, runId, 'main')).toEqual(first);
    expect(await head(first.path)).toBe('HEAD');
  });

  it('live owner: a second task on the same PR gets its own path and branch and leaves the first alone', async () => {
    const runId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const otherId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const { repo, first } = await switchedTask('cez-worktree-switched-live-', runId);
    writeFileSync(join(first.path, 'base.txt'), 'in progress\n');

    const second = await createWorktree(repo, otherId, 'main');

    expect(second.path).not.toBe(first.path);
    expect(second.branch).toBe(branchFor(otherId));
    expect(await head(second.path)).toBe(branchFor(otherId));
    expect(await head(first.path)).toBe('pr-7');
    expect(readFileSync(join(first.path, 'base.txt'), 'utf8')).toBe('in progress\n');
  });
});

describe('uniqueBranchName (spec 2026-10-11-branch-naming-instructions, real git)', () => {
  const runId = '77777777-7777-4777-8777-777777777777';

  it('answers the name as given when nothing holds it', async () => {
    const repo = await fixtureRepo('cez-unique-free-');
    expect(await uniqueBranchName(repo, 'feature/fix-login', runId)).toBe('feature/fix-login');
  });

  it('suffixes the id8 when a local or origin branch already holds the name', async () => {
    const repo = await fixtureRepo('cez-unique-taken-');
    await run('git', ['branch', 'feature/fix-login'], { cwd: repo });
    expect(await uniqueBranchName(repo, 'feature/fix-login', runId)).toBe('feature/fix-login-77777777');
    const head = (await run('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
    await run('git', ['update-ref', 'refs/remotes/origin/feature/remote-only', head], { cwd: repo });
    expect(await uniqueBranchName(repo, 'feature/remote-only', runId)).toBe('feature/remote-only-77777777');
  });

  it('treats a branch that blocks the name as a path prefix as taken, in both directions', async () => {
    const repo = await fixtureRepo('cez-unique-df-');
    await run('git', ['branch', 'feature'], { cwd: repo });
    await run('git', ['branch', 'fix/login/redirect'], { cwd: repo });
    // `feature` blocks `feature/x` and its suffixed twin alike, so nothing usable is left.
    expect(await uniqueBranchName(repo, 'feature/x', runId)).toBeNull();
    // `fix/login/redirect` blocks `fix/login`, but not the suffixed `fix/login-<id8>`.
    expect(await uniqueBranchName(repo, 'fix/login', runId)).toBe('fix/login-77777777');
  });

  it('answers null for a name git refuses or an option-like one', async () => {
    const repo = await fixtureRepo('cez-unique-bad-');
    expect(await uniqueBranchName(repo, 'feature/bad..name', runId)).toBeNull();
    expect(await uniqueBranchName(repo, '-x', runId)).toBeNull();
  });
});

describe('pruneOrphans (spec 2026-10-11-branch-naming-instructions, real git)', () => {
  it('deletes the branch an orphan worktree actually has checked out, not a recomputed cez/<id8>', async () => {
    const repo = await fixtureRepo('cez-prune-named-');
    const runId = '88888888-8888-4888-8888-888888888888';
    await createWorktree(repo, runId, 'main', { branch: 'feature/orphaned' });
    const removed = await pruneOrphans(repo, new Set(), undefined, { graceMs: 0 });
    expect(removed).toEqual([runId]);
    await expect(run('git', ['show-ref', '--verify', '--quiet', 'refs/heads/feature/orphaned'], { cwd: repo })).rejects.toMatchObject({
      code: 1,
    });
  });

  it('never reports a dot-prefixed entry as a removed task, and quietly drops a crashed deps stage', async () => {
    const repo = await fixtureRepo('cez-prune-dot-');
    const dir = join(repo, '.ai/cezar/worktrees');
    // A dead owner (pid 2^22 + 1 is above every default pid_max) and a live one (this process).
    const stale = join(dir, `.cez-deps-${'9'.repeat(8)}-4194305-0badc0de`);
    const live = join(dir, `.cez-deps-${'9'.repeat(8)}-${process.pid}-0badc0de`);
    mkdirSync(join(stale, 'pkg'), { recursive: true });
    mkdirSync(join(live, 'pkg'), { recursive: true });
    mkdirSync(join(dir, '.other'), { recursive: true });
    expect(await pruneOrphans(repo, new Set())).toEqual([]);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(join(dir, '.other'))).toBe(true);
  });
});

describe('worktreeShortstat (real git)', () => {
  let repo: string;

  beforeAll(async () => {
    repo = mkdtempSync(join(tmpdir(), 'cez-shortstat-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n');
    await run('git', ['add', '-A'], { cwd: repo });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repo });
    await run('git', ['checkout', '-q', '-b', 'work'], { cwd: repo });
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('counts modified + untracked (intent-to-add) files against the base', async () => {
    writeFileSync(join(repo, 'a.txt'), 'one\nTWO\nthree\n'); // 1 add, 1 del
    writeFileSync(join(repo, 'new.txt'), 'x\ny\n'); // 2 adds, untracked
    const stat = await worktreeShortstat(repo, 'main');
    expect(stat).toEqual({ adds: 3, dels: 1, files: 2 });
  });

  it('answers all zeros for a clean tree, not null', async () => {
    await run('git', ['checkout', '-q', '--', '.'], { cwd: repo });
    rmSync(join(repo, 'new.txt'), { force: true });
    // Drop the intent-to-add entry the previous test staged.
    await run('git', ['reset', '-q'], { cwd: repo });
    const stat = await worktreeShortstat(repo, 'main');
    expect(stat).toEqual({ adds: 0, dels: 0, files: 0 });
  });

  it('answers null when the path is not a git worktree', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'cez-notgit-'));
    try {
      expect(await worktreeShortstat(plain, 'main')).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('removes every scratch index after diff reads finish', async () => {
    const r = await fixtureRepo('cez-scratch-cleanup-');
    await run('git', ['checkout', '-q', '-b', 'work'], { cwd: r });
    writeFileSync(join(r, 'untracked.txt'), 'visible only through intent-to-add\n');
    const before = scratchIndexFiles();

    expect(await worktreeDiff(r, 'main')).toContain('untracked.txt');
    expect(await worktreeDiffStat(r, 'main')).toContain('untracked.txt');
    expect(await worktreeShortstat(r, 'main')).toEqual({ adds: 1, dels: 0, files: 1 });

    expect(scratchIndexFiles()).toEqual(before);
  });

  it('counts only the task\'s own changes after the base is merged back in', async () => {
    // Regression: anchoring to a moving base *name* (via merge-base) must stay
    // correct when the task syncs with its base — the routine merge that a
    // pinned fork commit would have inflated by swallowing every upstream commit.
    const r = mkdtempSync(join(tmpdir(), 'cez-mergeback-'));
    worktreeRoots.push(r);
    await run('git', ['init', '-q', '-b', 'main'], { cwd: r });
    writeFileSync(join(r, 'f.txt'), 'base\n');
    await run('git', ['add', '-A'], { cwd: r });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'c0'], { cwd: r });
    await run('git', ['checkout', '-q', '-b', 'task'], { cwd: r });
    writeFileSync(join(r, 'task.txt'), 'task-change\n'); // the one real change
    await run('git', ['add', '-A'], { cwd: r });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'task work'], { cwd: r });
    // Base moves far ahead, then the task merges it back in (conflict-free).
    await run('git', ['checkout', '-q', 'main'], { cwd: r });
    for (let i = 0; i < 5; i += 1) {
      writeFileSync(join(r, 'big.txt'), `${'upstream\n'.repeat(i + 1)}`);
      await run('git', ['add', '-A'], { cwd: r });
      await run('git', [...GIT_ID, 'commit', '-q', '-m', `upstream ${i}`], { cwd: r });
    }
    await run('git', ['checkout', '-q', 'task'], { cwd: r });
    await run('git', [...GIT_ID, 'merge', '-q', '--no-edit', 'main'], { cwd: r });

    // Only task.txt (1 add) — NOT the merged-in upstream lines.
    expect(await worktreeShortstat(r, 'main')).toEqual({ adds: 1, dels: 0, files: 1 });
  });

  /**
   * #751: a review/QA task checks the branch under review out into its own
   * worktree, which repoints HEAD off the task's branch. Anchoring at the
   * merge-base then attributes that whole branch's diff to a task that
   * committed nothing — the measured symptom was `+22505 −2628 / 774 files`
   * on a task whose own branch sat exactly on `main`.
   */
  describe('repointed HEAD (#751)', () => {
    /** `main` + a task branch at main's tip + an `other` branch far ahead. */
    async function repoWithForeignBranch(): Promise<string> {
      const r = mkdtempSync(join(tmpdir(), 'cez-repointed-'));
      worktreeRoots.push(r);
      await run('git', ['init', '-q', '-b', 'main'], { cwd: r });
      writeFileSync(join(r, 'f.txt'), 'base\n');
      await run('git', ['add', '-A'], { cwd: r });
      await run('git', [...GIT_ID, 'commit', '-q', '-m', 'c0'], { cwd: r });
      // The task's own branch: created off main and never committed to.
      await run('git', ['branch', 'cez/x'], { cwd: r });
      // Somebody else's branch, with real commits on it.
      await run('git', ['checkout', '-q', '-b', 'other'], { cwd: r });
      writeFileSync(join(r, 'theirs.txt'), 'a\nb\nc\nd\ne\n'); // 5 adds that are NOT this task's
      await run('git', ['add', '-A'], { cwd: r });
      await run('git', [...GIT_ID, 'commit', '-q', '-m', 'their work'], { cwd: r });
      return r;
    }

    it('counts only uncommitted work when HEAD sits on someone else\'s branch', async () => {
      const r = await repoWithForeignBranch();
      writeFileSync(join(r, 'mine.txt'), 'z\n'); // the 1 line this task actually produced

      expect(await worktreeShortstat(r, 'main', { taskBranch: 'cez/x' })).toEqual({
        adds: 1,
        dels: 0,
        files: 1,
        repointed: true,
      });
    });

    it('never refreshes the real index while choosing a repointed-worktree anchor', async () => {
      const r = await repoWithForeignBranch();
      pinWorktreeGitDir(r, join(r, '.git')); // a harness worktree reads through a scratch index
      const tracked = join(r, 'f.txt');
      const index = join(r, '.git', 'index');
      // Make the cached stat data stale without changing the tracked contents. A plain
      // `git diff --shortstat` refreshes this entry and rewrites the real index; the diff-base
      // probes must inherit the same scratch-index environment as the final reported stat.
      const future = new Date(Date.now() + 10_000);
      utimesSync(tracked, future, future);
      writeFileSync(join(r, 'mine.txt'), 'z\n');
      const before = readFileSync(index);

      expect(await worktreeShortstat(r, 'main', { taskBranch: 'cez/x' })).toEqual({
        adds: 1,
        dels: 0,
        files: 1,
        repointed: true,
      });

      expect(readFileSync(index)).toEqual(before);
      expect((await run('git', ['status', '--porcelain'], { cwd: r })).stdout).toBe('?? mine.txt\n');
    });

    it.runIf(process.platform !== 'win32')(
      'runs every repointed diff-base probe under the scratch-index environment',
      async () => {
        const r = await repoWithForeignBranch();
        pinWorktreeGitDir(r, join(r, '.git'));
        const trace = join(r, 'git-env.log');
        const bin = join(r, 'bin');
        const helper = join(bin, 'git');
        const realGit = (await run('which', ['git'])).stdout.trim();
        mkdirSync(bin);
        writeFileSync(
          helper,
          `#!/bin/sh\nprintf '%s\\t%s\\n' "\${GIT_INDEX_FILE-unset}" "$*" >> '${trace}'\nexec '${realGit}' "$@"\n`,
        );
        chmodSync(helper, 0o755);
        writeFileSync(join(r, 'f.txt'), 'changed by this run\n');

        const previousPath = process.env.PATH;
        process.env.PATH = `${bin}:${previousPath ?? ''}`;
        try {
          expect(
            await worktreeShortstat(r, 'main', {
              taskBranch: 'cez/x',
              runStartedAt: '2099-01-01T00:00:00Z',
            }),
          ).not.toBeNull();
        } finally {
          process.env.PATH = previousPath;
        }

        const seen = readFileSync(trace, 'utf8')
          .trim()
          .split('\n')
          .filter((line) => line.includes('\tdiff --shortstat '));
        expect(seen.length).toBeGreaterThan(0);
        // Each scratch index sits in its own private directory.
        expect(
          seen.every((line) => line.startsWith(`${tmpdir()}/cez-scratch-`) && line.split('\t')[0]!.endsWith('/index')),
        ).toBe(true);
      },
    );

    it('reports the foreign branch\'s whole diff without the guard — the bug being fixed', async () => {
      const r = await repoWithForeignBranch();
      writeFileSync(join(r, 'mine.txt'), 'z\n');

      // No `taskBranch` → nothing to compare HEAD against → the pre-#751 answer,
      // which swallows `other`'s 5 committed lines. Pinned so a future refactor
      // cannot quietly re-narrow the no-taskBranch path (the main working tree
      // has no task branch and must keep the whole-branch anchor).
      expect(await worktreeShortstat(r, 'main')).toEqual({ adds: 6, dels: 0, files: 2 });
    });

    it('leaves the normal on-task-branch case exactly as it was — no `repointed` key', async () => {
      const r = await repoWithForeignBranch();
      await run('git', ['checkout', '-q', 'cez/x'], { cwd: r });
      writeFileSync(join(r, 'mine.txt'), 'z\n');

      const stat = await worktreeShortstat(r, 'main', { taskBranch: 'cez/x' });
      expect(stat).toEqual({ adds: 1, dels: 0, files: 1 });
      expect(stat).not.toHaveProperty('repointed');
    });

    it('narrows a detached HEAD too — it is not the task branch either', async () => {
      const r = await repoWithForeignBranch();
      await run('git', ['checkout', '-q', '--detach'], { cwd: r });
      writeFileSync(join(r, 'mine.txt'), 'z\n');

      expect(await worktreeShortstat(r, 'main', { taskBranch: 'cez/x' })).toEqual({
        adds: 1,
        dels: 0,
        files: 1,
        repointed: true,
      });
    });

    it('answers an honest all-zeros (still flagged) when a repointed task changed nothing', async () => {
      const r = await repoWithForeignBranch();

      expect(await worktreeShortstat(r, 'main', { taskBranch: 'cez/x' })).toEqual({
        adds: 0,
        dels: 0,
        files: 0,
        repointed: true,
      });
    });

    /**
     * The other half of #751: `HEAD` alone is right for a review that committed
     * nothing and wrong for the far more common run whose agent opened a named
     * branch and committed real work on it — those reported `+0 −0`. With the
     * run's start time the anchor becomes the branch as the run FOUND it, which
     * answers both cases. Reflog entries take their timestamps from the
     * committer ident, so the fixtures below date the pre-run history explicitly
     * instead of sleeping.
     */
    describe('with the run start to read the branch at', () => {
      const LONG_AGO = '2026-01-01T00:00:00Z';
      const RUN_STARTED_AT = '2026-06-01T00:00:00Z';
      /** Reflog entries take their timestamp from the committer ident, so dating a
       *  command's environment is how a fixture puts history *before* the run. */
      const dated = (iso: string, cwd: string) => ({
        cwd,
        env: { ...process.env, GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso },
      });

      /** `main`, an untouched `cez/x`, and a foreign branch whose commits predate the run. */
      async function repoWithOlderForeignBranch(): Promise<string> {
        const r = mkdtempSync(join(tmpdir(), 'cez-baseline-'));
        worktreeRoots.push(r);
        const old = dated(LONG_AGO, r);
        await run('git', ['init', '-q', '-b', 'main'], { cwd: r });
        writeFileSync(join(r, 'f.txt'), 'base\n');
        await run('git', ['add', '-A'], { cwd: r });
        await run('git', [...GIT_ID, 'commit', '-q', '-m', 'c0'], old);
        await run('git', ['branch', 'cez/x'], old);
        await run('git', ['checkout', '-q', '-b', 'other'], old);
        writeFileSync(join(r, 'theirs.txt'), 'a\nb\nc\nd\ne\n'); // 5 lines that predate the run
        await run('git', ['add', '-A'], { cwd: r });
        await run('git', [...GIT_ID, 'commit', '-q', '-m', 'their work'], old);
        return r;
      }

      it('counts what the run committed on a foreign branch, never what was already there', async () => {
        const r = await repoWithOlderForeignBranch();
        writeFileSync(join(r, 'mine.txt'), 'z\n');
        await run('git', ['add', '-A'], { cwd: r });
        await run('git', [...GIT_ID, 'commit', '-q', '-m', 'the run\'s own fix'], { cwd: r });
        writeFileSync(join(r, 'wip.txt'), 'w\n'); // uncommitted, also this run's

        expect(
          await worktreeShortstat(r, 'main', { taskBranch: 'cez/x', runStartedAt: RUN_STARTED_AT }),
        ).toEqual({ adds: 2, dels: 0, files: 2, repointed: true });
      });

      it('still reports zero for a review run that only read the branch', async () => {
        const r = await repoWithOlderForeignBranch();

        expect(
          await worktreeShortstat(r, 'main', { taskBranch: 'cez/x', runStartedAt: RUN_STARTED_AT }),
        ).toEqual({ adds: 0, dels: 0, files: 0, repointed: true });
      });

      it('counts the committed work on a branch the agent opened during the run', async () => {
        // The `+0 −0` case: every om-* skill commits on its own `feat/…` branch, so
        // the uncommitted-only anchor reported nothing for the run's real output.
        const r = await repoWithOlderForeignBranch();
        await run('git', ['checkout', '-q', 'main'], { cwd: r });
        await run('git', ['checkout', '-q', '-b', 'feat/mine'], { cwd: r });
        writeFileSync(join(r, 'mine.txt'), 'a\nb\nc\n');
        await run('git', ['add', '-A'], { cwd: r });
        await run('git', [...GIT_ID, 'commit', '-q', '-m', 'the run\'s work'], { cwd: r });

        expect(
          await worktreeShortstat(r, 'main', { taskBranch: 'cez/x', runStartedAt: RUN_STARTED_AT }),
        ).toEqual({ adds: 3, dels: 0, files: 1, repointed: true });
      });

      it('prefers the merge-base when the run merged the base into the branch it checked out', async () => {
        // Then the pre-run tip is behind everything that merge dragged in, and anchoring
        // there would re-attribute the whole upstream delta to this task.
        const r = await repoWithOlderForeignBranch();
        await run('git', ['checkout', '-q', 'main'], { cwd: r });
        for (let i = 0; i < 3; i += 1) {
          writeFileSync(join(r, 'big.txt'), 'upstream\n'.repeat(i + 1));
          await run('git', ['add', '-A'], { cwd: r });
          await run('git', [...GIT_ID, 'commit', '-q', '-m', `upstream ${i}`], { cwd: r });
        }
        await run('git', ['checkout', '-q', 'other'], { cwd: r });
        await run('git', [...GIT_ID, 'merge', '-q', '--no-edit', 'main'], { cwd: r });
        writeFileSync(join(r, 'mine.txt'), 'z\n');

        // The pre-run tip now trails the 3 merged-in upstream lines, so the merge-base
        // is the tighter anchor: `theirs.txt` (5, written before the run) drops out.
        expect(
          await worktreeShortstat(r, 'main', { taskBranch: 'cez/x', runStartedAt: RUN_STARTED_AT }),
        ).toEqual({ adds: 4, dels: 0, files: 2, repointed: true });
      });
    });
  });

  /**
   * The stale-local-base trap: agents `git fetch`, they never pull, so a repo the
   * user does not pull either keeps a `main` that drifts arbitrarily far behind
   * `origin/main`. The merge-base then collapses onto that stale tip and the
   * upstream history the task forked from counts as its own — a one-line change
   * measured five figures.
   */
  describe('a stale local base ref (real git)', () => {
    async function workRepoBehindOrigin(): Promise<string> {
      const origin = mkdtempSync(join(tmpdir(), 'cez-stale-origin-'));
      worktreeRoots.push(origin);
      await run('git', ['init', '-q', '-b', 'main'], { cwd: origin });
      writeFileSync(join(origin, 'f.txt'), 'base\n');
      await run('git', ['add', '-A'], { cwd: origin });
      await run('git', [...GIT_ID, 'commit', '-q', '-m', 'c0'], { cwd: origin });

      const work = mkdtempSync(join(tmpdir(), 'cez-stale-work-'));
      worktreeRoots.push(work);
      // `-c gc.auto=0` is `clone --config`: it lands in the new repo, so neither the clone
      // nor any later commit in it detaches a background gc that would still be writing
      // into `.git` when the afterEach above removes the fixture.
      await run('git', ['clone', '-q', '-c', 'gc.auto=0', origin, work], { cwd: tmpdir() });

      // Origin moves on by a lot; the work repo only ever fetches, so `origin/main`
      // advances while the local `main` ref stays where the clone left it.
      for (let i = 0; i < 4; i += 1) {
        writeFileSync(join(origin, 'upstream.txt'), 'upstream\n'.repeat(i + 1));
        await run('git', ['add', '-A'], { cwd: origin });
        await run('git', [...GIT_ID, 'commit', '-q', '-m', `upstream ${i}`], { cwd: origin });
      }
      await run('git', ['fetch', '-q', 'origin'], { cwd: work });
      return work;
    }

    it('measures against origin/<base>, not the local ref the task never pulled', async () => {
      const work = await workRepoBehindOrigin();
      // The task forks from the freshest base — exactly what `resolveBaseRef` does at
      // worktree-creation time — and commits one line.
      await run('git', ['checkout', '-q', '-b', 'cez/x', 'origin/main'], { cwd: work });
      writeFileSync(join(work, 'mine.txt'), 'z\n');
      await run('git', ['add', '-A'], { cwd: work });
      await run('git', [...GIT_ID, 'commit', '-q', '-m', 'the task'], { cwd: work });

      // 1 line — not the 4 upstream lines the stale `main` would have swallowed.
      expect(await worktreeShortstat(work, 'main', { taskBranch: 'cez/x' })).toEqual({
        adds: 1,
        dels: 0,
        files: 1,
      });
    });

    it('keeps counting unpushed base commits as base, not as the task\'s work', async () => {
      const work = await workRepoBehindOrigin();
      // A local base that is AHEAD of origin is not stale — it is the better answer.
      await run('git', ['checkout', '-q', 'main'], { cwd: work });
      await run('git', ['merge', '-q', 'origin/main'], { cwd: work });
      writeFileSync(join(work, 'unpushed.txt'), 'local base work\n');
      await run('git', ['add', '-A'], { cwd: work });
      await run('git', [...GIT_ID, 'commit', '-q', '-m', 'unpushed base commit'], { cwd: work });
      await run('git', ['checkout', '-q', '-b', 'cez/x'], { cwd: work });
      writeFileSync(join(work, 'mine.txt'), 'z\n');

      expect(await worktreeShortstat(work, 'main', { taskBranch: 'cez/x' })).toEqual({
        adds: 1,
        dels: 0,
        files: 1,
      });
    });
  });
});

/**
 * the scratch index the diff readers build was seeded with `read-tree HEAD`,
 * which carries no stat data, so every call re-hashed every tracked file. Seeding from a copy of
 * the real index restores the stat cache; these pin that the answer did not change with it.
 */
describe('diff readers seed their scratch index from the real one', () => {
  const pastTime = new Date(Date.now() - 60_000);

  /** Every kind of worktree state a task leaves: staged, unstaged, staged-new, removed from the
   *  index, deleted on disk, untracked, renamed. Committed files are backdated so the index
   *  written after them holds trustworthy (not racily clean) stat data. */
  async function busyRepo(prefix: string): Promise<string> {
    const r = mkdtempSync(join(tmpdir(), prefix));
    worktreeRoots.push(r);
    await run('git', ['init', '-q', '-b', 'main'], { cwd: r });
    await run('git', ['config', 'core.trustctime', 'false'], { cwd: r });
    for (const name of ['a', 'b', 'c', 'd', 'e', 'g', 'locked']) {
      writeFileSync(join(r, `${name}.txt`), `${name}\n`);
      utimesSync(join(r, `${name}.txt`), pastTime, pastTime);
    }
    await run('git', ['add', '-A'], { cwd: r });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: r });
    writeFileSync(join(r, 'a.txt'), 'a\nstaged\n');
    await run('git', ['add', 'a.txt'], { cwd: r });
    writeFileSync(join(r, 'a.txt'), 'a\nstaged\nunstaged\n');
    writeFileSync(join(r, 'n.txt'), 'staged new\n');
    await run('git', ['add', 'n.txt'], { cwd: r });
    await run('git', ['rm', '-q', 'c.txt'], { cwd: r });
    rmSync(join(r, 'd.txt'));
    await run('git', ['rm', '-q', '--cached', 'e.txt'], { cwd: r });
    writeFileSync(join(r, 'g.txt'), 'g\nunstaged\n');
    writeFileSync(join(r, 'u.txt'), 'untracked\n');
    mkdirSync(join(r, 'sub'));
    writeFileSync(join(r, 'sub', 'x.txt'), 'nested untracked\n');
    await run('git', ['mv', 'b.txt', 'b2.txt'], { cwd: r });
    return r;
  }

  /** The output the previous HEAD-seeded scratch index produced. */
  async function headSeeded(r: string, args: string[]): Promise<string> {
    const index = join(tmpdir(), `cez-test-head-seeded-${process.pid}-${Math.random().toString(36).slice(2)}`);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    try {
      await run('git', ['read-tree', 'HEAD'], { cwd: r, env });
      await run('git', ['add', '-N', '.'], { cwd: r, env });
      return (await run('git', args, { cwd: r, env })).stdout;
    } finally {
      rmSync(index, { force: true });
    }
  }

  it('reports exactly what a HEAD-seeded scratch index reported', async () => {
    const r = await busyRepo('cez-scratch-equal-');
    pinWorktreeGitDir(r, join(r, '.git'));
    const base = (await run('git', ['merge-base', 'main', 'HEAD'], { cwd: r })).stdout.trim();
    const indexBefore = readFileSync(join(r, '.git', 'index'));

    expect(await worktreeDiff(r, 'main')).toBe(await headSeeded(r, ['diff', base]));
    expect(await worktreeDiffStat(r, 'main')).toBe((await headSeeded(r, ['diff', '--stat', base])).trim());
    expect(await worktreeShortstat(r, 'main')).toEqual(
      parseShortstat(await headSeeded(r, ['diff', '--shortstat', base])),
    );
    expect(await worktreeChangedFiles(r, 'main')).toEqual(
      (await headSeeded(r, ['diff', '--name-only', base])).split('\n').filter(Boolean),
    );
    expect(await worktreeChangedFiles(r, 'main')).toEqual(
      expect.arrayContaining(['a.txt', 'b2.txt', 'c.txt', 'd.txt', 'g.txt', 'n.txt', 'sub/x.txt', 'u.txt']),
    );
    expect(readFileSync(join(r, '.git', 'index'))).toEqual(indexBefore);
  });

  // Root reads any file regardless of its mode, so the probe below proves nothing there.
  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
    'trusts the real index stat cache instead of re-reading every tracked file',
    async () => {
      const r = await busyRepo('cez-scratch-stat-');
      // Unchanged and stat-clean in the real index, but unreadable: only a reader that re-hashes
      // tracked files ever opens it.
      chmodSync(join(r, 'locked.txt'), 0o000);
      try {
        expect(await worktreeDiff(r, 'main')).not.toMatch(/^\(diff failed/);
        expect(await worktreeDiffStat(r, 'main')).toContain('g.txt');
        expect(await worktreeShortstat(r, 'main')).not.toBeNull();
        expect(await worktreeChangedFiles(r, 'main')).toContain('g.txt');
      } finally {
        chmodSync(join(r, 'locked.txt'), 0o644);
      }
    },
  );
});

describe('remoteDefaultBranch + staleBaseNote (run 9788d87f: a stale configured base hid tracked files)', () => {
  it('reads the branch origin/HEAD points at, and null without a remote', async () => {
    const origin = mkdtempSync(join(tmpdir(), 'cez-origin-'));
    worktreeRoots.push(origin);
    await run('git', ['init', '-q', '-b', 'main'], { cwd: origin });
    writeFileSync(join(origin, 'a.txt'), '1\n');
    await run('git', ['add', '-A'], { cwd: origin });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'c1'], { cwd: origin });
    const work = mkdtempSync(join(tmpdir(), 'cez-work-'));
    worktreeRoots.push(work);
    await run('git', ['clone', '-q', origin, work], { cwd: tmpdir() });
    expect(await remoteDefaultBranch(work)).toEqual({ remote: 'origin', branch: 'main' });

    const lone = mkdtempSync(join(tmpdir(), 'cez-lone-'));
    worktreeRoots.push(lone);
    await run('git', ['init', '-q', '-b', 'main'], { cwd: lone });
    expect(await remoteDefaultBranch(lone)).toBeNull();
  });

  it('reads the PR-target remote, not a hard-coded origin', async () => {
    // A contributor's fork clone: `gh repo set-default` names `upstream` as the base remote,
    // whose default branch differs from the fork's.
    const work = mkdtempSync(join(tmpdir(), 'cez-fork-'));
    worktreeRoots.push(work);
    await run('git', ['init', '-q', '-b', 'main'], { cwd: work });
    writeFileSync(join(work, 'a.txt'), '1\n');
    await run('git', ['add', '-A'], { cwd: work });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'c1'], { cwd: work });
    for (const [remote, branch] of [['origin', 'main'], ['upstream', 'trunk']] as const) {
      await run('git', ['remote', 'add', remote, `https://github.com/${remote}-owner/repo.git`], { cwd: work });
      await run('git', ['update-ref', `refs/remotes/${remote}/${branch}`, 'HEAD'], { cwd: work });
      await run('git', ['symbolic-ref', `refs/remotes/${remote}/HEAD`, `refs/remotes/${remote}/${branch}`], { cwd: work });
    }
    await run('git', ['config', 'remote.upstream.gh-resolved', 'base'], { cwd: work });

    expect(await remoteDefaultBranch(work)).toEqual({ remote: 'upstream', branch: 'trunk' });
  });

  it('staleBaseNote warns only when the configured base is not the remote default', () => {
    const origin = { remote: 'origin', branch: 'main' };
    expect(staleBaseNote('develop', origin)).toContain('"develop" is not the remote default "main"');
    expect(staleBaseNote('main', origin)).toBeNull();
    expect(staleBaseNote('origin/main', origin)).toBeNull();
    expect(staleBaseNote('upstream/trunk', { remote: 'upstream', branch: 'trunk' })).toBeNull();
    expect(staleBaseNote('origin/trunk', { remote: 'upstream', branch: 'trunk' })).not.toBeNull();
    expect(staleBaseNote('develop', null)).toBeNull();
  });
});

describe('worktreeChangedPaths', () => {
  it('parses rename records and nested untracked files without corrupting paths', async () => {
    const repo = await fixtureRepo('cez-changed-paths-');
    await run('git', ['mv', 'base.txt', 'renamed.txt'], { cwd: repo });
    mkdirSync(join(repo, 'generated', 'nested'), { recursive: true });
    writeFileSync(join(repo, 'generated', 'nested', 'output.txt'), 'check\n');

    expect(await worktreeChangedPaths(repo)).toEqual(
      expect.arrayContaining(['base.txt', 'renamed.txt', 'generated/nested/output.txt']),
    );
  });
});

describe('resolveBaseRef (real git)', () => {
  /** A work repo cloned from an `origin` that carries a `develop` branch, so
   *  both a local `develop` and `origin/develop` remote-tracking ref exist. */
  async function repoWithOrigin(): Promise<string> {
    const origin = mkdtempSync(join(tmpdir(), 'cez-origin-'));
    worktreeRoots.push(origin);
    await run('git', ['init', '-q', '-b', 'main'], { cwd: origin });
    writeFileSync(join(origin, 'a.txt'), '1\n');
    await run('git', ['add', '-A'], { cwd: origin });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'c1'], { cwd: origin });
    await run('git', ['checkout', '-q', '-b', 'develop'], { cwd: origin });
    for (const n of ['2', '3']) {
      writeFileSync(join(origin, 'a.txt'), `${n}\n`);
      await run('git', [...GIT_ID, 'commit', '-q', '-am', `c${n}`], { cwd: origin });
    }
    const work = mkdtempSync(join(tmpdir(), 'cez-work-'));
    worktreeRoots.push(work);
    // `-c gc.auto=0` is `clone --config`: it lands in the new repo, so neither the clone
    // nor any later commit in it detaches a background gc that would still be writing
    // into `.git` when the afterEach above removes the fixture.
    await run('git', ['clone', '-q', '-c', 'gc.auto=0', origin, work], { cwd: tmpdir() });
    // Materialize a local `develop` tracking origin/develop.
    await run('git', ['checkout', '-q', 'develop'], { cwd: work });
    await run('git', ['checkout', '-q', 'main'], { cwd: work });
    return work;
  }

  it('returns the local branch when it is up to date with origin', async () => {
    const work = await repoWithOrigin();
    expect(await resolveBaseRef(work, 'develop')).toBe('develop');
  });

  it('prefers origin/<base> when the local branch is STALE (behind origin)', async () => {
    const work = await repoWithOrigin();
    // Rewind local develop one commit behind origin/develop — the phantom-diff trap.
    await run('git', ['branch', '-f', 'develop', 'develop~1'], { cwd: work });
    expect(await resolveBaseRef(work, 'develop')).toBe('origin/develop');
  });

  it('keeps the local branch when it is AHEAD (unpushed base commits)', async () => {
    const work = await repoWithOrigin();
    await run('git', ['checkout', '-q', 'develop'], { cwd: work });
    writeFileSync(join(work, 'a.txt'), 'local-ahead\n');
    await run('git', [...GIT_ID, 'commit', '-q', '-am', 'local only'], { cwd: work });
    await run('git', ['checkout', '-q', 'main'], { cwd: work });
    expect(await resolveBaseRef(work, 'develop')).toBe('develop');
  });

  /** Diverge local `develop` from origin: amend its tip locally, advance origin. */
  async function divergeDevelop(work: string): Promise<void> {
    await run('git', ['checkout', '-q', 'develop'], { cwd: work });
    await run('git', [...GIT_ID, 'commit', '-q', '--amend', '-m', 'c3 amended locally'], { cwd: work });
    await advanceOrigin(work);
    await run('git', ['checkout', '-q', 'main'], { cwd: work });
  }

  it('prefers origin/<base> when local and origin have DIVERGED', async () => {
    const work = await repoWithOrigin();
    await divergeDevelop(work);
    expect(await resolveBaseRef(work, 'develop')).toBe('origin/develop');
  });

  it('falls back to origin/<base> for a branch that exists only on origin', async () => {
    const work = await repoWithOrigin();
    // No local develop was materialized here; delete it to be sure.
    await run('git', ['branch', '-D', 'develop'], { cwd: work }).catch(() => undefined);
    expect(await resolveBaseRef(work, 'develop')).toBe('origin/develop');
  });

  /** Advance `develop` on the origin repo behind `work`'s back. */
  async function advanceOrigin(work: string): Promise<void> {
    const origin = (await run('git', ['remote', 'get-url', 'origin'], { cwd: work })).stdout.trim();
    writeFileSync(join(origin, 'a.txt'), 'upstream-new\n');
    await run('git', [...GIT_ID, 'commit', '-q', '-am', 'c4'], { cwd: origin });
  }

  /** Advance `main` on the origin repo behind `work`'s back. */
  async function advanceMain(work: string): Promise<void> {
    const origin = (await run('git', ['remote', 'get-url', 'origin'], { cwd: work })).stdout.trim();
    await run('git', ['checkout', '-q', 'main'], { cwd: origin });
    writeFileSync(join(origin, 'a.txt'), 'upstream-main\n');
    await run('git', [...GIT_ID, 'commit', '-q', '-am', 'main moved'], { cwd: origin });
    await run('git', ['checkout', '-q', 'develop'], { cwd: origin });
  }

  it('fetches origin first, so a base that advanced upstream forks from the NEW tip', async () => {
    const work = await repoWithOrigin();
    await advanceOrigin(work);
    const origin = (await run('git', ['remote', 'get-url', 'origin'], { cwd: work })).stdout.trim();
    const upstreamTip = (await run('git', ['rev-parse', 'develop'], { cwd: origin })).stdout.trim();

    // Without the fetch, local develop == origin/develop (both stale) and the
    // resolver would fork from the old tip.
    expect(await resolveBaseRef(work, 'develop')).toBe('origin/develop');
    const tracked = (await run('git', ['rev-parse', 'origin/develop'], { cwd: work })).stdout.trim();
    expect(tracked).toBe(upstreamTip);
  });

  it('does not touch the network under CEZ_DRY_RUN=1', async () => {
    const work = await repoWithOrigin();
    await advanceOrigin(work);
    const before = (await run('git', ['rev-parse', 'origin/develop'], { cwd: work })).stdout.trim();
    const prev = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    try {
      expect(await resolveBaseRef(work, 'develop')).toBe('develop');
    } finally {
      if (prev === undefined) delete process.env.CEZ_DRY_RUN;
      else process.env.CEZ_DRY_RUN = prev;
    }
    const after = (await run('git', ['rev-parse', 'origin/develop'], { cwd: work })).stdout.trim();
    expect(after).toBe(before);
  });

  it('returns the local name for a local-only branch, and null when neither exists', async () => {
    const repo = await fixtureRepo('cez-resolve-localonly-');
    expect(await resolveBaseRef(repo, 'main')).toBe('main');
    expect(await resolveBaseRef(repo, 'nope-no-such-branch')).toBeNull();
  });

  it('refuses an option-like base ref', async () => {
    const repo = await fixtureRepo('cez-resolve-dashguard-');
    expect(await resolveBaseRef(repo, '--upload-pack=evil')).toBeNull();
  });

  describe('chooseForkBase (a new task\'s fork point)', () => {
    const notes: string[] = [];
    const note = (m: string) => void notes.push(m);

    it('zero config: a checked-out branch that fell behind origin forks from the fetched origin tip', async () => {
      const work = await repoWithOrigin();
      await run('git', ['checkout', '-q', 'develop'], { cwd: work });
      await advanceOrigin(work);
      expect(await chooseForkBase(work, 'develop', undefined, note)).toBe('origin/develop');
    });

    it('zero config: a checked-out branch that DIVERGED (rebased, not yet pushed) keeps the local work', async () => {
      const work = await repoWithOrigin();
      // The clone took origin's checked-out `develop` as its default — make `main` the
      // default so `develop` is an ordinary feature branch here.
      await run('git', ['remote', 'set-head', 'origin', 'main'], { cwd: work });
      await divergeDevelop(work);
      await run('git', ['checkout', '-q', 'develop'], { cwd: work });
      expect(await chooseForkBase(work, 'develop', undefined, note)).toBe('develop');
    });

    it('zero config: a DIVERGED default branch yields to the remote (stray local commits are not a base)', async () => {
      const work = await repoWithOrigin();
      // `develop` is origin's default branch in this fixture (origin/HEAD → origin/develop).
      await divergeDevelop(work);
      await run('git', ['checkout', '-q', 'develop'], { cwd: work });
      const seen: string[] = [];
      expect(await chooseForkBase(work, 'develop', undefined, (m) => void seen.push(m))).toBe('origin/develop');
      expect(seen).toEqual([expect.stringContaining('local-only commits are not in this task')]);
    });

    it('zero config: a default branch merely BEHIND the remote forks from it without a note', async () => {
      const work = await repoWithOrigin();
      await run('git', ['checkout', '-q', 'develop'], { cwd: work });
      await advanceOrigin(work);
      const seen: string[] = [];
      expect(await chooseForkBase(work, 'develop', undefined, (m) => void seen.push(m))).toBe('origin/develop');
      expect(seen).toEqual([]);
    });

    it('zero config: with no recorded remote HEAD, main counts as the default branch', async () => {
      const work = await repoWithOrigin();
      await run('git', ['remote', 'set-head', 'origin', '--delete'], { cwd: work });
      writeFileSync(join(work, 'a.txt'), 'stray\n');
      await run('git', [...GIT_ID, 'commit', '-q', '-am', 'stray local commit'], { cwd: work });
      await advanceMain(work);
      expect(await chooseForkBase(work, 'main', undefined, note)).toBe('origin/main');
    });

    it('zero config: a kept diverged branch still measures only the task\'s own changes', async () => {
      const work = await repoWithOrigin();
      await divergeDevelop(work);
      const base = await chooseForkBase(work, 'develop', undefined, note);
      await run('git', ['checkout', '-q', '-b', 'cez/x', base], { cwd: work });
      writeFileSync(join(work, 'mine.txt'), 'z\n');
      // Without the diverged tie-break in `freshestBaseRef` the diff re-anchors on
      // origin/develop and the user's amended c3 counts as the task's work.
      expect(await worktreeShortstat(work, base, { taskBranch: 'cez/x' })).toEqual({
        adds: 1,
        dels: 0,
        files: 1,
      });
    });

    it('zero config: a checked-out branch AHEAD of origin keeps its unpushed commits', async () => {
      const work = await repoWithOrigin();
      await run('git', ['checkout', '-q', 'develop'], { cwd: work });
      writeFileSync(join(work, 'a.txt'), 'local-ahead\n');
      await run('git', [...GIT_ID, 'commit', '-q', '-am', 'local only'], { cwd: work });
      expect(await chooseForkBase(work, 'develop', undefined, note)).toBe('develop');
    });

    it('zero config: a local-only branch forks from itself', async () => {
      const work = await repoWithOrigin();
      await run('git', ['checkout', '-q', '-b', 'feature'], { cwd: work });
      expect(await chooseForkBase(work, 'feature', undefined, note)).toBe('feature');
    });

    it('a configured base keeps the configured-base rule (diverged → origin)', async () => {
      const work = await repoWithOrigin();
      await divergeDevelop(work);
      expect(await chooseForkBase(work, 'main', 'develop', note)).toBe('origin/develop');
    });

    it('an unresolvable configured base notes it and falls back to the checked-out branch', async () => {
      const work = await repoWithOrigin();
      notes.length = 0;
      expect(await chooseForkBase(work, 'main', 'no-such-branch', note)).toBe('main');
      expect(notes).toEqual([
        'configured base branch "no-such-branch" not found (locally or on the base remote) — using "main"',
      ]);
    });

    it('a detached HEAD stays HEAD for createWorktree to pin', async () => {
      const work = await repoWithOrigin();
      expect(await chooseForkBase(work, 'HEAD', undefined, note)).toBe('HEAD');
    });
  });
});
