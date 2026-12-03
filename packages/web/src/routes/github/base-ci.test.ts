import { describe, expect, it } from 'vitest'
import type { GithubBaseCi } from '@open-mercato/cezar-api-client'
import { baseCiSummary, inheritedFailures } from './base-ci'

const NOW = Date.parse('2026-12-01T10:00:00Z')
const red: GithubBaseCi = {
  branch: 'main',
  state: 'failing',
  checkedAt: '2026-12-01T10:00:00Z',
  workflows: [
    { name: 'CI', state: 'failing', runUrl: '', headSha: '', completedAt: '2026-12-01T09:00:00Z', failingSince: '2026-12-01T07:00:00Z', running: false, failedJobs: ['e2e (6/15)'] },
    { name: 'Lint', state: 'passing', runUrl: '', headSha: '', completedAt: '2026-12-01T09:30:00Z', running: true },
  ],
}

describe('base CI helpers', () => {
  it('summarises a red base with its age and workflows, and a green one with its latest run', () => {
    expect(baseCiSummary(red, NOW)).toBe('main CI failing for 3h: CI')
    expect(baseCiSummary({ ...red, state: 'passing', workflows: [red.workflows[1]!] }, NOW)).toBe('main CI passing · 30m ago')
    expect(baseCiSummary({ ...red, state: 'unknown', workflows: [] }, NOW)).toBe('main CI: no finished push run yet')
  })

  it('matches only failing checks, by job name, against failing workflows', () => {
    const checks = [
      { name: 'e2e (6/15)', state: 'failing' as const },
      { name: 'unit', state: 'failing' as const },
      { name: 'e2e (6/15) ', state: 'passing' as const },
    ]
    expect([...inheritedFailures(checks, red)]).toEqual(['e2e (6/15)'])
    expect(inheritedFailures(checks, null).size).toBe(0)
    expect(inheritedFailures(checks, { ...red, workflows: [{ ...red.workflows[0]!, state: 'passing' }] }).size).toBe(0)
  })
})
