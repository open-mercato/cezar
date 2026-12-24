// The component index's vocabulary and search, shared by the gallery, ⌘K and the CLI (node-safe: no React).

/** The fixed tag set, grouped so it stays scannable. A tag says what a component is or contains, never a state. */
export const DESIGN_TAG_GROUPS = [
  { name: 'Layout', tags: ['card', 'list', 'table', 'header', 'navigation', 'banner'] },
  { name: 'Overlay', tags: ['dialog', 'menu', 'popover', 'toast'] },
  { name: 'Input', tags: ['button', 'input', 'select', 'form', 'editor'] },
  { name: 'Display', tags: ['badge', 'status', 'avatar', 'chart', 'media', 'empty-state'] },
  { name: 'Content', tags: ['chat', 'diff', 'code', 'markdown'] },
] as const

export type DesignTag = (typeof DESIGN_TAG_GROUPS)[number]['tags'][number]

export const DESIGN_TAGS: readonly DesignTag[] = DESIGN_TAG_GROUPS.flatMap((g) => g.tags)

export function isDesignTag(value: string): value is DesignTag {
  return (DESIGN_TAGS as readonly string[]).includes(value)
}

/** The grouped list, one line per group, for error messages and `--help`. */
export function describeDesignTags(): string {
  return DESIGN_TAG_GROUPS.map((g) => `${g.name}: ${g.tags.join(', ')}`).join('\n')
}

/** A component's category is its scenario file's folder (`routes/github/x.scenarios.tsx` → `github`). */
export function categoryOf(file: string | undefined): string {
  const parts = (file ?? '').split('/').filter(Boolean)
  return parts.length >= 2 ? parts[parts.length - 2]! : 'other'
}

/** Subsequence match, preferring contiguous hits; returns a score (lower is better) and hit indexes. */
export function fuzzyMatch(query: string, text: string): { score: number; hits: number[] } | null {
  const q = query.trim().toLowerCase()
  if (!q) return { score: 0, hits: [] }
  const t = text.toLowerCase()
  const at = t.indexOf(q)
  if (at >= 0) return { score: at, hits: Array.from({ length: q.length }, (_, i) => at + i) }
  const hits: number[] = []
  let j = 0
  for (let i = 0; i < t.length && j < q.length; i++) {
    if (t[i] === q[j]) {
      hits.push(i)
      j++
    }
  }
  return j === q.length ? { score: 100 + (hits[hits.length - 1]! - hits[0]!), hits } : null
}

export interface CatalogItem {
  component: string
  file?: string
  tags?: readonly string[]
}

export interface IndexFilters {
  q?: string
  category?: string
  tags?: readonly string[]
}

export interface ComponentHit<E extends CatalogItem> {
  entry: E
  /** Highlighted characters of the component name. */
  hits: number[]
  /** Why a word matched other than by name: `in github`, `dialog`. */
  why: string[]
  score: number
}

/**
 * Category and tags filter exactly (tags AND); each search word matches the name (fuzzy, ranked
 * first), else the start of the category, else the start of a tag.
 */
export function findComponents<E extends CatalogItem>(entries: readonly E[], filters: IndexFilters): ComponentHit<E>[] {
  const words = (filters.q ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  const wanted = filters.tags ?? []
  const out: ComponentHit<E>[] = []
  for (const entry of entries) {
    const category = categoryOf(entry.file)
    const tags = entry.tags ?? []
    if (filters.category && category !== filters.category) continue
    if (!wanted.every((t) => tags.includes(t))) continue
    let score = 0
    let hits: number[] = []
    const why: string[] = []
    let ok = true
    for (const w of words) {
      const name = fuzzyMatch(w, entry.component)
      if (name && name.score < 100) {
        score += name.score
        hits = hits.concat(name.hits)
        continue
      }
      if (category.startsWith(w)) {
        score += 150
        why.push(`in ${category}`)
        continue
      }
      const tag = tags.find((t) => t.startsWith(w))
      if (tag) {
        score += 160
        why.push(tag)
        continue
      }
      if (name) {
        score += name.score
        hits = hits.concat(name.hits)
        continue
      }
      ok = false
      break
    }
    if (ok) out.push({ entry, hits, why, score })
  }
  return words.length ? out.sort((a, b) => a.score - b.score) : out
}

/** Categories in first-seen order (entries arrive sorted by path). */
export function categoriesOf(entries: readonly CatalogItem[]): string[] {
  return [...new Set(entries.map((e) => categoryOf(e.file)))]
}

/** The most used tags, ties in vocabulary order. */
export function topTags(entries: readonly CatalogItem[], n = 8): DesignTag[] {
  const count = (t: string) => entries.filter((e) => e.tags?.includes(t)).length
  return [...DESIGN_TAGS].filter((t) => count(t) > 0).sort((a, b) => count(b) - count(a)).slice(0, n)
}

export const MIN_TAGS = 2
export const MAX_TAGS = 4

/** Problems with a module's declared tags, empty when it is fine. */
export function tagIssues(tags: readonly string[] | undefined): string[] {
  if (!tags || tags.length === 0) return ['no tags: declare 2–4 from the fixed set']
  const issues = tags.filter((t) => !isDesignTag(t)).map((t) => `unknown tag "${t}"`)
  if (new Set(tags).size !== tags.length) issues.push('duplicate tags')
  const distinct = new Set(tags).size
  if (distinct < MIN_TAGS || distinct > MAX_TAGS) issues.push(`${distinct} tags: declare ${MIN_TAGS}–${MAX_TAGS}`)
  return issues
}
