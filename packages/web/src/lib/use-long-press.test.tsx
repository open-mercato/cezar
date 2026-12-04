import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

import { useLongPress, type LongPressOptions } from '@/lib/use-long-press'

function Probe({ onLongPress, onClick }: { onLongPress: () => void; onClick: () => void }) {
  const handlers = useLongPress({ onLongPress, onClick })
  return (
    <button type="button" {...handlers}>
      hold me
    </button>
  )
}

const button = () => screen.getByRole('button')

let onLongPress: Mock<() => void>
let onClick: Mock<() => void>

beforeEach(() => {
  vi.useFakeTimers()
  onLongPress = vi.fn<() => void>()
  onClick = vi.fn<() => void>()
  render(<Probe onLongPress={onLongPress} onClick={onClick} />)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useLongPress', () => {
  it('a hold past the delay fires the secondary action and swallows the trailing click', () => {
    fireEvent.pointerDown(button(), { button: 0, clientX: 10, clientY: 10 })
    act(() => vi.advanceTimersByTime(449))
    expect(onLongPress).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(1))
    expect(onLongPress).toHaveBeenCalledTimes(1)

    // The browser sends pointerup then click after a hold — neither may toggle.
    fireEvent.pointerUp(button())
    fireEvent.click(button(), { detail: 1 })
    expect(onClick).not.toHaveBeenCalled()

    // The NEXT tap is an ordinary tap again: the swallow is per press, not sticky.
    fireEvent.pointerDown(button(), { button: 0 })
    fireEvent.pointerUp(button())
    fireEvent.click(button())
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('a tap released before the delay is a click', () => {
    fireEvent.pointerDown(button(), { button: 0 })
    act(() => vi.advanceTimersByTime(200))
    fireEvent.pointerUp(button())
    fireEvent.click(button())
    act(() => vi.advanceTimersByTime(1_000))
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onLongPress).not.toHaveBeenCalled()
  })

  it('moving past the tolerance cancels the hold (the user is scrolling the row)', () => {
    fireEvent.pointerDown(button(), { button: 0, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(button(), { clientX: 12, clientY: 0 })
    act(() => vi.advanceTimersByTime(1_000))
    expect(onLongPress).not.toHaveBeenCalled()

    // Under the tolerance the hold survives — a thumb is never perfectly still.
    fireEvent.pointerDown(button(), { button: 0, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(button(), { clientX: 3, clientY: 4 })
    act(() => vi.advanceTimersByTime(450))
    expect(onLongPress).toHaveBeenCalledTimes(1)
  })

  it('contextmenu is the same secondary action, once per press, with the native menu suppressed', () => {
    const event = fireEvent.contextMenu(button())
    expect(event).toBe(false) // preventDefault() was called
    expect(onLongPress).toHaveBeenCalledTimes(1)

    // Android: the hold fires first, then contextmenu arrives for the same press.
    fireEvent.pointerDown(button(), { button: 0 })
    act(() => vi.advanceTimersByTime(450))
    fireEvent.contextMenu(button())
    expect(onLongPress).toHaveBeenCalledTimes(2)
  })

  it('a right-click or the Menu key opens it and swallows no later click (#2616)', () => {
    fireEvent.contextMenu(button())
    expect(onLongPress).toHaveBeenCalledTimes(1)
    // The next activation, from the keyboard or a menu item, is an ordinary click.
    fireEvent.click(button())
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('a non-primary button never starts the hold', () => {
    fireEvent.pointerDown(button(), { button: 2 })
    act(() => vi.advanceTimersByTime(1_000))
    expect(onLongPress).not.toHaveBeenCalled()
  })

  it('ArrowDown and Shift+Enter reach the secondary action from the keyboard', () => {
    fireEvent.keyDown(button(), { key: 'ArrowDown' })
    fireEvent.keyDown(button(), { key: 'Enter', shiftKey: true })
    expect(onLongPress).toHaveBeenCalledTimes(2)
    // Plain Enter is the button's own click — not ours to intercept.
    fireEvent.keyDown(button(), { key: 'Enter' })
    expect(onLongPress).toHaveBeenCalledTimes(2)
  })

  it('unmounting mid-hold clears the timer', () => {
    fireEvent.pointerDown(button(), { button: 0 })
    cleanup()
    expect(vi.getTimerCount()).toBe(0)
    act(() => vi.advanceTimersByTime(1_000))
    expect(onLongPress).not.toHaveBeenCalled()
  })
})

/** A row: the handlers sit on a wrapper, the tap is the anchor inside it (the new view's rows). */
function Row(props: Omit<LongPressOptions, 'onClick'> & { onNavigate: () => void }) {
  const { onNavigate, ...options } = props
  const handlers = useLongPress(options)
  return (
    <div data-testid="row" {...handlers}>
      <a
        href="#row"
        onClick={(event) => {
          if (event.defaultPrevented) return
          event.preventDefault()
          onNavigate()
        }}
      >
        open
      </a>
    </div>
  )
}

/** A row whose menu is portaled out of it, as RowMenu's dropdown and sheet are. */
function RowWithMenu({ onPick, ...options }: Omit<LongPressOptions, 'onClick'> & { onPick: () => void }) {
  const handlers = useLongPress(options)
  return (
    <div {...handlers}>
      <a href="#row">open</a>
      {createPortal(<button type="button" onClick={onPick}>Workspace settings</button>, document.body)}
    </div>
  )
}

describe('useLongPress with a portaled menu', () => {
  it('a hold never swallows a click inside the portaled menu (#2616)', () => {
    const onPick = vi.fn()
    const onHold = vi.fn()
    render(<RowWithMenu onLongPress={onHold} onPick={onPick} touchOnly />)
    fireEvent.pointerDown(screen.getByText('open'), { button: 0, pointerType: 'touch' })
    act(() => vi.advanceTimersByTime(450))
    expect(onHold).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Workspace settings' }), { detail: 1 })
    expect(onPick).toHaveBeenCalledTimes(1)
  })

  it('does not start a hold from a portaled menu item', () => {
    const onHold = vi.fn()
    render(<RowWithMenu onLongPress={onHold} onPick={vi.fn()} touchOnly />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Workspace settings' }), { button: 0, pointerType: 'touch' })
    act(() => vi.advanceTimersByTime(450))
    expect(onHold).not.toHaveBeenCalled()
  })
})

describe('useLongPress on a row', () => {
  let onRowLongPress: Mock<() => void>
  let onNavigate: Mock<() => void>
  const link = () => screen.getByText('open')

  beforeEach(() => {
    cleanup()
    onRowLongPress = vi.fn<() => void>()
    onNavigate = vi.fn<() => void>()
  })

  it('a hold opens the menu and the click it leaves behind never reaches the link', () => {
    render(<Row onLongPress={onRowLongPress} onNavigate={onNavigate} touchOnly />)
    fireEvent.pointerDown(link(), { button: 0, pointerType: 'touch', clientX: 5, clientY: 5 })
    act(() => vi.advanceTimersByTime(450))
    expect(onRowLongPress).toHaveBeenCalledTimes(1)
    fireEvent.pointerUp(link(), { pointerType: 'touch' })
    const click = fireEvent.click(link(), { detail: 1 })
    expect(click).toBe(false) // the anchor's own navigation is cancelled too
    expect(onNavigate).not.toHaveBeenCalled()

    // A plain tap afterwards navigates.
    fireEvent.pointerDown(link(), { button: 0, pointerType: 'touch' })
    act(() => vi.advanceTimersByTime(100))
    fireEvent.pointerUp(link(), { pointerType: 'touch' })
    fireEvent.click(link())
    expect(onNavigate).toHaveBeenCalledTimes(1)
    expect(onRowLongPress).toHaveBeenCalledTimes(1)
  })

  it('a scroll while the finger is down cancels the hold', () => {
    render(<Row onLongPress={onRowLongPress} onNavigate={onNavigate} touchOnly />)
    fireEvent.pointerDown(link(), { button: 0, pointerType: 'touch' })
    act(() => vi.advanceTimersByTime(200))
    fireEvent.scroll(document.body)
    act(() => vi.advanceTimersByTime(1_000))
    expect(onRowLongPress).not.toHaveBeenCalled()
  })

  it('allows keyboard or assistive activation when a hold releases outside the row', () => {
    render(<Row onLongPress={onRowLongPress} onNavigate={onNavigate} touchOnly />)
    fireEvent.pointerDown(link(), { button: 0, pointerType: 'touch' })
    act(() => vi.advanceTimersByTime(450))
    fireEvent.pointerUp(document.body, { pointerType: 'touch' })
    fireEvent.click(document.body, { detail: 1 })
    expect(onRowLongPress).toHaveBeenCalledOnce()

    fireEvent.click(link(), { detail: 0 })
    expect(onNavigate).toHaveBeenCalledOnce()
  })

  it('leaves a link context click to the browser and still handles touch context events', () => {
    render(<Row onLongPress={onRowLongPress} onNavigate={onNavigate} touchOnly nativeLinkMenu />)
    expect(fireEvent.contextMenu(link(), { button: 2 })).toBe(true)
    expect(onRowLongPress).not.toHaveBeenCalled()
    fireEvent.pointerDown(link(), { button: 0, pointerType: 'touch' })
    expect(fireEvent.contextMenu(link())).toBe(false)
    act(() => vi.advanceTimersByTime(450))
    expect(onRowLongPress).toHaveBeenCalledOnce()
  })

  it('touchOnly: a mouse hold is not a long-press, a right-click still opens the menu', () => {
    render(<Row onLongPress={onRowLongPress} onNavigate={onNavigate} touchOnly />)
    fireEvent.pointerDown(link(), { button: 0, pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(1_000))
    expect(onRowLongPress).not.toHaveBeenCalled()
    fireEvent.contextMenu(link())
    expect(onRowLongPress).toHaveBeenCalledTimes(1)
  })

  it('haptic: vibrates once when the hold fires', () => {
    const vibrate = vi.fn(() => true)
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true })
    try {
      render(<Row onLongPress={onRowLongPress} onNavigate={onNavigate} touchOnly haptic />)
      fireEvent.pointerDown(link(), { button: 0, pointerType: 'touch' })
      act(() => vi.advanceTimersByTime(450))
      expect(vibrate).toHaveBeenCalledTimes(1)
    } finally {
      Reflect.deleteProperty(navigator, 'vibrate')
    }
  })
})
