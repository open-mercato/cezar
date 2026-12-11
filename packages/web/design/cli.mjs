#!/usr/bin/env node
import { createServer as createNetServer } from 'node:net'
import { parseArgs } from 'node:util'
import { createServer as createViteServer } from 'vite'

import { addressQuery } from './address.ts'
import { parsePatch } from './patch.ts'
import { captureDesignScreenshots, resolveOptionalScenarios, resolveOptionalThemes, resolveOptionalWidths } from './screenshot.ts'
import {
  acquireDesignCacheDir,
  createDesignViteConfig,
  findScenarioFiles,
  matchScenarioFiles,
  parsePort,
  readScenarioMeta,
} from './vite.design.config.ts'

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
    scenario: { type: 'string' },
    scenarios: { type: 'string' },
    patch: { type: 'string' },
    widths: { type: 'string' },
    width: { type: 'string' },
    themes: { type: 'string' },
    theme: { type: 'string' },
    'shot-dir': { type: 'string' },
    sheet: { type: 'string' },
    'no-open': { type: 'boolean', default: true },
    port: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
})

if (values.help) {
  console.log(`Usage: npm run design -- [Component] [options]

Without a name the gallery opens on the component switcher (⌘K); a name only picks the starting
component — every *.scenarios.tsx is discoverable and compiled on first pick.

Options:
  --scenario <id>    Start on (or capture only) this scenario
  --patch <json>     JSON merge patch (RFC 7396) applied to the scenario's data, e.g. '{"mergeState":{"isDraft":true}}'
  --scenarios <list> Comma-separated scenario ids to capture (default: all scenarios)
  --widths <list>    Comma-separated viewport widths (default: module widths or 375,768,1280; alias --width)
  --themes <list>    Comma-separated themes: dark,light (default: module themes or dark,light; alias --theme)
  --shot-dir <dir>   Capture per-cell PNGs headlessly and exit (resolves under $CEZ_ARTIFACTS_DIR when set)
  --sheet <png>      Capture a stitched contact sheet PNG headlessly and exit (resolves under $CEZ_ARTIFACTS_DIR when set)
  --port <number>    Specific loopback port (default: OS-assigned free port)
  --no-open          Accepted for compatibility; the browser never opens
  -h, --help         Show this help`)
  process.exit(0)
}

const requested = positionals[0]
const capture = Boolean(values['shot-dir'] || values.sheet)
const files = findScenarioFiles()
const matched = matchScenarioFiles(files, requested)
if (matched.length === 0 && (capture || files.length === 0)) {
  console.error(`No matching *.scenarios.tsx module found${requested ? ` for "${requested}"` : ''}.`)
  process.exit(1)
}
if (matched.length === 0) {
  console.warn(`No *.scenarios.tsx module matches "${requested}"; opening the switcher filtered by it.`)
}
// A name only picks the starting component; the switcher reaches every other one.
const component = requested && matched[0] ? readScenarioMeta(matched[0]).component : undefined
const widthsRaw = values.widths ?? values.width
const themesRaw = values.themes ?? values.theme
const { patch, error: patchError } = parsePatch(values.patch)
if (patchError) {
  console.error(`Invalid --patch: ${patchError}`)
  process.exit(1)
}
if (patch && !values.scenario) {
  console.error('--patch needs --scenario <id>: a patch applies to one scenario.')
  process.exit(1)
}

const t0 = performance.now()
const requestedPort = values.port === undefined ? undefined : parsePort(values.port)
if (requestedPort === null) {
  console.error(`Invalid --port "${values.port}": expected an integer between 1 and 65535.`)
  process.exit(1)
}
const port = requestedPort ?? (await getFreePort())
const cache = acquireDesignCacheDir()
process.on('exit', () => cache.release())

let server
try {
  server = await createViteServer(
    createDesignViteConfig({ component, port, cacheDir: cache.cacheDir, scenarioFiles: files }),
  )
  await server.listen()
} catch (error) {
  cache.release()
  throw error
}
const readyMs = Math.round(performance.now() - t0)

const baseUrl = `http://127.0.0.1:${port}`
const query = addressQuery({
  ...(component ? { component } : {}),
  ...(component && values.scenario ? { scenario: values.scenario } : {}),
  ...(resolveOptionalThemes(themesRaw) ? { themes: resolveOptionalThemes(themesRaw) } : {}),
  ...(resolveOptionalWidths(widthsRaw) ? { widths: resolveOptionalWidths(widthsRaw) } : {}),
  ...(patch ? { patch } : {}),
  ...(requested && !component ? { q: requested } : {}),
})
const url = `${baseUrl}/design/index.html${query ? `?${query}` : ''}`

console.log(`design ready in ${readyMs}ms -> ${url}`)

if (values['shot-dir'] || values.sheet) {
  const tShot = performance.now()
  try {
    const result = await captureDesignScreenshots({
      baseUrl,
      component,
      scenarios: resolveOptionalScenarios(values.scenarios ?? values.scenario),
      widths: resolveOptionalWidths(widthsRaw),
      themes: resolveOptionalThemes(themesRaw),
      patch,
      shotDir: values['shot-dir'],
      sheetPath: values.sheet,
    })
    const shotMs = Math.round(performance.now() - tShot)
    const { browserLaunchMs, pageLoadMs, captureMs, perShotMs, sheetComposeMs } = result.timings
    if (result.files.length > 0) {
      console.log(`captured ${result.files.length} cell PNGs in ${shotMs}ms -> ${values['shot-dir']}`)
    }
    if (result.sheetFile) {
      console.log(`contact sheet (${result.count} cells) saved in ${shotMs}ms -> ${result.sheetFile}`)
    }
    console.log(
      `timings: server=${readyMs}ms browser=${browserLaunchMs}ms load=${pageLoadMs}ms capture=${captureMs}ms ([${perShotMs.join(', ')}]ms) sheet=${sheetComposeMs}ms`,
    )
  } finally {
    await server.close().catch(() => {})
    cache.release()
  }
  process.exit(0)
}

let closing = false
const shutdown = async () => {
  if (closing) return
  closing = true
  await server.close().catch(() => {})
  cache.release()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
