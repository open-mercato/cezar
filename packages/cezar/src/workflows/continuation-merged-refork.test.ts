import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import { worktreePathFor } from '../git-worktree.ts';
import type { PrEndLookup } from '../merged-branch-refork.ts';
import { RunStore } from '../runs/store.ts';
import { RunManager } from './run.ts';

const captured = vi.hoisted(() => ({ specs: [] as AgentRunSpec[] }));

vi.mock('../core/runner-factory.ts', () => ({
  createRunner: () => ({
    backend: 'claude' as const,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void) => {
      captured.specs.push(spec);
      return {
        result: new Promise<AgentRunResult>((resolve) => {
          setTimeout(() => {
            onEvent?.({ type: 'session', sessionId: 'sess-1' });
            resolve({ text: 'ok', toolCalls: [], tokensUsed: 0 });
          }, 0);
        }),
        sendMessage: () => false,
        end: () => {},
        interrupt: () => {},
        open: false,
      };
    },
    interrupt: async () => {},
  }),
}));

const BRANCH = 'cez/feedbeef';
const PR_URL = 'https://github.com/acme/shop/pull/7';
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const commit = (cwd: string, file: string, body: string) => {
  writeFileSync(join(cwd, file), body);
  git(cwd, 'add', '.');
  git(cwd, '-c', 'user.name=test', '-c', 'user.email=test@local', 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

/** Continue after the task's PR ended starts on a fresh branch off the base. */
describe('Continue after the task PR merged', { timeout: 30_000 }, () => {
  let root: string;
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;
  let prHead: string;
  const savedDryRun = process.env.CEZ_DRY_RUN;

  beforeEach(() => {
    delete process.env.CEZ_DRY_RUN;
    captured.specs.length = 0;
    lookups = 0;
    root = mkdtempSync(join(tmpdir(), 'cez-continue-refork-'));
    const origin = join(root, 'origin.git');
    git(root, 'init', '-q', '--bare', '-b', 'main', origin);
    repoRoot = join(root, 'repo');
    mkdirSync(repoRoot);
    git(repoRoot, 'init', '-q', '-b', 'main');
    git(repoRoot, 'remote', 'add', 'origin', origin);
    commit(repoRoot, 'base.txt', 'base\n');
    git(repoRoot, 'push', '-q', 'origin', 'main');
    git(repoRoot, 'fetch', '-q', 'origin');
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    manager?.dispose();
    manager = undefined;
    store.flush();
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /** A settled task with a resumable session, its own worktree and an opened PR #7. */
  function settledTask(extra: Parameters<RunStore['updateRun']>[1] = {}): { id: string; worktree: string } {
    const record = store.createRun({
      title: 't', workflow: 'legacy', task: 'do the thing', runner: 'claude',
      steps: [{ id: 'work', name: 'work', kind: 'agent' as const }],
    });
    const worktree = worktreePathFor(repoRoot, record.id);
    mkdirSync(dirname(worktree), { recursive: true });
    git(repoRoot, 'worktree', 'add', '-q', '-b', BRANCH, worktree, 'origin/main');
    prHead = commit(worktree, 'feature.txt', 'feature\n');
    git(worktree, 'push', '-q', 'origin', BRANCH);
    store.updateRun(record.id, {
      status: 'review', finishedAt: new Date().toISOString(),
      worktreePath: worktree, branch: BRANCH, baseBranch: 'origin/main', pullRequestUrl: PR_URL,
      diffStat: { adds: 1, dels: 0, files: 1 },
      ...extra,
    });
    store.updateStep(record.id, 'work', { status: 'done', sessionId: 'sess-1', backend: 'claude' });
    return { id: record.id, worktree };
  }

  /** Squash-merge the branch on the remote, as GitHub would. */
  function squashMergeOnRemote(): string {
    const other = join(root, 'other');
    git(root, 'clone', '-q', join(root, 'origin.git'), other);
    git(other, 'merge', '-q', '--squash', `origin/${BRANCH}`);
    git(other, '-c', 'user.name=test', '-c', 'user.email=test@local', 'commit', '-q', '-m', 'squash');
    git(other, 'push', '-q', 'origin', 'main');
    return git(other, 'rev-parse', 'HEAD');
  }

  let lookups = 0;
  const lookup = (state: 'OPEN' | 'MERGED' | 'CLOSED'): PrEndLookup => async (_cwd, number) => {
    lookups++;
    return number === 7 ? { state, headRefName: BRANCH, headRefOid: prHead } : null;
  };

  async function settled(id: string): Promise<void> {
    await expect.poll(() => store.getRun(id)?.status, { timeout: 15_000 })
      .toSatisfy((status) => ['done', 'review', 'failed', 'cancelled', 'waiting'].includes(String(status)));
  }

  it('merged PR: the turn opens on a fresh branch off the newest origin/main and is told so', async () => {
    const { id, worktree } = settledTask();
    const mainTip = squashMergeOnRemote();
    manager!.prEndLookup = lookup('MERGED');

    expect(manager!.continueRun(id, { text: 'one more fix' })).toEqual({ ok: true });
    await expect.poll(() => captured.specs.length, { timeout: 15_000 }).toBe(1);
    const spec = captured.specs[0]!;
    expect(spec.resume).toBe(true);
    expect(spec.cwd).toBe(worktree);
    expect(spec.userPrompt).toContain('pull request #7');
    expect(spec.userPrompt).toContain(`fresh branch, ${BRANCH}-followup, created from origin/main`);
    expect(spec.userPrompt).toContain('one more fix');
    expect(git(worktree, 'symbolic-ref', '--short', 'HEAD')).toBe(`${BRANCH}-followup`);
    expect(git(worktree, 'rev-parse', 'HEAD')).toBe(mainTip);

    const run = store.getRun(id)!;
    expect(run.branch).toBe(`${BRANCH}-followup`);
    expect(run.baseBranch).toBe('origin/main');
    expect(run.diffStat).toBeUndefined();
    expect(run.pullRequestUrl).toBeUndefined();
    expect(store.readEvents(id).some((event) => event.type === 'note'
      && String(event.message).startsWith(`PR #7 merged — continuing on a fresh branch ${BRANCH}-followup off origin/main`))).toBe(true);
    expect(run.prRefs?.some((ref) => ref.number === 7 && ref.origin === 'created')).toBe(true);
    await settled(id);
  });

  it('open PR: the task keeps its branch and prompt', async () => {
    const { id, worktree } = settledTask();
    manager!.prEndLookup = lookup('OPEN');

    expect(manager!.continueRun(id, { text: 'one more fix' })).toEqual({ ok: true });
    await expect.poll(() => captured.specs.length, { timeout: 15_000 }).toBe(1);
    expect(captured.specs[0]!.userPrompt).toBe('one more fix');
    expect(git(worktree, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(store.getRun(id)?.branch).toBe(BRANCH);
    expect(store.getRun(id)?.pullRequestUrl).toBe(PR_URL);
    await settled(id);
  });

  it('merged PR with uncommitted changes: stops before the agent, losing nothing', async () => {
    const { id, worktree } = settledTask();
    squashMergeOnRemote();
    writeFileSync(join(worktree, 'feature.txt'), 'uncommitted\n');
    manager!.prEndLookup = lookup('MERGED');

    expect(manager!.continueRun(id, { text: 'one more fix' })).toEqual({ ok: true });
    await expect.poll(() => store.getRun(id)?.status, { timeout: 15_000 }).toBe('failed');
    expect(store.getRun(id)?.error).toContain('uncommitted changes');
    expect(captured.specs).toHaveLength(0);
    expect(readFileSync(join(worktree, 'feature.txt'), 'utf8')).toBe('uncommitted\n');
    expect(git(worktree, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(store.getRun(id)?.branch).toBe(BRANCH);
    // The session survives, so a later Continue still resumes it.
    expect(store.getRun(id)?.steps.some((step) => step.sessionId === 'sess-1')).toBe(true);
  });

  it('closed, unmerged PR: the task keeps its branch', async () => {
    const { id, worktree } = settledTask();
    manager!.prEndLookup = lookup('CLOSED');

    expect(manager!.continueRun(id, { text: 'one more fix' })).toEqual({ ok: true });
    await expect.poll(() => captured.specs.length, { timeout: 15_000 }).toBe(1);
    expect(captured.specs[0]!.userPrompt).toBe('one more fix');
    expect(git(worktree, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(store.getRun(id)?.pullRequestUrl).toBe(PR_URL);
    await settled(id);
  });

  const skips: Array<[string, Parameters<RunStore['updateRun']>[1]]> = [
    ['a dispatched child', { dispatch: { rootRunId: 'root-run', parentRunId: 'root-run' } }],
    // Defensive guard, not a real path today: `startRun` never makes a worktree task read-only.
    ['a read-only task', { readOnly: true }],
    ['a PR-checkout workflow', { workflowDef: { name: 'review-pr', source: 'built-in', steps: [{ id: 'work', name: 'work', prompt: '{{task}}' }] } }],
  ];
  it.each(skips)('merged PR on %s: never looked up, branch unchanged', async (_label, extra) => {
    const { id, worktree } = settledTask(extra);
    squashMergeOnRemote();
    manager!.prEndLookup = lookup('MERGED');

    expect(manager!.continueRun(id, { text: 'one more fix' })).toEqual({ ok: true });
    // The Continue step has run (or failed) past the refork point before anything is asserted.
    await expect.poll(() => store.getRun(id)?.steps.find((step) => step.id === 'continue-1')?.status, { timeout: 15_000 })
      .toSatisfy((status) => ['done', 'failed', 'waiting'].includes(String(status)));
    await settled(id);
    expect(lookups).toBe(0);
    expect(git(worktree, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    expect(store.getRun(id)?.branch).toBe(BRANCH);
  });

  it('merged PR on an in-place task: never looked up, the repository stays on its branch', async () => {
    const record = store.createRun({
      title: 't', workflow: 'legacy', task: 'do the thing', runner: 'claude',
      steps: [{ id: 'work', name: 'work', kind: 'agent' as const }],
    });
    git(repoRoot, 'checkout', '-q', '-b', BRANCH);
    prHead = commit(repoRoot, 'feature.txt', 'feature\n');
    git(repoRoot, 'push', '-q', 'origin', BRANCH);
    squashMergeOnRemote();
    store.updateRun(record.id, {
      status: 'review', finishedAt: new Date().toISOString(), worktree: false,
      branch: BRANCH, baseBranch: git(repoRoot, 'rev-parse', 'main'), pullRequestUrl: PR_URL,
    });
    store.updateStep(record.id, 'work', { status: 'done', sessionId: 'sess-1', backend: 'claude' });
    manager!.prEndLookup = lookup('MERGED');

    expect(manager!.continueRun(record.id, { text: 'one more fix' })).toEqual({ ok: true });
    await expect.poll(() => captured.specs.length, { timeout: 15_000 }).toBe(1);
    expect(captured.specs[0]!.cwd).toBe(repoRoot);
    expect(lookups).toBe(0);
    expect(git(repoRoot, 'symbolic-ref', '--short', 'HEAD')).toBe(BRANCH);
    await settled(record.id);
  });
});
