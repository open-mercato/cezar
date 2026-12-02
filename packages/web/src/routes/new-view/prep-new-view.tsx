import { BellIcon, CheckCircle2Icon, SparklesIcon, TriangleAlertIcon, XIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'

import { useCreateManager } from '@/api/managers'
import {
  useApplySort,
  useSetupPlan,
  useSortJobEvents,
  useSortState,
  useStartSort,
} from '@/api/new-view-setup'
import { useHealth } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { notificationSupport } from '@/lib/notifications'

import { NEW_VIEW_HOME, workspacePath } from './paths'
import { SortAccountSelect, SortProgressStream } from './sort-progress'
import { useSwitchView } from './view-preference'

// Lightweight module store so Classic's "Try the new view" entry, rail icon, and banner open the one dialog.
const listeners = new Set<(open: boolean) => void>()
let prepOpen = false

export function setPrepModalOpen(open: boolean): void {
  prepOpen = open
  for (const fn of listeners) fn(open)
}

export function openPrepModal(): void {
  setPrepModalOpen(true)
}

function usePrepModalOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(prepOpen)
  useEffect(() => {
    setOpen(prepOpen)
    listeners.add(setOpen)
    return () => { listeners.delete(setOpen) }
  }, [])
  return [open, setPrepModalOpen]
}

/** Shared Switch handler: applies the ready grouping as-is (creating "All projects" if needed) and enters the new view. */
export function useApplyAndSwitch() {
  const plan = useSetupPlan()
  const sort = useSortState()
  const apply = useApplySort()
  const createManager = useCreateManager()
  const switchView = useSwitchView()
  const navigate = useNavigate()
  const madeWorkspace = useRef<string | null>(null)
  const inFlight = useRef(false)
  const [busy, setBusy] = useState(false)

  const switchNow = useCallback(async () => {
    if (inFlight.current) return
    const proposal = sort.data?.proposal
    const setupPlan = plan.data
    if (!proposal || !setupPlan) {
      setPrepModalOpen(false)
      switchView('new')
      return
    }
    inFlight.current = true
    setBusy(true)
    try {
      const seen = (projectId: string) =>
        setupPlan.workspaces.some((w) => w.managerId && (w.projects === 'all' || w.projects.includes(projectId)))
      const needsWorkspace =
        proposal.items.some((i) => i.managerId === null) ||
        (proposal.earlier > 0 && setupPlan.found.projects.some((p) => p.tasks > 0 && !seen(p.id)))
      let newWorkspaceId: string | undefined
      if (needsWorkspace) {
        madeWorkspace.current ??= (await createManager.mutateAsync({ name: 'All projects', instructions: '', projects: 'all' })).id
        newWorkspaceId = madeWorkspace.current
      }
      const res = await apply.mutateAsync(newWorkspaceId)
      setPrepModalOpen(false)
      switchView('new')
      const firstId = res.created[0]?.managerId ?? newWorkspaceId
      if (firstId) void navigate(workspacePath(firstId), { replace: true })
      else void navigate(NEW_VIEW_HOME, { replace: true })
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not switch to the new view. Try again.', { tone: 'danger' })
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }, [apply, createManager, navigate, plan.data, sort.data?.proposal, switchView])

  return { switchNow, busy }
}

/** Current background preparation state for Classic entry points (`idle | running | ready | failed | none`). */
export function usePrepState() {
  const plan = useSetupPlan()
  const pending = plan.data?.status === 'pending'
  const sort = useSortState(pending)
  const job = sort.data?.job
  const proposal = sort.data?.proposal
  // Stream SSE whenever a sort is running so the banner pops up the moment it finishes.
  useSortJobEvents(pending && job?.status === 'running')

  if (!pending) return { status: 'none' as const, sort, plan }
  if (job?.status === 'running') return { status: 'running' as const, job, sort, plan }
  if (job?.status === 'failed' || (proposal?.source === 'project' && proposal.fallback === 'failed')) {
    return { status: 'failed' as const, job, proposal, sort, plan }
  }
  if (job?.status === 'ready' || (proposal && !(proposal.source === 'project' && proposal.fallback === 'failed'))) {
    return { status: 'ready' as const, job, proposal, sort, plan }
  }
  return { status: 'idle' as const, job, sort, plan }
}

function requestBrowserNotificationPermission(): void {
  if (notificationSupport() !== 'default') return
  const N = (globalThis as { Notification?: { requestPermission?: () => Promise<NotificationPermission> } }).Notification
  try {
    void N?.requestPermission?.()?.catch?.(() => undefined)
  } catch {
    // Some browsers reject permission calls outside user gestures; degrade quietly.
  }
}

function fireBrowserPrepNotification(title: string, body: string): void {
  if (notificationSupport() !== 'granted') return
  const N = (globalThis as { Notification?: typeof Notification }).Notification
  if (typeof N !== 'function') return
  try {
    const notice = new N(title, { body, tag: 'cezar-new-view-prep' })
    notice.onclick = () => {
      window.focus?.()
      notice.close()
    }
  } catch {
    // Non-fatal: the in-app banner and toast already surface completion.
  }
}

/**
 * Quiet banner at the top of Classic once preparation has something to say (prototype `prepBanner`, #uc=prep / #uc=prep-fail).
 * Also delivers the in-app toast and browser notification when a running sort settles in the background.
 */
export function PrepBanner() {
  const prep = usePrepState()
  const { switchNow, busy } = useApplyAndSwitch()
  const systemHandlesOsNotify = useHealth().data?.capabilities.managerSystemNotifications === true
  const prevStatusRef = useRef(prep.status)

  useEffect(() => {
    const prev = prevStatusRef.current
    prevStatusRef.current = prep.status
    if (prev !== 'running') return
    if (prep.status === 'ready') {
      if (!prepOpen) toast('Your new view is ready. Click Switch in the top banner when you’re ready.')
      if (!systemHandlesOsNotify) {
        fireBrowserPrepNotification('Your new view is ready', 'Your work is grouped into goals. Switch in cezar whenever you’re ready.')
      }
    } else if (prep.status === 'failed') {
      const failure = prep.job?.failure ?? prep.proposal?.failure
      const who = failure?.accountLabel ? `${failure.accountLabel}: ` : ''
      const why = failure?.reason ?? 'The sort stopped before finishing.'
      if (!prepOpen) toast(`Preparing your new view stopped: ${who}${why}`, { tone: 'danger' })
      if (!systemHandlesOsNotify) {
        fireBrowserPrepNotification('Preparing your new view stopped', `${who}${why}`)
      }
    }
  }, [prep.status, prep.job?.failure, prep.proposal?.failure, systemHandlesOsNotify])

  if (prep.status === 'ready') {
    return (
      <div
        role="status"
        data-slot="prep-banner-ready"
        className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-4 py-2 text-ui"
      >
        <SparklesIcon className="size-3.5 shrink-0 text-violet" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <b className="font-semibold text-foreground">Your new view is ready.</b>{' '}
          <span className="text-muted-foreground">Your work, grouped into goals.</span>
        </span>
        <Button type="button" size="sm" onClick={() => void switchNow()} disabled={busy} data-slot="prep-banner-switch">
          {busy ? 'Switching…' : 'Switch'}
        </Button>
      </div>
    )
  }

  if (prep.status === 'failed') {
    const failure = prep.job?.failure ?? prep.proposal?.failure
    const who = failure?.accountLabel ? `${failure.accountLabel}: ` : ''
    const why = failure?.reason ?? 'The sort stopped before finishing.'
    return (
      <div
        role="status"
        data-slot="prep-banner-fail"
        className="flex flex-wrap items-center gap-2 border-b border-border bg-pending/10 px-4 py-2 text-ui"
      >
        <TriangleAlertIcon className="size-3.5 shrink-0 text-pending-strong" aria-hidden="true" />
        <span className="min-w-0 flex-1 text-foreground">
          Preparing your new view stopped: {who}{why}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={() => openPrepModal()} data-slot="prep-banner-retry">
          Try again
        </Button>
      </div>
    )
  }

  return null
}

/**
 * Small dialog over Classic for preparing the new view in the background (prototype `prepModal`, #uc=prep & #uc=prep-fail).
 * Closing it keeps the server-side sort running in the background; reopening shows live progress again.
 */
export function PrepNewViewDialog() {
  const [open, setOpen] = usePrepModalOpen()
  const prep = usePrepState()
  const startSort = useStartSort()
  const { switchNow, busy } = useApplyAndSwitch()
  const [pickedAccountId, setPickedAccountId] = useState<string | undefined>(undefined)
  const [error, setError] = useState('')

  useSortJobEvents(open && prep.status === 'running')

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])

  if (!open) return null

  const data = prep.sort.data
  const accounts = data?.ai.accounts ?? []
  const effectiveAccountId =
    (pickedAccountId && accounts.some((a) => a.id === pickedAccountId && a.available) ? pickedAccountId : undefined)
    ?? data?.ai.selectedAccountId
    ?? accounts.find((a) => a.available)?.id
  const canTryAi = Boolean(data?.ai.available || effectiveAccountId)
  const itemCount = data?.count ?? 0
  const goalCount = prep.proposal?.goals.filter((g) => g.itemIds.length > 0).length ?? prep.job?.goals.length ?? 0

  const begin = async () => {
    setError('')
    try {
      await startSort.mutateAsync(
        canTryAi && effectiveAccountId ? { mode: 'ai', accountId: effectiveAccountId } : canTryAi ? 'ai' : 'project',
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start sorting. Try again.')
    }
  }

  const closeAndNotify = () => {
    requestBrowserNotificationPermission()
    setOpen(false)
    toast('We’ll notify you when your new view is ready.')
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-12 md:pt-20"
      onClick={() => setOpen(false)}
      data-slot="prep-modal-scrim"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Preparing your new view"
        data-slot="prep-modal"
        className="w-full max-w-[560px] overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-border px-5 py-3.5">
          <h3 className="min-w-0 flex-1 truncate text-[16px] font-semibold text-foreground">Preparing your new view</h3>
          {prep.status === 'running' ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={closeAndNotify}
              data-slot="prep-close-notify"
              className="shrink-0 gap-1.5"
            >
              <BellIcon className="size-3.5" aria-hidden="true" />
              Close, notify me
            </Button>
          ) : null}
          <button
            type="button"
            aria-label="Close"
            onClick={() => setOpen(false)}
            data-slot="prep-close"
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <XIcon className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="nvob px-5 py-4">
          {prep.status === 'running' && prep.job ? (
            <div className="flex flex-col gap-3">
              <div
                data-slot="prep-close-hint"
                className="flex items-start gap-2.5 rounded-xl border border-violet/30 bg-violet/10 px-3.5 py-2.5 text-ui leading-snug text-foreground"
              >
                <BellIcon className="mt-0.5 size-4 shrink-0 text-violet" aria-hidden="true" />
                <p>
                  <b className="font-semibold">This takes a few minutes.</b>{' '}
                  You can close this window and keep working — we’ll notify you when your new view is ready.
                </p>
              </div>
              <SortProgressStream job={prep.job} compact footerNote="" />
            </div>
          ) : prep.status === 'ready' ? (
            <div className="flex flex-col gap-3">
              <p className="flex items-start gap-2 text-ui text-foreground" data-slot="prep-ready">
                <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success-strong" aria-hidden="true" />
                <span>
                  <b className="font-semibold">Ready.</b> {itemCount} tasks and routines in {goalCount} {goalCount === 1 ? 'goal' : 'goals'}.
                </span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" onClick={() => void switchNow()} disabled={busy} data-slot="prep-switch-panel">
                  {busy ? 'Switching…' : 'Switch to the new view'}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)} data-slot="prep-later">
                  Later
                </Button>
              </div>
              <p className="text-meta text-muted-foreground">
                You can rename, merge or move anything later, in the new view. Classic stays one click away.
              </p>
            </div>
          ) : prep.status === 'failed' ? (
            <div className="flex flex-col gap-3">
              {(() => {
                const failure = prep.job?.failure ?? prep.proposal?.failure
                return (
                  <p className="flex items-start gap-2 text-ui text-foreground" data-slot="prep-err">
                    <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-pending-strong" aria-hidden="true" />
                    <span>
                      <b className="font-semibold">It stopped.</b>{' '}
                      {failure?.accountLabel ? `${failure.accountLabel}: ` : ''}
                      {failure?.reason ?? 'A previous sort attempt did not finish.'} Nothing was changed.
                    </span>
                  </p>
                )
              })()}
              {error ? <p className="text-meta text-danger-strong" role="alert">{error}</p> : null}
              <div className="flex flex-wrap items-center gap-2.5">
                <SortAccountSelect
                  accounts={accounts}
                  selectedId={effectiveAccountId}
                  onSelect={setPickedAccountId}
                  disabled={startSort.isPending}
                  prefix=""
                  onManageAgents={() => setOpen(false)}
                />
                <Button type="button" size="sm" onClick={() => void begin()} disabled={startSort.isPending || !canTryAi} data-slot="prep-retry">
                  {startSort.isPending ? 'Starting…' : 'Try again'}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-ui text-muted-foreground">
                cezar reads your {itemCount} tasks and routines and groups them into goals. It runs in the background; Classic stays as it is.
              </p>
              {error ? <p className="text-meta text-danger-strong" role="alert">{error}</p> : null}
              <div className="flex flex-wrap items-center gap-2.5">
                <SortAccountSelect
                  accounts={accounts}
                  selectedId={effectiveAccountId}
                  onSelect={setPickedAccountId}
                  disabled={startSort.isPending}
                  prefix=""
                  onManageAgents={() => setOpen(false)}
                />
                <Button type="button" size="sm" onClick={() => void begin()} disabled={startSort.isPending} data-slot="prep-start">
                  {startSort.isPending ? 'Starting…' : canTryAi ? 'Start' : 'Group by project'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
