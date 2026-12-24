import {
  REVIEW_COCKPIT_ERROR,
  REVIEW_DESKTOP_CALL_INVALID,
  REVIEW_DESKTOP_LINK_LOST,
  REVIEW_ORIGIN_REFUSED,
  REVIEW_ROUTE_MISSING,
  REVIEW_SERVER_UNREACHABLE,
  REVIEW_SESSION_UNAVAILABLE,
  REVIEW_SIGNED_OUT,
  type GoalReviewReceiptInput,
} from '@open-mercato/cezar-api-client'
import { ApiError } from './client'
import { FORGE_QUEUED, relayForgeOptions } from './queued-forge-actions'

type ReviewShell = {
  reviewReceipt?: (path: string, body: string) => Promise<{ status: number; body: string }>
}

// The shell's only error after it may have sent the request (review_approval.rs).
const NATIVE_SENT = 'The desktop cockpit did not answer'

export function desktopReviewReceiptOptions(input: GoalReviewReceiptInput) {
  if (input.operation === 'check' || input.operation === 'next') return undefined
  return desktopForgeOptions()
}

export function desktopForgeOptions() {
  const desktop = (window as Window & { __CEZ_DESKTOP__?: ReviewShell }).__CEZ_DESKTOP__
  const invoke = desktop?.reviewReceipt
  if (!invoke) return relayForgeOptions()

  const fetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const target = new URL(String(url), window.location.origin)
    if (target.origin !== window.location.origin || target.search || init?.method !== 'POST' || typeof init.body !== 'string') {
      throw new ApiError(403, REVIEW_DESKTOP_CALL_INVALID)
    }
    try {
      const { status, body } = await invoke(target.pathname, init.body)
      return new Response(body, { status, headers: { 'content-type': 'application/json' } })
    } catch (reason) {
      if (typeof reason === 'string' && reason.startsWith(NATIVE_SENT)) throw new ApiError(0, REVIEW_SERVER_UNREACHABLE)
      // Refused before it reached the cockpit (an unverified shell session or an IPC failure): this
      // is not the computer being away. The page is the cockpit's own origin on loopback, so ask it
      // directly; the server still decides, and a resent answer returns the saved receipt.
      return directFallback(target, init)
    }
  }
  return { fetch }
}

async function directFallback(target: URL, init: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await window.fetch(target, init)
  } catch {
    throw new ApiError(0, REVIEW_SERVER_UNREACHABLE)
  }
  if (response.status === 403) {
    const error = await response.clone().json().then((body: { error?: unknown }) => body.error, () => undefined)
    if (error === REVIEW_COCKPIT_ERROR) throw new ApiError(403, REVIEW_DESKTOP_LINK_LOST)
  }
  return response
}

export function reviewReceiptError(error: unknown) {
  if (error instanceof Error && error.message === FORGE_QUEUED) return FORGE_QUEUED
  if (!(error instanceof ApiError)) return 'The review card could not be updated. Open it again and check its status.'
  if ([REVIEW_DESKTOP_LINK_LOST, REVIEW_DESKTOP_CALL_INVALID, REVIEW_SESSION_UNAVAILABLE].includes(error.message)) return error.message
  if (error.status === 0 || error.status >= 500) return REVIEW_SERVER_UNREACHABLE
  if (error.status === 401) return REVIEW_SIGNED_OUT
  // A bare 404 has no `{ error }`: no route matched, which says nothing about the card itself.
  if (error.status === 404 && /^404\b/.test(error.message)) return REVIEW_ROUTE_MISSING
  if (error.status === 404) return 'This review card is no longer available. Open the latest card.'
  if (error.status === 400 || error.status === 413) return 'The cockpit could not read this selection. Open the latest card.'
  if (error.status === 403 && /^forbidden:/i.test(error.message)) return REVIEW_ORIGIN_REFUSED
  if (error.status === 403 && /^403\b/.test(error.message)) return REVIEW_SIGNED_OUT
  return error.message
}
