import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentRunSpec, ContentBlock } from '../core/agent-runner.ts';
import { RunStore } from '../runs/store.ts';
import { RunManager } from './run.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

// A backend that cannot steer: the test ends each turn by hand. `oneShot` is Cursor print mode,
// which never accepts a second message and closes after its turn.
interface Fake {
  spec: AgentRunSpec;
  sent: string[];
  open: boolean;
  busy: boolean;
  finishTurn: (text: string) => void;
  end: () => void;
}
const fake = vi.hoisted(() => ({ sessions: [] as unknown[], oneShot: false, steering: false }));

vi.mock('../git-worktree.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git-worktree.ts')>()),
  autosaveCommit: vi.fn(async () => 'nothing-to-do'),
  worktreeDiff: vi.fn(async () => ''),
}));

vi.mock('../core/runner-factory.ts', () => ({
  createRunner: () => ({
    backend: 'claude' as const,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (spec: AgentRunSpec, onEvent: (event: AgentEvent) => void) => {
      let settle!: () => void;
      const result = new Promise((resolve) => { settle = () => resolve({ text: 'ok', toolCalls: [], tokensUsed: 0 }); });
      const session = {
        spec,
        sent: [] as string[],
        open: true,
        busy: true,
        result,
        get acceptsMessages() {
          if (fake.steering) return undefined;
          return !fake.oneShot && session.open && !session.busy;
        },
        sendMessage: (blocks: ContentBlock[]) => {
          if (!session.open) return false;
          session.busy = true;
          session.sent.push(blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n'));
          return true;
        },
        finishTurn: (text: string) => {
          session.busy = false;
          onEvent({ type: 'text', text });
          onEvent({ type: 'turn-end' });
          if (fake.oneShot) session.end();
        },
        end: () => {
          session.open = false;
          settle();
        },
        interrupt: () => session.end(),
      };
      fake.sessions.push(session);
      return session;
    },
    interrupt: async () => {},
  }),
}));

describe('a message held for a backend that cannot steer', { timeout: 30_000 }, () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;

  beforeEach(async () => {
    fake.sessions.length = 0;
    fake.oneShot = false;
    fake.steering = false;
    repoRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cez-deferred-turn-')));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    mkdirSync(join(repoRoot, '.ai/skills'), { recursive: true });
    writeFileSync(join(repoRoot, '.ai/skills/probe-skill.md'), '---\nname: probe-skill\ndescription: probe\n---\nProbe.\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    for (const session of fake.sessions as Fake[]) session.end();
    manager?.dispose();
    manager = undefined;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const text = (t: string) => [{ type: 'text' as const, text: t }];
  const session = async (n = 0): Promise<Fake> => {
    await expect.poll(() => fake.sessions.length, { timeout: 15_000 }).toBeGreaterThan(n);
    return fake.sessions[n] as Fake;
  };
  const events = (runId: string, type: string) =>
    store.readEvents(runId).filter((e) => e.type === type).map((e) => String(e.message ?? e.text));
  const closes = (runId: string) => events(runId, 'lifecycle').filter((m) => m === 'goal achieved — session closed');
  const held = (runId: string) => store.getRun(runId)?.deferredMessages?.map((m) => m.text);
  const status = (runId: string) => expect.poll(() => store.getRun(runId)?.status, { timeout: 15_000 });

  /** The composer's ladder: deliver, else hold. */
  function send(runId: string, message: string): void {
    expect(manager!.sendMessage(runId, text(message))).toBe(false);
    expect(manager!.deferMessage(runId, text(message))).toBe(true);
  }

  async function startStep(): Promise<string> {
    return manager!.startRun(
      { name: 'one', source: 'file', steps: [{ id: 'a', name: 'A', prompt: '{{task}}' }] },
      { task: 'go', runner: 'claude' },
    ).id;
  }

  async function startContinuation(): Promise<string> {
    const worktreePath = join(repoRoot, '.ai/cezar/worktrees/wt');
    await run('git', ['worktree', 'add', '-q', '-b', 'cez/wt', worktreePath], { cwd: repoRoot });
    const record = store.createRun({
      title: 't', workflow: 'legacy', task: 'do it', runner: 'claude',
      steps: [{ id: 'work', name: 'work', kind: 'agent' as const }],
    });
    store.updateRun(record.id, { status: 'done', finishedAt: new Date().toISOString(), worktreePath, branch: 'cez/wt' });
    store.updateStep(record.id, 'work', { status: 'done', sessionId: 'sess-1', backend: 'claude' });
    expect(manager!.continueRun(record.id, { text: 'first' })).toEqual({ ok: true });
    return record.id;
  }

  describe.each([
    ['runAgentStep', startStep],
    ['runContinuation', startContinuation],
  ])('%s', (_name, start) => {
    it('makes it the next turn instead of closing on the earlier CEZ:DONE', async () => {
      const runId = await start();
      const live = await session();
      send(runId, 'follow up');
      expect(held(runId)).toEqual(['follow up']);
      expect(events(runId, 'user-message')).not.toContain('follow up');

      live.finishTurn('all done\nCEZ:DONE');
      expect(live.sent).toHaveLength(1);
      expect(live.sent[0]).toContain('follow up');
      expect(live.open).toBe(true);
      expect(closes(runId)).toEqual([]);
      expect(held(runId)).toBeUndefined();
      expect(events(runId, 'user-message')).toContain('follow up');

      live.finishTurn('handled it\nCEZ:DONE');
      await status(runId).toBe('done');
      expect(closes(runId)).toHaveLength(1);
      expect(fake.sessions).toHaveLength(1);
    });

    it('serializes several, one turn each', async () => {
      const runId = await start();
      const live = await session();
      send(runId, 'second');
      send(runId, 'third');

      live.finishTurn('CEZ:DONE');
      expect(live.sent).toHaveLength(1);
      expect(held(runId)).toEqual(['third']);

      live.finishTurn('CEZ:DONE');
      expect(live.sent).toHaveLength(2);
      expect(live.sent[1]).toContain('third');
      expect(held(runId)).toBeUndefined();

      live.finishTurn('CEZ:DONE');
      await status(runId).toBe('done');
      expect(closes(runId)).toHaveLength(1);
    });

    it('serializes behind one that still needs its skill prepared', async () => {
      const runId = await start();
      const live = await session();
      send(runId, '/probe-skill second');
      send(runId, 'third');

      live.finishTurn('CEZ:DONE');
      expect(live.open).toBe(true);
      expect(held(runId)).toEqual(['third']);
      expect(live.sent).toEqual([]); // really on the async path
      // Sent while the first is still preparing: it queues behind, never overtakes.
      send(runId, 'fourth');
      await expect.poll(() => live.sent.length, { timeout: 15_000 }).toBe(1);
      expect(live.sent[0]).toContain('second');

      live.finishTurn('CEZ:DONE');
      expect(live.sent[1]).toContain('third');
      live.finishTurn('CEZ:DONE');
      expect(live.sent[2]).toContain('fourth');
      live.finishTurn('CEZ:DONE');
      await status(runId).toBe('done');
      expect(events(runId, 'lifecycle').filter((m) => m.includes('while preparing'))).toEqual([]);
    });

    it('still resumes a one-shot backend with it once the session ends', async () => {
      fake.oneShot = true;
      const runId = await start();
      const live = await session();
      send(runId, 'follow up');

      live.finishTurn('CEZ:DONE');
      expect(live.sent).toEqual([]);
      const next = await session(1);
      expect(next.spec.userPrompt).toContain('follow up');
      expect(held(runId)).toBeUndefined();
    });
  });

  it('keeps a CEZ:ASK that ended the turn, and names it to the next one', async () => {
    const runId = await startStep();
    const live = await session();
    send(runId, 'also this');
    const ask = { questions: [{ header: 'db', question: 'Which db?', options: [{ label: 'pg' }, { label: 'sqlite' }] }] };
    live.finishTurn(`one question\nCEZ:ASK ${JSON.stringify(ask)}`);
    expect(store.getRun(runId)?.asks).toHaveLength(1);
    expect(live.sent[0]).toContain('also this');
    expect(live.sent[0]).toContain('Your open questions');
  });

  it('keeps the order on a steering backend when the first needs its skill prepared', async () => {
    fake.steering = true;
    // A continuation takes messages while its session is still launching.
    const runId = await startContinuation();
    expect(manager!.deferMessage(runId, text('/probe-skill first'))).toBe(true);
    expect(manager!.deferMessage(runId, text('second'))).toBe(true);
    const live = await session();
    expect(manager!.sendMessage(runId, text('third'))).toBe(true);
    await expect.poll(() => live.sent.length, { timeout: 15_000 }).toBe(3);
    expect(live.sent.map((m) => /first|second|third/.exec(m)?.[0])).toEqual(['first', 'second', 'third']);
  });

  it('sends a held message unprepared when preparing it throws', async () => {
    const runId = await startStep();
    const live = await session();
    send(runId, '/probe-skill go');
    vi.spyOn(manager as unknown as { provisionTaskSkills: () => Promise<never> }, 'provisionTaskSkills')
      .mockRejectedValue(new Error('disk'));
    live.finishTurn('CEZ:DONE');
    await expect.poll(() => live.sent.length, { timeout: 15_000 }).toBe(1);
  });

  it('holds an auto-land failure for the turn that started while landing', async () => {
    const runId = await startStep();
    const live = await session();
    live.finishTurn('ready');
    expect(manager!.sendMessage(runId, text('one more'))).toBe(true);
    const internals = manager as unknown as {
      active: Map<string, { autoLand?: unknown }>;
      landNow: () => Promise<unknown>;
      landWithAgent: (id: string, state: unknown, step: string, close: () => void) => Promise<unknown>;
    };
    const state = internals.active.get(runId)!;
    state.autoLand = { attempts: 0, baseLabel: 'main' };
    vi.spyOn(internals, 'landNow').mockResolvedValue({ result: 'failed', stage: 'commit', error: 'hook said no' });
    const close = vi.fn();
    await internals.landWithAgent(runId, state, 'a', close);
    expect(close).not.toHaveBeenCalled();
    live.finishTurn('noted');
    expect(live.sent[1]).toContain('hook said no');
  });

  it('acks a held child report that has to resume the run instead', async () => {
    const runId = await startStep();
    const live = await session();
    const onDelivered = vi.fn();
    manager!.deferMessage(runId, text('child report'), {}, { engine: { onDelivered } });
    live.end();
    const next = await session(1);
    expect(next.spec.userPrompt).toContain('child report');
    expect(onDelivered).toHaveBeenCalledOnce();
  });

  it('delivers at an intermediate step before closing it', async () => {
    const runId = manager!.startRun(
      { name: 'two', source: 'file', steps: [{ id: 'a', name: 'A', prompt: '{{task}}' }, { id: 'b', name: 'B', prompt: 'next' }] },
      { task: 'go', runner: 'claude' },
    ).id;
    const first = await session();
    send(runId, 'also this');
    first.finishTurn('step done');
    expect(first.sent[0]).toContain('also this');
    expect(fake.sessions).toHaveLength(1);
    first.finishTurn('and that');
    await session(1);
  });

  it('keeps an engine message out of the preview and the thread', async () => {
    const runId = await startStep();
    const live = await session();
    const onDelivered = vi.fn();
    expect(manager!.deferMessage(runId, text('child report'), {}, { engine: { onDelivered } })).toBe(true);
    expect(held(runId)).toBeUndefined();

    live.finishTurn('CEZ:DONE');
    expect(live.sent[0]).toContain('child report');
    expect(onDelivered).toHaveBeenCalledOnce();
    expect(events(runId, 'user-message')).not.toContain('child report');
  });

  it('previews attachments as a count, never as bytes', async () => {
    const runId = await startStep();
    await session();
    const image = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'aGVsbG8=' } };
    expect(manager!.deferMessage(runId, [...text('look'), image])).toBe(true);
    expect(store.getRun(runId)?.deferredMessages).toEqual([
      { id: expect.any(String), text: 'look', imageCount: 1, createdAt: expect.any(String) },
    ]);
  });

  it('a restart clears the preview of messages the previous process was holding', async () => {
    const runId = await startStep();
    await session();
    send(runId, 'held');
    expect(held(runId)).toEqual(['held']);
    manager!.dispose();
    manager = new RunManager(store, repoRoot);
    // Settled, so recovery has nothing to resume: only the preview is under test.
    store.updateRun(runId, { status: 'done' });
    await manager.recover();
    expect(held(runId)).toBeUndefined();
  });
});
