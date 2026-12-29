import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import type { AutomationEnableInput, AutomationListEntry, AutomationsResponse, AutomationWork, CreateAutomationInput } from '@open-mercato/cezar-api-client'
import {
  cancelAutomationQueued,
  checkAutomation,
  createAutomation,
  deleteAutomation,
  getAutomationWork,
  getAutomations,
  runAutomationNow,
  setAutomationEnabled,
} from '@/api/client'
import { onWorkspaceEvent } from '@/api/global-events'
import { queryScope } from '@open-mercato/cezar-api-client'
import { useHealth } from '@/api/queries'
import { toast } from '@/components/ui/toaster'
import { cliOf, trackerCliNeedsReview, TRACKER_CLI_REVIEW_NOTE } from '@/lib/automation-cli'
import { useActiveProjectId } from '@/lib/project-router'
import { writeClipboard } from '@/lib/clipboard'

/**
 * The Automations page's data and the row actions every screen shares (spec
 * 2026-09-14-automations-redesign § UI/UX). One query for the whole page — `GET /automations`
 * answers the definitions, their state, the stats and the zone in one read — invalidated by the
 * workspace `automation-change` event, so a fire, a pause or an edit from anywhere repaints
 * without polling.
 */
export const automationsQueryKey = () => [queryScope(), 'automations'] as const

export function useAutomationsGate(): { known: boolean; off: boolean } {
  // `!== true` deliberately: only a health payload that HAS answered switches this on.
  const health = useHealth()
  const known = health.data !== undefined
  return { known, off: known && health.data?.capabilities?.automations !== true }
}

export function useAutomationsQuery(enabled: boolean) {
  const queryClient = useQueryClient()
  const projectId = useActiveProjectId()
  const query = useQuery({
    queryKey: automationsQueryKey(),
    queryFn: ({ signal }) => getAutomations({ signal }),
    enabled,
  })
  useEffect(() => onWorkspaceEvent((name, payload) => {
    if (name !== 'automation-change') return
    const changed = payload as { project?: unknown }
    if (typeof changed.project === 'string' && (projectId === null || changed.project === projectId)) {
      void queryClient.invalidateQueries({ queryKey: automationsQueryKey() })
    }
  }), [projectId, queryClient])
  return query
}

export interface AutomationActions {
  /** Schedule → `run` (a launch, paused or not); poll → `check` with mode `execute`. */
  preview: (automation: AutomationListEntry) => Promise<void>
  runNow: (automation: AutomationListEntry) => Promise<void>
  /** Script approval errors return to the review dialog. Other toggle errors are toasted. */
  toggleEnabled: (automation: AutomationListEntry, scriptReview?: AutomationEnableInput['scriptReview']) => Promise<void>
  /** What a pause leaves running (#1980) — `undefined` when the read failed (already toasted). */
  loadWork: (automation: AutomationListEntry) => Promise<AutomationWork | undefined>
  /** Cancel the automation's queued tasks; running work is left alone. */
  cancelQueued: (automation: AutomationListEntry) => Promise<void>
  /** Creates a PAUSED copy named "<name> (copy)". */
  duplicate: (automation: AutomationListEntry) => Promise<void>
  remove: (automation: AutomationListEntry) => Promise<void>
  copyCli: (automation: AutomationListEntry) => Promise<void>
  busy: boolean
}

export function useAutomationActions(data: AutomationsResponse | undefined): AutomationActions {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: automationsQueryKey() })
  const fail = (error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })

  const run = useMutation({
    mutationFn: async (automation: AutomationListEntry) => {
      if (automation.kind === 'schedule') {
        const reply = await runAutomationNow(automation.id)
        toast('runId' in reply
          ? `Started "${automation.name}" — the task is queued.`
          : `Running "${automation.name}"'s prepare script — the log shows whether an agent starts.`)
      } else {
        await checkAutomation(automation.id, 'execute')
        toast(`Checking events for "${automation.name}" now.`)
      }
    },
    onSuccess: () => void refresh(),
    onError: fail,
  })
  const preview = useMutation({
    mutationFn: async (automation: AutomationListEntry) => {
      await checkAutomation(automation.id, 'preview')
      toast(`Preview queued for "${automation.name}" — no tasks will launch. See the execution log for results.`)
    },
    onSuccess: () => void refresh(),
    onError: fail,
  })
  const toggle = useMutation({
    mutationFn: ({ automation, scriptReview }: { automation: AutomationListEntry; scriptReview?: AutomationEnableInput['scriptReview'] }) => {
      if (!automation.enabled && automation.prepare && !scriptReview) throw new Error('Review the script before enabling it.')
      return setAutomationEnabled(automation.id, !automation.enabled, scriptReview ? { scriptReview } : { expectedRevision: automation.revision })
    },
    onSuccess: () => void refresh(),
    onError: (error, { scriptReview }) => {
      if (!scriptReview) fail(error)
      void refresh()
    },
  })
  const cancelQueued = useMutation({
    mutationFn: async (automation: AutomationListEntry) => {
      const { cancelled, kept } = await cancelAutomationQueued(automation.id)
      const keptNote = kept.length ? ` ${kept.length} kept: ${kept.length === 1 ? 'it has' : 'they have'} running subtasks — stop ${kept.length === 1 ? 'it' : 'them'} from Tasks.` : ''
      toast(`Cancelled ${cancelled.length} queued task${cancelled.length === 1 ? '' : 's'} of "${automation.name}".${keptNote}`)
    },
    onSuccess: () => void refresh(),
    onError: fail,
  })
  const duplicate = useMutation({
    mutationFn: (automation: AutomationListEntry) => {
      const body: CreateAutomationInput = {
        name: `${automation.name} (copy)`,
        ...(automation.description ? { description: automation.description } : {}),
        kind: automation.kind,
        ...(automation.kind === 'schedule'
          ? { schedule: automation.schedule, ...(automation.schedules ? { schedules: automation.schedules } : {}) }
          : automation.kind === 'tracker'
            ? { trackerTrigger: automation.trackerTrigger, intervalSeconds: automation.intervalSeconds, filters: automation.filters }
            : { events: automation.events, intervalSeconds: automation.intervalSeconds, filters: automation.filters }),
        task: automation.task,
      }
      return createAutomation(body)
    },
    onSuccess: (created) => {
      toast(`Duplicated as "${created.automation.name}", paused.`)
      void refresh()
    },
    onError: fail,
  })
  const remove = useMutation({
    mutationFn: (automation: AutomationListEntry) => deleteAutomation(automation.id),
    onSuccess: () => void refresh(),
    onError: fail,
  })

  return {
    preview: (automation) => preview.mutateAsync(automation).then(() => undefined, () => undefined),
    runNow: (automation) => run.mutateAsync(automation).then(() => undefined, () => undefined),
    toggleEnabled: (automation, scriptReview) => toggle.mutateAsync({ automation, scriptReview }).then(
      () => undefined,
      (error: unknown) => { if (scriptReview) throw error },
    ),
    loadWork: (automation) => getAutomationWork(automation.id).catch((error: unknown) => { fail(error); return undefined }),
    cancelQueued: (automation) => cancelQueued.mutateAsync(automation).then(() => undefined, () => undefined),
    duplicate: (automation) => duplicate.mutateAsync(automation).then(() => undefined, () => undefined),
    remove: (automation) => remove.mutateAsync(automation).then(() => undefined, () => undefined),
    copyCli: async (automation) => {
      const line = cliOf({
        name: automation.name,
        kind: automation.kind,
        trackerTrigger: automation.trackerTrigger,
        schedule: automation.schedule,
        schedules: automation.schedules,
        events: automation.events,
        intervalSeconds: automation.intervalSeconds,
        filters: automation.filters,
        task: automation.task,
      })
      await copyText(line, trackerCliNeedsReview(automation) ? TRACKER_CLI_REVIEW_NOTE : undefined)
    },
    busy: preview.isPending || run.isPending || toggle.isPending || cancelQueued.isPending || duplicate.isPending || remove.isPending,
  }
  // `data` is accepted so a caller can key actions on the loaded zone later without a new hook.
  void data
}

/** Clipboard write with the honest failure the spec asks for (non-secure contexts have none). */
export async function copyText(text: string, note?: string): Promise<void> {
  try {
    await writeClipboard(text)
    toast(note ? `Copied to the clipboard. ${note}` : 'Copied to the clipboard.')
  } catch {
    toast('Copy failed — select the text to copy it.', { tone: 'danger' })
  }
}
