import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SearchXIcon } from 'lucide-react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CenteredState, TwinkleBackdrop } from './centered-state'

// Explicit rather than relying on RTL's auto-cleanup, which only runs when vitest `globals` is on.
afterEach(cleanup)

function tileOf(container: HTMLElement): Element {
  const tile = container.querySelector('[data-slot="centered-state-tile"]')
  if (!tile) throw new Error('CenteredState rendered no icon tile')
  return tile
}

describe('CenteredState', () => {
  // The design system's tile grammar, tone by tone (spec, "Design system": tinted border+fill).
  it.each([
    ['primary', ['border-primary/25', 'bg-primary/15', 'text-primary']],
    ['neutral', ['border-border', 'bg-card', 'shadow-xs']],
    ['danger', ['border-danger/20', 'bg-danger/15', 'text-danger']],
  ] as const)('tints the tile for the %s tone', (tone, classes) => {
    const { container } = render(<CenteredState icon={<SearchXIcon />} tone={tone} title="T" />)

    expect(container.querySelector('[data-slot="centered-state"]')?.getAttribute('data-tone')).toBe(tone)
    for (const cls of classes) expect(tileOf(container).className).toContain(cls)
  })

  it('defaults to the neutral tone', () => {
    const { container } = render(<CenteredState icon={<SearchXIcon />} title="T" />)

    expect(container.querySelector('[data-slot="centered-state"]')?.getAttribute('data-tone')).toBe('neutral')
  })

  it('renders the title, subtitle, children and actions', () => {
    render(
      <CenteredState icon={<SearchXIcon />} title="Nothing here" subtitle="Truly nothing." actions={<button>Go home</button>}>
        <p>extra detail</p>
      </CenteredState>
    )

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Nothing here')
    expect(screen.getByText('Truly nothing.')).not.toBeNull()
    expect(screen.getByText('extra detail')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Go home' })).not.toBeNull()
  })

  // UI strategy, "Empty / loading / error states": an error gets a cause line and ONE action.
  it('renders an error with its cause as one quiet mono line and a single action', () => {
    render(
      <CenteredState
        icon={<SearchXIcon />}
        tone="danger"
        title="Could not load the task"
        subtitle="The server answered with an error."
        cause="ENOENT: no such file or directory, open '.ai/cezar/runs.json'"
        action={<button>Retry</button>}
      />
    )

    const cause = document.querySelector('[data-slot="centered-state-cause"]') as HTMLElement
    expect(cause.textContent).toContain('ENOENT')
    expect(cause.className).toContain('font-mono')
    expect(cause.className).toContain('text-label')
    expect(cause.className).toContain('text-muted-foreground')
    // A long cause wraps (clamped) instead of a nowrap line that widens the state past a phone screen.
    expect(cause.className).not.toContain('truncate')
    expect(cause.className).toContain('wrap-anywhere')
    expect(cause.className).toContain('line-clamp-3')
    expect(cause.getAttribute('title')).toContain('ENOENT')
    const actions = document.querySelector('[data-slot="centered-state-actions"]') as HTMLElement
    expect(actions.querySelectorAll('button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Retry' })).not.toBeNull()
  })

  it('renders `action` before `actions` when a caller passes both', () => {
    render(<CenteredState icon={<SearchXIcon />} title="T" action={<button>One</button>} actions={<button>Two</button>} />)
    const names = Array.from(document.querySelectorAll('[data-slot="centered-state-actions"] button')).map((b) => b.textContent)
    expect(names).toEqual(['One', 'Two'])
  })

  it('omits the subtitle and actions rows when not given', () => {
    const { container } = render(<CenteredState icon={<SearchXIcon />} title="T" />)

    expect(container.querySelector('p')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  // A state under an existing page heading must not mint a second h1.
  it('demotes the title to h2 on request', () => {
    render(<CenteredState icon={<SearchXIcon />} title="Sub state" heading="h2" />)

    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Sub state')
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
  })

  // Textures are opt-in and hero-only — a data-dense caller must get a flat state by default.
  it('has no backdrop unless requested', () => {
    const { container } = render(<CenteredState icon={<SearchXIcon />} title="T" />)

    expect(container.querySelector('[data-slot="twinkle-backdrop"]')).toBeNull()
  })

  it('mounts the twinkle backdrop when requested', () => {
    const { container } = render(<CenteredState icon={<SearchXIcon />} title="T" backdrop />)

    expect(container.querySelector('[data-slot="twinkle-backdrop"]')).not.toBeNull()
  })
})

describe('TwinkleBackdrop', () => {
  it('is decorative: aria-hidden and pointer-transparent', () => {
    const { container } = render(<TwinkleBackdrop />)
    const backdrop = container.querySelector('[data-slot="twinkle-backdrop"]')

    expect(backdrop?.getAttribute('aria-hidden')).toBe('true')
    expect(backdrop?.className).toContain('pointer-events-none')
  })

  it('scatters brand-token squares whose pulse is motion-safe only', () => {
    const { container } = render(<TwinkleBackdrop />)
    const squares = [...container.querySelectorAll('[data-slot="twinkle-backdrop"] > span')]

    expect(squares.length).toBeGreaterThan(5)
    for (const square of squares) {
      // Colors come from the theme tokens, never raw values.
      expect(square.className).toMatch(/bg-(violet|primary|pending)/)
      // The pulse is gated on motion-safe, so prefers-reduced-motion renders it static.
      expect(square.className).toContain('motion-safe:animate-pulse')
      expect(square.className).not.toMatch(/(?<!motion-safe:)animate-pulse/)
    }
  })

  it('offers the full cause behind a toggle when it is clamped, for touch screens', () => {
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(120)
    const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(48)
    try {
      render(<CenteredState icon={<SearchXIcon />} tone="danger" title="T" cause={'Error:' + 'x'.repeat(400)} />)
      const cause = document.querySelector('[data-slot="centered-state-cause"]') as HTMLElement
      const toggle = screen.getByRole('button', { name: 'Show full error' })
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(toggle)
      expect(cause.className).not.toContain('line-clamp-3')
      expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true')
    } finally {
      scroll.mockRestore()
      client.mockRestore()
    }
  })

  it('shows no toggle when the cause fits', () => {
    render(<CenteredState icon={<SearchXIcon />} title="T" cause="ENOENT" />)
    expect(document.querySelector('[data-slot="centered-state-cause-toggle"]')).toBeNull()
  })
})
