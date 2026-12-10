import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TRIAL_RESET_COMMAND, TrialBanner } from './trial-banner'

const healthMock = vi.fn()
vi.mock('@/api/queries', () => ({
  useHealth: () => healthMock(),
}))

afterEach(() => {
  cleanup()
  healthMock.mockReset()
})

describe('TrialBanner', () => {
  it('renders nothing outside trial mode', () => {
    healthMock.mockReturnValue({ data: { capabilities: {} } })
    const { container } = render(<TrialBanner />)
    expect(container.firstChild).toBeNull()
  })

  it('renders a quiet banner with the reset command when capabilities.trial is true', () => {
    healthMock.mockReturnValue({ data: { capabilities: { trial: true } } })
    render(<TrialBanner />)
    const banner = screen.getByRole('note')
    expect(banner.getAttribute('data-slot')).toBe('trial-banner')
    expect(banner.textContent).toContain('Trial copy of your data')
    expect(banner.textContent).toContain('nothing here changes your real cezar')
    expect(banner.textContent).toContain(TRIAL_RESET_COMMAND)
  })
})
