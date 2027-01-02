import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, GitBranchIcon, GitPullRequestIcon, PlusIcon } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'

import { createRepoBranch, putConfig } from '@/api/client'
import { queryKeys, useGithub, useRepoSync } from '@/api/queries'
import { BranchTrackingBadge } from './repo-sync-bar'
import {
  branchLocationOptions, branchSortOptions, branchStatus, branchTrackingOptions, filterBranches,
  type BranchLocation, type BranchSort, type BranchStatus,
} from './branch-filters'
import type { ForgeKind, GithubItem, HealthResponse, RepoInfo, RepoResponse } from '@open-mercato/cezar-api-client'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { useActiveForge, useForgeTerms } from '@/lib/active-forge'
import { itemRef } from '@/lib/forge-item'
import { cn, isHttpUrl } from '@/lib/utils'

/**
 * The repo view's Branches segment (R5 Step 1.7): the branch list `GET /api/repo` already
 * carries, with switch/create wired to `POST /api/repo/branch` (1.3) — every predictable git
 * refusal (dirty tree, invalid name) comes back as a 409 whose reason surfaces verbatim as a
 * danger toast. The agents' base-branch picker rides the same payload's `baseBranch` +
 * `PUT /api/config`, exactly like the legacy Repo tab did.
 *
 * Forge-specific rows (open PRs with checks badges) render ONLY when this project's forge
 * (`useActiveForge`, #1410) is available — no driver, no PR surface, per the forge-seam doctrine. The
 * component gate doubles as the fetch gate: `<ForgePullRequests>` mounts (and so queries
 * `/api/github`) only behind it.
 */
/** The picker's "no base branch" value — Radix refuses an empty-string item, and `null` is
 *  what `PUT /config` expects for "follow the checked-out branch". */
const FOLLOW_CHECKED_OUT = '__follow__'

export function RepoBranchesSection({ repo, info }: { repo: RepoResponse; info: RepoInfo }) {
  const forge = useActiveForge()
  const sync = useRepoSync()
  const queryClient = useQueryClient()
  const onError = (error: Error) => toast(error.message, { tone: 'danger' })

  const branchAction = useMutation({
    mutationFn: (name: string) => createRepoBranch({ name }),
    onSuccess: async (result) => {
      toast(result.created ? `Created and switched to ${result.branch}` : `Switched to ${result.branch}`)
      // Refresh the rest of both payloads first, then preserve the mutation's authoritative
      // checkout result even if a read races and briefly returns the previous HEAD.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.repo }),
        queryClient.invalidateQueries({ queryKey: queryKeys.health }),
      ])
      queryClient.setQueryData<RepoResponse>(queryKeys.repo, (current) =>
        current?.info ? { ...current, info: { ...current.info, branch: result.branch } } : current,
      )
      // Health is workspace-level, so only patch it when it describes this repo.
      queryClient.setQueryData<HealthResponse>(queryKeys.health, (current) =>
        current?.repo?.root === info.root
          ? { ...current, repo: { ...current.repo, branch: result.branch } }
          : current,
      )
    },
    onError,
  })

  const setBase = useMutation({
    mutationFn: (baseBranch: string | null) => putConfig({ baseBranch }),
    onSuccess: (result) => {
      toast(
        result.baseBranch
          ? `Agents now branch from ${result.baseBranch}`
          : 'Agents now fork from the checked-out branch',
      )
      void queryClient.invalidateQueries({ queryKey: queryKeys.repo })
    },
    onError,
  })

  const [newName, setNewName] = useState('')
  const [branchQuery, setBranchQuery] = useState('')
  const [sort, setSort] = useState<BranchSort>('name')
  const [location, setLocation] = useState<BranchLocation>('all')
  const [status, setStatus] = useState<BranchStatus>('all')
  const tracking = useMemo(() => new Map(sync.data?.branches.map((branch) => [branch.name, branch])), [sync.data?.branches])
  const details = repo.info ? repo.branchDetails : undefined
  const filteredBranches = useMemo(
    () => filterBranches(repo.branches, details, tracking, branchQuery, location, status, sort),
    [repo.branches, details, tracking, branchQuery, location, status, sort],
  )
  const resetFilters = () => {
    setBranchQuery('')
    setLocation('all')
    setStatus('all')
    setSort('name')
  }
  const submitCreate = (event: FormEvent) => {
    event.preventDefault()
    const name = newName.trim()
    if (!name) return
    branchAction.mutate(name, { onSuccess: () => setNewName('') })
  }

  return (
    <section data-slot="repo-branches" className="flex flex-col gap-6 px-4 py-4 md:px-6">
      <div>
        <h2 className="eyebrow text-soft-foreground">Branches</h2>
        <Input
          aria-label="Filter branches"
          placeholder="Filter branches…"
          value={branchQuery}
          onChange={(event) => setBranchQuery(event.target.value)}
          className="mt-2 max-w-xl"
        />
        <div className="mt-2 flex max-w-xl flex-wrap items-end gap-2">
          <BranchFilter label="Sort branches" value={sort} options={branchSortOptions} onChange={setSort} />
          <BranchFilter label="Branch location" value={location} options={branchLocationOptions} onChange={setLocation} />
          <BranchFilter label="Tracking status" value={status} options={branchTrackingOptions} onChange={setStatus} />
          <Button variant="ghost" size="sm" onClick={resetFilters} disabled={!branchQuery && location === 'all' && status === 'all' && sort === 'name'}>
            Reset filters
          </Button>
        </div>
        <p role="status" className="mt-2 text-label text-muted-foreground">
          {filteredBranches.length} of {repo.branches.length} branches
        </p>
        <ul data-slot="repo-branch-list" className="mt-2 flex max-w-xl flex-col divide-y divide-border">
          {filteredBranches.map((name) => {
            const current = name === info.branch
            // git refuses to check out a branch another worktree holds (telemetry da5ca728).
            const heldAt = repo.checkedOutElsewhere?.[name]
            return (
              <li key={name} data-slot="branch-row" data-branch={name} className="flex min-h-9 items-center gap-2 py-1">
                <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                <span className={cn('min-w-0 truncate font-mono text-xs', current && 'font-semibold')}>{name}</span>
                <BranchTrackingBadge local={tracking.get(name)} status={branchStatus(tracking.get(name), details?.[name])} />
                {current ? (
                  <span
                    data-slot="branch-current"
                    className="flex shrink-0 items-center gap-1 rounded-sm bg-muted px-1.5 py-px text-micro font-medium text-muted-foreground"
                  >
                    <CheckIcon aria-hidden="true" className="size-3" />
                    current
                  </span>
                ) : heldAt ? (
                  <IconTooltip label={`Checked out in ${heldAt}`}>
                    <span
                      data-slot="branch-elsewhere"
                      data-held-at={heldAt}
                      tabIndex={0}
                      className="ml-auto shrink-0 rounded-sm text-label text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                    >
                      in another worktree
                    </span>
                  </IconTooltip>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-action="switch-branch"
                    className="ml-auto"
                    disabled={branchAction.isPending}
                    onClick={() => branchAction.mutate(name)}
                  >
                    Switch
                  </Button>
                )}
              </li>
            )
          })}
          {filteredBranches.length === 0 ? (
            <li data-slot="branch-empty" className="py-3 text-label text-muted-foreground">
              {repo.branches.length === 0
                ? 'No branches available.'
                : branchQuery.trim()
                  ? `No branches match “${branchQuery.trim()}”.`
                  : 'No branches match the selected filters.'}
            </li>
          ) : null}
        </ul>

        <form data-slot="branch-create" className="mt-3 flex max-w-md items-center gap-2" onSubmit={submitCreate}>
          <Input
            aria-label="New branch name"
            placeholder="new-branch-name"
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            data-action="create-branch"
            disabled={!newName.trim() || branchAction.isPending}
          >
            <PlusIcon aria-hidden="true" />
            Create
          </Button>
        </form>
      </div>

      <div className="max-w-md">
        <label
          htmlFor="base-branch-picker"
          className="eyebrow text-soft-foreground"
        >
          Agents’ base branch
        </label>
        {/* The design system's one Select (redesign 2026-11): native pickers are retired. */}
        <Select
          value={repo.baseBranch ?? FOLLOW_CHECKED_OUT}
          disabled={setBase.isPending}
          onValueChange={(value) => setBase.mutate(value === FOLLOW_CHECKED_OUT ? null : value)}
        >
          <SelectTrigger
            id="base-branch-picker"
            data-slot="base-branch-picker"
            size="sm"
            className="mt-1.5 w-full"
          >
            <SelectValue placeholder="follow checked-out branch (default)" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={FOLLOW_CHECKED_OUT}>follow checked-out branch (default)</SelectItem>
            {repo.branches.map((name) => (
              <SelectItem key={name} value={name} className="font-mono text-ui">
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="mt-1 text-label text-muted-foreground">New task worktrees branch from this.</p>
      </div>

      {forge?.available ? <ForgePullRequests forgeKind={forge.kind} /> : null}
    </section>
  )
}

function BranchFilter<T extends string>({ label, value, options, onChange }: {
  label: string
  value: T
  options: Record<T, string>
  onChange: (value: T) => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-label text-muted-foreground">{label}</span>
      <Select value={value} onValueChange={(next) => { if (Object.hasOwn(options, next)) onChange(next as T) }}>
        <SelectTrigger aria-label={label} size="sm"><SelectValue /></SelectTrigger>
        <SelectContent>
          {(Object.keys(options) as T[]).map((key) => <SelectItem key={key} value={key}>{options[key]}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}

/** Mounted only behind the forge gate, so `/api/github` is fetched only when a driver is
 *  available. The payload itself still degrades (`available:false` + reason) — rendered
 *  honestly rather than hidden, since at this point a forge was detected. */
function ForgePullRequests({ forgeKind }: { forgeKind: ForgeKind }) {
  const github = useGithub({ limit: 20 })
  const terms = useForgeTerms()
  return (
    <div data-slot="repo-prs" className="max-w-xl">
      <h2 className="eyebrow text-soft-foreground">Open {terms.changes}</h2>
      {github.isPending ? (
        <p className="mt-2 text-label text-soft-foreground">Loading {terms.changes}…</p>
      ) : github.isError ? (
        <p className="mt-2 text-label text-muted-foreground">{github.error.message}</p>
      ) : !github.data.available ? (
        <p data-slot="repo-prs-unavailable" className="mt-2 text-label text-muted-foreground">
          {github.data.reason ?? 'The forge is unreachable right now.'}
        </p>
      ) : github.data.prs.length === 0 ? (
        <p className="mt-2 text-label text-muted-foreground">No open {terms.changes}.</p>
      ) : (
        <ul className="mt-2 flex flex-col divide-y divide-border">
          {github.data.prs.map((pr) => (
            <PullRequestRow key={pr.number} pr={pr} forgeKind={forgeKind} />
          ))}
        </ul>
      )}
    </div>
  )
}

function PullRequestRow({ pr, forgeKind }: { pr: GithubItem; forgeKind: ForgeKind }) {
  const inner = (
    <>
      <GitPullRequestIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 font-mono text-meta text-muted-foreground">{itemRef(pr, forgeKind)}</span>
      <span className="min-w-0 flex-1 truncate text-ui">{pr.title}</span>
      {pr.checks ? <ChecksBadge checks={pr.checks} /> : null}
    </>
  )
  const rowClass = 'flex min-w-0 items-center gap-2 rounded-sm px-1.5 py-2'
  return (
    <li data-slot="pr-row" data-number={pr.number}>
      {/* href protocol guard (#431): link only for http(s) URLs, else inert row. */}
      {isHttpUrl(pr.url) ? (
        <a href={pr.url} target="_blank" rel="noopener noreferrer" className={cn(rowClass, 'hover:bg-muted')}>
          {inner}
        </a>
      ) : (
        <span className={rowClass}>{inner}</span>
      )}
    </li>
  )
}

/** The checks badge — the same three words the GitHub tab uses, tinted by outcome. */
function ChecksBadge({ checks }: { checks: 'passing' | 'failing' | 'pending' }) {
  return (
    <span
      data-slot="pr-checks"
      data-checks={checks}
      className={cn(
        'shrink-0 text-label font-medium',
        checks === 'passing' && 'text-success',
        checks === 'failing' && 'text-danger',
        checks === 'pending' && 'text-muted-foreground',
      )}
    >
      {checks}
    </span>
  )
}
