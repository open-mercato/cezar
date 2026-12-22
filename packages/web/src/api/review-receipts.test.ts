import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  REVIEW_COCKPIT_ERROR,
  REVIEW_DESKTOP_CALL_INVALID,
  REVIEW_DESKTOP_LINK_LOST,
  REVIEW_ORIGIN_REFUSED,
  REVIEW_ROUTE_MISSING,
  REVIEW_SERVER_UNREACHABLE,
  REVIEW_SIGNED_OUT,
  reviewRefusalStep,
} from '@open-mercato/cezar-api-client'
import { QueryClient } from '@tanstack/react-query'
import { ApiError, updateTaskReviewReceipt } from './client'
import { decideGoalCompletion, updateGoalReviewReceipt } from './goals'
import { updateManagerReviewReceipt } from './managers'
import { isReviewReceiptPath } from './queued-forge-actions'
import { desktopForgeOptions, reviewReceiptError } from './review-receipts'

const path = '/api/v1/workspace/managers/manager-1/review-receipts/message-1'
const body = JSON.stringify({ operation: 'submit', answer: 'Review: Post selected\nPost items: 1 · state: approve · body: skip' })
const post = { method: 'POST', body, headers: { 'content-type': 'application/json' } }

function desktop(reviewReceipt: (path: string, body: string) => Promise<{ status: number; body: string }>) {
  ;(window as unknown as { __CEZ_DESKTOP__?: unknown }).__CEZ_DESKTOP__ = { reviewReceipt: vi.fn(reviewReceipt) }
  const direct = vi.fn(async () => Response.json({ message: { id: 'message-1' } }))
  vi.stubGlobal('fetch', direct)
  return { fetch: desktopForgeOptions()!.fetch, direct }
}

afterEach(() => {
  delete (window as unknown as { __CEZ_DESKTOP__?: unknown }).__CEZ_DESKTOP__
  vi.unstubAllGlobals()
})

describe('the desktop review hop', () => {
  it('asks the cockpit directly when the shell refuses before sending, instead of calling the computer away', async () => {
    const { fetch, direct } = desktop(async () => { throw 'This review session could not be verified.' })
    const response = await fetch(path, post)
    expect(response.status).toBe(200)
    expect(direct).toHaveBeenCalledOnce()
    const [url, init] = direct.mock.calls[0] as unknown as [URL, RequestInit]
    expect(url.pathname).toBe(path)
    expect(init.body).toBe(body)
  })

  it('never resends itself after the shell may have delivered the request', async () => {
    const { fetch, direct } = desktop(async () => { throw 'The desktop cockpit did not answer. Check the card before trying again.' })
    await expect(fetch(path, post)).rejects.toMatchObject({ status: 0, message: REVIEW_SERVER_UNREACHABLE })
    expect(direct).not.toHaveBeenCalled()
  })

  it('names the lost desktop link when the cockpit also refuses the direct request', async () => {
    const { fetch, direct } = desktop(async () => { throw new Error('IPC failed') })
    direct.mockResolvedValueOnce(Response.json({ error: REVIEW_COCKPIT_ERROR }, { status: 403 }))
    await expect(fetch(path, post)).rejects.toMatchObject({ status: 403, message: REVIEW_DESKTOP_LINK_LOST })
  })

  it.each([
    ['another origin', 'https://elsewhere.invalid/api/v1/x', post],
    ['a query string', `${path}?again=1`, post],
    ['a non-POST', path, { method: 'GET' }],
  ])('refuses a malformed call (%s) without offering a Retry that fails the same way', async (_case, url, init) => {
    const { fetch, direct } = desktop(async () => ({ status: 200, body: '{}' }))
    const failure = await fetch(url, init).catch((error: unknown) => error)
    expect(failure).toMatchObject({ status: 403, message: REVIEW_DESKTOP_CALL_INVALID })
    expect(reviewReceiptError(failure)).toBe(REVIEW_DESKTOP_CALL_INVALID)
    expect(reviewRefusalStep(REVIEW_DESKTOP_CALL_INVALID)).toBeUndefined()
    expect(direct).not.toHaveBeenCalled()
  })

  it('reports an unreachable server when the direct request cannot connect', async () => {
    const { fetch, direct } = desktop(async () => { throw 'This review session could not be verified.' })
    direct.mockRejectedValueOnce(new TypeError('Load failed'))
    await expect(fetch(path, post)).rejects.toMatchObject({ status: 0, message: REVIEW_SERVER_UNREACHABLE })
  })
})

describe('reviewReceiptError', () => {
  it.each([
    [new ApiError(0, 'offline'), REVIEW_SERVER_UNREACHABLE],
    [new ApiError(502, 'Bad gateway'), REVIEW_SERVER_UNREACHABLE],
    [new ApiError(401, 'Unauthorized'), REVIEW_SIGNED_OUT],
    [new ApiError(403, 'forbidden: cross-origin request rejected (same-origin only)'), REVIEW_ORIGIN_REFUSED],
    [new ApiError(403, REVIEW_DESKTOP_LINK_LOST), REVIEW_DESKTOP_LINK_LOST],
    [new ApiError(404, '404 Not Found'), REVIEW_ROUTE_MISSING],
  ])('says what failed and offers Retry for %s', (error, message) => {
    expect(reviewReceiptError(error)).toBe(message)
    expect(reviewRefusalStep(message)).toBe('resend')
  })

  it('passes a specific server refusal through unchanged', () => {
    const refusal = 'The pull request moved past the reviewed commit. Redo the review on the new head.'
    expect(reviewReceiptError(new ApiError(409, refusal))).toBe(refusal)
  })
})

describe('the card id in the publish URL', () => {
  // A card made from a task's question carries its task reference in the id: slashes and colons.
  const cardId = 'task-report:project-a/run-1:task-needs-you:project-a:run-1:2026-01-01T00:00:00.000Z'
  const input = { operation: 'submit', answer: 'Review: Post selected\nPost items: 1 · state: approve · body: skip' } as const
  const reached = () => {
    const sent = vi.fn(async (_url: RequestInfo | URL) => Response.json({ message: { id: cardId } }))
    vi.stubGlobal('fetch', sent)
    return () => new URL(String(sent.mock.calls[0]![0]), window.location.origin).pathname
  }
  const lastSegment = (pathname: string) => decodeURIComponent(pathname.split('/').at(-1)!)

  it('keeps a goal card id with slashes in one path segment', async () => {
    const path = reached()
    await updateGoalReviewReceipt(new QueryClient(), 'manager-1', 'goal-1', cardId, input).catch(() => undefined)
    expect(path()).toMatch(/^\/api\/v1\/workspace\/managers\/manager-1\/goals\/goal-1\/review-receipts\/[^/]+$/)
    expect(lastSegment(path())).toBe(cardId)
  })

  it('keeps a workspace card id with slashes in one path segment', async () => {
    const path = reached()
    await updateManagerReviewReceipt(new QueryClient(), 'manager-1', cardId, input).catch(() => undefined)
    expect(path()).toMatch(/^\/api\/v1\/workspace\/managers\/manager-1\/review-receipts\/[^/]+$/)
    expect(lastSegment(path())).toBe(cardId)
  })

  it('keeps a task question id with reserved characters in one path segment', async () => {
    const path = reached()
    await updateTaskReviewReceipt('run-1', 'ask/1:a', input, 'project-a').catch(() => undefined)
    expect(path()).toMatch(/^\/api\/v1\/p\/project-a\/runs\/run-1\/review-receipts\/[^/]+$/)
    expect(lastSegment(path())).toBe('ask/1:a')
  })
})

describe('the queued-publish path allowlist', () => {
  const base = '/api/v1/workspace/managers/manager-1/goals/goal-1/review-receipts/'

  it.each([
    'card-1',
    'task-report%3Aproject-a%2Frun-1%3Aasked',
    'task-report%3aproject-a%2frun-1',
  ])('accepts %s, as the desktop shell does', (id) => {
    expect(isReviewReceiptPath(`${base}${id}`)).toBe(true)
  })

  it.each(['%2e%2e', '%2E', 'card%25', '%252e', 'card%2', 'card%zz', '.', '..', 'a/b', 'card?x=1'])(
    'refuses %s, as the desktop shell does', (id) => {
      expect(isReviewReceiptPath(`${base}${id}`)).toBe(false)
    },
  )
})

describe('the goal completion decision URL', () => {
  it('keeps an action id with reserved characters in one path segment', async () => {
    const sent = vi.fn(async (_url: RequestInfo | URL) => Response.json({ ok: true }))
    vi.stubGlobal('fetch', sent)
    await decideGoalCompletion('manager-1', 'goal-1', 'action/1:a', { decision: 'reject' }).catch(() => undefined)
    const path = new URL(String(sent.mock.calls[0]![0]), window.location.origin).pathname
    expect(path).toMatch(/^\/api\/v1\/workspace\/managers\/manager-1\/goals\/goal-1\/completion-proposals\/[^/]+\/decision$/)
    expect(decodeURIComponent(path.split('/').at(-2)!)).toBe('action/1:a')
  })
})
