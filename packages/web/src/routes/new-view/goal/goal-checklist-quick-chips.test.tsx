import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProjectsResponse } from '@open-mercato/cezar-api-client'

import { workspaceQueryKeys } from '@/api/queries'

import { ChecklistQuickChips, itemPullRequests } from './goal-checklist-quick-chips'
import type { GoalTask } from './goal-data'
import type { WhatsLeftItem } from './goal-whats-left'

afterEach(cleanup)

const item: WhatsLeftItem = { id: 'todo-1', title: 'Fix the widget', done: false }
const prUrl = 'https://github.com/acme/widget/pull/42'
const pr = { projectId: 'acme', number: 42, url: prUrl }
const task = (runId: string, over: Partial<GoalTask> = {}): GoalTask => ({
  projectId: 'acme', runId, title: `Task ${runId}`, status: 'running', taskState: 'in_progress',
  workflow: 'quick-task', linkedAt: '', createdAt: '', lastActivityAt: '', ...over,
})

const quickChips = (props: Partial<Parameters<typeof ChecklistQuickChips>[0]> = {}) => (
  <ChecklistQuickChips title={item.title} pr={pr} prStatus="checks-pending" remaining={3} expanded={false} detailId="detail" onShowAll={vi.fn()} {...props} />
)

describe('itemPullRequests', () => {
  it('deduplicates explicit item PRs and uses the matching task only to fill missing URLs', () => {
    const other = { projectId: 'other', number: 42, url: 'https://github.com/acme/other/pull/42' }
    const mine = { ...item, work: { state: 'working' as const, prs: [{ projectId: 'acme', number: 42 }, other, other] } }
    expect(itemPullRequests(mine, [task('lead', { prNumber: 41 }), task('review', { prNumber: 42, prUrl })])).toEqual([pr, other])
  })

  it('falls back to distinct visible task PRs, most recent activity first', () => {
    const old = '2026-11-01T10:00:00.000Z'
    const latest = '2026-11-10T10:00:00.000Z'
    const prs = itemPullRequests(item, [
      task('a', { prNumber: 41, lastActivityAt: old }),
      task('b', { prNumber: 42, lastActivityAt: latest }),
      task('c', { prNumber: 42, prUrl, lastActivityAt: old }),
    ])
    expect(prs.map(({ number }) => number)).toEqual([42, 41])
    expect(prs[0]?.url).toBe(prUrl)
  })
})

describe('ChecklistQuickChips', () => {
  it('shows only a real PR link and a separate overflow button on one non-wrapping line', () => {
    const onShowAll = vi.fn()
    const { container } = render(quickChips({ onShowAll }), { wrapper: MemoryRouter })
    const line = container.querySelector('[data-slot="goal-checklist-quick-chips"]')!
    expect(line.classList.contains('flex-nowrap')).toBe(true)
    const prLink = screen.getByRole('link', { name: 'Open the pull request for Fix the widget — Checks running' })
    expect(prLink.textContent).toBe('#42')
    expect(prLink.getAttribute('href')).toBe(prUrl)
    expect(prLink.getAttribute('target')).toBe('_blank')
    expect(prLink.classList.contains('text-pending-strong')).toBe(true)
    expect(screen.getAllByRole('link')).toEqual([prLink])
    const overflow = screen.getByRole('button', { name: 'Show all work for Fix the widget, 3 more' })
    expect(overflow.textContent).toBe('+3')
    expect(overflow.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(overflow)
    expect(onShowAll).toHaveBeenCalledOnce()
  })

  it('uses the registered repo for a number-only PR and preserves the shared merged color', () => {
    const client = new QueryClient()
    client.setQueryData<ProjectsResponse>(workspaceQueryKeys.projects, {
      bootProject: 'acme', projectsDir: '/workspace', projects: [{
        id: 'acme', name: 'Widget project', root: '/workspace/widget', addedAt: '', lastOpenedAt: '',
        source: 'local', status: 'ok', repoUrl: 'https://github.com/acme/widget/',
      }],
    })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          {quickChips({ pr: { ...pr, url: undefined }, prStatus: 'merged', remaining: 0 })}
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const link = screen.getByRole('link', { name: 'Open the pull request for Fix the widget — Merged' })
    expect(link.getAttribute('href')).toBe(prUrl)
    expect(link.classList.contains('text-merged')).toBe(true)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('can show just a task count and omits the line entirely when empty', () => {
    const { container, rerender } = render(quickChips({ pr: undefined, remaining: 1 }), { wrapper: MemoryRouter })
    expect(screen.getByRole('button').textContent).toBe('+1')
    expect(screen.queryByRole('link')).toBeNull()
    rerender(quickChips({ pr: undefined, remaining: 0 }))
    expect(container.firstElementChild).toBeNull()
  })

  it('does not paint the item title or a distinct PR title as a second title node', () => {
    const prTitle = 'plugin debug mode'
    const { container } = render(
      quickChips({ title: 'review plugin debug mode' }),
      { wrapper: MemoryRouter },
    )
    const line = container.querySelector('[data-slot="goal-checklist-quick-chips"]')!
    expect(screen.getByRole('link').textContent).toBe('#42')
    expect(line.textContent).toMatch(/^#42/)
    expect(line.textContent).not.toMatch(/review plugin/)
    expect(line.querySelector('[data-slot="checklist-item-title"]')).toBeNull()
    expect(line.querySelector('[data-slot="checklist-item-expand"]')).toBeNull()
    expect(screen.queryByText(prTitle)).toBeNull()
  })
})
