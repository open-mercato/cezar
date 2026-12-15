import { execFile, type SpawnOptions } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { childSettleReport } from '../dispatch/engine.ts';
import { taskAttention } from '../managers/snapshot.ts';
import { RunStore, type RunRecord } from '../runs/store.ts';
import { graphIssues, graphRailSteps, graphToSteps, type WorkflowGraph } from './graph.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';
import { QUICK_TASK_WORKFLOW, type WorkflowDef } from './types.ts';

// These graph fixtures compare exact check output, including numeric branch inputs.
// Keep the real Bash commands/stdio, but isolate them from the developer's login
// profile (which can print warnings or change cwd). Production retains -lc semantics.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (file: string, args: readonly string[], options?: SpawnOptions) => actual.spawn(
      file,
      file === 'bash' && args[0] === '-lc' ? ['--noprofile', '--norc', ...args] : args,
      options ?? {},
    ),
  };
});

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

/**
 * Phase-1c nodes end to end (spec 2026-09-30-workflow-node-editor): nodes cezar runs itself,
 * with a real RunManager, the bundled mock agent and `CEZ_DRY_RUN=1` GitHub fakes.
 */
describe('graph system nodes', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let savedDryRun: string | undefined;

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-graph-sys-'));
    savedDryRun = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    // A real repo gets `.ai/cezar/.gitignore` from `ensureDataGitignore`; this bare one must not
    // let `git.commit` sweep cezar's own run state into the branch.
    writeFileSync(join(repoRoot, '.gitignore'), '.ai/\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    manager.dispose();
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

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

  const GATE: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'gate', type: 'gate.human', message: 'Ship {{task}}?' },
      { id: 'yes', type: 'check', command: 'echo "approved: {{nodes.gate.comment}}" > gate.txt' },
      { id: 'no', type: 'check', command: 'echo "rejected: {{nodes.gate.comment}}" > gate.txt' },
    ],
    edges: [
      { from: 'start', to: 'gate' },
      { from: 'gate.approve', to: 'yes' },
      { from: 'gate.reject', to: 'no' },
    ],
  };

  it('a human gate parks the run (waiting, askParked), shows an ask card, and approves on "Approve"', async () => {
    const id = manager.startRun(def(GATE), { task: 'the fix', worktree: false }).id;
    const parked = await until(id, parkedAt('gate'));
    expect(parked.askParked).toBe(true);
    const events = readFileSync(join(repoRoot, '.ai/cezar/runs', `${id}.ndjson`), 'utf8');
    expect(events).toContain('"ask.requested"');
    expect(events).toContain('Ship the fix?');

    expect(manager.sendMessage(id, [{ type: 'text', text: 'Approve' }])).toBe(true);
    const final = await until(id, terminal);
    expect(final.status).not.toBe('failed');
    expect(readFileSync(join(repoRoot, 'gate.txt'), 'utf8')).toBe('approved: Approve\n');
    expect(final.steps.map((s) => [s.id, s.status])).toEqual([
      ['gate', 'done'],
      ['yes', 'done'],
      ['no', 'pending'],
    ]);
  }, 30_000);

  it('a click on the card ("<header>: Approve") approves — the card framing is not the answer', async () => {
    const named: WorkflowGraph = { ...GATE, nodes: GATE.nodes.map((n) => (n.id === 'gate' ? { ...n, name: 'Release gate' } : n)) };
    const id = manager.startRun(def(named), { task: 'x', worktree: false }).id;
    await until(id, parkedAt('gate'));
    manager.sendMessage(id, [{ type: 'text', text: 'Release gate: Approve' }]);
    await until(id, terminal);
    expect(readFileSync(join(repoRoot, 'gate.txt'), 'utf8')).toBe('approved: Approve\n');
  }, 30_000);

  it.each(['Reject — tests are flaky', 'Request changes', "Don't open a PR"])('%s takes the reject path and supplies the comment', async (reply) => {
    const id = manager.startRun(def(GATE), { task: 'x', worktree: false }).id;
    await until(id, parkedAt('gate'));
    manager.sendMessage(id, [{ type: 'text', text: `Approval: ${reply}` }]);
    await until(id, terminal);
    expect(readFileSync(join(repoRoot, 'gate.txt'), 'utf8')).toBe(`rejected: ${reply}\n`);
  }, 30_000);

  it('takes the reject path when the apply turn declines the reply', async () => {
    const id = manager.startRun(def(GATE), { task: 'x', worktree: true }).id;
    await until(id, parkedAt('gate'));
    const reply = 'Leave it for tomorrow. mock:verdict=declined';
    expect(manager.sendMessage(id, [{ type: 'text', text: reply }])).toBe(true);
    const final = await until(id, terminal);
    expect(final.steps.find((s) => s.id === 'yes')?.status).toBe('pending');
    expect(final.steps.find((s) => s.id === 'no')?.status).toBe('done');
  }, 30_000);

  it('applies a typed reply with no worker session on Codex instead of refusing its tool grant (#2330)', async () => {
    const id = manager.startRun(def(GATE), { task: 'x', worktree: true, runner: 'codex' }).id;
    await until(id, parkedAt('gate'));
    expect(manager.sendMessage(id, [{ type: 'text', text: 'Leave it for tomorrow. mock:verdict=declined' }])).toBe(true);
    const final = await until(id, terminal);
    expect(final.steps.find((s) => s.id === 'gate')?.error ?? '').not.toMatch(/tool|restrict/i);
    expect(final.steps.find((s) => s.id === 'no')?.status).toBe('done');
  }, 30_000);

  it('asks again when instructions cannot be applied, then resumes the same gate on approval', async () => {
    const id = manager.startRun(def(GATE), { task: 'x', worktree: true }).id;
    const original = (await until(id, parkedAt('gate'))).attentionRequest?.requestId;
    expect(manager.sendMessage(id, [{ type: 'text', text: 'Rebase first. mock:verdict=blocked' }])).toBe(true);
    const parked = await until(id, (r) => terminal(r) || (parkedAt('gate')(r) && r.attentionRequest?.requestId !== original));
    expect(parked.status).toBe('waiting');
    expect(parked.error).toBeUndefined();
    expect(parked.attentionRequest?.questions[0]?.question).toContain('the agent reported a blocker');
    expect(parked.steps.find((s) => s.id === 'yes')?.status).toBe('pending');

    expect(manager.sendMessage(id, [{ type: 'text', text: 'Approval: Approve' }])).toBe(true);
    const final = await until(id, terminal);
    expect(final.status).toMatch(/^(done|review)$/);
    expect(final.steps.find((s) => s.id === 'yes')?.status).toBe('done');
  }, 30_000);

  it('dispatched gate Finish reports success with webhooks unset', async () => {
    vi.stubEnv('CEZ_WEBHOOKS', undefined);
    const id = manager.startRun(def(GATE), {
      task: 'x', worktree: false,
      dispatch: { rootRunId: 'root-test', parentRunId: 'root-test' },
    }).id;
    const parked = await until(id, parkedAt('gate'));
    expect(parked.attentionRequest?.questions[0]?.question).toBe('Ship x?');
    expect(manager.finish(id)).toBe(true);
    const finished = await until(id, terminal);
    expect(['done', 'review']).toContain(finished.status);
    expect(childSettleReport(finished).report.status).toBe('done');
    expect(finished.dispatch?.pendingAsk).toBeUndefined();
  }, 30_000);

  it('Finish at a gate settles the run without running what follows; cancel cancels it', async () => {
    const a = manager.startRun(def(GATE), { task: 'x', worktree: false }).id;
    await until(a, parkedAt('gate'));
    expect(manager.finish(a)).toBe(true);
    const finished = await until(a, terminal);
    expect(['done', 'review']).toContain(finished.status);
    expect(existsSync(join(repoRoot, 'gate.txt'))).toBe(false);

    const b = manager.startRun(def(GATE), { task: 'x', worktree: false }).id;
    await until(b, parkedAt('gate'));
    expect(manager.cancel(b)).toBe(true);
    expect((await until(b, terminal)).status).toBe('cancelled');
  }, 30_000);

  it('a parked gate gives its maxParallel slot back — another task runs meanwhile', async () => {
    manager.dispose();
    manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 1 } }) });
    const gated = manager.startRun(def(GATE), { task: 'x', worktree: true }).id;
    await until(gated, parkedAt('gate'));
    // The mock marker rides in the TASK, not a custom prompt: a `quick-task` snapshot that differs
    // from the catalog's is swapped for the built-in at dequeue (#1078), which dropped a
    // `{{task}} mock:done` prompt and left this run parked `waiting` instead of done.
    const other = manager.startRun(QUICK_TASK_WORKFLOW, { task: 'meanwhile mock:done', worktree: true }).id;
    expect(terminal(await until(other, terminal))).toBe(true);
    expect(store.getRun(gated)?.status).toBe('waiting');
    manager.cancel(gated);
    await until(gated, terminal);
  }, 40_000);

  it('a gate survives a restart: the walk resumes AT the gate, with earlier outputs kept', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'first', type: 'check', command: 'echo first-output' },
        { id: 'gate', type: 'gate.human', message: 'Ship?' },
        { id: 'after', type: 'check', command: 'echo "{{nodes.first.output}} / {{nodes.gate.comment}}" > resumed.txt' },
      ],
      edges: [
        { from: 'start', to: 'first' },
        { from: 'first', to: 'gate' },
        { from: 'gate.approve', to: 'after' },
      ],
    }
    const id = manager.startRun(def(graph), { task: 'x', worktree: false }).id;
    await until(id, parkedAt('gate'));
    expect(store.getRun(id)?.graphState?.cursor).toBe('gate');

    // The process goes away with the run parked at the gate…
    manager.dispose();
    store.flush();
    store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
    manager = new RunManager(store, repoRoot);
    await manager.recover();

    // …and comes back parked at the SAME gate, not failed, and without re-running `first`.
    const back = await until(id, parkedAt('gate'));
    expect(back.steps.find((s) => s.id === 'first')?.iterations).toBe(1);
    manager.sendMessage(id, [{ type: 'text', text: 'Approve' }]);
    const final = await until(id, terminal);
    expect(final.status).not.toBe('failed');
    expect(readFileSync(join(repoRoot, 'resumed.txt'), 'utf8')).toBe('first-output / Approve\n');
  }, 40_000);

  it('a restart mid-agent resumes the walk, so the later check still runs (#2001)', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'work', type: 'agent', prompt: '{{task}} mock:done' },
        { id: 'verify', type: 'check', command: 'echo verified > verify.txt' },
      ],
      edges: [
        { from: 'start', to: 'work' },
        { from: 'work.done', to: 'verify' },
      ],
    };
    const { id } = store.createRun({ title: 't', workflow: 'graph', task: 'x', steps: graphToSteps(graph).map((st) => ({ id: st.id, name: st.name ?? st.id, kind: st.command ? 'check' : 'agent' })) });
    store.updateRun(id, {
      workflowDef: def(graph),
      status: 'running',
      startedAt: new Date().toISOString(),
      currentStepId: 'work',
      graphState: { loops: {}, taken: [], cursor: 'work', outputs: {} },
    });
    store.updateStep(id, 'work', { status: 'running', sessionId: 'sess-1', backend: 'claude' });

    manager.dispose();
    store.flush();
    store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
    manager = new RunManager(store, repoRoot);
    await manager.recover();

    const final = await until(id, terminal);
    expect(final.status).not.toBe('failed');
    expect(final.steps.find((st) => st.id === 'verify')?.status).toBe('done');
  }, 40_000);

  it('ask-user feeds the answer into later nodes', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'ask', type: 'ask-user', question: 'Which library?', options: ['date-fns', 'luxon'] },
        { id: 'use', type: 'check', command: 'echo "{{nodes.ask.answer}}" > answer.txt' },
      ],
      edges: [
        { from: 'start', to: 'ask' },
        { from: 'ask', to: 'use' },
      ],
    };
    const id = manager.startRun(def(graph), { task: 'x', worktree: false }).id;
    await until(id, parkedAt('ask'));
    manager.sendMessage(id, [{ type: 'text', text: 'luxon' }]);
    await until(id, terminal);
    expect(readFileSync(join(repoRoot, 'answer.txt'), 'utf8')).toBe('luxon\n');
  }, 30_000);

  it('a manager hears about each gate and ask-user node once, through the real parks', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'ask', type: 'ask-user', question: 'Which library?', options: ['date-fns', 'luxon'] },
        { id: 'gate', type: 'gate.human', message: 'Ship?' },
        { id: 'done', type: 'check', command: 'true' },
      ],
      edges: [
        { from: 'start', to: 'ask' },
        { from: 'ask', to: 'gate' },
        { from: 'gate.approve', to: 'done' },
      ],
    };
    const id = manager.startRun(def(graph), { task: 'x', worktree: false }).id;
    const asked = taskAttention('p', [await until(id, parkedAt('ask'))], Date.now());
    expect(asked).toMatchObject([{ kind: 'task-needs-you', runId: id, detail: 'Which library?' }]);
    expect(taskAttention('p', [store.getRun(id)!], Date.now())[0]?.key).toBe(asked[0]?.key);

    manager.sendMessage(id, [{ type: 'text', text: 'luxon' }]);
    const gated = taskAttention('p', [await until(id, parkedAt('gate'))], Date.now());
    expect(gated).toMatchObject([{ kind: 'task-needs-you', runId: id }]);
    expect(gated[0]?.key).not.toBe(asked[0]?.key);

    manager.sendMessage(id, [{ type: 'text', text: 'Approve' }]);
    await until(id, terminal);
  }, 30_000);

  it('git.commit commits the agent work with the rendered message, then reports nothing', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'artifact', type: 'check', command: 'echo verification-residue > check-output.txt' },
        { id: 'work', type: 'agent', prompt: '{{task}}' },
        { id: 'commit', type: 'git.commit', message: 'feat: {{task}}' },
        { id: 'again', type: 'git.commit', message: 'nothing left' },
        { id: 'log', type: 'check', command: 'echo "{{nodes.commit.sha}}" > sha.txt' },
      ],
      edges: [
        { from: 'start', to: 'artifact' },
        { from: 'artifact', to: 'work' },
        { from: 'work', to: 'commit' },
        { from: 'commit.done', to: 'again' },
        { from: 'again.nothing', to: 'log' },
      ],
    };
    const id = manager.startRun(def(graph), { task: 'add notes mock:done', worktree: true }).id;
    const final = await until(id, terminal);
    expect(final.status).not.toBe('failed');
    const { stdout } = await run('git', ['log', '-1', '--format=%H %s'], { cwd: final.worktreePath });
    expect(stdout.trim()).toBe(`${readFileSync(join(final.worktreePath!, 'sha.txt'), 'utf8').trim()} feat: add notes mock:done`);
    expect(readFileSync(join(final.worktreePath!, 'check-output.txt'), 'utf8')).toBe('verification-residue\n');
    const { stdout: committedFiles } = await run('git', ['show', '--format=', '--name-only', 'HEAD'], { cwd: final.worktreePath });
    expect(committedFiles).not.toContain('check-output.txt');
  }, 30_000);

  it('draft PR → PR comment → wait for CI, faked under CEZ_DRY_RUN', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'work', type: 'agent', prompt: '{{task}}' },
        { id: 'pr', type: 'github.draft-pr', title: 'Graph PR for {{task}}' },
        { id: 'comment', type: 'github.pr-comment', body: 'Opened {{nodes.pr.url}}' },
        { id: 'ci', type: 'github.wait-ci', timeoutMs: 60_000, pollMs: 10_000 },
        { id: 'ok', type: 'end', status: 'success' },
      ],
      edges: [
        { from: 'start', to: 'work' },
        { from: 'work', to: 'pr' },
        { from: 'pr.created', to: 'comment' },
        { from: 'comment', to: 'ci' },
        { from: 'ci.green', to: 'ok' },
      ],
    };
    const id = manager.startRun(def(graph), { task: 'ship it', worktree: true }).id;
    const final = await until(id, terminal, 30_000);
    expect(final.status).not.toBe('failed');
    expect(final.pullRequestUrl).toBe('https://github.com/open-mercato/demo/pull/777');
    expect(final.steps.map((s) => [s.id, s.status])).toEqual([
      ['work', 'done'],
      ['pr', 'done'],
      ['comment', 'done'],
      ['ci', 'done'],
    ]);
  }, 40_000);

  it('wait-ci with no PR takes failed, not red; the rail lists system nodes as check rows', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'ci', type: 'github.wait-ci', timeoutMs: 60_000, pollMs: 10_000 },
        { id: 'fixer', type: 'check', command: 'true' },
        { id: 'fallback', type: 'check', command: 'true' },
      ],
      edges: [
        { from: 'start', to: 'ci' },
        // `red` is CI that failed — the fixer's branch. No PR must not look like it.
        { from: 'ci.red', to: 'fixer' },
        { from: 'ci.failed', to: 'fallback' },
      ],
    };
    expect(graphRailSteps(graph)).toEqual([
      { id: 'ci', name: 'Wait for CI', kind: 'check' },
      { id: 'fixer', name: 'fixer', kind: 'check' },
      { id: 'fallback', name: 'fallback', kind: 'check' },
    ]);
    const final = await until(manager.startRun(def(graph), { task: 'x', worktree: false }).id, terminal);
    expect(final.steps.map((s) => [s.id, s.status])).toEqual([
      ['ci', 'failed'],
      ['fixer', 'pending'],
      ['fallback', 'done'],
    ]);
  }, 30_000);

  it('a dispatch a loop comes back through sends a NEW child each round', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'sub', type: 'dispatch', prompt: 'round work mock:done' },
        // Fails the first time through, passes the second.
        { id: 'gate', type: 'check', command: 'test -f seen.txt || { touch seen.txt; exit 1; }' },
        { id: 'again', type: 'loop', max: 2 },
      ],
      edges: [
        { from: 'start', to: 'sub' },
        { from: 'sub.done', to: 'gate' },
        { from: 'gate.fail', to: 'again' },
        { from: 'again.repeat', to: 'sub' },
      ],
    };
    const id = manager.startRun(def(graph), { task: 'x', worktree: false }).id;
    const final = await until(id, terminal, 60_000);
    expect(final.status).not.toBe('failed');
    const children = store.listRuns().filter((r) => r.dispatch?.parentRunId === id);
    expect(children).toHaveLength(2);
    // The node reports the round that just ran, not the first one.
    const latest = [...children].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[1];
    expect(final.graphState?.outputs?.sub?.runId).toBe(latest?.id);
  }, 70_000);

  it.each([undefined, false])('graph dispatch waits for its child even with agent dispatchAuthorized=%s (#2382)', async (dispatchAuthorized) => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'sub', type: 'dispatch', name: 'Write the docs', prompt: 'write docs for {{task}} mock:done' },
        { id: 'after', type: 'check', command: 'echo "{{nodes.sub.status}}" > child.txt' },
      ],
      edges: [
        { from: 'start', to: 'sub' },
        { from: 'sub.done', to: 'after' },
      ],
    };
    const id = manager.startRun(def(graph), { task: 'x', worktree: false, dispatchAuthorized }).id;
    const final = await until(id, terminal, 40_000);
    expect(final.status).not.toBe('failed');
    const status = readFileSync(join(repoRoot, 'child.txt'), 'utf8').trim();
    expect(['done', 'review']).toContain(status);
    const children = store.listRuns().filter((r) => r.dispatch?.parentRunId === id);
    expect(children).toHaveLength(1);
    if (dispatchAuthorized === false) expect(children[0]?.dispatchAuthorized).toBe(false);
  }, 50_000);

  const FORK: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'made', type: 'check', command: 'echo implemented > made.txt' },
      { id: 'council', type: 'fork', branches: 2 },
      { id: 'correctness', type: 'agent', name: 'Correctness', prompt: 'review A mock:done', review: true },
      { id: 'tests', type: 'agent', prompt: 'review B mock:done' },
      { id: 'meet', type: 'join', wait: 'all' },
      { id: 'after', type: 'check', command: 'echo "{{nodes.correctness.status}}+{{nodes.tests.status}}+{{nodes.meet.succeeded}}" > fan.txt' },
    ],
    edges: [
      { from: 'start', to: 'made' },
      { from: 'made.pass', to: 'council' },
      { from: 'council.1', to: 'correctness' },
      { from: 'council.2', to: 'tests' },
      { from: 'correctness.done', to: 'meet' },
      { from: 'tests.done', to: 'meet' },
      { from: 'meet.done', to: 'after' },
    ],
  };

  it('fork runs each branch agent as a subtask, the join waits for all of them', async () => {
    const id = manager.startRun(def(FORK), { task: 'x', worktree: true }).id;
    const final = await until(id, terminal, 60_000);
    expect(final.status).not.toBe('failed');
    const [a, b, n] = readFileSync(join(final.worktreePath as string, 'fan.txt'), 'utf8').trim().split('+');
    expect(['done', 'review']).toContain(a);
    expect(['done', 'review']).toContain(b);
    expect(n).toBe('2');
    const children = store.listRuns().filter((r) => r.dispatch?.parentRunId === id);
    expect(children.map((c) => c.title).sort()).toEqual(['Correctness', 'tests']);
    // Only the branch marked `review` runs as a reviewer of this task's branch.
    expect(children.find((c) => c.title === 'Correctness')?.dispatch).toMatchObject({ kind: 'review', reviewOf: [final.branch] });
    expect(children.find((c) => c.title === 'tests')?.dispatch?.kind).toBeUndefined();
    // Each branch agent is its own row on the rail, and the walk records both paths.
    expect(final.steps.find((s) => s.id === 'correctness')?.status).toBe('done');
    expect(final.graphState?.taken).toEqual(expect.arrayContaining(['council.1->correctness', 'correctness.done->meet', 'meet.done->after']));
    expect(final.graphState?.outputs?.correctness?.runId).toBe(children.find((c) => c.title === 'Correctness')?.id);
  }, 70_000);

  it('a verdict agent after a fork routes its verdict instead of parking as a monitor (#2289)', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'council', type: 'fork', branches: 1 },
        { id: 'review', type: 'agent', prompt: 'review mock:done', review: true },
        { id: 'meet', type: 'join', wait: 'all' },
        { id: 'judge', type: 'agent', prompt: 'judge mock:verdict=ship', verdicts: ['ship', 'fix'] },
        { id: 'mark', type: 'check', command: 'echo "{{nodes.judge.verdict}}" > verdict.txt' },
      ],
      edges: [
        { from: 'start', to: 'council' },
        { from: 'council.1', to: 'review' },
        { from: 'review.done', to: 'meet' },
        { from: 'meet.done', to: 'judge' },
        { from: 'judge.ship', to: 'mark' },
      ],
    };
    const id = manager.startRun(def(graph), { task: 'x', worktree: false }).id;
    const final = await until(id, terminal, 60_000);
    expect(final.monitoringWakeAt).toBeUndefined();
    expect(readFileSync(join(repoRoot, 'verdict.txt'), 'utf8').trim()).toBe('ship');
  }, 70_000);

  it("fork commits the task's work first, so the branches fork from it", async () => {
    const id = manager.startRun(def(FORK), { task: 'x', worktree: true }).id;
    const final = await until(id, terminal, 60_000);
    const { stdout } = await run('git', ['log', '--format=%s', final.branch as string], { cwd: repoRoot });
    expect(stdout).toContain('cezar autosave (pre-dispatch)');
    // The child's worktree starts from the task branch as it stood at the fork.
    const child = store.listRuns().find((r) => r.dispatch?.parentRunId === id);
    const shown = await run('git', ['show', `${child?.branch}:made.txt`], { cwd: repoRoot });
    expect(shown.stdout.trim()).toBe('implemented');
  }, 70_000);

  it('a restart between two fork dispatches resumes the still-missing branch, never the one already spawned (#1322)', async () => {
    const id = manager.startRun(def(FORK), { task: 'x', worktree: true }).id;
    const final = await until(id, terminal, 60_000);
    expect(final.status).not.toBe('failed');
    const before = store.listRuns().filter((r) => r.dispatch?.parentRunId === id);
    expect(before).toHaveLength(2);
    const correctness = before.find((c) => c.title === 'Correctness')!;
    const tests = before.find((c) => c.title === 'tests')!;

    // Roll the parent back to the exact crash window the fix closes: `correctness` was
    // dispatched and its own output recorded, but cezar died before the fork's AGGREGATE
    // `runIds` output (which used to persist only once, after the whole dispatch loop) ever
    // saw the second branch — so `tests` never happened at all.
    store.deleteRun(tests.id);
    const { tests: _droppedTestsOutput, ...keptOutputs } = final.graphState?.outputs ?? {};
    store.updateRun(id, {
      status: 'running',
      currentStepId: 'council',
      graphState: {
        loops: final.graphState?.loops ?? {},
        taken: final.graphState?.taken ?? [],
        cursor: 'council',
        outputs: { ...keptOutputs, council: { runIds: correctness.id } },
      },
    });
    store.updateStep(id, 'correctness', { status: 'running' });
    store.updateStep(id, 'tests', { status: 'pending' });
    store.updateStep(id, 'meet', { status: 'pending' });
    store.updateStep(id, 'after', { status: 'pending' });

    manager.dispose();
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    const resumed = await until(id, terminal, 60_000);
    expect(resumed.status).not.toBe('failed');

    const after = store.listRuns().filter((r) => r.dispatch?.parentRunId === id);
    // Exactly one new child — for `tests`, the branch that truly never ran. `correctness`'s
    // original child is reused, not re-dispatched into a costly duplicate.
    expect(after).toHaveLength(2);
    expect(after.find((c) => c.id === correctness.id)).toBeDefined();
    expect(after.find((c) => c.title === 'tests' && c.id !== tests.id)).toBeDefined();
  }, 70_000);

  it('a restart right after a fork\'s first branch is refused does not re-dispatch it (#1322)', async () => {
    const id = manager.startRun(def(FORK), { task: 'x', worktree: true }).id;
    const final = await until(id, terminal, 60_000);
    expect(final.status).not.toBe('failed');
    const before = store.listRuns().filter((r) => r.dispatch?.parentRunId === id);
    before.forEach((c) => store.deleteRun(c.id));

    // Roll the parent back to right after branch 0 ("correctness") was refused at dispatch and
    // nothing else was ever attempted — `dispatchedIds` is `['']`, which joins to the empty
    // string. A falsy check on that persisted string must not read as "nothing recorded yet",
    // or resume re-dispatches the refused branch instead of only the untouched one.
    store.updateRun(id, {
      status: 'running',
      currentStepId: 'council',
      graphState: {
        loops: final.graphState?.loops ?? {},
        taken: final.graphState?.taken ?? [],
        cursor: 'council',
        outputs: { council: { runIds: '' } },
      },
    });
    store.updateStep(id, 'correctness', { status: 'failed', error: 'refused' });
    store.updateStep(id, 'tests', { status: 'pending' });
    store.updateStep(id, 'meet', { status: 'pending' });
    store.updateStep(id, 'after', { status: 'pending' });

    manager.dispose();
    manager = new RunManager(store, repoRoot);
    await manager.recover();
    // `correctness` was already finalized as refused/failed before the crash, so the fork (and
    // the run with it) settles as failed once `tests` reports in — that part is correct
    // behavior, not what this test is about.
    await until(id, terminal, 60_000);

    const after = store.listRuns().filter((r) => r.dispatch?.parentRunId === id);
    // Exactly one new child — for `tests`. `correctness` stays refused; resuming must not spawn
    // a (costly) duplicate for the branch that was already finalized before the crash.
    expect(after).toHaveLength(1);
    expect(after[0]?.title).toBe('tests');
  }, 70_000);

  it('workflow runs another catalog workflow as a subtask', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'sub', type: 'workflow', workflow: 'quick-task', prompt: 'sub task mock:done' },
        { id: 'after', type: 'check', command: 'echo "{{nodes.sub.status}}" > sub.txt' },
      ],
      edges: [
        { from: 'start', to: 'sub' },
        { from: 'sub.done', to: 'after' },
      ],
    };
    const id = manager.startRun(def(graph), { task: 'x', worktree: false }).id;
    await until(id, terminal, 60_000);
    expect(['done', 'review']).toContain(readFileSync(join(repoRoot, 'sub.txt'), 'utf8').trim());
    const child = store.listRuns().find((r) => r.dispatch?.parentRunId === id);
    expect(child?.workflow).toBe('quick-task');
  }, 70_000);

  it('if branches on a node output and on the diff', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'measure', type: 'check', command: 'echo 42' },
        { id: 'big', type: 'if', condition: { kind: 'output', ref: 'measure.output', op: '>', value: 10 } },
        { id: 'touch', type: 'check', command: 'mkdir -p web && echo x > web/new.ts' },
        { id: 'web', type: 'if', condition: { kind: 'paths-changed', glob: 'web/**' } },
        { id: 'lines', type: 'if', condition: { kind: 'diff-files', op: '>=', value: 1 } },
        { id: 'yes', type: 'check', command: 'echo yes > if.txt' },
        { id: 'no', type: 'check', command: 'echo no > if.txt' },
      ],
      edges: [
        { from: 'start', to: 'measure' },
        { from: 'measure', to: 'big' },
        { from: 'big.true', to: 'touch' },
        { from: 'big.false', to: 'no' },
        { from: 'touch', to: 'web' },
        { from: 'web.true', to: 'lines' },
        { from: 'web.false', to: 'no' },
        { from: 'lines.true', to: 'yes' },
        { from: 'lines.false', to: 'no' },
      ],
    };
    const id = manager.startRun(def(graph), { task: 'x', worktree: true }).id;
    const final = await until(id, terminal, 30_000);
    const wt = final.worktreePath as string;
    expect(readFileSync(join(wt, 'if.txt'), 'utf8').trim()).toBe('yes');
    expect(final.graphState?.outputs?.web).toMatchObject({ result: 'true', value: 'web/new.ts' });
  }, 40_000);

  it('git.sync-base leaves a real conflict in progress and exits by conflict, with the files', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'mine', type: 'check', command: `echo task > a.txt && git ${GIT_ID.join(' ')} commit -qam task` },
        { id: 'theirs', type: 'check', command: `cd "${repoRoot}" && echo main > a.txt && git ${GIT_ID.join(' ')} commit -qam main` },
        { id: 'sync', type: 'git.sync-base' },
        { id: 'record', type: 'check', command: 'echo "{{nodes.sync.conflicts}}" > conflicts.txt && git status --porcelain | grep "^UU" > unmerged.txt' },
      ],
      edges: [
        { from: 'start', to: 'mine' },
        { from: 'mine', to: 'theirs' },
        { from: 'theirs', to: 'sync' },
        { from: 'sync.conflict', to: 'record' },
      ],
    };
    const final = await until(manager.startRun(def(graph), { task: 'x', worktree: true }).id, terminal, 30_000);
    const wt = final.worktreePath as string;
    expect(readFileSync(join(wt, 'conflicts.txt'), 'utf8').trim()).toBe('a.txt');
    expect(readFileSync(join(wt, 'unmerged.txt'), 'utf8')).toContain('a.txt');
  }, 40_000);

  it('push, PR update and issue comment run faked under CEZ_DRY_RUN', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        // Something to propose: a branch with nothing on it opens no PR.
        { id: 'work', type: 'check', command: 'echo two > b.txt' },
        { id: 'push', type: 'git.push' },
        { id: 'pr', type: 'github.draft-pr' },
        { id: 'update', type: 'github.pr-update', ready: true, addLabels: ['cezar'], reviewers: ['octocat'] },
        { id: 'issue', type: 'github.issue-comment', issue: 7, body: 'Fixed in {{nodes.pr.url}}' },
        { id: 'ok', type: 'end', status: 'success' },
      ],
      edges: [
        { from: 'start', to: 'work' },
        { from: 'work', to: 'push' },
        { from: 'push', to: 'pr' },
        { from: 'pr.created', to: 'update' },
        { from: 'update', to: 'issue' },
        { from: 'issue', to: 'ok' },
      ],
    };
    const final = await until(manager.startRun(def(graph), { task: 'x', worktree: true }).id, terminal, 30_000);
    expect(final.steps.map((st) => [st.id, st.status])).toEqual([
      ['work', 'done'],
      ['push', 'done'],
      ['pr', 'done'],
      ['update', 'done'],
      ['issue', 'done'],
    ]);
    expect(final.graphState?.outputs?.issue).toEqual({ issue: 7 });
  }, 40_000);

  it('draft-pr with no commits ahead of the base opens nothing and leaves by "nothing"', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'look', type: 'check', command: 'true' },
        { id: 'pr', type: 'github.draft-pr' },
        { id: 'opened', type: 'check', command: 'echo opened > opened.txt' },
        { id: 'quiet', type: 'end', name: 'Nothing', status: 'success' },
      ],
      edges: [
        { from: 'start', to: 'look' },
        { from: 'look', to: 'pr' },
        { from: 'pr.created', to: 'opened' },
        { from: 'pr.nothing', to: 'quiet' },
      ],
    };
    const final = await until(manager.startRun(def(graph), { task: 'review only', worktree: true }).id, terminal, 30_000);
    expect(final.status).not.toBe('failed');
    expect(final.pullRequestUrl).toBeUndefined();
    expect(final.prRefs ?? []).toEqual([]);
    expect(final.steps.map((st) => [st.id, st.status])).toEqual([
      ['look', 'done'],
      ['pr', 'done'],
      ['opened', 'pending'],
    ]);
    expect(readFileSync(join(repoRoot, '.ai/cezar/runs', `${final.id}.ndjson`), 'utf8')).toContain('no commits ahead of the base branch');
  }, 40_000);

  it('notify.webhook refuses without CEZ_WORKFLOW_WEBHOOKS=1, and runs (dry) with it', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'hook', type: 'notify.webhook', url: 'https://example.invalid/hook', body: 'done: {{task}}' },
        { id: 'sent', type: 'check', command: 'echo sent > hook.txt' },
        { id: 'off', type: 'check', command: 'echo off > hook.txt' },
      ],
      edges: [
        { from: 'start', to: 'hook' },
        { from: 'hook.done', to: 'sent' },
        { from: 'hook.failed', to: 'off' },
      ],
    };
    const saved = process.env.CEZ_WORKFLOW_WEBHOOKS;
    try {
      delete process.env.CEZ_WORKFLOW_WEBHOOKS;
      await until(manager.startRun(def(graph), { task: 'x', worktree: false }).id, terminal);
      expect(readFileSync(join(repoRoot, 'hook.txt'), 'utf8').trim()).toBe('off');
      process.env.CEZ_WORKFLOW_WEBHOOKS = '1';
      await until(manager.startRun(def(graph), { task: 'x', worktree: false }).id, terminal);
      expect(readFileSync(join(repoRoot, 'hook.txt'), 'utf8').trim()).toBe('sent');
    } finally {
      if (saved === undefined) delete process.env.CEZ_WORKFLOW_WEBHOOKS;
      else process.env.CEZ_WORKFLOW_WEBHOOKS = saved;
    }
  }, 40_000);
});
