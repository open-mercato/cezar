import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { compile } from '@tailwindcss/node'
import { Scanner } from '@tailwindcss/oxide'
import { describe, expect, it } from 'vitest'

import { execFileSync } from 'node:child_process'
import { build, type Rolldown } from 'vite'

import { designHtmlFileName, dropExternalFontFaces, inlineHtml, isSideEffectFreeSource, lazyStubPlugin, narrowTailwindSources, singleEntryModule, toContainerQueries } from '../design/html-build'
import { findScenarioFiles, readScenarioMeta } from '../design/vite.design.config'

const srcDir = resolve(__dirname)
// Whole words of the id only (`uploading`, `failover` pass), and a negated one (`non-empty`) is fine.
const NON_PRIMARY_WORDS = new Set(['loading', 'skeleton', 'empty', 'error', 'errors', 'unavailable', 'fail', 'failed', 'failing', 'failure'])
// `no-data` and `zero-results` are empty, while `no-errors` negates a failure word and stays everyday.
const NOTHING_WORDS = new Set(['data', 'results', 'items', 'entries', 'content'])
function isNonPrimaryId(id: string): boolean {
  const words = id.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().split(/[^a-z0-9]+/)
  return words.some((w, i) => {
    const previous = words[i - 1] ?? ''
    if (NOTHING_WORDS.has(w)) return previous === 'no' || previous === 'zero'
    // Negated before (`no-errors`, `zero-errors`) or after (`error-free`).
    return NON_PRIMARY_WORDS.has(w) && !['no', 'non', 'not', 'zero'].includes(previous) && !['free', 'less'].includes(words[i + 1] ?? '')
  })
}
/** The module's own exported flag, so a comment or string that mentions it does not opt out. */
async function optsOut(file: string): Promise<boolean> {
  if (!readFileSync(file, 'utf8').includes('primaryStateIsEmptyOrError')) return false
  const mod = (await import(/* @vite-ignore */ file)) as { default?: { primaryStateIsEmptyOrError?: unknown } }
  return mod.default?.primaryStateIsEmptyOrError === true
}

describe('design single-file HTML build', () => {
  it('imports exactly one scenario file into the entries module', () => {
    const file = resolve(srcDir, 'routes/github/github-merge-box.scenarios.tsx')
    const code = singleEntryModule(file, srcDir)
    expect(code).toContain(`import mod from ${JSON.stringify(file)}`)
    expect(code).toContain('component: "GithubMergeBox"')
    expect(code).toContain('file: "routes/github/github-merge-box.scenarios.tsx"')
    expect(code).toContain('load: () => Promise.resolve(mod)')
    expect(code).not.toContain('import(')
  })

  it('turns width-only media queries into container queries and leaves the rest alone', () => {
    const css = '@media (width>=40rem){.a{x:1}}@media (min-width:768px) and (max-width:1023px){.b{x:1}}@media (hover:hover){.c{x:1}}@media (prefers-color-scheme:dark){.d{x:1}}@media not (width<48rem){.e{x:1}}'
    expect(toContainerQueries(css)).toBe(
      '@container (width>=40rem){.a{x:1}}@container (min-width:768px) and (max-width:1023px){.b{x:1}}@media (hover:hover){.c{x:1}}@media (prefers-color-scheme:dark){.d{x:1}}@container not (width<48rem){.e{x:1}}',
    )
  })

  it('keeps only inlined font faces', () => {
    const css = '@font-face{font-family:A;src:url(data:font/woff2;base64,AAAA)}@font-face{font-family:B;src:url(./assets/b.woff2)}.x{y:1}'
    expect(dropExternalFontFaces(css)).toBe('@font-face{font-family:A;src:url(data:font/woff2;base64,AAAA)}.x{y:1}')
  })

  it('builds the page from the shell with the script and stylesheet inlined', () => {
    const out = inlineHtml('const s="</script>";a<!--b', '.a{content:"</style>"}', 'Widget <x> & "y" — cezar design')
    expect(out).not.toContain('./assets/')
    expect(out).toContain('<div id="root"></div>')
    expect(out).toContain('<title>Widget &lt;x&gt; &amp; &quot;y&quot; — cezar design</title>')
    expect(out).toContain('<style>.a{content:"<\\/style>"}</style>')
    expect(out).toContain('<script type="module">const s="</\\u0073cript>";a<\\!--b</script>')
    expect(out.indexOf('<style>')).toBeLessThan(out.indexOf('</head>'))
    const opener = inlineHtml('const t="<script>",u="<SCRIPT";', '')
    expect(opener).toContain('const t="<\\u0073cript>",u="<\\u0053CRIPT";')
    expect(opener.match(/<script/gi)).toHaveLength(1)
    // Overlapping and nested openers cannot reassemble after the single pass.
    const nested = inlineHtml('x("<scr<script>ipt>","<</script>/script>","<!<!---->")', '')
    const body = nested.slice(nested.indexOf('<script type="module">') + 22, nested.lastIndexOf('</script>'))
    expect(body).not.toMatch(/<\/?script|<!--/i)
  })

  it('points Tailwind at the kept files only', () => {
    const css = '@import "tailwindcss";\n@import "tw-animate-css";\n@source "../../node_modules/x/*.js";\n.a{}'
    const out = narrowTailwindSources(css, ['/w/src/a.tsx', '/w/src/b.ts'])
    expect(out).toContain('@import "tailwindcss" source(none);')
    expect(out).not.toContain('node_modules/x')
    expect(out).toContain('@source "/w/src/a.tsx";')
    expect(out).toContain('@source "/w/src/b.ts";')
  })

  it('lists shallow sources first, so Tailwind scans every kept file', async () => {
    // Tailwind's scanner skips a listed file when a file from its parent folder is listed after it.
    const dir = mkdtempSync(join(tmpdir(), 'design-sources-'))
    try {
      mkdirSync(join(dir, 'routes', 'card'), { recursive: true })
      const deep = join(dir, 'routes', 'card', 'deep.tsx')
      const top = join(dir, 'routes', 'top.tsx')
      writeFileSync(deep, 'export const deep = "h-[18px]"')
      writeFileSync(top, 'export const top = "w-[22px]"')
      const css = narrowTailwindSources('@import "tailwindcss";', [deep, top])
      // `base` only resolves the tailwindcss import; the sources are absolute.
      const compiler = await compile(css, { base: srcDir, onDependency: () => undefined })
      const candidates = new Scanner({ sources: compiler.sources }).scan()
      expect(candidates).toContain('h-[18px]')
      expect(candidates).toContain('w-[22px]')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a left-out lazy import on every call, so a remount after a scenario switch keeps its fallback', async () => {
    // A second mount retries the import: resolving it to an empty module rendered `undefined` and blanked the page.
    const dir = mkdtempSync(join(tmpdir(), 'design-lazy-'))
    try {
      writeFileSync(join(dir, 'engine.js'), 'export const View = () => null\n')
      writeFileSync(join(dir, 'entry.js'), "export const load = () => import('./engine.js').then((module) => module.View)\n")
      const output = await build({
        configFile: false, root: dir, logLevel: 'silent', plugins: [lazyStubPlugin()],
        build: { write: false, minify: false, modulePreload: false, rolldownOptions: { input: join(dir, 'entry.js'), preserveEntrySignatures: 'strict', output: { format: 'es', codeSplitting: false } } },
      }) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[]
      const chunk = (Array.isArray(output) ? output : [output]).flatMap((o) => o.output).find((item) => item.type === 'chunk')!
      writeFileSync(join(dir, 'bundle.mjs'), chunk.code)
      // Run in Node itself, past vitest's module runner: the bundle is what the page runs.
      const mounts = "globalThis.window = new EventTarget(); const { load } = await import('./bundle.mjs'); for (let i = 0; i < 3; i++) console.log(await load().then(() => 'resolved', (error) => error.message))"
      const out = execFileSync(process.execPath, ['--input-type=module', '-e', mounts], { cwd: dir, encoding: 'utf8' }).trim().split('\n')
      expect(out).toEqual(Array(3).fill('Not included in the single-file design build (lazy-loaded code).'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('treats only cockpit script modules as side-effect free', () => {
    expect(isSideEffectFreeSource(resolve(srcDir, 'routes/github/github.tsx'))).toBe(true)
    expect(isSideEffectFreeSource(resolve(srcDir, 'styles/index.css'))).toBe(false)
    expect(isSideEffectFreeSource(resolve(srcDir, '../design/main.tsx'))).toBe(false)
    expect(isSideEffectFreeSource(resolve(srcDir, '../../../node_modules/react/index.js'))).toBe(false)
  })

  it('opens every scenario module on an everyday state, never loading, empty or error', async () => {
    const files = findScenarioFiles(srcDir)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      if (await optsOut(file)) continue
      const first = readScenarioMeta(file).scenarios?.[0]
      expect(first, file).toBeDefined()
      expect(isNonPrimaryId(first!.id), `${file}: ${first!.id}`).toBe(false)
    }
  })

  it('flags only whole non-primary words in a first scenario id', () => {
    for (const id of ['loading', 'empty', 'error', 'errors', 'publish-error', 'merge-unavailable', 'skeleton', 'fail', 'failing', 'checks-failed', 'emptyState', 'no-data', 'no-results', 'zero-data', 'zero-results']) expect(isNonPrimaryId(id), id).toBe(true)
    for (const id of ['ready', 'uploading', 'failover', 'non-empty-list', 'ready-no-errors', 'error-free', 'zero-errors', 'unavailableish', 'data-table', 'no-checks-needed']) expect(isNonPrimaryId(id), id).toBe(false)
  })

  it('opts out only through the exported module value', async () => {
    const flagged = resolve(srcDir, '../design/fixtures/opt-out-flagged.mjs')
    const mentioned = resolve(srcDir, '../design/fixtures/opt-out-mentioned.mjs')
    expect(await optsOut(flagged)).toBe(true)
    expect(await optsOut(mentioned)).toBe(false)
  })

  it('names the file after the component', () => {
    expect(designHtmlFileName('GithubMergeBox')).toBe('design-GithubMergeBox.html')
    expect(designHtmlFileName('a/b c')).toBe('design-a-b-c.html')
  })
})
