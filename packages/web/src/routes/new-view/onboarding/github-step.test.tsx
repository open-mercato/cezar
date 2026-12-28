import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GithubStep } from './github-step'

type SignIn = {
  state?: { status: 'pending'; url: string; code: string } | { status: 'failed'; error: string } | { status: 'done'; login?: string }
  start: { error: (Error & { status?: number }) | null; isPending: boolean; mutate: () => void }
  cancel: { mutate: () => void }
}

const api = vi.hoisted(() => ({
  owners: { isPending: false, isFetching: false, data: { available: false } } as { isPending: boolean; isFetching: boolean; data?: { available: boolean; owners?: Array<{ login: string }> } },
  refetch: vi.fn(),
  signIn: undefined as unknown as SignIn,
  startMutate: vi.fn(),
  cancelMutate: vi.fn(),
}))

vi.mock('@/api/queries', () => ({ useGithubOwners: () => ({ ...api.owners, refetch: api.refetch }) }))
vi.mock('@/components/first-run', () => ({
  useGithubSignIn: () => api.signIn,
  signInErrorMissing: (error: Error & { status?: number }) => error.status === 503,
}))
vi.mock('@/components/ui/toaster', () => ({ toast: vi.fn() }))

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`) as HTMLButtonElement | null

beforeEach(() => {
  api.owners = { isPending: false, isFetching: false, data: { available: false } }
  api.signIn = { start: { error: null, isPending: false, mutate: api.startMutate }, cancel: { mutate: api.cancelMutate } }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('GithubStep', () => {
  it('gates Next on a signed-in GitHub CLI and lets the user skip', () => {
    const onNext = vi.fn()
    render(<GithubStep onNext={onNext} />)
    expect(slot('gh-next')!.disabled).toBe(true)
    fireEvent.click(slot('gh-skip')!)
    expect(onNext).toHaveBeenCalledTimes(1)
  })

  it('names the signed-in account, enables Next and hides Skip', () => {
    api.owners = { isPending: false, isFetching: false, data: { available: true, owners: [{ login: 'octo' }] } }
    const onNext = vi.fn()
    render(<GithubStep onNext={onNext} />)
    expect(screen.getByText('Signed in as octo')).toBeTruthy()
    expect(slot('gh-skip')).toBeNull()
    fireEvent.click(slot('gh-next')!)
    expect(onNext).toHaveBeenCalledTimes(1)
  })

  it('says how to install gh when the CLI is missing, and Try again restarts', () => {
    api.signIn.start.error = Object.assign(new Error('gh not found'), { status: 503 })
    render(<GithubStep onNext={vi.fn()} />)
    fireEvent.click(slot('gh-signin')!)
    expect(screen.getByText(/The GitHub CLI is not installed/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Install it' }).getAttribute('href')).toBe('https://cli.github.com')
    fireEvent.click(slot('gh-retry')!)
    expect(api.startMutate).toHaveBeenCalledTimes(1)
  })

  it('shows a start error that is not a missing CLI', () => {
    api.signIn.start.error = new Error('Network down.')
    render(<GithubStep onNext={vi.fn()} />)
    fireEvent.click(slot('gh-signin')!)
    expect(screen.getByRole('alert').textContent).toContain('Network down. Nothing changed.')
  })

  it('shows a failed sign-in with Try again, and Cancel stops the flow', () => {
    api.signIn.state = { status: 'failed', error: 'The code expired.' }
    render(<GithubStep onNext={vi.fn()} />)
    fireEvent.click(slot('gh-signin')!)
    expect(screen.getByRole('alert').textContent).toContain('The code expired. Nothing changed.')
    expect(slot('gh-retry')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.cancelMutate).toHaveBeenCalledTimes(1)
    expect(slot('gh-flow')).toBeNull()
    expect(slot('gh-signin')).toBeTruthy()
  })

  it('shows the one-time code while GitHub is pending', () => {
    api.signIn.state = { status: 'pending', url: 'https://github.com/login/device', code: 'ABCD-1234' }
    render(<GithubStep onNext={vi.fn()} />)
    fireEvent.click(slot('gh-signin')!)
    expect(screen.getByTestId('github-login-code').textContent).toBe('ABCD-1234')
    expect(screen.getByRole('link', { name: 'Open GitHub again' }).getAttribute('href')).toBe('https://github.com/login/device')
  })
})
