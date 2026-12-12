import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { designHtmlFileName, dropExternalFontFaces, inlineHtml, isSideEffectFreeSource, narrowTailwindSources, singleEntryModule, toContainerQueries } from '../design/html-build'
import { findScenarioFiles, readScenarioMeta } from '../design/vite.design.config'

const srcDir = resolve(__dirname)
// Whole words of the id only (`uploading`, `failover` pass), and a negated one (`non-empty`) is fine.
const NON_PRIMARY_WORDS = new Set(['loading', 'skeleton', 'empty', 'error', 'unavailable', 'fail', 'failed'])
function isNonPrimaryId(id: string): boolean {
  const words = id.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().split(/[^a-z0-9]+/)
  return words.some((w, i) => NON_PRIMARY_WORDS.has(w) && !['no', 'non', 'not'].includes(words[i - 1] ?? ''))
}
const OPT_OUT = /\bprimaryStateIsEmptyOrError:\s*true\b/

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

  it('inlines the script and stylesheet and drops their external tags', () => {
    const html = '<html><head><script type="module" crossorigin src="./assets/index.js"></script><link rel="stylesheet" crossorigin href="./assets/index.css"></head><body><div id="root"></div></body></html>'
    const out = inlineHtml(html, 'const s="</script>";a<!--b', '.a{content:"</style>"}')
    expect(out).not.toContain('./assets/')
    expect(out).toContain('<style>.a{content:"<\\/style>"}</style>')
    expect(out).toContain('<script type="module">const s="<\\/script>";a<\\!--b</script>')
    expect(out.indexOf('<style>')).toBeLessThan(out.indexOf('</head>'))
  })

  it('points Tailwind at the kept files only', () => {
    const css = '@import "tailwindcss";\n@import "tw-animate-css";\n@source "../../node_modules/x/*.js";\n.a{}'
    const out = narrowTailwindSources(css, ['/w/src/a.tsx', '/w/src/b.ts'])
    expect(out).toContain('@import "tailwindcss" source(none);')
    expect(out).not.toContain('node_modules/x')
    expect(out).toContain('@source "/w/src/a.tsx";')
    expect(out).toContain('@source "/w/src/b.ts";')
  })

  it('treats only cockpit script modules as side-effect free', () => {
    expect(isSideEffectFreeSource(resolve(srcDir, 'routes/github/github.tsx'))).toBe(true)
    expect(isSideEffectFreeSource(resolve(srcDir, 'styles/index.css'))).toBe(false)
    expect(isSideEffectFreeSource(resolve(srcDir, '../design/main.tsx'))).toBe(false)
    expect(isSideEffectFreeSource(resolve(srcDir, '../../../node_modules/react/index.js'))).toBe(false)
  })

  it('opens every scenario module on an everyday state, never loading, empty or error', () => {
    const files = findScenarioFiles(srcDir)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      if (OPT_OUT.test(readFileSync(file, 'utf8'))) continue
      const first = readScenarioMeta(file).scenarios?.[0]
      expect(first, file).toBeDefined()
      expect(isNonPrimaryId(first!.id), `${file}: ${first!.id}`).toBe(false)
    }
  })

  it('flags only whole non-primary words in a first scenario id', () => {
    for (const id of ['loading', 'empty', 'error', 'publish-error', 'merge-unavailable', 'skeleton', 'fail', 'checks-failed', 'emptyState']) expect(isNonPrimaryId(id), id).toBe(true)
    expect(OPT_OUT.test("defineScenarios({ component: 'ErrorBanner', primaryStateIsEmptyOrError: true, scenarios: [] })")).toBe(true)
    for (const id of ['ready', 'uploading', 'failover', 'non-empty-list', 'errors-hidden', 'ready-no-errors', 'unavailableish']) expect(isNonPrimaryId(id), id).toBe(false)
  })

  it('names the file after the component', () => {
    expect(designHtmlFileName('GithubMergeBox')).toBe('design-GithubMergeBox.html')
    expect(designHtmlFileName('a/b c')).toBe('design-a-b-c.html')
  })
})
