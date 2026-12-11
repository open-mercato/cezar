import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { modules } from 'virtual:cezar-design-entries'

import { Toaster } from '@/components/ui/toaster'
import { applyResolvedTheme, type ResolvedTheme } from '@/lib/theme'
import '@/styles/index.css'

import type { DesignScenario, DesignScenarioModule } from './types'

// Intercept unseeded `/api/` calls so loading-state scenarios stay pending without hitting
// a nonexistent backend or producing network errors in headless Chromium.
const nativeFetch = window.fetch.bind(window)
window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.startsWith('/api/') || url.includes('/api/v1/')) {
    return new Promise<Response>(() => {})
  }
  return nativeFetch(input, init)
}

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
      if (h > 0) window.parent?.postMessage({ type: 'cez-design-height', id: window.name, height: h }, '*')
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
  initialModule,
  initialScenario,
  initialTheme,
}: {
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
  }, [])

  // Keyed on component+scenario so switching scenarios resets local state and QueryClient cleanly.
  return (
    <FrameCanvas
      key={`${state.mod.component}:${state.scenario.id}`}
      scenario={state.scenario}
      theme={state.theme}
    />
  )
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
  const [height, setHeight] = useState(260)
  const [sized, setSized] = useState(false)

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type === 'cez-design-height' && e.data?.id === frameId && typeof e.data.height === 'number') {
        setHeight(Math.max(80, Math.ceil(e.data.height) + 2))
        setSized(true)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [frameId])

  return (
    <iframe
      name={frameId}
      title={title}
      src={src}
      data-sized={sized ? 'true' : 'false'}
      style={{ width, height }}
      className="block rounded-md border border-border bg-background"
    />
  )
}

function MatrixView({
  mod,
  widths,
  themes,
}: {
  mod: DesignScenarioModule
  widths: number[]
  themes: ResolvedTheme[]
}) {
  return (
    <div className="min-h-dvh bg-background p-6 text-foreground">
      <header className="mb-6 flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-3">
        <h1 className="text-lg font-semibold">{mod.component}</h1>
        <p className="font-mono text-xs text-muted-foreground">
          {mod.scenarios.length} scenarios · {themes.join(' / ')} · {widths.map((w) => `${w}px`).join(' · ')}
        </p>
      </header>
      <div className="space-y-8">
        {mod.scenarios.map((scenario) => (
          <section key={scenario.id} className="space-y-3">
            <h2 className="text-sm font-medium text-foreground">
              {scenario.label}{' '}
              <span className="font-mono text-xs text-muted-foreground">({scenario.id})</span>
            </h2>
            <div className="space-y-4">
              {themes.map((theme) => (
                <div key={theme} className="flex flex-wrap items-start gap-4">
                  {widths.map((width) => {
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

function DesignApp() {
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
    if (!scenario) return null
    return <FrameHost initialModule={mod} initialScenario={scenario} initialTheme={theme} />
  }

  const widths = (params.get('widths') ?? (mod.widths ?? [375, 768, 1280]).join(','))
    .split(',')
    .map((n) => Number(n.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
  const themes = (params.get('themes') ?? (mod.themes ?? ['dark', 'light']).join(','))
    .split(',')
    .filter((t): t is ResolvedTheme => t === 'dark' || t === 'light')

  return (
    <MatrixView
      mod={mod}
      widths={widths.length ? widths : [375, 768, 1280]}
      themes={themes.length ? themes : ['dark', 'light']}
    />
  )
}

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <DesignApp />
    </StrictMode>,
  )
}
