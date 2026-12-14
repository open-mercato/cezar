import { act, cleanup, render, waitFor } from '@testing-library/react'
import { createElement, useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { quoteTargetRowKey, quoteTurnLoaded, useQuoteJump } from './quote-jump'
import type { TranscriptRowModel } from './session-transcript'

const assistant = (scope: string, id: string, text: string): TranscriptRowModel => ({
  key: `${scope}:${id}`,
  scope,
  content: { kind: 'block', block: { kind: 'entry', entry: { kind: 'message', role: 'assistant', text } } } as TranscriptRowModel['content'],
})
const user = (seq: number): TranscriptRowModel => ({
  key: `turn-seq-${seq}:user`,
  scope: `turn-seq-${seq}`,
  content: { kind: 'user-message', message: { text: 'hi' } } as TranscriptRowModel['content'],
})

describe('quoteTargetRowKey', () => {
  const rows = [
    user(4),
    assistant('turn-seq-4', 'a', 'Checking the **pill** first.'),
    assistant('turn-seq-4', 'b', 'It applies one rule:\n`SplitPill` beats outline.'),
    assistant('turn-seq-9', 'c', 'Later turn.'),
  ]

  it("lands on the turn's reply that holds the quote's first line, Markdown marks ignored", () => {
    expect(quoteTargetRowKey(rows, 4, 'It applies one rule:\nSplitPill beats outline.')).toBe('turn-seq-4:b')
    expect(quoteTargetRowKey(rows, 4, 'the pill first')).toBe('turn-seq-4:a')
  })

  it("falls back to the turn's first reply, and answers nothing before the oldest loaded turn", () => {
    expect(quoteTargetRowKey(rows, 4, 'reworded since')).toBe('turn-seq-4:a')
    expect(quoteTargetRowKey(rows, 2, 'anything')).toBeUndefined()
  })

  it('finds a turn whose id moved to its earlier user-message seq once the older page loaded', () => {
    // Quoted as turn 6 (its `turn.started`); the loaded user message renamed it turn 4.
    expect(quoteTargetRowKey(rows, 6, 'SplitPill beats outline')).toBe('turn-seq-4:b')
  })

  it('lands on the turn itself when its reply sits nested in a tool row', () => {
    const tool = { key: 'turn-seq-3:t', scope: 'turn-seq-3', content: { kind: 'block', block: { kind: 'tool' } } } as unknown as TranscriptRowModel
    expect(quoteTargetRowKey([user(3), tool], 3, 'nested')).toBe('turn-seq-3:t')
    // A turn that opens a new day starts with its date rule: never the landing.
    const day = { key: 'turn-seq-3:day-separator', scope: 'turn-seq-3', content: { kind: 'day-separator', ts: '2026-11-28' } } as TranscriptRowModel
    expect(quoteTargetRowKey([day, user(3), tool], 3, 'nested')).toBe('turn-seq-3:t')
  })
})

describe('quoteTargetRowKey with a top-level and a nested reply', () => {
  const tool: TranscriptRowModel = {
    key: 'turn-seq-3:t',
    scope: 'turn-seq-3',
    content: {
      kind: 'block',
      block: { kind: 'tool-card', children: [{ kind: 'message', role: 'assistant', text: 'The **nested** sub-agent finding.' }] },
    } as unknown as TranscriptRowModel['content'],
  }
  const rows = [user(3), assistant('turn-seq-3', 'a', 'Dispatching a sub-agent.'), tool]

  it("lands on the tool row whose nested reply holds the quote, not the turn's first reply (#2558)", () => {
    expect(quoteTargetRowKey(rows, 3, 'The nested sub-agent finding.')).toBe('turn-seq-3:t')
  })

  it('keeps the top-level reply when it holds the quote, or when nothing does', () => {
    expect(quoteTargetRowKey(rows, 3, 'Dispatching a sub-agent.')).toBe('turn-seq-3:a')
    expect(quoteTargetRowKey(rows, 3, 'reworded since')).toBe('turn-seq-3:a')
  })
})

describe('quoteTurnLoaded', () => {
  it("is true once the turn's own user row, the task, or an older turn is in", () => {
    // A page that starts mid-turn holds only its tail: not enough.
    expect(quoteTurnLoaded([assistant('turn-seq-4', 'b', 'tail')], 4)).toBe(false)
    expect(quoteTurnLoaded([user(4), assistant('turn-seq-4', 'b', 'tail')], 4)).toBe(true)
    expect(quoteTurnLoaded([assistant('turn-seq-2', 'x', 'older'), assistant('turn-seq-4', 'b', 'tail')], 4)).toBe(true)
    // The task row comes from the run record, loaded or not: it proves nothing about history.
    expect(quoteTurnLoaded([{ key: 'task', scope: 'task', content: { kind: 'user-message', message: { text: 't' } } as TranscriptRowModel['content'] }, assistant('turn-seq-9', 'z', 'newest')], 4)).toBe(false)
  })
})

describe('useQuoteJump', () => {
  afterEach(cleanup)

  it('pages older history until the quoted turn is in, then rings its reply', async () => {
    const task: TranscriptRowModel = { key: 'task', scope: 'task', content: { kind: 'user-message', message: { text: 't' } } as TranscriptRowModel['content'] }
    const newest = [task, user(9), assistant('turn-seq-9', 'c', 'Latest.')]
    const older = [user(4), assistant('turn-seq-4', 'b', 'Quoted reply.')]
    let jump: ReturnType<typeof useQuoteJump> = () => {}
    const loadOlder = vi.fn()
    function Harness() {
      const [rows, setRows] = useState(newest)
      const box = useRef<HTMLDivElement | null>(null)
      loadOlder.mockImplementation(async () => setRows([task, ...older, ...newest.slice(1)]))
      jump = useQuoteJump({
        rows,
        history: { hasOlder: rows.length === newest.length, loadOlder },
        scroll: { scrollElRef: box, revealRow: () => true },
      })
      return createElement('div', { ref: box }, rows.map((row) =>
        createElement('div', { key: row.key, 'data-slot': 'thread-row', 'data-row-key': row.key },
          assistantText(row) ? createElement('div', { 'data-slot': 'assistant-message' }, assistantText(row)) : row.key)))
    }
    render(createElement(Harness))
    await act(async () => jump({ path: '', label: '', side: 'new', excerpt: 'Quoted reply.', body: '', quote: true, ref: 4 }))
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Quoted reply.'))
    expect(loadOlder).toHaveBeenCalledOnce()
    expect(document.activeElement?.hasAttribute('data-jump-highlight')).toBe(true)
  })
})

function assistantText(row: TranscriptRowModel): string | undefined {
  return row.content.kind === 'block' && row.content.block.kind === 'entry' && row.content.block.entry.kind === 'message' ? row.content.block.entry.text : undefined
}
