import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type TouchEvent } from 'react'

import { bindCardFoldDrag } from '@/lib/card-fold-drag'
import { HEIGHT_EASE, useHeightTransition } from '@/lib/use-height-transition'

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

// The card last unfolded on purpose: stepping onto it must not fold it again.
let unfoldedOnPurpose: string | undefined

/**
 * The fold a merge card takes over from the one it replaces, so a queue steps at one height. Reads
 * only, so it is safe while rendering; `saveInheritedFold` stores it once the card is on show.
 */
export function inheritedFold(from: string, to: string): boolean {
  return readFolded(unfoldedOnPurpose === to ? to : from)
}

export function saveInheritedFold(decisionId: string, folded: boolean) {
  writeFolded(decisionId, folded)
  unfoldedOnPurpose = undefined
}

/** Unfold a card from elsewhere (the top bar's "Open question"), mounted or not. */
export function unfoldQuestion(decisionId: string) {
  unfoldedOnPurpose = decisionId
  writeFolded(decisionId, false)
  globalThis.dispatchEvent?.(new CustomEvent(UNFOLD_EVENT, { detail: decisionId }))
}

/**
 * A question card's fold, per card and kept across reloads. A card never seen starts unfolded,
 * unless it takes over the fold of the card it replaces (`inherited`).
 */
export function useQuestionFold(decisionId: string, enabled: boolean, inherited?: boolean) {
  const [folded, setState] = useState(() => enabled && (inherited ?? readFolded(decisionId)))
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

const FOLD_EASE = HEIGHT_EASE

/** The card's fold eases its height (`useHeightTransition`); the part it reveals fades in. */
export function useFoldAnimation(box: RefObject<HTMLElement | null>, folded: boolean) {
  return useHeightTransition(box, folded, (el, isFolded) =>
    el.querySelector<HTMLElement>(isFolded ? '[data-slot="goal-reply-unfold"]' : '[data-slot="goal-reply-content"]'))
}

export function useCardFoldDrag(box: RefObject<HTMLElement | null>, enabled: boolean, folded: boolean, setFolded: (next: boolean) => void, scrollAreas?: string) {
  const set = useRef(setFolded)
  useLayoutEffect(() => { set.current = setFolded }, [setFolded])
  useLayoutEffect(() => {
    const card = box.current
    if (!enabled || !card) return
    return bindCardFoldDrag(card, { folded, onFold: (next) => set.current(next), scrollAreas })
  }, [box, enabled, folded, scrollAreas])
}

export function useCardFoldKey(enabled: boolean, toggle: () => void) {
  useEffect(() => {
    if (!enabled) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'f' && event.key !== 'F') return
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role=dialog], [role=menu], [role=listbox]'))) return
      event.preventDefault()
      toggle()
    }
    globalThis.addEventListener('keydown', onKey)
    return () => globalThis.removeEventListener('keydown', onKey)
  }, [enabled, toggle])
}

// A pager step (‹ ›, a swipe, Next) arms a slide on the card it leaves, only while the step is under way.
// Only that card unmounting hands it on, and only to the card mounted in the same commit: a failed step
// or a card arriving later never slides (#2818).
type QuestionMove = { step: 1 | -1; protectPublication?: boolean; jumpTo?: string }
type QuestionMoveOptions = Omit<QuestionMove, 'step'>
let armed: (QuestionMove & { from: string }) | undefined
let handoff: QuestionMove | undefined

const SETTLE_MS = 500

/** Arm a step that waits on a request; `settleQuestionMove` ends it. */
export function noteQuestionMove(from: string, step: 1 | -1, options: QuestionMoveOptions = {}) {
  armed = { from, step, ...options }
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
export function noteQuestionStep(from: string, step: 1 | -1, options?: QuestionMoveOptions) {
  noteQuestionMove(from, step, options)
  setTimeout(() => dropQuestionMove(from), 0)
}

/** Post can appear under the finger that just tapped: true until the settle window after `pause()` ends. */
export function usePublicationPause(): [paused: boolean, pause: () => void] {
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (!paused) return
    const timer = setTimeout(() => setPaused(false), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [paused])
  return [paused, () => setPaused(true)]
}

/** The card a pager step brought in slides and fades in, on transform/opacity only. */
export function useQuestionEnter(box: RefObject<HTMLElement | null>, id: string) {
  const [publicationPaused, pausePublication] = usePublicationPause()
  // The id it shows now: a revision in the same box changes it without leaving (`key={cursor.key}`).
  const shown = useRef(id)
  useLayoutEffect(() => { shown.current = id }, [id])
  useLayoutEffect(() => {
    const move = handoff?.jumpTo === undefined || handoff.jumpTo === shown.current ? handoff : undefined
    handoff = undefined
    // An action on the incoming card can appear under the tapping finger.
    if (move?.protectPublication) pausePublication()
    const el = box.current
    if (move?.jumpTo && el) {
      const target = el.querySelector<HTMLElement>('[data-slot="merge-card-queue"]')
        ?? el.querySelector<HTMLElement>('[data-slot="merge-card"]') ?? el
      target.focus({ preventScroll: true })
    }
    if (move && el && typeof el.animate === 'function' && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      el.animate({ opacity: [0, 1], transform: [`translateX(${move.step * 24}px)`, 'none'] }, { duration: 200, easing: FOLD_EASE })
    }
    // Only a real unmount hands the slide on.
    return () => {
      if (!armed || armed.from !== shown.current) return
      handoff = armed
      armed = undefined
      // Unmount cleanups and the next card's layout effects run in one commit; past it the hand-off is spent.
      queueMicrotask(() => { handoff = undefined })
    }
  }, [box])
  return publicationPaused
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
