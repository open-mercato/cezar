import { cleanup, render, screen, within } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { rememberWorkspace } from './paths'

const mocks = vi.hoisted(() => ({
  phone: true,
  nowCount: 2,
}))

vi.mock('@/lib/provider-status', () => ({
  parseProviderStatusResponse: () => ({ providers: [] }),
  RUNNER_ORDER: [],
}))
vi.mock('./goal-icon', () => ({ GoalIcon: () => null }))
vi.mock('@/components/command-palette', () => ({
  openCommandPalette: () => {},
  CommandPalette: () => null,
}))
vi.mock('@/lib/use-compact-navigation', () => ({
  useCompactNavigation: () => mocks.phone,
  DESKTOP_NAV_MIN_WIDTH: 1024,
}))
vi.mock('@/lib/phone-app', () => ({
  isCezarShell: () => false,
}))
vi.mock('@/api/attention', () => ({
  useAttention: () => ({ data: { counts: { total: mocks.nowCount } } }),
  attentionKeys: { all: ['workspace', 'attention'] },
}))
vi.mock('@/api/new-view-runs', () => ({
  ScopedRunReferences: { Provider: ({ children }: { children: ReactNode }) => children },
}))
vi.mock('@/api/queries', () => ({
  useWorkspaceConfig: () => ({ data: { branding: { name: 'cezar', logoUrl: null } } }),
}))
vi.mock('./cold-routes', () => ({
  briefRoute: { Route: () => null },
}))
vi.mock('./new-view-sidebar', () => ({
  NewViewSidebar: () => null,
  NewViewSidebarFooter: () => null,
  useWorkspaces: () => ({ workspaces: [{ id: 'm1', name: 'Delivery' }], loading: false }),
}))

import { NewViewShell } from './new-view-shell'

afterEach(() => {
  cleanup()
  localStorage.clear()
  mocks.phone = true
  mocks.nowCount = 2
})

function renderShell(path: string, children: ReactNode = 'page') {
  return render(
    createElement(MemoryRouter, { initialEntries: [path] }, createElement(NewViewShell, null, children)),
  )
}

const bar = () => screen.queryByRole('navigation', { name: 'App' })
const say = () => document.querySelector('[data-slot="new-view-phone-say"]')

describe('NewViewTabBar', () => {
  it.each([
    ['/ws/m1', 'Manager'],
    ['/ws/m1/goals/g1', 'Manager'],
    ['/w/now', 'Now'],
    ['/w/tasks', 'Tasks'],
    ['/w/more', 'More'],
  ])('marks %s as the %s tab', (path, label) => {
    renderShell(path)
    const nav = bar()!
    expect(nav).not.toBeNull()
    expect(within(nav).getByRole('link', { name: new RegExp(`^${label}`) }).getAttribute('aria-current')).toBe('page')
  })

  it('puts Now · Tasks · Manager · More on every phone screen, with the Now count', () => {
    renderShell('/ws/m1')
    const nav = bar()!
    expect([...nav.querySelectorAll('a')].map((link) => link.textContent)).toEqual(['Now2', 'Tasks', 'Manager', 'More'])
    expect(within(nav).getByRole('link', { name: 'Now, 2 things need you' }).getAttribute('href')).toBe('/w/now')
    expect(document.querySelector('[data-slot="new-view-tab-now-count"]')?.textContent).toBe('2')
  })

  it('takes Manager back to the remembered workspace from Now', () => {
    rememberWorkspace('m1')
    renderShell('/w/now')
    expect(document.querySelector('[data-slot="new-view-tab-manager"]')?.getAttribute('href')).toBe('/ws/m1')
    expect(document.querySelector('[data-slot="new-view-tab-manager-dot"]')).not.toBeNull()
  })

  it('keeps Say something above the bar on workspace home, not on goal chat', () => {
    const composer = createElement('div', { 'data-slot': 'goal-composer' }, createElement('textarea', { 'aria-label': 'Reply' }))
    renderShell('/ws/m1/goals/g1', composer)
    expect(say()).toBeNull()
    expect(bar()).not.toBeNull()
    expect(screen.getByRole('textbox', { name: 'Reply' })).not.toBeNull()
    const slot = document.querySelector('[data-slot="composer"]')!
    expect(slot.contains(bar())).toBe(true)
    cleanup()

    renderShell('/ws/m1')
    expect(say()).not.toBeNull()
    expect(bar()).not.toBeNull()
    const homeSlot = document.querySelector('[data-slot="composer"]')!
    expect(say()!.compareDocumentPosition(bar()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(homeSlot.contains(say())).toBe(true)
    expect(homeSlot.contains(bar())).toBe(true)
  })

  it('hides Say something on Now, Tasks and More so it does not stack on the bar', () => {
    for (const path of ['/w/now', '/w/tasks', '/w/more']) {
      renderShell(path)
      expect(say(), path).toBeNull()
      expect(bar(), path).not.toBeNull()
      cleanup()
    }
  })

  it('sets --phone-bar on the phone shell and keeps main from scrolling sideways', () => {
    renderShell('/ws/m1')
    const shell = document.querySelector<HTMLElement>('[data-slot="new-view-shell"]')!
    expect(shell.style.getPropertyValue('--phone-bar')).toBe('3.5rem')
    expect(document.querySelector('[data-slot="main"]')!.className).toContain('overflow-x-hidden')
  })

  it('does not grow a tab bar or --phone-bar on desktop', () => {
    mocks.phone = false
    renderShell('/ws/m1')
    expect(bar()).toBeNull()
    expect(say()).toBeNull()
    expect(document.querySelector<HTMLElement>('[data-slot="new-view-shell"]')!.style.getPropertyValue('--phone-bar')).toBe('')
  })

  it('stays off settings, which draw their own chrome', () => {
    renderShell('/settings/global')
    expect(bar()).toBeNull()
    expect(document.querySelector<HTMLElement>('[data-slot="new-view-shell"]')!.style.getPropertyValue('--phone-bar')).toBe('')
  })
})
