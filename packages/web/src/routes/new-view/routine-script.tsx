import { hashKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AutomationLogRecord, PrepareInput } from '@open-mercato/cezar-api-client'

import { getAutomationLog, getAutomationScript, retryAutomationReceipt } from '@/api/client'
import { onWorkspaceEvent } from '@/api/global-events'
import { goalQueryKeys } from '@/api/goals'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { retryableAutomationRows } from '@/routes/automations/automation-run-details'
import { EditorPrepare, prepareModeOf } from '@/routes/automations/editor-prepare'

import { OWN_STEPS, readRoutineAutomation, routineKeys, type Routine, type RoutineActions } from './routines-source'

export function useRoutineScript(routine: Routine) {
  const source = routine.source.kind === 'automation' ? routine.source : null
  return useQuery({
    queryKey: routineKeys.automation(source?.projectId ?? '', source?.automationId ?? ''),
    queryFn: ({ signal }) => readRoutineAutomation(source!.projectId, source!.automationId, signal),
    enabled: !!source && routine.what.kind === 'task' && !!routine.what.prepareMode,
    // A loopback cockpit is reachable when the browser says "offline": fail or answer, never pause.
    networkMode: 'always',
  })
}

export function useRoutineScriptFiles(projectId: string | undefined, automationId: string | undefined, revision: number | undefined, changeAt: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['routine-script-files', projectId, automationId, revision, changeAt],
    queryFn: () => getAutomationScript(automationId!, projectId),
    enabled: enabled && !!projectId && !!automationId && revision !== undefined,
    staleTime: 0,
    refetchOnMount: 'always',
    networkMode: 'always',
  })
}

export function RoutinePrepareEditor({ routine, initial, initialWorkflow, canEditScript, actions, renderWorkflow, onDone }: {
  routine: Routine & { source: Extract<Routine['source'], { kind: 'automation' }> }
  initial: PrepareInput | null
  initialWorkflow: string
  canEditScript: boolean
  actions: RoutineActions
  renderWorkflow: (workflow: string, onChange: (workflow: string) => void, disabled: boolean) => ReactNode
  onDone: () => void
}) {
  const [prepare, setPrepare] = useState(initial)
  const [prompt, setPrompt] = useState(routine.what.prompt)
  const [workflow, setWorkflow] = useState(initialWorkflow)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const mode = prepareModeOf(prepare)
  const prepareChanged = hashKey([prepare]) !== hashKey([initial])
  const promptChanged = prompt.trim() !== routine.what.prompt.trim()
  const workflowChanged = mode !== 'script' && workflow !== initialWorkflow
  const valid = (!prepare || !!prepare.run.trim()) && (mode === 'script' || !!prompt.trim())
  const save = async () => {
    setSaving(true)
    setError('')
    try {
      await actions.edit(routine, {
        ...(prepareChanged ? { prepare } : {}),
        ...(promptChanged ? { prompt: prompt.trim() } : {}),
        ...(workflowChanged ? { workflow } : {}),
      })
      toast(routine.on && prepareChanged && prepare ? 'Saved. Turn it on to approve the script.' : 'Saved what this routine runs.')
      onDone()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this routine.')
    } finally { setSaving(false) }
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <EditorPrepare compact prepare={prepare} prompt={prompt} onChange={setPrepare} canEdit={canEditScript && !saving && !actions.busy}
        projectId={routine.source.projectId} automationId={routine.source.automationId} />
      {mode !== 'script' ? renderWorkflow(workflow, setWorkflow, saving || actions.busy) : null}
      {canEditScript && (mode === 'script-agent' || mode === 'agent' && initial) ? (
        <label className="flex flex-col gap-1.5 text-meta font-medium">
          Agent instructions
          <Textarea rows={3} value={prompt} onChange={event => setPrompt(event.target.value)} />
          {mode === 'script-agent'
            ? <span className="font-normal text-muted-foreground">Use {'{{script.output}}'} to place the script’s output in the prompt.</span>
            : <span className="font-normal text-muted-foreground">Remove any script placeholders from the agent instructions.</span>}
        </label>
      ) : null}
      {routine.on && prepareChanged && prepare ? <p className="text-meta text-muted-foreground">Saving pauses this routine until you approve the script.</p> : null}
      {workflowChanged && initialWorkflow === OWN_STEPS ? <p className="text-meta text-muted-foreground">Saving replaces its steps with this workflow.</p> : null}
      {workflowChanged && workflow === OWN_STEPS ? <p className="text-meta text-muted-foreground">Saving copies the workflow’s steps into this routine.</p> : null}
      {error ? <p role="alert" className="text-meta text-danger">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button size="sm" onClick={() => void save()} disabled={saving || actions.busy || !valid || (!prepareChanged && !promptChanged && !workflowChanged)}>{workflowChanged && initialWorkflow === OWN_STEPS ? 'Replace steps' : 'Save action'}</Button>
      </div>
    </div>
  )
}

export function useRoutineRunLog(routine: Routine, workspaceId: string) {
  const source = routine.source.kind === 'automation' && routine.source.automationKind === 'schedule' ? routine.source : null
  const projectId = source?.projectId
  const automationId = source?.automationId
  const client = useQueryClient()
  const key = useMemo(() => [projectId, 'automation-log', automationId] as const, [projectId, automationId])
  const log = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getAutomationLog(source!.automationId, { signal }, source!.projectId),
    enabled: !!source && routine.runs.length > 0,
    networkMode: 'always',
  })
  useEffect(() => {
    if (!projectId || !automationId) return
    return onWorkspaceEvent((name, payload) => {
      if (name !== 'automation-change') return
      const change = payload as { project?: string; automationId?: string }
      if (change.project === projectId && change.automationId === automationId) void client.invalidateQueries({ queryKey: key })
    })
  }, [projectId, automationId, key, client])
  const retry = useMutation({
    mutationFn: (receipt: string) => retryAutomationReceipt(receipt, source!.projectId),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: goalQueryKeys.routines(workspaceId) }),
      ])
    },
    onError: (cause) => toast(cause instanceof Error ? cause.message : 'Could not retry this round.', { tone: 'danger' }),
  })
  const rows = useMemo(() => {
    const records = new Map<string, AutomationLogRecord>()
    for (const row of log.data?.records ?? []) {
      const id = row.runId ? `run:${row.runId}` : `log:${row.seq}`
      if (!records.has(id)) records.set(id, row)
    }
    return records
  }, [log.data])
  const receipts = useMemo(() => retryableAutomationRows(log.data), [log.data])
  return { log, retry, rows, receipts }
}
