import { createWebhookRoutes } from './webhooks.ts';
import { builtProjectContext, surfaceUnmarkedWaitIn, wireUnmarkedWaits } from './unmarked-waits-wiring.ts';
import { WebhookCoordinator } from '../webhooks/coordinator.ts';
import { webhooksEnabled } from '../webhooks/service.ts';
import { listServerInstances } from '../server-install/state.ts';
import { resolveDeferredReset, deferredHoldUntil } from '../automations/deferred-reset.ts';
import { deferredStartOptions, previewDeferredStart, digest, validateDeferredBinding } from '../automations/deferred-start.ts';
import { changeUrl, repoWebUrl, deferredOptionsInputSchema, deferredPreviewInputSchema, deferredCreateInputSchema, deferredMutationQuerySchema } from '@open-mercato/cezar-contract';
import { answerQuestionInputSchema, messageInputSchema, parseQuestionKey, questionKeyParamSchema } from '@open-mercato/cezar-contract';
import { DEFAULT_PHONE_PUSH_PREFS, attentionOverrideClearInputSchema, attentionOverrideInputSchema, attentionSkipClearInputSchema, attentionSkipInputSchema, phonePushPrefsSchema, phonePushSettingsSchema, type AttentionResponse, type AutomationScriptNotMoved, type GitStatusResponse, type ManagerMessage } from '@open-mercato/cezar-contract';
import { buildAttentionList, currentTaskPr, managerNeedsYou, phoneBadgeCount } from '../attention/list.ts';
import { createAttentionOverrideStore, nextOverrideWake, type AttentionOverrideStore } from '../attention/overrides.ts';
import { createAttentionSkipStore, skippedCard, type AttentionSkipStore } from '../attention/skips.ts';
import { createFailureCallStore, type FailureCallStore } from '../attention/failure-calls.ts';
import { createPrEndMemory, prEndLookup, type PrEndMemory } from '../attention/pr-ends.ts';
import { createAttentionAnnouncer, createAttentionService } from '../attention/service.ts';
import { bulkRunsInputSchema, deleteExpiredArchivedInputSchema, deriveTaskState, isOffPark, reclaimWorktreesInputSchema } from '@open-mercato/cezar-contract';
import { bulkArchive, bulkCancel, bulkDelete, waitUntilIdle, type BulkRunDeps } from './bulk-runs.ts';
import { deleteExpiredArchivedTasks } from '../runs/archived-cleanup.ts';
import { effectiveHistoryPools } from '../runs/history-pools.ts';
import {
  trackerWatchInputSchema, trackerWatchParamsSchema, trackerWatchQuerySchema,
  trackerCandidatesQuerySchema, trackerListQuerySchema, trackerSearchQuerySchema, trackerItemQuerySchema, trackerReadScope,
  trackerConnectionInputSchema, trackerSharedConnectionLinkSchema, trackerItemParamsSchema, trackerAssociationInputSchema, type TrackerChangedEvent,
  trackerContextSchema, trackerOperationInputSchema, trackerOperationResultSchema,
  secretParamsSchema, secretValueInputSchema, type SecretsList, type SecretValueInput,
  e2eSetupInputSchema, type E2eStatus, taskActionSurfaceSchema,
} from '@open-mercato/cezar-contract';
import { sendSystemNotification } from '../managers/system-notify.ts';
import { trialMode } from '../trial.ts';
import { SecretStore, SecretsError, type SecretScopeRef } from '../workspace/secrets.ts';
import { E2E_SETUP_TASK, e2eCredentialsAmong, e2eSetupWorkflow, latestE2eSetupRun, readE2eStatus, setupInFlight } from '../e2e-setup.ts';
import { createTrackerService } from './tracker/index.ts';
import { trackerTaskContext, executeTrackerOperation } from './tracker/task-access.ts';
import { TrackerAgentBindingError } from './tracker/agent-credentials.ts';
import { TrackerWatches } from './tracker/watch.ts';
import { readTrackerAssociation, writeTrackerAssociation, clearTrackerAssociation } from '../tracker-association.ts';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import {
  detectedUrlsSchema, discoveredCommandsSchema, projectTerminalSessionParamsSchema,
  startAppSetSchema, startAppStateSchema, terminalCreateSchema, terminalInputSchema, terminalOutputQuerySchema, terminalOutputSchema,
  terminalResizeSchema, terminalSessionParamsSchema, terminalSessionSchema, terminalStateSchema,
} from '@open-mercato/cezar-contract';
import {
  createManagerInputSchema,
  managerActionDecisionInputSchema,
  managerResolveConflictsInputSchema,
  managerConnectorRetryInputSchema,
  managerActionParamSchema,
  managerCreateTaskInputSchema,
  managerIdParamSchema,
  managerAccessOf,
  goalReviewReceiptInputSchema,
  managerReviewReceiptParamSchema,
  taskReviewReceiptParamSchema,
  REVIEW_CHAT_REQUIRED,
  reviewChoiceNeedsChat,
  reviewPublishChoice,
  parseReviewThreadSelection,
  reviewRunPrPin,
  reviewCardMatchesGoal,
  githubReviewPrRef,
  type GoalReviewReceiptResponse,
  type TaskReviewReceiptResponse,
  managerMemoryParamSchema,
  putManagerMemoryInputSchema,
  managerJobParamSchema,
  MANAGER_TURN_TOKEN_HEADER,
  managerMessagesQuerySchema,
  managerProposeActionInputSchema,
  managerTaskDetailQuerySchema,
  managerTaskLogQuerySchema,
  managerTaskMessageInputSchema,
  managerFollowTaskInputSchema,
  managerPrWatchInputSchema,
  managerPrWatchParamSchema,
  managerGoalTaskInputSchema,
  managerCancelTaskInputSchema,
  managerFailureCallInputSchema,
  type ManagerActionDecisionResponse,
  type ManagerFailureCallResponse,
  managerRetryTaskInputSchema,
  managerSwitchTaskInputSchema,
  runsListQuerySchema,
  managerAttachmentParamSchema,
  sendManagerMessageInputSchema,
  type ManagerSendResponse,
  type Manager,
  updateManagerInputSchema,
  managerActivityInputSchema,
  sayRouteInputSchema,
  type SayRouteResponse,
  mergeWorkspaceInputSchema,
  undoMergeWorkspaceInputSchema,
  type MergeWorkspaceResponse,
  type UndoMergeWorkspaceResponse,
  workspaceActivityQuerySchema,
  workspaceEventsQuerySchema,
  workspaceLayoutsResponseSchema,
  workspaceLayoutsSchema,
} from '@open-mercato/cezar-contract';
import { describeAction, ensureManagerShim, ManagerEngine, MANAGER_INACTIVE, managerTaskRouting, taskAgentsOf, type ManagerEngineDeps } from '../managers/engine.ts';
import { wireRoutineManager } from './routine-manager-wiring.ts';
import { answerDecision, forYouActionLine, ForYouActionLog } from '../managers/for-you-history.ts';
import { cachedColdRunsReader, type ManagerProjectSource } from '../managers/snapshot.ts';
import { ManagerStore } from '../managers/store.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import { isReviewRun } from '../managers/existing-work.ts';
import { REVIEW_WORKFLOW } from '../managers/pr-review.ts';
import { routeSay } from '../managers/say-route.ts';
import { cachedGoalPrContext } from '../managers/goal-prs.ts';
import { goalRunRefs, managerJobCostOf, managerJobTurns, readProjectAutomationsFromDisk, resolveGoalTasks } from '../managers/routines.ts';
import { createReviewApproval, FORGE_QUEUED_AT_HEADER, proveDesktopReviewListener, reviewActionTarget, reviewApprovalError, REVIEW_COCKPIT_ERROR, type ReviewTarget } from './review-approval.ts';
import { createReviewPublishReceipts, unconfirmedReviewReceiptIds, type ApprovedReview, type ReviewReceiptScope, type ReviseCard, type RevisionStart } from '../managers/review-publish-receipts.ts';
import {
  createReviewPublishTask, hasReviewPublishRemote, matchingReviewers, matchesReviewPublishState,
  resolveReviewPublishTarget, reviewRemoteTargets, reviewDraftsAskRequest, reviewRunsForPr, reviseStaleCommentsRequest, type PrepareReviewWrite, type ReviseDraft,
} from './forge/review-publish-task.ts';
import { createTaskReviewReceipts } from './forge/task-review-receipts.ts';
import { createReviewQuestionLifecycle } from './review-question-lifecycle.ts';
import { createGoalRunWatch } from '../managers/goal-run-watch.ts';
import { WorkspaceReorg } from '../managers/reorg.ts';
import { attachWorkspaceRoutinesToGoals } from '../managers/routine-goal-attach.ts';
import { bootRepairLooseJobs } from '../managers/routine-job-repair-boot.ts';
import { goalsRoutinesRoutes } from './goals-routes.ts';
import { readSetupRecord } from '../managers/new-view-setup.ts';
import { newViewRunRoutes } from './new-view-run-routes.ts';
import { newViewSetupRoutes } from './new-view-setup-routes.ts';
import { watchAutomationReports } from '../managers/automation-reports.ts';
import { watchTaskReports } from '../managers/task-reports.ts';
import { createManagerQuestionProvider, openAsk } from '../managers/questions.ts';
import { bindReviewDraftHead, isReviewQuestion, readTaskDrafts, borrowsRootPin } from '../runs/task-drafts.ts';
import { createTaskQuestionProvider } from '../runs/questions.ts';
import { askAlreadyClosed, QUESTION_ALREADY_CLOSED, reviewAskIsSuccessor } from '../runs/task-asks.ts';
import { createQuestionInbox } from '../questions/inbox.ts';
import { questionsTopic } from '../questions/topic.ts';
import type { QuestionProvider } from '../questions/types.ts';
import type { CodeHostLoginState, GithubLoginState, InitProjectGitResponse, PublishProjectGithubResponse, RepoSuggestionsResponse } from '@open-mercato/cezar-contract';
import { jobConversionId, publishProjectGithubInputSchema } from '@open-mercato/cezar-contract';
import { automationReportSchema, setAutomationReportInputSchema, automationsExportQuerySchema, automationImportPreviewInputSchema, automationImportInputSchema, configBundleExportQuerySchema, configBundlePreviewInputSchema, configBundleImportInputSchema, type SecretEntry } from '@open-mercato/cezar-contract';
import { deleteRunLayouts, readRunLayouts, writeRunLayouts } from '../runs/layouts.ts';
import { discoverCommands, installCommand } from './terminal/commands.ts';
import { effectiveStartApp, readStartApp, writeStartApp } from '../start-app.ts';
import { DetectedUrls } from './terminal/detected-urls.ts';
import { processSnapshot } from './terminal/foreground.ts';
import { loadPty } from './terminal/pty-module.ts';
import { discoverShells } from './terminal/shells.ts';
import { TerminalSessions, projectTerminalOwner, type TerminalSessionInfo } from './terminal/sessions.ts';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { AutomationStore } from '../automations/store.ts';
import { AutomationCoordinator } from '../automations/coordinator.ts';
import { GithubPoller } from '../automations/github-poller.ts';
import { TrackerPoller } from '../automations/tracker-poller.ts';
import { ProjectAutomationScheduler, ProjectTrackerAutomationScheduler, WorkspaceAutomationScheduler, type ProjectAutomationHandle } from '../automations/scheduler.ts';
import { ScheduleRunner } from '../automations/schedule-runner.ts';
import { automationStats } from '../automations/stats.ts';
import { automationInFlightRun, automationWork, pauseHoldsDispatch, queuedToCancel } from '../automations/paused-work.ts';
import { automationTemplatesOf } from '../automations/templates.ts';
import { canonicalJson, exportAutomations, planAutomationImport } from '../transfer/automations-file.ts';
import { fanOutHandles } from './fan-out-handles.ts';
import { changedPin, createPrepareExecutor, pinPrepare, prepareBaseRef, prepareFilesNow, sweepPrepareWorktrees } from '../automations/prepare.ts';
import { PrepareLifecycle, samePrepareRun, sweepPreparePreviews } from '../automations/prepare-lifecycle.ts';
import { combineRoutines } from '../automations/combine.ts';
import { changeRoutineRepos } from '../automations/repos.ts';
import { checkoutRepoIdentity } from '../automations/repo-identity.ts';
import { routineIdOf, type CombineGoalRoutinesInput, type CombineGoalRoutinesResponse, type RoutineReposInput, type RoutineReposResponse } from '@open-mercato/cezar-contract';
import { AGENT_HEADER, createPrepareTrier, fromAgent, prepareAutomationRoutes, SCRIPT_REMOTE_REFUSAL } from './prepare-automation-routes.ts';
import { routineScriptsRoutes, scriptAuthor, type RoutineScriptsRoutes } from './routine-scripts-routes.ts';
import { STORE_PIN_PREFIX, adoptPrepareScripts, runsProjectScript } from '../automations/script-store.ts';
import type { ConverterRunContext } from '../automations/conversion-prompt.ts';
import { automationConversionRoutes, type AutomationConversionApp, CONVERTER_WRITE_REFUSAL, isConverterRequest, RUN_HEADER } from './automation-conversion-routes.ts';
import { AutomationConversionStore, JobConversionHosts } from '../automations/conversion-store.ts';
import { applyConfigBundle, buildConfigBundle, planConfigBundle, projectRemote, type BundleEnv } from '../transfer/config-bundle.ts';
import { changedStepPin, pinStepScripts, routineStepsIssue, stepScriptFiles, stepsRunCommands, stepsRunKey } from '../automations/step-kinds.ts';
import { automationEditableSchema, automationInputIssue, automationKindIssue, oncePassedIssue, prepareIssue, type AutomationEditableBody } from '../automations/validate-input.ts';
import { AutomationLaunchOutcome, launchAutomationRun, launchScheduledRun, launchTrackerAutomationRun, rebaselineIdleAutomations, reconcileAutomationReceipts, validateAutomationPrompt, type ResolveAutomationAgent } from '../automations/task-template.ts';
import {
  automationEventSchema,
  automationLogResultSchema,
  isGithubAutomation,
  isTrackerAutomation,
  isScheduleAutomation,
  type AutomationDefinition,
  type AutomationRuntimeState,
} from '../automations/types.ts';
import { automationEnableInputSchema, trackerAutomationOptionsSchema, trackerAutomationOptionsQuerySchema, schedulesOf, nextScheduleOccurrence, localTimeZone, scheduleZoneOf, scriptNeedsApproval, type AutomationEnableInput } from '@open-mercato/cezar-contract';
import type { IncomingMessage } from 'node:http';
import { access, constants as fsConstants, lstat, mkdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, posix, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono, type Context } from 'hono';
import type { UpdatedRunResponse } from '@open-mercato/cezar-contract';
import type { HonoBase } from 'hono/hono-base';
import type { BlankEnv, MergeSchemaPath, Next, Schema, TypedResponse } from 'hono/types';
import { serve, type ServerType } from '@hono/node-server';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { streamSSE } from 'hono/streaming';
import { jsonZodValidator, multipartZodValidator, paramZodValidator, queryZodValidator } from './validators.ts';
import { getAgentFallbackPolicyQuerySchema, putAgentFallbackPolicySchema } from '@open-mercato/cezar-contract';
import { providerConnectSchema, loginSessionStartSchema, loginSessionInputSchema, type LoginSession } from '@open-mercato/cezar-contract';
import { LoginSessionManager, loginConfirmation, phoneSafeSession, type LoginSessionResult } from '../core/login-session.ts';
import { RUN_TOKEN_HEADER, runTokenMatches } from '../core/run-token.ts';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';
import {
  PROMPT_TEMPLATE_TEXT_MAX,
  patchPromptTemplatesInputSchema,
  automationListPreferencesSchema,
  setWorkspaceUiStateInputSchema,
  setWorkspaceConfigInputSchema,
  type GroupResponse,
  type GroupVariant,
  type PickVariantResponse,
  type RunIndexEntry,
  type RunTag,
  type RunsIndexResponse,
  runsIndexQuerySchema,
  type StarCountPayload,
  designProxyRequestSchema,
  pickerScriptQuerySchema,
  previewHeartbeatRequestSchema,
  type WorkspaceConfigResponse,
  workspaceBrandingLogoResponseSchema,
  codeHostCheckInputSchema,
  codeHostLoginInputSchema,
  githubAssetInputSchema,
  githubReviewReplyInputSchema,
  githubReviewReplyParamsSchema,
  githubListQuerySchema,
  githubMergeInputSchema,
  githubPrMergeStateQuerySchema,
  githubReviewThreadsQuerySchema,
} from '@open-mercato/cezar-contract';
// A contract VALUE, like `workspaceUiStateSchema` in workspace/migrations.ts — the request
// schema this route validates with is the same one the client compiles against.
import {
  ATTACHMENT_IMAGES_TOO_LARGE,
  ATTACHMENT_UPLOAD_MISSING,
  attachmentInputSchema,
  attachmentListSchema,
  type AttachmentEntry,
  type AttachmentInput,
  continueInputSchema,
  switchRunAgentInputSchema,
  cancelRunInputSchema,
  GOAL_CHECKLIST_REMOVED,
  createRunInputSchema,
  type ContinueResponse,
  deleteUploadResponseSchema,
  isImageAttachmentName,
  isImageMediaType,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENTS_TOTAL_BASE64,
  stagedUploadSchema,
  uploadIdParamSchema,
  modelDiscoveryRunnerSchema,
  openProjectInSchema,
  perRunner,
  startTodoInputSchema,
  registerProjectInputSchema,
  updateProjectInputSchema,
} from '@open-mercato/cezar-contract';
import { dispatchInputSchema, dispatchReportSchema, taskNotifyInputSchema } from '@open-mercato/cezar-contract';
import { childrenOf, dispatchCredentialRefusal } from '../dispatch/engine.ts';
import { phoneDeviceParamSchema, phonePairingParamSchema, renamePhoneInputSchema, setComputerNameInputSchema, setPhonePushGrantInputSchema, setRelayAccountInputSchema, setRelayAddressInputSchema, setRelayKeepAwakeInputSchema, testRelayAddressInputSchema, type PhonePairingEvent, type PhonePushState, type PhoneSignalEvent, type RelayAccountError } from '@open-mercato/cezar-contract';
import { detectEnvironment, invalidateGithubProbe } from '../core/backend-detect.ts';
import { LatestVersions } from '../core/agent-cli-versions.ts';
import { resolveCursorAgentBin } from '../core/cursor-bin.ts';
import { resolveAntigravityBin } from '../core/antigravity-runner.ts';
import { hostUsageSampler, type HostSampler } from '../core/host-usage.ts';
import { isRunnerId, RUNNER_IDS, type RunnerId } from '../core/agent-runner.ts';
import type { ContentBlock } from '../core/agent-runner.ts';
import { AGENT_MODELS_LOCKED_ERROR, agentModelsLocked } from '../core/agent-model-policy.ts';
import { canEnforceReadOnly } from '../core/runner-factory.ts';
import { discoverClaudeModels } from '../core/claude-model-catalog.ts';
import { discoverCodexModels } from '../core/codex-model-catalog.ts';
import { discoverCursorModels } from '../core/cursor-model-catalog.ts';
import { discoverAntigravityModels } from '../core/antigravity-model-catalog.ts';
import { discoverOpencodeModels, resolveOpencodeExecutable } from '../core/opencode-model-catalog.ts';
import { resolveClaudeExecutable } from '../core/claude-cli-runner.ts';
import { resolveCodexExecutable } from '../core/codex-app-server-transport.ts';
import { resolveJunieExecutable } from '../core/junie-acp-transport.ts';
import { resolveKimiExecutable } from '../core/kimi-runner.ts';
import { isMacOsQuarantined, macOsQuarantineHint, macOsQuarantinedIdentity, noteMacOsExecutableRan } from '../core/macos-quarantine.ts';
import { discoverJunieModels } from '../core/junie-model-catalog.ts';
import { discoverKimiModels } from '../core/kimi-model-catalog.ts';
import {
  PROVIDER_IDS,
  ProviderAuthService,
  providerAuthChecksDisabled,
  type ProviderId,
  type ProviderStatusResponse,
  mockProviderSignedOut,
  mockProviderSignIn,
} from '../core/provider-auth.ts';
import { applyProviderEnablement } from '../core/provider-availability.ts';
import {
  LOGIN_WATCH_OFFSETS_MS,
  reportInconclusiveProbe,
  trackLoginNotOpened,
  trackLoginOpened,
  trackUpdateOpened,
  watchLogin,
} from './provider-telemetry.ts';
import { RunnerModelCatalog } from '../core/runner-model-catalog.ts';
import { setNamerModelCatalog } from '../runs/namer-model.ts';
import { setAntigravityEffortCatalog } from '../core/antigravity-effort.ts';
import { currentUsage, currentTimedUsage, onUsage } from '../core/process-usage.ts';
import { DashboardReader } from '../workspace/dashboard.ts';
import { dashboardRoutes } from './dashboard.ts';
import { planUsageRoutes } from './plan-usage.ts';
import { apiKeyConnectionInputSchema, apiKeyProviderSchema, apiKeyRecheckInputSchema, createApiKeyAccountSchema } from '@open-mercato/cezar-contract';
import { checkApiKeyEndpoint } from '../core/api-key-endpoint.ts';
import { apiKeyAccountInfo, apiKeyAccountState, apiKeyProviderStatus, recheckApiKeyAccount, removeApiKeyAccount, replaceApiKeyAccount, saveApiKeyAccount, signOutApiKeyAccount } from '../workspace/agent-api-keys.ts';
import { managerAccountLimit } from '../managers/account-limit.ts';

/** Authenticates the manager engine's in-process calls that assign or switch a task's agent. */
const MANAGER_AGENT_HEADER = 'x-cezar-manager-agent';
const MANAGER_AGENT_TOKEN = randomUUID();
// Byte lengths, not string lengths: a non-ASCII header must be a 403, never a timingSafeEqual throw.
const managerAgentTokenMatches = (value: string | undefined): boolean => matchesPrivateToken(value, MANAGER_AGENT_TOKEN);
import {
  createManagedAccountDir,
  isManagedAccountDir,
  logoutManagedAccount,
  markAccountSignedIn,
  removeManagedAccountDir,
  sweepPendingAccounts,
} from '../workspace/managed-accounts.ts';
import { WORKFLOWS_DIR, loadWorkflows } from '../workflows/load.ts';
import { readOnlyWorkflowRefusal, workflowCapabilities } from '../workflows/capabilities.ts';
import {
  NODE_CATALOG,
  graphIssues,
  graphToSteps,
  workflowGraphFileSchema,
  workflowGraphSchema,
  type WorkflowGraph,
  type WorkflowGraphBody,
} from '../workflows/graph.ts';
import {
  QUICK_TASK_WORKFLOW,
  normalizeWorkflowDoc,
  skillStackOf,
  skillsToSteps,
  stepsIssue,
  workflowFileSchema,
  workflowStepSchema,
  type WorkflowDef,
} from '../workflows/types.ts';
import { planChain, slugify } from '../planner.ts';
import { discoverSkills } from '../skills.ts';
import { SkillsUpdateConflictError, SkillsUpdateCoordinator, SkillsUpdateService, type SkillsUpdateState } from '../skills-update.ts';
import { selfUpdateApplyRequestSchema, selfUpdateChannelRequestSchema, selfUpdateDevelopmentQuerySchema, selfUpdateRestartRequestSchema } from '@open-mercato/cezar-contract';
import { SelfUpdateBusyError, SelfUpdateService } from '../self-update/service.ts';
import { BUILD_HEADER, createDiskBuildWatch, DISK_BUILD_HEADER, type DiskBuild, readServerBuildId, readWebBuildId, SERVER_DISK_HEADER } from './build-identity.ts';
import { StarCountReader } from './star-count.ts';
import { DesignProxies } from './preview/design-proxy.ts';
import { heartbeatPort, recordPreviewHeartbeat } from './preview/heartbeat.ts';
import { isSafeRef, refreshTeamSkills, safeRemoteFor } from '../skills-remote.ts';
import { skillsRoutes } from './skills-routes.ts';
import { appendHandoffHeartbeat, handoffProgressExcerpt } from '../handoff.ts';
import { markStarted, onTodosChanged, readTodos, removeTodo, todoTaskText, type TodoItem } from '../todos.ts';
import { publicRunRecord, type RunEvent, type RunRecord, type RunStatus, type RunStore } from '../runs/store.ts';
import { runAccountBinding } from '../runs/agent-selection.ts';
import { artifactsDir, authParkForAccount, isIdleParked, listPersistedRunsIn } from '../runs/store.ts';
import { artifactsCdnEnabled, existingVersionDir, findArtifact, scanArtifacts } from '../runs/artifacts.ts';
import {
  appendToStream,
  artifactHeaders,
  artifactPickerOrigins,
  artifactFocusTag,
  artifactPickerTag,
  artifactsBaseUrl,
  artifactsFrame,
  openArtifact,
  type ArtifactsBusPayload,
} from './artifacts.ts';
import { newestSubjectRun, parseSubjectQuery, resolveImpactSubject, subjectStale } from '../impact/launch.ts';
import { listProjectAssets } from '../runs/project-assets.ts';
import type { RunArtifact } from '@open-mercato/cezar-contract';
import { ASSESS_IMPACT_WORKFLOW } from '../workflows/templates.ts';
import { onRunFrames } from './run-frames.ts';
import {
  HistoryCursorError,
  deriveRunContextEvents,
  readEventsAfterLiveCursor,
  readRunHistoryPage,
  readEventsTail,
  validateLiveCursor,
} from '../runs/event-history.ts';
import { readRunUserMessages } from '../runs/user-messages.ts';
import { byLastActivityDesc, compareIsoDesc, lastActivityAt, readRunIndexDiagnostic, readRunIndexFromDisk } from '../runs/run-index.ts';
import { buildTaskPlaceLookup, isPagedRunsIndexQuery, queryRunsIndex, runsIndexCountsShare, sumRunsIndexCounts, type GoalPlaceSource, type RunsIndexCountsShare, type TaskPlaceLookup } from '../runs/runs-index-query.ts';
import { isV2WireEventType } from '../runs/ui-event-sink.ts';
import { onRunDeleted, onRunEvent } from './sse-subscriptions.ts';
import { followActivity, parseActivityRuns } from './workspace-activity.ts';
import {
  countRunDraftImages,
  deleteRunDraftImage,
  deleteRunDraftSurface,
  readRunDraftImage,
  readRunDrafts,
  writeRunDraftImage,
  writeRunDraftSurface,
} from '../runs/drafts.ts';
import {
  draftImageInputSchema,
  draftImageParamSchema,
  draftSurfaceParamSchema,
  DRAFT_MAX_IMAGES,
  runEventsQuerySchema,
  type RunEventsTruncatedFrame,
  runHistoryQuerySchema,
  runIdParamSchema,
  artifactNameParamSchema,
  artifactNestedParamSchema,
  artifactFileQuerySchema,
  artifactsBySubjectQuerySchema,
  startImpactSchema,
  setRunDraftInputSchema,
  repoFileQuerySchema,
  type DeleteDraftResponse,
  harnessProfileSchema,
  harnessPresetInputSchema,
} from '@open-mercato/cezar-contract';
import { setFallbackProviderCheck, toPastedContent, type PastedContent, type RunManager, type StartRunInput } from '../workflows/run.ts';
import {
  createLedger,
  readLedger,
  saveLedger,
} from '../harness/ledger.ts';
import { checkHarnessPublication, createHarnessRoutes, MULTI_MODEL_DISABLED_ERROR } from './harness-routes.ts';
import { loadAgenticConfig } from '../harness/runtime.ts';
import { probeKey, type ModelProber } from '../harness/probe.ts';
import { createProjectProber } from '../harness/probe-transports.ts';
import { commitHarnessHandoff } from '../harness/handoff.ts';
import { providerFamilyOf } from '@open-mercato/cezar-contract';
import { canonicalizeAdvisorRefs } from '../harness/advisor-identity.ts';
import { opencodeSeatingError } from '../harness/reviewer-binding.ts';
import { releaseLedgerIssueClaim } from '../harness/issue-claim.ts';
import { harnessProfileFor } from '../harness/types.ts';
import { HARNESS_FIX_ISSUE, HARNESS_MODELS_LOCKED_ERROR, HARNESS_TEXT_ONLY_ERROR, isHarnessWorkflow, isHarnessWorkflowName } from '../harness/workflows.ts';
import { extractTaskRefs } from '../runs/task-refs.ts';
import {
  foldedLength,
  imageChars,
  MAX_FOLDED_TASK_CHARS,
  MAX_QUEUED_ATTACHMENTS,
  MAX_QUEUED_MESSAGES,
  QUEUED_IMAGES_TOO_LARGE,
  queuedImageChars,
  queuedStackRefusal,
} from '../workflows/queued-bounds.ts';
import { checkoutGitStatus } from '../workflows/landing.ts';
import { deleteUpload, readUpload, writeUpload } from '../uploads.ts';
import { diskHealth } from './disk-health.ts';
import { cachedChildSizes, setLowDiskReclaimer } from '../disk-space.ts';
import { DiskGuard, type DiskGuardStatus } from '../runs/disk-guard.ts';
import { workspaceDiskGuardDeps } from '../runs/disk-guard-workspace.ts';
import { remoteDefaultBranch, staleBaseNote, branchDiff, branchesCheckedOutElsewhere, localBranchExists, folderSizeBytes, pruneOrphans, removeWorktree, resolveBaseRef, worktreeDiff, worktreeDiffStat, WORKTREES_DIR } from '../git-worktree.ts';
import { enforceWorktreeRetention, isIdleReclaimable, previewConfiguredReclaim, previewReclaim, reclaimSelectedWorktrees, selectManualReclaim, storeActivity, worktreesInUse } from '../runs/retention.ts';
import { inUseRefusal, worktreeInUse, worktreeInUseAfterStop } from '../worktree-in-use.ts';
import { worktreeLifecycleRoutes, lifecycleError, withWorktreeMutation } from './worktree-lifecycle.ts';
import { runTagsRoutes, taskTagError, taskTagsWorkspaceRoutes } from './task-tags.ts';
import { resolveTagRefs, TaskTagError } from '../workspace/task-tags.ts';
import { readLifecycleConfigOrDefault, readLifecycleConfigRaw, lifecycleConfigFromRaw, withLifecycleConfigLock, applyLifecycleConfigUpdate, isLifecycleConfigTracked, LifecycleConfigError, TRACKED_CONFIG_ERROR } from '../worktree-lifecycle/config.ts';
import { atomicLifecycleWrite, LifecycleStoreError } from '../worktree-lifecycle/store.ts';
import { validateLifecycleCommand } from '../worktree-lifecycle/templates.ts';
import { setConfigInputSchema, type WorktreeLifecycleInvalidation } from '@open-mercato/cezar-contract';
import { getBranches, getCommit, getDiff, getLog, getRepoInfo, getStatus } from './git.ts';
import {
  collectBranchChanges,
  collectChanges,
  collectCommitChanges,
  collectRunCommits,
  commitAll,
  createOrSwitchBranch,
  imageMimeType,
  isOsOpenableImage,
  listRepoPaths,
  isCommitSha,
  readImageAtRev,
  pushCurrentBranch,
  worktreeGitStatus,
  type GitStatusResult,
  readWorktreePath,
  repoIndexContains,
} from './git-changes.ts';
import { gatedSkillsRepos, loadConfig, resolveArchivedTaskDeleteDays, resolveTaskFinish, resolveWorktreeIdleDays, resolveWorktreeRetention, type CezConfig } from '../config.ts';
import { DEFAULT_RESPONSE_STYLE, DEFAULT_WORK_STYLE } from '../core/global-instructions.ts';
import { BYPASS_PERMISSIONS_HOSTED, bypassPermissionsBlocked } from '../bypass-permissions.ts';
import { findConfigFile } from '../agent-config/catalog.ts';
import { readConfigFile, statConfigPath, writeConfigFile } from '../agent-config/files.ts';
import { type AgentModelDefaults, readAgentModelDefaults } from '../agent-config/models.ts';
import { listAgentConfig } from '../agent-config/service.ts';
import { listConfigFiles, type AgentHomePaths } from '../agent-config/catalog.ts';
import { readAccountIdentity } from '../agent-config/account-identity.ts';
import {
  PROJECT_ID_RE,
  defaultWorkspaceConfig,
  effectiveSkillsAutoUpdate,
  loadWorkspaceConfig,
  workspaceConfigBackupPath,
  workspaceConfigSchema,
  mergeWriteWorkspaceConfig,
  effectiveComposerDefault,
  type WorkspaceConfig,
  type WorkspaceProject,
} from '../workspace/config.ts';
import {
  CONTROL_CHARS_RE,
  DEFAULT_AGENT_ACCOUNT_ID,
  defaultAgentAccountStore,
  isAbsoluteConfigDir,
  loadAgentAccounts,
  mergeWriteAgentAccounts,
  type AgentAccount,
  type AgentAccountStore,
} from '../workspace/agent-accounts.ts';
import {
  defaultAgentProfile,
  listAgentProfiles,
  profileDirState,
  resolveProfileEnvForRoot,
  resolveStoredProfile,
  sameProfileDir,
  selectProfile,
  type ResolvedAgentProfile,
} from '../workspace/agent-profiles.ts';
import { PROFILE_CAPABLE_PROVIDERS, profileEnv, supportsProfiles } from '../core/agent-profiles.ts';
import { withEnvPrefix } from '../core/shell-env.ts';
import {
  allocateProjectSlug,
  clearProjectProbeCache,
  listProjects,
  normalizeProjectTags,
  probeProjectStatus,
  projectListEntry,
  registerProject,
  removeProject,
  shouldRegisterProject,
  type ProjectListEntry,
} from '../workspace/projects.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import {
  candidateKey,
  eligibleFallbackCandidates,
  FallbackPolicyBusyError,
  FallbackPolicyInputError,
  fallbackConsentCurrent,
  getAgentFallbackPolicy,
  getAgentFallbackPolicySync,
  loadFallbackAccounts,
  putAgentFallbackPolicy,
  setManagerTaskAccountsLookup,
  type AgentFallbackCandidate,
} from '../workspace/agent-fallback.ts';
import { mergeWriteWorkspaceUiState, readWorkspaceUiState } from '../workspace/ui-state.ts';
import { checkoutRepo, type CloneRunner } from './checkout.ts';
import { createProjectInputSchema } from '@open-mercato/cezar-contract';
import { createProject, listGithubOwners, type CommandRunner } from './create-project.ts';
import { initGitInFolder } from './init-git.ts';
import { publishToGithub } from './publish-github.ts';
import { GH_LOGIN_MISSING, createDryRunGithubLogin, createGithubLogin, type GithubLogin } from './github-login.ts';
import { suggestRepositories } from './repo-suggestions.ts';
import { ProjectContextError, ProjectContexts, type ProjectContext } from './project-context.ts';
import { fetchRepo, pullRepo, pushRepo, repoSyncStatus, syncRepo, type SyncActionResult } from './repo-sync.ts';
import type { RepoSync } from '@open-mercato/cezar-contract';
import { assessedWithoutChanges, reviewGateEnabled } from '../runs/review-gate.ts';
import { readUiState, uiStatePath } from '../ui-state.ts';
import { agentHomePaths, cezarHomeDir, expandTilde, isAbsolutePath, workspaceConfigPath } from '../paths.ts';
import { renameWithRetry } from '../fs-rename.ts';
import { narrowForRelay, inRelayScope, outsideRelayScope, relayApprovalCurrent, relayDeviceId } from '../relay/scope.ts';
import { PairingStartError, RelayAccountActionError, RelayAddressError, RelayService, pushBlocked } from '../relay/service.ts';
import { agentAccountsEnabled, isLocalOrigin, isLoopbackHostHeader, normalizeHostname, resolveCapabilities } from './capabilities.ts';
import { pickerScript } from './preview/picker-script.ts';
import { createSocketHub, type SocketHub, type WsUpgradeVerdict } from './ws.ts';
import { applyKeepAlive } from './keep-alive.ts';
import { browseDirectory, isInsideBrowseRoot, isLexicallyInsideBrowseRoot, resolveBrowseRoot } from './fs-browse.ts';
import { detectCodeHost, dryRunForge, FORGE_REF_STATUS_MAX, forgetForgeListCache, forgetForgeProject, ForgePrNotFoundError, forgeReads, forgeReadsForProject, forgeReviews, forgeStatuses, forgeTasks, forgeWebRoot, parseRemote, refNumberFromUrl, resolveForge, type ForgeAvailability } from './forge/index.ts';
import { forgeSettingOf, githubHostFor, githubOverrideRefusal } from '../workspace/forge-setting.ts';
import { HOSTED_GITHUB_HOST_REFUSAL, hostedGithubSettingAllowed, withHostedGithub } from '../github-hosts.ts';
import { forgetForgeCliHosts, forgeHosts } from '../workspace/forge-hosts.ts';
import { createDryRunGitlabLogin, createGitlabLogin, type GitlabLogin } from './forge/gitlab/login.ts';
import { checkGitlab, clearGitlabChecks, HOSTED_GITLAB_HOST_REFUSAL } from './forge/gitlab/probe.ts';
import { gitlabLoginNeedsHostConfirmation, hostedGitlabHostAllowed, hostedGitlabSettingAllowed } from '../gitlab-hosts.ts';
import { clearGitlabReads } from './forge/gitlab/reads.ts';
import { createGoalRoutineReconciler } from '../managers/goal-routine-reconcile.ts';
import { onPrClosed, reportPrClosed, reportPrObservation } from './forge/pr-closed.ts';
import { stampEndedPr } from './pr-ended-runs.ts';
import { GH_CHECKS_MAX, GH_SEARCH_MAX } from './github.ts';
import { ensureLaunchKey } from './launch-key.ts';
import { openInTerminal } from './open-in-terminal.ts';
import { AGENT_SETUP_OWNER, agentSetupRoutes, withoutHostPaths } from './agent-setup-routes.ts';
import { countActiveRuns } from './agent-active-runs.ts';
import { probeInstallEnv, type InstallEnv } from './agent-setup.ts';
import {
  agentCliRunner,
  detectOpenTargets,
  openFileInDefaultApp,
  openInApp,
  withResolvedClaudeBin,
} from './open-in-app.ts';
import type { DraftPrOutcome } from './forge/types.ts';
import {
  DEFAULT_TELEMETRY_URL,
  TELEMETRY_POLICY_VERSION,
  deviceSid,
  loadTelemetryConsent,
  reportError,
  setTelemetryConsent,
  telemetryBlockedBy,
  recordTiming,
  track,
} from '../telemetry.ts';
import { automationLabel } from '../feature-telemetry.ts';
import {
  setTelemetryConsentInputSchema,
  telemetryErrorInputSchema,
  telemetryEventInputSchema,
  telemetryPageInputSchema,
  type TelemetryConsentPayload,
} from '@open-mercato/cezar-contract';
import { ProviderRuntimeAuthObserver } from './provider-auth-runtime.ts';
import { registerAuthResume } from './auth-resume.ts';
import { accountWorkedGate, onAccountWorked } from '../core/account-reconnected.ts';
import { MessageReceipts } from './message-receipts.ts';
import type { MessageResponse } from '@open-mercato/cezar-contract';
import {
  providerForActiveRun,
  providerForExistingRun,
  providersRequiredByHarness,
  providersRequiredByWorkflow,
  recordedProfileFor,
  unavailableProviderMessage,
  withSelectedAccounts,
  type ProviderAccountScope,
} from './provider-action-gate.ts';
import {
  ASSET_CACHE_CONTROL,
  INSTALL_FILES,
  SHELL_CACHE_CONTROL,
  BUILD_HINT_HTML,
  assetContentType,
  isSafeAssetFilename,
  readRegularFile,
  resolveGetRequest,
} from './static-ui.ts';

export interface ServerDeps {
  apiUrl?: () => string | undefined;
  /** Register app-owned cleanup for the hosting server lifecycle. */
  onDispose?: (cleanup: () => void) => void;
  repoRoot: string;
  store: RunStore;
  manager: RunManager;
  version: string;
  /** Random identity of this exact server process, used by safe CLI handoff. */
  runtimeId?: string;
  /** Private token from the `0600` runtime lease; authorizes same-user CLI project delivery. */
  runtimeHandoffToken?: string;
  desktopReviewSecret?: string;
  /** Private launch proof shared only with the loopback Vite server. */
  devReviewSecret?: string | undefined;
  devMergeEnabled?: boolean | undefined;
  /** Mutable holder for the async npm-registry update check (#368) —
   *  `latest` appears once the registry answers with a newer version. */
  update?: { latest?: string };
  /** Host the HTTP server binds (default 127.0.0.1). A non-loopback host
   *  implies hosted mode — `capabilities.localHandoff:false`. */
  bindHost?: string;
  /** Workspace-registry id of the boot project (multi-project spec) — plumbed
   *  from `initWorkspace` in src/index.ts. Optional: legacy callers/tests get
   *  a lazy registry lookup by `repoRoot`, falling back to the repo's slug. */
  bootProjectId?: string;
  /** Per-project context map (multi-project spec, step 2.2). Non-boot
   *  `/api/p/:projectId/*` requests resolve their `{store, manager, …}` here,
   *  built lazily on first touch. Optional so legacy callers change nothing —
   *  the default is a registry-backed map; tests inject their own so they can
   *  `disposeAll()` after. The BOOT project never lives in this map: its
   *  context is seeded from `deps.{store,manager}` (which src/index.ts already
   *  recovered/pruned at startup) and the resolver short-circuits to it. */
  contexts?: ProjectContexts;
  webhooks?: WebhookCoordinator;
  webhookPort?: number;
  /** Boot project's shared automation store. `startServer` injects the
   *  coordinator-owned instance so HTTP routes and the scheduler never cache
   *  separate views of the same project files. */
  automationStore?: AutomationStore;
  prepareLifecycle?: PrepareLifecycle;
  /** Workspace-wide parallel-cap semaphore + cached resource config (spec
   *  2026-07-20, step 2.5): the ONE instance boot created, refreshed, and gave
   *  the boot manager — threaded into the default `ProjectContexts` so every
   *  project's RunManager shares it. Step 2.7's `PUT /api/workspace/config`
   *  calls `semaphore.refresh()` after a write. Optional so legacy
   *  callers/tests change nothing. */
  semaphore?: WorkspaceSemaphore;
  /** Workspace-level SSE bus (spec, step 2.8): `project-added` /
   *  `project-removed` / `checkout-progress` plus the host-wide unstamped
   *  `provider-status` event reach `/api/workspace/events` through this.
   *  Optional — createApp builds a private one; inject to emit from outside
   *  the app (tests, future CLI hooks). */
  workspaceEvents?: WorkspaceEventBus;
  /** Hands `startServer` the engine `createApp` built, which arms its timer and drains it. */
  onManagerEngine?: (engine: ManagerEngine) => void;
  /** Starts the routine steps' reconciler after the listener is available. */
  onRoutineChecklistReady?: (start: () => void) => void;
  /** Hands `startServer` the disk guard `createApp` built (spec 2026-11-19-worktree-disk-usage),
   *  which arms its timer; a bare app only reads it. */
  onDiskGuard?: (guard: DiskGuard) => void;
  /** Test seam: inject a pre-built disk guard instead of constructing the default workspace one. */
  diskGuard?: DiskGuard;
  /** The phone relay client. `startServer` starts it; a bare app only answers the routes. */
  relay?: RelayService;
  /** Test seam: the agent backend a manager turn talks to (spec 2026-10-31-managers). */
  managerRunnerFor?: ManagerEngineDeps['runnerFor'];
  /** Test seam: the manager's follow-up coalesce window (`FOLLOWUP_COALESCE_MS`). */
  managerFollowupCoalesceMs?: number;
  /** Test seam: the Questions inbox's providers (spec 2026-11-17-questions-inbox); default the real ones. */
  questionProviders?: { task?: QuestionProvider; manager?: QuestionProvider };
  reviewPublishTask?: ReturnType<typeof createReviewPublishTask>;
  /** Tests inject one off disk; the default lives in `~/.cezar/attention-overrides.json`. */
  attentionOverrides?: AttentionOverrideStore;
  /** Tests inject one off disk; the default lives in `~/.cezar/attention-skips.json`. */
  attentionSkips?: AttentionSkipStore;
  /** Tests inject one off disk; the default lives in `~/.cezar/attention-failure-calls.json`. */
  failureCalls?: FailureCallStore;
  /** Tests inject one off disk; the default lives in `~/.cezar/attention-pr-ends.json`. */
  prEnds?: PrEndMemory;
  /** How `POST /api/projects/checkout` (step 4.3) actually clones. Defaults to
   *  `gh repo clone` (or the `CEZ_DRY_RUN=1` fake) — injected by tests so the
   *  route's guards, cleanup and error surfacing are exercised for real
   *  against real temp dirs, without a network or a `gh` binary. */
  cloneRunner?: CloneRunner;
  /** How `POST /api/projects/create` and `GET /api/projects/github-owners`
   *  run `git`/`gh` (spec 2026-09-29-create-new-project). Defaults to real
   *  commands (or the `CEZ_DRY_RUN=1` fake); injected by tests. */
  projectCommandRunner?: CommandRunner;
  /** Host-wide model discovery service. Tests inject a deterministic adapter. */
  modelCatalog?: RunnerModelCatalog;
  /** Harness binding preflight. Tests inject deterministic readiness verdicts. */
  harnessProber?: ModelProber;
  /** Host-wide provider authentication discovery. Tests inject deterministic probes. */
  providerAuth?: ProviderAuthService;
  /** Global provider enablement preferences. Tests may inject an in-memory store. */
  workspaceConfig?: {
    load: typeof loadWorkspaceConfig;
    mergeWrite: typeof mergeWriteWorkspaceConfig;
  };
  /** Shared runtime rejection observer. The CLI injects the instance already
   *  watching the boot store before recovery; createApp builds one for legacy
   *  callers and tests. */
  providerRuntimeAuth?: ProviderRuntimeAuthObserver;
  /** Local terminal handoff for provider-owned login. */
  openTerminal?: typeof openInTerminal;
  /** When Connect re-checks the login it opened (`LOGIN_WATCH_OFFSETS_MS`); tests pass `[]`. */
  loginWatchOffsetsMs?: readonly number[];
  /** Hand a local FILE (or folder) to the OS default app. Injected so the account-file open route
   *  is testable without actually launching an editor. */
  openFile?: typeof openFileInDefaultApp;
  /** Hand a folder to a detected app by target id — editor, file manager, or `terminal`, which
   *  reaches `openInTerminal`. Injected for the same reason as the two above: a test that reaches
   *  this for real opens a window on the developer's machine (#820). */
  openApp?: typeof openInApp;
  /** The GitHub device flow behind `/github/login` (spec 2026-10-26-first-run-onboarding). Tests
   *  inject a fake; `CEZ_DRY_RUN=1` gets one that approves itself. */
  githubLogin?: GithubLogin;
  /** The `glab` sign-in behind `/code-host/login`. */
  gitlabLogin?: GitlabLogin;
  /** Hand the device-flow page to the default browser. Injected so the route is testable without
   *  opening a window on the developer's machine. */
  openUrl?: typeof openFileInDefaultApp;
  /** Process-wide Open Mercato skills update detector. Injected in tests and
   * shared by every workspace route/project; createApp owns the default. */
  skillsUpdate?: SkillsUpdateService;
  /** The project/workspace secret store (spec 2026-10-10-project-secrets-vault-options). Tests
   *  inject one with a fake keychain; the default reads the OS keychain or a key file. */
  secrets?: SecretStore;
  /** The cockpit's own updater (`/api/v1/workspace/self-update`, src/self-update/). Built by
   *  the CLI, which knows the entry file, the port and how to restart; absent in tests and for
   *  bare `createApp` callers, where the family answers a read-only "not available" status. */
  selfUpdate?: SelfUpdateService;
  /** The cockpit build id sent as `x-cezar-build`; defaults to the one stamped in `web/dist`
   *  at boot. Tests pin it (null = no header). */
  webBuildId?: string | null;
  /** The builds on disk now, sent as `x-cezar-disk-build` / `x-cezar-server-disk` (item-c8c69a).
   *  Defaults to a mtime-gated re-read of `web/dist` and this module's dist stamp; tests inject it. */
  diskBuild?: () => DiskBuild;
  /** cezar's own GitHub star count behind `GET /api/v1/star-count` (the cockpit's ⭐ ask).
   *  Defaults to a reader that asks github.com at most once per ten seconds, paced to GitHub's rate limit, and caches the answer
   *  under `~/.cache/cez/`; tests inject their own so no suite ever reaches the network. */
  starCount?: { read(): Promise<StarCountPayload> };
  /** The Design Mode proxies behind `POST /api/v1/preview/design-proxy` (src/server/preview/).
   *  Injected by tests that need to close the listeners they opened. */
  designProxies?: DesignProxies;
  /** WebSocket subscription hub (`/api/v1/ws`, src/server/ws.ts). `createApp`
   *  only registers topics on it — `startServer` builds one and attaches it
   *  to the HTTP server it binds. Optional so legacy callers/tests change
   *  nothing: no hub, no topics, and the HTTP surface is byte-identical. */
  socketHub?: SocketHub;
  /** The task terminal's session registry. Injectable so route tests drive a fake PTY. */
  terminalSessions?: TerminalSessions;
  /** Inline account reconnect's login sessions; tests inject a fake. */
  loginSessions?: LoginSessionManager;
  /** What the first-run page's install commands are chosen from. Injectable so a route test probes nothing. */
  agentSetupProbeEnv?: () => Promise<InstallEnv>;
  /** The npm lookup behind the setup sheet's "update available"; tests inject one that fetches nothing. */
  latestAgentVersions?: LatestVersions;
  /** The host-telemetry sampler behind the `host` topic and the `/workspace/host-usage` route.
   *  Defaults to the process-wide singleton; injectable so tests can drive a frame shape (a
   *  container object, for instance) that CI machines do not have. */
  hostSampler?: HostSampler;
  /** Re-arm the workspace automation timer after definition mutations. */
  automationsChanged?: () => void;
}

function matchesPrivateToken(received: string | undefined, expected: string | undefined): boolean {
  if (received === undefined || expected === undefined) return false;
  const receivedBytes = Buffer.from(received);
  const expectedBytes = Buffer.from(expected);
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes);
}

/** Legacy destructive callers must opt into the recoverable operation API before mutation. */
async function legacyLifecycleGate(project: ProjectContext, runId: string): Promise<boolean> {
  if (project.manager.lifecycle) return project.manager.lifecycle.requiresGate(runId);
  // Older embedded callers/test doubles have no coordinator; configured hooks still fail closed.
  const { config } = await readLifecycleConfigOrDefault(project.root);
  return config.afterCreate.length > 0 || config.beforeRemove.length > 0;
}
const LIFECYCLE_ENDPOINT_REQUIRED = 'Worktree scripts require a lifecycle operation; use /worktree-lifecycle/operations';

async function legacyWorktreeMutation<T>(project: ProjectContext, runId: string, mutate: () => Promise<T>): Promise<T> {
  if (await legacyLifecycleGate(project, runId)) throw new Error(LIFECYCLE_ENDPOINT_REQUIRED);
  // Unconfigured projects retain their original path without requiring writable lifecycle state.
  return withWorktreeMutation(project, runId, mutate);
}

async function removeTaskWorktree(repoRoot: string, { worktreePath, branch }: Pick<RunRecord, 'worktreePath' | 'branch'>): Promise<void> {
  if (!worktreePath) return;
  await removeWorktree(repoRoot, worktreePath, branch);
  if (existsSync(worktreePath)) throw new Error('Worktree removal did not complete');
}

// ---- project-scoped routing (multi-project spec, step 2.2) -----------------

/** Hono env for the mirrored project-route table: the scope resolver puts the
 *  request's `ProjectContext` on the context, handlers read `c.get('project')`. */
type ProjectApiEnv = { Variables: { project: ProjectContext } };

/** `projectId` gate at the route boundary (spec "Project identity"): the slug
 *  shape or the reserved `default` alias — validated BEFORE touching any map
 *  or path. (`default` matches the slug regex too; the literal keeps the
 *  contract explicit.) */
const projectIdSchema = z.union([z.literal('default'), z.string().regex(PROJECT_ID_RE)]);

/** Agent-account bodies (spec 2026-07-29-agent-profiles). Bounds mirror `agentProfileSchema` in
 *  src/workspace/config.ts exactly, so a value these accept can never be degraded away by the
 *  next load's `.catch`. The id is allocated server-side and is never a request field. */
const createAgentProfileSchema = z.object({
  provider: z.enum(PROVIDER_IDS),
  label: z.string().trim().max(200).optional(),
  configDir: z.string().trim().min(1).max(4096).optional(),
  /** cezar makes the folder itself (spec 2026-11-24-add-account-in-cockpit); no `configDir`. */
  managed: z.literal(true).optional(),
}).strict().refine(
  (value) => (value.configDir === undefined) === (value.managed === true),
  'send configDir, or managed: true',
);

/** `POST …/agent-profiles/:id/open` — a catalog id (or `folder`) plus an optional open target. */
const openAgentAccountFileSchema = z.object({
  file: z.string().min(1).max(200),
  target: z.string().min(1).max(64).optional(),
}).strict();

const updateAgentProfileSchema = z.object({
  label: z.string().trim().max(200).optional(),
  configDir: z.string().trim().min(1).max(4096).optional(),
}).strict().refine(
  (value) => value.label !== undefined || value.configDir !== undefined,
  'send label or configDir',
);

/** `PUT …/agent-profiles/selection` — which account a project uses for one provider. `null`
 *  clears it back to the discovered account. */
const selectAgentProfileSchema = z.object({
  /** `null` targets the machine-wide default rather than one repo. */
  projectId: z.string().min(1).max(64).nullable(),
  provider: z.enum(PROVIDER_IDS),
  profileId: z.string().max(64).nullable(),
}).strict();

/** The hosted-mode refusal, worded like the agent-config one it mirrors. */
const hostedProfileRefusal = {
  error: 'agent accounts are disabled in hosted mode; set CEZ_REMOTE_AGENT_ACCOUNTS=1 only behind an authenticated perimeter',
};

const hostedProfileOpenRefusal = {
  error: 'opening account files is disabled in hosted mode; open them directly on the machine hosting cezar',
};

/**
 * Allocate a profile id from the label (or, with no label, the folder name).
 *
 * Reuses the project allocator's shape, and deliberately its reserved set too: `default` is the
 * discovered profile here exactly as it is the boot alias there, so a folder called `default/`
 * becomes `default-2` and can never shadow it.
 */
function allocateAgentProfileId(source: string, taken: Iterable<string>): string {
  // `allocateProjectSlug` already basenames its argument and enforces the shared
  // `^[a-z0-9][a-z0-9-]{0,63}$` shape, so `~/.claude-klaudiusz` slugs to `claude-klaudiusz`.
  return allocateProjectSlug(source, taken);
}

/** In-flight `POST /runs/:id/pr` publishes, keyed by data dir + run id. */
const prPublishes = new Map<string, Promise<{ outcome: DraftPrOutcome; branch: string }>>();

const providerParamSchema = z.enum(PROVIDER_IDS);
const providerEnabledSchema = z.object({ enabled: z.boolean() }).strict();
const providerRetrySchema = z.object({
  authFailureId: z.string().min(1).max(128),
}).strict();

const automationCreateSchema = automationEditableSchema.extend({ enable: z.boolean().optional(), report: automationReportSchema.optional() });
const automationUpdateSchema = automationEditableSchema.extend({ expectedRevision: z.number().int().positive(), startFromNow: z.boolean().optional() });
// Keep the full schema-derived inputs named in Hono's emitted route table (TS7056).
interface AutomationCreateBody extends z.input<typeof automationCreateSchema> {}
interface AutomationUpdateBody extends z.input<typeof automationUpdateSchema> {}
const automationCreateBodySchema: z.ZodType<z.output<typeof automationCreateSchema>, AutomationCreateBody> = automationCreateSchema;
const automationUpdateBodySchema: z.ZodType<z.output<typeof automationUpdateSchema>, AutomationUpdateBody> = automationUpdateSchema;
const automationCheckRequestSchema = z.object({ mode: z.enum(['preview', 'execute']) }).strict();
const automationLogQuerySchema = z.object({
  automationId: z.string().optional(),
  result: automationLogResultSchema.optional(),
  event: automationEventSchema.optional(),
  since: z.string().datetime().optional(),
  cursor: z.coerce.number().int().positive().optional(),
  // Optional, not `.default(100)`: `AutomationStore.logs` already clamps `limit ?? 100` into
  // 1..100, so the default here was a second copy of it — and a defaulted key is REQUIRED in the
  // request type `queryZodValidator` publishes (see validators.ts on why the request side falls
  // back to the schema's output), which would have made every caller send a `?limit=` this route
  // never needed.
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/** A failed run the cockpit still flags: Now's "Needs you" `failed` row (web `now-model.ts`
 *  `needsYouReason`) — not archived, not scheduled to resume, not an idle close or open question. */
function flaggedFailed(run: RunRecord): boolean {
  return run.status === 'failed' && !run.archived && !run.autoResumeAt && run.awaitingAnswerSince === undefined
    && run.idleClosedAt === undefined && !run.worktreeLifecycle?.needsAttention;
}

/** A by-hand schedule launch that started no run, in words that say why (telemetry 411fac74:
 *  "see the execution log" alone sent the user elsewhere for the one line that mattered). */
function launchFailedMessage(outcome: { reason?: string }): string {
  return outcome.reason ? `the launch failed: ${outcome.reason}` : 'the launch failed — see the execution log';
}

const SCRIPT_AGENT_REFUSAL = 'An agent cannot enable an automation that runs a script: it stays paused until you enable it in the cockpit.';
const SCRIPT_APPROVAL_REQUIRED = 'Enable this automation in the local cockpit to approve its script before running it.';
const withoutPins = <T extends { pins?: unknown; pinsByProject?: unknown }>(prepare: T): Omit<T, 'pins' | 'pinsByProject'> => { const { pins: _pins, pinsByProject: _byProject, ...rest } = prepare; return rest; };
function clearScriptChange(store: ProjectContext['automationStore'], id: string): void {
  if (store.state(id)?.scriptChange) store.setState(id, (state) => ({ ...state, scriptChange: undefined }));
}

function automationScriptNeedsApproval(definition: AutomationDefinition, store: AutomationStore): boolean {
  const change = store.state(definition.id)?.scriptChange;
  return scriptNeedsApproval(definition.prepare, change) || Boolean(change && stepsRunCommands(definition.task.steps));
}

/** A checkout's forge identity for a one-run routine's `CEZ_PROJECTS` and item routing. */
const repoSlugOf = checkoutRepoIdentity;

function editableAutomation(definition: AutomationDefinition) {
  return {
    name: definition.name,
    description: definition.description,
    enabled: definition.enabled,
    kind: definition.kind,
    events: definition.events,
    intervalSeconds: definition.intervalSeconds,
    filters: definition.filters,
    trackerTrigger: definition.trackerTrigger,
    schedule: definition.schedule,
    ...(definition.schedules ? { schedules: definition.schedules } : {}),
    // A schedule edit without a zone unpins it (store.update), so every rewrite must carry it.
    ...(definition.timeZone ? { timeZone: definition.timeZone } : {}),
    task: definition.task,
    // Explicit, so a pause or an enable keeps the script: `store.update` merges over the stored row.
    prepare: definition.prepare,
  };
}

type ScriptNotMoved = AutomationScriptNotMoved;
type AutomationWriteBody = { automation: AutomationDefinition; scriptsNotMoved?: ScriptNotMoved[] };

/** Reuse the body name across write routes to keep AppType's declaration bounded. */
function automationWriteReply<Status extends 200 | 201>(c: Context, automation: AutomationDefinition, status: Status, scriptsNotMoved: readonly ScriptNotMoved[] = []): Response & TypedResponse<AutomationWriteBody, Status, 'json'> {
  const body: AutomationWriteBody = { automation, ...(scriptsNotMoved.length ? { scriptsNotMoved: [...scriptsNotMoved] } : {}) };
  return c.json(body, status);
}

/** One row of the mirrored project-route table. */
export interface ProjectRouteInfo {
  method: string;
  /** Path relative to the mount — `/runs/:id`, not `/api/runs/:id`. */
  path: string;
}

/**
 * The public API surface (spec 2026-07-23-independent-server-web-packages).
 *
 * Every route lives under this one prefix. The unversioned `/api/*` spelling the cockpit used
 * to speak was removed once the whole API was reachable here — carrying two spellings meant two
 * surfaces to keep working, and only one of them could be the typed contract. Bumping to `v2`
 * means mounting a second table beside this one, not editing route paths.
 */
const V1_PREFIX = '/api/v1';

/** Project scoping inside the versioned surface. The version is the OUTER dimension, so a
 *  consumer picks its API version once and then addresses projects inside it. */
const V1_SCOPED_PREFIX = `${V1_PREFIX}/p/:projectId`;

/**
 * The project-scoped route table of a `createApp()` app, derived from its actual registrations
 * (so it can never drift from the code): every method+path mounted under
 * `/api/v1/p/:projectId/…`, minus the scope-resolver middleware (method ALL), deduped. The
 * alias-parity suite iterates this to assert `/api/v1/<path>` ≡ `/api/v1/p/<boot>/<path>` ≡
 * `/api/v1/p/default/<path>`.
 */
export function projectRouteManifest(app: Hono): ProjectRouteInfo[] {
  const seen = new Set<string>();
  const manifest: ProjectRouteInfo[] = [];
  for (const route of app.routes) {
    if (route.method === 'ALL' || !route.path.startsWith(`${V1_SCOPED_PREFIX}/`)) continue;
    const path = route.path.slice(V1_SCOPED_PREFIX.length);
    const key = `${route.method} ${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    manifest.push({ method: route.method, path });
  }
  return manifest;
}

/** 409 body for every managers route under `CEZ_MANAGERS=0`. */
const MANAGERS_OFF = 'managers are disabled — unset CEZ_MANAGERS (or remove CEZ_MANAGERS=0) to enable them';

/** 409 body for the inbox mutators while the follow-up inbox is off (#471). */
const FOLLOWUPS_OFF = 'the follow-up inbox is disabled — set CEZ_FOLLOWUPS=1 to enable it';

/** 409 body for every automations route while GitHub automations are off (#801). */
const AUTOMATIONS_OFF = 'Automations are off — this cockpit was started with CEZ_AUTOMATIONS=0';

/** 409 body for every dispatch route while task dispatch is off (spec 2026-09-10-dispatch). */
const DISPATCH_OFF =
  'dispatch is disabled on this cockpit (CEZ_DISPATCH=0) — the operator turned it off. Do not substitute sub-agents or do the delegated work yourself: stop and report that dispatch is disabled.';

// ---- variant-compare response shapes (spec 010) ----------------------------
// Named and exported so `api-types.test.ts` can drift-guard the cockpit's
// hand-mirrored copies (`web/app/src/api/types.ts`) against the real thing.

/** One column of `GET /api/groups/:groupId`. NOTE: `diffStat` here is the raw
 *  `git diff --stat` text (worktreeDiffStat), NOT the numeric `RunRecord.diffStat`. */
/** `GET /api/projects` (multi-project spec) — the workspace registry with
 *  per-root status probes. Absolute `root`s belong HERE (same-origin, behind
 *  the cockpit) and are deliberately never mirrored into the CORS-open
 *  `/api/health` payload (#431 — see the health route). Never 404s. */
export interface ProjectsResponse {
  projects: ProjectListEntry[];
  bootProject: string;
  projectsDir: string;
}

/** `POST /api/projects` (multi-project spec, step 4.2) — the folder-browser
 *  dialog's commit step. The entry carries the same `status`/`branch` probe
 *  `GET /api/projects` attaches, so the cockpit sees one project shape.
 *  `error` is present ONLY on the 409 (already registered), where `project` is
 *  the EXISTING entry — the dialog navigates to it instead of dead-ending. */
export interface RegisterProjectResponse {
  project: ProjectListEntry;
  error?: string;
}

/** `DELETE /api/projects/:projectId` (multi-project spec, step 4.4) — the
 *  Projects settings pane's Remove. DEREGISTRATION ONLY: the entry leaves
 *  `~/.cezar/config.json` and nothing under the project root is read, moved or
 *  deleted. `removed` is always true on a 200 (the failure paths are 404/409). */
export interface RemoveProjectResponse {
  removed: true;
  id: string;
}

/** `PATCH /api/projects/:projectId` (spec 2026-07-22-per-project-concurrency)
 *  — sets or clears a project's per-project `maxParallel`. The entry carries
 *  the same `status`/`branch` probe `GET /api/projects` attaches, so the
 *  cockpit sees one project shape. `null` in the request clears the override
 *  back to "inherit the workspace cap". */
export interface UpdateProjectResponse {
  project: ProjectListEntry;
}

/** One reply shape for the login-session routes: the session, or `{ error, command? }`. */
function loginSessionReply(c: Context, result: LoginSessionResult, phone: boolean) {
  if (result.ok) return c.json(phone ? phoneSafeSession(result.session) : result.session, 200);
  return c.json({ error: result.error, ...(result.command ? { command: result.command } : {}) }, result.status);
}

// ---- workspace SSE (multi-project spec, step 2.8) --------------------------

/** Workspace-level event names carried ONLY on `GET /api/workspace/events`
 *  (never on the per-project streams): registry mutations, the GUI-clone
 *  progress feed (step 4.3), and host-wide unstamped provider status. */
export type WorkspaceEventName =
  | 'project-added'
  | 'project-removed'
  /** A project's Code host changed: payload `{ id }`, re-read the registry. */
  | 'project-updated'
  | 'checkout-progress'
  | 'provider-status'
  | 'agent-login'
  | 'account-reconnected'
  | 'automation-change'
  | 'tracker-changed'
  | 'worktree-lifecycle'
  | 'manager-change'
  | 'manager-message'
  | 'manager-delta'
  | 'phone-pairing'
  /** The attention list may have changed (spec 2026-11-23-needs-you-triage): payload `{}`, re-read it. */
  | 'attention-change'
  /** A workspace's goals changed (created, edited, a task or routine linked or unlinked, done,
   *  deleted): payload `{ managerId }`, re-read its goals (spec 2026-11-26-manager-workspace). */
  | 'goal-change'
  /** Workspace disk guard / manual reclaim state changed: payload `{}`, re-read `/workspace/disk-guard`. */
  | 'disk-guard';

/**
 * The in-process bus for workspace-level SSE events. The registry-mutating
 * routes (`POST /api/projects` — step 4.2, emits `project-added` for a
 * genuinely new entry; `DELETE /api/projects/:projectId` — step 4.4) and the
 * checkout flow (step 4.3) call `emit()`; runtime provider auth observation
 * emits host-wide `provider-status`; every open `/api/workspace/events` stream
 * relays the event verbatim under its name. Injectable via
 * `ServerDeps.workspaceEvents` so tests (and any out-of-createApp emitter) can
 * drive the stream.
 */
export class WorkspaceEventBus {
  private readonly listeners = new Set<(event: WorkspaceEventName, data: unknown) => void>();

  emit(event: WorkspaceEventName, data: unknown): void {
    for (const listener of [...this.listeners]) listener(event, data);
  }

  /** Subscribe; returns an unsubscribe. */
  on(listener: (event: WorkspaceEventName, data: unknown) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** streamSSE with the anti-buffering contract (#424): hono's own header is a
 *  bare `no-cache`, which lets an intermediary (reverse proxy, compression
 *  middleware, corporate MITM) transform-buffer the stream — the client then
 *  sees a silently frozen transcript while the server keeps writing. Headers
 *  are set on the returned Response because hono's helper overwrites
 *  `Cache-Control` set via `c.header()` before it. */
const streamSSENoBuffer: typeof streamSSE = (c, cb, onError) => {
  const res = streamSSE(c, cb, onError);
  res.headers.set('Cache-Control', 'no-cache, no-transform');
  res.headers.set('X-Accel-Buffering', 'no');
  return res;
};

const pickSchema = z.object({
  runId: z.string().min(1),
});

const planSchema = z.object({
  // Same bound as `createRunInputSchema.task` — this flows into `planChain` (#429).
  task: z.string().trim().min(1).max(100_000, 'must be at most 100000 characters'),
});

// A saved workflow carries full `steps` OR the builder's `skills` stack
// (spec 012). `overwrite: true` is the builder's Save on an existing file —
// the GUI asks first; a plain POST still refuses to clobber.
const saveWorkflowSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    // Written into a YAML file on disk (#429) — a workflow description is a
    // short blurb, so a 2k cap is generous without allowing a file-bloat write.
    description: z.string().max(2_000, 'must be at most 2000 characters').optional(),
    steps: z.array(workflowStepSchema).min(1).max(8).optional(),
    skills: z.array(z.string().trim().min(1)).min(1).max(8).optional(),
    overwrite: z.boolean().optional(),
  })
  .refine((b) => Boolean(b.steps) !== Boolean(b.skills), {
    message: 'provide either "steps" or "skills", not both',
  });

// A NAMED body type: the inlined graph union tips `AppType` past TS7056's serialization limit.
// Validation is unchanged — this is the same schema object.
const graphBodySchema = workflowGraphSchema as unknown as z.ZodType<WorkflowGraph, WorkflowGraphBody>;
// The cast is sound only while the named type and the schema's input agree, both ways.
type GraphBodyMatches = [WorkflowGraphBody, z.input<typeof workflowGraphSchema>] extends [z.input<typeof workflowGraphSchema>, WorkflowGraphBody] ? true : false;
const graphBodyMatches: GraphBodyMatches = true;
void graphBodyMatches;
const validateGraphSchema = z.object({ graph: graphBodySchema });
// Named for the same reason: the inlined action union is the managers family's largest body (TS7056).
interface ManagerProposeActionBody extends z.input<typeof managerProposeActionInputSchema> {}
const managerProposeActionBodySchema = managerProposeActionInputSchema as unknown as z.ZodType<z.output<typeof managerProposeActionInputSchema>, ManagerProposeActionBody>;
type ProposeBodyMatches = [ManagerProposeActionBody, z.input<typeof managerProposeActionInputSchema>] extends [z.input<typeof managerProposeActionInputSchema>, ManagerProposeActionBody] ? true : false;
const proposeBodyMatches: ProposeBodyMatches = true;
void proposeBodyMatches;
const saveGraphSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(2_000, 'must be at most 2000 characters').optional(),
  graph: graphBodySchema,
  overwrite: z.boolean().optional(),
});

const parseWorkflowSchema = z.object({
  yaml: z.string().min(1).max(100_000),
});

// Small GUI preferences persisted in `.ai/cezar/ui-state.json` (files, not a
// DB): today just the last-used task source, so the form preselects what you
// actually run. Unknown keys pass through — future prefs won't need a schema
// dance.

/** Entry cap on the `skillUsage` map (#408). A real skill catalog is dozens of entries; this
 *  bounds the ui-state.json write without ever rejecting a legitimate one. */
const SKILL_USAGE_MAX_ENTRIES = 200;

// Belt-and-braces cap on the number of top-level ui-state keys so a
// `.passthrough()` schema can't accumulate an unbounded key set (#429). Very
// generous for GUI prefs; over-limit is a 400, never a silent strip. Shared by
// BOTH ui-state routes (per-repo and workspace) via `parseUiStateBody`.
const UI_STATE_MAX_KEYS = 200;

/** Settings → Appearance (redesign R6): accent + density + reading width. ONE
 *  schema for both ui-state files — per-repo (the legacy home, kept so an older
 *  cezar in the same repo still honours it) and workspace
 *  (`~/.cezar/ui-state.json`, its post-migration home — multi-project spec,
 *  Data Model).
 *
 *  Every key is `.optional()` so an older ui-state.json parses unchanged, but
 *  each one must be listed HERE: the enclosing `workspaceUiStateSchema` is
 *  `.passthrough()` at the top level only, so an unlisted key inside
 *  `appearance` is stripped by zod and then wiped from the file by the shallow
 *  merge-on-write. The cockpit adopts the PUT response as authoritative, so a
 *  stripped key does not merely fail to persist — it visibly reverts the
 *  control the user just touched. Adding an appearance preference means adding
 *  it here in the same change. */
const appearanceSchema = z.object({
  accent: z.enum(['lime', 'violet']).optional(),
  density: z.enum(['comfortable', 'compact', 'ultra']).optional(),
  width: z.enum(['narrow', 'wide']).optional(),
});

const uiStateSchema = z
  .object({
    // `null` clears the recorded choice — the composer's "no skill, no workflow" state,
    // which is a plain quick-task run. Written through to the file like any other value, so an
    // older cockpit reading it falls back to its own default instead of restoring a stale skill.
    lastTask: z
      .object({
        source: z.enum(['workflow', 'skill']),
        ref: z.string().min(1).max(200),
      })
      .nullable()
      .optional(),
    // Composer picker recency (newest first, capped) + the remembered worktree
    // choice for single-skill runs. Additive prefs, like the rest of ui-state.
    recentSources: z
      .array(
        z.object({
          source: z.enum(['workflow', 'skill']),
          ref: z.string().min(1).max(200),
        }),
      )
      .max(50)
      .optional(),
    lastWorktree: z.boolean().optional(),
    lastAutonomous: z.boolean().optional(),
    lastGenerateFollowups: z.boolean().optional(),
    // Default team-skill curation belongs to this repo's ui-state, never the workspace state.
    importedSkills: z.array(z.string().min(1).max(200)).max(UI_STATE_MAX_KEYS).optional(),
    disabledSkills: z.array(z.string().min(1).max(200)).max(UI_STATE_MAX_KEYS).optional(),
    // Skill selection frequency (#408): name → times chosen, incremented on a successful run
    // start from EITHER composer (`/new`'s SourcePill and the follow-up `SkillsPicker`). Drives
    // the shared `orderSkillsByUsage` sort (web/app/src/lib/skills.ts) so both pickers float the
    // skills a user actually reaches for above the rest, within the existing project-first
    // grouping. ADDITIVE, like the rest of ui-state — the client always PUTs the whole map
    // because the top-level merge below is shallow.
    //
    // Bounded on all three axes (key length, value, entry count) like every neighbour here: this
    // map is written straight to `ui-state.json`, which the cockpit GETs on every load and this
    // route re-reads on every PUT, so an unbounded map is an unbounded file write. Keys are skill
    // names (`.min(1).max(200)`, matching `lastTask.ref`); SKILL_USAGE_MAX_ENTRIES sits far above
    // any real catalog while capping the file at a few tens of KB.
    skillUsage: z
      .record(z.string().min(1).max(200), z.number().int().min(0).max(1_000_000))
      .refine((usage) => Object.keys(usage).length <= SKILL_USAGE_MAX_ENTRIES, {
        message: `skillUsage must have at most ${SKILL_USAGE_MAX_ENTRIES} entries`,
      })
      .optional(),
    // Runs area presentation (#348): the sidebar-list + detail pane, or the
    // full-width table ("task manager") view.
    runsView: z.enum(['list', 'table']).optional(),
    // Saved Multi-model role lineups. The composer normalizes older entries on
    // read; new writes stay bounded and fully shaped at the API boundary.
    harnessPresets: z.array(harnessPresetInputSchema).max(20).optional(),
    // The GitHub tab's last-selected sub-tab (#417): issues or PRs. ADDITIVE — an old
    // ui-state.json without the key behaves as the default (issues).
    githubView: z.enum(['issues', 'prs']).optional(),
    // The GitHub tab's list order: newest first (what `gh` returns) or oldest first, for working
    // the backlog from the long-waiting end. ADDITIVE, like `githubView` above — an old
    // ui-state.json without the key behaves as the default (newest), and the sort is applied
    // client-side, so this key changes presentation only, never what `GET /github` fetches.
    githubSort: z.enum(['newest', 'oldest']).optional(),
    automationList: automationListPreferencesSchema.optional(),
    // Settings → Appearance (redesign R6): accent + density. ADDITIVE — the theme itself
    // stays in the browser (`cez-theme` localStorage, pre-paint). The cockpit always PUTs
    // the whole object because the top-level merge below is shallow.
    appearance: appearanceSchema.optional(),
    // Follow-up prompt templates (#413): reusable snippets insertable into the GitHub hand-over
    // and Inbox follow-up composers. Absent → the client's built-in defaults; present (even `[]`)
    // is the user's own edited list, from Settings → Prompt templates. Additive, like the rest of
    // ui-state — the cockpit is the only writer, so validation stays generous but bounded.
    promptTemplates: z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          label: z.string().trim().min(1).max(80),
          text: z.string().trim().min(1).max(PROMPT_TEMPLATE_TEXT_MAX),
          // Skill names this template auto-applies for. Optional and additive: templates
          // written before this key existed keep validating, and stay manual-only.
          skills: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
        }),
      )
      .max(50)
      .optional(),
    // Skills promo banner (#391): set once the cockpit banner is dismissed, never unset.
    // Server-persisted (not a cookie) so the "shown once" promise holds across browsers.
    // Retained for backward compatibility — the banner is gone; `.passthrough()` would preserve
    // the key regardless, but keep it typed.
    dismissedSkillsBanner: z.boolean().optional(),
  })
  .passthrough();

// Editable titles (#389), and the initial prompt while the run is still queued
// (#472 — rejected with 409 on any other status by the handler).
const patchRunSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  task: z.string().trim().min(1).max(100_000).optional(),
});

// `POST /runs/:id/pr`: `draft` defaults to true — a bodyless POST still opens the draft PR every
// caller got before the flag existed (the review gate's Draft PR); the run header's Create PR asks
// for a ready-for-review one with `draft: false`.
const createPrSchema = z.object({ draft: z.boolean().optional() });

// Session commit (redesign R5 — §"Git/session API additions").
const gitCommitSchema = z.object({
  message: z.string().trim().min(1, 'must not be empty').max(5_000),
});

// "Open in…" (#open-in / #365): `target` selects the app; `path` (optional, worktree-relative)
// narrows the target's own worktree/repo-root default to one file — used by the diff pane's
// "open in default app" action for images. Containment is re-checked server-side via
// `readWorktreePath`; this schema only shapes the request.
const openInSchema = z.object({
  // A short bound (#429): matched against a downstream allowlist, so an editor id is never long.
  target: z.string().trim().min(1, 'target required').max(200),
  path: z.string().max(1_000).optional(),
});

// Attachment-carrying bodies validate with the CONTRACT's `attachmentListSchema` (#950) —
// images plus the short PDF/TXT/MD allowlist, ~5 MB each once base64-decoded. Imported rather
// than mirrored here, so the wire cannot drift from what the cockpit compiles against.
// The contract's own schema: a hand-kept copy here missed `askRequestId` (Questions inbox spec).
const messageSchema = messageInputSchema;

// Run ids are unique across projects, so one workspace-wide receipt book serves every mount.
const messageReceipts = new MessageReceipts<MessageResponse>();
const continueReceipts = new MessageReceipts<ContinueResponse>();
const managerSendReceipts = new MessageReceipts<ManagerSendResponse>();

// PATCH semantics are load-bearing here: an omitted field keeps its current value.
// In particular, the cockpit edits text without re-uploading existing attachments.
const queuedMessagePatchSchema = z
  .object({
    text: z.string().max(100_000).optional(),
    images: attachmentListSchema.optional(),
  })
  .refine((m) => m.text !== undefined || m.images !== undefined, {
    message: 'message edit needs text or attachments',
  });

function foldedTask(task: string, stack: Array<{ text: string }>): string {
  return [task, ...stack.map((m) => m.text)]
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join('\n\n');
}

/** A message's attachments as engine content, staged uploads read back from the store
 *  (telemetry 7054e5f2). A string is the refusal: `ATTACHMENT_UPLOAD_MISSING` when a referenced
 *  upload is gone (the composer re-stages), or the image budget — images reach the provider
 *  inline in one turn, so references count toward it too. */
/** The stored or inline bytes of a message's attachments, or the refusal to answer with. */
function readAttachments(entries: AttachmentEntry[]): AttachmentInput[] | string {
  const out: AttachmentInput[] = [];
  let imageChars = 0;
  for (const entry of entries) {
    const attachment = 'data' in entry ? entry : readUpload(entry.uploadId);
    if (!attachment) return ATTACHMENT_UPLOAD_MISSING;
    if (isImageMediaType(attachment.mediaType)) imageChars += attachment.data.length;
    out.push('data' in entry || !entry.name ? attachment : { ...attachment, name: entry.name });
  }
  if (imageChars > MAX_ATTACHMENTS_TOTAL_BASE64) return ATTACHMENT_IMAGES_TOO_LARGE;
  return out;
}

function resolveAttachments(entries: AttachmentEntry[]): PastedContent[] | string;
function resolveAttachments(entries: AttachmentEntry[] | undefined): PastedContent[] | undefined | string;
function resolveAttachments(entries: AttachmentEntry[] | undefined): PastedContent[] | undefined | string {
  if (entries === undefined) return undefined;
  const read = readAttachments(entries);
  return typeof read === 'string' ? read : read.map(toPastedContent);
}

// Agent screenshots and user attachments: what the run manager persisted out of tool results and
// pasted messages (`persistAttachment`), and a manager's chat files.
const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/**
 * What a NON-image attachment is served as (#950). These are user-supplied bytes coming back
 * from the cockpit's own origin, so the content type is the narrowest true one and it never
 * travels alone: `nosniff` stops a browser from upgrading it to something executable, and an
 * attachment disposition stops it from being rendered as a document in the cockpit's origin at
 * all. Anything not named here keeps the pre-existing `application/octet-stream` default.
 */
const FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
};

/** One saved attachment. An image renders in an `<img>`; anything else is the user's own file and
 *  leaves under download headers (#950). */
function attachmentFileResponse(path: string, file: string): Response {
  const ext = file.split('.').pop() ?? '';
  const image = IMAGE_TYPES[ext];
  const type = image ?? FILE_TYPES[ext] ?? 'application/octet-stream';
  return new Response(readFileSync(path), {
    headers: {
      'content-type': type,
      'cache-control': 'private, max-age=31536000, immutable',
      ...(image
        ? {}
        : {
            'x-content-type-options': 'nosniff',
            // Engine-generated names are `pasted-3.pdf`-shaped, but a header value is not the
            // place to find out otherwise: anything exotic degrades to an underscore rather
            // than to a quote that could split the header.
            'content-disposition': `attachment; filename="${file.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
          }),
    },
  });
}

// "Continue"/"Send back" body: the contract's own schema, so the wire cannot drift from the client.
const continueSchema = continueInputSchema;

// Inbox "▶ Run" body (spec 007 / #401 / #413): every field optional, and the whole body is
// optional too, so an empty POST — every client before the pills and the composer — starts on
// the host's `defaultRunner` with no extra instructions, exactly as before. This is a START
// path, not a continue: there is no prior backend to preserve, so an omitted `runner`/`model`
// means "host default" rather than "keep what the run had". `prompt` (#413) is extra
// instructions appended to the entry's suggested/summary task text; whitespace-only degrades to
// absent so it never touches `task`.
const startTodoSchema = z
  .object({
    runner: z.enum(RUNNER_IDS).optional(),
    model: z.string().max(200).optional(),
    prompt: z
      .string()
      .trim()
      .max(20_000, 'must be at most 20000 characters')
      .optional()
      .transform((s) => (s ? s : undefined)),
  })
  .optional();

/** Hono env for `POST /todos/:id/start`: the guard in front of that route publishes the resolved
 *  entry so the handler does not re-read `todos.json` a second time in the same request. */
type TodoStartEnv = ProjectApiEnv & { Variables: { todo: TodoItem } };

// `POST /api/runs/:id/archive` (#429) — no body archives; `{archived:false}`
// un-archives. A tiny schema so the route follows the safeParse convention.
const archiveSchema = z.object({
  archived: z.boolean().optional(),
  surface: taskActionSurfaceSchema.optional(),
});

// `POST /api/v1/runs/:id/pin` (#935) — no body pins; `{pinned:false}` unpins. The archive
// route's shape, deliberately: it is the same kind of per-task flag, and a second spelling for
// "absent means do the thing" would be one more rule for a client to remember.
/** Cap on a fresh cursorless SSE replay; older events stay reachable through `history` (#882). */
const INITIAL_REPLAY_MAX_BYTES = 1_500_000;

const pinSchema = z.object({
  pinned: z.boolean().optional(),
  surface: taskActionSurfaceSchema.optional(),
});

// Request-body size guards (#429). A generous global cap keeps a single
// localhost request from being unbounded (the largest legit body is one message's
// attachments, ≤ MAX_ATTACHMENTS_TOTAL_BASE64 in total); the ui-state PUT gets a much tighter cap since
// it only ever carries small GUI prefs.
const GLOBAL_BODY_LIMIT = 32 * 1024 * 1024; // 32 MiB
/** Export/import files (spec 2026-11-04-automations-and-config-export-import). */
const TRANSFER_BODY_LIMIT = 5 * 1024 * 1024;
// JSON like every other refusal (#1735): the bare "Payload Too Large" text told the cockpit nothing.
const bodyTooLarge = (c: Context) =>
  c.json({ error: `request body too large — the server accepts at most ${GLOBAL_BODY_LIMIT / 1024 / 1024} MiB per request` }, 413);
const UI_STATE_BODY_LIMIT = 128 * 1024; // 128 KiB
const BRANDING_LOGO_MAX_BYTES = 2 * 1024 * 1024;
const BRANDING_LOGO_TYPES = {
  'image/png': { ext: '.png', signature: (b: Buffer) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/jpeg': { ext: '.jpg', signature: (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: '.webp', signature: (b: Buffer) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
  'image/gif': { ext: '.gif', signature: (b: Buffer) => ['GIF87a', 'GIF89a'].includes(b.toString('ascii', 0, 6)) },
  'image/avif': { ext: '.avif', signature: (b: Buffer) => b.toString('ascii', 4, 8) === 'ftyp' && /avif|avis/.test(b.toString('ascii', 8, 16)) },
  'image/svg+xml': { ext: '.svg', signature: (b: Buffer) => isSafeBrandSvg(b.toString('utf8')) },
} as const;
const BRANDING_LOGO_EXTENSIONS = Object.values(BRANDING_LOGO_TYPES).map(({ ext }) => ext);
const BRANDING_LOGO_FILE = 'branding-logo';

function brandingLogoType(bytes: Buffer): [string, (typeof BRANDING_LOGO_TYPES)[keyof typeof BRANDING_LOGO_TYPES]] | null {
  for (const [mime, type] of Object.entries(BRANDING_LOGO_TYPES)) {
    if (type.signature(bytes)) return [mime, type];
  }
  return null;
}

function isSafeBrandSvg(svg: string): boolean {
  const checked = svg.replace(/xmlns=(['"])http:\/\/www\.w3\.org\/2000\/svg\1/i, '');
  if (checked.length === 0 || /<!DOCTYPE|<!ENTITY|<script\b|<foreignObject\b|<image\b|<use\b|<iframe\b|<style\b|\bon\w+\s*=|(?:href|src)\s*=|url\s*\(/i.test(checked)) return false;
  return /^\s*<svg\b[\s\S]*<\/svg>\s*$/i.test(checked) && !/javascript:|data:|https?:|file:/i.test(checked);
}

/**
 * `POST /workspace/branding-logo`'s request boundary — presence, size, declared type and (since
 * those three are only what the browser CLAIMS about the file) the real content-sniffed format,
 * all as one schema so the route type records a `File` field rather than the handler trusting
 * whatever `parseBody()` handed it.
 *
 * EVERY check in the chain runs — zod does not stop at the first failure — so each one has to
 * stand on its own against input the one before it would have rejected. A request can therefore
 * collect more than one message, which is the honest trade for never letting a later check
 * dereference something an earlier one only *meant* to have filtered out.
 */
export const brandingLogoUploadSchema = z.object({
  file: z
    .instanceof(File, { message: 'Choose an image file' })
    .refine((f) => f.size >= 1 && f.size <= BRANDING_LOGO_MAX_BYTES, { message: 'Logo must be smaller than 2 MB' })
    // `Object.hasOwn`, not `in`: `in` walks the prototype chain, so a part declaring
    // `Content-Type: constructor` (or `toString`, `valueOf`, `hasOwnProperty`, `__proto__`)
    // passed this gate, and the sniff below then read `.signature` off `Object` — undefined —
    // and threw. A throw inside an async refine is NOT caught by `safeParseAsync`, so the
    // request answered 500 instead of this message.
    .refine((f) => Object.hasOwn(BRANDING_LOGO_TYPES, f.type), { message: 'Use PNG, JPEG, WebP, GIF, AVIF, or a safe SVG image' })
    .refine(
      async (f) => {
        // Looked up defensively even though the refine above already rejected an unsupported
        // type: zod runs EVERY check in a chain, it does not stop at the first failure, so this
        // still executes for a type that is not in the table. Reading `.signature` off whatever
        // the chain handed back then threw, and a throw inside an async refine escapes
        // `safeParseAsync` — the route answered 500 instead of a validation error.
        if (!Object.hasOwn(BRANDING_LOGO_TYPES, f.type)) return false;
        const imageType = BRANDING_LOGO_TYPES[f.type as keyof typeof BRANDING_LOGO_TYPES];
        return imageType.signature(Buffer.from(await f.arrayBuffer()));
      },
      { message: 'File contents do not match a supported image format' },
    ),
});

function logoAssetUrl(): string | null {
  for (const filename of [BRANDING_LOGO_FILE, ...BRANDING_LOGO_EXTENSIONS.map((ext) => `${BRANDING_LOGO_FILE}${ext}`)]) {
    const path = join(cezarHomeDir(), filename);
    if (!existsSync(path)) continue;
    try {
      const bytes = readFileSync(path);
      if (!brandingLogoType(bytes)) continue;
      const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
      return `/api/v1/workspace/branding-logo?v=${digest}`;
    } catch { /* unreadable logo degrades to no logo */ }
  }
  return null;
}

/** The name half of a Host header — `localhost:4321` → `localhost`,
 *  `[::1]:4321` → `[::1]`. A bracketed IPv6 literal keeps its brackets
 *  (`isLoopbackHost` strips them itself); an unbracketed IPv6 spelling is
 *  nonstandard in a Host header and simply fails the loopback test closed. */
function stripHostPort(host: string): string {
  const bracketed = /^(\[[^\]]+\])(?::\d+)?$/.exec(host);
  if (bracketed?.[1]) return bracketed[1];
  return host.replace(/:\d+$/, '');
}

/** The shared write-side half of BOTH ui-state routes (per-repo `/api/v1/ui-state`
 *  and workspace `/api/v1/workspace/ui-state`) — the factored split the
 *  multi-project spec calls for instead of a copy: the route's own schema, plus a
 *  cap on the top-level key count so a `.passthrough()` schema can't accumulate an
 *  unbounded key set (#429). The cap rides as a refinement so the whole thing is one
 *  schema and can go through `jsonBody` like every other mutating route. The
 *  merge-on-write stays with each route (they write different files) but is shallow
 *  in both. */
function capUiStateKeys(data: unknown, ctx: z.RefinementCtx): void {
  if (Object.keys(data as Record<string, unknown>).length > UI_STATE_MAX_KEYS) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `ui-state has too many keys (max ${UI_STATE_MAX_KEYS})` });
  }
}

// Derived once per route instead of by a generic `wrap(schema)` helper called at the route: a
// generic wrapper leaves the schema type unresolved where `jsonBody` needs it, and Hono answers
// that by dropping the whole PUT from the route schema rather than erroring — both ui-state PUTs
// silently vanished from `AppType`. Concrete consts keep them visible to `hc`.
const uiStateBody = uiStateSchema.superRefine(capUiStateKeys);

// Serializes the prompt-templates read-merge-write (#2749) within this process.
let promptTemplatesTail: Promise<unknown> = Promise.resolve();
function withPromptTemplatesLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = promptTemplatesTail.then(fn, fn);
  promptTemplatesTail = run.catch(() => undefined);
  return run;
}

/**
 * Query schemas for the READ routes — deliberately permissive.
 *
 * These exist to make a query key VISIBLE to the route type (`hc` refuses a `query` argument for
 * a key no validator declares), NOT to narrow what the route accepts. Every one of these handlers
 * compares `=== '1'` and treats everything else as false, so `?refresh=0` is a successful request
 * today; a literal schema would silently turn it into a 400. The comparison stays in the handler
 * and the validator stays out of its way.
 *
 * The one route that really is strict on the wire — `GET /github/prs/:number/changes`, which 400s
 * on `?refresh=true` — keeps its own `z.enum(['1'])` schema next to the route.
 */
/**
 * One query value, matching what `c.req.query('k')` did before these routes were validated.
 *
 * Hono's query validator hands a REPEATED key as an array (`?wait=1&wait=1` → `['1','1']`), where
 * `c.req.query()` silently took the first. A plain `z.string()` therefore turns a request that
 * used to answer 200 into a 400 — a wire change no caller asked for. Collapsing to the first
 * value keeps the old behaviour, and the client still sees a plain `key?: string`.
 */
const queryValue = z.union([z.string(), z.array(z.string()).transform((v) => v[0] as string)]).optional();

const refreshQuery = z.object({ refresh: queryValue });
const reviewCommentsQuery = z.object({ refresh: queryValue, head: z.string().min(1).max(255).optional() });
const modelsRefreshQuery = queryValue.refine((v) => v === undefined || v === '1' || v === 'true');

/**
 * HTTP content negotiation for the two routes that serve more than one FORMAT on one path:
 * `GET /repo/commit/:sha` (a structured payload or the legacy text blob) and
 * `GET /runs/:id/files` (a JSON listing/metadata or an image file's BYTES).
 *
 * ## Precedence — flag, then Accept, then the route's own default
 *
 * 1. **The query flag wins whenever the request carries it.** `?structured=1` and `?raw=1` are the
 *    live wire and a protected surface (BACKWARD_COMPATIBILITY.md §2); `Accept` is ADDITIVE and
 *    may never override a caller that said what it wanted in the URL. The flag counts as "carried"
 *    when the key is PRESENT, so `?raw=0` is an explicit opt-out of the raw representation and not
 *    an invitation to re-decide from a header.
 * 2. **Otherwise the best `Accept` match** among the representations that route offers.
 * 3. **Otherwise the route's established default** — the text blob for `/repo/commit/:sha`, the
 *    JSON listing for `/runs/:id/files` — i.e. exactly what a pre-Accept client received.
 *
 * `*<slash>*` matches NOTHING here, deliberately: it is what `fetch`, `curl` and XHR send when
 * they have no preference at all, and treating "anything" as a preference would silently change
 * the default representation of both routes for every existing caller. A browser that navigates to
 * a worktree image DOES get the bytes, because its `Accept` really does ask for `image/*` at q=1 —
 * the same protections ride along (image extensions only, size cap, `nosniff`, sandbox CSP).
 *
 * Both routes answer `Vary: Accept`, since a cache that ignored the header would serve one
 * representation for the other.
 */
type MediaRange = { type: string; subtype: string; q: number };

function parseAccept(header: string): MediaRange[] {
  const ranges: MediaRange[] = [];
  for (const part of header.split(',')) {
    const [range = '', ...params] = part.split(';');
    const [type = '', subtype = ''] = range.trim().toLowerCase().split('/');
    if (type === '' || subtype === '') continue;
    const weight = params.map((p) => p.trim().toLowerCase()).find((p) => p.startsWith('q='));
    const parsed = weight === undefined ? 1 : Number.parseFloat(weight.slice(2));
    const q = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), 1) : 0;
    if (q > 0) ranges.push({ type, subtype, q });
  }
  return ranges;
}

/**
 * The best of `offers` for this `Accept`, or `null` for "no preference expressed" — which is what
 * an absent header, a `*<slash>*`-only header and a header naming nothing on offer all mean, and
 * what leaves the caller on its route's default.
 *
 * `offers` is the server's own preference order: an offer may itself be a wildcard (`image/*`,
 * since the concrete image type is not known until the file is read), and equal q-values go to the
 * EARLIER offer, so each route lists its default representation first.
 */
function negotiate<O extends string>(accept: string | undefined, offers: readonly O[]): O | null {
  if (accept === undefined) return null;
  const ranges = parseAccept(accept);
  let best: { offer: O; q: number } | null = null;
  for (const offer of offers) {
    const [type = '', subtype = ''] = offer.split('/');
    let q = 0;
    for (const range of ranges) {
      if (range.type === '*' && range.subtype === '*') continue; // "anything" is not a preference
      const typeMatches = range.type === type || range.type === '*' || type === '*';
      const subtypeMatches = range.subtype === subtype || range.subtype === '*' || subtype === '*';
      if (typeMatches && subtypeMatches && range.q > q) q = range.q;
    }
    if (q > 0 && (best === null || q > best.q)) best = { offer, q };
  }
  return best?.offer ?? null;
}

/** What `GET /repo/commit/:sha` offers, DEFAULT FIRST: the legacy `text/plain` blob is what a
 *  request with no opinion has always received (§2), so it also wins an Accept tie. */
const COMMIT_FORMATS = ['text/plain', 'application/json'] as const;

/** What `GET /runs/:id/files` offers, DEFAULT FIRST. `image/*` rather than a concrete type: which
 *  image type the bytes are is only known once the path resolves, and the raw branch refuses
 *  everything that is not an image anyway. */
const FILE_FORMATS = ['application/json', 'image/*'] as const;

/** Workspace-root writability probe (multi-project spec, "API Contracts"):
 *  optional `mkdir -p`, `access W_OK`, then a real create/delete round-trip — W_OK alone
 *  can lie (e.g. a read-only mount still reports writable permission bits).
 *  Returns the failure message, or null when the directory is usable. */
async function probeWritableDir(dir: string, create: boolean): Promise<string | null> {
  const probe = join(dir, `.cez-write-probe-${process.pid}-${Date.now().toString(36)}`);
  try {
    if (create) await mkdir(dir, { recursive: true });
    const info = await stat(dir);
    if (!info.isDirectory()) return `${dir} is not a directory`;
    await access(dir, fsConstants.W_OK);
    await writeFile(probe, '', 'utf8');
    await unlink(probe);
    return null;
  } catch (err) {
    await unlink(probe).catch(() => {}); // best-effort if the round-trip half-succeeded
    return err instanceof Error ? err.message : String(err);
  }
}

function updatedRunResponse(c: Context, run: RunRecord | undefined) {
  if (!run) return c.json({ error: 'not found' }, 404);
  const response: Response & TypedResponse<UpdatedRunResponse, 200, 'json'> = c.json(publicRunRecord(run), 200);
  return response;
}

// Built separately from `createApp` so TypeScript serializes `v1` once instead of twice
// (scoped + unscoped) when emitting declarations (`TS7056`), while `AppType` stays exact.
export function createAppParts(deps: ServerDeps) {
  const prepareLifecycle = deps.prepareLifecycle ?? new PrepareLifecycle();
  const { version, update, bindHost, bootProjectId } = deps;
  const runtimeId = deps.runtimeId ?? randomUUID();
  // Boot singletons keep DELIBERATELY distinct names (`boot*`): every
  // project-scoped handler must resolve its `{store, manager, root, dataDir,
  // launchKey}` from `c.get('project')` — a bare `store`/`repoRoot` in a
  // handler body would silently pin it to the boot project, which the rename
  // turns into a compile error instead.
  const bootRoot = deps.repoRoot;
  const projectFilesystemIdentity = (root: string): string | undefined => {
    try {
      // stat follows symlinks and lets the filesystem resolve case variants.
      const entry = statSync(root, { bigint: true });
      if (entry.isDirectory()) return entry.ino ? `${entry.dev}:${entry.ino}` : realpathSync.native(root);
    } catch { /* Missing or inaccessible during approval. */ }
  };
  const bootRootIdentity = projectFilesystemIdentity(bootRoot);
  const bootDataDir = join(bootRoot, '.ai/cezar');
  // Page loads request catalogs unasked, so they get the probes' quarantine guard (#2801).
  const quarantineBlock = (executable: () => string) => (): string | null => {
    const bin = executable();
    return isMacOsQuarantined(bin) ? macOsQuarantineHint(bin) : null;
  };
  const modelCatalog = deps.modelCatalog ?? new RunnerModelCatalog({
    adapters: {
      claude: { discover: () => discoverClaudeModels({ cwd: bootRoot }), blocked: quarantineBlock(() => resolveClaudeExecutable()) },
      codex: { discover: () => discoverCodexModels({ cwd: bootRoot }), blocked: quarantineBlock(() => resolveCodexExecutable()) },
      opencode: { discover: () => discoverOpencodeModels({ cwd: bootRoot }), blocked: quarantineBlock(() => resolveOpencodeExecutable()) },
      junie: { discover: () => discoverJunieModels({ cwd: bootRoot }), blocked: quarantineBlock(() => resolveJunieExecutable()) },
      cursor: { discover: () => discoverCursorModels(), blocked: quarantineBlock(() => resolveCursorAgentBin()) },
      antigravity: { discover: () => discoverAntigravityModels(), blocked: quarantineBlock(() => resolveAntigravityBin()) },
      kimi: { discover: () => discoverKimiModels(), blocked: quarantineBlock(() => resolveKimiExecutable()) },
    },
  });
  // Bookkeeping calls pick their cheap model from the same discovery (#2012).
  setNamerModelCatalog(modelCatalog);
  setAntigravityEffortCatalog(modelCatalog);
  const providerAuth = deps.providerAuth
    ?? new ProviderAuthService({ cwd: bootRoot, onInconclusive: (probe) => void reportInconclusiveProbe(probe) });
  const workspaceConfig = deps.workspaceConfig ?? {
    load: loadWorkspaceConfig,
    mergeWrite: mergeWriteWorkspaceConfig,
  };
  const providerStatus = async (options?: { refresh?: boolean }): Promise<ProviderStatusResponse> => {
    if (providerAuthChecksDisabled()) {
      return applyProviderEnablement(
        await providerAuth.status(options?.refresh ? { refresh: true } : undefined),
        [],
      );
    }
    const [discovered, workspace] = await Promise.all([
      providerAuth.status(options?.refresh ? { refresh: true } : undefined),
      workspaceConfig.load(),
    ]);
    return applyProviderEnablement(discovered, workspace.disabledProviders);
  };
  /**
   * The gate: why a run cannot start against `required`, or null when it can.
   *
   * VERIFY BEFORE YOU REFUSE. Auth state is served stale-while-revalidate (see
   * `ProviderAuthService.status`), so a cached "disconnected" may predate a login cezar could not
   * observe — someone running `claude auth login` in a terminal. Refusing on that would lock a user
   * out of their own cockpit with no way back but waiting. So a believed-unavailable provider is
   * re-probed, and only a refusal that survives the fresh answer is returned.
   *
   * The cost lands where it belongs: the common path (connected, warm) pays nothing at all, and the
   * probe is only spawned when cezar is about to say no — a rare, interactive moment. This is also
   * what lets the cache hold a negative for a minute instead of five seconds, which is what made
   * every reader of `GET /providers/status` periodically pay for a CLI spawn.
   *
   * A runtime auth latch is deliberately NOT escaped by this: `withRuntimeFailures` keeps forcing
   * the row disconnected until the user acknowledges that exact incident, so the re-probe cannot
   * talk cezar out of a rejection it actually observed.
   */
  const providerActionError = async (
    required: readonly ProviderId[],
    scope: ProviderAccountScope = {},
  ): Promise<string | null> => {
    // Judge the account the action runs on, not only the default login (telemetry ac53a6ef).
    const judged = async (refresh: boolean): Promise<ProviderStatusResponse> => {
      const rows = await providerStatus(refresh ? { refresh: true } : undefined);
      return providerAuthChecksDisabled()
        ? rows
        : withSelectedAccounts(rows, required, scope, providerAuth, { refresh });
    };
    const known = await judged(false);
    const message = unavailableProviderMessage(required, known);
    if (message === null) return null;
    // A DISABLED provider is a settings fact, not a probe result — re-probing it learns nothing and
    // would spawn a CLI to re-read something the user typed.
    const disabled = required.some((provider) =>
      known.providers.find((row) => row.provider === provider)?.enabled === false);
    if (disabled) return message;
    return unavailableProviderMessage(required, await judged(true));
  };
  // Fallback admission asks the same gate a human Continue meets (spec 2026-10-20-agent-usage-limit-fallback).
  setFallbackProviderCheck((provider, profileId, repoRoot) =>
    providerActionError([provider], { repoRoot, profileFor: () => profileId }));
  const openTerminal = deps.openTerminal ?? openInTerminal;
  const openFile = deps.openFile ?? openFileInDefaultApp;
  const openApp = deps.openApp ?? openInApp;
  const githubLogin = deps.githubLogin ?? (process.env.CEZ_DRY_RUN === '1' ? createDryRunGithubLogin() : createGithubLogin());
  const gitlabLogin = deps.gitlabLogin ?? (process.env.CEZ_DRY_RUN === '1' ? createDryRunGitlabLogin() : createGitlabLogin({
    // Everything read before was read as nobody, or as someone else.
    onDone: () => {
      forgetForgeCliHosts();
      clearGitlabChecks();
      clearGitlabReads();
      healthCache = undefined;
    },
  }));
  const openUrl = deps.openUrl ?? openFileInDefaultApp;
  const skillsUpdate = deps.skillsUpdate ?? new SkillsUpdateService();
  // No injected updater (tests, embedded callers): a READ-ONLY service over the running entry.
  // It has no way to restart the process, so it must not install either — an install that
  // flips `current` under a process that keeps running the old code is the worst of both.
  const selfUpdate =
    deps.selfUpdate ??
    new SelfUpdateService({
      pkgName: '@open-mercato/cezar',
      version: deps.version,
      entry: process.argv[1] ?? '',
      restart: () => {},
      readOnly: true,
      trimPaths: () => !capabilities().localHandoff,
    });
  const starCount = deps.starCount ?? new StarCountReader();

  // ---- workspace boot-project identity (multi-project spec) ----------------
  // The serve boot flow (`initServeWorkspace` in src/index.ts) registers the boot repo
  // and plumbs its registry id in via `deps.bootProjectId`. Legacy callers and
  // tests construct the app without one — then it is derived lazily from the
  // registry by realpath and cached on a hit. A boot repo that is not in the
  // registry — a task worktree, `$HOME`, an unreadable workspace, or a legacy
  // caller that did not supply the id — falls back to its would-be slug, so `bootProject`
  // always names the repo this server was started in. Strictly non-fatal,
  // zero-config: every failure path degrades to the slug fallback, never an
  // error.
  //
  // BOTH answers are sticky for the process. The registry hit caches for the
  // obvious reason; the FALLBACK caches because it is a live URL the cockpit
  // is showing, and it is derived from a file the user edits while the server
  // runs — recomputing it per call let an unrelated `Add project` with the
  // same basename take the slug and silently move the boot project to
  // `<slug>-2` under an open tab. The registry lookup still runs first, so the
  // day the boot folder IS registered (its own "Add project"), its real id
  // takes over from the fallback rather than the two disagreeing; the reserved
  // slug below is what keeps those two the same string.
  //
  // Sticky, but never at the cost of correctness: a pinned fallback that some
  // OTHER root has since taken (an out-of-band `cezar projects add ~/other/beta`
  // from a second process, where the reservation cannot reach) is dropped and
  // re-allocated. That gives back the visible `<slug>-2` move instead of
  // shadowing — the scope resolver binds `/p/<bootProject>/` to the boot
  // context before it consults the registry, so keeping the stolen slug would
  // quietly serve the boot folder under a sidebar row pointing somewhere else.
  let bootProjectCache = bootProjectId;
  let bootProjectFallback: string | undefined;
  const resolveBootProject = async (projects?: readonly { id: string; root: string }[]): Promise<string> => {
    if (bootProjectCache) return bootProjectCache;
    let registry: readonly { id: string; root: string }[] = projects ?? [];
    try {
      registry = projects ?? (await loadWorkspaceConfig()).projects;
      const real = await realpath(bootRoot).catch(() => bootRoot);
      const match = registry.find((p) => p.root === real || p.root === bootRoot
        || (bootRootIdentity !== undefined && projectFilesystemIdentity(p.root) === bootRootIdentity));
      if (match) bootProjectCache = match.id;
      else if (bootProjectFallback !== undefined
        && registry.some((project) => project.id === bootProjectFallback)) {
        bootProjectFallback = undefined;
      }
    } catch {
      // unreadable workspace — fall through to the slug fallback below
    }
    if (bootProjectCache) return bootProjectCache;
    bootProjectFallback ??= allocateProjectSlug(bootRoot, registry.map((project) => project.id));
    return bootProjectFallback;
  };
  // Health's workspace garnish: id+name ONLY — never `root` (#431, see the
  // health route). Reads only the registry file; no per-root status probes,
  // so health stays cheap enough for the bookmarklet's 800 ms port sweep.
  const workspaceSummary = async (): Promise<{
    projects: { id: string; name: string }[];
    bootProject: string;
  }> => {
    try {
      const registry = (await loadWorkspaceConfig()).projects;
      const bootProject = await resolveBootProject(registry);
      const visible = capabilities().singleProject
        ? registry.filter((project) => project.id === bootProject)
        : registry;
      return {
        // Explicit picks, not a spread: the registry schema passes unknown
        // keys through, and `root` must never ride along onto health.
        projects: visible.map((p) => ({
          id: p.id,
          name: p.name || basename(p.root),
        })),
        bootProject,
      };
    } catch {
      return { projects: [], bootProject: await resolveBootProject([]) };
    }
  };
  // Hosted-mode gate (spec §"Deployment modes") — read per request so
  // CEZ_REMOTE flips take effect live (and tests can toggle it).
  const trackers = createTrackerService();
  const trackerWatches = new TrackerWatches(trackers, deps.socketHub);
  // The one place a relay request narrows (spec 2026-11-01-relay-qr-pairing § One new principal).
  const capabilities = () => narrowForRelay(resolveCapabilities(process.env, bindHost));
  /** Writing or enabling a prepare script: the local cockpit only, never a hosted one or a phone. */
  const scriptWritesAllowed = () => capabilities().localHandoff && !inRelayScope();
  const scriptBaseRef = async (project: ProjectContext) => prepareBaseRef(project.root, (await loadConfig(project.root)).baseBranch);
  const approveScript = async (project: ProjectContext, prepare: Parameters<typeof pinPrepare>[0]) =>
    pinPrepare(prepare, project.root, prepare.cwd === 'worktree' ? await scriptBaseRef(project) : undefined);
  /** The project's folder in the routine scripts store: its registry id, the boot project's real one. */
  const scriptProjectKey = async (project: ProjectContext) => (project === bootContext ? await resolveBootProject() : project.id);
  /** A routine never runs a script from a checkout's `.ai/cezar/` or a task worktree: it moves into the store. */
  const adoptScripts = async <P extends Parameters<typeof pinPrepare>[0]>(project: ProjectContext, prepare: P, agentHeader: string | undefined, from?: () => { runId?: string; branches?: readonly string[] } | undefined, strict = false, notMoved?: ScriptNotMoved[]): Promise<P> => {
    if (!runsProjectScript(prepare.run, project.root)) return prepare;
    // Only a command that runs a project script reads the caller's run: an inline command never does.
    const own = from?.();
    const adopted = await adoptPrepareScripts(prepare, { root: project.root, project: await scriptProjectKey(project), author: scriptAuthor(agentHeader), ...(own ? { from: own } : {}), strict });
    notMoved?.push(...adopted.notMoved);
    return { ...prepare, run: adopted.prepare.run };
  };
  /**
   * An agent's own copy comes first: the run its request names, proven by its run token. No token
   * (an older `cez`) reads the disk only. A wrong one is refused, and so is a token from before a
   * server restart: the new process never issued it.
   */
  const agentScriptFrom = (project: ProjectContext, agentHeader: string | undefined, runHeader: string | undefined, tokenHeader: string | undefined) => {
    if (!fromAgent(agentHeader) || !runHeader || !tokenHeader?.trim()) return undefined;
    if (!runTokenMatches(runHeader, tokenHeader)) throw new Error('This request names a task run that is not the caller’s own.');
    const run = project.store.getRun(runHeader);
    return run ? { runId: run.id, branches: run.branch ? [run.branch] : [] } : undefined;
  };
  // Account management needs the machine; a phone gets only the managed subset below.
  // One read of the boundary for both closures below (relay/authorization.test.ts counts them).
  const accountsAllowed = () => agentAccountsEnabled(process.env, bindHost);
  const accountsEnabled = () => !inRelayScope() && accountsAllowed();
  /** A paired phone may list (without host paths), add and remove accounts cezar manages
   *  (spec 2026-11-24-add-account-in-cockpit); folder paths never cross the relay. */
  const phoneAccounts = () => inRelayScope() && accountsAllowed();
  const accountsVisible = () => accountsEnabled() || phoneAccounts();
  // The task terminal's registry (spec `2026-10-07-task-workspace` §6): one per server, because a
  // shell outlives the request that opened it and belongs to the host, not to a project context.
  const detectedUrls = new DetectedUrls();
  const terminalSessions = deps.terminalSessions ?? new TerminalSessions(undefined, detectedUrls);
  deps.onDispose?.(() => terminalSessions.closeAll());
  // An agent install or sign-in still running is work a restart would cut off.
  const offSetupGate = deps.semaphore?.restartGate.addSource(() => [{
    kind: 'setup',
    names: terminalSessions.listFor(AGENT_SETUP_OWNER).filter((session) => session.exitCode === null).map((session) => session.label),
  }]);
  if (offSetupGate) deps.onDispose?.(offSetupGate);
  /** Stop a task's shells, their process trees and the addresses they printed (archive + delete). */
  const stopTaskProcesses = (runId: string) => {
    for (const session of terminalSessions.listFor(runId)) terminalSessions.kill(session.id);
    detectedUrls.forget(runId);
  };
  /** Why a task's worktree must not be removed. A dev server the task's own terminal started is
   *  not a reason: the remove stops those anyway, so stop them first and let them exit (#2021). */
  const worktreeRemovalBlocker = async (runId: string, path: string | undefined): Promise<string | null> => {
    if (!path || !existsSync(path)) return null;
    const busy = await worktreeInUse(path);
    if (!busy || terminalSessions.listFor(runId).length === 0) return busy;
    stopTaskProcesses(runId);
    return worktreeInUseAfterStop(path);
  };
  const singleProjectRefusal = (
    action:
      | 'adding projects'
      | 'editing projects'
      | 'removing projects'
      | 'folder browsing'
      | 'initializing git'
      | 'publishing to GitHub'
      | 'signing in to GitHub' | 'signing in to GitLab',
  ) => ({ error: `single-project mode is enabled; ${action} is disabled` });
  // Inbox live updates (spec 007). Opt-in (#471): no capability, no watcher —
  // and since step 2.3 the per-dataDir watch is created lazily by the first
  // SSE subscription (and torn down with the last), nothing to start here.

  // ---- project contexts (multi-project spec, step 2.2) ---------------------
  // The boot project's context is SEEDED from the deps the caller already
  // built (src/index.ts `serveCommand` did the recover/prune/launch-key work
  // at startup — observable boot behavior unchanged); it never enters the
  // lazy map, so its `.ai/cezar` state is never double-opened. `id` starts as
  // the reserved alias when registration was suppressed — handlers never read
  // it; API payloads name the boot project via `resolveBootProject` instead.
  const bootContext: ProjectContext = {
    id: bootProjectId ?? 'default',
    root: bootRoot,
    dataDir: bootDataDir,
    store: deps.store,
    manager: deps.manager,
    automationStore: deps.automationStore ?? AutomationStore.open(bootDataDir),
    launchKey: ensureLaunchKey(bootDataDir), // bookmarklet auto-start secret (spec 011)
  };
  // Non-boot projects build lazily on first scoped request; their managers
  // count against the same workspace semaphore as the boot manager (step 2.5).
  // Workspace-level, shared by the managers family and the automation report link.
  const managerStore = new ManagerStore();
  // A manager task's fallback follows the manager's list as it is now (deleted or Automatic = withdrawn).
  setManagerTaskAccountsLookup((managerId) => managerTaskRouting(managerStore.get(managerId)));
  // Last-known project roots, so a fan-out item receipt can be checked against a project not open yet.
  const knownRoots = new Map<string, string>();
  const contextProjects = async () => {
    const selector = capabilities().singleProject
      ? { projectId: await resolveBootProject() }
      : undefined;
    const listed = await listProjects(selector);
    for (const entry of listed) if (entry.status !== 'missing') knownRoots.set(entry.id, entry.root);
    return listed;
  };
  /** Reads the registry itself, so a retry before any context list still reaches unopened projects. */
  const learnProjectRoots = async () => {
    for (const entry of await listProjects().catch(() => [])) if (entry.status !== 'missing') knownRoots.set(entry.id, entry.root);
  };
  const contexts = deps.contexts ?? new ProjectContexts({
    listProjects: contextProjects,
    itemRuns: (id) => (id === bootContext.id ? bootContext.store.listPersistedRuns() : undefined),
    semaphore: deps.semaphore,
    hosted: () => !capabilities().localHandoff,
  });
  /** An open project's runs, for reconciling a fan-out item receipt stored in another project. */
  const itemRunsOf = (id: string) => {
    const open = (id === bootContext.id ? bootContext : contexts.peek(id))?.store.listPersistedRuns();
    if (open) return open;
    const root = knownRoots.get(id);
    return root ? listPersistedRunsIn(join(root, '.ai/cezar')) : undefined;
  };
  // The disk guard (spec 2026-11-19-worktree-disk-usage, decision 3): health and its status route
  // read it here; `startServer` arms its timer. Every registered project, since the disk is shared.
  const diskGuard = deps.diskGuard ?? new DiskGuard(
    workspaceDiskGuardDeps({ boot: bootContext, contexts, listProjects: contextProjects, loadConfig: workspaceConfig.load }),
    undefined,
    (message) => console.log(`  ${message}`),
    () => workspaceEvents.emit('disk-guard', {}),
  );
  deps.onDiskGuard?.(diskGuard);
  const webhooks = deps.webhooks ?? (webhooksEnabled() ? new WebhookCoordinator({
    mode: () => capabilities().localHandoff ? 'local' : 'hosted',
    ports: () => [deps.webhookPort ?? 4321, ...listServerInstances().map(instance => instance.state.primaryPort)],
    projects: async () => listProjects(capabilities().singleProject ? { projectId: await resolveBootProject() } : undefined),
    dryRun: process.env.CEZ_DRY_RUN === '1',
  }) : undefined);
  const offWebhookPrepare = contexts.onBeforeRecover(async context => {
    await webhooks?.attach(context, context.id, false);
    return () => webhooks?.detach(context);
  });
  const offWebhookReady = contexts.onContextBuilt(context => webhooks?.ready(context.root, context));
  deps.onDispose?.(() => { offWebhookPrepare(); offWebhookReady(); void webhooks?.dispose(); });
  // A receiver's delivery timers outlive the request that first opened its service.
  const webhookRoutes = createWebhookRoutes(context => outsideRelayScope(async () => {
    if (!webhooks) throw new Error('Webhook service is unavailable');
    const id = context === bootContext ? await resolveBootProject() : context.id;
    await webhooks.attach(context, id, true, context === bootContext);
    return webhooks.get(id, context.root, context === bootContext);
  }));
  // Production injects the observer before boot recovery; embedded callers attach before serving.
  if (webhooks) void resolveBootProject().then(id => webhooks.attach(bootContext, id, true, true)).then(() => { if (deps.webhookPort !== undefined) webhooks.start(); });
  // Workspace-level SSE bus (step 2.8) — the registry mutators and the
  // checkout flow (Phase 4) emit here; /api/workspace/events relays.
  const workspaceEvents = deps.workspaceEvents ?? new WorkspaceEventBus();
  const emitAutomationChange = (
    project: ProjectContext,
    automationId: string,
    revision: number,
    deleted = false,
  ) => workspaceEvents.emit('automation-change', {
    project: project.id,
    automationId,
    revision,
    ...(deleted ? { deleted: true } : {}),
  });
  const automationsChanged = () => outsideRelayScope(() => deps.automationsChanged?.());

  const providerRuntimeAuth = deps.providerRuntimeAuth
    ?? new ProviderRuntimeAuthObserver(providerAuth, (status) => {
      workspaceEvents.emit('provider-status', status);
    });

  providerRuntimeAuth.watch(bootContext.store);
  for (const id of contexts.ids()) {
    const ctx = contexts.peek(id);
    if (ctx) providerRuntimeAuth.watch(ctx.store);
  }
  contexts.onStoreCreated((store) => providerRuntimeAuth.watch(store));
  contexts.onContextBuilt((ctx) => providerRuntimeAuth.watch(ctx.store));

  const app = new Hono();

  // Hono's default 500, plus an error report (a no-op until the user opted in).
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error(err);
    reportError(err, {
      source: 'server',
      'http.method': c.req.method,
      'http.route': c.req.routePath,
      'http.project_scoped': c.req.path.startsWith('/api/v1/p/'),
    }, { code: 'http_handler_failed', sid: deviceSid(c.req.header('x-cezar-sid')) });
    return c.text('Internal Server Error', 500);
  });

  // Reject oversized request bodies before they reach any handler (#429). GETs
  // and SSE carry no body, so this only ever gates the mutating routes.
  app.use('*', bodyLimit({ maxSize: GLOBAL_BODY_LIMIT, onError: bodyTooLarge }));

  // ---- request-origin guard (#426) -----------------------------------------
  // This server executes agents with shell access — "start a task" ≈ run code
  // as the user — so "bind 127.0.0.1 + same-origin" is not a perimeter on its
  // own: any page the user visits can still POST to us (CSRF), and DNS
  // rebinding can point a foreign domain at loopback and read our responses.
  // Two zero-config checks close both holes on every /api route EXCEPT
  // /api/v1/health (the intentional cross-origin discovery endpoint, spec 011 —
  // it exposes nothing sensitive, see #431):
  //   1. Host allowlist (loopback deployments only) — a request whose Host is
  //      not a loopback name did not really originate from this machine. A
  //      rebound `evil.com` still sends `Host: evil.com`, so this kills DNS
  //      rebinding for reads AND writes. Skipped in hosted mode (CEZ_REMOTE /
  //      non-loopback bind), where the reverse proxy forwards the real public
  //      Host and TLS+auth own the perimeter.
  //      The match runs through `isLoopbackHostHeader`, whose 127.0.0.0/8 test
  //      is *anchored* and whose missing-Host answer is "untrusted". Both are
  //      load-bearing: a `startsWith('127.')` prefix would accept the
  //      attacker-registrable `127.0.0.1.evil.com`, and such a page is really
  //      same-origin with us, so checks 2 and 3 would wave it through too.
  //   2. Same-origin write guard — a cross-origin write always carries an
  //      `Origin` header (browsers attach it to every non-GET), so its full
  //      authority (host AND port) must match the served Host. A blind CSRF
  //      POST from evil.tld is rejected; the cockpit's own same-origin fetch
  //      (Origin === Host, or no Origin at all for non-browser callers) passes
  //      untouched. Works in both local and hosted mode because it compares
  //      Origin to the actual Host.
  // Scope note: check 2 covers writes only. A cross-origin GET from any site
  // still reaches the read routes — but its Host is ours, so it is a *forced
  // request*, not a read: the same-origin policy stops the attacker seeing any
  // response body (we send CORS headers on /api/v1/health alone), and no GET
  // handler mutates state. Rebinding, which WOULD make those reads legible, is
  // what check 1 stops.
  const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  const isHostedMode = () => !capabilities().localHandoff;
  const isLocallyDeployed = () => outsideRelayScope(() => !isHostedMode());
  app.use('/api/*', (_c, next) => withHostedGithub(!isLocallyDeployed(), next));
  const projectForgeReads = (root: string) => forgeReads(root, !isLocallyDeployed());
  const loadProjectForgeReads = (root: string) => forgeReadsForProject(root, !isLocallyDeployed());
  const isLocalReviewTrial = () => trialMode() && process.env.CEZ_DRY_RUN === '1'
    && isLocallyDeployed();
  const isManagerRequest = (c: Context) =>
    c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || c.req.header(MANAGER_AGENT_HEADER) !== undefined;
  const reviewApproval = createReviewApproval(isManagerRequest, (c, url) => {
    const host = c.req.header('host');
    return Boolean(authorityOfHost(host)) && authorityOfOrigin(url) === authorityOfHost(host)
      || (!isHostedMode() && !!deps.devReviewSecret && c.req.header('sec-fetch-site') === 'same-origin'
        && isLoopbackHostHeader(hostnameOfOrigin(url) ?? '') && isLoopbackHostHeader(hostnameOfHost(host)));
  }, {
    desktopSecret: deps.desktopReviewSecret,
    previewSecret: deps.devReviewSecret,
    previewOnly: isLocalReviewTrial,
    hosted: () => !isLocallyDeployed(),
    hostedForge: (prUrl) => reviewPostingTask.canRead(prUrl),
  });

  const readForgeProjectRegistration = (id: string) => {
    const configPath = workspaceConfigPath();
    const projectsAt = (path: string) => {
      try {
        return workspaceConfigSchema.parse(JSON.parse(readFileSync(path, 'utf8'))).projects;
      } catch {
        return undefined;
      }
    };
    return (projectsAt(configPath) ?? projectsAt(workspaceConfigBackupPath(configPath)))?.find((project) => project.id === id);
  };
  // Pin the directory before preflight. Recheck the project's registration and scope immediately before dispatch.
  const forgeProjectApproval = (id: string, root: string) => {
    const identity = projectFilesystemIdentity(root);
    const wasRegistered = readForgeProjectRegistration(id) !== undefined;
    return () => {
      const bootId = bootProjectCache ?? bootProjectFallback;
      if (!identity || (capabilities().singleProject && id !== bootId)
        || (id === bootId && identity !== bootRootIdentity) || projectFilesystemIdentity(root) !== identity) return false;
      const registered = readForgeProjectRegistration(id);
      return registered ? projectFilesystemIdentity(registered.root) === identity : !wasRegistered && id === bootId;
    };
  };

  app.use('/api/*', async (c, next) => {
    const hostName = hostnameOfHost(c.req.header('host'));
    // Strict twin of `isLoopbackHost`: a *missing* Host is untrusted here (an
    // absent header is not the "we defaulted to the loopback bind" case), and
    // the loopback match is anchored so `127.0.0.1.evil.com` does not pass.
    if (!isHostedMode() && !isLoopbackHostHeader(hostName)) {
      return c.json(
        {
          error: 'forbidden: unexpected Host header — this request did not originate from this machine (see #426)',
        },
        403,
      );
    }

    // /api/v1/health stays CORS-open for cross-origin discovery, but its Host is
    // still checked above: cross-origin is legitimate, DNS rebinding is not. The
    // path is spelled through V1_PREFIX rather than inline — an unversioned
    // literal here silently stopped matching when the API moved and left health
    // relying on the mutating-methods gate below to let its GETs through.
    if (c.req.path === `${V1_PREFIX}/health`) return next();

    if (MUTATING_METHODS.has(c.req.method)) {
      const origin = c.req.header('origin');
      if (origin !== undefined) {
        const originHost = hostnameOfOrigin(origin);
        // Compare the whole authority, not just the hostname: a different PORT
        // is a different web origin, and on a dev machine `http://localhost:3000`
        // is every bit as foreign as `https://evil.tld`. Matching on hostname
        // alone would let any page served from another loopback port (a local
        // dev server rendering attacker content, an XSS in a local app) start a
        // shell-capable agent here.
        const sameOrigin = !!originHost && authorityOfOrigin(origin) === authorityOfHost(c.req.header('host'));
        // The one legitimate cross-port case is the `npm run dev` Vite proxy:
        // the browser fetches same-origin from `localhost:5173`, Vite's
        // `changeOrigin` rewrites Host to `127.0.0.1:<api port>` but forwards
        // the original Origin, so the authorities no longer line up. The browser
        // already told us what it thinks: `Sec-Fetch-Site: same-origin` is a
        // forbidden header name that page JS cannot set, and a cross-port
        // attacker page gets `same-site`, never `same-origin`. Requiring it
        // (plus loopback on both ends) readmits the proxy without readmitting
        // the attack. Browsers too old to send Sec-Fetch metadata simply fail
        // closed here — they still work against a non-proxied cockpit.
        const isDevProxy =
          c.req.header('sec-fetch-site') === 'same-origin' &&
          isLoopbackHostHeader(originHost) &&
          isLoopbackHostHeader(hostName);
        if (!sameOrigin && !isDevProxy) {
          return c.json(
            {
              error: 'forbidden: cross-origin request rejected (same-origin only)',
            },
            403,
          );
        }
      }
      // Belt-and-suspenders for browsers that send Sec-Fetch metadata: an
      // explicit cross-site marker is rejected regardless of the Origin dance.
      if (c.req.header('sec-fetch-site') === 'cross-site') {
        return c.json(
          {
            error: 'forbidden: cross-site request rejected (same-origin only)',
          },
          403,
        );
      }
    }
    return next();
  });

  // The mirrored project-route table (spec "API Contracts → Project-scoped").
  // Every route below registers ONCE on this sub-app; `createApp` mounts it
  // twice — under `/api/v1/p/:projectId` (scoped) and under `/api/v1` (bound to
  // the boot project) — so both spellings share one handler and can never
  // drift. The resolver middleware binds `c.get('project')`:
  // no `projectId` param (unscoped mount) → the boot context, byte-identical to
  // the pre-workspace closures; `default` or the boot project's own id → the
  // boot context too; anything else → the lazy context map, with
  // `ProjectContextError` mapped to 404 (unknown) / 409 (missing root).
  // Named rather than inlined because both mounts share it — one function, so
  // the two spellings can never disagree about what `default` means.
  const resolveProjectScope = async (c: Context<ProjectApiEnv>, next: Next): Promise<Response | void> => {
    const raw = c.req.param('projectId');
    if (raw === undefined) {
      // The unscoped `/api/v1/*` resolver also matches `/api/v1/p/:projectId/…`; the prepare
      // family mounts after both, so keep the scoped mount's project instead of rebinding boot.
      if (c.get('project')) return next();
      c.set('project', bootContext);
      return next();
    }
    if (!projectIdSchema.safeParse(raw).success) {
      return c.json({ error: `unknown project: ${raw}` }, 404);
    }
    if (raw === 'default' || raw === (await resolveBootProject())) {
      c.set('project', bootContext);
      return next();
    }
    // Enforce the scope before opening a context: production and embedded
    // callers can inject an unfiltered context provider. Hiding registry rows
    // alone must not allow a direct URL to recover or mutate another project.
    if (capabilities().singleProject) {
      return c.json({ error: `unknown project: ${raw}` }, 404);
    }
    try {
      c.set('project', await contexts.context(raw));
    } catch (err) {
      if (err instanceof ProjectContextError) {
        if (err.reason === 'missing-root') return c.json({ error: `project folder not found: ${err.projectId}` }, 409);
        // Another live server owns this project's tasks (PR #2430).
        if (err.reason === 'in-use') return c.json({ error: err.message }, 409);
        return c.json({ error: err.message }, 404);
      }
      throw err;
    }
    return next();
  };

  const refusesTaskReviewReply = async (project: ProjectContext, run: RunRecord, requestId: string | undefined, text: string) => {
    if (!requestId || !reviewPublishChoice(text)) return false;
    const ask = run.asks?.find((row) => row.requestId === requestId);
    const preview = ask?.preview ?? (ask ? await readTaskDrafts(project.id, project.dataDir, run, ask) : undefined);
    return reviewChoiceNeedsChat(text, preview);
  };

  // ---- static GUI ----------------------------------------------------------
  const webDir = resolveWebDir();
  const distDir = join(webDir, 'dist');
  const HTML_TYPE = 'text/html; charset=utf-8';
  // The build these routes shipped with, read ONCE: the shell below is re-read per request, so
  // after an in-place update this differs from what the cockpit loaded and it can say so.
  const bootBuild = deps.webBuildId !== undefined ? deps.webBuildId : readWebBuildId(distDir);
  // An in-place rebuild changes the disk under a running process: name it so the cockpit can
  // offer Refresh or Restart (item-c8c69a). dist/ is this module's parent; tsx dev has no stamp.
  const serverDist = join(dirname(fileURLToPath(import.meta.url)), '..');
  const diskBuild = deps.diskBuild ?? createDiskBuildWatch({ webDist: distDir, serverDist, bootServer: readServerBuildId(serverDist) });
  app.use('/api/*', async (c, next) => {
    await next();
    try {
      if (bootBuild) c.res.headers.set(BUILD_HEADER, bootBuild);
      const disk = diskBuild();
      if (disk.web) c.res.headers.set(DISK_BUILD_HEADER, disk.web);
      if (disk.serverChanged !== null) c.res.headers.set(SERVER_DISK_HEADER, disk.serverChanged ? 'changed' : 'same');
    } catch {
      // Immutable headers (a proxied Response) — the next response carries it.
    }
  });
  // The same, for the health payload: the topic pushes it to an idle cockpit that makes no request.
  const buildHealth = () => {
    const disk = diskBuild();
    if (!bootBuild && !disk.web && disk.serverChanged === null) return {};
    const server: 'same' | 'changed' | null = disk.serverChanged === null ? null : disk.serverChanged ? 'changed' : 'same';
    return { build: { web: bootBuild, diskWeb: disk.web, server } };
  };
  const staticFile = (name: string, type: string, headers?: Record<string, string>) => (c: Context): Response => {
    // Read per request — the files are tiny and this keeps dev iteration live.
    //
    // Served out of the Vite build: the file is a `public/` asset of the web package, which the
    // build copies verbatim into `web/dist`. One home, one URL — the same bytes this route
    // hands out are what the bundle's own `<img src="/icon.svg">` asks for.
    // Without a build there is nothing to serve, which is a 404 rather than a crash (the shell
    // route answers the same dev-only state with its build hint).
    const body = readRegularFile(join(distDir, name));
    if (!body) return c.json({ error: 'not found' }, 404);
    return new Response(body, { headers: { 'content-type': type, ...headers } });
  };

  let hintLogged = false;
  const serveShell = (c: Context): Response | undefined => {
    const distIndex = join(distDir, 'index.html');
    // existsSync per request, like the reads below: `npm run build:web` in a
    // running cockpit takes effect on the next reload, no restart. That promise
    // only reaches a DEVICE if the shell says it may not be reused without
    // asking (SHELL_CACHE_CONTROL) — the assets it names are immutable, so one
    // cached shell pins an entire stale cockpit. Both responses carry it: the
    // hint page becomes the app the moment the build lands.
    const target = resolveGetRequest({
      path: c.req.path,
      distExists: existsSync(distIndex),
    });
    if (target === 'passthrough') return undefined;
    if (target === 'build-hint') {
      // Dev-only state (the tarball ships web/dist): serve the built-in hint
      // page instead of the app — the legacy fallback UI was deleted in R7.
      if (!hintLogged) {
        hintLogged = true;
        console.log('cezar: web/dist is missing — run `npm run build:web` to build the cockpit');
      }
      return new Response(BUILD_HINT_HTML, {
        headers: { 'content-type': HTML_TYPE, 'cache-control': SHELL_CACHE_CONTROL },
      });
    }
    return new Response(readFileSync(distIndex), {
      headers: { 'content-type': HTML_TYPE, 'cache-control': SHELL_CACHE_CONTROL },
    });
  };

  // Hashed bundles/fonts of the built app. Vite fingerprints every name, so
  // the bytes behind a URL never change — cache them hard. Only plain
  // filenames are served: `basename('..')` is `'..'` (it resolves to the
  // assets dir itself and readFileSync would throw EISDIR), so dot-segments
  // and separator-bearing params get a 404, not a 500.
  app.get('/assets/:file', (c) => {
    const file = c.req.param('file');
    if (!isSafeAssetFilename(file)) return c.json({ error: 'not found' }, 404);
    const body = readRegularFile(join(distDir, 'assets', file));
    if (!body) return c.json({ error: 'not found' }, 404);
    return new Response(body, {
      headers: {
        'content-type': assetContentType(file),
        'cache-control': ASSET_CACHE_CONTROL,
      },
    });
  });

  // The favicon packages/web/index.html points at (`/icon.svg`).
  app.get('/icon.svg', staticFile('icon.svg', 'image/svg+xml'));
  // Compatibility alias for the pre-rename public URL (BACKWARD_COMPATIBILITY.md §2).
  app.get('/open-mercato.svg', staticFile('icon.svg', 'image/svg+xml'));
  // Unhashed, so like the shell they may not be reused without asking. No service worker
  // caches anything: an installed cockpit fetches /api live (#1762).
  for (const [url, type] of Object.entries(INSTALL_FILES)) {
    app.get(url, staticFile(url.slice(1), type, { 'cache-control': SHELL_CACHE_CONTROL }));
  }

  // ---- meta ----------------------------------------------------------------
  // CORS — deliberately for /api/health ONLY (spec 011): the bookmarklets
  // fetch it cross-origin from github.com to discover which local ports run a
  // cockpit and which repo each serves. Health exposes no secrets beyond the
  // repo path/remote; every other endpoint stays same-origin.
  const healthCors = async (c: Context, next: Next): Promise<Response | void> => {
    c.header('access-control-allow-origin', '*');
    if (c.req.method === 'OPTIONS') {
      // Preflight (e.g. Chrome Private Network Access) — allow the plain GET.
      c.header('access-control-allow-methods', 'GET');
      c.header('access-control-allow-private-network', 'true');
      return c.body(null, 204);
    }
    await next();
  };
  app.use(`${V1_PREFIX}/health`, healthCors);
  // One builder for both transports: `GET /api/health` (the authoritative,
  // CORS-open discovery endpoint) and the `health` topic on `/api/v1/ws` below
  // push the byte-identical shape, so the two can never drift.
  // Deliberately UNANNOTATED: this literal is the source of the `/health` shape. Annotating it
  // with the api-client's `HealthResponse` made the contract circular — the DTO was declared by
  // hand, the handler was checked against it, and `AppType` then reported the hand-written type
  // back as if the server had proven it. Inferring here means the route says what it actually
  // sends, which is what lets the DTO be derived instead of maintained.
  const healthSnapshot = async () => {
    const [checks, repo, config, workspace] = await Promise.all([
      detectEnvironment(),
      getRepoInfo(bootRoot),
      loadConfig(bootRoot),
      workspaceSummary(),
    ]);
    // Additive fields only below — the pre-forge shape is the most
    // externally-depended-on JSON in the app (BACKWARD_COMPATIBILITY.md §2).
    const forge = resolveForge(repo, false, bootRoot, !isLocallyDeployed());
    return {
      version,
      runtimeId,
      // Spread rather than `latestVersion: update?.latest`: an `undefined` VALUE is dropped by
      // JSON.stringify, so the key is absent on the wire — but writing it unconditionally types
      // the key as always-present, which is a shape no client ever receives. The contract schema
      // says `.optional()`, and contract-parity.test.ts holds the two together.
      ...(update?.latest !== undefined ? { latestVersion: update.latest } : {}),
      repo,
      checks,
      defaultRunner: config.defaultRunner,
      // Non-blocking: cached availability or null-until-warm — health must never pay a `gh`
      // shell-out (the bookmarklet aborts its port probe at 800 ms). See detectGithubCached.
      forge: forge ? { kind: forge.kind, ...(forge.detectCached() ?? {}) } : null,
      // Workspace enumeration (multi-project spec) — additive, id+name ONLY.
      // NEVER `projects[].root` here: health is the one CORS-open route, and
      // the repoRoot trim above exists precisely to keep absolute paths and
      // usernames away from cross-origin readers (#431) — per-project roots
      // would reintroduce that leak once per registered project. Absolute
      // roots live on the same-origin GET /api/projects instead. An
      // unreadable workspace degrades to `projects: []`.
      projects: workspace.projects,
      bootProject: workspace.bootProject,
      ...(process.env.CEZ_INSTANCE_ID ? { instanceId: process.env.CEZ_INSTANCE_ID } : {}),
      ...diskHealth(bootRoot, undefined, undefined, diskGuard.status()),
      ...buildHealth(),
    };
  };
  // The scope-dependent fields, added per send: the cache below is process-wide, so a phone must
  // not read the desktop's view from it, nor its refresh change what a desktop reads.
  const healthForReader = (snapshot: Awaited<ReturnType<typeof healthSnapshot>>) => {
    const caps = capabilities();
    return {
      // Health is CORS-open and, in hosted mode, reachable off the loopback —
      // so any site/host that reads it would learn the developer's absolute
      // checkout path and username (#431). Local mode keeps the full path (the
      // protected bookmarklet shape); hosted/remote mode trims it to a basename.
      // NB this narrows the VALUE of a field named in BACKWARD_COMPATIBILITY.md
      // §2: the field is always present and a string, but under CEZ_REMOTE it is
      // no longer an absolute path. Deliberate — a hosted cockpit's paths are on
      // a machine the reader does not have anyway. See §2's `repoRoot` note.
      repoRoot: caps.localHandoff ? bootRoot : basename(bootRoot),
      capabilities: caps,
      ...snapshot,
    };
  };
  // Health's `attention` counts (switcher spec § Counts field): only for an authenticated reader —
  // a phone in the relay scope or a hosted cockpit — and added per response, never to the cache or
  // the CORS-open `health` topic. `waiting` is set once the manager engine exists, below.
  let waitingOnUser: () => Promise<number> = async () => 0;
  // The Older setting lives in workspace ui-state; its PUT re-counts the `questions` topic. Set below.
  let refreshQuestions: () => void = () => {};
  const attentionForReader = async (caps: ReturnType<typeof capabilities>): Promise<{ attention?: { waiting: number; failed: number } }> => {
    if (!inRelayScope() && caps.localHandoff) return {};
    const waiting = Math.max(0, Math.floor(await waitingOnUser().catch(() => 0)));
    // Built contexts only: counting must never build one, and health is polled.
    const stores = new Set([bootContext.store, ...contexts.ids().flatMap((id) => contexts.peek(id)?.store ?? [])]);
    let failed = 0;
    for (const store of stores) for (const run of store.listRuns()) if (flaggedFailed(run)) failed += 1;
    return { attention: { waiting, failed } };
  };
  // ---- server-side health cache (stale-while-revalidate) -------------------
  // The snapshot is expensive: ~0.8 s of agent-CLI `--version` probes plus
  // ~0.4 s of git. Paying that on the browser's FIRST `GET /api/health` is
  // exactly the few-seconds-blank the cockpit showed at load. So on the live
  // server the snapshot is computed at the server's OWN pace: both the GET and
  // the WS `health` topic serve the cached value immediately and revalidate
  // behind the response, and the cache is pre-warmed at boot so that first
  // request lands on a warm value instead of the cold compute.
  const HEALTH_TTL_MS = 5_000;
  // The staleness CEILING, which is a different job from the TTL above. The TTL
  // decides how often a revalidation is kicked off; on its own it bounds nothing,
  // because the revalidation is fire-and-forget. While a cockpit holds the
  // `health` topic the publisher's interval keeps the cache warm and the two are
  // the same number — but the normal state of a background `cezar serve` is NO
  // subscriber, and then nothing refreshes the cache at all: the next `GET
  // /api/health`, an hour later, would answer with the boot pre-warm's payload
  // and only the request AFTER it would see the truth. That endpoint is the
  // bookmarklet contract (BACKWARD_COMPATIBILITY.md §2, "the most
  // externally-depended-on JSON in the app") and `repo.branch` going stale is
  // literally #369, so past this age correctness beats the latency win and the
  // read waits for the compute. `refreshHealth` dedupes, so waiting costs one.
  const HEALTH_MAX_STALE_MS = 60_000;
  /** Whatever `healthSnapshot` actually returns — see the note there. */
  type HealthPayload = Awaited<ReturnType<typeof healthSnapshot>>;
  let healthCache: { at: number; payload: HealthPayload; body: string } | undefined;
  let healthInFlight: Promise<HealthPayload> | undefined;
  // Set while the topic has a subscriber; a change a refresh detects is pushed
  // here (a noop when nobody is listening).
  let publishHealth: (data: unknown) => void = () => {};

  // Outside any relay scope, so what it publishes is always the desktop's view.
  const refreshHealth = (): Promise<HealthPayload> => outsideRelayScope(() => {
    // Dedupe: a GET's background revalidation and the topic's interval tick
    // share ONE compute (and one set of CLI spawns) rather than racing two.
    if (healthInFlight) return healthInFlight;
    healthInFlight = (async () => {
      try {
        const payload = await healthSnapshot();
        const stamped = healthForReader(payload);
        const body = JSON.stringify(stamped);
        const changed = body !== healthCache?.body;
        healthCache = { at: Date.now(), payload, body };
        if (changed) publishHealth(stamped); // only a real change reaches the wire
        return payload;
      } finally {
        healthInFlight = undefined;
      }
    })();
    return healthInFlight;
  });

  // The read the GET and the topic snapshot share. On the live server (a hub is
  // injected) it answers from cache instantly and revalidates behind the
  // response; without a hub — a bare app in tests — there is no refresher
  // keeping a cache coherent, so it computes fresh, exactly as before.
  const readHealth = async (): Promise<HealthPayload> => {
    if (!deps.socketHub) return healthSnapshot();
    if (!healthCache) return refreshHealth(); // first ever: nothing to serve yet
    const age = Date.now() - healthCache.at;
    if (age > HEALTH_MAX_STALE_MS) return refreshHealth(); // too old to serve — wait for the truth
    if (age > HEALTH_TTL_MS) void refreshHealth(); // stale: refresh, don't wait on it
    return healthCache.payload;
  };

  // ---- chained family: health (workspace-level) ----------------------------
  // Written as ONE chained expression rather than a loose `app.get(...)`
  // statement because Hono accumulates its route types through the chain: a
  // statement's return value is discarded, so `typeof app` would record nothing
  // and `hc<AppType>` would have no endpoint to offer. `createApp` mounts this
  // under both `/api` (the frozen legacy spelling) and `/api/v1`.
  const healthRoutes = new Hono().get('/health', async (c) => {
    if (!isHostedMode() && !inRelayScope()) {
      const proof = proveDesktopReviewListener(c.req.header('x-cezar-desktop-challenge'), deps.desktopReviewSecret);
      if (proof) c.header('x-cezar-desktop-proof', proof);
    }
    const body = healthForReader(await readHealth());
    return c.json({ ...body, ...(await attentionForReader(body.capabilities)) });
  });

  // The push twin of the poll it replaced (#369): while at least one cockpit
  // holds the `health` topic the server re-reads the snapshot on the old 5 s
  // cadence and broadcasts ONLY when it changed — a `git checkout` in a
  // terminal reaches every open tab within a tick — and an idle workspace (no
  // subscriber) runs no timer. Nothing server-side watches `.git/HEAD`, so the
  // interval stays the honest mechanism; it just lives behind the socket now
  // instead of N tabs × 5 s HTTP polls. Every tick and every subscriber read
  // goes through the cache above, so N subscribers still cost one compute.
  deps.socketHub?.registerTopic(
    'health',
    {
      snapshot: async () => healthForReader(await readHealth()),
      start: (publish) => {
        publishHealth = publish;
        const timer = setInterval(() => void refreshHealth(), HEALTH_TTL_MS);
        timer.unref?.();
        return () => {
          clearInterval(timer);
          publishHealth = () => {};
        };
      },
    },
    // health IS the CORS-open discovery payload (#431), so it is the one topic
    // safe for any local page — including a cross-port page admitted by the
    // loopback fallback on a no-Sec-Fetch browser. Every other (future) topic
    // keeps the default: trusted connections only.
    { loopbackReadable: true },
  );
  // Pre-warm on the live-server path only (startServer injects the hub; a bare
  // app in tests does not, so tests never spawn the probes here): the cache
  // fills while the browser is still downloading the bundle, so its first
  // `GET /api/health` reads a warm value instead of the cold ~1 s compute.
  if (deps.socketHub) void refreshHealth();
  // The Machine card's live channel (spec `.ai/specs/2026-09-20-host-resource-telemetry.md`):
  // demand-driven like every topic — the sampler's timer starts on 0→1 and stops on 1→0, so an
  // idle workspace pays nothing — and trusted-only by the DEFAULT options, deliberately: unlike
  // health this is not a discovery payload, so a foreign local page admitted by the loopback
  // fallback must not be able to read which machine it is sitting on.
  const hostSampler = deps.hostSampler ?? hostUsageSampler;
  deps.socketHub?.registerTopic('host', {
    snapshot: async () => hostSampler.sampleHostUsage(),
    start: (publish) => hostSampler.onHostUsage(publish),
  });
  /**
   * Warm the whole of cezar's agent knowledge — the three discovered defaults AND every extra
   * account — so no reader ever pays the first shell-out.
   *
   * Which login each agent is signed into is operating knowledge, not a settings-page detail: the
   * composer, the action gate, the accounts pane and every run resolution ask for it. So the server
   * learns it once, at boot, and keeps it (see the asymmetric cache lifetime in
   * `core/provider-auth.ts`); on-demand refresh rides on `?refresh=1` and on the explicit
   * invalidations — connect, repoint, remove, runtime rejection.
   *
   * Extra accounts are warmed ONE AT A TIME, after the defaults. Each is a CLI spawn, and a machine
   * with several accounts would otherwise fan out a spawn storm at exactly the moment the browser is
   * fetching the bundle; nothing is waiting on this, so sequential costs nothing that matters.
   *
   * Hosted mode warms only the defaults unless its operator explicitly enabled remote account
   * management; otherwise the agent-profiles family is refused there.
   */
  const warmAgentKnowledge = async (): Promise<void> => {
    await providerAuth.status().catch(() => {});
    if (!accountsEnabled()) return;
    const store = await loadAgentAccounts().catch(() => defaultAgentAccountStore());
    for (const account of listAgentProfiles(store, PROVIDER_IDS)) {
      if (account.isDefault || account.apiKeyAccount) continue; // defaults are covered by status(); API keys need no CLI probe
      await providerAuth
        .profileStatus(account.provider, { id: account.id, configDir: account.path })
        .catch(() => {});
    }
  };
  // Same gate as `refreshHealth`, same reason (startServer injects the hub; a bare app in tests does
  // not, so tests never spawn probes here). Fire-and-forget: a probe that fails leaves that row
  // cold, which is exactly the state every reader already handles.
  if (deps.socketHub) void warmAgentKnowledge();

  // ---- chained family: host model catalog (workspace-level) ----
  const modelsRoutes = new Hono<ProjectApiEnv>()
    // `modelDiscoveryRunnerSchema` is the contract's own list of the runners with an
    // authoritative host-local catalog (#794, #784), so the client compiles against exactly what
    // this validates. A runner absent from it has no discovery path and this 400s.
    .get(
      '/models',
      // Two validators so each keeps its own message; the second one's output is what `valid` reads.
      queryZodValidator(z.object({ refresh: modelsRefreshQuery }), { message: 'refresh must be 1 or true' }),
      queryZodValidator(
        z.object({
          runner: z.union([z.string(), z.array(z.string()).transform((v) => v[0] as string)]).pipe(modelDiscoveryRunnerSchema),
          refresh: modelsRefreshQuery,
        }),
        { message: 'runner must be claude, codex, opencode, cursor, junie, antigravity, or kimi' },
      ),
      async (c) => {
        const query = { data: c.req.valid('query') };
        if (query.data.refresh === '1' || query.data.refresh === 'true') {
          return c.json(await modelCatalog.reprobe(query.data.runner));
        }
        return c.json(await modelCatalog.get(query.data.runner));
      },
    );

  /**
   * Resolve `profileId` (absent = the discovered default) into a concrete account for `provider`.
   *
   * A dangling id is an ERROR here rather than the silent fall-back to the default that run
   * resolution performs. The difference is who is asking: a run is replaying a stored reference
   * and the default is the only safe answer it can act on, whereas a route is answering a user
   * who just named an account — telling them "unknown account" is honest, and quietly connecting
   * or reporting on a different one is not.
   */
  const resolveWorkspaceProfile = async (
    provider: ProviderId,
    profileId?: string,
  ): Promise<{ profile: ResolvedAgentProfile } | { error: string }> => {
    if (profileId === undefined || profileId === DEFAULT_AGENT_ACCOUNT_ID) {
      return { profile: defaultAgentProfile(provider) };
    }
    let accounts: readonly AgentAccount[];
    try {
      accounts = (await loadAgentAccounts()).accounts;
    } catch {
      return { error: `unknown ${provider} account: ${profileId}` };
    }
    const stored = accounts.find((a) => a.id === profileId && a.provider === provider);
    if (!stored) return { error: `unknown ${provider} account: ${profileId}` };
    return { profile: resolveStoredProfile(stored) };
  };

  const taskAdmissionProfile = async (repoRoot: string, provider: ProviderId, profileId?: string) => {
    if (profileId !== undefined) return resolveWorkspaceProfile(provider, profileId);
    const accounts = await loadFallbackAccounts();
    return { profile: accounts ? selectProfile(accounts, { provider, repoRoot }) : defaultAgentProfile(provider) };
  };

  /**
   * The environment a terminal handoff must carry so the CLI lands on the right account.
   *
   * `profileId` is the one RECORDED on the step that owns the session, never the project's
   * current selection: `claude --resume <id>` reads `<configDir>/sessions`, so a handoff for a
   * run started on the work account and resumed after the project was switched back would find
   * nothing and silently open a fresh conversation.
   */
  const handoffEnv = async (
    provider: ProviderId,
    profileId: string | undefined,
    /** A fresh CLI follows the current project selection. A resume uses the recorded id. */
    repoRoot?: string,
  ): Promise<{ env: Record<string, string> } | { error: string }> => {
    const accounts = repoRoot === undefined ? undefined : await loadAgentAccounts().catch(() => undefined);
    const resolved = accounts
      ? { profile: selectProfile(accounts, { provider, repoRoot }) }
      : await resolveWorkspaceProfile(provider, profileId);
    if ('error' in resolved) {
      return { error: `this session belongs to an account that no longer exists (${profileId})` };
    }
    const { profile } = resolved;
    // Terminal handoff serializes env values into shell source. A config directory alone
    // could also let a resume pick up ambient credentials for the managed endpoint.
    if (profile.apiKeyAccount) return { error: 'API-key accounts run in the cockpit. Continue the task here.' };
    return { env: profile.isDefault ? {} : profileEnv(provider, profile.path) };
  };

  /** The copy-paste fallback shown when no terminal could be opened — same account, spelled for
   *  this platform's shell. `null` when the dir cannot be embedded safely, which is a refusal. */
  const handoffFallbackCommand = (cwd: string, command: string, env: Record<string, string>): string | null => {
    const prefixed = withEnvPrefix(command, env, process.platform);
    return prefixed === null ? null : `cd '${cwd}' && ${prefixed}`;
  };

  /** A project's realpath'd root, or null when the id is unknown. The boot project resolves to
   *  `bootRoot` even without a registry row — `resolveProjectScope` serves it the same way, and a
   *  repo booted into a non-empty registry is never registered (telemetry d81f8db7). */
  const projectRootFor = async (projectId: string): Promise<string | null> => {
    try {
      const registry = (await loadWorkspaceConfig()).projects;
      const registered = registry.find((p) => p.id === projectId)?.root;
      if (registered !== undefined) return registered;
      if (projectId !== 'default' && projectId !== (await resolveBootProject(registry))) return null;
      return await realpath(bootRoot).catch(() => bootRoot);
    } catch {
      return null;
    }
  };

  /** Every project the task-tag wire can name: the registry plus the unregistered boot project. */
  const taskTagProjectRoots = async (): Promise<Array<{ id: string; root: string }>> => {
    const projects = (await loadWorkspaceConfig()).projects;
    const registry = projects.map((p) => ({ id: p.id, root: p.root }));
    const bootId = await resolveBootProject(projects).catch(() => undefined);
    if (bootId !== undefined && !registry.some((p) => p.id === bootId)) {
      registry.push({ id: bootId, root: await realpath(bootRoot).catch(() => bootRoot) });
    }
    // `default` is the reserved boot alias every scoped route accepts; never a display id.
    const bootRootReal = bootId === undefined ? undefined : registry.find((p) => p.id === bootId)?.root;
    registry.push({ id: 'default', root: bootRootReal ?? (await realpath(bootRoot).catch(() => bootRoot)) });
    return registry;
  };

  // ---- chained family: agent providers (workspace-level) ----
  // One watch per account: a second Connect restarts its schedule instead of doubling it.
  const loginWatches = new Map<string, () => void>();
  const watchOpenedLogin = (provider: ProviderId, profile: { id: string; isDefault: boolean; path: string | null }, sid?: string) => {
    const key = `${provider}\u0000${profile.id}`;
    loginWatches.get(key)?.();
    const check = async (): Promise<boolean> => {
      if (profile.isDefault) {
        const row = (await providerStatus({ refresh: true })).providers.find((candidate) => candidate.provider === provider);
        // The cockpit does not poll provider status, so the card learns about the login here.
        if (row?.status === 'connected') workspaceEvents.emit('provider-status', row);
        return row?.status === 'connected';
      }
      providerAuth.forgetProfileStatus(provider, profile.id);
      return (await providerAuth.profileStatus(provider, { id: profile.id, configDir: profile.path })).status === 'connected';
    };
    const cancel = watchLogin(check, () => {
      loginWatches.delete(key);
      track('provider_connected', { label: provider }, { sid });
      // A terminal sign-in resumes what was blocked too (spec 2026-11-18-inline-account-reconnect).
      void loginSessions.accountConnected(provider, profile.id);
    }, deps.loginWatchOffsetsMs ?? LOGIN_WATCH_OFFSETS_MS);
    loginWatches.set(key, cancel);
  };

  // Inline account reconnect (spec 2026-11-18-inline-account-reconnect).
  const loginSessions = deps.loginSessions ?? new LoginSessionManager({
    resolveProfile: async (provider, id) => {
      const resolved = await resolveWorkspaceProfile(provider, id);
      return 'profile' in resolved && resolved.profile.apiKeyAccount
        ? { error: 'Manage the API key in Settings → Agents → Accounts.' }
        : resolved;
    },
    loginCommand: (provider, configDir) => providerAuth.loginCommand(provider, configDir),
    // The user's completed login is the evidence the provider-auth spec asks for, so the incident
    // is lifted before the fresh probe that must answer connected.
    confirmConnected: async (provider, profile) => {
      if (profile.isDefault) {
        liftDefaultIncident(provider);
        const row = (await providerStatus({ refresh: true })).providers.find((candidate) => candidate.provider === provider);
        if (row) workspaceEvents.emit('provider-status', row);
        return loginConfirmation(row);
      }
      // No `provider-status` here: that event carries default-login rows only.
      providerAuth.recheckProfileAuthFailure(provider, profile.id);
      providerAuth.forgetProfileStatus(provider, profile.id);
      return loginConfirmation(await providerAuth.profileStatus(provider, { id: profile.id, configDir: profile.path }));
    },
    watchExecutable: (executable, env) => {
      const started = macOsQuarantinedIdentity(executable, { env });
      return started ? () => noteMacOsExecutableRan(started) : undefined;
    },
    // Consulted only off a phone, where it is exactly the Connect gate.
    remoteAccountsEnabled: accountsEnabled,
    emit: (event, payload) => workspaceEvents.emit(event, payload),
    openTerminal: (command) => openTerminal(bootRoot, command),
    watchTerminal: (provider, profile) => watchOpenedLogin(provider, { id: profile.id, isDefault: profile.isDefault, path: profile.isDefault ? null : profile.path }),
    readIdentity: (provider, configDir) => readAccountIdentity(provider, configDir),
    // The cockpit refetches accounts on the session's `connected` event.
    markSignedIn: async (provider, profileId) => { await markAccountSignedIn(provider, profileId); },
    dryRun: () => process.env.CEZ_DRY_RUN === '1',
  });

  deps.onDispose?.(() => loginSessions.dispose());
  // Accounts added from the cockpit whose sign-in never finished (spec 2026-11-24-add-account-in-cockpit).
  void sweepPendingAccounts({ isLive: (provider, id) => loginSessions.isLive?.(provider, id) ?? false }).catch(() => []);
  // The user's own action (a sign-in, Check again) or a turn that answered: lift the latched
  // incident, so the next probe and the resume are not refused by it.
  const liftDefaultIncident = (provider: ProviderId): void => {
    const latched = providerAuth.peekStatus()?.providers.find((row) => row.provider === provider)?.authFailureId;
    if (latched) providerAuth.clearRuntimeAuthFailure(provider, latched);
  };
  // A long-lived session can still answer on a login new sessions are refused: one resume per
  // 10 minutes, and at most one check a minute while nothing waits on the account.
  const workedGate = accountWorkedGate(60_000, 10 * 60_000);
  const onWorked = async (provider: ProviderId, profileId: string): Promise<void> => {
    if (!workedGate.take({ provider, profileId })) return;
    if (!(await blockedOnAccount(provider, profileId))) return;
    workedGate.resumed({ provider, profileId });
    if (profileId === DEFAULT_AGENT_ACCOUNT_ID) liftDefaultIncident(provider);
    else {
      providerAuth.recheckProfileAuthFailure(provider, profileId);
      providerAuth.forgetProfileStatus(provider, profileId);
    }
    await loginSessions.accountConnected(provider, profileId);
  };
  const offWorked = onAccountWorked(({ provider, profileId }) => void onWorked(provider, profileId).catch(() => {}));
  deps.onDispose?.(offWorked);
  const blockedOnAccount = async (provider: ProviderId, profileId: string): Promise<boolean> =>
    (capabilities().managers !== false && managerEngine.hasAuthFailed(provider, profileId))
    || (await workspaceProjectSources({ salvageColdRuns: true })).some((project) => project.available
      && project.runs().some((run) => authParkForAccount(run, provider, profileId)));

  // `npm prefix -g` and the PATH probes cost a process each: one answer serves for 30 s (#2474 review).
  let updateEnvCache: { at: number; env: Promise<InstallEnv> } | null = null;
  const updateInstallEnv = (): Promise<InstallEnv> => {
    if (!updateEnvCache || Date.now() - updateEnvCache.at > 30_000) {
      updateEnvCache = { at: Date.now(), env: (deps.agentSetupProbeEnv ?? probeInstallEnv)() };
    }
    return updateEnvCache.env;
  };
  const providersRoutes = new Hono<ProjectApiEnv>()
    .get(
      '/providers/status',
      queryZodValidator(z.object({ refresh: queryValue.refine((v) => v === undefined || v === '1') }), { message: 'refresh must be 1 when provided' }),
      async (c) => {
        const query = { data: c.req.valid('query') };
        return c.json(await providerStatus({ refresh: query.data.refresh === '1' }));
      },
    )

    .put(
      '/providers/:provider/enabled',
      paramZodValidator(z.object({ provider: providerParamSchema }), { message: 'provider and enabled boolean are required' }),
      jsonZodValidator(providerEnabledSchema, { message: 'provider and enabled boolean are required' }),
      async (c) => {
        const provider = { data: c.req.valid('param').provider };
        const body = { data: c.req.valid('json') };
        let workspace: WorkspaceConfig;
        try {
          workspace = await workspaceConfig.mergeWrite((config) => {
            const disabled = new Set(config.disabledProviders);
            if (body.data.enabled) disabled.delete(provider.data);
            else disabled.add(provider.data);
            config.disabledProviders = PROVIDER_IDS.filter((id) => disabled.has(id));
          });
        } catch {
          return c.json({ error: 'Provider preference could not be saved.' }, 500);
        }
        const result = applyProviderEnablement(
          await providerAuth.status(),
          workspace.disabledProviders,
        );
        const row = result.providers.find(({ provider: id }) => id === provider.data);
        if (row) workspaceEvents.emit('provider-status', row);
        return c.json(result);
      },
    )

    .post(
      '/providers/:provider/retry',
      paramZodValidator(z.object({ provider: providerParamSchema }), { message: 'provider and current authFailureId are required' }),
      jsonZodValidator(providerRetrySchema, { message: 'provider and current authFailureId are required' }),
      async (c) => {
        const provider = { data: c.req.valid('param').provider };
        const body = { data: c.req.valid('json') };
        if (!providerAuth.clearRuntimeAuthFailure(provider.data, body.data.authFailureId)) {
          return c.json({ error: 'Authentication incident changed. Refresh and try again.' }, 409);
        }
        const result = await providerStatus({ refresh: true });
        const row = result.providers.find(({ provider: id }) => id === provider.data);
        if (row) workspaceEvents.emit('provider-status', row);
        // The incident this retry cleared is over: resume what was parked on it.
        if (row?.status === 'connected') void loginSessions.accountConnected(provider.data, DEFAULT_AGENT_ACCOUNT_ID);
        return c.json(result);
      },
    )

    .post('/providers/connect', jsonZodValidator(providerConnectSchema, { message: `provider must be one of ${RUNNER_IDS.join(', ')}` }), async (c) => {
      const body = { data: c.req.valid('json') };
      const sid = deviceSid(c.req.header('x-cezar-sid'));

      const provider = body.data.provider as ProviderId;
      // A NAMED account is refused in hosted mode unless the operator opted in. This happens
      // before resolution, exactly like every sibling route in the agent-profiles family; checking
      // later would already have read `~/.cezar/agent-accounts.json`, built a command carrying the
      // account's absolute path (which both the success body and the hosted 409 echo), and — for a
      // stored account — spawned a probe. It would also answer `unknown account: <id>` for a wrong
      // id, which is an enumeration oracle for the very ids the hosted listing withholds. The
      // bare-provider spelling keeps its existing behaviour: it names no host path and is how the
      // Providers card has always worked.
      if (body.data.profileId !== undefined
        && body.data.profileId !== DEFAULT_AGENT_ACCOUNT_ID
        && !accountsEnabled()) {
        return c.json(hostedProfileRefusal, 409);
      }
      // Resolve the account BEFORE anything else: both the command and the status probe below
      // must describe the same one, or the pane reports on the personal login while the terminal
      // signs into the work login.
      const resolved = await resolveWorkspaceProfile(provider, body.data.profileId);
      if ('error' in resolved) return c.json({ error: resolved.error }, 400);
      const { profile } = resolved;
      if (profile.apiKeyAccount) return c.json({ error: 'Manage the API key in Settings → Agents → Accounts.' }, 409);
      const command = providerAuth.loginCommand(provider, profile.isDefault ? null : profile.path);
      // Fail closed: a config dir that cannot be embedded safely in this platform's shell has no
      // safe degradation. Running the bare command would sign the user into a DIFFERENT account
      // than the one they clicked, and nothing in the terminal would say so.
      if (command === null) {
        trackLoginNotOpened(provider, 'invalid_folder', sid);
        return c.json({ error: `This account's folder cannot be used in a terminal command: ${profile.configDir}` }, 409);
      }
      // An account may name a folder that does not exist yet, and Codex refuses a missing
      // CODEX_HOME in both the probe and the login (#1918). Local only: hosted never creates host folders.
      if (!profile.isDefault && capabilities().localHandoff) {
        try {
          await mkdir(profile.path, { recursive: true, mode: 0o700 });
        } catch {
          trackLoginNotOpened(provider, 'invalid_folder', sid);
          return c.json({ error: `This account's folder could not be created: ${profile.configDir}`, command }, 409);
        }
      }
      // BOTH branches must mean "is this account signed in NOW". The default branch refreshes; the
      // account branch has to evict first, because `profileStatus` serves the per-account cache and
      // a connected answer there stands for CONNECTED_TTL_MS. Without this, Connect after a
      // `claude /logout` answers "already connected", opens nothing, and the user is stuck — and it
      // would contradict this module's own invariant that opening a login is one of the things
      // cezar CAN observe and therefore invalidates explicitly rather than waiting out a window.
      if (!profile.isDefault) providerAuth.forgetProfileStatus(provider, profile.id);
      const row = profile.isDefault
        ? (await providerAuth.status({ refresh: true })).providers.find(
          (candidate) => candidate.provider === provider,
        )
        : await providerAuth.profileStatus(provider, { id: profile.id, configDir: profile.path });
      if (!row) {
        return c.json({ error: 'Authentication could not be verified. Try again.' }, 500);
      }

      // Dry run: a mock signed-out agent "signs in" without a terminal (CEZ_MOCK_PROVIDERS_SIGNED_OUT).
      if (mockProviderSignedOut(provider)) {
        mockProviderSignIn(provider);
        return c.json({ opened: true as const, command });
      }
      if (row.status === 'connected' && !body.data.reconnect) {
        trackLoginNotOpened(provider, 'already_connected', sid);
        return c.json({ opened: false, connected: true, command });
      }
      if (row.status === 'not-installed') {
        trackLoginNotOpened(provider, 'not_installed', sid);
        return c.json({ error: row.hint ?? providerAuth.installHint(provider), command }, 409);
      }
      // `unknown` (inconclusive output, timeout, unexpected exit) falls through to the login like
      // `disconnected`: the CLI is installed, and its own login is the one surface that can say
      // what is wrong. Refusing here left Connect a dead end that "Try again" re-probed into.
      if (!capabilities().localHandoff) {
        trackLoginNotOpened(provider, 'hosted', sid);
        return c.json({ error: 'Run this command on the machine hosting cezar.', command }, 409);
      }
      let opened = false;
      try {
        // No `env` argument: `loginCommand` already rendered the account's config dir INTO the
        // command, because this string is also the copy-paste fallback the pane shows. Passing
        // it again here would set the variable twice.
        opened = await openTerminal(bootRoot, command);
      } catch {
        // Terminal handoff is best-effort; the exact command remains the safe fallback.
      }
      if (!opened) {
        trackLoginNotOpened(provider, 'no_terminal', sid);
        return c.json({ error: 'No terminal emulator could be opened. Run this command manually.', command }, 409);
      }
      trackLoginOpened(provider, row.status === 'unknown' ? 'unknown' : 'disconnected', sid);
      watchOpenedLogin(provider, { id: profile.id, isDefault: profile.isDefault, path: profile.isDefault ? null : profile.path }, sid);
      return c.json({ opened: true, command });
    })

    // Inline account reconnect (spec 2026-11-18-inline-account-reconnect): the vendor's own sign-in,
    // relayed to the card instead of a terminal. Tokens and pasted keys never reach a response.
    .post('/providers/login', jsonZodValidator(loginSessionStartSchema, { message: `provider must be one of ${RUNNER_IDS.join(', ')}` }), async (c) => {
      const result = await loginSessions.start(c.req.valid('json'), { local: capabilities().localHandoff, phone: inRelayScope() });
      return loginSessionReply(c, result, inRelayScope());
    })
    .post(
      '/providers/login/:sessionId/input',
      paramZodValidator(z.object({ sessionId: z.string().min(1).max(64) }), { message: 'unknown login session' }),
      jsonZodValidator(loginSessionInputSchema, { message: 'code or apiKey is required' }),
      async (c) => loginSessionReply(c, await loginSessions.input(c.req.valid('param').sessionId, c.req.valid('json')), inRelayScope()),
    )
    .delete(
      '/providers/login/:sessionId',
      paramZodValidator(z.object({ sessionId: z.string().min(1).max(64) }), { message: 'unknown login session' }),
      async (c) => loginSessionReply(c, await loginSessions.cancel(c.req.valid('param').sessionId), inRelayScope()),
    )

    // Offered next to an "X or newer is required" agent error: hands the CLI's own self-update to
    // a terminal, like Connect hands it the login.
    .post(
      '/providers/:provider/update',
      paramZodValidator(z.object({ provider: providerParamSchema }), { message: 'unknown provider' }),
      async (c) => {
        const provider = c.req.valid('param').provider as ProviderId;
        const sid = deviceSid(c.req.header('x-cezar-sid'));
        const plan = providerAuth.updatePlan(provider, await updateInstallEnv());
        const command = plan?.command ?? null;
        if (command === null) {
          trackUpdateOpened(provider, 'unsupported', sid);
          return c.json({ error: 'This agent has no update command of its own. Update it the way you installed it.' }, 409);
        }
        // A command cezar does not vouch for is shown, never run (`core/agent-install.ts`). One refusal
        // with the hosted one: a separate `c.json` tipped AppType over TS7056 on Windows (#2474).
        const runnable = plan?.runnable === true;
        if (!runnable || !capabilities().localHandoff) {
          trackUpdateOpened(provider, runnable ? 'hosted' : 'unsupported', sid);
          const error = runnable ? 'Run this command on the machine hosting cezar.' : 'cezar does not run this update itself. Run it in a terminal.';
          const shown = !capabilities().localHandoff ? withoutHostPaths(command) : command;
          return c.json({ error, command: shown }, 409);
        }
        let opened = false;
        try {
          // Home, not the repo: a project's `.npmrc` must not redirect a global (or sudo) npm install.
          opened = await openTerminal(homedir(), command);
        } catch {
          // Best-effort, as for Connect: the command is the fallback.
        }
        if (!opened) {
          trackUpdateOpened(provider, 'no_terminal', sid);
          return c.json({ error: 'No terminal emulator could be opened. Run this command manually.', command }, 409);
        }
        trackUpdateOpened(provider, 'opened', sid);
        return c.json({ opened: true as const, command });
      },
    );

  // ---- chained family: agent profiles / accounts (workspace-level) ----------
  // Extra config dirs for a SECOND login of the same agent CLI (spec
  // 2026-07-29-agent-profiles). Workspace-level and therefore SINGLE-MOUNT: an account belongs to
  // the person and the machine, never to a repo, and a project-scoped spelling would be a second
  // surface to protect with no consumer. Which account a project uses is a field on
  // `PATCH /api/v1/projects/:projectId` instead.
  //
  // Remote access is explicitly opt-in: a profile points an agent at a directory on the host, and
  // the listing echoes absolute paths carrying the username. `CEZ_REMOTE_AGENT_ACCOUNTS=1` says
  // the operator has placed the remote cockpit behind an authenticated perimeter. Desktop-open
  // actions remain local-only regardless of that flag.

  /**
   * This agent's own USER-scope config files, resolved inside ONE account's folder.
   *
   * Straight from the catalog — the single home of config-file vendor knowledge — with an
   * `AgentHomePaths` whose slot for this provider is the account's dir. That is what makes a second
   * login's `settings.json` the file you open rather than the default account's, and it keeps the
   * ids opaque and stable so the open route below never takes a path from the client.
   */
  const accountFiles = async (profile: ResolvedAgentProfile) => {
    const home: AgentHomePaths = {
      ...agentHomePaths(),
      ...(profile.provider === 'claude' ? { claude: profile.path } : {}),
      ...(profile.provider === 'codex' ? { codex: profile.path } : {}),
      ...(profile.provider === 'opencode' ? { opencodeConfig: profile.path } : {}),
      ...(profile.provider === 'cursor' ? { cursor: profile.path } : {}),
      ...(profile.provider === 'omp' ? { omp: profile.path } : {}),
      ...(profile.provider === 'pi' ? { pi: profile.path } : {}),
    };
    const defs = listConfigFiles().filter(
      (def) => def.scope === 'user' && def.runners.includes(profile.provider),
    );
    return Promise.all(
      defs.map(async (def) => {
        const path = def.resolve(bootRoot, home);
        return { id: def.id, label: basename(path), path, exists: (await statConfigPath(path)).exists };
      }),
    );
  };

  /** Build the wire row for one resolved profile: its dir state plus whatever auth is cached. */
  const agentProfileBody = async (profile: ResolvedAgentProfile, options: { hostPaths?: boolean } = {}) => {
    const apiKey = profile.apiKeyAccount ? await apiKeyAccountInfo(profile) : undefined;
    return {
      id: profile.id,
      provider: profile.provider,
      label: profile.label,
      // A phone never receives a host path (spec 2026-11-24-add-account-in-cockpit).
      configDir: options.hostPaths === false ? '' : profile.configDir,
      path: options.hostPaths === false ? '' : profile.path,
      ...(profile.managed ? { managed: true as const } : {}),
      ...(profile.pending ? { pending: true as const } : {}),
      ...(await profileDirState(profile.provider, profile.path)),
      isDefault: profile.isDefault,
      // CACHED auth only — this listing must never pay a CLI spawn.
      //
      // Probing here cost a shell-out per provider PLUS one per extra account: ~0.7s with no extra
      // accounts and over 2s with a few, on every cold load, for a route whose real job (what
      // accounts exist) is a JSON read and a handful of stats. `GET /api/v1/health` already
      // established the rule — it serves whatever the cache holds and never pays a `gh` shell-out.
      // An absent `status` means "not determined yet", which the cockpit renders as Checking… and
      // then fills in from the per-account status route below.
      //
      // SPREAD, not `status: maybeUndefined`: hono would type the key as always-present while
      // `JSON.stringify` drops it, which is exactly the drift `contract-parity` catches (AGENTS.md
      // names this as one of the two recurring mismatches).
      ...(apiKey ? {
        apiKey, endpointModels: apiKey.models, status: await apiKeyProviderStatus(profile, apiKey.state),
      } : (() => {
        const cached = profile.isDefault
          ? providerAuth.peekStatus()?.providers.find((row) => row.provider === profile.provider)
          : providerAuth.peekProfileStatus(profile.provider, profile.id);
        return cached ? { status: cached } : {};
      })()),
      files: options.hostPaths === false ? [] : await accountFiles(profile),
    };
  };

  /**
   * Resolve `:id` to an account for the per-account reads below. Unlike `resolveWorkspaceProfile`
   * this accepts the reserved `default` for a NAMED provider, which these routes cannot infer — so
   * the id may be `default:<provider>` as well as a stored account id.
   */
  const accountById = async (id: string): Promise<ResolvedAgentProfile | null> => {
    const [head, tail] = id.split(':');
    if (head === DEFAULT_AGENT_ACCOUNT_ID) {
      const provider = PROVIDER_IDS.find((p) => p === tail);
      return provider ? defaultAgentProfile(provider) : null;
    }
    try {
      const stored = (await loadAgentAccounts()).accounts.find((a) => a.id === id);
      return stored ? resolveStoredProfile(stored) : null;
    } catch {
      return null;
    }
  };

  /** Validate a client-supplied config dir. Returns the error text, or null when it is usable. */
  const checkProfileDir = async (configDir: string): Promise<string | null> => {
    if (CONTROL_CHARS_RE.test(configDir)) return 'folder must not contain control characters';
    const expanded = expandTilde(configDir);
    // Absolute after expansion: a relative dir would resolve against whatever cwd the agent
    // happens to be spawned in, which for a task is a throwaway worktree. Through
    // `isAbsoluteConfigDir`, never a leading-`/` test — see its note: a string test refuses every
    // real Windows path, and this is the only gate the Add-account dialog has.
    if (!isAbsoluteConfigDir(expanded)) return `folder must be an absolute path: ${configDir}`;
    // A remote caller may only name paths inside the same root exposed by the folder browser.
    // Containment is asked in two halves, exactly as `POST /api/projects` asks it, and the order
    // is the security property.
    if (!capabilities().localHandoff) {
      const root = resolveBrowseRoot(await workspaceBrowseRoot());
      // No resolved path in the message (fs-browse's rule, and the same string both halves
      // return): saying where the root is would hand a remote viewer the layout the narrowing
      // hides, and two distinguishable rejections would be a shape to probe with.
      const outside = 'folder is outside the browsable root';
      // The LEXICAL half, before the candidate is touched: an out-of-root SPELLING is refused
      // whether or not it is there, so the route never becomes an existence oracle. Lexical
      // rather than realpath, because an account folder is allowed not to exist yet — Connect
      // (`POST /providers/connect`) creates it — and a realpath check would tell someone who typo'd a folder under
      // their own home that it is "outside the browsable root".
      if (!(await isLexicallyInsideBrowseRoot(root, expanded))) return outside;
      // Resolve the nearest existing entry, including dangling symlinks. Checking only the
      // leaf would let a new folder beneath an escaping symlink pass. Only ENOENT permits
      // walking upwards; unreadable paths fail closed, with the same refusal.
      let ancestor = expanded;
      for (;;) {
        try {
          await lstat(ancestor);
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return outside;
          const parent = dirname(ancestor);
          if (parent === ancestor) return outside;
          ancestor = parent;
        }
      }
      if (!(await isInsideBrowseRoot(root, ancestor))) return outside;
    }
    return null;
  };

  /** Refuse a dir that is already some other account's (or the default's), compared through
   *  `realpath` — two spellings of one directory would be two accounts silently sharing one
   *  session store, and "which one am I logged into?" would stop having an answer. */
  const conflictingProfile = async (
    profiles: readonly AgentAccount[],
    provider: ProviderId,
    path: string,
    exceptId?: string,
  ): Promise<string | null> => {
    if (await sameProfileDir(path, defaultAgentProfile(provider).path)) {
      return 'that is already this agent\'s default folder';
    }
    for (const candidate of profiles) {
      if (candidate.provider !== provider || candidate.id === exceptId) continue;
      if (await sameProfileDir(path, expandTilde(candidate.configDir))) {
        return `that folder is already used by "${candidate.label || candidate.id}"`;
      }
    }
    return null;
  };

  const agentProfilesRoutes = new Hono<ProjectApiEnv>()
    .get('/workspace/agent-profiles/fallback-policy', queryZodValidator(getAgentFallbackPolicyQuerySchema), async (c) => {
      if (!accountsEnabled()) return c.json({ error: 'agent fallback is local-only' }, 409);
      const { projectId } = c.req.valid('query');
      const root = await projectRootFor(projectId);
      if (root === null) return c.json({ error: `unknown project: ${projectId}` }, 404);
      if (!(await stat(root).catch(() => null))?.isDirectory()) {
        return c.json({ error: `project folder not found: ${projectId}` }, 409);
      }
      return c.json(await getAgentFallbackPolicy(root));
    })
    .put('/workspace/agent-profiles/fallback-policy', jsonZodValidator(putAgentFallbackPolicySchema), async (c) => {
      if (!accountsEnabled()) return c.json({ error: 'agent fallback is local-only' }, 409);
      const body = c.req.valid('json');
      const root = await projectRootFor(body.projectId);
      if (root === null) return c.json({ error: `unknown project: ${body.projectId}` }, 404);
      if (!(await stat(root).catch(() => null))?.isDirectory()) {
        return c.json({ error: `project folder not found: ${body.projectId}` }, 409);
      }
      // Only rows the user is ADDING must name a live account: a row whose account was removed
      // later is skipped at run time, and must never block switching fallback off or removing it.
      const stored = new Set((await getAgentFallbackPolicy(root)).candidates.map(candidateKey));
      const accountStore = await loadAgentAccounts().catch(() => null);
      const unavailable = body.candidates.find((candidate) =>
        !stored.has(candidateKey(candidate)) &&
        candidate.profileId !== DEFAULT_AGENT_ACCOUNT_ID &&
        !accountStore?.accounts.some((account) => account.id === candidate.profileId && account.provider === candidate.provider),
      );
      if (unavailable) return c.json({ error: `agent account '${unavailable.profileId}' is unavailable for ${unavailable.provider}` }, 400);
      let result;
      try {
        result = await putAgentFallbackPolicy(root, body);
      } catch (error) {
        if (error instanceof FallbackPolicyInputError) return c.json({ error: error.message }, 400);
        if (error instanceof FallbackPolicyBusyError) return c.json({ error: error.message }, 409);
        return c.json({ error: 'could not save fallback policy' }, 500);
      }
      if ('conflict' in result) return c.json({ error: 'fallback policy changed; reload and try again' }, 409);
      return c.json(result);
    })
    .get('/workspace/agent-profiles', async (c) => {
      const hostPaths = !inRelayScope();
      const editable = accountsVisible();
      // Hosted mode without the explicit permission withholds the listing entirely rather than
      // serving it read-only: the paths are the host disclosure, so an empty list is the only
      // honest answer.
      //
      // ONE body object, never a hosted `return` and a local `return`: two returns let hono
      // narrow `editable` to the literal `false`/`true` of each branch, and the contract's
      // honest `z.boolean()` then reads as wider than the route. Same shape as
      // `listAgentConfig`, which carries the same flag for the same reason.
      let store = defaultAgentAccountStore();
      if (editable) {
        try {
          store = await loadAgentAccounts();
        } catch {
          // an unreadable home degrades to "no extra accounts", never a failed request
        }
      }
      const profiles = editable
        ? await Promise.all(listAgentProfiles(store, PROVIDER_IDS).map((profile) => agentProfileBody(profile, { hostPaths })))
        : [];
      return c.json({
        editable,
        ...(hostPaths ? {} : { hostPaths: false as const }),
        profiles,
        profileCapableProviders: [...PROFILE_CAPABLE_PROVIDERS],
        // Which account each project uses, keyed by repo root. Served here rather than on the
        // project registry because it lives in the same file as the accounts it names.
        // Keyed by repo root, so a phone gets none.
        selections: editable && hostPaths ? store.selections : {},
        /** The machine-wide fallback, for repos that have chosen nothing. Withheld in hosted mode
         *  on the same terms as the rest of this family. */
        defaults: editable ? store.defaults : {},
      });
    })

    .post('/workspace/agent-profiles/api-key', jsonZodValidator(createApiKeyAccountSchema, { message: 'Enter an endpoint URL and API key.' }), async (c) => {
      if (!accountsVisible()) return c.json(hostedProfileRefusal, 409);
      const input = c.req.valid('json');
      const checked = await checkApiKeyEndpoint(input.provider, input);
      if ('problem' in checked) return c.json(checked, 422);
      let dir: string | undefined;
      let account: AgentAccount;
      try {
        const taken = (await loadAgentAccounts()).accounts.map((account) => account.id);
        let id = allocateAgentProfileId(input.label || input.provider, taken);
        for (let attempt = 0; dir === undefined; attempt++) {
          try {
            dir = await createManagedAccountDir(input.provider, id);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 20) throw error;
            taken.push(id);
            id = allocateAgentProfileId(input.label || input.provider, taken);
          }
        }
        const apiKeyIncarnation = randomUUID();
        account = {
          id, provider: input.provider, configDir: dir, label: input.label || id,
          addedAt: new Date().toISOString(), managed: true, apiKeyAccount: true, apiKeyIncarnation,
        };
        await saveApiKeyAccount({ provider: input.provider, id, path: dir, addedAt: account.addedAt, apiKeyIncarnation }, input, checked, async () => {
          await mergeWriteAgentAccounts((store) => {
            if (store.accounts.some((entry) => entry.id === id)) throw new Error('Account ID already exists.');
            store.accounts.push(account);
          });
        });
      } catch {
        if (dir) await removeManagedAccountDir(dir).catch(() => false);
        return c.json({ error: 'Could not save the API-key account.' }, 500);
      }
      const profile = await agentProfileBody(resolveStoredProfile(account), { hostPaths: !inRelayScope() });
      return c.json({ profile }, 201);
    })
    .put('/workspace/agent-profiles/:id/api-key', paramZodValidator(z.object({ id: z.string() })),
      jsonZodValidator(apiKeyConnectionInputSchema, { message: 'Enter an endpoint URL and API key.' }), async (c) => {
        if (!accountsVisible()) return c.json(hostedProfileRefusal, 409);
        const account = await accountById(c.req.valid('param').id);
        const provider = apiKeyProviderSchema.safeParse(account?.provider);
        if (!account?.apiKeyAccount || !provider.success) return c.json({ error: 'API-key account not found.' }, 404);
        if (!await isManagedAccountDir(account)) return c.json({ error: 'The account folder is unavailable.' }, 409);
        try {
          const problem = await replaceApiKeyAccount({ ...account, provider: provider.data }, c.req.valid('json'));
          if (problem) return c.json({ problem } as const, 422);
        } catch {
          return c.json({ error: 'Could not save the API key.' }, 500);
        }
        providerAuth.forgetProfile(account.provider, account.id);
        void deps.semaphore?.release();
        void loginSessions.accountConnected(account.provider, account.id);
        return c.json({ profile: await agentProfileBody(account, { hostPaths: !inRelayScope() }) }, 200);
      })
    .post('/workspace/agent-profiles/:id/api-key/recheck', paramZodValidator(z.object({ id: z.string() })),
      jsonZodValidator(apiKeyRecheckInputSchema, { message: 'Confirm the inference check.' }), async (c) => {
        if (!accountsVisible()) return c.json(hostedProfileRefusal, 409);
        const account = await accountById(c.req.valid('param').id);
        const provider = apiKeyProviderSchema.safeParse(account?.provider);
        if (!account?.apiKeyAccount || !provider.success) return c.json({ error: 'API-key account not found.' }, 404);
        if (!await isManagedAccountDir(account)) return c.json({ error: 'The account folder is unavailable.' }, 409);
        try {
          const problem = await recheckApiKeyAccount({ ...account, provider: provider.data }, c.req.valid('json'));
          if (problem) return c.json({ problem } as const, 422);
        } catch {
          return c.json({ error: 'Could not verify the API key with the endpoint.' }, 500);
        }
        providerAuth.forgetProfile(account.provider, account.id);
        const profile = await agentProfileBody(account, { hostPaths: !inRelayScope() });
        if ('apiKey' in profile && profile.apiKey?.state === 'connected') {
          void deps.semaphore?.release();
          if (await blockedOnAccount(account.provider, account.id)) void loginSessions.accountConnected(account.provider, account.id);
        }
        return c.json({ profile }, 200);
      })
    .delete('/workspace/agent-profiles/:id/api-key', paramZodValidator(z.object({ id: z.string() })), async (c) => {
      if (!accountsVisible()) return c.json(hostedProfileRefusal, 409);
      const account = await accountById(c.req.valid('param').id);
      if (!account?.apiKeyAccount) return c.json({ error: 'API-key account not found.' }, 404);
      try {
        const result = await signOutApiKeyAccount(account, {
          cleanupConfig: await isManagedAccountDir(account).catch(() => false),
        });
        providerAuth.forgetProfile(account.provider, account.id);
        void deps.semaphore?.release();
        return c.json({ profile: await agentProfileBody(account, { hostPaths: !inRelayScope() }), ...result }, 200);
      } catch {
        return c.json({ error: 'Could not sign out of the API-key account.' }, 500);
      }
    })

    .post('/workspace/agent-profiles', jsonZodValidator(() => createAgentProfileSchema), async (c) => {
      const body = c.req.valid('json');
      if (body.managed) {
        // cezar picks the folder, so no client path is ever involved: a paired phone may do this.
        if (!accountsVisible()) return c.json(hostedProfileRefusal, 409);
        if (!supportsProfiles(body.provider)) {
          return c.json({ error: `${body.provider} cannot carry more than one account` }, 400);
        }
        let made: AgentAccount | undefined;
        try {
          const taken = (await loadAgentAccounts()).accounts.map((a) => a.id);
          let id = allocateAgentProfileId(body.label || body.provider, taken);
          let dir: string | undefined;
          // A folder left behind under this id is never adopted: take the next id instead.
          for (let attempt = 0; dir === undefined; attempt++) {
            try {
              dir = await createManagedAccountDir(body.provider, id);
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 20) throw err;
              taken.push(id);
              id = allocateAgentProfileId(body.label || body.provider, taken);
            }
          }
          await mergeWriteAgentAccounts((store) => {
            // Lost a race for this id: the folder stays empty and the boot sweep never sees it.
            if (store.accounts.some((a) => a.id === id)) return;
            made = {
              id,
              provider: body.provider,
              configDir: dir,
              label: body.label?.trim() || id,
              addedAt: new Date().toISOString(),
              managed: true,
              pending: true,
            };
            store.accounts.push(made);
          });
        } catch (err) {
          return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
        }
        if (!made) return c.json({ error: 'account could not be saved; try again' }, 409);
        const fresh = await agentProfileBody(resolveStoredProfile(made), { hostPaths: !inRelayScope() });
        return c.json({ profile: fresh }, 201);
      }
      if (!accountsEnabled()) return c.json(hostedProfileRefusal, 409);
      const { provider, label } = body;
      const configDir = body.configDir;
      if (configDir === undefined) return c.json({ error: 'send configDir, or managed: true' }, 400);
      if (!supportsProfiles(provider)) {
        return c.json({ error: `${provider} cannot carry more than one account` }, 400);
      }
      const dirError = await checkProfileDir(configDir);
      if (dirError) return c.json({ error: dirError }, 400);

      // Read-first, exactly like `POST /projects`: the duplicate check needs `realpath`, and the
      // merge-write mutator is deliberately SYNCHRONOUS so the read→rename window stays as small
      // as it is for every other writer of this file. Two processes adding the same folder in
      // that window would both win — a cosmetic duplicate, not a correctness problem, since the
      // schema's id dedupe is what keeps resolution deterministic.
      let existing: readonly AgentAccount[] = [];
      try {
        existing = (await loadAgentAccounts()).accounts;
      } catch {
        // unreadable store — the merge-write below reports the real failure
      }
      const conflict = await conflictingProfile(existing, provider, expandTilde(configDir));
      if (conflict !== null) return c.json({ error: conflict }, 409);

      let created: AgentAccount | undefined;
      try {
        await mergeWriteAgentAccounts((store) => {
          const id = allocateAgentProfileId(label ?? configDir, store.accounts.map((a) => a.id));
          created = {
            id,
            provider,
            configDir,
            label: label?.trim() || id,
            addedAt: new Date().toISOString(),
          };
          store.accounts.push(created);
        });
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
      }
      if (!created) return c.json({ error: 'account could not be saved' }, 500);
      // A brand-new account is the one thing the boot warm could not have known about, so learn it
      // now rather than only when something asks. Still off the response: the row is returned with
      // `status` absent (the listing's rule), the pane shows Checking…, and its follow-up request
      // joins this same in-flight probe.
      const account = resolveStoredProfile(created);
      const created201 = await agentProfileBody(account);
      void providerAuth
        .profileStatus(account.provider, { id: account.id, configDir: account.path })
        .catch(() => {});
      return c.json({ profile: created201 }, 201);
    })

    .patch(
      '/workspace/agent-profiles/:id',
      paramZodValidator(z.object({ id: z.string() })),
      jsonZodValidator(() => updateAgentProfileSchema),
      async (c) => {
        if (!accountsEnabled()) return c.json(hostedProfileRefusal, 409);
        const id = c.req.param('id');
        const { label, configDir } = c.req.valid('json');
        if (configDir !== undefined) {
          const dirError = await checkProfileDir(configDir);
          if (dirError) return c.json({ error: dirError }, 400);
        }

        // Read-first (see POST above, and `PATCH /projects`): a well-formed but unknown id must
        // 404 WITHOUT rewriting the config, and the duplicate check needs async `realpath`.
        let existing: readonly AgentAccount[] = [];
        try {
          existing = (await loadAgentAccounts()).accounts;
        } catch {
          // unreadable store — treated as unknown, like DELETE and PATCH /projects
        }
        const current = existing.find((a) => a.id === id);
        if (!current) return c.json({ error: `unknown account: ${id}` }, 404);
        if (current.apiKeyAccount && configDir !== undefined) return c.json({ error: 'API-key accounts use a managed folder.' }, 409);
        if (configDir !== undefined) {
          const conflict = await conflictingProfile(existing, current.provider, expandTilde(configDir), id);
          if (conflict !== null) return c.json({ error: conflict }, 409);
        }

        const accountChanged = new Error('The account changed. Try again.');
        let updated: AgentAccount | undefined;
        try {
          await mergeWriteAgentAccounts((store) => {
            const entry = store.accounts.find((a) => a.id === id);
            if (!entry) return; // lost a race with a concurrent delete — answered below
            if ((entry.apiKeyAccount && configDir !== undefined) || entry.provider !== current.provider
              || entry.addedAt !== current.addedAt || entry.configDir !== current.configDir
              || entry.apiKeyAccount !== current.apiKeyAccount || entry.apiKeyIncarnation !== current.apiKeyIncarnation) {
              throw accountChanged;
            }
            // Mutated in place so `.passthrough()` keys on the row survive.
            if (label !== undefined) entry.label = label.trim() || entry.id;
            if (configDir !== undefined) entry.configDir = configDir;
            updated = entry;
          });
        } catch (err) {
          if (err === accountChanged) return c.json({ error: accountChanged.message }, 409);
          return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
        }
        if (!updated) return c.json({ error: `unknown account: ${id}` }, 404);
        // The dir may have moved under a cached probe — drop THIS account's answer so the response
        // reports the new folder's state rather than the old one's, and leave every other account's
        // warm answer alone (it is still true). Then re-learn it in the background, so the server's
        // knowledge is complete again whether or not a cockpit is open to ask; the pane's own
        // request for this row joins the same in-flight probe rather than spawning a second.
        const repointed = resolveStoredProfile(updated);
        providerAuth.forgetProfileStatus(repointed.provider, repointed.id);
        const body = await agentProfileBody(repointed);
        void providerAuth
          .profileStatus(repointed.provider, { id: repointed.id, configDir: repointed.path })
          .catch(() => {});
        return c.json({ profile: body });
      },
    )

    /**
     * One account's authentication state, probed for real.
     *
     * Separate from the listing because a probe shells out to an agent CLI: keeping it here lets
     * the pane paint immediately and fill each row in as its answer lands, instead of every cold
     * load blocking on N spawns. `refresh=1` drops this account's cached answer and re-probes, for
     * the "Check again" affordance — the cache itself holds a connected answer for minutes and an
     * unsettled one for a minute (`cacheTtlFor` in `core/provider-auth.ts`).
     */
    .get(
      '/workspace/agent-profiles/:id/status',
      paramZodValidator(z.object({ id: z.string() })),
      queryZodValidator(z.object({
        refresh: queryValue.refine((v) => v === undefined || v === '1'),
        recheck: queryValue.refine((v) => v === undefined || v === '1'),
      }), { message: 'refresh and recheck must be 1 when provided' }),
      async (c) => {
        if (!accountsVisible()) return c.json(hostedProfileRefusal, 409);
        const account = await accountById(c.req.param('id'));
        if (!account) return c.json({ error: `unknown account: ${c.req.param('id')}` }, 404);
        const query = c.req.valid('query');
        const recheck = query.recheck === '1';
        const refresh = query.refresh === '1' || recheck;
        // The discovered account's row is the one `GET /api/v1/providers/status` owns, so it comes
        // from there — enablement included, which a bare probe does not know about.
        if (account.isDefault) {
          if (recheck) liftDefaultIncident(account.provider);
          const all = await providerStatus(refresh ? { refresh: true } : undefined);
          const row = all.providers.find((candidate) => candidate.provider === account.provider);
          if (recheck && account.provider === 'cursor') await modelCatalog.refresh('cursor');
          if (recheck && row?.status === 'connected' && await blockedOnAccount(account.provider, DEFAULT_AGENT_ACCOUNT_ID)) {
            void loginSessions.accountConnected(account.provider, DEFAULT_AGENT_ACCOUNT_ID);
          }
          return c.json({ status: row ?? { provider: account.provider, status: 'unknown' as const } });
        }
        if (account.apiKeyAccount) {
          const provider = apiKeyProviderSchema.parse(account.provider);
          const accountStatus = () => apiKeyProviderStatus(account);
          if (recheck) {
            const problem = await recheckApiKeyAccount({ ...account, provider }).catch(() => 'check-failed' as const);
            if (problem === 'no-models') {
              return c.json({ status: await accountStatus(), inferenceRequired: true as const }, 200);
            }
            if (problem === 'no-credit' || problem === 'invalid-key') {
              return c.json({ status: await accountStatus(), modelRefreshProblem: problem }, 200);
            }
            if (problem) {
              return c.json({ error: 'Could not refresh the endpoint’s model list.' }, 409);
            }
          }
          return c.json({ status: await accountStatus() });
        }
        // "Check again" re-probes THIS account only — the other accounts' warm answers are not
        // invalidated by asking about this one. Only `recheck` (the pane's button) may lift a dead
        // login; New task's verify-before-refuse re-probes with `refresh` alone (telemetry 9e4a95db).
        if (refresh) providerAuth.forgetProfileStatus(account.provider, account.id);
        const hadIncident = recheck && providerAuth.peekProfileStatus(account.provider, account.id)?.authFailureId !== undefined;
        if (recheck) providerAuth.recheckProfileAuthFailure(account.provider, account.id);
        const status = await providerAuth.profileStatus(account.provider, {
          id: account.id,
          configDir: account.path,
        });
        // Check again lifted this account's incident, or something parked on it survived a restart
        // that forgot the incident: resume it. A healthy account's Check again announces nothing.
        if (recheck && status.status === 'connected' && (hadIncident || await blockedOnAccount(account.provider, account.id))) {
          void loginSessions.accountConnected(account.provider, account.id);
        }
        return c.json({ status });
      },
    )

    /**
     * Who this account is signed in AS — the pane's "Show details".
     *
     * A separate, on-demand route rather than a field on the listing, and that is what makes
     * "hidden by default" real: an email carried by the listing would already be in the response,
     * the query cache and devtools, whatever the UI chose to render. `provider-auth.ts` keeps
     * identity out of ITS boundary on purpose; this is the deliberate, local-only, opt-in
     * exception — not a widening of that rule. Never logged, never persisted.
     */
    .get(
      '/workspace/agent-profiles/:id/details',
      paramZodValidator(z.object({ id: z.string() })),
      async (c) => {
        if (!accountsVisible()) return c.json(hostedProfileRefusal, 409);
        const account = await accountById(c.req.param('id'));
        if (!account) return c.json({ error: `unknown account: ${c.req.param('id')}` }, 404);
        if (account.apiKeyAccount) {
          const info = await apiKeyAccountInfo(account);
          return c.json({
            available: true,
            fields: [
              { label: 'Billing', value: 'Pay per token' },
              ...(info.endpoint ? [{ label: 'Endpoint', value: new URL(info.endpoint).host }] : []),
              ...(info.lastFour ? [{ label: 'API key', value: `••••${info.lastFour}` }] : []),
            ],
          });
        }
        return c.json(await readAccountIdentity(account.provider, account.path));
      },
    )

    /**
     * Open one of this account's own config files — or its folder — in a local app.
     *
     * `file` is a catalog ID from the account's own `files`, never a path: the client cannot name a
     * location, so there is no traversal surface here at all (the same rule
     * `/api/v1/agent-config/:id` follows). `folder` is the one extra keyword, and it resolves to
     * the account's dir rather than anything the caller spelled.
     */
    .post(
      '/workspace/agent-profiles/:id/open',
      paramZodValidator(z.object({ id: z.string() })),
      jsonZodValidator(() => openAgentAccountFileSchema),
      async (c) => {
        if (!capabilities().localHandoff) return c.json(hostedProfileOpenRefusal, 409);
        const account = await accountById(c.req.param('id'));
        if (!account) return c.json({ error: `unknown account: ${c.req.param('id')}` }, 404);
        const { file, target } = c.req.valid('json');

        let path: string;
        if (file === 'folder') {
          path = account.path;
        } else {
          const match = (await accountFiles(account)).find((f) => f.id === file);
          if (!match) return c.json({ error: `unknown file: ${file}` }, 404);
          path = match.path;
        }
        // A file the agent has not written yet has nothing to open; say so rather than hand the OS
        // a missing path and report success.
        if (!(await statConfigPath(path)).exists && file !== 'folder') {
          return c.json({ error: `this account has no ${basename(path)} yet` }, 409);
        }
        // `target` names a detected app; absent means the OS default handler. Either way the PATH
        // came from the catalog, so an editor is only ever pointed inside this account's folder.
        //
        // Which targets APPLY is checked here rather than left to the UI, because two of them are
        // actively wrong rather than merely useless: `terminal` runs `cd <path>`, which fails on a
        // file, and a `cli:<runner>` handoff would start an agent session inside the config folder.
        // A route is a surface of its own; it refuses what it cannot do correctly.
        if (target !== undefined) {
          if (agentCliRunner(target) !== null) {
            return c.json({ error: 'agent CLIs open a task worktree, not a config folder' }, 400);
          }
          if (target === 'terminal' && file !== 'folder') {
            return c.json({ error: 'a terminal opens a folder, not a file' }, 400);
          }
          if (!detectOpenTargets().some((candidate) => candidate.id === target)) {
            return c.json({ error: `no such app on this machine: ${target}` }, 400);
          }
        }
        const opened = target === undefined
          ? await openFile(path)
          : await openApp(target, path);
        if (!opened) return c.json({ error: `could not open ${basename(path)}`, path }, 409);
        return c.json({ opened: true as const, path });
      },
    )

    // Which account a PROJECT uses. On the accounts family rather than `PATCH /api/v1/projects`
    // because the selection is stored beside the accounts it names — one file, one atomic write,
    // and nothing about it can be dropped by a cezar version that never heard of accounts.
    .put(
      '/workspace/agent-profiles/selection',
      jsonZodValidator(() => selectAgentProfileSchema),
      async (c) => {
        if (!accountsEnabled()) return c.json(hostedProfileRefusal, 409);
        const { projectId, provider, profileId } = c.req.valid('json');
        // `null` writes the MACHINE-WIDE default instead of one repo's selection: the account any
        // repo that has chosen nothing uses, so a second login is set up once rather than per
        // checkout. No project to resolve, and therefore no 404 path.
        let root: string | null = null;
        if (projectId !== null) {
          // Keyed by repo ROOT, so the selection survives the registry being rebuilt and needs no
          // cross-reference into config.json. An unknown project is a 404 rather than an orphan
          // entry nobody will ever read.
          root = await projectRootFor(projectId);
          if (root === null) return c.json({ error: `unknown project: ${projectId}` }, 404);
        }
        // A user naming an account that does not exist gets told so — the opposite of how RUN
        // resolution treats a dangling stored id, and deliberately: a run has no better answer
        // than the default, a person does.
        if (profileId !== null && profileId !== DEFAULT_AGENT_ACCOUNT_ID) {
          const account = await resolveWorkspaceProfile(provider, profileId);
          if ('error' in account) return c.json({ error: account.error }, 400);
        }
        let store: AgentAccountStore;
        try {
          store = await mergeWriteAgentAccounts((current) => {
            // One rule, two targets: the machine default is the same per-provider shape as a repo's
            // selection, so it clears the same way rather than growing its own spelling.
            const selection = root === null ? current.defaults : current.selections[root] ?? {};
            // `null` and the reserved `default` both mean "back to the discovered account", which
            // is stored as ABSENCE — the default id is never written to the file.
            if (profileId === null || profileId === DEFAULT_AGENT_ACCOUNT_ID) delete selection[provider];
            else selection[provider] = profileId;
            // The machine default keeps an emptied object where a repo selection is deleted, and
            // that asymmetry is the schema's, not an oversight: `defaults` is one FIXED field with
            // `.default(() => ({}))`, so `mergeWriteAgentAccounts` re-materializes it on the next
            // write no matter what this one omits (verified). `selections` is a growing MAP, where
            // an emptied entry is a row per repo ever touched that says nothing. The rule stated
            // for `agentDefaults.models` — "absence is the same answer" — applies there because
            // that key is `.optional()`, so deleting it actually sticks.
            if (root === null) current.defaults = selection;
            else if (Object.keys(selection).length === 0) delete current.selections[root];
            else current.selections[root] = selection;
          });
        } catch (err) {
          return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
        }
        return c.json({ selections: store.selections, defaults: store.defaults });
      },
    )

    .delete(
      '/workspace/agent-profiles/:id',
      paramZodValidator(z.object({ id: z.string() })),
      async (c) => {
        if (!accountsVisible()) return c.json(hostedProfileRefusal, 409);
        const id = c.req.param('id');
        let target: AgentAccount | undefined;
        try {
          target = (await loadAgentAccounts()).accounts.find((a) => a.id === id);
        } catch {
          // unreadable store: the merge-write below answers
        }
        // The flag alone is hand-editable: a managed row must also live under agent-homes/.
        const managed = target?.managed === true && await isManagedAccountDir(target);
        // A phone can revoke an app-managed key even when its folder cannot be verified.
        // Folder cleanup still needs the same proof of ownership as a native account.
        const managedKey = target?.managed === true && target.apiKeyAccount;
        if (!accountsEnabled() && !managed && !managedKey) return c.json(hostedProfileRefusal, 409);
        if (target && (managed || target.apiKeyAccount)) loginSessions.cancelAccount?.(target.provider, target.id);
        if (target && managed && !target.apiKeyAccount && process.env.CEZ_DRY_RUN !== '1') await logoutManagedAccount(target);
        let removed = false;
        // Captured inside the mutator, because after the write there is nothing left to ask which
        // provider this account belonged to — and the eviction below is keyed by it.
        let removedProvider: ProviderId | undefined;
        const removeProfile = async () => {
          await mergeWriteAgentAccounts((store) => {
            const current = store.accounts.find((entry) => entry.id === id);
            if (!current || !target || current.apiKeyAccount !== target.apiKeyAccount) return;
            if (current.apiKeyAccount && (current.provider !== target.provider || current.addedAt !== target.addedAt
              || current.apiKeyIncarnation !== target.apiKeyIncarnation || current.configDir !== target.configDir)) return;
            removedProvider = current.provider;
            store.accounts = store.accounts.filter((a) => a.id !== id);
            removed = true;
            if (store.defaults[current.provider] === id) delete store.defaults[current.provider];
            // Scrub every reference IN THE SAME MUTATOR — the reason selections share this file.
            // A two-call delete-then-scrub can be observed mid-way by another cezar process on
            // this machine, which would then resolve a dangling id; harmless today (it degrades
            // to the default) but only by luck.
            for (const [root, selection] of Object.entries(store.selections)) {
              for (const key of Object.keys(selection) as Array<keyof typeof selection>) {
                if (selection[key] === id) delete selection[key];
              }
              if (Object.keys(selection).length === 0) delete store.selections[root];
            }
          });
        };
        try {
          // Keep the registry removal inside vault revocation so a concurrent reconnect
          // cannot install a key between the two. A verified folder is only needed for native logout.
          if (target?.apiKeyAccount) {
            const profile = target;
            await removeApiKeyAccount(resolveStoredProfile(profile), async () => {
              if (managed && await isManagedAccountDir(profile).catch(() => false)) {
                await removeManagedAccountDir(profile.configDir).catch(() => false);
              }
              await removeProfile();
            });
          } else await removeProfile();
        } catch (err) {
          return c.json({ error: target?.apiKeyAccount ? 'Could not remove the API-key account.' : err instanceof Error ? err.message : String(err) }, 500);
        }
        if (!removed) return c.json({ error: `unknown account: ${id}` }, 404);
        // Only this account's answer: it is about to stop existing, and holding it would let a
        // re-added account with the same id read the deleted one's state — its incident included.
        if (removedProvider) providerAuth.forgetProfile(removedProvider, id);
        else providerAuth.forgetProfileStatus(removedProvider, id);
        if (target && managed && !target.apiKeyAccount) await removeManagedAccountDir(target.configDir).catch(() => false);
        return c.json({ removed: true as const, id });
      },
    );

  // ---- workspace projects (multi-project spec) -----------------------------
  // The registered-project list for the cockpit sidebar. Same-origin (unlike
  // health), so absolute `root`s are fine here. `listProjects()` TTL-caches
  // its per-root status/branch probes, so a burst of renders never shells git
  // N times. Never 404s: empty or unreadable registry → `projects: []`.
  /** The configured checkout root, as WRITTEN (`~` kept — callers that touch
   *  the filesystem expand it). An unreadable workspace degrades to the
   *  default rather than failing the request: every caller here is a route
   *  that must keep answering. */
  const workspaceProjectsDir = async (): Promise<string> => {
    try {
      return (await loadWorkspaceConfig()).projectsDir;
    } catch {
      return defaultWorkspaceConfig().projectsDir;
    }
  };

  const workspaceBrowseRoot = async (): Promise<string> => {
    try {
      return (await loadWorkspaceConfig()).browseRoot;
    } catch {
      return defaultWorkspaceConfig().browseRoot;
    }
  };

  /** The root folder a project-registry route names: a registry row, or the boot folder when it
   *  was never registered (spec 2026-10-26-first-run-onboarding). `default` is the boot alias. */
  const registryProjectRoot = async (raw: string): Promise<{ id: string; root?: string }> => {
    if (!projectIdSchema.safeParse(raw).success) return { id: raw };
    const bootId = await resolveBootProject();
    const id = raw === 'default' ? bootId : raw;
    let root: string | undefined;
    try {
      root = (await loadWorkspaceConfig()).projects.find((p) => p.id === id)?.root;
    } catch {
      // unreadable workspace — only the boot folder can still be named
    }
    if (root === undefined && id === bootId) root = await realpath(bootRoot).catch(() => bootRoot);
    return { id, ...(root === undefined ? {} : { root }) };
  };

  // ---- chained family: project registry (workspace-level) ----
  const projectsRoutes = new Hono<ProjectApiEnv>()
    .get('/projects', async (c) => {
      let projects: ProjectListEntry[] = [];
      let projectsDir = defaultWorkspaceConfig().projectsDir;
      try {
        projectsDir = (await loadWorkspaceConfig()).projectsDir;
        const selector = capabilities().singleProject
          ? { projectId: await resolveBootProject() }
          : undefined;
        projects = await listProjects(selector);
      } catch {
        // unreadable workspace — degrade to the empty registry + defaults
      }
      const bootProject = await resolveBootProject(projects);
      // The folder this server was started in, when the registry does not hold
      // it — listed ONLY while the registry is empty (#774 follow-up). With no
      // projects the launch folder IS the cockpit's
      // project, and a cockpit showing the one folder it can definitely serve
      // beats an empty sidebar — that also covers the unreadable workspace,
      // where nothing is registered as far as this process can tell.
      //
      // Once the registry HAS projects, an unregistered boot root can still
      // exist for guarded roots, registry failures, and legacy/non-serve app
      // constructors. Omitting that synthetic row keeps an internal worktree
      // out of the sidebar, ⌘K palette and Settings. The folder remains served:
      // the boot context answers `/p/<bootProject>/…` and the unscoped alias,
      // and the scope gate treats `bootProject` as known.
      //
      // It is marked `unregistered` rather than merged in silently, so Settings
      // offers to add it instead of offering Remove/Max parallel it cannot
      // honour.
      if (projects.length === 0) {
        const root = await realpath(bootRoot).catch(() => bootRoot);
        projects = [
          {
            id: bootProject,
            root,
            name: basename(root),
            // Never registered, so it has no registry timestamps to report —
            // empty rather than invented, and Settings renders "—" for them.
            addedAt: '',
            lastOpenedAt: '',
            source: 'local',
            unregistered: true,
            ...((await shouldRegisterProject(root)) ? {} : { notAddable: true as const }),
            ...(await probeProjectStatus(root)),
          },
          ...projects,
        ];
      }
      const body: ProjectsResponse = { projects, bootProject, projectsDir };
      return c.json(body);
    })

    .post('/projects', jsonZodValidator(() => registerProjectSchema, { message: 'root must be a non-empty path' }), async (c) => {
      const parsed = { data: c.req.valid('json') };
      const registered = await registerFolder(parsed.data.root, 'local', {
        trustedLocalHandoff: matchesPrivateToken(
          c.req.header('x-cezar-runtime-handoff'),
          deps.runtimeHandoffToken,
        ),
      });
      if (registered.status !== 200) return c.json(registered.body, registered.status);
      // Only a genuinely new project: a re-add answers 409 above and is not an event.
      track('project_added', { label: 'local' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json(registered.body, 200);
    })

    // "Initialize git here" (spec 2026-10-26-first-run-onboarding): a `not-git` project becomes a
    // repository with its files committed, so the next task gets a real worktree.
    .post('/projects/:projectId/git-init', async (c) => {
      // Gated like every other registry mutator: a constrained workspace changes no project.
      if (capabilities().singleProject) return c.json(singleProjectRefusal('initializing git'), 409);
      const { id, root } = await registryProjectRoot(c.req.param('projectId'));
      if (root === undefined) return c.json({ error: `unknown project: ${id}` }, 404);
      const result = await initGitInFolder({
        root,
        signal: c.req.raw.signal,
        ...(deps.projectCommandRunner ? { run: deps.projectCommandRunner } : {}),
      });
      if (!result.ok) return c.json({ error: result.error }, result.status);
      clearProjectProbeCache();
      const body: InitProjectGitResponse = { root, branch: result.branch };
      return c.json(body, 200);
    })

    // "Publish to GitHub" (spec 2026-10-26-first-run-onboarding): a local repository with no
    // remote becomes a new private GitHub repository, pushed. Always private, like `create`.
    .post('/projects/:projectId/publish-github', jsonZodValidator(publishProjectGithubInputSchema), async (c) => {
      if (capabilities().singleProject) return c.json(singleProjectRefusal('publishing to GitHub'), 409);
      const { id, root } = await registryProjectRoot(c.req.param('projectId'));
      if (root === undefined) return c.json({ error: `unknown project: ${id}` }, 404);
      const { owner, name } = c.req.valid('json');
      const result = await publishToGithub({
        root,
        owner,
        name,
        signal: c.req.raw.signal,
        ...(deps.projectCommandRunner ? { run: deps.projectCommandRunner } : {}),
      });
      if (!result.ok) return c.json({ error: result.error }, result.status);
      clearProjectProbeCache();
      const body: PublishProjectGithubResponse = { slug: result.slug, url: result.url };
      return c.json(body, 200);
    })

    .delete('/projects/:projectId', async (c) => {
      if (capabilities().singleProject) {
        return c.json(singleProjectRefusal('removing projects'), 409);
      }
      const raw = c.req.param('projectId');
      // Same gate the scoped-route resolver applies, and the same 404 wording —
      // a malformed id is an unknown project, not a validation essay.
      if (!projectIdSchema.safeParse(raw).success) {
        return c.json({ error: `unknown project: ${raw}` }, 404);
      }
      const bootId = await resolveBootProject();
      // `default` is the boot alias everywhere else in the API; honour it here
      // too rather than 404ing a spelling the cockpit is allowed to use.
      const id = raw === 'default' ? bootId : raw;

      let entry: WorkspaceProject | undefined;
      try {
        entry = (await loadWorkspaceConfig()).projects.find((p) => p.id === id);
      } catch {
        // unreadable workspace — there is nothing to remove, and saying so is
        // more useful than a 500 the user cannot act on
      }
      if (!entry) return c.json({ error: `unknown project: ${id}` }, 404);

      // The boot project is refused, not removed: this server is serving that
      // repo right now, and dropping its registry row would break the session's
      // own sidebar while the process keeps running out of it. Offline removal
      // is the honest gesture — `cezar projects remove` has no such refusal
      // because it runs with no server. The pane disables the button and says
      // the same thing.
      if (id === bootId) {
        return c.json(
          {
            error: `cezar is serving ${entry.name} right now — stop it and run \`cezar projects remove ${id}\` to drop the registry entry`,
          },
          409,
        );
      }

      const { live, stranded } = activeRuns(id, entry.root);
      const active = live.length;
      if (active > 0) {
        return c.json(
          {
            error: `${entry.name} has ${active} running task${active === 1 ? '' : 's'} — cancel or finish ${active === 1 ? 'it' : 'them'} before removing the project`,
            runningTasks: active,
          },
          409,
        );
      }

      let removed: boolean;
      try {
        removed = await removeProject(id);
      } catch (err) {
        // e.g. a read-only home — nothing was persisted (atomic tmp+rename).
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
      }
      // Lost a race with another writer (or another cezar process): the entry is
      // gone, which is what the caller wanted, but say it honestly.
      if (!removed) return c.json({ error: `unknown project: ${id}` }, 404);
      // Stop capture only after the registry commit; failed removal must leave
      // the registered project operational. Pause before disposing its context.
      const webhookWarning = await webhooks?.remove(entry.root);
      // In-process handles for a project no route can reach any more: store
      // closed (index flushed), manager's timers and usage subscription dropped.
      trackerWatches.invalidateProject(entry.root);
      // Its terminals live in the app-level registry, which no project route reaches once it is gone.
      for (const run of contexts.peek(id)?.store.listRuns() ?? []) stopTaskProcesses(run.id);
      // dispose() leaves providers alive on purpose; a stranded run's agent must not outlive its folder.
      for (const run of stranded) {
        try {
          if (!contexts.peek(id)?.manager.cancel(run.id)) console.error(`[cez] could not cancel stranded run ${run.id.slice(0, 8)} while removing project ${id}`);
        } catch (err) {
          // Best effort: the registry row is already gone.
          console.error(`[cez] could not cancel stranded run ${run.id.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      stopTaskProcesses(projectTerminalOwner(entry.root));
      contexts.dispose(id);
      workspaceEvents.emit('project-removed', { id });
      const body: RemoveProjectResponse = { removed: true, id, ...(webhookWarning ? { warning: webhookWarning } : {}) };
      return c.json(body);
    })

    // Edit the per-project registry fields the cockpit owns: the concurrency ceiling (spec
    // 2026-07-22-per-project-concurrency) and the grouping tags (spec
    // 2026-08-10-global-tasks-and-project-tags). A PATCH (not PUT) because it touches named
    // fields and leaves the rest of the entry alone, and a distinct route from POST
    // (register-a-folder) to keep register vs. edit semantics clear.
    //
    // The body schema is the CONTRACT's, passed directly rather than restated behind a thunk:
    // it is already in scope, and a second copy is a second thing to keep in step. Its bounds
    // mirror `workspaceProjectSchema` (config.ts) exactly, so a value this route accepts can
    // never be degraded away by the next load's `.catch`.
    //
    // Deliberately NOT the home of the agent-account selection: that lives in
    // `~/.cezar/agent-accounts.json` beside the accounts it names, so a cezar version that has
    // never heard of accounts cannot drop it (see workspace/agent-accounts.ts).
    .patch('/projects/:projectId', jsonZodValidator(updateProjectInputSchema), async (c) => {
      if (capabilities().singleProject) {
        return c.json(singleProjectRefusal('editing projects'), 409);
      }
      const raw = c.req.param('projectId');
      // Same gate + 404 wording as DELETE: a malformed id is an unknown project.
      if (!projectIdSchema.safeParse(raw).success) {
        return c.json({ error: `unknown project: ${raw}` }, 404);
      }
      const parsed = { data: c.req.valid('json') };
      // `default` is the boot alias the cockpit is allowed to use everywhere else.
      const id = raw === 'default' ? await resolveBootProject() : raw;
      const { maxParallel, tags, forge, rememberForgeFor } = parsed.data;

      // Read-first (mirroring DELETE, server.ts:1252-1258): a well-formed but
      // unknown id must 404 WITHOUT rewriting the config — otherwise it would both
      // do a needless full-config tmp+rename and, on a read-only home, surface the
      // write failure as a 500 where the honest answer is 404.
      let known: WorkspaceProject | undefined;
      try {
        known = (await loadWorkspaceConfig()).projects.find((p) => p.id === id);
      } catch {
        // unreadable workspace — treat as unknown; the read-only case answers 404,
        // not a 500 the caller cannot act on (same reasoning as DELETE).
      }
      if (!known) return c.json({ error: `unknown project: ${id}` }, 404);
      // Choosing what cezar detects anyway is not an override: nothing is stored.
      const remoteUrl = forge ? (await getRepoInfo(known.root, { allowUnborn: true }))?.remote : undefined;
      const { remote, detected } = detectCodeHost(remoteUrl);
      if (rememberForgeFor && rememberForgeFor !== remote?.host) {
        return c.json({ error: 'The git remote changed. Check the code host again.' }, 409);
      }
      if (!isLocallyDeployed()) {
        if (forge?.kind === 'gitlab' && !hostedGitlabSettingAllowed(forge.host, remote?.host)) {
          return c.json({ error: HOSTED_GITLAB_HOST_REFUSAL }, 403);
        }
        if (forge?.kind === 'github' && !hostedGithubSettingAllowed(forge.host)) {
          return c.json({ error: HOSTED_GITHUB_HOST_REFUSAL }, 403);
        }
      }
      const override = forge && forge.kind !== 'none' && forge.kind === detected?.kind && forge.host === detected.host ? null : forge;

      let updated: WorkspaceProject | undefined;
      try {
        await mergeWriteWorkspaceConfig((config) => {
          const entry = config.projects.find((p) => p.id === id);
          if (!entry) return; // lost a race with a concurrent remove — answered below
          // Each key is applied only when the body NAMED it: a PATCH that says
          // nothing about a field must leave it exactly as it was, which is what
          // keeps the tags editor from clearing a concurrency ceiling (and the
          // pre-tags `{ maxParallel }` body from clearing tags). null clears;
          // a value sets. Mutated in place so `.passthrough()` keys survive.
          if (maxParallel !== undefined) {
            if (maxParallel === null) delete entry.maxParallel;
            else entry.maxParallel = maxParallel;
          }
          if (tags !== undefined) {
            // Normalized on the way IN, so every reader — this API, the CLI, the
            // global Tasks page — sees one spelling per tag and never has to
            // fold case itself.
            const normalized = normalizeProjectTags(tags);
            if (normalized === undefined) delete entry.tags;
            else entry.tags = normalized;
          }
          if (override !== undefined) {
            if (override === null) delete entry.forge;
            else entry.forge = override;
          }
          updated = entry;
        });
      } catch (err) {
        // e.g. a read-only home — nothing was persisted (atomic tmp+rename).
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
      }
      // Raced with a concurrent removal between the read and the write.
      if (!updated) return c.json({ error: `unknown project: ${id}` }, 404);

      // The new ceiling takes effect WITHOUT a restart: refresh the shared
      // semaphore's snapshot and pump every manager — the same live-apply hook
      // `PUT /api/workspace/config` fires for a workspace-cap change.
      await deps.semaphore?.refresh();
      if (forge !== undefined) {
        if (forge && rememberForgeFor) await forgeHosts.remember(rememberForgeFor, forge);
        healthCache = undefined; // health names the boot project's code host
        forgetForgeProject(known.root);
        workspaceEvents.emit('project-updated', { id });
      }
      const body: UpdateProjectResponse = { project: await projectListEntry(updated) };
      return c.json(body);
    })

    .post('/projects/checkout', jsonZodValidator(() => checkoutSchema, { message: 'url must be a GitHub repository' }), async (c) => {
      if (capabilities().singleProject) {
        return c.json(singleProjectRefusal('adding projects'), 409);
      }
      const parsed = { data: c.req.valid('json') };
      const { url, name, checkoutId } = parsed.data;
      const result = await checkoutRepo({
        url,
        name,
        checkoutId,
        projectsDir: expandTilde(await workspaceProjectsDir()),
        onProgress: (event) => workspaceEvents.emit('checkout-progress', event),
        // A closed dialog / navigated-away tab aborts the request; the clone is
        // killed and its partial directory removed rather than left running.
        signal: c.req.raw.signal,
        ...(deps.cloneRunner ? { run: deps.cloneRunner } : {}),
      });
      if (!result.ok) {
        // `reason` rides along on the 503 (`gh` unavailable) — the spec's
        // `{ error, reason }` degradation, mirroring the GitHub pane.
        return c.json(
          'reason' in result ? { error: result.error, reason: result.reason } : { error: result.error },
          result.status,
        );
      }
      const registered = await registerFolder(result.target, 'checkout');
      if (registered.status !== 200) {
        // The clone SUCCEEDED and its files are legitimately the user's, so this
        // path deliberately does NOT clean up — an unregisterable checkout is a
        // registry problem, not a reason to delete a repo we just fetched. Say
        // where it is so they can register it by hand.
        const { body } = registered;
        const error = 'error' in body && body.error ? body.error : 'could not register the checkout';
        return c.json({ error: `${error} (the clone is at ${result.target})` }, registered.status);
      }
      // The checkout dialog only clones GitHub repositories (`checkoutSchema`).
      track('project_added', { label: 'github' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json(registered.body, 200);
    })

    // ---- new project (spec 2026-09-29-create-new-project) ------------------
    // "Add project → New project": a fresh git repo at `<projectsDir>/<name>`,
    // optionally backed by a new PRIVATE GitHub repository (never public — the
    // body has no visibility field to set), optionally generated from a
    // template. Same progress stream, same `registerFolder` commit, same
    // `{ error, reason }` degradation as the clone route above.
    .get('/projects/github-owners', async (c) => c.json(await listGithubOwners(deps.projectCommandRunner)))

    .post('/projects/create', jsonZodValidator(() => createProjectInputSchema, { message: 'project name must be a valid GitHub repository name — letters, digits, ".", "-" and "_" only, no spaces' }), async (c) => {
      if (capabilities().singleProject) {
        return c.json(singleProjectRefusal('adding projects'), 409);
      }
      const { name, github, checkoutId } = c.req.valid('json');
      const result = await createProject({
        name,
        github,
        checkoutId,
        projectsDir: expandTilde(await workspaceProjectsDir()),
        onProgress: (event) => workspaceEvents.emit('checkout-progress', event),
        signal: c.req.raw.signal,
        ...(deps.projectCommandRunner ? { run: deps.projectCommandRunner } : {}),
      });
      const sid = deviceSid(c.req.header('x-cezar-sid'));
      if (!result.ok) {
        // The stage, never the error text: that can carry paths and repository names.
        track('project_create_failed', { label: result.stage }, { sid });
        return c.json(
          'reason' in result ? { error: result.error, reason: result.reason } : { error: result.error },
          result.status,
        );
      }
      // GitHub-backed projects register as `checkout` (they have an origin the
      // clone flow would also produce); a local-only repo is `local`.
      const registered = await registerFolder(result.target, result.slug ? 'checkout' : 'local');
      if (registered.status !== 200) {
        const { body } = registered;
        const error = 'error' in body && body.error ? body.error : 'could not register the new project';
        track('project_create_failed', { label: 'register' }, { sid });
        return c.json({ error: `${error} (the project is at ${result.target})` }, registered.status);
      }
      // `new_local` / `new_github` / `new_template`, beside the folder and clone flows' labels.
      track('project_added', { label: `new_${result.kind}` }, { sid });
      return c.json(registered.body, 200);
    });

  // Register an existing folder (multi-project spec, "Add project" — the
  // folder-browser dialog's commit step, step 4.2). Workspace-level like its
  // GET twin. Everything here is a guard; the registry write itself is one
  // idempotent `registerProject` call.
  const registerProjectSchema = registerProjectInputSchema;

  /**
   * The register-a-folder half of `POST /api/projects`, factored out so the
   * checkout route (step 4.3) commits its fresh clone through the SAME guards
   * and the same `project-added` emission rather than a second copy of them.
   * Returns the status + body for the caller to answer with.
   */
  const registerFolder = async (
    spelled: string,
    source: 'local' | 'checkout',
    opts: { trustedLocalHandoff?: boolean } = {},
  ): Promise<
    // Discriminated on `status`, not one object with a union `body`: a flat
    // `{ status: 200 | 400 | 409 | 500; body: RegisterProjectResponse | { error } }` made
    // `c.json(body, status)` type the route's 200 as carrying the ERROR bodies too, which is a
    // shape neither POST route can answer with (`contract-parity.workspace.test.ts` pins it).
    // Split here so the success branch narrows at the call site instead.
    | { status: 200; body: RegisterProjectResponse }
    | { status: 400 | 409 | 500; body: RegisterProjectResponse | { error: string } }
  > => {
    if (capabilities().singleProject) {
      return { status: 409, body: singleProjectRefusal('adding projects') };
    }
    // `~` is expanded for the same reason `/api/fs/browse` expands it: the
    // dialog hands back absolute paths, but a hand-written body (curl, a
    // future CLI) spells home the way a shell does.
    const requested = expandTilde(spelled);
    if (!isAbsolutePath(requested)) {
      return {
        status: 400,
        body: { error: `not a folder: ${spelled} is not an absolute path` },
      };
    }
    // Hosted mode: the same root the picker is narrowed to, re-checked — see
    // `isInsideBrowseRoot`. Local mode deliberately has NO containment: a
    // project under `/srv/code` is a normal local setup and `cezar serve`
    // registers it today.
    //
    // Containment is asked in two halves, around the stat, and the split is
    // deliberate.
    //
    // The LEXICAL half runs BEFORE the stat, and that order is the security
    // property: an out-of-root path must answer the SAME way whether or not it
    // exists, or the route becomes the existence oracle fs-browse narrows the
    // tree to prevent. Lexical, not realpath, because a realpath check answers
    // `false` for a path that IS inside the root and merely absent — which
    // would tell a hosted user who typo'd a folder under their own checkout
    // root that it is "outside the browsable root".
    const hostedBrowseRoot = capabilities().localHandoff || opts.trustedLocalHandoff
      ? null
      : resolveBrowseRoot(await workspaceBrowseRoot());
    if (hostedBrowseRoot !== null) {
      if (!(await isLexicallyInsideBrowseRoot(hostedBrowseRoot, requested))) {
        // No resolved path in the message (fs-browse's rule): saying where the
        // root is would hand a remote viewer the layout the narrowing hides.
        return {
          status: 400,
          body: { error: 'folder is outside the browsable root' },
        };
      }
    }
    // Existence is checked HERE rather than left to `registerProject` (which
    // degrades a failed realpath to a plain resolve): a registry full of
    // `missing` rows the user never had is worse than a 400 they can act on.
    const info = await stat(requested).catch(() => null);
    if (!info?.isDirectory()) return { status: 400, body: { error: `no such folder: ${spelled}` } };
    // The REALPATH half, now that the path is known to exist: a symlink inside
    // the root pointing out of it spells as contained and is not. Same message
    // as the lexical rejection, so the two halves stay indistinguishable from
    // outside.
    if (hostedBrowseRoot !== null && !(await isInsideBrowseRoot(hostedBrowseRoot, requested))) {
      return {
        status: 400,
        body: { error: 'folder is outside the browsable root' },
      };
    }
    // The boot-time auto-registration guard, applied to the manual gesture
    // too: `$HOME` and cezar's own task worktrees are exactly as wrong a
    // project root when a human clicks "Add project" as when `cezar serve`
    // would have registered them. Reachable from the dialog, which starts at
    // `~` and can add the folder it is showing.
    if (!(await shouldRegisterProject(requested))) {
      return {
        status: 400,
        body: {
          error: `not a project folder: ${spelled} is your home directory or a cezar task worktree`,
        },
      };
    }
    // Asked BEFORE the write, because `registerProject` is idempotent and
    // cannot tell us afterwards whether it appended or just bumped
    // `lastOpenedAt`. Same realpath key the registry dedupes on.
    const real = await realpath(requested).catch(() => requested);
    let known = false;
    try {
      known = (await loadWorkspaceConfig()).projects.some((p) => p.root === real);
    } catch {
      // unreadable workspace — treat as unknown; the write below will fail loudly
    }
    // The boot project's id is reserved even when the registry does not hold
    // it: an unregistered boot folder is still being served under that slug,
    // so letting a same-basename folder take it would point a live URL at the
    // wrong repo. Reserved against OTHER roots only — adding the boot folder
    // itself is the one registration that should get exactly that slug.
    const bootReal = await realpath(bootRoot).catch(() => bootRoot);
    const reserved = real === bootReal ? [] : [await resolveBootProject()];
    let project: ProjectListEntry;
    try {
      const entry = await registerProject(requested, source, reserved);
      project = await projectListEntry(entry);
    } catch (err) {
      // e.g. a read-only home — nothing was persisted (atomic tmp+rename).
      return {
        status: 500,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
    if (known) {
      // 409 with the EXISTING entry (spec): the dialog treats it as "you
      // already have this one" and navigates there rather than dead-ending.
      return {
        status: 409,
        body: { project, error: `already registered as ${project.id}` },
      };
    }
    // Only a genuinely new project is an event — a re-add is a no-op for every
    // open cockpit's sidebar.
    workspaceEvents.emit('project-added', { project });
    return { status: 200, body: { project } };
  };

  // Deregister a project (multi-project spec, step 4.4 — Settings → Projects,
  // the per-row "Remove"). READ THIS BEFORE TOUCHING THE HANDLER: the ONLY
  // durable effect allowed here is dropping one entry from
  // `~/.cezar/config.json`. There is deliberately no `rm`, no `rmdir`, no
  // `RunStore.open` (which would `mkdir` `<root>/.ai/cezar/runs` and therefore
  // WRITE into a folder the user just asked us to forget) anywhere below —
  // `removeProject` is a registry filter and `contexts.dispose` only tears down
  // in-process handles. Re-registering the same root later finds every task,
  // worktree and transcript exactly where it was. The confirmation copy in the
  // cockpit promises precisely this; the promise is kept here.
  //
  // A run this server is responsible for blocks the removal with a 409 (spec):
  // deregistering mid-run would strand a live agent process under a root no
  // route can resolve any more — the run would keep burning tokens with no
  // cockpit able to show, message or cancel it.
  const ACTIVE_RUN_STATUSES: ReadonlySet<RunStatus> = new Set<RunStatus>(['queued', 'running', 'waiting']);

  /**
   * How many of `projectId`'s runs this process is actively responsible for.
   *
   * Counted from the ALREADY-BUILT context only (`peek`, never `context()`):
   * a project with no context in this process has no manager, therefore no
   * agent to strand — and building one to answer the question would recover
   * and resume runs on a project being deleted, which is the exact opposite of
   * what the caller asked for. Reading the run index off disk instead was
   * rejected for the same reason as the `rm` above: `RunStore.open` creates
   * directories, and a stale `running` row left by a crashed process would
   * become a 409 the user could never clear.
   */
  const activeRuns = (projectId: string, root: string): { live: RunRecord[]; stranded: RunRecord[] } => {
    const ctx = contexts.peek(projectId);
    const live: RunRecord[] = [];
    const stranded: RunRecord[] = [];
    if (!ctx) return { live, stranded };
    const rootGone = !existsSync(root);
    for (const run of ctx.store.listRuns()) {
      // An idle park has no agent process to strand.
      if (!ACTIVE_RUN_STATUSES.has(run.status) || isIdleParked(run)) continue;
      // Deleted from disk under a live run: nothing is left to protect, and it can never finish.
      // A queued run's missing worktree is restored at dequeue (reclaim, retention.ts), so it is not stranded.
      const worktreeGone = run.status !== 'queued' && !run.worktreeReclaimedAt
        && run.worktreePath !== undefined && !existsSync(run.worktreePath);
      if (rootGone || worktreeGone) stranded.push(run);
      else live.push(run);
    }
    return { live, stranded };
  };

  // Workspace-level by design: update state spans project and global installs,
  // but the selected registered project supplies the safe, server-owned cwd.
  const skillsUpdateInputSchema = z.object({ projectId: projectIdSchema }).strict();
  const resolveSkillsUpdateRoot = async (raw: string): Promise<
    { root: string } | { status: 404 | 409; error: string }
  > => {
    if (!projectIdSchema.safeParse(raw).success) return { status: 404, error: `unknown project: ${raw}` };
    const bootId = await resolveBootProject();
    if (raw === 'default' || raw === bootId) return { root: bootRoot };
    const project = (await loadWorkspaceConfig()).projects.find((entry) => entry.id === raw);
    if (!project) return { status: 404, error: `unknown project: ${raw}` };
    if ((await probeProjectStatus(project.root)).status === 'missing') {
      return { status: 409, error: `project folder not found: ${raw}` };
    }
    return { root: project.root };
  };

  const skillsUpdateResponse = async (state: SkillsUpdateState): Promise<SkillsUpdateState> => {
    const config = await loadWorkspaceConfig();
    return { ...state, autoUpdateEnabled: effectiveSkillsAutoUpdate(config), inherited: config.skillsAutoUpdate === undefined };
  };

  // ---- chained family: skills updates (workspace-level) ----
  const skillsUpdateRoutes = new Hono<ProjectApiEnv>()
    .get('/workspace/skills-update', queryZodValidator(skillsUpdateInputSchema, { message: 'projectId is required' }), async (c) => {
      const parsed = { data: c.req.valid('query') };
      const resolved = await resolveSkillsUpdateRoot(parsed.data.projectId);
      if ('error' in resolved) return c.json({ error: resolved.error }, resolved.status);
      const state: SkillsUpdateState = skillsUpdate.snapshot(resolved.root);
      void skillsUpdate.check(resolved.root).catch(() => {});
      return c.json(await skillsUpdateResponse(state));
    })

    .post('/workspace/skills-update/check', jsonZodValidator(skillsUpdateInputSchema, { message: 'body must contain only projectId' }), async (c) => {
      const parsed = { data: c.req.valid('json') };
      const resolved = await resolveSkillsUpdateRoot(parsed.data.projectId);
      if ('error' in resolved) return c.json({ error: resolved.error }, resolved.status);
      return c.json(await skillsUpdateResponse(await skillsUpdate.check(resolved.root, true)));
    })

    .post('/workspace/skills-update/apply', jsonZodValidator(skillsUpdateInputSchema, { message: 'body must contain only projectId' }), async (c) => {
      const parsed = { data: c.req.valid('json') };
      const resolved = await resolveSkillsUpdateRoot(parsed.data.projectId);
      if ('error' in resolved) return c.json({ error: resolved.error }, resolved.status);
      try {
        return c.json(await skillsUpdateResponse(await skillsUpdate.update(resolved.root, true)));
      } catch (error) {
        if (error instanceof SkillsUpdateConflictError) {
          return c.json({ error: 'another skills update operation is running', state: await skillsUpdateResponse(skillsUpdate.snapshot(resolved.root)) }, 409);
        }
        throw error;
      }
    });

  // ---- chained family: cezar self-update (workspace-level, PoC) ----
  // The browser supplies a version STRING (validated shape, never a URL, a path or a tarball)
  // and a channel; the server resolves both against the npm registry and its own managed
  // layout. Allowed in hosted mode on purpose: an update pulls a published package from the
  // registry, so the request cannot inject code, and a VPS behind the installer's Basic auth
  // is exactly where "update from the cockpit" replaces `cezar server-deploy` — but hosted
  // applies are FORWARD-ONLY (see the guard on /apply below).
  // ---- chained family: the star ask (workspace-level) ----------------------
  // cezar's own star count, for the cockpit's ⭐ button. Workspace-level and single-mount, like
  // `/health`: it says nothing about any project, and there is nothing for a project scope to
  // change about it. Never fails — `{ available: false }` is the ordinary offline answer, so the
  // cockpit's chip simply is not there rather than showing an error nobody asked for.
  const starCountRoutes = new Hono().get('/star-count', async (c) => c.json(await starCount.read()));

  // ---- chained family: Design Mode (workspace-level) -----------------------
  // Spec `.ai/specs/2026-10-09-design-mode.md`. Single-mount: the proxy mirrors a loopback dev
  // server, which belongs to the machine, not to a project. The request's own `Host` is passed
  // as forbidden beside the body's cockpit origin (they differ under the Vite dev proxy), so
  // this server can never be mirrored.
  const designProxies = deps.designProxies ?? new DesignProxies();
  deps.onDispose?.(() => designProxies.closeAll());
  const previewRoutes = new Hono().post('/preview/design-proxy', jsonZodValidator(designProxyRequestSchema), async (c) => {
    if (capabilities().designPicker !== 'mirror') {
      return c.json({ error: 'Design Mode is not available on this cockpit' }, 409);
    }
    const host = c.req.header('host');
    const opened = await designProxies.open({ ...c.req.valid('json'), forbidden: host ? [`http://${host}`] : [] });
    if (!opened.ok) return c.json({ error: opened.reason }, 400);
    return c.json({ origin: opened.origin });
  })
    // Hosted cockpit (spec 2026-11-28-hosted-design-mode): nothing is proxied here. The host's
    // ingress fetches this script and serves it on the app's own origin; it only prints text.
    // Plain Preview's "still on screen" signal for the idle process stop (PR #2657 review, finding 2).
    // A hosted or phone cockpit's loopback is the viewer's machine, so it is acknowledged, not recorded.
    .post('/preview/heartbeat', jsonZodValidator(previewHeartbeatRequestSchema), (c) => {
      const { url, runId } = c.req.valid('json');
      if (heartbeatPort(url) === null) return c.json({ error: 'expected a local http:// address' }, 400);
      if (capabilities().localHandoff) recordPreviewHeartbeat(url, Date.now(), runId);
      return c.json({ ok: true as const });
    })
    .get('/preview/picker.js', queryZodValidator(pickerScriptQuerySchema), (c) => {
      if (capabilities().designPicker !== 'host') {
        return c.json({ error: 'Design Mode is not hosted on this cockpit' }, 409);
      }
      const { upstream, parent } = c.req.valid('query');
      // The portable contract checks the shape. Match the browser's canonical origins here.
      if (![upstream, ...parent].every((origin) => URL.canParse(origin) && new URL(origin).origin === origin)) {
        return c.json({ error: 'expected canonical http(s) origins' }, 400);
      }
      const host = c.req.header('host');
      const requestOrigins = host ? [`http://${host}`, `https://${host}`] : [];
      if (parent.includes(upstream) || requestOrigins.some((origin) => URL.canParse(origin) && new URL(origin).origin === upstream)) {
        return c.json({ error: 'upstream is this cockpit' }, 400);
      }
      if (isLocalOrigin(new URL(upstream))) return c.json({ error: 'upstream must be a public address' }, 400);
      return c.body(pickerScript({ parentOrigins: parent, upstreamOrigin: upstream }), 200, {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
    });

  const selfUpdateRoutes = new Hono()
    .get('/workspace/self-update', async (c) => c.json(await selfUpdate.status()))

    .post('/workspace/self-update/refresh', async (c) => c.json(await selfUpdate.status({ refresh: true })))

    // The development channel's pickers: cezar's own worktrees and its open PRs' preview builds.
    // A separate read because it costs a git call per worktree and a GitHub round trip.
    .get('/workspace/self-update/development', queryZodValidator(selfUpdateDevelopmentQuerySchema), async (c) =>
      c.json(await selfUpdate.development({ refresh: c.req.valid('query').refresh === '1' })),
    )

    .put('/workspace/self-update/channel', jsonZodValidator(selfUpdateChannelRequestSchema, { message: 'body must be { channel: "stable" | "nightly" | "development" }' }), async (c) => {
      const { channel } = c.req.valid('json');
      await selfUpdate.setChannel(channel);
      return c.json(await selfUpdate.status());
    })

    .post('/workspace/self-update/apply', jsonZodValidator(selfUpdateApplyRequestSchema, { message: 'body must be { version, whenIdle? }' }), async (c) => {
      const { version: target } = c.req.valid('json');
      // SECURITY: a hosted cockpit may only move FORWARD. Installing a published package cannot
      // inject code, but installing an OLDER one can: every hosted-mode guard — the `/api/*`
      // request-origin check (#426), the `localHandoff` 409 that closes the agent-config hooks
      // RCE path — lives in the running version, so a downgrade to a release that predates them
      // re-opens exactly what they close, through a route those guards never get to see. A
      // local cockpit keeps the full picker, downgrades included: there is no boundary left to
      // escalate across when the caller already owns the machine. `forwardOnlyRefusal` decides
      // what "forward" means — publish time, not just semver order, because a nightly for the
      // next minor outranks every later patch of the current one.
      if (!capabilities().localHandoff) {
        const refusal = await selfUpdate.forwardOnlyRefusal(target);
        if (refusal) return c.json({ error: refusal }, 409);
      }
      try {
        if (c.req.valid('json').whenIdle) selfUpdate.scheduleWhenIdle(target);
        else selfUpdate.apply(target);
      } catch (error) {
        if (error instanceof SelfUpdateBusyError) return c.json({ error: error.message }, 409);
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 409);
      }
      return c.json(await selfUpdate.status());
    })

    // Plain restart of the already-active managed install: no version input, so no downgrade
    // path — safe for paired phones over the relay and managed hosted cockpits alike.
    .post('/workspace/self-update/restart', jsonZodValidator(selfUpdateRestartRequestSchema, { message: 'body must be { whenIdle? }' }), async (c) => {
      try {
        selfUpdate.restartActive({ whenIdle: c.req.valid('json').whenIdle });
      } catch (error) {
        if (error instanceof SelfUpdateBusyError) return c.json({ error: error.message }, 409);
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 409);
      }
      return c.json(await selfUpdate.status());
    })

    // Cancels a pending "update when idle"; a no-op when nothing is scheduled.
    .delete('/workspace/self-update/scheduled', async (c) => {
      selfUpdate.cancelScheduled();
      return c.json(await selfUpdate.status());
    });

  // ---- GUI clone (multi-project spec, step 4.3) ----------------------------
  // "Add project → Clone from GitHub": clone into the checkout root, then
  // register the result through `registerFolder` above (same guards, same
  // `project-added`). Everything dangerous — where the clone may land, and
  // what a failed clone is allowed to delete — lives in src/server/checkout.ts.
  //
  // Long-running by design (the spec's contract): the response lands when the
  // clone finishes, and the dialog's liveness comes from `checkout-progress`
  // events on the workspace stream. `checkoutId` is the cockpit's own
  // correlation token, echoed on every event so two tabs cloning at once never
  // render each other's progress.
  const checkoutSchema = z.object({
    url: z.string().trim().min(1).max(512),
    name: z.string().trim().max(128).optional(),
    checkoutId: z.string().trim().max(128).optional(),
  });
  // ---- workspace settings (multi-project spec, step 2.7) -------------------
  // WORKSPACE-level routes: single-mount (never mirrored under /api/p/),
  // same-origin. The config routes carry the settings UI's slice of
  // `~/.cezar/config.json` — global knobs only; the registry stays on
  // /api/projects above, and schemaVersion (a migration cursor, not a
  // setting) is deliberately omitted.
  // Deliberately UNannotated: contract-parity compares the schema to this inferred shape (#1234).
  const workspaceConfigBody = (config: WorkspaceConfig) => ({
    branding: {
      name: config.branding.name ?? 'cezar',
      logoUrl: logoAssetUrl(),
    },
    computerName: phonePairing.computerName(),
    browseRoot: config.browseRoot,
    projectsDir: config.projectsDir,
    skillsAutoUpdate: config.skillsAutoUpdate ?? null,
    effectiveSkillsAutoUpdate: effectiveSkillsAutoUpdate(config),
    orgSkillsRepos: config.orgSkillsRepos ?? [],
    systemPrompt: config.systemPrompt ?? null,
    responseStyle: config.responseStyle ?? DEFAULT_RESPONSE_STYLE,
    workStyle: config.workStyle ?? DEFAULT_WORK_STYLE,
    composerDefaults: {
      autonomous: config.composerDefaults.autonomous ?? null,
      worktree: config.composerDefaults.worktree ?? null,
      inheritedAutonomous:
        process.env.CEZ_AUTONOMOUS_DEFAULT === '0'
          ? false
          : process.env.CEZ_AUTONOMOUS_DEFAULT === '1'
            ? true
            : ('source-dependent' as const),
      inheritedWorktree: effectiveComposerDefault(
        undefined,
        process.env.CEZ_WORKTREE_DEFAULT,
        true,
      ),
    },
    resources: {
      maxParallel: config.resources.maxParallel,
      maxMonitoringSessions: config.resources.maxMonitoringSessions,
      maxActiveWorktrees: config.resources.maxActiveWorktrees,
      maxHeavyRuns: config.resources.maxHeavyRuns,
      idleTimeoutMinutes: config.resources.idleTimeoutMinutes,
      stallTimeoutMinutes: config.resources.stallTimeoutMinutes,
      monitoringWakeIntervalMinutes: config.resources.monitoringWakeIntervalMinutes,
      autoResumeOnUsageLimit: config.resources.autoResumeOnUsageLimit,
      autoReclaimOnLowDisk: config.resources.autoReclaimOnLowDisk,
      memoryLimitMb: config.resources.memoryLimitMb,
      worktreeRetentionDefault: config.resources.worktreeRetentionDefault,
      worktreeIdleDaysDefault: config.resources.worktreeIdleDaysDefault,
      archivedTaskDeleteDaysDefault: config.resources.archivedTaskDeleteDaysDefault,
      taskFinishDefault: config.resources.taskFinishDefault,
      ...effectiveHistoryPools(config.resources),
      worktreeRemoveGraceHours: config.resources.worktreeRemoveGraceHours,
      diskGuard: {
        minFreePercent: config.resources.diskGuard.minFreePercent,
        minFreeGb: config.resources.diskGuard.minFreeGb,
        maxWorktreesGb: config.resources.diskGuard.maxWorktreesGb,
      },
    },
    // SPREAD, never `runner: maybeUndefined`: hono would type the key as always-present while
    // `JSON.stringify` drops it, which is the exact drift `contract-parity` catches. And absent has
    // to keep meaning "no opinion" here, or the fallback collapses into "always claude".
    agentDefaults: {
      ...(config.agentDefaults.runner !== undefined ? { runner: config.agentDefaults.runner } : {}),
      // The stored bag is passthrough (index signature); the wire still carries it whole, the
      // cast only names the keys the contract promises (#1234).
      ...(config.agentDefaults.models !== undefined
        ? { models: config.agentDefaults.models as NonNullable<WorkspaceConfigResponse['agentDefaults']['models']> }
        : {}),
    },
  });
  // ---- chained family: workspace settings + GUI prefs (workspace-level) ----
  const workspaceConfigRoutes = new Hono<ProjectApiEnv>()
    .get('/workspace/config', async (c) => c.json(workspaceConfigBody(await loadWorkspaceConfig())))

    // Live host totals for a REMOTE cockpit (spec `.ai/specs/2026-09-20-host-resource-telemetry.md`):
    // the local cockpit gets them pushed over the `host` topic, but a remote one opens no
    // WebSocket, so this is its snapshot + reconcile target. Same staleness-ruled sampler read as
    // the topic — never a second compute path — and `cpuPct` is absent until a bounded delta
    // window exists (the card renders `sampling…` and follows up once ~2.5 s later). The read
    // keeps the sampler warm, so a cockpit polling this route gets a fresh delta each time.
    .get('/workspace/host-usage', async (c) => {
      const usage = hostSampler.sampleHostUsage();
      hostSampler.keepWarm();
      return c.json(usage);
    })
    // The disk guard's thresholds and last pass, for Settings → Worktrees. A read of what the
    // guard already holds: never a `statfs` or `du` of its own.
    .get('/workspace/disk-guard', async (c) => {
      const config = await workspaceConfig.load();
      const { minFreePercent, minFreeGb, maxWorktreesGb } = config.resources.diskGuard;
      return c.json(diskGuardStatusBody(diskGuard.status(), { minFreePercent, minFreeGb, maxWorktreesGb }));
    })
    // One-click workspace-wide reclaim: starts a background reclaim pass across all registered
    // projects (or returns the already-running state without starting a second pass).
    .post('/workspace/disk-guard/reclaim', async (c) => {
      const { started, status } = diskGuard.startReclaim();
      const config = await workspaceConfig.load();
      const { minFreePercent, minFreeGb, maxWorktreesGb } = config.resources.diskGuard;
      return c.json({
        started,
        status: diskGuardStatusBody(status, { minFreePercent, minFreeGb, maxWorktreesGb }),
      });
    })

    .put('/workspace/config', jsonZodValidator(() => setWorkspaceConfigInputSchema), async (c) => {
      const parsed = { data: c.req.valid('json') };
      const { browseRoot, projectsDir, skillsAutoUpdate, orgSkillsRepos, systemPrompt, responseStyle, workStyle, composerDefaults, resources, agentDefaults, branding } = parsed.data;
      // The browse containment reads `browseRoot`, so a phone could otherwise move its own boundary.
      if (inRelayScope() && (browseRoot !== undefined || projectsDir !== undefined)) {
        return c.json({ error: 'browseRoot and projectsDir are set from the computer' }, 403);
      }
      for (const src of orgSkillsRepos ?? []) {
        if (safeRemoteFor(src.repo) === null || !isSafeRef(src.ref)) {
          return c.json({ error: `unsafe skills repo: ${src.repo}@${src.ref}` }, 400);
        }
        // Global setting, shared by processes started in different directories: a relative path
        // would resolve differently in each, while the cache directory is the same.
        if (/^\.{1,2}([\\/]|$)/.test(src.repo)) {
          return c.json({ error: `use an absolute path for a local skills repo: ${src.repo}` }, 400);
        }
      }
      for (const [configuredRoot, create] of [
        [browseRoot, false],
        [projectsDir, true],
      ] as const) {
        if (configuredRoot === undefined) continue;
        // Validated ON CHANGE, never at load (spec): browse roots must already
        // exist; checkout roots use `mkdir -p`. Both get a real write probe.
        // Any failure → 400 and NO change persisted.
        const expanded = expandTilde(configuredRoot);
        if (!isAbsolutePath(expanded)) {
          return c.json({ error: `not writable: ${configuredRoot} is not an absolute path` }, 400);
        }
        if (!create) {
          try {
            if (!(await stat(expanded)).isDirectory()) {
              return c.json({ error: `browse folder is not a directory: ${configuredRoot}` }, 400);
            }
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
              return c.json({ error: `browse folder does not exist: ${configuredRoot}` }, 400);
            }
            return c.json({ error: `browse folder unavailable: ${err instanceof Error ? err.message : String(err)}` }, 400);
          }
        }
        const probeError = await probeWritableDir(expanded, create);
        if (probeError !== null) return c.json({ error: `not writable: ${probeError}` }, 400);
      }
      let written: WorkspaceConfig;
      try {
        written = await mergeWriteWorkspaceConfig((config) => {
          if (branding?.name === null) delete config.branding.name;
          else if (branding?.name !== undefined) config.branding.name = branding.name;
          // Roots are stored as written (`~` kept); only the probe expands them.
          if (browseRoot !== undefined) config.browseRoot = browseRoot;
          if (projectsDir !== undefined) config.projectsDir = projectsDir;
          if (skillsAutoUpdate === null) delete config.skillsAutoUpdate;
          else if (skillsAutoUpdate !== undefined) config.skillsAutoUpdate = skillsAutoUpdate;
          if (orgSkillsRepos !== undefined) {
            if (orgSkillsRepos.length === 0) delete config.orgSkillsRepos;
            else config.orgSkillsRepos = orgSkillsRepos;
          }
          if (systemPrompt === null || systemPrompt === '') delete config.systemPrompt;
          else if (systemPrompt !== undefined) config.systemPrompt = systemPrompt;
          if (responseStyle !== undefined) config.responseStyle = responseStyle;
          if (workStyle !== undefined) config.workStyle = workStyle;
          if (composerDefaults?.autonomous === null) delete config.composerDefaults.autonomous;
          else if (composerDefaults?.autonomous !== undefined) {
            config.composerDefaults.autonomous = composerDefaults.autonomous;
          }
          if (composerDefaults?.worktree === null) delete config.composerDefaults.worktree;
          else if (composerDefaults?.worktree !== undefined) {
            config.composerDefaults.worktree = composerDefaults.worktree;
          }
          if (resources?.maxParallel !== undefined) config.resources.maxParallel = resources.maxParallel;
          if (resources?.maxMonitoringSessions !== undefined) {
            config.resources.maxMonitoringSessions = resources.maxMonitoringSessions;
          }
          if (resources?.maxActiveWorktrees !== undefined) config.resources.maxActiveWorktrees = resources.maxActiveWorktrees;
          if (resources?.maxHeavyRuns !== undefined) config.resources.maxHeavyRuns = resources.maxHeavyRuns;
          if (resources?.idleTimeoutMinutes !== undefined) {
            config.resources.idleTimeoutMinutes = resources.idleTimeoutMinutes;
          }
          if (resources?.stallTimeoutMinutes !== undefined) {
            config.resources.stallTimeoutMinutes = resources.stallTimeoutMinutes;
          }
          if (resources?.monitoringWakeIntervalMinutes !== undefined) {
            config.resources.monitoringWakeIntervalMinutes = resources.monitoringWakeIntervalMinutes;
          }
          if (resources?.autoResumeOnUsageLimit !== undefined) {
            config.resources.autoResumeOnUsageLimit = resources.autoResumeOnUsageLimit;
          }
          if (resources?.autoReclaimOnLowDisk !== undefined) {
            config.resources.autoReclaimOnLowDisk = resources.autoReclaimOnLowDisk;
          }
          if (resources?.memoryLimitMb !== undefined) config.resources.memoryLimitMb = resources.memoryLimitMb;
          if (resources?.worktreeRetentionDefault !== undefined) {
            config.resources.worktreeRetentionDefault = resources.worktreeRetentionDefault;
          }
          if (resources?.worktreeIdleDaysDefault !== undefined) {
            config.resources.worktreeIdleDaysDefault = resources.worktreeIdleDaysDefault;
          }
          if (resources?.archivedTaskDeleteDaysDefault !== undefined) {
            config.resources.archivedTaskDeleteDaysDefault = resources.archivedTaskDeleteDaysDefault;
          }
          if (resources?.taskFinishDefault !== undefined) config.resources.taskFinishDefault = resources.taskFinishDefault;
          if (resources?.runsKept !== undefined) config.resources.runsKept = resources.runsKept;
          if (resources?.automationRunsKept !== undefined) {
            config.resources.automationRunsKept = resources.automationRunsKept;
          }
          if (resources?.worktreeRemoveGraceHours !== undefined) {
            config.resources.worktreeRemoveGraceHours = resources.worktreeRemoveGraceHours;
          }
          if (resources?.diskGuard) {
            for (const key of ['minFreePercent', 'minFreeGb', 'maxWorktreesGb'] as const) {
              const value = resources.diskGuard[key];
              if (value !== undefined) config.resources.diskGuard[key] = value;
            }
          }
          // `null` CLEARS back to "no opinion" — a partial patch cannot say that by omission,
          // and leaving a stale runner behind would keep overriding repos that never chose.
          if (agentDefaults?.runner === null) delete config.agentDefaults.runner;
          else if (agentDefaults?.runner !== undefined) config.agentDefaults.runner = agentDefaults.runner;
          for (const runner of PROVIDER_IDS) {
            const model = agentDefaults?.models?.[runner];
            if (model === undefined) continue;
            const models = config.agentDefaults.models ?? {};
            if (model === null) delete models[runner];
            else models[runner] = model;
            // An empty object would persist a key that says nothing; absence is the same answer.
            if (Object.keys(models).length === 0) delete config.agentDefaults.models;
            else config.agentDefaults.models = models;
          }
        });
      } catch (err) {
        // e.g. a read-only home — nothing was persisted (atomic tmp+rename).
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
      }
      // A resource change takes effect WITHOUT a restart: refresh the shared
      // semaphore's in-memory snapshot and pump every manager (step 2.5's hook).
      if (resources !== undefined) await deps.semaphore?.refresh();
      return c.json(workspaceConfigBody(written));
    })

    .use('/workspace/branding-logo', bodyLimit({ maxSize: BRANDING_LOGO_MAX_BYTES + 64 * 1024 }))

    .get('/workspace/branding-logo', async (c) => {
      for (const filename of [BRANDING_LOGO_FILE, ...BRANDING_LOGO_EXTENSIONS.map((ext) => `${BRANDING_LOGO_FILE}${ext}`)]) {
        try {
          const bytes = await readFile(join(cezarHomeDir(), filename));
          const imageType = brandingLogoType(bytes);
          if (!imageType) continue;
          const [mime] = imageType;
          return c.body(new Uint8Array(bytes), 200, { 'content-type': mime, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
        } catch { /* check the next supported image */ }
      }
      return c.json({ error: 'Brand logo not found' }, 404);
    })
    .post('/workspace/branding-logo', multipartZodValidator(() => brandingLogoUploadSchema), async (c) => {
      const { file } = c.req.valid('form');
      const bytes = Buffer.from(await file.arrayBuffer());
      await mkdir(cezarHomeDir(), { recursive: true, mode: 0o700 });
      const path = join(cezarHomeDir(), BRANDING_LOGO_FILE);
      const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, bytes, { mode: 0o600, flag: 'wx' });
        await renameWithRetry(tmp, path);
      } catch (error) {
        await unlink(tmp).catch(() => {});
        throw error;
      }
      return c.json(workspaceBrandingLogoResponseSchema.parse({ logoUrl: logoAssetUrl() }));
    })
    .delete('/workspace/branding-logo', async (c) => {
      await Promise.all([BRANDING_LOGO_FILE, ...BRANDING_LOGO_EXTENSIONS.map((ext) => `${BRANDING_LOGO_FILE}${ext}`)]
        .map((filename) => unlink(join(cezarHomeDir(), filename)).catch(() => {})));
      return c.json(workspaceBrandingLogoResponseSchema.parse({ logoUrl: null }));
    })

    // Staged attachments (telemetry 7054e5f2): the composer uploads each file when it is attached
    // and the message references it, so attachments stop sharing one request body. One file per
    // request rides the global body limit.
    .post('/workspace/uploads', jsonZodValidator(attachmentInputSchema), (c) => {
      const result = writeUpload(c.req.valid('json'));
      // The fs error names a path under the user's home; the cockpit reports this answer to telemetry.
      if (!result.ok) {
        console.error(`[uploads] could not stage an attachment: ${result.error}`); // #1735: the reason stays local
        return c.json({ error: 'could not stage the attachment' }, 500);
      }
      return c.json(stagedUploadSchema.parse(result.upload));
    })
    .delete('/workspace/uploads/:uploadId', paramZodValidator(uploadIdParamSchema), (c) => {
      deleteUpload(c.req.valid('param').uploadId);
      return c.json(deleteUploadResponseSchema.parse({ deleted: true }));
    })

    // Global GUI state (`~/.cezar/ui-state.json`) — same parse/key-cap/shallow-
    // merge semantics as the per-repo /api/v1/ui-state route below (the shared half
    // is `uiStateBodySchema`), but backed by the workspace file.
    .get('/workspace/ui-state', async (c) => c.json(await readWorkspaceUiState()))

    // The tighter body cap rides on `use` rather than inline on the route: `bodyLimit` is typed
    // as a bare MiddlewareHandler, and passing one to `.put()` collapses the route's schema, so
    // the PUT went missing from `AppType` and `hc` could not see its body at all. `use` runs at
    // the same point (before the handler, so the cap still precedes any read) and leaves the
    // chain's type accumulation alone. Method-agnostic here, which the GET does not mind.
    .use('/workspace/ui-state', bodyLimit({ maxSize: UI_STATE_BODY_LIMIT }))

    .put('/workspace/ui-state', jsonZodValidator(setWorkspaceUiStateInputSchema), async (c) => {
      const parsed = { data: c.req.valid('json') };
      try {
        const updated = await mergeWriteWorkspaceUiState((state) => ({
          ...state,
          ...parsed.data,
        })).finally(() => refreshQuestions());
        if (parsed.data.view !== undefined) {
          onWorkspaceViewChanged(updated.view === 'new');
        }
        return c.json(updated);
      } catch (err) {
        // A read-only home degrades to an unsaved pref, never a crash.
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
      }
    });

  let newViewActive = false;
  let onWorkspaceViewChanged: (isNew: boolean) => void = (isNew) => {
    newViewActive = isNew;
  };
  void readWorkspaceUiState()
    .then((state) => {
      newViewActive = state.view === 'new';
    })
    .catch(() => undefined);

  // Partial updates only — absent keys stay untouched. Bounds mirror the
  // workspace schema (src/workspace/config.ts, step 1.2) exactly, so a value
  // this route accepts can never be degraded away by the next load's `.catch`.
  // ---- chained family: GitHub sign-in run by cezar (workspace-level) ----
  // Spec 2026-10-26-first-run-onboarding, "Sign in does the work": the GitHub device flow with no
  // terminal in it. POST spawns `gh auth login --web` (or answers the login already waiting) and
  // resolves once `gh` printed its one-time code, which the cockpit shows with a Copy button; the
  // page the code goes on is opened here, on the machine the user is at, once per code. GET is
  // what the dialog polls while `gh` waits for GitHub's approval; DELETE kills the process.
  let githubLoginOpenedFor: string | null = null;
  // Through a function so the answer keeps the whole union: a narrowed `state` (or an `idle`
  // literal) would make Hono infer a narrower 200 than the contract schema promises.
  const loginBody = (state: GithubLoginState): GithubLoginState => state;
  // Signing the server's `gh` in changes credentials on the host, so it follows the provider
  // login: never from a hosted cockpit, and never in a constrained single-project workspace.
  const githubLoginRefusal = () =>
    capabilities().singleProject
      ? singleProjectRefusal('signing in to GitHub')
      : !capabilities().localHandoff
        ? { error: 'Sign in to GitHub on the machine hosting cezar: run gh auth login there.' }
        : null;
  const githubLoginRoutes = new Hono()
    .post('/github/login', async (c) => {
      const refusal = githubLoginRefusal();
      if (refusal) return c.json(refusal, 409);
      const state = await githubLogin.start();
      if (state.status === 'failed') {
        if (state.notFound) return c.json({ error: GH_LOGIN_MISSING, notFound: true }, 503);
        return c.json({ error: state.error }, 500);
      }
      if (state.status === 'pending' && githubLoginOpenedFor !== state.code && process.env.CEZ_DRY_RUN !== '1') {
        githubLoginOpenedFor = state.code;
        void openUrl(state.url);
      }
      return c.json(loginBody(state), 200);
    })
    .get('/github/login', (c) => {
      const state = githubLogin.read();
      if (state.status === 'done') {
        forgetForgeCliHosts();
        forgetForgeListCache();
        clearProjectProbeCache();
        invalidateGithubProbe();
      }
      return c.json(loginBody(state), 200);
    })
    .delete('/github/login', (c) => {
      const refusal = githubLoginRefusal();
      if (refusal) return c.json(refusal, 409);
      githubLogin.cancel();
      return c.json(loginBody({ status: 'idle' }), 200);
    });

  // ---- chained family: filesystem browse (workspace-level) ----
  const fsBrowseRoutes = new Hono<ProjectApiEnv>()
    .get(
      '/fs/browse',
      queryZodValidator(z.object({ path: queryValue, showHidden: queryValue })),
      async (c) => {
        if (capabilities().singleProject) {
          return c.json(singleProjectRefusal('folder browsing'), 409);
        }
        const query = c.req.valid('query');
        const root = resolveBrowseRoot(await workspaceBrowseRoot());
        const result = await browseDirectory({
          root,
          path: query.path,
          showHidden: query.showHidden === '1',
        });
        if (!result.ok) return c.json({ error: result.error }, result.status);
        return c.json(result.body);
      },
    )

    // First-run "Pick a project" list (spec 2026-10-26-first-run-onboarding). Read-only and
    // never an error: an unreadable workspace or history is just fewer suggestions.
    .get('/fs/repos', async (c) => {
      if (capabilities().singleProject) {
        return c.json(singleProjectRefusal('folder browsing'), 409);
      }
      let registered: ProjectListEntry[] = [];
      try {
        registered = await listProjects();
      } catch {
        // unreadable workspace — suggest from history and the scan alone
      }
      const body: RepoSuggestionsResponse = await suggestRepositories({
        browseRoot: resolveBrowseRoot(await workspaceBrowseRoot()),
        projectsDir: expandTilde(await workspaceProjectsDir()),
        registered,
      });
      return c.json(body);
    });

  // ---- chained family: launch-key (project-scoped) ----
  const launchKeyRoutes = new Hono<ProjectApiEnv>()
    .get('/launch-key', (c) => c.json({ key: c.get('project').launchKey }));

  // ---- chained family: GUI prefs / ui-state (project-scoped) ----
  const uiStateRoutes = new Hono<ProjectApiEnv>()
    .get('/ui-state', async (c) => c.json(await readUiState(c.get('project').root)))

    // On `use`, not inline on the route — see the workspace ui-state PUT above.
    .use('/ui-state', bodyLimit({ maxSize: UI_STATE_BODY_LIMIT }))

    .put('/ui-state', jsonZodValidator(uiStateBody), async (c) => {
      const { root: repoRoot, dataDir } = c.get('project');
      // `.passthrough()` keeps unknown prefs (BACKWARD_COMPATIBILITY §3), but a
      // single request may not stuff an unbounded key set (#429) — the shared
      // schema+cap half of both ui-state routes lives in `uiStateBody`.
      const parsed = { data: c.req.valid('json') };
      const merged = { ...(await readUiState(repoRoot)), ...parsed.data };
      try {
        await mkdir(dataDir, { recursive: true });
        await writeFile(uiStatePath(repoRoot), `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
      }
      return c.json(merged);
    })

    // #2749: merge one session's template edits into the CURRENT stored list, so a stale cockpit
    // cannot drop templates another session saved. Serialized: read-merge-write must not interleave.
    .patch('/ui-state/prompt-templates', jsonZodValidator(patchPromptTemplatesInputSchema), async (c) => {
      const { root: repoRoot, dataDir } = c.get('project');
      const patch = c.req.valid('json');
      return withPromptTemplatesLock(async () => {
        const current = await readUiState(repoRoot);
        const base = Array.isArray(current.promptTemplates) ? current.promptTemplates : (patch.seed ?? []);
        const removed = new Set(patch.remove ?? []);
        const upserts = new Map((patch.upsert ?? []).map((t) => [t.id, t]));
        const next = base.filter((t) => !removed.has(t.id)).map((t) => upserts.get(t.id) ?? t);
        const have = new Set(next.map((t) => t.id));
        for (const t of upserts.values()) if (!have.has(t.id) && !removed.has(t.id)) next.push(t);
        if (next.length > 50) return c.json({ error: 'too many prompt templates (max 50)' }, 400);
        const merged = { ...current, promptTemplates: next };
        try {
          await mkdir(dataDir, { recursive: true });
          await writeFile(uiStatePath(repoRoot), `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
        } catch (err) {
          return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
        }
        return c.json(merged, 200);
      });
    });

  // ---- chained family: workflows (project-scoped) --------------------------
  // One chained expression, mounted by `createApp` into BOTH the legacy `api`
  // table and the versioned `v1` one — see `healthRoutes` for why the chain
  // shape (not the statement shape) is what carries the types.
  const workflowsRoutes = new Hono<ProjectApiEnv>()
    .get('/workflows', async (c) => {
      const { workflows, issues } = await loadWorkflows(c.get('project').root);
      return c.json({ workflows: workflows.map((w) => ({ ...w, capabilities: workflowCapabilities(w, workflows) })), issues });
    })

    // Save an approved plan as a reusable chain (spec 008): YAML in
    // `.ai/cezar/workflows/<slug>.yaml` — from then on it's in the dropdown
    // like any other workflow.
    .post('/workflows', jsonZodValidator(saveWorkflowSchema), async (c) => {
      const { root: repoRoot } = c.get('project');
      const parsed = { data: c.req.valid('json') };
      const steps = parsed.data.steps ?? skillsToSteps(parsed.data.skills ?? []);
      const issue = stepsIssue(steps);
      if (issue) return c.json({ error: issue }, 400);
      const slug = slugify(parsed.data.name) || 'chain';
      const dir = join(repoRoot, WORKFLOWS_DIR);
      const path = join(dir, `${slug}.yaml`);
      // Pure skill stacks are written in the portable compact form (spec 012) —
      // `name` + `skills:` — so the file imports cleanly in any repo.
      const stack = skillStackOf(steps);
      const doc = {
        name: parsed.data.name,
        ...(parsed.data.description ? { description: parsed.data.description } : {}),
        ...(stack ? { skills: stack } : { steps }),
      };
      try {
        await mkdir(dir, { recursive: true });
        // `wx` = fail if the file exists — no silent overwrite of a chain.
        await writeFile(path, stringifyYaml(doc), {
          encoding: 'utf8',
          flag: parsed.data.overwrite ? 'w' : 'wx',
        });
      } catch (err) {
        if (err instanceof Error && 'code' in err && err.code === 'EEXIST') {
          return c.json({ error: `workflow file already exists: ${path}`, exists: true }, 409);
        }
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ error: message }, 500);
      }
      track('workflow_saved', { label: parsed.data.overwrite ? 'chain_updated' : 'chain_created' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json({ path, name: parsed.data.name }, 201);
    })

    // Delete a saved workflow (spec 012 follow-up): file workflows only —
    // built-ins have no file and always come back.
    .delete('/workflows/:name', async (c) => {
      const { root: repoRoot } = c.get('project');
      const name = c.req.param('name');
      const { workflows } = await loadWorkflows(repoRoot);
      const wf = workflows.find((w) => w.name === name);
      if (!wf) return c.json({ error: `unknown workflow: ${name}` }, 404);
      if (wf.source !== 'file' || !wf.path) {
        return c.json({ error: 'built-in workflows cannot be deleted' }, 400);
      }
      const dir = resolve(repoRoot, WORKFLOWS_DIR);
      const target = resolve(wf.path);
      if (!target.startsWith(dir + sep)) {
        return c.json({ error: 'refusing to delete a file outside the workflows dir' }, 400);
      }
      try {
        await unlink(target);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
      }
      track('workflow_saved', { label: 'deleted' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json({ ok: true, path: target });
    })

    // Graph workflows (spec 2026-09-30-workflow-node-editor): the palette's node catalog, a
    // structural validator the editor calls as you edit, and the `version: 2` save.
    .get('/workflows/nodes', (c) => c.json({ nodes: NODE_CATALOG }))
    .post('/workflows/validate', jsonZodValidator(validateGraphSchema), (c) =>
      c.json({ issues: graphIssues(c.req.valid('json').graph) }),
    )
    .post('/workflows/graph', jsonZodValidator(saveGraphSchema), async (c) => {
      const { root: repoRoot } = c.get('project');
      const body = c.req.valid('json');
      const issues = graphIssues(body.graph);
      if (issues.length) return c.json({ error: issues.join('; ') }, 400);
      const slug = slugify(body.name) || 'workflow';
      const dir = join(repoRoot, WORKFLOWS_DIR);
      const path = join(dir, `${slug}.yaml`);
      const { nodes, edges, layout } = body.graph;
      const doc = {
        version: 2,
        name: body.name,
        ...(body.description ? { description: body.description } : {}),
        nodes,
        edges,
        ...(layout ? { layout } : {}),
      };
      try {
        await mkdir(dir, { recursive: true });
        await writeFile(path, stringifyYaml(doc), { encoding: 'utf8', flag: body.overwrite ? 'w' : 'wx' });
      } catch (err) {
        if (err instanceof Error && 'code' in err && err.code === 'EEXIST') {
          return c.json({ error: `workflow file already exists: ${path}`, exists: true }, 409);
        }
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
      }
      track('workflow_saved', { label: body.overwrite ? 'graph_updated' : 'graph_created' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json({ path, name: body.name }, 201);
    })

    // Import support for the builder (spec 012): parse + validate a pasted
    // workflow YAML (either form) and hand back the normalized definition. The
    // server owns YAML parsing — the GUI stays dependency-free.
    .post('/workflows/parse', jsonZodValidator(parseWorkflowSchema), async (c) => {
      const parsed = { data: c.req.valid('json') };
      let raw: unknown;
      try {
        raw = parseYaml(parsed.data.yaml);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return c.json({ error: `not valid YAML: ${message}` }, 400);
      }
      const rawVersion = raw && typeof raw === 'object' ? (raw as { version?: unknown }).version : undefined;
      // Accept a quoted `version: "2"` as the same intent as the numeric literal — a hand-edited
      // YAML easily picks up the quotes, and without this it falls through to the v1 parser below
      // with a confusing "missing steps" error instead of a graph validation message.
      if (raw && typeof raw === 'object' && (rawVersion === 2 || rawVersion === '2')) {
        const graphDoc = workflowGraphFileSchema.safeParse({ ...(raw as object), version: 2 });
        if (!graphDoc.success) {
          return c.json({ error: graphDoc.error.issues.map((i) => i.message).join('; ') }, 400);
        }
        const problems = graphIssues(graphDoc.data);
        if (problems.length) return c.json({ error: problems.join('; ') }, 400);
        const { name, description, nodes, edges, layout } = graphDoc.data;
        return c.json({
          name,
          ...(description ? { description } : {}),
          steps: graphToSteps(graphDoc.data),
          graph: { nodes, edges, ...(layout ? { layout } : {}) },
        });
      }
      const doc = workflowFileSchema.safeParse(raw);
      if (!doc.success) {
        return c.json({ error: doc.error.issues.map((i) => i.message).join('; ') }, 400);
      }
      const normalized = normalizeWorkflowDoc(doc.data);
      const issue = stepsIssue(normalized.steps);
      if (issue) return c.json({ error: issue }, 400);
      return c.json(normalized);
    });

  // ---- chained family: plan (project-scoped) ----
  const planRoutes = new Hono<ProjectApiEnv>()
    .post('/plan', jsonZodValidator(planSchema), async (c) => {
      const { root: repoRoot } = c.get('project');
      const parsed = { data: c.req.valid('json') };
      const blocked = await providerActionError([(await loadConfig(repoRoot)).defaultRunner], { repoRoot });
      if (blocked) return c.json({ error: blocked }, 409);
      return c.json(await planChain(repoRoot, parsed.data.task));
    });

  // ---- GitHub automations --------------------------------------------------

  /**
   * One manual "test filter" check, in server memory only.
   *
   * Declared here rather than inferred from `contract/src/automations.ts`: the contract's
   * `automationCheckSchema` is checked against what this route ANSWERS
   * (`contract-parity.automations.test.ts`), and a schema that annotated the handler it is
   * compared with would be true by construction.
   */
  type ManualCheck = {
    id: string;
    automationId: string;
    mode: 'preview' | 'execute';
    status: 'queued' | 'running' | 'complete' | 'error';
    createdAt: string;
    completedAt?: string;
    matches?: number;
    truncated?: boolean;
    error?: string;
  };
  const manualChecks = new Map<string, ManualCheck>();

  /**
   * The automations gate (#801): with `CEZ_AUTOMATIONS` unset, every route of the feature
   * answers 409 before touching a store, a lease or GitHub.
   *
   * Written as MIDDLEWARE rather than a line in each handler so the family cannot drift: a route
   * added to either chain below inherits the gate from its path, where a per-handler check is one
   * omission away from an ungated endpoint.
   *
   * Registered against EXPLICIT paths, never `use('*')`. Both chains are mounted with
   * `.route('/', …)` alongside a dozen unrelated sub-apps, and `route()` re-registers a sub-app's
   * middleware under the mount prefix — so a `'*'` here would gate the entire `/api/v1` surface,
   * including `/health`. The two-line pairing (`/automations` and `/automations/*`) is what makes
   * a path match both the collection and everything under it.
   */
  /** The run a `cez tracker` session capability belongs to; never another project's. */
  const trackerTaskRun = (project: ProjectContext, authorization: string | undefined) =>
    project.manager.trackerTaskForCapability(authorization?.match(/^Bearer (\S+)$/)?.[1]);
  /**
   * Enabling arms the kind (spec 2026-09-14): a poll establishes its current-time baseline
   * (existing records never launch); a schedule gets its next occurrence. Shared by create-with-
   * enable and the enable route.
   */
  const trackerTriggerIssue = async (project: Pick<ProjectContext, 'root' | 'dataDir'>, trigger: AutomationEditableBody['trackerTrigger']): Promise<string | null> => {
    if (!trigger) return 'Choose an event to finish configuring this automation';
    if (!trigger.access) return 'Review tracker access in the automation editor before saving or enabling this automation.';
    const driver = await trackers.driver(project.root, project.dataDir);
    if ('available' in driver) return driver.reason;
    if (JSON.stringify(driver.association) !== JSON.stringify(trigger.association)) return 'Tracker connection or scope changed; reload the event options';
    if (!driver.automationOptions) return 'This tracker does not support automation events';
    let options: Awaited<ReturnType<NonNullable<typeof driver.automationOptions>>>;
    try { options = await driver.automationOptions(); }
    catch { return 'Could not verify tracker event options. Check the connection and try again.'; }
    if (trigger.events.some(event => !options.events.includes(event))) return 'This tracker does not support the selected event';
    if (trigger.targetStatusIds?.some(id => !options.statuses.some(status => status.id === id))) return 'Unknown status in this tracker project';
    if (trigger.changedLabelIds?.some(id => !options.labels.some(label => label.id === id))) return 'Unknown label in this tracker project';
    return null;
  };

  const armAutomation = (store: AutomationStore, automation: AutomationDefinition): void => {
    const now = Date.now();
    if (isScheduleAutomation(automation)) {
      const next = nextScheduleOccurrence(automation, now, scheduleZoneOf(automation, localTimeZone()));
      store.setState(automation.id, (current) => ({
        ...current,
        revision: automation.revision,
        ...(next !== null ? { nextRunAt: new Date(next).toISOString() } : {}),
      }));
      return;
    }
    const baselineAt = new Date(now).toISOString();
    store.setState(automation.id, (current) => ({
      ...current,
      revision: automation.revision,
      baselineAt,
      checkpoint: undefined,
      cursor: { timestamp: baselineAt },
      nextCheckAt: new Date(now + (automation.intervalSeconds ?? 300) * 1_000).toISOString(),
    }));
    store.appendLog({ automationId: automation.id, revision: automation.revision, result: 'baseline', reason: 'Enabled from a current-time baseline; existing records were not launched.' });
  };

  type AutomationToggle = { automation: AutomationDefinition } | { error: string; status: 400 | 404 | 409 };
  /** The one enable path: the enable route and goal resume both arm, re-check and re-time it. */
  const enableAutomation = async (project: ProjectContext, id: string, options: AutomationEnableInput & { agent?: boolean; resume?: boolean } = {}): Promise<AutomationToggle> => {
    const store = project.automationStore;
    const current = store.get(id);
    if (!current) return { error: 'not found', status: 404 };
    if (current.deferredStart) return { error: 'Use the scheduled task actions in Tasks.', status: 409 };
    const review = options.scriptReview;
    const reviewConflict = 'The script or its repository files changed. Review the current script before approving it again.';
    if (review && (!current.prepare || review.revision !== current.revision)) return { error: reviewConflict, status: 409 };
    if (options.expectedRevision !== undefined && options.expectedRevision !== current.revision) {
      return { error: 'The automation changed. Reload it before enabling.', status: 409 };
    }
    if (current.prepare) {
      // The cockpit approves reviewed bytes; CLI and manager approval pin the current files.
      if (!scriptWritesAllowed()) return { error: SCRIPT_REMOTE_REFUSAL, status: 409 };
      if (options.agent) return { error: SCRIPT_AGENT_REFUSAL, status: 409 };
      if (options.resume) {
        const prepare = current.prepare;
        if (!prepare.pins || store.state(id)?.scriptChange) return { error: SCRIPT_APPROVAL_REQUIRED, status: 409 };
        try {
          const changeIn = async (target: ProjectContext, leg: typeof prepare) => leg.cwd === 'worktree'
            ? (await prepareFilesNow(leg, target.root, await scriptBaseRef(target))).find(file => file.changed)
            : changedPin(leg, target.root);
          let change = await changeIn(project, prepare);
          // A routine across projects re-checks every covered project's pins before it runs again.
          for (const other of (prepare.runsIn === 'once' ? [] : current.projects ?? []).filter(other => other !== project.id)) {
            if (change) break;
            const target = await automationContextById(other);
            const pins = prepare.pinsByProject?.[other];
            if (!target || !pins) return { error: SCRIPT_APPROVAL_REQUIRED, status: 409 };
            const found = await changeIn(target, { ...prepare, pins });
            if (found) change = { ...found, path: `${other}: ${found.path}` };
          }
          if (store.get(id)?.revision !== current.revision) return { error: 'The automation changed while checking its script.', status: 409 };
          if (change) {
            const { path, approvedSha256 } = change;
            const currentSha256 = 'sha256' in change ? change.sha256 : 'currentSha256' in change ? change.currentSha256 : undefined;
            store.setState(id, state => ({ ...state, scriptChange: { path, approvedSha256, currentSha256, at: new Date().toISOString() } }));
            emitAutomationChange(project, id, current.revision);
            return { error: SCRIPT_APPROVAL_REQUIRED, status: 409 };
          }
        } catch {
          return { error: 'Could not verify the approved script for this automation.', status: 409 };
        }
      }
    }
    if (stepsRunCommands(current.task.steps)) {
      const pending = Boolean(store.state(id)?.scriptChange) || Boolean(changedStepPin(current));
      if (options.agent && pending) return { error: SCRIPT_AGENT_REFUSAL, status: 409 };
      if (options.resume && pending) return { error: SCRIPT_APPROVAL_REQUIRED, status: 409 };
      if (!options.resume && !options.agent && stepScriptFiles(current.task.steps).length && !scriptWritesAllowed()) return { error: SCRIPT_REMOTE_REFUSAL, status: 409 };
    }
    if (current.kind === 'tracker') {
      const issue = await trackerTriggerIssue(project, current.trackerTrigger);
      if (issue) return { error: issue, status: 400 };
    }
    const passedIssue = oncePassedIssue(current.schedule, true, Date.now(), scheduleZoneOf(current, localTimeZone()));
    if (passedIssue) return { error: passedIssue, status: 409 };
    let automation: AutomationDefinition;
    try {
      const prepare = current.prepare && !options.resume ? await approveScriptAcross(project, current.prepare, current.projects) : undefined;
      if (review) {
        const samePins = (approved: readonly { path: string; sha256: string }[] | undefined, reviewed: readonly { path: string; sha256: string }[] | undefined) => {
          if (!approved || !reviewed) return false;
          const seen = new Map(reviewed.map(pin => [pin.path, pin.sha256]));
          return seen.size === reviewed.length && approved.length === seen.size && approved.every(pin => seen.get(pin.path) === pin.sha256);
        };
        // A routine across projects: every other project's files must be the ones the user saw (spec 2026-12-16 § 5).
        const others = current.prepare?.runsIn === 'once' ? [] : (current.projects ?? []).filter(other => other !== project.id);
        if (store.get(id)?.revision !== review.revision || !samePins(prepare?.pins, review.pins)
          || others.some(other => !samePins(prepare?.pinsByProject?.[other], review.pinsByProject?.[other]))) {
          return { error: reviewConflict, status: 409 };
        }
      }
      // Your own enable approves the stored scripts the steps run, as they are now.
      const stepPins = options.agent || options.resume ? undefined : pinStepScripts(current.task.steps);
      automation = store.update(
        current.id, current.revision,
        { ...editableAutomation(current), enabled: true, ...(prepare ? { prepare } : {}), ...(stepPins ? { stepPins } : {}) },
        definition => {
          armAutomation(store, definition);
          if (!options.agent && !options.resume) clearScriptChange(store, definition.id);
          // "Start from now" (spec 2026-12-16 § 5): turning on never launches the backlog the script already sees.
          if (definition.prepare?.fanOut && !options.resume && options.startFromNow !== false) store.setState(definition.id, state => ({ ...state, itemsBaseline: 'pending' }));
        },
      );
    }
    catch (error) { return { error: error instanceof Error ? error.message : String(error), status: 409 }; }
    emitAutomationChange(project, automation.id, automation.revision);
    automationsChanged();
    return { automation };
  };
  const pauseAutomation = (project: ProjectContext, id: string): AutomationToggle => {
    const store = project.automationStore;
    const current = store.get(id);
    if (!current) return { error: 'not found', status: 404 };
    if (current.deferredStart) return { error: 'Use the scheduled task actions in Tasks.', status: 409 };
    let automation: AutomationDefinition;
    try { automation = store.update(current.id, current.revision, { ...editableAutomation(current), enabled: false }); }
    catch (error) { return { error: error instanceof Error ? error.message : String(error), status: 409 }; }
    prepareLifecycle.abort(store.dataDir, id);
    emitAutomationChange(project, automation.id, automation.revision);
    automationsChanged();
    return { automation };
  };

  /** Approve a script in every project the routine covers: the storing project's pins, and each other's. */
  const approveScriptAcross = async (project: ProjectContext, prepare: Parameters<typeof pinPrepare>[0], projects: readonly string[] | undefined) => {
    const pinned = await approveScript(project, prepare);
    // A one-run routine runs its script only in its own project (`prepare.runsIn`).
    const others = prepare.runsIn === 'once' ? [] : (projects ?? []).filter((id) => id !== project.id);
    if (!others.length) return pinned;
    const pinsByProject: Record<string, NonNullable<typeof pinned.pins>> = {};
    for (const id of others) {
      const target = await automationContextById(id);
      if (!target) throw new Error(`Project ${id} is not available to approve the script there.`);
      pinsByProject[id] = (await approveScript(target, prepare)).pins ?? [];
    }
    return { ...pinned, pinsByProject };
  };
  /** Another project of the workspace, for a routine across projects (spec 2026-12-16-multi-project-automations). */
  const automationContextById = async (projectId: string): Promise<ProjectContext | undefined> => {
    const bootId = await resolveBootProject();
    return projectId === bootId ? bootContext : await contexts.context(projectId).catch(() => undefined);
  };
  /** Workspace-level agent/account routing for unpinned workspace-linked automations. */
  const resolveAutomationAgent = (project: { id: string }): ResolveAutomationAgent =>
    async ({ definition, workflow, root }) => {
      if (!capabilities().managers) return undefined;
      const projectId = project === bootContext ? await resolveBootProject() : project.id;
      return managerEngine.resolveAutomationAgent({ projectId, root, definition, workflow });
    };
  /** The schedule runner's view of a project: the store, the zone, and a launcher onto its RunManager. */
  const scheduleHandle = (project: Parameters<typeof emitAutomationChange>[0]) => {
    const resolveAgent = resolveAutomationAgent(project);
    const fanOut = fanOutHandles({
      project: async (projectId) => projectId === project.id ? project : await automationContextById(projectId),
      root: async (projectId) => (projectId === project.id ? project : await automationContextById(projectId))?.root,
      timeZone: localTimeZone,
      dispatchEnabled: () => capabilities().dispatch,
      resolveAgent,
    });
    return {
    deferredHoldUntil,
    validateDeferred: (definition: Parameters<typeof validateDeferredBinding>[1]) => validateDeferredBinding(project.root, definition),
    deferredRunIds: async (id: string, ids: string[]) => project.store.listPersistedRuns().filter(r => ids.includes(r.id) && r.automationTrigger?.automationId === id).map(r => r.id),
    projectId: project.id,
    store: project.automationStore,
    timeZone: localTimeZone(),
    launch: (definition: Parameters<typeof launchScheduledRun>[0]['definition'], occurrence: Parameters<typeof launchScheduledRun>[0]['occurrence'], receiptId: string) =>
      launchScheduledRun({ root: project.root, manager: project.manager, store: project.store, definition, occurrence, receiptId, projectName: basename(project.root), timeZone: scheduleZoneOf(definition, localTimeZone()), dispatchEnabled: capabilities().dispatch, resolveAgent }),
    onChange: (automationId: string, revision: number) => emitAutomationChange(project, automationId, revision),
    inFlightRun: (automationId: string) => automationInFlightRun(project.store.listRuns(), automationId),
    // A fan-out item's task starts in the project whose script printed it, with that project's skills.
    launchItem: fanOut.launchItem,
    itemRunStatus: fanOut.itemRunStatus,
    prepare: createPrepareExecutor({
      root: project.root, dataDir: project.automationStore.dataDir, baseRef: () => scriptBaseRef(project), projectId: project.id,
      apiUrl: () => deps.apiUrl?.() ?? process.env.CEZ_API_URL,
      resolveProject: fanOut.resolveProject,
      repoOf: repoSlugOf,
    }),
    prepareLifecycle,
  };
  };

  /** The runs the log rows name, with their dispatch children (spec 2026-09-14 § API). */
  const logRunsOf = (runStore: RunStore, records: ReadonlyArray<{ runId?: string; overlapRunId?: string }>) => {
    const runs: Record<string, { title: string; status: RunRecord['status']; costUsd?: number; children: Array<{ runId: string; kind?: NonNullable<RunRecord['dispatch']>['kind']; title: string; status: RunRecord['status']; costUsd?: number }> }> = {};
    // An overlap skip names the run it waited behind; its row labels the link by that run's state.
    const wanted = new Set(records.flatMap((row) => [row.runId, row.overlapRunId]).filter((id): id is string => typeof id === 'string'));
    if (!wanted.size) return runs;
    const all = runStore.listRuns();
    const showCost = capabilities().costMetrics;
    for (const run of all) {
      if (!wanted.has(run.id)) continue;
      const children = all
        .filter((child) => child.id !== run.id && child.dispatch?.rootRunId === run.id)
        .map((child) => ({
          runId: child.id,
          ...(child.dispatch?.kind ? { kind: child.dispatch.kind } : {}),
          title: child.title,
          status: child.status,
          ...(showCost && typeof child.costUsd === 'number' ? { costUsd: child.costUsd } : {}),
        }));
      runs[run.id] = {
        title: run.title,
        status: run.status,
        ...(showCost && typeof run.costUsd === 'number' ? { costUsd: run.costUsd } : {}),
        children,
      };
    }
    return runs;
  };

  /** An account named on save is checked like `POST /runs` checks one: the user just picked it, so
   *  a stale id is a 400. At launch a since-deleted id falls back to the default, as any stored
   *  reference does. */
  const automationAccountIssue = async (
    root: string,
    task: { runner?: ProviderId; agentProfile?: string },
  ): Promise<string | null> => {
    if (task.agentProfile === undefined) return null;
    const runner = task.runner ?? (await loadConfig(root)).defaultRunner;
    const account = await resolveWorkspaceProfile(runner, task.agentProfile);
    return 'error' in account ? account.error : null;
  };

  const automationChecks = (project: Pick<ProjectContext, 'root' | 'dataDir'>) => ({
    trackerTriggerIssue: (trigger: AutomationEditableBody['trackerTrigger']) => trackerTriggerIssue(project, trigger),
    accountIssue: (task: AutomationEditableBody['task']) => automationAccountIssue(project.root, task),
  });

  const requireAutomations = async (c: Context, next: Next) => {
    if (!capabilities().automations) return c.json({ error: AUTOMATIONS_OFF }, 409);
    await next();
  };

  // ---- chained family: GitHub automations (project-scoped) ----
  // Every handler below reads `c.get('project')` — the definitions, their runtime state and the
  // execution log are per-project files — so the family is project-scoped and mounted with the
  // rest of the mirrored table. The one exception is the manual-check read, which touches no
  // project at all; it is its own workspace-level family below.
  const automationsRoutes = new Hono<ProjectApiEnv>()
    .use('/automations', requireAutomations)
    .use('/automations/*', requireAutomations)
    // The routine scripts store (`routine-scripts-routes.ts`) is mounted after this table.
    .use('/routine-scripts', requireAutomations)
    .use('/routine-scripts/*', requireAutomations)
    .use('/automations', async (c, next) => {
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
        if (isConverterRequest(c.get('project'), c.req.header(RUN_HEADER))) {
          return c.json({ error: CONVERTER_WRITE_REFUSAL }, 409);
        }
      }
      await next();
    })
    .use('/automations/*', async (c, next) => {
      const isProposalPut = c.req.method === 'PUT' && c.req.path.endsWith('/proposal');
      const isProgress = c.req.method === 'POST' && c.req.path.endsWith('/proposal/progress');
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !isProposalPut && !isProgress) {
        if (isConverterRequest(c.get('project'), c.req.header(RUN_HEADER))) {
          return c.json({ error: CONVERTER_WRITE_REFUSAL }, 409);
        }
      }
      await next();
    })
    .use('/automation-log', requireAutomations)
    .use('/automation-log/*', requireAutomations)
    .post('/deferred-start/options', jsonZodValidator(deferredOptionsInputSchema), async (c) => {
      return c.json(await deferredStartOptions(c.get('project').root, c.req.valid('json').task, capabilities().automations));
    })
    .post('/deferred-start/preview', requireAutomations, jsonZodValidator(deferredPreviewInputSchema), async (c) => {
      const result = await previewDeferredStart(c.get('project').root, c.req.valid('json'), capabilities().automations, resolveDeferredReset);
      return c.json(result.preview);
    })
    .post('/deferred-start', jsonZodValidator(deferredCreateInputSchema), async (c) => {
      const project = c.get('project');
      const input = c.req.valid('json');
      const requestDigest = digest({ task: input.task, start: input.start, previewRevision: input.previewRevision });
      const store = project.automationStore;
      const lease = store.acquireLease();
      if (!lease) return c.json({ error: 'Scheduling is busy. Retry with the same request.' }, 409);
      try {
        const previous = store.creation(input.idempotencyKey);
        if (previous) return previous.requestDigest === requestDigest
          ? c.json({ scheduled: previous }, 201)
          : c.json({ error: 'This creation key belongs to a different request.' }, 409);
        // A replay only acknowledges existing state; disabling scheduling must not
        // trap a client recovering a lost response. New creation remains disabled.
        if (!capabilities().automations) return c.json({ error: AUTOMATIONS_OFF }, 409);
        const resolved = await previewDeferredStart(project.root, input, capabilities().automations, resolveDeferredReset);
        if (!resolved.preview.available) return c.json({ error: resolved.preview.message }, 400);
        if (resolved.preview.previewRevision !== input.previewRevision || !lease.isValid()) return c.json({ error: 'Settings or reset time changed. Check the preview again.' }, 409);
        if ((input.task.variants ?? 1) > 1 && !await getRepoInfo(project.root)) return c.json({ error: 'Parallel variants need a git repository.' }, 400);
        // Task tags stay off automation definitions (spec 2026-11-23-task-tags § 5), so a scheduled
        // start does not carry them; tag the task once it runs.
        const { task, images: _images, todoId: _todoId, variants, tags: _tags, ...fields } = input.task;
        const automation = store.create({
          name: task.trim().replace(/\s+/g, ' ').slice(0, 100), kind: 'schedule', enabled: true,
          schedule: resolved.schedule!,
          task: { ...fields, prompt: task, variants: (variants ?? 1) as 1 | 2 | 3 },
          deferredStart: { origin: 'composer', reason: input.start.kind, notBefore: resolved.preview.notBefore,
            timeZone: resolved.preview.timeZone, binding: resolved.binding!, creationKey: input.idempotencyKey,
            requestDigest, status: 'pending', runIds: [] },
        });
        emitAutomationChange(project, automation.id, automation.revision);
        automationsChanged();
        return c.json({ scheduled: store.creation(input.idempotencyKey)! }, 201);
      } catch (error) { return c.json({ error: error instanceof Error ? error.message : String(error) }, 409); }
      finally { lease.release(); }
    })
    .get('/automations', async (c) => {
      const { root, automationStore } = c.get('project');
      const forge = resolveForge(await getRepoInfo(root), false, root, !isLocallyDeployed());
      // Annotated, so the two branches are ONE shape rather than a union of two: the fallback
      // literal always carries `reason`, the cached answer only sometimes does, and the route
      // type is what `contract/src/automations.ts` has to describe.
      // A cold cache (first read after boot) waits for the probe instead of answering "still being
      // checked": nothing re-reads this page when the background probe lands, so that answer
      // would lock the editor's GitHub trigger off. Only `/api/health` has a latency budget.
      const availability: ForgeAvailability = forge?.kind === 'github'
        ? forge.detectCached() ?? (await forge.detect())
        : { available: false, reason: 'No GitHub remote is configured' };
      const definitions = automationStore.list();
      const now = Date.now();
      const { latestById: logsById, statsRows } = automationStore.listLogRows(
        definitions.map(definition => definition.id), new Date(now - 8 * 86_400_000).toISOString(),
      );
      const timeZone = localTimeZone();
      // Derived, never stored (spec 2026-09-14 § Proposed Solution 4).
      const stats = automationStats({
        definitions,
        // The newest 100 per automation name the last run; the week's rows, uncapped, feed the counts.
        logs: statsRows,
        runs: c.get('project').store.listRuns(),
        now,
        timeZone,
        costMetrics: capabilities().costMetrics,
      });
      const automations = definitions.map((automation) => {
        const logs = logsById.get(automation.id) ?? [];
        const state = automationStore.state(automation.id);
        const latestLog = logs[0];
        const row = stats.rows.get(automation.id);
        const nextRunAt = automation.enabled ? (automation.kind === 'schedule' ? state?.nextRunAt : state?.nextCheckAt) : undefined;
        return {
          ...automation,
          // Spread conditionally, never `state: maybeUndefined`: the latter types the key as
          // always-present while `JSON.stringify` drops it from the wire, so the contract would
          // have to describe a key consumers never receive.
          ...(state ? { state } : {}),
          ...(latestLog ? { latestLog } : {}),
          counts: {
            matches: logs.filter((row) => row.result === 'launched' || row.result === 'duplicate').length,
            launched: logs.filter((row) => row.result === 'launched' || row.result === 'manual' || row.result === 'catch-up').length,
            duplicates: logs.filter((row) => row.result === 'duplicate').length,
            errors: logs.filter((row) => row.result === 'error' || row.result === 'rate-limited' || row.result === 'failed').length,
          },
          ...(nextRunAt ? { nextRunAt } : {}),
          ...(row?.lastRun ? { lastRun: row.lastRun } : {}),
          runs7d: row?.runs7d ?? 0,
          ...(row?.costUsd7d !== undefined ? { costUsd7d: row.costUsd7d } : {}),
          ...(row?.checks7d !== undefined ? { checks7d: row.checks7d } : {}),
        };
      });
      const nextDue = automations.map((item) => item.nextRunAt).filter(Boolean).sort()[0];
      return c.json({
        ...availability,
        scheduler: {
          // `as const` on both arms: in an object literal a conditional of two string literals
          // widens to `string`, which would erase the two states this key can hold.
          state: automations.some((item) => item.enabled) ? ('scheduled' as const) : ('idle' as const),
          ...(nextDue ? { nextDue } : {}),
        },
        timeZone,
        stats: stats.week,
        automations,
      });
    })

    // Export / import (spec 2026-11-04-automations-and-config-export-import). Registered ahead of
    // `/automations/:id` so `export` is never read as an id.
    .get('/automations/export', queryZodValidator(automationsExportQuerySchema), (c) => {
      const project = c.get('project');
      const ids = c.req.valid('query').ids?.split(',').map((id) => id.trim()).filter(Boolean);
      const file = exportAutomations(project.automationStore.list(), { ids, cezarVersion: deps.version });
      const slug = basename(project.root).replace(/[^A-Za-z0-9._-]+/g, '-') || 'project';
      return c.json(file, 200, {
        'Content-Disposition': `attachment; filename="cezar-automations-${slug}-${file.exportedAt.slice(0, 10)}.json"`,
      });
    })
    .use('/automations/import', bodyLimit({ maxSize: TRANSFER_BODY_LIMIT, onError: bodyTooLarge }))
    .use('/automations/import/*', bodyLimit({ maxSize: TRANSFER_BODY_LIMIT, onError: bodyTooLarge }))
    .post('/automations/import/preview', jsonZodValidator(automationImportPreviewInputSchema), async (c) => {
      const project = c.get('project');
      const { file, resolutions } = c.req.valid('json');
      const plan = await planAutomationImport(file, resolutions, project.automationStore.list(), {
        localHandoff: capabilities().localHandoff, checks: automationChecks(project),
      });
      return c.json({ rows: plan.rows, planDigest: plan.planDigest });
    })
    .post('/automations/import', jsonZodValidator(automationImportInputSchema), async (c) => {
      const project = c.get('project');
      const { file, resolutions, planDigest } = c.req.valid('json');
      const plan = await planAutomationImport(file, resolutions, project.automationStore.list(), {
        localHandoff: capabilities().localHandoff, checks: automationChecks(project),
      });
      if (plan.planDigest !== planDigest) return c.json({ error: 'the project changed since the preview — review again' }, 409);
      const blocked = plan.rows.find((row) => row.action !== 'skip' && row.issues.length);
      if (blocked) return c.json({ error: `"${blocked.name}" cannot be imported: ${blocked.issues[0]}` }, 409);
      let result: ReturnType<AutomationStore['importMany']>;
      try { result = project.automationStore.importMany({ creates: plan.creates, replaces: plan.replaces }); }
      catch (error) { return c.json({ error: error instanceof Error ? error.message : String(error) }, 409); }
      for (const automation of [...result.created, ...result.replaced]) emitAutomationChange(project, automation.id, automation.revision);
      if (result.created.length || result.replaced.length) automationsChanged();
      return c.json({
        created: result.created.map((automation) => automation.id),
        replaced: result.replaced.map((automation) => automation.id),
        skipped: plan.rows.filter((row) => row.action === 'skip').length,
      }, 201);
    })

    .post('/automations', jsonZodValidator(automationCreateBodySchema), async (c) => {
      const { automationStore } = c.get('project');
      const parsed = { data: c.req.valid('json') };
      const kind = parsed.data.kind ?? 'github';
      const issue = await automationInputIssue(parsed.data, kind, parsed.data.enable === true, automationChecks(c.get('project')));
      if (issue) return c.json({ error: issue }, 400);
      const { enable, ...input } = parsed.data;
      if (input.report && !managerStore.get(input.report.managerId)) return c.json({ error: `manager not found: ${input.report.managerId}` }, 400);
      if (input.prepare) {
        if (!scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
        if (enable && fromAgent(c.req.header(AGENT_HEADER))) return c.json({ error: SCRIPT_AGENT_REFUSAL }, 409);
      }
      const stepIssue = await routineStepsIssue(c.get('project').root, input.task.steps);
      if (stepIssue) return c.json({ error: stepIssue }, 400);
      // Script and command steps are approved like a script: by the user's own save, never an agent's.
      const agentCreate = fromAgent(c.req.header(AGENT_HEADER));
      if (stepScriptFiles(input.task.steps).length && !scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const needsStepApproval = agentCreate && stepsRunCommands(input.task.steps);
      if (enable && needsStepApproval) return c.json({ error: SCRIPT_AGENT_REFUSAL }, 409);
      try {
        const notMoved: ScriptNotMoved[] = [];
        const adopted = input.prepare ? await adoptScripts(c.get('project'), input.prepare, c.req.header(AGENT_HEADER), () => agentScriptFrom(c.get('project'), c.req.header(AGENT_HEADER), c.req.header(RUN_HEADER), c.req.header(RUN_TOKEN_HEADER)), false, notMoved) : undefined;
        const prepare = adopted && enable ? await approveScript(c.get('project'), adopted) : adopted;
        const stepPins = agentCreate ? undefined : pinStepScripts(input.task.steps);
        const automation = automationStore.create(
          { ...input, ...(prepare ? { prepare } : {}), ...(stepPins ? { stepPins } : {}), kind, enabled: enable === true },
          undefined,
          enable ? definition => armAutomation(automationStore, definition)
            : needsStepApproval ? definition => automationStore.setState(definition.id, state => ({
              ...state, scriptChange: { path: 'steps', at: new Date().toISOString() },
            })) : undefined,
        );
        emitAutomationChange(c.get('project'), automation.id, automation.revision);
        automationsChanged();
        track('automation_created', { label: automationLabel(automation) }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
        return automationWriteReply(c, automation, 201, notMoved);
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
      }
    })

    .get('/automations/:id', (c) => {
      const { automationStore } = c.get('project');
      const automation = automationStore.get(c.req.param('id'));
      if (!automation) return c.json({ error: 'not found' }, 404);
      const state = automationStore.state(automation.id);
      const latestLog = automationStore.logs({ automationId: automation.id, limit: 1 })[0];
      return c.json({
        automation,
        ...(state ? { state } : {}),
        ...(latestLog ? { latestLog } : {}),
      });
    })

    .put('/automations/:id', jsonZodValidator(automationUpdateBodySchema), async (c) => {
      const { automationStore } = c.get('project');
      const parsed = { data: c.req.valid('json') };
      const current = automationStore.get(c.req.param('id'));
      if (!current) return c.json({ error: 'not found' }, 404);
      // The stored kind unless the body names one; a switch is refused — receipts and cursors
      // are kind-specific, and a silent swap would orphan them (spec 2026-09-14 § Edge cases).
      if (current.deferredStart) {
        const lease = automationStore.acquireLease();
        if (!lease) return c.json({ error: 'The scheduled task is being launched. Refresh its status.' }, 409);
        try {
          const fresh = automationStore.get(current.id);
          if (!fresh?.deferredStart || fresh.revision !== parsed.data.expectedRevision || fresh.deferredStart.runIds.length) return c.json({ error: 'The task changed or its launch was already claimed.' }, 409);
          const timingIssue = automationKindIssue(parsed.data, 'schedule');
          if (timingIssue) return c.json({ error: timingIssue }, 400);
          const schedules = schedulesOf(parsed.data);
          const schedule = schedules[0];
          if (digest(parsed.data.task) !== digest(fresh.task) || parsed.data.name !== fresh.name || parsed.data.kind !== 'schedule' || schedules.length !== 1 || schedule?.type !== 'once') return c.json({ error: 'Cancel and submit a new task to change its prompt or settings.' }, 409);
          await validateDeferredBinding(c.get('project').root, fresh);
          const { prompt, ...fields } = fresh.task;
          const resolved = await previewDeferredStart(c.get('project').root, { task: { ...fields, task: prompt }, start: { kind: 'at', date: schedule.date ?? '', hour: schedule.hour ?? 0, minute: schedule.minute ?? 0 } }, true);
          if (!resolved.preview.available) return c.json({ error: resolved.preview.message }, 400);
          if (!resolved.schedule) return c.json({ error: 'The scheduled time could not be resolved.' }, 400);
          const automation = automationStore.update(fresh.id, fresh.revision, { ...fresh, schedule: resolved.schedule, schedules: undefined, enabled: true,
            deferredStart: { ...fresh.deferredStart, reason: 'at', notBefore: resolved.preview.notBefore, timeZone: resolved.preview.timeZone, status: 'pending', failureKind: undefined, error: undefined, holdUntil: undefined, manualRequested: undefined } });
          emitAutomationChange(c.get('project'), automation.id, automation.revision);
          automationsChanged();
          return automationWriteReply(c, automation, 200);
        } catch (error) { return c.json({ error: error instanceof Error ? error.message : String(error) }, 409); }
        finally { lease.release(); }
      }
      const kind = parsed.data.kind ?? current.kind;
      if (kind !== current.kind) return c.json({ error: 'change the kind by creating a new automation' }, 409);
      const kindIssue = automationKindIssue(parsed.data, kind);
      if (kindIssue) return c.json({ error: kindIssue }, 400);
      if (kind === 'tracker') {
        const issue = await trackerTriggerIssue(c.get('project'), parsed.data.trackerTrigger);
        if (issue) return c.json({ error: issue }, 400);
      }
      const passedIssue = oncePassedIssue(schedulesOf(parsed.data)[0], parsed.data.enabled === true, Date.now(), scheduleZoneOf(parsed.data, localTimeZone()));
      if (passedIssue) return c.json({ error: passedIssue }, 400);
      const prepareProblem = prepareIssue(parsed.data, kind);
      if (prepareProblem) return c.json({ error: prepareProblem }, 400);
      const promptIssue = validateAutomationPrompt(parsed.data.task.prompt, kind, { prepare: Boolean(parsed.data.prepare) });
      if (promptIssue) return c.json({ error: promptIssue }, 400);
      const accountIssue = await automationAccountIssue(c.get('project').root, parsed.data.task);
      if (accountIssue) return c.json({ error: accountIssue }, 400);
      const stepIssue = await routineStepsIssue(c.get('project').root, parsed.data.task.steps);
      if (stepIssue) return c.json({ error: stepIssue }, 400);
      const { expectedRevision, startFromNow, ...sent } = parsed.data;
      // A routine across projects keeps its per-item tasks through an editor that does not know them (spec 2026-12-16).
      const fanOut = current.prepare?.fanOut;
      const kept = sent.prepare && fanOut && sent.prepare.fanOut === undefined
        ? { ...sent, prepare: { ...sent.prepare, fanOut, output: 'json' as const, ...(current.prepare?.maxItemsPerRound ? { maxItemsPerRound: current.prepare.maxItemsPerRound } : {}) } }
        : sent;
      // Prepare scripts (spec 2026-12-15-automation-prepare-scripts § Safety): only the local cockpit
      // writes one; enabling or changing an enabled one approves it as it is now, pinning its files.
      // Judged on what was SENT: moving a script into the store is never a change or an approval.
      const prepareChanged = canonicalJson(kept.prepare ?? null) !== canonicalJson(current.prepare ? withoutPins(current.prepare) : null);
      let body = kept;
      const notMoved: ScriptNotMoved[] = [];
      if (kept.prepare && prepareChanged && scriptWritesAllowed()) {
        try { body = { ...kept, prepare: await adoptScripts(c.get('project'), kept.prepare, c.req.header(AGENT_HEADER), () => agentScriptFrom(c.get('project'), c.req.header(AGENT_HEADER), c.req.header(RUN_HEADER), c.req.header(RUN_TOKEN_HEADER)), false, notMoved) }; }
        catch (error) { return c.json({ error: error instanceof Error ? error.message : String(error) }, 400); }
      }
      if (prepareChanged && !scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      const agent = fromAgent(c.req.header(AGENT_HEADER));
      const enabling = body.enabled === true && !current.enabled;
      if (body.prepare && enabling && agent) return c.json({ error: SCRIPT_AGENT_REFUSAL }, 409);
      if (body.prepare && enabling && !scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      // Script and command steps follow the same rule: an agent's change waits for the user's approval.
      const stepsChanged = stepsRunKey(body.task.steps) !== stepsRunKey(current.task.steps);
      const nextStepFiles = new Set(stepScriptFiles(body.task.steps).map(path => STORE_PIN_PREFIX + path));
      if ((stepsChanged || enabling) && nextStepFiles.size && !scriptWritesAllowed()) return c.json({ error: SCRIPT_REMOTE_REFUSAL }, 409);
      if (agent && enabling && !stepsChanged && stepsRunCommands(body.task.steps) && automationStore.state(current.id)?.scriptChange) return c.json({ error: SCRIPT_AGENT_REFUSAL }, 409);
      const stepsChangedByAgent = agent && stepsChanged && stepsRunCommands(body.task.steps);
      // An agent changing an enabled script pauses it: the new script waits for the user's approval.
      const pausedByAgent = (Boolean(body.prepare) && agent && prepareChanged && body.enabled === true) || (stepsChangedByAgent && body.enabled === true);
      const enabledAfter = pausedByAgent ? false : body.enabled ?? false;
      const approving = Boolean(body.prepare) && enabledAfter && (enabling || prepareChanged);
      try {
        // `runsIn` is server-owned (the repo list sets it): an edit keeps it.
        const edited = body.prepare && current.prepare?.runsIn ? { ...body.prepare, runsIn: current.prepare.runsIn } : body.prepare;
        const prepare = !edited ? undefined
          : approving ? await approveScriptAcross(c.get('project'), edited, current.projects)
            : !prepareChanged && current.prepare?.pins ? { ...edited, pins: current.prepare.pins, ...(current.prepare.pinsByProject ? { pinsByProject: current.prepare.pinsByProject } : {}) }
              : edited;
        const retainedStepPins = current.stepPins?.filter(pin => nextStepFiles.has(pin.path));
        const stepPins = agent || !(stepsChanged || enabling)
          ? retainedStepPins
          : pinStepScripts(body.task.steps, enabling ? undefined : current);
        const input = { ...body, prepare, stepPins, enabled: enabledAfter };
        // Match the scanner's checkpoint identity: association and effective event selection.
        // Prompt and eligibility-filter edits keep progress so events since the last poll survive.
        const trackerScanIdentity = (trigger: AutomationEditableBody['trackerTrigger']) => JSON.stringify([
          trigger?.association,
          trigger?.events.length === 1 ? trigger.events[0] : undefined,
        ]);
        const trackerSourceChanged = kind === 'tracker'
          && trackerScanIdentity(current.trackerTrigger) !== trackerScanIdentity(input.trackerTrigger);
        // Confirming a pre-mediation definition's access resumes its checkpoint, unless it sat in
        // review past its lookback: then, like rebaselineIdleAutomations, the backlog is dropped.
        const lastSuccess = Date.parse(automationStore.state(current.id)?.lastSuccessAt ?? '');
        const staleMigration = kind === 'tracker' && !current.trackerTrigger?.access && Boolean(input.trackerTrigger?.access)
          && !(Date.now() - lastSuccess <= (current.filters?.lookbackDays ?? 7) * 86_400_000);
        const automation = automationStore.update(
          c.req.param('id'), expectedRevision,
          { ...input, kind, enabled: input.enabled },
          definition => {
            if (approving || prepareChanged) clearScriptChange(automationStore, definition.id);
            // The user's own save approves the steps; an agent's change waits for that approval.
            if (stepsChangedByAgent) automationStore.setState(definition.id, state => ({ ...state, scriptChange: { path: 'steps', at: new Date().toISOString() } }));
            // Your own enable re-pins every step script, as `/enable` does, so it approves the hold too.
            else if (!agent && !definition.prepare && ((stepsChanged && !changedStepPin(definition)) || (enabling && definition.enabled))) clearScriptChange(automationStore, definition.id);
            // "Start from now" (spec 2026-12-16 § 5) on every path that turns a routine across projects on.
            if (definition.prepare?.fanOut && definition.enabled && !current.enabled && startFromNow !== false) automationStore.setState(definition.id, state => ({ ...state, itemsBaseline: 'pending' }));
            // Publish the new baseline and definition under the same mutation lease.
            if (kind === 'tracker' && definition.enabled && (!current.enabled || trackerSourceChanged || staleMigration)) armAutomation(automationStore, definition);
            else if (trackerSourceChanged) {
              // A paused definition still needs a compatible read-only preview. Clear source-bound
              // progress without arming a timer; Enable will establish its own current-time baseline.
              automationStore.setState(definition.id, state => ({
                ...state, revision: definition.revision, baselineAt: undefined, checkpoint: undefined,
                cursor: undefined, nextCheckAt: undefined, backoffUntil: undefined, consecutiveFailures: 0,
              }));
            }
          },
        );
        // A poll's `nextCheckAt` was computed from the old interval; a shorter one takes effect
        // now, not after the old wait (#1736). An active failure backoff is left alone.
        if (kind !== 'schedule' && automation.enabled && current.enabled) {
          const now = Date.now();
          const soonest = now + (automation.intervalSeconds ?? 300) * 1_000;
          const pullIn = (state: AutomationRuntimeState | undefined) => !!state?.nextCheckAt
            && Date.parse(state.nextCheckAt) > soonest
            && !(state.backoffUntil && Date.parse(state.backoffUntil) > now);
          if (pullIn(automationStore.state(automation.id))) {
            automationStore.setState(automation.id, (latest) => pullIn(latest) ? { ...latest, nextCheckAt: new Date(soonest).toISOString() } : latest);
          }
        }
        if (kind !== 'tracker' && automation.enabled && !current.enabled) armAutomation(automationStore, automation);
        if (!samePrepareRun(current, automation)) prepareLifecycle.abort(automationStore.dataDir, automation.id);
        if (pausedByAgent) automationStore.appendLog({ automationId: automation.id, revision: automation.revision, result: 'skipped', reason: stepsChangedByAgent && !prepareChanged ? 'Paused: an agent changed a step\'s script or command. Review it and enable it again in the cockpit.' : 'Paused: an agent changed the script. Review it and enable it again in the cockpit.' });
        if (automation.enabled !== current.enabled) {
          track('automation_toggled', { label: automation.enabled ? 'enabled' : 'paused' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
        }
        emitAutomationChange(c.get('project'), automation.id, automation.revision);
        automationsChanged();
        return automationWriteReply(c, automation, 200, notMoved);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return c.json({ error: message }, message.includes('conflict') ? 409 : 400);
      }
    })

    // The manager link alone: no revision bump, no re-baseline (spec 2026-10-31-managers § Automation reports).
    .put('/automations/:id/report', jsonZodValidator(setAutomationReportInputSchema), (c) => {
      const project = c.get('project');
      const { report } = c.req.valid('json');
      if (!project.automationStore.get(c.req.param('id'))) return c.json({ error: 'not found' }, 404);
      if (report && !managerStore.get(report.managerId)) return c.json({ error: `manager not found: ${report.managerId}` }, 400);
      let automation: AutomationDefinition;
      try { automation = project.automationStore.setReport(c.req.param('id'), report ?? undefined); }
      catch (error) { return c.json({ error: error instanceof Error ? error.message : String(error) }, 409); }
      emitAutomationChange(project, automation.id, automation.revision);
      automationsChanged();
      return automationWriteReply(c, automation, 200);
    })

    .delete('/automations/:id', queryZodValidator(deferredMutationQuerySchema), (c) => {
      const conflict = (error: string, runIds?: string[]) => c.json({ error, ...(runIds ? { runIds } : {}) }, 409);
      const id = c.req.param('id');
      const store = c.get('project').automationStore;
      const current = store.get(id);
      if (current?.deferredStart) {
        const lease = store.acquireLease();
        if (!lease) return conflict('Launch is in progress. Refresh before cancelling.');
        try {
          const fresh = store.get(id);
          if (!fresh?.deferredStart) {
            const creation = store.creationFor(id);
            return creation?.outcome === 'launched'
              ? conflict('This scheduled task already started.', creation.runIds)
              : conflict('The task changed or its launch was already claimed.');
          }
          if (fresh.revision !== c.req.valid('query').expectedRevision) return conflict('The task changed or its launch was already claimed.');
          const claimed = fresh.deferredStart.runIds;
          // An uncertain launch may be dismissed; the ledger keeps whichever recorded runs exist.
          if (claimed.length && !(fresh.deferredStart.status === 'failed' && fresh.deferredStart.failureKind === 'ambiguous')) return conflict('The task changed or its launch was already claimed.');
          const existing = new Set(c.get('project').store.listPersistedRuns().filter(r => r.automationTrigger?.automationId === id).map(r => r.id));
          store.finishDeferred(id, 'cancelled', claimed.filter(runId => existing.has(runId)));
          emitAutomationChange(c.get('project'), id, fresh.revision, true);
          automationsChanged();
          return c.body(null, 204);
        } catch (error) { return conflict(error instanceof Error ? error.message : String(error)); }
        finally { lease.release(); }
      }
      const creation = !current ? store.creationFor(id) : undefined;
      if (creation?.outcome === 'launched') return conflict('This scheduled task already started.', creation.runIds);
      if (!current || !store.delete(id)) return c.json({ error: 'not found' }, 404);
      new AutomationConversionStore(store.dataDir).deleteForAutomation(id);
      prepareLifecycle.abort(store.dataDir, id);
      emitAutomationChange(c.get('project'), id, current.revision, true);
      automationsChanged();
      track('automation_deleted', { label: automationLabel(current) }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.body(null, 204);
    })

    .post('/automations/:id/enable', jsonZodValidator(automationEnableInputSchema, { absent: {}, malformed: null }), async (c) => {
      const wasEnabled = c.get('project').automationStore.get(c.req.param('id'))?.enabled;
      const result = await enableAutomation(c.get('project'), c.req.param('id'), {
        ...c.req.valid('json'), agent: fromAgent(c.req.header(AGENT_HEADER)),
      });
      if ('error' in result) return c.json({ error: result.error }, result.status);
      if (wasEnabled === false) track('automation_toggled', { label: 'enabled' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return automationWriteReply(c, result.automation, 200);
    })

    .post('/automations/:id/pause', (c) => {
      const wasEnabled = c.get('project').automationStore.get(c.req.param('id'))?.enabled;
      const result = pauseAutomation(c.get('project'), c.req.param('id'));
      if ('error' in result) return c.json({ error: result.error }, result.status);
      if (wasEnabled === true) track('automation_toggled', { label: 'paused' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return automationWriteReply(c, result.automation, 200);
    })

    // What a pause leaves running (#1980): the queued and active tasks of its trees.
    .get('/automations/:id/work', (c) => {
      const project = c.get('project');
      if (!project.automationStore.get(c.req.param('id'))) return c.json({ error: 'not found' }, 404);
      return c.json(automationWork(project.store.listRuns(), c.req.param('id')));
    })

    // The explicit control for that pending work: cancel is durable, so a restart cannot revive it.
    // A queued parent with running children is kept — cancelling it would stop them too.
    .post('/automations/:id/cancel-queued', (c) => {
      const project = c.get('project');
      if (!project.automationStore.get(c.req.param('id'))) return c.json({ error: 'not found' }, 404);
      const { cancel, keep } = queuedToCancel(project.store.listRuns(), c.req.param('id'));
      const cancelled: string[] = [];
      for (const id of cancel) (project.manager.cancel(id) ? cancelled : keep).push(id);
      return c.json({ cancelled, kept: keep });
    })

    // The body is validated as MIDDLEWARE, which is what puts it in the route type — and moves
    // the 400 ahead of this route's 404: `POST /automations/<unknown>/check` with a malformed
    // body now answers 400 rather than 404. Nothing else about either answer changed.
    .post('/automations/:id/check', jsonZodValidator(() => automationCheckRequestSchema), async (c) => {
      const project = c.get('project');
      const store = project.automationStore;
      const automation = store.get(c.req.param('id'));
      if (!automation) return c.json({ error: 'not found' }, 404);
      if (!isGithubAutomation(automation) && !isTrackerAutomation(automation)) return c.json({ error: 'Choose an event to preview, or use run for a schedule' }, 409);
      const parsed = { data: c.req.valid('json') };
      if (parsed.data.mode === 'execute' && automationScriptNeedsApproval(automation, store)) return c.json({ error: SCRIPT_APPROVAL_REQUIRED }, 409);
      // `string`, not `randomUUID`'s template-literal type: the wire carries an opaque id, and
      // leaking `${string}-${string}-…` into the route type would make the contract describe the
      // generator rather than the answer.
      const id: string = randomUUID();
      const check: ManualCheck = { id, automationId: automation.id, mode: parsed.data.mode, status: 'queued', createdAt: new Date().toISOString() };
      if (manualChecks.size >= 200) manualChecks.delete(manualChecks.keys().next().value!);
      manualChecks.set(id, check);
      void (async () => {
        check.status = 'running';
        try {
          if (isTrackerAutomation(automation)) {
            const scheduler = new ProjectTrackerAutomationScheduler({ projectId: project.id, store, timeZone: localTimeZone(),
              tracker: { getDriver: () => trackers.driver(project.root, project.dataDir), poller: new TrackerPoller() },
              launchTracker: (definition, candidate, receiptId) => launchTrackerAutomationRun({ root: project.root, manager: project.manager, store: project.store, definition, candidate, receiptId, dispatchEnabled: capabilities().dispatch, resolveAgent: resolveAutomationAgent(project) }),
              onChange: (id, revision) => emitAutomationChange(project, id, revision),
            });
            const result = await scheduler.check(automation, parsed.data.mode);
            Object.assign(check, { status: 'complete', completedAt: new Date().toISOString(), matches: result.candidates.length, truncated: result.truncated });
            return;
          }
          const refusal = githubOverrideRefusal(forgeSettingOf(project.root));
          if (refusal) throw new Error(refusal);
          const remote = parseRemote((await getRepoInfo(project.root))?.remote ?? '');
          const host = remote && githubHostFor(project.root, remote.host);
          if (!remote || !host) throw new Error('No GitHub remote is configured');
          const scheduler = new ProjectAutomationScheduler({
            projectId: project.id,
            timeZone: localTimeZone(),
            store,
            github: {
              owner: remote.owner, repo: remote.repo, poller: new GithubPoller({ host }),
              onPullRequestClosed: (number, state) => reportPrClosed(project.root, number, state, { verify: true }),
              onPullRequestObserved: ({ url, timestamp }) => reportPrObservation(project.root, url, { at: timestamp }),
            },
            launch: parsed.data.mode === 'execute'
              ? (definition, candidate, receiptId) => launchAutomationRun({ root: project.root, manager: project.manager, store: project.store, definition, candidate, receiptId, dispatchEnabled: capabilities().dispatch, resolveAgent: resolveAutomationAgent(project) })
              : undefined,
            onChange: (automationId, revision) => emitAutomationChange(project, automationId, revision),
          });
          const result = await scheduler.check(automation, parsed.data.mode);
          Object.assign(check, { status: 'complete', completedAt: new Date().toISOString(), matches: result.candidates.length, truncated: result.truncated });
        } catch (error) {
          Object.assign(check, { status: 'error', completedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) });
        }
      })();
      return c.json({ checkId: id }, 202);
    })

    // A scheduled automation fired NOW, by hand (spec 2026-09-14 Q10): paused or not, the
    // definition's `enabled` and `nextRunAt` are untouched — this is a launch, not an arm.
    .post('/automations/:id/run', queryZodValidator(deferredMutationQuerySchema), async (c) => {
      const project = c.get('project');
      const store = project.automationStore;
      const automation = store.get(c.req.param('id'));
      if (!automation) return c.json({ error: 'not found' }, 404);
      if (automation.deferredStart && automation.revision !== c.req.valid('query').expectedRevision) return c.json({ error: 'The task changed. Refresh before running it.' }, 409);
      if (!isScheduleAutomation(automation)) return c.json({ error: 'a GitHub automation is run through check with mode execute' }, 409);
      if (automationScriptNeedsApproval(automation, store)) return c.json({ error: SCRIPT_APPROVAL_REQUIRED }, 409);
      const runner = new ScheduleRunner(scheduleHandle(project));
      const outcome = await runner.runNow(automation);
      if (outcome.result === 'already-running') return c.json({ error: outcome.reason }, 409);
      if (outcome.result === 'preparing') {
        // The script runs on; its log row (and the task, if it starts one) arrive by event.
        void outcome.done.then(() => automationsChanged());
        automationsChanged();
        return c.json({ preparing: true as const }, 202);
      }
      if (outcome.result === 'lease-held') return c.json({ error: 'automation polling lease is held by another process' }, 409);
      if (outcome.result === 'duplicate') return c.json({ error: 'this instant was already launched' }, 409);
      if (!('runId' in outcome)) {
        automationsChanged();
        return c.json({ error: automation.deferredStart
          ? store.get(automation.id)?.deferredStart?.error ?? 'The task could not start. Refresh its details in Tasks.'
          : launchFailedMessage(outcome) }, 409);
      }
      automationsChanged();
      return c.json({ runId: outcome.runId }, 202);
    })

    .get('/automation-log', queryZodValidator(automationLogQuerySchema), (c) => {
      const project = c.get('project');
      const store = project.automationStore;
      const records = store.logs(c.req.valid('query'));
      const candidates = new Set(records.flatMap(row =>
        !row.runId && row.receiptId && (row.result === 'skipped' || row.result === 'failed') ? [row.receiptId] : []));
      let retryableReceiptIds: string[] | undefined;
      if (candidates.size) {
        try {
          const definitions = new Map(store.list().map(definition => [definition.id, definition]));
          const approvalRequired = new Map<string, boolean>();
          retryableReceiptIds = [...store.latestReceipts().values()].flatMap(receipt => {
            if (receipt.status !== 'launch-error' || receipt.runId || !candidates.has(receipt.receiptId)) return [];
            const definition = definitions.get(receipt.automationId);
            if (!definition || definition.deferredStart) return [];
            if (definition.prepare && !approvalRequired.has(definition.id)) {
              approvalRequired.set(definition.id, scriptNeedsApproval(definition.prepare, store.state(definition.id)?.scriptChange));
            }
            return approvalRequired.get(definition.id) ? [] : [receipt.receiptId];
          });
        } catch { retryableReceiptIds = []; /* Unreadable receipts must not hide the log. */ }
      }
      return c.json({ records, runs: logRunsOf(project.store, records), ...(retryableReceiptIds ? { retryableReceiptIds } : {}) });
    })

    .post('/automation-log/:receiptId/retry', async (c) => {
      const project = c.get('project');
      const store = project.automationStore;
      await learnProjectRoots();
      try { reconcileAutomationReceipts(store, project.store, { strict: true, projectId: project.id, itemRuns: itemRunsOf }); }
      catch { return c.json({ error: 'Cannot safely reconcile automation receipts; try again.' }, 409); }
      const receipt = [...store.latestReceipts().values()].find((row) => row.receiptId === c.req.param('receiptId'));
      if (!receipt) return c.json({ error: 'not found' }, 404);
      if (receipt.status !== 'launch-error' || receipt.runId) return c.json({ error: 'receipt is not retryable' }, 409);
      const definition = store.get(receipt.automationId);
      if (!definition) return c.json({ error: 'automation not found' }, 404);
      if (definition.deferredStart) return c.json({ error: 'Use Retry in Tasks with the current revision.' }, 409);
      if (automationScriptNeedsApproval(definition, store)) return c.json({ error: SCRIPT_APPROVAL_REQUIRED }, 409);
      // A schedule receipt retries as a by-hand launch of the same occurrence, under the same
      // receipt (spec 2026-09-14 § API).
      if (isScheduleAutomation(definition)) {
        const outcome = await new ScheduleRunner(scheduleHandle(project)).retry(definition, receipt);
        if (outcome.result === 'already-running') return c.json({ error: outcome.reason }, 409);
        if (outcome.result === 'lease-held') return c.json({ error: 'automation polling lease is held by another process' }, 409);
        if (outcome.result === 'preparing') {
          void outcome.done.then(() => automationsChanged());
          return c.json({ receiptId: receipt.receiptId, preparing: true as const }, 202);
        }
        if (!('runId' in outcome)) return c.json({ error: launchFailedMessage(outcome) }, 409);
        return c.json({ receiptId: receipt.receiptId, runId: outcome.runId }, 202);
      }
      if (isTrackerAutomation(definition)) {
        const candidate = receipt.trackerCandidate;
        if (!candidate?.association || !candidate.event || !candidate.issueId || !candidate.change) return c.json({ error: 'Receipt predates event context and cannot be retried safely' }, 409);
        if (receipt.revision !== definition.revision) return c.json({ error: 'Automation changed since this event; retry is no longer safe' }, 409);
        const issue = await trackerTriggerIssue(project, definition.trackerTrigger);
        if (issue) return c.json({ error: issue }, 409);
        const lease = store.acquireLease();
        if (!lease) return c.json({ error: 'automation polling lease is held by another process' }, 409);
        const mutation = store.acquireMutationLease();
        if (!mutation) { lease.release(); return c.json({ error: 'automation mutation conflict' }, 409); }
        try {
          if (store.get(definition.id)?.revision !== definition.revision) return c.json({ error: 'automation revision conflict' }, 409);
          try { reconcileAutomationReceipts(store, project.store, { strict: true, projectId: project.id, itemRuns: itemRunsOf }); }
          catch { return c.json({ error: 'Cannot safely reconcile automation receipts; try again.' }, 409); }
          if (!store.reserveRetry(receipt.receiptId)) return c.json({ error: 'receipt is not retryable' }, 409);
          const launched = await launchTrackerAutomationRun({ root: project.root, manager: project.manager, store: project.store, definition,
            candidate: { ...candidate, association: candidate.association, event: candidate.event, issueId: candidate.issueId, change: candidate.change }, receiptId: receipt.receiptId, dispatchEnabled: capabilities().dispatch, resolveAgent: resolveAutomationAgent(project) });
          store.appendReceipt({ ...receipt, status: 'launched', runId: launched.runId, updatedAt: new Date().toISOString() });
          return c.json({ receiptId: receipt.receiptId, runId: launched.runId }, 202);
        } catch (error) {
          store.appendReceipt({ ...receipt, status: 'launch-error', error: error instanceof Error ? error.message : String(error), updatedAt: new Date().toISOString() });
          return c.json({ error: 'Tracker launch failed; see the execution log' }, 409);
        } finally { mutation.release(); lease.release(); }
      }
      if (!isGithubAutomation(definition)) return c.json({ error: 'automation kind cannot be retried' }, 409);
      if (!receipt.candidate) return c.json({ error: 'receipt predates retry context and cannot be retried safely' }, 409);
      const lease = store.acquireLease();
      if (!lease) return c.json({ error: 'automation polling lease is held by another process' }, 409);
      const mutation = store.acquireMutationLease();
      if (!mutation) { lease.release(); return c.json({ error: 'automation mutation conflict' }, 409); }
      try { reconcileAutomationReceipts(store, project.store, { strict: true, projectId: project.id, itemRuns: itemRunsOf }); }
      catch {
        mutation.release();
        lease.release();
        return c.json({ error: 'Cannot safely reconcile automation receipts; try again.' }, 409);
      }
      const reserved = store.reserveRetry(receipt.receiptId);
      if (!reserved) { mutation.release(); lease.release(); return c.json({ error: 'receipt is not retryable' }, 409); }
      try {
        const launched = await launchAutomationRun({ root: project.root, manager: project.manager, store: project.store, definition, candidate: receipt.candidate, receiptId: receipt.receiptId, dispatchEnabled: capabilities().dispatch, resolveAgent: resolveAutomationAgent(project) });
        store.appendReceipt({ ...reserved, status: 'launched', runId: launched.runId, updatedAt: new Date().toISOString() });
        emitAutomationChange(project, definition.id, definition.revision);
        return c.json({ receiptId: receipt.receiptId, runId: launched.runId }, 202);
      } catch (error) {
        // A `pr-head` retry whose PR has since closed (or turned out a fork) is handled, not
        // broken: a terminal `skipped` receipt, so Retry stops being offered for it.
        const skipped = error instanceof AutomationLaunchOutcome && error.result === 'skipped';
        store.appendReceipt({
          ...reserved,
          status: skipped ? 'skipped' : 'launch-error',
          ...(skipped ? {} : { error: (error instanceof Error ? error.message : String(error)).slice(0, 2_000) }),
          updatedAt: new Date().toISOString(),
        });
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 409);
      } finally {
        mutation.release();
        lease.release();
      }
    });

  // ---- chained family: manual automation checks (workspace-level) ----
  // Workspace-level because the handler reads no project: a check lives in the server-memory map
  // above, keyed by an unguessable id that the project-scoped POST hands back. Mounting it under
  // `/api/v1/p/:projectId` too would be a second spelling of a lookup that consults no project.
  const automationChecksRoutes = new Hono()
    .use('/automation-checks/*', requireAutomations)
    .use('/workspace/automation-templates', requireAutomations)
    // The editor's "From your other projects" palette (spec 2026-09-14 Q7): every OTHER
    // registered project's definitions, read-only, from their own stores. Workspace-level
    // because it reads the registry, not the calling project.
    .get('/workspace/automation-templates', queryZodValidator(z.object({ exclude: z.string().optional() })), async (c) => {
      const exclude = c.req.valid('query').exclude;
      // The registry, not the calling project; an unreadable workspace answers an empty palette.
      const projects = await listProjects().catch(() => []);
      return c.json({ templates: automationTemplatesOf(projects, exclude) });
    })
    .get('/automation-checks/:checkId', (c) => {
      const check = manualChecks.get(c.req.param('checkId'));
      return check ? c.json(check) : c.json({ error: 'not found' }, 404);
    });

  /**
   * The dispatch gate (spec `.ai/specs/2026-09-10-dispatch.md`) — the automations gate, one flag
   * over: with `CEZ_DISPATCH=0`, both routes answer 409 before touching the manager.
   *
   * Middleware on EXPLICIT paths, never `use('*')`, for the reason `requireAutomations` spells
   * out above: this family is mounted with `.route('/', …)` alongside a dozen unrelated sub-apps,
   * and `route()` re-registers a sub-app's middleware under the mount prefix.
   */
  const requireDispatch = async (c: Context, next: Next) => {
    if (!capabilities().dispatch) return c.json({ error: DISPATCH_OFF }, 409);
    await next();
  };

  // ---- chained family: dispatch (project-scoped) ----
  // A task dispatching other tasks (spec 2026-09-10-dispatch). Both routes are what the `cez task`
  // CLI calls from inside a running agent, with CEZ_API_URL / CEZ_PROJECT_ID / CEZ_TASK_ID from
  // its environment; nothing stops a human or a script from calling them too.
  const dispatchRoutes = new Hono<ProjectApiEnv>()
    .use('/runs/:id/dispatch', requireDispatch)
    .use('/runs/:id/report', requireDispatch)
    .use('/runs/:id/notify', requireDispatch)

    /** Create ONE child of run `:id`. Refusals (cap, budget, settled parent) are 409 with the
     *  reason — the same text the parent's transcript notes. */
    .post('/runs/:id/dispatch', jsonZodValidator(dispatchInputSchema), async (c) => {
      const { manager, store, automationStore } = c.get('project');
      const parentId = c.req.param('id');
      const input = c.req.valid('json');
      const publication = store.publicationForRun(parentId);
      const publish = (value: string) => publication?.redactText(value) ?? value;
      const credentialRefusal = dispatchCredentialRefusal(input, publication);
      if (credentialRefusal) return c.json({ error: credentialRefusal }, 409);

      // An explicit account is checked like POST /runs checks one (#1497): unknown = refusal.
      if (input.account !== undefined) {
        const parent = store.getRun(parentId);
        const root = parent && store.getRun(parent.dispatch?.rootRunId ?? parent.id);
        const runner = input.runner ?? root?.dispatch?.intent?.runner ?? parent?.runner ?? 'claude';
        const account = await resolveWorkspaceProfile(runner, input.account);
        if ('error' in account) return c.json({ error: `dispatch refused — ${account.error}` }, 409);
      }
      let tags: RunTag[] = [];
      if (input.tags && input.tags.length > 0) {
        if (!store.getRun(parentId)) return c.json({ error: `no such run: ${parentId}` }, 409);
        const refused = manager.dispatchAuthorizationRefusal(parentId);
        if (refused) return c.json({ error: refused }, 409);
        try {
          tags = (await resolveTagRefs(input.tags, c.get('project').root, undefined, (resolved) => {
            const refusal = dispatchCredentialRefusal({ tags: resolved }, publication);
            if (refusal) throw new TaskTagError(409, refusal);
          })).tags;
        } catch (error) {
          return taskTagError(c, error, publish);
        }
      }
      const outcome = manager.dispatch(parentId, input, {
        automationPaused: (id) => pauseHoldsDispatch(automationStore.get(id)),
        ...(tags.length > 0 ? { tags } : {}),
      });
      if ('refused' in outcome) return c.json({ error: outcome.refused }, 409);
      return c.json(outcome, 201);
    })

    /** Record run `:id`'s own report. 404 when the run is not in a dispatch tree. */
    .post('/runs/:id/report', jsonZodValidator(dispatchReportSchema), (c) => {
      const { manager } = c.get('project');
      const recorded = manager.recordReport(c.req.param('id'), c.req.valid('json'));
      if (!recorded) return c.json({ error: 'run is not accepting a dispatch report' }, 404);
      return c.json({ ok: true as const });
    })

    /** Run `:id`, still running, wakes the manager that follows it (`cez task notify`). 404 for an unknown run. */
    .post('/runs/:id/notify', jsonZodValidator(taskNotifyInputSchema), (c) => {
      const { store } = c.get('project');
      if (!store.notifyManager(c.req.param('id'), c.req.valid('json'))) return c.json({ error: 'no such run' }, 404);
      return c.json({ ok: true as const });
    });

  // ---- runs ----------------------------------------------------------------

  // Additive `usage` field (#348): the latest CPU/RSS/proc-count sample of the
  // run's live process tree — absent for finished runs and when `ps` yields
  // nothing. The stored record itself is never touched.
  const withUsage = (run: RunRecord): ReturnType<typeof publicRunRecord> & { usage?: ReturnType<typeof currentUsage> } => {
    const usage = currentUsage(run.id);
    const record = publicRunRecord(run);
    return usage ? { ...record, usage } : record;
  };

  // The inbox half of a composer launch (#374). Since the cockpit's "▶ Run"
  // prefills `/new` instead of calling POST /api/todos/:id/start (never launch
  // blind — #355), the todo id rides along on the composer's POST /api/runs and
  // lands here: `markStarted` writes `startedTaskId`, so the entry leaves the
  // inbox (`visibleTodos()`) and stays in todos.json as the audit trail, and a
  // second launch of the same entry no longer double-starts it.
  //
  // Deliberately best-effort: bookkeeping must never cost the user their task,
  // so an unknown, stale or already-started id (markStarted → false) and any I/O
  // failure only log. The run has already been created by the time we get here.
  const noteTodoStarted = async (dataDir: string, todoId: string, taskId: string): Promise<void> => {
    try {
      if (!(await markStarted(dataDir, todoId, taskId))) {
        console.warn(`[cezar] inbox entry ${todoId} not marked started (unknown or already started)`);
      }
    } catch (err) {
      console.warn(`[cezar] could not mark inbox entry ${todoId} started: ${String(err)}`);
    }
  };

  /** Both artifact-file routes: `name` is a listed name, flat or `<folder>/<file>`. */
  const serveArtifact = async (c: Context<ProjectApiEnv>, id: string, name: string, v: string | undefined, picker?: '1', parent?: string, focus?: string) => {
    const { dataDir, store } = c.get('project');
    if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
    const runDir = artifactsDir(dataDir, id);
    const dir = v === undefined ? runDir : await existingVersionDir(runDir, Number(v));
    if (!dir) return c.json({ error: 'artifact not found' }, 404);
    const artifact = await findArtifact(dir, name);
    const stream = artifact ? await openArtifact(dir, name) : null;
    if (!artifact || !stream) return c.json({ error: 'artifact not found' }, 404);
    // `?picker=1`: the Assets view's element picker, appended to HTML only; headers unchanged.
    const origins = picker === '1' && artifact.kind === 'html' ? artifactPickerOrigins(c.req.url, parent) : undefined;
    // `?focus=<id>`: a question card's View scrolls the page to that option's element and outlines it.
    const tail = `${origins ? artifactPickerTag(origins) : ''}${focus && artifact.kind === 'html' ? artifactFocusTag(focus) : ''}`;
    const body = tail ? appendToStream(stream, tail) : stream;
    return c.body(body, 200, artifactHeaders(artifact, artifactsCdnEnabled(), artifactsBaseUrl(c.req.url)));
  };

  /** Archive one run and any unarchived dispatched descendants (the single route's `archived: true` path, and bulk archive's). */
  const archiveRun = (project: ProjectContext, id: string): RunRecord | undefined => {
    const { store, manager } = project;
    if (!store.getRun(id)) return undefined;

    // Collect unarchived descendants deepest-first with a cycle guard before mutating,
    // so archiving a parent never leaves orphaned subtasks to pop up as top-level rows.
    const runs = store.listRuns();
    const descendantIds: string[] = [];
    const seen = new Set<string>([id]);
    const collectDescendants = (parentId: string) => {
      for (const child of childrenOf(runs, parentId)) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        collectDescendants(child.id);
        if (!child.archived) descendantIds.push(child.id);
      }
    };
    collectDescendants(id);

    const archiveOne = (targetId: string): { run: RunRecord; retiredQuestion: boolean } | undefined => {
      // Archiving also retires any pending usage-limit resume, but that rule belongs to `setArchived`.
      const retiredQuestion = store.getRun(targetId)?.awaitingAnswerSince !== undefined;
      const run = store.setArchived(targetId, true);
      if (!run) return undefined;
      if (run.harness && !manager.isActive(targetId)) releaseLedgerIssueClaim(project.dataDir, targetId);
      stopTaskProcesses(targetId);
      return { run, retiredQuestion };
    };

    const reclaimedIds: string[] = [];
    const retiredQuestionIds: string[] = [];
    for (const childId of descendantIds) {
      if (manager.isActive?.(childId)) manager.cancel?.(childId);
      const outcome = archiveOne(childId);
      if (!outcome) continue;
      reclaimedIds.push(childId);
      if (outcome.retiredQuestion) retiredQuestionIds.push(childId);
    }

    const rootOutcome = archiveOne(id);
    if (!rootOutcome) return undefined;
    reclaimedIds.unshift(id);
    if (rootOutcome.retiredQuestion) retiredQuestionIds.unshift(id);

    manager.reclaimWorktreesOf(reclaimedIds);
    for (const qId of retiredQuestionIds) manager.notifyQuestionRetired?.(qId);
    return rootOutcome.run;
  };

  /** `DELETE /runs/:id` without the HTTP: refuses an active or unknown run; throws a lifecycle error. */
  const deleteRunRecord = async (
    project: ProjectContext, id: string,
  ): Promise<{ code: 200; status: RunRecord['status'] } | { code: 404 | 409; error: string }> => {
    const { root: repoRoot, store, manager, dataDir } = project;
    if (manager.isActive(id)) return { code: 409, error: 'run is active — cancel it first' };
    const run = store.getRun(id);
    if (!run) return { code: 404, error: 'not found' };
    const inUse = await worktreeRemovalBlocker(id, run.worktreePath);
    if (inUse) return { code: 409, error: inUseRefusal(inUse) };
    // Delete cleans up after itself: worktree + branch go with the run (spec 006), and so do its terminals.
    return legacyWorktreeMutation(project, id, async () => {
      stopTaskProcesses(id);
      await removeTaskWorktree(repoRoot, run);
      // Layouts go with the task, and only with it — archiving keeps them (spec §5.3).
      deleteRunLayouts(dataDir, id);
      if (run.harness) releaseLedgerIssueClaim(dataDir, id);
      const deleted = store.deleteRun(id);
      // The run's `refs/cezar/pr/<n>` goes with the last run that needed it (Phase 3).
      if (deleted && run.prHead) await manager.sweepPrHeadRefs();
      return deleted ? { code: 200 as const, status: run.status } : { code: 404 as const, error: 'not found' };
    });
  };

  const bulkRunDeps = (project: ProjectContext): BulkRunDeps => ({
    exists: (id) => project.store.getRun(id) !== undefined,
    isActive: (id) => project.manager.isActive(id),
    cancel: (id) => project.manager.cancel(id),
    archive: (id) => { archiveRun(project, id); },
    remove: async (id) => {
      const result = await deleteRunRecord(project, id);
      return result.code === 200 ? { ok: true } : { error: result.error };
    },
    waitIdle: (id) => waitUntilIdle(() => project.manager.isActive(id)),
  });

  // ---- chained family: runs lifecycle + artifacts (project-scoped) ----
  const runsRoutes = new Hono<ProjectApiEnv>()
    // `workflowDef` is ~1.3 MB per run; the list leaves it out (`?full=1` opts back in, GET /runs/:id is always complete).
    .get('/runs', queryZodValidator(runsListQuerySchema), (c) => {
      const full = c.req.valid('query').full === '1';
      return c.json(
        c
          .get('project')
          .store.listRuns()
          .map((run) => withUsage(full || !run.workflowDef ? run : { ...run, workflowDef: undefined })),
      );
    })

    // Registered before the `/:id/...` routes so "archive-finished" and "read-all"
    // never match as a run id.
    // Archived tasks past their lifetime (spec 2026-11-19-worktree-disk-usage); `cez worktrees
    // prune --archived-older-than` calls it. Before the `/:id/...` routes, like the sweeps below.
    .post('/runs/archived/delete-expired', jsonZodValidator(deleteExpiredArchivedInputSchema, { absent: ({}) }), async (c) => {
      const { root: repoRoot, store, manager } = c.get('project');
      const body = c.req.valid('json');
      const days = body.olderThanDays ?? await resolveArchivedTaskDeleteDays(repoRoot);
      const result = await deleteExpiredArchivedTasks(repoRoot, store, days, {
        isLive: (id) => manager.isActive(id), dryRun: body.dryRun === true, lifecycle: manager.lifecycle,
        activity: storeActivity(store),
        // The rest of what `DELETE /runs/:id` does: terminals stop, a PR head's ref goes with it.
        onDeleted: (run) => stopTaskProcesses(run.id),
      });
      if (body.dryRun !== true && result.deleted.length > 0) await manager.sweepPrHeadRefs();
      return c.json({ ...result, days, dryRun: body.dryRun === true });
    })

    .post('/runs/archive-finished', (c) => {
      const { dataDir, store, manager } = c.get('project');
      const open = store.listRuns().filter((run) => !run.archived).map((run) => run.id);
      const archived = store.archiveFinished();
      // The sweep is an archive like any other: each task it took loses its terminals (spec §6)
      // and its worktree (branch kept, Continue restores it).
      if (archived > 0) {
        const taken = open.filter((id) => store.getRun(id)?.archived);
        for (const id of taken) {
          stopTaskProcesses(id);
          if (store.getRun(id)?.harness) releaseLedgerIssueClaim(dataDir, id);
        }
        manager.reclaimWorktreesOf(taken);
      }
      // One event for the sweep, `value` = how many it archived (summed on the dashboard).
      if (archived > 0) track('task_archived', { label: 'bulk', value: archived }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json({ archived });
    })

    // The read-receipt sweep (#unread-done-items) — the mark-read twin of the archive
    // sweep above, and under the same registration-order guard.
    .post('/runs/read-all', (c) => c.json({ read: c.get('project').store.markAllRead() }))

    // The Tasks list's bulk actions: one result per id, unknown ids skipped (bulk-runs.ts).
    // Same registration-order guard as the sweeps above.
    .post('/runs/bulk-cancel', jsonZodValidator(bulkRunsInputSchema), (c) => {
      const project = c.get('project');
      const results = bulkCancel(c.req.valid('json').ids, bulkRunDeps(project));
      return c.json({ results });
    })
    .post('/runs/bulk-archive', jsonZodValidator(bulkRunsInputSchema), (c) => {
      const project = c.get('project');
      const results = bulkArchive(c.req.valid('json').ids, bulkRunDeps(project));
      // The archive sweep's event and label: `value` = how many it archived.
      const archived = results.filter((r) => r.status === 'ok').length;
      if (archived > 0) track('task_archived', { label: 'bulk', value: archived }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json({ results });
    })
    .post('/runs/bulk-delete', jsonZodValidator(bulkRunsInputSchema), async (c) => {
      const project = c.get('project');
      const { ids } = c.req.valid('json');
      // Labelled with the status the task had when asked, as `DELETE /runs/:id` labels its event.
      const statuses = new Map(ids.map((id) => [id, project.store.getRun(id)?.status]));
      const results = await bulkDelete(ids, bulkRunDeps(project));
      const sid = deviceSid(c.req.header('x-cezar-sid'));
      for (const r of results) {
        const status = statuses.get(r.id);
        if (r.status === 'ok' && status) track('task_deleted', { label: status }, { sid });
      }
      return c.json({ results });
    })

    .post('/runs/:id/archive', jsonZodValidator(archiveSchema, { absent: ({}) }), async (c) => {
      const { store } = c.get('project');
      const id = c.req.param('id');
      // An empty/absent body archives (the common case); a malformed body degrades
      // to `{}` just as before, but a wrong-typed `archived` is now a 400 (#429).
      // Archiving also retires any pending usage-limit resume, but that rule belongs to
      // `setArchived` itself — the bulk sweep must obey it too (spec
      // 2026-08-03-auto-resume-after-usage-limit).
      const parsed = { data: c.req.valid('json') };
      const run = parsed.data.archived !== false ? archiveRun(c.get('project'), id) : store.setArchived(id, false);
      // Labelled with the button that did it.
      if (run) track(parsed.data.archived !== false ? 'task_archived' : 'task_unarchived', { label: parsed.data.surface ?? 'api' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return updatedRunResponse(c, run);
    })

    // Pin one task to the top of this project's list, or unpin it (#935). The archive route's
    // twin in every respect: an absent body pins (the common case), the answer is the updated
    // record, and the change rides the existing `run` SSE because `setPinned` touches. No new
    // event and no new response shape.
    .post('/runs/:id/pin', jsonZodValidator(pinSchema, { absent: ({}) }), (c) => {
      const { store } = c.get('project');
      const { pinned: pin, surface } = c.req.valid('json');
      const pinned = pin !== false;
      const run = store.setPinned(c.req.param('id'), pinned);
      if (run) track(pinned ? 'task_pinned' : 'task_unpinned', { label: surface ?? 'api' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return updatedRunResponse(c, run);
    })

    // The per-task off switch for that resume (the workspace setting is Settings → Resources).
    // Idempotent: a run with nothing pending answers 200 too, because "this task will not
    // resume itself" is equally true either way.
    .delete('/runs/:id/auto-resume', (c) => {
      const { store, manager } = c.get('project');
      const id = c.req.param('id');
      if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
      manager.cancelAutoResume(id);
      return c.json({ cancelled: true as const });
    })

    .post('/runs/:id/read', (c) => {
      // No body: opening a thread marks it read, full stop. Stamps `seenAt = now` and
      // returns the updated record (which also rides the `run` SSE via `touch`).
      const run = c.get('project').store.setRead(c.req.param('id'));
      return updatedRunResponse(c, run);
    })

    .post('/runs/:id/unread', (c) => {
      // The mark-unread twin (#775) — bodyless like its read counterpart: clearing the
      // receipt is the whole action, so there is nothing to say about it. Sits under
      // `/runs/:id/`, so the `read-all` registration-order caveat above does not apply.
      const run = c.get('project').store.setUnread(c.req.param('id'));
      return updatedRunResponse(c, run);
    })

    .post('/runs', jsonZodValidator(createRunInputSchema), async (c) => {
      const { root: repoRoot, dataDir, manager, store } = c.get('project');
      const parsed = { data: c.req.valid('json') };
      // A manager fallback policy bypasses the project's Automatic fallback setting: only the
      // manager engine's in-process request, which carries this process's token, may set one.
      if ((parsed.data.managerAgent || parsed.data.startedByManager?.goal) && !managerAgentTokenMatches(c.req.header(MANAGER_AGENT_HEADER))) {
        return c.json({ error: parsed.data.managerAgent ? 'managerAgent is set only by a cezar manager' : 'Only a cezar manager can set a launch goal.' }, 403);
      }
      if (agentModelsLocked(repoRoot) && (parsed.data.model?.trim() || parsed.data.reasoningEffort?.trim())) {
        return c.json({ error: AGENT_MODELS_LOCKED_ERROR }, 409);
      }
      let workflow: WorkflowDef | undefined;
      let workflowCatalog: WorkflowDef[] = [];
      if (parsed.data.steps) {
        // Inline chain (spec 008): an approved plan runs as an ad-hoc workflow.
        const issue = stepsIssue(parsed.data.steps);
        if (issue) return c.json({ error: issue }, 400);
        workflow = {
          name: '(planned)',
          source: 'built-in',
          steps: parsed.data.steps,
        };
      } else {
        const { workflows } = await loadWorkflows(repoRoot);
        workflowCatalog = workflows;
        workflow = workflows.find((w) => w.name === parsed.data.workflow);
        // Feature flag (off by default): the catalog omits the harness workflows, but a direct
        // start deserves the real reason rather than "unknown workflow".
        if (!workflow && parsed.data.workflow !== undefined && isHarnessWorkflowName(parsed.data.workflow)) {
          return c.json({ error: MULTI_MODEL_DISABLED_ERROR }, 409);
        }
        if (!workflow) return c.json({ error: `unknown workflow: ${parsed.data.workflow}` }, 404);
      }
      if (parsed.data.harness && !isHarnessWorkflow(workflow)) {
        return c.json(
          { error: `"harness" is only valid with the harness workflows, not "${workflow.name}"` },
          400,
        );
      }
      if (isHarnessWorkflow(workflow) && agentModelsLocked(repoRoot)) {
        return c.json({ error: HARNESS_MODELS_LOCKED_ERROR }, 409);
      }
      if (isHarnessWorkflow(workflow) && (parsed.data.variants ?? 1) > 1) {
        return c.json(
          { error: 'parallel variants are not available for harness runs — one staged handoff per task' },
          400,
        );
      }

      const derivedProfile = harnessProfileFor(parsed.data.harness?.roles);
      if (parsed.data.harness?.profile !== undefined && parsed.data.harness.profile !== derivedProfile) {
        return c.json(
          { error: `harness profile "${parsed.data.harness.profile}" needs a matching role lineup — named agentHarness profiles are no longer resolved` },
          400,
        );
      }
      let harnessInput = isHarnessWorkflow(workflow)
        ? {
            ...(parsed.data.harness ?? {}),
            skillProfile: parsed.data.harness?.skillProfile ?? ('generic' as const),
            profile: derivedProfile,
          }
        : undefined;
      if (harnessInput && parsed.data.readOnly) {
        return c.json({ error: 'harness workflows cannot run as read-only tasks' }, 400);
      }
      if (harnessInput && parsed.data.worktree === false) {
        return c.json({ error: 'harness workflows require an isolated git worktree' }, 400);
      }
      if (harnessInput && parsed.data.images?.length) {
        return c.json({ error: HARNESS_TEXT_ONLY_ERROR }, 400);
      }
      if (harnessInput && !(await getRepoInfo(repoRoot))) {
        return c.json({ error: 'Choose a Git repository with at least one commit for this multi-model run. Cezar creates an isolated worktree automatically.' }, 409);
      }
      if (harnessInput && workflow.name === HARNESS_FIX_ISSUE && !harnessInput.issueId) {
        const issueNumber = extractTaskRefs(parsed.data.task).issueNumber;
        if (issueNumber === undefined) {
          return c.json({ error: 'harness fix workflow requires a concrete issue id' }, 400);
        }
        harnessInput = { ...harnessInput, issueId: String(issueNumber) };
      }

      const cezarConfig = await loadConfig(repoRoot);
      if (harnessInput && cezarConfig.baseBranch) {
        const [remoteDefault, resolvedBase] = await Promise.all([
          remoteDefaultBranch(repoRoot).catch(() => null),
          resolveBaseRef(repoRoot, cezarConfig.baseBranch),
        ]);
        if (!resolvedBase) {
          return c.json(
            {
              error:
                `harness start blocked: configured base branch "${cezarConfig.baseBranch}" ` +
                'does not resolve locally or on origin',
            },
            409,
          );
        }
        const stale = staleBaseNote(cezarConfig.baseBranch, remoteDefault);
        if (stale && remoteDefault) {
          const acceptance = harnessInput.baseAcknowledgement;
          if (
            !acceptance ||
            acceptance.configuredBase !== cezarConfig.baseBranch ||
            acceptance.remoteDefault !== remoteDefault.branch
          ) {
            return c.json(
              {
                error:
                  `harness start blocked before worktree creation: ${stale}. ` +
                  'Update the base branch or explicitly acknowledge this exact base/default pair with a reason.',
                configuredBase: cezarConfig.baseBranch,
                remoteDefault: remoteDefault.branch,
              },
              409,
            );
          }
        }
      }

      const fallback = harnessInput && parsed.data.agentProfile === undefined
        ? harnessInput.roles?.orchestrator.runner ?? 'claude'
        : parsed.data.runner ?? cezarConfig.defaultRunner;
      // A composer override names an account the user just picked, so a stale id (deleted since
      // the page loaded) is answered honestly instead of quietly running on the default — the
      // opposite of how RESOLUTION treats a dangling reference, and deliberately so: a run
      // replaying a stored id has no better answer than the default, a user does.
      if (parsed.data.agentProfile !== undefined) {
        const account = await resolveWorkspaceProfile(fallback, parsed.data.agentProfile);
        if ('error' in account) return c.json({ error: account.error }, 400);
      }
      const requiredProviders = harnessInput ? providersRequiredByHarness(harnessInput) : providersRequiredByWorkflow(workflow, fallback);
      if (!parsed.data.enforceReadOnly) {
        const checked = workflow.graph?.nodes.some((n) => n.type === 'workflow')
          ? [...new Set([...requiredProviders, fallback])]
          : requiredProviders;
        for (const provider of checked) {
          const refusal = readOnlyWorkflowRefusal(workflow, provider, workflowCatalog);
          if (refusal) return c.json({ error: refusal }, 400);
        }
      }
      const agentic = harnessInput ? await loadAgenticConfig(repoRoot) : undefined;
      if (harnessInput?.roles && agentic) {
        const canonical = canonicalizeAdvisorRefs(
          harnessInput.roles.reviewers,
          (agentic.agentHarness?.models ?? {}) as Record<string, unknown>,
        );
        if (!canonical.ok) {
          return c.json({ error: `harness start blocked: ${canonical.error}` }, 409);
        }
        const roles = { ...harnessInput.roles, reviewers: canonical.refs };
        const seating = opencodeSeatingError(roles);
        if (seating) {
          return c.json({ error: `harness start blocked: ${seating}` }, 409);
        }
        if (new Set(roles.reviewers.map(providerFamilyOf)).size < 2) {
          return c.json(
            {
              error:
                'reviewers must span at least two trusted model families (e.g. Anthropic + OpenAI)',
            },
            400,
          );
        }
        harnessInput = { ...harnessInput, roles };
      }
      const admitted = await taskAdmissionProfile(repoRoot, fallback, parsed.data.agentProfile);
      const initialProfile = 'profile' in admitted ? admitted.profile : undefined;
      let selectedProfile = parsed.data.agentProfile !== undefined || (initialProfile?.apiKeyAccount && requiredProviders.includes(fallback))
        ? initialProfile : undefined;
      const blocked = await providerActionError(requiredProviders, {
        repoRoot,
        profileFor: (provider) => (provider === fallback ? selectedProfile?.id ?? parsed.data.agentProfile : undefined),
      });
      let replacement: AgentFallbackCandidate | undefined;
      let replacementPolicy: Awaited<ReturnType<typeof getAgentFallbackPolicy>> | undefined;
      let startupFallback: { from: string; to: string } | undefined;
      if (blocked && !harnessInput && parsed.data.agentProfile === undefined && !parsed.data.startedByManager && requiredProviders.includes(fallback)) {
        const policy = await getAgentFallbackPolicy(repoRoot);
        const accounts = policy.enabled ? await loadFallbackAccounts() : null;
        const primary = initialProfile;
        const state = primary?.apiKeyAccount ? await apiKeyAccountState(primary) : undefined;
        if (accounts && primary && (state === 'no-credit' || state === 'key-rejected')) {
          const attempted = new Set([candidateKey({ provider: fallback, profileId: primary.id })]);
          const { eligible } = eligibleFallbackCandidates(policy, attempted, manager.accountHolds().deadline, accounts, repoRoot, fallback);
          for (const candidate of eligible) {
            const selected = await resolveWorkspaceProfile(candidate.provider, candidate.profileId);
            if ('error' in selected) continue;
            if (parsed.data.enforceReadOnly && !canEnforceReadOnly(candidate.provider)) continue;
            const providers = providersRequiredByWorkflow(workflow, candidate.provider);
            if (!providers.includes(candidate.provider)) continue;
            const checked = workflow.graph?.nodes.some((node) => node.type === 'workflow')
              ? [...new Set([...providers, candidate.provider])]
              : providers;
            if (!parsed.data.enforceReadOnly && checked.some((provider) => readOnlyWorkflowRefusal(workflow, provider, workflowCatalog))) continue;
            const refusal = await providerActionError(providers, {
              repoRoot,
              profileFor: (provider) => provider === candidate.provider ? candidate.profileId : undefined,
            });
            if (!fallbackConsentCurrent(policy, getAgentFallbackPolicySync(repoRoot))) break;
            if (!refusal) {
              replacement = candidate;
              replacementPolicy = policy;
              selectedProfile = selected.profile;
              startupFallback = {
                from: `${fallback} · ${primary.label}`,
                to: `${candidate.provider} · ${selected.profile.label}`,
              };
              break;
            }
          }
        }
      }
      if (blocked && !replacement) return c.json({ error: blocked }, 409);
      if ('error' in admitted) return c.json({ error: admitted.error }, 400);
      if (harnessInput && agentic) {
        const plan = harnessInput.roles ?? {
          orchestrator: { runner: 'claude' as const, model: '' },
          implementer: { runner: 'claude' as const, model: '' },
          reviewers: [],
        };
        const refs = [plan.orchestrator, plan.implementer, ...plan.reviewers];
        const prober =
          deps.harnessProber ??
          (await createProjectProber({
            repoRoot, advisors: agentic.agentHarness?.models ?? {},
            ...(selectedProfile ? { account: { runner: fallback, profileId: selectedProfile.id } } : {}),
          }));
        const verdicts = await prober.probeAll(refs);
        const unavailable = refs
          .filter(
            (ref, index) =>
              refs.findIndex((candidate) => probeKey(candidate) === probeKey(ref)) === index,
          )
          .map((ref) => ({ ref, verdict: verdicts.get(probeKey(ref)) }))
          .filter(({ verdict }) => verdict?.status !== 'ready');
        if (unavailable.length > 0) {
          return c.json(
            {
              error:
                'harness start blocked before worktree creation: ' +
                unavailable
                  .map(
                    ({ ref, verdict }) =>
                      `${probeKey(ref)} — ${verdict?.detail ?? 'binding was not verified'}`,
                  )
                  .join('; '),
            },
            409,
          );
        }
      }
      const variants = parsed.data.variants ?? 1;
      if (variants > 1) {
        // Variants require git worktrees to isolate their changes.
        const repo = await getRepoInfo(repoRoot);
        if (!repo) {
          return c.json(
            {
              error:
                'parallel variants need a git repository (each variant runs in its own worktree) — run ×1 here, or start cezar inside a git repo',
            },
            400,
          );
        }
      }
      const images = resolveAttachments(parsed.data.images);
      if (typeof images === 'string') return c.json({ error: images }, 400);
      // Resolved (fetched) before the run exists, so an unknown branch creates nothing (#2660).
      let forkBase: string | undefined;
      if (parsed.data.baseBranch) {
        if (parsed.data.worktree === false || parsed.data.readOnly) {
          return c.json({ error: 'baseBranch needs an isolated worktree — drop worktree:false / readOnly' }, 400);
        }
        forkBase = (await resolveBaseRef(repoRoot, parsed.data.baseBranch)) ?? undefined;
        if (!forkBase) {
          return c.json({ error: `baseBranch "${parsed.data.baseBranch}" not found (locally or on the base remote)` }, 400);
        }
      }
      // Resolved before the run exists, so a bad ref creates nothing (spec 2026-11-23-task-tags § 5).
      let tags: RunTag[] = [];
      if (parsed.data.tags && parsed.data.tags.length > 0) {
        try {
          tags = (await resolveTagRefs(parsed.data.tags, repoRoot)).tags;
        } catch (error) {
          return taskTagError(c, error);
        }
      }
      const input: StartRunInput = {
        ...(tags.length > 0 ? { tags } : {}),
        ...(forkBase ? { forkBase } : {}),
        task: parsed.data.task,
        model: replacement ? replacement.model : parsed.data.model,
        reasoningEffort: replacement ? undefined : parsed.data.reasoningEffort,
        runner: replacement?.provider ?? (harnessInput || selectedProfile ? fallback : parsed.data.runner),
        agentProfile: selectedProfile?.id,
        ...runAccountBinding(selectedProfile),
        ...(startupFallback ? { startupFallback } : {}),
        images,
        systemPrompt: parsed.data.systemPrompt,
        ...(parsed.data.startedByManager ? { startedByManager: parsed.data.startedByManager } : {}),
        ...(parsed.data.startedByManager && parsed.data.managerAgent ? { managerAgent: parsed.data.managerAgent } : {}),
        worktree: parsed.data.worktree,
        newBranch: parsed.data.newBranch,
        branch: parsed.data.branch,
        ...(parsed.data.readOnly ? { readOnly: true } : {}),
        ...(parsed.data.readOnly && parsed.data.enforceReadOnly ? { enforceReadOnly: true } : {}),
        autonomous: parsed.data.autonomous,
        harness: harnessInput as StartRunInput['harness'],
        // Opt-in inbox (#471): the capability is the ceiling, so a client asking
        // for follow-ups on a server that has them off gets a plain `false`
        // rather than an error — the run is still perfectly valid without them.
        // One decision here feeds the run record, the system prompt and
        // CEZ_TODOS_FILE alike (RunManager.agentEnv).
        generateFollowups: capabilities().followups ? parsed.data.generateFollowups : false,
        ...(parsed.data.dispatch && capabilities().dispatch ? { dispatchIntent: parsed.data.dispatch } : {}),
        deviceSid: deviceSid(c.req.header('x-cezar-sid')),
      };
      if (blocked && replacementPolicy) {
        const currentPolicy = getAgentFallbackPolicySync(repoRoot);
        if (currentPolicy.revision !== replacementPolicy.revision || !fallbackConsentCurrent(replacementPolicy, currentPolicy)) {
          return c.json({ error: blocked }, 409);
        }
      }
      // Honored only with `startedByManager`, like `managerAgent`. Recorded now, so a second request
      // for the same PR finds this task before the agent declares it.
      const managerPr = parsed.data.startedByManager ? parsed.data.pr : undefined;
      if (variants > 1) {
        const runs = manager.startVariants(workflow, input, variants);
        // The entry points at the first variant — the thread the composer navigates to.
        const first = runs[0];
        // One variant carries the PR, so a later fix continues a fixed task, not whichever ran last.
        if (managerPr !== undefined && first) store.applyMarkerRefs(first.id, { pr: managerPr });
        if (parsed.data.todoId && first) await noteTodoStarted(dataDir, parsed.data.todoId, first.id);
        return c.json({ runs: runs.map(publicRunRecord) }, 201);
      }
      const run = manager.startRun(workflow, input);
      if (managerPr !== undefined) store.applyMarkerRefs(run.id, { pr: managerPr });
      if (parsed.data.todoId) await noteTodoStarted(dataDir, parsed.data.todoId, run.id);
      return c.json(publicRunRecord(store.getRun(run.id) ?? run), 201);
    })

    .get('/runs/:id', async (c) => {
      const project = c.get('project');
      const { store } = project;
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      // Never waits on GitHub (#perf-instant-branch, as the goal read, item-845533): a merged or
      // closed review's withdrawal lands a moment later on the run's own stream.
      if (run.asks?.some((ask) => !ask.closed && isReviewQuestion(ask))) {
        void (async () => {
          const scope = project === bootContext ? { ...project, id: await resolveBootProject() } : project;
          await reviewQuestions.task(scope, run);
        })().catch(() => undefined);
      }
      return c.json(withUsage(run));
    })

    .get(
      '/runs/:id/history',
      paramZodValidator(runIdParamSchema),
      queryZodValidator(runHistoryQuerySchema),
      async (c) => {
        const { store, dataDir } = c.get('project');
        const { id } = c.req.valid('param');
        if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
        try {
          return c.json(
            await readRunHistoryPage(join(dataDir, 'runs', `${id}.ndjson`), c.req.valid('query').cursor),
          );
        } catch (error) {
          if (error instanceof HistoryCursorError) return c.json({ error: error.message }, error.status);
          throw error;
        }
      },
    )

    // Spec 2026-11-17-my-message-navigation: the opening task plus every persisted user message.
    .get(
      '/runs/:id/user-messages',
      paramZodValidator(runIdParamSchema),
      async (c) => {
        const { store, dataDir } = c.get('project');
        const { id } = c.req.valid('param');
        const run = store.getRun(id);
        if (!run) return c.json({ error: 'not found' }, 404);
        const ts = run.createdAt ?? run.startedAt;
        return c.json({
          messages: await readRunUserMessages(join(dataDir, 'runs', `${id}.ndjson`), {
            task: run.task,
            ...(ts ? { ts } : {}),
            ...(run.taskImages ? { images: run.taskImages } : {}),
          }),
        });
      },
    )

    .get(
      '/runs/:id/history-context',
      paramZodValidator(runIdParamSchema),
      async (c) => {
        const { store, dataDir } = c.get('project');
        const { id } = c.req.valid('param');
        if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
        return c.json(await deriveRunContextEvents(join(dataDir, 'runs', `${id}.ndjson`)));
      },
    )

    // Editable titles (#389). The UI displays `titleSummary ?? title`, so a
    // user edit sets BOTH: `title` (the record's own name — the raw task stops
    // being it the moment the user renames the run) and `titleSummary` (what
    // actually displays). The auto-summarizer only ever fills an *unset*
    // titleSummary (RunManager.recordTurnEnd), so an edit wins over any past or
    // future auto-summary. Answers the updated record.
    .patch('/runs/:id', jsonZodValidator(patchRunSchema), async (c) => {
      const { store, manager } = c.get('project');
      const id = c.req.param('id');
      if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
      const parsed = { data: c.req.valid('json') };
      // The prompt is editable only while the run is still queued (#472). Checked
      // BEFORE the title write so a rejected PATCH is a no-op rather than a partial
      // one. `title` itself keeps working on any status — no regression to #389.
      if (parsed.data.task !== undefined) {
        const foldedChars = foldedLength(parsed.data.task, store.getRun(id)?.queuedMessages ?? []);
        if (foldedChars > MAX_FOLDED_TASK_CHARS) {
          return c.json(
            {
              error: `prompt too long — ${MAX_FOLDED_TASK_CHARS} character limit across the task and its queued messages (would be ${foldedChars})`,
            },
            400,
          );
        }
        const edited = manager.editTask(id, parsed.data.task);
        if (edited === 'missing-issue') {
          return c.json({ error: 'harness fix workflow requires a concrete issue id' }, 400);
        }
        if (!edited) {
          return c.json({ error: 'run already started' }, 409);
        }
      }
      if (parsed.data.title !== undefined) {
        // titleOrigin 'user' permanently stops the namer's live updates for this run
        // (spec 2026-07-17-task-auto-naming).
        store.updateRun(id, {
          title: parsed.data.title,
          titleSummary: parsed.data.title,
          titleOrigin: 'user',
        });
      }
      const updated = store.getRun(id);
      return c.json(updated && publicRunRecord(updated));
    })

    .post('/runs/:id/cancel', jsonZodValidator(cancelRunInputSchema, { absent: ({}) }), (c) => {
      const { store, manager } = c.get('project');
      const id = c.req.param('id');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      const { reason, cancelledBy, onlyRun } = c.req.valid('json');
      // The checklist item-removal tool's scoped cancel went with the checklist (spec 2026-12-17).
      if (onlyRun) return c.json({ error: GOAL_CHECKLIST_REMOVED }, 410);
      const cancelled = manager.cancel(id);
      // Kept only on a stop that happened: a settled run's outcome is not rewritten.
      if (cancelled && (reason || cancelledBy)) {
        store.updateRun(id, { ...(reason ? { cancelReason: reason } : {}), ...(cancelledBy ? { cancelledBy } : {}) });
      }
      return c.json({ cancelled }, 200);
    })

    // "Run First" (brief 2026-09-23-queued-task-run-next): move a queued run to the front of its
    // queue so it takes the first free slot — never past a cap. Answers the updated record, like
    // pin; the change rides the existing `run` SSE. 409 when the run is not waiting in the queue.
    .post('/runs/:id/promote', paramZodValidator(runIdParamSchema), (c) => {
      const { store, manager } = c.get('project');
      const { id } = c.req.valid('param');
      if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
      if (!manager.promote(id)) return c.json({ error: 'run is not queued' }, 409);
      const run = store.getRun(id);
      return updatedRunResponse(c, run);
    })

    // "Start now": jump a queued run past the `maxParallel` cap.
    .post('/runs/:id/start-now', async (c) => {
      const { store, manager } = c.get('project');
      const id = c.req.param('id');
      if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
      const outcome = await manager.startNow(id);
      // A double click or a stale card: the run already started, which is what was asked.
      if (outcome === 'not-queued') {
        if (store.getRun(id)?.status === 'running') return c.json({ started: true as const });
        return c.json({ error: 'run is not queued' }, 409);
      }
      if (outcome === 'held') return c.json({ error: 'the agent account is on hold' }, 409);
      return c.json({ started: true as const });
    })

    .post('/runs/:id/review-receipts/:requestId', paramZodValidator(taskReviewReceiptParamSchema), jsonZodValidator(goalReviewReceiptInputSchema), async (c) => {
      const input = c.req.valid('json');
      const { id: runId, requestId: askId } = c.req.valid('param');
      // A hosted check reads the card's own stored PR, never a URL from the request body.
      const storedAsk = () => {
        const run = c.get('project').store.getRun(runId);
        const ask = run?.asks?.find((row) => row.requestId === askId);
        return run && ask ? { run, ask } : undefined;
      };
      const authorize = await reviewApproval.authority(c, reviewActionTarget(input, {
        receiptPrUrl: () => storedAsk()?.ask.reviewPublication?.receipt.prUrl,
        cardPrUrl: async () => {
          const stored = storedAsk();
          if (!stored) return undefined;
          const project = c.get('project');
          const projectId = project === bootContext ? await resolveBootProject() : project.id;
          return (stored.ask.preview ?? await readTaskDrafts(projectId, project.dataDir, stored.run, stored.ask))?.prUrl;
        },
      }));
      if (!authorize) return c.json({ error: REVIEW_COCKPIT_ERROR }, 403);
      const refusal = reviewApprovalError(authorize, input);
      if (refusal) return c.json({ error: refusal }, 403);
      const project = c.get('project');
      const projectId = project === bootContext ? await resolveBootProject() : project.id;
      let service = taskReviewReceipts.get(project);
      if (!service || service.projectId !== projectId) {
        service = { projectId, mutate: createTaskReviewReceipts(project, projectId, reviewPostingTask,
          () => forgeProjectApproval(projectId, project.root), closeReviewTaskQuestion) };
        taskReviewReceipts.set(project, service);
      }
      const { id, requestId } = c.req.valid('param');
      const result = await service.mutate(id, requestId, input, authorize);
      if ('error' in result) return c.json({ error: result.error }, result.status);
      const body: TaskReviewReceiptResponse = result;
      return c.json(body, 200);
    })

    // Live-session participation (spec 002): deliver a user message (text +
    // pasted screenshots) into the run's open claude session.
    .post('/runs/:id/messages', jsonZodValidator(messageSchema), async (c) => {
      const { root: repoRoot, dataDir, store, manager } = c.get('project');
      const id = c.req.param('id');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      const parsed = { data: c.req.valid('json') };
      if (await refusesTaskReviewReply(c.get('project'), run, parsed.data.askRequestId, parsed.data.text ?? '')) {
        return c.json({ error: REVIEW_CHAT_REQUIRED }, 409);
      }
      // A retried POST whose first attempt already landed answers as it did (message-receipts.ts).
      const receipt = parsed.data.idempotencyKey ? await messageReceipts.claim(`${id}:${parsed.data.idempotencyKey}`) : undefined;
      if (receipt && 'prior' in receipt) return c.json(receipt.prior);
      let answered: MessageResponse | undefined;
      try {
        // A card answered from a stale tab (Questions inbox spec); inside the try so the receipt settles.
        if (askAlreadyClosed(run, parsed.data.askRequestId)) return c.json({ error: QUESTION_ALREADY_CLOSED }, 409);
        // Stacking onto a queued prompt mutates an existing task and invokes no provider.
        // Provider availability still gates live delivery after the record leaves `queued`, but
        // must not strand prompt authoring just because an unrelated fallback provider is
        // disconnected (provider-auth spec: disabling never blocks existing-task mutations).
        // In the dequeue race, the ladder below safely turns this into a starting-state buffer.
        if (run.status !== 'queued') {
          const blocked = await providerActionError([providerForActiveRun(run)], {
            repoRoot,
            profileFor: (provider) => recordedProfileFor(run, provider),
          });
          if (blocked) return c.json({ error: blocked }, 409);
        }
        const attachments = resolveAttachments(parsed.data.images);
        if (typeof attachments === 'string') return c.json({ error: attachments }, 400);
        const content: PastedContent[] = [
          ...attachments,
          ...(parsed.data.text.trim() ? [{ type: 'text', text: parsed.data.text } satisfies ContentBlock] : []),
        ];
        // Three-rung delivery ladder (#472). Branch on the ENGINE's answer rather
        // than a status read here: the handler cannot observe the dequeue safely
        // (the record is written a tick later), the engine can.
        //   live session → delivered · still queued → folded into the prompt
        //   starting up or between sessions → buffered (1408d7cb) · anything else → 409
        // Sent from an ask card it answers that card; typed, it flags open cards (Questions inbox spec).
        const reply = parsed.data.askRequestId ? { askRequestId: parsed.data.askRequestId } : {};
        if (manager.sendMessage(id, content, reply)) return c.json((answered = { delivered: true as const }));
        // Only a live model session can take an image; a stacked or boundary message reaches no phase.
        if (run.harness && parsed.data.images.length > 0) {
          return c.json({ error: HARNESS_TEXT_ONLY_ERROR }, 409);
        }

        // A harness run with a ledger resumes from it, never from its folded prompt: a message stacked
        // onto a resumed run waiting in the queue was acknowledged and never applied.
        const harnessResumes = Boolean(run.harness) && readLedger(dataDir, id).status !== 'missing';
        const currentRun = store.getRun(id);
        // Bounds apply only to a message that is actually about to be stacked. Without this
        // gate an over-long message posted to a *finished* run would answer `400 prompt too
        // long` when the truthful answer is `409 session closed`. The status read is safe
        // here because it only decides whether to reject EARLY — `enqueueMessage` still
        // re-checks against the engine's own queue before writing anything.
        if (currentRun?.status === 'queued' && !harnessResumes) {
          const refusal = queuedStackRefusal(dataDir, currentRun, content, parsed.data.text);
          if (refusal) return c.json({ error: refusal }, 400);
        }

        const queued = harnessResumes ? null : manager.enqueueMessage(id, content);
        if (queued) return c.json((answered = { queued: true as const, message: queued }));
        if (!run.harness && manager.deferMessage(id, content, { ...reply, userReply: true })) return c.json((answered = { deferred: true as const }));
        if (
          run.harness &&
          ['queued', 'running', 'waiting'].includes(store.getRun(id)?.status ?? '')
        ) {
          const harnessDataDir = c.get('project').dataDir;
          let read = readLedger(harnessDataDir, id);
          if (read.status === 'missing') {
            const profile = harnessProfileSchema.safeParse(run.harness.profile);
            if (!profile.success) {
              return c.json(
                { error: `harness recovery profile is invalid: ${run.harness.profile}` },
                409,
              );
            }
            const ledger = createLedger({
              workflow: run.harness.workflow,
              requestedProfile: profile.data,
              skillProfile: run.harness.skillProfile,
              subject: run.harness.issueId
                ? {
                    kind: 'issue',
                    id: run.harness.issueId,
                    text: foldedTask(run.task, run.queuedMessages ?? []),
                  }
                : {
                    kind: 'brief',
                    text: foldedTask(run.task, run.queuedMessages ?? []),
                  },
            });
            saveLedger(harnessDataDir, id, ledger);
            read = { status: 'valid', path: '', ledger };
          }
          if (read.status !== 'valid') {
            return c.json(
              {
                error:
                  read.status === 'corrupt'
                    ? `harness ledger is corrupt: ${read.error}`
                    : `harness ledger version ${String(read.version)} is not supported`,
              },
              409,
            );
          }
          const pending = read.ledger.pendingMessages.filter((message) => !message.consumedAt);
          if (pending.length >= MAX_QUEUED_MESSAGES) {
            return c.json(
              { error: `too many phase-boundary messages — ${MAX_QUEUED_MESSAGES} message limit` },
              400,
            );
          }
          const totalChars =
            pending.reduce((sum, message) => sum + message.text.length, 0) +
            parsed.data.text.length;
          if (totalChars > MAX_FOLDED_TASK_CHARS) {
            return c.json(
              {
                error: `phase-boundary messages exceed the ${MAX_FOLDED_TASK_CHARS} character limit`,
              },
              400,
            );
          }
          const message = {
            id: randomUUID(),
            text: parsed.data.text,
            createdAt: new Date().toISOString(),
          };
          read.ledger.pendingMessages.push(message);
          saveLedger(harnessDataDir, id, read.ledger);
          store.appendEvent(id, {
            type: 'user-message',
            queued: true,
            text: message.text,
            imageCount: 0,
            images: [],
          });
          store.appendEvent(id, {
            type: 'harness.message.queued',
            message: { id: message.id, createdAt: message.createdAt },
          });
          return c.json((answered = { queuedForPhase: true as const }));
        }
        return c.json({ error: 'session closed' }, 409);
      } finally {
        if (receipt && 'settle' in receipt) receipt.settle(answered);
      }
    })

    // Edit / remove a stacked message (#472). Registered before any conflicting
    // `/:id` route so `queued-messages` never matches as a run id.
    .patch('/runs/:id/queued-messages/:msgId', jsonZodValidator(queuedMessagePatchSchema), async (c) => {
      const { dataDir, store, manager } = c.get('project');
      const id = c.req.param('id');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      const parsed = { data: c.req.valid('json') };
      const msgId = c.req.param('msgId');
      const stack = run.queuedMessages ?? [];
      const existing = stack.find((m) => m.id === msgId);
      if (!existing) return c.json({ error: 'not found' }, 404);

      const effectiveText = parsed.data.text ?? existing.text;
      const effectiveImageCount = parsed.data.images?.length ?? existing.images?.length ?? 0;
      if (!effectiveText.trim() && effectiveImageCount === 0) {
        return c.json({ error: 'message needs text or at least one attachment' }, 400);
      }

      const others = stack.filter((m) => m.id !== msgId);
      const stackedImages = others.reduce((n, m) => n + (m.images?.length ?? 0), 0);
      if (stackedImages + effectiveImageCount > MAX_QUEUED_ATTACHMENTS) {
        return c.json({ error: `too many queued attachments — ${MAX_QUEUED_ATTACHMENTS} attachment limit across the stack` }, 400);
      }
      const prospective = foldedLength(run.task, [...others, { text: effectiveText }]);
      if (prospective > MAX_FOLDED_TASK_CHARS) {
        return c.json(
          {
            error: `prompt too long — ${MAX_FOLDED_TASK_CHARS} character limit across the task and its queued messages (would be ${prospective})`,
          },
          400,
        );
      }

      if (run.status !== 'queued') return c.json({ error: 'run already started' }, 409);
      if (run.harness && parsed.data.images?.length) return c.json({ error: HARNESS_TEXT_ONLY_ERROR }, 409);
      const images = resolveAttachments(parsed.data.images);
      if (typeof images === 'string') return c.json({ error: images }, 400);
      if (images !== undefined) {
        const opening = [...(run.taskImages ?? []), ...others.flatMap((m) => m.images ?? [])];
        if (queuedImageChars(dataDir, id, opening) + imageChars(images) > MAX_ATTACHMENTS_TOTAL_BASE64) {
          return c.json({ error: QUEUED_IMAGES_TOO_LARGE }, 400);
        }
      }
      const message = manager.editQueuedMessage(id, msgId, {
        ...(parsed.data.text !== undefined ? { text: parsed.data.text } : {}),
        ...(images !== undefined ? { images } : {}),
      });
      if (!message) return c.json({ error: 'run already started' }, 409);
      return c.json({ message });
    })

    .delete('/runs/:id/queued-messages/:msgId', (c) => {
      const { store, manager } = c.get('project');
      const id = c.req.param('id');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      const msgId = c.req.param('msgId');
      if (!(run.queuedMessages ?? []).some((m) => m.id === msgId)) {
        return c.json({ error: 'not found' }, 404);
      }
      if (!manager.removeQueuedMessage(id, msgId)) return c.json({ error: 'run already started' }, 409);
      return c.json({ removed: true });
    })

    // "Finish": gracefully close a waiting session — the run completes as done.
    .post('/runs/:id/finish', async (c) => {
      const project = c.get('project');
      const { dataDir, store, manager } = project;
      const id = c.req.param('id');
      const before = store.getRun(id);
      if (!before) return c.json({ error: 'not found' }, 404);
      const finish = () => {
        const current = store.getRun(id);
        if (!current) return c.json({ error: 'not found' }, 404);
        if (before.harness && (before.status === 'review' || current.status === 'review')) checkHarnessPublication(project, id);
        if (!manager.finish(id)) return c.json({ error: 'no open session' }, 409);
        if (current.harness && !manager.isActive(id)) releaseLedgerIssueClaim(dataDir, id);
        if (current.status === 'review') track('review_decided', { label: 'accepted' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
        return c.json({ finished: true });
      };
      if (!before.harness || before.status !== 'review') return finish();
      try { return await withWorktreeMutation(project, id, async () => finish(), true); }
      catch (error) { return lifecycleError(c, error); }
    })

    .post('/runs/:id/switch-agent', paramZodValidator(runIdParamSchema), jsonZodValidator(switchRunAgentInputSchema), async (c) => {
      if (!managerAgentTokenMatches(c.req.header(MANAGER_AGENT_HEADER))) {
        return c.json({ error: 'switch-agent is available only to a cezar manager' }, 403);
      }
      const { root: repoRoot, store, manager } = c.get('project');
      const { id } = c.req.valid('param');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      const input = c.req.valid('json');
      const account = await taskAdmissionProfile(repoRoot, input.runner, input.agentProfile);
      if ('error' in account) return c.json({ error: account.error }, 400);
      const blocked = await providerActionError([input.runner], { repoRoot, profileFor: () => account.profile.id });
      if (blocked) return c.json({ error: blocked }, 409);
      const defaultRunner = run.runner ?? (await loadConfig(repoRoot)).defaultRunner;
      const switched = manager.switchAgent(id, {
        ...input,
        agentProfile: account.profile.id,
        ...runAccountBinding(account.profile),
      }, defaultRunner, undefined, { byUser: true });
      return 'error' in switched ? c.json({ error: switched.error }, 409) : c.json(switched);
    })

    // An in-place task's Commit to the base branch (spec 2026-10-20-trunk-based-projects).
    .post('/runs/:id/land', async (c) => {
      const { store, manager } = c.get('project');
      const id = c.req.param('id');
      if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
      const answer = await manager.land(id);
      if (answer.outcome === 'landed') track('review_decided', { label: 'landed' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json({
        outcome: answer.outcome,
        message: answer.message,
        ...(answer.sha !== undefined ? { sha: answer.sha } : {}),
        ...(answer.pushed !== undefined ? { pushed: answer.pushed } : {}),
      });
    })

    // "Continue" (spec 003): reopen a finished run's session in-process.
    .post('/runs/:id/continue', jsonZodValidator(continueInputSchema, { absent: ({}) }), async (c) => {
      const { root: repoRoot, store, manager } = c.get('project');
      const id = c.req.param('id');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      // Bounded resume text (#429); an empty/absent body still just re-runs on the
      // run's current backend, and a runner/model override reopens on that engine (#401).
      const parsed = { data: c.req.valid('json') };
      if (await refusesTaskReviewReply(c.get('project'), run, parsed.data.askRequestId, parsed.data.text ?? '')) {
        return c.json({ error: REVIEW_CHAT_REQUIRED }, 409);
      }
      // A re-posted Continue whose first attempt landed — possibly as a Continue queued behind the
      // run's teardown, which adds no step yet — answers as it did instead of continuing twice.
      const receipt = parsed.data.idempotencyKey ? await continueReceipts.claim(`${id}:${parsed.data.idempotencyKey}`) : undefined;
      if (receipt && 'prior' in receipt) return c.json(receipt.prior);
      let answered: ContinueResponse | undefined;
      try {
        if (askAlreadyClosed(run, parsed.data.askRequestId)) return c.json({ error: QUESTION_ALREADY_CLOSED }, 409);
        if (agentModelsLocked(repoRoot) && (parsed.data.model?.trim() || parsed.data.reasoningEffort?.trim())) {
          return c.json({ error: AGENT_MODELS_LOCKED_ERROR }, 409);
        }
        const provider = providerForExistingRun(run, parsed.data.runner);
        const sameRunner = provider === (run.runner ?? 'claude');
        const inheritedProfile = sameRunner ? run.agentProfile : undefined;
        const followsSession = sameRunner && !parsed.data.freshContext && parsed.data.agentProfile === undefined;
        const recordedProfile = followsSession ? recordedProfileFor(run, provider) : undefined;
        const admitted = parsed.data.agentProfile !== undefined || (inheritedProfile === undefined && recordedProfile === undefined)
          ? await taskAdmissionProfile(repoRoot, provider, parsed.data.agentProfile) : undefined;
        const profile = admitted && 'profile' in admitted ? admitted.profile : undefined;
        const selectedProfile = parsed.data.agentProfile !== undefined || profile?.apiKeyAccount ? profile : undefined;
        const blocked = await providerActionError([provider], {
          repoRoot,
          profileFor: () => selectedProfile?.id ?? parsed.data.agentProfile ?? recordedProfile ?? inheritedProfile,
        });
        if (blocked) return c.json({ error: blocked }, 409);
        if (admitted && 'error' in admitted) return c.json({ error: admitted.error }, 400);
        const images = resolveAttachments(parsed.data.images);
        if (typeof images === 'string') return c.json({ error: images }, 400);
        // Read before the Continue: it writes the new runner onto the record.
        const runnerBefore = run.runner ?? 'claude';
        const continueRun = () => manager.continueRun(id, {
          text: parsed.data.text,
          images,
          runner: parsed.data.runner,
          model: parsed.data.model,
          reasoningEffort: parsed.data.reasoningEffort,
          agentProfile: selectedProfile?.id,
          ...runAccountBinding(selectedProfile),
          ...(parsed.data.freshContext ? { freshContext: true } : {}),
          // The user's own Continue: answers its card, or flags open cards as replied in chat.
          reply: parsed.data.askRequestId ? { askRequestId: parsed.data.askRequestId } : {},
          // Typed in the cockpit, not forwarded by a manager (resets the low-disk retry cap). "User
          // turn" means "no manager header": a local caller hitting the route directly counts too,
          // so it is no proof a person typed it.
          ...(!isManagerRequest(c) ? { userTurn: true } : {}),
        });
        const result = run.harness ? await withWorktreeMutation(c.get('project'), id, async () => continueRun(), true) : continueRun();
        if (!result.ok) return c.json({ error: result.error }, 409);
        // The user picked the agent by hand: the queue keeps it there through a usage limit.
        if ((parsed.data.agentProfile !== undefined || (parsed.data.runner !== undefined && parsed.data.runner !== runnerBefore))
          && !managerAgentTokenMatches(c.req.header(MANAGER_AGENT_HEADER)) && store.getRun(id)) {
          store.updateRun(id, { accountPinnedByUser: true });
        }
        return c.json((answered = { continued: true as const }));
      } catch (error) {
        if (!run.harness) throw error;
        return lifecycleError(c, error);
      } finally {
        if (receipt && 'settle' in receipt) receipt.settle(answered);
      }
    })

    // "Open in terminal" (spec 003): hand the session off to a real terminal —
    // in the task's worktree when it still exists (spec 006).
    .post('/runs/:id/open-in-cli', async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const id = c.req.param('id');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      if (c.get('project').manager.lifecycle?.isBlocked(id)) return c.json({ error: 'Resolve the pending worktree lifecycle operation before opening its environment' }, 409);
      // Hosted mode: there is no "my machine" to open a terminal on. The UI
      // hides the button when localHandoff is false — this is defense in depth.
      if (!capabilities().localHandoff) {
        return c.json(
          {
            error:
              'local handoff is disabled — this cockpit runs in hosted mode (CEZ_REMOTE); resume the session from a machine that has the checkout',
          },
          409,
        );
      }
      const sessionStep = [...run.steps].reverse().find((s) => s.sessionId);
      const sessionId = sessionStep?.sessionId;
      if (!sessionId) return c.json({ error: 'no agent session to resume' }, 409);
      if (sessionStep?.publicSessionId) return c.json({ error: 'Use Continue to open this session in cezar.' }, 409);
      // Gate the account `handoffEnv` launches on below: the session's own, default when it recorded none.
      const blocked = await providerActionError([providerForExistingRun(run)], {
        repoRoot,
        profileFor: () => sessionStep?.profileId ?? DEFAULT_AGENT_ACCOUNT_ID,
      });
      if (blocked) return c.json({ error: blocked }, 409);
      const cwd = run.worktreePath && existsSync(run.worktreePath) ? run.worktreePath : repoRoot;
      const command = resumeCommand(run.runner, sessionId);
      // Fails closed on an id we do not recognise — see resumeCommand (#431).
      if (!command) return c.json({ error: 'the recorded session id has an unexpected shape' }, 409);
      // The account that OWNS this session, not the project's current one (spec 2026-07-29).
      const account = await handoffEnv(run.runner ?? 'claude', sessionStep?.profileId);
      if ('error' in account) return c.json({ error: account.error }, 409);
      const fallback = handoffFallbackCommand(cwd, command, account.env);
      // Fail closed for the same reason as the session id: a terminal opened without the
      // account's config dir resumes nothing and says nothing about why.
      if (fallback === null) {
        return c.json({ error: 'this account\'s folder cannot be used in a terminal command' }, 409);
      }
      const opened = await openTerminal(cwd, command, account.env);
      if (!opened) {
        return c.json({ error: 'no terminal emulator found', command: fallback }, 409);
      }
      track('open_in', { label: 'resume_in_terminal' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json({ opened: true, command });
    })

    // Open a run's worktree (or the repo root) in the chosen local app.
    .post('/runs/:id/open-in', jsonZodValidator(openInSchema), async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const id = c.req.param('id');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      if (c.get('project').manager.lifecycle?.isBlocked(id)) return c.json({ error: 'Resolve the pending worktree lifecycle operation before opening its environment' }, 409);
      if (!capabilities().localHandoff) {
        return c.json(
          {
            error: 'local handoff is disabled — this cockpit runs in hosted mode (CEZ_REMOTE)',
          },
          409,
        );
      }
      // Follows the safeParse convention (#429); the downstream allowlist match is the real
      // injection guard, this just validates the shape.
      const parsedBody = { data: c.req.valid('json') };
      const { target, path: relPath } = parsedBody.data;
      // Telemetry counts an `open_in` only once it opened: `target` is free client text until
      // `openApp`/`agentCliRunner` matched it, and labels must stay a closed set.
      const trackOpened = (label: string) => track('open_in', { label }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      const dir = run.worktreePath && existsSync(run.worktreePath) ? run.worktreePath : repoRoot;

      // Diff pane "open in OS default app" (#365): one worktree file, opened with the platform's
      // default handler for its type — not a directory in the file manager (that's `finder`
      // above) and not a session takeover (editors/CLIs above). `path` is re-validated against
      // the worktree here regardless of what the schema allowed, so a stale/forged path can never
      // escape it.
      if (target === 'default') {
        if (!run.worktreePath || !existsSync(run.worktreePath)) {
          return c.json({ error: NO_WORKTREE }, 409);
        }
        if (!relPath) return c.json({ error: 'path required for the default-app target' }, 400);
        const result = await readWorktreePath(run.worktreePath, relPath);
        if (result.kind !== 'file') {
          return c.json(
            {
              error: result.kind === 'dir' ? `not a file: ${relPath}` : result.error,
            },
            409,
          );
        }
        // This route's whole contract is "preview an image in its default app", and containment
        // alone does not enforce it. Without this gate any regular file in the worktree — a
        // `.command`/`.desktop` an agent just wrote, an `.exe` — would be handed to the OS
        // launcher, which EXECUTES it. Not remotely reachable (random run ids, same-origin, local
        // mode), so: defense in depth.
        //
        // Deliberately `isOsOpenableImage`, NOT the raw route's `imageMimeType`: that list allows
        // SVG on the strength of an `<img>` + no-script CSP the OS launcher never applies (the
        // default `.svg` handler is usually a browser, which would run the file's `<script>`).
        if (!isOsOpenableImage(result.path)) {
          // Say which rule refused, in the route's own words — "limited to images" would be a lie
          // to someone holding an SVG, which IS an image and DOES preview inline.
          return c.json(
            {
              error: imageMimeType(result.path)
                ? `SVG can carry scripts, so it previews inline but is never handed to the OS: ${result.path}`
                : `opening in the default app is limited to images: ${result.path}`,
            },
            409,
          );
        }
        const filePath = join(run.worktreePath, result.path);
        const opened = await openFile(filePath);
        if (!opened) return c.json({ error: `could not open ${result.path}`, path: filePath }, 409);
        trackOpened('default');
        return c.json({ opened: true, path: filePath });
      }

      // Coding-agent CLI handoff (#cli-handoff, #402): open a terminal in the worktree that resumes
      // THIS run's session when the chosen CLI is the run's own runner (and a session exists), or
      // starts a fresh CLI there otherwise. Same terminal launcher the Terminal button uses.
      // Records that predate the runner choice carry no `runner` at all — they default to Claude
      // everywhere else (resumeCommand, the client's resumeHint/cliTargetResumes), so the match
      // check defaults the same way here; without it, a legacy run's own Claude CLI would never
      // resume its own session, only ever launch fresh.
      // A run the engine still owns never resumes: `sessionId` is seeded when the agent step STARTS
      // (workflows/run.ts), so a running/queued/waiting run already carries one, and resuming it
      // would attach a SECOND CLI process to the transcript the engine is actively writing. Those
      // picks launch the CLI fresh in the worktree — the same degradation as a cross-runner pick,
      // and what the client's cliTargetResumes now labels. Resume-after-finish is untouched.
      const cliRunner = agentCliRunner(target);
      if (cliRunner) {
        const engineOwnsSession = (run.status === 'running' || run.status === 'queued' || run.status === 'waiting') && !isIdleParked(run);
        const sessionStep = engineOwnsSession ? undefined : [...run.steps].reverse().find((s) => s.sessionId);
        const sessionId = sessionStep?.sessionId;
        // An id resumeCommand refuses (#431) degrades to a fresh CLI in the worktree,
        // exactly like a run that never recorded a session.
        const resume = sessionId && !sessionStep?.publicSessionId && cliRunner === (run.runner ?? 'claude') ? resumeCommand(cliRunner, sessionId) : null;
        // Gate the account the terminal opens on below: the session's for a resume, the project's otherwise.
        const blocked = await providerActionError([cliRunner], {
          repoRoot,
          profileFor: () => (resume ? sessionStep?.profileId ?? DEFAULT_AGENT_ACCOUNT_ID : undefined),
        });
        if (blocked) return c.json({ error: blocked }, 409);
        // The terminal this opens does not share our PATH (see `withResolvedClaudeBin`), so a
        // claude found off PATH by detection has to be named by absolute path here too —
        // otherwise the menu offers a handoff that opens on `command not found`.
        const command = withResolvedClaudeBin(resume ?? cliRunner, cliRunner);
        // BOTH branches carry the account (spec 2026-07-29-agent-profiles): a resume needs the
        // config dir that holds its session, and a FRESH CLI in this worktree should still open
        // on the account the project works under — otherwise "Open in → Claude CLI" quietly
        // hands the user a different subscription than every task in the same project uses.
        const account = resume
          ? await handoffEnv(cliRunner, sessionStep?.profileId)
          : await handoffEnv(cliRunner, undefined, repoRoot);
        if ('error' in account) return c.json({ error: account.error }, 409);
        const fallback = handoffFallbackCommand(dir, command, account.env);
        if (fallback === null) {
          return c.json({ error: 'this account\'s folder cannot be used in a terminal command' }, 409);
        }
        const opened = await openTerminal(dir, command, account.env);
        if (!opened) {
          return c.json({ error: 'no terminal emulator found', command: fallback }, 409);
        }
        trackOpened(`cli:${cliRunner}`);
        return c.json({ opened: true, path: dir, command });
      }

      const opened = await openApp(target, dir);
      if (!opened) return c.json({ error: `could not open ${target}`, path: dir }, 409);
      trackOpened(target);
      return c.json({ opened: true, path: dir });
    })

    // Handoff journal (spec 007): the per-task handoff.md as markdown. 404 only
    // when the task is unknown; a task without a (yet) seeded file returns ''.
    .get('/runs/:id/handoff', (c) => {
      const { store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      return c.text(store.readPublishedHandoff(run.id), 200, {
        'content-type': 'text/markdown; charset=utf-8',
      });
    })

    .get('/runs/:id/images/:file', (c) => {
      const { dataDir, store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      const file = basename(c.req.param('file'));
      const path = join(dataDir, 'runs', `${run.id}-images`, file);
      if (!existsSync(path)) return c.json({ error: 'not found' }, 404);
      try {
        return attachmentFileResponse(path, file);
      } catch {
        return c.json({ error: 'attachment is not readable' }, 404); // EPERM/EACCES: degrade, don't 500
      }
    })

    // Task diff (spec 006): what this run changed — its worktree vs its base.
    .get('/runs/:id/diff', async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      const kept = await reclaimedBranchOf(run, repoRoot);
      if (kept) return c.text(await branchDiff(repoRoot, run.baseBranch ?? 'HEAD', kept));
      if (!run.worktreePath || !existsSync(run.worktreePath)) {
        return c.text(run.worktreeReclaimedAt ? `(${RECLAIMED_WORKTREE})` : '(no worktree — this task ran directly in the repo working tree)');
      }
      return c.text(await worktreeDiff(run.worktreePath, run.baseBranch ?? 'HEAD'));
    })

    .get('/runs/:id/changes', async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      // A reclaimed tree's changes live on in its kept branch, as its commits and /diff do.
      const kept = await reclaimedBranchOf(run, repoRoot);
      if (kept) {
        const fromBranch = await collectBranchChanges(repoRoot, run.baseBranch ?? 'HEAD', kept);
        if (!fromBranch.ok) return c.json({ error: fromBranch.error }, 409);
        return c.json(fromBranch.changes);
      }
      const workingDirectory = workingDirectoryOf(run, repoRoot);
      if (!workingDirectory) return c.json({ error: run.worktreeReclaimedAt ? RECLAIMED_WORKTREE : NO_WORKTREE }, 409);
      const result = await collectChanges(workingDirectory, run.baseBranch ?? 'HEAD', {
        taskBranch: run.branch,
        // Anchors a repointed worktree at the branch as this run found it (#751).
        runStartedAt: run.startedAt,
        // A read-only GET against the user's real checkout must never modify its index.
        intentToAdd: run.worktreePath ? undefined : false,
        excludeCezarData: !run.worktreePath,
      });
      if (!result.ok) return c.json({ error: result.error }, 409);
      return c.json(result.changes);
    })

    // The run's own commits (<base>..HEAD on the worktree branch) — the Commits tab.
    .get('/runs/:id/commits', async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      const kept = await reclaimedBranchOf(run, repoRoot);
      if (kept) {
        const fromBranch = await collectRunCommits(repoRoot, run.baseBranch ?? 'HEAD', kept);
        if (!fromBranch.ok) return c.json({ error: fromBranch.error }, 409);
        return c.json({ commits: fromBranch.commits });
      }
      const workingDirectory = workingDirectoryOf(run, repoRoot);
      if (!workingDirectory) return c.json({ error: run.worktreeReclaimedAt ? RECLAIMED_WORKTREE : NO_WORKTREE }, 409);
      const result = await collectRunCommits(workingDirectory, run.baseBranch ?? 'HEAD');
      if (!result.ok) return c.json({ error: result.error }, 409);
      return c.json({ commits: result.commits });
    })

    // One of the run's commits, structured like the Changes tab (reuses collectCommitChanges).
    .get('/runs/:id/commit/:sha', async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      // A reclaimed task's commits live on in the shared object store: read them from the repo.
      const workingDirectory = (await reclaimedBranchOf(run, repoRoot)) ? repoRoot : workingDirectoryOf(run, repoRoot);
      if (!workingDirectory) return c.json({ error: run.worktreeReclaimedAt ? RECLAIMED_WORKTREE : NO_WORKTREE }, 409);
      const result = await collectCommitChanges(workingDirectory, c.req.param('sha'));
      if (!result.ok) return c.json({ error: result.error }, 409);
      return c.json(result.commit);
    })

    // The run's whole path index — `/repo/tree` against the task's worktree. Backs the ⌘P
    // palette's `#` file search (spec 2026-10-17-task-palette); `/runs/:id/files` serves the file.
    .get('/runs/:id/tree', async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      const workingDirectory = workingDirectoryOf(run, repoRoot);
      if (!workingDirectory) return c.json({ error: NO_WORKTREE }, 409);
      const result = await listRepoPaths(workingDirectory);
      if (!result.ok) return c.json({ error: result.error }, 409);
      return c.json({ paths: result.paths, truncated: result.truncated });
    })

    // Run artifacts (spec 2026-10-22-html-artifacts-and-impact § Serving): what the agent wrote
    // into `.ai/cezar/artifacts/<runId>/`, listed fresh on every request.
    .get('/runs/:id/artifacts', paramZodValidator(runIdParamSchema), async (c) => {
      const { dataDir, store } = c.get('project');
      const { id } = c.req.valid('param');
      if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
      return c.json(await scanArtifacts(artifactsDir(dataDir, id)));
    })

    // One artifact's bytes. `findArtifact` (the scan's own rules, uncapped) is the traversal guard:
    // only regular, non-dot files at the top or in a real folder, never through a symlink.
    // `?v=<n>` serves kept revision n (spec R4) from `.versions/<n>/`, same guard, same headers.
    .get('/runs/:id/artifacts/:name', paramZodValidator(artifactNameParamSchema), queryZodValidator(artifactFileQuerySchema), async (c) => {
      const { id, name } = c.req.valid('param');
      const { v, picker, parent, focus } = c.req.valid('query');
      return serveArtifact(c, id, name, v, picker, parent, focus);
    })

    // A file one folder down, at the URL a page's relative `<img src="shots/a.png">` resolves to.
    .get('/runs/:id/artifacts/:dir/:name', paramZodValidator(artifactNestedParamSchema), queryZodValidator(artifactFileQuerySchema), async (c) => {
      const { id, dir, name } = c.req.valid('param');
      const { v, picker, parent, focus } = c.req.valid('query');
      return serveArtifact(c, id, `${dir}/${name}`, v, picker, parent, focus);
    })

    // Assess Impact (spec 2026-10-22-html-artifacts-and-impact § Serving): the server resolves and
    // pins the subject (`impact/launch.ts`), then starts the `assess-impact` workflow on it.
    .post('/impact', jsonZodValidator(startImpactSchema), async (c) => {
      const { root: repoRoot, store, manager } = c.get('project');
      const body = c.req.valid('json');
      if (agentModelsLocked(repoRoot) && body.model?.trim()) return c.json({ error: AGENT_MODELS_LOCKED_ERROR }, 409);
      const workflow = (await loadWorkflows(repoRoot)).workflows.find((w) => w.name === ASSESS_IMPACT_WORKFLOW.name) ?? ASSESS_IMPACT_WORKFLOW;
      const fallback = body.runner ?? (await loadConfig(repoRoot)).defaultRunner;
      const admitted = await taskAdmissionProfile(repoRoot, fallback, body.agentProfile);
      const profile = 'profile' in admitted ? admitted.profile : undefined;
      const selectedProfile = body.agentProfile !== undefined || profile?.apiKeyAccount ? profile : undefined;
      const blocked = await providerActionError(providersRequiredByWorkflow(workflow, fallback), {
        repoRoot,
        profileFor: (provider) => (provider === fallback ? selectedProfile?.id ?? body.agentProfile : undefined),
      });
      if (blocked) return c.json({ error: blocked }, 409);
      if ('error' in admitted) return c.json({ error: admitted.error }, 400);
      const resolved = await resolveImpactSubject(repoRoot, body.subject);
      if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);
      const { launch } = resolved;
      const run = manager.startRun(workflow, {
        task: launch.task,
        model: body.model,
        runner: selectedProfile ? fallback : body.runner,
        agentProfile: selectedProfile?.id,
        ...runAccountBinding(selectedProfile),
        subject: launch.subject,
        ...(launch.forkRef ? { forkRef: launch.forkRef } : {}),
        deviceSid: deviceSid(c.req.header('x-cezar-sid')),
      });
      if (launch.note) store.appendEvent(run.id, { type: 'note', message: launch.note });
      return c.json({ runId: run.id }, 201);
    })

    // "Open impact" for a PR or a spec: the newest run with that subject, its artifacts, and
    // whether the subject moved since (`stale`, null when it cannot be told).
    .get('/artifacts', queryZodValidator(artifactsBySubjectQuerySchema), async (c) => {
      const { root: repoRoot, dataDir, store } = c.get('project');
      const run = newestSubjectRun(store.listRuns(), parseSubjectQuery(c.req.valid('query').subject));
      if (!run?.subject) {
        const none: RunArtifact[] = [];
        return c.json({ run: null, subject: null, artifacts: none, truncated: false as boolean, stale: null });
      }
      const [listing, stale] = await Promise.all([
        scanArtifacts(artifactsDir(dataDir, run.id)),
        subjectStale(repoRoot, run.subject),
      ]);
      return c.json({
        run: { id: run.id, status: run.status, title: run.titleSummary ?? run.title, createdAt: run.createdAt },
        subject: run.subject,
        artifacts: listing.artifacts,
        truncated: listing.truncated,
        ...(listing.versions?.length ? { versions: listing.versions } : {}),
        stale,
      });
    })

    // The project Assets page (spec 2026-10-22-html-artifacts-and-impact, Phase 3). A PR's head is
    // read from cache only: a list route never calls GitHub, so an uncached PR is `stale: null`.
    .get('/assets', async (c) => {
      const { root: repoRoot, dataDir, store } = c.get('project');
      const listing = await listProjectAssets(dataDir, store.listRuns(), (subject) =>
        subjectStale(repoRoot, subject, { prHeadSha: async (root, number) => forgeTasks(root).peekPrHeadSha(number) ?? null }),
      );
      return c.json(listing);
    })

    // Files tab: directory listing (path omitted or a dir) or file content
    // (size-capped, binary flagged). Traversal-safe — readWorktreePath rejects
    // anything escaping the worktree. `raw=1` (R5 Step 1.6) serves the BYTES of
    // image files only, for the preview's inline <img> — never HTML/JS/etc., so
    // no worktree file can become a same-origin document, and never past the
    // size cap. The no-script CSP neutralizes SVG opened as a top-level URL.
    //
    // An `Accept` that asks for images reaches the same raw branch without the flag — which is
    // what an `<img>` sends — while the flag still wins whenever it is present and `*<slash>*`
    // (every `fetch`) still gets the JSON listing. See `negotiate`.
    .get('/runs/:id/files', queryZodValidator(z.object({ path: queryValue, raw: queryValue, rev: queryValue.refine((v) => v === undefined || isCommitSha(v), 'rev must be a full commit sha') })), async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const query = c.req.valid('query');
      c.header('vary', 'Accept');
      const wantsRaw =
        query.raw !== undefined
          ? query.raw === '1'
          : negotiate(c.req.header('accept'), FILE_FORMATS) === 'image/*';
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      const workingDirectory = workingDirectoryOf(run, repoRoot);
      if (!workingDirectory) return c.json({ error: NO_WORKTREE }, 409);
      // `rev` (a full sha, the changes payload's `baseSha`) serves an image's OLD side from git —
      // the before of a modified image, the only picture of a deleted one. Bytes only.
      if (query.rev !== undefined) {
        if (!wantsRaw) return c.json({ error: 'rev is only served as raw image bytes' }, 409);
        const old = await readImageAtRev(workingDirectory, query.rev, query.path ?? '');
        if (old.kind === 'refused') return c.json({ error: old.error }, 409);
        return c.body(new Uint8Array(old.bytes).buffer as ArrayBuffer, 200, {
          'content-type': old.mime,
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          // Addressed by content: the same sha and path are the same bytes forever.
          'cache-control': 'private, max-age=31536000, immutable',
        });
      }
      // A worktree-off run browses the REAL checkout: apply `/repo/files`' index guard so ignored
      // files (`.env`, `.ai/cezar/` state and webhook keys) stay unreadable here too.
      let indexed: { files: Set<string>; dirs: Set<string> } | undefined;
      if (run.worktree === false) {
        const index = await listRepoPaths(workingDirectory, Number.MAX_SAFE_INTEGER);
        if (!index.ok) return c.json({ error: index.error }, 409);
        indexed = { files: new Set(index.paths), dirs: new Set(['']) };
        for (const path of index.paths) {
          for (let cut = path.indexOf('/'); cut !== -1; cut = path.indexOf('/', cut + 1)) indexed.dirs.add(path.slice(0, cut));
        }
        // Checked before touching the disk too, so a missing ignored path answers exactly like a present one.
        const requested = posix.normalize(query.path || '.').replace(/^\.\/?$/, '').replace(/\/+$/, '');
        if (!indexed.files.has(requested) && !indexed.dirs.has(requested)) {
          return c.json({ error: `path is not in the repository index: ${query.path}` }, 409);
        }
      }
      const result = await readWorktreePath(workingDirectory, query.path ?? '');
      if (result.kind === 'invalid' || result.kind === 'missing') {
        return c.json({ error: result.error }, 409);
      }
      // One message for ignored and absent alike, as in `/repo/files`: never disclose an ignored path.
      if (indexed && !(result.kind === 'dir' ? indexed.dirs : indexed.files).has(result.path)) {
        return c.json({ error: `path is not in the repository index: ${query.path}` }, 409);
      }
      if (result.kind === 'dir') {
        const visible = indexed;
        const prefix = result.path ? `${result.path}/` : '';
        const entries = visible
          ? result.entries.filter((entry) => (entry.type === 'file' ? visible.files : visible.dirs).has(prefix + entry.name))
          : result.entries;
        return c.json({
          // `as const` or the literal widens to `string` during Hono's route-type inference,
          // which erases the discriminant a consumer narrows on — `entry.type === 'dir'` then
          // leaves `never` and every field access on it fails. The wire was always 'dir'.
          type: 'dir' as const,
          path: result.path,
          entries,
        });
      }
      if (wantsRaw) {
        const mime = imageMimeType(result.path);
        if (mime === null || result.tooLarge) {
          // `?raw=1` ASKED for bytes, so it hears why it cannot have them — that 409 and its
          // wording are the protected surface (§2). An `Accept` is only a preference, so a
          // resource with no image representation falls THROUGH to the JSON answer below rather
          // than turning a browser's navigation to a text file into an error.
          if (query.raw !== undefined) {
            const error =
              mime === null
                ? `raw serving is limited to images: ${result.path}`
                : `file too large to serve raw (${result.size} bytes): ${result.path}`;
            return c.json({ error }, 409);
          }
        } else {
          const bytes = await readFile(join(workingDirectory, result.path));
          return c.body(new Uint8Array(bytes).buffer as ArrayBuffer, 200, {
            'content-type': mime,
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          });
        }
      }
      return c.json({
        type: 'file' as const,
        path: result.path,
        size: result.size,
        binary: result.binary,
        tooLarge: result.tooLarge,
        ...(result.content !== undefined ? { content: result.content } : {}),
      });
    })

    .post('/runs/:id/git/commit', jsonZodValidator(gitCommitSchema), async (c) => {
      const project = c.get('project');
      const { store } = project;
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      const parsed = { data: c.req.valid('json') };
      let result;
      try {
        result = await withWorktreeMutation(project, run.id, async () => {
          const reviewed = checkHarnessPublication(project, run.id);
          if (reviewed) {
            return { ok: true as const, sha: commitHarnessHandoff(reviewed.worktree, reviewed.pin, reviewed, parsed.data.message) };
          }
          const worktree = worktreeOf(run);
          return worktree ? commitAll(worktree, parsed.data.message) : { ok: false as const, error: NO_WORKTREE };
        }, Boolean(run.harness));
      }
      catch (error) { return lifecycleError(c, error); }
      if (!result.ok) return c.json({ error: result.error }, 409);
      return c.json({ committed: true, sha: result.sha });
    })

    .post('/runs/:id/git/push', async (c) => {
      const project = c.get('project');
      const { root: repoRoot, store } = project;
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      let result;
      try {
        result = await withWorktreeMutation(project, run.id, async () => {
          const reviewed = checkHarnessPublication(project, run.id);
          if (reviewed?.state === 'staged') throw new Error('Commit the reviewed handoff before pushing.');
          const worktree = reviewed?.worktree ?? worktreeOf(run);
          return worktree ? pushCurrentBranch(worktree, {
            leaseRewrites: true,
            baseBranch: run.baseBranch,
            ...(reviewed ? { reviewed: { branch: reviewed.pin.branch, sha: reviewed.head } } : {}),
          }) : { ok: false as const, error: NO_WORKTREE };
        }, Boolean(run.harness));
      }
      catch (error) { return lifecycleError(c, error); }
      if (!result.ok) return c.json({ error: result.error }, 409);
      // A push is the event that changes what the chips say about this task's pull requests —
      // its checks start again, and its MERGEABILITY is recomputed from scratch. Both are cached
      // per number, so without this the cockpit would keep showing the pre-push answer (up to a
      // minute of "Ready to merge" for a branch that has just been rewritten) about a push the
      // user watched this server make.
      for (const number of runPrNumbers(run)) forgeStatuses(repoRoot).forgetRef(number);
      return c.json({
        pushed: true,
        branch: result.branch,
        remote: result.remote,
        upstreamSet: result.upstreamSet,
      });
    })

    // What the worktree holds that has not left it, and what its base has that it lacks — drives
    // the header's one git button (Commit and push, Push, Update branch). Read-only.
    .get('/runs/:id/git/status', async (c) => {
      const { store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      const worktree = worktreeOf(run);
      // An in-place write task answers for the checkout itself, against its upstream (spec
      // 2026-10-20-trunk-based-projects) — its git step is Commit to the base branch.
      const inPlace = !worktree && run.worktree === false && !run.readOnly;
      if (!worktree && !inPlace) return c.json({ error: NO_WORKTREE }, 409);
      const result: GitStatusResult = worktree
        ? await worktreeGitStatus(worktree, run.baseBranch)
        : await checkoutGitStatus(c.get('project').root);
      if (!result.ok) return c.json({ error: result.error }, 409);
      const { baseRemote, baseTracked } = result;
      const body: GitStatusResponse = {
        uncommitted: result.uncommitted,
        unpushed: result.unpushed,
        behind: result.behind,
        ahead: result.ahead,
        ...(baseRemote ? { baseRemote, baseTracked: baseTracked === true } : {}),
      };
      return c.json(body);
    })

    // Draft PR from the review gate (spec 009): final autosave → push →
    // `gh pr create --draft`; on success the run completes as done with the PR
    // badge. Failures come back as 409 with a `manual` merge command the GUI
    // shows next to the toast. CEZ_DRY_RUN=1 fakes the URL (no push, no gh).
    .post('/runs/:id/pr', jsonZodValidator(createPrSchema, { absent: ({}) }), async (c) => {
      const project = c.get('project');
      const { root: repoRoot, dataDir, store, manager } = project;
      const draft = c.req.valid('json').draft ?? true;
      const id = c.req.param('id');
      if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
      if (manager.isActive(id)) return c.json({ error: 'run is still active — wait for the review gate' }, 409);
      const run = (await withRestoredWorktree(c.get('project'), store.getRun(id)))!;
      // A pull-request head run's branch holds the whole foreign PR under this run's changes: a
      // draft PR from it into the default base would re-propose that PR (spec
      // 2026-10-06-agentic-e2e-checks Phase 3). Refused until publishing back is designed.
      if (run.prHead) {
        return c.json(
          { error: `this run verified pull request #${run.prHead.number}; publishing its changes is not supported yet` },
          409,
        );
      }
      if (!run.worktreePath || !existsSync(run.worktreePath) || !run.branch) {
        return c.json(
          {
            error: run.worktreeReclaimedAt ? RECLAIMED_WORKTREE : 'no worktree/branch to publish — this task ran in the repo working tree',
          },
          400,
        );
      }
      // An impact run that changed nothing has nothing to propose (spec 2026-10-22 Q11).
      if (run.subject && assessedWithoutChanges(run, await worktreeDiff(run.worktreePath, run.baseBranch ?? 'HEAD'))) {
        return c.json({ error: 'this task assessed impact and changed nothing — there is no pull request to open' }, 409);
      }
      // One publish per run at a time: a cockpit re-asking after its response was lost (telemetry
      // 9119d21a) joins the publish still running instead of racing its autosave commit and push.
      const key = `${dataDir}\0${id}`;
      const sid = deviceSid(c.req.header('x-cezar-sid'));
      let publish = prPublishes.get(key);
      if (!publish) {
        const branch = run.branch;
        const create = async () => {
          const reviewed = checkHarnessPublication(project, id);
          const reviewedSha = reviewed && commitHarnessHandoff(
            reviewed.worktree, reviewed.pin, reviewed, reviewed.stage.suggestedCommit ?? `cezar: ${run.title}`,
          );
          const outcome = await forgeTasks(repoRoot).createPR({
            run: { ...run, task: store.redactRunText(id, run.task) },
            handoffText: reviewed?.stage.prBody ? store.redactRunText(id, reviewed.stage.prBody) : store.readPublishedHandoff(id),
            draft,
            ...(reviewedSha ? { reviewedSha } : {}),
          });
          if (!outcome.ok) return outcome;
          // A number the cockpit asked about BEFORE the pull request existed is cached as "this
          // repository has no such number" — which is exactly what a `CEZ:PR=901` marker declared
          // ahead of the push looks like. It exists now.
          const createdNumber = refNumberFromUrl(outcome.url);
          if (createdNumber !== null) forgeStatuses(repoRoot).forgetRef(createdNumber);
          track('pr_opened', { label: draft ? 'draft' : 'ready' }, { sid });
          store.updateRun(id, {
            pullRequestUrl: outcome.url,
            status: 'done',
            completionReason: 'pr_opened',
            finishedAt: run.finishedAt ?? new Date().toISOString(),
          });
          store.appendEvent(id, {
            type: 'note',
            message: `${outcome.updated ? 'PR updated' : draft ? 'draft PR created' : 'PR created'}: ${outcome.url}${outcome.dryRun ? ' (dry run — no real PR)' : ''}`,
          });
          if (run.harness) releaseLedgerIssueClaim(dataDir, id);
          return outcome;
        };
        // The harness must retain its verified branch until publishing and its status update finish.
        publish = withWorktreeMutation(project, id, create, Boolean(run.harness))
          .then((outcome) => ({ outcome, branch }))
          .finally(() => prPublishes.delete(key));
        prPublishes.set(key, publish);
      }
      let published: Awaited<typeof publish>;
      try {
        published = await publish;
      } catch (error) { return lifecycleError(c, error); }
      const { outcome, branch } = published;
      if (!outcome.ok) {
        return c.json({ error: outcome.error, manual: `git merge ${branch}` }, 409);
      }
      return c.json({ url: outcome.url, dryRun: outcome.dryRun, ...(outcome.updated ? { updated: true as const } : {}) }, 201);
    })

    // Create PR by the task's agent: once its turn ends, the PR it opened is found by branch and
    // recorded, even if the agent never declared `CEZ:PR`. Best-effort; the status stays.
    .post('/runs/:id/pr/adopt', async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const id = c.req.param('id');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      if (run.pullRequestUrl) return c.json({ found: true as const, url: run.pullRequestUrl });
      // A reclaimed task's branch is still in the repo, so its PR can be found without a worktree.
      const hasBranch = Boolean(worktreeOf(run) ?? (await reclaimedBranchOf(run, repoRoot)));
      const forge = forgeTasks(repoRoot);
      const target = hasBranch ? await forge.resolvePrTarget(run) : null;
      const pr = target ? await forge.findBranchPr(target) : null;
      if (!pr) return c.json({ found: false as const });
      forgeStatuses(repoRoot).forgetRef(pr.number);
      // Unlike `POST /pr`, the status stays: the agent's session, not the cockpit, owns the run.
      store.updateRun(id, { pullRequestUrl: pr.url });
      store.appendEvent(id, { type: 'note', message: `PR opened by the agent: ${pr.url}` });
      track('pr_opened', { label: 'agent' }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json({ found: true as const, url: pr.url });
    })

    // Archived tasks keep their worktree for inspection; this is the explicit
    // "🧹 Remove worktree" cleanup (spec 006).
    .post('/runs/:id/remove-worktree', async (c) => {
      const { root: repoRoot, dataDir, store, manager } = c.get('project');
      const id = c.req.param('id');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      if (manager.isActive(id)) return c.json({ error: 'run is active — cancel it first' }, 409);
      const inUse = await worktreeRemovalBlocker(id, run.worktreePath);
      if (inUse) return c.json({ error: inUseRefusal(inUse) }, 409);
      try {
        return await legacyWorktreeMutation(c.get('project'), id, async () => {
          // A shell must not outlive the directory it is standing in (spec §6).
          stopTaskProcesses(id);
          await removeTaskWorktree(repoRoot, run);
          store.updateRun(id, { worktreePath: undefined, branch: undefined });
          if (run.harness) releaseLedgerIssueClaim(dataDir, id);
          if (run.prHead) await manager.sweepPrHeadRefs();
          return c.json({ removed: true });
        });
      } catch (error) { return lifecycleError(c, error); }
    })

    .delete('/runs/:id', async (c) => {
      const id = c.req.param('id');
      try {
        const result = await deleteRunRecord(c.get('project'), id);
        if ('error' in result) return result.code === 404 ? c.json({ error: result.error }, 404) : c.json({ error: result.error }, 409);
        track('task_deleted', { label: result.status }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
        return c.json({ deleted: true });
      } catch (error) { return lifecycleError(c, error); }
    });

  // ---- chained family: in-task drafts (project-scoped) ----------------------
  /**
   * Unsent composer text and attachments, per run and per surface (#939, spec
   * `.ai/specs/2026-08-30-thread-composer-draft-persistence.md`).
   *
   * Its own family and its own files (`.ai/cezar/drafts/`) rather than a key in `ui-state.json`:
   * that PUT is capped at 128 KiB, merges shallowly, and is read whole on every cockpit load —
   * none of which survives a 20 MB attachment draft. `runs/drafts.ts` owns the files; this owns
   * the status codes. Every route 404s on an unknown run, so a draft can never outlive its task
   * through this surface.
   *
   * The `:surface` param is validated as MIDDLEWARE (`draftSurfaceParamSchema`), not interpolated:
   * it reaches the filesystem as a path segment.
   */
  /**
   * A task's saved workspace layouts (spec `.ai/specs/2026-10-07-task-workspace.md` §5.3:
   * "Persist named layouts per task ON THE CEZAR HOST THAT OWNS THE TASK").
   *
   * Its own family and its own files (`.ai/cezar/layouts/`), for the same reason drafts got
   * theirs: this is per-run state whose lifetime is the run's, so deleting a task is one `rm`
   * rather than a key to find in a shared bag. Both routes 404 on an unknown run, so layouts can
   * never outlive their task through this surface.
   *
   * There is no DELETE: §5.3 removes layouts only when the task itself is permanently deleted,
   * which the run-delete route does directly. Emptying the workspace is a PUT of an empty list.
   * The store keeps `null` and `[]` apart because they are different facts on disk; the COCKPIT
   * opens a fresh `Czat` for both, which is §5.3's rule for a task whose layouts were all
   * deleted.
   */
  const layoutRoutes = new Hono<ProjectApiEnv>()
    .get('/runs/:id/layouts', paramZodValidator(runIdParamSchema), (c) => {
      const { dataDir, store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      return c.json(workspaceLayoutsResponseSchema.parse({ layouts: readRunLayouts(dataDir, run.id) }));
    })

    .put(
      '/runs/:id/layouts',
      paramZodValidator(runIdParamSchema),
      jsonZodValidator(workspaceLayoutsSchema),
      (c) => {
        const { dataDir, store } = c.get('project');
        const run = store.getRun(c.req.param('id'));
        if (!run) return c.json({ error: 'not found' }, 404);
        const value = c.req.valid('json');
        if (!writeRunLayouts(dataDir, run.id, value)) {
          // A read-only home or a full disk. The cockpit keeps working from memory for the rest
          // of the visit rather than losing the layout the user is looking at.
          return c.json({ error: 'could not save layouts on this host' }, 409);
        }
        return c.json(workspaceLayoutsResponseSchema.parse({ layouts: value }));
      },
    );

  const draftRoutes = new Hono<ProjectApiEnv>()
    .get('/runs/:id/drafts', paramZodValidator(runIdParamSchema), (c) => {
      const { dataDir, store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      return c.json(readRunDrafts(dataDir, run.id));
    })

    .get(
      '/runs/:id/review-threads',
      paramZodValidator(runIdParamSchema),
      queryZodValidator(githubReviewThreadsQuerySchema),
      async (c) => {
        const { root, store } = c.get('project');
        const run = store.getRun(c.req.valid('param').id);
        if (!run) return c.json({ error: 'not found' }, 404);
        return c.json(await forgeReviews(root).threads(run, c.req.valid('query').prUrl));
      },
    )

    .put(
      '/runs/:id/drafts/:surface',
      paramZodValidator(draftSurfaceParamSchema),
      jsonZodValidator(setRunDraftInputSchema),
      (c) => {
        const { dataDir, store } = c.get('project');
        const { id, surface } = c.req.valid('param');
        const run = store.getRun(id);
        if (!run) return c.json({ error: 'not found' }, 404);
        const body = c.req.valid('json');
        // An empty write DELETES — the "cleared when emptied" policy is the store's, so a
        // non-cockpit client obeys it too.
        const result = writeRunDraftSurface(dataDir, run.id, surface, body);
        if (!result.ok) return c.json({ error: result.error }, 400);
        return c.json(result.entry);
      },
    )

    .delete('/runs/:id/drafts/:surface', paramZodValidator(draftSurfaceParamSchema), (c) => {
      const { dataDir, store } = c.get('project');
      const { id, surface } = c.req.valid('param');
      const run = store.getRun(id);
      if (!run) return c.json({ error: 'not found' }, 404);
      deleteRunDraftSurface(dataDir, run.id, surface);
      const body: DeleteDraftResponse = { deleted: true };
      return c.json(body);
    })

    // Attachments upload when they are ATTACHED, not when the message is sent (the Slack move) —
    // which is what makes images-in-drafts cheap: the bytes cross the wire once, on paste, and
    // the draft record only ever references them. Rides the global 32 MiB body limit like
    // `POST /runs/:id/messages`; `UI_STATE_BODY_LIMIT` is deliberately not in this path.
    .post(
      '/runs/:id/drafts/:surface/images',
      paramZodValidator(draftSurfaceParamSchema),
      jsonZodValidator(draftImageInputSchema),
      (c) => {
        const { dataDir, store } = c.get('project');
        const { id, surface } = c.req.valid('param');
        const run = store.getRun(id);
        if (!run) return c.json({ error: 'not found' }, 404);
        // The composer screens this before it ever reaches here; the route re-checks so a client
        // that is not the composer cannot bypass the cap.
        const held = countRunDraftImages(dataDir, run.id, surface);
        if (held >= DRAFT_MAX_IMAGES) {
          return c.json({ error: `at most ${DRAFT_MAX_IMAGES} images per draft` }, 400);
        }
        const body = c.req.valid('json');
        const result = writeRunDraftImage(dataDir, run.id, body);
        if (!result.ok) return c.json({ error: result.error }, 400);
        return c.json(result.image);
      },
    )

    // `:surface` is validated (it is a path segment) but deliberately NOT used to scope the
    // lookup on these two: a blob is minted before any draft record names it, so scoping by
    // surface would 404 the thumbnail the user just pasted and orphan its bytes when they remove
    // it again. The run id is what scopes an attachment; the surface is here for URL symmetry.
    .get(
      '/runs/:id/drafts/:surface/images/:imageId',
      paramZodValidator(draftImageParamSchema),
      (c) => {
        const { dataDir, store } = c.get('project');
        const { id, imageId } = c.req.valid('param');
        const run = store.getRun(id);
        if (!run) return c.json({ error: 'not found' }, 404);
        const image = readRunDraftImage(dataDir, run.id, imageId);
        if (!image) return c.json({ error: 'not found' }, 404);
        return c.json(image);
      },
    )

    .delete(
      '/runs/:id/drafts/:surface/images/:imageId',
      paramZodValidator(draftImageParamSchema),
      (c) => {
        const { dataDir, store } = c.get('project');
        const { id, imageId } = c.req.valid('param');
        const run = store.getRun(id);
        if (!run) return c.json({ error: 'not found' }, 404);
        deleteRunDraftImage(dataDir, run.id, imageId);
        const body: DeleteDraftResponse = { deleted: true };
        return c.json(body);
      },
    );

  // ---- parallel variants (spec 010) -----------------------------------------

  const groupRuns = (store: RunStore, groupId: string): RunRecord[] =>
    store
      .listRuns()
      .filter((r) => r.groupId === groupId)
      .sort((a, b) => (a.variant ?? '').localeCompare(b.variant ?? ''));

  // ---- chained family: variant groups (project-scoped) ----
  const groupsRoutes = new Hono<ProjectApiEnv>()
    .get('/groups/:groupId', async (c) => {
      const { store } = c.get('project');
      const runs = groupRuns(store, c.req.param('groupId'));
      if (runs.length === 0) return c.json({ error: 'not found' }, 404);
      const detailed = await Promise.all(
        runs.map(async (r): Promise<GroupVariant> => ({
          id: r.id,
          variant: r.variant ?? '?',
          title: r.title,
          status: r.status,
          archived: r.archived,
          tokensUsed: r.tokensUsed,
          ...(r.inputTokens !== undefined ? { inputTokens: r.inputTokens } : {}),
          ...(r.outputTokens !== undefined ? { outputTokens: r.outputTokens } : {}),
          ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}),
          diffStat:
            r.worktreePath && existsSync(r.worktreePath)
              ? await worktreeDiffStat(r.worktreePath, r.baseBranch ?? 'HEAD')
              : '',
          handoffExcerpt: handoffProgressExcerpt(store.readPublishedHandoff(r.id)),
        })),
      );
      return c.json({
        groupId: c.req.param('groupId'),
        runs: detailed,
      } satisfies GroupResponse);
    })

    // "Pick this one": the winner rests at `review` (spec 009 takes it from
    // there — send back / draft PR / finish); the losers are cancelled if
    // alive, archived, and their worktrees + branches removed.
    .post('/groups/:groupId/pick', jsonZodValidator(pickSchema), async (c) => {
      const { root: repoRoot, dataDir, store, manager } = c.get('project');
      const runs = groupRuns(store, c.req.param('groupId'));
      if (runs.length === 0) return c.json({ error: 'not found' }, 404);
      const parsed = { data: c.req.valid('json') };
      const winner = runs.find((r) => r.id === parsed.data.runId);
      if (!winner) return c.json({ error: 'runId is not part of this group' }, 404);
      if (manager.isActive(winner.id)) {
        return c.json({ error: 'this variant is still active — wait for it to finish first' }, 409);
      }

      // Winner: a non-review terminal state with a non-empty diff flips to
      // `review` (the settleSuccess rule) — but only when the review gate applies
      // (#489): it is enabled (`reviewGateEnabled`, default off) AND the winner is
      // not autonomous. An autonomous / gate-off winner keeps its `done` state with
      // the diff left in the worktree; an empty diff (or no worktree) stays too.
      if (
        winner.status !== 'review' &&
        winner.worktreePath &&
        existsSync(winner.worktreePath) &&
        winner.autonomous !== true &&
        reviewGateEnabled(await loadConfig(repoRoot))
      ) {
        const diff = await worktreeDiff(winner.worktreePath, winner.baseBranch ?? 'HEAD');
        if (diff.trim().length > 0 && !diff.startsWith('(diff failed')) {
          store.updateRun(winner.id, { status: 'review' });
        }
      }
      const losers = runs.filter((r) => r.id !== winner.id);
      store.appendEvent(winner.id, {
        type: 'lifecycle',
        message: `picked from ${runs.length} variants — ${losers.length} other variant(s) archived`,
      });
      appendHandoffHeartbeat(dataDir, winner.id, `picked from ${runs.length} variants`);

      for (const loser of losers) {
        let removed = false;
        let cleanupError: string | undefined;
        // A shell must not outlive the directory it is standing in (spec §6).
        stopTaskProcesses(loser.id);
        try {
          const operation = manager.lifecycle ? await manager.lifecycle.discardVariant(loser.id) : null;
          if (!operation) {
            if (manager.cancelAndWait) {
              if (!await manager.cancelAndWait(loser.id)) throw new Error('Variant process has not exited; worktree retained');
            } else if (manager.isActive(loser.id)) {
              manager.cancel(loser.id);
              throw new Error('Variant cancellation requested; worktree retained until process exit is confirmed');
            }
            // After the cancel: the variant's own agent and shells were the last to stand in it.
            const busy = loser.worktreePath && existsSync(loser.worktreePath) ? await worktreeInUseAfterStop(loser.worktreePath) : null;
            if (busy) throw new Error(inUseRefusal(busy));
            if (loser.worktreePath) await legacyWorktreeMutation(c.get('project'), loser.id, () => removeWorktree(repoRoot, loser.worktreePath!, loser.branch));
            removed = !loser.worktreePath || !existsSync(loser.worktreePath);
            if (!removed) throw new Error('Worktree removal did not complete');
            store.updateRun(loser.id, { worktreePath: undefined, branch: undefined });
          }
        } catch (error) { cleanupError = error instanceof Error ? error.message : 'Cleanup needs attention'; }
        store.setArchived(loser.id, true);
        store.appendEvent(loser.id, {
          type: 'lifecycle',
          message: `variant ${winner.variant ?? '?'} was picked — this variant is archived; ${removed ? 'its worktree was removed' : cleanupError ? `cleanup needs attention: ${cleanupError}` : 'worktree cleanup is queued'}`,
        });
      }
      if (losers.some((loser) => loser.prHead)) await manager.sweepPrHeadRefs();
      // Spread: `getRun` may answer undefined, and an undefined VALUE is dropped by
      // JSON.stringify — so writing the key unconditionally typed the route as sending a key it
      // does not. contract/workflows.ts says `.optional()`, which is what a client receives.
      const picked = store.getRun(winner.id);
      return c.json({ ...(picked !== undefined ? { winner: picked } : {}) });
    });

  // ---- chained family: open-targets (project-scoped) ----
  const openTargetsRoutes = new Hono<ProjectApiEnv>()
    .get('/open-targets', (c) => c.json({ targets: capabilities().localHandoff ? detectOpenTargets() : [] }))

    // Open the PROJECT ROOT itself (Settings → "Project folder" → Open with). The run route
    // above opens a task worktree and needs a run to name one; this is the repo the cockpit is
    // scoped to, which the scope middleware has already resolved — so no path is accepted from
    // the client and there is nothing to contain.
    .post('/open-in', jsonZodValidator(openProjectInSchema), async (c) => {
      const { root } = c.get('project');
      if (!capabilities().localHandoff) {
        return c.json(
          { error: 'local handoff is disabled — this cockpit runs in hosted mode (CEZ_REMOTE)' },
          409,
        );
      }
      const { target } = c.req.valid('json');
      // Refused here rather than left to the menu, on the same principle as the accounts route:
      // a `cli:<runner>` handoff would START AN AGENT in the checkout everything else runs in a
      // worktree to protect. Which app APPLIES is a property of the route, not of one client.
      if (agentCliRunner(target) !== null) {
        return c.json({ error: 'agent CLIs open a task worktree, not the project folder' }, 400);
      }
      if (!detectOpenTargets().some((candidate) => candidate.id === target)) {
        return c.json({ error: `no such app on this machine: ${target}` }, 400);
      }
      const opened = await openApp(target, root);
      if (!opened) return c.json({ error: `could not open ${target}`, path: root }, 409);
      // After the allowlist and the open: a closed label set (see the run route above).
      track('open_in', { label: `project:${target}` }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return c.json({ opened: true as const, path: root });
    });

  // ---- session git view (redesign R5 Step 1.2 — §"Git/session API additions").
  // Structured sibling of the text-blob /diff above (which stays untouched —
  // protected surface). Isolated runs read their worktree; worktree-off runs
  // read the repo checkout they executed in. Every predictable git failure
  // degrades to 409 + human-readable reason, 404 only for unknown ids.
  const worktreeOf = (run: RunRecord): string | null =>
    run.worktreePath && existsSync(run.worktreePath) ? run.worktreePath : null;
  const workingDirectoryOf = (run: RunRecord, repoRoot: string): string | null =>
    run.worktree === false
      ? repoRoot
      : worktreeOf(run);
  const NO_WORKTREE = 'no worktree — this task ran directly in the repo working tree';
  const RECLAIMED_WORKTREE = 'this task\'s worktree was reclaimed to free disk — its branch is kept, and Continue restores it';
  /** A reclaimed task's kept branch, when its tree is gone and the branch still exists: the read
   *  routes answer from it without a checkout (spec 2026-11-19-worktree-disk-usage). */
  const reclaimedBranchOf = async (run: RunRecord, repoRoot: string): Promise<string | null> =>
    run.worktreeReclaimedAt && run.branch && !(run.worktreePath && existsSync(run.worktreePath))
      && await localBranchExists(repoRoot, run.branch) ? run.branch : null;
  /** Only the PR path restores a reclaimed tree: publishing needs a checkout (autosave, push). */
  const withRestoredWorktree = async (project: { store: RunStore; manager: RunManager }, run: RunRecord | undefined): Promise<RunRecord | undefined> => {
    if (!run?.worktreeReclaimedAt || !run.worktreePath || existsSync(run.worktreePath) || project.manager.isActive(run.id)) return run;
    await project.manager.restoreReclaimedWorktree?.(run.id);
    return project.store.getRun(run.id) ?? run;
  };

  /** Every pull request number this run points at — the one it created and the one it is about
   *  (#901), from whichever field carries it. Used to invalidate what the forge told us about
   *  them when this server does something that changes the answer. Deliberately tolerant: an
   *  unrecognized URL shape yields nothing rather than a guessed number. */
  const runPrNumbers = (run: RunRecord): number[] => {
    const numbers = [
      run.prNumber,
      ...[run.pullRequestUrl, run.referencedPullRequestUrl].map((url) =>
        url ? refNumberFromUrl(url) : null,
      ),
    ];
    return [...new Set(numbers.filter((n): n is number => typeof n === 'number'))];
  };

  // ---- chained family: worktrees (project-scoped) ----
  const worktreesRoutes = new Hono<ProjectApiEnv>()
    .get('/worktrees', async (c) => {
      const { root: repoRoot, store } = c.get('project');
      // The keep-limit the panel reports is the one the enforcer will actually
      // apply — inherited from the workspace default when this repo sets none.
      const keep = await resolveWorktreeRetention(repoRoot);
      const idleDays = await resolveWorktreeIdleDays(repoRoot);
      const { manager } = c.get('project');
      const activity = storeActivity(store);
      const runs = store.listRuns().filter((r) => r.worktreePath && existsSync(r.worktreePath));
      const inUse = await worktreesInUse(runs);
      // One background `du` of the worktrees folder sizes every worktree: null until it answers.
      const sized = cachedChildSizes(join(repoRoot, WORKTREES_DIR), runs.map((r) => r.worktreePath as string), folderSizeBytes);
      const worktrees = runs.map((r, i) => ({
        runId: r.id,
        title: r.title ?? r.id,
        status: r.status,
        branch: r.branch ?? null,
        sizeBytes: sized.sizes[i] ?? null,
        finishedAt: r.finishedAt ?? null,
        lastActivityAt: activity(r),
        reclaimable: isIdleReclaimable(r) && !manager.isActive(r.id) && !inUse.has(r.id),
        // Spread, not `key: undefined` — the contract types it as optional on the wire.
        ...(inUse.has(r.id) ? { inUse: inUse.get(r.id)! } : {}),
      }));
      // Total is null when any size degraded, so the panel never shows a wrong sum.
      const totalBytes = worktrees.some((w) => w.sizeBytes === null)
        ? null
        : worktrees.reduce((sum, w) => sum + (w.sizeBytes ?? 0), 0);
      return c.json({ worktrees, totalBytes, keep, idleDays, ...(sized.pending ? { sizesPending: true as const } : {}) });
    })

    .post('/worktrees/reclaim', jsonZodValidator(reclaimWorktreesInputSchema, { absent: ({}), message: 'invalid body' }), async (c) => {
      const { root: repoRoot, store, manager } = c.get('project');
      const body = c.req.valid('json');
      const isLive = (id: string) => manager.isActive(id);
      const opts = { lifecycle: manager.lifecycle, isLive };
      // An empty body is "Reclaim now": the configured retention, count then age. Best-effort, 200 always.
      const targets = selectManualReclaim(store.listRuns(), body, isLive, storeActivity(store));
      if (body.dryRun) {
        // The ids the real pass below would return: same passes, verdict, zero grace and hook gates.
        const reclaimed = targets === null
          ? await previewConfiguredReclaim(repoRoot, store, isLive, { lifecycle: manager.lifecycle })
          : await previewReclaim(repoRoot, store, targets, { explicit: true, lifecycle: manager.lifecycle });
        return c.json({ reclaimed, dryRun: true });
      }
      // "Reclaim now" is the user's own ask: no grace period; never-reclaim and content checks hold.
      const reclaimed = targets === null
        ? await enforceWorktreeRetention(repoRoot, store, { ...opts, graceMs: 0 })
        : await reclaimSelectedWorktrees(repoRoot, store, targets, { ...opts, explicit: true });
      return c.json({ reclaimed });
    })

    // `cez worktrees prune`: the boot-time orphan sweep on demand. Never throws; a tree in use stays.
    .post('/worktrees/prune', async (c) => {
      const { root: repoRoot, store, manager } = c.get('project');
      const ids = new Set(store.listRuns().map((r) => r.id));
      // Explicit: no grace period; content checks and never-reclaim still apply.
      const removed = await pruneOrphans(repoRoot, ids, (id) => manager.lifecycle.allowOrphanPrune(id), { graceMs: 0 }).catch(() => [] as string[]);
      return c.json({ removed });
    });

  /**
   * "The inbox is on and this entry exists" — the 409/404 half of `POST /todos/:id/start`, lifted
   * out of the handler and in FRONT of the body validator.
   *
   * That position is the whole point. The route's contract is that an unknown id 404s before the
   * body is looked at, and Hono only records a body in the route type when it is validated as
   * MIDDLEWARE — which necessarily runs before the handler. Registering this guard first satisfies
   * both: the documented status order is unchanged, and `startTodoInputSchema` becomes visible to
   * `AppType` (and so to `hc`) instead of being parsed invisibly inside the handler.
   *
   * Deliberately NOT annotated with a return type: the inferred one carries the two typed
   * responses, which is what keeps the 409 and 404 branches in the route's schema for the client.
   */
  const todoMustExist = async (c: Context<TodoStartEnv, '/todos/:id/start'>, next: Next) => {
    if (!capabilities().followups) return c.json({ error: FOLLOWUPS_OFF }, 409);
    const todo = (await readTodos(c.get('project').dataDir)).find((t) => t.id === c.req.param('id'));
    if (!todo) return c.json({ error: 'not found' }, 404);
    c.set('todo', todo);
    await next();
  };

  // ---- chained family: follow-up inbox / todos (project-scoped) ----
  const todosRoutes = new Hono<ProjectApiEnv>()
    .get('/todos', async (c) => c.json(capabilities().followups ? await readTodos(c.get('project').dataDir) : []))

    // Check off = delete the entry.
    .delete('/todos/:id', async (c) => {
      const { dataDir } = c.get('project');
      if (!capabilities().followups) return c.json({ error: FOLLOWUPS_OFF }, 409);
      const removed = await removeTodo(dataDir, c.req.param('id'));
      return removed ? c.json({ removed: true }) : c.json({ error: 'not found' }, 404);
    })

    // "▶ Run": turn an inbox entry into a task — a one-off single-step workflow
    // around the suggested skill when it exists, plain quick-task otherwise.
    //
    // TWO middlewares, and their ORDER is the contract. This route's documented status order
    // (pinned by todos-start.test.ts) is that a disabled inbox 409s and an unknown id 404s BEFORE
    // the body is looked at — which is why the body used to be parsed inline, invisible to `hc`.
    // Hono runs route middleware in registration order, so `todoMustExist` FIRST keeps that order
    // exactly while `jsonZodValidator` second is what records the body in the route type.
    //
    // The two no-body cases the old inline parse distinguished are carried by the validator's
    // `absent`/`malformed` options: no body at all is `undefined` (the pre-#401 bodyless POST,
    // which the optional schema accepts → 201), a truncated payload is `null` (which it rejects
    // → 400, rather than passing as "no body" and silently starting a run).
    .post(
      '/todos/:id/start',
      todoMustExist,
      jsonZodValidator(startTodoInputSchema, { absent: undefined, malformed: null }),
      async (c) => {
        const { root: repoRoot, dataDir, manager } = c.get('project');
        const id = c.req.param('id');
        const todo = c.get('todo');
        const parsed = { data: c.req.valid('json') };
        if (agentModelsLocked(repoRoot) && (parsed.data?.model?.trim() || parsed.data?.reasoningEffort?.trim())) {
          return c.json({ error: AGENT_MODELS_LOCKED_ERROR }, 409);
        }
        if (todo.startedTaskId) return c.json({ error: 'already started' }, 409);

        let task = todoTaskText(todo);
        if (parsed.data?.prompt) task += `\n\n${parsed.data.prompt}`;

        let workflow: WorkflowDef | undefined;
        if (todo.suggestedSkill) {
          const skills = await discoverSkills(repoRoot);
          if (skills.some((s) => s.name === todo.suggestedSkill)) {
            workflow = {
              name: '(inbox)',
              description: `Follow-up from the inbox — skill "${todo.suggestedSkill}"`,
              source: 'built-in',
              steps: [
                {
                  id: 'task',
                  name: 'Do the task',
                  skill: todo.suggestedSkill,
                  prompt: '{{task}}',
                },
              ],
            };
          }
        }
        if (!workflow) {
          const { workflows } = await loadWorkflows(repoRoot);
          workflow = workflows.find((w) => w.name === 'quick-task') ?? QUICK_TASK_WORKFLOW;
        }

        const fallback = parsed.data?.runner ?? (await loadConfig(repoRoot)).defaultRunner;
        const blocked = await providerActionError(providersRequiredByWorkflow(workflow, fallback), { repoRoot });
        if (blocked) return c.json({ error: blocked }, 409);

        const run = manager.startRun(workflow, {
          task,
          runner: parsed.data?.runner,
          model: parsed.data?.model,
          reasoningEffort: parsed.data?.reasoningEffort,
          origin: 'inbox',
          deviceSid: deviceSid(c.req.header('x-cezar-sid')),
        });
        await markStarted(dataDir, id, run.id);
        return c.json({ run: publicRunRecord(run) }, 201);
      },
    );

  // ---- chained family: SSE streams (project-scoped) ----
  const sseRoutes = new Hono<ProjectApiEnv>()
    .get(
      '/runs/:id/events',
      paramZodValidator(runIdParamSchema),
      queryZodValidator(runEventsQuerySchema),
      async (c) => {
      const { store, dataDir } = c.get('project');
      const { id } = c.req.valid('param');
      if (!store.getRun(id)) return c.json({ error: 'not found' }, 404);
      const query = c.req.valid('query');
      const eventsPath = join(dataDir, 'runs', `${id}.ndjson`);
      if (query.cursor) {
        try {
          await validateLiveCursor(eventsPath, query.cursor);
        } catch (error) {
          if (error instanceof HistoryCursorError) return c.json({ error: error.message }, error.status);
          throw error;
        }
      }
      const lastEventId = Number.parseInt(c.req.header('Last-Event-ID') ?? '', 10);
      const requestedAfter = Math.max(
        query.afterSeq ?? 0,
        Number.isSafeInteger(lastEventId) && lastEventId >= 0 ? lastEventId : 0,
      );
      return streamSSENoBuffer(c, async (stream) => {
        let replaying = true;
        let maxSeq = requestedAfter;
        const buffered: RunEvent[] = [];
        // One endpoint, two SSE event names: v1 lines stay `run-event` (the name
        // the legacy UI listened to — its default branch JSON-dumped unknown
        // types into the transcript, which is why v2 never rode that name; the
        // split outlives the R7 retirement as wire shape); protocol-v2 lines
        // (dotted types, persisted snapshots AND ephemeral coalesced deltas)
        // ride `ui-event`, which only v2-aware clients subscribe to.
        // EventSource ignores names it has no listener for.
        const writeEvent = (event: RunEvent) =>
          stream.writeSSE({
            id: String(event.seq),
            event: isV2WireEventType(event.type) ? 'ui-event' : 'run-event',
            data: JSON.stringify(event),
          });
        const onEvent = (event: RunEvent) => {
          if (replaying) buffered.push(event);
          else void writeEvent(event);
        };
        const offEvent = onRunEvent(store, id, onEvent);
        const offRun = onRunFrames(store, (run, frames) => {
          if (run.id !== id) return;
          void stream.writeSSE({ event: 'run', data: frames.record() });
        });
        stream.onAbort(() => {
          offEvent();
          offRun();
        });

        // Cursorless: read newest-first from the file end so the cost is the bytes returned (#882).
        // A fresh connect is capped and flagged; a resume (`afterSeq`/`Last-Event-ID`) gets its whole
        // gap, since a reconnecting client has no way to fill a hole it was never told about.
        let replay: { events: AsyncIterable<RunEvent> | RunEvent[]; boundarySeq: number };
        if (query.cursor) replay = await readEventsAfterLiveCursor(eventsPath, query.cursor);
        else {
          const maxBytes = requestedAfter > 0 ? Number.POSITIVE_INFINITY : INITIAL_REPLAY_MAX_BYTES;
          const tail = await readEventsTail(eventsPath, { afterSeq: requestedAfter, maxBytes });
          if (tail.truncated) {
            const frame: RunEventsTruncatedFrame = { firstSeq: tail.events[0]?.seq ?? 0, afterSeq: requestedAfter };
            await stream.writeSSE({ event: 'history-truncated', data: JSON.stringify(frame) });
          }
          replay = { events: tail.events, boundarySeq: 0 };
        }
        maxSeq = Math.max(maxSeq, replay.boundarySeq);
        for await (const event of replay.events) {
          if (stream.aborted) break;
          if (event.seq <= maxSeq) continue;
          await writeEvent(event);
          maxSeq = event.seq;
        }
        replaying = false;
        for (const event of buffered) {
          if (event.seq > maxSeq) await writeEvent(event);
        }
        const run = store.getRun(id);
        if (run) await stream.writeSSE({ event: 'run', data: JSON.stringify(publicRunRecord(run)) });

        while (!stream.aborted) {
          await stream.writeSSE({ event: 'ping', data: '' });
          await stream.sleep(15_000);
        }
      });
    },
    )

    // Global SSE: run-summary updates for the list view + inbox changes.
    // Scoped `/p/:projectId/events` carries that project's stream in today's
    // shape; the legacy unprefixed alias stays bound to the boot project ONLY
    // (spec "Legacy aliases" — widening it would be a silent behavioral break;
    // the all-project stream arrives as `/api/workspace/events` in step 2.8).
    .get('/events', (c) => {
      const { dataDir, store } = c.get('project');
      // Captured at open: a listener runs in its emitter's scope, not this stream's.
      const caps = capabilities();
      return streamSSENoBuffer(c, async (stream) => {
        const onDeleted = (id: string) =>
          void stream.writeSSE({
            event: 'run-deleted',
            data: JSON.stringify({ id }),
          });
        const sendTodos = async () => {
          const items: TodoItem[] = await readTodos(dataDir).catch(() => []);
          await stream.writeSSE({ event: 'todos', data: JSON.stringify(items) });
        };
        // Opt-in inbox (#471): subscribing is what creates this project's
        // watcher (step 2.3), so with the capability off we never subscribe —
        // no watcher, no fd. Scoped to this stream's dataDir: another
        // project's todos.json writes never reach this connection.
        const offTodos = caps.followups ? onTodosChanged(dataDir, () => void sendTodos()) : () => undefined;
        // Live resource telemetry (#348): the sampler ticks ~every 2 s only
        // while some run has a registered process; each tick is relayed as one
        // `usage` message (runId → {cpuPct, rssBytes, procCount}). Never
        // persisted — the NDJSON transcripts stay usage-free. The sampler is
        // module-global, so a snapshot carries EVERY project's runs — split it
        // by ownership and relay only this project's rows, never a stamped
        // whole (multi-project spec, step 2.4: filtered, not stamped).
        const offUsage = onUsage((usage) => {
          const owned: typeof usage = {};
          for (const [runId, sample] of Object.entries(usage)) {
            if (store.getRun(runId)) owned[runId] = sample;
          }
          void stream.writeSSE({ event: 'usage', data: JSON.stringify(owned) });
        });
        const onArtifacts = (listing: ArtifactsBusPayload) =>
          void stream.writeSSE({ event: 'artifacts', data: JSON.stringify(artifactsFrame(listing)) });
        const offRun = onRunFrames(store, (_run, frames) => void stream.writeSSE({ event: 'run', data: frames.record() }));
        store.on('artifacts', onArtifacts);
        const offDeleted = onRunDeleted(store, onDeleted);
        stream.onAbort(() => {
          offRun();
          store.off('artifacts', onArtifacts);
          offDeleted();
          offTodos();
          offUsage();
        });
        while (!stream.aborted) {
          await stream.writeSSE({ event: 'ping', data: '' });
          await stream.sleep(15_000);
        }
      });
    });

  // ---- chained family: workspace SSE stream (workspace-level) ----
  const workspaceEventsRoutes = new Hono<ProjectApiEnv>()
    .get('/workspace/events', queryZodValidator(workspaceEventsQuerySchema), (c) => {
      // Pre-0.17 bundles replace a cached row with the frame wholesale, so only a client that
      // asks for the slim frame gets it (#1848).
      const slim = c.req.valid('query').slim === '1';
      // Captured at open: `attach` and the bus listener run in whoever emitted's scope.
      const caps = capabilities();
      const relayReader = inRelayScope();
      return streamSSENoBuffer(c, async (stream) => {
        // One detach bundle per attached project — the id guard makes a double
        // attach (connect-time snapshot vs. the built hook) impossible.
        const attached = new Map<string, { store: RunStore; detach: () => void }>();
        const attach = (project: string, ctx: Pick<ProjectContext, 'store' | 'dataDir' | 'manager'>): void => {
          if (attached.has(project)) return;
          const { store, dataDir } = ctx;
          const onDeleted = (id: string) =>
            void stream.writeSSE({
              event: 'run-deleted',
              data: JSON.stringify({ id, project }),
            });
          const sendTodos = async () => {
            const items: TodoItem[] = await readTodos(dataDir).catch(() => []);
            await stream.writeSSE({
              event: 'todos',
              data: JSON.stringify({ project, items }),
            });
          };
          // Same opt-in gate as the per-project stream (#471): no capability, no
          // watcher — and each subscription is scoped to its own dataDir (2.3).
          const offTodos = caps.followups ? onTodosChanged(dataDir, () => void sendTodos()) : () => undefined;
          const offRun = onRunFrames(store, (_run, frames) =>
            void stream.writeSSE({ event: 'run', data: frames.workspace(project, slim) }),
          );
          const offLifecycle = ctx.manager.lifecycle?.onChange(event => {
            const payload: WorktreeLifecycleInvalidation = { ...event, projectId: project };
            void stream.writeSSE({ event: 'worktree-lifecycle', data: JSON.stringify(payload) });
          });
          const onArtifacts = (listing: ArtifactsBusPayload) =>
            void stream.writeSSE({ event: 'artifacts', data: JSON.stringify(artifactsFrame(listing, project)) });
          store.on('artifacts', onArtifacts);
          const offDeleted = onRunDeleted(store, onDeleted);
          attached.set(project, {
            store,
            detach: () => {
              offRun();
              store.off('artifacts', onArtifacts);
              offDeleted();
              offTodos();
              offLifecycle?.();
            },
          });
        };

        // The boot context never lives in the lazy map — seed it under its
        // registry id (`resolveBootProject`, NOT `bootContext.id`, which may be
        // the reserved alias when registration was suppressed).
        attach(await resolveBootProject(), bootContext);
        // NB: snapshot + hook subscription happen in one sync block, so no
        // context can slip between them.
        for (const id of contexts.ids()) {
          const ctx = contexts.peek(id);
          if (ctx) attach(ctx.id, ctx);
        }
        const offBuilt = contexts.onContextBuilt((ctx) => attach(ctx.id, ctx));

        // `usage` is FILTERED per project, never a stamped whole (spec "SSE
        // streams"): the module-global sampler's snapshot is split by each
        // attached project's owned runIds, one event per project that has live
        // rows. No event for a row-less project — the workspace stream carries
        // no empty-record clears (that is the per-project streams' contract).
        const offUsage = onUsage((usage) => {
          const rows = Object.entries(usage);
          for (const [project, { store }] of attached) {
            const owned: typeof usage = {};
            for (const [runId, sample] of rows) {
              if (store.getRun(runId)) owned[runId] = sample;
            }
            if (Object.keys(owned).length > 0) {
              void stream.writeSSE({
                event: 'usage',
                data: JSON.stringify({
                  project, usage: owned, sentAt: new Date().toISOString(),
                  samples: Object.keys(owned).flatMap((runId) => {
                    const run = store.getRun(runId);
                    const timed = currentTimedUsage(runId);
                    return timed && run?.status === 'running' && !run.archived
                      ? [{ projectId: project, runId, ...timed }] : [];
                  }),
                }),
              });
            }
          }
        });

        // Workspace-level events (project-added / project-removed /
        // checkout-progress plus host-wide unstamped provider-status) — relayed
        // verbatim under their own names. A removal also drops the project's
        // attach entry: the id guard in `attach` would otherwise pin the
        // DISPOSED context forever, so a project removed and re-added on the
        // same slug would rebuild a fresh context whose events never reach this
        // already-open stream.
        const offWorkspace = workspaceEvents.on((event, data) => {
          if (relayReader && event === 'phone-pairing') return;
          if (relayReader && event === 'agent-login') {
            void stream.writeSSE({ event, data: JSON.stringify(phoneSafeSession(data as LoginSession)) });
            return;
          }
          if (event === 'project-removed') {
            const removed = (data as { id?: string }).id;
            if (removed !== undefined && attached.has(removed)) {
              attached.get(removed)?.detach();
              attached.delete(removed);
            }
          }
          void stream.writeSSE({ event, data: JSON.stringify(data) });
        });

        stream.onAbort(() => {
          offBuilt();
          offUsage();
          offWorkspace();
          for (const { detach } of attached.values()) detach();
          attached.clear();
        });

        while (!stream.aborted) {
          await stream.writeSSE({ event: 'ping', data: '' });
          await stream.sleep(15_000);
        }
      });
    })
    // Several running tasks' steps on one connection (the goal's working line): see workspace-activity.ts.
    .get('/workspace/activity', queryZodValidator(workspaceActivityQuerySchema), async (c) => {
      const keys = parseActivityRuns(c.req.valid('query').runs);
      const bootId = await resolveBootProject();
      // Live stores only: a running task's project is already built, and a read must never build one.
      const resolve = (projectId: string) => {
        const ctx = projectId === bootId || projectId === 'default' ? bootContext : contexts.peek(projectId);
        return ctx ? { store: ctx.store, dataDir: ctx.dataDir } : undefined;
      };
      return streamSSENoBuffer(c, async (stream) => {
        let off: (() => void) | undefined;
        stream.onAbort(() => off?.());
        off = await followActivity(keys, resolve, (frame) => void stream.writeSSE({ event: 'activity', data: JSON.stringify(frame) }));
        if (stream.aborted) off();
        while (!stream.aborted) {
          await stream.writeSSE({ event: 'ping', data: '' });
          await stream.sleep(15_000);
        }
      });
    });

  // ---- chained family: GitHub (project-scoped) ----
  // These sit ABOVE the routes rather than with the family's other schemas below it, because a
  // validator argument is evaluated when the route is REGISTERED — a schema declared further down
  // would be in its temporal dead zone. (The schemas below are all read inside a handler, or
  // passed as a thunk, which defers them past that point.)
  const mergeNumberParams = z.object({ number: z.coerce.number().int().positive() });
  /** A ref-status list: `null` means malformed (the caller answers 400), `[]` means "not asked
   *  for". Absent and empty are the same request — neither names a number. */
  const parseRefNumbers = (raw: string | undefined): number[] | null => {
    const parts = (raw ?? '').split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length > FORGE_REF_STATUS_MAX) return null;
    const numbers: number[] = [];
    for (const part of parts) {
      const n = Number(part);
      if (!Number.isInteger(n) || n <= 0 || String(n) !== part) return null;
      numbers.push(n);
    }
    return numbers;
  };
  const trialMerge = () => isLocalReviewTrial() && deps.devMergeEnabled === true && /^[a-f0-9]{64}$/.test(deps.devReviewSecret ?? '');
  const mergeForge = async (root: string) => {
    const liveInTrial = trialMerge();
    return resolveForge(await getRepoInfo(root), liveInTrial, root, !isLocallyDeployed())
      ?? (process.env.CEZ_DRY_RUN === '1' && !liveInTrial && !forgeSettingOf(root) ? dryRunForge(root) : null);
  };
  const canWriteForge = (c: Context, prUrl?: ReviewTarget) => reviewApproval.canWrite(c, prUrl);
  // The merge panel's PR, from the project's own remote: a hosted check never reads a client-chosen URL.
  // Same remote `mergeForge` merges through; move both together if the merge route adopts resolveTaskRemotes.
  const projectPrUrl = async (root: string, number: number) => {
    const setting = forgeSettingOf(root);
    if (githubOverrideRefusal(setting)) return undefined;
    const web = forgeWebRoot((await getRepoInfo(root))?.remote, setting);
    return web ? changeUrl(web, number) : undefined;
  };
  const prChangesParams = z.object({ number: z.coerce.number().int().positive().safe() });
  const prChangesQuery = z.object({ refresh: queryValue.refine((v) => v === undefined || v === '1') });
  // Serialize validation and persistence per project: a slow Connect cannot resurrect a
  // connection after a subsequent Disconnect. Reads remain independent and demand-driven.
  const trackerMutations = new Map<string, Promise<unknown>>();
  const mutateTracker = <T,>(key: string, action: () => Promise<T>): Promise<T> => {
    const previous = trackerMutations.get(key) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(action);
    trackerMutations.set(key, current);
    void current.finally(() => {
      if (trackerMutations.get(key) === current) trackerMutations.delete(key);
    }).catch(() => {});
    return current;
  };
  const trackerChanged = async (project: ProjectContext) => {
    trackers.clearCache(project.root);
    trackerWatches.invalidateProject(project.root);
    clearProjectProbeCache();
    const payload: TrackerChangedEvent = {
      project: project === bootContext ? await resolveBootProject() : project.id,
    };
    workspaceEvents.emit('tracker-changed', payload);
  };
  // ---- chained family: project secrets ------------------------------------
  // Spec 2026-10-10-project-secrets-vault-options. Write-only values: GET answers names and
  // metadata and never a value, masked or not. The write gate is the one `/tracker/connection`
  // has — the global request-origin guard (#426), no per-route capability — and the file is
  // keyed by the same project id the run manager reads with, so the reserved boot alias of an
  // unregistered boot project is refused rather than written somewhere nothing reads. The
  // workspace scope has its own single-mount family below (`workspaceSecretsRoutes`), the same
  // three handlers over the `workspace` scope.
  const secretStore = deps.secrets ?? new SecretStore();
  const unregisteredSecrets = { error: 'this project is not registered; project secrets need a project id' };
  const secretsList = async (scope: SecretScopeRef): Promise<SecretsList> => {
    const [listed, keyBackend] = await Promise.all([secretStore.list(scope), secretStore.keyBackend()]);
    return { secrets: listed.secrets, keyBackend, ...(listed.skipped ? { skipped: listed.skipped } : {}) };
  };
  const putSecret = async (scope: SecretScopeRef, name: string, input: SecretValueInput) => {
    try {
      await secretStore.set(scope, name, input.value, input.audiences);
    } catch (error) {
      if (error instanceof SecretsError) return { status: 400 as const, error: error.message };
      return { status: 409 as const, error: 'Could not save the secret. Check local storage permissions.' };
    }
    return null;
  };
  const deleteSecret = async (scope: SecretScopeRef, name: string) => {
    let removed: boolean;
    try {
      removed = await secretStore.unset(scope, name);
    } catch {
      return { status: 409 as const, error: 'Could not remove the secret. Check local storage permissions.' };
    }
    return removed ? null : { status: 404 as const, error: 'no secret with that name' };
  };
  const secretsRoutes = new Hono<ProjectApiEnv>()
    .get('/secrets', async (c) => {
      const project = c.get('project');
      return c.json(await secretsList({ kind: 'project', projectId: project.id, root: project.root }), 200);
    })
    .put('/secrets/:name', paramZodValidator(secretParamsSchema), jsonZodValidator(secretValueInputSchema), async (c) => {
      const project = c.get('project');
      if (project.id === 'default') return c.json(unregisteredSecrets, 409);
      const failed = await putSecret({ kind: 'project', projectId: project.id, root: project.root }, c.req.valid('param').name, c.req.valid('json'));
      if (failed) return c.json({ error: failed.error }, failed.status);
      return c.body(null, 204);
    })
    .delete('/secrets/:name', paramZodValidator(secretParamsSchema), async (c) => {
      const project = c.get('project');
      if (project.id === 'default') return c.json(unregisteredSecrets, 409);
      const failed = await deleteSecret({ kind: 'project', projectId: project.id, root: project.root }, c.req.valid('param').name);
      if (failed) return c.json({ error: failed.error }, failed.status);
      return c.body(null, 204);
    });

  // ---- chained family: one-click e2e setup ----------------------------------
  // Spec 2026-10-10-e2e-one-click-setup. `GET /e2e` says what the project has; `POST /e2e/setup`
  // stores the model key (when given) as a `checks` secret and starts the setup as an ordinary
  // task — an ad-hoc workflow, never a catalog entry — whose branch the user merges.
  const checkSecretNames = async (project: ProjectContext): Promise<string[]> => {
    const scope = project.id === 'default' ? undefined : { projectId: project.id, root: project.root };
    try {
      return Object.keys((await secretStore.resolve(scope, 'checks')).values);
    } catch {
      return [];
    }
  };
  const e2eRoutes = new Hono<ProjectApiEnv>()
    .get('/e2e', async (c) => {
      const project = c.get('project');
      const status: E2eStatus = await readE2eStatus(project.root, project.store.listRuns(), await checkSecretNames(project));
      return c.json(status, 200);
    })
    .post('/e2e/setup', jsonZodValidator(e2eSetupInputSchema), async (c) => {
      const project = c.get('project');
      const { credential } = c.req.valid('json');
      const running = latestE2eSetupRun(project.store.listRuns());
      if (running && setupInFlight(running)) {
        return c.json({ error: `an e2e setup is already in progress (task ${running.id.slice(0, 8)})` }, 409);
      }
      if (!(await getRepoInfo(project.root))) {
        return c.json({ error: 'e2e setup needs a git repository — it runs in its own worktree and finishes as a branch you merge' }, 409);
      }
      if (credential) {
        if (project.id === 'default') return c.json(unregisteredSecrets, 409);
        const failed = await putSecret(
          { kind: 'project', projectId: project.id, root: project.root },
          credential.name,
          { value: credential.value, audiences: ['checks'] },
        );
        if (failed) return c.json({ error: failed.error }, 409);
      }
      const workflow = e2eSetupWorkflow(e2eCredentialsAmong(await checkSecretNames(project)));
      const blocked = await providerActionError(
        providersRequiredByWorkflow(workflow, (await loadConfig(project.root)).defaultRunner),
        { repoRoot: project.root },
      );
      if (blocked) return c.json({ error: blocked }, 409);
      // Not autonomous: an autonomous run skips the review gate (`settleSuccess`) a user may have
      // turned on, and the setup's whole point is a branch the user reviews before it lands. Its agent step is not the last
      // step, so it hands on to the checks without parking.
      const run = project.manager.startRun(workflow, { task: E2E_SETUP_TASK, origin: 'e2e_setup' });
      return c.json({ runId: run.id }, 201);
    });

  // ---- chained family: workspace secrets (workspace-level) ------------------
  // The user's own secrets, shared by every project — an LLM key for cezar's own features, a
  // token every project's checks need. Single-mount like every workspace family.
  const workspaceSecretsRoutes = new Hono()
    .get('/workspace/secrets', async (c) => c.json(await secretsList({ kind: 'workspace' }), 200))
    .put('/workspace/secrets/:name', paramZodValidator(secretParamsSchema), jsonZodValidator(secretValueInputSchema), async (c) => {
      const failed = await putSecret({ kind: 'workspace' }, c.req.valid('param').name, c.req.valid('json'));
      if (failed) return c.json({ error: failed.error }, failed.status);
      return c.body(null, 204);
    })
    .delete('/workspace/secrets/:name', paramZodValidator(secretParamsSchema), async (c) => {
      const failed = await deleteSecret({ kind: 'workspace' }, c.req.valid('param').name);
      if (failed) return c.json({ error: failed.error }, failed.status);
      return c.body(null, 204);
    });

  // ---- chained family: configuration bundle (workspace-level) ----
  // Spec 2026-11-04-automations-and-config-export-import, Phase 2. Reads project files directly
  // instead of building contexts: an export or a preview must not prune worktrees or resume runs.
  const bundleProjects = async () => (await listProjects().catch(() => []))
    .filter((project) => project.status !== 'missing')
    .map((project) => ({ id: project.id, name: project.name || basename(project.root), root: project.root }));
  const bundleSecretNames: BundleEnv['secretNames'] = async (scope) =>
    (await secretStore.list(scope).catch(() => ({ secrets: [] as SecretEntry[] }))).secrets.map((entry) => entry.name);
  const planBundle = async (input: z.infer<typeof configBundlePreviewInputSchema>) => {
    const registered = await Promise.all((await bundleProjects()).map(async (project) => ({ ...project, remote: await projectRemote(project.root) })));
    const { bundle, ...choices } = input;
    return planConfigBundle(bundle, choices, registered, {
      automations: capabilities().automations,
      localHandoff: capabilities().localHandoff,
      checksFor: (project) => automationChecks({ root: project.root, dataDir: join(project.root, '.ai', 'cezar') }),
    });
  };
  const transferRoutes = new Hono()
    .get('/workspace/config-bundle', queryZodValidator(configBundleExportQuerySchema), async (c) => {
      // Absent = every project; present but empty = the workspace settings alone.
      const wanted = c.req.valid('query').projects?.split(',').map((id) => id.trim()).filter(Boolean);
      const projects = (await bundleProjects()).filter((project) => !wanted || wanted.includes(project.id));
      const bundle = await buildConfigBundle(projects, { automations: capabilities().automations, secretNames: bundleSecretNames }, { cezarVersion: deps.version });
      return c.json(bundle, 200, {
        'Content-Disposition': `attachment; filename="cezar-config-${bundle.exportedAt.slice(0, 10)}.json"`,
      });
    })
    .use('/workspace/config-bundle/*', bodyLimit({ maxSize: TRANSFER_BODY_LIMIT, onError: bodyTooLarge }))
    .post('/workspace/config-bundle/preview', jsonZodValidator(configBundlePreviewInputSchema), async (c) => {
      return c.json((await planBundle(c.req.valid('json'))).preview);
    })
    .post('/workspace/config-bundle/import', jsonZodValidator(configBundleImportInputSchema), async (c) => {
      // A bundle can carry `requiredChecks` and automation check steps: local-machine only, like agent-config writes.
      if (!capabilities().localHandoff) return c.json({ error: 'importing a configuration bundle is only available on a local cockpit' }, 409);
      const { planDigest, ...input } = c.req.valid('json');
      const plan = await planBundle(input);
      if (plan.preview.planDigest !== planDigest) return c.json({ error: 'the configuration changed since the preview — review again' }, 409);
      const blocked = plan.preview.sections.find((section) => section.selected && section.issues.length);
      if (blocked) return c.json({ error: `${blocked.id} cannot be applied: ${blocked.issues[0]}` }, 409);
      const imported: Array<{ project: string; automationId: string; revision: number }> = [];
      let applied: string[];
      try {
        applied = await applyConfigBundle(plan, {
          onAutomations: (projectId, definitions) => {
            for (const definition of definitions) imported.push({ project: projectId, automationId: definition.id, revision: definition.revision });
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A launch holding the automation lease, or a concurrent edit, is a retryable conflict — as on the automations import.
        return c.json({ error: message }, /mutation conflict|revision conflict/.test(message) ? 409 : 500);
      }
      for (const event of imported) workspaceEvents.emit('automation-change', event);
      if (imported.length) automationsChanged();
      return c.json({ applied }, 200);
    });

  const trackerRoutes = new Hono<ProjectApiEnv>()
    .get('/tracker/task', async c => {
      const project = c.get('project');
      const run = trackerTaskRun(project, c.req.header('Authorization'));
      if (!run?.automationTracker) return c.json({ error: 'Tracker task access denied.' }, 403);
      c.header('Cache-Control', 'no-store');
      try {
        return c.json(trackerContextSchema.parse(await trackerTaskContext(project.root, run.automationTracker)));
      } catch (error) {
        const reason = error instanceof TrackerAgentBindingError ? error.message : 'Tracker context unavailable. Check connection and task binding.';
        return c.json({ error: reason }, 409);
      }
    })
    .post('/tracker/task', jsonZodValidator(trackerOperationInputSchema), async c => {
      const project = c.get('project');
      const authorization = c.req.header('Authorization');
      const run = trackerTaskRun(project, authorization);
      if (!run?.automationTracker) return c.json({ error: 'Tracker task access denied.' }, 403);
      c.header('Cache-Control', 'no-store');
      const stillBound = () => trackerTaskRun(project, authorization)?.id === run.id;
      try {
        const result = await executeTrackerOperation(project.root, project.dataDir, run.id, run.automationTracker, c.req.valid('json'), stillBound);
        return c.json(trackerOperationResultSchema.parse(result));
      } catch (error) {
        const reason = error instanceof TrackerAgentBindingError ? error.message : 'Tracker operation unavailable.';
        return c.json({ error: `${reason} Reuse its operation ID after checking the connection.` }, 409);
      }
    })
    .get('/tracker/automation-options', queryZodValidator(trackerAutomationOptionsQuerySchema), async c => {
      const project = c.get('project');
      const driver = await trackers.driver(project.root, project.dataDir);
      if ('available' in driver) return c.json(trackerAutomationOptionsSchema.parse(driver));
      if (!driver.automationOptions) return c.json(trackerAutomationOptionsSchema.parse({ available: false, code: 'unavailable', reason: 'Automation events are not available for this tracker' }));
      try {
        const options = await driver.automationOptions(c.req.valid('query'));
        return c.json(trackerAutomationOptionsSchema.parse({ available: true, association: driver.association, ...options }));
      } catch {
        return c.json(trackerAutomationOptionsSchema.parse({ available: false, code: 'unavailable', reason: 'Could not load tracker automation options. Try again.' }));
      }
    })
    .post('/tracker/watch', jsonZodValidator(trackerWatchInputSchema), async c => {
      try { return c.json(await trackerWatches.open(c.get('project'), c.req.valid('json')), 200); }
      catch { return c.json({ error: 'Could not observe this tracker. Reload the view or close unused tracker views.' }, 409); }
    })
    .get('/tracker/watch/:watchId', paramZodValidator(trackerWatchParamsSchema), queryZodValidator(trackerWatchQuerySchema), async c => {
      const { after } = c.req.valid('query');
      const project = c.get('project');
      const { watchId } = c.req.valid('param');
      const result = after === undefined
        ? await trackerWatches.read(project, watchId)
        : await trackerWatches.wait(project, watchId, after, c.req.raw.signal);
      if (!result) return c.json({ error: 'Tracker observation expired. Reopen the view.' }, 404);
      c.header('Cache-Control', 'no-store');
      return c.json(result, 200);
    })
    .post('/tracker/watch/:watchId', paramZodValidator(trackerWatchParamsSchema), async c => {
      const result = await trackerWatches.refresh(c.get('project'), c.req.valid('param').watchId);
      if (!result) return c.json({ error: 'Tracker observation expired. Reopen the view.' }, 404);
      return c.json(result, 200);
    })
    .get('/tracker/connection', async c => c.json(await trackers.connection(c.get('project').root)))
    .put('/tracker/connection', jsonZodValidator(trackerConnectionInputSchema, { message: 'Invalid tracker credentials. Check the required fields.' }), async c => {
      const project = c.get('project');
      return mutateTracker(project.dataDir, async () => {
        const result = await trackers.saveConnection(project.root, c.req.valid('json'));
        if ('saveFailure' in result) return c.json({ error: result.saveFailure ?? 'Could not save project credentials. Check local storage permissions. Demo mode cannot save credentials.' }, 409);
        await trackerChanged(project);
        return c.json(result, 200);
      });
    })
    .delete('/tracker/connection', async c => {
      const project = c.get('project');
      return mutateTracker(project.dataDir, async () => {
        if (!await trackers.removeConnection(project.root)) return c.json({ error: 'Could not remove project credentials.' }, 409);
        await trackerChanged(project);
        return c.json({ cleared: true as const }, 200);
      });
    })
    // Spec 2026-11-18-shared-tracker-connections. Two segments, so never shadowed by `/tracker/:id`.
    .get('/tracker/connection/shared', async c => c.json(await trackers.sharedConnections(c.get('project').root), 200))
    .put('/tracker/connection/shared', jsonZodValidator(trackerSharedConnectionLinkSchema), async c => {
      const project = c.get('project');
      return mutateTracker(project.dataDir, async () => {
        const result = await trackers.linkSharedConnection(project.root, c.req.valid('json').id);
        if ('missing' in result) return c.json({ error: 'This shared connection no longer exists. Refresh and pick another one.' }, 404);
        if ('saveFailure' in result) return c.json({ error: result.saveFailure ?? 'Could not use the shared connection. Check local storage permissions. Demo mode cannot save credentials.' }, 409);
        await trackerChanged(project);
        return c.json(result, 200);
      });
    })
    .post('/tracker/connection/promote', async c => {
      const project = c.get('project');
      return mutateTracker(project.dataDir, async () => {
        const result = await trackers.promoteConnection(project.root);
        if ('saveFailure' in result) return c.json({ error: result.saveFailure ?? 'Could not share these credentials. Check local storage permissions. Demo mode cannot save credentials.' }, 409);
        await trackerChanged(project);
        return c.json(result, 200);
      });
    })
    .get('/tracker/candidates', queryZodValidator(trackerCandidatesQuerySchema), async c => {
      const result = await trackers.candidates(c.get('project').root, c.req.valid('query'));
      if (!result.available && result.code === 'invalid_cursor') return c.json({ error: result.reason }, 400);
      return c.json(result, 200);
    })
    .get('/tracker/association', async (c) =>
      c.json({ association: await readTrackerAssociation(c.get('project').dataDir) }))
    .put('/tracker/association', jsonZodValidator(trackerAssociationInputSchema), async (c) => {
      const project = c.get('project');
      return mutateTracker(project.dataDir, async () => {
        const result = await trackers.resolve(project.root, c.req.valid('json'));
        if (!result.available) {
          if (result.code === 'not_found') return c.json({ error: result.reason }, 404);
          return c.json({ error: result.reason }, 409);
        }
        if (!await writeTrackerAssociation(project.dataDir, result.association)) {
          return c.json({ error: 'Could not save the tracker connection. Previous connection was preserved.' }, 409);
        }
        await trackerChanged(project);
        return c.json({ association: result.association }, 200);
      });
    })
    .delete('/tracker/association', async (c) => {
      const project = c.get('project');
      return mutateTracker(project.dataDir, async () => {
        if (!await clearTrackerAssociation(project.dataDir)) {
          return c.json({ error: 'Could not disconnect the tracker. Try again.' }, 409);
        }
        await trackerChanged(project);
        return c.json({ cleared: true as const }, 200);
      });
    })
    .get('/tracker', queryZodValidator(trackerListQuerySchema), async (c) => {
      const driver = await trackers.driver(c.get('project').root, c.get('project').dataDir);
      if ('available' in driver) return c.json(driver, 200);
      const { expectedScope } = c.req.valid('query');
      if (expectedScope !== undefined && expectedScope !== trackerReadScope(driver.association)) {
        return c.json({ available: false as const, code: 'source_changed' as const, reason: 'This tracker connection or scope changed. Reload the tracker view.' }, 200);
      }
      const result = await driver.listIssues(c.req.valid('query'));
      if (!result.available && result.code === 'invalid_cursor') return c.json({ error: result.reason }, 400);
      return c.json(result, 200);
    })
    .get('/tracker/search', queryZodValidator(trackerSearchQuerySchema), async (c) => {
      const driver = await trackers.driver(c.get('project').root, c.get('project').dataDir);
      if ('available' in driver) return c.json(driver, 200);
      const { expectedScope } = c.req.valid('query');
      if (expectedScope !== undefined && expectedScope !== trackerReadScope(driver.association)) {
        return c.json({ available: false as const, code: 'source_changed' as const, reason: 'This tracker connection or scope changed. Reload the tracker view.' }, 200);
      }
      const result = await driver.searchItems(c.req.valid('query'));
      if (!result.available && result.code === 'invalid_cursor') return c.json({ error: result.reason }, 400);
      return c.json(result, 200);
    })
    .get('/tracker/:id', paramZodValidator(trackerItemParamsSchema), queryZodValidator(trackerItemQuerySchema), async (c) => {
      const driver = await trackers.driver(c.get('project').root, c.get('project').dataDir);
      if ('available' in driver) return c.json(driver, 200);
      const { expectedScope } = c.req.valid('query');
      if (expectedScope !== undefined && expectedScope !== trackerReadScope(driver.association)) {
        return c.json({ available: false as const, code: 'source_changed' as const, reason: 'This tracker connection or scope changed. Reload the tracker view.' }, 200);
      }
      const result = await driver.getItem(c.req.valid('param').id);
      if (!result.available && result.code === 'not_found') return c.json({ error: result.reason }, 404);
      return c.json(result, 200);
    });

  const pendingHostUpdates = new Set<string>();
  const projectCodeHost = async ({ root, id }: Pick<ProjectContext, 'root' | 'id'>, probe?: { refresh: boolean }) => {
    const remoteUrl = (await getRepoInfo(root, { allowUnborn: true }))?.remote;
    const before = detectCodeHost(remoteUrl);
    if (probe?.refresh) forgetForgeCliHosts();
    const info = probe?.refresh ? detectCodeHost(remoteUrl) : before;
    const setting = forgeSettingOf(root) ?? null;
    if (!info.remote || setting) return { ...info, setting };
    const { host } = info.remote;
    const publishDetection = (old: typeof info.detected, updated: typeof info.detected, settled = false): void => {
      const changed = updated?.kind !== old?.kind || updated?.host !== old?.host;
      if (changed) {
        healthCache = undefined;
        forgetForgeProject(root);
      }
      if (changed || settled) workspaceEvents.emit('project-updated', { id });
    };
    if (probe?.refresh) publishDetection(before.detected, info.detected);
    // A hosted client can edit its git remote. Only a local cockpit can probe an unknown server.
    const canCheckRemote = isLocallyDeployed() && (!info.detected || info.detected.via === 'server');
    const pending = probe && canCheckRemote ? forgeHosts.check(host, probe.refresh) : undefined;
    const key = `${id}\0${host}`;
    if (pending && !pendingHostUpdates.has(key)) {
      pendingHostUpdates.add(key);
      void pending.then(() => publishDetection(info.detected, forgeHosts.detect(host), true)).finally(() => pendingHostUpdates.delete(key));
    }
    const detectedNone = !info.detected && forgeHosts.isNeither(host);
    const question = capabilities().singleProject ? undefined : forgeHosts.question(host);
    const probeNeeded = canCheckRemote && forgeHosts.needsCheck(host);
    return {
      ...info, setting,
      ...(detectedNone ? { detectedNone: true as const } : {}),
      ...(question ? { question } : {}),
      ...(probeNeeded ? { probeNeeded: true as const } : {}),
    };
  };
  const codeHostLoginBody = (state: CodeHostLoginState): CodeHostLoginState => state;
  // Same rule as `/github/login`: it changes a sign-in on the computer cezar runs on.
  const codeHostLoginRefusal = () =>
    capabilities().singleProject
      ? singleProjectRefusal('signing in to GitLab')
      : !capabilities().localHandoff
        ? { error: 'Sign in to GitLab on the machine hosting cezar: run glab auth login there.' }
        : null;
  const codeHostRoutes = new Hono<ProjectApiEnv>()
    .get('/code-host', async (c) => c.json(await projectCodeHost(c.get('project'))))
    .post('/code-host/detect', queryZodValidator(refreshQuery), async (c) =>
      c.json(await projectCodeHost(c.get('project'), { refresh: c.req.valid('query').refresh === '1' })))
    // A POST, so the origin guard covers it: it runs `glab` against the server the caller names.
    .post('/code-host/check', jsonZodValidator(codeHostCheckInputSchema), async (c) => {
      const { root } = c.get('project');
      const { host, refresh } = c.req.valid('json');
      const hosted = !isLocallyDeployed();
      if (hosted) {
        const { remote } = detectCodeHost((await getRepoInfo(root, { allowUnborn: true }))?.remote);
        if (!hostedGitlabHostAllowed(host, remote?.host)) return c.json({ error: HOSTED_GITLAB_HOST_REFUSAL }, 403);
      }
      if (refresh && !forgeSettingOf(root)) await projectCodeHost(c.get('project'), { refresh: true });
      return c.json(await checkGitlab({ root, host, refresh, hosted }));
    })
    .post('/code-host/login', jsonZodValidator(codeHostLoginInputSchema), async (c) => {
      const refusal = codeHostLoginRefusal();
      if (refusal) return c.json(refusal, 409);
      const { root } = c.get('project');
      const { host, token } = c.req.valid('json');
      if (gitlabLoginNeedsHostConfirmation(host)) {
        return c.json(codeHostLoginBody({ status: 'failed', host, error: 'Confirm this server on the computer running cezar. Sign in there with glab, or set GITLAB_HOST alongside your token.' }), 200);
      }
      const state = await (token === undefined ? gitlabLogin.start(root, host) : gitlabLogin.submitToken(root, host, token));
      return c.json(codeHostLoginBody(state), 200);
    })
    .get('/code-host/login', (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(codeHostLoginBody(gitlabLogin.read(c.get('project').root)), 200);
    })
    .delete('/code-host/login', (c) => {
      const refusal = codeHostLoginRefusal();
      if (refusal) return c.json(refusal, 409);
      gitlabLogin.cancel(c.get('project').root);
      return c.json(codeHostLoginBody({ status: 'idle' }), 200);
    });

  const githubRoutes = new Hono<ProjectApiEnv>()
    // POST deliberately uses the existing CSRF guard and the API client's hosted credentials.
    // JSON raster data cannot execute on the cockpit origin or leak signed redirect URLs.
    .post('/github/asset', jsonZodValidator(githubAssetInputSchema), async (c) => {
      c.header('Cache-Control', 'no-store');
      c.header('X-Content-Type-Options', 'nosniff');
      return c.json(await (await loadProjectForgeReads(c.get('project').root)).asset(c.req.valid('json').url));
    })
    .get(
      '/github',
      // `limit` stays a bare string: the handler's `Number.parseInt`/`Number.isFinite` fallback to
      // 50 already accepts `?limit=banana`, and a numeric schema would 400 it instead.
      queryZodValidator(githubListQuerySchema),
      async (c) => {
        const { root: repoRoot } = c.get('project');
        const query = c.req.valid('query');
        const limit = Number.parseInt(query.limit ?? '', 10);
        return c.json(await (await loadProjectForgeReads(repoRoot)).listItems({
          refresh: query.refresh === '1',
          limit: Number.isFinite(limit) ? limit : 50,
          cursors: {
            issuesCursor: query.issuesCursor,
            prsCursor: query.prsCursor,
            issuesDone: query.issuesDone === '1',
            prsDone: query.prsDone === '1',
          },
        }));
      },
    )

    .get('/github/comments/:kind/:number', queryZodValidator(refreshQuery), async (c) => {
      const { root: repoRoot } = c.get('project');
      const parsed = commentsParams.safeParse({
        kind: c.req.param('kind'),
        number: c.req.param('number'),
      });
      if (!parsed.success) return c.json({ error: 'invalid kind or number' }, 400);
      return c.json(
        await (await loadProjectForgeReads(repoRoot)).comments(parsed.data.kind, parsed.data.number, { refresh: c.req.valid('query').refresh === '1' }),
      );
    })

    // Lazy checks glyphs for on-screen PR rows (#664). Additive sibling of /api/github — the list
    // call dropped `statusCheckRollup` (the dominant cost), so the glyph is hydrated here per
    // visible row. `prs` is a comma-separated list of positive integers, capped at GH_CHECKS_MAX;
    // anything malformed is a 400. Same in-payload availability degrade as the list (never a 5xx).
    // `prs` is the one genuinely REQUIRED query key on this server, so it is the one validated
    // strictly — `.min(1)` because `?prs=` answered `missing prs query` before it answered
    // `invalid prs query`, and both spellings must keep their own words.
    .get('/github/checks', queryZodValidator(z.object({ prs: z.string().min(1) }), { message: 'missing prs query' }), async (c) => {
      const { root: repoRoot } = c.get('project');
      const raw = c.req.valid('query').prs;
      const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
      if (parts.length === 0 || parts.length > GH_CHECKS_MAX) return c.json({ error: 'invalid prs query' }, 400);
      const numbers: number[] = [];
      for (const part of parts) {
        const n = Number(part);
        if (!Number.isInteger(n) || n <= 0 || String(n) !== part) return c.json({ error: 'invalid prs query' }, 400);
        numbers.push(n);
      }
      return c.json(await (await loadProjectForgeReads(repoRoot)).prChecks(numbers));
    })

    // Search across ALL states (#730). Additive sibling of `/github`, which lists the OPEN set
    // only (`gh issue/pr list` defaults to `--state open`) — so the tab's in-memory filter can
    // never match a closed or merged item, and this is the path it falls back to. Same in-payload
    // availability degrade as the list (never a 5xx); malformed params are a 400. Deliberately
    // uncached: it is typed-into, not polled, and the driver's own cap bounds the work.
    .get(
      '/github/search',
      queryZodValidator(
        z.object({
          kind: z.enum(['issue', 'pr']),
          q: z.string().trim().min(1).max(256),
          limit: z.coerce.number().int().positive().max(GH_SEARCH_MAX).optional(),
        }),
        { message: 'invalid search query' },
      ),
      async (c) => {
        const { root: repoRoot } = c.get('project');
        const { kind, q, limit } = c.req.valid('query');
        return c.json(await (await loadProjectForgeReads(repoRoot)).searchItems(kind, q, { limit }));
      },
    )

    // Batched status for the PR/issue chips a task table paints. Additive sibling of
    // /github/checks and shaped like it: comma-separated positive integers, capped at
    // FORGE_REF_STATUS_MAX per kind, malformed input is a 400, and an unreachable forge degrades in
    // the payload. Unlike /github/checks BOTH keys are optional — a table may hold only issues —
    // but at least one must name something, or the request asks for nothing.
    .get(
      '/github/ref-status',
      queryZodValidator(z.object({ prs: z.string().optional(), issues: z.string().optional() })),
      async (c) => {
        const { root: repoRoot } = c.get('project');
        const { prs, issues } = c.req.valid('query');
        const parsedPrs = parseRefNumbers(prs);
        const parsedIssues = parseRefNumbers(issues);
        if (parsedPrs === null || parsedIssues === null) return c.json({ error: 'invalid ref-status query' }, 400);
        if (parsedPrs.length === 0 && parsedIssues.length === 0) {
          return c.json({ error: 'missing prs or issues query' }, 400);
        }
        return c.json(await (await loadProjectForgeReads(repoRoot)).refStatuses({ prs: parsedPrs, issues: parsedIssues }));
      },
    )

    .get(
      '/github/prs/:number/merge-state',
      paramZodValidator(mergeNumberParams, { message: 'invalid pull request number' }),
      queryZodValidator(githubPrMergeStateQuerySchema, { message: 'invalid merge-state query' }),
      async (c) => {
        const { root: repoRoot } = c.get('project');
        const parsed = { data: c.req.valid('param') };
        const query = c.req.valid('query');
        const forge = await mergeForge(repoRoot);
        if (!forge?.prMergeState) return c.json({ available: false, reason: 'GitHub merge state is unavailable' });
        const refresh = query.refresh === '1';
        const state = await forge.prMergeState(parsed.data.number, { refresh });
        if (!state.available) return c.json(state);
        const { headSha } = state.mergeState;
        const [people, since] = await Promise.all([
          query.people === '1' ? forge.prPeople?.(parsed.data.number, { refresh }) : undefined,
          // A merge card's pinned head: how many commits landed since, for its warning.
          query.since && headSha.toLowerCase() !== query.since.toLowerCase() ? forge.commitsSince?.(query.since, headSha) : undefined,
        ]);
        return c.json({ ...state, ...(people ? { people } : {}), ...(since && 'newCommits' in since ? { newCommits: since.newCommits } : {}), ...(since && 'rewritten' in since ? { rewritten: true as const } : {}) });
      },
    )

    .post(
      '/github/prs/:number/merge',
      paramZodValidator(mergeNumberParams, { message: 'invalid pull request number' }),
      jsonZodValidator(githubMergeInputSchema, { message: 'invalid merge request' }),
      async (c) => {
        const project = c.get('project');
        const repoRoot = project.root;
        const refusal = githubOverrideRefusal(forgeSettingOf(repoRoot));
        if (refusal) return c.json({ error: refusal }, 403);
        if (!await canWriteForge(c, () => projectPrUrl(repoRoot, c.req.valid('param').number))) return c.json({ error: 'Your computer is unavailable to merge this pull request.' }, 403);
        if (isLocalReviewTrial() && !trialMerge()) return c.json({ error: 'Merging is unavailable in this preview.' }, 409);
        const parsedNumber = { data: c.req.valid('param') };
        const body = { data: c.req.valid('json') };
        const projectId = project === bootContext ? await resolveBootProject() : project.id;
        const projectStillMatches = forgeProjectApproval(projectId, repoRoot);
        const forge = await mergeForge(repoRoot);
        if (!forge?.mergePR) return c.json({ error: 'GitHub merge is unavailable' }, 409);
        // One merge per base branch at a time, shared with the managers' merges (#2971).
        const known = capabilities().managers !== false
          ? await forge.prMergeState?.(parsedNumber.data.number, { refresh: false }).catch(() => undefined)
          : undefined;
        const mergeBase = known?.available ? known.mergeState.baseRef : undefined;
        const merge = () => forge.mergePR!(parsedNumber.data.number, body.data,
          () => relayApprovalCurrent() && projectStillMatches());
        const result = mergeBase ? await managerEngine.withBaseMergeLock(projectId, mergeBase, merge) : await merge();
        if (result.merged) {
          // We just changed this pull request, so what the ref-status cache holds about it is now
          // known-stale — and its TTL would keep every chip showing the PRE-merge status for up to
          // a minute after the user watched this server merge it. Forget it; the next reader asks
          // the forge, gets `merged`, and then stops polling it at all.
          forgeStatuses(repoRoot).forgetRef(parsedNumber.data.number);
          if ('outcome' in result && result.outcome === 'merged' && capabilities().managers !== false) {
            managerEngine.pullRequestMerged(projectId, parsedNumber.data.number, mergeBase);
          }
        }
        if ('outcome' in result) return c.json(result);
        return c.json(
          {
            error: result.error,
            ...(result.code ? { code: result.code } : {}),
            ...(result.current ? { current: result.current } : {}),
          },
          result.status,
        );
      },
    )

    .get(
      '/github/prs/:number/changes',
      // Split out of one `safeParse` over both inputs, because a path param and the query string
      // are separate validation targets to Hono and only a split makes each visible to the route
      // type. Both keep the single 400 sentence the combined parse answered. `refresh` stays
      // STRICT here (`?refresh=true` is a 400 today, unlike everywhere else on this server).
      paramZodValidator(prChangesParams, { message: 'invalid pull request number or refresh flag' }),
      queryZodValidator(prChangesQuery, { message: 'invalid pull request number or refresh flag' }),
      async (c) => {
        const { root: repoRoot } = c.get('project');
        const parsed = { data: c.req.valid('param') };
        try {
          return c.json(
            await (await loadProjectForgeReads(repoRoot)).prDiff(parsed.data.number, { refresh: c.req.valid('query').refresh === '1' }),
          );
        } catch (err) {
          if (err instanceof ForgePrNotFoundError) return c.json({ error: err.message }, 404);
          throw err;
        }
      },
    )

    // A PR's inline review comments for the task Changes tab (spec 2026-07-18-github-comment-threads,
    // follow-up). Lazy, cached 60 s, and degrades in the payload like /github/comments.
    .get(
      '/github/prs/:number/review-comments',
      paramZodValidator(prChangesParams, { message: 'invalid pull request number' }),
      queryZodValidator(reviewCommentsQuery),
      async (c) => {
        const { root: repoRoot } = c.get('project');
        const { refresh, head } = c.req.valid('query');
        // `head`: a PR the task only declared; its comments are fetched only when that is its head.
        return c.json(await forgeReviews(repoRoot).comments(c.req.valid('param').number, { refresh: refresh === '1', head }));
      },
    )
    // A reply in one of those threads, typed in the Changes tab and posted with the user's own `gh`.
    // The CSRF guard covers it like every mutating route.
    .post(
      '/github/prs/:number/review-comments/:commentId/replies',
      paramZodValidator(githubReviewReplyParamsSchema, { message: 'invalid pull request or comment number' }),
      jsonZodValidator(githubReviewReplyInputSchema, { message: 'invalid reply' }),
      async (c) => {
        const { number, commentId } = c.req.valid('param');
        const result = await forgeReviews(c.get('project').root).reply(number, commentId, c.req.valid('json').body);
        if (!result.ok) return c.json({ error: result.error }, result.status);
        return c.json({ comment: result.comment }, 200);
      },
    );

  // The full comment thread for one issue/PR (#499). Additive sibling of /api/github — lazy
  // (fetched only while a detail view is open), zod-validated params, 400 on garbage, and the
  // same in-payload availability degrade (gh missing / offline / 404 all render as a hint).
  const commentsParams = z.object({
    kind: z.enum(['issue', 'pr']),
    number: z.coerce.number().int().positive(),
  });

  // Task branches are never a base: hide the named ones (no `cez/` prefix) by record. An in-place
  // run's branch is the user's own checkout, so it stays listed.
  const taskOwnedBranches = (store: ProjectContext['store']): Set<string> =>
    new Set(store.listRuns().flatMap((r) => (r.branch && r.worktree !== false ? [r.branch] : [])));
  const runRepoSyncAction = async (
    project: ProjectContext,
    action: (root: string) => Promise<SyncActionResult>,
  ): Promise<{ error: string } | { message: string; sync: RepoSync }> => {
    const info = await repoInfo(project.root);
    if (!info) return { error: 'not a git repository' };
    // A pull moves HEAD and the working files: never under an in-place run's agent.
    if (action === pullRepo || action === syncRepo) {
      const live = project.store
        .listRuns()
        .some((r) => r.worktree === false && (r.status === 'running' || r.status === 'waiting') && !isIdleParked(r));
      if (live) return { error: 'an in-place task is running in this checkout — wait for it to finish' };
    }
    const result = await action(info.root);
    if (!result.ok) return { error: result.error };
    return { message: result.message, sync: await repoSyncStatus(info.root, taskOwnedBranches(project.store)) };
  };

  // ---- chained family: repo / git (project-scoped) ----
  // The Git page's own answer: a repository before its first commit (unborn HEAD) IS this
  // project's repository — it reports its branch and empty history instead of "not a git
  // repository". The DEFAULT getRepoInfo stays commit-requiring on purpose: RunManager reads
  // that null to pick serial in-place execution (pinned in git.test.ts).
  const repoInfo = (root: string) => getRepoInfo(root, { allowUnborn: true });
  const repoRoutes = new Hono<ProjectApiEnv>()
    .get('/repo', async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const info = await repoInfo(repoRoot);
      if (!info)
        return c.json({
          info: null,
          status: [],
          log: [],
          branches: [],
          checkedOutElsewhere: {},
          baseBranch: null,
        });
      const taskBranches = taskOwnedBranches(store);
      const [status, log, listing, held, config] = await Promise.all([
        getStatus(info.root),
        getLog(info.root),
        getBranches(info.root, taskBranches),
        branchesCheckedOutElsewhere(info.root),
        loadConfig(repoRoot),
      ]);
      return c.json({
        info,
        status,
        log,
        ...listing,
        checkedOutElsewhere: Object.fromEntries(listing.branches.flatMap((b) => (held.has(b) ? [[b, held.get(b)!]] : []))),
        baseBranch: config.baseBranch ?? null,
      });
    })

    .get('/repo/diff', async (c) => {
      const { root: repoRoot } = c.get('project');
      const info = await repoInfo(repoRoot);
      if (!info) return c.text('not a git repository');
      return c.text(await getDiff(info.root));
    })

    // One commit's message + stat + patch — the Repo view expands it inline.
    // `?structured=1` is the ADDITIVE sibling (R5 Step 1.7): the new repo view's commit-diff
    // shape `{sha, subject, author, when, files, stat}` with 409 + reason on failure. The
    // legacy text answer below is a protected surface (BACKWARD_COMPATIBILITY.md §2) — its
    // shape, including the in-band failure sentences, stays exactly as it was.
    //
    // `Accept: application/json` reaches the same structured answer without the flag, and
    // `Accept: text/plain` asks for the blob; the flag still wins whenever it is present, and a
    // request with no opinion still gets the blob. See `negotiate`.
    .get('/repo/commit/:sha', queryZodValidator(z.object({ structured: queryValue })), async (c) => {
      const { root: repoRoot } = c.get('project');
      c.header('vary', 'Accept');
      const { structured } = c.req.valid('query');
      const wantsJson =
        structured !== undefined
          ? structured === '1'
          : negotiate(c.req.header('accept'), COMMIT_FORMATS) === 'application/json';
      const info = await repoInfo(repoRoot);
      if (wantsJson) {
        if (!info) return c.json({ error: 'not a git repository' }, 409);
        const result = await collectCommitChanges(info.root, c.req.param('sha'));
        if (!result.ok) return c.json({ error: result.error }, 409);
        return c.json(result.commit);
      }
      if (!info) return c.text('not a git repository');
      try {
        return c.text(await getCommit(info.root, c.req.param('sha')));
      } catch (err) {
        return c.text(`(git show failed: ${err instanceof Error ? err.message : String(err)})`);
      }
    })

    // Structured sibling of the text-blob /api/repo/diff above (protected
    // surface, untouched): the same {files, stat} shape the session /changes
    // route serves, here for the MAIN working tree's uncommitted changes vs
    // HEAD (redesign R5 Step 1.3 — §"Git/session API additions").
    .get('/repo/changes', async (c) => {
      const { root: repoRoot } = c.get('project');
      const info = await repoInfo(repoRoot);
      if (!info) return c.json({ error: 'not a git repository' }, 409);
      // The user's REAL working tree — never stage into their index (a GET must not write).
      const result = await collectChanges(info.root, 'HEAD', {
        intentToAdd: false,
      });
      if (!result.ok) return c.json({ error: result.error }, 409);
      return c.json(result.changes);
    })

    // The repository's whole path index in ONE bounded response (spec
    // `.ai/specs/2026-10-05-repo-file-browser.md`, #1279) — the Git tab's Files sub-tab builds its
    // tree from this and filters it client-side, which is why there is no search endpoint.
    // `git ls-files` is the source, so `.gitignore`d build output and `node_modules` never appear,
    // and the set it returns is the membership guard the content route below enforces.
    .get('/repo/tree', async (c) => {
      const { root: repoRoot } = c.get('project');
      const info = await repoInfo(repoRoot);
      // Same status AND the same words as /repo/changes: the Files tab reads this 409 as "the
      // whole Git view has nothing to show", exactly as the Changes tab does.
      if (!info) return c.json({ error: 'not a git repository' }, 409);
      const result = await listRepoPaths(info.root);
      if (!result.ok) return c.json({ error: result.error }, 409);
      return c.json({ paths: result.paths, truncated: result.truncated });
    })

    // One repository file, for the Files sub-tab's viewer — the `/runs/:id/files` handler's shape
    // with the run lookup replaced by `getRepoInfo`, plus ONE extra guard that the run route does
    // not need and this one cannot do without.
    //
    // This serves the user's REAL checkout, not an isolated worktree. `readWorktreePath` stops
    // traversal, `.git` and symlinks — it knows nothing about `.gitignore`, so on its own
    // `?path=.env` would be served verbatim, and AGENTS.md § Zero config's promise that a
    // repository `.env` is never read would be one fetch away from any cockpit client. The index
    // membership check below is that control: only a path `git ls-files` returned is readable, so
    // the reachable set is exactly what is committed or deliberately left untracked-and-unignored.
    // A TRACKED `.env` stays readable, by design — it is in the index and in the remote already.
    //
    // The index is re-derived per request rather than cached: a cache would serve a file the user
    // has since ignored, and `ls-files` is one bounded subprocess.
    .get('/repo/files', queryZodValidator(repoFileQuerySchema), async (c) => {
      const { root: repoRoot } = c.get('project');
      const query = c.req.valid('query');
      c.header('vary', 'Accept');
      const wantsRaw =
        query.raw !== undefined
          ? query.raw === '1'
          : negotiate(c.req.header('accept'), FILE_FORMATS) === 'image/*';
      const info = await repoInfo(repoRoot);
      if (!info) return c.json({ error: 'not a git repository' }, 409);
      const index = await repoIndexContains(info.root, query.path);
      if (!index.ok) return c.json({ error: index.error }, 409);
      if (!index.indexed) {
        // Deliberately ONE message for "ignored", "untracked and ignored" and "does not exist" —
        // a distinct wording for the ignored case would disclose that an ignored file is present
        // on disk, which is the very thing this guard exists to keep quiet about.
        return c.json({ error: `path is not in the repository index: ${query.path}` }, 409);
      }
      const result = await readWorktreePath(info.root, query.path);
      if (result.kind === 'invalid' || result.kind === 'missing') {
        return c.json({ error: result.error }, 409);
      }
      if (result.kind === 'dir') {
        // Reachable despite every indexed path being a file: a submodule is one `ls-files` entry
        // that resolves to a directory. Refused in the resolver's own grammar rather than
        // inventing a submodule view.
        return c.json({ error: `not a regular file: ${result.path}` }, 409);
      }
      if (wantsRaw) {
        const mime = imageMimeType(result.path);
        if (mime === null || result.tooLarge) {
          // `?raw=1` asked for bytes, so it hears why it cannot have them; a mere `Accept`
          // preference falls through to the JSON answer. Same split as `/runs/:id/files`.
          if (query.raw !== undefined) {
            const error =
              mime === null
                ? `raw serving is limited to images: ${result.path}`
                : `file too large to serve raw (${result.size} bytes): ${result.path}`;
            return c.json({ error }, 409);
          }
        } else {
          const bytes = await readFile(join(info.root, result.path));
          return c.body(new Uint8Array(bytes).buffer as ArrayBuffer, 200, {
            'content-type': mime,
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          });
        }
      }
      return c.json({
        // `as const` or Hono's inference widens the literal to `string` and the consumer's
        // discriminated narrowing collapses to `never` — the same trap `/runs/:id/files` documents.
        type: 'file' as const,
        path: result.path,
        size: result.size,
        binary: result.binary,
        tooLarge: result.tooLarge,
        ...(result.content !== undefined ? { content: result.content } : {}),
      });
    })

    .post('/repo/branch', jsonZodValidator(() => repoBranchSchema), async (c) => {
      const { root: repoRoot } = c.get('project');
      const info = await repoInfo(repoRoot);
      if (!info) return c.json({ error: 'not a git repository' }, 409);
      const parsed = { data: c.req.valid('json') };
      const result = await createOrSwitchBranch(info.root, parsed.data.name, parsed.data.from);
      if (!result.ok) return c.json({ error: result.error }, 409);
      return c.json({ branch: result.branch, created: result.created });
    })

    // Source-Control sync (spec 2026-10-19-repo-git-sync): offline status, explicit network.
    .get('/repo/sync', async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const info = await repoInfo(repoRoot);
      if (!info) return c.json({ error: 'not a git repository' }, 409);
      return c.json(await repoSyncStatus(info.root, taskOwnedBranches(store)));
    })
    .post('/repo/fetch', async (c) => {
      const r = await runRepoSyncAction(c.get('project'), fetchRepo);
      return 'error' in r ? c.json({ error: r.error }, 409) : c.json({ message: r.message, sync: r.sync });
    })
    .post('/repo/pull', async (c) => {
      const r = await runRepoSyncAction(c.get('project'), pullRepo);
      return 'error' in r ? c.json({ error: r.error }, 409) : c.json({ message: r.message, sync: r.sync });
    })
    .post('/repo/push', async (c) => {
      const r = await runRepoSyncAction(c.get('project'), pushRepo);
      return 'error' in r ? c.json({ error: r.error }, 409) : c.json({ message: r.message, sync: r.sync });
    })
    .post('/repo/sync', async (c) => {
      const r = await runRepoSyncAction(c.get('project'), syncRepo);
      return 'error' in r ? c.json({ error: r.error }, 409) : c.json({ message: r.message, sync: r.sync });
    });

  // An explicit "auto" default becomes `''` on the wire (#906): the empty id IS
  // auto in every model picker, so an older cockpit reading this answer shows
  // auto too rather than tripping over an unknown sentinel. Only `true` counts —
  // `false` is the absence of an opinion, not an opinion.
  // Typed rather than left to `Object.fromEntries`' index signature: `configAnswer`'s return type
  // is asserted `Exact` against `configResponseSchema` (contract-parity.workspace.test.ts), and an
  // index signature leaking into the spread would widen `defaultModels` past the contract.
  const autoModelOverrides = (auto: CezConfig['defaultModelsAuto']): AgentModelDefaults =>
    Object.fromEntries(
      Object.entries(auto ?? {})
        .filter(([, isAuto]) => isAuto === true)
        .map(([runner]) => [runner, '']),
    );

  // The Settings → Agents knobs in one read (R6 Step 1.5) — an ADDITIVE
  // sibling of PUT /api/config below; /api/health keeps its protected shape.
  const configAnswer = async (repoRoot: string, config: CezConfig) => {
    const lifecycle = await readLifecycleConfigOrDefault(repoRoot, { trust: false });
    const nativeModels = await readAgentModelDefaults(repoRoot);
    const modelsLocked = agentModelsLocked(repoRoot);
    return {
      baseBranch: config.baseBranch ?? null,
      defaultRunner: config.defaultRunner,
      systemPrompt: config.systemPrompt ?? null,
      branchNaming: config.branchNaming ?? null,
      // Native defaults seed each runner independently. A Cezar preset remains
      // selectable unless the operator opts into the fixed-model policy.
      // An explicit auto override (#906) answers `''` for that runner — the one
      // way to say "ignore the agent's own configured default" without editing
      // the vendor's settings file. It layers over the native seed and under a
      // repo preset, so setting a preset later simply wins.
      defaultModels: modelsLocked
        ? nativeModels
        : {
            ...nativeModels,
            ...autoModelOverrides(config.defaultModelsAuto),
            ...(config.defaultModels ?? {}),
          },
      modelsLocked,
      maxParallel: config.maxParallel,
      memoryLimitMb: config.memoryLimitMb ?? null,
      // Count-based worktree retention (#483): keep the last N finished worktrees
      // on disk. 0 = unlimited. Always materialized (schema default 10).
      worktreeRetention: config.worktreeRetention,
      worktreeIdleDays: await resolveWorktreeIdleDays(repoRoot),
      worktreeIdleDaysOwn: config.worktreeIdleDays !== undefined,
      archivedTaskDeleteDays: await resolveArchivedTaskDeleteDays(repoRoot),
      archivedTaskDeleteDaysOwn: config.archivedTaskDeleteDays !== undefined,
      taskFinish: await resolveTaskFinish(repoRoot),
      taskFinishOwn: config.taskFinish !== undefined,
      ...(lifecycle.configured ? { worktreeLifecycle: lifecycle.config, worktreeLifecycleRevision: lifecycle.revision! } : {}),
      // Live title updates (task auto-naming spec): tri-state — null means "no
      // config key, the CEZ_TITLE_UPDATES env default (ON) decides".
      liveTitleUpdates: config.liveTitleUpdates ?? null,
      // Optional review gate (#489): tri-state — null means "no config key, the
      // CEZ_REVIEW_GATE env default (OFF) decides".
      reviewGate: config.reviewGate ?? null,
      // Multi-model harness feature flag: off by default; gates the harness
      // workflows, the composer's Multi-model tab and the Settings section.
      multiModel: config.multiModel,
      profile: config.profile ?? null,
      taskWorkspace: config.taskWorkspace ?? null,
      landing: config.landing ?? null,
      landingBlocked:
        config.landing === 'auto' && (await isLifecycleConfigTracked(repoRoot).catch(() => true))
          ? 'auto-land is not honored: .ai/cezar/config.json is tracked by git, and only local configuration can grant it'
          : null,
      requiredChecks: config.requiredChecks ?? [],
      defaultSkill: config.defaultSkill ?? null,
      askSkill: config.askSkill ?? null,
      teamSkills: config.skillsRepos.length > 0,
      bypassPermissions: config.bypassPermissions === true,
      bypassPermissionsBlocked: await bypassPermissionsBlocked(repoRoot, config, { hosted: !capabilities().localHandoff }),
    };
  };
  // ---- chained family: per-repo config (project-scoped) ----
  const configRoutes = new Hono<ProjectApiEnv>()
    .get('/config', async (c) => {
      const repoRoot = c.get('project').root;
      try { return c.json(await configAnswer(repoRoot, await loadConfig(repoRoot))); }
      catch (error) { return lifecycleError(c, error); }
    })

    .put('/config', jsonZodValidator(setConfigInputSchema), async (c) => {
      const { root: repoRoot, dataDir } = c.get('project');
      const parsed = { data: c.req.valid('json') };
      // The auto override is a model choice too (#906), so the fixed-model
      // policy refuses it on exactly the same terms as a preset.
      if (
        agentModelsLocked(repoRoot) &&
        (parsed.data.defaultModels !== undefined || parsed.data.defaultModelsAuto !== undefined)
      ) {
        return c.json({ error: AGENT_MODELS_LOCKED_ERROR }, 409);
      }
      // Turning approvals off widens what an agent may do on the host; turning them back on is always allowed.
      if (parsed.data.bypassPermissions === true && !capabilities().localHandoff) {
        return c.json({ error: BYPASS_PERMISSIONS_HOSTED }, 409);
      }
      try {
        const configPath = join(dataDir, 'config.json');
        const save = async (locked: boolean) => {
          let raw: Record<string, unknown> = {};
          try { raw = await readLifecycleConfigRaw(repoRoot); }
          catch (error) {
            // Malformed or unreadable — start fresh, as before scripts existed. Unlocked (symlinked
            // data dir) reads the file the way the old route did.
            if (locked && !(error instanceof LifecycleConfigError)) throw error;
            if (!locked) {
              try {
                const existing: unknown = JSON.parse(await readFile(configPath, 'utf8'));
                if (existing && typeof existing === 'object' && !Array.isArray(existing)) raw = existing as Record<string, unknown>;
              } catch { /* missing or malformed — start fresh */ }
            }
          }
          lifecycleConfigFromRaw(raw); // An unrelated save cannot silently repair or reset unsupported hooks.
          if (parsed.data.worktreeLifecycle !== undefined) {
            if (parsed.data.worktreeLifecycleRevision === undefined) throw new Error('Reload settings before saving worktree scripts: revision is required');
            if (parsed.data.worktreeLifecycle !== null) {
              for (const entry of [...parsed.data.worktreeLifecycle.afterCreate, ...parsed.data.worktreeLifecycle.beforeRemove]) validateLifecycleCommand(entry.command);
              const scripts = parsed.data.worktreeLifecycle.afterCreate.length + parsed.data.worktreeLifecycle.beforeRemove.length;
              if (scripts > 0 && await isLifecycleConfigTracked(repoRoot)) throw new LifecycleConfigError(TRACKED_CONFIG_ERROR);
            }
            raw = applyLifecycleConfigUpdate(raw, parsed.data.worktreeLifecycle, parsed.data.worktreeLifecycleRevision);
          }
          if (parsed.data.baseBranch !== undefined) {
            if (parsed.data.baseBranch === null) delete raw.baseBranch;
            else raw.baseBranch = parsed.data.baseBranch;
          }
          if (parsed.data.defaultRunner !== undefined) raw.defaultRunner = parsed.data.defaultRunner;
          if (parsed.data.systemPrompt !== undefined) {
            // '' and null both clear: an emptied textarea means "no extra prompt".
            if (parsed.data.systemPrompt === null || parsed.data.systemPrompt === '') {
              delete raw.systemPrompt;
            } else {
              raw.systemPrompt = parsed.data.systemPrompt;
            }
          }
          if (parsed.data.branchNaming !== undefined) {
            // Same clearing rule as systemPrompt: an emptied textarea means `cez/<id8>` again.
            if (parsed.data.branchNaming === null || parsed.data.branchNaming === '') {
              delete raw.branchNaming;
            } else {
              raw.branchNaming = parsed.data.branchNaming;
            }
          }
          if (parsed.data.maxParallel !== undefined) raw.maxParallel = parsed.data.maxParallel;
          if (parsed.data.worktreeRetention !== undefined) {
            // null clears back to the default (10); a number (including 0 = unlimited)
            // is stored as-is.
            if (parsed.data.worktreeRetention === null) delete raw.worktreeRetention;
            else raw.worktreeRetention = parsed.data.worktreeRetention;
          }
          if (parsed.data.worktreeIdleDays !== undefined) {
            if (parsed.data.worktreeIdleDays === null) delete raw.worktreeIdleDays;
            else raw.worktreeIdleDays = parsed.data.worktreeIdleDays;
          }
          if (parsed.data.archivedTaskDeleteDays !== undefined) {
            if (parsed.data.archivedTaskDeleteDays === null) delete raw.archivedTaskDeleteDays;
            else raw.archivedTaskDeleteDays = parsed.data.archivedTaskDeleteDays;
          }
          if (parsed.data.taskFinish !== undefined) {
            if (parsed.data.taskFinish === null) delete raw.taskFinish;
            else raw.taskFinish = parsed.data.taskFinish;
          }
          if (parsed.data.liveTitleUpdates !== undefined) {
            if (parsed.data.liveTitleUpdates === null) delete raw.liveTitleUpdates;
            else raw.liveTitleUpdates = parsed.data.liveTitleUpdates;
          }
          if (parsed.data.reviewGate !== undefined) {
            if (parsed.data.reviewGate === null) delete raw.reviewGate;
            else raw.reviewGate = parsed.data.reviewGate;
          }
          // Trunk-based keys (spec 2026-10-20-trunk-based-projects): null or '' clears.
          for (const key of ['profile', 'taskWorkspace', 'landing', 'defaultSkill', 'askSkill'] as const) {
            const value = parsed.data[key];
            if (value === undefined) continue;
            if (value === null || value === '') delete raw[key];
            else raw[key] = value;
          }
          if (parsed.data.requiredChecks !== undefined) {
            if (!parsed.data.requiredChecks?.length) delete raw.requiredChecks;
            else raw.requiredChecks = parsed.data.requiredChecks;
          }
          // Only a real opinion is stored: off deletes the key.
          if (parsed.data.bypassPermissions !== undefined) {
            if (parsed.data.bypassPermissions === true) raw.bypassPermissions = true;
            else delete raw.bypassPermissions;
          }
          if (parsed.data.teamSkills === false) raw.skillsRepos = [];
          else if (parsed.data.teamSkills === true && Array.isArray(raw.skillsRepos) && raw.skillsRepos.length === 0) {
            delete raw.skillsRepos;
          }
          if (parsed.data.memoryLimitMb !== undefined) {
            // null or 0 both mean "no ceiling" — drop the key back to the default.
            if (parsed.data.memoryLimitMb === null || parsed.data.memoryLimitMb === 0) {
              delete raw.memoryLimitMb;
            } else {
              raw.memoryLimitMb = parsed.data.memoryLimitMb;
            }
          }
          if (parsed.data.defaultModels !== undefined) {
            // Per-runner merge, so setting codex's preset never clobbers claude's.
            const current =
              raw.defaultModels && typeof raw.defaultModels === 'object'
                ? { ...(raw.defaultModels as Record<string, unknown>) }
                : {};
            for (const [runner, model] of Object.entries(parsed.data.defaultModels)) {
              if (model === undefined) continue;
              if (model === null || model === '') delete current[runner];
              else current[runner] = model;
            }
            if (Object.keys(current).length === 0) delete raw.defaultModels;
            else raw.defaultModels = current;
          }
          if (parsed.data.defaultModelsAuto !== undefined) {
            // Same per-runner merge as the presets above, and the same "store only a
            // real opinion" rule: `false`/`null` deletes rather than persisting a
            // key that means nothing (#906).
            const current =
              raw.defaultModelsAuto && typeof raw.defaultModelsAuto === 'object'
                ? { ...(raw.defaultModelsAuto as Record<string, unknown>) }
                : {};
            for (const [runner, isAuto] of Object.entries(parsed.data.defaultModelsAuto)) {
              if (isAuto === undefined) continue;
              if (isAuto) current[runner] = true;
              else delete current[runner];
            }
            if (Object.keys(current).length === 0) delete raw.defaultModelsAuto;
            else raw.defaultModelsAuto = current;
          }
          if (locked) await atomicLifecycleWrite(configPath, raw);
          else {
            await mkdir(dataDir, { recursive: true });
            await writeFile(configPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
          }
        };
        // All config writers share this short lock with the transition's final revision check.
        try { await withLifecycleConfigLock(repoRoot, () => save(true)); }
        catch (error) {
          // The lifecycle store refuses a symlinked data dir; settings without scripts still save.
          if (!(error instanceof LifecycleStoreError) || parsed.data.worktreeLifecycle !== undefined) throw error;
          await save(false);
        }
        // A new keep-limit applies now, not at the next finished task (#2003).
        if (parsed.data.worktreeRetention !== undefined || parsed.data.worktreeIdleDays !== undefined || parsed.data.archivedTaskDeleteDays !== undefined) c.get('project').manager.scheduleRetention();
        return c.json(await configAnswer(repoRoot, await loadConfig(repoRoot)));
      } catch (error) { return lifecycleError(c, error); }
    });

  // Set/clear the agents' config knobs (Settings → Agents; the Repo tab's
  // base-branch picker). Merges into the RAW config.json so user keys
  // (skillsRepos…) survive and schema defaults are never materialized into
  // the file. All fields optional + additive: `null` (and `''` for the
  // R6 keys) clears a knob back to its default.
  const setAgentConfigSchema = z.object({
    content: z.string().max(2_000_000),
    version: z.string().nullable(),
  });

  // ---- chained family: agent-config (project-scoped) -----------------------
  // Agent config is project-scoped (spec #404, adapted to the multi-project
  // route seam from #521): handlers resolve the selected repo through the
  // same ProjectContext as every other mirrored route. Chained (not statements)
  // so `AppType` carries it — see `healthRoutes`.
  const agentConfigRoutes = new Hono<ProjectApiEnv>()
    .get('/agent-config', async (c) => {
      const editable = capabilities().localHandoff;
      return c.json(await listAgentConfig(c.get('project').root, process.env, editable));
    })

    .get('/agent-config/:id', async (c) => {
      const id = c.req.param('id');
      const def = findConfigFile(id);
      if (!def) return c.json({ error: 'unknown config file' }, 404);
      if (def.tracked === 'outside-repo' && !capabilities().localHandoff) {
        return c.json(
          {
            error: 'this file lives in your home directory and is not served in hosted mode (CEZ_REMOTE)',
          },
          409,
        );
      }
      const read = await readConfigFile(id, c.get('project').root);
      if (read === null) return c.json({ error: 'unknown config file' }, 404);
      if ('error' in read) return c.json({ error: read.error }, 500);
      return c.json(read);
    })

    .put('/agent-config/:id', jsonZodValidator(setAgentConfigSchema), async (c) => {
      // Config files may define hooks and MCP commands, so writes remain a
      // local-machine capability and are re-gated on every request.
      if (!capabilities().localHandoff) {
        return c.json(
          {
            error:
              'editing agent config is disabled in hosted mode (CEZ_REMOTE) — edit it from the machine that owns the checkout',
          },
          409,
        );
      }
      const parsed = { data: c.req.valid('json') };
      const out = await writeConfigFile(
        c.req.param('id'),
        parsed.data.content,
        parsed.data.version,
        c.get('project').root,
      );
      if (out === null) return c.json({ error: 'unknown config file' }, 404);
      if (!out.ok) return c.json({ error: out.error }, out.status);
      return c.json(out.read);
    });

  // Repo view branch actions: switch to an existing branch, or create one
  // (from `from` or HEAD) and switch. Predictable git failures — invalid
  // name, unknown `from`, dirty-tree checkout conflict — are 409 + reason.
  const repoBranchSchema = z.object({
    name: z.string().trim().min(1).max(200),
    from: z.string().trim().min(1).max(200).optional(),
  });
  // ---- assemble the chained families --------------------------------------
  // Every chained family is registered ONCE and mounted into the versioned table. There is no
  // second, unversioned spelling: `/api/*` was removed once the whole API was reachable under
  // `/api/v1` (BACKWARD_COMPATIBILITY.md §2). One surface means one thing to keep working, and
  // it is the one the typed client describes.
  //
  // MOUNT ORDER IS REGISTRATION ORDER. Hono matches in the order routes were added, so each
  // family keeps its internal order and the families keep theirs relative to each other.
  //
  // Written as ONE chained expression because that is the only shape Hono can infer route types
  // from — it is what puts these routes in `AppType`, and so in the typed client.
  /** One refusal sentence for every terminal route, or null when a shell is allowed here. */
  const terminalPolicyRefusal = (caps: ReturnType<typeof capabilities>): string | null =>
    caps.terminal
      ? null
      : 'the terminal is disabled on this cockpit — it is off in hosted mode unless CEZ_TERMINAL=1';

  /** The topic a client subscribes to for "there is new output". Derived, never stored, so the
   *  session id stays the only identity. */
  const terminalTopic = (sessionId: string) => `terminal:${sessionId}`;
  const withTopic = (session: TerminalSessionInfo) => ({ ...session, topic: terminalTopic(session.id) });

  /**
   * Publish a cursor — and ONLY a cursor — whenever a session produces output or exits.
   *
   * The hub's topics are workspace-level and readable by anything the upgrade guard trusts, so
   * nothing that is terminal CONTENT may ride one. A monotonically growing number tells the
   * cockpit "there is more", and it then reads the bytes over the same authenticated HTTP as
   * everything else. The registration disposes itself when the session goes, the way a tracker
   * watch does.
   */
  const registerTerminalTopic = (sessionId: string) => {
    if (!deps.socketHub) return;
    const read = () => ({ cursor: terminalSessions.read(sessionId, Number.MAX_SAFE_INTEGER)?.cursor ?? 0 });
    const remove = deps.socketHub.registerTopic(terminalTopic(sessionId), {
      snapshot: async () => read(),
      start: (publish) => terminalSessions.subscribe(sessionId, () => publish(read())),
    });
    // The registry forgets an exited session a minute later; drop the topic with it rather than
    // leaving a name that answers forever.
    terminalSessions.subscribe(sessionId, () => {
      if (!terminalSessions.get(sessionId)) remove();
    });
  };

  /** The session named by this URL, but only if it belongs to a run of THIS project: an owner key
   *  passed as `:id` (a project's `project:<root>`, another project's run) never matches. */
  const terminalFor = (store: RunStore, { id, sessionId }: { id: string; sessionId: string }): TerminalSessionInfo | null => {
    const session = terminalSessions.get(sessionId);
    return session && session.runId === id && store.getRun(id) ? session : null;
  };
  /** The same ownership check for a project's own terminals: a task's session id never answers here. */
  const projectTerminalFor = (root: string, sessionId: string): TerminalSessionInfo | null => {
    const session = terminalSessions.get(sessionId);
    return session && session.runId === projectTerminalOwner(root) ? session : null;
  };
  /** A terminal state answer for `owner` — shared by the task and project terminals. */
  const terminalStateFor = async (owner: string) => {
    const refusal = terminalPolicyRefusal(capabilities());
    if (refusal) return terminalStateSchema.parse({ available: false, reason: refusal, sessions: [] });
    const binding = await loadPty();
    // One `ps` reading names every tab and answers "is anything running" for all of them. An owner
    // with no live shell has nothing to name: the branch list polls every row, most of them shell-less.
    if (terminalSessions.listFor(owner).some((session) => session.exitCode === null)) terminalSessions.observe(await processSnapshot());
    return terminalStateSchema.parse({
      available: binding.available,
      ...(binding.available ? {} : { reason: binding.reason }),
      sessions: terminalSessions.listFor(owner).map(withTopic),
      // What a new tab may be opened with (spec §6, "shell selection"). Sent only when the PTY
      // is actually available, because a cockpit that cannot open a terminal has no use for a
      // list of shells it cannot spawn.
      ...(binding.available ? { shells: discoverShells() } : {}),
    });
  };

  /**
   * The workspace terminal (spec `.ai/specs/2026-10-07-task-workspace.md` §6, Milestone 2).
   *
   * Every route answers 409 unless `capabilities().terminal` allows a shell here — policy first,
   * before anything touches a PTY. A session is addressed by id but ALWAYS re-checked against the
   * run in the path, so one task's url can never drive another task's shell.
   *
   * Output is never pushed over the WebSocket. The topic carries a cursor and nothing else; the
   * bytes come back over the same authenticated HTTP the rest of the cockpit uses. That keeps
   * terminal content off a workspace-level bus entirely — the hub's topics are single-mount and
   * readable by anything the upgrade guard trusts, and a shell's output is the last thing that
   * should ride one.
   */
  const terminalRoutes = new Hono<ProjectApiEnv>()
    // The branch list's dots in one read: one `ps` for every task, none when no task here has a live shell.
    .get('/terminals/busy', async (c) => {
      const refusal = terminalPolicyRefusal(capabilities());
      if (refusal) return c.json({ error: refusal }, 409);
      const { store } = c.get('project');
      const mine = () => terminalSessions.list().filter((session) => session.exitCode === null && store.getRun(session.runId));
      if (mine().length > 0) terminalSessions.observe(await processSnapshot());
      const runIds = [...new Set(mine().filter((session) => session.busy === true).map((session) => session.runId))];
      return c.json({ runIds });
    })
    .get('/runs/:id/terminal', async (c) => {
      const { store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      return c.json(await terminalStateFor(run.id));
    })
    .post('/runs/:id/terminal', jsonZodValidator(terminalCreateSchema), async (c) => {
      const { root: repoRoot, store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      const refusal = terminalPolicyRefusal(capabilities());
      if (refusal) return c.json({ error: refusal }, 409);
      // The task's OWN tree or nothing. Falling back to the repo root the way open-in-cli
      // does would put the user in the boot checkout while the header says they are in a task —
      // exactly the "panels must not silently display the boot repo" rule (spec §3.3). A
      // worktree-off task is not that fallback: the repo checkout IS the tree it ran in.
      const cwd = workingDirectoryOf(run, repoRoot);
      if (!cwd) {
        return c.json({ error: 'this task has no worktree to open a terminal in' }, 409);
      }
      const created = await terminalSessions.create({
        runId: run.id,
        cwd,
        ...c.req.valid('json'),
      });
      if (!created.ok) return c.json({ error: created.reason }, 409);
      registerTerminalTopic(created.session.id);
      return c.json(terminalSessionSchema.parse(withTopic(created.session)), 201);
    })
    .get(
      '/runs/:id/terminal/:sessionId/output',
      paramZodValidator(terminalSessionParamsSchema),
      queryZodValidator(terminalOutputQuerySchema),
      async (c) => {
        const session = terminalFor(c.get('project').store, c.req.valid('param'));
        if (!session) return c.json({ error: 'terminal session not found' }, 404);
        // Policy is re-checked on the READ too, not only on create and write: `CEZ_TERMINAL` is
        // read live, so turning it off must stop a session's output being served from under a
        // cockpit that is no longer allowed one — a shell's scrollback is the content this flag
        // exists to withhold.
        const outputRefusal = terminalPolicyRefusal(capabilities());
        if (outputRefusal) return c.json({ error: outputRefusal }, 409);
        const read = terminalSessions.read(session.id, c.req.valid('query').cursor ?? 0);
        if (!read) return c.json({ error: 'terminal session not found' }, 404);
        c.header('Cache-Control', 'no-store');
        return c.json(terminalOutputSchema.parse(read));
      },
    )
    .post(
      '/runs/:id/terminal/:sessionId/input',
      paramZodValidator(terminalSessionParamsSchema),
      jsonZodValidator(terminalInputSchema),
      async (c) => {
        const session = terminalFor(c.get('project').store, c.req.valid('param'));
        if (!session) return c.json({ error: 'terminal session not found' }, 404);
        const refusal = terminalPolicyRefusal(capabilities());
        if (refusal) return c.json({ error: refusal }, 409);
        // A write to a shell that has already exited is not an error: the client may not have
        // learned about the exit yet, and the exit code is in every output read anyway.
        return c.json({ delivered: terminalSessions.write(session.id, c.req.valid('json').data) });
      },
    )
    .post(
      '/runs/:id/terminal/:sessionId/resize',
      paramZodValidator(terminalSessionParamsSchema),
      jsonZodValidator(terminalResizeSchema),
      async (c) => {
        const session = terminalFor(c.get('project').store, c.req.valid('param'));
        if (!session) return c.json({ error: 'terminal session not found' }, 404);
        const resizeRefusal = terminalPolicyRefusal(capabilities());
        if (resizeRefusal) return c.json({ error: resizeRefusal }, 409);
        const { cols, rows } = c.req.valid('json');
        return c.json({ resized: terminalSessions.resize(session.id, cols, rows) });
      },
    )
    .get('/runs/:id/terminal/urls', async (c) => {
      const { store } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      // Probed on read rather than on a timer: the list is only looked at while the drawer is
      // open, and an idle cockpit should cost no connections at all.
      const urls = await detectedUrls.refresh(run.id);
      c.header('Cache-Control', 'no-store');
      return c.json(detectedUrlsSchema.parse({ urls }));
    })
    .get('/runs/:id/terminal/commands', async (c) => {
      const { root: repoRoot, store, dataDir } = c.get('project');
      const run = store.getRun(c.req.param('id'));
      if (!run) return c.json({ error: 'not found' }, 404);
      // The task's own tree or nothing: suggesting the boot repo's scripts for a task would
      // offer commands that run against the wrong tree (spec §3.3). Same tree the terminal opens.
      const worktree = workingDirectoryOf(run, repoRoot);
      // A project with its own setup scripts (#1495) prepares its worktrees itself; the automatic
      // install is only for the zero-config project that has none.
      const setupScripts = (await readLifecycleConfigOrDefault(repoRoot)).config.afterCreate.length;
      const [commands, install] = worktree
        ? await Promise.all([discoverCommands(worktree), setupScripts > 0 ? null : installCommand(worktree)])
        : [[], null];
      const recipe = effectiveStartApp(await readStartApp(dataDir, repoRoot));
      return c.json(
        discoveredCommandsSchema.parse({ commands, ...(install ? { install } : {}), ...(recipe ? { recipe } : {}) }),
      );
    })
    // The project's start recipe (spec `2026-10-09-design-mode` §7c): the team's in the repo
    // config, the user's own in their registry entry. Writing one stores a command a terminal will
    // later run, so it is refused wherever the terminal is.
    .get('/start-app', async (c) => {
      const { root, dataDir } = c.get('project');
      return c.json(startAppStateSchema.parse(await readStartApp(dataDir, root)));
    })
    .put('/start-app', jsonZodValidator(startAppSetSchema), async (c) => {
      const refusal = terminalPolicyRefusal(capabilities());
      if (refusal) return c.json({ error: refusal }, 409);
      const { root, dataDir } = c.get('project');
      const { scope, recipe } = c.req.valid('json');
      try {
        if (!(await writeStartApp(dataDir, root, scope, recipe))) {
          return c.json({ error: 'This project is not in your project list, so it cannot keep a recipe of your own.' }, 409);
        }
      } catch (error) { return c.json({ error: error instanceof Error ? error.message : 'The start recipe could not be saved' }, 409); }
      return c.json(startAppStateSchema.parse(await readStartApp(dataDir, root)));
    })
    // Deliberately NOT policy-gated: stopping a shell is the one terminal action that reduces
    // exposure, and refusing it with the flag off would strand a running process tree with no
    // way to reach it.
    .delete('/runs/:id/terminal/:sessionId', paramZodValidator(terminalSessionParamsSchema), async (c) => {
      const session = terminalFor(c.get('project').store, c.req.valid('param'));
      if (!session) return c.json({ error: 'terminal session not found' }, 404);
      terminalSessions.kill(session.id);
      return c.json({ stopped: true });
    })
    // The project terminal (#1526): the same shells, owned by the project and opened in its root
    // rather than in a task's worktree. Same policy gate, same cursor transport, same registry.
    .get('/terminal', async (c) => c.json(await terminalStateFor(projectTerminalOwner(c.get('project').root))))
    .post('/terminal', jsonZodValidator(terminalCreateSchema), async (c) => {
      const { root } = c.get('project');
      const refusal = terminalPolicyRefusal(capabilities());
      if (refusal) return c.json({ error: refusal }, 409);
      const created = await terminalSessions.create({ runId: projectTerminalOwner(root), cwd: root, ...c.req.valid('json') });
      if (!created.ok) return c.json({ error: created.reason }, 409);
      registerTerminalTopic(created.session.id);
      return c.json(terminalSessionSchema.parse(withTopic(created.session)), 201);
    })
    .get('/terminal/commands', async (c) => {
      const { root, dataDir } = c.get('project');
      const setupScripts = (await readLifecycleConfigOrDefault(root)).config.afterCreate.length;
      const [commands, install] = await Promise.all([discoverCommands(root), setupScripts > 0 ? null : installCommand(root)]);
      const recipe = effectiveStartApp(await readStartApp(dataDir, root));
      return c.json(
        discoveredCommandsSchema.parse({ commands, ...(install ? { install } : {}), ...(recipe ? { recipe } : {}) }),
      );
    })
    .get(
      '/terminal/:sessionId/output',
      paramZodValidator(projectTerminalSessionParamsSchema),
      queryZodValidator(terminalOutputQuerySchema),
      async (c) => {
        const session = projectTerminalFor(c.get('project').root, c.req.valid('param').sessionId);
        if (!session) return c.json({ error: 'terminal session not found' }, 404);
        const refusal = terminalPolicyRefusal(capabilities());
        if (refusal) return c.json({ error: refusal }, 409);
        const read = terminalSessions.read(session.id, c.req.valid('query').cursor ?? 0);
        if (!read) return c.json({ error: 'terminal session not found' }, 404);
        c.header('Cache-Control', 'no-store');
        return c.json(terminalOutputSchema.parse(read));
      },
    )
    .post(
      '/terminal/:sessionId/input',
      paramZodValidator(projectTerminalSessionParamsSchema),
      jsonZodValidator(terminalInputSchema),
      async (c) => {
        const session = projectTerminalFor(c.get('project').root, c.req.valid('param').sessionId);
        if (!session) return c.json({ error: 'terminal session not found' }, 404);
        const refusal = terminalPolicyRefusal(capabilities());
        if (refusal) return c.json({ error: refusal }, 409);
        return c.json({ delivered: terminalSessions.write(session.id, c.req.valid('json').data) });
      },
    )
    .post(
      '/terminal/:sessionId/resize',
      paramZodValidator(projectTerminalSessionParamsSchema),
      jsonZodValidator(terminalResizeSchema),
      async (c) => {
        const session = projectTerminalFor(c.get('project').root, c.req.valid('param').sessionId);
        if (!session) return c.json({ error: 'terminal session not found' }, 404);
        const refusal = terminalPolicyRefusal(capabilities());
        if (refusal) return c.json({ error: refusal }, 409);
        const { cols, rows } = c.req.valid('json');
        return c.json({ resized: terminalSessions.resize(session.id, cols, rows) });
      },
    )
    // Not policy-gated, like the task terminal's DELETE: stopping a shell only reduces exposure.
    .delete('/terminal/:sessionId', paramZodValidator(projectTerminalSessionParamsSchema), async (c) => {
      const session = projectTerminalFor(c.get('project').root, c.req.valid('param').sessionId);
      if (!session) return c.json({ error: 'terminal session not found' }, 404);
      terminalSessions.kill(session.id);
      return c.json({ stopped: true });
    });

  // Installing an agent changes the host and signing in changes its credentials, so setup follows
  // the provider login and the GitHub sign-in: never hosted, never in a single-project workspace.
  const latestAgentVersions = deps.latestAgentVersions ?? new LatestVersions();
  // The setup listing is polled every second while a session runs: read each project's default
  // runner at most every 15 s, not once per provider per poll.
  const defaultRunnerCache = new Map<string, { at: number; runner: Promise<RunnerId> }>();
  const setupDefaultRunner = (root: string): Promise<RunnerId> => {
    const cached = defaultRunnerCache.get(root);
    if (cached && Date.now() - cached.at < 15_000) return cached.runner;
    const runner = loadConfig(root).then((config) => config.defaultRunner);
    defaultRunnerCache.set(root, { at: Date.now(), runner });
    return runner;
  };
  const agentSetupFamily = agentSetupRoutes({
    sessions: terminalSessions,
    loadPty,
    refusal: () => {
      // A paired phone reads the HOST's capabilities: it may start a fixed, password-free install or
      // update there (spec 2026-11-25-agent-cli-install-and-update), and the routes keep it read-only.
      const caps = inRelayScope() ? outsideRelayScope(() => capabilities()) : capabilities();
      if (caps.singleProject) return 'This workspace runs one fixed project, so agents are set up on the host.';
      if (!caps.localHandoff) return 'Set up agents on the machine hosting cezar.';
      return terminalPolicyRefusal(caps);
    },
    phone: () => inRelayScope(),
    status: () => providerAuth.status({ refresh: true }),
    currentStatus: () => providerAuth.status(),
    executable: (provider) => providerAuth.executable(provider),
    // Built contexts only: counting must never build one.
    activeRuns: (provider) => {
      const built = [bootContext, ...contexts.ids().flatMap((id) => contexts.peek(id) ?? [])];
      const unique = [...new Map(built.map((context) => [context.store, context])).values()];
      return countActiveRuns(
        unique.map((context) => ({ root: context.root, listRuns: () => context.store.listRuns() })),
        provider,
        setupDefaultRunner,
      );
    },
    latest: latestAgentVersions,
    loginCommand: (provider) => providerAuth.loginCommand(provider),
    installHint: (provider) => providerAuth.installHint(provider),
    registerTopic: registerTerminalTopic,
    topic: terminalTopic,
    onLoginOpened: (provider, status, sid) => {
      trackLoginOpened(provider, status, sid);
      watchOpenedLogin(provider, { id: DEFAULT_AGENT_ACCOUNT_ID, isDefault: true, path: null }, sid);
    },
    deviceSid,
    ...(deps.agentSetupProbeEnv ? { probeEnv: deps.agentSetupProbeEnv } : {}),
  });

  const v1 = new Hono<ProjectApiEnv>()
    .use('*', resolveProjectScope)
    .route('/', launchKeyRoutes)
    .route('/', uiStateRoutes)
    .route('/', workflowsRoutes)
    .route('/', planRoutes)
    .route('/', automationsRoutes)
    .route('/', webhookRoutes)
    .route('/', dispatchRoutes)
    .route('/', createHarnessRoutes(providerActionError, deps.harnessProber))
    .route('/', runsRoutes)
    .route('/', runTagsRoutes())
    .route('/', draftRoutes)
    .route('/', layoutRoutes)
    .route('/', groupsRoutes)
    .route('/', openTargetsRoutes)
    .route('/', worktreesRoutes)
    .route('/', worktreeLifecycleRoutes({ stopTaskProcesses }))
    .route('/', todosRoutes)
    .route('/', sseRoutes)
    .route('/', codeHostRoutes)
    .route('/', githubRoutes)
    .route('/', trackerRoutes)
    .route('/', secretsRoutes)
    .route('/', e2eRoutes)
    .route('/', repoRoutes)
    .route('/', configRoutes)
    .route('/', agentConfigRoutes)
    .route('/', terminalRoutes);

  // ---- chained family: the cross-project run index (workspace-level) -------
  /**
   * How many runs each project may contribute, newest first. The index is a FINDER, not a
   * listing: past the newest couple of hundred per project you are looking for something the
   * project's own Tasks table answers better, and every extra row is a DOM node the palette's
   * filter walks on each keystroke. `truncated` names the projects this bit, so a consumer never
   * has to pretend the list is complete.
   */
  const RUNS_INDEX_PER_PROJECT = 200;

  /** `RunRecord` → the wire row. Optional keys are spread CONDITIONALLY: writing
   *  `titleSummary: run.titleSummary` types a key as always-present that `JSON.stringify` then
   *  drops when it is undefined, which is exactly the drift the parity guard fails on. */
  /**
   * Every number a run MENTIONS — a superset of what its chip will show.
   *
   * Deliberately not `taskReference()`'s rule: which of a run's references is displayed is the
   * cockpit's decision (#407, #526), and re-deriving it here would be a second rule that drifts
   * from the first. This feeds a CACHE READ, which costs nothing per number, so asking about one
   * the client will not paint is free and asking about one it will is the whole point.
   */
  const mentionedReferenceNumbers = (
    run: Pick<RunIndexEntry, 'pullRequestUrl' | 'referencedPullRequestUrl' | 'referencedIssueUrl' | 'prNumber' | 'issueNumber' | 'markerRefs' | 'prRefs'>,
  ): number[] => {
    const numbers: number[] = [];
    for (const url of [run.pullRequestUrl, run.referencedPullRequestUrl, run.referencedIssueUrl]) {
      const number = url ? refNumberFromUrl(url) : null;
      if (number !== null) numbers.push(number);
    }
    for (const number of [run.prNumber, run.issueNumber, run.markerRefs?.pr, run.markerRefs?.issue]) {
      if (typeof number === 'number' && Number.isInteger(number) && number > 0) numbers.push(number);
    }
    for (const ref of run.prRefs ?? []) numbers.push(ref.number);
    return numbers;
  };

  /** The running step of a slim row (phone Tasks tab, spec 2026-12-04-phone-bottom-nav). */
  const currentStepOf = (run: RunRecord): Pick<RunIndexEntry, 'currentStep'> => {
    const index = run.status === 'running' ? run.steps.findIndex((step) => step.status === 'running') : -1;
    const step = run.steps[index];
    return step ? { currentStep: { name: step.name, kind: step.kind, index: index + 1, total: run.steps.length } } : {};
  };

  const runIndexEntry = (projectId: string, run: RunRecord): RunIndexEntry => {
    const usage = currentUsage(run.id);
    const automationId = run.deferredBinding ? undefined :
      run.automation?.automationId ?? run.automationTrigger?.automationId ?? run.automationTracker?.automationId;
    return {
    projectId,
    id: run.id,
    title: run.title,
    ...(run.worktreeLifecycle !== undefined ? { worktreeLifecycle: run.worktreeLifecycle } : {}),
    ...(run.titleSummary !== undefined ? { titleSummary: run.titleSummary } : {}),
    ...(run.titleOrigin !== undefined ? { titleOrigin: run.titleOrigin } : {}),
    status: run.status,
    taskState: deriveTaskState(run),
    ...(run.activity !== undefined ? { activity: run.activity } : {}),
    createdAt: run.createdAt,
    ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
    ...(run.seenAt !== undefined ? { seenAt: run.seenAt } : {}),
    archived: run.archived,
    ...(run.autoResumeAt !== undefined ? { autoResumeAt: run.autoResumeAt } : {}),
    ...(run.awaitingAnswerSince !== undefined ? { awaitingAnswerSince: run.awaitingAnswerSince } : {}),
    ...(run.idleClosedAt !== undefined ? { idleClosedAt: run.idleClosedAt } : {}),
    ...(run.parked !== undefined ? { parked: run.parked } : {}),
    // The slim row has no `waitingSince`: carry the stamp only while it names the current park.
    ...(run.parkReportedAt !== undefined && isOffPark(run) ? { parkReportedAt: run.parkReportedAt } : {}),
    workflow: run.workflow,
    ...(run.tags !== undefined && run.tags.length > 0 ? { tags: run.tags } : {}),
    ...(run.branch !== undefined ? { branch: run.branch } : {}),
    ...(run.diffStat !== undefined ? { diffStat: run.diffStat } : {}),
    ...(run.dispatch !== undefined
      ? {
          dispatch: {
            rootRunId: run.dispatch.rootRunId,
            ...(run.dispatch.parentRunId !== undefined ? { parentRunId: run.dispatch.parentRunId } : {}),
            ...(run.dispatch.kind !== undefined ? { kind: run.dispatch.kind } : {}),
          },
        }
      : {}),
    ...(automationId !== undefined ? { automationId } : {}),
    ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
    lastActivityAt: lastActivityAt(run),
    // The tracker-reference inputs, verbatim — the cockpit's `taskReference()` owns the rule
    // that picks between them (see the schema's note).
    ...(run.pullRequestUrl !== undefined ? { pullRequestUrl: run.pullRequestUrl } : {}),
    ...(run.referencedPullRequestUrl !== undefined
      ? { referencedPullRequestUrl: run.referencedPullRequestUrl }
      : {}),
    // #854: the PR half of the same evidence rule — a `prNumber` the auto-namer scraped off a
    // task driving ANOTHER repository is refused by the client on the strength of these.
    ...(run.referencedPrCandidates !== undefined
      ? { referencedPrCandidates: run.referencedPrCandidates }
      : {}),
    ...(run.prNumber !== undefined ? { prNumber: run.prNumber } : {}),
    ...(run.prRefs !== undefined ? { prRefs: run.prRefs } : {}),
    ...(run.prEnded !== undefined ? { prEnded: run.prEnded } : {}),
    ...(run.issueNumber !== undefined ? { issueNumber: run.issueNumber } : {}),
    ...(run.referencedIssueUrl !== undefined ? { referencedIssueUrl: run.referencedIssueUrl } : {}),
    // #819: evidence, not a link — the candidates are what let the client prove a bare
    // `issueNumber` is another repository's and paint no chip rather than a 404 one.
    ...(run.referencedIssueCandidates !== undefined
      ? { referencedIssueCandidates: run.referencedIssueCandidates }
      : {}),
    ...(run.markerRefs !== undefined ? { markerRefs: run.markerRefs } : {}),
    ...(run.costUsd !== undefined ? { costUsd: run.costUsd } : {}),
    ...(run.model !== undefined ? { model: run.model } : {}),
    ...(run.actualModel !== undefined ? { actualModel: run.actualModel } : {}),
    ...(run.peakRssBytes !== undefined ? { peakRssBytes: run.peakRssBytes } : {}),
    ...(run.peakProcCount !== undefined ? { peakProcCount: run.peakProcCount } : {}),
    // The live sample, on the same terms as `GET /runs`: process-wide sampler, so a
    // workspace-level answer can carry it for every project's runs at once.
    ...(usage ? { usage } : {}),
    ...currentStepOf(run),
    };
  };

  /**
   * `GET /workspace/runs-index` — every registered project's recent tasks in one slim answer, so
   * ⌘K can find a task without knowing which project it lives in.
   *
   * Workspace-level and single-mount for the obvious reason: a project-scoped spelling of "all
   * projects" is a contradiction. The per-project source is chosen the same way the automation
   * coordinator's boot fan-out chooses it (`bootContext` for the boot project, `contexts.peek`
   * for anything this process already owns, disk otherwise) — and never `contexts.context()`,
   * which would build a context, prune worktrees and `recover()` running agents. Typing in a
   * search box must not resume work; see `runs/run-index.ts`.
   */
  /**
   * Goal and workspace labels for index rows, from goals' `taskRefs` (All tasks view, design
   * all-tasks Variant A). Managers off (`CEZ_MANAGERS=0`) means no manager or goal reads at all.
   * Memoised briefly: a burst of run events refetches the page more than once.
   */
  const RUNS_INDEX_LABELS_TTL_MS = 3_000;
  let placesMemo: { at: number; lookup: TaskPlaceLookup } | undefined;
  const runsIndexPlaces = (): TaskPlaceLookup | undefined => {
    if (!capabilities().managers) return undefined;
    if (placesMemo && Date.now() - placesMemo.at < RUNS_INDEX_LABELS_TTL_MS) return placesMemo.lookup;
    const managers = managerStore.list().map((manager) => {
      const state = managerStore.state(manager.id);
      return {
        id: manager.id,
        name: manager.name,
        projects: manager.projects,
        followedTasks: [...new Set([...Object.keys(state.created), ...Object.keys(state.follows)])],
        closed: manager.closed,
      };
    });
    const goals = new Map<string, GoalPlaceSource[]>(managers.map((manager) => [manager.id, goalsStore.list(manager.id)]));
    const lookup = buildTaskPlaceLookup(managers, goals);
    placesMemo = { at: Date.now(), lookup };
    return lookup;
  };

  /** `<runner>:<account id>` → the account's label, for the row's agent line. Never throws. */
  let accountNamesMemo: { at: number; names: Map<string, string> } | undefined;
  const agentAccountNames = async (): Promise<Map<string, string>> => {
    if (!accountsEnabled()) return new Map();
    if (accountNamesMemo && Date.now() - accountNamesMemo.at < RUNS_INDEX_LABELS_TTL_MS) return accountNamesMemo.names;
    const store = await loadAgentAccounts().catch(() => defaultAgentAccountStore());
    const names = new Map(listAgentProfiles(store, PROVIDER_IDS).map((profile) => [`${profile.provider}:${profile.id}`, profile.label] as const));
    accountNamesMemo = { at: Date.now(), names };
    return names;
  };
  /** Runs recorded under the legacy `claude-cli` id share Claude's accounts. */
  const accountRunner = (runner: string | undefined) => (runner === undefined || runner === 'claude-cli' ? 'claude' : runner);

  // `view=counts` with no filter (tab counts only, no rows) reads each project's share
  // from here while its runs are unchanged: a live store's run events bump its version, a cold
  // project's runs.json stat is its key, and the TTL lets time-based states move on their own.
  const RUNS_INDEX_COUNTS_TTL_MS = 5 * 60_000;
  // Keyed by store INSTANCE as well as its version: a rebuilt context's fresh store must never
  // reuse the share its predecessor cached, whatever its recovery changed.
  const storeVersions = new WeakMap<object, { instance: number; version: number }>();
  let storeInstances = 0;
  const storeVersion = (store: { on(event: string, listener: () => void): unknown }): string => {
    let entry = storeVersions.get(store);
    if (!entry) {
      storeInstances += 1;
      const created = { instance: storeInstances, version: 0 };
      const bump = () => { created.version += 1; };
      store.on('run', bump);
      store.on('deleted', bump);
      storeVersions.set(store, created);
      entry = created;
    }
    return `${entry.instance}.${entry.version}`;
  };
  const countsShares = new Map<string, { key: string; at: number; share: RunsIndexCountsShare }>();

  // One All tasks refresh refetches every loaded page and the Needs you strip, each with the same
  // `snapshot` id: the first request scans, the rest page the same rows, so a refresh costs one
  // scan however many pages are loaded. Short-lived and bounded; a miss just scans again.
  const RUNS_INDEX_SNAPSHOT_TTL_MS = 20_000;
  const RUNS_INDEX_SNAPSHOT_MAX = 8;
  interface RunsIndexSnapshot { at: number; projects: ProjectListEntry[]; roots: Map<string, string>; runs: RunIndexEntry[] }
  const runsIndexSnapshots = new Map<string, RunsIndexSnapshot>();
  const readRunsIndexSnapshot = (key: string): RunsIndexSnapshot | undefined => {
    const now = Date.now();
    for (const [id, entry] of runsIndexSnapshots) if (now - entry.at >= RUNS_INDEX_SNAPSHOT_TTL_MS) runsIndexSnapshots.delete(id);
    return runsIndexSnapshots.get(key);
  };
  const writeRunsIndexSnapshot = (key: string, entry: Omit<RunsIndexSnapshot, 'at'>) => {
    runsIndexSnapshots.set(key, { at: Date.now(), ...entry });
    while (runsIndexSnapshots.size > RUNS_INDEX_SNAPSHOT_MAX) runsIndexSnapshots.delete(runsIndexSnapshots.keys().next().value!);
  };

  const runsIndexRoutes = new Hono()
    .get('/workspace/runs-index', queryZodValidator(runsIndexQuerySchema), async (c) => {
      const query = c.req.valid('query');
      const paged = isPagedRunsIndexQuery(query);
      const countsOnly = query.view === 'counts';
      const countsCached = countsOnly && query.goal === undefined && query.workspace === undefined && query.project === undefined
        && query.q === undefined && query.archived === undefined;
      const shares: RunsIndexCountsShare[] = [];
      const snapshotKey = paged && !countsOnly ? query.snapshot : undefined;
      const snapshot = snapshotKey ? readRunsIndexSnapshot(snapshotKey) : undefined;
      let projects: ProjectListEntry[] = snapshot ? snapshot.projects : [];
      if (!snapshot) {
        try {
          const selector = capabilities().singleProject
            ? { projectId: await resolveBootProject() }
            : undefined;
          projects = await listProjects(selector);
        } catch {
          // unreadable workspace — an empty index, never a 500. The palette degrades to the
          // active project's own run list, which it holds either way.
        }
      }
      const bootId = await resolveBootProject(projects);
      // The unfiltered ⌘K index stays exactly as it was: no labels, no lookups. Counts alone read
      // places only when a goal or workspace filter needs them, and never the accounts.
      const needsPlaces = !snapshot && paged && (!countsOnly || query.goal !== undefined || query.workspace !== undefined || query.q !== undefined);
      let places: TaskPlaceLookup | undefined;
      if (needsPlaces) {
        try {
          places = runsIndexPlaces();
        } catch {
          // Unreadable manager state: rows go out without goal labels rather than not at all.
        }
      }
      const accountNames = !snapshot && paged && !countsOnly ? await agentAccountNames() : undefined;
      let runs: RunIndexEntry[] = snapshot ? [...snapshot.runs] : [];
      const truncated: string[] = [];
      const roots = new Map<string, string>(snapshot?.roots ?? []);
      for (const project of snapshot ? [] : projects) {
        // No folder, no runs to read. `not-git` still has an `.ai/cezar` worth indexing.
        if (project.status === 'missing') continue;
        roots.set(project.id, project.root);
        const owned = project.id === bootId ? bootContext : contexts.peek(project.id);
        if (countsCached) {
          const dataDir = join(project.root, '.ai/cezar');
          let key: string;
          if (owned) key = `live:${storeVersion(owned.store)}`;
          else {
            try {
              const info = statSync(join(dataDir, 'runs.json'));
              key = `disk:${info.mtimeMs}:${info.size}`;
            } catch {
              key = 'disk:none';
            }
          }
          key += `:${project.repoUrl ?? ''}`;
          const cached = countsShares.get(project.id);
          if (cached && cached.key === key && Date.now() - cached.at < RUNS_INDEX_COUNTS_TTL_MS) {
            shares.push(cached.share);
            continue;
          }
          const records = owned ? owned.store.listRuns() : readRunIndexFromDisk(dataDir);
          const share = runsIndexCountsShare(
            records.map((run) => runIndexEntry(project.id, run)),
            new Map(project.repoUrl ? [[project.id, project.repoUrl]] : []),
          );
          countsShares.set(project.id, { key, at: Date.now(), share });
          shares.push(share);
          continue;
        }
        // Sorted by last activity, not creation: the cap must keep a weeks-old task finished
        // today, and the table shows this order as-is. Neither source's own order is trusted.
        //
        // Archived runs are INCLUDED. The active project's rows reach the palette through
        // `GET /runs`, which has always carried them, and excluding them here would mean a task
        // is findable while you stand in its project and vanishes the moment you leave — the
        // exact asymmetry a cross-project finder exists to remove.
        const recent = (
          owned ? owned.store.listRuns() : readRunIndexFromDisk(join(project.root, '.ai/cezar'))
        ).sort(byLastActivityDesc);
        if (!paged) {
          if (recent.length > RUNS_INDEX_PER_PROJECT) truncated.push(project.id);
          for (const run of recent.slice(0, RUNS_INDEX_PER_PROJECT)) runs.push(runIndexEntry(project.id, run));
          continue;
        }
        // Paged mode pages server-side, so it reads every run: no silent cap.
        for (const run of recent) {
          const entry = runIndexEntry(project.id, run);
          const place = places?.resolve(project.id, run.id, run.dispatch?.rootRunId);
          const accountName = run.agentProfile ? accountNames?.get(`${accountRunner(run.runner)}:${run.agentProfile}`) : undefined;
          runs.push({
            ...entry,
            // Legacy `claude-cli` records are Claude's (the contract has no such runner id).
            ...(!countsOnly && run.runner !== undefined ? { runner: accountRunner(run.runner) as RunnerId } : {}),
            ...(!countsOnly && run.agentProfile !== undefined ? { agentProfile: run.agentProfile } : {}),
            ...(place?.goal ? { goal: place.goal } : {}),
            ...(place?.workspace ? { workspace: place.workspace } : {}),
            ...(accountName !== undefined ? { agentProfileName: accountName } : {}),
          });
        }
      }
      if (countsCached) {
        const body: RunsIndexResponse = {
          runs: [],
          perProjectLimit: 0,
          truncated: [],
          referenceStatuses: {},
          ...(deps.semaphore ? { slots: { busy: deps.semaphore.busy(), total: deps.semaphore.maxParallel() } } : {}),
          counts: sumRunsIndexCounts(shares),
          nextCursor: null,
          hasMore: false,
        };
        return c.json(body);
      }
      // The slim rows carry no steps — sort on the value computed from them, never re-derive it.
      runs.sort((a, b) => compareIsoDesc(a.lastActivityAt, b.lastActivityAt));
      if (snapshotKey && !snapshot) writeRunsIndexSnapshot(snapshotKey, { projects, roots: new Map(roots), runs: [...runs] });
      const page = paged
        ? queryRunsIndex(
            runs,
            query,
            new Map(projects.map((project) => [project.id, project.name] as const)),
            new Map(projects.flatMap((project) => (project.repoUrl ? [[project.id, project.repoUrl] as const] : []))),
          )
        : undefined;
      if (page) runs = page.runs;
      // Statuses the server already holds, shipped WITH the rows that carry the references. The
      // cockpit would otherwise ask for them a beat after the table paints — one round trip per
      // project, and a visible flash of un-coloured chips before it lands. Cache-only, so this
      // never touches `gh` and never slows the index down; anything cold stays absent and the
      // lazy `/github/ref-status` route fills it in. Read for the rows shipped, so a page asks only for its own.
      const referenceStatuses: RunsIndexResponse['referenceStatuses'] = {};
      const mentionedByProject = new Map<string, number[]>();
      for (const run of runs) {
        const numbers = mentionedReferenceNumbers(run);
        if (numbers.length === 0) continue;
        const list = mentionedByProject.get(run.projectId) ?? [];
        list.push(...numbers);
        mentionedByProject.set(run.projectId, list);
      }
      for (const [projectId, mentioned] of mentionedByProject) {
        const root = roots.get(projectId);
        if (!root) continue;
        const { prs, issues, prChecks } = forgeStatuses(root).cachedRefs(mentioned);
        // A project key appears only when something about it is warm: a status, or (paged mode
        // only) a CI rollup. Absent still means nothing is known; `prs`/`issues` may then be
        // empty beside a `prChecks` that is not. The unfiltered ⌘K answer never carries `prChecks`.
        const checks = paged && prChecks ? prChecks : undefined;
        if (Object.keys(prs).length > 0 || Object.keys(issues).length > 0 || checks) {
          referenceStatuses[projectId] = { prs, issues, ...(checks ? { prChecks: checks } : {}) };
        }
      }
      const body: RunsIndexResponse = {
        runs,
        perProjectLimit: paged ? 0 : RUNS_INDEX_PER_PROJECT,
        truncated,
        referenceStatuses,
        ...(deps.semaphore ? { slots: { busy: deps.semaphore.busy(), total: deps.semaphore.maxParallel() } } : {}),
        ...(page ? { counts: page.counts, nextCursor: page.nextCursor, hasMore: page.hasMore } : {}),
      };
      return c.json(body);
    });

  const dashboard = new DashboardReader({
    projects: async () => {
      const selector = capabilities().singleProject ? { projectId: await resolveBootProject() } : undefined;
      const projects = await listProjects(selector);
      const bootId = await resolveBootProject(projects);
      const summaries = projects.map((project) => {
        const owned = project.status === 'missing' ? undefined
          : project.id === bootId ? bootContext : contexts.peek(project.id);
        return { id: project.id, root: project.root, ...(owned ? { store: owned.store } : {}) };
      });
      // Dashboard observability includes the folder this server actually serves even
      // when the sidebar omits this unregistered launch folder (including task worktrees).
      // Its existing context is authoritative; a dashboard read never registers it.
      if (!summaries.some(project => project.id === bootId)) {
        summaries.unshift({ id: bootId, root: bootRoot, store: bootContext.store });
      }
      return summaries;
    },
    telemetryProjects: async () => {
      // Registry-only: no per-project probing, disk summaries, recovery, or new sampler.
      const registry = (await loadWorkspaceConfig()).projects;
      const bootId = await resolveBootProject(registry);
      const boot = { id: bootId, root: bootRoot, store: bootContext.store };
      if (capabilities().singleProject) return [boot];
      return [boot, ...registry.filter(p => p.id !== bootId).flatMap(p => {
        const owned = contexts.peek(p.id);
        return owned ? [{ id: p.id, root: p.root, store: owned.store }] : [];
      })];
    },
  });

  const offDashboardRegistry = workspaceEvents.on((event, data) => {
    if (event === 'project-removed') {
      const id = (data as { id?: unknown }).id;
      if (typeof id === 'string') dashboard.invalidateProject(id);
    }
  });
  deps.onDispose?.(() => { offDashboardRegistry(); dashboard.dispose(); });

  // The server's half of a cockpit error: is the bundle that page runs still the one being
  // served? A page kept open across a rebuild or self-update asks for chunks that no longer
  // exist — the stale-shell failure a WebKit "Importing a module script failed" usually is.
  const servedBuildContext = (entry: unknown): Record<string, string | boolean> => {
    const ctx: Record<string, string | boolean> = { 'server.version': version };
    if (typeof entry !== 'string' || !isSafeAssetFilename(entry)) return ctx;
    try {
      ctx['build.entry_served'] = readFileSync(join(distDir, 'index.html'), 'utf8').includes(`/assets/${entry}`);
      ctx['build.entry_exists'] = existsSync(join(distDir, 'assets', entry));
    } catch {
      ctx['build.entry_served'] = false; // no web/dist at all
    }
    return ctx;
  };

  // Cockpit telemetry (opt-in, docs/telemetry.md). The telemetry worker sends no CORS headers, so
  // the browser reports through here; the relays answer 204 whether or not the user opted in, and
  // only a closed set of page names is forwarded.
  const telemetryConsentBody = (consent: TelemetryConsentPayload['consent']): TelemetryConsentPayload => ({
    consent,
    policyVersion: TELEMETRY_POLICY_VERSION,
    blockedBy: telemetryBlockedBy(),
    endpoint: (process.env.CEZ_TELEMETRY_URL || DEFAULT_TELEMETRY_URL).replace(/\/+$/, ''),
  });
  const telemetryRoutes = new Hono()
    .get('/telemetry/consent', async (c) => c.json(telemetryConsentBody(await loadTelemetryConsent())))
    .put(
      '/telemetry/consent',
      jsonZodValidator(setTelemetryConsentInputSchema, { message: 'consent must be granted or denied' }),
      async (c) => {
        const consent = await setTelemetryConsent(c.req.valid('json').consent);
        return c.json(telemetryConsentBody(consent));
      },
    )
    .post(
      '/telemetry/page',
      jsonZodValidator(telemetryPageInputSchema, { message: 'invalid route' }),
      (c) => {
        track('page_viewed', { label: c.req.valid('json').route }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
        return c.body(null, 204);
      },
    )
    .post(
      '/telemetry/event',
      jsonZodValidator(telemetryEventInputSchema, { message: 'invalid event' }),
      (c) => {
        const body = c.req.valid('json');
        // `value` only on the batched events, and only when sent — every other relay stays `{ label }`.
        const value = 'value' in body ? body.value : undefined;
        track(body.event, { label: body.label, ...(value !== undefined ? { value } : {}) }, { sid: deviceSid(c.req.header('x-cezar-sid')) });
        return c.body(null, 204);
      },
    )
    .use('/telemetry/error', bodyLimit({ maxSize: 32 * 1024 }))
    .post(
      '/telemetry/error',
      jsonZodValidator(telemetryErrorInputSchema, { message: 'invalid error report' }),
      (c) => {
        const body = c.req.valid('json');
        const err = new Error(body.message);
        err.name = body.type;
        err.stack = body.stack;
        reportError(
          err,
          {
            ...body.context,
            source: 'cockpit',
            handler: body.handler,
            ...servedBuildContext(body.context?.['build.entry']),
          },
          { code: body.code, fingerprint: body.fingerprint, sid: deviceSid(c.req.header('x-cezar-sid')) },
        );
        return c.body(null, 204);
      },
    );

  // ---- chained family: managers (workspace-level) ----
  // Spec 2026-10-31-managers. Single-mount: a manager spans projects, so a scoped spelling would
  // be a contradiction. Explicit paths for the gate, for the reason `requireAutomations` spells out.
  const managerLoopback: { request?: (path: string, init?: RequestInit) => Response | Promise<Response> } = {};
  const readCachedColdRuns = cachedColdRunsReader();
  const workspaceProjectSources = async ({ salvageColdRuns = false } = {}): Promise<ManagerProjectSource[]> => {
    const registry = await loadWorkspaceConfig().then((config) => config.projects).catch(() => []);
    const bootId = await resolveBootProject(registry);
    const visible = capabilities().singleProject ? registry.filter((project) => project.id === bootId) : registry;
    const rows = visible.some((project) => project.id === bootId)
      ? visible
      : [{ id: bootId, root: bootRoot, name: basename(bootRoot) }, ...visible];
    return rows.map((project) => {
      const owned = project.id === bootId ? bootContext : contexts.peek(project.id);
      return {
        id: project.id,
        name: project.name || basename(project.root),
        root: project.root,
        available: existsSync(project.root),
        ...(owned ? { dataDir: owned.dataDir } : {}),
        runs: () => {
          if (owned) return owned.store.listRuns();
          const dataDir = join(project.root, '.ai/cezar');
          return salvageColdRuns ? readRunIndexDiagnostic(dataDir, project.root).runs : readCachedColdRuns(dataDir);
        },
        automationFailures: () => {
          if (!owned) return [];
          return owned.automationStore.list().flatMap((automation) => {
            const latest = automation.enabled ? owned.automationStore.logs({ automationId: automation.id, limit: 1 })[0] : undefined;
            return latest?.result === 'error'
              ? [{ id: automation.id, name: automation.name, at: latest.ts, ...(latest.reason ? { reason: latest.reason } : {}) }]
              : [];
          });
        },
      };
    });
  };
  const phonePairing = deps.relay ?? new RelayService();
  deps.onDispose?.(() => phonePairing.dispose());
  // A goal's tasks, routines or settings changed: open goal pages and the sidebar re-read it.
  const goalsStore = new GoalsStore(undefined, (managerId) => workspaceEvents.emit('goal-change', { managerId }));
  // A routine leaving a goal by any path keeps its name for its past rows (#3033).
  goalsStore.nameAutomationsWith((projectId, automationId) => {
    const open = projectId === bootContext.id ? bootContext : contexts.peek(projectId);
    if (open) return open.automationStore.get(automationId)?.name;
    const root = knownRoots.get(projectId);
    return root ? readProjectAutomationsFromDisk(join(root, '.ai/cezar')).definitions.find((definition) => definition.id === automationId)?.name : undefined;
  });
  // A linked run settling, landing or its PR ending changes its branch state at read time: announce it.
  const goalRunWatch = createGoalRunWatch({
    managerIds: (projectId) => managerStore.list()
      .filter((manager) => manager.projects === 'all' || manager.projects.includes(projectId))
      .map((manager) => manager.id),
    goals: (managerId) => goalsStore.list(managerId),
    emit: (managerId) => workspaceEvents.emit('goal-change', { managerId }),
  });
  deps.onDispose?.(() => goalRunWatch.dispose());
  const goalWatchedStores = new Set<RunStore>();
  const watchGoalRuns = (projectId: string, store: RunStore) => {
    if (goalWatchedStores.has(store)) return;
    goalWatchedStores.add(store);
    const onRun = (run: RunRecord) => goalRunWatch.onRun(projectId, run, store);
    const onDeleted = (runId: string) => goalRunWatch.onDeleted(projectId, runId);
    store.on('run', onRun);
    store.on('deleted', onDeleted);
    deps.onDispose?.(() => { store.off('run', onRun); store.off('deleted', onDeleted); });
  };
  void resolveBootProject().then((id) => watchGoalRuns(id, bootContext.store), () => undefined);
  for (const id of contexts.ids()) {
    const built = contexts.peek(id);
    if (built) watchGoalRuns(built.id, built.store);
  }
  deps.onDispose?.(contexts.onContextBuilt((ctx) => watchGoalRuns(ctx.id, ctx.store)));
  const attentionSkips = deps.attentionSkips ?? createAttentionSkipStore();
  // The goal summaries read skips synchronously: load them once at boot, every list refreshes them.
  void attentionSkips.list().catch(() => {});
  /** The built context of a project as manager cards name it, without building one. */
  const builtContext = (projectId: string): ProjectContext | undefined =>
    builtProjectContext(projectId, { bootId: () => bootProjectCache ?? bootProjectFallback, boot: bootContext, peek: (id) => contexts.peek(id) });
  const managerEngine = new ManagerEngine({
    // A followed wait in a project not opened yet loads it, and the card reports once it is up.
    surfaceUnmarkedWait: (projectId, runId) => surfaceUnmarkedWaitIn({ built: builtContext, load: (id) => contexts.context(id) }, projectId, runId),
    parkReported: (projectId, runId, waitingSince) => {
      const store = builtContext(projectId)?.store;
      if (store?.getRun(runId)?.waitingSince === waitingSince) store.updateRun(runId, { parkReportedAt: waitingSince });
    },
    merge: async (projectId, number, input, stillApproved) => {
      const project = (await workspaceProjectSources()).find((entry) => entry.id === projectId && entry.available);
      if (!project || (capabilities().singleProject && projectId !== await resolveBootProject())) {
        return { merged: false, status: 404, error: 'The pull request’s project is unavailable.' };
      }
      const projectStillMatches = forgeProjectApproval(projectId, project.root);
      const forge = await mergeForge(project.root);
      if (!forge?.mergePR) return { merged: false, status: 409, error: 'GitHub merge is unavailable.' };
      const result = await forge.mergePR(number, input,
        () => stillApproved() && relayApprovalCurrent() && projectStillMatches());
      if (result.merged) forgeStatuses(project.root).forgetRef(number);
      return result;
    },
    store: managerStore,
    goalsStore,
    isNewView: () => newViewActive,
    emit: (event, data) => workspaceEvents.emit(event, data),
    projects: workspaceProjectSources,
    github: {
      list: async (root) => (await loadProjectForgeReads(root)).listItems({ limit: 30 }),
      refStatus: (root, prs, checkedAfter) => projectForgeReads(root).refStatuses({ prs: prs.slice(0, FORGE_REF_STATUS_MAX), issues: [] }, { checkedAfter }),
    },
    workPullRequest: (root, number) => forgeTasks(root).prRoutingInfo(number),
    defaultRunner: async () => (await loadConfig(bootRoot)).defaultRunner,
    accountError: async (runner, agentProfile) => {
      const account = await resolveWorkspaceProfile(runner, agentProfile);
      return 'error' in account ? account.error : null;
    },
    // The same holds the queue enforces (spec 2026-08-03-auto-resume-after-usage-limit).
    accountLimit: (runner, agentProfile, repoRoot) => managerAccountLimit(() => deps.semaphore?.accountHolds(), runner, agentProfile, repoRoot),
    accountLoad: () => deps.semaphore?.accountLoad() ?? new Map(),
    request: (path, init) => {
      if (!managerLoopback.request) throw new Error('the cockpit is not ready');
      const headers = new Headers(init?.headers);
      headers.set(MANAGER_AGENT_HEADER, MANAGER_AGENT_TOKEN);
      return managerLoopback.request(path, { ...init, headers });
    },
    costVisible: () => capabilities().costMetrics,
    autoResume: () => deps.semaphore?.autoResumeOnUsageLimit() ?? true,
    notifySystem: (title, body, target) => {
      if (capabilities().managerSystemNotifications) sendSystemNotification(title, body, target);
    },
    telemetry: {
      track: (event, label, opts) => track(event, { label }, opts),
      timing: recordTiming,
    },
    pushSignal: (managerId, kind) => phonePairing.signalPush(managerId, kind),
    // An open card older than this stops counting (spec 2026-11-17-questions-inbox, Older).
    olderAfterDays: async () => (await readWorkspaceUiState()).questions?.olderAfterDays,
    // An inactive manager's cards leave the Questions count (spec 2026-11-19-manager-deactivate).
    onActivityChange: () => refreshQuestions(),
    ...(deps.managerRunnerFor ? { runnerFor: deps.managerRunnerFor } : {}),
    ...(deps.managerFollowupCoalesceMs !== undefined ? { followupCoalesceMs: deps.managerFollowupCoalesceMs } : {}),
    ...(deps.semaphore ? { restartGate: deps.semaphore.restartGate } : {}),
    onAccountHoldsChanged: () => {
      deps.semaphore?.notifyAccountHoldsChanged();
      void deps.semaphore?.release();
    },
    clearAttentionSkip: async (key, managerId) => {
      const had = attentionSkips.snapshot().some((entry) => entry.key === key);
      await attentionSkips.clear(key);
      if (had) {
        attentionChanged();
        workspaceEvents.emit('goal-change', { managerId });
      }
      return had;
    },
  });
  onWorkspaceViewChanged = (isNew) => {
    newViewActive = isNew;
    if (isNew) {
      const at = new Date().toISOString();
      // No cronMinutes rewrite: watchTimerEnabled already skips the timer in the new view, and Classic keeps its cadence.
      for (const m of managerStore.list()) {
        attachWorkspaceRoutinesToGoals(managerStore, goalsStore, m.id, at);
        managerEngine.jobsChanged(m.id);
      }
    }
  };
  // Once per home: link jobs approved without a goal to the recurring goal made for them (#2761).
  void bootRepairLooseJobs(managerStore, goalsStore);
  deps.onManagerEngine?.(managerEngine);
  // A manager's agent chain shares the usage limits it hits with the task queues (spec 2026-11-25-manager-agent-chain).
  const unregisterManagerHolds = deps.semaphore?.register({
    busySlots: () => 0,
    pump: () => undefined,
    oldestQueuedAt: () => null,
    accountHolds: () => managerEngine.accountHolds(),
  });
  if (unregisterManagerHolds) deps.onDispose?.(unregisterManagerHolds);
  // A signed-in-again account resumes what was blocked on it (spec 2026-11-18-inline-account-reconnect).
  deps.onDispose?.(registerAuthResume({
    contexts,
    boot: { context: bootContext, projectId: () => resolveBootProject() },
    managers: { resumeAuthFailed: (provider, profileId) => (capabilities().managers !== false ? managerEngine.resumeAuthFailed(provider, profileId) : []) },
  }));
  // The Questions inbox (spec 2026-11-17-questions-inbox): every open manager and task question. With
  // managers off the manager provider is gated out and the inbox serves task questions only.
  const reviewQuestions = createReviewQuestionLifecycle({
    projects: async (scope) => (await workspaceProjectSources()).filter((project) =>
      project.available && reviewScopeAccess(scope, project.id, false)),
    decorate: (id, messages) => managerEngine.withStoredDrafts(id, messages),
    currentMessage: ({ managerId, goalId }, id) => goalId
      ? goalsStore.message(managerId, goalId, id) : managerStore.message(managerId, id),
    closeMessage: ({ managerId, goalId }, id, closed) => {
      if (goalId) return managerEngine.closeGoalReviewAsk(managerId, goalId, id, closed);
      const outcome = managerEngine.closeAsk(managerId, id, closed);
      return outcome.ok ? outcome.card.message : undefined;
    },
    taskReceiptPending: (projectId, key) => {
      for (const manager of managerStore.list()) {
        if (manager.projects !== 'all' && !manager.projects.includes(projectId)) continue;
        const ownsReceipt = (message: ReturnType<typeof managerStore.messages>[number]) => {
          if (message.kind !== 'assistant') return false;
          const receipt = message.reviewPublishReceipt;
          return receipt?.taskQuestionKey === key && (receipt.status === 'posting'
            || ((receipt.status === 'posted' || receipt.status === 'discarded') && !receipt.taskQuestionSettled));
        };
        if (managerStore.messages(manager.id).some(ownsReceipt)) return true;
        if (goalsStore.list(manager.id).some((goal) => goalsStore.allMessages(manager.id, goal.id).some(ownsReceipt))) return true;
      }
      return false;
    },
  });
  const taskQuestions = createTaskQuestionProvider({
    contexts,
    bootContext: async () => ({ ...bootContext, id: await resolveBootProject() }),
    // Same mapping as `resolveProjectScope`: the boot project is never built a second time (and the
    // lazy map refuses it, since this process holds its data-dir lock, PR #2430). Under its registry id.
    context: async (projectId) => {
      if (projectId === 'default') return bootContext;
      const bootId = await resolveBootProject();
      if (projectId !== bootId) return contexts.context(projectId);
      return bootId === bootContext.id ? bootContext : { ...bootContext, id: bootId };
    },
    projectScope: async () => capabilities().singleProject ? resolveBootProject() : undefined,
    reconcileReview: reviewQuestions.tasks,
    reconcileColdReview: reviewQuestions.coldTasks,
    // The gate the messages and Continue routes meet before an answer reaches the agent.
    providerBlocked: (ctx, run) => {
      const live = ['running', 'waiting'].includes(run.status) && run.idleClosedAt === undefined && run.awaitingAnswerSince === undefined;
      return providerActionError([live ? providerForActiveRun(run) : providerForExistingRun(run)], {
        repoRoot: ctx.root,
        profileFor: (provider) => recordedProfileFor(run, provider),
      });
    },
  });
  deps.onDispose?.(() => taskQuestions.dispose());
  const questionInbox = createQuestionInbox({
    task: deps.questionProviders?.task ?? taskQuestions,
    manager: deps.questionProviders?.manager ?? createManagerQuestionProvider(managerEngine,
      (scope, messages) => reviewQuestions.messages(scope, messages)),
    managersEnabled: () => capabilities().managers !== false,
    managerInactive: (managerId) => managerStore.get(managerId)?.inactive !== undefined,
    olderAfterDays: async () => (await readWorkspaceUiState()).questions?.olderAfterDays,
  });
  refreshQuestions = () => questionInbox.refresh();
  deps.onDispose?.(() => questionInbox.dispose());
  // Trusted-only like `host`: attention counts are never readable by a foreign local page (BACKWARD_COMPATIBILITY.md).
  deps.socketHub?.registerTopic('questions', questionsTopic(questionInbox));
  // The attention list (spec 2026-11-20-phone-notifications-inbox, variant D): Now's Needs you, the Now
  // badge and every phone's icon are filters of it.
  const readAttention = async (): Promise<AttentionResponse> => {
    const managersOn = capabilities().managers !== false;
    const managers = managersOn ? await managerEngine.list() : [];
    const approvals = managers.flatMap((manager) => manager.pendingActions > 0
      ? managerEngine.messages(manager.id, { pending: '1' }).messages.flatMap((message) =>
        message.kind === 'action' ? [{ managerId: manager.id, message, title: describeAction(message.action) }] : [])
      : []);
    const inbox = await questionInbox.list().catch(() => undefined);
    const sources = await workspaceProjectSources();
    const available = sources.filter((source) => source.available);
    const projects = available.map((source) => ({ id: source.id, runs: source.runs() }));
    const roots = new Map(available.map((source) => [source.id, source.root]));
    const overrides = await attentionOverrides.list().catch(() => []);
    const skips = await attentionSkips.list().catch(() => []);
    const calls = await failureCalls.list().catch(() => []);
    armSnoozeWake(overrides);
    // Fresh forge answers first; what the cache has forgotten, from what cezar saw end (review 2, finding 1).
    const ends = prEndLookup(await prEnds.load().catch(() => new Map()), {
      end: (root, number) => forgeStatuses(root).cachedPrEnds([number])[number],
      isOpen: (root, number) => {
        const status = forgeStatuses(root).cachedRefs([number]).prs[number];
        return status !== undefined && status !== 'merged' && status !== 'closed';
      },
    });
    const list = buildAttentionList({
      questions: inbox?.open ?? [],
      managers,
      approvals,
      projects,
      goals: (managerId) => goalsStore.list(managerId),
      goalPrContext: cachedGoalPrContext(roots),
      now: Date.now(),
      olderAfterDays: inbox?.olderAfterDays ?? 0,
      overrides,
      skips,
      // Only a task's item folding a manager relay needs its card; read once, and only then.
      cardOf: (() => {
        let byId: Map<string, ManagerMessage> | undefined;
        return (managerId: string, messageId: string) => {
          byId ??= new Map(managersOn ? managerEngine.askCards(0).map((card) => [`${card.managerId}/${card.message.id}`, card.message as ManagerMessage]) : []);
          return byId.get(`${managerId}/${messageId}`);
        };
      })(),
      failureCalls: calls,
      prState: (projectId, number) => {
        const root = roots.get(projectId);
        return root ? ends.lookup(root, number) : undefined;
      },
      // The task's CURRENT PR, as cezar already knows it: never a `gh` call. A superseded, closed PR
      // says nothing about the one the task opened after it.
      prEnded: (projectId, run) => {
        const root = roots.get(projectId);
        const number = root ? currentTaskPr(run) : undefined;
        const ended = root && number !== undefined ? ends.lookup(root, number) : undefined;
        return ended && number !== undefined ? { number, ...ended } : undefined;
      },
    });
    await prEnds.note(ends.seen, ends.dropped).catch(() => {});
    return list;
  };
  // The list may have changed where no run, manager or question frame says so (a snooze ending, a
  // dismissal from a phone, a PR closing): the cockpit re-reads on this, phones on the recount.
  const announcer = createAttentionAnnouncer({
    poke: () => attention.poke(),
    announce: () => workspaceEvents.emit('attention-change', {}),
  });
  const attentionChanged = () => announcer.changed();
  // For you history (spec 2026-12-18-for-you-history): the action routes append, the history reads.
  const forYouLog = new ForYouActionLog();
  const forYouWorkspace = (id: string | undefined) => (id && managerStore.get(id) ? id : undefined);
  // A snooze end or a dismissal's TTL has no event of its own: one timer for the soonest, so the
  // badge and a phone hear it.
  let snoozeTimer: ReturnType<typeof setTimeout> | undefined;
  const armSnoozeWake = (overrides: Parameters<typeof nextOverrideWake>[0]) => {
    const soonest = nextOverrideWake(overrides);
    if (snoozeTimer) clearTimeout(snoozeTimer);
    snoozeTimer = undefined;
    if (soonest === undefined) return;
    // setTimeout overflows past ~24.8 days; a later wake just re-arms on the next read.
    snoozeTimer = setTimeout(() => { snoozeTimer = undefined; attentionChanged(); }, Math.min(Math.max(0, soonest - Date.now()) + 1_000, 2 ** 31 - 1));
    snoozeTimer.unref?.();
  };
  deps.onDispose?.(() => { if (snoozeTimer) clearTimeout(snoozeTimer); });
  const attentionOverrides = deps.attentionOverrides ?? createAttentionOverrideStore();
  const failureCalls = deps.failureCalls ?? createFailureCallStore();
  const prEnds = deps.prEnds ?? createPrEndMemory();
  // Recounts only while a phone could hear a count push; health and GET read lazily through the cache.
  const attention = createAttentionService({ read: readAttention, wanted: () => phonePairing.wantsCounts() });
  deps.onDispose?.(() => attention.dispose());
  // The recount is the phone's: a cockpit heard the change itself (`announcer`), or a run/manager frame.
  attention.onChange(() => phonePairing.noteAttentionChange());
  questionInbox.onChange(() => attention.poke());
  const offAttentionEvents = workspaceEvents.on((event) => {
    if (event === 'manager-change' || event === 'manager-message' || event === 'goal-change') attention.poke();
  });
  deps.onDispose?.(offAttentionEvents);
  const watchedStores = new Set<RunStore>();
  const watchRuns = (store: RunStore) => {
    if (watchedStores.has(store)) return;
    watchedStores.add(store);
    const poke = () => attention.poke();
    store.on('run', poke);
    store.on('deleted', poke);
    deps.onDispose?.(() => { store.off('run', poke); store.off('deleted', poke); });
  };
  watchRuns(bootContext.store);
  for (const id of contexts.ids()) {
    const built = contexts.peek(id);
    if (built) watchRuns(built.store);
  }
  deps.onDispose?.(contexts.onContextBuilt((ctx) => { watchRuns(ctx.store); attention.poke(); }));
  // Health's `waiting` for the phone asking: the kinds it counts, as its pushes do.
  waitingOnUser = async () => {
    const { items } = await attention.list();
    const deviceId = relayDeviceId();
    const prefs = (deviceId ? phonePairing.phonePrefs(deviceId) : null) ?? DEFAULT_PHONE_PUSH_PREFS;
    return phoneBadgeCount(items, prefs.icon);
  };
  phonePairing.attachPush(async (kinds) => phoneBadgeCount((await attention.list()).items, kinds));

  // ---- chained family: attention (workspace-level, single-mount) ----
  const attentionRoutes = new Hono()
    .get('/workspace/attention', async (c) => c.json(await attention.list()))
    // Spec 2026-11-23-needs-you-triage: dismiss, snooze, "Still needs me", and their undo.
    .post('/workspace/attention/overrides', jsonZodValidator(attentionOverrideInputSchema), async (c) => {
      const overrides = await attentionOverrides.set(c.req.valid('json'));
      armSnoozeWake(overrides);
      attentionChanged();
      return c.json({ overrides });
    })
    .post('/workspace/attention/overrides/clear', jsonZodValidator(attentionOverrideClearInputSchema), async (c) => {
      const overrides = await attentionOverrides.clear(c.req.valid('json').key);
      armSnoozeWake(overrides);
      attentionChanged();
      return c.json({ overrides });
    })
    // Skip on a decision card (item-cfec0d): "not now", until reopened or its head moves.
    .get('/workspace/attention/skips', async (c) => c.json({ skips: await attentionSkips.list() }))
    .post('/workspace/attention/skips', jsonZodValidator(attentionSkipInputSchema), async (c) => {
      const input = c.req.valid('json');
      const skips = await attentionSkips.set(input);
      attentionChanged();
      workspaceEvents.emit('goal-change', input.managerId ? { managerId: input.managerId } : {});
      return c.json({ skips });
    })
    .post('/workspace/attention/skips/clear', jsonZodValidator(attentionSkipClearInputSchema), async (c) => {
      const { key } = c.req.valid('json');
      const managerId = attentionSkips.snapshot().find((entry) => entry.key === key)?.managerId;
      const skips = await attentionSkips.clear(key);
      attentionChanged();
      workspaceEvents.emit('goal-change', managerId ? { managerId } : {});
      return c.json({ skips });
    });

  // ---- chained family: Questions inbox (workspace-level, single-mount) ----
  // Spec 2026-11-17-questions-inbox. A manager copy folded into its task's item answers the task.
  const questionsRoutes = new Hono()
    .get('/workspace/questions', async (c) => c.json(await questionInbox.list({ reconcileReviews: true })))
    .post('/workspace/questions/:key/answer', paramZodValidator(questionKeyParamSchema), jsonZodValidator(answerQuestionInputSchema), async (c) => {
      const { text, reactivate, forYou } = c.req.valid('json');
      const key = c.req.valid('param').key;
      const card = reviewPublishChoice(text) || forYou ? (await questionInbox.list()).open.find((item) => item.key === key || item.linked?.key === key) : undefined;
      if (reviewPublishChoice(text) && reviewChoiceNeedsChat(text, card?.preview)) return c.json({ error: REVIEW_CHAT_REQUIRED }, 409);
      const at = new Date().toISOString();
      // `userTurn` = no manager header (see the Continue route): not proof a person typed it.
      const result = await questionInbox.answer(c.req.valid('param').key, text, { reactivate: reactivate === true, ...(!isManagerRequest(c) ? { userTurn: true } : {}) });
      if (!result.ok) return c.json({ error: result.error }, result.status);
      let actionId: string | undefined;
      if (forYou) {
        const { kind, decision } = answerDecision(text, card);
        // The goal-chat message that carried the answer: tasks its turn starts cite it.
        const said = forYou.workspace && forYou.goal && managerStore.get(forYou.workspace.id)
          ? goalsStore.allMessages(forYou.workspace.id, forYou.goal.id).filter((message) => message.kind === 'user' && message.at >= at).at(-1)
          : undefined;
        const line = forYouActionLine(forYou, kind, { ...decision, ...(said ? { messageId: said.id } : {}) }, at);
        forYouLog.append(forYouWorkspace(line.workspace?.id), [line]);
        actionId = line.id;
      }
      return c.json({ ok: true as const, item: result.item, ...(actionId ? { actionId } : {}) });
    })
    .post('/workspace/questions/:key/dismiss', paramZodValidator(questionKeyParamSchema), async (c) => {
      const result = await questionInbox.dismiss(c.req.valid('param').key);
      return result.ok ? c.json({ ok: true as const, item: result.item }) : c.json({ error: result.error }, result.status);
    });
  deps.onDispose?.(() => managerEngine.dispose());
  // A GitHub read that sees a PR merged or closed closes its waiting merge cards (#2241 follow-up).
  const stopPrClosed = onPrClosed((root, number, state, verify) => {
    // A task whose own PR ended is done, and its stale asks expire. A `verify` read named the repo
    // by remote (a fork clone's number may be another repo's), so it stamps nothing.
    if (!verify) {
      const built = [bootContext, ...contexts.ids().flatMap((id) => contexts.peek(id) ?? [])];
      const projects = [...new Map(built.map((ctx) => [ctx.store, ctx])).values()];
      const stamped = stampEndedPr(projects, root, number, state);
      // Workspace cards about those tasks expire as for any ended task.
      for (const { projectId, run } of stamped) managerEngine.taskEnded(projectId, run.id, run);
      // An idle park on that PR now waits on nobody: it settles `done` (runs/quiet-waits.ts).
      if (stamped.length > 0) for (const project of projects) project.manager.settleQuietWaits();
    }
    void managerEngine.pullRequestClosed(root, number, state, verify).catch(() => {});
    // A paused task or a card on that PR moves to Probably done.
    attentionChanged();
  });
  deps.onDispose?.(stopPrClosed);

  // A linked automation's finished run goes straight to its manager's chat (spec § Automation reports).
  const watchReports = (project: ProjectContext) => watchAutomationReports({
    projectId: () => (project === bootContext ? resolveBootProject() : project.id),
    dataDir: project.dataDir,
    store: project.store,
    automation: (id) => project.automationStore.get(id),
    report: (input) => managerEngine.reportAutomationRun(input),
    goalOf: (projectId, automationId) => managerEngine.goalServing(projectId, automationId),
    reportGoal: (input) => managerEngine.reportGoalRoutineRun(input),
    followWait: (managerId, projectId, run) => { managerEngine.followRoutineWait(managerId, projectId, run); },
    unlink: (automationId) => {
      try {
        const automation = project.automationStore.setReport(automationId, undefined);
        emitAutomationChange(project, automation.id, automation.revision);
      } catch {
        // deleted meanwhile, or a launch holds the lease: the next run tries again
      }
    },
    enabled: () => capabilities().managers !== false,
    timeZone: localTimeZone(),
  });
  // A task a manager started or follows reports to it the moment it settles (spec § Followed tasks).
  const watchTasks = (project: ProjectContext) => {
    // A followed task's chat has no reader either: it never parks on prose (unmarked-turn.ts).
    const offUnmarked = wireUnmarkedWaits(project, {
      cardId: () => (project === bootContext ? bootProjectCache ?? bootProjectFallback ?? project.id : project.id),
      managersOn: () => capabilities().managers !== false,
      trial: trialMode,
      followsTask: (projectId, runId, rootRunId) => managerEngine.followsTask(projectId, runId, rootRunId),
    });
    // A routine's agent reaches the manager it serves through `cez-manager`, like that manager's job turn.
    const offRoutine = wireRoutineManager(project, {
      managersOn: () => capabilities().managers !== false,
      projectId: () => (project === bootContext ? bootProjectCache ?? bootProjectFallback ?? project.id : project.id),
      goalServing: (projectId, automationId) => managerEngine.goalServing(projectId, automationId),
      managerExists: (managerId) => managerStore.get(managerId) !== undefined,
      ensureShim: ensureManagerShim,
      token: (managerId, runId, live) => managerEngine.routineToken(managerId, runId, live),
    });
    const off = watchTaskReports({
      projectId: () => (project === bootContext ? resolveBootProject() : project.id),
      dataDir: project.dataDir,
      store: project.store,
      engine: managerEngine,
      enabled: () => capabilities().managers !== false,
    });
    return () => {
      offUnmarked();
      offRoutine();
      off();
    };
  };
  const watchProject = (project: ProjectContext) => [watchReports(project), watchTasks(project)];
  const offReports = watchProject(bootContext);
  for (const id of contexts.ids()) {
    const ctx = contexts.peek(id);
    if (ctx && ctx !== bootContext) offReports.push(...watchProject(ctx));
  }
  offReports.push(contexts.onContextBuilt((ctx) => offReports.push(...watchProject(ctx))));
  deps.onDispose?.(() => { for (const off of offReports) off(); });

  const requireManagers = async (c: Context, next: Next) => {
    if (!capabilities().managers) return c.json({ error: MANAGERS_OFF }, 409);
    // The caller's turn token stays in scope, so a tool can tell a routine's task from the user.
    await managerEngine.withRequestToken(c.req.header(MANAGER_TURN_TOKEN_HEADER), () => next());
  };
  const MANAGER_NOT_FOUND = { error: 'manager not found' } as const;
  /** A deleted job's conversion state lives in its host project only; drop it with the host claim. */
  const forgetJobConversions = async (managerId: string, jobIds: readonly string[]): Promise<void> => {
    const hosts = new JobConversionHosts();
    for (const jobId of jobIds) {
      const id = jobConversionId(managerId, jobId);
      const host = hosts.get(id);
      if (!host) continue;
      const ctx = host === bootContext.id ? bootContext : await automationContextById(host).catch(() => undefined);
      if (ctx) new AutomationConversionStore(ctx.automationStore.dataDir).deleteForAutomation(id);
      hosts.release(id);
    }
  };
  const removeManagerWithJobs = async (id: string, opts?: Parameters<typeof managerEngine.remove>[1]) => {
    const jobIds = managerStore.get(id)?.jobs.map((job) => job.id) ?? [];
    const removed = await managerEngine.remove(id, opts);
    if (removed) await forgetJobConversions(id, jobIds).catch(() => {});
    return removed;
  };

  const workspaceReorg = new WorkspaceReorg({
    managerStore,
    goalsStore,
    removeManager: (id) => removeManagerWithJobs(id),
    connectedProjectIds: async (manager) => {
      const all = await workspaceProjectSources();
      return (manager.projects === 'all' ? all : all.filter((s) => manager.projects.includes(s.id)))
        .filter((s) => s.available)
        .map((s) => s.id);
    },
    onChanged: (ids) => {
      for (const id of ids) managerEngine.jobsChanged(id);
      attention.poke();
    },
    onRestored: (id) => {
      managerEngine.jobsChanged(id);
      attention.poke();
    },
  });

  const managersRoutes = new Hono()
    .use('/workspace/managers', requireManagers)
    .use('/workspace/managers/*', requireManagers)
    .use('/workspace/say/*', requireManagers)
    // `needsYou`: what Now still lists per manager (not dismissed, snoozed or probably done; a muted
    // manager's included), so the notch and the heads show what Now shows.
    .get('/workspace/managers', async (c) => {
      const [managers, list] = await Promise.all([managerEngine.list(), attention.list().catch(() => undefined)]);
      const items: typeof managers = list ? managers.map((manager) => ({ ...manager, needsYou: managerNeedsYou(list.items, manager.id) })) : managers;
      return c.json({ managers: items });
    })
    // The Say something composer's destination across every workspace; reads only, no model call.
    .post('/workspace/say/route', jsonZodValidator(sayRouteInputSchema), async (c) => {
      const projectNames = new Map((await listProjects().catch(() => [])).map((project) => [project.id, project.name] as const));
      const workspaces = managerStore.list().map((manager) => {
        const goals = goalsStore.list(manager.id);
        const lastUsedAt = [manager.updatedAt, managerStore.messages(manager.id).at(-1)?.at ?? '', ...goals.map((goal) => goal.updatedAt)]
          .reduce((a, b) => (b > a ? b : a));
        return { manager, goals, lastUsedAt };
      });
      const input = c.req.valid('json');
      const routed = routeSay(input, workspaces, projectNames);
      // Truly unclear where it goes inside that workspace: the modal asks before sending (item-7fb3fc).
      const ask = routed.target && !routed.target.goalId ? await managerEngine.sayAsk(routed.target.workspaceId, input.text) : undefined;
      const body: SayRouteResponse = { ...routed, ...(ask ? { ask } : {}) };
      return c.json(body);
    })
    // Deactivate or reactivate every manager (spec 2026-11-19-manager-deactivate). Cockpit-only: `cez manager` never calls it.
    .post('/workspace/managers/activity', jsonZodValidator(managerActivityInputSchema), async (c) =>
      c.json({ ok: true as const, changed: await managerEngine.setActivity(c.req.valid('json').active) }))
    .post('/workspace/managers/undo-merge', jsonZodValidator(undoMergeWorkspaceInputSchema), async (c) => {
      const outcome = workspaceReorg.undoMergeWorkspace(c.req.valid('json').undoToken);
      if ('error' in outcome) return c.json({ error: outcome.error }, outcome.status);
      const restored = await managerEngine.summary(outcome.sourceManagerId);
      if (!restored) return c.json(MANAGER_NOT_FOUND, 404);
      const body: UndoMergeWorkspaceResponse = { manager: restored, targetManagerId: outcome.targetManagerId };
      return c.json(body);
    })
    .post('/workspace/managers', jsonZodValidator(createManagerInputSchema), async (c) => {
      const created = await managerEngine.create(c.req.valid('json'), { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return 'error' in created ? c.json({ error: created.error }, created.status) : c.json(created, 201);
    })
    .get('/workspace/managers/:id', paramZodValidator(managerIdParamSchema), async (c) => {
      const manager = await managerEngine.summary(c.req.valid('param').id);
      return manager ? c.json(manager) : c.json(MANAGER_NOT_FOUND, 404);
    })
    .patch('/workspace/managers/:id', paramZodValidator(managerIdParamSchema), jsonZodValidator(updateManagerInputSchema), async (c) => {
      const updated = await managerEngine.update(c.req.valid('param').id, c.req.valid('json'), { sid: deviceSid(c.req.header('x-cezar-sid')) });
      return 'error' in updated ? c.json({ error: updated.error }, updated.status) : c.json(updated);
    })
    .post('/workspace/managers/:id/merge', paramZodValidator(managerIdParamSchema), jsonZodValidator(mergeWorkspaceInputSchema), async (c) => {
      const { id } = c.req.valid('param');
      const { targetManagerId } = c.req.valid('json');
      const outcome = await workspaceReorg.mergeWorkspace(id, targetManagerId, new Date().toISOString());
      if ('error' in outcome) return c.json({ error: outcome.error }, outcome.status);
      const body: MergeWorkspaceResponse = outcome;
      return c.json(body);
    })
    .delete('/workspace/managers/:id', paramZodValidator(managerIdParamSchema), async (c) =>
      (await removeManagerWithJobs(c.req.valid('param').id, { sid: deviceSid(c.req.header('x-cezar-sid')) })) ? c.json({ ok: true as const }) : c.json(MANAGER_NOT_FOUND, 404))
    .get('/workspace/managers/:id/messages', paramZodValidator(managerIdParamSchema), queryZodValidator(managerMessagesQuerySchema), async (c) => {
      const { id } = c.req.valid('param');
      if (!managerStore.get(id)) return c.json(MANAGER_NOT_FOUND, 404);
      const query = c.req.valid('query');
      if (query.kind === undefined && query.pending === undefined) {
        await reviewQuestions.messages({ managerId: id }, managerStore.messages(id));
      }
      const page = managerEngine.messages(id, query);
      const messages = await Promise.all(page.messages.map(async (message) => {
        if (message.kind !== 'assistant' || !message.reviewPublishReceipt) return message;
        const refreshed = await reviewReceipts.refresh({ managerId: id, messageId: message.id });
        return 'message' in refreshed ? refreshed.message : message;
      }));
      return c.json({ ...page, messages: await managerEngine.withStoredDrafts(id, messages) });
    })
    .post('/workspace/managers/:id/review-receipts/:messageId', paramZodValidator(managerReviewReceiptParamSchema), jsonZodValidator(goalReviewReceiptInputSchema), async (c) => {
      const { id, messageId } = c.req.valid('param');
      const input = c.req.valid('json');
      const stored = managerStore.message(id, messageId);
      // A hosted check reads the card's own stored PR, never a URL from the request body.
      const authorize = await reviewApproval.authority(c, reviewActionTarget(input, {
        receiptPrUrl: () => stored?.kind === 'assistant' ? stored.reviewPublishReceipt?.prUrl : undefined,
        cardPrUrl: async () => stored?.kind === 'assistant'
          ? (await managerEngine.withStoredDrafts(id, [stored]))[0]?.ask?.preview?.prUrl : undefined,
      }));
      if (!authorize) {
        return c.json({ error: REVIEW_COCKPIT_ERROR }, 403);
      }
      if (!managerStore.get(id)) return c.json(MANAGER_NOT_FOUND, 404);
      const refusal = reviewApprovalError(authorize, input);
      if (refusal) return c.json({ error: refusal }, 403);
      const result = await reviewReceipts.mutate({ managerId: id, messageId }, input, authorize);
      if ('error' in result) return c.json({ error: result.error }, result.status);
      const body: GoalReviewReceiptResponse = result;
      return c.json(body, 200);
    })
    .post('/workspace/managers/:id/messages', paramZodValidator(managerIdParamSchema), jsonZodValidator(sendManagerMessageInputSchema), async (c) => {
      const { text, images, askId, idempotencyKey, reactivate, propose, routeOnly, hold, taskDefaults, decide } = c.req.valid('json');
      const { id } = c.req.valid('param');
      // A message is a model turn: an inactive manager takes one only once the user confirmed reactivating it,
      // or holds it for Resume when sent with `hold` (item-7d3375).
      if (!routeOnly && managerStore.get(id)?.inactive && reactivate !== true && hold !== true) return c.json({ error: MANAGER_INACTIVE }, 409);
      // Claimed before the uploads are read: a landed send consumed them, so its resend would 400.
      const receipt = idempotencyKey ? await managerSendReceipts.claim(`${id}:${idempotencyKey}`) : undefined;
      if (receipt && 'prior' in receipt) return c.json(receipt.prior);
      let answered: ManagerSendResponse | undefined;
      try {
        const attachments = readAttachments(images ?? []);
        if (typeof attachments === 'string') return c.json({ error: attachments }, 400);
        // A card answered, dismissed or closed elsewhere (another tab, the Questions page) takes no second answer.
        if (askId !== undefined && managerStore.get(id)) {
          const card = managerStore.message(id, askId);
          if (card && !openAsk(card)) return c.json({ error: 'question already closed' }, 409);
          if (card?.kind === 'assistant' && card.ask && reviewPublishChoice(text)) {
            const [decorated] = await managerEngine.withStoredDrafts(id, [card]);
            if (reviewChoiceNeedsChat(text, decorated?.ask?.preview)) return c.json({ error: REVIEW_CHAT_REQUIRED }, 409);
          }
        }
        if (reactivate === true && managerStore.get(id)?.inactive) await managerEngine.update(id, { active: true });
        const fromAgent = c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || managerAgentTokenMatches(c.req.header(MANAGER_AGENT_HEADER));
        let messageId = undefined as string | undefined;
        let sentMessage = undefined as ManagerMessage | undefined;
        const routed = await managerEngine.sendUserMessage(id, text, attachments, askId, { propose: propose === true, routeOnly: routeOnly === true, fromAgent, hold: hold === true && !fromAgent, ...(taskDefaults ? { taskDefaults } : {}), ...(decide ? { decide } : {}), ...(idempotencyKey ? { clientId: idempotencyKey } : {}), onSent: (sent) => { messageId = sent; }, onMessage: (saved) => { sentMessage = saved; } });
        if (routed && 'status' in routed) return c.json({ error: routed.error }, routed.status);
        return c.json((answered = { ok: true as const, attachments: attachments.length, ...(routed !== undefined ? { routing: routed } : {}), ...(messageId !== undefined ? { messageId } : {}), ...(sentMessage !== undefined ? { message: sentMessage } : {}) }));
      } finally {
        if (receipt) receipt.settle(answered);
      }
    })
    .get('/workspace/managers/:id/attachments/:file', paramZodValidator(managerAttachmentParamSchema), (c) => {
      const { id, file } = c.req.valid('param');
      const path = join(managerStore.attachmentsDir(id), file);
      return existsSync(path) ? attachmentFileResponse(path, file) : c.json(MANAGER_NOT_FOUND, 404);
    })
    .post('/workspace/managers/:id/stop', paramZodValidator(managerIdParamSchema), (c) =>
      managerEngine.stop(c.req.valid('param').id) ? c.json({ ok: true as const }) : c.json(MANAGER_NOT_FOUND, 404))
    .post('/workspace/managers/:id/check', paramZodValidator(managerIdParamSchema), (c) => {
      const checked = managerEngine.check(c.req.valid('param').id);
      return 'error' in checked ? c.json({ error: checked.error }, checked.status) : c.json({ ok: true as const });
    })
    .post('/workspace/managers/:id/read', paramZodValidator(managerIdParamSchema), (c) => {
      if (!managerEngine.read(c.req.valid('param').id)) return c.json(MANAGER_NOT_FOUND, 404);
      // Its manager-change lands after the summary; the caller re-reads Now right away.
      attention.poke();
      return c.json({ ok: true as const });
    })
    // Connectors (spec 2026-11-12-manager-connectors): the last observed servers, judged by the grants.
    .get('/workspace/managers/:id/connectors', paramZodValidator(managerIdParamSchema), async (c) => {
      const connectors = await managerEngine.connectors(c.req.valid('param').id);
      return connectors ? c.json(connectors) : c.json(MANAGER_NOT_FOUND, 404);
    })
    .post('/workspace/managers/:id/connectors/refresh', paramZodValidator(managerIdParamSchema), async (c) => {
      const connectors = await managerEngine.refreshConnectors(c.req.valid('param').id);
      if (connectors && 'error' in connectors) return c.json({ error: connectors.error }, connectors.status);
      return connectors ? c.json(connectors) : c.json(MANAGER_NOT_FOUND, 404);
    })
    // Memory (spec 2026-11-21-manager-short-sessions-and-memory § 2.1): what every new session starts from.
    .get('/workspace/managers/:id/memory', paramZodValidator(managerIdParamSchema), async (c) => {
      const memory = await managerEngine.memory(c.req.valid('param').id);
      return memory ? c.json(memory) : c.json(MANAGER_NOT_FOUND, 404);
    })
    .get('/workspace/managers/:id/memory/compact', paramZodValidator(managerIdParamSchema), async (c) => {
      const review = await managerEngine.compactMemory(c.req.valid('param').id);
      return review ? c.json(review) : c.json(MANAGER_NOT_FOUND, 404);
    })
    .put('/workspace/managers/:id/memory/:key', paramZodValidator(managerMemoryParamSchema), jsonZodValidator(putManagerMemoryInputSchema), async (c) => {
      const { id, key } = c.req.valid('param');
      const memory = await managerEngine.setMemory(id, key, c.req.valid('json'), c.req.header(MANAGER_TURN_TOKEN_HEADER));
      if (!memory) return c.json(MANAGER_NOT_FOUND, 404);
      return 'error' in memory ? c.json({ error: memory.error }, memory.status) : c.json(memory);
    })
    .delete('/workspace/managers/:id/memory/:key', paramZodValidator(managerMemoryParamSchema), async (c) => {
      const { id, key } = c.req.valid('param');
      const memory = await managerEngine.removeMemory(id, key, c.req.header(MANAGER_TURN_TOKEN_HEADER));
      if (!memory) return c.json(MANAGER_NOT_FOUND, 404);
      return 'error' in memory ? c.json({ error: memory.error }, memory.status) : c.json(memory);
    })
    // The one route that performs a proposal. The agent's tools below can only create them.
    .post('/workspace/managers/:id/actions/:actionId/decision', paramZodValidator(managerActionParamSchema), jsonZodValidator(managerActionDecisionInputSchema), async (c) => {
      const { id, actionId } = c.req.valid('param');
      // A decision is the user's: an agent that keeps its turn or routine token cannot approve its own card.
      if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined) return c.json({ error: 'Only the user can decide a card.' }, 403);
      const { decision, onlyIfStale, choice, proposalChoice, mergeMethod, mergeHeadSha, mergePrUrl, forYou } = c.req.valid('json');
      const message = managerStore.message(id, actionId);
      if (message?.kind === 'action' && message.action.type === 'merge-pr' && decision === 'approve') {
        if (!await canWriteForge(c, message.action.prUrl)) return c.json({ error: 'Your computer is unavailable to merge this pull request.' }, 403);
        if (isLocalReviewTrial() && !trialMerge()) return c.json({ error: 'Merging is unavailable in this preview.' }, 409);
        if (!mergeMethod) return c.json({ error: 'Choose a merge method.' }, 400);
        if ((mergeHeadSha !== undefined && message.action.headSha !== mergeHeadSha)
          || (mergePrUrl !== undefined && message.action.prUrl !== mergePrUrl)
          || (c.req.header(FORGE_QUEUED_AT_HEADER) !== undefined && (!mergeHeadSha || !mergePrUrl))) {
          return c.json({ error: 'The merge proposal changed. Open the latest card.' }, 409);
        }
      }
      const decidedAt = new Date().toISOString();
      const outcome = await managerEngine.decide(id, actionId, decision, { sid: deviceSid(c.req.header('x-cezar-sid')) }, onlyIfStale === true, choice, proposalChoice, mergeMethod);
      if ('error' in outcome) return c.json({ error: outcome.error }, outcome.status);
      const line = forYou ? forYouActionLine(forYou, 'approve', { decision }, decidedAt) : undefined;
      if (line) forYouLog.append(forYouWorkspace(line.workspace?.id), [line]);
      const body: ManagerActionDecisionResponse = { ...outcome, ...(line ? { actionId: line.id } : {}) };
      return c.json(body);
    })
    // A merge card's Resolve conflicts: continues the PR's task or starts one; the user's click only.
    .post('/workspace/managers/:id/actions/:actionId/resolve-conflicts', paramZodValidator(managerActionParamSchema), jsonZodValidator(managerResolveConflictsInputSchema), async (c) => {
      const { id, actionId } = c.req.valid('param');
      const input = c.req.valid('json');
      // A start or Try again that leaves the field out keeps the card's earlier choice: gate on the effective one.
      const card = managerStore.message(id, actionId);
      const merges = input.mergeWhenResolved ?? (card?.kind === 'action' && card.resolveConflicts?.mergeWhenResolved === true);
      if (merges && !await canWriteForge(c, card?.kind === 'action' && card.action.type === 'merge-pr' ? card.action.prUrl : undefined)) return c.json({ error: 'Your computer is unavailable to merge this pull request.' }, 403);
      const outcome = await managerEngine.resolveConflicts(id, actionId, input);
      return 'error' in outcome ? c.json({ error: outcome.error }, outcome.status) : c.json(outcome);
    })
    // Retry on failed connector-call cards: re-runs the calls the user already approved, one each.
    .post('/workspace/managers/:id/connector-retry', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerConnectorRetryInputSchema), (c) => {
      if (c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined) return c.json({ error: 'Only the user can retry a call.' }, 403);
      const outcome = managerEngine.retryConnectorCalls(c.req.valid('param').id, c.req.valid('json').actionIds);
      return 'error' in outcome ? c.json({ error: outcome.error }, outcome.status) : c.json(outcome);
    })
    // The agent's tools (`cez manager`): scope and the watch refusal live in the engine.
    .get('/workspace/managers/:id/snapshot', paramZodValidator(managerIdParamSchema), async (c) => {
      const snapshot = await managerEngine.snapshot(c.req.valid('param').id);
      return snapshot ? c.json(snapshot) : c.json(MANAGER_NOT_FOUND, 404);
    })
    .get('/workspace/managers/:id/task', paramZodValidator(managerIdParamSchema), queryZodValidator(managerTaskDetailQuerySchema), async (c) => {
      const { projectId, runId } = c.req.valid('query');
      const detail = await managerEngine.taskDetail(c.req.valid('param').id, projectId, runId);
      return 'error' in detail ? c.json({ error: detail.error }, detail.status) : c.json(detail);
    })
    .get('/workspace/managers/:id/task-files', paramZodValidator(managerIdParamSchema), queryZodValidator(managerTaskDetailQuerySchema), async (c) => {
      const { projectId, runId } = c.req.valid('query');
      const files = await managerEngine.taskFiles(c.req.valid('param').id, projectId, runId);
      return 'error' in files ? c.json({ error: files.error }, files.status) : c.json(files);
    })
    .get('/workspace/managers/:id/task-log', paramZodValidator(managerIdParamSchema), queryZodValidator(managerTaskLogQuerySchema), async (c) => {
      const { projectId, runId, limit, grep } = c.req.valid('query');
      const log = await managerEngine.taskLog(c.req.valid('param').id, projectId, runId, { ...(limit ? { limit } : {}), ...(grep ? { grep } : {}) });
      return 'error' in log ? c.json({ error: log.error }, log.status) : c.json(log);
    })
    .post('/workspace/managers/:id/tasks', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerCreateTaskInputSchema), async (c) => {
      const token = c.req.header(MANAGER_TURN_TOKEN_HEADER);
      const created = await managerEngine.createTask(c.req.valid('param').id, c.req.valid('json'), undefined, token === undefined ? 'explicit' : true, undefined, token);
      return 'error' in created ? c.json({ error: created.error }, created.status) : c.json(created, 201);
    })
    .post('/workspace/managers/:id/task-message', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerTaskMessageInputSchema), async (c) => {
      const sent = await managerEngine.taskMessage(c.req.valid('param').id, c.req.valid('json'));
      return 'error' in sent ? c.json({ error: sent.error }, sent.status) : c.json(sent);
    })
    .post('/workspace/managers/:id/follows', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerFollowTaskInputSchema), async (c) => {
      const followed = await managerEngine.followTask(c.req.valid('param').id, c.req.valid('json'));
      return 'error' in followed ? c.json({ error: followed.error }, followed.status) : c.json(followed);
    })
    // `cez-manager watch`: PR watches that wake the manager when GitHub reports a condition.
    .get('/workspace/managers/:id/pr-watches', paramZodValidator(managerIdParamSchema), (c) => {
      const listed = managerEngine.listPrWatches(c.req.valid('param').id);
      return 'error' in listed ? c.json({ error: listed.error }, listed.status) : c.json(listed);
    })
    .post('/workspace/managers/:id/pr-watches', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerPrWatchInputSchema), async (c) => {
      const added = await managerEngine.addPrWatch(c.req.valid('param').id, c.req.valid('json'));
      return 'error' in added ? c.json({ error: added.error }, added.status) : c.json(added, 201);
    })
    .delete('/workspace/managers/:id/pr-watches/:watchId', paramZodValidator(managerPrWatchParamSchema), async (c) => {
      const { id, watchId } = c.req.valid('param');
      const removed = await managerEngine.removePrWatch(id, watchId);
      return 'error' in removed ? c.json({ error: removed.error }, removed.status) : c.json(removed);
    })
    .post('/workspace/managers/:id/goal-task', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerGoalTaskInputSchema), async (c) => {
      const filed = await managerEngine.goalTask(c.req.valid('param').id, c.req.valid('json'), c.req.header(MANAGER_TURN_TOKEN_HEADER));
      return 'error' in filed ? c.json({ error: filed.error }, filed.status) : c.json(filed);
    })
    .post('/workspace/managers/:id/task-cancel', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerCancelTaskInputSchema), async (c) => {
      const cancelled = await managerEngine.cancelTask(c.req.valid('param').id, c.req.valid('json'), c.req.header(MANAGER_TURN_TOKEN_HEADER));
      return 'error' in cancelled ? c.json({ error: cancelled.error }, cancelled.status) : c.json(cancelled);
    })
    // A manager's call on a failed task (spec 2026-12-10-for-you): For you's Decide reads it off the attention list.
    .post('/workspace/managers/:id/failure-call', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerFailureCallInputSchema), async (c) => {
      const id = c.req.valid('param').id;
      const input = c.req.valid('json');
      const target = await managerEngine.failureCallTarget(id, input);
      if ('error' in target) return c.json({ error: target.error }, target.status);
      const failureCall = input.call === null ? null : { call: input.call, ...(input.why ? { why: input.why } : {}), at: new Date().toISOString() };
      if (failureCall) await failureCalls.set({ ...target, managerId: id, ...failureCall });
      else await failureCalls.clear(target.projectId, target.runId);
      attentionChanged();
      const body: ManagerFailureCallResponse = { ...target, failureCall };
      return c.json(body);
    })
    .post('/workspace/managers/:id/task-switch', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerSwitchTaskInputSchema), async (c) => {
      const switched = await managerEngine.switchTask(c.req.valid('param').id, c.req.valid('json'));
      return 'error' in switched ? c.json({ error: switched.error }, switched.status) : c.json(switched);
    })
    .post('/workspace/managers/:id/task-retry', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerRetryTaskInputSchema), async (c) => {
      const created = await managerEngine.retryTask(c.req.valid('param').id, c.req.valid('json'));
      return 'error' in created ? c.json({ error: created.error }, created.status) : c.json(created, 201);
    })
    .post('/workspace/managers/:id/actions', paramZodValidator(managerIdParamSchema), jsonZodValidator(managerProposeActionBodySchema), async (c) => {
      const { id } = c.req.valid('param');
      const input = c.req.valid('json');
      const turnToken = c.req.header(MANAGER_TURN_TOKEN_HEADER);
      // Only the manager's own running turn may merge on proposing; anything else (a cockpit Propose merge, a terminal
      // call, a stale token, a routine's task) puts the card in the chat, held for the user's approval, which runs the device check.
      const turn = managerEngine.callerTurn(id, turnToken);
      const holdAutoMerge = input.action.type === 'merge-pr' && (turn === undefined || turn === 'ended' || turn === 'routine') ? 'Approve this merge in the cockpit' : undefined;
      const proposed = await managerEngine.propose(id, input, turnToken, holdAutoMerge ? { holdAutoMerge } : undefined);
      return 'error' in proposed ? c.json({ error: proposed.error }, proposed.status) : c.json(proposed, 201);
    })
    .post('/workspace/managers/:id/jobs/:jobId/run', paramZodValidator(managerJobParamSchema), async (c) => {
      const { id, jobId } = c.req.valid('param');
      const token = c.req.header(MANAGER_TURN_TOKEN_HEADER);
      const queued = await managerEngine.runJob(id, jobId, token ? { token } : {});
      return 'error' in queued ? c.json({ error: queued.error }, queued.status) : c.json(queued);
    })
    .delete('/workspace/managers/:id/jobs/:jobId', paramZodValidator(managerJobParamSchema), async (c) => {
      const { id, jobId } = c.req.valid('param');
      const removed = await managerEngine.removeJob(id, jobId, c.req.header(MANAGER_TURN_TOKEN_HEADER));
      if (!('error' in removed)) await forgetJobConversions(id, [jobId]).catch(() => {});
      return 'error' in removed ? c.json({ error: removed.error }, removed.status) : c.json(removed);
    });

  const setGoalAutomationEnabled = async (projectId: string, automationId: string, enabled: boolean): Promise<boolean> => {
    const bootId = await resolveBootProject();
    const ctx = projectId === bootId ? bootContext : await contexts.context(projectId).catch(() => undefined);
    if (!ctx) return false;
    const current = ctx.automationStore.get(automationId);
    if (!current || current.deferredStart || current.enabled === enabled) return false;
    // The automation routes' own paths: enabling arms a poll's baseline, so a resume never launches a backlog.
    const result = enabled ? await enableAutomation(ctx, automationId, { resume: true }) : pauseAutomation(ctx, automationId);
    return !('error' in result);
  };

  /** Filing a routine under a goal makes the goal's chat its report target, unless it already has one (spec § 3.4). */
  const reportRoutineToGoal = async (managerId: string, projectId: string, automationId: string): Promise<void> => {
    const ctx = await automationContextById(projectId);
    const definition = ctx?.automationStore.get(automationId);
    if (!ctx || !definition || definition.report) return;
    try {
      const updated = ctx.automationStore.setReport(automationId, { managerId, mode: 'notify-on-failure' });
      emitAutomationChange(ctx, updated.id, updated.revision);
      automationsChanged();
    } catch { /* The link stands; the report stays as it was. */ }
  };

  const routineRepoUrl = async (root: string): Promise<string | undefined> => {
    const remote = parseRemote((await getRepoInfo(root))?.remote ?? '');
    const setting = forgeSettingOf(root);
    if (!remote || (setting && setting.kind !== 'github')) return undefined;
    return repoWebUrl(setting ? { ...remote, host: setting.host } : remote);
  };

  /** Combine (spec 2026-12-16-multi-project-automations § 6): one routine for the goal, the originals paused, never deleted. */
  const combineGoalRoutines = async (managerId: string, goalId: string, input: CombineGoalRoutinesInput): Promise<CombineGoalRoutinesResponse | { error: string; status: 400 | 403 | 404 | 409 }> => {
    const manager = managerStore.get(managerId);
    if (!manager) return { error: 'manager not found', status: 404 };
    const goal = goalsStore.get(managerId, goalId);
    if (!goal) return { error: 'goal not found', status: 404 };
    if (!scriptWritesAllowed()) return { error: SCRIPT_REMOTE_REFUSAL, status: 409 };
    const contextsById = new Map<string, ProjectContext>();
    const result = await combineRoutines(input.routineIds, input.script, {
      refs: goal.routineRefs.flatMap((ref) => ref.kind === 'automation' ? [{ routineId: routineIdOf(ref), projectId: ref.projectId, automationId: ref.automationId }] : []),
      // Combine pauses and rewrites automations: like every manager write, it needs write access there.
      inScope: (projectId) => (manager.projects === 'all' || manager.projects.includes(projectId)) && managerAccessOf(manager, projectId) === 'write',
      project: async (projectId) => {
        const ctx = await automationContextById(projectId);
        if (!ctx) return undefined;
        contextsById.set(projectId, ctx);
        return {
          projectId, dataDir: ctx.dataDir, store: ctx.automationStore,
          runs: () => ctx.store.listPersistedRuns(),
          repoUrl: () => routineRepoUrl(ctx.root),
        };
      },
      pause: (project, id) => { const ctx = contextsById.get(project.projectId); return !!ctx && !('error' in pauseAutomation(ctx, id)); },
      resume: async (project, id) => { const ctx = contextsById.get(project.projectId); return !!ctx && !('error' in await enableAutomation(ctx, id, { resume: true })); },
      editable: editableAutomation,
      unlink: (routineId) => { goalsStore.unlinkRoutine(managerId, goalId, routineId, new Date().toISOString()); },
      link: (ref) => { goalsStore.linkRoutine(managerId, goalId, { kind: 'automation', ...ref }, new Date().toISOString()); },
      changed: (project, id, revision) => { const ctx = contextsById.get(project.projectId); if (ctx) emitAutomationChange(ctx, id, revision); },
    });
    if (!('error' in result)) {
      automationsChanged();
      await reportRoutineToGoal(managerId, result.projectId, result.automationId);
    }
    return result;
  };

  /** A routine's repo list: add or remove one repo (one script checks them all). */
  const changeGoalRoutineRepos = async (managerId: string, input: RoutineReposInput): Promise<RoutineReposResponse | { error: string; status: 400 | 403 | 404 | 409 }> => {
    const manager = managerStore.get(managerId);
    if (!manager) return { error: 'manager not found', status: 404 };
    if (input.add && !scriptWritesAllowed()) return { error: SCRIPT_REMOTE_REFUSAL, status: 409 };
    const contextsById = new Map<string, ProjectContext>();
    const change = input.add
      ? { projectId: input.projectId, automationId: input.automationId, add: input.add, ...(input.foldIn ? { foldIn: input.foldIn } : {}) }
      : { projectId: input.projectId, automationId: input.automationId, remove: input.remove! };
    const result = await changeRoutineRepos(change, {
      inScope: (projectId) => (manager.projects === 'all' || manager.projects.includes(projectId)) && managerAccessOf(manager, projectId) === 'write',
      project: async (projectId) => {
        const ctx = await automationContextById(projectId);
        if (!ctx) return undefined;
        contextsById.set(projectId, ctx);
        return {
          projectId, dataDir: ctx.dataDir, store: ctx.automationStore,
          runs: () => ctx.store.listPersistedRuns(),
          repoUrl: () => routineRepoUrl(ctx.root),
        };
      },
      pause: (project, id) => { const ctx = contextsById.get(project.projectId); return !!ctx && !('error' in pauseAutomation(ctx, id)); },
      resume: async (project, id) => { const ctx = contextsById.get(project.projectId); return !!ctx && !('error' in await enableAutomation(ctx, id, { resume: true })); },
      editable: editableAutomation,
      changed: (project, id, revision) => { const ctx = contextsById.get(project.projectId); if (ctx) emitAutomationChange(ctx, id, revision); },
      unlink: (projectId, automationId) => {
        const routineId = routineIdOf({ kind: 'automation', projectId, automationId });
        for (const goal of goalsStore.list(managerId)) {
          if (goal.routineRefs.some((ref) => routineIdOf(ref) === routineId)) goalsStore.unlinkRoutine(managerId, goal.id, routineId, new Date().toISOString());
        }
      },
    });
    if (!('error' in result)) {
      // The goal filing this routine learns the projects its tasks now start in.
      const routineId = routineIdOf({ kind: 'automation', projectId: input.projectId, automationId: input.automationId });
      for (const goal of goalsStore.list(managerId)) {
        if (goal.routineRefs.some((ref) => routineIdOf(ref) === routineId)) {
          goalsStore.linkRoutine(managerId, goal.id, { kind: 'automation', projectId: input.projectId, automationId: input.automationId, projectIds: result.projects }, new Date().toISOString());
        }
      }
      automationsChanged();
    }
    return result;
  };

  const reviewTaskQuestions = deps.questionProviders?.task ?? taskQuestions;
  const reviewPostingTask = deps.reviewPublishTask ?? createReviewPublishTask(
    undefined, undefined, undefined, () => isLocalReviewTrial() && /^[a-f0-9]{64}$/.test(deps.devReviewSecret ?? ''),
  );
  const taskReviewReceipts = new WeakMap<ProjectContext, { projectId: string; mutate: ReturnType<typeof createTaskReviewReceipts> }>();
  const closeReviewTaskQuestion = (key: string) => reviewTaskQuestions.close(key,
    { reason: 'answered', at: new Date().toISOString() }, { durable: true });
  const reviewProjectAccess = (managerId: string, projectId: string, requireWrite = true) => {
    const manager = managerStore.get(managerId);
    return !!manager && (manager.projects === 'all' || manager.projects.includes(projectId))
      && (!requireWrite || managerAccessOf(manager, projectId) === 'write');
  };
  const reviewScopeAccess = ({ managerId, goalId }: Pick<ReviewReceiptScope, 'managerId' | 'goalId'>, projectId: string, requireWrite = true) => {
    if (!reviewProjectAccess(managerId, projectId, requireWrite)) return false;
    if (!goalId) return true;
    const goal = goalsStore.get(managerId, goalId);
    return !!goal && (!goal.projects?.length || goal.projects.includes(projectId));
  };
  const reviewProject = async (scope: ReviewReceiptScope, projectId: string, requireWrite = true) => {
    if (!reviewScopeAccess(scope, projectId, requireWrite)) return undefined;
    const project = (await workspaceProjectSources()).find((source) => source.id === projectId && source.available);
    return project && { projectId, root: project.root, dataDir: project.dataDir ?? join(project.root, '.ai', 'cezar') };
  };
  const reviewTask = async (managerId: string, report: string | undefined, requireWrite = true) => {
    const [projectId, runId] = (report ?? '').split('/');
    if (!projectId || !runId || report !== `${projectId}/${runId}` || !reviewProjectAccess(managerId, projectId, requireWrite)) return undefined;
    const project = (await workspaceProjectSources()).find((source) => source.id === projectId && source.available);
    const run = project?.runs().find((row) => row.id === runId);
    if (!project || !run) return undefined;
    const dataDir = project.dataDir ?? join(project.root, '.ai', 'cezar');
    const currentRuns = () => {
      // A resident context may not have adopted another cockpit's saved updates. An open
      // question and pin must agree with both views. Cold checks never recover agents.
      const saved = readRunIndexFromDisk(dataDir).find((row) => row.id === runId);
      const owned = projectId === (bootProjectCache ?? bootProjectFallback) ? bootContext : contexts.peek(projectId);
      return owned ? [saved, owned.dataDir === dataDir ? owned.store.getRun(runId) : undefined] : [saved];
    };
    return { projectId, root: project.root, dataDir, run, currentRuns };
  };
  const prepareReviewWrite = (
    scope: ReviewReceiptScope,
    task: NonNullable<Awaited<ReturnType<typeof reviewTask>>>,
    receipt: ApprovedReview['receipt'],
    exactApproval: () => boolean,
  ): { error: string } | { prepareWrite: PrepareReviewWrite; requestId?: string } => {
    const key = receipt.taskQuestionKey ? parseQuestionKey(receipt.taskQuestionKey) : undefined;
    if (receipt.taskQuestionKey && (key?.kind !== 'task' || `${key.projectId}/${key.runId}` !== receipt.report)) {
      return { error: 'The linked review question changed. Open the latest card.' };
    }
    const requestId = key?.kind === 'task' ? key.requestId : undefined;
    return { ...(requestId ? { requestId } : {}), prepareWrite: async () => {
      if (!exactApproval()) return undefined;
      const current = await reviewTask(scope.managerId, receipt.report ?? receipt.reviewer);
      if (!current || current.root !== task.root || current.dataDir !== task.dataDir
        || current.run.createdAt !== task.run.createdAt) return undefined;
      const projectStillMatches = forgeProjectApproval(current.projectId, current.root);
      const resolved = await resolveReviewPublishTarget(current, receipt.prNumber, receipt.prUrl);
      if ('error' in resolved || !receipt.headSha
        || (resolved.headSha && resolved.headSha.toLowerCase() !== receipt.headSha.toLowerCase())) return undefined;
      return () => {
        if (!exactApproval() || !projectStillMatches()
          || !reviewScopeAccess(scope, current.projectId)) return false;
        return matchesReviewPublishState(current.currentRuns(), task.run, resolved.target, receipt.headSha!, requestId, !resolved.headSha);
      };
    } };
  };
  // A revision's task asking or settling refreshes its card at once (item-c419f8).
  const revisionWatches = new Map<string, () => void>();
  const revisionNudged = new Set<string>();
  const watchRevision = (scope: ReviewReceiptScope, ctx: ProjectContext, runId: string) => {
    const key = JSON.stringify([scope.managerId, scope.goalId, scope.messageId]);
    if (revisionWatches.has(key)) return;
    let timer: NodeJS.Timeout | undefined;
    const stop = () => { ctx.store.off('run', onRun); if (timer) clearTimeout(timer); revisionWatches.delete(key); };
    const onRun = (run: RunRecord) => {
      if (run.id !== runId || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        void reviewReceipts.refresh(scope).then((reply) => {
          const receipt = 'message' in reply && reply.message.kind === 'assistant' ? reply.message.reviewPublishReceipt : undefined;
          if (!(receipt?.status === 'failed' && receipt.revising)) stop();
        }, () => undefined);
      }, 250);
    };
    ctx.store.on('run', onRun);
    revisionWatches.set(key, stop);
  };
  deps.onDispose?.(() => { for (const stop of [...revisionWatches.values()]) stop(); });
  const startRevisionReview = async (
    scope: ReviewReceiptScope, receipt: { headSha?: string | undefined; projectId?: string | undefined; staleComments?: string[] | undefined },
    target: NonNullable<ReturnType<typeof githubReviewPrRef>>,
    card: ReviseCard, drafts: ReviseDraft[],
  ): Promise<RevisionStart> => {
    const sources = (await workspaceProjectSources()).filter((source) => source.available
      && (card.projectIds.length ? card.projectIds.includes(source.id) : true) && reviewScopeAccess(scope, source.id));
    const holders = (await Promise.all(sources.map(async (source) => await hasReviewPublishRemote(source.root, target) ? source : undefined)))
      .filter((source) => source !== undefined);
    const home = holders.find((source) => source.id === receipt.projectId) ?? holders[0]
      ?? sources.find((source) => source.id === receipt.projectId) ?? (sources.length === 1 ? sources[0] : undefined);
    if (!home) return { error: 'No writable project in this chat holds this pull request, so a new review cannot start. Open the pull request.' };
    const live = await reviewPostingTask.bindLiveHead(target);
    if ('error' in live) return live;
    const fromHeadSha = receipt.headSha && receipt.headSha.toLowerCase() !== live.headSha.toLowerCase() ? receipt.headSha : undefined;
    const created = await managerEngine.createTask(scope.managerId, {
      projectId: home.id,
      title: `Revise review of PR ${target.number}`,
      workflow: REVIEW_WORKFLOW,
      task: [target.url, '', reviseStaleCommentsRequest({
        prUrl: target.url, headSha: live.headSha, fromHeadSha, staleComments: receipt.staleComments, cardId: card.cardId, drafts, workflowAsks: true,
      })].join('\n'),
      ...(scope.goalId ? { goalId: scope.goalId } : {}),
    }, undefined, scope.goalId ? 'explicit' : false);
    if ('error' in created) return { error: `A new review could not start: ${created.error}`.slice(0, 600) };
    const ctx = created.projectId === (bootProjectCache ?? bootProjectFallback) ? bootContext : contexts.peek(created.projectId);
    if (ctx) watchRevision(scope, ctx, created.runId);
    return { task: `${created.projectId}/${created.runId}`, headSha: live.headSha, started: true };
  };
  const reviewReceipts = createReviewPublishReceipts({
    goalMessage: ({ managerId, goalId, messageId }) => goalsStore.message(managerId, goalId, messageId),
    workspaceMessage: ({ managerId, messageId }) => managerStore.message(managerId, messageId),
    chat: ({ managerId, goalId }) => goalId ? goalsStore.allMessages(managerId, goalId) : managerStore.messages(managerId),
    workspaceGoalMatches: async ({ managerId, goalId }, message) => {
      const [sources, [decorated]] = await Promise.all([
        workspaceProjectSources(), managerEngine.withStoredDrafts(managerId, [message]),
      ]);
      const goal = goalsStore.get(managerId, goalId);
      const visible = new Set(goal ? goalRunRefs(goal).map((ref) => ref.projectId) : []);
      const connected = sources.filter((source) => source.available && visible.has(source.id) && reviewProjectAccess(managerId, source.id, false));
      if (!goal || !decorated || decorated.kind !== 'assistant') return false;
      const runs = new Map(connected.map((source) => [source.id, new Map(source.runs().map((run) => [run.id, run]))]));
      const prContext = cachedGoalPrContext(new Map(connected.map((source) => [source.id, source.root])));
      return reviewCardMatchesGoal(decorated, resolveGoalTasks(goal, runs, prContext));
    },
    decorate: async (id, message) => (await managerEngine.withStoredDrafts(id, [message]))[0] ?? message,
    taskQuestions: async (id) => {
      const projects = managerStore.get(id)?.projects;
      return (await reviewTaskQuestions.list()).filter((item) => item.source.kind === 'task' && (projects === 'all' || projects?.includes(item.source.projectId)));
    },
    confirmSuccessor: async ({ managerId }, report, linked, picked, linkedAt) => {
      const key = parseQuestionKey(picked);
      if (key?.kind !== 'task' || `${key.projectId}/${key.runId}` !== report) return false;
      const task = await reviewTask(managerId, report, false);
      return task !== undefined && task.currentRuns().every((run) => run && reviewAskIsSuccessor(run.asks ?? [], linked, key.requestId, linkedAt));
    },
    nextSeq: ({ managerId, goalId }) => goalsStore.nextSeq(managerId, goalId),
    persist: (scope, message) => {
      const { managerId, goalId } = scope;
      if (!goalId || message.reviewPublishReceipt?.workspace) {
        const original = managerStore.message(managerId, message.id);
        const saved = managerStore.persistMessage(managerId, { ...message, seq: original?.seq ?? message.seq });
        workspaceEvents.emit('manager-message', { managerId, message: saved });
        void refreshQuestions();
        if (!goalId) return saved;
      }
      const goalMessage = goalsStore.message(managerId, goalId, message.id);
      const seq = goalMessage?.seq ?? (message.reviewPublishReceipt?.workspace ? goalsStore.nextSeq(managerId, goalId) : message.seq);
      const saved = goalsStore.persistMessage(managerId, goalId, { ...message, seq });
      workspaceEvents.emit('manager-message', { managerId, goalId, message: saved });
      return saved;
    },
    closeWorkspace: ({ managerId, messageId }) => {
      managerEngine.closeAsk(managerId, messageId, { reason: 'answered', at: new Date().toISOString() });
    },
    closeTask: closeReviewTaskQuestion,
    reviewTree: async (ref) => {
      const [projectId, runId] = ref.split('/');
      const run = (await workspaceProjectSources()).find((project) => project.id === projectId)?.runs().find((candidate) => candidate.id === runId);
      return run ? `${projectId}/${run.dispatch?.rootRunId ?? run.id}` : undefined;
    },
    pin: async (scope, report, hint) => {
      const task = await reviewTask(scope.managerId, report);
      if (!task) return { error: 'The review task is unavailable.', missingTask: true };
      if (!reviewScopeAccess(scope, task.projectId)) return { error: 'The review’s project is unavailable or read-only.' };
      // The run's own PR wins; a dispatched child that records none reviewed its tree root's.
      const rootId = task.run.dispatch?.rootRunId;
      const tree = rootId && rootId !== task.run.id ? await reviewTask(scope.managerId, `${task.projectId}/${rootId}`) : undefined;
      const root = tree && borrowsRootPin(task.run, tree.run) ? tree : undefined;
      return reviewPostingTask.bindTask(root ?? task, hint);
    },
    locate: async (scope, hint, projectHint) => {
      let target = githubReviewPrRef(hint.url);
      if (!target && !hint.number) return { error: 'This review card does not identify a GitHub pull request.' };
      const candidates = (await workspaceProjectSources()).filter((project) => project.available
        && (!projectHint || projectHint === project.id) && reviewScopeAccess(scope, project.id));
      if (!target) {
        const remotes = (await Promise.all(candidates.map((project) => reviewRemoteTargets(project.root, hint.number!)))).flat();
        const distinct = new Map(remotes.map((ref) => [ref.url.toLowerCase(), ref]));
        if (distinct.size > 1) return { error: 'This pull request number matches more than one GitHub repository. The card needs a repository link.' };
        target = distinct.values().next().value;
      }
      if (!target) return { error: 'This pull request does not match a writable project in this chat.' };
      const exactTarget = target;
      const matches = (await Promise.all(candidates.map(async (project) =>
        await hasReviewPublishRemote(project.root, exactTarget) ? project : undefined,
      ))).filter((project) => project !== undefined);
      const headSha = hint.headSha;
      const reviewers = headSha ? matches.flatMap((project) => matchingReviewers(project.runs(), exactTarget, headSha)
        .slice(0, 1).map((run) => ({ project, run }))) : [];
      // No project remote holds the repo: the one candidate still publishes through the PR's own repo (item-2d27cf).
      const owner = matches.length === 1 ? matches[0] : reviewers.length === 1 ? reviewers[0]?.project
        : !matches.length && candidates.length === 1 ? candidates[0] : undefined;
      if (!owner) {
        return { error: matches.length
          ? 'More than one project matches this pull request. Open a review card from its project.'
          : 'This pull request does not match a writable project in this chat.' };
      }
      const reviewer = reviewers.find(({ project }) => project.id === owner.id)?.run;
      const binding = headSha ? { headSha } : await reviewPostingTask.bindLiveHead(exactTarget);
      return 'error' in binding ? { error: binding.error } : {
        ...binding, prUrl: exactTarget.url, projectId: owner.id, ...(reviewer ? { reviewer: `${owner.id}/${reviewer.id}` } : {}),
      };
    },
    publish: async (scope, approval, receiptStillMatches) => {
      const exactApproval = () => receiptStillMatches() && relayApprovalCurrent();
      const { receipt } = approval;
      const report = receipt.report ?? receipt.reviewer;
      if (report && (receipt.report || !receipt.projectId || receipt.taskQuestionKey || parseReviewThreadSelection(approval.answer))) {
        const task = await reviewTask(scope.managerId, report);
        if (!task || (receipt.projectId && task.projectId !== receipt.projectId) || !reviewScopeAccess(scope, task.projectId)) {
          return { error: 'The review’s project is unavailable or read-only.', retryable: true };
        }
        const guard = prepareReviewWrite(scope, task, receipt, exactApproval);
        if ('error' in guard) return { error: guard.error, retryable: false };
        return reviewPostingTask.run(task, approval, guard.prepareWrite);
      }
      const { projectId } = receipt;
      const target = githubReviewPrRef(receipt.prUrl);
      const project = projectId && await reviewProject(scope, projectId);
      if (!projectId || !project || !target) {
        return { error: 'The review’s project is unavailable or read-only.', retryable: true };
      }
      return reviewPostingTask.run(project, approval, async () => {
        if (!exactApproval()) return undefined;
        const current = await reviewProject(scope, projectId);
        if (!current || current.root !== project.root || current.dataDir !== project.dataDir) return undefined;
        const projectStillMatches = forgeProjectApproval(projectId, current.root);
        return () => exactApproval() && projectStillMatches()
          && reviewScopeAccess(scope, projectId);
      });
    },
    redo: async (scope, receipt, exactApproval, card) => {
      // Revise (item-c419f8): the card's own review task, else the newest review of this PR, else a new review.
      const target = githubReviewPrRef(receipt.prUrl);
      if (!target) return { error: 'This card does not name a GitHub pull request to revise.' };
      const drafts = (card.preview.items ?? []).map(({ id, file, line, body }) => ({ id, file, line, body }));
      const named = (await Promise.all(card.candidates.map((ref) => reviewTask(scope.managerId, ref)))).filter((task) => task !== undefined);
      // Only a review of this same PR: a card can quote other tasks too.
      let task = named.find((candidate) => reviewRunsForPr([candidate.run], target).length > 0);
      if (!task) {
        const sources = (await workspaceProjectSources()).filter((source) => source.available && card.projectIds.includes(source.id));
        const found = sources.flatMap((source) => reviewRunsForPr(source.runs(), target).slice(0, 1).map((run) => ({ source, run })))
          .sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt))[0];
        task = found ? await reviewTask(scope.managerId, `${found.source.id}/${found.run.id}`) : undefined;
      }
      if (!exactApproval()) return { error: 'This card changed. Open the latest card.' };
      if (!task) return startRevisionReview(scope, receipt, target, card, drafts);
      if (!reviewScopeAccess(scope, task.projectId)) return { error: 'The review task’s project is unavailable or read-only in this chat.' };
      const bootId = await resolveBootProject();
      if (capabilities().singleProject && task.projectId !== bootId) return { error: 'The review’s project is unavailable in this cockpit.' };
      const project = task.projectId === bootId ? bootContext : await contexts.context(task.projectId).catch(() => undefined);
      const live = project?.store.getRun(task.run.id);
      // A task that cannot continue (gone from this cockpit, its agent signed out, no session) hands over to a new review.
      if (!project || !live || project.root !== task.root || project.dataDir !== task.dataDir || live.createdAt !== task.run.createdAt) {
        return startRevisionReview(scope, receipt, target, card, drafts);
      }
      const blocked = await providerActionError([providerForExistingRun(live)], {
        repoRoot: project.root,
        profileFor: (runner) => recordedProfileFor(live, runner),
      });
      if (blocked) return startRevisionReview(scope, receipt, target, card, drafts);
      const key = receipt.taskQuestionKey ? parseQuestionKey(receipt.taskQuestionKey) : undefined;
      const requestId = key?.kind === 'task' && `${key.projectId}/${key.runId}` === `${task.projectId}/${task.run.id}` ? key.requestId : undefined;
      const owned = task;
      const prepareWrite: PrepareReviewWrite = async () => exactApproval()
        ? () => exactApproval() && reviewScopeAccess(scope, owned.projectId) : undefined;
      let restartFailed = false;
      const started = await reviewPostingTask.redo(task, receipt, prepareWrite, ({ prUrl, headSha, fromHeadSha, staleComments }) => {
        const cardId = live.asks?.find((row) => row.requestId === requestId)?.cardId ?? requestId ?? card.cardId;
        const result = project.manager.continueRun(owned.run.id, {
          text: reviseStaleCommentsRequest({ prUrl, headSha, fromHeadSha, staleComments, cardId, drafts }),
          ...(requestId ? { reply: { askRequestId: requestId } } : {}),
        });
        restartFailed = !result.ok;
        return result.ok ? undefined : { error: `The review task could not restart: ${result.error ?? 'unknown reason'}.`.slice(0, 600) };
      });
      if ('error' in started) return restartFailed && exactApproval() ? startRevisionReview(scope, receipt, target, card, drafts) : started;
      watchRevision(scope, project, owned.run.id);
      return { task: `${owned.projectId}/${owned.run.id}`, headSha: started.headSha };
    },
    revision: async (scope, receipt) => {
      const { task: ref, since } = receipt.revising;
      const task = await reviewTask(scope.managerId, ref, false);
      if (!task) return { error: 'The review task doing the revision is gone. Revise again to start a new review.' };
      const views = task.currentRuns();
      const run = views[1] ?? views[0] ?? task.run;
      const asked = (run.asks ?? []).filter((row) => !row.closed && row.preview?.kind === 'review'
        && Date.parse(row.askedAt) >= Date.parse(since)).at(-1);
      if (asked?.preview) return { preview: asked.preview, requestId: asked.requestId };
      if (['queued', 'running', 'pending'].includes(run.status)) {
        const ctx = task.projectId === (bootProjectCache ?? bootProjectFallback) ? bootContext : contexts.peek(task.projectId);
        if (ctx) watchRevision(scope, ctx, run.id);
        return undefined;
      }
      // A review Revise started writes its drafts in the judge's report; only a new task's report is this revision's.
      if (receipt.revising.started && ['review', 'done', 'waiting'].includes(run.status)) {
        const target = githubReviewPrRef(receipt.prUrl);
        const drafts = await readTaskDrafts(task.projectId, task.dataDir, run, {
          questions: [], about: target ? [{ pr: target.number }] : [],
        }).catch(() => undefined);
        if (drafts?.kind === 'review' && (drafts.items?.length || drafts.body)) return { preview: bindReviewDraftHead(drafts, run) };
        // Its verdict did not ask and its report did not parse: one turn puts the drafts on the card.
        const nudge = `${ref}@${since}`;
        const ctx = task.projectId === (bootProjectCache ?? bootProjectFallback) ? bootContext : contexts.peek(task.projectId);
        if (!revisionNudged.has(nudge) && ctx && receipt.prUrl) {
          revisionNudged.add(nudge);
          const message = scope.goalId ? goalsStore.message(scope.managerId, scope.goalId, scope.messageId) : managerStore.message(scope.managerId, scope.messageId);
          const cardId = message?.kind === 'assistant' ? message.ask?.id : undefined;
          const result = ctx.manager.continueRun(run.id, { text: reviewDraftsAskRequest({ prUrl: receipt.prUrl, headSha: receipt.revising.headSha, cardId }) });
          if (result.ok) {
            watchRevision(scope, ctx, run.id);
            return undefined;
          }
        }
      }
      if (run.status === 'failed') return { error: `The review task failed${run.error ? `: ${run.error}` : ''}. Revise again to retry.`.slice(0, 600) };
      if (run.status === 'cancelled') return { error: 'The review task was stopped before it finished. Revise again to retry.' };
      if (Date.parse(run.finishedAt ?? '') >= Date.parse(since) || (run.status === 'waiting' && Date.parse(run.waitingSince ?? '') >= Date.parse(since))) {
        return { error: 'The review task finished without new comments for this card. Revise again, or post the current comments.' };
      }
      return undefined;
    },
    reconcile: async (scope, receipt) => {
      const project = receipt.projectId ? await reviewProject(scope, receipt.projectId, false)
        : await reviewTask(scope.managerId, receipt.report, false);
      return project ? reviewPostingTask.reconcile(project, receipt) : undefined;
    },
  });
  const goalProjectSources = async (manager: Manager, projectIds?: ReadonlySet<string>) => {
    const all = await workspaceProjectSources();
    const connected =
      manager.projects === 'all'
        ? all
        : all.filter((source) => manager.projects.includes(source.id));
    return connected
      .filter((source) => source.available && (projectIds === undefined || projectIds.has(source.id)))
      .map((source) => ({
        projectId: source.id,
        dataDir: join(source.root, '.ai/cezar'),
        runs: source.runs(),
      }));
  };
  const routineChecklist = createGoalRoutineReconciler({
    store: goalsStore,
    managers: () => managerStore.list(),
    messages: (id) => managerStore.messages(id),
    sources: goalProjectSources,
    emit: (managerId) => workspaceEvents.emit('goal-change', { managerId }),
    enabled: () => capabilities().managers === true,
    notify: (title, body, target) => {
      if (capabilities().managerSystemNotifications) sendSystemNotification(title, body, target);
    },
    skipped: (managerId) => skippedCard(managerId, attentionSkips.snapshot()),
  });
  // Once at boot: a review GitHub accepted while the cockpit lost the answer settles without a chat read (item-57061c).
  const reconcileReviewReceipts = async () => {
    for (const manager of managerStore.list()) {
      const scopes: ReviewReceiptScope[] = [
        ...unconfirmedReviewReceiptIds(managerStore.messages(manager.id)).map((messageId) => ({ managerId: manager.id, messageId })),
        ...goalsStore.list(manager.id).flatMap((goal) => unconfirmedReviewReceiptIds(goalsStore.allMessages(manager.id, goal.id))
          .map((messageId) => ({ managerId: manager.id, goalId: goal.id, messageId }))),
      ];
      for (const scope of scopes) await reviewReceipts.refresh(scope).catch(() => undefined);
    }
  };
  deps.onRoutineChecklistReady?.(() => {
    routineChecklist.schedule();
    void reconcileReviewReceipts().catch(() => undefined);
  });
  deps.onDispose?.(() => routineChecklist.dispose());
  deps.onDispose?.(workspaceEvents.on((event, data) => {
    if (event === 'project-added' || event === 'project-removed') routineChecklist.schedule();
    if (event !== 'goal-change' && event !== 'manager-change' && event !== 'manager-message') return;
    if (typeof data !== 'object' || data === null || !('managerId' in data) || typeof data.managerId !== 'string') return;
    if (event === 'manager-message') {
      const message = 'message' in data ? data.message : undefined;
      if (typeof message !== 'object' || message === null || !('turn' in message) ||
        (message.turn !== 'job' && !('automationReport' in message))) return;
    }
    routineChecklist.schedule(data.managerId);
  }));
  const goalsRoutes = goalsRoutinesRoutes({
    attentionSkips,
    forYouLog,
    onForYouChanged: (workspaceId) => {
      attentionChanged();
      workspaceEvents.emit('goal-change', workspaceId ? { managerId: workspaceId } : {});
    },
    readAttention: () => attention.list(),
    withStoredDrafts: (managerId, messages) => managerEngine.withStoredDrafts(managerId, messages),
    reconcileReviewAsks: (managerId, goalId, messages) => reviewQuestions.messages({ managerId, goalId }, messages),
    reviewReceipts,
    isManagerAgent: (c) => c.req.header(MANAGER_AGENT_HEADER) !== undefined,
    reviewApproval,
    requireManagers,
    managerStore,
    goalsStore,
    reorg: workspaceReorg,
    sendGoalMessage: (managerId, goalId, text, askId, attachments, fromAgent, hold, taskDefaults, clientId) => managerEngine.sendGoalUserMessage(managerId, goalId, text, askId, attachments, fromAgent, hold, taskDefaults, clientId),
    readAttachments,
    withdrawMergeProposals: (managerId) => { managerEngine.withdrawMergeProposals(managerId); },
    projectSources: goalProjectSources,
    routineChecklist,
    setAutomationEnabled: setGoalAutomationEnabled,
    combineRoutines: combineGoalRoutines,
    changeRoutineRepos: changeGoalRoutineRepos,
    routineLinked: reportRoutineToGoal,
    onManagerJobsChanged: (managerId) => managerEngine.jobsChanged(managerId),
    goalWriteRefusal: (managerId, token) => managerEngine.goalWriteRefusal(managerId, token),
    goalCreatedByTurn: (managerId, goal, token, fromMessage, opening) => managerEngine.goalCreatedByTurn(managerId, goal, token, fromMessage, opening),
    memoryInstructions: (manager, goal) => managerEngine.memoryInstructions(manager, goal),
    proposeGoalCompletion: (managerId, goalId, evidence, token) => managerEngine.proposeGoalCompletion(managerId, goalId, evidence, token),
    settleGoalCompletion: (managerId, goalId, message, status, result) => managerEngine.settleGoalCompletion(managerId, goalId, message, status, result),
    mergeGoal: (managerId, fromGoalId, targetGoalId, at, opts) => managerEngine.mergeGoal(managerId, fromGoalId, targetGoalId, at, opts),
  });

  const newViewRuns = newViewRunRoutes({
    skipped: (managerId) => skippedCard(managerId, attentionSkips.snapshot()),
    requireManagers,
    projects: workspaceProjectSources,
    manager: (id) => managerStore.get(id),
    managers: () => managerStore.list(),
    messages: (id) => managerStore.messages(id),
    goalMessages: (id, goalId) => goalsStore.allMessages(id, goalId),
    goals: (id) => goalsStore.list(id),
    followed: (id) => {
      const { created, follows } = managerStore.state(id);
      return [...Object.keys(created), ...Object.keys(follows)];
    },
    tidy: () => readSetupRecord().tidy,
    indexEntry: runIndexEntry,
  });

  // New view first visit (spec 2026-11-26-manager-workspace, F7): adds goals only, never moves runs.
  const newViewSetup = newViewSetupRoutes({
    requireManagers,
    managerStore,
    goalsStore,
    projects: async () =>
      (await workspaceProjectSources())
        .filter((source) => source.available)
        .map((source) => ({ projectId: source.id, name: source.name, dataDir: join(source.root, '.ai/cezar'), runs: source.runs() })),
    projectRoot: async (projectId) =>
      (await workspaceProjectSources()).find((source) => source.id === projectId && source.available)?.root,
    setAutomationEnabled: setGoalAutomationEnabled,
    onManagerJobsChanged: (managerId) => managerEngine.jobsChanged(managerId),
    accountHolds: () => deps.semaphore?.accountHolds(),
    accountLoad: () => deps.semaphore?.accountLoad() ?? new Map(),
    notifySystem: (title, body) => {
      if (capabilities().managerSystemNotifications) sendSystemNotification(title, body);
    },
  });

  // ---- chained family: phones (workspace-level, spec 2026-11-01-relay-qr-pairing) ----
  // A phone never reaches this family, so it cannot pair another phone, remove one or move the
  // relay. The 403 comes first: `phonePairing` is false in a relay scope, which would read as "the
  // feature is off". A hosted request is let through, as for `PUT /workspace/config`.
  const requirePhones = async (c: Context, next: Next) => {
    if (inRelayScope()) return c.json({ error: 'phones are managed from the computer' }, 403);
    if (!capabilities().phonePairing) return c.json({ error: 'phone pairing is off: CEZ_RELAY=0 blocks it' }, 409);
    await phonePairing.refreshAddress();
    await next();
  };
  const PHONE_NOT_FOUND = { error: 'phone not found' } as const;
  const PAIRING_NOT_FOUND = { error: 'that pairing is over' } as const;
  const accountRefusal = (c: Context, error: unknown) => {
    if (!(error instanceof RelayAccountActionError)) throw error;
    if (error.retryAfter !== undefined) c.header('Retry-After', String(error.retryAfter));
    const body: RelayAccountError = {
      error: error.message,
      ...(error.code ? { code: error.code } : {}),
      ...(error.retryAfter !== undefined ? { retryAfter: error.retryAfter } : {}),
    };
    return c.json(body, error.status);
  };
  const phonesRoutes = new Hono()
    .use('/workspace/phones', requirePhones)
    .use('/workspace/phones/*', requirePhones)
    .get('/workspace/phones', (c) => c.json(phonePairing.list()))
    .put('/workspace/phones/relay', jsonZodValidator(setRelayAddressInputSchema), async (c) => {
      const { address, dropPhones } = c.req.valid('json');
      try {
        await phonePairing.setAddress(address, dropPhones === true);
        return c.json(phonePairing.list());
      } catch (error) {
        if (!(error instanceof RelayAddressError)) throw error;
        return c.json({ error: error.message }, error.status);
      }
    })
    .post('/workspace/phones/relay/test', jsonZodValidator(testRelayAddressInputSchema), async (c) =>
      c.json(await phonePairing.testAddress(c.req.valid('json').address)))
    .post('/workspace/phones/pairing', async (c) => {
      c.header('Cache-Control', 'no-store');
      try {
        return c.json(await phonePairing.startPairing());
      } catch (error) {
        if (!(error instanceof PairingStartError)) throw error;
        if (error.retryAfter !== undefined) c.header('Retry-After', String(error.retryAfter));
        return c.json({ error: error.message }, 409);
      }
    })
    .post('/workspace/phones/pairing/:id/code', paramZodValidator(phonePairingParamSchema), async (c) => {
      c.header('Cache-Control', 'no-store');
      try {
        const code = await phonePairing.pairingCode(c.req.valid('param').id);
        return code ? c.json(code) : c.json(PAIRING_NOT_FOUND, 409);
      } catch (error) {
        if (!(error instanceof PairingStartError)) throw error;
        if (error.retryAfter !== undefined) c.header('Retry-After', String(error.retryAfter));
        return c.json({ error: error.message }, 409);
      }
    })
    .post('/workspace/phones/pairing/:id/approve', paramZodValidator(phonePairingParamSchema), (c) =>
      phonePairing.approvePairing(c.req.valid('param').id) ? c.json({ ok: true as const }) : c.json(PAIRING_NOT_FOUND, 409))
    .post('/workspace/phones/pairing/:id/deny', paramZodValidator(phonePairingParamSchema), (c) =>
      phonePairing.denyPairing(c.req.valid('param').id) ? c.json({ ok: true as const }) : c.json(PAIRING_NOT_FOUND, 409))
    .patch('/workspace/phones/:deviceId', paramZodValidator(phoneDeviceParamSchema), jsonZodValidator(renamePhoneInputSchema), (c) =>
      phonePairing.rename(c.req.valid('param').deviceId, c.req.valid('json').label) ? c.json({ ok: true as const }) : c.json(PHONE_NOT_FOUND, 404))
    .put('/workspace/phones/:deviceId/prefs', paramZodValidator(phoneDeviceParamSchema), jsonZodValidator(phonePushSettingsSchema), (c) => {
      const prefs = phonePairing.setPhoneSettings(c.req.valid('param').deviceId, c.req.valid('json'));
      return prefs ? c.json(prefs) : c.json(PHONE_NOT_FOUND, 404);
    })
    .delete('/workspace/phones/:deviceId', paramZodValidator(phoneDeviceParamSchema), (c) =>
      phonePairing.remove(c.req.valid('param').deviceId) ? c.json({ ok: true as const }) : c.json(PHONE_NOT_FOUND, 404))
    // The relay account (RELAY_PROTOCOL.md § 18). Each one asks the relay, so only Settings calls them.
    // Confirming is the emailed link's button at the relay, never a code typed here.
    .get('/workspace/phones/account', async (c) => c.json(await phonePairing.accountStatus()))
    .post('/workspace/phones/account', jsonZodValidator(setRelayAccountInputSchema), async (c) => {
      const { email, termsVersion } = c.req.valid('json');
      try {
        return c.json(await phonePairing.setAccount(email, termsVersion));
      } catch (error) {
        return accountRefusal(c, error);
      }
    })
    .post('/workspace/phones/account/check', async (c) => c.json(await phonePairing.accountStatus(true)))
    .post('/workspace/phones/account/resend', async (c) => {
      try {
        return c.json(await phonePairing.resendAccountLink());
      } catch (error) {
        return accountRefusal(c, error);
      }
    })
    .post('/workspace/phones/account/delete', async (c) => {
      try {
        await phonePairing.deleteAccount();
        return c.json({ ok: true as const });
      } catch (error) {
        return accountRefusal(c, error);
      }
    })
    .post('/workspace/phones/account/dismiss', (c) => {
      phonePairing.dismissAccountPrompt();
      return c.json({ ok: true as const });
    })
    .put('/workspace/phones/computer-name', jsonZodValidator(setComputerNameInputSchema), async (c) => {
      try {
        return c.json(await phonePairing.setComputerName(c.req.valid('json').name));
      } catch (error) {
        return accountRefusal(c, error);
      }
    })
    .post('/workspace/phones/reconnect', (c) => c.json(phonePairing.reconnect()))
    // Keep this computer awake for your phone: the user's toggle, saved in cezar's relay state.
    .put('/workspace/phones/keep-awake', jsonZodValidator(setRelayKeepAwakeInputSchema), (c) => {
      try {
        return c.json(phonePairing.setKeepAwake(c.req.valid('json').enabled));
      } catch (error) {
        return accountRefusal(c, error);
      }
    });

  // The calling phone's own push grant (spec R5): the mirror of `requirePhones`, reachable only from
  // inside a relay session and only for the device that session proved.
  const PHONE_PUSH_REFUSED = { error: 'only a paired phone can reach its push grant' } as const;
  const PHONE_SIGNAL_PING_MS = 30_000;
  const PUSH_OFF = { error: 'push is off on this computer: CEZ_PUSH=0 blocks it' } as const;
  const withLiveManager = (state: PhonePushState): PhonePushState => {
    if (!state.managerId || managerStore.get(state.managerId)) return state;
    const { managerId: _gone, ...rest } = state;
    return rest;
  };
  const phonePushRoutes = new Hono()
    // The calling phone's own settings (spec 2026-11-20-phone-notifications-inbox). Never a 404 for a paired
    // phone: the defaults until it first saves, so a 404 can only mean an older cezar.
    .get('/workspace/phone/push/prefs', (c) => {
      const deviceId = relayDeviceId();
      if (!deviceId) return c.json(PHONE_PUSH_REFUSED, 403);
      const prefs = phonePairing.phonePrefs(deviceId);
      return prefs ? c.json(prefs) : c.json(PHONE_NOT_FOUND, 404);
    })
    .put('/workspace/phone/push/prefs', jsonZodValidator(phonePushPrefsSchema), (c) => {
      const deviceId = relayDeviceId();
      if (!deviceId) return c.json(PHONE_PUSH_REFUSED, 403);
      const prefs = phonePairing.setPhonePrefs(deviceId, c.req.valid('json'));
      return prefs ? c.json(prefs) : c.json(PHONE_NOT_FOUND, 404);
    })
    .get('/workspace/phone/push', async (c) => {
      const deviceId = relayDeviceId();
      if (!deviceId) return c.json(PHONE_PUSH_REFUSED, 403);
      const state = await phonePairing.phonePush(deviceId);
      return state ? c.json(withLiveManager(state)) : c.json(PHONE_NOT_FOUND, 404);
    })
    .put('/workspace/phone/push', jsonZodValidator(setPhonePushGrantInputSchema), async (c) => {
      const deviceId = relayDeviceId();
      if (!deviceId) return c.json(PHONE_PUSH_REFUSED, 403);
      const state = await phonePairing.setPhonePush(deviceId, c.req.valid('json'));
      if (state === 'off') return c.json(PUSH_OFF, 409);
      if (state === 'full') return c.json({ error: 'this phone has handed over too many grants: remove and pair it again' }, 409);
      return state ? c.json(withLiveManager(state)) : c.json(PHONE_NOT_FOUND, 404);
    })
    // Stage 1: while this is open the phone gets its signals here, never also through the relay.
    .get('/workspace/phone/signals', (c) => {
      const deviceId = relayDeviceId();
      if (!deviceId) return c.json(PHONE_PUSH_REFUSED, 403);
      if (pushBlocked()) return c.json(PUSH_OFF, 409);
      const queued: Array<string | undefined> = [];
      let wake: (() => void) | undefined;
      const unsubscribe = phonePairing.openSignalStream(deviceId, (managerId) => {
        queued.push(managerId);
        wake?.();
      });
      if (!unsubscribe) return c.json(PHONE_NOT_FOUND, 404);
      return streamSSENoBuffer(c, async (stream) => {
        stream.onAbort(() => { unsubscribe(); wake?.(); });
        await stream.writeSSE({ event: 'ready', data: '{}' });
        while (!stream.aborted) {
          for (const managerId of queued.splice(0)) {
            const event: PhoneSignalEvent = managerId ? { managerId } : {};
            await stream.writeSSE({ event: 'signal', data: JSON.stringify(event) });
          }
          await Promise.race([
            new Promise<void>((resolve) => { wake = resolve; }),
            stream.sleep(PHONE_SIGNAL_PING_MS).then(async () => { if (!stream.aborted) await stream.writeSSE({ event: 'ping', data: '' }); }),
          ]);
          wake = undefined;
        }
        unsubscribe();
      });
    })
    .delete('/workspace/phone/push', (c) => {
      const deviceId = relayDeviceId();
      if (!deviceId) return c.json(PHONE_PUSH_REFUSED, 403);
      return phonePairing.clearPhonePush(deviceId) ? c.json({ ok: true as const }) : c.json(PHONE_NOT_FOUND, 404);
    });

  // Workspace-level families answer for the whole workspace, so they are single-mount: never a
  // project-scoped spelling, which would be a second surface to protect with no consumer.
  const workspaceV1 = new Hono()
    .route('/', healthRoutes)
    .route('/', modelsRoutes)
    .route('/', providersRoutes)
    .route('/', agentSetupFamily)
    .route('/', projectsRoutes)
    .route('/', agentProfilesRoutes)
    .route('/', taskTagsWorkspaceRoutes({ projectRoots: taskTagProjectRoots }))
    .route('/', skillsUpdateRoutes)
    .route('/', selfUpdateRoutes)
    .route('/', starCountRoutes)
    .route('/', previewRoutes)
    .route('/', workspaceConfigRoutes)
    .route('/', workspaceSecretsRoutes)
    .route('/', transferRoutes)
    .route('/', githubLoginRoutes)
    .route('/', fsBrowseRoutes)
    .route('/', automationChecksRoutes)
    .route('/', runsIndexRoutes)
    .route('/', managersRoutes)
    .route('/', goalsRoutes)
    .route('/', newViewSetup)
    .route('/', newViewRuns)
    .route('/', questionsRoutes)
    .route('/', attentionRoutes)
    .route('/', phonesRoutes)
    .route('/', phonePushRoutes)
    .route('/', dashboardRoutes(dashboard, () => ({ tokens: capabilities().tokenUsageMetrics, cost: capabilities().costMetrics }), () => capabilities().automations))
    .route('/', planUsageRoutes())
    .route('/', workspaceEventsRoutes)
    .route('/', telemetryRoutes);

  // ---- mount ---------------------------------------------------------------
  // Scoped first, then the unscoped alias bound to the boot project. The paths are disjoint (no
  // route starts with `/p/`), so order between the two never decides a match — but the SPA
  // catch-all below must still come last. `route()` re-registers the sub-app's routes under
  // each prefix, handlers shared, internal order preserved. The scope resolvers are NOT
  // disjoint: the unscoped `use('*')` also matches `/p/…`, so a family mounted after both
  // (prepareV1) relies on `resolveProjectScope` keeping an already-bound project.
  //
  // Workspace families mount LAST and that is load-bearing: mounting the project table also
  // mounts its `use('*')` scope resolver over the whole prefix, and Hono runs matched middleware
  // in registration order. `/health` in particular answers for the workspace, has no project to
  // resolve, and is the CORS-open discovery route — it must not sit behind the resolver.
  // One job's converter history by its newest turn: the Cost poll re-reads nothing until a new turn lands.
  const jobHistoryCache = new Map<string, { at: number; cost: ReturnType<typeof managerJobCostOf>; costAt: (atMs: number) => ReturnType<typeof managerJobCostOf>; turns: ConverterRunContext[]; recentAnswers: Array<{ at: string; text: string }> }>();
  /** A picked agent for an Edit with agent task, admitted like the switch-agent route; without a model,
   *  the one a workspace configured for that account (Manager settings), else the project's default. */
  type PickedScriptAgent = { runner: RunnerId; agentProfile: string; model?: string; agentProfileAddedAt?: string; agentProfileIncarnation?: string };
  const pickedScriptAgent = async (project: ProjectContext, agent: { runner: RunnerId; agentProfile?: string; model?: string }): Promise<PickedScriptAgent | { error: string }> => {
    const account = await taskAdmissionProfile(project.root, agent.runner, agent.agentProfile);
    if ('error' in account) return { error: account.error };
    const blocked = await providerActionError([agent.runner], { repoRoot: project.root, profileFor: () => account.profile.id });
    if (blocked) return { error: blocked };
    const projectId = project === bootContext ? await resolveBootProject() : project.id;
    const serving = managerStore.list().sort((a, b) => Number(b.projects === 'all' || b.projects.includes(projectId)) - Number(a.projects === 'all' || a.projects.includes(projectId)));
    const configured = agentModelsLocked(project.root) ? undefined : serving.map((m) => taskAgentsOf(m)
      ?.find((row) => row.runner === agent.runner && (row.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID) === account.profile.id)?.model).find(Boolean);
    const model = agent.model ?? configured;
    return { runner: agent.runner, agentProfile: account.profile.id, ...runAccountBinding(account.profile), ...(model ? { model } : {}) };
  };
  /** The Cost converter's workflow, goal and agent: routed like a workspace task (`resolveAutomationAgent`) on
   *  the workspace that owns the routine, else one that lists its project, else any workspace — never one
   *  pinned account while a workspace lists several. */
  const routeConverter = async (project: ProjectContext, automation: Pick<AutomationDefinition, 'id' | 'report'> | undefined, job?: { managerId: string; goalId?: string }) => {
    const { workflows } = await loadWorkflows(project.root);
    const workflow = workflows.find((w) => w.name === 'quick-task') ?? workflows[0];
    if (!workflow) throw new Error('No workflow available to run the converter task.');
    const projectId = project === bootContext ? await resolveBootProject() : project.id;
    // Goals name the boot project by its real id, never the `default` alias.
    const rid = automation ? routineIdOf({ kind: 'automation', projectId, automationId: automation.id }) : undefined;
    const managers = managerStore.list();
    const jobManager = job ? managerStore.get(job.managerId) : undefined;
    let goalLink: { managerId: string; goalId: string } | undefined = job?.goalId && jobManager ? { managerId: job.managerId, goalId: job.goalId } : undefined;
    for (const m of goalLink || jobManager || !rid ? [] : managers) {
      const g = goalsStore.list(m.id).find((goal) => goal.routineRefs.some((ref) => routineIdOf(ref) === rid));
      if (g) {
        goalLink = { managerId: m.id, goalId: g.id };
        break;
      }
    }
    const candidates = [...new Set([
      jobManager?.id, goalLink?.managerId, automation?.report?.managerId,
      ...managers.filter((m) => m.projects === 'all' || m.projects.includes(projectId) || m.projects.includes(project.id)).map((m) => m.id),
      ...managers.map((m) => m.id),
    ].filter((id): id is string => Boolean(id)))];
    let routed: Awaited<ReturnType<typeof managerEngine.resolveAutomationAgent>>;
    for (const managerId of capabilities().managers ? candidates : []) {
      routed = await managerEngine.resolveAutomationAgent({ projectId, root: project.root, definition: { id: automation?.id ?? '', task: {} }, workflow, managerId })
        .catch(() => undefined);
      if (routed) break;
    }
    return { workflow, goalLink, routed };
  };
  return {
    app,
    v1,
    workspaceV1,
    prepareV1: prepareAutomationRoutes(scriptWritesAllowed, scriptBaseRef, prepareLifecycle, automationContextById, () => deps.apiUrl?.() ?? process.env.CEZ_API_URL),
    // Typed by name: inlining this family pushes createAppParts past TS7056.
    scriptsV1: routineScriptsRoutes({
      scriptWritesAllowed, lifecycle: prepareLifecycle, otherProject: automationContextById,
      projectIds: async () => (await listProjects()).filter((entry) => entry.status !== 'missing').map((entry) => entry.id),
      projectKey: scriptProjectKey,
      onChanged: (project, automationId, revision) => { emitAutomationChange(project, automationId, revision); automationsChanged(); },
      tryPrepare: createPrepareTrier(scriptBaseRef, prepareLifecycle, () => deps.apiUrl?.() ?? process.env.CEZ_API_URL),
      // Routed like a workspace task (limits, Main before Backup, the account's model), unless the user picked the agent.
      startTask: async (project, prompt, title, { routine, agent }) => {
        let selection: Partial<StartRunInput> = {};
        if (agent) {
          const picked = await pickedScriptAgent(project, agent);
          if ('error' in picked) throw new Error(picked.error);
          selection = picked;
        }
        const { workflows } = await loadWorkflows(project.root);
        const workflow = workflows.find((w) => w.name === 'quick-task') ?? workflows[0];
        if (!workflow) throw new Error('No workflow available to run the agent.');
        if (!agent) selection = (await routeConverter(project, routine, undefined)).routed ?? {};
        const run = project.manager.startRun(workflow, { task: prompt, autonomous: true, ...selection });
        project.store.updateRun(run.id, { title });
        return { runId: run.id };
      },
      switchTaskAgent: async (project, runId, agent) => {
        const run = project.store.getRun(runId);
        if (!run) return { error: 'not found' };
        const picked = await pickedScriptAgent(project, agent);
        if ('error' in picked) return picked;
        const defaultRunner = run.runner ?? (await loadConfig(project.root)).defaultRunner;
        // The account it is already on, with no model asked for, changes nothing: no restart.
        const onAccount = [...run.steps].reverse().find((step) => step.profileId)?.profileId ?? run.agentProfile ?? DEFAULT_AGENT_ACCOUNT_ID;
        if (!agent.model && picked.runner === defaultRunner && picked.agentProfile === onAccount) {
          return { summary: `Already on ${picked.runner} · ${picked.agentProfile}` };
        }
        return project.manager.switchAgent(runId, { ...picked, changedBy: 'you' }, defaultRunner, undefined, { byUser: true });
      },
      agentChoices: async (project, routine, withAutomatic) => {
        const holds = deps.semaphore?.accountHolds() ?? managerEngine.accountHolds();
        const now = Date.now();
        const limits = [...(holds.deadlines ?? new Map<string, number>())].filter(([, until]) => until > now).flatMap(([key, until]) => {
          const at = key.indexOf(':');
          const runner = key.slice(0, at);
          return at > 0 && isRunnerId(runner) ? [{ runner, agentProfile: key.slice(at + 1), until: new Date(until).toISOString() }] : [];
        });
        if (!withAutomatic) return { limits };
        const routed = await routeConverter(project, routine, undefined).then((route) => route.routed).catch(() => undefined);
        const runner = routed?.runner ?? (await loadConfig(project.root)).defaultRunner;
        const account = await managerAccountLimit(() => holds, runner, routed?.agentProfile, project.root);
        const model = routed?.model;
        return { automatic: { runner, agentProfile: account.account, label: account.label, ...(model ? { model } : {}) }, limits };
      },
      defaultRunner: async (project) => (await loadConfig(project.root)).defaultRunner,
      finishTask: (project, runId) => project.manager.finish(runId),
      cancelTask: (project, runId) => project.manager.cancel(runId),
    }) as RoutineScriptsRoutes,
    conversionV1: automationConversionRoutes({
      // Applying a conversion is an explicit move: a script that must stay is refused, with its reason.
      adoptScripts: (project, prepare, by, from) => adoptScripts(project, prepare, by, from ? () => from : undefined, true),
      scriptWritesAllowed,
      timeZone: localTimeZone,
      otherProject: automationContextById,
      onAutomationChanged: (project, automationId, revision) => {
        emitAutomationChange(project, automationId, revision);
        automationsChanged();
      },
      startConverterRun: async (project, automation, prompt, title, job) => {
        const { workflow, goalLink, routed } = await routeConverter(project, automation, job);
        const run = project.manager.startRun(workflow, {
          task: prompt,
          ...(routed ?? {
            ...(automation.task.runner ? { runner: automation.task.runner } : {}),
            ...(automation.task.model ? { model: automation.task.model } : {}),
            ...(automation.task.agentProfile ? { agentProfile: automation.task.agentProfile } : {}),
          }),
        });
        project.store.updateRun(run.id, { title });
        if (goalLink) {
          goalsStore.linkTask(goalLink.managerId, goalLink.goalId, { projectId: project.id, runId: run.id }, new Date().toISOString());
        }
        return { runId: run.id, ...(run.branch ? { branch: run.branch } : {}) };
      },
      rerouteConverterRun: async (project, automation, runId, job) => {
        const { routed } = await routeConverter(project, automation, job);
        return routed ? project.manager.rerouteQueued(runId, routed) : false;
      },
      resumeManagerJob: async (managerId, jobId) => {
        managerStore.update(managerId, (mgr) => ({
          ...mgr,
          jobs: mgr.jobs.map((j) => (j.id === jobId ? { ...j, enabled: true } : j)),
        }));
        workspaceEvents.emit('goal-change', { managerId });
      },
      pauseManagerJob: async (managerId, jobId) => {
        managerStore.update(managerId, (mgr) => ({
          ...mgr,
          jobs: mgr.jobs.map((j) => (j.id === jobId ? { ...j, enabled: false } : j)),
        }));
        workspaceEvents.emit('goal-change', { managerId });
      },
      setManagerJobPrompt: async (managerId, jobId, prompt) => {
        managerStore.update(managerId, (mgr) => ({
          ...mgr,
          jobs: mgr.jobs.map((j) => (j.id === jobId ? { ...j, prompt } : j)),
        }));
        workspaceEvents.emit('goal-change', { managerId });
      },
      linkRoutineToGoal: (managerId, goalId, projectId, automationId) => {
        goalsStore.linkRoutine(managerId, goalId, { kind: 'automation', projectId, automationId }, new Date().toISOString());
        workspaceEvents.emit('goal-change', { managerId });
      },
      unlinkRoutineFromGoal: (managerId, projectId, automationId) => {
        const rid = routineIdOf({ kind: 'automation', projectId, automationId });
        for (const goal of goalsStore.list(managerId)) {
          if (goal.routineRefs.some((ref) => routineIdOf(ref) === rid)) goalsStore.unlinkRoutine(managerId, goal.id, rid, new Date().toISOString());
        }
        workspaceEvents.emit('goal-change', { managerId });
      },
      managerJob: async (managerId, jobId) => {
        const manager = managerStore.get(managerId);
        const job = manager?.jobs.find((j) => j.id === jobId);
        if (!manager || !job) return undefined;
        const rid = routineIdOf({ kind: 'manager-job', jobId });
        const goals = goalsStore.list(managerId);
        const goal = goals.find((g) => g.routineRefs.some((ref) => routineIdOf(ref) === rid));
        const messages = [
          ...managerStore.messages(managerId),
          ...goals.filter((g) => g.routineRefs.length > 0)
            .flatMap((g) => goalsStore.allMessages(managerId, g.id).filter((m) => m.kind === 'assistant' && m.turn === 'job')),
        ];
        const turns = managerJobTurns(messages, job).sort((a, b) => b.at.localeCompare(a.at));
        // The Cost poll asks every 3 s while a converter works: the history only changes with a new turn.
        const historyKey = `${managerId}/${jobId}/${turns.length}/${turns[0]?.id ?? ''}/${turns[0]?.streaming ? 's' : ''}`;
        let history = jobHistoryCache.get(historyKey);
        if (!history || Date.now() - history.at > 60_000) {
          // Only the projects its turns started tasks in, not every project of the manager.
          const taskProjects = new Set(turns.flatMap((turn) => (turn.jobStartedTasks ?? []).map((ref) => ref.projectId)));
          const sources = taskProjects.size ? await goalProjectSources(manager, taskProjects) : [];
          const taskRun = (projectId: string, runId: string) => sources.find((src) => src.projectId === projectId)?.runs.find((run) => run.id === runId);
          const sampled = turns.filter((turn) => !turn.streaming).slice(0, 10);
          history = {
            at: Date.now(),
            cost: managerJobCostOf(turns, taskRun, Date.now()),
            costAt: (atMs) => managerJobCostOf(turns.filter((turn) => Date.parse(turn.at) <= atMs), taskRun, atMs),
            turns: sampled.map((turn) => {
              const started = (turn.jobStartedTasks ?? []).map((ref) => taskRun(ref.projectId, ref.runId)).filter((run) => run !== undefined);
              return {
                occurrenceAt: turn.at,
                result: turn.error ? 'failed' as const : 'launched' as const,
                ...(turn.tokensUsed !== undefined ? { tokensUsed: turn.tokensUsed + started.reduce((sum, run) => sum + run.tokensUsed, 0) } : {}),
                finalMessage: turn.error ?? turn.text,
                commands: (turn.commands ?? []).map((cmd) => `${cmd.tool}: ${cmd.summary.split('\n')[0]!.slice(0, 200)}`),
                ...(started.length ? { diffStat: `started ${started.length} task${started.length === 1 ? '' : 's'}` } : {}),
              };
            }),
            recentAnswers: sampled.slice(0, 5).map((turn) => ({ at: turn.at, text: turn.text })),
          };
          for (const key of jobHistoryCache.keys()) if (key.startsWith(`${managerId}/${jobId}/`)) jobHistoryCache.delete(key);
          jobHistoryCache.set(historyKey, history);
        }
        return {
          managerId,
          jobId,
          goalId: goal?.id ?? null,
          name: job.name,
          prompt: job.prompt,
          enabled: job.enabled,
          ...(job.schedules?.length ? { schedules: job.schedules } : {}),
          ...(job.timeZone ? { timeZone: job.timeZone } : {}),
          everyMinutes: job.everyMinutes,
          connectedProjects: manager.projects,
          cost: history.cost,
          costAt: history.costAt,
          turns: history.turns,
          recentAnswers: history.recentAnswers,
        };
      },
    }) as AutomationConversionApp,
    finish(routed: { get: (path: string, handler: (c: Context) => Response | Promise<Response>) => unknown; request: (path: string, init?: RequestInit) => Response | Promise<Response>; fetch: (request: Request) => Response | Promise<Response> }) {
      // ---- SPA catch-all -------------------------------------------------------
      // Last, so every route above still wins. Any other GET gets the cockpit shell:
      // react-router owns the route map, including the 404, so `/tasks/:id/changes`
      // cold-loads and survives a refresh instead of 404ing. `/api/*` and the static
      // files above resolve to `passthrough` and fall through to Hono's own 404 —
      // an unknown API path must never answer with HTML.
      // Without a web/dist build this serves the built-in build-hint page (dev-only
      // state — the published tarball ships web/dist), never a 404.
      routed.get('*', (c) => serveShell(c) ?? c.notFound());
      managerLoopback.request = (path, init) => routed.request(path, init);
      phonePairing.attach(
        (request) => Promise.resolve(routed.fetch(request)),
        () => workspaceEvents.emit('phone-pairing', { pairing: phonePairing.list().pairing } satisfies PhonePairingEvent),
      );
    },
  };
}

type SchemaOf<T> = T extends HonoBase<any, infer S, any> ? S : never;
type PrefixSchema<S, P extends string> = S extends Schema ? MergeSchemaPath<S, P> : never;
type AppParts = ReturnType<typeof createAppParts>;
type ProjectV1Schema = SchemaOf<AppParts['v1']>;
type WorkspaceV1Schema = SchemaOf<AppParts['workspaceV1']>;
type SkillsV1Schema = SchemaOf<typeof skillsRoutes>;
type PrepareV1Schema = SchemaOf<ReturnType<typeof prepareAutomationRoutes>>;
type ConversionV1Schema = SchemaOf<ReturnType<typeof automationConversionRoutes>>;
type ScriptsV1Schema = SchemaOf<RoutineScriptsRoutes>;

/**
 * The mounted HTTP app type: `v1` under both `/api/v1/p/:projectId` and `/api/v1`, plus
 * single-mount `workspaceV1` under `/api/v1`. Named explicitly so `createApp`'s declaration
 * references `ProjectV1Schema` once instead of serializing it twice.
 */
export type ServerApp = Hono<
  BlankEnv,
  | PrefixSchema<ProjectV1Schema, typeof V1_SCOPED_PREFIX>
  | PrefixSchema<ProjectV1Schema, typeof V1_PREFIX>
  | PrefixSchema<SkillsV1Schema, typeof V1_SCOPED_PREFIX>
  | PrefixSchema<SkillsV1Schema, typeof V1_PREFIX>
  | PrefixSchema<PrepareV1Schema, typeof V1_SCOPED_PREFIX>
  | PrefixSchema<PrepareV1Schema, typeof V1_PREFIX>
  | PrefixSchema<ConversionV1Schema, typeof V1_SCOPED_PREFIX>
  | PrefixSchema<ConversionV1Schema, typeof V1_PREFIX>
  | PrefixSchema<ScriptsV1Schema, typeof V1_SCOPED_PREFIX>
  | PrefixSchema<ScriptsV1Schema, typeof V1_PREFIX>
  | PrefixSchema<WorkspaceV1Schema, typeof V1_PREFIX>,
  '/'
>;

export function createApp(deps: ServerDeps): ServerApp {
  const { app, v1, workspaceV1, prepareV1, conversionV1, scriptsV1, finish } = createAppParts(deps);
  const routed = app
    .route(V1_SCOPED_PREFIX, v1)
    .route(V1_PREFIX, v1)
    .route(V1_SCOPED_PREFIX, skillsRoutes)
    .route(V1_PREFIX, skillsRoutes)
    .route(V1_SCOPED_PREFIX, prepareV1)
    .route(V1_PREFIX, prepareV1)
    .route(V1_SCOPED_PREFIX, conversionV1)
    .route(V1_PREFIX, conversionV1)
    .route(V1_SCOPED_PREFIX, scriptsV1)
    .route(V1_PREFIX, scriptsV1)
    .route(V1_PREFIX, workspaceV1);
  finish(routed);
  return routed as unknown as ServerApp;
}

/** The status route's body: the configured thresholds (the guard's own copy is from its last pass). */
function diskGuardStatusBody(status: DiskGuardStatus, thresholds: { minFreePercent: number; minFreeGb: number; maxWorktreesGb: number }) {
  const r = status.reclaim;
  const last = r?.lastResult;
  const reclaim = r
    ? {
        state: r.state,
        ...(r.startedAt !== undefined ? { startedAt: r.startedAt } : {}),
        ...(r.currentProject !== undefined ? { currentProject: r.currentProject } : {}),
        ...(r.step !== undefined ? { step: r.step } : {}),
        ...(r.reclaimed !== undefined ? { reclaimed: r.reclaimed } : {}),
        ...(r.orphans !== undefined ? { orphans: r.orphans } : {}),
        ...(r.slimmed !== undefined ? { slimmed: r.slimmed } : {}),
        ...(r.agentExecPruned !== undefined ? { agentExecPruned: r.agentExecPruned } : {}),
        ...(r.freedBytes !== undefined ? { freedBytes: r.freedBytes } : {}),
        ...(last
          ? {
              lastResult: {
                at: last.at,
                reclaimed: last.reclaimed,
                orphans: last.orphans,
                slimmed: last.slimmed,
                agentExecPruned: last.agentExecPruned,
                ...(last.freedBytes !== undefined ? { freedBytes: last.freedBytes } : {}),
                ...(last.error !== undefined ? { error: last.error } : {}),
              },
            }
          : {}),
      }
    : undefined;
  return {
    thresholds,
    ...(status.checkedAt !== undefined ? { checkedAt: status.checkedAt } : {}),
    ...(status.freeBytes !== undefined ? { freeBytes: status.freeBytes } : {}),
    ...(status.totalBytes !== undefined ? { totalBytes: status.totalBytes } : {}),
    ...(status.worktreesBytes !== undefined ? { worktreesBytes: status.worktreesBytes } : {}),
    ...(status.lastAction !== undefined ? { lastAction: status.lastAction } : {}),
    ...(status.warning !== undefined ? { warning: status.warning } : {}),
    ...(reclaim !== undefined ? { reclaim } : {}),
  };
}

export function startServer(deps: ServerDeps, port: number): ServerType & { shutdownLifecycle(): Promise<void> } {
  const hosted = () => !resolveCapabilities(process.env, deps.bindHost).localHandoff;
  return withHostedGithub(hosted(), () => startServerInGithubScope(deps, port, hosted));
}

function startServerInGithubScope(deps: ServerDeps, port: number, hosted: () => boolean): ServerType & { shutdownLifecycle(): Promise<void> } {
  let shutdownPromise: Promise<void> | undefined;
  const prepareLifecycle = deps.prepareLifecycle ?? new PrepareLifecycle();
  const workspaceEvents = deps.workspaceEvents ?? new WorkspaceEventBus();
  const skillsUpdate = deps.skillsUpdate ?? new SkillsUpdateService({ invalidateCatalog: refreshTeamSkills });
  // The subscription hub rides the same HTTP server (one port, zero config):
  // createApp registers the topics, the `upgrade` hook below owns the socket.
  const socketHub = deps.socketHub ?? createSocketHub();
  const bootProjectId = deps.bootProjectId ?? 'default';
  // `pinned`: the boot project is served whether or not the registry holds it.
  // Guarded roots and legacy callers may still leave it unregistered — then
  // `bootProjectId` is the `'default'` alias, which `listProjects()` can never
  // name, so the coordinator's own refresh sweep would evict the store opened
  // one line below and the boot folder's automations would silently stop being
  // scheduled while the cockpit kept showing them enabled. Registered or not,
  // pinning is the same statement: this process is serving that project.
  const warnAutomations = (message: string) => console.warn(`[cezar] ${message}`);
  const automationCoordinator = new AutomationCoordinator({ listProjects, pinned: bootProjectId, warn: warnAutomations });
  const bootAutomationStore = automationCoordinator.store(bootProjectId, deps.repoRoot)!;
  const sharedContexts = deps.contexts ?? new ProjectContexts({
    listProjects,
    semaphore: deps.semaphore,
    hosted,
    automationStore: (projectId, root) => {
      const store = automationCoordinator.store(projectId, root)!;
      // A project registered out of process with automations already enabled has no other
      // reschedule to arm it (#2041); opening it is the moment the cockpit shows them scheduled.
      if (!automationProjects.has(projectId) && store.list().some((definition) => definition.enabled)) rescheduleAutomations();
      return store;
    },
  });
  // #801: GitHub automations are opt-in. Off, the flag must remove the BEHAVIOR and not merely
  // the UI — no scheduler, no GitHub polling, no launched runs — so every entry point into the
  // workspace scheduler below is gated on it. Read per call rather than captured, for the same
  // reason `capabilities()` is inside `createApp`: tests flip the variable between apps.
  const automationsEnabled = () => resolveCapabilities(process.env, deps.bindHost).automations;
  let rescheduleAutomations = () => {};
  const appCleanups: Array<() => void> = [];
  let managerEngine: ManagerEngine | undefined;
  let startRoutineChecklist: (() => void) | undefined;
  let diskGuard: DiskGuard | undefined;
  let offLowDiskReclaimer: (() => void) | undefined;
  const relay = deps.relay ?? new RelayService();
  let listeningApiUrl: string | undefined;
  const app = createApp({
    apiUrl: () => listeningApiUrl ?? process.env.CEZ_API_URL,
    ...deps,
    prepareLifecycle,
    relay,
    onManagerEngine: (engine) => { managerEngine = engine; deps.onManagerEngine?.(engine); },
    onRoutineChecklistReady: (start) => { startRoutineChecklist = start; deps.onRoutineChecklistReady?.(start); },
    onDiskGuard: (guard) => { diskGuard = guard; deps.onDiskGuard?.(guard); },
    onDispose: (cleanup) => { appCleanups.push(cleanup); deps.onDispose?.(cleanup); },
    contexts: sharedContexts,
    webhookPort: port,
    automationStore: bootAutomationStore,
    workspaceEvents,
    skillsUpdate,
    socketHub,
    automationsChanged: () => rescheduleAutomations(),
  });
  // SECURITY: default to loopback. This server executes agents locally and its endpoints are
  // same-origin-trusted (only /api/health is CORS-open); binding to a non-loopback host would
  // expose an agent-executing box to the network. `bindHost` exists only for a deliberate
  // hosted/VPS deployment (which also flips CEZ_REMOTE to gate the local-handoff endpoints) —
  // src/index.ts never passes it, so the loopback guarantee holds for the normal CLI.
  const server = serve({
    fetch: app.fetch,
    port,
    hostname: deps.bindHost ?? '127.0.0.1',
  });
  applyKeepAlive(server);
  const coordinator = new SkillsUpdateCoordinator(skillsUpdate, async () =>
    effectiveSkillsAutoUpdate(await loadWorkspaceConfig()));
  // Every registered project gets a handle (spec 2026-09-14): `github` only when the remote is
  // on GitHub (github.com or Enterprise) — a project without one still fires its scheduled automations.
  const automationProjects = new Map<string, { root: string; github?: { owner: string; repo: string; host: string }; githubRefusalReported?: true }>();
  // A second instance from the one the HTTP routes use (out of scope here, built inside the app
  // function) — cheap: `createTrackerService` performs no I/O at construction, only a small
  // per-connection provider cache that duplicating costs nothing correctness-wise.
  const automationTrackers = createTrackerService();
  const registerAutomationProject = async (id: string, root: string): Promise<void> => {
    const parsed = parseRemote((await getRepoInfo(root))?.remote ?? '');
    const host = parsed && githubHostFor(root, parsed.host);
    automationProjects.set(id, { root, ...(parsed && host ? { github: { owner: parsed.owner, repo: parsed.repo, host } } : {}) });
  };
  const automationScheduler = new WorkspaceAutomationScheduler({
    coordinator: automationCoordinator,
    warn: warnAutomations,
    // A project registered out of process (`cez projects add`, a config edit) never emits
    // `project-added` here, so its handle is built on the first reschedule that misses it (#2041).
    resolveHandle: async (projectId) => {
      const root = automationCoordinator.root(projectId);
      if (root !== undefined) await registerAutomationProject(projectId, root);
    },
    handle: (projectId, store): ProjectAutomationHandle | undefined => {
      const project = automationProjects.get(projectId);
      if (!project) return undefined;
      const sharedContextOf = async (id: string) => {
        const bootId = deps.bootProjectId ?? 'default';
        return id === bootId
          ? { root: deps.repoRoot, manager: deps.manager, store: deps.store }
          : await sharedContexts.context(id);
      };
      const contextOf = () => sharedContextOf(projectId);
      // One boundary read per handle (relay/authorization.test.ts source walk): both flags are process-level.
      const { dispatch: dispatchEnabled, managers: managersEnabled, localHandoff } = resolveCapabilities(process.env, deps.bindHost);
      const githubRefusal = !localHandoff ? githubOverrideRefusal(forgeSettingOf(project.root), true) : undefined;
      if (!githubRefusal) delete project.githubRefusalReported;
      else if (!project.githubRefusalReported && store.list().some((definition) => definition.enabled && isGithubAutomation(definition))) {
        warnAutomations(`GitHub polls for project ${projectId} cannot be scheduled. ${githubRefusal}`);
        project.githubRefusalReported = true;
      }
      const resolveAgent: ResolveAutomationAgent = async ({ definition, workflow, root }) => {
        if (!managersEnabled || !managerEngine) return undefined;
        const bootId = deps.bootProjectId ?? 'default';
        let resolvedProjectId = projectId;
        if (projectId === bootId) {
          const projects = await listProjects().catch(() => []);
          resolvedProjectId = projects.find((entry) => entry.root === deps.repoRoot)?.id ?? projectId;
        }
        return managerEngine.resolveAutomationAgent({ projectId: resolvedProjectId, root, definition, workflow });
      };
      const fanOut = fanOutHandles({
        project: sharedContextOf,
        root: async (id) => id === (deps.bootProjectId ?? 'default') ? deps.repoRoot : automationCoordinator.root(id),
        timeZone: localTimeZone,
        dispatchEnabled: () => dispatchEnabled,
        resolveAgent,
      });
      return {
        projectId,
        store,
        timeZone: localTimeZone(),
        ...(project.github && !githubRefusal ? {
          github: {
            ...project.github, poller: new GithubPoller({ host: project.github.host }),
            onPullRequestClosed: (number, state) => reportPrClosed(project.root, number, state, { verify: true }),
            onPullRequestObserved: ({ url, timestamp }) => reportPrObservation(project.root, url, { at: timestamp }),
          },
        } : {}),
        // Present unconditionally (unlike `github`, precomputed above from a sync remote parse):
        // whether the project actually has a tracker connection is resolved lazily, at poll time,
        // by `getDriver()` — a project with none simply fails that call and the scheduler backs off.
        tracker: {
          poller: new TrackerPoller(),
          getDriver: () => automationTrackers.driver(project.root, join(project.root, '.ai/cezar')),
        },
        onChange: (automationId, revision) =>
          workspaceEvents.emit('automation-change', { project: projectId, automationId, revision }),
        launch: async (definition, candidate, receiptId) => {
          const context = await contextOf();
          return launchAutomationRun({ root: context.root, manager: context.manager, store: context.store, definition, candidate, receiptId, dispatchEnabled, resolveAgent });
        },
        deferredHoldUntil,
        validateDeferred: async definition => validateDeferredBinding(project.root, definition),
        deferredRunIds: async (id, ids) => (await contextOf()).store.listPersistedRuns().filter(r => ids.includes(r.id) && r.automationTrigger?.automationId === id).map(r => r.id),
        inFlightRun: async (automationId) => automationInFlightRun((await contextOf()).store.listRuns(), automationId),
        launchSchedule: async (definition, occurrence, receiptId) => {
          const context = await contextOf();
          return launchScheduledRun({ root: context.root, manager: context.manager, store: context.store, definition, occurrence, receiptId, projectName: basename(context.root), timeZone: scheduleZoneOf(definition, localTimeZone()), dispatchEnabled, resolveAgent });
        },
        launchScheduleItem: fanOut.launchItem,
        itemRunStatus: fanOut.itemRunStatus,
        prepareSchedule: createPrepareExecutor({
          root: project.root, dataDir: join(project.root, '.ai/cezar'), baseRef: async () => prepareBaseRef(project.root, (await loadConfig(project.root)).baseBranch), projectId,
          apiUrl: () => listeningApiUrl ?? process.env.CEZ_API_URL,
          resolveProject: fanOut.resolveProject,
          repoOf: repoSlugOf,
        }),
        prepareLifecycle,
        launchTracker: async (definition, candidate, receiptId) => {
          const context = await contextOf();
          return launchTrackerAutomationRun({ root: context.root, manager: context.manager, store: context.store, definition, candidate, receiptId, dispatchEnabled, resolveAgent });
        },
      };
    },
  });
  // The scheduler is inert until `start()` anyway (it constructs `stopped`), but the gate is
  // stated here rather than inherited from that detail: a definition saved while the flag is off
  // must not even ask the coordinator to refresh.
  rescheduleAutomations = () => {
    if (!automationsEnabled() || trialMode()) return;
    void automationScheduler.reschedule();
  };
  const unsubscribe = workspaceEvents.on((event, data) => {
    if (event === 'project-added') {
      const project = (data as { project?: { id?: unknown; root?: unknown; status?: unknown } }).project;
      if (project && typeof project.id === 'string' && typeof project.root === 'string' && project.status !== 'missing') {
        coordinator.add(project.id, project.root);
        void registerAutomationProject(project.id, project.root).then(() => rescheduleAutomations());
      }
    } else if (event === 'project-updated') {
      const { id } = data as { id?: unknown };
      const known = typeof id === 'string' ? automationProjects.get(id) : undefined;
      if (typeof id === 'string' && known) void registerAutomationProject(id, known.root).then(() => rescheduleAutomations());
    } else if (event === 'project-removed') {
      const id = (data as { id?: unknown }).id;
      if (typeof id === 'string') coordinator.remove(id);
      if (typeof id === 'string') {
        automationCoordinator.remove(id);
        automationProjects.delete(id);
        rescheduleAutomations();
      }
    }
  });
  server.once('listening', () => {
    const addr = server.address();
    if (typeof addr === 'object' && addr && addr.port) {
      listeningApiUrl = `http://127.0.0.1:${addr.port}`;
    }
    startRoutineChecklist?.();
    void relay.start();
    // Boot already ran the retention sweep (src/index.ts), so the guard's first pass follows it.
    // A trial copy runs no background deletion sweep and never arms the automation scheduler.
    if (!trialMode() && diskGuard) {
      const guard = diskGuard;
      diskGuard.start();
      // A task about to be refused for low disk reclaims through the guard first (disk-space.ts).
      offLowDiskReclaimer = setLowDiskReclaimer((path, target) => guard.reclaimFor(path, target), () => guard.autoReclaimEnabled());
    }
    void listProjects().then((projects) => {
      if (shutdownPromise) return;
      // Spec 2026-10-31-managers: arms for a manager that exists, and only behind the flag.
      if (resolveCapabilities(process.env, deps.bindHost).managers) managerEngine?.start();
      const all = projects.some((project) => project.root === deps.repoRoot)
        ? projects : [{ id: deps.bootProjectId ?? 'default', root: deps.repoRoot, status: 'ok' as const }, ...projects];
      coordinator.start(all);
      if (trialMode()) return;
      const sweptPrepareScratch = Promise.all(all.flatMap(project => {
        const dataDir = project.root === deps.repoRoot ? bootAutomationStore.dataDir : join(project.root, '.ai/cezar');
        return [sweepPrepareWorktrees(project.root, dataDir), sweepPreparePreviews(dataDir)];
      }));
      // #801: with automations off there is nothing to warm — no remote to resolve, no receipts
      // to reconcile, and above all no scheduler to start. The skills-update coordinator above is
      // a separate feature and starts either way.
      if (!automationsEnabled()) return;
      void sweptPrepareScratch.then(() => Promise.all(all.map(async (project) => {
        await registerAutomationProject(project.id, project.root);
        const automationStore = automationCoordinator.store(project.id, project.root);
        const runStore = project.id === (deps.bootProjectId ?? 'default')
          ? deps.store
          : sharedContexts.peek(project.id)?.store;
        if (automationStore && runStore) {
          // Unopened projects are read from disk: a reserved item receipt is never mistaken for seen.
          reconcileAutomationReceipts(automationStore, runStore, { projectId: project.id, itemRuns: (id) => {
            const open = (id === (deps.bootProjectId ?? 'default') ? deps.store : sharedContexts.peek(id)?.store)?.listPersistedRuns();
            if (open) return open;
            const root = all.find((entry) => entry.id === id)?.root;
            return root ? listPersistedRunsIn(join(root, '.ai/cezar')) : undefined;
          } });
        }
        if (automationStore) rebaselineIdleAutomations(automationStore, (automationId, revision) => workspaceEvents.emit('automation-change', { project: project.id, automationId, revision }));
      }))).then(() => { if (!shutdownPromise) automationScheduler.start(); }).catch(() => undefined);
    }).catch(() => undefined);
  });
  server.once('close', () => { void prepareLifecycle.shutdown(); for (const cleanup of appCleanups) cleanup(); unsubscribe(); coordinator.stop(); automationScheduler.stop(); diskGuard?.stop(); offLowDiskReclaimer?.(); });
  socketHub.attach(server, (req) => verifyWsUpgrade(req, deps.bindHost));
  return Object.assign(server, {
    shutdownLifecycle(): Promise<void> {
      if (shutdownPromise) return shutdownPromise;
      // Stop HTTP admission and automatic task sources before draining detached scripts.
      server.close();
      coordinator.stop();
      automationScheduler.stop();
      diskGuard?.stop();
      offLowDiskReclaimer?.();
      shutdownPromise = (async () => {
        const results = await Promise.allSettled([prepareLifecycle.shutdown(), managerEngine?.shutdown(), deps.manager.lifecycle.shutdown(), sharedContexts.shutdownAll()]);
        deps.manager.dispose();
        deps.store.flush({throwOnError: true});
        const failure = results.find(result => result.status === 'rejected');
        if (failure?.status === 'rejected') throw failure.reason;
      })();
      return shutdownPromise;
    },
  });
}

/**
 * The WebSocket twin of the `/api/*` request-origin guard (#426), applied
 * before the `/api/v1/ws` handshake. WebSocket is NOT subject to CORS — any web
 * page may open `ws://127.0.0.1:<port>/api/v1/ws` and, unlike a forced HTTP GET,
 * would get to READ what comes back — so this guard is load-bearing:
 *
 *   1. Host allowlist (local mode): a non-loopback Host is a DNS-rebound
 *      request; kill it before the handshake. Same anchored
 *      `isLoopbackHostHeader` rules as the HTTP guard.
 *   2. Origin check: browsers always attach `Origin` to a WS handshake. A
 *      same-authority Origin is the cockpit itself. A LOOPBACK origin with a
 *      loopback Host is also admitted — that is the `npm run dev` Vite proxy
 *      (`changeOrigin` rewrites Host, the browser's `localhost:5173` Origin
 *      survives). Unlike the HTTP write guard we cannot REQUIRE `Sec-Fetch-Site`
 *      here — Safari sends no `Sec-Fetch-*` at all and requiring it would lock
 *      the dev proxy out of it — but we do honor it when it is there: Chromium
 *      does send it on a WS handshake, and page JS cannot forge it (forbidden
 *      header name), so a cross-port attacker page announcing `same-site` is
 *      rejected on the browser that ships it while Safari/Firefox still fall
 *      back to the loopback rule. Best available, not fail-open.
 *      No Origin at all is a non-browser client — same stance as the HTTP guard.
 *
 * The loopback-origin fallback still admits, on a browser that sends no
 * `Sec-Fetch-Site`, a page served from ANOTHER loopback port. That is no longer
 * a caveat the caller must remember: the verdict carries a `trusted` flag, and
 * the hub only lets an UNtrusted connection subscribe to topics a publisher
 * marked `loopbackReadable`. `health` is flagged so (the CORS-open discovery
 * payload, #431); every other topic stays trusted-only by default, so a topic
 * carrying run or repo content is mechanically unreachable from a foreign local
 * page without any per-topic vigilance. A connection is `trusted` when it is
 * provably the cockpit itself: a same-authority Origin, a no-Origin native
 * client, or a dev proxy the browser vouches for via `Sec-Fetch-Site`.
 */
export function verifyWsUpgrade(req: IncomingMessage, bindHost?: string): WsUpgradeVerdict {
  const host = req.headers.host;
  const hostName = hostnameOfHost(host);
  const hosted = !resolveCapabilities(process.env, bindHost).localHandoff;
  if (!hosted && !isLoopbackHostHeader(hostName)) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return { trusted: true }; // non-browser client — no Origin to spoof
  // Scheme-checked, like the HTTP guard's comparison: `authorityOfOrigin` is
  // null for anything that is not an http(s) URL, so the opaque `"null"` origin
  // of a sandboxed iframe AND a `ftp://127.0.0.1`-shaped one both stay out
  // rather than reaching the loopback test below on hostname alone.
  const originAuthority = authorityOfOrigin(origin);
  const originHost = hostnameOfOrigin(origin);
  if (originAuthority === null || !originHost) return false;
  if (originAuthority === authorityOfHost(host)) return { trusted: true }; // the cockpit itself
  // The dev-proxy fallback. An explicit `cross-site`/`same-site` is an attacker
  // page on another local port and is refused even though both ends are
  // loopback; anything else needs loopback on both ends to get in at all.
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite !== undefined && fetchSite !== 'same-origin') return false;
  if (!isLoopbackHostHeader(originHost) || !isLoopbackHostHeader(hostName)) return false;
  // Loopback on both ends, admitted. If the browser vouches it is same-origin
  // (`Sec-Fetch-Site: same-origin`, unforgeable by page JS), this is the dev
  // proxy on Chromium → trust it. An ABSENT header is a browser that ships no
  // metadata (Safari/Firefox), where the dev proxy and a foreign local page are
  // indistinguishable: admit as UNTRUSTED so only `loopbackReadable` topics show.
  return { trusted: fetchSite === 'same-origin' };
}

/** The bare hostname of a `Host` header — see `normalizeHostname`. `''` when the
 *  header is absent, which no allowlist matches. */
function hostnameOfHost(host: string | undefined): string {
  return host ? normalizeHostname(host) : '';
}

/** The `hostname:port` authority of a `Host` header, e.g. `127.0.0.1:4321`.
 *
 *  The port is kept verbatim and is `''` when the header omits it — which is
 *  exactly when a browser also omits it from `Origin` (both drop the scheme's
 *  default port). That symmetry is what lets us compare the two without knowing
 *  our own scheme, which we cannot know behind a TLS-terminating proxy. */
function authorityOfHost(host: string | undefined): string {
  if (!host) return '';
  const port = host.match(/^\[[^\]]*\]:(\d+)$/)?.[1] ?? host.match(/^[^:]*:(\d+)$/)?.[1] ?? '';
  return `${normalizeHostname(host)}:${port}`;
}

/** The `hostname:port` authority of an `Origin` header, or `null` when it is not
 *  a parseable http(s) URL (the opaque `"null"` origin of a sandboxed iframe, a
 *  `file://` page). `URL.port` is `''` for a scheme's default port, matching
 *  `authorityOfHost`. */
function authorityOfOrigin(origin: string): string | null {
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${normalizeHostname(u.hostname)}:${u.port}`;
  } catch {
    return null;
  }
}

/** The hostname of an `Origin` header, or `null` when it is not a parseable URL
 *  (e.g. the opaque `"null"` origin of a sandboxed iframe). Normalized through
 *  the same path as `hostnameOfHost` so the two compare equal for IPv6 and for
 *  trailing-dot FQDNs. */
function hostnameOfOrigin(origin: string): string | null {
  try {
    return normalizeHostname(new URL(origin).hostname);
  } catch {
    return null;
  }
}

function resolveWebDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // here = <pkg>/dist/server (built) or <pkg>/src/server (tsx dev).
  return join(here, '..', '..', 'web');
}

/**
 * The session id shape every backend actually mints: UUIDs (claude/codex) and
 * the CLIs' own slug-ish ids. No character here is special to bash, AppleScript
 * OR cmd.exe, and a leading `-` is refused so the id can never be read as an
 * option by the CLI it is passed to (same dash-guard as `isSafeGitRef`, #431).
 * Bounded, like every other input that reaches a spawned process.
 */
const SAFE_SESSION_ID = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,199}$/;

/** True for session ids safe to splice into the take-over command (see above). */
export function isSafeSessionId(sessionId: string): boolean {
  return SAFE_SESSION_ID.test(sessionId);
}

/** Only plain executable paths can cross both bash and cmd.exe safely. Refuse shell
 * operators, expansions, controls and a trailing backslash (which can escape the closing
 * quote). Paths with spaces remain supported, including Windows install directories. */
export function quoteResumeBin(bin: string): string | null {
  if (!bin.trim() || !/^[a-zA-Z0-9_./:\\ -]+$/.test(bin) || bin.endsWith('\\')) return null;
  return /[\s\\]/.test(bin) ? `"${bin}"` : bin;
}

/**
 * The CLI command that reopens a run's session for interactive take-over, per
 * backend. Legacy/undefined records default to Claude. Returns null when the id
 * is not a shape we recognise, or when a runner's overridable binary cannot be
 * embedded safely (see {@link quoteResumeBin}) — callers degrade (no take-over)
 * rather than splice either one into a shell.
 *
 * Validate, don't quote (#431): the session id is the only variable spliced
 * into the command string, and `openInTerminal` runs that string through bash
 * on darwin/linux but through `cmd /K` on win32. cmd.exe does not treat `'` as
 * a quote character, so POSIX-quoting the id handed Windows users a literal
 * `claude --resume '9f8e…'` and Claude answered "no conversation found".
 * Constraining the charset to one with no metacharacter in ANY of those shells
 * needs no quoting at all and fails closed on an unexpected id — a stronger
 * guarantee than escaping, and platform-independent. Ids are UUID/CLI-minted
 * today; this keeps a future source safe.
 */
/** One resume recipe per runner — a runner without one is a type error here, not a silent `null`. */
const RESUME_COMMANDS: Record<RunnerId, (sessionId: string) => string | null> = {
  claude: (sessionId) => `claude --resume ${sessionId}`,
  codex: (sessionId) => `codex resume ${sessionId}`,
  opencode: (sessionId) => `opencode --session ${sessionId}`,
  cursor: (sessionId) => {
    const bin = quoteResumeBin(resolveCursorAgentBin());
    return bin === null ? null : `${bin} --resume ${sessionId}`;
  },
  antigravity: (sessionId) => {
    const bin = quoteResumeBin(resolveAntigravityBin());
    return bin === null ? null : `${bin} --conversation ${sessionId}`;
  },
  pi: (sessionId) => `pi --session ${sessionId}`,
  // Verified live (`junie --help`, 26.9.22): `--resume` alone reopens the LAST session;
  // the target session is named by the separate `--session-id=<id>` flag, not a positional
  // argument (junie's positional slot is `[<task>]`) — `junie --resume ${sessionId}` would
  // silently resume the wrong session and read the id as a task prompt instead.
  junie: (sessionId) => `junie --resume --session-id=${sessionId}`,
  // `--resume <id>` takes a session id, a task id or an id prefix (`copilot --help`, 1.0.88).
  copilot: (sessionId) => `copilot --resume ${sessionId}`,
  // The RPC session id is omp's own session id, which `--resume` accepts
  // (`omp --mode rpc --resume <id>` spawns the same process resumed).
  omp: (sessionId) => `omp --resume ${sessionId}`,
  // The ACP session id is the id of Gemini's own chat recording, which `--resume` accepts.
  gemini: (sessionId) => `gemini --resume ${sessionId}`,
  // `-S, --session [id]` resumes that session; bare `--session` opens a picker (`kimi --help`, 2.3.2).
  kimi: (sessionId) => `kimi --session ${sessionId}`,
};

export function resumeCommand(runner: string | undefined, sessionId: string): string | null {
  if (!isSafeSessionId(sessionId)) return null;
  // A record from before runners existed, or the legacy spelling, is a Claude session.
  const id = runner === undefined || runner === 'claude-cli' ? 'claude' : runner;
  // A runner id this version does not know (a downgraded record) has no recipe here.
  if (!(RUNNER_IDS as readonly string[]).includes(id)) return null;
  return RESUME_COMMANDS[id as RunnerId](sessionId);
}
