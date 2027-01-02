import { createElement, lazy, useEffect, useState, type ComponentType, type LazyExoticComponent } from 'react'
import { useLocation } from 'react-router'

import {
  attachmentCountBucket,
  PALETTE_DISMISS_VIEWS,
  PALETTE_KINDS,
  PALETTE_MODES,
  TASK_SWITCH_WAYS,
  taskCommandLabel,
  TELEMETRY_ROUTE_SEGMENTS,
  type AddProjectDialog,
  type MessageSurface,
  type SkillsUpdateDropOutcome,
  type StartOption,
  type TelemetryErrorInput,
  type TelemetryEventInput,
} from '@open-mercato/cezar-api-client'

import { useHealth, useProjects } from '@/api/queries'
import { onDangerToast } from '@/components/ui/toaster'
import { recentFailedRequest, type FailedRequest } from '@/lib/failed-request'
import { SID_HEADER, sid } from '@/lib/sid'
import { reloadForStaleBuild } from '@/lib/stale-build'

/**
 * Cockpit half of the opt-in telemetry (`packages/cezar/src/telemetry.ts`, docs/telemetry.md). The
 * worker sends no CORS headers, so the browser reports through `/api/v1/telemetry/*`; the server
 * drops everything until the user opted in (`components/telemetry-consent.tsx`). Fire-and-forget: never awaited, never throws.
 *
 * Every error report is ONE wide event (https://loggingsucks.com/): the page, the session, the
 * client and the build it runs, as flat `context` keys — never a bare message. The server relay
 * adds its half (its version, whether this page's bundle is still the one being served).
 */

type ContextValue = string | number | boolean | null
type Context = Record<string, ContextValue>

function send(path: string, body: unknown): void {
  // Unit tests stub `fetch` and count its calls; telemetry must not be one of them (the server
  // drops test-run telemetry too).
  if (import.meta.env.MODE === 'test') return
  try {
    void fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [SID_HEADER]: sid() },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {})
  } catch {
    // telemetry must never break the app
  }
}

/** Any relayed event; the server enforces each event's closed label set. */
export function sendTelemetryEvent(body: TelemetryEventInput): void {
  send('/api/v1/telemetry/event', body)
}

/** A message the user sent to an agent, labelled with where they sent it from. Call it after
 *  the send succeeded, never before — a failed send is not a sent message. */
export function trackMessageSent(surface: Exclude<MessageSurface, 'cli'>): void {
  send('/api/v1/telemetry/event', { event: 'message_sent', label: surface })
}

/** Design Mode was switched on in a task's Preview (switching it off is not counted). */
export function trackDesignModeEnabled(how: 'button' | 'shortcut'): void {
  send('/api/v1/telemetry/event', { event: 'design_mode_enabled', label: how })
}

/** The new-task start-time menu (the arrow beside Send) was opened. */
export function trackScheduleMenuOpened(): void {
  send('/api/v1/telemetry/event', { event: 'schedule_menu_opened', label: 'new_task' })
}

/** The user picked a start option in that menu. */
export function trackStartOptionPicked(option: StartOption): void {
  send('/api/v1/telemetry/event', { event: 'start_option_picked', label: option })
}

/** A task was scheduled from the composer — after the server accepted it. */
export function trackTaskScheduled(kind: 'at' | 'usage_reset'): void {
  send('/api/v1/telemetry/event', { event: 'task_scheduled', label: kind })
}

/** A review comment added on the Changes tab's diff, after it was accepted (a duplicate the
 *  store refuses is not counted). */
export function trackDiffCommentAdded(kind: 'single_line' | 'multi_line'): void {
  send('/api/v1/telemetry/event', { event: 'diff_comment_added', label: kind })
}

/** A sent message carried attachments (telemetry 7054e5f2) — only the count's bucket, after the
 *  send landed. */
export function trackAttachmentsSent(count: number): void {
  if (count < 1) return
  send('/api/v1/telemetry/event', { event: 'attachments_sent', label: attachmentCountBucket(count) })
}

/** A send that hit an expired staged upload, after the automatic re-stage and resend settled. */
export function trackAttachmentsRestaged(outcome: 'recovered' | 'failed'): void {
  send('/api/v1/telemetry/event', { event: 'attachments_restaged', label: outcome })
}

/** One of the "Add project" dialogs was opened (New project, Clone from GitHub, Open local folder). */
export function trackAddProjectOpened(dialog: AddProjectDialog): void {
  send('/api/v1/telemetry/event', { event: 'add_project_opened', label: dialog })
}

/** A skills-update apply got no answer; how following the server's state ended. A `recovered`
 *  drop shows no error, so this is the only signal it happened (telemetry edd8c83e). */
export function trackSkillsUpdateApplyDropped(outcome: SkillsUpdateDropOutcome): void {
  send('/api/v1/telemetry/event', { event: 'skills_update_apply_dropped', label: outcome })
}

// ---- the palettes (spec 2026-10-17-task-palette) ---------------------------------------------

export type PaletteKind = (typeof PALETTE_KINDS)[number]
export type TaskSwitchWay = (typeof TASK_SWITCH_WAYS)[number]
export type PaletteMode = (typeof PALETTE_MODES)[number]
export type PaletteDismissView = (typeof PALETTE_DISMISS_VIEWS)[number]

/** ⌘K or ⌘P opened — once per opening, not per re-scope. */
export function trackPaletteOpened(kind: PaletteKind): void {
  send('/api/v1/telemetry/event', { event: 'palette_opened', label: kind })
}

/** Moved to another task from a palette, and how. */
export function trackTaskSwitched(way: TaskSwitchWay): void {
  send('/api/v1/telemetry/event', { event: 'task_switched', label: way })
}

/** The search modes one palette session used, sent once each when it closes. */
export function trackPaletteModes(modes: Iterable<PaletteMode>): void {
  for (const mode of modes) send('/api/v1/telemetry/event', { event: 'palette_mode_used', label: mode })
}

/** Closed with nothing chosen — the view it was in. */
export function trackPaletteDismissed(view: PaletteDismissView): void {
  send('/api/v1/telemetry/event', { event: 'palette_dismissed', label: view })
}

/** A command got (or lost) a shortcut. Commands telemetry does not name are not sent. */
export function trackShortcutRebound(commandId: string): void {
  const label = taskCommandLabel(commandId)
  if (label) send('/api/v1/telemetry/event', { event: 'shortcut_rebound', label })
}

/**
 * How a palette session searched — its SHAPE, never the text. `query` is what is searched, prefix
 * already stripped; `mode` is the prefix mode the palette actually put in effect (`paletteMode`),
 * absent where none was (⌘K has no prefixes; ⌘P's default list). Deriving it from the palette's
 * own mode, not from the raw text, is what keeps `>` with no task open counted as the task search
 * it really is. An empty query is not a search: ⌘P pre-fills a bare `@` itself.
 */
export function searchModes(query: string, mode?: 'tasks' | 'commands' | 'files'): PaletteMode[] {
  const rest = query.trim().toLowerCase()
  if (rest === '') return []
  const modes: PaletteMode[] = mode ? [mode] : []
  // A file search's `#1482` is a path fragment, not a reference.
  if (mode === 'files') return modes
  if (/^(?:(?:pr|issue)\s*)?#?\d{1,7}$/.test(rest)) modes.push('pr_number')
  if (/\bauto/.test(rest)) modes.push('automation')
  return modes
}

/**
 * Summed counts, flushed as one event per (event, label) with `value` — a shortcut can fire many
 * times a minute, and the tracking guide asks for one request per batch rather than per press.
 * Flushes on its timer, and when the tab is hidden or unloads, so a closing tab loses nothing.
 */
export function createCountBatch(
  sendCount: (event: string, label: string, value: number) => void,
  intervalMs = 60_000,
): { add: (event: string, label: string) => void; flush: () => void } {
  const counts = new Map<string, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    for (const [key, value] of counts) {
      const [event, label] = key.split('\u0000') as [string, string]
      // The relay caps a batch at 1000; a minute of more is split rather than dropped.
      for (let left = value; left > 0; left -= 1000) sendCount(event, label, Math.min(left, 1000))
    }
    counts.clear()
  }
  return {
    add: (event, label) => {
      const key = `${event}\u0000${label}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
      timer ??= setTimeout(flush, intervalMs)
    },
    flush,
  }
}

const commandCounts = createCountBatch((event, label, value) =>
  send('/api/v1/telemetry/event', { event, label, value }),
)
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', commandCounts.flush)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') commandCounts.flush()
  })
}

/** A task command ran — from the palette or from its shortcut. Batched (`createCountBatch`). */
export function countTaskCommand(commandId: string, source: 'palette' | 'shortcut'): void {
  const label = taskCommandLabel(commandId)
  if (!label) return
  commandCounts.add(source === 'palette' ? 'task_command_run' : 'task_shortcut_used', label)
}

/** Whether a pathname is a page the user actually sees. Everything else outside these roots is
 *  a legacy flat URL that redirects into a project (`/` → `/p/<boot>/`) — counting it would put
 *  a phantom step before every real one. Bare `/settings/global` is one of those redirects: it
 *  lands on the first global section (spec 2026-10-13-unified-settings). */
export function isCanonicalRoute(pathname: string): boolean {
  return (
    pathname.startsWith('/p/') ||
    pathname === '/tasks' ||
    pathname === '/dashboard' ||
    pathname.startsWith('/settings/global/')
  )
}

/** One `page_viewed` per navigation, labelled with the route's shape (see `routeShape`). */
export function trackPage(route: string): void {
  send('/api/v1/telemetry/page', { route })
}

/** Every segment outside the contract's vocabulary — a project slug, a run id, a PR number, a
 *  workflow or skill name — is the user's data and becomes `:param`, so a reported route is the
 *  route's SHAPE and never identifies a project or a task. */
const ROUTE_SEGMENTS = new Set(TELEMETRY_ROUTE_SEGMENTS)

export function routeShape(pathname: string): string {
  const shape = pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => (ROUTE_SEGMENTS.has(segment) ? segment : ':param'))
    .join('/')
  return `/${shape}`
}

function engine(ua: string): string {
  if (/Firefox\//.test(ua)) return 'gecko'
  if (/Chrom(e|ium)\/|Edg\//.test(ua)) return 'chromium'
  if (/AppleWebKit\//.test(ua)) return 'webkit'
  return 'other'
}

function os(ua: string): string {
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios'
  if (/Android/.test(ua)) return 'android'
  if (/Mac OS X|Macintosh/.test(ua)) return 'macos'
  if (/Windows/.test(ua)) return 'windows'
  if (/Linux/.test(ua)) return 'linux'
  return 'other'
}

/** The bundle this page was loaded from — `index-<hash>.js`. This module is statically imported
 *  by the app root, so it rides the entry chunk; the server compares it with what it serves now. */
function entryAsset(): string | null {
  try {
    const file = new URL(import.meta.url).pathname.split('/').pop() ?? ''
    return /^[\w.-]+\.js$/.test(file) ? file : null
  } catch {
    return null
  }
}

/** What the session has done so far — kept current by `<Telemetry />`. */
const session = {
  route: routeShape(typeof window === 'undefined' ? '/' : window.location.pathname),
  previousRoute: null as string | null,
  routeEnteredAt: 0,
  navigations: 0,
  errors: 0,
  serverVersion: null as string | null,
  latestVersion: null as string | null,
}

/** `desktop` inside the Tauri shell, `browser` otherwise. The shell's init script stamps
 *  `window.__CEZ_DESKTOP__` and `<html data-cez-desktop>` on every page it shows (packages/desktop
 *  `INIT_SCRIPT`) — the same flag the title strip reads; Tauri's own IPC global is the fallback
 *  for a shell that predates the stamp. */
export function clientSurface(): 'desktop' | 'browser' {
  if ('__CEZ_DESKTOP__' in window || document.documentElement.dataset.cezDesktop) return 'desktop'
  return '__TAURI_INTERNALS__' in window ? 'desktop' : 'browser'
}

function wideContext(extra: Context = {}): Context {
  const ua = navigator.userAgent
  const now = performance.now()
  return {
    ...extra,
    'page.route': session.route,
    'page.previous_route': session.previousRoute,
    'page.time_on_route_s': Math.round((now - session.routeEnteredAt) / 1000),
    'session.age_s': Math.round(now / 1000),
    'session.navigations': session.navigations,
    'session.errors': session.errors,
    'client.surface': clientSurface(),
    'client.engine': engine(ua),
    'client.os': os(ua),
    'client.online': navigator.onLine,
    'client.visibility': document.visibilityState,
    'client.viewport_w': window.innerWidth,
    'build.entry': entryAsset(),
    'build.server_version_at_load': session.serverVersion,
    'build.update_available':
      session.latestVersion !== null && session.latestVersion !== session.serverVersion,
  }
}

/** Browser notices that arrive as `window.error` but are not failures: the ResizeObserver
 *  "loop" message means a resize callback caused another layout in the same frame, and the
 *  browser deferred the rest to the next one — nothing broke, and every chart and virtualized
 *  list triggers it. Reporting it buries real errors. */
const BENIGN_MESSAGES = [/^ResizeObserver loop (limit exceeded|completed with undelivered notifications)/]

export function isBenignError(message: string): boolean {
  return BENIGN_MESSAGES.some((re) => re.test(message))
}

/** A `window.error` cezar's code cannot have thrown, matched on signatures only: the browser's
 *  masked "Script error." of a cross-origin script (the bundle is same-origin, e3f14c69), a wallet
 *  extension's injected `window.ethereum` (62a6f399), and React losing a DOM node that page
 *  translation replaced (f09eb833, 07d1d922, 1ee275a9) — only while the page IS translated. */
export function isForeignError(
  event: { message?: string; filename?: string; error?: unknown },
  root: Element = document.documentElement,
): boolean {
  const message = event.message ?? ''
  if (message === 'Script error.' && !event.filename && !event.error) return true
  if (isExtensionError(event.error) || isInlineScriptError(event.error)) return true
  // The thrown error's own words where there is one; the event's message adds an engine prefix.
  const text = event.error instanceof Error ? `${event.error.name}: ${event.error.message}` : message
  if (/\bwindow\.ethereum\b/.test(text)) return true
  return (
    /\btranslated-(ltr|rtl)\b/.test(root.className) &&
    /NotFoundError: (Failed to execute '(removeChild|insertBefore)' on 'Node'|Node\.(removeChild|insertBefore):)/.test(text)
  ) || isWebKitDetachedNode(event.error, text)
}

/** WebKit's wording of React losing a DOM node (iOS Safari translation, reader or extensions
 *  rewrite the tree): the message names no method, so the native top frame is the signature
 *  (598e7390, 44b19e24). */
function isWebKitDetachedNode(error: unknown, text: string): boolean {
  if (!/^NotFoundError: The object can not be found here\.?$/.test(text)) return false
  const stack = error instanceof Error ? error.stack : undefined
  return /^(insertBefore|removeChild)@\[native code\]/.test((stack ?? '').trimStart())
}

/** An error whose every stack frame sits in the HTML document itself — an inline script. cezar's
 *  bundle only ever runs from a script file, so these frames belong to something injected into
 *  the page, e.g. an iOS Safari extension (604fe9c6, c5d4be31). */
export function isInlineScriptError(error: unknown): boolean {
  const stack = error instanceof Error ? error.stack : undefined
  if (!stack) return false
  const frames = stack.split('\n').filter((line) => STACK_FRAME.test(line))
  return (
    frames.length > 0 &&
    frames.every((frame) => {
      const url = frame.replace(/^\s+at\s+(?:.*\()?/, '').replace(/^[^\s@]*@/, '').replace(/\)?\s*$/, '')
      return !/\[native code\]/.test(url) && !/\.(?:m?js|tsx?)(?::\d+){0,2}$/.test(url) && /:\d+:\d+$/.test(url)
    })
  )
}

const EXTENSION_URL = /\b(?:chrome|moz|safari-web)-extension:\/\//
// A V8 frame (`    at fn (url:1:2)`) or a SpiderMonkey/JavaScriptCore one (`fn@url:1:2`).
const STACK_FRAME = /^\s+at\s|^[^\s@]*@\S+:\d+:\d+$/

/** An error every stack frame of which is a browser extension's own script (e2eba2e1) — one
 *  cezar frame anywhere keeps it, since cezar may have called into the extension. */
export function isExtensionError(error: unknown): boolean {
  const stack = error instanceof Error ? error.stack : undefined
  if (!stack) return false
  const frames = stack.split('\n').filter((line) => STACK_FRAME.test(line))
  return frames.length > 0 && frames.every((frame) => EXTENSION_URL.test(frame))
}

/** Whether something other than the browser replaced `window.fetch` — extensions inject such
 *  wrappers into the page; cezar never does. */
function isFetchWrapped(): boolean {
  try {
    return typeof window.fetch !== 'function' || !/\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(window.fetch))
  } catch {
    return true
  }
}

/**
 * An unhandled rejection cezar's code did not leave: an `AbortError` while a foreign wrapper owns
 * `window.fetch` (45c6cc99, a4d1471e). Every cezar caller handles its aborted fetch, but a wrapper
 * that forks the promise (`p.then(…)`) or listens on the signal rejects its own copy unhandled,
 * carrying the stack of whoever called `abort()`. With the native `fetch` it is still reported.
 */
export function isForeignRejection(reason: unknown, fetchWrapped: () => boolean = isFetchWrapped): boolean {
  if (isExtensionError(reason)) return true
  const name = typeof reason === 'object' && reason !== null ? (reason as { name?: unknown }).name : undefined
  if (name !== 'AbortError') return false
  return fetchWrapped() || isSupersededQueryAbort(reason)
}

/** An `AbortError` TanStack Query raised itself: a refetch superseded an in-flight one
 *  (`invalidateQueries` → `refetchQueries` → `cancel` → `onCancel` → `abort()`), so it is a
 *  deliberate abort, never a crash (telemetry d91a3fdb). */
export function isSupersededQueryAbort(reason: unknown): boolean {
  const stack = typeof reason === 'object' && reason !== null ? (reason as { stack?: unknown }).stack : undefined
  return typeof stack === 'string' && /\bonCancel\b/.test(stack) && /\b(?:refetchQueries|cancelQueries|invalidateQueries|resetQueries)\b/.test(stack)
}

/** An asset URL as the bundle file alone (`index-<hash>.js`) — never the origin or a query. */
function assetFile(url: string | undefined): string | null {
  if (!url) return null
  const file = url.split(/[?#]/)[0]?.split('/').pop() ?? ''
  return file || null
}

/** Errors already reported, so the window hooks don't report a chunk failure a second time. */
const reported = new WeakSet<object>()
/** Last report per throttle slot: toasts get their own, so a repeated toast never hides a crash. */
const lastErrorAt = { error: 0, toast: 0, staging: 0 }

/** An uncaught `ApiError(0)` — the server never answered — carries its transport cause too. */
function unreachableContext(err: Error): Context {
  return err.name === 'ApiError' && (err as Error & { status?: unknown }).status === 0
    ? transportCauseContext(err.cause)
    : {}
}

function reportClientError(
  error: unknown,
  handler: string,
  opts: { type?: string; code?: string; fingerprint?: string; context?: Context } = {},
): void {
  if (typeof error === 'object' && error !== null) {
    if (reported.has(error)) return
    reported.add(error)
  }
  session.errors += 1
  // Don't flood: at most one cockpit error report per 10 s (the server throttles per error too).
  const now = Date.now()
  // Own slots, so a burst of toasts or staging failures cannot mute a real crash report.
  const slot = handler === 'toast' ? 'toast' : handler === 'attachment-staging' ? 'staging' : 'error'
  if (now - lastErrorAt[slot] < 10_000) return
  lastErrorAt[slot] = now
  // A thrown non-Error (a string, a bare `window.error` message) has no stack of its own. Never
  // fabricate one: `new Error()` here would record THIS reporter's frame, and every such report
  // would group on the reporter instead of on its message.
  const isError = error instanceof Error
  const err = isError ? error : new Error(String(error))
  const body: TelemetryErrorInput = {
    type: (opts.type ?? (err.name || 'Error')).slice(0, 128),
    message: (err.message || 'unknown error').slice(0, 2048),
    // Stack frames carry the local origin — strip it, the path is enough to group on.
    stack: isError ? err.stack?.split(window.location.origin).join('').slice(0, 16_384) : undefined,
    handler,
    code: opts.code,
    fingerprint: opts.fingerprint,
    context: wideContext({ ...unreachableContext(err), ...opts.context }),
  }
  send('/api/v1/telemetry/error', body)
}

/** Static segments of the server's API routes. Anything else — a project slug, a run id, a
 *  workflow or provider name — is the user's data and becomes `:param`, as in `routeShape`. */
const API_SEGMENTS = new Set([
  'api', 'v1', 'agent-profiles', 'apply', 'archive', 'archive-finished', 'association',
  'auto-resume', 'automation-checks', 'automation-log', 'automation-options',
  'automation-templates', 'branch', 'branding-logo', 'cancel', 'candidates', 'channel', 'check',
  'checkout', 'checks', 'comments', 'commit', 'config', 'connect', 'connection', 'consent',
  'continue', 'details', 'diff', 'dispatch', 'drafts', 'enable', 'events', 'feed', 'finish',
  'groups', 'handoff', 'health', 'host-usage', 'images', 'importable', 'launch-key',
  'merge-state', 'messages', 'models', 'nodes', 'open', 'open-in', 'open-in-cli', 'open-targets',
  'parse', 'pause', 'pick', 'pin', 'plan', 'pr', 'providers', 'push', 'queued-messages', 'read',
  'read-all', 'reclaim', 'refresh', 'remove-worktree', 'repo', 'report', 'repos', 'retry', 'run', 'runs',
  'runs-index', 'search', 'self-update', 'setup', 'skills-update', 'star-count', 'status',
  'telemetry', 'todos', 'tree', 'ui-state', 'unread', 'validate', 'watch', 'workspace', 'ws',
])

/** An API pathname as its route's shape: `/api/v1/p/:param/runs/:param/messages`. */
export function apiRouteShape(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean)
  const shape = segments.map((segment, i) =>
    // The segment after `p` is always a project id, whatever it happens to be called.
    segments[i - 1] === 'p' || !(API_SEGMENTS.has(segment) || ROUTE_SEGMENTS.has(segment))
      ? ':param'
      : segment,
  )
  return `/${shape.join('/')}`.slice(0, 256)
}

/** What a `danger` toast is reported as: an `ApiError` naming the call it came from when a
 *  request failed just before it, else a plain `ErrorToast` (a client-side refusal). */
export function errorToastReport(
  failure: FailedRequest | null,
  now = Date.now(),
): { type: string; context: Context } {
  // No `code`: the panel groups by type + code when one is set, which would merge every 409
  // into one group. Without it a group is the (normalised) message — "session closed".
  if (!failure) return { type: 'ErrorToast', context: {} }
  return {
    type: 'ApiError',
    context: {
      'request.method': failure.method,
      'request.route': apiRouteShape(failure.path),
      'request.status': failure.status,
      'request.age_ms': now - failure.at,
      ...(failure.provider ? { 'request.provider': failure.provider } : {}),
      ...transportCauseContext(failure.cause),
    },
  }
}

/** Which transport failure a status-0 request hit — `TypeError: Load failed` (WebKit, a closed
 *  keep-alive socket), `Failed to fetch` (Chromium), an offline or reset connection (#1437). Fixed
 *  browser strings, still scrubbed and bounded: an engine may quote the URL it could not load. */
export function transportCauseContext(cause: unknown): Context {
  if (typeof cause !== 'object' || cause === null) return {}
  const { name, message } = cause as { name?: unknown; message?: unknown }
  return {
    'request.cause_name': typeof name === 'string' && /^[A-Za-z]\w{0,63}$/.test(name) ? name : 'other',
    'request.cause_message': typeof message === 'string' ? scrubToastMessage(message).slice(0, 256) : '',
  }
}

/** The user's project names and ids, kept current by `Telemetry` for `scrubToastMessage`. */
let knownProjects: string[] = []

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// The composer takes any file since #1510, so the common document, archive and media types too.
const FILE_NAME =
  /(?<![\w./-])[\w-][\w.-]*\.(?:png|jpe?g|gif|webp|bmp|heic|avif|tiff?|ico|svg|pdf|txt|md|markdown|log|html?|csv|tsv|json|ya?ml|xml|rtf|docx?|xlsx?|pptx?|od[tsp]|zip|tar|t?gz|bz2|xz|7z|rar|mp[34]|mov|wav|webm|bin)(?![\w.-])/gi

/** A toast's text without the user's data it interpolates (docs/telemetry.md, "What is never
 *  sent"): quoted values, emails, file names, API URLs (as their route shape), slash-bearing tokens — paths,
 *  branches, `owner/repo` —, the names and ids of the user's projects, and anything after `: `. */
export function scrubToastMessage(message: string, projects: readonly string[] = knownProjects): string {
  let out = message
    .replace(/“[^”]*”|‘[^’]*’|"[^"]*"|`[^`]*`|(?<!\w)'[^'\n]+'(?!\w)/g, '<value>')
    .replace(/[^\s()[\]{}<>,;]+@[^\s()[\]{}<>,;]+\.\w+/g, '<email>')
    // Bare file names (`image.png`): one per upload would make each its own error group (0f1255b6).
    .replace(FILE_NAME, '<file>')
    .replace(/[^\s()[\]{}<>,;]*\/[^\s()[\]{}<>,;]*/g, (token) => {
      if (!/^(https?:\/\/[^/\s]+)?\/api\//.test(token)) return '<path>'
      try {
        return apiRouteShape(new URL(token, 'http://localhost').pathname)
      } catch {
        return '<path>'
      }
    })
  // Longest first, so `acme-shop` is masked whole before `acme` could match inside it.
  for (const name of [...new Set(projects)].filter((p) => p.length >= 3).sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`(?<![\\w-])${escapeRegExp(name)}(?![\\w-])`, 'gi'), '<project>')
  }
  // `label: value` tails — "invalid branch name: x", git/gh stderr — name what the user typed.
  return out.replace(/:\s+\S.*$/s, ': <detail>')
}

/** The toast `fetchOrThrow` raises when the server never answered. */
export function isUnreachableToast(message: string): boolean {
  return message.startsWith('cannot reach the cezar server')
}

/** Every red toast the user saw — "session closed", "cannot reach the cezar server" — is a
 *  failure they hit, so it is reported like an uncaught one, with the call that caused it. */
function reportErrorToast(message: string): void {
  // The server was unreachable (restart, sleeping laptop, dropped link): the toast tells the user,
  // but it is not a cockpit bug (telemetry 6aa63f26, c8bdcdac).
  if (isUnreachableToast(message)) return
  const { type, context } = errorToastReport(recentFailedRequest())
  reportClientError(scrubToastMessage(message), 'toast', { type, context })
}

/** A composer attachment that could not be staged (telemetry 7054e5f2). The send still works —
 *  the bytes ride inline — which is exactly why nobody would notice a broken uploads store
 *  without this report. */
export function reportAttachmentStagingFailed(error: unknown): void {
  const status = (error as { status?: unknown } | null)?.status
  reportClientError(error, 'attachment-staging', {
    code: 'attachment_stage_failed',
    context: { 'request.route': '/api/v1/workspace/uploads', ...(typeof status === 'number' ? { 'request.status': status } : {}) },
  })
}

/** A dictation the browser refused or broke off (telemetry 38ccdbdc, 252d00a6). One fingerprint
 *  for every Web Speech error code — the code rides in context — so `not-allowed` and
 *  `service-not-allowed` stop splitting into separate groups by their toast text. */
export function reportDictationFailed(errorCode: string): void {
  reportClientError(new Error('Dictation failed'), 'toast', {
    type: 'DictationError',
    code: 'dictation_failed',
    fingerprint: 'cockpit:dictation_failed',
    context: {
      'dictation.error': /^[a-z][a-z-]{0,63}$/.test(errorCode) ? errorCode : 'other',
      'dictation.secure_context': window.isSecureContext !== false,
    },
  })
}

/** `React.lazy` that says WHICH page failed when its bundle can't load. Engines word the failure
 *  differently (WebKit: "Importing a module script failed.", Chromium: "Failed to fetch
 *  dynamically imported module") and WebKit sends no stack, so these share one code and one
 *  fingerprint and carry the page in context. The error still reaches React unchanged. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- React.lazy's own constraint
export function lazyRoute<T extends ComponentType<any>>(
  name: string,
  load: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(() =>
    load().catch((error: unknown) => {
      // Stale shell after an update: keep the Suspense fallback up while the page reloads.
      if (reloadForStaleBuild()) return new Promise<never>(() => {})
      reportClientError(error, 'lazy-route', {
        code: 'chunk_load_failed',
        fingerprint: 'cockpit:chunk_load_failed',
        context: { 'chunk.route': name },
      })
      throw error
    }),
  )
}

/** Render an already-loaded page directly, without a second Suspense reveal delay. */
export function preloadableRoute<Props extends object>(name: string, load: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | undefined
  let pending: Promise<ComponentType<Props>> | undefined
  const preload = () => pending ??= load().then(
    (component) => (loaded = component),
    (error: unknown) => { pending = undefined; throw error },
  )
  const Lazy = lazyRoute(name, () => preload().then((component) => ({ default: component })))
  function Route(props: Props) {
    // Keep the chosen component type for this mount so a completed preload cannot reset page state.
    const [Component] = useState(() => loaded ?? Lazy)
    return createElement(Component as ComponentType<Props>, props)
  }
  return { Route, preload }
}

let handlersInstalled = false

/** Renders nothing: one `page_viewed` per route the user moves to, the session state the error
 *  reports carry, and the window-level error hooks. */
export function Telemetry() {
  const { pathname } = useLocation()
  const health = useHealth()
  const projects = useProjects()

  useEffect(() => {
    knownProjects = (projects.data?.projects ?? []).flatMap((p) => [p.name, p.id])
  }, [projects.data])

  useEffect(() => {
    // The version the page was loaded against: set once, so a later restart shows up as a skew
    // between this and the server's `server.version` on the report.
    if (health.data && session.serverVersion === null) session.serverVersion = health.data.version
    session.latestVersion = health.data?.latestVersion ?? session.latestVersion
  }, [health.data])

  useEffect(() => {
    if (handlersInstalled) return
    handlersInstalled = true
    window.addEventListener('error', (e) => {
      if (isBenignError(e.message ?? '') || isForeignError(e)) return
      // Where the browser says it came from — the only location a stackless error has.
      reportClientError(e.error ?? e.message, 'window.error', {
        context: {
          'error.source_file': assetFile(e.filename),
          'error.line': e.lineno || null,
          'error.col': e.colno || null,
        },
      })
    })
    window.addEventListener('unhandledrejection', (e) => {
      if (isForeignRejection(e.reason)) return
      reportClientError(e.reason, 'unhandledrejection')
    })
    // Vite's own signal that a preloaded dependency of a dynamic import failed to load.
    window.addEventListener('vite:preloadError', (e) => {
      // A reload is the recovery. No preventDefault: that makes Vite resolve the import with
      // `undefined`, and callers expect the rejection (lazyRoute holds its fallback on it).
      if (reloadForStaleBuild()) return
      reportClientError((e as Event & { payload?: unknown }).payload, 'vite:preloadError', {
        code: 'chunk_load_failed',
        fingerprint: 'cockpit:chunk_load_failed',
      })
    })
    onDangerToast(reportErrorToast)
  }, [])

  useEffect(() => {
    if (!isCanonicalRoute(pathname)) return
    const route = routeShape(pathname)
    // The first render counts too (the page the user landed on); a re-render on the same
    // route does not.
    if (route !== session.route || session.navigations === 0) {
      if (session.navigations > 0) session.previousRoute = session.route
      session.route = route
      session.routeEnteredAt = performance.now()
      session.navigations += 1
      trackPage(route)
    }
  }, [pathname])

  return null
}
