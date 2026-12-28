import { afterEach, describe, expect, it, vi } from 'vitest'

import { bindCardFoldDrag } from './card-fold-drag'

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  document.body.replaceChildren()
})

function box() {
  const card = document.createElement('section')
  const header = document.createElement('header')
  const drafts = document.createElement('div')
  const actions = document.createElement('footer')
  drafts.className = actions.className = 'scroller'
  card.append(header, drafts, actions)
  document.body.append(card)
  Object.defineProperty(card, 'offsetHeight', { value: 420 })
  const animate = vi.fn(() => ({ cancel: vi.fn() }))
  Object.defineProperty(card, 'animate', { value: animate })
  const onFold = vi.fn()
  dispose = bindCardFoldDrag(card, { folded: false, scrollAreas: '.scroller', onFold })
  return { card, header, drafts, actions, animate, onFold }
}

function touch(target: HTMLElement, type: string, y: number, timeStamp: number) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    timeStamp: { value: timeStamp },
    touches: { value: [{ clientX: 100, clientY: y }] },
  })
  return target.dispatchEvent(event)
}

describe('card fold drag', () => {
  it('lets the scroller under the finger scroll, but lets the header fold while drafts are scrolled', () => {
    const { drafts, actions, header, onFold } = box()
    drafts.scrollTop = 90
    actions.scrollTop = 30
    for (const pane of [drafts, actions]) {
      touch(pane, 'touchstart', 100, 0)
      expect(touch(pane, 'touchmove', 180, 110)).toBe(true)
      touch(pane, 'touchend', 180, 116)
    }
    expect(onFold).not.toHaveBeenCalled()
    touch(header, 'touchstart', 100, 120)
    expect(touch(header, 'touchmove', 180, 230)).toBe(false)
    touch(header, 'touchend', 180, 236)
    expect(onFold).toHaveBeenCalledOnce()
  })

  it('snaps back after a short, slow drag', () => {
    const { header, card, animate, onFold } = box()
    touch(header, 'touchstart', 100, 0)
    touch(header, 'touchmove', 128, 120)
    expect(card.style.translate).toBe('0 28px')
    touch(header, 'touchend', 128, 135)
    expect(card.style.translate).toBe('')
    expect(onFold).not.toHaveBeenCalled()
    expect(animate).toHaveBeenCalledWith(
      [expect.objectContaining({ translate: '0 28px' }), expect.objectContaining({ translate: '0 0px' })],
      expect.objectContaining({ duration: 180 }),
    )
  })

  it('folds on a quick flick below the usual drag distance', () => {
    const { header, onFold } = box()
    touch(header, 'touchstart', 100, 0)
    touch(header, 'touchmove', 126, 20)
    touch(header, 'touchend', 126, 24)
    expect(onFold).toHaveBeenCalledWith(true)
  })

  it('resets a cancelled drag without folding, even past the threshold', () => {
    const { header, card, onFold } = box()
    touch(header, 'touchstart', 100, 0)
    touch(header, 'touchmove', 185, 90)
    touch(header, 'touchcancel', 185, 95)
    touch(header, 'touchend', 185, 96)
    expect(card.style.translate).toBe('')
    expect(card.style.clipPath).toBe('')
    expect(onFold).not.toHaveBeenCalled()
  })
})
