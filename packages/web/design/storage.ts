import { isDesignTag } from './catalog'
import type { MergePatch } from './patch'

// Local, per-browser conveniences only. The URL stays the address; nothing here is required.
const RECENT_KEY = 'cez-design:recent:v1'
const LAST_KEY = 'cez-design:last-scenario:v1'
const EDITS_KEY = 'cez-design:edits:v1'
const INDEX_KEY = 'cez-design:index-filters:v1'
const RECENT_MAX = 5

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage may be unavailable (private mode, sandboxed preview); the URL still carries the state.
  }
}

export function readRecent(): string[] {
  const value = read<unknown>(RECENT_KEY, [])
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, RECENT_MAX) : []
}

export function pushRecent(component: string): string[] {
  const next = [component, ...readRecent().filter((c) => c.toLowerCase() !== component.toLowerCase())].slice(0, RECENT_MAX)
  write(RECENT_KEY, next)
  return next
}

export function readLastScenario(component: string): string | undefined {
  const map = read<Record<string, string>>(LAST_KEY, {})
  return typeof map[component.toLowerCase()] === 'string' ? map[component.toLowerCase()] : undefined
}

export function writeLastScenario(component: string, scenario: string): void {
  write(LAST_KEY, { ...read<Record<string, string>>(LAST_KEY, {}), [component.toLowerCase()]: scenario })
}

const editKey = (component: string, scenario: string) => `${component.toLowerCase()}/${scenario}`

export function readEdits(): Record<string, MergePatch> {
  const value = read<unknown>(EDITS_KEY, {})
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, MergePatch>) : {}
}

export function readEdit(component: string, scenario: string): MergePatch | undefined {
  return readEdits()[editKey(component, scenario)]
}

export function writeEdit(component: string, scenario: string, patch: MergePatch | undefined): void {
  const all = readEdits()
  if (patch && Object.keys(patch).length > 0) all[editKey(component, scenario)] = patch
  else delete all[editKey(component, scenario)]
  write(EDITS_KEY, all)
}

export function hasEdit(edits: Record<string, MergePatch>, component: string, scenario: string): boolean {
  return Boolean(edits[editKey(component, scenario)])
}

export interface StoredIndexFilters {
  q: string
  category?: string
  tags: string[]
}

/** The component index's search and filters, restored on reload when the URL names none. */
export function readIndexFilters(): StoredIndexFilters {
  const value = read<Record<string, unknown>>(INDEX_KEY, {})
  const tags = Array.isArray(value.tags) ? [...new Set(value.tags.filter(isDesignTag))] : []
  return {
    q: typeof value.q === 'string' ? value.q : '',
    ...(typeof value.category === 'string' && value.category ? { category: value.category } : {}),
    tags,
  }
}

export function writeIndexFilters(filters: StoredIndexFilters): void {
  write(INDEX_KEY, filters)
}

const COLLAPSED_KEY = 'cez-design:collapsed-groups:v1'
const collapsedKey = (component: string, group: string) => `${component.toLowerCase()}|${group}`

/** Scenario groups the user collapsed, per component (`component|group` keys). */
export function readCollapsedGroups(): ReadonlySet<string> {
  const value = read<unknown>(COLLAPSED_KEY, [])
  return new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])
}

export function isGroupCollapsed(collapsed: ReadonlySet<string>, component: string, group: string): boolean {
  return collapsed.has(collapsedKey(component, group))
}

export function toggleCollapsedGroup(component: string, group: string): ReadonlySet<string> {
  const next = new Set(readCollapsedGroups())
  const key = collapsedKey(component, group)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  write(COLLAPSED_KEY, [...next])
  return next
}
