import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import type { ShellGoal } from './goals-source'
import { GoalRow, SubRow } from './new-view-sidebar'
import { SUB_ROW_SIZE } from './sidebar-density'

afterEach(cleanup)

const goal: ShellGoal = { id: 'g1', title: 'Ship the widget', kind: 'one-off', done: false, attentionReason: null, unread: false }

describe('sidebar goal rows', () => {
  it('makes the whole goal row one link that holds the icon', () => {
    const { container } = render(<MemoryRouter><GoalRow goal={goal} workspaceId="w1" to="/goal" current={false} dense={false} /></MemoryRouter>)
    const link = container.querySelector<HTMLAnchorElement>('a[data-slot="new-view-goal"]')!
    expect(link).not.toBeNull()
    expect(link.querySelector('svg')).not.toBeNull()
    expect(link.textContent).toContain('Ship the widget')
    expect(link.className).toContain(SUB_ROW_SIZE.roomy.row)
    expect(container.querySelectorAll('a')).toHaveLength(1)
  })

  it('keeps Done and Routines rows one link with the icon inside, dense or not', () => {
    const { container } = render(
      <MemoryRouter><SubRow to="/done" current={false} icon={<svg data-testid="icon" />} label="Done" count={2} dense /></MemoryRouter>,
    )
    const link = container.querySelector<HTMLAnchorElement>('a[data-slot="new-view-subrow"]')!
    expect(link.querySelector('[data-testid="icon"]')).not.toBeNull()
    expect(link.className).toContain(SUB_ROW_SIZE.dense.row)
  })
})
