import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { cn } from '@/lib/utils'

import { categoryOf, findComponents, fuzzyMatch } from './catalog'
import type { DesignScenarioEntry, DesignScenarioModule } from './types'

export type SwitcherMode = 'component' | 'scenario'

export interface ScenarioRef {
  id: string
  label: string
}

export { fuzzyMatch }

function Highlight({ text, hits }: { text: string; hits: number[] }) {
  if (hits.length === 0) return <>{text}</>
  const set = new Set(hits)
  return (
    <>
      {[...text].map((ch, i) =>
        set.has(i) ? (
          <mark key={i} className="bg-transparent font-semibold text-primary">
            {ch}
          </mark>
        ) : (
          <span key={i}>{ch}</span>
        ),
      )}
    </>
  )
}

export function scenariosOf(entry: DesignScenarioEntry, loaded: ReadonlyMap<string, DesignScenarioModule>): ScenarioRef[] {
  const mod = loaded.get(entry.component.toLowerCase())
  if (mod) return mod.scenarios.map((s) => ({ id: s.id, label: s.label }))
  return entry.scenarios ?? []
}

type Row =
  | { type: 'header'; label: string }
  | { type: 'component'; entry: DesignScenarioEntry; label: ReactNode; meta: string; current: boolean }
  | { type: 'index'; count: number }
  | { type: 'scenario'; component: string; scenario: ScenarioRef; label: ReactNode; meta: string; current: boolean; edited?: boolean }

export function DesignSwitcher({
  mode,
  entries,
  loaded,
  recent,
  component,
  scenario,
  edited,
  initialQuery = '',
  onPickComponent,
  onPickScenario,
  onPrefetch,
  onClose,
  onTabToScenarios,
  onShowIndex,
}: {
  mode: SwitcherMode
  entries: readonly DesignScenarioEntry[]
  loaded: ReadonlyMap<string, DesignScenarioModule>
  recent: readonly string[]
  component?: string
  scenario?: string
  edited: (component: string, scenario: string) => boolean
  initialQuery?: string
  onPickComponent: (component: string, scenario?: string) => void
  onPickScenario: (scenario: string) => void
  onPrefetch: (entry: DesignScenarioEntry) => void
  onClose: () => void
  onTabToScenarios: (component: string) => void
  /** Open the component index searched for the query. */
  onShowIndex?: (query: string) => void
}) {
  const [query, setQuery] = useState(initialQuery)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const current = component?.toLowerCase()

  useEffect(() => inputRef.current?.focus(), [])

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    if (mode === 'component') {
      const meta = (e: DesignScenarioEntry) => {
        const n = scenariosOf(e, loaded).length || e.scenarioCount
        return n !== undefined ? `${n}` : ''
      }
      const compRow = (e: DesignScenarioEntry, label: ReactNode, why: readonly string[] = []): Row => ({
        type: 'component',
        entry: e,
        label,
        meta: [why.length ? why.join(', ') : categoryOf(e.file), meta(e)].filter(Boolean).join(' · '),
        current: e.component.toLowerCase() === current,
      })
      if (!query.trim()) {
        const recentEntries = recent.map((r) => entries.find((e) => e.component.toLowerCase() === r.toLowerCase())).filter(Boolean) as DesignScenarioEntry[]
        if (recentEntries.length) {
          out.push({ type: 'header', label: 'Recent' })
          for (const e of recentEntries) out.push(compRow(e, e.component))
        }
        const rest = entries.filter((e) => !recentEntries.includes(e))
        const groups = new Map<string, DesignScenarioEntry[]>()
        for (const e of rest) groups.set(categoryOf(e.file), [...(groups.get(categoryOf(e.file)) ?? []), e])
        for (const g of [...groups.keys()].sort()) {
          out.push({ type: 'header', label: g })
          for (const e of groups.get(g)!) out.push(compRow(e, e.component))
        }
        return out
      }
      // The index's own search: name first, then category and tag prefixes.
      const hits = findComponents(entries, { q: query })
      out.push({ type: 'header', label: hits.length ? `${hits.length} component${hits.length === 1 ? '' : 's'}` : 'No component matches' })
      for (const h of hits) out.push(compRow(h.entry, <Highlight text={h.entry.component} hits={h.hits} />, h.why))
      if (hits.length > 1 && onShowIndex) out.push({ type: 'index', count: hits.length })
      // Cross-component scenario search ("conflicts" → GithubMergeBox / conflicts).
      const scenarioHits = entries
        .flatMap((e) =>
          scenariosOf(e, loaded).map((s) => ({ e, s, m: fuzzyMatch(query, `${s.label} ${s.id}`) })),
        )
        .filter((x) => x.m && x.m.score < 100)
        .sort((a, b) => a.m!.score - b.m!.score)
        .slice(0, 8)
      if (scenarioHits.length) {
        out.push({ type: 'header', label: 'Scenarios' })
        for (const { e, s } of scenarioHits) {
          const m = fuzzyMatch(query, s.label)
          out.push({
            type: 'scenario',
            component: e.component,
            scenario: s,
            label: m ? <Highlight text={s.label} hits={m.hits} /> : s.label,
            meta: e.component,
            current: e.component.toLowerCase() === current && s.id === scenario,
          })
        }
      }
      return out
    }
    const entry = entries.find((e) => e.component.toLowerCase() === current)
    if (!entry) return out
    const list = scenariosOf(entry, loaded)
    for (const s of list) {
      const byLabel = fuzzyMatch(query, s.label)
      const byId = fuzzyMatch(query, s.id)
      if (!byLabel && !byId) continue
      out.push({
        type: 'scenario',
        component: entry.component,
        scenario: s,
        label: byLabel ? <Highlight text={s.label} hits={byLabel.hits} /> : s.label,
        meta: s.id,
        current: s.id === scenario,
        edited: edited(entry.component, s.id),
      })
    }
    if (out.length === 0) out.push({ type: 'header', label: 'No scenario matches' })
    return out
  }, [mode, entries, loaded, recent, query, current, scenario, edited, onShowIndex])

  const selectable = rows.map((r, i) => (r.type === 'header' ? -1 : i)).filter((i) => i >= 0)
  const activeRow = selectable[Math.min(active, selectable.length - 1)] ?? -1

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [activeRow])

  const choose = (index: number, viaTab = false) => {
    const row = rows[index]
    if (!row || row.type === 'header') return
    if (row.type === 'index') onShowIndex?.(query)
    else if (row.type === 'component') {
      if (viaTab) onTabToScenarios(row.entry.component)
      else onPickComponent(row.entry.component)
    } else if (mode === 'scenario') onPickScenario(row.scenario.id)
    else onPickComponent(row.component, row.scenario.id)
  }

  return (
    <div
      role="dialog"
      aria-label={mode === 'component' ? 'Switch component' : 'Switch scenario'}
      data-slot="design-switcher"
      className="absolute top-full left-2 z-50 mt-1.5 flex max-h-[70vh] w-[440px] max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
    >
      <input
        ref={inputRef}
        value={query}
        aria-label={mode === 'component' ? 'Search components' : 'Search scenarios'}
        placeholder={mode === 'component' ? `Search ${entries.length} components and their scenarios…` : 'Search scenarios…'}
        onChange={(e) => {
          setQuery(e.target.value)
          setActive(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setActive((a) => Math.min(selectable.length - 1, a + 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((a) => Math.max(0, a - 1))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            choose(activeRow)
          } else if (e.key === 'Tab' && mode === 'component') {
            e.preventDefault()
            choose(activeRow, true)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          }
        }}
        className="border-b border-border bg-transparent px-3.5 py-2.5 text-sm outline-none placeholder:text-muted-foreground"
      />
      <div ref={listRef} role="listbox" className="min-h-0 overflow-auto p-1.5">
        {rows.map((row, i) =>
          row.type === 'header' ? (
            <div key={`h${i}`} className="px-2 pt-2 pb-1 text-micro font-medium tracking-wide text-muted-foreground uppercase">
              {row.label}
            </div>
          ) : row.type === 'index' ? (
            <div
              key={`index:${i}`}
              role="option"
              aria-selected={i === activeRow}
              data-active={i === activeRow ? 'true' : undefined}
              data-slot="design-switcher-index"
              onMouseMove={() => {
                const s = selectable.indexOf(i)
                if (s >= 0 && s !== active) setActive(s)
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
              className={cn('flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-primary', i === activeRow && 'bg-muted')}
            >
              See all {row.count} in the index
            </div>
          ) : (
            <div
              key={`${row.type}:${row.type === 'component' ? row.entry.component : `${row.component}/${row.scenario.id}`}:${i}`}
              role="option"
              aria-selected={i === activeRow}
              data-active={i === activeRow ? 'true' : undefined}
              onMouseMove={() => {
                const s = selectable.indexOf(i)
                if (s >= 0 && s !== active) setActive(s)
              }}
              onMouseEnter={() => {
                if (row.type === 'component') onPrefetch(row.entry)
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground',
                i === activeRow && 'bg-muted text-foreground',
              )}
            >
              {row.type === 'scenario' && row.edited ? <span aria-label="edited" className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
              <span className="min-w-0 truncate font-medium text-foreground">{row.label}</span>
              {row.current ? <span className="shrink-0 text-xs text-muted-foreground">current</span> : null}
              <span className="ml-auto max-w-[200px] shrink-0 truncate font-mono text-xs text-muted-foreground">{row.meta}</span>
            </div>
          ),
        )}
      </div>
      <div className="flex gap-3 border-t border-border px-3 py-1.5 text-micro text-muted-foreground">
        <span>↑↓ move</span>
        <span>↵ open</span>
        {mode === 'component' ? <span>Tab → its scenarios</span> : <span>[ ] step without opening</span>}
        <span>esc close</span>
      </div>
    </div>
  )
}
