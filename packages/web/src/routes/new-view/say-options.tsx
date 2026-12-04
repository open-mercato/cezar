import type { ManagerSummary, ProviderId } from '@open-mercato/cezar-api-client'
import { useMemo } from 'react'

import { useProjects, useProviderStatus } from '@/api/queries'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'
import { cn } from '@/lib/utils'

import type { SayOptions } from './say-send'
import { resolveWorkspaceProjects, useWorkspaceWorkflows } from './use-workspace-workflows'

/** "Options · Codex · gpt-5": what the Options button shows once something is chosen. */
export function sayOptionsSummary(options: SayOptions): string[] {
  return [options.runner ? PROVIDER_LABELS[options.runner] ?? options.runner : '', options.model.trim(), options.workflow].filter(Boolean)
}

/**
 * Say something's Options row (item-7d3375, prototype Variant A), on desktop and phone: runner,
 * model and workflow for any task the message starts. Loads the target's workflows only while open.
 */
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
      <label className={label}><span className={cn(compact && 'w-16')}>Runner</span>
        <select value={options.runner} onChange={(event) => onChange({ ...options, runner: event.target.value as ProviderId | '' })} className={field}>
          <option value="">Workspace default</option>
          {runners.map((provider) => <option key={provider} value={provider}>{PROVIDER_LABELS[provider] ?? provider}</option>)}
        </select>
      </label>
      <label className={label}><span className={cn(compact && 'w-16')}>Model</span>
        <input value={options.model} onChange={(event) => onChange({ ...options, model: event.target.value })} placeholder="Default" className={cn(field, 'outline-none placeholder:text-soft-foreground', !compact && 'w-28')} />
      </label>
      <label className={label}><span className={cn(compact && 'w-16')}>Workflow</span>
        <select value={options.workflow} onChange={(event) => onChange({ ...options, workflow: event.target.value })} className={field}>
          <option value="">Workspace default</option>
          {names.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
    </div>
  )
}
