import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MyMessagesRail } from './my-messages-rail'
import type { MyMessagesNav } from './use-my-messages-nav'

afterEach(cleanup)

const nav = (jumpTo = vi.fn()): MyMessagesNav => ({
  items: [
    { id: 'task', order: 0, text: 'Build the rail', images: 0, files: 0 },
    { id: 'turn-seq-4:user', order: 4, text: 'Make it **smaller**', images: 0, files: 0 },
    { id: 'turn-seq-9:user', order: 9, text: '', images: 1, files: 0 },
  ],
  targets: { onScreen: ['turn-seq-4:user'] },
  refresh: vi.fn(),
  prev: vi.fn(),
  next: vi.fn(),
  jumpTo,
})

describe('MyMessagesRail', () => {
  it('draws a tick per message, lights the ones on screen and jumps on click', () => {
    const jumpTo = vi.fn()
    render(<MyMessagesRail nav={nav(jumpTo)} />)
    const ticks = screen.getAllByRole('button')
    expect(ticks).toHaveLength(3)
    expect(ticks.map((tick) => tick.hasAttribute('data-on'))).toEqual([false, true, false])
    expect(ticks[2]!.getAttribute('aria-label')).toBe('Jump to: Attachment')
    fireEvent.click(ticks[0]!)
    expect(jumpTo).toHaveBeenCalledWith('task')
  })
})
