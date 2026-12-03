import { describe, expect, it } from 'vitest'

import { resolveSidebarMode } from './new-view-shell'
import { phoneManagerDestination, phoneNowDestination } from './phone-navigation'

describe('phone new-view navigation', () => {
  it('redirects old Now URLs to phone home or the scoped manager chat', () => {
    expect(phoneNowDestination(null, '')).toBe('/w')
    expect(phoneNowDestination('m1', '')).toBe('/ws/m1/chat#needs-you')
    expect(phoneNowDestination('m1', '#now-decision-question%3Am%3Am1%3Amsg%20%2F%201')).toBe('/ws/m1/chat#decision-msg%20%2F%201')
    expect(phoneNowDestination('m1', '#now-decision-approval%3Am1%3Aaction')).toBe('/ws/m1/chat#decision-action')
    expect(phoneNowDestination('m1', '#now-decision-question%3Am%3Am2%3Amsg')).toBe('/ws/m1/chat#needs-you')
  })

  it('keeps task request IDs and explicit goals when resolving legacy URLs', () => {
    expect(phoneNowDestination(null, '#now-decision-question%3Ar%3Ap1%3Arun%3Aask-2')).toBe('/w/tasks/p1/run#ask-ask-2')
    expect(phoneNowDestination('m1', '#decision-review', '?goalId=checkout')).toBe('/ws/m1/goals/checkout#decision-review')
    expect(phoneManagerDestination('/manager/m1/goals/checkout', '#ask-id', '?projectId=p1&runId=r1'))
      .toBe('/ws/m1/goals/checkout/tasks/p1/r1#ask-id')
    expect(phoneManagerDestination('/manager/now', '#now-decision-approval%3Am1%3Aact')).toBe('/ws/m1/chat#decision-act')
  })

  it('opens native manager notifications in the owning chat and preserves exact decision links', () => {
    expect(phoneManagerDestination('/manager/m1', '')).toBe('/ws/m1/chat#needs-you')
    expect(phoneManagerDestination('/manager/m1', '#decision-message')).toBe('/ws/m1/chat#decision-message')
    expect(phoneManagerDestination('/manager/now', '')).toBe('/w')
    expect(phoneManagerDestination('/manager/approvals', '')).toBe('/w')
    expect(phoneManagerDestination('/manager/questions', '')).toBeNull()
    expect(phoneManagerDestination('/manager/new', '')).toBeNull()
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

