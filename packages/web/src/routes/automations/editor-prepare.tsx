import { useQuery } from '@tanstack/react-query'
import { PlayIcon, ShieldAlertIcon } from 'lucide-react'
import { useId, useState, type KeyboardEvent } from 'react'

import {
  PREPARE_AGENT_WHEN_LABELS,
  PREPARE_OUTPUT_DEFAULT_KB,
  PREPARE_OUTPUT_MAX_KB,
  PREPARE_TIMEOUT_DEFAULT_SEC,
  PREPARE_TIMEOUT_MAX_SEC,
  PREPARE_TIMEOUT_MIN_SEC,
  type AutomationScriptChange,
  type PrepareInput,
  type PrepareTryResponse,
} from '@open-mercato/cezar-api-client'
import { getAutomationScript, tryPrepareScript } from '@/api/client'
import { IntegerStepper } from '@/components/integer-stepper'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'

/** Variant A, "Pipeline" (spec 2026-12-15-automation-prepare-scripts): what runs on each occurrence. */
export type PrepareMode = 'agent' | 'script-agent' | 'script'

export function prepareModeOf(prepare: PrepareInput | null): PrepareMode {
  if (!prepare) return 'agent'
  return prepare.agentWhen === 'never' ? 'script' : 'script-agent'
}

const MODES: ReadonlyArray<{ value: PrepareMode; title: string; description: string }> = [
  { value: 'script-agent', title: 'Script → agent', description: 'A script checks first and hands its output to the agent. Nothing printed, no agent.' },
  { value: 'agent', title: 'Agent only', description: 'Every occurrence starts an agent task.' },
  { value: 'script', title: 'Script only', description: 'Runs the script and logs the result. No agent.' },
]

const GATES = ['output', 'always', 'failure'] as const

/** The prepare block a mode switch writes. Switching keeps what the user typed. */
export function withMode(prepare: PrepareInput | null, mode: PrepareMode, last: PrepareInput | null): PrepareInput | null {
  if (mode === 'agent') return null
  const base = prepare ?? last ?? { run: '' }
  if (mode === 'script') return { ...base, agentWhen: 'never' }
  const { agentWhen, ...rest } = base
  const gate = agentWhen === 'never' ? last?.agentWhen : agentWhen
  return gate && gate !== 'never' ? { ...rest, agentWhen: gate } : rest
}

export function EditorPrepare({ prepare, prompt, onChange, automationId, projectId, scriptChange, canEdit = true, compact, scriptModesOnly }: {
  prepare: PrepareInput | null
  prompt: string
  onChange: (prepare: PrepareInput | null) => void
  automationId?: string
  projectId?: string
  scriptChange?: AutomationScriptChange
  canEdit?: boolean
  compact?: boolean
  scriptModesOnly?: boolean
}) {
  const commandId = useId()
  const [last, setLast] = useState<PrepareInput | null>(prepare)
  const [trying, setTrying] = useState(false)
  const [tried, setTried] = useState<PrepareTryResponse | null>(null)
  const [tryError, setTryError] = useState<string | null>(null)
  const mode = prepareModeOf(prepare)
  const set = (next: Partial<PrepareInput>) => {
    if (!prepare) return
    const value = { ...prepare, ...next }
    setLast(value.agentWhen === 'never' ? { ...value, agentWhen: last?.agentWhen } : value)
    onChange(value)
  }
  const timeout = prepare?.timeoutSec ?? PREPARE_TIMEOUT_DEFAULT_SEC
  const maxKb = prepare?.maxOutputKb ?? PREPARE_OUTPUT_DEFAULT_KB

  const tryIt = async () => {
    if (!canEdit || !prepare?.run.trim()) return
    setTrying(true)
    setTryError(null)
    try {
      const input = { prepare, ...(automationId ? { automationId } : {}), ...(prompt.trim() && mode === 'script-agent' ? { prompt } : {}) }
      setTried(await (projectId ? tryPrepareScript(input, projectId) : tryPrepareScript(input)))
    } catch (error) {
      setTried(null)
      setTryError(error instanceof Error ? error.message : String(error))
    } finally {
      setTrying(false)
    }
  }

  const moveMode = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const offset = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1
      : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : 0
    if (!canEdit || !offset) return
    event.preventDefault()
    const next = (index + offset + MODES.length) % MODES.length
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus()
    onChange(withMode(prepare, MODES[next]!.value, last))
  }

  return (
    <div data-slot="editor-prepare" className="flex flex-col gap-4">
      {canEdit && scriptChange && automationId ? <ScriptChangeBanner automationId={automationId} projectId={projectId} change={scriptChange} /> : null}
      {!canEdit ? <p className="text-label text-muted-foreground">Edit and try prepare scripts in the local cockpit.</p> : null}
      {compact ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={mode} disabled={!canEdit} onValueChange={(value) => onChange(withMode(prepare, value as PrepareMode, last))}>
            <SelectTrigger aria-label={scriptModesOnly ? 'After the script' : 'What runs'} className="h-8 w-auto"><SelectValue /></SelectTrigger>
            <SelectContent>
              {MODES.filter(option => !scriptModesOnly || option.value !== 'agent').map(option => (
                <SelectItem key={option.value} value={option.value}>{option.title}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : <div role="radiogroup" aria-label="What runs" className="grid gap-2 sm:grid-cols-3">
        {MODES.map((option, index) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={mode === option.value}
            tabIndex={mode === option.value ? 0 : -1}
            disabled={!canEdit && mode !== option.value}
            data-mode={option.value}
            onClick={() => onChange(withMode(prepare, option.value, last))}
            onKeyDown={(event) => moveMode(event, index)}
            className={cn(
              'flex flex-col items-start gap-1 rounded-xl border px-3.5 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
              mode === option.value ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted',
            )}
          >
            <span className="text-ui font-medium text-foreground">
              {option.title}
              {option.value === 'script-agent' ? <span className="ml-1.5 text-meta font-normal text-muted-foreground">recommended</span> : null}
            </span>
            <span className="text-label text-muted-foreground">{option.description}</span>
          </button>
        ))}
      </div>}

      {prepare ? (
        <fieldset disabled={!canEdit} className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={commandId}>{mode === 'script' ? 'Script command' : 'Prepare script'}</Label>
            <Input
              id={commandId}
              value={prepare.run}
              placeholder="bash scripts/check.sh"
              onChange={(event) => set({ run: event.target.value })}
              className="font-mono"
            />
            <p className="text-label text-muted-foreground">
              {mode === 'script-agent' ? 'Print what the agent should act on to stdout. ' : ''}Print nothing when there is nothing to do. A non-zero exit counts as failed.
            </p>
          </div>

          {mode === 'script-agent' ? (
            <div className="flex flex-wrap items-center gap-2 text-ui text-muted-foreground">
              Start the agent
              <Select value={prepare.agentWhen ?? 'output'} onValueChange={(value) => set({ agentWhen: value as (typeof GATES)[number] })}>
                <SelectTrigger aria-label="Start the agent" className="h-8 w-auto"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {GATES.map((gate) => <SelectItem key={gate} value={gate}>{PREPARE_AGENT_WHEN_LABELS[gate]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <details data-slot="prepare-details" className="text-ui text-muted-foreground">
            <summary className="cursor-pointer select-none">
              Details · runs in {prepare.cwd === 'worktree' ? 'a fresh worktree' : 'the project'} · {timeout} s timeout · {prepare.output === 'json' ? 'JSON' : 'text'} up to {maxKb} KB
            </summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Runs in">
                <Select value={prepare.cwd ?? 'project'} onValueChange={(value) => set({ cwd: value as 'project' | 'worktree' })}>
                  <SelectTrigger aria-label="Runs in"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="project">The project checkout</SelectItem>
                    <SelectItem value="worktree">A fresh worktree of the base branch</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Output">
                <Select value={prepare.output ?? 'text'} onValueChange={(value) => set({ output: value as 'text' | 'json' })}>
                  <SelectTrigger aria-label="Output"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="text">Text</SelectItem>
                    <SelectItem value="json">JSON (null, [] or {'{}'} is nothing to do)</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label={`Timeout, seconds (default ${PREPARE_TIMEOUT_DEFAULT_SEC})`}>
                <IntegerStepper
                  aria-label="Timeout in seconds"
                  value={timeout}
                  min={PREPARE_TIMEOUT_MIN_SEC}
                  max={PREPARE_TIMEOUT_MAX_SEC}
                  step={30}
                  onCommit={(next) => { if (next !== null) set({ timeoutSec: next }) }}
                />
              </Field>
              <Field label={`Output kept for the agent, KB (max ${PREPARE_OUTPUT_MAX_KB})`}>
                <IntegerStepper
                  aria-label="Output cap in KB"
                  value={maxKb}
                  min={1}
                  max={PREPARE_OUTPUT_MAX_KB}
                  onCommit={(next) => { if (next !== null) set({ maxOutputKb: next }) }}
                />
              </Field>
            </div>
          </details>

          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={trying || !prepare.run.trim()} onClick={() => void tryIt()}>
                <PlayIcon className="size-3.5" />
                {trying ? 'Running…' : 'Try it'}
              </Button>
              <span className="text-label text-muted-foreground">Runs the script now. Starts no agent.</span>
            </div>
            {tryError ? <p role="alert" className="text-label text-danger">{tryError}</p> : null}
            {tried ? <TryResult result={tried} /> : null}
          </div>
        </fieldset>
      ) : null}
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-label text-muted-foreground">
      {label}
      {children}
    </label>
  )
}

/** What "Try it" found, in the log's words. */
export function TryResult({ result }: { result: PrepareTryResponse }) {
  const seconds = (result.durationMs / 1000).toFixed(1)
  const headline = result.verdict === 'nothing'
    ? `Nothing to do in ${seconds} s — no agent would start.`
    : result.verdict === 'failed'
      ? `Failed with exit code ${result.exitCode} in ${seconds} s${result.agentStarts ? ' — the agent would start.' : '.'}`
      : `Found work in ${seconds} s${result.agentStarts ? ' — the agent would start.' : '.'}`
  return (
    <div data-slot="prepare-try-result" data-verdict={result.verdict} className="flex flex-col gap-2 rounded-xl border border-border px-3.5 py-3 text-label">
      <p className={cn('font-medium', result.verdict === 'failed' ? 'text-danger' : 'text-foreground')}>{headline}</p>
      {result.summary ? <p className="text-muted-foreground">{result.summary}</p> : null}
      {result.stdout ? <Output title="stdout" text={result.stdout} /> : null}
      {result.stderr && result.verdict === 'failed' ? <Output title="stderr" text={result.stderr} danger /> : null}
      {result.prompt ? <Output title="Prompt the agent would get" text={result.prompt} /> : null}
    </div>
  )
}

function Output({ title, text, danger = false }: { title: string; text: string; danger?: boolean }) {
  return (
    <div>
      <p className="eyebrow text-soft-foreground">{title}</p>
      <pre className={cn('mt-1 max-h-56 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-meta whitespace-pre-wrap', danger && 'text-danger')}>{text}</pre>
    </div>
  )
}

/** A pinned file changed since the user enabled it: the automation paused; show what it runs now. */
export function ScriptChangeBanner({ automationId, projectId, change }: { automationId: string; projectId?: string; change: AutomationScriptChange }) {
  const files = useQuery({ queryKey: ['automation-script', ...(projectId ? [projectId] : []), automationId, change.at], queryFn: () => getAutomationScript(automationId, projectId) })
  const changed = files.data?.files.filter((file) => file.changed) ?? []
  return (
    <div role="alert" data-slot="prepare-script-change" className="flex flex-col gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-3 text-ui text-foreground">
      <p className="flex items-center gap-2 font-medium">
        <ShieldAlertIcon className="size-4 text-warning" />
        {change.currentSha256 ? `${change.path} changed since you enabled this automation.` : `${change.path} is gone.`}
      </p>
      <p className="text-label text-muted-foreground">It is paused. Read what it runs now, then enable it again to approve it.</p>
      {files.isError ? <p className="text-label text-danger">{files.error.message}</p> : null}
      {changed.map((file) => (
        <div key={file.path}>
          <p className="font-mono text-meta text-muted-foreground">{file.path}{file.truncated ? ' (first 64 KB)' : ''}</p>
          {file.content !== undefined
            ? <pre className="mt-1 max-h-72 overflow-auto rounded-md bg-background px-2.5 py-2 font-mono text-meta whitespace-pre-wrap">{file.content}</pre>
            : <p className="text-label text-muted-foreground">The file no longer exists.</p>}
        </div>
      ))}
    </div>
  )
}
