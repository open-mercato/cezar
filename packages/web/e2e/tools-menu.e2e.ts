import { resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { AgentBrowser, bootProjectId, readTestEnv } from './agent-browser'
import { RUNNER_IDS } from '@open-mercato/cezar-api-client'

/**
 * The Tools dropdown (Step 4.2) against the shared dev env — a real `/api/v1/health` probing this
 * machine's actual toolchain. Nothing here hardcodes a tool name: the suite fetches the health
 * answer from Node (as smoke.e2e.ts does — `eval` cannot await) and asserts the menu renders
 * exactly that, whatever this machine happens to have installed.
 */

const artifactsDir = resolve(import.meta.dirname, '../../../.ai/qa/artifacts_e2e')
const runId = `e2e-tools-${process.pid}`

type Health = {
  version: string
  disk?: { level: string; guardWarning?: string | null }
  defaultRunner: string
  checks: Array<{ name: string; available: boolean; version?: string; hint?: string }>
}

/** The agent CLIs among `checks[]` — `gh` and `git` are rows too, but neither runs a task. Kept in
 *  step with the contract's runner enum (`packages/contract/src/health.ts`). */
const RUNNERS: ReadonlySet<string> = new Set(RUNNER_IDS)

/** What (if anything) keeps the aggregate dot from green, derived from the live health answer the
 *  same way `toolsBlocker()` derives it: the dot is amber only when cez cannot start a task at all,
 *  not merely because an optional tool is absent. */
function blockerFor(health: Health): string | null {
  const runners = health.checks.filter((check) => RUNNERS.has(check.name))
  if (runners.length > 0 && !runners.some((check) => check.available)) {
    return 'no agent CLI found — install one to run tasks'
  }
  const preferred = runners.find((check) => check.name === health.defaultRunner)
  if (preferred && !preferred.available) return `default runner (${health.defaultRunner}) not found`
  return null
}

let browser: AgentBrowser
let baseUrl: string
let health: Health
let bootProject: string

/** A flat route target under this server's own project prefix (multi-project spec, step 3.2):
 *  every cockpit link is scoped, and every legacy flat URL redirects onto its scoped twin. */
const scoped = (path: string) => `/p/${bootProject}${path}`

const TRIGGER = '[data-slot="tools-menu"]'
const MENU = '[data-slot="tools-menu-content"]'

beforeAll(async () => {
  baseUrl = readTestEnv().baseUrl
  health = (await fetch(`${baseUrl}/api/v1/health`).then((r) => r.json())) as Health
  bootProject = await bootProjectId(baseUrl)
  browser = AgentBrowser.open(runId)
  browser.setViewport(1440, 900)
})

afterAll(() => {
  browser?.close()
})

describe('tools menu', () => {
  beforeEach(() => {
    browser.goto(baseUrl + scoped('/'))
    browser.click('[data-slot="sidebar-more"]')
    // The trigger is data-driven: it exists only once the health query has answered.
    browser.waitForFunction(`document.querySelector('${TRIGGER}') !== null`)
  })

  it('summarizes the health answer on the closed trigger', () => {
    // The server really probed something — otherwise every assertion below is vacuous.
    expect(health.checks.length).toBeGreaterThan(0)

    const blocker = blockerFor(health)
    const attention = Boolean(blocker || health.disk?.guardWarning || health.disk?.level === 'critical' || health.disk?.level === 'low')
    expect(browser.count(`${TRIGGER} [data-slot="tools-menu-attention"]`)).toBe(attention ? 1 : 0)
    expect(browser.text('[data-slot="sidebar-status"]')).toContain(attention ? 'Needs attention' : 'Healthy')
    expect(browser.text('[data-slot="version-chip"]')).toContain(`v${health.version}`)

  })

  it('opens a menu listing exactly the tools /api/v1/health reports', () => {
    browser.click(TRIGGER)
    browser.waitForFunction(`document.querySelector('${MENU}') !== null`)

    const rows = browser.evaluate(`[...document.querySelectorAll('${MENU} [data-slot="tool-row"]')].map((row) => ({
      name: row.dataset.tool,
      available: row.dataset.available,
      version: row.querySelector('[data-slot="tool-version"]')?.textContent ?? null,
      hint: row.querySelector('[data-slot="tool-hint"]')?.textContent ?? null,
      setupHref: (row.closest('a') ?? row.querySelector('a'))?.getAttribute('href') ?? null,
    }))`) as Array<{
      name: string
      available: string
      version: string | null
      hint: string | null
      setupHref: string | null
    }>

    // The same names, in the same order, and none the server did not send.
    expect(rows.map((r) => r.name)).toEqual(health.checks.map((c) => c.name))

    for (const check of health.checks) {
      const row = rows.find((r) => r.name === check.name)
      expect(row?.available).toBe(String(check.available))
      if (check.available) {
        // The server's version string, verbatim (the shared env runs CEZ_DRY_RUN, so claude's
        // may legitimately be "mock (CEZ_DRY_RUN=1)" — the point is fidelity, not the value).
        expect(row?.version).toBe(check.version ?? 'not found')
        expect(row?.setupHref).toBeNull()
      } else {
        expect(row?.version).toBe('not found')
        if (check.hint) expect(row?.hint).toBe(check.hint)
        // Agents set up on General settings → Agent accounts (their own tab); gh/git have no
        // settings page that installs them, so no link.
        if (check.name === 'gh' || check.name === 'git') expect(row?.setupHref).toBeNull()
        else expect(row?.setupHref).toBe(`/settings/global/accounts?agent=${check.name}`)
      }
    }

    browser.screenshot(`${artifactsDir}/tools-menu-open.png`)
  })

  it('routes the cog row to General settings → Agent accounts and closes the menu', () => {
    browser.click(TRIGGER)
    browser.waitForFunction(`document.querySelector('${MENU} [data-slot="tools-settings"]') !== null`)
    // Global settings live outside every project.
    expect(
      browser.evaluate(`document.querySelector('${MENU} [data-slot="tools-settings"]').getAttribute('href')`)
    ).toBe('/settings/global/accounts')

    // The submenu mounts before its opening animation completes and before Radix
    // moves its footer inside the viewport. Wait until a pointer can actually hit it.
    browser.waitForFunction(`(() => {
      const link = document.querySelector('${MENU} [data-slot="tools-settings"]')
      if (!link) return false
      const rect = link.getBoundingClientRect()
      return link.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
    })()`)
    browser.click(`${MENU} [data-slot="tools-settings"]`)
    // The old Agent accounts page merged into Agents (design doc, Proposal 8): the link is kept
    // and lands on the Accounts card.
    browser.waitForFunction(`location.pathname === '/settings/global/agents'`)
    browser.waitForFunction(`document.querySelector('${MENU}') === null`)
    expect(browser.count(MENU)).toBe(0)
    expect(browser.url()).toContain('/settings/global/agents#accounts')
  })
})
