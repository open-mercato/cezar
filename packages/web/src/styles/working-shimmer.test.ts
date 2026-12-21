import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const selects = (list: string, selector: string) => list.split(',').map((part) => part.trim()).includes(selector)

/** Declarations of `selector`, split into rules outside and inside `prefers-reduced-motion: reduce`. */
function shimmerRules(selector: string) {
  const reduced: string[] = []
  for (const block of css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
    for (const m of (block[1] ?? '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (selects(m[1]!, selector)) reduced.push(m[2]!)
  }
  const all = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => selects(m[1]!, selector)).map((m) => m[2]!)
  return { motion: all.filter((rule) => !reduced.includes(rule)), reduced }
}

describe('working shimmer', () => {
  it('is the shared .shimmer sweep, tuned by variables, with one reduced-motion fallback', () => {
    const base = shimmerRules('.shimmer')
    expect(base.motion.join(';')).toMatch(/animation:\s*shimmer var\(--shimmer-duration, [\d.]+s\)/)
    expect(base.motion.join(';')).toMatch(/color:\s*transparent/)
    // A neutral gray sweep, never a tint into the accent.
    expect(base.motion.join(';')).toMatch(/linear-gradient\(\s*90deg,\s*var\(--muted-foreground\)[^;]*var\(--shimmer-highlight, var\(--foreground\)\)/)
    expect(css).not.toMatch(/shimmer[^}]*(violet|primary)/)
    expect(base.reduced).toHaveLength(1)
    expect(base.reduced[0]).toMatch(/animation:\s*none/)
    expect(base.reduced[0]).toMatch(/background:\s*none/)
    expect(/(?:^|;)\s*color:\s*([^;]+)/.exec(base.reduced[0]!)?.[1]?.trim()).toBe('var(--muted-foreground)')

    // The working variant only sets variables: no second gradient, animation or reduced-motion block.
    const working = shimmerRules('.working-shimmer')
    expect(working.reduced).toHaveLength(0)
    expect(working.motion.join(';')).toMatch(/--shimmer-duration:/)
    expect(working.motion.join(';')).not.toMatch(/linear-gradient|animation:|background-clip/)
  })

  it('sweeps a near-white band on dark and a readable mid gray on light', () => {
    const [light] = shimmerRules('.light .working-shimmer').motion
    const share = Number(/--shimmer-highlight:\s*color-mix\(in oklab, var\(--muted-foreground\) (\d+)%, var\(--background\)\)/.exec(light ?? '')?.[1])
    // Mostly the text gray, so the passing band stays readable on white.
    expect(share).toBeGreaterThanOrEqual(60)
  })

  it('keeps an emphasized working title in the foreground with a dimmer band, variables only', () => {
    const emphasis = shimmerRules('.working-shimmer.shimmer-emphasis')
    expect(emphasis.reduced).toHaveLength(0)
    const rule = emphasis.motion.join(';')
    // The base and the reduced-motion color both read --muted-foreground: point it at the foreground.
    expect(rule).toMatch(/--muted-foreground:\s*var\(--foreground\)/)
    expect(rule).toMatch(/--shimmer-highlight:\s*color-mix\(in oklab, var\(--foreground\) \d+%, var\(--background\)\)/)
    expect(rule).not.toMatch(/linear-gradient|animation:|background-clip/)
    // Declared after the light-mode highlight, which has the same specificity, so it wins there too.
    expect(css.indexOf('.working-shimmer.shimmer-emphasis')).toBeGreaterThan(css.indexOf('.light .working-shimmer'))
  })

  it('mutes reference chips inside a working title to the same gray', () => {
    const chip = ".working-shimmer [data-slot='manager-inline-reference']"
    expect(shimmerRules(chip).motion.join(';')).toMatch(/filter:\s*grayscale\(1\)/)
    expect(shimmerRules(`${chip} *`).motion.join(';')).toMatch(/color:\s*var\(--muted-foreground\)/)
    expect(shimmerRules(chip).motion.join(';')).toMatch(/color:\s*var\(--muted-foreground\)/)
  })

  it('sweeps an active progress fill, and stops it with reduced motion', () => {
    const fill = shimmerRules('.progress-active')
    expect(fill.motion.join(';')).toMatch(/animation:\s*progress-sweep/)
    expect(fill.reduced).toHaveLength(1)
    expect(fill.reduced[0]).toMatch(/animation:\s*none/)
    expect(fill.reduced[0]).toMatch(/background-image:\s*none/)
  })
})
