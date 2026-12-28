import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore, type RunRecord } from '../runs/store.ts';
import { mergeWriteWorkspaceConfig } from '../workspace/config.ts';
import { graphIssues, graphToSteps, type WorkflowGraph } from './graph.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

/**
 * "When a task finishes" (spec 2026-12-11-chat-first-task-view §3): a `gate.human` whose approve
 * leads to `github.draft-pr` asks under `stop` (the default), and opens the PR itself under
 * `draft-pr` / `pr`. Real RunManager, `CEZ_DRY_RUN=1` GitHub fakes.
 */
describe('task finish default at the PR gate', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let savedDryRun: string | undefined;

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-task-finish-'));
    savedDryRun = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    writeFileSync(join(repoRoot, '.gitignore'), '.ai/\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    await mergeWriteWorkspaceConfig((config) => { delete (config.resources as Record<string, unknown>).taskFinishDefault; });
  });

  afterEach(async () => {
    manager.dispose();
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    await mergeWriteWorkspaceConfig((config) => { delete (config.resources as Record<string, unknown>).taskFinishDefault; });
  });

  const projectFinish = (value: string) => {
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ taskFinish: value }));
  };
  const workspaceFinish = (value: 'stop' | 'draft-pr' | 'pr') =>
    mergeWriteWorkspaceConfig((config) => { config.resources.taskFinishDefault = value; });

  const def = (graph: WorkflowGraph): WorkflowDef => {
    expect(graphIssues(graph)).toEqual([]);
    return { name: 'graph', source: 'file', steps: graphToSteps(graph), graph };
  };

  async function until(id: string, pred: (r: RunRecord) => boolean, ms = 20_000): Promise<RunRecord> {
    const deadline = Date.now() + ms;
    for (;;) {
      const r = store.getRun(id);
      if (r && pred(r)) return r;
      if (Date.now() > deadline) throw new Error(`timed out; status=${r?.status} steps=${JSON.stringify(r?.steps.map((s) => [s.id, s.status]))}`);
      await new Promise((res) => setTimeout(res, 100));
    }
  }
  const terminal = (r: RunRecord) => ['done', 'review', 'failed', 'cancelled'].includes(r.status);
  const parkedAt = (node: string) => (r: RunRecord) =>
    r.status === 'waiting' && r.steps.find((s) => s.id === node)?.status === 'waiting';
  const events = (id: string) => readFileSync(join(repoRoot, '.ai/cezar/runs', `${id}.ndjson`), 'utf8');

  // The shape of the built-in templates: work, then "Open a PR?", then the PR node.
  const PR_GATE: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'work', type: 'check', command: 'echo two > b.txt' },
      { id: 'gate', type: 'gate.human', name: 'Your review', message: 'Open a PR for {{task}}?' },
      { id: 'pr', type: 'github.draft-pr' },
      { id: 'ok', type: 'end', status: 'success' },
      { id: 'no', type: 'end', status: 'success' },
    ],
    edges: [
      { from: 'start', to: 'work' },
      { from: 'work', to: 'gate' },
      { from: 'gate.approve', to: 'pr' },
      { from: 'gate.reject', to: 'no' },
      { from: 'pr.created', to: 'ok' },
    ],
  };

  it('default (no setting anywhere): the gate still asks and nothing is pushed', async () => {
    const id = manager.startRun(def(PR_GATE), { task: 'x', worktree: true }).id;
    const parked = await until(id, parkedAt('gate'));
    expect(parked.attentionRequest?.questions?.[0]?.options?.map((o) => o.label)).toEqual(['Approve', 'Approve, open a full PR', 'Reject']);
    expect(parked.pullRequestUrl).toBeUndefined();
    expect(parked.steps.find((s) => s.id === 'pr')?.status).toBe('pending');
    manager.cancel(id);
    await until(id, terminal);
  }, 40_000);

  it('an explicit project "stop" wins over a workspace "pr": the gate asks', async () => {
    await workspaceFinish('pr');
    projectFinish('stop');
    const id = manager.startRun(def(PR_GATE), { task: 'x', worktree: true }).id;
    const parked = await until(id, parkedAt('gate'));
    expect(parked.pullRequestUrl).toBeUndefined();
    manager.cancel(id);
    await until(id, terminal);
  }, 40_000);

  it('project "draft-pr": skips the question and opens a draft PR', async () => {
    projectFinish('draft-pr');
    const final = await until(manager.startRun(def(PR_GATE), { task: 'x', worktree: true }).id, terminal, 30_000);
    expect(final.status).not.toBe('failed');
    expect(final.attentionRequest).toBeUndefined();
    expect(final.pullRequestUrl).toMatch(/\/pull\/\d+/);
    expect(final.steps.map((s) => [s.id, s.status])).toEqual([['work', 'done'], ['gate', 'done'], ['pr', 'done']]);
    expect(final.graphState?.outputs?.gate).toEqual({ comment: 'auto: draft-pr' });
    const log = events(final.id);
    expect(log).toContain('open a draft PR');
    expect(log).not.toContain('PR (ready for review)');
  }, 40_000);

  it('workspace default "pr": skips the question and opens a ready PR', async () => {
    await workspaceFinish('pr');
    const final = await until(manager.startRun(def(PR_GATE), { task: 'x', worktree: true }).id, terminal, 30_000);
    expect(final.status).not.toBe('failed');
    expect(final.pullRequestUrl).toMatch(/\/pull\/\d+/);
    expect(final.graphState?.outputs?.gate).toEqual({ comment: 'auto: pr', pr: 'ready' });
    expect(events(final.id)).toContain('PR (ready for review)');
  }, 40_000);

  it('a gate whose approve does not lead to a PR node asks under every value', async () => {
    projectFinish('pr');
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'gate', type: 'gate.human', message: 'Ship?' },
        { id: 'yes', type: 'check', command: 'true' },
      ],
      edges: [
        { from: 'start', to: 'gate' },
        { from: 'gate.approve', to: 'yes' },
      ],
    };
    const id = manager.startRun(def(graph), { task: 'x', worktree: true }).id;
    await until(id, parkedAt('gate'));
    manager.cancel(id);
    await until(id, terminal);
  }, 40_000);
});
