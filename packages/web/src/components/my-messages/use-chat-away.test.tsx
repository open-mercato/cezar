import { act, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useChatAway } from './use-chat-my-messages'

/** A ResizeObserver the test fires by hand (jsdom has none). */
class StubResizeObserver {
  static all: StubResizeObserver[] = []
  observed: Element[] = []
  constructor(public callback: ResizeObserverCallback) { StubResizeObserver.all.push(this) }
  observe(target: Element) { this.observed.push(target) }
  unobserve() {}
  disconnect() { this.observed = [] }
}
const grow = () => { for (const observer of StubResizeObserver.all) observer.callback([], observer as unknown as ResizeObserver) }

function transcript() {
  const box = document.createElement('section')
  const content = document.createElement('div')
  box.append(content)
  document.body.append(box)
  let height = 1000
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: 400 })
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => height })
  return { box, content, setHeight: (next: number) => { height = next } }
}

beforeEach(() => {
  StubResizeObserver.all = []
  vi.stubGlobal('ResizeObserver', StubResizeObserver)
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('useChatAway follows a growing last row (item-fd376e)', () => {
  it('keeps a pinned chat at its end when a row grows without a new row', () => {
    const { box, content, setHeight } = transcript()
    renderHook(() => useChatAway({ current: box }, 'g1'))
    expect(StubResizeObserver.all[0]!.observed).toEqual([box, content])
    box.scrollTop = 600
    fireEvent.scroll(box)
    setHeight(1126)
    grow()
    expect(box.scrollTop).toBe(1126)
  })

  it('leaves an anchor near the top in place once synced, even with no scroll event', () => {
    const { box, setHeight } = transcript()
    const { result } = renderHook(() => useChatAway({ current: box }, 'g1'))
    // A #message- anchor in the first half-screen centres to scrollTop 0: nothing moves, no scroll event fires.
    box.scrollTop = 0
    act(() => result.current.sync())
    setHeight(1126)
    grow()
    expect(box.scrollTop).toBe(0)
  })

  it('stops following once the reader scrolls up', () => {
    const { box, setHeight } = transcript()
    renderHook(() => useChatAway({ current: box }, 'g1'))
    box.scrollTop = 200
    fireEvent.scroll(box)
    setHeight(1126)
    grow()
    expect(box.scrollTop).toBe(200)
  })
})
