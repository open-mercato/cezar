import { afterEach, describe, expect, it } from 'vitest'

import { scrollIntoOwnContainer, scrollParent } from './scroll-within'

const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect

function layout() {
  // shell (overflow hidden, a few pixels too small) > transcript (overflow auto) > message
  const shell = document.createElement('div')
  shell.style.overflow = 'hidden'
  const transcript = document.createElement('section')
  transcript.style.overflowY = 'auto'
  const message = document.createElement('div')
  transcript.append(message)
  shell.append(transcript)
  document.body.append(shell)
  for (const [node, client, scroll] of [[shell, 900, 1200], [transcript, 800, 4000]] as const) {
    Object.defineProperty(node, 'clientHeight', { configurable: true, value: client })
    Object.defineProperty(node, 'scrollHeight', { configurable: true, value: scroll })
  }
  transcript.getBoundingClientRect = () => box(100, 800)
  message.getBoundingClientRect = () => box(2500, 60)
  return { shell, transcript, message }
}

afterEach(() => { document.body.replaceChildren() })

describe('scrollIntoOwnContainer', () => {
  it('centers the target in its own scroller and never moves a clipped ancestor (item-fd376e)', () => {
    const { shell, transcript, message } = layout()
    expect(scrollParent(message)).toBe(transcript)
    scrollIntoOwnContainer(message)
    expect(transcript.scrollTop).toBe(2500 - 100 - (800 - 60) / 2)
    expect(shell.scrollTop).toBe(0)
    expect(shell.scrollLeft).toBe(0)
    expect(document.scrollingElement?.scrollTop ?? 0).toBe(0)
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
