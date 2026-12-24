import { useEffect, useState } from 'react'

/** How long the target is kept in view while sections above it fill in. */
export const ANCHOR_SEEK_MS = 1200
/** How long the target stays highlighted. */
export const ANCHOR_HIGHLIGHT_MS = 2200

const USER_SCROLL_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

/** `#set-agent` / `#agent%20x` → the element id it names, through `aliases`. */
export function anchorTarget(hash: string, aliases: Readonly<Record<string, string>> = {}): string | null {
  let raw = hash.replace(/^#/, '').trim()
  try {
    raw = decodeURIComponent(raw)
  } catch {
    // A malformed escape names the id as written.
  }
  if (!raw) return null
  return aliases[raw] ?? raw
}

/**
 * Scrolls to the element `targetId` names and keeps it there while the page settles (sections
 * above it fill in as their data answers; b544f6b1d), stopping at once when the user scrolls.
 * Returns the id to highlight while the highlight lasts. `ready` holds the seek until the
 * container has rendered; it is a boolean so a refetch never seeks again.
 */
export function useAnchorSeek(targetId: string | null, ready = true): string | null {
  const [highlighted, setHighlighted] = useState<string | null>(null)
  useEffect(() => {
    // A new target drops the old highlight even when the new one never resolves.
    setHighlighted(null)
    if (!targetId || !ready) return
    let frame = 0
    let stopped = false
    let clearTimer: number | undefined
    const started = performance.now()
    const stop = () => {
      stopped = true
    }
    // Any scroll the user starts (wheel, touch, keys, scrollbar drag) ends the seek.
    for (const type of USER_SCROLL_EVENTS) window.addEventListener(type, stop, { once: true, passive: true })
    const seek = () => {
      if (stopped) return
      const element = document.getElementById(targetId)
      if (element) {
        element.scrollIntoView({ block: 'start' })
        if (clearTimer === undefined) {
          setHighlighted(targetId)
          clearTimer = window.setTimeout(() => setHighlighted((current) => (current === targetId ? null : current)), ANCHOR_HIGHLIGHT_MS)
        }
      }
      if (performance.now() - started < ANCHOR_SEEK_MS) frame = requestAnimationFrame(seek)
    }
    frame = requestAnimationFrame(seek)
    return () => {
      cancelAnimationFrame(frame)
      if (clearTimer !== undefined) window.clearTimeout(clearTimer)
      for (const type of USER_SCROLL_EVENTS) window.removeEventListener(type, stop)
    }
  }, [targetId, ready])
  return highlighted
}
