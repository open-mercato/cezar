import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./workspace-index', () => ({
  useWorkspaceIndex: () => ({
    workspaces: [{ id: 'w1', name: 'Synthetic studio', avatar: 0, projects: 'all' }],
    goals: new Map([['w1', [{ id: 'g1', title: 'Synthetic goal', kind: 'once', status: 'active' }]]]),
    routines: new Map(),
    loading: false,
    confirmedEmpty: false,
  }),
}))
vi.mock('./view-preference', () => ({ useSwitchView: () => () => {} }))
vi.mock('./phone-navigation', () => ({ isNewViewPhoneViewport: () => false }))
vi.mock('@/routes/manager/manager-avatar', () => ({ ManagerAvatar: () => null }))

import { paletteScore } from '@/components/command-palette'
import { Command, CommandList } from '@/components/ui/command'

import { NewViewPaletteGroups } from './new-view-palette'

// cmdk scrolls the selected item into view; jsdom has no layout.
const scrollIntoView = Element.prototype.scrollIntoView
beforeAll(() => { Element.prototype.scrollIntoView = () => {} })
afterAll(() => { Element.prototype.scrollIntoView = scrollIntoView })

afterEach(cleanup)

const draw = (searching: boolean, at = '/w') => {
  const go = vi.fn()
  render(<MemoryRouter initialEntries={[at]}><Command filter={paletteScore}><CommandList><NewViewPaletteGroups searching={searching} go={go} close={() => {}} /></CommandList></Command></MemoryRouter>)
  const items = [...document.querySelectorAll('[cmdk-item]')].map((item) => item.textContent?.trim())
  return { go, items }
}

describe('NewViewPaletteGroups', () => {
  it('offers no All tasks item: it opens from a goal\'s task list and the phone Tasks tab', () => {
    for (const searching of [false, true]) {
      const { items } = draw(searching)
      expect(items).toContain('Now')
      expect(items.some((item) => /^(All )?tasks$/i.test(item ?? ''))).toBe(false)
      cleanup()
    }
  })

  it('lists settings only once you type, with scope', () => {
    expect(draw(false).items.some((item) => item?.includes('Merges'))).toBe(false)
    cleanup()
    const { items } = draw(true)
    expect(items).toContain('MergesWorkspace · Synthetic studio')
    expect(items).toContain('NotificationsGlobal')
  })

  it('adds the open goal\'s own overrides and links to their anchors', () => {
    const { items } = draw(true, '/ws/w1/goals/g1')
    expect(items).toContain('MergesGoal · Synthetic goal')
  })

  it('finds merge settings by synonym and navigates to the anchor', () => {
    const { go } = draw(true)
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="palette-setting"]')]
    const merges = rows.find((row) => row.textContent?.startsWith('Merges'))
    expect(merges).toBeDefined()
    expect(paletteScore('setting Merges', 'automatic merge', ['auto merge', 'automatic merge'])).toBeGreaterThan(0)
    merges?.click()
    expect(go).toHaveBeenCalledWith('/ws/w1/settings#merges')
  })
})
