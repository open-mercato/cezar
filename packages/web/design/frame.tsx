import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MemoryRouter } from 'react-router'
import { z } from 'zod'

import { Toaster } from '@/components/ui/toaster'
import { applyResolvedTheme, type ResolvedTheme } from '@/lib/theme'

import type { FrameTarget } from './frames'
import type { MergePatch } from './patch'
import { isEditable, resolveScenario } from './resolve'
import type { DesignScenario, DesignScenarioEntry, DesignScenarioModule } from './types'

export interface DesignCatalogItem {
  component: string
  scenarios: Array<{ id: string; label: string; editable: boolean }>
  widths: number[]
  themes: ResolvedTheme[]
  /** JSON Schema of a scenario's `data` when the module has controls. */
  schema?: unknown
}

declare global {
  interface Window {
    __cezDesign?: {
      /** Loaded modules with their scenarios (frame mode loads only the one it shows). */
      list: () => DesignCatalogItem[]
      /** Every discovered component, loaded or not. */
      entries?: () => Array<{ component: string; file?: string; scenarioCount?: number }>
      /** Show a component/scenario/theme (+ patch); resolves once it has rendered. */
      set: (next: { component: string; scenario: string; theme: ResolvedTheme; patch?: MergePatch }) => Promise<void> | void
    }
  }
}

export function catalogItem(mod: DesignScenarioModule): DesignCatalogItem {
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
    scenarios: mod.scenarios.map((s) => ({ id: s.id, label: s.label, editable: isEditable(mod, s) })),
    widths: [...(mod.widths ?? [375, 768, 1280])],
    themes: [...(mod.themes ?? ['dark', 'light'])],
    ...(schema ? { schema } : {}),
  }
}

function createDesignQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
      mutations: { retry: false },
    },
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

function FrameCanvas({ mod, scenario, patch, theme }: { mod: DesignScenarioModule; scenario: DesignScenario; patch?: MergePatch; theme: ResolvedTheme }) {
  const [resolved] = useState(() => resolveScenario(mod, scenario, patch))
  const [queryClient] = useState(() => {
    frameStorage?.clear()
    const qc = createDesignQueryClient()
    resolved.seed(qc)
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
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(postHeight)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const content = resolved.render()
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <main
          ref={mainRef}
          data-cez-design-canvas="true"
          data-cez-design-shown={`${mod.component}:${scenario.id}`}
          className="bg-background p-4 text-foreground"
        >
          {resolved.wrap ? resolved.wrap(content) : content}
        </main>
        <Toaster />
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

export function findEntry(entries: readonly DesignScenarioEntry[], component: string | null | undefined): DesignScenarioEntry | undefined {
  if (!component) return undefined
  return entries.find((e) => e.component.toLowerCase() === component.toLowerCase())
}

interface FrameState {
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
      list: () => [...loaded.current.values()].map(catalogItem),
      entries: () => entries.map(({ component, file, scenarioCount }) => ({ component, file, scenarioCount })),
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
          setState({ mod: mod!, scenario, theme, ...(patch ? { patch } : {}) })
        })
      },
    }
    return () => {
      // Supersede any set() still loading its module, so it never sets state after unmount.
      seq.current += 1
      delete window.__cezDesign
    }
  }, [entries])

  return (
    <FrameCanvas
      key={`${state.mod.component}:${state.scenario.id}:${JSON.stringify(state.patch ?? {})}`}
      mod={state.mod}
      scenario={state.scenario}
      patch={state.patch}
      theme={state.theme}
    />
  )
}
