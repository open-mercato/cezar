import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ComposerTips } from './composer-tips'

/**
 * The composer tips card (spec 2026-10-26-first-run-onboarding § Composer tips) against a stand-in
 * composer: which tips a visit shows, how they are closed, and the quiet link that remains.
 */

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Harness({
  controls,
  seen,
  off,
  ready = true,
  loaded = true,
  onSeen = () => {},
  onOff = () => {},
}: {
  /** `data-slot`s of the pills on screen. */
  controls: string[]
  seen?: string[]
  off?: boolean
  ready?: boolean
  loaded?: boolean
  onSeen?: (id: string) => void
  onOff?: (off: boolean) => void
}) {
  const root = React.useRef<HTMLDivElement>(null)
  return (
    <div ref={root} className="relative">
      <div data-slot="composer">
        <textarea aria-label="Describe a task for the agent" />
        <div data-slot="composer-controls">
          <button type="button" aria-label="Attach files" />
          {controls.map((slot) => (
            <span key={slot}>
              <button type="button" data-slot={slot}>
                {slot}
              </button>
            </span>
          ))}
        </div>
      </div>
      <ComposerTips anchorRoot={root} ready={ready} loaded={loaded} seen={seen} off={off} onSeen={onSeen} onOff={onOff} />
    </div>
  )
}

const card = () => document.querySelector('[data-slot="composer-tip"]')
const tipId = () => card()?.getAttribute('data-tip')
const link = () => document.querySelector<HTMLButtonElement>('[data-slot="composer-tips-link"]')

describe('ComposerTips', () => {
  it('tracks sibling, target and card resizes without polling, and stops when dismissed', async () => {
    const observed = new Set<Element>()
    let notify: () => void
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notify = callback }
      observe(element: Element) { observed.add(element) }
      disconnect() { observed.clear() }
    })
    const resize = (element: Element) => {
      expect(observed.has(element)).toBe(true)
      act(() => notify())
    }
    const frame = vi.fn()
    vi.stubGlobal('requestAnimationFrame', frame)
    let cardWidth = 560
    let target = { left: 100, top: 150, width: 40, height: 28 }
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const rect = this.dataset.slot === 'composer-options-trigger'
        ? target
        : this.classList.contains('onboarding-announcement')
          ? { left: 30, top: 240, width: cardWidth, height: 150 }
          : { left: 10, top: 20, width: 600, height: 300 }
      return { ...rect, x: rect.left, y: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height, toJSON() {} }
    })
    const onRender = vi.fn()
    const { container } = render(
      <React.Profiler id="tips" onRender={onRender}>
        <Harness controls={['model-pill', 'composer-options-trigger']} seen={['slash-skills']} />
      </React.Profiler>,
    )
    const control = screen.getByRole('button', { name: 'composer-options-trigger' })
    const model = screen.getByRole('button', { name: 'model-pill' })
    const halo = () => document.querySelector<HTMLElement>('[data-slot="composer-tip-halo"]')
    const arrow = () => document.querySelector<HTMLElement>('.composer-tip-arrow')
    expect(tipId()).toBe('worktree')
    expect(observed.has(container.firstElementChild!)).toBe(true)
    expect(halo()?.style.left).toBe('86px')
    expect(arrow()?.style.left).toBe('90px')

    bounds.mockClear()
    const editor = screen.getByRole('textbox')
    await act(async () => { editor.textContent = 'A draft in progress' })
    expect(bounds).not.toHaveBeenCalled()

    // A sibling's label/effort pill changes: the root and target sizes stay fixed.
    target = { ...target, left: 180, top: 175 }
    resize(model)
    expect(halo()?.style.left).toBe('166px')
    expect(halo()?.style.top).toBe('151px')
    expect(arrow()?.style.left).toBe('170px')

    target = { ...target, width: 60, height: 32 }
    resize(control)
    expect(halo()?.style.width).toBe('68px')
    expect(halo()?.style.height).toBe('40px')
    expect(arrow()?.style.left).toBe('180px')
    cardWidth = 160
    resize(container.querySelector('.onboarding-announcement')!)
    expect(arrow()?.style.left).toBe('142px')
    cardWidth = 560
    fireEvent.resize(window)
    expect(arrow()?.style.left).toBe('180px')
    resize(control)
    const commits = onRender.mock.calls.length
    resize(control)
    resize(model)
    expect(onRender).toHaveBeenCalledTimes(commits)
    expect(frame).not.toHaveBeenCalled()

    const composer = control.parentElement
    if (!composer) throw new Error('Missing composer fixture')
    await act(async () => { control.remove() })
    expect(halo()).toBeNull()
    expect(arrow()).toBeNull()
    await act(async () => { composer.appendChild(control) })
    expect(halo()?.style.left).toBe('166px')
    expect(arrow()?.style.left).toBe('180px')

    fireEvent.click(screen.getByRole('button', { name: 'Don’t show tips' }))
    expect(halo()).toBeNull()
    expect(arrow()).toBeNull()
    expect(observed.size).toBe(0)
    await act(async () => { model.remove() })
    fireEvent.resize(window)
    expect(observed.size).toBe(0)
    expect(halo()).toBeNull()
  })

  it('shows nothing before the pills and the ui-state are known', () => {
    const { rerender } = render(<Harness controls={['source-pill']} ready={false} />)
    expect(card()).toBeNull()
    rerender(<Harness controls={['source-pill']} loaded={false} />)
    expect(card()).toBeNull()
  })

  it('explains the first two controls on screen, one at a time, and rings the current one', () => {
    const onSeen = vi.fn()
    render(<Harness controls={['source-pill', 'composer-options-trigger']} onSeen={onSeen} />)

    expect(tipId()).toBe('slash-skills')
    expect(screen.getByText('Tip 1 of 2')).toBeTruthy()
    expect(screen.getByRole('note', { name: 'Tip: Type / for a skill' })).toBeTruthy()
    expect(document.querySelector('[data-slot="composer-tip-halo"]')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Next tip' }))
    expect(onSeen).toHaveBeenCalledWith('slash-skills')
    expect(tipId()).toBe('source')
    expect(screen.getByText('Tip 2 of 2')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(onSeen).toHaveBeenCalledWith('source')
    expect(card()).toBeNull()
    // More tips are left for the next visit, so the quiet link offers them, not a full replay.
    expect(link()?.textContent).toBe('Tips')
  })

  it('continues where the last visit stopped and skips controls that are not on screen', () => {
    render(<Harness controls={['source-pill', 'composer-options-trigger', 'model-pill']} seen={['slash-skills', 'source', 'worktree']} />)
    // Isolation and mode are taught at the Options trigger (design Proposal 5); worktree is
    // closed, so autonomous comes next, then the model.
    expect(tipId()).toBe('autonomous')
    fireEvent.click(screen.getByRole('button', { name: 'Next tip' }))
    expect(tipId()).toBe('model')
  })

  it('using the control it points at counts as got it', () => {
    const onSeen = vi.fn()
    render(<Harness controls={['source-pill', 'composer-options-trigger']} seen={['slash-skills']} onSeen={onSeen} />)
    expect(tipId()).toBe('source')
    fireEvent.click(screen.getByRole('button', { name: 'source-pill' }))
    expect(onSeen).toHaveBeenCalledWith('source')
    expect(tipId()).toBe('worktree')
  })

  it('"Don’t show tips" turns them off for good and leaves the way back in', () => {
    const onOff = vi.fn()
    render(<Harness controls={['source-pill']} onOff={onOff} />)
    fireEvent.click(screen.getByRole('button', { name: 'Don’t show tips' }))
    expect(onOff).toHaveBeenCalledWith(true)
    expect(card()).toBeNull()
    expect(link()).not.toBeNull()
  })

  it('turned off: only the link, and it turns tips back on with a full walk-through', () => {
    const onOff = vi.fn()
    render(<Harness controls={['source-pill', 'composer-options-trigger']} off onOff={onOff} />)
    expect(card()).toBeNull()
    expect(link()?.textContent).toBe('Show me around')
    fireEvent.click(link()!)
    expect(onOff).toHaveBeenCalledWith(false)
    expect(tipId()).toBe('slash-skills')
    // slash, source, isolation and mode (both at Options), the paperclip, the rest of Options.
    expect(screen.getByText('Tip 1 of 6')).toBeTruthy()
  })

  it('once every tip on this screen was closed, "Show me around" replays them all', () => {
    render(<Harness controls={['source-pill']} seen={['slash-skills', 'source', 'attachments']} />)
    expect(card()).toBeNull()
    expect(link()?.textContent).toBe('Show me around')
    fireEvent.click(link()!)
    expect(screen.getByText('Tip 1 of 3')).toBeTruthy()
  })
})
