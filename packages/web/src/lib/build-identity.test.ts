import { afterEach, describe, expect, it, vi } from 'vitest'

import { setApiBaseUrl } from '@open-mercato/cezar-api-client'

import { buildReloadWarning, buildSkew, diskBuildFromHeaders, judgeBuildSkew, noteHealthBuild, noteServerBuild, reloadUpdatedPage, resetBuildIdentityForTest, subscribeBuildSkew } from '@/lib/build-identity'

const shell = (id: string | null) =>
  new Response(`<!doctype html><head>${id ? `<meta name="cezar-build" content="${id}">` : ''}</head>`, { status: 200 })

function stubDisk(id: string | null) {
  const fetchMock = vi.fn(async () => shell(id))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('judgeBuildSkew (item-c8c69a)', () => {
  const judge = (page: string, server: string, web: string | null, srv: 'same' | 'changed' | null) =>
    judgeBuildSkew({ page, server, disk: { web, server: srv } })

  it.each([
    ['same builds everywhere', judge('w1', 'w1', 'w1', 'same'), null],
    ['web rebuilt in place', judge('w1', 'w1', 'w2', 'same'), 'page'],
    ['server rebuilt in place', judge('w1', 'w1', 'w1', 'changed'), 'server'],
    ['both rebuilt: the server wins', judge('w1', 'w1', 'w2', 'changed'), 'server'],
    ['refreshed after a web-only rebuild: the unchanged server needs no restart', judge('w2', 'w1', 'w2', 'same'), null],
    ['an unstamped server older than this page still asks for a restart', judge('w2', 'w1', 'w2', null), 'server'],
    ['a server without disk headers falls back to reading the shell', judge('w2', 'w1', null, null), 'probe'],
  ])('%s', (_name, verdict, expected) => {
    expect(verdict).toBe(expected)
  })

  it('reads the headers, ignoring an unknown server value', () => {
    expect(diskBuildFromHeaders(new Headers({ 'x-cezar-disk-build': 'w2', 'x-cezar-server-disk': 'changed' }))).toEqual({ web: 'w2', server: 'changed' })
    expect(diskBuildFromHeaders(new Headers({ 'x-cezar-server-disk': 'bogus' }))).toEqual({ web: null, server: null })
    expect(diskBuildFromHeaders(undefined)).toEqual({ web: null, server: null })
  })

  it('raises and clears the bar from headers alone, with no request', async () => {
    const fetchMock = stubDisk('w2')
    resetBuildIdentityForTest('w1')
    noteServerBuild('w1', { web: 'w2', server: 'same' })
    expect(buildSkew()).toBe('page')
    noteServerBuild('w1', { web: 'w2', server: 'changed' })
    expect(buildSkew()).toBe('server')
    noteServerBuild(null, { web: null, server: null }) // a response without headers keeps the verdict
    expect(buildSkew()).toBe('server')
    await settled()
    expect(fetchMock).not.toHaveBeenCalled()
    resetBuildIdentityForTest(null)
  })

  it('judges the health push the same way', () => {
    resetBuildIdentityForTest('w1')
    noteHealthBuild(undefined)
    expect(buildSkew()).toBeNull()
    noteHealthBuild({ web: 'w1', diskWeb: 'w2', server: 'same' })
    expect(buildSkew()).toBe('page')
    resetBuildIdentityForTest(null)
  })
})

describe('build skew between the cockpit and its server', () => {
  afterEach(() => {
    setApiBaseUrl('')
    resetBuildIdentityForTest(null)
    vi.unstubAllGlobals()
    sessionStorage.clear()
    vi.useRealTimers()
  })

  it('stays silent without a page build (dev server, tests) or a server header', async () => {
    const fetchMock = stubDisk('new')
    noteServerBuild('old')
    resetBuildIdentityForTest('new')
    noteServerBuild(null)
    await settled()
    expect(buildSkew()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('makes no request while the builds agree', async () => {
    const fetchMock = stubDisk('b1')
    resetBuildIdentityForTest('b1')
    for (let i = 0; i < 5; i++) noteServerBuild('b1')
    await settled()
    expect(buildSkew()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('asks for a restart when the disk holds this page but the server booted older', async () => {
    const fetchMock = stubDisk('new')
    resetBuildIdentityForTest('new')
    const seen = vi.fn()
    const unsubscribe = subscribeBuildSkew(seen)
    for (let i = 0; i < 5; i++) noteServerBuild('old')
    await settled()
    expect(buildSkew()).toBe('server')
    expect(seen).toHaveBeenCalledTimes(1)
    // One probe per server build, however many responses carry it.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/', expect.objectContaining({ cache: 'no-store' }))

    // The restart lands: the new server's header matches, and the banner goes.
    noteServerBuild('new')
    expect(buildSkew()).toBeNull()
    unsubscribe()
  })

  it('asks for a reload when the server and disk moved on past this page', async () => {
    stubDisk('new')
    resetBuildIdentityForTest('old')
    noteServerBuild('new')
    await settled()
    expect(buildSkew()).toBe('page')
  })

  it('falls back to a reload when the shell cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    resetBuildIdentityForTest('old')
    noteServerBuild('new')
    await settled()
    expect(buildSkew()).toBe('page')
  })
  it('stays silent when the bundle is served apart from its service (cez-api-base)', async () => {
    const fetchMock = stubDisk('page-build')
    setApiBaseUrl('https://cezar.example.com')
    resetBuildIdentityForTest('page-build')
    noteServerBuild('server-build')
    await settled()
    expect(buildSkew()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads the shell under a same-origin path prefix', async () => {
    const fetchMock = stubDisk('new')
    setApiBaseUrl('/cezar')
    resetBuildIdentityForTest('new')
    noteServerBuild('old')
    await settled()
    expect(buildSkew()).toBe('server')
    expect(fetchMock).toHaveBeenCalledWith('/cezar/', expect.objectContaining({ cache: 'no-store' }))
  })

  it('checks the current shell through the relay before reloading, preserving credentials and prefixes', async () => {
    const fetchMock = stubDisk('new')
    const reload = vi.fn()
    resetBuildIdentityForTest('old')
    setApiBaseUrl('/cezar')
    await reloadUpdatedPage(reload)
    expect(fetchMock).toHaveBeenCalledWith('/cezar/', expect.objectContaining({ cache: 'no-store', credentials: 'include', signal: expect.any(AbortSignal) }))
    expect(reload).toHaveBeenCalledOnce()
    expect(buildReloadWarning()).toContain('previous reload returned this old page')
    resetBuildIdentityForTest('new')
    expect(buildReloadWarning()).toBeNull()
  })

  it.each([null, 'old'])('keeps the page when the shell is missing or still old (%s)', async (id) => {
    stubDisk(id)
    resetBuildIdentityForTest('old')
    const reload = vi.fn()
    await expect(reloadUpdatedPage(reload)).rejects.toThrow('not ready')
    expect(reload).not.toHaveBeenCalled()
  })

  it('keeps the page when the paired computer is offline, then retries on the same origin', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(shell('new'))
    vi.stubGlobal('fetch', fetchMock)
    resetBuildIdentityForTest('old')
    const reload = vi.fn()
    await expect(reloadUpdatedPage(reload)).rejects.toThrow('offline')
    expect(reload).not.toHaveBeenCalled()
    await reloadUpdatedPage(reload)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('bounds a hung relay request', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })))
    resetBuildIdentityForTest('old')
    const reload = vi.fn()
    const result = expect(reloadUpdatedPage(reload)).rejects.toThrow('Aborted')
    await vi.advanceTimersByTimeAsync(15_000)
    await result
    expect(reload).not.toHaveBeenCalled()
  })
})
