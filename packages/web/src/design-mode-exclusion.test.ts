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
  jsLiteral,
  LOOPBACK_ORIGIN_RE,
  matchScenarioFiles,
  parsePort,
  readScenarioMeta,
} from '../design/vite.design.config'
import { groupOutputPaths, groupScenarios, pickGroups } from '../design/groups'
import prodConfig from '../vite.config'

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')

describe('design mode config and production exclusion', () => {
  it('pins loopback host, strictPort, open: false, one shared cacheDir and every scenario file as optimizeDeps entries', () => {
    const scenarioFiles = ['/x/src/a/github-merge-box.scenarios.tsx', '/x/src/b/other.scenarios.tsx']
    const cfg = createDesignViteConfig({
      component: 'GithubMergeBox',
      port: 45123,
      scenarioFiles,
    })
    expect(cfg.server?.host).toBe('127.0.0.1')
    expect(cfg.server?.port).toBe(45123)
    expect(cfg.server?.strictPort).toBe(true)
    expect(cfg.server?.open).toBe(false)
    // One cache for every component, so switching never re-optimizes dependencies.
    expect(cfg.cacheDir).toBe(defaultDesignCacheDir())
    expect(cfg.cacheDir).toContain('node_modules/.vite-design/all')
    expect(cfg.optimizeDeps?.entries).toEqual([resolve(webDir, 'design/index.html'), ...scenarioFiles])
    expect(cfg.server?.warmup?.clientFiles).toEqual([resolve(webDir, 'design/main.tsx'), scenarioFiles[0]])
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

  it('fails fast in the CLI when a capture names no matching component, or --patch has no --scenario', () => {
    const cli = (args: string[]) =>
      spawnSync(process.execPath, ['--import', 'tsx', resolve(webDir, 'design/cli.mjs'), ...args], {
        cwd: resolve(webDir, '../..'),
        encoding: 'utf8',
        timeout: 10_000,
      })
    const missing = cli(['NoSuchComponentXYZ', '--sheet', 'never.png'])
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('No matching *.scenarios.tsx module found for "NoSuchComponentXYZ"')

    const noScenario = cli(['GithubMergeBox', '--patch', '{"a":1}', '--sheet', 'never.png'])
    expect(noScenario.status).toBe(1)
    expect(noScenario.stderr).toContain('--scenario')

    const badJson = cli(['GithubMergeBox', '--scenario', 'ready', '--patch', '{nope', '--sheet', 'never.png'])
    expect(badJson.status).toBe(1)
  })

  it('lists a component\'s groups and refuses bad --group / --per-group / --list combinations', () => {
    const cli = (args: string[]) =>
      spawnSync(process.execPath, ['--import', 'tsx', resolve(webDir, 'design/cli.mjs'), ...args], {
        cwd: resolve(webDir, '../..'),
        encoding: 'utf8',
        timeout: 10_000,
      })
    const list = cli(['GithubMergeBox', '--list'])
    expect(list.status).toBe(0)
    expect(list.stdout).toMatch(/^GithubMergeBox · \d+ scenarios in \d+ groups/)
    expect(list.stdout).toContain('Blocked (--group blocked)')
    expect(list.stdout).toMatch(/\n {2}conflicts +/)

    const refusals: Array<[string[], string]> = [
      [['--category', 'github', '--group', 'blocked'], '--group and --per-group name one component'],
      [['--tag', 'card', '--per-group', '--sheet', 'never.png'], '--group and --per-group name one component'],
      [['GithubMergeBox', '--group', 'blocked', '--scenario', 'ready'], 'drop --scenario / --scenarios'],
      [['GithubMergeBox', '--group', 'nosuchgroup'], 'Unknown group "nosuchgroup" in GithubMergeBox. Groups: ready, blocked'],
      [['GithubMergeBox', '--per-group'], '--per-group needs --sheet <png> or --shot-dir <dir>'],
      [['GithubMergeBox', '--group', 'blocked', '--html'], '--html builds every scenario'],
      [['GithubMergeBox', '--per-group', '--html'], '--html builds every scenario'],
      [['GithubMergeBox', '--group', 'ready', '--group', 'blocked'], 'The gallery stacks one group'],
      [['--category', 'nosuchcategory', '--list'], 'No component matches --category nosuchcategory'],
      [['NoSuchComponentXYZ', '--list'], 'No matching *.scenarios.tsx module found for "NoSuchComponentXYZ"'],
    ]
    for (const [args, message] of refusals) {
      const run = cli(args)
      expect({ args, status: run.status }).toEqual({ args, status: 1 })
      expect(run.stderr).toContain(message)
    }
  }, 60_000)

  it('resolves --group names and names --per-group outputs', () => {
    const groups = groupScenarios([
      { id: 'a', label: 'A', group: 'Ready' },
      { id: 'b', label: 'B', group: 'Checks degraded' },
    ])
    expect(pickGroups(groups, ['checks-degraded', 'READY'], 'Box')).toEqual({ groups: [groups[1], groups[0]] })
    expect(pickGroups(groups, ['nope'], 'Box')).toEqual({ error: 'Unknown group "nope" in Box. Groups: ready, checks-degraded.' })
    const flat = groupScenarios<{ id: string; label: string; group?: string }>([{ id: 'a', label: 'A' }])
    expect(pickGroups(flat, [], 'Flat')).toEqual({
      error: 'Flat declares no scenario groups (a `group` on its scenarios).',
    })
    expect(groupOutputPaths({ sheet: 'shots/box.png' }, 'blocked')).toEqual({ sheet: 'shots/box-blocked.png' })
    expect(groupOutputPaths({ sheet: 'box' }, 'ready')).toEqual({ sheet: 'box-ready.png' })
    expect(groupOutputPaths({ shotDir: 'cells' }, 'ready')).toEqual({ shotDir: 'cells/ready' })
  })

  it('reads a generic defineScenarios<T>( call and skips a decoy scenarios: [ before it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cezar-design-meta-generic-'))
    try {
      const file = join(dir, 'generic.scenarios.tsx')
      writeFileSync(
        file,
        [
          "const helper = { component: 'Decoy', scenarios: [{ id: 'decoy', label: 'Decoy' }] }",
          'export default defineScenarios<Map<string, Array<{ id: string }>> | null>({',
          "  component: 'GenericWidget',",
          '  scenarios: [',
          "    { id: 'first', label: 'First' },",
          "    { id: 'second', label: 'Second' },",
          '  ],',
          '})',
        ].join('\n'),
      )
      expect(readScenarioMeta(file)).toEqual({
        component: 'GenericWidget',
        scenarioCount: 2,
        scenarios: [
          { id: 'first', label: 'First' },
          { id: 'second', label: 'Second' },
        ],
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads scenario ids and labels from a scenarios file without importing it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cezar-design-meta-'))
    try {
      const file = join(dir, 'widget.scenarios.tsx')
      writeFileSync(
        file,
        [
          "export default defineScenarios({",
          "  component: 'Widget',",
          '  scenarios: [',
          "    { id: 'ready', label: 'Ready', data: { nested: { id: 'inner', label: 'not a scenario' } } },",
          "    // { id: 'commented', label: 'Commented out' },",
          "    { id: 'error', label: \"Error ' quoted\", data: { list: [{ id: 'x' }] } },",
          '  ],',
          '})',
        ].join('\n'),
      )
      expect(readScenarioMeta(file)).toEqual({
        component: 'Widget',
        scenarioCount: 2,
        scenarios: [
          { id: 'ready', label: 'Ready' },
          { id: 'error', label: "Error ' quoted" },
        ],
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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

describe('jsLiteral', () => {
  it('escapes every character that could break out of generated module code, and round-trips', () => {
    const value = { component: 'Widget</script><!--', file: 'a/b\u2028c\u2029.tsx', tags: ['x>y'] }
    const literal = jsLiteral(value)
    expect(literal).not.toMatch(/[<>/\u2028\u2029]/)
    expect(new Function(`return ${literal}`)()).toEqual(value)
  })
})
