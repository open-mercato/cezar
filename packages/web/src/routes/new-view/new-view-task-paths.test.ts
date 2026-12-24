import { describe, expect, it } from 'vitest'

import { backLabel, lastNewViewPage, newViewFromClassic, newViewTaskFromClassic, newViewTaskPath, rememberNewViewPage } from './paths'

describe('newViewTaskFromClassic', () => {
  it('maps a project task URL with its sub-page, search and hash', () => {
    expect(newViewTaskFromClassic('/p/api/tasks/r1', null)).toBe('/w/tasks/api/r1')
    expect(newViewTaskFromClassic('/p/api/tasks/r1/changes', null, '?file=a.ts', '#L3')).toBe('/w/tasks/api/r1/changes?file=a.ts#L3')
    expect(newViewTaskFromClassic('/p/api/tasks/r1/commits/abc123', null)).toBe('/w/tasks/api/r1/commits/abc123')
  })
  it('scopes the boot project’s unscoped task URL', () => {
    expect(newViewTaskFromClassic('/tasks/r1/files', 'boot')).toBe('/w/tasks/boot/r1/files')
    expect(newViewTaskFromClassic('/tasks/r1', null)).toBeNull()
  })
  it('leaves every other URL alone', () => {
    expect(newViewTaskFromClassic('/p/api/tasks', null)).toBeNull()
    expect(newViewTaskFromClassic('/p/api/tasks/r1/nonsense', null)).toBeNull()
    expect(newViewTaskFromClassic('/settings/global', null)).toBeNull()
  })
})

describe('newViewFromClassic', () => {
  it('sends the manager chat and its pages to their new-view counterparts', () => {
    expect(newViewFromClassic('/manager/delivery', null, '', '#decision-m1')).toBe('/w/now?ws=delivery')
    expect(newViewFromClassic('/manager/delivery', null, '', '#needs-you')).toBe('/w/now?ws=delivery')
    expect(newViewFromClassic('/manager/approvals', null)).toBe('/w/now')
    expect(newViewFromClassic('/manager/new', null)).toBe('/w/welcome')
    expect(newViewFromClassic('/manager', null)).toBe('/w')
    expect(newViewFromClassic('/tasks', null)).toBe('/w/tasks')
  })
  it('keeps Classic-only pages Classic’s', () => {
    expect(newViewFromClassic('/settings/global/agents', null)).toBeNull()
    // The workspace chat's conversation has no new-view page yet.
    expect(newViewFromClassic('/manager/delivery', null)).toBeNull()
    expect(newViewFromClassic('/p/api/automations/a1', null)).toBeNull()
  })
})

describe('an opened task’s way back', () => {
  it('remembers the last new-view page, never a task page', () => {
    rememberNewViewPage('/w/tasks', '?state=failed')
    rememberNewViewPage(newViewTaskPath('api', 'r1'))
    rememberNewViewPage('/ws/delivery/goals/ship/tasks/api/r1')
    rememberNewViewPage('/p/api/tasks/r1')
    expect(lastNewViewPage()).toBe('/w/tasks?state=failed')
  })
  it('names the page it returns to', () => {
    expect(backLabel('/w/tasks?state=failed')).toBe('Back to Tasks')
    expect(backLabel('/w/now')).toBe('Back to Now')
    expect(backLabel('/ws/delivery/routines')).toBe('Back to Routines')
    expect(backLabel('/ws/delivery/goals/ship')).toBe('Back to the goal’s chat')
    expect(backLabel('/ws/delivery')).toBe('Back to the workspace')
  })
})
