import { describe, expect, it } from 'vitest'

import { latestChatLine } from './workspace-brief'

const reply = [
  { kind: 'user', text: 'How is it going?' },
  { kind: 'assistant', text: '**Two tasks** done, see [[task:p/r1]]' },
]

describe('latestChatLine (prototype 1e5fb8a0d)', () => {
  it('is null while the chat waits on nothing, however recent its last reply', () => {
    expect(latestChatLine(reply, { unread: 0, pendingQuestions: 0 })).toBeNull()
  })

  it('reads "Asks you in chat" while a question is open', () => {
    expect(latestChatLine(reply, { unread: 3, pendingQuestions: 1 })).toEqual({ kind: 'asks' })
  })

  it('shows the newest unseen line in plain words', () => {
    expect(latestChatLine(reply, { unread: 1, pendingQuestions: 0 })).toEqual({ kind: 'line', text: 'Two tasks done, see' })
    expect(latestChatLine([], { unread: 1, pendingQuestions: 0 })).toBeNull()
  })
})
