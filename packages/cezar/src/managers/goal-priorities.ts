import {
  sortGoalChecklistItems,
  type Goal,
  type GoalChecklistPriorityItem,
  type GoalTaskEntry,
  type ManagerMessage,
  type TaskState,
} from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { readCachedRefStatuses } from '../server/forge/github.ts';
import { resolveGoalTasks, withLandedChecklist } from './routines.ts';

type RunsByProject = ReadonlyMap<string, ReadonlyMap<string, RunRecord>>;
interface GoalPrioritySource {
  tasks?: readonly GoalTaskEntry[];
  projectRoots?: ReadonlyMap<string, string>;
  messages?: readonly ManagerMessage[];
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
  runs: RunsByProject,
  source: GoalPrioritySource,
  acceptingBrowserOrder = false,
): GoalChecklistPriorityItem[] {
  const ticked = goal.checklist?.ticked ?? {};
  const dismissed = goal.checklist?.dismissed ?? {};
  const mine = goal.checklist?.mine ?? [];
  const byRun = new Map(tasks.map((task) => [taskKey(task), task]));
  const covered = new Set(mine.flatMap((item) => item.task ? [taskKey(item.task)] : []));
  const pendingMerges = new Set(source.messages?.flatMap((message) =>
    message.kind === 'action' && message.status === 'pending' && message.action.type === 'merge-pr'
      ? [`pr:${message.action.projectId}#${message.action.number}`]
      : [],
  ));
  const cachedPrStatus = (task: GoalTaskEntry) => {
    const root = source.projectRoots?.get(task.projectId);
    return root && task.prNumber !== undefined ? readCachedRefStatuses(root, [task.prNumber]).prs[task.prNumber] : undefined;
  };
  const groups = new Map<string, GoalTaskEntry[]>();
  for (const task of tasks) {
    if (task.prNumber === undefined || task.viaItem) continue;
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
    const prEnd = group.map((task) => runs.get(task.projectId)?.get(task.runId)?.prEnded)
      .find((end) => end?.number === main.prNumber)?.state;
    const status = cachedPrStatus(main) ?? prEnd;
    if (status === 'closed') continue;
    // The cockpit may have live forge status showing a PR open after its local tasks finished.
    const derivedDone = status === 'merged' || (
      status === undefined && !pendingMerges.has(id) && group.every((task) => !openTaskStates.has(task.taskState))
    );
    const done = ticked[id] ?? (status === 'merged' || (!acceptingBrowserOrder && derivedDone));
    const title = main.title.replace(new RegExp(`^#?${main.prNumber}\\s*[:\\-–—]?\\s*`), '').trim() || main.title;
    rows.push({ id, title: `${derivedDone ? '' : 'Merge '}#${main.prNumber}: ${title}`, done, kind: 'pr', task: { projectId: main.projectId, runId: main.runId } });
  }
  for (const task of tasks) {
    if (task.prNumber !== undefined || covered.has(taskKey(task)) || !openTaskStates.has(task.taskState)) continue;
    const id = `task:${taskKey(task)}`;
    rows.push({ id, title: task.taskState === 'failed' ? `Failed: ${task.title}` : task.title, done: ticked[id] ?? false, kind: 'task', task: { projectId: task.projectId, runId: task.runId } });
  }
  for (const gap of goal.checklist?.gaps ?? []) {
    const id = `gap:${gap.id}`;
    const linked = gap.taskRef && byRun.get(taskKey(gap.taskRef));
    const status = linked && cachedPrStatus(linked);
    const done = linked?.taskState === 'done' || ((status === 'merged' || status === 'closed') && (linked?.taskState === 'failed' || linked?.taskState === 'waiting_on_you'));
    rows.push({ id, title: gap.title, done: ticked[id] ?? done, kind: 'gap', ...(gap.taskRef ? { task: { projectId: gap.taskRef.projectId, runId: gap.taskRef.runId } } : {}) });
  }
  return [...rows, ...mine].filter((row) => !dismissed[row.id]);
}

/** Validate against current membership and completion. Browser rank writes carry no status changes. */
export function reorderableGoalChecklistIds(goal: Goal, runs: RunsByProject, source: GoalPrioritySource = {}): ReadonlySet<string> {
  const shown = withLandedChecklist(goal, runs);
  return new Set(checklistRows(shown, resolveGoalTasks(shown, runs), runs, source, true).filter((row) => !row.done).map((row) => row.id));
}

export function goalChecklistPriorities(
  goal: Goal,
  runs: RunsByProject,
  source: GoalPrioritySource = {},
): GoalChecklistPriorityItem[] {
  const shown = withLandedChecklist(goal, runs);
  const rows = checklistRows(shown, source.tasks ?? resolveGoalTasks(shown, runs), runs, source);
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
  const items = priorities ?? (goal.checklistOrder ? goalChecklistPriorities(goal, new Map()) : goal.checklist?.mine ?? []);
  if (items.length === 0) return undefined;
  const heading = goal.checklistOrder ? 'Checklist (open items in priority order, highest first)' : 'Checklist';
  const describe = (item: GoalChecklistPriorityItem) => `${item.id} ${item.done ? (item.doneBy === 'landed' ? '(done, work landed)' : '(done)') : '(open)'} ${item.title}${item.task ? ` [[task:${item.task.projectId}/${item.task.runId}]]` : ''}`;
  return `${heading}: ${items.map(describe).join('; ')}${goal.checklistOrder ? '. For work the user requested, take the highest-priority open item first and work down the list. Follow the existing authorization rules for any action.' : ''}`;
}
