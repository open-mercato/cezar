import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { goalChecklistFinalRole, goalChecklistTitle, goalPrChecklistTitle, type Goal, type GoalItemRemoval, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';
import { assertCezarHomeWriteIsSandboxed } from '../paths.ts';
import type { RunRecord } from '../runs/store.ts';
import type { ManagerRefusal } from './engine.ts';
import { goalRoutineReads } from './goal-routine-reads.ts';
import { projectGoalRoutineWork } from './goal-routine-checklist.ts';
import { canFixChecklistItem, goalItemWork } from './goal-items.ts';
import { cachedGoalPrContext } from './goal-prs.ts';
import type { GoalsStore } from './goals-store.ts';
import { goalRunRefs, resolveGoalTasks, withLandedChecklist } from './routines.ts';

type Task = GoalItemRemoval['tasks'][number];
type Item = Omit<GoalItemRemoval, 'attemptId' | 'status'>;
type UserMessage = Extract<ManagerMessage, { kind: 'user' }>;
type RequestMessage = UserMessage & { checklistRemoval: NonNullable<UserMessage['checklistRemoval']> };
type Sources = ReadonlyArray<{ id: string; root: string; dataDir?: string; runs: () => RunRecord[] }>;
type Scope = { manager: Manager; sources: Sources; workspaceMessages: () => ManagerMessage[] };
type Publish = (message: RequestMessage) => void;

const itemMissing = { error: 'Checklist item not found.', status: 404 } as const;
const changed = { error: 'The checklist item or its linked work changed. Review the current item before asking again.', status: 409 } as const;
const taskKey = (task: Task) => JSON.stringify([task.projectId, task.runId]);
const taskRef = ({ projectId, runId }: Task): Task => ({ projectId, runId });
const activeWork = (run: RunRecord) =>
  run.status === 'queued' || run.status === 'running' || run.status === 'waiting' ||
  (run.status === 'failed' && run.autoResumeAt !== undefined);

const cancellation = new AsyncLocalStorage<{ task: Task; authorized: (run: RunRecord) => boolean }>();

export function forwardGoalItemCancellation(task: Task, authorized: (run: RunRecord) => boolean, forward: () => Promise<Response>) {
  return cancellation.run({ task, authorized }, forward);
}

/** Check immediately before the project route cancels, including after a cold project's load. */
export function mayCancelGoalItemRun(projectId: string, run: RunRecord): boolean {
  const grant = cancellation.getStore();
  return Boolean(grant && grant.task.projectId === projectId && grant.task.runId === run.id && grant.authorized(run));
}

function readItem(goal: Goal, itemId: string, scope: Scope, store: GoalsStore, finishing = false): Item | undefined {
  const { manager, sources, workspaceMessages } = scope;
  const checklist = goal.checklist;
  if (checklist?.dismissed?.[itemId]) return undefined;
  const routineReads = goalRoutineReads(manager, [goal], store, workspaceMessages);
  const projects = new Set([...goalRunRefs(goal).map((ref) => ref.projectId), ...routineReads.projectIds]);
  const relevant = sources.filter((source) => projects.has(source.id));
  const runs = new Map(relevant.map((source) => [source.id, new Map(source.runs().map((run) => [run.id, run]))]));
  const context = cachedGoalPrContext(new Map(relevant.map((source) => [source.id, source.root])));
  const shown = withLandedChecklist(goal, runs, context);
  const saved = shown.checklist?.mine?.find((item) => item.id === itemId);
  if (saved) return { itemId, kind: 'saved', title: saved.title, done: saved.done, tasks: saved.task ? [taskRef(saved.task)] : [] };
  const ticked = checklist?.ticked?.[itemId];
  const routine = routineReads.match(relevant.map((source) => ({
    projectId: source.id, dataDir: source.dataDir ?? join(source.root, '.ai/cezar'), runs: [...(runs.get(source.id)?.values() ?? [])],
  })), runs).get(goal.id);
  const routineTasks = routine && projectGoalRoutineWork(routine.matches, routine.input, runs, context).tasks;
  const tasks = resolveGoalTasks(shown, runs, context, routineTasks);
  const gap = checklist?.gaps?.find((entry) => `gap:${entry.id}` === itemId);
  if (gap) {
    const linked = gap.taskRef && tasks.find((task) => taskKey(task) === taskKey(gap.taskRef!));
    return { itemId, kind: 'gap', title: gap.title, done: ticked ?? (linked?.landed === true), tasks: gap.taskRef ? [taskRef(gap.taskRef)] : [] };
  }
  const group = tasks.filter((task) => !task.viaItem && !task.viaRoutine && task.prNumber !== undefined &&
    `pr:${task.projectId}#${task.prNumber}` === itemId);
  const first = group[0];
  if (first) {
    if (!finishing) {
      const work = goalItemWork(shown, runs, context);
      const prKey = `${first.projectId}#${first.prNumber}`;
      const coveredByOpenMine = (shown.checklist?.mine ?? []).some((item) => {
        if (item.done || checklist?.dismissed?.[item.id] || !item.task) return false;
        const gate = goalChecklistFinalRole(item);
        // Same eligibility as goal-priorities.ts `checklistRows`, so a shown row is always resolvable.
        if (gate === 'review' || gate === 'verify' || item.doneBy === 'goal-pr' || item.fixedIn) return false;
        const run = runs.get(item.task.projectId)?.get(item.task.runId);
        if (!run || !canFixChecklistItem(run)) return false;
        // A dispatched child's PRs are inherited from its parent; it does not tick on their merge.
        const prs = run.dispatch?.parentRunId ? [] : work?.[item.id]?.prs ?? [];
        return group.some((task) => taskKey(task) === taskKey(item.task!)) ||
          prs.some((pr) => `${pr.projectId}#${pr.number}` === prKey);
      });
      if (coveredByOpenMine) return undefined;
    }
    const isReview = (task: typeof first) => /review/i.test(task.workflow) || /^(re-?)?review\b/i.test(task.title.trim());
    const main = group.find((task) => !isReview(task) && !/^fix review\b/i.test(task.title.trim()))
      ?? group.find((task) => !isReview(task))
      ?? group.find((task) => task.taskState === 'waiting_on_you')
      ?? first;
    const status = group.some((task) => task.prStatus === 'merged') ? 'merged' : group.find((task) => task.prStatus)?.prStatus;
    const closedWithDate = status === 'closed' && group.some((task) => task.prStatus === 'closed' && task.prEndedAt);
    if (!finishing && status === 'closed' && (ticked === false || (!closedWithDate && ticked !== true))) return undefined;
    return {
      itemId, kind: 'pr', title: goalPrChecklistTitle(goal.title, main, group),
      done: ticked ?? (status === 'merged' || status === 'closed'),
      tasks: group.map(taskRef),
    };
  }
  const task = tasks.find((entry) => !entry.viaRoutine && entry.prNumber === undefined &&
    `task:${entry.projectId}/${entry.runId}` === itemId);
  if (!task || (checklist?.mine ?? []).some((item) => item.task && taskKey(item.task) === taskKey(task))) return undefined;
  if (!finishing && !ticked && !['queued', 'in_progress', 'waiting_on_you', 'failed'].includes(task.taskState)) return undefined;
  return { itemId, kind: 'task', title: goalChecklistTitle([task.taskOutcome, task.title, goal.title]), done: ticked === true, tasks: [taskRef(task)] };
}

function requestMessage(message: ManagerMessage | undefined): message is RequestMessage {
  return message?.kind === 'user' && message.checklistRemoval !== undefined;
}

/** A moved goal or a cockpit that exited before running its queue leaves a retryable receipt. */
function readRequest(message: RequestMessage, managerId: string, goalId: string): GoalItemRemoval {
  const { workspaceId, goalId: queuedGoalId, wakePid, ...request } = message.checklistRemoval;
  if (request.status !== 'pending') return request;
  if (workspaceId !== managerId || queuedGoalId !== goalId) return { ...request, status: 'failed' };
  try {
    process.kill(wakePid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return { ...request, status: 'failed' };
  }
  return request;
}

export function readGoalItemRemovals(store: GoalsStore, managerId: string, goalId: string): GoalItemRemoval[] {
  return store.allMessages(managerId, goalId)
    .filter(requestMessage)
    .map((message) => readRequest(message, managerId, goalId))
    .filter((request) => request.status !== 'completed');
}

/** One auditable user message per removal. The goal chat is the receipt and follows the goal. */
export class GoalItemRemovals {
  private readonly completing = new Set<string>();

  constructor(private readonly goals: GoalsStore) {}

  request(input: Scope & {
    goalId: string; itemId: string; retry?: string; managerDir: string; at: string;
    /** Synchronous admission. Publish the message only when a wake can be accepted. */
    wake: (message: RequestMessage) => ManagerRefusal | undefined;
  }): GoalItemRemoval | ManagerRefusal {
    const { manager: { id: managerId }, goalId, itemId, retry, managerDir, at, wake } = input;
    // The usual manager lease lasts a full turn. This lock only protects receipt lookup and admission
    // from a second cockpit sharing the same home while the manager is working.
    let unlock: () => void;
    try {
      assertCezarHomeWriteIsSandboxed(managerDir);
      unlock = lockfile.lockSync(join(managerDir, 'item-removal'), { realpath: false, onCompromised: () => {} });
    } catch {
      return { error: 'Another removal request is being recorded or the goal cannot be written. Try again.', status: 409 };
    }
    try {
      const goal = this.goals.get(managerId, goalId);
      if (!goal) return { error: 'Goal not found.', status: 404 };
      const prior = this.goals.allMessages(managerId, goalId).filter(requestMessage)
        .filter((message) => message.checklistRemoval.itemId === itemId).at(-1);
      const previous = prior && readRequest(prior, managerId, goalId);
      if (previous?.status === 'pending' || previous?.status === 'completed') return previous;
      const item = readItem(goal, itemId, input, this.goals, previous?.status === 'failed');
      if (!item) return itemMissing;
      if (previous?.status === 'failed' && previous.attemptId !== retry) {
        return { error: 'The manager did not handle the earlier request. Reload the checklist and try again.', status: 409 };
      }
      const request: GoalItemRemoval = { ...item, attemptId: randomUUID(), status: 'pending' };
      const reusable = previous?.status === 'failed' ? prior : undefined;
      const authorText = `Please remove checklist item “${item.title.replace(/\s+/g, ' ')}” (${itemId}).`;
      const taskText = item.tasks.map((task) => `[[task:${task.projectId}/${task.runId}]]`).join(' ');
      const message: RequestMessage = {
        id: reusable?.id ?? randomUUID(),
        seq: reusable?.seq ?? this.goals.nextSeq(managerId, goalId),
        at: reusable?.at ?? at,
        kind: 'user',
        text: taskText ? `${authorText}\n\nLinked work: ${taskText}` : authorText,
        ...(item.tasks.length ? { sourceTasks: item.tasks } : {}),
        checklistRemoval: { ...request, workspaceId: managerId, goalId, wakePid: process.pid },
      };
      const refusal = wake(message);
      if (refusal) return refusal;
      const receipt = this.goals.message(managerId, goalId, message.id);
      if (!requestMessage(receipt) || receipt.checklistRemoval.status === 'failed') {
        return { error: 'The manager could not be woken for this removal.', status: 409 };
      }
      return request;
    } finally {
      unlock();
    }
  }

  fail(managerId: string, goalId: string, requestId: string, publish: Publish): void {
    const message = this.goals.message(managerId, goalId, requestId);
    if (requestMessage(message) && message.checklistRemoval.status === 'pending') {
      publish({ ...message, checklistRemoval: { ...message.checklistRemoval, status: 'failed' } });
    }
  }

  async complete(input: Scope & {
    goalId: string; requestId: string; at: () => string;
    authorized: () => boolean;
    otherGoals: () => Goal[];
    permission: (task: Task, run: RunRecord) => ManagerRefusal | undefined;
    cancel: (task: Task, stillAuthorized: () => boolean) => Promise<ManagerRefusal | undefined>;
    publish: Publish;
  }): Promise<{ ok: true } | ManagerRefusal> {
    const { manager: { id: managerId }, goalId, requestId, sources, at, authorized, otherGoals, permission, cancel, publish } = input;
    const denied = { error: 'Only this goal manager’s current removal turn can handle the request.', status: 403 } as const;
    if (!authorized()) return denied;
    const message = this.goals.message(managerId, goalId, requestId);
    if (!requestMessage(message)) return itemMissing;
    const request = message.checklistRemoval;
    if (request.status === 'completed') return { ok: true };
    if (readRequest(message, managerId, goalId).status !== 'pending') return denied;
    if (this.completing.has(requestId)) return { error: 'The removal is already being handled.', status: 409 };
    this.completing.add(requestId);
    const currentItem = () => {
      const goal = this.goals.get(managerId, goalId);
      const item = goal && readItem(goal, request.itemId, input, this.goals, true);
      const expected = new Set(request.tasks.map(taskKey));
      return item && item.kind === request.kind && item.tasks.length === expected.size && item.tasks.every((task) => expected.has(taskKey(task)))
        ? goal : undefined;
    };
    const shared = (goal: Goal, task: Task) => {
      const key = taskKey(task);
      return goal.checklist?.mine?.some((item) => item.id !== request.itemId && item.task && taskKey(item.task) === key)
        || goal.checklist?.gaps?.some((gap) => `gap:${gap.id}` !== request.itemId && gap.taskRef && taskKey(gap.taskRef) === key)
        || otherGoals().some((other) =>
          other.taskRefs.some((ref) => taskKey(ref) === key)
          || other.checklist?.mine?.some((item) => item.task && taskKey(item.task) === key)
          || other.checklist?.gaps?.some((gap) => gap.taskRef && taskKey(gap.taskRef) === key));
    };
    try {
      const goal = currentItem();
      if (!goal) return changed;
      const work = (task: Task) => sources.find((source) => source.id === task.projectId)?.runs().find((run) => run.id === task.runId);
      if (request.tasks.some((task) => !sources.some((source) => source.id === task.projectId))) {
        return { error: 'A project with linked work is unavailable.', status: 409 };
      }
      const running = (task: Task) => {
        const run = work(task);
        return run !== undefined && activeWork(run);
      };
      for (const task of request.tasks) {
        const run = work(task);
        if (!run || !activeWork(run)) continue;
        if (shared(goal, task)) {
          return { error: 'An active task is also attached to another checklist item or goal. Resolve the shared work first.', status: 409 };
        }
        const refused = permission(task, run);
        if (refused) return refused;
      }
      for (const task of request.tasks) {
        if (!running(task)) continue;
        const stillAuthorized = () => {
          const latest = currentItem();
          return authorized() && latest !== undefined && !shared(latest, task);
        };
        const refused = await cancel(task, stillAuthorized);
        if (refused) return refused;
      }
      const latest = currentItem();
      if (!authorized()) return denied;
      if (!latest) return changed;
      if (request.tasks.some(running)) return { error: 'Linked work is still active. The checklist item was kept.', status: 409 };
      const { mine: _mine, tickedAt: _tickedAt, ...derived } = latest.checklist ?? {};
      const removed = request.kind === 'saved'
        ? this.goals.removeChecklistItem(managerId, goalId, request.itemId, at())
        : this.goals.update(managerId, goalId, { checklist: {
          ...derived,
          dismissed: { ...derived.dismissed, [request.itemId]: true },
        } }, at());
      if (!removed) return itemMissing;
      publish({ ...message, checklistRemoval: { ...request, status: 'completed' } });
      return { ok: true };
    } finally {
      this.completing.delete(requestId);
    }
  }
}
