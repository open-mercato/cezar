import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useDockMaxHeight } from './use-dock-max-height'

function Harness() {
  const limit = useDockMaxHeight()
  return (
    <div style={{ overflowY: 'auto' }}>
      <div>
        <header data-slot="run-header" />
        <div data-testid="dock" ref={limit.ref} style={limit.style} />
      </div>
    </div>
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('useDockMaxHeight', () => {
  it('caps the dock at the scroller height minus the run header', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    // jsdom has no layout: 600px scroller, 165px header.
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(165)
    const view = render(<Harness />)
    expect(view.getByTestId('dock').style.maxHeight).toBe('calc(435px - var(--kb, 0px))')
  })
})
