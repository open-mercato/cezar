import { CHANGE_PATH, ISSUE_PATH, RUN_PR_REF_RANK, isReviewPreview, reviewRunPrPin, runPrEndedSchema, stepToolPolicySchema, harnessRunnerSchema, deferredBindingSchema, modelUsageSchema, queueWaitReasonSchema, runAgentSwitchSchema, taskAskRecordSchema, trackerAccessSchema, type QuestionClosed, type QuestionStale, type TaskAskRecord } from '@open-mercato/cezar-contract';
import { EventEmitter } from 'node:events';
import { runLifecycleSnapshot, type RunLifecycleObserver, type RunLifecycleSnapshot } from './lifecycle.ts';
import { createHash, randomUUID } from 'node:crypto';
import { cezarHomeDir } from '../paths.ts';
import { threadId } from 'node:worker_threads';
import { hostname, uptime } from 'node:os';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  readlinkSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { StreamRedaction } from './stream-redaction.ts';
import { readHandoff } from '../handoff.ts';
import { renameSyncWithRetry } from '../fs-rename.ts';
import { collectSecretValues, CredentialPublication } from '../core/secret-redaction.ts';
import type { AgentUsageStatus } from '../core/agent-runner.ts';
// Sibling module, files only — a draft belongs to a run and is deleted with it (#939).
import { sweepOrphanTaskFiles } from './task-files.ts';
import { deleteRunDrafts } from './drafts.ts';
import { deleteRunLayouts, pruneOrphanLayouts } from './layouts.ts';
import { runRetentionLimits } from './history-pools.ts';
import { failureKind, taskFailedLabel } from './failure-kind.ts';
import { track } from '../telemetry.ts';
import { reportAgentError } from './agent-error-telemetry.ts';
// Pure, dependency-free reference helpers — the same sanity bound the marker parser applies.
import { MAX_REF } from './task-refs.ts';
import { ASK_ENDING_STATUSES, asksReplacedBy, asksPartlyReasked, capTaskAsks, isOpenAsk, isParkedRereview, mergeTaskAskRecords, REREVIEW_PARK_DETAIL, redactPreview, withoutPreview } from './task-asks.ts';
import { askClosedEvent } from '../core/ui-events.ts';
import { forgetRunToken } from '../core/run-token.ts';
// Type-only module (zod + nothing else), so this cannot cycle back into the store.
import { workflowDefSchema } from '../workflows/types.ts';
// A contract VALUE, like `workspaceUiStateSchema` in `workspace/migrations.ts`: the persisted
// `dispatch` object and its wire half are literally the same schema, so they cannot drift.
import type { DispatchReport, RunArtifact, RunArtifactVersion, TaskNotifyInput } from '@open-mercato/cezar-contract';
import { ROUTINE_FOLLOW_UPS_MAX, RUN_TAGS_MAX, routineFollowUpSchema, routineResultSchema, runStartedByManagerSchema, runTagSchema } from '@open-mercato/cezar-contract';
import { dispatchSchema, runParkedSchema, runSubjectSchema, trackerAssociationSchema, trackerAutomationEventSchema, webhookAttentionRequestSchema, webhookCompletionReasonSchema, worktreeLifecycleProjectionSchema } from '@open-mercato/cezar-contract';

import { foldReportedModel, foldRunModels } from './reported-model.ts';
import { RUNNER_IDS } from '../core/agent-runner.ts';

import type { RunnerId } from '../core/agent-runner.ts';

export type RunStatus = 'queued' | 'running' | 'waiting' | 'review' | 'done' | 'failed' | 'cancelled';
/**
 * A sub-state of `running` (spec 2026-07-18-subagent-monitoring-status, #490):
 * the agent ended its turn still working on its own downstream work (a sub-agent
 * or a monitored command) and declared it with the `CEZ:MONITORING` marker — so
 * the cockpit shows a non-attention "monitoring" label instead of "needs you".
 * Only ever set while `status === 'running'`; cleared on resume/terminal.
 */
export type RunActivity = 'monitoring';
export type StepStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'review'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'skipped';

const usageCounterSchema = z.number().finite().nonnegative();
/** Pending dismiss notes kept for the next Continue (Questions inbox spec § Telling the agent). */
export const TASK_ASK_NOTES_MAX = 5;

/**
 * A runner id as it may appear in a PERSISTED record, normalized to the
 * ids the rest of cezar speaks (#547).
 *
 * `claude-cli` is the legacy spelling of `claude` — still a member of
 * `AgentBackend` and still accepted by `createRunner`, and named by
 * `BACKWARD_COMPATIBILITY.md` §3 as an id `runs.json` keeps parseable. The enum
 * here did not accept it, so that promise was false: the loader `safeParse`s the
 * WHOLE array, so one record carrying it would have dropped every run in the
 * file — the exact failure mode §3 exists to warn about.
 *
 * Parse-and-fold rather than widen: the legacy id is accepted on the way in and
 * collapsed to `claude`, so no consumer, wire type or contract schema ever sees
 * an extra runner. The narrowing is one-way and permanent (the index is
 * re-serialized from the parsed records), which is what "old run records
 * normalise identically to `claude`" in `core/model-identity.ts` has always
 * claimed. Use ONLY for read-back of stored state — request bodies, settings and
 * workflow step defs stay the selectable ids (`RunnerId`), because nothing
 * should be able to ASK for the legacy spelling.
 */
const storedRunnerSchema = z
  .enum([...RUNNER_IDS, 'claude-cli'])
  .transform((id) => (id === 'claude-cli' ? ('claude' as const) : id));

/** The longest `freshPrompt` a step keeps: the Continue route's own bound on its text. */
export const FRESH_PROMPT_MAX = 100_000;

const stepStateSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['agent', 'check']),
  status: z.enum(['pending', 'running', 'waiting', 'review', 'done', 'failed', 'cancelled', 'skipped']),
  iterations: z.number(),
  // #1300: unreadable accounting follows the same bounded fallback as legacy records.
  retriesUsed: z.number().int().nonnegative().optional().catch(undefined),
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
  /** Latest backend-owned session id, used for same-backend Continue. */
  sessionId: z.string().optional(),
  /** Safe alias persisted so the wire stays safe after the publication context is released. */
  publicSessionId: z.string().optional(),
  /** Backend that owns `sessionId`. Optional so pre-affinity runs.json files still parse;
   *  `storedRunnerSchema` so a legacy `claude-cli` folds to `claude` instead of failing (#547). */
  backend: storedRunnerSchema.optional(),
  /** Reasoning level selected when this agent step began; absent retains the native default. */
  reasoningEffort: z.string().trim().min(1).max(64).optional(),
  /** Agent profile (account) this step actually spawned under — `default`, or a stored profile
   *  id (spec 2026-07-29-agent-profiles). Recorded rather than re-derived because a session id
   *  only means something inside the config dir that created it: `sessionId` and `profileId` are
   *  a PAIR. Without it, changing the project's account would silently make Continue resume
   *  against the wrong account's session store. Absent = the discovered default. */
  profileId: z.string().optional(),
  /** A queued Continue that dropped the old session when the selected account was replaced. */
  startNewSession: z.literal(true).optional().catch(undefined),
  /** A Continue opened with `freshContext` (#2513): a restart while it is queued must not resume. */
  freshContext: z.literal(true).optional().catch(undefined),
  /** A queued fresh Continue's instruction, so a restart opens it with that text; cleared on open
   *  and on cancel. Redacted on write like `error` (`redactStepPatch`), so no secret reaches
   *  `runs.json` or the SSE stream: a fresh Continue revived after a restart sees [REDACTED] where
   *  the instruction held a secret. A longer one is never written (`FRESH_PROMPT_MAX`). */
  freshPrompt: z.string().max(FRESH_PROMPT_MAX).optional().catch(undefined),
  toolPolicy: stepToolPolicySchema.optional(),
  /** Canonical provider/model identity resolved for this step. Optional so older runs.json files
   *  remain readable and auto-model steps can retain an absent identity. */
  modelIdentity: z.string().optional(),
  /** Raw model this turn was spawned with ('' = deliberately auto), so a continued turn keeps
   *  the model of the step that owns its session (#1488). Absent on older records. */
  model: z.string().optional(),
  /** The model the agent reported actually running (latest main one) and every model the
   *  step's turns used — see `recordReportedModel`. Unreadable values drop, never the record. */
  actualModel: z.string().optional().catch(undefined),
  modelsUsed: z.array(modelUsageSchema).optional().catch(undefined),
  /** Dollar cost reported by the claude CLI for this step's turns. */
  costUsd: z.number().optional(),
});

/** One prompt message stacked onto a run while it waits for a free agent slot
 *  (#472). Folded into `{{task}}` at dequeue by `hydrateQueuedInput`; never
 *  delivered as its own turn — a follow-up turn would reach only the first step
 *  of a chain and would race the opening turn. */
const queuedMessageSchema = z.object({
  id: z.string(),
  text: z.string(),
  /** `/api/v1/runs/:id/images/…` URLs — the base64 never enters `runs.json`. */
  images: z.array(z.string()).optional(),
  createdAt: z.string(),
});

const harnessModelRefSchema = z.object({
  runner: z.enum([...harnessRunnerSchema.options, 'harness']),
  model: z.string(),
  effort: z.enum(['low', 'medium', 'high', 'max']).optional(),
  family: z.string().optional(),
  adapterId: z.string().optional(),
});

const harnessRolesSchema = z.object({
  orchestrator: harnessModelRefSchema.extend({
    runner: harnessRunnerSchema,
  }),
  implementer: harnessModelRefSchema.extend({
    runner: harnessRunnerSchema,
  }),
  reviewers: z.array(harnessModelRefSchema),
});

/** One authoritative PR association for a task. Older records project their scalar fields
 * into this list on first append, so no migration is needed. */
/** Per-entry salvage for `RunRecord.asks`: one unreadable ask costs only itself, never the list. */
function salvageTaskAsks(list: unknown[]): TaskAskRecord[] {
  return list.flatMap((entry) => {
    const parsed = taskAskRecordSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

const prRefSchema = z.object({
  number: z.number().int().positive().max(MAX_REF),
  url: z.string().url().optional(),
  origin: z.enum(['created', 'marker', 'legacy', 'derived']),
  at: z.string().datetime(),
});
export type RunPrRef = z.infer<typeof prRefSchema>;

/** Exported for `./run-index.ts`, the read-only reader of the same file. Nothing else should
 *  parse `runs.json` — see `reconcileLoadedRun` for why a second parser is a correctness risk. */
export const runRecordSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Display title (#389): the auto-derived summary of the first agent turn,
   *  or the user's inline edit (`PATCH /api/runs/:id` sets it together with
   *  `title` so edits always win). The UI shows `titleSummary ?? title`. */
  titleSummary: z.string().optional(),
  /** `git diff --shortstat` of the worktree vs its base, refreshed on every
   *  turn-end (#389) — what the quick list / table shows without a git call.
   *  `repointed` (#751) is optional and only ever written as `true`: it marks the
   *  runs whose numbers were narrowed to uncommitted work because the agent had
   *  checked another branch out into the worktree. Optional is load-bearing here —
   *  `runs.json` is `safeParse`d as one array, so a required addition would
   *  silently drop every pre-existing run. */
  diffStat: z
    .object({
      adds: z.number(),
      dels: z.number(),
      files: z.number(),
      repointed: z.boolean().optional(),
    })
    .optional(),
  workflow: z.string(),
  task: z.string(),
  /** Prompt messages stacked onto this run while it was queued (#472). Optional:
   *  `undefined` on every pre-#472 record reads as an empty stack. Like `task`,
   *  `text` is the user's own prompt and is replayed into `{{task}}`, so it is
   *  deliberately NOT in `redactPatch`'s field list — scrubbing it would corrupt
   *  the run the same way scrubbing `task` would. */
  queuedMessages: z.array(queuedMessageSchema).optional(),
  /** URLs of images attached to the initial task prompt, for the thread's first bubble
   *  (#image-display) — persisted like agent screenshots, served from `/images/`. */
  taskImages: z.array(z.string()).optional(),
  model: z.string().optional(),
  /** Per-run Codex reasoning level. Optional so runs written before the feature still parse. */
  reasoningEffort: z.string().trim().min(1).max(64).optional(),
  /** Canonical provider/model identity (#405) — the normalised `provider/model`
   *  (e.g. `anthropic/claude-opus-4-8`) the run actually used, resolved from the
   *  free-text `model` against the chosen runner. Additive and optional: pre-#405
   *  records carry only `model`, and it stays the human/hand-edit surface; this
   *  is the parseable identity cost attribution and reproducible replay key off.
   *
   *  Read in production by the session header's agent badge (#546), which shows it
   *  whenever it says something `model` does not — so this is no longer a
   *  write-only field whose next reader has to guess whether it is load-bearing. */
  modelIdentity: z.string().optional(),
  /** Run-level summary of the steps' `actualModel`/`modelsUsed`: the latest main model reported,
   *  and every model seen, first-seen order. Absent until an agent reports one. */
  actualModel: z.string().optional().catch(undefined),
  modelsUsed: z.array(z.string()).optional().catch(undefined),
  /** Agent backend this run used — drives "open in CLI" resume command. `storedRunnerSchema`
   *  so a legacy `claude-cli` record folds to `claude` instead of failing the whole index (#547). */
  runner: storedRunnerSchema.optional(),
  /** Per-task agent-account override from the composer (spec 2026-07-29-agent-profiles), applying
   *  to steps that run on `runner`. Steps on a DIFFERENT backend still resolve from the project's
   *  own selection — an override for Claude says nothing about which Codex account a mixed
   *  workflow's codex step should use. Absent = follow the project. */
  agentProfile: z.string().optional(),
  /** Creation timestamp of the explicitly selected or admitted registry account. */
  agentProfileAddedAt: z.string().optional(),
  agentProfileIncarnation: z.uuid().optional(),
  /** Older startup fallback records only bound the account ID. */
  requireAgentProfile: z.literal(true).optional().catch(undefined),
  /** The user chose this task's account by hand: the queue never moves it off a limited account. */
  accountPinnedByUser: z.literal(true).optional().catch(undefined),
  /** Task tags, id plus a display snapshot (spec 2026-11-23-task-tags). `.catch` so a hand-edited
   *  value drops only the tags, never the run. Omitted, never `[]`, when the run has none. */
  tags: z.array(runTagSchema).max(RUN_TAGS_MAX).optional().catch(undefined),
  fallbackPolicy: z.object({
    enabled: z.boolean(),
    candidates: z.array(z.object({ provider: z.string(), profileId: z.string(), model: z.string().optional() })).max(10),
    revision: z.number().int().nonnegative(), incarnation: z.string().nullable(), revocation: z.string().nullable(),
    source: z.literal('manager').optional().catch(undefined),
    managerId: z.string().optional().catch(undefined),
    /** Placed by the manager's roles, not an explicit account (spec 2026-11-25-manager-task-routing). */
    routed: z.boolean().optional().catch(undefined),
    modelExplicit: z.boolean().optional().catch(undefined),
  }).optional().catch(undefined),
  /** Echo of the extra system prompt this run actually used (R2): the
   *  `POST /api/runs` override, or the `config.json` default it fell back to.
   *  Deliberately NOT the full composed prompt — skill bodies and the handoff
   *  contract are derivable from the persisted workflow and would bloat the
   *  index. Resolved at execute time (a queued run picks up config edits). */
  systemPrompt: z.string().optional(),
  /** Per-task follow-up inbox contract (spec 007, #444). Missing on old runs
   *  means enabled — the historical behavior. */
  generateFollowups: z.boolean().optional(),
  /** Autonomous mode (#489): the run was started with the "autonomous" checkbox,
   *  so it never parks at `waiting` (auto-nudge) and — once persisted here —
   *  never parks at the terminal `review` gate either (`settleSuccess` + the
   *  group-pick winner-park read it). Additive-safe: absent = falsy = not
   *  autonomous. Set at creation from `WorkflowInput.autonomous`. */
  autonomous: z.boolean().optional(),
  /** Optional provenance for tasks launched by a project GitHub automation. */
  automation: z
    .object({
      automationId: z.string(),
      automationRevision: z.number().int().positive(),
      receiptId: z.string(),
      event: z.string(),
      githubUrl: z.string().url(),
    })
    .optional(),
  /** Account/workflow confirmed for a composer-scheduled start (#1340); checked at launch. */
  deferredBinding: deferredBindingSchema.optional(),
  queueWaitReason: queueWaitReasonSchema.optional(),
  /** Set when the user Continued this run from a settled state (review, done, failed,
   *  cancelled): it resumes old work, so it no longer holds its automation's schedule. */
  continuedFromSettledAt: z.string().optional(),
  /** Provenance for a task a scheduled automation launched (spec 2026-09-14). Its own key so a
   *  pre-schedule cezar strips it instead of failing the whole index on a missing `githubUrl`. */
  automationTrigger: z
    .object({
      automationId: z.string(),
      automationRevision: z.number().int().positive(),
      receiptId: z.string(),
      trigger: z.enum(['schedule', 'catch-up', 'manual']),
      occurrenceAt: z.string(),
    })
    .optional(),
  /** Provenance for a task a tracker (Jira/Linear) automation launched. Its own key, same reason
   *  as `automationTrigger`: a pre-tracker cezar strips it instead of failing the whole index.
   *  The optional association binds credentials to the exact source, scope and connection
   *  that fired the run. Legacy records without that snapshot receive no tracker credentials.
   *  No secret is stored on this record. */
  automationTracker: z
    .object({
      automationId: z.string(),
      automationRevision: z.number().int().positive(),
      receiptId: z.string(),
      provider: z.enum(['jira', 'linear']),
      association: trackerAssociationSchema.optional(),
      eventId: z.string().optional(),
      event: trackerAutomationEventSchema.optional(),
      timestamp: z.string().optional(),
      change: z.object({ fromId: z.string().optional(), toId: z.string().optional(), labelId: z.string().optional(), labelName: z.string().optional() }).optional(),
      issueId: z.string().optional(),
      access: trackerAccessSchema.optional(),
      key: z.string(),
      url: z.string().url(),
    })
    .optional(),
  /** This run's place in a dispatch tree (spec 2026-09-10-dispatch): root, parent, kind,
   *  budget, its own report and the reports waiting for its next session.
   *
   *  The CONTRACT's own `dispatchSchema` rather than a hand-copied twin — the one shape in this file
   *  that is imported instead of restated, the way `workspace/migrations.ts` imports
   *  `workspaceUiStateSchema`. Copying it would mean maintaining a nine-key nested object in two
   *  places whose only guard is a compile-time parity test; importing it makes them the same
   *  object. (`scripts/inline-contract.mjs` already folds the contract into `dist/` for exactly
   *  this reason, so no packaging follows from it.)
   *
   *  `.catch(undefined)` like `workflowDef` below: `runs.json` is plain, hand-editable JSON, and
   *  a `dispatch` that no longer fits must drop the FIELD, never the whole index. The run then reads
   *  as an ordinary flat task — degraded, but running. */
  dispatch: dispatchSchema.optional().catch(undefined),
  /** Optional launch-time grant; malformed authorization fails closed without dropping the run. */
  dispatchAuthorized: z.boolean().optional().catch(false),
  /** What this run assessed (spec 2026-10-22-html-artifacts-and-impact, Q10); a bad one drops the field. */
  subject: runSubjectSchema.optional().catch(undefined),
  status: z.enum(['queued', 'running', 'waiting', 'review', 'done', 'failed', 'cancelled']),
  attentionRequest: webhookAttentionRequestSchema.optional().catch(undefined),
  completionReason: webhookCompletionReasonSchema.optional().catch(undefined),
  /** The run's `CEZ:ASK` questions (Questions inbox spec). An older cezar's `z.object` strips the
   *  unknown key rather than rejecting the run, so this lives on the record, not in a sidecar. */
  asks: z.array(z.unknown()).transform(salvageTaskAsks).optional().catch(undefined),
  /** Dismiss notes waiting for the next Continue (the session was closed when the user skipped). */
  askNotes: z.array(z.string().max(1000)).max(TASK_ASK_NOTES_MAX).optional().catch(undefined),
  /** Sub-state of `running` (spec 2026-07-18-subagent-monitoring-status, #490):
   *  `monitoring` while the agent is still working on its own downstream work.
   *  Optional/absent on old runs; cleared when the run resumes or ends. */
  activity: z.enum(['monitoring']).optional(),
  /** Exact server-computed deadline for the next automatic monitoring check. */
  monitoringWakeAt: z.string().datetime().optional().catch(undefined),
  /** True only for the live epoch that exhausted all automatic monitoring checks. */
  monitoringWakeCapReached: z.boolean().optional(),
  /** This `waiting` is a MID-WORKFLOW park on a `CEZ:ASK` raised by a non-final
   *  agent step (#917), not the final interactive session. The difference is
   *  what has already run: a mid-workflow park still has later steps sitting at
   *  `pending`, so settling it as a success — which is right for the final step —
   *  would report work that never happened as done. Durable because the only
   *  reader that needs it, `recover()`, meets the run after a restart, when the
   *  in-memory park state is gone. Additive and optional (BACKWARD_COMPATIBILITY
   *  §3): absent on every record older than #917 and on every run that is not
   *  parked. Invariant: only a `waiting` run carries it — `updateRun` and
   *  `reconcileLoadedRun` retire it on any other status, so no caller has to. */
  askParked: z.boolean().optional(),
  /** An interactive auto-land run said `CEZ:DONE` and waits for review (`parkForReview`): finished, not
   *  stopped on prose (unmarked-turn.ts). Only a `waiting` run carries it. */
  reviewParked: z.literal(true).optional().catch(undefined),
  /**
   * When the run's session ended — the inactivity timer, a crash, a cezar restart — while a
   * `CEZ:ASK` question was still unanswered. The run is `failed` on the record (no process, no
   * slot), but the question is still the user's to answer, so the cockpit keeps it under
   * "needs you" instead of filing it as an outcome; Continue (or the ask card) reopens the session
   * with the answer. Additive and optional (BACKWARD_COMPATIBILITY §3). Invariant: only a
   * `failed` run carries it — `updateRun` and `reconcileLoadedRun` retire it on any other status,
   * so a Continue, a Finish or a cancel clears it without the caller's help.
   */
  awaitingAnswerSince: z.string().datetime().optional().catch(undefined),
  /**
   * When the inactivity timer closed the session of a run parked on the user. Housekeeping, not a
   * state change (spec 2026-11-04-idle-closed-attention-state § Revision): the run stays `waiting`
   * with no process, and the next message reopens it. Older records and dispatched children carry
   * it on a `failed` run. Only a `waiting` or `failed` run carries it.
   */
  idleClosedAt: z.string().datetime().optional().catch(undefined),
  /** When cezar settled an idle park `done` on its own (`runs/quiet-waits.ts`): housekeeping, so no
   *  manager hears it as news. Only a `done` run carries it. */
  quietSettledAt: z.string().datetime().optional().catch(undefined),
  /** The last turn the agent finished inside a session. Steps stamp only their start, so a long
   *  Continue step otherwise reads idle since it opened (`lastActivityAt`, live run 78b662fd). */
  lastTurnAt: z.string().datetime().optional().catch(undefined),
  /** When the stall watchdog restarted this run on its own; a completed turn clears it, and a
   *  second stall while it is set parks the run for the user instead (`RunManager.checkStalls`). */
  stalledAt: z.string().datetime().optional().catch(undefined),
  parkReportedAt: z.string().optional().catch(undefined),
  /** The manager whose `task create` started this run (spec 2026-10-31-managers). */
  startedByManager: runStartedByManagerSchema.optional().catch(undefined),
  /** Why a `cancelled` run was stopped and who stopped it, when the canceller said (`POST /runs/:id/cancel`). */
  cancelReason: z.string().optional(),
  cancelledBy: z.string().optional(),
  agentSwitch: runAgentSwitchSchema.optional(),
  /**
   * When the current wait on the user began: stamped by `updateRun` on entering `waiting` or on a
   * new question while there, so a wait has an identity even without a question. It outlives the
   * session on an unanswered question (`awaitingAnswerSince`), which is still the same wait, so a
   * manager reports it once. Additive and optional (BACKWARD_COMPATIBILITY §3).
   */
  waitingSince: z.string().datetime().optional().catch(undefined),
  /**
   * A run a `checkout: 'pr-head'` automation launched on a pull request's head (spec
   * 2026-10-06-agentic-e2e-checks Phase 3). `headSha` is what was fetched and tested — also the
   * run's `baseBranch` — and `ref` the namespaced `refs/cezar/pr/<n>` holding it. Its presence
   * is what refuses `POST /runs/:id/pr`: the branch would contain the whole foreign PR.
   */
  prHead: z
    .object({
      number: z.number().int().positive(),
      repo: z.string(),
      headRepo: z.string(),
      headRef: z.string(),
      headSha: z.string(),
      baseRef: z.string(),
      ref: z.string(),
    })
    .optional()
    .catch(undefined),
  /** The PR head came from a fork the automation admitted (`allowForkHeads`): untrusted code, so
   *  its check steps never receive any secrets. */
  untrustedHead: z.boolean().optional().catch(undefined),
  /**
   * Exact deadline at which a run stopped by a provider USAGE LIMIT resumes itself
   * (spec 2026-08-03-auto-resume-after-usage-limit) — the reset instant the provider named plus a
   * short grace. Present only while such a resume is pending: the run is `failed`, the timer is
   * armed, and the cockpit says so. Deliberately survives a restart (`RunStore.open` keeps it) —
   * it is what lets `recover()` re-arm a wait that may be hours long.
   */
  autoResumeAt: z.string().datetime().optional().catch(undefined),
  /** Consecutive automatic resumes since the last human turn — the safety cap's counter.
   *  Persisted so a restart cannot reset a loop back to zero. */
  autoResumeAttempts: z.number().int().min(0).optional().catch(undefined),
  /** The account (`backend:profile`) a harness run's usage limit closed: its holds and its resume
   *  stay keyed to that account, not the composer's. */
  autoResumeAccount: z.string().max(200).optional().catch(undefined),
  /** Automatic retries after a low-disk refusal (runs/disk-guard.ts `LOW_DISK_RETRY_LIMIT`).
   *  Persisted so a restart cannot reset the cap. */
  lowDiskRetries: z.number().int().min(0).optional().catch(undefined),
  /** Accounts this run exhausted before a fallback moved it on (spec 2026-10-20-agent-usage-limit-fallback):
   *  known reset times also persist in the workspace hold store, independently of this run. */
  usageLimitHolds: z.array(z.object({ account: z.string().min(1), until: z.string().datetime() })).max(20).optional().catch(undefined),
  /** The current unattended fallback episode: every provider:account already tried (the starting one
   *  included) and the continuation step reserved for the successor. Reset by a human Continue. */
  fallbackEpisode: z.object({
    /** Selecting a successor, before a continuation is reserved. Run status is queued. */
    pending: z.boolean().optional(),
    attempted: z.array(z.string()).max(20),
    current: z.object({ key: z.string(), stepId: z.string() }).optional(),
    /** Selection ended without a successor, or was cancelled; automatic recovery must not reopen it. */
    done: z.boolean().optional(),
  }).optional().catch(undefined),
  /** Which automatic resume `autoResumeAt`/`autoResumeAttempts` belong to: a usage limit's reset
   *  window, or a retry after a transient provider failure — which holds no account. Absent = limit. */
  autoResumeReason: z.enum(['usage_limit', 'transient']).optional().catch(undefined),
  /** The resumed session observed the usage window open; its account hold is released (#2525). */
  autoResumeWindowOpen: z.boolean().optional().catch(undefined),
  /** Why a `waiting` run with no process waits: an agent login was rejected and a reconnect resumes
   *  it (spec 2026-11-18-inline-account-reconnect). Only a `waiting` run carries it. */
  parked: runParkedSchema.optional().catch(undefined),
  createdAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  tokensUsed: z.number(),
  inputTokens: usageCounterSchema.optional(),
  outputTokens: usageCounterSchema.optional(),
  cacheReadTokens: usageCounterSchema.optional(),
  cacheCreationTokens: usageCounterSchema.optional(),
  costUsd: z.number().optional(),
  /** Latest context fill and plan usage windows the agent reported (the header's live gauges). */
  liveUsage: z
    .object({
      contextTokens: usageCounterSchema.optional(),
      contextWindow: usageCounterSchema.optional(),
      limits: z
        .array(z.object({ window: z.string(), utilization: z.number(), resetsAt: z.string() }))
        .optional(),
      at: z.string(),
    })
    .optional()
    .catch(undefined),
  /** First GitHub PR URL spotted in the transcript (the janitor trick). */
  pullRequestUrl: z.string().optional(),
  /** The PR this task is ABOUT (#407, spec 2026-07-16-pr-autodiscovery):
   *  auto-discovered from conversation references for tasks that work on an
   *  existing PR (review/continue/merge). Display-only tier — `pullRequestUrl`
   *  (the PR this task CREATED) always wins, and action gates ignore this. */
  referencedPullRequestUrl: z.string().optional(),
  /** The PR/issue number this task is ABOUT (spec 2026-07-17-task-auto-naming):
   *  regex-extracted from the task prompt, upgradable by the namer's
   *  cross-checked output. Display tier — never gates actions. */
  prNumber: z.number().optional(),
  /** Ordered, deduplicated PR associations. Optional for pre-list runs.json records. */
  prRefs: z.array(prRefSchema).max(8).optional().catch(undefined),
  /** The task's own PR ended, as a GitHub read saw it; it settles an older wait (`deriveTaskState`). */
  prEnded: runPrEndedSchema.optional().catch(undefined),
  /** Verified results recorded by integrations. Subject refs and agent prose are display data. */
  routineResults: z.array(routineResultSchema).optional().catch(undefined),
  routineFollowUps: z.array(routineFollowUpSchema).max(ROUTINE_FOLLOW_UPS_MAX).optional().catch(undefined),
  issueNumber: z.number().optional(),
  /** Provenance for an `issueNumber` seeded by referenced-issue discovery.
   *  Persisted so ambiguity can revoke only the janitor's own value, including
   *  after a restart. Any prompt, namer, or marker write clears this flag. */
  referencedIssueNumberSeeded: z.boolean().optional(),
  /** Who owns the display title: `user` (PATCH rename — never auto-overwritten),
   *  `marker` (agent-declared via `CEZ:TITLE`, spec 2026-07-18-task-ref-markers —
   *  beats the namer, silences live refresh) or `auto` (namer-owned — a later
   *  namer result may replace it). Missing on old runs = legacy behavior (auto
   *  fills only an unset titleSummary). Precedence: user > marker > auto. */
  titleOrigin: z.enum(['user', 'auto', 'marker']).optional(),
  /** Set once the live refresh has fired: a task's title is refreshed from turn
   *  context at most once, then stays put so the user can find it again. */
  titleSettled: z.boolean().optional(),
  /** References the agent itself declared via `CEZ:PR=` / `CEZ:ISSUE=` markers
   *  (spec 2026-07-18-task-ref-markers). Presence of a kind makes it
   *  authoritative: the namer may no longer write that kind, and a declared PR
   *  owns the referenced tier's resolution. */
  markerRefs: z.object({ pr: z.number().optional(), issue: z.number().optional() }).optional(),
  /** Distinct PR URLs spotted so far — the referenced tier's working set,
   *  persisted so a resumed run keeps disambiguating against the full history
   *  instead of re-adopting the next URL as "the only one". Capped. */
  referencedPrCandidates: z.array(z.string()).optional(),
  /** The issue this task is ABOUT (spec 2026-07-21-report-ref-discovery):
   *  auto-discovered from `github.com/…/issues/N` links in the conversation,
   *  mirroring the referenced-PR tier. Display-only; never gates actions. */
  referencedIssueUrl: z.string().optional(),
  /** Distinct issue URLs spotted so far — the referenced-issue working set,
   *  persisted like `referencedPrCandidates`. Capped. */
  referencedIssueCandidates: z.array(z.string()).optional(),
  /** Explicit execution policy. `false` means the run intentionally uses the repo root;
   *  absent on older runs and for the default isolated-worktree mode. */
  worktree: z.literal(false).optional(),
  /** Task worktree (spec 006) — absent for in-place runs and after explicit cleanup. */
  worktreePath: z.string().optional(),
  worktreeLifecycle: worktreeLifecycleProjectionSchema.optional(),
  /** An in-place run that switched the repo checkout to `branch` before it started. */
  inPlaceBranch: z.literal(true).optional(),
  /** In-place but a read-only Ask task (spec 2026-10-20-trunk-based-projects): no lease, no
   *  writes, no landing. */
  readOnly: z.literal(true).optional(),
  /** With `readOnly`: a manager's task, which the backend enforces too (spec 2026-10-31-managers). */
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
  /** The task's own branch, created off `baseBranch`: `cez/<id8>` unless branch naming
   *  instructions named it (spec 2026-10-11-branch-naming-instructions) — read it, never recompute it. */
  branch: z.string().optional(),
  /** Stable baseline for session git views: a worktree's fork ref, or an in-place run's starting commit. */
  baseBranch: z.string().optional(),
  /** Set when count-based retention (#483) reclaimed this run's worktree
   *  *directory* (the `cez/<id8>` branch is kept). Presence means "materialized
   *  dir gone, recoverable via `git worktree add`"; it excludes the run from the
   *  retention budget until the dir is re-materialized (resume clears it). */
  worktreeReclaimedAt: z.string().optional(),
  /** Why an ended task's tree was KEPT by the landed reclaim (uncommitted or unpushed work);
   *  cleared once it is reclaimed or the run is active again. */
  worktreeKeptReason: z.enum(['uncommitted', 'unpushed']).optional().catch(undefined),
  /** Leftover processes cezar stopped while the task had no turn running (dev servers, watchers,
   *  browsers); the next turn is told so it restarts only what it needs, then this is cleared. */
  stoppedProcesses: z.object({
    at: z.string(),
    processes: z.array(z.object({ command: z.string(), cwd: z.string().optional() })),
  }).optional().catch(undefined),
  /** Parallel variants (spec 010): tasks sharing a groupId are one group. */
  groupId: z.string().optional(),
  /** Variant letter within the group — 'A' | 'B' | 'C' (kept as a string). */
  variant: z.string().optional(),
  /** Peak resident memory (bytes) / process count observed across the run's
   *  agent process trees (#348) — written when a session's telemetry ends.
   *  Optional: old runs.json files and `ps`-less platforms have neither. */
  peakRssBytes: z.number().optional(),
  peakProcCount: z.number().optional(),
  archived: z.boolean().default(false),
  archivedAt: z.string().optional(),
  /** Pinned to the top of this project's task list (#935): plain per-task state, the
   *  same class as `archived` and `seenAt`. Optional with NO default, unlike `archived`:
   *  absent is what every runs.json written before this carries and it already means
   *  "not pinned", so nothing needs filling in on parse and an unpin can simply delete
   *  the key rather than persist a `false` older cezars never wrote. */
  pinned: z.boolean().optional(),
  pinnedAt: z.string().optional(),
  /** "Run First" (brief 2026-09-23-queued-task-run-next): the ISO time a queued run was
   *  promoted to the front of its queue. Present only while the run is still `queued` —
   *  `updateRun` retires it on any other status — so it survives a restart and nothing else. */
  promotedAt: z.string().optional(),
  /** Read receipt (#unread-done-items): the ISO time the cockpit last opened this
   *  run's thread. A finished run reads as "unread" until it has been seen since it
   *  finished — see `isUnread()` in the cockpit's `lib/read-state.ts`. Absent on old
   *  runs, on every run not yet opened, and on one `setUnread` put back to unread
   *  (#775) — the unread rule treats all three alike. */
  seenAt: z.string().optional(),
  /** Highest `seq` handed out for this run, ephemeral frames included, so a restart resumes the
   *  counter without parsing the transcript. Absent on older records, which fall back to that parse. */
  lastSeq: z.number().int().nonnegative().optional(),
  currentStepId: z.string().optional(),
  error: z.string().optional(),
  steps: z.array(stepStateSchema),
  /** Full workflow definition, persisted so a `queued` run can be re-enqueued
   *  after a restart (#367) — including ad-hoc "(planned)" chains that exist
   *  nowhere else.
   *
   *  Typed, not `z.record(z.string(), z.unknown())`: this key goes out over the
   *  wire on every run route, and `unknown` is wider than anything the server
   *  can serialize — which made the route's own type (hono's `JSONValue`, whose
   *  index signature admits `object | symbol | undefined`) impossible for the
   *  contract to describe. `.catch(undefined)` keeps an older or hand-edited
   *  entry from failing the whole index parse: a def that no longer fits simply
   *  drops, and `reviveWorkflow` falls back to the catalog by name.
   *
   *  That drop is PERMANENT, not per-boot — the index is re-serialized from the
   *  parsed records (`saveNow`), so the next save writes runs.json back without
   *  it. Harmless for a catalog workflow, which re-resolves by name; fatal for
   *  the ad-hoc "(planned)" chain this field exists to preserve, which has no
   *  catalog entry to fall back to. Nothing written since #367 fails the schema
   *  (`name`, `source` and `steps` have been on every persisted def), so tighten
   *  `workflowStepSchema` only with that in mind: a narrowing here silently eats
   *  queued runs rather than degrading them. */
  workflowDef: workflowDefSchema.optional().catch(undefined),
  /** cez-harness run stub (spec 2026-07-23-harness-orchestration): presence
   *  marks a harness-driven run for the list surfaces, the publish guards and
   *  recovery; the full state lives in the sibling `<id>.harness.json` ledger.
   *  Kept loose (plain strings) so the store never imports harness types.
   *  Every level degrades (`.catch`) like `workflowDef`: runs.json parses as one
   *  array, so a value this cezar does not know (newer writer, rollback) must not
   *  make the whole task index unavailable. */
  harness: z
    .object({
      profile: z.string(),
      workflow: z.string(),
      /** Optional on runs created before selectable phase-skill profiles. */
      skillProfile: z.enum(['generic', 'open-mercato']).optional().catch(undefined),
      issueId: z.string().optional().catch(undefined),
      /** Role-based selection (2026-07-24). This copy makes recovery re-queues
       *  conduct the same roles while keeping the run API fully typed. */
      roles: harnessRolesSchema.optional().catch(undefined),
      baseAcknowledgement: z
        .object({
          configuredBase: z.string(),
          remoteDefault: z.string(),
          reason: z.string(),
        })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
  /** Where a graph workflow's walk has been (spec 2026-09-30-workflow-node-editor, phase 3):
   *  per-loop counters and every edge taken, in order, as `<node>.<port>-><target>` (`to` empty
   *  when an unwired port ended the run). Written by `executeGraph` for the task view's live
   *  graph; absent on v1 runs and on every record that predates it. Capped (`GRAPH_TAKEN_CAP`). */
  graphState: z
    .object({
      loops: z.record(z.string(), z.number()),
      taken: z.array(z.string()),
      /** The node being run — where a restart resumes the walk. Absent once the walk ended. */
      cursor: z.string().optional(),
      /** `{{nodes.<id>.<field>}}` values so far, restored on resume. */
      outputs: z.record(z.string(), z.record(z.string(), z.union([z.string(), z.number()]))).optional(),
    })
    .optional()
    .catch(undefined),
});

export type StepState = z.infer<typeof stepStateSchema>;
export type QueuedMessage = z.infer<typeof queuedMessageSchema>;
export type RunRecord = z.infer<typeof runRecordSchema>;

type PublicStepState = Omit<RunRecord['steps'][number], 'publicSessionId'> & { sessionIdProjected?: true };

/** Raw provider handles are for Continue and disk recovery; views only get their public projection. */
export function publicRunRecord(run: RunRecord): Omit<RunRecord, 'steps'> & { steps: PublicStepState[] } {
  if (!run.steps?.some((step) => step.publicSessionId !== undefined)) return run;
  return {
    ...run,
    steps: run.steps.map(({ publicSessionId, ...step }) => publicSessionId === undefined
      ? step
      : { ...step, sessionId: publicSessionId, sessionIdProjected: true }),
  };
}

/** One persisted event line; `type` mirrors AgentEvent plus engine lifecycle. */
export interface RunEvent {
  seq: number;
  ts: string;
  stepId?: string;
  type: string;
  [key: string]: unknown;
}

/** A layout file this young may belong to a run another process has not saved to the index yet. */
const ORPHAN_LAYOUT_GRACE_MS = 10 * 60_000;
/** Every save rewrites the whole index, and a live run touches its record at event rate. */
const SAVE_DEBOUNCE_MS = 1_000;

/** One runs.json entry as written: its sort key and its serialized record. */
interface IndexRow { createdAt: string; json: string }

/** Which file runs.json is right now: a rename by any writer changes the inode. */
function indexStamp(path: string): string | undefined {
  try {
    const stat = statSync(path);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return undefined;
  }
}

/** Byte-identical to `JSON.stringify` of the sorted records, from their serialized rows. */
function serializeIndexRows(rows: Map<string, IndexRow>): string {
  const sorted = [...rows].sort(([aId, a], [bId, b]) => b.createdAt.localeCompare(a.createdAt) || aId.localeCompare(bId));
  return `[${sorted.map(([, row]) => row.json).join(',')}]`;
}
/** Statuses the run manager still acts on — a record in one of them must outlive pruning. */
const LIVE_STATUSES: ReadonlySet<string> = new Set<RunStatus>(['queued', 'running', 'waiting']);

/**
 * A record this version cannot read, kept verbatim (spec 2026-09-19-runner-seam-native-backends,
 * Phase 0 — `runs.json` downgrade safety). A newer cezar may have written a runner id, a status or
 * a field this one does not know; parsing the index as one array used to fail on that element,
 * start empty, and the next save then overwrote every run. Salvaged records are invisible to the
 * read API — nothing that consumes a `RunRecord` can be handed a shape it does not know — but not
 * to lifecycle: `deleteRun` and `pruneOldRuns` address them through this header, and `saveNow`
 * writes `raw` back unchanged, so an upgrade reads the record again exactly as it was.
 */
interface SalvagedRecord {
  id: string;
  createdAt: string;
  archived: boolean;
  raw: unknown;
}
/** The minimal header a record needs to be addressed and ordered; anything less is dropped as today. */
const salvageHeaderSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string().min(1),
  archived: z.boolean().catch(false),
});

// Any host: GitHub Enterprise lives on arbitrary domains (`isGithubHost` can't be asked from a regex).
const REPO_LINK = String.raw`https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+`;
const PR_URL_RE = new RegExp(String.raw`${REPO_LINK}${CHANGE_PATH}\d+`);
const ISSUE_URL_RE = new RegExp(String.raw`${REPO_LINK}${ISSUE_PATH}\d+`);
// The transcript auto-link is convenience only (the cockpit's own `gh pr create` path sets the
// URL authoritatively). Adopt a PR URL ONLY when the agent actually CREATED one — a task that
// reviews or merely references an existing PR must not get mislabeled with its number (#fake-pr).
const CREATED_PR_RE =
  /\b(?:gh\s+pr\s+create|pull\s*request\s+created|created\s+(?:a\s+)?(?:draft\s+)?(?:pr|pull\s*request)|opened\s+(?:a\s+)?(?:draft\s+)?pull\s*request)\b/i;

/** Referenced-tier working-set cap (spec 2026-07-16-pr-autodiscovery): past
 *  this many distinct PRs the conversation is a survey, not a subject. */
const MAX_PR_CANDIDATES = 8;
/** Newest PR URLs the cap turned away, kept only to resolve a later declaration (#2773). */
const MAX_PR_OVERFLOW = 32;
/** Enough for any command line or path; a longer tool input is file content, not a reference. */
const MAX_TOOL_INPUT_HAYSTACK_CHARS = 8_192;

/** The repository a project IS, as `resolveRepoHandle` reports it. `null`/absent means "unknown",
 *  which is a real and common state (no `gh`, no remote, a non-git root) — never an error. */
export type RepoHandle = { owner: string; name: string };

/** What a run's agent publishes for the user (spec 2026-10-22-html-artifacts-and-impact) — outside
 *  the worktree, so it never reaches autosave, Changes or a PR, and survives Discard. */
export function artifactsDir(dataDir: string, runId: string): string {
  return join(dataDir, 'artifacts', runId);
}

export function reviewPublishDir(dataDir: string, runId: string): string {
  return join(dataDir, 'runs', `${encodeURIComponent(runId)}.review-publish`);
}

/** Where an agent records the command that runs the tests related to its change, for the built-in
 *  `Run tests` check (`workflows/templates.ts`). A dotfile, so the Assets listing never shows it, in
 *  a directory every backend's sandbox already grants. */
export function testCommandFile(dataDir: string, runId: string): string {
  return join(artifactsDir(dataDir, runId), '.test-command');
}

/** A `github.pr-checkout` node's PR head, diff and metadata (`workflows/pr-checkout.ts`). Under
 *  `~/.cezar`, outside every working directory — an in-place run's included — so Claude never
 *  picks up the PR's nested CLAUDE.md or skills; read-only to the run's agents. */
export function prCheckoutDir(dataDir: string, runId: string): string {
  return join(cezarHomeDir(), 'pr-checkouts', createHash('sha256').update(resolve(dataDir)).digest('hex').slice(0, 16), runId);
}

/** `https://github.com/open-mercato/cezar/pull/402` → `open-mercato/cezar`, lowercased.
 *  Undefined for anything that is not a `<host>/<owner>/<repo>/<kind>/<n>` forge URL. */
function refUrlRepo(url: string): string | undefined {
  const parts = url.split('/');
  const owner = parts[parts.length - 4];
  const name = parts[parts.length - 3];
  return owner && name ? `${owner}/${name}`.toLowerCase() : undefined;
}

/**
 * May the referenced tier ADOPT this URL as the task's subject? (#945)
 *
 * The tier was text-scoped but never repo-scoped: `PR_URL_RE` matches any
 * `github.com/<owner>/<repo>/pull/N`, so a research task that cites one upstream PR handed the
 * resolver exactly one candidate and it became the task's identity — an `oko` task wearing
 * `supabase/cli#6056`. Nothing compared the URL's repository with the project's own.
 *
 * A foreign URL is adoptable only when the TASK PROMPT corroborates it: the prompt names that
 * `owner/repo`, which a pasted URL does inherently. That is the trust boundary this module already
 * uses elsewhere — the prompt and the agent's own turn text are trusted, scraped tool output is
 * not — and it is what keeps the legitimate cross-repo case working (#819:
 * `om-auto-fix-pr https://github.com/open-mercato/open-mercato/pull/1977` started from cezar).
 *
 * Unknown handle → today's behavior exactly (`AGENTS.md` zero config: degrade, never fail). An
 * unparseable URL is left alone for the same reason — the guard only ever removes an association
 * it can PROVE is foreign.
 *
 * Note what this does not touch: `referenced*Candidates` keep recording every URL as evidence.
 * The fix changes what is *promoted*, never what is *collected* (the #526 rule).
 */
// Compares `owner/repo` only: `RepoHandle` carries no host, so the same slug on another GitHub
// host (Enterprise vs github.com) reads as in-repo. Rare enough to accept; add a host to the
// handle if it ever bites.
function isRepoScopedRef(url: string, task: string, handle?: RepoHandle | null): boolean {
  if (!handle) return true;
  const repo = refUrlRepo(url);
  if (!repo) return true;
  if (repo === `${handle.owner}/${handle.name}`.toLowerCase()) return true;
  return task.toLowerCase().includes(repo);
}

/**
 * Every scannable string of one persisted event: the v1 top-level fields plus
 * the protocol-v2 `item.*` content (nested — the reason v2 streams were
 * invisible to the janitor, #407). Reasoning items are skipped: thinking text
 * speculates about PRs the task never touches.
 */
/**
 * Archiving IS resigning from a task, so an archived run can never carry a pending usage-limit
 * resume (spec 2026-08-03-auto-resume-after-usage-limit). The rule lives HERE rather than in the
 * archive route because the bulk "Archive finished" sweep never goes through that route, and a
 * user who archives fifty finished tasks has resigned from all fifty.
 *
 * The engine needs no telling: its timer re-reads the record before it fires and no sweep re-arms
 * an archived run, so a cleared field is the whole cancellation.
 */
function clearPendingAutoResume(run: RunRecord): void {
  run.autoResumeAt = undefined;
  run.autoResumeAttempts = undefined;
  run.autoResumeAccount = undefined;
  run.autoResumeReason = undefined;
  run.autoResumeWindowOpen = undefined;
}

/** The OS refused the write (EPERM/EACCES/EROFS) — the file is there, cezar may not touch it. */
function isAccessDenied(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EPERM' || code === 'EACCES' || code === 'EROFS';
}

/**
 * Archiving is resigning from a task, so it also resigns from the question the task was left
 * waiting on — an archived run must not keep a "needs you" signal alive in the attention layer.
 */
function clearAwaitingAnswer(run: RunRecord): void {
  run.awaitingAnswerSince = undefined;
  run.waitingSince = undefined;
}

/**
 * Archiving is resigning from a task, so it retires the pin too (#935) — a pin on a task the
 * user has filed away is stale by definition, and the archived view collapses into one bucket
 * anyway, so a surviving pin would be invisible state waiting to surprise whoever unarchives.
 *
 * Here rather than in the pin route for the same reason `clearPendingAutoResume` is here: the
 * bulk "Archive finished" sweep never goes through a route, and it has to obey the rule too.
 *
 * Deleted, not set to `false`: absent is what every reader treats as unpinned, and it is the
 * shape a cezar that has never heard of pins already writes.
 */
function clearPin(run: RunRecord): void {
  delete run.pinned;
  delete run.pinnedAt;
}

function parseSeq(line: string): number | undefined {
  if (line.trim() === '') return undefined;
  try {
    const seq = (JSON.parse(line) as { seq?: unknown }).seq;
    return typeof seq === 'number' ? seq : undefined;
  } catch {
    return undefined;
  }
}

function eventTextFragments(event: Record<string, unknown>): string[] {
  const fragments: string[] = [];
  for (const key of ['text', 'result', 'message'] as const) {
    const value = event[key];
    if (typeof value === 'string') fragments.push(value);
  }
  const item = event.item;
  if (item && typeof item === 'object' && (item as Record<string, unknown>).kind !== 'reasoning') {
    const it = item as Record<string, unknown>;
    for (const key of ['text', 'title', 'output'] as const) {
      const value = it[key];
      if (typeof value === 'string') fragments.push(value);
    }
    if (typeof it.input === 'string') {
      fragments.push(it.input);
    } else if (it.input !== undefined) {
      try {
        fragments.push(JSON.stringify(it.input).slice(0, MAX_TOOL_INPUT_HAYSTACK_CHARS));
      } catch {
        // circular input — skip it
      }
    }
  }
  return fragments;
}

/**
 * Where a CREATION CLAIM may come from — the trust boundary the created tier was missing.
 *
 * `CREATED_PR_RE` used to be matched against everything an event carried, tool OUTPUT included,
 * so a transcript that merely QUOTES a `gh pr create` line handed the run a PR it never opened.
 * Not hypothetical: the task that fixed the reference chips printed another run's stored events
 * while investigating them, and cezar read `"title": "Ran gh pr create --repo …"` out of that
 * dump and adopted a PR from a DIFFERENT repository as its own — permanently, because the first
 * created URL wins and the real `gh pr create` that followed was never looked at.
 *
 * So the claim must come from the agent's own words, or from the tool title cezar itself renders
 * from the command it saw run. Tool output and tool input are the transcript of the world, not a
 * statement about this run. The URL is still read from the whole event — `gh` prints it in the
 * output — because it is the CLAIM that needs a trustworthy source, not the link.
 */
function eventCreationClaimFragments(event: Record<string, unknown>): string[] {
  const fragments: string[] = [];
  // A `tool-result` event's `result` IS raw command output; on every other event the top-level
  // text is the agent's own.
  if (event.type !== 'tool-result') {
    for (const key of ['text', 'result', 'message'] as const) {
      const value = event[key];
      if (typeof value === 'string') fragments.push(value);
    }
  }
  const item = event.item;
  if (item && typeof item === 'object') {
    const it = item as Record<string, unknown>;
    if (it.kind === 'message' && it.role === 'assistant' && typeof it.text === 'string') {
      fragments.push(it.text);
    }
    if (it.kind === 'tool' && typeof it.title === 'string') fragments.push(it.title);
  }
  return fragments;
}

/** Agent-authored event text, matching the trust boundary used by task markers.
 * Tool titles, inputs, and outputs remain visible to the referenced-URL tier,
 * but must never promote an issue into the shared `issueNumber` field (#538). */
function eventAgentTextFragments(event: Record<string, unknown>): string[] {
  const fragments: string[] = [];
  for (const key of ['text', 'result'] as const) {
    const value = event[key];
    if (typeof value === 'string') fragments.push(value);
  }
  const item = event.item;
  if (item && typeof item === 'object') {
    const it = item as Record<string, unknown>;
    if (it.kind === 'message' && it.role === 'assistant' && typeof it.text === 'string') {
      fragments.push(it.text);
    }
  }
  return fragments;
}

/**
 * The referenced tier's resolution rule, shared by the PR and issue janitors:
 * a marker-declared number (spec 2026-07-18-task-ref-markers) owns the answer
 * outright — only a candidate URL ending in that number resolves, and a
 * contradiction clears the chip. Without a declaration: one distinct URL is
 * the subject; among several, the one whose number the task prompt names (and
 * only when exactly one matches); otherwise ambiguous — no chip beats a wrong
 * chip.
 *
 * Whatever that produces is then repo-scoped (#945): a winner from another repository that the
 * prompt does not corroborate is vetoed — see `isRepoScopedRef`. The veto is applied to the
 * RESULT rather than to the candidate list on purpose, so the guard stays strictly subtractive:
 * filtering first would let a project-local candidate win a two-candidate race today's rule calls
 * ambiguous, which is a wider behavior change than the defect warrants. As written this function
 * can only ever lose a value, never gain one.
 */
function resolveReferencedRef(
  candidates: string[],
  task: string,
  declared?: number,
  handle?: RepoHandle | null,
): string | undefined {
  const resolved = resolveCandidate(candidates, task, declared);
  if (resolved === undefined) return undefined;
  return isRepoScopedRef(resolved, task, handle) ? resolved : undefined;
}

/** The pre-#945 resolution rule, unchanged — see `resolveReferencedRef` for the contract. */
function resolveCandidate(candidates: string[], task: string, declared?: number): string | undefined {
  if (declared !== undefined) return candidates.find((url) => url.endsWith(`/${declared}`));
  if (candidates.length === 1) return candidates[0];
  const named = candidates.filter((url) => {
    const num = url.split('/').pop() ?? '';
    // `\d` boundaries only: they reject `170` inside `4170` yet still match a
    // number written as `#4170`, ` 4170`, or inside a pasted `…/pull/4170`.
    return num !== '' && new RegExp(`(?<!\\d)#?${num}(?!\\d)`).test(task);
  });
  return named.length === 1 ? named[0] : undefined;
}

/** The number a forge URL's last segment names (`…/pull/402` → 402), or undefined. */
function refUrlNumber(url: string | undefined): number | undefined {
  if (!url) return undefined;
  const n = Number(url.split('/').pop());
  return Number.isInteger(n) && n > 0 && n < MAX_REF ? n : undefined;
}

const PR_REF_CAP = 8;
/** Which association speaks for the task; shared with the attention list (`currentTaskPr`). */
const PR_REF_RANK = RUN_PR_REF_RANK;

function legacyPrRefs(run: RunRecord): RunPrRef[] {
  const at = run.createdAt;
  const refs: RunPrRef[] = [];
  const created = refUrlNumber(run.pullRequestUrl);
  if (created !== undefined) refs.push({ number: created, url: run.pullRequestUrl, origin: 'created', at });
  const declared = run.markerRefs?.pr;
  const referenced = refUrlNumber(run.referencedPullRequestUrl);
  if (declared !== undefined) {
    refs.push({
      number: declared,
      ...(referenced === declared && run.referencedPullRequestUrl
        ? { url: run.referencedPullRequestUrl }
        : {}),
      origin: 'marker',
      at,
    });
  }
  else if (referenced !== undefined && referenced !== created) refs.push({ number: referenced, url: run.referencedPullRequestUrl, origin: 'legacy', at });
  if (run.prNumber !== undefined && !refs.some((ref) => ref.number === run.prNumber)) {
    refs.push({ number: run.prNumber, origin: 'derived', at });
  }
  return refs;
}

function primaryPrRef(refs: RunPrRef[]): RunPrRef | undefined {
  return refs.reduce<RunPrRef | undefined>((best, ref) =>
    !best || PR_REF_RANK[ref.origin] < PR_REF_RANK[best.origin] ? ref : best,
  undefined);
}

function appendPrRefToRun(run: RunRecord, ref: Omit<RunPrRef, 'at'> & { at?: string }): boolean {
  const hadList = !!run.prRefs;
  const refs = run.prRefs ?? legacyPrRefs(run);
  const at = ref.at ?? new Date().toISOString();
  const existing = refs.find(
    (candidate) =>
      candidate.number === ref.number &&
      (!candidate.url || !ref.url || candidate.url === ref.url),
  );
  let changed = !hadList;
  if (existing) {
    if (PR_REF_RANK[ref.origin] < PR_REF_RANK[existing.origin]) {
      existing.origin = ref.origin;
      changed = true;
    }
    if (!existing.url && ref.url) {
      existing.url = ref.url;
      changed = true;
    }
    // Declared again (`CEZ:PR`): it is the task's current PR from now on (spec 2026-11-23-needs-you-triage).
    // Only a declaration: a patch re-sending `pullRequestUrl` is not news.
    if (ref.origin === 'marker' && Date.parse(at) > Date.parse(existing.at)) {
      existing.at = at;
      changed = true;
    }
  } else {
    refs.push({ ...ref, at });
    changed = true;
    while (refs.length > PR_REF_CAP) {
      const primary = primaryPrRef(refs);
      const removable = refs.findIndex((candidate) => candidate !== primary && candidate.origin === 'derived');
      refs.splice(removable >= 0 ? removable : primary ? refs.findIndex((candidate) => candidate !== primary) : 0, 1);
    }
  }
  run.prRefs = refs;
  const primary = primaryPrRef(refs);
  const nextNumber = primary?.number;
  if (run.prNumber !== nextNumber) changed = true;
  if (nextNumber === undefined) delete run.prNumber;
  else run.prNumber = nextNumber;
  return changed;
}

/**
 * The PR declaration the REFERENCED tier is allowed to act on.
 *
 * `CEZ:PR=N` means one of two things depending on when the agent writes it: on the way in it
 * names the PR the task is ABOUT, and once the task has opened a PR of its own the marker
 * contract asks it to re-declare with the new number ("Re-emit with the new number if the subject
 * changes (e.g. you open a PR later in the task)"). A declaration naming the PR this run CREATED
 * is therefore a statement about the CREATED tier, which `pullRequestUrl` already carries — and
 * feeding it to the referenced tier ERASES the about-PR, because `resolveReferencedRef` clears
 * the chip when no candidate matches the declared number (a task on #4326 that opened
 * #5366 dropped from two chips to one the moment it declared #5366).
 *
 * Both tiers stay true instead: the created PR is the created PR, and the reference resolves as
 * if that declaration had not been made — which is exactly what it was before the task opened
 * anything.
 */
function referencedPrDeclaration(run: RunRecord): number | undefined {
  const declared = run.markerRefs?.pr;
  if (declared === undefined) return undefined;
  return declared === refUrlNumber(run.pullRequestUrl) ? undefined : declared;
}

/**
 * The PR URL a creation phrase *introduces*, or undefined. The created URL is
 * the first one at or after the `CREATED_PR_RE` phrase — a PR the same event
 * merely referenced *earlier* (e.g. the issue's own linked `…/pull/1`) must not
 * be mistaken for the one just created (#495). Falls back to the last URL
 * *before* the phrase for `gh` orderings that print the URL first. Selection
 * only — the caller decides whether creation phrasing is present.
 */
function createdPrUrl(haystack: string): string | undefined {
  const phrase = CREATED_PR_RE.exec(haystack);
  if (!phrase) return undefined;
  const after = PR_URL_RE.exec(haystack.slice(phrase.index));
  if (after) return after[0];
  let before: string | undefined;
  for (const m of haystack.slice(0, phrase.index).matchAll(new RegExp(PR_URL_RE.source, 'g'))) {
    before = m[0];
  }
  return before;
}

/**
 * A `waiting` run whose session the inactivity timer closed: no process and no slot, but the same
 * state to the user, and a message reopens it (spec 2026-11-04-idle-closed-attention-state). An
 * auth park (`parked`, spec 2026-11-18-inline-account-reconnect) is this rest state too.
 */
export function isIdleParked(run: Pick<RunRecord, 'status' | 'idleClosedAt'>): boolean {
  return run.status === 'waiting' && run.idleClosedAt !== undefined;
}

export function authParkForAccount(run: Pick<RunRecord, 'status' | 'archived' | 'parked'>, provider: string, profileId: string) {
  const { parked } = run;
  return run.status === 'waiting' && !run.archived && parked?.kind === 'auth'
    && parked.provider === provider && parked.profileId === profileId ? parked : undefined;
}

/**
 * Reconcile one record just read off disk with the fact that whichever process wrote it is gone.
 *
 * Mutates and returns `run`. Extracted from `RunStore.open` so the read-only index reader
 * (`./run-index.ts`) answers the SAME question about a `running` row on disk. Two parsers that
 * disagree here is a visible bug, not an internal one: the cockpit would show a task as running
 * in the ⌘K index and failed the moment you opened it.
 *
 * `keepLive` (#367): leave `queued`/`running`/`waiting` untouched so the caller can recover them
 * (RunManager.recover re-queues queued runs, resumes interrupted ones). Without it — one-shot CLI
 * paths that never recover, and the index reader, which has no manager at all — live-looking runs
 * are marked failed so no ghost stays behind.
 */
export function reconcileLoadedRun(run: RunRecord, opts?: { keepLive?: boolean }): RunRecord {
  // A run that was live when the previous process exited can never finish —
  // surface that instead of a forever-"running" ghost. `review` survives
  // restarts on purpose: the gate is pure data (worktree + branch + record)
  // with no live process, so the diff panel, Send back (resume) and Draft PR
  // all still work.
  if (
    !opts?.keepLive &&
    (run.status === 'running' || run.status === 'queued' || run.status === 'waiting') &&
    // An idle-parked run has no process to lose: it is a rest state, not a ghost.
    !isIdleParked(run)
  ) {
    // A run parked on an unanswered `CEZ:ASK` still owes the user that question — the same
    // answer `RunManager.recover()` gives, so this reader and the manager agree on "needs you".
    const askParked = run.status === 'waiting' && (run.askParked === true || run.attentionRequest !== undefined);
    // A wait has no `finishedAt`, and a cold read persists nothing: `now` would move on every read.
    // A record from before `waitingSince` falls back to its last step, not its start.
    const lastStepAt = run.steps.flatMap((step) => step.finishedAt ?? step.startedAt ?? []).sort().at(-1);
    const stoppedAt = run.status === 'waiting' ? run.waitingSince ?? lastStepAt ?? run.startedAt ?? run.createdAt : new Date().toISOString();
    run.status = 'failed';
    run.error = 'interrupted — cezar process exited during the run';
    run.finishedAt = run.finishedAt ?? stoppedAt;
    // Stamped from `finishedAt`, so every cold read of the same record agrees on the instant.
    if (askParked) run.awaitingAnswerSince = run.finishedAt;
    for (const step of run.steps) {
      if (step.status === 'running' || step.status === 'waiting') step.status = 'failed';
    }
  }
  if (!['running', 'waiting', 'queued'].includes(run.status)) {
    run.activity = undefined;
    run.monitoringWakeAt = undefined;
  }
  // A pending usage-limit resume survives the restart on purpose (the wait can be
  // hours) — `RunManager.recover()` re-arms it from this field. It can only mean
  // anything on a `failed` run, so anywhere else it is stale bookkeeping.
  if (run.status !== 'failed') run.autoResumeAt = undefined;
  // Likewise an unanswered question only means anything on the `failed` run it stopped.
  if (run.status !== 'failed') run.awaitingAnswerSince = undefined;
  if (run.status !== 'failed' && run.status !== 'waiting') run.idleClosedAt = undefined;
  if (run.status !== 'done') run.quietSettledAt = undefined;
  if (run.status !== 'waiting') run.parked = undefined;
  if (run.status !== 'waiting' && run.awaitingAnswerSince === undefined) run.waitingSince = undefined;
  // The wake counter is intentionally process-local, so a restarted process
  // starts a fresh epoch instead of displaying a stale cap.
  run.monitoringWakeCapReached = undefined;
  // A mid-workflow ask park (#917) means nothing off a `waiting` run — including
  // the `failed` written just above for readers that do not recover.
  if (run.status !== 'waiting') run.askParked = undefined;
  if (run.status !== 'waiting') run.reviewParked = undefined;
  // A "Run First" place is a place in the QUEUE — the `failed` written above for readers that do
  // not recover gives it up, exactly as `updateRun` retires it on any other status. Left behind,
  // a later Continue would re-queue the run carrying a mark the user never renewed.
  if (run.status !== 'queued') run.promotedAt = undefined;
  if (run.status !== 'waiting') run.attentionRequest = undefined;
  if (run.status !== 'done') run.completionReason = undefined;
  // Heal a record written before `referencedPrDeclaration` existed: a task that re-declared
  // `CEZ:PR` with the PR it had just CREATED cleared the PR it was ABOUT, because no candidate
  // could match the created number. The evidence is all still on the record — only the
  // conclusion drawn from it was wrong — so re-resolve without that declaration instead of
  // asking for a migration. Deliberately one-directional: it only runs on a record that HAS no
  // referenced PR, so it can never take one away from a record written by an older cezar whose
  // candidate list no longer explains it. `prNumber` is not recoverable this way (the
  // declaration overwrote it) and is left alone — the restored URL is what paints the chip.
  if (
    run.referencedPullRequestUrl === undefined &&
    run.markerRefs?.pr !== undefined &&
    referencedPrDeclaration(run) === undefined
  ) {
    run.referencedPullRequestUrl = resolveReferencedRef(
      run.referencedPrCandidates ?? [],
      run.task,
      undefined,
    );
  }
  // Deliberately UNSCOPED by repo (#945), unlike every other `resolveReferencedRef` call. Neither
  // caller has a handle to pass: `RunStore.open` is synchronous and the handle costs a `gh` spawn
  // (which is why it is armed afterwards, by `setRepoHandle`), and the read-only index reader
  // (`./run-index.ts`) has no repo root at all. Passing `undefined` here is not a gap — it is the
  // no-handle path the guard is specified to take. The foreign-URL heal runs in `setRepoHandle`'s
  // sweep the moment the handle lands, and the index reader picks the healed values up from
  // `runs.json` on its next read.
  return run;
}

// Only paths whose owner has finished (or abandoned acquisition) enter this set.
// Never infer release from age: a paused active writer still owns it (see lockRunIndex).
const releasedIndexPaths = new Set<string>();
let indexCleanupTimer: NodeJS.Timeout | undefined;

function scheduleIndexCleanup(): void {
  if (indexCleanupTimer) return;
  indexCleanupTimer = setTimeout(() => {
    indexCleanupTimer = undefined;
    retryIndexCleanup();
  }, 100);
  indexCleanupTimer.unref();
}

function retryIndexCleanup(): void {
  for (const path of releasedIndexPaths) {
    try {
      rmSync(path, { force: true });
      releasedIndexPaths.delete(path);
    } catch { /* Keep ownership knowledge until I/O recovers. */ }
  }
  if (releasedIndexPaths.size) {
    // An idle owner must also unblock independent processes, without another local save.
    scheduleIndexCleanup();
  } else if (indexCleanupTimer) {
    clearTimeout(indexCleanupTimer);
    indexCleanupTimer = undefined;
  }
}

function releaseIndexPath(path: string): void {
  try { rmSync(path, { force: true }); } catch {
    releasedIndexPaths.add(path);
    // Schedule rather than retry immediately: repeated I/O failure must not hold up the
    // successful commit acknowledgment. There is no timer or extra I/O on healthy release.
    scheduleIndexCleanup();
  }
}

/** Linux `/proc/<pid>/stat` start time (field 22, clock ticks since boot); undefined where
 *  there is no procfs or the process is gone. Distinguishes a reused PID from its old owner. */
function processStartTime(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const value = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    return value && /^\d+$/.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** This boot: Linux's `boot_id`, else the boot instant in seconds (`~<epoch>`, jittery). */
function bootIdentity(): string {
  try {
    const id = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    if (id) return id;
  } catch { /* no procfs */ }
  return `~${Math.round(Date.now() / 1000 - uptime())}`;
}

function sameBoot(a: string, b: string): boolean {
  if (a.startsWith('~') && b.startsWith('~')) return Math.abs(Number(a.slice(1)) - Number(b.slice(1))) <= 120;
  return a === b;
}

/** Linux PID namespace (`pid:[<inode>]`); undefined without procfs. Hostnames do not separate
 *  namespaces: `--network host`, k8s `hostNetwork` and WSL beside Windows share one. */
function pidNamespace(): string | undefined {
  try { return readlinkSync('/proc/self/ns/pid'); } catch { return undefined; }
}

/** A ticket from another process view, or one left unreadable, has no PID evidence; one older
 *  than this is a crash leftover (a writer holds its ticket for milliseconds), e.g. from before a container restart. */
const FOREIGN_TICKET_STALE_MS = 5 * 60_000;

const runIndexTicketSchema = z.object({
  n: z.number().int().nonnegative().safe(),
  host: z.string(),
  ns: z.string().optional(),
  boot: z.string().min(1),
  start: z.string().optional(),
}).strict();

/** Synchronous Lamport bakery lock for the local index. Each contender publishes a unique
 * ticket before choosing its number, then waits for choosing/earlier tickets. Unlike a timed
 * lease, a paused live writer never loses ownership midway through read/merge/rename. Unique
 * names also make dead-process cleanup safe: no successor can own the path being removed.
 * A live PID is not proof of a live writer: a crashed writer's PID is often reused, in a
 * container by the restarted cezar itself (#1434 review). A ticket is dead, without guessing
 * from age, when it is from an earlier boot; when it names this PID and thread but is not the
 * ticket this thread is taking (acquisition is synchronous); when its PID is gone; or, on
 * Linux, when its recorded process start time no longer matches. PIDs mean nothing in another
 * process view (hostname, PID namespace or boot-id format differs), so such a ticket is only
 * reaped once older than FOREIGN_TICKET_STALE_MS; any other live PID waits/fails.
 * Contention blocks the event loop for at most the 2 s cap, deliberately: writes are a
 * millisecond read/merge/rename by a handful of local cockpits, and a strict creation must
 * not acknowledge before the index is durable.
 * All participants must use this protocol on a coherent local filesystem.
 */
function lockRunIndex(dataDir: string): () => void {
  retryIndexCleanup();
  const directory = join(dataDir, 'runs', '.index-writers');
  mkdirSync(directory, { recursive: true });
  const name = `${process.pid}-${threadId}-${randomUUID()}.ticket`;
  const path = join(directory, name);
  const tmp = `${path}.tmp`;
  const deadline = performance.now() + 2_000;
  const self = { host: hostname(), ns: pidNamespace(), boot: bootIdentity(), start: processStartTime(process.pid) };
  const publish = (n: number) => {
    const ticket = { n, host: self.host, ...(self.ns ? { ns: self.ns } : {}), boot: self.boot, ...(self.start ? { start: self.start } : {}) };
    writeFileSync(tmp, JSON.stringify(ticket), { encoding: 'utf8', flag: 'wx' });
    renameSyncWithRetry(tmp, path);
  };
  // Measured against our own just-published ticket: one filesystem clock, not this process's.
  const abandoned = (other: string) => statSync(path).mtimeMs - statSync(other).mtimeMs > FOREIGN_TICKET_STALE_MS;
  const tickets = (): Array<[string, number]> => {
    const result: Array<[string, number]> = [];
    for (const other of readdirSync(directory)) {
      if (!/^\d+-[\da-f-]+\.ticket$/.test(other)) continue;
      const otherPath = join(directory, other);
      try {
        let parsed: unknown;
        try { parsed = JSON.parse(readFileSync(otherPath, 'utf8')); } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
        }
        const ticket = runIndexTicketSchema.safeParse(parsed);
        if (!ticket.success) {
          // Fail closed, unless power loss left it empty or torn long ago.
          if (other !== name && abandoned(otherPath)) { rmSync(otherPath, { force: true }); continue; }
          throw new Error(`Invalid run-index ticket ${otherPath}`);
        }
        const number = ticket.data.n;
        if (other !== name) {
          if (ticket.data.host !== self.host || ticket.data.ns !== self.ns
            || ticket.data.boot.startsWith('~') !== self.boot.startsWith('~')) {
            if (abandoned(otherPath)) rmSync(otherPath, { force: true });
            else result.push([other, number]);
            continue;
          }
          const [pidPart, threadPart] = other.split('-');
          const pid = Number(pidPart);
          let dead = !sameBoot(ticket.data.boot, self.boot) // an earlier boot
            || (pid === process.pid && threadPart === String(threadId)); // an earlier incarnation
          if (!dead) {
            try { process.kill(pid, 0); } catch (error) {
              // EPERM means alive but inaccessible. It must still exclude us.
              dead = (error as NodeJS.ErrnoException).code === 'ESRCH';
            }
          }
          if (!dead && ticket.data.start !== undefined) {
            const current = processStartTime(pid);
            dead = current !== undefined && current !== ticket.data.start; // the PID was reused
          }
          if (dead) {
            rmSync(otherPath, { force: true });
            continue;
          }
        }
        result.push([other, number]);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return result;
  };
  try {
    publish(0); // choosing; visible before reading any other contender's ticket
    const number = Math.max(0, ...tickets().map(([, n]) => n)) + 1;
    if (!Number.isSafeInteger(number)) throw new Error('Run-index ticket overflow');
    publish(number);
    while (tickets().some(([other, n]) => other !== name &&
      (n === 0 || n < number || (n === number && other < name)))) {
      if (performance.now() >= deadline) throw new Error(`Timed out waiting for run-index writer (tickets in ${directory}; remove one only if its cezar is not running)`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
    return () => { releaseIndexPath(path); };
  } catch (error) {
    releaseIndexPath(path);
    releaseIndexPath(tmp);
    throw error;
  }
}

/**
 * File-backed run store: `runs.json` index (atomic tmp+rename writes, the
 * pattern from @cezar/core's IssueStore) plus one append-only NDJSON event
 * file per run. Also the in-process event bus the SSE endpoints subscribe to:
 * emits `('run', RunRecord)`, `('event', { runId, event: RunEvent })` and
 * `('artifacts', { runId, artifacts, truncated })`.
 */
export class RunStore extends EventEmitter {
  private runs = new Map<string, RunRecord>();
  private lifecycleObserver?: RunLifecycleObserver;
  private lifecycleSnapshots = new Map<string, RunLifecycleSnapshot>();

  /** Attaching establishes a baseline, never a backlog of historical notifications. */
  setLifecycleObserver(observer: RunLifecycleObserver | undefined): void {
    this.lifecycleObserver = observer;
    this.lifecycleSnapshots.clear();
    if (observer) for (const run of this.runs.values()) this.lifecycleSnapshots.set(run.id, runLifecycleSnapshot(run));
  }

  get hasLifecycleObserver(): boolean { return this.lifecycleObserver !== undefined; }

  private observeLifecycle(id: string, run: RunRecord | undefined): void {
    if (!this.lifecycleObserver) return;
    const before = this.lifecycleSnapshots.get(id);
    const after = run ? runLifecycleSnapshot(run) : undefined;
    // Advance before invoking any listener: a reentrant mutation sees the outer transition.
    if (after) this.lifecycleSnapshots.set(id, after);
    else this.lifecycleSnapshots.delete(id);
    try { this.lifecycleObserver(before, after, run ? 'change' : 'delete'); } catch { /* Capture cannot interrupt tasks. */ }
  }
  /** The backend of each run's latest session (`session.started`), naming its agent errors. */
  private sessionBackends = new Map<string, string>();
  private prOverflow = new Map<string, Set<string>>();
  /** Local snapshot at open/last successful save, for merging only our subsequent changes. */
  private persisted = new Map<string, string>();
  /** The index exactly as this process last wrote it (rows serialized, file identity stamped).
   *  While runs.json is still that write, a save skips re-reading and re-validating it. */
  private lastWrite: { stamp: string; rows: Map<string, IndexRow> } | undefined;
  /** Records preserved unread — see `SalvagedRecord`. Keyed like `runs`; an id is in one or the other. */
  private readonly salvaged = new Map<string, SalvagedRecord>();
  /** Ids this process removed on purpose — see `forget`, which is the only thing that writes it. */
  private forgotten = new Set<string>();
  private saveTimer: NodeJS.Timeout | null = null;
  private detached = false;
  // Preserve failed-load evidence even after a later save rewrites the index. A workspace
  // summary must not call an owner that silently dropped records a complete empty project.
  private indexReadHealth: { state: 'complete' | 'unavailable'; omittedRuns: number; reason?: string } = { state: 'complete', omittedRuns: 0 };

  getIndexReadHealth() { return { ...this.indexReadHealth }; }

  /** `runs/` or an event file is unwritable: events stay live-only instead of failing every run. */
  private eventsUnwritable = false;

  /** The repository this project IS (#945), armed after `open()` by `setRepoHandle`. Undefined
   *  until it arrives and `null` when it cannot be known — both mean "unscoped", which is
   *  exactly the pre-#945 behavior. */
  private repoHandle: RepoHandle | null | undefined;

  private constructor(private readonly dataDir: string) {
    super();
    this.setMaxListeners(100);
  }

  /** Stable identity for observers that outlive a store instance. */
  getDataDir(): string {
    return this.dataDir;
  }

  /** See `reconcileLoadedRun` for what `keepLive` (#367) decides about live-looking rows. */
  static open(dataDir: string, opts?: { keepLive?: boolean }): RunStore {
    const store = new RunStore(dataDir);
    // An uncreatable data dir (EPERM: Windows Controlled Folder Access, a read-only checkout) must
    // not kill boot — the desktop shell relaunches into the same project every time (5af5aec6).
    try {
      mkdirSync(join(dataDir, 'runs'), { recursive: true });
    } catch (err) {
      store.eventsUnwritable = true;
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[cez] cannot create ${join(dataDir, 'runs')} (${message}); task history in this project will not be saved`);
    }
    const indexPath = join(dataDir, 'runs.json');
    if (existsSync(indexPath)) {
      try {
        const raw = JSON.parse(readFileSync(indexPath, 'utf8'));
        if (Array.isArray(raw)) {
          // Per-record salvage: one element this version cannot read costs only itself. It is kept
          // verbatim under its header (see `SalvagedRecord`) so the next save carries it over and a
          // later version reads it again; an element without a usable header cannot be addressed
          // or ordered and is dropped, as the whole-array parse used to drop everything.
          let dropped = 0;
          for (const entry of raw) {
            const parsed = runRecordSchema.safeParse(entry);
            if (parsed.success) {
              // A readable copy wins over an unreadable one of the same id, whichever came first.
              store.salvaged.delete(parsed.data.id);
              store.persisted.set(parsed.data.id, JSON.stringify(parsed.data));
              store.runs.set(parsed.data.id, reconcileLoadedRun(parsed.data, opts));
              continue;
            }
            const header = salvageHeaderSchema.safeParse(entry);
            if (header.success && !store.runs.has(header.data.id)) store.salvaged.set(header.data.id, { ...header.data, raw: entry });
            else dropped++;
          }
          if (store.salvaged.size > 0 || dropped > 0) {
            const preserved = store.salvaged.size;
            console.warn(
              `[cez] runs.json: ${preserved} task record${preserved === 1 ? '' : 's'} this version cannot read ${preserved === 1 ? 'was' : 'were'} preserved unread` +
                (dropped > 0 ? `; ${dropped} without a usable id/createdAt header ${dropped === 1 ? 'was' : 'were'} dropped` : ''),
            );
            store.indexReadHealth = { state: 'complete', omittedRuns: preserved + dropped, reason: 'Some task records could not be read by this server' };
          }
          // Only behind an index that actually loaded — an unreadable one would orphan every layout.
          pruneOrphanLayouts(dataDir, new Set([...store.runs.keys(), ...store.salvaged.keys()]), ORPHAN_LAYOUT_GRACE_MS);
        } else {
          store.indexReadHealth = { state: 'unavailable', omittedRuns: 0, reason: 'Task index could not be loaded by this server' };
        }
      } catch {
        store.indexReadHealth = { state: 'unavailable', omittedRuns: 0, reason: 'Task index could not be loaded by this server' };
        // corrupt index — start fresh; event files stay on disk untouched
      }
    }
    return store;
  }

  /**
   * Tell the store which repository this project IS (#945), so the referenced tier stops adopting
   * another repo's PR/issue as the task's subject. See `isRepoScopedRef` for the rule.
   *
   * A setter rather than an `open()` option because `open()` is synchronous and the handle costs a
   * `gh` spawn: callers arm this in the background so boot never waits on the network. `null` is a
   * first-class answer meaning "cannot be known" (no `gh`, no remote, a non-git root) and leaves
   * the store in exactly its pre-#945 behavior.
   *
   * Arming also HEALS records already poisoned by the un-scoped rule, on the `reconcileLoadedRun`
   * precedent: the evidence is all still on the record (`referenced*Candidates`), only the
   * conclusion drawn from it was wrong, so re-deciding beats asking for a migration. It rewrites
   * values, never the format, and is one-directional by construction — see `rescopeRun`.
   */
  setRepoHandle(handle: RepoHandle | null): void {
    this.repoHandle = handle;
    if (!handle) return; // nothing to prove foreign against
    // `touch` per healed run: the cockpit is already live when the handle lands, so a corrected
    // chip has to reach the open page over SSE, not just the next `runs.json` write.
    for (const run of this.runs.values()) {
      if (this.rescopeRun(run)) this.touch(run);
    }
  }

  /**
   * Drop this run's referenced PR/issue if the project's handle proves it foreign and the prompt
   * does not corroborate it (#945). Returns whether anything changed.
   *
   * One-directional by construction: it only ever clears fields, so a record written by an older
   * cezar — or read by one after this ran — is never worse off, and a downgrade sees a record whose
   * format is untouched and whose cleared fields were already optional.
   */
  private rescopeRun(run: RunRecord): boolean {
    let changed = false;
    if (
      run.referencedPullRequestUrl &&
      !isRepoScopedRef(run.referencedPullRequestUrl, run.task, this.repoHandle)
    ) {
      // The marker ref took this URL from the referenced tier; it is just as foreign there.
      for (const ref of run.prRefs ?? []) {
        if (ref.origin === 'marker' && ref.url === run.referencedPullRequestUrl) delete ref.url;
      }
      run.referencedPullRequestUrl = undefined;
      changed = true;
    }
    if (
      run.referencedIssueUrl &&
      !isRepoScopedRef(run.referencedIssueUrl, run.task, this.repoHandle)
    ) {
      run.referencedIssueUrl = undefined;
      changed = true;
      // Take back the number this janitor seeded from that very URL — the same revoke
      // `trackReferencedIssues` performs when ambiguity clears a resolution. A `prNumber`-style
      // number the prompt, namer or a marker owns is NOT ours to touch, which is exactly what
      // `referencedIssueNumberSeeded` records.
      if (run.referencedIssueNumberSeeded) {
        run.issueNumber = undefined;
        run.referencedIssueNumberSeeded = undefined;
      }
    }
    return changed;
  }

  listRuns(): RunRecord[] {
    return [...this.runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Fresh durable evidence for receipt reconciliation; never replaces live in-memory runs. */
  listPersistedRuns(): RunRecord[] {
    return listPersistedRunsIn(this.dataDir);
  }

  getRun(id: string): RunRecord | undefined {
    return this.runs.get(id);
  }

  createRun(input: {
    id?: string;
    title: string;
    workflow: string;
    task: string;
    model?: string;
    reasoningEffort?: string;
    runner?: RunnerId;
    /** Composer's per-task agent account (spec 2026-07-29-agent-profiles). */
    agentProfile?: string;
    agentProfileAddedAt?: string;
    agentProfileIncarnation?: string;
    /** Resolved task tags (spec 2026-11-23-task-tags); empty or absent stores nothing. */
    tags?: RunRecord['tags'];
    fallbackPolicy?: RunRecord['fallbackPolicy'];
    generateFollowups?: boolean;
    autonomous?: boolean;
    dispatchAuthorized?: boolean;
    worktree?: false;
    groupId?: string;
    variant?: string;
    steps: Array<Pick<StepState, 'id' | 'name' | 'kind'>>;
  }): RunRecord {
    const run: RunRecord = {
      id: input.id ?? randomUUID(),
      // Scrubbed on the way in, exactly as `updateRun` scrubs it on the way
      // through (#456 review) — a token pasted into the prompt otherwise sat
      // verbatim in `runs.json` from creation. `task` is deliberately NOT
      // scrubbed: it is the user's own prompt and is replayed into `{{task}}`
      // when a queued run is revived after a restart (#367), so redacting it
      // would corrupt the revived run.
      title: this.redactText(input.title),
      workflow: input.workflow,
      task: input.task,
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      runner: input.runner,
      agentProfile: input.agentProfile,
      ...(input.agentProfileAddedAt !== undefined ? { agentProfileAddedAt: input.agentProfileAddedAt } : {}),
      ...(input.agentProfileIncarnation !== undefined ? { agentProfileIncarnation: input.agentProfileIncarnation } : {}),
      ...(input.tags && input.tags.length > 0 ? { tags: input.tags.map((tag) => ({ ...tag })) } : {}),
      fallbackPolicy: input.fallbackPolicy,
      generateFollowups: input.generateFollowups,
      autonomous: input.autonomous,
      ...(input.dispatchAuthorized !== undefined ? { dispatchAuthorized: input.dispatchAuthorized } : {}),
      worktree: input.worktree,
      groupId: input.groupId,
      variant: input.variant,
      status: 'queued',
      createdAt: new Date().toISOString(),
      tokensUsed: 0,
      archived: false,
      steps: input.steps.map((s) => ({
        ...s,
        status: 'pending',
        iterations: 0,
        tokensUsed: 0,
      })),
    };
    // A prompt that pastes a PR or issue URL is already about that item — seed
    // both referenced tiers so queued runs can expose the reference before the
    // first agent event (#407, #554).
    this.trackReferencedPrs(run, input.task);
    this.trackReferencedIssues(run, input.task);
    this.runs.set(run.id, run);
    this.pruneOldRuns();
    this.touch(run);
    return run;
  }

  updateRun(id: string, patch: Partial<Omit<RunRecord, 'id' | 'steps'>>): RunRecord | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    const wasLive = LIVE_STATUSES.has(run.status);
    if (Object.prototype.hasOwnProperty.call(patch, 'issueNumber')) {
      delete run.referencedIssueNumberSeeded;
    }
    const normalized = { ...patch };
    const resultingStatus = normalized.status ?? run.status;
    if (resultingStatus !== 'waiting') normalized.attentionRequest = undefined;
    if (resultingStatus !== 'done') normalized.completionReason = undefined;
    if (normalized.status && normalized.status !== 'done') normalized.quietSettledAt = undefined;
    if (normalized.status && !['running', 'waiting', 'queued'].includes(normalized.status)) {
      normalized.activity = undefined;
      normalized.monitoringWakeAt = undefined;
      normalized.monitoringWakeCapReached = undefined;
    }
    // …and the mirror image for the usage-limit resume (spec
    // 2026-08-03-auto-resume-after-usage-limit): it is a promise made ABOUT a failed run, so a
    // run coming back to life — the resume itself, a user Continue, a re-queue — retires it.
    // The manager's timer re-checks the record before it fires, so a cleared field is enough.
    if (normalized.status && ['running', 'waiting', 'queued'].includes(normalized.status)) {
      normalized.autoResumeAt = undefined;
    }
    // The mid-workflow ask park (#917) is a flavour of `waiting` and nothing else:
    // answering it (`running`), cancelling, failing and settling all retire it, so
    // enforcing the invariant here spares every one of those callers the bookkeeping.
    if (normalized.status && normalized.status !== 'waiting') {
      normalized.askParked = undefined;
      normalized.reviewParked = undefined;
    }
    // "Run First" (brief 2026-09-23-queued-task-run-next) is a place in the QUEUE, so any run
    // leaving it — starting, cancelled, failed — gives the place up. A run that later comes back
    // (a Continue deferred for capacity, a usage-limit send-back) re-enters at the tail like
    // everyone else instead of silently jumping the line on a stale mark.
    if (normalized.status && normalized.status !== 'queued') {
      normalized.promotedAt = undefined;
    }
    // An unanswered question belongs to the `failed` run its closed session left behind: the
    // Continue that answers it (`running`/`queued`), and every settlement, retire it.
    if (normalized.status && normalized.status !== 'failed') {
      normalized.awaitingAnswerSince = undefined;
      // An idle park keeps its marker through its own `waiting` writes; a reopen retires it. An auth
      // park closes its session as it parks, so it stamps the marker in its own transition.
      if ((normalized.status !== 'waiting' || run.status !== 'waiting') && !(normalized.status === 'waiting' && normalized.parked)) {
        normalized.idleClosedAt = undefined;
      }
    }
    // An auth park (spec 2026-11-18-inline-account-reconnect) lasts exactly as long as its wait:
    // a Continue, a cancel or a resume retires it without the caller's help.
    if (normalized.status && normalized.status !== 'waiting') normalized.parked = undefined;
    // Stamped here so no park site can forget it; every wait reaches the record through this line.
    if (resultingStatus === 'waiting') {
      const requestId = 'attentionRequest' in normalized ? normalized.attentionRequest?.requestId : run.attentionRequest?.requestId;
      if (run.status !== 'waiting' || run.waitingSince === undefined || requestId !== run.attentionRequest?.requestId) {
        normalized.waitingSince = new Date().toISOString();
      }
    } else if (('awaitingAnswerSince' in normalized ? normalized.awaitingAnswerSince : run.awaitingAnswerSince) === undefined) {
      normalized.waitingSince = undefined;
    }
    // Seed the list from the old values BEFORE applying a patch. Callers that update a scalar
    // projection often provide the replacement URL/number in the same patch; seeding afterward
    // would make the historical association unrecoverable.
    if (!run.prRefs && !normalized.prRefs) run.prRefs = legacyPrRefs(run);
    // Counted on the transition only (#1438); an auto-resumed attempt failing again repeats a failure already counted.
    // An idle close is not a failure (spec 2026-11-04-idle-closed-attention-state).
    if (
      normalized.status === 'failed' &&
      run.status !== 'failed' &&
      run.autoResumeAttempts === undefined &&
      normalized.idleClosedAt === undefined
    ) {
      const kind = failureKind(normalized.error ?? run.error);
      if (kind) track('task_failed', { label: taskFailedLabel(run.runner, kind) });
    }
    Object.assign(run, this.redactPatch(normalized, id));
    // Keep legacy writers (including workflow resume/naming paths) in sync without requiring
    // every caller to know about the additive list. The list's provenance still decides the
    // compatibility scalar, so an inferred number cannot displace a declared/created one.
    if (normalized.pullRequestUrl) {
      const number = refUrlNumber(normalized.pullRequestUrl);
      if (number !== undefined) appendPrRefToRun(run, { number, url: normalized.pullRequestUrl, origin: 'created' });
    }
    if (normalized.prNumber !== undefined) {
      appendPrRefToRun(run, { number: normalized.prNumber, origin: 'derived' });
    }
    this.touch(run);
    // A run joins its retention pool when it settles (provenance is written by then).
    // Spared this pass: the settle path still writes to it.
    if (wasLive && !LIVE_STATUSES.has(run.status)) {
      forgetRunToken(id);
      this.pruneOldRuns(id);
    }
    return run;
  }

  /**
   * Scrub the free-text fields of a record patch (#427 review). Redacting only
   * events left a hole: `titleSummary` is derived from the RAW first agent turn
   * and `error` from raw process output, so a token the agent echoed was
   * `[REDACTED]` in the NDJSON yet verbatim in `runs.json` — the file the "no
   * secrets in state files" rule names explicitly. Protect the text fields
   * without changing the IDs and protocol values needed to continue the run.
   *
   * `StepState.error` is the step-level counterpart and is scrubbed the same
   * way in `updateStep` — `run.ts` feeds the SAME `err.message` string to both
   * calls, so redacting only the run-level copy left the token verbatim one
   * field away (#456 review). An agent switch's saved `continuationInput.prompt`
   * is scrubbed too, like a step's `freshPrompt` (#2526).
   */
  private redactPatch(
    patch: Partial<Omit<RunRecord, 'id' | 'steps'>>,
    runId: string,
  ): Partial<Omit<RunRecord, 'id' | 'steps'>> {
    if (!this.publicationForRun(runId)) return patch;
    const out = { ...patch };
    for (const field of ['title', 'titleSummary', 'error'] as const) {
      const value = out[field];
      if (typeof value === 'string') out[field] = this.redactText(value, runId);
    }
    // Read back only to revive a switch after a restart; the live switch keeps its own copy.
    const input = out.agentSwitch?.continuationInput;
    if (input) out.agentSwitch = { ...out.agentSwitch!, continuationInput: { ...input, prompt: this.redactText(input.prompt, runId) } };
    if (out.attentionRequest) out.attentionRequest = { ...out.attentionRequest, questions: out.attentionRequest.questions.map(q => ({ ...q, question: this.redactText(q.question, runId), ...(q.options ? { options: q.options.map(o => ({ ...o, label: this.redactText(o.label, runId), ...(o.description ? { description: this.redactText(o.description, runId) } : {}) })) } : {}) })) };
    if (out.dispatch) {
      const { report, pendingReports, pendingAsk } = out.dispatch;
      out.dispatch = {
        ...out.dispatch,
        ...(report ? { report: this.redactDispatchReport(runId, report) } : {}),
        ...(pendingReports ? {
          pendingReports: pendingReports.map((entry) => ({
            ...entry, title: this.redactText(entry.title, runId),
            report: this.redactDispatchReport(runId, entry.report),
          })),
        } : {}),
        ...(pendingAsk ? {
          pendingAsk: { ...pendingAsk, questions: pendingAsk.questions.map((text) => this.redactText(text, runId).slice(0, 400)) },
        } : {}),
      };
    }
    return out;
  }

  /** Keep structured report fields valid after replacing text with a redaction marker. */
  redactDispatchReport(runId: string, report: DispatchReport): DispatchReport {
    const text = (value: string, limit: number) => this.redactText(value, runId).slice(0, limit);
    const list = (values: string[]) => values.map((value) => text(value, 400));
    return {
      ...report,
      result: text(report.result, 4000),
      evidence: list(report.evidence),
      errors: list(report.errors),
      side_effects: list(report.side_effects),
      suggestions: list(report.suggestions),
      ...(report.recommended_next_action !== undefined
        ? { recommended_next_action: text(report.recommended_next_action, 1000) }
        : {}),
    };
  }

  /**
   * Step-level counterpart of `redactPatch` (#456 review). `error` and `freshPrompt` are the
   * free-text `StepState` fields — `error` is set from raw `err.message` /process
   * output (`run.ts` `finishStep`), and `touch()` fans the whole record out
   * over SSE, so an unscrubbed copy leaked to `runs.json` AND to the browser.
   * The remaining fields are ids, enums, counters and timestamps.
   */
  private redactStepPatch(patch: Partial<Omit<StepState, 'id'>>, runId: string): Partial<Omit<StepState, 'id'>> {
    if (!this.publicationForRun(runId)) return patch;
    return {
      ...patch,
      ...(typeof patch.error === 'string' ? { error: this.redactText(patch.error, runId) } : {}),
      ...(typeof patch.freshPrompt === 'string' ? { freshPrompt: this.redactText(patch.freshPrompt, runId) } : {}),
    };
  }

  /** Insert dynamic harness phases before pending steps. Continue must append after a failed walk. */
  addStep(runId: string, step: Pick<StepState, 'id' | 'name' | 'kind'> & Partial<Pick<StepState, 'model' | 'startNewSession' | 'freshContext'>>): void {
    const run = this.runs.get(runId);
    if (!run || run.steps.some((s) => s.id === step.id)) return;
    const created: StepState = { ...step, status: 'pending', iterations: 0, tokensUsed: 0 };
    const firstPending = run.harness ? run.steps.findIndex((s) => s.status === 'pending') : -1;
    if (firstPending === -1) run.steps.push(created);
    else run.steps.splice(firstPending, 0, created);
    this.touch(run);
  }

  /**
   * Replace the step list of a run that has not started any step yet (#1078): a queued run whose
   * workflow changed on disk is re-resolved at dequeue, and the step rail must show the steps
   * that will actually run. Refused (returns false) once any step has left `pending`, so a run
   * with history can never have it rewritten.
   */
  replacePendingSteps(runId: string, steps: Array<Pick<StepState, 'id' | 'name' | 'kind'>>): boolean {
    const run = this.runs.get(runId);
    if (!run || run.steps.some((s) => s.status !== 'pending' || s.iterations > 0)) return false;
    run.steps = steps.map((s) => ({ ...s, status: 'pending', iterations: 0, tokensUsed: 0 }));
    this.touch(run);
    return true;
  }

  updateStep(runId: string, stepId: string, patch: Partial<Omit<StepState, 'id'>>): void {
    const run = this.runs.get(runId);
    const step = run?.steps.find((s) => s.id === stepId);
    if (!run || !step) return;
    if ('sessionId' in patch && step.sessionId !== patch.sessionId) {
      const { sessionId } = patch;
      const alias = sessionId === undefined ? undefined :
        run.steps.find((candidate) => candidate.sessionId === sessionId)?.publicSessionId
          ?? this.publicationForRun(runId)?.publicReference(sessionId);
      step.publicSessionId = alias === sessionId ? undefined : alias;
    }
    Object.assign(step, this.redactStepPatch(patch, runId));
    run.tokensUsed = run.steps.reduce((sum, s) => sum + s.tokensUsed, 0);
    const startedAgentSteps = run.steps.filter((candidate) => candidate.kind === 'agent' && candidate.iterations > 0);
    const directionalComplete =
      startedAgentSteps.length > 0 &&
      startedAgentSteps.every(
        (candidate) =>
          candidate.usageInvocationsStarted !== undefined &&
          candidate.usageInvocationsObserved !== undefined &&
          candidate.usageInvocationsObserved > 0 &&
          candidate.usageInvocationsStarted === candidate.usageInvocationsObserved &&
          candidate.usageTurnsStarted !== undefined &&
          candidate.usageTurnsRecorded !== undefined &&
          candidate.usageTurnsStarted > 0 &&
          candidate.usageTurnsStarted === candidate.usageTurnsRecorded &&
          candidate.inputTokens !== undefined &&
          candidate.outputTokens !== undefined,
      );
    run.inputTokens = directionalComplete
      ? startedAgentSteps.reduce((sum, candidate) => sum + (candidate.inputTokens ?? 0), 0)
      : undefined;
    run.outputTokens = directionalComplete
      ? startedAgentSteps.reduce((sum, candidate) => sum + (candidate.outputTokens ?? 0), 0)
      : undefined;
    // Same completeness gate as input/output: a partial cache sum would undercount silently.
    run.cacheReadTokens = directionalComplete && startedAgentSteps.some((candidate) => candidate.cacheReadTokens !== undefined)
      ? startedAgentSteps.reduce((sum, candidate) => sum + (candidate.cacheReadTokens ?? 0), 0)
      : undefined;
    run.cacheCreationTokens = directionalComplete && startedAgentSteps.some((candidate) => candidate.cacheCreationTokens !== undefined)
      ? startedAgentSteps.reduce((sum, candidate) => sum + (candidate.cacheCreationTokens ?? 0), 0)
      : undefined;
    const cost = run.steps.reduce((sum, s) => sum + (s.costUsd ?? 0), 0);
    // A reported zero is still a measurement; an unreported run is not free.
    run.costUsd = run.steps.some((s) => s.costUsd !== undefined) ? cost : undefined;
    this.touch(run);
  }

  /** The model the agent reports running, onto its step and the run summary (`reported-model.ts`). */
  private recordReportedModel(run: RunRecord, event: RunEvent): void {
    const step = typeof event.stepId === 'string' ? run.steps.find((s) => s.id === event.stepId) : undefined;
    if (!step) return;
    const next = foldReportedModel(step, event);
    if (!next) return;
    Object.assign(step, next);
    Object.assign(run, foldRunModels(run, step));
    this.touch(run);
  }

  /** Merge a live gauge reading (`usage-status`) onto the record; each field is the latest. */
  setLiveUsage(runId: string, status: AgentUsageStatus): void {
    const run = this.runs.get(runId);
    if (!run) return;
    // Per-request and per-turn token splits feed manager turn stats, not a task's header gauges.
    const { cacheWriteTokens: _write, turnTokens: _turn, ...gauges } = status;
    if (Object.keys(gauges).length === 0) return;
    run.liveUsage = { ...run.liveUsage, ...gauges, at: new Date().toISOString() };
    this.touch(run);
  }

  clearLiveUsage(runId: string): void {
    const run = this.runs.get(runId);
    if (!run || run.liveUsage === undefined) return;
    delete run.liveUsage;
    this.touch(run);
  }

  setArchived(id: string, archived: boolean): RunRecord | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    run.archived = archived;
    run.archivedAt = archived ? new Date().toISOString() : undefined;
    if (archived) {
      clearPendingAutoResume(run);
      clearAwaitingAnswer(run);
      clearPin(run);
    }
    this.touch(run);
    return run;
  }

  /** Pin one run to the top of this project's task list, or unpin it (#935). Mirrors
   *  `setArchived`: sets the fields, then persists + broadcasts via `touch`, so the updated
   *  record rides the existing `run` SSE with no new event. Idempotent — re-pinning a pinned
   *  run just re-stamps `pinnedAt`.
   *
   *  Unconditional by design, like `setUnread`: pinning is legal for every status, and WHICH
   *  runs are worth offering the action on is UI policy (`runActionFlags` in the cockpit). */
  setPinned(id: string, pinned: boolean): RunRecord | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    if (pinned) {
      run.pinned = true;
      run.pinnedAt = new Date().toISOString();
    } else {
      clearPin(run);
    }
    this.touch(run);
    return run;
  }

  /** Bulk-archive every finished run; returns how many were archived. */
  archiveFinished(): number {
    let count = 0;
    for (const run of this.runs.values()) {
      // An unanswered question is a gate, not an outcome — like `review`, the bulk sweep leaves it.
      if (
        !run.archived &&
        ['done', 'failed', 'cancelled'].includes(run.status) &&
        run.awaitingAnswerSince === undefined
      ) {
        run.archived = true;
        run.archivedAt = new Date().toISOString();
        clearPendingAutoResume(run);
        clearAwaitingAnswer(run);
        clearPin(run);
        this.touch(run);
        count++;
      }
    }
    return count;
  }

  /** Mark one run as read (#unread-done-items): stamp the read receipt now. Mirrors
   *  `setArchived` — sets the field then persists + broadcasts via `touch`, so the
   *  updated record rides the existing `run` SSE with no new event. Idempotent by
   *  design: opening an already-read thread just re-stamps a later `seenAt`. */
  setRead(id: string): RunRecord | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    run.seenAt = new Date().toISOString();
    this.touch(run);
    return run;
  }

  /** Mark one run as UNread (#775): drop the read receipt so the run rejoins the unread
   *  list. The inverse of `setRead` and, like it, `touch`es so the updated record rides the
   *  existing `run` SSE.
   *
   *  Deleting the field rather than adding a "manually unread" flag is the whole point:
   *  absent `seenAt` is ALREADY what every reader treats as unread (`isUnread` in the
   *  cockpit's read-state.ts, and `markAllRead`'s clause-for-clause copy of it below), so
   *  clearing needs no new state and writes a shape any older cezar already parses.
   *
   *  Deliberately unconditional: clearing a receipt is always a legal write, so this
   *  succeeds for an already-unread run (idempotent) and for statuses that can never wear
   *  the marker. WHETHER the action means anything for a given run is UI policy, and lives
   *  in the cockpit's `runActionFlags` — the same split the rest of the store keeps. */
  setUnread(id: string): RunRecord | undefined {
    const run = this.runs.get(id);
    if (!run) return undefined;
    delete run.seenAt;
    this.touch(run);
    return run;
  }

  /** Bulk mark-read: stamp every currently-unread finished run; returns the count.
   *  "Unread" here is the same rule the cockpit paints (`isUnread` in read-state.ts),
   *  clause for clause:
   *   - a `done` or `failed` run that finished and has not been seen since;
   *   - cancelled runs are never unread — you stopped them yourself;
   *   - archived ones never are either, since archiving is a stronger "done with this"
   *     than reading;
   *   - and a `failed` run with a pending `autoResumeAt` is not a done item AT ALL
   *     (`isScheduledResume`, spec 2026-08-03-auto-resume-after-usage-limit): it has an
   *     appointment to pick the work back up, so there is no outcome to have missed.
   *   - nor is a `failed` run still `awaitingAnswerSince` a question: it sits under
   *     "needs you", and its signal is that, not an unread outcome.
   *
   *  Keeping the two rules identical is what makes the returned count the number the
   *  cockpit's unread badge was showing. The `autoResumeAt` clause is the one that drifted
   *  (#803): `isUnread` gained it with auto-resume and this sweep did not, so a task waiting
   *  out a usage limit was uncounted by the badge but stamped read by the sweep — and this
   *  comment asserted an invariant the code no longer held.
   *
   *  This rule lives in two languages of the same repo, which is why it has now drifted
   *  once. The cockpit cannot import it (`packages/web` does not depend on the service, and
   *  should not), so a single definition would have to move to `packages/contract` — the one
   *  package both sides already import. Worth doing; deliberately not done here, because
   *  widening the contract package's remit from "shapes" to "behavior" is a design change
   *  that deserves its own review rather than riding along in a bug fix. Until then: EDIT
   *  BOTH, and the case-table tests on either side are what catch you if you don't. */
  markAllRead(): number {
    const now = new Date().toISOString();
    let count = 0;
    for (const run of this.runs.values()) {
      const unread =
        !run.archived &&
        (run.status === 'done' || run.status === 'failed') &&
        !(run.status === 'failed' && run.autoResumeAt !== undefined) &&
        !(run.status === 'failed' && run.awaitingAnswerSince !== undefined) &&
        run.finishedAt !== undefined &&
        (run.seenAt === undefined || run.seenAt < run.finishedAt);
      if (!unread) continue;
      run.seenAt = now;
      this.touch(run);
      count++;
    }
    return count;
  }

  private persistEvent(runId: string, event: RunEvent): void {
    const line = `${JSON.stringify(event)}\n`;
    if (!this.eventsUnwritable) {
      try {
        appendFileSync(this.eventsPath(runId), line, 'utf8');
      } catch (err) {
        // Access denied mid-session (macOS privacy prompt, EPERM on the file) degrades like `open`
        // does: a throw here 500'd the message the user was sending (telemetry 73c6e796). Anything
        // else — a removed project's ENOENT (#1105) — still throws.
        if (!isAccessDenied(err)) throw err;
        this.eventsUnwritable = true;
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[cez] cannot write task history (${message}); events stay live-only until it is writable again`);
      }
      return;
    }
    // Degraded (already warned): retry, so access granted mid-session starts persisting.
    try {
      mkdirSync(join(this.dataDir, 'runs'), { recursive: true });
      appendFileSync(this.eventsPath(runId), line, 'utf8');
      this.eventsUnwritable = false;
    } catch {
      // live-only — the SSE stream still carries it
    }
  }

  /**
   * Record a task's `CEZ:ASK` (Questions inbox spec), closing the open asks it replaces: the same
   * card id, or every header covered. Returns the asks it closed.
   */
  recordTaskAsk(runId: string, ask: TaskAskRecord): TaskAskRecord[] {
    const run = this.runs.get(runId);
    if (!run) return [];
    const head = reviewRunPrPin(run)?.headSha;
    const reviewHeadSha = head && /^[a-f0-9]{40}$/i.test(head) && isReviewPreview(ask.preview) ? head : undefined;
    const redacted: TaskAskRecord = {
      ...ask,
      questions: ask.questions.map((question) => ({
        ...question,
        question: this.redactText(question.question, runId),
        options: question.options.map((option) => ({
          ...option,
          label: this.redactText(option.label, runId),
          ...(option.description ? { description: this.redactText(option.description, runId) } : {}),
        })),
      })),
      ...(ask.preview ? { preview: redactPreview({
        ...ask.preview, ...(isReviewPreview(ask.preview) ? { reviewHeadSha } : {}),
      }, (text) => this.redactText(text, runId)) } : {}),
    };
    const replaced = new Set(asksReplacedBy(run.asks, redacted).map((old) => old.requestId));
    const at = new Date().toISOString();
    const closed: TaskAskRecord[] = [];
    const asks = (run.asks ?? []).map((old) => {
      if (!replaced.has(old.requestId)) return old;
      const next = { ...withoutPreview(old), closed: { reason: 'replaced' as const, at, replacedBy: ask.cardId ?? ask.requestId, replacedByRequestId: ask.requestId } };
      closed.push(next);
      return next;
    });
    const partly = asksPartlyReasked(run.asks, redacted);
    const capped = capTaskAsks([...asks, redacted], { reason: 'expired', at, detail: 'Too many newer questions in this task' });
    run.asks = capped.kept;
    closed.push(...capped.evicted);
    for (const old of closed) this.appendEvent(runId, { ...askClosedEvent(old.requestId, old.closed!) });
    // Partly re-asked: its other questions still need an answer, so it stays open, flagged.
    for (const { ask: old, headers } of partly) {
      this.flagTaskAsks(runId, (open) => open.requestId === old.requestId, {
        why: 'partly-reasked', detail: `a newer question asked ${headers.map((header) => `«${header}»`).join(', ')} again`, since: at,
      });
    }
    this.touch(run);
    this.emit('asks', { runId, closed });
    return closed;
  }

  /** Close the run's open asks that `select` picks, with an `ask.closed` event each. */
  closeTaskAsks(runId: string, select: (ask: TaskAskRecord) => boolean, closed: QuestionClosed, options?: { emitEvent?: boolean }): TaskAskRecord[] {
    const run = this.runs.get(runId);
    if (!run?.asks?.some((ask) => isOpenAsk(ask) && select(ask))) return [];
    const bounded: QuestionClosed = {
      ...closed,
      ...(closed.detail ? { detail: this.redactText(closed.detail, runId).slice(0, 300) } : {}),
      ...(closed.answer ? { answer: this.redactText(closed.answer, runId).slice(0, 4000) } : {}),
    };
    const keepPreview = bounded.reason === 'pr-ended' || bounded.prHeadMoved === true || bounded.detail === REREVIEW_PARK_DETAIL;
    const silent = options?.emitEvent === false;
    const done: TaskAskRecord[] = [];
    run.asks = run.asks.map((ask) => {
      if (!isOpenAsk(ask) || !select(ask)) return ask;
      const next = { ...(keepPreview ? ask : withoutPreview(ask)), closed: bounded, stale: undefined };
      done.push(next);
      return next;
    });
    if (!silent) {
      for (const ask of done) this.appendEvent(runId, { ...askClosedEvent(ask.requestId, bounded) });
    }
    this.touch(run);
    // Empty `closed` skips inbox propagate (manager copies stay), while listings omit the parked ask.
    this.emit('asks', { runId, closed: silent ? [] : done });
    return done;
  }

  /** Hide an unanswered review card from listings while a Re-review continue runs. Thread stays a form. */
  parkTaskAsks(runId: string, select: (ask: TaskAskRecord) => boolean): TaskAskRecord[] {
    return this.closeTaskAsks(runId, select, {
      reason: 'retracted',
      at: new Date().toISOString(),
      detail: REREVIEW_PARK_DETAIL,
    }, { emitEvent: false });
  }

  /** Restore parked Re-review cards (continue failed, or the task ended without a new CEZ:ASK). */
  reopenTaskAsks(runId: string, select: (ask: TaskAskRecord) => boolean): TaskAskRecord[] {
    const run = this.runs.get(runId);
    if (!run?.asks?.some((ask) => ask.closed && select(ask))) return [];
    const done: TaskAskRecord[] = [];
    run.asks = run.asks.map((ask) => {
      if (!ask.closed || !select(ask)) return ask;
      const { closed: _closed, ...rest } = ask;
      done.push(rest);
      return rest;
    });
    this.scheduleSave();
    this.emit('asks', { runId, closed: [] });
    this.emit('run', run);
    return done;
  }

  /** Flag open asks "may be out of date" (still open, still counted). A flagged ask keeps its first reason. */
  flagTaskAsks(runId: string, select: (ask: TaskAskRecord) => boolean, stale: QuestionStale): TaskAskRecord[] {
    const run = this.runs.get(runId);
    // The first flag stays, except that a partial re-ask names what changed more precisely than any other.
    const flaggable = (ask: TaskAskRecord) => isOpenAsk(ask) && (!ask.stale || stale.why === 'partly-reasked') && select(ask);
    if (!run?.asks?.some(flaggable)) return [];
    const flagged: TaskAskRecord[] = [];
    run.asks = run.asks.map((ask) => {
      if (!flaggable(ask)) return ask;
      const next = { ...ask, stale: { ...stale, detail: stale.detail.slice(0, 300) } };
      flagged.push(next);
      return next;
    });
    this.touch(run);
    this.emit('asks', { runId, closed: [] });
    return flagged;
  }

  /** Queue a note for the next Continue, or take (and clear) every queued one. */
  pushAskNote(runId: string, note: string): void {
    const run = this.runs.get(runId);
    if (!run) return;
    run.askNotes = [...(run.askNotes ?? []), note.slice(0, 1000)].slice(-TASK_ASK_NOTES_MAX);
    this.touch(run);
  }

  takeAskNotes(runId: string): string[] {
    const run = this.runs.get(runId);
    const notes = run?.askNotes ?? [];
    if (!run || notes.length === 0) return [];
    run.askNotes = undefined;
    this.touch(run);
    return notes;
  }

  /** A run that reached done, review or cancelled, or was archived, ends its open asks. `failed`
   *  does not: idle-closed and awaiting-answer runs can still be answered (#2286). A parked
   *  Re-review is restored instead: the continue ended without a new CEZ:ASK. */
  private endTaskAsks(run: RunRecord): void {
    const parked = new Set((run.asks ?? []).filter(isParkedRereview).map((ask) => ask.requestId));
    const how = run.archived ? 'archived' : ASK_ENDING_STATUSES.has(run.status) ? run.status : undefined;
    if (!how) {
      if (parked.size && run.status === 'failed') this.reopenTaskAsks(run.id, (ask) => parked.has(ask.requestId));
      return;
    }
    if (run.asks?.some((ask) => isOpenAsk(ask) && !parked.has(ask.requestId))) {
      this.closeTaskAsks(run.id, (ask) => !parked.has(ask.requestId), { reason: 'ended', at: new Date().toISOString(), detail: `Task ${how === 'review' ? 'ready for review' : how}` });
    }
    if (parked.size) this.reopenTaskAsks(run.id, (ask) => parked.has(ask.requestId));
  }

  appendEvent(runId: string, event: { type: string; stepId?: string; [key: string]: unknown }): RunEvent {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`unknown run: ${runId}`);
    this.drainStreamRedaction(runId, event);
    const seq = this.nextSeq(runId);
    // Scrub credentials before the event touches disk or the live wire (#427):
    // tool-result output is persisted verbatim and served back over the API, so
    // a secret in an agent's command output would otherwise land in `.ai/cezar/`.
    const full: RunEvent = this.redact({ ...event, seq, ts: new Date().toISOString() }, runId);
    // Sync append keeps event order without a write queue; local NDJSON
    // appends at agent-event rates are effectively free.
    this.persistEvent(runId, full);
    this.emit('event', { runId, event: full });
    if (full.type === 'session.started' && typeof full.backend === 'string') this.sessionBackends.set(runId, full.backend);
    if (full.type === 'session.started' || full.type === 'turn.completed') this.recordReportedModel(run, full);
    // A new step or Continue may run another backend: the last session's no longer names it.
    if (full.type === 'step-start') this.sessionBackends.delete(runId);
    if ((full.type === 'error' || full.type === 'session.error') && typeof full.message === 'string') {
      // The step's backend is recorded before spawn, so it names a session that failed before
      // `session.started` too — a per-step runner or a Continue override, not `run.runner`.
      const stepBackend = run.steps.find((s) => s.id === full.stepId)?.backend;
      reportAgentError(stepBackend ?? this.sessionBackends.get(runId) ?? run.runner, {
        type: full.type,
        message: full.message,
        fatal: full.fatal,
      });
    }
    if (this.janitorSettled(run)) return full;

    // The janitor trick: agents print the PR URL after `gh pr create` — the
    // first one spotted in the transcript becomes the run's PR link. Scans v1
    // fields AND nested v2 `item.*` content (#407). A URL without the created
    // phrasing still feeds the referenced tier (the PR the task is about) —
    // and the phrasing itself is only believed from a source that can speak
    // FOR this run (`eventCreationClaimFragments`), never from quoted output.
    const haystack = eventTextFragments(full).join(' ');
    const agentHaystack = eventAgentTextFragments(full).join(' ');
    // The creation CLAIM is read from a narrower source than the URL is
    // (`eventCreationClaimFragments`), which is why the two are searched
    // together rather than the haystack alone: the phrase must land in the
    // trusted prefix, and the link may come from anywhere after it.
    const claim = eventCreationClaimFragments(full).join(' ');
    if (haystack.length > 0) {
      let changed = false;
      if (!run.pullRequestUrl) {
        const created = CREATED_PR_RE.test(claim) ? createdPrUrl(`${claim} ${haystack}`) : undefined;
        if (created) {
          this.updateRun(runId, { pullRequestUrl: created });
          this.recordPrRef(runId, { number: refUrlNumber(created)!, url: created, origin: 'created' });
          // Adopting the created tier can RELEASE a declaration the referenced tier was holding
          // (see `referencedPrDeclaration`), so re-resolve here too: the about-PR must come back
          // whether the marker arrived before the creation evidence or after it.
          const resolved = resolveReferencedRef(
            run.referencedPrCandidates ?? [],
            run.task,
            referencedPrDeclaration(run),
            this.repoHandle,
          );
          if (resolved !== run.referencedPullRequestUrl) {
            run.referencedPullRequestUrl = resolved;
            changed = true;
          }
        } else if (PR_URL_RE.test(haystack) && this.trackReferencedPrs(run, haystack)) {
          changed = true;
        }
      }
      // Issue links feed their own referenced tier regardless of PR state —
      // a task that created a PR can still be ABOUT an issue
      // (spec 2026-07-21-report-ref-discovery).
      if (
        ISSUE_URL_RE.test(haystack) &&
        this.trackReferencedIssues(run, haystack, agentHaystack)
      ) {
        changed = true;
      }
      if (changed) this.touch(run);
    }
    return full;
  }

  /**
   * True when no event can change the janitor's answer any more: the created PR is adopted, and the
   * issue working set is capped so `trackReferencedIssues` could only re-derive what it already
   * stored — except seeding `issueNumber`, which stays open while that field is empty.
   */
  private janitorSettled(run: RunRecord): boolean {
    return (
      // A capped PR set stays open: a later `CEZ:PR` may name a URL printed after it (#2773).
      run.pullRequestUrl !== undefined &&
      (run.referencedIssueCandidates?.length ?? 0) >= MAX_PR_CANDIDATES &&
      !(run.markerRefs?.issue === undefined && run.referencedIssueUrl && run.issueNumber === undefined)
    );
  }

  /**
   * Fold every PR URL in `haystack` into the run's referenced-tier working
   * set and re-resolve `referencedPullRequestUrl` (spec
   * 2026-07-16-pr-autodiscovery). Mutates the record in place — the caller
   * owns persistence/fan-out — and reports whether anything changed.
   */
  private trackReferencedPrs(run: RunRecord, haystack: string): boolean {
    const seen = new Set(run.referencedPrCandidates ?? []);
    const before = seen.size;
    const declared = referencedPrDeclaration(run);
    for (const [url] of haystack.matchAll(new RegExp(PR_URL_RE.source, 'g'))) {
      if (seen.has(url)) continue;
      // The declared number owns the answer, so admitting it cannot widen the survey guard.
      if (seen.size < MAX_PR_CANDIDATES || (declared !== undefined && refUrlNumber(url) === declared)) {
        seen.add(url);
      } else {
        this.rememberPrOverflow(run.id, url);
      }
    }
    if (seen.size === before) return false;
    run.referencedPrCandidates = [...seen];
    run.referencedPullRequestUrl = resolveReferencedRef(
      run.referencedPrCandidates,
      run.task,
      declared,
      this.repoHandle,
    );
    const ref = run.prRefs?.find((r) => r.number === declared && !r.url);
    if (ref && run.referencedPullRequestUrl) ref.url = run.referencedPullRequestUrl;
    return true;
  }

  private rememberPrOverflow(runId: string, url: string): void {
    const overflow = this.prOverflow.get(runId) ?? new Set<string>();
    overflow.delete(url);
    overflow.add(url);
    if (overflow.size > MAX_PR_OVERFLOW) overflow.delete(overflow.values().next().value!);
    this.prOverflow.set(runId, overflow);
  }

  /**
   * The issue-side mirror of `trackReferencedPrs` (spec
   * 2026-07-21-report-ref-discovery): fold every issue URL in `haystack` into
   * the working set and re-resolve `referencedIssueUrl`. An unambiguous
   * resolution also seeds `issueNumber` when nothing owns that field yet —
   * marker and namer both outrank this janitor and overwrite it freely.
   */
  private trackReferencedIssues(
    run: RunRecord,
    haystack: string,
    seedHaystack = haystack,
  ): boolean {
    const seen = new Set(run.referencedIssueCandidates ?? []);
    const before = seen.size;
    for (const match of haystack.matchAll(new RegExp(ISSUE_URL_RE.source, 'g'))) {
      if (seen.size >= MAX_PR_CANDIDATES) break;
      seen.add(match[0]);
    }
    const candidatesChanged = seen.size !== before;
    if (candidatesChanged) run.referencedIssueCandidates = [...seen];
    const prev = run.referencedIssueUrl;
    run.referencedIssueUrl = resolveReferencedRef(
      run.referencedIssueCandidates ?? [],
      run.task,
      run.markerRefs?.issue,
      this.repoHandle,
    );
    let numberChanged = false;
    if (run.markerRefs?.issue === undefined && ISSUE_URL_RE.test(seedHaystack)) {
      if (run.referencedIssueUrl && run.issueNumber === undefined) {
        const n = Number(run.referencedIssueUrl.split('/').pop());
        if (Number.isInteger(n) && n > 0) {
          run.issueNumber = n;
          run.referencedIssueNumberSeeded = true;
          numberChanged = true;
        }
      } else if (!run.referencedIssueUrl && prev && run.referencedIssueNumberSeeded) {
        // Ambiguity revoked the resolution — take back the number this janitor
        // seeded from it. No chip beats a wrong chip.
        delete run.issueNumber;
        delete run.referencedIssueNumberSeeded;
        numberChanged = true;
      }
    }
    return candidatesChanged || run.referencedIssueUrl !== prev || numberChanged;
  }

  /**
   * Apply agent-declared reference markers (spec 2026-07-18-task-ref-markers).
   * Marker values are authoritative for the display tier: they overwrite the
   * regex/namer numbers, and a declared PR re-resolves the referenced URL
   * against the candidate working set — including down to `undefined` when no
   * candidate matches (a wrong chip is worse than no chip). The created tier
   * (`pullRequestUrl`) is deliberately untouched.
   *
   * One declaration is NOT a statement about the referenced tier: the number of the PR this run
   * itself created. See `referencedPrDeclaration` — the marker contract asks the agent to
   * re-declare after it opens a PR, and taking that literally cost the task the PR it was about.
   */
  applyMarkerRefs(runId: string, refs: { pr?: number; issue?: number }): RunRecord | undefined {
    const run = this.runs.get(runId);
    if (!run || (refs.pr === undefined && refs.issue === undefined)) return run;
    run.markerRefs = {
      ...run.markerRefs,
      ...(refs.pr !== undefined ? { pr: refs.pr } : {}),
      ...(refs.issue !== undefined ? { issue: refs.issue } : {}),
    };
    if (refs.issue !== undefined) {
      run.issueNumber = refs.issue;
      delete run.referencedIssueNumberSeeded;
    }
    if (run.markerRefs.pr !== undefined) {
      const declared = referencedPrDeclaration(run);
      const dropped = [...(this.prOverflow.get(runId) ?? [])].filter((url) => refUrlNumber(url) === declared);
      if (dropped.length > 0) {
        run.referencedPrCandidates = [...new Set([...(run.referencedPrCandidates ?? []), ...dropped])];
      }
      run.referencedPullRequestUrl = resolveReferencedRef(
        run.referencedPrCandidates ?? [],
        run.task,
        declared,
        this.repoHandle,
      );
    }
    // `prNumber` remains a compatibility projection; the ordered list decides which association
    // is primary, while `referencedPullRequestUrl` retains its existing marker semantics.
    if (refs.pr !== undefined) {
      const url = refUrlNumber(run.referencedPullRequestUrl) === refs.pr ? run.referencedPullRequestUrl : undefined;
      this.recordPrRef(runId, { number: refs.pr, ...(url ? { url } : {}), origin: 'marker' });
    }
    if (run.markerRefs.issue !== undefined) {
      run.referencedIssueUrl = resolveReferencedRef(
        run.referencedIssueCandidates ?? [],
        run.task,
        run.markerRefs.issue,
        this.repoHandle,
      );
    }
    this.touch(run);
    return run;
  }

  /** Record an authoritative PR association and recompute the compatibility scalar projection. */
  recordPrRef(runId: string, ref: Omit<RunPrRef, 'at'> & { at?: string }): RunRecord | undefined {
    const run = this.runs.get(runId);
    if (!run || !Number.isInteger(ref.number) || ref.number <= 0 || ref.number >= MAX_REF) return run;
    if (appendPrRefToRun(run, ref)) this.touch(run);
    return run;
  }

  /**
   * Fan an event out to live subscribers WITHOUT writing it to the NDJSON
   * file — the channel for coalesced `item.delta` flushes (protocol-v2
   * performance guardrail: raw deltas never hit disk; replay = the persisted
   * snapshots). Stamped with `seq`/`ts` like persisted lines so the live
   * wire keeps one ordering axis; the seq simply never appears in a replay
   * (gaps are fine — dedup compares with `>`).
   */
  emitEphemeral(runId: string, event: { type: string; stepId?: string; [key: string]: unknown }): RunEvent {
    this.drainStreamRedaction(runId, event);
    const full: RunEvent = this.redact({ ...event, seq: this.nextSeq(runId), ts: new Date().toISOString() }, runId);
    this.emit('event', { runId, event: full });
    return full;
  }

  private readonly streamRedaction = new StreamRedaction();

  private drainStreamRedaction(runId: string, event: { type: string; stepId?: string; [key: string]: unknown }): void {
    const publication = this.publicationForRun(runId);
    if (!publication) return;
    for (const tail of this.streamRedaction.drain(runId, event)) {
      // Bypass transform: a terminal proper prefix must be released, not held again.
      const safe = publication.redactEvent(tail);
      const full = { ...safe, seq: this.nextSeq(runId), ts: new Date().toISOString() };
      this.emit('event', { runId, event: full });
    }
  }

  private hostPublication: CredentialPublication | undefined;

  /**
   * Scrub known credential values / token shapes from an event before it is
   * persisted or fanned out. On by default; `CEZ_REDACT_SECRETS=0` opts out.
   */
  private redact(event: RunEvent, runId: string): RunEvent {
    const publication = this.publicationForRun(runId);
    return publication ? publication.redactEvent(this.streamRedaction.transform(runId, event, publication)) : event;
  }

  /** Best-effort scrub of one free-text string bound for `runs.json`. Honors
   *  the `CEZ_REDACT_SECRETS=0` opt-out itself so every caller inherits it. */
  private redactText(text: string, runId?: string): string {
    return this.publicationForRun(runId)?.redactText(text) ?? text;
  }

  /** Capture safe text before asynchronous derived work can outlive this run's registry. */
  redactRunText(runId: string, text: string): string { return this.redactText(text, runId); }

  readPublishedHandoff(runId: string): string {
    const publication = this.publicationForRun(runId);
    return readHandoff(this.dataDir, runId, publication && ((text) => publication.redactText(text)));
  }

  private readonly runPublications = new Map<string, CredentialPublication>();

  /** Memory only: register before spawn; retain through the final event drain. */
  registerRunSecrets(runId: string, values: readonly string[]): void {
    if (values.length > 0) this.managedPublicationForRun(runId).registerAmbient(values);
  }

  /** cezar's own per-run secret (the run token): redacted, while the run still has no registered credentials. */
  registerRunInternalSecret(runId: string, value: string): void {
    if (value) this.managedPublicationForRun(runId).registerInternal([value]);
  }

  registerManagedRunSecret(runId: string, key: string): void {
    const publication = this.managedPublicationForRun(runId);
    publication.register([key]);
    const run = this.runs.get(runId);
    if (!run) return;
    let updated = false;
    for (const step of run.steps) {
      if (!step.sessionId || step.publicSessionId) continue;
      const alias = publication.publicReference(step.sessionId);
      if (alias !== step.sessionId) {
        step.publicSessionId = alias;
        updated = true;
      }
    }
    if (updated) this.touch(run);
  }

  /** Shared with the runner. Managed credentials stay protected when ambient scrubbing is off. */
  managedPublicationForRun(runId: string): CredentialPublication {
    let publication = this.runPublications.get(runId);
    if (!publication) {
      publication = new CredentialPublication(collectSecretValues(), () => process.env.CEZ_REDACT_SECRETS !== '0');
      this.runPublications.set(runId, publication);
    }
    return publication;
  }

  clearRunSecrets(runId: string): void {
    this.runPublications.delete(runId);
    this.streamRedaction.clear(runId);
  }

  publicationForRun(runId?: string): CredentialPublication | undefined {
    const run = runId === undefined ? undefined : this.runPublications.get(runId);
    if (process.env.CEZ_REDACT_SECRETS === '0') return run?.hasManagedCredentials ? run : undefined;
    return run ?? (this.hostPublication ??= new CredentialPublication(collectSecretValues()));
  }

  readEvents(runId: string): RunEvent[] {
    try {
      const raw = readFileSync(this.eventsPath(runId), 'utf8');
      return raw
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line) as RunEvent;
          } catch {
            return null;
          }
        })
        .filter((e): e is RunEvent => e !== null);
    } catch {
      return [];
    }
  }

  eventHighWaterMark(runId: string): number {
    const cached = this.seqs.get(runId);
    if (cached !== undefined) return cached;
    const restored = this.rehydrateSeq(runId);
    this.seqs.set(runId, restored);
    return restored;
  }

  deleteRun(id: string): boolean {
    // A record this version cannot read is still the user's to delete, prompt text included.
    const root = this.runs.get(id)?.dispatch?.rootRunId;
    const receiptId = this.runs.get(id)?.automationTrigger?.receiptId;
    const existed = this.forget(id) || this.salvaged.delete(id);
    if (existed) {
      this.deleteRunFiles(id, root, receiptId);
      this.seqs.delete(id);
      this.scheduleSave();
    }
    return existed;
  }

  /** Write the index out now. `flush()` is also a mid-run checkpoint (usage, automation launches),
   *  so indentation is opt-in: only a real shutdown passes `pretty`, leaving the hand-editable file
   *  the README promises behind a clean exit while every in-run save stays compact. */
  flush(options: { throwOnError?: boolean; pretty?: boolean } = {}): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.saveNow(options.throwOnError, options.pretty ?? false);
  }

  /** Commit a newly created run before queue admission. On a failed write, discard only
   *  our unpublished copy: no deletion tombstone or file removal, since another cockpit
   *  may subsequently retry the same reserved id. Call synchronously after creation. */
  flushCreatedRun(run: RunRecord): void {
    try {
      this.flush({ throwOnError: true });
      if (this.runs.get(run.id) !== run) {
        throw new Error('Could not persist automation run provenance; the launch was not confirmed.');
      }
    } catch (error) {
      if (this.runs.get(run.id) === run) {
        this.runs.delete(run.id);
        this.seqs.delete(run.id);
        this.emit('deleted', run.id);
      }
      throw error;
    }
  }

  // ---- internals -----------------------------------------------------------

  private seqs = new Map<string, number>();

  private nextSeq(runId: string): number {
    const next = this.eventHighWaterMark(runId) + 1;
    this.seqs.set(runId, next);
    // The high-water mark rides whatever index save happens next — a status flip, a usage update,
    // the shutdown flush — rather than scheduling one per seq. An ephemeral `item.delta` stream
    // touches nothing else, so scheduling here would rewrite the whole index once a second for a
    // run whose transcript never changed; `rehydrateSeq` recovers the tail from disk on its own.
    const run = this.runs.get(runId);
    if (run) run.lastSeq = next;
    return next;
  }

  /** After a restart the in-memory counter is empty while the run's NDJSON file
   *  keeps the history. Restarting from 1 would collide with the seqs a client
   *  already replayed — its `seq > maxSeq` dedup then silently drops every
   *  resumed event, even across a reload (the frozen-transcript symptom class
   *  of #424). One file read on the first post-restart append per run. */
  private rehydrateSeq(runId: string): number {
    const persisted = this.runs.get(runId)?.lastSeq;
    if (persisted !== undefined) return Math.max(persisted, this.tailSeq(runId));
    let max = 0;
    for (const event of this.readEvents(runId)) {
      if (typeof event.seq === 'number' && event.seq > max) max = event.seq;
    }
    return max;
  }

  /** The `seq` of the last parseable line. Only trusted next to a persisted `lastSeq`: files from
   *  before it may carry a counter that restarted mid-file, so their maximum is not their tail. */
  private tailSeq(runId: string): number {
    let fd: number | undefined;
    try {
      fd = openSync(this.eventsPath(runId), 'r');
      let position = fstatSync(fd).size;
      let tail: Buffer<ArrayBufferLike> = Buffer.alloc(0);
      while (position > 0) {
        const length = Math.min(64 * 1024, position);
        position -= length;
        const chunk = Buffer.allocUnsafe(length);
        const bytesRead = readSync(fd, chunk, 0, length, position);
        const combined = Buffer.concat([chunk.subarray(0, bytesRead), tail]);
        let end = combined.length;
        while (end > 0) {
          const newline = combined.lastIndexOf(0x0a, end - 1);
          if (newline === -1 && position > 0) break;
          const seq = parseSeq(combined.subarray(newline + 1, end).toString('utf8'));
          if (seq !== undefined) return seq;
          end = Math.max(newline, 0);
        }
        tail = Buffer.from(combined.subarray(0, end));
      }
      return 0;
    } catch {
      return 0;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  /** Where a run's PR review export lives (`prCheckoutDir`). */
  prCheckoutDir(runId: string): string {
    return prCheckoutDir(this.dataDir, runId);
  }

  /** A run's artifacts directory (`artifactsDir`). */
  artifactsDir(runId: string): string {
    return artifactsDir(this.dataDir, runId);
  }

  /** The event log's mtime in ms, or undefined when it has none — age retention's activity clock. */
  eventsMtimeMs(runId: string): number | undefined {
    try { return statSync(this.eventsPath(runId)).mtimeMs; } catch { return undefined; }
  }

  /** Restore the event log's mtime after a note that is not task activity (retention's kept note). */
  setEventsMtimeMs(runId: string, ms: number): void {
    try { const at = new Date(ms); utimesSync(this.eventsPath(runId), at, at); } catch { /* best-effort */ }
  }

  private eventsPath(runId: string): string {
    return join(this.dataDir, 'runs', `${runId}.ndjson`);
  }

  /** Same location `handoffPath()` in handoff.ts produces — inlined to keep
   *  the store free of upward imports. */
  private handoffPath(runId: string): string {
    return join(this.dataDir, 'runs', `${runId}.handoff.md`);
  }

  /** Agent screenshots persisted by the run manager (see persistImage). */
  private imagesDir(runId: string): string {
    return join(this.dataDir, 'runs', `${runId}-images`);
  }

  /** Fan a changed artifact listing out to the SSE streams (spec 2026-10-22-html-artifacts). */
  publishArtifacts(runId: string, listing: { artifacts: RunArtifact[]; truncated: boolean; versions?: RunArtifactVersion[] }): void {
    if (!this.runs.has(runId)) return;
    this.emit('artifacts', { runId, ...listing });
  }

  /** Same locations as `ledgerPath()` (harness/ledger.ts) and `harnessArtifactDir()`
   *  (harness/driver.ts) — inlined so the store never imports harness code. */
  private harnessLedgerPath(runId: string): string {
    return join(this.dataDir, 'runs', `${runId}.harness.json`);
  }

  private harnessArtifactDir(runId: string): string {
    return join(this.dataDir, 'runs', `${runId}-harness`);
  }

  private touch(run: RunRecord): void {
    // Every status and archive write passes here, so no settle path can forget to end a question.
    this.endTaskAsks(run);
    this.observeLifecycle(run.id, run);
    this.scheduleSave();
    this.emit('run', run);
  }

  /**
   * A running task told the manager that follows it something (`cez task notify`, `CEZ:NOTIFY`):
   * noted on the run's log, and emitted as `('notify', run, input)` for the manager bridge
   * (`managers/task-reports.ts`). False when the run is unknown.
   */
  notifyManager(runId: string, input: TaskNotifyInput): boolean {
    const run = this.runs.get(runId);
    if (!run) return false;
    const what = [input.kind, input.pr !== undefined ? `PR #${input.pr}` : undefined, input.head ? `head ${input.head}` : undefined].filter(Boolean).join(', ');
    this.appendEvent(runId, { type: 'note', message: `notified its manager: ${what}${input.note ? ` — ${input.note}` : ''}` });
    this.emit('notify', run, input);
    return true;
  }

  /** Forget a run, and remember that we did. Every removal path funnels through this boundary,
   * including retention pruning, so lifecycle subscribers cannot miss cleanup. Dropping it from
   * the map is no longer enough on its
   *  own: `saveNow` unions the on-disk index back in, and the copy it re-reads is one THIS process
   *  wrote moments ago — so a plain `delete` would come straight back as a record whose event file
   *  `deleteRun` has already removed. A set of uuid strings that lives as long as the process,
   *  which is exactly how long a deletion has to outlive its own index entry. */
  private forget(id: string): boolean {
    this.forgotten.add(id);
    if (this.runs.has(id)) this.observeLifecycle(id, undefined);
    this.sessionBackends.delete(id);
    this.prOverflow.delete(id);
    this.persisted.delete(id);
    const existed = this.runs.delete(id);
    if (existed) this.emit('deleted', id);
    return existed;
  }

  /** A run's screenshot or artifact directory can hold hundreds of files, and a recursive `rmSync`
   *  deletes them one by one on the main thread — on a slow volume that stalls every request. The
   *  run is already forgotten, so nothing re-creates the directory behind a background delete. */
  private removeTreeInBackground(dir: string): void {
    void rm(dir, { recursive: true, force: true }).catch(() => {
      // best effort — orphan files are inert
    });
  }

  /** A live run, and the dispatch parent/root of one, is never pruned: the run manager still
   *  writes to it, and evicting a long-lived parent while it dispatched threw `unknown run`
   *  (telemetry 73c6e796). Pools count settled runs only; pinned ones count but never leave. */
  private pruneOldRuns(spare?: string): void {
    // Retention covers salvaged headers too, so records this version cannot read are bounded by
    // the same caps and cannot pile up across downgrade/upgrade cycles.
    const runs = this.listRuns();
    const all: Array<{ id: string; createdAt: string; archived: boolean }> = [...runs, ...this.salvaged.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    const pinned = new Set<string>(spare ? [spare] : []);
    for (const run of runs) {
      // Pruning the record would also orphan a pinned task's worktree for the next sweep.
      if (run.pinned) pinned.add(run.id);
      if (!LIVE_STATUSES.has(run.status)) continue;
      pinned.add(run.id);
      if (run.dispatch?.parentRunId) pinned.add(run.dispatch.parentRunId);
      if (run.dispatch?.rootRunId) pinned.add(run.dispatch.rootRunId);
    }
    // Automation tasks have their own pool so a busy automation never evicts hand-started ones.
    const limits = runRetentionLimits();
    // Pools hold SETTLED runs: a live one is never pruned, and its provenance may not be written yet.
    const live = new Set(runs.filter((r) => LIVE_STATUSES.has(r.status)).map((r) => r.id));
    const active = all.filter((r) => !r.archived && !live.has(r.id));
    const fromAutomation = (r: { id: string }) => this.isAutomationRun(r.id);
    const stalePool = [
      ...active.filter((r) => !fromAutomation(r)).slice(limits.regular),
      ...active.filter(fromAutomation).slice(limits.automation),
      ...all.filter((r) => r.archived).slice(limits.archived),
    ].filter((r) => !pinned.has(r.id));
    for (const stale of stalePool) {
      const root = this.runs.get(stale.id)?.dispatch?.rootRunId;
      const receiptId = this.runs.get(stale.id)?.automationTrigger?.receiptId;
      this.forget(stale.id);
      this.salvaged.delete(stale.id);
      this.deleteRunFiles(stale.id, root, receiptId);
    }
  }

  /** Launched by an automation, itself or through its dispatch root — the cockpit's
   *  Regular/Automations split (`web/src/lib/task-origin.ts`). Salvaged records count as regular. */
  private isAutomationRun(id: string): boolean {
    const own = (run: RunRecord | undefined) =>
      !!run && !run.deferredBinding && !!(run.automation ?? run.automationTrigger ?? run.automationTracker);
    const run = this.runs.get(id);
    if (own(run)) return true;
    const root = run?.dispatch?.rootRunId;
    return root !== undefined && root !== id && own(this.runs.get(root));
  }

  /** Startup sweep: artifacts and dispatch trees whose task is gone (spec
   *  2026-11-19-worktree-disk-usage). Never throws. */
  async sweepOrphanTaskFiles(): ReturnType<typeof sweepOrphanTaskFiles> {
    // Behind an index that did not load in full (or is empty), every task looks gone: sweep nothing,
    // the same guard as the layout prune.
    const health = this.getIndexReadHealth();
    if (health.state !== 'complete' || health.omittedRuns > 0 || this.runs.size === 0) return { artifacts: [], dispatch: [] };
    const known = new Set([...this.runs.keys(), ...this.salvaged.keys()]);
    const roots = new Set<string>();
    for (const run of this.runs.values()) if (run.dispatch?.rootRunId) roots.add(run.dispatch.rootRunId);
    return sweepOrphanTaskFiles(this.dataDir, known, roots);
  }

  /** Per-run files die on EVERY path a task leaves the store by: deletion and retention. */
  private deleteRunFiles(id: string, root?: string, receiptId?: string): void {
    try {
      // A prepare script's full output (`scriptOutputPath`), once no variant of the launch is left.
      if (receiptId && /^[\w-]+$/.test(receiptId) && ![...this.runs.values()].some((run) => run.automationTrigger?.receiptId === receiptId)) {
        rmSync(join(this.dataDir, 'runs', `${receiptId}.script-output.txt`), { force: true });
      }
      // A dispatch tree outlives its root while a member remains (they share CEZ_TREE_DIR).
      const tree = root ?? id;
      if (![...this.runs.values()].some((run) => run.id === tree || run.dispatch?.rootRunId === tree)) {
        this.removeTreeInBackground(join(this.dataDir, 'dispatch', tree));
      }
      rmSync(this.eventsPath(id), { force: true });
      this.removeTreeInBackground(reviewPublishDir(this.dataDir, id));
      rmSync(this.handoffPath(id), { force: true }); // spec 007: the journal goes with the task
      this.removeTreeInBackground(this.imagesDir(id)); // agent screenshots
      this.removeTreeInBackground(artifactsDir(this.dataDir, id));
      rmSync(this.harnessLedgerPath(id), { force: true });
      this.removeTreeInBackground(this.harnessArtifactDir(id));
      this.removeTreeInBackground(prCheckoutDir(this.dataDir, id)); // a full repository copy
      // Unsent drafts go with the task (#939): a draft for a run that no longer exists is
      // unreachable by definition, and it may be holding megabytes of pasted screenshots.
      deleteRunDrafts(this.dataDir, id);
      deleteRunLayouts(this.dataDir, id); // spec 2026-10-07-task-workspace §5.3
      // Mediated tracker state (server/tracker/task-access.ts paths): issue text and comment bodies.
      rmSync(join(this.dataDir, 'runs', `${id}.tracker-context.json`), { force: true });
      rmSync(join(this.dataDir, 'runs', `${id}.tracker-operations`), { recursive: true, force: true });
    } catch {
      // best effort — the index is authoritative
    }
  }

  /** Stop writing the index: drop a pending save and ignore later ones. For a short-lived store
   *  whose project another store now owns (the disk guard's closed-project pass, #3208). */
  detach(): void {
    this.detached = true;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  /** Debounced so token-usage updates don't rewrite the index per event. */
  private scheduleSave(): void {
    if (this.saveTimer || this.detached) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, SAVE_DEBOUNCE_MS);
    this.saveTimer.unref?.();
  }

  private saveNow(throwOnError = false, pretty = false): void {
    if (this.detached) return;
    const indexPath = join(this.dataDir, 'runs.json');
    const tmpPath = join(this.dataDir, 'runs', `.index-${process.pid}-${randomUUID()}.tmp`);
    let release: (() => void) | undefined;
    try {
      // Every caller (debounce, shutdown, ordinary flush and strict creation) takes the same
      // lock BEFORE reading. A unique temp protects payload identity but cannot prevent a
      // later rename from overwriting another writer's acknowledged additions.
      release = lockRunIndex(this.dataDir);
      // Serialized once per save and reused for `persisted`: a usage checkpoint flushes per turn.
      const own = new Map<string, string>();
      const ownJson = (run: RunRecord): string => {
        let json = own.get(run.id);
        if (json === undefined) own.set(run.id, json = JSON.stringify(run));
        return json;
      };
      let rows: Map<string, IndexRow> | undefined;
      if (pretty) {
        writeFileSync(tmpPath, JSON.stringify(this.mergeWithIndexOnDisk(indexPath), null, 2), 'utf8');
      } else {
        // runs.json unchanged since our own write: merge against what we wrote, not a re-read
        // (an 11 MB index made every per-turn checkpoint parse and validate it all, #perf).
        rows = this.lastWrite && indexStamp(indexPath) === this.lastWrite.stamp
          ? this.mergeWithOwnWrite(this.lastWrite.rows, ownJson)
          : new Map(this.mergeWithIndexOnDisk(indexPath).map((value) => {
            const row = value as { id: string; createdAt: string };
            const json = this.runs.get(row.id) === value ? ownJson(value as RunRecord) : JSON.stringify(value);
            return [row.id, { createdAt: row.createdAt, json }];
          }));
        writeFileSync(tmpPath, serializeIndexRows(rows), 'utf8');
      }
      renameSyncWithRetry(tmpPath, indexPath);
      const stamp = rows && indexStamp(indexPath);
      this.lastWrite = rows && stamp ? { stamp, rows } : undefined;
      // Do not reconcile/adopt foreign state into live manager-owned records. Remember our
      // local snapshot so future unchanged fields still defer to the latest persisted value.
      for (const [id, run] of this.runs) this.persisted.set(id, ownJson(run));
    } catch (err) {
      this.lastWrite = undefined;
      if (throwOnError) throw new Error('Could not persist automation run provenance; the launch was not confirmed.');
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[cez] failed to save runs.json: ${message}`);
    } finally {
      // Cleanup failure after a successful rename must not turn a durable creation into a
      // false failure/rollback. Failed own-ticket cleanup is retained and retried;
      // dead-process tickets are also reaped by the next writer.
      try { rmSync(tmpPath, { force: true }); } catch { /* best effort */ }
      try { release?.(); } catch { /* best effort */ }
    }
  }

  /** `mergeWithIndexOnDisk` when the disk still holds our last write (`rows`): a run with no local
   *  change keeps its written row; a changed one merges against that row as it would against the
   *  re-read file. */
  private mergeWithOwnWrite(written: Map<string, IndexRow>, ownJson: (run: RunRecord) => string): Map<string, IndexRow> {
    const rows = new Map<string, IndexRow>();
    for (const [id, row] of written) if (!this.forgotten.has(id)) rows.set(id, row);
    for (const mine of this.runs.values()) {
      const json = ownJson(mine);
      const before = this.persisted.get(mine.id);
      const row = rows.get(mine.id);
      if (row && before === json) continue;
      const disk = row && before ? JSON.parse(row.json) as RunRecord : undefined;
      const value = disk && disk.createdAt === mine.createdAt ? this.mergeLocalChanges(mine, before!, disk) : mine;
      rows.set(mine.id, { createdAt: mine.createdAt, json: value === mine ? json : JSON.stringify(value) });
    }
    return rows;
  }

  /** Apply only the fields this process changed since `before` onto the `disk` record. */
  private mergeLocalChanges(mine: RunRecord, before: string, disk: RunRecord): RunRecord {
    const baseline = JSON.parse(before) as Record<string, unknown>;
    const local = mine as unknown as Record<string, unknown>;
    const combined = { ...disk } as unknown as Record<string, unknown>;
    for (const key of new Set([...Object.keys(baseline), ...Object.keys(local)])) {
      if (JSON.stringify(local[key]) === JSON.stringify(baseline[key])) continue;
      if (key === 'asks') {
        const previous = (baseline.asks ?? []) as TaskAskRecord[];
        combined.asks = mergeTaskAskRecords(previous, mine.asks ?? [], disk.asks ?? []);
      } else if (key in local) combined[key] = local[key];
      else delete combined[key];
    }
    return combined as unknown as RunRecord;
  }

  /** Must run under lockRunIndex. Carry unknown runs through without recovery reconciliation,
   * and apply only locally changed fields to records we previously read. This keeps a stale
   * cockpit's unrelated flush from reverting another process's later update. Concurrent edits
   * to the same field use the last serialized writer; this is not execution ownership.
   * Local deletion tombstones still veto adoption. Absence alone is NOT a deletion signal:
   * older writers could have dropped our records. Cross-process deletion ownership requires a
   * separate durable tombstone protocol; it is not provided here. An unreadable index retains
   * the historical best-effort behavior of preserving our local records.
   */
  private mergeWithIndexOnDisk(indexPath: string): unknown[] {
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(indexPath, 'utf8')); } catch { raw = undefined; }
    const merged = new Map<string, RunRecord>();
    // Rows this version cannot read (salvaged at open, or written since by a newer cezar) go back
    // verbatim instead of being dropped (spec 2026-09-19-runner-seam-native-backends, Phase 0).
    const verbatim = new Map<string, { createdAt: string; value: unknown }>();
    for (const record of this.salvaged.values()) verbatim.set(record.id, { createdAt: record.createdAt, value: record.raw });
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        const id: unknown = (entry as { id?: unknown } | null)?.id;
        if (typeof id !== 'string' || this.forgotten.has(id)) continue;
        const parsed = runRecordSchema.safeParse(entry);
        if (parsed.success) {
          merged.set(id, parsed.data);
          verbatim.delete(id);
          continue;
        }
        if (this.runs.has(id)) continue;
        const header = salvageHeaderSchema.safeParse(entry);
        if (header.success) verbatim.set(id, { createdAt: header.data.createdAt, value: entry });
      }
    }
    for (const mine of this.runs.values()) {
      verbatim.delete(mine.id);
      const before = this.persisted.get(mine.id);
      const disk = merged.get(mine.id);
      if (!before || !disk || disk.createdAt !== mine.createdAt) {
        merged.set(mine.id, mine);
        continue;
      }
      merged.set(mine.id, this.mergeLocalChanges(mine, before, disk));
    }
    const entries: Array<{ id: string; createdAt: string; value: unknown }> = [
      ...[...merged.values()].map((run) => ({ id: run.id, createdAt: run.createdAt, value: run as unknown })),
      ...[...verbatim].map(([id, row]) => ({ id, createdAt: row.createdAt, value: row.value })),
    ];
    return entries
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
      .map((entry) => entry.value);
  }
}

/** The durable runs of a project's data dir, read without opening its store (fan-out receipt reconcile, spec 2026-12-16 § 5). */
export function listPersistedRunsIn(dataDir: string): RunRecord[] {
  try {
    return z.array(runRecordSchema).parse(JSON.parse(readFileSync(join(dataDir, 'runs.json'), 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('Could not read persisted runs to verify automation delivery.');
  }
}
