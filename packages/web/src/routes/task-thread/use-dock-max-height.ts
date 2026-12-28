import { useCallback, useState } from 'react'

/**
 * Bounds the thread dock to what the scroller leaves under the run header, so the docks above the
 * composer shrink and scroll instead of sliding their toggles under the header (#2804).
 */
export function useDockMaxHeight() {
  const [height, setHeight] = useState<number>()
  const ref = useCallback((dock: HTMLDivElement | null) => {
    if (!dock || typeof ResizeObserver === 'undefined') return
    let scroller = dock.parentElement
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    if (!scroller) return
    const header = dock.parentElement?.querySelector<HTMLElement>(':scope > [data-slot="run-header"]')
    const measure = () => {
      const free = scroller.clientHeight - (header?.offsetHeight ?? 0)
      setHeight(free > 0 ? free : undefined)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    if (header) observer.observe(header)
    measure()
    return () => observer.disconnect()
  }, [])
  return { ref, style: height === undefined ? undefined : { maxHeight: `calc(${height}px - var(--kb, 0px))` } }
}
