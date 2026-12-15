import { randomBytes } from 'node:crypto'
import { closeSync, linkSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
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

interface ParsedLock {
  pid: number
  token: string
}

function parseLockContent(raw: string): ParsedLock | null {
  const match = /^(\d+):([a-f0-9]+)$/.exec(raw.trim())
  if (!match) return null
  const pid = Number(match[1])
  if (!Number.isInteger(pid) || pid <= 0) return null
  return { pid, token: match[2]! }
}

const RECLAIM_STALE_MS = 10_000

/**
 * Acquire an exclusive non-blocking lock on the warm per-worktree cache dir.
 * Publishes `<pid>:<token>` atomically via temp file + `linkSync` so `.lock` is never empty;
 * treats empty/unparseable locks as held; serializes stale-lock reclaim behind `.lock.reclaim`
 * with re-verification (self-healing an orphaned `.lock.reclaim` older than 10s); falls back to
 * an ephemeral temp dir (removed on release) whenever the warm cache cannot be safely claimed;
 * and releases `.lock` only when it still matches our token.
 */
export function acquireDesignCacheDir(
  component?: string,
  opts?: { warmDir?: string; isPidAlive?: (pid: number) => boolean; now?: () => number },
): AcquiredDesignCacheDir {
  const warmDir = opts?.warmDir ?? defaultDesignCacheDir(component)
  const isPidAlive = opts?.isPidAlive ?? defaultIsPidAlive
  const now = opts?.now ?? Date.now
  mkdirSync(warmDir, { recursive: true })
  const lockPath = join(warmDir, '.lock')
  const reclaimPath = join(warmDir, '.lock.reclaim')
  const token = randomBytes(12).toString('hex')
  const payload = `${process.pid}:${token}`

  const tryPublishLock = (): boolean => {
    const tmpPath = join(warmDir, `.lock.tmp-${process.pid}-${token}`)
    writeFileSync(tmpPath, `${payload}\n`, { mode: 0o600 })
    try {
      linkSync(tmpPath, lockPath)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
      throw error
    } finally {
      try {
        unlinkSync(tmpPath)
      } catch {
        // Best-effort cleanup of temp link source.
      }
    }
  }

  const readLock = (): ParsedLock | null => {
    try {
      return parseLockContent(readFileSync(lockPath, 'utf8'))
    } catch {
      return null
    }
  }

  let locked = tryPublishLock()
  if (!locked) {
    const existing = readLock()
    // Empty or unparseable lock is treated as HELD, never stale.
    if (existing !== null && !isPidAlive(existing.pid)) {
      const tryAcquireReclaim = (): number | null => {
        try {
          return openSync(reclaimPath, 'wx')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null
          throw error
        }
      }
      let reclaimFd = tryAcquireReclaim()
      if (reclaimFd === null) {
        // Reclaim only wraps synchronous fs calls; an old .lock.reclaim is orphaned (e.g. SIGKILL).
        let orphaned = false
        try {
          orphaned = now() - statSync(reclaimPath).mtimeMs > RECLAIM_STALE_MS
        } catch {
          // Disappeared concurrently; retry once below.
          orphaned = true
        }
        if (orphaned) {
          try {
            unlinkSync(reclaimPath)
          } catch {
            // Another process may have already removed/replaced it.
          }
          reclaimFd = tryAcquireReclaim()
        }
      }
      if (reclaimFd !== null) {
        try {
          closeSync(reclaimFd)
          // Re-verify inside the serialized reclaim gate so two reclaimers can never delete a fresh live lock.
          const current = readLock()
          if (current !== null && current.pid === existing.pid && current.token === existing.token && !isPidAlive(current.pid)) {
            try {
              unlinkSync(lockPath)
            } catch {
              // Ignore ENOENT if released concurrently.
            }
            locked = tryPublishLock()
          }
        } finally {
          try {
            rmSync(reclaimPath, { force: true })
          } catch {
            // Best-effort cleanup.
          }
        }
      }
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
          if (readFileSync(lockPath, 'utf8').trim() === payload) {
            rmSync(lockPath, { force: true })
          }
        } catch {
          // Lock already gone or unreadable.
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

export interface ScenarioFileMeta {
  component: string
  scenarioCount?: number
  /** Top-level scenario ids and labels, read without importing so the switcher can search them. */
  scenarios?: Array<{ id: string; label: string; group?: string }>
  /** The module's `tags: [...]` literal. */
  tags?: string[]
}

/** The first `tags: ['a', 'b']` literal in a slice of module text. */
function readTagsLiteral(text: string): string[] | undefined {
  const m = /\btags\s*:\s*\[([^\]]*)\]/.exec(text)
  if (!m) return undefined
  return [...m[1]!.matchAll(/(['"])([^'"]+)\1/g)].map((t) => t[2]!)
}

/** An object literal's text at its own depth only: nested objects, arrays and calls are blanked out. */
function topLevelText(body: string): string {
  let depth = 0
  let quote: string | null = null
  let out = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!
    if (quote) {
      if (depth <= 1) out += ch
      if (ch === '\\') {
        if (depth <= 1) out += body[i + 1] ?? ''
        i += 1
      } else if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && body[i + 1] === '/') {
      const nl = body.indexOf('\n', i + 2)
      i = nl >= 0 ? nl : body.length
      continue
    }
    if (ch === '/' && body[i + 1] === '*') {
      const end = body.indexOf('*/', i + 2)
      i = end >= 0 ? end + 1 : body.length
      continue
    }
    if (ch === '{' || ch === '[' || ch === '(') depth += 1
    else if (ch === '}' || ch === ']' || ch === ')') depth -= 1
    else if (ch === "'" || ch === '"' || ch === '`') quote = ch
    if (depth <= 1) out += ch
  }
  return out
}

/** Index of the `)` closing a call whose arguments start at `from`, skipping strings and comments. */
function callEnd(src: string, from: number): number {
  let depth = 1
  let quote: string | null = null
  for (let i = from; i < src.length; i++) {
    const ch = src[i]!
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2)
      i = nl >= 0 ? nl : src.length
    } else if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end >= 0 ? end + 1 : src.length
    } else if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return src.length
}

/**
 * Extract the component name, scenario count and scenario ids/labels from a `*.scenarios.tsx`
 * file without importing it, so discovery stays instant and modules compile only when picked.
 */
export function readScenarioMeta(file: string): ScenarioFileMeta {
  let src = ''
  try {
    src = readFileSync(file, 'utf8')
  } catch {
    return { component: file }
  }
  // `defineScenarios(` or `defineScenarios<Data>(`; read everything after it so a decoy earlier in
  // the file (a helper's `scenarios: [`) is not mistaken for the module's list.
  const defMatch = /\bdefineScenarios\s*(?:<[\s\S]*?>)?\s*\(/.exec(src)
  const searchFrom = defMatch ? defMatch.index + defMatch[0].length : 0
  // Tags are read only inside the call, so a helper or another export after it is never the module's.
  const callStop = defMatch ? callEnd(src, searchFrom) : src.length
  const compMatch = /component:\s*['"]([^'"]+)['"]/.exec(src.slice(searchFrom)) ?? /component:\s*['"]([^'"]+)['"]/.exec(src)
  const component = compMatch?.[1] ?? file

  const scenariosMatch = /scenarios\s*:\s*\[/.exec(src.slice(searchFrom))
  if (!scenariosMatch) {
    const tags = readTagsLiteral(src.slice(searchFrom, callStop))
    return { component, ...(tags ? { tags } : {}) }
  }

  // Walk top-level `{ ... }` objects inside `scenarios: [ ... ]`, skipping strings and comments.
  let i = searchFrom + scenariosMatch.index + scenariosMatch[0].length
  let arrayDepth = 1
  let braceDepth = 0
  let count = 0
  let objectStart = -1
  const scenarios: Array<{ id: string; label: string; group?: string }> = []
  let quote: string | null = null
  while (i < src.length && arrayDepth > 0) {
    const ch = src[i]!
    const next = src[i + 1]
    if (quote) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      const nl = src.indexOf('\n', i + 2)
      i = nl >= 0 ? nl + 1 : src.length
      continue
    }
    if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2)
      i = end >= 0 ? end + 2 : src.length
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      i += 1
      continue
    }
    if (ch === '[' && braceDepth === 0) arrayDepth += 1
    else if (ch === ']' && braceDepth === 0) arrayDepth -= 1
    else if (ch === '{') {
      if (arrayDepth === 1 && braceDepth === 0) {
        count += 1
        objectStart = i
      }
      braceDepth += 1
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1)
      if (arrayDepth === 1 && braceDepth === 0 && objectStart >= 0) {
        // The scenario's own id/label come first in the object, before any nested data.
        const body = src.slice(objectStart, i)
        const id = /\bid:\s*(['"])([^'"]+)\1/.exec(body)?.[2]
        const label = /\blabel:\s*(['"`])((?:(?!\1).)+)\1/.exec(body)?.[2]
        // Only the scenario's own key: a `group` inside its data is not its group.
        const group = /(?:^|[,{\s])group:\s*(['"])((?:(?!\1).)+)\1/.exec(topLevelText(body))?.[2]
        if (id) scenarios.push({ id, label: label ?? id, ...(group ? { group } : {}) })
        objectStart = -1
      }
    }
    i += 1
  }
  // The module's own `tags` sits beside `scenarios`, never inside it (a scenario's data may hold a `tags` key).
  const tags = readTagsLiteral(src.slice(searchFrom, searchFrom + scenariosMatch.index)) ?? readTagsLiteral(src.slice(i, Math.max(i, callStop)))
  return { component, scenarioCount: count, ...(scenarios.length === count ? { scenarios } : {}), ...(tags ? { tags } : {}) }
}

/** JSON as a JS literal that is safe to splice into generated module code (no `<`, `>`, `/`, U+2028/9). */
export function jsLiteral(value: unknown): string {
  return JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/**
 * Every `*.scenarios.tsx` under `src/` as a lazy entry: discovery reads files as text, and
 * Vite compiles a module only when the switcher (or a frame) imports it.
 */
function designEntriesPlugin(): Plugin {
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
      const items = findScenarioFiles(srcDir).map((file) => {
        const meta = readScenarioMeta(file)
        const parts = [
          `component: ${jsLiteral(meta.component)}`,
          `file: ${jsLiteral(relative(srcDir, file).split(sep).join('/'))}`,
          ...(meta.scenarioCount !== undefined ? [`scenarioCount: ${jsLiteral(meta.scenarioCount)}`] : []),
          ...(meta.scenarios ? [`scenarios: ${jsLiteral(meta.scenarios)}`] : []),
          ...(meta.tags ? [`tags: ${jsLiteral(meta.tags)}`] : []),
          `load: () => import(${jsLiteral(file)}).then((m) => m.default)`,
        ]
        return `  { ${parts.join(', ')} }`
      })
      return `export const entries = [\n${items.join(',\n')}\n]\n`
    },
  }
}

export const LOOPBACK_ORIGIN_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/

export function createDesignViteConfig(opts: { component?: string; port: number; cacheDir?: string; scenarioFiles?: readonly string[] }): InlineConfig {
  const scenarioFiles = opts.scenarioFiles ?? findScenarioFiles(srcDir)
  const initial = opts.component ? matchScenarioFiles(scenarioFiles, opts.component, srcDir) : []
  return {
    configFile: false,
    root: appDir,
    base: '/',
    // One warm cache for every component: switching must never trigger a dependency re-optimize.
    cacheDir: opts.cacheDir ?? defaultDesignCacheDir(),
    // Crawl the design shell plus every scenario module so deps are pre-bundled once, up front;
    // the modules themselves are still compiled lazily, on first import.
    optimizeDeps: {
      entries: [resolve(designDir, 'index.html'), ...scenarioFiles],
    },
    plugins: [react(), tailwindcss(), designEntriesPlugin()],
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
      // Pre-transform the component the CLI named so its first frame does not wait on compilation.
      warmup: { clientFiles: [resolve(designDir, 'main.tsx'), ...initial] },
    },
  }
}
