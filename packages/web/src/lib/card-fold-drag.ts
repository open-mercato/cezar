const DRAG_SLOP = 6
const SNAP_DISTANCE = 56
const FLICK_DISTANCE = 18
const FLICK_SPEED = 0.55
const SETTLE = { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' }

type Point = { clientX: number; clientY: number }
type Drag = {
  from: Point
  previous: Point
  previousTime: number
  scrollTop: number
  scale: number
  limit: number
  mode: 'pending' | 'fold' | 'scroll'
  offset: number
  speed: number
  movedAt: number
}

/** Let the browser scroll unless this drag starts at the edge and moves in the fold direction. */
export function bindCardFoldDrag(card: HTMLElement, { folded, scrollAreas, onFold }: {
  folded: boolean
  scrollAreas?: string | undefined
  onFold: (next: boolean) => void
}) {
  const controller = new AbortController()
  const { signal } = controller
  const direction = folded ? -1 : 1
  let drag: Drag | undefined
  let settle: Animation | undefined

  const motion = () => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const frame = (offset: number) => ({
    translate: `0 ${offset}px`,
    // Keep the card above the composer when it follows a downward drag.
    clipPath: `inset(0 0 ${Math.max(0, offset)}px round 14px)`,
  })
  const reset = () => {
    card.style.removeProperty('translate')
    card.style.removeProperty('clip-path')
  }
  const finish = (commit: boolean, at: number) => {
    const latest = drag
    drag = undefined
    if (!latest || latest.mode !== 'fold') return
    const distance = latest.offset * direction
    const flick = distance >= FLICK_DISTANCE && latest.speed >= FLICK_SPEED && at - latest.movedAt <= 90
    reset()
    if (commit && (distance >= SNAP_DISTANCE || flick)) onFold(!folded)
    else if (motion() && latest.offset) settle = card.animate?.([frame(latest.offset / latest.scale), frame(0)], SETTLE)
  }
  const start = (point: Point, target: EventTarget | null, at: number) => {
    if (!(target instanceof Element) || !card.contains(target)) return
    if (target.closest('input:not([type=checkbox]), textarea, select, [contenteditable], [role=dialog], [role=menu], [role=listbox]')) return
    settle?.cancel()
    const pane = !folded && scrollAreas ? target.closest<HTMLElement>(scrollAreas) : null
    const height = card.offsetHeight
    drag = { from: point, previous: point, previousTime: at,
      scrollTop: pane && card.contains(pane) ? pane.scrollTop : 0, scale: card.getBoundingClientRect().width / card.offsetWidth || 1,
      limit: folded ? 96 : Math.max(SNAP_DISTANCE, height - 52), mode: 'pending', offset: 0, speed: 0, movedAt: at }
  }
  const move = (point: Point, event: Event) => {
    if (!drag) return
    const dy = point.clientY - drag.from.clientY
    const dx = point.clientX - drag.from.clientX
    if (drag.mode === 'pending') {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < DRAG_SLOP) return
      if (Math.abs(dy) < Math.abs(dx) * 1.5) { drag = undefined; return }
      drag.mode = dy * direction > 0 && drag.scrollTop <= 1 && event.cancelable ? 'fold' : 'scroll'
    }
    if (drag.mode === 'scroll') return
    event.preventDefault()
    const elapsed = event.timeStamp - drag.previousTime
    if (elapsed > 0 && point.clientY !== drag.previous.clientY) {
      drag.speed = direction * (point.clientY - drag.previous.clientY) / elapsed
      drag.movedAt = event.timeStamp
      drag.previous = point
      drag.previousTime = event.timeStamp
    }
    const distance = Math.max(0, dy * direction)
    drag.offset = Math.min(distance, drag.limit) * direction
    if (motion()) {
      const style = frame(drag.offset / drag.scale)
      card.style.translate = style.translate
      card.style.clipPath = style.clipPath
    }
  }

  card.addEventListener('touchstart', (event) => {
    if (event.touches.length === 1) start(event.touches[0]!, event.target, event.timeStamp)
    else finish(false, event.timeStamp)
  }, { passive: true, signal })
  card.addEventListener('touchmove', (event) => {
    if (event.touches.length === 1) move(event.touches[0]!, event)
    else finish(false, event.timeStamp)
  }, { passive: false, signal })
  card.addEventListener('touchend', (event) => {
    if (drag?.mode === 'fold') {
      event.preventDefault()
      // The goal card also handles horizontal paging. It must not act on a claimed fold.
      event.stopPropagation()
    }
    finish(true, event.timeStamp)
  }, { passive: false, signal })
  card.addEventListener('touchcancel', (event) => finish(false, event.timeStamp), { signal })

  return () => {
    controller.abort()
    settle?.cancel()
    if (drag?.mode === 'fold') reset()
  }
}
