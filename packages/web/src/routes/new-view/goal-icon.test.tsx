import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const updateGoal = vi.hoisted(() => vi.fn(async () => ({ goal: {} })))
vi.mock('@/api/goals', async (original) => ({ ...(await original<typeof import('@/api/goals')>()), updateGoal }))

import { GoalColorPicker, GoalIcon } from './goal-icon'

const icon = () => document.querySelector('[data-slot="goal-icon"]') as SVGElement

describe('GoalIcon', () => {
  afterEach(() => cleanup())

  it('tints with the goal color, else keeps the place\'s own tone', () => {
    const { rerender } = render(<GoalIcon kind="once" tone="text-muted-foreground" />)
    expect(icon().getAttribute('class')).toContain('text-muted-foreground')
    expect(icon().getAttribute('class')).toContain('lucide-target')
    expect(icon().getAttribute('aria-hidden')).toBe('true')
    rerender(<GoalIcon kind="recurring" color="teal" tone="text-muted-foreground" label="Recurring" />)
    expect(icon().getAttribute('class')).toContain('text-goal-teal')
    expect(icon().getAttribute('class')).not.toContain('text-muted-foreground')
    expect(icon().getAttribute('class')).toContain('lucide-repeat')
    expect(icon().getAttribute('aria-label')).toBe('Recurring')
  })
})

describe('GoalColorPicker', () => {
  afterEach(() => { cleanup(); updateGoal.mockClear() })

  const renderPicker = (color?: 'violet') =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <GoalColorPicker managerId="m1" goalId="g1" kind="once" color={color} />
      </QueryClientProvider>,
    )

  it('opens eight presets plus Default and saves the one picked', async () => {
    renderPicker()
    fireEvent.click(screen.getByRole('button', { name: /Change color/ }))
    const swatches = screen.getAllByRole('radio')
    expect(swatches.map((swatch) => swatch.getAttribute('aria-label'))).toEqual(['Default', 'Red', 'Orange', 'Amber', 'Green', 'Teal', 'Blue', 'Violet', 'Pink'])
    expect(screen.getByRole('radio', { name: 'Default' }).getAttribute('aria-checked')).toBe('true')
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Blue' })) })
    expect(updateGoal).toHaveBeenCalledWith('m1', 'g1', { color: 'blue' })
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('Default clears the color, and the current color is a no-op', async () => {
    renderPicker('violet')
    expect(icon().getAttribute('class')).toContain('text-goal-violet')
    fireEvent.click(screen.getByRole('button', { name: /violet\. Change color/ }))
    expect(screen.getByRole('radio', { name: 'Violet' }).getAttribute('aria-checked')).toBe('true')
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Violet' })) })
    expect(updateGoal).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Change color/ }))
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Default' })) })
    expect(updateGoal).toHaveBeenCalledWith('m1', 'g1', { color: null })
  })

  const tabbable = () => screen.getAllByRole('radio').filter((swatch) => swatch.tabIndex === 0).map((swatch) => swatch.getAttribute('aria-label'))

  it('is one Tab stop, the checked swatch, and arrows, Home and End move focus', async () => {
    renderPicker('violet')
    fireEvent.click(screen.getByRole('button', { name: /Change color/ }))
    expect(tabbable()).toEqual(['Violet'])
    const violet = screen.getByRole('radio', { name: 'Violet' })
    violet.focus()
    const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name })
    key('ArrowRight')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Pink')
    expect(tabbable()).toEqual(['Pink'])
    key('ArrowDown')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Default')
    key('ArrowLeft')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Pink')
    key('Home')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Default')
    key('End')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Pink')
    key('ArrowUp')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Violet')
    expect(updateGoal).not.toHaveBeenCalled()
  })

  it('makes Default the Tab stop when the goal has no color', () => {
    renderPicker()
    fireEvent.click(screen.getByRole('button', { name: /Change color/ }))
    expect(tabbable()).toEqual(['Default'])
  })

  it('moves up and down in the same column of the phone grid', () => {
    renderPicker()
    fireEvent.click(screen.getByRole('button', { name: /Change color/ }))
    screen.getByRole('radiogroup').style.display = 'grid'
    const swatch = (name: string) => screen.getByRole('radio', { name })
    const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name })

    swatch('Red').focus()
    key('ArrowDown')
    expect(document.activeElement).toBe(swatch('Blue'))
    expect(tabbable()).toEqual(['Blue'])
    key('ArrowUp')
    expect(document.activeElement).toBe(swatch('Red'))
    key('ArrowUp')
    expect(document.activeElement).toBe(swatch('Blue'))
    key('ArrowDown')
    expect(document.activeElement).toBe(swatch('Red'))

    swatch('Green').focus()
    key('ArrowDown')
    expect(document.activeElement).toBe(swatch('Green'))
    key('ArrowRight')
    expect(document.activeElement).toBe(swatch('Teal'))
    expect(updateGoal).not.toHaveBeenCalled()
  })

  it('grows each swatch to a 44px touch target on a phone only', () => {
    renderPicker()
    fireEvent.click(screen.getByRole('button', { name: /Change color/ }))
    // Nine 44px swatches overflow a 390px phone in one row: five columns there, one row on desktop.
    expect(screen.getByRole('radiogroup').className).toContain('pointer-coarse:max-md:grid-cols-5')
    for (const swatch of screen.getAllByRole('radio')) {
      expect(swatch.className).toContain('size-7')
      expect(swatch.className).toContain('shrink-0')
      expect(swatch.className).toContain('pointer-coarse:max-md:size-11')
    }
  })
})

describe('GoalColorPicker on a goal with a routine (variant C)', () => {
  afterEach(() => cleanup())

  it('jumps to the routine instead of opening colors; the goal menu opens the colors here', () => {
    const onJump = vi.fn()
    const { rerender } = render(
      <QueryClientProvider client={new QueryClient()}>
        <GoalColorPicker managerId="m1" goalId="g1" kind="ongoing" color={undefined} routine={{ label: 'Runs every hour · next 14:00', onJump }} open={false} />
      </QueryClientProvider>,
    )
    const jump = screen.getByRole('button', { name: /Show its routine/ })
    expect(jump.getAttribute('title')).toBe('Runs every hour · next 14:00')
    fireEvent.click(jump)
    expect(onJump).toHaveBeenCalledOnce()
    expect(screen.queryByRole('radiogroup', { name: 'Goal color' })).toBeNull()
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <GoalColorPicker managerId="m1" goalId="g1" kind="ongoing" color={undefined} routine={{ label: 'Runs every hour', onJump }} open />
      </QueryClientProvider>,
    )
    expect(screen.getByRole('radiogroup', { name: 'Goal color' })).toBeTruthy()
  })
})
