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
  let raises = true;
  const previous = process.env.CEZ_HOME;
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  const waiting = { id: 'new-run', title: 'Synthetic task', status: 'waiting', workflow: 'quick-task', createdAt: at(0), steps: [], tokensUsed: 0 } as unknown as RunRecord;
  let current: RunRecord = waiting;
  const project: ManagerProjectSource = { id: 'alpha', name: 'alpha', root: '/alpha', available: true, runs: () => [current], automationFailures: () => [] };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-unmarked-relay-'));
    process.env.CEZ_HOME = home;
    surfaced.length = 0;
    raises = true;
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
        return raises;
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

    // The follow's own catch-up already asked once, for the wait it found.
    await expect.poll(() => surfaced.length).toBe(1);
    current = { ...waiting, waitingSince: at(1_000) } as RunRecord;
    engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);
    expect(surfaced).toEqual(['alpha/new-run', 'alpha/new-run']);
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
    // The task's question reaches the chat as an answerable card linked to it, not a "waiting for your reply" status.
    const cards = store.messages(id).filter((message) => message.kind === 'assistant' && message.ask);
    expect(cards).toHaveLength(1);
    const card = cards[0]?.kind === 'assistant' ? cards[0] : undefined;
    expect(card?.ask?.about).toEqual([{ task: 'alpha/new-run', ask: 'cezar-next-step' }]);
    expect(card?.ask?.questions[0]?.question).toBe('How should it go on?');
    expect(card?.ask?.questions[0]?.options.map((option) => option.label)).toEqual(['Continue with the next step', 'Finish the task now']);
    expect(card?.text).not.toContain('waiting for your reply');
    const followups = store.state(id).followups.map((entry) => entry.line).join('\n');
    expect(followups).toContain('do not relay it again');
  });

  it('a wait with no question is a quiet line for the manager, never "needs you"', async () => {
    raises = false;
    const created = await engine.create({ instructions: 'Watch my tasks', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    await engine.createTask(id, { projectId: 'alpha', task: 'Synthetic task' });
    current = { ...waiting, waitingSince: at(1_000) } as RunRecord;
    engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);
    expect(surfaced.at(-1)).toBe('alpha/new-run');
    const reports = store.messages(id).filter((message) => message.kind === 'assistant' && message.taskReport);
    expect(reports).toHaveLength(1);
    const report = reports[0]?.kind === 'assistant' ? reports[0] : undefined;
    expect(report?.text).not.toContain('waiting for your reply');
    expect(report?.text).not.toContain('Needs you');
    expect(report?.important).toBeUndefined();
    expect(report?.headline).toBeUndefined();
    expect(report?.ask).toBeUndefined();
    // The manager still wakes to decide, and For you leaves the wait to it.
    expect(store.state(id).followups.map((entry) => entry.line).join('\n')).toContain('its turn ended without a question for you');
    expect(engine.managerHandlesWait('alpha', current)).toBe(true);
  });

  it('a wait whose own follow-up turn fills the hourly bound stays the manager\'s on For you', async () => {
    raises = false;
    const created = await engine.create({ instructions: 'Watch my tasks', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    await engine.createTask(id, { projectId: 'alpha', task: 'Synthetic task' });
    store.updateState(id, (state) => ({ ...state, follows: { ...state.follows, 'alpha/new-run': { ...state.follows['alpha/new-run']!, turns: Array.from({ length: 4 }, () => at(0)) } } }));
    current = { ...waiting, waitingSince: at(1_000) } as RunRecord;
    engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);
    expect(store.state(id).follows['alpha/new-run']?.turns).toHaveLength(5);
    const report = store.messages(id).find((message) => message.kind === 'assistant' && message.taskReport);
    expect(report?.kind === 'assistant' ? report.important : undefined).toBeUndefined();
    expect(engine.managerHandlesWait('alpha', current)).toBe(true);
  });

  it('gives a handed-off wait back to For you when its manager is deactivated, and keeps it there on reactivation', async () => {
    raises = false;
    const created = await engine.create({ instructions: 'Watch my tasks', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    await engine.createTask(id, { projectId: 'alpha', task: 'Synthetic task' });
    current = { ...waiting, waitingSince: at(1_000) } as RunRecord;
    engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);
    expect(engine.managerHandlesWait('alpha', current)).toBe(true);
    // Deactivating drops the queued follow-up turn, so nobody would act on the wait.
    await engine.update(id, { active: false });
    expect(store.state(id).followups).toHaveLength(0);
    expect(engine.managerHandlesWait('alpha', current)).toBe(false);
    await engine.update(id, { active: true });
    expect(engine.managerHandlesWait('alpha', current)).toBe(false);
  });

  // A quiet line is only right when the manager will act: else nobody hears the wait (review of PR 3071).
  type Step = (id: string) => Promise<void> | void;
  const blocks: Array<[string, Step, Step]> = [
    ['follow-ups are off', async (id) => { await engine.update(id, { followUp: false }); }, async (id) => { await engine.update(id, { followUp: true }); }],
    ['the manager is inactive', (id) => { store.update(id, (manager) => ({ ...manager, inactive: { since: at(0) } })); }, (id) => { store.update(id, ({ inactive: _inactive, ...manager }) => manager); }],
    ['the task used up its follow-up turns this hour', (id) => {
      store.updateState(id, (state) => ({ ...state, follows: { ...state.follows, 'alpha/new-run': { ...state.follows['alpha/new-run']!, turns: Array.from({ length: 5 }, () => at(0)) } } }));
    }, (id) => {
      store.updateState(id, (state) => ({ ...state, follows: { ...state.follows, 'alpha/new-run': { ...state.follows['alpha/new-run']!, turns: [] } } }));
    }],
  ];
  for (const [why, block, unblock] of blocks) {
    it(`reports a plain wait as important when ${why}, and the manager never takes it on nothing`, async () => {
      raises = false;
      const created = await engine.create({ instructions: 'Watch my tasks', projects: 'all', cronMinutes: 0 });
      if ('error' in created) throw new Error(created.error);
      const id = created.id;
      await engine.createTask(id, { projectId: 'alpha', task: 'Synthetic task' });
      await block(id);
      current = { ...waiting, waitingSince: at(1_000) } as RunRecord;
      engine.taskChanged('alpha', join(home, 'data'), current, () => undefined);
      const reports = store.messages(id).filter((message) => message.kind === 'assistant' && message.taskReport);
      expect(reports).toHaveLength(1);
      const report = reports[0]?.kind === 'assistant' ? reports[0] : undefined;
      expect(report?.important).toBe(true);
      expect(report?.text).toContain("Stopped, waiting for a reply: its turn ended without a question, and its manager won't follow up.");
      expect(engine.managerHandlesWait('alpha', current)).toBe(false);
      // No turn ever took this wait: it stays the user's once the gate reopens.
      await unblock(id);
      expect(engine.managerHandlesWait('alpha', current)).toBe(false);
    });
  }

  it('routine: a routine task waiting on its card reaches the linked manager, else the project\'s workspace, with its ask id', async () => {
    const workspace = await engine.create({ instructions: 'Watch my tasks', projects: 'all', cronMinutes: 0 });
    const linked = await engine.create({ instructions: 'Run my routines', projects: ['alpha'], cronMinutes: 0 });
    if ('error' in workspace || 'error' in linked) throw new Error('create failed');
    const askedAt = at(1_000);
    const routineWait = (id: string) => ({
      ...waiting, id, askParked: true, waitingSince: askedAt,
      automationTrigger: { automationId: 'auto-1', automationRevision: 1, receiptId: 'receipt-1', trigger: 'schedule', occurrenceAt: askedAt },
      attentionRequest: { requestId: 'req-1', askedAt, questions: [{ question: 'How should it go on?' }] },
      asks: [{ requestId: 'req-1', cardId: 'cezar-next-step', askedAt, questions: [{ header: 'Next step', question: 'How should it go on?', options: [{ label: 'Continue with the next step' }, { label: 'Finish the task now' }] }] }],
    }) as unknown as RunRecord;
    const cardOf = (managerId: string) => store.messages(managerId).find((message) => message.kind === 'assistant' && message.ask);

    current = routineWait('routine-linked');
    expect(engine.followRoutineWait(linked.id, 'alpha', current)).toBe(true);
    await expect.poll(() => cardOf(linked.id)?.kind === 'assistant' ? cardOf(linked.id) : undefined).toBeDefined();
    const card = cardOf(linked.id);
    expect(card?.kind === 'assistant' ? card.ask?.about : undefined).toEqual([{ task: 'alpha/routine-linked', ask: 'cezar-next-step' }]);
    expect(engine.followRoutineWait(linked.id, 'alpha', current)).toBe(false);

    // No linked manager: the manager naming the project wins over one connected to every project.
    current = routineWait('routine-unlinked');
    expect(engine.followRoutineWait(undefined, 'alpha', current)).toBe(true);
    expect(store.state(linked.id).follows['alpha/routine-unlinked']).toBeDefined();
    expect(store.state(workspace.id).follows['alpha/routine-unlinked']).toBeUndefined();
    // Elsewhere the workspace connected to every project takes it; a run not waiting follows nothing.
    expect(engine.followRoutineWait(undefined, 'beta', routineWait('elsewhere'))).toBe(true);
    expect(store.state(workspace.id).follows['beta/elsewhere']).toBeDefined();
    expect(engine.followRoutineWait(undefined, 'alpha', { ...waiting, id: 'running-run', status: 'running' } as RunRecord)).toBe(false);

    // The linked manager hears the outcome as a routine report: its follow carries waits only.
    // The workspace fallback has no report, so its follow hears the outcome too.
    expect(store.state(linked.id).follows['alpha/routine-linked']?.waitsOnly).toBe(true);
    expect(store.state(linked.id).follows['alpha/routine-unlinked']?.waitsOnly).toBeUndefined();
    const reportsOf = (runId: string) => store.messages(linked.id).filter((message) => message.kind === 'assistant' && message.taskReport?.runId === runId && message.taskReport.state === 'done');
    for (const runId of ['routine-linked', 'routine-unlinked']) {
      const done = { ...routineWait(runId), status: 'done', askParked: false, asks: [], attentionRequest: undefined, finishedAt: at(5_000) } as unknown as RunRecord;
      engine.taskChanged('alpha', join(home, 'no-data'), done, () => done);
    }
    expect(reportsOf('routine-linked')).toHaveLength(0);
    expect(reportsOf('routine-unlinked')).toHaveLength(1);
  });

  it('never asks an unfollowed task, nor one in another project', async () => {
    const created = await engine.create({ instructions: 'Watch my tasks', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    engine.taskChanged('alpha', join(home, 'data'), { ...waiting, id: 'other-run', waitingSince: at(1_000) } as RunRecord, () => undefined);
    expect(surfaced).toEqual([]);
    expect(engine.followsTask('beta', 'new-run')).toBe(false);
  });
});
