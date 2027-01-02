import { worktreeLifecycleInvalidationSchema } from '@open-mercato/cezar-api-client'
import { lifecycleQueryKeys } from './worktree-lifecycle'
import { applyAccountReconnectedEvent, applyAgentLoginEvent } from './agent-login'
import { newViewRunKeys } from './new-view-runs'
import { applyGoalChange, isRoutinesQueryKey, noteGoalTaskChanged, noteRoutineTaskChanged, refreshGoals } from './goals'
import { applyManagerEvent, managerKeys, MANAGER_EVENT_NAMES, refreshManagerApprovalLists, refreshManagerChats } from './managers'
import { dashboardProjectTransition, dashboardTransition } from './dashboard-truth'
import { dashboardWorkspaceUsageSchema } from '@open-mercato/cezar-api-client'
import { dashboardLive } from './dashboard-live'
import { connectionStatus, nativeConnectionStatus } from './connection-status'
import { reconnectTopics } from './ws'
import {
  runArtifactsEventSchema,
  trackerChangedEventSchema,
  type ArtifactsBySubjectResponse,
  type RunArtifactsResponse,
} from '@open-mercato/cezar-api-client'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'

import {
  applyProviderStatusRow,
  parseProviderStatusEventRow,
  type ProviderStatusEventRow,
} from '@/lib/provider-status'
import {
  applyRunDeleted,
  applyRunEvent,
  isFullRunRecord,
  createUsageStore,
  EMPTY_USAGE,
  mergeRun,
  parseWorkspaceEvent,
  type GlobalEvent,
  type RunSummary,
  type UsageStore,
} from './events'
import { apiPath, getApiScope, queryScope } from '@open-mercato/cezar-api-client'
import { createAllTasksRefresher, queryKeys, useHealthSubscription, workspaceQueryKeys } from './queries'
import { noteQuestionsMaybeChanged, questionKeys, useQuestionsSubscription } from './questions'
import { attentionKeys, noteAttentionMaybeChanged } from './attention'
import { attentionSkipKeys } from './attention-skips'
import { ApiError, getHealth, getProjectRun } from './client'
import { HIDDEN_STREAM_GRACE_MS, RUN_EVENT_BATCH_MS } from './run-events'
import { hiddenTabAwaitsUiState, hiddenTabNeedsWorkspaceStream } from './hidden-stream'
import type {
  ApiRun,
  HealthResponse,
  ProcessUsage,
  ProviderStatusResponse,
} from '@open-mercato/cezar-api-client'

/**
 * The app's one connection to `GET /api/workspace/events`, and the two halves of the sync
 * doctrine (spec, "Architecture"): the stream is for immediacy, the REST endpoints are
 * authoritative, and on reconnect or a tab-visibility flip we refetch and reconcile.
 *
 * Immediacy is cache patching, not refetching: a live run emits a `run` event per step transition
 * and per token update, and invalidating the list on each would turn one agent into a request
 * flood against a server sharing this laptop's CPU with it. So events are folded into the cache
 * in place (events.ts), and the authoritative refetch happens exactly when we know we may have
 * missed something: at reconnect, and when a tab (or a phone that slept through an hour of the
 * run) comes back.
 *
 * Multi-project (spec, step 3.1): the one stream carries EVERY project's events, each stamped
 * with its owner. This layer unwraps the envelope (events.ts) and applies only the active
 * project's events — the mounted scope's, or the boot project's when unscoped — so the caches
 * (which are keyed by that same scope, queries.ts) never see another project's data. One
 * connection for the whole workspace, not one per project: same per-origin socket-budget
 * argument as ever, and a project switch changes the filter, not the socket.
 *
 * Provider authentication is host-wide rather than project-owned. Its dedicated unstamped event
 * bypasses that project filter and patches only an already-fetched workspace cache.
 */

// Route-relative: `apiPath` adds the version (and would add the project scope, though this
// stream is workspace-level and never scoped).
const SSE_URL = `${apiPath('/workspace/events')}?slim=1`

/** `EventSource.OPEN`/`CLOSED`. Spelled as literals so nothing here depends on the global's statics —
 *  the same reason the constructor is read off `globalThis` below. */
const OPEN = 1
const CLOSED = 2

/** How long to wait before rebuilding a stream the browser gave up on. Long enough that a server
 *  restart isn't hammered while it boots, short enough that the cockpit is live again before the
 *  reader notices. Only reached in the permanent-failure case: an ordinary drop is EventSource's
 *  own retry, which we neither can nor should replace. */
const REOPEN_DELAY_MS = 3_000

/** A visible return whose stream heard nothing for this long (one missed 15 s ping) reopens at
 *  once: an iOS WebView resumed from the background keeps a dead socket reporting OPEN. */
export const RETURN_SILENCE_MS = 20_000

/** While the stream is down on a visible page, ask for everything this often instead: plain HTTP
 *  can work where the stream does not (a proxy that drops SSE), and the reader still sees changes. */
export const POLL_WHILE_DOWN_MS = 30_000
/** At most one plain-HTTP probe per this long while the stream keeps erroring, sent this long
 *  after the drop (well inside the banner's 5 s delay) so a blip that reconnects at once sends none. */
export const PROBE_WHILE_DOWN_MS = 10_000
export const PROBE_DELAY_MS = 2_000

/** Everything the stream is allowed to say. An unknown name never reaches `parseGlobalEvent`,
 *  because SSE only delivers named events to a matching listener in the first place. */
const EVENT_NAMES = ['run', 'run-deleted', 'todos', 'usage', 'ping'] as const

/**
 * The workspace-only names (server: `WorkspaceEventName`). Unlike the list above these are not
 * project-stamped and never patch a run cache — they are registry news, so they invalidate the
 * projects query (the sidebar grows/loses a group without a reload) and fan out to whoever
 * subscribed via `onWorkspaceEvent`.
 */
const WORKSPACE_EVENT_NAMES = ['project-added', 'project-removed', 'project-updated', 'checkout-progress', 'automation-change', 'tracker-changed', 'phone-pairing'] as const

type WorkspaceEventName = (typeof WORKSPACE_EVENT_NAMES)[number]

const workspaceListeners = new Set<(name: WorkspaceEventName, payload: unknown) => void>()

/**
 * Subscribe to the workspace-level events on the one stream. Returns an unsubscribe.
 *
 * A module-level registry rather than a React context because the subscriber (the clone dialog,
 * step 4.3) is mounted far from the provider and cares about exactly one event id — a context
 * carrying every payload would re-render the whole tree on each `git clone` progress line.
 * Payloads are handed over RAW (parsed JSON, unvalidated): each listener knows the shape of the
 * event it asked for, and inventing a second parser here would only duplicate events.ts.
 */
export function onWorkspaceEvent(
  listener: (name: WorkspaceEventName, payload: unknown) => void,
): () => void {
  workspaceListeners.add(listener)
  return () => {
    workspaceListeners.delete(listener)
  }
}

/**
 * The cross-project index behind the global Tasks page, refreshed from ANY project's run news.
 *
 * Invalidated rather than patched, and debounced. Patching would mean synthesizing a
 * `RunIndexEntry` from a `RunRecord` — a slim row from a fat one, including the `usage` the server
 * attaches per poll — and inventing a row is exactly what the reducers in `events.ts` refuse to
 * do. Invalidation asks the authoritative endpoint instead, and costs nothing at all unless the
 * page is actually mounted: `invalidateQueries` refetches what is rendered and only marks the rest
 * stale.
 *
 * The debounce is what keeps that honest. One run emits many events (started, step, usage,
 * finished), and a workspace of forty projects emits them from everywhere at once; without it a
 * busy minute would be a refetch per event. One request per quiet moment is the whole point.
 */
const RUNS_INDEX_REFRESH_DEBOUNCE_MS = 400
export const RECONCILE_TIMEOUT_MS = 15_000

/** Built per mount, not module-level: a pending timer holds the `queryClient` it will write to,
 *  and one that outlives its provider would invalidate a cache nobody is reading. `cancel` runs
 *  in the effect cleanup. */
function createRunsIndexRefresher(queryClient: QueryClient): {
  onEvent: (event: GlobalEvent, project?: string) => void
  cancel: () => void
} {
  let pending: ReturnType<typeof setTimeout> | undefined
  const allTasks = createAllTasksRefresher(queryClient)
  const changed = new Map<string, Set<string>>()
  let unknownProject = false
  return {
    onEvent(event, project) {
      if (event.type !== 'run' && event.type !== 'run-deleted') return
      if (project) {
        const ids = changed.get(project) ?? new Set<string>()
        ids.add(event.type === 'run' ? event.run.id : event.id)
        changed.set(project, ids)
      } else unknownProject = true
      if (pending !== undefined) return
      pending = setTimeout(() => {
        pending = undefined
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.runsIndex })
        allTasks.poke()
        void queryClient.invalidateQueries({ queryKey: newViewRunKeys.now })
        void queryClient.invalidateQueries({ queryKey: newViewRunKeys.briefs })
        void queryClient.invalidateQueries({
          queryKey: newViewRunKeys.references,
          predicate: ({ queryKey }) => {
            if (unknownProject) return true
            const projectId = queryKey[3]
            const ids = typeof projectId === 'string' ? changed.get(projectId) : undefined
            if (!ids) return false
            const target = queryKey[4] as { runId?: string } | undefined
            return !target?.runId || ids.has(target.runId)
          },
        })
        changed.clear()
        unknownProject = false
      }, RUNS_INDEX_REFRESH_DEBOUNCE_MS)
    },
    cancel() {
      clearTimeout(pending)
      pending = undefined
      allTasks.cancel()
      changed.clear()
      unknownProject = false
    },
  }
}

/** How many times one hydration is attempted, and the wait before each retry. A run's last frame
 *  can arrive and then its single read fail transiently; without a retry the task would not appear
 *  until the next reconnect. A 4xx is a considered answer and is not retried, matching the query
 *  client's policy (`query-client.ts`). */
const UNKNOWN_RUN_RETRY_DELAYS_MS = [500, 1_500] as const

/** The latest stream event for a run being hydrated. A frame that arrives while the read is in
 *  flight is the freshest status and must land on top of the fetched record; a deletion is a
 *  tombstone that the fetched record must not resurrect. */
type PendingUnknownRunEvent =
  | { kind: 'run'; frame: RunSummary }
  | { kind: 'deleted' }

/** The hydration hooks the run-event path calls: a slim frame for an unknown run, and its
 *  deletion. `cancel` is torn down with the effect. */
export interface UnknownRunHydrator {
  run: (runId: string, frame: RunSummary) => void
  deleted: (runId: string) => void
  cancel: () => void
}

/** Fetch one run the active list does not hold yet, and insert it as a row.
 *
 *  A slim `run` frame cannot become a list row on its own — it has no `steps` — so the list has
 *  to learn the whole record. Refetching the whole list would cost one `GET /runs` for a single
 *  new task; the bounded read is `GET /runs/:id`, scoped to the project the frame arrived in. A
 *  run's create → queued → running frames arrive in separate batches, so the request is deduped
 *  per run while one is in flight, and the newest such frame is applied over the fetched record
 *  once it resolves. The project id, list key and request key are all captured when the frame
 *  arrives: every retry reads that same project (`getProjectRun`, not the active scope) and writes
 *  that same list, so a project switch inside the window can neither fetch nor contaminate another
 *  project's cache. */
function createUnknownRunFetcher(queryClient: QueryClient): UnknownRunHydrator {
  const inFlight = new Set<string>()
  const pending = new Map<string, PendingUnknownRunEvent>()
  const retryTimers = new Set<ReturnType<typeof setTimeout>>()
  let disposed = false

  const forget = (requestKey: string): void => {
    inFlight.delete(requestKey)
    pending.delete(requestKey)
  }

  const applyHydrated = (requestKey: string, listKey: readonly unknown[], run: ApiRun): void => {
    const queued = pending.get(requestKey)
    forget(requestKey)
    if (queued?.kind === 'deleted') {
      // The run was deleted while we were reading it: apply the tombstone, do not resurrect it.
      queryClient.setQueryData<ApiRun[]>(listKey, (list) => applyRunDeleted(list, run.id))
      return
    }
    queryClient.setQueryData<ApiRun[]>(listKey, (list) => {
      // The fetched read is only inserted when the row is still absent. Another path (a reconcile,
      // a mutation) landing the row first makes its record authoritative, but the queued stream
      // frame is newer than our read and must still be folded on rather than dropped.
      const hydrated = list !== undefined && list.some((row) => row.id === run.id)
        ? list
        : applyRunEvent(list, run)
      return queued?.kind === 'run' ? applyRunEvent(hydrated, queued.frame) : hydrated
    })
  }

  const attempt = (
    requestKey: string,
    listKey: readonly unknown[],
    projectId: string,
    runId: string,
    retry: number,
  ): void => {
    void getProjectRun(projectId, runId)
      .then((run) => {
        if (disposed) return
        applyHydrated(requestKey, listKey, run)
      })
      .catch((error: unknown) => {
        if (disposed) return
        const delay = UNKNOWN_RUN_RETRY_DELAYS_MS[retry]
        const clientError = error instanceof ApiError && error.status >= 400 && error.status < 500
        if (delay === undefined || clientError) {
          // Bounded retries exhausted (or the run is gone): forget it so the next frame can start
          // a fresh hydration instead of the request being deduped against a dead one. Exhaustion
          // means the run's last frame (and its event) never landed, so ask the captured project's
          // list once — the same recovery a reconnect would have performed.
          forget(requestKey)
          if (delay === undefined) {
            void queryClient.invalidateQueries({ queryKey: listKey, refetchType: 'active' })
          }
          return
        }
        const timer = setTimeout(() => {
          retryTimers.delete(timer)
          if (!disposed) attempt(requestKey, listKey, projectId, runId, retry + 1)
        }, delay)
        retryTimers.add(timer)
      })
  }

  return {
    run(runId, frame) {
      if (disposed) return
      const projectId = queryScope()
      const requestKey = `${projectId}\0${runId}`
      if (inFlight.has(requestKey)) {
        pending.set(requestKey, { kind: 'run', frame })
        return
      }
      inFlight.add(requestKey)
      attempt(requestKey, [projectId, 'runs', 'list'], projectId, runId, 0)
    },
    deleted(runId) {
      if (disposed) return
      const requestKey = `${queryScope()}\0${runId}`
      if (inFlight.has(requestKey)) pending.set(requestKey, { kind: 'deleted' })
    },
    cancel() {
      disposed = true
      for (const timer of retryTimers) clearTimeout(timer)
      retryTimers.clear()
      inFlight.clear()
      pending.clear()
    },
  }
}

function projectCacheScopes(queryClient: QueryClient, project: string): string[] {
  let bootProject: string | undefined
  for (const query of queryClient.getQueryCache().getAll()) {
    if (query.queryKey[1] !== 'health') continue
    const candidate = (query.state.data as HealthResponse | undefined)?.bootProject
    if (typeof candidate === 'string') {
      bootProject = candidate
      break
    }
  }
  const scopes = new Set([project])
  if (bootProject === project) scopes.add('default')
  return [...scopes]
}

function historyQueryKeys(scope: string): readonly (readonly unknown[])[] {
  return [
    ['run-history', scope],
    ['run-history-context', scope],
    ['run-history-tail', scope],
  ]
}

function eventQueryKeys(scope: string): readonly (readonly unknown[])[] {
  return [
    [scope, 'runs'],
    [scope, 'todos'],
    [scope, 'worktrees'],
    ...historyQueryKeys(scope),
  ]
}

/** Extract the scope from a cached project key, including the two transcript keys that have a
 *  semantic prefix before their scope. Workspace keys are deliberately excluded. */
function projectQueryScope(queryKey: readonly unknown[]): string | undefined {
  if (queryKey[0] === 'workspace') return undefined
  if (
    queryKey[0] === 'run-history'
    || queryKey[0] === 'run-history-context'
    || queryKey[0] === 'run-history-tail'
  ) {
    return typeof queryKey[1] === 'string' ? queryKey[1] : undefined
  }
  return typeof queryKey[0] === 'string' ? queryKey[0] : undefined
}

function cachedProjectScopes(queryClient: QueryClient): string[] {
  return [...new Set(queryClient.getQueryCache().getAll()
    .map(({ queryKey }) => projectQueryScope(queryKey))
    .filter((scope): scope is string => scope !== undefined))]
}

/** Mark inactive project caches stale in one quiet batch; never patch them with another scope's data. */
function createInactiveProjectRefresher(queryClient: QueryClient): {
  onEvent: (project: string) => void
  cancel: () => void
} {
  let pending: ReturnType<typeof setTimeout> | undefined
  let scopes = new Set<string>()
  return {
    onEvent(project) {
      if (pending !== undefined && scopes.has(project)) return
      for (const scope of projectCacheScopes(queryClient, project)) scopes.add(scope)
      if (pending !== undefined) return
      pending = setTimeout(() => {
        pending = undefined
        const queued = scopes
        scopes = new Set()
        const activeScope = queryScope()
        for (const scope of queued) {
          for (const queryKey of eventQueryKeys(scope)) {
            void queryClient.invalidateQueries({
              queryKey,
              refetchType: scope === activeScope ? 'active' : 'none',
            })
          }
        }
      }, RUNS_INDEX_REFRESH_DEBOUNCE_MS)
    },
    cancel() {
      clearTimeout(pending)
      pending = undefined
      scopes.clear()
    },
  }
}

/**
 * Coalesce global run summaries before touching the query cache. The sidebar needs live status,
 * but it does not need one React notification per token/usage update.
 */
function createRunEventBatcher(
  queryClient: QueryClient,
  usage: UsageStore,
  onDroppedProject: (project: string) => void,
  unknownRun: UnknownRunHydrator,
): {
  onEvent: (event: Extract<GlobalEvent, { type: 'run' | 'run-deleted' }>, project: string) => void
  beginReconcile: () => void
  endReconcile: () => void
  cancel: () => void
} {
  let pending = new Map<string, {
    event: Extract<GlobalEvent, { type: 'run' | 'run-deleted' }>
    project: string
  }>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let reconciliationDepth = 0

  const flush = (): void => {
    clearTimeout(timer)
    timer = undefined
    if (reconciliationDepth > 0) return
    const project = activeProject(queryClient)
    const events = pending
    pending = new Map()
    for (const queued of events.values()) {
      // The route can change while the 50 ms window is open. Never resolve the cache keys from
      // the new scope for an event that arrived under the old one.
      if (queued.project === project) applyGlobalEvent(queryClient, usage, queued.event, unknownRun)
      else onDroppedProject(queued.project)
    }
  }

  const schedule = (): void => {
    if (timer === undefined) timer = setTimeout(flush, RUN_EVENT_BATCH_MS)
  }

  return {
    onEvent(event, project) {
      const id = event.type === 'run' ? event.run.id : event.id
      pending.set(`${project}:${id}`, { event, project })
      schedule()
    },
    beginReconcile() {
      // Flush the pre-reconcile snapshot, then hold later live events until the authoritative
      // invalidations finish. Otherwise an older response can overwrite a newer queued event.
      flush()
      reconciliationDepth += 1
    },
    endReconcile() {
      if (reconciliationDepth === 0) return
      reconciliationDepth -= 1
      if (reconciliationDepth === 0) flush()
    },
    cancel() {
      clearTimeout(timer)
      timer = undefined
      pending.clear()
      reconciliationDepth = 0
    },
  }
}

/**
 * Refetch the authoritative endpoints.
 *
 * These are the endpoints the stream can leave stale:
 * - runs: the summaries the stream patches (`invalidate(['runs'])` covers the list and every
 *   single-run query under it — that is what the hierarchical keys in queries.ts are for);
 * - todos: the inbox the `todos` event replaces;
 * - health: the repo/branch chip. Health is not on the stream — nothing server-side watches for a
 *   branch switch — so this reconcile alone only catches a switch across a reconnect or a tab
 *   coming back; a checkout in a foreground, connected tab is covered by `useHealth`'s own poll
 *   instead (#369). Invalidating it here too costs nothing extra and keeps this list a complete
 *   "everything the stream can leave stale" note;
 * - worktrees: run terminal transitions and reclaim operations change the resources panel;
 * - provider status: runtime authentication failures patch this workspace-wide cache live.
 *
 * `invalidateQueries` and not `refetchQueries`: it refetches what is actually rendered and marks
 * the rest stale for whenever it next mounts. A background tab with fifty cached runs should not
 * fetch fifty runs to come back.
 */
async function reconcile(queryClient: QueryClient): Promise<void> {
  const activeScope = queryScope()
  const keys = [
    queryKeys.runs.all,
    // Events happened while we were disconnected, and the index is cross-project — nothing else
    // here covers it.
    workspaceQueryKeys.runsIndex,
    workspaceQueryKeys.allTasks,
    newViewRunKeys.all,
    workspaceQueryKeys.dashboard,
    queryKeys.todos,
    queryKeys.health,
    // The worktree panel's list/total (#483) — a run finishing or a reclaim changes it.
    queryKeys.worktrees,
    lifecycleQueryKeys.all(),
    workspaceQueryKeys.providerStatus,
    // Host totals (spec 2026-09-20-host-resource-telemetry): a remote cockpit's only refresh is
    // this reconcile, so the Machine card must be in the list — the local cockpit ignores it
    // because its frames arrive over the `host` topic.
    workspaceQueryKeys.hostUsage,
    // Its poll stops once a check settles, and no stream carries skills news.
    workspaceQueryKeys.skillsUpdateAll,
    // Replies and approvals produced while the stream was down; the chats catch up below.
    managerKeys.list,
    // Questions opened or closed while we were away; a remote cockpit has no topic for them.
    questionKeys.all,
    // Now's Needs you (spec 2026-11-20-phone-notifications-inbox).
    attentionKeys.all,
    ['run-history', activeScope] as const,
    ['run-history-context', activeScope] as const,
  ] as const
  const invalidations = Promise.allSettled(
    [
      // Visible tracker lists own their first-page watch; refetching an infinite query here
      // would reload every loaded page on visibility/SSE reconnect and defeat pagination protection.
      Promise.all([
        queryClient.cancelQueries({ queryKey: ['tracker'], predicate: q => q.queryKey[2] !== 'items' || q.getObserversCount() === 0 }),
        queryClient.cancelQueries({ queryKey: workspaceQueryKeys.projects }),
      ]).then(() => Promise.all([
        queryClient.invalidateQueries({ queryKey: ['tracker'], predicate: q => q.queryKey[2] !== 'items' || q.getObserversCount() === 0 }),
        queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects }),
      ])),
      queryClient.invalidateQueries({queryKey: ['worktree-lifecycle'], refetchType: 'none'}),
      // Only each chat's newest page: invalidating the infinite query re-reads every loaded one.
      refreshManagerChats(queryClient),
      // Goal threads are their own caches: a reply that settled while away stayed "Thinking".
      refreshGoals(queryClient),
      refreshManagerApprovalLists(queryClient),
      // Routine cards: a scheduled fire missed while away left "next" in the past (Last run stale).
      queryClient.invalidateQueries({ predicate: (query) => isRoutinesQueryKey(query.queryKey) }),
      ...cachedProjectScopes(queryClient)
        .filter((scope) => scope !== activeScope)
        .flatMap((scope) => eventQueryKeys(scope).map((queryKey) =>
          queryClient.invalidateQueries({ queryKey, refetchType: 'none' }))),
      ...keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    ],
  )
  let completed = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      invalidations.then(() => { completed = true }),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, RECONCILE_TIMEOUT_MS)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
  if (completed) return
  // A broken request must not hold the live-event queue forever. Cancelling marks the queries
  // stale without allowing a late fetch result to win over the events released below.
  await Promise.allSettled(keys.map((queryKey) => queryClient.cancelQueries({ queryKey })))
}

/**
 * The project whose events this cockpit currently applies: the mounted scope, or — unscoped —
 * the boot project `GET /api/health` names (`bootProject`, additive field). Undefined only in
 * the unscoped moments before health's first answer; stamped events are dropped then, which is
 * harmless by the doctrine — the authoritative queries are fetching right at that moment, and
 * the reducers refuse to invent caches from stream messages anyway.
 */
function activeProject(queryClient: QueryClient): string | undefined {
  return getApiScope() ?? (queryClient.getQueryData(queryKeys.health) as HealthResponse | undefined)?.bootProject
}

/** Fold one stream message into the cache. The reducers it calls are pure and table-tested in
 *  events.ts; this is only the wiring from an event to the cache it belongs in. */
function applyGlobalEvent(
  queryClient: QueryClient,
  usage: UsageStore,
  event: GlobalEvent,
  unknownRun: UnknownRunHydrator,
): void {
  switch (event.type) {
    case 'run': {
      const listKey = queryKeys.runs.list()
      const list = queryClient.getQueryData<ApiRun[]>(listKey)
      const key = queryKeys.runs.detail(event.run.id)
      // Read before the writes below: the ledger invalidation keys on a status TRANSITION.
      const statusBefore = (list?.find((row) => row.id === event.run.id) ?? queryClient.getQueryData<ApiRun>(key))?.status
      if (list && !isFullRunRecord(event.run) && !list.some((row) => row.id === event.run.id)) {
        // A run this list never held arrives as a slim frame, which is not a row: fetch the one.
        unknownRun.run(event.run.id, event.run)
      } else {
        queryClient.setQueryData<ApiRun[]>(listKey, (current) => applyRunEvent(current, event.run))
      }
      // Only a detail cache that exists: `setQueryData` would happily create one, leaving an entry
      // for a run nobody opened — and, worse, one built from a summary rather than from
      // `GET /api/runs/:id`, which the next reader would then be served as if it were fetched.
      if (queryClient.getQueryData(key) !== undefined) {
        queryClient.setQueryData<ApiRun>(key, (previous) =>
          previous === undefined ? previous : mergeRun(previous, event.run))
      }
      // The Changes tab stops polling once a run leaves the active set (queries.ts:
      // refetchInterval only lives while active), so end-of-run writes would otherwise wait
      // for the next SSE reconnect's reconcile(). Invalidate the changes cache on the run event
      // itself — but only when one already exists, so a background tab that never opened the
      // Changes view doesn't fetch a diff nobody is looking at (same stance as the detail guard).
      const changesKey = queryKeys.runs.changes(event.run.id)
      if (queryClient.getQueryData(changesKey) !== undefined) {
        void queryClient.invalidateQueries({ queryKey: changesKey })
      }
      // The harness ledger is cached for the session (`useRunHarness`: staleTime ∞) and its publish
      // gate refetches only on a transition a MOUNTED reader sees; one that happened while the
      // Changes tab was closed held every git step on a stale "not staged" until a reload (review
      // round 2). Same existence guard as the changes cache; a transition, not every token frame.
      const harnessKey = queryKeys.runs.harness(event.run.id)
      if (
        event.run.status !== undefined &&
        event.run.status !== statusBefore &&
        queryClient.getQueryData(harnessKey) !== undefined
      ) {
        void queryClient.invalidateQueries({ queryKey: harnessKey })
      }
      // A terminal transition can reclaim (or re-materialize) a worktree (#483); keep the
      // panel live. invalidateQueries only refetches while the panel is actually mounted.
      void queryClient.invalidateQueries({ queryKey: queryKeys.worktrees })
      return
    }
    case 'run-deleted': {
      // A deletion for a run still being hydrated is a tombstone: the in-flight read must not
      // resurrect the row when it resolves.
      unknownRun.deleted(event.id)
      queryClient.setQueryData<ApiRun[]>(queryKeys.runs.list(), (list) => applyRunDeleted(list, event.id))
      // Removed, not set to undefined: the run is gone server-side, so its detail and diff caches
      // are garbage. Anything still mounted on them refetches and gets the server's 404 — the
      // truth — instead of rendering a record that no longer exists.
      queryClient.removeQueries({ queryKey: queryKeys.runs.detail(event.id) })
      queryClient.removeQueries({ queryKey: queryKeys.runs.diff(event.id) })
      // Its worktree goes with it — refresh the panel (#483).
      void queryClient.invalidateQueries({ queryKey: queryKeys.worktrees })
      return
    }
    case 'todos':
      // A complete array every time (the server re-reads the file), so it replaces outright and
      // may seed a cache no one fetched yet — unlike `run`, this payload *is* the whole answer.
      queryClient.setQueryData(queryKeys.todos, event.items)
      return
    case 'usage':
      usage.set(event.usage)
      return
    case 'ping':
      // A keep-alive. It says the socket is open, which we already know by receiving it.
      return
  }
}

/**
 * Hold one EventSource open for as long as this is mounted.
 *
 * Called once, by `GlobalEventsProvider`. One connection per app and not per component: browsers
 * cap concurrent connections per origin (6 on HTTP/1.1, which is what a local Hono server speaks),
 * and a handful of components each opening their own stream would spend that budget on duplicate
 * copies of the same messages and then stall every other request behind them.
 */
export function useGlobalEvents(usage: UsageStore, url: string = SSE_URL): void {
  const queryClient = useQueryClient()

  useEffect(() => {
    // jsdom has no EventSource, and neither would a prerender. Read it off `globalThis` so the
    // check and the construction see the same binding (`vi.stubGlobal` is what the tests install).
    const Source = globalThis.EventSource
    if (typeof Source !== 'function') return

    let source: EventSource | null = null
    let lifecycleTimer: ReturnType<typeof setTimeout> | undefined
    let lifecycleMaxTimer: ReturnType<typeof setTimeout> | undefined
    const lifecycleScopes = new Set<string>()
    const refreshLifecycle = () => {
      clearTimeout(lifecycleTimer); clearTimeout(lifecycleMaxTimer)
      lifecycleTimer = undefined; lifecycleMaxTimer = undefined
      const active = activeProject(queryClient)
      for (const project of lifecycleScopes) {
        const scope = project === active ? queryScope() : project
        void queryClient.invalidateQueries({queryKey: lifecycleQueryKeys.all(scope), refetchType: project === active ? 'active' : 'none'})
        if (project === active) void queryClient.invalidateQueries({queryKey: queryKeys.worktrees})
      }
      lifecycleScopes.clear()
    }
    let dashboardTimer: ReturnType<typeof setTimeout> | undefined
    let dashboardMax: ReturnType<typeof setTimeout> | undefined
    const refreshDashboard = () => {
      clearTimeout(dashboardTimer); clearTimeout(dashboardMax)
      dashboardTimer = undefined; dashboardMax = undefined
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.dashboard, refetchType: document.visibilityState === 'hidden' ? 'none' : 'active', predicate: q => q.queryKey[2] !== 'telemetry' && q.queryKey[2] !== 'automations' && !(q.queryKey[2] === 'feed' && q.queryKey[3] === 'github') })
    }
    const stageDashboardRefresh = () => {
      clearTimeout(dashboardTimer)
      dashboardTimer = setTimeout(refreshDashboard, 250)
      dashboardMax ??= setTimeout(refreshDashboard, 1000)
    }
    const runsIndexRefresher = createRunsIndexRefresher(queryClient)
    const unknownRunFetcher = createUnknownRunFetcher(queryClient)
    const inactiveProjectRefresher = createInactiveProjectRefresher(queryClient)
    const runEventBatcher = createRunEventBatcher(
      queryClient,
      usage,
      inactiveProjectRefresher.onEvent,
      unknownRunFetcher,
    )
    let reopenTimer: ReturnType<typeof setTimeout> | undefined
    let everOpened = false
    // Set when a tab return reopens the socket: its `open` then runs the one reconcile, so the
    // return handler does not run a second one of its own.
    let reconcileOnOpen = false
    let reopenReconcileTimer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    // Liveness watchdog — the same one the per-run transcript stream has carried since #424, and
    // missing here until a thread showed a `done` header over a session that was visibly still
    // working. A backgrounded tab (or the desktop app's iframe) can leave the socket half-open:
    // TCP dead, `readyState` still OPEN, so no `error` fires and none of the reopen paths below
    // match. The transcript reopens itself and keeps flowing; the RECORDS stop, and nothing else
    // refetches them (no polling, a five-minute staleTime, no refetch on focus — query-client.ts).
    // The cockpit then shows a finished task that is running, and every action aimed at that
    // record is refused until a reload. The server pings every 15 s (server.ts), so a long silence
    // across BOTH data and pings is a dead socket: reopen it, and the `open` handler's reconcile
    // asks for everything that happened while we were not listening.
    const STALE_MS = 40_000 // ~2.5× the 15 s ping — one dropped ping must not trip it
    const LIVENESS_CHECK_MS = 10_000
    let lastFrameAt = Date.now()
    let livenessTimer: ReturnType<typeof setInterval> | undefined
    let providerStatusRefetching = false
    let providerStatusDirty = false
    let reconciliationDepth = 0
    let pendingTodos = new Set<string>()
    let pendingProviderRows: ProviderStatusEventRow[] = []

    const refetchUncachedProviderStatus = (): void => {
      providerStatusRefetching = true
      providerStatusDirty = false
      const key = workspaceQueryKeys.providerStatus
      void queryClient.cancelQueries({ queryKey: key, exact: true })
        .then(() => queryClient.invalidateQueries({ queryKey: key, exact: true, refetchType: 'active' }))
        .finally(() => {
          if (disposed || !providerStatusDirty) {
            providerStatusRefetching = false
            return
          }
          // Coalesce every valid event received during this replacement into one trailing fetch.
          // A further event during that fetch marks dirty again, so no status requests overlap.
          refetchUncachedProviderStatus()
        })
    }

    const applyProviderStatusEvent = (row: ProviderStatusEventRow): void => {
      const key = workspaceQueryKeys.providerStatus
      const response = queryClient.getQueryData<ProviderStatusResponse>(key)
      const updated = applyProviderStatusRow(response, row)
      if (updated !== undefined) {
        queryClient.setQueryData(key, updated)
        return
      }
      // An additive row cannot safely seed the complete provider cache. Discard an old
      // initial fetch and replace it after the server emitted this latch. Further valid rows
      // while that replacement is in flight coalesce into one trailing fetch.
      if (providerStatusRefetching) {
        providerStatusDirty = true
        return
      }
      refetchUncachedProviderStatus()
    }

    let lastReconcileAt = Date.now()
    // The banner reads the LAST request's outcome, usually from before the drop: ask once, shortly, so a
    // dead server says "reconnecting" rather than "paused". Throttled past the browser's own retries.
    let lastProbeAt = 0
    let probeTimer: ReturnType<typeof setTimeout> | undefined
    const probeRequests = (): void => {
      if (probeTimer !== undefined || Date.now() - lastProbeAt < PROBE_WHILE_DOWN_MS) return
      probeTimer = setTimeout(() => {
        probeTimer = undefined
        if (disposed || dashboardLive.isConnected()) return
        lastProbeAt = Date.now()
        void getHealth().catch(() => {})
      }, PROBE_DELAY_MS)
    }
    const reconcileNow = (): void => {
      lastReconcileAt = Date.now()
      reconciliationDepth += 1
      runEventBatcher.beginReconcile()
      void reconcile(queryClient).finally(() => {
        reconciliationDepth -= 1
        if (reconciliationDepth === 0) {
          if (disposed) {
            pendingTodos.clear()
            pendingProviderRows = []
          } else {
            flushDeferredEvents()
          }
        }
        runEventBatcher.endReconcile()
      })
    }

    const flushDeferredEvents = (): void => {
      const todosQueued = pendingTodos
      const providerRows = pendingProviderRows
      pendingTodos = new Set()
      pendingProviderRows = []
      // The payload has no version. The reconnect's REST response is authoritative; refetch once
      // more instead of allowing an older queued snapshot to overwrite it.
      const active = activeProject(queryClient)
      for (const project of todosQueued) {
        if (project === active) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.todos })
        } else {
          inactiveProjectRefresher.onEvent(project)
        }
      }
      for (const row of providerRows) applyProviderStatusEvent(row)
    }

    const reopenLater = (): void => {
      if (disposed || reopenTimer !== undefined) return
      reopenTimer = setTimeout(() => {
        reopenTimer = undefined
        if (!disposed) connect()
      }, REOPEN_DELAY_MS)
    }

    const connect = (): void => {
      dashboardLive.connected(false)
      source?.close()
      // A fresh socket resets the clock: its first frames are still on the way, so it must not be
      // judged dead before any of them land.
      lastFrameAt = Date.now()
      // Remote cockpits commonly sit behind HTTP Basic Auth. EventSource supports an explicit
      // credentials mode (unlike WebSocket), so keep every automatic reconnect authenticated.
      const current = new Source(url, { withCredentials: true })
      source = current

      current.addEventListener('open', () => {
        if (disposed || source !== current) return
        lastFrameAt = Date.now()
        // Not the first one: at boot the queries are fetching anyway, and invalidating them here
        // would only ask the same questions twice. Every later open is a *re*connect — we were
        // disconnected, events happened without us, and the cache is now a guess.
        clearTimeout(reopenReconcileTimer)
        reopenReconcileTimer = undefined
        if (everOpened || reconcileOnOpen) reconcileNow()
        connectionStatus.opened()
        nativeConnectionStatus.clear()
        dashboardLive.connected(true)
        everOpened = true
        reconcileOnOpen = false
      })

      for (const name of EVENT_NAMES) {
        current.addEventListener(name, (event) => {
          if (disposed || source !== current) return
          // Before the parse, so a keep-alive (`ping`, which carries nothing to apply) and even a
          // malformed frame still prove the socket is alive.
          lastFrameAt = Date.now()
          const parsed = parseWorkspaceEvent(name, (event as MessageEvent<string>).data)
          if (!parsed) return
          // The cross-project index first, and BEFORE the scope filter below — it is the one
          // cache that spans every project, so another project's news is exactly what it is news
          // for. Dropping those events left the global Tasks page entirely poll-driven: a title
          // the namer had rewritten stayed stale until the next tick, and the tick does not run
          // in a background tab, so coming back to one showed yesterday's rows until a reload.
          runsIndexRefresher.onEvent(parsed.event, parsed.project ?? undefined)
          if (parsed.event.type === 'run' || parsed.event.type === 'run-deleted') {
            // Goal task details and relayed cards span projects too.
            if (parsed.project) {
              if (parsed.event.type === 'run-deleted') {
                noteGoalTaskChanged(queryClient, parsed.project, parsed.event.id)
                noteRoutineTaskChanged(queryClient, parsed.project, parsed.event.id, undefined)
              } else {
                noteGoalTaskChanged(queryClient, parsed.project, parsed.event.run.id, [parsed.event.run.dispatch?.parentRunId, parsed.event.run.dispatch?.rootRunId])
                noteRoutineTaskChanged(queryClient, parsed.project, parsed.event.run.id, parsed.event.run)
              }
            }
            noteQuestionsMaybeChanged(queryClient)
            noteAttentionMaybeChanged(queryClient)
            stageDashboardRefresh()
            if (parsed.project) dashboardTransition(parsed.project, parsed.event.type === 'run-deleted' ? parsed.event.id : parsed.event.run)
            if (parsed.project && (parsed.event.type === 'run-deleted' || parsed.event.run.status !== 'running')) dashboardLive.remove(parsed.project, parsed.event.type === 'run-deleted' ? parsed.event.id : parsed.event.run.id)
          }
          if (name === 'usage') {
            try {
              const metadata = dashboardWorkspaceUsageSchema.safeParse(JSON.parse((event as MessageEvent<string>).data))
              if (metadata.success) dashboardLive.replace(metadata.data.project, metadata.data.samples ?? [], metadata.data.sentAt)
            } catch { /* malformed frame leaves the last good sample to expire */ }
          }
          // Another project's news never patches the active scope. Its own cache is marked stale
          // in a debounced batch so a later project switch refetches truth without cross-project
          // bleed. `ping` (project null) always passes — liveness is not project-owned.
          if (parsed.project !== null && parsed.project !== activeProject(queryClient)) {
            inactiveProjectRefresher.onEvent(parsed.project)
            return
          }
          if (parsed.event.type === 'run' || parsed.event.type === 'run-deleted') {
            if (parsed.project !== null) runEventBatcher.onEvent(parsed.event, parsed.project)
          } else if (parsed.event.type === 'todos' && reconciliationDepth > 0) {
            if (parsed.project !== null) pendingTodos.add(parsed.project)
          } else {
            applyGlobalEvent(queryClient, usage, parsed.event, unknownRunFetcher)
          }
        })
      }

      current.addEventListener('worktree-lifecycle', (event) => {
        if (disposed || source !== current) return
        lastFrameAt = Date.now()
        let payload: unknown
        try { payload = JSON.parse((event as MessageEvent<string>).data) } catch { return }
        const parsed = worktreeLifecycleInvalidationSchema.safeParse(payload)
        if (!parsed.success) return
        lifecycleScopes.add(parsed.data.projectId)
        clearTimeout(lifecycleTimer)
        lifecycleTimer = setTimeout(refreshLifecycle, 100)
        lifecycleMaxTimer ??= setTimeout(refreshLifecycle, 1000)
      })

      // A run's artifact listing changed (spec 2026-10-22-html-artifacts-and-impact). The frame is
      // the WHOLE listing, so it replaces the cached answer; only a cache someone opened is patched.
      current.addEventListener('artifacts', (event) => {
        if (disposed || source !== current) return
        lastFrameAt = Date.now()
        let payload: unknown
        try { payload = JSON.parse((event as MessageEvent<string>).data) } catch { return }
        const parsed = runArtifactsEventSchema.safeParse(payload)
        if (!parsed.success) return
        const { project, runId, artifacts, truncated, versions } = parsed.data
        if (project !== undefined && project !== activeProject(queryClient)) {
          inactiveProjectRefresher.onEvent(project)
          return
        }
        const listing: RunArtifactsResponse = { artifacts, truncated, ...(versions ? { versions } : {}) }
        const key = queryKeys.runs.artifacts(runId)
        if (queryClient.getQueryData(key) !== undefined) queryClient.setQueryData<RunArtifactsResponse>(key, listing)
        // An impact control showing this run (Assessing… → Open impact) takes the same listing.
        queryClient.setQueriesData<ArtifactsBySubjectResponse>(
          { queryKey: queryKeys.runs.impactSubjects },
          (answer) => (answer?.run?.id === runId ? patchSubjectListing(answer, listing) : answer),
        )
        // The project Assets page's rows carry run facts the frame does not, so it refetches.
        void queryClient.invalidateQueries({ queryKey: queryKeys.runs.projectAssets })
      })

      for (const name of WORKSPACE_EVENT_NAMES) {
        current.addEventListener(name, (event) => {
          if (disposed || source !== current) return
          lastFrameAt = Date.now()
          let payload: unknown
          try {
            payload = JSON.parse((event as MessageEvent<string>).data)
          } catch {
            return
          }
          if (name === 'tracker-changed') {
            if (!trackerChangedEventSchema.safeParse(payload).success) return
            // Cancel old requests before refetch: a replacement must not resurrect old tickets.
            void Promise.all([
              queryClient.cancelQueries({ queryKey: ['tracker'] }),
              queryClient.cancelQueries({ queryKey: workspaceQueryKeys.projects }),
            ]).then(() => Promise.all([
              queryClient.invalidateQueries({ queryKey: ['tracker'] }),
              queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects }),
            ]))
          }
          // A registry mutation changes the sidebar for every open tab, not just the one that
          // clicked. `checkout-progress` is deliberately NOT in this branch: a clone emits a
          // line every few hundred ms, and re-listing the registry on each would turn one clone
          // into a request flood (the dialog's own success handler invalidates once, at the end).
          if (name !== 'checkout-progress' && name !== 'automation-change' && name !== 'tracker-changed') {
            if (payload && typeof payload === 'object') {
              if (name === 'project-removed' && 'id' in payload && typeof payload.id === 'string') {
                dashboardProjectTransition(payload.id, true)
                dashboardLive.remove(payload.id)
              } else if (name === 'project-added' && 'project' in payload && payload.project && typeof payload.project === 'object' && 'id' in payload.project && typeof payload.project.id === 'string') {
                dashboardProjectTransition(payload.project.id, false)
              }
            }
            void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.projects })
            void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.dashboard, refetchType: document.visibilityState === 'hidden' ? 'none' : 'active' })
          }
          if (name === 'project-updated') {
            // The code host changed, maybe in another tab. Any scope: the boot project is also `default`.
            void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[1] === 'code-host' || queryKey[1] === 'github' })
            void queryClient.invalidateQueries({ queryKey: queryKeys.health })
          }
          if (name === 'automation-change' || name === 'project-added' || name === 'project-removed') {
            void queryClient.invalidateQueries({ queryKey: newViewRunKeys.now })
            void queryClient.invalidateQueries({ queryKey: newViewRunKeys.briefs })
          }
          for (const listener of [...workspaceListeners]) listener(name, payload)
        })
      }

      // Own branch, not WORKSPACE_EVENT_NAMES: a streaming reply emits these every ~100ms, and that
      // branch re-lists the registry.
      for (const name of MANAGER_EVENT_NAMES) {
        current.addEventListener(name, (event) => {
          if (disposed || source !== current) return
          lastFrameAt = Date.now()
          applyManagerEvent(queryClient, name, (event as MessageEvent<string>).data)
          if (name === 'manager-change') {
            void queryClient.invalidateQueries({ queryKey: newViewRunKeys.now })
            void queryClient.invalidateQueries({ queryKey: newViewRunKeys.briefs })
          }
          if (name !== 'manager-delta') {
            noteQuestionsMaybeChanged(queryClient)
            noteAttentionMaybeChanged(queryClient)
          }
        })
      }

      // A snooze ending, a phone's dismissal, a PR closing: nothing else on the stream says so
      // (spec 2026-11-23-needs-you-triage).
      current.addEventListener('goal-change', (event) => {
        if (disposed || source !== current) return
        lastFrameAt = Date.now()
        applyGoalChange(queryClient, (event as MessageEvent<string>).data)
        noteAttentionMaybeChanged(queryClient)
        void queryClient.invalidateQueries({ queryKey: newViewRunKeys.briefs })
      })

      current.addEventListener('attention-change', () => {
        if (disposed || source !== current) return
        lastFrameAt = Date.now()
        noteAttentionMaybeChanged(queryClient)
        if (queryClient.getQueryData(attentionSkipKeys.all) !== undefined) {
          void queryClient.invalidateQueries({ queryKey: attentionSkipKeys.all })
        }
      })

      current.addEventListener('disk-guard', () => {
        if (disposed || source !== current) return
        lastFrameAt = Date.now()
        void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.diskGuard })
      })

      current.addEventListener('provider-status', (event) => {
        if (disposed || source !== current) return
        lastFrameAt = Date.now()
        let payload: unknown
        try {
          payload = JSON.parse((event as MessageEvent<string>).data)
        } catch {
          return
        }
        const row = parseProviderStatusEventRow(payload)
        if (!row) return
        if (reconciliationDepth > 0) {
          pendingProviderRows.push(row)
          return
        }
        applyProviderStatusEvent(row)
      })

      // Inline account reconnect (spec 2026-11-18-inline-account-reconnect): host-wide, like
      // provider-status, so neither event passes the project filter.
      current.addEventListener('agent-login', (event) => {
        if (disposed || source !== current) return
        lastFrameAt = Date.now()
        let payload: unknown
        try { payload = JSON.parse((event as MessageEvent<string>).data) } catch { return }
        applyAgentLoginEvent(queryClient, payload)
      })
      current.addEventListener('account-reconnected', (event) => {
        if (disposed || source !== current) return
        lastFrameAt = Date.now()
        let payload: unknown
        try { payload = JSON.parse((event as MessageEvent<string>).data) } catch { return }
        applyAccountReconnectedEvent(queryClient, payload)
      })

      current.addEventListener('error', () => {
        if (disposed || source !== current) return
        // An ordinary drop leaves the stream CONNECTING and the browser retries it on its own —
        // touching that would just race its backoff. CLOSED means it gave up for good, which is
        // what a restarting server produces (the request is answered with a non-2xx while it
        // boots). Nothing would ever reopen it, so the cockpit would sit there looking live and
        // showing yesterday's state.
        dashboardLive.connected(false)
        connectionStatus.failedAttempt()
        probeRequests()
        if (current.readyState === CLOSED) reopenLater()
      })
    }

    const reconcileOnReopen = (): void => {
      reconcileOnOpen = true
      clearTimeout(reopenReconcileTimer)
      // The stream can stay down while plain HTTP works (a proxy that drops SSE, a server
      // restarting): the reader still gets the reconcile, just later.
      reopenReconcileTimer = setTimeout(() => {
        reopenReconcileTimer = undefined
        if (disposed || !reconcileOnOpen) return
        reconcileOnOpen = false
        reconcileNow()
      }, RECONCILE_TIMEOUT_MS)
    }

    // #1753: release the socket once the tab has stayed hidden past the grace, unless a hidden-tab
    // feature (run notifications) still reads it. The return path below reconnects and reconciles.
    let hiddenTimer: ReturnType<typeof setTimeout> | undefined
    const releaseWhileHidden = (): void => {
      hiddenTimer = undefined
      if (disposed || document.visibilityState !== 'hidden') return
      if (hiddenTabNeedsWorkspaceStream(queryClient)) {
        // Settings not loaded yet: look again instead of holding the stream forever (#1782).
        if (hiddenTabAwaitsUiState(queryClient)) hiddenTimer = setTimeout(releaseWhileHidden, HIDDEN_STREAM_GRACE_MS)
        return
      }
      clearTimeout(reopenTimer)
      reopenTimer = undefined
      const current = source
      source = null
      dashboardLive.connected(false)
      current?.close()
    }

    // A tab opened or restored in the background never fires visibilitychange (#1782).
    const armHiddenTimer = (): void => {
      if (document.visibilityState === 'hidden') hiddenTimer ??= setTimeout(releaseWhileHidden, HIDDEN_STREAM_GRACE_MS)
    }

    // Skip whatever backoff is running (ours or the browser's own EventSource retry) and reopen
    // now; the `open` reconciles, or the timer in `reconcileOnReopen` does if the stream stays down.
    const reconnectNow = (): void => {
      if (disposed) return
      clearTimeout(reopenTimer)
      reopenTimer = undefined
      reconcileOnReopen()
      connect()
    }

    const streamUntrusted = (): boolean =>
      !source || source.readyState === CLOSED || Date.now() - lastFrameAt > RETURN_SILENCE_MS

    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        armHiddenTimer()
        return
      }
      clearTimeout(hiddenTimer)
      hiddenTimer = undefined
      // The phone-in-a-pocket case: mobile browsers freeze background tabs, so the stream may have
      // been dead for an hour with no error handler ever running. Whatever is on screen right now
      // is what the reader is about to trust, so ask the server before they read it. A stream
      // silent past a ping is not trusted to recover on its own schedule.
      if (streamUntrusted()) {
        reconnectNow()
        return
      }
      reconcileNow()
    }

    // A window refocused without ever being hidden (a laptop woke, another app covered it). A live
    // stream costs nothing here; a silent one is replaced and reconciles on open.
    const onFocus = (): void => {
      if (document.visibilityState === 'visible' && streamUntrusted()) reconnectNow()
    }

    // The network came back (a Wi-Fi handover, airplane mode off): don't wait out a backoff.
    const onOnline = (): void => {
      if (source?.readyState === OPEN && dashboardLive.isConnected()) return
      reconnectNow()
    }

    const unregisterReconnect = connectionStatus.setReconnect(() => {
      reconnectNow()
      reconnectTopics()
      void queryClient.invalidateQueries({ queryKey: queryKeys.health })
    })

    const onPageHide = (): void => {
      // Full navigation away. React never unmounts for those — the document goes to the
      // back/forward cache still holding this socket, and six cached documents exhaust the
      // browser's per-origin connection pool: the *next* page load then hangs waiting for a
      // free socket. Close eagerly; pageshow reopens if the document ever comes back.
      clearTimeout(reopenTimer)
      reopenTimer = undefined
      const current = source
      source = null
      dashboardLive.connected(false)
      current?.close()
    }

    const onPageShow = (event: PageTransitionEvent): void => {
      // Only a bfcache restore (`persisted`) finds this document alive with its stream closed
      // by onPageHide; on a normal load this effect just ran and the stream is fresh.
      if (!event.persisted) return
      reconcileOnReopen()
      connect()
      armHiddenTimer()
    }

    // Only while the tab is visible: a hidden tab is legitimately throttled into silence, and
    // `onVisibilityChange` above already reconciles and reopens on return. This catches the case
    // that cannot — a socket still reported OPEN that has silently stopped delivering.
    livenessTimer = setInterval(() => {
      if (disposed || document.visibilityState !== 'visible') return
      if (!dashboardLive.isConnected() && reconciliationDepth === 0 && Date.now() - lastReconcileAt >= POLL_WHILE_DOWN_MS) reconcileNow()
      if (Date.now() - lastFrameAt <= STALE_MS) return
      connectionStatus.failedAttempt()
      clearTimeout(reopenTimer)
      reopenTimer = undefined
      connect()
    }, LIVENESS_CHECK_MS)

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onFocus)
    window.addEventListener('online', onOnline)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    connect()
    armHiddenTimer()

    return () => {
      disposed = true
      clearTimeout(reopenTimer)
      clearTimeout(reopenReconcileTimer)
      clearInterval(livenessTimer)
      clearTimeout(probeTimer)
      clearTimeout(hiddenTimer)
      dashboardLive.connected(false)
      clearTimeout(dashboardTimer); clearTimeout(dashboardMax)
      clearTimeout(lifecycleTimer); clearTimeout(lifecycleMaxTimer); lifecycleScopes.clear()
      runsIndexRefresher.cancel()
      unknownRunFetcher.cancel()
      inactiveProjectRefresher.cancel()
      runEventBatcher.cancel()
      pendingTodos.clear()
      pendingProviderRows = []
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('online', onOnline)
      unregisterReconnect()
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      // Explicit: an EventSource keeps its socket (and its retry loop) alive on its own, so a
      // dropped reference leaks a connection per remount, and StrictMode remounts every effect.
      const current = source
      source = null
      dashboardLive.connected(false)
      current?.close()
    }
  }, [queryClient, usage, url])
}

const UsageContext = createContext<UsageStore | null>(null)

/**
 * Mounts the global stream and publishes the live usage map.
 *
 * Must sit inside `QueryClientProvider` (it patches that cache) and be rendered exactly once.
 */
export function GlobalEventsProvider({ children }: { children: ReactNode }) {
  // One store per provider instance, created lazily: a module-level singleton would let one test's
  // ticks bleed into the next, and StrictMode's double-invoked render still yields exactly one.
  const [usage] = useState(createUsageStore)
  useGlobalEvents(usage)
  // The ONE session-long `health` topic subscription (queries.ts): here, at the root that is
  // mounted for the app's whole life, so health stays live continuously instead of flapping with
  // the lifecycles of the ~15 `useHealth` readers below.
  useHealthSubscription()
  // The same, for the Questions badge (spec 2026-11-17-questions-inbox § Counts).
  useQuestionsSubscription()
  return <UsageContext.Provider value={usage}>{children}</UsageContext.Provider>
}

/**
 * The live `{runId → usage}` map. Re-renders the caller on each ~2 s tick and nothing else.
 *
 * Empty outside a provider rather than a throw: "no samples yet" is a real, expected state (it is
 * what every idle cockpit reports), so a component rendered without the stream sees the same
 * nothing it would see before the first tick instead of crashing a tree over telemetry.
 */
export function useUsage(): Record<string, ProcessUsage> {
  const store = useContext(UsageContext)
  return useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    store ? store.get : getEmptyUsage,
    getEmptyUsage,
  )
}

/**
 * One run's live sample.
 *
 * Selected inside the store subscription rather than by reading the whole map, so a row only
 * re-renders when its own sample is replaced: a tick that carries nothing about this run (it
 * finished, it never had a process) leaves the selected value `undefined` — identical, so React
 * bails out — while `useUsage()` would hand it a new map object every tick.
 */
export function useRunUsage(runId: string | undefined): ProcessUsage | undefined {
  const store = useContext(UsageContext)
  const get = store ? store.get : getEmptyUsage
  return useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    () => (runId ? get()[runId] : undefined),
    () => undefined,
  )
}

const noopSubscribe = (): (() => void) => () => undefined
const getEmptyUsage = (): Record<string, ProcessUsage> => EMPTY_USAGE

/** A subject answer with its run's listing replaced (the frame is the WHOLE listing). */
function patchSubjectListing(answer: ArtifactsBySubjectResponse, listing: RunArtifactsResponse): ArtifactsBySubjectResponse {
  if (answer.run === null) return answer
  const { versions: _old, ...rest } = answer
  return { ...rest, artifacts: listing.artifacts, truncated: listing.truncated, ...(listing.versions ? { versions: listing.versions } : {}) }
}
