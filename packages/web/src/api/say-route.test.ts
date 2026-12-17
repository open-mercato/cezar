import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SayRouteResponse } from '@open-mercato/cezar-api-client'

import { routeSay } from './say-route'

const answer: SayRouteResponse = {
  target: { workspaceId: 'shop', workspaceName: 'Storefront', goalId: 'checkout', goalTitle: 'Ship checkout', paused: false },
  sure: false,
  alternative: { workspaceId: 'notes', workspaceName: 'Notes', paused: true },
  reason: 'as a message · best guess: matches “checkout”',
}

describe('routeSay', () => {
  afterEach(() => vi.unstubAllGlobals())

  const stub = (status = 200, body: unknown = answer) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const sent = (fetch: ReturnType<typeof stub>) => {
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    return { url: String(url), method: init.method, body: JSON.parse(String(init.body)) as unknown }
  }

  it('posts the text with the workspace in view and returns the answer', async () => {
    const fetch = stub()
    await expect(routeSay('fix the coupon field', 'shop')).resolves.toEqual(answer)
    expect(sent(fetch)).toEqual({ url: expect.stringMatching(/\/api\/v1\/workspace\/say\/route$/), method: 'POST', body: { text: 'fix the coupon field', currentWorkspaceId: 'shop' } })
  })

  it('omits an absent workspace and surfaces a refusal', async () => {
    const fetch = stub(200, { target: null, sure: true, alternative: null, reason: 'a new workspace for the repository cezar runs in' })
    await expect(routeSay('hello')).resolves.toEqual({ target: null, sure: true, alternative: null, reason: 'a new workspace for the repository cezar runs in' })
    expect(sent(fetch).body).toEqual({ text: 'hello' })
    stub(409, { error: 'managers are off' })
    await expect(routeSay('hello')).rejects.toThrow()
  })
})
