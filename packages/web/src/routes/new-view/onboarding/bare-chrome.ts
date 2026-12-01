import { useEffect, useSyncExternalStore } from 'react'

/**
 * Onboarding's bare chrome (prototype `render()` with no workspace: `.app.nosidebar`): while a
 * first-run or first-visit screen is mounted the shell drops its sidebar and the phone tab bar, and
 * the screen draws the lockup and footer itself. The full sidebar returns once onboarding ends.
 */
let holders = 0
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((listener) => listener())

/** Mount inside an onboarding screen: the shell goes bare until it unmounts. */
export function useHoldBareChrome(on = true): void {
  useEffect(() => {
    if (!on) return
    holders += 1
    emit()
    return () => {
      holders -= 1
      emit()
    }
  }, [on])
}

/** Read by the shell: true while any onboarding screen holds the bare chrome. */
export function useBareChrome(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => holders > 0,
    () => false,
  )
}
