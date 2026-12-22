import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { OPEN_COMMAND_PALETTE_EVENT } from '@/components/command-palette'

import { PhoneWorkspaceMenu, PhoneWorkspacesContext } from './phone-workspace-chrome'

afterEach(cleanup)

const ctx = { active: undefined, all: [] }

describe('phone header search', () => {
  it('shows a Search button beside More that opens the command palette', () => {
    const opened = vi.fn()
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, opened)
    render(<MemoryRouter><PhoneWorkspacesContext.Provider value={ctx}><PhoneWorkspaceMenu /></PhoneWorkspacesContext.Provider></MemoryRouter>)
    expect(screen.getByLabelText('More')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Search'))
    expect(opened).toHaveBeenCalledTimes(1)
    window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, opened)
  })

  it('renders nothing outside a workspaces scope', () => {
    render(<MemoryRouter><PhoneWorkspaceMenu /></MemoryRouter>)
    expect(screen.queryByLabelText('Search')).toBeNull()
  })
})
