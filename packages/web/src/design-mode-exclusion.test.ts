import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'

import {
  acquireDesignCacheDir,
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

  it('locks the warm cacheDir, falls back to ephemeral when held, and reclaims stale locks', () => {
    const warmDir = mkdtempSync(join(tmpdir(), 'cezar-design-warm-'))
    try {
      const first = acquireDesignCacheDir('GithubMergeBox', { warmDir, isPidAlive: () => true })
      expect(first.ephemeral).toBe(false)
      expect(first.cacheDir).toBe(warmDir)
      expect(existsSync(join(warmDir, '.lock'))).toBe(true)

      // Held by live PID -> ephemeral fallback, cleaned up on release
      const second = acquireDesignCacheDir('GithubMergeBox', { warmDir, isPidAlive: () => true })
      expect(second.ephemeral).toBe(true)
      expect(second.cacheDir).not.toBe(warmDir)
      expect(existsSync(second.cacheDir)).toBe(true)
      second.release()
      expect(existsSync(second.cacheDir)).toBe(false)

      // Dead PID -> stale lock is reclaimed
      const third = acquireDesignCacheDir('GithubMergeBox', { warmDir, isPidAlive: () => false })
      expect(third.ephemeral).toBe(false)
      expect(third.cacheDir).toBe(warmDir)

      // release() must not delete a lock now owned by another token
      first.release()
      expect(existsSync(join(warmDir, '.lock'))).toBe(true)

      third.release()
      expect(existsSync(join(warmDir, '.lock'))).toBe(false)
    } finally {
      rmSync(warmDir, { recursive: true, force: true })
    }
  })

  it('treats an empty or unparseable .lock as held and does not unlink it', () => {
    const warmDir = mkdtempSync(join(tmpdir(), 'cezar-design-empty-lock-'))
    try {
      const lockPath = join(warmDir, '.lock')
      writeFileSync(lockPath, '')
      const emptyAttempt = acquireDesignCacheDir('GithubMergeBox', { warmDir, isPidAlive: () => false })
      expect(emptyAttempt.ephemeral).toBe(true)
      expect(existsSync(lockPath)).toBe(true)
      emptyAttempt.release()

      writeFileSync(lockPath, 'not-a-valid-lock\n')
      const badAttempt = acquireDesignCacheDir('GithubMergeBox', { warmDir, isPidAlive: () => false })
      expect(badAttempt.ephemeral).toBe(true)
      expect(readFileSync(lockPath, 'utf8')).toBe('not-a-valid-lock\n')
      badAttempt.release()
    } finally {
      rmSync(warmDir, { recursive: true, force: true })
    }
  })

  it('falls back to ephemeral without unlinking .lock when another reclaimer holds .lock.reclaim', () => {
    const warmDir = mkdtempSync(join(tmpdir(), 'cezar-design-reclaim-race-'))
    try {
      const lockPath = join(warmDir, '.lock')
      const reclaimPath = join(warmDir, '.lock.reclaim')
      writeFileSync(lockPath, '999999:deadbeef0123\n')
      writeFileSync(reclaimPath, '')

      const racing = acquireDesignCacheDir('GithubMergeBox', { warmDir, isPidAlive: () => false })
      expect(racing.ephemeral).toBe(true)
      expect(readFileSync(lockPath, 'utf8')).toBe('999999:deadbeef0123\n')
      racing.release()
    } finally {
      rmSync(warmDir, { recursive: true, force: true })
    }
  })

  it('self-heals an orphaned .lock.reclaim older than 10s and reclaims the warm cache', () => {
    const warmDir = mkdtempSync(join(tmpdir(), 'cezar-design-reclaim-orphan-'))
    try {
      const lockPath = join(warmDir, '.lock')
      const reclaimPath = join(warmDir, '.lock.reclaim')
      writeFileSync(lockPath, '999999:deadbeef0123\n')
      writeFileSync(reclaimPath, '')
      const old = new Date(Date.now() - 20_000)
      utimesSync(reclaimPath, old, old)

      const healed = acquireDesignCacheDir('GithubMergeBox', { warmDir, isPidAlive: () => false })
      expect(healed.ephemeral).toBe(false)
      expect(healed.cacheDir).toBe(warmDir)
      expect(existsSync(reclaimPath)).toBe(false)
      healed.release()
      expect(existsSync(lockPath)).toBe(false)
    } finally {
      rmSync(warmDir, { recursive: true, force: true })
    }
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
