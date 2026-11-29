import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AgentBrowser, bootProjectId, readTestEnv } from './agent-browser'

/** The desktop More menu shows the live machine glance. On phones the settings
 * card subscribes independently and the drawer omits the glance. */
const artifactsDir = resolve(import.meta.dirname, '../../../.ai/qa/artifacts_e2e')
const sessionId = `e2e-host-telemetry-${process.pid}`

const DESKTOP = { width: 1440, height: 900 }
const IPHONE = { width: 390, height: 844 }
const DEFAULT_SIDEBAR_WIDTH = 264

const WIDGET = '[data-slot="host-usage-widget"]'
const CARD = '[data-slot="machine-card"]'
const MENU_BUTTON = '[data-slot="mobile-top-bar"] button[aria-label="Open menu"]'

let browser: AgentBrowser
let baseUrl: string
let bootProject: string

const scoped = (path: string) => `/p/${bootProject}${path}`

beforeAll(async () => {
  const env = readTestEnv()
  baseUrl = env.baseUrl
  bootProject = await bootProjectId(baseUrl)
  browser = AgentBrowser.open(sessionId)
  browser.setViewport(DESKTOP.width, DESKTOP.height)
})

afterAll(() => {
  browser?.close()
})

describe('host telemetry across the md breakpoint', () => {
  it('opens the desktop machine glance and follows it to the live card', () => {
    browser.setViewport(DESKTOP.width, DESKTOP.height)
    browser.goto(baseUrl + scoped('/'))
    browser.click('[data-slot="sidebar-more"]')
    browser.waitForFunction(`document.querySelector('${WIDGET}[data-state="live"]') !== null`)

    // The More menu is portaled outside the sidebar and contains the compact host widget.
    const info = browser.evaluate(`(() => {
      const widget = document.querySelector('${WIDGET}')
      if (!widget) return null
      const sidebar = document.querySelector('[data-slot="sidebar"]')
      const menu = document.querySelector('[data-slot="sidebar-more-host"]')
      const link = widget.closest('a')
      return {
        inMoreMenu: menu.contains(widget),
        href: link ? link.getAttribute('href') : null,
        sidebarWidth: sidebar ? Math.round(sidebar.getBoundingClientRect().width) : null,
        cpu: widget.querySelector('[data-slot="host-usage-widget-cpu"]')?.textContent ?? null,
        memPct: widget.querySelector('[data-slot="host-usage-widget-mem-pct"]')?.textContent ?? null,
        // The GB pair lives in the tooltip now - the line itself has no room for it.
        summary: widget.getAttribute('title'),
        height: Math.round(widget.getBoundingClientRect().height),
      }
    })()`) as {
      inMoreMenu: boolean
      href: string | null
      sidebarWidth: number | null
      cpu: string | null
      memPct: string | null
      summary: string | null
      height: number
    } | null

    expect(info).not.toBeNull()
    if (info === null) throw new Error('the sidebar glance is not on the page')
    expect(info.inMoreMenu).toBe(true)
    // The boot project's scope prefix is normalised away by the router for its own pages, so the
    // link is asserted by target rather than by spelling, and then exercised for real below.
    expect(info.href?.endsWith('/settings/resources')).toBe(true)
    expect(info.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH)
    // Neither meter ever renders a bare unitless value: a percentage, `sampling…`, `stale` or `—`.
    expect(info.cpu === null ? '' : info.cpu).toMatch(/^(sampling…|stale|—|\d+%)$/)
    expect(info.memPct === null ? '' : info.memPct).toMatch(/^(stale|—|\d+%)$/)
    expect(info.summary === null ? '' : info.summary).toMatch(/(GB|MB|kB)/)
    // The assertion jsdom cannot make, and the reason this layout exists (#1120): the glance is
    // ONE line. 24px is border + `py-1` + a 14px line box; the slack absorbs sub-pixel rounding
    // and a font whose metrics differ, but a second stacked meter row (14px + a gap) cannot fit.
    expect(info.height).toBeLessThanOrEqual(28)

    // Two frames in the store, i.e. ~4 s of a held `host` topic: this is the end-to-end proof
    // that the root writer - not the card - is feeding the store on this viewport.
    browser.waitForFunction(
      `Number(document.querySelector('${WIDGET}')?.getAttribute('data-frames') ?? 0) >= 2`,
    )
    expect(browser.count(CARD)).toBe(0)

    browser.screenshot(resolve(artifactsDir, `${sessionId}-desktop-glance.png`))

    // The whole row is the way in: clicking it lands on the card it summarizes.
    browser.click(WIDGET)
    browser.waitForFunction(`document.querySelector('${CARD}') !== null`)
    expect(browser.url()).toContain('/settings/global/behaviour')
    expect(browser.text('[data-slot="machine-card-mode"]')).toBe('live')
  })

  it('unmounts the glance below md while the card stays live, and still opens the drawer', () => {
    browser.setViewport(IPHONE.width, IPHONE.height)
    browser.goto(baseUrl + scoped('/settings/resources'))
    browser.waitForFunction(`document.querySelector('${CARD}') !== null`)

    // UNMOUNTED, not hidden: the phone pays for neither the subscription nor the row.
    expect(browser.count(WIDGET)).toBe(0)
    expect(browser.isVisible('[data-slot="settings-mobile-bar"] [aria-label="Open settings menu"]')).toBe(true)
    expect(browser.text('[data-slot="machine-card-mode"]')).toBe('live')

    // The drawer renders the same sidebar content, and the glance is absent there too.
    browser.goto(baseUrl + scoped('/'))
    browser.click(MENU_BUTTON)
    browser.waitForFunction(`document.querySelector('[data-slot="mobile-nav-drawer"]')?.getBoundingClientRect().left === 0`)
    browser.click('[data-slot="mobile-nav-drawer"] [data-slot="sidebar-more"]')
    browser.waitForFunction(`document.querySelector('[data-slot="sidebar-more-content"]') !== null`)
    expect(browser.count(WIDGET)).toBe(0)

    browser.screenshot(resolve(artifactsDir, `${sessionId}-phone-card.png`))
  })
})
