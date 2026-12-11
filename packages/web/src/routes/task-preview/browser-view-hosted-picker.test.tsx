import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BrowserView, designOrigin } from './browser-view'

/**
 * Design Mode on a hosted cockpit whose host injects the picker (spec
 * `.ai/specs/2026-11-28-hosted-design-mode.md`): the page is framed as typed, no mirror is asked
 * for, and the switch is only a `postMessage` to the page's own origin.
 */

vi.mock('@/api/queries', () => ({
  useHealth: () => ({ data: { capabilities: { localHandoff: false, designMode: true, designPicker: 'host' } } }),
}))
const openDesignProxy = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({ openDesignProxy }))
const toast = vi.hoisted(() => vi.fn())
vi.mock('@/components/ui/toaster', () => ({ toast }))

const APP = 'https://3000-abc.apps.example.com/settings'
const ORIGIN = 'https://3000-abc.apps.example.com'
const PICK = {
  url: APP, selector: 'button', tag: 'button', text: 'Save', html: '<button>Save</button>', styles: {},
  rect: { x: 1, y: 2, width: 3, height: 4 }, viewport: { width: 800, height: 600 }, components: [], source: '',
}

const frame = () => document.querySelector('iframe')!
const toggle = () => screen.getByRole('button', { name: 'Design Mode' })
const deliver = (data: unknown, origin = ORIGIN) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, origin, source: frame().contentWindow as MessageEventSource }))
  })
const fromPicker = (type: string, extra: object = {}) => ({ source: 'cezar-design', type, ...extra })

function renderView(address = APP) {
  const onPickElement = vi.fn(() => true)
  render(<BrowserView state={{ tabs: [address], active: 0 }} onChange={vi.fn()} onPickElement={onPickElement} />)
  return { onPickElement }
}

beforeEach(() => {
  openDesignProxy.mockReset()
  toast.mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('host-picker Design Mode', () => {
  it('offers the toggle for a public https address and never opens a mirror or reloads', () => {
    renderView()
    expect((toggle() as HTMLButtonElement).disabled).toBe(false)
    const before = frame()
    fireEvent.click(toggle())
    expect(frame()).toBe(before)
    expect(frame().getAttribute('src')).toBe(APP)
    expect(openDesignProxy).not.toHaveBeenCalled()
  })

  it('keeps a loopback address on the tunnel screen with the toggle disabled and a reason', () => {
    renderView('http://localhost:3000/')
    const button = toggle() as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('title')).toMatch(/public address/)
    expect(designOrigin('http://localhost:3000/', true)).toBeNull()
    expect(designOrigin(APP, true)).toBe(ORIGIN)
    expect(designOrigin(APP)).toBeNull()
  })

  it('posts set-active to the page origin at once when the picker already announced itself', () => {
    renderView()
    const post = vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(() => {})
    deliver(fromPicker('ready'))
    post.mockClear()
    fireEvent.click(toggle())
    expect(post).toHaveBeenCalledWith({ source: 'cezar-design-host', type: 'set-active', active: true }, ORIGIN)
  })

  it('tells the user and switches off when no picker announces itself within 5 s', () => {
    vi.useFakeTimers()
    renderView()
    fireEvent.click(toggle())
    act(() => void vi.advanceTimersByTime(4900))
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    act(() => void vi.advanceTimersByTime(200))
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(toast).toHaveBeenCalledWith('Design Mode is not available on this page', { tone: 'danger' })
  })

  it('a ready inside the 5 s clears the timer', () => {
    vi.useFakeTimers()
    renderView()
    fireEvent.click(toggle())
    deliver(fromPicker('ready'))
    act(() => void vi.advanceTimersByTime(10_000))
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(toast).not.toHaveBeenCalled()
  })

  it('believes no pick while the switch is off, and one from the page while it is on', () => {
    const { onPickElement } = renderView()
    deliver(fromPicker('ready'))
    deliver(fromPicker('picked', { element: PICK }))
    expect(onPickElement).not.toHaveBeenCalled()
    fireEvent.click(toggle())
    deliver(fromPicker('picked', { element: PICK }))
    expect(onPickElement).toHaveBeenCalledTimes(1)
  })

  it('ignores a pick from another origin', () => {
    const { onPickElement } = renderView()
    fireEvent.click(toggle())
    deliver(fromPicker('picked', { element: PICK }), 'https://evil.example.com')
    expect(onPickElement).not.toHaveBeenCalled()
  })
})
