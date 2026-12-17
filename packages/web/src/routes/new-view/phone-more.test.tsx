import { cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ phonePairing: true as boolean | undefined, managers: true, paired: true, shell: false, opened: [] as string[], workspaces: [] as Array<{ id: string; name: string }> }))

vi.mock('@/lib/phone-app', () => ({
  isCezarShell: () => state.shell,
  shellRequest: { open: (url: string) => { state.opened.push(url) } },
}))
vi.mock('@/api/queries', () => ({
  useWorkspaceConfig: () => ({ data: { computerName: 'Studio Mac' } }),
  useHealth: () => ({ data: state.phonePairing === undefined ? undefined : { capabilities: { phonePairing: state.phonePairing, managers: state.managers } } }),
}))
vi.mock('@/api/phones', () => ({
  usePhones: () => ({ data: { phones: state.paired ? [{ id: 'p1' }] : [], relay: { status: 'connected' } } }),
}))
vi.mock('@/components/relay-status', () => ({
  phoneIconState: () => ({ summary: state.paired ? 'Connected' : 'No phone paired' }),
}))
vi.mock('@/api/host-usage', () => ({ useHostTransport: () => 'remote' }))
vi.mock('@/components/host-usage-widget', () => ({ PhoneHostUsageWidget: () => null }))
vi.mock('@/components/theme-toggle', () => ({ ThemeToggle: () => null }))
vi.mock('@/components/command-palette', () => ({ openCommandPalette: () => {} }))
vi.mock('./new-view-shell', () => ({ NewViewPage: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
vi.mock('./new-view-sidebar', () => ({ useWorkspaces: () => ({ workspaces: state.workspaces }) }))
vi.mock('./add-repo', () => ({ AddRepoMenu: ({ workspace, trigger }: { workspace: { name: string }; trigger: ReactNode }) => <div data-add-repo-for={workspace.name}>{trigger}</div> }))
vi.mock('./view-preference', () => ({ useSwitchView: () => () => {} }))

import { PhoneMore } from './phone-more'

afterEach(cleanup)

const link = (text: string) => [...document.querySelectorAll('a')].find((anchor) => anchor.textContent === text) ?? null
const phoneRow = () => document.querySelector<HTMLAnchorElement>('[data-slot="more-phone"]')

afterEach(() => {
  state.phonePairing = true
  state.managers = true
  state.paired = true
  state.shell = false
  state.opened = []
  state.workspaces = []
})

describe('PhoneMore', () => {
  it('reads "Your phone" with its status once paired, "Connect a phone" before (#uc=phone-link)', () => {
    render(<PhoneMore />, { wrapper: MemoryRouter })
    expect(phoneRow()?.textContent).toBe('Your phoneConnected')
    cleanup()
    state.paired = false
    render(<PhoneMore />, { wrapper: MemoryRouter })
    expect(phoneRow()?.textContent).toBe('Connect a phoneNo phone paired')
  })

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

  it('opens the first run for a new workspace (F7)', () => {
    render(<PhoneMore />, { wrapper: MemoryRouter })
    expect(link('New workspace')?.getAttribute('href')).toBe('/w/welcome')
  })

  it('has no All tasks row: All tasks opens from a goal\'s task list and the Tasks tab', () => {
    render(<PhoneMore />, { wrapper: MemoryRouter })
    expect(link('All tasks')).toBeFalsy()
  })

  it('offers the first-visit setup only while it can run (F7)', () => {
    render(<PhoneMore />, { wrapper: MemoryRouter })
    expect(link('First-visit setup')?.getAttribute('href')).toBe('/w/setup')
    cleanup()
    for (const [phonePairing, managers] of [[true, false], [undefined, true]] as const) {
      state.phonePairing = phonePairing
      state.managers = managers
      render(<PhoneMore />, { wrapper: MemoryRouter })
      expect(link('First-visit setup')).toBeNull()
      cleanup()
    }
  })

  it('offers Servers right after the Classic switch in CezarBot, opening the native list that switches and pairs (item-dfdb84)', () => {
    state.shell = true
    render(<PhoneMore />, { wrapper: MemoryRouter })
    const row = document.querySelector<HTMLButtonElement>('[data-slot="more-servers"]')!
    expect(row.textContent).toBe('ServersOn Studio Mac · switch or connect a new one')
    expect(document.querySelector('[data-slot="more-switch-classic"]')!.nextElementSibling).toBe(row)
    row.click()
    expect(state.opened).toEqual(['cezar://servers'])
  })

  it('shows no Servers row outside the CezarBot shell, where there is one server', () => {
    render(<PhoneMore />, { wrapper: MemoryRouter })
    expect(document.querySelector('[data-slot="more-servers"]')).toBeNull()
  })

  it('offers Add a repo for the active workspace, and none without one (item-5b4756)', () => {
    render(<PhoneMore />, { wrapper: MemoryRouter })
    expect(document.querySelector('[data-slot="more-add-repo"]')).toBeNull()
    cleanup()
    state.workspaces = [{ id: 'ws1', name: 'Delivery' }]
    render(<PhoneMore />, { wrapper: MemoryRouter })
    const row = document.querySelector('[data-slot="more-add-repo"]')
    expect(row?.textContent).toBe('Add a repo to Delivery')
    expect(row?.closest('[data-add-repo-for]')?.getAttribute('data-add-repo-for')).toBe('Delivery')
  })
})
