import { cleanup, render } from '@testing-library/react'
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

import { Command, CommandList } from '@/components/ui/command'

import { NewViewPaletteGroups } from './new-view-palette'

// cmdk scrolls the selected item into view; jsdom has no layout.
const scrollIntoView = Element.prototype.scrollIntoView
beforeAll(() => { Element.prototype.scrollIntoView = () => {} })
afterAll(() => { Element.prototype.scrollIntoView = scrollIntoView })

afterEach(cleanup)

const draw = (searching: boolean) => {
  const go = vi.fn()
  render(<Command><CommandList><NewViewPaletteGroups searching={searching} go={go} close={() => {}} /></CommandList></Command>)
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
})
