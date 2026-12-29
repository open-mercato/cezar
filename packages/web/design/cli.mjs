#!/usr/bin/env node
import { createServer as createNetServer } from 'node:net'
import { parseArgs } from 'node:util'
import { createServer as createViteServer } from 'vite'

import { relative, sep } from 'node:path'

import { addressQuery } from './address.ts'
import { categoryOf, describeDesignTags, findComponents, isDesignTag } from './catalog.ts'
import { groupOutputPaths, groupScenarios, pickGroups } from './groups.ts'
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
    html: { type: 'boolean', default: false },
    category: { type: 'string' },
    tag: { type: 'string', multiple: true },
    list: { type: 'boolean', default: false },
    group: { type: 'string', multiple: true },
    'per-group': { type: 'boolean', default: false },
    'no-open': { type: 'boolean', default: true },
    port: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
})

if (values.help) {
  console.log(`Usage: npm run design -- [Component] [options]

Without a name the gallery opens on the component index; a name only picks the starting
component — every *.scenarios.tsx is discoverable and compiled on first pick.

Options:
  --scenario <id>    Start on (or capture only) this scenario
  --patch <json>     JSON merge patch (RFC 7396) applied to the scenario's data, e.g. '{"mergeState":{"isDraft":true}}'
  --scenarios <list> Comma-separated scenario ids to capture (default: all scenarios)
  --widths <list>    Comma-separated viewport widths (default: module widths or 375,768,1280; alias --width)
  --themes <list>    Comma-separated themes: dark,light (default: module themes or dark,light; alias --theme)
  --shot-dir <dir>   Capture per-cell PNGs headlessly and exit (resolves under $CEZ_ARTIFACTS_DIR when set)
  --sheet <png>      Capture a stitched contact sheet PNG headlessly and exit (resolves under $CEZ_ARTIFACTS_DIR when set)
  --html             Build ONE self-contained HTML file for the named component (design-<Component>.html,
                     overwritten each run; resolves under $CEZ_ARTIFACTS_DIR when set) and exit; no server
  --category <name>  Components in this folder (e.g. github); opens the index filtered, or with
                     --sheet / --shot-dir captures each match (first scenario unless --scenarios)
  --tag <tag>        Components carrying this tag; repeat to require several (see Tags below)
  --list             Print the components matching --category / --tag (or all) and exit; with a
                     component name, print its scenario groups and scenarios
  --group <name>     Only this scenario group (its label or slug, e.g. blocked). Opens the gallery
                     on that group stacked; with --sheet / --shot-dir, repeat it to capture several
  --per-group        With --sheet / --shot-dir: one sheet (x-<group>.png) or folder per group
  --port <number>    Specific loopback port (default: OS-assigned free port)
  --no-open          Accepted for compatibility; the browser never opens
  -h, --help         Show this help

Tags:
${describeDesignTags().replace(/^/gm, '  ')}`)
  process.exit(0)
}

const requested = positionals[0]
const capture = Boolean(values['shot-dir'] || values.sheet || values.html)
const files = findScenarioFiles()

// --category / --tag / --list select components through the index's own search (catalog.ts).
const tagFilters = values.tag ?? []
const unknownTags = tagFilters.filter((t) => !isDesignTag(t))
if (unknownTags.length) {
  console.error(`Unknown tag ${unknownTags.map((t) => `"${t}"`).join(', ')}. Tags:\n${describeDesignTags()}`)
  process.exit(1)
}
const filtering = Boolean(values.category || tagFilters.length)
const groupNames = values.group ?? []
if (filtering && (groupNames.length || values['per-group'])) {
  console.error('--group and --per-group name one component\'s scenario groups; name the component instead of --category/--tag.')
  process.exit(1)
}
let selected = []
if (values.list && requested && !filtering) {
  // `npm run design -- GithubMergeBox --list`: its groups and scenarios.
  const file = matchScenarioFiles(files, requested)[0]
  if (!file) {
    console.error(`No matching *.scenarios.tsx module found for "${requested}".`)
    process.exit(1)
  }
  const meta = readScenarioMeta(file)
  const groups = groupScenarios(meta.scenarios ?? [])
  console.log(`${meta.component} · ${meta.scenarioCount ?? meta.scenarios?.length ?? 0} scenarios${groups.length ? ` in ${groups.length} groups` : ''}`)
  for (const g of groups.length ? groups : [{ key: '', label: '', scenarios: meta.scenarios ?? [] }]) {
    if (g.label) console.log(`\n${g.label} (--group ${g.key}) · ${g.scenarios.length}`)
    for (const sc of g.scenarios) console.log(`  ${sc.id.padEnd(28)} ${sc.label}`)
  }
  process.exit(0)
}
if (filtering || values.list) {
  if (requested) {
    console.error('--category, --tag and --list select components themselves; drop the component name.')
    process.exit(1)
  }
  if (values.html) {
    console.error('--html builds one named component: npm run design -- <Component> --html')
    process.exit(1)
  }
  // Scenario ids and patches belong to one component; only `--scenarios all` fits every match.
  const picked = values.scenarios ?? values.scenario
  if (values.patch || values.scenario || (picked && picked.trim() !== 'all')) {
    console.error('--scenario, --scenarios <ids> and --patch name one component\'s scenarios; with --category/--tag, use --scenarios all or name the component instead.')
    process.exit(1)
  }
  const catalog = files.map((full) => ({ ...readScenarioMeta(full), file: relative(srcRootOf(full), full).split(sep).join('/') }))
  selected = findComponents(catalog, { ...(values.category ? { category: values.category } : {}), tags: tagFilters }).map((h) => h.entry)
  if (selected.length === 0) {
    const categories = [...new Set(catalog.map((c) => categoryOf(c.file)))].join(', ')
    console.error(`No component matches${values.category ? ` --category ${values.category}` : ''}${tagFilters.map((t) => ` --tag ${t}`).join('')}. Categories: ${categories}.`)
    process.exit(1)
  }
  if (values.list) {
    const width = Math.max(...selected.map((c) => c.component.length))
    for (const c of selected) console.log(`${c.component.padEnd(width)}  ${categoryOf(c.file).padEnd(12)}  ${(c.tags ?? []).join(', ') || '(no tags)'}`)
    console.log(`${selected.length} component${selected.length === 1 ? '' : 's'}`)
    process.exit(0)
  }
}
const matched = matchScenarioFiles(files, requested)
if (values.html && !requested) {
  console.error('--html needs a component name: npm run design -- <Component> --html')
  process.exit(1)
}
function srcRootOf(full) {
  const i = full.lastIndexOf(`${sep}src${sep}`)
  return i >= 0 ? full.slice(0, i + 4) : full
}

if (!filtering && matched.length === 0 && (capture || files.length === 0)) {
  console.error(`No matching *.scenarios.tsx module found${requested ? ` for "${requested}"` : ''}.`)
  process.exit(1)
}
if (!filtering && matched.length === 0) {
  console.warn(`No *.scenarios.tsx module matches "${requested}"; opening the switcher filtered by it.`)
}
// A name only picks the starting component; the switcher reaches every other one.
const component = !filtering && requested && matched[0] ? readScenarioMeta(matched[0]).component : undefined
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

// --group / --per-group: resolved from the module's text, like the switcher does unloaded.
const metaGroups = component ? groupScenarios(readScenarioMeta(matched[0]).scenarios ?? []) : []
if ((groupNames.length || values['per-group']) && (values.scenario || values.scenarios)) {
  console.error('--group / --per-group pick the scenarios themselves; drop --scenario / --scenarios.')
  process.exit(1)
}
let pickedGroups = []
if (groupNames.length || values['per-group']) {
  const picked = pickGroups(metaGroups, groupNames, component ?? requested ?? 'This module')
  if ('error' in picked) {
    console.error(picked.error)
    process.exit(1)
  }
  pickedGroups = picked.groups
}
if (values.html && (groupNames.length || values['per-group'])) {
  console.error('--html builds every scenario of the component; drop --group / --per-group.')
  process.exit(1)
}
if (values['per-group'] && !values.sheet && !values['shot-dir']) {
  console.error('--per-group needs --sheet <png> or --shot-dir <dir>.')
  process.exit(1)
}
if (pickedGroups.length > 1 && !values.sheet && !values['shot-dir']) {
  console.error('The gallery stacks one group: name one --group, or add --sheet / --shot-dir to capture several.')
  process.exit(1)
}
const groupIds = pickedGroups.length ? pickedGroups.flatMap((g) => g.scenarios.map((sc) => sc.id)) : undefined

if (values.html) {
  const { buildDesignHtml } = await import('./html-build.ts')
  const tBuild = performance.now()
  const result = await buildDesignHtml({ component, file: matched[0] })
  const ms = Math.round(performance.now() - tBuild)
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`
  console.log(`built ${component} in ${ms}ms -> ${result.path}`)
  console.log(`size ${kb(result.bytes)} (gzip ${kb(result.gzipBytes)}; js ${kb(result.jsBytes)}, css ${kb(result.cssBytes)})`)
  // Assets lists a larger HTML file as a download only (MAX_ARTIFACT_BYTES in packages/cezar).
  if (result.bytes > 10 * 1024 * 1024) console.warn('over 10 MB: the Assets view will offer it as a download, not open it')
  if (matched.length > 1) console.log(`"${requested}" also matches ${matched.length - 1} other module(s); built the first.`)
  process.exit(0)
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
  ...(component && pickedGroups.length ? { scenario: 'all', group: pickedGroups[0].key } : {}),
  ...(resolveOptionalThemes(themesRaw) ? { themes: resolveOptionalThemes(themesRaw) } : {}),
  ...(resolveOptionalWidths(widthsRaw) ? { widths: resolveOptionalWidths(widthsRaw) } : {}),
  ...(patch ? { patch } : {}),
  ...(requested && !component ? { q: requested } : {}),
  ...(values.category ? { category: values.category } : {}),
  ...(tagFilters.length ? { tags: tagFilters } : {}),
})
const url = `${baseUrl}/design/index.html${query ? `?${query}` : ''}`

console.log(`design ready in ${readyMs}ms -> ${url}`)
if (filtering) console.log(`${selected.length} matching: ${selected.map((c) => c.component).join(', ')}`)

if (filtering && (values['shot-dir'] || values.sheet)) {
  // One sheet (or one folder of cells) per matching component, each on its first scenario unless --scenarios all.
  const everyScenario = values.scenarios?.trim() === 'all'
  try {
    for (const item of selected) {
      const first = item.scenarios?.[0]?.id
      const scenarios = everyScenario || !first ? undefined : [first]
      const slug = item.component.replace(/[^A-Za-z0-9-]/g, '')
      const result = await captureDesignScreenshots({
        baseUrl,
        component: item.component,
        scenarios,
        widths: resolveOptionalWidths(widthsRaw),
        themes: resolveOptionalThemes(themesRaw),
        shotDir: values['shot-dir'] ? `${values['shot-dir']}/${slug}` : undefined,
        sheetPath: values.sheet ? values.sheet.replace(/(\.png)?$/i, `-${slug}.png`) : undefined,
      })
      if (result.sheetFile) console.log(`${item.component}: contact sheet (${result.count} cells) -> ${result.sheetFile}`)
      if (result.files.length > 0) console.log(`${item.component}: ${result.files.length} cell PNGs -> ${values['shot-dir']}/${slug}`)
    }
  } finally {
    await server.close().catch(() => {})
    cache.release()
  }
  process.exit(0)
}

if (values['per-group']) {
  // One sheet or cell folder per group: x.png → x-ready.png, x-blocked.png, …
  try {
    for (const g of pickedGroups.length ? pickedGroups : metaGroups) {
      const out = groupOutputPaths({ sheet: values.sheet, shotDir: values['shot-dir'] }, g.key)
      const result = await captureDesignScreenshots({
        baseUrl,
        component,
        scenarios: g.scenarios.map((sc) => sc.id),
        widths: resolveOptionalWidths(widthsRaw),
        themes: resolveOptionalThemes(themesRaw),
        shotDir: out.shotDir,
        sheetPath: out.sheet,
      })
      if (result.sheetFile) console.log(`${g.label}: contact sheet (${result.count} cells) -> ${result.sheetFile}`)
      if (result.files.length > 0) console.log(`${g.label}: ${result.files.length} cell PNGs -> ${out.shotDir}`)
    }
  } finally {
    await server.close().catch(() => {})
    cache.release()
  }
  process.exit(0)
}

if (values['shot-dir'] || values.sheet) {
  const tShot = performance.now()
  try {
    const result = await captureDesignScreenshots({
      baseUrl,
      component,
      scenarios: groupIds ?? resolveOptionalScenarios(values.scenarios ?? values.scenario),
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
