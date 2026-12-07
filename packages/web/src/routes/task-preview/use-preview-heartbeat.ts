import { useEffect } from 'react'

import { sendPreviewHeartbeat } from '@/api/client'

/** Well inside the server's five-minute window (`MIRROR_RECENT_MS`), so one lost beat is harmless. */
export const PREVIEW_HEARTBEAT_MS = 60_000

/**
 * Tell the server the Preview shows `url` (a loopback `http://` address, or null for none), so the
 * idle process stop spares the dev server behind it (PR #2657 review, finding 2). Beats on open, on
 * a new address and every minute while the tab is visible; fire-and-forget. `runId` names the task
 * whose server it is, so another task serving the same port is not spared too.
 */
export function usePreviewHeartbeat(url: string | null, runId?: string): void {
  useEffect(() => {
    if (url === null || !url.startsWith('http://')) return
    const beat = () => {
      if (document.visibilityState === 'hidden') return
      // Any failure, a synchronous one included, is ignored: a missed beat only shortens the grace.
      void Promise.resolve()
        .then(() => sendPreviewHeartbeat(runId ? { url, runId } : { url }))
        .catch(() => {})
    }
    beat()
    const timer = setInterval(beat, PREVIEW_HEARTBEAT_MS)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') beat()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [url, runId])
}
