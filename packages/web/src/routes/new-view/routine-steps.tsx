import { useQuery } from '@tanstack/react-query'
import { AlertTriangleIcon, ArrowDownIcon, ArrowUpIcon, FileCode2Icon, MessageSquareTextIcon, PencilIcon, PlusIcon, TerminalIcon, WorkflowIcon, XIcon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { getSkillsForProject } from '@/api/client'
import { useRoutineScripts } from '@/api/routine-scripts'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { scopeTo } from '@/lib/project-router'
import { cn } from '@/lib/utils'
import { AUTOMATION_RUN_STEPS_MAX, automationStepKind, type AutomationStep, type AutomationStepKind, type WorkflowCatalogEntry } from '@open-mercato/cezar-api-client'

import { routineScriptsPath, workflowPath } from './paths'
import { projectWorkflows, readRoutineAutomation, routineKeys, type Routine, type RoutineActions, type RoutineTaskSteps } from './routines-source'

/** What the pickers offer. `undefined` = still loading (or not available here). */
export interface StepChoices {
  skills?: ReadonlyArray<{ name: string; description?: string }>
  scriptsAvailable?: boolean
  scripts?: ReadonlyArray<{ path: string; note?: string }>
  workflows?: readonly WorkflowCatalogEntry[]
}

/** Where each picker's "open the editor" link goes. */
export interface StepLinks {
  skills: (name?: string) => string
  scripts: (path?: string) => string
  workflow: (name: string) => string
}

export const STEP_KINDS: ReadonlyArray<{ id: AutomationStepKind; label: string; hint: string; icon: ReactNode }> = [
  { id: 'prompt', label: 'Prompt', hint: 'An agent step: its instructions, with any skills', icon: <MessageSquareTextIcon aria-hidden="true" /> },
  { id: 'script', label: 'Script', hint: 'Run a script file from cezar’s scripts', icon: <FileCode2Icon aria-hidden="true" /> },
  { id: 'workflow', label: 'Workflow', hint: 'Run a named workflow’s steps here', icon: <WorkflowIcon aria-hidden="true" /> },
  { id: 'command', label: 'Command', hint: 'Run a shell command in the task’s worktree', icon: <TerminalIcon aria-hidden="true" /> },
]
const KIND = Object.fromEntries(STEP_KINDS.map((kind) => [kind.id, kind])) as Record<AutomationStepKind, (typeof STEP_KINDS)[number]>

const fileOf = (path: string) => path.split('/').pop() ?? path
/** A step's skills, in order: `skill`, then `skills`. */
export function stepSkills(step: AutomationStep): string[] {
  if (!('prompt' in step || 'skill' in step || 'skills' in step)) return []
  const s = step as { skill?: string; skills?: string[] }
  return [...new Set([s.skill, ...(s.skills ?? [])].filter((name): name is string => !!name))]
}
const ownPrompt = (step: AutomationStep) => ('prompt' in step && step.prompt && step.prompt !== '{{task}}' ? step.prompt : '')

export function stepDetail(step: AutomationStep, workflows?: readonly WorkflowCatalogEntry[]): string {
  if ('script' in step && typeof step.script === 'string') return step.script ? fileOf(step.script) : 'no script yet'
  if ('workflow' in step && typeof step.workflow === 'string') {
    const count = workflows?.find((entry) => entry.name === step.workflow)?.steps.length
    return count === undefined ? step.workflow : `${step.workflow} · ${count === 1 ? '1 step' : `${count} steps`}`
  }
  if ('command' in step && step.command !== undefined) return step.command || 'no command yet'
  const skills = stepSkills(step)
  return skills.length ? skills.join(', ') : ownPrompt(step) ? 'its own instructions' : 'the routine’s prompt'
}

/** Skills a step names that the project does not have. Unknown while the list loads. */
function missingSkills(step: AutomationStep, choices: StepChoices): string[] {
  if (!choices.skills) return []
  return stepSkills(step).filter((name) => !choices.skills!.some((skill) => skill.name === name))
}
function missingScript(step: AutomationStep, choices: StepChoices): boolean {
  return 'script' in step && !!step.script && !!choices.scripts && !choices.scripts.some((script) => script.path === step.script)
}
const broken = (step: AutomationStep, choices: StepChoices) => missingSkills(step, choices).length > 0 || missingScript(step, choices)
const incomplete = (step: AutomationStep) => ('command' in step && step.command !== undefined && !step.command.trim()) || ('script' in step && !step.script)

/** The steps a run executes, workflows expanded; the message the server would refuse with, or null. */
export function expandedStepsIssue(steps: readonly AutomationStep[], workflows?: readonly WorkflowCatalogEntry[]): { stepId: string; message: string } | null {
  if (!workflows) return null
  let total = 0
  let blamed: { step: AutomationStep & { workflow: string }; count: number } | undefined
  for (const step of steps) {
    if ('workflow' in step && typeof step.workflow === 'string') {
      const count = workflows.find((entry) => entry.name === step.workflow)?.steps.length ?? 1
      total += count
      if (!blamed && count > 1) blamed = { step, count }
    } else total += 1
  }
  if (total <= AUTOMATION_RUN_STEPS_MAX || !blamed) return null
  const label = blamed.step.name?.trim() || blamed.step.id
  return { stepId: blamed.step.id, message: `Step "${label}" runs workflow "${blamed.step.workflow}" (${blamed.count} steps): the routine would run ${total} steps, and a run allows at most ${AUTOMATION_RUN_STEPS_MAX}.` }
}

/** A step of another kind, keeping its id and name. */
function withKind(step: AutomationStep, kind: AutomationStepKind, choices: StepChoices): AutomationStep {
  const base = { id: step.id, ...(step.name ? { name: step.name } : {}) }
  if (kind === 'script') return { ...base, script: '' }
  if (kind === 'workflow') return { ...base, workflow: choices.workflows?.find((workflow) => !workflow.graph)?.name ?? 'quick-task' }
  if (kind === 'command') return { ...base, command: '' }
  return { ...base, prompt: '{{task}}' }
}

/** Remove the legacy singular field when editing the skill list. */
function withSkills(step: AutomationStep, skills: string[]): AutomationStep {
  const { skill: _skill, skills: _skills, ...rest } = step as AutomationStep & { skill?: string; skills?: string[] }
  return { ...rest, ...(skills.length ? { skills } : {}) }
}

/** What a save sends: names trimmed, a Prompt step without its own instructions runs the routine's `{{task}}`. */
function forSave(steps: readonly AutomationStep[]): RoutineTaskSteps {
  return steps.map((step) => {
    const name = step.name?.trim()
    const { name: _name, ...rest } = step
    const named = (name ? { ...rest, name } : rest) as AutomationStep
    if (automationStepKind(named) !== 'prompt') return named
    return { ...named, prompt: ownPrompt(named).trim() ? ownPrompt(named) : '{{task}}' }
  }) as RoutineTaskSteps
}

function nextId(steps: readonly AutomationStep[]): string {
  for (let n = steps.length + 1; ; n++) if (!steps.some((step) => step.id === `step-${n}`)) return `step-${n}`
}

const ROW = 'group flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60'
const FIELD = 'grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-2 text-meta max-sm:grid-cols-1'
const EDITOR_LINK = 'shrink-0 self-center text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline'

/**
 * A routine's own steps, editable in place (design variant A): one step opens at a time, its kind
 * first (Prompt, Script, Workflow, Command), then what that kind needs. Moving and editing save
 * with Save; Remove (pressed twice) saves at once. A failed save keeps the edit.
 */
export function StepsEditor({ steps, choices, links, busy, revision, onSave }: {
  steps: readonly AutomationStep[]
  choices: StepChoices
  links: StepLinks
  busy?: boolean
  revision?: number
  onSave: (steps: RoutineTaskSteps, done: string, revision?: number) => Promise<void>
}) {
  const [draft, setDraft] = useState<AutomationStep[] | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [baseRevision, setBaseRevision] = useState(revision)
  const [fresh, setFresh] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(false), 4000)
    return () => window.clearTimeout(timer)
  }, [armed])
  const list = draft ?? steps
  const index = openId ? list.findIndex((step) => step.id === openId) : -1
  const open = index >= 0 ? list[index]! : null
  const close = () => { setDraft(null); setOpenId(null); setFresh(false); setError(''); setArmed(false) }
  const start = (id: string) => { setBaseRevision(revision); setDraft(steps.map((step) => ({ ...step }))); setOpenId(id); setFresh(false); setError(''); setArmed(false) }
  const add = () => {
    const step: AutomationStep = { id: nextId(steps), prompt: '{{task}}' }
    setBaseRevision(revision)
    setDraft([...steps, step]); setOpenId(step.id); setFresh(true); setError(''); setArmed(false)
  }
  const change = (next: AutomationStep) => setDraft((current) => (current ?? [...steps]).map((step) => (step.id === next.id ? next : step)))
  const move = (by: -1 | 1) => setDraft((current) => {
    const next = [...(current ?? steps)]
    const [step] = next.splice(index, 1)
    next.splice(index + by, 0, step!)
    return next
  })
  const commit = async (next: readonly AutomationStep[], done: string) => {
    setSaving(true); setError('')
    try {
      await onSave(forSave(next), done, baseRevision)
      close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That did not save.')
    } finally { setSaving(false) }
  }
  const label = (step: AutomationStep) => step.name?.trim() || step.id
  const remove = () => {
    if (!open) return
    if (!armed) return setArmed(true)
    setArmed(false)
    const next = steps.filter((step) => step.id !== open.id)
    void commit(next, `Removed “${label(open)}”. ${next.length === 1 ? '1 step' : `${next.length} steps`} left.`)
  }
  const tooMany = draft ? expandedStepsIssue(draft, choices.workflows) : null
  const changed = fresh || JSON.stringify(forSave(list)) !== JSON.stringify(forSave(steps))
  const bad = !open ? steps.find((step) => broken(step, choices)) : undefined
  return (
    <div data-slot="routine-steps" className="rounded-xl border border-border px-3 py-2.5 text-meta">
      <p className="flex items-center gap-2">
        <span className="text-soft-foreground">Its steps</span>
        <span className="flex-1" />
        {!open && steps.length < AUTOMATION_RUN_STEPS_MAX ? (
          <button type="button" data-slot="routine-step-add" disabled={busy} onClick={add} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-60">
            <PlusIcon className="size-3.5" aria-hidden="true" />Add a step
          </button>
        ) : null}
      </p>
      <ol className="mt-1 flex flex-col">
        {list.map((step, position) => step.id === openId ? (
          <li key={step.id} data-slot="routine-step-open" className="my-1 flex flex-col gap-2.5 rounded-lg border border-border bg-muted/40 p-2.5">
            <span className="text-soft-foreground">{fresh ? `New step ${position + 1}` : `Step ${position + 1}`}</span>
            <KindPicker value={automationStepKind(step)} onChange={(kind) => kind !== automationStepKind(step) && change(withKind(step, kind, choices))} />
            <div className={FIELD}>
              <label htmlFor={`routine-step-name-${step.id}`} className="pt-1.5 text-soft-foreground">Name</label>
              <Input id={`routine-step-name-${step.id}`} className="h-8 text-meta" value={step.name ?? ''} placeholder={stepDetail(step, choices.workflows)}
                onChange={(event) => change({ ...step, name: event.target.value } as AutomationStep)} />
            </div>
            <StepBody step={step} choices={choices} links={links} onChange={change} />
            {tooMany ? <p role="alert" data-slot="routine-step-too-many" className="text-meta text-danger">{tooMany.message}</p> : null}
            {error ? <p role="alert" className="text-meta text-danger">{error}</p> : null}
            <div className="flex flex-wrap items-center gap-1">
              {fresh ? null : (
                <>
                  <Button size="icon-sm" variant="ghost" aria-label="Move earlier" disabled={position === 0 || saving} onClick={() => move(-1)}><ArrowUpIcon aria-hidden="true" /></Button>
                  <Button size="icon-sm" variant="ghost" aria-label="Move later" disabled={position === list.length - 1 || saving} onClick={() => move(1)}><ArrowDownIcon aria-hidden="true" /></Button>
                  {list.length > 1
                    ? <Button size="sm" variant="ghost" className="text-danger" disabled={saving} onClick={remove} data-slot="routine-step-remove">{armed ? 'Press again to remove' : 'Remove'}</Button>
                    : <span className="px-1 text-xs text-muted-foreground">Its only step</span>}
                </>
              )}
              <span className="flex-1" />
              <Button size="sm" variant="ghost" disabled={saving} onClick={close}>Cancel</Button>
              <Button size="sm" data-slot="routine-step-save" disabled={saving || busy || !changed || incomplete(step) || !!tooMany}
                onClick={() => void commit(list, fresh ? `Added “${label(step)}” as step ${position + 1}.` : `Saved “${label(step)}”.`)}>
                {saving ? 'Saving…' : error ? 'Try again' : fresh ? 'Add step' : 'Save'}
              </Button>
            </div>
          </li>
        ) : (
          <li key={step.id}>
            <button type="button" className={ROW} disabled={!!open || busy} onClick={() => start(step.id)} data-slot="routine-step-row">
              <span className="w-4 shrink-0 text-soft-foreground">{position + 1}.</span>
              <span className="min-w-0 truncate">{label(step)}</span>
              <KindTag step={step} warn={broken(step, choices)} />
              <span className={cn('min-w-0 truncate', broken(step, choices) ? 'text-warning' : 'text-muted-foreground', ['script', 'command'].includes(automationStepKind(step)) && 'font-mono text-xs')}>
                {stepDetail(step, choices.workflows)}{broken(step, choices) ? ' · missing' : ''}
              </span>
              <span className="flex-1" />
              <span className="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground group-hover:inline-flex group-focus-visible:inline-flex"><PencilIcon className="size-3" aria-hidden="true" />Change</span>
            </button>
          </li>
        ))}
      </ol>
      {bad ? (
        <p className="mt-1.5 flex items-center gap-1.5 text-warning"><AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden="true" />
          {missingSkills(bad, choices).length ? 'A step uses a skill this project no longer has.' : 'A step runs a script cezar no longer has.'} Open it to pick another.</p>
      ) : null}
      {!open && steps.length >= AUTOMATION_RUN_STEPS_MAX ? <p className="mt-1.5 text-xs text-muted-foreground">8 steps is the most a routine runs. A Workflow step counts once here; its own steps count when it runs.</p> : null}
    </div>
  )
}

function KindTag({ step, warn }: { step: AutomationStep; warn: boolean }) {
  const kind = KIND[automationStepKind(step)]
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 text-xs [&_svg]:size-3', warn ? 'text-warning' : 'text-muted-foreground')}>
      {warn ? <AlertTriangleIcon aria-hidden="true" /> : kind.icon}{kind.label}
    </span>
  )
}

function KindPicker({ value, onChange }: { value: AutomationStepKind; onChange: (kind: AutomationStepKind) => void }) {
  return (
    <div role="radiogroup" aria-label="Kind of step" data-slot="routine-step-kinds" className="grid grid-cols-4 gap-1 rounded-lg bg-background p-1 max-sm:grid-cols-2">
      {STEP_KINDS.map((kind) => (
        <button key={kind.id} type="button" role="radio" aria-checked={value === kind.id} title={kind.hint} onClick={() => onChange(kind.id)}
          className={cn('inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-meta [&_svg]:size-3.5',
            value === kind.id ? 'bg-muted font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground')}>
          {kind.icon}{kind.label}
        </button>
      ))}
    </div>
  )
}

function StepBody({ step, choices, links, onChange }: { step: AutomationStep; choices: StepChoices; links: StepLinks; onChange: (step: AutomationStep) => void }) {
  const kind = automationStepKind(step)
  if (kind === 'script' && 'script' in step) {
    const missing = missingScript(step, choices)
    const options = choices.scripts ?? []
    return (
      <>
        <div className={FIELD}>
          <span className="pt-1.5 text-soft-foreground">Script</span>
          <div className="flex min-w-0 items-center gap-2">
            <Select value={step.script || undefined} onValueChange={(script) => onChange({ ...step, script })} disabled={choices.scriptsAvailable === false}>
              <SelectTrigger size="sm" aria-label="Script" data-slot="routine-step-script" className={cn('h-8 min-w-0 flex-1 font-mono text-meta', missing && 'border-warning text-warning')}>
                <SelectValue placeholder={choices.scripts ? 'Pick a script' : choices.scriptsAvailable === false ? 'Open the local cockpit to pick a script' : 'Reading scripts…'} />
              </SelectTrigger>
              <SelectContent>
                {missing ? <SelectItem value={step.script} disabled><span className="font-mono text-warning">{fileOf(step.script)}</span> · not in cezar’s scripts any more</SelectItem> : null}
                {options.map((script) => (
                  <SelectItem key={script.path} value={script.path}>
                    <span className="flex min-w-0 flex-col"><span className="font-mono">{fileOf(script.path)}</span>{script.note ? <span className="truncate text-meta text-muted-foreground">{script.note}</span> : null}</span>
                  </SelectItem>
                ))}
                {choices.scripts && !options.length ? <SelectItem value="__none" disabled>No scripts yet</SelectItem> : null}
              </SelectContent>
            </Select>
            <Link className={EDITOR_LINK} data-slot="routine-step-open-scripts" to={links.scripts(step.script && !missing ? step.script : undefined)}>{step.script && !missing ? 'Open in Scripts' : 'Open Scripts'}</Link>
          </div>
        </div>
        {missing ? (
          <p role="alert" className="flex items-start gap-1.5 text-meta text-warning"><AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span><b className="font-mono">{fileOf(step.script)}</b> is not in cezar’s scripts any more, so this step fails. Find a copy in Scripts or pick another.</span></p>
        ) : null}

      </>
    )
  }
  if (kind === 'workflow' && 'workflow' in step) {
    const entry = choices.workflows?.find((candidate) => candidate.name === step.workflow)
    const options = (choices.workflows ?? []).filter((candidate) => !candidate.graph || candidate.name === step.workflow)
    return (
      <>
        <div className={FIELD}>
          <span className="pt-1.5 text-soft-foreground">Workflow</span>
          <div className="flex min-w-0 items-center gap-2">
            <Select value={step.workflow} onValueChange={(workflow) => onChange({ ...step, workflow })}>
              <SelectTrigger size="sm" aria-label="Workflow" data-slot="routine-step-workflow" className="h-8 min-w-0 flex-1 text-meta"><SelectValue /></SelectTrigger>
              <SelectContent>
                {!entry ? <SelectItem value={step.workflow} disabled>{step.workflow}</SelectItem> : null}
                {options.map((option) => <SelectItem key={option.name} value={option.name}>{option.name}{option.description ? ` · ${option.description}` : ''}</SelectItem>)}
              </SelectContent>
            </Select>
            <Link className={EDITOR_LINK} data-slot="routine-step-open-workflow" to={links.workflow(step.workflow)}>Open workflow</Link>
          </div>
        </div>
        <div className="rounded-lg border border-border bg-background px-3 py-2 text-meta">
          {entry ? (
            <>
              <p className="text-muted-foreground">Runs its {entry.steps.length === 1 ? 'step' : `${entry.steps.length} steps`} here. Workflow edits apply on the next run.</p>
              <ol className="mt-1.5 flex flex-wrap gap-1.5">
                {entry.steps.map((inner, position) => <li key={inner.id} className="rounded-full border border-border px-2 text-xs">{position + 1}. {inner.name ?? inner.id}{inner.command ? ' · command' : stepSkills(inner).length ? ` · ${stepSkills(inner).join(', ')}` : ''}</li>)}
              </ol>
            </>
          ) : <p className="text-muted-foreground">{choices.workflows ? 'This project has no workflow by that name.' : 'Reading the workflow…'}</p>}
        </div>
      </>
    )
  }
  if (kind === 'command' && 'command' in step) {
    return (
      <>
        <div className={FIELD}>
          <label htmlFor={`routine-step-command-${step.id}`} className="pt-1.5 text-soft-foreground">Command</label>
          <Input id={`routine-step-command-${step.id}`} data-slot="routine-step-command" className="h-8 font-mono text-meta" value={step.command ?? ''} placeholder="npm test" autoFocus
            onChange={(event) => onChange({ ...step, command: event.target.value })} />
        </div>
        <p className="text-meta text-muted-foreground">Runs in the task’s worktree. A non-zero exit fails the step.</p>
      </>
    )
  }
  return <PromptBody step={step} choices={choices} links={links} onChange={onChange} />
}

function PromptBody({ step, choices, links, onChange }: { step: AutomationStep; choices: StepChoices; links: StepLinks; onChange: (step: AutomationStep) => void }) {
  const skills = stepSkills(step)
  const missing = missingSkills(step, choices)
  const offered = (choices.skills ?? []).filter((skill) => !skills.includes(skill.name))
  const prompt = ownPrompt(step)
  return (
    <>
      <div className={FIELD}>
        <label htmlFor={`routine-step-prompt-${step.id}`} className="pt-1.5 text-soft-foreground">Prompt</label>
        <Textarea id={`routine-step-prompt-${step.id}`} data-slot="routine-step-prompt" rows={2} className="text-meta" value={prompt} placeholder="Empty: the routine’s own prompt"
          onChange={(event) => onChange({ ...step, prompt: event.target.value || '{{task}}' } as AutomationStep)} />
      </div>
      <div className={FIELD}>
        <span className="pt-1.5 text-soft-foreground">Skills</span>
        <div className="flex min-w-0 flex-col gap-1.5">
          {skills.length ? (
            <ul data-slot="routine-step-skills" className="flex flex-wrap gap-1.5">
              {skills.map((name) => (
                <li key={name} className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs', missing.includes(name) ? 'border-warning text-warning' : 'border-border')}>
                  {missing.includes(name) ? <AlertTriangleIcon className="size-3" aria-hidden="true" /> : null}
                  <Link to={links.skills(name)} className="hover:underline">{name}</Link>
                  <button type="button" aria-label={`Remove skill ${name}`} className="text-muted-foreground hover:text-foreground" onClick={() => onChange(withSkills(step, skills.filter((other) => other !== name)))}>
                    <XIcon className="size-3" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex min-w-0 items-center gap-2">
            <Select value="" onValueChange={(name) => onChange(withSkills(step, [...skills, name]))} disabled={!offered.length}>
              <SelectTrigger size="sm" aria-label="Add a skill" data-slot="routine-step-add-skill" className="h-8 min-w-0 flex-1 text-meta">
                <SelectValue placeholder={choices.skills ? (offered.length ? 'Add a skill' : 'No more skills in this project') : 'Reading skills…'} />
              </SelectTrigger>
              <SelectContent>
                {offered.map((skill) => (
                  <SelectItem key={skill.name} value={skill.name}>
                    <span className="flex min-w-0 flex-col"><span>{skill.name}</span>{skill.description ? <span className="line-clamp-1 text-meta text-muted-foreground">{skill.description}</span> : null}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Link className={EDITOR_LINK} data-slot="routine-step-open-skills" to={links.skills()}>Open skills</Link>
          </div>
        </div>
      </div>
      {missing.map((name) => (
        <p key={name} role="alert" className="flex items-start gap-1.5 text-meta text-warning"><AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>This project has no skill called <b>{name}</b> any more, so the step runs without it. Remove it or pick another.</span></p>
      ))}
    </>
  )
}

/** The routine page's steps block: the stored steps, the pickers' choices and the save. */
export function RoutineSteps({ routine, workspaceId, projectId, automationId, actions, canEditScripts, renderGraphDetails }: {
  routine: Routine
  workspaceId: string
  projectId: string
  automationId: string
  actions: RoutineActions
  canEditScripts: boolean
  renderGraphDetails: (workflow: WorkflowCatalogEntry) => ReactNode
}) {
  const automation = useQuery({
    queryKey: routineKeys.automation(projectId, automationId),
    queryFn: ({ signal }) => readRoutineAutomation(projectId, automationId, signal),
    networkMode: 'always',
  })
  const skills = useQuery({ queryKey: [projectId, 'skills'], queryFn: ({ signal }) => getSkillsForProject(projectId, { signal }), staleTime: 60_000, networkMode: 'always' })
  const scripts = useRoutineScripts(projectId, { enabled: canEditScripts })
  const workflows = useQuery({ queryKey: routineKeys.workflows(projectId), queryFn: ({ signal }) => projectWorkflows(projectId, signal), staleTime: 60_000, networkMode: 'always' })
  const task = automation.data?.automation.task
  const name = task?.workflow ?? 'quick-task'
  const legacyWorkflow = task && !task.steps ? workflows.data?.workflows.find(workflow => workflow.name === name) : undefined
  if (legacyWorkflow?.graph) {
    return (
      <div data-slot="routine-workflow" className="rounded-xl border border-border px-3 py-2.5 text-meta">
        <p className="flex items-center gap-2">
          <span className="text-soft-foreground">Its workflow</span>
          <b className="flex-1 font-semibold">{name}</b>
          <Link className={EDITOR_LINK} to={workflowPath(workspaceId, name, projectId)}>Open workflow</Link>
        </p>
        {renderGraphDetails(legacyWorkflow)}
      </div>
    )
  }
  // Existing named routines read as one Workflow step. The first edit saves the inline list.
  const steps = task?.steps ?? (task && workflows.data ? [{ id: 'workflow', workflow: name }] : undefined)
  if (!steps) {
    const error = automation.error ?? workflows.error
    return (
      <div data-slot="routine-steps" className="rounded-xl border border-border px-3 py-2.5 text-meta">
        <p className="text-soft-foreground">Its steps</p>
        {error
          ? <p role="alert" className="mt-1 text-danger">{error.message} <button type="button" className="underline" onClick={() => void (automation.isError ? automation.refetch() : workflows.refetch())}>Reload steps</button></p>
          : <p className="mt-1 text-muted-foreground">Reading its steps…</p>}
      </div>
    )
  }
  const choices: StepChoices = {
    scriptsAvailable: canEditScripts,
    ...(skills.data ? { skills: skills.data.map((skill) => ({ name: skill.name, ...(skill.description ? { description: skill.description } : {}) })) } : {}),
    ...(scripts.data ? { scripts: scripts.data.files.map((file) => ({ path: file.path, ...(file.routines.length ? { note: `used by ${file.routines.map((user) => user.name).join(', ')}` } : file.lastCommit ? { note: file.lastCommit.message } : {}) })) } : {}),
    ...(workflows.data ? { workflows: workflows.data.workflows } : {}),
  }
  const links: StepLinks = {
    // The Skills page is a catalog: it shows a skill, it does not edit one.
    skills: (name) => scopeTo(projectId, `/skills${name ? `?skill=${encodeURIComponent(name)}` : ''}`) as string,
    scripts: (path) => routineScriptsPath(workspaceId, path ? { project: projectId, path } : undefined),
    workflow: (name) => workflowPath(workspaceId, name, projectId),
  }
  return (
    <StepsEditor steps={steps} choices={choices} links={links} busy={actions.busy} revision={automation.data?.automation.revision}
      onSave={async (next, done, stepsRevision) => {
        await actions.edit(routine, { steps: next, stepsRevision })
        toast(done)
      }} />
  )
}
