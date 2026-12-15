import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ shell: true, name: 'Studio Mac' as string | undefined, opened: [] as string[] }))
vi.mock('@/lib/phone-app', () => ({
  isCezarShell: () => state.shell,
  shellRequest: { open: (url: string) => { state.opened.push(url) } },
}))
vi.mock('@/api/queries', () => ({ useWorkspaceConfig: () => ({ data: state.name ? { computerName: state.name } : {} }) }))

import { PhoneServerSwitcher } from './phone-servers'

afterEach(() => {
  cleanup()
  state.shell = true
  state.name = 'Studio Mac'
  state.opened = []
})

describe('PhoneServerSwitcher (item-dfdb84)', () => {
  it('names the current server and opens the native list to switch or to connect a new one', () => {
    render(<PhoneServerSwitcher />)
    const current = screen.getByRole('button', { name: 'Switch server: Studio Mac' })
    expect(current.textContent).toContain('Studio Mac')
    fireEvent.click(current)
    fireEvent.click(screen.getByRole('button', { name: 'Connect a new server' }))
    expect(state.opened).toEqual(['cezar://servers', 'cezar://servers'])
  })

  it('reads "This server" before the name is known', () => {
    state.name = undefined
    render(<PhoneServerSwitcher />)
    expect(screen.getByRole('button', { name: 'Switch server' }).textContent).toContain('This server')
  })

  it('renders nothing outside the CezarBot shell', () => {
    state.shell = false
    const { container } = render(<PhoneServerSwitcher />)
    expect(container.innerHTML).toBe('')
  })
})
