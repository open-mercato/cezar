import { z } from 'zod';
import { queueWaitReasonSchema } from './deferred-start-state.ts';
import { automationEventSchema, automationKindSchema } from './automations.ts';
import { routineConversionSummarySchema } from './automation-conversion.ts';
import { automationScheduleSchema } from './automation-schedule.ts';
import { trackerAutomationEventSchema } from './tracker.ts';
import { goalSummarySchema, goalTaskEntrySchema } from './goals.ts';
import { deriveTaskState, isOffPark, supersedingPrEnd, type TaskStateInput } from './task-state.ts';

/**
 * Routine read model over existing manager jobs and project automations (no storage rewrite).
 *
 * One unified list per workspace (manager) or per goal, carrying:
 * - source identity (`manager-job` or `automation`)
 * - schedule or event trigger
 * - what it runs (`ask-manager` or `run-task`)
 * - recent runs with normalized outcome and destination (message, task, PR, issue, or none)
 * - 7-day outcome tally
 */

export const routineOutcomeSchema = z.enum([
  'done',
  'nothing',
  'cancelled',
  'failed',
  'running',
  'queued',
  /** Its task is parked mid-run: its manager has it, or a card asks the user (`waitingOn`). */
  'waiting',
]);
export type RoutineOutcome = z.infer<typeof routineOutcomeSchema>;

/** A launched run's outcome, from its task's state: the read model and the cockpit's live refresh share it. */
export function routineOutcomeOfTask(run: TaskStateInput): RoutineOutcome {
  // A turn-end park reads `done` as a task; a routine run keeps showing who has it (`waitingOn`).
  const state = deriveTaskState(run);
  if (state === 'done' && isOffPark(run) && !supersedingPrEnd(run)) return 'waiting';
  switch (state) {
    case 'queued':
      return 'queued';
    case 'in_progress':
      return 'running';
    case 'waiting_on_you':
      return 'waiting';
    case 'done':
    case 'closed_after_inactivity':
      return 'done';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
  }
}

export const routineReportModeSchema = z.enum(['every', 'failure', 'silent']);
export type RoutineReportMode = z.infer<typeof routineReportModeSchema>;

export const routineSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('manager-job'),
    managerId: z.string(),
    jobId: z.string(),
  }),
  z.object({
    kind: z.literal('automation'),
    projectId: z.string(),
    automationId: z.string(),
    automationKind: automationKindSchema,
  }),
]);
export type RoutineSource = z.infer<typeof routineSourceSchema>;

export const routineTriggerSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('interval'),
    everyMinutes: z.number().int().positive(),
    label: z.string(),
  }),
  z.object({
    kind: z.literal('schedule'),
    schedules: z.array(automationScheduleSchema),
    /** The pinned IANA zone (spec 2026-12-15-cron-schedules); absent = the machine's own. */
    timeZone: z.string().optional(),
    label: z.string(),
  }),
  z.object({
    kind: z.literal('github-event'),
    events: z.array(automationEventSchema),
    intervalSeconds: z.number().optional(),
    label: z.string(),
  }),
  z.object({
    kind: z.literal('tracker-event'),
    events: z.array(trackerAutomationEventSchema),
    intervalSeconds: z.number().optional(),
    label: z.string(),
  }),
]);
export type RoutineTrigger = z.infer<typeof routineTriggerSchema>;

export const routineTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ask-manager'),
    prompt: z.string(),
  }),
  z.object({
    kind: z.literal('run-task'),
    projectId: z.string(),
    workflow: z.string(),
    /** Inline steps the automation runs instead of `workflow` (which then reads `quick-task`). */
    steps: z.array(z.object({ id: z.string(), name: z.string().optional(), skill: z.string().optional(), check: z.literal(true).optional(), skills: z.array(z.string()).optional(), script: z.string().optional(), workflow: z.string().optional() })).optional(),
    prompt: z.string(),
    prepareMode: z.enum(['script', 'script-agent']).optional(),
    /** A routine across projects: every project it covers, `projectId` first. */
    projectIds: z.array(z.string()).optional(),
    /** The prepare command: Combine offers to merge routines that run the same one. */
    prepareRun: z.string().optional(),
    /** Its script prints JSON: only then can Combine keep it (spec § 6.1). */
    prepareJson: z.literal(true).optional(),
    scriptApprovalRequired: z.literal(true).optional(),
    /** A script that prints items: the repos it checks, `projectId` first. `joining`: added since
     *  its last round, its open items count as seen; `approval`: waits for the script's approval there. */
    repos: z.array(z.object({ projectId: z.string(), state: z.enum(['joining', 'approval']).optional() })).optional(),
    /** `once`: one script run checks every repo; `each`: it runs in each repo (a routine Combine made). */
    reposRunIn: z.enum(['once', 'each']).optional(),
    runner: z.string().optional(),
    model: z.string().optional(),
  }),
]);
export type RoutineTarget = z.infer<typeof routineTargetSchema>;

export const routineRunRefSchema = z.object({
  kind: z.enum(['message', 'task', 'pr', 'issue']),
  label: z.string(),
  managerId: z.string().optional(),
  goalId: z.string().optional(),
  messageId: z.string().optional(),
  projectId: z.string().optional(),
  runId: z.string().optional(),
  number: z.number().int().positive().optional(),
  url: z.string().optional(),
});
export type RoutineRunRef = z.infer<typeof routineRunRefSchema>;

export const routineRunDestinationSchema = z.object({
  kind: z.enum(['message', 'task', 'pr', 'issue', 'none']),
  label: z.string(),
  managerId: z.string().optional(),
  goalId: z.string().optional(),
  messageId: z.string().optional(),
  projectId: z.string().optional(),
  runId: z.string().optional(),
  number: z.number().int().positive().optional(),
  url: z.string().optional(),
  /** Additional artifacts produced or referenced by this run (e.g. a PR opened by a task, or a chat report). */
  refs: z.array(routineRunRefSchema).optional(),
});
export type RoutineRunDestination = z.infer<typeof routineRunDestinationSchema>;

export const routineRunSchema = z.object({
  id: z.string(),
  at: z.string(),
  outcome: routineOutcomeSchema,
  summary: z.string(),
  destination: routineRunDestinationSchema,
  /** Started by Run now rather than its schedule. */
  manual: z.boolean().optional(),
  /** When the run's task finished: the goal thread's run row says how long it took. */
  finishedAt: z.string().optional(),
  /** What a finished task run came to, in one line; `summary` is the task's title. */
  result: z.string().optional(),
  /** The schedule fire that launched it (`trigger:occurrenceAt`): runs sharing one were one fire. */
  fire: z.string().optional(),
  /** Why a queued run's task has not started yet. */
  queueWaitReason: queueWaitReasonSchema.optional(),
  /** Tokens the run used, the tasks a job turn started included; absent when none were recorded. */
  tokensUsed: z.number().int().min(0).optional(),
  /** A waiting run: `you` only while an open chat card about its task asks the user; else its manager has it (its own ask included). */
  waitingOn: z.enum(['manager', 'you']).optional(),
});
export type RoutineRun = z.infer<typeof routineRunSchema>;

/** A recorded result with the artifact it affected and the time it took effect. */
const routineResultBase = {
  at: z.iso.datetime({ offset: true }),
  url: z.url({ protocol: /^https?$/ }).max(2048),
};
export const routineResultSchema = z.discriminatedUnion('kind', [
  z.object({ ...routineResultBase, kind: z.enum(['pr-merged', 'issue-fixed', 'alert-handled']) }),
  z.object({ ...routineResultBase, kind: z.literal('review-posted'), headSha: z.string().regex(/^[a-f0-9]{40}$/i) }),
]);
export type RoutineResult = z.infer<typeof routineResultSchema>;

export const routineWeekStatsSchema = z.object({
  runs: z.number().int().min(0),
  done: z.number().int().min(0),
  nothing: z.number().int().min(0),
  cancelled: z.number().int().min(0),
  failed: z.number().int().min(0),
  running: z.number().int().min(0),
  queued: z.number().int().min(0),
  waiting: z.number().int().min(0),
  /** Unique results recorded during the week, including those outside the visible run list. */
  results: z.array(routineResultSchema).optional(),
});
export type RoutineWeekStats = z.infer<typeof routineWeekStatsSchema>;

export const routineSchema = z.object({
  id: z.string(),
  source: routineSourceSchema,
  managerId: z.string(),
  /** Goal this routine serves, or `null` when it serves the workspace itself. */
  goalId: z.string().nullable(),
  name: z.string(),
  description: z.string().optional(),
  enabled: z.boolean(),
  pausedWithGoal: z.boolean(),
  /** Paused because Combine folded it into this routine (its read-model id). */
  replacedBy: z.string().optional(),
  /** An automation's creation time. */
  createdAt: z.string().optional(),
  trigger: routineTriggerSchema,
  target: routineTargetSchema,
  reportMode: routineReportModeSchema,
  nextRunAt: z.string().optional(),
  lastRunAt: z.string().optional(),
  runs: z.array(routineRunSchema),
  week: routineWeekStatsSchema,
  /** Cost metrics, savings signal, and conversion/proposal state. */
  conversion: routineConversionSummarySchema.optional(),
});
export type Routine = z.infer<typeof routineSchema>;

export const routinesQuerySchema = z.object({
  /** Filter by goal id; pass `__workspace` for routines not linked to any goal. */
  goalId: z.string().min(1).max(64).optional(),
});
export type RoutinesQuery = z.infer<typeof routinesQuerySchema>;

/**
 * An automation that left a goal (deleted, or moved to another project or goal) and the runs it
 * made while it served it: the goal's thread keeps them as rows, with the project each ran in.
 */
export const pastRoutineSchema = z.object({
  /** Its read-model id when it was live: `automation:<projectId>:<automationId>`. */
  id: z.string(),
  goalId: z.string(),
  name: z.string(),
  projectId: z.string(),
  automationId: z.string(),
  runs: z.array(routineRunSchema),
});
export type PastRoutine = z.infer<typeof pastRoutineSchema>;

export const routinesResponseSchema = z.object({
  routines: z.array(routineSchema),
  /** Present only when a goal has one. */
  pastRoutines: z.array(pastRoutineSchema).optional(),
});
export type RoutinesResponse = z.infer<typeof routinesResponseSchema>;

/** `GET /workspace/managers/:id/goals/:goalId` — full goal detail with resolved tasks and routines. */
export const goalDetailResponseSchema = z.object({
  goal: goalSummarySchema,
  tasks: z.array(goalTaskEntrySchema),
  routines: z.array(routineSchema),
});
export type GoalDetailResponse = z.infer<typeof goalDetailResponseSchema>;

/** `POST /workspace/managers/:id/goals/:goalId/routines/combine` (spec 2026-12-16 § 6): two or
 *  more scheduled script routines of this goal, one per project, become one routine. */
export const combineGoalRoutinesInputSchema = z.object({
  routineIds: z.array(z.string().min(1).max(400)).min(2).max(10),
  /** `template`: the self-review script; `keep`: the first routine's own command. */
  script: z.enum(['template', 'keep']),
});
export type CombineGoalRoutinesInput = z.infer<typeof combineGoalRoutinesInputSchema>;

export const combineGoalRoutinesResponseSchema = z.object({
  /** The new routine's read-model id, `automation:<projectId>:<automationId>`. */
  routineId: z.string(),
  projectId: z.string(),
  automationId: z.string(),
  /** PRs the originals already started a task for: never started again. */
  seen: z.number(),
  /** What Combine did not finish, e.g. an original paused but not marked as replaced. */
  warnings: z.array(z.string()).optional(),
});
export type CombineGoalRoutinesResponse = z.infer<typeof combineGoalRoutinesResponseSchema>;

/** `PUT /workspace/managers/:id/routines/repos`: add a repo to a routine's list, or remove one. */
export const routineReposInputSchema = z.object({
  /** The routine's own project and automation. */
  projectId: z.string().min(1).max(200),
  automationId: z.string().min(1).max(100),
  add: z.string().min(1).max(200).optional(),
  remove: z.string().min(1).max(200).optional(),
  /** With `add`: that project's own routine for the same work, paused and replaced, its handled PRs kept. */
  foldIn: z.string().min(1).max(100).optional(),
}).refine((input) => (input.add === undefined) !== (input.remove === undefined), 'name one repo to add or remove')
  .refine((input) => input.foldIn === undefined || input.add !== undefined, 'only an added repo has a routine to fold in');
export type RoutineReposInput = z.infer<typeof routineReposInputSchema>;

export const routineReposResponseSchema = z.object({
  projects: z.array(z.string()),
  /** The routine paused until its script is approved in the added repo. */
  paused: z.literal(true).optional(),
  /** PRs the folded-in routine already started a task for: never started again. */
  seen: z.number().optional(),
  warnings: z.array(z.string()).optional(),
});
export type RoutineReposResponse = z.infer<typeof routineReposResponseSchema>;
