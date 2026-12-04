import { describe, expect, it } from 'vitest'

import { currentTab, managerTabHref, showPhoneSay } from './phone-navigation'

describe('currentTab', () => {
  it.each([
    ['/w/now', 'now'],
    ['/w/tasks', 'tasks'],
    ['/w/tasks/p1/run', 'tasks'],
    ['/w/more', 'more'],
    ['/w', 'manager'],
    ['/ws/m1', 'manager'],
    ['/ws/m1/goals/g1', 'manager'],
    ['/ws/m1/chat', 'manager'],
  ])('%s is the %s tab', (pathname, tab) => {
    expect(currentTab(pathname)).toBe(tab)
  })
})

describe('managerTabHref', () => {
  it('goes up to /w from inside a workspace', () => {
    expect(managerTabHref('/ws/m1/routines', 'm1')).toBe('/w')
  })

  it('goes back to the remembered workspace from another tab', () => {
    expect(managerTabHref('/w/now', 'a b')).toBe('/ws/a%20b')
  })

  it('opens /w from another tab with nothing remembered, and from the workspace itself', () => {
    expect(managerTabHref('/w/tasks', null)).toBe('/w')
    expect(managerTabHref('/w', 'm1')).toBe('/w')
  })
})

describe('showPhoneSay', () => {
  it('is only the workspace home, so goal chat keeps its own composer', () => {
    expect(showPhoneSay('/ws/m1')).toBe(true)
    expect(showPhoneSay('/ws/m1/')).toBe(true)
    expect(showPhoneSay('/ws/m1/goals/g1')).toBe(false)
    expect(showPhoneSay('/ws/m1/chat')).toBe(false)
    expect(showPhoneSay('/w/now')).toBe(false)
    expect(showPhoneSay('/w/tasks')).toBe(false)
    expect(showPhoneSay('/w/more')).toBe(false)
  })
})
