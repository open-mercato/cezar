import { ArrowLeftIcon, SparklesIcon } from 'lucide-react'

import { useSidebarNavigate } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

import { openPrepModal, useApplyAndSwitch, usePrepState } from './prep-new-view'
import { useSwitchView } from './view-preference'

/** "New view · preview" (prototype `vpill`): says where you are, and is the way back to Classic. */
export function NewViewPill({ className }: { className?: string }) {
  const switchView = useSwitchView()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="new-view-pill"
          title="You are trying the new view"
          className={cn(
            // Prototype `.vpill`.
            'inline-flex shrink-0 items-center rounded-full border border-[color-mix(in_srgb,var(--violet)_50%,var(--border))] bg-violet/12 px-[9px] py-[3px] text-[11.5px] leading-normal text-foreground outline-none transition-colors hover:bg-violet/20 focus-visible:ring-[3px] focus-visible:ring-ring/50',
            className,
          )}
        >
          New view · preview
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72" data-slot="new-view-pill-popover">
        <p className="text-ui font-semibold">You are trying the new view</p>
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
          : 'Workspaces and goals · preview'
  const railLabel =
    prep.status === 'running'
      ? 'Preparing your new view…'
      : prep.status === 'ready'
        ? 'Your new view is ready · switch'
        : 'Try the new view · preview'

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

  return { subtitle, railLabel, busy, activate }
}

/** Classic's sidebar & phone drawer card: opens the background prep dialog when setup is pending, or switches straight in once ready. */
export function TryNewViewEntry() {
  const { subtitle, busy, activate } = useTryNewViewAction()
  return (
    <button
      type="button"
      data-slot="try-new-view"
      disabled={busy}
      onClick={activate}
      className="mx-3 mb-2 flex min-h-11 items-center gap-2.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60 md:min-h-0"
    >
      <SparklesIcon className="size-4 shrink-0 text-violet" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block text-ui font-semibold">Try the new view</span>
        <span className="block truncate text-meta text-muted-foreground">{subtitle}</span>
      </span>
    </button>
  )
}

/** The folded rail's way in: the same entry as `TryNewViewEntry`, as one icon. */
export function TryNewViewRailEntry() {
  const { railLabel, busy, activate } = useTryNewViewAction()
  return (
    <IconTooltip label={railLabel} side="right">
      <button
        type="button"
        data-slot="rail-try-new-view"
        aria-label="Try the new view"
        disabled={busy}
        onClick={activate}
        className="flex size-8 shrink-0 items-center justify-center rounded-md text-violet outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60"
      >
        <SparklesIcon className="size-4" aria-hidden="true" />
      </button>
    </IconTooltip>
  )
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
        <span className="block font-medium text-foreground">Try new view</span>
        <span className="block truncate text-meta text-muted-foreground">{subtitle}</span>
      </span>
    </DropdownMenuItem>
  )
}
