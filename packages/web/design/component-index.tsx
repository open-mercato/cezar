import { ChevronRightIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'

import { cn } from '@/lib/utils'

import { indexCommand } from './address'
import { categoriesOf, categoryOf, DESIGN_TAG_GROUPS, DESIGN_TAGS, findComponents, topTags, type ComponentHit } from './catalog'
import { groupScenarios } from './groups'
import type { StoredIndexFilters } from './storage'
import type { DesignScenarioEntry } from './types'

export type IndexFilters = StoredIndexFilters

const CHIP =
  'inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-border px-2.5 text-xs leading-[22px] text-muted-foreground hover:border-muted-foreground hover:text-foreground aria-pressed:border-primary/50 aria-pressed:bg-primary/15 aria-pressed:text-foreground'
const TAG = 'whitespace-nowrap rounded border border-border px-1.5 text-[11px] leading-[17px] text-muted-foreground'

function Highlight({ text, hits }: { text: string; hits: readonly number[] }) {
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

const GLYPH_ORDER = ['chat', 'diff', 'chart', 'media', 'toast', 'empty-state', 'dialog', 'menu', 'popover', 'table', 'form', 'input', 'banner', 'badge', 'list', 'card']

/** A schematic of what the component is, from its first telling tag: nothing is compiled for the index. */
export function TagGlyph({ tags }: { tags: readonly string[] | undefined }) {
  const kind = GLYPH_ORDER.find((k) => tags?.includes(k)) ?? 'card'
  const bar = (w: string, extra = '') => <div className={cn('h-1.5 rounded-sm bg-muted-foreground/25', extra)} style={{ width: w }} />
  const box = 'flex w-[150px] flex-col gap-1.5'
  switch (kind) {
    case 'chat':
      return (
        <div className={box}>
          <div className="flex w-[80%] flex-col gap-1 rounded-lg bg-muted p-1.5">{bar('90%')}{bar('60%')}</div>
          <div className="flex w-[70%] flex-col gap-1 self-end rounded-lg bg-primary/20 p-1.5">{bar('80%')}</div>
        </div>
      )
    case 'diff':
      return (
        <div className={box}>
          {bar('70%')}
          {bar('85%', 'bg-danger/35')}
          {bar('90%', 'bg-success/35')}
          {bar('60%', 'bg-success/35')}
        </div>
      )
    case 'chart':
      return (
        <div className="flex h-11 w-[150px] items-end justify-center gap-1">
          {[40, 70, 55, 90, 30, 65].map((h, i) => (
            <div key={i} className="w-2.5 rounded-t-sm bg-primary/45" style={{ height: `${h}%` }} />
          ))}
        </div>
      )
    case 'media':
      return <div className="h-14 w-[150px] rounded-md border border-border bg-gradient-to-br from-muted to-primary/20" />
    case 'toast':
      return (
        <div className="flex w-[150px] items-center gap-1.5 rounded-lg border border-border bg-card p-2 shadow-md">
          <div className="size-2 shrink-0 rounded-full bg-success" />
          {bar('70%')}
        </div>
      )
    case 'empty-state':
      return (
        <div className={cn(box, 'items-center rounded-lg border border-dashed border-border p-2.5')}>
          {bar('55%')}
          <div className="h-3 w-10 rounded-sm bg-primary/45" />
        </div>
      )
    case 'dialog':
    case 'menu':
    case 'popover':
      return (
        <div className={cn(box, 'rounded-md border border-border bg-card p-2 shadow-lg')}>
          {bar('50%')}
          {bar('80%')}
          {bar('65%')}
        </div>
      )
    case 'table':
      return (
        <div className={box}>
          {[0, 1, 2].map((r) => (
            <div key={r} className="grid grid-cols-[2fr_1fr_1fr] gap-1.5">
              {bar('100%')}
              {bar('100%')}
              {bar('100%')}
            </div>
          ))}
        </div>
      )
    case 'form':
    case 'input':
      return (
        <div className={box}>
          {bar('30%')}
          <div className="h-3.5 rounded-sm border border-border" />
          <div className="h-3.5 rounded-sm border border-border" />
          <div className="h-3 w-10 self-end rounded-sm bg-primary/45" />
        </div>
      )
    case 'banner':
      return <div className="w-[150px] rounded border-l-[3px] border-warning bg-warning/10 p-2">{bar('75%')}</div>
    case 'badge':
      return (
        <div className="flex w-[150px] justify-center gap-1.5">
          <div className="h-3.5 w-12 rounded-full border border-success/40 bg-success/15" />
          <div className="h-3.5 w-8 rounded-full border border-border bg-muted" />
        </div>
      )
    case 'list':
      return (
        <div className={box}>
          {['70%', '55%', '80%', '40%'].map((w, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <div className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" />
              {bar(w)}
            </div>
          ))}
        </div>
      )
    default:
      return (
        <div className={cn(box, 'rounded-md border border-border p-2')}>
          {bar('45%', 'bg-muted-foreground/40')}
          {bar('85%')}
          {bar('60%')}
          <div className="h-3 w-10 self-end rounded-sm bg-primary/45" />
        </div>
      )
  }
}

/** Live counts: a category chip counts within the search and tags, a tag chip within everything else. */
function useIndexModel(entries: readonly DesignScenarioEntry[], filters: IndexFilters) {
  return useMemo(() => {
    const results = findComponents(entries, filters)
    const forCategories = findComponents(entries, { q: filters.q, tags: filters.tags })
    return {
      results,
      categories: categoriesOf(entries),
      categoryCount: (c: string) => forCategories.filter((h) => categoryOf(h.entry.file) === c).length,
      tagCount: (t: string) => (filters.tags.includes(t) ? results.length : results.filter((h) => h.entry.tags?.includes(t)).length),
      top: topTags(entries),
    }
  }, [entries, filters])
}

function folderOf(entries: readonly DesignScenarioEntry[], category: string): string {
  const file = entries.find((e) => categoryOf(e.file) === category)?.file ?? ''
  return file.split('/').slice(0, -1).join('/')
}

function scenarioCount(e: DesignScenarioEntry): number | undefined {
  return e.scenarioCount ?? e.scenarios?.length
}

function groupByCategory(results: readonly ComponentHit<DesignScenarioEntry>[], categories: readonly string[]) {
  return categories.map((c) => ({ category: c, hits: results.filter((h) => categoryOf(h.entry.file) === c) })).filter((g) => g.hits.length > 0)
}

function toggle(list: readonly string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value]
}

function Chip({ pressed, count, dim, onClick, children, slot }: { pressed: boolean; count?: number; dim?: boolean; onClick: () => void; children: ReactNode; slot?: string }) {
  return (
    <button type="button" aria-pressed={pressed} data-slot={slot} onClick={onClick} className={cn(CHIP, dim && !pressed && 'opacity-40')}>
      {children}
      {count !== undefined ? <span className="text-[11px] text-muted-foreground/80">{count}</span> : null}
    </button>
  )
}

export function ComponentIndex({
  entries,
  filters,
  onFilters,
  onPick,
  phone,
  onCopy,
}: {
  entries: readonly DesignScenarioEntry[]
  filters: IndexFilters
  onFilters: (next: IndexFilters) => void
  onPick: (component: string) => void
  phone: boolean
  onCopy?: (text: string) => void
}) {
  return phone ? (
    <PhoneIndex entries={entries} filters={filters} onFilters={onFilters} onPick={onPick} />
  ) : (
    <DesktopIndex entries={entries} filters={filters} onFilters={onFilters} onPick={onPick} {...(onCopy ? { onCopy } : {})} />
  )
}

function DesktopIndex({
  entries,
  filters,
  onFilters,
  onPick,
  onCopy,
}: {
  entries: readonly DesignScenarioEntry[]
  filters: IndexFilters
  onFilters: (next: IndexFilters) => void
  onPick: (component: string) => void
  onCopy?: (text: string) => void
}) {
  const [allTags, setAllTags] = useState(false)
  const model = useIndexModel(entries, filters)
  const shownTags = [...new Set([...filters.tags, ...model.top])]
  const active = Boolean(filters.category) || filters.tags.length > 0
  const searching = filters.q.trim().length > 0
  const command = indexCommand(filters)
  const setCategory = (c: string | undefined) => {
    const next: IndexFilters = { q: filters.q, tags: filters.tags }
    if (c) next.category = c
    onFilters(next)
  }
  const tagChip = (t: string) => (
    <Chip key={t} slot="design-index-tag" pressed={filters.tags.includes(t)} count={model.tagCount(t)} dim={model.tagCount(t) === 0} onClick={() => onFilters({ ...filters, tags: toggle(filters.tags, t) })}>
      {t}
    </Chip>
  )
  const card = (h: ComponentHit<DesignScenarioEntry>) => (
    <button
      key={h.entry.component}
      type="button"
      data-slot="design-index-card"
      onClick={() => onPick(h.entry.component)}
      className="flex w-full flex-col overflow-hidden rounded-xl border border-border bg-card text-left hover:border-muted-foreground"
    >
      <div aria-hidden="true" className="flex h-[92px] items-center justify-center overflow-hidden border-b border-border bg-background p-2.5">
        <TagGlyph tags={h.entry.tags} />
      </div>
      <div className="flex flex-col gap-1.5 px-2.5 py-2">
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 truncate text-sm font-semibold">
            <Highlight text={h.entry.component} hits={h.hits} />
          </span>
          <span className="ml-auto font-mono text-[11px] text-muted-foreground">{scenarioCount(h.entry) ?? ''}</span>
        </div>
        <GroupSummary entry={h.entry} />
        <div className="flex flex-wrap gap-1">
          {(h.entry.tags ?? []).map((t) => (
            <span key={t} className={cn(TAG, filters.tags.includes(t) && 'border-primary/50 text-foreground')}>
              {t}
            </span>
          ))}
        </div>
      </div>
    </button>
  )
  const grid = (hits: readonly ComponentHit<DesignScenarioEntry>[]) => <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2.5">{hits.map(card)}</div>
  const groupHeader = (label: string, sub: string) => (
    <div className="mt-5 mb-2 flex items-baseline gap-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      {label}
      <span className="font-mono text-[11px] font-normal tracking-normal normal-case">{sub}</span>
    </div>
  )

  return (
    <div data-slot="design-index" className="mx-auto max-w-[1400px]">
      <div className="flex flex-col gap-2.5">
        <label className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 focus-within:border-primary/60">
          <SearchIcon aria-hidden="true" className="size-4 text-muted-foreground" />
          <input
            value={filters.q}
            aria-label="Search the component index"
            placeholder="Search name, category or tag"
            onChange={(e) => onFilters({ ...filters, q: e.target.value })}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <span className="font-mono text-[11px] text-muted-foreground">{model.results.length}</span>
        </label>
        <div role="group" aria-label="Category" className="flex flex-wrap items-center gap-1.5">
          <span className="w-16 shrink-0 text-[11px] text-muted-foreground">Category</span>
          <Chip pressed={!filters.category} onClick={() => setCategory(undefined)}>
            all
          </Chip>
          {model.categories.map((c) => (
            <Chip key={c} slot="design-index-category" pressed={filters.category === c} count={model.categoryCount(c)} dim={model.categoryCount(c) === 0} onClick={() => setCategory(filters.category === c ? undefined : c)}>
              {c}
            </Chip>
          ))}
        </div>
        <div role="group" aria-label="Tags" className="flex flex-wrap items-center gap-1.5">
          <span className="w-16 shrink-0 text-[11px] text-muted-foreground">Tags</span>
          {shownTags.map(tagChip)}
          <button type="button" aria-expanded={allTags} onClick={() => setAllTags((v) => !v)} className={cn(CHIP, 'border-dashed')}>
            {allTags ? 'Fewer tags' : `All ${DESIGN_TAGS.length} tags`}
          </button>
          {active ? (
            <button type="button" onClick={() => onFilters({ q: filters.q, tags: [] })} className="px-1.5 text-xs text-muted-foreground hover:text-foreground">
              Clear
            </button>
          ) : null}
        </div>
        {allTags ? (
          <div data-slot="design-index-all-tags" className="ml-[4.375rem] grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-x-4 gap-y-2.5 rounded-xl border border-border bg-card p-3">
            {DESIGN_TAG_GROUPS.map((g) => (
              <div key={g.name}>
                <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{g.name}</div>
                <div className="flex flex-wrap gap-1.5">{g.tags.map(tagChip)}</div>
              </div>
            ))}
          </div>
        ) : null}
        {/* The CLI has no search: hide the line while only a search narrows the index, and say so beside filters. */}
        {searching && !active ? null : (
          <div className="flex items-center gap-2 overflow-x-auto rounded-lg border border-border bg-background px-2.5 py-1.5">
            <span className="text-[11px] text-muted-foreground">CLI</span>
            <code data-slot="design-index-cli" className="font-mono text-xs whitespace-nowrap">
              {command}
            </code>
            {searching ? <span data-slot="design-index-cli-note" className="shrink-0 text-[11px] text-muted-foreground">search not included</span> : null}
            {onCopy ? (
              <button type="button" onClick={() => onCopy(command)} className="ml-auto shrink-0 rounded-md border border-border px-2 text-[11px] text-muted-foreground hover:text-foreground">
                Copy
              </button>
            ) : null}
          </div>
        )}
      </div>
      {model.results.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          No component matches.{' '}
          <button type="button" className="underline" onClick={() => onFilters({ q: '', tags: [] })}>
            Clear search and filters
          </button>
        </p>
      ) : filters.q.trim() ? (
        <>
          {groupHeader('Best matches', String(model.results.length))}
          {grid(model.results)}
        </>
      ) : (
        groupByCategory(model.results, model.categories).map((g) => (
          <section key={g.category} aria-label={g.category}>
            {groupHeader(g.category, `${folderOf(entries, g.category)}/ · ${g.hits.length}`)}
            {grid(g.hits)}
          </section>
        ))
      )}
    </div>
  )
}

/** A component's scenario groups with counts ("Ready 2 · Blocked 5"), nothing when it groups none. */
function GroupSummary({ entry, compact = false }: { entry: DesignScenarioEntry; compact?: boolean }) {
  const groups = groupScenarios(entry.scenarios ?? [])
  if (groups.length === 0) return null
  return (
    <span data-slot="design-index-groups" className={cn('text-[11.5px] text-muted-foreground', compact ? 'block truncate' : 'flex flex-wrap gap-x-2.5 gap-y-0.5')}>
      {groups.map((g, i) => (
        <span key={g.key}>
          {compact && i > 0 ? ' · ' : ''}
          {g.label} <span className="font-mono text-[10.5px]">{g.scenarios.length}</span>
        </span>
      ))}
    </span>
  )
}

function PhoneIndex({
  entries,
  filters,
  onFilters,
  onPick,
}: {
  entries: readonly DesignScenarioEntry[]
  filters: IndexFilters
  onFilters: (next: IndexFilters) => void
  onPick: (component: string) => void
}) {
  const [draft, setDraft] = useState<IndexFilters | null>(null)
  const filterButton = useRef<HTMLButtonElement>(null)
  const model = useIndexModel(entries, filters)
  const active = (filters.category ? 1 : 0) + filters.tags.length
  const filtered = active > 0 || filters.q.trim().length > 0
  const row = (h: ComponentHit<DesignScenarioEntry>) => (
    <li key={h.entry.component}>
      <button type="button" data-slot="design-index-row" onClick={() => onPick(h.entry.component)} className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left active:bg-muted">
        <span aria-hidden="true" className="flex h-[38px] w-[52px] shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-background">
          <span className="origin-center scale-[0.34]">
            <TagGlyph tags={h.entry.tags} />
          </span>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">
            <Highlight text={h.entry.component} hits={h.hits} />
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {categoryOf(h.entry.file)}
            {h.entry.tags?.length ? ` · ${h.entry.tags.join(', ')}` : ''}
          </span>
          <GroupSummary entry={h.entry} compact />
        </span>
        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </button>
    </li>
  )
  const pill = (label: string, onRemove: () => void) => (
    <span key={label} className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-primary/50 bg-primary/15 py-0 pr-0.5 pl-2 text-[11.5px] leading-5">
      {label}
      <button type="button" aria-label={`Remove ${label}`} onClick={onRemove} className="rounded-full p-0.5 text-muted-foreground">
        <XIcon className="size-3" />
      </button>
    </span>
  )

  return (
    <div data-slot="design-index-phone" className="relative grid h-dvh grid-rows-[auto_minmax(0,1fr)] bg-background text-foreground">
      <header className="flex flex-col gap-2 border-b border-border bg-card px-3 pt-2.5 pb-2">
        <div className="flex items-baseline gap-2 text-sm font-semibold">
          Components <span className="font-mono text-[11px] font-normal text-muted-foreground">{entries.length}</span>
        </div>
        <div className="flex gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 focus-within:border-primary/60">
            <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <input
              value={filters.q}
              aria-label="Search the component index"
              placeholder="Search name, category or tag"
              onChange={(e) => onFilters({ ...filters, q: e.target.value })}
              className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
            />
          </label>
          <button
            type="button"
            ref={filterButton}
            data-slot="design-index-filter"
            aria-haspopup="dialog"
            aria-expanded={draft !== null}
            onClick={() => setDraft({ ...filters, tags: [...filters.tags] })}
            className={cn('flex shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 text-sm text-muted-foreground', active > 0 && 'border-primary/50 bg-primary/15 text-foreground')}
          >
            <SlidersHorizontalIcon aria-hidden="true" className="size-3.5" />
            Filter
            {active > 0 ? <span className="inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold text-primary-foreground">{active}</span> : null}
          </button>
        </div>
        {active > 0 ? (
          <div data-slot="design-index-pills" className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
            {filters.category ? pill(`in ${filters.category}`, () => onFilters({ q: filters.q, tags: filters.tags })) : null}
            {filters.tags.map((t) => pill(t, () => onFilters({ ...filters, tags: filters.tags.filter((x) => x !== t) })))}
            <button type="button" onClick={() => onFilters({ q: filters.q, tags: [] })} className="shrink-0 px-1.5 text-[11.5px] text-muted-foreground">
              Clear
            </button>
          </div>
        ) : null}
      </header>
      <ul className="min-h-0 overflow-auto pb-4">
        {model.results.length === 0 ? (
          <li className="px-4 py-10 text-center text-sm text-muted-foreground">
            No component matches.{' '}
            <button type="button" className="underline" onClick={() => onFilters({ q: '', tags: [] })}>
              Clear search and filters
            </button>
          </li>
        ) : filtered ? (
          <>
            <li className="px-3.5 pt-2 text-xs text-muted-foreground">
              {model.results.length} component{model.results.length === 1 ? '' : 's'}
            </li>
            {model.results.map(row)}
          </>
        ) : (
          groupByCategory(model.results, model.categories).map((g) => (
            <li key={g.category}>
              <div className="px-3.5 pt-3 pb-1 text-[11px] tracking-wide text-muted-foreground uppercase">
                {g.category} <span className="font-mono">{g.hits.length}</span>
              </div>
              <ul>{g.hits.map(row)}</ul>
            </li>
          ))
        )}
      </ul>
      {draft ? <FilterSheet entries={entries} draft={draft} returnFocus={filterButton} onDraft={setDraft} onCancel={() => setDraft(null)} onApply={() => { onFilters(draft); setDraft(null) }} /> : null}
    </div>
  )
}

function FilterSheet({
  entries,
  draft,
  onDraft,
  onCancel,
  onApply,
  returnFocus,
}: {
  entries: readonly DesignScenarioEntry[]
  draft: IndexFilters
  onDraft: (next: IndexFilters) => void
  onCancel: () => void
  onApply: () => void
  returnFocus: RefObject<HTMLElement | null>
}) {
  const model = useIndexModel(entries, draft)
  const dialog = useRef<HTMLDivElement>(null)
  // Modal: focus moves in, Tab stays inside, and closing returns it to the Filter button.
  useEffect(() => {
    const opener = returnFocus.current
    dialog.current?.focus()
    return () => opener?.focus()
  }, [returnFocus])
  const onKeyDown = (e: ReactKeyboardEvent) => {
    // Modal: no key reaches the Workbench's shortcuts (⌘K would open the switcher over the sheet).
    e.stopPropagation()
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      onCancel()
      return
    }
    if (e.key !== 'Tab' || !dialog.current) return
    const focusable = [...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!first || !last) return
    const at = document.activeElement
    if (e.shiftKey && (at === first || at === dialog.current)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && at === last) {
      e.preventDefault()
      first.focus()
    }
  }
  const n = model.results.length
  const setCategory = (c: string | undefined) => {
    const next: IndexFilters = { q: draft.q, tags: draft.tags }
    if (c) next.category = c
    onDraft(next)
  }
  const big = 'leading-7 px-3 text-[13px]'
  return (
    <div role="presentation" className="fixed inset-0 z-50 flex items-end bg-black/50" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Filter components"
        data-slot="design-index-sheet"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="flex max-h-[84dvh] w-full flex-col rounded-t-2xl border-t border-border bg-card pb-[env(safe-area-inset-bottom)] shadow-2xl outline-none"
      >
        <div aria-hidden="true" className="mx-auto mt-2 mb-0.5 h-1 w-9 rounded-full bg-muted-foreground/40" />
        <div className="flex items-center px-3.5 pt-1.5 pb-2 text-sm font-semibold">
          Filter
          <span className="flex-1" />
          {/* Stays mounted (disabled when there is nothing to reset), and hands focus to the sheet so Escape and Tab keep working. */}
          <button
            type="button"
            disabled={!draft.category && draft.tags.length === 0}
            onClick={() => {
              onDraft({ q: draft.q, tags: [] })
              dialog.current?.focus()
            }}
            className="text-sm font-normal text-muted-foreground disabled:opacity-40"
          >
            Reset
          </button>
        </div>
        <div className="flex min-h-0 flex-col gap-3 overflow-auto px-3.5 pb-3">
          <div role="group" aria-label="Category">
            <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Category</div>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" aria-pressed={!draft.category} onClick={() => setCategory(undefined)} className={cn(CHIP, big)}>
                all
              </button>
              {model.categories.map((c) => {
                const count = model.categoryCount(c)
                return (
                  <button key={c} type="button" aria-pressed={draft.category === c} onClick={() => setCategory(draft.category === c ? undefined : c)} className={cn(CHIP, big, count === 0 && draft.category !== c && 'opacity-40')}>
                    {c} <span className="text-[11px] text-muted-foreground/80">{count}</span>
                  </button>
                )
              })}
            </div>
          </div>
          {DESIGN_TAG_GROUPS.map((g) => (
            <div key={g.name} role="group" aria-label={g.name}>
              <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{g.name}</div>
              <div className="flex flex-wrap gap-1.5">
                {g.tags.map((t) => {
                  const count = model.tagCount(t)
                  const on = draft.tags.includes(t)
                  return (
                    <button key={t} type="button" aria-pressed={on} onClick={() => onDraft({ ...draft, tags: toggle(draft.tags, t) })} className={cn(CHIP, big, count === 0 && !on && 'opacity-40')}>
                      {t} <span className="text-[11px] text-muted-foreground/80">{count}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="flex gap-2.5 border-t border-border px-3.5 pt-2.5 pb-3.5">
          <button type="button" onClick={onCancel} className="rounded-lg border border-border px-4 py-2.5 text-sm text-muted-foreground">
            Cancel
          </button>
          <button type="button" data-slot="design-index-apply" onClick={onApply} className="flex-1 rounded-lg bg-primary py-2.5 text-sm font-semibold text-primary-foreground">
            Show {n} component{n === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </div>
  )
}
