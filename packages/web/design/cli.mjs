#!/usr/bin/env node
import { rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { createServer as createViteServer } from 'vite'

import { captureDesignScreenshots, parseThemes, parseWidths } from './screenshot.ts'
import { createDesignViteConfig } from './vite.design.config.ts'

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
    widths: { type: 'string', default: '375,768,1280' },
    themes: { type: 'string', default: 'dark,light' },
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
  --widths <list>    Comma-separated viewport widths (default: 375,768,1280)
  --themes <list>    Comma-separated themes: dark,light (default: dark,light)
  --shot-dir <dir>   Capture per-cell PNGs headlessly and exit (resolves under $CEZ_ARTIFACTS_DIR when set)
  --sheet <png>      Capture a stitched contact sheet PNG headlessly and exit (resolves under $CEZ_ARTIFACTS_DIR when set)
  --port <number>    Specific loopback port (default: OS-assigned free port)
  --no-open          Never open a browser (always enforced)
  -h, --help         Show this help`)
  process.exit(0)
}

const component = positionals[0]
const t0 = performance.now()
const port = values.port ? Number(values.port) : await getFreePort()
const cacheDir = join(tmpdir(), `cezar-design-vite-${process.pid}`)

const server = await createViteServer(
  createDesignViteConfig({ component, port, cacheDir }),
)
await server.listen()
const readyMs = Math.round(performance.now() - t0)

const baseUrl = `http://127.0.0.1:${port}`
const qs = new URLSearchParams()
if (component) qs.set('component', component)
if (values.widths) qs.set('widths', values.widths)
if (values.themes) qs.set('themes', values.themes)
const url = `${baseUrl}/design/index.html?${qs.toString()}`

console.log(`design ready in ${readyMs}ms -> ${url}`)

if (values['shot-dir'] || values.sheet) {
  const tShot = performance.now()
  try {
    const result = await captureDesignScreenshots({
      baseUrl,
      component,
      widths: parseWidths(values.widths),
      themes: parseThemes(values.themes),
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
