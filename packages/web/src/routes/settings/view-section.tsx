import { ListChecksIcon, SparklesIcon } from 'lucide-react'

import { useWorkspaceUiState } from '@/api/queries'
import { cn } from '@/lib/utils'
import { storedView, useSwitchView, type CockpitView } from '@/routes/new-view/view-preference'

import { FormRow, SettingsCard } from './form-row'

const VIEW_OPTIONS: ReadonlyArray<{
  value: CockpitView
  label: string
  icon: typeof SparklesIcon
}> = [
  { value: 'classic', label: 'Classic', icon: ListChecksIcon },
  { value: 'new', label: 'New view', icon: SparklesIcon },
]

/**
 * Settings → View (spec 2026-11-26-manager-workspace): switch between Classic and the new
 * workspace/goals view. Persisted in `~/.cezar/ui-state.json` (`view`).
 */
export function ViewSection() {
  const uiState = useWorkspaceUiState().data
  const current: CockpitView = uiState !== undefined ? (uiState.view === 'new' ? 'new' : 'classic') : storedView()
  const switchView = useSwitchView()

  return (
    <div className="flex flex-col gap-4" data-slot="settings-view-section">
      <SettingsCard
        title="Cockpit view"
        description="The new view is experimental. You can switch back to Classic at any time: both show the same tasks, workflows and automations."
      >
        <FormRow
          label="View"
          description="Workspaces and goals sit on top of your existing projects. Nothing is moved away or deleted when you switch."
        >
          <div
            role="radiogroup"
            aria-label="Cockpit view"
            data-slot="settings-view-switch"
            className="inline-flex w-fit gap-0.5 rounded-md border border-border bg-card p-0.5"
          >
            {VIEW_OPTIONS.map((option) => {
              const checked = current === option.value
              const Icon = option.icon
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  data-value={option.value}
                  onClick={() => {
                    if (option.value !== current) switchView(option.value)
                  }}
                  className={cn(
                    'flex items-center gap-2 rounded-sm px-3 py-1.5 text-ui font-medium transition-colors',
                    checked ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Icon className="size-3.5" aria-hidden="true" />
                  {option.label}
                </button>
              )
            })}
          </div>
        </FormRow>
      </SettingsCard>
    </div>
  )
}
