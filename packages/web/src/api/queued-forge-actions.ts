import { reviewPublishChoice } from '@open-mercato/cezar-api-client'
import { isCezarShell } from '@/lib/phone-app'

const storageKey = 'cezar.queuedForgeActions'
const notDelivered = 'x-cezar-forge-not-delivered'
const expiresAfter = 15 * 60_000
export const FORGE_QUEUED = 'Queued, posts when your Mac is online'
const uncertain = 'Your computer may have received this action. Check its status before trying again.'

type Pending = { body: string; path: string; at: number; dispatching?: true }

// A card id is percent-encoded: a task question's id carries `/` and `:`. Like the shell's allowlist
// (review_approval.rs), an escape that decodes to `.` or `%` is refused.
const reviewPath = /^\/api\/v1\/(?:workspace\/managers\/[\w.-]+\/(?:goals\/[\w.-]+\/)?|(?:p\/[\w.-]+\/)?runs\/[\w.-]+\/)review-receipts\/(?!\.\.?$)(?:[\w.-]|%(?!2[eE]|25)[0-9A-Fa-f]{2})+$/

export const isReviewReceiptPath = (path: string) => reviewPath.test(path)
const managerDecisionPath = /^\/api\/v1\/workspace\/managers\/[\w.-]+\/actions\/[\w.-]+\/decision$/

function eligible() {
  return typeof window !== 'undefined' && isCezarShell()
    && location.hostname === '127.0.0.1' && !!navigator.locks
}

function approvable(path: string, body: string): boolean {
  try {
    const input = JSON.parse(body)
    if (reviewPath.test(path)) {
      const selected = typeof input.answer === 'string' ? reviewPublishChoice(input.answer) : undefined
      return input.operation === 'submit' && !!selected && selected.action !== 'discard' && !!input.preview?.reviewHeadSha
    }
    if (managerDecisionPath.test(path)) {
      return input.decision === 'approve' && !!input.mergeMethod && !!input.mergePrUrl && /^[0-9a-f]{40}$/i.test(input.mergeHeadSha ?? '')
    }
    return /^\/api\/v1\/(?:p\/[\w.-]+\/)?github\/prs\/\d+\/merge$/.test(path)
      && !!input.url && /^[0-9a-f]{40}$/i.test(input.expectedHeadSha ?? '')
  } catch {
    return false
  }
}

function revokes(path: string, body: string) {
  try {
    const input = JSON.parse(body)
    if (reviewPath.test(path)) return input.operation === 'submit' && typeof input.answer === 'string'
      && reviewPublishChoice(input.answer)?.action === 'discard'
    return managerDecisionPath.test(path) && !input.onlyIfStale && ['reject', 'dismiss'].includes(input.decision)
  } catch {
    return false
  }
}

function pending(): Pending[] {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(entries) ? entries.filter((entry): entry is Pending => entry != null && typeof entry.path === 'string'
      && typeof entry.body === 'string' && typeof entry.at === 'number' && approvable(entry.path, entry.body)) : []
  } catch {
    return []
  }
}

function save(entries: Pending[]) {
  if (entries.length) localStorage.setItem(storageKey, JSON.stringify(entries))
  else localStorage.removeItem(storageKey)
}

function undispatched(response: Response) {
  // Only the native loopback listener may issue this marker, before opening a
  // tunnel stream. A lost stream after OPEN is an uncertain write.
  return response.status === 502 && response.headers.get(notDelivered) === '1'
}

const isExpired = (entry: Pending) => Date.now() - entry.at > expiresAfter || entry.at > Date.now()
let wake: (() => void) | undefined

export function relayForgeOptions() {
  if (!eligible()) return undefined
  return {
    fetch: async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const target = new URL(String(url), location.origin)
      const body = init?.body
      if (target.origin !== location.origin || target.search || typeof body !== 'string' || init?.method !== 'POST') return fetch(url, init)
      const approve = approvable(target.pathname, body)
      const revoke = revokes(target.pathname, body)
      if (!approve && !revoke) return fetch(url, init)
      return navigator.locks.request(storageKey, async () => {
        const entries = pending().filter((entry) => !isExpired(entry))
        const existing = entries.find((entry) => entry.path === target.pathname)
        if (existing?.dispatching) throw new Error(uncertain)
        if (existing && revoke) save(entries.filter((entry) => entry !== existing))
        else if (existing) throw new Error(FORGE_QUEUED)
        const response = await fetch(url, init)
        if (!undispatched(response)) return response
        if (revoke && existing) throw new Error('Queued action canceled.')
        if (!approve) return response
        if (entries.length >= 20 || body.length > 256_000) return response
        // The proxy port belongs to one bound server. The shell clears its
        // webview origin when that connection is removed or the port is taken.
        save([...entries, { path: target.pathname, body, at: Date.now() }])
        wake?.()
        throw new Error(FORGE_QUEUED)
      })
    },
  }
}

export function resumeQueuedForgeActions(onResult: (message?: string) => void): (() => void) | undefined {
  if (!eligible()) return
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let checking = false
  const schedule = (delay: number) => {
    clearTimeout(timer)
    if (!stopped && !checking && !document.hidden) timer = setTimeout(() => void drain(), delay)
  }
  const activate = () => schedule(0)
  async function drain() {
    if (checking || stopped) return
    checking = true
    let remaining = false
    try {
      remaining = await navigator.locks.request(storageKey, async () => {
        let entries = pending()
        const expired = entries.filter(isExpired)
        if (expired.length) {
          entries = entries.filter((entry) => !isExpired(entry))
          save(entries)
          onResult('A queued action expired. Review it again before sending.')
        }
        if (!entries.some((entry) => !entry.dispatching)) return false
        const health = await fetch('/api/v1/health', { cache: 'no-store', signal: AbortSignal.timeout(12_000) }).catch(() => undefined)
        if (!health?.ok) return true
        for (const entry of entries.filter((item) => !item.dispatching)) {
          if (stopped || isExpired(entry)) break
          entry.dispatching = true
          save(entries)
          const response = await fetch(entry.path, {
            method: 'POST', redirect: 'error', body: entry.body, signal: AbortSignal.timeout(30_000),
            headers: { 'content-type': 'application/json', 'x-cezar-forge-queued-at': String(entry.at) },
          }).catch(() => undefined)
          if (!response || (response.status >= 500 && !undispatched(response))) {
            onResult(uncertain)
            continue
          }
          if (undispatched(response)) {
            delete entry.dispatching
            save(entries)
            return true
          }
          entries = entries.filter((item) => item.path !== entry.path)
          save(entries)
          const reason = response.ok ? undefined : await response.json().then((data) => typeof data.error === 'string' ? data.error : undefined).catch(() => undefined)
          onResult(response.ok ? undefined : reason ?? 'Your computer could not complete the queued action.')
        }
        return entries.some((entry) => !entry.dispatching)
      })
    } catch {
      // Private browsing or a full storage partition can deny durable writes.
      // A claim that was already persisted stays fenced.
      onResult('This device could not update the queued action. Check its status before trying again.')
    } finally {
      checking = false
      if (remaining) schedule(10_000)
    }
  }
  wake = activate
  document.addEventListener('visibilitychange', activate)
  if (pending().some((entry) => !entry.dispatching && !isExpired(entry))) onResult(FORGE_QUEUED)
  activate()
  return () => {
    stopped = true
    clearTimeout(timer)
    if (wake === activate) wake = undefined
    document.removeEventListener('visibilitychange', activate)
  }
}
