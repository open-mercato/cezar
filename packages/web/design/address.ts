import type { ResolvedTheme } from '@/lib/theme'

import { isDesignTag } from './catalog'
import { type MergePatch, parsePatch } from './patch'

/** `scenario=all` shows every scenario stacked; no scenario means the component's first one. */
export const ALL_SCENARIOS = 'all'

/** What the gallery shows. It IS the URL: every switch writes it back so a link reproduces it. */
export interface DesignAddress {
  component?: string
  scenario?: string
  themes?: ResolvedTheme[]
  widths?: number[]
  patch?: MergePatch
  /** Component index search (also where an unmatched `npm run design -- <name>` lands). */
  q?: string
  /** Component index filters: a category (folder) and tags, ANDed. */
  category?: string
  tags?: string[]
  /** With `scenario=all`: stack only this group (its slug). */
  group?: string
}

export function parseThemesParam(raw: string | null | undefined): ResolvedTheme[] | undefined {
  if (!raw) return undefined
  const themes = raw.split(',').map((t) => t.trim()).filter((t): t is ResolvedTheme => t === 'dark' || t === 'light')
  return themes.length > 0 ? [...new Set(themes)] : undefined
}

export function parseWidthsParam(raw: string | null | undefined): number[] | undefined {
  if (!raw) return undefined
  const widths = raw.split(',').map((n) => Number(n.trim())).filter((n) => Number.isInteger(n) && n > 0 && n <= 4096)
  return widths.length > 0 ? [...new Set(widths)] : undefined
}

export function parseAddress(search: string): DesignAddress {
  const params = new URLSearchParams(search)
  const out: DesignAddress = {}
  const component = params.get('component')
  if (component) out.component = component
  const scenario = params.get('scenario')
  if (scenario) out.scenario = scenario
  const themes = parseThemesParam(params.get('themes'))
  if (themes) out.themes = themes
  const widths = parseWidthsParam(params.get('widths'))
  if (widths) out.widths = widths
  const { patch } = parsePatch(params.get('patch'))
  if (patch && Object.keys(patch).length > 0) out.patch = patch
  const q = params.get('q')
  if (q) out.q = q
  const category = params.get('category')
  if (category) out.category = category
  // An unknown tag (a stale link, a typo) is dropped rather than filtering everything out.
  const tags = params.get('tags')?.split(',').map((t) => t.trim()).filter(isDesignTag)
  if (tags?.length) out.tags = [...new Set(tags)]
  const group = params.get('group')
  if (group) out.group = group
  return out
}

export function addressQuery(address: DesignAddress): string {
  const qs = new URLSearchParams()
  if (address.component) qs.set('component', address.component)
  if (address.scenario) qs.set('scenario', address.scenario)
  if (address.group) qs.set('group', address.group)
  if (address.themes?.length) qs.set('themes', address.themes.join(','))
  if (address.widths?.length) qs.set('widths', address.widths.join(','))
  if (address.patch && Object.keys(address.patch).length > 0) qs.set('patch', JSON.stringify(address.patch))
  if (address.q) qs.set('q', address.q)
  if (address.category) qs.set('category', address.category)
  if (address.tags?.length) qs.set('tags', address.tags.join(','))
  return qs.toString()
}

export function addressUrl(address: DesignAddress): string {
  const query = addressQuery(address)
  return `/design/index.html${query ? `?${query}` : ''}`
}

/** A switch of component or scenario is navigation (Back returns); everything else is an edit of the same page. */
export function isNavigation(from: DesignAddress, to: DesignAddress): boolean {
  return (from.component ?? '').toLowerCase() !== (to.component ?? '').toLowerCase() || (from.scenario ?? '') !== (to.scenario ?? '') || (from.group ?? '') !== (to.group ?? '')
}

/** POSIX-shell quote: safe words stay bare, anything else is single-quoted. */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9._:/,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`
}

/** The headless/agent command that reproduces an address. */
export function addressCommand(address: DesignAddress, opts: { sheet?: string } = {}): string {
  const parts = ['npm run design --']
  if (address.component) parts.push(shellQuote(address.component))
  else {
    if (address.category) parts.push('--category', shellQuote(address.category))
    for (const tag of address.tags ?? []) parts.push('--tag', shellQuote(tag))
  }
  if (address.scenario === ALL_SCENARIOS && address.group) parts.push('--group', shellQuote(address.group))
  else if (address.scenario && address.scenario !== ALL_SCENARIOS) parts.push('--scenario', shellQuote(address.scenario))
  if (address.patch && Object.keys(address.patch).length > 0) parts.push('--patch', shellQuote(JSON.stringify(address.patch)))
  if (address.themes?.length) parts.push('--themes', shellQuote(address.themes.join(',')))
  if (address.widths?.length) parts.push('--widths', shellQuote(address.widths.join(',')))
  if (opts.sheet) parts.push('--sheet', shellQuote(opts.sheet))
  return parts.join(' ')
}

/** The CLI line for the component index's filters: list them, or capture a sheet per matching component. The CLI has no search, so `q` is never part of it. */
export function indexCommand(filters: { category?: string; tags?: readonly string[] }): string {
  const parts = ['npm run design --']
  if (filters.category) parts.push('--category', shellQuote(filters.category))
  for (const tag of filters.tags ?? []) parts.push('--tag', shellQuote(tag))
  if (parts.length === 1) return 'npm run design -- --list'
  const name = [filters.category, ...(filters.tags ?? [])].filter(Boolean).join('-').replace(/[^A-Za-z0-9-]/g, '').replace(/^-+|-+$/g, '')
  parts.push('--sheet', shellQuote(`${name || 'components'}.png`), '--no-open')
  return parts.join(' ')
}
