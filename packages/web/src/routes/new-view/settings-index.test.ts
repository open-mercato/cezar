import { describe, expect, it } from 'vitest'

import { paletteScore } from '@/components/command-palette'

import { buildSettingsIndex } from './settings-index'

const workspaces = [{ id: 'w1', name: 'Studio' }]
const find = (query: string, rows = buildSettingsIndex({ workspaces })) =>
  rows.filter((row) => paletteScore(`setting ${row.title}`, query, row.synonyms) > 0)

describe('buildSettingsIndex', () => {
  it('finds merge settings by name and synonym, per scope', () => {
    for (const query of ['merge', 'automatic merge', 'approval']) {
      expect(find(query).some((row) => row.scope === 'workspace' && row.title === 'Merges'), query).toBe(true)
    }
  })
  it('deep-links workspace rows to a section anchor and global rows to their screen', () => {
    const rows = buildSettingsIndex({ workspaces })
    expect(rows.find((row) => row.id === 'workspace:w1:merges')?.href).toBe('/ws/w1/settings#merges')
    expect(rows.find((row) => row.id === 'global:notifications')?.href).toBe('/settings/global/notifications')
  })
  it('adds goal overrides only for the goal on screen', () => {
    expect(buildSettingsIndex({ workspaces }).some((row) => row.scope === 'goal')).toBe(false)
    const rows = buildSettingsIndex({ workspaces, goal: { workspaceId: 'w1', id: 'g1', title: 'G' } })
    expect(rows.find((row) => row.id === 'goal:g1:merges')?.href).toBe('/ws/w1/goals/g1/settings#merges')
  })
  it('finds wait-for-checks and notifications', () => {
    expect(find('wait for checks').length).toBeGreaterThan(0)
    expect(find('notification').length).toBeGreaterThan(0)
  })
})
