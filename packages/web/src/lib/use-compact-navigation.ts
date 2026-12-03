import { useLayoutEffect, useState, type RefObject } from 'react'

// Sidebar plus main-view room (spec 2026-10-31-managers, Phones); embedded shells use their own width.
export const DESKTOP_NAV_MIN_WIDTH = 1024

export function useCompactNavigation(ref: RefObject<HTMLElement | null>): boolean {
  const [compact, setCompact] = useState(() => window.innerWidth < DESKTOP_NAV_MIN_WIDTH)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const update = (width: number) => {
      setCompact((width > 0 ? width : window.innerWidth) < DESKTOP_NAV_MIN_WIDTH)
    }
    const measure = () => update(element.getBoundingClientRect().width)
    if (typeof ResizeObserver !== 'undefined') {
      // The initial observation arrives with layout. Reading the rect in the mount effect
      // would force layout of the whole new shell before the browser can paint it.
      const observer = new ResizeObserver(([entry]) => {
        const width = entry?.borderBoxSize?.[0]?.inlineSize
        if (width === undefined) measure()
        else update(width)
      })
      observer.observe(element, { box: 'border-box' })
      return () => observer.disconnect()
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [ref])
  return compact
}
