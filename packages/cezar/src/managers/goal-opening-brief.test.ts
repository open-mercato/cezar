import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentRunner, AgentRunSpec, AgentSession } from '../core/agent-runner.ts';
import type { RunRecord } from '../runs/store.ts';
import { ManagerEngine } from './engine.ts';
import { GoalsStore } from './goals-store.ts';
import { goalChatPrompt } from './prompts.ts';
import { ManagerStore } from './store.ts';

const at = '2026-11-01T10:00:00.000Z';

describe('new goal start opening brief and workingGoalIds', () => {
  let home: string;
  let engine: ManagerEngine | undefined;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-goal-opening-'));
    vi.stubEnv('CEZ_HOME', home);
  });

  afterEach(async () => {
    await engine?.shutdown();
    engine = undefined;
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  async function setup() {
    const goals = new GoalsStore(() => {});
    const store = new ManagerStore(() => {});
    const runs: RunRecord[] = [];
    const turns: AgentRunSpec[] = [];
    const finish: Array<(text?: string) => void> = [];
    const runner = {
      backend: 'claude',
      startSession(spec: AgentRunSpec, emit?: (event: AgentEvent) => void) {
        turns.push(spec);
        let done!: () => void;
        const result = new Promise((resolve) => {
          done = () => resolve({ text: '', toolCalls: [], tokensUsed: 0 });
        });
        finish.push((text) => {
          if (text) emit?.({ type: 'text', text });
          done();
        });
        return { result, sendMessage: () => false, end: done, interrupt: done, open: true } as unknown as AgentSession;
      },
    } as unknown as AgentRunner;
    const project = { id: 'demo', name: 'Demo', root: home, available: true, runs: () => runs, automationFailures: () => [] };
    const forward = vi.fn(async () => new Response(JSON.stringify({ id: 'run-new-1' }), { status: 201 }));
    engine = new ManagerEngine({
      store,
      goalsStore: goals,
      emit: () => {},
      projects: async () => [project],
      github: {
        list: async () => ({ available: true, issues: [], prs: [] }),
        refStatus: async () => ({ available: true, prs: {}, issues: {}, recheckAfterMs: null }),
      },
      defaultRunner: async () => 'claude',
      accountError: async () => null,
      costVisible: () => true,
      runnerFor: () => runner,
      request: forward,
    });
    const manager = await engine.create({
      name: 'Demo Workspace',
      instructions: '',
      projects: ['demo'],
      cronMinutes: 0,
      runner: 'claude',
    });
    if ('error' in manager) throw new Error(manager.error);
    return { engine, store, goals, manager, runs, turns, finish };
  }

  it('exposes workingGoalIds while a goal turn is active or queued and clears it on settle', async () => {
    const { engine: eng, goals, manager, turns, finish } = await setup();
    const g1 = goals.create(manager.id, { title: 'Add CSV export', kind: 'once' }, at);
    const g2 = goals.create(manager.id, { title: 'Audit webhook retries', kind: 'once' }, at);

    expect((await eng.summary(manager.id))?.workingGoalIds).toBeUndefined();

    eng.sendGoalMessage(manager.id, g1.id, 'Start the CSV export');
    eng.sendGoalMessage(manager.id, g2.id, 'Audit retries next');

    await vi.waitFor(() => expect(turns.length).toBe(1));
    const during = await eng.summary(manager.id);
    expect(during?.workingGoalIds).toEqual(expect.arrayContaining([g1.id, g2.id]));
    expect(turns[0]?.userPrompt).toContain('opening reply for a newly started goal');

    finish[0]?.('Understood — starting the CSV export now.');
    await vi.waitFor(() => expect(turns.length).toBe(2));
    const afterFirst = await eng.summary(manager.id);
    expect(afterFirst?.workingGoalIds).toEqual([g2.id]);

    finish[1]?.('Understood — auditing webhook retries now.');
    await vi.waitFor(async () => expect((await eng.summary(manager.id))?.workingGoalIds).toBeUndefined());
  });

  it('seeds an opening brief on goalCreatedByTurn and attaches linked tasks as startedTasks', async () => {
    const { engine: eng, goals, manager, runs, turns, finish } = await setup();
    runs.push({
      id: 'run-csv-1',
      title: 'Stream invoice CSV route',
      task: 'Stream invoice CSV route',
      workflow: 'quick-task',
      status: 'running',
      createdAt: at,
      steps: [],
      tokensUsed: 0,
      archived: false,
    } as unknown as RunRecord);

    // Start a workspace chat turn so we have a live turn token.
    eng.send(manager.id, 'Create a goal for CSV export');
    await vi.waitFor(() => expect(turns.length).toBe(1));
    const token = turns[0]?.env?.CEZ_MANAGER_TURN_TOKEN;
    expect(token).toBeTruthy();

    const created = goals.create(manager.id, {
      title: 'Add CSV export',
      kind: 'once',
      purpose: 'Export monthly invoices as streaming CSV',
    }, at);
    eng.goalCreatedByTurn(manager.id, created, token!);

    const initialMessages = goals.allMessages(manager.id, created.id);
    // The thread opens with the user's own words, where they said them, instead of a notice.
    expect(initialMessages[0]).toMatchObject({ kind: 'user', text: 'Create a goal for CSV export', via: 'the workspace chat' });
    expect(initialMessages.some((m) => m.kind === 'notice')).toBe(false);
    const brief = initialMessages.find((m) => m.kind === 'assistant');
    expect(brief?.kind).toBe('assistant');
    if (brief?.kind === 'assistant') {
      expect(brief.text).toContain('**Goal:** Export monthly invoices as streaming CSV');
      expect(brief.text).not.toContain('Understood');
      expect(brief.startedTasks).toBeUndefined();
    }

    // Linking a task during the same turn updates the opening brief with startedTasks.
    const linked = await eng.goalTask(manager.id, { goalId: created.id, projectId: 'demo', runId: 'run-csv-1' }, token);
    expect('linked' in linked && linked.linked).toBe(true);

    const updatedMessages = goals.allMessages(manager.id, created.id);
    const updatedBrief = updatedMessages.find((m) => m.kind === 'assistant');
    expect(updatedBrief?.kind).toBe('assistant');
    if (updatedBrief?.kind === 'assistant') {
      expect(updatedBrief.startedTasks).toEqual([{ projectId: 'demo', runId: 'run-csv-1', title: 'Stream invoice CSV route' }]);
      expect(updatedBrief.text).toContain('Stream invoice CSV route');
    }

    finish[0]?.('Created the goal and started the task.');
  });

  it('writes the opening summary in one fixed shape from goal create --step/--ask/--done', async () => {
    const { engine: eng, goals, manager, turns, finish } = await setup();
    eng.send(manager.id, 'Send leads a weekly digest');
    await vi.waitFor(() => expect(turns.length).toBe(1));
    const created = goals.create(manager.id, { title: 'Weekly digest', kind: 'once', purpose: 'Leads get a short Monday digest.' }, at);
    eng.goalCreatedByTurn(manager.id, created, turns[0]!.env!.CEZ_MANAGER_TURN_TOKEN!, 'last', {
      steps: ['Collect merged PRs', 'Draft the template'],
      asks: ['Approve the test email'],
      done: ['It arrives every Monday'],
    });
    const brief = goals.allMessages(manager.id, created.id).find((m) => m.kind === 'assistant');
    expect(brief?.kind === 'assistant' && brief.text).toBe([
      '**Goal:** Leads get a short Monday digest.',
      '**Plan**\n1. Collect merged PRs\n2. Draft the template',
      '**I’ll ask you to**\n- Approve the test email',
      '**Done when**\n- It arrives every Monday',
      'I’ll start on step 1 and report back here.',
    ].join('\n\n'));
    finish[0]?.('Created the goal.');
  });

  it('keeps the "Started from" notice when no user message asked for the goal', async () => {
    const { engine: eng, goals, manager, turns, finish } = await setup();
    eng.send(manager.id, 'Create a goal');
    await vi.waitFor(() => expect(turns.length).toBe(1));
    const created = goals.create(manager.id, { title: 'Weekly digest', kind: 'once' }, at);
    eng.goalCreatedByTurn(manager.id, created, turns[0]!.env!.CEZ_MANAGER_TURN_TOKEN!, 'not-a-message');
    const thread = goals.allMessages(manager.id, created.id);
    expect(thread.some((m) => m.kind === 'user')).toBe(false);
    expect(thread[0]).toMatchObject({ kind: 'notice', text: 'Started from the workspace chat.' });
    finish[0]?.('Created the goal.');
  });

  it('keeps a turn-created goal with only its seeded opening brief directly deletable', async () => {
    const { engine: eng, goals, manager, turns, finish } = await setup();
    eng.send(manager.id, 'Create a goal for CSV export');
    await vi.waitFor(() => expect(turns.length).toBe(1));
    const token = turns[0]?.env?.CEZ_MANAGER_TURN_TOKEN;
    const created = goals.create(manager.id, { title: 'Add CSV export', kind: 'once' }, at);
    eng.goalCreatedByTurn(manager.id, created, token!);
    expect(goals.allMessages(manager.id, created.id).some((m) => m.kind === 'assistant')).toBe(true);
    expect(goals.nonEmptyReasons(manager.id, created.id)).toEqual([]);
    expect(goals.remove(manager.id, created.id)).toBe(true);
    finish[0]?.('Created the goal.');
  });

  it('attaches a task created with --goal during a goal chat turn to the final reply as startedTasks', async () => {
    const { engine: eng, goals, manager, turns, finish } = await setup();
    const goal = goals.create(manager.id, { title: 'Add CSV export', kind: 'once' }, at);
    eng.sendGoalMessage(manager.id, goal.id, 'Start the CSV export');
    await vi.waitFor(() => expect(turns.length).toBe(1));
    const token = turns[0]?.env?.CEZ_MANAGER_TURN_TOKEN;
    const created = await eng.createTask(manager.id, { projectId: 'demo', task: 'Stream the invoice CSV', title: 'Stream invoice CSV route', goalId: goal.id }, undefined, true, undefined, token);
    expect(created).toMatchObject({ goal: { id: goal.id } });
    finish[0]?.('Started the CSV task.');
    await vi.waitFor(() => {
      const reply = goals.allMessages(manager.id, goal.id).find((m) => m.kind === 'assistant' && !m.streaming);
      expect(reply?.kind === 'assistant' && reply.startedTasks).toEqual([{ projectId: 'demo', runId: 'run-new-1', title: 'Stream invoice CSV route' }]);
    });
  });

  it('asks for the opening reply only on a goal\'s first turn, never after a seeded brief', async () => {
    const { engine: eng, goals, manager, turns, finish } = await setup();
    const goal = goals.create(manager.id, { title: 'Add CSV export', kind: 'once' }, at);
    eng.sendGoalMessage(manager.id, goal.id, 'Start the CSV export');
    await vi.waitFor(() => expect(turns.length).toBe(1));
    expect(turns[0]?.userPrompt).toContain('opening reply for a newly started goal');
    finish[0]?.('Understood — starting now.');
    await vi.waitFor(() => expect(goals.allMessages(manager.id, goal.id).some((m) => m.kind === 'assistant' && !m.streaming)).toBe(true));
    eng.sendGoalMessage(manager.id, goal.id, 'How is it going?');
    await vi.waitFor(() => expect(turns.length).toBe(2));
    expect(turns[1]?.userPrompt).not.toContain('opening reply for a newly started goal');
    finish[1]?.('Still going.');

    eng.send(manager.id, 'Create a goal for webhook retries');
    await vi.waitFor(() => expect(turns.length).toBe(3));
    const seeded = goals.create(manager.id, { title: 'Audit webhook retries', kind: 'once' }, at);
    eng.goalCreatedByTurn(manager.id, seeded, turns[2]!.env!.CEZ_MANAGER_TURN_TOKEN!);
    eng.sendGoalMessage(manager.id, seeded.id, 'Begin with the retry queue');
    finish[2]?.('Created the goal.');
    await vi.waitFor(() => expect(turns.length).toBe(4));
    expect(turns[3]?.userPrompt).not.toContain('opening reply for a newly started goal');
    finish[3]?.('Looking at the retry queue.');
  });

  it('never asks for the opening reply on a checklist removal turn', async () => {
    const { engine: eng, goals, manager, runs, turns, finish } = await setup();
    runs.push({ id: 'run-item-1', title: 'Check the fixture', task: 'Check the fixture', workflow: 'quick-task', status: 'running', createdAt: at, steps: [], tokensUsed: 0, archived: false } as unknown as RunRecord);
    const goal = goals.create(manager.id, { title: 'Verify the callback', kind: 'once' }, at);
    const added = goals.addChecklistItem(manager.id, goal.id, { title: 'Check the fixture', addedBy: 'user', task: { projectId: 'demo', runId: 'run-item-1' } }, at);
    if (!added || 'error' in added) throw new Error('checklist fixture unavailable');
    expect(goals.allMessages(manager.id, goal.id).some((m) => m.kind === 'assistant')).toBe(false);
    const request = await eng.requestGoalItemRemoval(manager.id, goal.id, added.item.id);
    if ('error' in request) throw new Error(request.error);
    await vi.waitFor(() => expect(turns.length).toBe(1));
    expect(turns[0]?.userPrompt).not.toContain('opening reply for a newly started goal');
    finish[0]?.('Removed the item.');
  });

  it('says the split-out task moved here under its own title, without repeating the split notice', async () => {
    const { engine: eng, goals, store, manager, runs } = await setup();
    runs.push({ id: 'run-split-1', title: 'Tune the search index', task: 'Tune the search index', workflow: 'quick-task', status: 'running', createdAt: at, steps: [], tokensUsed: 0, archived: false } as unknown as RunRecord);
    const from = goals.create(manager.id, { title: 'Keep pull requests reviewed', kind: 'once' }, at);
    goals.linkTask(manager.id, from.id, { projectId: 'demo', runId: 'run-split-1' }, at);
    const proposed = await eng.propose(manager.id, { action: { type: 'split', goalId: from.id, title: 'Speed up search', projectId: 'demo', runId: 'run-split-1' } });
    if ('error' in proposed) throw new Error(proposed.error);
    expect(store.message(manager.id, proposed.actionId)).toMatchObject({ kind: 'action', status: 'pending' });
    await eng.decide(manager.id, proposed.actionId, 'approve', {}, false, 'own-goal');
    const own = goals.list(manager.id).find((goal) => goal.title === 'Speed up search');
    const brief = goals.allMessages(manager.id, own!.id).find((m) => m.kind === 'assistant');
    expect(brief?.kind).toBe('assistant');
    if (brief?.kind !== 'assistant') return;
    expect(brief.startedTasks).toEqual([{ projectId: 'demo', runId: 'run-split-1', title: 'Tune the search index' }]);
    expect(brief.text).toContain('Moved “Tune the search index” here.');
    expect(brief.text).not.toContain('Started');
    expect(brief.text).not.toContain('Split out of');
  });

  it('includes opening brief guidance in goalChatPrompt only when opening is true', () => {
    const goal = {
      id: 'g-1',
      managerId: 'ws-1',
      title: 'Add CSV export',
      kind: 'once' as const,
      status: 'active' as const,
      createdAt: at,
      updatedAt: at,
      taskRefs: [],
      routineRefs: [],
    };
    const opening = goalChatPrompt(goal, 'Start now', [], undefined, [], undefined, true);
    expect(opening).toContain('opening reply for a newly started goal');
    for (const heading of ['**Goal:**', '**Plan**', '**I’ll ask you to**', '**Done when**']) expect(opening).toContain(heading);
    expect(goalChatPrompt(goal, 'Follow up', [], undefined, [], undefined, false)).not.toContain('opening reply for a newly started goal');
  });
});
