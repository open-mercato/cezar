import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, RunNowUnavailableError, runManagerJobNow } from './client'

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => vi.stubGlobal('fetch', fetchMock))
afterEach(() => { fetchMock.mockReset(); vi.unstubAllGlobals() })

const answer = (body: string, status: number) => fetchMock.mockResolvedValue(new Response(body, { status, headers: { 'content-type': 'application/json' } }))

describe('runManagerJobNow (c04ccfd0 route)', () => {
  it('posts to the job’s run route and answers { ok: true }', async () => {
    answer('{"ok":true}', 200)
    await expect(runManagerJobNow('m 1', 'j1')).resolves.toEqual({ ok: true })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(String(url)).toBe('/api/v1/workspace/managers/m%201/jobs/j1/run')
    expect(init?.method).toBe('POST')
  })

  it('reads a bare 404 as a server without the route', async () => {
    fetchMock.mockResolvedValue(new Response('404 Not Found', { status: 404 }))
    await expect(runManagerJobNow('m1', 'j1')).rejects.toBeInstanceOf(RunNowUnavailableError)
  })

  it('keeps an unknown job and a 409 as the server’s own words', async () => {
    answer('{"error":"unknown job"}', 404)
    const unknown = await runManagerJobNow('m1', 'j1').catch((error: unknown) => error)
    expect(unknown).not.toBeInstanceOf(RunNowUnavailableError)
    expect(unknown).toMatchObject({ status: 404, message: 'unknown job' })
    answer('{"error":"a watch turn is running"}', 409)
    await expect(runManagerJobNow('m1', 'j1')).rejects.toMatchObject({ status: 409, message: 'a watch turn is running' })
  })

  it('refuses a 200 that is not { ok: true }', async () => {
    answer('{"queued":1}', 200)
    await expect(runManagerJobNow('m1', 'j1')).rejects.toBeInstanceOf(ApiError)
  })
})
