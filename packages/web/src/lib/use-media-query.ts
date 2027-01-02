import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'

/**
 * A width that stands in for the viewport's in width queries. Only design mode's inline cells set
 * it (the `--html` export renders every width in one page); the app never does.
 */
export const MediaWidthContext = createContext<number | null>(null)

/** `query` answered against `width` when it is only `min-width`/`max-width` in px; otherwise undefined. */
export function widthQueryMatches(query: string, width: number): boolean | undefined {
  const parts = query.split(/\s+and\s+/i)
  let matches = true
  for (const part of parts) {
    const found = /^\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)$/i.exec(part.trim())
    if (!found) return undefined
    const limit = Number(found[2])
    matches &&= found[1]!.toLowerCase() === 'min' ? width >= limit : width <= limit
  }
  return matches
}

/** Does the viewport match `query` right now — live, so a rotated phone re-renders. Without
 *  `matchMedia` (jsdom) the answer is false. */
export function useMediaQuery(query: string): boolean {
  const width = useContext(MediaWidthContext)
  const fixed = width === null ? undefined : widthQueryMatches(query, width)
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = fixed === undefined && typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null
      if (!list) return () => {}
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    [query, fixed],
  )
  return useSyncExternalStore(
    subscribe,
    () => fixed ?? (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false),
    () => fixed ?? false,
  )
}

/** Below Tailwind's `md` — the header's and the strip's phone breakpoint. */
export const PHONE_QUERY = '(max-width: 767px)'
