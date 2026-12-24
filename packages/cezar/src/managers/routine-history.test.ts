import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { routineIdOf, type AutomationDefinition, type Manager, type ManagerMessage, type PastRoutine } from '@open-mercato/cezar-contract';
import { AutomationStore } from '../automations/store.ts';
import type { RunRecord } from '../runs/store.ts';
import { GoalsStore } from './goals-store.ts';
import { buildWorkspaceRoutines, type ProjectRoutineSource } from './routines.ts';

// Editing, moving or deleting an automation never hides its earlier runs from its goal's thread.

const NOW = new Date('2026-12-10T12:00:00.000Z');
const AT = '2026-12-10T11:00:00.000Z';
const LINKED = '2026-12-01T00:00:00.000Z';

const manager = (): Manager => ({
  id: 'm1', name: 'Workspace', instructions: '', avatar: 0, projects: ['p1', 'p2'], cronMinutes: 0, jobs: [],
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
});

const taskRun = (id: string, at: string): RunRecord => ({
  id, title: 'Sample task', workflow: 'quick-task', status: 'done', archived: false, steps: [],
  createdAt: at, finishedAt: at,
} as unknown as RunRecord);

type Input = Omit<AutomationDefinition, 'id' | 'revision' | 'createdAt' | 'updatedAt'>;
const scheduled: Input = {
  name: 'Sample routine', enabled: true, kind: 'schedule',
  schedule: { type: 'daily', hour: 9, minute: 0 },
  task: { workflow: 'quick-task', prompt: 'Do the sample work' },
} as Input;

describe('automation run history across edits', () => {
  let home: string;
  let projects: ProjectRoutineSource[];
  let stores: Record<string, AutomationStore>;
  let goals: GoalsStore;
  let goalId: string;
  let automationId: string;

  const reportMessage = (projectId: string, id: string, runId: string): ManagerMessage => ({
    id: `automation-report:${projectId}/${runId}:success`, seq: 1, at: '2026-12-09T09:05:00.000Z', kind: 'assistant', turn: 'job',
    jobName: 'Sample routine', automationReport: { projectId, automationId: id, runId, outcome: 'success' },
    text: `**Sample routine**\nDone.\n\n[[task:${projectId}/${runId}]]`, streaming: false, commands: [],
  } as ManagerMessage);

  const read = (forGoal = goalId) => {
    const past: PastRoutine[] = [];
    const routines = buildWorkspaceRoutines({
      manager: manager(), goals: goals.list('m1'), messages: goals.allMessages('m1', forGoal), projects, now: NOW,
      filterGoalId: forGoal, onPastRoutine: (entry) => { past.push(entry); },
      goalMessages: (id) => goals.allMessages('m1', id),
    });
    return { routines, past, runIds: [...routines, ...past].flatMap((routine) => routine.runs.map((run) => run.id)) };
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-routine-history-'));
    stores = {};
    projects = ['p1', 'p2'].map((projectId) => {
      const dataDir = join(home, projectId, '.ai/cezar');
      mkdirSync(dataDir, { recursive: true });
      stores[projectId] = AutomationStore.open(dataDir, { now: () => NOW });
      return { projectId, dataDir, runs: [] as RunRecord[] };
    });
    goals = new GoalsStore(() => {});
    goalId = goals.create('m1', { title: 'Sample goal' }, AT).id;
    const created = stores.p1!.create(scheduled);
    automationId = created.id;
    goals.linkRoutine('m1', goalId, { kind: 'automation', projectId: 'p1', automationId }, LINKED);
    // Two earlier rounds: one that found nothing, one that ran a task and reported to the goal.
    stores.p1!.appendLog({ automationId, revision: 1, result: 'no-match', reason: 'Nothing new', ts: '2026-12-09T08:00:00.000Z' });
    stores.p1!.appendLog({ automationId, revision: 1, result: 'launched', runId: 'task-1', ts: '2026-12-09T09:00:00.000Z' });
    projects[0]!.runs.push(taskRun('task-1', '2026-12-09T09:00:00.000Z'));
    goals.persistMessage('m1', goalId, reportMessage('p1', automationId, 'task-1'));
  });

  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  const earlierRuns = () => read().runIds.filter((id) => id !== undefined);
  const reportStays = () => expect(goals.allMessages('m1', goalId).some((message) => message.id === 'automation-report:p1/task-1:success')).toBe(true);

  it('shows both earlier runs before any edit', () => {
    expect(earlierRuns()).toHaveLength(2);
    expect(read().runIds).toContain('run:task-1');
  });

  it('reads a goal report\'s summary as its run\'s line, not the routine\'s bold name', () => {
    const reported = read().routines[0]!.runs.find((run) => run.id === 'run:task-1');
    expect(reported?.result).toBe('Done.');
  });

  it('strips only the routine\'s exact name line: asterisks in the name, an agent\'s own heading kept', () => {
    const add = (runId: string, jobName: string, text: string) => {
      stores.p1!.appendLog({ automationId, revision: 1, result: 'launched', runId, ts: '2026-12-09T10:00:00.000Z' });
      projects[0]!.runs.push(taskRun(runId, '2026-12-09T10:00:00.000Z'));
      goals.persistMessage('m1', goalId, { ...reportMessage('p1', automationId, runId), jobName, text } as ManagerMessage);
    };
    add('task-2', 'Check *all* PRs', '**Check *all* PRs**\nAll green.\n\n[[task:p1/task-2]]');
    add('task-3', 'Sample routine', '**Heading**\nAgent words.\n\n[[task:p1/task-3]]');
    const runs = read().routines[0]!.runs;
    expect(runs.find((run) => run.id === 'run:task-2')?.result).toBe('All green.');
    expect(runs.find((run) => run.id === 'run:task-3')?.result).toBe('**Heading**');
  });

  const edits: Array<[string, Partial<Input>]> = [
    ['name', { name: 'Renamed routine' }],
    ['description', { description: 'Now with a description' }],
    ['prompt', { task: { workflow: 'quick-task', prompt: 'Do different work' } }],
    ['workflow and model', { task: { workflow: 'review-pr', prompt: 'Do the sample work', model: 'sample-model' } }],
    ['schedule', { schedule: { type: 'weekly', day: 1, hour: 7, minute: 30 } } as Partial<Input>],
    ['enabled', { enabled: false }],
    ['script', { prepare: { run: 'node scripts/sample-gate.mjs', agentWhen: 'never' } } as Partial<Input>],
  ];

  it.each(edits)('keeps earlier runs and their report after editing the %s', (_field, change) => {
    const current = stores.p1!.get(automationId)!;
    const { id: _id, revision, createdAt: _c, updatedAt: _u, ...rest } = current;
    stores.p1!.update(automationId, revision, { ...rest, ...change } as Input);
    expect(earlierRuns()).toEqual(expect.arrayContaining(['run:task-1']));
    expect(earlierRuns()).toHaveLength(2);
    reportStays();
  });

  it('keeps earlier runs after changing the report mode', () => {
    stores.p1!.setReport(automationId, { managerId: 'm1', mode: 'none' });
    expect(earlierRuns()).toHaveLength(2);
    reportStays();
  });

  it('keeps earlier runs, with the project they ran in, after moving the routine to another project', () => {
    // The cockpit's move: a copy in the new project, the goal re-linked to it, the old one deleted.
    const copy = stores.p2!.create(scheduled);
    goals.unlinkRoutine('m1', goalId, routineIdOf({ kind: 'automation', projectId: 'p1', automationId }), AT, 'Sample routine');
    goals.linkRoutine('m1', goalId, { kind: 'automation', projectId: 'p2', automationId: copy.id }, AT);
    stores.p1!.delete(automationId);

    const { routines, past } = read();
    expect(past).toEqual([expect.objectContaining({ projectId: 'p1', automationId, name: 'Sample routine', goalId })]);
    expect(past[0]!.runs.map((run) => run.id)).toContain('run:task-1');
    expect(past[0]!.runs.find((run) => run.id === 'run:task-1')!.destination.projectId).toBe('p1');
    reportStays();

    // New runs follow the new settings: they land on the live routine in the new project.
    stores.p2!.appendLog({ automationId: copy.id, revision: 1, result: 'launched', runId: 'task-2', ts: '2026-12-10T09:00:00.000Z' });
    projects[1]!.runs.push(taskRun('task-2', '2026-12-10T09:00:00.000Z'));
    const after = read();
    const live = after.routines.find((routine) => routine.source.kind === 'automation' && routine.source.projectId === 'p2')!;
    expect(live.runs.map((run) => run.id)).toEqual(['run:task-2']);
    expect(live.runs[0]!.destination.projectId).toBe('p2');
    expect(after.past[0]!.runs.map((run) => run.id)).not.toContain('run:task-2');
    expect(routines).toHaveLength(1);
  });

  it('keeps earlier runs after the routine is deleted from the cockpit', () => {
    goals.unlinkRoutine('m1', goalId, routineIdOf({ kind: 'automation', projectId: 'p1', automationId }), AT, 'Sample routine');
    stores.p1!.delete(automationId);
    const { routines, past } = read();
    expect(routines).toEqual([]);
    expect(past.map((entry) => entry.name)).toEqual(['Sample routine']);
    expect(past[0]!.runs).toHaveLength(2);
    reportStays();
  });

  it('keeps earlier runs when the automation is deleted without unlinking it (CLI or manager)', () => {
    stores.p1!.delete(automationId);
    const { past } = read();
    expect(past).toHaveLength(1);
    expect(past[0]!.runs).toHaveLength(2);
  });

  it('recovers runs of an automation that left before goals recorded it, from its reports in the chat', () => {
    // As before the fix: the link was dropped with no record, then the automation was deleted.
    goals.linkRoutine('m1', goalId, { kind: 'automation', projectId: 'p2', automationId: stores.p2!.create(scheduled).id }, AT);
    const plain = goals.list('m1').find((goal) => goal.id === goalId)!;
    expect(plain.routineRefs.some((ref) => ref.kind === 'automation' && ref.automationId === automationId)).toBe(true);
    goals.unlinkRoutine('m1', goalId, routineIdOf({ kind: 'automation', projectId: 'p1', automationId }), AT);
    stores.p1!.delete(automationId);
    const withoutRecord = goals.list('m1').map((goal) => ({ ...goal, pastRoutineRefs: undefined }));
    const past: PastRoutine[] = [];
    buildWorkspaceRoutines({
      manager: manager(), goals: withoutRecord, messages: [], projects, now: NOW, filterGoalId: goalId,
      onPastRoutine: (entry) => { past.push(entry); }, goalMessages: (id) => goals.allMessages('m1', id),
    });
    expect(past).toEqual([expect.objectContaining({ projectId: 'p1', automationId, name: 'Sample routine' })]);
    expect(past[0]!.runs).toHaveLength(2);
  });

  it('keeps the runs from before a move to another goal in the first goal only', () => {
    const other = goals.create('m1', { title: 'Other goal' }, AT).id;
    goals.linkRoutine('m1', other, { kind: 'automation', projectId: 'p1', automationId }, '2026-12-09T10:00:00.000Z');
    stores.p1!.appendLog({ automationId, revision: 1, result: 'no-match', reason: 'Nothing new', ts: '2026-12-10T08:00:00.000Z' });

    const first = read();
    expect(first.routines).toEqual([]);
    expect(first.past[0]!.runs).toHaveLength(2);
    const second = read(other);
    expect(second.routines[0]!.runs).toHaveLength(3);
    expect(second.past).toEqual([]);

    // Linked back, the live routine shows every run once.
    goals.linkRoutine('m1', goalId, { kind: 'automation', projectId: 'p1', automationId }, AT);
    const back = read();
    expect(back.past).toEqual([]);
    expect(back.routines[0]!.runs).toHaveLength(3);
  });

  it('keeps the first goal to its own runs when the routine is deleted after a move to another goal', () => {
    const other = goals.create('m1', { title: 'Other goal' }, AT).id;
    goals.linkRoutine('m1', other, { kind: 'automation', projectId: 'p1', automationId }, '2026-12-09T10:00:00.000Z');
    stores.p1!.appendLog({ automationId, revision: 1, result: 'no-match', reason: 'Nothing new', ts: '2026-12-10T08:00:00.000Z' });
    goals.unlinkRoutine('m1', other, routineIdOf({ kind: 'automation', projectId: 'p1', automationId }), AT, 'Sample routine');
    stores.p1!.delete(automationId);

    expect(read().past[0]!.runs).toHaveLength(2);
    // The other goal keeps only what ran while it held the routine: from its link to the delete.
    expect(read(other).past[0]!.runs.map((run) => run.at)).toEqual(['2026-12-10T08:00:00.000Z']);
  });

  it('records the routine\'s name when it moves to another goal outside the cockpit, then is deleted', () => {
    goals.nameAutomationsWith((projectId, id) => (projectId === 'p1' ? stores.p1!.get(id)?.name : undefined));
    const other = goals.create('m1', { title: 'Other goal' }, AT).id;
    // A CLI or manager move: a plain link to the other goal, no name passed.
    goals.linkRoutine('m1', other, { kind: 'automation', projectId: 'p1', automationId }, '2026-12-09T10:00:00.000Z');
    stores.p1!.appendLog({ automationId, revision: 1, result: 'no-match', reason: 'Nothing new', ts: '2026-12-10T08:00:00.000Z' });
    goals.unlinkRoutine('m1', other, routineIdOf({ kind: 'automation', projectId: 'p1', automationId }), AT);
    stores.p1!.delete(automationId);
    expect(read().past.map((entry) => entry.name)).toEqual(['Sample routine']);
    expect(read(other).past.map((entry) => entry.name)).toEqual(['Sample routine']);
  });

  it('leaves out runs from before the routine was linked to the goal', () => {
    const other = goals.create('m1', { title: 'Other goal' }, AT).id;
    goals.linkRoutine('m1', other, { kind: 'automation', projectId: 'p1', automationId }, '2026-12-09T08:30:00.000Z');
    goals.unlinkRoutine('m1', other, routineIdOf({ kind: 'automation', projectId: 'p1', automationId }), AT, 'Sample routine');
    stores.p1!.delete(automationId);
    // The 08:00 round ran for the first goal; the other goal held it from 08:30.
    expect(read(other).past[0]!.runs.map((run) => run.id)).toEqual(['run:task-1']);
  });
});
