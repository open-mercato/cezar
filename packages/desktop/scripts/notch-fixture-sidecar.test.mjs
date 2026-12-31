import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

it('logs timestamped request categories within a per-session byte budget', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notch-fixture-'))
  const fixture = join(dir, 'managers.json')
  const logPath = `${fixture}.log`
  const maxBytes = 64 * 1024
  const previousLog = 'previous session\n'.repeat(4096)
  let server
  vi.stubEnv('NOTCH_FIXTURE', fixture)
  process.argv.push('--port', '0')

  try {
    writeFileSync(logPath, previousLog)
    const sidecar = await import('./notch-fixture-sidecar.mjs')
    server = sidecar.server
    if (!server.listening) await once(server, 'listening')
    const address = server.address()
    expect(address.address).toBe('127.0.0.1')
    const base = `http://127.0.0.1:${address.port}`
    const managersPath = '/api/v1/workspace/managers'
    const healthPath = '/api/v1/health'

    const health = await fetch(base + healthPath)
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ version: '0.0.0-notch-fixture' })
    expect(await (await fetch(base + managersPath)).json()).toEqual({ managers: [] })
    const managers = { managers: [{ name: 'Test manager' }] }
    writeFileSync(fixture, JSON.stringify(managers))
    expect(await (await fetch(base + managersPath)).json()).toEqual(managers)
    for (const path of ['/', '/favicon.ico']) {
      const response = await fetch(base + path)
      expect(response.status).toBe(200)
      expect(await response.text()).toContain('<title>fixture cockpit</title>')
    }

    const initialLog = readFileSync(logPath, 'utf8')
    expect(initialLog.startsWith(previousLog)).toBe(true)
    expect(initialLog.slice(previousLog.length)).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z GET \/api\/v1\/health\n/,
    )
    expect(initialLog.slice(previousLog.length).trimEnd().split('\n').map((line) => line.slice(25))).toEqual([
      `GET ${healthPath}`,
      `GET ${managersPath}`,
      `GET ${managersPath}`,
      'GET /',
      'unknown',
    ])

    const pollLineBytes = Buffer.byteLength(`2000-01-01T00:00:00.000Z GET ${managersPath}\n`)
    for (let poll = 0; poll < Math.ceil(maxBytes / pollLineBytes); poll++) {
      const response = await fetch(base + managersPath)
      await response.text()
    }

    const cappedLog = readFileSync(logPath, 'utf8')
    expect(cappedLog.startsWith(initialLog)).toBe(true)
    const sessionBytes = Buffer.byteLength(cappedLog) - Buffer.byteLength(previousLog)
    expect(sessionBytes).toBeGreaterThan(maxBytes - pollLineBytes)
    expect(sessionBytes).toBeLessThanOrEqual(maxBytes)
    expect(cappedLog.endsWith(`GET ${managersPath}\n`)).toBe(true)
    expect(await (await fetch(base + managersPath)).json()).toEqual(managers)
    expect(readFileSync(logPath, 'utf8')).toBe(cappedLog)
  } finally {
    if (server?.listening) await new Promise((resolve) => server.close(resolve))
    process.argv.splice(-2)
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)

it('serves requests when the diagnostic log cannot be opened', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'notch-fixture-log-error-'))
  const fixture = join(dir, 'managers.json')
  const logPath = `${fixture}.log`
  let server
  vi.resetModules()
  vi.stubEnv('NOTCH_FIXTURE', fixture)
  process.argv.push('--port', '0')

  try {
    mkdirSync(logPath)
    const sidecar = await import('./notch-fixture-sidecar.mjs')
    server = sidecar.server
    if (!server.listening) await once(server, 'listening')

    const health = () => {
      const end = vi.fn()
      const writeHead = vi.fn(() => ({ end }))
      server.emit('request', { method: 'GET', url: '/api/v1/health' }, { writeHead })
      expect(writeHead).toHaveBeenCalledWith(200, { 'content-type': 'application/json' })
      expect(end).toHaveBeenCalledWith('{"version":"0.0.0-notch-fixture"}')
    }

    health()
    rmdirSync(logPath)
    health()
    expect(existsSync(logPath)).toBe(false)
  } finally {
    if (server?.listening) await new Promise((resolve) => server.close(resolve))
    process.argv.splice(-2)
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})
