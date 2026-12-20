import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toaster'
import { ApiError } from '@/api/client'
import { cn } from '@/lib/utils'
import { PROPOSAL_SCRIPT_CHANGED, type AutomationProposalScriptFile, type AutomationProposalScriptResponse, type PrepareTryResponse } from '@open-mercato/cezar-api-client'
import { getProposalScript, routineKeys, tryProposalScript } from './routines-source'

/** One run of a proposal's script from the Cost card, kept while the card is open. */
export interface ProposalScriptRun {
  at: string
  result?: PrepareTryResponse
  error?: string
  /** Refused: the proposal or its files moved since the script was shown. */
  stale?: true
}

const CODE_CLIP_LINES = 16
const OUTPUT_CLIP_LINES = 200

export function proposalScriptQueryKey(projectId: string, automationId: string, createdAt: string) {
  return [...routineKeys.proposal(projectId, automationId), 'script', createdAt] as const
}

export function useProposalScript(projectId: string, automationId: string, createdAt: string, enabled: boolean) {
  return useQuery({
    queryKey: proposalScriptQueryKey(projectId, automationId, createdAt),
    queryFn: () => getProposalScript(projectId, automationId),
    enabled,
    staleTime: 60_000,
  })
}

/** The files a proposal's command runs, each collapsible, clipped to a screenful. */
export function ProposalScriptFiles({ script, loading, error }: { script?: AutomationProposalScriptResponse; loading: boolean; error?: string }) {
  if (loading) {
    return (
      <div data-slot="proposal-script-loading" aria-busy="true" className="mt-1.5 flex flex-col gap-1.5 rounded-md border border-border bg-muted/50 p-2.5">
        {[70, 45, 85, 60].map((w) => <span key={w} className="h-2 animate-pulse rounded bg-muted" style={{ width: `${w}%` }} />)}
      </div>
    )
  }
  if (error) return <p data-slot="proposal-script-error" className="mt-1.5 text-xs text-muted-foreground">Can’t show the script’s files: {error}</p>
  if (!script?.files.length) return null
  return (
    <div data-slot="proposal-script-files" className="mt-1.5 flex flex-col gap-1.5">
      {script.files.map((file, index) => <ScriptFile key={file.path} file={file} defaultOpen={index === 0} />)}
      <p className="text-xs text-soft-foreground">
        {script.source === 'branch' ? <>Changes from the converter’s branch <code className="font-mono">{script.branch}</code> · not on main yet</> : 'From this project'}
        {script.files.some((f) => f.truncated) ? ' · first 64 KB' : ''}
      </p>
    </div>
  )
}

function ScriptFile({ file, defaultOpen }: { file: AutomationProposalScriptFile; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const [all, setAll] = useState(false)
  const lines = file.content.replace(/\n$/, '').split('\n')
  const shown = all ? lines : lines.slice(0, CODE_CLIP_LINES)
  return (
    <div data-slot="proposal-script-file" className="overflow-hidden rounded-md border border-border bg-muted/50">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 bg-muted/60 px-2.5 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted"
      >
        <span aria-hidden className={cn('inline-block transition-transform', open && 'rotate-90')}>▸</span>
        <code className="min-w-0 truncate font-mono text-foreground">{file.path}</code>
        <span className="ml-auto shrink-0">
          {lines.length} {lines.length === 1 ? 'line' : 'lines'}
          <span className="max-sm:hidden">{file.calledBy ? ' · called by the script' : ' · named in the command'}</span>
        </span>
      </button>
      {open ? (
        <>
          <pre data-slot="proposal-script-code" className="overflow-x-auto px-2.5 py-1.5 font-mono text-xs leading-relaxed">
            {shown.map((line, i) => (
              <div key={i} className="flex gap-3">
                <span aria-hidden className="w-6 shrink-0 text-right text-soft-foreground select-none">{i + 1}</span>
                <span className="whitespace-pre">{line || ' '}</span>
              </div>
            ))}
          </pre>
          {lines.length > CODE_CLIP_LINES ? (
            <div className="border-t border-border py-1 text-center">
              <button type="button" className="text-xs text-primary hover:underline" onClick={() => setAll((v) => !v)}>
                {all ? 'Show less' : `Show all ${lines.length} lines`}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const seconds = (ms: number) => ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 1000).toFixed(1)} s`

function itemCount(stdout: string): number | undefined {
  try {
    const value: unknown = JSON.parse(stdout)
    return Array.isArray(value) ? value.length : undefined
  } catch {
    return undefined
  }
}

function verdictOf(run: ProposalScriptRun): { tone: 'work' | 'nothing' | 'failed'; title: string; detail: string; short: string } {
  if (run.error || !run.result) return { tone: 'failed', title: 'Could not run the script', detail: run.error ?? '', short: 'could not run' }
  const r = run.result
  if (r.verdict === 'nothing') return { tone: 'nothing', title: 'Nothing to do — the agent would not start', detail: 'The script exited 0 and printed nothing.', short: 'nothing to do, no agent' }
  if (r.verdict === 'failed') {
    const title = r.timedOut ? 'Timed out' : `Failed with exit code ${r.exitCode}`
    return {
      tone: 'failed',
      title: `${title}${r.agentStarts ? ' — the agent would start' : ''}`,
      detail: r.agentStarts ? 'A failing script hands the agent the prompt and the error.' : (r.summary ?? ''),
      short: `${r.timedOut ? 'timed out' : `exit ${r.exitCode}`}${r.agentStarts ? ', agent would start' : ''}`,
    }
  }
  const items = itemCount(r.stdout)
  return {
    tone: 'work',
    title: r.agentStarts ? 'The agent would start' : 'The script found work',
    detail: items !== undefined ? `The script printed ${items} ${items === 1 ? 'item' : 'items'}.` : 'The script printed output.',
    short: `${items !== undefined ? `${items} ${items === 1 ? 'item' : 'items'}` : 'found work'}${r.agentStarts ? ', agent would start' : ''}`,
  }
}

const DOT: Record<'work' | 'nothing' | 'failed', string> = { work: 'bg-success', nothing: 'bg-muted-foreground', failed: 'bg-danger' }

/** The last run, one quiet line under the script; it reopens the result. */
export function ProposalScriptLastRun({ run, running, onOpen }: { run?: ProposalScriptRun; running: boolean; onOpen: () => void }) {
  if (running) {
    return (
      <p data-slot="proposal-script-last-run" className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <span className="size-2 animate-pulse rounded-full bg-primary" /> Running the script… <button type="button" className="text-primary hover:underline" onClick={onOpen}>View</button>
      </p>
    )
  }
  if (!run) return null
  const v = verdictOf(run)
  return (
    <p data-slot="proposal-script-last-run" className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
      <span className={cn('size-2 rounded-full', DOT[v.tone])} />
      <span>Ran {clock(run.at)} · {v.short}{run.result ? ` · ${seconds(run.result.durationMs)}` : ''}</span>
      <button type="button" className="text-primary hover:underline" onClick={onOpen}>View result</button>
    </p>
  )
}

/**
 * "Run script" (the Cost card): shows the exact command and where it runs, runs it once on an
 * explicit click, and shows whether the agent would start. Nothing is applied and no agent starts.
 */
export function RunProposalScriptDialog({
  open,
  onOpenChange,
  script,
  sideEffects,
  runs,
  onRun,
  running,
  onReload,
  reloading = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  script: AutomationProposalScriptResponse
  sideEffects: boolean
  runs: ProposalScriptRun[]
  onRun: (replay: boolean) => void
  running: boolean
  /** Reads the script again after a try was refused because it changed. */
  onReload: () => void
  reloading?: boolean
}) {
  const [replay, setReplay] = useState(true)
  const [picked, setPicked] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const current = runs[Math.min(picked, runs.length - 1)]
  const showResult = !running && !confirming && Boolean(current)
  const stale = showResult && current?.stale
  const run = () => { setPicked(0); setConfirming(false); onRun(sideEffects && replay) }
  const reload = () => { setConfirming(true); onReload() }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="proposal-script-run" className="flex max-h-[90dvh] flex-col gap-3 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-base">Run script</DialogTitle>
          <DialogDescription className="text-xs">Runs the script once, the way the routine would. No agent starts and nothing is applied.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {running ? <RunningPane script={script} /> : stale ? (
            <div data-slot="proposal-script-stale" role="alert" className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
              <p className="font-medium">The script changed since you opened it.</p>
              <p className="text-muted-foreground">Nothing ran. Reload it, read the new version, then run it.</p>
            </div>
          ) : showResult && current ? (
            <ResultPane run={current} command={script.command} />
          ) : (
            <ConfirmPane script={script} sideEffects={sideEffects} replay={replay} onReplay={setReplay} />
          )}
          {!running && runs.length > 1 ? (
            <div data-slot="proposal-script-history" className="mt-3 flex flex-wrap items-center gap-1.5 text-xs text-soft-foreground">
              This session:
              {runs.map((r, i) => (
                <button
                  key={r.at}
                  type="button"
                  aria-current={i === picked || undefined}
                  onClick={() => setPicked(i)}
                  className={cn('inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-muted-foreground', i === picked && 'border-primary text-foreground')}
                >
                  <span className={cn('size-1.5 rounded-full', DOT[verdictOf(r).tone])} />{clock(r.at)}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <DialogFooter className="gap-2 sm:items-center">
          {showResult && !stale ? <span className="mr-auto text-xs text-soft-foreground max-sm:hidden">Runs again with the same command and folder.</span> : null}
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>{showResult || running ? 'Close' : 'Cancel'}</Button>
          {stale ? (
            <Button size="sm" data-slot="proposal-script-reload" disabled={reloading} onClick={reload}>{reloading ? 'Reloading…' : 'Reload script'}</Button>
          ) : (
            <Button size="sm" data-slot="proposal-script-run-button" disabled={running || reloading} onClick={run}>
              {running ? 'Running…' : showResult ? 'Run again' : 'Run script'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ConfirmPane({ script, sideEffects, replay, onReplay }: { script: AutomationProposalScriptResponse; sideEffects: boolean; replay: boolean; onReplay: (v: boolean) => void }) {
  return (
    <div data-slot="proposal-script-confirm" className="flex flex-col gap-2.5">
      <div className="grid grid-cols-[88px_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-border bg-muted/40 p-3 text-xs">
        <span className="text-soft-foreground">Command</span>
        <code className="font-mono break-all">{script.command}</code>
        <span className="text-soft-foreground">Runs in</span>
        <span>
          {script.runsIn === 'project'
            ? <code className="font-mono break-all">{script.cwd}</code>
            : script.base
              ? <>A temporary checkout of <code className="font-mono">{script.base}</code> with the changes from <code className="font-mono">{script.cwd}</code> (the converter’s branch), removed after. Uncommitted edits in the project are not included</>
              : <>A temporary checkout of <code className="font-mono">{script.cwd}</code>{script.source === 'branch' ? ' (the converter’s branch)' : ''}, removed after</>}
        </span>
        <span className="text-soft-foreground">Environment</span>
        <span>
          The routine’s <code className="font-mono">CEZ_LAST_RUN_AT</code>, a scratch copy of <code className="font-mono">CEZ_STATE_DIR</code>
          {sideEffects && replay ? <>, <code className="font-mono">CEZ_REPLAY=1</code></> : null}
          {Object.entries(script.env).map(([name, value]) => (
            <code key={name} data-slot="proposal-script-env" className="block font-mono break-all">{name}={value}</code>
          ))}
        </span>
        <span className="text-soft-foreground">Stops after</span>
        <span>{seconds(script.timeoutSec * 1000)}</span>
      </div>
      {sideEffects ? (
        <div role="alert" className="flex flex-col gap-1.5 rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs">
          <p><b className="text-warning">This script changes things.</b> It promises to change nothing when <code className="font-mono">CEZ_REPLAY=1</code> is set; cezar can’t check that.</p>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={replay} onChange={(e) => onReplay(e.target.checked)} /> Pass <code className="font-mono">CEZ_REPLAY=1</code>
          </label>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">This runs code on this computer, with your sign-ins and network. Read the script first.</p>
    </div>
  )
}

function RunningPane({ script }: { script: AutomationProposalScriptResponse }) {
  return (
    <div data-slot="proposal-script-running" className="flex flex-col gap-2 py-2">
      <p className="flex items-center gap-2 text-sm font-medium">
        <span className="size-4 animate-spin rounded-full border-2 border-muted border-t-primary" /> Running…
      </p>
      <code className="font-mono text-xs break-all text-muted-foreground">{script.command}</code>
      <p className="text-xs text-soft-foreground">Output appears when the script exits (at most {seconds(script.timeoutSec * 1000)}). You can close this; the result stays on the card.</p>
    </div>
  )
}

function ResultPane({ run, command }: { run: ProposalScriptRun; command: string }) {
  const v = verdictOf(run)
  const r = run.result
  return (
    <div data-slot="proposal-script-result" data-verdict={r?.verdict ?? 'error'} className="flex flex-col gap-3">
      <div className={cn('flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 px-3 py-2.5', v.tone === 'failed' && 'border-danger/40 bg-danger/5')}>
        <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', DOT[v.tone])} />
        <div className="min-w-0">
          <p className="text-sm font-semibold">{v.title}</p>
          {v.detail ? <p className="text-xs text-muted-foreground">{v.detail}</p> : null}
        </div>
      </div>
      {r ? (
        <>
          <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span>exit <b className="font-medium text-foreground tabular-nums">{r.exitCode}</b></span>
            <span><b className="font-medium text-foreground tabular-nums">{seconds(r.durationMs)}</b></span>
            <span>ran <b className="font-medium text-foreground">{clock(run.at)}</b></span>
            <code className="font-mono break-all">{command}</code>
          </p>
          {r.stdout ? <OutputBlock title="Output · stdout" text={r.stdout} /> : r.verdict !== 'nothing' ? null : (
            <div>
              <p className="eyebrow text-soft-foreground">Output · stdout</p>
              <p className="mt-1 rounded-md border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
                No output. An empty output means there is nothing to do, so the agent does not start.
              </p>
            </div>
          )}
          {r.stderr ? (
            r.verdict === 'failed' ? <OutputBlock title="stderr" text={r.stderr} danger /> : (
              <details className="text-xs">
                <summary className="cursor-pointer text-muted-foreground">stderr</summary>
                <OutputBlock text={r.stderr} />
              </details>
            )
          ) : null}
          {r.prompt ? (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">Prompt the agent would get</summary>
              <OutputBlock text={r.prompt} />
            </details>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

function OutputBlock({ title, text, danger = false }: { title?: string; text: string; danger?: boolean }) {
  const [raw, setRaw] = useState(false)
  const [all, setAll] = useState(false)
  let pretty: string | undefined
  try { pretty = JSON.stringify(JSON.parse(text), null, 2) } catch { pretty = undefined }
  const body = pretty && !raw ? pretty : text
  const lines = body.split('\n')
  const shown = all ? body : lines.slice(0, OUTPUT_CLIP_LINES).join('\n')
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => toast('Copied'), () => toast('Could not copy', { tone: 'danger' }))
  }
  return (
    <div className="mt-1">
      <div className="mb-1 flex items-center gap-2">
        {title ? <span className="eyebrow text-soft-foreground">{title}</span> : null}
        <span className="text-xs text-soft-foreground">{lines.length.toLocaleString()} {lines.length === 1 ? 'line' : 'lines'}</span>
        <span className="flex-1" />
        {pretty ? (
          <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => setRaw((v) => !v)}>{raw ? 'Pretty' : 'Raw'}</button>
        ) : null}
        <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={copy}>Copy</button>
      </div>
      <pre className={cn('max-h-80 overflow-auto rounded-md border border-border bg-muted/50 px-2.5 py-2 font-mono text-xs whitespace-pre-wrap break-words', danger && 'text-danger')}>{shown}</pre>
      {lines.length > OUTPUT_CLIP_LINES ? (
        <button type="button" className="mt-1 text-xs text-primary hover:underline" onClick={() => setAll((v) => !v)}>
          {all ? `Show the first ${OUTPUT_CLIP_LINES} lines` : `Show all ${lines.length.toLocaleString()} lines`}
        </button>
      ) : null}
    </div>
  )
}

/** The runs and the mutation behind "Run script", held by the proposal card so a closed modal keeps them. */
export function useProposalScriptRuns(projectId: string, automationId: string) {
  const [runs, setRuns] = useState<ProposalScriptRun[]>([])
  const add = (run: Omit<ProposalScriptRun, 'at'>) => setRuns((prev) => [{ at: new Date().toISOString(), ...run }, ...prev].slice(0, 3))
  const mutation = useMutation({
    mutationFn: (input: { replay: boolean; version: string }) => tryProposalScript(projectId, automationId, input),
    onSuccess: (result) => add({ result }),
    onError: (err) => {
      const message = err instanceof Error ? err.message : 'The script could not run.'
      add(err instanceof ApiError && err.status === 409 && message === PROPOSAL_SCRIPT_CHANGED ? { error: message, stale: true } : { error: message })
    },
  })
  return { runs, run: (input: { replay: boolean; version: string }) => mutation.mutate(input), running: mutation.isPending }
}
