import type { ManagerSummary, ProviderId } from '@open-mercato/cezar-api-client'
import { useMemo } from 'react'

import { useProjects, useProviderStatus } from '@/api/queries'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'
import { cn } from '@/lib/utils'

import type { ComposerOptionRow, ComposerOptionSummary } from '@/components/composer/composer-options'

import type { SayOptions } from './say-send'
import { resolveWorkspaceProjects, useWorkspaceWorkflows } from './use-workspace-workflows'

/** "Options · Codex · gpt-5": what the Options button shows once something is chosen. */
export function sayOptionsSummary(options: SayOptions): string[] {
  return [options.runner ? PROVIDER_LABELS[options.runner] ?? options.runner : '', options.model.trim(), options.workflow].filter(Boolean)
}

/**
 * Do something's Options row (item-7d3375, prototype Variant A), on desktop and phone: runner,
 * model and workflow for any task the message starts. Loads the target's workflows only while open.
 */
// Radix Select cannot hold an empty value; this stands for "Workspace default" (no override).
const DEFAULT = '__default'
const NO_PROJECTS: never[] = []

function OptionSelect({ label, value, onChange, items, className }: {
  label: string
  value: string
  onChange: (value: string) => void
  items: Array<{ value: string; label: string }>
  className: string
}) {
  return (
    <Select value={value || DEFAULT} onValueChange={(next) => onChange(next === DEFAULT ? '' : next)}>
      <SelectTrigger size="sm" aria-label={label} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DEFAULT}>Workspace default</SelectItem>
        {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export function SayOptionsRow({ options, onChange, workspace, compact = false }: {
  options: SayOptions
  onChange: (options: SayOptions) => void
  workspace: ManagerSummary | undefined
  /** The phone sheet: one control per line, touch-sized. */
  compact?: boolean
}) {
  const projects = useProjects().data?.projects
  const providers = useProviderStatus().data
  const runners: ProviderId[] = (providers?.providers ?? []).filter((row) => row.status === 'connected' && row.enabled !== false).map((row) => row.provider)
  const scoped = useMemo(() => (workspace ? resolveWorkspaceProjects(workspace, projects ?? []) : (projects ?? []).filter((project) => project.status === 'ok')), [workspace, projects])
  const { allItems } = useWorkspaceWorkflows(scoped)
  const names = [...new Set(allItems.map((item) => item.workflow.name))]
  const field = cn('rounded-[8px] border border-border bg-card px-1.5 text-label', compact ? 'h-10 min-w-0 flex-1 text-base' : 'h-[26px]')
  const label = cn('flex items-center gap-1.5', compact && 'w-full')
  return (
    <div data-slot="say-options" className={cn('flex flex-wrap items-center gap-x-3.5 gap-y-2.5 text-label text-muted-foreground', compact ? 'px-1' : 'border-t border-border px-4 py-2.5')}>
      <span className="w-full text-soft-foreground">For tasks and new goals this starts. They reset next time.</span>
      <div className={label}><span aria-hidden="true" className={cn(compact && 'w-16')}>Runner</span>
        <OptionSelect label="Runner" value={options.runner} onChange={(runner) => onChange({ ...options, runner: runner as ProviderId | '' })} items={runners.map((provider) => ({ value: provider, label: PROVIDER_LABELS[provider] ?? provider }))} className={cn(field, 'data-[size=sm]:rounded-[8px] data-[size=sm]:px-1.5', compact ? 'data-[size=sm]:h-10' : 'data-[size=sm]:h-[26px]')} />
      </div>
      <label className={label}><span className={cn(compact && 'w-16')}>Model</span>
        <input value={options.model} onChange={(event) => onChange({ ...options, model: event.target.value })} placeholder="Default" className={cn(field, 'outline-none placeholder:text-soft-foreground', !compact && 'w-28')} />
      </label>
      <div className={label}><span aria-hidden="true" className={cn(compact && 'w-16')}>Workflow</span>
        <OptionSelect label="Workflow" value={options.workflow} onChange={(workflow) => onChange({ ...options, workflow })} items={names.map((name) => ({ value: name, label: name }))} className={cn(field, 'data-[size=sm]:rounded-[8px] data-[size=sm]:px-1.5', compact ? 'data-[size=sm]:h-10' : 'data-[size=sm]:h-[26px]')} />
      </div>
    </div>
  )
}

/**
 * The same three choices as rows of the composer's own "Options ⌄" popover: the goal chat's
 * composer sets them for any task its message starts (item-b6c4c3).
 */
export function useSayOptionRows(options: SayOptions, onChange: (options: SayOptions) => void, workspace: ManagerSummary | undefined, open: boolean): { rows: ComposerOptionRow[]; summary: ComposerOptionSummary[] } {
  const projects = useProjects().data?.projects
  const providers = useProviderStatus().data
  const runners: ProviderId[] = (providers?.providers ?? []).filter((row) => row.status === 'connected' && row.enabled !== false).map((row) => row.provider)
  const scoped = useMemo(() => (workspace ? resolveWorkspaceProjects(workspace, projects ?? []) : (projects ?? []).filter((project) => project.status === 'ok')), [workspace, projects])
  // Workflows load only while the popover is open.
  const { allItems } = useWorkspaceWorkflows(open ? scoped : NO_PROJECTS)
  const names = [...new Set(allItems.map((item) => item.workflow.name))]
  const select = 'h-8 w-full rounded-[8px] border border-border bg-card px-2 text-label data-[size=sm]:h-8'
  const rows: ComposerOptionRow[] = [
    { id: 'say-runner', label: 'Runner', control: <OptionSelect label="Runner" value={options.runner} onChange={(runner) => onChange({ ...options, runner: runner as ProviderId | '' })} items={runners.map((provider) => ({ value: provider, label: PROVIDER_LABELS[provider] ?? provider }))} className={select} /> },
    { id: 'say-model', label: 'Model', control: <input aria-label="Model" value={options.model} onChange={(event) => onChange({ ...options, model: event.target.value })} placeholder="Default" className="h-8 w-full rounded-[8px] border border-border bg-card px-2 text-label outline-none placeholder:text-soft-foreground" /> },
    { id: 'say-workflow', label: 'Workflow', control: <OptionSelect label="Workflow" value={options.workflow} onChange={(workflow) => onChange({ ...options, workflow })} items={names.map((name) => ({ value: name, label: name }))} className={select} /> },
  ]
  return { rows, summary: sayOptionsSummary(options).map((label) => ({ id: label, label })) }
}
