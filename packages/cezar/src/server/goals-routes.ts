import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Hono, type Context, type Next } from 'hono';
import { withStackedAsksAll } from '../managers/stacked-asks.ts';
import { overlayPrEnded } from './review-question-lifecycle.ts';
import {
  isAutomaticDoneBy,
  QUICK_TASKS_GOAL,
  type AttachmentEntry,
  type AttachmentInput,
  addGoalChecklistItemInputSchema,
  linkTaskGoalItemInputSchema,
  taskGoalItemsQuerySchema,
  type LinkTaskGoalItemResponse,
  type TaskGoalItemsResponse,
  completeGoalInputSchema,
  createGoalInputSchema,
  decideGoalCompletionInputSchema,
  goalChecklistFinalRole,
  goalChecklistItemParamSchema,
  goalItemRemovalParamSchema,
  goalItemRemovalRequestInputSchema,
  goalItemRemovalCompleteInputSchema,
  goalTryVerdictInputSchema,
  goalItemDoneInputSchema,
  goalItemRemovalParamSchema as goalItemDoneParamSchema,
  type GoalItemReopenResponse,
  type GoalItemRemovalRequestResponse,
  type GoalItemRemovalCompleteResponse,
  goalChecklistOutcome,
  updateGoalChecklistItemInputSchema,
  type GoalChecklistItemResponse,
  goalMemoryParamSchema,
  goalCompletionDecisionParamSchema,
  goalParamSchema,
  goalReviewReceiptParamSchema,
  goalReviewReceiptInputSchema,
  REVIEW_CHAT_REQUIRED,
  reviewChoiceNeedsChat,
  reviewPublishChoice,
  goalRoutineLinkParamSchema,
  goalTaskLinkParamSchema,
  legacyGoalChecklistPrNumber,
  MANAGER_TURN_TOKEN_HEADER,
  linkGoalRoutineInputSchema,
  combineGoalRoutinesInputSchema,
  type CombineGoalRoutinesInput,
  type CombineGoalRoutinesResponse,
  linkGoalTaskInputSchema,
  managerIdParamSchema,
  managerMessagesQuerySchema,
  managerReviewReceiptParamSchema,
  mergeGoalInputSchema,
  moveGoalInputSchema,
  proposeGoalCompletionInputSchema,
  type ProposeGoalCompletionResponse,
  putManagerMemoryInputSchema,
  reorderGoalChecklistInputSchema,
  resumeGoalInputSchema,
  isQuickTasksGoal,
  routineIdOf,
  routinesQuerySchema,
  sendGoalMessageInputSchema,
  undoMoveGoalInputSchema,
  updateGoalInputSchema,
  type Goal,
  type GoalDetailResponse,
  type GoalLifecycleResponse,
  type GoalListResponse,
  type ChatMessageLocation,
  type GoalMessageResponse,
  type GoalResponse,
  type GoalReviewReceiptResponse,
  type Manager,
  type ManagerMessage,
  type SayTaskDefaults,
  type GoalMessageAboutItem,
  type MergeGoalResponse,
  type MoveGoalResponse,
  type RoutinesResponse,
  type UndoMoveGoalResponse,
} from '@open-mercato/cezar-contract';
import type { ManagerEngine, ManagerRefusal } from '../managers/engine.ts';
import { CHECKLIST_FIXER_REQUIRED } from '../dispatch/engine.ts';
import { automaticChecklistItemTitle, applyDetectedFixes, canFixChecklistItem } from '../managers/goal-items.ts';
import { openGoalDecisions } from '../managers/goal-attention.ts';
import { skippedCard, type AttentionSkipStore } from '../attention/skips.ts';
import { goalRoutineReads, type GoalRoutineMatch } from '../managers/goal-routine-reads.ts';
import { hasExactRoutinePr, projectGoalRoutineWork } from '../managers/goal-routine-checklist.ts';
import type { GoalRoutineReconciler } from '../managers/goal-routine-reconcile.ts';
import { goalChecklistPriorities, reorderableGoalChecklistIds } from '../managers/goal-priorities.ts';
import { cachedGoalPrContext, loadGoalPrContext, type GoalPrContext, type GoalRunsByProject } from '../managers/goal-prs.ts';
import { readGoalItemRemovals } from '../managers/goal-item-removal.ts';
import { GoalItemDoneNotices, isGoalItemTicked, markedDoneNotice, reopenedNotice, tickGoalItem } from '../managers/goal-item-done.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import { WorkspaceReorg } from '../managers/reorg.ts';
import {
  buildWorkspaceRoutines,
  goalRunRefs,
  checklistRowTasks,
  resolveGoalTasks,
  summarizeGoal,
  withLandedChecklist,
  type ProjectRoutineSource,
} from '../managers/routines.ts';
import { openAsk } from '../managers/questions.ts';
import type { ManagerStore } from '../managers/store.ts';
import type { RunRecord } from '../runs/store.ts';
import { MessageReceipts } from './message-receipts.ts';
import { reviewActionTarget, reviewApprovalError, REVIEW_COCKPIT_ERROR, type createReviewApproval } from './review-approval.ts';
import type { createReviewPublishReceipts } from '../managers/review-publish-receipts.ts';
import { jsonZodValidator, paramZodValidator, queryZodValidator } from './validators.ts';

export interface GoalsRoutesDeps {
  requireManagers: (c: Context, next: Next) => Promise<Response | void>;
  /** Server teardown: Mark as done's pending notices are cleared with it. */
  onDispose?: (cleanup: () => void) => void;
  /** Skipped cards (item-cfec0d): left out of a goal's open cards and its banner. */
  attentionSkips?: Pick<AttentionSkipStore, 'snapshot'>;
  managerStore: ManagerStore;
  goalsStore: GoalsStore;
  /** Resolve the manager's connected projects with their read-only dataDirs and runs. */
  projectSources: (manager: Manager, projectIds?: ReadonlySet<string>) => Promise<ProjectRoutineSource[]>;
  /** Pause or enable a linked project automation; returns true if its state actually changed. */
  setAutomationEnabled: (projectId: string, automationId: string, enabled: boolean) => Promise<boolean>;
  /** A project routine was filed under a goal: its reports go to that manager unless it already reports somewhere (spec § 3.4). */
  routineLinked?: (managerId: string, projectId: string, automationId: string) => Promise<void>;
  /** Combine per-project script routines into one routine across projects (spec 2026-12-16-multi-project-automations). */
  combineRoutines?: (managerId: string, goalId: string, input: CombineGoalRoutinesInput) => Promise<CombineGoalRoutinesResponse | { error: string; status: 400 | 403 | 404 | 409 }>;
  goalWriteRefusal: ManagerEngine['goalWriteRefusal'];
  /** A manager turn created a goal (`cez-manager goal create`): the engine files the user's message under it. */
  goalCreatedByTurn?: ManagerEngine['goalCreatedByTurn'];
  requestItemRemoval?: ManagerEngine['requestGoalItemRemoval'];
  completeItemRemoval?: ManagerEngine['completeGoalItemRemoval'];
  memoryInstructions?: ManagerEngine['memoryInstructions'];
  proposeGoalCompletion?: ManagerEngine['proposeGoalCompletion'];
  settleGoalCompletion?: ManagerEngine['settleGoalCompletion'];
  mergeGoal?: ManagerEngine['mergeGoal'];
  /** Blind publish cards in a goal's thread take the drafts their task already stored (#2616). */
  withStoredDrafts?: (managerId: string, messages: readonly ManagerMessage[]) => Promise<ManagerMessage[]>;
  reconcileReviewAsks?: (managerId: string, goalId: string, messages: readonly ManagerMessage[]) => Promise<Map<string, ManagerMessage>>;
  reviewReceipts?: ReturnType<typeof createReviewPublishReceipts>;
  isManagerAgent?: (c: Context) => boolean;
  reviewApproval?: ReturnType<typeof createReviewApproval>;
  /** Notify manager scheduler/UI after a manager's jobs were paused or resumed. */
  onManagerJobsChanged?: (managerId: string) => void;
  /** Wake the workspace manager with the goal as context and stream its reply into the goal's thread. */
  sendGoalMessage?: (
    managerId: string,
    goalId: string,
    text: string,
    askId?: string,
    attachments?: AttachmentInput[],
    fromAgent?: boolean,
    hold?: boolean,
    taskDefaults?: SayTaskDefaults,
    aboutItem?: GoalMessageAboutItem,
  ) => ManagerMessage | GoalMessageResponse | ManagerRefusal | Promise<ManagerMessage | GoalMessageResponse | ManagerRefusal>;
  /** A message's attachments read back (staged uploads included), or the refusal: the workspace route's own reader. */
  readAttachments?: (entries: AttachmentEntry[]) => AttachmentInput[] | string;
  /** A goal's merge setting changed: withdraw the open merge questions that are now off. */
  withdrawMergeProposals?: (managerId: string) => void;
  /** Shared workspace reorganization engine (move goal + undo). */
  reorg?: WorkspaceReorg;
  routineChecklist?: GoalRoutineReconciler;
  now?: () => Date;
}

const MANAGER_NOT_FOUND = { error: 'manager not found' } as const;
const GOAL_NOT_FOUND = { error: 'goal not found' } as const;
const ITEM_NOT_FOUND = { error: 'checklist item not found' } as const;

function goalProjectIds(goals: readonly Goal[], includeRoutines = false): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const goal of goals) {
    for (const ref of goalRunRefs(goal)) ids.add(ref.projectId);
    if (includeRoutines) {
      for (const ref of goal.routineRefs) if (ref.kind === 'automation') ids.add(ref.projectId);
    }
  }
  return ids;
}

function runsMapOf(sources: readonly ProjectRoutineSource[]): Map<string, Map<string, RunRecord>> {
  const map = new Map<string, Map<string, RunRecord>>();
  for (const source of sources) {
    map.set(source.projectId, new Map(source.runs.map((run) => [run.id, run])));
  }
  return map;
}

function projectRootsOf(sources: readonly ProjectRoutineSource[]): ReadonlyMap<string, string> {
  return new Map(sources.map((source) => [source.projectId, join(source.dataDir, '..', '..')]));
}

function isProjectInScope(manager: Manager, projectId: string, sources: readonly ProjectRoutineSource[]): boolean {
  return (manager.projects === 'all' || manager.projects.includes(projectId))
    && sources.some((source) => source.projectId === projectId);
}

function loadChecklistPrContext(goal: Goal, match: GoalRoutineMatch | undefined, roots: ReturnType<typeof projectRootsOf>, runs: GoalRunsByProject) {
  const key = ({ projectId, runId }: { projectId: string; runId: string }) => `${projectId}/${runId}`;
  const routine = new Set(match?.matches.filter(hasExactRoutinePr).map(({ ref }) => key(ref)));
  const manual = new Set(goal.checklist?.mine?.flatMap(({ task }) => task ? [key(task)] : []));
  return loadGoalPrContext(roots, runs, goalRunRefs(goal).filter((ref) => !routine.has(key(ref)) || manual.has(key(ref))));
}

/**
 * Stamps `fixedIn` on items with item-specific proof (trailer or child merge) and drops in-goal-PR
 * stamps that lost it. Read paths only: a git check per finished child, cached 30s.
 */
async function withFixedItems(
  goalsStore: GoalsStore,
  managerId: string,
  goal: Goal,
  roots: ReadonlyMap<string, string>,
  runsByProject: ReadonlyMap<string, ReadonlyMap<string, RunRecord>>,
  at: string,
  prContext: GoalPrContext,
  caller: object = {},
): Promise<Goal> {
  return applyDetectedFixes(goalsStore, managerId, goal, runsByProject, (projectId) => roots.get(projectId), at, prContext, undefined, caller);
}

export type RoutineToggleDeps = Pick<GoalsRoutesDeps, 'managerStore' | 'setAutomationEnabled' | 'onManagerJobsChanged'>;

/** Re-enables the routines a goal paused (`pausedWithGoal`); returns their routine ids. */
export async function resumePausedRoutines(deps: RoutineToggleDeps, manager: Manager, goal: Goal, at: string): Promise<string[]> {
  const resumedIds: string[] = [];
  const jobIdsToResume = new Set<string>();

  for (const ref of goal.routineRefs) {
    if (!ref.pausedWithGoal) continue;
    if (ref.kind === 'manager-job') {
      const job = manager.jobs.find((j) => j.id === ref.jobId);
      if (job && !job.enabled) {
        jobIdsToResume.add(job.id);
        resumedIds.push(routineIdOf(ref));
      }
    } else {
      const changed = await deps.setAutomationEnabled(ref.projectId, ref.automationId, true);
      if (changed) resumedIds.push(routineIdOf(ref));
    }
  }

  if (jobIdsToResume.size > 0) {
    deps.managerStore.update(manager.id, (current) => ({
      ...current,
      jobs: current.jobs.map((job) => (jobIdsToResume.has(job.id) ? { ...job, enabled: true } : job)),
      updatedAt: at,
    }));
    deps.onManagerJobsChanged?.(manager.id);
  }
  return resumedIds;
}

/**
 * Chained Hono family for workspace goals, goal memory, goal chat, task/routine links, and the
 * unified routine read model. Mounted on `workspaceV1` alongside `managersRoutes`.
 */
export function goalsRoutinesRoutes(deps: GoalsRoutesDeps) {
  const iso = () => (deps.now ? deps.now() : new Date()).toISOString();
  const refuseGoalWrite = (c: Context, id: string) => {
    const refusal = deps.goalWriteRefusal(id, c.req.header(MANAGER_TURN_TOKEN_HEADER));
    return refusal ? c.json({ error: refusal.error }, refusal.status) : undefined;
  };
  const projectRoutine = (goal: Goal, match: GoalRoutineMatch, runs: GoalRunsByProject, context: GoalPrContext) =>
    deps.routineChecklist?.project(goal, match, runs, context) ?? projectGoalRoutineWork(match.matches, match.input, runs, context);
  // Linked jobs run in their goal's chat, and linked automations post reports there.
  const routineMessages = (id: string) => [
    ...deps.managerStore.messages(id),
    ...deps.goalsStore.list(id)
      .filter((goal) => goal.routineRefs.length > 0)
      .flatMap((goal) => deps.goalsStore.allMessages(id, goal.id).filter((message) => message.kind === 'assistant' && message.turn === 'job')),
  ];
  // Where a card can ask the user about a waiting routine run's task: the workspace chat and open goals' chats.
  const cardMessages = (id: string) => () => [
    ...deps.managerStore.messages(id),
    ...deps.goalsStore.list(id).filter((goal) => goal.status !== 'done').flatMap((goal) => deps.goalsStore.allMessages(id, goal.id)),
  ];
  // The review sweep asks GitHub whether each card's PR ended: it never holds the read (item-845533).
  // A close it writes reaches the page live; an unopened project's `prEnded` overlays the next read.
  const reviewSweeps = new Map<string, Promise<void>>();
  const reviewSwept = new Map<string, Map<string, ManagerMessage>>();
  const sweepReviews = (id: string, goalId: string) => {
    const key = JSON.stringify([id, goalId]);
    if (deps.reconcileReviewAsks && !reviewSweeps.has(key)) {
      const sweep = deps.reconcileReviewAsks(id, goalId, deps.goalsStore.allMessages(id, goalId))
        .then((found) => { reviewSwept.set(key, found); }, () => undefined)
        .finally(() => reviewSweeps.delete(key));
      reviewSweeps.set(key, sweep);
    }
    return reviewSwept.get(key);
  };
  const skippedIn = (managerId: string) => skippedCard(managerId, deps.attentionSkips?.snapshot() ?? []);
  const workspaceDecisions = (managerId: string) => openGoalDecisions(deps.managerStore.messages(managerId), 'card', skippedIn(managerId));
  const summarize = (manager: Manager, goal: Goal, sources: readonly ProjectRoutineSource[], runs = runsMapOf(sources)) =>
    summarizeGoal(manager, goal, deps.goalsStore, runs, cachedGoalPrContext(projectRootsOf(sources)), undefined,
      workspaceDecisions(manager.id), skippedIn(manager.id));
  const sendReceipts = new MessageReceipts<GoalMessageResponse>();
  const doneNotices = new GoalItemDoneNotices();
  deps.onDispose?.(() => doneNotices.dispose());
  // Said as the user about the item, so the manager reads it on its turn; a paused workspace holds it.
  const sayAboutItem = async (manager: Manager, goalId: string, text: string, aboutItem: GoalMessageAboutItem) => {
    if (!deps.goalsStore.get(manager.id, goalId)) return;
    const sent = await deps.sendGoalMessage?.(manager.id, goalId, text, undefined, [], false, manager.inactive !== undefined, undefined, aboutItem);
    if (!sent || (!('kind' in sent) && 'error' in sent)) deps.goalsStore.appendUserMessage(manager.id, goalId, text, iso());
  };
  const reorg =
    deps.reorg ??
    new WorkspaceReorg({
      managerStore: deps.managerStore,
      goalsStore: deps.goalsStore,
      removeManager: async () => false,
      onChanged: (ids) => {
        for (const id of ids) deps.onManagerJobsChanged?.(id);
      },
      now: () => (deps.now ? deps.now().getTime() : Date.now()),
    });

  async function pauseLinkedRoutines(manager: Manager, goalId: string): Promise<string[]> {
    const goal = deps.goalsStore.get(manager.id, goalId);
    if (!goal) return [];
    const pausedIds: string[] = [];
    const jobIdsToPause = new Set<string>();

    for (const ref of goal.routineRefs) {
      if (ref.kind === 'manager-job') {
        const job = manager.jobs.find((j) => j.id === ref.jobId);
        if (job?.enabled) {
          jobIdsToPause.add(job.id);
          pausedIds.push(routineIdOf(ref));
        }
      } else {
        const changed = await deps.setAutomationEnabled(ref.projectId, ref.automationId, false);
        if (changed) pausedIds.push(routineIdOf(ref));
      }
    }

    if (jobIdsToPause.size > 0) {
      deps.managerStore.update(manager.id, (current) => ({
        ...current,
        jobs: current.jobs.map((job) => (jobIdsToPause.has(job.id) ? { ...job, enabled: false } : job)),
        updatedAt: iso(),
      }));
      deps.onManagerJobsChanged?.(manager.id);
    }
    return pausedIds;
  }

  async function resumeLinkedRoutines(manager: Manager, goalId: string): Promise<string[]> {
    const goal = deps.goalsStore.get(manager.id, goalId);
    return goal ? resumePausedRoutines(deps, manager, goal, iso()) : [];
  }

  const completionInFlight = new Set<string>();
  const QUICK_TASKS_PINNED = { error: 'Quick tasks is every workspace’s home for one-off tasks: it cannot be marked done or deleted.', status: 409 } as const;

  async function completeGoal(manager: Manager, goal: Goal, openChecklistItems?: string[], actionId?: string): Promise<{ goal: Goal; pausedRoutineIds: string[] } | ManagerRefusal> {
    if (isQuickTasksGoal(goal)) return QUICK_TASKS_PINNED;
    const key = `${manager.id}/${goal.id}`;
    if (completionInFlight.has(key)) return { error: 'This goal’s completion is already being decided.', status: 409 };
    completionInFlight.add(key);
    try {
      const pausedRoutineIds = await pauseLinkedRoutines(manager, goal.id);
      const at = iso();
      const updated = deps.goalsStore.setLifecycle(manager.id, goal.id, 'done', at, {
        markPausedRoutineIds: new Set(pausedRoutineIds),
      });
      if (!updated) return { ...GOAL_NOT_FOUND, status: 404 };
      if (openChecklistItems?.length) {
        deps.goalsStore.appendQuietNote(
          manager.id,
          goal.id,
          `Marked done with ${openChecklistItems.length} ${openChecklistItems.length === 1 ? 'item' : 'items'} still open: ${openChecklistItems.join('; ')}.`,
          at,
        );
      }
      const pending = deps.goalsStore.pendingCompletion(manager.id, goal.id);
      if (pending) {
        const approved = pending.id === actionId;
        deps.settleGoalCompletion?.(manager.id, goal.id, pending, approved ? 'done' : 'dismissed', approved ? 'Marked done' : 'Already marked done');
      }
      return { goal: updated, pausedRoutineIds };
    } finally {
      completionInFlight.delete(key);
    }
  }

  /** The workspace goal a run's dispatch root, or the run itself, is filed under. */
  async function goalOfRun(projectId: string, runId: string): Promise<
    | { error: string; status: 404 }
    | { manager: Manager; goal: Goal | undefined; caller: RunRecord; rootId: string; runs: ReadonlyMap<string, RunRecord>; root: string }
  > {
    let caller: RunRecord | undefined;
    let runs: ReadonlyMap<string, RunRecord> | undefined;
    let firstManager: Manager | undefined;
    let root: string | undefined;
    for (const manager of deps.managerStore.list()) {
      const source = (await deps.projectSources(manager)).find((entry) => entry.projectId === projectId);
      if (!source) continue;
      root ??= join(source.dataDir, '..', '..');
      runs ??= new Map(source.runs.map((run) => [run.id, run]));
      caller ??= runs.get(runId);
      if (!caller) return { error: `no task ${runId} in project ${projectId}`, status: 404 };
      firstManager ??= manager;
      const rootId = caller.dispatch?.rootRunId ?? caller.id;
      const goal = deps.goalsStore.list(manager.id).find((entry) =>
        entry.taskRefs.some((ref) => ref.projectId === projectId && (ref.runId === rootId || ref.runId === caller!.id)),
      );
      if (goal) return { manager, goal, caller, rootId, runs, root };
    }
    if (!caller || !runs || !firstManager || root === undefined) return { error: `no workspace sees project ${projectId}`, status: 404 };
    return { manager: firstManager, goal: undefined, caller, rootId: caller.dispatch?.rootRunId ?? caller.id, runs, root };
  }

  return new Hono()
    .use('/workspace/managers/:id/goals', deps.requireManagers)
    .use('/workspace/managers/:id/goals/*', deps.requireManagers)
    .use('/workspace/managers/:id/routines', deps.requireManagers)
    .use('/workspace/goal-items', deps.requireManagers)
    .use('/workspace/goal-items/*', deps.requireManagers)
    /** A task's own goal: the goal its dispatch root (or itself) is filed under, with its items. */
    .get('/workspace/goal-items', queryZodValidator(taskGoalItemsQuerySchema), async (c) => {
      const { projectId, runId } = c.req.valid('query');
      const owner = await goalOfRun(projectId, runId);
      if ('error' in owner) return c.json({ error: owner.error }, owner.status);
      const runs = new Map([[projectId, owner.runs]]);
      const roots = new Map([[projectId, owner.root]]);
      const prContext = cachedGoalPrContext(roots);
      const goal = owner.goal && await withFixedItems(deps.goalsStore, owner.manager.id, owner.goal, roots, runs, iso(), prContext);
      const body: TaskGoalItemsResponse = goal
        ? {
            goal: { managerId: owner.manager.id, id: goal.id, title: goal.title },
            // As the goal reads elsewhere: an item whose task landed shows ticked.
            items: withLandedChecklist(goal, runs, prContext).checklist?.mine ?? [],
          }
        : { goal: null, items: [] };
      return c.json(body);
    })
    /**
     * A task links an item of its own goal to itself or to a task of its dispatch tree, so the item
     * follows the child doing the work. Anything outside the caller's tree or goal is refused.
     */
    .post('/workspace/goal-items/link', jsonZodValidator(linkTaskGoalItemInputSchema), async (c) => {
      const input = c.req.valid('json');
      const owner = await goalOfRun(input.projectId, input.callerRunId);
      if ('error' in owner) return c.json({ error: owner.error }, owner.status);
      if (!owner.goal || owner.goal.id !== input.goalId) {
        return c.json({ error: `goal ${input.goalId} is not the goal this task belongs to${owner.goal ? ` (${owner.goal.id})` : ' (it belongs to none)'}` }, 403);
      }
      const matches = owner.runs.has(input.runId) ? [owner.runs.get(input.runId)!] : [...owner.runs.values()].filter((run) => run.id.startsWith(input.runId));
      if (matches.length > 1) return c.json({ error: `${input.runId} matches ${matches.length} tasks in project ${input.projectId}: give more of its id` }, 409);
      const target = matches[0];
      if (!target) return c.json({ error: `no task ${input.runId} in project ${input.projectId}` }, 404);
      if (target.id !== owner.caller.id && (target.dispatch?.rootRunId ?? target.id) !== owner.rootId) {
        return c.json({ error: `task ${target.id} is not in this task's dispatch tree` }, 403);
      }
      if (!canFixChecklistItem(target)) return c.json({ error: CHECKLIST_FIXER_REQUIRED }, 409);
      const updated = deps.goalsStore.updateChecklistItem(owner.manager.id, owner.goal.id, input.itemId, { task: { projectId: input.projectId, runId: target.id } }, iso());
      if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
      if (updated === null) return c.json({ error: `no checklist item ${input.itemId} in goal ${owner.goal.id}` }, 404);
      const body: LinkTaskGoalItemResponse = { managerId: owner.manager.id, goalId: owner.goal.id, item: updated.item };
      return c.json(body);
    })
    .get('/workspace/managers/:id/goals', paramZodValidator(managerIdParamSchema), async (c) => {
      const manager = deps.managerStore.get(c.req.valid('param').id);
      if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
      // Existing workspaces get their pinned Quick tasks goal on load (item-3ce5f2).
      deps.goalsStore.ensureQuickTasks(manager.id, iso());
      const goalsToSummarize = deps.goalsStore.list(manager.id);
      const routineReads = goalRoutineReads(manager, goalsToSummarize, deps.goalsStore, () => deps.managerStore.messages(manager.id));
      const sources = await deps.projectSources(manager, new Set([...goalProjectIds(goalsToSummarize), ...routineReads.projectIds]));
      const runsByProject = runsMapOf(sources);
      const roots = projectRootsOf(sources);
      const prContext = cachedGoalPrContext(roots);
      const at = iso();
      // One turn-taker for the whole list, so a goal page opened meanwhile gets every other git slot.
      const listRead = {};
      const stored = await Promise.all(
        goalsToSummarize.map((goal) => withFixedItems(deps.goalsStore, manager.id, goal, roots, runsByProject, at, prContext, listRead)),
      );
      const routineMatches = routineReads.match(sources, runsByProject);
      const decisions = workspaceDecisions(manager.id);
      const checklistTasks: NonNullable<GoalListResponse['checklistTasks']> = {};
      const goals = stored.map((goal) => {
        const match = routineMatches.get(goal.id);
        const routine = match && projectRoutine(goal, match, runsByProject, prContext);
        const current = routine && routineReads.ready(goal.id, runsByProject)
          ? deps.goalsStore.migrateRoutineChecklist(goal, routine.legacy ?? [], at) : goal;
        const summary = summarizeGoal(manager, current, deps.goalsStore, runsByProject, prContext, routine, decisions, skippedIn(manager.id));
        // The phone To-dos derive PR and live-task rows from these, as the goal page does from its detail.
        const rowTasks = summary.status === 'done' ? [] : checklistRowTasks(summary, resolveGoalTasks(summary, runsByProject, prContext, routine?.tasks));
        if (rowTasks.length) checklistTasks[summary.id] = rowTasks;
        return summary;
      });
      const body: GoalListResponse = { goals, ...(Object.keys(checklistTasks).length ? { checklistTasks } : {}) };
      return c.json(body);
    })
    .post(
      '/workspace/managers/:id/goals',
      paramZodValidator(managerIdParamSchema),
      jsonZodValidator(createGoalInputSchema),
      async (c) => {
        const manager = deps.managerStore.get(c.req.valid('param').id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        // A manager's `goal create` (item-a7bf0f): chat and job turns only, as every goal write.
        const token = c.req.header(MANAGER_TURN_TOKEN_HEADER);
        const refused = token === undefined ? undefined : refuseGoalWrite(c, manager.id);
        if (refused) return refused;
        const { fromMessage, opening, ...input } = c.req.valid('json');
        const created = deps.goalsStore.create(manager.id, input, iso());
        if (token !== undefined) deps.goalCreatedByTurn?.(manager.id, created, token, fromMessage, opening);
        const sources = await deps.projectSources(manager);
        const body: GoalResponse = {
          goal: summarize(manager, created, sources),
        };
        return c.json(body, 201);
      },
    )
    .get('/workspace/managers/:id/goals/:goalId', paramZodValidator(goalParamSchema), async (c) => {
      const { id, goalId } = c.req.valid('param');
      const manager = deps.managerStore.get(id);
      if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
      const found = deps.goalsStore.get(id, goalId);
      if (!found) return c.json(GOAL_NOT_FOUND, 404);
      const routineReads = goalRoutineReads(manager, [found], deps.goalsStore, () => deps.managerStore.messages(id));
      const sources = await deps.projectSources(manager, new Set([...goalProjectIds([found], true), ...routineReads.projectIds]));
      const runsByProject = runsMapOf(sources);
      const match = routineReads.match(sources, runsByProject).get(goalId);
      const roots = projectRootsOf(sources);
      const prContext = await loadChecklistPrContext(found, match, roots, runsByProject);
      const fixed = await withFixedItems(deps.goalsStore, id, found, roots, runsByProject, iso(), prContext);
      const routines = buildWorkspaceRoutines({
        manager,
        goals: deps.goalsStore.list(id),
        messages: routineMessages(id),
        cardMessages: cardMessages(id),
        projects: sources,
        now: deps.now ? deps.now() : new Date(),
        filterGoalId: goalId,
      });
      const routine = match && projectRoutine(fixed, match, runsByProject, prContext);
      const goal = routine && routineReads.ready(goalId, runsByProject)
        ? deps.goalsStore.migrateRoutineChecklist(fixed, routine.legacy ?? [], iso()) : fixed;
      const summary = summarizeGoal(manager, goal, deps.goalsStore, runsByProject, prContext, routine,
        workspaceDecisions(id), skippedIn(id));
      deps.goalsStore.observeChecklistTicks(id, goal, summary, runsByProject, iso());
      const tasks = resolveGoalTasks(summary, runsByProject, prContext, routine?.tasks);
      const checklistRemovals = readGoalItemRemovals(deps.goalsStore, id, goalId);
      const body: GoalDetailResponse = {
        goal: checklistRemovals.length ? { ...summary, checklistRemovals } : summary,
        tasks,
        routines,
        checklistPriorities: goalChecklistPriorities(summary, runsByProject, { tasks, prContext, ...(summary.routineItems ? { routineItems: summary.routineItems } : {}) }),
      };
      return c.json(body);
    })
    .patch(
      '/workspace/managers/:id/goals/:goalId',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(updateGoalInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const input = c.req.valid('json');
      const links = input.checklist?.mine?.flatMap(({ id: itemId, task }) => task ? [{ itemId, task }] : []);
      const sources = links?.length ? await deps.projectSources(manager) : undefined;
      if (sources) {
        const currentRefusal = refuseGoalWrite(c, id);
        if (currentRefusal) return currentRefusal;
        const current = deps.goalsStore.get(id, goalId);
        if (!current) return c.json(GOAL_NOT_FOUND, 404);
        const existing = new Map(current.checklist?.mine?.map((item) => [item.id, item.task]));
        const runs = runsMapOf(sources);
        for (const { itemId, task } of links ?? []) {
          const previous = existing.get(itemId);
          if (previous?.projectId === task.projectId && previous.runId === task.runId) continue;
          const target = runs.get(task.projectId)?.get(task.runId);
          if (!target) return c.json({ error: `no task ${task.runId} in a project this workspace sees (${task.projectId})` }, 400);
          if (!canFixChecklistItem(target)) return c.json({ error: CHECKLIST_FIXER_REQUIRED }, 409);
        }
      }
        const updated = deps.goalsStore.update(id, goalId, input, iso());
        if (!updated) return c.json(GOAL_NOT_FOUND, 404);
        if (input.settings?.mergeProposals !== undefined || input.settings?.mergeWaitForChecks !== undefined) deps.withdrawMergeProposals?.(id);
        const body: GoalResponse = {
        goal: summarize(manager, updated, sources ?? await deps.projectSources(manager)),
        };
        return c.json(body);
      },
    )
    .delete('/workspace/managers/:id/goals/:goalId', paramZodValidator(goalParamSchema), (c) => {
      const { id, goalId } = c.req.valid('param');
      if (!deps.managerStore.get(id)) return c.json(MANAGER_NOT_FOUND, 404);
      const goal = deps.goalsStore.get(id, goalId);
      if (goal && isQuickTasksGoal(goal)) return c.json({ error: QUICK_TASKS_PINNED.error }, 409);
      return deps.goalsStore.remove(id, goalId) ? c.json({ ok: true as const }) : c.json(GOAL_NOT_FOUND, 404);
    })
    .post('/workspace/managers/:id/goals/:goalId/done', paramZodValidator(goalParamSchema), jsonZodValidator(completeGoalInputSchema, { absent: ({}) }), async (c) => {
      const { id, goalId } = c.req.valid('param');
      // The internal workspace-action call is made after approval and carries no turn token.
      if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined) return c.json({ error: 'Only the user can mark a goal done.' }, 403);
      const manager = deps.managerStore.get(id);
      if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
      const goal = deps.goalsStore.get(id, goalId);
      if (!goal) return c.json(GOAL_NOT_FOUND, 404);
      const { openChecklistItems } = c.req.valid('json');
      const result = await completeGoal(manager, goal, openChecklistItems);
      if ('error' in result) return c.json({ error: result.error }, result.status);
      const body: GoalLifecycleResponse = { ...result, goal: summarize(manager, result.goal, await deps.projectSources(manager)) };
      return c.json(body);
    })
    .post(
      '/workspace/managers/:id/goals/:goalId/completion-proposals',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(proposeGoalCompletionInputSchema),
      (c) => {
        const { id, goalId } = c.req.valid('param');
        const result: ProposeGoalCompletionResponse | ManagerRefusal = deps.proposeGoalCompletion?.(
          id, goalId, c.req.valid('json').evidence, c.req.header(MANAGER_TURN_TOKEN_HEADER),
        ) ?? { error: 'Goal completion proposals are unavailable.', status: 409 };
        return 'error' in result ? c.json({ error: result.error }, result.status) : c.json(result, 201);
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/completion-proposals/:actionId/decision',
      paramZodValidator(goalCompletionDecisionParamSchema),
      jsonZodValidator(decideGoalCompletionInputSchema),
      async (c) => {
        const { id, goalId, actionId } = c.req.valid('param');
        if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) {
          return c.json({ error: 'Only the user can decide goal completion.' }, 403);
        }
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const goal = deps.goalsStore.get(id, goalId);
        if (!goal) return c.json(GOAL_NOT_FOUND, 404);
        if (!deps.settleGoalCompletion) return c.json({ error: 'Goal completion proposals are unavailable.' }, 409);
        const proposal = deps.goalsStore.message(id, goalId, actionId);
        if (proposal?.kind !== 'action' || proposal.action.type !== 'complete-goal') {
          return c.json({ error: 'Completion proposal not found.' }, 404);
        }
        const key = `${id}/${goalId}`;
        if (proposal.status !== 'pending' || goal.status === 'done' || completionInFlight.has(key)) {
          return c.json({ error: 'This goal’s completion proposal is no longer waiting for a decision.' }, 409);
        }
        const input = c.req.valid('json');
        if (input.decision === 'approve') {
          const result = await completeGoal(manager, goal, input.openChecklistItems, actionId);
          if ('error' in result) return c.json({ error: result.error }, result.status);
        } else {
          completionInFlight.add(key);
          try {
            if (input.remaining) {
              // An explicit reply stays in this goal rather than going through work routing.
              const sent = await deps.sendGoalMessage?.(id, goalId, input.remaining, actionId);
              if (!sent) return c.json({ error: 'Goal chat is unavailable.' }, 409);
              if (!('kind' in sent) && 'error' in sent) return c.json({ error: sent.error }, sent.status);
            }
            deps.settleGoalCompletion(id, goalId, proposal, 'rejected', 'Kept open');
          } finally {
            completionInFlight.delete(key);
          }
        }
        return c.json({ ok: true as const });
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/merge',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(mergeGoalInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const { targetGoalId } = c.req.valid('json');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        if (goalId === targetGoalId) return c.json({ error: 'cannot merge a goal into itself' }, 400);
        const result = deps.mergeGoal
          ? deps.mergeGoal(id, goalId, targetGoalId, iso())
          : deps.goalsStore.merge(id, goalId, targetGoalId, iso());
        if (!result) return c.json(GOAL_NOT_FOUND, 404);
        if (!deps.mergeGoal) {
          const pending = deps.goalsStore.pendingCompletion(id, goalId);
          if (pending) deps.settleGoalCompletion?.(id, goalId, pending, 'dismissed', 'Goal merged');
        }
        const sources = await deps.projectSources(manager);
        const runs = runsMapOf(sources);
        const body: MergeGoalResponse = {
          merged: summarize(manager, result.merged, sources, runs),
          target: summarize(manager, result.target, sources, runs),
          movedTasks: result.movedTasks,
          movedRoutines: result.movedRoutines,
        };
        return c.json(body);
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/move',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(moveGoalInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const { targetManagerId } = c.req.valid('json');
        const outcome = reorg.moveGoal(id, goalId, targetManagerId, iso());
        if ('error' in outcome) return c.json({ error: outcome.error }, outcome.status);
        const target = deps.managerStore.get(targetManagerId);
        if (!target) return c.json(MANAGER_NOT_FOUND, 404);
        const sources = await deps.projectSources(target);
        const body: MoveGoalResponse = {
          goal: summarize(target, outcome.goal, sources),
          fromManagerId: outcome.fromManagerId,
          targetManagerId: outcome.targetManagerId,
          addedProjects: outcome.addedProjects,
          undoToken: outcome.undoToken,
        };
        return c.json(body);
      },
    )
    .post(
      '/workspace/managers/:id/goals/undo-move',
      paramZodValidator(managerIdParamSchema),
      jsonZodValidator(undoMoveGoalInputSchema),
      async (c) => {
        const { undoToken } = c.req.valid('json');
        const outcome = reorg.undoMoveGoal(undoToken, iso());
        if ('error' in outcome) return c.json({ error: outcome.error }, outcome.status);
        const manager = deps.managerStore.get(outcome.managerId);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const sources = await deps.projectSources(manager);
        const body: UndoMoveGoalResponse = {
          goal: summarize(manager, outcome.goal, sources),
          managerId: outcome.managerId,
        };
        return c.json(body);
      },
    )
    .post('/workspace/managers/:id/goals/:goalId/pause', paramZodValidator(goalParamSchema), async (c) => {
      const { id, goalId } = c.req.valid('param');
      const manager = deps.managerStore.get(id);
      if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
      if (!deps.goalsStore.get(id, goalId)) return c.json(GOAL_NOT_FOUND, 404);
      const pausedRoutineIds = await pauseLinkedRoutines(manager, goalId);
      const updated = deps.goalsStore.setLifecycle(id, goalId, 'paused', iso(), {
        markPausedRoutineIds: new Set(pausedRoutineIds),
      });
      if (!updated) return c.json(GOAL_NOT_FOUND, 404);
      const sources = await deps.projectSources(manager);
      const body: GoalLifecycleResponse = {
        goal: summarize(manager, updated, sources),
        pausedRoutineIds,
      };
      return c.json(body);
    })
    .post(
      '/workspace/managers/:id/goals/:goalId/resume',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(resumeGoalInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const { resumeRoutines } = c.req.valid('json');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const currentGoal = deps.goalsStore.get(id, goalId);
        if (!currentGoal) return c.json(GOAL_NOT_FOUND, 404);
        // A restart between persisting the done state and its history must not revive the approval.
        if (currentGoal.status === 'done') {
          const pending = deps.goalsStore.pendingCompletion(id, goalId);
          if (pending) deps.settleGoalCompletion?.(id, goalId, pending, 'dismissed', 'Already marked done');
        }
        const previouslyPausedIds = currentGoal.routineRefs
          .filter((ref) => ref.pausedWithGoal === true)
          .map((ref) => routineIdOf(ref));
        const resumedRoutineIds = resumeRoutines === true ? await resumeLinkedRoutines(manager, goalId) : [];
        const updated = deps.goalsStore.setLifecycle(id, goalId, 'active', iso(), {
          ...(resumeRoutines === true ? { clearPausedRoutineIds: new Set(previouslyPausedIds) } : {}),
        });
        if (!updated) return c.json(GOAL_NOT_FOUND, 404);
        const sources = await deps.projectSources(manager);
        const remainingPaused = updated.routineRefs
          .filter((ref) => ref.pausedWithGoal === true)
          .map((ref) => routineIdOf(ref));
        const body: GoalLifecycleResponse = {
          goal: summarize(manager, updated, sources),
          pausedRoutineIds: remainingPaused,
          resumedRoutineIds,
        };
        return c.json(body);
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/tasks',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(linkGoalTaskInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const input = c.req.valid('json');
        const sources = await deps.projectSources(manager);
        if (!isProjectInScope(manager, input.projectId, sources)) {
          return c.json({ error: `this manager is not connected to project ${input.projectId}` }, 403);
        }
        // Quick tasks is made on first use (item-3ce5f2): a Move there must not 404 before it exists.
        if (goalId === QUICK_TASKS_GOAL.id) deps.goalsStore.ensureQuickTasks(id, iso());
        const updated = deps.goalsStore.linkTask(id, goalId, input, iso());
        if (!updated) return c.json(GOAL_NOT_FOUND, 404);
        if ('error' in updated) return c.json({ error: updated.error }, updated.status);
        const body: GoalResponse = {
          goal: summarize(manager, updated, sources),
        };
        return c.json(body);
      },
    )
    .delete(
      '/workspace/managers/:id/goals/:goalId/tasks/:projectId/:runId',
      paramZodValidator(goalTaskLinkParamSchema),
      async (c) => {
        const { id, goalId, projectId, runId } = c.req.valid('param');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const updated = deps.goalsStore.unlinkTask(id, goalId, projectId, runId, iso());
        if (!updated) return c.json(GOAL_NOT_FOUND, 404);
        const sources = await deps.projectSources(manager);
        const body: GoalResponse = {
          goal: summarize(manager, updated, sources),
        };
        return c.json(body);
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/items',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(addGoalChecklistItemInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const goal = deps.goalsStore.get(id, goalId);
        if (!goal) return c.json(GOAL_NOT_FOUND, 404);
        const input = c.req.valid('json');
        const sources = await deps.projectSources(manager);
        // The manager's turn can change while projects resolve.
        const currentRefusal = refuseGoalWrite(c, id);
        if (currentRefusal) return currentRefusal;
        const runs = runsMapOf(sources);
        if (input.task) {
          const target = runs.get(input.task.projectId)?.get(input.task.runId);
          if (!target) return c.json({ error: `no task ${input.task.runId} in a project this workspace sees (${input.task.projectId})` }, 400);
          if (!canFixChecklistItem(target)) return c.json({ error: CHECKLIST_FIXER_REQUIRED }, 409);
        }
        let fromMessageId: string | undefined;
        if (input.fromMessageId !== undefined) {
          const users = deps.goalsStore.allMessages(id, goalId).filter((message) => message.kind === 'user');
          const found = input.fromMessageId === 'last' ? users.at(-1) : users.find((message) => message.id === input.fromMessageId);
          if (!found) return c.json({ error: input.fromMessageId === 'last' ? 'this goal chat has no user message yet' : `no user message ${input.fromMessageId} in this goal's chat` }, 400);
          fromMessageId = found.id;
        }
        const titleNeedsPr = input.addedBy === 'manager' && (legacyGoalChecklistPrNumber(input.title) !== undefined || (input.task && !goalChecklistOutcome([input.title])));
        const placement = input.placement;
        let prContext: GoalPrContext | undefined;
        if (placement || titleNeedsPr) {
          const ownRefs = placement ? goalRunRefs(goal) : input.task ? [] : goal.taskRefs;
          prContext = await loadGoalPrContext(projectRootsOf(sources), runs, [...ownRefs, ...(input.task ? [input.task] : [])]);
          const latestRefusal = refuseGoalWrite(c, id);
          if (latestRefusal) return latestRefusal;
        }
        const title = input.addedBy === 'manager' ? automaticChecklistItemTitle(goal, input, runs, prContext) : input.title;
        const roleFromInput = goalChecklistFinalRole({ title: input.title });
        const preservedRole = roleFromInput && roleFromInput !== goalChecklistFinalRole({ title }) ? roleFromInput : undefined;
        const placementOptions = placement && {
          key: createHash('sha256').update(JSON.stringify([
            input.title, input.task?.projectId, input.task?.runId, fromMessageId, input.addedBy ?? 'user', placement,
          ])).digest('hex'),
          target: placement,
          openRows: (current: Goal) => reorderableGoalChecklistIds(current, runs, { prContext }),
        };
        const added = deps.goalsStore.addChecklistItem(id, goalId, { ...input, title, ...(fromMessageId ? { fromMessageId } : {}) }, iso(), {
          ...(preservedRole ? { finalRole: preservedRole } : {}),
          ...(placementOptions ? { placement: placementOptions } : {}),
        });
        if (!added) return c.json(GOAL_NOT_FOUND, 404);
        if ('error' in added) return c.json({ error: added.error }, added.status);
        const body: GoalChecklistItemResponse = { goal: summarize(manager, added.goal, sources, runs), item: added.item };
        return c.json(body, 201);
      },
    )
    .patch(
      '/workspace/managers/:id/goals/:goalId/checklist-order',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(reorderGoalChecklistInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const current = deps.goalsStore.get(id, goalId);
        if (!current) return c.json(GOAL_NOT_FOUND, 404);
        const routineReads = goalRoutineReads(manager, [current], deps.goalsStore, () => deps.managerStore.messages(id));
        const sources = await deps.projectSources(manager, new Set([...goalProjectIds([current]), ...routineReads.projectIds]));
        const runs = runsMapOf(sources);
        const match = routineReads.match(sources, runs).get(goalId);
        const prContext = await loadChecklistPrContext(current, match, projectRootsOf(sources), runs);
        const routine = match && projectRoutine(current, match, runs, prContext);
        const currentRefusal = refuseGoalWrite(c, id);
        if (currentRefusal) return currentRefusal;
        const input = c.req.valid('json');
        const openIds = (goal: Goal) => reorderableGoalChecklistIds(goal, runs, {
          prContext,
          ...(routine ? { routineItems: routine.items, tasks: resolveGoalTasks(goal, runs, prContext, routine.tasks) } : {}),
        });
        const at = iso();
        const updated = 'order' in input
          ? deps.goalsStore.reorderChecklist(id, goalId, input.order, openIds, at)
          : deps.goalsStore.moveChecklistItem(id, goalId, input.itemId, input.placement, openIds, at);
        if (!updated) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === 'done') return c.json({ error: 'a done goal has no open checklist to reorder' }, 409);
        if ('error' in updated) return c.json({ error: updated.error }, updated.status);
        const body: GoalResponse = { goal: summarizeGoal(manager, updated, deps.goalsStore, runs, prContext, routine,
          workspaceDecisions(id), skippedIn(id)) };
        return c.json(body);
      },
    )
    .patch(
      '/workspace/managers/:id/goals/:goalId/items/:itemId',
      paramZodValidator(goalChecklistItemParamSchema),
      jsonZodValidator(updateGoalChecklistItemInputSchema),
      async (c) => {
        const { id, goalId, itemId } = c.req.valid('param');
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const input = c.req.valid('json');
        const sources = await deps.projectSources(manager);
        const currentRefusal = refuseGoalWrite(c, id);
        if (currentRefusal) return currentRefusal;
        const runs = runsMapOf(sources);
        if (input.task) {
          const target = runs.get(input.task.projectId)?.get(input.task.runId);
          if (!target) return c.json({ error: `no task ${input.task.runId} in a project this workspace sees (${input.task.projectId})` }, 400);
          if (!canFixChecklistItem(target)) return c.json({ error: CHECKLIST_FIXER_REQUIRED }, 409);
        }
        const stored = deps.goalsStore.get(id, goalId);
        const readLanded = stored ? isAutomaticDoneBy(withLandedChecklist(stored, runs, cachedGoalPrContext(projectRootsOf(sources))).checklist?.mine?.find((item) => item.id === itemId)?.doneBy) : false;
        const updated = deps.goalsStore.updateChecklistItem(id, goalId, itemId, input, iso(), readLanded);
        if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === null) return c.json(ITEM_NOT_FOUND, 404);
        const goal = summarize(manager, updated.goal, sources, runs);
        const body: GoalChecklistItemResponse = { goal, item: goal.checklist?.mine?.find((item) => item.id === itemId) ?? updated.item };
        return c.json(body);
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/items/:itemId/removal',
      paramZodValidator(goalItemRemovalParamSchema),
      jsonZodValidator(goalItemRemovalRequestInputSchema),
      async (c) => {
        if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) {
          return c.json({ error: 'Only the user can request removal.' }, 403);
        }
        if (!deps.requestItemRemoval) return c.json({ error: 'The goal manager is unavailable.' }, 409);
        const { id, goalId, itemId } = c.req.valid('param');
        const result = await deps.requestItemRemoval(id, goalId, itemId, c.req.valid('json').retry);
        if ('error' in result) return c.json({ error: result.error }, result.status);
        const body: GoalItemRemovalRequestResponse = { request: result };
        return c.json(body, 200);
      },
    )
    // The user's Looks good / Not yet on a Try it row (item-a18b49): recorded, never a tick, and said in the goal's chat.
    .post(
      '/workspace/managers/:id/goals/:goalId/items/:itemId/try-verdict',
      paramZodValidator(goalChecklistItemParamSchema),
      jsonZodValidator(goalTryVerdictInputSchema),
      async (c) => {
        if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) {
          return c.json({ error: 'Only the user can answer Try it.' }, 403);
        }
        const { id, goalId, itemId } = c.req.valid('param');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const input = c.req.valid('json');
        const note = input.verdict === 'not-yet' ? input.note : undefined;
        const at = iso();
        const updated = deps.goalsStore.setTryVerdict(id, goalId, itemId, { verdict: input.verdict, ...(note ? { note } : {}) }, at);
        if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === null) return c.json(ITEM_NOT_FOUND, 404);
        if (updated === 'no-try') return c.json({ error: 'this checklist item is not ready to try' }, 409);
        const text = input.verdict === 'good' ? `Looks good: ${updated.item.title}` : `Not yet: ${updated.item.title}${note ? ` — ${note}` : ''}`;
        // Said as the user, so the manager reads it on its turn; a paused workspace holds it for Resume.
        const sent = await deps.sendGoalMessage?.(id, goalId, text, undefined, [], false, manager.inactive !== undefined);
        if (!sent || (!('kind' in sent) && 'error' in sent)) deps.goalsStore.appendUserMessage(id, goalId, text, at);
        const sources = await deps.projectSources(manager);
        const runs = runsMapOf(sources);
        const goal = summarize(manager, deps.goalsStore.get(id, goalId) ?? updated.goal, sources, runs);
        const body: GoalChecklistItemResponse = { goal, item: goal.checklist?.mine?.find((item) => item.id === itemId) ?? updated.item };
        return c.json(body);
      },
    )
    // A checklist row's Mark as done: the user's tick now, the manager told once the Undo window passed.
    .post(
      '/workspace/managers/:id/goals/:goalId/items/:itemId/mark-done',
      paramZodValidator(goalItemDoneParamSchema),
      jsonZodValidator(goalItemDoneInputSchema),
      async (c) => {
        if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) {
          return c.json({ error: 'Only the user can mark a checklist item done.' }, 403);
        }
        const { id, goalId, itemId } = c.req.valid('param');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const { title } = c.req.valid('json');
        const updated = tickGoalItem(deps.goalsStore, id, goalId, itemId, true, iso());
        if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === null) return c.json(ITEM_NOT_FOUND, 404);
        if (updated === 'too-long') return c.json({ error: 'this checklist row cannot be ticked' }, 400);
        // Already done (a repeated click): the manager was or will be told once.
        if (updated.changed) {
          doneNotices.schedule(id, goalId, itemId, async () => {
            const current = deps.managerStore.get(id);
            if (current && isGoalItemTicked(deps.goalsStore, id, goalId, itemId)) {
              await sayAboutItem(current, goalId, markedDoneNotice(title), { id: itemId, title });
            }
          });
        }
        const sources = await deps.projectSources(manager);
        const body: GoalResponse = { goal: summarize(manager, deps.goalsStore.get(id, goalId) ?? updated.goal, sources) };
        return c.json(body);
      },
    )
    // Undo and Done's Reopen: a notice still waiting is cancelled; one already sent is followed by a reopen.
    .post(
      '/workspace/managers/:id/goals/:goalId/items/:itemId/reopen',
      paramZodValidator(goalItemDoneParamSchema),
      jsonZodValidator(goalItemDoneInputSchema),
      async (c) => {
        if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) {
          return c.json({ error: 'Only the user can reopen a checklist item.' }, 403);
        }
        const { id, goalId, itemId } = c.req.valid('param');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const { title } = c.req.valid('json');
        const updated = tickGoalItem(deps.goalsStore, id, goalId, itemId, false, iso());
        if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === null) return c.json(ITEM_NOT_FOUND, 404);
        if (updated === 'too-long') return c.json({ error: 'this checklist row cannot be ticked' }, 400);
        const undone = doneNotices.cancel(id, goalId, itemId);
        // Already open (a double-clicked Undo, a second Reopen): nothing new to tell.
        if (updated.changed && !undone) await sayAboutItem(manager, goalId, reopenedNotice(title), { id: itemId, title });
        const sources = await deps.projectSources(manager);
        const body: GoalItemReopenResponse = { goal: summarize(manager, deps.goalsStore.get(id, goalId) ?? updated.goal, sources), undone };
        return c.json(body);
      },
    )
    // `cez manager goal item done` on a derived row (routine, PR, task, gap): a manager turn's tick, no notice.
    .post(
      '/workspace/managers/:id/goals/:goalId/items/:itemId/tick',
      paramZodValidator(goalItemDoneParamSchema),
      async (c) => {
        if (c.req.header(MANAGER_TURN_TOKEN_HEADER) === undefined) {
          return c.json({ error: 'Only a manager turn ticks here; the user uses Mark as done.' }, 403);
        }
        const { id, goalId, itemId } = c.req.valid('param');
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const stored = deps.goalsStore.get(id, goalId);
        if (!stored) return c.json(GOAL_NOT_FOUND, 404);
        // Only a row the goal shows now (or one already ticked, which the list drops): never a stray `ticked` key.
        const routineReads = goalRoutineReads(manager, [stored], deps.goalsStore, () => deps.managerStore.messages(id));
        const sources = await deps.projectSources(manager, new Set([...goalProjectIds([stored]), ...routineReads.projectIds]));
        const runs = runsMapOf(sources);
        const match = routineReads.match(sources, runs).get(goalId);
        const prContext = await loadChecklistPrContext(stored, match, projectRootsOf(sources), runs);
        const routine = match && projectRoutine(stored, match, runs, prContext);
        const rows = goalChecklistPriorities(stored, runs, {
          prContext,
          ...(routine ? { routineItems: routine.items, tasks: resolveGoalTasks(stored, runs, prContext, routine.tasks) } : {}),
        });
        const known = stored.checklist?.ticked?.[itemId] === true || stored.checklist?.mine?.some((item) => item.id === itemId)
          || rows.some((row) => row.id === itemId);
        if (!known) return c.json(ITEM_NOT_FOUND, 404);
        const currentRefusal = refuseGoalWrite(c, id);
        if (currentRefusal) return currentRefusal;
        const updated = tickGoalItem(deps.goalsStore, id, goalId, itemId, true, iso(), 'manager');
        if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === null) return c.json(ITEM_NOT_FOUND, 404);
        if (updated === 'too-long') return c.json({ error: 'this checklist row cannot be ticked' }, 400);
        const body: GoalResponse = { goal: summarizeGoal(manager, deps.goalsStore.get(id, goalId) ?? updated.goal, deps.goalsStore, runs, prContext, routine,
          workspaceDecisions(id), skippedIn(id)) };
        return c.json(body);
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/complete-item-removal',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(goalItemRemovalCompleteInputSchema),
      async (c) => {
        if (!deps.completeItemRemoval) return c.json({ error: 'The goal manager is unavailable.' }, 409);
        const { id, goalId } = c.req.valid('param');
        const result = await deps.completeItemRemoval(id, goalId, c.req.valid('json').requestId, c.req.header(MANAGER_TURN_TOKEN_HEADER));
        if ('error' in result) return c.json({ error: result.error }, result.status);
        const body: GoalItemRemovalCompleteResponse = result;
        return c.json(body, 200);
      },
    )
    .delete(
      '/workspace/managers/:id/goals/:goalId/items/:itemId',
      paramZodValidator(goalChecklistItemParamSchema),
      async (c) => {
        const { id, goalId, itemId } = c.req.valid('param');
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const updated = deps.goalsStore.removeChecklistItem(id, goalId, itemId, iso());
        if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === null) return c.json(ITEM_NOT_FOUND, 404);
        const sources = await deps.projectSources(manager);
        const body: GoalResponse = { goal: summarize(manager, updated, sources) };
        return c.json(body);
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/routines',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(linkGoalRoutineInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const input = c.req.valid('json');
        const sources = await deps.projectSources(manager);
        if (input.kind === 'automation' && !isProjectInScope(manager, input.projectId, sources)) {
          return c.json({ error: `this manager is not connected to project ${input.projectId}` }, 403);
        }
        const updated = deps.goalsStore.linkRoutine(id, goalId, input, iso());
        if (!updated) return c.json(GOAL_NOT_FOUND, 404);
        if ('error' in updated) return c.json({ error: updated.error }, updated.status);
        if (input.kind === 'automation') await deps.routineLinked?.(id, input.projectId, input.automationId);
        const body: GoalResponse = {
          goal: summarize(manager, updated, sources),
        };
        return c.json(body);
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/routines/combine',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(combineGoalRoutinesInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        if (!deps.combineRoutines) return c.json({ error: 'Combining routines is unavailable.' }, 409);
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const result = await deps.combineRoutines(id, goalId, c.req.valid('json'));
        if ('error' in result) return c.json({ error: result.error }, result.status);
        const body: CombineGoalRoutinesResponse = result;
        return c.json(body, 200);
      },
    )
    .delete(
      '/workspace/managers/:id/goals/:goalId/routines/:routineId',
      paramZodValidator(goalRoutineLinkParamSchema),
      async (c) => {
        const { id, goalId, routineId } = c.req.valid('param');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const updated = deps.goalsStore.unlinkRoutine(id, goalId, routineId, iso());
        if (!updated) return c.json(GOAL_NOT_FOUND, 404);
        const sources = await deps.projectSources(manager);
        const body: GoalResponse = {
          goal: summarize(manager, updated, sources),
        };
        return c.json(body);
      },
    )
    .get('/workspace/managers/:id/goals/:goalId/memory', paramZodValidator(goalParamSchema), (c) => {
      const { id, goalId } = c.req.valid('param');
      if (!deps.managerStore.get(id)) return c.json(MANAGER_NOT_FOUND, 404);
      if (!deps.goalsStore.get(id, goalId)) return c.json(GOAL_NOT_FOUND, 404);
      return c.json(deps.goalsStore.memory(id, goalId));
    })
    .get('/workspace/managers/:id/goals/:goalId/memory/compact', paramZodValidator(goalParamSchema), async (c) => {
      const { id, goalId } = c.req.valid('param');
      const manager = deps.managerStore.get(id);
      if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
      const goal = deps.goalsStore.get(id, goalId);
      if (!goal) return c.json(GOAL_NOT_FOUND, 404);
      const sources = await deps.memoryInstructions?.(manager, goal);
      if (deps.goalsStore.get(id, goalId)?.createdAt !== goal.createdAt) return c.json(GOAL_NOT_FOUND, 404);
      return c.json(deps.goalsStore.compactMemory(id, goalId, sources));
    })
    .put(
      '/workspace/managers/:id/goals/:goalId/memory/:key',
      paramZodValidator(goalMemoryParamSchema),
      jsonZodValidator(putManagerMemoryInputSchema),
      async (c) => {
        const { id, goalId, key } = c.req.valid('param');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const goal = deps.goalsStore.get(id, goalId);
        if (!goal) return c.json(GOAL_NOT_FOUND, 404);
        const blocked = refuseGoalWrite(c, id);
        if (blocked) return blocked;
        const input = c.req.valid('json');
        const sources = input.source === 'manager' ? await deps.memoryInstructions?.(manager, goal) : undefined;
        if (deps.goalsStore.get(id, goalId)?.createdAt !== goal.createdAt) return c.json(GOAL_NOT_FOUND, 404);
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const result = deps.goalsStore.setMemory(id, goalId, key, input, iso(), sources);
        return 'error' in result ? c.json({ error: result.error }, result.status) : c.json(result);
      },
    )
    .delete('/workspace/managers/:id/goals/:goalId/memory/:key', paramZodValidator(goalMemoryParamSchema), (c) => {
      const { id, goalId, key } = c.req.valid('param');
      if (!deps.managerStore.get(id)) return c.json(MANAGER_NOT_FOUND, 404);
      if (!deps.goalsStore.get(id, goalId)) return c.json(GOAL_NOT_FOUND, 404);
      const refusal = refuseGoalWrite(c, id);
      if (refusal) return refusal;
      const result = deps.goalsStore.removeMemory(id, goalId, key);
      return 'error' in result ? c.json({ error: result.error }, result.status) : c.json(result);
    })
    .get(
      '/workspace/managers/:id/chat-messages/:messageId',
      paramZodValidator(managerReviewReceiptParamSchema),
      (c) => {
        const { id, messageId } = c.req.valid('param');
        if (!deps.managerStore.get(id)) return c.json(MANAGER_NOT_FOUND, 404);
        // A checklist item's fromMessageId is a user message. It may have moved to another goal
        // or the workspace chat, and the paged thread route cannot answer "this id" on its own.
        for (const goal of deps.goalsStore.list(id)) {
          const message = deps.goalsStore.message(id, goal.id, messageId);
          if (!message) continue;
          const body: ChatMessageLocation = { message, thread: { kind: 'goal', goalId: goal.id } };
          return c.json(body);
        }
        const workspace = deps.managerStore.message(id, messageId);
        if (!workspace) return c.json({ error: 'message not found' }, 404);
        const body: ChatMessageLocation = { message: workspace, thread: { kind: 'workspace' } };
        return c.json(body);
      },
    )
    .get(
      '/workspace/managers/:id/goals/:goalId/messages',
      paramZodValidator(goalParamSchema),
      queryZodValidator(managerMessagesQuerySchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        if (!deps.managerStore.get(id)) return c.json(MANAGER_NOT_FOUND, 404);
        if (!deps.goalsStore.get(id, goalId)) return c.json(GOAL_NOT_FOUND, 404);
        const query = c.req.valid('query');
        const reviewed = sweepReviews(id, goalId);
        const page = deps.goalsStore.messages(id, goalId, query);
        const read = new Map(overlayPrEnded(withStackedAsksAll(deps.goalsStore.allMessages(id, goalId)), reviewed)
          .map((message) => [message.id, message]));
        // Keep the actionable card in the live thread even after its original row ages out of the page.
        const pending = query.before === undefined ? [...read.values()].filter((message) =>
          message.kind === 'action' && message.action.type === 'complete-goal' && message.status === 'pending').at(-1) : undefined;
        if (pending && !page.messages.some((message) => message.id === pending.id)) page.messages.unshift(pending);
        const messages = await Promise.all(page.messages.map(async (row) => {
          const message = read.get(row.id) ?? row;
          if (message.kind !== 'assistant' || !message.reviewPublishReceipt || !deps.reviewReceipts) return message;
          const refreshed = await deps.reviewReceipts.refresh({ managerId: id, goalId, messageId: message.id });
          return 'message' in refreshed ? refreshed.message : message.reviewPublishReceipt.workspace ? undefined : message;
        }));
        const visible = messages.filter((message) => message !== undefined);
        return c.json({ ...page, messages: await deps.withStoredDrafts?.(id, visible) ?? visible });
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/review-receipts/:messageId',
      paramZodValidator(goalReviewReceiptParamSchema),
      jsonZodValidator(goalReviewReceiptInputSchema),
      async (c) => {
        const { id, goalId, messageId } = c.req.valid('param');
        const input = c.req.valid('json');
        // A hosted check reads the card's own stored PR, never a URL from the request body.
        const stored = () => {
          const message = deps.goalsStore.message(id, goalId, messageId);
          return message?.kind === 'assistant' ? message : undefined;
        };
        const authorize = await deps.reviewApproval?.authority(c, reviewActionTarget(input, {
          receiptPrUrl: () => stored()?.reviewPublishReceipt?.prUrl,
          cardPrUrl: async () => {
            const message = stored();
            if (!message) return undefined;
            const [card] = await deps.withStoredDrafts?.(id, [message]) ?? [message];
            return card?.kind === 'assistant' ? card.ask?.preview?.prUrl : undefined;
          },
        }));
        if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c) || !authorize) {
          return c.json({ error: REVIEW_COCKPIT_ERROR }, 403);
        }
        if (!deps.managerStore.get(id)) return c.json(MANAGER_NOT_FOUND, 404);
        if (!deps.goalsStore.get(id, goalId)) return c.json(GOAL_NOT_FOUND, 404);
        if (!deps.reviewReceipts) return c.json({ error: 'Review publishing is unavailable.' }, 409);
        const refusal = reviewApprovalError(authorize, input);
        if (refusal) return c.json({ error: refusal }, 403);
        const result = await deps.reviewReceipts.mutate({ managerId: id, goalId, messageId }, input, authorize);
        if ('error' in result) return c.json({ error: result.error }, result.status);
        const body: GoalReviewReceiptResponse = result;
        return c.json(body, 200);
      },
    )
    .post(
      '/workspace/managers/:id/goals/:goalId/messages',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(sendGoalMessageInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const { text, images, askId, idempotencyKey, hold, taskDefaults, aboutItem } = c.req.valid('json');
        if (!deps.managerStore.get(id)) return c.json(MANAGER_NOT_FOUND, 404);
        if (!deps.goalsStore.get(id, goalId)) return c.json(GOAL_NOT_FOUND, 404);
        const receipt = idempotencyKey ? await sendReceipts.claim(`${id}:${goalId}:${idempotencyKey}`) : undefined;
        if (receipt && 'prior' in receipt) return c.json(receipt.prior, 201);
        let landed: GoalMessageResponse | undefined;
        try {
          // A card answered elsewhere takes no second answer (#2179).
          const card = askId === undefined ? undefined : deps.goalsStore.message(id, goalId, askId);
          if (card?.kind === 'assistant' && card.ask && !openAsk(card)) return c.json({ error: 'question already closed' }, 409);
          if (card?.kind === 'assistant' && card.ask && reviewPublishChoice(text)) {
            const [decorated] = await deps.withStoredDrafts?.(id, [card]) ?? [card];
            if (reviewChoiceNeedsChat(text, decorated?.kind === 'assistant' ? decorated.ask?.preview : undefined)) {
              return c.json({ error: REVIEW_CHAT_REQUIRED }, 409);
            }
          }
          const attachments = images?.length ? deps.readAttachments?.(images) ?? 'this cezar cannot take attachments in a goal chat' : [];
          if (typeof attachments === 'string') return c.json({ error: attachments }, 400);
          if (deps.sendGoalMessage) {
            const fromAgent = c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined;
            const sent = await deps.sendGoalMessage(id, goalId, text, askId, attachments, fromAgent, hold === true && !fromAgent, fromAgent ? undefined : taskDefaults, fromAgent ? undefined : aboutItem);
            if ('kind' in sent) return c.json((landed = { message: sent }), 201);
            if ('error' in sent) return c.json({ error: sent.error }, sent.status);
            return c.json((landed = sent), 201);
          }
          if (card && openAsk(card)) deps.goalsStore.persistMessage(id, goalId, { ...card, askAnswer: text });
          return c.json((landed = { message: deps.goalsStore.appendUserMessage(id, goalId, text, iso()) }), 201);
        } finally {
          if (receipt) receipt.settle(landed);
        }
      },
    )
    .get(
      '/workspace/managers/:id/routines',
      paramZodValidator(managerIdParamSchema),
      queryZodValidator(routinesQuerySchema),
      async (c) => {
        const { id } = c.req.valid('param');
        const { goalId } = c.req.valid('query');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const sources = await deps.projectSources(manager);
        const routines = buildWorkspaceRoutines({
          manager,
          goals: deps.goalsStore.list(id),
          messages: routineMessages(id),
          cardMessages: cardMessages(id),
          projects: sources,
          now: deps.now ? deps.now() : new Date(),
          ...(goalId !== undefined ? { filterGoalId: goalId } : {}),
        });
        const body: RoutinesResponse = { routines };
        return c.json(body);
      },
    );
}
