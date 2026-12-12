import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MemoryRouter } from 'react-router'

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Toaster } from '@/components/ui/toaster'
import { applyResolvedTheme, type ResolvedTheme } from '@/lib/theme'

import type { DesignScenario, DesignScenarioEntry, DesignScenarioModule } from './types'

function createDesignQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Infinity,
        refetchOnMount: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
      mutations: { retry: false },
    },
  })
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
 * Measure the real painted height of a design frame, including portalled overlays
 * (Radix poppers, select menus, tooltips, dialogs) rendered outside the component root.
 * Uses `Math.max(rect.bottom, rect.top + el.scrollHeight)` so overlays capped to the
 * previous iframe height still report their full unclipped height.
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
    if (el.getAttribute('data-state') === 'closed' || el.closest('[data-state="closed"]') !== null) continue
    const style = doc.defaultView?.getComputedStyle(el)
    if (style && (style.display === 'none' || style.visibility === 'hidden')) continue
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0 && el.scrollHeight === 0) continue
    hasOverlay = true
    if (!canvasEl.contains(el)) hasPortaledOverlay = true
    const neededBottom = Math.ceil(Math.max(rect.bottom, rect.top + el.scrollHeight) + scrollY)
    if (neededBottom > overlayBottom) overlayBottom = neededBottom
  }

  const height = hasOverlay
    ? Math.max(baseBottom + FRAME_BREATHING_PX, overlayBottom + OVERLAY_BREATHING_PX)
    : baseBottom + FRAME_BREATHING_PX
  return { height, hasOverlay, hasPortaledOverlay }
}

export function shouldSuppressOverlayResize(win: { parent: unknown; navigator?: { webdriver?: boolean } }): boolean {
  return win.parent !== win || win.navigator?.webdriver === true
}

function FrameCanvas({
  scenario,
  theme,
}: {
  scenario: DesignScenario
  theme: ResolvedTheme
}) {
  const [queryClient] = useState(() => {
    const qc = createDesignQueryClient()
    scenario.seed?.(qc)
    return qc
  })
  const mainRef = useRef<HTMLElement>(null)

  useLayoutEffect(() => {
    applyResolvedTheme(document.documentElement, theme)
  }, [theme])

  useEffect(() => {
    const el = mainRef.current
    if (!el) return
    let raf = 0
    let lastPostedHeight = 0
    const postHeight = () => {
      raf = 0
      const { height } = measureFrameExtent(el, document)
      if (height > 0 && height !== lastPostedHeight) {
        lastPostedHeight = height
        window.parent?.postMessage({ type: 'cez-design-height', id: window.name, height }, window.location.origin)
      }
    }
    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(postHeight)
    }
    postHeight()
    const resizeObserver = new ResizeObserver(schedule)
    resizeObserver.observe(el)
    resizeObserver.observe(document.body)
    const mutationObserver = new MutationObserver(schedule)
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state', 'style', 'class', 'hidden', 'open'],
    })
    // Radix Select (item-aligned) closes itself on window `resize`. When embedded in an AutoIframe
    // or driven by headless capture (navigator.webdriver) that grows vertically to accommodate an
    // open portaled overlay, suppress the height-only resize event so the overlay stays open;
    // interactive standalone frames and width changes still propagate normally.
    const suppressHeightResize = shouldSuppressOverlayResize(window)
    let lastWidth = window.innerWidth
    const onResizeCapture = (event: Event) => {
      const nextWidth = window.innerWidth
      if (suppressHeightResize && nextWidth === lastWidth && measureFrameExtent(el, document).hasPortaledOverlay) {
        event.stopImmediatePropagation()
      }
      lastWidth = nextWidth
    }
    window.addEventListener('resize', onResizeCapture, true)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener('resize', onResizeCapture, true)
    }
  }, [])

  const content = scenario.render()
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <main ref={mainRef} data-cez-design-canvas="true" className="bg-background p-4 pb-6 text-foreground">
          {scenario.wrap ? scenario.wrap(content) : content}
        </main>
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

declare global {
  interface Window {
    __cezDesign?: {
      list: () => Array<{ component: string; scenarios: Array<{ id: string; label: string }>; widths: number[]; themes: ResolvedTheme[] }>
      set: (next: { component: string; scenario: string; theme: ResolvedTheme }) => void
      measureHeight: () => number
      loadError?: string
    }
  }
}

function FrameHost({
  modules,
  initialModule,
  initialScenario,
  initialTheme,
}: {
  modules: readonly DesignScenarioModule[]
  initialModule: DesignScenarioModule
  initialScenario: DesignScenario
  initialTheme: ResolvedTheme
}) {
  const [state, setState] = useState({
    mod: initialModule,
    scenario: initialScenario,
    theme: initialTheme,
    nonce: 0,
  })

  useEffect(() => {
    window.__cezDesign = {
      list: () =>
        modules.map((m) => ({
          component: m.component,
          scenarios: m.scenarios.map((s) => ({ id: s.id, label: s.label })),
          widths: [...(m.widths ?? [375, 768, 1280])],
          themes: [...(m.themes ?? ['dark', 'light'])],
        })),
      set: ({ component, scenario: scenarioId, theme }) => {
        const mod = modules.find((m) => m.component.toLowerCase() === component.toLowerCase()) ?? modules[0]
        const scenario = mod?.scenarios.find((s) => s.id === scenarioId) ?? mod?.scenarios[0]
        if (mod && scenario) setState((prev) => ({ mod, scenario, theme, nonce: prev.nonce + 1 }))
      },
      measureHeight: () => {
        const canvas = document.querySelector<HTMLElement>('[data-cez-design-canvas="true"]')
        if (!canvas) return document.documentElement.scrollHeight
        return measureFrameExtent(canvas, document).height
      },
    }
    return () => {
      delete window.__cezDesign
    }
  }, [modules])

  return (
    <FrameCanvas
      key={`${state.mod.component}:${state.scenario.id}:${state.theme}:${state.nonce}`}
      scenario={state.scenario}
      theme={state.theme}
    />
  )
}

// Frames are served by this same design server; anything else is not a height report (CodeQL #163).
export function isTrustedDesignMessage(e: Pick<MessageEvent, 'origin'>, ownOrigin: string): boolean {
  return e.origin === ownOrigin
}

// Concurrency-capped iframe boot queue: the very first iframe warms Vite's module graph solo
// (concurrency 1) so it never contends with 70+ sibling requests; once warm, up to 4 visible
// iframes boot concurrently.
let activeIframeBoots = 0
let warmedUp = false
const bootQueue: Array<() => void> = []

function drainBootQueue() {
  const limit = warmedUp ? 4 : 1
  while (activeIframeBoots < limit && bootQueue.length > 0) {
    const start = bootQueue.shift()!
    activeIframeBoots += 1
    start()
  }
}

export function resetIframeBootQueue(): void {
  activeIframeBoots = 0
  warmedUp = false
  bootQueue.length = 0
}

export function enqueueIframeBoot(onStart: () => void): (didFinish: boolean) => void {
  let started = false
  let released = false
  const run = () => {
    started = true
    onStart()
  }
  bootQueue.push(run)
  drainBootQueue()

  return (didFinish: boolean) => {
    if (released) return
    released = true
    if (started) {
      if (didFinish) warmedUp = true
      activeIframeBoots = Math.max(0, activeIframeBoots - 1)
      drainBootQueue()
    } else {
      const idx = bootQueue.indexOf(run)
      if (idx >= 0) bootQueue.splice(idx, 1)
    }
  }
}

function AutoIframe({
  src,
  width,
  frameId,
  title,
}: {
  src: string
  width: number
  frameId: string
  title: string
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  const [mounted, setMounted] = useState(false)
  const [height, setHeight] = useState(220)
  const [sized, setSized] = useState(false)
  const releaseRef = useRef<((didFinish: boolean) => void) | null>(null)

  useEffect(() => {
    if (visible) return
    const el = containerRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '250px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible) return
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined
    const release = enqueueIframeBoot(() => {
      setMounted(true)
      fallbackTimer = setTimeout(() => releaseRef.current?.(true), 5000)
    })
    releaseRef.current = (didFinish: boolean) => {
      if (fallbackTimer) clearTimeout(fallbackTimer)
      release(didFinish)
    }
    return () => {
      releaseRef.current?.(false)
      releaseRef.current = null
    }
  }, [visible])

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!isTrustedDesignMessage(e, window.location.origin)) return
      if (e.data?.type === 'cez-design-height' && e.data?.id === frameId && typeof e.data.height === 'number') {
        setHeight(Math.max(80, Math.ceil(e.data.height) + 2))
        setSized(true)
        releaseRef.current?.(true)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [frameId])

  return (
    <div ref={containerRef} style={{ width, minHeight: height }}>
      {mounted ? (
        <iframe
          name={frameId}
          title={title}
          src={src}
          data-sized={sized ? 'true' : 'false'}
          style={{ width, height }}
          className="block rounded-md border border-border bg-background"
        />
      ) : (
        <div
          data-slot="design-frame-placeholder"
          style={{ width, height }}
          className="rounded-md border border-border bg-card/50"
        />
      )}
    </div>
  )
}

function defaultGalleryWidth(allWidths: readonly number[]): number {
  if (allWidths.includes(768)) return 768
  return allWidths[Math.floor(allWidths.length / 2)] ?? allWidths[0] ?? 768
}

function buildDesignUrl(opts: { component?: string; widths?: string | null; themes?: string | null }): string {
  const qs = new URLSearchParams()
  if (opts.component) qs.set('component', opts.component)
  if (opts.widths) qs.set('widths', opts.widths)
  if (opts.themes) qs.set('themes', opts.themes)
  const query = qs.toString()
  return `/design/index.html${query ? `?${query}` : ''}`
}

function ComponentIndexView({
  entries,
  widthsParam,
  themesParam,
  onNavigate,
}: {
  entries: readonly DesignScenarioEntry[]
  widthsParam: string | null
  themesParam: string | null
  onNavigate: (url: string) => void
}) {
  return (
    <div className="min-h-dvh bg-background p-6 text-foreground">
      <div className="mx-auto max-w-2xl space-y-6">
        <header className="border-b border-border pb-3">
          <h1 className="text-lg font-semibold">Design mode</h1>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            {entries.length} {entries.length === 1 ? 'component' : 'components'} · pick one to inspect its scenarios
          </p>
        </header>
        <ul data-slot="design-component-index" className="divide-y divide-border rounded-lg border border-border bg-card">
          {entries.map((entry) => {
            const href = buildDesignUrl({
              component: entry.component,
              widths: widthsParam,
              themes: themesParam,
            })
            return (
              <li key={entry.component}>
                <a
                  href={href}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                    e.preventDefault()
                    onNavigate(href)
                  }}
                  className="flex items-center justify-between gap-4 px-4 py-3 text-sm transition-colors hover:bg-muted/60"
                >
                  <span className="font-medium text-foreground">{entry.component}</span>
                  {entry.scenarioCount !== undefined ? (
                    <span className="font-mono text-xs text-muted-foreground">
                      {entry.scenarioCount} {entry.scenarioCount === 1 ? 'scenario' : 'scenarios'}
                    </span>
                  ) : null}
                </a>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

function MatrixView({
  mod,
  entries,
  allWidths,
  initialWidths,
  initialThemes,
  onNavigate,
  onReplaceUrl,
}: {
  mod: DesignScenarioModule
  entries: readonly DesignScenarioEntry[]
  allWidths: readonly number[]
  initialWidths: readonly number[]
  initialThemes: readonly ResolvedTheme[]
  onNavigate: (url: string) => void
  onReplaceUrl: (url: string) => void
}) {
  const [activeWidths, setActiveWidths] = useState<readonly number[]>(initialWidths)
  const [activeThemes, setActiveThemes] = useState<readonly ResolvedTheme[]>(initialThemes)

  const widthsStr = activeWidths.join(',')
  const themesStr = activeThemes.join(',')
  const isAllWidths = activeWidths.length === allWidths.length && allWidths.every((w) => activeWidths.includes(w))
  const themeMode: 'both' | 'dark' | 'light' =
    activeThemes.length === 2 ? 'both' : activeThemes[0] === 'light' ? 'light' : 'dark'

  const setWidthsAndSync = (next: readonly number[]) => {
    setActiveWidths(next)
    onReplaceUrl(buildDesignUrl({ component: mod.component, widths: next.join(','), themes: themesStr }))
  }

  const setThemesAndSync = (next: readonly ResolvedTheme[]) => {
    setActiveThemes(next)
    onReplaceUrl(buildDesignUrl({ component: mod.component, widths: widthsStr, themes: next.join(',') }))
  }

  const chipClass = (active: boolean) =>
    active
      ? 'rounded-md border border-primary bg-primary px-2.5 py-1 font-mono text-xs text-primary-foreground'
      : 'rounded-md border border-border bg-card px-2.5 py-1 font-mono text-xs text-muted-foreground hover:text-foreground'

  const indexHref = buildDesignUrl({ widths: widthsStr, themes: themesStr })

  return (
    <div className="min-h-dvh bg-background p-6 text-foreground">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <div className="flex items-center gap-2">
              {entries.length > 1 ? (
                <a
                  href={indexHref}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                    e.preventDefault()
                    onNavigate(indexHref)
                  }}
                  className="font-mono text-xs text-muted-foreground hover:text-foreground"
                >
                  All
                </a>
              ) : null}
              {entries.length > 1 ? <span aria-hidden="true" className="text-xs text-muted-foreground">/</span> : null}
              <h1 className="text-lg font-semibold">{mod.component}</h1>
            </div>
            <p className="font-mono text-xs text-muted-foreground">
              {mod.scenarios.length} scenarios · {activeThemes.join(' / ')} · {activeWidths.map((w) => `${w}px`).join(' · ')}
            </p>
          </div>
          {entries.length > 1 ? (
            <Select
              value={mod.component}
              onValueChange={(nextComponent) => {
                if (nextComponent === mod.component) return
                onNavigate(buildDesignUrl({ component: nextComponent, widths: widthsStr, themes: themesStr }))
              }}
            >
              <SelectTrigger aria-label="Switch component" data-slot="design-component-picker" className="h-8 w-48 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {entries.map((entry) => (
                  <SelectItem key={entry.component} value={entry.component}>
                    {entry.component}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="Viewport widths" className="flex flex-wrap items-center gap-1.5">
            {allWidths.map((w) => {
              const selected = activeWidths.length === 1 && activeWidths[0] === w
              return (
                <button
                  key={w}
                  type="button"
                  aria-pressed={selected}
                  className={chipClass(selected)}
                  onClick={() => setWidthsAndSync([w])}
                >
                  {w}px
                </button>
              )
            })}
            {allWidths.length > 1 ? (
              <button
                type="button"
                aria-pressed={isAllWidths}
                className={chipClass(isAllWidths)}
                onClick={() => setWidthsAndSync([...allWidths])}
              >
                All widths
              </button>
            ) : null}
          </div>
          <div role="group" aria-label="Themes" className="flex items-center gap-1.5">
            <button
              type="button"
              aria-pressed={themeMode === 'both'}
              className={chipClass(themeMode === 'both')}
              onClick={() => setThemesAndSync(['dark', 'light'])}
            >
              Dark + Light
            </button>
            <button
              type="button"
              aria-pressed={themeMode === 'dark'}
              className={chipClass(themeMode === 'dark')}
              onClick={() => setThemesAndSync(['dark'])}
            >
              Dark
            </button>
            <button
              type="button"
              aria-pressed={themeMode === 'light'}
              className={chipClass(themeMode === 'light')}
              onClick={() => setThemesAndSync(['light'])}
            >
              Light
            </button>
          </div>
        </div>
      </header>

      {mod.scenarios.length > 1 ? (
        <nav aria-label="Scenarios" data-slot="design-scenario-jump" className="mb-6 flex flex-wrap items-center gap-1.5">
          {mod.scenarios.map((scenario) => (
            <a
              key={scenario.id}
              href={`#scenario-${scenario.id}`}
              className="rounded border border-border/70 bg-card/60 px-2 py-0.5 font-mono text-xs text-muted-foreground hover:text-foreground"
            >
              {scenario.id}
            </a>
          ))}
        </nav>
      ) : null}

      <div className="space-y-8">
        {mod.scenarios.map((scenario) => {
          const frameQs = new URLSearchParams({
            mode: 'frame',
            component: mod.component,
            scenario: scenario.id,
            theme: activeThemes[0] ?? 'dark',
          })
          return (
            <section key={scenario.id} id={`scenario-${scenario.id}`} className="scroll-mt-4 space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-medium text-foreground">
                  {scenario.label}{' '}
                  <span className="font-mono text-xs text-muted-foreground">({scenario.id})</span>
                </h2>
                <a
                  href={`/design/index.html?${frameQs.toString()}`}
                  className="font-mono text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                >
                  Open frame
                </a>
              </div>
              <div className="space-y-4">
                {activeThemes.map((theme) => (
                  <div key={theme} className="flex flex-wrap items-start gap-4">
                    {activeWidths.map((width) => {
                      const frameId = `${mod.component}:${scenario.id}:${theme}:${width}`
                      const qs = new URLSearchParams({
                        mode: 'frame',
                        component: mod.component,
                        scenario: scenario.id,
                        theme,
                      })
                      return (
                        <div key={width} className="space-y-1">
                          <div className="font-mono text-xs text-muted-foreground">
                            {theme} · {width}px
                          </div>
                          <AutoIframe
                            src={`/design/index.html?${qs.toString()}`}
                            width={width}
                            frameId={frameId}
                            title={`${mod.component} — ${scenario.label} (${theme}, ${width}px)`}
                          />
                        </div>
                      )
                    })}
                  </div>
                ))}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

function EmptyDesignHost() {
  useEffect(() => {
    window.__cezDesign = {
      list: () => [],
      set: () => {},
      measureHeight: () => 0,
    }
    return () => {
      delete window.__cezDesign
    }
  }, [])

  return (
    <div className="p-6 font-mono text-sm text-danger">
      No matching *.scenarios.tsx module found.
    </div>
  )
}

function LoadErrorHost({ component, message }: { component: string; message: string }) {
  const text = `Failed to load ${component}: ${message}`
  useEffect(() => {
    window.__cezDesign = {
      list: () => [],
      set: () => {},
      measureHeight: () => 0,
      loadError: text,
    }
    return () => {
      delete window.__cezDesign
    }
  }, [text])

  return (
    <div role="alert" className="min-h-dvh bg-background p-6 font-mono text-sm text-danger">
      {text}
    </div>
  )
}

function normalizeComponentName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function findDesignEntry<T extends { component: string }>(
  entries: readonly T[],
  requested: string | null | undefined,
): T | undefined {
  if (!requested) return undefined
  const lower = requested.toLowerCase()
  const exact = entries.find((entry) => entry.component.toLowerCase() === lower)
  if (exact) return exact
  const needle = normalizeComponentName(requested)
  if (needle) {
    const partial = entries.find((entry) => normalizeComponentName(entry.component).includes(needle))
    if (partial) return partial
  }
  return entries.length === 1 ? entries[0] : undefined
}

export function DesignApp({
  entries: rawEntries,
  modules: eagerModules,
}: {
  entries?: readonly DesignScenarioEntry[]
  modules?: readonly DesignScenarioModule[]
}) {
  const entries = useMemo<readonly DesignScenarioEntry[]>(
    () =>
      rawEntries ??
      (eagerModules ?? []).map((mod) => ({
        component: mod.component,
        scenarioCount: mod.scenarios.length,
        load: () => Promise.resolve(mod),
      })),
    [rawEntries, eagerModules],
  )

  const [search, setSearch] = useState(() => window.location.search)
  const [loadedMap, setLoadedMap] = useState<ReadonlyMap<string, DesignScenarioModule>>(() => {
    const initial = new Map<string, DesignScenarioModule>()
    for (const mod of eagerModules ?? []) initial.set(mod.component.toLowerCase(), mod)
    return initial
  })
  const [loadError, setLoadError] = useState<{ component: string; message: string } | null>(null)

  useEffect(() => {
    const onPopState = () => setSearch(window.location.search)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const navigate = (url: string) => {
    window.history.pushState({}, '', url)
    setSearch(window.location.search)
  }

  const replaceUrl = (url: string) => {
    window.history.replaceState({}, '', url)
    setSearch(window.location.search)
  }

  const params = new URLSearchParams(search)
  const mode = params.get('mode') ?? 'matrix'
  const requested = params.get('component')

  const matchedEntry = requested
    ? findDesignEntry(entries, requested)
    : mode === 'frame'
      ? entries[0]
      : undefined

  const loadedMod = matchedEntry ? loadedMap.get(matchedEntry.component.toLowerCase()) : undefined

  useEffect(() => {
    if (!matchedEntry || loadedMod) return
    let cancelled = false
    setLoadError(null)
    void matchedEntry.load().then(
      (mod) => {
        if (cancelled) return
        setLoadedMap((prev) => {
          const next = new Map(prev)
          next.set(matchedEntry.component.toLowerCase(), mod)
          return next
        })
      },
      (error: unknown) => {
        if (cancelled) return
        const message = error instanceof Error ? error.message : String(error)
        setLoadError({ component: matchedEntry.component, message })
      },
    )
    return () => {
      cancelled = true
    }
  }, [matchedEntry, loadedMod])

  if (entries.length === 0) {
    return <EmptyDesignHost />
  }

  // Index page when no component is selected in gallery mode.
  if (mode !== 'frame' && !requested) {
    return (
      <ComponentIndexView
        entries={entries}
        widthsParam={params.get('widths')}
        themesParam={params.get('themes')}
        onNavigate={navigate}
      />
    )
  }

  if (!matchedEntry) {
    return <EmptyDesignHost />
  }

  if (!loadedMod) {
    if (loadError && loadError.component.toLowerCase() === matchedEntry.component.toLowerCase()) {
      return <LoadErrorHost component={loadError.component} message={loadError.message} />
    }
    return (
      <div className="min-h-dvh bg-background p-6 font-mono text-xs text-muted-foreground">
        Loading {matchedEntry.component}…
      </div>
    )
  }

  if (mode === 'frame') {
    const scenarioId = params.get('scenario')
    const scenario = loadedMod.scenarios.find((s) => s.id === scenarioId) ?? loadedMod.scenarios[0]
    const theme: ResolvedTheme = params.get('theme') === 'light' ? 'light' : 'dark'
    if (!scenario) return <EmptyDesignHost />
    return (
      <FrameHost
        modules={[...loadedMap.values()]}
        initialModule={loadedMod}
        initialScenario={scenario}
        initialTheme={theme}
      />
    )
  }

  const allWidths = loadedMod.widths && loadedMod.widths.length > 0 ? [...loadedMod.widths] : [375, 768, 1280]
  const widthsParam = params.get('widths')
  const explicitWidths = widthsParam
    ? widthsParam
        .split(',')
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
    : []
  const initialWidths = explicitWidths.length > 0 ? explicitWidths : [defaultGalleryWidth(allWidths)]

  const themesParam = params.get('themes')
  const parsedThemes = (themesParam ?? (loadedMod.themes ?? ['dark', 'light']).join(','))
    .split(',')
    .filter((t): t is ResolvedTheme => t === 'dark' || t === 'light')
  const initialThemes = parsedThemes.length > 0 ? parsedThemes : (['dark', 'light'] as ResolvedTheme[])

  return (
    <MatrixView
      key={loadedMod.component}
      mod={loadedMod}
      entries={entries}
      allWidths={allWidths}
      initialWidths={initialWidths}
      initialThemes={initialThemes}
      onNavigate={navigate}
      onReplaceUrl={replaceUrl}
    />
  )
}
