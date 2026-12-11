import {
  goalChecklistFinalRole,
  goalChecklistTitle,
  goalPrChecklistTitle,
  sortGoalChecklistItems,
  type Goal,
  type GoalChecklistPriorityItem,
  type GoalItemWork,
  type GoalRoutineItem,
  type GoalTaskEntry,
  type TaskState,
} from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { goalItemWork } from './goal-items.ts';
import { cachedGoalPrContext, type GoalPrContext } from './goal-prs.ts';
import { resolveGoalTasks, withLandedChecklist } from './routines.ts';

type RunsByProject = ReadonlyMap<string, ReadonlyMap<string, RunRecord>>;
interface GoalPrioritySource {
  tasks?: readonly GoalTaskEntry[];
  projectRoots?: ReadonlyMap<string, string>;
  prContext?: GoalPrContext;
  routineItems?: readonly GoalRoutineItem[];
}
const taskKey = (task: { projectId: string; runId: string }) => `${task.projectId}/${task.runId}`;
const openTaskStates = new Set<TaskState>(['waiting_on_you', 'in_progress', 'failed', 'queued']);
const reviewTitle = /^(re-?)?review\b/i;
const fixTitle = /^fix review\b/i;
const isReview = (task: GoalTaskEntry) => /review/i.test(task.workflow) || reviewTitle.test(task.title.trim());

/** Derive the priority list from current goal rows and local run state, without polling the forge. */
function checklistRows(
  goal: Goal,
  tasks: readonly GoalTaskEntry[],
  routineItems: readonly GoalRoutineItem[] = [],
  itemWork?: Readonly<Record<string, GoalItemWork>>,
): GoalChecklistPriorityItem[] {
  const ticked = goal.checklist?.ticked ?? {};
  const dismissed = goal.checklist?.dismissed ?? {};
  const mine = goal.checklist?.mine ?? [];
  const byRun = new Map(tasks.map((task) => [taskKey(task), task]));
  const openMineTasks = new Set<string>();
  const openMinePrs = new Set<string>();
  const allMineTasks = new Set<string>();
  const allMinePrs = new Set<string>();
  for (const item of mine) {
    if (dismissed[item.id]) continue;
    const prs = new Set<string>();
    for (const pr of itemWork?.[item.id]?.prs ?? []) prs.add(`${pr.projectId}#${pr.number}`);
    const linked = item.task ? byRun.get(taskKey(item.task)) : undefined;
    if (linked?.prNumber !== undefined) prs.add(`${linked.projectId}#${linked.prNumber}`);
    if (item.fixedIn?.goalPr) prs.add(`${item.fixedIn.goalPr.projectId}#${item.fixedIn.goalPr.number}`);
    if (item.task) {
      const key = taskKey(item.task);
      allMineTasks.add(key);
      if (!item.done) openMineTasks.add(key);
    }
    for (const key of prs) {
      allMinePrs.add(key);
      if (!item.done) openMinePrs.add(key);
    }
  }
  const openRoutineTasks = new Set<string>();
  const openRoutinePrs = new Set<string>();
  const allRoutineTasks = new Set<string>();
  const allRoutinePrs = new Set<string>();
  for (const item of routineItems) {
    if (dismissed[item.id]) continue;
    const done = item.state === 'done' || ticked[item.id] === true;
    if (item.task) {
      const key = taskKey(item.task);
      allRoutineTasks.add(key);
      if (!done) openRoutineTasks.add(key);
      if (item.subject?.kind === 'pr') {
        const pr = `${item.task.projectId}#${item.subject.number}`;
        allRoutinePrs.add(pr);
        if (!done) openRoutinePrs.add(pr);
      }
    }
  }
  const gapTasks = new Set(
    (goal.checklist?.gaps ?? []).flatMap((gap) => (!dismissed[`gap:${gap.id}`] && gap.taskRef ? [taskKey(gap.taskRef)] : [])),
  );
  const covered = new Set([...allMineTasks, ...gapTasks, ...allRoutineTasks]);
  const groups = new Map<string, GoalTaskEntry[]>();
  for (const task of tasks) {
    if (task.prNumber === undefined || task.viaItem || task.viaRoutine) continue;
    const id = `pr:${task.projectId}#${task.prNumber}`;
    const group = groups.get(id) ?? [];
    group.push(task);
    groups.set(id, group);
  }

  const rows: GoalChecklistPriorityItem[] = [];
  for (const [id, group] of groups) {
    const main = group.find((task) => !isReview(task) && !fixTitle.test(task.title.trim()))
      ?? group.find((task) => !isReview(task))
      ?? group.find((task) => task.taskState === 'waiting_on_you')
      ?? group[0]!;
    const status = group.some((task) => task.prStatus === 'merged') ? 'merged' : group.find((task) => task.prStatus)?.prStatus;
    if (status === 'closed') continue;
    const prKey = `${main.projectId}#${main.prNumber}`;
    const derivedDone = status === 'merged';
    const done = ticked[id] ?? derivedDone;
    if (openMinePrs.has(prKey) || group.some((task) => openMineTasks.has(taskKey(task)))) continue;
    if (openRoutinePrs.has(prKey) || group.some((task) => openRoutineTasks.has(taskKey(task)))) continue;
    if (done && (allMinePrs.has(prKey) || group.some((task) => allMineTasks.has(taskKey(task))) || allRoutinePrs.has(prKey))) continue;
    const title = goalPrChecklistTitle(goal.title, main, group);
    rows.push({ id, title, done, kind: 'pr', finalRole: 'merge', task: { projectId: main.projectId, runId: main.runId } });
  }
  for (const task of tasks) {
    if (task.viaRoutine || task.prNumber !== undefined || covered.has(taskKey(task)) || !openTaskStates.has(task.taskState)) continue;
    const id = `task:${taskKey(task)}`;
    const title = goalChecklistTitle([task.taskOutcome, task.title, goal.title]);
    const finalRole = goalChecklistFinalRole(task);
    rows.push({ id, title, done: ticked[id] ?? false, kind: 'task', ...(finalRole ? { finalRole } : {}), task: { projectId: task.projectId, runId: task.runId } });
  }
  for (const gap of goal.checklist?.gaps ?? []) {
    const id = `gap:${gap.id}`;
    const linked = gap.taskRef && byRun.get(taskKey(gap.taskRef));
    const done = linked?.landed === true;
    rows.push({ id, title: gap.title, done: ticked[id] ?? done, kind: 'gap', ...(gap.taskRef ? { task: { projectId: gap.taskRef.projectId, runId: gap.taskRef.runId } } : {}) });
  }
  const routineRows: GoalChecklistPriorityItem[] = routineItems.map((item) => ({
    id: item.id, title: item.title, done: item.state === 'done' || ticked[item.id] === true, ...(item.task ? { task: item.task } : {}),
  }));
  const seen = new Set<string>();
  const allRows: GoalChecklistPriorityItem[] = [...rows, ...mine, ...routineRows].filter((row) => {
    if (dismissed[row.id] || seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
  return allRows.map((row) => {
    if (row.kind === 'pr' || row.kind === 'task') return row;
    const finalRole = goalChecklistFinalRole(row);
    return finalRole ? { ...row, finalRole } : row;
  });
}

/** Validate against current membership and completion. Browser rank writes carry no status changes. */
export function reorderableGoalChecklistIds(goal: Goal, runs: RunsByProject, source: GoalPrioritySource = {}): ReadonlySet<string> {
  return new Set(goalChecklistPriorities(goal, runs, source).filter((row) => !row.done).map((row) => row.id));
}

export function goalChecklistPriorities(
  goal: Goal,
  runs: RunsByProject,
  source: GoalPrioritySource = {},
): GoalChecklistPriorityItem[] {
  const context = source.prContext ?? (source.projectRoots && cachedGoalPrContext(source.projectRoots));
  const shown = withLandedChecklist(goal, runs, context);
  const itemWork = goalItemWork(shown, runs, context);
  const rows = checklistRows(shown, source.tasks ?? resolveGoalTasks(shown, runs, context), source.routineItems, itemWork);
  return [
    ...sortGoalChecklistItems(rows.filter((item) => !item.done), goal.checklistOrder),
    ...rows.filter((item) => item.done && item.kind === undefined),
  ];
}

/** Goal-chat context stays descriptive. Priority changes do not authorize any action. */
export function formatGoalChecklistContext(
  goal: Goal,
  priorities?: readonly GoalChecklistPriorityItem[],
): string | undefined {
  const items = priorities ?? goalChecklistPriorities(goal, new Map());
  if (items.length === 0) return undefined;
  const heading = goal.checklistOrder ? 'Checklist (open items in priority order, highest first)' : 'Checklist';
  const describe = (item: GoalChecklistPriorityItem) => `${item.id} ${item.done ? (item.doneBy === 'landed' ? '(done, work landed)' : item.doneBy === 'goal-pr' ? '(done, in goal PR)' : '(done)') : '(open)'} ${item.title}${item.task ? ` [[task:${item.task.projectId}/${item.task.runId}]]` : ''}${item.finalRole ? ` (final: ${item.finalRole})` : ''}`;
  return `${heading}: ${items.map(describe).join('; ')}. For work the user requested, take the highest-priority open item first and work down the list. Follow the existing authorization rules for any action.`;
}
