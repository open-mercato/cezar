import { describe, expect, it } from 'vitest'

import { latestChatLine } from './workspace-brief'

const NOW = Date.parse('2026-12-02T18:00:00.000Z')
const quiet = { unread: 0, pendingQuestions: 0 }

describe('latestChatLine', () => {
  it('shows the newest reply when it is recent, in plain words', () => {
    const line = latestChatLine([
      { kind: 'user', at: '2026-12-02T17:00:00.000Z', text: 'How is it going?' },
      { kind: 'assistant', at: '2026-12-02T17:01:00.000Z', text: '**Two tasks** done, see [[task:p/r1]]' },
    ], quiet, NOW)
    expect(line).toBe('Two tasks done, see')
  })

  it('is null when the chat is quiet: old, read, no open question', () => {
    expect(latestChatLine([{ kind: 'assistant', at: '2026-11-20T10:00:00.000Z', text: 'Old news' }], quiet, NOW)).toBeNull()
    expect(latestChatLine([], { unread: 2, pendingQuestions: 0 }, NOW)).toBeNull()
  })

  it('still shows an old line while a question waits or something is unseen', () => {
    const old = [{ kind: 'assistant', at: '2026-11-20T10:00:00.000Z', text: 'Which branch?' }]
    expect(latestChatLine(old, { unread: 0, pendingQuestions: 1 }, NOW)).toBe('Which branch?')
    expect(latestChatLine(old, { unread: 1, pendingQuestions: 0 }, NOW)).toBe('Which branch?')
  })
})
