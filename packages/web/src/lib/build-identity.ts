// The cockpit's build vs the server's: a server left running across an in-place update serves the
// NEW files from disk while its own schemas are old, and a tab left open across a restart is the
// reverse. Both fail as opaque 400s ("Unrecognized key"), so name them once instead.

import { getApiBaseUrl } from '@open-mercato/cezar-api-client'

declare const __CEZ_WEB_BUILD__: string | undefined

/** Must match `BUILD_HEADER` in packages/cezar/src/server/build-identity.ts; the meta regex in `diskBuild` mirrors its `BUILD_META`. */
export const BUILD_HEADER = 'x-cezar-build'
/** Mirrors `DISK_BUILD_HEADER` / `SERVER_DISK_HEADER` there: the builds on disk now (item-c8c69a). */
export const DISK_BUILD_HEADER = 'x-cezar-disk-build'
export const SERVER_DISK_HEADER = 'x-cezar-server-disk'

/** What the server's headers say is on disk. `server` is null when the server is unstamped. */
export interface DiskBuildNote {
  web: string | null
  server: 'same' | 'changed' | null
}

/** Reads the disk headers off an API response. */
export function diskBuildFromHeaders(headers: Headers | undefined): DiskBuildNote {
  const server = headers?.get(SERVER_DISK_HEADER)
  return { web: headers?.get(DISK_BUILD_HEADER) ?? null, server: server === 'same' || server === 'changed' ? server : null }
}

/**
 * The judgement, pure. `probe`: the server is older than the page and its headers cannot say
 * whether its code moved, so read the shell on disk (the pre-c8c69a path).
 * A server rebuild wins over a web one: restarting serves the new web too.
 */
export function judgeBuildSkew(input: { page: string | null; server: string | null; disk: DiskBuildNote }): BuildSkew | 'probe' | null {
  const { page, server, disk } = input
  if (!page) return null
  if (disk.server === 'changed') return 'server'
  if (disk.web) {
    if (disk.web !== page) return 'page'
    // This page is the disk's build. An older boot build needs a restart only when the server
    // cannot vouch that its own code is unchanged (an in-place web-only rebuild).
    return server && server !== page && disk.server !== 'same' ? 'server' : null
  }
  if (!server || server === page) return null
  return 'probe'
}

/** `server`: the files on disk are this page's, the process is older — restart it.
 *  `page`: the server moved on and this page is the old one — reload it. */
export type BuildSkew = 'server' | 'page'

// Only a production build defines it (vite.config.ts `buildIdentity`): dev and tests stay silent.
let pageBuild: string | null = typeof __CEZ_WEB_BUILD__ === 'string' ? __CEZ_WEB_BUILD__ : null
let skew: BuildSkew | null = null
/** The server build last judged — one probe per distinct server build, never per response. */
let judged: string | null = null
const listeners = new Set<() => void>()

function publish(next: BuildSkew | null): void {
  if (next === skew) return
  skew = next
  for (const fn of listeners) fn()
}

export function subscribeBuildSkew(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function buildSkew(): BuildSkew | null {
  return skew
}

/** Where the server's own shell lives: under the API base, or null when the bundle is served from
 *  another origin than the service (`cez-api-base`) — then the two builds are independent. */
function serverShellUrl(): string | null {
  const base = getApiBaseUrl()
  if (!base) return '/'
  try {
    if (new URL(base, window.location.href).origin !== window.location.origin) return null
  } catch {
    return null
  }
  return `${base}/`
}

/** The build the shell on disk names right now — read from index.html, never from a cache. */
async function diskBuild(url: string, signal?: AbortSignal): Promise<string | null> {
  const res = await fetch(url, { cache: 'no-store', credentials: 'include', ...(signal ? { signal } : {}) })
  if (!res.ok) throw new Error('Cannot reach the cockpit')
  return /<meta\s+name="cezar-build"\s+content="([^"]+)"/.exec(await res.text())?.[1] ?? null
}

const RELOAD_ATTEMPT = 'cez:build-reload-from'

/** A manual reload came back to the same bundle: a CezarBot older than #2263 (iOS) / #2618 (Android)
 *  answers every page load from its own cached shell, and only a new app process asks cezar again. */
export function buildReloadWarning(): string | null {
  try {
    if (pageBuild && window.sessionStorage.getItem(RELOAD_ATTEMPT) === pageBuild) {
      return 'Refresh came back with the old page: this CezarBot keeps its own copy of it. Update CezarBot so Refresh works next time. For now, close CezarBot completely (swipe it away) and open it again.'
    }
  } catch { /* Storage is optional; reload never depends on it. */ }
  return null
}

/** Keep the working page on screen until the paired computer can serve a newer shell.
 *  A real reload, never a `?v=` navigation: only a reload sends `Cache-Control: max-age=0`, which is
 *  what lets CezarBot's relay proxy skip its cached shell (it keys the shell by server, not by URL). */
export async function reloadUpdatedPage(reload = () => window.location.reload()): Promise<void> {
  const shell = serverShellUrl()
  if (!shell) throw new Error('Cannot find the updated cockpit. Reopen this server and try again.')
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 15_000)
  try {
    const disk = await diskBuild(shell, controller.signal)
    if (!disk || disk === pageBuild) throw new Error('The updated cockpit is not ready. Try again after cezar finishes restarting.')
    try {
      if (pageBuild) window.sessionStorage.setItem(RELOAD_ATTEMPT, pageBuild)
    } catch { /* Do not clear cookies, pairing or the server's data store to refresh HTML. */ }
    reload()
  } finally {
    window.clearTimeout(timeout)
  }
}

/** Fed the build headers of every API response (api/client.ts). A pure comparison, and at most
 *  one `GET /` per server build when the headers alone cannot decide. */
export function noteServerBuild(serverBuild: string | null, disk: DiskBuildNote = { web: null, server: null }): void {
  if (!pageBuild) return
  const shell = serverShellUrl()
  if (!shell) return
  const verdict = judgeBuildSkew({ page: pageBuild, server: serverBuild, disk })
  if (verdict !== 'probe') {
    // Headers that say nothing (an error page without them) keep the last judgement.
    if (verdict === null && !serverBuild && !disk.web && !disk.server) return
    judged = null
    return publish(verdict)
  }
  if (serverBuild === judged) return
  judged = serverBuild
  const page = pageBuild
  void diskBuild(shell)
    .catch(() => null)
    .then((onDisk) => {
      if (judged !== serverBuild) return
      // The disk holds this page's build: only the process is behind. Anything else — the disk
      // matches the server, or neither — is fixed (or clarified) by loading the page again.
      publish(onDisk === page ? 'server' : 'page')
    })
}

/** The health payload's `build` (pushed on the local health topic): an idle cockpit makes no
 *  API request, so the headers alone would wait for the user's next click. */
export function noteHealthBuild(build: { web: string | null; diskWeb: string | null; server: 'same' | 'changed' | null } | undefined): void {
  if (build) noteServerBuild(build.web, { web: build.diskWeb, server: build.server })
}

/** Tests only: pretend this bundle was built as `id`, and forget every judgement. */
export function resetBuildIdentityForTest(id: string | null): void {
  pageBuild = id
  judged = null
  publish(null)
}
