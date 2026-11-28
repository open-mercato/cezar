import { describe, expect, it } from 'vitest'

import { quoteTargetRowKey, quoteTurnLoaded } from './quote-jump'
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

  it("falls back to the turn's first reply, and answers nothing for a turn not loaded", () => {
    expect(quoteTargetRowKey(rows, 4, 'reworded since')).toBe('turn-seq-4:a')
    expect(quoteTargetRowKey(rows, 7, 'anything')).toBeUndefined()
  })
})

describe('quoteTurnLoaded', () => {
  it("is true once the turn's own user row, the task, or an older turn is in", () => {
    // A page that starts mid-turn holds only its tail: not enough.
    expect(quoteTurnLoaded([assistant('turn-seq-4', 'b', 'tail')], 4)).toBe(false)
    expect(quoteTurnLoaded([user(4), assistant('turn-seq-4', 'b', 'tail')], 4)).toBe(true)
    expect(quoteTurnLoaded([assistant('turn-seq-2', 'x', 'older'), assistant('turn-seq-4', 'b', 'tail')], 4)).toBe(true)
    expect(quoteTurnLoaded([{ key: 'task', scope: 'task', content: { kind: 'user-message', message: { text: 't' } } as TranscriptRowModel['content'] }], 4)).toBe(true)
  })
})
