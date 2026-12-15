import { useEffect, useRef } from 'react'

/**
 * #1286: tells the host the {@link DiffHandle} behind `viewRef` is usable — true after the
 * renderer (lazy engine or fallback) mounts, false when it goes away. A plain module, not in the
 * lazy engine chunk, so the fallback can share it.
 */
export function useDiffReady(onReady: ((ready: boolean) => void) | undefined): void {
  const latest = useRef(onReady)
  latest.current = onReady
  useEffect(() => {
    latest.current?.(true)
    return () => latest.current?.(false)
  }, [])
}
