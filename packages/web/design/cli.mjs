#!/usr/bin/env node
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { createServer as createViteServer } from 'vite'

import { captureDesignScreenshots, resolveOptionalThemes, resolveOptionalWidths } from './screenshot.ts'
import { createDesignViteConfig, findScenarioFiles, matchScenarioFiles, parsePort } from './vite.design.config.ts'

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createNetServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    widths: { type: 'string' },
    themes: { type: 'string' },
    'shot-dir': { type: 'string' },
    sheet: { type: 'string' },
    'no-open': { type: 'boolean', default: true },
    port: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
})

if (values.help) {
  console.log(`Usage: npm run design -- [Component] [options]

Options:
  --widths <list>    Comma-separated viewport widths (default: module widths or 375,768,1280)
  --themes <list>    Comma-separated themes: dark,light (default: module themes or dark,light)
  --shot-dir <dir>   Capture per-cell PNGs headlessly and exit (resolves under $CEZ_ARTIFACTS_DIR when set)
  --sheet <png>      Capture a stitched contact sheet PNG headlessly and exit (resolves under $CEZ_ARTIFACTS_DIR when set)
  --port <number>    Specific loopback port (default: OS-assigned free port)
  --no-open          Accepted for compatibility; the browser never opens
  -h, --help         Show this help`)
  process.exit(0)
}

const component = positionals[0]
const matched = matchScenarioFiles(findScenarioFiles(), component)
if (matched.length === 0) {
  console.error(`No matching *.scenarios.tsx module found${component ? ` for "${component}"` : ''}.`)
  process.exit(1)
}

const t0 = performance.now()
const requestedPort = values.port === undefined ? undefined : parsePort(values.port)
if (requestedPort === null) {
  console.error(`Invalid --port "${values.port}": expected an integer between 1 and 65535.`)
  process.exit(1)
}
const port = requestedPort ?? (await getFreePort())
const cacheDir = mkdtempSync(join(tmpdir(), 'cezar-design-vite-'))

const server = await createViteServer(
  createDesignViteConfig({ component, port, cacheDir }),
)
await server.listen()
const readyMs = Math.round(performance.now() - t0)

const baseUrl = `http://127.0.0.1:${port}`
const qs = new URLSearchParams()
if (component) qs.set('component', component)
if (values.widths !== undefined) qs.set('widths', values.widths)
if (values.themes !== undefined) qs.set('themes', values.themes)
const query = qs.toString()
const url = `${baseUrl}/design/index.html${query ? `?${query}` : ''}`

console.log(`design ready in ${readyMs}ms -> ${url}`)

if (values['shot-dir'] || values.sheet) {
  const tShot = performance.now()
  try {
    const result = await captureDesignScreenshots({
      baseUrl,
      component,
      widths: resolveOptionalWidths(values.widths),
      themes: resolveOptionalThemes(values.themes),
      shotDir: values['shot-dir'],
      sheetPath: values.sheet,
    })
    const shotMs = Math.round(performance.now() - tShot)
    if (result.files.length > 0) {
      console.log(`captured ${result.files.length} cell PNGs in ${shotMs}ms -> ${values['shot-dir']}`)
    }
    if (result.sheetFile) {
      console.log(`contact sheet (${result.count} cells) saved in ${shotMs}ms -> ${result.sheetFile}`)
    }
  } finally {
    await server.close().catch(() => {})
    rmSync(cacheDir, { recursive: true, force: true })
  }
  process.exit(0)
}

let closing = false
const shutdown = async () => {
  if (closing) return
  closing = true
  await server.close().catch(() => {})
  rmSync(cacheDir, { recursive: true, force: true })
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
