import { useCallback, useEffect, useState, type ReactNode } from 'react'

import { LinesSkeleton, LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

/** After this long a wait reads "Still loading… Retry" instead of a skeleton (item-845533). */
export const STILL_LOADING_MS = 8_000

/**
 * The feedback every "open a question" entry point shares: `slow` turns true once `loading`
 * has lasted `afterMs`, and `retry` runs `onRetry` and starts the wait over.
 */
export function useOpenFeedback(loading: boolean, onRetry?: () => unknown, afterMs = STILL_LOADING_MS) {
  const [attempt, setAttempt] = useState(0)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (!loading) return
    const timer = setTimeout(() => setSlow(true), afterMs)
    return () => clearTimeout(timer)
  }, [loading, afterMs, attempt])
  const retry = useCallback(() => {
    setAttempt((count) => count + 1)
    void onRetry?.()
  }, [onRetry])
  return { slow: loading && slow, retry }
}

/** The calm line that replaces a skeleton after the wait ran long. */
export function StillLoading({ onRetry, message, className }: { onRetry: () => void; message?: string; className?: string }) {
  return (
    <div role="status" data-slot="still-loading" className={cn('flex flex-wrap items-center justify-center gap-3 py-3 text-ui text-muted-foreground', className)}>
      <span>{message ?? 'Still loading…'}</span>
      <Button type="button" size="sm" variant="outline" onClick={onRetry} data-slot="still-loading-retry">Retry</Button>
    </div>
  )
}

/** Shown from the first frame while a question opens: a card-shaped skeleton, then Retry. */
export function OpeningQuestion({ onRetry, className }: { onRetry?: () => unknown; className?: string }) {
  const { slow, retry } = useOpenFeedback(true, onRetry)
  if (slow) return <StillLoading onRetry={retry} className={cn('rounded-2xl border border-border', className)} />
  return (
    <LoadingState label="Opening question…" delayMs={0} data-slot="question-opening" className={cn('flex flex-col gap-3 rounded-2xl border border-border p-4', className)}>
      <Skeleton className="h-4 w-1/3" />
      <LinesSkeleton lines={3} />
      <div className="flex gap-2"><Skeleton className="h-8 w-24" /><Skeleton className="h-8 w-24" /></div>
    </LoadingState>
  )
}

/** A full-screen wait for a link that is still resolving (the island deep link), with the same Retry. */
export function OpeningScreen({ label, onRetry }: { label: string; onRetry?: () => unknown }) {
  const { slow, retry } = useOpenFeedback(true, onRetry)
  if (slow) return <div className="flex min-h-full flex-1 items-center justify-center p-6"><StillLoading onRetry={retry} /></div>
  return (
    <LoadingState label={label} delayMs={0} data-slot="opening-screen" className="flex min-h-full flex-1 items-center justify-center gap-2 p-6 text-ui text-muted-foreground">
      <Spinner className="size-5" /><span aria-hidden="true">{label}</span>
    </LoadingState>
  )
}

/** A button-shaped "Opening…" in place of the control that was just clicked: busy and disabled. */
export function OpeningButton({ children = 'Opening…', className }: { children?: ReactNode; className?: string }) {
  return (
    <Button type="button" size="sm" variant="outline" disabled aria-busy="true" data-slot="opening-button" className={cn('shrink-0', className)}>
      <Spinner aria-hidden="true" />{children}
    </Button>
  )
}
