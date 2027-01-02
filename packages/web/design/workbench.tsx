import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, LayoutGridIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { Toaster } from '@/components/ui/toaster'
import { applyResolvedTheme, type ResolvedTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'

import { ALL_SCENARIOS, addressCommand, addressQuery, addressUrl, type DesignAddress, isNavigation, parseAddress } from './address'
import { categoriesOf, isDesignTag } from './catalog'
import { ComponentIndex, type IndexFilters } from './component-index'
import { ControlsForm } from './controls-panel'
import { findGroup, groupScenarios } from './groups'
import { catalogItem, entrySummary, findEntry, InlineFrame, loadEntry } from './frame'
import { AutoIframe, type FrameTarget } from './frames'
import { cloneJson, diffDataPatch, patchPaths } from './patch'
import { isEditable, scenarioData } from './resolve'
import { formFromZod, schemaIssue } from './schema-form'
import { scenarioSnippet } from './snippet'
import {
  hasEdit,
  isGroupCollapsed,
  pushRecent,
  readCollapsedGroups,
  readEdit,
  readEdits,
  readIndexFilters,
  readLastScenario,
  readRecent,
  toggleCollapsedGroup,
  writeEdit,
  writeIndexFilters,
  writeLastScenario,
} from './storage'
import { DESIGN_STATIC, type RenderMode, writeHistory } from './static'
import { DesignSwitcher, type SwitcherMode } from './switcher'
import type { DesignScenario, DesignScenarioEntry, DesignScenarioModule } from './types'

const DEFAULT_WIDTHS = [375, 768, 1280]

export function defaultGalleryWidth(allWidths: readonly number[]): number {
  if (allWidths.includes(768)) return 768
  return allWidths[Math.floor(allWidths.length / 2)] ?? allWidths[0] ?? 768
}

const CHIP = 'rounded-md px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground aria-pressed:shadow-[inset_0_0_0_1px_var(--border)]'
const GROUP = 'inline-flex items-center gap-0.5 rounded-lg border border-border bg-background p-0.5'
const BTN = 'rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:border-muted-foreground disabled:opacity-50'

function useCanvasWidth(ref: React.RefObject<HTMLElement | null>, layout: unknown): number {
  const [width, setWidth] = useState(1000)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => setWidth(el.clientWidth)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, layout])
  return width
}

const PHONE_QUERY = '(max-width: 639px)'

/** Narrow viewports get the phone layout: one scenario, full width, picker and controls in a bottom sheet. */
export function useIsPhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(PHONE_QUERY)
    const update = () => setPhone(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return phone
}

function copyText(text: string): void {
  void navigator.clipboard?.writeText(text).catch(() => {})
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div role="presentation" className="fixed inset-0 z-50 flex items-center justify-center bg-black/55" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label={title} className="max-h-[86vh] w-[min(760px,92vw)] overflow-auto rounded-xl border border-border bg-card p-4 shadow-2xl">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold">{title}</h2>
          <button type="button" className={BTN} onClick={onClose}>
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

function CodeBlock({ label, code }: { label: string; code: string }) {
  return (
    <div className="mt-3">
      <div className="mb-1 flex items-center justify-between">
        <span className="text-micro font-medium tracking-wide text-muted-foreground uppercase">{label}</span>
        <button type="button" className={BTN} onClick={() => copyText(code)}>
          Copy
        </button>
      </div>
      <pre className="max-h-80 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-all">{code}</pre>
    </div>
  )
}

/** Filters with unknown tags or categories dropped (a stale link or a renamed folder). */
function knownFilters(f: IndexFilters, entries: readonly DesignScenarioEntry[]): IndexFilters {
  const category = f.category && categoriesOf(entries).includes(f.category) ? f.category : undefined
  return { q: f.q ?? '', ...(category ? { category } : {}), tags: (f.tags ?? []).filter(isDesignTag) }
}

/** Scenario ids in the sidebar's order (grouped when the module groups them). */
function orderedIds(scenarios: readonly DesignScenario[]): string[] {
  const groups = groupScenarios(scenarios)
  return (groups.length ? groups.flatMap((g) => g.scenarios) : scenarios).map((s) => s.id)
}

/** The index filters an address names, or none when it names none. */
function filtersFromAddress(address: DesignAddress, entries: readonly DesignScenarioEntry[]): IndexFilters | undefined {
  const unmatched = address.component && !findEntry(entries, address.component) ? address.component : undefined
  if (!address.q && !address.category && !address.tags?.length && !unmatched) return undefined
  return knownFilters({ q: address.q ?? unmatched ?? '', category: address.category, tags: address.tags ?? [] }, entries)
}

export function Workbench({ entries, renderMode = DESIGN_STATIC ? 'inline' : 'iframe' }: { entries: readonly DesignScenarioEntry[]; renderMode?: RenderMode }) {
  const inline = renderMode === 'inline'
  const isPhone = useIsPhone()
  const [sheet, setSheet] = useState<'scenarios' | 'controls' | null>(null)
  const [phoneWidth, setPhoneWidth] = useState<number | 'fit'>('fit')
  // A single-entry page (the single-file build) always shows its one component, Back to `?` included.
  const readAddress = useCallback(() => {
    const parsed = parseAddress(window.location.search)
    const only = entries.length === 1 ? entries[0] : undefined
    return only && !parsed.component ? { ...parsed, component: only.component } : parsed
  }, [entries])
  const [address, setAddressState] = useState<DesignAddress>(() => {
    const opened = readAddress()
    // The Assets view passes the cockpit's theme as `#theme=`.
    const hashTheme = /(?:^#|&)theme=(dark|light)\b/.exec(window.location.hash)?.[1] as ResolvedTheme | undefined
    return renderMode === 'inline' && hashTheme && !opened.themes ? { ...opened, themes: [hashTheme] } : opened
  })
  const addressRef = useRef(address)
  addressRef.current = address
  const [loaded, setLoaded] = useState<ReadonlyMap<string, DesignScenarioModule>>(() => new Map())
  const [loadError, setLoadError] = useState<string>()
  const [recent, setRecent] = useState(readRecent)
  const [edits, setEdits] = useState(readEdits)
  const [collapsed, setCollapsed] = useState(readCollapsedGroups)
  const [switcher, setSwitcher] = useState<{ mode: SwitcherMode; query?: string } | null>(null)
  // The index's search and filters: the URL's when it names any (a link, `--category`), else the last ones used.
  const [filters, setFiltersState] = useState<IndexFilters>(() => filtersFromAddress(address, entries) ?? knownFilters(readIndexFilters(), entries))
  const [tab, setTab] = useState<'controls' | 'json'>('controls')
  const [dialog, setDialog] = useState<'save' | 'share' | null>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const canvasWidth = useCanvasWidth(canvasRef, isPhone)

  const entry = findEntry(entries, address.component)
  const mod = entry ? loaded.get(entry.component.toLowerCase()) : undefined

  /** Write an address: component/scenario switches push history (Back returns); edits replace it. */
  // The single-file build keeps its own path (`file://…/design-X.html`); only the query is the address.
  const urlFor = useCallback(
    (next: DesignAddress) => {
      if (!inline) return addressUrl(next)
      const query = addressQuery(next)
      return `${window.location.pathname}${query ? `?${query}` : ''}`
    },
    [inline],
  )

  const go = useCallback((next: DesignAddress) => {
    writeHistory(isNavigation(addressRef.current, next) ? 'push' : 'replace', urlFor(next))
    addressRef.current = next
    setAddressState(next)
  }, [urlFor])

  /** The index's part of an address (only the index view carries it). */
  const indexAddress = (base: DesignAddress, f: IndexFilters): DesignAddress => {
    const next: DesignAddress = { ...base }
    delete next.component
    delete next.scenario
    delete next.patch
    delete next.q
    delete next.category
    delete next.tags
    if (f.q) next.q = f.q
    if (f.category) next.category = f.category
    if (f.tags.length) next.tags = [...f.tags]
    return next
  }
  const setFilters = (next: IndexFilters) => {
    setFiltersState(next)
    writeIndexFilters(next)
    if (!findEntry(entries, addressRef.current.component)) go(indexAddress(addressRef.current, next))
  }
  const goHome = () => {
    setSwitcher(null)
    setSheet(null)
    go(indexAddress(addressRef.current, filters))
  }

  // A link naming an unknown category or tag: replace the URL once so it stops carrying what was dropped.
  useEffect(() => {
    if (findEntry(entries, addressRef.current.component)) return
    const raw = new URLSearchParams(window.location.search)
    if (!raw.has('category') && !raw.has('tags')) return
    const rawTags = raw.get('tags')?.split(',').map((t) => t.trim()).filter(Boolean) ?? []
    const dropped = (raw.has('category') && raw.get('category') !== filters.category) || rawTags.length !== filters.tags.length
    if (!dropped) return
    const next = indexAddress(addressRef.current, filters)
    writeHistory('replace', urlFor(next))
    addressRef.current = next
    setAddressState(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, at mount
  }, [])

  useEffect(() => {
    const onPop = () => {
      const next = readAddress()
      setAddressState(next)
      // Back to an index address restores that address's filters (none named: an unfiltered index).
      if (!findEntry(entries, next.component)) {
        const restored = filtersFromAddress(next, entries) ?? { q: '', tags: [] }
        setFiltersState(restored)
        writeIndexFilters(restored)
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [readAddress, entries])

  const ensureLoaded = useCallback((e: DesignScenarioEntry) => {
    const key = e.component.toLowerCase()
    return loadEntry(e).then((m) => {
      setLoaded((prev) => (prev.get(key) === m ? prev : new Map(prev).set(key, m)))
      return m
    })
  }, [])

  useEffect(() => {
    setLoadError(undefined)
    if (!entry || mod) return
    // A late rejection for a component the user already left must not paint over the current view.
    let cancelled = false
    ensureLoaded(entry).catch((error: unknown) => {
      if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error))
    })
    return () => {
      cancelled = true
    }
  }, [entry, mod, ensureLoaded])

  // Fill in the scenario once the module is known, without adding a history entry.
  useEffect(() => {
    if (!mod) return
    const current = addressRef.current
    // A load that lands after the user left (All, Back) must not put its component back.
    if (findEntry(entries, current.component)?.component !== mod.component) return
    const valid = current.scenario === ALL_SCENARIOS || mod.scenarios.some((s) => s.id === current.scenario)
    // A partial name (`?component=mergebox`) is rewritten to the canonical one, without a history entry.
    if (valid) {
      if (current.component === mod.component) return
      const canonical = { ...current, component: mod.component }
      writeHistory('replace', urlFor(canonical))
      addressRef.current = canonical
      setAddressState(canonical)
      return
    }
    // The single-file build opens on the module's first scenario (its most common state), not on a pick
    // remembered from an earlier build of the same component.
    const remembered = inline ? undefined : readLastScenario(mod.component)
    const scenario = (mod.scenarios.find((s) => s.id === remembered) ?? mod.scenarios[0])?.id
    if (!scenario) return
    const patch = current.scenario ? current.patch : readEdit(mod.component, scenario)
    const next = { ...current, component: mod.component, scenario, ...(patch ? { patch } : {}) }
    if (!patch) delete next.patch
    writeHistory('replace', urlFor(next))
    addressRef.current = next
    setAddressState(next)
  }, [mod, address.scenario, urlFor, inline, entries])

  useEffect(() => {
    if (mod && address.scenario && address.scenario !== ALL_SCENARIOS) writeLastScenario(mod.component, address.scenario)
  }, [mod, address.scenario])

  const pickScenario = useCallback(
    (scenario: string, component = addressRef.current.component) => {
      if (!component) return
      const patch = scenario === ALL_SCENARIOS ? undefined : readEdit(component, scenario)
      const next: DesignAddress = { ...addressRef.current, component, scenario }
      delete next.q
      delete next.category
      delete next.tags
      delete next.group
      if (patch) next.patch = patch
      else delete next.patch
      go(next)
      setSwitcher(null)
    },
    [go],
  )

  /** Stack one group: `scenario=all&group=<slug>`. */
  const pickGroup = useCallback(
    (group: string, component = addressRef.current.component) => {
      if (!component) return
      const next: DesignAddress = { ...addressRef.current, component, scenario: ALL_SCENARIOS, group }
      delete next.q
      delete next.category
      delete next.tags
      delete next.patch
      go(next)
      setSwitcher(null)
    },
    [go],
  )

  // The phone shows one scenario at a time, so "all" (or a group) lands on its first one.
  useEffect(() => {
    if (!mod || !isPhone || addressRef.current.scenario !== ALL_SCENARIOS) return
    const first = (findGroup(groupScenarios(mod.scenarios), addressRef.current.group)?.scenarios ?? mod.scenarios)[0]
    if (first) pickScenario(first.id)
  }, [isPhone, mod, address.scenario, pickScenario])

  const pickComponent = useCallback(
    (component: string, scenario?: string) => {
      const e = findEntry(entries, component)
      if (!e) return
      setRecent(pushRecent(e.component))
      setSwitcher(null)
      const known = loaded.get(e.component.toLowerCase())
      const target = scenario ?? readLastScenario(e.component) ?? known?.scenarios[0]?.id
      const next: DesignAddress = { ...addressRef.current, component: e.component }
      delete next.q
      delete next.category
      delete next.tags
      delete next.patch
      delete next.group
      if (target) {
        next.scenario = target
        const patch = readEdit(e.component, target)
        if (patch) next.patch = patch
      } else delete next.scenario
      go(next)
    },
    [entries, go, loaded],
  )

  const scenarios: readonly DesignScenario[] = mod?.scenarios ?? []
  const showAll = address.scenario === ALL_SCENARIOS
  const scenario = showAll ? undefined : scenarios.find((s) => s.id === address.scenario)
  const groups = useMemo(() => groupScenarios(scenarios), [scenarios])
  // The sidebar's order: grouped, so stepping and "n/N" follow what the user sees.
  const ordered = useMemo(() => (groups.length ? groups.flatMap((g) => g.scenarios) : scenarios), [groups, scenarios])
  const scenarioIndex = scenario ? ordered.indexOf(scenario) : -1
  const activeGroup = showAll ? findGroup(groups, address.group) : undefined
  const groupOf = (id: string | undefined) => groups.find((g) => g.scenarios.some((s) => s.id === id))
  const toggleGroup = (key: string) => mod && setCollapsed(toggleCollapsedGroup(mod.component, key))

  const step = useCallback(
    (delta: number) => {
      if (!mod || mod.scenarios.length === 0) return
      const ids = [ALL_SCENARIOS, ...orderedIds(mod.scenarios)]
      const i = Math.max(0, ids.indexOf(addressRef.current.scenario ?? ''))
      pickScenario(ids[(i + delta + ids.length) % ids.length]!)
    },
    [mod, pickScenario],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement
      const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable)
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSwitcher({ mode: 'component' })
        return
      }
      if (typing) return
      if (e.key === '/' && addressRef.current.component) {
        e.preventDefault()
        setSwitcher({ mode: 'scenario' })
      } else if (e.key === '[') step(-1)
      else if (e.key === ']') step(1)
      else if (e.key === 'Escape') {
        setSwitcher(null)
        setDialog(null)
        setSheet(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step])

  const allWidths = mod?.widths?.length ? [...mod.widths] : DEFAULT_WIDTHS
  const widths = address.widths ?? [defaultGalleryWidth(allWidths)]
  const requestedThemes: ResolvedTheme[] = address.themes ?? (mod?.themes ? [...mod.themes] : ['dark', 'light'])
  // Inline cells share one document, so they share one theme; the phone shows one theme too.
  const themes: ResolvedTheme[] = inline || isPhone ? [requestedThemes[0] ?? 'dark'] : requestedThemes
  const documentTheme = inline ? themes[0]! : undefined
  useEffect(() => {
    if (documentTheme) applyResolvedTheme(document.documentElement, documentTheme)
  }, [documentTheme])

  const setWidths = (next: number[]) => go({ ...addressRef.current, widths: next })
  const setThemes = (next: ResolvedTheme[]) => go({ ...addressRef.current, themes: next })

  // Gallery-level agent hook: same `set` as a frame, but it moves the whole gallery.
  useEffect(() => {
    window.__cezDesign = {
      list: () => [...loaded.values()].map((m) => catalogItem(m, findEntry(entries, m.component))),
      entries: () => entries.map(entrySummary),
      set: async ({ component, scenario: id, theme, patch }) => {
        const e = findEntry(entries, component)
        if (!e) return
        await ensureLoaded(e)
        go({ ...addressRef.current, component: e.component, scenario: id, themes: [theme], ...(patch ? { patch } : { patch: undefined }) })
      },
      measureHeight: () => document.documentElement.scrollHeight,
    }
    return () => {
      delete window.__cezDesign
    }
  }, [entries, loaded, ensureLoaded, go])

  const editable = Boolean(mod && scenario && isEditable(mod, scenario))
  const baseData = mod && scenario ? scenarioData(mod, scenario) : undefined
  const data = mod && scenario ? scenarioData(mod, scenario, address.patch) : undefined
  const form = useMemo(() => (mod?.controls ? formFromZod(mod.controls.schema) : undefined), [mod])
  const issue = editable && mod?.controls ? schemaIssue(mod.controls.schema, data) : undefined
  const changed = address.patch ? patchPaths(address.patch) : []

  const setData = (next: unknown) => {
    if (!mod || !scenario) return
    const patch = diffDataPatch(baseData, next)
    const usable = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : undefined
    writeEdit(mod.component, scenario.id, usable)
    setEdits(readEdits())
    const nextAddress = { ...addressRef.current }
    if (usable) nextAddress.patch = usable
    else delete nextAddress.patch
    go(nextAddress)
  }
  const reset = () => setData(cloneJson(baseData))

  const zoomFor = (w: number) => Math.min(1, Math.max(0.3, (canvasWidth - 48) / (w + 2)))
  const frameCell = (slotKey: string, target: FrameTarget, w: number, title: string) => {
    const z = zoomFor(w)
    return (
      <div key={slotKey} className="flex flex-col gap-1">
        <div className="flex gap-2 font-mono text-[11px] text-muted-foreground">
          <span>
            {target.theme} · {w}px
          </span>
          {z < 1 ? <span>{Math.round(z * 100)}%</span> : null}
        </div>
        {renderCell(slotKey, target, w, z, title)}
      </div>
    )
  }
  const renderCell = (slotKey: string, target: FrameTarget, w: number, z: number, title: string) =>
    inline && mod ? (
      <InlineFrame mod={mod} target={target} width={w} zoom={z} title={title} storageScope={`${mod.component}|${address.scenario ?? ''}|${JSON.stringify(address.patch ?? {})}`} />
    ) : <AutoIframe target={target} width={w} zoom={z} frameId={`slot:${slotKey}`} title={title} />

  const shareUrl = `${window.location.origin}${addressUrl({ ...address, themes, widths })}`
  const themeChoices = inline
    ? ([
        ['Dark', ['dark']],
        ['Light', ['light']],
      ] as const)
    : ([
        ['Dark + Light', ['dark', 'light']],
        ['Dark', ['dark']],
        ['Light', ['light']],
      ] as const)

  const sidebarItem = (s: DesignScenario, indent = false) => (
    <li key={s.id}>
      <button
        type="button"
        aria-current={s.id === address.scenario && !showAll}
        onClick={() => pickScenario(s.id)}
        className={cn(
          'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=true]:bg-muted aria-[current=true]:text-foreground aria-[current=true]:shadow-[inset_2px_0_0_var(--primary)]',
          indent && 'pl-4',
        )}
      >
        <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', mod && hasEdit(edits, mod.component, s.id) ? 'bg-primary' : 'shadow-[inset_0_0_0_1px_var(--border)]')} />
        <span className="flex min-w-0 flex-col">
          <span className="text-sm leading-snug">{s.label}</span>
          <span className="truncate font-mono text-[10.5px] text-muted-foreground">{s.id}</span>
        </span>
      </button>
    </li>
  )

  const switcherNode = switcher ? (
    <DesignSwitcher
      key={`${switcher.mode}:${switcher.query ?? ''}`}
      mode={switcher.mode}
      entries={entries}
      loaded={loaded}
      recent={recent}
      component={entry?.component}
      scenario={address.scenario}
      {...(activeGroup ? { group: activeGroup.key } : {})}
      edited={(c, s) => hasEdit(edits, c, s)}
      onPickGroup={(c, g) => {
        const e = findEntry(entries, c)
        if (!e) return
        if (e.component !== entry?.component) setRecent(pushRecent(e.component))
        pickGroup(g, e.component)
      }}
      initialQuery={switcher.query}
      onPickComponent={pickComponent}
      onPickScenario={(s) => pickScenario(s)}
      onPrefetch={(e) => void ensureLoaded(e).catch(() => {})}
      onClose={() => setSwitcher(null)}
      onTabToScenarios={(c) => {
        pickComponent(c)
        setSwitcher({ mode: 'scenario' })
      }}
      onShowIndex={(q) => {
        const next = { ...filters, q }
        setFiltersState(next)
        writeIndexFilters(next)
        setSwitcher(null)
        go(indexAddress(addressRef.current, next))
      }}
    />
  ) : null
  const homeButton = (
    <button
      type="button"
      data-slot="design-home"
      title="All components"
      onClick={goHome}
      className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <LayoutGridIcon aria-hidden="true" className="size-3.5" />
      All
    </button>
  )

  // No component picked: the component index is home.
  if (!entry && entries.length > 0) {
    const index = <ComponentIndex entries={entries} filters={filters} onFilters={setFilters} onPick={(c) => pickComponent(c)} phone={isPhone} onCopy={copyText} />
    if (isPhone) {
      return (
        <>
          {index}
          {/* The switcher hangs off `top-full` of its anchor: a zero-height strip pinned to the top of the screen. */}
          {switcherNode ? (
            <div data-slot="design-phone-switcher-anchor" className="fixed inset-x-0 top-1 z-50 h-0">
              {switcherNode}
            </div>
          ) : null}
        </>
      )
    }
    return (
      <div className="grid h-dvh grid-rows-[48px_minmax(0,1fr)] bg-background text-foreground">
        <header className="relative flex min-w-0 items-center gap-3 border-b border-border bg-card px-3">
          <h1 className="flex items-baseline gap-2 px-2 text-sm font-semibold">
            All components <span className="font-mono text-[11px] font-normal text-muted-foreground">{entries.length}</span>
          </h1>
          {switcherNode}
          <span className="flex-1" />
          <button
            type="button"
            data-slot="design-component-switcher"
            aria-haspopup="dialog"
            aria-expanded={switcher?.mode === 'component'}
            onClick={() => setSwitcher((s) => (s ? null : { mode: 'component' }))}
            className="flex min-w-[240px] items-center gap-2 rounded-md border border-border bg-background px-2.5 py-1 text-sm text-muted-foreground hover:text-foreground"
          >
            Find a component
            <kbd className="ml-auto rounded border border-border px-1 font-mono text-[10px]">⌘K</kbd>
          </button>
        </header>
        <main ref={canvasRef} data-slot="design-canvas" className="min-h-0 overflow-auto p-5">
          {index}
        </main>
        {inline ? <Toaster /> : null}
      </div>
    )
  }

  if (isPhone) {
    const phoneScenario = scenario ?? ordered[0]
    const phoneIndex = phoneScenario ? ordered.indexOf(phoneScenario) : -1
    const phoneEditable = Boolean(mod && phoneScenario && isEditable(mod, phoneScenario))
    const phoneStep = (delta: number) => {
      if (!ordered.length) return
      pickScenario(ordered[(phoneIndex + delta + ordered.length) % ordered.length]!.id)
    }
    const phoneItem = (s: DesignScenario, indent = false) => (
      <li key={s.id}>
        <button
          type="button"
          aria-current={s.id === phoneScenario?.id}
          onClick={() => {
            pickScenario(s.id)
            setSheet(null)
          }}
          className={cn('flex w-full items-center gap-2 rounded-md px-2.5 py-2.5 text-left text-sm text-muted-foreground aria-[current=true]:bg-muted aria-[current=true]:text-foreground', indent && 'pl-5')}
        >
          <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', mod && hasEdit(edits, mod.component, s.id) ? 'bg-primary' : 'shadow-[inset_0_0_0_1px_var(--border)]')} />
          {s.label}
        </button>
      </li>
    )
    const phoneGroup = phoneScenario ? groupOf(phoneScenario.id) : undefined
    const fitWidth = Math.max(240, canvasWidth - 24)
    const cellWidth = phoneWidth === 'fit' ? fitWidth : phoneWidth
    const cellZoom = phoneWidth === 'fit' ? 1 : Math.min(1, Math.max(0.3, fitWidth / (phoneWidth + 2)))
    const theme = themes[0]!
    return (
      <div data-slot="design-phone" className="grid h-dvh grid-rows-[44px_minmax(0,1fr)_52px] bg-background text-foreground">
        <header className="flex min-w-0 items-center gap-2 border-b border-border bg-card px-3">
          {entries.length > 1 ? homeButton : null}
          <button type="button" data-slot="design-component-switcher" onClick={() => setSwitcher({ mode: 'component' })} className="min-w-0 truncate text-left text-sm font-semibold">
            {entry?.component ?? 'Pick a component'}
          </button>
          <span className="flex-1" />
          <button
            type="button"
            data-slot="design-theme-toggle"
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            onClick={() => setThemes([theme === 'dark' ? 'light' : 'dark'])}
            className={cn(GROUP, 'px-2 py-1 text-xs text-muted-foreground')}
          >
            {theme === 'dark' ? 'Dark' : 'Light'}
          </button>
          <select
            aria-label="Viewport width"
            data-slot="design-width"
            value={String(phoneWidth)}
            onChange={(e) => setPhoneWidth(e.target.value === 'fit' ? 'fit' : Number(e.target.value))}
            className="rounded-lg border border-border bg-background px-1.5 py-1 text-xs text-muted-foreground"
          >
            <option value="fit">Fit</option>
            {allWidths.map((w) => (
              <option key={w} value={w}>
                {w}px
              </option>
            ))}
          </select>
        </header>
        {switcherNode}
        <main ref={canvasRef} data-slot="design-canvas" className="min-h-0 overflow-auto p-3">
          {!entry ? (
            <p className="text-sm text-muted-foreground">Pick a component.</p>
          ) : loadError ? (
            <p role="alert" className="font-mono text-xs text-danger">
              Failed to load {entry.component}: {loadError}
            </p>
          ) : !mod ? (
            <p className="font-mono text-xs text-muted-foreground">Loading {entry.component}…</p>
          ) : phoneScenario ? (
            <>
              {issue ? <SchemaIssue issue={issue} /> : null}
              {renderCell(
              `phone:${theme}`,
              { component: mod.component, scenario: phoneScenario.id, theme, ...(scenario && address.patch ? { patch: address.patch } : {}) },
              cellWidth,
              cellZoom,
              `${mod.component} — ${phoneScenario.label} (${theme}, ${cellWidth}px)`,
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">This component has no scenarios.</p>
          )}
        </main>
        <nav aria-label="Scenario" className="flex min-w-0 items-center gap-1 border-t border-border bg-card px-2">
          <button type="button" aria-label="Previous scenario" disabled={!mod} onClick={() => phoneStep(-1)} className="rounded p-2 text-muted-foreground">
            <ChevronLeftIcon className="size-4" />
          </button>
          <button type="button" data-slot="design-sheet-open" disabled={!mod} onClick={() => setSheet('scenarios')} className="flex min-w-0 flex-1 items-center justify-center gap-2 rounded-md px-2 py-1.5 text-sm">
            <span className="flex min-w-0 flex-col items-center leading-tight">
              {phoneGroup ? <span className="truncate text-[10.5px] text-muted-foreground">{phoneGroup.label}</span> : null}
              <span className="max-w-full truncate">{phoneScenario?.label ?? '…'}</span>
            </span>
            {mod && phoneScenario ? (
              <span className="font-mono text-[11px] text-muted-foreground">
                {phoneIndex + 1}/{ordered.length}
              </span>
            ) : null}
            {changed.length && scenario ? <span aria-label="edited" className="size-1.5 rounded-full bg-primary" /> : null}
          </button>
          <button type="button" aria-label="Next scenario" disabled={!mod} onClick={() => phoneStep(1)} className="rounded p-2 text-muted-foreground">
            <ChevronRightIcon className="size-4" />
          </button>
        </nav>
        {sheet ? (
          <div role="presentation" className="fixed inset-0 z-50 bg-black/45" onMouseDown={(e) => e.target === e.currentTarget && setSheet(null)}>
            <div role="dialog" aria-label="Scenarios and controls" data-slot="design-sheet" className="absolute inset-x-0 bottom-0 flex max-h-[75dvh] flex-col rounded-t-2xl border-t border-border bg-card pb-[env(safe-area-inset-bottom)] shadow-2xl">
              <div className="flex items-center gap-2 px-3 pt-2.5 pb-2">
                <div role="tablist" className={GROUP}>
                  {(['scenarios', 'controls'] as const).map((t) => (
                    <button key={t} type="button" role="tab" aria-selected={sheet === t} aria-pressed={sheet === t} onClick={() => setSheet(t)} className={cn(CHIP, 'px-3 py-1 text-sm')}>
                      {t === 'scenarios' ? 'Scenarios' : 'Controls'}
                    </button>
                  ))}
                </div>
                <span className="flex-1" />
                {sheet === 'controls' ? (
                  <button type="button" disabled={!phoneEditable || changed.length === 0} onClick={reset} className={cn(BTN, 'border-transparent bg-transparent')}>
                    Reset
                  </button>
                ) : null}
                <button type="button" onClick={() => setSheet(null)} className={BTN}>
                  Done
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto px-2 pb-3">
                {sheet === 'scenarios' ? (
                  <ul data-slot="design-scenario-list">
                    {groups.length === 0
                      ? scenarios.map((s) => phoneItem(s))
                      : groups.map((g) => {
                          const closed = mod ? isGroupCollapsed(collapsed, mod.component, g.key) : false
                          return (
                            <li key={g.key} data-slot="design-scenario-group">
                              <button type="button" aria-expanded={!closed} onClick={() => toggleGroup(g.key)} className="flex w-full items-center gap-1.5 px-2.5 pt-3 pb-1.5 text-left text-xs font-semibold">
                                <ChevronDownIcon aria-hidden="true" className={cn('size-3 shrink-0 text-muted-foreground transition-transform', closed && '-rotate-90')} />
                                {g.label}
                                <span className="font-mono text-[11px] font-normal text-muted-foreground">{g.scenarios.length}</span>
                                {closed && g.scenarios.some((x) => x.id === phoneScenario?.id) ? <span aria-label="current scenario inside" className="size-1.5 rounded-full bg-primary" /> : null}
                              </button>
                              {closed ? null : <ul>{g.scenarios.map((s) => phoneItem(s, true))}</ul>}
                            </li>
                          )
                        })}
                  </ul>
                ) : !scenario || !phoneEditable || !form ? (
                  <p className="px-1 text-xs text-muted-foreground">This scenario has no data to edit live.</p>
                ) : (
                  <div data-slot="design-controls" className="px-1">
                    {issue ? <SchemaIssue issue={issue} /> : null}
                    <ControlsForm node={form} value={data} base={baseData} onChange={setData} />
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}
        {inline ? <Toaster /> : null}
      </div>
    )
  }

  return (
    <div className="grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[48px_minmax(0,1fr)] bg-background text-foreground">
      <header className="relative flex min-w-0 items-center gap-3 border-b border-border bg-card px-3">
        <nav aria-label="Component and scenario" className="flex min-w-0 items-center gap-0.5">
          {entries.length > 1 ? homeButton : null}
          <button
            type="button"
            data-slot="design-component-switcher"
            aria-haspopup="dialog"
            aria-expanded={switcher?.mode === 'component'}
            onClick={() => setSwitcher((s) => (s?.mode === 'component' ? null : { mode: 'component' }))}
            className="flex max-w-[280px] items-center gap-1.5 rounded-md px-2 py-1 text-sm font-semibold hover:bg-muted aria-expanded:bg-muted"
          >
            <span className="truncate">{entry?.component ?? 'Pick a component'}</span>
            <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <kbd className="rounded border border-border px-1 font-mono text-[10px] font-normal text-muted-foreground">⌘K</kbd>
          </button>
          {entry ? (
            <>
              <span aria-hidden="true" className="text-muted-foreground">
                /
              </span>
              <button
                type="button"
                data-slot="design-scenario-switcher"
                aria-haspopup="dialog"
                aria-expanded={switcher?.mode === 'scenario'}
                disabled={!mod}
                onClick={() => setSwitcher((s) => (s?.mode === 'scenario' ? null : { mode: 'scenario' }))}
                className="flex max-w-[420px] min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-sm hover:bg-muted aria-expanded:bg-muted"
              >
                {scenario && groupOf(scenario.id) ? <span className="shrink-0 text-muted-foreground">{groupOf(scenario.id)!.label} ›</span> : null}
                <span className="min-w-0 truncate">{activeGroup ? `All ${activeGroup.label}` : showAll ? 'All scenarios' : (scenario?.label ?? '…')}</span>
                {mod && scenario ? (
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                    {scenarioIndex + 1}/{scenarios.length}
                  </span>
                ) : null}
                <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
              <button type="button" aria-label="Previous scenario ([)" title="Previous scenario ([)" disabled={!mod} onClick={() => step(-1)} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                <ChevronLeftIcon className="size-3.5" />
              </button>
              <button type="button" aria-label="Next scenario (])" title="Next scenario (])" disabled={!mod} onClick={() => step(1)} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                <ChevronRightIcon className="size-3.5" />
              </button>
            </>
          ) : null}
        </nav>
        {switcherNode}
        <span className="flex-1" />
        <button
          type="button"
          data-slot="design-address"
          title="This exact state as a URL — click for URL, CLI and agent command"
          onClick={() => setDialog('share')}
          className="min-w-[60px] shrink truncate rounded-md border border-border bg-background px-2 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground"
          style={{ maxWidth: 360 }}
        >
          {addressUrl({ ...address, themes, widths }).replace('/design/index.html', '/design/')}
        </button>
        <div role="group" aria-label="Themes" className={GROUP}>
          {themeChoices.map(([name, value]) => (
            <button key={name} type="button" aria-pressed={themes.join() === value.join()} onClick={() => setThemes([...value])} className={CHIP}>
              {name}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Viewport widths" className={GROUP}>
          {allWidths.map((w) => (
            <button
              key={w}
              type="button"
              title="Shift-click to add or remove"
              aria-pressed={widths.length === 1 && widths[0] === w ? true : widths.includes(w) && widths.length < allWidths.length}
              onClick={(e) => {
                if (e.shiftKey) {
                  const next = widths.includes(w) ? widths.filter((x) => x !== w) : [...widths, w].sort((a, b) => a - b)
                  if (next.length) setWidths(next)
                } else setWidths([w])
              }}
              className={CHIP}
            >
              {w}px
            </button>
          ))}
          <button type="button" aria-pressed={widths.length === allWidths.length && allWidths.every((w) => widths.includes(w))} onClick={() => setWidths([...allWidths])} className={CHIP}>
            All widths
          </button>
        </div>
      </header>

      <div className="grid min-h-0 grid-cols-[220px_minmax(0,1fr)_340px]">
        <aside aria-label="Scenarios" className="flex min-h-0 flex-col border-r border-border bg-card">
          <div className="flex items-center justify-between px-3 pt-3 pb-1.5 text-micro font-medium tracking-wide text-muted-foreground uppercase">
            <span>Scenarios</span>
            <span className="font-mono">{mod ? scenarios.length : (entry?.scenarioCount ?? '')}</span>
          </div>
          <ul data-slot="design-scenario-list" className="min-h-0 overflow-auto px-1.5 pb-3">
            {mod ? (
              <li>
                <button type="button" aria-current={showAll && !activeGroup} onClick={() => pickScenario(ALL_SCENARIOS)} className="flex w-full rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=true]:bg-muted aria-[current=true]:text-foreground">
                  All scenarios
                </button>
              </li>
            ) : null}
            {groups.length === 0
              ? scenarios.map((s) => sidebarItem(s))
              : groups.map((g) => {
                  const closed = mod ? isGroupCollapsed(collapsed, mod.component, g.key) : false
                  return (
                    <li key={g.key} data-slot="design-scenario-group">
                      <div className="group/head mt-1.5 flex items-center rounded-md hover:bg-muted/60">
                        <button
                          type="button"
                          aria-expanded={!closed}
                          onClick={() => toggleGroup(g.key)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-left text-xs font-semibold text-foreground/90"
                        >
                          <ChevronDownIcon aria-hidden="true" className={cn('size-3 shrink-0 text-muted-foreground transition-transform', closed && '-rotate-90')} />
                          <span className="truncate">{g.label}</span>
                          <span className="font-mono text-[11px] font-normal text-muted-foreground">{g.scenarios.length}</span>
                          {closed && g.scenarios.some((x) => x.id === address.scenario) && !showAll ? <span aria-label="current scenario inside" className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
                        </button>
                        <button
                          type="button"
                          data-slot="design-group-all"
                          aria-current={activeGroup?.key === g.key}
                          aria-label={`Show all ${g.label}`}
                          onClick={() => pickGroup(g.key)}
                          className="mr-1 shrink-0 rounded px-1.5 text-[11px] text-muted-foreground opacity-0 group-hover/head:opacity-100 hover:text-foreground focus-visible:opacity-100 aria-[current=true]:text-primary aria-[current=true]:opacity-100"
                        >
                          all
                        </button>
                      </div>
                      {closed ? null : <ul>{g.scenarios.map((s) => sidebarItem(s, true))}</ul>}
                    </li>
                  )
                })}
          </ul>
        </aside>

        <main ref={canvasRef} data-slot="design-canvas" className="min-h-0 overflow-auto p-5">
          {!entry ? (
            <div className="max-w-md rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">
              {entries.length === 0 ? (
                'No *.scenarios.tsx module found under packages/web/src.'
              ) : (
                <>
                  Pick a component with <kbd className="font-mono">⌘K</kbd> — {entries.length} discovered, none compiled until picked.
                </>
              )}
            </div>
          ) : loadError ? (
            <p role="alert" className="font-mono text-xs text-danger">
              Failed to load {entry.component}: {loadError}
            </p>
          ) : !mod ? (
            <p className="font-mono text-xs text-muted-foreground">Loading {entry.component}…</p>
          ) : showAll ? (
            <div className="space-y-8">
              {activeGroup ? (
                <h1 className="flex items-baseline gap-2 text-sm font-semibold">
                  {activeGroup.label} <span className="font-mono text-xs font-normal text-muted-foreground">{activeGroup.scenarios.length} scenarios</span>
                </h1>
              ) : null}
              {(activeGroup ? activeGroup.scenarios : ordered).map((s, i, list) => (
                <section key={s.id} className="space-y-2">
                  {!activeGroup && groups.length && groupOf(s.id) !== groupOf(list[i - 1]?.id) ? (
                    <h2 data-slot="design-group-heading" className="pt-2 text-micro font-medium tracking-wide text-muted-foreground uppercase">
                      {groupOf(s.id)!.label} · {groupOf(s.id)!.scenarios.length}
                    </h2>
                  ) : null}
                  <button type="button" onClick={() => pickScenario(s.id)} className="text-left text-sm font-medium hover:underline">
                    {s.label} <span className="font-mono text-xs text-muted-foreground">({s.id})</span>
                  </button>
                  <div className="flex flex-wrap items-start gap-4">
                    {themes.flatMap((t) =>
                      widths.map((w) =>
                        frameCell(
                          `${s.id}:${t}:${w}`,
                          { component: mod.component, scenario: s.id, theme: t, ...(readEdit(mod.component, s.id) ? { patch: readEdit(mod.component, s.id)! } : {}) },
                          w,
                          `${mod.component} — ${s.label} (${t}, ${w}px)`,
                        ),
                      ),
                    )}
                  </div>
                </section>
              ))}
            </div>
          ) : scenario ? (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <h1 className="text-sm font-semibold">{scenario.label}</h1>
                <span className="font-mono text-xs text-muted-foreground">{scenario.id}</span>
                {changed.length ? (
                  <span title={changed.join('\n')} className="rounded bg-primary/15 px-1.5 font-mono text-[11px] text-primary">
                    {changed.length} edited
                  </span>
                ) : null}
              </div>
              {issue ? <SchemaIssue issue={issue} /> : null}
              <div className="flex flex-wrap items-start gap-4">
                {themes.flatMap((t) =>
                  widths.map((w) =>
                    // Slots are keyed by theme × width only, so switching component or scenario reuses the frame.
                    frameCell(
                      `${t}:${w}`,
                      { component: mod.component, scenario: scenario.id, theme: t, ...(address.patch ? { patch: address.patch } : {}) },
                      w,
                      `${mod.component} — ${scenario.label} (${t}, ${w}px)`,
                    ),
                  ),
                )}
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">This component has no scenarios.</p>
          )}
        </main>

        <aside aria-label="Controls" className="flex min-h-0 flex-col border-l border-border bg-card">
          <div className="flex items-center gap-2 border-b border-border px-2.5 py-2">
            <div role="tablist" className={GROUP}>
              {(['controls', 'json'] as const).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t} aria-pressed={tab === t} onClick={() => setTab(t)} className={CHIP}>
                  {t === 'controls' ? 'Controls' : 'JSON'}
                </button>
              ))}
            </div>
            <span className="flex-1" />
            <button type="button" disabled={!editable || changed.length === 0} onClick={reset} className={cn(BTN, 'border-transparent bg-transparent')}>
              Reset
            </button>
            <button type="button" disabled={!editable} onClick={() => setDialog('save')} className={cn(BTN, 'border-primary bg-primary whitespace-nowrap text-primary-foreground')}>
              Save as scenario…
            </button>
          </div>
          <div data-slot="design-controls" className="min-h-0 flex-1 overflow-auto p-3">
            {!mod || showAll || !scenario ? (
              <p className="text-xs text-muted-foreground">Pick a scenario to edit its data.</p>
            ) : !editable || !form ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                This scenario has no <code className="font-mono">data</code>, so there is nothing to edit live. Give the module a{' '}
                <code className="font-mono">controls</code> schema and the scenario a <code className="font-mono">data</code> value (AGENTS.md § Design mode).
              </p>
            ) : tab === 'controls' ? (
              <ControlsForm node={form} value={data} base={baseData} onChange={setData} />
            ) : (
              <JsonTab value={data} onApply={setData} />
            )}
          </div>
        </aside>
      </div>

      {dialog === 'share' ? (
        <Dialog title="Share this exact state" onClose={() => setDialog(null)}>
          <p className="text-xs text-muted-foreground">
            The address is component + scenario + themes + widths. Edits travel as a JSON merge patch (RFC 7396) over the committed scenario.
          </p>
          {inline ? null : <CodeBlock label="URL" code={shareUrl} />}
          <CodeBlock label="Headless / agent" code={addressCommand({ ...address, themes, widths }, { sheet: 'design-sheet.png' })} />
          {entry && address.scenario ? (
            <CodeBlock
              label="In a running gallery or frame"
              code={`await window.__cezDesign.set(${JSON.stringify({ component: entry.component, scenario: address.scenario, theme: themes[0], ...(address.patch ? { patch: address.patch } : {}) })})`}
            />
          ) : null}
        </Dialog>
      ) : null}
      {dialog === 'save' && mod && scenario && entry ? (
        <SaveDialog entry={entry} scenario={scenario} data={data} address={{ ...address, themes, widths }} onClose={() => setDialog(null)} />
      ) : null}
      {inline ? <Toaster /> : null}
    </div>
  )
}

function SchemaIssue({ issue }: { issue: string }) {
  return (
    <p role="status" className="mb-3 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-warning">
      Doesn’t match the schema — {issue}
    </p>
  )
}

function JsonTab({ value, onApply }: { value: unknown; onApply: (v: unknown) => void }) {
  const text = JSON.stringify(value, null, 2)
  const [draft, setDraft] = useState(text)
  const [error, setError] = useState<string>()
  useEffect(() => setDraft(text), [text])
  return (
    <div className="flex h-full flex-col gap-2">
      <textarea
        aria-label="Scenario data JSON"
        spellCheck={false}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        className="min-h-[420px] flex-1 rounded-md border border-border bg-background p-2 font-mono text-[11.5px] leading-relaxed outline-none focus:border-primary"
      />
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={cn(BTN, 'border-primary bg-primary text-primary-foreground')}
          onClick={() => {
            try {
              onApply(JSON.parse(draft))
              setError(undefined)
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err))
            }
          }}
        >
          Apply
        </button>
        {error ? <span className="text-xs text-danger">{error}</span> : null}
      </div>
    </div>
  )
}

function SaveDialog({ entry, scenario, data, address, onClose }: { entry: DesignScenarioEntry; scenario: DesignScenario; data: unknown; address: DesignAddress; onClose: () => void }) {
  const edited = Boolean(address.patch)
  const [id, setId] = useState(edited ? `${scenario.id}-edited` : `${scenario.id}-copy`)
  const [label, setLabel] = useState(edited ? `${scenario.label} (variant)` : scenario.label)
  const snippet = scenarioSnippet({ id: id.trim() || scenario.id, label, data })
  return (
    <Dialog title="Save as new scenario" onClose={onClose}>
      <p className="text-xs text-muted-foreground">
        Nothing is written to disk. Paste this into <code className="font-mono">packages/web/src/{entry.file ?? `${entry.component}.scenarios.tsx`}</code> → <code className="font-mono">scenarios: [ … ]</code>, or hand the command to an agent.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <label className="flex items-center gap-2 text-xs">
          <span className="font-mono text-muted-foreground">id</span>
          <input value={id} onChange={(e) => setId(e.target.value)} className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs" />
        </label>
        <label className="flex items-center gap-2 text-xs">
          <span className="font-mono text-muted-foreground">label</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs" />
        </label>
      </div>
      <CodeBlock label="Scenario entry" code={snippet} />
      <CodeBlock label="Reproduce headlessly" code={addressCommand(address, { sheet: `${id.trim() || scenario.id}.png` })} />
    </Dialog>
  )
}
