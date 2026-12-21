import { createContext, useContext, useRef, useState } from 'react'

import { retryManagerConnectorCalls, useManagers, useUpdateManager } from '@/api/managers'
import { StatusDot, type StatusDotTone } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import type { ManagerConnectorFailureCause, ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

import { ConnectorsDialog } from './manager-connectors'

type ActionMessage = Extract<ManagerMessage, { kind: 'action' }>
type ConnectorCallMessage = ActionMessage & { action: Extract<ActionMessage['action'], { type: 'connector-call' }> }

/** Claude's own connector settings, where a claude.ai connector is reconnected or signed in again. */
export const CLAUDE_CONNECTOR_SETTINGS_URL = 'https://claude.ai/settings/connectors'

const isClaudeAi = (connector: string) => connector.startsWith('claude_ai_')

/** A connector-call card that failed for a cause cezar knows, so Retry can run the approved call again. */
export function retryableConnectorCall(message: ManagerMessage): message is ConnectorCallMessage {
  return message.kind === 'action' && message.action.type === 'connector-call' && message.status === 'failed' && message.connectorCall?.cause !== undefined
}

/**
 * For each run of cards between two user messages that failed the same way (same connector, same
 * cause): its last card's id → every card of the run. Only runs of two or more get "Retry all N".
 */
export function connectorRetryGroups(messages: readonly ManagerMessage[]): ReadonlyMap<string, readonly string[]> {
  const groups = new Map<string, string[]>()
  let turn = new Map<string, string[]>()
  const close = () => {
    for (const ids of turn.values()) if (ids.length > 1) groups.set(ids.at(-1)!, ids)
    turn = new Map()
  }
  for (const message of messages) {
    if (message.kind === 'user') close()
    if (!retryableConnectorCall(message)) continue
    const key = `${message.action.connector}\n${message.connectorCall!.cause}`
    turn.set(key, [...(turn.get(key) ?? []), message.id])
  }
  close()
  return groups
}

/** Filled by a chat that holds the whole list; a lone card (the Approvals page) offers its own Retry only. */
export const ConnectorRetryGroupsContext = createContext<ReadonlyMap<string, readonly string[]>>(new Map())

/** The header pill of a connector card in a retry's lifecycle, or `undefined` for the plain status. */
export function connectorCallStatus(message: ActionMessage): { tone: StatusDotTone; label: string } | undefined {
  const state = message.connectorCall
  if (message.action.type !== 'connector-call' || !state) return undefined
  if (message.status === 'running' && state.phase === 'checking') return { tone: 'violet', label: 'Checking connector…' }
  if (message.status === 'running' && state.phase === 'retrying') return { tone: 'violet', label: 'Retrying…' }
  if (message.status === 'done' && state.retries) return { tone: 'success', label: 'Done on retry' }
  if (message.status === 'failed' && state.retries) return { tone: 'danger', label: 'Still failing' }
  return undefined
}

type Fix = { label: string; href?: string }

function guidanceOf(cause: ManagerConnectorFailureCause, name: string, connector: string, tool: string, retried: boolean): { line: string; sub: string; fix?: Fix } {
  const claude = isClaudeAi(connector)
  const own: Fix = { label: 'Manager connectors' }
  switch (cause) {
    case 'loading':
      // Still "starting" after a retry may be a removed connector the server cannot tell apart: offer the settings too.
      return retried
        ? { line: `${name} was still starting when the call ran.`, sub: 'If it keeps failing, check it in the connector settings.', fix: claude ? { label: 'Open connector settings', href: CLAUDE_CONNECTOR_SETTINGS_URL } : own }
        : { line: `${name} was still starting when the call ran.`, sub: 'This usually clears in a few seconds.' }
    case 'disconnected':
      return claude
        ? { line: `${name} is disconnected.`, sub: 'Reconnect it in Claude’s connector settings, then retry.', fix: { label: 'Open connector settings', href: CLAUDE_CONNECTOR_SETTINGS_URL } }
        : { line: `${name} is disconnected.`, sub: 'Check it in this manager’s connectors, then retry.', fix: own }
    case 'auth':
      return { line: `${name} needs you to sign in again.`, sub: 'Its sign-in expired. Sign in, then retry.', fix: claude ? { label: 'Sign in again', href: CLAUDE_CONNECTOR_SETTINGS_URL } : own }
    case 'tool':
      return { line: `${name} no longer offers ${tool}.`, sub: 'Check the connector’s permissions in this manager’s settings.', fix: own }
  }
}

const fixClass = 'rounded-sm px-1 text-sm text-muted-foreground underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:min-h-10 max-md:text-left'

/**
 * The outcome line of a connector card that failed for a known cause (variant A, "Inline guidance"):
 * one sentence with its fix and Retry, a phase line while a retry runs, or `null` to keep the plain one.
 */
export function ConnectorCallGuidance({ managerId, message }: { managerId: string; message: ActionMessage }) {
  const groups = useContext(ConnectorRetryGroupsContext)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const manager = useManagers().data?.managers.find((entry) => entry.id === managerId)
  const { action } = message
  const state = message.connectorCall
  if (action.type !== 'connector-call' || !state) return null
  const name = action.connectorName ?? action.connector
  if (message.status === 'running' && state.phase) {
    return (
      <p data-slot="manager-connector-guidance" data-phase={state.phase} className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <StatusDot tone="violet" pulse className="mt-1 shrink-0" />
        <span>{state.phase === 'checking' ? `Checking that ${name} is connected…` : 'Running the same call again…'}</span>
      </p>
    )
  }
  if (message.status !== 'failed' || !state.cause) return null
  const guide = guidanceOf(state.cause, name, action.connector, action.tool, Boolean(state.retries))
  const all = groups.get(message.id)
  const retry = async (ids: readonly string[]) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      await retryManagerConnectorCalls(managerId, ids)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  const buttonClass = 'max-md:h-10 max-md:w-full max-md:justify-start'
  return (
    <div data-slot="manager-connector-guidance" data-cause={state.cause} className="flex flex-wrap items-center gap-2 max-md:flex-col max-md:items-stretch">
      <div className="flex min-w-0 flex-[1_1_16rem] items-start gap-1.5 max-md:flex-none">
        <StatusDot tone="danger" className="mt-1.5 shrink-0" />
        <p className="min-w-0 text-sm">
          {state.retries ? `Still failing. ${guide.line}` : guide.line}
          <span className="block text-xs text-muted-foreground">{guide.sub}</span>
        </p>
      </div>
      {guide.fix?.href ? (
        <a data-slot="manager-connector-fix" href={guide.fix.href} target="_blank" rel="noreferrer" className={fixClass}>{guide.fix.label} ↗</a>
      ) : guide.fix && manager ? (
        <button type="button" data-slot="manager-connector-fix" className={fixClass} onClick={() => setDialogOpen(true)}>{guide.fix.label}</button>
      ) : null}
      <Button size="sm" className={buttonClass} disabled={busy} onClick={() => void retry([message.id])}>Retry</Button>
      {all ? <Button size="sm" variant="outline" className={buttonClass} disabled={busy} onClick={() => void retry(all)}>Retry all {all.length}</Button> : null}
      {dialogOpen && manager ? <ManagerConnectorsDialog manager={manager} onClose={() => setDialogOpen(false)} /> : null}
    </div>
  )
}

function ManagerConnectorsDialog({ manager, onClose }: { manager: ManagerSummary; onClose: () => void }) {
  const update = useUpdateManager(manager.id)
  return <ConnectorsDialog manager={manager} open onOpenChange={(open) => { if (!open) onClose() }} onSave={(connectors) => update.mutateAsync({ connectors })} />
}
