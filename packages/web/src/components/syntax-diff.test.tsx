import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { foldRows, SyntaxDiff } from './syntax-diff'

const lines = (n: number, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`)

beforeEach(() => localStorage.clear())
afterEach(cleanup)

describe('SyntaxDiff', () => {
  it('says No changes. for equal texts', () => {
    render(<SyntaxDiff before="a\nb" after="a\nb" lang={null} />)
    expect(screen.getByText('No changes.')).toBeTruthy()
  })

  it('marks removed and added rows with both line numbers', () => {
    const { container } = render(<SyntaxDiff before={'a\nb\nc'} after={'a\nx\nc'} lang={null} />)
    expect(container.querySelector('[data-slot="syntax-diff"]')).not.toBeNull()
    const removed = container.querySelector('[data-kind="removed"]')!
    const added = container.querySelector('[data-kind="added"]')!
    expect(removed.className).toContain('bg-danger-strong/12')
    expect(added.className).toContain('bg-success/12')
    expect(removed.textContent).toBe('b')
    expect(added.textContent).toBe('x')
    expect([...removed.querySelectorAll('[data-line]')].map((s) => s.getAttribute('data-line'))).toEqual(['2', '', '-'])
    expect([...added.querySelectorAll('[data-line]')].map((s) => s.getAttribute('data-line'))).toEqual(['', '2', '+'])
    const same = container.querySelectorAll('[data-kind="same"]')
    expect([...same[1]!.querySelectorAll('[data-line]')].map((s) => s.getAttribute('data-line'))).toEqual(['3', '3', ' '])
  })

  it('folds long unchanged runs and expands them on click', () => {
    const before = lines(20).join('\n')
    const after = lines(20).map((l, i) => (i === 10 ? 'changed' : l)).join('\n')
    const { container } = render(<SyntaxDiff before={before} after={after} lang={null} />)
    const folds = screen.getAllByRole('button', { name: /unchanged lines?/ })
    expect(folds.map((b) => b.textContent)).toEqual(['⋯ 7 unchanged lines', '⋯ 6 unchanged lines'])
    fireEvent.click(folds[0]!)
    expect(screen.getAllByRole('button', { name: /unchanged/ })).toHaveLength(1)
    expect(container.querySelectorAll('[data-kind="same"]').length).toBe(13)
  })

  it('says 1 unchanged line for a single folded line', () => {
    const before = ['a', 'b', 'c', 'd'].join('\n')
    const after = ['A', 'b', 'c', 'D'].join('\n')
    render(<SyntaxDiff before={before} after={after} lang={null} context={0} />)
    expect(screen.getByRole('button', { name: '⋯ 2 unchanged lines' })).toBeTruthy()
    cleanup()
    render(<SyntaxDiff before={'a\nb\nc'} after={'A\nb\nC'} lang={null} context={0} />)
    expect(screen.getByRole('button', { name: '⋯ 1 unchanged line' })).toBeTruthy()
  })
})

describe('foldRows', () => {
  const row = (kind: ' ' | '-' | '+') => ({ kind })
  it('keeps runs of at most 2×context', () => {
    const rows = [row('-'), ...Array.from({ length: 6 }, () => row(' ')), row('+')]
    expect(foldRows(rows, 3).every((i) => i.type === 'row')).toBe(true)
  })
  it('keeps context beside the change at each edge', () => {
    const rows = [...Array.from({ length: 8 }, () => row(' ')), row('+'), ...Array.from({ length: 8 }, () => row(' '))]
    const items = foldRows(rows, 3)
    expect(items.map((i) => (i.type === 'fold' ? `fold${i.rows.length}` : i.row.kind))).toEqual(['fold5', ' ', ' ', ' ', '+', ' ', ' ', ' ', 'fold5'])
  })
})
