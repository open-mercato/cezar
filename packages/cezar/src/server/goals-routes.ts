import { join } from 'node:path';
import { Hono, type Context, type Next } from 'hono';
import { withStackedAsksAll } from '../managers/stacked-asks.ts';
import { buildGoalBranchSessions } from '../managers/goal-branch-sessions.ts';
import { overlayPrEnded } from './review-question-lifecycle.ts';
import {
  GOAL_CHECKLIST_REMOVED,
  type AttachmentEntry,
  type AttachmentInput,
  completeGoalInputSchema,
  createGoalInputSchema,
  decideGoalCompletionInputSchema,
  goalTryVerdictInputSchema,
  setGoalTaskTryInputSchema,
  goalMemoryParamSchema,
  goalBranchSessionsQuerySchema,
  type GoalBranchSessionsResponse,
  goalCompletionDecisionParamSchema,
  goalParamSchema,
  goalReviewReceiptParamSchema,
  goalReviewReceiptInputSchema,
  REVIEW_CHAT_REQUIRED,
  reviewChoiceNeedsChat,
  reviewPublishChoice,
  goalRoutineLinkParamSchema,
  goalTaskLinkParamSchema,
  MANAGER_TURN_TOKEN_HEADER,
  linkGoalRoutineInputSchema,
  combineGoalRoutinesInputSchema,
  type CombineGoalRoutinesInput,
  type CombineGoalRoutinesResponse,
  routineReposInputSchema,
  type RoutineReposInput,
  type RoutineReposResponse,
  linkGoalTaskInputSchema,
  managerIdParamSchema,
  managerMessagesQuerySchema,
  managerReviewReceiptParamSchema,
  mergeGoalInputSchema,
  moveGoalInputSchema,
  proposeGoalCompletionInputSchema,
  type ProposeGoalCompletionResponse,
  putManagerMemoryInputSchema,
  resumeGoalInputSchema,
  routineIdOf,
  routinesQuerySchema,
  sendGoalMessageInputSchema,
  undoMoveGoalInputSchema,
  updateGoalInputSchema,
  type Goal,
  type GoalDetailResponse,
  type GoalLifecycleResponse,
  type GoalListResponse,
  forYouActionParamSchema,
  forYouChangeAnswerInputSchema,
  forYouHandBackInputSchema,
  forYouHistoryQuerySchema,
  goalPreviewRestartInputSchema,
  forYouQuerySchema,
  setGoalTaskPreviewReadyInputSchema,
  type AttentionResponse,
  type ForYouActionRecord,
  type ForYouHandBackResponse,
  type ForYouHistoryActionResponse,
  type ForYouHistoryEntry,
  type ForYouHistoryResponse,
  type GoalTryVerdictResponse,
  type ForYouResponse,
  type GoalPreviewRestartResponse,
  type ChatMessageLocation,
  type GoalMessageResponse,
  type GoalResponse,
  type GoalReviewReceiptResponse,
  type Manager,
  type ManagerMessage,
  type SayTaskDefaults,
  type MergeGoalResponse,
  type MoveGoalResponse,
  type PastRoutine,
  type RoutinesResponse,
  type UndoMoveGoalResponse,
} from '@open-mercato/cezar-contract';
import type { ManagerEngine, ManagerRefusal } from '../managers/engine.ts';
import { openGoalDecisions } from '../managers/goal-attention.ts';
import { skippedCard, type AttentionSkipStore } from '../attention/skips.ts';
import { goalRoutineReads, type GoalRoutineMatch } from '../managers/goal-routine-reads.ts';
import { hasExactRoutinePr, projectGoalRoutineWork } from '../managers/goal-routine-checklist.ts';
import type { GoalRoutineReconciler } from '../managers/goal-routine-reconcile.ts';
import { cachedGoalPrContext, loadGoalPrContext, type GoalPrContext, type GoalRunsByProject } from '../managers/goal-prs.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import { buildForYou, type ForYouGoal } from '../managers/for-you.ts';
import { compareForYouHistory, foldForYouHistory, forYouActionLine, pageForYouHistory, type ForYouActionLog, type ForYouHistoryContext } from '../managers/for-you-history.ts';
import { WorkspaceReorg } from '../managers/reorg.ts';
import {
  buildWorkspaceRoutines,
  readProjectAutomationsFromDisk,
  goalRunRefs,
  resolveGoalTasks,
  summarizeGoal,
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
  /** The attention list (For you's cards); without it For you lists only the goals' branches. */
  readAttention?: () => Promise<Pick<AttentionResponse, 'items'>>;
  /** For you history's log (spec 2026-12-18-for-you-history); without it nothing is recorded. */
  forYouLog?: ForYouActionLog;
  /** A Reopen, Keep or changed answer moved For you: refresh it on every device. */
  onForYouChanged?: (workspaceId: string | undefined) => void;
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
  /** Add or remove one repo on a routine's list (one script checks every repo on it). */
  changeRoutineRepos?: (managerId: string, input: RoutineReposInput) => Promise<RoutineReposResponse | { error: string; status: 400 | 403 | 404 | 409 }>;
  goalWriteRefusal: ManagerEngine['goalWriteRefusal'];
  /** A manager turn created a goal (`cez-manager goal create`): the engine files the user's message under it. */
  goalCreatedByTurn?: ManagerEngine['goalCreatedByTurn'];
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
    clientId?: string,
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
const TASK_NOT_LINKED = { error: 'this goal does not link that task' } as const;
// Spec 2026-12-17-goal-checklist-removal: every old item route answers 410 for one release.
const CHECKLIST_GONE = { error: GOAL_CHECKLIST_REMOVED } as const;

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

/** Task keys (`projectId/runId`) filed under any other goal in the workspace. */
function otherGoalTaskKeys(goals: readonly Goal[], goalId: string): ReadonlySet<string> {
  return new Set(
    goals.filter((other) => other.id !== goalId)
      .flatMap((other) => other.taskRefs.map((ref) => `${ref.projectId}/${ref.runId}`)),
  );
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

function loadGoalTasksPrContext(goal: Goal, match: GoalRoutineMatch | undefined, roots: ReturnType<typeof projectRootsOf>, runs: GoalRunsByProject) {
  const key = ({ projectId, runId }: { projectId: string; runId: string }) => `${projectId}/${runId}`;
  const routine = new Set(match?.matches.filter(hasExactRoutinePr).map(({ ref }) => key(ref)));
  return loadGoalPrContext(roots, runs, goalRunRefs(goal).filter((ref) => !routine.has(key(ref))));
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
const FOR_YOU_HISTORY_PAGE = 50;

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
      .filter((goal) => goal.routineRefs.length > 0 || (goal.pastRoutineRefs?.length ?? 0) > 0)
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

  async function completeGoal(manager: Manager, goal: Goal, openBranches?: string[], actionId?: string): Promise<{ goal: Goal; pausedRoutineIds: string[] } | ManagerRefusal> {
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
      if (openBranches?.length) {
        deps.goalsStore.appendQuietNote(
          manager.id,
          goal.id,
          `Marked done with ${openBranches.length} ${openBranches.length === 1 ? 'branch' : 'branches'} still open: ${openBranches.join('; ')}.`,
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

  /** One workspace's goal list with each open goal's branch tasks (the list route and For you). */
  const goalList = async (manager: Manager): Promise<GoalListResponse> => {
    const goalsToSummarize = deps.goalsStore.list(manager.id);
    const routineReads = goalRoutineReads(manager, goalsToSummarize, deps.goalsStore, () => deps.managerStore.messages(manager.id));
    const sources = await deps.projectSources(manager, new Set([...goalProjectIds(goalsToSummarize), ...routineReads.projectIds]));
    const runsByProject = runsMapOf(sources);
    const roots = projectRootsOf(sources);
    const prContext = cachedGoalPrContext(roots);
    const stored = goalsToSummarize;
    const routineMatches = routineReads.match(sources, runsByProject);
    const decisions = workspaceDecisions(manager.id);
    const checklistTasks: NonNullable<GoalListResponse['checklistTasks']> = {};
    const goals = stored.map((goal) => {
      const match = routineMatches.get(goal.id);
      const routine = match && projectRoutine(goal, match, runsByProject, prContext);
      const summary = summarizeGoal(manager, goal, deps.goalsStore, runsByProject, prContext, routine, decisions, skippedIn(manager.id));
      const otherGoalTasks = otherGoalTaskKeys(stored, summary.id);
      // A goal's branch tasks, so phone lists need no detail read per goal.
      const rowTasks = summary.status === 'done' ? [] : resolveGoalTasks(goal, runsByProject, prContext, routine?.tasks, otherGoalTasks,
        deps.goalsStore.allMessages(manager.id, goal.id)).filter((task) => !task.viaRoutine && !task.archived);
      if (rowTasks.length) checklistTasks[summary.id] = rowTasks;
      return summary;
    });
    const body: GoalListResponse = { goals, ...(Object.keys(checklistTasks).length ? { checklistTasks } : {}) };
    return body;
  };
  // ---- For you history (spec 2026-12-18-for-you-history) ----
  const logWorkspace = (id: string | undefined) => (id && deps.managerStore.get(id) ? id : undefined);
  const recordForYou = (line: ForYouActionRecord): string => {
    deps.forYouLog?.append(logWorkspace(line.workspace?.id), [line]);
    return line.id;
  };
  const sentId = (sent: unknown) => (sent && typeof sent === 'object' && 'id' in sent && typeof sent.id === 'string' ? sent.id : undefined);
  const forYouGoals = async () => {
    const managers = deps.managerStore.list();
    const goals: ForYouGoal[] = [];
    for (const manager of managers) {
      const list = await goalList(manager);
      for (const goal of list.goals) {
        goals.push({ workspace: { id: manager.id, name: manager.name }, goal, tasks: list.checklistTasks?.[goal.id] ?? [] });
      }
    }
    return { managers, goals };
  };
  const historyContext = (goals: readonly ForYouGoal[]): ForYouHistoryContext => {
    const replies = new Map<string, Array<{ id: string; at: string; text: string }>>();
    return {
      tasks: (workspaceId, goalId) => goals.find((entry) => entry.workspace.id === workspaceId && entry.goal.id === goalId)?.tasks,
      replyAfter: (workspaceId, goalId, at) => {
        const key = `${workspaceId}\u0000${goalId}`;
        let list = replies.get(key);
        if (!list) {
          list = deps.managerStore.get(workspaceId)
            ? deps.goalsStore.allMessages(workspaceId, goalId).flatMap((message) => message.kind === 'assistant' && message.turn !== 'job' && message.text.trim()
              ? [{ id: message.id, at: message.at, text: message.text }] : [])
            : [];
          replies.set(key, list);
        }
        return list.find((message) => message.at > at);
      },
      managerName: (workspaceId) => deps.managerStore.get(workspaceId)?.name,
    };
  };
  /** Every workspace's history, newest first; outcomes seen for the first time are appended. */
  const readHistory = (goals: readonly ForYouGoal[]): ForYouHistoryEntry[] => {
    if (!deps.forYouLog) return [];
    const now = deps.now ? deps.now() : new Date();
    const context = historyContext(goals);
    const entries: ForYouHistoryEntry[] = [];
    for (const { workspaceId, lines } of deps.forYouLog.readAll(now)) {
      const folded = foldForYouHistory(lines, context, now);
      if (folded.observed.length) deps.forYouLog.append(workspaceId, folded.observed, now);
      entries.push(...folded.entries);
    }
    return entries.sort(compareForYouHistory);
  };
  const historyEntry = async (actionId: string) => {
    const { goals } = await forYouGoals();
    return readHistory(goals).find((entry) => entry.id === actionId);
  };
  const appendFor = (entry: ForYouHistoryEntry, line: ForYouActionRecord | Extract<Parameters<ForYouActionLog['append']>[1][number], { type: 'closed' }>) => {
    deps.forYouLog?.append(logWorkspace(entry.workspace?.id), [line]);
  };
  const contextOf = (entry: ForYouHistoryEntry, device?: 'phone' | 'desktop') => ({
    itemKey: entry.itemKey,
    title: entry.title,
    ...(device ? { device } : entry.device ? { device: entry.device } : {}),
    ...(entry.workspace ? { workspace: entry.workspace } : {}),
    ...(entry.goal ? { goal: entry.goal } : {}),
    ...(entry.source ? { sourceMessageId: entry.source.messageId } : {}),
    ...(entry.task ? { task: entry.task } : {}),
  });

  const handBackText = (need: ForYouHandBackResponse['handedBack']['need'], task: string) => need === 'fix-checks' ? `Please get the checks on ${task} passing; I handed it to you from For you.`
    : need === 'resolve-conflicts' ? `Please resolve the merge conflicts on ${task}; I handed it to you from For you.`
    : need === 'create-pr' ? `Please open the pull request for ${task} when it is ready; I handed it to you from For you.`
    : need === 'failed' ? `Please handle the failure of ${task}; I handed it to you from For you.`
    : `Please take ${task} from here; I handed it to you from For you.`;

  return new Hono()
    .use('/workspace/managers/:id/goals', deps.requireManagers)
    .use('/workspace/for-you', deps.requireManagers)
    .use('/workspace/for-you/*', deps.requireManagers)
    .use('/workspace/managers/:id/goals/*', deps.requireManagers)
    .use('/workspace/managers/:id/routines', deps.requireManagers)
    .use('/workspace/managers/:id/routines/*', deps.requireManagers)
    .use('/workspace/goal-items', deps.requireManagers)
    .use('/workspace/goal-items/*', deps.requireManagers)
    // `cez task items` / `cez task item link` before the removal (spec 2026-12-17-goal-checklist-removal).
    .get('/workspace/goal-items', (c) => c.json(CHECKLIST_GONE, 410))
    .post('/workspace/goal-items/link', (c) => c.json(CHECKLIST_GONE, 410))
    .get('/workspace/managers/:id/goals', paramZodValidator(managerIdParamSchema), async (c) => {
      const manager = deps.managerStore.get(c.req.valid('param').id);
      if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
      return c.json(await goalList(manager));
    })
    // For you, Next up (spec 2026-12-18-for-you-next-up): one ranked list across every workspace.
    .get('/workspace/for-you', queryZodValidator(forYouQuerySchema), async (c) => {
      const { since: asked } = c.req.valid('query');
      const now = deps.now ? deps.now() : new Date();
      const since = asked && Number.isFinite(Date.parse(asked)) ? asked : new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
      const { managers, goals } = await forYouGoals();
      const attention = await deps.readAttention?.().catch(() => undefined) ?? { items: [] };
      const body: ForYouResponse = buildForYou({ attention, goals, managers, since, history: readHistory(goals), now });
      return c.json(body);
    })
    // The Timeline: what the user did in For you and what came of it, newest first.
    .get('/workspace/for-you/history', queryZodValidator(forYouHistoryQuerySchema), async (c) => {
      const query = c.req.valid('query');
      const { goals } = await forYouGoals();
      const all = readHistory(goals);
      const goalKey = (entry: ForYouHistoryEntry) => (entry.workspace && entry.goal ? `${entry.workspace.id}~${entry.goal.id}` : undefined);
      const listed = new Set(deps.managerStore.list().map((manager) => manager.id));
      const inWorkspace = (entry: ForYouHistoryEntry) => query.workspace === undefined
        || (query.workspace === '-' ? !entry.workspace || !listed.has(entry.workspace.id) : entry.workspace?.id === query.workspace);
      const scoped = all.filter((entry) => (!query.goal || goalKey(entry) === query.goal) && (!query.kind || entry.kind === query.kind) && inWorkspace(entry));
      const { page, nextCursor } = pageForYouHistory(scoped.filter((entry) => !query.changeable || entry.change.changeable), query.cursor, FOR_YOU_HISTORY_PAGE);
      const goalsSeen = new Map<string, ForYouHistoryResponse['goals'][number]>();
      for (const entry of all) {
        const key = goalKey(entry);
        if (key && !goalsSeen.has(key)) goalsSeen.set(key, { workspaceId: entry.workspace!.id, goalId: entry.goal!.id, title: entry.goal!.title });
      }
      const body: ForYouHistoryResponse = {
        entries: page,
        ...(nextCursor ? { nextCursor } : {}),
        changeableCount: scoped.filter((entry) => entry.change.changeable).length,
        goals: [...goalsSeen.values()],
      };
      return c.json(body);
    })
    // Reopen: a changeable decision goes back to For you (an answer as its own item; a verdict or a
    // hand-back is undone so its item asks again).
    .post('/workspace/for-you/history/:actionId/reopen', paramZodValidator(forYouActionParamSchema), async (c) => {
      if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) return c.json({ error: 'Only the user can reopen a decision.' }, 403);
      const entry = await historyEntry(c.req.valid('param').actionId);
      if (!entry) return c.json({ error: 'not in the history' }, 404);
      if (!entry.change.changeable || entry.change.next !== 'reopen') return c.json({ error: entry.change.why || 'this can no longer change' }, 409);
      const at = iso();
      if ((entry.kind === 'try' || entry.kind === 'handback') && entry.workspace && entry.goal && entry.task) {
        const cleared = deps.goalsStore.clearTaskDecision(entry.workspace.id, entry.goal.id, entry.task.projectId, entry.task.runId, entry.kind === 'try' ? 'tryVerdict' : 'handedBack', at);
        if (!cleared) return c.json({ error: 'the task left the goal' }, 409);
        if (entry.kind === 'handback') {
          const manager = deps.managerStore.get(entry.workspace.id);
          const text = `I am taking [[task:${entry.task.projectId}/${entry.task.runId}]] back; leave it to me for now.`;
          const sent = await deps.sendGoalMessage?.(entry.workspace.id, entry.goal.id, text, undefined, [], false, manager?.inactive !== undefined);
          if (!sent || (!('kind' in sent) && 'error' in sent)) deps.goalsStore.appendUserMessage(entry.workspace.id, entry.goal.id, text, at);
        }
      }
      const line = forYouActionLine(contextOf(entry), 'reopen', {}, at, { replaces: entry.id });
      appendFor(entry, line);
      deps.onForYouChanged?.(entry.workspace?.id);
      const body: ForYouHistoryActionResponse = { actionId: line.id, entry: (await historyEntry(entry.id)) ?? entry };
      return c.json(body);
    })
    // Keep: after a Reopen, the earlier decision stands again; otherwise it stops being changeable.
    .post('/workspace/for-you/history/:actionId/keep', paramZodValidator(forYouActionParamSchema), async (c) => {
      if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) return c.json({ error: 'Only the user can keep a decision.' }, 403);
      const entry = await historyEntry(c.req.valid('param').actionId);
      if (!entry) return c.json({ error: 'not in the history' }, 404);
      if (!entry.change.changeable) return c.json({ error: entry.change.why || 'this can no longer change' }, 409);
      const at = iso();
      if (entry.reopened && entry.workspace && entry.goal && entry.task) {
        const { workspace, goal, task } = entry;
        if (entry.kind === 'try' && entry.decision.verdict) {
          deps.goalsStore.restoreTaskDecision(workspace.id, goal.id, task.projectId, task.runId,
            { tryVerdict: { verdict: entry.decision.verdict, ...(entry.decision.note ? { note: entry.decision.note } : {}), at: entry.at } }, at);
        } else if (entry.kind === 'handback' && entry.decision.need) {
          deps.goalsStore.restoreTaskDecision(workspace.id, goal.id, task.projectId, task.runId, { handedBack: { need: entry.decision.need, at: entry.at } }, at);
          const manager = deps.managerStore.get(workspace.id);
          const text = `Please carry on with [[task:${task.projectId}/${task.runId}]] after all.`;
          const sent = await deps.sendGoalMessage?.(workspace.id, goal.id, text, undefined, [], false, manager?.inactive !== undefined);
          if (!sent || (!('kind' in sent) && 'error' in sent)) deps.goalsStore.appendUserMessage(workspace.id, goal.id, text, at);
        }
      }
      const line = forYouActionLine(contextOf(entry), 'keep', {}, at, { replaces: entry.id });
      appendFor(entry, line);
      if (!entry.reopened) appendFor(entry, { type: 'closed', actionId: entry.id, at, why: 'kept' });
      deps.onForYouChanged?.(entry.workspace?.id);
      const body: ForYouHistoryActionResponse = { actionId: line.id, entry: (await historyEntry(entry.id)) ?? entry };
      return c.json(body);
    })
    // A reopened answer, answered again: said in the goal's chat, logged as replacing the first.
    .post('/workspace/for-you/history/:actionId/change', paramZodValidator(forYouActionParamSchema), jsonZodValidator(forYouChangeAnswerInputSchema), async (c) => {
      if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) return c.json({ error: 'Only the user can change an answer.' }, 403);
      const input = c.req.valid('json');
      const entry = await historyEntry(c.req.valid('param').actionId);
      if (!entry) return c.json({ error: 'not in the history' }, 404);
      if (entry.kind !== 'ask' || !entry.reopened || !entry.workspace || !entry.goal) return c.json({ error: 'reopen this answer first' }, 409);
      const manager = deps.managerStore.get(entry.workspace.id);
      if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
      const at = iso();
      const question = entry.decision.question ?? entry.title;
      const text = `I am changing my answer to “${question}”: ${input.text}`;
      const sent = await deps.sendGoalMessage?.(manager.id, entry.goal.id, text, undefined, [], false, manager.inactive !== undefined);
      const messageId = sentId(sent);
      if (!sent || (!('kind' in sent) && 'error' in sent)) deps.goalsStore.appendUserMessage(manager.id, entry.goal.id, text, at);
      const line = forYouActionLine(contextOf(entry, input.device), 'ask', {
        question,
        ...(entry.decision.options ? { options: entry.decision.options } : {}),
        ...(input.chosen ? { chosen: input.chosen } : {}),
        text: input.text,
        ...(messageId ? { messageId } : {}),
      }, at, { replaces: entry.id });
      appendFor(entry, line);
      deps.onForYouChanged?.(entry.workspace.id);
      const body: ForYouHistoryActionResponse = { actionId: line.id, entry: (await historyEntry(line.id)) ?? entry };
      return c.json(body);
    })
    // The user hands a branch's need or a failure back to the goal's manager (For you).
    .post('/workspace/for-you/hand-back', jsonZodValidator(forYouHandBackInputSchema), async (c) => {
      if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) {
        return c.json({ error: 'Only the user can hand work back.' }, 403);
      }
      const input = c.req.valid('json');
      const manager = deps.managerStore.get(input.workspaceId);
      if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
      const at = iso();
      const updated = deps.goalsStore.setTaskHandedBack(manager.id, input.goalId, input.projectId, input.runId, input.need, at);
      if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
      if (updated === null) return c.json(TASK_NOT_LINKED, 404);
      const text = handBackText(input.need, `[[task:${input.projectId}/${input.runId}]]`);
      const sent = await deps.sendGoalMessage?.(manager.id, input.goalId, text, undefined, [], false, manager.inactive !== undefined);
      const messageId = sent && 'id' in sent && typeof sent.id === 'string' ? sent.id : undefined;
      if (!sent || (!('kind' in sent) && 'error' in sent)) deps.goalsStore.appendUserMessage(manager.id, input.goalId, text, at);
      const actionId = input.forYou
        ? recordForYou(forYouActionLine(input.forYou, 'handback', { need: input.need, ...(messageId ? { messageId } : {}) }, at,
          { workspace: { id: manager.id, name: manager.name } }))
        : undefined;
      const body: ForYouHandBackResponse = { handedBack: updated.ref.handedBack!, ...(messageId ? { messageId } : {}), ...(actionId ? { actionId } : {}) };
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
      const prContext = await loadGoalTasksPrContext(found, match, roots, runsByProject);
      const allGoals = deps.goalsStore.list(id);
      const routines = buildWorkspaceRoutines({
        manager,
        goals: allGoals,
        messages: routineMessages(id),
        cardMessages: cardMessages(id),
        projects: sources,
        now: deps.now ? deps.now() : new Date(),
        filterGoalId: goalId,
      });
      const routine = match && projectRoutine(found, match, runsByProject, prContext);
      const summary = summarizeGoal(manager, found, deps.goalsStore, runsByProject, prContext, routine,
        workspaceDecisions(id), skippedIn(id));
      const tasks = resolveGoalTasks(found, runsByProject, prContext, routine?.tasks, otherGoalTaskKeys(allGoals, goalId),
        deps.goalsStore.allMessages(id, goalId));
      const body: GoalDetailResponse = { goal: summary, tasks, routines };
      return c.json(body);
    })
    .get(
      '/workspace/managers/:id/goals/:goalId/branch-sessions',
      paramZodValidator(goalParamSchema),
      queryZodValidator(goalBranchSessionsQuerySchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const { projectId, runId } = c.req.valid('query');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const found = deps.goalsStore.get(id, goalId);
        if (!found) return c.json(GOAL_NOT_FOUND, 404);
        const routineReads = goalRoutineReads(manager, [found], deps.goalsStore, () => deps.managerStore.messages(id));
        const sources = await deps.projectSources(manager, new Set([...goalProjectIds([found], true), ...routineReads.projectIds, projectId]));
        const runsByProject = runsMapOf(sources);
        const match = routineReads.match(sources, runsByProject).get(goalId);
        const roots = projectRootsOf(sources);
        const prContext = await loadGoalTasksPrContext(found, match, roots, runsByProject);
        const allGoals = deps.goalsStore.list(id);
        const routine = match && projectRoutine(found, match, runsByProject, prContext);
        const otherGoalTasks = otherGoalTaskKeys(allGoals, goalId);
        const tasks = resolveGoalTasks(found, runsByProject, prContext, routine?.tasks, otherGoalTasks,
          deps.goalsStore.allMessages(id, goalId));
        const dataDirs = new Map(sources.map((source) => [source.projectId, source.dataDir]));
        const body: GoalBranchSessionsResponse = await buildGoalBranchSessions({
          tasks,
          projectId,
          runId,
          runsByProject,
          otherGoalTasks,
          activityDataDir: (pid) => dataDirs.get(pid),
        });
        return c.json(body);
      },
    )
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
        // A pre-removal client's `checklist` is not in the schema, so it is dropped here (spec 2026-12-17).
        const input = c.req.valid('json');
        const updated = deps.goalsStore.update(id, goalId, input, iso());
        if (!updated) return c.json(GOAL_NOT_FOUND, 404);
        if (input.settings?.mergeProposals !== undefined || input.settings?.mergeWaitForChecks !== undefined) deps.withdrawMergeProposals?.(id);
        const body: GoalResponse = {
        goal: summarize(manager, updated, await deps.projectSources(manager)),
        };
        return c.json(body);
      },
    )
    .delete('/workspace/managers/:id/goals/:goalId', paramZodValidator(goalParamSchema), (c) => {
      const { id, goalId } = c.req.valid('param');
      if (!deps.managerStore.get(id)) return c.json(MANAGER_NOT_FOUND, 404);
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
      const { openBranches } = c.req.valid('json');
      const result = await completeGoal(manager, goal, openBranches);
      if ('error' in result) return c.json({ error: result.error }, result.status);
      const body: GoalLifecycleResponse = { ...result, goal: summarize(manager, result.goal, await deps.projectSources(manager)) };
      return c.json(body);
    })
    .post(
      '/workspace/managers/:id/goals/:goalId/completion-proposals',
      paramZodValidator(goalParamSchema),
      jsonZodValidator(proposeGoalCompletionInputSchema),
      async (c) => {
        const { id, goalId } = c.req.valid('param');
        const result: ProposeGoalCompletionResponse | ManagerRefusal = await deps.proposeGoalCompletion?.(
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
          const result = await completeGoal(manager, goal, input.openBranches, actionId);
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
    // R3: a task's "ready to try" (`cez manager goal task try`), set by the manager's turn.
    .post(
      '/workspace/managers/:id/goals/:goalId/tasks/:projectId/:runId/try',
      paramZodValidator(goalTaskLinkParamSchema),
      jsonZodValidator(setGoalTaskTryInputSchema),
      async (c) => {
        const { id, goalId, projectId, runId } = c.req.valid('param');
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const updated = deps.goalsStore.setTaskTryIt(id, goalId, projectId, runId, c.req.valid('json').tryIt, iso());
        if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === null) return c.json(TASK_NOT_LINKED, 404);
        const body: GoalResponse = { goal: summarize(manager, updated.goal, await deps.projectSources(manager)) };
        return c.json(body);
      },
    )
    // "Preview ready" (`cez manager goal task preview-ready`): For you offers Restart preview.
    .post(
      '/workspace/managers/:id/goals/:goalId/tasks/:projectId/:runId/preview-ready',
      paramZodValidator(goalTaskLinkParamSchema),
      jsonZodValidator(setGoalTaskPreviewReadyInputSchema),
      async (c) => {
        const { id, goalId, projectId, runId } = c.req.valid('param');
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const updated = deps.goalsStore.setTaskPreviewReady(id, goalId, projectId, runId, c.req.valid('json').previewReady, iso());
        if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === null) return c.json(TASK_NOT_LINKED, 404);
        const body: GoalResponse = { goal: summarize(manager, updated.goal, await deps.projectSources(manager)) };
        return c.json(body);
      },
    )
    // The user's Restart preview: the manager restarts it, then marks it ready to try.
    .post(
      '/workspace/managers/:id/goals/:goalId/tasks/:projectId/:runId/preview-restart',
      paramZodValidator(goalTaskLinkParamSchema),
      jsonZodValidator(goalPreviewRestartInputSchema),
      async (c) => {
        if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) {
          return c.json({ error: 'Only the user can restart a preview from For you.' }, 403);
        }
        const { id, goalId, projectId, runId } = c.req.valid('param');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const at = iso();
        const updated = deps.goalsStore.requestPreviewRestart(id, goalId, projectId, runId, at);
        if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === null) return c.json(TASK_NOT_LINKED, 404);
        if (updated === 'no-preview') return c.json({ error: 'this task has no preview waiting for a restart' }, 409);
        const label = updated.ref.previewReady?.label;
        const text = `Restart the preview for [[task:${projectId}/${runId}]]${label ? ` (${label})` : ''}, then mark it ready to try.`;
        const sent = await deps.sendGoalMessage?.(id, goalId, text, undefined, [], false, manager.inactive !== undefined);
        const messageId = sent && 'id' in sent && typeof sent.id === 'string' ? sent.id : undefined;
        if (!sent || (!('kind' in sent) && 'error' in sent)) deps.goalsStore.appendUserMessage(id, goalId, text, at);
        const forYou = c.req.valid('json').forYou;
        const actionId = forYou
          ? recordForYou(forYouActionLine(forYou, 'restart', messageId ? { messageId } : {}, at, { workspace: { id: manager.id, name: manager.name } }))
          : undefined;
        const body: GoalPreviewRestartResponse = { previewReady: updated.ref.previewReady!, ...(messageId ? { messageId } : {}), ...(actionId ? { actionId } : {}) };
        return c.json(body);
      },
    )
    // The user's Looks good / Not yet on a task's Try it: recorded, and said in the goal's chat.
    .post(
      '/workspace/managers/:id/goals/:goalId/tasks/:projectId/:runId/try-verdict',
      paramZodValidator(goalTaskLinkParamSchema),
      jsonZodValidator(goalTryVerdictInputSchema),
      async (c) => {
        if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || deps.isManagerAgent?.(c)) {
          return c.json({ error: 'Only the user can answer Try it.' }, 403);
        }
        const { id, goalId, projectId, runId } = c.req.valid('param');
        const manager = deps.managerStore.get(id);
        if (!manager) return c.json(MANAGER_NOT_FOUND, 404);
        const input = c.req.valid('json');
        const note = input.verdict === 'not-yet' ? input.note : undefined;
        const at = iso();
        const updated = deps.goalsStore.setTaskTryVerdict(id, goalId, projectId, runId, { verdict: input.verdict, ...(note ? { note } : {}) }, at);
        if (updated === undefined) return c.json(GOAL_NOT_FOUND, 404);
        if (updated === null) return c.json(TASK_NOT_LINKED, 404);
        if (updated === 'no-try') return c.json({ error: 'this task is not ready to try' }, 409);
        const sources = await deps.projectSources(manager);
        const run = sources.find((source) => source.projectId === projectId)?.runs.find((candidate) => candidate.id === runId);
        const title = updated.ref.tryIt?.label ?? run?.titleSummary ?? run?.title ?? runId;
        const text = input.verdict === 'good' ? `Looks good: ${title}` : `Not yet: ${title}${note ? ` — ${note}` : ''}`;
        // Said as the user, so the manager reads it on its turn; a paused workspace holds it for Resume.
        const sent = await deps.sendGoalMessage?.(id, goalId, text, undefined, [], false, manager.inactive !== undefined);
        if (!sent || (!('kind' in sent) && 'error' in sent)) deps.goalsStore.appendUserMessage(id, goalId, text, at);
        const messageId = sentId(sent);
        const actionId = input.forYou
          ? recordForYou(forYouActionLine(input.forYou, 'try', { verdict: input.verdict, ...(note ? { note } : {}), ...(messageId ? { messageId } : {}) }, at,
            { workspace: { id: manager.id, name: manager.name } }))
          : undefined;
        const body: GoalTryVerdictResponse = { goal: summarize(manager, deps.goalsStore.get(id, goalId) ?? updated.goal, sources), ...(actionId ? { actionId } : {}) };
        return c.json(body);
      },
    )
    // The removed checklist's item routes, kept chained for one release so old clients get a clear 410.
    .post('/workspace/managers/:id/goals/:goalId/items', (c) => c.json(CHECKLIST_GONE, 410))
    .patch('/workspace/managers/:id/goals/:goalId/checklist-order', (c) => c.json(CHECKLIST_GONE, 410))
    .patch('/workspace/managers/:id/goals/:goalId/items/:itemId', (c) => c.json(CHECKLIST_GONE, 410))
    .post('/workspace/managers/:id/goals/:goalId/items/:itemId/removal', (c) => c.json(CHECKLIST_GONE, 410))
    .post('/workspace/managers/:id/goals/:goalId/items/:itemId/try-verdict', (c) => c.json(CHECKLIST_GONE, 410))
    .post('/workspace/managers/:id/goals/:goalId/items/:itemId/mark-done', (c) => c.json(CHECKLIST_GONE, 410))
    .post('/workspace/managers/:id/goals/:goalId/items/:itemId/reopen', (c) => c.json(CHECKLIST_GONE, 410))
    .post('/workspace/managers/:id/goals/:goalId/items/:itemId/tick', (c) => c.json(CHECKLIST_GONE, 410))
    .post('/workspace/managers/:id/goals/:goalId/complete-item-removal', (c) => c.json(CHECKLIST_GONE, 410))
    .delete('/workspace/managers/:id/goals/:goalId/items/:itemId', (c) => c.json(CHECKLIST_GONE, 410))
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
    .put(
      '/workspace/managers/:id/routines/repos',
      paramZodValidator(managerIdParamSchema),
      jsonZodValidator(routineReposInputSchema),
      async (c) => {
        const { id } = c.req.valid('param');
        if (!deps.changeRoutineRepos) return c.json({ error: 'Changing a routine\'s repos is unavailable.' }, 409);
        const refusal = refuseGoalWrite(c, id);
        if (refusal) return refusal;
        const result = await deps.changeRoutineRepos(id, c.req.valid('json'));
        if ('error' in result) return c.json({ error: result.error }, result.status);
        const body: RoutineReposResponse = result;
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
        const sources = await deps.projectSources(manager);
        // The name as it leaves: its past rows keep it once the automation is deleted.
        const ref = deps.goalsStore.get(id, goalId)?.routineRefs.find((candidate) => routineIdOf(candidate) === routineId);
        const source = ref?.kind === 'automation' ? sources.find((candidate) => candidate.projectId === ref.projectId) : undefined;
        const name = source && ref?.kind === 'automation'
          ? readProjectAutomationsFromDisk(source.dataDir).definitions.find((definition) => definition.id === ref.automationId)?.name
          : undefined;
        const updated = deps.goalsStore.unlinkRoutine(id, goalId, routineId, iso(), name);
        if (!updated) return c.json(GOAL_NOT_FOUND, 404);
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
        // A task's starting message is a user message. It may have moved to another goal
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
        const { text, images, askId, idempotencyKey, hold, taskDefaults } = c.req.valid('json');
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
            const sent = await deps.sendGoalMessage(id, goalId, text, askId, attachments, fromAgent, hold === true && !fromAgent, fromAgent ? undefined : taskDefaults, idempotencyKey);
            if ('kind' in sent) return c.json((landed = { message: sent }), 201);
            if ('error' in sent) return c.json({ error: sent.error }, sent.status);
            return c.json((landed = sent), 201);
          }
          if (card && openAsk(card)) deps.goalsStore.persistMessage(id, goalId, { ...card, askAnswer: text });
          return c.json((landed = { message: deps.goalsStore.appendUserMessage(id, goalId, text, iso(), idempotencyKey) }), 201);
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
        const pastRoutines: PastRoutine[] = [];
        const routines = buildWorkspaceRoutines({
          manager,
          goals: deps.goalsStore.list(id),
          messages: routineMessages(id),
          cardMessages: cardMessages(id),
          projects: sources,
          now: deps.now ? deps.now() : new Date(),
          ...(goalId !== undefined ? { filterGoalId: goalId } : {}),
          onPastRoutine: (past) => { pastRoutines.push(past); },
          goalMessages: (gid) => deps.goalsStore.allMessages(id, gid).filter((message) => message.kind === 'assistant' && message.automationReport),
        });
        const body: RoutinesResponse = { routines, ...(pastRoutines.length ? { pastRoutines } : {}) };
        return c.json(body);
      },
    );
}
