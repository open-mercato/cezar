import { z } from 'zod';
import { goalItemRemovalIdSchema, goalItemRemovalSchema } from './goal-item-removal.ts';
import {
  goalCompletionEvidenceSchema,
  goalMessageAboutItemSchema,
  managerMemoryKeySchema,
  managerMessageSchema,
  type ManagerMessage,
  mergeProposalsModeSchema,
  sayTaskDefaultsSchema,
  workspaceAutonomySchema,
  workspaceNotifyModeSchema,
} from './managers.ts';
import { githubReviewPrRef, referenceStatusSchema } from './github.ts';
import { goalAttentionSchema } from './goal-attention.ts';
import { questionPreviewSchema, taskReviewPublicationSchema } from './questions.ts';
import { attachmentListSchema, runStatusSchema } from './runs.ts';
import { taskStateSchema } from './task-state.ts';

/**
 * Goals per workspace (manager): persistent goals with their own chat, memory, settings, and
 * links to existing tasks and routines (manager jobs and project automations).
 */

export const goalIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const managerIdParam = z.string().regex(/^[a-z0-9-]{1,64}$/);
const boundedId = z.string().min(1).max(200);

export const goalKindSchema = z.enum(['once', 'ongoing']);
export type GoalKind = z.infer<typeof goalKindSchema>;

export const goalStatusSchema = z.enum(['active', 'paused', 'done']);
export type GoalStatus = z.infer<typeof goalStatusSchema>;

/** `inherit` (or omitted) follows the workspace's own setting. */
export const goalMergeProposalsSettingSchema = z.union([z.literal('inherit'), mergeProposalsModeSchema]);
export type GoalMergeProposalsSetting = z.infer<typeof goalMergeProposalsSettingSchema>;

export const goalAutonomySettingSchema = z.union([z.literal('inherit'), workspaceAutonomySchema]);
export type GoalAutonomySetting = z.infer<typeof goalAutonomySettingSchema>;

export const goalMergeWaitForChecksSettingSchema = z.enum(['inherit', 'on', 'off']);
export type GoalMergeWaitForChecksSetting = z.infer<typeof goalMergeWaitForChecksSettingSchema>;

export const goalNotifyModeSettingSchema = z.union([z.literal('inherit'), workspaceNotifyModeSchema]);
export type GoalNotifyModeSetting = z.infer<typeof goalNotifyModeSettingSchema>;

/** Preset tints for a goal's icon (closed set; the cockpit maps each to a light/dark token). Absent = default. */
export const GOAL_COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink'] as const;
export const goalColorSchema = z.enum(GOAL_COLORS);
export type GoalColor = z.infer<typeof goalColorSchema>;

export const goalSettingsSchema = z.object({
  mergeProposals: goalMergeProposalsSettingSchema.optional(),
  /** Overrides the workspace's `mergeWithoutReview` for this goal's merges. Absent = inherit. */
  mergeWithoutReview: z.boolean().optional(),
  /** Overrides the workspace's `mergeWaitForChecks` for this goal's merges. Absent = `inherit`. */
  mergeWaitForChecks: goalMergeWaitForChecksSettingSchema.optional(),
  autonomy: goalAutonomySettingSchema.optional(),
  notifyMode: goalNotifyModeSettingSchema.optional(),
});
export type GoalSettings = z.infer<typeof goalSettingsSchema>;

/** "Ready to try" (item-a18b49, spec 2026-12-10-for-you): a manager points the user at the exact place to check. */
export const goalTryItSchema = z.object({
  /** An in-app path (`/ws/…`, `/w/…`) or an http(s) URL: the one button opens it. */
  target: z.string().trim().min(1).max(500),
  /** The button's words, e.g. "Open the workspace home". */
  label: z.string().trim().min(1).max(80).optional(),
  /** One line on what to look at. */
  note: z.string().trim().min(1).max(300).optional(),
  at: z.string(),
});
export type GoalTryIt = z.infer<typeof goalTryItSchema>;

/** A Try it target: an in-app path (`/…`, never protocol-relative `//host`) or an http(s) URL. */
export function isGoalTryItTarget(target: string): boolean {
  // No `URL` here: the contract is lib-only, bundled into the browser and the service alike.
  if (/\s/.test(target)) return false;
  if (target.startsWith('/')) return !/^\/[/\\]/.test(target);
  return /^https?:\/\/[^/?#\\]+/i.test(target);
}

/** What the manager sends; the server stamps `at`. */
export const goalTryItInputSchema = goalTryItSchema.omit({ at: true }).refine(
  (input) => isGoalTryItTarget(input.target),
  { message: 'target must be an in-app path starting with / or an http(s) URL', path: ['target'] },
);
export type GoalTryItInput = z.infer<typeof goalTryItInputSchema>;

/** The user's answer to a Try it row. The manager reads it and confirms with the user. */
export const goalTryVerdictSchema = z.object({
  verdict: z.enum(['good', 'not-yet']),
  note: z.string().trim().min(1).max(1000).optional(),
  at: z.string(),
});
export type GoalTryVerdict = z.infer<typeof goalTryVerdictSchema>;

/** Pre-removal names, kept so old readers compile (spec 2026-12-17-goal-checklist-removal). */
export const goalChecklistTryItSchema = goalTryItSchema;
export type GoalChecklistTryIt = GoalTryIt;
export const goalChecklistTryItInputSchema = goalTryItInputSchema;
export type GoalChecklistTryItInput = GoalTryItInput;
export const goalChecklistTryVerdictSchema = goalTryVerdictSchema;
export type GoalChecklistTryVerdict = GoalTryVerdict;

/** Link from an existing task (`projectId`/`runId`) to a goal. */
export const goalTaskRefSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
  linkedAt: z.string(),
  /** Latest successful create or continuation from a manager job serving this goal. */
  job: z.object({ id: z.string().min(1).max(64), requestedAt: z.string() }).optional(),
  /** The goal-chat user messages whose turn started this task (spec 2026-12-17-goal-checklist-removal, R1). */
  fromMessageIds: z.array(z.string().min(1).max(200)).max(20).optional(),
  /** Set by the manager: ready for the user to check (For you › Try it, R3). */
  tryIt: goalTryItSchema.optional(),
  /** The user's Looks good / Not yet on the current `tryIt`; a newer `tryIt` asks again. */
  tryVerdict: goalTryVerdictSchema.optional(),
});
export type GoalTaskRef = z.infer<typeof goalTaskRefSchema>;

/** Link from an existing manager job or project automation to a goal. */
export const goalRoutineRefSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('manager-job'),
    jobId: z.string().min(1).max(64),
    /** True when the routine was enabled and got paused because its goal was paused or marked done. */
    pausedWithGoal: z.boolean().optional(),
    linkedAt: z.string(),
  }),
  z.object({
    kind: z.literal('automation'),
    projectId: boundedId,
    automationId: boundedId,
    /** A routine across projects: every project its tasks start in (spec 2026-12-16 § 2). */
    projectIds: z.array(boundedId).max(20).optional(),
    pausedWithGoal: z.boolean().optional(),
    linkedAt: z.string(),
  }),
]);
export type GoalRoutineRef = z.infer<typeof goalRoutineRefSchema>;

/** Stable composite routine id used across routine read model and unlink routes. */
export function routineIdOf(ref: { kind: 'manager-job'; jobId: string } | { kind: 'automation'; projectId: string; automationId: string }): string {
  return ref.kind === 'manager-job' ? `job:${ref.jobId}` : `automation:${ref.projectId}:${ref.automationId}`;
}

/** Every workspace's pinned catch-all for small one-off requests (item-3ce5f2). */
export const QUICK_TASKS_GOAL = { id: 'quick-tasks', title: 'Quick tasks', purpose: 'Small one-off tasks you asked for.' } as const;

/** The pinned id, or a goal titled `Quick tasks` from before the id was pinned. */
export function isQuickTasksGoal(goal: { id: string; title: string }): boolean {
  return goal.id === QUICK_TASKS_GOAL.id || goal.title.trim() === QUICK_TASKS_GOAL.title;
}

export const goalChecklistGapSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  taskRef: goalTaskRefSchema.optional(),
});
export type GoalChecklistGap = z.infer<typeof goalChecklistGapSchema>;

/** The task a checklist item waits on: any task of a connected project, a dispatched child included. */
export const goalChecklistItemTaskSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
});
export type GoalChecklistItemTask = z.infer<typeof goalChecklistItemTaskSchema>;

export const goalChecklistItemSourceSchema = z.enum(['user', 'manager']);
export const goalChecklistFinalRoleSchema = z.enum(['verify', 'review', 'merge']);
export type GoalChecklistFinalRole = z.infer<typeof goalChecklistFinalRoleSchema>;

/** Who ticked an item. `landed` and `goal-pr` are automatic: work landed, or work waits in the goal PR. */
export const goalChecklistDoneBySchema = z.enum(['user', 'manager', 'landed', 'goal-pr']);
export type GoalChecklistDoneBy = z.infer<typeof goalChecklistDoneBySchema>;
export function isAutomaticDoneBy(doneBy: GoalChecklistDoneBy | undefined): doneBy is 'landed' | 'goal-pr' {
  return doneBy === 'landed' || doneBy === 'goal-pr';
}

/**
 * An item the user or the manager added. `task` and `fromMessageId` link the work that fixes it
 * and the goal-chat message that raised it; `doneBy: 'landed'` is the tick its task's landed work
 * gave it, `doneBy: 'goal-pr'` the tick for work pushed into the goal's still-open PR, and
 * `reopened` keeps an automatically ticked item open once the user unticks it.
 */
export const goalChecklistUserItemSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  done: z.boolean(),
  task: goalChecklistItemTaskSchema.optional(),
  fromMessageId: z.string().min(1).max(200).optional(),
  addedBy: goalChecklistItemSourceSchema.optional(),
  addedAt: z.string().optional(),
  /** Retains the role when an automatic title is replaced by its outcome. */
  finalRole: goalChecklistFinalRoleSchema.optional(),
  /** An exact retry of a positioned add returns the item it already created. */
  placementKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  doneAt: z.string().optional(),
  doneBy: goalChecklistDoneBySchema.optional(),
  reopened: z.literal(true).optional(),
  /**
   * A dispatched child's work reached its parent's branch: the commit that brought it in, when known.
   * `goalPr` is set when that commit was pushed onto the goal PR's head; the PR's state decides the tick.
   */
  fixedIn: z.object({
    sha: z.string().regex(/^[0-9a-f]{7,64}$/).optional(),
    at: z.string(),
    goalPr: z.object({ projectId: boundedId, number: z.number().int().positive() }).optional(),
  }).optional(),
  /** Set by the manager: ready for the user to check (For you › Try it). */
  tryIt: goalChecklistTryItSchema.optional(),
  /** The user's Looks good / Not yet on the current `tryIt`; a newer `tryIt` asks again. */
  tryVerdict: goalChecklistTryVerdictSchema.optional(),
});
export type GoalChecklistUserItem = z.infer<typeof goalChecklistUserItemSchema>;

/** Per-goal What's left state (prototype #uc=left-prs/left-none/left-gap): uncovered gaps, user items, ticks and dismissals. */
export const goalChecklistSchema = z.object({
  gaps: z.array(goalChecklistGapSchema).max(50).optional(),
  /** Uncapped: a goal holds any number of items (cost is kept down at render time). */
  mine: z.array(goalChecklistUserItemSchema).optional(),
  ticked: z.record(z.string().max(120), z.boolean()).optional(),
  /** Server-stamped ticks on derived rows. Legacy ticks can lack dates. */
  tickedAt: z.record(z.string().max(120), z.string()).optional(),
  dismissed: z.record(goalItemRemovalIdSchema, z.boolean()).optional(),
});
export type GoalChecklist = z.infer<typeof goalChecklistSchema>;

// `task:` plus the two bounded project/run ids and their separator is the longest derived id.
const goalChecklistRowIdSchema = z.string().min(1).max(406);
export const GOAL_CHECKLIST_ORDER_MAX = 4096;
const goalChecklistOrderSchema = z.array(goalChecklistRowIdSchema).max(GOAL_CHECKLIST_ORDER_MAX);

const goalChecklistPlacementSchema = z.union([
  z.strictObject({ before: goalChecklistRowIdSchema }),
  z.strictObject({ after: goalChecklistRowIdSchema }),
  z.strictObject({ top: z.literal(true) }),
  z.strictObject({ position: z.number().int().min(1).max(GOAL_CHECKLIST_ORDER_MAX) }),
]);
export type GoalChecklistPlacement = z.infer<typeof goalChecklistPlacementSchema>;

const moveGoalChecklistPlacementSchema = z.union([goalChecklistPlacementSchema, z.strictObject({ bottom: z.literal(true) })]);
export type MoveGoalChecklistPlacement = z.infer<typeof moveGoalChecklistPlacementSchema>;

/** `PATCH …/goals/:goalId/checklist-order`: submit open ranks or move one open row. */
export const reorderGoalChecklistInputSchema = z.strictObject({
  order: goalChecklistOrderSchema.min(2).refine((ids) => new Set(ids).size === ids.length, 'Duplicate checklist row id'),
}).or(z.strictObject({
  itemId: goalChecklistRowIdSchema,
  placement: moveGoalChecklistPlacementSchema,
}));
export type ReorderGoalChecklistInput = z.infer<typeof reorderGoalChecklistInputSchema>;

/** The goal manager's read-only list uses the stored item shape and identifies derived rows. */
export const goalChecklistPriorityItemSchema = goalChecklistUserItemSchema.extend({
  id: goalChecklistRowIdSchema,
  title: z.string(),
  kind: z.enum(['pr', 'task', 'gap']).optional(),
});
export type GoalChecklistPriorityItem = z.infer<typeof goalChecklistPriorityItemSchema>;

/** An approved handoff (#uc=handoff): the goal and task it started in another workspace. */
export const goalHandoffSchema = z.object({
  workspaceId: managerIdParam,
  workspaceName: z.string().max(200),
  goalId: goalIdSchema,
  goalTitle: z.string().max(160),
  projectId: boundedId,
  runId: boundedId,
  at: z.string(),
});
export type GoalHandoff = z.infer<typeof goalHandoffSchema>;

/** Where a handed-over goal came from. */
export const goalHandedFromSchema = z.object({
  workspaceId: managerIdParam,
  workspaceName: z.string().max(200),
  goalId: goalIdSchema,
  goalTitle: z.string().max(160),
});
export type GoalHandedFrom = z.infer<typeof goalHandedFromSchema>;

export const goalRoutineItemSchema = z.object({
  id: goalChecklistRowIdSchema,
  title: z.string(),
  task: goalChecklistItemTaskSchema.optional(),
  routineId: z.string().optional(),
  /** Goal chat evidence for jobs that did their work without creating a task. */
  messageId: z.string().optional(),
  evidence: z.string().optional(),
  state: z.enum(['open', 'queued', 'working', 'awaiting-you', 'unconfirmed', 'done', 'failed']),
  subject: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('pr'), number: z.number().int().positive(), url: z.url({ protocol: /^https?$/ }).optional() }),
    z.object({ kind: z.literal('issue'), label: z.string(), url: z.url({ protocol: /^https?$/ }).optional() }),
  ]).optional(),
  prOutcome: z.enum(['merged', 'closed', 'folded', 'review-pending', 'changes-requested', 'approved', 'ci-failing', 'ci-pending', 'draft', 'open', 'checking']).optional(),
  supersededBy: z.object({ number: z.number().int().positive(), url: z.url({ protocol: /^https$/ }) }).optional(),
  decision: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('goal-message'), messageId: z.string() }),
    z.object({ kind: z.literal('task-question'), requestId: z.string() }),
    z.object({ kind: z.literal('task-reply') }),
  ]).optional(),
  resultUrl: z.url({ protocol: /^https?$/ }).optional(),
  doneAt: z.string().optional(),
  /** Its review card was settled without posting: an approve/no-changes verdict closes it, any other stays open. */
  reviewNotPosted: z.enum(['nothing-to-post', 'needs-decision']).optional(),
  /** A brief's action item (item-ebb93d): its calendar due date, owner and where it lives, e.g. a note path. */
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  owner: z.string().optional(),
  source: z.string().optional(),
  /** Waits on the user without a card, e.g. a review post that failed (item-e188be). */
  needsYou: z.boolean().optional(),
});
export type GoalRoutineItem = z.infer<typeof goalRoutineItemSchema>;

/**
 * The one rule for "this routine row waits on the user" (item-e188be): the goal header, For you, the
 * sidebar and the system notification all read it, so their counts agree.
 */
export function routineItemNeedsYou(item: Pick<GoalRoutineItem, 'state' | 'decision' | 'needsYou' | 'evidence' | 'task' | 'owner'>): boolean {
  if (item.state === 'done') return false;
  if (item.needsYou || item.state === 'awaiting-you' || item.decision) return true;
  // A routine's declared action with no one else named is the user's to do (item-226b11).
  return item.evidence !== undefined && item.state === 'open' && !item.task && !item.owner;
}

export type GoalChecklistDueState = 'overdue' | 'today' | 'upcoming';
/** `today` is the viewer's local `YYYY-MM-DD`, so a row turns overdue at their midnight, not the run's. */
export function goalChecklistDueState(due: string | undefined, today: string): GoalChecklistDueState | undefined {
  if (!due) return undefined;
  return due < today ? 'overdue' : due === today ? 'today' : 'upcoming';
}

export const goalSchema = z.object({
  id: goalIdSchema,
  managerId: managerIdParam,
  title: z.string().trim().min(1).max(160),
  purpose: z.string().trim().max(2000).optional(),
  kind: goalKindSchema,
  status: goalStatusSchema,
  /** An unknown preset (a newer cezar's) reads as the default rather than hiding the goal. */
  color: goalColorSchema.optional().catch(undefined),
  doneAt: z.string().optional(),
  pausedAt: z.string().optional(),
  /** Project ids this goal scopes to; empty/absent inherits all projects connected to the workspace. */
  projects: z.array(boundedId).max(200).optional(),
  settings: goalSettingsSchema.optional(),
  checklist: goalChecklistSchema.optional(),
  /** Ranks checklist row ids independently of the rows and their completion state. */
  checklistOrder: goalChecklistOrderSchema.optional().catch(undefined),
  /** One-time archive of generated checklist rows from before routine follow-up was explicit. */
  routineChecklistHistory: z.object({ version: z.literal(1), items: z.array(goalRoutineItemSchema) }).optional().catch(undefined),
  /** When the one-time checklist carry-over ran; `checklist` and friends are read-only after it. */
  checklistCarriedAt: z.string().optional(),
  taskRefs: z.array(goalTaskRefSchema).max(2000),
  routineRefs: z.array(goalRoutineRefSchema).max(500),
  /** Fixes this goal handed to another workspace; shown as handed off until their task finishes. */
  handoffs: z.array(goalHandoffSchema).max(50).optional(),
  handedFrom: goalHandedFromSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Goal =z.infer<typeof goalSchema>;

/** A task an item's linked task dispatched: enough to show and open it without the goal linking it. */
export const goalItemChildTaskSchema = z.object({
  projectId: z.string(),
  runId: z.string(),
  title: z.string(),
  status: runStatusSchema,
  taskState: taskStateSchema,
  workflow: z.string(),
  createdAt: z.string(),
  lastActivityAt: z.string(),
});
export type GoalItemChildTask = z.infer<typeof goalItemChildTaskSchema>;

/**
 * Where one checklist item's own work stands (derived, never stored): `worker` is the task doing it,
 * `prs` the pull requests it lands in, best first, known-closed ones left out, and `children` the
 * tasks `worker` dispatched (descendants, oldest first).
 */
export const goalItemWorkSchema = z.object({
  state: z.enum(['none', 'queued', 'working', 'waiting', 'failed', 'finished', 'fixed', 'done']),
  sha: z.string().optional(),
  worker: z
    .object({ projectId: z.string(), runId: z.string(), title: z.string(), taskState: taskStateSchema })
    .optional(),
  prs: z
    .array(z.object({ projectId: z.string(), number: z.number().int().positive(), url: z.string().optional() }))
    .max(8)
    .optional(),
  children: z.array(goalItemChildTaskSchema).max(20).optional(),
});
export type GoalItemWork = z.infer<typeof goalItemWorkSchema>;

/** A goal plus derived counts and effective settings for lists and headers. */
export const goalSummarySchema = goalSchema.omit({ routineChecklistHistory: true }).extend({
  checklistRemovals: z.array(goalItemRemovalSchema).optional(),
  taskCount: z.number().int().min(0),
  activeTaskCount: z.number().int().min(0),
  waitingTaskCount: z.number().int().min(0),
  attention: goalAttentionSchema.optional(),
  routineCount: z.number().int().min(0),
  memoryCount: z.number().int().min(0),
  effectiveMergeProposals: mergeProposalsModeSchema,
  /** Per checklist item (`checklist.mine`), keyed by item id. */
  itemWork: z.record(z.string(), goalItemWorkSchema).optional(),
  /** One checklist row per identified routine subject, backed by durable launch and result evidence. */
  routineItems: z.array(goalRoutineItemSchema).optional(),
  /** When the goal's next enabled routine run is due, for "All caught up · next run at …" (item-e188be). */
  nextRoutineRunAt: z.string().optional(),
});
export type GoalSummary = z.infer<typeof goalSummarySchema>;

/** A task linked to a goal, resolved with the shared 7-state `taskState`. */
export const goalTaskEntrySchema = z.object({
  projectId: z.string(),
  runId: z.string(),
  linkedAt: z.string(),
  title: z.string(),
  status: runStatusSchema,
  taskState: taskStateSchema,
  workflow: z.string(),
  /** The run is archived: the new view's branch list leaves it out (item-879fef). */
  archived: z.literal(true).optional(),
  viaRoutine: z.literal(true).optional(),
  landed: z.literal(true).optional(),
  landedAt: z.string().optional(),
  branch: z.string().optional(),
  /** Whether the run's recorded diffStat has changes on its branch (`false` when known empty or read-only). */
  hasBranchChanges: z.boolean().optional(),
  prNumber: z.number().int().positive().optional(),
  prUrl: z.string().optional(),
  prStatus: referenceStatusSchema.optional(),
  /** When the selected pull request merged or closed, when known. */
  prEndedAt: z.string().optional(),
  /** Title of the PR selected for this task, from the project's forge read. */
  prTitle: z.string().optional(),
  /** The unique open PR whose head is this PR's base ref, verified in the same repository. */
  prBase: z.object({ number: z.number().int().positive(), url: z.string().url() }).optional(),
  /** A short task objective for checklist rows when the PR title is unavailable. */
  taskOutcome: z.string().optional(),
  lastActivityAt: z.string(),
  createdAt: z.string(),
  finishedAt: z.string().optional(),
  idleClosedAt: z.string().optional(),
  awaitingAnswerSince: z.string().optional(),
  costUsd: z.number().optional(),
  /** The checklist items (`checklist.mine`) this task works on. */
  items: z.array(z.object({ id: z.string(), title: z.string() })).optional(),
  /** Reached the goal only through a checklist item, never linked itself. */
  viaItem: z.literal(true).optional(),
  /** The goal's own task (in `taskRefs`) that dispatched it, nearest first, for a `viaItem` task. */
  leadRunId: z.string().optional(),
  /** The goal-chat user messages whose turn started it: stored, or derived from old replies' `startedTasks`. */
  fromMessageIds: z.array(z.string()).optional(),
  tryIt: goalTryItSchema.optional(),
  tryVerdict: goalTryVerdictSchema.optional(),
});
export type GoalTaskEntry = z.infer<typeof goalTaskEntrySchema>;

/** Workspace review cards need a task or qualified PR in this goal before they can be projected. */
export function reviewCardMatchesGoal(
  message: Extract<ManagerMessage, { kind: 'assistant' }>,
  tasks: readonly Pick<GoalTaskEntry, 'projectId' | 'runId' | 'prNumber' | 'prUrl'>[],
): boolean {
  const { ask, reviewPublishReceipt: receipt } = message;
  const text = (ask?.questions ?? []).map(({ header, question }) => `${header} ${question}`).join('\n');
  const reports = new Set([
    ...(ask?.about ?? []).flatMap((ref) => 'task' in ref ? [ref.task] : []),
    ...[...text.matchAll(/\[\[task:([^/[\]\s]+\/[^/[\]\s]+)\]\]/g)].map((match) => match[1]!),
    ...[ask?.preview?.report, receipt?.report].filter((report): report is string => report !== undefined),
  ]);
  if (reports.size > 1) return false;
  const report = [...reports][0];
  const qualifiedPr = /\[\[pr:([^/[\]\s]+)\/(\d+)\]\]/g;
  const questionPrs = [...text.matchAll(qualifiedPr)];
  const qualified = questionPrs.length ? questionPrs : [...message.text.matchAll(qualifiedPr)];
  const projects = new Set(qualified.map((match) => match[1]!));
  if (report) projects.add(report.split('/')[0]!);
  if (projects.size > 1) return false;
  const project = [...projects][0];

  const urls = [ask?.preview?.prUrl, receipt?.prUrl].filter((url): url is string => url !== undefined);
  const target = githubReviewPrRef(urls[0]);
  if (urls.some((url) => githubReviewPrRef(url)?.url.toLowerCase() !== target?.url.toLowerCase()) || (urls.length && !target)) return false;
  const numbers = new Set([
    ...(ask?.about ?? []).flatMap((ref) => 'pr' in ref ? [ref.pr] : []),
    ...qualified.map((match) => Number(match[2])),
    ...[target?.number, receipt?.prNumber].filter((number): number is number => number !== undefined),
  ]);
  if (numbers.size > 1) return false;
  const number = [...numbers][0];

  return tasks.some((task) => {
    if (project && task.projectId !== project) return false;
    const goalPr = githubReviewPrRef(task.prUrl);
    const goalNumber = goalPr?.number ?? task.prNumber;
    if (report) {
      return report === `${task.projectId}/${task.runId}` && (!number || !goalNumber || number === goalNumber)
        && (!target || !goalPr || target.url.toLowerCase() === goalPr.url.toLowerCase());
    }
    if (target) return goalPr?.url.toLowerCase() === target.url.toLowerCase();
    return project !== undefined && number !== undefined && goalNumber === number;
  });
}

// ---- route params & inputs -----------------------------------------------------------------

export const goalParamSchema = z.object({
  id: managerIdParam,
  goalId: goalIdSchema,
});

export const managerReviewReceiptParamSchema = z.object({ id: managerIdParam, messageId: boundedId });
export const taskReviewReceiptParamSchema = z.object({ id: boundedId, requestId: boundedId });
export const goalReviewReceiptParamSchema = managerReviewReceiptParamSchema.extend({ goalId: goalIdSchema });
export const goalCompletionDecisionParamSchema = goalParamSchema.extend({ actionId: boundedId });
export const goalReviewReceiptInputSchema = z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('submit'),
    // Keep the entire approved answer, including its recovered ID mapping and any edit line.
    answer: z.string().min(1).max(100_000),
    taskQuestionKey: z.string().min(3).max(400).optional(),
    // An open workspace-manager card that supplied the displayed draft in a goal.
    draftMessageId: boundedId.optional(),
    replaceAttemptId: z.uuid().optional(),
    preview: questionPreviewSchema.optional(),
  }),
  z.strictObject({ operation: z.literal('retry'), attemptId: z.uuid() }),
  z.strictObject({ operation: z.literal('redo'), attemptId: z.uuid() }),
  z.strictObject({ operation: z.literal('post-comment'), attemptId: z.uuid() }),
  z.strictObject({ operation: z.literal('check'), attemptId: z.uuid() }),
  z.strictObject({ operation: z.literal('next') }),
]);
export type GoalReviewReceiptInput = z.infer<typeof goalReviewReceiptInputSchema>;
export const goalReviewReceiptResponseSchema = z.object({ message: managerMessageSchema });
export type GoalReviewReceiptResponse = z.infer<typeof goalReviewReceiptResponseSchema>;
export const taskReviewReceiptResponseSchema = z.object({ publication: taskReviewPublicationSchema });
export type TaskReviewReceiptResponse = z.infer<typeof taskReviewReceiptResponseSchema>;

export const goalMemoryParamSchema = z.object({
  id: managerIdParam,
  goalId: goalIdSchema,
  key: managerMemoryKeySchema,
});

export const goalTaskLinkParamSchema = z.object({
  id: managerIdParam,
  goalId: goalIdSchema,
  projectId: boundedId,
  runId: boundedId,
});

export const goalItemRemovalParamSchema = goalParamSchema.extend({ itemId: goalItemRemovalIdSchema });

export const goalChecklistItemParamSchema = z.object({
  id: managerIdParam,
  goalId: goalIdSchema,
  itemId: z.string().min(1).max(80),
});

/** `POST …/goals/:goalId/items/:itemId/try-verdict` (user only): answers `{ goal, item }` like the other item routes. */
export const goalTryVerdictInputSchema = z.object({
  verdict: z.enum(['good', 'not-yet']),
  note: z.string().trim().min(1).max(1000).optional(),
});
export type GoalTryVerdictInput = z.infer<typeof goalTryVerdictInputSchema>;

/** How long Mark as done's Undo is offered; the manager hears of the tick only after it (plus a grace). */
export const GOAL_ITEM_DONE_UNDO_MS = 5_000;

/**
 * `POST …/items/:itemId/mark-done` and `…/reopen` (user only): `title` is the row as the user saw it,
 * for the goal-chat notice. Mark as done ticks now and tells the manager after the Undo window;
 * reopen unticks, and cancels that notice when it has not gone out yet.
 */
export const goalItemDoneInputSchema = z.object({
  title: z.string().trim().min(1).max(500),
});
export type GoalItemDoneInput = z.infer<typeof goalItemDoneInputSchema>;


/** `POST …/goals/:goalId/items`: `fromMessageId` is a user message of this goal's chat, or `last`. */
export const addGoalChecklistItemInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  task: goalChecklistItemTaskSchema.optional(),
  fromMessageId: z.string().min(1).max(200).optional(),
  addedBy: goalChecklistItemSourceSchema.optional(),
  placement: goalChecklistPlacementSchema.optional(),
});
export type AddGoalChecklistItemInput = z.infer<typeof addGoalChecklistItemInputSchema>;

/** `PATCH …/goals/:goalId/items/:itemId`: tick or untick, rename, or (un)link its task. */
export const updateGoalChecklistItemInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  done: z.boolean().optional(),
  task: goalChecklistItemTaskSchema.nullable().optional(),
  by: goalChecklistItemSourceSchema.optional(),
  /** `cez manager goal item try`: sets "ready to try" (and drops an old verdict); `null` clears both. */
  tryIt: goalChecklistTryItInputSchema.nullable().optional(),
});
export type UpdateGoalChecklistItemInput = z.infer<typeof updateGoalChecklistItemInputSchema>;

export const goalRoutineLinkParamSchema = z.object({
  id: managerIdParam,
  goalId: goalIdSchema,
  routineId: z.string().min(1).max(500),
});

const openingLines = z.array(z.string().trim().min(1).max(300)).max(10).optional();
/** A new goal's opening summary: its first steps, what the user will be asked, what done means. */
export const goalOpeningSchema = z.object({ steps: openingLines, asks: openingLines, done: openingLines });
export type GoalOpening = z.infer<typeof goalOpeningSchema>;

/** Id prefix of a goal's server-written opening message (#2779). */
export const OPENING_BRIEF_ID_PREFIX = 'opening-brief:';

export const createGoalInputSchema = z.object({
  title: z.string().trim().min(1).max(160),
  purpose: z.string().trim().max(2000).optional(),
  kind: goalKindSchema.optional(),
  projects: z.array(boundedId).max(200).optional(),
  settings: goalSettingsSchema.optional(),
  /** A manager turn's `cez-manager goal create --from-message`: the user's message the goal files (item-a7bf0f). */
  fromMessage: z.string().trim().min(1).max(200).optional(),
  /** A manager turn's `--step/--ask/--done`: the goal's opening message, in one fixed shape. */
  opening: goalOpeningSchema.optional(),
});
export type CreateGoalInput = z.infer<typeof createGoalInputSchema>;

export const updateGoalInputSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  purpose: z.string().trim().max(2000).nullable().optional(),
  kind: goalKindSchema.optional(),
  projects: z.array(boundedId).max(200).nullable().optional(),
  settings: goalSettingsSchema.optional(),
  checklist: goalChecklistSchema.omit({ tickedAt: true }).nullable().optional(),
  /** `null` goes back to the default color. */
  color: goalColorSchema.nullable().optional(),
});
export type UpdateGoalInput = z.infer<typeof updateGoalInputSchema>;

export const mergeGoalInputSchema = z.object({
  targetGoalId: goalIdSchema,
});
export type MergeGoalInput = z.infer<typeof mergeGoalInputSchema>;

export const mergeGoalResponseSchema = z.object({
  merged: goalSummarySchema,
  target: goalSummarySchema,
  movedTasks: z.number().int().min(0),
  movedRoutines: z.number().int().min(0),
});
export type MergeGoalResponse = z.infer<typeof mergeGoalResponseSchema>;

export const moveGoalInputSchema = z.object({
  targetManagerId: managerIdParam,
});
export type MoveGoalInput = z.infer<typeof moveGoalInputSchema>;

export const moveGoalResponseSchema = z.object({
  goal: goalSummarySchema,
  fromManagerId: z.string(),
  targetManagerId: z.string(),
  addedProjects: z.array(z.string()),
  undoToken: z.string(),
});
export type MoveGoalResponse = z.infer<typeof moveGoalResponseSchema>;

export const undoMoveGoalInputSchema = z.object({
  undoToken: z.string().min(1).max(200),
});
export type UndoMoveGoalInput = z.infer<typeof undoMoveGoalInputSchema>;

export const undoMoveGoalResponseSchema = z.object({
  goal: goalSummarySchema,
  managerId: z.string(),
});
export type UndoMoveGoalResponse = z.infer<typeof undoMoveGoalResponseSchema>;

export const completeGoalInputSchema = z.object({
  /** Titles of checklist items that were still open when the user chose "Mark done anyway". */
  openChecklistItems: z.array(z.string().trim().min(1).max(200)).optional(),
});
export type CompleteGoalInput = z.infer<typeof completeGoalInputSchema>;

export const proposeGoalCompletionInputSchema = z.object({
  evidence: goalCompletionEvidenceSchema,
});
export const proposeGoalCompletionResponseSchema = z.object({ actionId: boundedId });
export type ProposeGoalCompletionResponse = z.infer<typeof proposeGoalCompletionResponseSchema>;

export const decideGoalCompletionInputSchema = z.discriminatedUnion('decision', [
  completeGoalInputSchema.extend({ decision: z.literal('approve') }),
  z.object({ decision: z.literal('reject'), remaining: z.string().trim().min(1).max(20_000).optional() }),
]);
export type DecideGoalCompletionInput = z.infer<typeof decideGoalCompletionInputSchema>;

export const resumeGoalInputSchema = z.object({
  /** When true, re-enables linked routines that were paused with this goal. */
  resumeRoutines: z.boolean().optional(),
});
export type ResumeGoalInput = z.infer<typeof resumeGoalInputSchema>;

export const linkGoalTaskInputSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
});
export type LinkGoalTaskInput = z.infer<typeof linkGoalTaskInputSchema>;

export const linkGoalRoutineInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('manager-job'),
    jobId: z.string().min(1).max(64),
  }),
  z.object({
    kind: z.literal('automation'),
    projectId: boundedId,
    automationId: boundedId,
    /** A routine across projects: the projects its tasks start in, so the goal reads their runs. */
    projectIds: z.array(boundedId).max(20).optional(),
  }),
]);
export type LinkGoalRoutineInput = z.infer<typeof linkGoalRoutineInputSchema>;

export const sendGoalMessageInputSchema = z.object({
  text: z.string().trim().max(100_000),
  // Pictures and files, as the workspace chat and a task's composer take them (staged uploads or inline).
  images: attachmentListSchema.optional(),
  // Sent from one of the goal's question cards: closes that card alone (#2179, as the workspace route).
  askId: z.string().min(1).max(200).optional(),
  // A resend of a send that already landed answers the first result (relay incident 2026-11-15).
  idempotencyKey: z.string().uuid().optional(),
  // Sent to a paused workspace: stored and held for Resume, never resuming it (item-7d3375).
  hold: z.literal(true).optional(),
  taskDefaults: sayTaskDefaultsSchema.optional(),
  // A checklist row's Ask for status or Mark as done notice: the message links to that item.
  aboutItem: goalMessageAboutItemSchema.optional(),
}).refine((input) => input.text !== '' || (input.images?.length ?? 0) > 0, {
  message: 'write a message or attach a file',
  path: ['text'],
});
export type SendGoalMessageInput = z.infer<typeof sendGoalMessageInputSchema>;

// ---- responses -----------------------------------------------------------------------------

export const goalListResponseSchema = z.object({
  goals: z.array(goalSummarySchema),
  /** Per open goal id, the tasks its checklist derives PR and live-task rows from (the goal
   *  detail's `tasks`, trimmed to those), so the phone To-dos need no detail read per goal
   *  (spec 2026-12-04-phone-bottom-nav). Absent on older servers. */
  checklistTasks: z.record(z.string(), z.array(goalTaskEntrySchema)).optional(),
});
export type GoalListResponse = z.infer<typeof goalListResponseSchema>;

export const goalResponseSchema = z.object({
  goal: goalSummarySchema,
});
export type GoalResponse = z.infer<typeof goalResponseSchema>;

/** `…/reopen`: `undone` when it cancelled a Mark as done notice still waiting, so the manager never heard of it. */
export const goalItemReopenResponseSchema = z.object({
  goal: goalSummarySchema,
  undone: z.boolean(),
});
export type GoalItemReopenResponse = z.infer<typeof goalItemReopenResponseSchema>;

export const goalChecklistItemResponseSchema = z.object({
  goal: goalSummarySchema,
  item: goalChecklistUserItemSchema,
});
export type GoalChecklistItemResponse = z.infer<typeof goalChecklistItemResponseSchema>;

export const goalLifecycleResponseSchema = z.object({
  goal: goalSummarySchema,
  pausedRoutineIds: z.array(z.string()),
  resumedRoutineIds: z.array(z.string()).optional(),
});
export type GoalLifecycleResponse = z.infer<typeof goalLifecycleResponseSchema>;

export const goalMessageResponseSchema = z.object({
  message: managerMessageSchema,
  routing: managerMessageSchema.optional(),
});
export type GoalMessageResponse = z.infer<typeof goalMessageResponseSchema>;

/** `GET …/managers/:id/chat-messages/:messageId`: where a checklist item's `fromMessageId` lives. */
export const chatMessageLocationSchema = z.object({
  message: managerMessageSchema,
  thread: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('workspace') }),
    z.object({ kind: z.literal('goal'), goalId: goalIdSchema }),
  ]),
});
export type ChatMessageLocation = z.infer<typeof chatMessageLocationSchema>;

// ---- a task's own goal items (`cez task items`, `cez task item link`, `cez task create --goal-item`) ----

/** `GET /workspace/goal-items`: the goal the run's dispatch root is filed under, and its items. */
export const taskGoalItemsQuerySchema = z.object({ projectId: boundedId, runId: boundedId });
export const taskGoalItemsResponseSchema = z.object({
  goal: z.object({ managerId: z.string(), id: z.string(), title: z.string() }).nullable(),
  items: z.array(goalChecklistUserItemSchema),
});
export type TaskGoalItemsResponse = z.infer<typeof taskGoalItemsResponseSchema>;

/**
 * `POST /workspace/goal-items/link`: run `callerRunId` links an item of its root's goal to
 * `runId`, itself or a task of its own dispatch tree.
 */
export const linkTaskGoalItemInputSchema = z.object({
  projectId: boundedId,
  callerRunId: boundedId,
  goalId: goalIdSchema,
  itemId: z.string().min(1).max(80),
  runId: boundedId,
});
export type LinkTaskGoalItemInput = z.infer<typeof linkTaskGoalItemInputSchema>;
export const linkTaskGoalItemResponseSchema = z.object({
  managerId: z.string(),
  goalId: z.string(),
  item: goalChecklistUserItemSchema,
});
export type LinkTaskGoalItemResponse = z.infer<typeof linkTaskGoalItemResponseSchema>;
