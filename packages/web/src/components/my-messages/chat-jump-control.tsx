import { ArrowDownIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { freshLabel } from './my-messages'
import { MyMessagesPill } from './my-messages-pill'
import type { MyMessagesNav } from './use-my-messages-nav'

/**
 * A chat's way back to its tail: the "your messages" pill once there is a message to step to,
 * else the plain ↓ it grew out of (spec 2026-11-17-my-message-navigation). One control, never two.
 */
export function ChatJumpControl({ nav, onLatest, latestLabel = 'Scroll to bottom', latestSlot, fresh = 0 }: {
  nav: MyMessagesNav
  onLatest: () => void
  latestLabel?: string
  latestSlot: string
  /** Messages that arrived below while the reader was scrolled up. */
  fresh?: number
}) {
  if (nav.items.length > 0) return <MyMessagesPill nav={nav} onLatest={onLatest} latestLabel={latestLabel} latestSlot={latestSlot} fresh={fresh} />
  if (fresh > 0) {
    return (
      <button
        type="button"
        aria-label={`${latestLabel}, ${freshLabel(fresh)}`}
        data-slot={latestSlot}
        data-fresh={fresh}
        onClick={onLatest}
        className="flex h-9 items-center gap-1.5 rounded-full border border-violet/40 bg-background pr-3.5 pl-3 text-xs font-medium text-violet shadow-modal outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:h-11"
      >
        <ArrowDownIcon aria-hidden="true" className="size-3.5" />
        <span>{freshLabel(fresh)}</span>
      </button>
    )
  }
  return (
    <button
      type="button"
      aria-label={latestLabel}
      data-slot={latestSlot}
      onClick={onLatest}
      className="flex size-9 items-center justify-center rounded-full border border-border bg-background shadow-modal outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:size-11"
    >
      <ArrowDownIcon aria-hidden="true" className="size-4" />
    </button>
  )
}

/**
 * The strip the control floats in, right above a composer: over the transcript's tail on a wide
 * screen, its own row on a phone, where card buttons span the column (item 7f84e6).
 */
export function ChatJumpStrip({ slot, children }: { slot: string; children: ReactNode }) {
  return (
    <div className="relative mx-auto w-full min-w-0 max-w-[860px] px-3 md:px-6">
      <div data-slot={slot} className="pointer-events-none absolute inset-x-0 bottom-full flex justify-center gap-2 pb-2 *:pointer-events-auto empty:hidden max-md:static max-md:pt-2 max-md:pb-1">
        {children}
      </div>
    </div>
  )
}
