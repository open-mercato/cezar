import { useMutation, useQueryClient } from '@tanstack/react-query'
import { MessageSquareTextIcon } from 'lucide-react'
import { useId, useRef, useState, type KeyboardEvent } from 'react'

import { putWorkspaceConfig } from '@/api/client'
import { useWorkspaceConfig, workspaceQueryKeys } from '@/api/queries'
import type { ResponseStyle, SetWorkspaceConfigInput, WorkStyle, WorkspaceConfigResponse } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { LoadingState, SettingsSkeleton } from '@/components/loading-state'
import { cn } from '@/lib/utils'
import { FormRow, SettingsCard, isCommitKey, useSavedFlash } from './form-row'

/** Mirrors `systemPrompt` in src/workspace/config.ts. */
const GLOBAL_PROMPT_MAX = 20_000

type StyleOption<T extends string> = { value: T; label: string; description: string }

const RESPONSE_STYLES: Array<StyleOption<ResponseStyle>> = [
  { value: 'short', label: 'Short (default)', description: 'To the point; agents elaborate only when you ask.' },
  { value: 'native', label: "Agent's native", description: 'cezar leaves response length to the agent.' },
]

const WORK_STYLES: Array<StyleOption<WorkStyle>> = [
  {
    value: 'lean',
    label: 'Lean (default)',
    description: 'Related tests and scoped type checks only, headless browsers, no leftover processes, nothing beyond the request.',
  },
  { value: 'native', label: "Agent's native", description: 'cezar adds no work rules; the agent and the repository decide.' },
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
  const [workSaved, flashWork] = useSavedFlash()
  const saveWork = useMutation({
    mutationFn: (workStyle: WorkStyle) => putWorkspaceConfig({ workStyle }),
    onSuccess: (result) => {
      queryClient.setQueryData(workspaceQueryKeys.config, result)
      flashWork()
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })
  const work = saveWork.isPending ? saveWork.variables : config.workStyle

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
        <StyleGroup
          label="Response style"
          slot="response-style"
          options={RESPONSE_STYLES}
          value={style}
          pending={saveStyle.isPending}
          onChange={(next) => saveStyle.mutate(next)}
        />
      </FormRow>
      <FormRow
        stacked
        saved={workSaved}
        label="Work style"
        description="How much time and machine agents spend checking their work. Lean keeps parallel tasks from running whole test suites and type checks at once. Your global instructions still win. A change reaches running tasks from their next session."
      >
        <StyleGroup
          label="Work style"
          slot="work-style"
          options={WORK_STYLES}
          value={work}
          pending={saveWork.isPending}
          onChange={(next) => saveWork.mutate(next)}
        />
      </FormRow>
    </SettingsCard>
  )
}

/**
 * A radio group with a roving tab stop: Tab lands on the selected option, the arrow keys move and
 * select (WAI-ARIA radio pattern). A save in flight ignores input rather than disabling the
 * buttons, which would drop keyboard focus.
 */
function StyleGroup<T extends string>({
  label,
  slot,
  options,
  value,
  pending,
  onChange,
}: {
  label: string
  slot: string
  options: Array<StyleOption<T>>
  value: T | undefined
  pending: boolean
  onChange: (value: T) => void
}) {
  const id = useId()
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const choose = (next: T) => {
    if (!pending && next !== value) onChange(next)
  }
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key]
    if (!step) return
    event.preventDefault()
    const next = (index + step + options.length) % options.length
    refs.current[next]?.focus()
    choose(options[next]!.value)
  }
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-busy={pending || undefined}
      data-slot={slot}
      className="flex w-full flex-col gap-1.5"
    >
      {options.map((option, index) => {
        const checked = option.value === value
        return (
          <button
            key={option.value}
            ref={(element) => { refs.current[index] = element }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-labelledby={`${id}-${option.value}-label`}
            aria-describedby={`${id}-${option.value}-description`}
            tabIndex={checked || (value === undefined && index === 0) ? 0 : -1}
            data-value={option.value}
            onClick={() => choose(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              'flex min-h-11 items-start gap-3 rounded-md border px-3 py-2 text-left transition-colors',
              'outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              checked ? 'border-foreground/40 bg-muted' : 'border-border bg-card hover:bg-muted/50',
            )}
          >
            <span
              aria-hidden="true"
              data-slot={`${slot}-indicator`}
              className={cn(
                'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                checked ? 'border-foreground' : 'border-muted-foreground/60',
              )}
            >
              {checked ? <span className="size-2 rounded-full bg-foreground" /> : null}
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span id={`${id}-${option.value}-label`} className="text-ui font-medium text-foreground">{option.label}</span>
              <span id={`${id}-${option.value}-description`} className="text-meta text-muted-foreground">{option.description}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
