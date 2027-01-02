import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MediaWidthContext, PHONE_QUERY, useMediaQuery, widthQueryMatches } from './use-media-query'

function Probe({ query }: { query: string }) {
  return <span data-testid="probe">{String(useMediaQuery(query))}</span>
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useMediaQuery', () => {
  it('answers width queries by a design cell’s width, whatever the window', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
    render(<MediaWidthContext.Provider value={375}><Probe query={PHONE_QUERY} /></MediaWidthContext.Provider>)
    expect(screen.getByTestId('probe').textContent).toBe('true')
  })

  it('keeps the window’s answer without a cell, and for queries that are not about width', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', media: query, addEventListener: () => {}, removeEventListener: () => {} }))
    render(<><Probe query={PHONE_QUERY} /><MediaWidthContext.Provider value={375}><Probe query="(pointer: coarse)" /></MediaWidthContext.Provider></>)
    expect(screen.getAllByTestId('probe').map((el) => el.textContent)).toEqual(['false', 'true'])
  })

  it('reads min-width, max-width and both joined by and', () => {
    expect(widthQueryMatches('(min-width: 768px)', 1280)).toBe(true)
    expect(widthQueryMatches('(max-width: 767px)', 768)).toBe(false)
    expect(widthQueryMatches('(min-width: 400px) and (max-width: 767px)', 375)).toBe(false)
    expect(widthQueryMatches('(hover: none)', 375)).toBeUndefined()
  })
})
