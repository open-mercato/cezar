import type { ApiKeyAccountState, ForgeKind, QueueWaitReason, StepToolPolicy, SwitchRunAgentInput } from '@open-mercato/cezar-contract';
import { readOnlyEnv } from '../core/read-only-env.ts';
import { runToken } from '../core/run-token.ts';
import { untrustedCheckEnv } from './untrusted-check-env.ts';
import { AgentUsageHolds } from '../workspace/agent-usage-holds.ts';
import { completionReason } from './completion-reason.ts';
import { WorktreeLifecycleCoordinator } from '../worktree-lifecycle/coordinator.ts';
import type { RunParked, RunSubject, WebhookAttentionRequest, TrackerAssociation, UsageWindowsObservation } from '@open-mercato/cezar-contract';
import { saveUsageWindows } from '../workspace/usage-windows.ts';
import { PlanUsageTracker, recordFailedAttempt, recordUsageObservation, type PlanUsageAccountRef } from '../usage-ledger/recorder.ts';
import { ledgerAccountRef } from '../usage-ledger/identity.ts';
import { taskConsumerId } from '../usage-ledger/report.ts';
import { probeCodexIdentity, probeCodexUsageWindows } from '../core/codex-usage-probe.ts';
import { TrackerAgentBindingError } from '../server/tracker/agent-credentials.ts';
import { trackerBindingComplete, trackerContextPath, trackerPrompt, trackerTaskContext } from '../server/tracker/task-access.ts';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, renameSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, realpath, access, writeFile } from 'node:fs/promises';
import { assertCezarHomeWriteIsSandboxed, cezarHomeDir, cezBinPath } from '../paths.ts';
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from 'node:path';
import {
  parseAskCloseMarkers,
  parseAskMarkerResult,
  mergeAskRequests,
  splitAskMarkers,
  stripAskCloseMarkers,
  type AskMarkerParseResult,
  type AskRequest,
  ASK_OPTION_LABEL_MAX,
} from '../core/ask.ts';
import { askSkippedMessage, asksNamedBy, QUESTION_ALREADY_CLOSED, hasCommitsSince, isRereviewContinue, openAsksBlock, openTaskAsks, rereviewCardIdFromText } from '../runs/task-asks.ts';
import { AUTO_END_DELAY_MS, type AgentSession } from '../core/claude-cli-runner.ts';
import { interruptAfterGrace, MISSING_SESSION_NOTE, ResumeFallback, trackFallbackOutcome } from './resume-fallback.ts';
import {
  loadPrivateMcp,
  PRIVATE_MCP_FILE,
  skippedServersNote,
  supportsPrivateMcp,
  type PrivateMcpServer,
} from '../core/private-mcp.ts';
import { onUsage, registerRunProcess, unregisterRunProcess, type ProcessUsage } from '../core/process-usage.ts';
import { trialMode } from '../trial.ts';
import {
  describeReaped,
  mergeStoppedProcesses,
  previewedProcesses,
  primeInstanceTag,
  reapTaskProcesses,
  selectIdleLeftovers,
  stoppedProcessesNote,
  taskProcessReapEnabled,
  taskProcessTags,
  type RestartPredecessor,
  type TaskProcess,
} from '../core/task-processes.ts';
import { isApiKeyAccountFailure, managedApiKeyFromEnv } from '../core/api-key-session.ts';
import { inheritedEndpointEnvFilter, parentOnlyEnv } from '../core/agent-env.ts';
import { apiKeyAccountState } from '../workspace/agent-api-keys.ts';
import { isUsageExhaustion, isUsageLimitMessage, parseUsageLimit } from '../core/usage-limit.ts';
import { diskFullAgentErrorText, diskReclaimNote, ensureDiskRoom } from '../disk-space.ts';
import { isLowDiskRetryable, LOW_DISK_RETRY_LIMIT, lowDiskRetryAllowed, resetLowDiskRetriesOnUserTurn } from '../runs/disk-guard.ts';
import { cloneWorktreeDeps, depsCloneNote } from '../worktree-deps.ts';
import { accountStateHint, classifyAgentFailure, isOauthRefreshRace, transientRetryCap, transientRetryDelayMs } from '../core/agent-failure-class.ts';
import { reportAgentError } from '../runs/agent-error-telemetry.ts';
import { createRunner } from '../core/runner-factory.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import { routineManagerEnv, type RoutineManager } from '../managers/routine-env.ts';
import { isRunnerId, REASONING_EFFORT_UNSUPPORTED_ERROR, runnerSupportsReasoningEffort, type RunnerId } from '../core/agent-runner.ts';
import { modelConflictsWithRunner, pinSurvivesRunnerSwitch } from '../core/model-presets.ts';
import { AGENT_MODELS_LOCKED_ERROR, agentModelsLocked } from '../core/agent-model-policy.ts';
import {
  ModelIdentityError,
  formatModelIdentity,
  normalizeModelForBackend,
} from '../core/model-identity.ts';
import {
  HANDOFF_ONLY_INSTRUCTIONS,
  HANDOFF_INSTRUCTIONS,
  appendHandoffHeartbeat,
  followupsEnabled,
  handoffPath,
  scrubHandoffFile,
  seedHandoffFile,
} from '../handoff.ts';
import { openHandoffWriter, type HandoffWriter } from '../handoff-writer.ts';
import { todosPath } from '../todos.ts';
import { continuePromptRefusal, messageText, queuedStackRefusal } from './queued-bounds.ts';
// Contract VALUES, like `workspaceUiStateSchema` in workspace/migrations.ts: the attachment
// vocabulary the routes validate with is the same one the engine stores and re-reads by, so the
// wire and the disk can never disagree about what counts as an image (#950).
import {
  changeUrlNumber, attachmentExtension,
  harnessFailedValidationChecks,
  harnessValidationNeedsAttention,
  isImageAttachmentName,
  isImageMediaType,
  PENDING_ASK_MAX_QUESTIONS,
  reviewRunPrPin,
  sanitizeAttachmentName,
  storedAttachmentExtension,
  stripControlLines,
} from '@open-mercato/cezar-contract';
import type { AgentEvent, AgentRunResult, AgentRunSpec, ContentBlock } from '../core/agent-runner.ts';
import { discoverSkills, isBundledHarnessSkill, parseFrontmatter, type Skill } from '../skills.ts';
import { ensureSkillOnDisk } from '../skills-materialize.ts';
import { automationsReachable } from '../automations/builtin-skill.ts';
import { AUTOMATIONS_PROMPT } from '../automations/prompts.ts';
import { pausedAutomationHold } from '../automations/paused-work.ts';
import { getTeamSkillsCached, materializeSkillDir, refreshTeamSkills, waitForTeamSkills } from '../skills-remote.ts';
import { mentionsSkill, PROVISION_SKILL_DIRS, provisionSkills, skillClosure } from '../skills-provision.ts';
import { seedAgentConfigLocalLayer } from '../agent-config/seed.ts';
import { readAgentModelProvider, readAgentModelSettings } from '../agent-config/models.ts';
import { antigravityModelIds, antigravityModelOptions, closestAntigravityEffort, reconcileAntigravityModel, resolveAntigravityEffort } from '../core/antigravity-effort.ts';
import { loadConfig, multiModelEnabled, resolveTaskFinish, type CezConfig } from '../config.ts';
import { bypassPermissionsBlocked } from '../bypass-permissions.ts';
import { isLifecycleConfigTracked } from '../worktree-lifecycle/config.ts';
import { generateCommitMessage } from './commit-message.ts';
import { hasUnlanded, landInPlace, LANDING_PROMPT_LEAD, landingPromptPart, READ_ONLY_PROMPT, READ_ONLY_TOOLS, type LandResult } from './landing.ts';
import { deleteRunLayouts } from '../runs/layouts.ts';
import {
  autosaveCommit,
  branchFor,
  chooseForkBase,
  commitAll,
  pushBranch,
  remoteDefaultBranch,
  resolveBaseRef,
  staleBaseNote,
  syncWithBase,
  uniqueBranchName,
  worktreeChangedFiles,
  worktreeChangedPaths,
  worktreeDiff,
  worktreeDiffBase,
  worktreeShortstat,
} from '../git-worktree.ts';
import { pinWorktreeGitDir, resolveTrustedGitDir } from '../git-pin.ts';
import { reforkMergedBranch, reforkPromptNote, type PrEndLookup } from '../merged-branch-refork.ts';
import { newlyHeld, prWatchKey, PrWatchHub, TASK_WAIT_CONDITIONS, type PrWatchView } from '../pr-watch.ts';
import { listenPrEvents } from '../pr-watch-events.ts';
import { forgeTasks } from '../server/forge/index.ts';
import { baseDivergence, createOrSwitchBranch } from '../server/git-changes.ts';
import { grantsFileWrites, isReadOnlyWorkflow, readOnlyWorkflowRefusal, workflowSupportsBackend } from './capabilities.ts';
import { getHeadCommit, getRepoInfo } from '../server/git.ts';
import { loadWorkflows, newerCatalogWorkflow } from './load.ts';
import type { QueuedMessage, RunRecord, RunStatus, RunStore, StepState } from '../runs/store.ts';
import { matchesRunAccountBinding, runAccountBinding, selectedAccountIdentity, switchedWorkflowAgent, taskAgentSelection, workflowAgentSwitch, type RunAccountBinding } from '../runs/agent-selection.ts';
import { GLOBAL_INSTRUCTIONS_HEADING, LEGACY_GLOBAL_HEADINGS, readGlobalInstructions } from '../core/global-instructions.ts';
import { instructionsConcernChecks, npmTestRunner, packageScriptReader, resolveCheckCommand, rewritableCheck, type CheckCommandResolution } from './check-instructions.ts';
import { QUIET_WAIT_NOTES, quietWaitSettle, readOnlyRun as isReadOnlyRun } from '../runs/quiet-waits.ts';
import { artifactsDir, authParkForAccount, FRESH_PROMPT_MAX, isIdleParked, prCheckoutDir, testCommandFile } from '../runs/store.ts';
import { checkoutPr, existingPrCheckout, parsePrUrls, pickPr, prCheckoutPromptNote, remotePrHead, type PrCheckoutResult, type PrRef } from './pr-checkout.ts';
import { artifactsPromptPart, scanArtifacts, watchArtifacts } from '../runs/artifacts.ts';
import { backstopRender } from '../impact/publish.ts';
// Task dispatch (spec 2026-09-10-dispatch). Every import below is inert unless the feature is
// ON *and* the run carries a `dispatch`: `dispatchOf()` is the single gate, and a run without one
// takes byte-for-byte the path it took before this feature existed.
import type { DispatchInput, DispatchIntent, DispatchReport, RunDispatch } from '@open-mercato/cezar-contract';
import { resolveCapabilities } from '../server/capabilities.ts';
import { mirroredPorts } from '../server/preview/design-proxy.ts';
import { composeDispatchPrompt, DISPATCH_PROMPT, REVIEW_PROMPT } from '../dispatch/prompts.ts';
import {
  appendLedger,
  inboxDigest,
  inboxName,
  listInbox,
  notesSuggestions,
  seedNotes,
  taskPaths,
  treeDir,
  treeEnvelopeLines,
  writeBrief,
  writeInboxMessage,
  writeOrder,
  writeReport,
} from '../dispatch/tree-fs.ts';
import {
  MAX_CHILDREN_IN_FLIGHT,
  childSettleReport,
  childTaskEnvelope,
  childTaskTitle,
  childrenOf,
  dispatchCredentialRefusal,
  handoffSectionExcerpt,
  inFlightChildren,
  isTerminalStatus,
  nonImplementingOrder,
  pendingReportsBlock,
  progressingChildren,
  remainingBudgetUsd,
  usd,
  withPendingReport,
} from '../dispatch/engine.ts';
import { enforceArchivedTaskRetention } from '../runs/archived-cleanup.ts';
import { isReclaimable, sweepWorktreeBacklog, reclaimSelectedWorktrees, rematerializeReclaimedWorktree, restoreReclaimedForPublish } from '../runs/retention.ts';
import {
  AgentTempDirError,
  agentTmpEnv,
  removeAgentTmpDir,
  sweepAgentTmpDirs,
} from '../runs/agent-tmpdir.ts';
import { extractTaskRefs, refineTaskRefs, titleRefNumber } from '../runs/task-refs.ts';
import { parseNotifyMarkers, parseTaskMarkers, stripTaskMarkers } from '../runs/task-markers.ts';
import { mergeRoutineFollowUps, readRoutineFollowUps, routineFollowUpInstructions } from '../managers/routine-follow-up.ts';
import { autoNamingActive, generateRunName, liveTitleUpdatesEnabled, NAMER_TIMEOUT_MS, postValidateTitle } from '../runs/auto-name.ts';
import { assessedWithoutChanges, diffHasChanges, reviewGateEnabled } from '../runs/review-gate.ts';
import { resolveAccountId, resolveProfileEnvForRoot, selectProfile } from '../workspace/agent-profiles.ts';
import { recordedProfileFor } from '../server/recorded-profile.ts';
import { DEFAULT_AGENT_ACCOUNT_ID, defaultAgentAccountStore, loadAgentAccounts, readCurrentAgentAccountsSync, type AgentAccountStore } from '../workspace/agent-accounts.ts';
import {
  candidateKey,
  eligibleFallbackCandidates,
  currentManagerRouting,
  fallbackConsentCurrent,
  managerFallbackPolicy,
  getAgentFallbackPolicySync,
  loadFallbackAccounts,
  type AgentFallbackCandidate,
  type AgentFallbackPolicy,
} from '../workspace/agent-fallback.ts';
import { DEFAULT_IDLE_TIMEOUT_MINUTES } from '../workspace/config.ts';
import { WorkspaceSemaphore, type AccountHolds } from '../workspace/semaphore.ts';
import { acquireHeavySlot, type HeavySlot } from '../workspace/heavy-slots.ts';
import { heavyShimEnv } from '../core/heavy-shims.ts';
import { SecretStore } from '../workspace/secrets.ts';
import { loadWorkspaceConfig, PROJECT_ID_RE } from '../workspace/config.ts';
import type { ProviderId } from '../core/provider-auth.ts';
import { prunePrHeadRefs } from '../automations/pr-head.ts';
import { MIN_SECRET_LEN } from '../core/secret-redaction.ts';
import { track } from '../telemetry.ts';
import { skillLabel, taskOriginOf, workflowLabel, type TaskOrigin } from '../feature-telemetry.ts';
import { UiEventSink } from '../runs/ui-event-sink.ts';
import { automationIdOf, finalAssistantText } from '../managers/automation-reports.ts';
import { isUnmarkedWait, UNMARKED_TURN_NUDGE, unmarkedTurnAsk } from './unmarked-turn.ts';
import { outsideRelayScope } from '../relay/scope.ts';
import type { UiEvent } from '../core/ui-events.ts';
import {
  runHarnessDriver,
  type HarnessDriverHost,
  type HarnessRolesInput,
} from '../harness/driver.ts';
import { createLedger, readLedger, saveLedger } from '../harness/ledger.ts';
import { releaseLedgerIssueClaim, releaseLedgerIssueClaimUnlessParked } from '../harness/issue-claim.ts';
import { HARNESS_FIX_ISSUE, HARNESS_MODELS_LOCKED_ERROR, HARNESS_TEXT_ONLY_ERROR, isHarnessWorkflow } from '../harness/workflows.ts';
import { codexReasoningEffortOf, thinkingBudgetFor } from '../harness/reasoning-effort.ts';
import {
  HARNESS_PROFILES,
  harnessProfileFor,
  HARNESS_SKILL_PROFILES,
  type HarnessLedger,
  type HarnessProfile,
  type HarnessSkillProfile,
} from '../harness/types.ts';
import {
  chainStepNote,
  DEFAULT_ALLOWED_TOOLS,
  retryableExit,
  stepKind,
  type WorkflowDef,
  type WorkflowStepDef,
} from './types.ts';
import {
  advance,
  compileV1,
  compareValues,
  enterGraph,
  globMatch,
  graphRailSteps,
  loopBodyIds,
  edgeFrom,
  forkShape,
  type ForkShape,
  isFailurePort,
  isTerminalAgent,
  nodeToStep,
  parseEdgeFrom,
  parseVerdict,
  renderNodeRefs,
  stripVerdictMarker,
  verdictInstruction,
  isExecutableNode,
  type Condition,
  type ExecutableNode,
  type GraphNode,
  type GraphStepResult,
  type GraphTransition,
  type WorkflowGraph,
} from './graph.ts';
import { GATE_APPROVE, GATE_FULL_PR, GATE_REJECT, classifyGateReply, gateCardText, gateInstructionsPrompt, gateOpensPr } from './gate-reply.ts';
import { resolveContinuationModel } from './run-continuation-model.ts';

/** Backends whose runner honors `resume` (AgentRunSpec) — graph `session.continue` and the
 *  verdict nudge need it. Cursor has no resume yet; omp resumes its RPC session (#1139); Gemini
 *  resumes through ACP `session/load` (#581); OpenCode reopens its server-side session (#2543). */
const RESUMABLE_BACKENDS: ReadonlySet<RunnerId> = new Set<RunnerId>(['claude', 'codex', 'pi', 'omp', 'gemini', 'opencode']);
/**
 * The reply to a one-question ask card without the card's own framing: a click on an option
 * sends `<header>: <label>` (`web/src/routes/task-thread/ask-card.tsx` `formatAnswer`), a typed
 * reply arrives as written. Gates and questions read the label, not the header.
 */
export function cardReply(text: string, header: string): string {
  const prefix = `${header}: `;
  return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

/** A child run that settled with its work accepted (`review` is the gate, not a failure). */
function childSucceeded(status: string): boolean {
  return status === 'done' || status === 'review';
}

function describeCondition(c: Condition): string {
  switch (c.kind) {
    case 'diff-lines':
      return `changed lines ${c.op} ${c.value}`;
    case 'diff-files':
      return `changed files ${c.op} ${c.value}`;
    case 'paths-changed':
      return `changed paths match ${c.glob}`;
    case 'output':
      return `${c.ref} ${c.op} ${c.value}`;
    case 'branch':
      return `base branch ${c.op} ${c.value}`;
  }
}

/** How a sessionless graph wait ended (`parkGraphNode`). */
type GraphParkOutcome =
  | { kind: 'answer'; text: string }
  | { kind: 'timeout' }
  | { kind: 'finished' }
  | { kind: 'cancelled' };

/** Most recent graph transitions kept on the record — loops are bounded, but a record is not a log. */
/** Runs a restart interrupts — the self-update dialog's "N tasks are running" (#1524). */
const RESTART_SENSITIVE: ReadonlySet<RunRecord['status']> = new Set<RunRecord['status']>(['queued', 'waiting', 'running']);

const GRAPH_TAKEN_CAP = 500;
/** The dim thread line for an idle close (spec 2026-11-04-idle-closed-attention-state): not a failure. */
const IDLE_CLOSED_LIFECYCLE = 'run closed after inactivity — nobody replied; Continue to resume it';
/** The error a run stopped by the memory guard settles with: a stop, never a finish. */
const memoryStopError = (usedMb: number, limitMb: number): string =>
  `stopped by the memory limit (${usedMb} MiB > ${limitMb} MiB) — continue to resume it`;

/** Tail of an agent node's last turn kept as `{{nodes.<id>.summary}}`. */
const NODE_SUMMARY_CAP = 4_000;
import { freshContinuationContext } from './continuation-context.ts';
import { DEFAULT_CHECK_TIMEOUT_MS, checkExitHint, formatCheckFailure, formatDuration, runCheckCommand } from './check-step.ts';
import { buildCheckEnv } from '../core/agent-env.ts';
import { laterInstructions, resumeWithContext } from './resume-prompt.ts';
import {
  isStalled,
  noteAgentOutput,
  STALL_CHECK_INTERVAL_MS,
  STALL_RESUME_PROMPT,
  stalledNeedsYouNote,
  stalledNote,
  type AgentOutputTracker,
} from './stall-watchdog.ts';
import { heavySlotWaiterTaskIds } from '../workspace/heavy-slots.ts';

const MAX_HARNESS_BOUNDARY_MESSAGES = 10;
const MAX_HARNESS_BOUNDARY_MESSAGE_CHARS = 40_000;

async function configuredModelProvider(
  backend: RunnerId,
  repoRoot: string,
): Promise<string | undefined> {
  return readAgentModelProvider(backend, repoRoot).catch(() => undefined);
}

/**
 * The run-level selection belongs to the task runner, not every effort-capable step in a mixed
 * workflow: effort vocabularies are per runner (Codex `minimal`, Claude `max`), so a step on
 * another runner must opt in itself rather than inherit a value its CLI may refuse (#808).
 */
export function resolveStepReasoningEffort(
  step: Pick<WorkflowStepDef, 'runner' | 'reasoningEffort'>,
  taskBackend: RunnerId,
  runReasoningEffort: string | undefined,
): string | undefined {
  const backend = step.runner ?? taskBackend;
  if (!runnerSupportsReasoningEffort(backend)) return undefined;
  return step.reasoningEffort ?? (backend === taskBackend ? runReasoningEffort : undefined);
}

/** Return the first configuration error that must stop execution before any agent spawn. */
export function reasoningEffortIssue(
  workflow: Pick<WorkflowDef, 'steps'>,
  taskBackend: RunnerId,
  runReasoningEffort: string | undefined,
): string | undefined {
  const agentSteps = workflow.steps.filter((step) => stepKind(step) === 'agent');
  const invalidStep = agentSteps.find(
    // Antigravity takes a step's effort as a model variant, picked at spawn (core/antigravity-effort.ts).
    (step) => step.reasoningEffort !== undefined && !runnerSupportsReasoningEffort(step.runner ?? taskBackend) && (step.runner ?? taskBackend) !== 'antigravity',
  );
  if (invalidStep) {
    return `step "${invalidStep.id}": ${REASONING_EFFORT_UNSUPPORTED_ERROR}`;
  }
  if (runReasoningEffort === undefined) return undefined;
  if (!runnerSupportsReasoningEffort(taskBackend)) return REASONING_EFFORT_UNSUPPORTED_ERROR;
  // A run-level effort that every step happens to override is NOT an error: being
  // overridable is what a default IS, and the documented precedence (step effort, then run
  // effort, then the runner's own default) says exactly that. An earlier revision failed the run
  // here, which killed a workflow whose steps each pinned their own valid effort — a legal
  // configuration — before a single agent spawned. The two cases worth refusing are already
  // above: a step whose backend cannot take an effort, and a non-Codex task backend.
  return undefined;
}
/** Maximum time a live provider gets to honor cancellation before its slot is reaped. */
const CANCEL_GRACE_MS = 1_000;
/** Fallback monitoring window when the waiting-session idle timeout is disabled. */
export const MONITORING_LIVENESS_MS = 4 * DEFAULT_IDLE_TIMEOUT_MINUTES * 60_000;
/** How long a settled task's agent CLI gets to exit on its own before its leftovers are reaped (#1411). */
const LEFTOVER_SETTLE_GRACE_MS = 5_000;
/** How long a parked session stays live before it closes: a quick `task say` still reaches the warm session. */
const PARK_CLOSE_MS = 60_000;
/** How long a live session may sit with no turn running before its dev servers, watchers and
 *  browsers are stopped. A monitoring park waits longer and loses only those (it may be watching
 *  a long command it started); a run waiting on the user also loses what left the session's tree. */
const IDLE_PROCESS_STOP_MS = { waiting: 10 * 60_000, monitoring: 30 * 60_000 } as const;
type IdleStopKind = keyof typeof IDLE_PROCESS_STOP_MS;
/** `runs/<id><suffix>` holds how many messages `deferMessage` is holding for that run. */
const DEFERRED_MARKER_SUFFIX = '.deferred-messages';
/** How long a fork waits for the namer's branch (spec 2026-10-11-branch-naming-instructions).
 *  On an idle cockpit a task starts the instant it is created, so the wait begins together with
 *  the namer call — and a cold `claude -p` alone takes more than five seconds (run 269606ac
 *  forked on `cez/` with "not ready in time"). Sized to the namer's own timeout plus a margin. */
const BRANCH_NAME_WAIT_MS = NAMER_TIMEOUT_MS + 10_000;
/**
 * Task-completion marker from the agent contract (HANDOFF_INSTRUCTIONS): a
 * turn whose text ends with `CEZ:DONE` means "goal achieved, nothing to ask" —
 * the session is closed right away instead of parking at `waiting` (#347).
 * Detection runs on the accumulated turn text so delta-streaming backends
 * (codex, opencode) can't split the marker across text events.
 */
const DONE_MARKER_RE = /CEZ:DONE\s*$/;
/**
 * Still-working marker from the agent contract (spec
 * 2026-07-18-subagent-monitoring-status, #490): a turn whose text ends with
 * `CEZ:MONITORING` means "I ended this turn but I'm still working on my own
 * downstream work (a sub-agent / a command I'm monitoring), not waiting on the
 * user" — cezar parks it as `running`/`activity:'monitoring'` instead of
 * `waiting`, so the cockpit shows a non-attention state. `CEZ:DONE` wins if both
 * appear. Detected on accumulated turn text (like `CEZ:DONE`) so delta-streaming
 * backends can't split the marker across text events.
 */
const MONITORING_MARKER_RE = /CEZ:MONITORING\s*$/;
/**
 * Trailing task-reference marker lines — `CEZ:PR=` / `CEZ:ISSUE=` / `CEZ:TITLE=`
 * (spec 2026-07-18-task-ref-markers), whole lines, at the very end of the turn.
 *
 * #933: the handoff contract asks for those "as soon as you know which PR or issue
 * this task is ABOUT", and until now said nothing about where they sit relative to
 * the turn-end markers. An agent that declared its PR right AFTER `CEZ:MONITORING`
 * buried the marker behind them, the `$`-anchored test below failed, and a turn that
 * was only waiting on its own sub-agents parked as `waiting` — "needs you", the
 * "paused, waiting for your reply" footer, and a browser notification for work
 * nobody needs to look at. The contract now asks for the other order; this is the
 * engine half, so an agent that gets it wrong is still read correctly.
 *
 * Deliberately NOT `/m`: with the multiline flag `$` matches every line end, so the
 * pattern would also strip a task-reference line from the MIDDLE of a turn. `^|\n`
 * pins each line's start and the unanchored `$` pins the run of them to the end.
 *
 * Looser than `stripTaskMarkers`'s `MARKER_LINE` on the VALUE (`=[^\n]*`, not `=\d+`)
 * on purpose: a mistyped reference line is still the agent talking protocol, and the
 * failure it must not cause is burying the turn-end marker behind it.
 */
const TRAILING_TASK_MARKER_LINES_RE = /(?:(?:^|\n)[ \t]*CEZ:(?:(?:PR|ISSUE|TITLE)=|NOTIFY[ \t])[^\n]*)+$/;
/**
 * The text a turn-end marker is matched against: the accumulated turn text with
 * trailing whitespace and trailing task-reference lines removed.
 *
 * ONE helper, because there are TWO near-identical turn-end handlers here
 * (`runContinuation` and `runAgentStep`) and AGENTS.md is explicit about them:
 * "a lifecycle change applied to one of them ships half a fix … route both sites
 * through one helper". Exported so the detection can be unit-tested directly
 * rather than only through a parked run.
 */
export function turnEndMarkerText(turnText: string): string {
  return readRoutineFollowUps(turnText).text.trimEnd().replace(TRAILING_TASK_MARKER_LINES_RE, '').trimEnd();
}
/**
 * Did this turn end on the still-working marker? Strictly a SUPERSET of the old
 * `MONITORING_MARKER_RE.test(turnText.trimEnd())` — anything that parked as
 * `monitoring` before still does, which is what keeps #933 additive under
 * `BACKWARD_COMPATIBILITY.md` §8 (an already-emitted `CEZ:MONITORING` keeps
 * meaning exactly what it meant).
 */
export function endsWithMonitoringMarker(turnText: string): boolean {
  return MONITORING_MARKER_RE.test(turnEndMarkerText(turnText));
}
/** Strict superset of the historical DONE suffix check, accepting trailing task references. */
export function endsWithDoneMarker(turnText: string): boolean {
  return DONE_MARKER_RE.test(turnEndMarkerText(turnText));
}
/**
 * The follow-up cezar sends when a turn ended on nothing but the backend compacting its own
 * context (#955). Not a user message: it never enters the transcript as one, and it is written
 * to be read by an agent that has just lost its working memory — so it points at the durable
 * state (the handoff file, the notes) rather than restating a task it can no longer see.
 *
 * Unlike `AUTONOMOUS_NUDGE` this is NOT exported for `scripts/mock-claude.mjs`: only a runner
 * that can report a compaction boundary ever provokes it, and the dry-run claude mock is not
 * one, so a `mock:` arm keyed on this text would be dead code.
 */
const COMPACTION_CONTINUE_NUDGE =
  'Your context was automatically compacted, which ended your turn before the work was finished. Nothing is being asked of you. Re-read your handoff file and notes for where you got to, then carry on — and end the turn with CEZ:DONE, CEZ:ASK or CEZ:MONITORING when you genuinely need to stop.';
/**
 * How many CONSECUTIVE compaction-ended turns cezar continues before it parks the run for the
 * user (#955). The anti-spin bound: a session that compacts, is continued, and compacts again
 * with nothing in between is not making progress, and the alternative to a bound is a run that
 * burns its budget in a loop. Reset to zero by any turn that ends for another reason — that is
 * the evidence the session recovered — and by a user message, which buys a fresh budget.
 */
const MAX_COMPACTION_CONTINUES = 3;
/**
 * Preserve boundaries between complete assistant text blocks while a turn is
 * accumulated for marker parsing. The runners join these same v1 blocks with
 * newlines in `AgentRunResult`; matching that contract here prevents a
 * trailing `CEZ:TITLE=` block from absorbing later commentary (#623).
 */
export function appendTurnText(current: string, next: string): string {
  if (!current) return next;
  if (!next) return current;
  return `${current}\n${next}`;
}
/** What the unmarked-turn card quotes: the turn's text without any `CEZ:` protocol or control line,
 *  read the same way for a live turn end and for the startup sweep's last message. */
function unmarkedExcerpt(text: string): string {
  return stripControlLines(stripTaskMarkers(turnEndMarkerText(text)));
}
/** Strip a trailing marker from one text event so transcripts stay free of
 *  protocol noise. Delta backends may split the marker across events — then
 *  it stays visible; detection above is unaffected. */
function stripDoneMarker(text: string): string {
  return text.replace(/\s*CEZ:DONE\s*$/, '');
}
/** Strip a trailing `CEZ:MONITORING` marker from one text event (see
 *  `stripDoneMarker`; same delta-backend caveat). */
function stripMonitoringMarker(text: string): string {
  return text.replace(/\s*CEZ:MONITORING\s*$/, '');
}
/**
 * What one finished turn decided about dispatch (spec 2026-09-10-dispatch) — the facts the park
 * decision and the autonomous nudge both need. `hasDispatch` is false for every ordinary run, and
 * then the others are false too.
 */
interface DispatchTurnResult {
  hasDispatch: boolean;
  /** This turn created children through `dispatch()` — the run parks as a monitor for them. */
  dispatched: boolean;
  overBudget: boolean;
  /** The run's own inbox was delivered into the still-open session, so it is working again and
   *  the caller must NOT park it (the nudge's own contract). */
  rePrompted: boolean;
}

/** `CEZ:ASK-CLOSE` lines are protocol, not prose (Questions inbox spec). Only a chunk that holds
 *  one is rewritten: the stripper trims, and an ordinary chunk must keep its whitespace. */
function withoutAskCloseMarkers(text: string): string {
  return text.includes('CEZ:ASK-CLOSE') ? stripAskCloseMarkers(text) : text;
}

/** Emit the v2 `ask.requested` event for a parsed marker (the cockpit renders
 *  it as an ask card, #473). Returns the minted request id. */
function emitAskRequested(sink: UiEventSink, ask: AskRequest): string {
  const requestId = randomUUID();
  sink.handle({ type: 'ask.requested', requestId, questions: ask.questions, ...(ask.assets ? { assets: ask.assets } : {}), ...(ask.preview ? { preview: ask.preview } : {}) });
  return requestId;
}
/** A persisted, non-fatal explanation for protocol-shaped text that could not
 * become an ask card. Never include the raw payload in this diagnostic. Carries
 * `tone: 'danger'` (#936): the agent's question was lost outright, which is not
 * a footnote — the cockpit renders an un-toned note as the dimmest line in the
 * thread. Older events carry no `tone` and keep rendering dim. */
function askMarkerRejection(result: AskMarkerParseResult): string | undefined {
  if (result.kind === 'invalid-json') {
    return 'structured question ignored — CEZ:ASK payload is not valid JSON';
  }
  if (result.kind !== 'invalid-structure') return undefined;
  const issue = result.issues[0];
  const location = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
  return `structured question ignored — CEZ:ASK payload failed validation${location}${issue ? `: ${issue.message}` : ''}`;
}
/** A persisted, auditable trace for a card that only rendered because the
 * payload's missing closers were appended (#936) — a repair can only lose what
 * the truncation already removed, so the recovery must stay visible rather than
 * passing for a clean parse. Carries `tone: 'danger'` for the same reason the
 * rejection does: it is the ONLY signal that the card may be missing a trailing
 * option or a trailing `multiSelect` the cut took with it, and the raw payload
 * is stripped along with the card, so a dim footnote could not be acted on. */
function askMarkerRecovery(result: AskMarkerParseResult): string | undefined {
  return result.kind === 'valid' && result.repaired
    ? 'structured question recovered from an unbalanced CEZ:ASK payload — check the options, and how many you may pick, match what was asked'
    : undefined;
}
/** What a turn's trailing `CEZ:ASK` marker resolves to: the card to raise, and
 * the notes to persist alongside it. */
type AskTurnOutcome = {
  ask: AskRequest | null;
  /** Emitted in order by the caller, which owns how a note is persisted. */
  notes: Array<{ message: string; tone?: 'danger' }>;
};
/** Resolve the ask marker for one finished turn. Both turn-end handlers
 * (`runAgentStep` and `runContinuation`) route through this single function:
 * they are hand-duplicated, and `AGENTS.md` warns that a lifecycle change
 * applied to only one of them ships half a fix — the notes and their tones are
 * exactly that kind of change. `enabled` is the caller's own precondition (the
 * session is open, the turn is not a `CEZ:DONE`, and for an agent step, the run
 * is interactive); when false there is no marker to look for. */
function resolveAskTurn(turnText: string, enabled: boolean): AskTurnOutcome {
  if (!enabled) return { ask: null, notes: [] };
  // Every stacked card, not just the last: a run raises one card, so their questions merge.
  // `splitAskMarkers` reports a refusal only for a card the turn ended on (#2586).
  const { results } = splitAskMarkers(turnEndMarkerText(turnText));
  const notes: AskTurnOutcome['notes'] = [];
  for (const result of results) {
    const rejection = askMarkerRejection(result);
    if (rejection) notes.push({ message: rejection, tone: 'danger' });
    const recovery = askMarkerRecovery(result);
    if (recovery) notes.push({ message: recovery, tone: 'danger' });
  }
  return { ask: mergeAskRequests(validAsks(results)), notes };
}
const validAsks = (results: readonly AskMarkerParseResult[]): AskRequest[] =>
  results.flatMap((result) => (result.kind === 'valid' ? [result.request] : []));
/** The one card a turn's stacked `CEZ:ASK` lines raise, or `null` when none is valid. */
function turnAskCard(markerText: string): AskRequest | null {
  return mergeAskRequests(validAsks(splitAskMarkers(markerText).results));
}
/** A text event without its `CEZ:ASK` lines, every stacked one (review of #2616). */
function stripAskMarkers(text: string): string {
  return splitAskMarkers(text).text;
}
/**
 * Did this turn end WITHOUT any explicit cezar marker (#955)? The precondition for the
 * compaction continuation, shared by both turn-end handlers so neither can drift on which
 * markers outrank it.
 *
 * Deliberately independent of the `done`/`ask`/`monitoring` decisions the callers compute:
 * those are gated on `interactive`, on the session still being open, and on whether the turn
 * dispatched, and every one of those gates can turn a marker the agent DID emit into a falsy
 * flag. "Did the agent say something" and "did cezar act on it" are different questions, and
 * only the first one may authorize continuing a turn on the agent's behalf. A marker that
 * merely FAILED to parse still counts as spoken: `CEZ:ASK` with a malformed payload is a
 * question the user needs to see, not an invitation to keep going.
 */
function markerlessTurn(turnText: string): boolean {
  // Through `turnEndMarkerText` (#933), the same reading the monitoring decision uses: a turn
  // that ends `CEZ:MONITORING` followed by a `CEZ:PR=` line spoke, and must not be continued.
  const markerText = turnEndMarkerText(turnText);
  if (DONE_MARKER_RE.test(markerText) || MONITORING_MARKER_RE.test(markerText)) return false;
  // `parseAskMarkerResult`, not `ASK_MARKER_RE`: the strict regex only matches a marker whose
  // payload is a complete `{…}`, so `CEZ:ASK not-json` — a question the user still needs to
  // see — would read as ordinary prose and authorize a continuation. The parser's looser
  // `none` test is the right question here, and its known over-reach (an earlier prose line
  // that OPENS with the keyword also counts as spoken) errs towards parking.
  return parseAskMarkerResult(markerText).kind === 'none';
}
/** Periodic "cezar autosave" commit in the task worktree (spec 006). */
export const AUTOSAVE_INTERVAL_MS = 90_000;

/** The periodic autosave timer is opt-in (#471): off, a task branch carries only the
 *  agent's own commits plus the turn-end/pre-PR flushes — no mid-run "cezar autosave"
 *  noise interleaving PR history. The flushes (`autosaveCommit` at turn end and before
 *  a draft PR) are NOT gated: the branch must still end holding the finished state. */
export function periodicAutosaveEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CEZ_AUTOSAVE === '1';
}

/**
 * Explicitly opt out of the repository-root lease for runs that execute in the
 * current checkout. This covers explicit worktree opt-out, non-Git degradation,
 * and continuations whose worktree cannot be restored (spec 006 hardening, #438).
 * This is intentionally unsafe: concurrent agents may overwrite each other's
 * files or Git state. Isolated worktree runs are unaffected.
 */
export function repositoryRootLockDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CEZ_DISABLE_REPO_LOCK === '1';
}

const REPOSITORY_ROOT_LOCK_DISABLED_NOTE =
  'repository-root lock disabled by CEZ_DISABLE_REPO_LOCK=1 (shared checkout is unsafe)';

interface SendMessageOptions {
  /** Sent from an ask card: answers that card (Questions inbox spec). */
  askRequestId?: string;
  /** The reply was already recorded when the message was accepted (a deferred flush). */
  replyNoted?: boolean;
  /** Typed by the user: a buffered message flags open cards replied-in-chat; an engine one never does. */
  userReply?: boolean;
  /** Engine-authored (a child's report): a settled run it resumes keeps holding its schedule. */
  fromEngine?: boolean;
}

interface ContinueRunOptions {
  /** The user's own Continue (the route): it answers `askRequestId`, or flags open cards as replied-in-chat. */
  reply?: { askRequestId?: string };
  /** A direct turn (cockpit Continue, a question answer) without a manager header, not forwarded by
   *  a manager or restarted by cezar: a fresh epoch for the low-disk retry cap. Not proof a person
   *  typed it — a local caller hitting the route directly counts too. */
  userTurn?: boolean;
  text?: string;
  images?: PastedContent[];
  runner?: RunnerId;
  model?: string;
  /** Empty string resets Codex to its native effort default; omission preserves the run choice. */
  reasoningEffort?: string;
  /** Agent account for the reopened session (spec 2026-07-29-agent-profiles). Omitted = the
   *  account the run is already on. */
  agentProfile?: string;
  /** Registry account identity from the explicit Continue admission. */
  agentProfileAddedAt?: string;
  agentProfileIncarnation?: string;
  /** Open a new session with no prior conversation (#2513 re-reviews): same task, worktree and branch. */
  freshContext?: boolean;
}

class AgentAccountUnavailableError extends Error {}

type WorkflowStepAccount = RunAccountBinding & { agentProfile?: string; replaced: boolean };
type AgentHandoff = Pick<SwitchRunAgentInput, 'runner' | 'model' | 'reasoningEffort'> & RunAccountBinding & {
  agentProfile: string;
};
type ApiKeyHold = Exclude<ApiKeyAccountState, 'connected'>;
type ManagerQueueWait = Extract<NonNullable<RunRecord['queueWaitReason']>, { kind: 'account-busy' | 'api-key-hold' }>
  | { kind: 'account-resume'; accounts: string[] };
type QueueAccountWait = ManagerQueueWait | { kind: 'usage-hold' };
type ManagerQueueRoute = { kind: 'stay'; key?: string } | { kind: 'wait'; reason: ManagerQueueWait }
  | ({ kind: 'move'; key: string; from: string; ownAvailable: boolean; reason: ManagerQueueWait } & AgentHandoff);

interface ActiveRun extends AgentOutputTracker {
  /** When the stall watchdog first saw this owner in a running turn (`checkStalls`). */
  stallEligibleSince?: number;
  /** The watchdog parked this owner for its user after a second stall (`parkStalled`). */
  stallParked?: true;
  /** Existing harness runs keep their private skill catalog when the feature is disabled. */
  includeHarnessSkills: boolean;
  /** `instructedCheckCommand`'s answers this session; lazily created, so neither construction site has to know. */
  checkResolutions?: Map<string, CheckCommandResolution>;
  /** The actual definition this owner is walking, including the dequeue-time refresh. */
  workflow?: WorkflowDef;
  /** A successor already recorded and waiting for this owner to release its session and lease. */
  switchingAgent?: true;
  /** Skills this session already counted as `skill_used` (telemetry); lazily created, so neither
   *  construction site (`execute`, `runContinuation`) has to know about it. */
  trackedSkills?: Set<string>;
  /** Cezar ended the session over the memory limit. Optional like `trackedSkills`: neither
   *  construction site sets it, and a Continue builds a fresh state. */
  memoryStopped?: boolean;
  /** Live user messages wait in order while a requested shared skill is prepared. */
  skillMessageDelivery?: Promise<void>;
  /** Identity of this async owner; stale promises must not mutate a replacement owner. */
  ownerToken: symbol;
  cancelled: boolean;
  releaseWorktree?: () => void;
  interrupt: () => void;
  /** Interrupt handlers that are NOT the current agent session (2026-07-27):
   *  the harness driver's runtime killer, chiefly. `state.interrupt` is a single
   *  slot that every agent phase overwrites and clears on teardown, so a handler
   *  registered through `onInterrupt` before the first phase used to be evicted
   *  by it — Cancel then reached the phase session but never `harness.mjs` or the
   *  reviewer CLIs under it. A set survives every phase, like `liveSessions`. */
  interruptHandlers: Set<() => void>;
  /** Where this run's steps execute: the task worktree, or the repo root. */
  cwd: string;
  /** The live session's backend — set when it opens, confirmed by `session.started`; picks a command's variant. */
  sessionBackend?: string;
  /** `skill_missing_in_session` is counted once per ActiveRun, not per agent retry. */
  skillMissingReported?: boolean;
  /** Live claude session of the currently running agent step, if any. */
  session?: AgentSession;
  /** EVERY session currently in flight on this run, including concurrent
   *  council reviewers (2026-07-25). `cancel()` interrupts all of them; before
   *  this existed, parallel phases would have left every session but the last
   *  one running — billing, with a Stop button that did nothing. */
  liveSessions: Set<AgentSession>;
  currentStepId?: string;
  /** Only a cezar session can attribute a limit to an account. */
  usageLimitedAccount?: string;
  usageLimitedMessage?: string;
  usageLimitedAt?: number;
  /** Reset-less limits also disqualify in-flight turns as window proof. */
  unprovenSessions: Map<string, Set<AgentSession>>;
  /** Graph node parks with no agent session (spec 2026-09-30-workflow-node-editor, 1c):
   *  `deliverMessage` hands a user's reply to `graphAnswer`, `finish()` calls `graphFinish`,
   *  and a settling dispatch child resolves its entry in `graphChildWaits`. */
  graphAnswer?: (text: string) => void;
  graphFinish?: () => void;
  graphChildWaits?: Map<string, (child: { status: string; summary: string }) => void>;
  idleTimer?: NodeJS.Timeout;
  /** The inactivity watchdog closed this session; a plain final wait is not success evidence. */
  idleClosed?: boolean;
  /** The graph walk ended on the idle-close failure itself. `idleClosed` alone can outlive a
   *  review-gate pass and would stamp a later, real failure (spec 2026-11-04-idle-closed-attention-state). */
  idleFailed?: true;
  /** The user pressed Finish on this owner; a repeat while it settles is the same request (6a3cecee). */
  finishRequested?: boolean;
  /** Finish pressed at a graph wait — not `finishRequested`, which would also turn the settle into
   *  `done`; read only by `deferredStopReason` so a held message does not resume the run. */
  finishedAtWait?: boolean;
  /** Review accepted while the engine was still tearing down; `dropActive` applies it. */
  acceptReviewOnDrop?: boolean;
  /** The session is over and only teardown (the turn-end autosave) remains, so a record that
   *  reads settled really is — a Continue then waits in `continueOnDrop` (telemetry 77117b95). */
  turnSettled?: boolean;
  /** A Continue accepted during that teardown; `dropActive` starts it once the run lets go. */
  continueOnDrop?: { opts: ContinueRunOptions; deferForCapacity: boolean; afterCancel?: true };
  monitoringWakeTimer?: NodeJS.Timeout;
  monitoringWakeIntervalMinutes?: number;
  monitoringWakeups?: number;
  /** A wake-timer fire was skipped because the run supervises queued or running children (A15,
   *  in `armMonitoringWakeTimer`). Only gates the one-per-stretch note. */
  monitoringWakeDeferred?: boolean;
  /** The declared PR this park watches (#2040); absent = every wake-up is a model turn. */
  monitoringPrWatch?: MonitoringPrWatch;
  monitoringLivenessTimer?: NodeJS.Timeout;
  /** Whether the current liveness timer was armed at the wake-up cap. A capped run may carry the
   *  liveness bound even with a wake interval configured, and every re-arm from the timer callback
   *  must keep that allowance — a one-shot option would drop it on the second window. */
  monitoringLivenessAtCap?: boolean;
  autosaveTimer?: NodeJS.Timeout;
  /** Check-owned path snapshots; changed content transfers ownership back to the agent. */
  autosaveExcludedPaths: Map<string, string>;
  /** Periodic autosave must not race a command before its ownership snapshot exists. */
  checkInProgress: boolean;
  /** A failed checkpoint cannot safely distinguish agent work from check residue. */
  autosaveCheckpointBlocked: boolean;
  cancellationTimer?: NodeJS.Timeout;
  /* The screenshot counter lives on `RunManager.queuedImageSeq` (#472), keyed by
   * run id — a queued run persists attachments with no `ActiveRun` at all. */
  /** Has a session EVER opened on this run (#472)? `session` alone cannot answer
   *  it — teardown sets it back to `undefined`, so a closed session and one that
   *  never opened look identical. This distinguishes "still starting up, buffer
   *  the message" from "genuinely closed, 409". */
  sessionEverOpened?: boolean;
  /** `releaseStaleActive` displaced this registration (#798): the run belongs to its next owner,
   *  and this session's settle paths say so on the transcript instead of writing the record. */
  released?: boolean;
  /** Autonomous mode (#autonomous): never park at `waiting` — auto-nudge the agent to keep
   *  going until it signals done or the safety cap is hit. */
  autonomous?: boolean;
  autoContinues?: number;
  /** Turns nudged or re-prompted while the run SUPERVISES progressing children, bounded by
   *  `MAX_SUPERVISED_CONTINUES`. They do not spend `autoContinues`; this is their own ceiling,
   *  reset by every settled child's report and every user message — the evidence that the
   *  stretch is still moving. */
  supervisedContinues?: number;
  /** Consecutive turn-ends that produced no agent output (no text and no tool
   *  calls). Maintained at BOTH turn-end sites for every turn — monitoring, re-prompted and
   *  nudged alike — so it means what it says; the empty-turn breaker in `tryAutonomousNudge`
   *  only reads it and parks the run when it reaches `MAX_CONSECUTIVE_EMPTY_TURNS`. A stuck
   *  agent answering every nudge with an instantly-ending empty turn would otherwise spin the
   *  nudge loop at full speed, each iteration doing the turn-end git/diff/namer work. In-memory;
   *  a user message resets it (`sendMessage`), and a human Continue rebuilds the state. */
  emptyTurnStreak?: number;
  /** Number of consecutive structured questions overridden by the autonomous nudge. A clean
   * turn resets this counter, while `lastOverriddenAsk` intentionally remains sticky for the
   * existing verbatim-repeat guard. */
  consecutiveOverriddenAsks?: number;
  /** Consecutive compaction-ended turns this session has been continued through (#955),
   *  bounded by `MAX_COMPACTION_CONTINUES`. Unlike `autoContinues` this is NOT a lifetime
   *  budget: any turn that ends for another reason resets it, because that turn is the proof
   *  the session is working again. See `tryCompactionContinue`. */
  compactionContinues?: number;
  /** A managed run's unmarked turn was nudged (`UNMARKED_TURN_NUDGE`); the next one raises a card.
   *  Reset by a user message and by any turn that ends on a marker. */
  unmarkedNudged?: boolean;
  /** The open native ask (codex/opencode `ask.requested`) that the next delivered message answers. */
  nativeAskId?: string;
  /**
   * A NON-FINAL agent step emitted `CEZ:ASK` or `CEZ:MONITORING`, so the workflow
   * is parked on that step instead of advancing into its next check (#917, #1076).
   * Two values, because
   * the park has two endings and they settle differently:
   *
   *  - `'waiting'` — live: the session is open and an answer or monitored work is still expected.
   *    `execute` sits inside `runAgentStep` for as long as that holds, so seeing
   *    this value after the step loop means the session closed WITHOUT an answer
   *    (the idle timer, the runner timeout, a crash) and the run settles `failed`.
   *  - `'abandoned'` — the user pressed Finish instead of answering: "stop here",
   *    so the run settles like any other finished run.
   *
   * A delivered answer clears it (`deliverMessage`) and the workflow resumes.
   * ASK parks are mirrored durably onto the record as `RunRecord.askParked` for `recover()`;
   * monitoring parks are already durable as `status: 'running', activity: 'monitoring'`.
   * Never set on an autonomous run whose nudge outranked the ask — see
   * `tryAutonomousNudge` and the park in `runAgentStep`'s turn-end.
   */
  askPark?: 'waiting' | 'abandoned';
  /** The `waiting` park is a monitor handed to the user, not a `CEZ:ASK` question. */
  monitorHandoff?: boolean;
  /** The last `CEZ:ASK` the autonomous nudge overrode, as its joined question text. An agent
   *  that asks the SAME thing again right after being nudged is blocked on something the nudge
   *  cannot answer (a disabled capability, a missing credential), and parks instead of burning
   *  the remaining nudges — the live-session lesson behind `tryAutonomousNudge`. */
  lastOverriddenAsk?: string;
  /** Registry snapshot used to expand `/skill` follow-ups before a backend can
   *  mistake them for its own slash commands (#676). */
  skills?: Skill[];
  /** The artifacts directory watcher while this owner is live (spec 2026-10-22-html-artifacts);
   *  set at BOTH construction sites by `prepareArtifactsSession`, closed in `dropActive`. */
  artifactsWatch?: { close: () => void };
  /** The attachment library actually granted to this session at spawn (#987). A library that
   *  appears later must not be advertised to a session whose fixed grant was absent. */
  grantedAttachmentLibrary?: string;
  /**
   * The dispatch prompt this session runs under (spec 2026-09-10-dispatch), resolved by
   * `prepareDispatchSession` — which BOTH construction sites call, because `ActiveRun` is built in
   * `execute` AND in `runContinuation` and a field only one of them populates is exactly the
   * half-fix AGENTS.md describes. Present ⇔ the feature is on. Anything that WRITES re-reads the
   * record instead, because the stored `dispatch` changes under us.
   */
  dispatchPrompt?: string;
  /**
   * The GitHub-automations prompt part this session runs under (spec
   * 2026-09-13-automations-from-prompt), resolved by `prepareAutomationsSession` at the SAME two
   * construction sites as `dispatchPrompt`, for the same reason. Present ⇔ automations are on and
   * the cockpit is reachable — a task that could not run `cez automation` is never told about it.
   */
  automationsPrompt?: string;
  /** Set by `dispatch()` during a turn, read and cleared at that turn's end: the run parks as a
   *  monitor for the children it just created. */
  dispatchedThisTurn?: boolean;
  /** Release for exclusive execution in the user's repository working tree.
   *  Worktree-backed runs never need it; root runs ordinarily do unless the
   *  explicit unsafe bypass is active. */
  releaseRepoRoot?: () => void;
  /** Set while a Continue is waiting for the working tree: it already shows as running, and a
   *  Stop restores the previous status instead of cancelling (#2396). */
  continuationWait?: boolean;
  /** Auto-land policy of an in-place run (spec 2026-10-20-trunk-based-projects). Set at BOTH
   *  construction sites (`execute`, `runContinuation`) through `landingPolicy`. */
  autoLand?: { checks: string[]; baseBranch?: string; baseLabel: string; attempts: number; inFlight?: Promise<LandResult> };
  /** The project's opt-in `bypassPermissions` (Claude skips every prompt). Set at BOTH
   *  construction sites through `bypassPolicy`. */
  bypassPermissions?: boolean;
  /** A read-only Ask task: read-only tools, no repo-root lease. */
  readOnly?: boolean;
  /** A manager's read-only task: the backend enforces it too (`AgentRunSpec.enforceReadOnly`). */
  enforceReadOnly?: boolean;
  /** An in-place run (`cwd === repoRoot`) that parked — on a question, or as a monitor waiting
   *  for its dispatched children — gives the exclusive working-tree lease back while it sits
   *  (`parkRepoRoot`), so other in-place tasks are not stuck behind a session that is not
   *  touching the tree. `deliverMessage` takes it back before the session resumes. */
  repoRootParked?: boolean;
  /** The one in-flight re-acquire, so several wake-ups arriving while it waits share it instead
   *  of each chaining a lease of its own behind the first (which would never be released). */
  repoRootResume?: Promise<boolean>;
  /** Durable directional-usage accounting state for the current runner
   * invocation. Provider-local turn ids are unique only within this epoch. */
  usageInvocation?: {
    stepId: string;
    epoch: number;
    observed: boolean;
    startedTurns: Set<string>;
    recordedTurns: Set<string>;
  };
}

/**
 * Whether `def` exports the reviewed PR into `prCheckoutDir`. Includes legacy built-in `review-pr`
 * snapshots recorded before `github.pr-checkout` was added, so continuing an older review task
 * still gets a fresh PR checkout.
 */
function workflowChecksOutPr(def: WorkflowDef | undefined): boolean {
  return !!def && (
    !!def.graph?.nodes.some((n) => n.type === 'github.pr-checkout')
    || (def.name === 'review-pr' && def.source === 'built-in')
  );
}

/**
 * What a workflow's own shape changes about an agent launch. A read-only workflow (review-pr) —
 * one that can neither publish nor grant a file-writing tool — never runs with Claude's
 * bypassPermissions, and its Claude steps may write the run's own artifacts directory; an Ask task
 * gets neither widening. A workflow that checks a PR out lets every step read the PR's folder
 * (`prCheckoutDir`) once it exists — read, never run in, and never written: the agents' working
 * directory stays the task's own tree.
 */
export function workflowLaunchSpec(
  def: WorkflowDef | undefined,
  state: Pick<ActiveRun, 'readOnly'>,
  dirs: { artifacts: string; prCheckout: string },
  exists: (path: string) => boolean = existsSync,
): { readOnlyWorkflow: boolean; artifactsWriteDir?: string; prDirs: string[]; readOnlyPaths: string[] } {
  const readOnlyWorkflow = !!def && isReadOnlyWorkflow(def) && !grantsFileWrites(def);
  const checksOutPr = workflowChecksOutPr(def);
  return {
    readOnlyWorkflow,
    ...(readOnlyWorkflow && !state.readOnly ? { artifactsWriteDir: dirs.artifacts } : {}),
    // The folder itself, never its `tree/`; and only once made — `--add-dir` of a missing path fails.
    prDirs: checksOutPr && exists(dirs.prCheckout) ? [dirs.prCheckout] : [],
    // What the judge and the user read must stay what the checkout wrote.
    readOnlyPaths: checksOutPr
      ? [`${dirs.prCheckout}/**`, `${dirs.artifacts}/pr-*.diff`, `${dirs.artifacts}/pr-*.json`]
      : [],
  };
}

function savedContinuationTools(run: RunRecord | undefined, owner?: StepState): StepToolPolicy | undefined {
  return owner ? owner.toolPolicy : [...(run?.steps ?? [])].reverse().find((step) => step.kind === 'agent' && step.toolPolicy)?.toolPolicy;
}

function resolveAgentStepTools(
  state: Pick<ActiveRun, 'readOnly' | 'enforceReadOnly'>,
  definition?: Pick<WorkflowStepDef, 'allowedTools' | 'bashAllowlist'>,
  saved?: StepToolPolicy,
): StepToolPolicy {
  const enforceReadOnly = state.enforceReadOnly || saved?.enforceReadOnly;
  const enforcement = enforceReadOnly ? { enforceReadOnly: true } : {};
  if (state.readOnly) return { allowedTools: [...READ_ONLY_TOOLS], ...enforcement };
  if (saved) return { ...saved, ...enforcement };
  return {
    allowedTools: [...(definition?.allowedTools ?? DEFAULT_ALLOWED_TOOLS)],
    ...(definition?.bashAllowlist !== undefined ? { bashAllowlist: [...definition.bashAllowlist] } : {}),
    ...enforcement,
  };
}

/** Safety cap on autonomous auto-continues per run — stops a stuck agent from nudging forever.
 *  Turns taken while the run supervises progressing children spend `MAX_SUPERVISED_CONTINUES`
 *  instead (spec 2026-09-10-dispatch, A15). Exported so the tests assert against the real cap
 *  instead of restating `40`. */
export const MAX_AUTO_CONTINUES = 40;
/** Ceiling on turns nudged or re-prompted while a run supervises queued or running children
 *  (spec 2026-09-10-dispatch, A15). The supervision exemption WIDENS the unattended bound rather
 *  than removing it: a commander that forgets `CEZ:MONITORING` and narrates every turn is still
 *  stopped, at about two hours of one-minute turns, which covers the 1–2 h orchestrations the
 *  exemption exists for. Every settled child's report and every user message reset it, so a
 *  tree that keeps making progress never reaches it. Exported for the tests. */
export const MAX_SUPERVISED_CONTINUES = 120;
/** Consecutive output-free turns after which an autonomous run parks instead of
 *  taking another nudge. A turn counts as empty when the agent emitted no text
 *  AND made no tool calls — a stuck agent answering every nudge with an
 *  instantly-ending empty turn spins `tryAutonomousNudge` at full speed, and
 *  every iteration pays the turn-end git/diff/namer/SSE work (live incident:
 *  tens of thousands of empty turns wedged the host). Five tolerates the odd
 *  blank turn while stopping a tight spin in seconds; the run parks `waiting`,
 *  and a user message resets the streak (`sendMessage`). Applies whether or not the run
 *  supervises children — five straight silent turns are evidence of stuckness either way, and a
 *  healthy supervisor narrates or polls (spec 2026-09-10-dispatch, A16). Exported so the tests
 *  assert against the real threshold instead of restating `5`. */
export const MAX_CONSECUTIVE_EMPTY_TURNS = 5;
/** Auto-land failures handed back to the agent before the run gives up (spec 2026-10-20-trunk-based-projects). */
export const MAX_LAND_ATTEMPTS = 3;

/** What the header's Commit step answers (`POST /runs/:id/land`). */
export interface LandAnswer {
  outcome: 'landed' | 'nothing' | 'failed' | 'busy' | 'unavailable';
  message: string;
  sha?: string;
  pushed?: boolean;
}

function landFailurePrompt(outcome: Extract<LandResult, { result: 'failed' }>): string {
  return `cezar could not land your changes — ${outcome.stage} failed:\n\n${outcome.error}\n\nFix this, then end your turn with CEZ:DONE again.`;
}

function landAnswer(outcome: LandResult, base: string, withAgent: boolean): LandAnswer {
  if (outcome.result === 'landed') {
    return {
      outcome: 'landed',
      message: `landed ${outcome.sha.slice(0, 8)} on ${base}${outcome.pushed ? ' and pushed' : ' (committed locally — no upstream)'}`,
      sha: outcome.sha,
      pushed: outcome.pushed,
    };
  }
  if (outcome.result === 'nothing') return { outcome: 'nothing', message: 'nothing to commit' };
  return {
    outcome: 'failed',
    message: withAgent ? `${outcome.stage} failed — sent back to the agent to fix` : `${outcome.stage} failed`,
  };
}
/** An autonomous run may override two consecutive questions before the third parks for an answer.
 * This is deliberately separate from the sticky verbatim-repeat guard: wording can change while
 * the underlying blocker remains, but a clean turn proves the agent resumed useful work. */
export const MAX_CONSECUTIVE_OVERRIDDEN_ASKS = 2;
/** The turn-end nudge text for `#autonomous`. Exported because `scripts/mock-claude.mjs`
 *  RECOGNISES this string to answer a nudge with `CEZ:DONE` (it matches the opening words, since
 *  the nudge carries no `mock:` marker of its own). Rewording it without updating that mock does
 *  not fail loudly at the seam — the nudge still fires and the mock simply never finishes, so the
 *  autonomous tests time out with an unhelpful "condition not met in time". `autonomous-nudge.test.ts`
 *  pins the coupling so the drift is caught here rather than there. */
export const AUTONOMOUS_NUDGE =
  'Continue working autonomously until the task is fully complete. Do not ask me for confirmation or clarification — make reasonable assumptions and proceed. When everything is done, end the session with your done signal.';
/** A monitoring park's PR fingerprint as it parked (#2040). `check` marks the one in-flight
 *  timer check; clearing the wake timer drops it so a late answer cannot wake the run twice. */
interface MonitoringPrWatch {
  pr: number;
  baseline: Promise<string | null>;
  quietChecks: number;
  check?: object;
}
/** Reads a PR's watch fingerprint (`ForgeTasks.prWatchFingerprint`); `null` when it cannot tell. */
export type PrWatchProbe = (repoRoot: string, pr: number) => Promise<string | null>;
/** A parked run's CI wait on its PR: the hub's subscription and the condition keys already seen. */
interface MonitoringPrEvents {
  pr: number;
  off: () => void;
  /** An event woke the run; the next park re-opens it. */
  waking: boolean;
}
/** The condition keys a run's PR events already woke it for; `fired` is undefined until the first read, the baseline. */
interface MonitoringPrFired {
  pr: number;
  fired?: Set<string>;
}
/** Consecutive unchanged checks before a wake-up runs anyway (#2040): a park on a PR run may be
 *  waiting on something the fingerprint cannot see, so it still gets a turn every ~30 min at 5. */
export const MONITORING_PR_QUIET_CHECKS = 5;
const heldKeys = (view: PrWatchView): Set<string> =>
  new Set(TASK_WAIT_CONDITIONS.flatMap((condition) => { const key = prWatchKey(view, condition); return key ? [key] : []; }));
/** A PR probe that has not answered by then reads as unavailable: with an interval configured
 *  the pending check is the park's only exit, so it must settle. */
export const MONITORING_PR_PROBE_TIMEOUT_MS = 60_000;
const MONITORING_WAKE_NUDGE =
  'Re-check the downstream work you were monitoring. Continue toward the task goal; emit CEZ:MONITORING again only if it is still pending.';
/**
 * Handed to a dispatch-tree run that ran IN the repository working tree, parked, gave the
 * exclusive lease back (`parkRepoRoot`) and had to WAIT to get it again — meaning another in-place
 * task held it meanwhile and may have edited the tree (spec 2026-09-10-dispatch).
 *
 * Not sent on the fast path (`claimFreeRepoRoot`): a tree nobody else held cannot have changed, and
 * a warning on every wake-up is a warning nobody reads.
 */
const REPO_ROOT_RESUMED_NOTE =
  'While you were parked, another task held this repository working tree and may have changed files in it. Re-read anything you are about to edit or reason about before you act on it — your earlier view of the tree may be out of date.';

/** How many times a harness phase session is nudged after a turn ends
 *  without the phase result file, before the session is closed and the
 *  driver's fresh-retry takes over (spec 2026-07-24: a spec phase dispatched
 *  a background subagent and ended its turn to await it — the home-harness
 *  habit — which used to close the session, kill the subagent, and fail a
 *  phase whose work was in flight). */
const PHASE_NUDGE_LIMIT = 3;

const PHASE_NUDGE_GRACE_MS = 45_000;

const phaseResultNudge = (resultPath: string): string =>
  [
    'Your phase is not finished: the phase result JSON file has not been written.',
    'If subagents or background work you started are still running, wait for them IN THIS SESSION and fold their output in — do not schedule wake-ups or defer to a later session.',
    `Then write the result file at ${resultPath} and end your turn.`,
  ].join(' ');

/** A small command rejected by posix_spawn never reached the shell. Retrying
 * with different quoting, languages or paths only spends another model turn. */
export function harnessInfrastructureToolFailure(
  result: string,
  commandBytes: number | undefined,
): string | null {
  if (
    /E2BIG: argument list too long, posix_spawn/i.test(result) &&
    commandBytes !== undefined &&
    commandBytes <= 64 * 1024
  ) {
    return (
      `agent shell infrastructure failed before executing a ${commandBytes}-byte command ` +
      '(E2BIG from posix_spawn); the phase was stopped to prevent repeated paid retries'
    );
  }
  return null;
}

/**
 * Auto-resume after a provider usage limit (spec 2026-08-03-auto-resume-after-usage-limit).
 *
 * The wait is the provider's own reset instant plus this grace: resuming AT the boundary races the
 * provider's clock (and its rounding), and one failed resume costs the whole window over again.
 * Thirty seconds is cheap next to five hours and long enough to be past any sane skew.
 */
export const AUTO_RESUME_GRACE_MS = 30_000;
/**
 * Consecutive automatic resumes allowed without a human turn. A resume can only fire after a real
 * reset instant, so this is not a throttle — it is the backstop for the pathological case (a
 * provider that answers "limit reached, retry now" in a loop), and it is deliberately generous
 * enough to sit through a couple of days of five-hour windows.
 */
export const MAX_AUTO_RESUMES = 12;
/**
 * How long a missed deadline stays worth acting on. The promise is "we pick this up when the
 * window reopens" — kept across a restart or an overnight close, which is the case the feature
 * exists for. A day later it is no longer that promise: the user has moved on, and a task
 * springing back to life is a surprise rather than a service. Such a deadline is retired with a
 * note instead of fired, so the only tasks a sweep can revive are ones someone is still waiting on.
 */
export const AUTO_RESUME_MISSED_WINDOW_MS = 24 * 60 * 60_000;

/**
 * How often the queue checks that it is not wedged.
 *
 * A hold is the only thing in the engine that can make an idle queue CORRECT, so it is also the
 * only thing that can make a wedged one look correct. This tick is the way out: cheap (a few
 * in-memory checks), unref'd, and it only ever acts when idling has no justification left.
 */
export const QUEUE_WATCHDOG_MS = 60_000;
/** How often the worktree sweep (orphans, retention, Spotlight markers, slimming) runs. Cheap. */
const RETENTION_SWEEP_MS = 15 * 60_000;
/** Archived-task deletion may ask `gh`: at most hourly, whatever the sweep cadence. */
const ARCHIVED_RETENTION_MS = 60 * 60_000;
/** Archive stops the task's terminals first; give them a moment to release the tree. */
export let ARCHIVE_RECLAIM_DELAY_MS = 1_000;
/** Test seam. */
export function setArchiveReclaimDelayForTests(ms: number): void { ARCHIVE_RECLAIM_DELAY_MS = ms; }
/** Shared empty holds for the common "nothing is held" pump — avoids allocating per sweep. */
const NO_HOLDS: AccountHolds = { deadline: new Set(), inFlight: new Set() };
/** Queue reasons only `pump()` knows and keeps current (`markPumpWaits`). */
const PUMP_WAIT_KINDS: ReadonlySet<QueueWaitReason['kind']> = new Set(['worktree-slot', 'parallel-slot', 'restart-pending']);

function harnessNeedsOperatorAction(ledger: HarnessLedger): boolean {
  return ledger.outcome.status === 'blocked' &&
    ((ledger.environment !== undefined && ledger.environment.status !== 'ready') ||
      harnessValidationNeedsAttention(ledger));
}

async function loadApiKeyHolds(accounts: AgentAccountStore): Promise<ReadonlyMap<string, ApiKeyHold>> {
  const states = await Promise.all(accounts.accounts.filter((account) => account.apiKeyAccount).map(async (account) => {
    const state = await apiKeyAccountState(account);
    return [candidateKey({ provider: account.provider, profileId: account.id }), state] as const;
  }));
  const holds = new Map<string, ApiKeyHold>();
  for (const [key, state] of states) {
    if (state !== 'connected') holds.set(key, state);
  }
  return holds;
}

function blocksStartNow(wait: QueueAccountWait | undefined): boolean {
  return wait !== undefined && wait.kind !== 'account-busy';
}

function waitingForManagerResume(wait: QueueAccountWait | undefined, holds: AccountHolds): boolean {
  return wait?.kind === 'account-resume'
    && wait.accounts.some((key) => holds.inFlight.has(key))
    && wait.accounts.every((key) => holds.deadline.has(key) || holds.inFlight.has(key));
}

/**
 * The statuses a run can be continued from — the record's own way of saying "this run has
 * settled". `review` is in the list because "Send back" is a continuation (spec 009).
 *
 * Also one of the conditions `staleActive` reads (#798).
 */
const CONTINUABLE_STATUSES: readonly RunStatus[] = ['done', 'failed', 'cancelled', 'review'];

/** Posted when a released session finally settles — see `releaseStaleActive` (#798). */
const RELEASED_SESSION_SETTLED_NOTE =
  'a previously stalled agent session finished after it had been released — the task record was'
  + ' left to whichever session owns it now';

/**
 * May this run start, given what its account is holding?
 *
 * The two kinds of hold bind different work, and getting that wrong has produced a bug in each
 * direction (spec 2026-08-03-auto-resume-after-usage-limit):
 *
 *  - a `deadline` hold means the window is KNOWN shut until an instant, so it blocks everything
 *    on that account — resumes included. Exempting them let four resumes fire at once and
 *    re-limit one after another, which is the stampede wearing a different hat.
 *  - an `inFlight` hold means a resume is testing the window right now and nothing is proven, so
 *    it blocks fresh work but not other resumes. Blocking those deadlocked a live workspace.
 */
function accountHeldFor(
  run: Pick<RunRecord, 'runner' | 'agentProfile' | 'harness' | 'steps' | 'status' | 'autoResumeAttempts' | 'autoResumeAccount' | 'autoResumeWindowOpen'>,
  holds: AccountHolds,
  fallbackRunner: RunnerId,
  accounts?: AccountResolution,
  workflow?: WorkflowDef,
): boolean {
  // A workflow with no agent step spends no account budget, so a closed window cannot concern it (#2094).
  if (workflow && !workflow.steps.some((s) => stepKind(s) === 'agent')) return false;
  return admissionAccountKeys(run, fallbackRunner, accounts).some((key) =>
    holds.deadline.has(key) || (holds.inFlight.has(key) && !resumeInFlight(run)));
}

/**
 * Which agent ACCOUNT a run's work runs on — the thing a provider usage limit actually closes
 * (spec 2026-08-03-auto-resume-after-usage-limit).
 *
 * Backend plus agent account, because those are the two axes a limit is scoped to: a Claude
 * limit must never stall a Codex task, and a second Claude login is a second budget. A record
 * that names no runner has not started yet and will take the configured default, which is what
 * `fallbackRunner` carries; a run that HAS started always carries its resolved runner (execute
 * persists it), and only started runs can be holding.
 */
export function runAccountKey(
  run: Pick<RunRecord, 'runner' | 'agentProfile' | 'harness' | 'autoResumeAccount'> & { steps?: RunRecord['steps'] },
  fallbackRunner: RunnerId,
  accounts?: AccountResolution,
): string {
  // A shared council step cannot identify the limited reviewer.
  if (run.harness && run.autoResumeAccount) return run.autoResumeAccount;
  const runner = run.runner ?? fallbackRunner;
  // Without the account store the old literal key stands (#1722 resolves only what it can read).
  if (!accounts) return `${runner}:${run.agentProfile ?? 'default'}`;
  // A holding run is keyed on the account its steps recorded; a run asking to start has no
  // recording yet, so it resolves as the spawn will: its override, else the repo's selection.
  const explicit = accounts.holding
    ? recordedProfileFor({ ...run, runner, steps: run.steps ?? [] } as RunRecord, runner)
    : run.agentProfile;
  // A named account keeps its own key (a stale id is still its own budget to the user).
  if (explicit !== undefined) return `${runner}:${explicit}`;
  const known = accounts.resolved?.get(runner);
  if (known !== undefined) return `${runner}:${known}`;
  const id = resolveAccountId(accounts.store, { provider: runner, repoRoot: accounts.repoRoot });
  accounts.resolved?.set(runner, id);
  return `${runner}:${id}`;
}

/** What `runAccountKey` needs to resolve an absent `agentProfile` to the account that really runs (#1722). */
export interface AccountResolution {
  store: AgentAccountStore;
  repoRoot: string;
  /** True when keying a run that holds the account (reads its recorded step), false when it asks to start. */
  holding?: boolean;
  /** One sweep's resolved default account per runner: the same for every run of the repo. */
  resolved?: Map<RunnerId, string>;
}

// Keep harness attribution comparable to ordinary account holds: a role on another backend runs
// on that backend's repo selection, which is what #1722 keys an absent profile on.
function harnessAccountKey(
  run: Pick<RunRecord, 'runner' | 'agentProfile'> | undefined,
  backend: RunnerId,
  accounts?: AccountResolution,
): string {
  const explicit = backend === run?.runner ? run?.agentProfile : undefined;
  if (explicit !== undefined || !accounts) return `${backend}:${explicit ?? 'default'}`;
  return `${backend}:${resolveAccountId(accounts.store, { provider: backend, repoRoot: accounts.repoRoot })}`;
}

function admissionAccountKeys(
  run: Parameters<typeof accountHeldFor>[0],
  fallbackRunner: RunnerId,
  accounts?: AccountResolution,
): string[] {
  const roles = run.harness?.roles;
  // A resume must test its own window before gating new role work.
  if (!roles || resumeInFlight(run)) return [runAccountKey(run, fallbackRunner, accounts)];
  const keys = run.autoResumeAccount ? [run.autoResumeAccount] : [];
  for (const role of [roles.orchestrator, roles.implementer, ...roles.reviewers]) {
    if (role.runner !== 'harness') keys.push(harnessAccountKey(run, role.runner, accounts));
  }
  return [...new Set(keys)];
}

/**
 * Is this run an automatic resume that has not completed a turn yet?
 *
 * Such a run is the work the reopened window is FOR, so the hold must never apply to it — not
 * its own, and not another resume's. Two resumes that hold each other is a deadlock the queue
 * cannot recover from: both sit `queued` with a counter and no deadline, each waiting for the
 * other to prove a window neither will ever get to test. That is the shape a live run produced
 * — two scheduled tasks fired, both went `queued`, and nothing in the workspace moved again.
 *
 * The hold exists to stop NEW work walking into a closed window. A resume is not new work.
 */
function resumeInFlight(run: Pick<RunRecord, 'status' | 'autoResumeAttempts' | 'autoResumeWindowOpen'>): boolean {
  // Once the resumed session has observed the window open, nothing is left to test (#2525).
  return (
    run.autoResumeAttempts !== undefined && !run.autoResumeWindowOpen && (run.status === 'queued' || run.status === 'running')
  );
}

const AGENT_FALLBACK_PROMPT =
  'The previous agent on this task ran out of its usage allowance, and cezar handed the task to you. Read the handoff file (CEZ_HANDOFF_FILE) to recover context, inspect the worktree (git status, git log) to see what is already done, then continue the task from where it stopped. Do not redo work that is already committed.';

/** The server's provider gate, for fallback admission (spec 2026-10-20-agent-usage-limit-fallback):
 *  why a provider/account cannot run now, or null. Absent outside the server (`cezar run`, tests). */
let fallbackProviderCheck: ((provider: ProviderId, profileId: string, repoRoot: string) => Promise<string | null>) | undefined;
export function setFallbackProviderCheck(check: typeof fallbackProviderCheck): void {
  fallbackProviderCheck = check;
}

/** `codex · Work` — the same name Settings → Agents → Automatic fallback shows for the row. */
function fallbackLabel(key: string, accounts?: AgentAccountStore | null): string {
  const [provider = 'claude', profileId = DEFAULT_AGENT_ACCOUNT_ID] = key.split(':');
  if (profileId === DEFAULT_AGENT_ACCOUNT_ID) return `${provider} · Default`;
  const account = accounts?.accounts.find((a) => a.id === profileId && a.provider === provider);
  return `${provider} · ${account?.label || profileId}`;
}

/** A scheduled run's binding guards its launch only (spec 2026-10-07-deferred-task-start): once an
 *  agent step has recorded the account it spawned under, later steps, Continue and recovery resolve
 *  as for any run. The recorded `profileId` is durable, so the answer survives a restart. */
function deferredBindingActive(run: Pick<RunRecord, 'id' | 'deferredBinding' | 'steps'>, runs: readonly RunRecord[]): boolean {
  if (!run.deferredBinding || run.steps.some(step => step.profileId !== undefined)) return false;
  // A declarative child may own the first session. Its durable step attribution also releases
  // the parent's later steps, including after recovery; unrelated trees must not release it.
  const children = new Map<string, RunRecord[]>();
  for (const child of runs) {
    const parentId = child.dispatch?.parentRunId;
    if (parentId) children.set(parentId, [...(children.get(parentId) ?? []), child]);
  }
  const pending = [run.id];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    for (const child of children.get(id) ?? []) {
      if (child.steps.some(step => step.profileId !== undefined)) return false;
      pending.push(child.id);
    }
  }
  return true;
}

const AUTO_RESUME_PROMPT =
  'The provider usage limit that interrupted this task has reset. Read the handoff file (CEZ_HANDOFF_FILE) to recover context, then continue the task from where you left off.';
type AutoResumeReason = NonNullable<RunRecord['autoResumeReason']>;
const AUTH_RECONNECTED_PROMPT = 'Your sign-in was renewed. Continue where you stopped.';
const LOW_DISK_RETRY_NOTE = 'the disk has room again — retrying the task that was stopped for low disk space';
const LOW_DISK_RETRY_PROMPT =
  'This task was stopped because the disk was almost full; cezar has freed space since. Read the handoff file (CEZ_HANDOFF_FILE) if there is one, then start or continue the task from where it stopped.';
const TRANSIENT_RETRY_PROMPT =
  'Your previous turn stopped on a temporary provider error (overloaded, unreachable or a login refresh race), not on anything in the task. Read the handoff file (CEZ_HANDOFF_FILE) to recover context, then continue the task from where you left off.';

/** Which automatic resume a failure earns: a usage limit's reset window or a transient retry. */
function autoResumeReasonFor(error: string | undefined): AutoResumeReason | undefined {
  if (parseUsageLimit(error)) return 'usage_limit';
  return classifyAgentFailure(error) === 'transient' ? 'transient' : undefined;
}

function autoResumeCap(reason: AutoResumeReason | undefined, error?: string): number {
  return reason === 'transient' ? transientRetryCap(error) : MAX_AUTO_RESUMES;
}
/**
 * The wake instant as a human reads it — local, to the SECOND, with the zone named. The
 * transcript line is what someone scanning a stalled task actually reads, and "18:41" is not
 * enough to tell a wait that is nearly over from one that just started; the machine-readable ISO
 * copy lives on `RunRecord.autoResumeAt`. Server-side formatting is honest here because cezar is
 * local-first: the process and the browser reading it are the same machine.
 */
/** A dispatched child's copy of its parent's manager policy — the manager's whole list, so admission
 *  skips the child's own account and keeps the parent's. On the child's runner a fallback keeps the
 *  CHILD's model (or the runner default); elsewhere the model the engine checked for that runner. */
function childFallbackPolicy(policy: NonNullable<RunRecord['fallbackPolicy']>, runner: RunnerId, model: string | undefined): NonNullable<RunRecord['fallbackPolicy']> {
  return {
    ...policy,
    candidates: policy.candidates.map(({ model: parentModel, ...candidate }) => ({
      ...candidate,
      ...(candidate.provider === runner ? (model ? { model } : {}) : parentModel ? { model: parentModel } : {}),
    })),
  };
}

function formatWakeInstant(at: Date): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' }).format(at);
}

export interface StartRunInput {
  /** Resolved task tags (spec 2026-11-23-task-tags). A lens only: the engine never reads them. */
  tags?: RunRecord['tags'];
  /** Internal scheduled launch identity, persisted before any naming or execution side effect. */
  scheduledLaunch?: { id: string; provenance: NonNullable<RunRecord['automationTrigger']>; binding: NonNullable<RunRecord['deferredBinding']> };
  /** Internal child admission: inherit the launch guard without the scheduler's run identity. */
  deferredBinding?: RunRecord['deferredBinding'];
  task: string;
  /** The cockpit device that started this task (telemetry only, `x-cezar-sid`). */
  deviceSid?: string;
  /** Where the task came from (telemetry only, `task_origin`); unset = derived in `taskOriginOf`. */
  origin?: TaskOrigin;
  model?: string;
  /** Per-task Codex reasoning level. Undefined delegates to the native App Server default. */
  reasoningEffort?: string;
  /** Agent backend chosen for this task (GUI). Unset = the config default. */
  runner?: RunnerId;
  /** Agent account for this task (spec 2026-07-29-agent-profiles), applying to steps that run
   *  on `runner`. Unset = the project's own selection. Persisted on the record so the choice
   *  survives into resume and Continue, and so the thread can say which account did the work. */
  agentProfile?: string;
  /** Creation timestamp from the exact profile admitted alongside `agentProfile`. */
  agentProfileAddedAt?: string;
  agentProfileIncarnation?: string;
  /** Automatic pre-launch replacement. Keep the admitted profile bound through the queue. */
  startupFallback?: { from: string; to: string };
  /** Attachments pasted into the new-task form — persisted when the run is created and
   *  delivered once, with the first agent step's opening message. Images ride along as blocks the
   *  model can view; a file (#950) only ever reaches the agent as the path it was written to. */
  images?: PastedContent[];
  /** Per-run system-prompt override (`POST /api/runs`, programmatic callers).
   *  Replaces the `config.json` default for this run — see
   *  `resolveExtraSystemPrompt` for the precedence contract. */
  systemPrompt?: string;
  /** Manager provenance also carries the task's restrictions to descendants and continuations. */
  startedByManager?: RunRecord['startedByManager'];
  /** A dispatched child of a manager's task keeps its parent's manager fallback policy. */
  inheritedFallbackPolicy?: RunRecord['fallbackPolicy'];
  /** The manager's agent choice: a timeline note, and its other allowed accounts for a usage limit
   *  (absent: the project's own fallback policy). */
  managerAgent?: { managerId?: string; note: string; routed?: true; modelExplicit?: boolean; fallback?: Array<{ provider: RunnerId; profileId: string; model?: string }> };
  /** Composer opt-out (#worktree-toggle): `false` runs the task in the repo
   *  working tree instead of an isolated worktree. Undefined/`true` keeps the
   *  default per-task worktree. Ignored for variants (they always isolate). */
  worktree?: boolean;
  /** With `worktree: false`: switch the repo checkout to a branch forked from the base first
   *  (spec 2026-10-19-repo-git-sync). `branch` names it; else the namer, else `cez/<id8>`. */
  newBranch?: boolean;
  branch?: string;
  /** A read-only Ask task (spec 2026-10-20-trunk-based-projects): in place, read-only tools,
   *  no repo-root lease, never lands. Wins over `worktree`, `newBranch` and dispatch. */
  readOnly?: boolean;
  /** With `readOnly`: the backend enforces it too, with no `gh` login and no private MCP, or the
   *  run refuses to start (spec 2026-10-31-managers). Only a manager sets it; Ask never does. */
  enforceReadOnly?: boolean;
  /** Autonomous mode (#autonomous): the run never parks at `waiting` for the
   *  user — turn-ends auto-continue until the agent signals done or the safety
   *  cap is hit. No "needs you" is ever raised. */
  autonomous?: boolean;
  /** Follow-up inbox generation (spec 007, #444). Omitted means enabled for
   *  compatibility; the handoff journal runs either way. */
  generateFollowups?: boolean;
  /** This run's place in a dispatch tree (spec 2026-09-10-dispatch): root, parent, kind and
   *  budget. Persisted on the record at creation, because that is where every later consumer
   *  reads it — `execute()` runs from the RECORD, and so does restart recovery. */
  dispatch?: RunDispatch;
  /** The composer's Dispatch toggle (spec 2026-09-10-dispatch): start this run as the ROOT of a
   *  dispatch tree with the user's limits. Persisted as `dispatch.intent`; a worktree opt-out is
   *  overridden, because children fork the root's commits and an in-place run has no branch. */
  dispatchIntent?: DispatchIntent;
  /** Launch-time child-creation authorization, independent of the optional fan-out intent. */
  dispatchAuthorized?: boolean;
  /** Attachments from the queued prompt stack (#472), re-encoded from disk by
   *  `hydrateQueuedInput` at dequeue. Kept separate from `images` because those
   *  are persisted into `taskImages` by `startRun()` — folding
   *  the stack's (already-persisted) files in there would write duplicate files
   *  and make the task bubble render the stack's images as its own. In-memory
   *  only: rebuilt from the record on every hydration, never persisted. */
  stackedImages?: ContentBlock[];
  /** cez-harness run parameters (spec 2026-07-23-harness-orchestration) —
   *  meaningful only with the built-in harness workflows. `roles` (2026-07-24)
   *  is the role-based selection and wins over `profile`; absent both means
   *  the `standard` graph. */
  harness?: {
    profile?: HarnessProfile;
    skillProfile?: HarnessSkillProfile;
    roles?: HarnessRolesInput;
    issueId?: string;
    baseAcknowledgement?: {
      configuredBase: string;
      remoteDefault: string;
      reason: string;
    };
  };
  /**
   * Fork the worktree from this commit instead of the configured base (spec
   * 2026-10-06-agentic-e2e-checks Phase 3) — a pull request's fetched head. Internal: only
   * `checkout: 'pr-head'` automations set it; `POST /runs` has no such field. Recorded as the
   * run's `baseBranch`, so diffs measure only what this run changed on top of the PR, and it
   * forces a worktree — testing a PR in the user's own checkout would test the wrong tree.
   */
  forkRef?: { sha: string; label: string; pr: RunRecord['prHead'] & object; prUrl: string; untrusted: boolean };
  /**
   * Internal (#2660): the ref `POST /runs` resolved from the caller's `baseBranch`. Recorded as
   * the run's `baseBranch` before queueing, so a queued or revived run never re-reads the config.
   */
  forkBase?: string;
  /** What an impact run assesses, pinned by `POST /impact` (spec 2026-10-22-html-artifacts-and-
   *  impact Q10). Internal like `forkRef`: `POST /runs` has no such field. */
  subject?: RunSubject;
  /** Internal (#1300): this job resumes the agent step a usage limit interrupted. Set only by
   *  `fireAutoResume` (and a restart that revives that queued job), never derived in `execute`. */
  usageLimitResume?: boolean;
}

/**
 * The effective "extra" system prompt for a run (spec §protocol v2, R2 2.3):
 * the per-run override (`POST /api/runs` `systemPrompt`) REPLACES the
 * `config.json` default — they are the same knob at two scopes, so the more
 * specific one wins outright; they never concatenate. The global instructions
 * (`~/.cezar/config.json` `systemPrompt`) are a different knob: they always
 * ride along, placed FIRST and take precedence over repository and workflow guidance.
 * The result is ADDITIVE to the skill body and the handoff contract (see
 * `composeSystemPrompt`). Blank strings count as unset.
 */
export function resolveExtraSystemPrompt(
  override: string | undefined,
  configDefault: string | undefined,
  globalDefault?: string,
): string | undefined {
  const project = override?.trim() || configDefault?.trim() || undefined;
  const global = globalDefault?.trim() || undefined;
  if (!global) return project;
  if (!project) return `${GLOBAL_INSTRUCTIONS_HEADING}\n\n${global}`;
  return [
    `${GLOBAL_INSTRUCTIONS_HEADING}\n\n${global}`,
    `${PROJECT_INSTRUCTIONS_HEADING}\n\n${project}`,
  ].join('\n\n---\n\n');
}

export { GLOBAL_INSTRUCTIONS_HEADING };
export const PROJECT_INSTRUCTIONS_HEADING =
  '## Project instructions\n\nThese apply to this project unless they conflict with the global instructions above.';

/** What records written before the unmarked-turn rule carry, so they still peel (`splitTaskRules`). */
const LEGACY_MANAGER_TASK_SYSTEM_PROMPT = 'A cezar manager started this task. Do not merge pull requests or enable automations: leave that to the user.';
const MANAGER_TASK_SYSTEM_PROMPT = `${LEGACY_MANAGER_TASK_SYSTEM_PROMPT} Its manager relays your questions to the user, so never end a turn waiting for a reply in this chat. End with CEZ:DONE when finished, CEZ:ASK when you need a decision or feedback (the user sees a question box and the answer comes back to you), or CEZ:MONITORING while your own downstream work runs.`;

/** The manager line for a run's prompt. The relay sentence only when a manager follows the run right
 *  now (`followed`, the probe behind the nudge and the card); otherwise, and for a dispatched subtask
 *  (it answers to its parent task, never with Guard asks), the plain line. */
function managerTaskRule(run: Pick<RunRecord, 'startedByManager'> | undefined, followed: boolean): string | undefined {
  if (!run?.startedByManager) return undefined;
  return followed ? MANAGER_TASK_SYSTEM_PROMPT : LEGACY_MANAGER_TASK_SYSTEM_PROMPT;
}

const PART_DIVIDER = '\n\n---\n\n';

/** Every heading a record may have been saved under (#1693, #2257, #2488), so an old record still parses. */
const GLOBAL_HEADINGS: readonly string[] = [GLOBAL_INSTRUCTIONS_HEADING, ...LEGACY_GLOBAL_HEADINGS];
const PROJECT_HEADING_TITLE = '## Project instructions\n\n';

/** Peels the task rules `execute` composes after the extra prompt off the END, in their fixed order
 *  (manager line, landing, read-only), so the same words inside instruction text are never taken. */
function splitTaskRules(text: string): { extra: string; rules: string[] } {
  const matchers: Array<(part: string) => boolean> = [
    (part) => part === READ_ONLY_PROMPT,
    (part) => part.startsWith(LANDING_PROMPT_LEAD),
    (part) => part === MANAGER_TASK_SYSTEM_PROMPT || part === LEGACY_MANAGER_TASK_SYSTEM_PROMPT,
  ];
  let extra = text;
  const rules: string[] = [];
  for (const matches of matchers) {
    const at = extra.lastIndexOf(PART_DIVIDER);
    const part = at < 0 ? extra : extra.slice(at + PART_DIVIDER.length);
    if (!matches(part)) continue;
    rules.unshift(part);
    extra = at < 0 ? '' : extra.slice(0, at);
  }
  return { extra, rules };
}

/** The project text inside a recorded extra prompt: a global block is recognised only by a heading
 *  cezar wrote, or by the project part after it, so repository text that merely starts with
 *  `## Global instructions` stays project text. */
function recordedProjectText(extra: string): string {
  const known = GLOBAL_HEADINGS.find((heading) => extra === heading || extra.startsWith(`${heading}\n\n`));
  const split = (known || extra.startsWith('## Global instructions\n\n'))
    ? extra.indexOf(`${PART_DIVIDER}${PROJECT_HEADING_TITLE}`)
    : -1;
  if (split >= 0) {
    const project = extra.slice(split + PART_DIVIDER.length);
    const explained = project.indexOf('\n\n', PROJECT_HEADING_TITLE.length);
    return explained < 0 ? '' : project.slice(explained + 2);
  }
  return known ? '' : extra;
}

/** `withCurrentGlobalInstructions`, split so a session can put `globalBlock` above the skill and
 *  dispatch parts (#2617); `combined` is what the run record echoes. */
export function splitExtraSystemPrompt(
  stored: string | undefined,
  current: string | undefined,
): { globalBlock: string | undefined; rest: string | undefined; combined: string | undefined } {
  const { extra, rules } = splitTaskRules(stored?.trim() ?? '');
  const project = recordedProjectText(extra).trim() || undefined;
  const global = current?.trim() || undefined;
  const globalBlock = global ? `${GLOBAL_INSTRUCTIONS_HEADING}\n\n${global}` : undefined;
  const projectBlock = project
    ? (globalBlock ? `${PROJECT_INSTRUCTIONS_HEADING}\n\n${project}` : project)
    : undefined;
  const rest = composeSystemPrompt(projectBlock, ...rules) || undefined;
  const combined = composeSystemPrompt(globalBlock, rest) || undefined;
  return { globalBlock, rest, combined };
}

/**
 * A run's recorded extra prompt rebuilt around the CURRENT global instructions. The record snapshots
 * them at start, so a Continue, resume or agent switch would otherwise keep the text from before the
 * user edited Settings, or none when they were set later. The project text and the task rules after
 * it (manager line, landing, read-only) are kept as recorded.
 */
export function withCurrentGlobalInstructions(stored: string | undefined, current: string | undefined): string | undefined {
  return splitExtraSystemPrompt(stored, current).combined;
}

/**
 * Joins the parts of a system prompt in the order given — at the session sites: the global
 * rules, the skill body, dispatch/automations guidance, the rest of the run's extra prompt, then
 * the handoff contract (#2617). Blank parts drop out; survivors join with `\n\n---\n\n`.
 */
export function composeSystemPrompt(...parts: Array<string | undefined>): string {
  return parts
    .map((p) => p?.trim())
    .filter((p): p is string => Boolean(p))
    .join('\n\n---\n\n');
}

/**
 * The DISPATCH prompt part of a run's system prompt (spec 2026-09-10-dispatch) — composed at
 * BOTH session sites, so a task knows how to dispatch and report on its first step, on every
 * Continue, and after a restart.
 *
 * Older dispatched runs stored this text in their extra prompt. Keep those snapshots from
 * repeating it on Continue; new children receive it only from `prepareDispatchSession`.
 */
export function dispatchPromptPart(prompt: string | undefined, extra: string | undefined): string | undefined {
  const part = prompt?.trim();
  if (!part) return undefined;
  return extra?.includes(part) ? undefined : part;
}

/**
 * The directories a spawned agent may reach outside its worktree: the run-state
 * folder that holds its handoff file and its pasted attachments, the attachment
 * library when the project has one (#929), plus its own temp directory when this
 * run got one (#785). Handing an agent a `TMPDIR` its file tools are not allowed
 * to write would trade one silent failure for another, so the two travel
 * together; under `CEZ_AGENT_TMPDIR=0` there is no per-run directory and the
 * list is exactly what it always was.
 *
 * The library is on this list for the same reason `runsDir` is: `pastedAttachmentsText`
 * NAMES it in the note appended to a message, and a directory an agent is told to look in
 * but whose `Read`/`Glob` it is refused is worse than one it was never told about — headless
 * runs use `--permission-mode dontAsk`, so the refusal does not even prompt. Pass `undefined`
 * when the project has no library yet: `--add-dir` on a path that is not there is its own
 * failure, and a project where nothing has been filed has nothing to grant.
 */
export function agentDirectories(
  runsDir: string,
  libraryDir: string | undefined,
  env: Record<string, string>,
): string[] {
  // Every `--add-dir` is a sandbox write root on Linux.
  if (env.CEZ_HARNESS_STAGE_ONLY === '1') {
    return [...(env.CEZ_HARNESS_OUTPUT_DIR ? [env.CEZ_HARNESS_OUTPUT_DIR] : []), ...(env.TMPDIR ? [env.TMPDIR] : [])];
  }
  const dirs = [runsDir, ...(libraryDir ? [libraryDir] : []), ...(env.TMPDIR ? [env.TMPDIR] : [])];
  // A dispatched run's tree directory (spec 2026-09-10-dispatch: the filesystem channel) — its
  // brief, its notes, its inbox. Same rule as TMPDIR: the env names it, so the file tools must
  // reach it.
  if (env.CEZ_TREE_DIR) dirs.push(env.CEZ_TREE_DIR);
  // The artifacts directory (spec 2026-10-22-html-artifacts): named in every step's prompt.
  if (env.CEZ_ARTIFACTS_DIR) dirs.push(env.CEZ_ARTIFACTS_DIR);
  return dirs;
}

/**
 * Materialized pasted attachment: the on-disk name/serving-URL pair the
 * transcript already used, plus the absolute path that lets the agent
 * operate on the file itself — save it, `cp` it, attach it to a GitHub
 * issue/PR (#357). `path` is only ever an absolute path under
 * `.ai/cezar/runs/<runId>-images/` (see `RunManager.persistAttachment`).
 */
/** Inverse of `attachmentExtension` (#472) — a persisted attachment is re-encoded from disk at
 *  dequeue and needs its media type back. Only ever asked about IMAGE names (a file reaches the
 *  agent as a path, never as a block), so an unknown extension still answers `image/png`: that is
 *  the pre-existing fallback for the `.img` an SVG or a BMP paste lands as. */
export function mediaTypeFor(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase();
  return ext === 'jpg' ? 'image/jpeg'
    : ext === 'webp' ? 'image/webp'
    : ext === 'gif' ? 'image/gif'
    : 'image/png';
}

/** Highest `<prefix>-<n>.<ext>` suffix already present in a run's image dir (#472).
 *  `screenshot-*` and `pasted-*` share one numbering space, so this scans both and
 *  returns 0 for a missing/empty directory. */
export function highestImageSeq(dir: string): number {
  try {
    return readdirSync(dir).reduce((max, name) => {
      const m = /^(?:screenshot|pasted)-(\d+)\./.exec(name);
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0);
  } catch {
    return 0;
  }
}

export interface PersistedAttachment {
  name: string;
  url: string;
  path: string;
}

/** The per-project attachment library (#929): one folder per repository holding every document a
 *  user has attached to any task in it, under the name they know it by. Ignored via
 *  `ensureDataGitignore` — it is USER content and must never surface in their `git status`. */
export function attachmentLibraryDir(dataDir: string): string {
  return join(dataDir, 'attachments');
}

/** How many `<stem>-<n>.<ext>` variants to try before giving up on a name. */
const MAX_LIBRARY_COLLISION_ATTEMPTS = 100;

/**
 * File a copy of an attachment in the per-project library and answer where it landed, or `null`
 * when it could not be filed.
 *
 * Two files with the same name are the common case here, not the edge case — a library spanning
 * every task in a repository collects a great many `notes.md` — so the name is resolved against
 * CONTENT first: byte-identical means the same document, and the existing copy is reused rather
 * than duplicated (attaching the same brief to six tasks leaves one file, not six). Only a genuine
 * clash — same name, different bytes — takes a `-2`/`-3` suffix.
 *
 * Strictly best-effort, exactly like `persistAttachment`: this is a convenience copy of a file
 * that is already safely on disk in the run folder, so a read-only volume or a full disk must cost
 * the user the library entry and nothing else.
 *
 * Concurrency note: the exclusive create plus content compare below is exact within one process,
 * because these writes are synchronous and cannot interleave. Two cezar processes on the same
 * repository can have the second read a partially written file, miss the dedupe and keep a
 * redundant `-2` copy. That is the best-effort contract doing its job, not a bug to fix here.
 */
export function copyToAttachmentLibrary(dataDir: string, name: string, bytes: Buffer): string | null {
  try {
    // Defense in depth: every caller today comes through `toPastedContent`, which sanitizes at the
    // wire boundary — but `FileBlock.name` is a plain `string`, so a future route that builds one
    // directly would hand a raw client value to `join()` below and the failure would be a path
    // traversal rather than a type error. The check belongs next to the write that would suffer
    // from its absence.
    if (name !== basename(name) || name.startsWith('.') || name === '') return null;
    const dir = attachmentLibraryDir(dataDir);
    mkdirSync(dir, { recursive: true });
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let attempt = 1; attempt <= MAX_LIBRARY_COLLISION_ATTEMPTS; attempt += 1) {
      const candidate = attempt === 1 ? name : `${stem}-${attempt}${ext}`;
      const path = join(dir, candidate);
      try {
        // Exclusive create, so two runs persisting at once cannot overwrite each other's file
        // between the existence check and the write.
        writeFileSync(path, bytes, { flag: 'wx' });
        return path;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
      // Taken. The same document already filed here is a hit, not a collision.
      if (readFileSync(path).equals(bytes)) return path;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * A user attachment that is NOT an image (#950) — a PDF, a `.txt`, a `.md`.
 *
 * Deliberately not a `ContentBlock` variant: `ContentBlock` is the runner protocol
 * (`AGENT_PROTOCOL.md`), and a file has nothing a model can look at. The RunManager
 * converts these into files on disk plus a path in the prompt before anything is
 * handed to a session, so a `file` block can never reach a backend.
 */
export interface FileBlock {
  type: 'file';
  mediaType: string;
  data: string;
  /** The user's own filename, ALREADY through `sanitizeAttachmentName` — `toPastedContent` is the
   *  wire boundary and does it there, so no raw client string travels past it. Absent when the
   *  client sent none, or when nothing usable survived sanitization. Names the copy in the
   *  per-project attachment library (#929); the run folder still names files itself. */
  name?: string;
}

/** What the routes hand the engine: image/text blocks the session will see, plus file blocks it
 *  will never see. Every RunManager entry point accepts this wider type. */
export type PastedContent = ContentBlock | FileBlock;

// Metadata belongs to the original in-memory block, never the vendor protocol. Queue
// persistence files the library copy before serializing; deferred delivery retains the block.
const imageLibraryNames = new WeakMap<ContentBlock, string>();

/** Convert a wire attachment without writing files. Named images are filed only when
 * RunManager persists an accepted user attachment, on the same terms as documents. */
export function toPastedContent(
  attachment: {
    mediaType: string;
    data: string;
    name?: string;
  },
): PastedContent {
  if (isImageMediaType(attachment.mediaType)) {
    const block: ContentBlock = {
      type: 'image', source: { type: 'base64', media_type: attachment.mediaType, data: attachment.data },
    };
    const name = attachment.name ? sanitizeAttachmentName(attachment.name, attachment.mediaType) : null;
    if (name) imageLibraryNames.set(block, name);
    return block;
  }
  const name = attachment.name ? sanitizeAttachmentName(attachment.name, attachment.mediaType) : null;
  return { type: 'file', mediaType: attachment.mediaType, data: attachment.data, ...(name ? { name } : {}) };
}

/** The image blocks of a mixed list — what may be delivered to a session. */
export function contentBlocksOf(content: readonly PastedContent[]): ContentBlock[] {
  return content.filter((b): b is ContentBlock => b.type !== 'file');
}

/** The opening prompt of a task given as attachments alone (telemetry 18c930de). */
export const ATTACHMENT_ONLY_TASK = 'The user attached the files below without a written task — work out what they need from them.';

/**
 * Plain-text note listing the absolute paths of pasted attachments, appended
 * to the message that carries them (#357). The base64 image blocks stay in
 * the message for the model to *view*; this note is what lets it *use* the
 * files as files — and the only usable reference on backends (codex,
 * opencode) whose `textOf()` drops image blocks before reaching the model.
 */
export function pastedAttachmentsText(attachments: PersistedAttachment[], libraryDir?: string): string {
  const list = attachments.map((a) => `- ${a.path}`).join('\n');
  // The library (#929) is pointed at as a DIRECTORY rather than per-file, deliberately: the paths
  // above already cover the files on THIS message, and what the library is for is the file the
  // user attached to some earlier task and now refers to only by name. Naming the folder also
  // keeps the note independent of per-attachment state, which does not survive the re-read at
  // dequeue (`readPersistedAttachments` reconstructs an attachment from its URL alone).
  // Says "documents and named images", not "attachments": an upload that arrived without a name of
  // its own — a clipboard paste, typically — is never filed (#929, #960), so a note promising every
  // attachment would send an agent hunting for last week's pasted screenshot in a folder that was
  // never going to hold it.
  const library = libraryDir
    ? `Documents and named images attached anywhere in this project are also kept under their ` +
      `original names in ${libraryDir} — look there for a file the user names but did not attach ` +
      `to this message.\n`
    : '';
  return (
    `The user attached ${attachments.length} pasted file${attachments.length > 1 ? 's' : ''}, ` +
    `also saved on disk at:\n${list}\n${library}` +
    `When the task involves saving, uploading, attaching, or transforming the pasted content ` +
    `(e.g. attaching to a GitHub issue/PR, copying into the repo), operate on these files — do ` +
    `not attempt to reconstruct them from the conversation. ` +
    `Read a path above whenever you need to SEE an attachment and no image is visible in this message.`
  );
}

/** Same note as `pastedAttachmentsText`, wrapped as a trailing `ContentBlock`
 *  ready to append to a message's content array. */
export function pastedAttachmentsNote(attachments: PersistedAttachment[], libraryDir?: string): ContentBlock {
  return { type: 'text', text: pastedAttachmentsText(attachments, libraryDir) };
}

/** Variant letters + the fixed diversification hints (spec 010). A runs the
 *  task verbatim; B/C get one constant sentence each — zero configuration. */
export const VARIANT_LETTERS = ['A', 'B', 'C'] as const;
export const VARIANT_HINTS: Record<string, string | undefined> = {
  A: undefined,
  B: 'Approach hint: prefer the minimal, surgical change.',
  C: 'Approach hint: prefer a thorough, structural approach.',
};

const RESTART_CONTINUATION_PROMPT =
  'The cezar process restarted while you were working on this task. Read the handoff file (CEZ_HANDOFF_FILE) to recover context, then continue the task from where you left off.';
/** Opens a `freshContext` continuation, ahead of the instruction. */
export const FRESH_CONTEXT_NOTE =
  'This is a fresh session on the same task, worktree and branch: the earlier conversation was cleared on purpose. Form your own judgement from the code as it is now, and do not rely on earlier verdicts or conclusions, including any in the handoff file.';
/** A queued fresh Continue revived without its persisted instruction (a record from before `freshPrompt`). */
const FRESH_RESTART_PROMPT =
  'The cezar process restarted before this session opened, and the instruction it was opened with was lost. Work out what the task needs now from its objective and the current state of its branch and pull request, then do it.';
const SWITCH_AGENT_PROMPT =
  'Continue this task on the newly selected agent. Use the handoff, conversation and existing worktree to pick up the work. If a user decision was pending, wait for their answer.';
/** Openings cezar sends on its own; recorded like the user's messages, but not instructions. */
const CEZAR_OPENINGS = [
  RESTART_CONTINUATION_PROMPT,
  SWITCH_AGENT_PROMPT,
  AUTO_RESUME_PROMPT,
  TRANSIENT_RETRY_PROMPT,
  AUTH_RECONNECTED_PROMPT,
  'Sent automatically by cezar',
];

interface PendingContinuation {
  stepId: string;
  sessionId: string | undefined;
  backend: RunnerId;
  prompt: string;
  /** Attachments the user pasted into the follow-up composer — images to view, files (#950) to
   *  be given the path of. Persisted when the continuation actually opens, not here. */
  images: PastedContent[];
  attachmentUrls?: string[];
  /** `ContinueRunOptions.freshContext`: no resume and no portable transcript. */
  freshContext?: true;
}

interface ManualAgentHandoff {
  summary: string;
  previousContinuation?: PendingContinuation;
}

/** What re-reading a message's persisted attachments yields: viewable blocks for the images, and
 *  a path for every attachment including the files that have no block. */
interface PersistedAttachments {
  blocks: ContentBlock[];
  attachments: PersistedAttachment[];
}

/** A user-authored live message is made durable before it may wait for the
 *  repository lease. Reusing this preparation when the lease arrives prevents
 *  duplicate transcript events and duplicate attachment files. */
interface PreparedUserMessage {
  text: string;
  persisted: PersistedAttachment[];
  imageLibraryWrites: Array<() => void>;
  skills?: TaskSkillPreparation;
  /** The refreshed-checkout note; `''` once checked or not applicable — the sentinel `awaitingPrep` reads so re-entry does not re-fetch. */
  prCheckoutNote?: string;
}

interface TaskSkillPreparation {
  installed: string[];
  missingShared: string[];
  guidance: string[];
}

const NO_TASK_SKILLS: TaskSkillPreparation = { installed: [], missingShared: [], guidance: [] };

/**
 * The mini workflow engine: executes a `WorkflowDef` against a repo, one step
 * at a time, persisting every event to the RunStore (which the SSE endpoints
 * relay live to the GUI). No GitHub choreography — agent steps and shell
 * checks with bounded retry loops, plus live sessions: the last agent step
 * stays open for follow-ups (`waiting`) until "finish", idle timeout, or
 * cancel. Runs queue behind the workspace-wide `maxParallel` slots (the shared
 * `WorkspaceSemaphore`, spec 2026-07-20 step 2.5) and each run executes in its
 * own git worktree on a `cez/<id8>` branch (spec 006), autosave-committed at
 * turn end and before a draft PR — plus every 90 s when opted in via
 * CEZ_AUTOSAVE=1 (#471). Each autosave records its trigger in the commit
 * subject, so the always-on flushes are not mistaken for the opt-in timer.
 * The user's working tree is never touched.
 */
export class RunManager {
  readonly lifecycle: WorktreeLifecycleCoordinator;

  private readonly active = new Map<string, ActiveRun>();
  /** Check ownership survives a parked continuation without persisting transient state. */
  private readonly checkArtifactSnapshots = new Map<string, Map<string, string>>();
  /** A failed checkpoint remains unsafe when a parked run is continued. */
  private readonly autosaveCheckpointBlockedRuns = new Set<string>();

  /** Release check ownership only when the record has no continuation session left to reuse it. */
  private releaseCheckStateIfUncontinuable(runId: string): void {
    const run = this.store.getRun(runId);
    const canContinue = run?.steps.some((step) => Boolean(step.sessionId)) ?? false;
    if (!canContinue || run?.archived) {
      this.checkArtifactSnapshots.delete(runId);
      this.autosaveCheckpointBlockedRuns.delete(runId);
    }
  }

  /** Retire transient check ownership when archive/delete makes continuation impossible. */
  releaseCheckState(runId: string): void {
    this.checkArtifactSnapshots.delete(runId);
    this.autosaveCheckpointBlockedRuns.delete(runId);
  }

  // Queue + `starting` set (spec 006, janitor's pump() pattern): `starting`
  // covers the window between shifting a run off the queue and the run
  // registering in `active`, so parallel-slot counting is never racy.
  // Order: "Run First" promotions first (newest first), then arrival — see `enqueue()`.
  private readonly queue: string[] = [];
  /** Reads a PR's state for the merged-branch refork on Continue; replaced in tests. */
  prEndLookup: PrEndLookup = (cwd, number) => forgeTasks(cwd).prEndState(number);
  private readonly starting = new Set<string>();
  // Runs cancelled inside that window: there is no `ActiveRun` to flag yet, so the starter checks
  // here once it has one to build (`abandonCancelledStart`).
  private readonly cancelledStarting = new Set<string>();
  // Runs parked at `waiting` (open session, ball in the user's court). They
  // don't consume a `maxParallel` slot (#347) — an idle claude process costs
  // memory but no tokens, queued work progressing matters more, and the idle
  // timeout already bounds how long a session can sit open. Invariant:
  // `waiting ⊆ active` — always cleared together via dropActive().
  private readonly waiting = new Set<string>();
  /** Durable monitoring subset. Only the configured number receives the waiting-slot exemption. */
  private readonly monitoring = new Set<string>();
  /**
   * The subset of `monitoring` parked because it SPAWNED children (spec
   * 2026-09-10-dispatch A5), rather than because an agent asked to watch its own
   * downstream work.
   *
   * These are exempt from the slot count OUTRIGHT — `maxMonitoringSessions` does not bound them
   * (see `busySlots`), and it must not: a commander parks precisely so that its children can
   * have its slot. Counting the third such parent as busy is what makes a tree whose tasks
   * each dispatch children queue itself forever (`busySlots === maxParallel`, no exit), and
   * starve every other project on the shared semaphore with it. A parked commander's process is
   * idle; the runs it waits for are the ones that need the capacity.
   *
   * Invariant `unitParents ⊆ monitoring`, held by routing every add/delete through
   * `enterMonitoring` / `leaveMonitoring` — nothing else writes either set.
   */
  private readonly unitParents = new Set<string>();
  private readonly pendingJobs = new Map<string, { workflow: WorkflowDef; input: StartRunInput; admission?: Promise<void> }>();
  private goalMemoryStore?: GoalsStore;
  /** The creation-time namer's branch answer per queued run (spec
   *  2026-10-11-branch-naming-instructions) — `execute` awaits it, bounded, before the fork. */
  private readonly pendingBranchNames = new Map<string, Promise<string | undefined>>();
  private readonly branchNameWaitMs: number;
  /** Interrupted agent turns recovered after a process restart. Unlike an
   *  explicit user Continue, these are bulk scheduler work and must re-enter
   *  through `pump()` so both workspace and per-project caps are honored. */
  private readonly pendingContinuations = new Map<string, PendingContinuation>();
  // Keep the unhydrated input through the startup awaits, until its user-message reaches the log.
  private readonly openingContinuations = new Map<string, PendingContinuation>();
  /** Per-run image counter behind `pasted-<n>` / `screenshot-<n>` (#472). Lives on
   *  the manager rather than the `ActiveRun` so a *queued* run — which has no
   *  `ActiveRun` at all — can persist attachments. Seeded lazily from disk. */
  private readonly queuedImageSeq = new Map<string, number>();
  /** Messages that landed in the dequeue → session-open gap (#472), flushed as
   *  ordinary follow-up turns the moment the session opens. In-memory only. */
  private readonly deferredMessages = new Map<string, PastedContent[][]>();
  /** Runs whose buffered messages include one the user typed (#2862): only that resume is a user Continue. */
  private readonly deferredFromUser = new Set<string>();
  /** Armed usage-limit resumes, keyed by run id (spec
   *  2026-08-03-auto-resume-after-usage-limit). The DEADLINE itself lives on the record
   *  (`autoResumeAt`) — this map holds only the process-local timer, so a restart rebuilds it
   *  from the record rather than losing the wait. Runs here are `failed` and therefore NOT in
   *  `active`, which is why the timer cannot live on an `ActiveRun` like the monitoring one. */
  private readonly autoResumeTimers = new Map<string, NodeJS.Timeout>();
  /** The low-disk retry attempt already announced per run (`makeDiskRoom`). */
  private readonly lowDiskRetryNoted = new Map<string, number>();
  /** Hold-expiry wakeups for accounts a fallback moved away from. */
  private readonly holdTimers = new Set<NodeJS.Timeout>();
  private readonly holdDeadlines = new Set<number>();
  private readonly usageHolds = new AgentUsageHolds();
  /** Runs whose fallback admission is between its synchronous claim and its continuation. */
  private readonly fallbackPending = new Set<string>();
  /** Set by `dispose`; asynchronous fallback work checks this before admission or launch. */
  private disposed = false;
  private pumping = false;
  /** A pump that arrived while one was in flight — replayed by `pump()`'s own
   *  loop so a slot freed mid-sweep is never a lost wakeup. */
  private pumpAgain = false;
  /**
   * Runs normally isolate in worktrees and may execute in parallel. When that
   * isolation is unavailable (or explicitly disabled), access to `repoRoot` is
   * serialized by default so two agents cannot edit/revert the same files
   * (#438). `CEZ_DISABLE_REPO_LOCK=1` deliberately bypasses this safety lease.
   */
  private repoRootTail: Promise<void> = Promise.resolve();
  /** Leases chained onto `repoRootTail` and not yet released — holders and waiters alike. Zero
   *  means the tree is free right now, which is what lets a parked in-place run take it back
   *  synchronously (`claimFreeRepoRoot`) instead of round-tripping through a promise. */
  private repoRootBusy = 0;
  /** Run ids behind the leases in `repoRootBusy`, oldest first — so a waiter can name who is ahead of it (#2396). */
  private repoRootOwners: string[] = [];

  /** `.ai/cezar` — where the per-task handoff files and todos.json live. */
  private readonly dataDir: string;
  /** Whether a manager follows a run; set by the server once the manager engine is wired. */
  private followedProbe: ((runId: string) => boolean) | undefined;
  private routineManagerProbe: ((run: RunRecord) => RoutineManager | undefined) | undefined;

  /** Runs currently being paused by the memory guard, with the error they settle with — dedupes
   *  the ~2 s samples so one breach triggers one pause, not a burst. Cleared in dropActive when the
   *  run leaves the registry. */
  private readonly memoryPausing = new Map<string, string>();

  /** Unsubscribe handle for the constructor's `onUsage` subscription — released
   *  by dispose() so a torn-down manager stops receiving sampler ticks. */
  private readonly offUsage: () => void;

  /** Release transient check ownership at the store lifecycle boundary so routes, bulk archive,
   * variant cleanup, and future callers cannot forget the second half of a mutation. */
  private readonly offStoreLifecycle: () => void;

  /** One idle-stop timer per live session resting with no turn (`armIdleProcessStop`); `done`
   *  once that rest was swept, until the run leaves it. */
  private readonly idleStops = new Map<string, { kind: IdleStopKind; timer?: NodeJS.Timeout; done?: true }>();
  private readonly idleProcessStopMs: Record<IdleStopKind, number>;
  private readonly previewedPorts: (runId: string) => Iterable<number>;

  /** The stalled-queue watchdog (see `rescueStalledQueue`). */
  private readonly queueWatchdog: ReturnType<typeof setInterval>;
  /** The stall watchdog's scan (`checkStalls`). */
  private readonly stallWatchdog: ReturnType<typeof setInterval>;
  /** Hourly retention sweep (age retention); cleared by dispose(). */
  private readonly retentionTimer: ReturnType<typeof setInterval>;

  /** Set by the watchdog for exactly one sweep: ignore the usage-limit hold and make progress. */
  private forceNextPump = false;

  /** Runs the watchdog started despite the hold. The spawn-time gate (`requeueWhileHeld`) would
   *  otherwise hand them straight back and the rescue would undo itself in a millisecond. */
  private readonly forceStarted = new Set<string>();

  /** Queued runs the user asked to start now (`startNow`): they skip capacity limits. Retired at
   *  dequeue, on an account hold, and when the run leaves the queue any other way. */
  private readonly startNowRequested = new Set<string>();

  /** The workspace-wide parallel-cap semaphore + cached resource config
   *  (spec 2026-07-20, step 2.5). Boot constructs ONE and every manager shares
   *  it; the private fallback keeps single-manager callers and tests working. */
  private readonly semaphore: WorkspaceSemaphore;

  /** Unregister handle for this manager's semaphore membership — released by
   *  dispose() so a torn-down project stops counting against the cap. */
  private readonly offSemaphore: () => void;

  /** The workspace-registry id of this manager's project — what a dispatched agent's `cez task`
   *  CLI needs to address the right project over the API (spec 2026-09-10-dispatch). */
  private readonly projectId: string | undefined;
  /** Each task's plan-limit account and the start of its current attempt, for the retry flag. */
  private readonly planAttempts = new Map<string, { account: string; since?: number }>();

  /** See the constructor option of the same name. */
  private readonly secrets: SecretStore;

  /** See the constructor option of the same name. */
  private readonly prWatchProbe: PrWatchProbe;
  /** Event-driven CI waits: one GitHub poll per PR a parked run waits on (`pr-watch.ts`). */
  private readonly prWatchHub: PrWatchHub;
  private readonly prWatchRead: (repoRoot: string, pr: number) => Promise<PrWatchView | null>;
  private readonly monitoringPrEvents = new Map<string, MonitoringPrEvents>();
  private readonly monitoringPrFired = new Map<string, MonitoringPrFired>();
  private readonly hosted: () => boolean;
  private readonly parkOnAuth: boolean;

  /** Per-execution grants retained while a live session waits for follow-up. */
  private readonly trackerCapabilities = new Map<string, { epoch: unknown; tokens: Set<string> }>();
  private readonly handoffWriters = new Map<string, Promise<HandoffWriter | undefined>>();

  /** A session capability never authorizes another run, project, child or terminal task. */
  trackerTaskForCapability(token: string | undefined) {
    if (!token) return undefined;
    for (const [id, grant] of this.trackerCapabilities) {
      if (!grant.tokens.has(token) || grant.epoch !== this.active.get(id)) continue;
      const run = this.store.getRun(id);
      return run?.status === 'running' && run.automationTracker ? run : undefined;
    }
    return undefined;
  }


  constructor(
    private readonly store: RunStore,
    private readonly repoRoot: string,
    options: {
      semaphore?: WorkspaceSemaphore;
      projectId?: string;
      /** The project/workspace secret store (spec 2026-10-10-project-secrets-vault-options);
       *  check steps read it with the `checks` audience. */
      secrets?: SecretStore;
      /** How long a fork waits for the namer's branch (spec 2026-10-11-branch-naming-instructions).
       *  Tests shorten it; the default is the slow-model budget. */
      branchNameWaitMs?: number;
      /** Reads a monitored PR's fingerprint (#2040); tests inject a fake forge. */
      prWatchProbe?: PrWatchProbe;
      /** A parked run's PR read and its poller; tests inject a fake forge and fake time. */
      prWatchRead?: (repoRoot: string, pr: number) => Promise<PrWatchView | null>;
      prWatchHub?: PrWatchHub;
      /** A hosted cockpit (`capabilities().localHandoff` false): `bypassPermissions` stays off. */
      hosted?: () => boolean;
      /** Park a rejected login for a reconnect (spec 2026-11-18-inline-account-reconnect). Off for a
       *  headless `cezar run`: no reconnect can reach it, so it fails as before. */
      parkOnAuth?: boolean;
      /** Idle-stop grace per rest kind; tests shorten it. */
      idleProcessStopMs?: Partial<Record<IdleStopKind, number>>;
      /** Ports the cockpit mirrors (Design Mode); the idle stop spares the server behind one. */
      previewedPorts?: (runId: string) => Iterable<number>;
    } = {},
  ) {
    this.dataDir = join(repoRoot, '.ai/cezar');
    this.idleProcessStopMs = { ...IDLE_PROCESS_STOP_MS, ...options.idleProcessStopMs };
    this.previewedPorts = options.previewedPorts ?? ((runId) => mirroredPorts(undefined, undefined, runId));
    this.hosted = options.hosted ?? (() => false);
    this.parkOnAuth = options.parkOnAuth ?? true;
    this.branchNameWaitMs = options.branchNameWaitMs ?? BRANCH_NAME_WAIT_MS;
    this.prWatchProbe = options.prWatchProbe ?? ((root, pr) => forgeTasks(root).prWatchFingerprint(pr));
    this.prWatchRead = options.prWatchRead ?? ((root, pr) => forgeTasks(root).prWatchView(pr));
    this.prWatchHub = options.prWatchHub ?? new PrWatchHub();
    this.projectId = options.projectId;
    this.secrets = options.secrets ?? new SecretStore();
    this.semaphore = options.semaphore ?? new WorkspaceSemaphore();
    this.offSemaphore = this.semaphore.register({
      busySlots: () => this.busySlots(),
      activeWorktrees: () => this.activeWorktrees(),
      pump: () => this.pump(),
      oldestQueuedAt: () => this.oldestQueuedAt(),
      newestPromotionAt: () => this.newestPromotionAt(),
      accountHolds: () => this.accountHolds(),
      accountLoad: () => this.accountLoad(),
      refreshQueueReasons: () => this.refreshQueueReasons(),
      activeRuns: () => this.store.listRuns().filter((r) => RESTART_SENSITIVE.has(r.status) && !isIdleParked(r)).length,
      restartBlockers: () => this.restartBlockers(),
    });
    this.lifecycle = new WorktreeLifecycleCoordinator(repoRoot, store, {
      semaphore: this.semaphore,
      deferCleanup: true,
      busySlots: () => this.busySlots(),
      isActive: id => this.isActive(id),
      cancelAndWait: id => this.cancelAndWait(id),
      onWorktreeRemoved: () => this.sweepPrHeadRefs(),
      onTaskDeleted: id => deleteRunLayouts(this.dataDir, id),
      beforeTaskDeleted: (id) => {
        if (this.store.getRun(id)?.harness) releaseLedgerIssueClaim(this.dataDir, id);
      },
      cancelPending: id => {
        const queued = this.queue.indexOf(id);
        if (queued >= 0) this.queue.splice(queued, 1);
        this.pendingJobs.delete(id); this.cancelPendingHandoff(id); this.startNowRequested.delete(id);
      },
      resume: async (id, launch) => {
        const run = this.store.getRun(id);
        if (!run) throw new Error('Task cannot be resumed because it is missing');
        if (this.queue.includes(id)) { void this.pump(); return; }
        if (this.isActive(id)) throw new Error('Task cannot be resumed while active');
        this.store.updateRun(id, {status: 'queued', error: undefined, finishedAt: undefined});
        // A switch made while setup was still opening the old Continue owns this reservation.
        // Recover it from the run rather than reopening the setup operation's old backend.
        if (launch?.kind === 'continuation' && typeof launch.stepId === 'string'
          && run.agentSwitch?.continuationStepId !== launch.stepId
          && typeof launch.backend === 'string' && typeof launch.prompt === 'string') {
          this.pendingContinuations.set(id, launch as unknown as PendingContinuation);
          this.queue.push(id);
        } else await this.reviveQueuedRun(this.store.getRun(id)!, 'worktree setup recovery');
        void this.pump();
      },
    });
    this.store.on('run', this.onRunHoldInputs);
    this.store.on('deleted', this.onRunDeletedHolds);
    this.onQueueHoldChange();
    // Memory guard (#memory-guard): the shared process-tree sampler already ticks ~every 2 s for
    // the runs table; piggyback on it to enforce the per-task memory ceiling.
    this.offUsage = onUsage((snapshot) => void this.enforceMemoryLimit(snapshot));
    const lastStatus = new Map(this.store.listRuns().map((run) => [run.id, run.status]));
    const onRun = (run: RunRecord): void => {
      if (run.archived) this.releaseCheckState(run.id);
      const before = lastStatus.get(run.id);
      lastStatus.set(run.id, run.status);
      // #2003: a run that finishes outside `dropActive` (Finish on a settled review, an opened PR,
      // boot recovery) adds a reclaimable worktree too; an active one is left to `dropActive`.
      if (before !== run.status && isReclaimable(run) && !this.isActive(run.id)) this.scheduleRetention();
      // A parent changing status may have merged a child's work: its tree can go now (landed reclaim).
      else if (before !== undefined && before !== run.status && this.store.listRuns().some((c) => c.dispatch?.parentRunId === run.id && c.worktreePath && !c.worktreeReclaimedAt)) this.scheduleRetention();
      this.armIdleProcessStop(run);
    };
    const onDeleted = (runId: string): void => {
      lastStatus.delete(runId);
      this.clearIdleProcessStop(runId);
      this.releaseCheckState(runId);
    };
    this.store.on('run', onRun);
    this.store.on('deleted', onDeleted);
    this.offStoreLifecycle = () => {
      this.store.off('run', onRun);
      this.store.off('deleted', onDeleted);
    };
    this.queueWatchdog = setInterval(() => void this.rescueStalledQueue(), QUEUE_WATCHDOG_MS);
    // Host-side git in a harness worktree never follows its model-writable `.git` pointer, even
    // before the driver re-enters after a restart (git-pin.ts).
    for (const run of store.listRuns()) {
      if (!run.harness || !run.worktreePath || run.worktreeReclaimedAt) continue;
      const gitDir = resolveTrustedGitDir(repoRoot, run.worktreePath);
      if (gitDir) pinWorktreeGitDir(run.worktreePath, gitDir);
    }
    this.queueWatchdog.unref?.();
    this.stallWatchdog = setInterval(() => this.checkStalls(), STALL_CHECK_INTERVAL_MS);
    this.stallWatchdog.unref?.();
    // Age retention has no terminal transition to ride: an idle `review` run ages on its own.
    this.retentionTimer = setInterval(() => {
      // An idle park has no timer of its own once its session closed: its 7-day rest ends here.
      this.settleQuietWaits();
      this.scheduleRetention(true);
    }, RETENTION_SWEEP_MS);
    this.retentionTimer.unref?.();
    // Preserve holds written by older versions before a source task can be deleted.
    for (const run of this.store.listRuns()) {
      for (const hold of run.usageLimitHolds ?? []) this.usageHolds.remember(hold);
    }
    for (const hold of this.usageHolds.active()) this.armHoldExpiry(Date.parse(hold.until));
  }

  /**
   * Release everything this manager owns without touching run records
   * (multi-project workspace, spec 2026-07-20: a removed project's context is
   * torn down while the process lives on). Unsubscribes the shared usage
   * sampler — before dispose() existed that subscription lived for the whole
   * process — clears every per-run idle/autosave timer, releases any held
   * repo-root locks, and empties the queued state so nothing fires later.
   * Live sessions are NOT ended here: run lifecycle stays the caller's policy;
   * dispose only guarantees the manager makes no further moves on its own.
   */
  dispose(): void {
    this.disposed = true;
    this.prWatchHub.dispose();
    this.monitoringPrEvents.clear();
    this.monitoringPrFired.clear();
    for (const id of this.handoffWriters.keys()) this.closeHandoffWriter(id);
    ++this.queueReasonRevision;
    this.store.off('run', this.onRunHoldInputs);
    this.store.off('deleted', this.onRunDeletedHolds);
    this.lifecycle.dispose();
    this.offUsage();
    this.offStoreLifecycle();
    this.offSemaphore();
    clearInterval(this.queueWatchdog);
    clearInterval(this.stallWatchdog);
    clearInterval(this.retentionTimer);
    for (const runId of [...this.idleStops.keys()]) this.clearIdleProcessStop(runId);
    for (const [runId, state] of this.active) {
      state.unprovenSessions?.clear();
      this.clearIdleTimer(state);
      this.clearMonitoringWakeTimer(state, runId);
      this.clearMonitoringLivenessTimer(state);
      this.clearAutosaveTimer(state);
      // A cancel's grace timer bails once `active` is cleared below, so keep its hard stop
      // alive on its own: a cancelled agent that ignores SIGTERM must not outlive the manager.
      const session = state.session;
      if (state.cancelled && state.cancellationTimer && session?.hardStop) {
        clearTimeout(state.cancellationTimer);
        let settled = false;
        const markSettled = () => { settled = true; };
        void session.result.then(markSettled, markSettled);
        state.cancellationTimer = setTimeout(() => { if (!settled) session.hardStop?.(); }, CANCEL_GRACE_MS);
        state.cancellationTimer.unref?.();
      }
      // Project disposal deliberately leaves providers alive. Their directory lease must
      // survive the manager too, until the actual provider result confirms its exit.
      const releaseWorktree = state.releaseWorktree;
      state.releaseWorktree = undefined;
      if (state.session && releaseWorktree) {
        void state.session.result.then(releaseWorktree, releaseWorktree);
      } else releaseWorktree?.();
      state.releaseRepoRoot?.();
      state.releaseRepoRoot = undefined;
    }
    for (const timer of this.autoResumeTimers.values()) clearTimeout(timer);
    this.autoResumeTimers.clear();
    for (const timer of this.holdTimers) clearTimeout(timer);
    this.holdTimers.clear();
    this.holdDeadlines.clear();
    this.active.clear();
    this.waiting.clear();
    // The monitoring subsets are cleared with `waiting`, whose subset they are: a disposed
    // manager holds no slots and must not keep claiming exemptions for runs it no longer owns.
    this.monitoring.clear();
    this.unitParents.clear();
    this.starting.clear();
    this.cancelledStarting.clear();
    this.queue.length = 0;
    this.pendingJobs.clear();
    this.pendingBranchNames.clear();
    this.pendingContinuations.clear();
    this.openingContinuations.clear();
    this.startNowRequested.clear();
    this.memoryPausing.clear();
    this.lastNamerKey.clear();
    this.namerInFlight.clear();
  }

  /**
   * Pause any active run whose whole process tree exceeds the WORKSPACE
   * `resources.memoryLimitMb`, freeing its slot so the queue advances
   * (#memory-guard). "Pause" closes the session — freeing the tree's
   * memory — and leaves the run resumable via Continue; a loud warning explains why. No-op when
   * no limit is set or the sampler has no data (e.g. `ps`/PowerShell unavailable).
   */
  private async enforceMemoryLimit(snapshot: Record<string, ProcessUsage>): Promise<void> {
    // The sampler is module-global (one `ps` for the whole process), so with
    // multiple projects a snapshot carries EVERY project's runs. Act only on
    // rows this manager owns (multi-project spec, step 2.4).
    const runIds = Object.keys(snapshot).filter((runId) => this.active.has(runId));
    if (runIds.length === 0) return;
    // Workspace limit from the shared semaphore's in-memory cache (step 2.5:
    // refreshed at boot and on PUT /api/workspace/config — never N per-tick
    // file reads across N projects). Legacy per-repo `memoryLimitMb` keys are
    // ignored post-migration.
    const limitMb = this.semaphore.memoryLimitMb();
    if (!limitMb || limitMb <= 0) return;
    const limitBytes = limitMb * 1024 * 1024;
    for (const runId of runIds) {
      const usage = snapshot[runId];
      if (!usage || usage.rssBytes <= limitBytes) continue;
      if (this.memoryPausing.has(runId)) continue;
      const state = this.active.get(runId);
      if (!state?.session?.open || state.cancelled) continue;
      const usedMb = Math.round(usage.rssBytes / (1024 * 1024));
      this.memoryPausing.set(runId, memoryStopError(usedMb, limitMb));
      this.store.appendEvent(runId, {
        type: 'note',
        message: `⚠ memory limit exceeded — this task's process tree is using ${usedMb} MiB (limit ${limitMb} MiB). Pausing it and letting the next queued task run; resume it with Continue.`,
      });
      this.store.appendEvent(runId, {
        type: 'lifecycle',
        message: `paused — memory limit exceeded (${usedMb} MiB > ${limitMb} MiB)`,
      });
      // Closing the session frees the tree; the exit path settles the run as failed with the error
      // above (never `done`) and pumps the queue. Suppress autonomous auto-continue so the pause holds.
      state.autonomous = false;
      state.memoryStopped = true;
      this.clearIdleTimer(state);
      state.session.end();
    }
  }

  /** Env the spawned claude gets so the agent can find its handoff file and
   *  the global inbox (spec 007; the inbox only when the run opted in).
   *
   *  `CEZ_TODOS_FILE` is set to `''` rather than omitted when follow-ups are
   *  off: runners spawn with `{ ...process.env, ...spec.env }`, so omitting the
   *  key would let a value inherited from *this* process through — a nested
   *  cezar (an agent running `cez serve`/`cez run`/the test suite) would then
   *  write follow-ups into the parent's inbox despite the opt-out. Empty is the
   *  established "absent" spelling — consumers guard with `if (todosFile)`.
   *
   *  `TMPDIR`/`TEMP`/`TMP` (#785) point at this run's own scratch directory
   *  instead of the machine-wide one every agent used to share. Created and
   *  write-probed here, on the last common path before a spawn, so an unusable
   *  temp directory throws `AgentTempDirError` at the caller rather than
   *  turning into empty command output inside a running agent. */
  private agentEnv(runId: string, generateFollowups = true, options: { routine?: boolean } = {}): Record<string, string> {
    const dispatch = this.dispatchOf(runId);
    const authorized = this.dispatchAuthorized(runId);
    // Shared transport still serves automations, tracker mediation (restored below), and reports.
    const needsDispatchTransport = this.dispatchReachable() && (authorized || Boolean(dispatch?.parentRunId));
    // Only an agent step answers to the routine's manager: naming and auto-land checks never call it.
    const routine = options.routine === false ? undefined : this.routineManagerOf(runId);
    // The routine's token stays out of the transcript, like a tracker capability.
    if (routine?.token) this.store.registerRunSecrets(runId, [routine.token]);
    // So is the run's own token (core/run-token.ts), without making the run look like it holds credentials.
    const ownToken = runToken(runId);
    this.store.registerRunInternalSecret(runId, ownToken);
    const apiUrl = needsDispatchTransport || automationsReachable() || routine ? process.env.CEZ_API_URL : undefined;
    // The tree dir is otherwise made on the first child dispatch; `--add-dir` of a missing path
    // kills Claude/Antigravity at spawn (#1485). Best-effort, like the rest of this env.
    const tree = dispatch ? treeDir(this.dataDir, dispatch.rootRunId) : undefined;
    if (tree) {
      try {
        mkdirSync(tree, { recursive: true });
      } catch {
        /* a read-only data dir degrades to today's behavior */
      }
    }
    const heavy = heavyShimEnv({ runId });
    return {
      CEZ_HANDOFF_FILE: handoffPath(this.dataDir, runId),
      ...(process.env.CEZ_HANDOFF_SOCKET ? { CEZ_HANDOFF_SOCKET: '' } : {}), // Clear a parent task's writer.
      CEZ_TASK_ID: runId,
      // Proves this run to the cockpit; `x-cez-run` alone is only a name (core/run-token.ts).
      CEZ_RUN_TOKEN: ownToken,
      // Who may reap this agent later: this home and this cezar process only (task-processes.ts).
      ...taskProcessTags(process.env, runId),
      CEZ_TODOS_FILE: generateFollowups ? todosPath(this.dataDir) : '',
      CEZ_ARTIFACTS_DIR: artifactsDir(this.dataDir, runId),
      // The built-in `Run tests` check runs what the agent records here (templates.ts).
      CEZ_TEST_COMMAND_FILE: testCommandFile(this.dataDir, runId),
      ...agentTmpEnv(this.dataDir, runId),
      // Task dispatch (spec 2026-09-10-dispatch): where the `cez task` CLI reaches this server and
      // which project the run belongs to. A denied run shadows inherited transport when no
      // shared capability needs it; the engine remains the authorization boundary.
      ...(apiUrl ? { CEZ_API_URL: apiUrl } : !authorized ? { CEZ_API_URL: '' } : {}),
      ...(apiUrl && this.projectId ? { CEZ_PROJECT_ID: this.projectId } : {}),
      // The cockpit's OWN entrypoint, so an agent runs `node "$CEZ_BIN" task …` and never an older
      // `cez` that happens to be on its PATH without the command (observed on the first live run).
      // Always set: `cez impact` and `cez handoff` are local and must work with dispatch off
      // (spec 2026-10-22 Q7).
      CEZ_BIN: cezBinPath(),
      // The tree directory — brief, notes, inbox — for a run in a dispatch tree only.
      ...(tree ? { CEZ_TREE_DIR: tree } : {}),
      // Installs, builds and test runners an agent starts wait for a machine-wide heavy slot.
      ...heavy,
      // A routine's agent answers to the manager it serves, like that manager's job turn.
      ...(routine ? routineManagerEnv(routine, heavy.PATH ?? process.env.PATH) : {}),
    };
  }

  /** The manager a routine run serves (server wiring), or nothing; a failing probe is nothing. */
  private routineManagerOf(runId: string): RoutineManager | undefined {
    const run = this.store.getRun(runId);
    if (!run || !this.routineManagerProbe) return undefined;
    try {
      return this.routineManagerProbe(run);
    } catch {
      return undefined;
    }
  }

  /** Server wiring: names the manager a routine run serves, so its agent can call `cez-manager`. */
  setRoutineManagerProbe(probe: ((run: RunRecord) => RoutineManager | undefined) | undefined): void {
    this.routineManagerProbe = probe;
  }

  private closeHandoffWriter(runId: string): void {
    const writer = this.handoffWriters.get(runId);
    this.handoffWriters.delete(runId);
    void writer?.then((active) => active?.close());
  }

  /**
   * The project's private MCP servers for one agent session (spec
   * 2026-10-07-private-project-mcp), with a note naming what was attached — or why not. Read
   * fresh per launch, like `agentEnvForStep`, so an edit applies to the very next session.
   * Never throws: an unreadable or broken file means a run without them, plus a note.
   */
  private async privateMcpForLaunch(
    backend: RunnerId,
    onEvent: (event: AgentEvent) => void,
    stageOnly = false,
  ): Promise<PrivateMcpServer[] | undefined> {
    const { servers, problems } = await loadPrivateMcp(this.repoRoot);
    for (const problem of problems) onEvent({ type: 'note', message: `private MCP: ${problem}` });
    if (servers.length === 0) return undefined;
    const names = servers.map((s) => s.name);
    // MCP tools pass neither the stage-only guard nor its sandbox: a GitHub server could publish
    // from a run that promises it never does.
    if (stageOnly) {
      onEvent({ type: 'note', message: skippedServersNote(backend, names, 'a stage-only harness phase gets no MCP servers') });
      return undefined;
    }
    if (!supportsPrivateMcp(backend)) {
      onEvent({ type: 'note', message: skippedServersNote(backend, names, `${backend} has no launch-time MCP channel`) });
      return undefined;
    }
    onEvent({ type: 'note', message: `private MCP servers from .ai/cezar/${PRIVATE_MCP_FILE}: ${names.join(', ')}` });
    return servers;
  }

  /**
   * `agentEnv` plus the agent-account variable for the profile this STEP runs under (spec
   * 2026-07-29-agent-profiles), and the id it resolved to so the caller can record it.
   *
   * Resolved per step, not per run, because a workflow can mix backends: an override naming a
   * Claude account says nothing about which Codex account a codex step should use. Resolution
   * order, most specific first:
   *
   *   1. the step's ALREADY-RECORDED `profileId` — a resume or Continue must reattach to the
   *      account that created the session, whatever the project has since been switched to;
   *   2. the run's composer override, but only for steps on the run's own runner;
   *   3. the project's stored selection, and failing that the discovered default.
   *
   * Read fresh every time. `~/.cezar/config.json` is shared by every cezar process on this
   * machine, so a cached snapshot is a staleness bug, and one small JSON read is free next to
   * spawning a CLI. Never throws: an unreadable home degrades to the default profile, which is
   * exactly the behaviour that predates profiles.
   */
  private async agentEnvForStep(
    runId: string,
    backend: RunnerId,
    options: { generateFollowups?: boolean; recordedProfileId?: string; namingOnly?: boolean; workflowAgent?: WorkflowStepAccount } = {},
  ): Promise<{ env: Record<string, string>; trackerContext?: string; profileId: string; apiKeyAccount?: true; publication?: AgentRunSpec['publication']; onUsageWindows?: (observation: UsageWindowsObservation) => void; planUsageAccount?: PlanUsageAccountRef }> {
    const run = this.store.getRun(runId);
    const owner = this.active.get(runId);
    const ownsTrackerContext = () => this.active.get(runId) === owner
      && !owner?.cancelled && Boolean(this.store.getRun(runId))
      && this.store.getRun(runId)?.status !== 'cancelled';
    const selection = options.workflowAgent ?? (backend === (run?.runner ?? 'claude') ? run : undefined);
    const profileId = options.recordedProfileId ?? selection?.agentProfile;
    const binding = profileId === selection?.agentProfile ? selection : undefined;
    const resolved = await resolveProfileEnvForRoot(this.repoRoot, backend, profileId);
    const usesRunAccount = backend === run?.runner && profileId === run?.agentProfile;
    // Older startup fallback and workflow switch records tracked only the account ID.
    const requireKnownId = (run?.requireAgentProfile && usesRunAccount)
      || (options.workflowAgent?.replaced ?? (run?.agentSwitch && backend === run.runner))
      || (usesRunAccount && run?.fallbackPolicy?.routed && !run.steps.some((step) => step.profileId !== undefined));
    if (profileId !== undefined && (binding?.agentProfileAddedAt !== undefined || binding?.agentProfileIncarnation !== undefined
      || requireKnownId) && profileId !== resolved.profile.id) {
      throw new AgentAccountUnavailableError(`The selected ${backend} account no longer exists (${profileId}). Switch the task to an available account.`);
    }
    if (!matchesRunAccountBinding(binding, resolved.profile)) {
      throw new AgentAccountUnavailableError(`The selected ${backend} account was replaced (${profileId}). Select the current account to use it.`);
    }
    const bound = run?.deferredBinding?.accounts.find(a => a.runner === backend);
    if (run && deferredBindingActive(run, this.store.listRuns())) {
      const nativePi = backend === 'pi';
      if (!bound || bound.id !== resolved.profile.id
        || (nativePi ? bound.id !== DEFAULT_AGENT_ACCOUNT_ID || bound.path !== ''
          : bound.path !== await realpath(resolved.profile.path))) {
        throw new Error('Scheduled account binding changed; refusing to use another account.');
      }
      // Pi has no per-provider profile: its discovery-only Claude path is not a login.
      if (!nativePi) await access(bound.path);
      if (bound.identity && backend === 'codex') {
        const live = await probeCodexIdentity(resolved.profile);
        if ('unavailable' in live) throw new Error('Could not read the scheduled Codex account right now (timed out or busy). Retry the task.');
        if (live.identity !== bound.identity) throw new Error('The scheduled Codex identity changed or cannot be verified.');
      }
    }
    // Codex attribution needs an app-server probe, so only scheduled runs (whose bound
    // identity it can be checked against) pay for one; ordinary Codex runs spawn nothing (#1340).
    const profilePath = await realpath(resolved.profile.path).catch(() => resolved.profile.path);
    const boundIdentity = backend === 'codex' && bound?.id === resolved.profile.id && bound.path === profilePath ? bound.identity : undefined;
    let attributionDisabled = false;
    const trackerEnv: Record<string, string> = {};
    let trackerContext: string | undefined;
    if (!options.namingOnly && run?.automationTracker && process.env.CEZ_DRY_RUN !== '1') {
      // Degrade, never fail the launch: an offline tracker, a rotated connection or a run
      // from before mediated access still starts or continues, told what it lacks.
      const binding = run.automationTracker;
      const complete = trackerBindingComplete(binding);
      let context: Awaited<ReturnType<typeof trackerTaskContext>> | undefined;
      let unavailable: string | undefined;
      let contextFile: string | undefined;
      if (!complete) unavailable = 'this task was started before mediated tracker access, so tracker commands are unavailable. Open the issue URL if you need it.';
      else {
        try { context = await trackerTaskContext(this.repoRoot, binding); }
        catch (err) { unavailable = err instanceof TrackerAgentBindingError ? err.message : 'the tracker could not be read.'; }
      }
      if (context && ownsTrackerContext()) {
        const path = trackerContextPath(this.dataDir, runId);
        const temporary = `${path}.${randomUUID()}.tmp`;
        try {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(temporary, JSON.stringify(context, null, 2), { mode: 0o600 });
          // No await between ownership check and publication: deletion/cancellation
          // on this manager must either precede this check or remove the published file.
          if (ownsTrackerContext()) {
            renameSync(temporary, path);
            contextFile = path;
          }
        } catch {
          context = undefined;
          unavailable = 'the fetched context could not be saved for this session; use tracker read.';
        } finally {
          try { rmSync(temporary, { force: true }); } catch { /* best effort on storage failure */ }
        }
      }
      const commands = ownsTrackerContext() && complete && Boolean(process.env.CEZ_API_URL && process.env.CEZ_BIN);
      if (commands) {
        const capability = randomUUID() + randomUUID();
        for (const [id, grant] of this.trackerCapabilities) {
          const existing = this.store.getRun(id);
          // Waiting live sessions resume with the same environment. Suspend their
          // authorization via trackerTaskForCapability, but retain the grant.
          if (!existing || isTerminalStatus(existing.status) || grant.epoch !== this.active.get(id)) {
            this.trackerCapabilities.delete(id);
          }
        }
        // Graph nodes may execute concurrently within one ActiveRun. Keep their grants
        // together; a continuation/restart has a new ActiveRun and invalidates the old epoch.
        const epoch = this.active.get(runId);
        const previous = this.trackerCapabilities.get(runId);
        const grant = epoch && previous?.epoch === epoch ? previous : { epoch, tokens: new Set<string>() };
        grant.tokens.add(capability);
        this.trackerCapabilities.set(runId, grant);
        this.store.registerRunSecrets(runId, [capability]);
        Object.assign(trackerEnv, { CEZ_TRACKER_CAPABILITY: capability, CEZ_API_URL: process.env.CEZ_API_URL!, CEZ_BIN: process.env.CEZ_BIN!, CEZ_TASK_ID: runId, ...(this.projectId ? { CEZ_PROJECT_ID: this.projectId } : {}) });
      }
      trackerContext = trackerPrompt({ binding, ...(context && contextFile ? { context, contextFile } : {}), ...(unavailable ? { unavailable } : {}), commands });
    }
    const usageProvider = resolved.profile.apiKeyAccount ? undefined : backend === 'claude' ? 'claude' : boundIdentity ? 'codex' : undefined;
    // The plan-usage ledger reads every Claude/Codex account (design rev 3); the reset store
    // above stays limited to accounts whose identity it can bind.
    const ledgerProvider = !resolved.profile.apiKeyAccount && (backend === 'claude' || backend === 'codex') ? backend : undefined;
    const planUsageAccount = ledgerProvider
      ? await ledgerAccountRef(ledgerProvider, { id: resolved.profile.id, label: resolved.profile.label, path: profilePath }).catch(() => undefined)
      : undefined;
    const onUsageWindows = ledgerProvider ? async (observation: UsageWindowsObservation) => {
      if (planUsageAccount && !(ledgerProvider === 'codex' && attributionDisabled)) {
        try { recordUsageObservation(planUsageAccount, observation); } catch { /* metadata only */ }
      }
      this.markResumeWindowOpen(runId, observation, `${backend}:${resolved.profile.id}`);
      if (!usageProvider) return;
      try {
        if (usageProvider === 'codex') {
          if (attributionDisabled) return;
          // A login can change during a long-running session. Once verification
          // fails, this stream cannot safely identify any later observation. The probe's
          // short cache bounds this to one app-server per window, however chatty the stream.
          const current = await probeCodexIdentity(resolved.profile, { force: false });
          if (attributionDisabled || 'unavailable' in current) return;
          if (current.identity !== boundIdentity) {
            attributionDisabled = true;
            return;
          }
        }
        await saveUsageWindows({ provider: usageProvider, accountId: resolved.profile.id, profilePath, ...(boundIdentity ? { identity: boundIdentity } : {}) }, observation);
      } catch {
        // Metadata must never fail the task or produce an unhandled rejection.
        attributionDisabled = true;
      }
    } : undefined;
    await primeInstanceTag();
    const managedKey = managedApiKeyFromEnv(resolved.env);
    if (managedKey) this.store.registerManagedRunSecret(runId, managedKey.key);
    const publication = this.store.publicationForRun(runId);
    let handoffWriter: HandoffWriter | undefined;
    if (publication?.hasManagedCredentials) {
      const publish = (text: string) => publication.redactText(text);
      let opening = this.handoffWriters.get(runId);
      if (!opening) {
        opening = openHandoffWriter(handoffPath(this.dataDir, runId), publish).catch(() => undefined);
        this.handoffWriters.set(runId, opening);
      }
      handoffWriter = await opening;
    }
    return {
      env: {
        ...this.agentEnv(runId, options.generateFollowups, { routine: !options.namingOnly }), ...resolved.env, ...trackerEnv,
        ...(publication?.hasManagedCredentials ? { CEZ_HANDOFF_SOCKET: handoffWriter?.address ?? 'unavailable' } : {}),
      },
      ...(trackerContext ? { trackerContext } : {}),
      profileId: resolved.profile.id,
      ...(resolved.profile.apiKeyAccount ? { apiKeyAccount: true } : {}),
      publication,
      ...(onUsageWindows ? { onUsageWindows } : {}),
      ...(planUsageAccount ? { planUsageAccount } : {}),
    };
  }

  /** A resumed run that observes an open window (some `allowed`, none `blocked`) has proven it, so its
   *  in-flight account hold ends now instead of at turn end (#2525). Deadline holds are untouched. */
  private markResumeWindowOpen(runId: string, observation: UsageWindowsObservation, account: string): void {
    const run = this.store.getRun(runId);
    if (!run || !resumeInFlight(run) || run.autoResumeReason === 'transient') return;
    if (run.harness && account !== run.autoResumeAccount) return;
    const w = observation.windows;
    if (!w.some((x) => x.status === 'allowed') || w.some((x) => x.status === 'blocked')) return;
    this.store.updateRun(runId, { autoResumeWindowOpen: true });
  }

  startRun(
    workflow: WorkflowDef,
    input: StartRunInput,
    group?: { groupId: string; variant: string },
  ): RunRecord {
    if (input.readOnly && !group) {
      input = { ...input, worktree: false, newBranch: undefined, dispatchIntent: undefined, forkRef: undefined };
    }
    if (isHarnessWorkflow(workflow)) {
      if (!multiModelEnabled()) {
        throw new Error('multi-model workflows require CEZ_MULTI_MODEL=1 on this cezar instance');
      }
      if (agentModelsLocked(this.repoRoot)) throw new Error(HARNESS_MODELS_LOCKED_ERROR);
      if (input.images?.length) throw new Error(HARNESS_TEXT_ONLY_ERROR);
      if (input.readOnly) {
        throw new Error('harness workflows cannot run in read-only mode');
      }
      if (input.worktree === false) {
        throw new Error('harness workflows require an isolated git worktree');
      }
      if (workflow.name === HARNESS_FIX_ISSUE && !input.harness?.issueId) {
        const issueNumber = extractTaskRefs(input.task).issueNumber;
        if (issueNumber === undefined) {
          throw new Error('harness fix workflow requires a concrete issue id');
        }
        input = {
          ...input,
          harness: {
            ...input.harness,
            issueId: String(issueNumber),
          },
        };
      }
    }
    const admissionAccounts = input.agentProfile === DEFAULT_AGENT_ACCOUNT_ID
      || input.agentProfileIncarnation !== undefined || input.agentProfileAddedAt !== undefined
      || !workflow.steps.some((step) => stepKind(step) === 'agent') ? undefined : readCurrentAgentAccountsSync();
    if (admissionAccounts && input.runner) {
      const binding = selectedAccountIdentity(admissionAccounts, this.repoRoot, input.runner, input.agentProfile);
      if (binding) input = { ...input, ...binding };
    }
    // Sanitize at the manager boundary so CLI runs, workflows, variants, and
    // direct callers cannot bypass the HTTP policy.
    const effectiveInput = {
      ...(agentModelsLocked(this.repoRoot)
        ? { ...input, model: undefined, reasoningEffort: undefined }
        : input),
      // A root started with the composer's Dispatch toggle always gets a worktree: children fork
      // its commits, and an in-place run has no branch to fork. Overridden on the INPUT, which is
      // what `execute()` reads, not only on the record.
      ...(input.dispatchIntent && input.worktree === false ? { worktree: undefined } : {}),
      // A pull-request head is verified in its own worktree, never in the user's checkout.
      ...(input.forkRef && input.worktree === false ? { worktree: undefined } : {}),
    };
    const forge = forgeTasks(this.repoRoot).kind;
    const run = this.store.createRun({
      id: input.scheduledLaunch?.id,
      title: makeRunTitle(input.task, workflow, input.images?.length, forge) + (group ? ` (${group.variant})` : ''),
      workflow: workflow.name,
      task: input.task,
      model: effectiveInput.model,
      reasoningEffort: effectiveInput.reasoningEffort,
      runner: input.runner,
      // The composer's per-task account (spec 2026-07-29-agent-profiles). Persisted at creation
      // so a queued run picks it up at dequeue and every later resume reads the same answer.
      agentProfile: input.agentProfile,
      agentProfileAddedAt: input.agentProfileAddedAt,
      agentProfileIncarnation: input.agentProfileIncarnation,
      ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
      // Snapshotted only when on: an absent snapshot already means "this task never uses fallback".
      // A manager's task falls back within the manager's own allowed accounts (spec 2026-10-31-managers).
      // An allowed-accounts list never falls back outside itself, so `[]` means no fallback at all.
      // Harness accounts belong to individual roles. A task-level fallback cannot move them.
      fallbackPolicy: isHarnessWorkflow(workflow) ? undefined
        : input.inheritedFallbackPolicy?.source === 'manager' ? input.inheritedFallbackPolicy
        : input.managerAgent?.fallback && (input.managerAgent.managerId ?? input.startedByManager?.id)
        ? managerFallbackPolicy(input.managerAgent.fallback, (input.managerAgent.managerId ?? input.startedByManager!.id), input.managerAgent.routed === true, input.managerAgent.modelExplicit)
        : ((policy) => (policy.enabled ? policy : undefined))(getAgentFallbackPolicySync(this.repoRoot)),
      // The global inbox is the ceiling on the per-run flag (#471). Enforced here rather than
      // at the HTTP route because `cezar run`, the inbox's own "▶ Run" and variants all reach
      // startRun directly — a route-level gate would leave those writing todos.json.
      generateFollowups: followupsEnabled() ? input.generateFollowups : false,
      // Persist autonomy on the record (#489) so the terminal review gate
      // (`settleSuccess`) and the group-pick winner-park can honor it — mid-run
      // auto-nudge reads `input.autonomous` (`execute`), but the record is the
      // only source those after-the-fact consumers have.
      autonomous: input.autonomous === true,
      dispatchAuthorized: input.dispatchAuthorized,
      // Persist the explicit opt-out so queued-run restart recovery and the
      // session Git routes can distinguish it from a removed isolated worktree.
      worktree: !group && !input.dispatchIntent && !input.forkRef && input.worktree === false ? false : undefined,
      groupId: group?.groupId,
      variant: group?.variant,
      steps: workflow.graph
        ? graphRailSteps(workflow.graph)
        : workflow.steps.map((s) => ({ id: s.id, name: s.name ?? s.id, kind: stepKind(s) })),
    });
    // Persist the full definition so a queued run survives a restart (#367) —
    // ad-hoc "(planned)" chains exist nowhere else to re-resolve from.
    this.store.updateRun(run.id, {
      workflowDef: workflow,
      ...(input.startedByManager ? { startedByManager: input.startedByManager } : {}),
      ...(input.startupFallback && input.agentProfileAddedAt === undefined && input.agentProfileIncarnation === undefined
        ? { requireAgentProfile: true as const } : {}),
    });
    // Harness stub (spec 2026-07-23-harness-orchestration): marks the run for
    // the publish guards, list surfaces, and ledger-based recovery. A harness
    // workflow started without explicit parameters runs `standard`.
    if (isHarnessWorkflow(workflow)) {
      const inferredProfile =
        input.harness?.profile ??
        (input.harness?.roles
          ? input.harness.roles.implementer.runner === 'claude'
            ? 'multi'
            : 'multi-optimized'
          : 'standard');
      this.store.updateRun(run.id, {
        harness: {
          profile: inferredProfile,
          workflow: workflow.name,
          skillProfile: input.harness?.skillProfile ?? 'generic',
          ...(input.harness?.issueId ? { issueId: input.harness.issueId } : {}),
          ...(input.harness?.roles ? { roles: input.harness.roles } : {}),
          ...(input.harness?.baseAcknowledgement
            ? { baseAcknowledgement: input.harness.baseAcknowledgement }
            : {}),
        },
      });
    }
    // On the record, not only the input: restart recovery rebuilds the run from it.
    if (run.worktree === false && input.newBranch) {
      this.store.updateRun(run.id, { inPlaceBranch: true, ...(input.branch ? { branch: input.branch } : {}) });
    }
    if (run.worktree === false && input.readOnly) {
      this.store.updateRun(run.id, { readOnly: true, ...(input.enforceReadOnly ? { enforceReadOnly: true as const } : {}) });
    }
    if (input.subject) this.store.updateRun(run.id, { subject: input.subject });
    if ((input.startedByManager || input.managerAgent?.managerId) && input.managerAgent) {
      this.store.appendEvent(run.id, { type: 'lifecycle', tone: 'info', message: input.managerAgent.note });
    }
    if (input.startupFallback) {
      const { from, to } = input.startupFallback;
      this.store.appendEvent(run.id, {
        type: 'lifecycle',
        tone: 'info',
        message: `Automatic fallback: ${from} is unavailable. Starting on ${to} with ${effectiveInput.model ?? 'the default model'} and default reasoning effort.`,
      });
    }
    // A pull-request head run (spec 2026-10-06-agentic-e2e-checks Phase 3): the fetched sha is
    // recorded as the fork point BEFORE the run is queued, so `execute` — and a restart that
    // revives the queued run — forks from it through the "recorded fork point wins" rule rather
    // than re-resolving the configured base. The PR becomes the run's referenced pull request.
    if (input.forkRef) {
      this.store.updateRun(run.id, {
        baseBranch: input.forkRef.sha,
        prHead: input.forkRef.pr,
        ...(input.forkRef.untrusted ? { untrustedHead: true } : {}),
      });
      this.store.recordPrRef(run.id, { number: input.forkRef.pr.number, url: input.forkRef.prUrl, origin: 'marker' });
    } else if (input.forkBase && run.worktree !== false) {
      this.store.updateRun(run.id, { baseBranch: input.forkBase });
    }
    // The run's place in a dispatch tree (spec 2026-09-10-dispatch), written the way
    // automation provenance is (`automations/task-template.ts`): an update straight after create,
    // rather than a tenth key on `createRun`'s parameter object. Persisting it here — not merely
    // holding it on the input — is what makes it survive: `execute()`, restart recovery and the
    // turn-end handlers all read the RECORD, and a tree whose root lost its `dispatch` on a
    // restart would be a tree with no root.
    if (input.dispatch) this.store.updateRun(run.id, { dispatch: input.dispatch });
    else if (input.dispatchIntent) this.store.updateRun(run.id, { dispatch: { rootRunId: run.id, intent: input.dispatchIntent } });
    // Initial pasted attachments must be visible while the run is still queued (#612),
    // and must survive a restart before a slot opens. Persist them before the job
    // enters `pendingJobs`; `hydrateQueuedInput` reconstructs their content blocks
    // from these URLs when a recovered run eventually starts — and for a file (#950)
    // this write is the ONLY copy, since it never had a block to be rebuilt from.
    if (input.images?.length) {
      const persisted = this.persistPastedAttachments(run.id, input.images);
      if (persisted.length) {
        this.store.updateRun(run.id, { taskImages: persisted.map((saved) => saved.url) });
      }
    }
    // Step-0 reference extraction (task auto-naming spec): the regex layer's
    // numbers persist immediately; the namer may add the kind it verified later.
    const skillHint = workflow.steps.find((s) => stepKind(s) === 'agent' && s.skill)?.skill?.trim();
    const refs = refineTaskRefs(extractTaskRefs(input.task, forge), skillHint);
    if (refs.prNumber !== undefined || refs.issueNumber !== undefined) {
      this.store.updateRun(run.id, {
        ...(refs.prNumber !== undefined ? { prNumber: refs.prNumber } : {}),
        ...(refs.issueNumber !== undefined ? { issueNumber: refs.issueNumber } : {}),
      });
    }
    const binding = input.scheduledLaunch?.binding ?? input.deferredBinding;
    if (binding) {
      this.store.updateRun(run.id, {
        ...(input.scheduledLaunch ? { automationTrigger: input.scheduledLaunch.provenance } : {}),
        deferredBinding: binding,
      });
    }
    const job: { workflow: WorkflowDef; input: StartRunInput; admission?: Promise<void> } = { workflow, input: effectiveInput };
    if (admissionAccounts?.accounts.some((account) => account.apiKeyAccount) && input.runner === undefined) {
      // Resolve the configured runner against the accounts as they were when this task arrived.
      // Queue checks wait for that binding before using the task's account.
      job.admission = loadConfig(this.repoRoot).then(({ defaultRunner }) => {
        delete job.admission;
        if (this.disposed || this.pendingJobs.get(run.id) !== job) return;
        const binding = selectedAccountIdentity(admissionAccounts, this.repoRoot, defaultRunner, input.agentProfile);
        if (binding) {
          job.input = { ...job.input, ...binding };
          this.store.updateRun(run.id, binding);
        }
      });
    }
    // Commit both the launch binding and Dispatch decision before admitting the run to the queue.
    if (binding || input.dispatchAuthorized !== undefined) this.store.flushCreatedRun(run);
    // Fire-and-forget LLM naming (task auto-naming spec): the heuristic title
    // above shows instantly; the namer's short title replaces it when (and if)
    // the model answers. Never awaited here, never fails the run. The same call
    // also answers the task branch when instructions are set; `execute` waits
    // for that part, bounded, before it forks.
    // An attachment-only task gives the namer nothing to read; the turn-end refresh names it instead
    // (under `branchNaming` its branch keeps the default `cez/<id8>`).
    this.pendingBranchNames.set(
      run.id,
      input.task.trim() ? this.autoNameRun(run.id, skillHint, input.task) : Promise.resolve(undefined),
    );
    // `default` = no explicit pick; the runner/CLI chose. Never the prompt itself.
    track(
      'task_start',
      { label: `${input.runner ?? 'default'}/${effectiveInput.model ?? 'default'}` },
      { sid: input.deviceSid },
    );
    // Feature usage (docs/telemetry.md): one label per event, so the source and the workflow ride
    // their own events beside `task_start`.
    const origin = taskOriginOf(input);
    track('task_origin', { label: origin }, { sid: input.deviceSid });
    track('workflow_used', { label: workflowLabel(workflow, Boolean(input.dispatch?.parentRunId)) }, { sid: input.deviceSid });
    if (input.dispatchIntent && !group) track('dispatch_tree_started', { label: 'toggle' }, { sid: input.deviceSid });
    this.pendingJobs.set(run.id, job);
    this.queue.push(run.id);
    void this.pump();
    return run;
  }

  /**
   * Parallel variants (spec 010): N runs of the same workflow on the same
   * task, sharing a groupId. Variant A gets the task verbatim; B and C get a
   * fixed one-line approach hint appended to the *task input* (not the step
   * template), so diversification works with any workflow. The normal queue
   * applies — with maxParallel=2 a third variant simply waits.
   */
  startVariants(workflow: WorkflowDef, input: StartRunInput, count: number): RunRecord[] {
    const groupId = randomUUID();
    const variants = Math.min(Math.max(count, 1), VARIANT_LETTERS.length);
    if (variants > 1) track('variants_started', { label: String(variants) }, { sid: input.deviceSid });
    return VARIANT_LETTERS.slice(0, variants).map(
      (variant) => {
        const hint = VARIANT_HINTS[variant];
        const task = hint ? `${input.task}\n\n${hint}` : input.task;
        return this.startRun(workflow, { ...input, task, worktree: undefined }, { groupId, variant });
      },
    );
  }

  /**
   * Slots this manager holds against the workspace-wide cap. `waiting` runs
   * don't hold a slot (#347): an idle claude process costs memory but no
   * tokens, queued work progressing matters more, and the idle timeout already
   * bounds how long a session can sit open. Because the exemption lives HERE —
   * in the count, not in any acquire path — a message into a `waiting` run
   * (sendMessage) resumes it immediately even when that momentarily exceeds
   * `maxParallel`, including when other projects saturate the cap.
   */
  private busySlots(): number {
    const ordinaryWaiting = this.waiting.size - this.monitoring.size;
    // A task parked on its own dispatch is exempt WITHOUT a cap (spec
    // 2026-09-10-dispatch A5). `maxMonitoringSessions` bounds how many agents may sit
    // watching their own downstream work while the host still runs `maxParallel` real tasks —
    // but a spawned parent's children ARE those tasks, so bounding it makes the tree wait on
    // itself: three parents parked on their children is `busySlots === maxParallel` with no
    // exit, in this project and in every other one sharing the semaphore.
    let spawnParked = 0;
    for (const runId of this.unitParents) if (this.monitoring.has(runId)) spawnParked += 1;
    const watchers = this.monitoring.size - spawnParked;
    const exemptMonitoring = Math.min(watchers, this.semaphore.maxMonitoringSessions());
    return this.active.size + this.starting.size - ordinaryWaiting - exemptMonitoring - spawnParked;
  }

  /**
   * Task worktrees this manager holds open with a live session — the machine-wide worktree gate
   * (spec 2026-12-04-machine-resource-caps). Unlike `busySlots`, waiting and monitoring sessions
   * count: their tree, dev servers and watchers are still there. A finished task, an idle-closed
   * session and an in-place run hold none, so ending or idling out is this gate's exit; a parent
   * parked on its own dispatch is exempt, as in `busySlots`, or a tree would wait on itself.
   */
  private repoIsGit: boolean | undefined;
  private activeWorktrees(): number {
    // A non-git root never makes a worktree (spec 006 degradation); the pump records which it is.
    if (this.repoIsGit === false) return 0;
    let count = 0;
    for (const id of new Set([...this.active.keys(), ...this.starting])) {
      if (this.unitParents.has(id)) continue;
      const run = this.store.getRun(id);
      // Counted from the start, not from when `prepare` lands, so a burst cannot slip past the cap.
      if (!run || run.worktree === false || isIdleParked(run)) continue;
      count += 1;
    }
    return count;
  }

  /**
   * Runs a restart would cut off mid-work, by title. Unlike `busySlots`, a run monitoring its CI
   * or its children counts — it is still working — and so does every queued run the pending
   * restart does not hold. A run waiting on the user does not: boot resumes it as it was.
   */
  private restartBlockers(): string[] {
    const names: string[] = [];
    for (const run of this.store.listRuns()) {
      const working = run.status === 'running' || this.starting.has(run.id)
        || (run.status === 'queued' && !this.heldForRestart(run));
      if (working) names.push(run.title || run.task.slice(0, 60));
    }
    return names;
  }

  /**
   * A pending "restart when idle" holds new tasks in the queue, so the wait can end. Not held:
   * continuations (a resume of work already under way — restart recovery, a usage-limit resume, the
   * user's own Continue), a dispatched child (its parent is waiting on it, and the parent blocks the
   * restart until it reports), and a run the user told to Start now.
   */
  private heldForRestart(run: RunRecord): boolean {
    return this.semaphore.restartGate.holding
      && !this.pendingContinuations.has(run.id)
      && !run.dispatch?.parentRunId
      && !this.startNowRequested.has(run.id);
  }

  /**
   * Park a run in the monitoring set — the ONE entry, so `unitParents ⊆ monitoring` cannot be
   * half-applied across the two near-identical turn-end handlers (AGENTS.md § "Find every
   * construction site of a shared in-memory object").
   *
   * `spawnParked` says WHY it parked: `true` only when this turn dispatched children.
   * A commander that parks again after some children reported is still waiting on the
   * unfinished ones, so it stays slot-exempt while any direct child is in flight (#1697);
   * once all have settled it is an ordinary watcher again. Re-evaluated on every park, never sticky.
   */
  private enterMonitoring(runId: string, spawnParked: boolean): void {
    this.monitoring.add(runId);
    if (spawnParked || this.hasInFlightChildren(runId)) this.unitParents.add(runId);
    else this.unitParents.delete(runId);
    const state = this.active.get(runId);
    if (state) this.armMonitoringLivenessTimer(runId, state);
    this.watchMonitoredPrEvents(runId);
  }

  /**
   * A park on a run with a PR waits for GitHub events, not only for the wake timer: the hub reads the
   * PR with backoff and a check run finishing, a conflict, a review or a merge wakes the run within a
   * minute (`CEZ_MONITORING_PR_WATCH=0` turns it off with the #2040 watch). Each (head, condition) wakes once.
   */
  private watchMonitoredPrEvents(runId: string): void {
    const existing = this.monitoringPrEvents.get(runId);
    if (existing) {
      existing.waking = false;
      return;
    }
    // Park mode (Re-check off) never reads GitHub, as the #2040 watch: only an interval arms one.
    if (process.env.CEZ_MONITORING_PR_WATCH === '0' || this.disposed || this.semaphore.monitoringWakeIntervalMinutes() === null) return;
    const record = this.store.getRun(runId);
    const pr = record?.prNumber;
    if (pr === undefined) return;
    const key = `${this.repoRoot}#${pr}`;
    // What already fired survives the wake that left this park, so a condition that started holding
    // during the agent's own turn still wakes the next park.
    let seen = this.monitoringPrFired.get(runId);
    if (seen?.pr !== pr) {
      const current = this.prWatchHub.current(key);
      seen = { pr, ...(current ? { fired: heldKeys(current) } : {}) };
      this.monitoringPrFired.set(runId, seen);
    }
    const watch: MonitoringPrEvents = { pr, off: () => undefined, waking: false };
    const url = record?.prRefs?.find((ref) => ref.number === pr)?.url ?? record?.pullRequestUrl;
    watch.off = this.prWatchHub.subscribe(key, () => this.prWatchRead(this.repoRoot, pr), (view) => this.monitoredPrEvent(runId, watch, view),
      url ? (onEvent) => listenPrEvents(url, onEvent) : undefined);
    this.monitoringPrEvents.set(runId, watch);
  }

  /** Stops the reads; the fired keys stay until the run is dropped (`forgetMonitoredPr`). */
  private stopMonitoredPrEvents(runId: string): void {
    this.monitoringPrEvents.get(runId)?.off();
    this.monitoringPrEvents.delete(runId);
  }

  private forgetMonitoredPr(runId: string): void {
    this.stopMonitoredPrEvents(runId);
    this.monitoringPrFired.delete(runId);
  }

  private monitoredPrEvent(runId: string, watch: MonitoringPrEvents, view: PrWatchView): void {
    if (this.monitoringPrEvents.get(runId) !== watch) return;
    const seen = this.monitoringPrFired.get(runId);
    if (!seen || seen.pr !== watch.pr) return;
    if (!seen.fired) {
      seen.fired = heldKeys(view);
      return;
    }
    const news = newlyHeld(view, TASK_WAIT_CONDITIONS, seen.fired);
    // Keys are consumed only by a wake: one that cannot happen now fires at the next park.
    if (news.length === 0 || watch.waking) return;
    const state = this.active.get(runId);
    if (!this.monitoring.has(runId) || !state?.session?.open || state.cancelled) return;
    if (this.semaphore.monitoringWakeIntervalMinutes() === null) return;
    // A commander's children report on their own (A15): a PR event must not pre-empt them.
    if (this.supervisedChildCount(runId) > 0) return;
    for (const item of news) seen.fired.add(item.key);
    watch.waking = true;
    this.store.appendEvent(runId, {
      type: 'note',
      message: `PR #${watch.pr} changed on GitHub: ${news.map((item) => item.condition).join(', ')} at head ${view.head.slice(0, 12)}`,
    });
    // The event is this wake: the timer and its fingerprint re-arm from the next park.
    this.clearMonitoringWakeTimer(state, runId);
    state.monitoringPrWatch = undefined;
    this.monitoringWake(runId, state);
  }

  /**
   * Leave the monitoring set — the ONE exit, and every transition out of the state goes through
   * it: a child's report or a user message (`deliverMessage`), the next turn ending in anything
   * but a park, a native `ask.requested`, the session's own teardown, `dropActive` (cancel,
   * settle, restart recovery), and `parkMonitorAsWaiting` (the wake-up cap and the liveness
   * timer). An ordinary wake-up is deliberately NOT one: its nudge is delivered into the same
   * parked session and the turn it starts ends back here.
   */
  private leaveMonitoring(runId: string): void {
    this.monitoring.delete(runId);
    this.unitParents.delete(runId);
    this.stopMonitoredPrEvents(runId);
    const state = this.active.get(runId);
    if (state) {
      this.clearMonitoringLivenessTimer(state);
      state.monitoringPrWatch = undefined;
    }
  }

  /** Epoch ms of this manager's queue head (the semaphore's fairness key when a
   *  freed slot is broadcast), or null when nothing is queued. Without a "Run
   *  next" promotion the queue is FIFO — `startRun` pushes and `recover()`
   *  re-queues by `createdAt` — so the head is the oldest; with one, the head is
   *  the promoted run, and this is only the tie-breaker behind
   *  `newestPromotionAt()`. */
  private oldestQueuedAt(): number | null {
    const head = this.queue[0];
    if (!head) return null;
    const createdAt = this.store.getRun(head)?.createdAt;
    const ms = createdAt ? Date.parse(createdAt) : Number.NaN;
    return Number.isNaN(ms) ? null : ms;
  }

  /**
   * Put a run into the queue at its rank (brief 2026-09-23-queued-task-run-next). The queue
   * keeps one invariant: promoted runs first, newest promotion first, then everything else in
   * arrival order. An unpromoted run is therefore a plain `push` — exactly what every call site
   * did before "Run First" existed.
   *
   * Only a record can carry a live `promotedAt` into here — `promote()` itself, and restart
   * recovery / the watchdog reviving a run that was promoted before the process lost it. Every
   * other re-queue follows a dequeue, and the store retired the mark when the run left `queued`.
   */
  private enqueue(runId: string): void {
    const promotedAt = this.store.getRun(runId)?.promotedAt;
    if (!promotedAt) {
      this.queue.push(runId);
      return;
    }
    // Ties go to the newcomer: "Run First" means first, so the latest promotion wins.
    const at = this.queue.findIndex((id) => {
      const other = this.store.getRun(id)?.promotedAt;
      return !other || other <= promotedAt;
    });
    if (at === -1) this.queue.push(runId);
    else this.queue.splice(at, 0, runId);
  }

  /**
   * "Run First": move a queued run to the front of this project's queue, so it takes the first
   * slot the ordinary gates allow (brief 2026-09-23-queued-task-run-next). It never bypasses a
   * cap or an account hold — `pump()` still skips a run that cannot start and starts the next
   * one that can. Promoting an already-promoted run re-stamps it to the very top.
   *
   * Answers `false` when the run is not waiting in this engine's queue (already starting,
   * running, finished, or unknown) — the route maps that to 409.
   */
  promote(runId: string): boolean {
    const at = this.queue.indexOf(runId);
    if (at === -1) return false;
    this.queue.splice(at, 1);
    this.store.updateRun(runId, { promotedAt: new Date().toISOString() });
    this.enqueue(runId);
    this.store.appendEvent(runId, { type: 'lifecycle', message: 'moved to the front of the queue — runs next' });
    // No slot came free, so this changes WHICH run starts, not WHEN; a pump is still the cheap,
    // idempotent way to make sure a slot that is somehow free right now is not left idle.
    void this.pump();
    return true;
  }

  /** Epoch ms of the newest "Run First" promotion in this manager's queue (the semaphore's
   *  cross-project preference), or null. `enqueue()` keeps promotions at the head, newest
   *  first, so the head answers for the whole queue. Best-effort like the rest of `release()`:
   *  when that head cannot start (its account is held), `pump()` starts the next run that can,
   *  which may be an unpromoted one here rather than a promoted one in another project. */
  private newestPromotionAt(): number | null {
    const head = this.queue[0];
    const promotedAt = head ? this.store.getRun(head)?.promotedAt : undefined;
    const ms = promotedAt ? Date.parse(promotedAt) : Number.NaN;
    return Number.isNaN(ms) ? null : ms;
  }

  /**
   * A slot this manager held just came free. Pump the whole WORKSPACE, not
   * just this manager: `maxParallel` is counted across every project, so the
   * run that should take the slot is the workspace's oldest queued one — which
   * usually sits in another project's queue. Pumping only `this` is what left
   * a queued run in project B stuck at `queued` while project A's runs came
   * and went. `release()` pumps this manager too, so it replaces the local
   * `pump()` at every slot-freeing transition.
   */
  private releaseSlot(): void {
    void this.semaphore.release();
  }

  /**
   * Start queued runs while parallel slots are free. A run starts only under
   * BOTH ceilings: the WORKSPACE `resources.maxParallel` (default 2, counted
   * across every manager — spec 2026-07-20, step 2.5) AND this project's own
   * per-project `maxParallel` when the registry sets one (spec 2026-07-22,
   * inherits the workspace cap when unset). Legacy per-repo `maxParallel` keys
   * are ignored. A non-git directory degrades to 1 sequential run in the repo
   * root (spec 006 degradation rule), which is always the tighter bound.
   */
  private async pump(): Promise<void> {
    this.reconcileMonitoringWakeTimers();
    this.reconcileAutoResumes();
    // A pump requested while one is in flight can't just be dropped: the
    // in-flight pass may already have read capacity (it awaits `getRepoInfo`
    // before the first check), so a slot freed in that window would be lost
    // until the next unrelated event. Re-run the sweep instead.
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.pumpAgain = false;
        const repo = await getRepoInfo(this.repoRoot);
        this.repoIsGit = repo !== null;
        const maxParallel = this.semaphore.maxParallel();
        // Per-project ceiling (spec 2026-07-22-per-project-concurrency): this
        // project never runs more than its own configured `maxParallel`; absent
        // an override it equals the workspace cap, so behavior is unchanged.
        const projectMax = this.semaphore.projectMaxParallel(this.repoRoot);
        // `waiting` runs don't hold a slot (#347) — see busySlots(). The check
        // below is the only slot gate: resumes never pass through it. A run
        // starts only under BOTH the workspace cap and this project's ceiling.
        const capacity = () =>
          this.semaphore.busy() < maxParallel &&
          this.busySlots() < projectMax &&
          (repo !== null || this.busySlots() < 1);
        // The second, machine-wide gate (spec 2026-12-04-machine-resource-caps): a start that would
        // materialize one more live worktree waits while the cap is full. Only a git root makes one.
        const worktreeRoom = (run: RunRecord | undefined) =>
          repo === null || run?.worktree === false
          || this.semaphore.activeWorktrees() < this.semaphore.maxActiveWorktrees();
        // Why each still-queued run could not start this sweep: its card shows it (pump-owned kinds).
        const pumpWaits = new Map<string, QueueWaitReason>();
        const slotWait = (): QueueWaitReason => {
          if (this.semaphore.busy() >= maxParallel) return { kind: 'parallel-slot', running: this.semaphore.busy(), limit: maxParallel, scope: 'workspace' };
          return { kind: 'parallel-slot', running: this.busySlots(), limit: repo === null ? 1 : projectMax, scope: 'project' };
        };
        // The usage-limit hold (spec 2026-08-03-auto-resume-after-usage-limit).
        //
        // A limit closes an ACCOUNT, not a run — so starting the next queued task walks it into
        // the same wall. Measured before this gate existed: eight tasks under `maxParallel: 2`
        // all failed within 517 ms, each spawning a CLI (and, outside worktree-opt-out mode, a
        // worktree and a branch) only to be marked `scheduled`. The cap was respected at every
        // instant and was no brake at all, because a doomed run lives ~200 ms.
        //
        // So: while any run on an account is waiting out a limit, nothing new starts on THAT
        // account. Other accounts (a second login, a different backend) keep running — the hold
        // is keyed, not global. The set is derived from the durable records rather than tracked
        // separately, which is what makes it survive a restart, expire on its own, and lift the
        // instant a user cancels a resume.
        // The watchdog's one-shot override — read and cleared here, so a forced sweep never
        // leaks into the next ordinary one.
        const forced = this.forceNextPump;
        this.forceNextPump = false;
        const admissions = this.queue.flatMap((id) => this.pendingJobs.get(id)?.admission ?? []);
        if (admissions.length > 0) await Promise.all(admissions);
        if (this.queue.length > 0) await this.refreshAccounts();
        const holds = this.queue.length > 0 && !forced ? this.semaphore.accountHolds() : NO_HOLDS;
        const accountWaits = await this.refreshQueueAccountWaits(holds, forced);
        if (this.disposed) return;
        const startable = (id: string): boolean => {
          const queued = this.store.getRun(id);
          pumpWaits.delete(id);
          if (queued && this.heldForRestart(queued)) {
            pumpWaits.set(id, { kind: 'restart-pending' });
            return false;
          }
          if (this.pendingJobs.get(id)?.admission) return false;
          if (!accountWaits.has(id)) return false;
          const accountWait = accountWaits.get(id);
          if (blocksStartNow(accountWait)) {
            // A hold discovered after "Start now" also retires the override. Recovery uses normal capacity.
            this.startNowRequested.delete(id);
            return false;
          }
          if (accountWait && !this.startNowRequested.has(id)) return false;
          // "Start now" goes over `maxParallel` on purpose, but a non-git root still runs one at a time.
          if (this.startNowRequested.has(id)) {
            if (repo !== null || this.busySlots() < 1) return true;
            pumpWaits.set(id, { kind: 'parallel-slot', running: this.busySlots(), limit: 1, scope: 'project' });
            return false;
          }
          if (!capacity()) {
            pumpWaits.set(id, slotWait());
            return false;
          }
          if (!worktreeRoom(queued)) {
            pumpWaits.set(id, { kind: 'worktree-slot', limit: this.semaphore.maxActiveWorktrees() });
            return false;
          }
          return true;
        };
        // The catalog as it is NOW (#1078), read once per sweep and only when a fresh run can
        // actually start — never inside the loop, whose dequeue must stay in one synchronous tick.
        const catalog = this.queue.some((id) => this.pendingJobs.has(id) && startable(id))
          ? await loadWorkflows(this.repoRoot).then((loaded) => loaded.workflows, () => undefined)
          : undefined;
        if (this.pumpAgain && !forced) continue;
        while (this.queue.length > 0) {
          // FIFO among the runs that CAN start; a held one keeps its place in the queue rather
          // than being dequeued and re-queued (which would churn its position and its record).
          const next = this.queue.findIndex(startable);
          if (next === -1) break; // nothing queued can start right now
          const runId = this.queue.splice(next, 1)[0];
          if (!runId) break;
          // Leaving the queue gives up a "Run First" place. The store would retire it anyway once
          // the run's status moves on, but the run is still `queued` until `execute` writes
          // `running` — and a usage-limit send-back in that window must not re-enter at the front.
          if (this.store.getRun(runId)?.promotedAt) this.store.updateRun(runId, { promotedAt: undefined });
          // Retired here: a run `requeueWhileHeld` sends back waits its turn again, Start now dropped.
          this.startNowRequested.delete(runId);
          this.rerouteRefusals.delete(runId);
          // A forced sweep has to reach the spawn: the gate inside `execute` asks the same
          // question and would send this run straight back to the queue.
          if (forced) this.forceStarted.add(runId);
          const job = this.pendingJobs.get(runId);
          const continuation = this.pendingContinuations.get(runId);
          this.pendingJobs.delete(runId);
          this.pendingContinuations.delete(runId);
          if (!job && !continuation) continue;
          if (continuation && this.retireRevokedFallback(runId, continuation.stepId)) continue;
          this.starting.add(runId);
          if (continuation) {
            this.launchContinuation(runId, continuation, true);
            continue;
          }
          if (!job) continue;
          // Rebuild the prompt from the store at the last instant (#472), so an edit
          // or a stacked message that landed while the run waited is honored. Entered
          // in the same synchronous tick as the `pendingJobs.delete` above, so no
          // handler can observe a half-dequeued run.
          const input = this.hydrateQueuedInput(runId, job.input);
          // …and the workflow the same way (#1078): a file edited while the run waited is run as
          // it is now, exactly as a run started now would be.
          const workflow = catalog ? this.refreshQueuedWorkflow(runId, job.workflow, catalog) : job.workflow;
          const ownerToken = Symbol('run-owner');
          void outsideRelayScope(() => this.execute(runId, workflow, input, ownerToken)).catch((err: unknown) => {
            this.failCrashedRun(runId, ownerToken, err instanceof Error ? err.message : String(err));
          });
        }
        this.markPumpWaits(pumpWaits);
      } while (this.pumpAgain);
    } finally {
      this.pumping = false;
    }
  }

  /** The queued-reason half of the pump's own gates (slots, worktrees, a pending restart): the pump
   *  alone knows which runs wait on them. An account reason, set elsewhere, always wins. */
  private markPumpWaits(blocked: ReadonlyMap<string, QueueWaitReason>): void {
    for (const id of this.queue) {
      const run = this.store.getRun(id);
      if (!run) continue;
      const kind = run.queueWaitReason?.kind;
      const next = blocked.get(id);
      if (next) {
        if ((kind === undefined || PUMP_WAIT_KINDS.has(kind)) && JSON.stringify(next) !== JSON.stringify(run.queueWaitReason)) {
          this.store.updateRun(id, { queueWaitReason: next });
        }
      } else if (kind !== undefined && PUMP_WAIT_KINDS.has(kind)) {
        this.store.updateRun(id, { queueWaitReason: undefined });
      }
    }
    // A run that just left the queue keeps no stale reason.
    for (const id of this.starting) {
      const kind = this.store.getRun(id)?.queueWaitReason?.kind;
      if (kind !== undefined && PUMP_WAIT_KINDS.has(kind)) this.store.updateRun(id, { queueWaitReason: undefined });
    }
  }

  /**
   * Make one `queued` RECORD executable again — the engine half a queued run needs but does not
   * persist (`pendingJobs` / `pendingContinuations` are process-local, the record is not).
   *
   * Two callers, one path: boot recovery re-adopts everything the previous process was holding,
   * and the queue watchdog re-adopts anything the running process has somehow lost. A queued
   * record with no work item behind it is invisible to `pump()` and would sit there for good,
   * which is the worst failure this engine has — the task is neither running nor failed, just
   * silently never going to happen.
   *
   * A continuation is reconstructed first: its executable details are gone, but the pending
   * `continue-N` step and the session before it are durable, which is enough. Otherwise the
   * workflow is revived from the record. A run that can be neither is failed loudly rather than
   * left in the queue as a ghost.
   */
  private async reviveQueuedRun(run: RunRecord, reason: string): Promise<void> {
    const queuedContinuation = [...run.steps]
      .reverse()
      .find((step) => step.status === 'pending' && step.id.startsWith('continue-'));
    const sessionStep = queuedContinuation
      ? [...run.steps].reverse().find((step) => step.id !== queuedContinuation.id && step.sessionId)
      : undefined;
    // A reserved fallback successor may have no session yet (its predecessor ran out first);
    // it re-queues as a fresh continuation rather than reviving the workflow from the top.
    const reservedFallback = queuedContinuation !== undefined && run.fallbackEpisode?.current?.stepId === queuedContinuation.id;
    const switched = queuedContinuation !== undefined && run.agentSwitch?.continuationStepId === queuedContinuation.id;
    if (queuedContinuation && (sessionStep?.sessionId || reservedFallback || switched)) {
      const backend = run.runner ?? 'claude';
      const sessionBackend = sessionStep?.backend ?? backend;
      // Same rule as `continueRun`: a session created under another account than the run's
      // chosen one cannot be resumed without silently switching the login back.
      const sessionAccount = sessionStep?.profileId ?? DEFAULT_AGENT_ACCOUNT_ID;
      const accountMatches = run.agentProfile === undefined || run.agentProfile === sessionAccount;
      const switchedInput = switched ? run.agentSwitch?.continuationInput : undefined;
      const fresh = queuedContinuation.freshContext === true;
      const resume = !switched && !fresh && !queuedContinuation.startNewSession && sessionBackend === backend && accountMatches;
      // RESTART_CONTINUATION_PROMPT says to pick up from the handoff, which a fresh read must not.
      const restartPrompt = fresh ? queuedContinuation.freshPrompt ?? FRESH_RESTART_PROMPT : RESTART_CONTINUATION_PROMPT;
      this.pendingContinuations.set(run.id, {
        stepId: queuedContinuation.id,
        sessionId: resume ? sessionStep?.sessionId : undefined,
        backend,
        prompt: switchedInput?.prompt ?? (switched ? SWITCH_AGENT_PROMPT : restartPrompt),
        images: [],
        attachmentUrls: switchedInput?.attachmentUrls,
        ...(fresh ? { freshContext: true as const } : {}),
      });
      this.enqueue(run.id);
      this.store.appendEvent(run.id, {
        type: 'lifecycle',
        message: `${reason} — interrupted continuation re-queued`,
      });
      return;
    }
    const workflow = await this.reviveWorkflow(run);
    if (!workflow) {
      this.store.updateRun(run.id, {
        status: 'failed',
        error: 'interrupted — workflow definition not recoverable after a restart',
        finishedAt: new Date().toISOString(),
      });
      this.store.appendEvent(run.id, {
        type: 'lifecycle',
        message: `${reason} — workflow definition not recoverable, task failed`,
      });
      // The third terminal transition outside `dropActive` (see `recover`): a queued run failing
      // here never became active, so its parent hears about it only from this call.
      this.reportSettledChildToParent(run.id);
      return;
    }
    // Re-apply the inbox ceiling (#471). `execute()` gates again at spawn time, so the agent is
    // safe either way — but a run queued while the inbox was on and recovered after it was
    // switched off would otherwise keep echoing `generateFollowups: true` on a run that
    // demonstrably produced none. Normalize the record, the way startRun does.
    const generateFollowups = followupsEnabled() ? run.generateFollowups : false;
    if (generateFollowups !== run.generateFollowups) {
      this.store.updateRun(run.id, { generateFollowups });
    }
    this.pendingJobs.set(run.id, {
      workflow,
      // Folded through the same helper `pump()` uses (#472) so a restart carries the stack.
      // Idempotent: hydration always composes from `run.task` + the stack, never from an
      // already-folded `input.task`, so re-hydrating at dequeue yields the same string.
      input: { ...this.workflowInput(run), ...(this.queuedUsageLimitResume(run) ? { usageLimitResume: true } : {}) },
    });
    this.enqueue(run.id);
    this.store.appendEvent(run.id, { type: 'lifecycle', message: `${reason} — task re-queued` });
  }

  /**
   * Startup recovery (#367) — re-adopt runs that were live when the previous
   * cezar process exited (requires the store opened with `keepLive`):
   *  - `queued`  → back into the queue (FIFO by createdAt, a surviving "Run First"
   *    promotion first — `enqueue()`), from the persisted
   *    workflowDef (or the catalog by name for older records);
   *  - `waiting` → the turn was over and the ball was in the user's court —
   *    settle exactly like a closed session (review/done, Continue still works),
   *    unless `askParked`, native `attentionRequest`, or an unfinished monitor
   *    records pending work, which settles `failed` instead so unrun steps are not
   *    reported as done, with `awaitingAnswerSince` so the task still reads as "needs you";
   *  - `running` → mark interrupted, then immediately resume the last agent
   *    session via the Continue path, pointing the agent at its handoff file.
   * Call once, before the server starts taking requests.
   */
  async recover(restartPredecessor?: RestartPredecessor): Promise<void> {
    // Recovery can also run outside the CLI, which primes this tag at startup.
    await primeInstanceTag();
    await this.lifecycle.reconcile();
    // A trial copy shows the real cockpit's live tasks as they were: resuming them would replay the
    // user's work on the mock agent and wake their managers (TRY-ON-MY-DATA.md).
    if (trialMode()) return;
    // Idle parks outlive a restart with no timer: the ones waiting on nobody settle now.
    this.settleQuietWaits();
    this.noteDeferredLostInRestart();
    const live = this.store
      .listRuns()
      // An idle park has no process to recover: it rests as it is until a message reopens it.
      .filter((r) => ['queued', 'waiting', 'running'].includes(r.status) && !isIdleParked(r))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // A crash never reaches `dropActive`, so its temp directory (#785) outlived the run.
    // Startup is the one moment we know which runs are still live, so sweep every other
    // per-run directory here — bounded to this project's scratch namespace, never a sibling.
    sweepAgentTmpDirs(this.dataDir, live.map((r) => r.id));
    // Same moment for processes (#1411): a run that settled while cezar was down, or whose
    // session crashed, never reached `dropActive`'s reap. A LIVE run's process is the previous
    // cezar's agent, orphaned mid-turn: it must be gone before the resume below starts a second
    // session in the same worktree, so this one is awaited.
    await this.stopPreviousProcessSessions(new Set(live.map((r) => r.id)), restartPredecessor);
    for (const run of live) {
      if (this.lifecycle.isBlocked(run.id)) {
        this.store.updateRun(run.id, {status: 'waiting', error: 'Worktree scripts need an explicit recovery action'});
        continue;
      }
      if (run.status === 'queued' && run.fallbackEpisode?.pending) {
        this.scheduleAutoResumeIfLimited(run.id);
        continue;
      }
      if (run.status === 'queued') {
        await this.reviveQueuedRun(run, 'cezar restarted');
        continue;
      }
      // Harness runs re-enter through the driver, never through a session
      // resume (spec 2026-07-23-harness-orchestration): their conductor state
      // lives in the ledger + artifacts, not in the dead transcript. Re-queue
      // the run; the driver skips completed phases and restarts the
      // interrupted one in a fresh session — which is the design, not a loss.
      if (run.harness && (run.status === 'running' || run.status === 'waiting')) {
        if (run.status === 'waiting') {
          const read = readLedger(this.dataDir, run.id);
          if (read.status === 'valid' && harnessNeedsOperatorAction(read.ledger)) {
            const action = read.ledger.reviewAction?.status;
            // Project setup and failed checks park for a user decision (harness spec).
            if (action !== 'pending' && action !== 'running') continue;
          }
        }
        const workflow = await this.reviveWorkflow(run);
        if (workflow) {
          for (const step of run.steps) {
            if (step.status === 'running' || step.status === 'waiting') {
              this.store.updateStep(run.id, step.id, { status: 'pending' });
            }
          }
          this.pendingJobs.set(run.id, {
            workflow,
            input: this.hydrateQueuedInput(run.id, {
              task: run.task,
              model: run.model,
              runner: run.runner,
              generateFollowups: followupsEnabled() ? run.generateFollowups : false,
              autonomous: run.autonomous,
            }),
          });
          // A capture cannot outlive its in-memory round; an in-flight resume can.
          this.store.updateRun(run.id, {
            status: 'queued', currentStepId: undefined,
            ...(run.autoResumeAttempts === undefined ? { autoResumeAccount: undefined } : {}),
          });
          this.queue.push(run.id);
          this.store.appendEvent(run.id, {
            type: 'lifecycle',
            message: 'cezar restarted — harness run re-queued; the driver resumes from its ledger',
          });
          continue;
        }
      }

      // A graph walk that was mid-node — running, or parked at a gate/question — goes back to the
      // queue and resumes AT that node (spec 2026-09-30-workflow-node-editor): `executeGraph`
      // reads the persisted cursor, loop counters and node outputs. A live interactive tail
      // (`waiting` without `askParked`) keeps the settlement below, as it always had.
      //
      // An agent node interrupted mid-turn (`running`) rejoins the walk too (#2001): the executor
      // reopens its own session (`resumeInterruptedAgent`), so verify/review/delivery still run.
      // A standalone Continue would settle the run `done` with those steps pending. An agent
      // parked on a question or a monitor keeps the Continue path below (#1076): the walk must
      // not move past work the agent said was still open.
      const cursor = run.graphState?.cursor;
      const walkedGraph = run.workflowDef ? (run.workflowDef.graph ?? compileV1(run.workflowDef.steps)) : undefined;
      const cursorNode = walkedGraph?.nodes.find((n) => n.id === cursor);
      const parkedAgent = cursorNode?.type === 'agent' && (run.status === 'waiting' || run.activity === 'monitoring');
      const applyingGate = cursorNode?.type === 'gate.human' && Boolean(run.graphState?.outputs?.[cursorNode.id]?.instructions);
      const graphWaiting = run.status === 'waiting' && (run.askParked || applyingGate);
      if (cursor && cursorNode && !parkedAgent && (run.status === 'running' || graphWaiting)) {
        for (const step of run.steps) {
          if (step.status === 'running' || step.status === 'waiting') {
            this.store.updateStep(run.id, step.id, { status: 'pending' });
          }
        }
        this.store.updateRun(run.id, {
          status: 'queued',
          startedAt: undefined,
          currentStepId: undefined,
          askParked: undefined,
          activity: undefined,
        });
        const requeued = this.store.getRun(run.id);
        if (requeued) await this.reviveQueuedRun(requeued, `cezar restarted — resuming the workflow at "${cursor}"`);
        continue;
      }
      if (run.status === 'waiting') {
        // Two different parks wear this status. The final interactive step's
        // session was open for follow-ups and the workflow had already run to
        // its end, so settling it as a success is right. A mid-workflow park on
        // a `CEZ:ASK` (#917) or native backend question had NOT run to its end.
        // Later steps may still be `pending`, so the same settlement would report a workflow that
        // stopped at its first question as a finished one. It ends the way any
        // interrupted run ends instead: `failed`, with the Continue button that
        // reopens the session so the question can still be answered. No
        // automatic resume here, unlike the `running` branch below: the agent
        // asked for a decision, and nudging it onward would be cezar making
        // that decision on the user's behalf. A monitor handed to the user
        // (`parkMonitorAsWaiting`) carries the same marker for the same reason:
        // the agent said its work was still pending.
        if (run.askParked || run.attentionRequest) {
          const interruptedAt = new Date().toISOString();
          for (const step of run.steps) {
            if (step.status === 'waiting' || step.status === 'running') {
              this.store.updateStep(run.id, step.id, { status: 'failed', finishedAt: interruptedAt });
            }
          }
          this.store.updateRun(run.id, {
            status: 'failed',
            error: 'interrupted — cezar process exited while the task was waiting for an answer',
            finishedAt: interruptedAt,
            currentStepId: undefined,
            // A restart does not answer the question: the task stays under "needs you".
            awaitingAnswerSince: interruptedAt,
          });
          this.store.appendEvent(run.id, {
            type: 'lifecycle',
            message: 'cezar restarted — the task was waiting for your answer; continue it to reply',
          });
          // Same as the settled branch below: this terminal transition never passes through
          // `dropActive`, so a handed-off child still owes its parent a report.
          this.reportSettledChildToParent(run.id);
          continue;
        }
        for (const step of run.steps) {
          if (step.status === 'waiting' || step.status === 'running') {
            this.store.updateStep(run.id, step.id, { status: 'done', finishedAt: new Date().toISOString() });
          }
        }
        this.store.appendEvent(run.id, {
          type: 'lifecycle',
          message: 'cezar restarted — the open session was settled',
        });
        await this.settleSuccess(run.id);
        // A terminal transition that never passes through `dropActive`: this run was live in the
        // PREVIOUS process and is in none of this one's registries. A settled child still owes
        // its parent a report (spec 2026-09-10-dispatch §Engine) — and a restart is precisely
        // the case the durable pending report exists for.
        this.reportSettledChildToParent(run.id);
        continue;
      }
      // `running` with no agent session anywhere on the record: the process died while the run
      // was still on its way to one — queued behind the working-tree lease, or spawning. There
      // is nothing to resume, so it goes back to the queue whole rather than failing on
      // "no agent session to resume" with no way forward (the first live dispatch tree lost a
      // task exactly there).
      if (!run.steps.some((step) => step.sessionId)) {
        for (const step of run.steps) {
          if (step.status === 'running' || step.status === 'waiting') {
            this.store.updateStep(run.id, step.id, { status: 'pending' });
          }
        }
        this.store.updateRun(run.id, { status: 'queued', startedAt: undefined, currentStepId: undefined });
        const requeued = this.store.getRun(run.id);
        if (requeued) await this.reviveQueuedRun(requeued, 'cezar restarted — the task had not reached its agent session');
        continue;
      }
      // `running`: the process died mid-turn. Mark it interrupted (the state
      // continueRun expects), then pick the work back up from the last session.
      const finishedAt = new Date().toISOString();
      for (const step of run.steps) {
        if (step.status === 'running' || step.status === 'waiting') {
          this.store.updateStep(run.id, step.id, { status: 'failed', finishedAt });
        }
      }
      this.store.updateRun(run.id, {
        status: 'failed',
        error: 'interrupted — cezar process exited during the run',
        finishedAt,
        currentStepId: undefined,
      });
      const resumed = this.continueRun(
        run.id,
        {
          text: RESTART_CONTINUATION_PROMPT,
        },
        true,
      );
      this.store.appendEvent(run.id, {
        type: 'lifecycle',
        message: resumed.ok
          ? 'cezar restarted — resuming the interrupted task from its last session'
          : `cezar restarted — could not resume the interrupted task (${resumed.error ?? 'unknown'})`,
      });
    }
    // Re-arm usage-limit resumes (spec 2026-08-03-auto-resume-after-usage-limit): the wait is
    // routinely longer than a cezar session, so the deadline is durable and the timer is rebuilt
    // from it. `pump()` reconciles again on every sweep, so this is the fast path, not the only
    // one — see `reconcileAutoResumes`.
    this.reconcileAutoResumes();
    // A fallback admission the previous process claimed but never finished: no successor reserved
    // and no exhaustion line. Claim it again — `attempted` keeps every agent it had already used.
    for (const run of this.store.listRuns()) {
      const episode = run.fallbackEpisode;
      if (run.status === 'failed' && !run.archived && episode && !episode.done) {
        this.claimAgentFallback(run);
      }
    }
    void this.pump();
  }

  /**
   * Swap a dequeued run's snapshot for the catalog's current definition when it changed while the
   * run was queued (#1078; see `newerCatalogWorkflow` for which runs qualify). The record follows
   * — `workflowDef` and the step rail both — so the run shows the workflow it actually runs. A
   * run that already started a step (a re-queue from inside `execute`) keeps what it has.
   */
  private refreshQueuedWorkflow(runId: string, snapshot: WorkflowDef, catalog: readonly WorkflowDef[]): WorkflowDef {
    // Scheduled tasks were confirmed against this exact workflow and account binding.
    if (this.store.getRun(runId)?.deferredBinding) return snapshot;
    const current = newerCatalogWorkflow(snapshot, catalog);
    if (!current) return snapshot;
    const steps = current.steps.map((s) => ({ id: s.id, name: s.name ?? s.id, kind: stepKind(s) }));
    if (!this.store.replacePendingSteps(runId, steps)) return snapshot;
    this.store.updateRun(runId, { workflowDef: current });
    this.store.appendEvent(runId, {
      type: 'lifecycle',
      message: `workflow "${current.name}" changed while the task was queued — starting with the current version`,
    });
    return current;
  }

  /** The persisted definition when it looks sane, else the catalog by name. */
  private async reviveWorkflow(run: RunRecord): Promise<WorkflowDef | null> {
    // "Looks sane" is the STORE's job now: it parses `workflowDef` against the definition schema
    // and `.catch`es a def that no longer fits to `undefined`, so anything present here already
    // has the `steps` array the old inline `Array.isArray` check was asking for.
    const def = run.workflowDef;
    if (def) return def;
    const { workflows } = await loadWorkflows(this.repoRoot);
    return workflows.find((w) => w.name === run.workflow) ?? null;
  }

  /**
   * A run cancelled while still `starting` (see `cancelOne`): leave the window without a session,
   * settling the way `dropActive` does — report to a parent, free the slot.
   */
  private abandonCancelledStart(runId: string): boolean {
    if (!this.cancelledStarting.delete(runId)) return false;
    this.starting.delete(runId);
    if (this.pendingContinuations.has(runId) && this.store.getRun(runId)?.status === 'queued') {
      this.enqueue(runId);
    } else {
      this.redeliverDeferred(runId, 'the run was cancelled');
      this.reportSettledChildToParent(runId);
    }
    this.releaseSlot();
    return true;
  }

  private failCrashedRun(runId: string, ownerToken: symbol, message: string): void {
    const state = this.active.get(runId);
    if (!state || state.ownerToken !== ownerToken) return;
    if (state.switchingAgent) { this.dropActive(runId, state); return; }
    if (state.cancelled) return;
    this.publishRunFailure(runId, {
      status: 'failed',
      error: `engine crashed: ${message}`,
      finishedAt: new Date().toISOString(),
    });
    this.clearIdleTimer(state);
    this.clearAutosaveTimer(state);
    this.starting.delete(runId);
    this.interruptLiveWork(state, Boolean(this.store.getRun(runId)?.harness));
    this.dropActive(runId, state);
  }

  /** A turn that completed is the ONLY evidence the provider's window actually reopened, so it is
   *  what retires the consecutive-resume counter — which in turn releases the account hold for every
   *  other task queued behind it (spec 2026-08-03-auto-resume-after-usage-limit). `settleSuccess`
   *  does the same for a run that finishes outright. Every turn-end path calls this: a harness phase
   *  that skipped it held its account for the rest of the run. */
  private noteWindowProven(runId: string, account?: string, session?: AgentSession): void {
    const run = this.store.getRun(runId);
    if (run?.autoResumeAttempts === undefined && !(run?.harness && run.autoResumeAccount)) return;
    let pendingAccount: string | undefined;
    if (run.harness) {
      const state = this.active.get(runId);
      // An already-running sibling cannot prove a newly closed window.
      if (account && session && state?.unprovenSessions.get(account)?.delete(session)) return;
      if (account) state?.unprovenSessions.delete(account);
      if (state && state.usageLimitedAccount === account) {
        state.usageLimitedAccount = undefined;
        state.usageLimitedMessage = undefined;
        state.usageLimitedAt = undefined;
      }
      pendingAccount = state?.usageLimitedAccount;
    }
    // A pending capture can be proven independently of a different account's resume.
    if (run.autoResumeAccount && account && account !== run.autoResumeAccount) return;
    this.store.updateRun(runId, { autoResumeAttempts: undefined, autoResumeReason: undefined, autoResumeAccount: pendingAccount, autoResumeWindowOpen: undefined });
  }

  /** Fence a continuation failure to the async owner that started it. */
  private failOwnedContinuation(runId: string, ownerToken: symbol, message: string): void {
    const state = this.active.get(runId);
    if (!state || state.ownerToken !== ownerToken) return;
    if (state.switchingAgent) { this.dropActive(runId, state); return; }
    if (state.cancelled) return;
    this.publishRunFailure(runId, {
      status: 'failed',
      error: `continue crashed: ${message}`,
      finishedAt: new Date().toISOString(),
    });
    this.interruptLiveWork(state, Boolean(this.store.getRun(runId)?.harness));
    this.dropActive(runId, state);
  }

  /** Concurrent harness reviewers live only in `liveSessions`: a crash that dropped the run left
   *  them running, unstoppable and billing, holding no slot. The main session is
   *  the caller's to stop: cancel already has, and an ordinary run's crash leaves it as on main. */
  private interruptLiveWork(state: ActiveRun, includeSession = false): void {
    for (const handler of state.interruptHandlers) {
      try {
        handler();
      } catch {
      }
    }
    for (const session of state.liveSessions) {
      if (session === state.session && !includeSession) continue;
      try {
        session.interrupt();
      } catch {
      }
    }
  }

  /** Remove a run from the live registries — keeps `waiting ⊆ active`. */
  private dropActive(runId: string, expectedState?: ActiveRun): void {
    const state = this.active.get(runId);
    // Cancellation can retire a state while its async startup/teardown is still unwinding. A
    // continuation (or another owner) may have claimed the same run id by the time that old
    // promise reaches finally; never let stale cleanup release the newer owner's slot.
    if (expectedState !== undefined && state !== expectedState) {
      // Not ours any more: release what this state alone holds, and touch nothing shared —
      // the slot, the tmp dir and the retention sweep all belong to the live registration now.
      expectedState.releaseWorktree?.();
      expectedState.releaseWorktree = undefined;
      expectedState.releaseRepoRoot?.();
      expectedState.releaseRepoRoot = undefined;
      return;
    }
    // A Continue queued before a cancel dies with it; one posted after the cancel is the next intent.
    const queuedContinue = state && (!state.cancelled || state.continueOnDrop?.afterCancel) ? state.continueOnDrop : undefined;
    // A Continue taken in the same teardown window sends the review back, so it supersedes an accept.
    const acceptReview = !queuedContinue && state?.acceptReviewOnDrop && !state.cancelled && this.store.getRun(runId)?.status === 'review';
    // An in-place run's accept lands its changes (spec 2026-10-20-trunk-based-projects) — once
    // the tree is released below, through the same path as Finish on a settled review.
    const landOnAccept = acceptReview && this.store.getRun(runId)?.worktree === false;
    // Read before the registries below forget it: why a message deferred in this window must not resume the run.
    const stoppedBy = this.deferredStopReason(runId, state, !!acceptReview, !!queuedContinue);
    if (acceptReview && !landOnAccept) {
      this.store.updateRun(runId, { status: 'done', completionReason: 'accepted' });
      this.store.appendEvent(runId, { type: 'lifecycle', message: 'review accepted — finished without a PR' });
      // Finish while settling: the route saw an active run and left the claim to this drop.
      if (this.store.getRun(runId)?.harness) releaseLedgerIssueClaim(this.dataDir, runId);
    }
    state?.releaseWorktree?.();
    if (state) state.releaseWorktree = undefined;
    state?.releaseRepoRoot?.();
    if (state) state.releaseRepoRoot = undefined;
    if (state?.cancellationTimer) clearTimeout(state.cancellationTimer);
    if (state) state.cancellationTimer = undefined;
    this.waiting.delete(runId);
    this.leaveMonitoring(runId);
    this.monitoringPrFired.delete(runId);
    if (state) this.clearMonitoringWakeTimer(state, runId);
    // The terminal rescan: whatever the last turn wrote after its own turn end still shows up.
    state?.artifactsWatch?.close();
    if (state) state.artifactsWatch = undefined;
    // The signature is forgotten after it: one per run ever ended would otherwise never leave memory.
    void this.rescanArtifacts(runId, { render: true }).finally(() => {
      if (!this.active.has(runId)) this.artifactSignatures.delete(runId);
    });
    state?.unprovenSessions?.clear();
    this.active.delete(runId);
    this.closeHandoffWriter(runId);
    const publication = this.store.publicationForRun(runId);
    if (publication?.hasManagedCredentials) scrubHandoffFile(this.dataDir, runId, (text) => publication.redactText(text));
    this.releaseCheckStateIfUncontinuable(runId);
    this.memoryPausing.delete(runId);
    this.lastNamerKey.delete(runId);
    this.pendingBranchNames.delete(runId);
    this.forceStarted.delete(runId);
    if (state?.switchingAgent && this.store.getRun(runId)?.status === 'queued') {
      this.store.clearRunSecrets(runId);
      this.enqueue(runId);
      this.releaseSlot();
      return;
    }
    // The run's slot is gone from busySlots() as of the deletes above — hand it
    // to the workspace's oldest queued run, in ANY project. Every terminal path
    // funnels through here, so this one call covers them all.
    // Same reasoning as retention below — every terminal path funnels through here, so the
    // usage-limit question ("did this run stop because the account is out of window, and when
    // does that window reopen?") is asked once, in one place, off the record the failing path
    // has already written. Nothing to do for any other outcome.
    //
    // BEFORE releasing the slot, and that order is the whole point: `releaseSlot` pumps every
    // manager, and a pump reads the hold off the records. Publishing the schedule afterwards
    // left a window — measured as exactly one extra task — where the queue saw a free slot and
    // an account that looked healthy, and started work that was already doomed.
    this.scheduleAutoResumeIfLimited(runId, state?.usageLimitedAccount, state?.usageLimitedMessage, state?.usageLimitedAt);
    // A settled CHILD owes its parent a report (spec 2026-09-10-dispatch §Engine — the settle
    // ladder). Here for the same reason the two hooks above are: every terminal transition funnels
    // through this one method, and a parent parked on `monitoring` has no other way to learn that
    // the run it is waiting for has ended. BEFORE `releaseSlot`, so a parent that has to be
    // resumed through the queue is already queued when the pump sweeps.
    this.reportSettledChildToParent(runId);
    // The session sink and the last report have both used the publication context.
    this.store.clearRunSecrets(runId);
    this.releaseSlot();
    if (landOnAccept) void this.finishReview(runId);
    // A run leaving the active registry is a terminal transition (done/review/
    // failed/cancelled) — the one moment the finished-worktree count can grow.
    // Enforce count-based retention (#483) here so a single hook covers every
    // terminal path. Fire-and-forget: retention must never delay or throw into
    // the lifecycle.
    this.retentionPass = this.retentionPass.then(() => this.enforceRetention());
    // The run's temp directory (#785) goes on the same terminal transition, and
    // unconditionally — it is scratch, not an artifact, so unlike a worktree
    // there is no keep-count to respect and nothing left to recover from it. A
    // Continue (or an auto-resume) re-creates it through `agentEnv`.
    removeAgentTmpDir(this.dataDir, runId);
    // Whatever the task started and left running (#1411) — same single terminal hook, which an
    // idle-closed park also reaches (its session is gone even though the status stays `waiting`).
    const settledRun = this.store.getRun(runId);
    this.reapLeftoverProcesses([runId], LEFTOVER_SETTLE_GRACE_MS, settledRun && isIdleParked(settledRun)
      ? 'still running after the session closed on inactivity'
      : 'still running after the task settled');
    // Last, so the Continue starts from exactly the state a Continue posted just after the drop would.
    if (queuedContinue) {
      const resumed = this.continueRun(runId, queuedContinue.opts, queuedContinue.deferForCapacity);
      if (!resumed.ok) {
        this.store.appendEvent(runId, { type: 'lifecycle', message: `continue could not start — ${resumed.error}` });
      }
    }
    // After `scheduleAutoResumeIfLimited`: a run parked for its usage window keeps that schedule.
    this.redeliverDeferred(runId, stoppedBy ?? (this.autoResumeTimers.has(runId) ? 'the task is waiting for its usage limit to reset' : undefined));
  }

  /**
   * A drop that ends the run on purpose — cancel, an accepted review, Finish, a memory-limit pause
   * — must not be undone by a message deferred in its teardown window (`redeliverDeferred`).
   * Undefined for an ordinary settle, which the message resumes.
   */
  private deferredStopReason(runId: string, state: ActiveRun | undefined, acceptReview: boolean, queuedContinue: boolean): string | undefined {
    if (state?.cancelled) return 'the run was cancelled';
    if (acceptReview) return 'the review was accepted';
    // A Continue taken in the same window supersedes a Finish, and its session flushes the buffer.
    if ((state?.finishRequested || state?.finishedAtWait) && !queuedContinue) return 'the task was finished';
    if (this.memoryPausing.has(runId)) return 'the task was paused for exceeding the memory limit';
    return undefined;
  }

  /**
   * Messages `deferMessage` accepted for a session that never opened again: the run settled
   * instead. Delivered the way the cockpit would have — stacked onto a re-queued prompt, else as
   * a Continue — so an accepted message is never silently lost (telemetry 1408d7cb). A `stoppedBy`
   * reason (the run was ended on purpose) or a message over the route's bounds is reported
   * undelivered instead.
   */
  private redeliverDeferred(runId: string, stoppedBy?: string): void {
    // A continuation already owns the run: its session's open flushes the buffer.
    if (this.active.has(runId) || this.starting.has(runId)) return;
    const pending = this.deferredMessages.get(runId);
    const fromUser = this.deferredFromUser.has(runId);
    this.setDeferred(runId, undefined);
    if (!pending?.length) return;
    const undelivered = (reason: string, count = pending.length): void => {
      this.store.appendEvent(runId, {
        type: 'lifecycle',
        message: `${count === 1 ? 'a message' : `${count} messages`} sent while the session was closing could not be delivered — ${reason}`,
      });
    };
    if (stoppedBy) return undelivered(stoppedBy);
    if (this.isQueued(runId)) {
      for (const content of pending) {
        const run = this.store.getRun(runId);
        const refusal = run ? queuedStackRefusal(this.dataDir, run, content) : 'the task is gone';
        if (refusal || !this.enqueueMessage(runId, content)) undelivered(refusal ?? 'the task already started', 1);
      }
      return;
    }
    const blocks = pending.flat();
    const text = pending.map(messageText).filter((t) => t.trim()).join('\n\n');
    const refusal = continuePromptRefusal(text, blocks);
    if (refusal) return undelivered(refusal);
    // Only engine messages (a child's report) resume like the other automatic paths: queued, unmarked.
    const resumed = this.continueRun(runId, { text, images: blocks.filter((b) => b.type !== 'text') }, !fromUser);
    if (!resumed.ok) undelivered(resumed.error ?? 'continue could not start');
  }

  /**
   * The one writer of `deferredMessages`. A marker file mirrors how many are held, so a restart —
   * which loses the buffer itself — can still say so on the run (`noteDeferredLostInRestart`).
   */
  private setDeferred(runId: string, pending: PastedContent[][] | undefined): void {
    const marker = join(this.dataDir, 'runs', `${runId}${DEFERRED_MARKER_SUFFIX}`);
    if (pending?.length) {
      this.deferredMessages.set(runId, pending);
      try {
        mkdirSync(dirname(marker), { recursive: true });
        writeFileSync(marker, String(pending.length));
      } catch {
        // Best effort: the marker only explains a loss, it never decides a delivery.
      }
      return;
    }
    this.deferredFromUser.delete(runId);
    if (!this.deferredMessages.delete(runId)) return;
    try {
      rmSync(marker, { force: true });
    } catch {
      // Best effort, like the write: a stale marker costs one spurious note after a restart.
    }
  }

  /** Startup: messages a previous process held for a session that never reopened are gone. */
  private noteDeferredLostInRestart(): void {
    let names: string[];
    try {
      names = readdirSync(join(this.dataDir, 'runs')).filter((name) => name.endsWith(DEFERRED_MARKER_SUFFIX));
    } catch {
      return;
    }
    for (const name of names) {
      const runId = name.slice(0, -DEFERRED_MARKER_SUFFIX.length);
      const path = join(this.dataDir, 'runs', name);
      let count = 1;
      try {
        count = Math.max(1, Number.parseInt(readFileSync(path, 'utf8'), 10) || 1);
      } catch {
        // Unreadable: still one lost message at least.
      }
      if (this.store.getRun(runId)) {
        this.store.appendEvent(runId, {
          type: 'lifecycle',
          message: `${count === 1 ? 'a message' : `${count} messages`} sent while the session was closing could not be delivered — cezar restarted; send it again`,
        });
      }
      try {
        rmSync(path, { force: true });
      } catch {
        // A read-only data dir must not fail recovery; the note repeats on the next boot at worst.
      }
    }
  }

  /**
   * Is this run without a session, and not owned by one again (a Continue inside the grace)? An
   * idle-closed park counts: its session is gone, so the dev servers and browsers it left are
   * stopped like a settled run's. A live session — a `waiting` turn end, a parked
   * `CEZ:MONITORING` — keeps them until it closes.
   */
  private runSettled(runId: string): boolean {
    const run = this.store.getRun(runId);
    return !!run && !this.active.has(runId) && !this.starting.has(runId) && (isTerminalStatus(run.status) || isIdleParked(run));
  }

  /**
   * Recover owned processes carrying this store's run ids before any of its sessions start.
   * Every project inherits the process's verified restart handoff (`restartHandoff`).
   */
  private async stopPreviousProcessSessions(liveIds: Set<string>, predecessor?: RestartPredecessor): Promise<void> {
    if (!taskProcessReapEnabled()) return;
    const ids = new Set(this.store.listRuns().map((r) => r.id));
    if (ids.size === 0) return;
    const reaped = await reapTaskProcesses({
      match: (id) => ids.has(id),
      stillSettled: (id) => !this.active.has(id),
      ownership: { predecessor, legacyTaskIds: liveIds },
    }).catch(() => []);
    for (const runId of ids) {
      const mine = reaped.filter((p) => p.taskId === runId);
      if (mine.length === 0) continue;
      this.store.appendEvent(runId, {
        type: 'lifecycle',
        message: liveIds.has(runId)
          ? `stopped ${describeReaped(mine)} — left running by the previous cezar process; stopped before resuming so two sessions never share the worktree`
          : `stopped ${describeReaped(mine)} — left running by a task that was not running (found at startup)`,
      });
    }
  }

  /**
   * A resumed or Continued tree that lost `node_modules` (slimmed, rematerialized) gets it back
   * from cezar's dependency cache (worktree-deps.ts); never overwrites, never throws.
   */
  private async restoreWorktreeDeps(runId: string, worktreePath: string | undefined): Promise<void> {
    if (!worktreePath || !existsSync(worktreePath)) return;
    const prHead = !!this.store.getRun(runId)?.prHead;
    const deps = await cloneWorktreeDeps(worktreePath, prHead ? { allowInstall: false } : {}).catch(() => undefined);
    if (deps?.status === 'cloned') this.store.appendEvent(runId, { type: 'lifecycle', message: depsCloneNote(deps) });
  }

  /**
   * Stop every process still carrying one of these runs' `CEZ_TASK_ID` (#1411) after `graceMs`,
   * skipping any run that became live again, and note what was stopped on the run.
   * Fire-and-forget: never delays or throws into the lifecycle.
   */
  private reapLeftoverProcesses(runIds: string[], graceMs: number, reason: string): void {
    if (!taskProcessReapEnabled() || runIds.length === 0) return;
    const ids = new Set(runIds);
    const timer = setTimeout(() => {
      void reapTaskProcesses({ match: (id) => ids.has(id), stillSettled: (id) => this.runSettled(id), withCwd: true })
        .then((reaped) => {
          for (const runId of ids) this.noteStoppedProcesses(runId, reaped.filter((p) => p.taskId === runId), reason);
        })
        .catch(() => undefined);
    }, graceMs);
    timer.unref?.();
  }

  /** Note what was stopped on the run and keep it for the next turn (`takeStoppedProcessesNote`). */
  private noteStoppedProcesses(runId: string, stopped: TaskProcess[], reason: string): void {
    if (stopped.length === 0 || this.disposed || !this.store.getRun(runId)) return;
    this.store.appendEvent(runId, { type: 'lifecycle', message: `stopped ${describeReaped(stopped)} — ${reason}` });
    const previous = this.store.getRun(runId)?.stoppedProcesses?.processes ?? [];
    this.store.updateRun(runId, {
      stoppedProcesses: { at: new Date().toISOString(), processes: mergeStoppedProcesses(previous, stopped) },
    });
  }

  /** The note telling the next turn what was stopped while it rested; clears the record. */
  private takeStoppedProcessesNote(runId: string): string | undefined {
    const stopped = this.store.getRun(runId)?.stoppedProcesses;
    if (!stopped) return undefined;
    this.store.updateRun(runId, { stoppedProcesses: undefined });
    return stoppedProcessesNote(stopped.processes);
  }

  /** The rest a live session is in with no turn running, or `undefined` when a turn may run. */
  private idleStopKind(run: RunRecord): IdleStopKind | undefined {
    const state = this.active.get(run.id);
    if (!state || state.cancelled || this.starting.has(run.id) || isIdleParked(run)) return undefined;
    if (run.status === 'waiting') return 'waiting';
    if (run.status === 'running' && run.activity === 'monitoring') return 'monitoring';
    return undefined;
  }

  /**
   * Arm the idle stop for a live session that rests with no turn running (a `waiting` turn end or
   * a `CEZ:MONITORING` park); any other state clears it. Called on every run write, so a timer
   * exists only while such a run does.
   */
  private armIdleProcessStop(run: RunRecord): void {
    const kind = taskProcessReapEnabled() && !this.disposed ? this.idleStopKind(run) : undefined;
    const current = this.idleStops.get(run.id);
    if (current && current.kind === kind) return;
    this.clearIdleProcessStop(run.id);
    if (!kind) return;
    const entry: { kind: IdleStopKind; timer?: NodeJS.Timeout; done?: true } = { kind };
    this.idleStops.set(run.id, entry);
    this.startIdleTimer(run.id, entry);
  }

  private startIdleTimer(runId: string, entry: { kind: IdleStopKind; timer?: NodeJS.Timeout; done?: true }): void {
    delete entry.done;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      entry.done = true;
      void this.stopIdleProcesses(runId, entry.kind).catch(() => undefined);
    }, this.idleProcessStopMs[entry.kind]);
    entry.timer.unref?.();
  }

  private clearIdleProcessStop(runId: string): void {
    const entry = this.idleStops.get(runId);
    if (entry?.timer) clearTimeout(entry.timer);
    this.idleStops.delete(runId);
  }

  /** Still resting the same way, with no turn started since: re-asked right before every signal. */
  private stillIdle(runId: string, kind: IdleStopKind): boolean {
    const run = this.store.getRun(runId);
    return !!run && this.waiting.has(runId) && this.idleStopKind(run) === kind && this.idleStops.get(runId)?.kind === kind;
  }

  /** Stop the resting session's dev servers, watchers and browsers — never the session itself. */
  private async stopIdleProcesses(runId: string, kind: IdleStopKind): Promise<void> {
    if (!this.stillIdle(runId, kind)) return;
    const session = this.active.get(runId)?.session;
    const sessionPid = session?.open ? session.pid : undefined;
    let spared = false;
    const stopped = await reapTaskProcesses({
      match: (id) => id === runId,
      stillSettled: (id) => this.stillIdle(id, kind),
      select: async (owned, all, table) => {
        const picked = selectIdleLeftovers(owned, all, table, { sessionPid, orphans: kind === 'waiting' });
        if (picked.length === 0) return picked;
        // Never take down a server the cockpit's Preview or Design Mode is showing (PR #2657 review).
        const keep = await previewedProcesses(runId, all, table, { ports: this.previewedPorts(runId) });
        spared = picked.some((p) => keep.has(p.pid));
        return picked.filter((p) => !keep.has(p.pid));
      },
      withCwd: true,
    }).catch(() => [] as TaskProcess[]);
    // Re-armed, so the server stops one grace after the preview closes.
    const entry = this.idleStops.get(runId);
    if (spared && entry && !entry.timer && this.stillIdle(runId, kind)) this.startIdleTimer(runId, entry);
    this.noteStoppedProcesses(runId, stopped, kind === 'waiting'
      ? 'left running while the task waited on you; the agent is told on its next turn and restarts what it needs'
      : 'left running while the task was parked monitoring; the agent is told on its next turn and restarts what it needs');
  }

  // ---- task dispatch (spec 2026-09-10-dispatch) ----------------------------------------------

  /** Is dispatch on at all? One read, so the gate cannot drift between the sites below. */
  private dispatchEnabled(): boolean {
    return resolveCapabilities().dispatch;
  }

  /**
   * Can a task actually REACH the dispatch routes? The flag being on is not enough: `CEZ_API_URL`
   * is set by `serveCommand` only, so a headless `cezar run` has no cockpit to call (it does set
   * `CEZ_BIN`, for `cez handoff`).
   *
   * The gate for everything an agent is TOLD about dispatch (the prompt), as opposed to what the
   * engine does with a `dispatch` record it already has. A headless run that was taught the CLI
   * would take `cez task create`'s refusal as its instruction — "stop and report that dispatch is
   * unavailable" — and abandon work it could have done itself. Same reason
   * `availablePromptTemplates` hides the dispatching template when the capability is off: a
   * capability an agent cannot use must not be described to it.
   */
  /**
   * May a backend permission prompt park this run for a human (#2042)? Only an attended run with a
   * cockpit to answer in: a native ask parks mid-turn with no nudge and no idle timer, so for an
   * autonomous run or a headless `cezar run` (no `CEZ_API_URL`) that park would have no exit.
   */
  private canAskPermission(state: ActiveRun): boolean {
    return !state.autonomous && !state.cancelled && Boolean(process.env.CEZ_API_URL);
  }

  private dispatchReachable(): boolean {
    return this.dispatchEnabled() && Boolean(process.env.CEZ_API_URL);
  }

  /**
   * THE gate for everything that needs a `dispatch` record: answers `undefined` when the feature
   * is off (`CEZ_DISPATCH=0`) or when this run has neither dispatched nor been dispatched.
   * Re-read from the store on every call rather than cached: the stored object is written DURING
   * a turn (a report, a pending report from a settled child, the over-budget flag).
   */
  private dispatchOf(runId: string): RunDispatch | undefined {
    if (!this.dispatchEnabled()) return undefined;
    return this.store.getRun(runId)?.dispatch;
  }

  /** Persist a patch onto the run's `dispatch`, off the CURRENT record. */
  private updateDispatch(runId: string, patch: (dispatch: RunDispatch) => RunDispatch): void {
    const dispatch = this.store.getRun(runId)?.dispatch;
    if (!dispatch) return;
    this.store.updateRun(runId, { dispatch: patch(dispatch) });
  }

  /** #2382: saved launch decisions fence descendants too. Legacy automation roots with no intent
   * fail closed: today's editable automation definition cannot prove yesterday's permission. */
  private dispatchAuthorized(runId: string): boolean {
    const run = this.store.getRun(runId);
    if (!run) return false;
    const root = run.dispatch?.rootRunId ? this.store.getRun(run.dispatch.rootRunId) : undefined;
    // A retained legacy child cannot prove its grant after its root disappeared. Reports survive.
    if (run.dispatch?.parentRunId && !root && run.dispatchAuthorized === undefined) return false;
    return [run, ...(root && root.id !== run.id ? [root] : [])].every((record) =>
      record.dispatchAuthorized ?? (!(record.automation || record.automationTrigger || record.automationTracker) || record.dispatch?.intent !== undefined));
  }

  /** The HTTP route also checks this before resolving tags, which can update the registry. */
  dispatchAuthorizationRefusal(runId: string): string | undefined {
    if (!this.dispatchAuthorized(runId)) {
      return 'dispatch is disabled for this automation run — its launch did not authorize cezar child creation.';
    }
  }

  private dispatchExtraPrompt<T extends { globalBlock: string | undefined; rest: string | undefined; combined: string | undefined }>(runId: string, parts: T): T {
    // Old children stored the standard dispatch instructions inside their extra prompt.
    if (this.dispatchAuthorized(runId)) return parts;
    const strip = (value: string | undefined) => value?.replace(DISPATCH_PROMPT, '');
    return { ...parts, globalBlock: strip(parts.globalBlock), rest: strip(parts.rest), combined: strip(parts.combined) };
  }

  /**
   * Resolve what a session needs before it opens: the dispatch prompt (with the review addendum
   * for a review child). Called from BOTH `ActiveRun` construction sites.
   *
   * Gated on `dispatchReachable`, not on the flag alone — a headless run with no cockpit behind it
   * gets no dispatch prompt and behaves exactly as it did before this feature existed.
   */
  private prepareDispatchSession(runId: string, state: ActiveRun): void {
    const dispatch = this.store.getRun(runId)?.dispatch;
    if (!this.dispatchAuthorized(runId)) {
      // An existing child still owes its report, even when child creation is denied.
      if (dispatch?.parentRunId) {
        state.dispatchPrompt = [
          'Report your assignment before finishing with node "$CEZ_BIN" task report --status done|partial|failed|blocked --result "<result>" --evidence "<evidence>".',
          'Read brief.md and your order in "$CEZ_TREE_DIR".',
          ...(dispatch.kind === 'review' ? [REVIEW_PROMPT] : []),
        ].join('\n\n');
      }
      return;
    }
    // A child keeps its reporting instructions even if transport disappears before it starts.
    if (!dispatch?.parentRunId && !this.dispatchReachable()) return;
    // The intent block belongs to the ROOT the user started; a child reads its order instead.
    state.dispatchPrompt = composeDispatchPrompt(dispatch?.kind, dispatch?.parentRunId ? undefined : dispatch?.intent);
  }

  /**
   * The automations twin of `prepareDispatchSession` (spec 2026-09-13-automations-from-prompt):
   * the short prompt part that lets a task recognise "whenever a PR is opened, do X" as an
   * automation and create one with `cez automation`. Gated on `automationsReachable` — the flag
   * AND the transport — so a headless run, or a cockpit with `CEZ_AUTOMATIONS` unset, composes
   * nothing and behaves exactly as it did before the feature existed.
   */
  private prepareAutomationsSession(state: ActiveRun): void {
    state.automationsPrompt = automationsReachable() ? AUTOMATIONS_PROMPT : undefined;
  }

  /**
   * The artifacts directory for this owner (spec 2026-10-22-html-artifacts-and-impact): created,
   * and watched while live. Called from BOTH `ActiveRun` construction sites; never throws.
   */
  private prepareArtifactsSession(runId: string, state: ActiveRun): void {
    const dir = artifactsDir(this.dataDir, runId);
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      return; // a read-only data dir: no artifacts, the run itself is unaffected
    }
    state.artifactsWatch?.close();
    state.artifactsWatch = watchArtifacts(dir, () => void this.rescanArtifacts(runId));
  }

  /** Last published listing per run, so an unchanged rescan stays silent on the SSE bus. */
  private readonly artifactSignatures = new Map<string, string>();

  /**
   * Rescan a run's artifacts and publish the listing when it changed. The ONE helper both
   * turn-end handlers, the watcher and the terminal transition call (spec Q2). `render` (turn
   * ends and the terminal transition, never the watcher, which fires mid-write) first runs the
   * impact backstop: a `review.json` newer than its `impact.html` is rendered here.
   */
  async rescanArtifacts(runId: string, options: { render?: boolean } = {}): Promise<void> {
    const dir = artifactsDir(this.dataDir, runId);
    if (options.render) await backstopRender(dir);
    const listing = await scanArtifacts(dir);
    const signature = JSON.stringify(listing);
    const previous = this.artifactSignatures.get(runId) ?? JSON.stringify({ artifacts: [], truncated: false });
    if (signature === previous) return;
    this.artifactSignatures.set(runId, signature);
    this.store.publishArtifacts(runId, listing);
  }

  /**
   * The reports a parent's children left while it had no session. Returned as the block for the
   * opening prompt, and cleared in the same breath — a flush that did not clear would re-deliver
   * every report on every later session.
   */
  private flushPendingReports(runId: string): string | undefined {
    const dispatch = this.dispatchOf(runId);
    const pending = dispatch?.pendingReports;
    if (!dispatch || !pending?.length) return undefined;
    const { pendingReports: _flushed, ...rest } = dispatch;
    this.store.updateRun(runId, { dispatch: rest });
    return pendingReportsBlock(pending);
  }

  /** Drop the one pending entry a LIVE delivery has just accepted (matched on run AND instant). */
  private ackPendingReport(runId: string, fromRunId: string, at: string): void {
    const dispatch = this.store.getRun(runId)?.dispatch;
    const pending = dispatch?.pendingReports;
    if (!dispatch || !pending?.length) return;
    const kept = pending.filter((entry) => entry.fromRunId !== fromRunId || entry.at !== at);
    if (kept.length === pending.length) return;
    const { pendingReports: _acked, ...rest } = dispatch;
    this.store.updateRun(runId, { dispatch: kept.length ? { ...rest, pendingReports: kept } : rest });
  }

  /**
   * One finished turn, for BOTH turn-end handlers. The caller keeps the park decision; this
   * returns the facts it needs: whether this turn dispatched children (park as their monitor),
   * whether the budget brake fired (park `waiting`), and whether the run's own inbox was handed
   * back into the session (working again, do not park).
   */
  private handleDispatchTurn(
    runId: string,
    turnText: string,
    ctx: { state: ActiveRun; stepId: string; done: boolean },
  ): DispatchTurnResult {
    const idle: DispatchTurnResult = { hasDispatch: false, dispatched: false, overBudget: false, rePrompted: false };
    const dispatch = this.dispatchOf(runId);
    const dispatched = Boolean(ctx.state.dispatchedThisTurn);
    ctx.state.dispatchedThisTurn = false;
    if (!dispatch) return idle;
    if (ctx.done) return { hasDispatch: true, dispatched: false, overBudget: false, rePrompted: false };
    const note = (message: string, tone?: 'danger') =>
      this.store.appendEvent(runId, { type: 'note', stepId: ctx.stepId, message, ...(tone ? { tone } : {}) });
    const overBudget = this.enforceDispatchBudget(runId, note);
    const rePrompted = !dispatched && !overBudget && this.deliverOwnInbox(runId, ctx.state, ctx.stepId, turnText);
    // The filesystem channel's SIGNAL: this turn may have written into a sibling's or the root's
    // inbox. Wake every parked recipient now — the writer's turn end is the one moment cezar
    // knows something may have changed on disk without watching it.
    this.notifyTreeInboxes(dispatch.rootRunId, runId);
    return { hasDispatch: true, dispatched, overBudget, rePrompted };
  }

  /**
   * A task's OWN inbox at its own turn end: what its parent or a sibling wrote while it was
   * working. Delivered into the still-open session so the run is working again, not parking —
   * a task that never parks still hears its parent within one turn. Not on a turn that asked: a
   * run parking on the Guard waits for the human, and a message must not stand in for the answer.
   *
   * The ask is read through `turnEndMarkerText` (#997), the same normalization `resolveAskTurn`
   * uses: this guard runs BEFORE the ask is resolved, and a delivery sets `rePrompted` — which
   * auto-continues the turn and suppresses the ask card entirely. Reading the raw text here
   * would let a question with a trailing `CEZ:PR=` line be answered by a sibling's message
   * instead of by the human, which is exactly what this guard exists to prevent.
   */
  private deliverOwnInbox(runId: string, state: ActiveRun, stepId: string, turnText: string): boolean {
    if (!state.autonomous || state.cancelled || !state.session?.open) return false;
    if (turnAskCard(turnEndMarkerText(turnText)) !== null) return false;
    // Same budget split as `tryAutonomousNudge` (spec 2026-09-10-dispatch, A15): while the run
    // supervises progressing children a re-prompt spends the supervised ceiling, not the
    // unattended one.
    const supervising = this.supervisedChildCount(runId) > 0;
    if (!this.hasContinueBudget(state, supervising)) return false;
    const digest = this.flushInbox(runId);
    if (!digest || !state.session.sendMessage([{ type: 'text', text: digest }])) return false;
    this.store.appendEvent(runId, {
      type: 'note',
      stepId,
      message: `tree inbox digest delivered into the session at turn end (${this.spendContinue(state, supervising)})`,
    });
    return true;
  }

  /** What arrived in this run's inbox since it last looked, as the opening-prompt block; the
   *  watermark moves in the same breath. Paths only: the agent reads the files itself. */
  private flushInbox(runId: string): string | undefined {
    const dispatch = this.dispatchOf(runId);
    if (!dispatch) return undefined;
    const recipient = inboxName(runId, dispatch.rootRunId);
    const items = listInbox(this.dataDir, dispatch.rootRunId, recipient, dispatch.inboxSeenAt);
    if (items.length === 0) return undefined;
    this.updateDispatch(runId, (current) => ({ ...current, inboxSeenAt: new Date().toISOString() }));
    return inboxDigest(items, taskPaths(this.dataDir, dispatch.rootRunId, runId).inbox);
  }

  /**
   * Wake every PARKED task of a tree whose inbox holds files newer than its watermark. Only a run
   * parked as a monitor is woken live. A run parked `waiting` (on the Guard, on its budget) stays
   * parked: the digest reaches it when its session next opens, and a notice must never answer a
   * question on the human's behalf. The writer itself is skipped — its own turn just ended.
   */
  private notifyTreeInboxes(rootRunId: string, writerId: string): void {
    if (!this.dispatchEnabled()) return;
    for (const run of this.store.listRuns()) {
      if (run.id === writerId || run.dispatch?.rootRunId !== rootRunId) continue;
      if (run.status !== 'running' || run.activity !== 'monitoring') continue;
      const state = this.active.get(run.id);
      if (!state?.session?.open) continue;
      const recipient = inboxName(run.id, rootRunId);
      const items = listInbox(this.dataDir, rootRunId, recipient, run.dispatch.inboxSeenAt);
      if (items.length === 0) continue;
      const digest = inboxDigest(items, taskPaths(this.dataDir, rootRunId, run.id).inbox);
      if (!digest || !this.deliverMessage(run.id, [{ type: 'text', text: digest }], false)) continue;
      this.updateDispatch(run.id, (current) => ({ ...current, inboxSeenAt: new Date().toISOString() }));
      this.store.appendEvent(run.id, {
        type: 'note',
        message: `${items.length} new tree inbox message${items.length === 1 ? '' : 's'} — delivered into the session`,
      });
      appendLedger(this.dataDir, rootRunId, { type: 'inbox-notice', runId: run.id, files: items.map((item) => item.name) });
    }
  }

  /**
   * Surface a `CEZ:ASK` as the ask card (#473) and, for a dispatched run, persist it as the pending
   * question: a restart-forced settle reports it `blocked` instead of `done`. Cleared by
   * `deliverMessage` when an answer reaches the session. A child parked on the Guard is told to its
   * parent through the inbox — the parent cannot answer for the human, but it can re-plan.
   *
   * A card may carry up to `ASK_MAX_QUESTIONS` questions, but the RECORD carries at most
   * `PENDING_ASK_MAX_QUESTIONS` of their texts plus a count of the rest: that field is read back
   * by an all-or-nothing index parser, and an over-long list in a newly written `runs.json` would
   * cost an older cezar its entire project index. The inbox message below is a markdown file under
   * no schema, so the parent still reads every question.
   */
  private recordAsk(runId: string, sink: UiEventSink, ask: AskRequest): WebhookAttentionRequest {
    const requestId = emitAskRequested(sink, ask);
    const attention = this.recordAttention(requestId, ask.questions);
    // The Questions inbox's copy (spec 2026-11-17-questions-inbox); a newer card replaces older ones.
    this.store.recordTaskAsk(runId, {
      requestId,
      askedAt: attention.askedAt,
      ...(ask.id ? { cardId: ask.id } : {}),
      ...(ask.about ? { about: ask.about } : {}),
      ...(ask.assets ? { assets: ask.assets } : {}),
      ...(ask.preview ? { preview: ask.preview } : {}),
      questions: ask.questions.map((question) => ({
        ...(question.id ? { id: question.id } : {}),
        header: question.header,
        question: question.question,
        ...(question.multiSelect ? { multiSelect: true } : {}),
        ...(question.asset ? { asset: question.asset } : {}),
        options: question.options.map((option) => ({
          label: option.label,
          ...(option.description ? { description: option.description } : {}),
          ...(option.view ? { view: option.view } : {}),
        })),
      })),
    });
    const dispatch = this.dispatchOf(runId);
    if (!dispatch) return attention;
    const questions = ask.questions.map((question) => question.question.slice(0, 400));
    const recorded = questions.slice(0, PENDING_ASK_MAX_QUESTIONS);
    const omittedQuestions = questions.length - recorded.length;
    this.updateDispatch(runId, (current) => ({
      ...current,
      pendingAsk: {
        requestId,
        questions: recorded,
        ...(omittedQuestions > 0 ? { omittedQuestions } : {}),
        askedAt: attention.askedAt,
      },
    }));
    if (!dispatch.parentRunId) return attention;
    const run = this.store.getRun(runId);
    try {
      writeInboxMessage(this.dataDir, dispatch.rootRunId, inboxName(dispatch.parentRunId, dispatch.rootRunId), {
        from: runId,
        subject: `Blocked on a Guard question — ${run?.title ?? runId}`,
        body: [
          `Your task "${run?.title ?? runId}" (${runId}) has parked on a question only the human can answer:`,
          ...questions.map((question) => `- ${question}`),
          '',
          "It holds one of your children-in-flight slots until it is answered in the cockpit. You cannot answer on the human's behalf; you can re-plan around it, wait, or raise the decision yourself with CEZ:ASK if your own work depends on it.",
        ].join('\n'),
      });
      appendLedger(this.dataDir, dispatch.rootRunId, { type: 'guard-ask', runId, parentRunId: dispatch.parentRunId, questions });
      this.notifyTreeInboxes(dispatch.rootRunId, runId);
    } catch {
      // best effort
    }
    return attention;
  }

  /**
   * A task turn ended (Questions inbox spec), in BOTH turn-end handlers: `CEZ:ASK-CLOSE` lines
   * withdraw the agent's own cards, and an earlier question still open without an answer is
   * flagged "may be out of date" — `new-commits` when HEAD moved since it was asked, else
   * `task-moved-on`. A compaction boundary is not a turn of its own, so it flags nothing.
   */
  private reviewTaskAsksAtTurnEnd(runId: string, state: ActiveRun, turnText: string, compacted: boolean): void {
    const at = new Date().toISOString();
    for (const marker of parseAskCloseMarkers(turnText)) {
      const named = new Set(asksNamedBy(this.store.getRun(runId)?.asks, marker).map((ask) => ask.requestId));
      if (named.size === 0) continue;
      this.store.closeTaskAsks(runId, (ask) => named.has(ask.requestId), { reason: 'retracted', at, ...(marker.reason ? { detail: marker.reason } : {}) });
    }
    if (compacted) return;
    const pending = openTaskAsks(this.store.getRun(runId)?.asks).filter((ask) => !ask.stale);
    for (const ask of pending) {
      void hasCommitsSince(state.cwd, ask.askedAt).then((moved) => {
        this.store.flagTaskAsks(runId, (open) => open.requestId === ask.requestId, moved
          ? { why: 'new-commits', detail: 'the task committed since it asked', since: at }
          : { why: 'task-moved-on', detail: 'the task had another turn without an answer', since: at });
      });
    }
  }

  /**
   * A user message reached the run (Questions inbox spec): sent from an ask card it answers that
   * card; typed in the composer it closes nothing and flags every open card `replied-in-chat`.
   * Public for the Continue route, which delivers through `continueRun`.
   */
  noteAskReply(runId: string, text: string, askRequestId?: string): void {
    const at = new Date().toISOString();
    if (isRereviewContinue(text)) {
      const cardId = rereviewCardIdFromText(text);
      this.store.parkTaskAsks(runId, (ask) =>
        cardId !== undefined && (ask.cardId === cardId || ask.requestId === cardId));
      return;
    }
    if (askRequestId) {
      const answer = text.trim();
      this.store.closeTaskAsks(runId, (ask) => ask.requestId === askRequestId, { reason: 'answered', at, ...(answer ? { answer } : {}) });
      return;
    }
    this.store.flagTaskAsks(runId, () => true, { why: 'replied-in-chat', detail: 'you replied in the chat after it was asked', since: at });
  }

  /**
   * Dismiss a task's question from the inbox (spec § Telling the agent on dismiss). Parked on that
   * question with its session open: the agent is told, which wakes it for one turn. Its session
   * closed (idle or awaiting an answer): the note waits for the next Continue. Otherwise the
   * question just closes.
   */
  dismissAsk(runId: string, requestId: string, options: { holdNote?: boolean } = {}): { ok: true; delivered: 'session' | 'next-continue' | 'none' } | { ok: false; status: 404 | 409; error: string } {
    const run = this.store.getRun(runId);
    const ask = run?.asks?.find((candidate) => candidate.requestId === requestId);
    if (!run || !ask) return { ok: false, status: 404, error: 'question not found' };
    if (ask.closed) return { ok: false, status: 409, error: QUESTION_ALREADY_CLOSED };
    const sessionClosed = isIdleParked(run) || run.awaitingAnswerSince !== undefined;
    const parkedOnIt = run.status === 'waiting' && run.attentionRequest?.requestId === requestId;
    this.store.closeTaskAsks(runId, (candidate) => candidate.requestId === requestId, { reason: 'dismissed', at: new Date().toISOString() });
    const note = askSkippedMessage(ask);
    if (parkedOnIt && !sessionClosed && !options.holdNote && this.deliverMessage(runId, [{ type: 'text', text: note }], false)) {
      this.store.appendEvent(runId, { type: 'note', message: 'question skipped in the Questions inbox — the agent was told' });
      return { ok: true, delivered: 'session' };
    }
    // Closed sessions and parked agents that could not receive the note hear it on Continue.
    if (sessionClosed || parkedOnIt) {
      this.store.pushAskNote(runId, note);
      return { ok: true, delivered: 'next-continue' };
    }
    return { ok: true, delivered: 'none' };
  }

  /** Snapshot all attention sources; only explicit CEZ:ASK carries dispatch Guard semantics. */
  private recordAttention(requestId: string, input: readonly { question: string; options?: readonly { label: string; description?: string }[] }[]): WebhookAttentionRequest {
    const attention: WebhookAttentionRequest = {
      requestId, askedAt: new Date().toISOString(),
      questions: input.slice(0, 20).map(q => ({
        question: q.question.slice(0, 2000),
        ...(q.options ? { options: q.options.slice(0, 10).map(o => ({ label: o.label.slice(0, ASK_OPTION_LABEL_MAX), ...(o.description ? { description: o.description.slice(0, 500) } : {}) })) } : {}),
      })),
    };
    return attention;
  }

  /** The answer arrived (any message delivered into the session): the question is no longer pending. */
  private clearPendingAsk(runId: string): void {
    if (!this.dispatchOf(runId)?.pendingAsk) return;
    this.updateDispatch(runId, ({ pendingAsk: _answered, ...rest }) => rest);
  }

  /**
   * The turn-end budget brake: a dispatched run that has spent its ceiling stops running itself.
   * The caller then skips the autonomous nudge, clears the monitoring wake timer and parks
   * `waiting`. The note fires ONCE (guarded by the persisted flag) while the brake keeps answering.
   */
  private enforceDispatchBudget(runId: string, note: (message: string, tone?: 'danger') => void): boolean {
    const run = this.store.getRun(runId);
    const dispatch = run?.dispatch;
    const budget = dispatch?.budgetUsd;
    if (!run || !dispatch || budget === undefined) return false;
    const spent = run.costUsd ?? 0;
    if (spent < budget) return false;
    if (!dispatch.overBudget) {
      this.updateDispatch(runId, (current) => ({ ...current, overBudget: true }));
      note(
        `budget spent — ${usd(spent)} of ${usd(budget)}. The run parks for you instead of continuing on its own; send a message to take it further.`,
        'danger',
      );
    }
    return true;
  }

  /**
   * `POST /runs/:id/dispatch` — create ONE child of `parentId` (spec 2026-09-10-dispatch), usually
   * called by the parent's own agent through `cez task create`.
   *
   * Every refusal is a transcript note on the parent and NO state change — the caller gets the
   * reason back as the route's 409 body. A parent that had no `dispatch` record becomes a root the
   * first time it dispatches: its tree directory is created and its brief written from its own
   * task text. The child forks its worktree off the parent's branch, inherits runner and model
   * unless the order names others (a model only on the runner it was picked for), gets a budget
   * carved out of the parent's, and always runs autonomously — a child parked at `waiting` after
   * every turn would need a human per rung.
   */
  dispatch(
    parentId: string,
    input: DispatchInput,
    /** Internal only (graph nodes — never the route): run the child as this workflow instead of
     *  the single synthetic step an agent's order gets. */
    opts: {
      workflow?: WorkflowDef;
      /** Live read of the automation store (#1980): an agent's own dispatch under a tree its
       *  automation launched is refused while that automation is paused. Graph nodes are exempt. */
      automationPaused?: (automationId: string) => boolean;
      /** A graph node's dispatch runs between agent turns, so it must not mark the next turn as
       *  "dispatched" and park it as a monitor (#2289). Graph nodes are also exempt from the
       *  Dispatch-off authorization guard (#2382), like workflow/fork nodes. */
      fromNode?: boolean;
      /** The child's task tags, resolved by the route from `input.tags` (spec 2026-11-23-task-tags).
       *  Never the parent's: a child gets tags only through `--tag` (D13). */
      tags?: RunRecord['tags'];
    } = {},
  ): { id: string; branch?: string } | { refused: string } {
    if (!this.dispatchEnabled()) return { refused: 'dispatch is disabled on this cockpit (CEZ_DISPATCH=0) — the operator turned it off. Do not substitute sub-agents or do the delegated work yourself: stop and report that dispatch is disabled.' };
    const parent = this.store.getRun(parentId);
    if (!parent) return { refused: `no such run: ${parentId}` };
    if (!opts.workflow && !opts.fromNode) {
      const refused = this.dispatchAuthorizationRefusal(parentId);
      if (refused) return { refused };
    }
    if (isTerminalStatus(parent.status)) return { refused: `run ${parentId} has already settled (${parent.status})` };
    const note = (message: string, tone?: 'danger') =>
      this.store.appendEvent(parentId, { type: 'note', stepId: this.active.get(parentId)?.currentStepId, message, ...(tone ? { tone } : {}) });

    const publish = (value: string) => this.store.redactRunText(parentId, value);
    const credentialRefusal = dispatchCredentialRefusal(input, this.store.publicationForRun(parentId));
    if (credentialRefusal) {
      note(credentialRefusal, 'danger');
      return { refused: credentialRefusal };
    }

    const runs = this.store.listRuns();
    const held = !opts.workflow && opts.automationPaused ? pausedAutomationHold(runs, parent, opts.automationPaused) : undefined;
    if (held) {
      note(`dispatch refused — ${held}`, 'danger');
      return { refused: held };
    }
    // The user's limits, when the root was started with the composer's Dispatch toggle: they may
    // only tighten the engine's own caps, and the child defaults they name fill an order's gaps.
    const intent = runs.find((r) => r.id === (parent.dispatch?.rootRunId ?? parent.id))?.dispatch?.intent;
    // An explicit --model the child's runner cannot run would fail at its first turn (#1578).
    const orderedRunner = input.runner ?? intent?.runner ?? parent.runner ?? 'claude';
    if (input.model && modelConflictsWithRunner(input.model, orderedRunner)) {
      const refused = `model "${input.model}" does not belong to runner "${orderedRunner}" — pick a model of that runner or drop --model.`;
      note(`dispatch refused — ${refused}`, 'danger');
      return { refused };
    }
    const inFlightCap = Math.min(MAX_CHILDREN_IN_FLIGHT, intent?.inFlight ?? MAX_CHILDREN_IN_FLIGHT);
    const inFlight = inFlightChildren(runs, parentId).length;
    if (inFlight + 1 > inFlightCap) {
      const refused = `${inFlight} child run${inFlight === 1 ? '' : 's'} already in flight; the cap is ${inFlightCap} per task${intent?.inFlight !== undefined && intent.inFlight < MAX_CHILDREN_IN_FLIGHT ? ' (set by the user)' : ''}. Wait for reports, then dispatch again.`;
      note(`dispatch refused — ${refused}`, 'danger');
      return { refused };
    }
    if (intent?.maxSubtasks !== undefined) {
      const rootId = parent.dispatch?.rootRunId ?? parent.id;
      const total = runs.filter((r) => r.dispatch?.rootRunId === rootId && r.id !== rootId).length;
      if (total + 1 > intent.maxSubtasks) {
        const refused = `this tree already has ${total} subtask${total === 1 ? '' : 's'}; the user capped it at ${intent.maxSubtasks}. Finish with what exists and report.`;
        note(`dispatch refused — ${refused}`, 'danger');
        return { refused };
      }
    }

    // The parent becomes a root on its first dispatch; a dispatched parent keeps its tree.
    const rootRunId = parent.dispatch?.rootRunId ?? parent.id;
    if (!parent.dispatch) {
      this.store.updateRun(parentId, { dispatch: { rootRunId } });
      track('dispatch_tree_started', { label: 'agent' });
    }

    const budget = this.carveChildBudget(this.store.getRun(parentId) ?? parent, runs, input.max_cost ?? intent?.budgetUsd);
    if ('refused' in budget) {
      note(`dispatch refused — ${budget.refused}`, 'danger');
      return { refused: budget.refused };
    }

    // The parent supplied the order. The child can run on a different account
    // and may be persisted or sent to its provider before it has any context of its own.
    const order: DispatchInput = {
      ...input,
      objective: publish(input.objective),
      ...(input.title !== undefined ? { title: publish(input.title) } : {}),
      ...(input.scope !== undefined ? { scope: publish(input.scope) } : {}),
      ...(input.success_criteria !== undefined ? { success_criteria: publish(input.success_criteria) } : {}),
      ...(input.required_evidence !== undefined ? { required_evidence: publish(input.required_evidence) } : {}),
      ...(input.review_of ? { review_of: input.review_of.map(publish) } : {}),
      ...(input.allowed_tools ? { allowed_tools: input.allowed_tools.map(publish) } : {}),
    };
    const title = childTaskTitle(order);
    const workflow: WorkflowDef = {
      name: '(planned)',
      source: 'built-in',
      steps: [
        {
          id: 'task',
          name: title,
          prompt: '{{task}}',
          // The order's own tool list when it names one (#430: `allowedTools` is the only tool
          // seam a step has), else the run-wide default.
          ...(order.allowed_tools !== undefined ? { allowedTools: order.allowed_tools } : {}),
        },
      ],
    };
    const childRunner = input.runner ?? intent?.runner ?? parent.runner;
    // An inherited model only follows its own runner: a codex parent's `gpt-*` handed to a
    // `--runner claude` child fails at spawn (telemetry 43bdda11). Otherwise the child's runner picks.
    const sameRunner = (runner: RunnerId | undefined) => (runner ?? 'claude') === (childRunner ?? 'claude');
    const childModel = order.model
      ?? (intent?.model && sameRunner(intent.runner ?? parent.runner) ? intent.model : undefined)
      ?? (parent.model && sameRunner(parent.runner) ? parent.model : undefined);
    // Like the model: the parent's account only follows its own runner; `--account` overrides.
    const childAccount = input.account ?? (sameRunner(parent.runner) ? parent.agentProfile : undefined);
    const record = this.startRun(opts.workflow ?? workflow, {
      // The tree directory lines are composed against the id the run is ABOUT to get: `startRun`
      // mints it, so the envelope is finished below once it exists.
      task: childTaskEnvelope(order, { id: parentId, branch: parent.branch }, ['{{TREE_PATHS}}']),
      ...(parent.startedByManager ? { startedByManager: { id: parent.startedByManager.id, name: parent.startedByManager.name } } : {}),
      // Never the project's policy: that could move the child to an account outside the manager's list.
      ...(parent.fallbackPolicy?.source === 'manager'
        ? { inheritedFallbackPolicy: childFallbackPolicy(parent.fallbackPolicy, childRunner ?? 'claude', childModel) } : {}),
      ...(deferredBindingActive(parent, runs) ? { deferredBinding: parent.deferredBinding } : {}),
      runner: childRunner,
      ...(childModel ? { model: childModel } : {}),
      ...(childAccount ? { agentProfile: childAccount } : {}),
      ...(opts.tags && opts.tags.length > 0 ? { tags: opts.tags } : {}),
      autonomous: true,
      dispatchAuthorized: this.dispatchAuthorized(parentId),
      dispatch: {
        rootRunId,
        parentRunId: parentId,
        ...(input.kind && input.kind !== 'implement' ? { kind: input.kind } : {}),
        ...(order.review_of?.length ? { reviewOf: order.review_of } : {}),
        ...(input.kind !== 'review' && nonImplementingOrder(input) ? { verification: true as const } : {}),
        ...(budget.budgetUsd !== undefined ? { budgetUsd: budget.budgetUsd } : {}),
      },
    });
    // The task list shows the order's own title rather than the first line of the envelope, and
    // the child forks its worktree off the PARENT's branch: `execute()` prefers a recorded
    // `baseBranch` over the configured one, so seeding it is the whole of the change.
    this.store.updateRun(record.id, { title, ...(parent.branch ? { baseBranch: parent.branch } : {}) });
    const paths = taskPaths(this.dataDir, rootRunId, record.id);
    const task = (this.store.getRun(record.id)?.task ?? '').replace('{{TREE_PATHS}}', treeEnvelopeLines(paths).join('\n'));
    this.store.updateRun(record.id, { task });
    // `execute` reads the QUEUED job's input, not the record, so the finished envelope has to
    // reach both.
    const job = this.pendingJobs.get(record.id);
    if (job) job.input.task = task;
    try {
      writeBrief(this.dataDir, rootRunId, this.store.getRun(rootRunId)?.task ?? parent.task);
      writeOrder(this.dataDir, rootRunId, record.id, {
        title,
        kind: input.kind ?? 'implement',
        parentRunId: parentId,
        text: task,
      });
      seedNotes(this.dataDir, rootRunId, record.id, title);
    } catch {
      // written state, never required — a tree directory that cannot be written is a tree with no
      // file channel, not a refused dispatch
    }
    appendLedger(this.dataDir, rootRunId, {
      type: 'dispatch',
      runId: record.id,
      parentRunId: parentId,
      kind: input.kind ?? 'implement',
      title,
      ...(budget.budgetUsd !== undefined ? { budgetUsd: budget.budgetUsd } : {}),
    });
    const child = this.store.getRun(record.id) ?? record;
    note(`dispatched "${title}" (${input.kind ?? 'implement'}, ${record.id})${budget.budgetUsd !== undefined ? ` with ${usd(budget.budgetUsd)}` : ''}`);
    // This turn parks as a monitor for the child when it ends (see `handleDispatchTurn`).
    const state = this.active.get(parentId);
    if (state && !opts.fromNode) state.dispatchedThisTurn = true;
    return { id: child.id, ...(child.branch ? { branch: child.branch } : {}) };
  }

  /**
   * `POST /runs/:id/report` — a dispatched task records its own report (the `cez task report`
   * CLI). Last one wins. Delivered to the parent when the run SETTLES, not now: the run is still
   * working, and its parent hears from it once, with the branch and the cost attached.
   */
  recordReport(runId: string, report: DispatchReport): boolean {
    const run = this.store.getRun(runId);
    if (!run?.dispatch || !this.dispatchEnabled() || isTerminalStatus(run.status)) return false;
    this.updateDispatch(runId, (current) => ({ ...current, report }));
    this.store.appendEvent(runId, {
      type: 'note',
      stepId: this.active.get(runId)?.currentStepId,
      message: `report recorded — status ${report.status}${report.verdict ? `, verdict ${report.verdict}` : ''}`,
    });
    return true;
  }

  /**
   * Carve one child's ceiling out of what the parent has left. A parent with no ceiling of its
   * own carves nothing: the child inherits whatever cap it named, or none. A child that names no
   * cost under a capped parent gets the whole remainder — one child at a time, there is nobody
   * to share it with.
   */
  private carveChildBudget(
    parent: RunRecord,
    runs: readonly RunRecord[],
    maxCost: number | undefined,
  ): { budgetUsd: number | undefined } | { refused: string } {
    const remaining = remainingBudgetUsd(parent, childrenOf(runs, parent.id));
    if (remaining === undefined) return { budgetUsd: maxCost };
    if (remaining <= 0) {
      return {
        refused: `no budget left (${usd(parent.dispatch?.budgetUsd ?? 0)} allotted, ${usd(parent.costUsd ?? 0)} spent, the rest promised to children in flight). Report what has been achieved instead of shrinking the remaining work.`,
      };
    }
    if (maxCost !== undefined && maxCost > remaining) {
      return { refused: `the requested cap is ${usd(maxCost)} but only ${usd(remaining)} of the budget is left.` };
    }
    return { budgetUsd: maxCost ?? remaining };
  }

  /** Notify the parent after an explicit user action retires an unanswered child question. */
  notifyQuestionRetired(runId: string): void {
    this.reportSettledChildToParent(runId);
  }

  /**
   * A child settled — tell its parent. Nothing else fires this: there is no process-exit callback
   * and no sub-agent-completion event, so a parent parked on `monitoring` waiting for children
   * would sit there until a human typed something. Hung off `dropActive` (and off the paths that
   * never reach it: the queued cancel, the restart settle).
   *
   * The report is PERSISTED first and always, then delivered down a ladder of four rungs — an
   * open session, a still-queued prompt stack, the starting-up buffer, and finally a fresh
   * continuation for a parent that has already finished.
   */
  private reportSettledChildToParent(runId: string): void {
    try {
      const child = this.store.getRun(runId);
      const parentId = child?.dispatch?.parentRunId;
      if (!child || !parentId) return;
      if (!this.dispatchEnabled()) return;
      if (!isTerminalStatus(child.status)) return;
      // A closed session can leave an unanswered CEZ:ASK as terminal `failed` while the
      // question remains under the user's control (`awaitingAnswerSince`). That is a hold, not
      // an outcome: reporting it now would make the parent plan around work that may still be
      // resumed. The existing status transition that answers or explicitly retires the question
      // clears this field and reaches this hook again with the real outcome. A monitor handed
      // to the user carries the same marker but no pending question: its work is unfinished
      // and nobody is waiting on an answer the parent could pre-empt, so it reports.
      if (child.awaitingAnswerSince !== undefined && child.dispatch?.pendingAsk) return;
      // A fallback is choosing this child's successor: its outcome is not settled yet.
      if (this.fallbackPending.has(runId)) return;
      const parent = this.store.getRun(parentId);
      if (!parent?.dispatch) return;

      const { text, report } = this.childPublicationReport(child);
      const at = new Date().toISOString();
      this.updateDispatch(parentId, (dispatch) =>
        withPendingReport(dispatch, { fromRunId: child.id, title: child.title, report, at }),
      );
      const rootRunId = child.dispatch?.rootRunId ?? parent.dispatch.rootRunId;
      try {
        writeReport(this.dataDir, rootRunId, child.id, text, report);
        const suggestions = [...report.suggestions];
        const fromNotes = this.store.redactRunText(child.id, notesSuggestions(this.dataDir, rootRunId, child.id));
        if (fromNotes) suggestions.push(fromNotes);
        if (suggestions.length && child.id !== rootRunId) {
          writeInboxMessage(this.dataDir, rootRunId, 'root', {
            from: child.id,
            subject: `Suggestions from task "${child.title}"`,
            body: suggestions.map((line) => `- ${line}`).join('\n'),
          });
        }
      } catch {
        // written state, never required
      }
      appendLedger(this.dataDir, rootRunId, {
        type: 'settle',
        runId: child.id,
        parentRunId: parentId,
        status: child.status,
        reportStatus: report.status,
        ...(child.costUsd !== undefined ? { costUsd: child.costUsd } : {}),
      });
      this.notifyTreeInboxes(rootRunId, child.id);

      // The delivery below is NOT user-authored, so it leaves no bubble in the parent's thread.
      this.store.appendEvent(parentId, {
        type: 'note',
        message: `report received from task "${child.title}" (${child.id}) — status ${report.status}`,
      });

      // A graph `dispatch` node is awaiting exactly this child (1c): hand it the outcome directly —
      // cancelled included, so the node takes its `failed` port instead of waiting forever.
      const waiter = this.active.get(parentId)?.graphChildWaits?.get(child.id);
      if (waiter) {
        this.ackPendingReport(parentId, child.id, at);
        waiter({ status: child.status, summary: text });
        return;
      }

      // A CANCELLED child is persisted and nothing more: a cancel cascades children-first, so the
      // parent is already cancelled — or about to be — and every live rung below would fight that.
      if (child.status === 'cancelled') return;

      // A settled child is progress: the supervised stretch starts over (A15). The monitoring
      // wake-up cap is a lifetime budget a report no longer refills (#1183).
      const parentState = this.active.get(parentId);
      if (parentState) parentState.supervisedContinues = 0;

      const blocks: PastedContent[] = [{ type: 'text', text }];
      if (this.deliverMessage(parentId, blocks, false) || this.enqueueMessage(parentId, blocks)) {
        this.ackPendingReport(parentId, child.id, at);
        return;
      }
      if (this.deferMessage(parentId, blocks, { fromEngine: true })) return;
      // `cancelled` is deliberately NOT continuable from a child's report: nothing a child says may
      // restart a task a human cancelled.
      // An idle park has no session to deliver into; a report reopens it like a message would.
      if (['done', 'failed', 'review'].includes(parent.status) || isIdleParked(parent)) {
        this.continueRun(parentId, { text }, true);
      }
    } catch {
      // A terminal transition must never fail over its bookkeeping. The pending report is already
      // on the record by the time anything below it can throw, so the parent still learns.
    }
  }

  private childPublicationReport(child: RunRecord): ReturnType<typeof childSettleReport> {
    const handoff = this.store.readPublishedHandoff(child.id);
    const resumeNotes = handoffSectionExcerpt(handoff, '## Resume notes');
    return childSettleReport(child, {
      resumeNotes,
      publish: (report) => this.store.redactDispatchReport(child.id, report),
    });
  }

  /**
   * Cancel every descendant, deepest first: a cancelled parent whose children kept spending would
   * be a cost brake that does not brake. `seen` bounds the walk to each run once.
   */
  private cancelDescendants(parentId: string, seen: Set<string>): void {
    if (!this.dispatchEnabled()) return;
    for (const child of childrenOf(this.store.listRuns(), parentId)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      this.cancelDescendants(child.id, seen);
      this.cancelOne(child.id);
    }
  }

  /**
   * The registration Continue may release instead of refusing (#798), or `undefined`.
   *
   * Every terminal transition is supposed to funnel through `dropActive`, which is why
   * `continueRun` could treat `active` as authoritative. But `dropActive` sits at the END of a
   * session's teardown, behind `await session.result` — and a provider session that never settles
   * once a usage window closes stalls there without bound. The record then says the run finished
   * while the registry says it is live: the cockpit offers Continue off the record, and the engine
   * refused it off memory, permanently.
   *
   * Only that shape is stale: a session that has opened, a record that has settled, and a step the
   * record still shows `running`/`waiting` — the turn nobody closed. Anything else that holds a
   * settled run in `active` is the engine working as designed and keeps its refusal: a
   * continuation still in its run-up (the lease, skill discovery, the profile probe) is about to
   * write `running` itself; a cancellation in its grace window holds the slot on purpose until
   * the provider is reaped; and a session whose steps have all settled is inside its ordinary
   * teardown (the closing autosave commit).
   */
  private staleActive(runId: string): ActiveRun | undefined {
    const state = this.active.get(runId);
    if (!state?.sessionEverOpened || state.cancelled || state.cancellationTimer) return undefined;
    if (state.turnSettled || state.continueOnDrop) return undefined;
    const run = this.store.getRun(runId);
    if (!run || !CONTINUABLE_STATUSES.includes(run.status)) return undefined;
    const ownSteps = state.currentStepId ? run.steps.filter((step) => step.id === state.currentStepId) : run.steps;
    const turnLeftOpen = ownSteps.some((step) => step.status === 'running' || step.status === 'waiting');
    return turnLeftOpen ? state : undefined;
  }

  /** Hand a `staleActive` registration's run to the next owner (#798). */
  private releaseStaleActive(runId: string, state: ActiveRun, settledStatus: RunStatus): void {
    console.warn(
      `[cez] releasing a stale session registration for run ${runId} — the record settled to`
      + ` ${settledStatus} while the engine still held it`,
    );
    // `cancelled` keeps the released session's handlers from writing, `released` tells its settle
    // paths the record is no longer theirs. A stalled provider ignores `end()`, and the newcomer
    // resumes the same session id in the same worktree, so it is hard-stopped outright rather than
    // given the grace a cancellation gets.
    state.released = true;
    state.cancelled = true;
    try {
      state.interrupt();
      state.session?.end();
      state.session?.hardStop?.();
    } catch {
      // A wedged session may throw on teardown — releasing the run must not depend on it.
    }
    this.clearIdleTimer(state);
    this.clearAutosaveTimer(state);
    this.dropActive(runId, state);
    this.store.appendEvent(runId, {
      type: 'lifecycle',
      message: `released a stale session registration (the task had already settled to ${settledStatus})`,
    });
  }

  /**
   * Write a session's terminal outcome onto the run record — but only while that session is still
   * the registered one. A session that lost its registration (cancelled, or released by
   * `releaseStaleActive`) leaves the record to whoever owns the run now; a released one says so
   * on the transcript.
   */
  private settleOwnedOrRelease(runId: string, state: ActiveRun, write: () => void): void {
    if (this.active.get(runId) === state) write();
    else if (state.released) this.store.appendEvent(runId, { type: 'note', message: RELEASED_SESSION_SETTLED_NOTE });
    this.dropActive(runId, state);
  }

  /**
   * A continuation's run-up checkpoint: has this registration been displaced (a cancellation drops
   * a session-less continuation from `active` at once) while it awaited? Then it stops its timers
   * and lets go of what it alone holds, and the caller returns without touching the run record.
   */
  private bailIfDisplaced(runId: string, state: ActiveRun, stepId: string): boolean {
    if (this.active.get(runId) === state) return false;
    this.clearIdleTimer(state);
    this.clearAutosaveTimer(state);
    if (state.released) {
      this.store.updateStep(runId, stepId, { status: 'cancelled', finishedAt: new Date().toISOString() });
      this.store.appendEvent(runId, { type: 'note', message: RELEASED_SESSION_SETTLED_NOTE });
    }
    this.dropActive(runId, state);
    return true;
  }

  // ---- usage-limit auto-resume (spec 2026-08-03-auto-resume-after-usage-limit) --------------

  /**
   * A run just failed: if the provider said "usage limit, back at T", promise to resume it at
   * `T + AUTO_RESUME_GRACE_MS` instead of leaving the task dead until someone notices.
   *
   * Every refusal below is silent-but-honest — the run stays `failed` with its Continue button,
   * which is exactly the pre-feature behavior — except the safety cap, which says so on the
   * transcript, because a run that stops resuming itself needs to explain why.
   */
  private scheduleAutoResumeIfLimited(runId: string, limitedAccount?: string, limitedMessage?: string, capturedAt?: number): void {
    if (this.autoResumeTimers.has(runId)) return; // already promised
    const run = this.store.getRun(runId);
    if (!run || (run.status !== 'failed' && !(run.status === 'queued' && run.fallbackEpisode?.pending))) return;
    // Archiving IS resigning from a task. Reviving one because a window happened to reopen would
    // be the feature working against the clearest signal the user can give it.
    if (run.archived || run.fallbackEpisode?.done) return;
    // An explicitly enabled fallback owns this failure only when it can transfer the task safely;
    // every other case — graphs included — takes the reset-time auto-resume exactly as on main.
    if (this.claimAgentFallback(run)) return;
    if (run.fallbackEpisode?.pending) {
      this.store.updateRun(runId, {
        status: 'failed', finishedAt: new Date().toISOString(),
        fallbackEpisode: { ...run.fallbackEpisode, pending: undefined, done: true },
      });
      this.store.appendEvent(runId, { type: 'lifecycle', tone: 'danger', message: 'automatic fallback stopped before the next agent started — continue this task manually' });
      return;
    }
    const failure = classifyAgentFailure(run.error);
    if (failure === 'transient') {
      this.scheduleTransientRetry(run);
      return;
    }
    this.armUsageLimitResume(run, limitedAccount, limitedMessage, capturedAt);
    // Account and conversation state is the user's to fix: say how, instead of a bare failure.
    const hint = failure === 'disk_full'
      ? diskFullAgentErrorText(run.error ?? '', run.worktreePath ?? this.repoRoot) ?? undefined
      : accountStateHint(failure, this.failedBackend(run), { resetKnown: parseUsageLimit(run.error) !== null });
    if (hint) this.store.appendEvent(runId, { type: 'lifecycle', message: hint });
  }

  /** The backend whose session failed — a per-step runner or a Continue override, else the run's. */
  private failedBackend(run: RunRecord): string | undefined {
    return [...run.steps].reverse().find((step) => step.status === 'failed' && step.backend)?.backend ?? run.runner;
  }

  /**
   * A transient provider failure (an overload, no response, the OAuth refresh race between two of
   * cezar's own Claude processes): resume the same session after a short backoff, at most
   * `transientRetryCap` times per streak, through the usage-limit resume's timer and exits.
   */
  private scheduleTransientRetry(run: RunRecord): void {
    // Harness resumes its ledger; ordinary runs need a session.
    if (run.archived || !this.semaphore.autoResumeOnUsageLimit() || (!run.harness && !run.steps.some((step) => step.sessionId))) {
      this.reportUnretriedTransient(run, 'not_retried');
      return;
    }
    const attempts = run.autoResumeAttempts ?? 0;
    const cap = transientRetryCap(run.error);
    if (attempts >= cap) {
      this.store.appendEvent(run.id, {
        type: 'note',
        message: isOauthRefreshRace(run.error)
          ? `Claude Code's login refresh kept colliding with another Claude Code process after ${cap} automatic retries — continue this task manually`
          : `the provider is still failing after ${cap} automatic retries — continue this task manually`,
      });
      this.reportUnretriedTransient(run, 'retries_exhausted');
      return;
    }
    const wakeAt = new Date(Date.now() + transientRetryDelayMs(attempts + 1, run.error));
    this.armAutoResume(run.id, wakeAt.getTime(), 'transient');
    this.store.appendEvent(run.id, {
      type: 'lifecycle',
      message: `temporary provider failure — retrying automatically at ${formatWakeInstant(wakeAt)} (${attempts + 1}/${cap})`,
    });
  }

  /** A transient failure cezar will not retry carries signal again: report it as the agent error
   *  `reportAgentError` held back when the event arrived. */
  private reportUnretriedTransient(run: RunRecord, outcome: 'not_retried' | 'retries_exhausted' | 'resume_refused'): void {
    if (!run.error) return;
    reportAgentError(this.failedBackend(run), { type: 'error', message: run.error }, { transientOutcome: outcome });
  }

  private armUsageLimitResume(run: RunRecord, limitedAccount?: string, limitedMessage?: string, capturedAt?: number): void {
    const runId = run.id;
    // A degraded council's old limit must not replace a later failure.
    if (run.harness && limitedMessage && !run.error?.includes(limitedMessage)) {
      if (run.autoResumeAttempts === undefined && run.autoResumeAccount === limitedAccount) {
        this.store.updateRun(runId, { autoResumeAccount: undefined });
        run = this.store.getRun(runId)!;
      }
      limitedAccount = undefined;
      limitedMessage = undefined;
    }
    const limit = parseUsageLimit(run.harness ? limitedMessage ?? run.error : run.error,
      run.harness && limitedMessage ? capturedAt : undefined);
    if (!limit) return;
    if (!this.semaphore.autoResumeOnUsageLimit()) return;
    // Harness resumes its ledger; ordinary runs need a session.
    if (!run.harness && !run.steps.some((step) => step.sessionId)) return;
    const attempts = run.autoResumeAttempts ?? 0;
    if (attempts >= MAX_AUTO_RESUMES) {
      this.store.appendEvent(runId, {
        type: 'note',
        message: `automatic resume cap reached (${MAX_AUTO_RESUMES}) — continue this task manually`,
      });
      return;
    }
    const wakeAt = new Date(limit.resetAt.getTime() + AUTO_RESUME_GRACE_MS);
    if (run.harness) {
      this.store.updateRun(runId, { autoResumeAccount: limitedAccount ?? run.autoResumeAccount });
    }
    this.armAutoResume(runId, wakeAt.getTime(), 'usage_limit');
    this.store.appendEvent(runId, {
      type: 'lifecycle',
      message: `usage limit reached — resuming automatically at ${formatWakeInstant(wakeAt)}`,
    });
  }

  /**
   * Automatic agent fallback (spec 2026-10-20-agent-usage-limit-fallback). Describe the failure
   * only when fallback owns it — the caller then skips the reset-time resume. Owns it only when the run's
   * own snapshot enabled it, the failure is a proven exhaustion (or a reserved successor that
   * could not start), and the failed step was the task's last: graphs and a v1 file with steps
   * still ahead keep the main behaviour, because a continuation would silently skip that work.
   */
  private fallbackFailure(run: RunRecord) {
    const snapshot = run.fallbackPolicy;
    // A harness run's roles are pinned per backend; it resumes per account instead.
    if (!snapshot?.enabled || run.workflowDef?.graph || run.harness) return undefined;
    const failed = [...run.steps].reverse().find((step) => step.status === 'failed');
    if (!failed || failed.kind === 'check') return undefined;
    const episode = run.fallbackEpisode;
    // A reserved successor that failed before producing anything never started working (no login,
    // not installed, crashed on auth). Its step's session id is pinned up front, so it proves nothing.
    const successorFailedToStart = episode?.current?.stepId === failed.id
      && !isUsageExhaustion(run.error)
      && !this.stepProducedOutput(run.id, failed.id);
    if (!successorFailedToStart && !isUsageExhaustion(run.error) && !isApiKeyAccountFailure(run.error)) return undefined;
    if (!failed.id.startsWith('continue-')) {
      const defined = run.workflowDef?.steps ?? [];
      const index = defined.findIndex((step) => step.id === failed.id);
      if (index !== -1 && index < defined.length - 1) return undefined;
    }
    if (snapshot.source === 'manager' && !successorFailedToStart && !this.managerFallbackHasCapacity(run, failed)) return undefined;
    const live = getAgentFallbackPolicySync(this.repoRoot);
    if (!fallbackConsentCurrent(snapshot as AgentFallbackPolicy, live)) return undefined;
    return { failed, successorFailedToStart };
  }

  /** Publish one honest state: a final failure, a durable wait for agent selection, or an auth
   * park. The successor starts only after dropActive releases the old session and worktree leases.
   * Returns true when the run parked on a rejected login instead of failing. */
  private publishRunFailure(runId: string, patch: Partial<Omit<RunRecord, 'id' | 'steps'>>): boolean {
    const run = this.store.getRun(runId);
    if (!run) return false;
    if (!this.disposed && !run.archived && this.fallbackFailure({ ...run, ...patch })) {
      this.store.updateRun(runId, {
        ...patch, status: 'queued', finishedAt: undefined, currentStepId: undefined,
        fallbackEpisode: { ...run.fallbackEpisode, attempted: run.fallbackEpisode?.attempted ?? [], pending: true, done: undefined },
      });
      return false;
    }
    const parked = patch.status === 'failed' && patch.idleClosedAt === undefined ? this.authParkFor({ ...run, ...patch }) : undefined;
    if (!parked) {
      this.store.updateRun(runId, patch);
      return false;
    }
    // Waiting with its session closed, exactly like an idle park: no slot, survives a restart, and
    // Continue resumes the same session. Autonomous runs park too: a login is not a question the
    // nudge could answer. A reconnect resumes it (`server/auth-resume.ts`).
    this.store.updateRun(runId, {
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      status: 'waiting', activity: undefined, finishedAt: undefined, currentStepId: undefined,
      idleClosedAt: parked.at, parked,
    });
    this.store.appendEvent(runId, {
      type: 'lifecycle',
      message: 'agent sign-in expired — the task resumes once the account is reconnected',
    });
    return true;
  }

  /**
   * The park for a failure that is a rejected login (spec 2026-11-18-inline-account-reconnect):
   * the runtime-auth observer's `provider-auth-required` on the failed step, or an auth-shaped
   * error. Undefined when there is no session a Continue could resume — that run fails as before.
   */
  private authParkFor(run: RunRecord): RunParked | undefined {
    if (run.archived || this.disposed) return undefined;
    // A dispatch parent waits on a settled child, never on a reconnect.
    if (!this.parkOnAuth || run.dispatch?.parentRunId) return undefined;
    const failed = [...run.steps].reverse().find((step) => step.status === 'failed');
    if (!failed || failed.kind === 'check') return undefined;
    if (!run.steps.some((step) => step.sessionId)) return undefined;
    const provider = (failed.backend ?? run.runner ?? 'claude') as ProviderId;
    const required = [...this.store.readEvents(run.id)].reverse().find((event) =>
      event.type === 'provider-auth-required' && event.stepId === failed.id && event.provider === provider);
    if (!required && classifyAgentFailure(run.error) !== 'auth') return undefined;
    const authFailureId = typeof required?.authFailureId === 'string' ? required.authFailureId : undefined;
    return {
      kind: 'auth',
      provider,
      profileId: failed.profileId ?? recordedProfileFor(run, provider) ?? DEFAULT_AGENT_ACCOUNT_ID,
      ...(authFailureId ? { authFailureId } : {}),
      stepId: failed.id,
      at: new Date().toISOString(),
    };
  }

  private claimAgentFallback(run: RunRecord): boolean {
    if (this.disposed) return false;
    if (this.fallbackPending.has(run.id)) return true;
    const failure = this.fallbackFailure(run);
    if (!failure) return false;
    const { failed, successorFailedToStart } = failure;
    const episode = run.fallbackEpisode;
    this.store.updateRun(run.id, {
      status: 'queued', finishedAt: undefined,
      fallbackEpisode: { ...episode, attempted: episode?.attempted ?? [], pending: true, done: undefined },
    });
    // The account that actually ran the failed step — a run following the project's selection
    // records no `agentProfile`, so the run-level key would name the wrong login.
    const originKey = `${failed.backend ?? run.runner ?? 'claude'}:${failed.profileId ?? run.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID}`;
    const attempted = new Set(episode?.attempted ?? []);
    attempted.add(originKey);
    if (!successorFailedToStart) {
      const limit = parseUsageLimit(run.error);
      if (limit) {
        const now = Date.now();
        const holds = (run.usageLimitHolds ?? []).filter((hold) => Date.parse(hold.until) > now && hold.account !== originKey);
        this.store.updateRun(run.id, { usageLimitHolds: [...holds, { account: originKey, until: limit.resetAt.toISOString() }] });
        this.usageHolds.remember({ account: originKey, until: limit.resetAt.toISOString() });
        this.armHoldExpiry(limit.resetAt.getTime());
      }
    }
    // Durable before anything async: a restart now sees this episode, never a blank one.
    this.store.updateRun(run.id, { fallbackEpisode: { pending: true, attempted: [...attempted], ...(episode?.current ? { current: episode.current } : {}) } });
    this.fallbackPending.add(run.id);
    void this.admitAgentFallback(run.id, originKey, failed.id, successorFailedToStart ? run.error ?? 'unknown error' : undefined)
      .catch((error: unknown) => {
        if (!this.disposed && this.stillAwaitingFallback(run.id, failed.id)) {
          this.finishFallbackAdmission(run.id, `automatic fallback failed — ${error instanceof Error ? error.message : String(error)}`);
        }
      })
      .finally(() => {
        this.fallbackPending.delete(run.id);
        // No successor started (exhausted, superseded or failed): the held report goes out now.
        if (!this.disposed) this.reportSettledChildToParent(run.id);
      });
    return true;
  }

  /**
   * A manager's task moves only to an allowed account with capacity now. With every one waiting out
   * a limit it keeps the reset-time auto-resume instead of failing (manager task agents, #5).
   */
  private managerFallbackHasCapacity(run: RunRecord, failed: RunRecord['steps'][number]): boolean {
    const origin = `${failed.backend ?? run.runner ?? 'claude'}:${failed.profileId ?? run.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID}`;
    const attempted = new Set([...(run.fallbackEpisode?.attempted ?? []), origin]);
    const held = this.semaphore.accountHolds().deadline;
    const policy = run.fallbackPolicy as AgentFallbackPolicy | undefined;
    if (!policy) return false;
    // Admission's own filter (held, removed, out of the manager's list). An unread accounts file
    // cannot prove removal here; admission re-checks it, plus disabled providers and sign-in, and
    // arms the reset-time resume when nothing is left.
    const accounts = this.accountStore ?? {
      ...defaultAgentAccountStore(),
      accounts: policy.candidates.map((c) => ({ id: c.profileId, provider: c.provider, configDir: '', label: '', addedAt: '' })),
    } as AgentAccountStore;
    const workflowDef = run.enforceReadOnly ? undefined : run.workflowDef;
    return eligibleFallbackCandidates(policy, attempted, held, accounts, this.repoRoot, failed.backend ?? run.runner ?? 'claude', undefined, workflowDef).eligible.length > 0;
  }

  private finishFallbackAdmission(runId: string, message: string): void {
    const run = this.store.getRun(runId);
    if (!run) return;
    this.store.updateRun(runId, {
      status: 'failed', error: message, finishedAt: new Date().toISOString(),
      fallbackEpisode: { attempted: run.fallbackEpisode?.attempted ?? [], done: true },
    });
    this.store.appendEvent(runId, { type: 'lifecycle', tone: 'danger', message });
  }

  /** The run is still the failure this admission was claimed for. */
  private stillAwaitingFallback(runId: string, failedStepId: string): boolean {
    const run = this.store.getRun(runId);
    if (!run || run.status !== 'queued' || !run.fallbackEpisode?.pending || run.archived) return false;
    return [...run.steps].reverse().find((step) => step.status === 'failed')?.id === failedStepId;
  }

  /** Did this step produce any agent output (text or a tool call)? */
  private stepProducedOutput(runId: string, stepId: string): boolean {
    return this.store.readEvents(runId).some((event) => {
      if (event.stepId !== stepId) return false;
      if (event.type === 'text' || event.type === 'tool') return true;
      const item = event.item as { kind?: unknown; role?: unknown } | undefined;
      return item?.kind === 'tool' || (item?.kind === 'message' && item.role === 'assistant');
    });
  }

  /** Why `provider`/`profileId` cannot take a task over right now, or null. Disabled providers are a
   *  settings fact checked here; sign-in state comes from the server's provider gate when present. */
  private async fallbackProviderRefusal(provider: RunnerId, profileId: string): Promise<string | null> {
    const workspace = await loadWorkspaceConfig().catch(() => undefined);
    if (workspace?.disabledProviders?.includes(provider as ProviderId)) return 'provider is disabled in Settings';
    const named = (await loadAgentAccounts()).accounts.find((entry) => entry.id === profileId && entry.provider === provider);
    if (named?.apiKeyAccount && (await apiKeyAccountState(named)) !== 'connected') return 'API-key account is unavailable';
    return fallbackProviderCheck ? fallbackProviderCheck(provider as ProviderId, profileId, this.repoRoot).catch(() => null) : null;
  }

  private async admitAgentFallback(runId: string, fromKey: string, failedStepId: string, startFailure?: string): Promise<void> {
    const accounts = await loadFallbackAccounts();
    if (this.disposed) return;
    const run = this.store.getRun(runId);
    // Someone else moved the task on while the accounts loaded (a human Continue, a cancel, a delete).
    if (!run || !this.stillAwaitingFallback(runId, failedStepId)) return;
    const snapshot = run.fallbackPolicy as AgentFallbackPolicy | undefined;
    const attempted = new Set(run.fallbackEpisode?.attempted ?? []);
    if (!snapshot) return;
    const label = (key: string) => fallbackLabel(key, accounts);
    const failureReason = startFailure !== undefined ? 'could not start'
      : isApiKeyAccountFailure(run.error) ? 'lost access to its API endpoint' : 'reached its usage limit';
    if (startFailure !== undefined) {
      this.store.appendEvent(runId, { type: 'note', message: `${label(fromKey)} could not start — ${startFailure}` });
    }
    // Say why a listed agent is not used when it is the one that just ran out.
    // A manager list always holds the task's own account; skipping it there is expected, not news.
    if (startFailure === undefined && snapshot.source !== 'manager' && snapshot.candidates.some((candidate) => candidateKey(candidate) === fromKey)) {
      this.store.appendEvent(runId, { type: 'note', message: `fallback skipped ${label(fromKey)} — it is the agent that just ${isApiKeyAccountFailure(run.error) ? 'lost access to its API endpoint' : 'reached its limit'}` });
    }
    const workflowDef = run.enforceReadOnly ? undefined : run.workflowDef;
    const { eligible, skipped } = eligibleFallbackCandidates(snapshot, attempted, this.semaphore.accountHolds().deadline, accounts, this.repoRoot, fromKey.split(':')[0], this.semaphore.accountLoad(), workflowDef);
    for (const skip of skipped) {
      attempted.add(candidateKey(skip.candidate));
      this.store.appendEvent(runId, { type: 'note', message: `fallback skipped ${label(candidateKey(skip.candidate))} — ${skip.reason}` });
    }
    for (const candidate of eligible) {
      const key = candidateKey(candidate);
      attempted.add(key);
      const refusal = await this.fallbackProviderRefusal(candidate.provider as RunnerId, candidate.profileId);
      if (this.disposed) return;
      if (!this.stillAwaitingFallback(runId, failedStepId)) return;
      if (!fallbackConsentCurrent(snapshot, getAgentFallbackPolicySync(this.repoRoot))) {
        this.finishFallbackAdmission(runId, 'automatic fallback was switched off before the next agent started');
        return;
      }
      if (refusal) {
        this.store.updateRun(runId, { fallbackEpisode: { pending: true, attempted: [...attempted], ...(run.fallbackEpisode?.current ? { current: run.fallbackEpisode.current } : {}) } });
        this.store.appendEvent(runId, { type: 'note', message: `fallback skipped ${label(key)} — ${refusal}` });
        continue;
      }
      // Antigravity has no effort flag: a handover carries the task's effort as the closest variant, or drops it.
      const liveRouting = snapshot.source === 'manager' && snapshot.modelExplicit === false ? currentManagerRouting(snapshot) : undefined;
      const liveRowModel = liveRouting?.agents.find((agent) => agent.runner === candidate.provider
        && (accounts ? selectProfile(accounts, { provider: candidate.provider, repoRoot: this.repoRoot, profileId: agent.agentProfile }).id : (agent.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID)) === candidate.profileId)?.model;
      let model = agentModelsLocked(this.repoRoot) ? undefined : (liveRowModel ?? candidate.model);
      let effortNote: string | undefined;
      if (candidate.provider === 'antigravity' && run.reasoningEffort && !agentModelsLocked(this.repoRoot)) {
        const mapped = closestAntigravityEffort({
          effort: run.reasoningEffort,
          model: model ?? (await readAgentModelSettings('antigravity', this.repoRoot).catch(() => undefined))?.model,
          models: await antigravityModelIds(),
        });
        if (this.disposed || !this.stillAwaitingFallback(runId, failedStepId)) return;
        // The lookup awaited: fallback may have been switched off meanwhile.
        if (!fallbackConsentCurrent(snapshot, getAgentFallbackPolicySync(this.repoRoot))) {
          this.finishFallbackAdmission(runId, 'automatic fallback was switched off before the next agent started');
          return;
        }
        model = mapped.model ?? model;
        effortNote = mapped.note;
      }
      // The reservation: written before the continuation exists, so no restart can pick it twice.
      this.store.updateRun(runId, { fallbackEpisode: { pending: true, attempted: [...attempted], ...(run.fallbackEpisode?.current ? { current: run.fallbackEpisode.current } : {}) } });
      const switched = this.queueAgentHandoff(runId, {
        runner: candidate.provider as RunnerId,
        model,
        agentProfile: candidate.profileId,
        ...runAccountBinding(accounts?.accounts.find(({ provider, id }) => provider === candidate.provider && id === candidate.profileId)),
      }, AGENT_FALLBACK_PROMPT);
      if (!switched.ok) {
        this.store.appendEvent(runId, { type: 'note', message: `fallback skipped ${label(key)} — ${switched.error ?? 'unknown error'}` });
        continue;
      }
      // Only once the handoff is queued: a skipped candidate never ran on that variant.
      if (effortNote) this.store.appendEvent(runId, { type: 'note', message: effortNote });
      // The user never chose this fallback account: a later limit may move the task off it.
      if (this.store.getRun(runId)?.accountPinnedByUser) this.store.updateRun(runId, { accountPinnedByUser: undefined });
      const stepId = [...(this.store.getRun(runId)?.steps ?? [])].reverse().find((step) => step.id.startsWith('continue-'))?.id;
      this.store.updateRun(runId, { fallbackEpisode: { attempted: [...attempted], ...(stepId ? { current: { key, stepId } } : {}) } });
      this.store.appendEvent(runId, {
        type: 'lifecycle',
        tone: 'info',
        message: `${label(fromKey)} ${failureReason} — ${label(key)} · ${model ?? 'auto model'} continues this task`,
      });
      void this.pump();
      return;
    }
    this.store.updateRun(runId, { status: 'failed', finishedAt: new Date().toISOString(), fallbackEpisode: { attempted: [...attempted], done: true } });
    // A manager's list ran out (signed out, removed, disabled): wait for the reset as without fallback.
    if (snapshot.source === 'manager' && startFailure === undefined) {
      const failed = this.store.getRun(runId);
      if (failed && parseUsageLimit(failed.error)) {
        this.store.appendEvent(runId, { type: 'note', message: 'no other account in the manager’s settings for new tasks can continue now' });
        this.armUsageLimitResume(failed);
        if (this.store.getRun(runId)?.autoResumeAt) return;
      }
    }
    const resets = (run.usageLimitHolds ?? []).filter((hold) => Date.parse(hold.until) > Date.now())
      .map((hold) => `${label(hold.account)} resets at ${formatWakeInstant(new Date(hold.until))}`).join('; ');
    this.store.appendEvent(runId, {
      type: 'lifecycle',
      tone: 'danger',
      message: `no fallback agent could continue — every ${snapshot.source === 'manager' ? 'account in the manager’s settings for new tasks' : 'agent in Settings → Agents → Automatic fallback'} was tried or unavailable${resets ? `; ${resets}` : ''}. Continue this task manually.`,
    });
  }

  /**
   * A queued fallback successor whose consent was withdrawn before it started never starts: the
   * user switched fallback off, and the reserved step is failed with that reason instead.
   */
  private retireRevokedFallback(runId: string, stepId: string): boolean {
    const run = this.store.getRun(runId);
    if (!run?.fallbackPolicy || run.fallbackEpisode?.current?.stepId !== stepId) return false;
    if (fallbackConsentCurrent(run.fallbackPolicy as AgentFallbackPolicy, getAgentFallbackPolicySync(this.repoRoot))) return false;
    const finishedAt = new Date().toISOString();
    this.store.updateStep(runId, stepId, { status: 'failed', finishedAt });
    this.store.updateRun(runId, {
      status: 'failed',
      error: 'automatic fallback was switched off before the next agent started',
      finishedAt,
      fallbackEpisode: { attempted: run.fallbackEpisode.attempted },
    });
    this.store.appendEvent(runId, {
      type: 'lifecycle',
      tone: 'danger',
      message: 'automatic fallback was switched off before the next agent started — continue this task manually',
    });
    // A terminal transition outside `dropActive`: a dispatched child still owes its parent a report.
    this.reportSettledChildToParent(runId);
    return true;
  }

  /**
   * Wake the queue when a known fallback account hold expires. A capped timer that fires early
   * (a hold past 2^31-1 ms) only re-arms when work is queued: the pump then reads `accountHolds()`.
   */
  private armHoldExpiry(at: number): void {
    if (this.disposed || this.holdDeadlines.has(at)) return;
    this.holdDeadlines.add(at);
    const timer = setTimeout(() => {
      this.holdTimers.delete(timer);
      this.holdDeadlines.delete(at);
      void this.pump();
    }, Math.min(2_147_483_647, Math.max(0, at - Date.now()) + 1_000));
    timer.unref?.();
    this.holdTimers.add(timer);
  }

  /** Publish the deadline on the record (the cockpit's only source) and arm the timer for it. */
  private armAutoResume(runId: string, deadline: number, reason: AutoResumeReason): void {
    // The hold's key resolves an absent profile through the accounts file (#1722); load it now.
    void this.refreshAccounts().then(() => this.onQueueHoldChange());
    this.store.updateRun(runId, { autoResumeAt: new Date(deadline).toISOString(), autoResumeReason: reason });
    this.armAutoResumeTimer(runId, deadline);
  }

  /** Node fires a delay past 2^31-1 ms at once; a monthly reset (#2517) is longer, so cap and re-arm. */
  private armAutoResumeTimer(runId: string, deadline: number): void {
    const timer = setTimeout(() => this.fireAutoResume(runId), Math.min(2_147_483_647, Math.max(0, deadline - Date.now())));
    timer.unref?.();
    this.autoResumeTimers.set(runId, timer);
  }

  /**
   * The window has reopened. Re-check the record synchronously — hours may have passed, and the
   * user may have continued, deleted or cancelled the run in them — then hand the resume to the
   * ordinary scheduler so it obeys both concurrency caps like any other work.
   */
  private fireAutoResume(runId: string): void {
    this.autoResumeTimers.delete(runId);
    const run = this.store.getRun(runId);
    if (!run || run.status !== 'failed' || !run.autoResumeAt) return;
    // A capped timer woke before the reset: wait out the rest.
    const deadline = Date.parse(run.autoResumeAt);
    if (deadline > Date.now()) {
      this.armAutoResumeTimer(runId, deadline);
      return;
    }
    // Belt and braces against the one gap `reconcileAutoResumes` cannot close: the setting going
    // off in the window between the last pump and this tick.
    if (!this.semaphore.autoResumeOnUsageLimit()) {
      this.clearAutoResume(runId);
      return;
    }
    const attempts = (run.autoResumeAttempts ?? 0) + 1;
    const reason = run.autoResumeReason ?? 'usage_limit';
    // A transient retry says nothing about an account's window, so it carries no account.
    const account = reason === 'transient' ? undefined : run.autoResumeAccount;
    // #1300: a workflow interruption must return to its executor after the resumed session.
    // The saved workflow and failed step/session already supply the recovery checkpoint,
    // including when the queued run is reconstructed after a restart.
    const workflowStep = this.interruptedWorkflowStep(run);
    let resumed: { ok: boolean; error?: string };
    if (workflowStep && run.workflowDef) {
      this.clearAutoResume(runId);
      this.pendingJobs.set(runId, {
        workflow: run.workflowDef,
        input: { ...this.workflowInput(run), usageLimitResume: true },
      });
      this.queue.push(runId);
      this.store.updateRun(runId, {
        status: 'queued', error: undefined, finishedAt: undefined, currentStepId: undefined,
      });
      resumed = { ok: true };
    } else if (run.harness) {
      // The driver resumes from its ledger; prompt text would arrive as operator feedback and
      // restart implementation.
      resumed = this.continueRun(runId, {}, true);
    } else {
      // Legacy records without a recoverable definition and standalone continuations retain
      // their existing session recovery. Manual Continue also keeps its existing semantics.
      resumed = this.continueRun(runId, { text: reason === 'transient' ? TRANSIENT_RETRY_PROMPT : AUTO_RESUME_PROMPT }, true);
    }
    if (!resumed.ok) {
      // Refusals happen before `continueRun` retires anything, so the deadline is still on the
      // record — and a deadline in the past is a promise the cockpit keeps displaying and the
      // engine will never keep. Retire it here instead, and say why.
      this.clearAutoResume(runId);
      this.store.appendEvent(runId, {
        type: 'note',
        message: `automatic resume could not start — ${resumed.error ?? 'unknown'}`,
      });
      if (reason === 'transient') this.reportUnretriedTransient(run, 'resume_refused');
      return;
    }
    // `continueRun` retired the deadline, its reason and its account; the resume in flight keeps
    // them, so `accountHolds` knows a transient retry holds no account.
    this.store.updateRun(runId, {
      autoResumeAttempts: attempts,
      autoResumeReason: reason,
      autoResumeWindowOpen: undefined,
      ...(account ? { autoResumeAccount: account } : {}),
    });
    this.store.appendEvent(runId, {
      type: 'lifecycle',
      message: reason === 'transient'
        ? `retrying after a temporary provider failure (${attempts}/${transientRetryCap(run.error)})`
        : `usage limit reset — resuming automatically (${attempts}/${MAX_AUTO_RESUMES})`,
    });
    // A deferred continuation only ENQUEUES itself; the queue moves when something pumps it, and
    // `recover()` — the other deferring caller — pumps once after its whole bulk sweep. A timer
    // firing on its own has no such follow-up, so without this the resumed run sits at `queued`
    // until some unrelated run happens to finish. This is the pump for it.
    void this.pump();
  }

  /** Recover the failed workflow agent from the existing durable step/session checkpoint. */
  private interruptedWorkflowStep(run: RunRecord): StepState | undefined {
    // A harness run resumes from its ledger, never by re-entering a step.
    if (run.harness) return undefined;
    // Later steps can retain old session ids when a check loops back to an earlier agent.
    // Only the failed agent is the interruption; a pending retry is not a newer session.
    const step = [...run.steps].reverse().find((candidate) => candidate.kind === 'agent' && candidate.status === 'failed');
    if (!step?.sessionId || !autoResumeReasonFor(step.error)) return undefined;
    return run.agentSwitch?.checkRepair?.stepId === step.id
      || run.workflowDef?.steps.some((definition) => definition.id === step.id && stepKind(definition) === 'agent')
      ? { ...step }
      : undefined;
  }

  /**
   * A queued run revived after a restart was an auto-resume `fireAutoResume` queued (#1300) when
   * its walk stopped on the interrupted agent. A walk parked at another node (a restart-resume
   * cursor) keeps that cursor — a failed agent behind a wired `failed` port must not hijack it.
   */
  private queuedUsageLimitResume(run: RunRecord): boolean {
    const step = this.interruptedWorkflowStep(run);
    if (!step) return false;
    const cursor = run.graphState?.cursor;
    const repair = run.agentSwitch?.checkRepair;
    const resumingRepair = repair?.stepId === step.id;
    const definition = run.workflowDef?.steps.find((candidate) => candidate.id === step.id);
    const selection = resumingRepair
      ? { runner: run.runner, agentProfile: run.agentProfile, model: run.model, replaced: true }
      : definition && switchedWorkflowAgent(run, definition);
    // A switch on another node leaves this pinned session and its recorded account intact.
    if (selection?.replaced && (step.backend !== selection.runner
      || (step.profileId ?? DEFAULT_AGENT_ACCOUNT_ID) !== (selection.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID)
      || step.model !== selection.model)) {
      return false;
    }
    return cursor === undefined || cursor === (resumingRepair ? repair.checkId : step.id);
  }

  /** Rebuild executable input from the durable record, for auto-resume and queued recovery. */
  private workflowInput(run: RunRecord): StartRunInput {
    return this.hydrateQueuedInput(run.id, {
      task: run.task,
      model: run.model,
      reasoningEffort: run.reasoningEffort,
      runner: run.runner,
      agentProfile: run.agentProfile,
      agentProfileAddedAt: run.agentProfileAddedAt,
      agentProfileIncarnation: run.agentProfileIncarnation,
      // No `systemPrompt`: the record keeps only the COMPOSED prompt, never the bare override, so
      // feeding it back would re-compose it; a usage-limit resume reuses it verbatim in `execute`.
      generateFollowups: followupsEnabled() ? run.generateFollowups : false,
      // Both lifecycle entry points must restore autonomy, dispatch, isolation and read-only
      // (#489, spec 2026-09-10-dispatch A11, #1597), as well as the task's account.
      autonomous: run.autonomous,
      dispatch: run.dispatch,
      dispatchAuthorized: run.dispatchAuthorized,
      worktree: run.worktree,
      ...(run.readOnly ? { readOnly: true } : {}),
      ...(run.readOnly && run.enforceReadOnly ? { enforceReadOnly: true } : {}),
    });
  }

  /**
   * Make the armed timers agree with the records and the current setting. Runs on every `pump()`
   * — which is where a settings change lands (a config PUT refreshes the shared semaphore, which
   * pumps every manager) — and once from `recover()`.
   *
   * It is a RECONCILE rather than a one-shot restore because the deadline is durable state and
   * the timer is not: a restart, a rebuilt project context, a manager disposed mid-wait, or a
   * refusal all leave a record promising a resume that no timer is holding. Rebuilding from the
   * record covers every one of those at once — the alternative is a hint counting down to a time
   * that has already passed, which is exactly the failure this method exists to make impossible.
   *
   * Cheap: an in-memory scan, and arming is skipped for every run already held.
   */
  private reconcileAutoResumes(): void {
    if (!this.semaphore.autoResumeOnUsageLimit()) {
      // Sweep the RECORDS, not the timer map. A record promising a resume that no timer is
      // holding is the exact population this method exists for, and it is also the one the
      // setting can be switched off in front of: cezar restarted while it was off, the config
      // was hand-edited, or the project context was disposed mid-wait. Retiring only the armed
      // timers leaves such a record with a live `autoResumeAt`, which `accountHolds()` reads as
      // a deadline hold — so nothing new starts on that account, `rescueStalledQueue` treats the
      // phantom appointment as a legitimate reason to sit still, and the cockpit shows a
      // `scheduled` row for a resume that will never come. `clearAutoResume` covers the armed
      // ones too, so this one loop is the whole cancellation.
      const pending = new Set([
        ...this.autoResumeTimers.keys(),
        ...this.store.listRuns().filter((run) => run.autoResumeAt !== undefined).map((run) => run.id),
      ]);
      for (const runId of pending) {
        this.clearAutoResume(runId);
        this.store.appendEvent(runId, {
          type: 'note',
          message: 'automatic resume cancelled — auto-resume is switched off',
        });
      }
      return;
    }
    for (const run of this.store.listRuns()) {
      if (run.status !== 'failed' || !run.autoResumeAt) continue;
      if (this.autoResumeTimers.has(run.id)) continue;
      const deadline = Date.parse(run.autoResumeAt);
      // A deadline that is unreadable, belongs to a run that has spent its cap, or belongs to a
      // task the user has archived is retired rather than re-armed: it can only mislead. One
      // that has just passed arms at zero — the window is open, which is the point.
      if (
        run.archived
        || !Number.isFinite(deadline)
        || (run.autoResumeAttempts ?? 0) >= autoResumeCap(run.autoResumeReason, run.error)
      ) {
        this.store.updateRun(run.id, { autoResumeAt: undefined });
        continue;
      }
      // …and one missed by more than a day is retired loudly: reviving a task from another era
      // is a surprise, not a service, and this is what keeps a sweep from resurrecting every
      // limit-stopped task a user has long since walked away from.
      if (Date.now() - deadline > AUTO_RESUME_MISSED_WINDOW_MS) {
        this.store.updateRun(run.id, { autoResumeAt: undefined });
        this.store.appendEvent(run.id, {
          type: 'note',
          message: 'automatic resume expired — its window reopened over a day ago; continue this task manually',
        });
        continue;
      }
      this.armAutoResume(run.id, deadline, run.autoResumeReason ?? 'usage_limit');
    }
  }

  /**
   * Hand a run that has not spawned anything back to the queue, when the account it would run on
   * went into a usage-limit hold (spec 2026-08-03-auto-resume-after-usage-limit).
   *
   * The dequeue-time gate in `pump()` cannot be the only one: a run can sit between dequeue and
   * spawn for a long time — an in-place run waiting for the exclusive repo-root lease is the
   * measured case — and the account can close in that gap. This is the last honest moment to
   * refuse, because everything after it costs a real agent turn.
   *
   * "Untouched" is the contract: the run has created no session and no worktree, so it goes back
   * as plain `queued` with its `startedAt` cleared, and `pump()` will pick it up when the window
   * reopens. Returns true when the caller must abandon the run.
   */
  private requeueWhileHeld(
    runId: string,
    workflow: WorkflowDef,
    input: StartRunInput,
    runner: RunnerId,
    state?: ActiveRun,
  ): boolean {
    const run = this.store.getRun(runId);
    if (!run || run.status === 'cancelled' || state?.cancelled) return false;
    // The watchdog sent this one through. Checked, never consumed: the spawn path asks this
    // question TWICE — here at the top of `execute`, and again after the exclusive repo-root
    // lease is granted — so a one-shot flag would clear at the first gate and let the second one
    // hand an in-place run straight back, re-wedging the queue the rescue had just freed.
    // `dropActive` retires the entry on every terminal path, so the set still cleans itself up.
    if (this.forceStarted.has(runId)) return false;
    if (!accountHeldFor({ ...run, runner }, this.semaphore.accountHolds(), runner, this.askingAccounts(), workflow)) return false;
    state?.releaseRepoRoot?.();
    if (state) state.releaseRepoRoot = undefined;
    this.pendingJobs.set(runId, { workflow, input });
    this.queue.push(runId);
    this.store.updateRun(runId, {
      status: 'queued',
      startedAt: input.usageLimitResume ? run.startedAt : undefined,
      currentStepId: undefined,
    });
    this.store.appendEvent(runId, {
      type: 'note',
      message: 'held in the queue — this agent account is waiting out a usage limit',
    });
    this.dropActive(runId);
    return true;
  }

  /**
   * The failsafe: a queue must never be able to wedge.
   *
   * Everything else in this file makes an idle queue CORRECT under some condition — a slot cap, a
   * repo-root lease, and now a usage-limit hold. That is also what makes a wedged queue look
   * correct, and the hold has already produced one in the field: two resumes fired together, each
   * holding the account the other was waiting on, and the whole workspace stopped with every task
   * `queued`. That specific bug is fixed and tested, but "the queue stopped and nothing will ever
   * restart it" is too expensive a failure mode to leave resting on any single fix being right.
   *
   * The test is deliberately about JUSTIFICATION rather than about any particular bug: idling is
   * legitimate while work is running (here or in another project), or while a real appointment is
   * still ahead — a scheduled resume that will fire and pump on its own. Anything else is a
   * queue with work in it, nothing running anywhere, and no event coming to wake it. That gets one
   * forced sweep, which starts work under the ordinary caps and lets the account's real state
   * re-assert itself: if the window truly is shut, that task meets the limit and re-establishes an
   * honest hold, with a real deadline behind it this time.
   *
   * Public so a test can drive the wedge directly instead of waiting out the interval.
   */
  async rescueStalledQueue(now = Date.now()): Promise<void> {
    // First, the worst shape: a record that says `queued` while the engine holds no job, no
    // continuation and no queue entry for it. `pump()` cannot see such a run — it iterates the
    // queue, and this one is not in it — so nothing will ever start it. Re-adopt it through the
    // same path boot recovery uses.
    for (const run of this.store.listRuns()) {
      if (run.status !== 'queued') continue;
      if (run.fallbackEpisode?.pending) {
        if (!this.active.has(run.id) && !this.starting.has(run.id)) this.scheduleAutoResumeIfLimited(run.id);
        continue;
      }
      if (this.active.has(run.id) || this.starting.has(run.id)) continue;
      if (this.pendingJobs.has(run.id) || this.pendingContinuations.has(run.id)) continue;
      if (this.queue.includes(run.id)) continue;
      console.warn(`[cez] queue watchdog: re-adopting queued run ${run.id} the engine had lost`);
      await this.reviveQueuedRun(run, 'queue watchdog');
    }
    if (this.queue.length === 0) return;
    // A pending restart holds the queue on purpose; cancelling it pumps every manager.
    if (this.semaphore.restartGate.holding) return;
    if (this.busySlots() > 0 || this.starting.size > 0) return;
    if (this.semaphore.busy() > 0) return;
    // A future deadline is a real reason to sit still: that timer will fire and pump.
    for (const run of this.store.listRuns()) {
      if (run.status !== 'failed' || !run.autoResumeAt) continue;
      const deadline = Date.parse(run.autoResumeAt);
      if (Number.isFinite(deadline) && deadline > now) return;
    }
    if (this.semaphore.accountHolds().inFlight.size === 0) {
      // Not the hold, then — some other wakeup went missing. An ordinary pump is the whole fix,
      // and it is idempotent, so this stays quiet.
      void this.pump();
      return;
    }
    console.warn(
      '[cez] queue watchdog: work is queued, nothing is running, and the usage-limit hold has no'
      + ' deadline behind it — starting the next task anyway',
    );
    this.forceNextPump = true;
    void this.pump();
  }

  /**
   * The accounts this project is currently holding: one key per run parked on a usage-limit
   * resume that has not come due yet (spec 2026-08-03-auto-resume-after-usage-limit).
   *
   * Published to the shared semaphore so the hold spans PROJECTS — one Claude account can be
   * driving tasks in three repos, and a limit closes it for all of them. Derived from the
   * records on every ask for ordinary auto-resume. Fallback exhaustion additionally has durable
   * account entries: deleting or archiving the source task cannot lift those before reset.
   *
   * Deliberately excludes a deadline that has already passed — that run is about to resume, and
   * holding the queue for it would only stall the very work the window reopened for.
   */
  private readonly onQueueHoldChange = () => this.semaphore.notifyAccountHoldsChanged();
  /** Last hold inputs seen per run. Token and title updates fire `run` constantly, and each
   *  notification re-derives every participant's queue reasons, so only hold inputs notify (#1340). */
  private readonly holdInputs = new Map<string, string>();
  private readonly onRunHoldInputs = (run: RunRecord) => {
    const inputs = JSON.stringify([run.status, run.autoResumeAt, run.autoResumeAttempts, run.autoResumeReason, run.autoResumeWindowOpen, run.runner, run.agentProfile, ...(run.harness ? [run.autoResumeAccount] : [])]);
    if (this.holdInputs.get(run.id) === inputs) return;
    this.holdInputs.set(run.id, inputs);
    this.onQueueHoldChange();
  };
  private readonly onRunDeletedHolds = (id: string) => {
    this.holdInputs.delete(id);
    this.rerouteRefusals.delete(id);
    this.onQueueHoldChange();
  };

  private queueReasonRevision = 0;
  /** The latest routing waits, including reset holds on backups when the original account is gone. */
  private queueAccountWaits: ReadonlyMap<string, QueueAccountWait | undefined> = new Map();
  private refreshQueueReasons(): void {
    const revision = ++this.queueReasonRevision;
    const holds = this.semaphore.accountHolds();
    if (holds.deadline.size > 0 || holds.inFlight.size > 0) {
      // Publish now off the last accounts snapshot unless a queued run needs the config for its
      // runner (#1340); the pass below corrects it against the accounts file as it is now (#1722).
      if (!this.store.listRuns().some((run) => run.status === 'queued' && !run.runner)) this.applyQueueReasons('claude');
      void Promise.all([loadConfig(this.repoRoot), this.refreshAccounts()]).then(([config]) => {
        if (revision === this.queueReasonRevision) this.applyQueueReasons(config.defaultRunner);
      });
      return;
    }
    this.applyQueueReasons('claude');
  }

  /** Snapshot of agent-accounts.json for resolving absent `agentProfile`s (#1722). Re-read per
   *  sweep, never trusted across them; unreadable degrades to the literal-`default` key. */
  private accountStore: AgentAccountStore | undefined;
  private async refreshAccounts(): Promise<void> {
    try { this.accountStore = await loadAgentAccounts(); } catch { this.accountStore = undefined; }
  }
  private askingAccounts(): AccountResolution | undefined {
    return this.accountStore ? { store: this.accountStore, repoRoot: this.repoRoot } : undefined;
  }

  private applyQueueReasons(defaultRunner: RunnerId): void {
    const holds = this.semaphore.accountHolds();
    const asking = this.askingAccounts();
    const accounts = asking && { ...asking, resolved: new Map<RunnerId, string>() };
    for (const run of this.store.listRuns()) {
      // Only a queued run gets a reason, and only one that has a reason can lose it: the rest
      // would each pay an account lookup to change nothing (projects × runs per settle).
      if (run.status !== 'queued' && run.queueWaitReason === undefined) continue;
      this.applyQueueReason(run, holds, defaultRunner, accounts);
    }
    // An account just ran out, or another reopened: a queued task on a closed account may move now.
    if (this.accountStore && holds.deadline.size > 0 && this.queue.some((id) => {
      const run = this.store.getRun(id);
      const plan = run && this.limitReroutePlan(run, this.accountStore!, holds.deadline, defaultRunner);
      return plan !== undefined && holds.deadline.has(plan.own)
        && plan.candidates.some((candidate) => !holds.inFlight.has(candidateKey(candidate)));
    })) void this.pump();
  }

  private applyQueueReason(run: RunRecord, holds: AccountHolds, defaultRunner: RunnerId, accounts = this.askingAccounts()): void {
    const keys = admissionAccountKeys(run, defaultRunner, accounts);
    let until = keys.map((key) => holds.deadlines?.get(key)).find((value) => value !== undefined);
    // Allowed accounts it may move to: the task resumes on whichever reopens first.
    const plan = until !== undefined && this.accountStore
      ? this.limitReroutePlan(run, this.accountStore, new Set(), defaultRunner) : undefined;
    // Out of limits on every one of them, or some are only busy (running their cap, or resuming):
    // those free up at no known time, so the card must not call them limited. An account that
    // needs the user (signed out, an API-key hold, refused) never frees up alone: left out.
    let spread: { anyAccount: true } | { othersBusy: true } | undefined;
    if (plan && until !== undefined) {
      const limited = plan.candidates.filter((candidate) => holds.deadline.has(candidateKey(candidate)));
      for (const candidate of limited) {
        const at = holds.deadlines?.get(candidateKey(candidate));
        if (at !== undefined && at < until) until = at;
      }
      const policy = run.fallbackPolicy as AgentFallbackPolicy;
      const maxRunning = policy.source === 'manager' ? currentManagerRouting(policy)?.maxRunning : undefined;
      const load = maxRunning !== undefined ? this.semaphore.accountLoad() : undefined;
      const busy = plan.candidates.some((candidate) => {
        const candidateId = candidateKey(candidate);
        return !holds.deadline.has(candidateId) && (holds.inFlight.has(candidateId)
          || (maxRunning !== undefined && (load?.get(candidateId) ?? 0) >= maxRunning));
      });
      spread = busy ? { othersBusy: true } : limited.length > 0 ? { anyAccount: true } : undefined;
      // That reset may not be this project's own hold: wake the queue for it.
      this.armHoldExpiry(until);
    }
    const reason: RunRecord['queueWaitReason'] = run.status !== 'queued'
      // A running check waiting on a heavy-run slot owns its reason (`runCheckStep`).
      ? (run.queueWaitReason?.kind === 'heavy-slot' && this.heavyWaits.has(run.id) ? run.queueWaitReason : undefined)
      : until !== undefined ? {
        kind: 'usage-reset', until: new Date(until).toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...spread,
      }
      : (keys.some((key) => holds.inFlight.has(key)) && !resumeInFlight(run)) || waitingForManagerResume(this.queueAccountWaits.get(run.id), holds)
        ? { kind: 'account-resume' }
      // The pump owns endpoint, capacity and worktree-slot waits; it knows which accounts are available.
      : run.queueWaitReason?.kind === 'account-busy' || run.queueWaitReason?.kind === 'api-key-hold' || (run.queueWaitReason && PUMP_WAIT_KINDS.has(run.queueWaitReason.kind)) ? run.queueWaitReason : undefined;
    if (JSON.stringify(reason) !== JSON.stringify(run.queueWaitReason)) this.store.updateRun(run.id, { queueWaitReason: reason });
  }

  /**
   * Where a manager-routed queued task should start now (spec 2026-11-25-manager-task-routing):
   * its own account while that is open; else the open Main with the fewest running, else the first
   * open Backup. Unavailable registry entries cannot take a task.
   * Only tasks the manager's roles placed: an explicit `--account` never moves.
   */
  private managerRoute(
    run: RunRecord, holds: AccountHolds, accounts: AgentAccountStore,
    load: ReadonlyMap<string, number>, endpointHolds: ReadonlyMap<string, ApiKeyHold>,
  ): ManagerQueueRoute {
    const policy = run.fallbackPolicy as AgentFallbackPolicy | undefined;
    if (run.status !== 'queued' || run.harness || policy?.source !== 'manager' || !policy.routed) return { kind: 'stay' };
    // Continues, auto-resumes and requeues keep their account under the mid-task policy.
    if (!this.pendingJobs.has(run.id) || this.pendingContinuations.has(run.id) || run.steps.some((step) => step.startedAt)) return { kind: 'stay' };
    const routing = currentManagerRouting(policy);
    if (!routing || !routing.agents.some((agent) => agent.role !== undefined)) return { kind: 'stay' };
    const resolve = (runner: RunnerId, profileId: string | undefined) =>
      selectProfile(accounts, { provider: runner, repoRoot: this.repoRoot, profileId });
    const busy = (key: string) => routing.maxRunning !== undefined && (load.get(key) ?? 0) >= routing.maxRunning;
    const usageHeld = (key: string) => holds.deadline.has(key) || holds.inFlight.has(key);
    const open = (key: string) => !usageHeld(key) && !endpointHolds.has(key) && !busy(key);
    const ownRunner = run.runner ?? 'claude';
    const ownProfile = resolve(ownRunner, run.agentProfile);
    const own = candidateKey({ provider: ownRunner, profileId: run.agentProfile ?? ownProfile.id });
    const ownAvailable = (run.agentProfile === undefined || ownProfile.id === run.agentProfile)
      && matchesRunAccountBinding(run, ownProfile);
    if (ownAvailable && open(own)) return { kind: 'stay', key: own };
    // A pinned model or effort belongs to its runner: such a task moves only between its accounts.
    const pinned = (policy.modelExplicit ?? run.model !== undefined) || run.reasoningEffort !== undefined;
    const compatible = (runner: RunnerId) => run.enforceReadOnly || workflowSupportsBackend(run.workflowDef, runner);
    const entries = routing.agents.flatMap((agent, index) => {
      if (!isRunnerId(agent.runner) || (pinned && agent.runner !== ownRunner) || !compatible(agent.runner)) return [];
      const profile = resolve(agent.runner, agent.agentProfile);
      if (agent.agentProfile !== undefined && profile.id !== agent.agentProfile) return [];
      const key = candidateKey({ provider: agent.runner, profileId: profile.id });
      if (key === own) return [];
      return [{ ...agent, runner: agent.runner, profile, index, key }];
    });
    const main = entries.filter((entry) => entry.role !== 'backup' && open(entry.key))
      .sort((a, b) => (load.get(a.key) ?? 0) - (load.get(b.key) ?? 0) || a.index - b.index)[0];
    const target = main ?? entries.find((entry) => entry.role === 'backup' && open(entry.key));
    const endpointHold = ownAvailable ? endpointHolds.get(own) : undefined;
    const reason: ManagerQueueWait = endpointHold ? { kind: 'api-key-hold', reason: endpointHold } : { kind: 'account-busy' };
    if (target) {
      const admitted = policy.candidates.find((candidate) => candidateKey(candidate) === target.key);
      // Keep a verified override, or validate the current explicit model on a newly added target.
      const taskModel = admitted ? admitted.model : policy.modelExplicit ? run.model : undefined;
      const model = (policy.modelExplicit === false ? undefined : taskModel) ?? target.model;
      return {
        kind: 'move', runner: target.runner, agentProfile: target.profile.id, ...runAccountBinding(target.profile),
        key: target.key, model, from: own, ownAvailable, reason,
      };
    }
    // Let the launch guard explain a removed account when no destination remains.
    if (usageHeld(own) || (!ownAvailable && entries.length === 0)) return { kind: 'stay' };
    if (!ownAvailable) {
      const wait = { kind: 'account-resume' as const, accounts: entries.map((entry) => entry.key) };
      if (waitingForManagerResume(wait, holds)) return { kind: 'wait', reason: wait };
    }
    return { kind: 'wait', reason };
  }

  /**
   * Where a queued task on an out-of-limits account may move: its manager's allowed accounts or the
   * project's automatic fallback list, under that list's own rules (`limitSwitch`, read-only
   * workflows, removed accounts), same runner first. Undefined when the task must stay: nothing
   * allowed, consent withdrawn, an admission in progress, or the user chose the account by hand.
   */
  private limitReroutePlan(
    run: RunRecord, accounts: AgentAccountStore, held: ReadonlySet<string>, defaultRunner: RunnerId,
    load?: ReadonlyMap<string, number>,
  ): { own: string; candidates: AgentFallbackCandidate[] } | undefined {
    if (run.status !== 'queued' || run.harness || run.accountPinnedByUser || run.fallbackEpisode?.pending || run.archived) return undefined;
    const policy = run.fallbackPolicy as AgentFallbackPolicy | undefined;
    if (!policy?.enabled) return undefined;
    if (!fallbackConsentCurrent(policy, policy.source === 'manager' ? policy : getAgentFallbackPolicySync(this.repoRoot))) return undefined;
    const workflow = this.pendingJobs.get(run.id)?.workflow;
    if (workflow && !workflow.steps.some((step) => stepKind(step) === 'agent')) return undefined;
    const own = runAccountKey(run, defaultRunner, { store: accounts, repoRoot: this.repoRoot });
    const ownRunner = own.slice(0, own.indexOf(':'));
    const workflowDef = run.enforceReadOnly ? undefined : run.workflowDef;
    const { eligible } = eligibleFallbackCandidates(policy, new Set([own]), held, accounts, this.repoRoot, ownRunner, load, workflowDef);
    // As in `managerRoute`: a pinned model or effort belongs to its runner, so it moves only between its accounts.
    const pinned = (policy.modelExplicit ?? run.model !== undefined) || run.reasoningEffort !== undefined;
    const candidates = [...eligible.filter((c) => c.provider === ownRunner), ...(pinned ? [] : eligible.filter((c) => c.provider !== ownRunner))];
    return candidates.length > 0 ? { own, candidates } : undefined;
  }

  /** Refusals already noted per queued task, so a held queue does not repeat them every pump. */
  private readonly rerouteRefusals = new Map<string, Set<string>>();

  /**
   * A queued task whose account is out of usage limits moves at once to an allowed account with
   * capacity, like a task that hits the limit mid-run, and is recorded as an agent switch.
   */
  private async rerouteOffLimit(
    id: string, holds: AccountHolds, accounts: AgentAccountStore, load: Map<string, number>,
    endpointHolds: ReadonlyMap<string, ApiKeyHold>, projectConfig: Awaited<ReturnType<typeof loadConfig>> | undefined,
    modelsLocked: boolean,
  ): Promise<boolean> {
    const run = this.store.getRun(id);
    if (!run || this.starting.has(id) || this.active.has(id)) return false;
    const defaultRunner = projectConfig?.defaultRunner ?? 'claude';
    const plan = this.limitReroutePlan(run, accounts, holds.deadline, defaultRunner, load);
    if (!plan || !holds.deadline.has(plan.own)) {
      // The limit episode is over: a later one notes its refusals again.
      if (!holds.deadline.has(runAccountKey(run, defaultRunner, { store: accounts, repoRoot: this.repoRoot }))) this.rerouteRefusals.delete(id);
      return false;
    }
    const policy = run.fallbackPolicy as AgentFallbackPolicy;
    const routing = policy.source === 'manager' ? currentManagerRouting(policy) : undefined;
    const ownRunner = plan.own.slice(0, plan.own.indexOf(':'));
    const until = holds.deadlines?.get(plan.own);
    for (const candidate of plan.candidates) {
      const key = candidateKey(candidate);
      if (holds.inFlight.has(key) || endpointHolds.has(key)) continue;
      if (routing?.maxRunning !== undefined && (load.get(key) ?? 0) >= routing.maxRunning) continue;
      const refusal = await this.fallbackProviderRefusal(candidate.provider as RunnerId, candidate.profileId);
      if (this.disposed) return false;
      const current = this.store.getRun(id);
      if (!current || current.status !== 'queued' || !this.queue.includes(id) || this.starting.has(id) || this.active.has(id)) return false;
      if (runAccountKey(current, defaultRunner, { store: accounts, repoRoot: this.repoRoot }) !== plan.own) return false;
      if (refusal) continue;
      const runner = candidate.provider as RunnerId;
      // The model configured for that account in the manager's settings, else the project default.
      const rowModel = routing?.agents.find((agent) => agent.runner === runner
        && selectProfile(accounts, { provider: runner, repoRoot: this.repoRoot, profileId: agent.agentProfile }).id === candidate.profileId)?.model;
      const projectModel = projectConfig?.defaultModelsAuto?.[runner] ? undefined : projectConfig?.defaultModels?.[runner];
      const listed = policy.modelExplicit ? candidate.model ?? rowModel : rowModel ?? candidate.model;
      const sameRunner = runner === ownRunner;
      const moved = this.switchAgent(id, {
        runner,
        agentProfile: candidate.profileId,
        ...runAccountBinding(accounts.accounts.find((entry) => entry.provider === runner && entry.id === candidate.profileId)),
        model: modelsLocked ? undefined : listed ?? projectModel ?? '',
        reasoningEffort: modelsLocked || !sameRunner ? undefined : current.reasoningEffort as SwitchRunAgentInput['reasoningEffort'],
        changedBy: 'cezar: the account is out of usage limits',
      });
      if ('error' in moved) {
        // Once per refusal: the sweep re-asks on every pump while the hold lasts.
        const message = `could not move to ${key.replace(':', ' · ')} — ${moved.error}`;
        const noted = this.rerouteRefusals.get(id) ?? new Set<string>();
        if (!noted.has(message)) this.store.appendEvent(id, { type: 'note', message });
        this.rerouteRefusals.set(id, noted.add(message));
        continue;
      }
      this.rerouteRefusals.delete(id);
      load.set(key, (load.get(key) ?? 0) + 1);
      const resets = until !== undefined ? ` until ${formatWakeInstant(new Date(until))}` : '';
      this.store.appendEvent(id, { type: 'note', message: `Rerouted to ${key.replace(':', ' · ')}: ${plan.own.replace(':', ' · ')} is out of usage limits${resets}` });
      return true;
    }
    return false;
  }

  /** Shared by the queue and Start now. The latter can bypass only capacity waits. */
  private queueAccountWait(
    run: RunRecord, holds: AccountHolds, accounts: AgentAccountStore, defaultRunner: RunnerId,
    endpointHolds: ReadonlyMap<string, ApiKeyHold>, routeWait?: ManagerQueueWait,
  ): QueueAccountWait | undefined {
    const workflow = this.pendingJobs.get(run.id)?.workflow;
    if (endpointHolds.size > 0 && (!workflow || workflow.steps.some((step) => stepKind(step) === 'agent'))) {
      const continuation = this.pendingContinuations.get(run.id);
      const owningStep = continuation?.sessionId ? run.steps.find((step) => step.sessionId === continuation.sessionId) : undefined;
      const agent = continuation
        ? { runner: continuation.backend, agentProfile: owningStep?.profileId ?? run.agentProfile,
          agentProfileAddedAt: run.agentProfileAddedAt, agentProfileIncarnation: run.agentProfileIncarnation }
        : taskAgentSelection(run, defaultRunner);
      const profile = selectProfile(accounts, { provider: agent.runner, repoRoot: this.repoRoot, profileId: agent.agentProfile });
      const binding = continuation && agent.agentProfile !== run.agentProfile ? undefined : agent;
      // A replacement or removal goes to the launch guard. Holding for the new enrollment
      // would hide that refusal and keep the task waiting on an account it cannot use.
      if (profile.apiKeyAccount && matchesRunAccountBinding(binding, profile)) {
        const reason = endpointHolds.get(candidateKey({ provider: agent.runner, profileId: profile.id }));
        if (reason) return { kind: 'api-key-hold', reason };
      }
    }
    if ((holds.deadline.size > 0 || holds.inFlight.size > 0)
      && accountHeldFor(run, holds, defaultRunner, { store: accounts, repoRoot: this.repoRoot }, workflow)) {
      return { kind: 'usage-hold' };
    }
    return routeWait;
  }

  /** Route Manager tasks first, then publish the common eligibility result for the sweep. */
  private async refreshQueueAccountWaits(holds: AccountHolds, forced: boolean): Promise<ReadonlyMap<string, QueueAccountWait | undefined>> {
    const waiting = new Map<string, QueueAccountWait | undefined>();
    // A task that left the queue (started, cancelled, deleted) forgets its noted refusals.
    for (const id of [...this.rerouteRefusals.keys()]) if (!this.queue.includes(id)) this.rerouteRefusals.delete(id);
    if (this.queue.length === 0) {
      this.queueAccountWaits = waiting;
      return waiting;
    }
    const accounts = this.accountStore ?? defaultAgentAccountStore();
    const routed = !forced && this.queue.some((id) => this.store.getRun(id)?.fallbackPolicy?.routed);
    // A closed account somewhere: a queued task on it may move to an open allowed account.
    const limited = !forced && holds.deadline.size > 0;
    const hasEndpointAccounts = accounts.accounts.some((account) => account.apiKeyAccount);
    const modelsLocked = (routed || limited) && agentModelsLocked(this.repoRoot);
    const [endpointHolds, projectConfig] = await Promise.all([
      loadApiKeyHolds(accounts),
      (routed && !modelsLocked) || hasEndpointAccounts || holds.deadline.size > 0 || holds.inFlight.size > 0
        ? loadConfig(this.repoRoot) : undefined,
    ]);
    if (this.disposed) return waiting;
    const previousWaits = this.queueAccountWaits;
    this.queueAccountWaits = waiting;
    const defaultRunner = projectConfig?.defaultRunner ?? 'claude';
    const load = routed || limited ? this.semaphore.accountLoad() : new Map<string, number>();
    for (const id of [...this.queue]) {
      let run = this.store.getRun(id);
      if (!run) {
        waiting.set(id, undefined);
        continue;
      }
      const rerouted = limited && await this.rerouteOffLimit(id, holds, accounts, load, endpointHolds, projectConfig, modelsLocked);
      if (this.disposed) return waiting;
      if (rerouted) run = this.store.getRun(id) ?? run;
      if (!this.queue.includes(id)) continue;
      // Just moved and already counted on its new account: routing it again would read it as busy there.
      const route: ManagerQueueRoute = routed && !rerouted ? this.managerRoute(run, holds, accounts, load, endpointHolds) : { kind: 'stay' };
      let routeWait = route.kind === 'stay' ? undefined : route.reason;
      if (route.kind === 'move') {
        const projectModel = projectConfig?.defaultModelsAuto?.[route.runner] ? undefined : projectConfig?.defaultModels?.[route.runner];
        const moved = this.switchAgent(id, {
          runner: route.runner,
          agentProfile: route.agentProfile,
          agentProfileAddedAt: route.agentProfileAddedAt,
          agentProfileIncarnation: route.agentProfileIncarnation,
          model: modelsLocked ? undefined : route.model ?? projectModel ?? '',
          reasoningEffort: modelsLocked ? undefined : run.reasoningEffort,
          changedBy: 'manager routing',
        });
        if (!('error' in moved)) {
          routeWait = undefined;
          // Counted as started there, so the next queued task spreads to another account.
          load.set(route.key, (load.get(route.key) ?? 0) + 1);
          const reason = !route.ownAvailable ? 'is no longer available'
            : route.reason.kind === 'api-key-hold' ? 'needs credit or a valid API key'
            : holds.deadline.has(route.from) ? 'is out of usage limits'
            : holds.inFlight.has(route.from) ? 'is waiting for a usage-limit resume' : 'is busy';
          this.store.appendEvent(id, { type: 'note', message: `Routed to ${route.key.replace(':', ' · ')}: ${route.from.replace(':', ' · ')} ${reason}` });
        }
      }
      const current = this.store.getRun(id) ?? run;
      const wait = this.queueAccountWait(current, holds, accounts, defaultRunner, endpointHolds, routeWait);
      waiting.set(id, wait);
      if (!wait && route.kind === 'stay' && route.key) load.set(route.key, (load.get(route.key) ?? 0) + 1);
      if (wait?.kind === 'account-busy' || wait?.kind === 'api-key-hold') {
        if (JSON.stringify(current.queueWaitReason) !== JSON.stringify(wait)) this.store.updateRun(id, { queueWaitReason: wait });
      } else {
        if (current.queueWaitReason?.kind === 'account-busy' || current.queueWaitReason?.kind === 'api-key-hold') {
          this.store.updateRun(id, { queueWaitReason: undefined });
        }
        if (wait || previousWaits.get(id)?.kind === 'account-resume') this.applyQueueReason(current, holds, defaultRunner);
      }
    }
    return waiting;
  }

  /** Tasks running or starting per account: queued, waiting and parked ones use nothing. A
   *  dequeued run is `starting` until `execute` writes `running`, and a burst must see it. */
  accountLoad(): Map<string, number> {
    const load = new Map<string, number>();
    for (const run of this.store.listRuns()) {
      if (!this.starting.has(run.id) && (run.status !== 'running' || isIdleParked(run))) continue;
      const key = runAccountKey(run, run.runner ?? 'claude', this.accountStore && { store: this.accountStore, repoRoot: this.repoRoot, holding: true });
      load.set(key, (load.get(key) ?? 0) + 1);
    }
    return load;
  }

  accountHolds(now = Date.now()): AccountHolds {
    const deadlines = new Map<string, number>();
    const deadline = new Set<string>();
    const inFlight = new Set<string>();
    for (const hold of this.usageHolds.active(now)) {
      deadline.add(hold.account);
      const until = Date.parse(hold.until);
      deadlines.set(hold.account, Math.max(deadlines.get(hold.account) ?? 0, until));
      this.armHoldExpiry(until);
    }
    for (const run of this.store.listRuns()) {
      if (run.harness && !run.autoResumeAccount) continue;
      // A holding run always carries the runner it actually ran on, so the fallback is unused
      // here — it is spelled out rather than `!` so a future record shape degrades, not throws.
      const key = () => runAccountKey(run, run.runner ?? 'claude', this.accountStore && { store: this.accountStore, repoRoot: this.repoRoot, holding: true });
      // A fallback's exhausted account stays held until ITS reset, whatever the task did since.
      for (const hold of run.usageLimitHolds ?? []) {
        const until = Date.parse(hold.until);
        if (Number.isFinite(until) && until > now) {
          deadline.add(hold.account);
          deadlines.set(hold.account, Math.max(deadlines.get(hold.account) ?? 0, until));
        }
      }
      // A transient retry says nothing about the account's window, so it holds nothing.
      if (run.autoResumeReason === 'transient') continue;
      if (run.status === 'failed' && run.autoResumeAt) {
        const at = Date.parse(run.autoResumeAt);
        if (Number.isFinite(at) && at > now) { deadline.add(key()); deadlines.set(key(), Math.min(at, deadlines.get(key()) ?? Infinity)); }
      } else if (resumeInFlight(run)) {
        inFlight.add(key());
      }
    }
    return { deadline, inFlight, deadlines };
  }


  /**
   * The PER-TASK off switch (`DELETE /api/v1/runs/:id/auto-resume`, and the archive route):
   * stop resuming THIS task, without touching the workspace setting or any other task.
   *
   * Idempotent — a run with nothing pending answers the same way, because "this task will not
   * resume itself" is equally true either way. Returns false only when the run does not exist,
   * which is the route's 404.
   */
  cancelAutoResume(runId: string): boolean {
    const run = this.store.getRun(runId);
    if (!run) return false;
    const pending = run.autoResumeAt !== undefined || this.autoResumeTimers.has(runId);
    this.clearAutoResume(runId);
    if (pending) {
      this.store.appendEvent(runId, {
        type: 'note',
        message: 'automatic resume cancelled for this task',
      });
      // This run may have been the last thing holding its account's queue — nothing else will
      // notice, since the hold is derived and its release is not an event.
      void this.pump();
    }
    return true;
  }

  /**
   * An agent account is signed in again (spec 2026-11-18-inline-account-reconnect): continue every
   * run parked on that login, once — the park is cleared before the Continue, so a repeated
   * reconnect finds nothing — on the same session, queued under `maxParallel`. A stopped or
   * archived task is no longer blocked and stays put.
   */
  resumeAuthParked(provider: string, profileId: string, parkedBefore?: string): Array<{ runId: string; title: string }> {
    const resumed: Array<{ runId: string; title: string }> = [];
    if (this.disposed) return resumed;
    for (const run of this.store.listRuns()) {
      const parked = authParkForAccount(run, provider, profileId);
      if (!parked) continue;
      // A project opened after the reconnect: only what parked before it is still blocked on it.
      if (parkedBefore !== undefined && parked.at >= parkedBefore) continue;
      if (this.active.has(run.id) || this.starting.has(run.id)) continue;
      this.store.updateRun(run.id, { parked: undefined });
      this.store.appendEvent(run.id, { type: 'account-reconnected', provider, profileId });
      const continued = this.continueRun(run.id, { text: AUTH_RECONNECTED_PROMPT }, true);
      if (!continued.ok) {
        // Still blocked on something else: the card stays, and a Continue says why.
        this.store.updateRun(run.id, { parked });
        this.store.appendEvent(run.id, { type: 'note', message: `automatic resume could not start — ${continued.error ?? 'unknown'}` });
        continue;
      }
      resumed.push({ runId: run.id, title: run.title });
    }
    // A deferred continuation only enqueues itself; this is the pump for it (as `fireAutoResume`).
    if (resumed.length > 0) void this.pump();
    return resumed;
  }

  /**
   * The disk has room again (the disk guard, runs/disk-guard.ts): retry every run a low-disk
   * refusal stopped — failed, not archived, within a week — on its own branch, under
   * `maxParallel`. A run with an agent session is Continued; one refused before its first
   * session (often before its worktree existed) goes back to the queue whole, as startup
   * recovery does, so it never runs in the repository root. At most `LOW_DISK_RETRY_LIMIT`
   * times per run (`lowDiskRetries`, persisted), so a task that fills the disk itself does not
   * loop; a dispatched child is never retried, since its parent already heard it failed.
   */
  async retryLowDiskRefused(now = Date.now()): Promise<number> {
    if (this.disposed) return 0;
    this.pruneLowDiskRetryNoted(now);
    let retried = 0;
    for (const run of this.store.listRuns()) {
      if (!isLowDiskRetryable(run, now) || this.active.has(run.id) || this.starting.has(run.id)) continue;
      // Spent only on a retry that starts: a refused Continue keeps its turn for the next pass.
      const spend = () => this.store.updateRun(run.id, { lowDiskRetries: (run.lowDiskRetries ?? 0) + 1 });
      if (!run.steps.some((step) => step.sessionId)) {
        spend();
        for (const step of run.steps) {
          if (step.status !== 'pending' && step.status !== 'done') this.store.updateStep(run.id, step.id, { status: 'pending' });
        }
        this.store.updateRun(run.id, { status: 'queued', error: undefined, finishedAt: undefined, startedAt: undefined, currentStepId: undefined });
        const requeued = this.store.getRun(run.id);
        if (requeued) await this.reviveQueuedRun(requeued, LOW_DISK_RETRY_NOTE);
        retried++;
        continue;
      }
      const continued = this.continueRun(run.id, { text: LOW_DISK_RETRY_PROMPT }, true);
      if (!continued.ok) {
        this.store.appendEvent(run.id, { type: 'note', message: `automatic retry after freeing disk could not start — ${continued.error ?? 'unknown'}` });
        continue;
      }
      spend();
      this.store.appendEvent(run.id, { type: 'note', message: LOW_DISK_RETRY_NOTE });
      retried++;
    }
    if (retried > 0) void this.pump();
    return retried;
  }

  /** Forget announced retries of runs that are gone, archived, settled otherwise, or past their
   *  retry window or cap — only a refused run awaiting its retry needs the entry. */
  private pruneLowDiskRetryNoted(now = Date.now()): void {
    for (const runId of this.lowDiskRetryNoted.keys()) {
      const run = this.store.getRun(runId);
      // A live run may be between its two checks of one refusal: its entry still dedupes the note.
      if (this.active.has(runId) || this.starting.has(runId)) continue;
      if (!run || !isLowDiskRetryable(run, now)) this.lowDiskRetryNoted.delete(runId);
    }
  }

  /** Below the disk floor, reclaim finished worktrees before this run is refused for it, and say
   *  so in its history (disk-space.ts `ensureDiskRoom`). Never throws. */
  private async makeDiskRoom(runId: string, path: string | undefined): Promise<void> {
    if (!path) return;
    await ensureDiskRoom(path, {
      onReclaimed: (reclaim) => this.store.appendEvent(runId, { type: 'note', message: diskReclaimNote(reclaim) }),
      // About to be refused: say whether it comes back on its own, only when it really will.
      onStillShort: () => {
        const run = this.store.getRun(runId);
        if (!run || !lowDiskRetryAllowed(run)) return;
        const attempt = (run.lowDiskRetries ?? 0) + 1;
        // Worktree creation and the step launch both check before one refusal: note it once.
        if (this.lowDiskRetryNoted.get(runId) === attempt) return;
        this.pruneLowDiskRetryNoted();
        this.lowDiskRetryNoted.set(runId, attempt);
        this.store.appendEvent(runId, {
          type: 'note',
          message: `cezar retries this task once the disk has room again (automatic retry ${attempt} of ${LOW_DISK_RETRY_LIMIT})`,
        });
      },
    }).catch(() => undefined);
  }

  /** Retire a pending resume — timer, deadline and counter. The counter goes too because every
   *  caller is a fresh epoch: a human Continue, or a resume that re-stamps its own count. */
  private clearAutoResume(runId: string): void {
    const timer = this.autoResumeTimers.get(runId);
    if (timer) clearTimeout(timer);
    this.autoResumeTimers.delete(runId);
    const run = this.store.getRun(runId);
    if (!run) return;
    if (
      run.autoResumeAt !== undefined ||
      run.autoResumeAttempts !== undefined ||
      run.autoResumeReason !== undefined ||
      run.autoResumeAccount !== undefined ||
      run.autoResumeWindowOpen !== undefined
    ) {
      this.store.updateRun(runId, {
        autoResumeAt: undefined,
        autoResumeAttempts: undefined,
        autoResumeReason: undefined,
        autoResumeAccount: undefined,
        autoResumeWindowOpen: undefined,
      });
    }
  }

  /** Reclaim finished worktrees beyond the keep-limit (#483) — directory only,
   *  `cez/<id8>` branch kept. Best-effort; a failure never affects run
   *  lifecycle. `review`/live runs are excluded by the selector. */
  /** The latest terminal retention pass — tests await it before pinning refs it may sweep. */
  private retentionPass: Promise<void> = Promise.resolve();
  private archivedRetentionAt = 0;
  private async enforceRetention(): Promise<void> {
    try {
      await sweepWorktreeBacklog(this.repoRoot, this.store, {lifecycle: this.lifecycle, isLive: (id) => this.isActive(id)});
      if (Date.now() - this.archivedRetentionAt < ARCHIVED_RETENTION_MS) return;
      this.archivedRetentionAt = Date.now();
      const archived = await enforceArchivedTaskRetention(this.repoRoot, this.store, {lifecycle: this.lifecycle, isLive: (id) => this.isActive(id)});
      // A deleted pull-request head run's `refs/cezar/pr/<n>` goes with it, as on `DELETE /runs/:id`.
      if (archived.deleted.length > 0) await this.sweepPrHeadRefs();
    } catch {
      // retention is best-effort; swallow so terminal transitions never break.
    }
  }

  /**
   * Reclaim these runs' worktrees now — archive frees disk (branch kept, Continue restores it).
   * Queued behind the retention pass in flight, after a beat so the task's stopped terminals have
   * exited; a tree still in use is retried by the hourly sweep (archived trees go regardless of age).
   */
  reclaimWorktreesOf(runIds: readonly string[]): Promise<string[]> {
    if (this.disposed || runIds.length === 0) return Promise.resolve([]);
    let out: string[] = [];
    this.retentionPass = this.retentionPass.then(async () => {
      if (this.disposed) return;
      await new Promise((resolve) => setTimeout(resolve, ARCHIVE_RECLAIM_DELAY_MS));
      // Re-read per run right before removal: an unarchive inside the delay keeps the tree.
      const keep = (id: string) => this.isActive(id) || this.store.getRun(id)?.archived !== true;
      // Archiving is the user's own ask to free the tree: no grace period; content checks still hold.
      out = await reclaimSelectedWorktrees(this.repoRoot, this.store, runIds, {lifecycle: this.lifecycle, isLive: keep, graceMs: 0});
    }).catch(() => undefined);
    return this.retentionPass.then(() => out);
  }

  private restoresInFlight = new Map<string, Promise<boolean>>();
  /**
   * Bring back a reclaimed task's worktree for the one surface that needs a checkout — publishing
   * its PR (the PR route and the draft-PR gate) — from its kept branch (spec
   * 2026-11-19-worktree-disk-usage). The note it appends is activity, so the next sweep leaves the
   * restored tree alone. True when the tree exists afterwards.
   */
  restoreReclaimedWorktree(runId: string): Promise<boolean> {
    const run = this.store.getRun(runId);
    if (!run?.worktreePath) return Promise.resolve(false);
    if (existsSync(run.worktreePath)) return Promise.resolve(true);
    if (!run.worktreeReclaimedAt) return Promise.resolve(false);
    let pending = this.restoresInFlight.get(runId);
    if (!pending) {
      pending = restoreReclaimedForPublish(this.repoRoot, this.store, runId)
        .then((restored) => {
          if (restored) this.store.appendEvent(runId, { type: 'note', message: 'worktree restored from its branch' });
          const now = this.store.getRun(runId);
          return !!now?.worktreePath && existsSync(now.worktreePath);
        })
        .catch(() => false)
        .finally(() => this.restoresInFlight.delete(runId));
      this.restoresInFlight.set(runId, pending);
    }
    return pending;
  }

  private retentionScheduled = false;
  /** One retention pass on the next tick, however many runs finished in this one (#2003). */
  scheduleRetention(periodic = false): void {
    // Only the quarter-hourly tick is throttled for the archived pass; any other trigger runs it.
    if (!periodic) this.archivedRetentionAt = 0;
    if (this.retentionScheduled || this.disposed) return;
    this.retentionScheduled = true;
    setImmediate(() => {
      // Queued behind the pass in flight (as `dropActive`'s is): two passes on one id clobber its
      // `reclaimsInFlight` entry, the guard a Continue waits on (27d2e432). Never rejects.
      this.retentionPass = this.retentionPass.then(() => {
        this.retentionScheduled = false;
        return this.disposed ? undefined : this.enforceRetention();
      });
    });
  }

  /** Last live-refresh namer inputs per run — unchanged inputs skip the call. */
  private lastNamerKey = new Map<string, string>();
  /** The live-refresh namer call still pending per run — one at a time (#1252). */
  private namerInFlight = new Map<string, Promise<unknown>>();

  /**
   * Acquire the one-at-a-time lease for runs executing in `repoRoot`.
   *
   * A lease waiter is idle, so it parks in `waiting` and gives its
   * `maxParallel` slot back (the #347 rule): isolated worktrees keep using
   * every configured slot while root runs line up. The store status stays
   * `running` — only the queue's busy count changes, so the GUI never shows a
   * lease-blocked run as awaiting user input.
   *
   * The lease is held for the run's whole lifetime, including the idle
   * `waiting` parks between agent turns. A parked session is still live and
   * writes to the working tree the moment it resumes, so handing the tree to
   * another run there would reintroduce the concurrent-edit bug (#438) this
   * lease exists to prevent.
   *
   * Returns false when the run was cancelled while waiting: the lease was
   * never granted and the caller must not touch the working tree.
   */
  /**
   * Give the exclusive working-tree lease back while an in-place run is parked. Only the run that
   * holds one has anything to give (a worktree run never acquired it; `CEZ_DISABLE_REPO_LOCK=1`
   * never granted it). The first live dispatch tree found the gap: a commander running in the
   * repo working tree parked as a monitor for the whole life of its children — slot-exempt, so
   * the queue looked free — while every other in-place task waited on a lease nobody was using.
   *
   * Scoped to runs in a DISPATCH TREE, deliberately. Handing the tree to another run mid-park is
   * a real weakening of #438: the parked session stays live, and its context still describes the
   * files as they were, so it can edit over work another task did while it sat. A dispatch tree
   * has no alternative — its commander parks for as long as its children take, and that is the
   * deadlock above — but an ordinary in-place run parking on `CEZ:ASK` does: keep the lease, as it
   * always has. That is also what makes "a run with no dispatch is untouched" true of this path.
   * `resumeRepoRoot` tells the resuming agent the tree may have moved.
   */
  private parkRepoRoot(runId: string, state: ActiveRun): void {
    if (!this.dispatchOf(runId)) return;
    if (state.cwd !== this.repoRoot || !state.releaseRepoRoot) return;
    state.releaseRepoRoot();
    state.releaseRepoRoot = undefined;
    state.repoRootParked = true;
    this.store.appendEvent(runId, {
      type: 'note',
      stepId: state.currentStepId,
      message: 'parked — released the repository working tree so other in-place tasks can run; it is taken back before this task resumes',
    });
  }

  /**
   * The fast counterpart of `resumeRepoRoot`: a tree nobody holds or waits for is taken back on
   * the spot, so the common wake-up (no other in-place task ran meanwhile) resumes the session
   * synchronously — the #347 guarantee that a parked run's resume never queues behind anything.
   */
  private claimFreeRepoRoot(state: ActiveRun, runId?: string): boolean {
    if (this.repoRootBusy > 0 || state.cancelled) return false;
    state.releaseRepoRoot = this.chainRepoRoot(runId).release;
    state.repoRootParked = false;
    return true;
  }

  /** Chain one more lease onto the tail. `previous` settles when every earlier lease is released;
   *  `release` hands the tree on (idempotent — a lease dropped mid-wait releases exactly once). */
  private chainRepoRoot(owner?: string): { previous: Promise<void>; release: () => void } {
    const previous = this.repoRootTail;
    if (owner) this.repoRootOwners.push(owner);
    let resolve: () => void = () => undefined;
    this.repoRootTail = new Promise<void>((r) => {
      resolve = r;
    });
    this.repoRootBusy += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.repoRootBusy -= 1;
      if (owner) {
        const at = this.repoRootOwners.indexOf(owner);
        if (at >= 0) this.repoRootOwners.splice(at, 1);
      }
      resolve();
    };
    return { previous, release };
  }

  /** The note for a run about to wait on the tree: names the task directly ahead of it (#2396). */
  private repoRootWaitNote(): string {
    const ahead = this.repoRootOwners[this.repoRootOwners.length - 1];
    return ahead
      ? `waiting for task ${ahead.slice(0, 8)} to release the repository working tree`
      : 'waiting for exclusive access to the repository working tree';
  }

  /**
   * The counterpart of `parkRepoRoot`: wait for the tree before the parked session resumes.
   *
   * Reaching here at all means somebody else holds or wants the tree, so it may have been edited
   * while this run sat parked and this session's context predates that. Said twice — in the
   * transcript below, and to the agent itself (`REPO_ROOT_RESUMED_NOTE`, delivered by
   * `deliverMessage` ahead of the message the run woke for) — rather than left for it to discover
   * by clobbering the other task's work.
   */
  private async resumeRepoRoot(runId: string, state: ActiveRun): Promise<boolean> {
    this.store.appendEvent(runId, {
      type: 'note',
      stepId: state.currentStepId,
      message: this.repoRootBusy > 0 ? this.repoRootWaitNote().replace(/^waiting/, 'resuming — waiting') : 'resuming — waiting for exclusive access to the repository working tree',
    });
    try {
      const acquired = await this.acquireRepoRoot(runId, state);
      if (acquired) state.repoRootParked = false;
      return acquired;
    } finally {
      state.repoRootResume = undefined;
    }
  }

  private async acquireRepoRoot(runId: string, state: ActiveRun): Promise<boolean> {
    // `cancel()` can land between the run going `running` and reaching here,
    // while `interrupt` is still the default no-op — never enter the chain.
    if (state.cancelled) return false;
    const { previous, release } = this.chainRepoRoot(runId);
    // Until `previous` resolves this run does not own the tree yet, so a drop
    // during the wait must not hand the tree to the next waiter — chain our
    // release behind `previous` instead of resolving the tail early.
    state.releaseRepoRoot = () => {
      void previous.then(release);
    };
    let abort: () => void = () => undefined;
    const cancelled = new Promise<void>((resolve) => {
      abort = resolve;
    });
    const parked = state.interrupt;
    state.interrupt = () => {
      parked();
      abort();
    };
    this.waiting.add(runId);
    this.releaseSlot();
    try {
      await Promise.race([previous, cancelled]);
    } finally {
      state.interrupt = parked;
      this.waiting.delete(runId);
    }
    if (state.cancelled) return false;
    state.releaseRepoRoot = release;
    return true;
  }

  /**
   * Put a queued run that never started on another agent and account list, as if it had been
   * started there (the Cost converter re-routed through a workspace's accounts). False when it
   * already started, left the queue or is starting.
   */
  rerouteQueued(runId: string, route: Pick<StartRunInput, 'runner' | 'agentProfile' | 'model' | 'reasoningEffort' | 'managerAgent'>): boolean {
    const run = this.store.getRun(runId);
    if (!run || run.status !== 'queued' || !this.queue.includes(runId) || this.starting.has(runId) || this.active.has(runId)
      || run.steps.some((step) => step.startedAt)) return false;
    const binding = route.runner ? this.bindApiKeySelection(route.runner, route.agentProfile) : undefined;
    const selection = {
      runner: route.runner,
      agentProfile: route.agentProfile,
      agentProfileAddedAt: undefined,
      agentProfileIncarnation: undefined,
      ...binding,
      model: agentModelsLocked(this.repoRoot) ? undefined : route.model,
      reasoningEffort: agentModelsLocked(this.repoRoot) ? undefined : route.reasoningEffort,
    };
    const managerAgent = route.managerAgent;
    const fallbackPolicy = managerAgent?.fallback && managerAgent.managerId
      ? managerFallbackPolicy(managerAgent.fallback, managerAgent.managerId, managerAgent.routed === true, managerAgent.modelExplicit)
      : ((policy) => (policy.enabled ? policy : undefined))(getAgentFallbackPolicySync(this.repoRoot));
    this.store.updateRun(runId, { ...selection, fallbackPolicy, requireAgentProfile: undefined, accountPinnedByUser: undefined, queueWaitReason: undefined });
    const job = this.pendingJobs.get(runId);
    if (job) this.pendingJobs.set(runId, { ...job, input: { ...job.input, ...selection } });
    if (managerAgent) this.store.appendEvent(runId, { type: 'lifecycle', tone: 'info', message: managerAgent.note });
    this.onQueueHoldChange();
    void this.pump();
    return true;
  }

  /**
   * Start a queued run over the workspace, project and Manager capacity limits — the queued
   * placeholder's "Start now". Account holds still apply, including before the first routing sweep.
   */
  async startNow(runId: string): Promise<'started' | 'not-queued' | 'held'> {
    if (!this.queue.includes(runId)) return 'not-queued';
    await this.pendingJobs.get(runId)?.admission;
    await this.refreshAccounts();
    const accounts = this.accountStore ?? defaultAgentAccountStore();
    const [endpointHolds, { defaultRunner }] = await Promise.all([loadApiKeyHolds(accounts), loadConfig(this.repoRoot)]);
    // The run may have started or been cancelled while reading account state.
    if (!this.queue.includes(runId)) return 'not-queued';
    const run = this.store.getRun(runId);
    if (run) {
      const holds = this.semaphore.accountHolds();
      const route = this.managerRoute(run, holds, accounts, this.semaphore.accountLoad(), endpointHolds);
      if (route.kind !== 'move' && blocksStartNow(this.queueAccountWait(
        run, holds, accounts, defaultRunner, endpointHolds, route.kind === 'wait' ? route.reason : undefined,
      ))) {
        this.startNowRequested.delete(runId);
        return 'held';
      }
    }
    this.startNowRequested.add(runId);
    void this.pump();
    return 'started';
  }

  /**
   * Cancel a run — and, when it commands any, its whole subtree first (spec
   * 2026-09-10-dispatch §Engine, `cancelDescendants` — the third budget brake).
   *
   * Depth-first and children-before-parent: a parent cancelled while its children kept working
   * would be a cost brake that stops the one run that was only supervising. The answer is still
   * this run's own — a cascade that cancelled nothing must not make `cancel` claim it did.
   */
  cancel(runId: string): boolean {
    if (!this.active.get(runId)?.switchingAgent && this.lifecycle.isBlocked(runId)) return false;
    this.cancelDescendants(runId, new Set([runId]));
    return this.cancelOne(runId);
  }

  /** A fresh Continue cancelled before it opened never needs its instruction again. */
  private dropFreshPrompts(runId: string): void {
    for (const step of this.store.getRun(runId)?.steps ?? []) {
      if (step.freshPrompt !== undefined) this.store.updateStep(runId, step.id, { freshPrompt: undefined });
    }
  }

  /** One run's cancellation, with no regard for a hierarchy — what `cancel` has always done. */
  private cancelOne(runId: string): boolean {
    // Still waiting in the queue: just drop it there.
    const queuedAt = this.queue.indexOf(runId);
    if (queuedAt >= 0) {
      this.queue.splice(queuedAt, 1);
      this.pendingJobs.delete(runId);
      this.pendingBranchNames.delete(runId);
      this.cancelPendingHandoff(runId);
      this.startNowRequested.delete(runId);
      this.dropFreshPrompts(runId);
      this.store.updateRun(runId, { status: 'cancelled', finishedAt: new Date().toISOString() });
      this.noteUserAction(runId, { type: 'lifecycle', message: 'cancelled while queued' });
      // The driver never ran, so its own release rule did not either.
      if (this.store.getRun(runId)?.harness) releaseLedgerIssueClaimUnlessParked(this.dataDir, runId);
      // A queued run never entered `active`, so it never reaches `dropActive` — the one terminal
      // transition that misses the settle hook. Without this a parent waiting on a child the user
      // cancelled from the queue would wait for a report nobody would ever send.
      this.reportSettledChildToParent(runId);
      return true;
    }
    const state = this.active.get(runId);
    if (!state) {
      const run = this.store.getRun(runId);
      if (run?.status === 'queued' && run.fallbackEpisode?.pending) {
        this.store.updateRun(runId, {
          status: 'cancelled', finishedAt: new Date().toISOString(),
          fallbackEpisode: { attempted: run.fallbackEpisode.attempted, done: true },
        });
        this.noteUserAction(runId, { type: 'lifecycle', message: 'cancelled while selecting a fallback agent' });
        this.reportSettledChildToParent(runId);
        return true;
      }
      if (run && isIdleParked(run) && !this.starting.has(runId)) {
        const finishedAt = new Date().toISOString();
        for (const step of run.steps) {
          if (step.status === 'running' || step.status === 'waiting') this.store.updateStep(runId, step.id, { status: 'cancelled', finishedAt });
        }
        this.store.updateRun(runId, { status: 'cancelled', finishedAt, currentStepId: undefined });
        this.noteUserAction(runId, { type: 'lifecycle', message: 'run cancelled' });
        return true;
      }
      // Dequeued but not yet registered: a continuation awaits its lifecycle gate first (#1495).
      // Refusing here let the run start right after the user cancelled it.
      if (!this.starting.has(runId)) {
        // A failed run with a resume booked is the one idle run Cancel still has work on: the
        // resume (a usage-limit wait or a transient retry), so it — and a cancelled parent — stops it.
        const run = this.store.getRun(runId);
        if (run?.status !== 'failed' || (run.autoResumeAt === undefined && !this.autoResumeTimers.has(runId))) return false;
        return this.cancelAutoResume(runId);
      }
      this.cancelledStarting.add(runId);
      this.cancelPendingHandoff(runId);
      this.dropFreshPrompts(runId);
      this.store.updateRun(runId, { status: 'cancelled', finishedAt: new Date().toISOString(), currentStepId: undefined });
      this.noteUserAction(runId, { type: 'lifecycle', message: 'run cancelled' });
      if (this.store.getRun(runId)?.harness) releaseLedgerIssueClaimUnlessParked(this.dataDir, runId);
      return true;
    }
    if (state.switchingAgent) {
      this.pendingJobs.delete(runId);
      this.cancelPendingHandoff(runId);
      this.store.updateRun(runId, { status: 'cancelled', finishedAt: new Date().toISOString(), currentStepId: undefined });
      this.noteUserAction(runId, { type: 'lifecycle', message: 'run cancelled during agent switch' });
      return true;
    }
    state.cancelled = true;
    // A Continue posted after an earlier cancel of this owner is cancelled too.
    state.continueOnDrop = undefined;
    this.clearIdleTimer(state);
    try {
      state.interrupt();
    } catch {
      // Cancellation is terminal even if a provider's interrupt hook is already tearing down.
    }
    this.interruptLiveWork(state);
    // A Continue still waiting for the tree has touched nothing: `runContinuation` puts the
    // task back to its settled status when the wait aborts (#2396), so it is not cancelled.
    if (state.continuationWait) return true;
    const finishedAt = new Date().toISOString();
    for (const step of this.store.getRun(runId)?.steps ?? []) {
      if (step.status === 'running' || step.status === 'waiting') {
        this.store.updateStep(runId, step.id, { status: 'cancelled', finishedAt });
      }
    }
    this.store.updateRun(runId, { status: 'cancelled', finishedAt, currentStepId: undefined });
    this.noteUserAction(runId, { type: 'lifecycle', message: 'run cancelled' });
    // A startup wedge has no provider session to reap, so release its slot immediately. Once a
    // session has opened, keep the slot until its interrupt/teardown settles; admitting a
    // replacement while a non-cooperative provider is still alive would violate maxParallel.
    // Concurrent harness reviewers live only in `liveSessions`, never in `state.session`.
    if (!state.sessionEverOpened || (!state.session && state.liveSessions.size === 0)) {
      this.dropActive(runId, state);
    } else this.armCancellationGrace(runId, state);
    return true;
  }

  /** A Finish/Cancel note that must not abort the action: a project deleted from disk throws
   *  ENOENT here (#1105), and End session then 500'd forever with the agent still alive.
   *  Swallows (and logs) every write error, not only ENOENT — the action outranks its note. */
  private noteUserAction(runId: string, event: Parameters<RunStore['appendEvent']>[1]): void {
    try {
      this.store.appendEvent(runId, event);
    } catch (err) {
      console.error(`[cez] could not record "${event.type}" for ${runId.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private cancelPendingHandoff(runId: string): void {
    this.pendingContinuations.delete(runId);
    const run = this.store.getRun(runId);
    const handoff = run?.agentSwitch;
    if (!run || !handoff?.continuationStepId) return;
    const step = run.steps.find((candidate) => candidate.id === handoff.continuationStepId);
    if (step?.status !== 'pending') return;
    this.store.updateStep(runId, step.id, { status: 'cancelled', finishedAt: new Date().toISOString() });
    this.store.updateRun(runId, { agentSwitch: { ...handoff, continuationStepId: undefined, continuationInput: undefined } });
  }

  private armCancellationGrace(runId: string, state: ActiveRun): void {
    if (state.cancellationTimer) clearTimeout(state.cancellationTimer);
    state.cancellationTimer = setTimeout(() => {
      if (this.active.get(runId) !== state || !state.cancelled) return;
      const sessions = new Set(state.liveSessions);
      if (state.session) sessions.add(state.session);
      if (sessions.size === 0) return;
      for (const session of sessions) session.hardStop?.();
      const reapSettled = () => {
        if (this.active.get(runId) === state && state.cancelled) this.dropActive(runId, state);
      };
      // Wait for every reviewer. A confirmed process exit is enough for that session even
      // when a descendant holds its stdout open and the result never settles (#1929).
      const stopped = [...sessions].map((session) => session.processExited
        ? Promise.race([session.result, session.processExited])
        : session.result);
      void Promise.allSettled(stopped).then(reapSettled);
    }, CANCEL_GRACE_MS);
    state.cancellationTimer.unref?.();
  }

  /** Process-local proof, not merely a deadline left in the run record. */
  hasScheduledAutoResume(runId: string): boolean {
    return this.autoResumeTimers.has(runId);
  }

  /** Removal waits for the captured provider result, never merely the cancel flag. */
  async cancelAndWait(runId: string): Promise<boolean> {
    const state = this.active.get(runId);
    const result = state?.session?.result;
    if (!this.isActive(runId)) return true;
    if (!this.cancel(runId)) return false;
    // A run cancelled while `starting` has no session yet: it leaves once its gate await returns.
    if (!result) return this.cancelledStarting.has(runId) ? this.waitInactive(runId, 10_000) : !this.isActive(runId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = await Promise.race([
      result.then(() => true, () => true),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 10_000); }),
    ]);
    if (timer) clearTimeout(timer);
    return settled && !this.isActive(runId);
  }

  private async waitInactive(runId: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.isActive(runId) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    return !this.isActive(runId);
  }

  private parkLifecycle(runId: string, state: ActiveRun, operationId?: string): void {
    this.clearIdleTimer(state); this.clearAutosaveTimer(state); this.clearMonitoringWakeTimer(state, runId); this.clearMonitoringLivenessTimer(state);
    state.releaseWorktree?.();
    state.releaseRepoRoot?.();
    this.active.delete(runId); this.starting.delete(runId); this.waiting.delete(runId);
    this.monitoring.delete(runId); this.unitParents.delete(runId); this.forgetMonitoredPr(runId);
    this.store.updateRun(runId, {status: 'waiting', error: `Worktree scripts need attention${operationId ? ` (${operationId})` : ''}`});
    this.store.appendEvent(runId, {type: 'note', message: `Worktree preparation paused${operationId ? ` — operation ${operationId}` : ''}; use Worktrees settings to Retry, Start task anyway, or Cancel task.`});
    this.releaseSlot();
  }

  isActive(runId: string): boolean {
    const run = this.store.getRun(runId);
    return this.active.has(runId) || this.starting.has(runId) || this.queue.includes(runId)
      || (!this.disposed && run?.status === 'queued' && run.fallbackEpisode?.pending === true);
  }

  /**
   * Fold a queued run's persisted prompt — `run.task` plus everything stacked
   * onto it (#472) — into the job input that is about to execute.
   *
   * Called from `pump()` immediately before `execute()`, which makes the RECORD
   * the single source of truth for a queued run's prompt. Before this, the
   * executing copy lived in `pendingJobs` (memory) while the record held a
   * second one, so an edit that PATCHed the record silently did nothing until a
   * restart. `recover()` rebuilds through the same helper, so both paths agree.
   *
   * **Read-only, and that is load-bearing.** It composes into the in-memory
   * `input` and never writes the folded string back to `RunRecord.task`; the
   * task and its stack stay separate on disk for the life of the run. Writing
   * back would re-append the whole stack on every recovery and compound without
   * bound — asserted directly by a test.
   */
  private hydrateQueuedInput(runId: string, input: StartRunInput): StartRunInput {
    const run = this.store.getRun(runId);
    if (!run) return input;
    const stack = run.queuedMessages ?? [];

    const task = [run.task, ...stack.map((m) => m.text)]
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .join('\n\n');

    // Keep the original in-memory blocks for a live process (including the
    // best-effort case where persistence failed). Recovery has no such copy,
    // so rebuild it from the durable task-image URLs.
    const images = input.images?.length
      ? input.images
      : this.readPersistedAttachments(runId, run.taskImages ?? [], 'task').blocks;
    const stackedImages = this.readPersistedAttachments(
      runId,
      stack.flatMap((m) => m.images ?? []),
      'queued',
    ).blocks;

    return {
      ...input,
      task,
      ...(run.harness ? { harness: { ...input.harness, issueId: run.harness.issueId } } : {}),
      ...(images.length ? { images } : { images: undefined }),
      ...(stackedImages.length ? { stackedImages } : { stackedImages: undefined }),
    };
  }

  /** Apply edits and messages made while a restart continuation waits for
   * capacity. The durable record remains the source of truth, just as it is for
   * an ordinary queued workflow (#472), so a second restart reconstructs and
   * hydrates the same amendments instead of dropping them. */
  private hydrateQueuedContinuation(
    runId: string,
    continuation: PendingContinuation,
  ): PendingContinuation & {
    persistedImages: ContentBlock[];
    persistedAttachments: PersistedAttachment[];
  } {
    const run = this.store.getRun(runId);
    if (!run) {
      return { ...continuation, persistedImages: [], persistedAttachments: [] };
    }
    const stack = run.queuedMessages ?? [];
    // The newest instructions win, labelled by age — not the first objective as "current".
    const later = laterInstructions(this.store.readEvents(runId), run.task, CEZAR_OPENINGS);
    const prompt = resumeWithContext(continuation.prompt, run.task, later, stack.map((message) => message.text));
    const persisted = this.readPersistedAttachments(
      runId,
      stack.flatMap((message) => message.images ?? []),
      'queued',
    );
    const opening = this.readPersistedAttachments(runId, continuation.attachmentUrls ?? [], 'continue');
    return {
      ...continuation,
      prompt,
      persistedImages: [...opening.blocks, ...persisted.blocks],
      persistedAttachments: [...opening.attachments, ...persisted.attachments],
    };
  }

  /** Where `persistAttachment` writes a run's pasted files. */
  private attachmentsDir(runId: string): string {
    return join(this.dataDir, 'runs', `${runId}-images`);
  }

  /**
   * Re-read persisted attachments at dequeue/restart (#472): an image comes back as a viewable
   * block AND a path, a file (#950) as a path only. The branch is on the NAME's extension, never
   * on which list the URL came from — images and files share one list, and re-encoding a `.pdf`
   * into a base64 image block is a message no backend can accept.
   *
   * A file is still `stat`-checked here rather than trusted: an attachment the user deleted must
   * drop out of the paths handed to the agent, exactly as a missing image does.
   */
  private readPersistedAttachments(
    runId: string,
    urls: string[],
    kind: 'task' | 'queued' | 'continue',
  ): PersistedAttachments {
    const blocks: ContentBlock[] = [];
    const attachments: PersistedAttachment[] = [];
    for (const url of urls) {
      const name = url.split('/').pop();
      if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) continue;
      const path = join(this.attachmentsDir(runId), name);
      try {
        if (isImageAttachmentName(name)) {
          const data = readFileSync(path);
          blocks.push({
            type: 'image',
            source: { type: 'base64', media_type: mediaTypeFor(name), data: data.toString('base64') },
          });
        } else if (!existsSync(path)) {
          throw new Error('missing');
        }
        attachments.push({ name, url, path });
      } catch {
        // Degrade, never fail the boot (AGENTS.md): the user deleted `.ai/cezar/`
        // or the file is unreadable — start with the text and say which attachment went.
        this.store.appendEvent(runId, {
          type: 'note',
          message: `${kind} attachment ${name} could not be read — starting without it`,
        });
      }
    }
    return { blocks, attachments };
  }

  /**
   * Still waiting for a slot? Checked against the engine's own queue rather than
   * the record's `status` (#472): the record is written by `execute()` a tick
   * after `pump()` dequeues, so a status read can see `queued` for a run that has
   * already started. The pending maps are deleted synchronously at dequeue, so
   * they are the authoritative answer for "can this prompt still be amended".
   */
  private isQueued(runId: string): boolean {
    return this.pendingJobs.has(runId) || this.pendingContinuations.has(runId);
  }

  /** A queued prompt is editable, unless this is a harness run resuming from its ledger: the
   *  driver reads its brief from there, so an edit would change what the reviewers judge without
   *  the implementer ever seeing it. */
  private promptEditable(runId: string): boolean {
    const run = this.store.getRun(runId);
    return this.isQueued(runId) && (!run?.harness || readLedger(this.dataDir, runId).status === 'missing');
  }

  /** Split a pasted message into the persisted shape a stacked message holds. */
  private toQueuedMessage(runId: string, content: PastedContent[]): QueuedMessage {
    const text = content
      .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    const images = this.persistPastedAttachments(runId, content).map((saved) => saved.url);
    return {
      id: randomUUID(),
      text,
      ...(images.length ? { images } : {}),
      createdAt: new Date().toISOString(),
    };
  }

  /**
   * Append a prompt message onto a still-queued run (#472). Returns the stored
   * entry, or null when the run has already started — the caller then falls
   * through to `deferMessage`.
   */
  enqueueMessage(runId: string, content: PastedContent[]): QueuedMessage | null {
    if (!this.promptEditable(runId)) return null;
    const run = this.store.getRun(runId);
    if (!run) return null;
    const message = this.toQueuedMessage(runId, content);
    this.store.updateRun(runId, { queuedMessages: [...(run.queuedMessages ?? []), message] });
    return message;
  }

  /** Edit a stacked message in place. Omitted fields retain their current value. */
  editQueuedMessage(
    runId: string,
    msgId: string,
    edit: { text?: string; images?: PastedContent[] },
  ): QueuedMessage | null {
    if (!this.promptEditable(runId)) return null;
    const run = this.store.getRun(runId);
    const stack = run?.queuedMessages;
    if (!stack) return null;
    const at = stack.findIndex((m) => m.id === msgId);
    if (at < 0) return null;
    const current = stack[at]!;
    const replacementImages = edit.images === undefined
      ? current.images
      : this.toQueuedMessage(runId, edit.images).images;
    const replacement: QueuedMessage = {
      id: msgId,
      text: edit.text ?? current.text,
      ...(replacementImages?.length ? { images: replacementImages } : {}),
      createdAt: current.createdAt,
    };
    const next = [...stack];
    next[at] = replacement;
    this.store.updateRun(runId, { queuedMessages: next });
    // Images the edit dropped are now orphans.
    this.dropOrphanImages(runId, stack[at]!.images ?? [], next);
    return replacement;
  }

  /** Remove a stacked message and its now-orphaned attachments. */
  removeQueuedMessage(runId: string, msgId: string): boolean {
    if (!this.promptEditable(runId)) return false;
    const run = this.store.getRun(runId);
    const stack = run?.queuedMessages;
    if (!stack) return false;
    const target = stack.find((m) => m.id === msgId);
    if (!target) return false;
    const next = stack.filter((m) => m.id !== msgId);
    this.store.updateRun(runId, { queuedMessages: next });
    this.dropOrphanImages(runId, target.images ?? [], next);
    return true;
  }

  /**
   * Delete image files no longer referenced by anything (#472). Best effort — a
   * leftover file is harmless and goes with the run. Never touches a URL still
   * referenced by another stacked entry or by the initial prompt's `taskImages`.
   */
  private dropOrphanImages(runId: string, candidates: string[], stack: QueuedMessage[]): void {
    if (!candidates.length) return;
    const run = this.store.getRun(runId);
    const referenced = new Set([
      ...(run?.taskImages ?? []),
      ...stack.flatMap((m) => m.images ?? []),
    ]);
    for (const url of candidates) {
      if (referenced.has(url)) continue;
      const name = url.split('/').pop();
      // Defend the join against a crafted URL: only a bare file name may be deleted.
      if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) continue;
      try {
        rmSync(join(this.dataDir, 'runs', `${runId}-images`, name), { force: true });
      } catch {
        /* best effort */
      }
    }
  }

  /**
   * Edit the initial prompt of a still-queued run (#472). Re-derives the
   * heuristic title and the PR/issue chips, but never re-runs the LLM namer —
   * it already fired at creation and a second model call per edit is unjustified.
   */
  editTask(runId: string, task: string): boolean | 'missing-issue' {
    if (!this.promptEditable(runId)) return false;
    const run = this.store.getRun(runId);
    if (!run) return false;
    const workflow = this.pendingJobs.get(runId)?.workflow;
    const skillHint = workflow?.steps.find((s) => stepKind(s) === 'agent' && s.skill)?.skill?.trim();
    const forge = forgeTasks(this.repoRoot).kind;
    const refs = refineTaskRefs(extractTaskRefs(task, forge), skillHint);
    // An unchanged reference must not override an API issue binding.
    const oldIssue = extractTaskRefs(run.task, forge).issueNumber;
    const introducedIssue = refs.issueNumber !== undefined
      && !new RegExp(`(?:#\\s*|\\bissue\\s*#?\\s*|/issues/)${refs.issueNumber}\\b`, 'i').test(run.task);
    const issueId = refs.issueNumber !== undefined && (!run.harness?.issueId || oldIssue === Number(run.harness.issueId) || introducedIssue)
      ? String(refs.issueNumber) : run.harness?.issueId;
    if (run.harness?.workflow === HARNESS_FIX_ISSUE && !issueId) return 'missing-issue';
    // Hand-edited titles always win (#389): `user` beats the heuristic, and a
    // `marker` title the agent declared beats it too.
    const keepTitle = run.titleOrigin === 'user' || run.titleOrigin === 'marker';
    this.store.updateRun(runId, {
      task,
      ...(keepTitle || !workflow ? {} : { title: makeRunTitle(task, workflow, undefined, forge) }),
      ...(refs.prNumber !== undefined ? { prNumber: refs.prNumber } : {}),
      ...(refs.issueNumber !== undefined ? { issueNumber: refs.issueNumber } : {}),
      ...(run.harness?.workflow === HARNESS_FIX_ISSUE
        ? { harness: { ...run.harness, issueId } } : {}),
    });
    return true;
  }

  /**
   * Buffer a message that arrived in the gap between dequeue and session-open
   * (#472). `pump()` has already folded the stack and `execute()` is spawning the
   * backend, so there is nothing left to amend and no session to deliver into —
   * without this rung the message would 409, a genuinely dropped message in the
   * feature built to stop dropping them. Flushed as an ordinary follow-up turn
   * the instant the session opens; a run that settles first resumes with it
   * (`redeliverDeferred`).
   *
   * The buffer lives on the manager rather than the `ActiveRun` because the
   * `ActiveRun` does not exist yet for part of this window.
   */
  deferMessage(runId: string, content: PastedContent[], options: SendMessageOptions = {}): boolean {
    // The window spans two sub-states: `starting` (no `ActiveRun` yet) and the
    // longer stretch where the `ActiveRun` exists but the backend is still being
    // spawned. `execute()` deletes the run from `starting` as soon as it builds
    // the state — seconds before the session opens — so checking `starting`
    // alone would reopen exactly the drop this rung exists to close.
    const state = this.active.get(runId);
    const startingUp = (this.starting.has(runId) && !this.cancelledStarting.has(runId)) || (state !== undefined && !state.sessionEverOpened && !state.cancelled);
    // A session gap on a live owner — between workflow steps, or settling after the last turn
    // (landing, review gate: well over ten seconds on a busy Windows host) while the record still
    // says `running`. The next session's open flushes it; `dropActive` resumes with it otherwise
    // (telemetry 1408d7cb). A park (`waiting`: a CI or children wait, the review gate) is not a gap —
    // nothing opens a session there soon, so the message would sit unseen; it answers 409 as before.
    // Unless the parked session itself has ended (`turnSettled`): the record still reads `waiting`
    // through the settle tail, but `dropActive` resumes with the message (telemetry 2a1bd85a).
    const sessionGap = state !== undefined && !state.cancelled && !state.session?.open
      && (!this.waiting.has(runId) || state.turnSettled === true) && !this.lifecycle.isBlocked(runId);
    // A one-shot turn (Cursor print mode) is busy, not closed: hold the message for its end, which
    // resumes the run with it (`redeliverDeferred`). Without this a busy Cursor task 409'd it.
    const busyOneShot = state !== undefined && !state.cancelled && state.session?.open === true
      && state.session.acceptsMessages === false && !this.lifecycle.isBlocked(runId);
    const switching = (state?.switchingAgent || this.cancelledStarting.has(runId)) && this.store.getRun(runId)?.status === 'queued';
    if (!startingUp && !sessionGap && !switching && !busyOneShot) return false;
    this.setDeferred(runId, [...(this.deferredMessages.get(runId) ?? []), content]);
    if (!options.fromEngine) this.deferredFromUser.add(runId);
    // Accepted is the reply's moment; the later flush must not count it twice.
    if (!options.replyNoted && (options.userReply || options.askRequestId)) this.noteAskReply(runId, messageText(content), options.askRequestId);
    return true;
  }

  /** Deliver anything `deferMessage` buffered, once the session is live. */
  private flushDeferred(runId: string): void {
    const pending = this.deferredMessages.get(runId);
    if (!pending?.length) return;
    // Re-buffer whatever the session refused rather than dropping it. `sendMessage`
    // answers false when the session is not open yet — and silently losing a message
    // here would be precisely the failure `deferMessage` exists to prevent. Anything
    // left over is retried by the next session that opens on this run.
    const unsent = pending.filter((content) => !this.sendMessage(runId, content, { replyNoted: true }));
    this.setDeferred(runId, unsent);
  }

  /**
   * Deliver a user message into the run's live claude session (mid-turn or
   * while `waiting`). Returns false when there is no open session — the GUI
   * then offers "Continue" instead.
   */
  sendMessage(runId: string, content: PastedContent[], options: SendMessageOptions = {}): boolean {
    const delivered = this.deliverMessage(runId, content, true, undefined, options.askRequestId) || this.reopenIdleParked(runId, content, options.askRequestId);
    if (delivered) {
      if (!options.replyNoted) this.noteAskReply(runId, messageText(content), options.askRequestId);
      const state = this.active.get(runId);
      if (state) {
        // Whatever reached the session answered the native ask, card or not.
        if (state.nativeAskId) {
          const answered = state.nativeAskId;
          state.nativeAskId = undefined;
          const answer = messageText(content).trim();
          this.store.closeTaskAsks(runId, (ask) => ask.requestId === answered && !ask.closed, { reason: 'answered', at: new Date().toISOString(), ...(answer ? { answer } : {}) });
        }
        state.unmarkedNudged = false;
        state.monitoringWakeups = 0;
        // A human message is attention: the run gets fresh breaker and supervised allowances,
        // as the empty-turn breaker's park note promises.
        state.emptyTurnStreak = 0;
        state.supervisedContinues = 0;
      }
      this.store.updateRun(runId, { monitoringWakeCapReached: undefined });
    }
    return delivered;
  }

  /**
   * A message to an idle park reopens its session exactly as Continue does: to the user the
   * session never closed (spec 2026-11-04-idle-closed-attention-state § Revision).
   */
  private reopenIdleParked(runId: string, content: PastedContent[], askRequestId?: string): boolean {
    const run = this.store.getRun(runId);
    if (!run || !isIdleParked(run) || this.active.has(runId) || this.starting.has(runId)) return false;
    const text = messageText(content);
    if (continuePromptRefusal(text, content)) return false;
    // Close the answered card BEFORE the continuation lists the open ones in its opening prompt.
    if (askRequestId) this.noteAskReply(runId, text, askRequestId);
    return this.continueRun(runId, { text, images: content.filter((block) => block.type !== 'text') }).ok;
  }

  /** Shared live-session delivery. Synthetic scheduler prompts reuse lifecycle
   * bookkeeping without masquerading as user-authored transcript messages. */
  private deliverMessage(
    runId: string,
    content: PastedContent[],
    userAuthored: boolean,
    preparedUserMessage?: PreparedUserMessage,
    /** The ask this message answers: left out of the open-questions block it carries. */
    answering?: string,
  ): boolean {
    if (this.lifecycle.isBlocked(runId)) return false;
    const state = this.active.get(runId);
    // A graph gate/question parked with no session (1c) takes the user's reply as its answer.
    // Only a USER-authored message answers it: a child report or a wake nudge must not approve a gate.
    if (state && !state.cancelled && !state.session?.open && state.graphAnswer && userAuthored) {
      const text = content
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      this.store.appendEvent(runId, { type: 'user-message', stepId: state.currentStepId, text, imageCount: 0, images: [] });
      this.clearPendingAsk(runId);
      const answer = state.graphAnswer;
      state.graphAnswer = undefined;
      answer(text);
      return true;
    }
    if (!state?.session?.open || state.cancelled) return false;
    // A one-shot turn cannot take it: refuse BEFORE the bubble, so `deferMessage` holds it for the
    // turn's end instead of the thread showing a message nothing delivered (live run 78b662fd).
    if (state.session.acceptsMessages === false) return false;
    // Acceptance and execution are separate when an in-place task has yielded the repository
    // lease. Persist the user's message at acceptance time so the thread acknowledges it at once,
    // even if another task holds the tree for minutes. The prepared payload travels through the
    // asynchronous lease wait and is reused for delivery, so attachments and the transcript row
    // are still written exactly once.
    let prepared = preparedUserMessage;
    if (userAuthored && !prepared) {
      const text = content
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      const imageLibraryWrites: Array<() => void> = [];
      const persisted = this.persistPastedAttachments(runId, content, imageLibraryWrites);
      prepared = { text, persisted, imageLibraryWrites };
      this.store.appendEvent(runId, {
        type: 'user-message',
        stepId: state.currentStepId,
        text,
        imageCount: content.filter((b) => b.type === 'image').length,
        images: persisted.map((saved) => saved.url),
      });
    }
    // A parked in-place run gave the working-tree lease back (`parkRepoRoot`). It must own the
    // tree again before its session resumes, and the lease is asynchronous — so the message is
    // ACCEPTED here (the caller's delivery ladder stops, as it would for a sent message) and
    // delivered once the tree is ours. Every wake-up that lands meanwhile rides the same wait.
    if (state.repoRootParked && !(state.repoRootResume === undefined && this.claimFreeRepoRoot(state, runId))) {
      const resume = (state.repoRootResume ??= this.resumeRepoRoot(runId, state));
      void resume.then((acquired) => {
        if (!acquired) return;
        // Another in-place task held the tree while we waited, so this session's picture of it may
        // be stale. Delivered as its own engine message, ahead of the one the run woke for, so a
        // user-authored wake-up stays verbatim in the transcript.
        this.deliverMessage(runId, [{ type: 'text', text: REPO_ROOT_RESUMED_NOTE }], false);
        if (this.deliverMessage(runId, content, userAuthored, prepared, answering)) return;
        // The session closed while we waited: keep the message the way the ladder would.
        // `sendMessage` already recorded the reply when this was accepted.
        if (!this.enqueueMessage(runId, content)) this.deferMessage(runId, content, { replyNoted: true, fromEngine: !userAuthored });
      });
      return true;
    }

    // Persist the attachments so the thread can render them (not just count them) — the same
    // on-disk store + `/images/` route the agent's own screenshots use. `pasted` prefix marks
    // these as user attachments (vs. agent tool screenshots) on disk (#357).
    // The session can still refuse despite reporting open. Commit image library copies
    // only after it accepts; the run-local paths are needed to build the message first.
    const imageLibraryWrites = prepared?.imageLibraryWrites ?? [];
    const persisted = prepared?.persisted ?? [];

    // Tell the agent where the pasted files live on disk (#357): image blocks still ride along
    // so the model can *view* them, but a real path is what lets it *operate* on them (save,
    // `cp`, attach to a GitHub issue/PR) — and it's the only usable reference on backends (codex,
    // opencode) that drop image blocks entirely before reaching the model, and the ONLY reference
    // at all for a non-image attachment (#950), which is why `contentBlocksOf` drops file blocks
    // here rather than letting one reach a backend that has no idea what it is.
    const blocks = contentBlocksOf(content);
    const text = prepared?.text ?? '';
    const slash = leadingSlashSkillName(text);
    const catalog = prepared ? [...(state.skills ?? []), ...getTeamSkillsCached(this.repoRoot)] : [];
    const needsSkills = prepared !== undefined && !prepared.skills && (
      requestedOpenMercatoSkills(slash ? [slash] : [], text).length > 0 ||
      catalog.some((skill) => skill.name === slash || (skill.kind !== 'command' && mentionsSkill(text, skill.name)))
    );
    const runRecord = prepared !== undefined ? this.store.getRun(runId) : undefined;
    const needsPrCheckout = prepared !== undefined && prepared.prCheckoutNote === undefined && workflowChecksOutPr(runRecord?.workflowDef);
    const awaitingPrep = prepared !== undefined && (!prepared.skills || prepared.prCheckoutNote === undefined);
    if (prepared && awaitingPrep && (needsSkills || needsPrCheckout || state.skillMessageDelivery)) {
      const message = prepared;
      const delivery = (state.skillMessageDelivery ?? Promise.resolve()).then(async () => {
        const stillLive = () => this.active.get(runId) === state && state.session?.open && !state.cancelled && !state.finishRequested;
        if (stillLive() && !this.disposed) {
          if (!message.skills) {
            message.skills = needsSkills ? await this.provisionTaskSkills(state, { slash, text }) : NO_TASK_SKILLS;
          }
          if (stillLive() && !this.disposed && message.prCheckoutNote === undefined) {
            const latest = this.store.getRun(runId);
            message.prCheckoutNote = latest ? (await this.refreshPrCheckout(runId, state, latest, text, true)) ?? '' : '';
          }
          if (stillLive() && !this.disposed && this.deliverMessage(runId, content, userAuthored, message, answering)) return;
        }
        if (this.disposed || !this.store.getRun(runId)) return;
        // The message is already in the thread. A replacement session has a new owner and may
        // have been closed by Finish, so retry only on an explicit user action.
        this.store.appendEvent(runId, { type: 'lifecycle', message: 'the session closed while preparing the message. Continue the task to retry it.' });
      }).catch(() => {
        this.store.appendEvent(runId, { type: 'lifecycle', message: 'a message could not be delivered after preparing its context' });
      });
      state.skillMessageDelivery = delivery;
      void delivery.then(() => {
        if (state.skillMessageDelivery === delivery) state.skillMessageDelivery = undefined;
      });
      return true;
    }
    const expanded = userAuthored ? expandRegistrySlashSkill(
      blocks, state.skills ?? [], (state.sessionBackend ?? this.store.getRun(runId)?.runner) as RunnerId | undefined, prepared?.skills?.missingShared,
    ) : blocks;
    const withPrCheckout = prepared?.prCheckoutNote
      ? [{ type: 'text' as const, text: prepared.prCheckoutNote }, ...expanded]
      : expanded;
    const skillNotes = taskSkillNotes(prepared?.skills ?? NO_TASK_SKILLS);
    const withSkills = skillNotes.length ? [...withPrCheckout, { type: 'text' as const, text: skillNotes.join('\n\n') }] : withPrCheckout;
    const withAttachments = persisted.length
      ? [...withSkills, pastedAttachmentsNote(persisted, this.attachmentLibraryHint(persisted, state.grantedAttachmentLibrary) ??
          (imageLibraryWrites.length ? this.usableAttachmentLibrary(state.grantedAttachmentLibrary) : undefined))]
      : withSkills;
    // Every turn names the run's open questions so the agent can close stale ones (Questions inbox spec).
    const asksBlock = openAsksBlock(this.store.getRun(runId)?.asks, answering);
    const withAsks = asksBlock ? [...withAttachments, { type: 'text' as const, text: asksBlock }] : withAttachments;
    // Leftovers the idle stop took while the session rested: the agent restarts what it needs.
    const stopped = this.store.getRun(runId)?.stoppedProcesses;
    const deliverable = stopped ? [...withAsks, { type: 'text' as const, text: stoppedProcessesNote(stopped.processes) }] : withAsks;
    const delivered = state.session.sendMessage(deliverable);
    if (delivered) {
      if (stopped) this.store.updateRun(runId, { stoppedProcesses: undefined });
      if (prepared?.skills?.missingShared.length) {
        this.store.appendEvent(runId, missingSharedSkillsEvent(state.currentStepId, prepared.skills.missingShared));
      }
      for (const write of imageLibraryWrites) write();
      this.clearPendingAsk(runId);
      this.clearIdleTimer(state);
      this.clearMonitoringWakeTimer(state, runId);
      this.waiting.delete(runId); // resumed — the run counts against slots again
      state.idleClosed = undefined;
      // A message into the session is a fresh start for the compaction bound (#955): whoever
      // sent it — the user, a child's report, the monitoring wake-up — is asking for work
      // that has not been tried yet, so it must not inherit a spent anti-spin budget.
      state.compactionContinues = 0;
      this.leaveMonitoring(runId);
      // The answer landed, so a mid-workflow ask park (#917) is over and the
      // workflow may advance past this step again. The durable twin
      // (`RunRecord.askParked`) is retired by the status write below.
      state.askPark = undefined;
      // Clear any `monitoring` activity — the agent is actively working again
      // (spec 2026-07-18-subagent-monitoring-status, #490).
      this.store.updateRun(runId, { status: 'running', activity: undefined, askParked: undefined });
      if (state.currentStepId) {
        this.store.updateStep(runId, state.currentStepId, { status: 'running' });
      }
    }
    return delivered;
  }

  /** Close the open session gracefully — the run then completes as `done`
   *  (or rests at `review` when the worktree holds changes, spec 009).
   *  On a run already resting at `review` (no session — the engine loop is
   *  over), "Finish" is the third review exit: accept the changes without a
   *  PR and flip straight to `done`. */
  finish(runId: string): boolean {
    const state = this.active.get(runId);
    if (state?.graphFinish && !state.session?.open) {
      this.noteUserAction(runId, { type: 'lifecycle', message: 'finished by user at a workflow wait' });
      state.finishedAtWait = true;
      state.graphFinish();
      return true;
    }
    if (
      state?.session?.open &&
      state.autoLand &&
      !state.autonomous &&
      !state.repoRootParked &&
      this.store.getRun(runId)?.status === 'waiting'
    ) {
      // A trunk-based interactive run: Finish is the user's approval to land (spec
      // 2026-10-20-trunk-based-projects). A failure goes back to the agent; success closes. Mid-turn
      // or parked off the tree, the ordinary Finish below closes first and settle lands after.
      this.clearIdleTimer(state);
      state.idleClosed = undefined;
      if (state.askPark === 'waiting') state.askPark = 'abandoned';
      this.noteUserAction(runId, { type: 'lifecycle', message: 'finished by user — landing the changes' });
      return this.landWithAgent(runId, state, state.currentStepId, () => {
        state.finishRequested = true;
        state.session?.end();
      }) !== undefined;
    }
    if (state?.session?.open) {
      this.clearIdleTimer(state);
      // Finish is explicit user intent, even if the watchdog callback already ran
      // and is racing the session-result settlement. Do not let stale inactivity
      // evidence turn an explicit Finish into the conservative failure fallback.
      state.idleClosed = undefined;
      // Finish on a run parked mid-workflow on `CEZ:ASK` or `CEZ:MONITORING`
      // (#917, #1076) is an explicit "stop here" — so it settles like every
      // other Finish (`done`, or `review` when the worktree holds changes)
      // instead of the `failed` an abandoned live park would settle as.
      if (state.askPark === 'waiting') state.askPark = 'abandoned';
      state.finishRequested = true;
      this.noteUserAction(runId, { type: 'lifecycle', message: 'session closed by user' });
      state.session.end();
      return true;
    }
    const run = this.store.getRun(runId);
    // The session already closed (agent's DONE, idle watchdog, an earlier Finish) but the engine
    // has not settled yet, so the record still says `waiting`. Finish in that window is the same
    // explicit intent as above — honor it on the settlement instead of answering 409 (6a3cecee).
    if (state && !state.cancelled && state.sessionEverOpened && run?.status === 'waiting') {
      state.idleClosed = undefined;
      if (state.askPark === 'waiting') state.askPark = 'abandoned';
      if (!state.finishRequested) {
        state.finishRequested = true;
        this.noteUserAction(runId, { type: 'lifecycle', message: 'finished by user while the session was closing' });
      }
      return true;
    }
    // Settled at `review`, but still unwinding (autosave, teardown): accept once it lets go. A
    // repeat of a Finish already pressed on this session is not an accept — it stays at review.
    if (state && !state.cancelled && run?.status === 'review') {
      if (!state.finishRequested) state.acceptReviewOnDrop = true;
      return true;
    }
    if (run && isIdleParked(run) && !this.isActive(runId)) {
      const at = new Date().toISOString();
      for (const step of run.steps) {
        if (step.status === 'waiting' || step.status === 'running') this.store.updateStep(runId, step.id, { status: 'done', finishedAt: at });
      }
      this.clearPendingAsk(runId);
      this.noteUserAction(runId, { type: 'lifecycle', message: 'finished by user' });
      void this.settleSuccess(runId);
      return true;
    }
    if (run?.status === 'review' && !this.isActive(runId) && run.worktree === false && !run.readOnly) {
      void this.finishReview(runId);
      return true;
    }
    if (run?.status === 'review' && !this.isActive(runId)) {
      this.store.updateRun(runId, { status: 'done', completionReason: 'accepted' });
      this.noteUserAction(runId, { type: 'lifecycle', message: 'review accepted — finished without a PR' });
      return true;
    }
    // Already finished (agent DONE, an earlier Finish, another cockpit tab): a stale button's
    // Finish is the intent already met, not a 409 (6a3cecee).
    if (run?.status === 'done' && !this.isActive(runId)) return true;
    return false;
  }

  /** `splitExtraSystemPrompt` for one session, echoing `combined` on the record so it shows what ran. */
  private async refreshedExtraPrompt(
    runId: string,
    stored: string | undefined,
  ): Promise<{ globalBlock: string | undefined; rest: string | undefined; combined: string | undefined }> {
    const parts = splitExtraSystemPrompt(stored, (await loadWorkspaceConfig().catch(() => null))?.systemPrompt);
    if (parts.combined !== stored && this.store.getRun(runId)) this.store.updateRun(runId, { systemPrompt: parts.combined });
    return parts;
  }

  private apiKeyRunAccount(runner: RunnerId, profileId: string | undefined): boolean {
    return this.accountStore !== undefined
      && selectProfile(this.accountStore, { provider: runner, repoRoot: this.repoRoot, profileId }).apiKeyAccount === true;
  }

  private bindApiKeySelection(runner: RunnerId, profileId: string | undefined) {
    if (profileId === DEFAULT_AGENT_ACCOUNT_ID) return undefined;
    const accounts = readCurrentAgentAccountsSync();
    return accounts && selectedAccountIdentity(accounts, this.repoRoot, runner, profileId);
  }

  /** Switch the queued job or hand the live run over after its current owner releases the tree. */
  switchAgent(
    runId: string,
    input: SwitchRunAgentInput & AgentHandoff,
    defaultRunner?: RunnerId,
    /** The stall watchdog's restart reuses this handoff with its own opening and lifecycle line. */
    handoff?: { prompt: string; summary: string },
    /** The user asked for it (the switch route). Off for the watchdog, limits and routing moves. */
    origin: { byUser?: boolean } = {},
  ): { summary: string } | { error: string } {
    const run = this.store.getRun(runId);
    if (!run) return { error: 'task not found' };
    if (run.harness) return { error: 'Multi-model tasks use a fixed role lineup. Start a new task to change its agents.' };
    // Read before the switch requeues the run: a user switch on a settled run is a Continue.
    const settledBefore = ['review', 'done', 'failed', 'cancelled'].includes(run.status);
    if (input.agentProfileAddedAt === undefined && input.agentProfileIncarnation === undefined) {
      const binding = this.bindApiKeySelection(input.runner, input.agentProfile);
      if (binding) input = { ...input, ...binding };
    }
    const state = this.active.get(runId);
    const preparingContinue = state && this.openingContinuations.has(runId)
      && run.worktreeLifecycle?.phase === 'setup' && !run.worktreeLifecycle.needsAttention;
    if (!preparingContinue && this.lifecycle.isBlocked(runId)) return { error: 'Resolve the worktree lifecycle operation first' };
    const modelsLocked = agentModelsLocked(this.repoRoot);
    if (modelsLocked && (input.model || input.reasoningEffort)) return { error: AGENT_MODELS_LOCKED_ERROR };
    if (input.model && input.agentProfileIncarnation === undefined
      && !this.apiKeyRunAccount(input.runner, input.agentProfile) && modelConflictsWithRunner(input.model, input.runner)) {
      return { error: `model '${input.model}' is not a ${input.runner} model` };
    }
    if (input.reasoningEffort && !runnerSupportsReasoningEffort(input.runner)) return { error: REASONING_EFFORT_UNSUPPORTED_ERROR };
    const refusal = run.enforceReadOnly ? undefined : readOnlyWorkflowRefusal(run.workflowDef, input.runner);
    if (refusal) return { error: refusal };
    if (state?.switchingAgent || this.cancelledStarting.has(runId)) return { error: 'the task is already stopping' };
    const current = taskAgentSelection(run, defaultRunner);
    const keepsRunner = current.runner === input.runner && !modelsLocked;
    const sameAccount = current.runner === input.runner && current.agentProfile === input.agentProfile;
    const selection = {
      runner: input.runner,
      agentProfile: input.agentProfile,
      agentProfileAddedAt: input.agentProfileAddedAt ?? (sameAccount ? current.agentProfileAddedAt : undefined),
      agentProfileIncarnation: input.agentProfileIncarnation ?? (input.agentProfileAddedAt === undefined && sameAccount
        ? current.agentProfileIncarnation : undefined),
      model: input.model === undefined ? (keepsRunner ? current.model : undefined) : input.model || undefined,
      reasoningEffort: input.reasoningEffort ?? (keepsRunner && input.model === undefined ? current.reasoningEffort : undefined),
    };
    const from = [current.actualModel || current.model || 'auto', current.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID];
    const to = [selection.model || 'auto', input.agentProfile];
    const summary = handoff?.summary ?? `Switched from ${current.runner} (${from.join(', ')}) to ${input.runner} (${to.join(', ')}) by ${input.changedBy}`;
    const job = this.pendingJobs.get(runId);
    const previousContinuation = this.pendingContinuations.get(runId) ?? this.openingContinuations.get(runId);
    const walk = run.graphState;
    // Older completed walks clear the cursor even after a failed check or agent.
    // Find the last step transition, ignoring the routing nodes that led out of it.
    const lastStepTransition = run.status === 'failed' && !walk?.cursor
      ? [...walk?.taken ?? []].reverse().find((transition) => {
        const source = transition.split('->', 1)[0]!;
        return run.steps.some((step) => step.id === source.slice(0, source.lastIndexOf('.')));
      })
      : undefined;
    const failedStep = lastStepTransition && run.steps.find((step) => step.status === 'failed'
      && (step.kind === 'check' && lastStepTransition.startsWith(`${step.id}.fail->`)
        || step.kind === 'agent' && lastStepTransition === `${step.id}.failed->`));
    const cursor = walk?.cursor ?? (failedStep ? failedStep.id : undefined);
    const checkpointRecord = run.steps.find((step) => step.id === cursor);
    const checkpointTime = checkpointRecord?.finishedAt ?? checkpointRecord?.startedAt;
    // Older records may still carry a workflow cursor after a standalone Continue took over.
    const newerContinuation = run.steps.some((step) => step.name === 'Continue' && step.id.startsWith('continue-')
      && step.startedAt && (!checkpointTime || step.startedAt >= checkpointTime));
    const stoppedBeforeSession = (run.status === 'failed' || run.status === 'cancelled') && !run.steps.some((step) => step.sessionId);
    const savedWorkflow = (!state || state.workflow && (state.turnSettled || run.status === 'cancelled'))
      && !this.starting.has(runId) && !previousContinuation && !newerContinuation
      && (stoppedBeforeSession || (cursor && (run.status === 'failed' || run.status === 'cancelled' || isIdleParked(run))))
      ? run.workflowDef : undefined;
    const workflow = job?.workflow ?? (!state?.cancelled && !state?.turnSettled ? state?.workflow : undefined) ?? savedWorkflow;
    if (workflow) {
      const graph = workflow.graph ?? compileV1(workflow.steps);
      const checkpoint = cursor && graph.nodes.find((node) => node.id === cursor && isExecutableNode(node));
      let checkRepair = run.agentSwitch?.checkRepair;
      let retryLoop: Extract<GraphNode, { type: 'loop' }> | undefined;
      if (!checkRepair && savedWorkflow && checkpoint && checkpoint.type === 'check'
        && run.status === 'failed' && checkpointRecord?.status === 'failed') {
        checkRepair = { checkId: checkpoint.id, stepId: `check-repair-${randomUUID()}` };
        this.store.addStep(runId, { id: checkRepair.stepId, name: 'Repair failed check', kind: 'agent' });
        const loopId = edgeFrom(graph, checkpoint.id, 'fail')?.to;
        retryLoop = graph.nodes.find((node): node is Extract<GraphNode, { type: 'loop' }> => node.id === loopId && node.type === 'loop');
        if (retryLoop && !workflow.graph) this.store.updateStep(runId, checkpoint.id, { retriesUsed: 0 });
      }
      const requeue = Boolean(savedWorkflow || state && checkpoint && (checkpoint.type === 'agent' || checkRepair?.checkId === checkpoint.id));
      const workflowSelection = workflowAgentSwitch(run, current.runner, {
        ...input, agentProfileAddedAt: selection.agentProfileAddedAt, agentProfileIncarnation: selection.agentProfileIncarnation,
      }, defaultRunner ?? 'claude', !modelsLocked);
      this.clearAutoResume(runId);
      this.store.updateRun(runId, {
        ...selection, modelIdentity: undefined, actualModel: undefined, fallbackEpisode: undefined, requireAgentProfile: undefined,
        agentSwitch: { summary, workflow: true, workflowSelection, checkRepair },
        ...(checkpoint && walk && { graphState: {
          ...walk, cursor: checkpoint.id,
          ...(retryLoop && { loops: { ...walk.loops, [retryLoop.id]: 0 } }),
        } }),
        ...(requeue ? { status: 'queued', currentStepId: undefined, activity: undefined, finishedAt: undefined, error: undefined } : {}),
      });
      if (job) this.pendingJobs.set(runId, { workflow, input: { ...job.input, ...selection, usageLimitResume: undefined } });
      if (requeue) {
        if (checkpoint) this.store.updateStep(runId, checkpoint.id, {
          status: 'pending',
          finishedAt: undefined,
          ...(checkRepair ? {} : { error: undefined }),
        });
        if (checkRepair) this.store.updateStep(runId, checkRepair.stepId, { status: 'pending', finishedAt: undefined, error: undefined });
        this.pendingJobs.set(runId, { workflow, input: this.workflowInput(run) });
        if (state) this.stopForAgentSwitch(runId, state);
        else this.enqueue(runId);
      }
    } else {
      if (!run.worktreePath && run.worktree !== false && !run.steps.some((step) => step.sessionId) && !previousContinuation
        && !state && !this.starting.has(runId) && run.status !== 'queued') {
        return { error: 'the task has no worktree or agent session to resume' };
      }
      const stoppedSteps = state || this.starting.has(runId) ? run.steps.filter((step) =>
        step.status === 'running' || step.status === 'waiting' || (step.status === 'pending' && step.id.startsWith('continue-'))) : [];
      const result = this.queueAgentHandoff(runId, selection, handoff?.prompt ?? SWITCH_AGENT_PROMPT, { summary, previousContinuation });
      if (!result.ok) return { error: result.error ?? 'could not switch agent' };
      for (const step of stoppedSteps) {
        if (step.id === previousContinuation?.stepId) continue;
        this.store.updateStep(runId, step.id, { status: 'cancelled', finishedAt: new Date().toISOString() });
      }
      if (state) this.stopForAgentSwitch(runId, state);
      else if (this.starting.has(runId)) this.cancelledStarting.add(runId);
    }
    // A switch to another account replaces a hand-picked one, so limits may move the task again;
    // a restart on the same account (the stall watchdog) keeps the user's pick.
    const keptAccount = current.runner === input.runner
      && (current.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID) === (input.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID);
    if (!keptAccount && this.store.getRun(runId)?.accountPinnedByUser) this.store.updateRun(runId, { accountPinnedByUser: undefined });
    // Like a Continue from a settled state, it resumes old work: it stops holding its schedule.
    if (origin.byUser && settledBefore && !this.store.getRun(runId)?.continuedFromSettledAt) {
      this.store.updateRun(runId, { continuedFromSettledAt: new Date().toISOString() });
    }
    this.store.appendEvent(runId, { type: 'lifecycle', tone: 'info', message: summary });
    this.store.flush();
    void this.pump();
    return { summary };
  }

  private stopForAgentSwitch(runId: string, state: ActiveRun): void {
    state.switchingAgent = true;
    state.cancelled = true;
    state.continueOnDrop = undefined;
    this.clearIdleTimer(state);
    try { state.interrupt(); } catch { /* The owner still has to release its lease. */ }
    if (state.session) this.armCancellationGrace(runId, state);
  }

  /** Manual switches and admitted fallback candidates use the same continuation and queue. */
  private queueAgentHandoff(
    runId: string,
    selection: AgentHandoff,
    prompt: string,
    manual?: ManualAgentHandoff,
  ): { ok: boolean; error?: string } {
    return this.startContinuation(runId, {
      ...selection,
      // Auto clears the previous agent's model and effort when no new selection pins them.
      model: selection.model ?? '',
      text: manual?.previousContinuation?.prompt ?? prompt,
      images: manual?.previousContinuation?.images,
    }, true, { freshSessionAllowed: true, agentSwitch: manual });
  }

  /**
   * "Continue" (spec 003): reopen a finished run's claude session in-process
   * (`claude --resume <sessionId>`) as a new synthetic step. The session then
   * behaves exactly like an interactive step: `waiting` after each turn,
   * messages via sendMessage, closed by finish/idle/cancel.
   */
  continueRun(
    runId: string,
    opts: ContinueRunOptions = {},
    deferForCapacity = false,
    internal: { freshSessionAllowed?: boolean } = {},
  ): { ok: boolean; error?: string } {
    const result = this.startContinuation(runId, opts, deferForCapacity, internal);
    if (result.ok && resetLowDiskRetriesOnUserTurn(this.store, runId, opts.userTurn)) this.lowDiskRetryNoted.delete(runId);
    // Recorded only once accepted (a refused Continue answers nothing), and still before the
    // continuation's opening prompt lists the open cards: that prompt is built after its awaits.
    if (result.ok && opts.reply) this.noteAskReply(runId, opts.text ?? '', opts.reply.askRequestId);
    return result;
  }

  private startContinuation(
    runId: string,
    opts: ContinueRunOptions = {},
    /** Recovery and agent handoffs use the queue. The cockpit's Continue remains immediate. */
    deferForCapacity = false,
    /** The fallback and manual switch can open a fresh session even on a pre-launch failure. */
    internal: { freshSessionAllowed?: boolean; agentSwitch?: ManualAgentHandoff } = {},
  ): { ok: boolean; error?: string } {
    if (!internal.agentSwitch && this.lifecycle.isBlocked(runId)) return {ok: false, error: 'Resolve the worktree lifecycle operation first'};
    if (agentModelsLocked(this.repoRoot) && (opts.model?.trim() || opts.reasoningEffort?.trim())) {
      return { ok: false, error: AGENT_MODELS_LOCKED_ERROR };
    }
    // A registration that `staleActive` recognises as a stalled leftover is released below, once
    // every other refusal has had its say; any other one keeps the run live (#798).
    const stale = this.staleActive(runId);
    const run = this.store.getRun(runId);
    const agentSwitch = internal.agentSwitch;
    if (run && opts.agentProfileAddedAt === undefined && opts.agentProfileIncarnation === undefined) {
      const currentRunner = run.runner ?? 'claude';
      const targetRunner = opts.runner ?? currentRunner;
      if (opts.agentProfile !== undefined || targetRunner !== currentRunner || (opts.freshContext && run.agentProfile === undefined)) {
        const binding = this.bindApiKeySelection(targetRunner, opts.agentProfile);
        if (binding) opts = { ...opts, ...binding };
      }
    }
    if (!agentSwitch && ((this.active.has(runId) && !stale) || this.starting.has(runId))) {
      // The record already reads settled, but the turn-end autosave is still unwinding: take the
      // Continue now and start it from `dropActive`, the way Finish does (telemetry 77117b95).
      const unwinding = this.active.get(runId);
      const resumable = run !== undefined && CONTINUABLE_STATUSES.includes(run.status) && run.steps.some((s) => s.sessionId);
      // A Continue already owns the run (queued behind this teardown, or starting): a follow-up is
      // one more message for that session, not a second Continue (77117b95). An empty one already
      // happened; an engine override cannot be folded in, so it is still refused.
      const continuing = this.starting.has(runId)
        || (unwinding !== undefined && !unwinding.cancelled && (unwinding.continueOnDrop !== undefined || !unwinding.sessionEverOpened));
      if (continuing && resumable && !opts.freshContext && !opts.runner && opts.model === undefined && opts.reasoningEffort === undefined && opts.agentProfile === undefined) {
        const content: PastedContent[] = [...(opts.images ?? []), ...(opts.text?.trim() ? [{ type: 'text' as const, text: opts.text }] : [])];
        if (content.length === 0 || this.deferMessage(runId, content)) return { ok: true };
      }
      // A cancelled owner still reaping its provider: the record is final already, so the Continue
      // the user posted after the cancel waits for the drop like a settled turn's (77117b95).
      const settledTurn = unwinding !== undefined && !unwinding.continueOnDrop && !this.starting.has(runId) && resumable
        && (unwinding.cancelled ? run.status === 'cancelled' : unwinding.turnSettled === true);
      if (!settledTurn) return { ok: false, error: 'run is still active' };
      const runner = opts.runner ?? run.runner ?? 'claude';
      if (opts.model && opts.agentProfileIncarnation === undefined
        && !this.apiKeyRunAccount(runner, opts.agentProfile ?? recordedProfileFor(run, runner)) && modelConflictsWithRunner(opts.model, runner)) {
        return { ok: false, error: `model '${opts.model}' is not a ${runner} model` };
      }
      unwinding.continueOnDrop = { opts, deferForCapacity, ...(unwinding.cancelled ? { afterCancel: true } : {}) };
      return { ok: true };
    }
    if (!run) return { ok: false, error: 'not found' };
    const setupPause = run.harness && run.status === 'waiting' ? readLedger(this.dataDir, runId) : undefined;
    const waitingForHarnessAction = setupPause?.status === 'valid' &&
      ((setupPause.ledger.environment !== undefined && setupPause.ledger.environment.status !== 'ready') ||
        harnessFailedValidationChecks(setupPause.ledger.validation).length > 0) &&
      (setupPause.ledger.outcome.status === 'blocked' || setupPause.ledger.reviewAction?.status === 'pending');
    // `review` is continuable too — that's the "Send back" path (spec 009).
    if (!agentSwitch && !CONTINUABLE_STATUSES.includes(run.status) && !waitingForHarnessAction && !isIdleParked(run)
      && !(internal.freshSessionAllowed && run.status === 'queued' && run.fallbackEpisode?.pending)) {
      return { ok: false, error: `cannot continue a ${run.status} run` };
    }
    if (run.harness) {
      if (opts.images?.length) {
        return {
          ok: false,
          error: 'harness resume accepts text only; add images while a model phase is live',
        };
      }
      const workflowDef = run.workflowDef;
      if (!workflowDef || !Array.isArray((workflowDef as { steps?: unknown }).steps)) {
        return { ok: false, error: 'harness workflow definition is not recoverable' };
      }
      const profile = (HARNESS_PROFILES as readonly string[]).includes(run.harness.profile)
        ? (run.harness.profile as HarnessProfile)
        : null;
      if (!profile) return { ok: false, error: 'harness recovery profile is invalid' };

      const ledgerRead = readLedger(this.dataDir, runId);
      if (ledgerRead.status === 'corrupt') {
        return { ok: false, error: `harness ledger is corrupt: ${ledgerRead.error}` };
      }
      if (ledgerRead.status === 'unsupported') {
        return {
          ok: false,
          error: `harness ledger version ${String(ledgerRead.version)} is not supported`,
        };
      }
      const ledger =
        ledgerRead.status === 'valid'
          ? ledgerRead.ledger
          : createLedger({
              workflow: run.harness.workflow,
              requestedProfile: profile,
              skillProfile:
                run.harness.skillProfile &&
                (HARNESS_SKILL_PROFILES as readonly string[]).includes(
                  run.harness.skillProfile,
                )
                  ? (run.harness.skillProfile as HarnessSkillProfile)
                  : undefined,
              subject: run.harness.issueId
                ? { kind: 'issue', id: run.harness.issueId, text: run.task }
                : { kind: 'brief', text: run.task },
            });
      const continuationText = opts.text?.trim();
      let queuedBoundaryMessage:
        | { id: string; text: string; createdAt: string }
        | undefined;
      if (continuationText) {
        const pending = ledger.pendingMessages.filter((message) => !message.consumedAt);
        if (pending.length >= MAX_HARNESS_BOUNDARY_MESSAGES) {
          return {
            ok: false,
            error:
              `too many pending harness messages — ` +
              `${MAX_HARNESS_BOUNDARY_MESSAGES} message limit`,
          };
        }
        const totalChars =
          pending.reduce((sum, message) => sum + message.text.length, 0) +
          continuationText.length;
        if (totalChars > MAX_HARNESS_BOUNDARY_MESSAGE_CHARS) {
          return {
            ok: false,
            error:
              `pending harness messages exceed the ` +
              `${MAX_HARNESS_BOUNDARY_MESSAGE_CHARS} character limit`,
          };
        }
        queuedBoundaryMessage = {
          id: randomUUID(),
          text: continuationText,
          createdAt: new Date().toISOString(),
        };
        ledger.pendingMessages.push(queuedBoundaryMessage);
      }
      try {
        saveLedger(this.dataDir, runId, ledger);
      } catch (error) {
        return {
          ok: false,
          error: `could not persist harness resume: ${
            error instanceof Error ? error.message : String(error)
          }`,
        };
      }
      if (queuedBoundaryMessage) {
        this.store.appendEvent(runId, {
          type: 'user-message',
          text: queuedBoundaryMessage.text,
          imageCount: 0,
          images: [],
        });
        this.store.appendEvent(runId, {
          type: 'harness.message.queued',
          message: {
            id: queuedBoundaryMessage.id,
            createdAt: queuedBoundaryMessage.createdAt,
          },
        });
      }

      const workflow = workflowDef as unknown as WorkflowDef;
      for (const step of run.steps) {
        if (step.status === 'failed' || step.status === 'cancelled' || step.status === 'running' || step.status === 'waiting') {
          this.store.updateStep(runId, step.id, {
            status: 'pending',
            error: undefined,
            finishedAt: undefined,
          });
        }
      }
      // As on the ordinary path: this IS the pending usage-limit resume, or a human superseded
      // it — either way its deadline must not re-arm on a later failure.
      this.clearAutoResume(runId);
      this.pendingJobs.set(runId, {
        workflow,
        input: this.hydrateQueuedInput(runId, {
          task: run.task,
          model: run.model,
          runner: run.runner,
          generateFollowups: followupsEnabled() ? run.generateFollowups : false,
          autonomous: run.autonomous,
        }),
      });
      this.store.updateRun(runId, {
        status: 'queued',
        error: undefined,
        finishedAt: undefined,
        currentStepId: undefined,
      });
      this.queue.push(runId);
      this.store.appendEvent(runId, {
        type: 'lifecycle',
        message: 'harness resumed from its durable ledger — completed phases will be reused',
      });
      void this.pump();
      return { ok: true };
    }
    const sessionStep = [...run.steps].reverse().find((s) => s.sessionId);
    if (!sessionStep?.sessionId) {
      if (!agentSwitch && run.worktreeLifecycle?.phase === 'setup' && run.worktreeLifecycle.state === 'cancelled') {
        void this.lifecycle.reopenSetup(runId).catch(error => this.store.updateRun(runId, {error: String(error)}));
        return {ok: true};
      }
      if (!internal.freshSessionAllowed) return { ok: false, error: 'no agent session to resume' };
    }
    const targetRunner = opts.runner ?? run.runner ?? 'claude';
    // Session ids are provider-owned opaque values. New records carry explicit
    // affinity; for legacy records, the run's current runner is the conservative
    // owner until a continuation emits a new, attributed session id (#562).
    const sessionBackend = sessionStep?.backend ?? run.runner ?? 'claude';
    if (opts.reasoningEffort && !runnerSupportsReasoningEffort(targetRunner)) {
      return { ok: false, error: REASONING_EFFORT_UNSUPPORTED_ERROR };
    }
    // A session id only resolves inside the config dir that created it (spec
    // 2026-07-29-agent-profiles), so switching ACCOUNT ends the session exactly like switching
    // backend does: `claude --resume <id>` under another login finds nothing and would silently
    // open a fresh conversation while the thread claimed it had resumed. A step that recorded no
    // account predates the feature and therefore ran under the discovered one.
    const sessionAccount = sessionStep?.profileId ?? DEFAULT_AGENT_ACCOUNT_ID;
    // The account this turn must run on: the composer's pick, else the one the run already
    // chose. The run's own choice counts too — a record whose newest session predates an
    // account switch (a fresh continuation that recorded no session id) must not be resumed
    // under the account the user switched away from.
    const targetAccount = opts.agentProfile
      ?? (targetRunner === (run.runner ?? 'claude') ? run.agentProfile : undefined);
    const sameAccount = targetRunner === (run.runner ?? 'claude') && targetAccount === run.agentProfile;
    const bindingSupplied = opts.agentProfileIncarnation !== undefined || opts.agentProfileAddedAt !== undefined;
    const replacedAccount = sameAccount && bindingSupplied && (
      opts.agentProfileIncarnation !== run.agentProfileIncarnation
      || (opts.agentProfileIncarnation === undefined && run.agentProfileAddedAt !== undefined
        && opts.agentProfileAddedAt !== run.agentProfileAddedAt)
    );
    const accountSwitched = targetAccount !== undefined && (targetAccount !== sessionAccount || replacedAccount);
    const resume = !agentSwitch && !opts.freshContext && Boolean(sessionStep?.sessionId) && sessionBackend === targetRunner && !accountSwitched;
    // An agent switch replays the queued Continue it replaces, its fresh intent included. Once a
    // fresh session has run, a manual switch, a backup-agent fallback or a lost session seeds the
    // whole run's transcript (spec 2026-10-31-managers, `--fresh`), so earlier turns can come back.
    const freshRequested = agentSwitch ? agentSwitch.previousContinuation?.freshContext === true : opts.freshContext === true;
    const fresh = freshRequested ? { freshContext: true as const } : {};
    // Guard the pairing before persisting anything: a model that is recognizably another runner's
    // preset would corrupt the run; free-form/custom ids pass untouched. It runs before the stale
    // release below so a refused Continue leaves the registration alone (#798).
    if (opts.model && opts.agentProfileIncarnation === undefined
      && !this.apiKeyRunAccount(targetRunner, targetAccount ?? (resume ? sessionAccount : undefined)) && modelConflictsWithRunner(opts.model, targetRunner)) {
      return { ok: false, error: `model '${opts.model}' is not a ${targetRunner} model` };
    }
    if (stale) this.releaseStaleActive(runId, stale, run.status);

    // Follow-up runner/model/account override (#401, spec 2026-07-29-agent-profiles): the composer
    // lets the user pick which backend, model and login handle this continuation — the same flat
    // pill the /new composer offers. Omitted → the run's current backend/model/account is kept
    // (backward compat). A provided choice is persisted BEFORE scheduling, so it becomes the
    // run's current backend — `runContinuation` reads it off the record, later continuations
    // default to it, and the header reflects the active engine. An empty model ('') clears the
    // pin, letting the runner pick the model (auto).
    const runnerChanged = opts.runner !== undefined && opts.runner !== (run.runner ?? 'claude');
    const engineChanged = runnerChanged || opts.model !== undefined;
    if (opts.runner !== undefined || opts.model !== undefined || opts.reasoningEffort !== undefined || opts.agentProfile !== undefined) {
      // A runner switch that carries NO explicit model must not leave the previous backend's pin
      // on the record: the guard above only sees `opts.model`, so without this an inherited
      // `opus` would survive a switch to codex and `runContinuation` would hand it to the codex
      // runner. Clearing (not rejecting) is right — the pin belonged to the old backend and is
      // meaningless for the new one, which is exactly what the composer already displays (auto).
      // On a real switch only a pin native to the target survives: Claude accepts gateway ids, so
      // the conflict guard alone let OpenCode's `openai/gpt-5.1` reach `claude --model` (8e1173b1).
      // Antigravity's names are private to it, so no pin crosses into or out of it.
      const inheritedPinIsForeign =
        opts.model === undefined &&
        run.model !== undefined &&
        !pinSurvivesRunnerSwitch(run.model, run.runner ?? 'claude', targetRunner);
      // An account belongs to ONE agent, so a runner switch that names no account must not leave
      // the previous backend's login on the record. It is inert immediately (resolution applies
      // the run's account only to steps on the run's own runner) and wrong later, when a further
      // continuation switches back and inherits a login the user picked for a different task.
      const inheritedAccountIsForeign =
        opts.agentProfile === undefined &&
        run.agentProfile !== undefined &&
        targetRunner !== (run.runner ?? 'claude');
      this.store.updateRun(runId, {
        ...(opts.runner !== undefined ? { runner: opts.runner } : {}),
        ...(opts.model !== undefined
          ? { model: opts.model === '' ? undefined : opts.model }
          : inheritedPinIsForeign
            ? { model: undefined }
            : {}),
        // Omission retains the run selection, while either an engine change or the empty
        // Continue reset token explicitly returns to the App Server's native default.
        ...(opts.reasoningEffort !== undefined
          ? { reasoningEffort: opts.reasoningEffort || undefined }
          : engineChanged
            ? { reasoningEffort: undefined }
            : {}),
        // Persisted BEFORE scheduling, like the runner/model pair: `runContinuation` resolves the
        // account off the record, and every later continuation then defaults to it.
        ...(opts.agentProfile !== undefined
          ? {
            agentProfile: opts.agentProfile,
            agentProfileAddedAt: bindingSupplied ? opts.agentProfileAddedAt : sameAccount ? run.agentProfileAddedAt : undefined,
            agentProfileIncarnation: bindingSupplied ? opts.agentProfileIncarnation : sameAccount ? run.agentProfileIncarnation : undefined,
            requireAgentProfile: sameAccount ? run.requireAgentProfile : undefined,
          }
          : inheritedAccountIsForeign
            ? { agentProfile: undefined, agentProfileAddedAt: undefined, agentProfileIncarnation: undefined, requireAgentProfile: undefined }
            : {}),
      });
    }

    // Everything that could refuse this continuation has now passed, so a pending usage-limit
    // resume is superseded either way: this IS that resume (it re-stamps its own counter), or a
    // human got there first — and then the counter starts over, because the cap only exists to
    // bound UNATTENDED resumes.
    this.clearAutoResume(runId);
    // A Continue of a settled run resumes old work, so it stops holding its automation's schedule.
    // Automatic resumes (usage limit, restart, reconnect, a child's report) defer for capacity
    // and keep the run what it was.
    if (!deferForCapacity && !agentSwitch && ['review', 'done', 'failed', 'cancelled'].includes(run.status) && !run.continuedFromSettledAt) {
      this.store.updateRun(runId, { continuedFromSettledAt: new Date().toISOString() });
    }
    // A human turn resets attempted candidates; the policy snapshot and account holds remain.
    if ((!deferForCapacity || agentSwitch) && run.fallbackEpisode) this.store.updateRun(runId, { fallbackEpisode: undefined });

    if (isIdleParked(run)) {
      // The parked turn is over; the reopen is a new step, like any Continue.
      const at = new Date().toISOString();
      for (const step of run.steps) {
        if (step.status === 'waiting' || step.status === 'running') this.store.updateStep(runId, step.id, { status: 'done', finishedAt: at });
      }
      if (!agentSwitch) this.clearPendingAsk(runId);
    }
    const continuations = run.steps.filter((s) => s.id.startsWith('continue-')).length;
    const priorStep = agentSwitch?.previousContinuation?.stepId;
    const stepId = priorStep ?? `continue-${continuations + 1}`;
    // A model picked in the composer is stamped on the turn's step so it outranks the pin of the
    // step that owns the session (#1488); '' is the explicit "auto".
    if (!priorStep) this.store.addStep(runId, {
      id: stepId, name: 'Continue', kind: 'agent', ...(opts.model !== undefined ? { model: opts.model } : {}),
      ...(deferForCapacity && replacedAccount ? { startNewSession: true as const } : {}), ...fresh,
    });
    const continuationReasoningEffort = agentModelsLocked(this.repoRoot)
      ? undefined
      : opts.reasoningEffort !== undefined
        ? opts.reasoningEffort || undefined
        : engineChanged || !runnerSupportsReasoningEffort(targetRunner)
          ? undefined
          // A mixed workflow's last session may be another runner's, whose effort is not ours.
          : (sessionStep?.backend === undefined || sessionStep.backend === targetRunner
              ? sessionStep?.reasoningEffort
              : undefined) ?? run.reasoningEffort;
    if (continuationReasoningEffort || priorStep) {
      this.store.updateStep(runId, stepId, { reasoningEffort: continuationReasoningEffort, ...(priorStep ? { model: opts.model } : {}) });
    }
    const prompt = opts.text?.trim() || 'Continue.';
    const images = opts.images ?? [];
    if (deferForCapacity) {
      const previous = agentSwitch?.previousContinuation;
      const attachmentUrls = previous?.attachmentUrls
        ?? (previous ? this.persistPastedAttachments(runId, images).map((attachment) => attachment.url) : undefined);
      this.pendingContinuations.set(runId, {
        stepId,
        sessionId: resume ? sessionStep?.sessionId : undefined,
        backend: targetRunner,
        prompt,
        images: previous ? [] : images,
        attachmentUrls,
        ...fresh,
      });
      // Only the step survives a restart; it carries the instruction until the session opens.
      // Past the schema's cap the reload would drop it; the revive then opens with FRESH_RESTART_PROMPT.
      if (freshRequested && !previous && prompt.length <= FRESH_PROMPT_MAX) this.store.updateStep(runId, stepId, { freshPrompt: prompt });
      if (!agentSwitch || (!priorStep && !this.active.has(runId) && !this.starting.has(runId))) this.queue.push(runId);
      this.store.updateRun(runId, {
        status: 'queued',
        error: undefined,
        finishedAt: undefined,
        currentStepId: undefined,
        ...(agentSwitch ? {
          activity: undefined, modelIdentity: undefined, actualModel: undefined,
          agentSwitch: {
            summary: agentSwitch.summary,
            continuationStepId: stepId,
            ...(attachmentUrls ? { continuationInput: { prompt, attachmentUrls } } : {}),
          },
        } : {}),
      });
      return { ok: true };
    }
    // Same window as a dequeued continuation: live (and cancellable) before `runContinuation`
    // registers it in `active`.
    this.starting.add(runId);
    this.launchContinuation(runId, {
      stepId, sessionId: resume ? sessionStep?.sessionId : undefined, backend: targetRunner, prompt, images, ...fresh,
    });
    return { ok: true };
  }

  private launchContinuation(runId: string, opening: PendingContinuation, queued = false): void {
    const ownerToken = Symbol('run-owner');
    this.openingContinuations.set(runId, opening);
    const hydrated = queued ? this.hydrateQueuedContinuation(runId, opening) : undefined;
    void outsideRelayScope(() => this.runContinuation(
      runId, opening.stepId, opening.sessionId, opening.backend, hydrated?.prompt ?? opening.prompt, opening.images,
      hydrated?.persistedImages, hydrated?.persistedAttachments, ownerToken, opening.freshContext === true,
    )).catch((err: unknown) => {
      this.failOwnedContinuation(runId, ownerToken, err instanceof Error ? err.message : String(err));
      if (!this.abandonCancelledStart(runId)) this.starting.delete(runId);
    }).finally(() => {
      // Dropping the old owner can start the successor before this callback runs.
      if (this.openingContinuations.get(runId) === opening) this.openingContinuations.delete(runId);
    });
  }

  /** Stamp new review drafts with the PR export their continuation actually reads. */
  private recordReviewCheckout(runId: string, pr: PrRef, checkout: PrCheckoutResult): void {
    const current = this.store.getRun(runId);
    if (current?.workflow !== 'review-pr' || !checkout.checkedOut || !/^[a-f0-9]{40}$/i.test(checkout.head)) return;
    const pin = reviewRunPrPin(current);
    if (pin && (pin.number !== pr.number || pin.headSha === checkout.head)) return;
    const originals = parsePrUrls(current.referencedPullRequestUrl ?? current.task)
      .filter((original) => original.number === pr.number);
    const matches = originals.length > 0 && originals.every((original) =>
      original.host === pr.host && original.owner.toLowerCase() === pr.owner.toLowerCase()
      && original.repo.toLowerCase() === pr.repo.toLowerCase());
    if (!matches) return;
    const graph = current.graphState ?? { loops: {}, taken: [] };
    this.store.updateRun(runId, { graphState: {
      ...graph,
      outputs: {
        ...graph.outputs,
        checkout: {
          ...graph.outputs?.checkout,
          number: pr.number,
          head: checkout.head,
          tree: checkout.tree,
          diff: checkout.diffPath,
          meta: checkout.metaPath,
          checkedOut: 'yes',
          reviewedPrUrl: pr.url,
        },
      },
    } });
  }

  /**
   * Re-export the PR head for a continuation or live follow-up of a PR-checkout workflow.
   * Switches to a PR URL in `followUpText` only when it names exactly one PR, else uses `record.task`.
   * An unchanged or unreadable head keeps the existing export: `checkoutPr` wipes the folder first,
   * which would pull the tree from under a running review. `live` (a follow-up into an open
   * session) returns nothing unless the head actually moved.
   */
  private async refreshPrCheckout(
    runId: string,
    state: ActiveRun,
    record: RunRecord,
    followUpText?: string,
    live = false,
  ): Promise<string | undefined> {
    if (!workflowChecksOutPr(record.workflowDef)) return undefined;
    const named = followUpText
      ? new Set(parsePrUrls(followUpText).map((p) => `${p.host}/${p.owner}/${p.repo}/${p.number}`.toLowerCase()))
      : new Set<string>();
    const pr = (named.size === 1 ? await pickPr(state.cwd, followUpText!) : undefined)
      ?? await pickPr(state.cwd, record.task);
    const note = (message: string, tone?: 'danger') =>
      this.store.appendEvent(runId, { type: 'note', ...(tone ? { tone } : {}), message });
    if (!pr) {
      if (live) return undefined;
      note('no GitHub pull request URL in the task to check out', 'danger');
      return prCheckoutPromptNote(undefined, undefined);
    }
    const dir = prCheckoutDir(this.dataDir, runId);
    const offline = process.env.CEZ_DRY_RUN === '1';
    const existing = offline ? undefined : existingPrCheckout(dir, pr);
    if (existing) {
      const remoteHead = await remotePrHead(state.cwd, pr);
      if (!remoteHead || remoteHead === existing.head) {
        if (!state.cancelled) this.recordReviewCheckout(runId, pr, existing);
        if (live) return undefined;
        note(remoteHead
          ? `PR #${pr.number} is still at ${existing.head.slice(0, 12)}; kept its checkout`
          : `could not read PR #${pr.number}'s head; kept its checkout at ${existing.head.slice(0, 12)}`);
        return prCheckoutPromptNote(pr, existing);
      }
    }
    const res = await checkoutPr({
      cwd: state.cwd,
      dir,
      copyTo: artifactsDir(this.dataDir, runId),
      pr,
      ...(record.baseBranch ? { baseBranch: record.baseBranch } : {}),
      offline,
      refPrefix: `refs/cezar/pr-checkouts/${runId}`,
    });
    for (const problem of res.problems) note(problem, 'danger');
    if (res.checkedOut) {
      note(`checked out PR #${pr.number} at ${res.head.slice(0, 12)} into ${res.tree}`);
      if (!state.cancelled) this.recordReviewCheckout(runId, pr, res);
    }
    return prCheckoutPromptNote(pr, res);
  }

  private async runContinuation(
    runId: string,
    stepId: string,
    sessionId: string | undefined,
    backend: RunnerId,
    prompt: string,
    images: PastedContent[] = [],
    persistedImages: ContentBlock[] = [],
    persistedAttachments: PersistedAttachment[] = [],
    effectiveOwnerToken = Symbol('run-owner'),
    freshContext = false,
  ): Promise<void> {
    // Continuation runs in the task's worktree when it still exists (spec
    // 006) — the resumed session sees exactly what the original run left.
    // Retention (#483) may have reclaimed this run's worktree directory while
    // keeping its branch and worktreePath. Re-materialize it on resume and clear
    // the stamp so the session regains its isolated tree and the run is eligible
    // for retention again — otherwise it keeps a dir on disk while staying
    // invisible to the enforcer forever. Best-effort; falls back to repoRoot.
    const beforePreparation = this.store.getRun(runId);
    const gatedContinuation = !!beforePreparation?.worktreePath && await this.lifecycle.requiresGate(runId).catch(() => true);
    if (this.abandonCancelledStart(runId)) return;
    let preparing: ActiveRun | undefined;
    if (beforePreparation?.worktreePath && gatedContinuation) {
      // Keep the original continuation intent durable before any script can start.
      preparing = {
        includeHarnessSkills: Boolean(beforePreparation.harness),
        ownerToken: effectiveOwnerToken, cancelled: false, interrupt: () => undefined,
        cwd: beforePreparation.worktreePath, autonomous: beforePreparation.autonomous === true, autoContinues: 0,
        supervisedContinues: 0, emptyTurnStreak: 0,
        autosaveExcludedPaths: this.checkArtifactSnapshots.get(runId) ?? new Map(),
        checkInProgress: false, autosaveCheckpointBlocked: this.autosaveCheckpointBlockedRuns.has(runId),
        interruptHandlers: new Set(), liveSessions: new Set(), unprovenSessions: new Map(),
      };
      this.active.set(runId, preparing); this.starting.delete(runId);
      const preparationController = new AbortController();
      preparing.interrupt = () => preparationController.abort();
      const pending = this.openingContinuations.get(runId) ?? { stepId, sessionId, backend, prompt, images, ...(freshContext ? { freshContext: true as const } : {}) };
      const gate = await this.lifecycle.prepare(runId, beforePreparation.baseBranch ?? 'HEAD', {
        kind: 'continuation', runId, ...pending,
      }, preparationController.signal, {branch: beforePreparation.branch});
      if (preparing.cancelled) { this.dropActive(runId, preparing); return; }
      if (!gate.ready) { this.parkLifecycle(runId, preparing, gate.operationId); return; }
    } else {
      await rematerializeReclaimedWorktree(this.repoRoot, this.store, runId);
      if (this.abandonCancelledStart(runId)) return;
    }
    const record = this.store.getRun(runId);
    if (record?.worktree !== false && record?.worktreePath !== this.repoRoot) {
      await this.restoreWorktreeDeps(runId, record?.worktreePath);
      // A switch during the restore already queued the successor: this opening must not start.
      // A gated opening is registered as `preparing`, so the switch stopped that state instead.
      if (preparing && (preparing.cancelled || this.active.get(runId) !== preparing)) {
        this.dropActive(runId, preparing);
        return;
      }
      if (this.abandonCancelledStart(runId)) return;
    }
    const continuationReasoningEffort = agentModelsLocked(this.repoRoot)
      ? undefined
      : record?.steps.find((step) => step.id === stepId)?.reasoningEffort;
    // A provider/account switch cannot resume the old provider-owned session. Reconstruct the
    // portable context from Cezar's durable record + redacted event stream before this new turn's
    // user-message is appended. This works even when the interrupted agent never wrote HANDOFF.md.
    const portableContext = record && sessionId === undefined && !freshContext
      ? freshContinuationContext(record, this.store.readEvents(runId), this.attachmentsDir(runId))
      : undefined;
    // The record is mutated in place below; a missing-session fallback needs it as it was.
    const recordBeforeTurn = record && sessionId !== undefined
      ? { ...record, steps: record.steps.map((step) => ({ ...step })) }
      : undefined;
    // A fresh session is pinned and recorded up front, exactly like a workflow step's
    // (`runAgentStep`): Claude emits no `session` event of its own, so an unpinned fresh
    // continuation left its step without a session id, and the NEXT Continue resumed the last
    // step that had one — an older session under whatever account created it, silently undoing
    // the account switch this continuation was opened for. Runners that mint their own id still
    // overwrite it through the `session` event.
    const spawnSessionId = sessionId ?? randomUUID();
    // The env is a live ceiling: a run created while the inbox was on must not keep writing
    // follow-ups after it is switched off.
    const generateFollowups = followupsEnabled() && record?.generateFollowups !== false;
    const cwd =
      record?.worktreePath && (gatedContinuation || existsSync(record.worktreePath))
        ? record.worktreePath
        : this.repoRoot;
    // `autonomous` comes off the RECORD, not off an input: a continuation builds its OWN
    // ActiveRun (the second construction site of this shared shape — #811), and without these
    // two fields the turn-end nudge below read `undefined` and every autonomous continuation
    // parked at `waiting` like a normal one. The record is the durable copy `execute` wrote at
    // start and `recover` preserves. `autoContinues` restarts per session, which is the point:
    // the cap bounds ONE unattended stretch, and a human Continue is attention.
    const state: ActiveRun = {
      includeHarnessSkills: Boolean(record?.harness),
      ownerToken: effectiveOwnerToken,
      cancelled: false,
      interrupt: () => undefined,
      interruptHandlers: new Set(),
      cwd,
      liveSessions: new Set(),
      unprovenSessions: new Map(),
      autonomous: record?.autonomous === true,
      autoContinues: 0,
      supervisedContinues: 0,
      emptyTurnStreak: 0,
      autosaveExcludedPaths: this.checkArtifactSnapshots.get(runId) ?? new Map(),
      checkInProgress: false,
      autosaveCheckpointBlocked: this.autosaveCheckpointBlockedRuns.has(runId),
    };
    this.checkArtifactSnapshots.set(runId, state.autosaveExcludedPaths);
    this.active.set(runId, state);
    this.starting.delete(runId);
    if (record?.worktreePath && state.cwd !== this.repoRoot) state.releaseWorktree = await this.lifecycle.acquireAgentLease(runId);
    state.readOnly = record?.readOnly === true && state.cwd === this.repoRoot;
    state.enforceReadOnly = state.readOnly && record?.enforceReadOnly === true;
    const continueConfig = await loadConfig(this.repoRoot);
    state.bypassPermissions = await this.bypassPolicy(state.readOnly, continueConfig, (message) =>
      this.store.appendEvent(runId, { type: 'note', message }),
    );
    if (state.cwd === this.repoRoot) {
      state.autoLand = await this.landingPolicy(record, continueConfig);
    }
    if (state.cancelled) { this.dropActive(runId, state); return; }
    // Show the Continue as running and the message in the thread BEFORE any wait for the tree, so
    // a held message is never invisible (#2396). Keep the settled state for a Stop during the wait.
    const settledRun = record && {
      status: record.status, error: record.error, finishedAt: record.finishedAt, currentStepId: record.currentStepId,
      activity: record.activity, graphState: record.graphState, agentSwitch: record.agentSwitch,
    };
    const settledStep = record?.steps.find((step) => step.id === stepId);
    const settledStepPatch = settledStep && { status: settledStep.status, iterations: settledStep.iterations, startedAt: settledStep.startedAt, finishedAt: settledStep.finishedAt, sessionId: settledStep.sessionId, backend: settledStep.backend };
    this.store.updateRun(runId, {
      status: 'running',
      error: undefined,
      finishedAt: undefined,
      currentStepId: stepId,
      activity: undefined, // resuming a monitoring run — it's actively working again (#490)
      ...(record?.graphState?.cursor && { graphState: { ...record.graphState, cursor: undefined } }),
      ...(record?.agentSwitch?.checkRepair && { agentSwitch: { ...record.agentSwitch, checkRepair: undefined } }),
    });
    this.store.updateStep(runId, stepId, {
      status: 'running',
      iterations: 1,
      startedAt: new Date().toISOString(),
      sessionId: spawnSessionId,
      backend,
      ...(continuationReasoningEffort ? { reasoningEffort: continuationReasoningEffort } : {}),
      // The instruction is the turn's user-message from here on.
      freshPrompt: undefined,
    });
    this.store.appendEvent(runId, { type: 'step-start', stepId, name: 'Continue', kind: 'agent', iteration: 1 });
    // Attachments pasted into the follow-up composer, on the same terms as a live-session
    // message (#357): persisted to the run's own attachment store so the thread renders the
    // bubble's images rather than a bare count, and handed to the agent as absolute paths
    // appended to the prompt (so it can operate on them — and because codex/opencode drop image
    // blocks before they reach the model). An image ALSO rides along as a base64 block so the
    // model can view it; a file (#950) has nothing to view and travels as its path alone.
    const freshAttachments = this.persistPastedAttachments(runId, images);
    const openingImages = [...contentBlocksOf(images), ...persistedImages];
    const attachments = [...freshAttachments, ...persistedAttachments];
    this.store.appendEvent(runId, {
      type: 'user-message',
      stepId,
      text: this.store.getRun(runId)?.fallbackEpisode?.current?.stepId === stepId
        ? 'Sent automatically by cezar: Continue this task from the previous agent’s handoff and the existing worktree.'
        : prompt,
      imageCount: openingImages.filter((b) => b.type === 'image').length,
      ...(attachments.length ? { images: attachments.map((saved) => saved.url) } : {}),
    });
    this.openingContinuations.delete(runId);
    const switchRecord = this.store.getRun(runId)?.agentSwitch;
    if (switchRecord?.continuationStepId === stepId && switchRecord.continuationInput) {
      this.store.updateRun(runId, { agentSwitch: { ...switchRecord, continuationInput: undefined } });
    }

    if (state.cwd === this.repoRoot && !state.readOnly) {
      if (repositoryRootLockDisabled()) {
        this.store.appendEvent(runId, {
          type: 'note',
          message: REPOSITORY_ROOT_LOCK_DISABLED_NOTE,
        });
      } else {
        const waited = this.repoRootBusy > 0;
        this.store.appendEvent(runId, { type: 'note', message: this.repoRootWaitNote() });
        state.continuationWait = waited;
        const acquired = await this.acquireRepoRoot(runId, state);
        state.continuationWait = false;
        if (!acquired) {
          if (state.switchingAgent) { this.dropActive(runId, state); return; }
          if (this.bailIfDisplaced(runId, state, stepId)) return;
          // Stopped while waiting: nothing ran, so the task goes back to what it was (#2396).
          if (waited && settledRun) {
            this.store.updateRun(runId, settledRun);
            if (settledStepPatch) this.store.updateStep(runId, stepId, settledStepPatch);
            this.store.appendEvent(runId, { type: 'lifecycle', message: 'stopped while waiting for the repository working tree — nothing was started' });
          } else {
            this.store.updateRun(runId, {
              status: 'cancelled',
              finishedAt: new Date().toISOString(),
              currentStepId: undefined,
            });
            this.store.appendEvent(runId, { type: 'lifecycle', message: 'run cancelled' });
          }
          this.dropActive(runId, state);
          return;
        }
        if (waited) this.store.appendEvent(runId, { type: 'note', message: 'repository working tree is free — starting' });
      }
    }
    this.armAutosave(runId, state);
    if (record) seedHandoffFile(this.dataDir, record); // idempotent — normally already there
    // Registry snapshot for `/skill` expansion. `execute` loads this for the workflow's own
    // sessions; a continuation builds its OWN ActiveRun, and without this the resumed session
    // expanded against an empty registry and leaked `/om-...` verbatim to the backend, which
    // answered "Unknown skill" (#811). Best-effort — discovery must never break Continue.
    state.skills = await discoverSkills(this.repoRoot, { includeHarness: state.includeHarnessSkills }).catch(() => [] as Skill[]);
    // A cancellation that landed during discovery dropped this registration; writing `running`
    // now would revive a run the user stopped.
    if (this.bailIfDisplaced(runId, state, stepId)) return;
    // The dispatch session snapshot — the SECOND of the two `ActiveRun` construction
    // sites (spec 2026-09-10-dispatch; AGENTS.md § "every construction site"). A Continue
    // that skipped this would resume a task with no dispatch prompt and no way to dispatch:
    // a run that quietly degrades into an ordinary task.
    this.prepareDispatchSession(runId, state);
    this.prepareAutomationsSession(state);
    this.prepareArtifactsSession(runId, state);

    // Cancellation may have retired this continuation while its async preparation was running.
    // Do not let the late promise make a durably cancelled run look active again.
    if (state.cancelled) {
      this.dropActive(runId, state);
      return;
    }

    let stepCost = 0;
    let turnText = '';
    // Whether the current turn made any tool calls — with `turnText` this is
    // what the empty-turn breaker reads, and it resets with it. Tracked in
    // BOTH turn-end handlers so the two cannot drift.
    let turnHadToolCall = false;
    let sessionError: string | undefined;
    let resumeHandle: string | undefined;
    const sink = this.makeUiSink(runId, stepId);
    const resumeGuard = new ResumeFallback(
      sessionId !== undefined,
      (event) => this.store.appendEvent(runId, { ...event, stepId }),
      (event) => this.handleRunnerUiEvent(runId, state, sink, event),
      backend,
    );
    // The gauges are Claude's; a turn on another backend would otherwise keep showing them.
    if (backend !== 'claude') this.store.clearLiveUsage(runId);
    const onEvent = (event: AgentEvent) => {
      if (state.cancelled || this.active.get(runId) !== state) return;
      if (event.type === 'usage-status') {
        // Record-only: the header gauges read the run record, the transcript never shows it.
        this.store.setLiveUsage(runId, event.status);
        return;
      }
      // A manager's connector list; a task's transcript has no use for it.
      if (event.type === 'mcp-servers') return;
      if (resumeGuard.hold(event)) {
        if (sessionError === undefined && event.type === 'error') {
          sessionError = event.message;
          interruptAfterGrace(state.session);
        }
        return;
      }
      if (event.type === 'image') {
        const saved = this.persistAttachment(runId, event.mediaType, event.data);
        if (saved) this.store.appendEvent(runId, { type: 'image', stepId, ...saved });
        return;
      }
      if (event.type === 'text') {
        turnText = appendTurnText(turnText, event.text);
        // `stripTaskMarkers` runs INNERMOST (#933): it deletes whole `CEZ:PR=`/`CEZ:ISSUE=`/
        // `CEZ:TITLE=` lines, so running it first lets the two trailing-marker strippers see a
        // `CEZ:MONITORING` / `CEZ:DONE` that an agent put ABOVE its task references. Outside-in
        // they saw those references and left the protocol marker in the transcript.
        const text = stripControlLines(stripAskMarkers(stripMonitoringMarker(stripDoneMarker(stripTaskMarkers(withoutAskCloseMarkers(readRoutineFollowUps(event.text).text))))));
        if (text) this.store.appendEvent(runId, { type: 'text', text, stepId });
        return;
      }
      if (event.type === 'tool-call') turnHadToolCall = true;
      this.store.appendEvent(runId, { ...event, stepId });
      if (event.type === 'error') {
        sessionError ??= event.message;
        state.session?.interrupt();
        return;
      }
      // Error results can report the charge after the error event. Keep accounting
      // while the session-error guard still prevents later success transitions.
      if (event.type === 'cost') {
        stepCost += event.usd;
        this.store.updateStep(runId, stepId, { costUsd: stepCost });
        return;
      }
      if (sessionError) return;
      if (event.type === 'session') {
        this.store.updateStep(runId, stepId, { sessionId: resumeHandle ?? event.sessionId, backend });
        resumeHandle = undefined;
      }
      if (event.type === 'token-usage') {
        this.store.updateStep(runId, stepId, { tokensUsed: event.tokensUsed });
      }
      if (event.type === 'turn-end') {
        // Belt-and-braces: v2 `turn.completed` already flushed the delta
        // coalescers; the v1 turn boundary flushes again (idempotent) so no
        // buffered delta can outlive its turn.
        sink.flushAll();
        turnText = this.store.redactRunText(runId, turnText);
        void this.recordTurnEnd(runId, turnText, state); // titleSummary + diffStat (#389)
        void this.rescanArtifacts(runId, { render: true }); // the guarantee behind the watcher (spec 2026-10-22-html-artifacts Q2), plus the impact backstop
        const sessionOpen = !state.cancelled && state.session?.open;
        // Did the backend end this turn purely to compact its own context (#955)? Absent on
        // every runner that has no such signal, and on every recording written before the
        // field existed — which is exactly the pre-#955 behaviour.
        const compacted = event.reason === 'context-compaction';
        // Computed here because `turnText` is cleared further down, and only when the
        // boundary actually exists — on every ordinary turn the whole #955 path, this extra
        // marker scan included, stays inert.
        const markerless = compacted && markerlessTurn(turnText);
        // Any turn that did NOT end at a compaction boundary is the evidence the session is
        // working again, so the anti-spin budget is restored. Before the early returns below,
        // because a turn that finished or dispatched is progress too.
        if (!compacted) state.compactionContinues = 0;
        // Before this turn's own `CEZ:ASK` is recorded: the twin of `runAgentStep`'s call.
        this.reviewTaskAsksAtTurnEnd(runId, state, turnText, compacted);
        const done = sessionOpen && endsWithDoneMarker(turnText);
        // The dispatch facts of this turn (spec 2026-09-10-dispatch), through the ONE helper both
        // turn-end handlers call. Inert for a run with no `dispatch`.
        const dispatchTurn = this.handleDispatchTurn(runId, turnText, {
          state,
          stepId,
          done: Boolean(done),
        });
        // `CEZ:ASK` → the user is genuinely blocked; wins over `CEZ:MONITORING`
        // (a pending question is always attention), loses to `CEZ:DONE` (#473)
        // and to a turn that dispatched, which parks as a monitor.
        const { ask, notes: askNotes } = resolveAskTurn(
          turnText,
          Boolean(sessionOpen) && !done && !dispatchTurn.dispatched,
        );
        // A turn without a validated ask proves the agent resumed useful work. Reset only the
        // consecutive bound here; `lastOverriddenAsk` stays sticky for the verbatim-repeat guard.
        if (!ask) state.consecutiveOverriddenAsks = 0;
        // A spawn parks the parent exactly as `CEZ:MONITORING` does — it is waiting on its
        // children, not on the user, and it has to surrender its slot to them. An over-budget run
        // parks `waiting` instead, whatever it asked for (Q6 ii).
        const monitoring =
          sessionOpen &&
          !done &&
          !ask &&
          !dispatchTurn.overBudget &&
          (dispatchTurn.dispatched || endsWithMonitoringMarker(turnText));
        // Snapshot BEFORE the reset below: the empty-turn streak is kept HERE, for every turn
        // end — monitoring, re-prompted or nudged — so a path that skips the nudge helper can
        // neither leave a stale streak behind nor hide an empty turn from it.
        const turnWasEmpty = turnText.trim() === '' && !turnHadToolCall;
        state.emptyTurnStreak = turnWasEmpty ? (state.emptyTurnStreak ?? 0) + 1 : 0;
        const endedText = turnText;
        if (done || ask || monitoring || dispatchTurn.dispatched) state.unmarkedNudged = false;
        turnText = '';
        turnHadToolCall = false;
        for (const note of askNotes) this.store.appendEvent(runId, { type: 'note', ...note, stepId });
        // The twin of `runAgentStep`'s rule (#1282): a turn retires the question park an earlier
        // turn left standing, and the waiting branch below sets it again only when THIS turn asks
        // and parks. A stale park would settle an idle close as an unanswered question and keep
        // a task under "needs you" that is no longer asking anything.
        if (state.askPark === 'waiting') {
          state.askPark = undefined;
          if (this.store.getRun(runId)?.askParked) this.store.updateRun(runId, { askParked: undefined });
        }
        if (done) {
          // Goal achieved (agent contract, #347) — same as in runAgentStep.
          const close = () => {
            this.store.appendEvent(runId, { type: 'lifecycle', message: 'goal achieved — session closed' });
            appendHandoffHeartbeat(this.dataDir, runId, 'turn complete — goal achieved, session closed');
            state.session?.end();
          };
          if (!this.landOnDone(runId, state, stepId, close)) close();
          return;
        }
        // Autonomous (#autonomous): never hand the ball back to the user. Nudge the agent to
        // keep going (bounded by MAX_AUTO_CONTINUES) instead of parking at `waiting`. Shared
        // with `runAgentStep`'s twin turn-end so the two cannot drift — including the shape:
        // hoisted out of the branch below because the heartbeat at the end of this handler
        // needs to know whether the turn parked.
        const nudged =
          dispatchTurn.rePrompted ||
          (!monitoring && (sessionOpen ? this.tryAutonomousNudge(runId, state, stepId, ask, dispatchTurn) : false));
        // Compaction alone never means the user owns the next action (#955). Tried LAST, so
        // every marker, the dispatch rules and the autonomous nudge keep their precedence —
        // the twin of `runAgentStep`'s call, through the one helper both sites share.
        const compactionContinued =
          !nudged && compacted && Boolean(sessionOpen)
            ? this.tryCompactionContinue(runId, state, stepId, { markerless, dispatchTurn })
            : false;
        // A managed run never waits on prose: nudge once, then park on a card the manager relays.
        const unmarked =
          sessionOpen && !nudged && !compactionContinued && !ask && !monitoring && !dispatchTurn.overBudget
            ? this.settleUnmarkedTurn(runId, state, stepId, endedText)
            : { continued: false, ask: null };
        const autoContinued = nudged || compactionContinued || unmarked.continued;
        if (sessionOpen) {
          if (!autoContinued) {
            // `CEZ:ASK` → park `waiting` (attention) AND surface the structured
            // question as an ask card (#473). `CEZ:MONITORING` → non-attention
            // `running`/`activity:'monitoring'` (#490). Both share the waiting
            // lifecycle (free the slot), while only plain waiting keeps the idle timer. Monitoring is
            // checked before the autonomous nudge, so it remains non-attention.
            const parkAsk = ask ?? unmarked.ask;
            const attentionRequest = parkAsk ? this.recordAsk(runId, sink, parkAsk) : undefined;
            if (parkAsk) {
              state.askPark = 'waiting';
              state.monitorHandoff = false;
            }
            if (monitoring) {
              this.store.updateRun(runId, { status: 'running', activity: 'monitoring' });
              this.store.updateStep(runId, stepId, { status: 'running' });
              // A park caused by this turn's own dispatch is slot-exempt outright — see
              // `enterMonitoring` and `busySlots`.
              this.enterMonitoring(runId, dispatchTurn.dispatched);
              this.clearIdleTimer(state);
              this.armMonitoringWakeTimer(runId, state);
            } else {
              this.store.updateRun(runId, { status: 'waiting', activity: undefined, askParked: parkAsk ? true : undefined, attentionRequest });
              this.store.updateStep(runId, stepId, { status: 'waiting' });
              this.leaveMonitoring(runId);
              this.clearMonitoringWakeTimer(state, runId);
            }
            this.parkRepoRoot(runId, state);
            this.waiting.add(runId);
            if (!monitoring) this.armIdleTimer(runId, state);
            this.releaseSlot();
          }
        }
        this.noteWindowProven(runId);
        // A nudged turn did NOT park, so it must not report that it did: the handoff file is
        // the rolling context the agent reads back on resume (spec 007), not a log, and an
        // autonomous run writing up to MAX_AUTO_CONTINUES "status=waiting" lines would tell it
        // the exact opposite of what happened.
        appendHandoffHeartbeat(
          this.dataDir,
          runId,
          `turn complete — status=${
            compactionContinued
              ? 'running (context compacted, continuing)'
              : unmarked.continued
                ? 'running (asked to finish or raise a question)'
                : autoContinued
                ? 'running (autonomous nudge)'
                : monitoring
                  ? 'monitoring'
                  : sessionOpen
                    ? 'waiting'
                    : 'running'
          }`,
        );
      }
    };

    // Backend + model come off the record: the run's current backend by default, or the
    // follow-up override that `continueRun` persisted before scheduling (#401).
    const continueBackend = backend;
    /** Settle this turn as a failure before anything is spawned — the shape both
     *  pre-spawn gates below need (model identity, #405; temp directory, #785). */
    const failBeforeSpawn = (message: string): void => {
      if (state.cancelled || this.active.get(runId) !== state) {
        this.dropActive(runId, state);
        return;
      }
      const failedAt = new Date().toISOString();
      sink.sessionEnded('error', message);
      this.store.updateStep(runId, stepId, {
        status: 'failed',
        error: message,
        finishedAt: failedAt,
        // The fresh session pinned up front was never created: leaving its id on the step
        // would make the next Continue `--resume` a conversation that does not exist.
        ...(sessionId === undefined ? { sessionId: undefined } : {}),
      });
      this.publishRunFailure(runId, {
        status: 'failed',
        error: `continue failed: ${message}`,
        finishedAt: failedAt,
        currentStepId: undefined,
      });
      this.store.appendEvent(runId, {
        type: 'lifecycle',
        message: `continue failed — ${message}`,
      });
      this.dropActive(runId, state);
    };
    // Admission may have waited in the queue. Recheck consent, account existence and the
    // provider before preparing the session; consent is checked again after preparation.
    const fallback = this.store.getRun(runId);
    if (fallback?.fallbackEpisode?.current?.stepId === stepId) {
      const profile = fallback.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID;
      const accounts = await loadFallbackAccounts();
      const missing = profile !== DEFAULT_AGENT_ACCOUNT_ID
        && !accounts?.accounts.some((account) => account.id === profile && account.provider === backend);
      const refusal = missing ? 'fallback account no longer exists'
        : await this.fallbackProviderRefusal(backend, profile);
      if (this.disposed || state.cancelled) { this.dropActive(runId, state); return; }
      if (!fallback.fallbackPolicy || !fallbackConsentCurrent(fallback.fallbackPolicy as AgentFallbackPolicy, getAgentFallbackPolicySync(this.repoRoot))) {
        failBeforeSpawn('automatic fallback was switched off before the next agent started');
        return;
      }
      if (refusal) { failBeforeSpawn(refusal); return; }
    }
    // Resuming reattaches to a session that lives inside ONE account's config dir, so the
    // continuation must run under the account that created it — not whatever the project has
    // been switched to since. The owning step is the one carrying this session id.
    const owningStep = sessionId === undefined
      ? undefined
      : record?.steps.find((s) => s.sessionId === sessionId);
    const resumedProfileId = owningStep?.profileId;
    // The owning step also names the session's tools: resolve `allowedTools`/`bashAllowlist`
    // from the persisted `workflowDef` exactly as the first spawn did (`runAgentStep`).
    // Rebuilding with the bare DEFAULT_ALLOWED_TOOLS silently revoked every per-step grant
    // (MCP servers, subagents) on Continue, restart recovery and the usage-limit auto-resume
    // — and dropping `bashAllowlist` WIDENED Bash from an allowlist to unrestricted
    // (`AgentRunSpec.allowedTools`, #430). Record steps share ids with `workflowDef.steps`;
    // a synthetic `continue-N` owner and a fresh-session continuation (backend switch — no
    // owning session) both extend the run's tail, so they resolve from the definition's last
    // agent step. A legacy record without `workflowDef` (#367), or a session no step owns,
    // keeps today's defaults.
    const defSteps = record?.workflowDef?.steps;
    const toolsStep =
      defSteps === undefined || (sessionId !== undefined && owningStep === undefined)
        ? undefined
        : defSteps.find((s) => s.id === owningStep?.id)
          ?? [...defSteps].reverse().find((s) => stepKind(s) === 'agent');
    const savedTools = savedContinuationTools(record, owningStep);
    if (continueBackend === 'codex' && record?.workflowDef?.graph && !savedTools &&
      (!owningStep || (!owningStep.id.startsWith('continue-') && !defSteps?.some(s => s.id === owningStep.id)))) {
      failBeforeSpawn('codex: cannot restore this legacy graph step’s tool policy safely; start a new restricted task');
      return;
    }
    const continuationTools = resolveAgentStepTools(state, toolsStep, savedTools);
    // The task's PR ended since its last turn: start this one on a fresh branch off the base,
    // before the session opens, never under a live turn.
    let reforkNote: string | undefined;
    // A dispatched child's branch is its parent's to merge, not a PR's, and a read-only task opens
    // none, so both are left alone. `startRun` never gives a worktree task `readOnly` today: that
    // check is a defensive guard, not a live path.
    if (record?.worktreePath && state.cwd === record.worktreePath && state.cwd !== this.repoRoot && !record.readOnly
      && !record.dispatch?.parentRunId && !workflowChecksOutPr(record.workflowDef)) {
      const refork = await reforkMergedBranch({
        worktree: state.cwd, run: this.store.getRun(runId) ?? record, lookupPr: this.prEndLookup,
      });
      if (this.disposed || state.cancelled || this.active.get(runId) !== state) {
        this.dropActive(runId, state);
        return;
      }
      if (refork.kind === 'blocked') {
        failBeforeSpawn(refork.message);
        return;
      }
      if (refork.kind === 'reforked') {
        // The old PR stays in `prRefs`; clearing the created URL lets the next open-pr open a new one.
        this.store.updateRun(runId, { branch: refork.to, baseBranch: refork.base, pullRequestUrl: undefined, diffStat: undefined });
        this.store.appendEvent(runId, {
          type: 'note',
          message: `${refork.why === 'contained' ? `${refork.from} is already in ${refork.base}` : `PR #${refork.prNumber} merged`} — continuing on a fresh branch ${refork.to} off ${refork.base}`
            + (refork.carried ? `; carried ${refork.carried} later commit(s)` : '')
            + (refork.skippedMerges ? `; ${refork.skippedMerges} merge commit(s) left on ${refork.from}` : ''),
        });
        reforkNote = reforkPromptNote(refork);
      }
    }
    // Re-export the PR head BEFORE `workflowLaunchSpec` checks whether `prCheckoutDir` exists:
    // `github.pr-checkout` only runs at workflow start, so a continued, fresh-continued, retried
    // or switched review task would otherwise read a stale head (or no checkout at all).
    const prCheckoutNote = record ? await this.refreshPrCheckout(runId, state, record, prompt) : undefined;
    if (this.disposed || state.cancelled || this.active.get(runId) !== state) {
      this.dropActive(runId, state);
      return;
    }
    const continueLaunch = workflowLaunchSpec(record?.workflowDef, state, { artifacts: artifactsDir(this.dataDir, runId), prCheckout: prCheckoutDir(this.dataDir, runId) });
    this.store.updateStep(runId, stepId, { toolPolicy: continuationTools });
    // The temp-directory preflight (#785) rides along with the account resolution: a resumed
    // turn hits the same broken `/tmp` a fresh one would, and an agent whose shell silently
    // returns nothing is worse than a turn that refuses to start and says why.
    let continueProfile: Awaited<ReturnType<RunManager['agentEnvForStep']>>;
    try {
      continueProfile = await this.agentEnvForStep(runId, continueBackend, {
        generateFollowups,
        recordedProfileId: resumedProfileId,
      });
    } catch (err) {
      if (!(err instanceof AgentTempDirError || err instanceof TrackerAgentBindingError || err instanceof AgentAccountUnavailableError)) throw err;
      failBeforeSpawn(err.message);
      return;
    }
    this.store.updateStep(runId, stepId, { profileId: continueProfile.profileId });

    // A cancellation during the run-up above finds no session to signal, so it is only felt here:
    // spawning now would leave an orphan turn writing into a task that has already moved on.
    if (this.bailIfDisplaced(runId, state, stepId)) return;

    // Apply the SAME canonical-identity gate the first spawn applies (#405, review M1).
    // A follow-up may switch both runner and model (#401), so without this the record keeps
    // asserting the identity the run STARTED with while a different model serves the turn —
    // the exact defect that PR existed to remove — and the raw record string reaches the CLI
    // in the un-normalised wire form the first step already converted away (`anthropic/opus`
    // instead of `opus`). Fail loud here too rather than let the backend pick a default.
    let continueModel: string | undefined;
    try {
      // The step that owns the session keeps its own model across Continue, auto-resume and
      // restart recovery (#1488); every path lands here, so this is the one place to resolve it.
      const modelsLocked = agentModelsLocked(this.repoRoot);
      const turnModel = modelsLocked
        ? undefined
        : resolveContinuationModel(record, stepId, sessionId, continueBackend);
      const normalized = normalizeModelForBackend(
        continueBackend,
        turnModel,
        continueProfile.apiKeyAccount ? { apiKeyAccount: true } : { configuredProvider: await configuredModelProvider(continueBackend, state.cwd) },
      );
      continueModel = normalized?.backendModel;
      // A locked turn records nothing, so unlocking later falls back to the step/run pin.
      if (!modelsLocked) this.store.updateStep(runId, stepId, { model: turnModel ?? '' });
      this.store.updateRun(runId, {
        modelIdentity: normalized ? formatModelIdentity(normalized.identity) : undefined,
      });
      if (normalized) {
        this.store.updateStep(runId, stepId, { modelIdentity: formatModelIdentity(normalized.identity) });
      }
    } catch (err) {
      if (!(err instanceof ModelIdentityError)) throw err;
      failBeforeSpawn(err.message);
      return;
    }

    if (!state.enforceReadOnly) {
      const refusal = readOnlyWorkflowRefusal(record?.workflowDef, continueBackend);
      if (refusal) {
        failBeforeSpawn(refusal);
        return;
      }
    }
    const continuePrivateMcp = !record?.workflowDef || !isReadOnlyWorkflow(record.workflowDef);
    const runner = createRunner(continueBackend);
    const continueMcp = continuePrivateMcp ? await this.privateMcpForLaunch(continueBackend, onEvent) : [];
    if (state.cancelled) { this.dropActive(runId, state); return; }
    state.currentStepId = stepId;
    this.beginUsageInvocation(runId, state, stepId);
    // A continuation's opening message becomes the session's `userPrompt` and never passes
    // through `deliverMessage`, so it needs the SAME delivery-only `/skill` rewrite the
    // live path applies (#811). Delivery-only: the `user-message` event above already
    // persisted the user's original text, and the transcript must keep showing that.
    const continueSkills = await this.provisionTaskSkills(state, { slash: leadingSlashSkillName(prompt), text: prompt });
    const recordedPrompt = this.dispatchExtraPrompt(runId, await this.refreshedExtraPrompt(runId, record?.systemPrompt));
    await this.makeDiskRoom(runId, state.cwd);
    // Preparation awaits can outlive consent or this state's ownership. Revalidate after
    // the last await, before consuming inbox messages or opening a provider session.
    if (this.disposed || state.cancelled || this.active.get(runId) !== state) {
      this.dropActive(runId, state);
      return;
    }
    if (fallback?.fallbackEpisode?.current?.stepId === stepId) {
      const current = this.store.getRun(runId);
      if (!current?.fallbackPolicy || !fallbackConsentCurrent(
        current.fallbackPolicy as AgentFallbackPolicy, getAgentFallbackPolicySync(this.repoRoot),
      )) {
        failBeforeSpawn('automatic fallback was switched off before the next agent started');
        return;
      }
    }
    if (continueSkills.missingShared.length) this.store.appendEvent(runId, missingSharedSkillsEvent(stepId, continueSkills.missingShared));
    const expandedPrompt = [
      continueProfile.trackerContext,
      reforkNote,
      prCheckoutNote,
      expandRegistrySlashSkillText(prompt, state.skills ?? [], continueBackend, continueSkills.missingShared),
      ...taskSkillNotes(continueSkills),
    ].filter(Boolean).join('\n\n');
    // Reports that arrived while this run had no session (spec Q7) open the continuation, ahead
    // of whatever prompted it — a commander resumed by its own children's reports has to be told
    // what they said. Delivery-only, like the `/skill` rewrite above.
    const treeReports = this.flushPendingReports(runId);
    const treeInbox = this.flushInbox(runId);
    // Questions the user skipped while the session was closed, then the ones still open (Questions inbox spec).
    const askNotes = this.store.takeAskNotes(runId);
    const asksBlock = openAsksBlock(this.store.getRun(runId)?.asks);
    const stoppedNote = this.takeStoppedProcessesNote(runId);
    const treeBlocks = [treeReports, treeInbox, ...askNotes, asksBlock, stoppedNote].filter((block): block is string => Boolean(block));
    // A fresh read must not be anchored on earlier verdicts, the handoff's included (#2513).
    const freshPrompt = freshContext ? `${FRESH_CONTEXT_NOTE}\n\n${expandedPrompt}` : expandedPrompt;
    const openingPrompt = treeBlocks.length ? `${treeBlocks.join('\n\n')}\n\n---\n\n${freshPrompt}` : freshPrompt;
    // The previous runner's portable context (#954) opens the session first, then the tree
    // blocks above, then the instruction that prompted this continuation.
    const withContext = (context: string | undefined) => context
      ? `${context}\n\n---\n\n## New user instruction\n${openingPrompt}`
      : openingPrompt;
    state.grantedAttachmentLibrary = this.prepareAttachmentLibrary();
    this.clearTestCommandRecord(runId);
    const planUsage = this.planUsageTracker(runId, continueProfile.planUsageAccount);
    const launch = (launchSessionId: string, resume: boolean, context: string | undefined): AgentSession => {
      const contextualOpeningPrompt = withContext(context);
      const started = runner.startSession(
        {
          // The Continue step is a fresh agent session on the same run — the
          // user's global rules come FIRST at the top of the system prompt, then
          // dispatch/automations guidance, then the project/task rules, then the
          // artifacts and handoff contracts.
          systemPrompt: composeSystemPrompt(
            recordedPrompt.globalBlock,
            dispatchPromptPart(state.dispatchPrompt, recordedPrompt.combined),
            state.automationsPrompt,
            recordedPrompt.rest,
            artifactsPromptPart(artifactsDir(this.dataDir, runId)),
            generateFollowups ? HANDOFF_INSTRUCTIONS : HANDOFF_ONLY_INSTRUCTIONS,
          ),
          userPrompt: attachments.length
            ? `${contextualOpeningPrompt}\n\n${pastedAttachmentsText(attachments, this.attachmentLibraryHint(attachments, state.grantedAttachmentLibrary))}`
            : contextualOpeningPrompt,
          ...(openingImages.length ? { images: openingImages } : {}),
          cwd: state.cwd,
          ...continuationTools,
          ...(state.bypassPermissions && !continuationTools.enforceReadOnly && !continueLaunch.readOnlyWorkflow ? { bypassPermissions: true } : {}),
          ...(continueLaunch.artifactsWriteDir ? { artifactsWriteDir: continueLaunch.artifactsWriteDir } : {}),
          ...(continueLaunch.readOnlyWorkflow ? { strictPermissions: true } : {}),
          ...(continueLaunch.readOnlyPaths.length ? { readOnlyPaths: continueLaunch.readOnlyPaths } : {}),
          additionalDirectories: [
            ...agentDirectories(
              join(this.dataDir, 'runs'),
              state.grantedAttachmentLibrary,
              continueProfile.env,
            ),
            ...continueLaunch.prDirs,
          ],
          env: continuationTools.enforceReadOnly ? { ...continueProfile.env, ...readOnlyEnv() } : continueProfile.env,
          publication: continueProfile.publication,
          onUsageWindows: continueProfile.onUsageWindows,
          // A private server's tools are writes nothing here can vouch for.
          mcpServers: continuationTools.enforceReadOnly ? [] : continueMcp,
          model: continueModel,
          reasoningEffort: continuationReasoningEffort,
          sessionId: launchSessionId,
          resume,
          timeoutMs: 0,
        },
        (event) => { noteAgentOutput(state, event); planUsage?.event(event); onEvent(event); },
        {
          onResumeSession: ({ sessionId }) => { resumeHandle = sessionId; },
          onUiEvent: (event) => {
            planUsage?.ui(event);
            if (!resumeGuard.holdUi(event)) this.handleRunnerUiEvent(runId, state, sink, event);
          },
          canAskPermission: () => this.canAskPermission(state),
        },
      );
      state.session = resume ? resumeGuard.track(started) : started;
      state.sessionEverOpened = true;
      state.lastOutputAt = Date.now();
      state.openToolCalls = undefined;
      // Set before the flush: `session.started` arrives later, and a buffered `/command` picks its variant by it.
      state.sessionBackend = continueBackend;
      this.flushDeferred(runId);
      state.interrupt = () => started.interrupt();
      if (started.pid !== undefined) registerRunProcess(runId, started.pid);
      return started;
    };
    let session = launch(spawnSessionId, sessionId !== undefined, portableContext);

    const finishedAt = () => new Date().toISOString();
    try {
      try {
        await session.result;
        if (sessionError) throw new Error(sessionError);
      } catch (err) {
        // The backend lost the session this task resumes (#1193): continue in a fresh
        // session seeded with the task's persisted state instead of failing every Continue.
        // That state is the whole record, so it also carries turns from before a `--fresh` Continue.
        const replay = state.cancelled || this.active.get(runId) !== state ? undefined : resumeGuard.takeFallback(err);
        if (!replay || !recordBeforeTurn || sessionId === undefined) throw err;
        sessionError = undefined;
        turnText = '';
        const freshId = randomUUID();
        this.store.updateStep(runId, stepId, { sessionId: freshId });
        this.store.appendEvent(runId, { type: 'note', stepId, message: MISSING_SESSION_NOTE });
        const context = freshContinuationContext(
          { ...recordBeforeTurn, steps: recordBeforeTurn.steps.filter((step) => step.id !== stepId) },
          this.store.readEvents(runId).filter((event) => event.stepId !== stepId),
          this.attachmentsDir(runId),
        );
        await trackFallbackOutcome(() => {
          session = launch(freshId, false, context);
          for (const content of replay) session.sendMessage(content);
          return session.result;
        }, {
          cancelled: () => state.cancelled || this.active.get(runId) !== state,
          sessionError: () => sessionError,
        });
        if (sessionError) throw new Error(sessionError);
      }
      // The memory guard closed this session: settle it through the failure path, not as a finish.
      const memoryStop = this.memoryPausing.get(runId);
      if (memoryStop && !state.cancelled) throw new Error(memoryStop);
      // Before any branch below publishes a terminal status: the finally's autosave comes after it.
      state.turnSettled = true;
      sink.sessionEnded(state.cancelled ? 'cancelled' : 'end_turn');
      if (state.released) {
        this.store.updateStep(runId, stepId, { status: 'cancelled', finishedAt: finishedAt() });
        this.store.appendEvent(runId, { type: 'note', message: RELEASED_SESSION_SETTLED_NOTE });
        return;
      }
      if (this.active.get(runId) !== state) return;
      if (state.switchingAgent) return;
      if (state.cancelled) {
        this.store.updateStep(runId, stepId, { status: 'cancelled', finishedAt: finishedAt() });
        this.store.updateRun(runId, { status: 'cancelled', finishedAt: finishedAt(), currentStepId: undefined });
        this.store.appendEvent(runId, { type: 'lifecycle', message: 'run cancelled' });
        appendHandoffHeartbeat(this.dataDir, runId, `step "${stepId}" complete — status=cancelled`);
      } else if (this.active.get(runId) === state && this.idleParks(runId, state)) {
        state.askPark = undefined;
        this.parkIdleClosed(runId, finishedAt());
      } else if (state.askPark === 'waiting' && this.active.get(runId) === state) {
        state.askPark = undefined;
        this.settleUnansweredPark(runId, finishedAt(), state.monitorHandoff === true);
        appendHandoffHeartbeat(this.dataDir, runId, `step "${stepId}" complete — status=failed`);
      } else if (this.active.get(runId) === state && (await this.idleClosedFails(runId, state))) {
        // Review Git can outlive cancellation and retirement of this continuation.
        if (state.cancelled || this.active.get(runId) !== state) return;
        const message = this.inactivityFailureMessage();
        const failedAt = finishedAt();
        this.store.updateStep(runId, stepId, { status: 'failed', error: message, finishedAt: failedAt });
        this.publishRunFailure(runId, {
          status: 'failed',
          error: message,
          finishedAt: failedAt,
          currentStepId: undefined,
          idleClosedAt: failedAt,
        });
        this.store.appendEvent(runId, { type: 'lifecycle', message: IDLE_CLOSED_LIFECYCLE });
      } else if (!state.cancelled && this.active.get(runId) === state) {
        this.store.updateStep(runId, stepId, { status: 'done', finishedAt: finishedAt() });
        this.store.appendEvent(runId, { type: 'step-end', stepId, status: 'done' });
        if (await this.settleSuccess(runId, state)) {
          appendHandoffHeartbeat(this.dataDir, runId, `step "${stepId}" complete — status=done`);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      state.turnSettled = true;
      sink.sessionEnded('error', message);
      if (state.released) {
        this.store.updateStep(runId, stepId, { status: 'failed', error: message, finishedAt: finishedAt() });
        this.store.appendEvent(runId, { type: 'note', message: RELEASED_SESSION_SETTLED_NOTE });
      } else if (!state.cancelled && this.active.get(runId) === state) {
        this.store.updateStep(runId, stepId, { status: 'failed', error: message, finishedAt: finishedAt() });
        appendHandoffHeartbeat(this.dataDir, runId, `step "${stepId}" complete — status=failed`);
        const failedAt = finishedAt();
        const parked = this.publishRunFailure(runId, {
          status: 'failed',
          error: `continue failed: ${message}`,
          finishedAt: failedAt,
          currentStepId: undefined,
          // A session that crashed while parked on a question leaves that question unanswered.
          ...(state.askPark === 'waiting' ? { awaitingAnswerSince: failedAt } : {}),
        });
        if (!parked) this.store.appendEvent(runId, { type: 'lifecycle', message: `continue failed — ${message}` });
      }
    } finally {
      planUsage?.close();
      this.recordUsagePeaks(runId, state);
      this.clearIdleTimer(state);
      this.clearAutosaveTimer(state);
      if (
        !state.cancelled &&
        !state.autosaveCheckpointBlocked &&
        this.active.get(runId) === state &&
        state.cwd !== this.repoRoot &&
        !this.store.getRun(runId)?.harness
      ) {
        await autosaveCommit(state.cwd, 'turn end', await currentCheckExclusions(state.cwd, state.autosaveExcludedPaths));
      }
      this.dropActive(runId, state);
    }
  }

  // ---- execution -----------------------------------------------------------

  private async execute(runId: string, workflow: WorkflowDef, input: StartRunInput, ownerToken?: symbol): Promise<void> {
    const original = this.store.getRun(runId);
    const switchedWorkflow = original?.agentSwitch?.workflow === true;
    // The interrupted session and its workflow checkpoint survive missing attempt accounting.
    const resumeStep = input.usageLimitResume && original ? this.interruptedWorkflowStep(original) : undefined;
    const repair = original?.agentSwitch?.checkRepair;
    const resumeCursor = repair && repair.stepId === resumeStep?.id ? repair.checkId : resumeStep?.id;
    const state: ActiveRun = {
      includeHarnessSkills: isHarnessWorkflow(workflow),
      workflow,
      ownerToken: ownerToken ?? Symbol('run-owner'),
      cancelled: false,
      interrupt: () => undefined,
      interruptHandlers: new Set(),
      cwd: this.repoRoot,
      liveSessions: new Set(),
      unprovenSessions: new Map(),
      autonomous: input.autonomous === true,
      autoContinues: 0,
      supervisedContinues: 0,
      emptyTurnStreak: 0,
      autosaveExcludedPaths: this.checkArtifactSnapshots.get(runId) ?? new Map(),
      checkInProgress: false,
      autosaveCheckpointBlocked: this.autosaveCheckpointBlockedRuns.has(runId),
    };
    this.checkArtifactSnapshots.set(runId, state.autosaveExcludedPaths);
    this.active.set(runId, state);
    this.starting.delete(runId);
    const emit = (event: { type: string; stepId?: string; [k: string]: unknown }) => {
      if (this.active.get(runId) !== state || state.cancelled) return;
      this.store.appendEvent(runId, event);
    };

    // Resolve the agent backend for this run: the task choice (GUI) wins over
    // the config default. Per-step `runner` can still override it below.
    const config = await loadConfig(this.repoRoot);
    const taskBackend: RunnerId = (original?.agentSwitch?.workflow ? original.runner : input.runner) ?? config.defaultRunner;
    const effortIssue = agentModelsLocked(this.repoRoot) || original?.agentSwitch?.workflow
      ? undefined
      : reasoningEffortIssue(workflow, taskBackend, input.reasoningEffort);
    if (effortIssue) {
      const finishedAt = new Date().toISOString();
      this.store.updateRun(runId, {
        status: 'failed',
        error: effortIssue,
        finishedAt,
        currentStepId: undefined,
      });
      emit({ type: 'lifecycle', message: `run failed — ${effortIssue}` });
      this.dropActive(runId);
      return;
    }
    // The account may have gone into a usage-limit hold since this run was dequeued — the queue
    // gate cannot be the only one, because dequeue is not the moment of no return. Nothing has
    // happened yet here, so the run goes back to the queue untouched (spec
    // 2026-08-03-auto-resume-after-usage-limit).
    if (this.requeueWhileHeld(runId, workflow, input, taskBackend)) return;
    // The project's default workspace (spec 2026-10-20-trunk-based-projects), for every caller
    // that left it open — the composer, automations, the CLI. Never for variants, dispatch or a PR head.
    const defaultable = this.store.getRun(runId);
    if (
      input.worktree === undefined &&
      !isHarnessWorkflow(workflow) &&
      config.taskWorkspace === 'in-place' &&
      !defaultable?.groupId &&
      !defaultable?.dispatch &&
      !input.dispatchIntent &&
      !input.forkRef
    ) {
      input = { ...input, worktree: false };
      this.store.updateRun(runId, { worktree: false });
    }
    state.readOnly = input.readOnly === true && input.worktree === false;
    state.enforceReadOnly = state.readOnly && input.enforceReadOnly === true;
    state.autoLand = await this.landingPolicy(this.store.getRun(runId), config, (message) =>
      this.store.appendEvent(runId, { type: 'note', message }),
    );
    state.bypassPermissions = await this.bypassPolicy(state.readOnly, config, (message) =>
      this.store.appendEvent(runId, { type: 'note', message }),
    );
    // Extra system prompt (R2 2.3): POST override > config default; echoed on
    // the record so the UI/API can show what the run actually used. The landing permission or the
    // read-only rule rides along, so a Continue (which reads the record) keeps it.
    // A usage-limit resume reuses the recorded prompt verbatim, as Continue does: the record holds
    // only the composed form, and re-composing it would repeat its landing/read-only parts.
    const resumedWorkflow = switchedWorkflow && original?.graphState?.cursor !== undefined;
    const extraSystemPrompt = (resumeStep || resumedWorkflow) && original?.systemPrompt !== undefined
      ? original.systemPrompt
      : composeSystemPrompt(
        resolveExtraSystemPrompt(input.systemPrompt, config.systemPrompt, (await loadWorkspaceConfig().catch(() => null))?.systemPrompt),
        managerTaskRule(this.store.getRun(runId), this.isManagedRunId(runId)),
        state.autoLand ? landingPromptPart(state.autoLand.baseLabel, state.autoLand.checks, state.autonomous === true) : undefined,
        state.readOnly ? READ_ONLY_PROMPT : undefined,
      ) || undefined;
    // Canonical provider/model identity (#405) — the normalised `provider/model`
    // the task ran with, persisted for cost attribution / reproducible replay
    // beside the free-text `model`. Best-effort here (a per-step `runner`/`model`
    // can still override below); the authoritative fail-loud gate is at spawn.
    let modelIdentity: string | undefined;
    try {
      const normalized = normalizeModelForBackend(
        taskBackend,
        agentModelsLocked(this.repoRoot) ? undefined : input.model,
        { configuredProvider: await configuredModelProvider(taskBackend, this.repoRoot) },
      );
      modelIdentity = normalized ? formatModelIdentity(normalized.identity) : undefined;
    } catch {
      // An unresolvable task-level model surfaces loudly at the step below; the
      // metadata echo stays absent rather than guessing.
    }
    // A switch during the awaits above already requeued the run: `running` would strand it.
    if (state.cancelled) {
      this.dropActive(runId, state);
      return;
    }
    this.store.updateRun(runId, {
      status: 'running',
      startedAt: (resumeStep || resumedWorkflow ? original?.startedAt : undefined) ?? new Date().toISOString(),
      runner: original?.agentSwitch?.workflow ? original.runner : taskBackend,
      systemPrompt: extraSystemPrompt,
      modelIdentity,
    });
    emit({ type: 'lifecycle', message: `run ${resumeStep ? 'resumed' : 'started'} — workflow "${workflow.name}" (runner: ${taskBackend})` });

    // Worktree per task (spec 006): the agent works on its own branch in
    // `.ai/cezar/worktrees/<id>`, never in the user's working tree. A Git task
    // that requests isolation fails closed if the worktree cannot be
    // established; only explicit opt-out and non-Git modes run in place.
    const repo = await getRepoInfo(this.repoRoot);
    if (state.cancelled) {
      this.dropActive(runId, state);
      return;
    }
    let switchInPlaceTo: string | undefined;
    if (resumeStep || resumedWorkflow) {
      await rematerializeReclaimedWorktree(this.repoRoot, this.store, runId);
      const worktreePath = this.store.getRun(runId)?.worktreePath;
      if (worktreePath && existsSync(worktreePath)) state.cwd = worktreePath;
      if (state.cwd !== this.repoRoot) await this.restoreWorktreeDeps(runId, worktreePath);
    }
    if ((resumeStep || resumedWorkflow) && state.cwd !== this.repoRoot) {
      // Reuse the tree as the agent left it, including a branch it checked out itself — under the
      // same agent lease the fresh path and `runContinuation` hold, so no reclaim races the agent.
      state.releaseWorktree = await this.lifecycle.acquireAgentLease(runId);
      this.armAutosave(runId, state);
      emit({ type: 'note', message: 'resuming in the existing task worktree' });
    } else if (repo && input.worktree === false) {
      // Composer opt-out: run in the repo working tree, no branch/worktree. The
      // repository-root lease serializes these runs by default; the explicit
      // CEZ_DISABLE_REPO_LOCK=1 escape hatch allows unsafe overlap.
      const recordedRun = this.store.getRun(runId);
      if (recordedRun?.inPlaceBranch) {
        // spec 2026-10-19-repo-git-sync: fork the checkout itself onto a task branch. A recorded
        // branch that already exists (restart, or the user's own name) is switched to instead.
        const branch =
          recordedRun.branch ??
          (await this.awaitGeneratedBranch(runId, config.branchNaming, (message) => emit({ type: 'note', message }))) ??
          branchFor(runId);
        if (state.cancelled) {
          this.dropActive(runId, state);
          return;
        }
        // Recorded now so a requeue keeps the name; switched once the repo-root lease is held.
        this.store.updateRun(runId, { branch });
        switchInPlaceTo = branch;
      } else {
        // In-place runs never fork, so nothing will ever read the namer's branch answer.
        this.pendingBranchNames.delete(runId);
        emit({ type: 'note', message: 'worktree off — running in the repo working tree' });
        // Pin the starting commit: the session's Changes and Commits views use it
        // as their stable lower bound while reading the current working copy.
        const startingCommit = resumeStep || resumedWorkflow ? undefined : await getHeadCommit(repo.root);
        if (startingCommit) this.store.updateRun(runId, { baseBranch: startingCommit });
      }
    } else if (repo) {
      emit({
        type: 'note',
        message: `worktree on — using an isolated task worktree (${input.worktree === true ? 'explicit request' : 'default'})`,
      });
      // Fork from the configured base branch (config.json `baseBranch`, e.g.
      // `develop`) — also the target of the eventual draft PR. Unresolvable
      // (typo, not fetched) → note + the currently checked-out branch. Either
      // way the base goes through `resolveBaseRef` (`chooseForkBase`), which
      // fetches origin first so a new task forks from the newest tip, never a
      // stale local ref — while a checked-out branch that diverged from origin
      // keeps the user's local work.
      //
      // A task that already recorded a fork point keeps it: its worktree is
      // reused as-is, and re-resolving against a since-changed config would
      // silently re-anchor the `merge-base` every diff/shortstat is measured
      // from, shifting "what did this task change" under an existing task.
      const recordedRun = this.store.getRun(runId);
      const recorded = recordedRun?.baseBranch;
      if (!recorded && config.baseBranch && isHarnessWorkflow(workflow)) {
        // A configured base that is not the remote default is usually a
        // leftover from an old branching model — warn, don't override
        // (run 9788d87f forked from a base 11 days stale and "lost" files).
        // Harness runs only, where start already gates on it: an ordinary run
        // keeps main's path, with no extra git call and no note.
        const remoteDefault = await remoteDefaultBranch(this.repoRoot).catch(() => null);
        const staleNote = staleBaseNote(config.baseBranch, remoteDefault);
        if (staleNote) emit({ type: 'note', message: staleNote });
      }
      const base =
        recorded ??
        (await chooseForkBase(this.repoRoot, repo.branch, config.baseBranch, (message) =>
          emit({ type: 'note', message }),
        ));
      try {
        // A recorded branch (restart, rematerialize) always wins — a named branch cannot be
        // recomputed from the id. A fresh run waits, bounded, for the namer's branch instead.
        const branch =
          recordedRun?.branch ??
          (await this.awaitGeneratedBranch(runId, config.branchNaming, (message) =>
            emit({ type: 'note', message }),
          ));
        // The wait can last the namer's whole timeout; a Cancel during it must not fork.
        if (state.cancelled) {
          this.dropActive(runId, state);
          return;
        }
        await this.makeDiskRoom(runId, this.repoRoot);
        // The reclaim pass can take a while; a Cancel during it must not fork either.
        if (state.cancelled) {
          this.dropActive(runId, state);
          return;
        }
        const preparationController = new AbortController();
        state.interrupt = () => preparationController.abort();
        // A generated name git still refuses (ref race, an exotic conflict) degrades to
        // `cez/<id8>`, never fails the task. A recorded branch is the run's own: no fallback.
        const wt = await this.lifecycle.prepare(runId, base, {kind: 'initial', runId}, preparationController.signal, {
          branch,
          generated: branch !== undefined && recordedRun?.branch === undefined,
          onFallback: (reason) => emit({
            type: 'note',
            message: `generated branch "${branch}" could not be created (${reason}) — using the default cez/ branch`,
          }),
        });
        if (state.cancelled) { this.dropActive(runId, state); return; }
        if (!wt.ready) { this.parkLifecycle(runId, state, wt.operationId); return; }
        state.cwd = wt.path;
        state.releaseWorktree = await this.lifecycle.acquireAgentLease(runId);
        this.store.updateRun(runId, {
          worktreePath: wt.path,
          branch: wt.branch,
          baseBranch: wt.baseBranch,
        });
        emit({ type: 'note', message: `worktree ready — branch ${wt.branch} (base ${wt.baseBranch})` });
        if (wt.seeded?.length) emit({ type: 'note', message: `seeded personal agent config: ${wt.seeded.join(', ')}` });
        if (wt.deps) emit({ type: 'note', message: depsCloneNote(wt.deps) });
        // Seed from this manager's project root: each multi-project context has
        // its own manager/repoRoot and must never copy another project's layer.
        this.armAutosave(runId, state);
      } catch (err) {
        if (state.cancelled) {
          this.dropActive(runId, state);
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        const error = `worktree creation failed: ${message}`;
        emit({ type: 'note', message: `${error} — task stopped before workflow execution` });
        this.settleOwnedOrRelease(runId, state, () => {
          this.publishRunFailure(runId, {
            status: 'failed',
            error,
            finishedAt: new Date().toISOString(),
            currentStepId: undefined,
          });
          emit({ type: 'lifecycle', message: `run failed — ${error}` });
        });
        return;
      }
    } else {
      this.pendingBranchNames.delete(runId);
      emit({ type: 'note', message: 'not a git repository — running in place, one task at a time' });
    }

    if (state.cwd === this.repoRoot && state.readOnly) {
      emit({ type: 'note', message: 'read-only — answering from the repo working tree, alongside any running task' });
    } else if (state.cwd === this.repoRoot) {
      if (repositoryRootLockDisabled()) {
        emit({
          type: 'note',
          message: REPOSITORY_ROOT_LOCK_DISABLED_NOTE,
        });
      } else {
        emit({ type: 'note', message: this.repoRootWaitNote() });
        // A cancel during the wait leaves the lease ungranted; the step loop
        // below breaks on `cancelled` before touching the tree and settles the
        // run through the usual path.
        await this.acquireRepoRoot(runId, state);
      }
      // THE window that matters for an in-place run. Waiting for the exclusive tree can take
      // minutes, and a run parked on that lease holds no slot (#347) — so the queue keeps
      // advancing behind it and the dequeue-time gate is long past. Measured with five in-place
      // tasks and `maxParallel: 2`: four of them started. Re-ask here, where the very next thing
      // is a spawn, and hand the run back to the queue if the account closed meanwhile. This
      // check also covers the explicit lock-bypass path, where the account may close while the
      // run is preparing its first step.
      if (this.requeueWhileHeld(runId, workflow, input, taskBackend, state)) return;
    }
    if (repo && switchInPlaceTo && !state.cancelled) {
      // Re-read HEAD: the lease wait may have let another in-place run move the checkout.
      const current = (await getRepoInfo(this.repoRoot))?.branch ?? repo.branch;
      const base = await chooseForkBase(this.repoRoot, current, config.baseBranch, (message) =>
        emit({ type: 'note', message }),
      );
      const switched = await createOrSwitchBranch(repo.root, switchInPlaceTo, base);
      if (!switched.ok) {
        const error = `could not switch the checkout to ${switchInPlaceTo}: ${switched.error}`;
        this.publishRunFailure(runId, { status: 'failed', error, finishedAt: new Date().toISOString(), currentStepId: undefined });
        emit({ type: 'lifecycle', message: `run failed — ${error}` });
        this.dropActive(runId, state);
        return;
      }
      emit({
        type: 'note',
        message: switched.created
          ? `worktree off — created ${switched.branch} from ${base} in the repo working tree`
          : `worktree off — switched the repo working tree to ${switched.branch}`,
      });
      const startingCommit = await getHeadCommit(repo.root);
      if (startingCommit) this.store.updateRun(runId, { baseBranch: startingCommit });
    }

    // Handoff journal (spec 007) — seeded after the worktree exists so the
    // header can name the branch. Idempotent: an existing file stays as-is.
    const seeded = this.store.getRun(runId);
    if (seeded) seedHandoffFile(this.dataDir, seeded);

    const skills = await discoverSkills(this.repoRoot, { includeHarness: state.includeHarnessSkills });
    // Every ActiveRun construction site must carry the registry — `runContinuation` builds
    // its own, and the one that skipped this leaked raw `/skill` text to the backend (#811).
    state.skills = skills;
    // Same rule, same reason, for the dispatch session snapshot (the dispatch prompt; the child
    // role's prompt a spawn will need). This is the FIRST of the two construction sites; the
    // twin is in `runContinuation`.
    this.prepareDispatchSession(runId, state);
    this.prepareAutomationsSession(state);
    this.prepareArtifactsSession(runId, state);
    let runError: string | null = null;
    // `startRun` already persisted the task's attachments so a queued bubble can render them
    // (#612). Reuse those files for the agent-facing path note instead of minting
    // duplicate pasted files when execution finally begins.
    //
    // The STACK's attachments (#472) are listed here too: they were persisted when they were
    // enqueued, and their paths are the only thing an agent ever gets for a non-image one — a
    // note that covered the initial prompt alone would hand it a task about a file it was never
    // told the path of (#950).
    const startRecord = this.store.getRun(runId);
    const startAttachments: PersistedAttachment[] = [
      ...(startRecord?.taskImages ?? []),
      ...(startRecord?.queuedMessages ?? []).flatMap((m) => m.images ?? []),
    ]
      .map((url): PersistedAttachment | null => {
        const name = url.split('/').pop();
        if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) return null;
        const path = join(this.dataDir, 'runs', `${runId}-images`, name);
        return existsSync(path) ? { name, url, path } : null;
      })
      .filter((saved): saved is PersistedAttachment => saved !== null);
    // Task screenshots go with the FIRST agent step's opening message only —
    // later steps and retry loops run in fresh sessions without them. Stacked
    // attachments (#472) ride along too, but are NOT re-persisted above: they
    // already live on disk, and adding them to `taskImages` would both duplicate
    // the files and make the task bubble claim the stack's images as its own.
    // File blocks are dropped here — a session only ever sees viewable blocks (#950). An empty
    // result stays `undefined` rather than `[]`, so a task carrying only files hands the runner
    // seam exactly the shape a task carrying nothing always did.
    const startBlocks = contentBlocksOf([...(input.images ?? []), ...(input.stackedImages ?? [])]);
    let startImages: ContentBlock[] | undefined = startBlocks.length ? startBlocks : undefined;

    if (state.cancelled) {
      this.dropActive(runId, state);
      return;
    }

    // Harness workflows are conducted by the phase driver, not the linear
    // walker (spec 2026-07-23-harness-orchestration): cezar owns control
    // flow, the installed om-* skills own judgment (fresh session per
    // phase), and the installed harness.mjs owns mechanics. The driver's
    // return value lands in `runError` and settles through the exact same
    // tail as the walker below.
    if (isHarnessWorkflow(workflow)) {
      runError = await this.runHarnessWorkflow(
        runId,
        state,
        workflow,
        input,
        skills,
        emit,
        taskBackend,
        extraSystemPrompt,
      );
    } else {
      // ONE engine (spec 2026-09-30-workflow-node-editor): a step-list workflow is compiled to its
      // graph (`compileV1`: `onFail {retry, max}` becomes `check.fail → loop(max) → retry`) and
      // walked like any `version: 2` one. The run's rail and record keep the v1 steps; only the
      // walk changed hands — the v1 run suites are what prove the two behave the same.
      runError = await this.executeGraph(runId, state, workflow, workflow.graph ?? compileV1(workflow.steps), {
        input,
        skills,
        emit,
        taskBackend,
        extraSystemPrompt,
        startImages,
        startAttachments,
        // #1300: a usage-limit resume re-enters the walk at its interrupted agent or its repair checkpoint.
        resume: resumeCursor
          ? { loops: {}, taken: [], ...this.store.getRun(runId)?.graphState, cursor: resumeCursor }
          : this.store.getRun(runId)?.graphState,
        usageLimitResume: resumeStep,
      });
    }
    if (state.switchingAgent) {
      this.clearAutosaveTimer(state);
      this.dropActive(runId, state);
      return;
    }

    // How a mid-workflow ask park (#917) ended, read once before the settlement
    // below clears it. A LIVE park never reaches this line: the parked session
    // stays open, so `execute` is still awaiting `runAgentStep` and the answer
    // that resumes the workflow clears the flag first. Reaching here with the
    // park still set therefore means the session is gone — and every one of the
    // ways that can happen has to settle the run and reach `dropActive`, or the
    // run is stranded at `waiting` holding a `maxParallel` slot for the lifetime
    // of the process. Cancellation and step failures keep their own branches
    // below, ahead of the park, so they still land as `cancelled`/`failed`.
    const askPark = state.askPark;
    const monitorHandoff = state.monitorHandoff === true;
    state.askPark = undefined;

    // Final autosave: the branch always ends holding the finished state.
    this.clearAutosaveTimer(state);
    if (
      !state.cancelled &&
      !state.autosaveCheckpointBlocked &&
      this.active.get(runId) === state &&
      state.cwd !== this.repoRoot &&
      !isHarnessWorkflow(workflow)
    ) {
      await autosaveCommit(
        state.cwd,
        'run finalize',
        await currentCheckExclusions(state.cwd, state.autosaveExcludedPaths),
      );
    }

    // The cancellation grace timer may have retired this owner while the async
    // workflow was unwinding, and a same-id continuation may now own the record.
    // No settlement branch below may touch that newer owner. A workflow that stalled long enough
    // for `releaseStaleActive` to hand the run to a newer session (#798) closes out quietly: its
    // steps are already settled above, and the run record belongs to whoever holds the
    // registration now.
    if (this.active.get(runId) !== state) {
      this.clearIdleTimer(state);
      if (state.released) emit({ type: 'note', message: RELEASED_SESSION_SETTLED_NOTE });
      this.dropActive(runId, state);
      return;
    }
    if (state.switchingAgent) { this.dropActive(runId, state); return; }

    // Same window as `runContinuation`'s: whatever settles below is final once teardown lets go.
    state.turnSettled = true;
    const finishedAt = new Date().toISOString();
    if (state.cancelled && this.active.get(runId) === state) {
      const run = this.store.getRun(runId);
      for (const s of run?.steps ?? []) {
        if (s.status === 'running' || s.status === 'waiting') {
          this.store.updateStep(runId, s.id, { status: 'cancelled' });
        }
      }
      this.store.updateRun(runId, { status: 'cancelled', finishedAt, currentStepId: undefined });
      emit({ type: 'lifecycle', message: 'run cancelled' });
    } else if (runError && isHarnessWorkflow(workflow) && (() => {
      const read = readLedger(this.dataDir, runId);
      return read.status === 'valid' && harnessNeedsOperatorAction(read.ledger);
    })()) {
      this.store.updateRun(runId, { status: 'waiting', error: undefined, finishedAt: undefined, currentStepId: undefined });
      emit({ type: 'lifecycle', message: 'multi-model paused — project setup or checks need attention; choose the next review action' });
    } else if (runError) {
      const idleClosed = askPark !== 'waiting' && state.idleFailed === true;
      const parked = this.publishRunFailure(runId, {
        status: 'failed',
        error: runError,
        finishedAt,
        currentStepId: undefined,
        // A crash or a runner timeout while parked on a question does not answer it either.
        ...(askPark === 'waiting' ? { awaitingAnswerSince: finishedAt } : {}),
        // Keyed on where the walk failed, never the message (spec 2026-11-04-idle-closed-attention-state).
        ...(idleClosed ? { idleClosedAt: finishedAt } : {}),
      });
      if (!parked) emit({ type: 'lifecycle', message: idleClosed ? IDLE_CLOSED_LIFECYCLE : `run failed — ${runError}` });
    } else if (this.idleParks(runId, state)) {
      this.parkIdleClosed(runId, finishedAt);
    } else if (askPark === 'waiting') {
      this.settleUnansweredPark(runId, finishedAt, monitorHandoff);
    } else {
      // Includes `askPark === 'abandoned'`: Finish on a parked run ends it the
      // way Finish always does, with the later steps left honestly at `pending`.
      await this.settleSuccess(runId, state);
    }
    this.clearIdleTimer(state);
    this.dropActive(runId, state);
  }

  /**
   * Adapter between the harness phase driver and this manager (spec
   * 2026-07-23-harness-orchestration): agent phases run through the ordinary
   * `runAgentStep` — a genuinely fresh session per phase, never `--resume` —
   * and step bookkeeping flows through the store so the existing rail, SSE
   * and recovery surfaces render harness runs with zero special cases.
   */
  private async runHarnessWorkflow(
    runId: string,
    state: ActiveRun,
    workflow: WorkflowDef,
    input: StartRunInput,
    skills: Skill[],
    emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void,
    taskBackend: RunnerId,
    extraSystemPrompt: string | undefined,
  ): Promise<string | null> {
    // Recheck on Continue/recovery: native settings may have been locked since the run started.
    if (agentModelsLocked(this.repoRoot)) return HARNESS_MODELS_LOCKED_ERROR;
    if (state.cwd === this.repoRoot) return 'harness workflows require an isolated git worktree';
    const run = this.store.getRun(runId);
    const recorded = run?.harness;
    const roles =
      input.harness?.roles ?? (recorded?.roles as unknown as HarnessRolesInput | undefined);
    const recordedProfile = input.harness?.profile ?? recorded?.profile;
    if (!roles && recordedProfile && recordedProfile !== 'standard') {
      return `harness blocked: profile "${recordedProfile}" needs a role lineup — named agentHarness profiles are no longer resolved`;
    }
    const profile = harnessProfileFor(roles);
    const issueId = input.harness?.issueId ?? recorded?.issueId;
    const recordedSkillProfile =
      recorded?.skillProfile &&
      (HARNESS_SKILL_PROFILES as readonly string[]).includes(recorded.skillProfile)
        ? (recorded.skillProfile as HarnessSkillProfile)
        : undefined;
    const ledgerRead = readLedger(this.dataDir, runId);
    const ledgerSkillProfile =
      ledgerRead.status === 'valid'
        ? ledgerRead.ledger.skillProfile ?? 'open-mercato'
        : undefined;
    const skillProfile: HarnessSkillProfile =
      input.harness?.skillProfile ??
      recordedSkillProfile ??
      ledgerSkillProfile ??
      'generic';
    const baseAcknowledgement =
      input.harness?.baseAcknowledgement ?? recorded?.baseAcknowledgement;
    this.store.updateRun(runId, {
      harness: {
        profile,
        workflow: workflow.name,
        skillProfile,
        ...(issueId ? { issueId } : {}),
        ...(roles ? { roles } : {}),
        ...(baseAcknowledgement ? { baseAcknowledgement } : {}),
      },
    });
    const host: HarnessDriverHost = {
      runId,
      ...(run?.agentProfile ? { account: { runner: run.runner ?? taskBackend, profileId: run.agentProfile } } : {}),
      cwd: state.cwd,
      dataDir: this.dataDir,
      repoRoot: this.repoRoot,
      isCancelled: () => state.cancelled,
      // Stamped so the auth latch never reads a quoted reviewer or advisor failure as a session's.
      emit: (event) => emit(event.type === 'note' ? { ...event, origin: 'driver' } : event),
      runAgent: (req) => {
        const backend = req.runner ?? 'claude';
        const effort = agentModelsLocked(this.repoRoot) ? undefined : req.effort;
        const thinkingBudget = backend === 'claude' ? thinkingBudgetFor(effort) : null;
        const nativeEffort = backend === 'codex' ? codexReasoningEffortOf(effort) : null;
        const step: WorkflowStepDef = {
          id: req.phaseId,
          name: req.name,
          ...(req.skill ? { skill: req.skill } : {}),
          prompt: req.prompt,
          // Role-based routing (2026-07-24): each phase runs on its role's
          // backend + model via the existing per-step override seam.
          runner: backend,
          ...(req.model !== undefined && req.model !== '' ? { model: req.model } : {}),
          ...(nativeEffort ? { reasoningEffort: nativeEffort } : {}),
        };
        return this.runAgentStep(
          runId,
          state,
          step,
          { ...input, reasoningEffort: undefined },
          skills,
          null,
          false, // never interactive — a phase is one bounded fresh session
          emit,
          undefined,
          taskBackend,
          extraSystemPrompt,
          undefined,
          [],
          undefined,
          {
            timeoutMs: req.timeoutMs,
            env: {
              ...req.env,
              // Adaptive Claude models use native effort; older models retain the thinking budget.
              ...(backend === 'claude' && effort && req.env.CLAUDE_CODE_EFFORT_LEVEL === undefined
                ? { CLAUDE_CODE_EFFORT_LEVEL: effort }
                : {}),
              ...(thinkingBudget !== null && req.env.MAX_THINKING_TOKENS === undefined
                ? { MAX_THINKING_TOKENS: String(thinkingBudget) }
                : {}),
            },
            resultPath: req.resultPath,
            concurrent: req.concurrent,
            onSpawn: req.onSpawn,
            skillSystemPrompt: req.skillSystemPrompt,
          },
        );
      },
      upsertStep: (step) => this.store.addStep(runId, step),
      setStepStatus: (stepId, status, error) => {
        if (status === 'running') {
          this.store.updateRun(runId, { currentStepId: stepId });
          this.store.updateStep(runId, stepId, {
            status,
            startedAt: new Date().toISOString(),
            error: undefined,
          });
          return;
        }
        this.store.updateStep(runId, stepId, {
          status,
          error,
          finishedAt: new Date().toISOString(),
        });
      },
      onInterrupt: (fn) => {
        state.interruptHandlers.add(fn);
        return () => {
          state.interruptHandlers.delete(fn);
        };
      },
      ensureSkill: async (name) => {
        const skill = skills.find((s) => s.name === name);
        if (!skill) return false;
        return ensureSkillOnDisk(state.cwd, skill, skills).catch(() => false);
      },
    };
    return runHarnessDriver(host, {
      workflow: workflow.name,
      task: input.task,
      profile,
      skillProfile,
      issueId,
      roles,
      baseAcknowledgement,
    });
  }

  /**
   * Walk a graph workflow (spec 2026-09-30-workflow-node-editor, phase 1): the graph twin of the
   * v1 step loop in `execute`, using the same step runners, rail updates and settlement. Each
   * finished node emits one port; `advance` follows it through loop nodes to the next agent or
   * check node, or to the run's end. Returns the run error, or null for a successful end.
   *
   * Semantics kept from v1: a failing check's output is handed to the next agent it reaches
   * (the retry prompt); an agent node whose `done` ends the run is the interactive tail; a
   * mid-graph `CEZ:ASK` park ends the walk and the settlement in `execute` owns the outcome.
   */
  private async executeGraph(
    runId: string,
    state: ActiveRun,
    workflow: WorkflowDef,
    graph: WorkflowGraph,
    ctx: {
      input: StartRunInput;
      skills: Skill[];
      emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void;
      taskBackend: RunnerId;
      extraSystemPrompt: string | undefined;
      startImages: ContentBlock[] | undefined;
      startAttachments: PersistedAttachment[];
      /** The walk so far, when this run is being RESUMED after a restart (`graphState.cursor`). */
      resume?: RunRecord['graphState'];
      /** The agent step a usage limit interrupted (#1300); `resume.cursor` points at it. */
      usageLimitResume?: StepState;
    },
  ): Promise<string | null> {
    const { input, skills, emit, taskBackend, extraSystemPrompt } = ctx;
    let { startImages } = ctx;
    const { startAttachments } = ctx;
    // Resume only onto a node this graph still has; anything else starts the walk afresh.
    const resumeNode = ctx.resume?.cursor
      ? graph.nodes.find((n): n is ExecutableNode => n.id === ctx.resume?.cursor && isExecutableNode(n))
      : undefined;
    const resume = resumeNode ? ctx.resume : undefined;
    const loopCounts = new Map<string, number>(Object.entries(resume?.loops ?? {}));
    const outputs = new Map<string, Record<string, string | number>>(Object.entries(resume?.outputs ?? {}));
    // #1300: a v1 check's consumed retries live on its step record (`retriesUsed`), so recovery
    // never depends on the transcript. An older executed check has unknown accounting, so
    // conservatively spend its cap rather than grant retries.
    const checkLoops = new Map<string, string>();
    if (!workflow.graph) {
      const checkpoint = this.store.getRun(runId);
      let initializedRetryBudget = false;
      for (const def of workflow.steps) {
        if (!def.command || !def.onFail) continue;
        const loopId = graph.edges.find((e) => e.from === `${def.id}.fail`)?.to;
        if (!loopId) continue;
        checkLoops.set(loopId, def.id);
        const rec = checkpoint?.steps.find((candidate) => candidate.id === def.id);
        // A walk resumed after a restart already carries the exact count; only a record with
        // neither falls back to the conservative legacy rule.
        const walked = resume?.loops?.[loopId];
        const legacyExecuted = rec?.retriesUsed === undefined && walked === undefined && (rec?.iterations ?? 0) > 0;
        const used = rec?.retriesUsed ?? walked ?? (legacyExecuted ? def.onFail.max : 0);
        loopCounts.set(loopId, used);
        if (rec?.retriesUsed === undefined) {
          this.store.updateStep(runId, def.id, { retriesUsed: used });
          initializedRetryBudget = true;
        }
        if (legacyExecuted) {
          emit({
            type: 'note', stepId: def.id,
            message: 'check retry accounting unavailable on this older record — no further retries granted',
          });
        }
      }
      if (initializedRetryBudget) this.store.flush();
    }
    let checkFailure: string | null = null;
    /** The last agent failure, for the run error when its `failed` port is unwired (v1 wording). */
    let agentFailure: string | undefined;
    let cursor: string | undefined;
    const persistWalk = () =>
      this.store.updateRun(runId, {
        graphState: {
          loops: Object.fromEntries(loopCounts),
          taken: taken.slice(-GRAPH_TAKEN_CAP),
          ...(cursor ? { cursor } : {}),
          ...(outputs.size ? { outputs: Object.fromEntries(outputs) } : {}),
        },
      });

    const record = (transitions: GraphTransition[]) => {
      for (const t of transitions) {
        taken.push(`${t.from}.${t.port}->${t.to ?? ''}`);
        const loop = graph.nodes.find((n) => n.id === t.from && n.type === 'loop');
        if (loop && loop.type === 'loop') {
          const iteration = loopCounts.get(loop.id) ?? 0;
          const check = checkLoops.get(loop.id);
          if (check && t.port === 'repeat') {
            // #1300: commit the consumed retry before another agent can start, even after a crash.
            this.store.updateStep(runId, check, { retriesUsed: iteration });
            this.store.flush();
          }
          outputs.set(loop.id, { iteration, max: loop.max });
          emit({
            type: 'note',
            message:
              t.port === 'repeat'
                ? `loop "${loop.name ?? loop.id}" — iteration ${iteration}/${loop.max}${t.to ? `, back to "${t.to}"` : ''}`
                : `loop "${loop.name ?? loop.id}" exhausted after ${loop.max} iterations`,
          });
        }
      }
      // The live graph in the task view reads this off the record (phase 3); the record already
      // streams to the cockpit, so no new channel is needed.
      persistWalk();
      // A loop going back re-opens every rail step between its target and the node that failed,
      // so the rail reads top-to-bottom truthfully (the v1 loop's rule, kept).
      for (const t of transitions) {
        if (t.port !== 'repeat' || !t.to) continue;
        const into = transitions.find((x) => x.to === t.from);
        if (!into?.from) continue;
        const rail = this.store.getRun(runId)?.steps ?? [];
        const body = loopBodyIds(graph, t.to, into.from);
        for (const r of rail) if (body.has(r.id)) this.store.updateStep(runId, r.id, { status: 'pending' });
      }
    };
    const taken: string[] = [...(resume?.taken ?? [])];

    const repairRun = this.store.getRun(runId);
    const repair = repairRun?.agentSwitch?.checkRepair;
    if (repairRun && repair && resumeNode?.id === repair.checkId && !state.cancelled) {
      const step = { id: repair.stepId, name: 'Repair failed check', model: repairRun.model };
      const repairStep = repairRun.steps.find((candidate) => candidate.id === step.id);
      const failureTarget = graph.nodes.find((node) => node.id === edgeFrom(graph, repair.checkId, 'fail')?.to);
      const retryId = failureTarget?.type === 'loop' ? edgeFrom(graph, failureTarget.id, 'repeat')?.to : failureTarget?.id;
      const retryNode = graph.nodes.find((node) => node.id === retryId);
      const retryAgent = retryNode?.type === 'agent' ? retryNode : undefined;
      // Without a retry target, follow the executed path back to the agent that preceded
      // the check. Older checkpoints can lack that history, so use the preceding definition.
      let toolsStep: WorkflowStepDef | typeof retryAgent = retryAgent;
      if (!toolsStep) {
        for (const transition of [...taken].reverse()) {
          const source = parseEdgeFrom(transition.split('->', 1)[0]!, graph.nodes);
          const node = graph.nodes.find((candidate) => candidate.id === source?.node);
          if (node?.type !== 'agent') continue;
          toolsStep = node;
          break;
        }
        const checkIndex = workflow.steps.findIndex((candidate) => candidate.id === repair.checkId);
        if (!toolsStep && checkIndex >= 0) {
          toolsStep = workflow.steps.slice(0, checkIndex).reverse().find((candidate) => stepKind(candidate) === 'agent');
        }
      }
      const savedTools = toolsStep
        ? repairRun.steps.find((candidate) => candidate.id === toolsStep?.id)?.toolPolicy
        : repairStep?.toolPolicy;
      const iteration = (repairStep?.iterations ?? 0) + 1;
      this.store.updateRun(runId, { currentStepId: step.id });
      this.store.updateStep(runId, step.id, { status: 'running', iterations: iteration, startedAt: new Date().toISOString() });
      emit({ type: 'step-start', stepId: step.id, name: step.name, kind: 'agent', iteration });
      const label = resumeNode.name ?? resumeNode.id;
      const events = this.store.readEvents(runId);
      const checkOutput = [...events].reverse().find((event) => event.type === 'check-output' && event.stepId === repair.checkId)?.text;
      const output = typeof checkOutput === 'string' ? checkOutput : String(outputs.get(repair.checkId)?.output ?? '');
      const interrupted = ctx.usageLimitResume?.id === step.id ? ctx.usageLimitResume : undefined;
      const resumeSessionId = RESUMABLE_BACKENDS.has(taskBackend) ? interrupted?.sessionId : undefined;
      const failure = await this.runAgentStep(runId, state, {
        ...step,
        allowedTools: toolsStep?.allowedTools,
        bashAllowlist: toolsStep?.bashAllowlist,
        prompt: `Continue by fixing the failed check "${label}" in this worktree before verification runs again.\n\n{{task}}`,
      }, input, skills, this.store.redactRunText(runId, output), false, emit, startImages, taskBackend, extraSystemPrompt, undefined, startAttachments, {
        resumeSessionId,
        usageLimitResume: interrupted,
        savedTools,
        portableContext: resumeSessionId ? undefined : freshContinuationContext(repairRun, events, this.attachmentsDir(runId)),
        workflowAgent: {
          agentProfile: repairRun.agentProfile, agentProfileAddedAt: repairRun.agentProfileAddedAt,
          agentProfileIncarnation: repairRun.agentProfileIncarnation, replaced: true,
        },
      });
      if (state.cancelled || state.askPark === 'waiting' || this.idleParks(runId, state)) return null;
      const idleFailed = await this.idleClosedFails(runId, state);
      if (state.cancelled || this.active.get(runId) !== state) return null;
      if (idleFailed) {
        const error = this.inactivityFailureMessage();
        this.finishStep(runId, step.id, 'failed', error, emit, { idleClosed: true });
        state.idleFailed = true;
        return error;
      }
      this.finishStep(runId, step.id, failure ? 'failed' : 'done', failure ?? undefined, emit);
      if (failure) return `repair for check "${label}" failed: ${failure}`;
      if (state.finishRequested || state.askPark === 'abandoned') return null;
      const agentSwitch = this.store.getRun(runId)?.agentSwitch;
      if (agentSwitch) this.store.updateRun(runId, { agentSwitch: { ...agentSwitch, checkRepair: undefined } });
      this.store.flush();
      startImages = undefined;
    }

    let step: GraphStepResult = resumeNode
      ? { kind: 'node', node: resumeNode, transitions: [] }
      : enterGraph(graph, loopCounts);
    if (resumeNode) {
      const why = ctx.usageLimitResume?.id !== resumeNode.id ? 'a restart'
        : autoResumeReasonFor(ctx.usageLimitResume.error) === 'transient' ? 'a temporary provider failure' : 'a usage limit';
      emit({ type: 'note', message: `resuming the workflow at "${resumeNode.name ?? resumeNode.id}" after ${why}` });
    }
    else record(step.transitions);
    while (step.kind === 'node') {
      if (state.cancelled) return null;
      const node = step.node;
      const resuming = resumeNode?.id === node.id && cursor === undefined;
      cursor = node.id;
      persistWalk();
      const kind: 'agent' | 'check' = node.type === 'agent' ? 'agent' : 'check';
      const iteration = (this.store.getRun(runId)?.steps.find((s) => s.id === node.id)?.iterations ?? 0) + 1;
      this.store.updateRun(runId, { currentStepId: node.id });
      this.store.updateStep(runId, node.id, {
        status: 'running',
        iterations: iteration,
        startedAt: new Date().toISOString(),
        finishedAt: undefined,
        error: undefined,
      });
      emit({ type: 'step-start', stepId: node.id, name: node.name ?? node.id, kind, iteration });

      let port: string;
      /** The node the walk leaves from — a fork leaves from its join. */
      let leaveFrom: string = node.id;
      if (node.type === 'fork') {
        const shape = forkShape(graph, node.id);
        const outcome =
          typeof shape === 'string' ? shape : await this.runFork(graph, runId, state, node, shape, outputs, input.task, emit, persistWalk, resuming);
        if (state.cancelled) return null;
        if (outcome === 'finished') {
          this.finishStep(runId, node.id, 'done', undefined, emit);
          return null;
        }
        if (typeof outcome === 'string') {
          // Validation rejects a malformed fork; a graph that skipped it fails here, loudly.
          this.finishStep(runId, node.id, 'failed', outcome, emit);
          port = 'failed';
        } else {
          this.finishStep(runId, node.id, 'done', undefined, emit);
          record(outcome.transitions);
          leaveFrom = outcome.join;
          port = outcome.port;
        }
      } else if (node.type === 'join') {
        // Only a fork reaches a join (it waits there itself); validation rejects anything else.
        this.finishStep(runId, node.id, 'failed', 'a join can only be reached from a fork', emit);
        port = 'failed';
      } else if (node.type !== 'agent' && node.type !== 'check') {
        // Nodes cezar runs itself: gates, questions, dispatch, git and GitHub (phase 1c).
        const opensPr = node.type === 'gate.human' && gateOpensPr(graph, node.id);
        const prGate = node.type === 'github.draft-pr'
          ? graph.nodes.find((gate) => gate.type === 'gate.human' && taken.at(-1) === `${gate.id}.approve->${node.id}`)
          : undefined;
        const prApproval = prGate ? outputs.get(prGate.id) : undefined;
        let gateNote: string | undefined;
        if (resuming && node.type === 'gate.human' && outputs.get(node.id)?.instructions) {
          gateNote = 'The workflow restarted while applying your instructions. Review the branch, then reply again or choose an option.';
          outputs.delete(node.id);
          persistWalk();
        }
        let resumeHere = resuming;
        let outcome: string;
        for (;;) {
          outcome = await this.runSystemNode(runId, state, node, outputs, input.task, emit, persistWalk, resumeHere, {
            opensPr, gateNote, readyPr: prApproval?.pr === 'ready', updateExistingPr: Boolean(prApproval?.instructions),
          });
          if (state.cancelled) return null;
          if (outcome === 'unanswered') {
            gateNote = 'Reply with instructions in text, or choose an option.';
            resumeHere = false;
            continue;
          }
          if (node.type !== 'gate.human' || outcome !== 'approve') break;
          const instructions = outputs.get(node.id)?.instructions;
          if (typeof instructions !== 'string' || !instructions) break;
          // An approval with instructions (a typed reply at the gate): apply them, then go on.
          persistWalk();
          this.store.flush();
          const applied = await this.applyGateInstructions(graph, runId, state, node, instructions, outputs, {
            input, skills, emit, taskBackend, extraSystemPrompt,
          });
          if (state.cancelled) return null;
          if (applied === 'finished') {
            outcome = 'finished';
            break;
          }
          if (applied === null) break;
          if (applied === 'declined') {
            // The agent read the reply as "do not go on": take the reject path, never publish.
            emit({ type: 'note', stepId: node.id, message: 'your reply asked not to continue — rejected' });
            outcome = 'reject';
            break;
          }
          // Could not apply them: the gate waits again, saying why, instead of failing the run.
          gateNote = `Your instructions could not be applied (${applied.failed}). Review the branch, then reply again or choose an option.`;
          emit({ type: 'note', stepId: node.id, message: gateNote, tone: 'danger' });
          outputs.delete(node.id);
          persistWalk();
          resumeHere = false;
        }
        if (state.cancelled) return null;
        // Finish on a parked gate/question is "stop here and accept" — the same settlement a
        // Finish on a parked agent step gets (`askPark === 'abandoned'`).
        if (outcome === 'finished') {
          this.finishStep(runId, node.id, 'done', undefined, emit);
          return null;
        }
        port = outcome;
        const failed = isFailurePort(port);
        this.finishStep(runId, node.id, failed ? 'failed' : 'done', failed ? `ended on "${port}"` : undefined, emit);
      } else if (node.type === 'agent') {
        const stepIdx = workflow.steps.findIndex((s) => s.id === node.id);
        const rendered = nodeToStep(node);
        if (rendered.prompt) rendered.prompt = renderNodeRefs(rendered.prompt, outputs);
        const verdicts = node.verdicts ?? [];
        if (verdicts.length) rendered.prompt = `${rendered.prompt ?? '{{task}}'}\n\n${verdictInstruction(verdicts)}`;
        const run = this.store.getRun(runId);
        const agent = run && switchedWorkflowAgent(run, node);
        const backend = agent?.runner ?? node.runner ?? taskBackend;
        const agentInput = agent ? { ...input, model: undefined, reasoningEffort: undefined } : input;
        if (agent) {
          rendered.runner = agent.runner;
          rendered.model = agent.model;
          rendered.reasoningEffort = agent.reasoningEffort;
        }
        const interrupted = resuming && ctx.usageLimitResume?.id === node.id ? ctx.usageLimitResume : undefined;
        const portableContext = run && agent?.replaced && resuming && !interrupted
          ? freshContinuationContext(run, this.store.readEvents(runId), this.attachmentsDir(runId))
          : undefined;
        const lastTurn = { text: '' };
        const session = interrupted
          ? { resumeSessionId: RESUMABLE_BACKENDS.has(backend) ? interrupted.sessionId : undefined, usageLimitResume: interrupted }
          : resuming && !agent?.replaced
            ? this.resumeInterruptedAgent(runId, node, backend, rendered, lastTurn)
            : { resumeSessionId: portableContext ? undefined : await this.graphResumeSession(runId, node, backend, emit, agent) };
        const failure = await this.runAgentStep(
          runId,
          state,
          rendered,
          agentInput,
          skills,
          checkFailure,
          isTerminalAgent(graph, node.id),
          emit,
          startImages,
          taskBackend,
          extraSystemPrompt,
          stepIdx >= 0 ? chainStepNote(workflow.steps, stepIdx) : undefined,
          startAttachments,
          { ...session, lastTurn, portableContext, workflowAgent: agent },
        );
        startImages = undefined;
        checkFailure = null;
        if (state.cancelled) return null;
        if (state.askPark) {
          if (state.askPark === 'abandoned') this.finishStep(runId, node.id, 'done', undefined, emit);
          return null;
        }
        // A memory-guard stop ends the walk: a failure port would start the next agent at once.
        const memoryStop = this.memoryPausing.get(runId);
        if (memoryStop) {
          this.finishStep(runId, node.id, 'failed', memoryStop, emit);
          return memoryStop;
        }
        // Inactivity is not evidence that the task completed: the park stays as it was, and
        // `execute` settles it as an idle park. A dispatched child still settles below.
        if (this.idleParks(runId, state)) return null;
        // The review-gate path remains a needs-you state with its changes available to the user.
        if (await this.idleClosedFails(runId, state)) {
          const error = this.inactivityFailureMessage();
          // Flagged so the thread does not render the idle close as a red step failure.
          this.finishStep(runId, node.id, 'failed', error, emit, { idleClosed: true });
          state.idleFailed = true;
          return error;
        }
        let verdict: string | null = null;
        if (!failure && verdicts.length) {
          verdict = parseVerdict(lastTurn.text, verdicts);
          // D14: one nudge on the node's own session, then `failed`.
          const own = this.store.getRun(runId)?.steps.find((s) => s.id === node.id)?.sessionId;
          if (!verdict && own && RESUMABLE_BACKENDS.has(backend) && !state.cancelled) {
            emit({ type: 'note', stepId: node.id, message: 'no verdict marker — asking the agent once more' });
            const nudge = await this.runAgentStep(
              runId,
              state,
              { ...rendered, prompt: `You did not end with a verdict. ${verdictInstruction(verdicts)}` },
              agentInput,
              skills,
              null,
              false,
              emit,
              undefined,
              taskBackend,
              extraSystemPrompt,
              undefined,
              [],
              { resumeSessionId: own, lastTurn, workflowAgent: agent },
            );
            if (state.cancelled) return null;
            if (!nudge) verdict = parseVerdict(lastTurn.text, verdicts);
          }
        }
        const stepRec = this.store.getRun(runId)?.steps.find((s) => s.id === node.id);
        outputs.set(node.id, {
          summary: stripVerdictMarker(lastTurn.text.trim()).slice(-NODE_SUMMARY_CAP),
          verdict: verdict ?? '',
          costUsd: stepRec?.costUsd ?? 0,
        });
        if (failure) {
          this.finishStep(runId, node.id, 'failed', failure, emit);
          agentFailure = failure;
          port = 'failed';
        } else if (verdicts.length && !verdict) {
          const error = `no verdict — expected one of ${verdicts.map((v) => `CEZ:VERDICT ${v}`).join(', ')}`;
          this.finishStep(runId, node.id, 'failed', error, emit);
          agentFailure = error;
          port = 'failed';
        } else {
          this.finishStep(runId, node.id, 'done', undefined, emit);
          port = verdict ?? 'done';
          if (verdict) emit({ type: 'note', stepId: node.id, message: `verdict: ${verdict}` });
        }
      } else {
        const rendered = nodeToStep(node);
        if (rendered.command) rendered.command = renderNodeRefs(rendered.command, outputs);
        // Check commands are allowed to generate tracked output, but that output
        // is verification residue rather than agent work. Save the agent's state
        // before the command, then keep the command's changed paths excluded from
        // later autosaves while leaving those files dirty for inspection.
        const checkpoint =
          state.cwd === this.repoRoot
            ? 'nothing-to-do'
            : await autosaveCommit(
                state.cwd,
                'turn end',
                await currentCheckExclusions(state.cwd, state.autosaveExcludedPaths),
              );
        const checkpointSafe = checkpoint === 'committed' || checkpoint === 'nothing-to-do';
        state.autosaveCheckpointBlocked = !checkpointSafe;
        if (checkpointSafe) this.autosaveCheckpointBlockedRuns.delete(runId);
        else this.autosaveCheckpointBlockedRuns.add(runId);
        let checkResult: Awaited<ReturnType<RunManager['runCheckStep']>>;
        state.checkInProgress = true;
        try {
          checkResult = await this.runCheckStep(runId, state, rendered, emit);
        } finally {
          if (checkpointSafe && state.cwd !== this.repoRoot) {
            await captureCheckArtifacts(state.cwd, state.autosaveExcludedPaths);
          }
          // Keep the periodic timer fenced until the ownership snapshot is complete;
          // captureCheckArtifacts yields while reading git status.
          state.checkInProgress = false;
        }
        const { ok, output, failure, exitCode, timedOut, recordedTests } = checkResult;
        if (state.cancelled) return null;
        outputs.set(node.id, { exitCode, output, recordedTests });
        if (ok) {
          this.finishStep(runId, node.id, 'done', undefined, emit);
          port = 'pass';
        } else {
          // The output goes into the next agent prompt — to the agent's model provider — so it is
          // scrubbed like an event is: host secrets, this run's registered secrets (project
          // secrets included) and token patterns. Strictly narrowing, for every workflow.
          checkFailure = this.store.redactRunText(runId, failure);
          this.recordFailedPlanAttempt(runId);
          const timeoutReason = `\`${rendered.command}\` timed out after ${formatDuration(rendered.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS)} and was killed`;
          if (node.retryOn?.length && !node.retryOn.includes(exitCode)) {
            const codes = node.retryOn.join(', ');
            const verdict = timedOut ? 'timed out' : `exited ${exitCode}`;
            emit({
              type: 'note',
              stepId: node.id,
              message: `check ${verdict} — not retried (onFail.retryOn: ${codes})`,
            });
            this.finishStep(runId, node.id, 'failed', timedOut ? timeoutReason : `\`${rendered.command}\` exited ${exitCode}`, emit);
            return `check "${node.id}" ${verdict}, which onFail.retryOn (${codes}) does not retry`;
          }
          this.finishStep(runId, node.id, 'failed', timedOut ? timeoutReason : `\`${rendered.command}\` exited non-zero`, emit);
          port = 'fail';
        }
      }

      step = advance(graph, leaveFrom, port, loopCounts);
      record(step.transitions);
      // Nodes about to run again go back to pending so the rail reads truthfully.
      if (step.kind === 'node') this.store.updateStep(runId, step.node.id, { status: 'pending' });
    }

    cursor = undefined;
    persistWalk();
    if (step.status === 'success') return null;
    if (step.endNode) return `workflow ended at "${step.endNode}"`;
    // An unwired failure port: say what failed, in the words the v1 loop always used.
    const last = step.transitions[step.transitions.length - 1];
    const from = graph.nodes.find((n) => n.id === last?.from);
    if (from?.type === 'agent') return `step "${from.id}" failed: ${agentFailure ?? 'failed'}`;
    if (from?.type === 'check') return `check "${from.id}" failed`;
    if (from?.type === 'loop') {
      const into = step.transitions.find((t) => t.to === from.id);
      const source = graph.nodes.find((n) => n.id === into?.from);
      return source?.type === 'check'
        ? `check "${source.id}" failed after ${from.max + 1} attempts`
        : `loop "${from.name ?? from.id}" exhausted after ${from.max} iterations`;
    }
    return `node "${last?.from ?? '?'}" ended on "${last?.port ?? '?'}" with nothing wired`;
  }

  /**
   * Graph hooks for the agent node a restart interrupted: reopen its OWN session and tell it the
   * process restarted, when the backend can resume. Otherwise the node simply runs again.
   */
  private resumeInterruptedAgent(
    runId: string,
    node: Extract<GraphNode, { type: 'agent' }>,
    backend: RunnerId,
    rendered: WorkflowStepDef,
    lastTurn: { text: string },
  ): { resumeSessionId?: string; lastTurn: { text: string } } {
    const own = this.store.getRun(runId)?.steps.find((s) => s.id === node.id)?.sessionId;
    if (!own || !RESUMABLE_BACKENDS.has(backend)) return { lastTurn };
    rendered.prompt = RESTART_CONTINUATION_PROMPT;
    return { resumeSessionId: own, lastTurn };
  }

  /**
   * A fork: every branch agent becomes a child task at once (fresh session, own worktree forked
   * off this task's branch, budget carved from this run's), and the walk waits at the join. The
   * task's work is committed first — a child forks from the committed branch, so without it a
   * reviewer would read the code as it was BEFORE the agent that just ran. Resumed after a
   * restart (`resuming`), the fork waits for the children it already dispatched, never a second
   * set — but a loop coming back through it is a new round and dispatches afresh.
   */
  private async runFork(
    graph: WorkflowGraph,
    runId: string,
    state: ActiveRun,
    fork: Extract<GraphNode, { type: 'fork' }>,
    shape: ForkShape,
    outputs: Map<string, Record<string, string | number>>,
    task: string,
    emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void,
    onOutputs: () => void,
    resuming: boolean,
  ): Promise<{ port: 'done' | 'failed'; join: string; transitions: GraphTransition[] } | 'finished'> {
    const render = (text: string) => applyTemplate(renderNodeRefs(text, outputs), task);
    const note = (message: string, tone?: 'danger') =>
      emit({ type: 'note', stepId: fork.id, message, ...(tone ? { tone } : {}) });
    const byChild = new Map<string, (typeof shape.branches)[number]>();
    const earlier = resuming ? outputs.get(fork.id)?.runIds : undefined;
    // `earlier` may legitimately be '' (the only branch attempted so far was refused) — that
    // must still split to one placeholder entry, not be treated as "nothing dispatched yet".
    const earlierIds = typeof earlier === 'string' ? earlier.split(',') : [];
    if (earlierIds.length === shape.branches.length) {
      // One entry per branch, including empty-string placeholders for branches whose dispatch
      // was refused — this keeps the length check above meaningful even when a prior pass only
      // partially dispatched, so a resumed run never re-dispatches already-running branches.
      shape.branches.forEach((b, i) => {
        const id = earlierIds[i];
        if (id) byChild.set(id, b);
      });
      note(`still waiting for ${byChild.size} branches`);
    } else {
      await autosaveCommit(state.cwd, 'pre-dispatch');
      const reviewOf = this.store.getRun(runId)?.branch ?? runId;
      // Resume a partial dispatch (a restart between two branches) from where it left off —
      // `earlierIds` already holds one entry per branch dispatched before the crash, including
      // '' placeholders for refusals. Restore those as live children before continuing.
      const dispatchedIds: string[] = [...earlierIds];
      shape.branches.forEach((b, i) => {
        const id = earlierIds[i];
        if (id) byChild.set(id, b);
      });
      for (let i = earlierIds.length; i < shape.branches.length; i += 1) {
        const b = shape.branches[i]!;
        const a = b.agent;
        const spawned = this.dispatch(
          runId,
          {
            objective: render(a.prompt ?? '{{task}}').slice(0, 4_000),
            title: a.name ?? a.id,
            ...(a.runner ? { runner: a.runner } : {}),
            ...(a.model ? { model: a.model } : {}),
            ...(a.budgetUsd ? { max_cost: a.budgetUsd } : {}),
            ...(a.review ? { kind: 'review' as const, review_of: [reviewOf] } : {}),
          },
          {
            fromNode: true,
            // The branch's own skill and tool limits ride on the child's single step.
            workflow: {
              name: '(fork branch)',
              source: 'built-in',
              steps: [
                {
                  id: 'task',
                  name: a.name ?? a.id,
                  prompt: '{{task}}',
                  ...(a.skill ? { skill: a.skill } : {}),
                  ...(a.allowedTools ? { allowedTools: a.allowedTools } : {}),
                  ...(a.bashAllowlist ? { bashAllowlist: a.bashAllowlist } : {}),
                },
              ],
            },
          },
        );
        if ('refused' in spawned) {
          note(`branch "${a.name ?? a.id}" refused — ${spawned.refused}`, 'danger');
          this.finishStep(runId, a.id, 'failed', spawned.refused, emit);
          outputs.set(a.id, { runId: '', status: 'refused', summary: spawned.refused });
          dispatchedIds.push('');
        } else {
          byChild.set(spawned.id, b);
          outputs.set(a.id, { runId: spawned.id, status: 'running', summary: '' });
          dispatchedIds.push(spawned.id);
        }
        // Persist after every branch, not just once at the end — a restart between two
        // dispatches must see the ones that already happened, or it re-dispatches them.
        outputs.set(fork.id, { runIds: dispatchedIds.join(',') });
        onOutputs();
      }
      if (byChild.size) {
        note(`forked ${byChild.size} agents (${shape.wait === 'any' ? 'first to succeed wins' : 'waiting for all'})`);
      }
    }
    for (const [childId, b] of byChild) {
      this.store.updateStep(runId, b.agent.id, { status: 'running', startedAt: new Date().toISOString(), error: undefined });
      emit({ type: 'step-start', stepId: b.agent.id, name: b.agent.name ?? b.agent.id, kind: 'agent', iteration: 1, childRunId: childId });
    }
    const ids = [...byChild.keys()];
    const waited = ids.length ? await this.awaitChildren(runId, state, fork.id, ids, shape.wait) : new Map<string, { status: string; summary: string }>();
    if (waited === 'finished') return 'finished';

    const transitions: GraphTransition[] = [];
    let succeeded = 0;
    for (const b of shape.branches) {
      transitions.push({ from: fork.id, port: b.port, to: b.agent.id });
      const childId = ids.find((id) => byChild.get(id) === b);
      const child = childId ? waited.get(childId) : undefined;
      if (!childId || !child) {
        // Refused at dispatch (already failed above), or cancelled because another won an `any`.
        if (childId) {
          outputs.set(b.agent.id, { runId: childId, status: 'cancelled', summary: '' });
          this.finishStep(runId, b.agent.id, 'failed', 'cancelled — another branch finished first', emit);
        }
        continue;
      }
      const ok = childSucceeded(child.status);
      if (ok) succeeded++;
      outputs.set(b.agent.id, { runId: childId, status: child.status, summary: child.summary.slice(-NODE_SUMMARY_CAP) });
      this.finishStep(runId, b.agent.id, ok ? 'done' : 'failed', ok ? undefined : `subtask ended ${child.status}`, emit);
      const port = ok ? 'done' : 'failed';
      // An unwired `failed` port is a branch that simply failed: the join still counts it.
      transitions.push({ from: b.agent.id, port, to: edgeFrom(graph, b.agent.id, port) ? shape.join : null });
    }
    const failedCount = shape.branches.length - succeeded;
    outputs.set(shape.join, { succeeded, failed: failedCount });
    onOutputs();
    const ok = shape.wait === 'any' ? succeeded > 0 : failedCount === 0;
    note(`join — ${succeeded}/${shape.branches.length} succeeded → ${ok ? 'done' : 'failed'}`, ok ? undefined : 'danger');
    return { port: ok ? 'done' : 'failed', join: shape.join, transitions };
  }

  /**
   * Run a node cezar executes itself (phase 1c) and return the port it leaves by — or
   * `'finished'` when the user pressed Finish while it waited. Never throws: every failure is a
   * note on the rail plus the node's failure port.
   */
  private async runSystemNode(
    runId: string,
    state: ActiveRun,
    node: Exclude<ExecutableNode, { type: 'agent' | 'check' | 'fork' | 'join' }>,
    outputs: Map<string, Record<string, string | number>>,
    task: string,
    emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void,
    /** Persist `outputs` now (a node that waits records what a restart must not redo). */
    onOutputs: () => void = () => undefined,
    /** The walk is RESUMING at this node after a restart: a child it already dispatched is
     *  awaited, not sent again. False on every ordinary visit — a loop coming back through a
     *  dispatch is a new round, and its earlier child's result is not this round's. */
    resuming = false,
    context?: { opensPr: boolean; gateNote?: string; readyPr: boolean; updateExistingPr: boolean },
  ): Promise<string> {
    const { opensPr = false, gateNote, readyPr = false, updateExistingPr = false } = context ?? {};
    const render = (text: string) => applyTemplate(renderNodeRefs(text, outputs), task);
    const note = (message: string, tone?: 'danger') =>
      emit({ type: 'note', stepId: node.id, message, ...(tone ? { tone } : {}) });
    const record = () => this.store.getRun(runId);
    const prNumber = (): number | undefined => {
      const run = record();
      const ref = run?.prRefs?.find((r) => r.origin === 'created') ?? run?.prRefs?.[0];
      if (ref) return ref.number;
      return changeUrlNumber(run?.pullRequestUrl);
    };

    switch (node.type) {
      case 'gate.human': {
        // "When a task finishes" (spec 2026-12-11-chat-first-task-view §3): `draft-pr`/`pr` skip
        // the question before a PR node. A gate re-asked with a note (failed instructions) still asks.
        const finish = opensPr && !gateNote ? await resolveTaskFinish(this.repoRoot).catch(() => 'stop' as const) : 'stop';
        if (finish !== 'stop') {
          outputs.set(node.id, { comment: `auto: ${finish}`, ...(finish === 'pr' ? { pr: 'ready' } : {}) });
          note(`approved — "When a task finishes" is set to open a ${finish === 'pr' ? 'PR' : 'draft PR'}`);
          return 'approve';
        }
        const header = node.name ?? 'Approval';
        const options = [GATE_APPROVE, ...(opensPr ? [GATE_FULL_PR] : []), GATE_REJECT].map((label) => ({ label }));
        const question = gateCardText(render(node.message), gateNote);
        const outcome = await this.parkForUser(runId, state, node.id, [{ header, question, options }], node.timeoutMs);
        if (outcome.kind !== 'answer') return outcome.kind === 'timeout' ? 'timeout' : 'finished';
        const reply = cardReply(outcome.text, header);
        // A typed reply is the gate's answer too: anything but a clear reject approves, and its
        // text is applied before the workflow goes on (the walk runs that turn).
        const decided = classifyGateReply(reply, opensPr);
        if (!decided) return 'unanswered';
        outputs.set(node.id, {
          comment: reply,
          ...(decided.instructions ? { instructions: decided.instructions } : {}),
          ...(decided.fullPr ? { pr: 'ready' } : {}),
        });
        note(
          decided.decision === 'reject' ? 'rejected'
            : `approved${decided.fullPr ? ' — open a full PR' : ''}${decided.instructions ? ', with instructions' : ''}`,
        );
        return decided.decision;
      }
      case 'ask-user': {
        const header = node.name ?? 'Question';
        const outcome = await this.parkForUser(runId, state, node.id, [
          {
            header,
            question: render(node.question),
            options: (node.options ?? []).map((label) => ({ label })),
          },
        ], node.timeoutMs);
        if (outcome.kind !== 'answer') return outcome.kind === 'timeout' ? 'timeout' : 'finished';
        outputs.set(node.id, { answer: cardReply(outcome.text, header) });
        return 'answered';
      }
      case 'dispatch': {
        // Resumed after a restart: wait for the child this node already dispatched, never a second.
        const earlier = resuming ? outputs.get(node.id)?.runId : undefined;
        const existing = typeof earlier === 'string' ? this.store.getRun(earlier) : undefined;
        const spawned = existing ? { id: existing.id } : this.dispatch(runId, {
          objective: render(node.prompt).slice(0, 4_000),
          ...(node.name ? { title: node.name } : {}),
          ...(node.runner ? { runner: node.runner } : {}),
          ...(node.model ? { model: node.model } : {}),
          ...(node.budgetUsd ? { max_cost: node.budgetUsd } : {}),
        }, { fromNode: true });
        if ('refused' in spawned) {
          note(`dispatch refused — ${spawned.refused}`, 'danger');
          return 'failed';
        }
        if (existing) note(`still waiting for subtask ${spawned.id}`);
        else note(`dispatched subtask ${spawned.id}`);
        outputs.set(node.id, { runId: spawned.id });
        onOutputs();
        // It may even have settled while cezar was down.
        const settledWhileDown = existing && isTerminalStatus(existing.status) ? existing.status : undefined;
        if (settledWhileDown) {
          outputs.set(node.id, { runId: spawned.id, status: settledWhileDown, summary: '' });
          return settledWhileDown === 'done' || settledWhileDown === 'review' ? 'done' : 'failed';
        }
        const waited = await this.awaitChildren(runId, state, node.id, [spawned.id], 'all');
        if (waited === 'finished') return 'finished';
        const child = waited.get(spawned.id);
        outputs.set(node.id, { runId: spawned.id, status: child?.status ?? '', summary: child?.summary ?? '' });
        return child && childSucceeded(child.status) ? 'done' : 'failed';
      }
      case 'git.commit': {
        const res = await commitAll(
          state.cwd,
          render(node.message),
          await currentCheckExclusions(state.cwd, state.autosaveExcludedPaths),
        );
        if (res.result === 'committed') {
          outputs.set(node.id, { sha: res.sha });
          note(`committed ${res.sha.slice(0, 8)}`);
          return 'done';
        }
        if (res.result === 'nothing') {
          note('nothing to commit');
          return 'nothing';
        }
        note(res.error, 'danger');
        return 'failed';
      }
      case 'github.draft-pr': {
        // A review gate idle long enough for age retention lost its tree; the branch brings it back.
        if (record()?.worktreeReclaimedAt) await this.restoreReclaimedWorktree(runId);
        const run = record();
        if (!run) return 'failed';
        // A gate answered "open a full PR": ready for review instead of a draft.
        const markReady = async (url: string): Promise<boolean> => {
          // A stored URL can come from the agent's transcript. Confirm the PR belongs
          // to this task branch before changing a PR we did not just find by branch.
          if (url === run.pullRequestUrl && process.env.CEZ_DRY_RUN !== '1') {
            const forge = forgeTasks(this.repoRoot);
            const target = run.worktreePath ? await forge.resolvePrTarget(run) : null;
            const existing = target ? await forge.findBranchPr(target) : null;
            if (existing?.url !== url) {
              note('could not confirm that the existing PR belongs to this task branch', 'danger');
              return false;
            }
          }
          const res = await forgeTasks(this.repoRoot).updatePR(url, { ready: true });
          note(res.ok ? `PR marked ready for review: ${url}` : `could not mark PR ready — ${res.error}`, res.ok ? undefined : 'danger');
          return res.ok;
        };
        // One PR per task: a PR this run already opened (a resumed walk, or a loop back through
        // this node) is reported, never opened twice.
        if (run.pullRequestUrl && !updateExistingPr) {
          outputs.set(node.id, { url: run.pullRequestUrl, number: changeUrlNumber(run.pullRequestUrl) ?? '' });
          note(`PR already open: ${run.pullRequestUrl}`);
          return !readyPr || await markReady(run.pullRequestUrl) ? 'created' : 'failed';
        }
        // Nothing to propose — a clean tree with no commits ahead of the base (a review-only
        // run): succeed without pushing, rather than fail on gh's refusal.
        if (
          !run.pullRequestUrl &&
          run.worktreePath &&
          (await worktreeChangedPaths(run.worktreePath)).length === 0 &&
          (await baseDivergence(run.worktreePath, run.baseBranch)).ahead === 0
        ) {
          outputs.set(node.id, { url: '', number: '' });
          note('no commits ahead of the base branch — no PR opened');
          return 'nothing';
        }
        const title = node.title ? render(node.title) : undefined;
        const outcome = await forgeTasks(this.repoRoot).createPR({
          run: { ...run, ...(title ? { title } : {}), task: this.store.redactRunText(runId, run.task) },
          handoffText: this.store.readPublishedHandoff(runId),
          ...(readyPr ? { draft: false } : {}),
          ...(run.pullRequestUrl && updateExistingPr ? { updateExisting: true } : {}),
        });
        if (!outcome.ok) {
          note(`${readyPr ? 'PR' : 'draft PR'} failed — ${outcome.error}`, 'danger');
          return 'failed';
        }
        this.store.updateRun(runId, { pullRequestUrl: outcome.url });
        const number = changeUrlNumber(outcome.url);
        if (number) this.store.recordPrRef(runId, { number, url: outcome.url, origin: 'created' });
        outputs.set(node.id, { url: outcome.url, number: number ?? '' });
        // An adopted PR (the agent opened one already) keeps its own draft state until told.
        if (readyPr && outcome.updated && !await markReady(outcome.url)) return 'failed';
        note(`${readyPr ? 'PR (ready for review)' : 'PR'} ${outcome.updated ? 'already open' : 'opened'}: ${outcome.url}`);
        return 'created';
      }
      case 'github.pr-comment': {
        const number = prNumber();
        if (number === undefined) {
          note('no PR on this task to comment on', 'danger');
          return 'failed';
        }
        const res = await forgeTasks(this.repoRoot).comment('pr', number, render(node.body));
        if (!res.ok) {
          note(`PR comment failed — ${res.error}`, 'danger');
          return 'failed';
        }
        note(`commented on PR #${number}`);
        return 'done';
      }
      case 'workflow': {
        const earlier = resuming ? outputs.get(node.id)?.runId : undefined;
        const existing = typeof earlier === 'string' ? this.store.getRun(earlier) : undefined;
        let childId = existing?.id;
        if (!childId) {
          const def = await this.findWorkflow(node.workflow);
          if (!def) {
            note(`no workflow named "${node.workflow}"`, 'danger');
            return 'failed';
          }
          const spawned = this.dispatch(
            runId,
            {
              objective: render(node.prompt ?? '{{task}}').slice(0, 4_000),
              title: `${node.name ?? node.workflow}`,
              ...(node.runner ? { runner: node.runner } : {}),
              ...(node.budgetUsd ? { max_cost: node.budgetUsd } : {}),
            },
            { workflow: def, fromNode: true },
          );
          if ('refused' in spawned) {
            note(`sub-workflow refused — ${spawned.refused}`, 'danger');
            return 'failed';
          }
          childId = spawned.id;
          note(`started sub-workflow "${node.workflow}" as ${childId}`);
          outputs.set(node.id, { runId: childId });
          onOutputs();
        }
        const waited = await this.awaitChildren(runId, state, node.id, [childId], 'all');
        if (waited === 'finished') return 'finished';
        const child = waited.get(childId);
        outputs.set(node.id, { runId: childId, status: child?.status ?? '', summary: child?.summary ?? '' });
        return child && childSucceeded(child.status) ? 'done' : 'failed';
      }
      case 'if': {
        const { result, value } = await this.evaluateCondition(runId, state, node.condition, outputs);
        outputs.set(node.id, { result: result ? 'true' : 'false', value });
        note(`if — ${describeCondition(node.condition)}: ${value} → ${result}`);
        return result ? 'true' : 'false';
      }
      case 'git.push': {
        const run = record();
        if (!run?.branch) {
          note('this task has no branch of its own to push (it runs in the repository working tree)', 'danger');
          return 'failed';
        }
        await autosaveCommit(state.cwd, 'pre-PR');
        const res = await pushBranch(state.cwd, run.branch);
        if (!res.ok) {
          note(`push failed — ${res.error}`, 'danger');
          return 'failed';
        }
        note(`pushed ${run.branch}`);
        return 'done';
      }
      case 'github.pr-checkout': {
        const run = record();
        const pr = await pickPr(state.cwd, task);
        // Rendered into prompts: a placeholder reads better than an empty path.
        const NONE = '(none)';
        if (!run || !pr) {
          outputs.set(node.id, { number: NONE, head: NONE, tree: NONE, diff: NONE, meta: NONE, checkedOut: 'no — the task names no GitHub pull request URL' });
          note('no GitHub pull request URL in the task to check out', 'danger');
          return 'failed';
        }
        // Never into the task's tree: its branch, Changes and merge/push/PR gate stay the base's.
        const res = await checkoutPr({
          cwd: state.cwd,
          dir: prCheckoutDir(this.dataDir, runId),
          copyTo: artifactsDir(this.dataDir, runId),
          pr,
          ...(run.baseBranch ? { baseBranch: run.baseBranch } : {}),
          offline: process.env.CEZ_DRY_RUN === '1',
          refPrefix: `refs/cezar/pr-checkouts/${runId}`,
        });
        outputs.set(node.id, {
          number: pr.number,
          head: res.head || NONE,
          tree: res.tree || NONE,
          diff: res.diffPath || NONE,
          meta: res.metaPath || NONE,
          checkedOut: res.checkedOut ? 'yes' : 'no',
        });
        for (const problem of res.problems) note(problem, 'danger');
        if (res.checkedOut) note(`checked out PR #${pr.number} at ${res.head.slice(0, 12)} into ${res.tree}`);
        return res.checkedOut ? 'done' : 'failed';
      }
      case 'git.sync-base': {
        const base = record()?.baseBranch;
        if (!base) {
          note('no base branch recorded for this task', 'danger');
          return 'failed';
        }
        await autosaveCommit(state.cwd, 'pre-PR');
        const res = await syncWithBase(state.cwd, base);
        if (res.result === 'done') {
          note(`merged the latest ${base}`);
          return 'done';
        }
        if (res.result === 'conflict') {
          outputs.set(node.id, { conflicts: res.files.join('\n') });
          note(`merge conflict with ${base} in ${res.files.length} file(s) — left in progress for the next step`, 'danger');
          return 'conflict';
        }
        note(`sync failed — ${res.error}`, 'danger');
        return 'failed';
      }
      case 'github.pr-update': {
        const number = prNumber();
        if (number === undefined) {
          note('no PR on this task to update', 'danger');
          return 'failed';
        }
        const res = await forgeTasks(this.repoRoot).updatePR(number, {
          ...(node.ready ? { ready: true } : {}),
          ...(node.addLabels?.length ? { addLabels: node.addLabels } : {}),
          ...(node.reviewers?.length ? { reviewers: node.reviewers } : {}),
        });
        if (!res.ok) {
          note(`PR update failed — ${res.error}`, 'danger');
          return 'failed';
        }
        note(`updated PR #${number}`);
        return 'done';
      }
      case 'github.issue-comment': {
        const run = record();
        const fromUrl = run?.referencedIssueUrl ? /\/issues\/(\d+)/.exec(run.referencedIssueUrl)?.[1] : undefined;
        const issue = node.issue ?? run?.markerRefs?.issue ?? (fromUrl ? Number(fromUrl) : undefined);
        if (issue === undefined) {
          note('no issue on this task to comment on (set one on the node)', 'danger');
          return 'failed';
        }
        const res = await forgeTasks(this.repoRoot).comment('issue', issue, render(node.body));
        if (!res.ok) {
          note(`issue comment failed — ${res.error}`, 'danger');
          return 'failed';
        }
        outputs.set(node.id, { issue });
        note(`commented on issue #${issue}`);
        return 'done';
      }
      case 'notify.webhook': {
        // A network call to an arbitrary URL widens exposure, so it is opt-in (AGENTS.md § Zero
        // config): with the flag off the node refuses loudly instead of calling out.
        if (process.env.CEZ_WORKFLOW_WEBHOOKS !== '1') {
          note('webhooks are off — set CEZ_WORKFLOW_WEBHOOKS=1 to let workflows POST to URLs', 'danger');
          return 'failed';
        }
        if (process.env.CEZ_DRY_RUN === '1') {
          outputs.set(node.id, { status: 200 });
          note(`dry run — webhook to ${node.url} not sent`);
          return 'done';
        }
        const run = record();
        try {
          const res = await fetch(node.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              text: render(node.body ?? 'cezar: {{task}}'),
              run: { id: runId, title: run?.title, status: run?.status, pullRequestUrl: run?.pullRequestUrl },
              node: node.id,
            }),
            signal: AbortSignal.timeout(15_000),
          });
          outputs.set(node.id, { status: res.status });
          if (!res.ok) {
            note(`webhook answered ${res.status}`, 'danger');
            return 'failed';
          }
          note(`webhook sent (${res.status})`);
          return 'done';
        } catch (err) {
          note(`webhook failed — ${err instanceof Error ? err.message : String(err)}`, 'danger');
          return 'failed';
        }
      }
      case 'github.wait-ci': {
        const number = prNumber();
        if (number === undefined) {
          // Not `red`: red is CI that ran and failed, which a graph answers with a fixer. A task
          // with no PR has nothing to fix, and looping an agent on it only burns rounds.
          note('no PR on this task — nothing to wait for', 'danger');
          outputs.set(node.id, { status: 'no-pr' });
          return 'failed';
        }
        if (process.env.CEZ_DRY_RUN === '1') {
          note(`dry run — CI on PR #${number} reported green`);
          outputs.set(node.id, { status: 'passing' });
          return 'green';
        }
        // #1533: the verdict is for the commit this node was entered with, never a PR's previous head.
        const headSha = await getHeadCommit(state.cwd);
        if (!headSha) {
          note('cannot read the worktree HEAD — nothing to wait for', 'danger');
          outputs.set(node.id, { status: 'no-head' });
          return 'failed';
        }
        note(`waiting for CI on PR #${number} at ${headSha.slice(0, 8)} (up to ${Math.round(node.timeoutMs / 60_000)} min)`);
        let glyph = 'pending';
        const outcome = await this.parkGraphNode(runId, state, node.id, { activity: 'monitoring', timeoutMs: node.timeoutMs }, (resolve) => {
          let stopped = false;
          const poll = async () => {
            if (stopped) return;
            const v = await forgeTasks(this.repoRoot).prHeadChecks(number, headSha);
            if (stopped) return;
            // Unavailable (offline, gh logged out) and stale are not verdicts: keep polling until the timeout.
            if (v.kind === 'conflict') {
              glyph = 'conflict';
              resolve({ kind: 'answer', text: 'conflict' });
              return;
            }
            if (v.kind === 'checks' && (v.glyph === 'passing' || v.glyph === 'failing')) {
              glyph = v.glyph;
              resolve({ kind: 'answer', text: v.glyph });
              return;
            }
            timer = setTimeout(() => void poll(), node.pollMs);
          };
          let timer: NodeJS.Timeout | undefined = setTimeout(() => void poll(), 0);
          return () => {
            stopped = true;
            if (timer) clearTimeout(timer);
          };
        });
        if (outcome.kind === 'finished') return 'finished';
        outputs.set(node.id, { status: outcome.kind === 'timeout' ? 'timeout' : glyph });
        if (outcome.kind === 'timeout') return 'timeout';
        if (glyph === 'conflict') {
          // Through `failed`, not a new port: a saved graph wires only the ports that existed, and an
          // unwired `conflict` would dead-end it. `failed` is already "nothing for a fixer to retry".
          note(`PR #${number} has merge conflicts with its base — resolve them; CI will not run on it`, 'danger');
          return 'failed';
        }
        return glyph === 'passing' ? 'green' : 'red';
      }
    }
  }

  /**
   * Park until the given child runs settle — every one (`all`), or the first that succeeds
   * (`any`, which then cancels the rest: their work is no longer wanted, their budget is). A
   * child that already settled (a resumed walk) counts at once. Returns each settled child's
   * status + report, or `'finished'` when the user pressed Finish.
   */
  private async awaitChildren(
    runId: string,
    state: ActiveRun,
    nodeId: string,
    childIds: string[],
    mode: 'all' | 'any',
  ): Promise<Map<string, { status: string; summary: string }> | 'finished'> {
    const settled = new Map<string, { status: string; summary: string }>();
    for (const id of childIds) {
      const rec = this.store.getRun(id);
      if (!rec) {
        settled.set(id, { status: 'failed', summary: '' });
        continue;
      }
      if (isTerminalStatus(rec.status)) {
        // The child may have settled before this wait was registered (e.g. across a restart) and
        // so never reached `reportSettledChildToParent`'s waiter hand-off — rebuild the same report
        // text here rather than losing it to an empty summary.
        const { text } = this.childPublicationReport(rec);
        settled.set(id, { status: rec.status, summary: text });
      }
    }
    const done = () =>
      mode === 'any'
        ? [...settled.values()].some((c) => childSucceeded(c.status)) || settled.size === childIds.length
        : settled.size === childIds.length;
    if (!done()) {
      const outcome = await this.parkGraphNode(runId, state, nodeId, { activity: 'monitoring' }, (resolve) => {
        const waits = (state.graphChildWaits ??= new Map<string, (child: { status: string; summary: string }) => void>());
        for (const id of childIds) {
          if (settled.has(id)) continue;
          waits.set(id, (c: { status: string; summary: string }) => {
            settled.set(id, c);
            waits.delete(id);
            if (done()) resolve({ kind: 'answer', text: 'settled' });
          });
        }
        return () => {
          for (const id of childIds) state.graphChildWaits?.delete(id);
        };
      });
      if (outcome.kind === 'finished') return 'finished';
      if (outcome.kind === 'cancelled') return settled;
    }
    if (mode === 'any') {
      for (const id of childIds) if (!settled.has(id)) this.cancel(id);
    }
    return settled;
  }

  /** A catalog workflow by name (the repo's files, then built-ins) — for sub-workflow nodes. */
  private async findWorkflow(name: string): Promise<WorkflowDef | undefined> {
    const { workflows } = await loadWorkflows(this.repoRoot);
    return workflows.find((w) => w.name === name);
  }

  /** Evaluate an `if` node against this run: its diff (the #751 anchor), its outputs, its base. */
  private async evaluateCondition(
    runId: string,
    state: ActiveRun,
    condition: Condition,
    outputs: ReadonlyMap<string, Record<string, string | number>>,
  ): Promise<{ result: boolean; value: string | number }> {
    const run = this.store.getRun(runId);
    const base = run?.baseBranch ?? 'HEAD';
    const anchor = { taskBranch: run?.branch, runStartedAt: run?.startedAt };
    switch (condition.kind) {
      case 'diff-lines':
      case 'diff-files': {
        const stat = await worktreeShortstat(state.cwd, base, anchor);
        const value = stat ? (condition.kind === 'diff-lines' ? stat.adds + stat.dels : stat.files) : 0;
        return { result: compareValues(value, condition.op, condition.value), value };
      }
      case 'paths-changed': {
        const files = (await worktreeChangedFiles(state.cwd, base, anchor)) ?? [];
        const hits = files.filter((f) => globMatch(condition.glob, f));
        return { result: hits.length > 0, value: hits.length ? hits.slice(0, 5).join(', ') : 'no match' };
      }
      case 'output': {
        const [nodeRef, field] = condition.ref.split('.') as [string, string];
        const value = outputs.get(nodeRef)?.[field] ?? '';
        return { result: compareValues(value, condition.op, condition.value), value };
      }
      case 'branch': {
        const branch = run?.baseBranch ?? '';
        const result = condition.op === 'equals' ? branch === condition.value : globMatch(condition.value, branch);
        return { result, value: branch || '(none)' };
      }
    }
  }

  /** Ask the user through an ask card and park until they answer (see `parkGraphNode`). */
  private parkForUser(
    runId: string,
    state: ActiveRun,
    nodeId: string,
    questions: { header: string; question: string; options: { label: string }[] }[],
    timeoutMs?: number,
  ): Promise<GraphParkOutcome> {
    state.currentStepId = nodeId;
    const requestId = randomUUID();
    this.makeUiSink(runId, nodeId).handle({ type: 'ask.requested', requestId, questions, source: 'workflow' });
    const attentionRequest = this.recordAttention(requestId, questions);
    return this.parkGraphNode(runId, state, nodeId, { askParked: true, attentionRequest, timeoutMs }, (resolve) => {
      state.graphAnswer = (text) => resolve({ kind: 'answer', text });
      return () => {
        state.graphAnswer = undefined;
      };
    });
  }

  /**
   * Hold a graph node with NO agent session until `arm` resolves it, the optional timeout fires,
   * the user presses Finish, or the run is cancelled. While it waits the run gives its
   * `maxParallel` slot back (the `acquireRepoRoot` pattern). Exits, all on by default:
   * `arm`'s own event, cancel (`state.interrupt`), Finish (`state.graphFinish`), the timeout,
   * and a restart — `recover()` settles an `askParked` waiting run as `failed` + Continue and an
   * interrupted running one like any interrupted run.
   */
  private async parkGraphNode(
    runId: string,
    state: ActiveRun,
    nodeId: string,
    opts: { askParked?: boolean; attentionRequest?: WebhookAttentionRequest; activity?: 'monitoring'; timeoutMs?: number },
    arm: (resolve: (o: GraphParkOutcome) => void) => () => void,
  ): Promise<GraphParkOutcome> {
    if (state.cancelled) return { kind: 'cancelled' };
    this.store.updateRun(runId, opts.askParked
      ? { status: 'waiting', askParked: true, attentionRequest: opts.attentionRequest }
      : { status: 'running', activity: opts.activity });
    this.store.updateStep(runId, nodeId, { status: 'waiting' });
    this.waiting.add(runId);
    this.releaseSlot();
    // An in-place dispatch run hands the working tree back while it waits, as an agent park does.
    this.parkRepoRoot(runId, state);
    const previousInterrupt = state.interrupt;
    let disarm: () => void = () => undefined;
    let timer: NodeJS.Timeout | undefined;
    let outcome: GraphParkOutcome;
    try {
      outcome = await new Promise<GraphParkOutcome>((resolve) => {
        let settled = false;
        const once = (o: GraphParkOutcome) => {
          if (settled) return;
          settled = true;
          resolve(o);
        };
        state.interrupt = () => {
          previousInterrupt();
          once({ kind: 'cancelled' });
        };
        state.graphFinish = () => once({ kind: 'finished' });
        if (opts.timeoutMs) {
          timer = setTimeout(() => once({ kind: 'timeout' }), opts.timeoutMs);
          timer.unref?.();
        }
        disarm = arm(once);
      });
    } finally {
      disarm();
      if (timer) clearTimeout(timer);
      state.interrupt = previousInterrupt;
      state.graphFinish = undefined;
      this.waiting.delete(runId);
      if (!state.cancelled && this.active.get(runId) === state) {
        this.store.updateRun(runId, { status: 'running', askParked: undefined, activity: undefined });
        this.store.updateStep(runId, nodeId, { status: 'running' });
      }
    }
    // Take the working tree back before the graph goes on (the `deliverMessage` twin).
    if (outcome.kind !== 'cancelled' && state.repoRootParked && !(state.repoRootResume === undefined && this.claimFreeRepoRoot(state, runId))) {
      const acquired = await (state.repoRootResume ??= this.resumeRepoRoot(runId, state));
      if (!acquired) return { kind: 'cancelled' };
    }
    return outcome;
  }

  /**
   * The session an agent node reopens for `session: continue <node>` (D6), or undefined for a
   * fresh one. Degrades to fresh — with a note, never an error — when the target has no session
   * yet on this path, ran on another backend, or its backend cannot resume.
   */
  private async graphResumeSession(
    runId: string,
    node: Extract<GraphNode, { type: 'agent' }>,
    backend: RunnerId,
    emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void,
    agent?: { agentProfile?: string },
  ): Promise<string | undefined> {
    const target = node.session?.continue;
    if (!target) return undefined;
    const rec = this.store.getRun(runId)?.steps.find((s) => s.id === target);
    let why: string | undefined;
    if (!rec?.sessionId) why = `"${target}" has no session yet`;
    else if ((rec.backend ?? backend) !== backend) why = `"${target}" ran on ${rec.backend}, this node on ${backend}`;
    else if (agent) {
      const explicitProfile = agent.agentProfile;
      const profile = explicitProfile ?? (await resolveProfileEnvForRoot(this.repoRoot, backend)).profile.id;
      if (profile !== (rec.profileId ?? DEFAULT_AGENT_ACCOUNT_ID)) why = `"${target}" used a different account`;
    }
    if (!why && !RESUMABLE_BACKENDS.has(backend)) why = `${backend} cannot resume a session`;
    if (why) {
      emit({ type: 'note', stepId: node.id, message: `session.continue: starting fresh — ${why}` });
      return undefined;
    }
    return rec!.sessionId;
  }

  /**
   * The turn that applies a gate's typed instructions before the walk goes on, on the gate's own
   * rail row. Reuse the implementer's session when available. A failed or unconfirmed turn
   * returns to the same gate so the graph can still continue after the next answer.
   */
  private async applyGateInstructions(
    graph: WorkflowGraph,
    runId: string,
    state: ActiveRun,
    gate: Extract<GraphNode, { type: 'gate.human' }>,
    instructions: string,
    outputs: ReadonlyMap<string, Record<string, string | number>>,
    ctx: {
      input: StartRunInput;
      skills: Skill[];
      emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void;
      taskBackend: RunnerId;
      extraSystemPrompt: string | undefined;
    },
  ): Promise<null | 'finished' | 'declined' | { failed: string }> {
    const { input, skills, emit, taskBackend, extraSystemPrompt } = ctx;
    const steps = this.store.getRun(runId)?.steps ?? [];
    const worker = graph.nodes.find(
      (n): n is Extract<GraphNode, { type: 'agent' }> =>
        n.type === 'agent' && !n.review && !n.verdicts?.length && Boolean(steps.find((s) => s.id === n.id)?.sessionId),
    );
    const nextId = edgeFrom(graph, gate.id, 'approve')?.to;
    const next = nextId ? graph.nodes.find((n) => n.id === nextId) : undefined;
    const prompt = gateInstructionsPrompt(
      gate.name ?? gate.id,
      instructions,
      next && next.type !== 'end'
        ? { name: next.name ?? next.id, opensPr: next.type === 'github.draft-pr', fullPr: outputs.get(gate.id)?.pr === 'ready' }
        : undefined,
    );
    const step: WorkflowStepDef = {
      // Codex enforces only the exact default or a read-only grant; a write subset would refuse (#2330).
      ...(worker ? nodeToStep(worker) : { allowedTools: taskBackend === 'codex' ? [...DEFAULT_ALLOWED_TOOLS] : ['Read', 'Grep', 'Glob', 'Edit', 'Write'] }),
      id: gate.id, name: gate.name ?? gate.id, prompt,
    };
    const run = this.store.getRun(runId);
    const agent = run && worker ? switchedWorkflowAgent(run, worker) : undefined;
    if (agent) {
      step.runner = agent.runner;
      step.model = agent.model;
      step.reasoningEffort = agent.reasoningEffort;
    }
    const backend = step.runner ?? taskBackend;
    const resumeSessionId = worker
      ? await this.graphResumeSession(runId, { ...worker, id: gate.id, session: { continue: worker.id } }, backend, emit, agent)
      : undefined;
    emit({ type: 'note', stepId: gate.id, message: 'applying your instructions before the workflow goes on' });
    const lastTurn = { text: '' };
    const failure = await this.runAgentStep(
      runId, state, step, agent ? { ...input, model: undefined, reasoningEffort: undefined } : input,
      skills, null, false, emit, undefined, taskBackend, extraSystemPrompt, undefined, [],
      { resumeSessionId, lastTurn, workflowAgent: agent },
    );
    if (state.cancelled || state.finishRequested || state.askPark === 'abandoned') return 'finished';
    if (state.askPark === 'waiting' || state.idleClosed) {
      state.askPark = undefined;
      state.idleClosed = undefined;
      state.monitorHandoff = undefined;
      this.clearPendingAsk(runId);
      return { failed: 'the agent session closed while waiting for a reply' };
    }
    if (failure) return { failed: failure };
    const verdict = parseVerdict(lastTurn.text, ['applied', 'blocked', 'declined']);
    if (verdict === 'applied') return null;
    if (verdict === 'declined') return 'declined';
    return { failed: verdict === 'blocked' ? 'the agent reported a blocker' : 'the agent did not confirm completion' };
  }

  /**
   * Install the named skills — a step skill, a leading `/name`, and every catalog skill the
   * prompt names in prose — plus their companions into the run's cwd (skills-provision.ts).
   * Once a named skill is known, waits (bounded) for the team-skill load before collecting
   * companions; a repo extension whose shared skill is missing triggers one bounded team-skill
   * refresh. Refreshes `state.skills` so expansion sees the same catalog. Never throws.
   */
  private async provisionTaskSkills(
    state: ActiveRun,
    wantedSkills: { stepSkills?: readonly (string | undefined)[]; slash?: string; text?: string },
  ): Promise<TaskSkillPreparation> {
    const none = NO_TASK_SKILLS;
    const stepSkills = [...new Set((wantedSkills.stepSkills ?? []).map((name) => name?.trim()).filter((name): name is string => Boolean(name)))];
    const named = [...stepSkills, wantedSkills.slash].filter((name): name is string => Boolean(name));
    const text = wantedSkills.text?.trim() || undefined;
    if (!named.length && !text) return none;
    const requested = requestedOpenMercatoSkills(named, text);
    const missingFrom = (roots: readonly Skill[], catalog: readonly Skill[]): string[] => {
      const available = new Set(catalog.filter((skill) => !skill.missingShared && !skill.kind).map((skill) => skill.name));
      const dependencies = skillClosure(roots.filter((skill) => !skill.kind && !skill.missingShared), catalog)
        .flatMap((skill) => openMercatoCompanions(skill.body));
      return [...new Set([
        ...roots.filter((skill) => skill.missingShared).map((skill) => skill.name),
        ...requested.filter((name) => !roots.some((skill) => skill.name === name)),
        ...dependencies.filter((name) => !available.has(name)),
      ])];
    };
    try {
      // Companions resolve against the ungated team list too: curating a skill out of the
      // picker must not break a skill that runs it.
      const catalogOf = (skills: readonly Skill[]): Skill[] => {
        const catalog = [...skills];
        const seen = new Set(catalog.map((s) => s.name));
        for (const skill of getTeamSkillsCached(this.repoRoot)) if (!seen.has(skill.name)) catalog.push(skill);
        return catalog;
      };
      // A skill the prompt names in prose ("run om-auto-review-pr on #12") is as wanted as a
      // `/name`: the agent goes looking for it either way.
      const rootsIn = (catalog: readonly Skill[]) => {
        const roots = named.flatMap((name) => catalog.filter((s) => s.name === name));
        if (text) {
          for (const skill of catalog) {
            if (skill.kind !== 'command' && !roots.includes(skill) && mentionsSkill(text, skill.name)) roots.push(skill);
          }
        }
        return roots;
      };
      const waitBounded = async (work: Promise<unknown>, ms: number) => {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          work.catch(() => []),
          new Promise((resolve) => {
            timer = setTimeout(resolve, ms);
            timer.unref?.();
          }),
        ]);
        clearTimeout(timer);
      };
      state.skills = await discoverSkills(this.repoRoot, { includeHarness: state.includeHarnessSkills });
      let catalog = catalogOf(state.skills);
      let roots = rootsIn(catalog);
      // An unknown `/name` may be a backend command (`/compact`). An explicitly requested
      // Open Mercato skill is recognizable before its team catalog has loaded.
      if (!roots.length && !stepSkills.length && !requested.length) return none;
      const inPlace = resolvePath(state.cwd) === resolvePath(this.repoRoot);
      if (!inPlace || !roots.length) {
        // A companion (or the step skill itself) often lives only in the team repo: wait, bounded.
        await waitBounded(waitForTeamSkills(this.repoRoot), TEAM_SKILLS_WAIT_MS);
        state.skills = await discoverSkills(this.repoRoot, { includeHarness: state.includeHarnessSkills });
        catalog = catalogOf(state.skills);
        roots = rootsIn(catalog);
      }
      if (missingFrom(roots, catalog).length) {
        // Retry once even if there is no project extension, such as a fresh VPS with an empty cache.
        await waitBounded(refreshTeamSkills(this.repoRoot), TEAM_SKILLS_REPAIR_MS);
        state.skills = await discoverSkills(this.repoRoot, { includeHarness: state.includeHarnessSkills });
        catalog = catalogOf(state.skills);
        roots = rootsIn(catalog);
      }
      const missingShared = missingFrom(roots, catalog);
      // Only a selected step skill can be missing: a leading `/name` that is no skill is a
      // backend's own command (`/compact`), not a miss.
      const stepSkillMissing = stepSkills.some((name) => !catalog.some((s) => s.name === name));
      if (!roots.length) {
        if (stepSkillMissing || missingShared.length) track('skills_provisioned', { label: 'root_not_found', value: 0 });
        return { ...none, missingShared };
      }
      // Explicit selection still works for a team skill curated out of the cockpit's pickers.
      const activeNames = new Set(state.skills.map((skill) => skill.name));
      state.skills.push(...roots.filter((root) => named.includes(root.name) && !activeNames.has(root.name)));
      state.trackedSkills ??= new Set();
      for (const skill of roots) {
        if (!named.includes(skill.name) || state.trackedSkills.has(skill.name)) continue;
        state.trackedSkills.add(skill.name);
        track('skill_used', { label: skillLabel(skill) });
      }
      // An extension without its shared skill is not installed as the skill: it would pose as it.
      const installable = roots.filter((skill) => !skill.missingShared);
      const sharedClosure = skillClosure(installable.filter((skill) => isOpenMercatoSkillName(skill.name)), catalog);
      let installed: string[];
      if (inPlace) {
        // In place, the cwd is the user's checkout: its skill dirs are what `discoverSkills` reads
        // first, so a written-out copy would shadow the real skill for good. Keep the pre-provision
        // behavior there — only the selected team skill, refreshed on every run.
        installed = [];
        for (const skill of new Set([...installable, ...sharedClosure])) {
          if (skill.source !== 'team' || !skill.team?.dir) continue;
          if (await materializeSkillDir(state.cwd, skill).catch(() => false)) installed.push(skill.name);
        }
      } else {
        installed = await provisionSkills(state.cwd, installable, catalog.filter((skill) => !skill.missingShared), { allowDirectoryLinks: !state.includeHarnessSkills });
      }
      // Runners can read the entrypoints directly, including a live session that enumerated
      // its skills at launch or a backend which uses a different skill lookup directory.
      const entrypoints: string[] = [];
      for (const skill of sharedClosure) {
        if (skill.kind === 'command' || !isOpenMercatoSkillName(skill.name)) continue;
        // Selected standalone repo skills already get their local path in the system prompt.
        if (named.includes(skill.name) && !skill.missingShared && (skill.source === 'ai' || skill.source === 'cezar')) continue;
        const paths = PROVISION_SKILL_DIRS.map((dir) => `${dir}/${skill.name}/SKILL.md`);
        const relative = paths.find((path) => {
          const file = join(state.cwd, path);
          if (!skill.extension && skill.source !== 'team') return existsSync(file);
          try {
            return parseFrontmatter(readFileSync(file, 'utf8')).body.trim() === skill.body.trim();
          } catch {
            return false;
          }
        });
        const entrypoint = relative ?? (skill.source !== 'team' && isAbsolute(skill.path) && existsSync(skill.path) ? skill.path : undefined);
        if (skill.missingShared || !entrypoint) missingShared.push(skill.name);
        else entrypoints.push(`- \`${skill.name}\` at \`${entrypoint}\``);
      }
      track('skills_provisioned', {
        label: stepSkillMissing || missingShared.length ? 'root_not_found' : installed.length ? 'installed' : 'already_present',
        value: installed.length,
      });
      // A skill named only in prose gets no system prompt naming its repo extension: say it here.
      const guidance = roots
        .filter((skill) => skill.extension && !named.includes(skill.name))
        .map((skill) => repoExtensionNote(skill.name, skill.extension!.path));
      if (entrypoints.length) guidance.push(`Skill files available to read directly from your working directory:\n${entrypoints.join('\n')}`);
      return { installed, missingShared: [...new Set(missingShared)], guidance };
    } catch {
      return { ...none, missingShared: requested };
    }
  }

  /** Returns an error message, or null on success. */
  private async runAgentStep(
    runId: string,
    state: ActiveRun,
    step: WorkflowStepDef,
    input: StartRunInput,
    skills: Skill[],
    checkFailure: string | null,
    interactive: boolean,
    emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void,
    images: ContentBlock[] | undefined,
    taskBackend: RunnerId,
    extraSystemPrompt: string | undefined,
    /** The chain-boundary note for this step (#410), or undefined when the
     *  workflow has a single agent step and there is no boundary to explain. */
    chainNote: string | undefined,
    /** Pasted attachments already materialized to disk (#357) — their absolute
     *  paths are appended to `userPrompt` so the agent can operate on the
     *  real files, not just view the inline image blocks. */
    attachments: PersistedAttachment[] = [],
    /** Graph-workflow hooks (spec 2026-09-30-workflow-node-editor): reopen an earlier session
     *  instead of minting one, and hand back the last turn's text for verdict parsing.
     *  `usageLimitResume` reopens a step a usage limit interrupted (#1300). */
    graphHooks?: {
      resumeSessionId?: string;
      lastTurn?: { text: string };
      usageLimitResume?: StepState;
      portableContext?: string;
      workflowAgent?: WorkflowStepAccount;
      savedTools?: StepToolPolicy;
    },
    /** Harness-phase extras (spec 2026-07-23-harness-orchestration): a
     *  per-phase wall clock (implement gets hours, qualify minutes) and the
     *  `CEZ_HARNESS_*` env the phase-result contract rides on. Absent for
     *  ordinary workflow steps — behavior is byte-for-byte unchanged. */
    opts: {
      timeoutMs?: number;
      env?: Record<string, string>;
      /** Harness phase result file (spec 2026-07-24): when set, the session
       *  is turn-driven — kept open across turns so background subagents
       *  survive, nudged when a turn ends without the file, closed once it
       *  exists (or the nudge budget is spent). */
      resultPath?: string;
      /** This phase may run BESIDE other phases (council reviewers fan out in
       *  parallel, 2026-07-25). Such a session must not claim the run's
       *  singular `session`/`interrupt`/`currentStepId` slots — see the
       *  assignment below. It is still tracked in `liveSessions`, so cancel
       *  reaches it. */
      concurrent?: boolean;
      onSpawn?: (pid: number) => void;
      /** Preflight-pinned harness skill prompt. Bypasses catalog precedence so
       *  a project-local shadow cannot replace the skill after it is hashed. */
      skillSystemPrompt?: string;
    } = {},
  ): Promise<string | null> {
    const resumeStep = graphHooks?.usageLimitResume;
    const concurrentPhase = opts.concurrent === true;
    // Concurrent council sessions share one step and each mints `item_1`, `turn_1`…: every event of
    // one carries its own key, so the transcript can tell them apart.
    const sessionKey = concurrentPhase ? randomUUID().slice(0, 8) : undefined;
    const sessionAttribution = sessionKey
      ? { sessionKey, backend: step.runner ?? taskBackend, profileId: DEFAULT_AGENT_ACCOUNT_ID }
      : undefined;
    if (sessionKey) {
      const stepEmit = emit;
      emit = (event) => stepEmit({ ...event, ...sessionAttribution });
    }
    let liveSession: AgentSession | undefined;
    let systemPrompt: string | undefined;
    // An attachment-only task (telemetry 18c930de) — the note stands in for the missing text, so a
    // step template (`Review: {{task}}`) still reads as a sentence.
    const taskText = input.task.trim() === '' && attachments.length ? ATTACHMENT_ONLY_TASK : input.task;
    const rawPrompt = applyTemplate(step.prompt ?? '{{task}}', taskText);
    // Install the selected skill and its companions where the agent's own skill lookup looks.
    const provision = opts.skillSystemPrompt ? NO_TASK_SKILLS : await this.provisionTaskSkills(state, {
      stepSkills: [step.skill, ...(step.skills ?? [])],
      slash: leadingSlashSkillName(rawPrompt),
      text: rawPrompt,
    });
    if (state.cancelled) return 'cancelled';
    const { installed, missingShared } = provision;
    if (installed.length) {
      emit({ type: 'note', stepId: step.id, message: `skills installed in the task's workspace: ${installed.join(', ')}` });
    }
    if (missingShared.length) emit(missingSharedSkillsEvent(step.id, missingShared));
    // A step may load several skills (`skill`, then `skills`): each gets its own block.
    const prompts: string[] = [];
    const names = opts.skillSystemPrompt ? [] : [...new Set([step.skill, ...(step.skills ?? [])].filter((value): value is string => Boolean(value)))];
    for (const name of names) {
      const skill = (state.skills ?? skills).find((s) => s.name === name);
      if (skill) {
        // The body alone often does not identify the selected skill. Keep its
        // name and catalog description in the normalized runner payload so a
        // numeric task such as "432" still gives the model enough context to
        // describe the work — and therefore derive a useful title (#432).
        prompts.push(skillSystemPrompt(skill, { runner: step.runner ?? taskBackend, args: taskText }));
        // A bundled or harness directory skill also needs its companion files and `requires:`
        // closure on disk (spec 2026-07-24-vendored-cez-skills, run 9788d87f); an ordinary run's
        // skills stay as main provisions them. In place the cwd is the user's
        // checkout, where a copy shadows the real skill for good — bar the opt-in harness setup.
        const inPlace = resolvePath(state.cwd) === resolvePath(this.repoRoot);
        const seeded =
          (state.includeHarnessSkills || skill.source === 'bundled') &&
          (!inPlace || isBundledHarnessSkill(skill)) &&
          (await ensureSkillOnDisk(state.cwd, skill, state.skills ?? skills).catch(() => false));
        if (seeded && !installed.includes(skill.name) && skill.path.endsWith('SKILL.md')) {
          emit({
            type: 'note',
            stepId: step.id,
            message: `skill "${skill.name}" materialized to .claude/skills/${skill.name}/`,
          });
        }
      } else if (!missingShared.includes(name)) {
        emit({
          type: 'note',
          stepId: step.id,
          message: `skill "${name}" not found in .ai/cezar/skills, .ai/skills or the team skills repo — running without this skill`,
        });
      }
    }
    if (opts.skillSystemPrompt) systemPrompt = opts.skillSystemPrompt;
    else if (prompts.length) systemPrompt = prompts.join('\n\n---\n\n');

    let userPrompt = rawPrompt;
    // A fresh run's OPENING prompt is delivered straight to `startSession`, never through
    // `deliverMessage`, so — like the continuation seam above (#811) — it needs the same
    // delivery-only `/skill` rewrite. Without it a task STARTED with `/om-...` as its first
    // message leaks the raw slash to the backend, which answers "Unknown command" even though
    // Cezar lists the skill (#278). `state.skills` was populated by `discoverSkills` earlier in
    // `execute`. Expand before the chain/check/attachment prefixes so the leading slash still
    // matches; a leading `/name` that is not a known skill passes through byte-for-byte.
    userPrompt = expandRegistrySlashSkillText(userPrompt, state.skills ?? [], step.runner ?? taskBackend, missingShared);
    // The agent must stop and say so rather than improvise the skill from its extension.
    userPrompt = [userPrompt, ...taskSkillNotes(provision)].join('\n\n');
    if (resumeStep) {
      const resumePrompt = autoResumeReasonFor(resumeStep.error) === 'transient' ? TRANSIENT_RETRY_PROMPT : AUTO_RESUME_PROMPT;
      userPrompt = `${resumePrompt}\n\nCurrent task and queued updates:\n\n${userPrompt}`;
    }
    if (chainNote) userPrompt = `${chainNote}\n\n---\n\n${userPrompt}`;
    // A commander recovered after a restart opens its first session holding whatever its children
    // reported while it was gone (spec Q7). Prepended and cleared here, after the slash expansion
    // so a leading `/skill` still matched, and before the failure/attachment suffixes.
    const treeReports = this.flushPendingReports(runId);
    const treeInbox = this.flushInbox(runId);
    // Questions the user skipped while the session was closed, then the ones still open (Questions inbox spec).
    const askNotes = this.store.takeAskNotes(runId);
    const asksBlock = openAsksBlock(this.store.getRun(runId)?.asks);
    const stoppedNote = this.takeStoppedProcessesNote(runId);
    const treeBlocks = [treeReports, treeInbox, ...askNotes, asksBlock, stoppedNote].filter((block): block is string => Boolean(block));
    if (treeBlocks.length) userPrompt = `${treeBlocks.join('\n\n')}\n\n---\n\n${userPrompt}`;
    if (checkFailure) {
      userPrompt += `\n\nA verification command failed after the previous attempt. Fix the cause.\n\n${checkFailure}`;
    }
    if (images?.length) {
      emit({
        type: 'note',
        stepId: step.id,
        message: `${images.length} screenshot${images.length > 1 ? 's' : ''} attached to the task`,
      });
    }
    // Point the agent at the on-disk files (#357) — for an image the base64 block above already
    // let it *view* the file and this is what lets it *use* it (save, attach to an issue/PR, copy
    // into the repo); for a non-image attachment (#950) it is the only reference the agent gets
    // at all. Deliberately NOT nested in the branch above: gating the paths on an image block
    // existing is what would leave an agent holding a task about a `.pdf` it was never told the
    // location of.
    state.grantedAttachmentLibrary = opts.env?.CEZ_HARNESS_STAGE_ONLY === '1' ? undefined : this.prepareAttachmentLibrary();
    if (attachments.length) {
      userPrompt += `\n\n${pastedAttachmentsText(attachments, this.attachmentLibraryHint(attachments, state.grantedAttachmentLibrary))}`;
    }
    if (graphHooks?.portableContext) {
      userPrompt = `${graphHooks.portableContext}\n\n${SWITCH_AGENT_PROMPT}\n\n## Current workflow step\n${userPrompt}`;
    }

    const sessionId = graphHooks?.resumeSessionId ?? randomUUID();
    const backend = step.runner ?? taskBackend;
    const reasoningEffort = agentModelsLocked(this.repoRoot)
      ? undefined
      : resolveStepReasoningEffort(step, taskBackend, input.reasoningEffort);
    this.store.updateStep(runId, step.id, {
      sessionId,
      backend,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(graphHooks?.workflowAgent ? { reasoningEffort, model: step.model, actualModel: undefined, modelIdentity: undefined } : {}),
    });

    const phaseResultPath = !interactive ? opts.resultPath : undefined;
    // Starting the next sequential phase ends a degraded council's capture round.
    if (phaseResultPath && !concurrentPhase && this.store.getRun(runId)?.harness) {
      const run = this.store.getRun(runId)!;
      if (state.usageLimitedAccount && run.autoResumeAttempts === undefined && run.autoResumeAccount === state.usageLimitedAccount) {
        this.store.updateRun(runId, { autoResumeAccount: undefined });
      }
      state.usageLimitedAccount = undefined;
      state.usageLimitedMessage = undefined;
      state.usageLimitedAt = undefined;
      state.unprovenSessions.clear();
    }
    const captureUsageLimit = (message: string): void => {
      const run = this.store.getRun(runId);
      if (!phaseResultPath || !run?.harness
        || state.cancelled || this.active.get(runId) !== state || !isUsageLimitMessage(message)) return;
      const account = harnessAccountKey(run, backend, this.askingAccounts());
      state.unprovenSessions.set(account, new Set(state.liveSessions));
      const capturedAt = Date.now();
      // A reset-less limit must leave room for a schedulable reviewer.
      if (state.usageLimitedAccount || !parseUsageLimit(message, capturedAt)) return;
      // Keep the first account and its deadline paired; an in-flight proof still owns its hold.
      state.usageLimitedAccount = account;
      state.usageLimitedMessage = message;
      state.usageLimitedAt = capturedAt;
      // A transient retry has no account; its council capture stays round-local.
      if (run.autoResumeReason !== 'transient') {
        this.store.updateRun(runId, { autoResumeAccount: run.autoResumeAccount ?? state.usageLimitedAccount });
      }
    };
    let phaseNudges = 0;
    let phaseTurnSeq = 0;
    let phaseInfrastructureFailure: string | null = null;
    const phaseToolCommandBytes = new Map<string, number>();

    // Council reviewers share one step id: each concurrent session adds ITS increments to the
    // stored totals, or the last writer's `start + own` erased its siblings' usage.
    // Every other step keeps main's `start + session total`.
    const storedStep = () => this.store.getRun(runId)?.steps.find((s) => s.id === step.id);
    const stepRecord = storedStep();
    const startTokens = stepRecord?.tokensUsed ?? 0;
    let stepCost = stepRecord?.costUsd ?? 0;
    let sessionTokens = 0;
    const recordTokens = (total: number): void => {
      if (!concurrentPhase) {
        this.store.updateStep(runId, step.id, { tokensUsed: startTokens + total });
        return;
      }
      const added = Math.max(0, total - sessionTokens);
      sessionTokens = Math.max(sessionTokens, total);
      this.store.updateStep(runId, step.id, { tokensUsed: (storedStep()?.tokensUsed ?? 0) + added });
    };
    const recordCost = (usd: number): void => {
      stepCost = (concurrentPhase ? (storedStep()?.costUsd ?? 0) : stepCost) + usd;
      this.store.updateStep(runId, step.id, { costUsd: stepCost });
    };
    let turnText = '';
    // Twin of `runContinuation`'s flag — see there for what it feeds.
    let turnHadToolCall = false;
    let sessionError: string | undefined;
    let resumeHandle: string | undefined;
    const sink = this.makeUiSink(runId, step.id, sessionAttribution);
    const resumeGuard = new ResumeFallback(
      graphHooks?.resumeSessionId !== undefined,
      (event) => emit({ ...event, stepId: step.id }),
      (event) => this.handleRunnerUiEvent(runId, state, sink, event),
      backend,
    );
    // The gauges are Claude's; a turn on another backend would otherwise keep showing them.
    if (backend !== 'claude') this.store.clearLiveUsage(runId);
    const onEvent = (event: AgentEvent) => {
      if (state.cancelled || this.active.get(runId) !== state) return;
      if (event.type === 'usage-status') {
        // Record-only: the header gauges read the run record, the transcript never shows it.
        this.store.setLiveUsage(runId, event.status);
        return;
      }
      // A manager's connector list; a task's transcript has no use for it.
      if (event.type === 'mcp-servers') return;
      if (resumeGuard.hold(event)) {
        if (sessionError === undefined && event.type === 'error') {
          sessionError = event.message;
          interruptAfterGrace(state.session);
        }
        return;
      }
      if (
        phaseResultPath &&
        (event.type === 'text' || event.type === 'tool-call' || event.type === 'token-usage')
      ) {
        phaseTurnSeq += 1;
      }
      if (phaseResultPath && event.type === 'tool-call' && event.tool === 'Bash') {
        const command =
          typeof event.input === 'object' &&
          event.input !== null &&
          'command' in event.input &&
          typeof event.input.command === 'string'
            ? event.input.command
            : undefined;
        if (command !== undefined) {
          phaseToolCommandBytes.set(event.id, Buffer.byteLength(command));
        }
      }
      if (phaseResultPath && event.type === 'tool-result' && event.isError) {
        const failure = harnessInfrastructureToolFailure(
          event.result,
          phaseToolCommandBytes.get(event.toolCallId),
        );
        if (failure && !phaseInfrastructureFailure) {
          phaseInfrastructureFailure = failure;
          emit({
            type: 'note',
            stepId: step.id,
            message: failure,
          });
          liveSession?.interrupt();
        }
      }
      if (event.type === 'image') {
        const saved = this.persistAttachment(runId, event.mediaType, event.data);
        if (saved) emit({ type: 'image', stepId: step.id, ...saved });
        return;
      }
      if (event.type === 'text') {
        turnText = appendTurnText(turnText, event.text);
        // `stripTaskMarkers` runs INNERMOST (#933): it deletes whole `CEZ:PR=`/`CEZ:ISSUE=`/
        // `CEZ:TITLE=` lines, so running it first lets the two trailing-marker strippers see a
        // `CEZ:MONITORING` / `CEZ:DONE` that an agent put ABOVE its task references. Outside-in
        // they saw those references and left the protocol marker in the transcript.
        const text = stripVerdictMarker(
          stripControlLines(stripAskMarkers(stripMonitoringMarker(stripDoneMarker(stripTaskMarkers(withoutAskCloseMarkers(readRoutineFollowUps(event.text).text)))))),
        );
        if (text) emit({ type: 'text', text, stepId: step.id });
        return;
      }
      if (event.type === 'error') captureUsageLimit(event.message);
      if (event.type === 'tool-call') turnHadToolCall = true;
      emit({ ...event, stepId: step.id });
      if (event.type === 'error') {
        sessionError ??= event.message;
        // A concurrent council reviewer never takes the singular slot: interrupting it left the
        // failed session open until the phase timeout, holding its run's slot.
        (concurrentPhase ? liveSession : state.session)?.interrupt();
        return;
      }
      // Error results can report the charge after the error event. Keep accounting
      // while the session-error guard still prevents later success transitions.
      if (event.type === 'cost') {
        recordCost(event.usd);
        return;
      }
      if (sessionError) return;
      if (event.type === 'session') {
        // Codex/OpenCode mint their own session id — persist it so resume works.
        this.store.updateStep(runId, step.id, { sessionId: resumeHandle ?? event.sessionId, backend });
        resumeHandle = undefined;
      }
      if (event.type === 'token-usage') recordTokens(event.tokensUsed);
      if (event.type === 'turn-end') {
        // v2 `turn.completed` already flushed the coalescers; the v1 turn
        // boundary flushes again (idempotent) as a backstop.
        sink.flushAll();
        turnText = this.store.redactRunText(runId, turnText);
        void this.recordTurnEnd(runId, turnText, state); // titleSummary + diffStat (#389)
        void this.rescanArtifacts(runId, { render: true }); // the guarantee behind the watcher (spec 2026-10-22-html-artifacts Q2), plus the impact backstop
        if (phaseResultPath) {
          this.noteWindowProven(runId, harnessAccountKey(this.store.getRun(runId), backend, this.askingAccounts()), liveSession);
          // Harness phase session (turn-driven): close on a delivered result,
          // nudge a session that ended its turn early — e.g. to await a
          // background subagent, its home-harness habit — and keep the CLI
          // process (and that subagent) alive across the boundary.
          //
          // A turn that ends ASKING is diagnosed by name. A spec session once
          // ended both its attempts with a CEZ:ASK nobody could answer (the
          // skill's Open Questions gate), and all the run log said was "ended
          // without a valid result file" — the one fact that explained the
          // failure was sitting unread in the turn text.
          const endedAsking = turnAskCard(turnText) !== null;
          turnText = '';
          if (endedAsking && !existsSync(phaseResultPath)) {
            emit({
              type: 'note',
              stepId: step.id,
              message:
                'the phase ended its turn by asking the user a question — phase sessions are ' +
                'non-interactive and no one can answer. The agent must choose a defensible ' +
                'assumption, record it in its artifact, and write the result file instead.',
            });
          }
          if (state.cancelled || !liveSession?.open) return;
          if (existsSync(phaseResultPath)) {
            liveSession.end();
            return;
          }
          // Ending a turn to await a background subagent is CORRECT behavior —
          // the subagent's completion resumes the session on its own. Nudging
          // the instant a turn ends therefore fired on nearly every phase,
          // burning a turn to tell an agent something it already knew. Give the
          // session a grace window to come back by itself first (2026-07-25).
          phaseTurnSeq += 1;
          const seqAtTurnEnd = phaseTurnSeq;
          const graceTimer = setTimeout(() => {
            if (state.cancelled || !liveSession?.open) return;
            if (phaseTurnSeq !== seqAtTurnEnd) return;
            if (existsSync(phaseResultPath)) {
              liveSession.end();
              return;
            }
            if (phaseNudges >= PHASE_NUDGE_LIMIT) {
              emit({
                type: 'note',
                stepId: step.id,
                message: `phase result file still missing after ${PHASE_NUDGE_LIMIT} nudges — closing the session`,
              });
              liveSession.end();
              return;
            }
            phaseNudges += 1;
            emit({
              type: 'note',
              stepId: step.id,
              message: `phase idle for ${Math.round(PHASE_NUDGE_GRACE_MS / 1000)}s without the result file — nudging the session to finish (${phaseNudges}/${PHASE_NUDGE_LIMIT})`,
            });
            liveSession.sendMessage([{ type: 'text', text: phaseResultNudge(phaseResultPath) }]);
          }, PHASE_NUDGE_GRACE_MS);
          graceTimer.unref?.();
          return;
        }
        const sessionOpen = !state.cancelled && state.session?.open;
        // The twin of `runContinuation`'s read — see there for why the field is absent on
        // every runner and every recording that predates it (#955).
        const compacted = event.reason === 'context-compaction';
        const markerless = compacted && markerlessTurn(turnText);
        if (!compacted) state.compactionContinues = 0;
        // Before this turn's own `CEZ:ASK` is recorded: the twin of `runContinuation`'s call.
        this.reviewTaskAsksAtTurnEnd(runId, state, turnText, compacted);
        const done = interactive && sessionOpen && endsWithDoneMarker(turnText);
        // The dispatch facts, through the same ONE helper `runContinuation` calls (spec
        // 2026-09-10-dispatch A5). Not gated on `interactive`: a report and a dispatch
        // are the agent telling cezar what it did, and a chained workflow's non-final step that
        // reported would otherwise be heard by nobody. The PARK below is no longer
        // interactive-only either (#1076): a non-final step that dispatched, or that emitted
        // `CEZ:MONITORING`, is waiting on work it started, so it holds the workflow at that step
        // exactly as a non-final `CEZ:ASK` does (#917) instead of closing and running the next check.
        const dispatchTurn = this.handleDispatchTurn(runId, turnText, {
          state,
          stepId: step.id,
          done: Boolean(done),
        });
        // `CEZ:ASK` → the user is blocked; wins over `CEZ:MONITORING`, loses to
        // `CEZ:DONE` (#473) and to a turn that dispatched.
        //
        // No longer gated on `interactive` (#917). `interactive` is only true for
        // the final step, so a `CEZ:ASK` from an implementation or review step was
        // ignored outright and the workflow advanced into its next check — which
        // then failed, marking the whole run failed while the question was still on
        // the user's screen. Every agent step may need user input. The
        // `!dispatchTurn.dispatched` half of the gate is unchanged and still right
        // for every step: a turn that spawned children is waiting on them, not on
        // the user.
        const { ask, notes: askNotes } = resolveAskTurn(
          turnText,
          Boolean(sessionOpen) && !done && !dispatchTurn.dispatched,
        );
        // Keep this reset beside the twin in runContinuation: DONE and MONITORING are clean
        // turns too, and both handlers must give the same K=2 guarantee.
        if (!ask) state.consecutiveOverriddenAsks = 0;
        // Does this turn park the WORKFLOW — hold a non-final step open instead
        // of letting `execute` mark it done and run the next check (#917, #1076)?
        //
        // Only a parsed ASK or valid monitoring marker can: a malformed ASK produces no ask card,
        // so parking on it would halt an otherwise autonomous workflow on a question the user
        // cannot even see, for as long as the session lives.
        // It degrades to the `resolveAskTurn` note plus the raw marker left in
        // the transcript, and the workflow carries on. The final interactive step
        // is untouched by this: it parks at `waiting` whatever the marker looked
        // like, where the prose fallback is still answerable and nothing
        // downstream is being blocked (#473).
        // A spawn parks the commander like `CEZ:MONITORING` does — it waits on its children and
        // gives them its slot. The budget brake (Q6 ii) overrides both and parks `waiting`.
        const monitoring =
          sessionOpen &&
          !done &&
          !ask &&
          !dispatchTurn.overBudget &&
          (dispatchTurn.dispatched || endsWithMonitoringMarker(turnText));
        const parksWorkflow = !interactive && (ask !== null || monitoring);
        // Twin of `runContinuation`'s snapshot and streak bookkeeping — see there.
        const turnWasEmpty = turnText.trim() === '' && !turnHadToolCall;
        state.emptyTurnStreak = turnWasEmpty ? (state.emptyTurnStreak ?? 0) + 1 : 0;
        // A turn that does not park retires a park an earlier turn left standing. The park is
        // otherwise cleared only by `sendMessage`, and a parked session can wake without one:
        // Claude Code re-invokes the model itself when a background command or sub-agent it
        // started finishes. Left in place, a later `CEZ:DONE` settled the step as a question
        // nobody answered and the workflow never reached its next step (live run 2c2d2e34).
        // `abandoned` is Finish's and stays — it must still stop the workflow here.
        if (!parksWorkflow && state.askPark === 'waiting') {
          state.askPark = undefined;
          if (this.store.getRun(runId)?.askParked) this.store.updateRun(runId, { askParked: undefined });
        }
        if (graphHooks?.lastTurn) graphHooks.lastTurn.text = turnText;
        const endedText = turnText;
        if (done || ask || monitoring || dispatchTurn.dispatched) state.unmarkedNudged = false;
        turnText = '';
        turnHadToolCall = false;
        for (const note of askNotes) emit({ type: 'note', stepId: step.id, ...note });
        if (done) {
          // Goal achieved (agent contract, #347): close the session instead
          // of parking at `waiting` — the run completes and frees its slot.
          const close = () => {
            emit({ type: 'lifecycle', message: 'goal achieved — session closed' });
            appendHandoffHeartbeat(this.dataDir, runId, 'turn complete — goal achieved, session closed');
            state.session?.end();
          };
          if (!this.landOnDone(runId, state, step.id, close)) close();
          return;
        }
        // `waiting` now also covers a NON-final step parking on an ask or monitor (#917, #1076),
        // which is what holds the workflow at that step instead of running its next check.
        const waiting = (interactive || parksWorkflow) && sessionOpen;
        // Autonomous (#autonomous): never hand the ball back to the user. Nudge the agent to keep
        // going (bounded by MAX_AUTO_CONTINUES) instead of parking at `waiting`. The SAME helper
        // `runContinuation`'s twin turn-end calls — this branch was missing here entirely, so an
        // autonomous run's FIRST session parked like any other (the nudge only ever existed on
        // the continuation path).
        //
        // Widening `waiting` (#917) deliberately brings the intermediate park under the nudge
        // too, and the ordering matters: #967's promise is that an autonomous run never stops for
        // a human, and an intermediate ask is exactly as unanswerable as a final one when nobody
        // is watching. Parking it would strand the run on a question with no one to read it —
        // strictly worse than the pre-#917 behaviour, which at least kept going. So the nudge
        // wins, and the backstop it already carries covers the genuinely blocked case: an agent
        // that repeats the SAME question after being nudged sets `lastOverriddenAsk` and parks on
        // the second ask. For every non-autonomous run `tryAutonomousNudge` returns at its first
        // line, so the park below behaves exactly as #917 designed it.
        const autoContinued =
          dispatchTurn.rePrompted ||
          (!monitoring && (waiting ? this.tryAutonomousNudge(runId, state, step.id, ask, dispatchTurn) : false));
        // The compaction continuation (#955), through the same helper `runContinuation` calls.
        // Deliberately NOT gated on `waiting`: that flag is about who the turn hands control
        // to, and an ordinary intermediate step never hands control to anyone — it is closed
        // by the one-shot timer below. A step whose turn ended at a compaction boundary would
        // therefore be closed with its work half done, which is the same defect wearing a
        // different status. `sessionOpen` is the only precondition that actually matters here.
        const compactionContinued =
          !autoContinued && compacted && Boolean(sessionOpen)
            ? this.tryCompactionContinue(runId, state, step.id, { markerless, dispatchTurn })
            : false;
        // A managed run never waits on prose — the twin of `runContinuation`'s call.
        const unmarked =
          waiting && !autoContinued && !compactionContinued && !ask && !monitoring && !dispatchTurn.overBudget
            ? this.settleUnmarkedTurn(runId, state, step.id, endedText)
            : { continued: false, ask: null };
        const continued = autoContinued || compactionContinued || unmarked.continued;
        if (waiting && !continued) {
          // Turn over, session open. Either the ball is in the user's court
          // (`waiting`) — optionally with a structured `CEZ:ASK` question the
          // cockpit renders as an ask card (#473) — or the agent declared it is
          // still working on its own downstream work with `CEZ:MONITORING`, which
          // parks as `running`/`activity:'monitoring'`, a non-attention state,
          // instead of raising "needs you" (#490). Lifecycle is identical: the
          // run frees its slot; only plain waiting keeps the idle timer. The autonomous nudge
          // above still wins over either.
          const parkAsk = ask ?? unmarked.ask;
          const attentionRequest = parkAsk ? this.recordAsk(runId, sink, parkAsk) : undefined;
          // The final interactive step already parks at `waiting` by its own
          // lifecycle; only a non-final step needs the workflow held back, so
          // `execute` does not mark it done and run the next check (#917).
          // Inside the `!autoContinued` branch on purpose: a nudged autonomous
          // turn did not park, so it must not leave a park behind for `execute`
          // to settle.
          if (parkAsk) {
            state.askPark = 'waiting';
            state.monitorHandoff = false;
          }
          if (monitoring) {
            this.store.updateRun(runId, { status: 'running', activity: 'monitoring' });
            this.store.updateStep(runId, step.id, { status: 'running' });
            // The twin of `runContinuation`'s park: a spawn-caused park is slot-exempt outright
            // (`enterMonitoring` / `busySlots`), a plain `CEZ:MONITORING` one is capped.
            this.enterMonitoring(runId, dispatchTurn.dispatched);
            this.clearIdleTimer(state);
            this.armMonitoringWakeTimer(runId, state);
          } else {
            this.store.updateRun(runId, {
              status: 'waiting',
              activity: undefined,
              // The durable half of the park, and the only thing a restart can
              // read: without it `recover()` cannot tell this `waiting` from a
              // finished interactive session and settles it as a success.
              askParked: parkAsk ? true : undefined,
              attentionRequest,
            });
            this.store.updateStep(runId, step.id, { status: 'waiting' });
            this.leaveMonitoring(runId);
            this.clearMonitoringWakeTimer(state, runId);
          }
          this.parkRepoRoot(runId, state);
          this.waiting.add(runId);
          if (!monitoring) this.armIdleTimer(runId, state);
          this.releaseSlot(); // the freed slot can start a queued run right away — in any project
        }
        // One-shot close for an ordinary intermediate step — the behavior the
        // runners' `autoEndAfterFirstTurn` used to provide, moved here so a step
        // that parks on a `CEZ:ASK` can keep its session open for the answer
        // instead of having the runner close it first (#917).
        //
        // The delay reproduces the runners' own `AUTO_END_DELAY_MS`, which they
        // all apply for the same two reasons: `end()` stays out of the event
        // dispatch that is announcing the turn, and frames trailing the turn's
        // final `result` message still land before stdin closes. The session is
        // captured rather than re-read so a later step's session can never be
        // the one this timer closes.
        //
        // `!autoContinued` is the one condition the runners' own flag could not
        // express: a turn that was nudged or re-prompted has just had a message
        // written into its session, and closing it 250 ms later would throw that
        // turn away. Cancellation is deliberately NOT handled here — `sessionOpen`
        // is false once `state.cancelled` is set, and `cancel()` tears the session
        // down through `state.interrupt()` instead.
        const closing = state.session;
        if (!interactive && sessionOpen && !parksWorkflow && !continued && closing) {
          const autoEnd = setTimeout(() => {
            if (closing.open) closing.end();
          }, AUTO_END_DELAY_MS);
          autoEnd.unref?.();
        }
        this.noteWindowProven(runId);
        // Cez's own heartbeat — the handoff stays current even when the
        // agent forgets to write (spec 007).
        // A nudged turn did NOT park — see the twin in `runContinuation` for why the handoff
        // file must not claim otherwise.
        appendHandoffHeartbeat(
          this.dataDir,
          runId,
          `turn complete — status=${
            compactionContinued
              ? 'running (context compacted, continuing)'
              : unmarked.continued
                ? 'running (asked to finish or raise a question)'
                : autoContinued
                ? 'running (autonomous nudge)'
                : monitoring
                  ? 'monitoring'
                  : waiting
                    ? 'waiting'
                    : 'running'
          }`,
        );
      }
    };

    const stepBackend = step.runner ?? taskBackend;
    // Which agent account this step spawns under, and — recorded on the step before the spawn —
    // which one its session belongs to. `sessionId` and `profileId` are a pair: a resume that
    // reads the wrong account's config dir finds no session and silently starts a fresh one.
    // Resolved together with the temp-directory preflight (#785): the step fails with a named,
    // actionable error instead of spawning a backend whose shell would return empty output.
    let stepProfile: Awaited<ReturnType<RunManager['agentEnvForStep']>>;
    try {
      stepProfile = await this.agentEnvForStep(runId, stepBackend, {
        generateFollowups: followupsEnabled() && input.generateFollowups !== false,
        workflowAgent: graphHooks?.workflowAgent,
        ...(resumeStep ? { recordedProfileId: resumeStep.profileId ?? DEFAULT_AGENT_ACCOUNT_ID } : {}),
      });
    } catch (err) {
      if (err instanceof AgentTempDirError || err instanceof TrackerAgentBindingError || err instanceof AgentAccountUnavailableError) return err.message;
      throw err;
    }
    if (state.cancelled) return 'cancelled';
    this.store.updateStep(runId, step.id, { profileId: stepProfile.profileId });
    if (sessionAttribution) sessionAttribution.profileId = stepProfile.profileId ?? DEFAULT_AGENT_ACCOUNT_ID;

    // Normalise the selected model to canonical `provider/model` and back to the
    // backend's own wire form via the ONE shared mapper (#405). Fail-loud: an
    // unresolvable model (e.g. a bare id on opencode) returns the step error
    // instead of letting the backend silently substitute its default.
    let backendModel: string | undefined;
    // The task's model was picked for the task's runner; a step on another runner gets its own default.
    let stepModel = agentModelsLocked(this.repoRoot) ? undefined : step.model ?? (stepBackend === taskBackend ? input.model : undefined);
    if (stepBackend === 'antigravity' && step.reasoningEffort && !agentModelsLocked(this.repoRoot)) {
      const models = await antigravityModelIds();
      if (state.cancelled) return 'cancelled';
      const mapped = resolveAntigravityEffort({
        effort: step.reasoningEffort,
        model: stepModel,
        defaultModel: stepModel ? undefined : (await readAgentModelSettings('antigravity', state.cwd).catch(() => undefined))?.model,
        models,
      });
      if ('error' in mapped) return `step "${step.id}": ${mapped.error}`;
      stepModel = mapped.model;
      emit({ type: 'note', stepId: step.id, message: mapped.note });
    }
    // agy refuses a model name it no longer lists (f2a5036b): pass only what its own list offers.
    if (stepBackend === 'antigravity' && stepModel && !agentModelsLocked(this.repoRoot)) {
      const reconciled = reconcileAntigravityModel(stepModel, await antigravityModelOptions());
      if (state.cancelled) return 'cancelled';
      stepModel = reconciled.model;
      if (reconciled.note) emit({ type: 'note', stepId: step.id, message: reconciled.note });
    }
    try {
      const normalized = normalizeModelForBackend(
        stepBackend,
        stepModel,
        stepProfile.apiKeyAccount ? { apiKeyAccount: true } : { configuredProvider: await configuredModelProvider(stepBackend, state.cwd) },
      );
      if (state.cancelled) return 'cancelled';
      backendModel = normalized?.backendModel;
      // Persist the identity of what ACTUALLY runs (#405, review M1). The run-start echo
      // (line ~993) is best-effort from `taskBackend`/`input.model`; a per-step `runner`/`model`
      // override makes it assert a model that never ran. Re-write it here, from the resolved
      // step identity, so the record — the product of this PR — is always one that ran.
      this.store.updateRun(runId, {
        modelIdentity: normalized ? formatModelIdentity(normalized.identity) : undefined,
      });
      if (normalized) {
        this.store.updateStep(runId, step.id, { modelIdentity: formatModelIdentity(normalized.identity) });
      }
    } catch (err) {
      if (err instanceof ModelIdentityError) return err.message;
      throw err;
    }
    // A read-only workflow is only as read-only as the backend holding its tool limits.
    const stepDef = this.store.getRun(runId)?.workflowDef;
    if (!state.enforceReadOnly) {
      const refusal = readOnlyWorkflowRefusal(stepDef, stepBackend);
      if (refusal) return refusal;
    }
    const stepTools = resolveAgentStepTools(state, step, graphHooks?.savedTools);
    const stepLaunch = workflowLaunchSpec(stepDef, state, { artifacts: artifactsDir(this.dataDir, runId), prCheckout: prCheckoutDir(this.dataDir, runId) });
    this.store.updateStep(runId, step.id, { toolPolicy: stepTools });
    const stepPrivateMcp = !stepDef || !isReadOnlyWorkflow(stepDef);
    const runner = createRunner(stepBackend);
    const stepMcp = stepPrivateMcp && !stepTools.enforceReadOnly
      ? await this.privateMcpForLaunch(stepBackend, onEvent, opts.env?.CEZ_HARNESS_STAGE_ONLY === '1')
      : [];
    const stepExtraPrompt = this.dispatchExtraPrompt(runId, await this.refreshedExtraPrompt(runId, extraSystemPrompt));
    await this.makeDiskRoom(runId, state.cwd);
    this.clearTestCommandRecord(runId);
    let session: AgentSession;
    if (!concurrentPhase) state.currentStepId = step.id;
    this.beginUsageInvocation(runId, state, step.id);
    if (state.cancelled) return 'cancelled';
    const planUsage = this.planUsageTracker(runId, stepProfile.planUsageAccount);
    const launch = (launchSessionId: string, resume: boolean, prompt: string): AgentSession => {
      // Resolve the launch goal here so a queued task sees the current rules and lifecycle.
      const routineRun = this.store.getRun(runId);
      const owner = routineRun?.startedByManager;
      const goals = owner?.goal ? (this.goalMemoryStore ??= new GoalsStore()) : undefined;
      const routineInstructions = routineRun?.automation || routineRun?.automationTracker || routineRun?.automationTrigger ||
        (owner?.goal && goals?.get(owner.id, owner.goal.id)?.taskRefs.some((ref) => ref.runId === runId && ref.projectId === this.projectId && ref.job))
        ? routineFollowUpInstructions : undefined;
      const goalMemory = owner?.goal
        ? (this.goalMemoryStore ??= new GoalsStore()).renderActiveMemory(owner.id, owner.goal.id, owner.goal.createdAt)
        : '';
      return runner.startSession(
        {
          // User's global rules FIRST at the top of the system prompt, then the skill body,
          // then the dispatch prompt (spec 2026-09-10-dispatch — how a task dispatches,
          // reports and asks), then the automations prompt (spec 2026-09-13-automations-from-prompt
          // — how a task creates a GitHub automation), then the run's remaining extra
          // prompt (project instructions / override + task rules), then the
          // artifacts and handoff/todos contracts — every agent step.
          systemPrompt: opts.env?.CEZ_HARNESS_STAGE_ONLY === '1'
            ? composeSystemPrompt(stepExtraPrompt.globalBlock, systemPrompt, stepExtraPrompt.rest)
            : composeSystemPrompt(
              stepExtraPrompt.globalBlock,
              systemPrompt,
              dispatchPromptPart(state.dispatchPrompt, stepExtraPrompt.combined),
              state.automationsPrompt,
              stepExtraPrompt.rest,
              routineInstructions,
              artifactsPromptPart(artifactsDir(this.dataDir, runId)),
              followupsEnabled() && input.generateFollowups !== false
                ? HANDOFF_INSTRUCTIONS
                : HANDOFF_ONLY_INSTRUCTIONS,
            ),
          userPrompt: [stepProfile.trackerContext, prompt, goalMemory].filter(Boolean).join('\n\n'),
          images,
          cwd: state.cwd,
          ...stepTools,
          ...(state.bypassPermissions && !stepTools.enforceReadOnly && !stepLaunch.readOnlyWorkflow ? { bypassPermissions: true } : {}),
          ...(stepLaunch.artifactsWriteDir ? { artifactsWriteDir: stepLaunch.artifactsWriteDir } : {}),
          ...(stepLaunch.readOnlyWorkflow ? { strictPermissions: true } : {}),
          ...(stepLaunch.readOnlyPaths.length ? { readOnlyPaths: stepLaunch.readOnlyPaths } : {}),
          // The handoff file lives outside the worktree — grant access.
          additionalDirectories: [
            ...agentDirectories(
              join(this.dataDir, 'runs'),
              state.grantedAttachmentLibrary,
              { ...stepProfile.env, ...opts.env },
            ),
            ...stepLaunch.prDirs,
          ],
          env: { ...stepProfile.env, ...opts.env, ...(stepTools.enforceReadOnly ? readOnlyEnv() : {}) },
          publication: stepProfile.publication,
          onUsageWindows: stepProfile.onUsageWindows,
          mcpServers: stepTools.enforceReadOnly ? [] : stepMcp,
          model: backendModel,
          reasoningEffort,
          sessionId: launchSessionId,
          resume,
          // Interactive sessions have no runner timeout — the idle timer rules.
          //
          // A non-final step keeps the runner's timeout: `DEFAULT_RUN_TIMEOUT_MS` of silence
          // inside a turn (paused between turns and on an answerable native ask), with a hard
          // ceiling over both. A park whose session closes unanswered settles `failed` (#917).
          timeoutMs: interactive ? 0 : opts.timeoutMs,
        },
        (event) => { noteAgentOutput(state, event); planUsage?.event(event); onEvent(event); },
        {
          // Ordinary intermediate sessions are closed explicitly at turn-end
          // instead (with the same delay the runners apply). That is what lets
          // the turn-end handler hold an intermediate `CEZ:ASK` session open for
          // the user's answer rather than have the runner close it first (#917).
          // Harness phase sessions close themselves once their result file lands.
          autoEndAfterFirstTurn: false,
          onResumeSession: ({ sessionId }) => { resumeHandle = sessionId; },
          onUiEvent: (event) => {
            planUsage?.ui(event);
            if (!resumeGuard.holdUi(event)) this.handleRunnerUiEvent(runId, state, sink, event);
          },
          canAskPermission: () => this.canAskPermission(state),
        },
      );
    };
    const attach = (started: AgentSession, resume: boolean): AgentSession => {
      if (started.pid !== undefined && opts.onSpawn) {
        try {
          opts.onSpawn(started.pid);
        } catch (error) {
          started.interrupt();
          void started.result.catch(() => undefined);
          throw new Error(
            `could not persist harness runner process identity: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
      if (liveSession) state.liveSessions.delete(liveSession);
      liveSession = started;
      state.liveSessions.add(started);
      // The singular slots model ONE live session. Concurrent council reviewers
      // (2026-07-25) would each overwrite the previous one's entry, leaving it
      // unreachable to interrupt and mis-attributing the current step — so a
      // concurrent phase stays out of them and relies on `liveSessions`.
      if (!concurrentPhase) {
        state.session = resume ? resumeGuard.track(started) : started;
        // A Finish pressed on an earlier step's session is not a repeat of one on this session.
        state.finishRequested = undefined;
        state.acceptReviewOnDrop = undefined;
      }
      state.sessionEverOpened = true;
      state.lastOutputAt = Date.now();
      state.openToolCalls = undefined;
      // A Finish pressed on an earlier step's session is not a repeat of one on this session.
      state.finishRequested = undefined;
      state.acceptReviewOnDrop = undefined;
      // Set before the flush: `session.started` arrives later, and a buffered `/command` picks its variant by it.
      state.sessionBackend = stepBackend;
      this.flushDeferred(runId);
      if (!concurrentPhase) {
        state.currentStepId = step.id;
        state.interrupt = () => started.interrupt();
      }
      if (started.pid !== undefined) registerRunProcess(runId, started.pid);
      return started;
    };
    try {
      session = attach(launch(sessionId, graphHooks?.resumeSessionId !== undefined, userPrompt), graphHooks?.resumeSessionId !== undefined);
    } catch (err) {
      if (!concurrentPhase) state.currentStepId = undefined;
      return err instanceof Error ? err.message : String(err);
    }

    try {
      let result: AgentRunResult;
      try {
        result = await session.result;
        if (sessionError) throw new Error(sessionError);
      } catch (err) {
        // The backend lost the node's own session (#1193): rerun the node in a
        // fresh session seeded with the task's persisted state, as `runContinuation` does.
        const resumedId = graphHooks?.resumeSessionId;
        const replay = state.cancelled || this.active.get(runId) !== state ? undefined : resumeGuard.takeFallback(err);
        const record = this.store.getRun(runId);
        if (!replay || resumedId === undefined || !record) throw err;
        sessionError = undefined;
        turnText = '';
        const freshId = randomUUID();
        this.store.updateStep(runId, step.id, { sessionId: freshId, backend });
        emit({ type: 'note', stepId: step.id, message: MISSING_SESSION_NOTE });
        const context = freshContinuationContext(record, this.store.readEvents(runId), this.attachmentsDir(runId));
        result = await trackFallbackOutcome(() => {
          session = attach(launch(freshId, false, `${context}\n\n---\n\n## New user instruction\n${userPrompt}`), false);
          for (const content of replay) session.sendMessage(content);
          return session.result;
        }, {
          cancelled: () => state.cancelled || this.active.get(runId) !== state,
          sessionError: () => sessionError,
        });
        if (sessionError) throw new Error(sessionError);
      }
      // The memory guard closed this session: a stop, not an end of turn.
      const memoryStop = this.memoryPausing.get(runId);
      if (memoryStop && !state.cancelled) throw new Error(memoryStop);
      // v2 counterpart of v1's `done` (spec: the mappers leave session-close
      // events to the RunManager — only it knows how the session settled).
      sink.sessionEnded(state.cancelled ? 'cancelled' : 'end_turn');
      if (!state.cancelled && this.active.get(runId) === state) recordTokens(result.tokensUsed);
      // A harness phase stopped over the memory limit delivered nothing on purpose: as a runner
      // failure it spends no attempt and the run pauses, instead of retrying at once with the
      // ceiling off for the rest of the run.
      if (!phaseInfrastructureFailure && phaseResultPath && state.memoryStopped) {
        return 'paused — the memory limit was exceeded; Continue resumes this phase';
      }
      return phaseInfrastructureFailure;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      captureUsageLimit(message);
      sink.sessionEnded('error', message); // alongside v1's fatal `error`
      return message;
    } finally {
      planUsage?.close();
      this.recordUsagePeaks(runId, state);
      state.liveSessions.delete(session);
      if (!concurrentPhase) {
        this.clearIdleTimer(state);
        if (this.active.get(runId) === state) {
          this.leaveMonitoring(runId);
          this.waiting.delete(runId);
        }
        this.clearMonitoringWakeTimer(state, runId);
        state.session = undefined;
        state.currentStepId = undefined;
        state.interrupt = () => undefined;
      }
    }
  }

  /**
   * Protocol-v2 sink for one agent session (R2 step 2.1): the runner's
   * `onUiEvent` stream flows through here. Persisted snapshots ride the same
   * NDJSON file as v1 (the store stamps `seq`/`ts`, `appendEvent` fans them
   * out live too); coalesced `item.delta` flushes go out live-only via
   * `emitEphemeral` — raw deltas never hit disk (spec §performance
   * guardrails). One sink per session: cumulative usage dedup and the
   * item-shape cache are session-scoped, like the mapper state feeding them.
   */
  private makeUiSink(runId: string, stepId: string, sessionAttribution?: { sessionKey: string; backend: RunnerId; profileId: string }): UiEventSink {
    return new UiEventSink({
      persist: (event) => this.store.appendEvent(runId, { ...event, stepId, ...sessionAttribution }),
      emitLive: (event) => this.store.emitEphemeral(runId, { ...event, stepId, ...sessionAttribution }),
    });
  }

  /** Native backend asks arrive before turn-end. Persist and park immediately
   * so the cockpit shows attention and the run releases its workspace slot. */
  private handleRunnerUiEvent(runId: string, state: ActiveRun, sink: UiEventSink, event: UiEvent): void {
    if (state.cancelled || (this.active.has(runId) && this.active.get(runId) !== state)) return;
    this.recordUsageUiEvent(runId, state, event);
    if (event.type === 'session.started') state.sessionBackend = event.backend;
    if (!state.skillMissingReported && isUnknownSkillFailure(event)) {
      state.skillMissingReported = true;
      track('skill_missing_in_session', { label: state.sessionBackend ?? 'unknown' });
    }
    sink.handle(event);
    if (event.type !== 'ask.requested' || state.cancelled) return;
    this.clearIdleTimer(state);
    this.leaveMonitoring(runId);
    this.clearMonitoringWakeTimer(state, runId);
    this.waiting.add(runId);
    const attentionRequest = this.recordAttention(event.requestId, event.questions);
    // A native ask is a question card like `CEZ:ASK`: recorded, so a manager relays it by id and
    // the Questions inbox lists it. The next delivered message is its answer (`sendMessage`).
    // A permission prompt is not: a relayed answer could grant "Always allow" with no human.
    if (event.source !== 'permission') this.recordNativeAsk(runId, state, event, attentionRequest.askedAt);
    this.store.updateRun(runId, { status: 'waiting', activity: undefined, attentionRequest });
    if (state.currentStepId) this.store.updateStep(runId, state.currentStepId, { status: 'waiting' });
    this.releaseSlot();
  }

  private recordNativeAsk(runId: string, state: ActiveRun, event: Extract<UiEvent, { type: 'ask.requested' }>, askedAt: string): void {
    state.nativeAskId = event.requestId;
    this.store.recordTaskAsk(runId, {
      requestId: event.requestId,
      askedAt,
      questions: event.questions.map((question) => ({
        ...(question.id ? { id: question.id } : {}),
        header: question.header,
        question: question.question,
        ...(question.multiSelect ? { multiSelect: true } : {}),
        options: question.options.map((option) => ({ label: option.label, ...(option.description ? { description: option.description } : {}) })),
      })),
    });
  }

  /** Persist the invocation checkpoint before launching a runner. A throw or
   * process exit before `turn.started` therefore leaves a durable mismatch. */
  private beginUsageInvocation(runId: string, state: ActiveRun, stepId: string): void {
    const step = this.store.getRun(runId)?.steps.find((candidate) => candidate.id === stepId);
    if (!step) return;
    const epoch = (step.usageInvocationEpoch ?? 0) + 1;
    this.persistUsageCheckpoint(runId, stepId, {
      usageInvocationEpoch: epoch,
      usageInvocationsStarted: (step.usageInvocationsStarted ?? 0) + 1,
    });
    state.usageInvocation = {
      stepId,
      epoch,
      observed: false,
      startedTurns: new Set(),
      recordedTurns: new Set(),
    };
  }

  /** Fold backend-neutral completed-turn usage into the current step exactly
   * once. Invocation/turn counters are written before the event reaches the
   * NDJSON sink so crashes cannot preserve a falsely complete subtotal. */
  private recordUsageUiEvent(runId: string, state: ActiveRun, event: UiEvent): void {
    const invocation = state.usageInvocation;
    if (!invocation) return;
    const step = this.store.getRun(runId)?.steps.find((candidate) => candidate.id === invocation.stepId);
    if (!step) return;

    if (event.type === 'turn.started') {
      if (invocation.startedTurns.has(event.turnId)) return;
      invocation.startedTurns.add(event.turnId);
      const firstObservedTurn = !invocation.observed;
      invocation.observed = true;
      this.persistUsageCheckpoint(runId, invocation.stepId, {
        usageTurnsStarted: (step.usageTurnsStarted ?? 0) + 1,
        ...(firstObservedTurn
          ? { usageInvocationsObserved: (step.usageInvocationsObserved ?? 0) + 1 }
          : {}),
      });
      return;
    }

    if (event.type !== 'turn.completed') return;
    if (!invocation.startedTurns.has(event.turnId) || invocation.recordedTurns.has(event.turnId)) return;
    const input = event.usage?.input;
    const output = event.usage?.output;
    if (
      typeof input !== 'number' ||
      !Number.isFinite(input) ||
      input < 0 ||
      typeof output !== 'number' ||
      !Number.isFinite(output) ||
      output < 0
    ) {
      return;
    }
    invocation.recordedTurns.add(event.turnId);
    const cacheRead = event.usage?.cacheRead;
    const cacheWrite = event.usage?.cacheWrite;
    const hasCacheRead = typeof cacheRead === 'number' && Number.isFinite(cacheRead) && cacheRead >= 0;
    const hasCacheWrite = typeof cacheWrite === 'number' && Number.isFinite(cacheWrite) && cacheWrite >= 0;
    this.persistUsageCheckpoint(runId, invocation.stepId, {
      inputTokens: (step.inputTokens ?? 0) + input,
      outputTokens: (step.outputTokens ?? 0) + output,
      ...(hasCacheRead ? { cacheReadTokens: (step.cacheReadTokens ?? 0) + cacheRead } : {}),
      ...(hasCacheWrite ? { cacheCreationTokens: (step.cacheCreationTokens ?? 0) + cacheWrite } : {}),
      usageTurnsRecorded: (step.usageTurnsRecorded ?? 0) + 1,
    });
  }

  /** Usage completeness is a crash boundary, unlike high-frequency token
   * snapshots: the checkpoint must reach `runs.json` before the runner starts
   * or the matching UI event is persisted and forwarded. */
  private persistUsageCheckpoint(
    runId: string,
    stepId: string,
    patch: Partial<Omit<StepState, 'id'>>,
  ): void {
    this.store.updateStep(runId, stepId, patch);
    this.store.flush();
  }

  /**
   * Turn-end bookkeeping (#389), shared by `runAgentStep` and
   * `runContinuation` — called (fire-and-forget) from every `turn-end` event:
   *
   *  - `titleSummary`: derived from the turn's text, set ONCE — only while the
   *    record has none. A user's inline edit also lands in `titleSummary`
   *    (see `PATCH /api/runs/:id`), so an edit is never overwritten either.
   *  - `diffStat`: cheap `git diff --shortstat` vs the base, refreshed every
   *    turn. Async and best-effort — a git failure becomes at most a `note`
   *    event, NEVER a run failure. `updateRun` fans the record out over SSE,
   *    so the list views pick both up with no extra wiring.
   *
   * Not `private` so the integration tests can drive a turn-end directly —
   * a real agent session is the only other way to reach this path.
   */
  /**
   * The namer's apply path (task auto-naming spec). Fire-and-forget: called
   * without await from `startRun` (creation) and `recordTurnEnd` (live
   * refresh). A user-owned title (`titleOrigin: 'user'`) is never overwritten;
   * namer-owned titles may be replaced by fresher namer results.
   */
  /**
   * Resolves to the namer's branch (spec 2026-10-11-branch-naming-instructions) on the
   * creation call — undefined whenever naming is off, unconfigured, or the answer was unusable.
   */
  private async autoNameRun(
    runId: string,
    skillName: string | undefined,
    task: string,
    live?: { turnText?: string; diffStat?: string },
  ): Promise<string | undefined> {
    // CEZ_AUTONAME=0 kills all LLM naming; dry-run skips it too unless
    // CEZ_AUTONAME=1 forces the mock path — see autoNamingActive.
    if (!autoNamingActive()) return undefined;
    task = this.store.redactRunText(runId, task);
    if (live?.turnText) live = { ...live, turnText: this.store.redactRunText(runId, live.turnText) };
    try {
      let skillDescription: string | undefined;
      if (skillName) {
        const skills = await discoverSkills(this.repoRoot, { includeHarness: Boolean(this.store.getRun(runId)?.harness) }).catch(() => [] as Skill[]);
        skillDescription = skills.find((s) => s.name === skillName)?.description;
      }
      // Only the creation call names the branch: the live refresh must never move it.
      const scheduled = this.store.getRun(runId);
      let execution: Parameters<typeof generateRunName>[2];
      // A scheduled launch names under its bound account with the ordinary namer model; a live
      // refresh is ordinary naming and must not re-probe the binding (#1340).
      if (!live && scheduled && deferredBindingActive(scheduled, this.store.listRuns())) {
        const first = scheduled.workflowDef?.graph
          ? Object.values(scheduled.workflowDef.graph.nodes).find(node => node.type === 'agent')
          : scheduled.workflowDef?.steps.find(s => stepKind(s) === 'agent');
        const runner = first?.runner ?? scheduled.runner ?? 'claude';
        const profile = await this.agentEnvForStep(runId, runner, { namingOnly: true });
        execution = { runner, env: profile.env, onUsageWindows: profile.onUsageWindows, ...(profile.planUsageAccount ? { planUsageAccount: profile.planUsageAccount } : {}) };
      }
      const result = await generateRunName(this.repoRoot, { task, forge: forgeTasks(this.repoRoot).kind, skillName, skillDescription, ...live, nameBranch: !live }, execution,
        (reason) => this.store.appendEvent(runId, { type: 'note', message: `model naming unavailable — ${reason}` }));
      if (!result) return undefined;
      const run = this.store.getRun(runId);
      // Marker-owned state outranks the namer (spec 2026-07-18-task-ref-markers):
      // a declared title blocks the whole apply (this call raced the marker),
      // and a declared pr/issue kind blocks that kind field-by-field.
      if (!run || run.titleOrigin === 'user' || run.titleOrigin === 'marker') return result.branch;
      this.store.updateRun(runId, {
        titleSummary: result.titleSummary,
        titleOrigin: 'auto',
        // The live refresh settles only once it really renamed: a failed namer retries next turn.
        ...(live ? { titleSettled: true } : {}),
        ...(result.prNumber !== undefined && run.markerRefs?.pr === undefined
          ? { prNumber: result.prNumber }
          : {}),
        ...(result.issueNumber !== undefined && run.markerRefs?.issue === undefined
          ? { issueNumber: result.issueNumber }
          : {}),
      });
      return result.branch;
    } catch {
      // Naming is best-effort — nothing here may disturb the run.
      return undefined;
    }
  }

  /**
   * The branch a fresh fork should use (spec 2026-10-11-branch-naming-instructions): the
   * namer's answer, made unique against existing branches, awaited for at most
   * `BRANCH_NAME_WAIT_MS` and only when instructions are set — the zero-config fork stays
   * instant. Undefined means `cez/<id8>`; a late answer is dropped, never applied as a rename.
   */
  private async awaitGeneratedBranch(
    runId: string,
    branchNaming: string | undefined,
    note: (message: string) => void,
  ): Promise<string | undefined> {
    const pending = this.pendingBranchNames.get(runId);
    this.pendingBranchNames.delete(runId);
    if (!pending || !branchNaming) return undefined;
    const TIMED_OUT = Symbol('timed out');
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), this.branchNameWaitMs);
    });
    const wanted = await Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
    if (wanted === TIMED_OUT) {
      note('branch name not ready in time — using the default cez/ branch');
      return undefined;
    }
    if (!wanted) {
      note('the namer answered no branch name — using the default cez/ branch');
      return undefined;
    }
    const unique = await uniqueBranchName(this.repoRoot, wanted, runId);
    if (!unique) {
      note(`generated branch name "${wanted}" is not usable — using the default cez/ branch`);
      return undefined;
    }
    return unique;
  }

  async recordTurnEnd(runId: string, turnText: string, owner?: ActiveRun): Promise<void> {
    // The namer can finish after session cleanup removes its in-memory secrets.
    turnText = this.store.redactRunText(runId, turnText);
    try {
      const run = this.store.getRun(runId);
      if (!run) return;
      if (owner && this.active.get(runId) !== owner) return;
      // A completed turn is activity, and the proof a watchdog restart worked.
      this.store.updateRun(runId, { lastTurnAt: new Date().toISOString(), stalledAt: undefined });
      this.applyTurnMarkers(runId, run, turnText);
      const { followUps } = readRoutineFollowUps(turnText);
      if (followUps.length) {
        this.store.updateRun(runId, { routineFollowUps: mergeRoutineFollowUps(run.routineFollowUps, followUps) });
      }
      // Titles are the namer's job (task auto-naming spec) — turn text is
      // deliberately NEVER a title source; see maybeRefreshTitle below. The
      // one exception is an explicit CEZ:TITLE declaration (applied above).
      if (run.worktreePath && existsSync(run.worktreePath)) {
        // `taskBranch` + `runStartedAt` are what keep this number *this task's* (#751): a
        // review/QA run repoints the worktree onto the branch under review, and without the
        // branch to compare HEAD against and the moment it was checked out, the stat would
        // claim that whole branch's diff.
        const stat = await worktreeShortstat(run.worktreePath, run.baseBranch ?? 'HEAD', {
          taskBranch: run.branch,
          runStartedAt: run.startedAt,
        });
        if (!owner || this.active.get(runId) === owner) {
          if (stat) this.store.updateRun(runId, { diffStat: stat });
          else this.store.appendEvent(runId, { type: 'note', message: 'diff stat unavailable — git diff --shortstat failed in the worktree' });
        }
      }
      await this.maybeRefreshTitle(runId, turnText, owner);
    } catch {
      // Bookkeeping only — nothing here may disturb the run.
    }
  }

  /**
   * In-band declarations from the finished turn (spec
   * 2026-07-18-task-ref-markers): the main thread's own `CEZ:PR=` /
   * `CEZ:ISSUE=` / `CEZ:TITLE=` lines, parsed from the accumulated turn text
   * like `CEZ:DONE` — never from tool output. Declared numbers overwrite the
   * regex/namer display tier (the store re-resolves the referenced-PR chip);
   * a declared title takes `titleOrigin: 'marker'`, which beats the namer but
   * never a user rename, and silences the live refresh below. The first
   * declared title sticks, and none applies once the title settled: a long
   * task that moves between topics keeps the name the user learned to look for.
   */
  private applyTurnMarkers(runId: string, run: RunRecord, turnText: string): void {
    const markers = parseTaskMarkers(turnText);
    // `CEZ:NOTIFY {…}`: the turn-end twin of `cez task notify`, through the same store event.
    // Gated like `POST /runs/:id/notify`, so CEZ_DISPATCH=0 turns both off.
    if (this.dispatchEnabled()) for (const notify of parseNotifyMarkers(turnText)) this.store.notifyManager(runId, notify);
    if (markers.pr !== undefined || markers.issue !== undefined) {
      this.store.applyMarkerRefs(runId, { pr: markers.pr, issue: markers.issue });
    }
    if (markers.title && run.titleOrigin !== 'user' && run.titleOrigin !== 'marker' && !run.titleSettled) {
      const current = this.store.getRun(runId);
      const refNumber = current?.prNumber ?? current?.issueNumber;
      const validated = postValidateTitle(markers.title, refNumber);
      // Same junk guard as composeNameResult: a declaration that validates to
      // nothing (or to a bare number prefix) must not blank the title.
      if (validated && validated !== `${refNumber}:`) {
        this.store.updateRun(runId, { titleSummary: validated, titleOrigin: 'marker', titleSettled: true });
      }
    }
  }

  /**
   * Live title refresh (task auto-naming spec, step 3): re-run the namer with
   * the turn's context. Skips: toggle off (`liveTitleUpdates` config over
   * `CEZ_TITLE_UPDATES` env, default ON), user-owned title, marker-owned title
   * (the agent declares via `CEZ:TITLE` — the token-saving fast path), dry-run
   * mocks (canned answers add nothing), empty turn text, unchanged namer inputs,
   * a namer call still in flight, and a title that already settled: the refresh
   * renames once per task, so a long session that wanders across topics does
   * not keep renaming itself (#1252).
   */
  private async maybeRefreshTitle(runId: string, turnText: string, owner?: ActiveRun): Promise<void> {
    if (!autoNamingActive()) return;
    if (!turnText.trim()) return;
    const config = await loadConfig(this.repoRoot);
    if (!liveTitleUpdatesEnabled(config)) return;
    const run = this.store.getRun(runId);
    if (!run || run.titleOrigin === 'user' || run.titleOrigin === 'marker' || run.titleSettled) return;
    if (this.namerInFlight.has(runId)) return;
    const statText = run.diffStat ? `${run.diffStat.files} files, +${run.diffStat.adds} -${run.diffStat.dels}` : undefined;
    const key = `${turnText.slice(0, 200)}|${statText ?? ''}`;
    if (this.lastNamerKey.get(runId) === key) return;
    this.lastNamerKey.set(runId, key);
    const pending = (async () => {
      const workflow = await this.reviveWorkflow(run);
      // A superseded session must not spend this run's one refresh.
      if (owner && this.active.get(runId) !== owner) return;
      const skillName = workflow?.steps.find((s) => stepKind(s) === 'agent' && s.skill)?.skill?.trim();
      await this.autoNameRun(runId, skillName, run.task, { turnText, diffStat: statText });
    })()
      .catch(() => undefined)
      .finally(() => this.namerInFlight.delete(runId));
    this.namerInFlight.set(runId, pending);
  }

  /** Everything this task spent since its previous failed check was a failed attempt. Only a run
   *  with a plan-limit account writes one, and only to that account (its tracking switch applies). */
  private recordFailedPlanAttempt(runId: string): void {
    const attempt = this.planAttempts.get(runId);
    if (!attempt) return;
    const run = this.store.getRun(runId);
    const now = Date.now();
    const started = Date.parse(run?.startedAt ?? run?.createdAt ?? '');
    const since = attempt.since ?? (Number.isFinite(started) ? started : now);
    this.planAttempts.set(runId, { account: attempt.account, since: now });
    try { recordFailedAttempt(attempt.account, taskConsumerId(this.projectId ?? 'default', runId), since, now); }
    catch { /* metadata only */ }
  }

  /** Plan-limit activity for one agent session (design rev 3); undefined off Claude/Codex. */
  private planUsageTracker(runId: string, account: PlanUsageAccountRef | undefined): PlanUsageTracker | undefined {
    if (!account) return undefined;
    const run = this.store.getRun(runId);
    const projectId = this.projectId ?? 'default';
    // Bounded: one entry per run that ran on a plan-limit account, oldest dropped first.
    const prior = this.planAttempts.get(runId);
    this.planAttempts.delete(runId);
    this.planAttempts.set(runId, { account: account.key, ...(prior?.since !== undefined ? { since: prior.since } : {}) });
    if (this.planAttempts.size > 500) this.planAttempts.delete(this.planAttempts.keys().next().value!);
    try {
      return new PlanUsageTracker(account.provider, account, {
        id: taskConsumerId(projectId, runId), kind: 'task', title: run?.title ?? runId, projectId, runId,
      });
    } catch {
      return undefined;
    }
  }

  /**
   * End-of-session telemetry (#348): stop sampling the run's process tree and
   * fold the session's peaks into the run record. `max` with existing values —
   * a run can hold several sessions (multiple agent steps, Continue) and the
   * record keeps the highest water mark across all of them.
   */
  private recordUsagePeaks(runId: string, owner: ActiveRun): void {
    // unregisterRunProcess is keyed by run id, so an old generation must not
    // remove telemetry belonging to a replacement owner.
    if (this.active.get(runId) !== owner) return;
    const peaks = unregisterRunProcess(runId);
    if (!peaks) return;
    const run = this.store.getRun(runId);
    this.store.updateRun(runId, {
      peakRssBytes: Math.max(run?.peakRssBytes ?? 0, peaks.peakRssBytes),
      peakProcCount: Math.max(run?.peakProcCount ?? 0, peaks.peakProcCount),
    });
  }

  /**
   * Settle a run whose session closed while it was parked for a reply that never came — a
   * mid-workflow `CEZ:ASK` (#917) or a monitor handed to the user. `settleSuccess` would put a
   * finished badge on work the agent said was still open; `failed` says what happened and keeps
   * the Continue button, which reopens the session so the reply can still be given.
   */
  private settleUnansweredPark(runId: string, finishedAt: string, monitorHandoff: boolean): void {
    const run = this.store.getRun(runId);
    const stepsLeft = run?.steps.some((s) => s.status === 'pending') ?? false;
    for (const s of run?.steps ?? []) {
      if (s.status === 'running' || s.status === 'waiting') {
        this.store.updateStep(runId, s.id, { status: 'failed', finishedAt });
      }
    }
    // Continue reopens the session through `runContinuation`, a standalone continuation rather
    // than a re-entry into `execute`, so steps the park never reached stay `pending`.
    const error =
      monitorHandoff && !stepsLeft
        ? 'the session closed before you replied — continue to reply'
        : 'the session closed before the question was answered — continue to answer it' +
          (stepsLeft ? ', but the remaining workflow steps will not resume automatically' : '');
    this.store.updateRun(runId, {
      status: 'failed',
      error,
      finishedAt,
      currentStepId: undefined,
      askParked: undefined,
      // The question is still unanswered: the run stays under "needs you".
      awaitingAnswerSince: finishedAt,
    });
    this.store.appendEvent(runId, { type: 'lifecycle', message: `run stopped — ${error}` });
  }

  /**
   * Diff-first review gate (spec 009), shared by `execute` and
   * `runContinuation`: a *successful* run whose worktree holds changes rests
   * at `review` instead of `done` — the user inspects the diff first, then
   * sends feedback back, opens a draft PR, or just finishes. Failed/cancelled
   * runs never enter review; no worktree or an empty diff means plain `done`.
   *
   * The gate is opt-in (#489): the review park happens only when it is enabled
   * (`reviewGateEnabled` — config toggle over the `CEZ_REVIEW_GATE` env, default
   * OFF) AND the run is not autonomous. Autonomous runs — and runs with the gate
   * off — settle straight to `done`, leaving the diff in the worktree untouched.
   */
  private async settleSuccess(runId: string, owner?: ActiveRun): Promise<boolean> {
    const run = this.store.getRun(runId);
    const status = run?.status;
    // Recovery has no active owner. Both recovery and execution must still own the
    // same lifecycle decision after Git yields: cancellation or a new continuation wins.
    const canSettle = () => !!run && this.store.getRun(runId) === run && run.status === status &&
      this.active.get(runId) === owner && !owner?.cancelled &&
      (status === 'running' || status === 'waiting');
    if (!canSettle()) return false;
    const landingError = await this.landBeforeSettle(runId);
    if (!canSettle()) return false;
    if (landingError === 'review') {
      this.store.updateRun(runId, {
        status: 'review',
        finishedAt: new Date().toISOString(),
        currentStepId: undefined,
        autoResumeAttempts: undefined,
        autoResumeAccount: undefined,
        autoResumeReason: undefined,
        autoResumeWindowOpen: undefined,
      });
      this.store.appendEvent(runId, {
        type: 'lifecycle',
        message: 'changes ready for review — check Changes, Continue with corrections, or Commit (or Finish) to land them',
      });
      return true;
    }
    if (landingError) {
      this.store.updateRun(runId, {
        status: 'failed',
        error: landingError,
        finishedAt: new Date().toISOString(),
        currentStepId: undefined,
      });
      this.store.appendEvent(runId, { type: 'lifecycle', message: `run failed — ${landingError}` });
      return true;
    }
    const review = await this.reviewGateApplies(runId);
    if (!canSettle()) return false;
    const resolution = !review && this.store.hasLifecycleObserver ? await completionReason(run) : 'completed';
    if (!canSettle()) return false;
    this.store.updateRun(runId, {
      status: review ? 'review' : 'done',
      completionReason: review ? undefined : resolution,
      finishedAt: new Date().toISOString(),
      currentStepId: undefined,
      // A run that got all the way to a settled turn is not in a limit loop, so the resume
      // counter starts over — otherwise a task that legitimately met the limit once a week would
      // creep toward the cap forever and stop resuming for no reason anyone could see.
      autoResumeAttempts: undefined,
      autoResumeAccount: undefined,
      autoResumeReason: undefined,
      autoResumeWindowOpen: undefined,
    });
    this.store.appendEvent(runId, {
      type: 'lifecycle',
      message: review
        ? this.store.getRun(runId)?.harness
          ? 'staged handoff ready for review — inspect the diff, then commit, push, and open the PR yourself'
          : 'changes ready for review — send feedback, open a draft PR, or finish'
        : 'run finished',
    });
    return true;
  }

  /**
   * The auto-land policy of an in-place run (spec 2026-10-20-trunk-based-projects), or
   * undefined. Like worktree scripts, a git-tracked config.json cannot grant it: pushing to the
   * base branch is the owner's permission, never the repository's.
   */
  private async landingPolicy(
    run: RunRecord | undefined,
    config: CezConfig,
    note?: (message: string) => void,
  ): Promise<ActiveRun['autoLand']> {
    if (!run || run.harness || run.worktree !== false || run.readOnly || run.inPlaceBranch || config.landing !== 'auto') return undefined;
    const repo = await getRepoInfo(this.repoRoot);
    if (!repo) return undefined;
    if (await isLifecycleConfigTracked(this.repoRoot).catch(() => true)) {
      note?.('auto-land is off — .ai/cezar/config.json is tracked by git, and only local configuration can grant it');
      return undefined;
    }
    return { checks: config.requiredChecks ?? [], baseBranch: config.baseBranch, baseLabel: config.baseBranch ?? repo.branch, attempts: 0 };
  }

  /** Whether Claude skips permission prompts for this run. Like auto-land, only local
   *  configuration can grant it: a cloned repository must not turn approvals off. */
  private async bypassPolicy(readOnly: boolean | undefined, config: CezConfig, note?: (message: string) => void): Promise<boolean> {
    if (readOnly || config.bypassPermissions !== true) return false;
    const blocked = await bypassPermissionsBlocked(this.repoRoot, config, { hosted: this.hosted() });
    if (blocked) note?.(blocked);
    return blocked === null;
  }

  /** The most recent thing the user asked this task for — context for a commit message. */
  private latestRequest(runId: string): string | undefined {
    const events = this.store.readEvents(runId);
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i] as { type?: string; text?: unknown };
      if (event.type === 'user-message' && typeof event.text === 'string' && event.text.trim()) return event.text;
    }
    return this.store.getRun(runId)?.task;
  }

  /**
   * Capture the lifecycle that requested a landing before any await. Continue appends a
   * step synchronously, even when deferred, so its step count is a durable generation
   * fence (including a newer turn that has already returned to the same status).
   * Owner identity alone cannot fence detached review/Commit operations.
   */
  private landingFence(runId: string): () => boolean {
    const run = this.store.getRun(runId);
    const status = run?.status;
    const generation = run?.steps.length;
    const owner = this.active.get(runId);
    return () => !!run && this.store.getRun(runId) === run &&
      run.status === status && run.steps.length === generation &&
      this.active.get(runId) === owner && !owner?.cancelled &&
      (!!owner || !this.isActive(runId));
  }

  /** Land now and record the outcome on the run. A `nothing` never overwrites an earlier result. */
  private async landNow(runId: string, policy: NonNullable<ActiveRun['autoLand']>): Promise<LandResult> {
    const canLand = this.landingFence(runId);
    const run = this.store.getRun(runId);
    this.store.appendEvent(runId, {
      type: 'note',
      message: `auto-land — committing, rebasing${policy.checks.length ? ', running required checks' : ''} and pushing`,
    });
    const env = { ...process.env, ...this.agentEnv(runId, true, { routine: false }) };
    const outcome = await landInPlace(this.repoRoot, {
      // From the staged change itself: the title names the first request and goes stale.
      describe: async (staged) => {
        const written = await generateCommitMessage(this.repoRoot, staged, this.latestRequest(runId));
        if (written.subject === undefined && staged.files.length > 0) {
          this.store.appendEvent(runId, {
            type: 'note',
            message: `commit message named from the files — ${this.store.redactRunText(runId, written.reason)}`,
          });
        }
        return written.subject;
      },
      baseBranch: policy.baseBranch,
      since: run?.baseBranch,
      checks: policy.checks,
      env,
    });
    if (!canLand()) return outcome;
    const at = new Date().toISOString();
    if (outcome.result === 'landed') {
      this.store.updateRun(runId, {
        landing: { status: 'landed', at, branch: outcome.branch, sha: outcome.sha, pushed: outcome.pushed, files: outcome.files },
      });
      this.store.appendEvent(runId, {
        type: 'note',
        message: `landed ${outcome.sha.slice(0, 8)} on ${outcome.branch}${outcome.pushed ? ' and pushed' : ' (no upstream — committed locally)'}: ${outcome.files.length} file${outcome.files.length === 1 ? '' : 's'}`,
      });
    } else if (outcome.result === 'nothing') {
      if (!run?.landing) this.store.updateRun(runId, { landing: { status: 'nothing', at } });
      this.store.appendEvent(runId, { type: 'note', message: 'auto-land — nothing to land' });
    } else {
      this.store.updateRun(runId, { landing: { status: 'failed', at, stage: outcome.stage, error: this.store.redactRunText(runId, outcome.error) } });
    }
    return outcome;
  }

  /**
   * `CEZ:DONE` on an auto-land run. An autonomous run lands before its session closes; an
   * interactive one parks for review instead, and the user's Finish lands it (`finish`). True
   * when it took the turn over. Both turn-end handlers call it.
   */
  private landOnDone(runId: string, state: ActiveRun, stepId: string | undefined, close: () => void): boolean {
    if (!state.autoLand || state.cancelled) return false;
    if (state.autonomous) return this.landWithAgent(runId, state, stepId, close) !== undefined;
    void hasUnlanded(this.repoRoot).then((pending) => {
      if (state.cancelled || this.active.get(runId) !== state) return;
      if (!pending) {
        close();
        return;
      }
      this.parkForReview(runId, state, stepId);
    });
    return true;
  }

  /** The waiting park of an interactive auto-land run with changes: the session and the
   *  working-tree lease stay, so the user can review, send corrections, or Finish to land. */
  private parkForReview(runId: string, state: ActiveRun, stepId: string | undefined): void {
    this.store.updateRun(runId, { status: 'waiting', activity: undefined, reviewParked: true });
    if (stepId) this.store.updateStep(runId, stepId, { status: 'waiting' });
    this.leaveMonitoring(runId);
    this.clearMonitoringWakeTimer(state, runId);
    this.store.appendEvent(runId, {
      type: 'note',
      stepId,
      message: `changes ready for review — check Changes, reply with corrections, or Commit to ${state.autoLand?.baseLabel ?? 'the base branch'} (or Finish) to land them`,
    });
    this.waiting.add(runId);
    this.armIdleTimer(runId, state);
    this.releaseSlot();
  }

  /** Land with the session still open, so a failure goes back to the agent to fix. The promise
   *  of the landing, shared while one is in flight; undefined when the run has no landing policy. */
  private landWithAgent(
    runId: string,
    state: ActiveRun,
    stepId: string | undefined,
    close: () => void,
  ): Promise<LandResult> | undefined {
    const policy = state.autoLand;
    if (!policy || state.cancelled) return undefined;
    if (policy.inFlight) return policy.inFlight;
    policy.inFlight = this.landNow(runId, policy)
      .catch((err: unknown): LandResult => ({ result: 'failed', stage: 'commit', error: err instanceof Error ? err.message : String(err) }))
      .then((outcome) => {
        policy.inFlight = undefined;
        if (state.cancelled || this.active.get(runId) !== state) return outcome;
        if (outcome.result !== 'failed') {
          close();
          return outcome;
        }
        policy.attempts += 1;
        if (policy.attempts >= MAX_LAND_ATTEMPTS) {
          this.store.appendEvent(runId, {
            type: 'note',
            stepId,
            message: `auto-land failed ${policy.attempts} times (${outcome.stage}) — not landed; fix it and Commit again`,
          });
          close();
          return outcome;
        }
        if (!this.deliverMessage(runId, [{ type: 'text', text: this.store.redactRunText(runId, landFailurePrompt(outcome)) }], false)) {
          close();
          return outcome;
        }
        this.store.appendEvent(runId, {
          type: 'note',
          stepId,
          message: `auto-land failed at ${outcome.stage} — sent back to the agent (${policy.attempts}/${MAX_LAND_ATTEMPTS})`,
        });
        return outcome;
      });
    return policy.inFlight;
  }

  /**
   * The header's Commit step on an in-place task (spec 2026-10-20-trunk-based-projects), in any
   * state: with the session open it lands like Finish; with it closed it lands directly, and a
   * failure reopens the task with the error so the agent fixes it. Never throws.
   */
  async land(runId: string): Promise<LandAnswer> {
    const canLand = this.landingFence(runId);
    const superseded: LandAnswer = { outcome: 'busy', message: 'the task changed while landing — use its current state' };
    const run = this.store.getRun(runId);
    if (!run || run.worktree !== false || run.readOnly) {
      return { outcome: 'unavailable', message: 'only a task that works in the checkout can commit to the base branch' };
    }
    const policy = await this.landingPolicy(run, await loadConfig(this.repoRoot));
    if (!canLand()) return superseded;
    if (!policy) return { outcome: 'unavailable', message: 'auto-land is not enabled for this project' };
    const base = policy.baseBranch ?? (await getRepoInfo(this.repoRoot))?.branch ?? 'the base branch';
    if (!canLand()) return superseded;
    const state = this.active.get(runId);
    if (state?.session?.open && run.status === 'waiting') {
      if (state.repoRootParked) {
        return { outcome: 'busy', message: 'this task lent the checkout to another task while it waits — commit once it resumes' };
      }
      this.clearIdleTimer(state);
      state.idleClosed = undefined;
      if (state.askPark === 'waiting') state.askPark = 'abandoned';
      const landing = this.landWithAgent(runId, state, state.currentStepId, () => {
        state.finishRequested = true;
        state.session?.end();
      });
      if (!landing) return { outcome: 'busy', message: 'the task is stopping — try again in a moment' };
      return landAnswer(await landing, base, true);
    }
    if (state || this.isActive(runId)) {
      return { outcome: 'busy', message: 'the agent is still working — commit once its turn ends' };
    }
    if (this.repoRootBusy > 0) {
      return { outcome: 'busy', message: 'another task is working in the checkout — commit once it is done' };
    }
    // Hold the tree while landing, so a task queued behind cannot edit the checkout mid-rebase.
    const lease = this.chainRepoRoot();
    let outcome: LandResult;
    try {
      const pending = await hasUnlanded(this.repoRoot);
      if (!canLand()) return superseded;
      if (!pending) return { outcome: 'nothing', message: 'nothing to commit' };
      outcome = await this.landNow(runId, policy);
    } finally {
      lease.release();
    }
    if (!canLand()) return superseded;
    if (outcome.result === 'failed') {
      // Help rather than refuse: the session is gone, so reopen the task with the error.
      const reopened = this.continueRun(runId, { text: landFailurePrompt(outcome) });
      return reopened.ok
        ? { outcome: 'failed', message: `${outcome.stage} failed — sent back to the agent to fix` }
        : { outcome: 'failed', message: `${outcome.stage} failed: ${this.store.redactRunText(runId, outcome.error).split('\n')[0]}` };
    }
    if (run.status !== 'done') {
      this.store.updateRun(runId, { status: 'done', completionReason: 'accepted', error: undefined });
      this.store.appendEvent(runId, { type: 'lifecycle', message: 'changes landed' });
    }
    return landAnswer(outcome, base, false);
  }

  /** Accept an in-place run resting at `review`: land it when the project auto-lands, else the
   *  ordinary accept. */
  private async finishReview(runId: string): Promise<void> {
    const canLand = this.landingFence(runId);
    const run = this.store.getRun(runId);
    if (run?.status !== 'review' || !canLand()) return;
    const policy = await this.landingPolicy(run, await loadConfig(this.repoRoot));
    if (!canLand()) return;
    if (!policy) {
      this.store.updateRun(runId, { status: 'done', completionReason: 'accepted' });
      this.store.appendEvent(runId, { type: 'lifecycle', message: 'review accepted — finished without a PR' });
      return;
    }
    if (this.repoRootBusy > 0) {
      this.store.appendEvent(runId, {
        type: 'note',
        message: 'not landed — another task is working in the checkout; Finish again once it is done',
      });
      return;
    }
    const lease = this.chainRepoRoot();
    let outcome: LandResult;
    try {
      outcome = await this.landNow(runId, policy);
    } finally {
      lease.release();
    }
    if (!canLand()) return;
    if (outcome.result === 'failed') {
      this.store.appendEvent(runId, {
        type: 'note',
        message: `not landed — ${outcome.stage} failed: ${this.store.redactRunText(runId, outcome.error).split('\n')[0]}. Continue the task to fix it, then Finish again.`,
      });
      return;
    }
    this.store.updateRun(runId, { status: 'done', completionReason: 'accepted' });
    this.store.appendEvent(runId, { type: 'lifecycle', message: 'review accepted — changes landed' });
  }

  /**
   * The settle-time half of auto-land: a run that ends without a `CEZ:DONE` landing (Finish, an
   * idle close) still lands what it left, and a landing that never succeeded fails the run rather
   * than wearing a success badge. Answers the failure message, or undefined.
   */
  private async landBeforeSettle(runId: string): Promise<string | 'review' | undefined> {
    const canLand = this.landingFence(runId);
    const run = this.store.getRun(runId);
    if (!run || run.worktree !== false || run.readOnly) return undefined;
    const policy = await this.landingPolicy(run, await loadConfig(this.repoRoot));
    if (!canLand() || !policy || !(await hasUnlanded(this.repoRoot)) || !canLand()) return undefined;
    // Only an autonomous run or the user's Finish may land; anything else rests at review.
    const state = this.active.get(runId);
    if (run.autonomous !== true && state?.finishRequested !== true) return 'review';
    // Land only while holding the tree: this run's own lease, else a fresh one (restart recovery).
    const holdsTree = Boolean(state?.releaseRepoRoot) && !state?.repoRootParked;
    if (!holdsTree && this.repoRootBusy > 0) return 'review';
    const lease = holdsTree ? undefined : this.chainRepoRoot();
    let outcome: LandResult;
    try {
      outcome = await this.landNow(runId, policy);
    } finally {
      lease?.release();
    }
    return outcome.result === 'failed'
      ? `auto-land failed (${outcome.stage}): ${this.store.redactRunText(runId, outcome.error).split('\n')[0]}`
      : undefined;
  }

  /** Whether settling this run now would park it at the review gate (#489). */
  private async reviewGateApplies(runId: string): Promise<boolean> {
    const run = this.store.getRun(runId);
    if (!run?.worktreePath || !existsSync(run.worktreePath)) return false;
    const diff = await worktreeDiff(run.worktreePath, run.baseBranch ?? 'HEAD');
    const hasDiff = diffHasChanges(diff);
    // Stage-only contract (spec 2026-07-23-harness-orchestration): a harness run's staged diff
    // ALWAYS parks at the review gate — the publish checklist is literally this surface —
    // regardless of the global gate toggle and of autonomy.
    if (run.harness) return hasDiff;
    // An impact run's diff is empty by construction; its report is what the gate reviews (Q11).
    const reviewable = hasDiff || assessedWithoutChanges(run, diff);
    const config = await loadConfig(this.repoRoot);
    return reviewable && reviewGateEnabled(config) && run.autonomous !== true;
  }

  /**
   * Whether an idle-closed session settles through the inactivity fallback
   * below. Work that would park at the review gate keeps settling there:
   * `review` is already the needs-you state, never a success badge, and it is
   * the only place the diff and the draft-PR action live.
   */
  private async idleClosedFails(runId: string, state: ActiveRun): Promise<boolean> {
    if (state.idleClosed !== true) return false;
    const reviewGate = await this.reviewGateApplies(runId);
    // A Finish may land during that git await and clear the inactivity evidence (6a3cecee).
    return state.idleClosed === true && !reviewGate;
  }

  /**
   * Whether an idle close leaves the run parked as it was (spec 2026-11-04-idle-closed-attention-state
   * § Revision): housekeeping, not a state change. A dispatched child still settles, because its
   * parent waits for a report that only a settled child sends.
   */
  private idleParks(runId: string, state: ActiveRun): boolean {
    // A stall park stays a park even on a child: settling would report a failure (`parkStalled`).
    return state.idleClosed === true && !state.cancelled
      && (state.stallParked === true || this.store.getRun(runId)?.dispatch?.parentRunId === undefined);
  }

  /** The record keeps its status, steps and question; only the "no process" fact is stamped. A
   *  park that waits on nobody and cannot rest (read-only, PR ended) settles at once. */
  private parkIdleClosed(runId: string, at: string): void {
    this.store.updateRun(runId, { idleClosedAt: at });
    this.settleQuietWait(runId, true);
  }

  /**
   * Settle an idle park `done` when `quietWaitSettle` says it waits on nobody: every exit of a
   * no-process wait that is not a user action (spec 2026-11-04 § Revision 2026-12-18). The steps,
   * events and session stay, so a message reopens it as Continue does. `owned`: the caller is the
   * session's own turn end, still registered as active.
   */
  private settleQuietWait(runId: string, owned = false): boolean {
    const run = this.store.getRun(runId);
    if (!run || (!owned && (this.active.has(runId) || this.starting.has(runId) || this.lifecycle.isBlocked(runId)))) return false;
    // A parent still waits on its children's reports, even when nobody else is waiting on it.
    if (this.hasInFlightChildren(runId)) return false;
    const reason = quietWaitSettle(run, Date.now());
    if (!reason) return false;
    const at = new Date().toISOString();
    for (const step of run.steps) {
      if (step.status === 'waiting' || step.status === 'running') this.store.updateStep(runId, step.id, { status: 'done', finishedAt: at });
    }
    this.store.updateRun(runId, { status: 'done', completionReason: 'completed', finishedAt: at, currentStepId: undefined, quietSettledAt: at });
    this.store.appendEvent(runId, { type: 'lifecycle', message: QUIET_WAIT_NOTES[reason] });
    this.waiting.delete(runId);
    return true;
  }

  /** Settle every idle park that waits on nobody; at boot, on the retention cadence and when a PR ends. */
  settleQuietWaits(): number {
    if (this.disposed || trialMode()) return 0;
    let settled = 0;
    for (const run of this.store.listRuns()) {
      if (isIdleParked(run) && this.settleQuietWait(run.id)) settled += 1;
    }
    return settled;
  }

  /**
   * Inactivity is bounded local evidence that the last turn did not explicitly
   * settle the task. DONE/ASK/MONITORING branches run first; this conservative
   * fallback keeps an ordinary unfinished wait from wearing a success badge
   * while preserving the existing Continue path.
   */
  private inactivityFailureMessage(): string {
    return 'the session closed after inactivity before the task declared completion — continue to resume it';
  }

  /**
   * Persist every attachment a user message carries — images and files alike (#950) — into the
   * run's own attachment folder, in the order they were attached. The returned paths are what the
   * agent is told about; the caller decides which of them also ride along as viewable blocks.
   *
   * A named attachment is additionally filed in the per-project attachment library (#929). This is the
   * only caller that does so, which is what keeps the library to user uploads: `persistAttachment`
   * is also how the agent's own tool screenshots land, and a folder of those would be a log, not
   * a library.
   */
  private persistPastedAttachments(
    runId: string,
    content: readonly PastedContent[],
    imageLibraryWrites?: Array<() => void>,
  ): PersistedAttachment[] {
    return content
      .map((b) =>
        b.type === 'image'
          ? this.fileInAttachmentLibrary(
              this.persistAttachment(runId, b.source.media_type, b.source.data, 'pasted'), imageLibraryNames.get(b), imageLibraryWrites,
            )
          : b.type === 'file'
            ? this.fileInAttachmentLibrary(
                this.persistAttachment(runId, b.mediaType, b.data, 'pasted', storedAttachmentExtension(b.mediaType, b.name)),
                b.name,
              )
            : null,
      )
      .filter((saved): saved is PersistedAttachment => saved !== null);
  }

  /**
   * Copy a just-persisted file into the per-project attachment library (#929), under the name the
   * user knows it by.
   *
   * The bytes are re-read from the run folder rather than decoded again from the message: the two
   * copies are then byte-identical by construction, which is what the library's content dedupe
   * compares on. A file that arrived without a usable name is left out — the library exists to be
   * browsable by name, and `pasted-3.md` is exactly what it is an answer to.
   */
  private fileInAttachmentLibrary(
    saved: PersistedAttachment | null,
    name: string | undefined,
    deferredWrites?: Array<() => void>,
  ): PersistedAttachment | null {
    if (!saved || !name) return saved;
    if (deferredWrites) {
      deferredWrites.push(() => this.fileInAttachmentLibrary(saved, name));
      return saved;
    }
    try {
      copyToAttachmentLibrary(this.dataDir, name, readFileSync(saved.path));
    } catch {
      // Best-effort by contract: the run folder already holds the file the agent was promised.
    }
    return saved;
  }

  /**
   * This project's attachment library when it exists on disk, for the two questions that need it:
   * which directories a spawned agent may reach (`agentDirectories`) and whether a message's note
   * has a library to point at. `undefined` for a project where nothing has ever been filed — there
   * is no folder to grant and nothing to name.
   */
  private grantableAttachmentLibrary(): string | undefined {
    const dir = attachmentLibraryDir(this.dataDir);
    return existsSync(dir) ? dir : undefined;
  }

  /**
   * A session's filesystem grants are fixed when it starts, but the first named follow-up may
   * create the library only after that session is already live (#987). Prepare the directory at
   * both session construction sites so a later message can use the grant. Best effort: a
   * read-only data directory simply leaves the library unavailable; the run-folder attachment
   * remains the source of truth.
   */
  private prepareAttachmentLibrary(): string | undefined {
    const dir = attachmentLibraryDir(this.dataDir);
    try {
      mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      return undefined;
    }
  }

  /**
   * The attachment library to name in a message's note, or `undefined` when there is nothing to
   * point at yet — no attachment on this message, or a project where nothing has ever been filed.
   *
   * The name metadata is intentionally not serialized into PersistedAttachment. The
   * directory hint therefore depends on persisted attachments and library existence.
   */
  private attachmentLibraryHint(
    attachments: PersistedAttachment[],
    grantedDir?: string,
  ): string | undefined {
    if (!attachments.length) return undefined;
    const dir = this.usableAttachmentLibrary(grantedDir);
    if (!dir) return undefined;
    try {
      return readdirSync(dir).length ? dir : undefined;
    } catch {
      return undefined;
    }
  }

  /** A library path that can be inspected, for truthful prompt hints only. */
  private usableAttachmentLibrary(grantedDir: string | undefined): string | undefined {
    const dir = grantedDir;
    if (!dir) return undefined;
    try {
      readdirSync(dir);
      return dir;
    } catch {
      return undefined;
    }
  }

  /**
   * Agent screenshot (an image block inside a tool result) or a user attachment —
   * a pasted screenshot, or since #950 a PDF/TXT/MD file: the base64 data never
   * enters the NDJSON event log — it lands as a file under
   * `.ai/cezar/runs/<id>-images/` and the transcript event carries only the name +
   * serving URL. `namePrefix` distinguishes the two origins on disk
   * (`screenshot-<n>.<ext>` for agent tool screenshots, `pasted-<n>.<ext>` for user
   * attachments, #357) and the absolute `path` lets the agent operate on the file
   * directly (save/attach/upload) — for a non-image attachment that path is the ONLY
   * way it ever reaches the agent.
   * Best effort: on failure the attachment is dropped, the transcript still
   * shows the tool result's `[screenshot]` placeholder (or the image count).
   */
  private persistAttachment(
    runId: string,
    mediaType: string,
    data: string,
    namePrefix: string = 'screenshot',
    ext: string = attachmentExtension(mediaType),
  ): PersistedAttachment | null {
    try {
      // One mapping, shared with the wire (`packages/contract`): an image keeps the extension it
      // always had, a file gets `pdf`/`txt`/`md` (a binary one its own, `storedAttachmentExtension`),
      // and all share the `pasted-<n>` numbering space below so a `pasted-3.md` can never collide
      // with a `pasted-3.png`.
      const dir = join(this.dataDir, 'runs', `${runId}-images`);
      mkdirSync(dir, { recursive: true });
      // Seed from the highest numeric suffix already on disk, NOT the file count:
      // `screenshot-*` and `pasted-*` share one numbering space, so counting would
      // re-issue a live number after any deletion. Only matters on the first write
      // of a process (restart case) — afterwards the map is authoritative.
      let seq = this.queuedImageSeq.get(runId);
      if (seq === undefined) seq = highestImageSeq(dir);
      // `persistAttachment` is fully synchronous, so two pastes cannot interleave between
      // the read of the counter and the write. The exclusive-create flag is the
      // belt-and-braces guard for a stale seed: it degrades to a renamed file rather
      // than a silent overwrite.
      for (let attempt = 0; attempt < 100; attempt += 1) {
        seq += 1;
        const name = `${namePrefix}-${seq}.${ext}`;
        const path = join(dir, name);
        try {
          writeFileSync(path, Buffer.from(data, 'base64'), { flag: 'wx' });
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
          throw err;
        }
        this.queuedImageSeq.set(runId, seq);
        // Versioned, because that is the only surface served now. The cockpit still upgrades
        // the unversioned URLs sitting in OLD transcripts when it renders them
        // (`resolveApiUrl`), but a URL minted today must be fetchable as written.
        return { name, url: `/api/v1/runs/${runId}/images/${name}`, path };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Autonomous mode (#autonomous): a turn ended with the session still open. Instead of handing
   * the ball back to the user, nudge the agent to keep going. Returns `true` when the nudge was
   * actually sent — the caller must then NOT park the run (no `waiting` status, no idle timer,
   * the `maxParallel` slot stays held), because the session is working again.
   *
   * ONE helper for BOTH turn-end handlers — `runAgentStep` (the run's first session) and
   * `runContinuation` (a resumed one). They are near-identical by construction, and a lifecycle
   * change applied to only one of them ships half a fix (#811; AGENTS.md § "Changing a mechanism
   * that already works"). The nudge lived in `runContinuation` alone and was unreachable there
   * too, because that site's `ActiveRun` never carried `autonomous`.
   *
   * Every exit of a nudged run — the loop is bounded, it is not a new dead end:
   *  - the NEXT turn-end: `CEZ:DONE` closes the session and the run settles (`done`, or `review`
   *    for a non-autonomous run with changes); a plain turn nudges again; `CEZ:ASK` and
   *    `CEZ:MONITORING` are OVERRIDDEN while budget remains (the nudge deliberately wins over
   *    both) and take effect on the first turn after the cap;
   *  - the cap: at `MAX_AUTO_CONTINUES` this returns `false` and the turn parks exactly as a
   *    non-autonomous one does today — `waiting` (or `monitoring`), idle timer armed, slot freed;
   *  - `cancel` (`state.cancelled`) and the memory-limit pause (which clears `state.autonomous`,
   *    see `enforceMemoryLimit`) each stop it before the next nudge;
   *  - the session ending for any reason (agent exit, crash, `finish`, idle timeout) leaves
   *    through the normal exit path — `sendMessage` on a closed session returns false, so a dead
   *    session parks rather than silently looping;
   *  - a NATIVE `ask.requested` (Claude's AskUser, Codex's `requestUserInput` bridge — #473,
   *    #565) still parks the run at `waiting` MID-turn through `handleRunnerUiEvent`, which
   *    carries no autonomous guard. That is the one exit the nudge does not currently cover:
   *    the portable `CEZ:ASK` marker is a turn-end signal this helper can outrank, a native ask
   *    is not. Named here so the gap is recorded where someone reasoning about autonomous
   *    liveness will look for it.
   */
  /** How many of this run's children are queued or running — what it SUPERVISES (A15). */
  private supervisedChildCount(runId: string): number {
    return progressingChildren(this.store.listRuns(), runId).length;
  }

  /** Whether one more nudge or re-prompt fits the ceiling that applies right now (A15). */
  private hasContinueBudget(state: ActiveRun, supervising: boolean): boolean {
    return supervising
      ? (state.supervisedContinues ?? 0) < MAX_SUPERVISED_CONTINUES
      : (state.autoContinues ?? 0) < MAX_AUTO_CONTINUES;
  }

  /** Spends one continue from the ceiling that applies and returns its position for the note.
   *  A supervised turn says so, so the frozen unattended counter is never mistaken for a stall. */
  private spendContinue(state: ActiveRun, supervising: boolean): string {
    if (!supervising) {
      state.autoContinues = (state.autoContinues ?? 0) + 1;
      return `${state.autoContinues}/${MAX_AUTO_CONTINUES}`;
    }
    state.supervisedContinues = (state.supervisedContinues ?? 0) + 1;
    return `supervising subtasks ${state.supervisedContinues}/${MAX_SUPERVISED_CONTINUES}; unattended budget held at ${state.autoContinues ?? 0}/${MAX_AUTO_CONTINUES}`;
  }

  private tryAutonomousNudge(
    runId: string,
    state: ActiveRun,
    stepId: string,
    ask: AskRequest | null,
    dispatchTurn: DispatchTurnResult,
  ): boolean {
    if (!state.autonomous) return false;
    // Three dispatch exceptions (spec 2026-09-10-dispatch), each closing a hole the nudge would
    // otherwise punch through the feature's guarantees — and living HERE, in the one helper both
    // turn-end handlers call, so neither site can drift from the other:
    //  - a turn that SPAWNED is waiting on its children; nudging it would keep the commander
    //    working while holding the slot its children need;
    //  - the Guard: an autonomous dispatched run must not answer its own `CEZ:ASK` — that is the
    //    whole point of asking before something irreversible. A NON-dispatch autonomous run keeps
    //    the override below, pinned by its own test;
    //  - the budget brake (Q6 ii): a run that has spent its ceiling stops spending.
    if (dispatchTurn.dispatched || dispatchTurn.overBudget) return false;
    if (dispatchTurn.hasDispatch && ask) return false;
    // Supervision (spec 2026-09-10-dispatch, A15): a run whose children are queued or running
    // is blocked on its subtasks, not spinning, so its turns spend `MAX_SUPERVISED_CONTINUES`
    // — a wider ceiling, reset by every child report — instead of the unattended 40. A `waiting`
    // child does not count: it is parked on a human and would hold the widening open forever.
    const supervising = this.supervisedChildCount(runId) > 0;
    if (!this.hasContinueBudget(state, supervising)) {
      if (supervising && state.supervisedContinues === MAX_SUPERVISED_CONTINUES) {
        this.store.appendEvent(runId, {
          type: 'note',
          stepId,
          message: `autonomous — ${MAX_SUPERVISED_CONTINUES} supervised turns without a subtask report, so the run parks instead of continuing`,
        });
      }
      return false;
    }
    if (state.cancelled) return false;
    // Empty-turn breaker (A16): a turn with no text and no tool calls is a stuck agent answering
    // the nudge with an instantly-ending turn. Nudging it again spins the loop at full speed, and
    // every iteration pays the turn-end git/diff/namer/SSE work — the shape that wedged a host
    // on tens of thousands of empty turns. Park after MAX_CONSECUTIVE_EMPTY_TURNS instead. The
    // streak is kept by the turn-end sites; this only reads it. Applies while supervising too.
    if ((state.emptyTurnStreak ?? 0) >= MAX_CONSECUTIVE_EMPTY_TURNS) {
      this.store.appendEvent(runId, {
        type: 'note',
        stepId,
        message: `autonomous — ${MAX_CONSECUTIVE_EMPTY_TURNS} consecutive turns produced no output, so the run parks instead of continuing`,
      });
      return false;
    }
    // A question repeated verbatim after a nudge is not a preference the agent can settle on
    // its own — it is a blocker (the cockpit refused `cez task create`, a login is missing) that
    // the nudge would merely make it work around, at full cost. Keep this guard sticky across
    // clean turns; the consecutive bound below is the wording-independent guard that resets on
    // every clean turn, including DONE and MONITORING boundaries.
    const askKey = ask ? ask.questions.map((question) => question.question).join(' | ') : undefined;
    if (askKey !== undefined && askKey === state.lastOverriddenAsk) {
      this.store.appendEvent(runId, {
        type: 'note',
        stepId,
        message: `autonomous — the same question was asked again after a nudge, so the run parks on it instead of continuing: ${askKey}`,
      });
      return false;
    }
    const consecutiveAsks = state.consecutiveOverriddenAsks ?? 0;
    if (ask && consecutiveAsks >= MAX_CONSECUTIVE_OVERRIDDEN_ASKS) {
      this.store.appendEvent(runId, {
        type: 'note',
        stepId,
        message: `autonomous — ${MAX_CONSECUTIVE_OVERRIDDEN_ASKS} consecutive questions were overridden; the run now waits for your answer: ${askKey}`,
      });
      return false;
    }
    if (!state.session?.sendMessage([{ type: 'text', text: AUTONOMOUS_NUDGE }])) return false;
    this.store.appendEvent(runId, {
      type: 'note',
      stepId,
      message: `autonomous — continuing without pausing (${this.spendContinue(state, supervising)})`,
    });
    // The nudge deliberately outranks a valid `CEZ:ASK` while budget remains — but
    // `stripAskMarkers` has already removed the question from the turn's visible text, and
    // `resolveAskTurn` only produces notes for a MALFORMED marker. Without this the question
    // an agent actually asked leaves no trace anywhere in the transcript, so whoever opens the
    // run after it parks at the cap cannot see that one was ever asked.
    if (ask) {
      state.lastOverriddenAsk = askKey;
      state.consecutiveOverriddenAsks = consecutiveAsks + 1;
      this.store.appendEvent(runId, {
        type: 'note',
        stepId,
        message: `autonomous — question overridden by the auto-continue nudge: ${askKey}`,
      });
    }
    return true;
  }

  /**
   * A turn ended on nothing but the backend compacting its own context (#955). Keep the run
   * WORKING and continue once on the same thread, instead of parking it under "Needs you".
   *
   * Compaction is internal session maintenance. It is not the agent saying anything, so it is
   * not evidence that the user owns the next action — but by the time `turn/completed` reaches
   * here it looks exactly like a turn that DID hand over, which is why a long Codex task that
   * crossed its context window was parked mid-work with nobody to answer it.
   *
   * The precedence this sits UNDER, and why each one wins (`BACKWARD_COMPATIBILITY.md` §8 —
   * an emitted marker means what it meant when the session started):
   *  - `CEZ:DONE` — already returned before this is reached, at both sites;
   *  - `CEZ:ASK` — the agent has a question on the user's screen; continuing would answer it
   *    for them;
   *  - `CEZ:MONITORING` — the agent said it is still working on its OWN downstream work, which
   *    is a park it chose, not one compaction imposed;
   *  - a turn that DISPATCHED — it waits on its children and owes them its slot;
   *  - the budget brake, cancellation, a closed session;
   *  - the autonomous nudge, which the callers try first: an autonomous run continues anyway,
   *    and two nudges for one turn would be two messages into one session.
   * Everything left is a MARKERLESS turn — the ordinary case #955 describes — and an ordinary
   * markerless turn with no compaction boundary is untouched: it still parks at `waiting`.
   *
   * ONE helper for BOTH turn-end handlers, for the reason AGENTS.md gives: they are
   * hand-duplicated, and a lifecycle change applied to one of them ships half a fix — here
   * that would mean a fresh run recovering while every Continue and every restart recovery
   * kept the bug.
   *
   * The exits, so this is not another state with no way out: the continued turn either
   * finishes (`CEZ:DONE`), parks (any marker, or a markerless boundary-free turn), fails, or
   * compacts again — and `MAX_COMPACTION_CONTINUES` consecutive compactions park the run with
   * a note. `sendMessage` answering false (a session that closed under us) parks it too.
   */
  private tryCompactionContinue(
    runId: string,
    state: ActiveRun,
    stepId: string,
    opts: { markerless: boolean; dispatchTurn: DispatchTurnResult },
  ): boolean {
    if (!opts.markerless) return false;
    if (opts.dispatchTurn.dispatched || opts.dispatchTurn.overBudget) return false;
    if (state.cancelled || !state.session?.open) return false;
    const attempts = state.compactionContinues ?? 0;
    if (attempts >= MAX_COMPACTION_CONTINUES) {
      // Once, on the turn the bound is reached — the run parks on every later boundary too,
      // and repeating the note each time would bury the transcript it is meant to explain.
      if (attempts === MAX_COMPACTION_CONTINUES) {
        state.compactionContinues = attempts + 1;
        this.store.appendEvent(runId, {
          type: 'note',
          stepId,
          tone: 'danger',
          message: `context compaction ended ${MAX_COMPACTION_CONTINUES} turns in a row with no progress in between — the run parks for you instead of continuing again`,
        });
      }
      return false;
    }
    if (!state.session.sendMessage([{ type: 'text', text: COMPACTION_CONTINUE_NUDGE }])) return false;
    state.compactionContinues = attempts + 1;
    this.store.appendEvent(runId, {
      type: 'note',
      stepId,
      message: `context was compacted mid-task — continuing on the same thread (${state.compactionContinues}/${MAX_COMPACTION_CONTINUES})`,
    });
    return true;
  }

  /**
   * Whether a manager follows this run right now, so its chat has no reader. Followed means the
   * server's probe says so (managers on, a follow on the run or its root); `startedByManager`
   * alone is not enough (an unfollowed task, `CEZ_MANAGERS=0`, a headless run). A dispatched
   * subtask answers to its parent task, never to the manager.
   */
  private isManagedRun(run: RunRecord): boolean {
    if (run.dispatch?.parentRunId !== undefined || isReadOnlyRun(run)) return false;
    try {
      return this.followedProbe?.(run.id) === true;
    } catch {
      return false;
    }
  }

  private isManagedRunId(runId: string): boolean {
    const run = this.store.getRun(runId);
    return run !== undefined && this.isManagedRun(run);
  }

  /** Server wiring: answers whether any manager follows the run (spec 2026-10-31-managers § Followed tasks). */
  setFollowedProbe(probe: ((runId: string) => boolean) | undefined): void {
    this.followedProbe = probe;
  }

  /**
   * A managed run's turn would park `waiting` on prose alone. Both turn-end handlers call this
   * after every marker, the autonomous nudge and the compaction continue had their say: the first
   * time it nudges the agent to finish or ask (`continued`), the second time it hands back a card
   * the caller parks on exactly like a `CEZ:ASK`, so the manager hears a question it can relay.
   *
   * Inert for a session that takes no messages (one-shot print mode, Cursor): its turn end is its
   * end, so it settles as before instead of parking on a card. The safety brakes (continue budget,
   * empty-turn breaker, supervised cap) skip the nudge and go straight to the card.
   */
  private settleUnmarkedTurn(runId: string, state: ActiveRun, stepId: string, lastText: string): { continued: boolean; ask: AskRequest | null } {
    const none = { continued: false, ask: null };
    const run = this.store.getRun(runId);
    const session = state.session;
    if (!run || !session?.open || state.cancelled || session.acceptsMessages === false || state.readOnly) return none;
    if (!this.isManagedRun(run) && !this.isRoutineRun(run)) return none;
    if (!state.unmarkedNudged) {
      state.unmarkedNudged = true;
      const supervising = this.supervisedChildCount(runId) > 0;
      const braked = !this.hasContinueBudget(state, supervising) || (state.emptyTurnStreak ?? 0) >= MAX_CONSECUTIVE_EMPTY_TURNS;
      if (!braked) {
        // A session that refuses the nudge cannot take the card's answer either.
        if (!session.sendMessage([{ type: 'text', text: UNMARKED_TURN_NUDGE }])) return none;
        this.store.appendEvent(runId, {
          type: 'note',
          stepId,
          message: `turn ended without finishing or asking — asked the agent to finish, raise a question card, or keep working (${this.spendContinue(state, supervising)})`,
        });
        return { continued: true, ask: null };
      }
    }
    this.store.appendEvent(runId, { type: 'note', stepId, message: 'turn ended without finishing or asking — raised a question for the manager instead of waiting in the chat' });
    return { continued: false, ask: unmarkedTurnAsk(unmarkedExcerpt(lastText)) };
  }

  /**
   * A run a routine launched, answering to no parent task: nobody reads its chat, so its waits go to
   * the routine's manager (the report or goal link, else the workspace connected to the project) as
   * a card. With no manager at all the card still shows it as a question rather than a bare wait.
   */
  private isRoutineRun(run: RunRecord): boolean {
    return automationIdOf(run) !== undefined && run.dispatch?.parentRunId === undefined && !isReadOnlyRun(run);
  }

  /**
   * Tasks parked on prose before this rule existed (or before a manager followed them): each managed
   * one gets the same question card a live unmarked turn would, so its manager hears a question it
   * can relay and the answer resumes it. Idempotent: a wait with a card is no longer unmarked.
   */
  surfaceUnmarkedWaits(only?: string): number {
    if (this.disposed || trialMode()) return 0;
    let raised = 0;
    const runs = only === undefined ? this.store.listRuns() : [this.store.getRun(only)].filter((run): run is RunRecord => run !== undefined);
    for (const run of runs) {
      if (!isUnmarkedWait(run) || (!this.isManagedRun(run) && !this.isRoutineRun(run))) continue;
      const state = this.active.get(run.id);
      const live = state?.session?.open === true && state.session.acceptsMessages !== false && !state.cancelled;
      // Only a wait an answer can reach: a live session, or an idle park a message reopens.
      if (!live && !(isIdleParked(run) && !this.active.has(run.id))) continue;
      const ask = unmarkedTurnAsk(unmarkedExcerpt(finalAssistantText(this.dataDir, run.id) ?? ''));
      const stepId = live ? state?.currentStepId : undefined;
      const sink: UiEventSink = live && stepId ? this.makeUiSink(run.id, stepId) : new UiEventSink({
        persist: (event) => this.store.appendEvent(run.id, event),
        emitLive: (event) => this.store.emitEphemeral(run.id, event),
      });
      const attentionRequest = this.recordAsk(run.id, sink, ask);
      if (live) state!.askPark = 'waiting';
      this.store.updateRun(run.id, { attentionRequest, ...(live ? { askParked: true } : {}) });
      this.store.appendEvent(run.id, { type: 'note', message: 'waiting without a question — raised one for the manager' });
      raised += 1;
    }
    return raised;
  }

  private armIdleTimer(runId: string, state: ActiveRun): void {
    this.clearIdleTimer(state);
    const timeoutMinutes = this.semaphore.idleTimeoutMinutes();
    if (timeoutMinutes === null || timeoutMinutes === 0) return;
    // A followed task reports its park to its manager and is off: its process goes soon after, and a
    // message or Continue reopens it. An unfollowed park is the user's, and a dispatched child's parent
    // waits on it: both keep the full timeout.
    const parked = this.store.getRun(runId);
    const child = parked?.dispatch?.parentRunId !== undefined;
    // A review park keeps its session (`parkForReview`), and a budget or Guard stop is the user's.
    const reports = parked !== undefined && this.isManagedRun(parked) && parked.reviewParked !== true
      && parked.dispatch?.overBudget !== true && parked.dispatch?.pendingAsk === undefined;
    const timeoutMs = reports ? Math.min(timeoutMinutes * 60_000, PARK_CLOSE_MS) : timeoutMinutes * 60_000;
    state.idleTimer = setTimeout(() => {
      if (state.session?.open && !state.cancelled) {
        if (state.skillMessageDelivery) {
          this.armIdleTimer(runId, state);
          return;
        }
        state.idleClosed = true;
        // No transcript notice: the thread ends on its last real message (idle park). A child's
        // settle still records why it stopped.
        if (child) {
          this.store.appendEvent(runId, {
            type: 'lifecycle',
            message: `session closed after ${Math.round(timeoutMs / 60_000)}m of inactivity`,
          });
        }
        state.session.end();
      }
    }, timeoutMs);
    state.idleTimer.unref?.();
  }

  private clearIdleTimer(state: ActiveRun): void {
    if (state.idleTimer) {
      clearTimeout(state.idleTimer);
      state.idleTimer = undefined;
    }
  }

  private reconcileMonitoringWakeTimers(): void {
    for (const runId of this.monitoring) {
      const state = this.active.get(runId);
      if (state) this.armMonitoringWakeTimer(runId, state);
    }
  }

  private armMonitoringWakeTimer(runId: string, state: ActiveRun): void {
    const minutes = this.semaphore.monitoringWakeIntervalMinutes();
    if (minutes === null) {
      this.clearMonitoringWakeTimer(state, runId);
      // Reconcile can be reached on any pump, so arm only a park that has none — a pump must not
      // push the liveness deadline out from under an already-bounded park.
      if (!state.monitoringLivenessTimer) this.armMonitoringLivenessTimer(runId, state);
      return;
    }
    // A PR check is deciding this tick; it re-arms (or wakes) itself when gh answers.
    if (state.monitoringPrWatch?.check) return;
    if ((state.monitoringWakeups ?? 0) >= MAX_AUTO_CONTINUES) {
      this.clearMonitoringWakeTimer(state, runId);
      this.monitoringWakeCapReached(runId, state);
      return;
    }
    // Below the cap an interval IS the exit, so a configured run must not also carry the liveness
    // bound; see `armMonitoringLivenessTimer` for why the two cannot coexist.
    this.clearMonitoringLivenessTimer(state);
    if (state.monitoringWakeTimer && state.monitoringWakeIntervalMinutes === minutes) return;
    this.clearMonitoringWakeTimer(state, runId);
    state.monitoringWakeIntervalMinutes = minutes;
    if (!state.monitoringPrWatch) state.monitoringPrWatch = this.startMonitoringPrWatch(runId);
    this.store.updateRun(runId, { monitoringWakeCapReached: undefined });
    const deadline = Date.now() + minutes * 60_000;
    this.store.updateRun(runId, { monitoringWakeAt: new Date(deadline).toISOString() });
    state.monitoringWakeTimer = setTimeout(() => {
      state.monitoringWakeTimer = undefined;
      this.store.updateRun(runId, { monitoringWakeAt: undefined });
      if (!this.monitoring.has(runId) || !state.session?.open || state.cancelled) return;
      // Supervision (spec 2026-09-10-dispatch, A15), the wake-timer twin of the nudge rule: a
      // commander parked on queued or running children is woken by their settle reports
      // (`reportSettledChildToParent` delivers into the session), so a timed re-check has nothing
      // to find — it only burns a turn and one of the 40 wake-ups. Re-arm without
      // waking or counting, so the timer itself stays an exit: the first fire after no child is
      // progressing wakes the run as before — when the last one is cancelled alone (no report),
      // or parks `waiting` on a human (it will not settle on its own, so the commander must be
      // able to notice it). A settled child's report and a user message still wake it at once.
      if (this.supervisedChildCount(runId) > 0) {
        if (!state.monitoringWakeDeferred) {
          state.monitoringWakeDeferred = true;
          this.store.appendEvent(runId, {
            type: 'note',
            message: 'automatic monitoring wake-ups paused while subtasks are running — their reports wake the run',
          });
        }
        this.armMonitoringWakeTimer(runId, state);
        // The re-armed timer is a fallback a report will pre-empt; do not advertise it (#1183).
        this.store.updateRun(runId, { monitoringWakeAt: undefined });
        return;
      }
      state.monitoringWakeDeferred = false;
      const watch = state.monitoringPrWatch;
      if (watch) {
        void this.checkMonitoredPr(runId, state, watch);
        return;
      }
      this.monitoringWake(runId, state);
    }, Math.max(0, deadline - Date.now()));
    state.monitoringWakeTimer.unref?.();
  }

  /** The wake-up turn itself: counted against the cap, then the nudge into the parked session. */
  private monitoringWake(runId: string, state: ActiveRun): void {
    const wakeups = state.monitoringWakeups ?? 0;
    if (wakeups >= MAX_AUTO_CONTINUES) {
      this.monitoringWakeCapReached(runId, state);
      return;
    }
    state.monitoringWakeups = wakeups + 1;
    this.store.appendEvent(runId, {
      type: 'note',
      message: `automatic monitoring wake-up (${state.monitoringWakeups}/${MAX_AUTO_CONTINUES})`,
    });
    this.deliverMessage(runId, [{ type: 'text', text: MONITORING_WAKE_NUDGE }], false);
  }

  /** A park on a run with a declared PR watches that PR's fingerprint (#2040), unless switched
   *  off or there is no interval to spend a check on. */
  private startMonitoringPrWatch(runId: string): MonitoringPrWatch | undefined {
    if (process.env.CEZ_MONITORING_PR_WATCH === '0') return undefined;
    const pr = this.store.getRun(runId)?.prNumber;
    if (pr === undefined) return undefined;
    return { pr, baseline: this.probeMonitoredPr(pr), quietChecks: 0 };
  }

  private probeMonitoredPr(pr: number): Promise<string | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), MONITORING_PR_PROBE_TIMEOUT_MS);
      timer.unref?.();
    });
    const probe = this.prWatchProbe(this.repoRoot, pr).catch(() => null);
    return Promise.race([probe, timeout]).finally(() => clearTimeout(timer));
  }

  /**
   * A due wake-up on a watched PR (#2040): an unchanged PR spends the tick without a model turn,
   * still counted against the cap so the park's wall-clock bound is today's. A change, a forge
   * that cannot answer, or `MONITORING_PR_QUIET_CHECKS` quiet ticks in a row wake as before.
   */
  private async checkMonitoredPr(runId: string, state: ActiveRun, watch: MonitoringPrWatch): Promise<void> {
    const check = {};
    watch.check = check;
    const [before, now] = await Promise.all([
      watch.baseline,
      this.probeMonitoredPr(watch.pr),
    ]);
    // A message, a cancel, a hand-off or a config change while gh answered owns the run now.
    if (watch.check !== check || state.monitoringPrWatch !== watch) return;
    watch.check = undefined;
    if (!this.monitoring.has(runId) || !state.session?.open || state.cancelled) return;
    if (before === null || now === null || before !== now || watch.quietChecks >= MONITORING_PR_QUIET_CHECKS) {
      this.monitoringWake(runId, state);
      return;
    }
    const wakeups = state.monitoringWakeups ?? 0;
    if (wakeups >= MAX_AUTO_CONTINUES) {
      this.monitoringWakeCapReached(runId, state);
      return;
    }
    state.monitoringWakeups = wakeups + 1;
    watch.quietChecks += 1;
    this.store.appendEvent(runId, {
      type: 'note',
      message: `automatic monitoring check (${state.monitoringWakeups}/${MAX_AUTO_CONTINUES}): PR #${watch.pr} unchanged — no model turn`,
    });
    this.armMonitoringWakeTimer(runId, state);
  }

  private clearMonitoringWakeTimer(state: ActiveRun, runId?: string): void {
    if (state.monitoringPrWatch) state.monitoringPrWatch.check = undefined;
    if (state.monitoringWakeTimer) clearTimeout(state.monitoringWakeTimer);
    state.monitoringWakeTimer = undefined;
    state.monitoringWakeIntervalMinutes = undefined;
    if (runId) this.store.updateRun(runId, { monitoringWakeAt: undefined });
  }

  /**
   * The wake-up cap is a lifetime budget: only a user message (`sendMessage`) refills it. At the
   * cap a run with a dispatched child still in flight stays parked for that child's report;
   * any other run is handed to the user. That stay must still be bounded: a child that settles
   * without delivering (cancelled from the queue) would otherwise leave the run with no timer.
   */
  private monitoringWakeCapReached(runId: string, state: ActiveRun): void {
    const awaitsChildren = this.hasInFlightChildren(runId);
    if (!this.store.getRun(runId)?.monitoringWakeCapReached) {
      this.store.updateRun(runId, { monitoringWakeCapReached: true });
      if (awaitsChildren) {
        this.store.appendEvent(runId, {
          type: 'note',
          message: `automatic monitoring wake-up cap reached (${MAX_AUTO_CONTINUES}); session remains parked for its dispatched tasks' reports`,
        });
      }
    }
    if (!awaitsChildren) {
      this.parkMonitorAsWaiting(
        runId,
        state,
        `automatic monitoring wake-up cap reached (${MAX_AUTO_CONTINUES}); parked for your reply`,
      );
      return;
    }
    // The cap spends the interval's exit, so the liveness bound returns as the last-resort
    // hand-off. Arm only when none is set, so a routine pump cannot push the deadline out.
    if (!state.monitoringLivenessTimer) this.armMonitoringLivenessTimer(runId, state, true);
  }

  private armMonitoringLivenessTimer(runId: string, state: ActiveRun, atCap = false): void {
    this.clearMonitoringLivenessTimer(state);
    state.monitoringLivenessAtCap = atCap;
    // With a wake interval configured, a wake-up turn re-parks and resets this timer, so at the
    // interval's maximum (60m) the two would fire together and the liveness hand-off would win —
    // disabling the configured re-checks. Liveness therefore bounds only a park-mode (null) run;
    // at the wake-up cap (`atCap`) those re-checks no longer fire, so it is an exit again.
    if (!atCap && this.semaphore.monitoringWakeIntervalMinutes() !== null) return;
    const timeoutMinutes = this.semaphore.idleTimeoutMinutes();
    const timeoutMs = timeoutMinutes === null || timeoutMinutes === 0
      ? MONITORING_LIVENESS_MS
      : 4 * timeoutMinutes * 60_000;
    state.monitoringLivenessTimer = setTimeout(() => {
      state.monitoringLivenessTimer = undefined;
      if (!this.monitoring.has(runId) || !state.session?.open || state.cancelled) return;
      if (this.hasInFlightChildren(runId)) {
        // A child still in flight outlives this window; carry the cap override into the re-arm, or
        // the interval guard above would leave the run with no timer at all.
        this.armMonitoringLivenessTimer(runId, state, state.monitoringLivenessAtCap === true);
        return;
      }
      this.parkMonitorAsWaiting(
        runId,
        state,
        `monitoring with no activity for ${Math.round(timeoutMs / 60_000)}m; parked for your reply`,
      );
    }, timeoutMs);
    state.monitoringLivenessTimer.unref?.();
  }

  private clearMonitoringLivenessTimer(state: ActiveRun): void {
    if (state.monitoringLivenessTimer) clearTimeout(state.monitoringLivenessTimer);
    state.monitoringLivenessTimer = undefined;
    state.monitoringLivenessAtCap = undefined;
  }

  private hasInFlightChildren(runId: string): boolean {
    return inFlightChildren(this.store.listRuns(), runId).length > 0;
  }

  /**
   * The stall watchdog (live run 78b662fd): a `running` turn with no agent output for the window,
   * no children in flight and no check running is restarted once on the same agent; a second stall
   * before any turn completes parks it `waiting` ("needs you: stalled") — never `failed`. Silence
   * counts from the later of the last output and the moment the run became eligible, so a run that
   * just left a `waiting` park is not judged on the time it spent there.
   */
  checkStalls(now: number = Date.now()): void {
    if (this.disposed) return;
    const minutes = this.semaphore.stallTimeoutMinutes();
    if (!minutes) return;
    const limitMs = minutes * 60_000;
    let heavyWaiters: Set<string> | undefined;
    for (const [runId, state] of [...this.active]) {
      const run = this.store.getRun(runId);
      const runningTurn = run?.status === 'running' && run.activity !== 'monitoring'
        && !this.waiting.has(runId) && !this.monitoring.has(runId);
      const sessionLive = state.session !== undefined && state.sessionEverOpened === true && !state.turnSettled
        && !state.cancelled && !state.switchingAgent && !state.repoRootParked;
      if (!runningTurn || !sessionLive) {
        state.stallEligibleSince = undefined;
        continue;
      }
      state.stallEligibleSince ??= now;
      // Time queued for a machine-wide heavy slot is not silence (`cez heavy` waits up to 30m).
      if (heavyWaiters === undefined) heavyWaiters = heavySlotWaiterTaskIds();
      if (heavyWaiters.has(runId)) state.lastOutputAt = now;
      const stalled = isStalled({
        runningTurn,
        sessionLive,
        // `waiting` children are parked on a human (a stall park included): the parent is not waiting on them.
        inFlightChildren: progressingChildren(this.store.listRuns(), runId).length > 0,
        checkInProgress: state.checkInProgress,
        lastOutputAt: Math.max(state.lastOutputAt ?? 0, state.stallEligibleSince),
        openToolCalls: state.openToolCalls?.size ?? 0,
      }, limitMs, now);
      if (!stalled) continue;
      state.stallEligibleSince = undefined;
      if (run.stalledAt === undefined && this.restartStalled(runId, run, minutes)) continue;
      this.parkStalled(runId, state, minutes);
    }
  }

  /** Restart the stalled agent through the agent-switch handoff, same agent and account. */
  private restartStalled(runId: string, run: RunRecord, minutes: number): boolean {
    const current = taskAgentSelection(run);
    this.store.appendEvent(runId, { type: 'lifecycle', tone: 'info', message: stalledNote(minutes) });
    const restarted = this.switchAgent(runId, {
      runner: current.runner,
      agentProfile: current.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID,
      agentProfileAddedAt: current.agentProfileAddedAt,
      agentProfileIncarnation: current.agentProfileIncarnation,
      model: current.model,
      reasoningEffort: current.reasoningEffort,
      changedBy: 'the stall watchdog',
    }, run.runner, { prompt: STALL_RESUME_PROMPT, summary: `Restarted ${current.runner} after it stalled` });
    if ('error' in restarted) {
      this.store.appendEvent(runId, { type: 'lifecycle', message: `the stalled agent could not be restarted — ${restarted.error}` });
      return false;
    }
    this.store.updateRun(runId, { stalledAt: new Date().toISOString() });
    return true;
  }

  /**
   * Hand a stalled run to its owner: `waiting` with attention (a manager sees "needs you", the
   * cockpit raises it) and the stuck session closed, so the next message reopens it as an idle park.
   */
  private parkStalled(runId: string, state: ActiveRun, minutes: number): void {
    const at = new Date().toISOString();
    this.store.updateRun(runId, { status: 'waiting', activity: undefined, stalledAt: this.store.getRun(runId)?.stalledAt ?? at });
    if (state.currentStepId) this.store.updateStep(runId, state.currentStepId, { status: 'waiting' });
    this.store.appendEvent(runId, { type: 'lifecycle', message: stalledNeedsYouNote(minutes) });
    this.waiting.add(runId);
    this.releaseSlot();
    // Closed as an idle park (`idleParks`): no process, and the next message reopens it.
    state.idleClosed = true;
    state.stallParked = true;
    // Like the idle timer's close; `end()` escalates to SIGKILL on a process that ignores it.
    try { state.session?.end(); } catch { /* the settle path still runs on exit */ }
    // A child's owner is its parent, which would otherwise keep waiting on it in silence.
    const run = this.store.getRun(runId);
    const parentId = run?.dispatch?.parentRunId;
    if (parentId && this.store.getRun(parentId)) {
      this.tellParentChildStalled(parentId, run, minutes);
    }
  }

  /**
   * The stalled child stays `waiting`, so `reportSettledChildToParent` never fires: deliver the
   * notice like a report would — live session, held, or reopening an idle-parked parent — and
   * leave it in the parent's inbox when none of those take it.
   */
  private tellParentChildStalled(parentId: string, child: RunRecord, minutes: number): void {
    const text = `Child task "${child.title}" (${child.id}) ${stalledNeedsYouNote(minutes)}`;
    const blocks: PastedContent[] = [{ type: 'text', text }];
    if (this.deliverMessage(parentId, blocks, false) || this.enqueueMessage(parentId, blocks) || this.deferMessage(parentId, blocks, { fromEngine: true })) return;
    const parent = this.store.getRun(parentId);
    if (parent && (['done', 'failed', 'review'].includes(parent.status) || isIdleParked(parent)) && this.continueRun(parentId, { text }, true).ok) return;
    const rootRunId = child.dispatch?.rootRunId ?? parent?.dispatch?.rootRunId;
    if (!rootRunId) return;
    try {
      writeInboxMessage(this.dataDir, rootRunId, inboxName(parentId, rootRunId), { from: child.id, subject: `Task "${child.title}" stalled`, body: text });
      this.notifyTreeInboxes(rootRunId, child.id);
    } catch {
      // written state, never required
    }
  }

  /**
   * Turn a monitoring park into a `waiting` park: attention raised, idle timer armed if enabled,
   * session left open so a reply still lands in it. Parked like a `CEZ:ASK` (`askPark`), so a
   * hand-off nobody answers stays an idle park when the idle timer closes it (spec 2026-11-04 § Revision).
   */
  private parkMonitorAsWaiting(runId: string, state: ActiveRun, message: string): void {
    if (!this.monitoring.has(runId) || !state.session?.open || state.cancelled) return;
    this.leaveMonitoring(runId);
    this.clearMonitoringWakeTimer(state, runId);
    state.askPark = 'waiting';
    state.monitorHandoff = true;
    this.store.updateRun(runId, { status: 'waiting', activity: undefined, askParked: true });
    if (state.currentStepId) this.store.updateStep(runId, state.currentStepId, { status: 'waiting' });
    this.store.appendEvent(runId, { type: 'note', message });
    // Deferred past a turn-end handler that re-parked straight into the cap, so this line follows
    // its `turn complete — status=monitoring` heartbeat instead of preceding it.
    queueMicrotask(() => appendHandoffHeartbeat(this.dataDir, runId, 'monitoring ended — status=waiting'));
    this.armIdleTimer(runId, state);
    this.releaseSlot();
  }

  /** Autosave-commit the worktree every 90 s while the run lives (spec 006).
   *  Opt-in via CEZ_AUTOSAVE=1 (#471) — see periodicAutosaveEnabled. */
  private armAutosave(runId: string, state: ActiveRun): void {
    // A harness run never commits (stage-only): decided here from the record, once, so no
    // caller can forget it — the usage-limit resume path did.
    if (state.includeHarnessSkills || this.store.getRun(runId)?.harness) return;
    if (!periodicAutosaveEnabled()) return;
    if (state.cwd === this.repoRoot || state.autosaveTimer) return;
    state.autosaveTimer = setInterval(() => {
      if (this.active.get(runId) !== state || state.cancelled || state.checkInProgress || state.autosaveCheckpointBlocked) return;
      void currentCheckExclusions(state.cwd, state.autosaveExcludedPaths).then((excluded) => {
        if (
          this.active.get(runId) !== state ||
          state.cancelled ||
          state.checkInProgress ||
          state.autosaveCheckpointBlocked
        ) {
          return 'nothing-to-do' as const;
        }
        return autosaveCommit(state.cwd, 'periodic', excluded);
      });
    }, AUTOSAVE_INTERVAL_MS);
    state.autosaveTimer.unref?.();
  }

  private clearAutosaveTimer(state: ActiveRun): void {
    if (state.autosaveTimer) {
      clearInterval(state.autosaveTimer);
      state.autosaveTimer = undefined;
    }
  }

  /**
   * The environment a check step runs with: the server's own minus its credentials, plus the secrets the step may
   * read (spec 2026-10-10-project-secrets-vault-options) — the project's and the workspace's
   * with the `checks` audience, or exactly the step's `secrets:` bindings. Read fresh for every
   * check execution, so an edit applies to the next check, never one mid-command. The values
   * are registered as run secrets BEFORE the spawn, so the first byte of output is already
   * scrubbed; values shorter than the host-secret floor are not, or a flag like `=1` would
   * redact every `1` in the log.
   */
  private async checkStepEnv(
    runId: string,
    state: ActiveRun,
    step: WorkflowStepDef,
    emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void,
  ): Promise<NodeJS.ProcessEnv> {
    // A fork's head is untrusted code: withhold both vault values and inherited host
    // credentials (GHSA-rwmp-5wfq-rhxw). Environment curation is not an OS sandbox.
    const untrusted = this.store.getRun(runId)?.untrustedHead === true;
    const resolved = untrusted
      ? { values: {} as Record<string, string>, notes: [] as string[] }
      : await this.secrets.resolve(
          this.projectId ? { projectId: this.projectId, root: this.repoRoot } : undefined,
          'checks',
          step.secrets,
        );
    // A store that exists and was not used, or a bound name that is not there, is what the user
    // cannot diagnose alone: the value is write-only, so `cezar secrets list` and Settings show
    // the same list whether this run read it or ignored it. Say which, once each, on the step.
    for (const note of resolved.notes) emit({ type: 'note', stepId: step.id, message: note });
    this.store.registerRunSecrets(
      runId,
      Object.values(resolved.values).filter((value) => value.length >= MIN_SECRET_LEN),
    );
    // The run context wins last (Phase 2). Its names are first removed from what the server
    // inherited — a cezar started inside another cezar task carries that task's `CEZ_*` — so a
    // variable this run does not set is absent, never a stale value from somewhere else. The
    // trusted check's login shell can source the user's profile after this, so the guarantee — and
    // the credential scrub (#1182) — is about the server's environment. Untrusted checks instead get
    // essential variables only and skip startup profiles (GHSA-rwmp-5wfq-rhxw).
    const base: NodeJS.ProcessEnv = untrusted ? untrustedCheckEnv(process.env) : buildCheckEnv(process.env);
    delete base.CEZ_HANDOFF_SOCKET;
    // Parent task authority and managed account credentials never belong to a check.
    // Match case-insensitively as agent env filtering does (and Windows requires).
    // The managed-key marker is credential-shaped, so the scrub already dropped it from `base`; read it from the source.
    const accountOnly = inheritedEndpointEnvFilter(process.env, base);
    for (const name of Object.keys(base)) {
      const upper = name.toUpperCase();
      // An inherited task id would make the reaper attribute this check to the parent task (#2467).
      if (parentOnlyEnv(name) || upper === 'CEZ_TASK_ID' || upper === 'CEZAR_TASK_TAG' || accountOnly(name)) delete base[name];
    }
    for (const name of CHECK_CONTEXT_VARS) {
      // `CEZ_PROJECT_ID` is the one context name that is ALSO a documented CLI input
      // (BACKWARD_COMPATIBILITY.md §1 — `cez task`/`cez automation` address a cockpit with it),
      // so it is replaced, never stripped. A headless `cezar run` builds its manager without a
      // projectId, and deleting the operator's value there would leave `CEZ_API_URL` in place
      // while `cez task create` silently fell back to the cockpit's boot project.
      if (name === 'CEZ_PROJECT_ID' && !this.projectId) continue;
      delete base[name];
    }
    // The survivor tag (no CEZ_TASK_ID, so no CLI task authority) lets the settled-run reaper find
    // a check's setsid'ed descendants like an agent's (#2467).
    await primeInstanceTag();
    return { ...base, ...resolved.values, ...taskProcessTags(process.env, runId), ...(await this.checkContextEnv(runId, state, step.id, step.command)) };
  }

  /**
   * What a check step knows about the run it verifies (spec 2026-10-06-agentic-e2e-checks
   * Phase 2). Cezar-set outputs, not knobs: every value is a string, and a value this run does
   * not have is omitted rather than set empty, so `[ -n "$CEZ_GITHUB_NUMBER" ]` means what it
   * says. `CEZ_SHARED_CACHE_DIR` is one directory per project, shared by its tasks, so a
   * replay cache recorded in one worktree is warm in the next.
   */
  private async checkContextEnv(runId: string, state: ActiveRun, stepId: string, command?: string): Promise<Record<string, string>> {
    const run = this.store.getRun(runId);
    const context: Record<string, string> = {
      CEZ_RUN_ID: runId,
      CEZ_WORKTREE: state.cwd,
      CEZ_STEP_ID: stepId,
      CEZ_ATTEMPT: String(run?.steps.find((step) => step.id === stepId)?.iterations ?? 1),
      CEZ_TEST_COMMAND_FILE: testCommandFile(this.dataDir, runId),
      // So the built-in Run tests check can queue a full suite behind `cez heavy` (templates.ts).
      CEZ_BIN: cezBinPath(),
    };
    if (this.projectId) {
      context.CEZ_PROJECT_ID = this.projectId;
      const cache = await sharedCheckCacheDir(this.projectId);
      if (cache) context.CEZ_SHARED_CACHE_DIR = cache;
    }
    if (run?.branch) context.CEZ_BRANCH = run.branch;
    if (run?.baseBranch) context.CEZ_BASE = run.baseBranch;
    // The built-in Run tests check (templates.ts): the task's own diff anchor and `npm test`'s runner,
    // by the same rules as the Changes tab and check rewrites. Only for a check that reads them.
    if (command?.includes('CEZ_DIFF_BASE') && run?.baseBranch) {
      const diffBase = await worktreeDiffBase(state.cwd, run.baseBranch, { taskBranch: run.branch, runStartedAt: run.startedAt }).catch(() => null);
      if (diffBase) context.CEZ_DIFF_BASE = diffBase;
    }
    if (command?.includes('CEZ_TEST_RUNNER')) {
      const runner = npmTestRunner(packageScriptReader(state.cwd));
      if (runner) context.CEZ_TEST_RUNNER = runner;
    }
    const github = run?.automation ? parseGithubItemUrl(run.automation.githubUrl) : undefined;
    if (github && run?.automation) {
      context.CEZ_GITHUB_REPO = github.repo;
      context.CEZ_GITHUB_NUMBER = String(github.number);
      context.CEZ_GITHUB_EVENT = run.automation.event;
    }
    if (run?.prHead) {
      context.CEZ_PR_HEAD_SHA = run.prHead.headSha;
      context.CEZ_PR_HEAD_REF = run.prHead.headRef;
      context.CEZ_PR_BASE_REF = run.prHead.baseRef;
    }
    return context;
  }

  /**
   * Delete the `refs/cezar/pr/<n>` refs no run with a live worktree still needs (Phase 3).
   * Called after every worktree-removal path; idempotent and never throws.
   */
  async sweepPrHeadRefs(): Promise<void> {
    const needed = new Set<number>();
    for (const run of this.store.listRuns()) {
      if (run.prHead && run.worktreePath && existsSync(run.worktreePath)) needed.add(run.prHead.number);
    }
    await prunePrHeadRefs(this.repoRoot, needed).catch(() => undefined);
  }

  private async runCheckStep(
    runId: string,
    state: ActiveRun,
    step: WorkflowStepDef,
    emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void,
  ): Promise<{ ok: boolean; output: string; failure: string; exitCode: number; timedOut: boolean; recordedTests: string }> {
    const timeoutMs = step.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
    const env = await this.checkStepEnv(runId, state, step, emit);
    // Global instructions reach a shell check through `resolveCheckCommand` (no-op without any).
    const resolved = await this.instructedCheckCommand(runId, state, step.command as string);
    const command = resolved.command;
    // From what actually runs, so the gate never reports a record a rewritten command skipped.
    const recordedTests = this.recordedTestCommand(runId, command);
    if (!resolved.changed && resolved.note) emit({ type: 'note', stepId: step.id, message: resolved.note });
    const preface = resolved.changed
      ? `cezar: the global instructions changed this check from \`${step.command as string}\` to \`${command}\` (${resolved.reason}).\n`
      : '';
    if (preface) emit({ type: 'note', stepId: step.id, message: preface.trim() });
    emit({ type: 'note', stepId: step.id, message: `$ ${command}` });
    // A cancel that landed during the read had no child to interrupt; do not spawn one now.
    if (state.cancelled) return { ok: false, output: 'cancelled', failure: 'cancelled', exitCode: -1, timedOut: false, recordedTests };
    const slot = await this.takeHeavySlot(runId, state, step.id, emit);
    if (slot.outcome === 'aborted' || state.cancelled) {
      slot.release();
      return { ok: false, output: 'cancelled', failure: 'cancelled', exitCode: -1, timedOut: false, recordedTests };
    }
    try {
      // Check steps run in the same cwd as the agent steps — the worktree.
      // The step already holds (or gave up on) a slot: its own npm/vitest must not wait again.
      const untrusted = this.store.getRun(runId)?.untrustedHead === true;
      const check = runCheckCommand({
        command,
        cwd: state.cwd,
        env: { ...env, CEZ_HEAVY_HELD: '1', CEZAR_HEAVY_HELD: '1' },
        timeoutMs,
        loginShell: !untrusted,
        // Also for a script that clears its env: only this child's subtree shares the slot, never an agent.
        onSpawn: (pid) => void slot.markInheritable(pid),
      });
      state.interrupt = check.kill;
      const result = await check.result;
      state.interrupt = () => undefined;
      const hint = checkExitHint(result, untrusted);
      const shown = preface + result.output;
      const text = result.timedOut
        ? `${shown}\n(timed out after ${formatDuration(timeoutMs)} and was killed)`
        : hint
          ? `${shown}\n(${hint})`
          : shown;
      // A timeout is cezar's kill, not a verdict on the diff: report -1, the code no `retryOn`
      // list can name, whatever status the killed shell managed to exit with. A signal-killed
      // or unspawnable check reports -1 too.
      const exitCode = result.timedOut ? -1 : result.exitCode;
      emit({ type: 'check-output', stepId: step.id, command, text, exitCode });
      return {
        ok: result.ok,
        output: shown,
        failure: preface + formatCheckFailure(command, result, timeoutMs, untrusted),
        exitCode,
        timedOut: result.timedOut,
        recordedTests,
      };
    } finally {
      slot.release();
    }
  }

  /** Runs whose check step is waiting on a heavy-run slot; their `heavy-slot` reason is theirs. */
  private readonly heavyWaits = new Set<string>();

  /**
   * The machine-wide heavy-run gate (spec 2026-12-04-machine-resource-caps): a check step takes a
   * slot shared by every project and cezar process, and shows the wait as the task's queued reason.
   * Cancel aborts the wait; after the lock's own limit it runs anyway rather than wedge the task.
   */
  private async takeHeavySlot(
    runId: string,
    state: ActiveRun,
    stepId: string,
    emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void,
  ): Promise<HeavySlot> {
    const limit = this.semaphore.maxHeavyRuns();
    const controller = new AbortController();
    state.interrupt = () => controller.abort();
    try {
      const slot = await acquireHeavySlot({
        limit,
        label: `${runId} ${stepId}`,
        signal: controller.signal,
        onWait: () => {
          this.heavyWaits.add(runId);
          this.store.updateRun(runId, { queueWaitReason: { kind: 'heavy-slot', limit } });
          emit({ type: 'note', stepId, message: `waiting for a heavy-run slot (${limit} at a time on this machine)` });
        },
      });
      if (slot.outcome === 'timeout') emit({ type: 'note', stepId, message: 'still no free heavy-run slot — running the check anyway' });
      return slot;
    } finally {
      state.interrupt = () => undefined;
      if (this.heavyWaits.delete(runId)) this.store.updateRun(runId, { queueWaitReason: undefined });
    }
  }

  /** A fork's head never steers its own checks (Phase 3): its file names are untrusted input. */
  private async instructedCheckCommand(runId: string, state: ActiveRun, command: string): Promise<CheckCommandResolution> {
    const run = this.store.getRun(runId);
    if (run?.untrustedHead) return { command, changed: false };
    const instructions = readGlobalInstructions();
    if (!instructions || !instructionsConcernChecks(instructions) || !rewritableCheck(command, packageScriptReader(state.cwd))) return { command, changed: false };
    const changedFiles = run?.baseBranch && state.cwd !== this.repoRoot
      ? await worktreeChangedFiles(state.cwd, run.baseBranch, { taskBranch: run.branch, runStartedAt: run.startedAt }).catch(() => null)
      : null;
    // One call per (command, instructions, changed files) per run: an unchanged retry round reuses it.
    const key = JSON.stringify([command, instructions, changedFiles]);
    const memo = (state.checkResolutions ??= new Map());
    const cached = memo.get(key);
    if (cached) return cached;
    const resolved = await resolveCheckCommand({ repoRoot: this.repoRoot, cwd: state.cwd, command, changedFiles, instructions });
    // A transient failure (offline, timeout, unusable answer) is asked again next time.
    if (!resolved.failed) memo.set(key, resolved);
    return resolved;
  }

  /** The related-tests command a check that reads `$CEZ_TEST_COMMAND_FILE` is about to run ('' when none), for the gate. */
  private recordedTestCommand(runId: string, command: string): string {
    if (!command.includes('CEZ_TEST_COMMAND_FILE')) return '';
    try {
      const text = readFileSync(testCommandFile(this.dataDir, runId), 'utf8');
      return text.split('\n').some((line) => !/^\s*(#.*)?$/.test(line)) ? this.store.redactRunText(runId, text.trim()).slice(0, 2_000) : '';
    } catch {
      return '';
    }
  }

  /** Each agent round records its related-tests command afresh, so a stale narrow one never outlives it. */
  private clearTestCommandRecord(runId: string): void {
    rmSync(testCommandFile(this.dataDir, runId), { force: true });
  }

  private finishStep(
    runId: string,
    stepId: string,
    status: 'done' | 'failed',
    error: string | undefined,
    emit: (event: { type: string; stepId?: string; [k: string]: unknown }) => void,
    extra?: { idleClosed?: true },
  ): void {
    this.store.updateStep(runId, stepId, {
      status,
      error,
      finishedAt: new Date().toISOString(),
    });
    emit({ type: 'step-end', stepId, status, ...(error ? { error } : {}), ...extra });
    appendHandoffHeartbeat(this.dataDir, runId, `step "${stepId}" complete — status=${status}`);
  }
}

/**
 * Every variable a check step's run context may set (spec 2026-10-06-agentic-e2e-checks
 * Phase 2) — also the list stripped from the inherited env, so an unset one is truly absent.
 * Documented in `docs/reference.md` and `.env.example`; keep the three in step.
 */
export const CHECK_CONTEXT_VARS = [
  'CEZ_RUN_ID',
  'CEZ_PROJECT_ID',
  'CEZ_WORKTREE',
  'CEZ_BRANCH',
  'CEZ_BASE',
  'CEZ_DIFF_BASE',
  'CEZ_TEST_RUNNER',
  'CEZ_STEP_ID',
  'CEZ_ATTEMPT',
  'CEZ_TEST_COMMAND_FILE',
  'CEZ_BIN',
  'CEZ_SHARED_CACHE_DIR',
  'CEZ_GITHUB_REPO',
  'CEZ_GITHUB_NUMBER',
  'CEZ_GITHUB_EVENT',
  'CEZ_PR_HEAD_SHA',
  'CEZ_PR_HEAD_REF',
  'CEZ_PR_BASE_REF',
] as const;

/** `https://<github host>/<owner>/<repo>/(pull|issues)/<n>` → its repo and number (any host: GitHub Enterprise). */
export function parseGithubItemUrl(url: string): { repo: string; number: number } | undefined {
  const match = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(?:pull|issues)\/([1-9][0-9]*)(?:[/?#].*)?$/.exec(url);
  return match ? { repo: match[1]!, number: Number(match[2]) } : undefined;
}

/**
 * `~/.cezar/cache/<projectId>`, created `0700` on first use — the shared replay cache of a
 * project's check steps. `undefined` when the home cannot hold it: the check then runs with a
 * cold cache, exactly as before this variable existed. Nothing prunes it — `removeProject` is
 * unregister-only — so `docs/e2e-verification.md` says how to reclaim the space.
 *
 * `projectId` is re-validated here even though every caller's id is already slug-shaped, for the
 * same reason `workspace/secrets.ts` re-validates before building
 * `~/.cezar/secrets/<projectId>.json`: this is where the value becomes a path, and a
 * `recursive` mkdir is the wrong place to find out the guard moved upstream.
 */
async function sharedCheckCacheDir(projectId: string): Promise<string | undefined> {
  if (!PROJECT_ID_RE.test(projectId)) return undefined;
  try {
    // Inside the `try` with the write: resolving the home is part of "the home cannot hold it".
    const dir = join(cezarHomeDir(), 'cache', projectId);
    assertCezarHomeWriteIsSandboxed(dir);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return dir;
  } catch {
    return undefined;
  }
}


function fileSnapshot(dir: string, path: string): string {
  try {
    return createHash('sha256').update(readFileSync(join(dir, path))).digest('hex');
  } catch {
    return 'missing-or-unreadable';
  }
}

async function currentCheckExclusions(dir: string, owned: Map<string, string>): Promise<string[]> {
  const exclusions: string[] = [];
  for (const [path, snapshot] of owned) {
    if (fileSnapshot(dir, path) === snapshot) exclusions.push(path);
    else owned.delete(path); // later agent edits reclaim ownership of this path
  }
  return exclusions;
}

async function captureCheckArtifacts(dir: string, owned: Map<string, string>): Promise<void> {
  for (const path of await worktreeChangedPaths(dir)) owned.set(path, fileSnapshot(dir, path));
}

function applyTemplate(template: string, task: string): string {
  return template.replaceAll('{{task}}', task);
}

/**
 * Immediate title shown while a run is queued. The namer's `titleSummary`
 * replaces it once the model answers; this is the honest, permanent fallback
 * when no model is available (#432, spec 2026-07-17-task-auto-naming). When
 * the task references a PR/issue, the number leads: `469: /om-auto-review-pr`.
 */
export function makeRunTitle(task: string, workflow: WorkflowDef, attachmentCount = 0, forge?: ForgeKind): string {
  const firstLine = task.trim().split('\n')[0] ?? '';
  const skill = workflow.steps.find((step) => stepKind(step) === 'agent' && step.skill)?.skill?.trim();
  const contextual = skill && !firstLine.startsWith(`/${skill}`)
    ? `/${skill}${firstLine ? ` ${firstLine}` : ''}`
    : firstLine;
  const refNumber = titleRefNumber(refineTaskRefs(extractTaskRefs(task, forge), skill));
  // `469` or `/om-auto-review-pr 469` reads as `469: /om-auto-review-pr` — the
  // number leads so it survives the tasks table's narrow truncation.
  const skillArg = skill && contextual.startsWith(`/${skill}`) ? contextual.slice(skill.length + 1).trim() : null;
  const body = refNumber !== undefined && skill && (skillArg === '' || /^#?\d+$/.test(skillArg ?? ''))
    ? `/${skill}`
    : contextual;
  const prefixed =
    refNumber !== undefined && !body.trimStart().replace(/^#/, '').startsWith(String(refNumber))
      ? `${refNumber}: ${body}`
      : body;
  // An attachment-only task has no first line; the namer replaces this once the model answers.
  const fallback = attachmentCount > 0
    ? `Task from ${attachmentCount} attachment${attachmentCount > 1 ? 's' : ''}`
    : '(untitled task)';
  const chars = [...(prefixed || fallback)];
  return chars.length > 80 ? `${chars.slice(0, 79).join('').trimEnd()}…` : chars.join('');
}

/**
 * Skill identity is context, while the Markdown body remains instructions.
 *
 * For an on-disk skill we also hand the agent the ABSOLUTE directory of the
 * installed copy. A run executes in an isolated worktree that has no local
 * `.agents/skills` (gitignored, absent in a fresh checkout), so without this
 * the agent cannot read the skill's companion files (`references/*.md`) — or,
 * worse, reads a stale copy materialized from the team-repo cache. The path
 * resolves against the MAIN project root (`discoverSkills(repoRoot)`), i.e. the
 * current `npx skills`-installed copy, so a worktree agent and the main
 * checkout read the exact same, up-to-date files. Team skills are omitted here:
 * they are materialized into the worktree separately (see the call site).
 */
export function skillSystemPrompt(
  skill: Pick<Skill, 'name' | 'description' | 'body'> & Partial<Pick<Skill, 'path' | 'source' | 'kind' | 'variants' | 'extension' | 'missingShared'>>,
  options: { runner?: RunnerId; args?: string } = {},
): string {
  if (skill.missingShared) return missingSharedSkillsNote([skill.name]);
  const lines = [
    `Selected skill: /${skill.name}`,
    ...(skill.description ? [`Description: ${skill.description}`] : []),
  ];
  const command = skill.kind === 'command';
  if (command) {
    // The definition's own directory is the MAIN checkout; the task runs in its worktree.
    lines.push('', "Repo-relative paths in these instructions resolve against your working directory.");
  } else if (skill.source && skill.source !== 'team' && skill.path) {
    const dir = dirname(skill.path);
    lines.push(
      '',
      `Skill files are installed on disk at: ${dir}`,
      `Read any file this skill references (for example references/*.md) from that absolute directory. ` +
        `It is the current installed copy — use it even though your working directory is a separate worktree that does not contain the skill.`,
    );
  }
  if (skill.extension) lines.push('', repoExtensionNote(skill.name, skill.extension.path));
  const body = command ? commandBody(skill, options.runner) : skill.body;
  lines.push('', command ? 'Command instructions:' : 'Skill instructions:', command ? substituteArguments(body, options.args) : body.trim());
  return lines.join('\n');
}

/** The body of the variant written for `runner`, else the entry's own (spec 2026-11-05 §3b). */
function commandBody(skill: Pick<Skill, 'body' | 'variants'>, runner: RunnerId | undefined): string {
  const variant = runner ? skill.variants?.find((v) => v.runner === runner) : undefined;
  if (!variant) return skill.body;
  try {
    return parseFrontmatter(readFileSync(variant.path, 'utf8')).body;
  } catch {
    return skill.body;
  }
}

/** `$ARGUMENTS` → the request; without args it is left for the agent as-is. */
function substituteArguments(body: string, args: string | undefined): string {
  const text = body.trim();
  return args === undefined ? text : text.split('$ARGUMENTS').join(args);
}

/**
 * A tool call the backend refused because the skill it named is not installed — Claude's Skill
 * tool answers `Unknown skill: <name>`. The symptom `skill_missing_in_session` counts.
 */
export function isUnknownSkillFailure(event: UiEvent): boolean {
  if (event.type !== 'item.completed' || event.item.kind !== 'tool' || event.item.status !== 'failed') return false;
  // The Skill tool only: a Bash run whose output merely mentions the phrase is not a miss.
  if (event.item.name.toLowerCase() !== 'skill') return false;
  return /Unknown skill\b/i.test(`${event.item.error ?? ''}\n${event.item.output ?? ''}`);
}

/** Bound on waiting for the first team-skill load before installing a task's skills. */
const TEAM_SKILLS_WAIT_MS = 10_000;
/** Bound on the clone/fetch a missing shared skill triggers before its agent starts. */
const TEAM_SKILLS_REPAIR_MS = 30_000;

/** How the agent learns a repo extends a skill it runs. */
export function repoExtensionNote(name: string, path: string): string {
  return `This repository extends the \`${name}\` skill: apply ${path} (also at the same repo-relative path in your working directory) on top of the skill's instructions.`;
}

/** Recognize an invocation with a cold catalog, without blocking unrelated prompts on a clone. */
function requestedOpenMercatoSkills(named: readonly string[], text?: string): string[] {
  const names = new Set(named.filter(isOpenMercatoSkillName));
  const invocation = /(?:^\s*|\b(?:run|use|apply|load|invoke)\s+(?:the\s+)?)`?\/?(om-[a-z0-9]+(?:-[a-z0-9]+)*)(?![\w/-]|\.[\w-])/gim;
  for (const match of (text ?? '').matchAll(invocation)) names.add(match[1]!.toLowerCase());
  return [...names];
}

function openMercatoCompanions(body: string): string[] {
  const names = new Set(requestedOpenMercatoSkills([], body));
  const declared = /\bcompanion skills\b[^:\n]*:\s*([^\n]+)/gi;
  for (const declaration of body.matchAll(declared)) {
    for (const match of declaration[1]!.matchAll(/`\/?(om-[a-z0-9]+(?:-[a-z0-9]+)*)`/g)) names.add(match[1]!);
  }
  return [...names];
}

function isOpenMercatoSkillName(name: string): boolean {
  return /^om-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

function taskSkillNotes(provision: TaskSkillPreparation): string[] {
  return provision.missingShared.length ? [missingSharedSkillsNote(provision.missingShared)] : provision.guidance;
}

function missingSharedSkillsEvent(stepId: string | undefined, names: readonly string[]) {
  return {
    type: 'note' as const,
    stepId,
    tone: 'danger' as const,
    action: 'install-skills',
    skillNames: names,
    message: names.length === 1
      ? `The shared skill ${names[0]} is unavailable for this task. Install skills to refresh the catalog.`
      : `The shared skills ${names.join(', ')} are unavailable for this task. Install skills to refresh the catalog.`,
  };
}

/** Instructions for the agent when a requested shared skill could not be loaded. */
export function missingSharedSkillsNote(names: readonly string[]): string {
  const list = names.map((name) => `\`${name}\``).join(', ');
  return (
    `cezar: the shared skill ${list} is not installed. Stop the requested skill workflow and ask the user to select Install skills in the task transcript. ` +
    `Wait for the skill to become available before proceeding, even if the repository has an extension for it.`
  );
}

/** The `name` of a prompt's leading `/name` slash command, else undefined. */
export function leadingSlashSkillName(text: string): string | undefined {
  return /^\/([A-Za-z0-9][A-Za-z0-9._-]*)(?=\s|$)/.exec(text)?.[1];
}

/**
 * Expand a registry-backed slash skill in one prompt string before it reaches a
 * backend. Claude otherwise intercepts an unknown leading slash command, and
 * Codex/OpenCode have no native slash-skill lookup at all (#676).
 *
 * Only a match at character zero counts, and unknown commands pass through
 * byte-for-byte — a backend's OWN slash commands must keep working. The caller
 * persists the original user text before applying this delivery-only rewrite.
 *
 * Both delivery seams route through here: live-session messages via
 * `expandRegistrySlashSkill`, and a continuation's opening prompt, which becomes
 * the session's `userPrompt` and never passes through `deliverMessage` at all
 * (#811).
 */
export function expandRegistrySlashSkillText(text: string, skills: readonly Skill[], runner?: RunnerId, missingShared?: readonly string[]): string {
  const name = leadingSlashSkillName(text);
  if (!name) return text;
  // The caller adds the repair instructions. Keep a native CLI from consuming this as an unknown command.
  if (missingShared?.includes(name)) return `User request:\n${text}`;
  const skill = skills.find((candidate) => candidate.name === name);
  if (!skill) return text;

  const request = text.slice(name.length + 1).trim();
  if (skill.kind === 'command') {
    // A command carries its request in `$ARGUMENTS`; with no placeholder it trails as the request.
    const hasPlaceholder = commandBody(skill, runner).includes('$ARGUMENTS');
    const prompt = skillSystemPrompt(skill, { runner, args: request });
    return request && !hasPlaceholder ? `${prompt}\n\nUser request:\n${request}` : prompt;
  }
  return request ? `${skillSystemPrompt(skill)}\n\nUser request:\n${request}` : skillSystemPrompt(skill);
}

/**
 * `expandRegistrySlashSkillText` over a live chat message: only the first text
 * block is eligible, and an unchanged block returns the caller's array
 * identity untouched.
 */
export function expandRegistrySlashSkill(
  content: ContentBlock[],
  skills: readonly Skill[],
  runner?: RunnerId,
  missingShared?: readonly string[],
): ContentBlock[] {
  const textIndex = content.findIndex((block) => block.type === 'text');
  if (textIndex < 0) return content;
  const block = content[textIndex];
  if (!block || block.type !== 'text') return content;
  const text = expandRegistrySlashSkillText(block.text, skills, runner, missingShared);
  if (text === block.text) return content;

  const expanded = [...content];
  expanded[textIndex] = { type: 'text', text };
  return expanded;
}
