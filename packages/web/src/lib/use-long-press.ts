import { useCallback, useEffect, useRef } from 'react'
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react'

import { isCezarShell, shellRequest } from '@/lib/phone-app'

/**
 * Press-and-hold on a button that ALSO has a tap action (the composer's Dispatch toggle:
 * tap = on/off, hold = its settings). One hook so the two gestures cannot disagree about
 * which of them a pointer sequence was:
 *
 *  - pointerdown starts a timer; `delayMs` later (default 450 ms) without the pointer having
 *    moved more than `moveTolerance` px, `onLongPress` fires and the trailing `click` the
 *    browser sends after pointerup is swallowed — otherwise a hold would open the settings AND
 *    flip the toggle;
 *  - a pointerup/cancel before the timer, or a move past the tolerance (the user is scrolling
 *    the pill row on a phone), cancels the hold and the click goes through as a tap;
 *  - `contextmenu` (a right-click, or Android's long-press) is the same secondary action, with
 *    the native menu suppressed — a hold on a toggle must not pop the browser's copy/inspect
 *    menu over it;
 *  - a scroll anywhere while the timer runs cancels it too (a list scrolled by momentum, or a
 *    browser that scrolls without sending pointercancel);
 *  - the keyboard gets an explicit route to the secondary action, since it cannot hold:
 *    ArrowDown or Shift+Enter. Plain Enter/Space stay the button's native click.
 *
 * Handlers are stable across renders (the latest callbacks are read through refs), so they can
 * be spread onto the button without re-binding Radix's own composed handlers each render.
 */
export interface LongPressOptions {
  onLongPress: () => void
  onClick?: () => void
  /** Hold time before the press counts as long, in ms. */
  delayMs?: number
  /** Pointer travel that cancels the hold, in px. */
  moveTolerance?: number
  /** Only a touch or pen hold counts: a mouse has right-click (a row menu, not a toggle). */
  touchOnly?: boolean
  /** Only the hold timer triggers the action. Keyboard and mouse shortcuts stay with the caller. */
  holdOnly?: boolean
  /** A short tick when the hold fires (`pressHaptic`). */
  haptic?: boolean
  /** Let browsers open their link context menu for a right-click or the Menu key. */
  nativeLinkMenu?: boolean
}

export interface LongPressHandlers {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void
  onPointerMove: (event: PointerEvent<HTMLElement>) => void
  onPointerUp: (event: PointerEvent<HTMLElement>) => void
  onPointerCancel: (event: PointerEvent<HTMLElement>) => void
  onPointerLeave: (event: PointerEvent<HTMLElement>) => void
  onContextMenu: (event: MouseEvent<HTMLElement>) => void
  onClick: (event: MouseEvent<HTMLElement>) => void
  /** Swallows the click a hold leaves behind before a child (a row's link) sees it. */
  onClickCapture: (event: MouseEvent<HTMLElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
}

export const LONG_PRESS_DELAY_MS = 450
export const LONG_PRESS_MOVE_TOLERANCE_PX = 8

/** No text selection or iOS link callout while a finger holds a pressable row. */
export const PRESSABLE_CLASS = 'pointer-coarse:select-none [-webkit-touch-callout:none]'

// React bubbles portal events through the row even though their targets are outside its DOM.
const isInside = (event: { currentTarget: HTMLElement; target: EventTarget }) =>
  event.target instanceof Node && event.currentTarget.contains(event.target)

// Keyboard and assistive activation have detail 0, even when a previous hold ended elsewhere.
const swallows = (fired: boolean, event: MouseEvent<HTMLElement>) =>
  fired && event.detail > 0

/** A short tick the moment a hold opens something: the native shells by `cezar://haptic`, Android Chrome by vibrate. */
export function pressHaptic(): void {
  if (isCezarShell()) shellRequest.open('cezar://haptic')
  else if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(10)
}

export function useLongPress({
  onLongPress,
  onClick,
  delayMs = LONG_PRESS_DELAY_MS,
  moveTolerance = LONG_PRESS_MOVE_TOLERANCE_PX,
  touchOnly = false,
  holdOnly = false,
  haptic = false,
  nativeLinkMenu = false,
}: LongPressOptions): LongPressHandlers {
  const latest = useRef({ onLongPress, onClick })
  latest.current = { onLongPress, onClick }
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const origin = useRef({ x: 0, y: 0 })
  // Set when the secondary action fired for the CURRENT press, so the click that follows the
  // pointerup is swallowed. Reset on the next pointerdown — a right-click has no trailing click,
  // and the flag must not eat the next ordinary tap instead.
  const fired = useRef(false)

  const stopScrollWatch = useRef<(() => void) | null>(null)

  const cancel = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
    stopScrollWatch.current?.()
    stopScrollWatch.current = null
  }, [])

  useEffect(() => cancel, [cancel])

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (!isInside(event)) return
      fired.current = false
      cancel()
      // Only the primary button holds; a right-button press reaches us as `contextmenu`.
      if (event.button !== 0) return
      if (touchOnly && event.pointerType !== 'touch' && event.pointerType !== 'pen') return
      origin.current = { x: event.clientX ?? 0, y: event.clientY ?? 0 }
      timer.current = setTimeout(() => {
        timer.current = null
        stopScrollWatch.current?.()
        stopScrollWatch.current = null
        fired.current = true
        if (haptic) pressHaptic()
        latest.current.onLongPress()
      }, delayMs)
      // Capture: a scroll of any ancestor (the page's own scroller) does not bubble to window.
      if (typeof window !== 'undefined') {
        window.addEventListener('scroll', cancel, { capture: true, passive: true })
        stopScrollWatch.current = () => window.removeEventListener('scroll', cancel, { capture: true })
      }
    },
    [cancel, delayMs, haptic, touchOnly],
  )

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (timer.current === null) return
      const dx = (event.clientX ?? 0) - origin.current.x
      const dy = (event.clientY ?? 0) - origin.current.y
      if (Math.hypot(dx, dy) > moveTolerance) cancel()
    },
    [cancel, moveTolerance],
  )

  const onContextMenu = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (!isInside(event)) return
      // A touch press still holding may leave a click behind; a right-click or the Menu key never does.
      const holding = timer.current !== null
      const pointerType = (event.nativeEvent as Partial<globalThis.PointerEvent>).pointerType
      if (holdOnly) {
        // A phone can send contextmenu during or after the timer. Leave the press intact and
        // let the timer decide whether the finger held still long enough.
        if (holding || pointerType === 'touch' || pointerType === 'pen') event.preventDefault()
        return
      }
      if (nativeLinkMenu && !holding && pointerType !== 'touch' && pointerType !== 'pen'
        && event.target instanceof Element && event.target.closest('a[href]')) return
      event.preventDefault()
      cancel()
      // The hold timer may already have opened it (Android sends contextmenu AFTER the hold);
      // once per press is enough.
      if (fired.current) return
      if (holding) fired.current = true
      latest.current.onLongPress()
    },
    [cancel, holdOnly, nativeLinkMenu],
  )

  const onClickHandler = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!isInside(event)) return
    if (swallows(fired.current, event)) {
      fired.current = false
      event.preventDefault()
      return
    }
    latest.current.onClick?.()
  }, [])

  const onClickCapture = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!isInside(event) || !swallows(fired.current, event)) return
    fired.current = false
    // Both: the router's handler never runs, and the anchor's native navigation is cancelled.
    event.preventDefault()
    event.stopPropagation()
  }, [])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (holdOnly || !isInside(event)) return
    if (event.key === 'ArrowDown' || (event.key === 'Enter' && event.shiftKey)) {
      event.preventDefault()
      latest.current.onLongPress()
    }
  }, [holdOnly])

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onContextMenu,
    onClick: onClickHandler,
    onClickCapture,
    onKeyDown,
  }
}
