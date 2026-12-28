import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build, type Plugin, type Rolldown } from 'vite'

import { resolveArtifactPath } from './screenshot'
import { readScenarioMeta } from './vite.design.config'

const designDir = dirname(fileURLToPath(import.meta.url))
const appDir = resolve(designDir, '..')
const packagesDir = resolve(appDir, '..')
const srcDir = resolve(appDir, 'src')

/** Fonts the single file keeps (inlined); every other `@font-face` (latin-ext, the wordmark face) is dropped. */
const KEPT_FONTS = /(?:inter|jetbrains-mono)-latin-wght-normal\.woff2$/

const PURE_FUNCTIONS = ['memo', 'forwardRef', 'createContext', 'lazy', 'lazyRoute', 'React.memo', 'React.forwardRef', 'React.createContext', 'React.lazy']

const SOURCE_ROOTS = [srcDir, resolve(packagesDir, 'contract/src'), resolve(packagesDir, 'api-client/src')]

/** Script modules of the cockpit, contract and api-client; stylesheets and the design shell keep their effects. */
export function isSideEffectFreeSource(id: string): boolean {
  return /\.[cm]?[jt]sx?$/.test(id) && SOURCE_ROOTS.some((root) => id.startsWith(root + sep))
}

/** The virtual entries module for ONE scenario file, imported statically so nothing else is bundled. */
export function singleEntryModule(file: string, srcRoot: string = srcDir): string {
  const meta = readScenarioMeta(file)
  const parts = [
    `component: ${JSON.stringify(meta.component)}`,
    `file: ${JSON.stringify(relative(srcRoot, file).split(sep).join('/'))}`,
    ...(meta.scenarioCount !== undefined ? [`scenarioCount: ${meta.scenarioCount}`] : []),
    ...(meta.scenarios ? [`scenarios: ${JSON.stringify(meta.scenarios)}`] : []),
    ...(meta.tags ? [`tags: ${JSON.stringify(meta.tags)}`] : []),
    'load: () => Promise.resolve(mod)',
  ]
  return `import mod from ${JSON.stringify(file)}\nexport const entries = [{ ${parts.join(', ')} }]\n`
}

/**
 * The cockpit's own modules have no import-time side effects, so an unused import drops its whole
 * graph (a scenario importing one component from a big route file). A transform result is the only
 * place this wins over Vite's resolver, which marks every module of a package without `sideEffects`.
 */
function sideEffectFreeSourcePlugin(): Plugin {
  return {
    name: 'cezar-design-side-effect-free',
    enforce: 'post',
    transform: (code, id) => (isSideEffectFreeSource(id) ? { code, map: null, moduleSideEffects: false } : null),
  }
}

const LAZY_STUB = '\0cez-design-lazy-stub'
const LAZY_ERROR = 'Not included in the single-file design build (lazy-loaded code).'

/** Every `import(…)` expression's [start, end) in a module, innermost last. */
export function dynamicImportRanges(ast: unknown): [number, number][] {
  const ranges: [number, number][] = []
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node || typeof node !== 'object') return
    const { type, start, end } = node as { type?: unknown; start?: unknown; end?: unknown }
    if (type === 'ImportExpression' && typeof start === 'number' && typeof end === 'number') {
      ranges.push([start, end])
      return
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') visit(value)
  }
  visit(ast)
  return ranges
}

/**
 * The cockpit's lazy routes, panes and syntax grammars are dynamic imports; a single file would inline
 * all of them (12 MB for one component). They are left out: every `import()` becomes a rejection of
 * its own, so a lazy part shows its fallback on every mount. A shared stub module would not do: the
 * bundle evaluates it once, so a remount's retry got an empty module and rendered `undefined`.
 */
export function lazyStubPlugin(): Plugin {
  return {
    name: 'cezar-design-lazy-stub',
    enforce: 'post',
    transform(code) {
      if (!code.includes('import(')) return null
      const ranges = dynamicImportRanges(this.parse(code))
      if (ranges.length === 0) return null
      let out = code
      for (const [start, end] of ranges.sort((x, y) => y[0] - x[0])) {
        out = `${out.slice(0, start)}Promise.reject(new Error(${JSON.stringify(LAZY_ERROR)}))${out.slice(end)}`
      }
      return { code: out, map: null }
    },
    // A dynamic import the transform could not see still resolves to a stub that throws.
    resolveDynamicImport: (_specifier, importer) => (importer && importer !== LAZY_STUB ? LAZY_STUB : null),
    resolveId: (id) => (id === LAZY_STUB ? LAZY_STUB : null),
    load: (id) => (id === LAZY_STUB ? `throw new Error(${JSON.stringify(LAZY_ERROR)})\n` : null),
  }
}

function singleEntryPlugin(file: string): Plugin {
  const virtualId = 'virtual:cezar-design-entries'
  const resolvedId = `\0${virtualId}`
  return {
    name: 'cezar-design-single-entry',
    resolveId: (id) => (id === virtualId ? resolvedId : null),
    load: (id) => (id === resolvedId ? singleEntryModule(file) : null),
  }
}

const WIDTH_FEATURE = String.raw`\(\s*(?:min-width|max-width|width)\s*(?::|[<>]=?|=)[^()]*\)`
const WIDTH_ONLY_MEDIA = new RegExp(String.raw`@media\s*((?:not\s+)?${WIDTH_FEATURE}(?:\s*and\s*${WIDTH_FEATURE})*)\s*\{`, 'g')

/**
 * Width-only media queries become container queries: each inline cell is a size container, so a
 * component laid out at "768px" answers its breakpoints the way it would in a 768px iframe.
 */
export function toContainerQueries(css: string): string {
  return css.replace(WIDTH_ONLY_MEDIA, (_, cond: string) => `@container ${cond.trim()}{`)
}

/** Drop every `@font-face` whose source was not inlined as a data URI (unused subsets, the wordmark face). */
export function dropExternalFontFaces(css: string): string {
  return css.replace(/@font-face\s*\{[^}]*\}/g, (block) => (/url\(\s*['"]?data:/.test(block) ? block : ''))
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

/**
 * The single-file page: `design/index.html`'s shell with the script and stylesheet inlined. Built
 * from the shell rather than by stripping tags out of Vite's HTML, so no markup is sanitized here.
 */
export function inlineHtml(js: string, css: string, title = 'cezar design'): string {
  // One pass over every HTML-significant opener; no replacement can re-form one (see test).
  const safeJs = js.replace(/<(\/?)(s)(cript)|<!--/gi, (_match, slash?: string, s?: string, rest?: string) =>
    s ? `<${slash}\\u00${s.charCodeAt(0).toString(16)}${rest}` : '<\\!--',
  )
  const safeCss = css.replace(/<\/style/gi, '<\\/style')
  const safeTitle = title.replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]!)
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="utf-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `    <title>${safeTitle}</title>`,
    `<style>${safeCss}</style>`,
    '  </head>',
    '  <body>',
    '    <div id="root"></div>',
    `<script type="module">${safeJs}</script>`,
    '  </body>',
    '</html>',
    '',
  ].join('\n')
}

export interface SizeShare {
  name: string
  bytes: number
}

/** Rendered bytes per package (node_modules) or per top-level source folder, largest first. */
export function sizeBreakdown(modules: Record<string, { renderedLength: number }>): SizeShare[] {
  const totals = new Map<string, number>()
  for (const [id, info] of Object.entries(modules)) {
    const clean = id.replace(/^\0/, '')
    const nm = clean.lastIndexOf('node_modules/')
    let name: string
    if (nm >= 0) {
      const rest = clean.slice(nm + 'node_modules/'.length).split('/')
      name = rest[0]?.startsWith('@') ? `${rest[0]}/${rest[1]}` : (rest[0] ?? clean)
    } else if (clean.startsWith(srcDir)) {
      name = `src/${relative(srcDir, clean).split(sep).slice(0, 2).join('/')}`
    } else if (clean.startsWith(packagesDir)) {
      name = relative(packagesDir, clean).split(sep).slice(0, 2).join('/')
    } else name = clean
    totals.set(name, (totals.get(name) ?? 0) + info.renderedLength)
  }
  return [...totals].map(([name, bytes]) => ({ name, bytes })).sort((a, b) => b.bytes - a.bytes)
}

export interface DesignHtmlResult {
  path: string
  bytes: number
  gzipBytes: number
  jsBytes: number
  cssBytes: number
  breakdown: SizeShare[]
}

export function designHtmlFileName(component: string): string {
  return `design-${component.replace(/[^A-Za-z0-9_-]/g, '-')}.html`
}

/**
 * Tailwind scans only the files the bundle kept, instead of the whole cockpit: auto-detection would
 * ship every class the app uses (~220 KB of CSS for one component). Shallow paths go first: Tailwind's
 * scanner (4.3.x) skips a listed file when a file from one of its parent folders is listed after it,
 * which left the export without the classes only those files use.
 */
export function narrowTailwindSources(css: string, files: readonly string[]): string {
  const depth = (file: string) => file.split(/[\\/]/).length
  const sources = [...files]
    .sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0))
    .map((f) => `@source ${JSON.stringify(f)};`).join('\n')
  return css
    .replace(/@import\s+["']tailwindcss["']\s*;/, '@import "tailwindcss" source(none);')
    .replace(/@source\s+[^;]+;/g, '')
    .concat(`\n${sources}\n`)
}

function tailwindSourcesPlugin(files: readonly string[]): Plugin {
  const stylesheet = resolve(srcDir, 'styles', 'index.css')
  return {
    name: 'cezar-design-tailwind-sources',
    enforce: 'pre',
    transform: (code, id) => (id.split('?')[0] === stylesheet ? { code: narrowTailwindSources(code, files), map: null } : null),
  }
}

interface PassOutput {
  html: string
  chunk: Rolldown.OutputChunk
  css: string
}

async function buildPass(file: string, sources?: readonly string[]): Promise<PassOutput> {
  const output = await build({
    configFile: false,
    root: appDir,
    base: './',
    mode: 'production',
    logLevel: 'warn',
    plugins: [
      ...(sources ? [tailwindSourcesPlugin(sources)] : []),
      react(),
      tailwindcss(),
      singleEntryPlugin(file),
      sideEffectFreeSourcePlugin(),
      lazyStubPlugin(),
    ],
    define: { 'import.meta.env.VITE_CEZ_DESIGN_STATIC': JSON.stringify('1') },
    resolve: {
      alias: {
        '@': srcDir,
        '@open-mercato/cezar-api-client': resolve(packagesDir, 'api-client/src/index.ts'),
      },
    },
    build: {
      write: false,
      minify: true,
      cssCodeSplit: false,
      modulePreload: false,
      reportCompressedSize: false,
      // Inline every asset the bundle uses except the font subsets the file drops anyway.
      assetsInlineLimit: (asset) => !/\.woff2?$/.test(asset) || KEPT_FONTS.test(asset),
      rolldownOptions: {
        input: resolve(designDir, 'index.html'),
        // Module-level component wrappers keep everything they close over alive unless known pure;
        // `lazyRoute` is the cockpit's `lazy` with a load-error report.
        treeshake: { manualPureFunctions: PURE_FUNCTIONS },
        output: { codeSplitting: false },
      },
    },
  })
  const items = ((Array.isArray(output) ? output : [output]) as Rolldown.RolldownOutput[]).flatMap((o) => o.output)
  const html = items.find((i): i is Rolldown.OutputAsset => i.type === 'asset' && i.fileName.endsWith('.html'))
  const chunks = items.filter((i): i is Rolldown.OutputChunk => i.type === 'chunk')
  if (!html || chunks.length !== 1) throw new Error(`expected one page and one script, got ${chunks.map((c) => c.fileName).join(', ') || 'no script'}`)
  const css = items
    .filter((i): i is Rolldown.OutputAsset => i.type === 'asset' && i.fileName.endsWith('.css'))
    .map((a) => String(a.source))
    .join('\n')
  return { html: String(html.source), chunk: chunks[0]!, css }
}

/** Build ONE component's Workbench as a self-contained HTML file and write it (overwriting) to Assets. */
export async function buildDesignHtml(opts: { component: string; file: string; out?: string }): Promise<DesignHtmlResult> {
  // Pass one finds the modules the component really needs; pass two generates CSS for those only.
  const first = await buildPass(opts.file)
  const kept = Object.entries(first.chunk.modules)
    .filter(([id, info]) => info.renderedLength > 0 && !id.startsWith('\0') && /\.[cm]?[jt]sx?$/.test(id))
    .map(([id]) => id)
  const { chunk, css: rawCss } = await buildPass(opts.file, kept)
  const js = chunk.code
  const css = toContainerQueries(dropExternalFontFaces(rawCss)) + 'body{container-type:inline-size}'
  const page = inlineHtml(js, css, `${opts.component} — cezar design`)
  const leftover = /(?:src|href)=["']\.?\/?assets\/|url\(\s*['"]?\.?\/?assets\//.exec(page)
  if (leftover) throw new Error(`the single file still references an external asset near "${page.slice(leftover.index, leftover.index + 80)}"`)

  const path = resolveArtifactPath(opts.out ?? designHtmlFileName(opts.component))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, page)
  const bytes = Buffer.byteLength(page)
  return {
    path,
    bytes,
    gzipBytes: gzipSync(page).length,
    jsBytes: Buffer.byteLength(js),
    cssBytes: Buffer.byteLength(css),
    breakdown: sizeBreakdown(chunk.modules),
  }
}
