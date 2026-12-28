import { ArrowLeftIcon, SparklesIcon } from 'lucide-react'

import { useSidebarNavigate } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

import { openPrepModal, useApplyAndSwitch, usePrepState } from './prep-new-view'
import { useSwitchView } from './view-preference'

// One violet tint for every "experimental" marker, so the pill and the tag cannot drift.
const EXPERIMENTAL_TINT = 'border-[color-mix(in_srgb,var(--violet)_50%,var(--border))] bg-violet/12 text-foreground'

/** "New view · experimental" (prototype `vpill`): says where you are, and is the way back to Classic. */
export function NewViewPill({ className }: { className?: string }) {
  const switchView = useSwitchView()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="new-view-pill"
          title="You are trying the experimental new view"
          className={cn(
            // Prototype `.vpill`.
            EXPERIMENTAL_TINT,
            'inline-flex shrink-0 items-center rounded-full border px-[9px] py-[3px] text-meta leading-normal outline-none transition-colors hover:bg-violet/20 focus-visible:ring-[3px] focus-visible:ring-ring/50',
            className,
          )}
        >
          New view · experimental
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72" data-slot="new-view-pill-popover">
        <p className="text-ui font-semibold">You are trying the experimental new view</p>
        <p className="mt-1 text-meta text-muted-foreground">
          Workspaces and goals over the same tasks, workflows and automations. Classic shows the same data; nothing moves when you switch.
        </p>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => switchView('classic')} data-slot="back-to-classic">
          <ArrowLeftIcon aria-hidden="true" />
          Back to Classic
        </Button>
      </PopoverContent>
    </Popover>
  )
}

function useTryNewViewAction() {
  const switchView = useSwitchView()
  const onNavigate = useSidebarNavigate()
  const prep = usePrepState()
  const { switchNow, busy } = useApplyAndSwitch()
  const subtitle =
    prep.status === 'running'
      ? 'Preparing… open to see progress'
      : prep.status === 'ready'
        ? 'Ready to switch'
        : prep.status === 'failed'
          ? 'Stopped · open to try again'
          : 'Workspaces and goals'

  function activate() {
    onNavigate?.()
    if (prep.status === 'ready') {
      void switchNow()
      return
    }
    if (prep.status === 'idle' || prep.status === 'running' || prep.status === 'failed') {
      openPrepModal()
      return
    }
    switchView('new')
  }

  return { subtitle, busy, activate }
}

/** Classic's settings/more popover entry: the same action inside the footer `⋯` menu (desktop and phone). */
export function TryNewViewMenuItem() {
  const { subtitle, busy, activate } = useTryNewViewAction()
  return (
    <DropdownMenuItem
      data-slot="try-new-view-menu-item"
      disabled={busy}
      onSelect={activate}
      className="min-h-11 items-start gap-2.5 py-2 text-ui md:min-h-0 no-hover:min-h-11"
    >
      <SparklesIcon className="mt-0.5 size-4 shrink-0 text-violet" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="font-medium text-foreground">Try new view</span>
          <ExperimentalTag />
        </span>
        <span className="block truncate text-meta text-muted-foreground">{subtitle}</span>
      </span>
    </DropdownMenuItem>
  )
}

function ExperimentalTag() {
  return (
    <span data-slot="experimental-tag" className={cn(EXPERIMENTAL_TINT, 'rounded-full border px-1.5 text-meta leading-normal')}>
      Experimental
    </span>
  )
}
