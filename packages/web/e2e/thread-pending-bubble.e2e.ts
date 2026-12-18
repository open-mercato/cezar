import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AgentBrowser, cezarCli, fixtureServeEnv, getJson, stopFixtureServer } from './agent-browser'

/**
 * A sent message's pending bubble (#2668), in a real browser against a live dry-run cezar: where
 * it sits (jsdom has no layout), how it is replaced, and the `deferred` answer across a reload.
 * The send is held or failed by wrapping the page's `fetch`; the deferred one is real — a Cursor
 * turn takes one message at a time, and a slowed copy of its mock keeps that turn open.
 */

const artifactsDir = resolve(import.meta.dirname, '../../../.ai/qa/artifacts_e2e')
const cursorMock = resolve(import.meta.dirname, '../../cezar/scripts/mock-cursor-agent.mjs')
const CURSOR_TURN_MS = 20_000

let browser: AgentBrowser
let server: ChildProcess
let dataRoot: string
let baseUrl: string
let waitingId: string

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer()
    probe.once('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close(() => done(port))
    })
  })
}

const runRecord = (id: string) => getJson<{ status: string }>(`${baseUrl}/api/v1/runs/${id}`)

async function waitForStatus(id: string, wanted: string[]): Promise<void> {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (wanted.includes((await runRecord(id)).status)) return
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`cezar e2e: run ${id} never reached "${wanted.join('/')}"`)
}

const post = async <T>(path: string, body: unknown = {}): Promise<T> =>
  (await (await fetch(`${baseUrl}/api/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })).json()) as T

const COMPOSER = '[data-slot="composer"] textarea'
const PENDING = '[data-slot="pending-user-message"]'

function open(id: string): void {
  browser.goto(`${baseUrl}/tasks/${id}`)
  browser.waitForFunction(`document.querySelector('${COMPOSER}') !== null`)
}

/** Hold every message POST until the page's `__release(status)` is called. */
function holdSends(): void {
  browser.evaluate(`(() => {
    const original = window.__originalFetch ?? (window.__originalFetch = window.fetch.bind(window))
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input.url ?? String(input)
      if (!/\\/runs\\/[^/]+\\/messages$/.test(url)) return original(input, init)
      return new Promise((resolve, reject) => {
        window.__release = (status) => {
          if (status === 200) original(input, init).then(resolve, reject)
          else resolve(new Response(JSON.stringify({ error: 'scripted failure' }), { status, headers: { 'content-type': 'application/json' } }))
        }
      })
    }
    return true
  })()`)
}

function send(text: string): void {
  browser.fill(COMPOSER, text)
  browser.click('[data-slot="composer"] [aria-label="Send"]')
}

interface Placement { top: number; bottom: number; right: number; viewportTop: number; dockTop: number; realRight: number }

const placement = () => browser.evaluate(`(() => {
  const pending = document.querySelector('${PENDING}')
  const bubble = pending.querySelector('[data-slot="user-bubble"]').getBoundingClientRect()
  const box = pending.getBoundingClientRect()
  const real = [...document.querySelectorAll('[data-slot="thread-rows"] [data-slot="user-bubble"]')].at(-1)
  return {
    top: box.top,
    bottom: box.bottom,
    right: bubble.right,
    // The task column's own scroller, nested inside the shell's.
    viewportTop: pending.closest('[data-slot="main"]').getBoundingClientRect().top,
    dockTop: document.querySelector('[data-slot="thread-dock"]').getBoundingClientRect().top,
    realRight: real.getBoundingClientRect().right,
  }
})()`) as Placement

const realBubblesWith = (text: string) => Number(browser.evaluate(
  `[...document.querySelectorAll('[data-slot="thread-rows"] [data-slot="user-bubble"]')]
    .filter((bubble) => bubble.textContent.includes(${JSON.stringify(text)})).length`,
))

beforeAll(async () => {
  dataRoot = mkdtempSync(join(tmpdir(), 'cezar-e2e-pending-'))
  const git = (...args: string[]) => execFileSync('git', ['-C', dataRoot, ...args])
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'e2e@cezar.test')
  git('config', 'user.name', 'cezar e2e')
  writeFileSync(join(dataRoot, 'README.md'), '# pending-bubble e2e fixture repo\n', 'utf8')
  git('add', '.')
  git('commit', '-qm', 'init')

  const slowCursor = join(dataRoot, '.git', 'slow-cursor.mjs')
  writeFileSync(
    slowCursor,
    `#!/usr/bin/env node\nawait new Promise((r) => setTimeout(r, ${CURSOR_TURN_MS}))\nawait import(${JSON.stringify(pathToFileURL(cursorMock).href)})\n`,
    'utf8',
  )
  chmodSync(slowCursor, 0o755)

  const port = await freePort()
  baseUrl = `http://localhost:${port}`
  server = spawn(
    process.execPath,
    [cezarCli, 'serve', '--repo', dataRoot, '--port', String(port), '--no-open'],
    { env: fixtureServeEnv(dataRoot, { CEZ_CURSOR_AGENT_BIN: slowCursor }), stdio: 'ignore' },
  )
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (await fetch(`${baseUrl}/api/v1/health`).then((r) => r.ok, () => false)) break
    await new Promise((r) => setTimeout(r, 250))
  }

  // Long enough that the thread scrolls on both viewports.
  const task = Array.from({ length: 60 }, (_, line) => `context line ${line + 1}`).join('\n\n')
  waitingId = (await post<{ id: string }>('/runs', { task, workflow: 'quick-task' })).id
  await waitForStatus(waitingId, ['waiting'])
  browser = AgentBrowser.open(`e2e-pending-bubble-${process.pid}`)
}, 180_000)

afterAll(async () => {
  browser?.close()
  if (waitingId) {
    await post(`/runs/${waitingId}/finish`).catch(() => undefined)
    await post(`/runs/${waitingId}/archive`).catch(() => undefined)
  }
  await stopFixtureServer(server, dataRoot)
})

describe('a sent message shows at once (#2668)', () => {
  it.each([
    ['desktop', 1440, 900],
    ['mobile', 390, 844],
  ] as const)('%s: visible above the composer, right-aligned, then replaced once', async (name, width, height) => {
    browser.setViewport(width, height)
    await waitForStatus(waitingId, ['waiting'])
    open(waitingId)
    holdSends()
    const text = `reply on ${name}`
    // Multi-line, so the grown composer leaves the thread short of its tail when Send is pressed.
    send([text, 'two', 'three', 'four', 'five', 'six', 'seven'].join('\n'))
    browser.waitForFunction(`document.querySelector('${PENDING}')?.textContent.includes('Sending…')`)
    browser.screenshot(`${artifactsDir}/pending-bubble-${name}.png`, { viewport: true })

    const at = placement()
    expect(at.top).toBeGreaterThanOrEqual(at.viewportTop)
    expect(at.bottom).toBeLessThanOrEqual(at.dockTop + 1)
    expect(Math.abs(at.right - at.realRight)).toBeLessThanOrEqual(1)

    browser.evaluate('window.__release(200)')
    browser.waitForFunction(`document.querySelector('${PENDING}') === null`)
    expect(realBubblesWith(text)).toBe(1)
  }, 90_000)

  it('is removed and the text restored when the send fails', async () => {
    browser.setViewport(1440, 900)
    await waitForStatus(waitingId, ['waiting'])
    open(waitingId)
    holdSends()
    send('this one fails')
    browser.waitForFunction(`document.querySelector('${PENDING}') !== null`)
    browser.evaluate('window.__release(500)')
    browser.waitForFunction(`document.querySelector('${PENDING}') === null`)
    expect(browser.evaluate(`document.querySelector('${COMPOSER}').value`)).toBe('this one fails')
    expect(realBubblesWith('this one fails')).toBe(0)
  }, 90_000)

  it('a message deferred by a busy turn survives a reload and lands once', async () => {
    const id = (await post<{ id: string }>('/runs', { task: 'a slow one-shot turn', workflow: 'quick-task', runner: 'cursor' })).id
    await waitForStatus(id, ['running'])
    open(id)
    browser.waitForFunction(`document.querySelector('[data-slot="user-bubble"]') !== null`)
    send('DEFERRED also check the docs')
    browser.waitForFunction(`document.querySelector('${PENDING}')?.textContent.includes('Queued — waiting for current turn…')`)

    browser.reload()
    browser.waitForFunction(`document.querySelector('${PENDING}')?.textContent.includes('DEFERRED also check the docs')`)
    browser.screenshot(`${artifactsDir}/pending-bubble-deferred-reloaded.png`, { viewport: true })

    // The turn ends, the run resumes with the held message, and its real bubble takes over.
    browser.waitForFunction(
      `document.querySelector('${PENDING}') === null &&
       [...document.querySelectorAll('[data-slot="user-bubble"]')].some((b) => b.textContent.includes('DEFERRED'))`,
    )
    expect(realBubblesWith('DEFERRED')).toBe(1)
    await post(`/runs/${id}/cancel`)
  }, 120_000)
})
