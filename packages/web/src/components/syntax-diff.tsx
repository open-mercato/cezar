import { useMemo, useState } from 'react'

import type { SynToken } from '@/lib/highlighter'
import { lineDiff } from '@/lib/line-diff'
import { cn } from '@/lib/utils'

import { useCodeTokens } from './code-editor'
import { CODE_SURFACE, CODE_TEXT, CodeToolbar, GUTTER, langLabel, lineClass, TokenLine, useCodeWrap } from './code-view'

export interface SyntaxDiffProps {
  before: string
  after: string
  /** Highlighter language; null or unknown renders plain text. */
  lang: string | null | undefined
  slot?: string
  /** Unchanged lines kept beside each change; longer unchanged runs fold. */
  context?: number
  className?: string
}

type Row = { kind: ' ' | '-' | '+'; oldNo?: number; newNo?: number; tokens: SynToken[] }
type Item = { type: 'row'; row: Row } | { type: 'fold'; start: number; rows: Row[] }

/** Tokens for one line, or the plain text when the tokeniser split lines differently. */
function lineTokens(all: SynToken[][], index: number, text: string): SynToken[] {
  const tokens = all[index]
  return tokens && tokens.map((t) => t.content).join('') === text ? tokens : [{ content: text }]
}

/** Diff rows with each side's tokens mapped back by old and new line number. */
function buildRows(before: string, after: string, oldTokens: SynToken[][], newTokens: SynToken[][]): Row[] {
  let oldNo = 0
  let newNo = 0
  return lineDiff(before, after).map(({ kind, text }) => {
    if (kind === '-') return { kind, oldNo: ++oldNo, tokens: lineTokens(oldTokens, oldNo - 1, text) }
    if (kind === '+') return { kind, newNo: ++newNo, tokens: lineTokens(newTokens, newNo - 1, text) }
    return { kind, oldNo: ++oldNo, newNo: ++newNo, tokens: lineTokens(newTokens, newNo - 1, text) }
  })
}

/** Unchanged runs longer than 2×context fold, keeping `context` lines beside each change. */
export function foldRows<R extends { kind: ' ' | '-' | '+' }>(rows: R[], context: number): Array<{ type: 'row'; row: R } | { type: 'fold'; start: number; rows: R[] }> {
  const out: Array<{ type: 'row'; row: R } | { type: 'fold'; start: number; rows: R[] }> = []
  let i = 0
  while (i < rows.length) {
    if (rows[i]!.kind !== ' ') {
      out.push({ type: 'row', row: rows[i]! })
      i++
      continue
    }
    let end = i
    while (end < rows.length && rows[end]!.kind === ' ') end++
    const run = rows.slice(i, end)
    const keepHead = i === 0 ? 0 : context
    const keepTail = end === rows.length ? 0 : context
    if (run.length > 2 * context && run.length - keepHead - keepTail > 0) {
      for (const row of run.slice(0, keepHead)) out.push({ type: 'row', row })
      out.push({ type: 'fold', start: i + keepHead, rows: run.slice(keepHead, run.length - keepTail) })
      for (const row of run.slice(run.length - keepTail)) out.push({ type: 'row', row })
    } else {
      for (const row of run) out.push({ type: 'row', row })
    }
    i = end
  }
  return out
}

const ROW_TINT = {
  '-': 'bg-danger-strong/12',
  '+': 'bg-success/12',
  ' ': '',
} as const

/** Opaque gutter tints, so a sticky gutter keeps the row colour while code scrolls under it. */
const GUTTER_TINT = {
  '-': 'bg-[color-mix(in_oklab,var(--danger-strong)_12%,var(--muted))]',
  '+': 'bg-[color-mix(in_oklab,var(--success)_12%,var(--muted))]',
  ' ': 'bg-muted',
} as const

/** A highlighted line diff of two versions of one file (spec: Scripts page history). */
export function SyntaxDiff({ before, after, lang, slot = 'syntax-diff', context = 3, className }: SyntaxDiffProps) {
  const oldTokens = useCodeTokens(before, lang ?? '')
  const newTokens = useCodeTokens(after, lang ?? '')
  const [wrap, setWrap] = useCodeWrap()
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set())
  const same = before === after
  const rows = useMemo(() => (same ? [] : buildRows(before, after, oldTokens, newTokens)), [same, before, after, oldTokens, newTokens])
  const items: Item[] = useMemo(() => foldRows(rows, Math.max(0, context)), [rows, context])

  if (same) {
    return <p data-slot={slot} className={cn('text-meta text-muted-foreground', className)}>No changes.</p>
  }

  const width = `${Math.max(String(before.split('\n').length).length, String(after.split('\n').length).length) + 2}ch`
  const renderRow = (row: Row, key: string | number) => (
    <div key={key} data-kind={row.kind === ' ' ? 'same' : row.kind === '+' ? 'added' : 'removed'} className={cn('flex', ROW_TINT[row.kind])}>
      <span aria-hidden="true" className={cn('flex shrink-0', GUTTER_TINT[row.kind], !wrap && 'sticky left-0')}>
        <span data-line={row.oldNo ?? ''} className={cn(GUTTER, 'pr-1')} style={{ minWidth: width }} />
        <span data-line={row.newNo ?? ''} className={cn(GUTTER, 'pl-1')} style={{ minWidth: width }} />
        <span
          data-line={row.kind}
          className={cn('w-4 shrink-0 select-none text-center before:content-[attr(data-line)]', row.kind === '+' ? 'text-success' : row.kind === '-' ? 'text-danger-strong' : 'text-transparent')}
        />
      </span>
      <span className={cn(lineClass(wrap), 'pl-1')}><TokenLine tokens={row.tokens} /></span>
    </div>
  )

  return (
    <div data-slot={slot} data-wrap={wrap ? 'on' : 'off'} className={cn('group/code relative', className)}>
      <CodeToolbar lang={lang} wrap={wrap} onWrap={setWrap} />
      <div className={cn(CODE_SURFACE, CODE_TEXT)} tabIndex={0} role="region" aria-label={`${langLabel(lang)} changes`}>
        <div className={cn('py-2', !wrap && 'w-max min-w-full')}>
          {items.map((item) => {
            if (item.type === 'row') return renderRow(item.row, `${item.row.oldNo ?? ''}:${item.row.newNo ?? ''}`)
            if (open.has(item.start)) return item.rows.map((row) => renderRow(row, `${row.oldNo}:${row.newNo}`))
            const count = item.rows.length
            return (
              <button
                key={`fold-${item.start}`}
                type="button"
                data-slot="syntax-diff-fold"
                className={cn('block w-full bg-accent/60 px-3 text-left text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', !wrap && 'sticky left-0')}
                onClick={() => setOpen((prev) => new Set(prev).add(item.start))}
              >
                ⋯ {count === 1 ? '1 unchanged line' : `${count} unchanged lines`}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
