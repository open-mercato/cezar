import { describe, expect, it } from 'vitest'

import { askReplyText } from './workspace-brief'

describe('askReplyText', () => {
  const chat = [
    { kind: 'user', seq: 1, text: 'Why?' },
    { kind: 'assistant', seq: 2, text: 'Old answer' },
    { kind: 'user', seq: 3, text: 'Why?' },
    { kind: 'assistant', seq: 4, text: 'New answer' },
  ]

  it('answers the question asked after the floor, not an earlier identical one', () => {
    expect(askReplyText(chat, 'Why?', 2)).toBe('New answer')
    expect(askReplyText(chat.slice(0, 3), 'Why?', 2)).toBe('')
  })

  it('takes the newest identical question when it was asked before the chat loaded', () => {
    expect(askReplyText(chat, 'Why?', null)).toBe('New answer')
  })

  it('is empty until the question is in the chat', () => {
    expect(askReplyText(chat.slice(0, 2), 'Why?', 2)).toBe('')
  })
})
