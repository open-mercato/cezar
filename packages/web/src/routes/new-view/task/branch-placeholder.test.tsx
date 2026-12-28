import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { GoalTask } from '../goal/goal-data'
import { BranchPlaceholder } from './branch-placeholder'

afterEach(cleanup)

const task = (extra: Partial<GoalTask> = {}): GoalTask => ({
  projectId: 'alpha', runId: 'r1', linkedAt: '2026-12-18T10:00:00.000Z', title: 'Tidy the sample parser', status: 'running', taskState: 'in_progress',
  workflow: 'quick-task', lastActivityAt: '2026-12-18T10:00:00.000Z', createdAt: '2026-12-18T10:00:00.000Z', branch: 'cez/abc12345', ...extra,
}) as GoalTask

describe('BranchPlaceholder (#2924 loading)', () => {
  it('names the branch from the goal summary: title, state, branch, the row menu and Close', () => {
    const onClose = vi.fn()
    render(<MemoryRouter><BranchPlaceholder branch={{ onClose, summary: task(), menu: <button type="button">Row menu</button> }} /></MemoryRouter>)
    expect(screen.getByText('Tidy the sample parser')).toBeTruthy()
    expect(document.querySelector('[data-slot="branch-placeholder-state"]')!.textContent).toBe('In progress')
    expect(document.querySelector('[data-slot="branch-placeholder-ref"]')!.textContent).toContain('cez/abc12345')
    expect(screen.getByRole('button', { name: 'Row menu' })).toBeTruthy()
    expect(document.querySelector('[data-slot="loading-state"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close the branch' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('shows the PR instead of the branch once the task has one', () => {
    render(<MemoryRouter><BranchPlaceholder branch={{ onClose: () => {}, summary: task({ prNumber: 42 }) }} /></MemoryRouter>)
    expect(document.querySelector('[data-slot="branch-placeholder-ref"]')).toBeNull()
    expect(document.body.textContent).toContain('42')
  })
})
