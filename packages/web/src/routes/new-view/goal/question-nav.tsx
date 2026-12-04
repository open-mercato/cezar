import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject, type TouchEvent } from 'react'

type QuestionLink = { id: string; key: string }
type QuestionPosition = {
  id: string | undefined
  index: number
  resetKey: string | undefined
  opened: QuestionLink | undefined
}

/**
 * Which question of the stack the reply line shows. Prev/next wrap at the ends; moving on keeps a
 * question in the stack, answering it removes it and the one after it slides into its place.
 */
export function useQuestionCursor<T extends { id: string }>(items: readonly T[], resetKey?: string, link?: QuestionLink) {
  const first: QuestionPosition = { id: undefined, index: 0, resetKey, opened: undefined }
  const [at, setAt] = useState(first)
  let cursor = at.resetKey === resetKey ? at : first
  // Apply a link once its question arrives. The pager then owns the cursor until another navigation.
  if (cursor.opened?.id !== link?.id || cursor.opened?.key !== link?.key) {
    const linkedIndex = link ? items.findIndex((item) => item.id === link.id) : -1
    if (link && linkedIndex >= 0) cursor = { ...cursor, id: link.id, index: linkedIndex, opened: link }
    else if (cursor.opened) cursor = { ...cursor, opened: undefined }
  }
  if (cursor !== at) setAt(cursor)

  const found = cursor.id === undefined ? -1 : items.findIndex((item) => item.id === cursor.id)
  // Gone (answered): the next one takes its place; past the end, back to the first.
  const index = items.length === 0 ? 0 : found >= 0 ? found : cursor.index < items.length ? cursor.index : 0
  const current = items[index]
  const go = (step: 1 | -1) => {
    if (items.length < 2) return
    const next = (index + step + items.length) % items.length
    setAt({ ...cursor, id: items[next]?.id, index: next })
  }
  return { current, index, prev: () => go(-1), next: () => go(1) }
}

const TEXT_INPUT = /^(?:text|search|email|url|tel|password|number|)$/
/** Arrow keys that already mean something where focus is: text, pickers, menus, tabs. */
function arrowsTaken(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true
  if (target instanceof HTMLInputElement && (TEXT_INPUT.test(target.type) || target.type === 'range' || target.type === 'radio')) return true
  return target.closest('[role=radiogroup],[role=radio],[role=listbox],[role=menu],[role=menubar],[role=tablist],[role=slider],[role=grid],[role=tree],[role=combobox],[role=dialog]') !== null
}

/**
 * ArrowLeft/ArrowRight move through the stack while the reply is empty. Other text inputs and
 * composite controls keep their own arrow keys.
 */
export function useQuestionKeys(box: RefObject<HTMLElement | null>, enabled: boolean, prev: () => void, next: () => void) {
  const latest = useRef({ prev, next })
  latest.current = { prev, next }
  useEffect(() => {
    if (!enabled) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const inputs = [...(box.current?.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea, input[type=text], input:not([type])') ?? [])]
      if (arrowsTaken(event.target) && !inputs.some((input) => input === event.target)) return
      const typed = inputs.some((field) => field.value.length > 0)
      if (typed) return
      event.preventDefault()
      if (event.key === 'ArrowLeft') latest.current.prev()
      else latest.current.next()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [box, enabled])
}

const SWIPE_PX = 56

/** A horizontal swipe on the reply line (phone): left is the next question, right the previous. */
export function useQuestionSwipe(enabled: boolean, prev: () => void, next: () => void) {
  const start = useRef<{ x: number; y: number } | null>(null)
  if (!enabled) return {}
  return {
    onTouchStart: (event: TouchEvent) => {
      const touch = event.touches[0]
      // A text field keeps its own swipes (selection, caret).
      start.current = touch && event.touches.length === 1 && !arrowsTaken(event.target) ? { x: touch.clientX, y: touch.clientY } : null
    },
    onTouchEnd: (event: TouchEvent) => {
      const from = start.current
      start.current = null
      const touch = event.changedTouches[0]
      if (!from || !touch) return
      const dx = touch.clientX - from.x
      const dy = touch.clientY - from.y
      if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return
      if (dx < 0) next()
      else prev()
    },
  }
}

const ARROW = 'inline-flex size-5 shrink-0 items-center justify-center rounded text-soft-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-8'

/** The quiet ‹ › beside "N of M". */
export function QuestionNav({ onPrev, onNext }: { onPrev: () => void; onNext: () => void }) {
  return (
    <span data-slot="question-nav" className="inline-flex shrink-0 items-center">
      <button type="button" data-slot="question-prev" aria-label="Previous question" title="Previous question (←)" className={ARROW} onClick={onPrev}>
        <ChevronLeftIcon aria-hidden="true" className="size-3.5" />
      </button>
      <button type="button" data-slot="question-next" aria-label="Next question" title="Next question (→)" className={ARROW} onClick={onNext}>
        <ChevronRightIcon aria-hidden="true" className="size-3.5" />
      </button>
    </span>
  )
}
