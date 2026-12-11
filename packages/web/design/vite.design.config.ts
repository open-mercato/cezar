import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { type InlineConfig, type Plugin } from 'vite'

const designDir = dirname(fileURLToPath(import.meta.url))
const appDir = resolve(designDir, '..')
const packagesDir = resolve(appDir, '..')
const repoRoot = resolve(packagesDir, '..')
const srcDir = resolve(appDir, 'src')

export function findScenarioFiles(dir: string = srcDir): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) out.push(...findScenarioFiles(full))
    else if (entry.name.endsWith('.scenarios.tsx')) out.push(full)
  }
  return out.sort()
}

/** A `--port` value as a TCP port, or `null` when it is not an integer in 1–65535. */
export function parsePort(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null
  const port = Number(raw)
  return port >= 1 && port <= 65535 ? port : null
}

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function defaultDesignCacheDir(component?: string): string {
  const slug = component ? normalizeName(component) || 'all' : 'all'
  return resolve(repoRoot, 'node_modules', '.vite-design', slug)
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export interface AcquiredDesignCacheDir {
  cacheDir: string
  ephemeral: boolean
  release: () => void
}

/**
 * Acquire an exclusive non-blocking lock on the warm per-worktree cache dir.
 * Reclaims stale locks left by dead PIDs; falls back to an ephemeral temp dir
 * (removed on release) when another live process holds the warm cache.
 */
export function acquireDesignCacheDir(
  component?: string,
  opts?: { warmDir?: string; isPidAlive?: (pid: number) => boolean },
): AcquiredDesignCacheDir {
  const warmDir = opts?.warmDir ?? defaultDesignCacheDir(component)
  const isPidAlive = opts?.isPidAlive ?? defaultIsPidAlive
  mkdirSync(warmDir, { recursive: true })
  const lockPath = join(warmDir, '.lock')

  const tryCreateLock = (): boolean => {
    try {
      const fd = openSync(lockPath, 'wx')
      try {
        writeFileSync(fd, `${process.pid}\n`)
      } finally {
        closeSync(fd)
      }
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    }
  }

  let locked = tryCreateLock()
  if (!locked) {
    let holderPid = Number.NaN
    try {
      holderPid = Number(readFileSync(lockPath, 'utf8').trim())
    } catch {
      // Lock disappeared or unreadable; fall through to reclaim attempt.
    }
    if (!isPidAlive(holderPid)) {
      try {
        unlinkSync(lockPath)
      } catch {
        // Another process may have already removed/replaced it.
      }
      locked = tryCreateLock()
    }
  }

  if (locked) {
    let released = false
    return {
      cacheDir: warmDir,
      ephemeral: false,
      release: () => {
        if (released) return
        released = true
        try {
          rmSync(lockPath, { force: true })
        } catch {
          // Best-effort cleanup.
        }
      },
    }
  }

  const ephemeralDir = mkdtempSync(join(tmpdir(), 'cezar-design-vite-'))
  let released = false
  return {
    cacheDir: ephemeralDir,
    ephemeral: true,
    release: () => {
      if (released) return
      released = true
      try {
        rmSync(ephemeralDir, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup.
      }
    },
  }
}

export function matchScenarioFiles(files: readonly string[], filter?: string, baseDir: string = srcDir): string[] {
  const needle = filter ? normalizeName(filter) : ''
  if (!needle) return [...files]
  return files.filter((file) => {
    const rel = relative(baseDir, file)
    if (normalizeName(rel).includes(needle)) return true
    try {
      const src = readFileSync(file, 'utf8')
      const match = src.match(/component:\s*['"]([^'"]+)['"]/)
      return match ? normalizeName(match[1]!).includes(needle) : false
    } catch {
      return false
    }
  })
}

function designEntriesPlugin(filter?: string): Plugin {
  const virtualId = 'virtual:cezar-design-entries'
  const resolvedId = `\0${virtualId}`
  return {
    name: 'cezar-design-entries',
    resolveId(id) {
      if (id === virtualId) return resolvedId
      return null
    },
    load(id) {
      if (id !== resolvedId) return null
      const matched = matchScenarioFiles(findScenarioFiles(srcDir), filter, srcDir)
      const imports = matched.map((f, i) => `import m${i} from ${JSON.stringify(f)}`).join('\n')
      const list = matched.map((_, i) => `m${i}`).join(', ')
      return `${imports}\nexport const modules = [${list}]\n`
    },
  }
}

export const LOOPBACK_ORIGIN_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/

export function createDesignViteConfig(opts: { component?: string; port: number; cacheDir?: string }): InlineConfig {
  return {
    configFile: false,
    root: appDir,
    base: '/',
    cacheDir: opts.cacheDir ?? defaultDesignCacheDir(opts.component),
    // Crawl ONLY the design shell so Vite never pre-bundles unrelated cockpit routes or heavy deps.
    optimizeDeps: {
      entries: [resolve(designDir, 'index.html')],
    },
    plugins: [react(), tailwindcss(), designEntriesPlugin(opts.component)],
    resolve: {
      alias: {
        '@': srcDir,
        '@open-mercato/cezar-api-client': resolve(packagesDir, 'api-client/src/index.ts'),
      },
    },
    server: {
      host: '127.0.0.1',
      port: opts.port,
      strictPort: true,
      open: false,
      // Allow embedding & HMR from the cockpit on any loopback origin (never external origins).
      cors: { origin: LOOPBACK_ORIGIN_RE },
    },
  }
}
