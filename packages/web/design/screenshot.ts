import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import sharp, { type OverlayOptions } from 'sharp'

import type { ResolvedTheme } from '@/lib/theme'

import { groupScenarios } from './groups'
import type { MergePatch } from './patch'

export interface CapturedCell {
  scenarioId: string
  scenarioLabel: string
  theme: ResolvedTheme
  /** Requested viewport width used to key the column in the contact sheet. */
  viewportWidth: number
  /** Actual captured PNG pixel width (may differ from viewportWidth on overflow/scrollbars). */
  pixelWidth: number
  height: number
  png: Buffer
}

export function resolveArtifactPath(
  target: string,
  artifactsDir: string | null | undefined = process.env.CEZ_ARTIFACTS_DIR,
  cwd: string = process.cwd(),
): string {
  if (isAbsolute(target)) return target
  const base = artifactsDir?.trim()
  if (base) return resolve(base, target)
  return resolve(cwd, target)
}

export function parseWidths(raw: string | undefined, fallback: readonly number[] = [375, 768, 1280]): number[] {
  if (!raw) return [...fallback]
  const parsed = raw
    .split(',')
    .map((n) => Number(n.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
  return parsed.length > 0 ? parsed : [...fallback]
}

export function parseThemes(raw: string | undefined, fallback: readonly ResolvedTheme[] = ['dark', 'light']): ResolvedTheme[] {
  if (!raw) return [...fallback]
  const parsed = raw
    .split(',')
    .map((t) => t.trim())
    .filter((t): t is ResolvedTheme => t === 'dark' || t === 'light')
  return parsed.length > 0 ? parsed : [...fallback]
}

export function resolveOptionalWidths(raw: string | undefined): number[] | undefined {
  if (raw === undefined) return undefined
  const parsed = raw
    .split(',')
    .map((n) => Number(n.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
  return parsed.length > 0 ? parsed : undefined
}

export function resolveOptionalThemes(raw: string | undefined): ResolvedTheme[] | undefined {
  if (raw === undefined) return undefined
  const parsed = raw
    .split(',')
    .map((t) => t.trim())
    .filter((t): t is ResolvedTheme => t === 'dark' || t === 'light')
  return parsed.length > 0 ? parsed : undefined
}

export function resolveOptionalScenarios(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined
  const parsed = raw
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
  return parsed.length > 0 ? parsed : undefined
}

export function filterScenarios<T extends { id: string; group?: string | undefined }>(
  all: readonly T[],
  requested: readonly string[] | undefined,
): T[] {
  // Grouped modules capture in the sidebar's order, so a sheet's group headings come out once each.
  const groups = groupScenarios(all)
  const ordered = groups.length ? groups.flatMap((g) => g.scenarios) : [...all]
  if (!requested || requested.length === 0) return ordered
  const wanted = new Set(requested.map((id) => id.toLowerCase()))
  return ordered.filter((s) => wanted.has(s.id.toLowerCase()))
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function textSvg(opts: { width: number; height: number; text: string; fontSize: number; fill: string; weight?: number; mono?: boolean }): Buffer {
  const family = opts.mono
    ? 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
    : 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif'
  const weight = opts.weight ?? 500
  const y = Math.round(opts.height * 0.72)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${opts.width}" height="${opts.height}">
    <text x="0" y="${y}" font-family="${family}" font-size="${opts.fontSize}" font-weight="${weight}" fill="${opts.fill}">${escapeXml(opts.text)}</text>
  </svg>`
  return Buffer.from(svg)
}

function borderSvg(width: number, height: number, stroke: string): Buffer {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="6" ry="6" fill="none" stroke="${stroke}" stroke-width="1"/>
  </svg>`
  return Buffer.from(svg)
}

export async function composeContactSheet(opts: {
  component: string
  scenarios: ReadonlyArray<{ id: string; label: string; group?: string | undefined }>
  themes: readonly ResolvedTheme[]
  widths: readonly number[]
  cells: readonly CapturedCell[]
}): Promise<Buffer> {
  const pad = 28
  const colGap = 20
  const themeGap = 18
  const scenarioGap = 32
  const headerHeight = 56
  const scenarioTitleHeight = 28
  const cellLabelHeight = 20

  const cellMap = new Map<string, CapturedCell>()
  for (const cell of opts.cells) {
    cellMap.set(`${cell.scenarioId}:${cell.theme}:${cell.viewportWidth}`, cell)
  }

  // Size each column from the widest actual PNG in that column (at least the requested viewport width)
  // so sharp.composite never overflows the sheet canvas when a cell renders wider than its viewport.
  const colWidths = opts.widths.map((viewportWidth) => {
    let maxW = viewportWidth
    for (const scenario of opts.scenarios) {
      for (const theme of opts.themes) {
        const cell = cellMap.get(`${scenario.id}:${theme}:${viewportWidth}`)
        if (cell) maxW = Math.max(maxW, cell.pixelWidth)
      }
    }
    return maxW
  })

  const rowWidth =
    colWidths.reduce((sum, w) => sum + w, 0) + Math.max(0, colWidths.length - 1) * colGap
  const sheetWidth = Math.max(800, pad * 2 + rowWidth)

  const composites: OverlayOptions[] = []
  let y = pad

  const subtitle = `${opts.scenarios.length} scenarios · ${opts.themes.join(' / ')} · ${opts.widths.map((w) => `${w}px`).join(' · ')}`
  composites.push({
    input: textSvg({ width: sheetWidth - pad * 2, height: 30, text: opts.component, fontSize: 22, fill: '#f5f5f5', weight: 700 }),
    left: pad,
    top: y,
  })
  composites.push({
    input: textSvg({ width: sheetWidth - pad * 2, height: 20, text: subtitle, fontSize: 13, fill: '#a3a3a3', mono: true }),
    left: pad,
    top: y + 32,
  })
  y += headerHeight + 12

  const grouped = opts.scenarios.some((s) => s.group)
  let previousGroup: string | undefined
  for (const scenario of opts.scenarios) {
    // A heading wherever the group changes (ungrouped scenarios of a grouped module sit under Other).
    const group = grouped ? (scenario.group?.trim() || 'Other') : undefined
    if (group && group !== previousGroup) {
      composites.push({
        input: textSvg({ width: sheetWidth - pad * 2, height: 22, text: group.toUpperCase(), fontSize: 13, fill: '#a3a3a3', weight: 600 }),
        left: pad,
        top: y,
      })
      y += 22 + 6
      previousGroup = group
    }
    composites.push({
      input: textSvg({
        width: sheetWidth - pad * 2,
        height: scenarioTitleHeight,
        text: `${scenario.label} (${scenario.id})`,
        fontSize: 16,
        fill: '#e5e5e5',
        weight: 600,
      }),
      left: pad,
      top: y,
    })
    y += scenarioTitleHeight + 8

    for (const theme of opts.themes) {
      let x = pad
      let maxCellHeight = 0
      for (let i = 0; i < opts.widths.length; i++) {
        const viewportWidth = opts.widths[i]!
        const colWidth = colWidths[i]!
        const cell = cellMap.get(`${scenario.id}:${theme}:${viewportWidth}`)
        if (!cell) {
          x += colWidth + colGap
          continue
        }
        composites.push({
          input: textSvg({
            width: colWidth,
            height: cellLabelHeight,
            text: `${theme} · ${viewportWidth}px`,
            fontSize: 12,
            fill: '#a3a3a3',
            mono: true,
          }),
          left: x,
          top: y,
        })
        composites.push({
          input: cell.png,
          left: x,
          top: y + cellLabelHeight + 4,
        })
        composites.push({
          input: borderSvg(cell.pixelWidth, cell.height, theme === 'light' ? '#d4d4d4' : '#2a2a2a'),
          left: x,
          top: y + cellLabelHeight + 4,
        })
        maxCellHeight = Math.max(maxCellHeight, cell.height)
        x += colWidth + colGap
      }
      y += cellLabelHeight + 4 + maxCellHeight + themeGap
    }
    y += scenarioGap - themeGap
  }

  const sheetHeight = Math.max(200, y + pad - scenarioGap)
  return sharp({
    create: {
      width: sheetWidth,
      height: sheetHeight,
      channels: 4,
      background: { r: 10, g: 10, b: 12, alpha: 1 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer()
}

function normalizeCatalogName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** Same resolution as the frame's `findEntry`: exact, normalized partial, else the only entry. */
export function selectCatalogTarget<T extends { component: string }>(catalog: readonly T[], requested: string | undefined): T | undefined {
  if (!requested) return catalog[0]
  const lower = requested.toLowerCase()
  const exact = catalog.find((entry) => entry.component.toLowerCase() === lower)
  if (exact) return exact
  const needle = normalizeCatalogName(requested)
  if (needle) {
    const partial = catalog.find((entry) => normalizeCatalogName(entry.component).includes(needle))
    if (partial) return partial
  }
  return catalog.length === 1 ? catalog[0] : undefined
}

/** Grow the viewport until the measured extent fits (or the cap), so the clip never exceeds it. */
export async function settleViewportHeight(opts: {
  initialViewportHeight: number
  maxViewportHeight?: number
  maxIterations?: number
  measure: () => Promise<number>
  resize: (height: number) => Promise<void>
}): Promise<{ viewportHeight: number; clipHeight: number }> {
  const maxViewportHeight = opts.maxViewportHeight ?? 4000
  const maxIterations = opts.maxIterations ?? 4
  let viewportHeight = opts.initialViewportHeight
  let measuredHeight = await opts.measure()
  for (let i = 0; i < maxIterations && measuredHeight > viewportHeight && viewportHeight < maxViewportHeight; i++) {
    const nextHeight = Math.min(maxViewportHeight, measuredHeight + 40)
    await opts.resize(nextHeight)
    viewportHeight = nextHeight
    measuredHeight = await opts.measure()
  }
  const clipHeight = Math.max(80, Math.min(viewportHeight, measuredHeight || 200))
  return { viewportHeight, clipHeight }
}

export interface CaptureTimings {
  browserLaunchMs: number
  pageLoadMs: number
  captureMs: number
  perShotMs: number[]
  sheetComposeMs: number
}

export async function captureDesignScreenshots(opts: {
  baseUrl: string
  component?: string
  scenarios?: readonly string[]
  widths?: readonly number[]
  themes?: readonly ResolvedTheme[]
  /** Merge patch over each captured scenario's `data` (`--patch`). */
  patch?: MergePatch
  shotDir?: string
  sheetPath?: string
}): Promise<{ component: string; files: string[]; sheetFile?: string; count: number; timings: CaptureTimings }> {
  const { chromium } = await import('playwright-core')
  const tLaunch = performance.now()
  const browser = await chromium.launch({ headless: true })
  const browserLaunchMs = Math.round(performance.now() - tLaunch)
  try {
    const initialQs = new URLSearchParams({ mode: 'frame' })
    if (opts.component) initialQs.set('component', opts.component)
    const tPage = performance.now()
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    await page.goto(`${opts.baseUrl}/design/index.html?${initialQs.toString()}`, { waitUntil: 'networkidle' })
    await page.waitForFunction(() => Boolean(window.__cezDesign), { timeout: 15_000 })
    const pageLoadMs = Math.round(performance.now() - tPage)

    const loadError = await page.evaluate(() => window.__cezDesign?.loadError)
    if (loadError) {
      throw new Error(loadError)
    }

    const catalog = await page.evaluate(() => window.__cezDesign!.list())
    const target = selectCatalogTarget(catalog, opts.component)
    if (!target) {
      throw new Error(`No matching *.scenarios.tsx module found${opts.component ? ` for "${opts.component}"` : ''}.`)
    }

    const selectedScenarios = filterScenarios(target.scenarios, opts.scenarios)
    if (selectedScenarios.length === 0) {
      throw new Error(`No matching scenarios found for "${opts.scenarios?.join(', ') ?? ''}" in ${target.component}.`)
    }

    const widths = opts.widths && opts.widths.length > 0 ? [...opts.widths] : target.widths
    const themes = opts.themes && opts.themes.length > 0 ? [...opts.themes] : target.themes

    const resolvedShotDir = opts.shotDir ? resolveArtifactPath(opts.shotDir) : undefined
    if (resolvedShotDir) mkdirSync(resolvedShotDir, { recursive: true })

    const cells: CapturedCell[] = []
    const files: string[] = []
    const perShotMs: number[] = []
    const tCapture = performance.now()

    for (const scenario of selectedScenarios) {
      for (const theme of themes) {
        for (const width of widths) {
          const tOne = performance.now()
          await page.setViewportSize({ width, height: 900 })
          // set() per width remounts the canvas, so overlay scenarios reopen at this width.
          await page.evaluate(
            // The patch crosses as a string: playwright's serializable type cannot recurse through JsonValue.
            async ({ component, scenarioId, nextTheme, patchJson }) => {
              await window.__cezDesign!.set({ component, scenario: scenarioId, theme: nextTheme, ...(patchJson ? { patch: JSON.parse(patchJson) } : {}) })
            },
            { component: target.component, scenarioId: scenario.id, nextTheme: theme, patchJson: opts.patch ? JSON.stringify(opts.patch) : '' },
          )
          await page.evaluate(
            () =>
              new Promise<void>((done) => {
                void document.fonts.ready.then(() => {
                  requestAnimationFrame(() => requestAnimationFrame(() => done()))
                })
              }),
          )
          // Clip to the measured extent so portalled menus and tooltips are in the shot.
          const { clipHeight } = await settleViewportHeight({
            initialViewportHeight: 900,
            measure: () => page.evaluate(() => window.__cezDesign?.measureHeight() ?? 0),
            resize: async (nextHeight) => {
              await page.setViewportSize({ width, height: nextHeight })
              await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
            },
          })
          const png = Buffer.from(await page.screenshot({ type: 'png', animations: 'disabled', clip: { x: 0, y: 0, width, height: clipHeight } }))
          const meta = await sharp(png).metadata()
          cells.push({
            scenarioId: scenario.id,
            scenarioLabel: scenario.label,
            theme,
            viewportWidth: width,
            pixelWidth: meta.width ?? width,
            height: meta.height ?? 100,
            png,
          })
          if (resolvedShotDir) {
            const outFile = join(resolvedShotDir, `${scenario.id}-${theme}-${width}.png`)
            writeFileSync(outFile, png)
            files.push(outFile)
          }
          perShotMs.push(Math.round(performance.now() - tOne))
        }
      }
    }
    const captureMs = Math.round(performance.now() - tCapture)

    let sheetFile: string | undefined
    let sheetComposeMs = 0
    if (opts.sheetPath) {
      const tSheet = performance.now()
      sheetFile = resolveArtifactPath(opts.sheetPath)
      mkdirSync(dirname(sheetFile), { recursive: true })
      const sheetPng = await composeContactSheet({
        component: target.component,
        scenarios: selectedScenarios,
        themes,
        widths,
        cells,
      })
      writeFileSync(sheetFile, sheetPng)
      sheetComposeMs = Math.round(performance.now() - tSheet)
    }

    return {
      component: target.component,
      files,
      ...(sheetFile ? { sheetFile } : {}),
      count: cells.length,
      timings: { browserLaunchMs, pageLoadMs, captureMs, perShotMs, sheetComposeMs },
    }
  } finally {
    await browser.close()
  }
}
