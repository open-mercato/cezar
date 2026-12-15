import type { BranchTracking, RepoBranchDetails } from '@open-mercato/cezar-api-client'

export const branchSortOptions = {
  recent: 'Recently updated',
  oldest: 'Least recently updated',
  name: 'Branch name A–Z',
  'name-desc': 'Branch name Z–A',
} as const
export const branchLocationOptions = { all: 'All', local: 'Local', remote: 'Remote' } as const
export const branchTrackingOptions = {
  all: 'All statuses',
  synced: 'In sync',
  changed: 'Ahead or behind',
  local: 'Local only',
  remote: 'Remote only',
  gone: 'Upstream gone',
} as const

export type BranchSort = keyof typeof branchSortOptions
export type BranchLocation = keyof typeof branchLocationOptions
export type BranchStatus = keyof typeof branchTrackingOptions

export function branchStatus(local: BranchTracking | undefined, details: RepoBranchDetails | undefined): Exclude<BranchStatus, 'all'> | undefined {
  if (details && !details.local) return details.remote ? 'remote' : undefined
  if (!local) return undefined
  if (local.gone) return 'gone'
  if (!local.upstream) return 'local'
  if ((local.ahead ?? 0) > 0 || (local.behind ?? 0) > 0) return 'changed'
  return local.ahead === 0 && local.behind === 0 ? 'synced' : undefined
}

export function filterBranches(
  branches: readonly string[],
  details: Readonly<Record<string, RepoBranchDetails>> | undefined,
  tracking: ReadonlyMap<string, BranchTracking>,
  query: string,
  location: BranchLocation,
  status: BranchStatus,
  sort: BranchSort,
): string[] {
  const search = query.trim().toLowerCase()
  const filtered = branches.filter((name) => {
    const metadata = details?.[name]
    const local = tracking.get(name)
    return name.toLowerCase().includes(search)
      && (location === 'all' || (location === 'local' ? (metadata?.local ?? Boolean(local)) : metadata?.remote))
      && (status === 'all' || branchStatus(local, metadata) === status)
  })
  return filtered.sort((a, b) => {
    const byName = a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0)
    if (sort === 'name') return byName
    if (sort === 'name-desc') return -byName
    const aTime = details?.[a]?.updatedAt ?? null
    const bTime = details?.[b]?.updatedAt ?? null
    // Unknown dates sort last in both directions, without disguising them as old commits.
    if (aTime === null) return bTime === null ? byName : 1
    if (bTime === null) return -1
    return (sort === 'recent' ? bTime - aTime : aTime - bTime) || byName
  })
}
