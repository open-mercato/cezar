import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { GitlabSignIn } from './gitlab-sign-in'

const mocks = vi.hoisted(() => ({ start: vi.fn(), get: vi.fn(), cancel: vi.fn() }))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  startCodeHostLogin: mocks.start,
  getCodeHostLogin: mocks.get,
  cancelCodeHostLogin: mocks.cancel,
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const HOST = 'gitlab.example.com'

function renderSignIn(onDone = vi.fn()) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <GitlabSignIn host={HOST} onDone={onDone} onAgain={() => {}} />
    </QueryClientProvider>,
  )
  return onDone
}

describe('GitlabSignIn', () => {
  it('shows the one-time code, then finishes once the polled sign-in is done', async () => {
    mocks.start.mockResolvedValue({ status: 'pending', host: HOST, code: 'ABCD-1234', url: `https://${HOST}/oauth/device` })
    mocks.get.mockResolvedValue({ status: 'done', host: HOST, login: 'ada' })
    const onDone = renderSignIn()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with glab' }))
    expect(await screen.findByText('ABCD-1234')).toBeTruthy()
    expect(mocks.start).toHaveBeenCalledWith({ host: HOST })
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1), { timeout: 4_000 })
  })

  it('ignores another server’s sign-in while polling', async () => {
    mocks.start.mockResolvedValue({ status: 'pending', host: HOST, code: 'ABCD-1234', url: `https://${HOST}/oauth/device` })
    mocks.get.mockResolvedValue({ status: 'done', host: 'other.example.com' })
    const onDone = renderSignIn()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with glab' }))
    await waitFor(() => expect(mocks.get).toHaveBeenCalled())
    expect(screen.getByText('ABCD-1234')).toBeTruthy()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('falls back to a pasted token when the server has no codes, and shows why one was refused', async () => {
    mocks.start
      .mockResolvedValueOnce({ status: 'token', host: HOST, url: `https://${HOST}/-/user_settings/personal_access_tokens` })
      .mockResolvedValueOnce({ status: 'token', host: HOST, url: `https://${HOST}/-/user_settings/personal_access_tokens`, error: 'It needs the read_api scope.' })
    renderSignIn()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with glab' }))
    const input = await screen.findByLabelText('GitLab token')
    fireEvent.change(input, { target: { value: '  glpat-secret-token  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect((await screen.findByRole('alert')).textContent).toContain('read_api')
    expect(mocks.start).toHaveBeenLastCalledWith({ host: HOST, token: 'glpat-secret-token' })
    expect((screen.getByLabelText('GitLab token') as HTMLInputElement).value).toBe('')
  })

  it('offers a retry after a failed sign-in', async () => {
    mocks.start.mockResolvedValue({ status: 'failed', host: HOST, error: 'glab isn’t installed' })
    renderSignIn()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with glab' }))
    expect((await screen.findByRole('alert')).textContent).toBe('glab isn’t installed')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })
})
