import { ArrowLeftIcon, SparklesIcon } from 'lucide-react'

import { useSidebarNavigate } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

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

/** Classic's way in (prototype `trynew`): a quiet row under the brand, desktop sidebar and phone drawer alike. */
export function TryNewViewEntry() {
  const switchView = useSwitchView()
  const onNavigate = useSidebarNavigate()
  return (
    <button
      type="button"
      data-slot="try-new-view"
      onClick={() => {
        onNavigate?.()
        switchView('new')
      }}
      className="mx-3 mb-2 flex min-h-11 items-center gap-2.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-0"
    >
      <SparklesIcon className="size-4 shrink-0 text-violet" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block text-ui font-semibold">Try the new view</span>
        <span className="block truncate text-meta text-muted-foreground">Workspaces and goals · preview</span>
      </span>
    </button>
  )
}

/** The folded rail's way in: the same switch as `TryNewViewEntry`, as one icon. */
export function TryNewViewRailEntry() {
  const switchView = useSwitchView()
  return (
    <IconTooltip label="Try the new view · preview" side="right">
      <button
        type="button"
        data-slot="rail-try-new-view"
        aria-label="Try the new view"
        onClick={() => switchView('new')}
        className="flex size-8 shrink-0 items-center justify-center rounded-md text-violet outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <SparklesIcon className="size-4" aria-hidden="true" />
      </button>
    </IconTooltip>
  )
}
