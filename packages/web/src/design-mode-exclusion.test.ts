import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'

import { createDesignViteConfig, matchScenarioFiles } from '../design/vite.design.config'
import prodConfig from '../vite.config'

describe('design mode config and production exclusion', () => {
  it('pins loopback host, strictPort, open: false, and isolated cacheDir', () => {
    const cfg = createDesignViteConfig({
      component: 'GithubMergeBox',
      port: 45123,
      cacheDir: '/tmp/cezar-design-test-cache',
    })
    expect(cfg.server?.host).toBe('127.0.0.1')
    expect(cfg.server?.port).toBe(45123)
    expect(cfg.server?.strictPort).toBe(true)
    expect(cfg.server?.open).toBe(false)
    expect(cfg.cacheDir).toBe('/tmp/cezar-design-test-cache')
  })

  it('matches scenario files by path or component name', () => {
    const files = [
      '/repo/packages/web/src/routes/github/github-merge-box.scenarios.tsx',
      '/repo/packages/web/src/components/chip.scenarios.tsx',
    ]
    expect(matchScenarioFiles(files, 'GithubMergeBox', '/repo/packages/web/src')).toEqual([files[0]])
    expect(matchScenarioFiles(files, 'mergebox', '/repo/packages/web/src')).toEqual([files[0]])
    expect(matchScenarioFiles(files, undefined, '/repo/packages/web/src')).toEqual(files)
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
