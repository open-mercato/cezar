import { describe, expect, it } from 'vitest'

import { currentTab, managerTabHref, resolveSidebarMode } from './new-view-shell'

describe('currentTab', () => {
  it.each([
    ['/w/now', 'now'],
    ['/w/tasks', 'tasks'],
    ['/w/more', 'more'],
    ['/w', 'manager'],
    ['/ws/m1', 'manager'],
    ['/ws/m1/goals/g1', 'manager'],
  ])('%s is the %s tab', (pathname, tab) => {
    expect(currentTab(pathname)).toBe(tab)
  })
})

describe('managerTabHref', () => {
  it('goes up to the workspace list from inside a workspace', () => {
    expect(managerTabHref('/ws/m1/routines', 'm1')).toBe('/w')
  })

  it('goes back to the remembered workspace from another tab', () => {
    expect(managerTabHref('/w/now', 'a b')).toBe('/ws/a%20b')
  })

  it('opens the list from another tab with nothing remembered, and from the list itself', () => {
    expect(managerTabHref('/w/tasks', null)).toBe('/w')
    expect(managerTabHref('/w', 'm1')).toBe('/w')
  })
})

describe('resolveSidebarMode', () => {
  it('is bare once it is known there are no workspaces (the prototype onboarding)', () => {
    expect(resolveSidebarMode(null, { loading: false, count: 0 })).toBe('bare')
  })
  it('stays full while workspaces are loading, so a reload never flashes the bare chrome', () => {
    expect(resolveSidebarMode(null, { loading: true, count: 0 })).toBe('full')
    expect(resolveSidebarMode(null, { loading: false, count: 2 })).toBe('full')
  })
  it('lets a page ask for any mode', () => {
    expect(resolveSidebarMode('bare', { loading: false, count: 3 })).toBe('bare')
    expect(resolveSidebarMode('hidden', { loading: false, count: 3 })).toBe('hidden')
    expect(resolveSidebarMode('full', { loading: false, count: 0 })).toBe('full')
  })
})

