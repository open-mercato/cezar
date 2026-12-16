import { ArchiveIcon, ArchiveRestoreIcon } from 'lucide-react'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { archiveToggleTooltip } from '@/lib/archive-copy'
import { cn } from '@/lib/utils'

/**
 * The row-level archive control — `PinToggle`'s sibling in a list row's hover actions. Archive in
 * the active view, restore in the archived one; the record says which. `stopPropagation` for the
 * same reason as the pin: the row behind it is a navigation target.
 */
export function ArchiveToggle({
  archived,
  activeStatus,
  onToggle,
  className,
}: {
  archived: boolean
  /** Live status label when archiving a still-active task (e.g. `running`, `monitoring`). */
  activeStatus?: string
  /** Called with the state the user is asking for — `true` to archive, `false` to restore. */
  onToggle: (archived: boolean) => void
  className?: string
}) {
  const Icon = archived ? ArchiveRestoreIcon : ArchiveIcon
  const ariaLabel = archived ? 'Unarchive task' : activeStatus ? `Archive task (${activeStatus})` : 'Archive task'
  return (
    <IconTooltip label={archiveToggleTooltip(archived, activeStatus)}>
      <button
        type="button"
        data-slot="archive-toggle"
        aria-label={ariaLabel}
        onClick={(event) => {
          event.stopPropagation()
          onToggle(!archived)
        }}
        className={cn(
          'inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-soft-foreground transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
          className,
        )}
      >
        <Icon className="size-3" aria-hidden="true" />
      </button>
    </IconTooltip>
  )
}
