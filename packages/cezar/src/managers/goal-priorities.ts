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
import { canFixChecklistItem, goalItemWork } from './goal-items.ts';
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
  runsByProject?: RunsByProject,
): GoalChecklistPriorityItem[] {
  const ticked = goal.checklist?.ticked ?? {};
  const dismissed = goal.checklist?.dismissed ?? {};
  const mine = goal.checklist?.mine ?? [];
  const byRun = new Map(tasks.map((task) => [taskKey(task), task]));
  const canImplement = (ref: { projectId: string; runId: string }) => {
    const run = runsByProject?.get(ref.projectId)?.get(ref.runId);
    if (run) return canFixChecklistItem(run);
    const entry = byRun.get(taskKey(ref));
    return entry !== undefined && !isReview(entry);
  };
  const addId = (map: Map<string, string[]>, key: string, id: string) => {
    const list = map.get(key);
    if (list) list.push(id);
    else map.set(key, [id]);
  };
  const openMineByTask = new Map<string, string[]>();
  const openMineByPr = new Map<string, string[]>();
  const allMineTasks = new Set<string>();
  const allEligibleMineTasks = new Set<string>();
  const allEligibleMinePrs = new Set<string>();
  const landedMinePrs = new Set<string>();
  for (const item of mine) {
    if (dismissed[item.id]) continue;
    if (item.task) allMineTasks.add(taskKey(item.task));
    const gate = goalChecklistFinalRole(item);
    const eligible = gate !== 'review' && gate !== 'verify' && item.doneBy !== 'goal-pr' && !item.fixedIn &&
      item.task !== undefined && canImplement(item.task);
    if (!eligible) continue;
    const linkedRun = runsByProject?.get(item.task!.projectId)?.get(item.task!.runId);
    const prs = new Set<string>();
    if (!linkedRun?.dispatch?.parentRunId) {
      for (const pr of itemWork?.[item.id]?.prs ?? []) prs.add(`${pr.projectId}#${pr.number}`);
    }
    const linked = byRun.get(taskKey(item.task!));
    if (linked?.prNumber !== undefined && !linked.viaItem) prs.add(`${linked.projectId}#${linked.prNumber}`);
    const key = taskKey(item.task!);
    allEligibleMineTasks.add(key);
    if (!item.done) addId(openMineByTask, key, item.id);
    for (const prKey of prs) {
      allEligibleMinePrs.add(prKey);
      if (!item.done) addId(openMineByPr, prKey, item.id);
      if (item.done && item.doneBy === 'landed') landedMinePrs.add(prKey);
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

  const mergedTaskPrs = new Set<string>();
  for (const task of tasks) {
    if (task.prNumber !== undefined && task.prStatus === 'merged') mergedTaskPrs.add(`${task.projectId}#${task.prNumber}`);
  }
  const mergeGateTakeovers = new Set<string>();
  const rows: GoalChecklistPriorityItem[] = [];
  for (const [id, group] of groups) {
    const main = group.find((task) => !isReview(task) && !fixTitle.test(task.title.trim()))
      ?? group.find((task) => !isReview(task))
      ?? group.find((task) => task.taskState === 'waiting_on_you')
      ?? group[0]!;
    const prKey = `${main.projectId}#${main.prNumber}`;
    const groupStatus = group.some((task) => task.prStatus === 'merged') || mergedTaskPrs.has(prKey)
      ? 'merged'
      : group.find((task) => task.prStatus)?.prStatus;
    const status = groupStatus ?? (landedMinePrs.has(prKey) ? 'merged' : undefined);
    if (status === 'closed') continue;
    const derivedDone = status === 'merged';
    const done = ticked[id] ?? derivedDone;
    const matchedOpenMine = new Set<string>([
      ...(openMineByPr.get(prKey) ?? []),
      ...group.flatMap((task) => openMineByTask.get(taskKey(task)) ?? []),
    ]);
    if (matchedOpenMine.size > 0) {
      for (const mineId of matchedOpenMine) mergeGateTakeovers.add(mineId);
      continue;
    }
    if (openRoutinePrs.has(prKey) || group.some((task) => openRoutineTasks.has(taskKey(task)))) continue;
    if (done && (allEligibleMinePrs.has(prKey) || group.some((task) => allEligibleMineTasks.has(taskKey(task))) || allRoutinePrs.has(prKey))) continue;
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
    if (mergeGateTakeovers.has(row.id)) return { ...row, finalRole: 'merge' as const };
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
  const rows = checklistRows(shown, source.tasks ?? resolveGoalTasks(shown, runs, context), source.routineItems, itemWork, runs);
  return [
    ...sortGoalChecklistItems(rows.filter((item) => !item.done), goal.checklistOrder),
    ...rows.filter((item) => item.done && item.kind === undefined),
  ];
}

/** Done items the goal-chat prompt lists in full; earlier-finished ones collapse into a count. */
const PROMPT_DONE_ITEMS_SHOWN = 20;

/** Goal-chat context stays descriptive. Priority changes do not authorize any action. */
export function formatGoalChecklistContext(
  goal: Goal,
  priorities?: readonly GoalChecklistPriorityItem[],
): string | undefined {
  const items = priorities ?? goalChecklistPriorities(goal, new Map());
  if (items.length === 0) return undefined;
  const heading = goal.checklistOrder ? 'Checklist (open items in priority order, highest first)' : 'Checklist';
  const describe = (item: GoalChecklistPriorityItem) => `${item.id} ${item.done ? (item.doneBy === 'landed' ? '(done, work landed)' : item.doneBy === 'goal-pr' ? '(done, in goal PR)' : '(done)') : '(open)'} ${item.title}${item.task ? ` [[task:${item.task.projectId}/${item.task.runId}]]` : ''}${item.finalRole ? ` (final: ${item.finalRole})` : ''}`;
  // Goals hold any number of items: every open one is listed, and only the most recently finished done ones.
  const finishedAt = (item: GoalChecklistPriorityItem) => goal.checklist?.tickedAt?.[item.id] ?? item.doneAt ?? '';
  const done = items.filter((item) => item.done).sort((a, b) => finishedAt(b).localeCompare(finishedAt(a)));
  const hidden = new Set(done.slice(PROMPT_DONE_ITEMS_SHOWN));
  const listed = items.filter((item) => !hidden.has(item)).map(describe);
  if (hidden.size > 0) listed.push(`${hidden.size} earlier-finished done ${hidden.size === 1 ? 'item' : 'items'} not shown (cez-manager goal item list)`);
  return `${heading}: ${listed.join('; ')}. For work the user requested, take the highest-priority open item first and work down the list. Follow the existing authorization rules for any action.`;
}
