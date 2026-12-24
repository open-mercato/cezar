import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { managerProjectBranchesSchema, type ApplySetupInput, type Goal, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { GoalsStore } from './goals-store.ts';
import { applySetup, markSetupFresh, planSetup, readSetupRecord, recordSortApplied, undoSetup, type SetupProject } from './new-view-setup.ts';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const AT = NOW.toISOString();

function makeManager(over: Partial<Manager> = {}): Manager {
  return {
    id: 'm1',
    name: 'Delivery',
    instructions: '',
    avatar: 0,
    projects: ['p1'],
    cronMinutes: 15,
    jobs: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...over,
  };
}

function makeRun(id: string, over: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    title: `Task ${id}`,
    workflow: 'quick-task',
    status: 'running',
    archived: false,
    steps: [],
    createdAt: '2026-12-01T09:00:00.000Z',
    ...over,
  } as RunRecord;
}

describe('new view first-visit setup (F7)', () => {
  let home: string;
  let prevHome: string | undefined;
  let goals: GoalsStore;
  let project: SetupProject;

  const plan = (managers: Manager[], projects = [project]) =>
    planSetup({ managers, projects, goalsStore: goals, messages: () => [], memoryCount: () => 0, now: NOW });
  const apply = (input: ApplySetupInput) => applySetup(input, { goalsStore: goals, managerExists: (id) => id === 'm1', now: NOW });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-nv-setup-'));
    prevHome = process.env.CEZ_HOME;
    process.env.CEZ_HOME = home;
    goals = new GoalsStore(() => {});
    const tag = { id: 'frontend', name: 'frontend' };
    project = {
      projectId: 'p1',
      name: 'Storefront',
      dataDir: join(home, 'repo/.ai/cezar'),
      runs: [
        makeRun('r1', { tags: [tag] } as Partial<RunRecord>),
        makeRun('r2', { tags: [tag] } as Partial<RunRecord>),
        makeRun('r3', { title: 'Lonely task' }),
        makeRun('r4', { status: 'done', finishedAt: '2026-12-01T10:00:00.000Z' }),
      ],
    };
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
  });

  it('answers new when there is nothing here, and pending with suggestions when there is', () => {
    expect(plan([], [{ ...project, runs: [] }]).status).toBe('new');

    const result = plan([makeManager()]);
    expect(result.status).toBe('pending');
    const keys = result.workspaces[0]!.suggestions.map((s) => s.key);
    expect(keys).toEqual(['tag:frontend', 'open']);
    expect(result.found.openTasks).toBe(3);
  });

  it('is pending while any task has no goal, finished ones included, so the sort files every one', () => {
    const finished = { ...project, runs: [makeRun('old', { status: 'done', finishedAt: '2026-09-01T10:00:00.000Z' })] };
    expect(plan([makeManager()], [finished]).status).toBe('pending');
    const own = goals.create('m1', { title: 'Mine' }, AT);
    goals.linkTask('m1', own.id, { projectId: 'p1', runId: 'old' }, AT);
    expect(plan([makeManager()], [finished]).status).toBe('nothing');
  });

  it('reads a skipped status an earlier preview wrote as unset, so the review is offered again', () => {
    writeFileSync(join(home, 'new-view-setup.json'), JSON.stringify({ version: 1, status: 'skipped', at: AT, created: [] }));
    expect(readSetupRecord().status).toBeUndefined();
    expect(plan([makeManager()]).status).toBe('pending');
  });

  it('a fresh first run is not offered the review, until undo asks for it', async () => {
    expect(markSetupFresh(NOW).status).toBe('fresh');
    expect(plan([makeManager()]).status).toBe('fresh');
    await undoSetup({ goalsStore: goals, manager: () => undefined, resumeRoutines: async () => [] });
    expect(plan([makeManager()]).status).toBe('pending');
  });

  it('never suggests a task already linked to a goal', () => {
    const own = goals.create('m1', { title: 'Mine' }, AT);
    goals.linkTask('m1', own.id, { projectId: 'p1', runId: 'r3' }, AT);
    const tasks = plan([makeManager()]).workspaces[0]!.suggestions.flatMap((s) => s.tasks.map((t) => t.runId));
    expect(tasks).not.toContain('r3');
  });

  it('does not count an open task no workspace can see', () => {
    expect(plan([makeManager({ projects: ['other'] })]).found.openTasks).toBe(0);
  });

  it('applies idempotently: a second apply reuses the goal instead of duplicating it', () => {
    const input: ApplySetupInput = {
      workspaces: [
        {
          managerId: 'm1',
          goals: [{ key: 'tag:frontend', title: 'Frontend', kind: 'once', tasks: [{ projectId: 'p1', runId: 'r1' }, { projectId: 'p1', runId: 'r2' }], routines: [] }],
        },
      ],
    };
    const first = apply(input);
    expect(first.created).toHaveLength(1);
    const second = apply(input);
    expect(second.created).toHaveLength(0);
    expect(second.reused).toBe(1);
    expect(goals.list('m1')).toHaveLength(1);
    expect(goals.list('m1')[0]!.taskRefs.map((r) => r.runId)).toEqual(['r1', 'r2']);
    expect(plan([makeManager()]).status).toBe('applied');
  });

  it('leaves a task the user linked to their own goal meanwhile where it is', () => {
    const own = goals.create('m1', { title: 'Mine' }, AT);
    goals.linkTask('m1', own.id, { projectId: 'p1', runId: 'r1' }, AT);
    const result = apply({
      workspaces: [{ managerId: 'm1', goals: [{ key: 'open', title: 'Open', kind: 'once', tasks: [{ projectId: 'p1', runId: 'r1' }, { projectId: 'p1', runId: 'r3' }], routines: [] }] }],
    });
    expect(result.skipped).toBe(1);
    expect(goals.get('m1', own.id)!.taskRefs.map((r) => r.runId)).toEqual(['r1']);
    const made = goals.get('m1', result.created[0]!.goalId)!;
    expect(made.taskRefs.map((r) => r.runId)).toEqual(['r3']);
  });

  it('skips a workspace whose manager is gone', () => {
    const result = apply({ workspaces: [{ managerId: 'gone', goals: [{ key: 'open', title: 'Open', kind: 'once', tasks: [], routines: [] }] }] });
    expect(result.created).toHaveLength(0);
    expect(goals.list('gone')).toHaveLength(0);
  });

  it('undo removes untouched setup goals, keeps worked-in ones and resumes routines first', async () => {
    const result = apply({
      workspaces: [
        {
          managerId: 'm1',
          goals: [
            { key: 'a', title: 'Untouched', kind: 'ongoing', tasks: [], routines: [{ kind: 'manager-job', jobId: 'j1' }] },
            { key: 'b', title: 'Worked in', kind: 'once', tasks: [{ projectId: 'p1', runId: 'r3' }], routines: [] },
          ],
        },
      ],
    });
    const [untouched, worked] = result.created;
    const own = goals.create('m1', { title: 'User goal' }, AT);
    goals.persistMessage('m1', worked!.goalId, { id: 'msg1', seq: 0, kind: 'user', text: 'hi', at: AT } as ManagerMessage);

    const manager = makeManager();
    const resumeRoutines = vi.fn(async (_manager: Manager, _goal: Goal) => []);
    const undone = await undoSetup({ goalsStore: goals, manager: (id) => (id === 'm1' ? manager : undefined), resumeRoutines });

    expect(undone).toMatchObject({ removed: 1, kept: 1 });
    expect(resumeRoutines).toHaveBeenCalledTimes(1);
    expect(resumeRoutines.mock.calls[0]![1]).toMatchObject({ id: untouched!.goalId });
    expect(goals.get('m1', untouched!.goalId)).toBeUndefined();
    expect(goals.get('m1', worked!.goalId)).toBeDefined();
    expect(goals.get('m1', own.id)).toBeDefined();
    expect(readSetupRecord()).toMatchObject({ created: [] });
    expect(readSetupRecord().status).toBeUndefined();
  });

  it('undo removes a goal holding only cezar notes and reopens the workspaces the sort closed (#2616 review)', async () => {
    const goal = goals.create('m1', { title: 'Nightly' }, AT);
    goals.appendQuietNote('m1', goal.id, 'Nightly belongs to this goal now.', AT);
    recordSortApplied([{ managerId: 'm1', goalId: goal.id }], new Date(AT), { filedGoals: 0, closedWorkspaces: 1 }, ['m2']);
    const reopenWorkspace = vi.fn();
    const undone = await undoSetup({ goalsStore: goals, manager: () => makeManager(), resumeRoutines: async () => [], reopenWorkspace });
    expect(undone).toMatchObject({ removed: 1, kept: 0 });
    expect(reopenWorkspace).toHaveBeenCalledWith('m2');
    expect(readSetupRecord().closedManagerIds).toBeUndefined();
  });

  it('accepts only branch-shaped projectBranches values', () => {
    expect(managerProjectBranchesSchema.safeParse({ p1: 'feature/checkout' }).success).toBe(true);
    expect(managerProjectBranchesSchema.safeParse({ p1: 'release/v1.2.x' }).success).toBe(true);
    for (const bad of ['-upload-pack=x', 'a b', 'a..b', 'a:b', 'x.lock', 'x/', 'x.', 'a@{1}', '.x', 'a/.b', 'a//b', '@']) {
      expect(managerProjectBranchesSchema.safeParse({ p1: bad }).success).toBe(false);
    }
  });

  it('sets a corrupt record aside instead of overwriting it', () => {
    writeFileSync(join(home, 'new-view-setup.json'), '{ not json');
    expect(readSetupRecord()).toEqual({ created: [] });
    expect(existsSync(join(home, 'new-view-setup.json'))).toBe(false);
    expect(readdirSync(home).some((name) => name.startsWith('new-view-setup.json.corrupt-'))).toBe(true);
  });
});
