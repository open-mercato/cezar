import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import golden from '../../../../cezar/src/workflows/__fixtures__/held-messages.expected.json'
import { noteThreadSeq, resetPendingMessages, trackPendingSend, usePendingMessages } from './pending-messages'
import { reduceThread } from './thread-state'

// Server-shaped events through the real reducer. The strings are the ones
// `deferred-redeliver.test.ts` asserts the server writes, so neither side can drift alone (#2668).
const ts = () => new Date().toISOString()
const reduce = (...events: Array<Record<string, unknown>>) =>
  reduceThread(events.map((event) => ({ ts: ts(), ...event })) as Parameters<typeof reduceThread>[0])

async function hold(texts: readonly string[]) {
  noteThreadSeq('r1', 5)
  const view = renderHook((thread: ReturnType<typeof reduce>) =>
    usePendingMessages('r1', thread.turns, { lastSeq: thread.lastSeq, status: 'running' }), { initialProps: reduce() })
  for (const text of texts) {
    await act(async () => {
      await trackPendingSend('r1', text, 0, () => Promise.resolve({ deferred: true }))
    })
  }
  expect(view.result.current).toHaveLength(texts.length)
  return view
}

afterEach(() => {
  cleanup()
  resetPendingMessages()
})

describe('pending bubbles against the server’s events', () => {
  it('a `user-message` event retires the held message', async () => {
    const view = await hold(['late'])
    view.rerender(reduce({ seq: 9, type: 'user-message', text: 'late' }))
    expect(view.result.current).toEqual([])
  })

  it('the joined re-send retires every message in it', async () => {
    const view = await hold(golden.heldTexts)
    view.rerender(reduce({ seq: 9, type: 'user-message', text: golden.resentText }))
    expect(view.result.current).toEqual([])
  })

  it('the single loss note retires one held message', async () => {
    const view = await hold(['one', 'two'])
    view.rerender(reduce({ seq: 9, type: 'lifecycle', message: golden.lostOne }))
    expect(view.result.current).toMatchObject([{ text: 'two' }])
  })

  it('the counted loss note retires that many', async () => {
    const view = await hold(['one', 'two', 'three'])
    view.rerender(reduce({ seq: 9, type: 'lifecycle', message: golden.lostSeveral }))
    expect(view.result.current).toMatchObject([{ text: 'three' }])
  })
})
