import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentRunResult, AgentRunSpec, SessionOptions } from '../core/agent-runner.ts';
import type { UiEvent } from '../core/ui-events.ts';
import { RunStore } from '../runs/store.ts';
import { heavySlotsDir } from '../workspace/heavy-slots.ts';
import { RunManager } from './run.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

// Sessions that stay busy until the test ends them — a silent agent, as on live run 78b662fd.
const agent = vi.hoisted(() => ({
  specs: [] as AgentRunSpec[],
  ends: [] as Array<() => void>,
  emits: [] as Array<(event: AgentEvent) => void>,
  uiEmits: [] as Array<(event: UiEvent) => void>,
  oneShot: false,
}));

vi.mock('../git-worktree.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git-worktree.ts')>()),
  autosaveCommit: vi.fn(async () => 'nothing-to-do'),
  worktreeDiff: vi.fn(async () => ''),
}));

vi.mock('../core/runner-factory.ts', () => ({
  createRunner: () => ({
    backend: 'claude' as const,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void, opts?: SessionOptions) => {
      agent.specs.push(spec);
      agent.emits.push((event) => onEvent?.(event));
      agent.uiEmits.push((event) => opts?.onUiEvent?.(event));
      let open = true;
      let finish!: (result: AgentRunResult) => void;
      const result = new Promise<AgentRunResult>((resolve) => { finish = resolve; });
      const end = () => {
        if (!open) return;
        open = false;
        finish({ text: 'ok', toolCalls: [], tokensUsed: 0 });
      };
      agent.ends.push(end);
      return {
        result,
        ...(agent.oneShot ? { acceptsMessages: false } : {}),
        sendMessage: () => open && !agent.oneShot,
        end,
        interrupt: end,
        get open() { return open; },
      };
    },
    interrupt: async () => {},
  }),
}));

describe('a running task that goes silent (live run 78b662fd)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;

  beforeEach(async () => {
    agent.specs.length = 0;
    agent.ends.length = 0;
    agent.emits.length = 0;
    agent.uiEmits.length = 0;
    agent.oneShot = false;
    repoRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cez-stalled-run-')));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    for (const end of agent.ends) end();
    manager?.dispose();
    manager = undefined;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  async function doneRun(name = 'wt'): Promise<string> {
    const worktreePath = join(repoRoot, `.ai/cezar/worktrees/${name}`);
    await run('git', ['worktree', 'add', '-q', '-b', `cez/${name}`, worktreePath], { cwd: repoRoot });
    const record = store.createRun({
      title: 't',
      workflow: 'legacy',
      task: 'do it',
      runner: 'claude',
      steps: [{ id: 'work', name: 'work', kind: 'agent' as const }],
    });
    store.updateRun(record.id, { status: 'done', finishedAt: new Date().toISOString(), worktreePath, branch: `cez/${name}` });
    store.updateStep(record.id, 'work', { status: 'done', sessionId: `sess-${name}`, backend: 'claude' });
    return record.id;
  }

  async function busyRun(name = 'wt', setup?: (runId: string) => void): Promise<string> {
    const id = await doneRun(name);
    setup?.(id);
    const before = agent.specs.length;
    expect(manager!.continueRun(id, { text: 'first' })).toEqual({ ok: true });
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(before + 1);
    await expect.poll(() => store.getRun(id)?.status, { timeout: 15_000 }).toBe('running');
    return id;
  }

  /** A dispatched child record under `parentId`, in `status`, with no session of its own. */
  function childOf(parentId: string, status: 'running' | 'waiting'): string {
    const child = store.createRun({ title: 'c', workflow: 'legacy', task: 'sub', runner: 'claude', steps: [{ id: 'work', name: 'work', kind: 'agent' as const }] });
    store.updateRun(child.id, { status, dispatch: { rootRunId: parentId, parentRunId: parentId } });
    return child.id;
  }

  const text = (t: string) => [{ type: 'text' as const, text: t }];
  const userMessages = (runId: string) => store.readEvents(runId).filter((e) => e.type === 'user-message').map((e) => e.text);
  const lifecycle = (runId: string) => store.readEvents(runId).filter((e) => e.type === 'lifecycle').map((e) => String(e.message));
  const MIN = 60_000;

  it('holds a message for a busy one-shot turn and delivers it when the turn ends', async () => {
    agent.oneShot = true;
    const runId = await busyRun();
    // The route's ladder: the live session refuses, nothing is queued, the hold takes it.
    expect(manager!.sendMessage(runId, text('the brief'))).toBe(false);
    expect(manager!.enqueueMessage(runId, text('the brief'))).toBeNull();
    expect(manager!.deferMessage(runId, text('the brief'))).toBe(true);
    // No bubble for a message the agent has not received.
    expect(userMessages(runId)).not.toContain('the brief');

    agent.ends[0]!();
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
    expect(agent.specs[1]?.userPrompt).toContain('the brief');
  });

  it('restarts a silent running turn once, on the same agent', async () => {
    const runId = await busyRun();
    const t0 = Date.now();
    manager!.checkStalls(t0);
    expect(agent.specs).toHaveLength(1);
    manager!.checkStalls(t0 + 11 * MIN);
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
    expect(agent.specs[1]?.userPrompt).toContain('stopped producing output');
    expect(store.getRun(runId)?.stalledAt).toBeDefined();
    expect(lifecycle(runId).some((m) => m.startsWith('stalled: no agent output for 10m'))).toBe(true);
    expect(store.getRun(runId)?.status).not.toBe('failed');
  });

  it('keeps the user’s hand-picked account across a stall restart on it', async () => {
    const runId = await busyRun('pinned', (id) => store.updateRun(id, { accountPinnedByUser: true }));
    const t0 = Date.now();
    manager!.checkStalls(t0);
    manager!.checkStalls(t0 + 11 * MIN);
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
    expect(store.getRun(runId)?.accountPinnedByUser).toBe(true);
  });

  it('parks a run that stalls again after its restart as needs-you, never failed', async () => {
    const runId = await busyRun();
    store.updateRun(runId, { stalledAt: new Date().toISOString() });
    const t0 = Date.now();
    manager!.checkStalls(t0);
    manager!.checkStalls(t0 + 11 * MIN);
    await expect.poll(() => store.getRun(runId)?.idleClosedAt, { timeout: 15_000 }).toBeDefined();
    expect(store.getRun(runId)?.status).toBe('waiting');
    expect(agent.specs).toHaveLength(1);
    expect(lifecycle(runId).some((m) => m.startsWith('needs you: stalled'))).toBe(true);
  });

  it('leaves a turn alone while it produces output, and a run parked on the user', async () => {
    const runId = await busyRun();
    const t0 = Date.now();
    manager!.checkStalls(t0);
    manager!.checkStalls(t0 + 5 * MIN);
    expect(store.getRun(runId)?.stalledAt).toBeUndefined();
    (manager as unknown as { waiting: Set<string> }).waiting.add(runId);
    manager!.checkStalls(t0 + 60 * MIN);
    expect(store.getRun(runId)?.stalledAt).toBeUndefined();
    expect(agent.specs).toHaveLength(1);
  });

  it('checks a parent whose only children wait on a human, but not one with a progressing child', async () => {
    const parentId = await busyRun('wt', (id) => store.updateRun(id, { dispatch: { rootRunId: id } }));
    const working = childOf(parentId, 'running');
    const t0 = Date.now();
    manager!.checkStalls(t0);
    manager!.checkStalls(t0 + 11 * MIN);
    expect(store.getRun(parentId)?.stalledAt).toBeUndefined();

    // A child parked on its user (a stall park included) is not progress the parent waits on.
    store.updateRun(working, { status: 'waiting' });
    childOf(parentId, 'waiting');
    manager!.checkStalls(t0 + 12 * MIN);
    manager!.checkStalls(t0 + 23 * MIN);
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
    expect(store.getRun(parentId)?.stalledAt).toBeDefined();
  });

  it('reopens an idle-parked parent with the notice that its child stalled', async () => {
    const parentId = await doneRun('parent');
    store.updateRun(parentId, { status: 'waiting', dispatch: { rootRunId: parentId } });
    store.updateRun(parentId, { idleClosedAt: new Date().toISOString() });
    const childId = await busyRun('child', (id) => store.updateRun(id, { title: 'the child', dispatch: { rootRunId: parentId, parentRunId: parentId } }));
    store.updateRun(childId, { stalledAt: new Date().toISOString() });
    const t0 = Date.now();
    manager!.checkStalls(t0);
    manager!.checkStalls(t0 + 11 * MIN);
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
    expect(agent.specs[1]?.userPrompt).toContain(`Child task "the child" (${childId}) needs you: stalled`);
    expect(store.getRun(childId)?.status).toBe('waiting');
  });

  it('does not count time a task spends waiting for a heavy-run slot', async () => {
    const runId = await busyRun();
    const dir = heavySlotsDir();
    mkdirSync(dir, { recursive: true });
    const marker = join(dir, `wait-${process.pid}-test.json`);
    writeFileSync(marker, JSON.stringify({ pid: process.pid, taskId: runId }));
    const t0 = Date.now();
    try {
      manager!.checkStalls(t0);
      manager!.checkStalls(t0 + 25 * MIN);
      expect(store.getRun(runId)?.stalledAt).toBeUndefined();
    } finally {
      unlinkSync(marker);
    }
    // The window restarts when the wait ends: silence is judged from there, not from the launch.
    manager!.checkStalls(t0 + 30 * MIN);
    expect(store.getRun(runId)?.stalledAt).toBeUndefined();
    manager!.checkStalls(t0 + 36 * MIN);
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
  });

  it('gives an Antigravity async subagent 6x room, reads its transcript heartbeat, and logs the effective 60m window', async () => {
    const subagentId = '8b8414f9-1a44-488c-80cd-fc448c105df9';
    const agyHome = mkdtempSync(join(tmpdir(), 'cez-stalled-agy-'));
    const logDir = join(agyHome, 'brain', subagentId, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    const transcript = join(logDir, 'transcript.jsonl');
    writeFileSync(transcript, '{}\n');

    try {
      const runId = await busyRun();
      agent.emits[0]!({ type: 'tool-call', id: 'step_101', tool: 'Task', input: { description: 'Auto QA' } });
      agent.emits[0]!({ type: 'tool-result', toolCallId: 'step_101', result: `Round 1 Auto QA: conversation ${subagentId}`, isError: false });
      agent.emits[0]!({ type: 'text', text: 'Waiting for QA subagent.' });

      const t0 = Date.now();
      utimesSync(transcript, new Date(t0), new Date(t0));
      manager!.checkStalls(t0, { antigravityHome: agyHome });
      // Past the base 10m window, still protected by the 6x async window.
      manager!.checkStalls(t0 + 15 * MIN, { antigravityHome: agyHome });
      expect(store.getRun(runId)?.stalledAt).toBeUndefined();

      // Active transcript writes keep the parent alive even beyond the 60m window.
      utimesSync(transcript, new Date(t0 + 65 * MIN), new Date(t0 + 65 * MIN));
      manager!.checkStalls(t0 + 70 * MIN, { antigravityHome: agyHome });
      expect(store.getRun(runId)?.stalledAt).toBeUndefined();

      // Once the subagent goes completely silent for a full 60m window, the watchdog restarts and reports 60m.
      manager!.checkStalls(t0 + 126 * MIN, { antigravityHome: agyHome });
      await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
      expect(lifecycle(runId).some((m) => m.startsWith('stalled: no agent output for 60m'))).toBe(true);
    } finally {
      rmSync(agyHome, { recursive: true, force: true });
    }
  });

  it('treats streamed UI deltas as live agent output', async () => {
    const runId = await busyRun();
    const t0 = Date.now();
    manager!.checkStalls(t0);
    // Stream a UI delta without emitting a v1 AgentEvent — keeps the turn alive at +9m.
    vi.spyOn(Date, 'now').mockReturnValue(t0 + 9 * MIN);
    try {
      agent.uiEmits[0]!({ type: 'item.delta', itemId: 'msg_1', field: 'text', delta: 'thinking...' });
    } finally {
      vi.restoreAllMocks();
    }
    manager!.checkStalls(t0 + 15 * MIN);
    expect(store.getRun(runId)?.stalledAt).toBeUndefined();
    expect(agent.specs).toHaveLength(1);
  });

  it('clears stalledAt after real tool progress in a long turn, while still capping hourly restarts', async () => {
    const runId = await busyRun();
    const t0 = Date.now();
    manager!.checkStalls(t0);
    // 1st stall -> automatic restart #1.
    manager!.checkStalls(t0 + 11 * MIN);
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
    expect(store.getRun(runId)?.stalledAt).toBeDefined();

    // An error tool-result does NOT clear stalledAt.
    agent.emits[1]!({ type: 'tool-call', id: 'e1', tool: 'Bash', input: {} });
    agent.emits[1]!({ type: 'tool-result', toolCallId: 'e1', result: 'failed', isError: true });
    expect(store.getRun(runId)?.stalledAt).toBeDefined();

    // A successful tool-result proves recovery inside the long turn and clears stalledAt.
    agent.emits[1]!({ type: 'tool-call', id: 'ok1', tool: 'Bash', input: {} });
    agent.emits[1]!({ type: 'tool-result', toolCallId: 'ok1', result: 'ok', isError: false });
    expect(store.getRun(runId)?.stalledAt).toBeUndefined();

    // 2nd stall after recovery -> automatic restart #2 (still within the 2/hour cap).
    manager!.checkStalls(t0 + 12 * MIN);
    manager!.checkStalls(t0 + 23 * MIN);
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(3);

    // Another recovery followed by a 3rd stall within the hour -> hits cap and parks needs-you.
    agent.emits[2]!({ type: 'tool-call', id: 'ok2', tool: 'Bash', input: {} });
    agent.emits[2]!({ type: 'tool-result', toolCallId: 'ok2', result: 'ok', isError: false });
    expect(store.getRun(runId)?.stalledAt).toBeUndefined();

    manager!.checkStalls(t0 + 24 * MIN);
    manager!.checkStalls(t0 + 35 * MIN);
    await expect.poll(() => store.getRun(runId)?.idleClosedAt, { timeout: 15_000 }).toBeDefined();
    expect(store.getRun(runId)?.status).toBe('waiting');
    expect(agent.specs).toHaveLength(3);
    expect(lifecycle(runId).some((m) => m.startsWith('needs you: stalled'))).toBe(true);
  });

  it('ignores late tool-result events from a superseded or stall-parked session', async () => {
    const runId = await busyRun();
    const t0 = Date.now();
    manager!.checkStalls(t0);
    // 1st stall -> restartStalled supersedes session 0 and sets stalledAt.
    manager!.checkStalls(t0 + 11 * MIN);
    await expect.poll(() => agent.specs.length, { timeout: 15_000 }).toBe(2);
    expect(store.getRun(runId)?.stalledAt).toBeDefined();

    // A late non-error tool-result flushed by dying session 0 must NOT clear stalledAt.
    agent.emits[0]!({ type: 'tool-call', id: 'late0', tool: 'Bash', input: {} });
    agent.emits[0]!({ type: 'tool-result', toolCallId: 'late0', result: 'ok', isError: false });
    expect(store.getRun(runId)?.stalledAt).toBeDefined();

    // 2nd stall without progress from session 1 -> parkStalled parks the run waiting with stalledAt.
    manager!.checkStalls(t0 + 12 * MIN);
    manager!.checkStalls(t0 + 23 * MIN);
    await expect.poll(() => store.getRun(runId)?.idleClosedAt, { timeout: 15_000 }).toBeDefined();
    expect(store.getRun(runId)?.status).toBe('waiting');
    expect(store.getRun(runId)?.stalledAt).toBeDefined();

    // A late non-error tool-result flushed while session 1 closes must NOT wipe stalledAt on the parked run.
    agent.emits[1]!({ type: 'tool-call', id: 'late1', tool: 'Bash', input: {} });
    agent.emits[1]!({ type: 'tool-result', toolCallId: 'late1', result: 'ok', isError: false });
    expect(store.getRun(runId)?.stalledAt).toBeDefined();
  });
});
