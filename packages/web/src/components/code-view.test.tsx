import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const writeClipboard = vi.fn((_text: string) => Promise.resolve())
vi.mock('@/lib/clipboard', () => ({ writeClipboard: (text: string) => writeClipboard(text) }))

import { CodeView } from './code-view'

const SCRIPT = '// check the gate\nconst ok = true\n\nexport default ok'

beforeEach(() => {
  localStorage.clear()
  writeClipboard.mockClear()
})
afterEach(cleanup)

describe('CodeView', () => {
  it('renders every line with a gutter number that is not part of the text', () => {
    const { container } = render(<CodeView text={SCRIPT} lang={null} />)
    const gutters = container.querySelectorAll('[data-line]')
    expect([...gutters].map((g) => g.getAttribute('data-line'))).toEqual(['1', '2', '3', '4'])
    for (const g of gutters) {
      expect(g.textContent).toBe('')
      expect(g.getAttribute('aria-hidden')).toBe('true')
      expect(g.className).toContain('select-none')
    }
    expect(container.querySelector('[role="region"]')?.textContent).toContain('const ok = true')
    expect(container.querySelector('[data-slot="code-view"]')).not.toBeNull()
  })

  it('wraps by default and remembers the scroll choice', () => {
    const { container, unmount } = render(<CodeView text={SCRIPT} lang="typescript" slot="script-code" />)
    const toggle = screen.getByRole('button', { name: 'Wrap lines' })
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('[data-slot="script-code"]')?.getAttribute('data-wrap')).toBe('on')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(localStorage.getItem('cez-code-wrap')).toBe('0')
    expect(container.querySelector('[data-line="1"]')?.className).toContain('sticky')
    unmount()
    render(<CodeView text={SCRIPT} lang="typescript" />)
    expect(screen.getByRole('button', { name: 'Wrap lines' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('survives blocked storage', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    render(<CodeView text={SCRIPT} lang={null} />)
    const toggle = screen.getByRole('button', { name: 'Wrap lines' })
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    spy.mockRestore()
    set.mockRestore()
  })

  it('copies the text only and says Copied', async () => {
    render(<CodeView text={SCRIPT} lang={null} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })) })
    expect(writeClipboard).toHaveBeenCalledWith(SCRIPT)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy())
  })

  it('labels the language', () => {
    const { rerender } = render(<CodeView text="x" lang="shellscript" />)
    expect(screen.getByText('Shell')).toBeTruthy()
    rerender(<CodeView text="x" lang={null} />)
    expect(screen.getByText('Plain text')).toBeTruthy()
  })

  it('renders a file past 1,500 lines as plain text', async () => {
    const big = Array.from({ length: 1600 }, (_, i) => `const v${i} = ${i} // n`).join('\n')
    const { container } = render(<CodeView text={big} lang="typescript" />)
    expect(container.querySelectorAll('[data-line]')).toHaveLength(1600)
    const small = render(<CodeView text={'// a comment\nconst x = 1'} lang="typescript" />)
    await waitFor(() => expect(small.container.querySelector('span[style*="--syn-com"]')).not.toBeNull(), { timeout: 10_000 })
    expect(container.querySelector('span[style*="color"]')).toBeNull()
  })
})
