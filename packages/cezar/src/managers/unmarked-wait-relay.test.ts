import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GithubData } from '@open-mercato/cezar-contract';
import type { AgentRunner, AgentSession, RunnerId } from '../core/agent-runner.ts';
import type { RunRecord } from '../runs/store.ts';
import { ManagerEngine } from './engine.ts';
import { ManagerStore } from './store.ts';
import type { ManagerProjectSource } from './snapshot.ts';

const quietRunner = {
  backend: 'claude',
  startSession: (): AgentSession => ({
    result: Promise.resolve({ text: '', toolCalls: [], tokensUsed: 0 }),
    sendMessage: () => false,
    end: () => undefined,
    interrupt: () => undefined,
    open: true,
  }) as unknown as AgentSession,
  run: () => { throw new Error('unused'); },
  interrupt: async () => undefined,
} as unknown as AgentRunner;

/** A followed task parked on prose has nothing a manager can relay: the engine asks the task to raise a card first. */
describe('a followed task waiting on prose surfaces as a question', () => {
  let home: string;
  let store: ManagerStore;
  let engine: ManagerEngine;
  const surfaced: string[] = [];
  const previous = process.env.CEZ_HOME;
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  const waiting = { id: 'new-run', title: 'Synthetic task', status: 'waiting', workflow: 'quick-task', createdAt: at(0), steps: [], tokensUsed: 0 } as unknown as RunRecord;
  let current: RunRecord = waiting;
  const project: ManagerProjectSource = { id: 'alpha', name: 'alpha', root: '/alpha', available: true, runs: () => [current], automationFailures: () => [] };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-unmarked-relay-'));
    process.env.CEZ_HOME = home;
    surfaced.length = 0;
    current = waiting;
    store = new ManagerStore(() => undefined);
    engine = new ManagerEngine({
      store,
      emit: () => undefined,
      projects: async () => [project],
      github: {
        list: async (): Promise<GithubData> => ({ available: true, issues: [], prs: [] }),
        refStatus: async () => ({ available: true, prs: {}, issues: {}, recheckAfterMs: null }),
      },
      defaultRunner: async (): Promise<RunnerId> => 'claude',
      accountError: async () => null,
      costVisible: () => true,
      runnerFor: () => quietRunner,
      retryDelayMs: 0,
      surfaceUnmarkedWait: (projectId, runId) => {
        surfaced.push(`${projectId}/${runId}`);
        return true;
      },
      request: async (path) => path.endsWith('/runs') ? Response.json({ id: 'new-run' }, { status: 201 }) : Response.json({ ok: true }),
    });
  });

  afterEach(async () => {
    await engine.shutdown();
    process.env.CEZ_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });

  it('asks the task for a card instead of posting "waiting for your reply", then relays the card by its ask id', async () => {
    const created = await engine.create({ instructions: 'Watch my tasks', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    await engine.createTask(id, { projectId: 'alpha', task: 'Synthetic task' });
    expect(engine.followsTask('alpha', 'new-run')).toBe(true);
    expect(engine.followsTask('alpha', 'other-run')).toBe(false);

    current = { ...waiting, waitingSince: at(1_000) } as RunRecord;
    engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);
    // The follow's own catch-up already asked once; the change asks again, idempotent on the task side.
    expect(surfaced.length).toBeGreaterThan(0);
    expect(new Set(surfaced)).toEqual(new Set(['alpha/new-run']));
    const asked = surfaced.length;
    expect(store.messages(id).filter((message) => message.kind === 'assistant' && message.taskReport)).toHaveLength(0);

    const askedAt = at(2_000);
    current = {
      ...waiting,
      askParked: true,
      waitingSince: askedAt,
      attentionRequest: { requestId: 'req-1', askedAt, questions: [{ question: 'How should it go on?' }] },
      asks: [{ requestId: 'req-1', cardId: 'cezar-next-step', askedAt, questions: [{ header: 'Next step', question: 'How should it go on?', options: [{ label: 'Continue with the next step' }, { label: 'Finish the task now' }] }] }],
    } as unknown as RunRecord;
    engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);
    expect(surfaced).toHaveLength(asked);
    const followups = store.state(id).followups.map((entry) => entry.line).join('\n');
    expect(followups).toContain('"about":[{"task":"alpha/new-run","ask":"cezar-next-step"}]');
  });
});
