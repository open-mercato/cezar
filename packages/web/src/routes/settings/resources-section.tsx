import { useMutation, useQueryClient } from '@tanstack/react-query'
import { GaugeIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'

import { putWorkspaceConfig, reclaimWorkspaceDisk } from '@/api/client'
import { useWorkspaceConfig, useWorkspaceDiskGuard, workspaceQueryKeys } from '@/api/queries'
import type {
  DiskGuardReclaimLastResult,
  DiskGuardReclaimState,
  DiskGuardReclaimStep,
  SetWorkspaceConfigInput,
  WorkspaceConfigResponse,
} from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { IntegerStepper } from '@/components/integer-stepper'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/toaster'
import { LoadingState, SettingsSkeleton } from '@/components/loading-state'
import { formatMem } from '@/lib/tasks-table'
import { CardNote, FormRow, SettingsCard, useSavedFlash } from './form-row'
import { TASK_FINISH_DESCRIPTION, TASK_FINISH_OPTIONS } from './task-finish'

/**
 * Settings → Behaviour → Limits, Monitoring and New task defaults: how hard the MACHINE works.
 * `maxParallel` caps concurrent tasks across every project (the workspace semaphore holds the
 * rest); `memoryLimitMb` is the per-task ceiling the engine enforces by pausing a task that
 * crosses it and letting the queue advance (#memory-guard).
 *
 * Workspace-level since the multi-project split (spec §"Resource governance"): they protect the
 * host, not a repo, so they live in `~/.cezar/config.json` and persist through
 * `PUT /api/workspace/config` — the merged answer lands straight in the workspace config query,
 * and the server refreshes the shared semaphore so a change takes effect without a restart.
 *
 * Worktree retention stayed behind in the PROJECT settings (worktrees-section.tsx) — it sizes
 * one repo's own worktree pool, which is a property of the repo. The age default and the disk
 * guard live here: they protect the host's disk (spec 2026-11-19-worktree-disk-usage).
 */

const MAX_PARALLEL_MIN = 1
const MAX_PARALLEL_MAX = 16
const MAX_MONITORING_MAX = 16
/** Machine-wide caps (spec 2026-12-04-machine-resource-caps); defaults for a server predating them. */
const MAX_ACTIVE_WORKTREES_MAX = 64
const MAX_ACTIVE_WORKTREES_DEFAULT = 6
const MAX_HEAVY_RUNS_MAX = 16
const MAX_HEAVY_RUNS_DEFAULT = 2
const IDLE_TIMEOUT_MAX = 1440
const WAKE_INTERVAL_MIN = 1
const WAKE_INTERVAL_MAX = 60
/** Below this a limit would pause almost any real agent immediately — reject it as a footgun. */
const MEMORY_MIN_MB = 256
/** A ceiling only so the stepper has one — 1 TiB is past any host this runs on. */
const MEMORY_MAX_MB = 1_048_576
/** Where the arrows start from an empty (no-limit) field: a sane first limit, not the floor. */
const MEMORY_STEP_FROM_MB = 2048
/** The arrows move the memory limit in 256 MiB steps, as main's number input did. */
const MEMORY_STEP_MB = 256
/** Bounds the workspace config route accepts (`setWorkspaceConfigInputSchema`). */
const IDLE_DAYS_MAX = 365
const MIN_FREE_PERCENT_MAX = 50
const MIN_FREE_GB_MAX = 10_000
const MAX_WORKTREES_GB_MAX = 100_000
/** What the server applies when it predates the keys — the shipped defaults. */
const DISK_GUARD_DEFAULTS = { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 }
const IDLE_DAYS_DEFAULT = 7
/** Archived-task lifetime bounds and default in days — 0 = never, matching the config schema. */
const ARCHIVED_DELETE_DAYS_MAX = 3650
const ARCHIVED_DELETE_DAYS_DEFAULT = 90
/** Task history pool bounds and default — `resources.runsKept` / `automationRunsKept`. */
const RUNS_KEPT_MAX = 100_000
const RUNS_KEPT_DEFAULT = 300
/** Worktree removal grace bounds and default in hours — 0 = immediate, matching the config schema. */
const REMOVE_GRACE_HOURS_MAX = 720
const REMOVE_GRACE_HOURS_DEFAULT = 24

export function ResourcesCards() {
  const config = useWorkspaceConfig()

  if (config.isPending) {
    return (
      <LoadingState label="Loading resource settings…" data-slot="resources-loading"><SettingsSkeleton /></LoadingState>
    )
  }
  if (config.isError) {
    return (
      <CenteredState
        icon={<GaugeIcon />}
        tone="danger"
        title="Resource settings did not load"
        subtitle={config.error.message}
        heading="h2"
      />
    )
  }
  return <ResourcesForm config={config.data} />
}

const RECLAIM_STEP_LABELS: Record<DiskGuardReclaimStep, string> = {
  scanning: 'Scanning projects',
  'agent-exec': 'Pruning cached clones',
  worktrees: 'Reclaiming worktrees',
  orphans: 'Pruning orphans',
  slimming: 'Slimming kept worktrees',
}

function relativeTimeLabel(iso: string, nowMs = Date.now()): string {
  const ms = nowMs - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 45_000) return 'just now'
  const mins = Math.round(ms / 60_000)
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} hr ago`
  const days = Math.round(hours / 24)
  return `${days}d ago`
}

function formatReclaimProgress(reclaim: DiskGuardReclaimState): string {
  const stepLabel = reclaim.step ? RECLAIM_STEP_LABELS[reclaim.step] : 'Reclaiming'
  const head = reclaim.currentProject ? `${stepLabel} in ${reclaim.currentProject}` : stepLabel
  const parts: string[] = [head]
  const totalTrees = (reclaim.reclaimed ?? 0) + (reclaim.orphans ?? 0)
  if (totalTrees > 0) parts.push(`${totalTrees} worktree${totalTrees === 1 ? '' : 's'}`)
  if (reclaim.freedBytes && reclaim.freedBytes > 0) parts.push(`${formatMem(reclaim.freedBytes)} freed so far`)
  return parts.join(' · ')
}

function formatReclaimLastResult(result: DiskGuardReclaimLastResult): string {
  const when = relativeTimeLabel(result.at)
  const totalTrees = result.reclaimed + result.orphans
  const extras: string[] = []
  if (totalTrees > 0) extras.push(`${totalTrees} worktree${totalTrees === 1 ? '' : 's'}`)
  if (result.slimmed > 0) extras.push(`${result.slimmed} slimmed`)
  if (result.agentExecPruned > 0) extras.push(`${result.agentExecPruned} cached clone${result.agentExecPruned === 1 ? '' : 's'}`)
  if (extras.length === 0) return `Nothing to reclaim, ${when}`
  if (result.freedBytes && result.freedBytes > 0) {
    return `Freed ${formatMem(result.freedBytes)} from ${extras.join(', ')}, ${when}`
  }
  return `Reclaimed ${extras.join(', ')}, ${when}`
}

function ResourcesForm({ config }: { config: WorkspaceConfigResponse }) {
  const queryClient = useQueryClient()
  const diskGuardStatus = useWorkspaceDiskGuard()
  const [saved, flash] = useSavedFlash()
  const [savedKey, setSavedKey] = useState<string | null>(null)
  const [reclaimError, setReclaimError] = useState<{ message: string; atLastResult: string | undefined } | null>(null)
  const reclaimState = diskGuardStatus.data?.reclaim
  const reclaimDisk = useMutation({
    mutationFn: () => reclaimWorkspaceDisk(),
    onMutate: () => {
      setReclaimError(null)
      return { atLastResult: diskGuardStatus.data?.reclaim?.lastResult?.at }
    },
    onSuccess: (res) => {
      queryClient.setQueryData(workspaceQueryKeys.diskGuard, res.status)
    },
    onError: (err: Error, _variables, context) => {
      setReclaimError({ message: err.message, atLastResult: context?.atLastResult })
      toast(err.message, { tone: 'danger' })
    },
  })
  useEffect(() => {
    if (!reclaimError) return
    if (reclaimState?.state === 'running' || reclaimState?.lastResult?.at !== reclaimError.atLastResult) {
      setReclaimError(null)
    }
  }, [reclaimError, reclaimState?.state, reclaimState?.lastResult?.at])
  const activePostError =
    reclaimError && reclaimState?.state !== 'running' && reclaimState?.lastResult?.at === reclaimError.atLastResult
      ? reclaimError.message
      : null
  const isReclaiming = reclaimDisk.isPending || reclaimState?.state === 'running'

  const save = useMutation({
    mutationFn: (patch: SetWorkspaceConfigInput) => putWorkspaceConfig(patch),
    onSuccess: (result, patch) => {
      queryClient.setQueryData(workspaceQueryKeys.config, result)
      // Which row flashes "Saved": the one key the patch carried.
      const guardKey = Object.keys(patch.resources?.diskGuard ?? {})[0]
      setSavedKey(guardKey ?? Object.keys({ ...patch.resources, ...patch.composerDefaults })[0] ?? null)
      flash()
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })
  const savedFor = (key: string) => saved && savedKey === key

  const configuredWake = config.resources.monitoringWakeIntervalMinutes ?? null
  const wakeMode: 'park' | 'interval' = configuredWake === null ? 'park' : 'interval'
  const saveWake = (minutes: number | null) =>
    save.mutateAsync({ resources: { monitoringWakeIntervalMinutes: minutes } })
  // Shipped ON: a server that predates the key answers without it, and reading that as "off"
  // would silently disable the feature on the one client that cannot tell the difference.
  const autoResume = config.resources.autoResumeOnUsageLimit ?? true
  // Shipped ON, like auto-resume: a server predating the key answers without it.
  const autoReclaim = config.resources.autoReclaimOnLowDisk ?? true
  const composerDefaults = config.composerDefaults ?? {
    autonomous: null,
    worktree: null,
    inheritedAutonomous: 'source-dependent' as const,
    inheritedWorktree: true,
  }
  const saveComposerDefault = (key: 'autonomous' | 'worktree', value: string) =>
    save.mutate({ composerDefaults: { [key]: value === 'inherit' ? null : value === 'on' } })
  const triState = (value: boolean | null) => (value === null ? 'inherit' : value ? 'on' : 'off')
  const idleDaysDefault = config.resources.worktreeIdleDaysDefault ?? IDLE_DAYS_DEFAULT
  const archivedDeleteDaysDefault = config.resources.archivedTaskDeleteDaysDefault ?? ARCHIVED_DELETE_DAYS_DEFAULT
  // A server predating the key answers without it: `stop` is what it does.
  const taskFinishDefault = config.resources.taskFinishDefault ?? 'stop'
  const removeGraceHours = config.resources.worktreeRemoveGraceHours ?? REMOVE_GRACE_HOURS_DEFAULT
  const diskGuard = config.resources.diskGuard ?? DISK_GUARD_DEFAULTS
  const runsKept = config.resources.runsKept ?? RUNS_KEPT_DEFAULT
  const automationRunsKept = config.resources.automationRunsKept ?? RUNS_KEPT_DEFAULT
  const saveGuard = (key: keyof typeof DISK_GUARD_DEFAULTS, value: number | null) =>
    save.mutateAsync({ resources: { diskGuard: { [key]: value ?? 0 } } })

  return (
    <div data-slot="resources-section" className="flex flex-col gap-5">
      <SettingsCard id="limits" title="Limits">
        <FormRow
          saved={savedFor('maxParallel')}
          label="Max parallel tasks"
          description={
            <>
              How many tasks run at once across every project. The rest wait in the queue. A non-git
              directory always runs one at a time. Need a different limit for one project?{' '}
              <Link
                to="/settings/global/projects"
                data-slot="resources-project-limits-link"
                className="font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
              >
                Configure per-project limits
              </Link>
              .
            </>
          }
        >
          <IntegerStepper
            aria-label="Max parallel tasks"
            data-slot="resources-max-parallel"
            value={config.resources.maxParallel}
            min={MAX_PARALLEL_MIN}
            max={MAX_PARALLEL_MAX}
            onCommit={(maxParallel) => save.mutateAsync({ resources: { maxParallel: maxParallel ?? MAX_PARALLEL_MIN } })}
          />
        </FormRow>

        <FormRow
          saved={savedFor('maxMonitoringSessions')}
          label="Extra monitoring sessions"
          description={`How many agent sessions may wait on CI, sub-agents, or monitored commands without using an active task slot. Capacity: ${config.resources.maxParallel} active + ${config.resources.maxMonitoringSessions ?? 2} monitoring. Set 0 to make monitoring share active slots.`}
        >
          <IntegerStepper
            aria-label="Extra monitoring sessions"
            data-slot="resources-max-monitoring"
            value={config.resources.maxMonitoringSessions ?? 2}
            min={0}
            max={MAX_MONITORING_MAX}
            onCommit={(sessions) => save.mutateAsync({ resources: { maxMonitoringSessions: sessions ?? 0 } })}
          />
        </FormRow>

        <FormRow
          saved={savedFor('maxActiveWorktrees')}
          label="Max active worktrees"
          description="How many task worktrees may have a live session at once on this computer, waiting and monitoring sessions included. A new task beyond it waits in the queue until a session ends or idles out. Finished tasks never count."
        >
          <IntegerStepper
            aria-label="Max active worktrees"
            data-slot="resources-max-active-worktrees"
            value={config.resources.maxActiveWorktrees ?? MAX_ACTIVE_WORKTREES_DEFAULT}
            min={1}
            max={MAX_ACTIVE_WORKTREES_MAX}
            onCommit={(limit) => save.mutateAsync({ resources: { maxActiveWorktrees: limit ?? MAX_ACTIVE_WORKTREES_DEFAULT } })}
          />
        </FormRow>

        <FormRow
          saved={savedFor('maxHeavyRuns')}
          label="Max heavy runs"
          description="How many workflow checks (test suites, type checks, builds) run at once on this computer, across every project. A check beyond it waits for a free slot."
        >
          <IntegerStepper
            aria-label="Max heavy runs"
            data-slot="resources-max-heavy-runs"
            value={config.resources.maxHeavyRuns ?? MAX_HEAVY_RUNS_DEFAULT}
            min={1}
            max={MAX_HEAVY_RUNS_MAX}
            onCommit={(limit) => save.mutateAsync({ resources: { maxHeavyRuns: limit ?? MAX_HEAVY_RUNS_DEFAULT } })}
          />
        </FormRow>

        <FormRow
          saved={savedFor('idleTimeoutMinutes')}
          label="Waiting-session idle timeout"
          description="Minutes a plain waiting session may stay open without activity before its live backend session ends. Continue resumes it; 0 keeps it open indefinitely. Monitoring sessions are already exempt."
        >
          <IntegerStepper
            aria-label="Waiting-session idle timeout"
            data-slot="resources-idle-timeout"
            value={config.resources.idleTimeoutMinutes ?? 0}
            min={0}
            max={IDLE_TIMEOUT_MAX}
            onCommit={(minutes) => save.mutateAsync({ resources: { idleTimeoutMinutes: minutes ?? 0 } })}
          />
        </FormRow>

        <FormRow
          saved={savedFor('stallTimeoutMinutes')}
          label="Stalled-task timeout"
          description="Minutes a running task may produce no agent output, with no running children, before cezar restarts its agent once; a second stall hands it to you. A restart spends a model turn. 0 turns it off."
        >
          <IntegerStepper
            aria-label="Stalled-task timeout"
            data-slot="resources-stall-timeout"
            value={config.resources.stallTimeoutMinutes ?? 0}
            min={0}
            max={IDLE_TIMEOUT_MAX}
            onCommit={(minutes) => save.mutateAsync({ resources: { stallTimeoutMinutes: minutes ?? 0 } })}
          />
        </FormRow>

        <FormRow
          saved={savedFor('memoryLimitMb')}
          label="Per-task memory limit"
          description="When a task’s whole process tree crosses this, the engine pauses it with a warning and starts the next queued task. Leave empty for no limit. Applies to newly started tasks."
        >
          <IntegerStepper
            aria-label="Per-task memory limit in MiB"
            data-slot="resources-memory-limit"
            value={config.resources.memoryLimitMb || null}
            min={MEMORY_MIN_MB}
            max={MEMORY_MAX_MB}
            allowEmpty
            emptyStepFrom={MEMORY_STEP_FROM_MB}
            step={MEMORY_STEP_MB}
            placeholder="No limit"
            // An empty field commits `null`, which the route reads as "clear the limit".
            onCommit={(mib) => save.mutateAsync({ resources: { memoryLimitMb: mib } })}
          />
          <span className="text-label text-muted-foreground">MiB</span>
        </FormRow>
      </SettingsCard>

      <SettingsCard id="monitoring" title="Monitoring">
        <FormRow
          saved={savedFor('monitoringWakeIntervalMinutes')}
          label="Monitoring wake-up"
          description="Park uses no model turns. Re-check sends the same agent a follow-up on this cadence until work completes or the 40-wakeup safety cap is reached. Applied consistently to Claude, Codex and OpenCode."
        >
          <Select
            value={wakeMode}
            disabled={save.isPending}
            onValueChange={(value) => void saveWake(value === 'park' ? null : (configuredWake ?? 5))}
          >
            <SelectTrigger size="sm" aria-label="Monitoring wake-up" data-slot="resources-monitoring-wake-mode" data-value={wakeMode}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="park">Park until resumed</SelectItem>
              <SelectItem value="interval">Re-check on an interval</SelectItem>
            </SelectContent>
          </Select>
          {wakeMode === 'interval' ? (
            <>
              <IntegerStepper
                aria-label="Wake interval in minutes"
                data-slot="resources-monitoring-wake-interval"
                value={configuredWake}
                min={WAKE_INTERVAL_MIN}
                max={WAKE_INTERVAL_MAX}
                className="w-24"
                onCommit={(minutes) => saveWake(minutes ?? 5)}
              />
              <span className="text-label text-muted-foreground">min</span>
            </>
          ) : null}
        </FormRow>

        {/* `#auto-resume`: the task thread's "Auto-resume settings" link lands on this row. */}
        <FormRow
          id="auto-resume"
          saved={savedFor('autoResumeOnUsageLimit')}
          htmlFor="resources-auto-resume"
          label="Auto-resume after a usage limit"
          description="When an agent stops because its provider usage limit is reached, cezar waits for the reset the provider named and continues the task 30 seconds later — up to 12 times in a row without you. Off leaves the task failed with its Continue button. Applies to Claude, Codex and OpenCode."
        >
          <Switch
            id="resources-auto-resume"
            data-slot="resources-auto-resume"
            checked={autoResume}
            disabled={save.isPending}
            onCheckedChange={(on) => save.mutate({ resources: { autoResumeOnUsageLimit: on } })}
          />
        </FormRow>
      </SettingsCard>

      <SettingsCard id="worktrees" slot="resources-worktrees" title="Worktrees">
        <FormRow
          saved={savedFor('worktreeIdleDaysDefault')}
          label="Reclaim idle worktrees after"
          description={`A task that is not running gives back its worktree after this many days without activity — in review, waiting or finished alike. The branch is kept and Continue restores the tree. Projects that set their own value in Project settings → Worktrees keep it. 0 = off. ${idleDaysDefault === 0 ? 'Off.' : `Currently ${idleDaysDefault} day${idleDaysDefault === 1 ? '' : 's'}.`}`}
        >
          <IntegerStepper
            aria-label="Reclaim idle worktrees after days"
            data-slot="resources-worktree-idle-days"
            value={idleDaysDefault}
            min={0}
            max={IDLE_DAYS_MAX}
            onCommit={(days) => save.mutateAsync({ resources: { worktreeIdleDaysDefault: days ?? 0 } })}
          />
          <span className="text-label text-muted-foreground">days</span>
        </FormRow>
        <FormRow
          saved={savedFor('worktreeRemoveGraceHours')}
          label="Keep a finished task's worktree for"
          description={`No automatic cleanup removes a task's worktree until this long after the task last did anything, and never while it holds uncommitted, unpushed or other unsaved work. Build output may still be slimmed sooner. 0 = remove as soon as it is safe. ${removeGraceHours === 0 ? 'Immediate.' : `Currently ${removeGraceHours} hour${removeGraceHours === 1 ? '' : 's'}.`}`}
        >
          <IntegerStepper
            aria-label="Keep a finished task's worktree for hours"
            data-slot="resources-worktree-remove-grace-hours"
            value={removeGraceHours}
            min={0}
            max={REMOVE_GRACE_HOURS_MAX}
            onCommit={(hours) => save.mutateAsync({ resources: { worktreeRemoveGraceHours: hours ?? 0 } })}
          />
          <span className="text-label text-muted-foreground">hours</span>
        </FormRow>
        <FormRow
          saved={savedFor('archivedTaskDeleteDaysDefault')}
          label="Delete archived tasks after"
          description={`An archived task is deleted this many days after it was archived: its record, log, worktree and branch. The branch is kept when it has an open pull request or commits that are neither merged nor pushed. Pinned tasks are never deleted. Projects that set their own value in Project settings → Worktrees keep it. 0 = never. ${archivedDeleteDaysDefault === 0 ? 'Never.' : `Currently ${archivedDeleteDaysDefault} day${archivedDeleteDaysDefault === 1 ? '' : 's'}.`}`}
        >
          <IntegerStepper
            aria-label="Delete archived tasks after days"
            data-slot="resources-archived-delete-days"
            value={archivedDeleteDaysDefault}
            min={0}
            max={ARCHIVED_DELETE_DAYS_MAX}
            className="w-24"
            onCommit={(days) => save.mutateAsync({ resources: { archivedTaskDeleteDaysDefault: days ?? 0 } })}
          />
          <span className="text-label text-muted-foreground">days</span>
        </FormRow>
        <FormRow
          saved={savedFor('minFreePercent')}
          label="Disk guard: minimum free space"
          description="When free space on the worktrees' disk drops below the smaller of these two, cezar reclaims the oldest idle worktrees across every project until it is back above, and warns you when that is not enough. Running tasks are never touched. 0 turns a trigger off."
        >
          <IntegerStepper
            aria-label="Disk guard minimum free percent"
            data-slot="resources-disk-guard-min-free-percent"
            value={diskGuard.minFreePercent}
            min={0}
            max={MIN_FREE_PERCENT_MAX}
            className="w-24"
            onCommit={(value) => saveGuard('minFreePercent', value)}
          />
          <span className="text-label text-muted-foreground">%</span>
          <IntegerStepper
            aria-label="Disk guard minimum free GB"
            data-slot="resources-disk-guard-min-free-gb"
            value={diskGuard.minFreeGb}
            min={0}
            max={MIN_FREE_GB_MAX}
            className="w-24"
            onCommit={(value) => saveGuard('minFreeGb', value)}
          />
          <span className="text-label text-muted-foreground">GB</span>
        </FormRow>
        <FormRow
          saved={savedFor('maxWorktreesGb')}
          label="Disk guard: worktrees cap"
          description="When task worktrees across every project take more than this, the guard reclaims the oldest idle ones first. 0 = no cap."
        >
          <IntegerStepper
            aria-label="Disk guard maximum worktrees GB"
            data-slot="resources-disk-guard-max-worktrees-gb"
            value={diskGuard.maxWorktreesGb}
            min={0}
            max={MAX_WORKTREES_GB_MAX}
            className="w-28"
            onCommit={(value) => saveGuard('maxWorktreesGb', value)}
          />
          <span className="text-label text-muted-foreground">GB</span>
        </FormRow>
        <FormRow
          id="auto-reclaim"
          saved={savedFor('autoReclaimOnLowDisk')}
          htmlFor="resources-auto-reclaim"
          label="Reclaim automatically when the disk runs low"
          description="Before a task would be refused for a nearly full disk, cezar removes finished tasks' worktrees, oldest first, until there is room again. While the minimum-free-space trigger above is on, the guard also keeps 4 GB above the refusal floor. Running, queued and waiting tasks, pinned tasks and trees with uncommitted or unpushed work are never touched. A task stopped for low disk is retried once there is room, at most twice. Off: tasks are refused as before and nothing is retried; the guard still reclaims at the thresholds above."
        >
          <Switch
            id="resources-auto-reclaim"
            data-slot="resources-auto-reclaim"
            checked={autoReclaim}
            disabled={save.isPending}
            onCheckedChange={(on) => save.mutate({ resources: { autoReclaimOnLowDisk: on } })}
          />
        </FormRow>
        <FormRow
          id="disk-usage"
          label="Disk usage across projects"
          description={
            <span className="flex flex-col gap-1">
              <span>
                {diskGuardStatus.data?.freeBytes !== undefined && diskGuardStatus.data?.totalBytes !== undefined
                  ? `${formatMem(diskGuardStatus.data.freeBytes)} free of ${formatMem(diskGuardStatus.data.totalBytes)}${
                      diskGuardStatus.data.worktreesBytes !== undefined
                        ? ` · ${formatMem(diskGuardStatus.data.worktreesBytes)} in task worktrees`
                        : ''
                    }${diskGuardStatus.data.warning ? ` · ${diskGuardStatus.data.warning}` : ''}`
                  : 'Reclaims safe finished worktrees, orphans, kept-tree build output and stale agent-exec clones across all registered projects (branches kept, uncommitted work never touched).'}
              </span>
              {reclaimState?.state === 'running' ? (
                <span data-slot="resources-disk-reclaim-progress" className="text-foreground">
                  {formatReclaimProgress(reclaimState)}
                </span>
              ) : activePostError || reclaimState?.lastResult?.error ? (
                <span data-slot="resources-disk-reclaim-error" className="text-danger">
                  Reclaim failed: {activePostError ?? reclaimState?.lastResult?.error}
                </span>
              ) : reclaimState?.lastResult ? (
                <span data-slot="resources-disk-reclaim-result" className="text-muted-foreground">
                  {formatReclaimLastResult(reclaimState.lastResult)}
                </span>
              ) : null}
            </span>
          }
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-slot="resources-disk-reclaim-now"
            disabled={isReclaiming}
            onClick={() => reclaimDisk.mutate()}
          >
            {isReclaiming ? 'Reclaiming…' : 'Reclaim now'}
          </Button>
        </FormRow>
        <CardNote>
          Reclaiming removes only the directory: the branch stays, and Continue on the task restores
          it. A worktree with uncommitted changes is never reclaimed. Archiving a task frees its
          worktree right away.
        </CardNote>
      </SettingsCard>

      <SettingsCard id="task-history" slot="resources-task-history" title="Task history">
        <FormRow
          saved={savedFor('runsKept')}
          label="Regular tasks kept"
          description="How many finished tasks you started yourself each project keeps. Past this, the oldest are deleted with their logs."
        >
          <IntegerStepper
            aria-label="Regular tasks kept"
            data-slot="resources-runs-kept"
            value={runsKept}
            min={1}
            max={RUNS_KEPT_MAX}
            step={50}
            className="w-28"
            onCommit={(value) => (value === null ? undefined : save.mutateAsync({ resources: { runsKept: value } }))}
          />
          <span className="text-label text-muted-foreground">tasks</span>
        </FormRow>
        <FormRow
          saved={savedFor('automationRunsKept')}
          label="Automation tasks kept"
          description="How many finished tasks automations launched each project keeps. A separate pool, so a busy automation never pushes out your own tasks."
        >
          <IntegerStepper
            aria-label="Automation tasks kept"
            data-slot="resources-automation-runs-kept"
            value={automationRunsKept}
            min={1}
            max={RUNS_KEPT_MAX}
            step={50}
            className="w-28"
            onCommit={(value) => (value === null ? undefined : save.mutateAsync({ resources: { automationRunsKept: value } }))}
          />
          <span className="text-label text-muted-foreground">tasks</span>
        </FormRow>
        <CardNote>
          Running and waiting tasks do not count, and pinned tasks are never deleted. Archived
          tasks have their own limit.
        </CardNote>
      </SettingsCard>

      <SettingsCard id="new-task-defaults" slot="resources-composer-defaults" title="New task defaults">
        <FormRow
          saved={savedFor('autonomous')}
          label="Autonomous by default"
          description={`Inherited: ${
            composerDefaults.inheritedAutonomous === 'source-dependent'
              ? 'source-dependent — skills on, workflows off'
              : composerDefaults.inheritedAutonomous ? 'on' : 'off'
          }. Explicit choices and run-shape constraints still win.`}
        >
          <TriStateSelect
            label="Autonomous by default"
            value={triState(composerDefaults.autonomous)}
            disabled={save.isPending}
            onChange={(value) => saveComposerDefault('autonomous', value)}
          />
        </FormRow>
        <FormRow
          saved={savedFor('worktree')}
          label="Use a worktree by default"
          description={`Inherited: ${composerDefaults.inheritedWorktree ? 'on' : 'off'}. Interactive skills may recommend both off; multi-step and parallel runs remain isolated.`}
        >
          <TriStateSelect
            label="Use a worktree by default"
            value={triState(composerDefaults.worktree)}
            disabled={save.isPending}
            onChange={(value) => saveComposerDefault('worktree', value)}
          />
        </FormRow>
        <FormRow
          saved={savedFor('taskFinishDefault')}
          label="When a task finishes"
          description={`${TASK_FINISH_DESCRIPTION} Projects that set their own value in Project settings → Tasks keep it.`}
        >
          <Select
            value={taskFinishDefault}
            disabled={save.isPending}
            onValueChange={(value) => save.mutate({ resources: { taskFinishDefault: value as typeof taskFinishDefault } })}
          >
            <SelectTrigger size="sm" aria-label="When a task finishes" data-slot="resources-task-finish" data-value={taskFinishDefault} className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {TASK_FINISH_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormRow>
        <CardNote>Set stable composer defaults across projects; a project's own Agents settings can still differ.</CardNote>
      </SettingsCard>
    </div>
  )
}

function TriStateSelect({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: 'inherit' | 'on' | 'off'
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <Select value={value} disabled={disabled} onValueChange={onChange}>
      <SelectTrigger size="sm" aria-label={label} data-value={value} className="w-44">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        <SelectItem value="inherit">Inherit environment</SelectItem>
        <SelectItem value="on">On</SelectItem>
        <SelectItem value="off">Off</SelectItem>
      </SelectContent>
    </Select>
  )
}
