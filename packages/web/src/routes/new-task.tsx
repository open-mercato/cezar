import { previewSettingsKey, StartTimePopover, useStartTimePicker, type StartChoice } from '@/components/start-time-picker'
import { ApiError, createDeferredStart } from '@/api/client'
import { deferredCreateInputSchema } from '@open-mercato/cezar-api-client'
import { RUN_TAGS_MAX, type RunTag } from '@open-mercato/cezar-api-client'
import { markScheduledTasks } from '@/lib/scheduled-tasks-gate'
import { automationsQueryKey } from './automations/use-automations'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  CheckIcon,
  Clock3Icon,
  FileTextIcon,
  FlaskConicalIcon,
  FolderOpenIcon,
  GitCommitHorizontalIcon,
  SparklesIcon,
  SquareIcon,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { Link as GlobalLink, useParams, useSearchParams } from 'react-router'

import { Link, useNavigate } from '@/lib/project-router'

import { createRun, getLaunchKey, putConfig, putUiState } from '@/api/client'
import { useProjectScope } from '@/api/project-scope-context'
import { hasAccountChoice, isHeldApiKeyState, signedOutAccountMessage, useAgentAccounts, useSelectedAccountCheck } from '@/api/agent-accounts'
import {
  queryKeys,
  useAgentFallbackPolicy,
  useConfig,
  useHealth,
  useProviderStatus,
  useProjects,
  useRepo,
  useModelRefreshAction,
  useRunnerModels,
  useSkills,
  useUiState,
  useWorkspaceConfig,
  useWorkspaceUiState,
  useWorkflows,
} from '@/api/queries'
import {
  DEFAULT_AGENT_ACCOUNT_ID,
  type AttachmentEntry,
  type DispatchIntent,
  type DeferredCreateInput,
  type ProjectListEntry,
  type RepoResponse,
  type Runner,
} from '@open-mercato/cezar-api-client'
import { TwinkleBackdrop } from '@/components/centered-state'
import { Composer, type ComposerHandle } from '@/components/composer/composer'
import type { ComposerOptionRow } from '@/components/composer/composer-options'
import { ComposerTips } from '@/components/composer-tips'
import { DispatchToggle } from '@/components/dispatch-toggle'
import { ghostChip, useOnboardingWrite } from '@/components/onboarding-kit'
import { PickerPill, RunnerPill, chevron, chipClass, engineLeftClass, engineRightClass, modelPillClass } from '@/components/picker-pill'
import { PromptTemplateMenu } from '@/components/prompt-template-menu'
import { ReasoningEffortPill, reasoningEffortOffered } from '@/components/reasoning-effort-pill'
import { AddTagButton, TaskTagChip, TaskTagPicker, type TagRowState } from '@/components/task-tag-picker'
import { useActiveProjectId, useTaskTags } from '@/api/task-tags'
import { applyTagDelta, resolveRunTags } from '@/lib/task-tags'
import { SourcePill } from '@/components/source-pill'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { toast } from '@/components/ui/toaster'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  autoApplyText,
  availablePromptTemplates,
  normalizePromptTemplates,
  resolveAutoApply,
} from '@/lib/prompt-templates'
import { markTipSeen } from '@/lib/composer-tips'
import {
  bumpSkillUsage,
  orderSkillsByUsage,
} from '@/lib/skills'
import { cn } from '@/lib/utils'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'
import { RUNNER_ORDER, usableRunners } from '@/lib/provider-status'

import {
  bookmarkletRunBody,
  deepLinkToast,
  unknownSkillPrefillText,
  type DeepLinkNotice,
} from './new-task-autostart'
import {
  clearStartedDraft,
  harnessSetupPatch,
  autoLandsUnreviewed,
  composerOptionsSummary,
  composerRunModeNote,
  explicitWorktreeFor,
  handOffComposition,
  readAttachments,
  readDraft,
  resetDraftOptions,
  resolveComposerRunMode,
  type ComposerRunModeInput,
  writeAttachments,
  writeDraft,
  type NewTaskDraft,
} from './new-task-draft'
import {
  RUNNERS,
  buildCreateRunBody,
  HARNESS_SETUP_SKILL,
  runsInPlace,
  harnessWorkflowName,
  modelsForRunner,
  modelCatalogStatus,
  pushRecentSource,
  reasoningEffortsForModel,
  resolveReasoningEffort,
  resolveModel,
  resolveRunner,
  looksLikeQuestion,
  projectDefaultSource,
  resolveSource,
  startedRunPath,
  withoutHarnessWorkflows,
  type TaskSource,
} from './new-task-form'
import { parseNewTaskParams } from './new-task-params'
import type { MultiModelController } from './new-task-multi'
import { trackMessageSent, trackTaskScheduled } from '@/lib/telemetry'

// Keep recovery across route changes and reloads in this tab. Storage can be unavailable;
// the memory copy still protects navigation within the running cockpit.
const pendingSchedules = new Map<string, DeferredCreateInput>()
function scheduleRecoveryKey(projectId: string | null) {
  return `cez-pending-schedule:${projectId ?? 'default'}`
}
function readScheduleRecovery(key: string): DeferredCreateInput | null {
  const cached = pendingSchedules.get(key)
  if (cached) return cached
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    // Validate without replacing the wire body with schema defaults/transforms.
    if (deferredCreateInputSchema.safeParse(stored).success) return stored as DeferredCreateInput
  } catch { /* storage unavailable */ }
  return null
}
function saveScheduleRecovery(key: string, request: DeferredCreateInput | null) {
  if (request) pendingSchedules.set(key, request)
  else pendingSchedules.delete(key)
  try {
    if (request) sessionStorage.setItem(key, JSON.stringify(request))
    else sessionStorage.removeItem(key)
  } catch { /* memory still retains the frozen request */ }
}

/** The last segment of a repo path — the project's name when the registry has not answered. */
function basename(path: string | undefined): string | undefined {
  const last = path?.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  return last || undefined
}

/** Multi-model is opt-in and off by default. Its state, picker helpers and dialogs stay out of
 * the New Task route's eager graph until the user opens that tab. */
const MultiModelSurface = lazy(() =>
  import('./new-task-multi').then((module) => ({ default: module.MultiModelSurface })),
)

/** Main's plain composer frame unless the Multi-model tab strip is on. `relative`:
 *  the composer tips place their halo over a pill by measuring against this box. */
function ComposerFrame({
  rootRef,
  tabs,
  value,
  onValueChange,
  children,
}: {
  rootRef: Ref<HTMLDivElement>
  tabs: boolean
  value: string
  onValueChange: (value: string) => void
  children: ReactNode
}) {
  if (!tabs) return <div ref={rootRef} className="relative w-full max-w-[720px]">{children}</div>
  return (
    <Tabs ref={rootRef} value={value} onValueChange={onValueChange} className="relative w-full max-w-[720px] gap-0">
      {children}
    </Tabs>
  )
}

function ComposerPanel({
  tabs,
  value,
  id,
  labelledBy,
  children,
}: {
  tabs: boolean
  value: string
  id: string
  labelledBy: string
  children: ReactNode
}) {
  if (!tabs) return <>{children}</>
  return (
    <TabsContent value={value} id={id} role="tabpanel" aria-labelledby={labelledBy} tabIndex={0}>
      {children}
    </TabsContent>
  )
}

function HarnessPanelLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      data-slot="harness-panel-loading"
      className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground"
    >
      Loading multi-model controls…
    </div>
  )
}

/**
 * `/new` — the full-screen new-task hero (spec §"New task (full-screen, #386)"), in the
 * onboarding grammar since spec 2026-10-26-first-run-onboarding § Composer: a large light title
 * on a plain surface, the composer card asking ONE question (design Proposal 5): the prompt,
 * then one row of three value pills — where it runs, what runs, who runs it — and everything
 * else behind "Options ⌄", remembered per project; the suggestion chips of the welcome page
 * underneath, and one or two composer tips per visit.
 * This route also owns the saved-bookmarklet contract (spec 011, BACKWARD_COMPATIBILITY.md):
 * a full document load of `/new?skill=&ref=&auto=1&key=` auto-starts a run unattended when the
 * key matches `GET /api/launch-key`, and only prefills otherwise — `handleDeepLink()` in
 * web/app.js, verbatim (see new-task-autostart.ts for the verified semantics).
 */
export function NewTaskRoute() {
  const composerTabsId = useId()
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  // The composer's project (multi-project spec, step 3.4). TWO ids, deliberately:
  //  - `urlProjectId` is what the URL names — always a real project, boot included. It is the
  //    pill's selected value and what a swap navigates away from.
  //  - `scope.projectId` is the API/cache scope, which is NULL for the boot project (the
  //    step-3.1 invariant). It keys the draft, so the boot project keeps the bare legacy
  //    storage key and a draft typed before this upgrade survives it.
  // Both are absent when this route renders outside a `/p/:projectId` prefix (a component
  // test), and everything below degrades to exactly the single-project behavior.
  const { projectId: urlProjectId } = useParams()
  const draftProjectId = useProjectScope().projectId
  const activeProjectId = useActiveProjectId()
  const projects = useProjects()

  // The deep-link params, captured ONCE: the mount effect below strips them from the URL
  // (legacy's `history.replaceState` — the launch key must not survive in history or survive
  // a reload to re-trigger), so live search params would vanish under us.
  const [deepLink] = useState(() => parseNewTaskParams(search))
  const [requestedRunner] = useState(() => RUNNERS.find((entry) => entry.id === search.get('runner'))?.id)

  const health = useHealth()
  const workflows = useWorkflows()
  const skills = useSkills()
  const repo = useRepo()
  const uiState = useUiState()
  // Composer tips (spec 2026-10-26-first-run-onboarding § Composer tips) remember what was
  // shown in the workspace ui-state — one person learns the composer once, for every project.
  const workspaceUiState = useWorkspaceUiState()
  const writeOnboarding = useOnboardingWrite()
  const tipsRoot = useRef<HTMLDivElement>(null)
  // Settings → Agents runner/model policy for this project. `/api/health` is boot-bound and
  // cannot answer these per-project defaults when another project is active (#699).
  const config = useConfig()
  const workspaceConfig = useWorkspaceConfig()

  // The draft survives navigation (module store); explicit deep-link params beat it — a
  // pasted `/new?skill=&ref=` link states intent, a leftover draft only remembers it.
  const [draft, setDraft] = useState<NewTaskDraft>(() => {
    const stored = readDraft(draftProjectId)
    return {
      ...stored,
      ...(deepLink.skill === HARNESS_SETUP_SKILL ? harnessSetupPatch(stored, deepLink.ref || undefined) : {}),
      ...(requestedRunner ? { runner: requestedRunner, agentProfile: null, model: null, reasoningEffort: null } : {}),
      ...(deepLink.ref !== '' ? { text: deepLink.ref } : {}),
      ...(deepLink.skill !== ''
        ? { source: { source: 'skill', ref: deepLink.skill } as TaskSource }
        : {}),
      // A prefill names an ordinary task (Settings → Harness, Inbox, bookmarklet); a Multi-model
      // tab left over from the last run must not turn it into a harness run.
      ...(deepLink.ref !== '' || deepLink.skill !== '' || deepLink.todo !== ''
        ? { composerMode: 'task' as const }
        : {}),
    }
  })
  useEffect(() => {
    writeDraft(draft, draftProjectId)
  }, [draft, draftProjectId])
  const update = (patch: Partial<NewTaskDraft>) =>
    setDraft((current) => ({ ...current, ...patch }))

  // The composer's attachments, controlled from here (#1018). `/new` used to leave them to the
  // composer's own uncontrolled state, which meant a pasted screenshot lived only as long as the
  // component — and swapping the project pill REMOUNTS this route (`NewTaskProjectRoute` keys on
  // the id), so the picture vanished with the prompt. The store behind this is in-memory and
  // per-project: multi-MB base64 still has no business in localStorage, but surviving a scope
  // swap costs nothing.
  const [images, setImages] = useState(() => readAttachments(draftProjectId))
  useEffect(() => {
    writeAttachments(images, draftProjectId)
  }, [images, draftProjectId])

  // ---- effective picker values (rules in new-task-form.ts, mirrored from legacy) -----------
  const recentSources = uiState.data?.recentSources
  // Memoized so the picker gets a STABLE array identity across renders that don't actually
  // change the catalog or the usage stats (#408 — a raw `orderSkillsByUsage(...)` call here
  // would create a new array on EVERY render, including ones unrelated to skills/usage).
  const skillsData = skills.data
  const skillUsage = uiState.data?.skillUsage
  const skillList = useMemo(
    () => orderSkillsByUsage(skillsData ?? [], skillUsage),
    [skillsData, skillUsage],
  )
  const workflowList = workflows.data?.workflows ?? []
  // The registry the project pill offers. Empty while it loads or when it errors — the pill
  // simply does not render, which is the honest state: there is no second project to offer.
  const projectList = projects.data?.projects ?? []
  /**
   * A URL project id → the id the draft and attachment stores are keyed by.
   *
   * The boot project mounts UNSCOPED (the step-3.1 invariant), so its key is `null` — the same
   * rule `ProjectScopeRoute` applies on the way in. Resolved from the same `bootProject` field
   * both sides read, so the hand-off below cannot write the departing composition under a key
   * the arriving mount will not look at.
   */
  const scopeKeyOf = (id: string): string | null =>
    projects.data?.bootProject === id ? null : id
  // A catalog fetch that FAILED is settled, not loading: waiting on `data` alone left a remote
  // cockpit whose /skills or /workflows request errored saying "Still loading" forever (31eda062).
  const catalogFailed =
    (skills.isError && skills.data === undefined) || (workflows.isError && workflows.data === undefined)
  const sourcesReady = !skills.isPending && !workflows.isPending && !uiState.isPending
  const taskWorkflows = withoutHarnessWorkflows(workflowList)
  // The draft's pick alone — a fresh `/new` selects nothing. Keep harness workflows available
  // only to the Multi-model surface while ordinary Task composition resolves against its
  // filtered catalog.
  const rawSource = resolveSource(draft.source, skillList, workflowList)

  // ---- cez-harness / Multi-model tab (role-based, user feedback 2026-07-24) -----------------
  // Instance flag (off by default): with `multiModel` unset or false the Multi-model tab is not
  // offered and a persisted 'multi' draft falls back to the Task surface instead of stranding.
  const multiModelEnabled = config.data?.multiModel === true
  const composerMode: 'task' | 'multi' = !multiModelEnabled
    ? 'task'
    : draft.composerMode ?? (harnessWorkflowName(rawSource, workflows.data?.workflows) !== null ? 'multi' : 'task')
  // The draft's pick alone — a fresh `/new` selects nothing (see `resolveSource` for what the
  // persisted `lastTask` preselection was load-bearing for, and why it is gone).
  // Trunk-based projects (spec 2026-10-20-trunk-based-projects): an in-place project offers
  // the Ask chip, a trunk-based project asks on its own when the message is a question, and nothing
  // picked falls back to the project's default (or Ask) skill.
  const inPlaceByDefault = config.data?.taskWorkspace === 'in-place'
  const askOffered = repo.data?.info != null && (inPlaceByDefault || config.data?.profile === 'trunk')
  const askWanted =
    composerMode !== 'multi' &&
    askOffered &&
    draft.variants <= 1 &&
    draft.dispatch === null &&
    (draft.readOnly ?? (config.data?.profile === 'trunk' && looksLikeQuestion(draft.text)))
  // Without a catalog the draft's pick cannot be checked here — send it and let the server judge,
  // rather than silently swapping the user's skill for quick-task.
  const source =
    (catalogFailed
      ? (harnessWorkflowName(draft.source) ? null : draft.source)
      : resolveSource(draft.source, skillList, taskWorkflows)) ??
    projectDefaultSource(config.data, askWanted, catalogFailed ? null : skillList)
  const selectedSkill = source?.source === 'skill'
    ? skillList.find((skill) => skill.name === source.ref)
    : undefined

  // ---- prompt templates (#413 follow-up) ----------------------------------------------------
  // The same list the GitHub hand-over and Inbox composers read. Two ways in here: the footer's
  // icon trigger inserts one by hand at the caret, and a skill whose templates are assigned to it
  // applies them on selection — but only into a box the user has not typed in (`resolveAutoApply`).
  const composerRef = useRef<ComposerHandle>(null)
  const templates = useMemo(
    () =>
      availablePromptTemplates(
        normalizePromptTemplates(uiState.data?.promptTemplates),
        health.data?.capabilities,
      ),
    [uiState.data?.promptTemplates, health.data?.capabilities],
  )
  const autoText = autoApplyText(templates, source?.source === 'skill' ? [source.ref] : [])
  const draftTextRef = useRef(draft.text)
  draftTextRef.current = draft.text
  const autoAppliedRef = useRef('')
  useEffect(() => {
    // Wait for the pickers' data: before it lands `source` is still a provisional guess, and
    // auto-applying against it would flash text in for a skill the user may not end up on.
    if (!sourcesReady) return
    const resolved = resolveAutoApply(draftTextRef.current, autoAppliedRef.current, autoText)
    autoAppliedRef.current = resolved.applied
    if (resolved.text !== draftTextRef.current) update({ text: resolved.text })
    // `autoText` is a derived STRING — this fires when the assigned set changes, not every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoText, sourcesReady])

  const providers = useProviderStatus()
  const composerProjectId = urlProjectId ?? activeProjectId ?? 'default'
  const projectRoot = projectList.find((project) => project.id === composerProjectId)?.root
    ?? (draftProjectId === null && health.data?.capabilities.localHandoff ? health.data.repoRoot : undefined)
  const { accounts, profiles, profilesVisible, hostPaths, repoAccount } = useAgentAccounts(projectRoot)
  const usable = usableRunners(providers.data)
  const defaultRunner = config.data?.defaultRunner
  const preferredRunner = defaultRunner ?? 'claude'
  const agentProfile = draft.agentProfile
  // An explicit account pins its runner through status refreshes and deletion. Older drafts
  // made from Options may have saved only the account id.
  const pinnedRunner = agentProfile === null ? null : draft.runner
    ?? profiles.find((profile) => !profile.isDefault && profile.id === agentProfile)?.provider
    ?? preferredRunner
  // Include alternate connected accounts in the picker even if this runner's discovered login
  // is signed out. The submit check below judges only the row that will actually run.
  const runners = RUNNER_ORDER.filter((id) => usable.includes(id) ||
    (providers.data?.providers.some((row) => row.provider === id && row.enabled && row.status !== 'not-installed')
      && profiles.some((profile) => profile.provider === id && (profile.apiKey?.state === 'connected'
        || (repoAccount?.[id] === profile.id && isHeldApiKeyState(profile.apiKey?.state))))))
  const runner = pinnedRunner ?? (runners.length > 0 ? resolveRunner(draft.runner, runners, preferredRunner) : null)
  const displayRunner = runner ?? preferredRunner
  const providersReady = providers.isSuccess && runner !== null
  const selectedAccount = agentProfile ?? repoAccount?.[displayRunner] ?? DEFAULT_AGENT_ACCOUNT_ID
  const endpointModels = profiles.find((profile) => profile.provider === displayRunner && profile.id === selectedAccount)?.endpointModels
  const catalog = useRunnerModels(displayRunner, endpointModels === undefined)
  const refreshModels = useModelRefreshAction(displayRunner)
  const runnerCatalog = endpointModels === undefined ? catalog.data : undefined
  const modelsLocked = config.data?.modelsLocked === true
  const projectModels = config.data?.defaultModels
  const models = runner === null
    ? []
    : endpointModels === undefined
      ? modelsForRunner(runner, runnerCatalog, [draft.model, projectModels?.[runner]])
      : [{ id: '', label: 'auto', desc: '' }, ...[...new Set(endpointModels)].map((id) => ({ id, label: id, desc: '' }))]
  let model = ''
  if (runner !== null) {
    if (endpointModels === undefined) {
      model = resolveModel(modelsLocked ? null : draft.model, runner, projectModels, runnerCatalog)
    } else if (!modelsLocked) {
      const configured = projectModels?.[runner]
      if (draft.model === '' || (draft.model !== null && endpointModels.includes(draft.model))) model = draft.model
      else if (configured && endpointModels.includes(configured)) model = configured
      else if (endpointModels.length === 1) model = endpointModels[0] ?? ''
    }
  }
  const reasoningEffort = runner === null
    ? ''
    : resolveReasoningEffort(draft.reasoningEffort, runner, model, runnerCatalog)
  const reasoningEfforts = runner === null
    ? []
    : reasoningEffortsForModel(runner, model, runnerCatalog)
  const selectedChoice = accounts.find((choice) => choice.provider === displayRunner && choice.id === selectedAccount)
  const unavailablePick = agentProfile !== null && agentProfile !== DEFAULT_AGENT_ACCOUNT_ID && profilesVisible && !selectedChoice
  const accountChoices = unavailablePick
    ? [...accounts, { provider: displayRunner, id: agentProfile, label: agentProfile, configDir: '' }]
    : accounts
  const accountCheck = useSelectedAccountCheck(displayRunner, selectedAccount)
  const selectedProvider = providers.data?.providers.find((row) => row.provider === displayRunner)
  const [startChoice, setStartChoice] = useState<StartChoice | null>(null)
  const fallbackProjectId = accountCheck.held && agentProfile === null && startChoice === null && profilesVisible && hostPaths
    ? composerProjectId
    : null
  const fallback = useAgentFallbackPolicy(fallbackProjectId)
  const policy = fallbackProjectId === null ? undefined : fallback.data
  const fallbackLoading = fallbackProjectId !== null && fallback.isPending
  // Only rule out a backup when the policy definitively does. The server checks its candidates'
  // eligibility and owns admission when the policy cannot be read, including on paired phones.
  let fallbackBlock: string | null = null
  if (policy && !policy.enabled) {
    fallbackBlock = 'Automatic fallback is off.'
  } else if (policy && !policy.candidates.some((candidate) => candidate.provider !== displayRunner || candidate.profileId !== selectedAccount)) {
    fallbackBlock = 'No backup account is configured.'
  }
  const heldBlock = accountCheck.held && (agentProfile !== null || startChoice !== null || fallbackBlock)
    ? [accountCheck.held, fallbackBlock, 'Choose another account or check this account in Settings.'].filter(Boolean).join(' ')
    : null
  let unavailableAccount: string | null = null
  if (unavailablePick) {
    unavailableAccount = `${PROVIDER_LABELS[displayRunner]} account "${agentProfile.replace(/"/g, '')}" is unavailable. Choose another account for this task.`
  } else if (pinnedRunner !== null && providers.isSuccess && (!selectedProvider?.enabled || selectedProvider.status === 'not-installed')) {
    unavailableAccount = `${PROVIDER_LABELS[displayRunner]} is unavailable. Check Settings → Agents → Providers, or choose another agent for this task.`
  } else if (providersReady && selectedAccount === DEFAULT_AGENT_ACCOUNT_ID && (agentProfile !== null || hostPaths) && !usable.includes(displayRunner)) {
    unavailableAccount = signedOutAccountMessage(displayRunner, selectedChoice?.label ?? 'Default')
  }
  const accountBlock = unavailableAccount ?? heldBlock ?? (accountCheck.held ? null : accountCheck.blocked)

  // A cold /new load mounts the textarea disabled while provider status is checked. Restore
  // the route's autofocus contract once that check enables the form, but never steal focus if
  // the user already moved elsewhere while it was pending.
  const providersWereReady = useRef(false)
  useEffect(() => {
    const becameReady = providersReady && !providersWereReady.current
    providersWereReady.current = providersReady
    if (becameReady && document.activeElement === document.body) {
      document
        .querySelector<HTMLTextAreaElement>('textarea[aria-label="Describe a task for the agent"]')
        ?.focus()
    }
  }, [providersReady])

  // The Multi-model surface lives in its own lazy chunk; submit reaches it through this ref.
  const multiModel = useRef<MultiModelController | null>(null)
  const [multiSendBlocked, setMultiSendBlocked] = useState<string | undefined>()
  const startHarnessSetup = () => {
    update(harnessSetupPatch(draft))
  }
  const restoreSetupStash = () => {
    if (!draft.setupStash) return
    update({ ...draft.setupStash, setupStash: undefined })
  }

  // Parallel variants need a worktree per variant, hence git (the server 409s without it).
  // Read it from the PROJECT-scoped `/repo` above, never from `/api/health.repo`: health is bound
  // to the boot folder, so booting outside a git repo hid the worktree controls for every
  // registered project (#791) — the same per-project sweep as #700 (forge) and #699 (runner
  // defaults). Loading still assumes git so the controls do not flicker.
  const hasGit = repo.data === undefined || repo.data.info !== null
  const variants = hasGit ? draft.variants : 1

  // Worktree opt-out (#worktree-toggle): any ordinary run in a git repo may use the current
  // checkout. Parallel variants are the one hard constraint because each competing run needs
  // its own tree; a non-git repo already runs in place.
  // The setup task decides its own workspace; a toggle there would only leave a sticky choice behind.
  const worktreeToggleShown = hasGit && !runsInPlace(selectedSkill)

  // Dispatch (spec 2026-09-10-dispatch): this task may fan work out to subtasks. Offered only
  // while the server has it on (`CEZ_DISPATCH=0` hides it — the routes 409 then) and in a git
  // repo: a child forks off the parent's committed branch, so there is nothing to fork without
  // one. A draft toggled on under a server that has since turned it off sends nothing.
  const dispatchAvailable = health.data?.capabilities.dispatch === true && hasGit
  const dispatch: DispatchIntent | null = dispatchAvailable ? draft.dispatch : null
  const dispatchOn = dispatch !== null
  // The hint line under the composer: up for 6 s after every change of the toggle or its
  // settings, and the whole time the settings surface is open.
  const [dispatchHintFlash, setDispatchHintFlash] = useState(false)
  const [dispatchSettingsOpen, setDispatchSettingsOpen] = useState(false)
  const dispatchHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const changeDispatch = (next: DispatchIntent | null) => {
    update({ dispatch: next })
    if (dispatchHintTimer.current !== null) clearTimeout(dispatchHintTimer.current)
    dispatchHintTimer.current = null
    setDispatchHintFlash(next !== null)
    if (next !== null) {
      dispatchHintTimer.current = setTimeout(() => setDispatchHintFlash(false), 6_000)
    }
  }
  useEffect(
    () => () => {
      if (dispatchHintTimer.current !== null) clearTimeout(dispatchHintTimer.current)
    },
    [],
  )

  // Worktree is forced by parallel variants (one tree per competing run) and by dispatch (the
  // server forces it too: subtasks fork off this task's commits).
  const worktreeForced = variants > 1 || dispatchOn

  // Autonomous (#autonomous): the run never pauses for the user. An explicit toggle this session
  // wins; then an interactive skill recommends handing the ball back; otherwise the configured
  // workspace default applies ('source-dependent' → skills default ON, everything else OFF).
  const runModeInput: ComposerRunModeInput = {
    hasGit,
    variants,
    explicitAutonomous: draft.autonomous,
    explicitWorktree: explicitWorktreeFor(draft, config.data?.taskWorkspace),
    interactive: selectedSkill?.interactive,
    configuredAutonomous: autoLandsUnreviewed(
      workspaceConfig.data?.composerDefaults?.autonomous
      ?? workspaceConfig.data?.composerDefaults?.inheritedAutonomous
      ?? 'source-dependent',
      config.data?.landing === 'auto',
    ),
    configuredWorktree: config.data?.taskWorkspace
      ? config.data.taskWorkspace === 'worktree'
      : workspaceConfig.data?.composerDefaults?.worktree
      ?? workspaceConfig.data?.composerDefaults?.inheritedWorktree
      ?? true,
    // Nothing picked runs the plain built-in workflow, and the 'source-dependent' autonomy
    // default keys off exactly that: skills default autonomous, everything else does not.
    source: source?.source ?? 'workflow',
    dispatch: dispatchOn,
  }
  const runMode = resolveComposerRunMode(runModeInput)
  // What the same composer resolves with no explicit choice — the bar the Options summary
  // measures "non-default" against.
  const defaultRunMode = resolveComposerRunMode({
    ...runModeInput,
    variants: 1,
    explicitAutonomous: null,
    explicitWorktree: null,
    dispatch: false,
  })
  const askOn = askWanted && !dispatchOn && variants <= 1
  const setupInPlace = runsInPlace(selectedSkill)
  const worktreeOn = runMode.worktree && !askOn && !setupInPlace
  const autonomousOn = runMode.autonomous

  // Follow-up generation (#444) is offered only while the server has the global inbox on
  // (#471, `CEZ_FOLLOWUPS=1`) — there is no inbox for the follow-ups to land in otherwise, and
  // the server pins the flag to false regardless, so a toggle would be a lie. Hidden, the value
  // is false, matching what the server will do. Health unknown → assume offered, the `hasGit`
  // rule above: the composer must not flicker its controls while health is in flight.
  const followupsToggleShown = health.data === undefined || health.data.capabilities.followups
  // Within an enabled server it stays opt-out: a draft choice wins, then the remembered UI
  // preference; absent state from older installs keeps the historical enabled behavior.
  const generateFollowupsOn = followupsToggleShown
    ? (draft.generateFollowups ?? uiState.data?.lastGenerateFollowups ?? true)
    : false

  // ---- bookmarklet deep-link (spec 011 — legacy handleDeepLink, verbatim) -------------------
  // `auto=1` with a ref arms the unattended start; the composer stays hidden behind a
  // "Starting…" surface until the key check + POST settle (or fail into the prefill path).
  const [autoStarting, setAutoStarting] = useState(() => deepLink.auto && deepLink.ref !== '')
  const [notice, setNotice] = useState<DeepLinkNotice | null>(() =>
    !deepLink.auto && deepLink.ref !== '' ? { kind: 'prefill' } : null,
  )
  const deepLinkUrlCleaned = useRef(false)
  const deepLinkHandled = useRef(false)
  useEffect(() => {
    if (deepLinkUrlCleaned.current) return
    deepLinkUrlCleaned.current = true
    // Legacy cleans the URL FIRST (`history.replaceState({}, '', '/')` — before anything
    // async): the launch key never lingers in the address bar or history, and a reload can
    // never re-trigger the start. Same move here, staying on this route. (The router's own
    // search, not window.location — MemoryRouter under test never touches the window.)
    if (search.toString() !== '') void navigate('/new', { replace: true })
    // mount-only: search is intentionally the initial URL, captured before the replace
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (deepLinkHandled.current) return
    if (!deepLink.auto || deepLink.ref === '') return
    if (providers.isPending || fallbackLoading) return
    if (scheduleRequest.current) {
      deepLinkHandled.current = true
      setAutoStarting(false)
      setNotice({ kind: 'prefill' })
      return
    }
    if (!providersReady || runner === null || (agentProfile === null && (unavailableAccount || heldBlock))) {
      deepLinkHandled.current = true
      // Authentication could not be established: keep the deep-link intent in the disabled
      // composer and let the provider gate explain whether this is an error or missing setup.
      setNotice({ kind: 'prefill' })
      setAutoStarting(false)
      return
    }
    // Provider status often resolves before project config on a cold load. The protected
    // bookmarklet body may omit runner only against that scoped authoritative default, never
    // our display fallback; a failed config read degrades to the prefilled composer.
    if (config.isPending) return
    deepLinkHandled.current = true
    if (defaultRunner === undefined) {
      setNotice({ kind: 'prefill' })
      setAutoStarting(false)
      return
    }
    // A saved bookmarklet has no runner choice of its own: it implicitly targets the
    // project's configured default. `resolveRunner` deliberately falls back to another
    // connected runner for the editable composer, but that fallback must not turn an
    // unattended launch into a task on a different subscription (or hide an unauthorized
    // default behind a successful-looking start). Leave the prompt in the composer so the
    // user can explicitly choose what should run.
    if (runner !== defaultRunner) {
      setNotice({ kind: 'prefill' })
      setAutoStarting(false)
      return
    }
    void (async () => {
      let launchKey = ''
      try {
        launchKey = (await getLaunchKey()).key
      } catch {
        // key endpoint unreachable → the blocked path, exactly like legacy
      }
      if (launchKey !== '' && deepLink.key === launchKey) {
        try {
          const created = await createRun(bookmarkletRunBody(deepLink, runner, defaultRunner))
          trackMessageSent('bookmarklet')
          clearStartedDraft(draftProjectId)
          void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
          void navigate(startedRunPath(created))
          return
        } catch (error) {
          setNotice({
            kind: 'failed',
            message: error instanceof Error ? error.message : String(error),
          })
        }
      } else {
        // Wrong or missing key: a drive-by page guessing the URL gets a form, never a run.
        setNotice({ kind: 'blocked' })
      }
      setAutoStarting(false)
    })()
  }, [agentProfile, config.isPending, defaultRunner, fallbackLoading, heldBlock, providers.isPending, providersReady, runner, unavailableAccount]) // eslint-disable-line react-hooks/exhaustive-deps
  // The prefill toast waits for the pickers' data: whether the skill exists decides the
  // wording, and the unknown-skill case rewrites the draft the way legacy did (intent into
  // the text, quick-task as the source — its planner resolves skills from prose).
  useEffect(() => {
    if (notice === null || !sourcesReady) return
    setNotice(null)
    const unknownSkill =
      deepLink.skill !== '' && !catalogFailed && !skillList.some((s) => s.name === deepLink.skill)
        ? deepLink.skill
        : ''
    if (unknownSkill !== '') {
      // Legacy put the intent into the text and ran quick-task; `null` IS that run now, and
      // needs no catalog lookup to say so.
      update({ text: unknownSkillPrefillText(deepLink.skill, deepLink.ref), source: null })
    }
    const { message, tone } = deepLinkToast(notice, unknownSkill)
    toast(message, { tone })
    // Legacy focused the Run button so a bare Enter submits the reviewed form.
    document
      .querySelector<HTMLButtonElement>(
        '[data-slot="composer"] button[aria-label="Start task"]',
      )
      ?.focus()
  }, [notice, sourcesReady]) // eslint-disable-line react-hooks/exhaustive-deps

  const [scheduleBlocked, setScheduleBlocked] = useState<string>()
  const [scheduleLabel, setScheduleLabel] = useState<{ text: string; title: string }>()
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const recoveryKey = scheduleRecoveryKey(draftProjectId)
  const [scheduleRecovery, setScheduleRecovery] = useState(() => readScheduleRecovery(recoveryKey))
  const scheduleRequest = useRef<DeferredCreateInput | null>(scheduleRecovery)
  const [recovering, setRecovering] = useState(false)
  const [recoveryError, setRecoveryError] = useState<string>()
  const finishSchedule = async (scheduled: Awaited<ReturnType<typeof createDeferredStart>>['scheduled'], preserveDraft: boolean) => {
    saveScheduleRecovery(recoveryKey, null)
    markScheduledTasks()
    if (!preserveDraft) clearStartedDraft(draftProjectId)
    scheduleRequest.current = null
    setScheduleRecovery(null)
    await queryClient.invalidateQueries({ queryKey: automationsQueryKey() })
    if (scheduled.outcome === 'cancelled') toast('The original schedule was already cancelled.')
    navigate(scheduled.outcome === 'launched' && scheduled.runIds[0] ? `/tasks/${scheduled.runIds[0]}` : '/')
  }
  const sendSchedule = async (request: DeferredCreateInput, preserveDraft = false) => {
    const wasAmbiguous = scheduleRequest.current !== null
    scheduleRequest.current = request
    saveScheduleRecovery(recoveryKey, request)
    let result: Awaited<ReturnType<typeof createDeferredStart>>
    try {
      result = await createDeferredStart(request)
    } catch (error) {
      // Only a definite first-attempt rejection releases the frozen intent.
      // A rejected replay cannot rule out an earlier accepted write.
      const rejected = !wasAmbiguous && error instanceof ApiError && (error.status === 400 ||
        (error.status === 409 && (error.message === 'Settings or reset time changed. Check the preview again.' ||
          error.message === 'Automations are off — this cockpit was started with CEZ_AUTOMATIONS=0')))
      if (rejected) {
        saveScheduleRecovery(recoveryKey, null)
        scheduleRequest.current = null
        setScheduleRecovery(null)
        setStartChoice(choice => choice ? { start: choice.start, invalidated: error.message } : choice)
      } else {
        setScheduleRecovery(request)
      }
      throw error
    }
    await finishSchedule(result.scheduled, preserveDraft)
  }
  const recoverSchedule = async () => {
    if (!scheduleRequest.current || recovering) return
    setRecovering(true)
    setRecoveryError(undefined)
    try {
      await sendSchedule(scheduleRequest.current, true)
    } catch (error) {
      setRecoveryError(error instanceof Error ? error.message : String(error))
    } finally {
      setRecovering(false)
    }
  }
  // Task tags (spec 2026-11-23-task-tags § 7.2): real registry entries the moment they are
  // picked or created; held in the draft, sent as `tags`, never a remembered option.
  const draftTags = draft.tags ?? []
  const tagRegistry = useTaskTags()
  const shownTags = resolveRunTags(draftTags, tagRegistry.data)
  const setDraftTags = (next: RunTag[]) => update({ tags: next.length > 0 ? next : undefined })
  const toggleDraftTag = (tag: RunTag, add: boolean) =>
    setDraftTags(add ? applyTagDelta(draftTags, [tag], []) : draftTags.filter((t) => t.id !== tag.id))
  const tagStateOf = (id: string) => (draftTags.some((t) => t.id === id) ? 'checked' : 'empty') as TagRowState
  // Trimmed on both sides: the composer submits the trimmed body, so the preview must match it.
  const taskBody = (text: string, submitted: AttachmentEntry[]) => {
    return buildCreateRunBody({
        task: text.trim(),
        source,
        model,
        reasoningEffort,
        modelsLocked,
        runner: runner ?? defaultRunner ?? 'claude',
        runnerExplicit: draft.runner !== null,
        agentProfile,
        defaultRunner,
        variants,
        images: submitted,
        worktree: worktreeOn,
        newBranch: draft.newBranch,
        branch: draft.branchName,
        autonomous: autonomousOn,
        generateFollowups: generateFollowupsOn,
        // #374: when the Inbox's "Run" sent us here, hand the entry's id back so the server
        // records this run on it and it leaves the inbox — the audit trail the old
        // POST /api/todos/:id/start kept, minus the blind launch. Empty otherwise.
        // Deliberately not gated on generateFollowupsOn (#444): turning off follow-up
        // generation for THIS task must not stop the entry it came from being marked started.
        todoId: deepLink.todo,
        workflows: workflows.data?.workflows,
        dispatch,
        readOnly: askOn,
        inPlaceByDefault,
        tagIds: shownTags.map((tag) => tag.id),
      })
  }
  const schedulingDisabledReason = images.length ? 'Remove attachments to schedule this task.' : deepLink.todo ? 'Tasks linked to a todo can only start now.' : health.data?.capabilities?.automations !== true ? 'Scheduling is disabled on this server.' : undefined
  const previewTask = taskBody(draft.text, images)
  const scheduleReady = !schedulingDisabledReason && !!startChoice?.preview && Date.parse(startChoice.preview.notBefore) > Date.now() && startChoice.settingsKey === previewSettingsKey(previewTask)
  // The start-time machine runs HERE, not inside the Options panel it is picked from: a preview
  // debounce or an expiry timer must keep going while that panel is closed.
  const schedule = useStartTimePicker({
    task: previewTask,
    value: startChoice,
    onChange: setStartChoice,
    disabledReason: schedulingDisabledReason,
    onBlockedChange: setScheduleBlocked,
    onLabelChange: setScheduleLabel,
    open: scheduleOpen,
    onOpenChange: setScheduleOpen,
  })
  const [optionsOpen, setOptionsOpen] = useState(false)
  const openSchedule = () => {
    setOptionsOpen(true)
    setScheduleOpen(true)
  }
  const submit = async (text: string, submitted: AttachmentEntry[]) => {
    if (scheduleRequest.current) throw new Error('Recover the original schedule before starting another task.')
    if (!providersReady || runner === null) {
      throw new Error(
        providers.isPending
          ? 'Checking agent providers…'
          : providers.isError
            ? 'Provider authentication could not be verified.'
            : 'Connect an agent provider before starting a task.',
      )
    }
    // The selected account belongs to the Task tab's runner; a multi-model lineup sends none.
    if (composerMode !== 'multi' && unavailableAccount !== null) throw new Error(unavailableAccount)
    if (composerMode !== 'multi' && heldBlock !== null && startChoice === null) throw new Error(heldBlock)
    if (composerMode !== 'multi' && accountBlock !== null) {
      const blocked = await accountCheck.verify()
      if (blocked !== null) throw new Error(heldBlock ?? blocked)
    }
    if (!sourcesReady) {
      // Rejection restores the draft — nothing typed is lost to a race with the pickers.
      throw new Error('Still loading workflows and skills — try again in a second.')
    }
    if (composerMode === 'multi') {
      const start = multiModel.current?.prepareStart()
      if (!start) throw new Error('Multi-model controls are still loading — try again in a second.')
      const multiSource: TaskSource = { source: 'workflow', ref: start.workflow }
      const created = await createRun(
        buildCreateRunBody({
          task: text,
          source: multiSource,
          model: '',
          runner: start.harnessRoles.orchestrator.runner,
          defaultRunner,
          variants: 1,
          images: [],
          harnessRoles: start.harnessRoles,
          harnessIssueId: start.harnessIssueId,
          harnessSkillProfile: start.harnessSkillProfile,
          harnessBaseAcknowledgement: start.harnessBaseAcknowledgement,
          workflows: workflows.data?.workflows,
        }),
      )
      trackMessageSent('new_task')
      void putUiState({
        lastTask: multiSource,
        recentSources: pushRecentSource(recentSources, multiSource),
      })
        .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.uiState }))
        .catch(() => {})
      clearStartedDraft(draftProjectId)
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
      navigate(startedRunPath(created))
      return
    }
    const body = taskBody(text, submitted)
    if (startChoice) {
      if (schedulingDisabledReason || !startChoice.preview || Date.parse(startChoice.preview.notBefore) <= Date.now() || startChoice.settingsKey !== previewSettingsKey(body)) throw new Error('Check the start time again after changing the task settings.')
      await sendSchedule({ task: body, start: startChoice.start, previewRevision: startChoice.preview.previewRevision, idempotencyKey: crypto.randomUUID() })
      trackTaskScheduled(startChoice.start.kind === 'at' ? 'at' : 'usage_reset')
      return
    }
    const created = await createRun(body)
    trackMessageSent('new_task')
    // Remember what was actually run so the next visit preselects it (legacy
    // `saveLastTaskSource`) and float it to the top of the picker next time
    // (recency sort) — fire-and-forget: a failed write only costs the convenience.
    void putUiState({
      // `null` when nothing was picked — an honest record of a plain run, and the value that
      // stops an older cockpit (which still preselects `lastTask`) restoring a stale skill.
      lastTask: source,
      // Recency is a list of PICKS: a task that chose nothing did not pick quick-task, and
      // filling the list with the default would push real choices out of it.
      ...(source ? { recentSources: pushRecentSource(recentSources, source) } : {}),
      ...(followupsToggleShown ? { lastGenerateFollowups: generateFollowupsOn } : {}),
      // Frequency sort (#408): only a SKILL pick counts — the map is keyed by skill name, and a
      // workflow choice here doesn't select one directly. Gated on the CURRENT map being known:
      // the PUT merge is shallow, so bumping off an errored ui-state query (`sourcesReady` only
      // rules out `isPending`, not a failed fetch) would send a one-entry map and wipe every
      // accumulated count.
      ...(source?.source === 'skill' && uiState.data !== undefined
        ? { skillUsage: bumpSkillUsage(uiState.data.skillUsage, source.ref) }
        : {}),
    })
      .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.uiState }))
      .catch(() => {})
    clearStartedDraft(draftProjectId)
    void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
    navigate(startedRunPath(created))
  }

  // An explicit `/p/<id>` target: the scoped navigate wrapper passes already scoped paths
  // through untouched, so this is a genuine cross-project jump. Both composer surfaces use it.
  const switchProject = (next: string) => {
    // What is in the box comes along (#1018). Before the navigate, because the route remounts
    // on the way in and reads the arriving project's draft the moment it does.
    // `handOffComposition` decides whether the move happens — it refuses to overwrite an unsent
    // draft already waiting over there.
    const result = handOffComposition(draftProjectId, scopeKeyOf(next))
    if (!result.moved && result.reason === 'destination-busy') {
      // `draftProjectId` is the API scope key, so null means the boot project. Resolve both ends
      // through the registry: the user needs to know where their composition remains as well as
      // which destination was occupied.
      const departingName =
        projectList.find((project) => project.id === (draftProjectId ?? projects.data?.bootProject))?.name ??
        urlProjectId
      const destinationName = projectList.find((project) => project.id === next)?.name ?? next
      toast(`Kept your draft in ${departingName}; ${destinationName} already has an unsent draft.`, {
        tone: 'danger',
      })
    }
    navigate(`/p/${encodeURIComponent(next)}/new`, { replace: true })
  }
  // ---- the control row and the Options panel (design Proposal 5) ------------------------------
  // What the pills are remembered FOR: the registry's display name, the folder's name until the
  // registry answers.
  const projectName =
    projectList.find((project) => project.id === (urlProjectId ?? projects.data?.bootProject))?.name
    ?? basename(health.data?.repoRoot ?? repo.data?.info?.root)
    ?? urlProjectId
    ?? 'this project'
  const baseBranch = repo.data?.info ? repo.data.baseBranch ?? repo.data.info.branch : undefined
  // Shown when there is a choice to make: more than one runner, or more than one login for one
  // of them. A host with neither sees no runner pill, exactly as before.
  const runnerChoices = pinnedRunner !== null && !runners.includes(pinnedRunner) ? [...runners, pinnedRunner] : runners
  const runnerChoice = runnerChoices.length > 1 || runnerChoices.some((id) => hasAccountChoice(accountChoices, id))
  const modelLabel = models.find((m) => m.id === model)?.label ?? 'auto'
  const pickAgent = (next: Runner, picked: string | null) => {
    const nextAccount = picked ?? repoAccount?.[next] ?? DEFAULT_AGENT_ACCOUNT_ID
    const nextUsesEndpoint = profiles.some((profile) => profile.provider === next && profile.id === nextAccount && profile.endpointModels !== undefined)
    // Native logins on the same runner share a catalog. Each endpoint has its own.
    const resetModel = next !== displayRunner || (nextAccount !== selectedAccount && (endpointModels !== undefined || nextUsesEndpoint))
    update({ runner: next, agentProfile: picked, ...(resetModel ? { model: null, reasoningEffort: null } : {}) })
  }
  /** ONE `agent · model` chip: the runner pill and the model pill joined at the hip. */
  const enginePill = (
    <span data-slot="engine-pill" className="inline-flex min-w-0 max-w-full items-center">
      {runnerChoice ? (
        <RunnerPill
          runners={runnerChoices}
          value={displayRunner}
          accounts={accountChoices}
          account={agentProfile}
          repoAccount={repoAccount}
          className={engineLeftClass}
          onPick={pickAgent}
          disabled={!providersReady}
        />
      ) : null}
      <PickerPill
        slot="model-pill"
        ariaLabel="Model"
        // Without a runner pill the agent's name rides the model's label — still one value.
        label={runnerChoice ? modelLabel : `${displayRunner} · ${modelLabel}`}
        value={model}
        disabled={!providersReady}
        readOnly={modelsLocked}
        className={runnerChoice ? engineRightClass : modelPillClass}
        // The full id, for the hover: the pill truncates a long one (#composer-row-wrap).
        hint={modelLabel}
        disabledHint={
          modelsLocked
            ? 'Model selection is locked to native coding-agent settings.'
            : undefined
        }
        onPick={(next) => update({ model: next, reasoningEffort: null })}
        options={models.map((m) => ({ value: m.id, label: m.label, desc: m.desc }))}
        searchPlaceholder="Search models…"
        status={endpointModels === undefined ? modelCatalogStatus(displayRunner, runnerCatalog, catalog.isError) : undefined}
        action={endpointModels === undefined ? refreshModels : undefined}
      />
    </span>
  )
  const tagPill = (
    <span className="inline-flex flex-wrap items-center gap-1" data-slot="composer-tags">
      {shownTags.map((tag) => (
        <TaskTagChip key={tag.id} tag={tag} onRemove={() => toggleDraftTag(tag, false)} />
      ))}
      <TaskTagPicker projectId={activeProjectId} stateOf={tagStateOf} onToggle={toggleDraftTag}>
        <AddTagButton compact={shownTags.length > 0} disabled={draftTags.length >= RUN_TAGS_MAX} />
      </TaskTagPicker>
      {/* Phase-1 limit (spec § 5): a deferred start drops its tags, so say so before it is scheduled. */}
      {startChoice && draftTags.length > 0 ? (
        <span role="note" data-slot="composer-tags-scheduled" className="text-xs text-muted-foreground">
          Scheduled tasks start untagged
        </span>
      ) : null}
    </span>
  )
  const sourcePill = (
    <SourcePill
      source={source}
      ready={sourcesReady}
      skills={skillList}
      skillUsage={skillUsage}
      workflows={taskWorkflows}
      onPick={(next) => update({ source: next })}
    />
  )
  // The agent's logins as a row of their own (spec 2026-07-29-agent-profiles): the same choice
  // the runner pill's `claude · Klaudiusz` rows make, offered where "Account" is the question.
  const logins = accountChoices.filter((choice) => choice.provider === displayRunner)
  const effortOffered = runner !== null && reasoningEffortOffered(displayRunner, model, reasoningEfforts)
  const isolationShown = worktreeToggleShown && (!askOn || dispatchAvailable)
  const optionsSummary = composerOptionsSummary({
    variants,
    autonomous: autonomousOn,
    defaultAutonomous: defaultRunMode.autonomous,
    worktree: worktreeOn,
    defaultWorktree: defaultRunMode.worktree,
    isolationChoosable: hasGit && !askOn && !worktreeForced,
    dispatch: dispatchOn,
    effort: effortOffered && draft.reasoningEffort ? reasoningEffort : null,
  })
  const optionRows: ComposerOptionRow[] = [
    { id: 'source', label: 'Skill · workflow', control: sourcePill },
    {
      id: 'variants',
      label: 'Variants',
      control: (
        <PickerPill
          slot="variants-pill"
          ariaLabel="Parallel variants"
          label={variants > 1 ? `×${variants} variants` : '×1'}
          value={String(variants)}
          onPick={(next) => update({ variants: Number(next) })}
          disabled={!hasGit}
          hint="How many times to run this task in parallel — each variant gets its own worktree, and you pick the diff you keep. ×1 runs it once."
          disabledHint="Parallel variants need a git repository — each variant runs in its own worktree."
          options={[
            { value: '1', label: '×1', desc: 'One run' },
            { value: '2', label: '×2 variants', desc: 'Two competing runs — pick the diff you keep' },
            { value: '3', label: '×3 variants', desc: 'Three competing runs — pick the diff you keep' },
          ]}
        />
      ),
    },
    { id: 'engine', label: 'Agent · model', control: enginePill },
    ...(effortOffered
      ? [{
          id: 'effort',
          label: 'Effort',
          control: (
            <ReasoningEffortPill
              runner={displayRunner}
              model={model}
              value={reasoningEffort}
              options={reasoningEfforts}
              disabled={!providersReady}
              modelsLocked={modelsLocked}
              onPick={(next) => update({ reasoningEffort: next || null })}
              bare
            />
          ),
        }]
      : []),
    ...(logins.length > 1
      ? [{
          id: 'account',
          label: 'Account',
          control: (
            <PickerPill
              slot="account-pill"
              ariaLabel="Account"
              label={logins.find((login) => login.id === selectedAccount)?.label ?? selectedAccount}
              value={selectedAccount}
              disabled={!providersReady}
              hint="Which login of this agent runs the task"
              onPick={(picked) => pickAgent(displayRunner, picked)}
              // The folder, because the labels are cezar's invention and the folder is the account.
              options={logins.map((login) => ({ value: login.id, label: login.label, desc: login.configDir }))}
            />
          ),
        }]
      : []),
    ...(isolationShown
      ? [{
          id: 'isolation',
          label: 'Isolation',
          // The pill plus the branch and dispatch toggles outgrow half a panel.
          wide: true,
          control: (
            <>
              {askOn ? null : (
                <PickerPill
                  slot="isolation-pill"
                  ariaLabel="Isolation"
                  label={worktreeOn ? 'worktree' : 'in place'}
                  value={worktreeOn ? 'worktree' : 'in-place'}
                  disabled={worktreeForced}
                  hint="Where the agent works: an isolated worktree on its own branch, or the repo working tree"
                  disabledHint={
                    dispatchOn
                      ? "Dispatch forks this task's commits — subtasks need a worktree"
                      : 'Parallel variants always use isolated worktrees'
                  }
                  onPick={(next) =>
                    update({ worktree: next === 'worktree', worktreeBasis: config.data?.taskWorkspace ?? 'default' })
                  }
                  options={[
                    { value: 'worktree', label: 'worktree', desc: 'An isolated worktree on its own branch — review everything before it lands' },
                    { value: 'in-place', label: 'in place', desc: 'The repo working tree — your checkout is modified directly' },
                  ]}
                />
              )}
              {!worktreeOn && !askOn ? (
                <NewBranchToggle
                  on={draft.newBranch === true}
                  name={draft.branchName ?? ''}
                  onChange={(on) => update({ newBranch: on })}
                  onNameChange={(branchName) => update({ branchName })}
                />
              ) : null}
              <DispatchToggle
                available={dispatchAvailable}
                value={dispatch}
                onChange={changeDispatch}
                onSettingsOpenChange={setDispatchSettingsOpen}
                runners={runners}
                parentRunner={displayRunner}
                // The composer's own catalog, already fetched for the runner this task runs as —
                // the list "same as parent" resolves to. A subtask runner the user changes to
                // discovers its own inside the toggle, which is the only place that knows it.
                parentModels={models}
              />
            </>
          ),
        }]
      : []),
    {
      id: 'mode',
      label: 'Mode',
      control: (
        <>
          <PickerPill
            slot="mode-pill"
            ariaLabel="Mode"
            label={autonomousOn ? 'autonomous' : 'supervised'}
            value={autonomousOn ? 'autonomous' : 'supervised'}
            hint="Whether the agent pauses for you or runs to completion on its own"
            onPick={(next) => update({ autonomous: next === 'autonomous' })}
            options={[
              { value: 'supervised', label: 'supervised', desc: 'Pauses when the agent needs you — nothing lands without your review' },
              { value: 'autonomous', label: 'autonomous', desc: 'Runs to completion without pausing for you' },
            ]}
          />
          {askOffered ? (
            <AskToggle on={askOn} auto={draft.readOnly === undefined} onChange={(on) => update({ readOnly: on })} />
          ) : null}
        </>
      ),
    },
    ...(followupsToggleShown
      ? [{
          id: 'followups',
          label: 'Follow-ups',
          control: (
            <GenerateFollowupsToggle
              on={generateFollowupsOn}
              onChange={(on) => update({ generateFollowups: on })}
            />
          ),
        }]
      : []),
    ...(repo.data?.info
      ? [{ id: 'base', label: 'Base branch', control: <BaseBranchPill repo={repo.data} /> }]
      : []),
    { id: 'start', label: 'Start', control: <StartTimePopover state={schedule} trigger="chip" /> },
  ]

  // The unattended bookmarklet start in flight: no composer, no params echoed anywhere —
  // just an honest "working on it" until the POST answers (success navigates to the thread;
  // failure drops back to the prefilled composer with a toast).
  if (autoStarting) {
    return (
      <div
        data-route="new"
        className="relative isolate flex min-h-full flex-col items-center justify-center overflow-x-clip px-6"
      >
        <TwinkleBackdrop />
        <div data-slot="auto-starting" role="status" className="text-center">
          <h1 className="animate-pulse text-lg font-semibold tracking-tight">Starting task…</h1>
          <p className="mt-1.5 text-ui text-muted-foreground">
            Launched from a bookmarklet — taking you to the run.
          </p>
        </div>
      </div>
    )
  }

  return (
    <div
      data-route="new"
      data-onboarding=""
      className="relative isolate flex min-h-full flex-col items-center overflow-x-clip px-6 pt-[clamp(32px,7vh,84px)] pb-16 max-md:px-3.5 max-md:pt-7"
    >
      <ComposerFrame
        rootRef={tipsRoot}
        tabs={multiModelEnabled}
        value={composerMode}
        onValueChange={(value) => update({ composerMode: value === 'multi' ? 'multi' : 'task' })}
      >
        <header className={multiModelEnabled ? 'mb-5 text-center max-md:mb-4' : 'mb-7 text-center max-md:mb-5'}>
          <h1 className="text-4xl font-light tracking-tight text-balance text-foreground max-md:text-3xl">
            What should the agent work on?
          </h1>
          {/* Follows the resolved run mode (#793). Printing the isolation promise
              unconditionally made this line false for every run the user opted out of — and
              for a non-git folder, where there is no worktree to opt into. */}
          <p data-slot="run-mode-note" className="mx-auto mt-3 max-w-md text-lead text-muted-foreground max-md:text-ui">
            {composerMode === 'multi'
              ? 'Several models implement and review in one long staged run — you publish the result.'
              : composerRunModeNote({
                  worktree: worktreeOn,
                  hasGit,
                  dispatch: dispatchOn,
                  autonomous: autonomousOn,
                  newBranch: draft.newBranch,
                  readOnly: askOn,
                  variants,
                  autoLand: config.data?.landing === 'auto' && config.data.landingBlocked === null,
                })}
          </p>
        </header>

        {scheduleRecovery && (
          <div role="alert" className="mb-4 rounded-lg border p-4 text-sm">
            <p>The original task may already be scheduled. Recover it before starting another task.</p>
            <p className="mt-2 whitespace-pre-wrap">{scheduleRecovery.task.task}</p>
            <p className="mt-2">Recovery uses the original prompt, settings and start time. Your current edits will not be submitted. If scheduling is disabled, restore it on the server and retry recovery; the original request is kept to prevent duplicates. Once recovered, you can manage the task in Scheduled.</p>
            <button type="button" className="mt-3 underline" disabled={recovering} onClick={() => void recoverSchedule()}>
              {recovering ? 'Recovering original schedule…' : 'Recover original schedule'}
            </button>
          </div>
        )}
        {recoveryError && <p role="alert" className="mb-3 text-sm">{recoveryError}</p>}
        {draft.setupStash ? (
          <p data-slot="setup-stash-note" className="mb-3 text-center text-ui text-muted-foreground">
            Your task description is saved and comes back once setup starts.{' '}
            <button type="button" className="font-medium text-foreground underline" onClick={restoreSetupStash}>
              Restore it now
            </button>
          </p>
        ) : null}
        {/* The composer's two surfaces (user feedback 2026-07-23): the ordinary Task tab and
            the Multi-model tab, a first-class entry instead of a workflow hidden in the picker.
            Behind the instance's `CEZ_MULTI_MODEL` flag (off by default) there is only one surface, so
            the whole strip disappears rather than rendering a single-tab tablist. */}
        {multiModelEnabled ? (
        <div className="mb-3 flex justify-center">
          <TabsList
            aria-label="Composer mode"
            className="inline-flex items-center gap-0.5 rounded-lg bg-muted p-[3px]"
          >
            <TabsTrigger
              value="task"
              id={`${composerTabsId}-task`}
              aria-controls={`${composerTabsId}-panel`}
              className={cn(
                'h-7 rounded-md px-3 text-label transition-colors',
                composerMode === 'task'
                  ? 'bg-card font-semibold text-foreground shadow-xs'
                  : 'font-medium text-muted-foreground hover:text-foreground',
              )}
            >
              Task
            </TabsTrigger>
            <TabsTrigger
              value="multi"
              id={`${composerTabsId}-multi`}
              aria-controls={`${composerTabsId}-panel`}
              data-slot="multi-model-tab"
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-label transition-colors',
                composerMode === 'multi'
                  ? 'bg-card font-semibold text-foreground shadow-xs'
                  : 'font-medium text-muted-foreground hover:text-foreground',
              )}
            >
              <SparklesIcon aria-hidden="true" className="size-3 text-violet" />
              Multi-model
            </TabsTrigger>
          </TabsList>
        </div>
        ) : null}

        <ComposerPanel
          tabs={multiModelEnabled}
          value={composerMode}
          id={`${composerTabsId}-panel`}
          labelledBy={`${composerTabsId}-${composerMode}`}
        >
        <Composer
          ref={composerRef}
          onSubmit={submit}
          value={draft.text}
          onValueChange={(text) => update({ text })}
          images={images}
          onImagesChange={setImages}
          attachments={composerMode !== 'multi'}
          autoFocus
          placeholder={
            composerMode === 'multi'
              ? 'Describe the issue to fix or the feature to build — e.g. a whole new module…'
              : 'Describe a task for the agent — / for skills…'
          }
          ariaLabel="Describe a task for the agent"
          sendAriaLabel={composerMode === 'multi' ? 'Start multi-model run' : startChoice ? 'Schedule task' : 'Start task'}
          sendLabel={composerMode !== 'multi' && startChoice ? 'Schedule task' : 'Start'}
          submitDisabled={!!scheduleRecovery || recovering || !sourcesReady
            || (composerMode !== 'multi' && (unavailableAccount !== null || (startChoice ? !scheduleReady : heldBlock !== null || fallbackLoading)))}
          disabled={!providersReady}
          disabledReason={
            providers.isPending
              ? 'Checking agent providers…'
              : providers.isError
                ? 'Provider authentication could not be verified.'
                : 'Connect an agent provider before starting a task.'
          }
          // A harness precondition blocks SENDING, never typing (2026-07-27):
          // it used to disable the whole box, which put the probe's error text
          // where the prompt's instructions belong and wiped the ability to
          // keep writing every time a model changed and the probe re-ran.
          // An incomplete lineup stays sendable: its probe never runs (so it would read as
          // "Checking…" forever), and submit is what reopens model setup and says why.
          sendBlockedReason={composerMode === 'multi' ? multiSendBlocked : undefined}
          autocompleteSkills={composerMode !== 'multi'}
          sendShortcut="↵"
          options={composerMode === 'multi' ? undefined : {
            eyebrow: `Options · remembered for ${projectName}`,
            rows: optionRows,
            open: optionsOpen,
            onOpenChange: (open) => {
              setOptionsOpen(open)
              // The Start menu lives inside the panel; it cannot stay open once the panel is gone.
              if (!open) setScheduleOpen(false)
            },
            // Opened by the schedule summary: the Start menu opens with the panel and takes the
            // focus itself; the panel's own first-row focus would dismiss it as "focus outside".
            onOpenAutoFocus: (event) => {
              if (scheduleOpen) event.preventDefault()
            },
            onReset: () => {
              resetDraftOptions(draftProjectId)
              setDraft(readDraft(draftProjectId))
              setStartChoice(null)
            },
            summary: optionsSummary,
          }}
          footerStart={
            composerMode === 'multi' ? (
              <>
                {projectList.length > 1 && urlProjectId !== undefined ? (
                  <ProjectPill projects={projectList} projectId={urlProjectId} base={baseBranch} onPick={switchProject} />
                ) : null}
                {repo.data ? <BaseBranchPill repo={repo.data} /> : null}
              </>
            ) : (
            <>
              {/* Icon-only, beside the mic: a template acts on the text, not on the run. */}
              <PromptTemplateMenu
                templates={templates}
                iconOnly
                onInsert={(text) => composerRef.current?.insertAtCaret(text)}
              />
              {/* The project pill LEADS the row (mockup new-task-project.html): everything to
                  its right is resolved against it, so it reads left-to-right as "in this
                  project, from this branch, run this skill, with this agent". A picker only once
                  the workspace holds more than one project — with a single one the control offers
                  nothing to choose and reads as a plain chip, the same rule the sidebar's project
                  groups follow. */}
              {projectList.length > 1 && urlProjectId !== undefined ? (
                <ProjectPill
                  projects={projectList}
                  projectId={urlProjectId}
                  base={baseBranch}
                  onPick={switchProject}
                />
              ) : (
                <span
                  data-slot="project-chip"
                  title="Which project this task runs in — and the branch its worktree forks from"
                  className={cn(chipClass, 'cursor-default hover:bg-card hover:text-muted-foreground')}
                >
                  <FolderOpenIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
                  <span className="max-w-48 truncate">
                    {projectName}
                    {baseBranch ? ` · from ${baseBranch}` : ''}
                  </span>
                </span>
              )}
              {sourcePill}
              {tagPill}
              {enginePill}
            </>
            )
          }
          footerEnd={
            <>
              {composerMode !== 'multi' && startChoice && scheduleLabel && !scheduleBlocked ? (
                <button type="button" data-slot="schedule-summary" title={scheduleLabel.title}
                  onClick={openSchedule}
                  className="flex max-w-[16rem] items-center gap-1 truncate rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                  <Clock3Icon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="truncate">{scheduleLabel.text}</span>
                </button>
              ) : null}
              {composerMode !== 'multi' && startChoice && scheduleBlocked ? (
                <span role="status" data-slot="schedule-blocked" title={scheduleBlocked}
                  className="max-w-[16rem] truncate text-xs text-muted-foreground">
                  {scheduleBlocked}
                </span>
              ) : null}
              {!providersReady && !providers.isPending ? (
                <Link
                  to="/settings/agents#providers"
                  className="text-xs font-medium text-foreground underline underline-offset-4"
                >
                  Configure providers
                </Link>
              ) : null}
            </>
          }
        />

        {/* Inline, not in the closed Options panel: it explains why mode and isolation moved. */}
        {composerMode !== 'multi' && selectedSkill?.interactive && (draft.autonomous === null || draft.worktree === null) ? (
          <p data-slot="interactive-skill-hint" className="mt-2 px-1 text-label text-muted-foreground">
            This skill recommends an interactive run in the current checkout. You can change either setting in Options.
          </p>
        ) : null}

        {composerMode !== 'multi' && accountBlock !== null ? (
          <p
            data-slot="account-signed-out"
            role="alert"
            className="mt-2 rounded-md border border-destructive/30 bg-destructive/[0.07] px-3 py-1.5 text-xs text-muted-foreground"
          >
            {accountBlock}{' '}
            {/* Global settings sit outside every project scope — react-router's own Link. */}
            <GlobalLink
              to="/settings/global/accounts"
              className="font-medium text-foreground underline underline-offset-2"
            >
              Agent accounts
            </GlobalLink>
          </p>
        ) : null}

        {composerMode !== 'multi' && dispatchOn && (dispatchSettingsOpen || dispatchHintFlash) ? (
          <p
            data-slot="dispatch-hint"
            className="mt-2 rounded-md border border-primary/25 bg-primary/[0.07] px-3 py-1.5 text-xs text-muted-foreground"
          >
            <strong className="font-semibold text-foreground">Dispatch is on.</strong> Splits this
            task into subtasks it runs as separate tasks. Worktree stays on. Long-press the icon
            for limits.
          </p>
        ) : null}

        {composerMode === 'multi' ? (
          <Suspense fallback={<HarnessPanelLoading />}>
            <MultiModelSurface
              draft={draft}
              sourceRef={rawSource?.ref}
              update={update}
              runners={runners}
              providersPending={providers.isPending}
              modelsLocked={modelsLocked}
              gitReady={repo.data !== undefined ? repo.data.info !== null : undefined}
              gitFailed={repo.isError}
              presetsRaw={uiState.data?.harnessPresets}
              onConfigureModels={startHarnessSetup}
              onBackToTask={() => update({ composerMode: 'task' })}
              controllerRef={multiModel}
              onSendBlockedReason={setMultiSendBlocked}
            />
          </Suspense>
        ) : (
          <>
            <ComposerTips
              anchorRoot={tipsRoot}
              ready={providersReady && sourcesReady && !scheduleRecovery}
              loaded={workspaceUiState.data !== undefined}
              seen={workspaceUiState.data?.onboarding?.composerTipsSeen}
              off={workspaceUiState.data?.onboarding?.composerTipsOff}
              onSeen={(id) => writeOnboarding((current) => ({ composerTipsSeen: markTipSeen(current?.composerTipsSeen, id) }))}
              onOff={(off) => writeOnboarding({ composerTipsOff: off })}
            />

            <SuggestedChips onPick={(text) => update({ text })} />
          </>
        )}
        </ComposerPanel>
      </ComposerFrame>

    </div>
  )
}

/** The Ask chip (spec 2026-10-20-trunk-based-projects): a read-only question about the
 *  checkout — no branch, no lease, nothing lands. */
function AskToggle({ on, auto, onChange }: { on: boolean; auto: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      data-slot="ask-toggle"
      onClick={() => onChange(!on)}
      title={
        on
          ? `Read-only question — answers from the checkout, changes nothing${auto ? ' (picked because the message is a question)' : ''}`
          : 'Check to ask a read-only question instead of filing a change'
      }
      className={cn(chipClass, on && 'border-primary/60 text-foreground')}
    >
      {on ? (
        <CheckIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
      ) : (
        <SquareIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
      )}
      Ask
    </button>
  )
}

/** In-place on a new branch (spec 2026-10-19-repo-git-sync): shown only with the worktree off.
 *  Checked forks the checkout onto `name` (or a generated branch) from the base first. */
function NewBranchToggle({
  on,
  name,
  onChange,
  onNameChange,
}: {
  on: boolean
  name: string
  onChange: (on: boolean) => void
  onNameChange: (name: string) => void
}) {
  return (
    <span className="flex items-center gap-1">
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        data-slot="new-branch-toggle"
        onClick={() => onChange(!on)}
        title={
          on
            ? 'Switches the repo checkout to a new branch from the base before the agent starts'
            : 'Runs on whatever branch is checked out — check to start a new branch from the base'
        }
        className={cn(chipClass, on && 'border-primary/60 text-foreground')}
      >
        {on ? (
          <CheckIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
        ) : (
          <SquareIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
        )}
        New branch
      </button>
      {on ? (
        <input
          aria-label="New branch name"
          data-slot="new-branch-name"
          value={name}
          placeholder="feat/… (auto)"
          onChange={(event) => onNameChange(event.target.value)}
          className="h-6 w-36 rounded-md border border-input bg-card px-2 font-mono text-meta outline-none focus-visible:border-ring"
        />
      ) : null}
    </span>
  )
}

/** Follow-up toggle: checked lets agents append newly discovered work to the task inbox.
 *  Handoff journaling remains active either way. */
function GenerateFollowupsToggle({
  on,
  onChange,
}: {
  on: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      data-slot="generate-followups-toggle"
      onClick={() => onChange(!on)}
      title={
        on
          ? 'Agents can add newly discovered follow-up work to the task inbox'
          : 'Follow-up generation is off; agents still maintain the handoff journal'
      }
      className={cn(chipClass, on && 'border-primary/60 text-foreground')}
    >
      {on ? (
        <CheckIcon aria-hidden="true" className="size-3 shrink-0 text-primary" />
      ) : (
        <SquareIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
      )}
      Follow-ups
    </button>
  )
}

/**
 * Rank the registry against the pill's search box.
 *
 * Ranked in JS with cmdk's own filtering off (#484 — cmdk's score-sort does not re-order these
 * pickers reliably). Registry order is `lastOpenedAt`, so an empty search shows the same
 * recency the sidebar does; a typed query floats name/id PREFIX matches above mid-string ones,
 * each group still in recency order.
 */
function matchProjects(
  projects: readonly ProjectListEntry[],
  search: string,
): ProjectListEntry[] {
  const query = search.trim().toLowerCase()
  if (query === '') return [...projects]
  const rank = (project: ProjectListEntry): number => {
    const name = project.name.toLowerCase()
    const id = project.id.toLowerCase()
    if (name.startsWith(query) || id.startsWith(query)) return 0
    if (name.includes(query) || id.includes(query)) return 1
    return 2
  }
  return projects
    .map((project, index) => ({ project, rank: rank(project), index }))
    .filter((entry) => entry.rank < 2)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.project)
}

/**
 * The project pill (multi-project spec §"New task"; mockup new-task-project.html) — the
 * composer's scope selector, preselected from the URL.
 *
 * Picking a project NAVIGATES to that project's composer rather than swapping local state:
 * `/p/<id>/new` is the single place the scope is decided (the step-3.2 route gate), and every
 * part of this screen that must re-resolve already keys off it — the skill/workflow picker and
 * `/`-autocomplete (`/api/p/<id>/skills`), the runner and model probes, the base-branch pill,
 * the per-project draft, and the `POST /api/p/<id>/runs` submit target. Doing it any other way
 * would mean a second, parallel notion of "the active project" living in this component.
 *
 * `replace`: a scope swap corrects where you are, it is not a place to go Back to — Back stays
 * whatever brought you to the composer.
 */
function ProjectPill({
  projects,
  projectId,
  base,
  onPick,
}: {
  projects: readonly ProjectListEntry[]
  projectId: string
  /** The branch a worktree forks from — `cezar · from main`, the pill answering "where". */
  base?: string
  onPick: (projectId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const selected = projects.find((project) => project.id === projectId)
  const matched = matchProjects(projects, search)

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setSearch('')
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="project-pill"
          aria-label="Project"
          title="Which project this task runs in — its skills, workflows, settings and draft"
          className={cn(chipClass, 'border-foreground/60 text-foreground')}
        >
          <FolderOpenIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
          {/* The registry is authoritative for the display name; the raw id is the fallback
              while it is still loading, so the pill never renders an empty label. */}
          <span className="max-w-48 truncate">
            {selected?.name ?? projectId}
            {base ? ` · from ${base}` : ''}
          </span>
          {chevron}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="w-[300px] max-w-[calc(100vw-2rem)] p-0"
      >
        <Command shouldFilter={false}>
          <CommandInput placeholder="search projects…" value={search} onValueChange={setSearch} />
          {/* Same 3rem headroom rule as the source picker: the list must not eat the search box. */}
          <CommandList
            data-slot="project-menu"
            className="max-h-[min(18rem,calc(var(--radix-popover-content-available-height)-3rem))]"
          >
            {matched.length === 0 ? <CommandEmpty>Nothing matches.</CommandEmpty> : null}
            {matched.map((project) => (
              <CommandItem
                key={project.id}
                value={project.id}
                keywords={[project.name]}
                data-slot="project-option"
                data-project-id={project.id}
                // A `missing` folder has nothing to run a task in. The entry stays listed (the
                // sidebar owns removing it) but cannot be picked — better than navigating into
                // a project whose every request 4xxs.
                disabled={project.status === 'missing'}
                onSelect={() => {
                  onPick(project.id)
                  setOpen(false)
                }}
              >
                <span className="min-w-0 flex-1 truncate text-xs font-medium">{project.name}</span>
                {project.status === 'missing' ? (
                  <span className="shrink-0 text-meta text-soft-foreground">folder not found</span>
                ) : project.branch !== undefined ? (
                  <span className="shrink-0 font-mono text-meta text-soft-foreground">
                    {project.branch}
                  </span>
                ) : null}
                {project.id === projectId ? (
                  <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
                ) : null}
              </CommandItem>
            ))}
          </CommandList>
          {/* The mockup's `dd-note`. Worth the two lines: picking here does far more than
              relabel a pill, and nothing else on screen says so. */}
          <p className="border-t border-border px-3 py-2 text-meta leading-snug text-soft-foreground">
            Skills, workflows, settings and the draft re-resolve against the selected project.
          </p>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** Base-branch picker: worktrees fork from it and PRs target it. It is repo-level CONFIG
 *  (`PUT /api/config`, exactly the legacy Repo tab's picker), not a per-run flag — so it
 *  mutates the server and refetches, rather than living in the draft. Hidden without git. */
function BaseBranchPill({ repo }: { repo: RepoResponse }) {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: (baseBranch: string | null) => putConfig({ baseBranch }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.repo })
      toast(
        result.baseBranch
          ? `New tasks will branch off "${result.baseBranch}" (PRs target it too).`
          : 'Base branch cleared — new tasks fork from the checked-out branch.',
      )
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })
  if (!repo.info) return null
  const current = repo.baseBranch ?? repo.info.branch
  return (
    <PickerPill
      slot="base-pill"
      ariaLabel="Base branch"
      label={<span className="font-mono text-meta">{current}</span>}
      value={repo.baseBranch ?? ''}
      onPick={(value) => mutation.mutate(value === '' ? null : value)}
      searchPlaceholder="Search branches…"
      options={[
        { value: '', label: `follow checked-out branch (${repo.info.branch})`, desc: 'New task worktrees fork from whatever branch is checked out' },
        ...repo.branches.map((branch) => ({ value: branch, label: branch })),
      ]}
    />
  )
}

/** Honest static starters, the welcome page's three: they only fill the textarea — the user
 *  still aims and submits. */
const SUGGESTIONS = [
  { icon: FlaskConicalIcon, label: 'Fix a failing test', task: 'Fix a failing or flaky test' },
  { icon: GitCommitHorizontalIcon, label: 'Summarize recent commits', task: 'Summarize recent commits on this branch' },
  { icon: FileTextIcon, label: 'Update the README', task: 'Update the README for recent changes' },
]

function SuggestedChips({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="mt-4 flex flex-wrap justify-center gap-2 max-md:justify-start">
      {SUGGESTIONS.map(({ icon: Icon, label, task }) => (
        <button key={label} type="button" data-slot="suggested-chip" onClick={() => onPick(task)} className={ghostChip}>
          <Icon aria-hidden="true" className="size-3.5" />
          {label}
        </button>
      ))}
    </div>
  )
}
