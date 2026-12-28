import { trackerAccessSchema } from './tracker-operations.ts';
import { ROUTINE_FOLLOW_UPS_MAX, routineFollowUpSchema } from './routine-follow-up.ts';
import { deferredBindingSchema, queueWaitReasonSchema } from './deferred-start-state.ts';
import { z } from 'zod';
import { reasoningEffortSchema } from './agent.ts';
import { webhookAttentionRequestSchema, webhookCompletionReasonSchema } from './webhooks.ts';
import { worktreeLifecycleProjectionSchema } from './worktree-lifecycle.ts';
import { runnerSchema } from './health.ts';
import { runSubjectSchema } from './artifacts.ts';
import { runParkedSchema } from './agent-login.ts';
import { prChecksStatusSchema, referenceStatusSchema } from './github.ts';
// The chain shapes belong to the workflows family; the run record embeds one, so this file
// consumes them rather than redeclaring. One-way on purpose — see the header of `./workflows.ts`.
import { workflowDefSchema, workflowStepDefSchema } from './workflows.ts';
import { taskAskRecordSchema } from './questions.ts';
import { RUN_TAGS_MAX, runTagSchema, taskTagRefSchema } from './task-tags.ts';
import { taskStateSchema } from './task-state.ts';

/** `GET /runs` query: `full=1` keeps each run's `workflowDef` (about 1.3 MB per run), which the list omits by default. */
export const runsListQuerySchema = z.object({ full: z.enum(['1']).optional() });
export type RunsListQuery = z.infer<typeof runsListQuerySchema>;

const workflowAgentBaseSchema = z.object({
  runner: runnerSchema,
  agentProfile: z.string().optional(),
  agentProfileAddedAt: z.string().optional(),
  agentProfileIncarnation: z.uuid().optional(),
  model: z.string().optional(),
  reasoningEffort: z.string().optional(),
});
const workflowAgentOverrideSchema = z.object({
  runner: runnerSchema,
  agentProfile: z.string(),
  agentProfileAddedAt: z.string().optional(),
  agentProfileIncarnation: z.uuid().optional(),
  // Omission keeps the original step selection. Null uses the new runner's default.
  model: z.string().nullable().optional(),
  reasoningEffort: z.string().nullable().optional(),
});
const workflowAgentSwitchSchema = z.object({
  original: workflowAgentBaseSchema,
  // Each slot represents the runner pinned in the workflow, or the absence of a pin.
  overrides: z.partialRecord(z.union([runnerSchema, z.literal('unpinned')]), workflowAgentOverrideSchema),
});
export type WorkflowAgentSwitch = z.infer<typeof workflowAgentSwitchSchema>;

export const runAgentSwitchSchema = z.object({
  summary: z.string(),
  /** Apply the selected agent to the unfinished workflow's agent steps. */
  workflow: z.literal(true).optional(),
  workflowSelection: workflowAgentSwitchSchema.optional(),
  /** Run a fresh repair turn before resuming the walk at this failed check. */
  checkRepair: z.object({ checkId: z.string(), stepId: z.string() }).optional(),
  /** Fresh continuation to reconstruct if the server restarts before it launches. */
  continuationStepId: z.string().optional(),
  /** Its instruction, secrets redacted (like a step's `freshPrompt`): only a switch revived after a
   *  restart reads it and sees [REDACTED]; the live switch keeps the verbatim text in memory. */
  continuationInput: z.object({ prompt: z.string(), attachmentUrls: z.array(z.string()) }).optional(),
});

/** `GET /workspace/events` query: `slim=1` opts into the slim `run` frame (`workspaceRunEventSchema`). */
export const workspaceEventsQuerySchema = z.object({ slim: z.enum(['1']).optional() });
export type WorkspaceEventsQuery = z.infer<typeof workspaceEventsQuerySchema>;
// Same one-way direction: the dispatch family owns the `dispatch` object's shape, the run record embeds
// one. `src/runs/store.ts` imports the SAME value for its persistence twin, so the two halves of
// `contract-parity.runs.test.ts` cannot drift apart by construction.
import { dispatchIntentSchema, dispatchSchema } from './dispatch.ts';
import { trackerAssociationSchema, trackerAutomationEventSchema } from './tracker.ts';

/**
 * The RUNS family of `/api/v1` — a task's record, its lifecycle mutations, and the artifacts
 * (queued prompt stack, commits, git actions) that hang off one run.
 *
 * The record itself is persisted by `src/runs/store.ts`, so these schemas describe a shape that
 * already has a zod definition server-side; they are the WIRE half of it, and the parity guard in
 * `src/server/contract-parity.runs.test.ts` is what keeps the two from drifting.
 *
 * Two things about the mutation responses are deliberate and were measured, not assumed:
 *
 *  - every "did it work" flag is a `z.literal(true)`, not a boolean. Each of those routes answers
 *    409 (or 404) on refusal, so `false` is not a value the 200 branch can carry — the
 *    hand-written DTO's `boolean` invited a re-check the server never needs. `cancelled` is the
 *    one real boolean: `POST /runs/:id/cancel` answers 200 either way.
 *  - `POST /runs/:id/messages` answers a three-way UNION, not one object with three optional
 *    keys. The client narrows on which key is present, and the DTO's flattened shape allowed
 *    `{}` — a payload the route cannot produce.
 */

// ---- the record --------------------------------------------------------------------------

/** One authoritative PR association; optional for compatibility with older run records. */
export const runPrRefSchema = z.object({
  number: z.number().int().positive(),
  url: z.string().url().optional(),
  origin: z.enum(['created', 'marker', 'legacy', 'derived']),
  at: z.string(),
});
export type RunPrRef = z.infer<typeof runPrRefSchema>;
/** Which of a task's PR associations speaks for it, best first: one it created, then one it declared. */
/** The task's own pull request ended (merged or closed), as a GitHub read saw it. A wait that began
 *  before `at` is stale: the work landed or was dropped, so the task reads done (`deriveTaskState`). */
export const runPrEndedSchema = z.object({
  number: z.number().int().positive(),
  state: z.enum(['merged', 'closed']),
  at: z.string(),
});
export type RunPrEnded = z.infer<typeof runPrEndedSchema>;
export const RUN_PR_REF_RANK: Record<RunPrRef['origin'], number> = { created: 0, marker: 1, legacy: 2, derived: 3 };

export const runStatusSchema = z.enum([
  'queued',
  'running',
  'waiting',
  'review',
  'done',
  'failed',
  'cancelled',
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

/**
 * Sub-state of `running` (spec 2026-07-18-subagent-monitoring-status, #490): the agent ended its
 * turn still working on its own downstream work (a sub-agent, a monitored command) and said so
 * with the `CEZ:MONITORING` marker — a non-attention state, not "needs you".
 *
 * `starting`: a Continue was accepted and its session is being prepared (worktree restore,
 * dependency clone, working-tree lease) — the message is with cezar, the agent has not started.
 */
export const runActivitySchema = z.enum(['monitoring', 'starting']);
export type RunActivity = z.infer<typeof runActivitySchema>;

export const stepStatusSchema = z.enum([
  'pending',
  'running',
  'waiting',
  'review',
  'done',
  'failed',
  'cancelled',
  'skipped',
]);
export type StepStatus = z.infer<typeof stepStatusSchema>;

const usageCounterSchema = z.number().finite().nonnegative();

/** Effective grants captured at launch, including nested/synthetic steps. Optional on old records. */
export const stepToolPolicySchema = z.object({
  allowedTools: z.array(z.string()),
  bashAllowlist: z.array(z.string()).optional(),
  enforceReadOnly: z.boolean().optional(),
});
export type StepToolPolicy = z.infer<typeof stepToolPolicySchema>;

/** One model's share of a step's turns, as the agent reported it (`turn.completed.models`). */
export const modelUsageSchema = z.object({
  model: z.string(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  costUsd: z.number().optional(),
});
export type ModelUsage = z.infer<typeof modelUsageSchema>;

/** One step of a run's chain. */
export const stepStateSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['agent', 'check']),
  status: stepStatusSchema,
  iterations: z.number(),
  /** Consumed onFail retries (#1300); absent on older run records. */
  retriesUsed: z.number().int().nonnegative().optional(),
  tokensUsed: z.number(),
  inputTokens: usageCounterSchema.optional(),
  outputTokens: usageCounterSchema.optional(),
  cacheReadTokens: usageCounterSchema.optional(),
  cacheCreationTokens: usageCounterSchema.optional(),
  usageInvocationsStarted: usageCounterSchema.optional(),
  usageInvocationsObserved: usageCounterSchema.optional(),
  usageTurnsStarted: usageCounterSchema.optional(),
  usageTurnsRecorded: usageCounterSchema.optional(),
  usageInvocationEpoch: usageCounterSchema.optional(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
  /** Latest agent session reference. A projected value is an opaque UI id. */
  sessionId: z.string().optional(),
  sessionIdProjected: z.literal(true).optional(),
  /** Backend that owns `sessionId`; absent on records written before backend affinity. */
  backend: runnerSchema.optional(),
  /** Reasoning level selected when this agent step started. Absent means the native default. */
  reasoningEffort: reasoningEffortSchema.optional(),
  /** Agent account (spec 2026-07-29-agent-profiles) that owns `sessionId` — `default`, or a
   *  stored profile id. The two are a PAIR: a session id only resolves inside the config dir
   *  that created it, so resume and Continue read this rather than the project's current
   *  selection. Absent on records written before accounts existed. */
  profileId: z.string().optional(),
  /** A queued Continue that dropped the old session when the selected account was replaced. */
  startNewSession: z.literal(true).optional(),
  /** A Continue opened in a new session with no prior conversation; absent otherwise. */
  freshContext: z.literal(true).optional(),
  /** A queued fresh Continue's instruction until its session opens. */
  freshPrompt: z.string().optional(),
  toolPolicy: stepToolPolicySchema.optional(),
  /** Canonical provider/model identity resolved for this step; absent for auto-model steps and
   *  records written before per-step attribution existed. */
  modelIdentity: z.string().optional(),
  /** Raw model this turn was spawned with ('' = deliberately auto); absent on older records. */
  model: z.string().optional(),
  /** The model the agent reported actually running (latest main one) — what "auto" or an alias
   *  resolved to. Absent when the backend never reports it and on older records. */
  actualModel: z.string().optional(),
  /** Every model this step's turns used, first-seen order, with shares when the backend
   *  reports them (claude's `modelUsage`). Absent when unreported. */
  modelsUsed: z.array(modelUsageSchema).optional(),
  costUsd: z.number().optional(),
});
export type StepState = z.infer<typeof stepStateSchema>;

/** Aggregate diff numbers of a run's worktree vs its base (#389). */
export const diffStatSchema = z.object({
  adds: z.number(),
  dels: z.number(),
  files: z.number(),
  /** Additive since #751, and present ONLY when true: the numbers were measured against a
   *  branch the agent checked out into the task's worktree, as the run found it, because the
   *  worktree's HEAD had been repointed off the task's own branch (every review/QA run does
   *  this) and the merge-base anchor would otherwise have reported that branch's entire diff
   *  as this task's. Absent on every normal run and on every record written before #751 — a
   *  consumer that ignores it sees exactly the old shape. */
  repointed: z.boolean().optional(),
});
export type DiffStat = z.infer<typeof diffStatSchema>;

/** One prompt message stacked onto a run while it waits for a free agent slot (#472). */
export const queuedMessageSchema = z.object({
  id: z.string(),
  text: z.string(),
  /** `/api/v1/runs/:id/images/…` URLs — attachments are persisted, never inlined. Images and
   *  files share this one list; read `isImageAttachmentName` on the file name to tell them apart. */
  images: z.array(z.string()).optional(),
  createdAt: z.string(),
});
export type QueuedMessage = z.infer<typeof queuedMessageSchema>;

/** A message sent while the agent was busy, held until its turn ends. A preview only: the
 *  attachments themselves are never on the record. */
export const deferredMessageSchema = z.object({
  id: z.string(),
  text: z.string(),
  imageCount: z.number().int().min(0),
  createdAt: z.string(),
});
export type DeferredMessage = z.infer<typeof deferredMessageSchema>;

/** One aggregated sample of a run's live process tree (`src/core/process-usage.ts`). */
export const processUsageSchema = z.object({
  /** Sum of `%cpu` across the tree — can exceed 100 on multi-core work. */
  cpuPct: z.number(),
  rssBytes: z.number(),
  procCount: z.number(),
});
export type ProcessUsage = z.infer<typeof processUsageSchema>;

/** Live session gauges for the run header (context fill, plan usage windows), the latest
 *  reading the agent reported. Claude only today; absent on every other run. */
export const runLiveUsageSchema = z.object({
  contextTokens: usageCounterSchema.optional(),
  contextWindow: usageCounterSchema.optional(),
  limits: z
    .array(z.object({ window: z.string(), utilization: z.number(), resetsAt: z.string() }))
    .optional(),
  at: z.string(),
});
export type RunLiveUsage = z.infer<typeof runLiveUsageSchema>;

export const runStartedByManagerSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Launch goal identity for the brief. The rules remain in the goal store. */
  goal: z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), createdAt: z.string() }).optional(),
});

/**
 * The stored run record, as `runs.json` holds it (`src/runs/store.ts`).
 *
 * `archived` is required although the store schema defaults it: a default fills on PARSE, so the
 * key is always present in what the server hands out. Everything else optional here is optional
 * there — these are additive fields, and an absent one means "this run predates it".
 */
export const runRecordSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Display title (#389): auto-derived from the first agent turn, or the user's inline edit
   *  (`PATCH /runs/:id` sets it together with `title`). Show `titleSummary ?? title`. */
  titleSummary: z.string().optional(),
  /** Refreshed on every turn-end; absent until the first turn ends (and on worktree-less runs). */
  diffStat: diffStatSchema.optional(),
  workflow: z.string(),
  task: z.string(),
  /** Prompt messages stacked onto the run while it waited for a free agent slot (#472). Folded
   *  into the prompt at dequeue — never delivered as their own turns. Absent on pre-#472 runs. */
  queuedMessages: z.array(queuedMessageSchema).optional(),
  /** Messages held for the running turn to end, oldest first. Absent when there are none. */
  deferredMessages: z.array(deferredMessageSchema).optional(),
  /** URLs of the attachments on the initial task prompt (#image-display) — images and, since
   *  #950, files. One list, one numbering space; branch on `isImageAttachmentName`. */
  taskImages: z.array(z.string()).optional(),
  model: z.string().optional(),
  /** Per-run Codex reasoning level. Absent means the App Server's native default. */
  reasoningEffort: reasoningEffortSchema.optional(),
  /** Normalized provider/model identity used for attribution and reproducible replay. */
  modelIdentity: z.string().optional(),
  /** The latest main model any step reported actually running; absent until one does. */
  actualModel: z.string().optional(),
  /** Every model the run's steps reported, first-seen order (a model switch keeps the earlier). */
  modelsUsed: z.array(z.string()).optional(),
  runner: runnerSchema.optional(),
  /** The composer's per-task agent account (spec 2026-07-29-agent-profiles), applying to steps
   *  on `runner`. Absent = the run follows the project's own selection. */
  agentProfile: z.string().optional(),
  /** Creation timestamp of the explicitly selected or admitted registry account. */
  agentProfileAddedAt: z.string().optional(),
  /** Registry enrollment of a managed API-key account. */
  agentProfileIncarnation: z.uuid().optional(),
  /** Older startup fallback records only bound the account ID. */
  requireAgentProfile: z.literal(true).optional(),
  /** The user chose this task's account by hand: the queue never moves it off a limited account. */
  accountPinnedByUser: z.literal(true).optional(),
  /** Task tags: id plus a display snapshot (spec 2026-11-23-task-tags D4). Omitted, never `[]`,
   *  when the run has none. */
  tags: z.array(runTagSchema).max(RUN_TAGS_MAX).optional(),
  /** Set while the run waits on an expired agent login (spec 2026-11-18-inline-account-reconnect). */
  parked: runParkedSchema.optional(),
  /** Enabled policy captured at task creation; manual Continue does not refresh it. */
  fallbackPolicy: z.object({
    enabled: z.boolean(),
    candidates: z.array(z.object({ provider: z.string(), profileId: z.string(), model: z.string().optional() })).max(10),
    revision: z.number().int().nonnegative(),
    incarnation: z.string().nullable(),
    revocation: z.string().nullable(),
    /** `manager`: the starting manager's allowed task accounts, whose settings are the consent. */
    source: z.literal('manager').optional(),
    /** The manager whose current list a `manager` policy is checked against at fallback time. */
    managerId: z.string().optional(),
    routed: z.boolean().optional(),
    modelExplicit: z.boolean().optional(),
  }).optional(),
  /** Echo of the extra system prompt the run used (POST override or config default). */
  systemPrompt: z.string().optional(),
  /** false when the run deliberately disabled follow-up todo generation. Absent means enabled. */
  generateFollowups: z.boolean().optional(),
  /** Autonomous mode (#autonomous): the run never parks at `waiting` or the terminal `review`
   *  gate. Absent = falsy = not autonomous. */
  autonomous: z.boolean().optional(),
  /** Autonomy was switched off mid-run: the agent's next prompt says so once. */
  autonomyOffNotice: z.boolean().optional(),
  /** Launch-time cezar child-creation grant. Absent on old runs; ordinary tasks stay default-on. */
  dispatchAuthorized: z.boolean().optional(),
  /**
   * Provenance for a task a project GitHub automation launched (#694). Absent on every ordinary
   * run, which is what makes it additive — the cockpit shows the "from automation" link only when
   * it is there.
   *
   * `event` is a plain string rather than `automationEventSchema`: it is the event NAME the
   * launching definition matched, recorded on the run for the audit trail, and `src/runs/store.ts`
   * persists it as free text so an older cezar can still read a record written by a newer one.
   */
  automation: z
    .object({
      automationId: z.string(),
      automationRevision: z.number(),
      receiptId: z.string(),
      event: z.string(),
      githubUrl: z.string(),
    })
    .optional(),
  /** Account/workflow confirmed for a composer-scheduled start (#1340); checked at launch. */
  deferredBinding: deferredBindingSchema.optional(),
  queueWaitReason: queueWaitReasonSchema.optional(),
  /** Set when the user Continued this run from a settled state (review, done, failed,
   *  cancelled): it resumes old work, so it no longer holds its automation's schedule. */
  continuedFromSettledAt: z.string().optional(),
  /**
   * Provenance for a task a SCHEDULED automation launched (spec 2026-09-14-automations-redesign
   * § Data Model). A separate optional key rather than a loosened `automation`: `runs.json` is
   * parsed as one array, so a downgraded cezar meeting a record without `githubUrl` would drop
   * every run — whereas an unknown key it simply strips.
   */
  automationTrigger: z
    .object({
      automationId: z.string(),
      automationRevision: z.number(),
      receiptId: z.string(),
      trigger: z.enum(['schedule', 'catch-up', 'manual']),
      /** The scheduled wall-time instant (UTC ISO); for `manual`, the launch time. */
      occurrenceAt: z.string(),
    })
    .optional(),
  /**
   * Provenance for a task a tracker (Jira/Linear) automation launched — its own key for the same
   * downgrade reason as `automationTrigger`. The store has always persisted and served it; it is
   * described here so the cockpit can tell an automation's task from a person's (the Tasks
   * tables' origin filter) without reaching past the type. No secret rides on it.
   */
  automationTracker: z
    .object({
      automationId: z.string(),
      automationRevision: z.number(),
      receiptId: z.string(),
      provider: z.enum(['jira', 'linear']),
      association: trackerAssociationSchema.optional(),
      eventId: z.string().optional(),
      event: trackerAutomationEventSchema.optional(),
      timestamp: z.string().optional(),
      change: z
        .object({
          fromId: z.string().optional(),
          toId: z.string().optional(),
          labelId: z.string().optional(),
          labelName: z.string().optional(),
        })
        .optional(),
      issueId: z.string().optional(),
      access: trackerAccessSchema.optional(),
      key: z.string(),
      url: z.string(),
    })
    .optional(),
  /**
   * This run's place in a dispatch tree (spec `.ai/specs/2026-09-10-dispatch.md`): its root,
   * its parent, its budget, its report. Absent on a plain task, which behaves exactly as it
   * always has.
   */
  dispatch: dispatchSchema.optional(),
  /** What this run assessed (spec 2026-10-22-html-artifacts-and-impact, Q10). Absent on every
   *  ordinary task. */
  subject: runSubjectSchema.optional(),
  status: runStatusSchema,
  attentionRequest: webhookAttentionRequestSchema.optional(),
  completionReason: webhookCompletionReasonSchema.optional(),
  routineFollowUps: z.array(routineFollowUpSchema).max(ROUTINE_FOLLOW_UPS_MAX).optional(),
  /** The run's `CEZ:ASK` questions, newest last, at most `TASK_ASKS_MAX` (Questions inbox spec). */
  asks: z.array(taskAskRecordSchema).optional(),
  /** Notes for the next Continue: a question the user skipped while the session was closed. */
  askNotes: z.array(z.string()).optional(),
  /** `monitoring` while `status === 'running'` and the agent is working on downstream work.
   *  Absent on old runs; cleared on resume/end. */
  activity: runActivitySchema.optional(),
  /** Exact ISO-8601 deadline for the next automatic monitoring check. */
  monitoringWakeAt: z.string().optional(),
  /** The current live monitoring epoch exhausted its 40 automatic checks. */
  monitoringWakeCapReached: z.boolean().optional(),
  /** Exact ISO-8601 instant this run resumes itself after a provider usage limit stopped it
   *  (spec 2026-08-03-auto-resume-after-usage-limit). Present only on a `failed` run with a
   *  pending automatic resume — its absence is what "no resume is scheduled" looks like. */
  autoResumeAt: z.string().optional(),
  /** Consecutive automatic resumes since the last human turn, against the safety cap. */
  autoResumeAttempts: z.number().optional(),
  /** Automatic retries after a low-disk refusal, against their cap. */
  lowDiskRetries: z.number().optional(),
  /** Accounts this run exhausted before a fallback moved it on; each holds its queue until its reset. */
  usageLimitHolds: z.array(z.object({ account: z.string().min(1), until: z.string().datetime() })).max(20).optional(),
  /** The unattended fallback episode: provider:account keys already tried and the reserved successor step. */
  fallbackEpisode: z.object({
    /** Selecting a successor, before a continuation is reserved. Run status is queued. */
    pending: z.boolean().optional(),
    attempted: z.array(z.string()).max(20),
    current: z.object({ key: z.string(), stepId: z.string() }).optional(),
    done: z.boolean().optional(),
  }).optional(),
  /** What the pending resume waits out: a usage limit's reset, or a transient provider failure's
   *  retry backoff. Absent on records written before it existed — read as `usage_limit`. */
  autoResumeReason: z.enum(['usage_limit', 'transient']).optional(),
  /** The resumed session observed the usage window open; its account hold is released (#2525). */
  autoResumeWindowOpen: z.boolean().optional(),
  /** ISO-8601 instant the run's session ended (inactivity, a crash, a restart) while a `CEZ:ASK`
   *  question was still unanswered. Present only on a `failed` run; the cockpit keeps such a run
   *  under "needs you" until the answer reopens it. Absent on records written before it existed. */
  awaitingAnswerSince: z.string().optional(),
  /** ISO-8601 instant the inactivity timer closed the session (spec 2026-11-04-idle-closed-attention-state).
   *  On a `waiting` run: housekeeping, no live process, and a message reopens it. On a `failed` run
   *  (older records, dispatched children): it settled the run, and the cockpit shows a quiet "idle". */
  idleClosedAt: z.string().optional(),
  /** ISO-8601 instant cezar settled an idle park `done` on its own: read-only, its PR ended, or quiet
   *  for 7 days with no open question. Housekeeping, not news; present only on a `done` run. */
  quietSettledAt: z.string().optional(),
  /** ISO-8601 instant the agent last finished a turn inside a session. */
  lastTurnAt: z.string().optional(),
  /** ISO-8601 instant the stall watchdog restarted the run on its own; cleared by the next completed turn. */
  stalledAt: z.string().optional(),
  /** The `waitingSince` of the park a manager took: its report queued a follow-up turn, so the park
   *  is off (`isOffPark`). A later park has a newer `waitingSince` and needs the user again. */
  parkReportedAt: z.string().optional(),
  /** The manager that started the task (spec 2026-10-31-managers). */
  startedByManager: runStartedByManagerSchema.optional(),
  /** Why a `cancelled` run was stopped, and who stopped it, when the canceller said so. */
  cancelReason: z.string().optional(),
  cancelledBy: z.string().optional(),
  agentSwitch: runAgentSwitchSchema.optional(),
  /** ISO-8601 instant the current wait on the user began. Kept past the session while
   *  `awaitingAnswerSince` holds the same question open; a manager's attention key is built on it. */
  waitingSince: z.string().optional(),
  /** A run a `checkout: 'pr-head'` automation launched on a pull request's head (spec
   *  2026-10-06-agentic-e2e-checks Phase 3): the fetched head it tested. Absent on every other run. */
  prHead: z
    .object({
      number: z.number(),
      repo: z.string(),
      headRepo: z.string(),
      headRef: z.string(),
      headSha: z.string(),
      baseRef: z.string(),
      ref: z.string(),
    })
    .optional(),
  /** The PR head came from a fork: its check steps run without the project's or workspace's secrets. */
  untrustedHead: z.boolean().optional(),
  createdAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  tokensUsed: z.number(),
  inputTokens: usageCounterSchema.optional(),
  outputTokens: usageCounterSchema.optional(),
  cacheReadTokens: usageCounterSchema.optional(),
  cacheCreationTokens: usageCounterSchema.optional(),
  costUsd: z.number().optional(),
  liveUsage: runLiveUsageSchema.optional(),
  pullRequestUrl: z.string().optional(),
  /** The PR this task is ABOUT (#407) — auto-discovered from conversation references. Display
   *  tier only: `pullRequestUrl` (the PR this task CREATED) wins, and the action gates ignore it. */
  referencedPullRequestUrl: z.string().optional(),
  /** The PR/issue number this task is ABOUT (task auto-naming spec) — display tier only. */
  prNumber: z.number().optional(),
  prRefs: z.array(runPrRefSchema).max(8).optional(),
  prEnded: runPrEndedSchema.optional(),
  issueNumber: z.number().optional(),
  /** Server-side provenance: referenced-issue discovery currently owns `issueNumber`. */
  referencedIssueNumberSeeded: z.boolean().optional(),
  /** 'user' = renamed via PATCH, never auto-overwritten; 'marker' = agent-declared via
   *  CEZ:TITLE (spec 2026-07-18-task-ref-markers); 'auto' = namer-owned. */
  titleOrigin: z.enum(['user', 'auto', 'marker']).optional(),
  /** The live title refresh already fired; the title no longer follows the conversation. */
  titleSettled: z.boolean().optional(),
  /** References the agent declared via CEZ:PR/CEZ:ISSUE markers — authoritative over the namer
   *  for the matching kind. */
  markerRefs: z.object({ pr: z.number().optional(), issue: z.number().optional() }).optional(),
  /** The referenced tier's working set (distinct PR URLs spotted, capped server-side). */
  referencedPrCandidates: z.array(z.string()).optional(),
  /** The issue this task is ABOUT (spec 2026-07-21-report-ref-discovery). Display-only. */
  referencedIssueUrl: z.string().optional(),
  /** The referenced-issue working set, persisted like `referencedPrCandidates`. Capped. */
  referencedIssueCandidates: z.array(z.string()).optional(),
  /** Explicit execution policy. `false` means the run intentionally uses the repo root;
   *  absent on older runs and for the default isolated-worktree mode. */
  worktree: z.literal(false).optional(),
  /** Absent for in-place runs and after an isolated worktree is removed. */
  worktreePath: z.string().optional(),
  worktreeLifecycle: worktreeLifecycleProjectionSchema.optional(),
  branch: z.string().optional(),
  /** An in-place run that switched the repo checkout to `branch` before it started. */
  inPlaceBranch: z.literal(true).optional(),
  /** In-place but a read-only Ask task (spec 2026-10-20-trunk-based-projects): no lease, no
   *  writes, no landing. */
  readOnly: z.literal(true).optional(),
  /** With `readOnly`: a manager's read-only task, which the backend enforces too — no write
   *  tools, no `gh` login, no private MCP, or the run refuses to start (spec 2026-10-31-managers). */
  enforceReadOnly: z.literal(true).optional(),
  /** The last auto-land of an in-place run (spec 2026-10-20-trunk-based-projects). */
  landing: z
    .object({
      status: z.enum(['landed', 'nothing', 'failed']),
      at: z.string(),
      branch: z.string().optional(),
      sha: z.string().optional(),
      pushed: z.boolean().optional(),
      files: z.array(z.string()).optional(),
      stage: z.string().optional(),
      error: z.string().optional(),
    })
    .optional(),
  /** Stable baseline for session git views: a worktree's fork ref, or an in-place run's starting commit. */
  baseBranch: z.string().optional(),
  /** Set when count-based retention (#483) reclaimed the worktree DIRECTORY (the branch is
   *  kept): the dir is gone but recoverable. */
  worktreeReclaimedAt: z.string().optional(),
  /** Why an ended task's worktree was kept rather than auto-removed (uncommitted or unpushed work). */
  worktreeKeptReason: z.enum(['uncommitted', 'unpushed']).optional(),
  /** Leftover processes stopped while the task had no turn running; cleared once the agent is told. */
  stoppedProcesses: z.object({
    at: z.string(),
    processes: z.array(z.object({ command: z.string(), cwd: z.string().optional() })),
  }).optional(),
  /** Parallel variants (spec 010): runs sharing a groupId are one group. */
  groupId: z.string().optional(),
  /** Variant letter within the group — 'A' | 'B' | 'C'. */
  variant: z.string().optional(),
  peakRssBytes: z.number().optional(),
  peakProcCount: z.number().optional(),
  archived: z.boolean(),
  archivedAt: z.string().optional(),
  /** Pinned to the top of this project's task list (#935) — the `Pinned` group above
   *  `Needs you`. Optional, unlike `archived`: absent IS "not pinned", which is what every
   *  record written before this carries, and the store never writes `false`. Archiving
   *  clears it, because archiving is how a user resigns from a task. */
  pinned: z.boolean().optional(),
  /** When the pin was set. Deliberately WRITE-ONLY today, like the `archivedAt` above it:
   *  ordering inside `Pinned` uses the ordinary status/recency rules, so nothing reads this
   *  yet. It is here because a field on a protected surface is far cheaper to add now than to
   *  add later — "pinned oldest first" and "unpin what you pinned a month ago" both need it,
   *  and neither can be reconstructed after the fact. */
  pinnedAt: z.string().optional(),
  /** "Run First": when this queued run was promoted to the front of its queue. Present only
   *  while `status === 'queued'`; the newest promotion starts first, before every unpromoted
   *  queued run. Never bypasses a parallel cap. */
  promotedAt: z.string().optional(),
  /** Read receipt (#unread-done-items): ISO time the cockpit last opened this run's
   *  thread. A finished (`done`/`failed`) run reads as *unread* until seen since it
   *  finished — see `isUnread()` in the cockpit's `lib/read-state.ts`. Absent on old
   *  runs, on any run not yet opened, and on one deliberately put back to unread via
   *  `POST /runs/:id/unread` (#775) — all three count as unread. */
  seenAt: z.string().optional(),
  /** Highest event `seq` handed out for this run (ephemeral frames included). Absent on older runs. */
  lastSeq: z.number().int().nonnegative().optional(),
  currentStepId: z.string().optional(),
  error: z.string().optional(),
  steps: z.array(stepStateSchema),
  /**
   * The persisted workflow definition, so a `queued` run survives a restart — including the ad-hoc
   * "(planned)" chains that exist nowhere else.
   *
   * The definition schema and NOT `z.record(z.string(), z.unknown())`: this key comes off the wire,
   * so its values are whatever `JSON.parse` can produce and nothing else. `unknown` was wider than
   * the server can serialize, and it made the route type unrepresentable here — hono maps `unknown`
   * to its own `JSONValue`, whose index signature admits `object | symbol | undefined`. The fix was
   * at the source: `src/runs/store.ts` persists a typed `workflowDefSchema` now, so the route's own
   * type is this shape and the two-way check in `src/server/contract-parity.runs.test.ts` covers it
   * like every other key.
   */
  workflowDef: workflowDefSchema.optional(),
  /** A graph workflow's walk so far: loop counters and the edges taken, in order
   *  (`<node>.<port>-><target>`). Absent on v1 runs. */
  graphState: z
    .object({
      loops: z.record(z.string(), z.number()),
      taken: z.array(z.string()),
      /** The node being run (where a restart resumes); absent once the walk ended. */
      cursor: z.string().optional(),
      outputs: z.record(z.string(), z.record(z.string(), z.union([z.string(), z.number()]))).optional(),
    })
    .optional(),
});
export type RunRecord = z.infer<typeof runRecordSchema>;

/** The PR coordinates persisted by impact runs, head automations and the review workflow. */
export function reviewRunPrPin(run: Pick<RunRecord, 'workflow' | 'graphState' | 'subject' | 'prHead'>) {
  const pinned = run.subject?.kind === 'pr' ? run.subject : run.prHead;
  const checkout = run.workflow === 'review-pr' ? run.graphState?.outputs?.checkout : undefined;
  const number = Number(checkout?.number);
  if (typeof checkout?.head === 'string' && /^[a-f0-9]{40}$/i.test(checkout.head) && Number.isSafeInteger(number) && number > 0) {
    if (!pinned) return { number, headSha: checkout.head };
    // Continue can review a newer export of the same PR while the original workflow
    // subject and worktree keep their launch-time pins.
    if (pinned.number === number && typeof checkout.reviewedPrUrl === 'string') {
      return { ...pinned, headSha: checkout.head };
    }
  }
  return pinned;
}

/**
 * What `GET /runs` and `GET /runs/:id` answer: the stored record plus the live `usage` sample the
 * server attaches on the way out (`withUsage`). Absent for finished runs and wherever `ps` yields
 * nothing — never persisted, and never attached by the mutation routes.
 */
export const apiRunSchema = runRecordSchema.extend({
  usage: processUsageSchema.optional(),
});
export type ApiRun = z.infer<typeof apiRunSchema>;

// ---- the cross-project index --------------------------------------------------------------

/**
 * One run in the WORKSPACE-level index (`GET /api/v1/workspace/runs-index`) — the ⌘K palette's
 * "find a task in any project" list, and the global Tasks page's rows.
 *
 * Deliberately a separate, slim shape rather than `ApiRun`. The index answers for every
 * registered project at once, and `runRecordSchema` carries `steps[]` and `workflowDef` — a fat
 * record whose cost is fine per project and absurd multiplied by the registry. These are exactly
 * the fields a palette row renders: `runTitle`'s three (`title`, `titleSummary`, `titleOrigin`),
 * `deriveAttention`'s `AttentionInput`, `isUnread`'s `ReadStateInput`, and the timestamps
 * `shortAge` reads. Adding a field here is cheap; adding the whole record is what this exists to
 * avoid — but note that widening either of those two `Pick`s means widening this too, or the
 * palette's cross-project rows silently answer differently from every other surface.
 *
 * `projectId` is the join key, NOT the project name: the registry is already on the client and is
 * authoritative for display names, and duplicating one here would let a renamed project show two
 * different labels in one palette.
 */
export const runIndexEntrySchema = z.object({
  worktreeLifecycle: worktreeLifecycleProjectionSchema.optional(),
  /** The registered project this run belongs to. Joins against `GET /projects`. */
  projectId: z.string(),
  id: z.string(),
  title: z.string(),
  titleSummary: z.string().optional(),
  titleOrigin: z.enum(['user', 'auto', 'marker']).optional(),
  status: runStatusSchema,
  /** Derived 7-state user-facing task status (`deriveTaskState`); closed after inactivity is not a failure. */
  taskState: taskStateSchema.optional(),
  activity: runActivitySchema.optional(),
  createdAt: z.string(),
  finishedAt: z.string().optional(),
  /** With `status`/`finishedAt`/`archived`, the four inputs `isUnread` reads — what lets the
   *  palette lead with "finished while you weren't looking" across every project, not just the
   *  one you happen to be standing in. */
  seenAt: z.string().optional(),
  /** Always present, like `RunRecord.archived`: absent would read as "not archived", and the
   *  unread rule treats archiving as a stronger "done with this" than reading. */
  archived: z.boolean(),
  /** A run parked by a provider usage limit is `failed` on the record with a resume booked
   *  (spec 2026-08-03-auto-resume-after-usage-limit). Both `deriveAttention` and `isUnread` read
   *  it, so without it here a cross-project row would show a red "failed" dot and land in
   *  Recently finished for work that is simply waiting for its appointment. */
  autoResumeAt: z.string().optional(),
  /** A `failed` run whose session closed on an unanswered `CEZ:ASK` — `deriveAttention` reads it,
   *  so a cross-project row says "needs you" like every other surface rather than "failed". */
  awaitingAnswerSince: z.string().optional(),
  /** The inactivity timer closed the run's session: housekeeping on `waiting`, a quiet "idle" on legacy `failed`. */
  idleClosedAt: z.string().optional(),
  /** The run waits on an expired agent login, so a cross-project row can say "needs sign-in"
   *  (spec 2026-11-18-inline-account-reconnect). */
  parked: runParkedSchema.optional(),
  /** Set only while the current park is the one a manager took (`isOffPark`). */
  parkReportedAt: z.string().optional(),
  /** The workflow the run executes — the global Tasks page shows it in a column and groups by
   *  it. Always present on the record (`RunRecord.workflow`), so required here; the display
   *  refinement `workflowLabel` applies needs `steps[]`, which this row deliberately omits, so
   *  a `(planned)` chain reads as itself here rather than as its first agent's name. */
  workflow: z.string(),
  /** Task tags, so the global page and the palette filter without the fat record (spec
   *  2026-11-23-task-tags). */
  tags: z.array(runTagSchema).max(RUN_TAGS_MAX).optional(),
  /** The task's branch, when it has one — a column on the global page, and the one field that
   *  makes a cross-project row identifiable at a glance without opening it. */
  branch: z.string().optional(),
  /** Lines changed, for a manager's session card (spec 2026-10-31-managers). */
  diffStat: diffStatSchema.optional(),
  /** The run's place in a dispatch tree (spec 2026-09-10-dispatch): the two keys the global
   *  page needs to nest a child under its parent, and the child's `kind` so a row can say
   *  `review` or `implement` next to its title. Absent on a plain task. */
  dispatch: dispatchSchema.pick({ rootRunId: true, parentRunId: true, kind: true }).optional(),
  /** The automation that launched this run — GitHub, scheduled or tracker, whichever provenance
   *  key the record carries. Absent on a task a person (or a dispatching task) started; the
   *  global page's origin filter reads it, and a dispatched child inherits its root's answer
   *  there through `dispatch.rootRunId` rather than through a copy here. */
  automationId: z.string().optional(),
  /** When the agent actually started, as opposed to when the task was created. Feeds
   *  `lastActivityAt` when no step is newer. */
  startedAt: z.string().optional(),
  /** When the run last moved — its newest step start/finish, else its own times. The index is
   *  sorted on it; the slim row carries no steps, so the cockpit cannot derive it itself. */
  lastActivityAt: z.string(),
  /**
   * The eight fields `taskReference()` (`web/src/lib/tasks-table.ts`) reads to decide a task's PR
   * or issue chip. Carried verbatim rather than pre-resolved into a `{kind, number, url}` on the
   * server, because the rule that picks between them is subtle (#407, #526: a run that REVIEWED
   * a PR must not claim it as its own, an issue-subject run must not adopt an incidental
   * transcript PR) and it already exists, tested, on the client. Resolving it a second time
   * server-side would be a second rule, and the two would drift.
   *
   * Both `referenced*Candidates` lists ride along as EVIDENCE — never as links. They are what
   * prove a bare `issueNumber` (#819) or `prNumber` (#854) belongs to another repository, which
   * is what lets the cockpit refuse to rebuild it as a local `…/issues/N` or `…/pull/N` link.
   * Leave either off and this row is the one surface that cannot run its half of the check — the
   * global page would keep painting the 404 chip every other surface suppresses, which is exactly
   * the drift carrying the inputs verbatim prevents. They arrive together for the same reason the
   * guard does: one half of a rule is how the two halves drift.
   *
   * Eight scalars is still the slim row this schema exists to keep: `steps[]` and `workflowDef`,
   * the expensive half, stay off it.
   */
  pullRequestUrl: z.string().optional(),
  referencedPullRequestUrl: z.string().optional(),
  referencedPrCandidates: z.array(z.string()).optional(),
  prNumber: z.number().optional(),
  prRefs: z.array(runPrRefSchema).max(8).optional(),
  /** `deriveTaskState` reads it: an ended PR settles an older wait. */
  prEnded: runPrEndedSchema.optional(),
  issueNumber: z.number().optional(),
  referencedIssueUrl: z.string().optional(),
  referencedIssueCandidates: z.array(z.string()).optional(),
  markerRefs: z.object({ pr: z.number().optional(), issue: z.number().optional() }).optional(),
  /** What the run has cost so far. Absent means nothing was recorded, which is NOT `$0` — the
   *  cockpit prints an em dash rather than claiming a measurement that never happened. */
  costUsd: z.number().optional(),
  /** The requested model and the one the agent reported running — the row's hover line. */
  model: z.string().optional(),
  actualModel: z.string().optional(),
  /** Agent runner/backend (`claude`, `codex`, etc.) when recorded on the run. */
  runner: runnerSchema.optional(),
  /** Agent account profile id (`default` or stored profile id) when recorded on the run. */
  agentProfile: z.string().optional(),
  /** Human-readable agent account name resolved from workspace agent profiles, when known. */
  agentProfileName: z.string().optional(),
  /** Goal linked to this run (or its dispatch root) via goal `taskRefs`. */
  goal: z.object({
    id: z.string(),
    title: z.string(),
    color: z.string().optional(),
  }).optional(),
  /** Workspace (manager) owning this run's goal, following the run, or covering its project. */
  workspace: z.object({
    id: z.string(),
    name: z.string(),
  }).optional(),
  /** The persisted high-water marks a FINISHED run leaves behind. `usage` below stops existing
   *  the moment the process tree does, so without these a finished row could say nothing at all
   *  about what it took to run. */
  peakRssBytes: z.number().optional(),
  peakProcCount: z.number().optional(),
  /**
   * The live CPU/RSS sample of this run's process tree, attached on the way out exactly as
   * `GET /runs` attaches it (`withUsage`) — never persisted.
   *
   * It can ride a WORKSPACE-level answer because the sampler is process-wide: one cezar process
   * runs every project's agents, so `currentUsage(runId)` knows about a run whatever project it
   * belongs to. That is what lets a cross-project table show live usage without opening one
   * event stream per project (it could not — the run stream is project-scoped).
   */
  usage: processUsageSchema.optional(),
  /** The step a running task is on, so a slim row can say "Running checks" (phone Tasks tab,
   *  spec 2026-12-04-phone-bottom-nav). Absent when no step runs and on older servers. */
  currentStep: z.object({
    name: z.string(),
    kind: z.enum(['agent', 'check']),
    /** 1-based position in the workflow, out of `total`. */
    index: z.number().int().positive(),
    total: z.number().int().positive(),
  }).optional(),
});
export type RunIndexEntry = z.infer<typeof runIndexEntrySchema>;

const workspaceRunEventOmitted = {
  task: true,
  systemPrompt: true,
  queuedMessages: true,
  deferredMessages: true,
  steps: true,
  workflowDef: true,
} as const;

/**
 * The record keys the workspace stream's `run` frame leaves out: the prompt text and the step
 * and workflow structure. Only the task thread reads them, and it receives the whole record on
 * its own per-run stream (`GET /runs/:id/events` → `run`). A consumer patching a cached record
 * from this frame keeps its own copies of these keys rather than dropping them.
 */
export const WORKSPACE_RUN_EVENT_OMITTED_KEYS = Object.keys(workspaceRunEventOmitted) as Array<
  keyof typeof workspaceRunEventOmitted
>;

/**
 * The `run` frame on `GET /api/v1/workspace/events`: the stored record minus
 * `WORKSPACE_RUN_EVENT_OMITTED_KEYS`, stamped with the owning `project`. Every other record key
 * rides it, so a list row patched from it answers as a `GET /runs` row does. It is not a strict
 * superset of `runIndexEntrySchema`: that row also carries the live `usage` sample, which this
 * frame never has (`withUsage` attaches it to route answers only).
 */
export const workspaceRunEventSchema = runRecordSchema.omit(workspaceRunEventOmitted).extend({
  project: z.string(),
});
export type WorkspaceRunEvent = z.infer<typeof workspaceRunEventSchema>;

/**
 * `GET /workspace/runs-index`.
 *
 * `truncated` is not decoration: the index caps each project's contribution, and a capped list
 * that says nothing reads as "your task is not here" when the honest answer is "not in the
 * newest N". Naming the projects that hit the cap is what lets a consumer say so.
 */
/**
 * Everything the SERVER already knew about the references its rows carry, per project — the
 * statuses that would otherwise cost a second round trip a beat after the table paints.
 *
 * Read from cache only: this never asks the forge, so a cold entry is simply absent and
 * `GET /github/ref-status` stays the route that actually goes and looks. That makes it free, and
 * being free is what lets it be a superset — the server looks up every number a run mentions
 * rather than re-deriving which one the cockpit will display (#407, #526 live client-side, and
 * duplicating that rule is how the two would drift).
 */
export const referenceStatusesByProjectSchema = z.record(
  z.string(),
  z.object({
    prs: z.record(z.number(), referenceStatusSchema),
    issues: z.record(z.number(), referenceStatusSchema),
    /** Cached CI check rollup per PR (`passing` / `failing` / `pending`), read alongside PR status. */
    prChecks: z.record(z.number(), prChecksStatusSchema).optional(),
  }),
);

export const runsIndexTabSchema = z.enum(['all', 'needs', 'running', 'queued', 'failed', 'code']);
export type RunsIndexTab = z.infer<typeof runsIndexTabSchema>;

export const runsIndexQuerySchema = z.object({
  /** Opt into uncapped cursor-paged mode with per-tab counts. Implicit when any other param is set. */
  paged: z.enum(['1']).optional(),
  /** Max top-level rows per page (1..200, default 40). */
  limit: z.string().regex(/^[1-9]\d*$/).optional(),
  /** Cursor from previous page's `nextCursor`: `<isoTimestamp>,<projectId>/<runId>`. */
  before: z.string().max(256).optional(),
  /** Active tab filter. */
  state: runsIndexTabSchema.optional(),
  /** Comma-separated goal IDs (`none` matches tasks not in any goal). */
  goal: z.string().max(2000).optional(),
  /** Comma-separated project IDs. */
  project: z.string().max(2000).optional(),
  /** Comma-separated workspace (manager) IDs. Omit for all workspaces. */
  workspace: z.string().max(2000).optional(),
  /** Search query across title, goal, project, branch, and `#PR`. */
  q: z.string().max(500).optional(),
  /** Include archived runs (`1`) or exclude them (`0`, default in paged mode). */
  archived: z.enum(['0', '1']).optional(),
  /** `counts`: tab counts only, no rows and no per-row labels. */
  view: z.enum(['counts']).optional(),
  /** One All tasks refresh's id: every page asked with it is cut from one scan (short-lived). */
  snapshot: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
});
export type RunsIndexQuery = z.infer<typeof runsIndexQuerySchema>;

export const runsIndexCountsSchema = z.object({
  all: z.number().int().nonnegative(),
  needs: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  code: z.number().int().nonnegative(),
});
export type RunsIndexCounts = z.infer<typeof runsIndexCountsSchema>;

export const runsIndexResponseSchema = z.object({
  /** Newest first, across every registered project. Archived runs are included — `GET /runs`
   *  carries them for the project you are standing in, and a finder that dropped them elsewhere
   *  would make a task vanish the moment you left its project. */
  runs: z.array(runIndexEntrySchema),
  /** Additive: absent statuses mean "nothing warm", never "nothing to show". */
  referenceStatuses: referenceStatusesByProjectSchema,
  /** The per-project cap that produced this list (0 when uncapped in paged mode). */
  perProjectLimit: z.number(),
  /** Ids of the projects that had more runs than the cap allowed. */
  truncated: z.array(z.string()),
  /** Workspace-wide task slots: held now and the `maxParallel` cap, so a queued row can say
   *  "(4 of 4 busy)". Absent when the server has no shared semaphore. */
  slots: z.object({ busy: z.number().int().nonnegative(), total: z.number().int().nonnegative() }).optional(),
  /** Per-tab counts across the full matching set (before paging). `all` counts rows (dispatch
   *  trees); the state tabs count tasks, dispatched children included. Present in paged mode. */
  counts: runsIndexCountsSchema.optional(),
  /** Cursor to pass as `before` for the next page of older rows, or `null` when exhausted. */
  nextCursor: z.string().nullable().optional(),
  /** True when more rows exist after this page. */
  hasMore: z.boolean().optional(),
});
export type RunsIndexResponse = z.infer<typeof runsIndexResponseSchema>;

// ---- mutation responses ------------------------------------------------------------------

/**
 * `POST /runs` (201) — one record for ×1, a group for ×2/×3.
 *
 * The ×1 branch is the STORED record, not `ApiRun`: `startRun` answers before any `ps` sample
 * exists, so the create route never runs a record through `withUsage`.
 */
export const createRunResponseSchema = z.union([
  runRecordSchema,
  z.object({ runs: z.array(runRecordSchema) }),
]);
export type CreateRunResponse = z.infer<typeof createRunResponseSchema>;

/** `POST /runs/:id/cancel` body, optional: why it was stopped and who stopped it, kept on the run. */
export const cancelRunInputSchema = z.object({
  /** The removed checklist item-removal tool's scoped cancel: answers 410 for one release (spec 2026-12-17). */
  onlyRun: z.literal(true).optional(),
  reason: z.string().trim().min(1).max(2000).optional(),
  cancelledBy: z.string().trim().min(1).max(200).optional(),
});
export type CancelRunInput = z.infer<typeof cancelRunInputSchema>;

/** `POST /runs/:id/cancel` — genuinely a boolean: an already-settled run answers 200 + `false`. */
export const cancelResponseSchema = z.object({ cancelled: z.boolean() });
export type CancelResponse = z.infer<typeof cancelResponseSchema>;

/**
 * `DELETE /runs/:id/auto-resume` (spec 2026-08-03-auto-resume-after-usage-limit) — the per-task
 * off switch for a pending usage-limit resume, next to the workspace-wide setting.
 *
 * `z.literal(true)`, not a boolean, and that IS the shape: the route is idempotent, so a run with
 * nothing pending answers 200 as well — "this task will not resume itself" is equally true either
 * way. Only an unknown run refuses, with 404.
 */
export const cancelAutoResumeResponseSchema = z.object({ cancelled: z.literal(true) });
export type CancelAutoResumeResponse = z.infer<typeof cancelAutoResumeResponseSchema>;

/** `POST /runs/archive-finished` — how many runs the sweep archived. */
export const archiveFinishedResponseSchema = z.object({ archived: z.number() });
export type ArchiveFinishedResponse = z.infer<typeof archiveFinishedResponseSchema>;

/** `POST /runs/bulk-{cancel,archive,delete}` body: the selected task ids, deduplicated server-side. */
export const bulkRunsInputSchema = z.object({
  ids: z.array(z.string().min(1).max(200)).min(1).max(1000),
});
export type BulkRunsInput = z.infer<typeof bulkRunsInputSchema>;

/** One id's outcome: `skipped` covers unknown ids and tasks the action does not apply to. */
export const bulkRunResultSchema = z.object({
  id: z.string(),
  status: z.enum(['ok', 'skipped', 'error']),
  reason: z.string().optional(),
});
export type BulkRunResult = z.infer<typeof bulkRunResultSchema>;

/** `POST /runs/bulk-{cancel,archive,delete}` — one result per requested id, in request order. */
export const bulkRunsResponseSchema = z.object({ results: z.array(bulkRunResultSchema) });
export type BulkRunsResponse = z.infer<typeof bulkRunsResponseSchema>;

/** `POST /runs/read-all` — how many unread finished runs the sweep marked read. */
export const markAllReadResponseSchema = z.object({ read: z.number() });
export type MarkAllReadResponse = z.infer<typeof markAllReadResponseSchema>;

/** `DELETE /runs/:id` — an active run is a 409 and an unknown one a 404, so this only ever
 *  reports success. */
export const deleteRunResponseSchema = z.object({ deleted: z.literal(true) });
export type DeleteRunResponse = z.infer<typeof deleteRunResponseSchema>;

/** `POST /runs/:id/finish` — "no open session" is a 409. */
export const finishResponseSchema = z.object({ finished: z.literal(true) });
export type FinishResponse = z.infer<typeof finishResponseSchema>;

/** `POST /runs/:id/start-now` — start a queued run over the parallel cap; not queued, or its account
 *  held by a usage limit, is a 409. */
export const startNowResponseSchema = z.object({ started: z.literal(true) });
export type StartNowResponse = z.infer<typeof startNowResponseSchema>;

/** `POST /runs/:id/land` — an in-place task's Commit to the base branch (spec
 *  2026-10-20-trunk-based-projects). Every outcome is a 200 carrying a human `message`. */
export const landResponseSchema = z.object({
  outcome: z.enum(['landed', 'nothing', 'failed', 'busy', 'unavailable']),
  message: z.string(),
  sha: z.string().optional(),
  pushed: z.boolean().optional(),
});
export type LandResponse = z.infer<typeof landResponseSchema>;

/** `POST /runs/:id/continue` — a refusal to reopen is a 409 carrying the engine's reason. */
export const continueResponseSchema = z.object({ continued: z.literal(true) });
export type ContinueResponse = z.infer<typeof continueResponseSchema>;

/**
 * `POST /runs/:id/pr` (201, spec 009) — the draft PR's URL; `dryRun` marks the CEZ_DRY_RUN fake
 * (no push, no gh). Failure is a 409 whose `ApiError` carries the `manual` merge command instead.
 *
 * `dryRun` is REQUIRED: `createDraftPr`'s success outcome always sets it (`forge/types.ts`), so
 * the key is always on the wire. The hand-written DTO had it optional.
 */
export const createPrResponseSchema = z.object({
  url: z.string(),
  dryRun: z.boolean(),
  /** The branch already had an open PR; publishing pushed the new commits to it. */
  updated: z.literal(true).optional(),
});
export type CreatePrResponse = z.infer<typeof createPrResponseSchema>;

/** `POST /runs/:id/pr/adopt` — record the PR the agent opened from this task's branch, found on
 *  the forge by its head. `found: false` when there is none (or gh cannot say). */
export const adoptPrResponseSchema = z.discriminatedUnion('found', [
  z.object({ found: z.literal(true), url: z.string() }),
  z.object({ found: z.literal(false) }),
]);
export type AdoptPrResponse = z.infer<typeof adoptPrResponseSchema>;

/**
 * `POST /runs/:id/messages` — one of three shapes (#472), by how far the run has got:
 * `delivered` (a live session took it), `queued` (still waiting for a slot, so it was stacked
 * onto the prompt and the stored entry rides along), `deferred` (mid-spawn or between sessions,
 * so it was buffered: it arrives as a follow-up turn once a session opens, else as a Continue once
 * the run settles). Anything else is a 409.
 *
 * A union, not one object of optional flags: exactly one of the three keys is ever present, and
 * the flattened DTO shape admitted `{}`. Pre-#472 clients only ever saw `delivered`.
 */
export const messageResponseSchema = z.union([
  z.object({ delivered: z.literal(true) }),
  z.object({ queued: z.literal(true), message: queuedMessageSchema }),
  z.object({ deferred: z.literal(true) }),
]);
export type MessageResponse = z.infer<typeof messageResponseSchema>;

/** `PATCH /runs/:id/queued-messages/:msgId` (#472) — the replaced entry. */
export const editQueuedMessageResponseSchema = z.object({ message: queuedMessageSchema });
export type EditQueuedMessageResponse = z.infer<typeof editQueuedMessageResponseSchema>;

/** `DELETE /runs/:id/queued-messages/:msgId` (#472) — `409 run already started` otherwise. */
export const removeQueuedMessageResponseSchema = z.object({ removed: z.literal(true) });
export type RemoveQueuedMessageResponse = z.infer<typeof removeQueuedMessageResponseSchema>;

/**
 * `POST /runs/:id/open-in-cli` — a terminal was spawned with `command` running in it. With no
 * terminal emulator the server answers 409 and the `ApiError` carries the full `cd … && <command>`
 * for the clipboard fallback.
 */
export const openInCliResponseSchema = z.object({
  opened: z.literal(true),
  command: z.string(),
});
export type OpenInCliResponse = z.infer<typeof openInCliResponseSchema>;

/** `POST /runs/:id/remove-worktree` — per-row delete in the worktrees panel (#483). */
export const removeWorktreeResponseSchema = z.object({ removed: z.literal(true) });
export type RemoveWorktreeResponse = z.infer<typeof removeWorktreeResponseSchema>;

/** `POST /runs/:id/git/commit` — `git add -A && git commit` in the run's worktree. */
export const gitCommitResponseSchema = z.object({
  committed: z.literal(true),
  sha: z.string(),
});
export type GitCommitResponse = z.infer<typeof gitCommitResponseSchema>;

/** `POST /runs/:id/git/push` — push the worktree's branch, setting upstream if it has none. */
export const gitPushResponseSchema = z.object({
  pushed: z.literal(true),
  branch: z.string(),
  remote: z.string(),
  upstreamSet: z.boolean(),
});
export type GitPushResponse = z.infer<typeof gitPushResponseSchema>;

/** `GET /runs/:id/git/status` — what the run's worktree holds that has not left it yet: files
 *  `git add -A` would commit, and commits its upstream has not seen. `unpushed` is null while the
 *  branch has no upstream (never pushed) — "not pushed at all" is a different answer from "0".
 *  `behind` counts the other direction: what the base has that the branch lacks. */
export const gitStatusResponseSchema = z.object({
  uncommitted: z.number(),
  unpushed: z.number().nullable(),
  /** Commits on the task's base branch (as last fetched) the branch does not have; null when the
   *  base cannot be resolved (none recorded, a raw sha, or a ref the repo lacks). */
  behind: z.number().nullable(),
  /** Commits the branch has that same base lacks — what a PR would propose; null alike. */
  ahead: z.number().nullable(),
  /** The remote whose `<remote>/<base>` those counts read (the resolved PR target, #1383); absent
   *  when they read a local branch. A land pushes here so `ahead` can reach 0. */
  baseRemote: z.string().optional(),
  /** Present with `baseRemote`: whether the local base branch tracks that remote — where
   *  `landInPlace` pushes. A worktree land is offered only when the two agree. */
  baseTracked: z.boolean().optional(),
});
export type GitStatusResponse = z.infer<typeof gitStatusResponseSchema>;

/** A commit a run made on its worktree branch. */
export const runCommitSchema = z.object({
  sha: z.string(),
  subject: z.string(),
  author: z.string(),
  /** Relative time ("3 hours ago") — git's `%cr`. */
  when: z.string(),
});
export type RunCommit = z.infer<typeof runCommitSchema>;

/** `GET /runs/:id/commits` — `<base>..HEAD` on the worktree branch, newest first. */
export const runCommitsResponseSchema = z.object({ commits: z.array(runCommitSchema) });
export type RunCommitsResponse = z.infer<typeof runCommitsResponseSchema>;

// ---- parallel variants (spec 010) ----------------------------------------------------------
//
// `/groups/:groupId/*` is the RUN family seen sideways: a group is the runs sharing a `groupId`,
// and the pick answers a whole run record. So these live here rather than with the workflows,
// which keeps `./workflows.ts` free of any edge back into this file (see its header).

/**
 * One variant column of the compare view.
 *
 * CAREFUL: `diffStat` here is the raw `git diff --stat` TEXT the server runs in the variant's
 * worktree — a different thing from the numeric `RunRecord.diffStat`. `''` when the worktree
 * is gone.
 */
export const groupVariantSchema = z.object({
  id: z.string(),
  /** 'A' | 'B' | 'C' in practice; `'?'` for a record that lost its letter. */
  variant: z.string(),
  title: z.string(),
  status: runStatusSchema,
  archived: z.boolean(),
  tokensUsed: z.number(),
  inputTokens: usageCounterSchema.optional(),
  outputTokens: usageCounterSchema.optional(),
  costUsd: z.number().optional(),
  diffStat: z.string(),
  /** First lines of the handoff journal's "## Progress log" section, as markdown. */
  handoffExcerpt: z.string(),
});
export type GroupVariant = z.infer<typeof groupVariantSchema>;

/** `GET /groups/:groupId` — every run sharing a groupId, side by side. */
export const groupResponseSchema = z.object({
  groupId: z.string(),
  runs: z.array(groupVariantSchema),
});
export type GroupResponse = z.infer<typeof groupResponseSchema>;

/**
 * `POST /groups/:groupId/pick` — the winner (parked at `review` when it has a diff); the losers
 * were cancelled if alive, archived, and their worktrees + branches removed.
 *
 * `winner` is OPTIONAL because that is what the wire says: `store.getRun(id)` can miss, and
 * `JSON.stringify` drops a key whose value is `undefined`. The handler spreads the key in
 * conditionally (`server.ts`, the `/groups/:groupId/pick` route) so its own type says the same
 * thing — the two-way check in `contract-parity.workflows.test.ts` is what pins that.
 */
export const pickVariantResponseSchema = z.object({
  winner: runRecordSchema.optional(),
});
export type PickVariantResponse = z.infer<typeof pickVariantResponseSchema>;

// ---- request bodies ----------------------------------------------------------------------
//
// Request types are `z.input`, not `z.infer`: a caller writes what the schema ACCEPTS, and the
// defaults/transforms below (`text`, `images`, `systemPrompt`) mean the parsed output is not the
// same shape. `z.infer` here would demand keys the server fills in for you.

/** The media type of an attachment cezar does not interpret — any file outside the list below. */
export const BINARY_ATTACHMENT_MEDIA_TYPE = 'application/octet-stream';

/**
 * Non-image attachment types the composer may send (#950). Deliberately an allowlist and
 * deliberately short: cezar serves these files back from the cockpit's own origin, so every entry
 * here is one more thing that must be safe to hand a browser. `image/*` stays a regex — narrowing
 * what the route has always accepted would be the breaking half of this change.
 *
 * `text/x-markdown` is the spelling some browsers still report for a `.md`.
 *
 * `application/octet-stream` is every other file — an archive, a spreadsheet (telemetry 48850f4a:
 * a `.zip` was refused). It reaches the agent as a path only and is served back as a download.
 */
export const FILE_ATTACHMENT_MEDIA_TYPES = [
  'text/plain',
  'text/markdown',
  'text/x-markdown',
  'application/pdf',
  BINARY_ATTACHMENT_MEDIA_TYPE,
] as const;

/** Does this media type travel as an inline image block the model can look at? */
export function isImageMediaType(mediaType: string): boolean {
  return /^image\//.test(mediaType);
}

/** Is this something the composer may attach at all — an image, or one of the file types above? */
export function isAttachmentMediaType(mediaType: string): boolean {
  return (
    isImageMediaType(mediaType) ||
    (FILE_ATTACHMENT_MEDIA_TYPES as readonly string[]).includes(mediaType)
  );
}

/**
 * The on-disk extension for an attachment, derived from its media type ALONE — the user's own
 * filename never reaches the wire, and therefore never reaches a path. `img` is the pre-existing
 * catch-all for an image type cezar does not name (an SVG, a BMP), kept so those files land where
 * they always did.
 */
export function attachmentExtension(mediaType: string): string {
  return /png/.test(mediaType) ? 'png'
    : /jpe?g/.test(mediaType) ? 'jpg'
    : /webp/.test(mediaType) ? 'webp'
    : /gif/.test(mediaType) ? 'gif'
    : mediaType === 'application/pdf' ? 'pdf'
    : mediaType === 'text/plain' ? 'txt'
    : mediaType === 'text/markdown' || mediaType === 'text/x-markdown' ? 'md'
    : mediaType === BINARY_ATTACHMENT_MEDIA_TYPE ? 'bin'
    : 'img';
}

/**
 * The run-folder extension for an attachment: `attachmentExtension`, except that a binary file
 * keeps its own extension when `sanitizeAttachmentName` let its name keep one — so the agent is
 * handed `pasted-2.zip`, not an opaque `pasted-2.bin`. `name` must already be sanitized.
 */
export function storedAttachmentExtension(mediaType: string, name?: string): string {
  const canonical = attachmentExtension(mediaType);
  if (mediaType !== BINARY_ATTACHMENT_MEDIA_TYPE || !name) return canonical;
  const ext = name.includes('.') ? (name.split('.').pop()?.toLowerCase() ?? '') : '';
  return BINARY_NAME_EXTENSIONS.includes(ext) ? ext : canonical;
}

/** Extensions `attachmentExtension` produces for an inline image. */
const IMAGE_ATTACHMENT_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'img']);

/**
 * Does a persisted attachment name (`pasted-3.pdf`, `screenshot-1.png`) refer to an image?
 *
 * The one predicate every reader branches on — the engine deciding whether to re-encode a file as
 * an image block, and the cockpit deciding between a thumbnail and a named chip. Branch on the
 * NAME, never on the list an entry came from: images and files share one list and one numbering
 * space on disk, and that is what keeps the orphan sweep, the restart re-read and the per-stack
 * cap on a single code path.
 */
export function isImageAttachmentName(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase();
  return ext !== undefined && IMAGE_ATTACHMENT_EXTENSIONS.has(ext);
}

/**
 * Extensions a name may keep for a given media type, beyond the canonical one
 * `attachmentExtension` produces. `.log` is here because it is the case the composer went out of
 * its way to accept (a log the browser types as `text/plain`), and renaming `server.log` to
 * `server.log.txt` in the library would throw away the only thing the user recognises it by.
 * `.jpeg` is here for the same reason (#960's first caller to exercise this for images): the
 * canonical spelling `attachmentExtension` picks for `image/jpeg` is `jpg`, but `photo.jpeg` is at
 * least as common a name to arrive with, and renaming it to `photo.jpeg.jpg` would be the exact
 * double-extension the canonical-extension rule exists to avoid, not enforce.
 */
/** Extensions a binary attachment keeps: data formats only. A script or executable (`.sh`,
 *  `.exe`) and an image or text spelling — which readers would take for an inline image or a
 *  text file — gain `.bin` instead. */
const BINARY_NAME_EXTENSIONS: readonly string[] = [
  'zip', 'gz', 'tgz', 'tar', 'bz2', 'tbz2', 'xz', 'txz', 'zst', '7z', 'rar',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'epub', 'pages', 'numbers', 'key',
  'sqlite', 'sqlite3', 'db', 'parquet', 'avro', 'xlsb', 'xlsm',
  'mp3', 'wav', 'ogg', 'flac', 'm4a', 'mp4', 'mov', 'webm', 'mkv', 'avi',
  'psd', 'ai', 'sketch', 'fig', 'xd', 'eps', 'ttf', 'otf', 'woff', 'woff2',
  'har', 'pcap', 'dmp', 'heapsnapshot', 'cpuprofile', 'bin',
];

const ALLOWED_NAME_EXTENSIONS: Record<string, readonly string[]> = {
  [BINARY_ATTACHMENT_MEDIA_TYPE]: BINARY_NAME_EXTENSIONS,
  'application/pdf': ['pdf'],
  'text/plain': ['txt', 'text', 'log'],
  'text/markdown': ['md', 'markdown'],
  'text/x-markdown': ['md', 'markdown'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/tiff': ['tif', 'tiff'],
};

/** Real spellings of an image subtype `attachmentExtension` does not name individually. A closed
 *  set rather than `mediaType.split('/')[1]`: `isImageMediaType` is the bare regex `/^image\//`,
 *  so the subtype is a string the CLIENT chose, and accepting it wholesale would let
 *  `image/sh` + `deploy.sh` keep `.sh` — the extension pin this function exists to apply. */
const IMAGE_SUBTYPE_SPELLINGS = new Set(['svg', 'bmp', 'tiff', 'tif', 'avif', 'heic', 'heif', 'apng']);

/** Longest stem the library will keep, in code POINTS and in UTF-8 bytes — `truncateToBounds`
 *  applies both in one pass. Filesystems bound the entry in BYTES (255 on ext4/APFS/NTFS), and a
 *  character bound alone is not one: 100 emoji are 400 bytes, and the write would fail with
 *  `ENAMETOOLONG`. That failure is caught and degrades to no library entry, so the cost of getting
 *  this wrong is silent absence rather than a crash — which is exactly why it is bounded here
 *  instead. Both bounds leave room for the extension and the `-2`/`-99` collision suffix. */
const MAX_ATTACHMENT_NAME_STEM = 100;
const MAX_ATTACHMENT_NAME_STEM_BYTES = 180;

/** Stems Windows reserves for devices regardless of the extension that follows (`CON.txt` is the
 *  console, not a file). Matched case-insensitively, because the reservation is too. */
const WINDOWS_DEVICE_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** UTF-8 width of one code point. Computed rather than measured: this package is Node-free AND
 *  DOM-free by construction (`lib: ["ES2022"]`, `types: []` in its tsconfig), so neither `Buffer`
 *  nor `TextEncoder` is in scope here — and that guard is load-bearing, because the module is
 *  bundled into a browser and imported by the Node service. */
function utf8Width(codePoint: number): number {
  return codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
}

/**
 * Truncate to BOTH bounds at once, always on a code-POINT boundary. `for…of` yields whole code
 * points, so a surrogate pair is never cut in half into a lone surrogate.
 *
 * The two bounds are applied in the same pass deliberately. Doing the character bound first with
 * `String.prototype.slice` would count UTF-16 code UNITS, which is exactly the cut this loop
 * exists to avoid: `'a'.repeat(97) + '😀😀'` sliced at 100 units ends on half of the second
 * emoji, and the byte pass would then faithfully preserve the half. Node writes a lone surrogate
 * to the filesystem as `U+FFFD`, so the cost is a library entry ending in `�` — cheap, and
 * cheaper still to not produce.
 */
function truncateToBounds(value: string, maxChars: number, maxBytes: number): string {
  let out = '';
  let bytes = 0;
  let chars = 0;
  for (const char of value) {
    bytes += utf8Width(char.codePointAt(0) ?? 0);
    chars += 1;
    if (bytes > maxBytes || chars > maxChars) return out;
    out += char;
  }
  return out;
}

/**
 * Turn the filename a browser reported into one that is safe to use as a path segment, or `null`
 * when nothing usable survives.
 *
 * This is the load-bearing half of the attachment library (#929): the whole feature is "write a
 * file under a name an untrusted client gave us", so the name is stripped to a bare segment —
 * directory separators, `..`, control characters and the characters Windows refuses all go — and
 * then the EXTENSION is pinned to the media type the schema already validated. That last part is
 * the one that matters: without it a `text/plain` upload named `install.sh` would land as an
 * executable-looking file inside the user's project, having passed a media-type allowlist that
 * believed it was screening for exactly that.
 *
 * The user's own extension is kept when it is a spelling of the validated type
 * (`notes.markdown`, `server.log`); anything else keeps the stem and gains the canonical
 * extension, so `install.sh` becomes `install.sh.txt` — still recognisable, no longer a lie.
 */
export function sanitizeAttachmentName(name: string, mediaType: string): string | null {
  // Basename on both separator conventions: the client is a browser on an unknown OS, and a
  // Windows `C:\Users\me\notes.md` must not survive as a nested path.
  const base = name.split(/[/\\]/).pop() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f\u200e-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[<>:"|?*]/g, '-')
    .replace(/\s+/g, ' ')
    // Leading dots would make the copy a hidden file (and `.`/`..` a path operation).
    .replace(/^\.+/, '')
    .trim();
  if (cleaned === '') return null;

  const canonical = attachmentExtension(mediaType);
  // `img` is `attachmentExtension`'s catch-all for an image subtype it does not name individually
  // (SVG, BMP, TIFF...) — not a real extension to enforce. Without this, a name that already
  // carries a legitimate spelling of that subtype (`diagram.svg`) would get `img` appended on top
  // of the real one instead of validated (`diagram.svg.img`), so the subtype itself is accepted
  // here as an additional spelling — still tied to the media type the schema already validated,
  // not to whatever extension the name happened to have.
  //
  // `isImageMediaType` is the bare regex `/^image\//`, so everything after `image/` is a string the
  // client chose, not a validated value — a character class here would let `{mediaType:'image/sh',
  // name:'deploy.sh'}` keep the `.sh` extension. A closed set of real image subtype spellings keeps
  // the pin applying to anything else.
  const subtypeExt = canonical === 'img' ? mediaType.split('/')[1]?.split('+')[0]?.toLowerCase() : undefined;
  const allowed =
    ALLOWED_NAME_EXTENSIONS[mediaType] ??
    (subtypeExt && IMAGE_SUBTYPE_SPELLINGS.has(subtypeExt) ? [canonical, subtypeExt] : [canonical]);
  const dot = cleaned.lastIndexOf('.');
  const ext = dot > 0 ? cleaned.slice(dot + 1).toLowerCase() : '';
  const keepsExtension = allowed.includes(ext);
  const rawStem = keepsExtension ? cleaned.slice(0, dot) : cleaned;
  const truncated = truncateToBounds(rawStem, MAX_ATTACHMENT_NAME_STEM, MAX_ATTACHMENT_NAME_STEM_BYTES);
  // Truncation can expose dots and spaces that Windows refuses at the end of a stem.
  let end = truncated.length;
  while (end > 0 && (truncated[end - 1] === '.' || truncated[end - 1] === ' ')) end -= 1;
  const stem = truncated.slice(0, end).trim();
  if (stem === '') return null;
  // The last Windows filename rule, and the only one that is not about characters: these stems
  // name DEVICES whatever extension follows, so `CON.txt` is the console rather than a file and a
  // write to it would go somewhere no one can read back. The write is best-effort and would
  // degrade quietly, which is exactly why it is worth the one line here.
  const safeStem = WINDOWS_DEVICE_NAMES.test(stem) ? `${stem}-` : stem;
  return `${safeStem}.${keepsExtension ? ext : canonical}`;
}

/**
 * One inline attachment, base64 — ~5 MB each once decoded; a request carries an
 * `attachmentListSchema` of them.
 *
 * An image rides along as a block the model can view; a file (#950) is written to the run's
 * attachment folder and reaches the agent as a PATH only, which is the form its file tools want,
 * the only form that survives the codex/opencode backends (they drop image blocks before the
 * model sees them), and the one that keeps a multi-megabyte PDF out of the prompt bounds.
 *
 * `name` is the user's own filename, additive and optional (#929). It never names the file in the
 * RUN folder — that keeps its `pasted-<n>.<ext>` numbering, which several readers depend on — it
 * is what the per-project attachment library files the copy under, and it is bounded here only
 * loosely because `sanitizeAttachmentName` is what actually decides whether it may touch a path.
 * A client that omits it behaves exactly as it did before this key existed.
 */
export const attachmentInputSchema = z.object({
  mediaType: z.string().refine(isAttachmentMediaType, {
    message: 'unsupported attachment type — send other files as application/octet-stream',
  }),
  data: z.string().min(1, 'attachment is empty — there is nothing to upload').max(7_000_000),
  name: z.string().max(255).optional(),
});
export type AttachmentInput = z.input<typeof attachmentInputSchema>;

/** A STAGED attachment (`POST /workspace/uploads`): the bytes crossed the wire when the user
 *  attached the file, so a message names them instead of carrying them again. `name` overrides the
 *  name it was staged under. */
export const UPLOAD_ID_RE = /^[a-f0-9]{24}$/;
export const attachmentRefSchema = z
  .object({
    uploadId: z.string().regex(UPLOAD_ID_RE, 'invalid upload id'),
    name: z.string().max(255).optional(),
  })
  .strict();
export type AttachmentRef = z.input<typeof attachmentRefSchema>;

/** One entry of a message's `images` list: the bytes inline, or a reference to a staged upload. */
export const attachmentEntrySchema = z.union([attachmentInputSchema, attachmentRefSchema]);
export type AttachmentEntry = z.input<typeof attachmentEntrySchema>;

/** The refusal for a reference whose upload is gone (pruned, or staged on another machine). The
 *  composer matches it to re-stage and resend once, so keep the wording stable. */
export const ATTACHMENT_UPLOAD_MISSING = 'attachment upload expired — attach the file again';

/** The refusal for a message whose IMAGES, staged or inline, exceed `MAX_ATTACHMENTS_TOTAL_BASE64`:
 *  images reach the provider inline in one turn, so staging lifts the body limit but not this one.
 *  Files reach the agent as paths and never count. */
export const ATTACHMENT_IMAGES_TOO_LARGE = 'attachments too large — 20 MB of images in total per message';

/** Attachments per message. Staged uploads keep the bytes out of the request, so the count is a
 *  sanity bound rather than a size proxy (telemetry 7054e5f2: a fifth screenshot was refused). */
export const MAX_ATTACHMENTS_PER_MESSAGE = 20;

/** Base64 characters across one message's INLINE attachments — the old 4 × ~7 MB ceiling, so a
 *  body still fits the server's 32 MiB global limit. References do not count. */
export const MAX_ATTACHMENTS_TOTAL_BASE64 = 28_000_000;

/** One message's attachments: bounded by count, and the inline ones by total size. */
export const attachmentListSchema = z
  .array(attachmentEntrySchema)
  .max(MAX_ATTACHMENTS_PER_MESSAGE)
  .refine(
    (list) => list.reduce((n, a) => n + ('data' in a ? a.data.length : 0), 0) <= MAX_ATTACHMENTS_TOTAL_BASE64,
    { message: 'attachments too large — 20 MB in total per message' },
  );

/** `POST /workspace/uploads` — stage one attachment; the answer is what a message references. */
export const stagedUploadSchema = z.object({
  uploadId: z.string(),
  mediaType: z.string(),
  bytes: z.number(),
});
export type StagedUpload = z.infer<typeof stagedUploadSchema>;

export const uploadIdParamSchema = z.object({
  uploadId: z.string().regex(UPLOAD_ID_RE, 'invalid upload id'),
});

export const deleteUploadResponseSchema = z.object({ deleted: z.literal(true) });
export type DeleteUploadResponse = z.infer<typeof deleteUploadResponseSchema>;

/** @deprecated Attachments are no longer images only — use `attachmentInputSchema`. Kept because
 *  the `images` key it validates is the wire contract and did not change name. */
export const imageInputSchema = attachmentInputSchema;
export type ImageInput = AttachmentInput;

/**
 * The KEYS of `POST /runs`' body, before the XOR refinement that `createRunInputSchema` adds.
 *
 * Split out for one reason: `./automations.ts` builds an automation's task on top of this shape
 * (a task IS a run-creation body minus the three keys an automation supplies itself), and zod
 * refuses `.omit()` on a schema that carries refinements. Validate with `createRunInputSchema`
 * below — this half accepts a body naming both `workflow` and `steps`, which the server does not.
 */
/** What `git check-ref-format --branch` refuses, minus the rules that need a repo: option-like,
 *  `..`, `@{`, control/space/`~^:?*[\\`, `//`, a `.`/`.lock` component suffix, a trailing `/` or `.`. */
export function isValidGitRefName(name: string): boolean {
  if (name === '' || name === '@' || name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\//.test(name)) return false;
  return name.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}
const gitRefNameSchema = z
  .string()
  .max(200, 'must be at most 200 characters')
  .refine(isValidGitRefName, 'must be a valid git branch name');

export const createRunInputBaseSchema = z
  .object({
    workflow: z.string().min(1).optional(),
    /** An inline chain (spec 008 — an approved plan runs as an ad-hoc workflow, never written to
     *  a file). The catalog's own step shape, not a copy of it. */
    steps: z.array(workflowStepDefSchema).min(1).max(8).optional(),
    /** May be empty when `images` carries the task — `createRunInputSchema` requires one. */
    task: z.string().max(100_000, 'must be at most 100000 characters'),
    model: z.string().optional(),
    reasoningEffort: reasoningEffortSchema.optional(),
    runner: runnerSchema.optional(),
    /** Agent account for this task (spec 2026-07-29-agent-profiles). Omit to follow the
     *  project's own selection; an id that no longer exists is a 400, not a silent default. */
    agentProfile: z.string().max(64).optional(),
    /** Task tags (spec 2026-11-23-task-tags): resolved before the run is created, so a bad ref is a
     *  400 and nothing starts. Every ×N variant gets the same tags. */
    tags: z.array(taskTagRefSchema).max(RUN_TAGS_MAX).optional(),
    /** 1–3. Above 1 the response is `{ runs }` rather than a single record. */
    variants: z.number().int().min(1).max(3).optional(),
    /** false → run in the repo working tree instead of an isolated worktree (read-only skills).
     *  Omit for the default. Ignored server-side when variants > 1. */
    worktree: z.boolean().optional(),
    /** With `worktree: false`: switch the repo checkout to a branch before the agent starts — a
     *  new one forked from the configured base, or `branch` when it already exists. */
    newBranch: z.boolean().optional(),
    /** The branch `newBranch` creates; omit for the namer's answer, else `cez/<id8>`. */
    branch: z.string().trim().min(1).max(200).optional(),
    /** true → a read-only Ask task (spec 2026-10-20-trunk-based-projects): runs in the repo
     *  checkout with read-only tools, takes no lease and never lands. */
    readOnly: z.boolean().optional(),
    /** With `readOnly: true`: enforce it on the backend as well, refusing a backend that cannot.
     *  A manager sets it; the cockpit's Ask does not (spec 2026-10-31-managers). */
    enforceReadOnly: z.boolean().optional(),
    /** true → autonomous run: never parks at "waiting"; auto-continues until done. */
    autonomous: z.boolean().optional(),
    /** false → keep the handoff journal but do not expose or request a follow-up todos file.
     *  Omit for the default (enabled); a server with the capability off pins it to false. */
    generateFollowups: z.boolean().optional(),
    /** Per-run system-prompt override (R2 2.3) — programmatic callers only. Wins over the
     *  config.json default; whitespace-only degrades to absent. */
    systemPrompt: z
      .string()
      .trim()
      .max(20_000, 'must be at most 20000 characters')
      .optional()
      .transform((s) => (s ? s : undefined)),
    /** Fork this one task from this branch instead of the project's configured `baseBranch`
     *  (#2660). A local or base-remote branch name (`cez/<id8>` of another task included); the
     *  server resolves it, fetching first, and an unresolvable name is a 400 — never a silent
     *  fallback. Needs a worktree (not with `worktree: false` or `readOnly`). */
    baseBranch: gitRefNameSchema.optional(),
    /** Attachments pasted into the new-task form — screenshots, and since #950 PDF/TXT/MD files
     *  too; delivered with the first agent step. The key keeps its name: the wire contract widened
     *  in place rather than growing a second list. */
    images: attachmentListSchema.optional(),
    /** The inbox entry this task came from (#374). Best-effort bookkeeping: an unknown or
     *  already-started id never fails the run. For ×2/×3 the FIRST variant is recorded. */
    todoId: z.string().min(1).max(200, 'must be at most 200 characters').optional(),
    /** The composer's Dispatch toggle (spec 2026-09-10-dispatch): start this task as the root of
     *  a dispatch tree, with the user's limits. Omit for an ordinary task. Ignored — the run is
     *  still created — on a server with `capabilities.dispatch` off. */
    dispatch: dispatchIntentSchema.optional(),
    /** The manager starting this task (spec 2026-10-31-managers): provenance for `task cancel`'s
     *  own-tasks rule and the manager's `startedBy`. Never an authorization by itself. */
    startedByManager: runStartedByManagerSchema.extend({ id: z.string().min(1).max(64), name: z.string().min(1).max(80) }).optional(),
    /** The PR this task is about (`cez-manager task create --pr`), recorded as if the agent declared
     *  `CEZ:PR` — on the first variant only. Honored only with `startedByManager`. */
    pr: z.number().int().positive().max(1_000_000_000).optional(),
    /** How the starting manager chose the agent: a timeline note, and the manager's other allowed
     *  accounts a usage limit falls back to. Honored only with `startedByManager`. */
    managerAgent: z.object({
      note: z.string().min(1).max(500),
      /** Chosen by the manager's roles: the queue may move it to an account that frees up. */
      routed: z.literal(true).optional(),
      modelExplicit: z.boolean().optional(),
      fallback: z.array(z.object({
        provider: runnerSchema,
        profileId: z.string().min(1).max(64),
        model: z.string().min(1).max(200).optional(),
      })).max(10).optional(),
    }).optional(),
  });

/** A task may be attachments alone (a pasted screenshot is a brief), but never nothing at all. */
export function hasTaskOrAttachments(b: { task: string; images?: readonly unknown[] }): boolean {
  return b.task.trim() !== '' || (b.images?.length ?? 0) > 0;
}
export const TASK_OR_ATTACHMENTS_ISSUE = {
  message: 'describe the task or attach a file',
  path: ['task'],
};

/**
 * `POST /runs`. Exactly one of `workflow` / `steps` — the server rejects both or neither.
 *
 * Every bound here is the server's own (#429): an unbounded body must never reach a spawned
 * process, so a client that validates before sending gets the same answer the route would give.
 */
export const createRunInputSchema = createRunInputBaseSchema
  .refine((b) => Boolean(b.workflow) !== Boolean(b.steps), {
    message: 'provide either "workflow" or "steps", not both',
  })
  .refine(hasTaskOrAttachments, TASK_OR_ATTACHMENTS_ISSUE);
export type CreateRunInput = z.input<typeof createRunInputSchema>;

/**
 * `POST /runs/:id/messages` — text and/or pasted attachments for a live session. Both keys have
 * server-side defaults, so an omitted `text` is `''` and an omitted `images` is `[]`; the refine
 * is what rejects a message that is empty in both.
 */
export const messageInputSchema = z
  .object({
    text: z.string().max(100_000).default(''),
    images: attachmentListSchema.default([]),
    /** One per message, reused by its retries: a key that already landed is not delivered again. */
    idempotencyKey: z.string().uuid().optional(),
    /** Sent from an ask card: answers that card. Absent (typed in the composer): open cards stay open, flagged. */
    askRequestId: z.string().min(1).max(200).optional(),
  })
  .refine((m) => m.text.trim().length > 0 || m.images.length > 0, {
    message: 'message needs text or at least one attachment',
  });
export type MessageInput = z.input<typeof messageInputSchema>;

/**
 * `POST /runs/:id/continue` ("Continue"/"Send back", spec 003 / #401): every field optional, so an
 * empty POST reopens the last session on the run's current backend. A runner/model/account
 * override picks the engine for the continuation; `text`/`images` bound like a live message's.
 */
export const continueInputSchema = z.object({
  text: z.string().max(100_000, 'must be at most 100000 characters').optional(),
  images: attachmentListSchema.optional(),
  runner: runnerSchema.optional(),
  model: z.string().max(200).optional(),
  /** Empty string is the explicit reset to the native default; omission keeps the run's choice. */
  reasoningEffort: z.union([reasoningEffortSchema, z.literal('')]).optional(),
  /** Agent account for the reopened session (spec 2026-07-29-agent-profiles). Omitted = keep the
   *  account the run is already on. */
  agentProfile: z.string().max(64).optional(),
  /** One per Continue, reused by its retries: a key that already landed is not continued again. */
  idempotencyKey: z.string().uuid().optional(),
  /** Sent from an ask card: answers that card (Questions inbox spec), as on `messageInputSchema`. */
  askRequestId: z.string().min(1).max(200).optional(),
  /** Open a new agent session with no prior conversation; same task, worktree, branch and PR. */
  freshContext: z.boolean().optional(),
});
export type ContinueInput = z.input<typeof continueInputSchema>;

export const switchRunAgentInputSchema = z.object({
  runner: runnerSchema,
  agentProfile: z.string().min(1).max(64).optional(),
  model: z.string().max(200).optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  changedBy: z.string().trim().min(1).max(200),
});
export type SwitchRunAgentInput = z.infer<typeof switchRunAgentInputSchema>;
export const switchRunAgentResponseSchema = z.object({ summary: z.string() });
export type SwitchRunAgentResponse = z.infer<typeof switchRunAgentResponseSchema>;

/**
 * `PATCH /runs/:id` (#389). `title` is trimmed server-side, 1–300 chars, and the edit sets both
 * `title` and `titleSummary` so it wins over any auto-summary. `task` (#472) is the initial
 * prompt, editable only while the run is still queued — any other status answers
 * `409 run already started`, and the folded total across the task and its stack bounds it again.
 */
export const patchRunInputSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  task: z.string().trim().min(1).max(100_000).optional(),
  /** Applies from the next turn end; 409 on a dispatched subtask. */
  autonomous: z.boolean().optional(),
});
export type PatchRunInput = z.input<typeof patchRunInputSchema>;
