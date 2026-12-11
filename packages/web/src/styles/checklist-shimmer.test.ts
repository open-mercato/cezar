import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** Declarations of `selector`, split into rules outside and inside `prefers-reduced-motion: reduce`. */
function shimmerRules(selector: string) {
  const reduced: string[] = []
  for (const block of css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
    for (const m of (block[1] ?? '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (m[1]!.trim() === selector) reduced.push(m[2]!)
  }
  const all = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.trim() === selector).map((m) => m[2]!)
  return { motion: all.filter((rule) => !reduced.includes(rule)), reduced }
}

describe('working checklist title shimmer', () => {
  it('sweeps a text-clipped gradient with motion, and holds a static opaque tint under reduced motion', () => {
    const { motion, reduced } = shimmerRules('.checklist-shimmer')
    expect(motion.join(';')).toMatch(/animation:\s*shimmer\b/)
    expect(motion.join(';')).toMatch(/color:\s*transparent/)
    // A neutral gray sweep, never a tint into the accent.
    expect(motion.join(';')).toMatch(/linear-gradient\(\s*90deg,\s*var\(--muted-foreground\)[^;]*var\(--checklist-shimmer-highlight\)/)
    expect(motion.join(';')).not.toMatch(/violet|primary/)
    expect(reduced).toHaveLength(1)
    expect(reduced[0]).toMatch(/animation:\s*none/)
    expect(reduced[0]).toMatch(/background:\s*none/)
    const color = /(?:^|;)\s*color:\s*([^;]+)/.exec(reduced[0]!)?.[1]?.trim()
    expect(color).toBeTruthy()
    expect(color).toBe('var(--muted-foreground)')
  })

  it('sweeps a near-white band on dark and a pale gray band on light', () => {
    expect(shimmerRules('.checklist-shimmer').motion.join(';')).toMatch(/--checklist-shimmer-highlight:\s*var\(--foreground\)/)
    const [light] = shimmerRules('.light .checklist-shimmer').motion
    expect(light).toMatch(/--checklist-shimmer-highlight:\s*color-mix\(in oklab, var\(--muted-foreground\) \d+%, var\(--background\)\)/)
  })

  it('keeps reference chip text inside a shimmering title opaque', () => {
    const [rule] = shimmerRules(".checklist-shimmer [data-slot='manager-inline-reference']").motion
    expect(rule).toMatch(/color:\s*var\(--foreground\)/)
  })
})
