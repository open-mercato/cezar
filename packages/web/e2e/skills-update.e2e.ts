import type { ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AgentBrowser, bootProjectId, stopFixtureServer } from './agent-browser'
import { startProjectServer } from './fixtures/project-server'

/**
 * Automatic Open Mercato skill updates against the real CEZ_DRY_RUN cockpit.
 *
 * Reachability: dry-run deliberately reports a deterministic `current` state with no tracked
 * installation, so this spec covers the inherited preference, its persisted override, the clear
 * no-tracked-skills status, the honest no-marker navigation state, and the dry-run apply
 * success/upgrade-notes hand-off. An `available` marker is covered structurally by the app-shell
 * unit suite; manufacturing one in Chrome would require a production-only lock file and
 * network-backed `npx skills check`.
 */

// Ignored output: the tracked checkpoint PNGs under .ai/runs are that run's evidence, not ours.
const artifactsDir = resolve(import.meta.dirname, '../../../.ai/qa/artifacts_e2e/skills-update')
const sessionId = `e2e-skills-update-${process.pid}`
const DESKTOP = { width: 1440, height: 900 }
const IPHONE = { width: 390, height: 844 }

let browser: AgentBrowser
let baseUrl: string
let projectId: string
let server: ChildProcess
let dataRoot: string

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, init)
  if (!response.ok) throw new Error(`cezar e2e: ${init?.method ?? 'GET'} ${path} answered ${response.status}`)
  return (await response.json()) as T
}

beforeAll(async () => {
  // Applying an update records the hand-off in server memory. A fresh fixture lets
  // both the never-updated and just-updated states run on every invocation.
  dataRoot = mkdtempSync(join(tmpdir(), 'cezar-e2e-skills-update-'))
  const fixture = await startProjectServer(dataRoot, { CEZ_SKILLS_AUTO_UPDATE: '1' })
  server = fixture.server
  baseUrl = fixture.baseUrl
  projectId = await bootProjectId(baseUrl)
  browser = AgentBrowser.open(sessionId)
  browser.setViewport(DESKTOP.width, DESKTOP.height)
})

afterAll(async () => {
  browser?.close()
  await stopFixtureServer(server, dataRoot)
})

describe('automatic Open Mercato skills updates', () => {
  it('shows the inherited global preference and persists an explicit override', async () => {
    browser.goto(`${baseUrl}/settings/global/skills`)
    browser.waitForFunction(`document.querySelector('[data-slot="skills-settings-section"]') !== null`)

    expect(browser.isVisible('[data-slot="skills-auto-update"]')).toBe(true)
    expect(browser.text('[data-slot="skills-auto-update-state"]')).toBe('On (default)')
    browser.screenshot(`${artifactsDir}/settings-skills-auto-update.png`)

    browser.click('[data-slot="skills-auto-update"]')
    let config = await api<{ skillsAutoUpdate: boolean | null }>('/api/v1/workspace/config')
    for (let attempt = 0; config.skillsAutoUpdate !== false && attempt < 40; attempt += 1) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
      config = await api('/api/v1/workspace/config')
    }
    expect(config.skillsAutoUpdate).toBe(false)
    expect(browser.text('[data-slot="skills-settings-section"]')).toContain('explicit workspace override')

    browser.click('[data-action="skills-use-default"]')
    for (let attempt = 0; config.skillsAutoUpdate !== null && attempt < 40; attempt += 1) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
      config = await api('/api/v1/workspace/config')
    }
    expect(config.skillsAutoUpdate).toBeNull()
  })

  it('explains when no Open Mercato skills are tracked for updates', async () => {
    // The first GET can return an idle snapshot while the background check is starting.
    // Complete the check before opening the catalog to exercise the current, untracked state.
    const checked = await api<{ status: string; needsUpgradeNotes: boolean }>('/api/v1/workspace/skills-update/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId }),
    })
    expect(checked).toMatchObject({ status: 'current', needsUpgradeNotes: false })
    browser.goto(`${baseUrl}/p/${projectId}/skills`)
    browser.waitForFunction(
      `document.querySelector('[data-slot="skills-update-card"]')?.textContent?.includes('No installed Open Mercato skills are tracked for updates.')`,
    )
    expect(browser.text('[data-slot="skills-update-card"]')).toContain(
      'No installed Open Mercato skills are tracked for updates.',
    )
  })

  it('keeps the navigation marker absent for the dry-run current state', () => {
    browser.goto(`${baseUrl}/p/${projectId}/`)
    browser.waitForFunction(`document.querySelector('[data-slot="sidebar"] nav[aria-label="Main"]') !== null`)
    expect(browser.count('[data-slot="nav-update-marker"]')).toBe(0)
    expect(browser.text('[data-slot="sidebar"] nav[aria-label="Main"]')).toContain('Skills')
    browser.screenshot(`${artifactsDir}/skills-navigation-current.png`)
  })

  it('renders dry-run update success and the upgrade-notes hand-off', async () => {
    const state = await api<{ status: string; needsUpgradeNotes: boolean }>(
      '/api/v1/workspace/skills-update/apply',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId }),
      },
    )
    expect(state).toMatchObject({ status: 'current', needsUpgradeNotes: true })

    browser.goto(`${baseUrl}/p/${projectId}/skills?skill=__import`)
    browser.waitForFunction(`document.querySelector('[data-slot="skills-update-card"]') !== null`)
    expect(browser.text('[data-slot="skills-update-card"]')).toContain(
      'Skill files were updated.',
    )
    expect(browser.text('[data-slot="skills-upgrade-notes"]')).toContain('/om-apply-upgrade-notes')
    browser.screenshot(`${artifactsDir}/skills-update-success.png`)
  })

  it('keeps Skills reachable in mobile navigation without a false marker', () => {
    browser.setViewport(IPHONE.width, IPHONE.height)
    browser.goto(`${baseUrl}/p/${projectId}/`)
    browser.waitForFunction(`document.querySelector('[data-slot="mobile-top-bar"]') !== null`)
    browser.click('[data-slot="mobile-top-bar"] button[aria-label="Open menu"]')
    browser.waitForFunction(`document.querySelector('[role="dialog"] nav[aria-label="Main"]') !== null`)

    expect(browser.text('[role="dialog"] nav[aria-label="Main"]')).toContain('Skills')
    expect(browser.count('[role="dialog"] [data-slot="nav-update-marker"]')).toBe(0)
    browser.screenshot(`${artifactsDir}/skills-mobile-navigation.png`, { viewport: true })
  })
})
