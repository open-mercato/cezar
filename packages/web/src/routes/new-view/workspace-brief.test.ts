import { describe, expect, it } from 'vitest'

import { askReplyText, changesSentence } from './workspace-brief'

const counts = { landed: 0, routine: 0, done: 0, waiting_on_you: 0, failed: 0, in_progress: 0 }

describe('changesSentence', () => {
  it('counts each state in words, in a fixed order', () => {
    expect(changesSentence({ ...counts, done: 2, waiting_on_you: 1, failed: 1 })).toBe('Two tasks finished, one ready for you, one failed')
    expect(changesSentence({ ...counts, in_progress: 1 })).toBe('One in progress')
    expect(changesSentence({ ...counts, landed: 2, routine: 1 })).toBe('Two changes landed, routines reported once')
  })
})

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
