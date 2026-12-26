import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveTaskState, type GithubData } from '@open-mercato/cezar-contract';
import type { AgentRunner, AgentSession, RunnerId } from '../core/agent-runner.ts';
import type { RunRecord } from '../runs/store.ts';
import { ManagerEngine } from './engine.ts';
import { GoalsStore } from './goals-store.ts';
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

const failingRunner = {
  ...quietRunner,
  startSession: (): AgentSession => ({
    result: Promise.reject(new Error('synthetic turn failure')),
    sendMessage: () => false,
    end: () => undefined,
    interrupt: () => undefined,
    open: true,
  }) as unknown as AgentSession,
} as unknown as AgentRunner;

/** A task the user filed under a goal, followed by nobody, still reports its park to that goal chat and goes off. */
describe('an unfollowed goal task that parks reports to its goal chat', () => {
  let home: string;
  let store: ManagerStore;
  let goals: GoalsStore;
  let engine: ManagerEngine;
  const previous = process.env.CEZ_HOME;
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  const base = { id: 'user-run', title: 'Synthetic goal task', status: 'running', workflow: 'quick-task', createdAt: at(-60_000), steps: [], tokensUsed: 0 } as unknown as RunRecord;
  let current: RunRecord = base;
  let runner: AgentRunner = quietRunner;
  const project: ManagerProjectSource = { id: 'alpha', name: 'alpha', root: '/alpha', available: true, runs: () => [current], automationFailures: () => [] };

  const asking = (askedAt: string): RunRecord => ({
    ...base,
    status: 'waiting',
    askParked: true,
    waitingSince: askedAt,
    attentionRequest: { requestId: 'req-1', askedAt, questions: [{ question: 'Which option fits?' }] },
    asks: [{ requestId: 'req-1', cardId: 'pick-option', askedAt, questions: [{ header: 'Option', question: 'Which option fits?', options: [{ label: 'First' }, { label: 'Second' }] }] }],
  }) as unknown as RunRecord;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-goal-park-'));
    process.env.CEZ_HOME = home;
    current = base;
    runner = quietRunner;
    store = new ManagerStore(() => undefined);
    goals = new GoalsStore(() => undefined);
    engine = new ManagerEngine({
      goalsStore: goals,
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
      runnerFor: () => runner,
      retryDelayMs: 0,
      followupCoalesceMs: 0,
      request: async () => Response.json({ ok: true }),
      parkReported: (projectId, runId, waitingSince) => {
        if (projectId === 'alpha' && runId === current.id && current.waitingSince === waitingSince) current = { ...current, parkReportedAt: waitingSince };
      },
    });
  });

  afterEach(async () => {
    await engine.shutdown();
    process.env.CEZ_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });

  const setup = async () => {
    const created = await engine.create({ instructions: 'Watch my goals', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const goal = goals.create(created.id, { title: 'Synthetic goal' }, at(-60_000));
    goals.linkTask(created.id, goal.id, { projectId: 'alpha', runId: 'user-run' }, at(-60_000));
    expect(engine.followsTask('alpha', 'user-run')).toBe(false);
    return { id: created.id, goalId: goal.id };
  };

  it('posts its question with the ask id in the goal chat, queues the follow-up, and the task reads off', async () => {
    const { id, goalId } = await setup();
    current = asking(at(0));
    // Before a manager takes it, the park is the user's.
    expect(deriveTaskState(current)).toBe('waiting_on_you');
    engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);

    const reports = goals.allMessages(id, goalId).filter((message) => message.kind === 'assistant' && message.taskReport);
    expect(reports).toHaveLength(1);
    const report = reports[0]?.kind === 'assistant' ? reports[0] : undefined;
    expect(report?.taskReport).toMatchObject({ projectId: 'alpha', runId: 'user-run', state: 'needs-you' });
    expect(report?.text).toContain('Stopped, waiting for a reply');
    expect(report?.text).not.toContain('Needs you');
    expect(report?.ask?.about).toEqual([{ task: 'alpha/user-run', ask: 'pick-option' }]);
    expect(store.state(id).followups.map((entry) => entry.line).join('\n')).toContain('alpha/user-run');
    // Queued is not taken: the park stays the user's until a turn hears it (#3110).
    expect(current.parkReportedAt).toBeUndefined();
    // Off once the follow-up turn heard it: no needs you on its card, its goal Tasks row or For you.
    await vi.waitFor(() => expect(current.parkReportedAt).toBe(current.waitingSince));
    expect(deriveTaskState(current)).toBe('done');

    // The same park heard again posts nothing new.
    engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);
    expect(goals.allMessages(id, goalId).filter((message) => message.kind === 'assistant' && message.taskReport)).toHaveLength(1);
  });

  it('leaves the park the user\'s when the follow-up turn fails (#3110)', async () => {
    const { id } = await setup();
    runner = failingRunner;
    current = asking(at(0));
    engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);
    // The failed turn drops the follow-up into notes without stamping the park.
    await vi.waitFor(() => expect(store.state(id).followups).toHaveLength(0));
    expect(current.parkReportedAt).toBeUndefined();
    expect(deriveTaskState(current)).toBe('waiting_on_you');
  });

  it('reports a review park but leaves it the user\'s: only a turn end goes off', async () => {
    await setup();
    current = { ...asking(at(0)), reviewParked: true } as RunRecord;
    engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);
    expect(current.parkReportedAt).toBeUndefined();
    expect(deriveTaskState(current)).toBe('waiting_on_you');
  });

  it('never replays an old park: a boot sweep finds it already settled', async () => {
    const { id, goalId } = await setup();
    current = asking(at(-60 * 60_000));
    engine.reconcileProject('alpha', join(home, 'data'), [current]);
    expect(goals.allMessages(id, goalId).filter((message) => message.kind === 'assistant' && message.taskReport)).toHaveLength(0);
    expect(engine.followsTask('alpha', 'user-run')).toBe(false);
  });
});
