import { Link } from 'react-router'

import { Button } from '@/components/ui/button'
import { inlineReferenceText } from '@/lib/managers'
import { cn } from '@/lib/utils'

/** How many answers a row shows before "+N more" (item-3b15c6). */
export const OPTION_CHIP_LIMIT = 3

/**
 * A question's answers on their own wrapping line under the title: each chip truncates to one
 * line, so long labels never squeeze the title column (item-3b15c6).
 */
export function OptionChips({ options, href, onPick, busy = false, slot, primaryFirst = false, className }: {
  options: readonly string[]
  /** Where "+N more" goes: the item's own page, where every answer is listed. */
  href: string
  onPick: (label: string) => void
  busy?: boolean
  /** Each chip's data-slot, kept per surface for its tests. */
  slot: string
  primaryFirst?: boolean
  className?: string
}) {
  const shown = options.slice(0, OPTION_CHIP_LIMIT)
  const more = options.length - shown.length
  return (
    <div data-slot="option-chips" className={cn('relative flex min-w-0 flex-wrap items-center gap-1.5', className)}>
      {shown.map((label, position) => {
        // The label reads as words (`#12`), never a raw `[[pr:…]]` marker; the answer sends it as written.
        const text = inlineReferenceText(label)
        return (
          <Button key={label} size="sm" variant={primaryFirst && position === 0 ? 'primary' : 'outline'} disabled={busy} data-slot={slot}
            title={text}
            className="min-w-0 max-w-full shrink justify-start md:max-w-[22rem]"
            onClick={() => onPick(label)}>
            <span className="truncate">{text}</span>
          </Button>
        )
      })}
      {more > 0 ? (
        <Button asChild size="sm" variant="ghost">
          <Link to={href} data-slot="option-chips-more">+{more} more</Link>
        </Button>
      ) : null}
    </div>
  )
}
