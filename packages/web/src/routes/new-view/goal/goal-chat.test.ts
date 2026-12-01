import { describe, expect, it } from 'vitest'
import type { ManagerMessage } from '@open-mercato/cezar-api-client'

import { goalPrompt, goalThread } from './goal-chat'

const user = (id: string, text: string): ManagerMessage => ({ id, seq: Number(id.slice(1)), at: `2026-12-01T10:0${id.slice(1)}:00Z`, kind: 'user', text })
const reply = (id: string, text: string): ManagerMessage => ({
  id, seq: Number(id.slice(1)), at: `2026-12-01T10:0${id.slice(1)}:00Z`, kind: 'assistant', text, turn: 'chat', streaming: false, commands: [],
} as ManagerMessage)

describe('goalThread', () => {
  it('keeps a goal’s messages, without the marker, and the manager’s replies to them', () => {
    const messages = [
      user('m1', 'Anything new?'),
      reply('m2', 'Workspace answer'),
      user('m3', goalPrompt({ id: 'search', title: 'Make search faster' }, 'How is it going?')),
      reply('m4', 'p95 is 205 ms.'),
      user('m5', goalPrompt({ id: 'push', title: 'Push' }, 'And this one?')),
      reply('m6', 'Other goal'),
      user('m7', 'Back to the workspace'),
      reply('m8', 'Workspace again'),
    ]
    const thread = goalThread(messages, 'search')
    expect(thread.map((message) => message.id)).toEqual(['m3', 'm4'])
    expect(thread[0]).toMatchObject({ kind: 'user', text: 'How is it going?' })
  })

  it('returns nothing for a goal never written to', () => {
    expect(goalThread([user('m1', 'hi'), reply('m2', 'hello')], 'search')).toEqual([])
  })
})
