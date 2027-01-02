import { afterEach, describe, expect, it } from 'vitest'

import { scrollIntoOwnContainer, scrollParent } from './scroll-within'

const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect

function layout(between: 'hidden' | 'clip' = 'hidden') {
  // transcript (overflow auto) > card (overflow hidden or clip, a few pixels too small) > message
  const transcript = document.createElement('section')
  transcript.style.overflowY = 'auto'
  const card = document.createElement('div')
  card.style.overflowY = between
  const message = document.createElement('div')
  card.append(message)
  transcript.append(card)
  document.body.append(transcript)
  for (const [node, client, scroll] of [[card, 3900, 4000], [transcript, 800, 4000]] as const) {
    Object.defineProperty(node, 'clientHeight', { configurable: true, value: client })
    Object.defineProperty(node, 'scrollHeight', { configurable: true, value: scroll })
  }
  transcript.getBoundingClientRect = () => box(100, 800)
  card.getBoundingClientRect = () => box(100, 3900)
  message.getBoundingClientRect = () => box(2500, 60)
  return { card, transcript, message }
}

afterEach(() => { document.body.replaceChildren() })

describe('scrollIntoOwnContainer', () => {
  it.each(['hidden', 'clip'] as const)('skips an overflow-%s box and moves only the real scroller (item-fd376e)', (between) => {
    const { card, transcript, message } = layout(between)
    expect(getComputedStyle(card).overflowY).toBe(between)
    expect(scrollParent(message)).toBe(transcript)
    scrollIntoOwnContainer(message)
    expect(transcript.scrollTop).toBe(2500 - 100 - (800 - 60) / 2)
    expect(card.scrollTop).toBe(0)
  })

  it('aligns to the start and clamps to the scroll range', () => {
    const { transcript, message } = layout()
    scrollIntoOwnContainer(message, 'start')
    expect(transcript.scrollTop).toBe(2400)
    message.getBoundingClientRect = () => box(9000, 60)
    transcript.scrollTop = 0
    scrollIntoOwnContainer(message)
    expect(transcript.scrollTop).toBe(3200)
  })

  it('does nothing without a scroll container', () => {
    const lone = document.createElement('div')
    document.body.append(lone)
    expect(scrollParent(lone)).toBeNull()
    expect(() => scrollIntoOwnContainer(lone)).not.toThrow()
  })
})
