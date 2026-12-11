import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  deriveTaskState,
  routineIdOf,
  type ApplySetupInput,
  type Goal,
  type GoalRoutineRef,
  type GoalTaskRef,
  type Manager,
  type ManagerMessage,
  type Routine,
  type SetupPlanResponse,
  type SetupResultResponse,
  type SetupRoutine,
  type SetupStatus,
  type SetupSuggestion,
  type SetupTask,
  type SetupWorkspace,
  type TaskState,
} from '@open-mercato/cezar-contract';
import { assertCezarHomeWriteIsSandboxed, cezarHomeDir } from '../paths.ts';
import type { RunRecord } from '../runs/store.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import { GOAL_ROUTINE_REFS_MAX, GOAL_TASK_REFS_MAX, type GoalsStore } from './goals-store.ts';
import { buildWorkspaceRoutines, type ProjectRoutineSource } from './routines.ts';

/**
 * The new view's first-visit step (spec 2026-11-26-manager-workspace, F7). `planSetup` reads what
 * is already here and suggests goals; `applySetup` creates them and records which goals it made in
 * `~/.cezar/new-view-setup.json`, so a second apply reuses them and `undoSetup` removes exactly
 * those it may (a goal worked in since is kept). Runs, managers, jobs and automations are never
 * written, except that undo re-enables a routine its goal had paused: Classic reads none of this.
 */

export interface SetupProject extends ProjectRoutineSource {
  name: string;
}

const OPEN_STATES: ReadonlySet<TaskState> = new Set(['queued', 'in_progress', 'waiting_on_you']);
/** A failed or idle-closed task this recent still reads as open work. */
const RECENT_MS = 14 * 24 * 60 * 60 * 1_000;

const recordSchema = z
  .object({
    version: z.number().optional(),
    // A pre-#2605 `skipped` ("Leave them as they are") reads as unset, so the review is offered again.
    status: z.enum(['applied', 'fresh']).optional().catch(undefined),
    at: z.string().optional().catch(undefined),
    created: z
      .array(z.object({ managerId: z.string(), goalId: z.string(), key: z.string() }))
      .catch([]),
    tidy: z.object({ filedGoals: z.number().int().min(0), closedWorkspaces: z.number().int().min(0) }).optional().catch(undefined),
    /** The workspaces the sort closed as stale: undo reopens them. */
    closedManagerIds: z.array(z.string()).optional().catch(undefined),
  })
  .passthrough();
type SetupRecord = z.infer<typeof recordSchema>;

const recordPath = () => join(cezarHomeDir(), 'new-view-setup.json');

export function readSetupRecord(): SetupRecord {
  const path = recordPath();
  if (!existsSync(path)) return { created: [] };
  try {
    return recordSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    // Set aside rather than overwritten by the next write: it holds the list undo needs.
    try {
      assertCezarHomeWriteIsSandboxed(path);
      renameSync(path, `${path}.corrupt-${Date.now()}`);
    } catch {
      // a read-only home keeps the file; the next write fails loudly instead
    }
    return { created: [] };
  }
}

function writeSetupRecord(record: SetupRecord): void {
  const path = recordPath();
  assertCezarHomeWriteIsSandboxed(path);
  atomicWriteJsonSync(path, { ...record, version: 1 });
}

// ---- grouping ---------------------------------------------------------------------------------

const STOP = new Set(
  'the a an and or of to in on for with from into by at is it its this that be as up out new old fix fixes fixed add adds update updates make makes review run task tasks check use when after before not more less all any get set our your via about'.split(' '),
);

function words(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w));
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function clip(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

const PR_IN_TITLE = /#(\d{1,7})\b/;

function prOf(run: RunRecord): number | undefined {
  const created = run.prRefs?.find((ref) => ref.origin === 'created') ?? run.prRefs?.[0];
  if (created?.number) return created.number;
  const url = run.pullRequestUrl;
  const fromUrl = url ? Number(/\/pull\/(\d+)/.exec(url)?.[1]) : NaN;
  if (Number.isFinite(fromUrl) && fromUrl > 0) return fromUrl;
  return run.markerRefs?.pr;
}

interface OpenTask {
  task: SetupTask;
  run: RunRecord;
  key: string;
}

function isOpen(run: RunRecord, state: TaskState, nowMs: number): boolean {
  if (run.archived) return false;
  if (OPEN_STATES.has(state)) return true;
  if (state === 'failed' || state === 'closed_after_inactivity') {
    const at = Date.parse(run.finishedAt ?? run.createdAt);
    return Number.isFinite(at) && nowMs - at < RECENT_MS;
  }
  return false;
}

/** The user message a manager-started task followed: the request that became the goal. */
function requestBefore(messages: readonly ManagerMessage[], at: string): ManagerMessage | undefined {
  let found: ManagerMessage | undefined;
  for (const message of messages) {
    if (message.at > at) break;
    if (message.kind === 'user' && message.text.trim()) found = message;
  }
  return found;
}

function groupTasks(tasks: OpenTask[], messages: readonly ManagerMessage[]): SetupSuggestion[] {
  const out: SetupSuggestion[] = [];
  let rest = tasks;
  const take = (pick: (t: OpenTask) => string | undefined, min: number, make: (key: string, members: OpenTask[]) => SetupSuggestion) => {
    const groups = new Map<string, OpenTask[]>();
    for (const t of rest) {
      const key = pick(t);
      if (key) groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    const used = new Set<string>();
    for (const [key, members] of groups) {
      if (members.length < min) continue;
      out.push(make(key, members));
      for (const m of members) used.add(m.key);
    }
    rest = rest.filter((t) => !used.has(t.key));
  };
  const sorted = [...messages].sort((a, b) => a.seq - b.seq);
  const base = { kind: 'once' as const, routines: [] };

  // 1. Tasks the manager started for one request in its chat.
  take(
    (t) => (t.run.startedByManager ? requestBefore(sorted, t.run.createdAt)?.id : undefined),
    1,
    (id, members) => {
      const text = (sorted.find((m) => m.id === id) as { text?: string } | undefined)?.text ?? '';
      const line = clip(text.split('\n')[0] ?? '', 80);
      // A question or a greeting reads badly as a goal; the task it led to names it better.
      const title = !line || /\?$/.test(line) || /^(hi|hey|hello|morning|good morning)\b/i.test(line) ? members[0]!.task.title : line;
      return { ...base, key: `chat:${id}`, title: capitalize(title), reason: 'chat', why: `Started from your message “${clip(text, 60)}”`, tasks: members.map((m) => m.task) };
    },
  );
  // 2. One tag.
  take(
    (t) => t.run.tags?.[0]?.id,
    2,
    (id, members) => {
      const name = members[0]!.run.tags?.find((tag) => tag.id === id)?.name ?? id;
      return { ...base, key: `tag:${id}`, title: capitalize(name), reason: 'tag', why: `Tagged “${name}”`, tasks: members.map((m) => m.task) };
    },
  );
  // 3. One pull request: the task that opened it and the tasks reviewing it.
  take(
    (t) => {
      const n = t.task.prNumber ?? Number(PR_IN_TITLE.exec(t.task.title)?.[1] ?? NaN);
      return Number.isFinite(n) ? `${t.task.projectId}/${n}` : undefined;
    },
    2,
    (key, members) => {
      const opener = members.find((m) => m.task.prNumber !== undefined) ?? members[0]!;
      return { ...base, key: `pr:${key}`, title: clip(opener.task.title, 80), reason: 'pr', why: `Same pull request #${key.split('/').pop()}`, tasks: members.map((m) => m.task) };
    },
  );
  // 4. Similar titles: a significant word two or more open tasks share.
  const counts = new Map<string, number>();
  for (const t of rest) for (const w of new Set(words(t.task.title))) counts.set(w, (counts.get(w) ?? 0) + 1);
  take(
    (t) => {
      const ranked = [...new Set(words(t.task.title))].filter((w) => (counts.get(w) ?? 0) >= 2);
      return ranked.sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b))[0];
    },
    2,
    (word, members) => {
      const newest = [...members].sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt))[0]!;
      return { ...base, key: `title:${word}`, title: clip(newest.task.title, 80), reason: 'title', why: `Similar titles (“${word}”)`, tasks: members.map((m) => m.task) };
    },
  );
  // 5. Everything else still open (prototype: “Finish open work”).
  if (rest.length > 0) {
    out.push({ ...base, key: 'open', title: 'Finish open work', purpose: 'The tasks that were still open when you switched to the new view.', reason: 'open', why: 'Still open, nothing else in common', tasks: rest.map((m) => m.task) });
  }
  return out;
}

/** Routine categories become recurring goals (prototype `ob-auto`); anything else stays with the workspace. */
const ROUTINE_GOALS: Array<{ key: string; title: string; match: RegExp }> = [
  { key: 'green', title: 'Keep main green', match: /\b(test|tests|e2e|smoke|ci|build|builds|green|flaky|lint)\b/i },
  { key: 'reviews', title: 'Keep pull requests reviewed', match: /\b(pull requests?|prs?|code reviews?)\b/i },
  { key: 'deps', title: 'Keep dependencies current', match: /\b(dependenc\w*|deps|renovate|dependabot|upgrade|advisor\w*)\b/i },
  { key: 'release', title: 'Ship each release with notes', match: /\b(release|releases|changelog|notes)\b/i },
  { key: 'triage', title: 'Triage new issues', match: /\b(issue|issues|triage|bug|bugs)\b/i },
  { key: 'docs', title: 'Keep the docs current', match: /\b(docs|documentation|readme)\b/i },
];

function toSetupRoutine(routine: Routine): SetupRoutine {
  const link =
    routine.source.kind === 'manager-job'
      ? { kind: 'manager-job' as const, jobId: routine.source.jobId }
      : { kind: 'automation' as const, projectId: routine.source.projectId, automationId: routine.source.automationId };
  return { routineId: routine.id, name: routine.name, when: routine.trigger.label, link };
}

function groupRoutines(routines: Routine[]): { goals: SetupSuggestion[]; rest: SetupRoutine[] } {
  const goals = new Map<string, SetupSuggestion>();
  const rest: SetupRoutine[] = [];
  for (const routine of routines) {
    const text = `${routine.name} ${routine.description ?? ''} ${routine.target.prompt}`;
    const category = ROUTINE_GOALS.find((c) => c.match.test(routine.name)) ?? ROUTINE_GOALS.find((c) => c.match.test(text));
    if (!category) {
      rest.push(toSetupRoutine(routine));
      continue;
    }
    const goal = goals.get(category.key) ?? {
      key: `routine:${category.key}`,
      title: category.title,
      purpose: 'Recurring work. Its routines ran as manager jobs or automations before, and run exactly as before.',
      kind: 'ongoing' as const,
      reason: 'routine' as const,
      why: '',
      tasks: [],
      routines: [],
    };
    goal.routines.push(toSetupRoutine(routine));
    goal.why = goal.routines.map((r) => r.name).join(', ');
    goals.set(category.key, goal);
  }
  return { goals: [...goals.values()], rest };
}

// ---- plan -------------------------------------------------------------------------------------

export interface PlanSetupInput {
  managers: readonly Manager[];
  projects: readonly SetupProject[];
  goalsStore: GoalsStore;
  messages: (managerId: string) => ManagerMessage[];
  memoryCount: (managerId: string) => number;
  now?: Date;
}

function projectCount(manager: Pick<Manager, 'projects'>, all: number): number {
  return manager.projects === 'all' ? all : manager.projects.length;
}

/** A task or automation belongs to the manager that started it, else the smallest workspace that sees its project. */
function homeOf(managers: readonly Manager[], projectId: string, total: number): Manager | undefined {
  return managers
    .filter((m) => m.projects === 'all' || m.projects.includes(projectId))
    .sort((a, b) => projectCount(a, total) - projectCount(b, total) || a.createdAt.localeCompare(b.createdAt))[0];
}

const VIRTUAL_ID = '__new';

export function planSetup(input: PlanSetupInput): SetupPlanResponse {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const record = readSetupRecord();
  const managers = input.managers;
  const total = input.projects.length;

  // Already linked anywhere: the plan never suggests it again.
  const linkedTasks = new Set<string>();
  const linkedRoutines = new Set<string>();
  const goalsByManager = new Map<string, Goal[]>();
  for (const manager of managers) {
    const goals = input.goalsStore.list(manager.id);
    goalsByManager.set(manager.id, goals);
    for (const goal of goals) {
      for (const ref of goal.taskRefs) linkedTasks.add(`${ref.projectId}/${ref.runId}`);
      for (const ref of goal.routineRefs) linkedRoutines.add(routineIdOf(ref));
    }
  }

  const openByHome = new Map<string, OpenTask[]>();
  let taskTotal = 0;
  let openTotal = 0;
  // Any task no goal holds yet, open or not: the migration sort files every one (older ones in Earlier work).
  let unplaced = 0;
  const projectRows = input.projects.map((project) => {
    const top = project.runs.filter((run) => !run.dispatch?.parentRunId);
    taskTotal += top.length;
    for (const run of top) {
      const state = deriveTaskState(run);
      const starter = run.startedByManager ? managers.find((m) => m.id === run.startedByManager!.id) : undefined;
      const home = starter ?? homeOf(managers, project.projectId, total);
      const homeId = home?.id ?? (managers.length === 0 ? VIRTUAL_ID : undefined);
      const key = `${project.projectId}/${run.id}`;
      // The sort files it even when no workspace sees its project (in a new "All projects" one).
      if (!run.archived && !linkedTasks.has(key)) unplaced += 1;
      // No workspace sees its project: no suggested goal can hold it, so it is not counted as found either.
      if (!homeId) continue;
      if (!isOpen(run, state, nowMs)) continue;
      openTotal += 1;
      if (linkedTasks.has(key)) continue;
      const pr = prOf(run);
      const task: SetupTask = {
        projectId: project.projectId,
        runId: run.id,
        title: run.titleSummary ?? run.title,
        taskState: state,
        ...(pr !== undefined ? { prNumber: pr } : {}),
      };
      openByHome.set(homeId, [...(openByHome.get(homeId) ?? []), { task, run, key }]);
    }
    return { id: project.projectId, name: project.name, tasks: top.length };
  });

  const virtual = { id: VIRTUAL_ID, name: 'All projects', jobs: [], projects: 'all', createdAt: '' } as unknown as Manager;
  const homes = managers.length > 0 ? managers : [virtual];
  let automationTotal = 0;
  const automationSeen = new Set<string>();
  const workspaces: SetupWorkspace[] = homes.map((manager) => {
    const projects = manager.projects === 'all' ? input.projects : input.projects.filter((p) => (manager.projects as string[]).includes(p.projectId));
    const messages = manager.id === VIRTUAL_ID ? [] : input.messages(manager.id);
    const routines = buildWorkspaceRoutines({
      manager,
      goals: goalsByManager.get(manager.id) ?? [],
      messages,
      projects,
      now,
    }).filter((routine) => {
      if (routine.source.kind === 'manager-job') return true;
      if (!automationSeen.has(routine.id)) {
        automationSeen.add(routine.id);
        automationTotal += 1;
      }
      // An automation another workspace also sees lands only in the smallest one.
      return manager.id === VIRTUAL_ID || homeOf(managers, routine.source.projectId, total)?.id === manager.id;
    });
    const fresh = routines.filter((r) => !linkedRoutines.has(r.id) && r.goalId === null);
    const { goals: routineGoals, rest } = groupRoutines(fresh);
    const taskGoals = groupTasks(openByHome.get(manager.id) ?? [], messages);
    return {
      managerId: manager.id === VIRTUAL_ID ? null : manager.id,
      name: manager.name,
      projects: manager.projects,
      memoryCount: manager.id === VIRTUAL_ID ? 0 : input.memoryCount(manager.id),
      goalCount: goalsByManager.get(manager.id)?.length ?? 0,
      suggestions: [...taskGoals, ...routineGoals],
      workspaceRoutines: rest,
    };
  });

  const created = record.created.flatMap((c) => {
    const goal = goalsByManager.get(c.managerId)?.find((g) => g.id === c.goalId);
    return goal ? [{ ...c, title: goal.title }] : [];
  });
  const anything = managers.length > 0 || taskTotal > 0;
  const suggested = unplaced > 0 || workspaces.some((w) => w.suggestions.length > 0 || w.workspaceRoutines.length > 0);
  const status: SetupStatus = record.status ?? (!anything ? 'new' : suggested ? 'pending' : 'nothing');
  return {
    status,
    ...(record.at ? { at: record.at } : {}),
    found: {
      projects: projectRows,
      tasks: taskTotal,
      openTasks: openTotal,
      automations: automationTotal,
      managers: managers.length,
      jobs: managers.reduce((n, m) => n + m.jobs.length, 0),
    },
    workspaces,
    created,
    ...(record.tidy ? { tidy: record.tidy } : {}),
  };
}

// ---- apply / fresh / undo ----------------------------------------------------------------------

type Link<T> = { key: string; target: string; ref: T };

/**
 * Moves each wanted link onto its target goal in one write. A link another goal owns stays put
 * unless that goal is one setup made (the plan may be minutes stale), and a full goal takes no more.
 */
function linkAll(
  goals: Goal[],
  tasks: Link<GoalTaskRef>[],
  routines: Link<GoalRoutineRef>[],
  setupGoals: ReadonlySet<string>,
  at: string,
): { goals: Goal[]; skipped: number } {
  let skipped = 0;
  const byId = new Map(goals.map((goal) => [goal.id, { ...goal, taskRefs: [...goal.taskRefs], routineRefs: [...goal.routineRefs] }]));
  const changed = new Set<string>();
  const move = <T>(links: Link<T>[], refsOf: (g: Goal) => T[], keyOf: (ref: T) => string, max: number) => {
    const owner = new Map<string, string>();
    for (const goal of byId.values()) for (const ref of refsOf(goal)) owner.set(keyOf(ref), goal.id);
    for (const link of links) {
      const target = byId.get(link.target);
      const from = owner.get(link.key);
      if (!target || from === link.target) continue;
      if ((from !== undefined && !setupGoals.has(from)) || refsOf(target).length >= max) {
        skipped += 1;
        continue;
      }
      if (from !== undefined) {
        const source = byId.get(from)!;
        const refs = refsOf(source);
        refs.splice(refs.findIndex((ref) => keyOf(ref) === link.key), 1);
        changed.add(from);
      }
      refsOf(target).push(link.ref);
      owner.set(link.key, link.target);
      changed.add(link.target);
    }
  };
  move(tasks, (g) => g.taskRefs, (ref) => `${ref.projectId}/${ref.runId}`, GOAL_TASK_REFS_MAX);
  move(routines, (g) => g.routineRefs, routineIdOf, GOAL_ROUTINE_REFS_MAX);
  return {
    goals: goals.map((goal) => (changed.has(goal.id) ? { ...byId.get(goal.id)!, updatedAt: at } : goal)),
    skipped,
  };
}

export function applySetup(
  input: ApplySetupInput,
  deps: { goalsStore: GoalsStore; managerExists: (id: string) => boolean; now?: Date },
): SetupResultResponse {
  const at = (deps.now ?? new Date()).toISOString();
  const record = readSetupRecord();
  const created = [...record.created];
  const made: SetupResultResponse['created'] = [];
  let reused = 0;
  let skipped = 0;
  for (const workspace of input.workspaces) {
    const managerId = workspace.managerId;
    if (!deps.managerExists(managerId)) continue;
    const tasks: Link<GoalTaskRef>[] = [];
    const routines: Link<GoalRoutineRef>[] = [];
    for (const goal of workspace.goals) {
      const previous = created.find((c) => c.managerId === managerId && c.key === goal.key);
      let target = previous ? deps.goalsStore.get(managerId, previous.goalId) : undefined;
      if (target) {
        reused += 1;
      } else {
        target = deps.goalsStore.create(managerId, { title: goal.title, kind: goal.kind, ...(goal.purpose ? { purpose: goal.purpose } : {}) }, at);
        const row = { managerId, goalId: target.id, key: goal.key };
        const index = created.findIndex((c) => c.managerId === managerId && c.key === goal.key);
        if (index >= 0) created[index] = row;
        else created.push(row);
        made.push(row);
        // Recorded as it is made, so a failure later in the loop leaves nothing undo cannot find.
        writeSetupRecord({ ...record, created });
      }
      for (const task of goal.tasks) {
        tasks.push({ key: `${task.projectId}/${task.runId}`, target: target.id, ref: { projectId: task.projectId, runId: task.runId, linkedAt: at } });
      }
      for (const routine of goal.routines) {
        const ref: GoalRoutineRef =
          routine.kind === 'manager-job'
            ? { kind: 'manager-job', jobId: routine.jobId, linkedAt: at }
            : { kind: 'automation', projectId: routine.projectId, automationId: routine.automationId, linkedAt: at };
        routines.push({ key: routineIdOf(routine), target: target.id, ref });
      }
    }
    const setupGoals = new Set(created.filter((c) => c.managerId === managerId).map((c) => c.goalId));
    deps.goalsStore.mutate(managerId, (goals) => {
      const result = linkAll(goals, tasks, routines, setupGoals, at);
      skipped += result.skipped;
      return result.goals;
    });
  }
  writeSetupRecord({ ...record, status: 'applied', at, created });
  return { status: 'applied', created: made, reused, removed: 0, kept: 0, skipped };
}

/** The migration sort's apply (migration-sort.ts): its goals join the record, so undo removes them too. */
export function recordSortApplied(
  rows: ReadonlyArray<{ managerId: string; goalId: string }>,
  now?: Date,
  tidy?: { filedGoals: number; closedWorkspaces: number },
  closedManagerIds: readonly string[] = [],
): void {
  const record = readSetupRecord();
  const created = [...record.created, ...rows.map((r) => ({ managerId: r.managerId, goalId: r.goalId, key: `sort:${r.goalId}` }))];
  const hasTidy = tidy && (tidy.filedGoals > 0 || tidy.closedWorkspaces > 0);
  writeSetupRecord({
    ...record,
    status: 'applied',
    at: (now ?? new Date()).toISOString(),
    created,
    ...(hasTidy ? { tidy } : {}),
    ...(closedManagerIds.length > 0 ? { closedManagerIds: [...new Set([...(record.closedManagerIds ?? []), ...closedManagerIds])] } : {}),
  });
}

/** The first run made a workspace from nothing: the first-visit review is not offered afterwards. */
export function markSetupFresh(now?: Date): SetupResultResponse {
  const record = readSetupRecord();
  writeSetupRecord({ ...record, status: 'fresh', at: (now ?? new Date()).toISOString() });
  return { status: 'fresh', created: [], reused: 0, removed: 0, kept: 0, skipped: 0 };
}

export interface UndoSetupDeps {
  goalsStore: GoalsStore;
  manager: (id: string) => Manager | undefined;
  /** Re-enables the routines a goal paused, before the goal (their only resume control) goes. */
  resumeRoutines: (manager: Manager, goal: Goal) => Promise<unknown>;
  /** Reopens a workspace the sort closed as stale. */
  reopenWorkspace?: (id: string) => void;
}

/**
 * Removes the goals setup made and forgets the answer, so the review shows again. A goal the user
 * has worked in since (chat or memory) is kept: it is theirs now, and removing it would delete that work.
 */
export async function undoSetup(deps: UndoSetupDeps): Promise<Omit<SetupResultResponse, 'status'>> {
  const record = readSetupRecord();
  let removed = 0;
  let kept = 0;
  for (const row of record.created) {
    const goal = deps.goalsStore.get(row.managerId, row.goalId);
    if (!goal) continue;
    // cezar's own notes (a routine filed here) are not the user's work.
    const worked = deps.goalsStore.allMessages(row.managerId, row.goalId).some((message) => message.kind !== 'notice');
    if (worked || deps.goalsStore.memoryCount(row.managerId, row.goalId) > 0) {
      kept += 1;
      continue;
    }
    const manager = deps.manager(row.managerId);
    if (manager) await deps.resumeRoutines(manager, goal);
    if (deps.goalsStore.remove(row.managerId, row.goalId)) removed += 1;
  }
  for (const id of record.closedManagerIds ?? []) deps.reopenWorkspace?.(id);
  const { status: _status, at: _at, tidy: _tidy, closedManagerIds: _closed, ...rest } = record;
  writeSetupRecord({ ...rest, created: [] });
  return { created: [], reused: 0, removed, kept, skipped: 0 };
}
