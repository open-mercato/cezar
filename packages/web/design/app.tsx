import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MemoryRouter } from 'react-router'

import { Toaster } from '@/components/ui/toaster'
import { applyResolvedTheme, type ResolvedTheme } from '@/lib/theme'

import type { DesignScenario, DesignScenarioModule } from './types'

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
    const postHeight = () => {
      const h = Math.ceil(el.getBoundingClientRect().height)
      if (h > 0) window.parent?.postMessage({ type: 'cez-design-height', id: window.name, height: h }, window.location.origin)
    }
    postHeight()
    const observer = new ResizeObserver(postHeight)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const content = scenario.render()
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <main ref={mainRef} data-cez-design-canvas="true" className="bg-background p-4 text-foreground">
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
        if (mod && scenario) setState({ mod, scenario, theme })
      },
    }
    return () => {
      delete window.__cezDesign
    }
  }, [modules])

  return (
    <FrameCanvas
      key={`${state.mod.component}:${state.scenario.id}`}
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

function MatrixView({
  mod,
  allWidths,
  initialWidths,
  initialThemes,
}: {
  mod: DesignScenarioModule
  allWidths: readonly number[]
  initialWidths: readonly number[]
  initialThemes: readonly ResolvedTheme[]
}) {
  const [activeWidths, setActiveWidths] = useState<readonly number[]>(initialWidths)
  const [activeThemes, setActiveThemes] = useState<readonly ResolvedTheme[]>(initialThemes)

  const isAllWidths = activeWidths.length === allWidths.length && allWidths.every((w) => activeWidths.includes(w))
  const themeMode: 'both' | 'dark' | 'light' =
    activeThemes.length === 2 ? 'both' : activeThemes[0] === 'light' ? 'light' : 'dark'

  const chipClass = (active: boolean) =>
    active
      ? 'rounded-md border border-primary bg-primary px-2.5 py-1 font-mono text-xs text-primary-foreground'
      : 'rounded-md border border-border bg-card px-2.5 py-1 font-mono text-xs text-muted-foreground hover:text-foreground'

  return (
    <div className="min-h-dvh bg-background p-6 text-foreground">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div>
          <h1 className="text-lg font-semibold">{mod.component}</h1>
          <p className="font-mono text-xs text-muted-foreground">
            {mod.scenarios.length} scenarios · {activeThemes.join(' / ')} · {activeWidths.map((w) => `${w}px`).join(' · ')}
          </p>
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
                  onClick={() => setActiveWidths([w])}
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
                onClick={() => setActiveWidths([...allWidths])}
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
              onClick={() => setActiveThemes(['dark', 'light'])}
            >
              Dark + Light
            </button>
            <button
              type="button"
              aria-pressed={themeMode === 'dark'}
              className={chipClass(themeMode === 'dark')}
              onClick={() => setActiveThemes(['dark'])}
            >
              Dark
            </button>
            <button
              type="button"
              aria-pressed={themeMode === 'light'}
              className={chipClass(themeMode === 'light')}
              onClick={() => setActiveThemes(['light'])}
            >
              Light
            </button>
          </div>
        </div>
      </header>
      <div className="space-y-8">
        {mod.scenarios.map((scenario) => (
          <section key={scenario.id} className="space-y-3">
            <h2 className="text-sm font-medium text-foreground">
              {scenario.label}{' '}
              <span className="font-mono text-xs text-muted-foreground">({scenario.id})</span>
            </h2>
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
        ))}
      </div>
    </div>
  )
}

function EmptyDesignHost() {
  useEffect(() => {
    window.__cezDesign = {
      list: () => [],
      set: () => {},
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

export function DesignApp({ modules }: { modules: readonly DesignScenarioModule[] }) {
  const params = new URLSearchParams(window.location.search)
  const mode = params.get('mode') ?? 'matrix'
  const requested = params.get('component')
  const mod =
    (requested ? modules.find((m) => m.component.toLowerCase() === requested.toLowerCase()) : undefined) ??
    modules[0]

  if (!mod) {
    return <EmptyDesignHost />
  }

  if (mode === 'frame') {
    const scenarioId = params.get('scenario')
    const scenario = mod.scenarios.find((s) => s.id === scenarioId) ?? mod.scenarios[0]
    const theme: ResolvedTheme = params.get('theme') === 'light' ? 'light' : 'dark'
    if (!scenario) return <EmptyDesignHost />
    return <FrameHost modules={modules} initialModule={mod} initialScenario={scenario} initialTheme={theme} />
  }

  const allWidths = mod.widths && mod.widths.length > 0 ? [...mod.widths] : [375, 768, 1280]
  const widthsParam = params.get('widths')
  const explicitWidths = widthsParam
    ? widthsParam
        .split(',')
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isFinite(n) && n > 0)
    : []
  // Default gallery shows dark+light at one width for instant load; full matrix is one click away
  // (or requested directly via `?widths=375,768,1280`).
  const initialWidths = explicitWidths.length > 0 ? explicitWidths : [defaultGalleryWidth(allWidths)]

  const themesParam = params.get('themes')
  const parsedThemes = (themesParam ?? (mod.themes ?? ['dark', 'light']).join(','))
    .split(',')
    .filter((t): t is ResolvedTheme => t === 'dark' || t === 'light')
  const initialThemes = parsedThemes.length > 0 ? parsedThemes : (['dark', 'light'] as ResolvedTheme[])

  return (
    <MatrixView
      mod={mod}
      allWidths={allWidths}
      initialWidths={initialWidths}
      initialThemes={initialThemes}
    />
  )
}
