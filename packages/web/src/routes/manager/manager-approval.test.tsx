import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { managerKeys } from '@/api/managers'
import { workspaceQueryKeys } from '@/api/queries'
import { ApiError } from '@/api/client'
import { onDangerToast } from '@/components/ui/toaster'
import type { ManagerActionRequest, ManagerConfirm, ManagerMessage } from '@open-mercato/cezar-api-client'

import { ActionCard, forgetStaleChecks, useDismissStaleMerges, type DecideAction } from './manager-approval'
import { actionMessage } from './manager-fixtures'

const merge: ManagerActionRequest = { type: 'merge-pr', projectId: 'alpha', number: 12, title: 'Fix the thing', method: 'squash', headSha: '3fa9c1d2e4b5a69788' }
const job: ManagerActionRequest = { type: 'add-job', name: 'Nightly', prompt: 'Summarise every open pull request.', everyMinutes: 60 }
const call: ManagerActionRequest = { type: 'connector-call', connector: 'claude_ai_Gmail', connectorName: 'claude.ai Gmail', tool: 'send_message', args: { to: 'a@example.com', subject: 'Hi' } }
const automation: ManagerActionRequest = { type: 'enable-automation', projectId: 'alpha', automationId: 'auto-1', name: 'Triage', revision: 4, summary: '{"prompt":"triage"}' }

function renderCard(
  message: ReturnType<typeof actionMessage>,
  onDecide: DecideAction = vi.fn(async () => ({ ok: true })),
  managerConfirm?: ManagerConfirm,
  own?: ManagerConfirm,
  seed?: (client: QueryClient) => void,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  seed?.(client)
  client.setQueryData(workspaceQueryKeys.projects, {
    projects: [{ id: 'alpha', name: 'Meblohand', repoUrl: 'https://github.com/o/alpha' }],
    bootProject: 'alpha',
    projectsDir: '',
  })
  if (managerConfirm) client.setQueryData(workspaceQueryKeys.uiState, { managerConfirm })
  client.setQueryData(managerKeys.list, { managers: [{ id: 'm1', ...(own ? { confirm: own } : {}) }] })
  const ui = (next: typeof message) => (
    <QueryClientProvider client={client}><ActionCard origin={{ id: 'm1', name: 'Mira' }} message={next} onDecide={onDecide} /></QueryClientProvider>
  )
  const { rerender } = render(ui(message))
  return { onDecide, rerender: (next: typeof message) => rerender(ui(next)) }
}

const approve = () => fireEvent.click(screen.getByRole('button', { name: 'Approve' }))

describe('ActionCard per-manager confirmation', () => {
  afterEach(cleanup)

  it("lets a manager's own answer win over the global one, type by type", async () => {
    const { onDecide } = renderCard(actionMessage(1, { action: call }), undefined, { 'connector-call': true }, { 'connector-call': false })
    approve()
    await waitFor(() => expect(onDecide).toHaveBeenCalledWith('a1', 'approve'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('falls back to the global answer for a type the manager does not name', () => {
    renderCard(actionMessage(1, { action: call }), undefined, { 'connector-call': true }, { 'merge-pr': false })
    approve()
    expect(screen.getByRole('dialog', { name: 'Make this call?' })).toBeTruthy()
  })
})

beforeEach(() => {
  // Pending forever: the ui-state query stays loading unless a test seeds it.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.removeItem('cez-last-merge-method')
})

const primary = () => document.querySelector<HTMLButtonElement>('[data-slot="goal-merge-approve"]')!
const pill = () => document.querySelector('[data-slot="merge-card-head"] [data-slot="merge-card-pill"]')?.textContent
const sub = () => document.querySelector('[data-slot="merge-card-sub"]')?.textContent
const openDetails = () => fireEvent.click(document.querySelector<HTMLElement>('[data-slot="merge-card-details"]')!)
const openMore = () => fireEvent.pointerDown(screen.getByRole('button', { name: 'More for this merge' }), { button: 0, ctrlKey: false })

describe('ActionCard', () => {
  describe('a head that moved since the proposal', () => {
    const pinned = 'a'.repeat(40)
    const live = 'b'.repeat(40)
    const card = { ...merge, headSha: pinned, prUrl: 'https://github.com/fixture-owner/fixture-repo/pull/12' } as ManagerActionRequest
    const seedHead = (headSha: string, newCommits?: number, rewritten?: true) => (client: QueryClient) => client.setQueryData(['merge-card-head', 'alpha', 12, pinned], {
      available: true,
      ...(newCommits !== undefined ? { newCommits } : {}),
      ...(rewritten ? { rewritten } : {}),
      mergeState: { number: 12, title: 'Fix the thing', url: 'https://github.com/fixture-owner/fixture-repo/pull/12', state: 'open', headSha },
    })
    const since = () => document.querySelector('[data-row="since"]')?.textContent
    const warning = () => document.querySelector('[data-slot="merge-card-details-layer"] [data-slot="manager-merge-moved-head"]')

    it('says so on its row before the click, warns in Details with the count and a compare link, and still offers the merge', async () => {
      renderCard(actionMessage(1, { action: card }), undefined, undefined, undefined, seedHead(live, 3))
      expect(since()).toContain('3 new commits')
      expect(primary().textContent).toBe('Squash and merge')
      openDetails()
      await waitFor(() => expect(warning()?.textContent).toContain('3 new commits since this was proposed'))
      expect(warning()?.querySelector('a')?.getAttribute('href')).toBe(`https://github.com/fixture-owner/fixture-repo/compare/${pinned}...${live}`)
    })

    it('says the branch was rewritten after a rebase or force-push, with no count', async () => {
      renderCard(actionMessage(1, { action: card }), undefined, undefined, undefined, seedHead(live, undefined, true))
      expect(since()).toContain('Branch rewritten')
      openDetails()
      await waitFor(() => expect(warning()?.textContent).toContain('The branch was rewritten since this was proposed'))
      expect(warning()?.textContent).not.toMatch(/new commits?/)
    })

    it('says the branch changed, with no compare link, when GitHub could not compare the heads', async () => {
      renderCard(actionMessage(1, { action: card }), undefined, undefined, undefined, seedHead(live))
      expect(since()).toContain('Branch changed')
      openDetails()
      await waitFor(() => expect(warning()?.textContent).toContain('The branch changed since this was proposed'))
      expect(warning()?.querySelector('a')).toBeNull()
    })

    it('says nothing has moved while the head is the one proposed', async () => {
      renderCard(actionMessage(1, { action: card }), undefined, undefined, undefined, seedHead(pinned))
      expect(since()).toContain('No changes')
      openDetails()
      await waitFor(() => expect(document.querySelector('[data-slot="merge-card-details-layer"]')).not.toBeNull())
      expect(warning()).toBeNull()
    })
  })

  it('is the shared merge card: the PR chip, the status pill, four rows and the actions, with nothing to fold', () => {
    renderCard(actionMessage(1, { action: merge }))
    const card = screen.getByRole('region', { name: 'Merge #12 — Fix the thing' })
    expect(card.getAttribute('data-slot')).toBe('manager-action')
    expect(card.querySelector('[data-slot="pr-chip"]')?.textContent).toContain('#12')
    expect(card.querySelectorAll('[data-slot="merge-card-status"] [data-row]')).toHaveLength(4)
    expect(primary().textContent).toBe('Squash and merge')
    expect(within(card).getByRole('button', { name: 'Don’t merge' })).toBeTruthy()
    expect(within(card).queryByRole('button', { name: 'Hide the merge card' })).toBeNull()
    expect(card.className).toContain('focus-visible:ring-[3px]')
  })

  it("makes the merge card's PR chip the system chip: a link to the PR in a new tab", () => {
    renderCard(actionMessage(1, { action: merge }))
    const card = screen.getByRole('region', { name: 'Merge #12 — Fix the thing' })
    const chip = within(card).getByRole('link', { name: 'Open the pull request for Fix the thing' })
    expect(chip.getAttribute('data-slot')).toBe('pr-chip')
    expect(chip.getAttribute('href')).toBe('https://github.com/o/alpha/pull/12')
    expect(chip.getAttribute('target')).toBe('_blank')
  })

  it('shows a queued merge approval as in progress', () => {
    renderCard(actionMessage(1, { status: 'done', mergeOutcome: 'queued', result: '#12 is in GitHub’s merge queue' }))
    expect(pill()).toBe('Queued to merge')
    expect(sub()).toBe('#12 is in GitHub’s merge queue')
    expect(document.querySelector('[data-slot="merge-card-result"]')?.textContent).toBe('In the merge queue')
  })

  it('says Merged on a merged card', () => {
    renderCard(actionMessage(1, { status: 'done', result: 'Merged #12' }))
    expect(pill()).toBe('Merged')
    expect(document.querySelector('[data-slot="merge-card-result"]')?.textContent).toBe('Merged')
    expect(sub()).toBe('Merged #12')
  })

  it('rejects at once, with no confirmation', () => {
    const { onDecide } = renderCard(actionMessage(1))
    fireEvent.click(screen.getByRole('button', { name: 'Don’t merge' }))
    expect(onDecide).toHaveBeenCalledWith('a1', 'reject', undefined)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('merges with the selected method on the first click', () => {
    const { onDecide } = renderCard(actionMessage(1, { action: merge }))
    fireEvent.click(primary())
    expect(onDecide).toHaveBeenCalledWith('a1', 'approve', { mergeMethod: 'squash' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says Merging… while the merge is in flight', async () => {
    const onDecide = vi.fn(() => new Promise<void>(() => {}))
    renderCard(actionMessage(1, { action: merge }), onDecide)
    fireEvent.click(primary())
    expect(await screen.findByRole('button', { name: 'Merging…' })).toBeTruthy()
  })

  it('keeps a refused merge open with GitHub’s reason and a Retry (#2760)', () => {
    renderCard(actionMessage(1, { action: merge, mergeError: { reason: 'Blocked: review required. Your GitHub account cannot bypass branch rules here.', at: '2026-12-04T08:01:00.000Z' } }))
    expect(pill()).toBe('Not merged')
    expect(screen.getByRole('alert').textContent).toBe('Not merged: Blocked: review required. Your GitHub account cannot bypass branch rules here.')
    expect(screen.getByRole('button', { name: 'Retry merge' })).toBeTruthy()
  })

  it('shows Blocked: conflicts in the pill when blocked by sibling merge conflicts', () => {
    renderCard(actionMessage(1, { action: merge, mergeError: { reason: 'Blocked: conflicts', at: '2026-12-04T08:01:00.000Z' } }))
    expect(pill()).toBe('Blocked: conflicts')
  })

  it('shows Blocked: conflicts in the pill when GitHub refused an approved merge for conflicts', () => {
    renderCard(actionMessage(1, {
      action: merge,
      mergeError: { reason: 'Merge conflict: resolve the conflicts before merging.', at: '2026-12-04T08:01:00.000Z' },
      conflictRearm: { headSha: 'a'.repeat(40), retryMode: 'approved' },
    }))
    expect(pill()).toBe('Blocked: conflicts')
  })

  it('requires a method when the proposal omits its suggestion', () => {
    renderCard(actionMessage(1, { action: { type: 'merge-pr', projectId: 'gone', number: 12 } }))
    expect(primary().disabled).toBe(true)
    expect(primary().textContent).toBe('Merge')
    expect(screen.getByText('Choose a merge method first.')).toBeTruthy()
  })

  describe('the remembered merge method', () => {
    const open = { type: 'merge-pr', projectId: 'alpha', number: 12, title: 'Fix the thing' } as ManagerActionRequest
    const remembered = (method: 'merge' | 'squash' | 'rebase') => (client: QueryClient) => client.setQueryData(workspaceQueryKeys.uiState, { lastMergeMethod: method })
    const allowing = (methods: string[], defaultMethod: string | null = methods[0] ?? null) => (client: QueryClient) => client.setQueryData(['merge-card-state', 'alpha', 12], {
      available: true,
      mergeState: { state: 'open', mergeable: 'mergeable', methods, defaultMethod, checks: [], reviewDecision: 'approved' },
    })
    const both = (...seeds: Array<(client: QueryClient) => void>) => (client: QueryClient) => seeds.forEach((seed) => seed(client))

    it('preselects it on a card with no method, so the merge is enabled once the repository allows it', () => {
      const { onDecide } = renderCard(actionMessage(1, { action: open }), undefined, undefined, undefined, both(remembered('rebase'), allowing(['merge', 'squash', 'rebase'])))
      expect(primary().textContent).toBe('Rebase and merge')
      expect(screen.queryByText('Choose a merge method first.')).toBeNull()
      fireEvent.click(primary())
      expect(onDecide).toHaveBeenCalledWith('a1', 'approve', { mergeMethod: 'rebase' })
    })

    it('keeps the merge disabled while the remembered method is being checked, and enables it when the check fails', async () => {
      renderCard(actionMessage(1, { action: open }), undefined, undefined, undefined, remembered('rebase'))
      expect(primary().textContent).toBe('Rebase and merge')
      expect(primary().disabled).toBe(true)
      cleanup()
      vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
      renderCard(actionMessage(1, { action: open }), undefined, undefined, undefined, remembered('rebase'))
      await waitFor(() => expect(primary().disabled).toBe(false))
    })

    it('never waits on the check for the proposal’s own method', () => {
      renderCard(actionMessage(1, { action: merge }), undefined, undefined, undefined, remembered('rebase'))
      expect(primary().textContent).toBe('Squash and merge')
      expect(primary().disabled).toBe(false)
    })

    it('falls back to the repository default when it disallows the remembered one, and keeps the preference', () => {
      const fetch = vi.fn(() => new Promise(() => {}))
      vi.stubGlobal('fetch', fetch)
      const { onDecide } = renderCard(actionMessage(1, { action: open }), undefined, undefined, undefined, both(remembered('squash'), allowing(['merge', 'rebase'], 'rebase')))
      expect(primary().textContent).toBe('Rebase and merge')
      fireEvent.click(primary())
      expect(onDecide).toHaveBeenCalledWith('a1', 'approve', { mergeMethod: 'rebase' })
      expect(localStorage.getItem('cez-last-merge-method')).toBeNull()
      expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/api/v1/workspace/ui-state'), expect.objectContaining({ method: 'PUT' }))
    })

    it('lets the server’s answer win over a different localStorage value', () => {
      localStorage.setItem('cez-last-merge-method', 'merge')
      renderCard(actionMessage(1, { action: open }), undefined, undefined, undefined, both(remembered('rebase'), allowing(['merge', 'squash', 'rebase'])))
      expect(primary().textContent).toBe('Rebase and merge')
    })

    it('reads the localStorage mirror before the server answers', () => {
      localStorage.setItem('cez-last-merge-method', 'merge')
      renderCard(actionMessage(1, { action: open }))
      expect(primary().textContent).toBe('Merge')
    })

    it('remembers a method picked from the caret, and merges with it', async () => {
      const fetch = vi.fn(() => new Promise(() => {}))
      vi.stubGlobal('fetch', fetch)
      const { onDecide } = renderCard(actionMessage(1, { action: merge }))
      fireEvent.pointerDown(document.querySelector('[data-slot="goal-merge-method"]')!, { button: 0, ctrlKey: false })
      fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Rebase and merge' }))
      expect(localStorage.getItem('cez-last-merge-method')).toBe('rebase')
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/v1/workspace/ui-state'), expect.objectContaining({ method: 'PUT', body: JSON.stringify({ lastMergeMethod: 'rebase' }) }))
      expect(primary().textContent).toBe('Rebase and merge')
      fireEvent.click(primary())
      expect(onDecide).toHaveBeenCalledWith('a1', 'approve', expect.objectContaining({ mergeMethod: 'rebase' }))
    })

    it('does not remember a proposal’s method approved as is', () => {
      renderCard(actionMessage(1, { action: merge }))
      fireEvent.click(primary())
      expect(localStorage.getItem('cez-last-merge-method')).toBeNull()
    })
  })

  it('restates an automation: name, revision and the whole summary', () => {
    renderCard(actionMessage(1, { action: automation }))
    approve()
    const sheet = within(screen.getByRole('dialog', { name: 'Enable this automation?' }))
    expect(sheet.getByText('Triage')).toBeTruthy()
    expect(sheet.getByText('4')).toBeTruthy()
    expect(sheet.getByText('{"prompt":"triage"}')).toBeTruthy()
  })

  it('restates a job: name, interval and the whole prompt', () => {
    renderCard(actionMessage(1, { action: job }))
    approve()
    const sheet = within(screen.getByRole('dialog', { name: 'Add this job?' }))
    expect(sheet.getByText('Nightly')).toBeTruthy()
    expect(sheet.getByText('Every 60 min')).toBeTruthy()
    expect(document.querySelector('[data-slot="manager-action-full"]')?.textContent).toBe(job.prompt)
  })

  it('restates a connector call: connector, tool, one argument per line on the card, the full JSON in the sheet', async () => {
    const { onDecide } = renderCard(actionMessage(1, { action: call, reason: 'Reply to the client' }))
    const card = screen.getByRole('region', { name: 'claude.ai Gmail: send_message' })
    // Named once, in the Connector fact: the header only says what kind of card this is.
    expect(within(card).getAllByText('claude.ai Gmail')).toHaveLength(1)
    expect(within(card).getByText('Connector call')).toBeTruthy()
    expect(within(card).getByText('Reply to the client')).toBeTruthy()
    const args = JSON.stringify({ to: 'a@example.com', subject: 'Hi' }, null, 2)
    expect(document.querySelector('[data-slot="manager-action-detail"]')?.textContent).toBe('to: "a@example.com"\nsubject: "Hi"')
    approve()
    const sheet = within(screen.getByRole('dialog', { name: 'Make this call?' }))
    expect(sheet.getByText('send_message')).toBeTruthy()
    const full = document.querySelector('[data-slot="manager-action-full"]')!
    expect(full.textContent).toBe(args)
    expect(full.className).toContain('font-mono')
    fireEvent.click(sheet.getByRole('button', { name: 'Make call' }))
    await waitFor(() => expect(onDecide).toHaveBeenCalledWith('a1', 'approve'))
  })

  it('shows a connector call\'s result once done', () => {
    renderCard(actionMessage(1, { action: call, status: 'done', result: 'Sent.' }))
    expect(screen.getByText('Sent.')).toBeTruthy()
  })

  it('closes on Cancel without deciding', () => {
    const { onDecide } = renderCard(actionMessage(1, { action: job }))
    approve()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onDecide).not.toHaveBeenCalled()
  })

  it('clamps the detail to three lines with no nested scroller', () => {
    renderCard(actionMessage(1, { action: job }))
    const detail = document.querySelector('[data-slot="manager-action-detail"]')!
    expect(detail.className).toContain('line-clamp-3')
    expect(detail.className).not.toMatch(/overflow-auto|max-h-/)
  })

  it('keeps a clamped prompt readable with the step switched off, and once decided', () => {
    const { onDecide } = renderCard(actionMessage(1, { action: job }), undefined, { 'add-job': false })
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(document.querySelector('[data-slot="manager-action-full"]')?.textContent).toBe(job.prompt)
    expect(onDecide).not.toHaveBeenCalled()
    cleanup()
    renderCard(actionMessage(1, { action: job, status: 'done', result: 'Added job Nightly' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(document.querySelector('[data-slot="manager-action-full"]')?.textContent).toBe(job.prompt)
    expect(screen.queryByRole('button', { name: 'Add job' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  })

  it('drops the confirm button when the action is decided under an open sheet', () => {
    const { rerender } = renderCard(actionMessage(1, { action: job }))
    approve()
    expect(screen.getByRole('button', { name: 'Add job' })).toBeTruthy()
    rerender(actionMessage(1, { action: job, status: 'done' }))
    expect(screen.queryByRole('button', { name: 'Add job' })).toBeNull()
  })

  it('locks only itself while its decision is in flight, against a double tap too', async () => {
    let settle = () => {}
    const onDecide = vi.fn(() => new Promise<void>((resolve) => { settle = resolve }))
    renderCard(actionMessage(1), onDecide)
    const reject = screen.getByRole('button', { name: 'Don’t merge' }) as HTMLButtonElement
    fireEvent.click(reject)
    fireEvent.click(reject)
    expect(onDecide).toHaveBeenCalledTimes(1)
    expect(reject.disabled).toBe(true)
    expect(primary().disabled).toBe(true)
    settle()
    await waitFor(() => expect(reject.disabled).toBe(false))
  })

  it('writes a refusal on the card, and clears it on the next try', async () => {
    const onDecide = vi.fn<DecideAction>().mockRejectedValueOnce(new Error('this action is already rejected')).mockReturnValue(new Promise(() => {}))
    renderCard(actionMessage(1), onDecide)
    fireEvent.click(screen.getByRole('button', { name: 'Don’t merge' }))
    expect((await screen.findByRole('alert')).textContent).toContain('this action is already rejected')
    fireEvent.click(screen.getByRole('button', { name: 'Don’t merge' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a merge already running in another tab is no refusal; GitHub’s stored reason wins (#2763)', async () => {
    const onDecide = vi.fn<DecideAction>().mockRejectedValueOnce(new Error('this action is already running')).mockRejectedValueOnce(new Error('local words'))
    const { rerender } = renderCard(actionMessage(1), onDecide)
    fireEvent.click(screen.getByRole('button', { name: 'Don’t merge' }))
    await waitFor(() => expect(onDecide).toHaveBeenCalledTimes(1))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Don’t merge' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Don’t merge' }))
    expect((await screen.findByRole('alert')).textContent).toContain('local words')
    rerender(actionMessage(1, { mergeError: { reason: 'Blocked: review required.', at: '2026-12-04T08:01:00.000Z' } } as never))
    expect(screen.getByRole('alert').textContent).toContain('Blocked: review required.')
  })

  it('replaces the buttons with the outcome once decided', () => {
    renderCard(actionMessage(1, { status: 'done', result: 'Merged #12' }))
    expect(screen.queryByRole('button', { name: 'Squash and merge' })).toBeNull()
    expect(document.querySelector('[data-slot="goal-merge-reject"]')?.className).toContain('invisible')
    expect(sub()).toBe('Merged #12')
  })

  it('falls back to the status when no result was written', () => {
    renderCard(actionMessage(1, { status: 'rejected' }))
    expect(pill()).toBe('Not merged')
    expect(sub()).toBe('Not merged')
  })

  it('announces the outcome through a status region that was there before it', () => {
    const { rerender } = renderCard(actionMessage(1))
    const region = screen.getByRole('status')
    expect(region.textContent).toBe('')
    rerender(actionMessage(1, { status: 'done', result: 'Merged #12' }))
    expect(screen.getByRole('status')).toBe(region)
    expect(region.textContent).toBe('Merged #12')
  })

  it('keeps keyboard focus on the card when its buttons go away', async () => {
    const { rerender } = renderCard(actionMessage(1))
    const card = screen.getByRole('region', { name: 'Merge #12 — Fix the thing' })
    const reject = screen.getByRole('button', { name: 'Don’t merge' })
    reject.focus()
    fireEvent.click(reject)
    await waitFor(() => expect(document.activeElement).toBe(card))
    rerender(actionMessage(1, { status: 'rejected' }))
    expect(document.activeElement).toBe(card)
  })

  it('leaves focus alone when the reader moved on before the decision landed', async () => {
    let settle = () => {}
    const onDecide = vi.fn(() => new Promise<void>((resolve) => { settle = resolve }))
    renderCard(actionMessage(1), onDecide)
    const elsewhere = document.body.appendChild(document.createElement('input'))
    const reject = screen.getByRole('button', { name: 'Don’t merge' })
    reject.focus()
    fireEvent.click(reject)
    elsewhere.focus()
    settle()
    await waitFor(() => expect(onDecide).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.activeElement).toBe(elsewhere)
    elsewhere.remove()
  })

  it.each(['Cancel', 'Escape'])('returns focus to Approve on %s, even after a tap that focused nothing', async (how) => {
    renderCard(actionMessage(1, { action: job }))
    const approveButton = screen.getByRole('button', { name: 'Approve' })
    ;(document.activeElement as HTMLElement | null)?.blur()
    approve()
    const sheet = screen.getByRole('dialog')
    if (how === 'Cancel') fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    else fireEvent.keyDown(sheet, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(approveButton))
  })

  it('returns focus to Show all when that opened the sheet', async () => {
    renderCard(actionMessage(1, { action: job }))
    const showAll = screen.getByRole('button', { name: 'Show all' })
    showAll.focus()
    fireEvent.click(showAll)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(showAll))
  })

  it('returns focus to the card after the merge lands', async () => {
    const { onDecide } = renderCard(actionMessage(1))
    const card = screen.getByRole('region', { name: 'Merge #12 — Fix the thing' })
    primary().focus()
    fireEvent.click(primary())
    expect(onDecide).toHaveBeenCalledWith('a1', 'approve', { mergeMethod: 'squash' })
    await waitFor(() => expect(document.activeElement).toBe(card))
  })
})

describe('the confirmation setting', () => {
  it('confirms by default: the setting never loaded', () => {
    const { onDecide } = renderCard(actionMessage(1, { action: job }))
    approve()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(onDecide).not.toHaveBeenCalled()
  })

  it('confirms on an empty setting and on another type being off', () => {
    const { onDecide } = renderCard(actionMessage(1, { action: job }), undefined, {})
    approve()
    expect(screen.getByRole('dialog')).toBeTruthy()
    cleanup()
    renderCard(actionMessage(1, { action: job }), onDecide, { 'enable-automation': false })
    approve()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(onDecide).not.toHaveBeenCalled()
  })

  it('confirms an unknown future type, even one stored as off', () => {
    const action = { type: 'delete-branch', projectId: 'alpha' } as unknown as ManagerActionRequest
    const { onDecide } = renderCard(actionMessage(1, { action }), undefined, { 'delete-branch': false })
    approve()
    expect(screen.getByRole('dialog', { name: 'Approve this action?' })).toBeTruthy()
    expect(onDecide).not.toHaveBeenCalled()
  })

  it('sends directly once switched off, with the card and its tap still there', () => {
    const { onDecide } = renderCard(actionMessage(1, { action: job }), undefined, { 'add-job': false })
    expect(onDecide).not.toHaveBeenCalled()
    approve()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onDecide).toHaveBeenCalledWith('a1', 'approve')
  })
})

describe('Dismiss', () => {
  it('offers Dismiss from ⋯ on a waiting card, which decides nothing and shows the card as Dismissed', async () => {
    const { onDecide, rerender } = renderCard(actionMessage(1))
    openMore()
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Dismiss/ }))
    await waitFor(() => expect(onDecide).toHaveBeenCalledWith('a1', 'dismiss', undefined))
    rerender(actionMessage(1, { status: 'dismissed', result: '#12 was already merged' }))
    expect(pill()).toBe('Dismissed')
    expect(sub()).toBe('#12 was already merged')
  })
})

describe('useDismissStaleMerges', () => {
  afterEach(forgetStaleChecks)

  function Probe({ messages, onDecide }: { messages: ManagerMessage[]; onDecide: DecideAction }) {
    useDismissStaleMerges(messages, onDecide)
    return null
  }

  it('asks once per waiting merge card, only if its PR is no longer open, and swallows the 409', async () => {
    const onDecide = vi.fn<DecideAction>(async () => { throw new Error('this proposal is still current') })
    const messages = [
      actionMessage(1),
      actionMessage(2, { status: 'done' }),
      actionMessage(3, { action: job }),
    ]
    const { rerender } = render(<Probe messages={messages} onDecide={onDecide} />)
    rerender(<Probe messages={[...messages]} onDecide={onDecide} />)
    await waitFor(() => expect(onDecide).toHaveBeenCalledTimes(1))
    expect(onDecide).toHaveBeenCalledWith('a1', 'dismiss', { onlyIfStale: true })
  })

  it('asks once per waiting enable card too, so an outdated one closes without a watch check', async () => {
    const onDecide = vi.fn<DecideAction>(async () => ({ ok: true }))
    const messages = [actionMessage(1, { action: automation }), actionMessage(2, { action: automation, status: 'dismissed' })]
    const { rerender } = render(<Probe messages={messages} onDecide={onDecide} />)
    rerender(<Probe messages={[...messages]} onDecide={onDecide} />)
    await waitFor(() => expect(onDecide).toHaveBeenCalledTimes(1))
    expect(onDecide).toHaveBeenCalledWith('a1', 'dismiss', { onlyIfStale: true })
  })
})

describe('ActionCard when its PR merges while the chat is open', () => {
  afterEach(forgetStaleChecks)

  /** The chip's own poll, on a short server cadence; `state` is what GitHub says at each ask. */
  function stubRefStatus(state: () => string, number = 12) {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      if (!url.includes('/github/ref-status')) return new Promise(() => {})
      return Response.json({ available: true, prs: { [number]: state() }, issues: {}, conflicts: [], recheckAfterMs: 20 })
    }))
  }

  it('re-sends the onlyIfStale dismiss once, when the chip reports the PR merged', async () => {
    let state = 'ready'
    stubRefStatus(() => state)
    const { onDecide } = renderCard(actionMessage(1, { action: merge }))
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1))
    expect(onDecide).not.toHaveBeenCalled()
    state = 'merged'
    await waitFor(() => expect(onDecide).toHaveBeenCalledWith('a1', 'dismiss', { onlyIfStale: true }))
    const calls = vi.mocked(fetch).mock.calls.length
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(calls + 1))
    expect(onDecide).toHaveBeenCalledTimes(1)
  })

  it('asks for a closed PR too, and never for one still open', async () => {
    stubRefStatus(() => 'closed')
    const { onDecide } = renderCard(actionMessage(1, { action: merge }))
    await waitFor(() => expect(onDecide).toHaveBeenCalledWith('a1', 'dismiss', { onlyIfStale: true }))
    cleanup()
    // Another PR: the tab remembers what it learned about #12.
    stubRefStatus(() => 'checks-pending', 13)
    const open = renderCard(actionMessage(2, { action: { ...merge, number: 13 } }))
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(2))
    expect(open.onDecide).not.toHaveBeenCalled()
  })
})

describe('ActionCard tasks behind the PR', () => {
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    projectId: 'alpha', id, title: `Task ${id}`, status: 'review', archived: false, workflow: 'quick-task',
    createdAt: '2026-10-31T09:00:00Z', lastActivityAt: '2026-10-31T09:00:00Z', ...extra,
  })
  const creator = task('creator', { pullRequestUrl: 'https://github.com/o/alpha/pull/12' })

  function TaskPage() {
    const location = useLocation()
    return <p data-slot="task-page">{location.pathname} {JSON.stringify(location.state)}</p>
  }

  function renderWithRuns(runs: unknown[], status: 'pending' | 'done' | 'rejected' = 'pending') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    client.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: 'alpha', name: 'Meblohand', repoUrl: 'https://github.com/o/alpha' }], bootProject: 'alpha', projectsDir: '' })
    client.setQueryData(managerKeys.list, { managers: [{ id: 'm1' }] })
    client.setQueryData(workspaceQueryKeys.runsIndex, { runs })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/manager/m1']}>
          <Routes>
            <Route path="/manager/:id" element={<ActionCard origin={{ id: 'm1', name: 'Mira' }} message={actionMessage(1, { action: merge, status })} onDecide={vi.fn(async () => ({ ok: true }))} />} />
            <Route path="/p/:projectId/tasks/:runId" element={<TaskPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  const tasksRow = () => {
    if (!document.querySelector('[data-slot="merge-card-details-layer"]')) fireEvent.click(document.querySelector<HTMLElement>('[data-slot="merge-card-details"]')!)
    return document.querySelector<HTMLElement>('[data-slot="manager-action-tasks"]')
  }

  it('names the one task in Details, and opening it carries the manager along (#2220)', () => {
    renderWithRuns([creator])
    const row = tasksRow()!
    expect(screen.getByText('Task')).toBeTruthy()
    const chip = within(row).getByRole('link')
    expect(chip.textContent).toContain('Task creator')
    expect(chip.textContent).toContain('Meblohand')
    expect(chip.querySelector('[data-slot="status-dot"]')).toBeTruthy()
    fireEvent.click(chip)
    const page = document.querySelector('[data-slot="task-page"]')
    expect(page?.textContent).toContain('/p/alpha/tasks/creator')
    expect(page?.textContent).toContain('"manager":{"id":"m1","name":"Mira"}')
  })

  it('lists the creator first, then the rest, three at most and +N', () => {
    renderWithRuns([
      task('r1', { markerRefs: { pr: 12 }, createdAt: '2026-10-31T10:00:00Z' }),
      task('r2', { markerRefs: { pr: 12 }, createdAt: '2026-10-31T11:00:00Z' }),
      task('r3', { prNumber: 12 }),
      creator,
      task('r4', { prNumber: 12, projectId: 'zeta' }),
    ])
    const links = within(tasksRow()!).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('data-run'))).toEqual(['creator', 'r2', 'r1'])
    expect(screen.getByText('Tasks')).toBeTruthy()
    expect(document.querySelector('[data-slot="manager-action-tasks-more"]')?.textContent).toBe('+1 more task')
  })

  it('keeps the row once decided, merged or refused', () => {
    renderWithRuns([creator], 'done')
    expect(within(tasksRow()!).getByRole('link')).toBeTruthy()
    cleanup()
    renderWithRuns([creator], 'rejected')
    expect(within(tasksRow()!).getByRole('link')).toBeTruthy()
  })

  it('draws no row when no task carries the PR', () => {
    renderWithRuns([task('other', { prNumber: 99 })])
    expect(tasksRow()).toBeNull()
    expect(screen.queryByText(/^Tasks?$/)).toBeNull()
  })
})

describe('a refused merge decision', () => {
  // The 409 conflict and the 403 "computer unavailable" answer the click and show on the card: a toast, not a crash report.
  const reported = async (status: number, message: string) => {
    const seen: string[] = []
    const off = onDangerToast((text) => seen.push(text))
    renderCard(actionMessage(1), vi.fn(async () => { throw new ApiError(status, message) }))
    fireEvent.click(primary())
    await waitFor(() => expect(document.body.textContent).toContain(message))
    off()
    return seen
  }

  it.each([
    [409, 'Merge conflict: resolve the conflicts before merging.'],
    [403, 'Your computer is unavailable to merge this pull request.'],
  ])('does not report a %i refusal to telemetry', async (status, message) => {
    expect(await reported(status, message)).toEqual([])
  })

  it('still reports a server failure', async () => {
    expect(await reported(500, 'boom')).toEqual(['boom'])
  })
})
