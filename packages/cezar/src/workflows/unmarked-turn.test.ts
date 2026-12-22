import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentRunResult, AgentRunSpec, ContentBlock, SessionOptions } from '../core/agent-runner.ts';
import { RunStore, type RunRecord } from '../runs/store.ts';
import { MAX_AUTO_CONTINUES, MAX_CONSECUTIVE_EMPTY_TURNS, MAX_SUPERVISED_CONTINUES, RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';
import { isUnmarkedWait, UNMARKED_CONTINUE_LABEL, UNMARKED_ROUTINE_NUDGE, UNMARKED_TURN_CARD_ID, UNMARKED_TURN_NUDGE, unmarkedTurnAsk } from './unmarked-turn.ts';
import { wireUnmarkedWaits } from '../server/unmarked-waits-wiring.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

/**
 * A scripted session. Turn N (counted across sessions, so a Continue picks up the script) is
 * `script[N]`: a string is the turn's text, `{ ask }` a native `ask.requested`. Each backend gets
 * the session shape its real runner has: codex streams text deltas, cursor's print mode is
 * one-shot (refuses messages, ends its process after the turn), the rest take messages.
 */
type Turn = string | { ask: string; source?: 'permission' };
const scripted = vi.hoisted(() => ({
  script: [] as Array<string | { ask: string; source?: 'permission' }>,
  turn: 0,
  received: [] as string[],
  prompts: [] as string[],
  systems: [] as string[],
  hold: undefined as Promise<void> | undefined,
}));

vi.mock('../core/runner-factory.ts', () => ({
  createRunner: (backend: string) => ({
    backend,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (spec: AgentRunSpec, onEvent?: (event: AgentEvent) => void, opts?: SessionOptions) => {
      const oneShot = backend === 'cursor';
      scripted.prompts.push(spec.userPrompt ?? '');
      scripted.systems.push(spec.systemPrompt ?? '');
      let open = true;
      let resolve!: (result: AgentRunResult) => void;
      const result = new Promise<AgentRunResult>((done) => { resolve = done; });
      const close = () => {
        if (!open) return;
        open = false;
        resolve({ text: '', toolCalls: [], tokensUsed: 0 });
      };
      const play = () => setTimeout(() => {
        void (scripted.hold ?? Promise.resolve()).then(() => {
          if (!open) return;
          const next = scripted.script[scripted.turn++];
          if (next === undefined) return;
          if (typeof next !== 'string') {
            opts?.onUiEvent?.({ type: 'ask.requested', requestId: `native-${scripted.turn}`, ...(next.source ? { source: next.source } : {}), questions: [{ header: 'Pick', question: next.ask, options: [{ label: 'Yes' }, { label: 'No' }] }] });
            return;
          }
          if (backend === 'codex' && next.length > 4) {
            onEvent?.({ type: 'text', text: next.slice(0, 4) });
            onEvent?.({ type: 'text', text: next.slice(4) });
          } else {
            onEvent?.({ type: 'text', text: next });
          }
          onEvent?.({ type: 'turn-end' });
          // Print mode: the turn's `result` frame comes first, then the process exits.
          if (oneShot) setTimeout(close, 30);
        });
      }, 5);
      setTimeout(() => onEvent?.({ type: 'session', sessionId: `sess-${scripted.prompts.length}` }), 0);
      play();
      return {
        result,
        ...(oneShot ? { acceptsMessages: false } : {}),
        sendMessage: (content: ContentBlock[]) => {
          if (!open || oneShot) return false;
          scripted.received.push(content.map((block) => (block.type === 'text' ? block.text : '')).join(''));
          play();
          return true;
        },
        end: close,
        interrupt: close,
        get open() { return open; },
      };
    },
    interrupt: async () => {},
  }),
}));

const DEF: WorkflowDef = { name: 'quick-task', source: 'built-in', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }] };
const MANAGER = { id: 'mgr-1', name: 'Synthetic manager' };
const PROSE = 'I looked at the parser. The next step would be to split the tokenizer.';
const LIVE_RUNNERS = ['claude', 'codex', 'antigravity', 'opencode', 'pi'] as const;
const SETTLED = ['done', 'review'];

type Internals = { active: Map<string, { autoContinues?: number; supervisedContinues?: number; emptyTurnStreak?: number; idleClosed?: boolean; session?: { end(): void } }> };

describe('a followed task never waits on prose (unmarked turns)', { timeout: 20_000 }, () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let followed: boolean;

  beforeEach(async () => {
    scripted.script = [];
    scripted.turn = 0;
    scripted.received = [];
    scripted.prompts = [];
    scripted.systems = [];
    scripted.hold = undefined;
    followed = true;
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-unmarked-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    manager.setFollowedProbe(() => followed);
  });

  afterEach(() => {
    for (const record of store.listRuns()) {
      if (!['done', 'review', 'failed', 'cancelled'].includes(record.status)) manager.cancel(record.id);
    }
    manager.dispose();
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const start = (runner: string, script: Turn[], extra: { readOnly?: boolean } = {}): string => {
    scripted.script = script;
    scripted.turn = 0;
    return manager.startRun(DEF, { task: 'synthetic task', worktree: false, runner: runner as 'claude', startedByManager: MANAGER, ...extra }).id;
  };
  const status = (id: string) => store.getRun(id)?.status;
  const settled = (id: string) => expect.poll(() => status(id), { timeout: 15_000 }).toSatisfy((s) => SETTLED.includes(String(s)));
  const openAsk = (record: RunRecord | undefined) => record?.asks?.find((ask) => !ask.closed);
  const parkedOnCard = (id: string) => expect.poll(() => store.getRun(id)?.askParked, { timeout: 15_000 }).toBe(true);
  const idleClose = async (id: string) => {
    const state = (manager as unknown as Internals).active.get(id)!;
    state.idleClosed = true;
    state.session?.end();
    await expect.poll(() => store.getRun(id)?.idleClosedAt, { timeout: 15_000 }).toBeDefined();
  };

  describe.each(LIVE_RUNNERS)('%s', (runner) => {
    it('a prose turn is nudged once, and a CEZ:DONE answer finishes instead of waiting', async () => {
      const id = start(runner, [PROSE, 'All done.\nCEZ:DONE']);
      await settled(id);
      expect(scripted.received).toEqual([UNMARKED_TURN_NUDGE]);
      expect(store.getRun(id)?.asks ?? []).toHaveLength(0);
    });

    it('a second prose turn raises a question card, and its answer resumes the task', async () => {
      const id = start(runner, [PROSE, PROSE, 'Split it.\nCEZ:DONE']);
      await parkedOnCard(id);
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
      await parkedOnCard(id);
      expect(scripted.received).toEqual([]);
      expect(openAsk(store.getRun(id))?.questions[0]?.question).toBe('Which module first?');
    });
  });

  it('cursor: a one-shot prose turn settles as before, never parked on a card', async () => {
    const id = start('cursor', [PROSE]);
    await settled(id);
    const record = store.getRun(id);
    expect(record?.askParked).toBeUndefined();
    expect(record?.asks ?? []).toHaveLength(0);
    expect(scripted.received).toEqual([]);
  });

  it('tells the agent its manager relays questions only while a manager follows the task', async () => {
    const relay = 'Its manager relays your questions to the user';
    const followedRun = start('claude', ['Done.\nCEZ:DONE']);
    await settled(followedRun);
    expect(scripted.systems[0]).toContain(relay);

    followed = false;
    const unfollowed = start('claude', ['Done.\nCEZ:DONE']);
    await settled(unfollowed);
    expect(scripted.systems[1]).toContain('A cezar manager started this task.');
    expect(scripted.systems[1]).not.toContain(relay);
  });

  it('a manager-started task nobody follows still waits in its own chat', async () => {
    followed = false;
    const id = start('codex', [PROSE]);
    await expect.poll(() => status(id), { timeout: 15_000 }).toBe('waiting');
    expect(scripted.received).toEqual([]);
    expect(store.getRun(id)?.asks ?? []).toHaveLength(0);
  });

  it('a read-only task is left to its quiet settle, never nudged or carded', async () => {
    const id = start('claude', [PROSE], { readOnly: true });
    await expect.poll(() => status(id), { timeout: 15_000 }).toBe('waiting');
    expect(scripted.received).toEqual([]);
    expect(store.getRun(id)?.asks ?? []).toHaveLength(0);
  });

  it('past the continue budget the nudge is skipped and the card is raised at once', async () => {
    let release!: () => void;
    scripted.hold = new Promise<void>((done) => { release = done; });
    const id = start('claude', [PROSE]);
    await expect.poll(() => (manager as unknown as Internals).active.get(id), { timeout: 15_000 }).toBeDefined();
    (manager as unknown as Internals).active.get(id)!.autoContinues = MAX_AUTO_CONTINUES;
    release();
    await parkedOnCard(id);
    expect(scripted.received).toEqual([]);
    expect(openAsk(store.getRun(id))?.cardId).toBe(UNMARKED_TURN_CARD_ID);
  });

  /** Holds the first turn until `prepare` has touched the live state, then lets it end. */
  const braked = async (script: Turn[], prepare: (id: string, state: NonNullable<ReturnType<Internals['active']['get']>>) => void) => {
    let release!: () => void;
    scripted.hold = new Promise<void>((done) => { release = done; });
    const id = start('claude', script);
    await expect.poll(() => (manager as unknown as Internals).active.get(id), { timeout: 15_000 }).toBeDefined();
    prepare(id, (manager as unknown as Internals).active.get(id)!);
    release();
    await parkedOnCard(id);
    return id;
  };

  it('the empty-turn breaker skips the nudge and raises the card at once', async () => {
    // One more empty turn reaches the breaker's bound.
    const id = await braked([''], (_id, state) => { state.emptyTurnStreak = MAX_CONSECUTIVE_EMPTY_TURNS - 1; });
    expect(scripted.received).toEqual([]);
    expect(openAsk(store.getRun(id))?.cardId).toBe(UNMARKED_TURN_CARD_ID);
  });

  it('past the supervised cap (children still working) the nudge is skipped and the card is raised', async () => {
    const id = await braked([PROSE], (parentId, state) => {
      const child = store.createRun({ title: 'child', workflow: 'quick-task', task: 'child work', steps: [] }).id;
      store.updateRun(child, { status: 'running', dispatch: { rootRunId: parentId, parentRunId: parentId } });
      state.supervisedContinues = MAX_SUPERVISED_CONTINUES;
    });
    expect(scripted.received).toEqual([]);
    expect(openAsk(store.getRun(id))?.cardId).toBe(UNMARKED_TURN_CARD_ID);
  });

  it('below the supervised cap the nudge spends from it, not from the unattended budget', async () => {
    let parent = '';
    let release!: () => void;
    scripted.hold = new Promise<void>((done) => { release = done; });
    const id = start('claude', [PROSE, 'Done.\nCEZ:DONE']);
    parent = id;
    await expect.poll(() => (manager as unknown as Internals).active.get(id), { timeout: 15_000 }).toBeDefined();
    const child = store.createRun({ title: 'child', workflow: 'quick-task', task: 'child work', steps: [] }).id;
    store.updateRun(child, { status: 'running', dispatch: { rootRunId: parent, parentRunId: parent } });
    const state = (manager as unknown as Internals).active.get(id)!;
    release();
    await expect.poll(() => scripted.received.length, { timeout: 15_000 }).toBe(1);
    expect(scripted.received).toEqual([UNMARKED_TURN_NUDGE]);
    expect(state.supervisedContinues).toBe(1);
    expect(state.autoContinues ?? 0).toBe(0);
    store.updateRun(child, { status: 'done' });
    await settled(id);
  });

  it('a Continue turn goes through the same rule (runContinuation)', async () => {
    const id = start('claude', ['Done.\nCEZ:DONE', PROSE, PROSE, 'Finished.\nCEZ:DONE']);
    await settled(id);
    expect(manager.continueRun(id, { text: 'one more change' })).toEqual({ ok: true });
    await parkedOnCard(id);
    expect(scripted.received).toEqual([UNMARKED_TURN_NUDGE]);
    const ask = openAsk(store.getRun(id))!;
    expect(manager.sendMessage(id, [{ type: 'text', text: UNMARKED_CONTINUE_LABEL }], { askRequestId: ask.requestId })).toBe(true);
    await settled(id);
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

  it('a native permission prompt stays out of the relay: no task question is recorded', async () => {
    const id = start('opencode', [{ ask: 'Allow writing outside the tree?', source: 'permission' }]);
    await expect.poll(() => store.getRun(id)?.attentionRequest?.questions[0]?.question, { timeout: 15_000 }).toBe('Allow writing outside the tree?');
    expect(status(id)).toBe('waiting');
    expect(store.getRun(id)?.asks ?? []).toHaveLength(0);
  });

  it('a live wait on prose surfaces a card once a manager follows it', async () => {
    followed = false;
    const id = start('codex', [PROSE, 'Resumed.\nCEZ:DONE']);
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

  it('an idle-parked wait gets a clean card, and answering it reopens the task', async () => {
    followed = false;
    const id = start('claude', [`${PROSE}\nCEZ:PR=12`, 'Reopened.\nCEZ:DONE']);
    await expect.poll(() => status(id), { timeout: 15_000 }).toBe('waiting');
    await idleClose(id);
    expect(status(id)).toBe('waiting');

    followed = true;
    expect(manager.surfaceUnmarkedWaits()).toBe(1);
    const record = store.getRun(id)!;
    const ask = openAsk(record)!;
    expect(record.askParked).toBeUndefined();
    expect(ask.questions[0]?.question).toContain('split the tokenizer');
    expect(ask.questions[0]?.question).not.toContain('CEZ:');

    expect(manager.sendMessage(id, [{ type: 'text', text: UNMARKED_CONTINUE_LABEL }], { askRequestId: ask.requestId })).toBe(true);
    await settled(id);
    expect(scripted.prompts.at(-1)).toContain(UNMARKED_CONTINUE_LABEL);
    expect(store.getRun(id)?.asks?.find((entry) => entry.requestId === ask.requestId)?.closed?.reason).toBe('answered');
  });

  describe('routine runs', () => {
    const TRIGGER = { automationId: 'auto-1', automationRevision: 1, receiptId: 'receipt-1', trigger: 'schedule' as const, occurrenceAt: '2026-01-01T00:00:00.000Z' };
    /** A run a routine launched: its provenance lands before the first turn ends. Nobody follows it. */
    const startRoutine = (script: Turn[], autonomous: boolean, routine = true): string => {
      followed = false;
      let release!: () => void;
      scripted.hold = new Promise<void>((done) => { release = done; });
      scripted.script = script;
      scripted.turn = 0;
      const id = manager.startRun(DEF, { task: 'synthetic routine task', worktree: false, runner: 'claude', autonomous }).id;
      if (routine) store.updateRun(id, { automationTrigger: TRIGGER });
      release();
      return id;
    };
    /** The server's probe: a routine reporting to a manager counts as managed. */
    const reportsToManager = () => wireUnmarkedWaits({ manager, store }, {
      cardId: () => 'proj-1', managersOn: () => true, trial: () => false, followsTask: () => false,
      routineReports: (_projectId, record) => record.automationTrigger?.automationId === TRIGGER.automationId,
    });

    it('routine: an autonomous task is nudged once, then a second prose turn finishes it instead of waiting', async () => {
      const id = startRoutine([PROSE, PROSE], true);
      await settled(id);
      expect(scripted.received).toEqual([UNMARKED_ROUTINE_NUDGE]);
      expect(store.getRun(id)?.asks ?? []).toHaveLength(0);
    });

    it('routine: an autonomous task that answers the nudge with CEZ:DONE finishes as usual', async () => {
      const id = startRoutine([PROSE, 'All done.\nCEZ:DONE'], true);
      await settled(id);
      expect(scripted.received).toEqual([UNMARKED_ROUTINE_NUDGE]);
    });

    it('routine: a task reporting to a manager raises the Next step card', async () => {
      const off = reportsToManager();
      try {
        const id = startRoutine([PROSE, PROSE], false);
        await parkedOnCard(id);
        expect(scripted.received).toEqual([UNMARKED_TURN_NUDGE]);
        const record = store.getRun(id);
        expect(record?.status).toBe('waiting');
        expect(openAsk(record)?.cardId).toBe(UNMARKED_TURN_CARD_ID);
        expect(record?.attentionRequest?.requestId).toBe(openAsk(record)?.requestId);
      } finally {
        off();
      }
    });

    it('routine: the boot sweep finishes an autonomous task already parked on prose', async () => {
      const id = startRoutine([PROSE], false, false);
      await expect.poll(() => status(id), { timeout: 15_000 }).toBe('waiting');
      await idleClose(id);
      store.updateRun(id, { autonomous: true, automationTrigger: TRIGGER });
      expect(manager.surfaceUnmarkedWaits()).toBe(1);
      await settled(id);
      expect(store.getRun(id)?.asks ?? []).toHaveLength(0);
    });

    it('routine: the boot sweep raises the card for a task reporting to a manager already parked on prose', async () => {
      const id = startRoutine([PROSE], false);
      await expect.poll(() => status(id), { timeout: 15_000 }).toBe('waiting');
      expect(scripted.received).toEqual([]);
      await idleClose(id);
      const off = reportsToManager();
      try {
        await expect.poll(() => openAsk(store.getRun(id))?.cardId, { timeout: 15_000 }).toBe(UNMARKED_TURN_CARD_ID);
      } finally {
        off();
      }
    });

    it('routine: control — a task with no manager and no routine still waits in its own chat', async () => {
      const off = reportsToManager();
      try {
        const id = startRoutine([PROSE], false, false);
        await expect.poll(() => status(id), { timeout: 15_000 }).toBe('waiting');
        expect(scripted.received).toEqual([]);
        expect(store.getRun(id)?.asks ?? []).toHaveLength(0);
        expect(manager.surfaceUnmarkedWaits()).toBe(0);
      } finally {
        off();
      }
    });
  });

  it('a dispatched subtask is never carded, even when its root is followed', async () => {
    followed = false;
    const id = start('claude', [PROSE]);
    await expect.poll(() => status(id), { timeout: 15_000 }).toBe('waiting');
    await idleClose(id);
    store.updateRun(id, { dispatch: { rootRunId: 'root-run', parentRunId: 'root-run' } });
    followed = true;
    expect(manager.surfaceUnmarkedWaits()).toBe(0);
    expect(store.getRun(id)?.asks ?? []).toHaveLength(0);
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
