import { useQueryClient } from '@tanstack/react-query'
import { ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, Loader2Icon, PlayIcon, SparkleIcon, SquareIcon, XIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { DEFAULT_AGENT_ACCOUNT_ID, type Runner, type RoutineScriptImprovement, type RoutineScriptRun } from '@open-mercato/cezar-api-client'

import {
  discardRoutineScriptChange,
  improveRoutineScript,
  keepRoutineScriptChange,
  runRoutineScript,
  scriptRunKeys,
  stopRoutineScriptRun,
  switchRoutineScriptAgent,
  useInvalidateRoutineScripts,
  useRoutineScriptAgentChoices,
  useRoutineScriptRuns,
} from '@/api/routine-scripts'
import { useAgentAccounts } from '@/api/agent-accounts'
import { useProviderStatus } from '@/api/queries'
import { PickerPill } from '@/components/picker-pill'
import { SyntaxDiff } from '@/components/syntax-diff'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { toast } from '@/components/ui/toaster'
import { langForScript } from '@/lib/lang-for-script'
import { usableRunners } from '@/lib/provider-status'
import { cn } from '@/lib/utils'

import { newViewTaskPath } from './paths'

/** Run and Edit with agent on the Scripts page (design 2026-12-21 scripts-run-improve, Layout A, entry variant 2). */

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : 'That did not work')
const seconds = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`)
const ago = (at: string, now: number) => {
  const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000))
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  return new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** A JSON list on stdout, read as the items the routine's agent would get. */
export function runItems(stdout: string): Array<{ key: string; title: string; note?: string }> | null {
  const text = stdout.trim()
  if (!text.startsWith('[')) return null
  try {
    const value: unknown = JSON.parse(text)
    if (!Array.isArray(value)) return null
    return value.map((item, index) => {
      if (item === null || typeof item !== 'object') return { key: '', title: String(item) }
      const row = item as Record<string, unknown>
      const pick = (...names: string[]) => names.map((name) => row[name]).find((v) => typeof v === 'string' || typeof v === 'number')
      const id = pick('number', 'id', 'key')
      const title = pick('title', 'name', 'summary', 'url') ?? JSON.stringify(item)
      const note = pick('reason', 'state', 'status')
      return { key: id === undefined ? `${index + 1}` : `${typeof id === 'number' ? '#' : ''}${id}`, title: String(title), ...(note !== undefined ? { note: String(note) } : {}) }
    })
  } catch {
    return null
  }
}

/** The verdict line: what the routine would do with this output, or how a plain run ended. */
export function runHeadline(run: RoutineScriptRun): { text: string; tone: 'ok' | 'quiet' | 'bad' | 'busy' } {
  if (run.status === 'running') return { text: 'Running…', tone: 'busy' }
  if (run.status === 'stopped') return { text: run.error ?? 'Stopped', tone: 'quiet' }
  if (run.status === 'error' || !run.result) return { text: run.error ?? 'It could not run', tone: 'bad' }
  const result = run.result
  if (result.timedOut) return { text: `Timed out after ${seconds(result.durationMs)}`, tone: 'bad' }
  if (!run.gate) return result.exitCode === 0 ? { text: 'Ran without errors', tone: 'ok' } : { text: `Failed with exit ${result.exitCode}`, tone: 'bad' }
  if (result.verdict === 'failed') return { text: `Failed: the routine would stop here (exit ${result.exitCode})`, tone: 'bad' }
  if (!result.agentStarts) return { text: 'Would skip the agent: nothing to do', tone: 'quiet' }
  const items = runItems(result.stdout)
  return { text: items ? `Would start the agent with ${items.length} ${items.length === 1 ? 'item' : 'items'}` : 'Would start the agent', tone: 'ok' }
}

const DOT: Record<'ok' | 'quiet' | 'bad' | 'busy', string> = { ok: 'bg-success', quiet: 'bg-muted-foreground', bad: 'bg-danger', busy: 'bg-primary animate-pulse' }

function Disclosure({ label, children, slot }: { label: string; children: ReactNode; slot?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div data-slot={slot} className="min-w-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 text-meta text-muted-foreground hover:text-foreground">
        {open ? <ChevronDownIcon className="size-3.5" aria-hidden="true" /> : <ChevronRightIcon className="size-3.5" aria-hidden="true" />}{label}
      </button>
      {open ? <div className="mt-1.5">{children}</div> : null}
    </div>
  )
}

const OUTPUT = 'max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted px-3 py-2 font-mono text-xs leading-[1.6] [font-variant-ligatures:none]'

/** One test run: verdict first, the items it found, then its output and how it ran. */
export function ScriptRunCard({ run, projectId, onAgain, onFix, onDismiss, label }: {
  run: RoutineScriptRun; projectId: string; onAgain?: () => void; onFix?: (request: string) => void; onDismiss?: () => void; label?: string
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (run.status !== 'running') return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [run.status])
  const client = useQueryClient()
  const headline = runHeadline(run)
  const result = run.result
  const items = result && run.gate && result.agentStarts ? runItems(result.stdout) : null
  const failed = headline.tone === 'bad'
  const elapsed = now - Date.parse(run.startedAt)
  const timesOut = new Date(Date.parse(run.startedAt) + run.timeoutSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const stop = async () => {
    try { await stopRoutineScriptRun(projectId, run.id) } catch (cause) { toast(errorText(cause), { tone: 'danger' }) }
    void client.invalidateQueries({ queryKey: scriptRunKeys.runs(projectId, run.path) })
  }
  return (
    <section data-slot="script-run-card" data-status={run.status} data-tone={headline.tone} aria-live="polite" className="flex flex-col gap-2 rounded-xl border border-border px-3.5 py-3">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="min-w-[min(14rem,100%)] flex-1 font-medium">
          <span className={cn('mr-2 inline-block size-2 -translate-y-px rounded-full', DOT[headline.tone])} aria-hidden="true" />{label ? <span className="text-muted-foreground">{label} · </span> : null}{headline.text}</span>
        <span className="text-meta text-muted-foreground">
          {run.status === 'running' ? `${seconds(elapsed)} · times out at ${timesOut}` : result ? `${seconds(result.durationMs)} · exit ${result.exitCode} · ${ago(run.finishedAt ?? run.startedAt, now)}` : ago(run.startedAt, now)}
        </span>
        {onDismiss && run.status !== 'running' ? (
          <button type="button" aria-label="Hide this run" className="self-center text-muted-foreground hover:text-foreground" onClick={onDismiss}><XIcon className="size-3.5" aria-hidden="true" /></button>
        ) : null}
      </header>
      {result?.summary && failed ? <p className="text-meta text-danger">{result.summary}</p> : null}
      {items?.length ? (
        <ul data-slot="script-run-items" className="flex flex-col">
          {items.slice(0, 10).map((item, index) => (
            <li key={index} className="flex items-baseline gap-3 border-t border-border py-1.5 text-ui first:border-t-0">
              {item.key ? <span className="shrink-0 font-mono text-meta text-muted-foreground">{item.key}</span> : null}
              <span className="min-w-0 flex-1 truncate">{item.title}</span>
              {item.note ? <span className="shrink-0 text-meta text-muted-foreground">{item.note}</span> : null}
            </li>
          ))}
          {items.length > 10 ? <li className="pt-1 text-meta text-muted-foreground">and {items.length - 10} more</li> : null}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        {result ? (
          <Disclosure label="Output" slot="script-run-output">
            {result.stdout ? <pre className={OUTPUT}>{result.stdout}</pre> : <p className="text-meta text-muted-foreground">It printed nothing on stdout.</p>}
            {result.stderr ? <pre className={cn(OUTPUT, 'mt-1.5 text-muted-foreground')}>{result.stderr}</pre> : null}
          </Disclosure>
        ) : null}
        <Disclosure label="How it ran" slot="script-run-how">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-meta">
            <dt className="text-muted-foreground">Command</dt><dd className="break-all font-mono">{run.command}</dd>
            <dt className="text-muted-foreground">As</dt><dd>{run.automationName ? `${run.gate ? 'the gate of ' : 'a step of '}“${run.automationName}”` : 'no routine (default settings)'}</dd>
            <dt className="text-muted-foreground">Where</dt><dd>{run.cwd}</dd>
            <dt className="text-muted-foreground">Version</dt><dd>{run.draft ? 'unsaved draft' : run.sha ? `commit ${run.sha.slice(0, 8)}` : 'the saved script'}</dd>
            <dt className="text-muted-foreground">Timeout</dt><dd>{run.timeoutSec} s</dd>
          </dl>
          <p className="mt-1 text-meta text-muted-foreground">A test run starts no agent and does not count as a routine run. Secrets in the output are masked.</p>
        </Disclosure>
        <span className="flex-1" />
        {run.status === 'running' ? <Button size="sm" variant="ghost" data-slot="script-run-stop" onClick={() => void stop()}><SquareIcon aria-hidden="true" />Stop</Button> : null}
        {failed && onFix ? (
          <Button size="sm" variant="outline" data-slot="script-run-fix" onClick={() => onFix(`Fix it: it ${result?.timedOut ? 'timed out' : `failed with exit ${result?.exitCode ?? '?'}`}${result?.summary ? `: ${result.summary}` : run.error ? `: ${run.error}` : ''}`)}>
            <SparkleIcon aria-hidden="true" />Ask the agent to fix it
          </Button>
        ) : null}
        {run.status !== 'running' && onAgain ? <Button size="sm" variant="ghost" data-slot="script-run-again" onClick={onAgain}><PlayIcon aria-hidden="true" />Run again</Button> : null}
      </div>
    </section>
  )
}

/** Start a test run and refresh the script's runs. */
export function useStartScriptRun(projectId: string, path: string) {
  const client = useQueryClient()
  const [pending, setPending] = useState(false)
  const start = async (input: { sha?: string; content?: string; automationId?: string; taskId?: string } = {}) => {
    setPending(true)
    try {
      const { runId } = await runRoutineScript(projectId, { path, ...input })
      await client.invalidateQueries({ queryKey: scriptRunKeys.runs(projectId, path) })
      return runId
    } catch (cause) {
      toast(errorText(cause), { tone: 'danger' })
      return undefined
    } finally {
      setPending(false)
    }
  }
  return { start, pending }
}

/** A run picked by id from the script's kept runs. */
export function useScriptRun(projectId: string, path: string, runId: string | null | undefined) {
  const runs = useRoutineScriptRuns(projectId, path, !!runId)
  return runId ? runs.data?.runs.find((run) => run.id === runId) : undefined
}

/** Run: one click, or a small menu when several routines run the script. */
export function RunButton({ routines, pending, onRun, compact }: {
  routines: ReadonlyArray<{ id: string; name: string }>; pending: boolean; onRun: (automationId?: string) => void; compact?: boolean
}) {
  const icon = pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <PlayIcon aria-hidden="true" />
  const label = <span className={cn(compact && 'max-sm:sr-only')}>Run</span>
  if (routines.length > 1) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline" data-slot="script-run" disabled={pending} aria-label="Run as…">{icon}{label}</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {routines.map((routine) => <DropdownMenuItem key={routine.id} onSelect={() => onRun(routine.id)}>Run as “{routine.name}”</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  return <Button size="sm" variant="outline" data-slot="script-run" disabled={pending} aria-label="Run" onClick={() => onRun(routines[0]?.id)}>{icon}{label}</Button>
}

/** A reset time: just the time today, else with its day, so tomorrow never reads as later today. */
export function resetTime(at: string, now = new Date()): string {
  const when = new Date(at)
  const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return when.toDateString() === now.toDateString() ? time : `${when.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`
}

type AgentChoice = { runner: Runner; account: string }
const choiceKey = (choice: AgentChoice) => `${choice.runner}:${choice.account}`

/** Runner · account labels and limits for the script agent picker, from the same accounts every runner pill reads. */
function useScriptAgentRows(projectId: string, automationId: string | undefined, { withAutomatic, extraRunner }: { withAutomatic: boolean; extraRunner?: Runner | undefined }) {
  const providers = useProviderStatus()
  const { accounts, repoAccount } = useAgentAccounts()
  const choices = useRoutineScriptAgentChoices(projectId, automationId, withAutomatic)
  const usable = usableRunners(providers.data)
  const runners = extraRunner && !usable.includes(extraRunner) ? [extraRunner, ...usable] : usable
  const label = (runner: Runner, account: string) =>
    accounts.find((entry) => entry.provider === runner && entry.id === account)?.label ?? account
  const limitOf = (runner: Runner, account: string) =>
    choices.data?.limits.find((limit) => limit.runner === runner && limit.agentProfile === account)?.until
  const rows = runners.flatMap((runner) => {
    const logins = accounts.filter((entry) => entry.provider === runner)
    const ids = logins.length ? logins.map((entry) => entry.id) : [DEFAULT_AGENT_ACCOUNT_ID]
    return ids.map((account) => {
      const until = limitOf(runner, account)
      return {
        value: choiceKey({ runner, account }),
        label: `${runner} · ${label(runner, account)}`,
        desc: until ? `Out of limits · resumes ${resetTime(until)}` : logins.find((entry) => entry.id === account)?.configDir,
      }
    })
  })
  const automatic = choices.data?.automatic
  const automaticLabel = automatic ? `${automatic.runner} · ${accounts.some((entry) => entry.provider === automatic.runner && entry.id === automatic.agentProfile) ? label(automatic.runner, automatic.agentProfile) : automatic.agentProfile}` : undefined
  const accountOf = (runner: Runner) => repoAccount?.[runner] ?? DEFAULT_AGENT_ACCOUNT_ID
  return { rows, runners, label, accountOf, automaticLabel, automaticModel: automatic?.model }
}

/** "Agent: runner · account": which account runs the edit, with Automatic naming the one it would pick now. */
function ScriptAgentPicker({ rows, value, automaticLabel, model, onPick, disabled, slot }: {
  rows: ReadonlyArray<{ value: string; label: string; desc?: string }>
  /** `null` is Automatic; omit `automaticLabel` to offer no Automatic row. */
  value: AgentChoice | null
  automaticLabel?: string | null
  model?: string
  onPick: (choice: AgentChoice | null) => void
  disabled?: boolean
  slot: string
}) {
  const automatic = automaticLabel === undefined ? [] : [{
    value: '', label: automaticLabel ? `Automatic (${automaticLabel})` : 'Automatic',
    desc: 'Routed like a workspace task: skips accounts out of limits, Main before Backup',
  }]
  const options = [...automatic, ...rows]
  const selected = value ? choiceKey(value) : ''
  const shown = options.find((option) => option.value === selected)?.label ?? (value ? `${value.runner} · ${value.account}` : 'Automatic')
  return (
    <span data-slot={slot} className="inline-flex min-w-0 items-center gap-1.5">
      <span className="shrink-0 text-meta text-muted-foreground">Agent</span>
      <PickerPill slot="script-agent-pill" ariaLabel="Agent" label={model ? `${shown} · ${model}` : shown} hint={model ? `${shown} · ${model}` : shown}
        value={selected} options={options} disabled={disabled} className="max-w-[18rem]"
        onPick={(next) => {
          if (!next) return onPick(null)
          const at = next.indexOf(':')
          onPick({ runner: next.slice(0, at) as Runner, account: next.slice(at + 1) })
        }} />
    </span>
  )
}

/** Switch agent on a live round: another runner or account picks up the conversation. */
function ScriptAgentSwitch({ projectId, improvement, automationId }: { projectId: string; improvement: RoutineScriptImprovement; automationId?: string }) {
  const current = improvement.agent
  // No Automatic row on a live round: only the limits are asked for.
  const agents = useScriptAgentRows(projectId, automationId, { withAutomatic: false, extraRunner: current?.runner })
  const invalidate = useInvalidateRoutineScripts()
  const [busy, setBusy] = useState(false)
  if (!current || agents.runners.length === 0) return null
  const on: AgentChoice = { runner: current.runner, account: current.agentProfile ?? agents.accountOf(current.runner) }
  const switchTo = async (choice: AgentChoice | null) => {
    // The account it is already on changes nothing: no restart.
    if (!choice || choiceKey(choice) === choiceKey(on)) return
    setBusy(true)
    try {
      await switchRoutineScriptAgent(projectId, improvement.taskId, { runner: choice.runner, agentProfile: choice.account })
      toast(`Switched to ${choice.runner} · ${agents.label(choice.runner, choice.account)}. The agent picks up where it left off.`)
      await invalidate()
    } catch (cause) {
      toast(errorText(cause), { tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }
  return <ScriptAgentPicker slot="script-improve-agent" rows={agents.rows} value={on} model={current.model} disabled={busy} onPick={(choice) => void switchTo(choice)} />
}

/** The one-line "Describe a change…" box Edit with agent opens in place, already focused. */
export function EditWithAgentBox({ projectId, path, automationId, fromTaskId, initial, onClose, onStarted }: {
  projectId: string; path: string; automationId?: string; fromTaskId?: string; initial?: string; onClose: () => void; onStarted?: (taskId: string) => void
}) {
  const [request, setRequest] = useState(initial ?? '')
  const [pending, setPending] = useState(false)
  // Automatic (null) routes the task like a workspace task: limits, Main before Backup, the account's model.
  const [pick, setPick] = useState<AgentChoice | null>(null)
  const agents = useScriptAgentRows(projectId, automationId, { withAutomatic: true })
  const input = useRef<HTMLInputElement>(null)
  const invalidate = useInvalidateRoutineScripts()
  useEffect(() => {
    setRequest(initial ?? '')
    input.current?.focus()
  }, [initial])
  const submit = async () => {
    if (!request.trim() || pending) return
    setPending(true)
    try {
      const agent = pick ? { runner: pick.runner, agentProfile: pick.account } : undefined
      const { taskId } = await improveRoutineScript(projectId, { path, request: request.trim(), ...(automationId ? { automationId } : {}), ...(fromTaskId ? { fromTaskId } : {}), ...(agent ? { agent } : {}) })
      toast('The agent is on it. Its change waits here for you.')
      await invalidate()
      onStarted?.(taskId)
      onClose()
    } catch (cause) {
      toast(errorText(cause), { tone: 'danger' })
    } finally {
      setPending(false)
    }
  }
  return (
    <form data-slot="script-edit-agent-box" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border bg-card py-1 pl-2.5 pr-1 focus-within:border-ring" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <SparkleIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
      <Input ref={input} aria-label="Describe a change" placeholder="Describe a change, e.g. “also skip drafts”"
        className="h-8 min-w-[10rem] flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
        value={request} onChange={(event) => setRequest(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') onClose() }} />
      {agents.runners.length ? (
        <ScriptAgentPicker slot="script-edit-agent-engine" rows={agents.rows} value={pick} automaticLabel={agents.automaticLabel ?? null}
          model={pick ? undefined : agents.automaticModel} onPick={setPick} disabled={pending} />
      ) : null}
      <Button size="sm" type="submit" disabled={!request.trim() || pending} aria-label="Edit with agent">
        {pending ? <Loader2Icon className="animate-spin" aria-hidden="true" /> : <SparkleIcon className="sm:hidden" aria-hidden="true" />}<span className="max-sm:sr-only">Edit with agent</span>
      </Button>
      <Button size="sm" type="button" variant="ghost" aria-label="Close" onClick={onClose}><XIcon aria-hidden="true" /></Button>
    </form>
  )
}

/** The agent's round on this script: working, waiting on you, or a change to keep or discard. */
export function ScriptImprovePanel({ projectId, improvement, onChangeFurther }: {
  projectId: string; improvement: RoutineScriptImprovement; onChangeFurther: () => void
}) {
  const invalidate = useInvalidateRoutineScripts()
  const { accounts, repoAccount } = useAgentAccounts()
  const [message, setMessage] = useState(improvement.request.split('\n')[0]!.slice(0, 200))
  const [busy, setBusy] = useState<'keep' | 'discard' | null>(null)
  const { start, pending } = useStartScriptRun(projectId, improvement.path)
  const runs = useRoutineScriptRuns(projectId, improvement.path, improvement.status === 'ready')
  const draftRun = runs.data?.runs.find((run) => run.taskId === improvement.taskId && run.draft)
  const lastRun = runs.data?.runs.find((run) => !run.draft)
  // The agent's version runs only on a click: for a gate it is the routine's real prepare (review of #3062).
  const testing = pending || draftRun?.status === 'running'
  const testRun = () => void start({ content: improvement.draft, taskId: improvement.taskId })
  const act = async (how: 'keep' | 'discard') => {
    setBusy(how)
    try {
      if (how === 'keep') await keepRoutineScriptChange(projectId, improvement.taskId, improvement.draftSha256 ?? '', message.trim() || undefined)
      else await discardRoutineScriptChange(projectId, improvement.taskId)
      toast(how === 'keep' ? 'Kept. The change is in the script’s history.' : 'Discarded. The script is unchanged.')
      await invalidate()
    } catch (cause) {
      toast(errorText(cause), { tone: 'danger' })
    } finally {
      setBusy(null)
    }
  }
  const task = <Link className="inline-flex items-center gap-1 text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" to={newViewTaskPath(projectId, improvement.taskId)}>Open task<ExternalLinkIcon className="size-3" aria-hidden="true" /></Link>
  if (improvement.status === 'working' || improvement.status === 'waiting') {
    const on = improvement.agent
    const account = on ? on.agentProfile ?? repoAccount?.[on.runner] ?? DEFAULT_AGENT_ACCOUNT_ID : undefined
    const agentName = on && account ? `${on.runner} · ${accounts.find((entry) => entry.provider === on.runner && entry.id === account)?.label ?? account}` : 'Its account'
    const headline = improvement.limitResetsAt ? `${agentName} is out of limits`
      : improvement.retryAt ? 'Retrying after a provider error'
        : improvement.status === 'working' ? 'Agent working' : 'The agent needs you'
    const detail = improvement.limitResetsAt ? `resumes ${resetTime(improvement.limitResetsAt)}, or switch the agent`
      : improvement.retryAt ? `next try ${resetTime(improvement.retryAt)}`
        : improvement.request
    return (
      <section data-slot="script-improve" data-status={improvement.status} className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-3.5 py-2.5 text-meta">
        {improvement.status === 'working' ? <Loader2Icon className="size-3.5 animate-spin text-primary" aria-hidden="true" /> : <span className="size-2 rounded-full bg-warning" aria-hidden="true" />}
        <span className="min-w-[min(14rem,100%)] flex-1"><span className="font-medium">{headline}</span>
          <span className="text-muted-foreground"> · {detail}</span></span>
        <ScriptAgentSwitch projectId={projectId} improvement={improvement} />
        {task}
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void act('discard')}>Stop and discard</Button>
      </section>
    )
  }
  if (improvement.status !== 'ready') {
    return (
      <section data-slot="script-improve" data-status={improvement.status} className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-3.5 py-2.5 text-meta">
        <span className="min-w-0 flex-1"><span className="font-medium">{improvement.status === 'failed' ? 'The agent stopped without a change' : 'The agent made no change'}</span>
          {improvement.summary ? <span className="text-muted-foreground"> · {improvement.summary}</span> : null}</span>
        {task}
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void act('discard')}>Dismiss</Button>
      </section>
    )
  }
  const lang = langForScript(improvement.path, improvement.draft ?? improvement.base)
  return (
    <section data-slot="script-improve" data-status="ready" className="flex flex-col gap-2.5 rounded-xl border border-primary/40 px-3.5 py-3">
      <header className="flex flex-wrap items-baseline gap-2">
        <SparkleIcon className="size-3.5 shrink-0 self-center text-primary" aria-hidden="true" />
        <span className="min-w-0 flex-1 font-medium">Change ready <span className="font-normal text-muted-foreground">· {improvement.request}</span></span>
        {task}
      </header>
      {improvement.summary ? <p className="text-meta text-muted-foreground">{improvement.summary}</p> : null}
      <SyntaxDiff before={improvement.base} after={improvement.draft ?? ''} lang={lang} slot="script-improve-diff" />
      {draftRun ? <ScriptRunCard run={draftRun} projectId={projectId} label="New output" onAgain={testRun} /> : (
        <p data-slot="script-improve-not-run" className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
          <span className="flex-1">The agent’s version has not run here yet. A test run runs it on this computer, like the routine would.</span>
          <Button size="sm" variant="outline" disabled={testing} onClick={testRun}><PlayIcon aria-hidden="true" />Test run this version</Button>
        </p>
      )}
      {draftRun && lastRun?.result && draftRun.result ? (
        <p data-slot="script-improve-compare" className="text-meta text-muted-foreground">Before: {runHeadline(lastRun).text.toLowerCase()} ({seconds(lastRun.result.durationMs)}, exit {lastRun.result.exitCode}).</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="Change message" className="h-8 min-w-[12rem] flex-1" value={message} onChange={(event) => setMessage(event.target.value)} />
        <Button size="sm" data-slot="script-improve-keep" disabled={!!busy} onClick={() => void act('keep')}>Keep</Button>
        <Button size="sm" variant="outline" data-slot="script-improve-discard" disabled={!!busy} onClick={() => void act('discard')}>Discard</Button>
        <Button size="sm" variant="ghost" onClick={onChangeFurther}><SparkleIcon aria-hidden="true" />Change it further</Button>
      </div>
    </section>
  )
}

/** The row's state on the closed list: an agent at work, or a change waiting for review. */
export function ImprovementBadge({ improvement, onReview }: { improvement: RoutineScriptImprovement | undefined; onReview: () => void }) {
  if (!improvement) return null
  if (improvement.status === 'working' || improvement.status === 'waiting') {
    return (
      <span data-slot="scripts-row-agent" data-status={improvement.status} className="inline-flex shrink-0 items-center gap-1.5 text-meta text-muted-foreground">
        <span className={cn('size-2 rounded-full', improvement.status === 'working' ? 'animate-pulse bg-primary' : 'bg-warning')} aria-hidden="true" />
        {improvement.status === 'working' ? 'Agent working' : 'Agent needs you'}
      </span>
    )
  }
  if (improvement.status !== 'ready') return null
  return (
    <button type="button" data-slot="scripts-row-review" onClick={onReview}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-primary/50 px-2.5 py-1 text-meta font-medium hover:bg-primary/10">
      <SparkleIcon className="size-3.5 text-primary" aria-hidden="true" />Change ready · Review
    </button>
  )
}
