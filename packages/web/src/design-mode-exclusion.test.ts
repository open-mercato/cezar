import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'

import {
  createDesignViteConfig,
  defaultDesignCacheDir,
  LOOPBACK_ORIGIN_RE,
  matchScenarioFiles,
  parsePort,
} from '../design/vite.design.config'
import prodConfig from '../vite.config'

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')

describe('design mode config and production exclusion', () => {
  it('pins loopback host, strictPort, open: false, optimizeDeps entry, and per-worktree cacheDir', () => {
    const cfg = createDesignViteConfig({
      component: 'GithubMergeBox',
      port: 45123,
    })
    expect(cfg.server?.host).toBe('127.0.0.1')
    expect(cfg.server?.port).toBe(45123)
    expect(cfg.server?.strictPort).toBe(true)
    expect(cfg.server?.open).toBe(false)
    expect(cfg.cacheDir).toBe(defaultDesignCacheDir('GithubMergeBox'))
    expect(cfg.cacheDir).toContain('node_modules/.vite-design/githubmergebox')
    expect(cfg.optimizeDeps?.entries).toEqual([resolve(webDir, 'design/index.html')])
    expect(cfg.server?.cors).toEqual({ origin: LOOPBACK_ORIGIN_RE })
    expect(LOOPBACK_ORIGIN_RE.test('http://127.0.0.1:4321')).toBe(true)
    expect(LOOPBACK_ORIGIN_RE.test('http://localhost:5173')).toBe(true)
    expect(LOOPBACK_ORIGIN_RE.test('https://evil.example.com')).toBe(false)
  })

  it('accepts only integer --port values in 1–65535', () => {
    expect(parsePort('45123')).toBe(45123)
    expect(parsePort(' 8080 ')).toBe(8080)
    for (const bad of ['abc', '0', '65536', '-1', '80.5', '']) expect(parsePort(bad)).toBeNull()
  })

  it('matches scenario files by path and by readFileSync component: fallback', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cezar-design-match-'))
    try {
      const byPath = join(dir, 'github-merge-box.scenarios.tsx')
      const byComponent = join(dir, 'widget.scenarios.tsx')
      const unrelated = join(dir, 'other.scenarios.tsx')
      writeFileSync(byPath, `export default { component: 'GithubMergeBox', scenarios: [] }\n`)
      writeFileSync(byComponent, `export default { component: 'FancyMergePanel', scenarios: [] }\n`)
      writeFileSync(unrelated, `export default { component: 'StatusBadge', scenarios: [] }\n`)

      const files = [byPath, byComponent, unrelated]
      expect(matchScenarioFiles(files, 'GithubMergeBox', dir)).toEqual([byPath])
      expect(matchScenarioFiles(files, 'FancyMergePanel', dir)).toEqual([byComponent])
      expect(matchScenarioFiles(files, 'DoesNotExist', dir)).toEqual([])
      expect(matchScenarioFiles(files, undefined, dir)).toEqual(files)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails fast in the CLI when no scenario file matches the component filter', () => {
    const res = spawnSync(
      process.execPath,
      ['--import', 'tsx', resolve(webDir, 'design/cli.mjs'), 'NoSuchComponentXYZ'],
      { cwd: resolve(webDir, '../..'), encoding: 'utf8', timeout: 10_000 },
    )
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('No matching *.scenarios.tsx module found for "NoSuchComponentXYZ"')
  })

  it('excludes packages/web/design/ and *.scenarios.tsx from production vite build', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'cezar-web-prod-check-'))
    try {
      const result = await build({
        ...prodConfig,
        configFile: false,
        logLevel: 'silent',
        build: {
          ...prodConfig.build,
          outDir,
          emptyOutDir: true,
        },
      })
      const outputs = Array.isArray(result) ? result : [result]
      const moduleIds: string[] = []
      const fileNames: string[] = []
      for (const item of outputs) {
        if (!('output' in item)) continue
        for (const chunk of item.output) {
          fileNames.push(chunk.fileName)
          if (chunk.type === 'chunk') {
            moduleIds.push(...Object.keys(chunk.modules))
          }
        }
      }
      expect(fileNames.length).toBeGreaterThan(0)
      expect(fileNames.filter((name) => /scenarios|^design\//i.test(name))).toEqual([])
      expect(moduleIds.filter((id) => id.includes('/packages/web/design/') || id.endsWith('.scenarios.tsx'))).toEqual([])
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  }, 60_000)
})
