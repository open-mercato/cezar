import { type QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { MemoryRouter } from 'react-router'
import { z } from 'zod'

import { PortalContainerContext } from '@/components/ui/portal-container'
import { Toaster } from '@/components/ui/toaster'
import { applyResolvedTheme, type ResolvedTheme } from '@/lib/theme'
import { MediaWidthContext } from '@/lib/use-media-query'

import { CELL_ATTRIBUTE, createCellQueryClient, registerDesignCell } from './api'
import type { FrameTarget } from './frames'
import type { MergePatch } from './patch'
import { isEditable, resolveScenario } from './resolve'
import { categoryOf } from './catalog'
import type { DesignScenario, DesignScenarioEntry, DesignScenarioModule } from './types'

export interface DesignCatalogItem {
  component: string
  scenarios: Array<{ id: string; label: string; editable: boolean; group?: string }>
  widths: number[]
  themes: ResolvedTheme[]
  /** JSON Schema of a scenario's `data` when the module has controls. */
  schema?: unknown
  /** The index's tags and category (the scenario file's folder). */
  tags: string[]
  category?: string
}

/** One discovered component as the agent hook reports it, loaded or not. */
export function entrySummary({ component, file, scenarioCount, tags }: DesignScenarioEntry) {
  return { component, file, scenarioCount, category: categoryOf(file), tags: [...(tags ?? [])] }
}

declare global {
  interface Window {
    __cezDesign?: {
      /** Loaded modules with their scenarios (frame mode loads only the one it shows). */
      list: () => DesignCatalogItem[]
      /** Every discovered component, loaded or not. */
      entries?: () => Array<{ component: string; file?: string; scenarioCount?: number; category?: string; tags?: string[] }>
      /** Show a component/scenario/theme (+ patch); resolves once it has rendered. */
      set: (next: { component: string; scenario: string; theme: ResolvedTheme; patch?: MergePatch }) => Promise<void> | void
      /** Painted height of the shown scenario, portalled overlays included (screenshot clipping). */
      measureHeight: () => number
      /** Set when the requested module failed to import, so a headless capture fails fast. */
      loadError?: string
    }
  }
}

export const FRAME_BREATHING_PX = 12
export const OVERLAY_BREATHING_PX = 20

const OVERLAY_SELECTOR = [
  '[data-radix-popper-content-wrapper]',
  '[data-radix-select-viewport]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="tooltip"]',
  '[role="dialog"]',
  '[data-slot="select-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="tooltip-content"]',
  '[data-slot="dialog-content"]',
].join(', ')

/**
 * The painted height of a frame, including portalled overlays (menus, tooltips, dialogs) outside
 * the canvas. `rect.top + scrollHeight` counts an overlay already capped to the old frame height.
 */
export function measureFrameExtent(
  canvasEl: HTMLElement,
  doc: Document = canvasEl.ownerDocument,
): { height: number; hasOverlay: boolean; hasPortaledOverlay: boolean } {
  const scrollY = doc.defaultView?.scrollY ?? 0
  const baseRect = canvasEl.getBoundingClientRect()
  const baseBottom = Math.ceil(Math.max(baseRect.bottom + scrollY, canvasEl.scrollHeight))

  let overlayBottom = 0
  let hasOverlay = false
  let hasPortaledOverlay = false
  for (const el of doc.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR)) {
    // A force-mounted overlay that is closed takes no room.
    if (el.closest('[data-state="closed"]') !== null) continue
    const style = doc.defaultView?.getComputedStyle(el)
    if (style && (style.display === 'none' || style.visibility === 'hidden')) continue
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0 && el.scrollHeight === 0) continue
    hasOverlay = true
    if (!canvasEl.contains(el)) hasPortaledOverlay = true
    const neededBottom = Math.ceil(Math.max(rect.bottom, rect.top + el.scrollHeight) + scrollY)
    if (neededBottom > overlayBottom) overlayBottom = neededBottom
  }

  if (!hasOverlay) return { height: baseBottom + FRAME_BREATHING_PX, hasOverlay, hasPortaledOverlay }
  // An overlay that already fits keeps the current height: a bottom-anchored menu (Radix Select,
  // item-aligned) moves down with every growth, so adding breathing room again would never settle.
  const viewportBottom = (doc.defaultView?.innerHeight ?? Number.POSITIVE_INFINITY) + scrollY
  const overlayNeeded = overlayBottom <= viewportBottom ? Math.min(overlayBottom + OVERLAY_BREATHING_PX, viewportBottom) : overlayBottom + OVERLAY_BREATHING_PX
  return { height: Math.max(baseBottom + FRAME_BREATHING_PX, overlayNeeded), hasOverlay, hasPortaledOverlay }
}

/** Frames embedded in the Workbench, or driven by headless capture, grow under an open overlay. */
export function shouldSuppressOverlayResize(win: { parent: unknown; navigator?: { webdriver?: boolean } }): boolean {
  return win.parent !== win || win.navigator?.webdriver === true
}

/**
 * Radix Select closes on window `resize`; when the frame grows for a portalled menu (the AutoIframe,
 * or screenshot.ts's setViewportSize), that height-only resize must not reach it. An interactive
 * standalone frame or a width change passes through.
 */
export function isHeightOnlyOverlayResize(win: Window, lastWidth: number, canvasEl: HTMLElement): boolean {
  return shouldSuppressOverlayResize(win) && win.innerWidth === lastWidth && measureFrameExtent(canvasEl, win.document).hasPortaledOverlay
}

/** Height of the scenario this document shows, or the document's own when nothing is mounted. */
export function measureShownHeight(doc: Document = document): number {
  const canvas = doc.querySelector<HTMLElement>('[data-cez-design-canvas="true"]')
  return canvas ? measureFrameExtent(canvas, doc).height : doc.documentElement.scrollHeight
}

export function catalogItem(mod: DesignScenarioModule, entry?: DesignScenarioEntry): DesignCatalogItem {
  let schema: unknown
  if (mod.controls) {
    try {
      schema = z.toJSONSchema(mod.controls.schema, { io: 'input', unrepresentable: 'any' })
    } catch {
      schema = undefined
    }
  }
  return {
    component: mod.component,
    scenarios: mod.scenarios.map((s) => ({ id: s.id, label: s.label, editable: isEditable(mod, s), ...(s.group ? { group: s.group } : {}) })),
    widths: [...(mod.widths ?? [375, 768, 1280])],
    themes: [...(mod.themes ?? ['dark', 'light'])],
    ...(schema ? { schema } : {}),
    tags: [...(mod.tags ?? entry?.tags ?? [])],
    ...(entry ? { category: categoryOf(entry.file) } : {}),
  }
}

function createDesignQueryClient(cellId: string): QueryClient {
  return createCellQueryClient(cellId, {
    queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
    mutations: { retry: false },
  })
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  clear() {
    this.map.clear()
  }
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value))
  }
}

let frameStorage: MemoryStorage | undefined

/**
 * Give a frame its own in-memory localStorage. Frames share the design server's origin, so a
 * component that persists state (drafts, review versions) would otherwise leak it across frames,
 * edits and runs; every scenario mount now starts from what its seed writes.
 */
export function installFrameStorage(): void {
  if (frameStorage) return
  frameStorage = new MemoryStorage()
  try {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: frameStorage })
  } catch {
    frameStorage = undefined
  }
}

const DESIGN_KEY_PREFIX = 'cez-design:'

/** The single-file build's localStorage: Workbench keys reach the page's storage, component keys stay in memory. */
class SplitStorage implements Storage {
  constructor(
    private readonly design: Storage,
    private readonly components: Storage,
  ) {}
  private pick(key: string): Storage {
    return key.startsWith(DESIGN_KEY_PREFIX) ? this.design : this.components
  }
  get length() {
    return this.components.length
  }
  key(index: number) {
    return this.components.key(index)
  }
  clear() {
    this.components.clear()
  }
  getItem(key: string) {
    return this.pick(key).getItem(key)
  }
  removeItem(key: string) {
    this.pick(key).removeItem(key)
  }
  setItem(key: string, value: string) {
    this.pick(key).setItem(key, value)
  }
}

let componentStorage: MemoryStorage | undefined
let componentStorageScope: string | undefined

/**
 * Inline cells share the page, so components get an in-memory localStorage of their own (as each
 * iframe does) while the Workbench keeps its `cez-design:*` keys; blocked storage falls back to memory.
 * Returns a restore function (tests).
 */
export function installInlineStorage(): () => void {
  const previous = Object.getOwnPropertyDescriptor(window, 'localStorage')
  let design: Storage
  try {
    design = window.localStorage
    design.getItem(`${DESIGN_KEY_PREFIX}probe`)
  } catch {
    design = new MemoryStorage()
  }
  const components = new MemoryStorage()
  try {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: new SplitStorage(design, components) })
  } catch {
    return () => {}
  }
  componentStorage = components
  componentStorageScope = undefined
  return () => {
    componentStorage = undefined
    if (previous) Object.defineProperty(window, 'localStorage', previous)
  }
}

/** Clear component storage when the shown view (component, scenario, patch) changes, like an iframe remount. */
export function resetInlineComponentStorage(scope: string): void {
  if (scope === componentStorageScope) return
  componentStorageScope = scope
  componentStorage?.clear()
}

function FrameCanvas({ mod, scenario, patch, theme }: { mod: DesignScenarioModule; scenario: DesignScenario; patch?: MergePatch; theme: ResolvedTheme }) {
  const [resolved] = useState(() => resolveScenario(mod, scenario, patch))
  const [queryClient] = useState(() => {
    frameStorage?.clear()
    const qc = createDesignQueryClient('frame')
    resolved.seed(qc)
    return qc
  })
  const mainRef = useRef<HTMLElement>(null)
  // Before children's effects: a query that fetches on mount must find its cell (useEffect ran after it).
  useLayoutEffect(() => registerDesignCell('frame', { mod, queryClient }), [mod, queryClient])

  useLayoutEffect(() => {
    applyResolvedTheme(document.documentElement, theme)
  }, [theme])

  // Report the painted height, overlays included, so the parent grows the iframe while a menu or
  // tooltip is open and shrinks it back once it closes (same mechanism as #2793's a9016724a).
  useEffect(() => {
    const el = mainRef.current
    if (!el) return
    let raf = 0
    let lastPosted = 0
    const postHeight = () => {
      raf = 0
      const { height } = measureFrameExtent(el, document)
      if (height > 0 && height !== lastPosted) {
        lastPosted = height
        window.parent?.postMessage({ type: 'cez-design-height', id: window.name, height }, window.location.origin)
      }
    }
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(postHeight)
    }
    postHeight()
    const resizeObserver = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule)
    resizeObserver?.observe(el)
    resizeObserver?.observe(document.body)
    const mutationObserver = new MutationObserver(schedule)
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state', 'style', 'class', 'hidden', 'open'],
    })
    let lastWidth = window.innerWidth
    const onResizeCapture = (event: Event) => {
      if (isHeightOnlyOverlayResize(window, lastWidth, el)) event.stopImmediatePropagation()
      lastWidth = window.innerWidth
    }
    window.addEventListener('resize', onResizeCapture, true)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      resizeObserver?.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener('resize', onResizeCapture, true)
    }
  }, [])

  const content = resolved.render()
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <main
          ref={mainRef}
          data-cez-design-canvas="true"
          {...{ [CELL_ATTRIBUTE]: 'frame' }}
          data-cez-design-shown={`${mod.component}:${scenario.id}`}
          className="bg-background p-4 pb-6 text-foreground"
        >
          {resolved.wrap ? resolved.wrap(content) : content}
        </main>
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

/**
 * One scenario rendered inline (the single-file build). The cell is a size container, so width media
 * queries (rewritten to container queries) follow it. Overlays portal into the cell's own host: a
 * container of the cell's width outside the cell's `zoom`, so they size to the cell and position by
 * viewport coordinates like in an iframe.
 */
export function InlineFrame({
  mod,
  target,
  width,
  zoom = 1,
  title,
  storageScope,
}: {
  mod: DesignScenarioModule
  target: FrameTarget
  width: number
  zoom?: number
  title: string
  storageScope: string
}) {
  const [portal, setPortal] = useState<HTMLElement | null>(null)
  const cellId = useId()
  const scenario = mod.scenarios.find((s) => s.id === target.scenario) ?? mod.scenarios[0]
  if (!scenario) return null
  return (
    <div role="region" aria-label={title} data-slot="design-inline-frame" {...{ [CELL_ATTRIBUTE]: cellId }} className="relative">
      <div className="rounded-md border border-border bg-background [container-type:inline-size] [overflow-x:clip]" style={{ width, zoom: zoom === 1 ? undefined : zoom }}>
        {/* Mount once the host exists, so an overlay opened on mount already lands in the cell. */}
        {portal ? (
          <PortalContainerContext.Provider value={portal}>
            {/* Width queries in code follow the cell too, as CSS ones do: a 375px cell is a phone on any page. */}
            <MediaWidthContext.Provider value={width}>
              <InlineCanvas key={`${mod.component}:${scenario.id}:${JSON.stringify(target.patch ?? {})}`} mod={mod} scenario={scenario} patch={target.patch} storageScope={storageScope} cellId={cellId} />
            </MediaWidthContext.Provider>
          </PortalContainerContext.Provider>
        ) : null}
      </div>
      {/* Zero-size, so the host's width never adds scroll overflow; fixed overlays are not clipped by it. */}
      <div className="absolute top-0 left-0 size-0 overflow-hidden">
        <div ref={setPortal} data-slot="design-inline-portal" className="[container-type:inline-size]" style={{ width }} />
      </div>
    </div>
  )
}

function InlineCanvas({ mod, scenario, patch, storageScope, cellId }: { mod: DesignScenarioModule; scenario: DesignScenario; patch?: MergePatch; storageScope: string; cellId: string }) {
  const [resolved] = useState(() => resolveScenario(mod, scenario, patch))
  const [queryClient] = useState(() => {
    resetInlineComponentStorage(storageScope)
    const qc = createDesignQueryClient(cellId)
    resolved.seed(qc)
    return qc
  })
  useLayoutEffect(() => registerDesignCell(cellId, { mod, queryClient }), [cellId, mod, queryClient])
  const content = resolved.render()
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <div data-cez-design-shown={`${mod.component}:${scenario.id}`} className="rounded-[inherit] bg-background p-4 pb-6 text-foreground">
          {resolved.wrap ? resolved.wrap(content) : content}
        </div>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const loadCache = new Map<string, Promise<DesignScenarioModule>>()

/** Load a module once per document; hovering a switcher row calls this early. */
export function loadEntry(entry: DesignScenarioEntry): Promise<DesignScenarioModule> {
  const key = entry.component.toLowerCase()
  let p = loadCache.get(key)
  if (!p) {
    p = entry.load()
    loadCache.set(key, p)
    p.catch(() => loadCache.delete(key))
  }
  return p
}

const normalizeName = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Resolve a requested component: exact (case-insensitive), then a normalized partial match on the
 * name or file (`mergebox` → GithubMergeBox), then the only entry when there is just one.
 */
export function findEntry<T extends { component: string; file?: string }>(entries: readonly T[], component: string | null | undefined): T | undefined {
  if (!component) return undefined
  const lower = component.toLowerCase()
  const exact = entries.find((e) => e.component.toLowerCase() === lower)
  if (exact) return exact
  const needle = normalizeName(component)
  if (needle) {
    const partial = entries.find((e) => normalizeName(e.component).includes(needle) || (e.file ? normalizeName(e.file).includes(needle) : false))
    if (partial) return partial
  }
  return entries.length === 1 ? entries[0] : undefined
}

interface FrameState {
  /** Bumped by every set(), so each one remounts the canvas and an overlay scenario reopens cleanly. */
  nonce?: number
  mod: DesignScenarioModule
  scenario: DesignScenario
  theme: ResolvedTheme
  patch?: MergePatch
}

/** One frame: renders a single scenario and switches in place through `window.__cezDesign.set`. */
export function FrameHost({ entries, initial }: { entries: readonly DesignScenarioEntry[]; initial: FrameState }) {
  const [state, setState] = useState<FrameState>(initial)
  const loaded = useRef(new Map<string, DesignScenarioModule>([[initial.mod.component.toLowerCase(), initial.mod]]))
  const waiters = useRef<Array<() => void>>([])
  // Only the newest set() may land: an older one still loading its module must not overwrite it.
  const seq = useRef(0)

  useEffect(() => {
    const done = waiters.current.splice(0)
    if (done.length === 0) return
    requestAnimationFrame(() => requestAnimationFrame(() => done.forEach((fn) => fn())))
  }, [state])

  useEffect(() => {
    window.__cezDesign = {
      list: () => [...loaded.current.values()].map((m) => catalogItem(m, findEntry(entries, m.component))),
      entries: () => entries.map(entrySummary),
      set: async ({ component, scenario: scenarioId, theme, patch }: FrameTarget) => {
        const request = ++seq.current
        let mod = loaded.current.get(component.toLowerCase())
        if (!mod) {
          const entry = findEntry(entries, component)
          if (!entry) return
          mod = await loadEntry(entry)
          loaded.current.set(component.toLowerCase(), mod)
          if (request !== seq.current) return
        }
        const scenario = mod.scenarios.find((s) => s.id === scenarioId) ?? mod.scenarios[0]
        if (!scenario) return
        await new Promise<void>((resolve) => {
          waiters.current.push(resolve)
          setState((prev) => ({ mod: mod!, scenario, theme, nonce: (prev.nonce ?? 0) + 1, ...(patch ? { patch } : {}) }))
        })
      },
      measureHeight: () => measureShownHeight(document),
    }
    return () => {
      // Supersede any set() still loading its module, so it never sets state after unmount.
      seq.current += 1
      delete window.__cezDesign
    }
  }, [entries])

  return (
    <FrameCanvas
      key={`${state.mod.component}:${state.scenario.id}:${state.nonce ?? 0}`}
      mod={state.mod}
      scenario={state.scenario}
      patch={state.patch}
      theme={state.theme}
    />
  )
}
