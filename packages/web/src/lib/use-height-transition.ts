import { useLayoutEffect, useRef, type RefObject } from 'react'

export const HEIGHT_MS = 220
export const HEIGHT_EASE = 'cubic-bezier(0.2, 0, 0, 1)'

/**
 * A fold eases the element's height instead of snapping: one measurement per toggle and one Web
 * Animation the browser runs on its own; `reveal` names the part that fades in, on opacity/transform
 * only. A toggle mid-animation starts from the height on screen. Reduced motion snaps.
 * Call the returned `capture` right before the change that `state` reflects.
 */
export function useHeightTransition<S>(ref: RefObject<HTMLElement | null>, state: S, reveal?: (el: HTMLElement, state: S) => HTMLElement | null | undefined) {
  const from = useRef<number | null>(null)
  const first = useRef(true)
  const revealRef = useRef(reveal)
  revealRef.current = reveal
  // Read before React swaps the content, so the animation starts from what is on screen.
  const capture = () => {
    const el = ref.current
    if (el) from.current = el.getBoundingClientRect().height
  }
  useLayoutEffect(() => {
    const el = ref.current
    const start = from.current
    from.current = null
    if (first.current) {
      first.current = false
      return
    }
    if (!el || start === null || typeof el.animate !== 'function') return
    if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    for (const running of el.getAnimations?.() ?? []) running.cancel()
    const end = el.getBoundingClientRect().height
    if (Math.abs(end - start) < 1) return
    el.animate({ height: [`${start}px`, `${end}px`], overflow: ['hidden', 'hidden'] }, { duration: HEIGHT_MS, easing: HEIGHT_EASE })
    revealRef.current?.(el, state)?.animate({ opacity: [0, 1], transform: [`translateY(${end < start ? -6 : 8}px)`, 'none'] }, { duration: HEIGHT_MS, easing: HEIGHT_EASE })
  }, [ref, state])
  return capture
}
