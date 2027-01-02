import { hashKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeftIcon,
  CircleCheckIcon,
  CheckIcon,
  CircleIcon,
  CircleDotIcon,
  CircleXIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GitPullRequestIcon,
  MessageSquareIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SearchIcon,
  TagIcon,
  TriangleAlertIcon,
} from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { useParams } from 'react-router'
import { Virtualizer } from 'virtua'

import { useActiveForge, useForgeTerms } from '@/lib/active-forge'
import { Link, Navigate } from '@/lib/project-router'

import { getGithub, getGithubComments, getGithubPrChanges, getGithubPrMergeState, mergeGithubPr, putUiState } from '@/api/client'
import { queryKeys, useGithubInfinite, useGithubChecks, useGithubComments, useGithubPrChanges, useGithubSearch, useHealth, useSkills, useUiState, useWorkflows } from '@/api/queries'
import type {
  ForgeKind,
  GithubComment,
  GithubItem,
  GithubData,
  GithubTimelineEvent,
  GithubTimelineEventKind,
  GithubMergeMethod,
  GithubPrMergeState,
  UiState,
} from '@open-mercato/cezar-api-client'
import { IssueBrowserLayout } from '@/components/issue-browser-layout'
import { CenteredState } from '@/components/centered-state'
import { Chip } from '@/components/chip'
import { Diff, type DiffFileChange } from '@/components/diff'
import { useRememberedEnginePick } from '@/components/engine-pills'
import { GithubIcon, GitlabIcon } from '@/components/icons'
import { Segmented } from '@/components/segmented'
import { TabLink } from '@/components/tab-link'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { toast } from '@/components/ui/toaster'
import { capitalized, itemRef, itemTerms } from '@/lib/forge-item'
import { shortAge } from '@/lib/format'
import { GithubRelatedTasks } from './related-tasks'
import { githubTaskPrompt } from '@/lib/github-task'
import { orderSkillsByUsage } from '@/lib/skills'
import { cn, isHttpUrl } from '@/lib/utils'

import { ImpactControl } from '../task-assets/impact-control'
import { GithubAvatar as Avatar } from './github-avatar'
import { GithubMarkdown as Markdown } from './github-markdown'
import {
  allLabels,
  filterGithubItems,
  labelChipStyle,
  shouldSearchForge,
  sortGithubItems,
  type GithubSort,
} from './github-filter'
import { GithubLoading } from './github-loading'
import { IssueFixListProvider, IssueFixListToolbar, IssueFixRowControls, useIssueFixContext } from './issue-fix-actions'
import { IssueOwnership } from './issue-ownership'
import { HandToAgent } from './hand-to-agent'
import { SwipeLaunchSheet, SwipeReveal, useRowSwipe } from './swipe-launch'
import { readFollowupSelection, writeFollowupSelection } from './hand-to-agent-draft'

/**
 * `/github` — the forge tab rebuilt in React (R6 Step 1.1, spec §"GitHub tab (forge tab)"):
 * functionally the legacy tab — issues/PRs lists, a detail pane with markdown body + label
 * chips + checks badge, drag-to-composer, hand-to-agent — with the chip walls replaced by
 * searchable cmdk dropdowns (#385) and every surface a URL: `/github` (issues),
 * `/github/prs`, `/github/issues/:n`, `/github/prs/:n`. PR rows also carry a compact checks
 * glyph (#400) — the same tones as the detail pane's `ChecksBadge`, just the symbol.
 *
 * Data loads in cheap cursor pages (#664/#1261): the list call no longer fetches
 * `statusCheckRollup` or bodies, while exact open totals and comment counts come from lightweight
 * GraphQL fields. PR checks are hydrated lazily for the visible rows, and selected body/diffstat
 * details arrive through the background thread request. A cheap React-Query prefetch on row
 * hover/focus warms the thread so an opened item is usually instant.
 *
 * Gating: the nav item is hidden by the shell when health reports no forge — but the URL
 * stays reachable (pasted links), so an unavailable payload renders the honest explainer
 * with the server's own reason, never an error.
 */

/** The first cursor page size. Totals are supplied independently by GitHub's GraphQL connection. */
const LIST_LIMIT = 50
const MERGE_QUEUE_POLL_MS = 20_000
const MERGE_QUEUE_WATCH_MS = 5 * 60_000

/** How many on-screen PR rows one checks request covers (matches the server's `GH_CHECKS_MAX`).
 *  The visible window is hydrated first; without virtualization (Phase 2) rows past this stay
 *  glyph-less, exactly as a PR with no CI would. */
const CHECKS_WINDOW = 100

/** How long the search box must be idle before the cross-state fallback (#730) fires. Every
 *  search is a `gh` subprocess against GitHub's rate-limited search API, so this is a cost
 *  control, not a polish detail. */
const SEARCH_DEBOUNCE_MS = 350

/** `value`, but only after it has stopped changing for `delay` ms. Local to this route — the
 *  search fallback is the one place in the cockpit that pays a subprocess per keystroke. */
function useDebouncedValue<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return settled
}

/** How far below the visible list the next page starts loading, so it usually lands before the
 *  user reaches the end. */
const LOAD_AHEAD_PX = 600

/**
 * Scroll-driven paging: calls `loadMore` whenever the returned sentinel ref comes within
 * `LOAD_AHEAD_PX` of the list pane's visible bottom. The observer is rebuilt every time `enabled`
 * flips back on (after each page lands), and a fresh observer reports its initial state — so a
 * sentinel still in view after a short page keeps loading until it scrolls out or pages run out.
 */
function useLoadMoreSentinel(enabled: boolean, loadMore: () => void) {
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null)
  const loadMoreRef = useRef(loadMore)
  useEffect(() => {
    loadMoreRef.current = loadMore
  })
  useEffect(() => {
    if (!enabled || !sentinel || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreRef.current()
      },
      {
        root: sentinel.closest<HTMLElement>('[data-slot="gh-list"]'),
        rootMargin: `0px 0px ${LOAD_AHEAD_PX}px 0px`,
      },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [enabled, sentinel])
  return setSentinel
}

export type GithubView = 'issues' | 'prs'

/**
 * The GitHub tab itself, and — under `index` — the bare `/github` entry point.
 *
 * **`index` (#417)** restores the last-selected sub-tab instead of always defaulting to Issues.
 * Only the bare path redirects — `/github/prs` and the `:n` deep links always
 * render exactly what their URL says, memory or not, so a pasted link never surprises.
 *
 * A one-way check, not a live sync: it reads `ui-state.json` once per mount and either renders
 * Issues or hands off to `/github/prs`. It never redirects back to Issues from `/github/prs` —
 * that URL is authoritative on its own.
 *
 * It is an `index` FLAG on this component rather than a wrapper component of its own, and that
 * matters: React reconciles by element TYPE at a position, so a `/github` route rendering some
 * other component unmounts `GithubRoute` on the hop to `/github/issues/:n` and takes its state
 * with it — including the search text, which is the only thing that can resolve a cross-state
 * hit (#730). See the `index` early return below.
 */
export function GithubRoute({
  view,
  changes = false,
  index = false,
}: {
  view: GithubView
  changes?: boolean
  /** This is the bare `/github` index (#417): restore the remembered sub-tab before rendering. */
  index?: boolean
}) {
  const { n } = useParams()
  // One fast page now that the list is cursor-backed; later pages append without replacing this
  // first-paint result or refetching rows already shown.
  const list = useGithubInfinite(LIST_LIMIT)
  // #801: automations are opt-in, so the cross-link into them exists exactly while the server
  // says the feature does — otherwise this tab would advertise a page that only says "off".
  // `capabilities?.` because this tab renders against minimal health payloads too; absent is
  // fail-closed, which is the honest answer while the server has not spoken.
  const terms = useForgeTerms()
  // Automations poll GitHub; a GitLab project has nothing for them to watch yet.
  const automationsAvailable = useHealth().data?.capabilities?.automations === true && terms.name === 'GitHub'
  const gh = useMemo<GithubData | undefined>(() => {
    const pages = list.data?.pages
    if (!pages || pages.length === 0) return undefined
    const first = pages[0]
    const last = pages[pages.length - 1]
    if (!first || !last) return undefined
    return {
      ...first,
      available: first.available ?? false,
      issues: pages.flatMap((page) => page.issues ?? []),
      prs: pages.flatMap((page) => page.prs ?? []),
      labelColors: Object.assign({}, ...pages.map((page) => page.labelColors ?? {})),
      issuesNextCursor: last.issuesNextCursor,
      prsNextCursor: last.prsNextCursor,
    }
  }, [list.data])

  // The remembered list order (#gh-sort). Read up here, above the checks window below, because
  // that window is "the PRs the user can see" and flipping to oldest-first changes which ones
  // those are. Anything but the stored `oldest` — absent key, old ui-state.json, a value from a
  // newer cockpit — means the default, which is the order `gh` already returns.
  const uiState = useUiState()
  const forge = useActiveForge()
  const forgeKind = forge ? forge.kind : forge
  const sort: GithubSort = uiState.data?.githubSort === 'oldest' ? 'oldest' : 'newest'
  const sortedPrs = useMemo(
    () => (gh?.available ? sortGithubItems(gh.prs, sort) : []),
    [gh, sort],
  )

  // Lazy checks glyphs for the on-screen PR window (#664). Hooks must run before the early
  // returns below, so derive the PR numbers from the sorted list payload rather than the
  // post-filter `items`. The URL-selected PR is pinned into the window so the detail badge
  // hydrates even when it sits past the row cap.
  const selectedNumber = n === undefined ? null : Number.parseInt(n, 10)
  const projectScope = queryKeys.githubPages()[0]
  const [mergeSelection, setMergeSelection] = useState<{
    scope: typeof projectScope; number: number | null; item: GithubItem
  }>()
  const retainMergeSelection = useCallback((item: GithubItem) => {
    setMergeSelection({ scope: projectScope, number: selectedNumber, item })
  }, [projectScope, selectedNumber])
  const checkPrNumbers = useMemo(() => {
    if (!gh?.available) return []
    const nums = new Set<number>()
    if (view === 'prs' && selectedNumber !== null && Number.isInteger(selectedNumber)) {
      nums.add(selectedNumber)
    }
    for (const pr of sortedPrs) {
      if (nums.size >= CHECKS_WINDOW) break
      nums.add(pr.number)
    }
    return [...nums]
  }, [gh, sortedPrs, view, selectedNumber])
  const checksQuery = useGithubChecks(checkPrNumbers, view === 'prs')
  const checksMap = checksQuery.data?.available ? checksQuery.data.checks : undefined

  const queryClient = useQueryClient()

  // Persist the tab choice (#417), mirroring the appearance provider's read-then-write
  // pattern. The cache is patched BEFORE the PUT resolves — not just for optimism, but so
  // `GithubIndexRoute`'s check (which reads the same cache) sees the new choice immediately
  // if the click just navigated `/github/prs` → `/github`: without the eager patch it would
  // still read the stale "prs" and bounce the Issues tab straight back.
  const saveGithubView = (next: GithubView) => {
    queryClient.setQueryData<UiState>(queryKeys.uiState, (prev) => ({ ...prev, githubView: next }))
    putUiState({ githubView: next })
      .then((merged) => queryClient.setQueryData(queryKeys.uiState, merged))
      .catch((error: unknown) => {
        toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
        // The write failed — fall back to the server's truth rather than keep the tab
        // claiming a persistence it never got.
        void queryClient.invalidateQueries({ queryKey: queryKeys.uiState })
      })
  }

  // The list order (#gh-sort), remembered the same way the sub-tab is. A presentation pref, not a
  // fetch parameter: flipping the order re-renders all loaded pages and never re-fetches them.
  //
  // Same read-then-write shape as `saveGithubView`, including the eager cache patch — without it
  // the toggle would render the OLD order until the PUT resolved, which on a slow write reads as
  // a click that did nothing.
  const saveGithubSort = (next: GithubSort) => {
    queryClient.setQueryData<UiState>(queryKeys.uiState, (prev) => ({ ...prev, githubSort: next }))
    putUiState({ githubSort: next })
      .then((merged) => queryClient.setQueryData(queryKeys.uiState, merged))
      .catch((error: unknown) => {
        toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
        void queryClient.invalidateQueries({ queryKey: queryKeys.uiState })
      })
  }

  // The thread actually ON SCREEN, so a manual refresh can bust its SERVER cache.
  //
  // Deliberately a ref fed from the rendered `selected`, NOT derived from the `:n` route param.
  // With no `:n` the tab still renders a thread — `selected` falls back to `items[0]` (see below,
  // legacy behavior) — so keying off the URL would leave the bare `/github` and `/github/prs`
  // routes, i.e. the default landing pages, refreshing nothing. A ref because this mutation is
  // defined before `selected` exists and reads it at click time, not render time.
  const openThreadRef = useRef<{ kind: 'issue' | 'pr'; number: number } | null>(null)

  const refresh = useMutation({
    mutationFn: () => getGithub({ refresh: true, limit: LIST_LIMIT }),
    onSuccess: () => {
      // Replace the paged cache from the first page; the next page cursor is intentionally
      // discarded because a refresh may have inserted or removed rows before it.
      void queryClient.invalidateQueries({ queryKey: queryKeys.githubPages(LIST_LIMIT) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.githubChecks(checkPrNumbers) })

      // The open thread must be re-fetched with `refresh: true` (#525). Invalidating its key is
      // NOT enough, and was the bug in the first attempt: an invalidate re-requests
      // `/api/github/comments/…` WITHOUT `refresh=1`, and the route only busts `commentsCache`
      // when that param is present — so the client dutifully refetched and was handed the same
      // ≤60 s-old object. Pressing refresh has to reach `gh`, or it is theatre.
      const open = openThreadRef.current
      if (!open) {
        // No thread on screen (the unavailable branch) — nothing mounted, so clearing is free.
        void queryClient.removeQueries({ queryKey: ['github', 'comments'] })
        return
      }
      const openKey = queryKeys.githubComments(open.kind, open.number)
      // Fire-and-forget rather than awaited in `mutationFn`: a thread fetch that fails must not
      // discard an already-successful list refresh.
      void getGithubComments(open.kind, open.number, { refresh: true })
        .then((thread) => queryClient.setQueryData(openKey, thread))
        .catch(() => {
          /* the list refresh still landed; leave the thread showing what it has */
        })
      // Every OTHER cached thread is now suspect but not on screen — drop it so it refetches when
      // next opened. The open one MUST be excluded: removing a mounted query resets it to pending
      // and flashes the loading skeleton under the user.
      void queryClient.removeQueries({
        queryKey: ['github', 'comments'],
        predicate: (q) => q.queryHash !== hashKey(openKey),
      })
    },
    onError: (error) => toast(error.message, { tone: 'danger' }),
  })

  // Pickers + queued-run bookkeeping live at the route so they survive switching items
  // (legacy parity) — see HandToAgent's doc block. Initial value comes from the localStorage
  // "remembered last selection" (#408): a repeat hand-off is one action, and it now survives a
  // page reload too — previously this was plain route state, gone on refresh.
  const workflows = useWorkflows()
  const skills = useSkills()
  const [workflow, setWorkflow] = useState<string | null>(() => readFollowupSelection().workflow)
  const [selectedSkills, setSelectedSkills] = useState<readonly string[]>(
    () => readFollowupSelection().skills,
  )
  // The backend choice (#401) is a way of working too, so it lives here beside the pickers —
  // and it must, because HandToAgent is keyed by item and would otherwise reset on every hop.
  // It is remembered on the same footing as the workflow (#906): route state alone reset it to
  // "never touched" on every mount, and "never touched" is what lets the coding agent's OWN
  // settings file outvote a pick the user makes over and over. The agent ACCOUNT stays per
  // hand-off — its `null` follows the project's selection rather than a native default.
  const [engine, setEngine] = useRememberedEnginePick()
  useEffect(() => {
    writeFollowupSelection({ workflow, skills: [...selectedSkills] })
  }, [workflow, selectedSkills])
  // A workflow that no longer exists must not reach the server — the same legacy rule
  // `validSkills` applies to skills (hand-to-agent.tsx). Remembering the pick (#408) gave this
  // state a lifetime beyond the `.ai/workflows/` file that justified it: rename the workflow and
  // every reload restores a name the server 404s on, with no obvious way to clear it. Cockpits
  // for different repos also share one `localhost:<port>` origin (`pickPort`, src/index.ts) and
  // therefore this localStorage key, so the name can arrive from a repo where it does exist.
  // Drop it only once the list has LOADED — an in-flight fetch is not evidence of absence.
  const workflowDefs = workflows.data?.workflows
  useEffect(() => {
    if (!workflowDefs) return
    if (workflow !== null && !workflowDefs.some((def) => def.name === workflow)) setWorkflow(null)
  }, [workflowDefs, workflow])
  // Frequency sort (#408, shared with /new's SourcePill): project-first, then most-selected.
  // Memoized so the picker gets a STABLE array identity across renders that don't actually
  // change the catalog or the usage stats (e.g. toggling a skill re-renders this route).
  const skillsData = skills.data
  const skillUsage = uiState.data?.skillUsage
  const skillList = useMemo(
    () => orderSkillsByUsage(skillsData ?? [], skillUsage),
    [skillsData, skillUsage],
  )
  const [queued, setQueued] = useState<ReadonlyMap<string, string>>(new Map())
  // The swipe launcher (touch): the item stays set while the sheet animates closed.
  const [swipeItem, setSwipeItem] = useState<GithubItem | null>(null)
  const [swipeOpen, setSwipeOpen] = useState(false)
  const openSwipeLaunch = useCallback((item: GithubItem) => {
    setSwipeItem(item)
    setSwipeOpen(true)
  }, [])
  const markQueued = useCallback(
    (url: string, runId: string) => setQueued((current) => new Map(current).set(url, runId)),
    [],
  )
  // List filtering (#gh-filter): free-text search (by #id or any text) + a label narrow.
  const [query, setQuery] = useState('')
  const [labelFilter, setLabelFilter] = useState<readonly string[]>([])
  const filtering = query.trim() !== '' || labelFilter.length > 0
  const listScrollRef = useRef<HTMLElement | null>(null)
  // No paging under a filter: a narrowed list would keep the sentinel in view and crawl every page,
  // and anything past the open list is the forge search's job (#730). A failed page stops the
  // observer too — otherwise the still-visible sentinel would retry it in a tight loop.
  const loadMoreRef = useLoadMoreSentinel(
    list.hasNextPage && !list.isFetchingNextPage && !list.isFetchNextPageError && !filtering,
    () => void list.fetchNextPage(),
  )

  // Cross-state search fallback (#730). The list tier only ever holds OPEN items, so a closed or
  // merged issue/PR is not "past the fetched window" — it was never fetched, and no amount of
  // in-memory filtering reaches it. When the local narrow comes up empty for a non-empty query we
  // ask the forge instead. Like the checks window above, these hooks must sit ABOVE the early
  // returns, so the open set is derived from the payload rather than from the post-filter `items`.
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS)
  // Sorted here rather than at render time so every consumer below — the filter, the row list,
  // the checks window — agrees on one order, and so the up-to-`LIST_LIMIT` sort is paid once per
  // (payload, view, order) instead of on every keystroke.
  const openItems = useMemo(
    () => (gh?.available ? (view === 'issues' ? sortGithubItems(gh.issues, sort) : sortedPrs) : []),
    [gh, view, sort, sortedPrs],
  )
  // Evaluated against the DEBOUNCED query, not the live one: the fallback must be decided by the
  // same text the request will carry, or a fast typist fires a `gh` subprocess per keystroke.
  // Memoized because this walks the whole open set — up to `LIST_LIMIT` rows — and only its three
  // inputs can change the answer; unmemoized it re-filtered that set on every unrelated render,
  // doubling the filtering the render body below already does for the live query (#838).
  const localMatches = useMemo(
    () => filterGithubItems(openItems, { query: debouncedQuery, labels: labelFilter }).length,
    [openItems, debouncedQuery, labelFilter],
  )
  const searchWanted = shouldSearchForge(debouncedQuery, localMatches)
  const forgeSearch = useGithubSearch(view === 'issues' ? 'issue' : 'pr', debouncedQuery, searchWanted)

  // The bare `/github` restores the remembered sub-tab (#417). It lives HERE rather than in a
  // wrapper component so `/github` and `/github/issues/:n` render the same element type: React
  // reconciles by type, so a wrapper made the hop between them a full remount, resetting `query`
  // to '' — and with the query gone, `searchHits` is empty and the cross-state item the user just
  // clicked resolves to "not among the open issues". `/github/prs` and `/github/prs/:n` never had
  // the bug precisely because they already shared one element type. Below the hooks, like every
  // other early return in this component.
  if (index && uiState.data?.githubView === 'prs') {
    return <Navigate to="/github/prs" replace />
  }

  if (!gh) {
    if (list.isError) {
      return (
        <div data-route="github" className="flex min-h-full flex-col">
          <CenteredState
            icon={<TriangleAlertIcon />}
            tone="danger"
            title={`Could not load ${terms.name}`}
            subtitle={list.error.message}
          />
        </div>
      )
    }
    return <GithubLoading />
  }

  // No thread is mounted on the unavailable path — keep the ref honest rather than stale.
  openThreadRef.current = null

  if (!gh.available && forgeKind === 'gitlab') {
    return (
      <div data-route="github" className="flex min-h-full flex-col">
        <CenteredState
          icon={<GitlabIcon />}
          tone="neutral"
          title="GitLab is unavailable here"
          subtitle={gh.reason ?? 'unknown reason'}
          actions={
            <>
              <Button
                variant="outline"
                data-action="gh-retry"
                disabled={refresh.isPending}
                onClick={() => refresh.mutate()}
              >
                Try again
              </Button>
              <Button asChild variant="outline"><Link to="/settings">Code host settings</Link></Button>
            </>
          }
        />
      </div>
    )
  }

  if (!gh.available) {
    return (
      <div data-route="github" className="flex min-h-full flex-col">
        <CenteredState
          icon={<GithubIcon />}
          tone="neutral"
          title="GitHub is unavailable here"
          subtitle={gh.reason ?? 'unknown reason'}
          actions={
            <Button
              variant="outline"
              data-action="gh-retry"
              disabled={refresh.isPending}
              onClick={() => refresh.mutate()}
            >
              Try again
            </Button>
          }
        >
          <p className="text-label leading-relaxed text-muted-foreground">
            The tab needs the <span className="font-mono">gh</span> CLI, logged in (
            <span className="font-mono">gh auth login</span>), and a repo with a GitHub remote.
            Everything else in the cockpit works without it.
          </p>
        </CenteredState>
      </div>
    )
  }

  const allItems = openItems
  const items = filterGithubItems(allItems, { query, labels: labelFilter })
  // Gated on `searchWanted`, not just on the payload: the query key is (kind, text), so flipping
  // `enabled` off does not evict what a previous run cached under the same text. Reading `data`
  // alone therefore kept the hits on screen after the local narrow started matching again —
  // rendering an open item twice, once per list (#856).
  const searchPayload = searchWanted && forgeSearch.data?.available ? forgeSearch.data : null
  // Hits are narrowed by the label filter too — it reads as "narrow whatever is on screen". They
  // also drop anything the list above already shows: `gh search` returns OPEN matches alongside
  // closed and merged ones, and during the debounce window the payload belongs to the previous
  // query text, so without this an open item could occupy both lists at once (#856). "Found on
  // GitHub" only ever means "past the open list", so an overlap is never information.
  const listedNumbers = new Set(items.map((item) => item.number))
  // Sorted by the same control as the list above: the two lists sit one under the other, and an
  // order the user chose that visibly stops applying halfway down the page reads as a bug.
  const searchHits = searchPayload
    ? sortGithubItems(
        filterGithubItems(searchPayload.items, { labels: labelFilter }).filter(
          (item) => !listedNumbers.has(item.number),
        ),
        sort,
      )
    : []
  // "A search is coming or running" — the debounce window counts. Without it, the moment between
  // the last keystroke and the request firing would render the definitive "nothing anywhere",
  // which is the same lie #730 set out to remove, just half a second long.
  const searching =
    (query.trim() !== '' && query.trim() !== debouncedQuery.trim()) ||
    (searchWanted && forgeSearch.isPending)
  // A closed item often wears labels no open one does; its own colors win nothing over the repo
  // map, they only fill the gaps.
  const labelColors = { ...(searchPayload?.labelColors ?? {}), ...(gh.labelColors ?? {}) }
  const labelOptions = allLabels(allItems)
  const number = selectedNumber
  // The PR can leave the open list while GitHub is settling its queue entry. Keep the
  // selected detail mounted so the merge box can show the confirmed result.
  const retainedPr = view === 'prs' && mergeSelection?.scope === projectScope
    && mergeSelection?.number === number ? mergeSelection.item : undefined
  const retainedFirst = !filtering && retainedPr
    ? items.find((item) => item.number === retainedPr.number) ?? retainedPr
    : undefined
  // No URL selection → the first item, like the legacy tab (rendered, not navigated-to). The
  // selection may point at an item outside the current filter — keep resolving it from the full
  // list so a deep link to #N still opens even while a filter is active. Search hits are the last
  // resort so a found-on-GitHub row is openable in the detail pane like any other.
  const selected =
    number === null
      ? (retainedFirst ?? items[0] ?? searchHits[0] ?? null)
      : (allItems.find((item) => item.number === number) ??
        searchHits.find((item) => item.number === number) ??
        retainedPr ??
        null)
  // Feed the refresh mutation the thread that is genuinely rendered — including the no-`:n`
  // fallback to items[0], which is what the bare /github and /github/prs routes show.
  openThreadRef.current = selected ? { kind: selected.kind, number: selected.number } : null

  const itemsWord = view === 'issues' ? 'issues' : terms.changes
  const listPath = view === 'issues' ? '/github' : '/github/prs'

  // The forge was asked and could not answer. Two ways that happens, and only the first used to
  // be handled: the driver degraded in-payload (`available: false` + a reason), or the request
  // never landed at all — a 400 on an over-long `q`, a 5xx, a dropped connection. Without the
  // `isError` half a failed request fell through to the definitive "nothing in any state", which
  // is precisely the claim #730 exists to stop the tab from making.
  const searchFailed = searchWanted && (forgeSearch.data?.available === false || forgeSearch.isError)
  const searchFailureReason =
    forgeSearch.data?.available === false
      ? (forgeSearch.data.reason ?? 'unknown reason')
      : forgeSearch.error instanceof Error
        ? forgeSearch.error.message
        : 'the search request failed'
  // What the empty list has to say for itself, or `null` when the "Found on GitHub" section below
  // already says it. Resolved BEFORE the wrapper rather than inside it (#838): as the contents of
  // a padded `<div>`, a null verdict still rendered the padding, leaving an empty ~2rem gap above
  // that heading. The search-hits case stays below `searching` in the chain on purpose — while a
  // new query is in flight over stale hits, the spinner is the honest thing to show.
  const emptyState = !filtering ? (
    <p>No open {itemsWord}.</p>
  ) : searching ? (
    <p className="flex items-center gap-1.5">
      <LoaderCircleIcon aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
      Searching {terms.name} for “{query.trim()}”…
    </p>
  ) : searchHits.length > 0 ? null : searchFailed ? (
    <p>
      No open {itemsWord} match your filter, and {terms.name} could
      not be searched: {searchFailureReason}.
    </p>
  ) : searchPayload ? (
    // Earned, not assumed: only a search that actually answered for THIS narrow licenses the
    // cross-state verdict. A label-only filter never asks the forge at all (`shouldSearchForge`
    // requires a non-empty query), so claiming "closed or merged" there would be the same
    // unfounded certainty in a different costume.
    <p>
      No {itemsWord} match your filter — open, closed or
      merged.
    </p>
  ) : (
    <p>No open {itemsWord} match your filter.</p>
  )

  return (
    <IssueBrowserLayout name="gh" route="github" selected={n !== undefined} list={<IssueFixListProvider
        enabled={view === 'issues' && forgeKind === 'github'} items={[...items, ...searchHits]} queued={queued} engine={engine} onQueued={markQueued}>
        <header data-slot="gh-header" className="sticky top-0 z-10 border-b border-border bg-background/95 px-4 pt-3 backdrop-blur">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="text-lg font-semibold">{terms.name}</h1>
            {gh.repo ? (
              <span data-slot="gh-repo" className="min-w-0 truncate font-mono text-meta text-soft-foreground">
                {gh.repo}
              </span>
            ) : null}
            {automationsAvailable ? (
              <Link
                to="/automations/new"
                className="ml-auto shrink-0 text-label font-medium text-violet hover:underline"
              >
                Set up automations
              </Link>
            ) : null}
            {/* The sync age is a fact you can act on, so it is the shared `Chip` (one pill
                height and radius across the header) rather than a hand-rolled pill. The
                automations link owns the `ml-auto` that pushes this cluster right; with the link
                gated away the chip inherits it, so the header does not re-flow. */}
            <IconTooltip label={`Refresh from ${terms.name}`}>
              <Chip
                data-slot="gh-refresh"
                aria-label={`Refresh from ${terms.name}`}
                disabled={refresh.isPending}
                onClick={() => refresh.mutate()}
                icon={
                  <RefreshCwIcon
                    aria-hidden="true"
                    className={cn('size-3', refresh.isPending && 'motion-safe:animate-spin')}
                  />
                }
                className={cn('shrink-0', !automationsAvailable && 'ml-auto')}
              >
                {gh.syncedAt ? `synced ${shortAge(gh.syncedAt)} ago` : 'refresh'}
              </Chip>
            </IconTooltip>
          </div>
          <div data-slot="gh-tabs" className="mt-2.5 flex items-end gap-1">
            <TabLink to="/github" active={view === 'issues'} onClick={() => saveGithubView('issues')}>
              Issues · {countLabel(gh.issuesTotal ?? gh.issues.length)}
            </TabLink>
            <TabLink to="/github/prs" active={view === 'prs'} onClick={() => saveGithubView('prs')}>
              {capitalized(terms.changes)} · {countLabel(gh.prsTotal ?? gh.prs.length)}
            </TabLink>
          </div>
          {/* Wraps rather than squeezes: on a phone the sort control below is ~145px, and with
              a non-wrapping row the search field shrank to about a quarter of its placeholder.
              The field's `min-w` is what forces the wrap — `flex-1` alone would keep shrinking
              it to nothing instead. Nothing wraps once there is room, so desktop is unchanged. */}
          <div className="mt-2.5 flex flex-wrap items-center gap-2 pb-3">
            <div className="relative min-w-[11rem] flex-1">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-soft-foreground"
              />
              <input
                type="search"
                data-slot="gh-search"
                aria-label={`Search ${view === 'prs' && terms.name === 'GitLab' ? terms.changes : view}`}
                placeholder="Search #id, title, author…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="w-full rounded-md border border-input bg-card py-1 pr-2 pl-7 text-ui outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              />
            </div>
            <LabelFilter
              options={labelOptions}
              colors={labelColors}
              selected={labelFilter}
              onChange={setLabelFilter}
            />
            {/* One click to work the backlog from the long-waiting end instead of the newest.
                No `allowRelease`: there is no third "unordered" state to fall back to — the
                payload's incoming order is itself `newest`. */}
            <Segmented<GithubSort>
              slot="gh-sort"
              label="Sort order"
              value={sort}
              options={[
                { value: 'newest', label: 'Newest' },
                { value: 'oldest', label: 'Oldest' },
              ]}
              onChange={saveGithubSort}
              className="shrink-0"
            />
          </div>
        </header>

        <IssueFixListToolbar />

        {items.length === 0 ? (
          // Nothing in the OPEN list matched. Rather than the old flat "no match" — which was a
          // lie whenever the item existed but was closed or merged (#730) — report what the forge
          // search found, is finding, or could not do. No verdict to report (the hits below are
          // the answer) means no wrapper at all, so its padding cannot leave a gap.
          emptyState && (
            <div data-slot="gh-empty" className="px-4 py-4 text-body text-muted-foreground">
              {emptyState}
            </div>
          )
        ) : (
          <div
            // The list pane is the scroll owner, not the shell's `main`: pointed at `main` the
            // virtualizer never saw a scroll and left only the first window of rows mounted. The
            // sticky header needs no `startMargin` — it covers the rows virtua counts as on top.
            ref={(node) => {
              listScrollRef.current = node?.closest<HTMLElement>('[data-slot="gh-list"]') ?? null
            }}
            data-slot="gh-rows"
            data-virtualized="true"
            className="px-2 py-2"
          >
            {import.meta.env.MODE === 'test' ? (
              items.map((item) => (
                <div key={item.url} className="pb-0.5">
                  <GithubRow
                    item={item}
                    forgeKind={forgeKind}
                    view={view}
                    colors={labelColors}
                    active={selected?.url === item.url}
                    queued={queued.has(item.url)}
                    checks={item.kind === 'pr' ? checksMap?.[item.number] ?? item.checks : item.checks}
                    onSwipe={openSwipeLaunch}
                  />
                </div>
              ))
            ) : (
              <Virtualizer scrollRef={listScrollRef}>
                {items.map((item) => (
                  <div key={item.url} className="pb-0.5">
                    <GithubRow
                      item={item}
                      forgeKind={forgeKind}
                      view={view}
                      colors={labelColors}
                      active={selected?.url === item.url}
                      queued={queued.has(item.url)}
                      checks={item.kind === 'pr' ? checksMap?.[item.number] ?? item.checks : item.checks}
                      onSwipe={openSwipeLaunch}
                    />
                  </div>
                ))}
              </Virtualizer>
            )}
          </div>
        )}

        {list.hasNextPage && !filtering && items.length > 0 ? (
          <div
            ref={loadMoreRef}
            data-slot="gh-load-more"
            className="flex min-h-6 items-center justify-center gap-1.5 px-4 pb-3 text-label text-muted-foreground"
          >
            {list.isFetchingNextPage ? (
              <>
                <LoaderCircleIcon aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
                Loading more…
              </>
            ) : list.isFetchNextPageError ? (
              <>
                Could not load more.
                <button
                  type="button"
                  data-slot="gh-load-more-retry"
                  onClick={() => void list.fetchNextPage()}
                  className="font-medium text-violet hover:underline"
                >
                  Retry
                </button>
              </>
            ) : null}
          </div>
        ) : null}

        {/* Cross-state hits (#730) — rendered under their own heading so it is never ambiguous
            whether a row came from the open list or from a search that reached past it. */}
        {searchHits.length > 0 ? (
          <div data-slot="gh-search-hits">
            <p className="px-4 pt-2 pb-1 eyebrow text-soft-foreground">
              Found on {terms.name}{searchPayload?.truncated ? ' (first matches)' : ''}
            </p>
            <ul className="flex flex-col gap-0.5 px-2 pb-2">
              {searchHits.map((item) => (
                <GithubRow
                  key={item.url}
                  item={item}
                  forgeKind={forgeKind}
                  view={view}
                  colors={labelColors}
                  active={selected?.url === item.url}
                  queued={queued.has(item.url)}
                  checks={item.kind === 'pr' ? checksMap?.[item.number] ?? item.checks : item.checks}
                  onSwipe={openSwipeLaunch}
                />
              ))}
            </ul>
          </div>
        ) : null}

        <SwipeLaunchSheet
          item={swipeItem}
          forgeKind={forgeKind}
          open={swipeOpen}
          onOpenChange={setSwipeOpen}
          workflows={workflows.data?.workflows ?? []}
          skills={skillList}
          engine={engine}
          onQueued={markQueued}
        />
    </IssueFixListProvider>} detail={<>
        {selected ? (
          <GithubDetail
            item={selected}
            forgeKind={forgeKind}
            listPath={listPath}
            colors={labelColors}
            changes={changes}
            checks={selected.kind === 'pr' ? checksMap?.[selected.number] ?? selected.checks : selected.checks}
            retainMergeSelection={retainMergeSelection}
          >
            <HandToAgent
              key={`${selected.url}:${forgeKind ?? ''}`}
              item={selected}
              forgeKind={forgeKind}
              workflows={workflows.data?.workflows ?? []}
              skills={skillList}
              workflow={workflow}
              onWorkflowChange={setWorkflow}
              selectedSkills={selectedSkills}
              onSkillsChange={setSelectedSkills}
              engine={engine}
              onEngineChange={setEngine}
              queuedRunId={queued.get(selected.url) ?? null}
              onQueued={markQueued}
            />
          </GithubDetail>
        ) : (
          <CenteredState
            icon={view === 'issues' ? <CircleDotIcon /> : <GitPullRequestIcon />}
            tone="neutral"
            heading="h2"
            title={number === null ? 'Nothing selected' : 'Not found'}
            subtitle={
              number === null
                ? `No open ${itemsWord} to show.`
                : // Since #730 a closed or merged item IS reachable — type its number into the
                  // search box and the tab asks GitHub directly — so the honest advice is to
                  // search, not the old "it may be closed" shrug.
                  `${view === 'issues' ? terms.issueRef : terms.changeRef}${number} is not among the open ${itemsWord}. Search for ${number} above to look it up on ${terms.name}, closed and merged included.`
            }
          />
        )}
    </>} />
  )
}

/** Counts are exact when supplied by the server; this fallback keeps older payloads readable. */
function countLabel(count: number): string {
  return String(count)
}

interface GithubRowProps {
  item: GithubItem
  forgeKind: ForgeKind | null | undefined
  view: GithubView
  colors: Record<string, string>
  active: boolean
  queued: boolean
  /** Resolved checks glyph — the lazily-hydrated value overrides the list's `null` (#664). */
  checks?: GithubItem['checks']
  /** Touch swipe-left opens the run launcher for this row. Must be referentially stable. */
  onSwipe?: (item: GithubItem) => void
}

/**
 * Memoized, but not virtualized: a row's height depends on whether it carries labels and how many
 * lines they wrap to, so there is no fixed row height to window by. `colors` is rebuilt every
 * render of the page, so only the entries for this row's own labels are compared.
 */
const GithubRow = memo(function GithubRow({
  item,
  forgeKind,
  view,
  colors,
  active,
  queued,
  checks,
  onSwipe,
}: GithubRowProps) {
  const Icon = item.kind === 'issue' ? CircleDotIcon : GitPullRequestIcon
  const queryClient = useQueryClient()
  const issueFix = useIssueFixContext()
  const swipe = useRowSwipe(() => onSwipe?.(item))

  // Warm the thread on hover/focus (#664) so opening the row is usually instant — best-effort,
  // deduped by React Query, and it re-uses the mounted detail's exact query key/staleTime.
  const prefetchThread = () => {
    void queryClient.prefetchQuery({
      queryKey: queryKeys.githubComments(item.kind, item.number),
      queryFn: ({ signal }) => getGithubComments(item.kind, item.number, {}, { signal }),
      staleTime: 60_000,
    })
  }

  // Drag an issue/PR row into the composer — it prefills the same prompt "Run agent on this
  // issue" uses (legacy parity); a textarea accepts the text/plain payload natively.
  const onDragStart = (event: DragEvent) => {
    try {
      event.dataTransfer.setData('text/plain', githubTaskPrompt(item, [], forgeKind))
      event.dataTransfer.effectAllowed = 'copy'
    } catch {
      // older engines — the drag just won't carry the prompt
    }
  }

  return (
    // Clip only mid-swipe: an always-clipped <li> would cut off the link's default focus ring.
    <li className={cn('relative rounded-md', swipe.offset !== 0 && 'overflow-hidden')}>
      {onSwipe ? <SwipeReveal offset={swipe.offset} /> : null}
      {issueFix ? <IssueFixRowControls item={item} actions={issueFix.actions} queued={queued} /> : null}
      <Link
        to={`${view === 'issues' ? '/github/issues' : '/github/prs'}/${item.number}`}
        draggable
        onDragStart={onDragStart}
        {...(onSwipe ? swipe.handlers : {})}
        style={swipe.offset ? { transform: `translateX(${swipe.offset}px)` } : undefined}
        onMouseEnter={prefetchThread}
        onFocus={prefetchThread}
        data-slot="gh-row"
        data-number={item.number}
        aria-current={active ? 'page' : undefined}
        // The drag-to-composer gesture has no other sign; the native title is its only hint.
        title="Drag into the composer to prefill a task"
        className={cn(
          'relative flex touch-pan-y flex-col gap-1 rounded-md bg-background px-2.5 py-2 transition-colors hover:bg-muted',
          active && 'bg-muted',
          issueFix && 'pr-20',
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          {/* The shape says issue or PR; a hue would borrow green from "done" for nothing. */}
          <Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className={cn('min-w-0 truncate text-ui font-medium', active && 'font-semibold')}>
            {item.title}
          </span>
        </span>
        <span className="flex items-center gap-2 pl-[22px] font-mono text-micro text-muted-foreground">
          <span>{itemRef(item, forgeKind)}</span>
          <span className="min-w-0 truncate">{item.author}</span>
          <span>{shortAge(item.createdAt)}</span>
          <CommentCount count={item.comments} />
          {checks ? <ChecksGlyph checks={checks} /> : null}
          {queued ? (
            <span data-slot="gh-queued-flag" className="font-sans font-medium text-violet">
              ↗ run queued
            </span>
          ) : null}
        </span>
        {item.labels.length > 0 ? (
          <span className="flex flex-wrap gap-1 pl-[22px]">
            {item.labels.map((label) => (
              <LabelChip key={label} label={label} color={colors[label]} />
            ))}
          </span>
        ) : null}
      </Link>
      <IssueOwnership item={item} />
    </li>
  )
}, sameGithubRow)

function sameGithubRow(previous: GithubRowProps, next: GithubRowProps): boolean {
  return (
    previous.item === next.item &&
    previous.forgeKind === next.forgeKind &&
    previous.view === next.view &&
    previous.active === next.active &&
    previous.queued === next.queued &&
    previous.checks === next.checks &&
    previous.onSwipe === next.onSwipe &&
    next.item.labels.every((label) => previous.colors[label] === next.colors[label])
  )
}

/** The label narrow: a searchable multi-select of the labels present in the current list. Selected
 *  labels AND together (GitHub semantics), handled by `filterGithubItems`. */
function LabelFilter({
  options,
  colors,
  selected,
  onChange,
}: {
  options: readonly string[]
  colors: Record<string, string>
  selected: readonly string[]
  onChange: (labels: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const toggle = (label: string) =>
    onChange(selected.includes(label) ? selected.filter((l) => l !== label) : [...selected, label])
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Chip
          data-slot="gh-label-filter"
          disabled={options.length === 0}
          active={selected.length > 0}
          chevron
          icon={<TagIcon aria-hidden="true" className="size-3" />}
          className="shrink-0"
        >
          {selected.length > 0 ? `Labels · ${selected.length}` : 'Labels'}
        </Chip>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="w-60 p-0">
        <Command>
          <CommandInput placeholder="Filter labels…" />
          <CommandList className="max-h-[min(16rem,calc(var(--radix-popover-content-available-height)-3rem))]">
            <CommandEmpty>No labels.</CommandEmpty>
            {selected.length > 0 ? (
              <CommandItem value="__clear__" onSelect={() => onChange([])} className="text-soft-foreground">
                Clear {selected.length} filter{selected.length > 1 ? 's' : ''}
              </CommandItem>
            ) : null}
            {options.map((label) => {
              const on = selected.includes(label)
              return (
                <CommandItem key={label} value={label} onSelect={() => toggle(label)}>
                  <span
                    aria-hidden="true"
                    className="size-2.5 shrink-0 rounded-full border"
                    style={labelChipStyle(colors[label])}
                  />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {on ? <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-violet" /> : null}
                </CommandItem>
              )
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** A single label pill, tinted with its GitHub color (or neutral when unknown). */
function LabelChip({ label, color }: { label: string; color: string | undefined }) {
  return (
    <span
      data-slot="gh-label"
      data-label={label}
      style={labelChipStyle(color)}
      className="rounded-full border px-1.5 py-px text-micro font-medium"
    >
      {label}
    </span>
  )
}

function GithubDetail({
  item,
  forgeKind,
  listPath,
  colors,
  children,
  changes,
  checks,
  retainMergeSelection,
}: {
  item: GithubItem
  forgeKind: ForgeKind | null | undefined
  listPath: string
  colors: Record<string, string>
  children: ReactNode
  changes: boolean
  retainMergeSelection: (item: GithubItem) => void
  /** Resolved checks glyph — the lazily-hydrated value overrides the list's `null` (#664). */
  checks?: GithubItem['checks']
}) {
  const terms = itemTerms(item, forgeKind)
  const onGithub = terms.name === 'GitHub'
  const kindWord = item.kind === 'pr' ? terms.change : 'issue'
  const detailQuery = useGithubComments(item.kind, item.number)
  const detailBody = detailQuery.data?.detail?.body ?? item.body
  const detailAdditions = detailQuery.data?.detail?.additions ?? item.additions
  const detailDeletions = detailQuery.data?.detail?.deletions ?? item.deletions
  const hasDiffStat = item.kind === 'pr' && Boolean(detailAdditions || detailDeletions)
  return (
    <article data-slot="gh-detail-inner" className="min-w-0 px-4 py-4 md:px-7 md:py-5">
      <Link
        to={listPath}
        data-slot="gh-back"
        className="mb-3 inline-flex items-center gap-1.5 text-label font-medium text-muted-foreground hover:text-foreground md:hidden"
      >
        <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
        Back to the list
      </Link>

      <p data-slot="gh-meta" className="flex flex-wrap items-center gap-x-1.5 font-mono text-micro text-soft-foreground">
        <span>{itemRef(item, forgeKind)}</span>·<span>{kindWord}</span>·<span>opened by {item.author}</span>·
        <span>{shortAge(item.createdAt)} ago</span>
        {item.comments ? (
          <>
            ·<CommentCount count={item.comments} />
          </>
        ) : null}
        {hasDiffStat ? (
          <>
            ·
            <span data-slot="gh-diffstat">
              <span className="text-success">+{detailAdditions ?? 0}</span>{' '}
              <span className="text-danger">−{detailDeletions ?? 0}</span>
            </span>
          </>
        ) : null}
        ·
        {/* href protocol guard (#431): link only for http(s) URLs. */}
        {isHttpUrl(item.url) ? (
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            data-slot="gh-open-link"
            className="inline-flex items-center gap-0.5 text-muted-foreground hover:text-foreground hover:underline"
          >
            open on {terms.name}
            <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
          </a>
        ) : (
          <span data-slot="gh-open-link" className="text-muted-foreground">
            open on {terms.name}
          </span>
        )}
      </p>

      <h2 className="mt-2 text-xl leading-snug font-semibold">{item.title}</h2>

      {item.kind === 'pr' ? (
        <nav aria-label={`${capitalized(terms.change)} detail`} className="mt-4 flex border-b border-border">
          <TabLink to={`/github/prs/${item.number}`} active={!changes}>Conversation</TabLink>
          <TabLink to={`/github/prs/${item.number}/changes`} active={changes}>Changes</TabLink>
        </nav>
      ) : null}

      {item.labels.length > 0 || checks ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {item.labels.map((label) => (
            <LabelChip key={label} label={label} color={colors[label]} />
          ))}
          {checks ? <ChecksBadge checks={checks} url={item.url} /> : null}
        </div>
      ) : null}

      {changes && item.kind === 'pr' ? <GithubPrChanges item={item} forgeKind={forgeKind} /> : <>
      <div data-slot="gh-body" className="mt-5 text-sm">
        {detailBody ? (
          <Markdown>{detailBody}</Markdown>
        ) : (
          <p className="text-soft-foreground">(no description)</p>
        )}
      </div>

      <GithubThread item={item} forgeKind={forgeKind} colors={colors} />

      {item.kind === 'pr' && onGithub ? <PrImpactControl number={item.number} /> : null}

      {item.kind === 'pr' && onGithub ? <GithubMergeBox key={`merge:${item.url}`} item={item} retainSelection={retainMergeSelection} /> : null}

      {children}
      </>}

      {/* Outside the ternary: a PR's task history stays reachable from Changes too (#1048). */}
      <GithubRelatedTasks item={item} />
    </article>
  )
}

const mergeLabels: Record<GithubMergeMethod, string> = {
  squash: 'Squash and merge',
  merge: 'Create a merge commit',
  rebase: 'Rebase and merge',
}

type MergeRequirementState = 'passing' | 'failing' | 'pending' | 'unknown'

function MergeRequirementIcon({ state }: { state: MergeRequirementState }) {
  const iconClass = 'size-4 shrink-0'
  if (state === 'passing') return <CircleCheckIcon aria-hidden="true" data-slot="gh-merge-status-passing" className={cn(iconClass, 'text-success')} />
  if (state === 'failing') return <CircleXIcon aria-hidden="true" data-slot="gh-merge-status-failing" className={cn(iconClass, 'text-danger')} />
  if (state === 'pending') return <LoaderCircleIcon aria-hidden="true" data-slot="gh-merge-status-pending" className={cn(iconClass, 'animate-spin text-warning')} />
  return <CircleIcon aria-hidden="true" data-slot="gh-merge-status-unknown" className={cn(iconClass, 'text-soft-foreground')} />
}

/** Assess Impact for this PR (spec 2026-10-22-html-artifacts-and-impact § GitHub tab → PR detail). */
function PrImpactControl({ number }: { number: number }) {
  const forge = useHealth().data?.forge
  const unavailable =
    forge === null ? 'Assess impact needs a GitHub remote — none was detected.'
    : forge?.available === false ? `Assess impact needs GitHub: ${forge.reason ?? 'it is unreachable'}.`
    : undefined
  return (
    <section data-slot="gh-impact" aria-label="Change impact" className="mt-6 rounded-lg border border-border bg-card p-3">
      <ImpactControl subject={{ kind: 'pr', number }} unavailable={unavailable} />
    </section>
  )
}

export function GithubMergeBox({ item, retainSelection }: { item: GithubItem; retainSelection: (item: GithubItem) => void }) {
  const { number } = item
  const queryClient = useQueryClient()
  const mergeKey = queryKeys.githubMergeState(number)
  const [queueWatchUntil, setQueueWatchUntil] = useState(0)
  const readMergeState = async (refresh: boolean, signal?: AbortSignal) => {
    const result = await getGithubPrMergeState(number, { refresh }, { signal })
    const last = queryClient.getQueryData<typeof result>(mergeKey)
    if (!result.available && last?.available && last.mergeState.eligibility === 'queued') {
      throw new Error(result.reason)
    }
    return result
  }
  const mergeState = useQuery({
    queryKey: mergeKey,
    queryFn: ({ signal }) => readMergeState(false, signal),
    refetchInterval: () => Date.now() + MERGE_QUEUE_POLL_MS <= queueWatchUntil ? MERGE_QUEUE_POLL_MS : false,
    refetchOnWindowFocus: (query) => query.state.data?.available && query.state.data.mergeState.eligibility === 'queued'
      ? 'always' : false,
    retry: false,
  })
  const state = mergeState.data?.available ? mergeState.data.mergeState : null
  const startQueueWatch = useCallback(() => {
    retainSelection(item)
    setQueueWatchUntil(Date.now() + MERGE_QUEUE_WATCH_MS)
  }, [item, retainSelection])
  const refreshPrQueries = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.githubPages(LIST_LIMIT) })
    void queryClient.invalidateQueries({ queryKey: queryKeys.githubComments('pr', number) })
  }, [queryClient, number])
  useEffect(() => {
    if (state?.eligibility === 'queued' && !queueWatchUntil) {
      startQueueWatch()
    } else if (state && state.eligibility !== 'queued' && queueWatchUntil) {
      setQueueWatchUntil(0)
      refreshPrQueries()
    }
  }, [state, queueWatchUntil, startQueueWatch, refreshPrQueries])

  const [method, setMethod] = useState<GithubMergeMethod | null>(null)
  const refreshMergeState = useMutation({
    mutationFn: () => readMergeState(true),
    onSuccess: (data) => queryClient.setQueryData(mergeKey, data),
    onError: (error) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }),
  })
  const selectedMethod = method && state?.methods.includes(method)
    ? method
    : state?.defaultMethod ?? state?.methods[0] ?? null
  const merge = useMutation({
    mutationFn: () => {
      if (!state || !selectedMethod) throw new Error('No merge method is available.')
      return mergeGithubPr(number, {
        method: selectedMethod,
        expectedHeadSha: state.headSha,
        url: state.url,
      })
    },
    onSuccess: async (result) => {
      if (result.outcome === 'queued') {
        toast(`Pull request #${number} is in GitHub’s merge queue`)
        await queryClient.cancelQueries({ queryKey: mergeKey })
        if (state) queryClient.setQueryData(mergeKey, {
          available: true, mergeState: { ...state, eligibility: 'queued', canMerge: false, blockers: [] },
        })
        startQueueWatch()
        void queryClient.invalidateQueries({ queryKey: mergeKey })
        return
      }
      toast(`Pull request #${number} ${result.outcome === 'already-merged' ? 'was already merged' : 'merged'}`)
      void queryClient.invalidateQueries({ queryKey: mergeKey })
      refreshPrQueries()
    },
    onError: (error) => {
      toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
      void queryClient.invalidateQueries({ queryKey: mergeKey })
    },
  })

  if (mergeState.isPending) {
    return <Skeleton data-slot="gh-merge-loading" className="mt-6 h-32 w-full" />
  }
  if (!state) {
    return (
      <section data-slot="gh-merge-unavailable" className="mt-6 rounded-lg border border-border bg-card p-4 text-sm">
        <p className="font-medium">Merge status unavailable</p>
        <p className="mt-1 text-label text-muted-foreground">
          {mergeState.data?.available === false ? mergeState.data.reason : 'GitHub could not load merge requirements.'}
        </p>
      </section>
    )
  }

  const queued = state.eligibility === 'queued'
  const title =
    state.state === 'merged' ? 'Merged'
      : state.state === 'closed' ? 'Closed'
        : queued ? 'Queued to merge'
          : state.isDraft ? 'Draft'
            : state.mergeable === 'conflicting' ? 'Conflicts must be resolved'
              : state.canMerge ? 'Ready to merge'
                : 'Merge blocked'
  const reviewState: MergeRequirementState =
    state.reviewDecision === 'approved' || state.reviewDecision === 'not-required' ? 'passing'
      : state.reviewDecision === 'unknown' ? 'unknown'
        : 'failing'
  const conflictState: MergeRequirementState =
    state.mergeable === 'mergeable' ? 'passing'
      : state.mergeable === 'conflicting' ? 'failing'
        : 'unknown'
  const mergeEnabled = Boolean(selectedMethod && state.canMerge)

  return (
    <section data-slot="gh-merge-box" aria-live="polite" className="mt-6 rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        {queued ? (
          <GitPullRequestIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        ) : state.canMerge ? (
          <CheckIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />
        ) : (
          <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{title}</h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={refreshMergeState.isPending}
              onClick={() => refreshMergeState.mutate()}
            >
              <RefreshCwIcon aria-hidden="true" className={cn('size-3.5', refreshMergeState.isPending && 'animate-spin')} />
              Refresh
            </Button>
          </div>
          <p className="mt-1 font-mono text-meta text-soft-foreground">
            {state.headRef} ({state.headSha.slice(0, 7)}) → {state.baseRef}
          </p>
          {queued && mergeState.isRefetchError ? (
            <p className="mt-2 text-label text-muted-foreground">Couldn’t refresh the queue status. Showing the last known state.</p>
          ) : null}
          <ul className="mt-3 space-y-2 text-xs">
            <li className="flex items-center gap-2">
              <MergeRequirementIcon state={reviewState} />
              <span>Reviews: {state.reviewDecision.replaceAll('-', ' ')}</span>
            </li>
            <li className="flex items-center gap-2">
              <MergeRequirementIcon state={conflictState} />
              <span>Conflicts: {state.mergeable === 'conflicting' ? 'present' : state.mergeable === 'mergeable' ? 'none' : 'unknown'}</span>
            </li>
            {state.checks.length === 0 && state.checksTier !== 'none' ? <li>No checks configured</li> : state.checks.map((check) => (
              <li key={check.name} className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2">
                  <MergeRequirementIcon state={check.state} />
                  <span>{check.name} · {check.state}{check.required === true ? ' · required' : check.required === null ? ' · requiredness unknown' : ''}</span>
                </span>
                {check.url && isHttpUrl(check.url) ? <a href={check.url} target="_blank" rel="noopener noreferrer" className="text-muted-foreground underline">details</a> : null}
              </li>
            ))}
            {/* What the token could NOT read (#969). A fine-grained PAT cannot expand
                `statusCheckRollup` into CheckRun contexts — there is no permission to grant — so
                the panel says which tier it is showing instead of passing a degraded read off as
                the whole truth, or (tier `none`) an empty list off as "no CI". */}
            {state.checksTier === 'aggregate' || state.checksTier === 'none' ? (
              <li data-slot="gh-merge-checks-degraded" className="flex items-start gap-2">
                <MergeRequirementIcon state="unknown" />
                <span className="min-w-0">
                  {state.checksTier === 'aggregate'
                    ? 'Only the rolled-up check state is readable here — per-check detail is not.'
                    : 'This token cannot read the checks on this pull request.'}
                  {state.checksReason ? <span className="mt-0.5 block break-words text-soft-foreground">{state.checksReason}</span> : null}
                </span>
              </li>
            ) : null}
            {/* The row above already said `checks-unknown`, with the reason — don't say it twice. */}
            {state.blockers
              .filter((blocker) => !(blocker.code === 'checks-unknown' && state.checksTier === 'none'))
              .map((blocker) => <li key={blocker.code} className="text-soft-foreground">{blocker.message}</li>)}
          </ul>
          {state.state === 'open' && !queued && state.methods.length > 0 ? (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              {/* The cockpit select (native `<select>` is retired); same h-9 as the button beside it. */}
              <Select value={selectedMethod ?? undefined} onValueChange={(next) => setMethod(next as GithubMergeMethod)}>
                <SelectTrigger aria-label="Merge method" data-slot="gh-merge-method" className="w-full min-w-0 sm:flex-1">
                  <SelectValue placeholder="Merge method" />
                </SelectTrigger>
                <SelectContent>
                  {state.methods.map((candidate) => (
                    <SelectItem key={candidate} value={candidate}>{mergeLabels[candidate]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button disabled={!mergeEnabled || merge.isPending} onClick={() => merge.mutate()}>
                {merge.isPending ? 'Merging…' : selectedMethod ? mergeLabels[selectedMethod] : 'Merge'}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      {merge.error ? <p role="status" className="mt-2 text-sm text-muted-foreground">{merge.error.message}</p> : null}
    </section>
  )
}

function GithubPrChanges({ item, forgeKind }: { item: GithubItem; forgeKind: ForgeKind | null | undefined }) {
  const terms = itemTerms(item, forgeKind)
  const queryClient = useQueryClient()
  const query = useGithubPrChanges(item.number)
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const data = query.data
  const files = data?.available
    ? data.files.filter((file) => file.path.toLowerCase().includes(filter.toLowerCase()))
    : []
  const current = files.findIndex((file) => file.path === selected)
  useEffect(() => {
    if (files.length > 0 && !files.some((file) => file.path === selected)) setSelected(files[0]!.path)
  }, [data?.available ? data.headSha : '', filter])
  const refresh = async () => {
    const oldHead = data?.available ? data.headSha : null
    const next = await getGithubPrChanges(item.number, { refresh: true })
    queryClient.setQueryData(['github', 'pr-changes', item.number], next)
    if (next.available && oldHead && oldHead !== next.headSha) {
      setSelected(next.files[0]?.path ?? null)
      toast('The reviewed revision changed.')
    }
  }
  if (query.isPending) return <p aria-live="polite" className="mt-6 text-sm text-muted-foreground">Loading changed files…</p>
  if (query.isError || !data) return <p className="mt-6 text-sm text-danger">Changed files could not be loaded.</p>
  if (!data.available) return <p className="mt-6 text-sm text-muted-foreground">{data.reason}</p>
  const diffFiles: DiffFileChange[] = files.map((file) => ({
    path: file.path,
    ...(file.previousPath ? { oldPath: file.previousPath } : {}),
    status: file.status === 'removed' ? 'deleted' : file.status === 'changed' ? 'modified' : file.status,
    adds: file.additions,
    dels: file.deletions,
    binary: file.patchUnavailableReason === 'binary',
    patch: file.patch ?? '',
  }))
  const fallback = isHttpUrl(item.url) ? `${item.url}/${terms.name === 'GitLab' ? 'diffs' : 'files'}` : null
  const active = files.find((file) => file.path === selected)
  return (
    <section data-slot="gh-pr-changes" className="mt-5 min-w-0">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <strong>{data.files.length} changed files</strong>
        <span className="text-success">+{data.additions}</span>
        <span className="text-danger">−{data.deletions}</span>
        <IconTooltip label={data.headSha}>
          <span className="font-mono text-muted-foreground">head {data.headSha.slice(0, 8)}</span>
        </IconTooltip>
        <Button type="button" variant="outline" size="sm" className="ml-auto min-h-11" onClick={() => void refresh()}>Refresh</Button>
      </div>
      {data.truncated ? <p role="status" className="mt-3 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">{data.reason ?? 'This response is incomplete.'} {fallback ? <a href={fallback} target="_blank" rel="noopener noreferrer" className="underline">Open all files on {terms.name}</a> : null}</p> : null}
      <div className="mt-4 grid min-w-0 gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="min-w-0">
          <input aria-label="Filter changed files" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter files…" className="min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm" />
          {/* Below `lg` the file list folds into a searchable picker — a PR can touch a hundred
              files, past what a plain select scans (Command popover, not a native `<select>`). */}
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                data-slot="gh-file-picker"
                aria-label="Select changed file"
                className="mt-2 min-h-11 w-full justify-between font-normal lg:hidden"
              >
                <span className="min-w-0 truncate font-mono text-ui">{selected ?? 'Choose a file'}</span>
                <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
              <Command>
                <CommandInput placeholder="Find a file…" />
                <CommandList className="max-h-[min(16rem,calc(var(--radix-popover-content-available-height)-3rem))]">
                  <CommandEmpty>No files.</CommandEmpty>
                  {files.map((file) => (
                    <CommandItem
                      key={file.path}
                      value={file.path}
                      onSelect={() => {
                        setSelected(file.path)
                        setPickerOpen(false)
                      }}
                      className="font-mono text-ui"
                    >
                      <span className="min-w-0 flex-1 truncate">{file.path}</span>
                      {selected === file.path ? <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-violet" /> : null}
                    </CommandItem>
                  ))}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
          <ul className="mt-2 hidden max-h-[60vh] overflow-auto lg:block">
            {files.map((file) => <li key={file.path}><button type="button" onClick={() => setSelected(file.path)} className={cn('min-h-11 w-full truncate rounded px-2 text-left font-mono text-ui', selected === file.path && 'bg-muted font-medium')} title={file.path}>{file.status}
 · {file.path} <span className="text-success">+{file.additions}</span> <span className="text-danger">−{file.deletions}</span></button></li>)}
          </ul>
        </aside>
        <div className="min-w-0">
          <div className="mb-2 flex justify-end gap-1">
            <Button aria-label="Previous file" variant="outline" size="icon" className="min-h-11 min-w-11" disabled={current <= 0} onClick={() => setSelected(files[current - 1]?.path ?? null)}><ChevronLeftIcon /></Button>
            <Button aria-label="Next file" variant="outline" size="icon" className="min-h-11 min-w-11" disabled={current < 0 || current >= files.length - 1} onClick={() => setSelected(files[current + 1]?.path ?? null)}><ChevronRightIcon /></Button>
          </div>
          {files.length === 0 ? <p className="text-sm text-muted-foreground">No changed files match this filter.</p> : <>
            <Diff files={diffFiles.filter((file) => file.path === selected)} wrap className="min-w-0" />
            {active && !active.patch ? <p className="rounded-b border border-border p-3 text-xs text-muted-foreground">Patch unavailable: {active.patchUnavailableReason ?? 'not-provided'}.</p> : null}
          </>}
        </div>
      </div>
    </section>
  )
}

/** The conversation thread (#499): comments (+ PR review summaries) rendered under the body, each
 *  body through the shared `Markdown` component so images and code fences render exactly as the
 *  issue body does. Lazy — only fetched while this detail view is mounted. Everything degrades:
 *  loading → skeleton, unreachable → one-line reason + "open on GitHub", empty → nothing (the
 *  count badge already said there were none). */
function GithubThread({ item, forgeKind, colors }: { item: GithubItem; forgeKind: ForgeKind | null | undefined; colors: Record<string, string> }) {
  const thread = useGithubComments(item.kind, item.number)
  const data = thread.data

  // Interleave client-side (#525): the server returns comments and events as two independently
  // capped arrays and deliberately does NOT merge them — ordering is presentation, and a
  // server-side merge would either reshape the §2-protected response or force a combined cap.
  const entries = useMemo(() => {
    const merged: ThreadRow[] = [
      ...(data?.comments ?? []).map((comment) => ({ row: 'comment' as const, comment })),
      ...(data?.events ?? []).map((event) => ({ row: 'event' as const, event })),
    ]
    // Compare parsed instants, not the raw strings. Both streams are UTC, but at DIFFERENT
    // precisions: events go through `toISOString()` (always milliseconds, `…00.000Z`) while
    // comments keep GitHub's second-precision `…00Z`. A string compare puts `.` (46) before `Z`
    // (90), so an event would always sort above a comment made in the same second — not a
    // tie-break, a systematic bias. Array.prototype.sort is stable, so equal instants keep
    // insertion order (comments first, matching pre-#525 behavior).
    //
    // `normalizeReviews` emits `createdAt: ''` for a review with no `submitted_at` (a pending
    // one), and `Date.parse('')` is NaN. An NaN comparator result coerces to +0, which makes the
    // sort inconsistent rather than crashing — so those rows are pinned to the top explicitly
    // instead of landing wherever the engine happens to leave them.
    const key = (entry: ThreadRow): number => {
      const parsed = Date.parse(at(entry))
      return Number.isNaN(parsed) ? -Infinity : parsed
    }
    return merged.sort((a, b) => key(a) - key(b))
  }, [data?.comments, data?.events])

  if (thread.isPending) {
    return (
      <section data-slot="gh-thread-loading" className="mt-6 border-t border-border pt-5">
        <Skeleton className="mb-3 h-3 w-24" />
        <div className="flex flex-col gap-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      </section>
    )
  }

  if (!data || !data.available) {
    const reason = data?.reason ?? (thread.error instanceof Error ? thread.error.message : 'could not load comments')
    return (
      <section data-slot="gh-thread-error" className="mt-6 border-t border-border pt-5 text-label text-muted-foreground">
        <span>Couldn’t load comments — {reason}. </span>
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-0.5 text-muted-foreground hover:text-foreground hover:underline"
        >
          open on {itemTerms(item, forgeKind).name}
          <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
        </a>
      </section>
    )
  }

  // An empty thread renders nothing: the count badge already communicated "no discussion", and an
  // empty "Activity" section would be noise on the many quiet issues/PRs. Counts BOTH streams
  // (#525) — keyed on comments alone this would hide the whole feature on its motivating case, a
  // merged PR with commits, labels and a merge event but no conversation.
  if (entries.length === 0) return null

  return (
    <section data-slot="gh-thread" className="mt-6 border-t border-border pt-5">
      <h3
        data-slot="gh-thread-header"
        className="mb-4 eyebrow text-soft-foreground"
      >
        {/* "Activity", not "Comments": heading a twenty-row list `Comments · 2` would be
            incoherent once events render. The comment count stays as a secondary. This is a
            different surface from the row badge, which still counts comments only. */}
        Activity · {data.comments.length} comment{data.comments.length === 1 ? '' : 's'}
      </h3>
      <ul className="flex flex-col gap-5">
        {groupCommitRuns(entries).map((grouped) =>
          grouped.group === 'commits' ? (
            <CommitGroup key={grouped.commits[0]!.id} commits={grouped.commits} forgeKind={forgeKind} colors={colors} />
          ) : grouped.entry.row === 'comment' ? (
            <ThreadEntry
              key={`${grouped.entry.comment.kind}-${grouped.entry.comment.id}`}
              comment={grouped.entry.comment}
              forgeKind={forgeKind}
            />
          ) : (
            <EventRow key={grouped.entry.event.id} event={grouped.entry.event} forgeKind={forgeKind} colors={colors} />
          ),
        )}
      </ul>
      {data.truncated ? (
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          data-slot="gh-thread-truncated"
          className="mt-4 inline-flex items-center gap-0.5 text-label text-muted-foreground hover:text-foreground hover:underline"
        >
          thread truncated — open on {itemTerms(item, forgeKind).name}
          <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
        </a>
      ) : null}
    </section>
  )
}

/** One row in the interleaved thread (#525) — a conversation comment/review, or a timeline event.
 *  A discriminated union rather than a widened `GithubComment['kind']`, so each branch keeps its
 *  own narrowing. */
export type ThreadRow =
  | { row: 'comment'; comment: GithubComment }
  | { row: 'event'; event: GithubTimelineEvent }

/** Sort key for either row shape. */
const at = (entry: ThreadRow): string =>
  entry.row === 'comment' ? entry.comment.createdAt : entry.event.createdAt

/** A rendered row after commit-run grouping: either a single row, or a run of consecutive commits
 *  by one author that collapses behind an expander. */
export type GroupedRow =
  | { group: 'single'; entry: ThreadRow }
  | { group: 'commits'; commits: GithubTimelineEvent[] }

/**
 * Collapse runs of consecutive `committed` events by the same author (#525), the way github.com
 * does — otherwise a 40-commit PR buries the discussion.
 *
 * Entirely client-side and purely presentational: the wire stays a flat list where every commit
 * keeps its own message and CI glyph, so nothing is lost to a collapse and the heuristic can
 * change without a §2 conversation.
 *
 * A run ends at an author change or at any non-commit row. A run of one is not a group — a lone
 * commit should render as a plain row, not a "1 commit" expander. Exported for unit tests.
 */
export function groupCommitRuns(entries: ThreadRow[]): GroupedRow[] {
  const out: GroupedRow[] = []
  let run: GithubTimelineEvent[] = []

  const flush = () => {
    if (run.length === 0) return
    // A single commit is not a group.
    if (run.length === 1) out.push({ group: 'single', entry: { row: 'event', event: run[0]! } })
    else out.push({ group: 'commits', commits: run })
    run = []
  }

  for (const entry of entries) {
    const isCommit = entry.row === 'event' && entry.event.kind === 'committed'
    if (isCommit && entry.row === 'event') {
      const prev = run[run.length - 1]
      if (prev && prev.actor !== entry.event.actor) flush() // author change ends the run
      run.push(entry.event)
      continue
    }
    flush() // any non-commit row interrupts the run
    out.push({ group: 'single', entry })
  }
  flush()
  return out
}

/** A collapsed run of consecutive commits — `{actor} added {n} commits`, expanding to the
 *  individual rows, each of which keeps its own message and CI glyph. */
function CommitGroup({ commits, forgeKind, colors }: { commits: GithubTimelineEvent[]; forgeKind: ForgeKind | null | undefined; colors: Record<string, string> }) {
  const [open, setOpen] = useState(false)
  const actor = commits[0]?.actor ?? '?'

  if (open) {
    return (
      <>
        <li data-slot="gh-commit-group" data-open="true" className="min-w-0">
          <button
            type="button"
            aria-expanded={true}
            onClick={() => setOpen(false)}
            className="flex items-center gap-1.5 font-mono text-meta text-soft-foreground hover:text-foreground"
          >
            <span aria-hidden="true">{EVENT_GLYPH.committed}</span>
            <span className="font-sans font-medium text-foreground">{actor}</span>
            <span>added {commits.length} commits</span>
          </button>
        </li>
        {commits.map((commit) => (
          <EventRow key={commit.id} event={commit} forgeKind={forgeKind} colors={colors} />
        ))}
      </>
    )
  }

  return (
    <li data-slot="gh-commit-group" data-open="false" className="min-w-0">
      <button
        type="button"
        aria-expanded={false}
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 font-mono text-meta text-soft-foreground hover:text-foreground"
      >
        <span aria-hidden="true">{EVENT_GLYPH.committed}</span>
        <span className="font-sans font-medium text-foreground">{actor}</span>
        <span>added {commits.length} commits</span>
        <span className="shrink-0">{shortAge(commits[commits.length - 1]!.createdAt)}</span>
      </button>
    </li>
  )
}

/** Per-kind glyph. Deliberately text glyphs rather than icon components: `EventRow` is a single
 *  muted line and an icon set would pull it visually level with the comment cards it sits
 *  between. */
const EVENT_GLYPH: Record<GithubTimelineEventKind, string> = {
  committed: '⚙',
  labeled: '◆',
  unlabeled: '◇',
  assigned: '◍',
  unassigned: '◌',
  merged: '⑃',
  closed: '⊘',
  reopened: '⊙',
  head_ref_force_pushed: '↻',
  'cross-referenced': '↗',
  renamed: '✎',
}

/**
 * One timeline event — deliberately NOT a `ThreadEntry`: single line, muted, no card, no avatar
 * block, so events read as connective tissue between comments rather than competing with them.
 * Mirrors github.com's density.
 */
function EventRow({ event, forgeKind, colors }: { event: GithubTimelineEvent; forgeKind: ForgeKind | null | undefined; colors: Record<string, string> }) {
  return (
    <li
      data-slot="gh-event-row"
      data-kind={event.kind}
      className={cn(
        'flex min-w-0 items-center gap-1.5 font-mono text-meta text-soft-foreground',
        event.kind === 'merged' && 'text-accent-foreground',
      )}
    >
      <span aria-hidden="true" className="shrink-0">
        {EVENT_GLYPH[event.kind]}
      </span>
      <span className="font-sans font-medium text-foreground">{event.actor}</span>
      <EventPhrase event={event} colors={colors} />
      <span className="shrink-0">{shortAge(event.createdAt)}</span>
      {event.url ? (
        <a
          href={event.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`open ${event.kind} on ${itemTerms({ url: event.url }, forgeKind).name}`}
          className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
        >
          <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
        </a>
      ) : null}
    </li>
  )
}

/** The kind-specific middle of an event row. Split out so `EventRow` stays a layout shell and
 *  each phrase can be asserted on its own in tests. */
function EventPhrase({ event, colors }: { event: GithubTimelineEvent; colors: Record<string, string> }) {
  switch (event.kind) {
    case 'committed':
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0">committed</span>
          {event.sha ? <span className="shrink-0 text-muted-foreground">{event.sha.slice(0, 7)}</span> : null}
          {event.message ? (
            <span className="truncate font-sans text-foreground">{event.message}</span>
          ) : null}
          <CommitChecks checks={event.checks} />
        </span>
      )
    case 'labeled':
    case 'unlabeled':
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0">{event.kind === 'labeled' ? 'added the' : 'removed the'}</span>
          {event.label ? (
            <span
              data-slot="gh-event-label"
              style={labelChipStyle(event.label.color ?? colors[event.label.name])}
              className="max-w-[12rem] truncate rounded-full border px-1.5 py-px font-sans text-micro"
            >
              {event.label.name}
            </span>
          ) : null}
          <span className="shrink-0">label</span>
        </span>
      )
    case 'assigned':
    case 'unassigned':
      return (
        <span className="truncate">
          {event.kind === 'assigned' ? 'assigned' : 'unassigned'} {event.subject ?? 'someone'}
        </span>
      )
    case 'merged':
      return <span>merged this</span>
    case 'closed':
      return <span>closed this</span>
    case 'reopened':
      return <span>reopened this</span>
    case 'head_ref_force_pushed':
      return <span>force-pushed</span>
    case 'renamed':
      return <span className="truncate">renamed this to {event.subject ?? '—'}</span>
    case 'cross-referenced':
      return (
        <span className="truncate">
          referenced this in {event.refNumber ? `#${event.refNumber}` : 'another thread'}
          {event.refTitle ? ` ${event.refTitle}` : ''}
        </span>
      )
  }
}

/** The rolled-up CI glyph on a commit row (#525) — reuses `CHECKS_GLYPH`/`CHECKS_TONE`, the same
 *  source of truth as the list row's indicator and the detail pane's badge.
 *
 *  Renders nothing for BOTH `null` (the commit has no CI configured) and `undefined` (the rollup
 *  query failed or was skipped). The two are deliberately distinct values on the wire even though
 *  they look identical here — absence of a glyph should not have to mean "we know there is no CI". */
function CommitChecks({ checks }: { checks: GithubTimelineEvent['checks'] }) {
  if (!checks) return null
  return (
    <span
      data-slot="gh-commit-checks"
      data-checks={checks}
      aria-label={`checks ${checks}`}
      className={cn('shrink-0', CHECKS_TONE[checks])}
    >
      {CHECKS_GLYPH[checks]}
    </span>
  )
}

/** Review-state chip tones — the same success/danger/muted vocabulary the checks badge uses, so
 *  approved reads green and changes-requested reads red without a new color system. */
const REVIEW_CHIP: Record<NonNullable<GithubComment['reviewState']>, { label: string; tone: string }> = {
  approved: { label: 'approved', tone: 'border-success/40 text-success' },
  changes_requested: { label: 'changes requested', tone: 'border-danger/40 text-danger' },
  commented: { label: 'commented', tone: 'border-border text-muted-foreground' },
  dismissed: { label: 'dismissed', tone: 'border-border text-muted-foreground' },
}

/** One thread entry: avatar (letter fallback), author, age, an optional review-state chip, and the
 *  body via the shared `Markdown` component (images/code fences render as in the issue body). */
function ThreadEntry({ comment, forgeKind }: { comment: GithubComment; forgeKind: ForgeKind | null | undefined }) {
  const chip = comment.reviewState ? REVIEW_CHIP[comment.reviewState] : null
  return (
    <li data-slot="gh-thread-entry" data-kind={comment.kind} className="min-w-0">
      <div className="mb-1.5 flex items-center gap-1.5 font-mono text-meta text-soft-foreground">
        <Avatar url={comment.avatarUrl} login={comment.author} />
        <span className="font-sans font-medium text-foreground">{comment.author}</span>
        <span>{shortAge(comment.createdAt)}</span>
        {chip ? (
          <span
            data-slot="gh-review-chip"
            data-review-state={comment.reviewState}
            className={cn('rounded-full border px-1.5 py-px font-sans text-micro font-medium', chip.tone)}
          >
            {chip.label}
          </span>
        ) : null}
        <a
          href={comment.url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`open comment on ${itemTerms(comment, forgeKind).name}`}
          className="ml-auto shrink-0 text-muted-foreground hover:text-foreground"
        >
          <ExternalLinkIcon aria-hidden="true" className="size-2.5" />
        </a>
      </div>
      <div data-slot="gh-thread-body" className="text-sm">
        {comment.body ? <Markdown>{comment.body}</Markdown> : <p className="text-soft-foreground">(no body)</p>}
      </div>
    </li>
  )
}


/** Glyph + tone shared by the list row's compact indicator and the detail pane's full badge
 *  (#400) — one source of truth so the two surfaces can't drift out of sync. */
type Checks = NonNullable<GithubItem['checks']>
const CHECKS_GLYPH: Record<Checks, string> = { passing: '✓', failing: '✗', pending: '○' }
// One meaning per hue (redesign 2026-11): green = passing, red = failing, amber ink = pending.
const CHECKS_TONE: Record<Checks, string> = {
  passing: 'text-success',
  failing: 'text-danger',
  pending: 'text-warning',
}

/** The comment-count badge (#499): a muted speech-bubble glyph + count, shown on issue/PR rows
 *  and in the detail meta line. Renders nothing for a zero (or absent) count, so quiet items look
 *  exactly as they did before real counts arrived. Shared so the row and detail can't drift. */
function CommentCount({ count }: { count: number }) {
  if (!count) return null
  return (
    <span
      data-slot="gh-comment-count"
      data-count={count}
      aria-label={`${count} comment${count === 1 ? '' : 's'}`}
      className="inline-flex shrink-0 items-center gap-0.5"
    >
      <MessageSquareIcon aria-hidden="true" className="size-3" />
      {count}
    </span>
  )
}

/** The checks badge — the legacy tab's three phrases, tinted by outcome. Links out
 *  to the PR's checks tab on GitHub (issue #415) when a URL is available. */
function ChecksBadge({ checks, url }: { checks: Checks; url?: string }) {
  const className = cn('text-meta font-medium', CHECKS_TONE[checks], url && 'hover:underline')
  const label = `${CHECKS_GLYPH[checks]} checks ${checks}`

  if (!url) {
    return (
      <span data-slot="gh-checks" data-checks={checks} className={className}>
        {label}
      </span>
    )
  }

  return (
    <a
      href={`${url}/checks`}
      target="_blank"
      rel="noopener noreferrer"
      data-slot="gh-checks"
      data-checks={checks}
      className={className}
    >
      {label}
    </a>
  )
}

/** The PR row's compact checks indicator (#400) — same tones as `ChecksBadge`, just the glyph
 *  (the row is too narrow for the full phrase). Issues never have `checks`, so this only ever
 *  shows up on PR rows. */
function ChecksGlyph({ checks }: { checks: Checks }) {
  return (
    <span
      data-slot="gh-row-checks"
      data-checks={checks}
      aria-label={`checks ${checks}`}
      className={cn('shrink-0 font-sans text-meta font-semibold', CHECKS_TONE[checks])}
    >
      {CHECKS_GLYPH[checks]}
    </span>
  )
}
