import type { AttentionItem } from '@open-mercato/cezar-api-client'
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { attentionKeys } from '@/api/attention'
import { createQueryClient } from '@/api/query-client'
import { workspaceQueryKeys } from '@/api/queries'
import { AppShellContainer } from '@/components/app-shell-container'
import { isClassicManagerPath, resolveNewViewDeepLink, type DeepLinkContext } from './deep-link'
import { noteShownView } from './paths'

const mocks = vi.hoisted(() => ({ compact: false }))
vi.mock('@/lib/use-compact-navigation', () => ({ useCompactNavigation: () => mocks.compact }))
vi.mock('@/components/command-palette', () => ({ CommandPalette: () => null }))
vi.mock('@/components/task-palette/task-palette', () => ({ TaskPalette: () => null }))
vi.mock('@/lib/use-task-switch-shortcut', () => ({ TaskSwitchShortcut: () => null }))
vi.mock('./new-view-sidebar', () => ({
  NewViewSidebar: () => <div data-slot="new-view-sidebar-stub" />,
  NewViewSidebarFooter: () => null,
  useWorkspaces: () => ({ workspaces: [{ id: 'delivery', name: 'Delivery', projects: 'all', followedTasks: [] }], loading: false }),
}))

const item = (fields: Partial<AttentionItem>): AttentionItem => ({
  key: 'question:m:delivery:msg-1',
  kind: 'question',
  title: 'Add this to “Search speed”?',
  since: '2026-12-10T10:00:00Z',
  counted: true,
  managerId: 'delivery',
  questionKey: 'm:delivery:msg-1',
  ...fields,
})

const goalQuestion = item({ goalId: 'ship-checkout' })
const searchQuestion = item({ key: 'question:m:delivery:msg-2', questionKey: 'm:delivery:msg-2', goalId: 'search-speed' })
const finished = item({ key: 'task:p1:r1', kind: 'task', questionKey: undefined, projectId: 'p1', runId: 'r1', title: 'Fix login' })
const message = item({ key: 'message:delivery:m9', kind: 'message', questionKey: undefined, title: 'Weekly digest' })

const desktop = (attention: AttentionItem[] = []): DeepLinkContext => ({ phone: false, bootProjectId: 'p1', attention })
const phone = (attention: AttentionItem[] = []): DeepLinkContext => ({ phone: true, bootProjectId: 'p1', attention })

describe('resolveNewViewDeepLink', () => {
  it('(a) the notch on a workspace opens its open question in its goal chat', () => {
    expect(resolveNewViewDeepLink({ pathname: '/manager/delivery' }, desktop([goalQuestion])))
      .toBe('/ws/delivery/goals/ship-checkout#decision-msg-1')
  })

  it('(b) a question in another goal opens in that goal, on both devices', () => {
    for (const ctx of [desktop([searchQuestion]), phone([searchQuestion])]) {
      expect(resolveNewViewDeepLink({ pathname: '/manager/delivery' }, ctx)).toBe('/ws/delivery/goals/search-speed#decision-msg-2')
    }
  })

  it('a named decision without a goal finds its goal in the attention list', () => {
    expect(resolveNewViewDeepLink({ pathname: '/manager/delivery', hash: '#decision-msg-2' }, desktop([searchQuestion])))
      .toBe('/ws/delivery/goals/search-speed#decision-msg-2')
    expect(resolveNewViewDeepLink({ pathname: '/manager/delivery', hash: '#decision-gone' }, desktop([searchQuestion])))
      .toBe('/ws/delivery/chat#decision-gone')
  })

  it('(c) a finished task opens as a new-view task', () => {
    expect(resolveNewViewDeepLink({ pathname: '/p/p1/tasks/r1', hash: '#reply' }, desktop([finished]))).toBe('/w/tasks/p1/r1#reply')
  })

  it('(d) no question: the goal it belongs to, else the workspace', () => {
    expect(resolveNewViewDeepLink({ pathname: '/manager/delivery' }, desktop([message]))).toBe('/ws/delivery/chat')
    expect(resolveNewViewDeepLink({ pathname: '/manager/delivery' }, desktop([{ ...message, goalId: 'ship-checkout' }])))
      .toBe('/ws/delivery/goals/ship-checkout')
    expect(resolveNewViewDeepLink({ pathname: '/manager/delivery' }, phone([]))).toBe('/ws/delivery/chat')
    expect(resolveNewViewDeepLink({ pathname: '/manager/delivery/goals/ship-checkout' }, desktop())).toBe('/ws/delivery/goals/ship-checkout')
  })

  it('ignores another workspace’s and settled items', () => {
    const other = item({ managerId: 'docs', questionKey: 'm:docs:msg-1', goalId: 'g' })
    const settled = { ...goalQuestion, settled: { why: 'work-ended', detail: 'answered elsewhere' } } as AttentionItem
    expect(resolveNewViewDeepLink({ pathname: '/manager/delivery' }, desktop([other, settled]))).toBe('/ws/delivery/chat')
  })

  it('leaves new-view and shared pages alone', () => {
    expect(resolveNewViewDeepLink({ pathname: '/ws/delivery' }, desktop())).toBeNull()
    expect(resolveNewViewDeepLink({ pathname: '/settings/global/agents' }, desktop())).toBeNull()
  })
})

describe('desktop For you is hidden (item-fe5429)', () => {
  it('sends Classic questions to Now on desktop and to For you on a phone', () => {
    expect(resolveNewViewDeepLink({ pathname: '/manager/questions' }, desktop())).toBe('/w/now')
    expect(resolveNewViewDeepLink({ pathname: '/manager/questions' }, phone())).toBe('/w/for-you')
  })

  it('never links a desktop deep link to For you', () => {
    for (const pathname of ['/manager', '/manager/now', '/manager/questions', '/manager/approvals', '/manager/delivery']) {
      expect(resolveNewViewDeepLink({ pathname }, desktop([goalQuestion, searchQuestion, finished, message]))).not.toMatch(/^\/w\/for-you/)
    }
  })
})

describe('guard: no Classic manager route while the new view is on', () => {
  const CLASSIC = [
    '/manager', '/manager/', '/manager/new', '/manager/now', '/manager/approvals', '/manager/questions',
    '/manager/delivery', '/manager/delivery/', '/manager/delivery/goals/g1', '/manager/%E2%80%A6', '/manager/delivery/extra/x',
  ]
  const HASHES = ['', '#needs-you', '#decision-msg-1', '#now-decision-question%3Am%3Adelivery%3Amsg-1', '#ask']
  const SEARCHES = ['', '?ws=delivery', '?projectId=p1&runId=r1', '?goalId=g1']

  it('resolves every Classic manager URL to a new-view page, never to /manager', () => {
    for (const ctx of [desktop(), phone(), desktop([goalQuestion, searchQuestion, finished, message]), phone([goalQuestion, message])]) {
      for (const pathname of CLASSIC) {
        for (const hash of HASHES) {
          for (const search of SEARCHES) {
            const target = resolveNewViewDeepLink({ pathname, search, hash }, ctx)
            const label = `${pathname}${search}${hash} (phone: ${ctx.phone})`
            expect(target, label).not.toBeNull()
            expect(isClassicManagerPath(new URL(target!, 'http://x').pathname), `${label} → ${target}`).toBe(false)
          }
        }
      }
    }
  })

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
    localStorage.clear()
    noteShownView(false)
  })
  afterEach(() => {
    cleanup()
    localStorage.clear()
    noteShownView(false)
    vi.unstubAllGlobals()
  })

  function Probe() {
    const { pathname, hash } = useLocation()
    return <div data-slot="route-probe">{`${pathname}${hash}`}</div>
  }

  for (const layout of ['desktop', 'phone'] as const) {
    it(`never renders a Classic manager page inside the new shell (${layout})`, () => {
      mocks.compact = layout === 'phone'
      localStorage.setItem('cez-view', 'new')
      for (const route of CLASSIC) {
        cleanup()
        const client = createQueryClient()
        client.setQueryData(workspaceQueryKeys.uiState, { view: 'new' })
        client.setQueryData(['projects'], { bootProject: 'p1', projects: [] })
        client.setQueryData(attentionKeys.all, { items: [searchQuestion], counts: {}, revision: 'r', overrides: [] })
        render(
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[route]}>
              <AppShellContainer>
                <Routes>
                  <Route path="/manager/*" element={<div data-slot="classic-manager-page">Check now</div>} />
                  <Route path="*" element={<Probe />} />
                </Routes>
              </AppShellContainer>
            </MemoryRouter>
          </QueryClientProvider>,
        )
        expect(document.querySelector('[data-slot="classic-manager-page"]'), `Classic page rendered on ${route}`).toBeNull()
        const landed = document.querySelector('[data-slot="route-probe"]')?.textContent ?? ''
        expect(landed.startsWith('/w') , `${route} → ${landed}`).toBe(true)
      }
      cleanup()
    })
  }

  it('the notch link lands on the goal’s question card', () => {
    mocks.compact = false
    localStorage.setItem('cez-view', 'new')
    const client = createQueryClient()
    client.setQueryData(workspaceQueryKeys.uiState, { view: 'new' })
    client.setQueryData(['projects'], { bootProject: 'p1', projects: [] })
    client.setQueryData(attentionKeys.all, { items: [searchQuestion], counts: {}, revision: 'r', overrides: [] })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/manager/delivery']}>
          <AppShellContainer>
            <Routes><Route path="*" element={<Probe />} /></Routes>
          </AppShellContainer>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(document.querySelector('[data-slot="route-probe"]')?.textContent).toBe('/ws/delivery/goals/search-speed#decision-msg-2')
  })
})
