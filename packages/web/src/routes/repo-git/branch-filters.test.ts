import { describe, expect, it } from 'vitest'
import type { BranchTracking, RepoBranchDetails } from '@open-mercato/cezar-api-client'
import { branchStatus, filterBranches, type BranchSort } from './branch-filters'

const branches = ['zeta', 'beta', 'alpha', 'unknown', 'missing']
const details: Record<string, RepoBranchDetails> = {
  zeta: { local: false, remote: true, updatedAt: 30 },
  beta: { local: true, remote: true, updatedAt: 20 },
  alpha: { local: true, remote: false, updatedAt: 20 },
  unknown: { local: true, remote: false, updatedAt: null },
}
const tracking = new Map<string, BranchTracking>([
  ['beta', { name: 'beta', upstream: 'origin/beta', ahead: 0, behind: 0, gone: false }],
  ['alpha', { name: 'alpha', upstream: null, ahead: null, behind: null, gone: false }],
])

describe('branch filtering and sorting', () => {
  it.each<[BranchSort, string[]]>([
    ['recent', ['zeta', 'alpha', 'beta', 'missing', 'unknown']],
    ['oldest', ['alpha', 'beta', 'zeta', 'missing', 'unknown']],
    ['name', ['alpha', 'beta', 'missing', 'unknown', 'zeta']],
    ['name-desc', ['zeta', 'unknown', 'missing', 'beta', 'alpha']],
  ])('%s sorts deterministically, with unknown dates last', (sort, expected) => {
    expect(filterBranches(branches, details, tracking, '', 'all', 'all', sort)).toEqual(expected)
    expect(filterBranches([...branches].reverse(), details, tracking, '', 'all', 'all', sort)).toEqual(expected)
    expect(branches).toEqual(['zeta', 'beta', 'alpha', 'unknown', 'missing'])
  })

  it('combines case-insensitive substring search, location, status and sorting', () => {
    expect(filterBranches(branches, details, tracking, '  ET  ', 'remote', 'synced', 'recent')).toEqual(['beta'])
    expect(filterBranches(branches, details, tracking, '', 'local', 'all', 'name')).toEqual(['alpha', 'beta', 'unknown'])
    expect(filterBranches(branches, details, tracking, '', 'remote', 'all', 'name')).toEqual(['beta', 'zeta'])
    expect(filterBranches(branches, details, tracking, '', 'remote', 'remote', 'name')).toEqual(['zeta'])
    expect(filterBranches(branches, details, tracking, '', 'local', 'remote', 'name')).toEqual([])
    expect(filterBranches([], details, tracking, '', 'all', 'all', 'recent')).toEqual([])
  })

  it('does not infer remote-only or in-sync status from missing metadata', () => {
    expect(filterBranches(branches, undefined, new Map(), '', 'all', 'all', 'recent')).toEqual(['alpha', 'beta', 'missing', 'unknown', 'zeta'])
    expect(filterBranches(branches, undefined, tracking, '', 'local', 'all', 'name')).toEqual(['alpha', 'beta'])
    expect(filterBranches(branches, undefined, tracking, '', 'all', 'remote', 'name')).toEqual([])
    expect(branchStatus(undefined, details.unknown)).toBeUndefined()
    expect(branchStatus({ name: 'a', upstream: 'origin/a', gone: false, ahead: null, behind: null }, undefined)).toBeUndefined()
  })

  it.each([
    [null, null, null, false, 'local'],
    ['origin/a', 0, 0, false, 'synced'],
    ['origin/a', 1, 0, false, 'changed'],
    ['origin/a', 0, 2, false, 'changed'],
    ['origin/a', 1, 2, false, 'changed'],
    ['origin/a', null, null, true, 'gone'],
  ] as const)('classifies tracking %s %s %s %s', (upstream, ahead, behind, gone, expected) => {
    const local = { name: 'a', upstream, ahead, behind, gone }
    expect(branchStatus(local, undefined)).toBe(expected)
    expect(filterBranches(['a'], undefined, new Map([['a', local]]), '', 'all', expected, 'name')).toEqual(['a'])
  })

  it('handles ten thousand branches without truncating results or mutating input', () => {
    const names = Array.from({ length: 10_000 }, (_, i) => `feature/${String(i).padStart(5, '0')}`)
    const metadata = Object.fromEntries(names.map((name, i) => [name, { local: true, remote: false, updatedAt: i }]))
    const result = filterBranches(names, metadata, new Map(), 'feature/09', 'local', 'all', 'recent')
    expect(result).toHaveLength(1000)
    expect(result[0]).toBe('feature/09999')
    expect(result.at(-1)).toBe('feature/09000')
    expect(names[0]).toBe('feature/00000')
  })
})
