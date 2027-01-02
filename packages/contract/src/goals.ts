import { z } from 'zod';
import { queueWaitReasonSchema } from './deferred-start-state.ts';
import {
  goalCompletionEvidenceSchema,
  managerMemoryKeySchema,
  managerMessageSchema,
  type ManagerMessage,
  mergeProposalsModeSchema,
  sayTaskDefaultsSchema,
  workspaceAutonomySchema,
  workspaceNotifyModeSchema,
} from './managers.ts';
import { forYouActionContextSchema } from './for-you-history.ts';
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

/**
 * "Preview ready" (spec 2026-12-18-for-you-next-up): the manager rebuilt a preview the user should
 * Restart. For you shows a Restart preview row; Restart asks the manager to do it, and its Try it
 * (`cez manager goal task try`) replaces this.
 */
export const goalPreviewReadySchema = z.object({
  /** What was rebuilt, e.g. "Preview with the dark mode toggle". */
  label: z.string().trim().min(1).max(120).optional(),
  /** One line on what to check after the restart. */
  note: z.string().trim().min(1).max(300).optional(),
  at: z.string(),
  /** The user pressed Restart: the manager has it, and For you leaves it out until its Try it. */
  restartRequestedAt: z.string().optional(),
});
export type GoalPreviewReady = z.infer<typeof goalPreviewReadySchema>;

/** The user handed a branch's need back to the manager from For you; newer activity on the task asks again. */
export const goalHandedBackSchema = z.object({
  need: z.enum(['fix-checks', 'resolve-conflicts', 'create-pr', 'failed', 'waiting']),
  at: z.string(),
});
export type GoalHandedBack = z.infer<typeof goalHandedBackSchema>;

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
  previewReady: goalPreviewReadySchema.optional(),
  handedBack: goalHandedBackSchema.optional(),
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

/**
 * A project automation that once served this goal and left it (deleted, moved to another project
 * or another goal). Its runs up to `unlinkedAt` stay in the goal's thread: history is never hidden.
 */
export const goalPastRoutineRefSchema = z.object({
  kind: z.literal('automation'),
  projectId: boundedId,
  automationId: boundedId,
  /** Its name when it left, for the rows once the automation itself is gone. */
  name: z.string().max(200).optional(),
  linkedAt: z.string().optional(),
  unlinkedAt: z.string(),
});
export type GoalPastRoutineRef = z.infer<typeof goalPastRoutineRefSchema>;
export const GOAL_PAST_ROUTINE_REFS_MAX = 100;

/** Stable composite routine id used across routine read model and unlink routes. */
export function routineIdOf(ref: { kind: 'manager-job'; jobId: string } | { kind: 'automation'; projectId: string; automationId: string }): string {
  return ref.kind === 'manager-job' ? `job:${ref.jobId}` : `automation:${ref.projectId}:${ref.automationId}`;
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

/**
 * Read-only since the checklist was removed (spec 2026-12-17-goal-checklist-removal): old goals
 * still parse, the carry-over reads it once, and nothing writes it. An item the user or the manager added. `task` and `fromMessageId` link the work that fixes it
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
  dismissed: z.record(z.string().max(406), z.boolean()).optional(),
});
export type GoalChecklist = z.infer<typeof goalChecklistSchema>;

// `task:` plus the two bounded project/run ids and their separator is the longest derived id.
const goalChecklistRowIdSchema = z.string().min(1).max(406);
const goalChecklistOrderSchema = z.array(goalChecklistRowIdSchema).max(4096);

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
  /** Read-only, never written (spec 2026-12-17-goal-checklist-removal): kept so a downgrade still shows it. */
  checklist: goalChecklistSchema.optional(),
  /** Read-only, as `checklist`. */
  checklistOrder: goalChecklistOrderSchema.optional().catch(undefined),
  /** Read-only, as `checklist`: generated routine rows from before routine follow-up was explicit. */
  routineChecklistHistory: z.object({ version: z.literal(1), items: z.array(goalRoutineItemSchema) }).optional().catch(undefined),
  /** When the one-time checklist carry-over ran; `checklist` and friends are read-only after it. */
  checklistCarriedAt: z.string().optional(),
  /** When links the first carry-over added for non-goal tasks (children, other goals' tasks) were dropped. */
  checklistCarryRepairedAt: z.string().optional(),
  taskRefs: z.array(goalTaskRefSchema).max(2000),
  routineRefs: z.array(goalRoutineRefSchema).max(500),
  /** Automations that left this goal, newest last; an unreadable list is dropped, never the goal. */
  pastRoutineRefs: z.array(goalPastRoutineRefSchema).max(GOAL_PAST_ROUTINE_REFS_MAX).optional().catch(undefined),
  /** Fixes this goal handed to another workspace; shown as handed off until their task finishes. */
  handoffs: z.array(goalHandoffSchema).max(50).optional(),
  handedFrom: goalHandedFromSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Goal =z.infer<typeof goalSchema>;

/** A goal plus derived counts and effective settings for lists and headers. */
export const goalSummarySchema = goalSchema.omit({ checklist: true, checklistOrder: true, routineChecklistHistory: true, pastRoutineRefs: true }).extend({
  taskCount: z.number().int().min(0),
  activeTaskCount: z.number().int().min(0),
  waitingTaskCount: z.number().int().min(0),
  attention: goalAttentionSchema.optional(),
  routineCount: z.number().int().min(0),
  memoryCount: z.number().int().min(0),
  effectiveMergeProposals: mergeProposalsModeSchema,
  /** One routine step per identified routine subject, backed by durable launch and result evidence. */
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
  /** Whether the run's recorded diffStat (commits ahead of its base plus uncommitted worktree changes) is non-empty; `false` when known empty or read-only. */
  hasBranchChanges: z.boolean().optional(),
  /** Whether the task still has a live isolated worktree on disk (not reclaimed, in-place, or read-only). */
  hasWorktree: z.literal(true).optional(),
  prNumber: z.number().int().positive().optional(),
  prUrl: z.string().optional(),
  prStatus: referenceStatusSchema.optional(),
  /** When the selected pull request merged or closed, when known. */
  prEndedAt: z.string().optional(),
  /** Title of the PR selected for this task, from the project's forge read. */
  prTitle: z.string().optional(),
  /** The unique open PR whose head is this PR's base ref, verified in the same repository. */
  prBase: z.object({ number: z.number().int().positive(), url: z.string().url() }).optional(),
  /** The task's other own PRs, newest first: a task continued after its PR merged keeps it here. */
  earlierPrs: z.array(z.object({
    number: z.number().int().positive(),
    url: z.string().optional(),
    status: referenceStatusSchema.optional(),
    title: z.string().optional(),
  })).optional(),
  /** A short task objective for branch rows when the PR title is unavailable. */
  taskOutcome: z.string().optional(),
  lastActivityAt: z.string(),
  createdAt: z.string(),
  finishedAt: z.string().optional(),
  idleClosedAt: z.string().optional(),
  awaitingAnswerSince: z.string().optional(),
  /** When the run's current wait began; dates a wait against its PR's end (`liveAfterPrEnd`). */
  waitingSince: z.string().optional(),
  /** Why a queued task has not started yet; only while `status` is `queued`. */
  queueWaitReason: queueWaitReasonSchema.optional(),
  costUsd: z.number().optional(),
  /** The goal's own task (in `taskRefs`) that dispatched it, nearest first: the branch it folds under. */
  leadRunId: z.string().optional(),
  /**
   * The goal-chat user messages whose turn started it, oldest first: stored, or derived from old
   * replies' `startedTasks`. Show it under the LAST one. A dispatched child (`leadRunId`) has none.
   */
  fromMessageIds: z.array(z.string()).optional(),
  tryIt: goalTryItSchema.optional(),
  tryVerdict: goalTryVerdictSchema.optional(),
  previewReady: goalPreviewReadySchema.optional(),
  handedBack: goalHandedBackSchema.optional(),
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

/** `POST …/goals/:goalId/tasks/:projectId/:runId/try` (`cez manager goal task try`): `null` clears it. */
export const setGoalTaskTryInputSchema = z.object({
  tryIt: goalTryItInputSchema.nullable(),
});
export type SetGoalTaskTryInput = z.infer<typeof setGoalTaskTryInputSchema>;

/** `POST …/goals/:goalId/tasks/:projectId/:runId/try-verdict` (user only): Looks good / Not yet on a task's Try it. */
export const goalTryVerdictInputSchema = z.object({
  verdict: z.enum(['good', 'not-yet']),
  note: z.string().trim().min(1).max(1000).optional(),
  forYou: forYouActionContextSchema.optional(),
});
export type GoalTryVerdictInput = z.infer<typeof goalTryVerdictInputSchema>;

/** `POST …/goals/:goalId/tasks/:projectId/:runId/preview-ready` (manager): set or clear (`null`) "preview ready". */
export const setGoalTaskPreviewReadyInputSchema = z.object({
  previewReady: goalPreviewReadySchema.pick({ label: true, note: true }).nullable(),
});
export type SetGoalTaskPreviewReadyInput = z.infer<typeof setGoalTaskPreviewReadyInputSchema>;

/** What every removed checklist route answers, 410, for one release. */
export const GOAL_CHECKLIST_REMOVED = 'goal checklists were removed; branches replace them';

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
  /** The branches still open when the user chose "Mark done anyway": named in the goal chat. */
  openBranches: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  /** Pre-removal clients' list of open checklist items: accepted and ignored for one release. */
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
}).refine((input) => input.text !== '' || (input.images?.length ?? 0) > 0, {
  message: 'write a message or attach a file',
  path: ['text'],
});
export type SendGoalMessageInput = z.infer<typeof sendGoalMessageInputSchema>;

// ---- responses -----------------------------------------------------------------------------

export const goalListResponseSchema = z.object({
  goals: z.array(goalSummarySchema),
  /** Per open goal id, its branch tasks (the goal detail's `tasks`, without routine runs and
   *  archived tasks), so phone lists need no detail read per goal. Absent on older servers. The wire
   *  name predates the checklist removal and stays for compatibility; readers call it goal tasks. */
  checklistTasks: z.record(z.string(), z.array(goalTaskEntrySchema)).optional(),
});
export type GoalListResponse = z.infer<typeof goalListResponseSchema>;

export const goalResponseSchema = z.object({
  goal: goalSummarySchema,
});
export type GoalResponse = z.infer<typeof goalResponseSchema>;
/** `POST …/try-verdict`: the goal, and the For you history action when For you sent it. */
export const goalTryVerdictResponseSchema = goalResponseSchema.extend({ actionId: z.string().optional() });
export type GoalTryVerdictResponse = z.infer<typeof goalTryVerdictResponseSchema>;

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

/** `GET …/managers/:id/chat-messages/:messageId`: where a task's starting message (`fromMessageIds`) lives. */
export const chatMessageLocationSchema = z.object({
  message: managerMessageSchema,
  thread: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('workspace') }),
    z.object({ kind: z.literal('goal'), goalId: goalIdSchema }),
  ]),
});
export type ChatMessageLocation = z.infer<typeof chatMessageLocationSchema>;

/** `GET …/managers/:id/goals/:goalId/branch-sessions?projectId=…&runId=…` */
export const goalBranchSessionsQuerySchema = z.object({
  projectId: boundedId,
  runId: boundedId,
});
export type GoalBranchSessionsQuery = z.infer<typeof goalBranchSessionsQuerySchema>;

export const branchSessionRoleSchema = z.enum(['main', 'review', 'fix', 'child']);
export type BranchSessionRole = z.infer<typeof branchSessionRoleSchema>;

export const branchSessionStateSchema = z.enum(['running', 'waiting', 'done', 'failed', 'idle']);
export type BranchSessionState = z.infer<typeof branchSessionStateSchema>;

export const branchSessionEntrySchema = z.object({
  projectId: z.string(),
  runId: z.string(),
  role: branchSessionRoleSchema,
  parentRunId: z.string().optional(),
  title: z.string(),
  state: branchSessionStateSchema,
  runner: z.string().optional(),
  model: z.string().optional(),
  account: z.string().optional(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  cacheReadTokens: z.number().optional(),
  cacheCreationTokens: z.number().optional(),
  costUsd: z.number().optional(),
  /** Summed active time across finished steps in milliseconds (never `finishedAt - startedAt`). */
  activeMs: z.number().min(0),
  /** ISO-8601 start of the currently running step, so the UI ticks live elapsed active time. */
  runningSince: z.string().optional(),
  /** Count of started agent steps / continuations (at least 1 once started). */
  runs: z.number().int().min(1),
  startedAt: z.string().optional(),
  lastFinishedAt: z.string().optional(),
  lastActivityAt: z.string(),
  /** Short 1–2 line summary of what a running session is doing right now. */
  currentActivity: z.string().optional(),
  error: z.string().optional(),
  note: z.string().optional(),
});
export type BranchSessionEntry = z.infer<typeof branchSessionEntrySchema>;

export const goalBranchSessionsResponseSchema = z.object({
  branch: z.string().optional(),
  prNumber: z.number().int().positive().optional(),
  prUrl: z.string().optional(),
  prStatus: referenceStatusSchema.optional(),
  sessions: z.array(branchSessionEntrySchema),
  totals: z.object({
    activeMs: z.number().min(0),
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    cacheReadTokens: z.number().optional(),
    cacheCreationTokens: z.number().optional(),
    costUsd: z.number().optional(),
  }),
});
export type GoalBranchSessionsResponse = z.infer<typeof goalBranchSessionsResponseSchema>;
