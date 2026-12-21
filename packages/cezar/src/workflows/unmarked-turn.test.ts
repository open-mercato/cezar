import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentRunResult, AgentRunSpec, SessionOptions } from '../core/agent-runner.ts';
import type { ContentBlock } from '../core/agent-runner.ts';
import { RunStore, type RunRecord } from '../runs/store.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';
import { isUnmarkedWait, UNMARKED_CONTINUE_LABEL, UNMARKED_TURN_CARD_ID, UNMARKED_TURN_NUDGE, unmarkedTurnAsk } from './unmarked-turn.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

/**
 * A scripted session: turn N is `script[N]`, emitted on start and after each delivered message.
 * A string is the turn's text; `{ ask }` raises a native `ask.requested` instead (codex, opencode).
 */
type Turn = string | { ask: string };
const scripted = vi.hoisted(() => ({
  script: [] as Array<string | { ask: string }>,
  received: [] as string[],
}));

vi.mock('../core/runner-factory.ts', () => ({
  createRunner: (backend: string) => ({
    backend,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (_spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void, opts?: SessionOptions) => {
      let open = true;
      let turn = 0;
      let resolve!: (result: AgentRunResult) => void;
      const result = new Promise<AgentRunResult>((done) => { resolve = done; });
      const play = () => setTimeout(() => {
        if (!open) return;
        const next = scripted.script[turn++];
        if (next === undefined) return;
        if (typeof next !== 'string') {
          opts?.onUiEvent?.({ type: 'ask.requested', requestId: `native-${turn}`, questions: [{ header: 'Pick', question: next.ask, options: [{ label: 'Yes' }, { label: 'No' }] }] });
          return;
        }
        onEvent?.({ type: 'text', text: next });
        onEvent?.({ type: 'turn-end' });
      }, 5);
      setTimeout(() => onEvent?.({ type: 'session', sessionId: 'sess-1' }), 0);
      play();
      return {
        result,
        sendMessage: (content: ContentBlock[]) => {
          if (!open) return false;
          scripted.received.push(content.map((block) => (block.type === 'text' ? block.text : '')).join(''));
          play();
          return true;
        },
        end: () => {
          if (!open) return;
          open = false;
          resolve({ text: '', toolCalls: [], tokensUsed: 0 });
        },
        interrupt: () => {
          open = false;
          resolve({ text: '', toolCalls: [], tokensUsed: 0 });
        },
        get open() { return open; },
      };
    },
    interrupt: async () => {},
  }),
}));

const DEF: WorkflowDef = { name: 'quick-task', source: 'built-in', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }] };
const MANAGER = { id: 'mgr-1', name: 'Synthetic manager' };
const PROSE = 'I looked at the parser. The next step would be to split the tokenizer.';
const RUNNERS = ['claude', 'codex', 'cursor', 'antigravity', 'opencode', 'pi'] as const;

describe('a managed task never waits on prose (unmarked turns)', { timeout: 20_000 }, () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;

  beforeEach(async () => {
    scripted.script = [];
    scripted.received = [];
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-unmarked-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    for (const record of store.listRuns()) {
      if (!['done', 'review', 'failed', 'cancelled'].includes(record.status)) manager.cancel(record.id);
    }
    manager.dispose();
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const start = (runner: string, script: Turn[], managed = true): string => {
    scripted.script = script;
    return manager.startRun(DEF, { task: 'synthetic task', worktree: false, runner: runner as 'claude', ...(managed ? { startedByManager: MANAGER } : {}) }).id;
  };
  const status = (id: string) => store.getRun(id)?.status;
  const settled = (id: string) => expect.poll(() => status(id), { timeout: 15_000 }).toSatisfy((s) => s === 'done' || s === 'review');
  const openAsk = (record: RunRecord | undefined) => record?.asks?.find((ask) => !ask.closed);

  describe.each(RUNNERS)('%s', (runner) => {
    it('a prose turn is nudged once, and a CEZ:DONE answer finishes instead of waiting', async () => {
      const id = start(runner, [PROSE, 'All done.\nCEZ:DONE']);
      await settled(id);
      expect(scripted.received).toEqual([UNMARKED_TURN_NUDGE]);
      expect(store.getRun(id)?.asks ?? []).toHaveLength(0);
    });

    it('a second prose turn raises a question card, and its answer resumes the task', async () => {
      const id = start(runner, [PROSE, PROSE, 'Split it.\nCEZ:DONE']);
      await expect.poll(() => store.getRun(id)?.askParked, { timeout: 15_000 }).toBe(true);
      const parked = store.getRun(id);
      expect(parked?.status).toBe('waiting');
      const ask = openAsk(parked);
      expect(ask?.cardId).toBe(UNMARKED_TURN_CARD_ID);
      expect(parked?.attentionRequest?.requestId).toBe(ask?.requestId);
      expect(ask?.questions[0]?.question).toContain('split the tokenizer');
      expect(isUnmarkedWait(parked!)).toBe(false);

      expect(manager.sendMessage(id, [{ type: 'text', text: UNMARKED_CONTINUE_LABEL }], { askRequestId: ask!.requestId })).toBe(true);
      await settled(id);
      expect(scripted.received).toEqual([UNMARKED_TURN_NUDGE, UNMARKED_CONTINUE_LABEL]);
      expect(store.getRun(id)?.asks?.find((entry) => entry.requestId === ask!.requestId)?.closed?.reason).toBe('answered');
    });

    it('a real CEZ:ASK parks on its own card with no nudge', async () => {
      const card = JSON.stringify({ questions: [{ header: 'Scope', question: 'Which module first?', options: [{ label: 'Parser' }, { label: 'Lexer' }] }] });
      const id = start(runner, [`Need a call.\nCEZ:ASK ${card}`]);
      await expect.poll(() => store.getRun(id)?.askParked, { timeout: 15_000 }).toBe(true);
      expect(scripted.received).toEqual([]);
      expect(openAsk(store.getRun(id))?.questions[0]?.question).toBe('Which module first?');
    });
  });

  it('a task nobody manages still waits in its own chat (control)', async () => {
    const id = start('codex', [PROSE], false);
    await expect.poll(() => status(id), { timeout: 15_000 }).toBe('waiting');
    expect(scripted.received).toEqual([]);
    expect(store.getRun(id)?.asks ?? []).toHaveLength(0);
  });

  it('a task a manager follows gets the same rule', async () => {
    manager.setFollowedProbe(() => true);
    const id = start('cursor', [PROSE, 'Done.\nCEZ:DONE'], false);
    await settled(id);
    expect(scripted.received).toEqual([UNMARKED_TURN_NUDGE]);
  });

  it('a native ask is recorded as a task question, and the delivered answer closes it', async () => {
    const id = start('codex', [{ ask: 'Run the migration now?' }, 'Ran it.\nCEZ:DONE']);
    await expect.poll(() => openAsk(store.getRun(id))?.questions[0]?.question, { timeout: 15_000 }).toBe('Run the migration now?');
    expect(status(id)).toBe('waiting');
    const ask = openAsk(store.getRun(id))!;
    expect(store.getRun(id)?.attentionRequest?.requestId).toBe(ask.requestId);
    expect(manager.sendMessage(id, [{ type: 'text', text: 'Yes' }])).toBe(true);
    await settled(id);
    expect(store.getRun(id)?.asks?.find((entry) => entry.requestId === ask.requestId)?.closed?.reason).toBe('answered');
  });

  it('a task already parked on prose surfaces a card once a manager follows it', async () => {
    let followed = false;
    manager.setFollowedProbe(() => followed);
    const id = start('codex', [PROSE, 'Resumed.\nCEZ:DONE'], false);
    await expect.poll(() => status(id), { timeout: 15_000 }).toBe('waiting');
    expect(isUnmarkedWait(store.getRun(id)!)).toBe(true);
    expect(manager.surfaceUnmarkedWaits()).toBe(0);

    followed = true;
    expect(manager.surfaceUnmarkedWaits()).toBe(1);
    expect(manager.surfaceUnmarkedWaits()).toBe(0);
    const ask = openAsk(store.getRun(id))!;
    expect(ask.cardId).toBe(UNMARKED_TURN_CARD_ID);
    expect(store.getRun(id)?.attentionRequest?.requestId).toBe(ask.requestId);
    expect(manager.sendMessage(id, [{ type: 'text', text: UNMARKED_CONTINUE_LABEL }], { askRequestId: ask.requestId })).toBe(true);
    await settled(id);
  });
});

describe('unmarkedTurnAsk', () => {
  it('is a valid two-option card quoting the tail of a long message', () => {
    const ask = unmarkedTurnAsk(`${'x'.repeat(2000)} the real ending`);
    expect(ask.id).toBe(UNMARKED_TURN_CARD_ID);
    expect(ask.questions[0]?.options).toHaveLength(2);
    expect(ask.questions[0]?.question).toContain('the real ending');
    expect(ask.questions[0]!.question.length).toBeLessThan(800);
  });

  it('asks without a quote when there is no message', () => {
    expect(unmarkedTurnAsk(undefined).questions[0]?.question).not.toContain('last message');
  });
});

describe('isUnmarkedWait', () => {
  it('leaves out a finished auto-land run waiting for review, until it is no longer waiting', () => {
    const root = mkdtempSync(join(tmpdir(), 'cez-unmarked-review-'));
    try {
      const store = RunStore.open(join(root, '.ai/cezar'));
      const id = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] }).id;
      store.updateRun(id, { status: 'waiting' });
      expect(isUnmarkedWait(store.getRun(id)!)).toBe(true);
      store.updateRun(id, { reviewParked: true });
      expect(isUnmarkedWait(store.getRun(id)!)).toBe(false);
      store.updateRun(id, { status: 'running' });
      expect(store.getRun(id)?.reviewParked).toBeUndefined();
      store.flush();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
