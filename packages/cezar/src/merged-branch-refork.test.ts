import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  /** A commit pushed to the PR branch from elsewhere (an applied suggestion); the task never fetches it. */
  const remoteSuggestion = () => {
    git(upstream, 'fetch', '-q', 'origin');
    git(upstream, 'checkout', '-q', '-b', 'suggest', `origin/${BRANCH}`);
    const sha = commit(upstream, 'suggestion.txt', 'suggested\n');
    git(upstream, 'push', '-q', 'origin', `suggest:${BRANCH}`);
    git(upstream, 'checkout', '-q', 'main');
    return sha;
  };
  /** Change a file on main directly. */
  const mainEdit = (file: string, body: string) => {
    git(upstream, 'fetch', '-q', 'origin');
    git(upstream, 'reset', '-q', '--hard', 'origin/main');
    commit(upstream, file, body);
    git(upstream, 'push', '-q', 'origin', 'main');
  };
  return { task, head, squashMerge, remoteSuggestion, mainEdit };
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

  it('fetches a merged head the worktree never saw, and still carries the local follow-up commits', async () => {
    const { task, squashMerge, remoteSuggestion } = fixture();
    const suggested = remoteSuggestion();
    squashMerge();
    commit(task, 'after.txt', 'after the merge\n');
    expect(() => git(task, 'cat-file', '-e', `${suggested}^{commit}`)).toThrow();
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', suggested) });
    expect(outcome).toMatchObject({ kind: 'reforked', carried: 1, skippedMerges: 0 });
    expect(readFileSync(join(task, 'after.txt'), 'utf8')).toBe('after the merge\n');
    expect(readFileSync(join(task, 'suggestion.txt'), 'utf8')).toBe('suggested\n');
  });

  it('blocks, rather than dropping commits, when the merged head cannot be fetched', async () => {
    const { task, squashMerge } = fixture();
    squashMerge();
    commit(task, 'after.txt', 'after the merge\n');
    const tip = git(task, 'rev-parse', 'HEAD');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', 'f'.repeat(40)) });
    expect(outcome.kind).toBe('blocked');
    if (outcome.kind === 'blocked') expect(outcome.message).toContain('could not be fetched');
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(git(task, 'rev-parse', 'HEAD')).toBe(tip);
  });

  it('never hands an option-like PR head to git fetch', async () => {
    const { task, squashMerge } = fixture();
    squashMerge();
    const tip = git(task, 'rev-parse', 'HEAD');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', '--upload-pack=touch pwned') });
    expect(outcome.kind).toBe('blocked');
    if (outcome.kind === 'blocked') expect(outcome.message).toContain('could not be fetched');
    expect(existsSync(join(task, 'pwned'))).toBe(false);
    expect(git(task, 'rev-parse', 'HEAD')).toBe(tip);
  });

  it('skips a merge commit in the carry range and tells the agent it was left behind', async () => {
    const { task, head, squashMerge, mainEdit } = fixture();
    squashMerge();
    commit(task, 'after.txt', 'after the merge\n');
    git(task, 'fetch', '-q', 'origin');
    git(task, 'merge', '-q', '--no-edit', 'origin/main');
    commit(task, 'later-still.txt', 'more\n');
    mainEdit('newer.txt', 'newer\n');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome).toMatchObject({ kind: 'reforked', carried: 2, skippedMerges: 1 });
    expect(git(task, 'rev-list', '--merges', 'origin/main..HEAD')).toBe('');
    expect(readFileSync(join(task, 'later-still.txt'), 'utf8')).toBe('more\n');
    if (outcome.kind !== 'reforked') throw new Error('unreachable');
    expect(reforkPromptNote(outcome)).toContain('1 merge commit(s)');
    expect(reforkPromptNote(outcome)).toContain('left behind');
  });

  it('keeps a commit the base already holds instead of stopping on it', async () => {
    const { task, head, squashMerge, mainEdit } = fixture();
    squashMerge();
    commit(task, 'same.txt', 'identical\n');
    mainEdit('same.txt', 'identical\n');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome).toMatchObject({ kind: 'reforked', carried: 1 });
  });

  it('backs out a conflicting carry completely and names the conflict', async () => {
    const { task, head, squashMerge, mainEdit } = fixture();
    squashMerge();
    const tip = commit(task, 'base.txt', 'task side\n');
    mainEdit('base.txt', 'main side\n');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome.kind).toBe('blocked');
    if (outcome.kind === 'blocked') {
      expect(outcome.message).toContain('conflict with origin/main in base.txt');
      expect(outcome.message).toContain(`the task stays on ${BRANCH}`);
    }
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(git(task, 'rev-parse', 'HEAD')).toBe(tip);
    expect(git(task, 'status', '--porcelain')).toBe('');
    expect(git(task, 'branch', '--list', `${BRANCH}-followup`)).toBe('');
  });

  it('replays commits with a fallback identity when git has none configured', async () => {
    const { task, head, squashMerge } = fixture();
    squashMerge();
    commit(task, 'after.txt', 'after the merge\n');
    git(task, 'config', '--unset', 'user.name');
    git(task, 'config', '--unset', 'user.email');
    const globalConfig = join(root, 'global.gitconfig');
    writeFileSync(globalConfig, '[user]\n\tuseConfigOnly = true\n');
    const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    try {
      const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
      expect(outcome).toMatchObject({ kind: 'reforked', carried: 1 });
      expect(git(task, 'log', '-1', '--format=%cn')).toBe('cezar');
    } finally {
      if (saved.global === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved.global;
      if (saved.nosystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = saved.nosystem;
    }
  });

  it('keeps a task whose PR was closed without merging on its branch', async () => {
    const { task, head } = fixture();
    expect(await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('CLOSED', head) })).toEqual({ kind: 'keep' });
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
  });

  it('an untracked file does not block the move and stays in the worktree', async () => {
    const { task, head, squashMerge } = fixture();
    squashMerge();
    writeFileSync(join(task, 'scratch.txt'), 'notes\n');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome).toMatchObject({ kind: 'reforked' });
    expect(readFileSync(join(task, 'scratch.txt'), 'utf8')).toBe('notes\n');
  });

  it('an untracked file the base now tracks blocks the move without being overwritten', async () => {
    const { task, head, squashMerge } = fixture();
    squashMerge();
    writeFileSync(join(task, 'later.txt'), 'local draft\n');
    const outcome = await reforkMergedBranch({ worktree: task, run, lookupPr: lookup('MERGED', head) });
    expect(outcome.kind).toBe('blocked');
    if (outcome.kind === 'blocked') expect(outcome.message).toContain('could not be created');
    expect(readFileSync(join(task, 'later.txt'), 'utf8')).toBe('local draft\n');
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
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
    git(task, 'checkout', '-q', '-b', 'cez/ffonly01', 'origin/main~2');
    git(task, 'merge', '-q', '--ff-only', 'origin/main');
    writeFileSync(join(task, 'base.txt'), 'uncommitted edit\n');
    const outcome = await reforkMergedBranch({
      worktree: task, run: { ...run, branch: 'cez/ffonly01' }, lookupPr: async () => null,
    });
    expect(outcome).toEqual({ kind: 'keep' });
    expect(git(task, 'symbolic-ref', '--short', 'HEAD')).toBe('cez/ffonly01');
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
