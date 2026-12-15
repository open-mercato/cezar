import { useState, type ReactNode } from 'react'

import { cn } from '@/lib/utils'

/** More source lines (or characters, for wrapped paragraphs) than this collapses a sent message. */
export const COLLAPSE_LINES = 12
export const COLLAPSE_CHARS = 1500

export function isLongMessage(text: string): boolean {
  return text.split('\n').length > COLLAPSE_LINES || text.length > COLLAPSE_CHARS
}

/**
 * A sent message's body, clipped to about twelve lines with a Show more / Show less toggle
 * when it is long (item-975a90): a pasted brief otherwise fills several screens of the thread.
 * The clipped text stays in the DOM, so copy, find-in-page and reply-selection still reach it.
 */
export function CollapsibleMessage({ text, children }: { text: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false)
  if (!isLongMessage(text)) return <>{children}</>
  return (
    <>
      <div
        data-slot="bubble-collapsible"
        data-expanded={expanded ? 'true' : 'false'}
        className={cn(
          'min-w-0',
          !expanded && 'max-h-[18.6em] overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]',
        )}
      >
        {children}
      </div>
      <button
        type="button"
        data-slot="bubble-expand"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="mt-1 rounded-sm text-label font-medium text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none pointer-coarse:min-h-11"
      >
        {expanded ? 'Show less' : 'Show more'}
      </button>
    </>
  )
}
