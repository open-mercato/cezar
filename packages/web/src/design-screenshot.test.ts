import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import {
  composeContactSheet,
  filterScenarios,
  parseThemes,
  parseWidths,
  resolveArtifactPath,
  resolveOptionalScenarios,
  resolveOptionalThemes,
  resolveOptionalWidths,
  selectCatalogTarget,
  settleViewportHeight,
} from '../design/screenshot'

describe('design mode headless screenshot helpers', () => {
  it('resolves relative output paths under CEZ_ARTIFACTS_DIR when set', () => {
    expect(resolveArtifactPath('merge-box.png', '/tmp/artifacts', '/repo')).toBe('/tmp/artifacts/merge-box.png')
    expect(resolveArtifactPath('shots/box', '/tmp/artifacts', '/repo')).toBe('/tmp/artifacts/shots/box')
    expect(resolveArtifactPath('/abs/out.png', '/tmp/artifacts', '/repo')).toBe('/abs/out.png')
    expect(resolveArtifactPath('merge-box.png', '', '/repo')).toBe('/repo/merge-box.png')
    expect(resolveArtifactPath('merge-box.png', null, '/repo')).toBe('/repo/merge-box.png')
  })

  it('parses widths and themes with safe fallbacks and leaves omitted CLI flags undefined', () => {
    expect(parseWidths('375, 768, 1280')).toEqual([375, 768, 1280])
    expect(parseWidths('bad,0,-5', [375, 768])).toEqual([375, 768])
    expect(parseThemes('light,dark,bogus')).toEqual(['light', 'dark'])
    expect(parseThemes('bogus', ['dark'])).toEqual(['dark'])

    expect(resolveOptionalWidths(undefined)).toBeUndefined()
    expect(resolveOptionalWidths('375,768')).toEqual([375, 768])
    expect(resolveOptionalThemes(undefined)).toBeUndefined()
    expect(resolveOptionalThemes('light')).toEqual(['light'])

    expect(resolveOptionalScenarios(undefined)).toBeUndefined()
    expect(resolveOptionalScenarios('ready, blocked')).toEqual(['ready', 'blocked'])
    expect(
      filterScenarios([{ id: 'loading' }, { id: 'ready' }, { id: 'blocked' }], ['ready', 'blocked']).map((s) => s.id),
    ).toEqual(['ready', 'blocked'])
    expect(filterScenarios([{ id: 'ready' }], undefined).map((s) => s.id)).toEqual(['ready'])
    // A grouped module captures in the sidebar's grouped order.
    const grouped = [{ id: 'ready', group: 'Ready' }, { id: 'merged', group: 'Done' }, { id: 'no-checks', group: 'Ready' }, { id: 'odd' }]
    expect(filterScenarios(grouped, undefined).map((s) => s.id)).toEqual(['ready', 'no-checks', 'merged', 'odd'])
    expect(filterScenarios(grouped, ['odd', 'merged']).map((s) => s.id)).toEqual(['merged', 'odd'])
  })

  it('composes a labeled contact sheet PNG via sharp even when captured width exceeds viewport width', async () => {
    // Captured PNG is 392px wide for a 375px requested viewport (e.g. horizontal overflow/scrollbar).
    const overflowCell = await sharp({
      create: { width: 392, height: 120, channels: 4, background: { r: 23, g: 23, b: 23, alpha: 1 } },
    }).png().toBuffer()
    const wideCell = await sharp({
      create: { width: 768, height: 100, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
    }).png().toBuffer()

    const sheet = await composeContactSheet({
      component: 'SampleCard',
      scenarios: [{ id: 'ready', label: 'Ready & passing <ok>' }],
      themes: ['dark', 'light'],
      widths: [375, 768],
      cells: [
        { scenarioId: 'ready', scenarioLabel: 'Ready & passing <ok>', theme: 'dark', viewportWidth: 375, pixelWidth: 392, height: 120, png: overflowCell },
        { scenarioId: 'ready', scenarioLabel: 'Ready & passing <ok>', theme: 'dark', viewportWidth: 768, pixelWidth: 768, height: 100, png: wideCell },
        { scenarioId: 'ready', scenarioLabel: 'Ready & passing <ok>', theme: 'light', viewportWidth: 375, pixelWidth: 392, height: 120, png: overflowCell },
        { scenarioId: 'ready', scenarioLabel: 'Ready & passing <ok>', theme: 'light', viewportWidth: 768, pixelWidth: 768, height: 100, png: wideCell },
      ],
    })

    const meta = await sharp(sheet).metadata()
    expect(meta.format).toBe('png')
    expect(meta.width).toBeGreaterThanOrEqual(392 + 768 + 20 + 56)
    expect(meta.height).toBeGreaterThan(240)

    // A grouped sheet adds one heading where the group changes, so it is taller by exactly two headings here.
    const two = [{ id: 'ready', label: 'Ready' }, { id: 'merged', label: 'Merged' }]
    const cells = two.map((s) => ({ scenarioId: s.id, scenarioLabel: s.label, theme: 'dark' as const, viewportWidth: 375, pixelWidth: 375, height: 100, png: overflowCell }))
    const flat = await sharp(await composeContactSheet({ component: 'SampleCard', scenarios: two, themes: ['dark'], widths: [375], cells })).metadata()
    const groupedSheet = await sharp(
      await composeContactSheet({ component: 'SampleCard', scenarios: [{ ...two[0]!, group: 'Ready' }, { ...two[1]!, group: 'Done' }], themes: ['dark'], widths: [375], cells }),
    ).metadata()
    expect(groupedSheet.height! - flat.height!).toBe(2 * 28)
  })

  it('selects catalog targets with non-exact or normalized component names', () => {
    const catalog = [{ component: 'GithubMergeBox' }, { component: 'ReviewPublishCard' }]
    expect(selectCatalogTarget(catalog, 'mergebox')?.component).toBe('GithubMergeBox')
    expect(selectCatalogTarget(catalog, 'review-publish-card')?.component).toBe('ReviewPublishCard')
    expect(selectCatalogTarget([catalog[0]!], 'github-merge-box.scenarios.tsx')?.component).toBe('GithubMergeBox')
  })

  it('settles viewport height iteratively and never returns a clip taller than the viewport', async () => {
    const measurements = [1100, 1220, 1220]
    const resizes: number[] = []
    let idx = 0
    const settled = await settleViewportHeight({
      initialViewportHeight: 900,
      measure: async () => measurements[Math.min(idx++, measurements.length - 1)]!,
      resize: async (h) => {
        resizes.push(h)
      },
    })
    expect(resizes).toEqual([1140, 1260])
    expect(settled).toEqual({ viewportHeight: 1260, clipHeight: 1220 })
    expect(settled.clipHeight).toBeLessThanOrEqual(settled.viewportHeight)

    // Beyond maxViewportHeight, both viewport and clip are capped so clip <= viewport always holds.
    const capped = await settleViewportHeight({
      initialViewportHeight: 900,
      maxViewportHeight: 4000,
      measure: async () => 5200,
      resize: async () => {},
    })
    expect(capped).toEqual({ viewportHeight: 4000, clipHeight: 4000 })
  })
})
