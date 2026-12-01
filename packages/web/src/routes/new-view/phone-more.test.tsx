import { cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ phonePairing: true as boolean | undefined }))

vi.mock('@/api/queries', () => ({
  useHealth: () => ({ data: state.phonePairing === undefined ? undefined : { capabilities: { phonePairing: state.phonePairing } } }),
}))
vi.mock('@/api/host-usage', () => ({ useHostTransport: () => 'remote' }))
vi.mock('@/components/host-usage-widget', () => ({ PhoneHostUsageWidget: () => null }))
vi.mock('@/components/theme-toggle', () => ({ ThemeToggle: () => null }))
vi.mock('@/components/command-palette', () => ({ openCommandPalette: () => {} }))
vi.mock('./new-view-shell', () => ({ NewViewPage: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
vi.mock('./new-view-sidebar', () => ({ useWorkspaces: () => ({ workspaces: [] }) }))
vi.mock('./view-preference', () => ({ useSwitchView: () => () => {} }))

import { PhoneMore } from './phone-more'

afterEach(cleanup)

const phoneRow = () => [...document.querySelectorAll('a')].find((link) => link.textContent === 'Your phone') ?? null

describe('PhoneMore', () => {
  it('links to the phones settings while phone pairing is on', () => {
    state.phonePairing = true
    render(<PhoneMore />, { wrapper: MemoryRouter })
    expect(phoneRow()?.getAttribute('href')).toBe('/settings/global/phones')
  })

  it('hides "Your phone" when pairing is off or health has not answered, as Settings hides the section', () => {
    for (const value of [false, undefined]) {
      state.phonePairing = value
      render(<PhoneMore />, { wrapper: MemoryRouter })
      expect(phoneRow()).toBeNull()
      cleanup()
    }
  })

  it('keeps the Classic switch first, without a chevron', () => {
    render(<PhoneMore />, { wrapper: MemoryRouter })
    const classic = document.querySelector('[data-slot="more-switch-classic"]')
    expect(classic?.textContent).toContain('Switch to Classic view')
    // Its icon only: no trailing chevron.
    expect(classic?.querySelectorAll('svg')).toHaveLength(1)
  })
})
