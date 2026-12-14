import type { ApiRun } from '@open-mercato/cezar-api-client'
import { ChevronDownIcon } from 'lucide-react'

import { usePatchRun } from '@/api/queries'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'

const MODES = [
  { value: 'autonomous', label: 'autonomous', desc: 'Carries on without asking you, from the next turn end' },
  { value: 'supervised', label: 'supervised', desc: 'Stops for you after the current turn' },
] as const

/** Switches a started task between autonomous and supervised. */
export function RunModeControl({ run, className }: { run: ApiRun; className?: string }) {
  const patch = usePatchRun(run.id)
  const mode = run.autonomous ? 'autonomous' : 'supervised'

  const pick = (next: string) => {
    if (next === mode) return
    const autonomous = next === 'autonomous'
    patch.mutate(
      { autonomous },
      {
        onSuccess: () =>
          toast(
            autonomous
              ? 'Autonomous from the next turn end. If the task is waiting, send it a message.'
              : 'Supervised: the task stops after its current turn.',
          ),
        onError: (error) => toast(error.message, { tone: 'danger' }),
      },
    )
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-slot="run-mode"
        aria-label={`Mode: ${mode}`}
        disabled={patch.isPending}
        className={cn('inline-flex items-center gap-0.5 rounded-sm hover:text-foreground disabled:opacity-50', className)}
      >
        {mode}
        <ChevronDownIcon className="size-3" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuRadioGroup value={mode} onValueChange={pick}>
          {MODES.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              <span className="flex flex-col">
                <span>{option.label}</span>
                <span className="text-xs text-muted-foreground">{option.desc}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
