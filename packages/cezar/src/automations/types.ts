import { automationScriptStepSchema, automationWorkflowStepSchema, deferredStartStateSchema, preparePinSchema } from '@open-mercato/cezar-contract';
import { z } from 'zod';
import {
  DISPATCH_MAX_SUBTASKS,
  automationDraftFilterSchema,
  trackerTriggerSchema,
  trackerAutomationEventSchema,
  trackerAssociationSchema,
  automationScheduleSchema,
  automationSchedulesSchema,
  automationScheduleIssue,
  automationReportSchema,
  automationTaskTagSchema,
  RUN_TAGS_MAX,
  automationPrepareStoredSchema,
  automationConversionRecordStoredSchema,
  automationScriptChangeStoredSchema,
  automationScriptSummaryStoredSchema,
  type AutomationSchedule,
} from '@open-mercato/cezar-contract';
import { RUNNER_IDS } from '../core/agent-runner.ts';
import { workflowStepSchema } from '../workflows/types.ts';

export const automationEventSchema = z.enum([
  'pull_request.opened',
  'pull_request.ready_for_review',
  'issue.opened',
  'issue.labeled',
  'issue.unlabeled',
  'pull_request.labeled',
  'pull_request.unlabeled',
  'pull_request.reviewed',
  'pull_request.review_requested',
  'pull_request.rereview_requested',
  'pull_request.closed',
  'pull_request.merged',
]);

const LABEL_EVENTS: ReadonlySet<string> = new Set(['issue.labeled', 'issue.unlabeled', 'pull_request.labeled', 'pull_request.unlabeled']);

const boundedString = z.string().trim().min(1).max(200);
const stringList = z.array(boundedString).max(100).optional();

export const automationFiltersSchema = z
  .object({
    authors: stringList,
    assignees: stringList,
    allLabels: stringList,
    anyLabels: stringList,
    excludeLabels: stringList,
    changedLabels: stringList,
    reviewers: stringList,
    drafts: automationDraftFilterSchema.optional(),
    lookbackDays: z.number().int().min(1).max(90).default(7),
    maxRecords: z.number().int().min(1).max(100).default(25),
    /** Tracker kind only: the vendor workflow status a matching item must currently be in
     *  (e.g. "To Do"). Case-insensitive match against the item's own `status` field. */
    status: z.string().trim().min(1).max(200).optional(),
  })
  .passthrough();

export const automationTaskSchema = z
  .object({
    // Empty only for a script-only automation (`prepare.agentWhen: 'never'`); the definition
    // refinement below enforces it.
    prompt: z.string().max(100_000),
    workflow: z.string().trim().min(1).max(200).optional(),
    /** A routine's own steps: a stored script, a named workflow (expanded at launch), or a plain step. */
    steps: z.array(z.union([automationScriptStepSchema, automationWorkflowStepSchema, workflowStepSchema])).min(1).max(100).optional(),
    runner: z.enum(RUNNER_IDS).optional(),
    /** Agent account the launched runs use — `POST /runs`' own `agentProfile`. Omitted = the
     *  project's selection at launch time. */
    agentProfile: z.string().trim().min(1).max(64).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    /** Codex/Claude effort of the launched runs — `POST /runs`' own `reasoningEffort`. */
    reasoningEffort: z.string().trim().min(1).max(64).optional(),
    variants: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    worktree: z.boolean().optional(),
    generateFollowups: z.boolean().optional(),
    autonomous: z.boolean().optional(),
    systemPrompt: z.string().max(100_000).optional(),
    /** Task tags for every launched run (spec 2026-11-23-automation-task-tags). */
    tags: z.array(automationTaskTagSchema).max(RUN_TAGS_MAX).optional(),
    /**
     * Where the launched run's worktree forks from (spec 2026-10-06-agentic-e2e-checks Phase 3):
     * omitted or `'base'` is the configured base branch, exactly as before; `'pr-head'` is the
     * matched pull request's head. GitHub `pull_request.*` automations only.
     */
    checkout: z.enum(['base', 'pr-head']).optional(),
    /** With `checkout: 'pr-head'`: admit a head from a fork. Off by default; an admitted fork is
     *  untrusted code and its check steps get no check credentials. */
    allowForkHeads: z.boolean().optional(),
    /** The automation's own dispatch setting (spec 2026-09-14 Q4). */
    dispatch: z
      .object({
        maxSubtasks: z.number().int().min(1).max(DISPATCH_MAX_SUBTASKS).optional(),
        reviewChild: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough()
  .refine((task) => !(task.workflow && task.steps), {
    message: 'task selects either a named workflow or inline steps, not both',
  });

function dropInvalidTaskTags(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('tags' in raw)) return raw;
  if (z.array(automationTaskTagSchema).max(RUN_TAGS_MAX).safeParse((raw as { tags: unknown }).tags).success) return raw;
  const { tags: _tags, ...rest } = raw as Record<string, unknown>;
  return rest;
}

/**
 * A poll's two defaulted keys are filled BEFORE parsing, and only for a poll kind (`github` or
 * `tracker`): `.default()` on the keys themselves would also stamp `intervalSeconds: 300` and an
 * empty filter onto every scheduled definition, and the routes then read those as a poll filter
 * on a schedule.
 */
const fillGithubDefaults = (raw: unknown): unknown => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  if (record.kind === 'schedule') return { ...record, schedule: record.schedule ?? (Array.isArray(record.schedules) ? record.schedules[0] : undefined) };
  return {
    ...record,
    intervalSeconds: record.intervalSeconds ?? (record.kind === 'tracker' ? 1800 : 300),
    filters: record.filters ?? {},
  };
};

/** The definition's object shape, before the poll-default preprocess — what a key inventory reads. */
export const automationDefinitionObjectSchema = z
  .object({
    id: z.string().min(1).max(100),
    revision: z.number().int().positive(),
    name: z.string().trim().min(1).max(200),
    description: z.string().max(2_000).optional(),
    enabled: z.boolean().default(false),
    /** A definition written before schedules (spec 2026-09-14) has no `kind`: it is a poll. */
    kind: z.enum(['github', 'schedule', 'tracker']).default('github'),
    events: z.array(automationEventSchema).min(1).max(12).optional(),
    intervalSeconds: z.number().int().min(60).max(86_400).optional(),
    filters: automationFiltersSchema.optional(),
    trackerTrigger: trackerTriggerSchema.optional(),
    schedule: automationScheduleSchema.optional(),
    schedules: automationSchedulesSchema.optional(),
    /** IANA zone the schedules run in (spec 2026-12-15-cron-schedules); absent = the machine's. */
    timeZone: z.string().max(100).optional().catch(undefined),
    // A malformed `tags` drops the tags, never the definition (spec 2026-11-23-automation-task-tags).
    task: z.preprocess(dropInvalidTaskTags, automationTaskSchema),
    deferredStart: deferredStartStateSchema.optional(),
    /** A script that runs before the agent (spec 2026-12-15-automation-prepare-scripts). Stored
     *  under `action` on disk so an older cezar never runs the agent without it (`store.ts`). */
    prepare: automationPrepareStoredSchema.optional(),
    /** Stored scripts the script steps run (and their helpers), hashed when last approved. Server-owned. */
    stepPins: z.array(preparePinSchema).max(40).optional(),
    /** Previous definition and metadata kept when a routine is converted to a cheaper version. */
    conversion: automationConversionRecordStoredSchema.optional().catch(undefined),
    /** A manager's chat the server posts each run to. A link this version cannot read is dropped,
     *  never the definition: losing a report beats losing an automation. */
    report: automationReportSchema.optional().catch(undefined),
    /** A routine across projects (spec 2026-12-16-multi-project-automations): every covered
     *  project id, the storing project first. Only with a fan-out prepare script. */
    projects: z.array(z.string().min(1).max(200)).min(1).max(20).optional(),
    /** Paused because Combine folded it into another routine. */
    replacedBy: z.object({ projectId: z.string().min(1).max(200), automationId: z.string().min(1).max(100) }).passthrough().optional().catch(undefined),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .passthrough()
  .superRefine((definition, ctx) => {
    const scriptOnly = definition.prepare?.agentWhen === 'never';
    if (!scriptOnly && !definition.task.prompt.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['task', 'prompt'], message: 'the task needs a prompt' });
    }
    if (definition.prepare && (definition.kind !== 'schedule' || definition.deferredStart)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['prepare'], message: 'a prepare script is available on scheduled automations only' });
    }
    if (definition.prepare?.fanOut && definition.prepare.output !== 'json') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['prepare', 'fanOut'], message: 'a task per item needs JSON output' });
    }
    if (definition.projects && definition.projects.length > 1 && !definition.prepare?.fanOut) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['projects'], message: 'a routine across projects needs a script that starts a task per item' });
    }
    const scheduleIssue = automationScheduleIssue(definition, definition.kind);
    if (scheduleIssue) ctx.addIssue({ code: 'custom', path: ['schedules'], message: scheduleIssue });
    // `checkout`/`allowForkHeads` (spec 2026-10-06-agentic-e2e-checks Phase 3) name a pull
    // request's head, so they mean something only where every event IS a pull request.
    const prHeadKeys = (['checkout', 'allowForkHeads'] as const).filter((key) => definition.task[key] !== undefined);
    const pullRequestOnly =
      definition.kind === 'github' &&
      !!definition.events?.length &&
      definition.events.every((event) => event.startsWith('pull_request.'));
    // A closed or merged PR has no head to check out — `resolvePrHead` would skip every launch.
    const closedEvent = definition.events?.some((event) => event === 'pull_request.closed' || event === 'pull_request.merged');
    if (definition.task.checkout === 'pr-head' && closedEvent) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['task', 'checkout'],
        message: "checkout: 'pr-head' cannot be used with pull_request.closed or pull_request.merged",
      });
    }
    for (const key of prHeadKeys) {
      if (!pullRequestOnly) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['task', key],
          message: `${key} is accepted only on a GitHub automation whose events are all pull_request.*`,
        });
      }
    }
    if (definition.task.allowForkHeads !== undefined && definition.task.checkout !== 'pr-head') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['task', 'allowForkHeads'],
        message: "allowForkHeads is meaningful only with checkout: 'pr-head'",
      });
    }
    if (definition.deferredStart && (definition.kind !== 'schedule' || definition.schedule?.type !== 'once')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deferredStart'], message: 'a composer start requires a one-time schedule' });
    }
    if (definition.kind === 'schedule') {
      if (!definition.schedule) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['schedule'], message: 'a scheduled automation needs a schedule' });
      } else if (definition.schedule.type === 'once' && !definition.schedule.date) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['schedule', 'date'], message: 'a one-time schedule needs a date' });
      }
      return;
    }
    if (definition.kind === 'tracker') {
      if (definition.intervalSeconds === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['intervalSeconds'], message: 'a tracker automation needs a poll interval' });
      }
      if (!definition.trackerTrigger && !definition.filters?.status) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['filters', 'status'], message: 'a tracker automation needs a target status' });
      }
      return;
    }
    // github kind: the three poll keys are required, as they always were.
    if (!definition.events?.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['events'], message: 'a GitHub automation needs at least one event' });
    }
    if (definition.intervalSeconds === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['intervalSeconds'], message: 'a GitHub automation needs a poll interval' });
    }
    if (!definition.filters) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['filters'], message: 'a GitHub automation needs its bounded filter' });
    }
    if (
      definition.events?.some((event) => LABEL_EVENTS.has(event)) &&
      !definition.filters?.changedLabels?.length
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['filters', 'changedLabels'],
        message: 'changedLabels is required for label events',
      });
    }
  });

export const automationDefinitionSchema = z.preprocess(fillGithubDefaults, automationDefinitionObjectSchema);

export const automationDefinitionsFileSchema = z
  .object({
    version: z.literal(1).default(1),
    automations: z.array(z.unknown()).default([]),
    // Keep raw idempotency evidence, even when damaged. The store validates on access:
    // dropping a row (or the whole file) could allow a creation key to launch twice.
    deferredCreations: z.unknown().optional(),
    tombstones: z.record(z.string(), z.string().datetime()).optional(),
  })
  .passthrough();

export const automationCursorSchema = z
  .object({
    timestamp: z.string().datetime(),
    tieBreaker: z.string().optional(),
  })
  .passthrough();

export const automationRuntimeStateSchema = z
  .object({
    revision: z.number().int().positive().optional(),
    baselineAt: z.string().datetime().optional(),
    cursor: automationCursorSchema.optional(),
    checkpoint: z.string().optional(),
    frozenHighWatermark: automationCursorSchema
      .extend({ tieBreaker: z.string() })
      .optional(),
    backlogAfter: automationCursorSchema.extend({ tieBreaker: z.string() }).optional(),
    /**
     * The cursor a widening re-poll failed to get past, even at the 100-record search ceiling
     * (#982). While `cursor` still equals it the scheduler skips the climb, so a band saturated at
     * the API's own ceiling costs one climb, not one per interval; the cursor moving clears it.
     */
    pinnedCursor: automationCursorSchema.optional(),
    nextCheckAt: z.string().datetime().optional(),
    lastSuccessAt: z.string().datetime().optional(),
    /** schedule kind (spec 2026-09-14): the next occurrence's instant and the last fired one's. */
    nextRunAt: z.string().datetime().optional(),
    lastRunAt: z.string().datetime().optional(),
    /** A `once` occurrence held behind a still-running run: it launches when that run ends. */
    heldOccurrenceAt: z.string().datetime().optional(),
    /** A scheduled occurrence deferred by a preview, subject to the normal catch-up cutoff. */
    previewHeldOccurrenceAt: z.string().datetime().optional(),
    etags: z.record(z.string(), z.string()).optional(),
    backoffUntil: z.string().datetime().optional(),
    consecutiveFailures: z.number().int().nonnegative().optional(),
    lastWorkAt: z.string().datetime().optional(),
    /** A fan-out routine turned on with "Start from now": its next round only marks items seen (spec 2026-12-16 § 5). */
    /** "Start from now": 'pending' for every covered project, or the projects whose script has not run yet. */
    itemsBaseline: z.union([z.literal('pending'), z.array(z.string().min(1).max(200)).max(50)]).optional().catch(undefined),
    scriptChange: automationScriptChangeStoredSchema.optional(),
  })
  .passthrough();

export const automationStateFileSchema = z
  .object({
    version: z.literal(1).default(1),
    states: z.record(z.string(), automationRuntimeStateSchema).default({}),
  })
  .passthrough();

const logUrlSchema = z.string().url();
/** Whether a log row accepts this as its `githubUrl`: a fan-out item's url is checked before the log write. */
export const isLogUrl = (value: string | undefined): value is string => !!value && /^https?:\/\//.test(value) && logUrlSchema.safeParse(value).success;

export const automationReceiptSchema = z
  .object({
    receiptId: z.string().min(1),
    receiptKey: z.string().min(1),
    eventId: z.string().min(1),
    automationId: z.string().min(1),
    revision: z.number().int().positive(),
    // `skipped` (spec 2026-10-06-agentic-e2e-checks Phase 3): the event was handled and
    // deliberately launched nothing — a closed PR, an unadmitted fork head. Terminal, not
    // retryable; the receipt is what stops the next poll re-firing for the same event.
    status: z.enum(['reserved', 'launched', 'launch-error', 'skipped']),
    runId: z.string().optional(),
    observedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    error: z.string().max(2_000).optional(),
    /** schedule kind: the occurrence this receipt reserved, so a retry can fire it again. */
    occurrenceAt: z.string().datetime().optional(),
    /** A fan-out item: failed launches so far (spec 2026-12-16 § 5 stops after 3). */
    attempts: z.number().int().min(0).max(1_000).optional(),
    /** A fan-out item: tasks started again after an earlier one failed or was cancelled. */
    relaunches: z.number().int().min(0).max(1_000).optional(),
    /** A fan-out item: when the log said it hit the relaunch cap, so later rounds stay quiet. */
    capNotedAt: z.string().datetime().optional(),
    /** A fan-out item: the last round whose script printed its key; it ages out 90 days later. */
    seenAt: z.string().datetime().optional(),
    candidate: z
      .object({
        eventId: z.string(), event: automationEventSchema, timestamp: z.string().datetime(),
        tieBreaker: z.string(), repo: z.string(), nodeId: z.string(), number: z.number().int().positive(),
        title: z.string().max(500), url: z.string().url(), author: z.string().max(200),
        assignees: z.array(z.string().max(200)).max(100), labels: z.array(z.string().max(200)).max(100),
        changedLabel: z.string().max(200).optional(),
        reviewer: z.string().max(200).optional(),
      })
      .passthrough()
      .optional(),
    /** tracker kind: its own key, same reason `automationTrigger` has one on the run record —
     *  a github-shaped reader strips it instead of failing on the missing github-only fields. */
    trackerCandidate: z
      .object({
        eventId: z.string(), timestamp: z.string().datetime(), tieBreaker: z.string(),
        provider: z.enum(['jira', 'linear']), key: z.string().min(1),
        event: trackerAutomationEventSchema.optional(),
        association: trackerAssociationSchema.optional(),
        issueId: z.string().optional(),
        change: z.object({
          fromId: z.string().optional(),
          toId: z.string().optional(),
          labelId: z.string().optional(),
          labelName: z.string().optional(),
        }).optional(),
        title: z.string().max(500), url: z.string().url(), status: z.string().max(200),
        labels: z.array(z.string().max(200)).max(100),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const automationLogResultSchema = z.enum([
  'launched',
  'no-match',
  'duplicate',
  'rate-limited',
  'error',
  'baseline',
  'preview',
  // schedule kind (spec 2026-09-14)
  'manual',
  'catch-up',
  'skipped',
  'failed',
  'nothing-to-do',
  'script-ok',
]);

export const automationLogRecordSchema = z
  .object({
    seq: z.number().int().positive(),
    ts: z.string().datetime(),
    automationId: z.string().min(1),
    revision: z.number().int().positive(),
    event: z.union([automationEventSchema, trackerAutomationEventSchema]).optional(),
    result: automationLogResultSchema,
    reason: z.string().max(2_000).optional(),
    durationMs: z.number().int().nonnegative().optional(),
    receiptId: z.string().optional(),
    runId: z.string().optional(),
    /** A `skipped` round: the earlier run of this automation that was still in flight. */
    overlapRunId: z.string().optional(),
    script: automationScriptSummaryStoredSchema.optional(),
    /** A fan-out row: the project its leg or task ran in, and the item it started. */
    projectId: z.string().max(200).optional(),
    itemKey: z.string().max(200).optional(),
    githubNumber: z.number().int().positive().optional(),
    githubTitle: z.string().max(500).optional(),
    githubUrl: logUrlSchema.optional(),
    trackerKey: z.string().optional(),
    trackerTitle: z.string().max(500).optional(),
    trackerUrl: z.string().url().optional(),
    rateLimit: z
      .object({
        bucket: z.enum(['core', 'search']),
        remaining: z.number().int().nonnegative().optional(),
        resetAt: z.string().datetime().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export type AutomationEvent = z.infer<typeof automationEventSchema>;
export type AutomationDefinition = z.infer<typeof automationDefinitionSchema>;
export type AutomationRuntimeState = z.infer<typeof automationRuntimeStateSchema>;
export type AutomationReceipt = z.infer<typeof automationReceiptSchema>;
export type AutomationLogRecord = z.infer<typeof automationLogRecordSchema>;

/**
 * The two kinds, narrowed (spec 2026-09-14-automations-redesign): the poller and the GitHub
 * scheduler take a `GithubAutomationDefinition` so the poll keys are plain required fields
 * there; the schedule runner takes the other. `superRefine` above guarantees the guards hold
 * for every definition the store hands out.
 */
export type GithubAutomationDefinition = AutomationDefinition & {
  kind: 'github';
  events: AutomationEvent[];
  intervalSeconds: number;
  filters: NonNullable<AutomationDefinition['filters']>;
};
export type ScheduleAutomationDefinition = AutomationDefinition & {
  kind: 'schedule';
  schedule: AutomationSchedule;
};
/** A configured tracker history trigger; legacy snapshot definitions deliberately do not narrow. */
export type TrackerAutomationDefinition = AutomationDefinition & {
  kind: 'tracker';
  intervalSeconds: number;
  filters: NonNullable<AutomationDefinition['filters']>;
  trackerTrigger: NonNullable<AutomationDefinition['trackerTrigger']>;
};

export function isGithubAutomation(definition: AutomationDefinition): definition is GithubAutomationDefinition {
  return definition.kind === 'github'
    && Array.isArray(definition.events)
    && definition.intervalSeconds !== undefined
    && definition.filters !== undefined;
}

export function isScheduleAutomation(definition: AutomationDefinition): definition is ScheduleAutomationDefinition {
  return definition.kind === 'schedule' && definition.schedule !== undefined;
}

export function isTrackerAutomation(definition: AutomationDefinition): definition is TrackerAutomationDefinition {
  return definition.kind === 'tracker'
    && definition.intervalSeconds !== undefined
    && definition.filters !== undefined
    && definition.trackerTrigger !== undefined;
}
