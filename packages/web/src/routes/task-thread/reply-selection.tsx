import { ArrowUpIcon, MessageSquarePlusIcon, ReplyIcon } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'

import type { ComposerHandle } from '@/components/composer/composer'
import { Kbd } from '@/components/kbd'
import { usePortalContainer } from '@/components/ui/portal-container'
import { toast } from '@/components/ui/toaster'
import { isApplePlatform } from '@/lib/keybindings'
import { cn } from '@/lib/utils'

import { holdsBareQuote, trimBlankEdges, type NewQuoteComment, type ReviewComment } from './diff-comments'

/**
 * Text selected in an agent or manager reply can be quoted in the chat's draft. Classic manager
 * and task chat also offer their review quote chip and comment actions (#2554).
 *
 * The toolbar follows the document selection when both ends sit in reply bodies of this chat.
 */

/** Where a chat's replies are and what counts as one. */
export interface ReplyScope {
  /** This chat's transcript. */
  within: string | RefObject<HTMLElement | null>
  /** A selector for a reply body inside it — what may be quoted. */
  replies?: string
}

const REPLY_BODIES = '[data-slot="manager-assistant"] [data-slot="chat-message-content"], [data-slot="assistant-message"] [data-slot="chat-message-content"]'
/** How long a touch selection must stay unchanged before the toolbar reads it. */
export const SETTLE_MS = 250

/** A selected passage, and the message it came from when that has a ref (`QuoteComment.ref`). */
export type ReplyPassage = Omit<NewQuoteComment, 'body'>

interface Anchor {
  text: string
  ref: number | undefined
  rect: { top: number; bottom: number; left: number; width: number }
}

function elementOf(node: Node | null): Element | null {
  if (!node) return null
  return node instanceof Element ? node : node.parentElement
}

/**
 * The range tightened to the text it really selects. A drag can start at the end of the timestamp
 * above a reply, and a triple-click can end at the start of the next block. Neither boundary
 * actually selects text in the neighboring element.
 */
export function selectedExtent(range: Range): Range {
  const root = range.commonAncestorContainer
  if (root.nodeType === Node.TEXT_NODE) return range
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let first: Text | undefined
  let last: Text | undefined
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue
    const text = node as Text
    const from = node === range.startContainer ? range.startOffset : 0
    const to = node === range.endContainer ? range.endOffset : text.length
    if (text.data.slice(from, to).trim() === '') continue
    first ??= text
    last = text
  }
  if (!first || !last || (first === range.startContainer && last === range.endContainer)) return range
  const trimmed = range.cloneRange()
  if (first !== range.startContainer) trimmed.setStart(first, 0)
  if (last !== range.endContainer) trimmed.setEnd(last, last.length)
  return trimmed
}

function matchesReplyScope(range: Range, scope: ReplyScope): boolean {
  const start = elementOf(range.startContainer)?.closest(scope.replies ?? REPLY_BODIES)
  const end = elementOf(range.endContainer)?.closest(scope.replies ?? REPLY_BODIES)
  if (!start || !end) return false
  const chat = typeof scope.within === 'string' ? start.closest(scope.within) : scope.within.current
  return chat?.isConnected === true && chat.contains(start) && chat.contains(end)
}

/** The quoted message's ref: a manager reply's own seq, or the task turn's (`turn-seq-<n>:` rows). */
export function replyRef(node: Node | null): number | undefined {
  const at = elementOf(node)?.closest('[data-message-seq], [data-slot="thread-row"]')
  const seq = at?.getAttribute('data-message-seq') ?? /^turn-seq-(\d+):/.exec(at?.getAttribute('data-row-key') ?? '')?.[1]
  return seq !== undefined && /^\d+$/.test(seq) ? Number(seq) : undefined
}

const passage = ({ text, ref }: Anchor): ReplyPassage => ({ excerpt: text, ...(ref !== undefined ? { ref } : {}) })

function readReplySelection(selection: Selection | null, scope: ReplyScope) {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined
  const range = selectedExtent(selection.getRangeAt(0))
  if (!matchesReplyScope(range, scope)) return undefined
  const text = trimBlankEdges(selection.toString())
  return text.trim() === '' ? undefined : { range, text }
}

/** The selected text when both ends are in this chat's replies, else undefined. */
export function replySelectionText(selection: Selection | null, scope: ReplyScope): string | undefined {
  return readReplySelection(selection, scope)?.text
}

function rectOf(range: Range): Anchor['rect'] | undefined {
  const rect = range.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return undefined
  return { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width }
}

/**
 * The Markdown action writes to the host's composer. Review actions keep their separate chips and
 * keep one bare review quote per passage.
 */
export function useReplyQuoteActions({
  composer,
  revealComposer,
  review,
}: {
  composer: RefObject<ComposerHandle | null>
  /** A question can occupy the normal composer's place. */
  revealComposer?: (excerpt: string) => boolean
  review?: {
    held: readonly ReviewComment[]
    addQuote: (comment: NewQuoteComment) => boolean
    focusComposer: () => void
  }
}) {
  const onReplyWithQuote = useCallback((excerpt: string) =>
    composer.current?.insertQuote(excerpt) ?? revealComposer?.(excerpt) ?? false, [composer, revealComposer])
  if (!review) return { onReplyWithQuote }
  return {
    onReplyWithQuote,
    onAddToChat: (quote: ReplyPassage) => {
      if (holdsBareQuote(review.held, quote.excerpt, quote.ref) || review.addQuote({ ...quote, body: '' })) review.focusComposer()
    },
    onComment: (comment: NewQuoteComment) => {
      const kept = review.addQuote(comment)
      if (kept) toast('Comment added — it goes with your next message.')
      return kept
    },
  }
}

export function ReplySelection({
  scope,
  onReplyWithQuote,
  onAddToChat,
  onComment,
  canComment,
}: {
  scope: ReplyScope
  onReplyWithQuote?: ((excerpt: string) => boolean) | undefined
  /** Attach the passage to the next message as a quote chip. */
  onAddToChat?: (quote: ReplyPassage) => void
  /** Keep a comment on the passage; `false` when it could not be kept (the box stays open). */
  onComment?: (comment: NewQuoteComment) => boolean
  /** The review comment list has loaded. */
  canComment?: boolean
}) {
  const portalContainer = usePortalContainer()
  const { within, replies } = scope
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  const [mode, setMode] = useState<'toolbar' | 'reply'>('toolbar')
  const [body, setBody] = useState('')
  const range = useRef<Range | null>(null)
  const surface = useRef<HTMLDivElement | null>(null)
  const modeRef = useRef(mode)
  modeRef.current = mode
  const bodyRef = useRef(body)
  bodyRef.current = body
  const touch = useRef(false)

  const close = useCallback(() => {
    range.current = null
    setAnchor(null)
    setMode('toolbar')
    setBody('')
  }, [])

  const read = useCallback(() => {
    if (modeRef.current === 'reply') return
    const picked = readReplySelection(window.getSelection(), { within, replies })
    const rect = picked ? rectOf(picked.range) : undefined
    if (!picked || !rect) {
      if (range.current) close()
      return
    }
    range.current = picked.range.cloneRange()
    // A quote spanning two replies jumps to the first.
    setAnchor({ text: picked.text, ref: replyRef(picked.range.startContainer), rect })
  }, [close, within, replies])

  useEffect(() => {
    // Read once the gesture ends, not on every `selectionchange` of a drag; a selection that
    // collapses (a click elsewhere, typing) hides the toolbar straight away. A touch selection is
    // adjusted with the OS's handles, which fire no pointer events — there the toolbar follows the
    // selection once it has settled.
    let settle: number | undefined
    const scheduleRead = (delay: number) => {
      window.clearTimeout(settle)
      settle = window.setTimeout(read, delay)
    }
    const onPointerUp = (event: PointerEvent) => {
      if (surface.current?.contains(event.target as Node)) return
      scheduleRead(touch.current ? SETTLE_MS : 0)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey || event.key === 'Shift') read()
    }
    const onSelectionChange = () => {
      const selection = window.getSelection()
      const collapsed = selection?.isCollapsed !== false
      if (modeRef.current === 'toolbar' && range.current &&
        (collapsed ? !touch.current : !readReplySelection(selection, { within, replies }))) close()
      // Native handles and the context menu can momentarily collapse or move the range.
      // Keep the last passage available while tapping the toolbar or adjusting a handle.
      if (touch.current) return scheduleRead(SETTLE_MS)
    }
    const onPointerDown = (event: PointerEvent) => {
      if (surface.current?.contains(event.target as Node)) return
      touch.current = event.pointerType === 'touch'
      window.clearTimeout(settle)
      if (modeRef.current !== 'reply') return
      // A typed comment is never thrown away by a stray click — Escape or ✕ discard it.
      if (bodyRef.current.trim() === '') close()
    }
    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keyup', onKeyUp)
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('selectionchange', onSelectionChange)
      window.clearTimeout(settle)
    }
  }, [close, read, within, replies])

  // The surfaces are `fixed`: follow the passage as the thread scrolls or the window resizes.
  const open = anchor !== null
  useEffect(() => {
    if (!open) return
    const follow = () => {
      const rect = range.current ? rectOf(range.current) : undefined
      if (rect) return setAnchor((current) => (current ? { ...current, rect } : current))
      // The passage's row left the page (a long thread unmounts far rows). The toolbar goes; an
      // open Reply box stays where it was, so a comment being typed is never thrown away.
      if (modeRef.current === 'toolbar') close()
    }
    window.addEventListener('scroll', follow, true)
    window.addEventListener('resize', follow)
    return () => {
      window.removeEventListener('scroll', follow, true)
      window.removeEventListener('resize', follow)
    }
  }, [open, close])

  const addToChat = useCallback(() => {
    if (!anchor || !onAddToChat) return
    onAddToChat(passage(anchor))
    window.getSelection()?.removeAllRanges()
    close()
  }, [anchor, close, onAddToChat])

  const replyWithQuote = useCallback(() => {
    if (!anchor || !onReplyWithQuote) return
    const selection = window.getSelection()
    const scope = { within, replies }
    // The toolbar can outlive a change to the selection until the browser delivers its event.
    // A native touch menu can also briefly collapse the selection while the passage stays here.
    let text = readReplySelection(selection, scope)?.text
    if (selection?.isCollapsed !== false && touch.current && range.current && matchesReplyScope(range.current, scope)) {
      text = anchor.text
    }
    if (text === undefined) return close()
    if (!onReplyWithQuote(text)) return
    selection?.removeAllRanges()
    close()
  }, [anchor, close, onReplyWithQuote, within, replies])

  // Keep the existing review shortcut, and give quoting into the draft its own chord.
  useEffect(() => {
    if (!anchor || mode !== 'toolbar') return
    const apple = isApplePlatform()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return close()
      const mod = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (!mod || event.altKey || event.key.toLowerCase() !== 'l') return
      if (event.shiftKey && onReplyWithQuote) {
        event.preventDefault()
        replyWithQuote()
      } else if (!event.shiftKey && canComment && onAddToChat) {
        event.preventDefault()
        addToChat()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [anchor, mode, addToChat, canComment, close, onAddToChat, onReplyWithQuote, replyWithQuote])

  if (!anchor) return null
  return createPortal(
    mode === 'toolbar' ?
      <SelectionToolbar
        surface={surface}
        rect={anchor.rect}
        touch={touch.current}
        canComment={canComment === true}
        onReplyWithQuote={onReplyWithQuote ? replyWithQuote : undefined}
        onAddToChat={onAddToChat ? addToChat : undefined}
        onReply={onComment ? () => setMode('reply') : undefined}
      />
    : <ReplyBox
        surface={surface}
        rect={anchor.rect}
        excerpt={anchor.text}
        body={body}
        onBodyChange={setBody}
        onCancel={close}
        onSubmit={() => {
          if (body.trim() === '') return
          if (onComment?.({ ...passage(anchor), body: body.trim() })) {
            window.getSelection()?.removeAllRanges()
            close()
          }
        }}
      />,
    portalContainer ?? document.body,
  )
}

const MARGIN = 8

function SelectionToolbar({
  surface,
  rect,
  touch,
  canComment,
  onReplyWithQuote,
  onAddToChat,
  onReply,
}: {
  surface: RefObject<HTMLDivElement | null>
  rect: Anchor['rect']
  touch: boolean
  canComment: boolean
  onReplyWithQuote: (() => void) | undefined
  onAddToChat: (() => void) | undefined
  onReply: (() => void) | undefined
}) {
  const apple = isApplePlatform()
  useLayoutEffect(() => {
    const toolbar = surface.current
    if (!toolbar) return
    const gap = touch ? 24 : MARGIN
    const above = rect.top - gap - toolbar.offsetHeight
    const below = rect.bottom + gap
    const bottom = window.innerHeight - toolbar.offsetHeight - MARGIN
    // Keep room for the native touch handles around the passage.
    const top = touch ? (below <= bottom ? below : above) : (above >= MARGIN ? above : below)
    const left = rect.left + (rect.width - toolbar.offsetWidth) / 2
    toolbar.style.top = `${Math.max(MARGIN, Math.min(top, bottom))}px`
    toolbar.style.left = `${Math.max(MARGIN, Math.min(left, window.innerWidth - toolbar.offsetWidth - MARGIN))}px`
  })
  const button =
    'flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-sm text-foreground hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-10'
  return (
    <div
      ref={surface}
      role="toolbar"
      aria-label="Selected text"
      data-slot="reply-selection-toolbar"
      // Only intercept toolbar presses. Native selection gestures in the transcript stay intact.
      onPointerDown={(event) => event.preventDefault()}
      className="fixed z-50 flex w-max max-w-[calc(100vw-1rem)] flex-wrap items-center justify-center gap-0.5 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md"
    >
      {onReplyWithQuote ? <button type="button" className={button} aria-keyshortcuts={apple ? 'Meta+Shift+L' : 'Control+Shift+L'} onClick={onReplyWithQuote}>
        <ReplyIcon aria-hidden="true" className="size-4 text-muted-foreground" />
        Reply with quote
        <Kbd aria-hidden="true" className="ml-0.5 max-sm:hidden pointer-coarse:hidden">{apple ? '⌘⇧L' : 'Ctrl+Shift+L'}</Kbd>
      </button> : null}
      {onAddToChat ? <button type="button" className={button} onClick={onAddToChat} disabled={!canComment}>
        <MessageSquarePlusIcon aria-hidden="true" className="size-4 text-muted-foreground" />
        Add to chat
        <Kbd className="ml-0.5 max-sm:hidden pointer-coarse:hidden">{apple ? '⌘L' : 'Ctrl+L'}</Kbd>
      </button> : null}
      {onReply ? <button type="button" className={button} onClick={onReply} disabled={!canComment}>
        <ReplyIcon aria-hidden="true" className="size-4 text-muted-foreground" />
        Reply
      </button> : null}
    </div>
  )
}

function ReplyBox({
  surface,
  rect,
  excerpt,
  body,
  onBodyChange,
  onCancel,
  onSubmit,
}: {
  surface: RefObject<HTMLDivElement | null>
  rect: Anchor['rect']
  excerpt: string
  body: string
  onBodyChange: (body: string) => void
  onCancel: () => void
  onSubmit: () => void
}) {
  const input = useRef<HTMLTextAreaElement | null>(null)
  useLayoutEffect(() => input.current?.focus(), [])
  const width = Math.min(380, window.innerWidth - MARGIN * 2)
  const left = Math.min(Math.max(rect.left, MARGIN), window.innerWidth - width - MARGIN)
  const above = rect.top > 190
  const style = above ?
      { top: rect.top - MARGIN, left, width, transform: 'translateY(-100%)' }
    : { top: rect.bottom + MARGIN, left, width }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onCancel()
    } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      onSubmit()
    }
  }
  return (
    <div
      ref={surface}
      role="dialog"
      aria-label="Reply to the selected text"
      data-slot="reply-selection-box"
      style={style}
      className="fixed z-50 flex flex-col gap-2 rounded-lg border border-border bg-popover p-2.5 text-popover-foreground shadow-md"
    >
      <blockquote
        data-slot="reply-selection-quote"
        className="line-clamp-2 border-l-2 border-border pl-2.5 text-label break-words text-muted-foreground"
      >
        {excerpt.replace(/\s+/g, ' ')}
      </blockquote>
      <div className="flex items-end gap-2">
        <textarea
          ref={input}
          rows={1}
          value={body}
          onChange={(event) => onBodyChange(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Reply…"
          aria-label="Your comment"
          className="field-sizing-content max-h-40 min-h-8 flex-1 resize-none bg-transparent px-1 py-1.5 text-sm outline-none placeholder:text-soft-foreground"
        />
        <button
          type="button"
          aria-label="Add comment"
          onClick={onSubmit}
          disabled={body.trim() === ''}
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground',
            'hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50',
          )}
        >
          <ArrowUpIcon aria-hidden="true" className="size-4" />
        </button>
      </div>
    </div>
  )
}
