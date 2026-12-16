import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { ConfigResponse } from '@open-mercato/cezar-api-client'
import { BypassPermissionsField } from './bypass-permissions-field'

/** Settings → Agents → Permissions: the opt-in "skip all permission prompts" toggle. */
const BASE: ConfigResponse = {
  baseBranch: null, defaultRunner: 'claude', systemPrompt: null, branchNaming: null, defaultModels: {}, modelsLocked: false,
  maxParallel: 2, memoryLimitMb: null, worktreeRetention: 10, worktreeIdleDays: 7, worktreeIdleDaysOwn: false, archivedTaskDeleteDays: 90, archivedTaskDeleteDaysOwn: false, liveTitleUpdates: null, reviewGate: null,
  profile: null, taskWorkspace: null, landing: null, landingBlocked: null, requiredChecks: [], defaultSkill: null, askSkill: null,
  teamSkills: true, bypassPermissions: false, bypassPermissionsBlocked: null, claudePermissionMode: null, claudePermissionModeOwn: false,
}

let puts: unknown[] = []

function renderField(config: Partial<ConfigResponse> = {}, globalMode?: 'manual' | 'acceptEdits', workspaceAnswers = true) {
  puts = []
  const state = { ...BASE, ...config }
  const workspace = {
    branding: { name: 'cezar', logoUrl: null },
    agentDefaults: globalMode ? { claudePermissionMode: globalMode } : {},
    resources: {},
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PUT' && String(input).endsWith('/config')) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      puts.push(body)
      return new Response(JSON.stringify({ ...state, ...body }), { headers: { 'content-type': 'application/json' } })
    }
    if (workspaceAnswers && String(input).endsWith('/workspace/config')) {
      return new Response(JSON.stringify(workspace), { headers: { 'content-type': 'application/json' } })
    }
    return new Promise<never>(() => {})
  }))
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <BypassPermissionsField config={state} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot="${name}"]`)

/** Radix Select in jsdom: open from the keyboard, pick with a click on the option. */
async function pick(trigger: HTMLElement, option: string | RegExp) {
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: option }))
}
const modeSelect = () => screen.getByLabelText<HTMLButtonElement>('Claude permission prompts')

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('BypassPermissionsField', () => {
  it('is off by default and says what turning it on does', () => {
    renderField()
    expect(slot('agents-bypass-permissions')?.getAttribute('aria-checked')).toBe('false')
    expect(slot('agents-permissions')?.textContent).toMatch(/approved without asking/)
    expect(slot('agents-bypass-permissions-blocked')).toBeNull()
  })

  it('turns it on, and off by clearing the key', async () => {
    renderField()
    fireEvent.click(slot('agents-bypass-permissions')!)
    await waitFor(() => expect(puts).toEqual([{ bypassPermissions: true }]))
    cleanup()
    renderField({ bypassPermissions: true })
    fireEvent.click(slot('agents-bypass-permissions')!)
    await waitFor(() => expect(puts).toEqual([{ bypassPermissions: null }]))
  })

  it('shows why a git-tracked config.json cannot grant it', () => {
    renderField({ bypassPermissions: true, bypassPermissionsBlocked: 'tracked by git' })
    expect(slot('agents-bypass-permissions-blocked')?.textContent).toBe('tracked by git')
  })

  describe('Claude permission prompts', () => {
    const OPTIONS = [
      'Inherit global (deny)',
      'Deny anything not allowed',
      'Ask me in the cockpit',
      'Ask me; accept file edits automatically',
    ]
    const hint = () => slot('agents-claude-permission-mode-hint')

    it('inherits the global by default and explains the three modes', () => {
      renderField()
      expect(modeSelect().getAttribute('data-value')).toBe('inherit')
      expect(modeSelect().textContent).toBe('Inherit global (deny)')
      expect(modeSelect().disabled).toBe(false)
      expect(slot('agents-claude-permission-mode-note')).toBeNull()
      expect(slot('agents-permissions')?.textContent).toMatch(/Needs you/)
    })

    it('offers inherit first, then the three modes', async () => {
      renderField()
      fireEvent.keyDown(modeSelect(), { key: 'ArrowDown' })
      const listbox = await screen.findByRole('listbox')
      expect([...listbox.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(OPTIONS)
    })

    it('names the global in the inherit entry and the hint once the workspace config answers', async () => {
      renderField({ claudePermissionMode: 'manual', claudePermissionModeOwn: false }, 'manual')
      await waitFor(() => expect(modeSelect().textContent).toBe('Inherit global (ask)'))
      expect(modeSelect().getAttribute('data-value')).toBe('inherit')
      expect(hint()?.textContent).toMatch(/Inheriting the global setting/)
      expect(hint()?.textContent).toMatch(/ask in the cockpit/)
    })

    it('labels an inherited accept-edits global', async () => {
      renderField({ claudePermissionMode: 'acceptEdits', claudePermissionModeOwn: false }, 'acceptEdits')
      await waitFor(() => expect(modeSelect().textContent).toBe('Inherit global (ask, accept edits)'))
    })

    it('derives the inherited label from the effective value, not from the separate workspace query', async () => {
      // The workspace query never answers (or disagrees): the project's effective value IS the global then.
      renderField({ claudePermissionMode: 'manual', claudePermissionModeOwn: false }, undefined, false)
      expect(modeSelect().textContent).toBe('Inherit global (ask)')
      expect(hint()?.textContent).toMatch(/ask in the cockpit/)
      cleanup()
      renderField({ claudePermissionMode: 'acceptEdits', claudePermissionModeOwn: false }, 'manual')
      await waitFor(() => expect(modeSelect().textContent).toBe('Inherit global (ask, accept edits)'))
      expect(hint()?.textContent).toMatch(/accept file edits automatically/)
    })

    it('says "deny" when the global is unset, not that the project set it', () => {
      renderField()
      expect(hint()?.textContent).toMatch(/Inheriting the global setting: deny/)
      expect(hint()?.textContent).not.toMatch(/this project's config/)
    })

    it('shows an own mode, with no inherit hint', () => {
      renderField({ claudePermissionMode: 'acceptEdits', claudePermissionModeOwn: true }, 'manual')
      expect(modeSelect().getAttribute('data-value')).toBe('acceptEdits')
      expect(modeSelect().textContent).toBe('Ask me; accept file edits automatically')
      expect(hint()).toBeNull()
    })

    it('shows an own "off" (effective null) and says this project overrides the global', async () => {
      renderField({ claudePermissionMode: null, claudePermissionModeOwn: true }, 'manual')
      expect(modeSelect().getAttribute('data-value')).toBe('off')
      expect(modeSelect().textContent).toBe('Deny anything not allowed')
      await waitFor(() => expect(hint()?.textContent).toMatch(/overrides the global/))
      expect(hint()?.textContent).toMatch(/Set by this project's config/)
    })

    it('an own "off" with no global set does not claim to override anything', async () => {
      renderField({ claudePermissionMode: null, claudePermissionModeOwn: true })
      await waitFor(() => expect(hint()?.textContent).toMatch(/Set by this project's config/))
      // Give the workspace query time to settle, then check the wording stayed plain.
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(hint()?.textContent).not.toMatch(/overrides/)
      expect(hint()?.textContent).not.toMatch(/global/)
    })

    it('saves manual, then acceptEdits', async () => {
      renderField()
      await pick(modeSelect(), 'Ask me in the cockpit')
      await waitFor(() => expect(puts).toEqual([{ claudePermissionMode: 'manual' }]))
      cleanup()
      renderField()
      await pick(modeSelect(), 'Ask me; accept file edits automatically')
      await waitFor(() => expect(puts).toEqual([{ claudePermissionMode: 'acceptEdits' }]))
    })

    it('saves an explicit opt-out as "off", never as null', async () => {
      renderField({ claudePermissionMode: 'manual', claudePermissionModeOwn: true })
      await pick(modeSelect(), 'Deny anything not allowed')
      await waitFor(() => expect(puts).toEqual([{ claudePermissionMode: 'off' }]))
    })

    it('goes back to inheriting with null', async () => {
      renderField({ claudePermissionMode: 'manual', claudePermissionModeOwn: true })
      await pick(modeSelect(), /Inherit global/)
      await waitFor(() => expect(puts).toEqual([{ claudePermissionMode: null }]))
    })

    it('is disabled while "skip all permission prompts" overrides it', () => {
      renderField({ bypassPermissions: true, claudePermissionMode: 'manual', claudePermissionModeOwn: true })
      expect(modeSelect().disabled).toBe(true)
      expect(slot('agents-claude-permission-mode-note')?.textContent).toMatch(/Skip all permission prompts.*overrides/)
    })

    it('stays enabled when a git-tracked config.json makes the server ignore the bypass', () => {
      renderField({ bypassPermissions: true, bypassPermissionsBlocked: 'tracked by git', claudePermissionMode: 'manual', claudePermissionModeOwn: true })
      expect(modeSelect().disabled).toBe(false)
      expect(slot('agents-claude-permission-mode-note')).toBeNull()
    })
  })
})
