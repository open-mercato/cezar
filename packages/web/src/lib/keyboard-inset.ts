import { useEffect, useRef, useState } from 'react'

import { isEditableTarget } from './use-command-shortcut'

/**
 * The iOS virtual-keyboard adapter (spec iOS checklist; tech research §7): Safari does NOT
 * resize the layout viewport when the keyboard opens, so a bottom-docked composer gets
 * covered. The fix is the `--kb` custom-property pattern — watch `visualViewport`, publish
 * the keyboard's overlap height as `--kb` on `:root`, and let the dock lift itself with
 * `bottom: var(--kb, 0px)`. `interactive-widget=resizes-content` in the viewport meta is the
 * progressive-enhancement layer above this; on engines that honor it the inset stays 0 and
 * this adapter is a no-op.
 *
 * Everything is written against structural stubs (`KeyboardWindow`), so tests drive keyboard
 * open/close without a real Safari.
 */

/** The subset of `VisualViewport` the math needs — stubbable. */
export interface KeyboardViewport {
  height: number
  offsetTop: number
  addEventListener(type: 'resize' | 'scroll', listener: () => void): void
  removeEventListener(type: 'resize' | 'scroll', listener: () => void): void
}

/** The subset of `window` the adapter reads. `visualViewport` is nullable per spec. */
export interface KeyboardWindow {
  innerHeight: number
  visualViewport: KeyboardViewport | null
}

/**
 * How many px of layout viewport the keyboard covers right now. The layout viewport keeps
 * `innerHeight`; the visual viewport shrinks to `height` and may pan down by `offsetTop` —
 * whatever remains below it is keyboard. Clamped at 0: URL-bar collapse can make the visual
 * viewport momentarily TALLER than `innerHeight`, which is not a keyboard.
 */
export function keyboardInset(win: KeyboardWindow): number {
  const viewport = win.visualViewport
  if (!viewport) return 0
  return Math.max(0, Math.round(win.innerHeight - viewport.height - viewport.offsetTop))
}

/**
 * Watch the visual viewport and publish the inset. `apply` fires on every viewport event
 * (Safari streams them through the keyboard animation — the composer tracks it); `onSettle`
 * fires once, `settleMs` after the events stop — the re-stick-to-bottom moment (research:
 * "re-run scrollToEnd() after the viewport settles"). Returns the cleanup; it resets the
 * inset to 0 so a stale `--kb` never outlives the watcher.
 */
export function watchKeyboardInset(
  win: KeyboardWindow,
  apply: (px: number) => void,
  onSettle?: (px: number) => void,
  settleMs = 250,
): () => void {
  const viewport = win.visualViewport
  if (!viewport) {
    apply(0)
    return () => {}
  }
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  const onChange = () => {
    const inset = keyboardInset(win)
    apply(inset)
    if (onSettle) {
      clearTimeout(settleTimer)
      settleTimer = setTimeout(() => onSettle(inset), settleMs)
    }
  }
  apply(keyboardInset(win))
  viewport.addEventListener('resize', onChange)
  viewport.addEventListener('scroll', onChange)
  return () => {
    clearTimeout(settleTimer)
    viewport.removeEventListener('resize', onChange)
    viewport.removeEventListener('scroll', onChange)
    apply(0)
  }
}

/**
 * The React binding: keeps `--kb` on `:root` while mounted. `onSettle` is read through a ref,
 * so callers can hand a fresh closure every render without re-subscribing to the viewport.
 */
export function useKeyboardInsetVar(onSettle?: (px: number) => void): void {
  const onSettleRef = useRef(onSettle)
  onSettleRef.current = onSettle
  useEffect(() => {
    const root = document.documentElement
    return watchKeyboardInset(
      window as unknown as KeyboardWindow,
      (px) => root.style.setProperty('--kb', `${px}px`),
      (px) => onSettleRef.current?.(px),
    )
  }, [])
}

/** Below any docked keyboard, above an iOS hardware-keyboard bar or a URL bar coming back. */
const KEYBOARD_MIN_PX = 120

/** What {@link watchKeyboardOpen} reads beyond the inset math. */
export interface KeyboardOpenWindow extends KeyboardWindow {
  innerWidth: number
  addEventListener(type: 'resize', listener: () => void): void
  removeEventListener(type: 'resize', listener: () => void): void
  matchMedia?(query: string): { matches: boolean }
}

export interface KeyboardOpenDocument {
  activeElement: Element | null
  addEventListener(type: 'focusin' | 'focusout', listener: () => void): void
  removeEventListener(type: 'focusin' | 'focusout', listener: () => void): void
}

/**
 * Whether a software keyboard is up. iOS shrinks the visual viewport; engines honoring
 * `interactive-widget=resizes-content` shrink `innerHeight` as well, read
 * against the tallest height seen at this width (rotating changes the width). Touch and a focused
 * field gate both: pinch zoom, a resized desktop window and a keyboard dismissed by Android's back
 * button (focus stays, height returns) are not an open keyboard.
 */
export function watchKeyboardOpen(
  win: KeyboardOpenWindow,
  doc: KeyboardOpenDocument,
  apply: (open: boolean) => void,
): () => void {
  const tallest = new Map<number, number>()
  const onChange = () => {
    const { innerWidth, innerHeight } = win
    const tall = Math.max(tallest.get(innerWidth) ?? 0, innerHeight)
    tallest.set(innerWidth, tall)
    // Keep the baseline without forcing a visual viewport measurement while nothing is typing.
    if (!isEditableTarget(doc.activeElement)) {
      apply(false)
      return
    }
    // Not `keyboardInset`: iOS pans to reveal the field, and `offsetTop` hides the keyboard from it.
    const shrunk = win.visualViewport ? innerHeight - win.visualViewport.height : 0
    const covered = Math.max(shrunk, tall - innerHeight)
    apply(covered >= KEYBOARD_MIN_PX && (win.matchMedia?.('(pointer: coarse)').matches ?? false))
  }
  // A blur does not close it at once: a tap blurs the field on mousedown, and chrome coming back
  // before the click moved the tapped button from under the finger. The keyboard leaving resizes
  // the viewport, which re-reads at once; the timer is for a blur that resizes nothing.
  let blurTimer: ReturnType<typeof setTimeout> | undefined
  const onViewport = () => {
    clearTimeout(blurTimer)
    onChange()
  }
  const onFocusOut = () => {
    clearTimeout(blurTimer)
    blurTimer = setTimeout(onChange, BLUR_SETTLE_MS)
  }
  // The tapped button takes focus between mousedown and click: only a field re-reads at once.
  const onFocusIn = () => {
    if (isEditableTarget(doc.activeElement)) onViewport()
  }
  onChange()
  const viewport = win.visualViewport
  win.addEventListener('resize', onViewport)
  viewport?.addEventListener('resize', onViewport)
  viewport?.addEventListener('scroll', onViewport)
  doc.addEventListener('focusin', onFocusIn)
  doc.addEventListener('focusout', onFocusOut)
  return () => {
    clearTimeout(blurTimer)
    win.removeEventListener('resize', onViewport)
    viewport?.removeEventListener('resize', onViewport)
    viewport?.removeEventListener('scroll', onViewport)
    doc.removeEventListener('focusin', onFocusIn)
    doc.removeEventListener('focusout', onFocusOut)
  }
}

/** Longer than a tap's mousedown→click, shorter than a keyboard's close animation. */
const BLUR_SETTLE_MS = 400

/** The React binding, for chrome that steps aside while typing. */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => watchKeyboardOpen(window as unknown as KeyboardOpenWindow, document, setOpen), [])
  return open
}
