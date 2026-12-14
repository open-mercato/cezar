import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type TouchEvent } from 'react'

// One key per card, so a card that never folded leaves nothing behind (item-f45f3b).
const FOLD_KEY = (decisionId: string) => `cez-goal-question-folded:${decisionId}`
const UNFOLD_EVENT = 'cez:goal-question-unfold'

function readFolded(decisionId: string): boolean {
  try {
    return globalThis.localStorage?.getItem(FOLD_KEY(decisionId)) === '1'
  } catch {
    return false
  }
}

function writeFolded(decisionId: string, folded: boolean) {
  try {
    if (folded) localStorage.setItem(FOLD_KEY(decisionId), '1')
    else localStorage.removeItem(FOLD_KEY(decisionId))
  } catch {
    // Private mode or a full store: the fold still holds for this mount.
  }
}

/** Unfold a card from elsewhere (the top bar's "Open question"), mounted or not. */
export function unfoldQuestion(decisionId: string) {
  writeFolded(decisionId, false)
  globalThis.dispatchEvent?.(new CustomEvent(UNFOLD_EVENT, { detail: decisionId }))
}

/** A question card's fold, per card and kept across reloads. A card never seen starts unfolded. */
export function useQuestionFold(decisionId: string, enabled: boolean) {
  const [folded, setState] = useState(() => enabled && readFolded(decisionId))
  useEffect(() => {
    if (!enabled) return
    const onUnfold = (event: Event) => {
      if ((event as CustomEvent<string>).detail === decisionId) setState(false)
    }
    globalThis.addEventListener(UNFOLD_EVENT, onUnfold)
    return () => globalThis.removeEventListener(UNFOLD_EVENT, onUnfold)
  }, [decisionId, enabled])
  const setFolded = (next: boolean) => {
    writeFolded(decisionId, next)
    setState(next)
  }
  return [enabled && folded, setFolded] as const
}

const FOLD_MS = 220
const FOLD_EASE = 'cubic-bezier(0.2, 0, 0, 1)'

/**
 * Folding eases the card's height instead of snapping: one measurement per toggle and one
 * Web Animation the browser runs on its own; the revealed content fades in on opacity/transform only.
 * A toggle mid-animation starts from the height on screen. Reduced motion snaps.
 */
export function useFoldAnimation(box: RefObject<HTMLElement | null>, folded: boolean) {
  const from = useRef<number | null>(null)
  const first = useRef(true)
  // Read before React swaps the content, so the animation starts from what is on screen.
  const capture = () => {
    const el = box.current
    if (el) from.current = el.getBoundingClientRect().height
  }
  useLayoutEffect(() => {
    const el = box.current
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
    el.animate({ height: [`${start}px`, `${end}px`] }, { duration: FOLD_MS, easing: FOLD_EASE })
    const shown = el.querySelector<HTMLElement>(folded ? '[data-slot="goal-reply-unfold"]' : '[data-slot="goal-reply-content"]')
    shown?.animate({ opacity: [0, 1], transform: [`translateY(${folded ? -6 : 8}px)`, 'none'] }, { duration: FOLD_MS, easing: FOLD_EASE })
  }, [box, folded])
  return capture
}

// A pager step (‹ ›, a swipe, Next) arms a slide on the card it leaves, only while the step is under way.
// Only that card unmounting hands it on, and only to the card mounted in the same commit: a failed step
// or a card arriving later never slides (#2818).
let armed: { from: string; step: number } | undefined
let handoff: { step: number } | undefined

const SETTLE_MS = 500

/** Arm a step that waits on a request; `settleQuestionMove` ends it. */
export function noteQuestionMove(from: string, step: 1 | -1) {
  armed = { from, step }
}

function dropQuestionMove(from: string) {
  if (armed?.from === from) armed = undefined
}

/** A refused step slides nothing; a done one waits briefly for the render that swaps the card. */
export function settleQuestionMove(from: string, ok: boolean) {
  if (ok) setTimeout(() => dropQuestionMove(from), SETTLE_MS)
  else dropQuestionMove(from)
}

/** Tests only: a step left armed by one test never reaches the next. */
export function __resetQuestionMoveForTests() {
  armed = undefined
  handoff = undefined
}

/** A local step (the pager's ‹ ›, a key, a swipe): its render lands within this task or never. */
export function noteQuestionStep(from: string, step: 1 | -1) {
  noteQuestionMove(from, step)
  setTimeout(() => dropQuestionMove(from), 0)
}

/** The card a pager step brought in slides and fades in, on transform/opacity only. */
export function useQuestionEnter(box: RefObject<HTMLElement | null>, id: string) {
  // The id it shows now: a revision in the same box changes it without leaving (`key={cursor.key}`).
  const shown = useRef(id)
  useLayoutEffect(() => { shown.current = id }, [id])
  useLayoutEffect(() => {
    const move = handoff
    handoff = undefined
    const el = box.current
    if (move && el && typeof el.animate === 'function' && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      el.animate({ opacity: [0, 1], transform: [`translateX(${move.step * 24}px)`, 'none'] }, { duration: 200, easing: FOLD_EASE })
    }
    // Only a real unmount hands the slide on.
    return () => {
      const step = armed?.from === shown.current ? armed.step : undefined
      if (step === undefined) return
      armed = undefined
      // Unmount cleanups and the next card's layout effects run in one commit; past it the hand-off is spent.
      handoff = { step }
      queueMicrotask(() => { handoff = undefined })
    }
  }, [box])
}

const FOLD_SWIPE_PX = 48

/**
 * A vertical swipe: down folds, up unfolds. A swipe down inside a scrolled card scrolls it instead,
 * so the card folds only from its top edge.
 */
export function useFoldSwipe(enabled: boolean, folded: boolean, setFolded: (next: boolean) => void, scroller?: () => HTMLElement | null) {
  const start = useRef<{ x: number; y: number; atTop: boolean } | null>(null)
  if (!enabled) return {}
  return {
    onTouchStart: (event: TouchEvent) => {
      const touch = event.touches[0]
      const box = scroller?.()
      const inside = box && event.target instanceof Node && box.contains(event.target)
      start.current = touch && event.touches.length === 1
        ? { x: touch.clientX, y: touch.clientY, atTop: !inside || box.scrollTop <= 0 }
        : null
    },
    onTouchEnd: (event: TouchEvent) => {
      const from = start.current
      start.current = null
      const touch = event.changedTouches[0]
      if (!from || !touch) return
      const dx = touch.clientX - from.x
      const dy = touch.clientY - from.y
      if (Math.abs(dy) < FOLD_SWIPE_PX || Math.abs(dy) < Math.abs(dx) * 1.5) return
      if (dy > 0 && !folded && from.atTop) setFolded(true)
      else if (dy < 0 && folded) setFolded(false)
    },
  }
}
