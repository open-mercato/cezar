import { useCallback, useRef } from 'react'

import type { RunHistoryState } from '@/api/run-history'
import { highlightJumpTarget, untilFrame } from '@/components/my-messages/use-my-messages-nav'
import { toast } from '@/components/ui/toaster'

import type { ReviewItem } from './diff-comments'
import type { TranscriptRowModel } from './session-transcript'
import type { ThreadScrollControls } from './thread-scroller'
import { revealThreadRow } from './use-thread-my-messages'

/** A quote whose source message is no longer anywhere in the history. */
export const QUOTE_SOURCE_GONE = 'That message is no longer in this transcript.'

/** The turn seq of a `turn-seq-<n>` scope; undefined for fallback and attributed sections. */
function turnRef(scope: string): number | undefined {
  const match = /^turn-seq-(\d+)$/.exec(scope)
  return match ? Number(match[1]) : undefined
}

const plainText = (text: string) => text.replace(/[`*_~#>|[\]]/g, '').replace(/\s+/g, ' ').trim()

function assistantText(row: TranscriptRowModel): string | undefined {
  if (row.content.kind !== 'block' || row.content.block.kind !== 'entry') return undefined
  const entry = row.content.block.entry
  return entry.kind === 'message' && entry.role === 'assistant' ? entry.text : undefined
}

/** A sub-agent's replies, held inside its parent's tool card (one level, `groupThreadItems`). */
function nestedTexts(row: TranscriptRowModel): string[] {
  if (row.content.kind !== 'block' || row.content.block.kind !== 'tool-card') return []
  return row.content.block.children.flatMap((entry) => (entry.kind === 'message' && entry.role === 'assistant' ? [entry.text] : []))
}

/**
 * The row a quote of turn `ref` lands on: the turn's assistant message holding the excerpt's
 * first line (rendered text, so Markdown marks are ignored), else the tool card whose nested reply
 * holds it, else the turn's first reply, else its first row. A turn whose id moved once its opening page loaded
 * (`turn-seq-<turn.started>` → `turn-seq-<user-message>`) is the nearest turn at or before `ref`.
 */
export function quoteTargetRowKey(rows: readonly TranscriptRowModel[], ref: number, excerpt: string): string | undefined {
  let seq: number | undefined
  for (const row of rows) {
    const at = turnRef(row.scope)
    if (at !== undefined && at <= ref && (seq === undefined || at > seq)) seq = at
  }
  if (seq === undefined) return undefined
  const turn = rows.filter((row) => row.scope === `turn-seq-${seq}`)
  const replies = turn.filter((row) => assistantText(row) !== undefined)
  const firstLine = plainText(excerpt.split('\n').find((line) => line.trim() !== '') ?? '')
  const holds = (text: string) => firstLine !== '' && plainText(text).includes(firstLine)
  const exact = replies.find((row) => holds(assistantText(row)!)) ?? turn.find((row) => nestedTexts(row).some(holds))
  return (exact ?? replies[0] ?? turn.find((row) => row.content.kind === 'block') ?? turn[0])?.key
}

/** The quoted turn is loaded from its start: a page that begins mid-turn may hold only its tail,
 *  so only the turn's own user row or an older turn proves every reply of it is in. (Not the task
 *  row: it comes from the run record and is there before any older page.) */
export function quoteTurnLoaded(rows: readonly TranscriptRowModel[], ref: number): boolean {
  return rows.some((row) => row.key === `turn-seq-${ref}:user` || (turnRef(row.scope) ?? Infinity) < ref)
}

/**
 * A sent quote card's Jump to message: pages back until the quoted turn is loaded, then reveals
 * the reply with the landing ring of issue 2218. A source that is gone toasts and does not scroll.
 */
export function useQuoteJump({
  rows,
  history,
  scroll,
}: {
  rows: readonly TranscriptRowModel[]
  history: Pick<RunHistoryState, 'hasOlder' | 'loadOlder'> | undefined
  scroll: Pick<ThreadScrollControls, 'scrollElRef' | 'revealRow'>
}): (item: ReviewItem) => void {
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const historyRef = useRef(history)
  historyRef.current = history
  const scrollRef = useRef(scroll)
  scrollRef.current = scroll
  // A newer click supersedes a jump still paging, so repeated clicks never stack loops.
  const generation = useRef(0)
  return useCallback((item: ReviewItem) => {
    const ref = item.ref
    if (ref === undefined) return
    const mine = ++generation.current
    void (async () => {
      while (!quoteTurnLoaded(rowsRef.current, ref) && historyRef.current?.hasOlder) {
        const before = rowsRef.current
        try {
          await historyRef.current.loadOlder()
        } catch {
          break
        }
        // The page resolves before its rows render; a page that adds nothing ends the walk.
        const grew = await untilFrame(() => rowsRef.current.length > before.length)
        if (mine !== generation.current) return
        if (!grew) break
      }
      if (mine !== generation.current) return
      const key = quoteTargetRowKey(rowsRef.current, ref, item.excerpt)
      if (key === undefined) {
        toast(QUOTE_SOURCE_GONE, { tone: 'danger' })
        return
      }
      const row = await revealThreadRow(scrollRef.current, key)
      const target = row?.querySelector<HTMLElement>('[data-slot="assistant-message"]') ?? row
      if (target) highlightJumpTarget(target)
    })()
  }, [])
}
