import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { composeContactSheet, parseThemes, parseWidths, resolveArtifactPath } from '../design/screenshot'

describe('design mode headless screenshot helpers', () => {
  it('resolves relative output paths under CEZ_ARTIFACTS_DIR when set', () => {
    expect(resolveArtifactPath('merge-box.png', '/tmp/artifacts', '/repo')).toBe('/tmp/artifacts/merge-box.png')
    expect(resolveArtifactPath('shots/box', '/tmp/artifacts', '/repo')).toBe('/tmp/artifacts/shots/box')
    expect(resolveArtifactPath('/abs/out.png', '/tmp/artifacts', '/repo')).toBe('/abs/out.png')
    expect(resolveArtifactPath('merge-box.png', '', '/repo')).toBe('/repo/merge-box.png')
    expect(resolveArtifactPath('merge-box.png', null, '/repo')).toBe('/repo/merge-box.png')
  })

  it('parses widths and themes with safe fallbacks', () => {
    expect(parseWidths('375, 768, 1280')).toEqual([375, 768, 1280])
    expect(parseWidths('bad,0,-5', [375, 768])).toEqual([375, 768])
    expect(parseThemes('light,dark,bogus')).toEqual(['light', 'dark'])
    expect(parseThemes('bogus', ['dark'])).toEqual(['dark'])
  })

  it('composes a labeled contact sheet PNG via sharp', async () => {
    const darkCell = await sharp({
      create: { width: 375, height: 120, channels: 4, background: { r: 23, g: 23, b: 23, alpha: 1 } },
    }).png().toBuffer()
    const lightCell = await sharp({
      create: { width: 768, height: 100, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
    }).png().toBuffer()

    const sheet = await composeContactSheet({
      component: 'SampleCard',
      scenarios: [{ id: 'ready', label: 'Ready & passing <ok>' }],
      themes: ['dark', 'light'],
      widths: [375, 768],
      cells: [
        { scenarioId: 'ready', scenarioLabel: 'Ready & passing <ok>', theme: 'dark', width: 375, height: 120, png: darkCell },
        { scenarioId: 'ready', scenarioLabel: 'Ready & passing <ok>', theme: 'dark', width: 768, height: 100, png: lightCell },
        { scenarioId: 'ready', scenarioLabel: 'Ready & passing <ok>', theme: 'light', width: 375, height: 120, png: darkCell },
        { scenarioId: 'ready', scenarioLabel: 'Ready & passing <ok>', theme: 'light', width: 768, height: 100, png: lightCell },
      ],
    })

    const meta = await sharp(sheet).metadata()
    expect(meta.format).toBe('png')
    expect(meta.width).toBeGreaterThanOrEqual(375 + 768)
    expect(meta.height).toBeGreaterThan(240)
  })
})
