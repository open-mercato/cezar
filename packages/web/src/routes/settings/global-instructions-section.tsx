import { useMutation, useQueryClient } from '@tanstack/react-query'
import { MessageSquareTextIcon } from 'lucide-react'
import { useState } from 'react'

import { putWorkspaceConfig } from '@/api/client'
import { useWorkspaceConfig, workspaceQueryKeys } from '@/api/queries'
import type { ResponseStyle, SetWorkspaceConfigInput, WorkspaceConfigResponse } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { LoadingState, SettingsSkeleton } from '@/components/loading-state'
import { cn } from '@/lib/utils'
import { FormRow, SettingsCard, isCommitKey, useSavedFlash } from './form-row'

/** Mirrors `systemPrompt` in src/workspace/config.ts. */
const GLOBAL_PROMPT_MAX = 20_000

const RESPONSE_STYLES: Array<{ value: ResponseStyle; label: string; description: string }> = [
  { value: 'short', label: 'Short', description: 'To the point; agents elaborate only when you ask.' },
  { value: 'native', label: "Agent's native", description: 'cezar leaves response length to the agent.' },
]

/**
 * Settings → Agents → Global instructions: rules every task in every project reads. The
 * project's own system prompt is merged after them and yields where they conflict
 * (`resolveExtraSystemPrompt`). Saves on blur or ⌘↵ — the one text-field save model.
 */
export function GlobalInstructionsCard() {
  const config = useWorkspaceConfig()
  if (config.isPending) {
    return <LoadingState label="Loading instructions…"><SettingsSkeleton /></LoadingState>
  }
  if (config.isError) {
    return (
      <CenteredState
        icon={<MessageSquareTextIcon />}
        tone="danger"
        title="Instructions did not load"
        subtitle={config.error.message}
        heading="h2"
      />
    )
  }
  return <GlobalInstructionsForm config={config.data} />
}

function GlobalInstructionsForm({ config }: { config: WorkspaceConfigResponse }) {
  const queryClient = useQueryClient()
  const [saved, flash] = useSavedFlash()
  const save = useMutation({
    mutationFn: (patch: SetWorkspaceConfigInput) => putWorkspaceConfig(patch),
    onSuccess: (result) => {
      queryClient.setQueryData(workspaceQueryKeys.config, result)
      flash()
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })
  const [styleSaved, flashStyle] = useSavedFlash()
  const saveStyle = useMutation({
    mutationFn: (responseStyle: ResponseStyle) => putWorkspaceConfig({ responseStyle }),
    onSuccess: (result) => {
      queryClient.setQueryData(workspaceQueryKeys.config, result)
      flashStyle()
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })
  const style = saveStyle.isPending ? saveStyle.variables : config.responseStyle

  const stored = config.systemPrompt ?? ''
  const [prompt, setPrompt] = useState(stored)
  // Another tab's save landing: follow it unless this field holds an unsaved edit.
  const [lastStored, setLastStored] = useState(stored)
  if (stored !== lastStored) {
    setLastStored(stored)
    if (prompt.trim() === lastStored) setPrompt(stored)
  }
  const trimmed = prompt.trim()
  const unchanged = trimmed === stored
  const overLimit = trimmed.length > GLOBAL_PROMPT_MAX
  const commit = () => {
    if (unchanged || overLimit || save.isPending) return
    save.mutate({ systemPrompt: trimmed === '' ? null : trimmed })
  }

  return (
    <SettingsCard slot="global-instructions-section" title="Global instructions">
      <FormRow
        stacked
        saved={saved}
        htmlFor="global-instructions-prompt"
        label="System prompt for every task and manager"
        description="Read by every agent step of every task in every project, and by every manager. These take precedence over repository, project, workflow and skill instructions. Saves when you leave the field or press ⌘↵; leave it empty to clear. A change reaches running tasks and managers from their next session."
      >
        <Textarea
          id="global-instructions-prompt"
          data-slot="global-instructions-prompt"
          value={prompt}
          aria-invalid={overLimit || undefined}
          onChange={(event) => setPrompt(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (isCommitKey(event, true)) {
              event.preventDefault()
              commit()
            }
          }}
          placeholder="General rules for every project — conventions, tone, review requirements…"
          className="min-h-32"
        />
        {overLimit ? (
          <p data-slot="global-instructions-limit" className="text-meta text-danger">
            {trimmed.length.toLocaleString()} characters — the limit is {GLOBAL_PROMPT_MAX.toLocaleString()}.
          </p>
        ) : null}
      </FormRow>
      <FormRow
        stacked
        saved={styleSaved}
        label="Response style"
        description="How much agents and managers write back to you. A change reaches running tasks from their next session."
      >
        <div role="radiogroup" aria-label="Response style" data-slot="response-style" className="flex w-full max-w-xl flex-col gap-1.5">
          {RESPONSE_STYLES.map((option) => {
            const checked = option.value === style
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={checked}
                data-value={option.value}
                disabled={saveStyle.isPending}
                onClick={() => {
                  if (!checked) saveStyle.mutate(option.value)
                }}
                className={cn(
                  'flex min-h-11 flex-col items-start gap-0.5 rounded-md border px-3 py-2 text-left transition-colors',
                  checked ? 'border-foreground/30 bg-muted' : 'border-border bg-card hover:bg-muted/50',
                )}
              >
                <span className={cn('text-ui font-medium', checked ? 'text-foreground' : 'text-muted-foreground')}>{option.label}</span>
                <span className="text-meta text-muted-foreground">{option.description}</span>
              </button>
            )
          })}
        </div>
      </FormRow>
    </SettingsCard>
  )
}
