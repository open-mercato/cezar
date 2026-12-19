import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { followupBranchName, reforkMergedBranch, reforkPromptNote, type PrEndLookup } from './merged-branch-refork.ts';

const BRANCH = 'cez/feedbeef';
let root: string;
let savedDryRun: string | undefined;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const commit = (cwd: string, file: string, body: string) => {
  writeFileSync(join(cwd, file), body);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

/** origin (bare) ← upstream clone that merges; task clone with the task branch pushed. */
function fixture() {
  root = mkdtempSync(join(tmpdir(), 'cez-refork-'));
  const origin = join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const upstream = join(root, 'upstream');
  git(root, 'clone', '-q', origin, upstream);
  for (const dir of [upstream]) {
    git(dir, 'config', 'user.name', 'Cezar test');
    git(dir, 'config', 'user.email', 'cezar-test@example.invalid');
  }
  git(upstream, 'checkout', '-q', '-b', 'main');
  commit(upstream, 'base.txt', 'base\n');
  git(upstream, 'push', '-q', 'origin', 'main');
  const task = join(root, 'task');
  git(root, 'clone', '-q', origin, task);
  git(task, 'config', 'user.name', 'Cezar test');
  git(task, 'config', 'user.email', 'cezar-test@example.invalid');
  git(task, 'checkout', '-q', '-b', BRANCH, 'origin/main');
  const head = commit(task, 'feature.txt', 'feature\n');
  git(task, 'push', '-q', 'origin', BRANCH);
  /** Squash-merge the task branch on the remote, plus an unrelated later commit on main. */
  const squashMerge = () => {
    git(upstream, 'fetch', '-q', 'origin');
    git(upstream, 'merge', '-q', '--squash', `origin/${BRANCH}`);
    git(upstream, 'commit', '-q', '-m', 'squash: feature');
    commit(upstream, 'later.txt', 'later\n');
    git(upstream, 'push', '-q', 'origin', 'main');
    return git(upstream, 'rev-parse', 'HEAD');
  };
  return { task, head, squashMerge };
}

const run = { branch: BRANCH, baseBranch: 'origin/main', pullRequestUrl: 'https://github.com/acme/shop/pull/7' };
const lookup = (state: 'OPEN' | 'MERGED' | 'CLOSED', headRefOid: string, headRefName = BRANCH): PrEndLookup =>
  async (_cwd, number) => (number === 7 ? { state, headRefName, headRefOid } : null);

beforeEach(() => {
  savedDryRun = process.env.CEZ_DRY_RUN;
  delete process.env.CEZ_DRY_RUN;
});
afterEach(() => {
  if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
  else process.env.CEZ_DRY_RUN = savedDryRun;
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('reforkMergedBranch', () => {
  it('moves a merged task onto a fresh branch off the newest origin/main', async () => {
    const { task, head, squashMerge } = fixture();
    const mainTip = squashMerge();
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome).toMatchObject({ kind: 'reforked', from: BRANCH, to: `${BRANCH}-followup`, base: 'origin/main', why: 'merged', prNumber: 7, carried: 0 });
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe(`${BRANCH}-followup`);
    expect(git(task, 'rev-parse', 'HEAD')).toBe(mainTip);
    // The merged branch is kept as it was.
    expect(git(task, 'rev-parse', BRANCH)).toBe(head);
    if (outcome.kind !== 'reforked') throw new Error('unreachable');
    expect(reforkPromptNote(outcome)).toContain(`#7 (branch ${BRANCH}) has been merged`);
    expect(reforkPromptNote(outcome)).toContain(`fresh branch, ${BRANCH}-followup, created from origin/main`);
  });

  it('carries commits made after the merged head onto the new branch', async () => {
    const { task, head, squashMerge } = fixture();
    squashMerge();
    commit(task, 'after.txt', 'after the merge\n');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome).toMatchObject({ kind: 'reforked', carried: 1 });
    expect(readFileSync(join(task, 'after.txt'), 'utf8')).toBe('after the merge\n');
    expect(readFileSync(join(task, 'later.txt'), 'utf8')).toBe('later\n');
  });

  it('keeps a task whose PR is still open on its branch', async () => {
    const { task, head } = fixture();
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('OPEN', head) });
    expect(outcome).toEqual({ kind: 'keep' });
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(git(task, 'branch', '--list', `${BRANCH}-followup`)).toBe('');
  });

  it('stops without touching a dirty worktree', async () => {
    const { task, head, squashMerge } = fixture();
    squashMerge();
    writeFileSync(join(task, 'feature.txt'), 'uncommitted edit\n');
    writeFileSync(join(task, 'untracked.txt'), 'new file\n');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome.kind).toBe('blocked');
    if (outcome.kind === 'blocked') expect(outcome.message).toContain('uncommitted changes');
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(readFileSync(join(task, 'feature.txt'), 'utf8')).toBe('uncommitted edit\n');
    expect(readFileSync(join(task, 'untracked.txt'), 'utf8')).toBe('new file\n');
    expect(git(task, 'branch', '--list', `${BRANCH}-followup`)).toBe('');
  });

  it('ignores a merged PR that was opened from another branch', async () => {
    const { task, head, squashMerge } = fixture();
    squashMerge();
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head, 'someone/else') });
    expect(outcome).toEqual({ kind: 'keep' });
  });

  it('without a PR answer, reforks only a branch whose own commits reached the base', async () => {
    const { task } = fixture();
    const noAnswer: PrEndLookup = async () => null;
    // Not in main yet (squash merges never are): keep.
    expect(await reforkMergedBranch({ worktree: task, run, lookupPr: noAnswer })).toEqual({ kind: 'keep' });
    // Fast-forwarded into main: contained.
    git(task, 'push', '-q', 'origin', `${BRANCH}:main`);
    expect(await reforkMergedBranch({ worktree: task, run, lookupPr: noAnswer }))
      .toMatchObject({ kind: 'reforked', why: 'contained', to: `${BRANCH}-followup` });
  });

  it('without a PR answer, leaves a branch only fast-forwarded to the base alone, even when dirty', async () => {
    const { task, squashMerge } = fixture();
    squashMerge();
    git(task, 'fetch', '-q', 'origin');
    git(task, 'checkout', '-q', '-b', 'cez/ffonly01', `origin/main~2`);
    git(task, 'merge', '-q', '--ff-only', 'origin/main');
    writeFileSync(join(task, 'wip.txt'), 'uncommitted\n');
    const outcome = await reforkMergedBranch({
      worktree: task, run: { ...run, branch: 'cez/ffonly01' }, lookupPr: async () => null,
    });
    expect(outcome).toEqual({ kind: 'keep' });
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe('cez/ffonly01');
  });

  it('a closed PR moves the task without carrying anything and says its commits stay', async () => {
    const { task, head } = fixture();
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('CLOSED', head) });
    expect(outcome).toMatchObject({ kind: 'reforked', why: 'closed', prNumber: 7, carried: 0 });
    expect(git(task, 'rev-parse', BRANCH)).toBe(head);
    if (outcome.kind !== 'reforked') throw new Error('unreachable');
    expect(reforkPromptNote(outcome)).toContain('closed without merging; its commits stay on');
  });

  it('backs out completely when carried commits conflict with the base', async () => {
    const { task, head, squashMerge } = fixture();
    squashMerge();
    const tip = commit(task, 'later.txt', 'conflicting edit\n');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome.kind).toBe('blocked');
    if (outcome.kind === 'blocked') expect(outcome.message).toContain('do not apply cleanly');
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(git(task, 'rev-parse', BRANCH)).toBe(tip);
    expect(git(task, 'branch', '--list', `${BRANCH}-followup`)).toBe('');
    expect(git(task, 'status', '--porcelain')).toBe('');
  });

  it('carries a commit that is already in the base without stopping', async () => {
    const { task, head, squashMerge } = fixture();
    squashMerge();
    commit(task, 'later.txt', 'later\n');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome).toMatchObject({ kind: 'reforked', carried: 1 });
  });

  it('refuses to replay a merge commit and names it', async () => {
    const { task, head, squashMerge } = fixture();
    squashMerge();
    git(task, 'fetch', '-q', 'origin');
    git(task, 'merge', '-q', '--no-edit', 'origin/main');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome.kind).toBe('blocked');
    if (outcome.kind === 'blocked') expect(outcome.message).toContain('merge commit');
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(git(task, 'branch', '--list', `${BRANCH}-followup`)).toBe('');
  });

  it('tells the agent when a diverged branch kept commits it did not carry', async () => {
    const { task, head, squashMerge } = fixture();
    squashMerge();
    git(task, 'commit', '-q', '--amend', '-m', 'rewritten after the merge');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome).toMatchObject({ kind: 'reforked', carried: 0, leftBehind: true });
    if (outcome.kind !== 'reforked') throw new Error('unreachable');
    expect(reforkPromptNote(outcome)).toContain('were not carried over');
  });

  it('leaves a fresh branch with no commits of its own alone', async () => {
    const { task } = fixture();
    git(task, 'checkout', '-q', '-b', 'cez/fresh0001', 'origin/main');
    const outcome = await reforkMergedBranch({
      worktree: task, run: { branch: 'cez/fresh0001', baseBranch: 'origin/main' }, lookupPr: async () => null,
    });
    expect(outcome).toEqual({ kind: 'keep' });
  });
});

describe('followupBranchName', () => {
  it('counts up past names already taken, from the root name', async () => {
    const { task } = fixture();
    expect(await followupBranchName(task, BRANCH)).toBe(`${BRANCH}-followup`);
    git(task, 'branch', `${BRANCH}-followup`);
    expect(await followupBranchName(task, BRANCH)).toBe(`${BRANCH}-followup-2`);
    expect(await followupBranchName(task, `${BRANCH}-followup`)).toBe(`${BRANCH}-followup-2`);
  });
});
