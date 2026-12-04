import type { GoalReviewReceiptInput } from '@open-mercato/cezar-api-client'
import { ApiError } from './client'

type ReviewShell = {
  reviewReceipt?: (path: string, body: string) => Promise<{ status: number; body: string }>
}

const SESSION_ERROR = 'This window could not verify the local cockpit. Restart the cockpit from the desktop app or use your signed-in address.'
const CONNECTION_ERROR = 'The cockpit did not answer. Check the card’s status before trying again.'

export function desktopReviewReceiptOptions(input: GoalReviewReceiptInput) {
  if (input.operation === 'check' || input.operation === 'next') return undefined
  const desktop = (window as Window & { __CEZ_DESKTOP__?: ReviewShell }).__CEZ_DESKTOP__
  const invoke = desktop?.reviewReceipt
  if (!invoke) return undefined

  const fetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const target = new URL(String(url), window.location.origin)
    if (target.origin !== window.location.origin || target.search || init?.method !== 'POST' || typeof init.body !== 'string') {
      throw new ApiError(403, SESSION_ERROR)
    }
    try {
      const { status, body } = await invoke(target.pathname, init.body)
      return new Response(body, { status, headers: { 'content-type': 'application/json' } })
    } catch (reason) {
      if (typeof reason === 'string' && reason.startsWith('The desktop cockpit did not answer')) {
        throw new ApiError(0, CONNECTION_ERROR)
      }
      throw new ApiError(403, SESSION_ERROR)
    }
  }
  return { fetch }
}

export function reviewReceiptError(error: unknown) {
  if (!(error instanceof ApiError)) return 'The review card could not be updated. Open it again and check its status.'
  if (error.status === 0 || error.status >= 500) return CONNECTION_ERROR
  if (error.status === 401) return 'Sign in to this cockpit and reopen the review card.'
  if (error.status === 404) return 'This review card is no longer available. Open the latest card.'
  if (error.status === 400 || error.status === 413) return 'The cockpit could not read this selection. Open the latest card.'
  if (error.status === 403 && (/^403\b/.test(error.message) || /^forbidden:/i.test(error.message))) {
    return 'This cockpit could not verify your session. Reopen the desktop app or sign in again.'
  }
  return error.message
}
