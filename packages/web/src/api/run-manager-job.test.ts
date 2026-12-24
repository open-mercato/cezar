import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, runManagerJobNow } from './client'

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => vi.stubGlobal('fetch', fetchMock))
afterEach(() => { fetchMock.mockReset(); vi.unstubAllGlobals() })

const answer = (body: string, status: number) => fetchMock.mockResolvedValue(new Response(body, { status, headers: { 'content-type': 'application/json' } }))

describe('runManagerJobNow', () => {
  it('posts to the job’s run route and answers { ok: true, queued }', async () => {
    answer('{"ok":true,"queued":false}', 200)
    await expect(runManagerJobNow('m 1', 'j1')).resolves.toEqual({ ok: true, queued: false })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(String(url)).toBe('/api/v1/workspace/managers/m%201/jobs/j1/run')
    expect(init?.method).toBe('POST')
  })

  it('keeps an unknown job and a 409 as the server’s own words', async () => {
    answer('{"error":"job not found"}', 404)
    await expect(runManagerJobNow('m1', 'j1')).rejects.toMatchObject({ status: 404, message: 'job not found' })
    answer('{"error":"this job is already running"}', 409)
    await expect(runManagerJobNow('m1', 'j1')).rejects.toMatchObject({ status: 409, message: 'this job is already running' })
  })

  it('refuses a 200 that is not { ok: true }', async () => {
    answer('{"queued":1}', 200)
    await expect(runManagerJobNow('m1', 'j1')).rejects.toBeInstanceOf(ApiError)
  })
})
