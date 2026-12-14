import { IconTooltip } from '@/components/ui/icon-tooltip'
import { cn } from '@/lib/utils'

import { myMessagePreview } from './my-messages'
import type { MyMessagesNav } from './use-my-messages-nav'

/**
 * The new view's message rail: one tick per message of yours, the ones on screen lit; a click
 * jumps to it. Reuses the jump pill's list and jumps (spec 2026-11-17-my-message-navigation).
 */
export function MyMessagesRail({ nav, className }: { nav: MyMessagesNav; className?: string }) {
  const lit = new Set(nav.targets.onScreen)
  return (
    <nav data-slot="my-messages-rail" aria-label="Your messages" className={cn('flex max-h-[40vh] flex-col items-center gap-px overflow-y-auto [scrollbar-width:none]', className)}>
      {nav.items.map((item) => {
        const preview = myMessagePreview(item.text) || (item.images + item.files > 0 ? 'Attachment' : 'Message')
        const on = lit.has(item.id)
        return (
          <IconTooltip key={item.id} label={<span className="line-clamp-3">{preview}</span>} side="right" delay={100}>
            <button
              type="button"
              data-slot="my-messages-tick"
              data-on={on || undefined}
              aria-label={`Jump to: ${preview.slice(0, 80)}`}
              aria-current={on || undefined}
              onClick={() => void nav.jumpTo(item.id)}
              className="group grid h-1.5 w-5 place-items-center rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <span className={cn('h-0.5 w-3 rounded-full transition-colors', on ? 'bg-muted-foreground' : 'bg-border group-hover:bg-soft-foreground')} />
            </button>
          </IconTooltip>
        )
      })}
    </nav>
  )
}
