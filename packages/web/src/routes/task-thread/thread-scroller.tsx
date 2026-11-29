import { ArrowDownIcon } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { Virtualizer, type VirtualizerHandle } from 'virtua'

import {
  NEAR_BOTTOM_SLACK_PX,
  isNearHistoryStart,
  isNearBottom,
  firstVisibleThreadAnchor,
  readThreadMeasurements,
  readThreadScroll,
  saveThreadMeasurements,
  saveThreadScroll,
  threadAnchorScrollTop,
  threadRowClass,
  type ThreadRowAnchor,
  type ThreadRowPosition,
} from './thread-scroll'

/**
 * The thread's scroll machinery: one hook that owns the shell scroller's behavior for the
 * route's lifetime, plus the threshold-switched rows renderer (flat + `content-visibility`
 * vs virtua — the rule and its measurements live in thread-scroll.ts) and the jump pill.
 *
 * ONE SCROLL OWNER (research §6 gotcha): the app shell's `[data-slot="main"]` region is the
 * only scroller — flat rows scroll it natively, virtua receives it via `scrollRef`, and this
 * hook is the only code steering it. Nothing here owns a nested scroll container.
 */

/**
 * Does this engine re-point `scrollTop` when content above the viewport changes size?
 *
 * Read at render rather than once at import: it is one `CSS.supports` call per rows render, and
 * a module-level constant would freeze whatever the first test in a file happened to stub.
 * Unknown counts as YES — every engine that cannot answer the question is also not the one this
 * guards against (WebKit answers it, with `false`), and the safe default is the behavior that
 * shipped.
 */
export function hasScrollAnchoring(): boolean {
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return true
  return CSS.supports('overflow-anchor', 'auto')
}

/** One renderable thread row — a user bubble, a grouped block, whatever the view flattened. */
export interface ThreadRow {
  key: string
  node: ReactNode
}

export interface ThreadScrollControls {
  /** Callback ref for the rows container; finds the shell scroller from it. */
  attachContent: (el: HTMLElement | null) => void
  /** The shell scroller, for virtua's `scrollRef`. Filled by `attachContent`. */
  scrollElRef: RefObject<HTMLElement | null>
  /** virtua's imperative handle while the thread is virtualized (VirtualRows fills it) —
   *  programmatic scrolls must go through it, or they race virtua's own offset writes. */
  virtualizerRef: RefObject<VirtualizerHandle | null>
  /** True while the reader is away from the live tail — the pill's visibility. */
  pillVisible: boolean
  /** The pill's action: smooth-scroll to the tail and stick again. */
  jumpToLatest: () => void
  /** Load one older page while preserving the current pixel anchor. */
  loadOlder: () => void
  /** Re-pin if stuck — the keyboard-settled hook (content height didn't change, but the
   *  visual viewport did, so the RO won't fire). */
  restickIfStuck: () => void
  /** Unpin and scroll a row to `inset` px below the scroller's top ("your messages" jumps). */
  revealRow: (key: string, inset: number) => boolean
}

/**
 * Stick-to-bottom, the jump pill, and the per-view scroll cache (spec §"Task thread").
 *
 *  - While content grows, stay pinned to the bottom ONLY while the reader is within
 *    {@link NEAR_BOTTOM_SLACK_PX} of it; the moment they scroll up, growth stops moving them
 *    and the pill appears.
 *  - First visit lands at the tail (chat convention); a revisit restores the cached position —
 *    including through the SSE replay, which re-grows the content after mount: the desired
 *    offset is re-applied on every growth until it is reachable or the user scrolls.
 */
export function useThreadScroll(
  viewKey: string,
  options: {
    surface?: 'document' | 'panel'
    /** Explicit status/result links override an old reading position on arrival. */
    startAtLatest?: boolean
    onLoadOlder?: () => Promise<void>
    onJumpToLatest?: () => Promise<void>
    rowKeys?: readonly string[]
  } = {},
): ThreadScrollControls {
  const { startAtLatest = false, surface = 'document', onLoadOlder, onJumpToLatest, rowKeys = [] } = options
  const scrollElRef = useRef<HTMLElement | null>(null)
  // State, not a ref: crossing the virtualization threshold mid-replay REPLACES the rows
  // container, and the observers below must re-subscribe to the new element.
  const [contentEl, setContentEl] = useState<HTMLElement | null>(null)
  const [pillVisible, setPillVisible] = useState(false)

  const stuckRef = useRef(true)
  // History updates rebind the listeners. A body-targeted key still belongs to the column
  // the reader clicked before that update; a new task or a different column starts fresh.
  const lastPointerScroller = useRef<HTMLElement | null>(null)
  /** A cached offset not yet reachable (content still replaying). Cleared by user intent. */
  const pendingRestoreRef = useRef<number | null>(null)
  /** Arrival (cache restore / land at tail) happens once per view, not once per container. */
  const arrivedForRef = useRef<string | null>(null)
  /** virtua's handle while virtualized (VirtualRows fills it), null in flat mode. */
  const virtualizerRef = useRef<VirtualizerHandle | null>(null)

  // EVERY programmatic scroll goes through virtua's handle when virtualized. A raw
  // `scrollTop` write races virtua's own jump compensation (it also writes scrollTop, from
  // its internally tracked offset) — observed on the 1,000-row fixture as restores landing
  // at the bottom. `handle.scrollTo` updates that internal offset first, so the two agree.
  const setOffset = useCallback((top: number) => {
    const scroller = scrollElRef.current
    if (!scroller) return
    const handle = virtualizerRef.current
    if (handle) handle.scrollTo(top)
    else scroller.scrollTop = top
  }, [])

  const toBottom = useCallback(() => {
    const scroller = scrollElRef.current
    if (scroller) setOffset(scroller.scrollHeight - scroller.clientHeight)
  }, [setOffset])

  const applyArrival = useCallback(() => {
    const scroller = scrollElRef.current
    if (!scroller) return
    if (arrivedForRef.current !== viewKey) {
      arrivedForRef.current = viewKey
      lastPointerScroller.current = null
      const memory = startAtLatest ? undefined : readThreadScroll(viewKey)
      if (memory && !memory.atBottom) {
        stuckRef.current = false
        pendingRestoreRef.current = memory.top
      } else {
        stuckRef.current = true
        pendingRestoreRef.current = null
      }
    }
    if (pendingRestoreRef.current !== null) setOffset(pendingRestoreRef.current)
    else if (stuckRef.current) toBottom()
  }, [viewKey, startAtLatest, setOffset, toBottom])

  // The callback ref runs in the destination commit itself. Applying arrival here closes the
  // gap between the route render and the follow-up state update that installs subscriptions;
  // the layout effect below re-applies once virtua's handle/content state are fully attached.
  const attachContent = useCallback((el: HTMLElement | null) => {
    setContentEl(el)
    if (el) {
      scrollElRef.current = el.closest<HTMLElement>(
        surface === 'panel' ? '[data-slot="transcript-viewport"]' : '[data-slot="main"]',
      )
      applyArrival()
    }
  }, [surface, applyArrival])

  const restickIfStuck = useCallback(() => {
    if (stuckRef.current) toBottom()
  }, [toBottom])

  const loadingOlderRef = useRef(false)
  const wheelGestureActiveRef = useRef(false)
  const wheelGestureTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const touchHistoryConsumedRef = useRef(false)
  /** A finger is on the scroller right now — no programmatic scroll may run under it. */
  const touchActiveRef = useRef(false)
  const pointerHistoryConsumedRef = useRef(false)
  /** Where the reader's eyes are, for the anchoring polyfill below. Undefined = nothing to hold. */
  const readingAnchorRef = useRef<ThreadRowAnchor | undefined>(undefined)
  const anchorFrameRef = useRef(0)
  const rowKeysRef = useRef(rowKeys)
  rowKeysRef.current = rowKeys

  const measuredRows = useCallback((scroller: HTMLElement): ThreadRowPosition[] =>
    [...scroller.querySelectorAll<HTMLElement>('[data-slot="thread-row"][data-row-key]')].map((row) => {
      const rect = row.getBoundingClientRect()
      return { key: row.dataset.rowKey!, top: rect.top, bottom: rect.bottom }
    }), [])

  const loadOlder = useCallback(() => {
    const scroller = scrollElRef.current
    if (!scroller || !onLoadOlder || loadingOlderRef.current) return
    loadingOlderRef.current = true
    const beforeHeight = scroller.scrollHeight
    const beforeTop = scroller.scrollTop
    const beforeViewportTop = scroller.getBoundingClientRect().top
    const anchor = firstVisibleThreadAnchor(beforeViewportTop, measuredRows(scroller))
    void onLoadOlder().finally(() => {
      requestAnimationFrame(() => {
        const current = scrollElRef.current
        // A jump to the tail while the page was loading cancels it; restoring the old reading
        // anchor now would yank the reader back up mid-jump.
        if (current && !stuckRef.current) {
          const fallbackTop = beforeTop + Math.max(0, current.scrollHeight - beforeHeight)
          const viewportTop = current.getBoundingClientRect().top
          const anchorIndex = anchor === undefined ? -1 : rowKeysRef.current.indexOf(anchor.key)
          const handle = virtualizerRef.current
          if (handle && anchorIndex >= 0) {
            handle.scrollToIndex(anchorIndex, { align: 'start', offset: -anchor!.offset })
          } else {
            setOffset(threadAnchorScrollTop(
              current.scrollTop,
              viewportTop,
              anchor,
              measuredRows(current),
              fallbackTop,
            ))
          }
        }
        loadingOlderRef.current = false
      })
    })
  }, [measuredRows, onLoadOlder, setOffset])

  useEffect(() => () => clearTimeout(wheelGestureTimerRef.current), [])

  const jumpToLatest = useCallback(() => {
    const scroller = scrollElRef.current
    if (!scroller) return
    pendingRestoreRef.current = null
    stuckRef.current = true
    void (onJumpToLatest?.() ?? Promise.resolve()).finally(() => {
      requestAnimationFrame(() => {
        const current = scrollElRef.current
        current?.scrollTo({ top: current.scrollHeight - current.clientHeight, behavior: 'smooth' })
      })
    })
  }, [onJumpToLatest])

  const revealRow = useCallback((key: string, inset: number) => {
    const scroller = scrollElRef.current
    if (!scroller) return false
    // A jump is the reader leaving the tail, exactly as a scroll up is.
    pendingRestoreRef.current = null
    stuckRef.current = false
    const handle = virtualizerRef.current
    const index = rowKeysRef.current.indexOf(key)
    if (handle && index >= 0) {
      handle.scrollToIndex(index, { align: 'start', offset: -inset })
      return true
    }
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : key.replace(/["\\]/g, '\\$&')
    const row = scroller.querySelector<HTMLElement>(`[data-slot="thread-row"][data-row-key="${escaped}"]`)
    if (!row) return false
    setOffset(scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - inset)
    return true
  }, [setOffset])

  // Arrival is the route-owned pre-paint write. AppShell deliberately does not reset task
  // routes, so a destination thread never exposes an intermediate top-of-transcript frame.
  // Keep this separate from the long-lived event/observer effect below: route arrival has a
  // stricter timing contract, while subscriptions only need to exist after paint.
  useLayoutEffect(() => {
    const scroller = scrollElRef.current
    const content = contentEl
    if (!scroller || !content) return
    applyArrival()
  }, [contentEl, applyArrival])

  useEffect(() => {
    const scroller = scrollElRef.current
    const content = contentEl
    if (!scroller || !content) return

    // PINNING FOLLOWS INTENT, NOT POSITION. During replay/streaming the scroller's position
    // moves without the user's hand: this hook pins it, virtua re-measures rows and writes
    // its own offset corrections, and the browser's native scroll anchoring nudges scrollTop
    // when content above the viewport resizes. Position-derived rules mis-read all of that
    // (observed on the 1,000-row fixture: restores landing at the tail, unpins at random):
    //  - UNPIN on an explicit gesture away from the tail: wheel up, an upward touch drag, an
    //    up nav key, or grabbing the scrollbar away from the tail (pointerdown).
    //  - RE-PIN when the scroller is near the tail AND the reader recently gestured toward
    //    it (wheel down, downward drag, down nav key) — or via the pill. Without the intent
    //    window, virtua's at-rest sub-pixel corrections near the tail would re-pin a reader
    //    who just wheeled up. A slow scrollbar drag to the tail (>2s) misses the window,
    //    accepted — wheel and touch cover real readers.
    // THE ANCHORING POLYFILL (only where the engine has none — see hasScrollAnchoring).
    //
    // Content above the reader legitimately changes height while an agent works: a streaming
    // tool-output box grows toward its 216px cap, a finished one gains its "Show all N lines"
    // control, an image loads, the header re-wraps as the token count gets wider. Every one of
    // those pushes everything below it down, and a reader parked in the middle of the thread
    // goes with it. Chrome re-points scrollTop at the same content (scroll anchoring); WebKit —
    // every browser on iOS — does not. Measured on a live thread at 390×844: 200px of growth
    // above the viewport moved the reader exactly 200px.
    //
    // So we do what the platform won't: remember the row the reader is looking at, and after a
    // resize put it back where it was. Flat mode only — past the virtualization threshold virtua
    // owns offset compensation, and a second corrector would fight it.
    const polyfillAnchoring = !hasScrollAnchoring()
    const rowAtViewportTop = (current: HTMLElement, viewport: DOMRect): ThreadRowPosition | undefined => {
      // The WebKit path this polyfill serves gets an O(1) hit-test and measures one row, not up
      // to 300 row rects per scroll frame. `elementsFromPoint` sees through a child element to
      // the owning row; the fallback exists for jsdom/older test hosts, not shipping browsers.
      if (typeof document.elementsFromPoint === 'function') {
        const hit = document.elementsFromPoint(viewport.left + viewport.width / 2, viewport.top + 1)
          .map((element) => element.closest<HTMLElement>('[data-slot="thread-row"][data-row-key]'))
          .find((row) => row !== null && current.contains(row))
        if (hit) {
          const rect = hit.getBoundingClientRect()
          return { key: hit.dataset.rowKey!, top: rect.top, bottom: rect.bottom }
        }
        // The probe can land on the header, a gutter or an overlay. A browser miss must not
        // reinstate the full row scan this hit test replaces (PR #965).
        return undefined
      }
      return measuredRows(current).find(({ bottom }) => bottom > viewport.top)
    }
    const anchoredRow = (current: HTMLElement, key: string): ThreadRowPosition | undefined => {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(key)
        : key.replace(/["\\]/g, '\\$&')
      const row = current.querySelector<HTMLElement>(`[data-slot="thread-row"][data-row-key="${escaped}"]`)
      if (!row) return undefined
      const rect = row.getBoundingClientRect()
      return { key, top: rect.top, bottom: rect.bottom }
    }
    const trackReadingAnchor = () => {
      // Pinned readers are handled by the pin itself, and a restore in flight owns the offset.
      if (!polyfillAnchoring || stuckRef.current || pendingRestoreRef.current !== null) return
      if (anchorFrameRef.current !== 0) return // at most one measurement per frame
      anchorFrameRef.current = requestAnimationFrame(() => {
        anchorFrameRef.current = 0
        const current = scrollElRef.current
        if (!current || stuckRef.current) return
        const viewport = current.getBoundingClientRect()
        const row = rowAtViewportTop(current, viewport)
        readingAnchorRef.current = row === undefined
          ? undefined
          : { key: row.key, offset: row.top - viewport.top }
      })
    }
    const holdReadingAnchor = () => {
      const anchor = readingAnchorRef.current
      if (!polyfillAnchoring || anchor === undefined || virtualizerRef.current) return
      const viewportTop = scroller.getBoundingClientRect().top
      const row = anchoredRow(scroller, anchor.key)
      const corrected = row === undefined
        ? scroller.scrollTop
        : scroller.scrollTop + (row.top - viewportTop - anchor.offset)
      // Sub-pixel noise is not a jump; correcting it would fight momentum scrolling for nothing.
      if (Math.abs(corrected - scroller.scrollTop) >= 1) setOffset(corrected)
    }

    const RESTICK_INTENT_MS = 2000
    let downIntentAt = 0
    let lastTouchY: number | null = null
    let pointerScrolling = false
    let previousScrollTop = scroller.scrollTop
    const unstick = () => {
      pendingRestoreRef.current = null
      stuckRef.current = false
      downIntentAt = 0 // the LATEST intent wins — an up gesture voids a recent down one
    }
    const markDown = () => {
      downIntentAt = Date.now()
    }
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {
        unstick()
        const freshGesture = !wheelGestureActiveRef.current
        wheelGestureActiveRef.current = true
        clearTimeout(wheelGestureTimerRef.current)
        wheelGestureTimerRef.current = setTimeout(() => {
          wheelGestureActiveRef.current = false
        }, 180)
        if (freshGesture && isNearHistoryStart(scroller)) loadOlder()
      }
      else markDown()
    }
    // After a click on prose the focus is <body>, so the key never passes through the scroller
    // (#1800). It is thread intent only if the last pointerdown landed in THIS scroller — body
    // keys scroll whichever region was clicked last, which may be another column.
    const onWindowPointerDown = (event: PointerEvent) => {
      lastPointerScroller.current = event.target instanceof Node && scroller.contains(event.target) ? scroller : null
    }
    const onKey = (event: KeyboardEvent) => {
      const target = event.target
      const onBody = target === document.body || target === document.documentElement
      if (!(target instanceof Node && scroller.contains(target)) && !(onBody && lastPointerScroller.current === scroller)) return
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) {
        unstick()
        if (!event.repeat && isNearHistoryStart(scroller)) loadOlder()
      }
      else if (['ArrowDown', 'PageDown', 'End'].includes(event.key)) markDown()
    }
    const onPointerDown = () => {
      pointerScrolling = true
      pointerHistoryConsumedRef.current = false
      previousScrollTop = scroller.scrollTop
      if (!isNearBottom(scroller, NEAR_BOTTOM_SLACK_PX)) {
        unstick()
        markDown() // a scrollbar grab can go either way — let a drag to the tail re-pin
      }
    }
    const onPointerUp = () => {
      pointerScrolling = false
    }
    // A tap is a touch that never travelled past the browser's tap slop. Its synthesized
    // `click` is hit-tested AFTER touchend, so a re-pin at touchend moves the row under the finger
    // and the click lands one row lower (#2561). A tap therefore re-pins only if growth was
    // deferred under it, and only once the click has gone where the finger was.
    const TAP_SLOP_PX = 10
    const TAP_CLICK_WAIT_MS = 400
    let touchStartY: number | null = null
    let touchMoved = false
    let growthDeferred = false
    let cancelTapPin: (() => void) | undefined
    const repinIfStillStuck = () => {
      if (!touchActiveRef.current && stuckRef.current && pendingRestoreRef.current === null) toBottom()
    }
    const pinAfterTapClick = () => {
      cancelTapPin?.()
      let settle: ReturnType<typeof setTimeout> | undefined
      const fallback = setTimeout(finish, TAP_CLICK_WAIT_MS)
      // setTimeout from the capture listener: the click's own handlers run first.
      const onClick = () => {
        clearTimeout(settle)
        settle = setTimeout(finish, 0)
      }
      function stop() {
        clearTimeout(fallback)
        clearTimeout(settle)
        window.removeEventListener('click', onClick, { capture: true })
        cancelTapPin = undefined
      }
      function finish() {
        stop()
        repinIfStillStuck()
      }
      window.addEventListener('click', onClick, { capture: true, passive: true })
      cancelTapPin = stop
    }
    const onTouchStart = (event: TouchEvent) => {
      cancelTapPin?.() // a new gesture decides for itself
      touchHistoryConsumedRef.current = false
      touchActiveRef.current = true
      lastTouchY = event.touches[0]?.clientY ?? null
      touchStartY = lastTouchY
      touchMoved = false
      growthDeferred = false
    }
    // A finger on the glass owns the scroller. Growth-driven re-pinning resumes when it lifts —
    // if the gesture went upward at all, `unstick()` has already cancelled it.
    const onTouchEnd = () => {
      if (!touchActiveRef.current) return
      touchActiveRef.current = false
      if (touchMoved) repinIfStillStuck()
      else if (growthDeferred) pinAfterTapClick()
    }
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY
      if (y === undefined) return
      if (touchStartY !== null && Math.abs(y - touchStartY) > TAP_SLOP_PX) touchMoved = true
      // Finger moving down pans the content up (away from the tail), and vice versa.
      if (lastTouchY !== null && y > lastTouchY + 1) {
        unstick()
        if (!touchHistoryConsumedRef.current && isNearHistoryStart(scroller)) {
          touchHistoryConsumedRef.current = true
          loadOlder()
        }
      }
      else if (lastTouchY !== null && y < lastTouchY - 1) markDown()
      lastTouchY = y
    }
    const onScroll = () => {
      if (
        pointerScrolling &&
        !pointerHistoryConsumedRef.current &&
        scroller.scrollTop < previousScrollTop &&
        isNearHistoryStart(scroller)
      ) {
        pointerHistoryConsumedRef.current = true
        loadOlder()
      }
      previousScrollTop = scroller.scrollTop
      const near = isNearBottom(scroller, NEAR_BOTTOM_SLACK_PX)
      // No re-pinning while a restore is in flight: the clamped position rides the (still
      // growing) bottom on its way to the cached offset, and near-bottom moments there are
      // the replay's, not the reader's.
      if (near && pendingRestoreRef.current === null) {
        if (stuckRef.current || Date.now() - downIntentAt < RESTICK_INTENT_MS) stuckRef.current = true
      }
      setPillVisible(!near)
      // …and no overwriting the memory being restored, either — leaving again mid-restore
      // must find the parked position, not a replay artifact.
      if (pendingRestoreRef.current === null) {
        saveThreadScroll(viewKey, { top: scroller.scrollTop, atBottom: near })
      }
      // The anchor has to be captured BEFORE the mutation that moves it, and scrolling is the
      // only thing that changes which row the reader is on.
      trackReadingAnchor()
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('wheel', onWheel, { passive: true })
    scroller.addEventListener('touchstart', onTouchStart, { passive: true })
    scroller.addEventListener('touchmove', onTouchMove, { passive: true })
    // On the window: a drag that started on the thread can end anywhere (over the dock, off the
    // edge), and a touch left "active" would park the pin for good.
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    window.addEventListener('touchcancel', onTouchEnd, { passive: true })
    scroller.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    window.addEventListener('pointerdown', onWindowPointerDown, { capture: true, passive: true })
    window.addEventListener('keydown', onKey)

    // Content growth (streamed items, replay, virtua's total-size updates) re-applies the
    // stick or the pending restore. jsdom has no ResizeObserver; the hook degrades to
    // arrival-only behavior there, which is exactly what component tests exercise.
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        const pending = pendingRestoreRef.current
        if (pending !== null) {
          const maxTop = scroller.scrollHeight - scroller.clientHeight
          setOffset(Math.min(pending, maxTop))
          if (maxTop >= pending) {
            pendingRestoreRef.current = null // reached — restore done
            trackReadingAnchor()
          }
        } else if (stuckRef.current) {
          // …but NEVER while a finger is on the glass. A `scrollTop` write mid-drag moves the
          // content out from under the touch that is holding it — the "scrolling jumps while
          // the agent works" report, which only phones can produce because only a touch scroll
          // is a gesture the browser is already animating. `onTouchEnd` re-pins if still stuck.
          if (!touchActiveRef.current) toBottom()
          else growthDeferred = true
        } else {
          // Away from the tail: keep the reader on the row they are reading. Unlike the pin,
          // this one DOES run under a finger — it is compensation, not repositioning, so the
          // content stays visually still exactly when a drag would otherwise be yanked.
          holdReadingAnchor()
        }
      })
      observer.observe(content)
    }

    // Seed a restored mid-thread reader before the first later resize. A still reader emits no
    // scroll event, so waiting solely for onScroll would leave the first growth uncompensated.
    trackReadingAnchor()

    return () => {
      cancelTapPin?.()
      cancelAnimationFrame(anchorFrameRef.current)
      anchorFrameRef.current = 0
      readingAnchorRef.current = undefined // another view's row is not this reader's anchor
      scroller.removeEventListener('scroll', onScroll)
      scroller.removeEventListener('wheel', onWheel)
      scroller.removeEventListener('touchstart', onTouchStart)
      scroller.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchEnd)
      scroller.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointerdown', onWindowPointerDown, { capture: true })
      window.removeEventListener('keydown', onKey)
      observer?.disconnect()
    }
  }, [viewKey, contentEl, loadOlder, setOffset, toBottom])

  return { attachContent, scrollElRef, virtualizerRef, pillVisible, jumpToLatest, loadOlder, restickIfStuck, revealRow }
}

/**
 * The flattened rows, rendered by the mode thread-scroll.ts picked. Both modes produce the
 * same `[data-slot="thread-row"]` wrappers (each a flex column, so bubbles keep `self-end`);
 * the spacing that used to be the column's `gap` is each row's bottom padding, so the two
 * modes measure identically.
 */
export function ThreadRows({
  runId,
  rows,
  mode,
  controls,
}: {
  runId: string
  rows: ThreadRow[]
  mode: 'flat' | 'virtual'
  controls: ThreadScrollControls
}) {
  if (mode === 'virtual') return <VirtualRows runId={runId} rows={rows} controls={controls} />
  // content-visibility skips render work for off-screen rows, and the intrinsic-size hint keeps
  // the scrollbar stable before a skipped row is first measured — but only an engine with scroll
  // anchoring can hide the moment that hint is corrected. See threadRowClass.
  const rowClass = threadRowClass(hasScrollAnchoring())
  return (
    <div ref={controls.attachContent} data-slot="thread-rows" data-virtualized="false">
      {rows.map((row) => (
        <div key={row.key} data-slot="thread-row" data-row-key={row.key} className={rowClass}>
          {row.node}
        </div>
      ))}
    </div>
  )
}

function VirtualRows({
  runId,
  rows,
  controls,
}: {
  runId: string
  rows: ThreadRow[]
  controls: ThreadScrollControls
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  // The per-run measurement cache: read once per mount (only honored at the row count the
  // snapshot was taken at — virtua's caveat), written back with the final count on detach.
  const [measurements] = useState(() => readThreadMeasurements(runId, rows.length))
  const rowCountRef = useRef(rows.length)
  rowCountRef.current = rows.length
  const lastHandleRef = useRef<VirtualizerHandle | null>(null)
  const attachHandle = useCallback(
    (handle: VirtualizerHandle | null) => {
      controls.virtualizerRef.current = handle
      if (handle) {
        lastHandleRef.current = handle
      } else if (lastHandleRef.current) {
        // Detach = unmount: snapshot in the ref callback, where the handle is still known
        // (effect cleanup order vs ref detach is not a contract worth leaning on).
        saveThreadMeasurements(runId, { rows: rowCountRef.current, cache: lastHandleRef.current.cache })
        lastHandleRef.current = null
      }
    },
    [runId, controls.virtualizerRef],
  )

  // virtua needs the distance between the scroller's content start and the virtualizer (the
  // run header + column padding above the rows). Measured, not assumed: header height varies
  // by breakpoint and content. A stale value only shifts the overscan window (buffered), so
  // re-measuring on viewport resize is enough.
  const [startMargin, setStartMargin] = useState(0)
  useLayoutEffect(() => {
    const measure = () => {
      const container = containerRef.current
      const scroller = controls.scrollElRef.current
      if (!container || !scroller) return
      setStartMargin(
        Math.max(
          0,
          Math.round(
            container.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop,
          ),
        ),
      )
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [controls.scrollElRef])

  return (
    <div
      ref={(el) => {
        containerRef.current = el
        controls.attachContent(el)
      }}
      data-slot="thread-rows"
      data-virtualized="true"
    >
      {/* No `shift`: the transcript only ever appends (the SSE replay starts from seq 1 —
          there is no prepend pagination), so start-anchored offsets stay correct as-is. */}
      <Virtualizer
        ref={attachHandle}
        scrollRef={controls.scrollElRef}
        startMargin={startMargin}
        {...(measurements !== undefined ? { cache: measurements } : {})}
      >
        {rows.map((row) => (
          <div key={row.key} data-slot="thread-row" data-row-key={row.key} className="flex w-full flex-col pb-2.5">
            {row.node}
          </div>
        ))}
      </Virtualizer>
    </div>
  )
}

/** The floating "Jump to latest" pill, absolutely positioned above the dock by its caller. */
export function JumpToLatestPill({ onJump }: { onJump: () => void }) {
  return (
    <button
      type="button"
      data-slot="jump-to-latest"
      onClick={onJump}
      className="pointer-events-auto inline-flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-background px-3.5 text-xs font-medium text-muted-foreground shadow-modal hover:text-foreground"
    >
      <ArrowDownIcon aria-hidden className="size-3.5" />
      Jump to latest
    </button>
  )
}
