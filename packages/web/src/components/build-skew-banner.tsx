import { useQueryClient } from '@tanstack/react-query'
import { RefreshCwIcon } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { getHealth, getSelfUpdate } from '@/api/client'
import { useCancelScheduledSelfUpdate, useHealth, useRestartCezar, useSelfUpdate, workspaceQueryKeys } from '@/api/queries'
import { describeRestartBlockers } from '@/components/self-update-when-idle'
import { Button } from '@/components/ui/button'
import { buildReloadWarning, buildSkew, reloadUpdatedPage, subscribeBuildSkew, type BuildSkew } from '@/lib/build-identity'

function inDesktopApp(): boolean {
  return typeof window !== 'undefined' && ('__CEZ_DESKTOP__' in window || !!document.documentElement.dataset.cezDesktop)
}

/** Shared restart state + comeback-and-reload polling for both skew banners (local, mobile relay and managed hosted). */
function useBannerRestart() {
  const status = useSelfUpdate()
  const restart = useRestartCezar()
  const cancel = useCancelScheduledSelfUpdate()
  const queryClient = useQueryClient()
  const data = status.data
  const active = data?.canSelfUpdate ? data.installed.find((v) => v.active) : undefined
  const blockers = data?.restartBlockers ?? []
  const busy = blockers.length > 0
  const scheduled = !!data?.scheduled
  const jobActive = data?.job?.status === 'running' || (data?.job?.status === 'restarting' && (!scheduled || !busy))
  const [waitingForRestart, setWaitingForRestart] = useState(false)
  const [comeback, setComeback] = useState<'idle' | 'waiting' | 'back' | 'timeout'>('idle')
  const baselineVersion = useRef<string | null>(null)
  const restarting = (restart.isPending && !restart.variables?.whenIdle) || jobActive || waitingForRestart
  const pending = restart.isPending || scheduled || restarting || comeback === 'waiting' || comeback === 'back'
  const jobError = data?.job?.status === 'failed' ? data.job.error : undefined
  const errorMessage = restart.error?.message ?? cancel.error?.message ?? jobError ?? null

  useEffect(() => {
    if (jobActive && !waitingForRestart) {
      baselineVersion.current = data?.version ?? null
      setWaitingForRestart(true)
    }
  }, [jobActive, waitingForRestart, data?.version])

  useEffect(() => {
    if (!waitingForRestart) return
    let cancelled = false
    let timer: number | undefined
    const startedAt = Date.now()
    setComeback('waiting')
    const back = () => {
      if (cancelled) return
      setComeback('back')
      timer = window.setTimeout(() => {
        if (!cancelled) window.location.reload()
      }, 400)
    }
    const tick = async () => {
      if (cancelled) return
      try {
        const health = await getHealth()
        if (baselineVersion.current && health.version !== baselineVersion.current) return back()
        const fresh = await getSelfUpdate().catch(() => null)
        if (fresh?.job?.status === 'failed') {
          queryClient.setQueryData(workspaceQueryKeys.selfUpdate, fresh)
          setWaitingForRestart(false)
          setComeback('idle')
          return
        }
        if (fresh && !fresh.job) return back()
      } catch {
        // Down between the two processes — expected while cezar restarts.
      }
      if (cancelled) return
      if (Date.now() - startedAt > 90_000) {
        setWaitingForRestart(false)
        setComeback('timeout')
        return
      }
      timer = window.setTimeout(tick, 1_000)
    }
    timer = window.setTimeout(tick, 1_500)
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [waitingForRestart, queryClient])

  const statusMessage = comeback === 'back'
    ? 'Back — reloading…'
    : comeback === 'timeout'
      ? 'Restart took too long — reload the page by hand.'
      : scheduled && busy
        ? `Waiting for ${describeRestartBlockers(blockers)} to finish, then it restarts. New tasks wait until then.`
        : pending
          ? 'Restarting…'
          : null

  return {
    active,
    busy,
    scheduled,
    restarting,
    pending,
    comeback,
    errorMessage,
    statusMessage,
    cancelPending: cancel.isPending,
    restartNowPending: restart.isPending && !restart.variables?.whenIdle,
    triggerRestart: () => {
      setComeback('idle')
      restart.mutate({ whenIdle: busy })
    },
    restartNow: () => {
      setComeback('idle')
      restart.mutate({ whenIdle: false })
    },
    cancel: () => cancel.mutate(),
  }
}

/** The cockpit and the server it talks to come from different builds (lib/build-identity.ts). */
export function BuildSkewBanner() {
  const skew = useSyncExternalStore(subscribeBuildSkew, buildSkew, () => null)
  if (!skew) return null
  return <BuildSkewBannerView skew={skew} />
}

/** The banner for a known skew; exported for design scenarios. */
export function BuildSkewBannerView({ skew }: { skew: BuildSkew }) {
  return (
    <div
      role="status"
      data-slot="build-skew-banner"
      data-skew={skew}
      className="flex min-h-9 flex-wrap items-center gap-2 border-b border-border bg-warning/10 px-4 py-1 text-sm text-foreground"
    >
      <RefreshCwIcon aria-hidden="true" className="size-4 shrink-0 text-warning" />
      {skew === 'server' ? <RestartServer /> : <ReloadPage />}
    </div>
  )
}

function ReloadPage() {
  const [pending, setPending] = useState(false)
  const [reloadError, setReloadError] = useState(buildReloadWarning)
  const inFlight = useRef(false)
  const restart = useBannerRestart()
  useEffect(() => {
    if (!pending) return
    const timer = window.setTimeout(() => {
      inFlight.current = false
      setPending(false)
      setReloadError('Refresh did not finish. Check your connection and try again. In CezarBot, close and reopen this server if it continues.')
    }, 30_000)
    return () => window.clearTimeout(timer)
  }, [pending])
  const reload = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    setReloadError(null)
    try {
      await reloadUpdatedPage()
    } catch (cause) {
      inFlight.current = false
      setPending(false)
      setReloadError(cause instanceof Error && cause.message.startsWith('The updated cockpit')
        ? cause.message
        : 'Cannot reach cezar to refresh. Check your connection, wait for the computer to reconnect, then try again.')
    }
  }
  const error = restart.errorMessage ?? reloadError
  const reloadingBlocked = pending || restart.restarting || restart.comeback === 'waiting' || restart.comeback === 'back'
  return (
    <>
      <span className="min-w-0">
        New version ready.<span className="text-muted-foreground"> Refresh to load it.</span>
        {restart.statusMessage ? (
          <span className="text-muted-foreground" data-slot="restart-pending"> {restart.statusMessage}</span>
        ) : null}
        {error ? <span role="alert" className="text-destructive"> {error}</span> : null}
      </span>
      <span className="ml-auto flex flex-wrap items-center gap-2">
        {restart.active && restart.scheduled && restart.busy && !restart.restarting ? (
          <>
            <Button size="sm" variant="outline" disabled={restart.restartNowPending} onClick={restart.restartNow}>
              Restart now
            </Button>
            <Button size="sm" variant="ghost" disabled={restart.cancelPending} onClick={restart.cancel}>
              Cancel
            </Button>
          </>
        ) : restart.active && !restart.pending ? (
          <Button size="sm" variant="ghost" disabled={pending} onClick={restart.triggerRestart}>
            {restart.busy ? 'Restart when idle' : 'Restart cezar'}
          </Button>
        ) : null}
        <Button size="sm" variant="outline" disabled={reloadingBlocked} onClick={() => void reload()}>
          {pending ? 'Refreshing…' : 'Refresh'}
        </Button>
      </span>
    </>
  )
}

function RestartServer() {
  const capabilities = useHealth().data?.capabilities
  const restart = useBannerRestart()
  return (
    <>
      <span className="min-w-0">
        Restart to update.
        {restart.active ? (
          restart.statusMessage ? (
            <span className="text-muted-foreground" data-slot="restart-pending"> {restart.statusMessage}</span>
          ) : null
        ) : (
          <span className="text-muted-foreground">
            {capabilities?.localHandoff === false ? (
              <> Run <code>cezar server-deploy</code> on the host to reload the service.</>
            ) : inDesktopApp() ? (
              ' Quit and reopen the app.'
            ) : (
              <> Stop <code>cezar</code> and start it again.</>
            )}
          </span>
        )}
        {restart.errorMessage ? <span role="alert" className="text-destructive"> {restart.errorMessage}</span> : null}
      </span>
      {restart.active && !restart.pending ? (
        <Button size="sm" variant="outline" className="ml-auto" onClick={restart.triggerRestart}>
          {restart.busy ? 'Restart when idle' : 'Restart'}
        </Button>
      ) : null}
      {restart.active && restart.scheduled && restart.busy && !restart.restarting ? (
        <span className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" disabled={restart.restartNowPending} onClick={restart.restartNow}>
            Restart now
          </Button>
          <Button size="sm" variant="ghost" disabled={restart.cancelPending} onClick={restart.cancel}>
            Cancel
          </Button>
        </span>
      ) : null}
    </>
  )
}
