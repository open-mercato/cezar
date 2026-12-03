import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { RunForecastChip, forecastCost, forecastMinutes } from './run-forecast-chip'

describe('RunForecastChip (spec 2026-11-30-run-forecast)', () => {
  it('renders nothing without a forecast', () => {
    const { container } = render(<RunForecastChip forecast={{ available: false }} />)
    expect(container.innerHTML).toBe('')
    expect(render(<RunForecastChip forecast={undefined} />).container.innerHTML).toBe('')
  })

  it('shows the medians and puts the quartiles and basis on hover', () => {
    render(
      <RunForecastChip
        forecast={{
          available: true,
          basis: 'source-runner',
          samples: 12,
          tokens: { p25: 120_000, median: 180_000, p75: 260_000 },
          durationMs: { p25: 8 * 60_000, median: 12 * 60_000, p75: 20 * 60_000 },
          costUsd: { p25: 0.5, median: 0.9, p75: 1.4 },
        }}
      />,
    )
    const chip = screen.getByLabelText(/Forecast:/)
    expect(chip.textContent).toBe('~180.0k tok · ~12 min · ~$0.90')
    expect(chip.getAttribute('title')).toContain('12 finished runs on this workflow and agent')
    expect(chip.getAttribute('title')).toContain('Time 8 min–20 min')
  })

  it('formats minutes and cost for a forecast, not a stopwatch', () => {
    expect(forecastMinutes(10_000)).toBe('1 min')
    expect(forecastMinutes(95 * 60_000)).toBe('1h 35m')
    expect(forecastCost(0.004)).toBe('<$0.01')
    expect(forecastCost(42.4)).toBe('$42')
  })
})
