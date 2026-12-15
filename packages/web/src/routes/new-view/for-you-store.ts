/**
 * For you's browser state (item-a18b49, spec 2026-12-10-for-you § Since you looked): the digest's
 * mark, its fold, the handled line's fold and local Try it verdicts, all surviving a reload.
 */
import { useEffect, useSyncExternalStore } from 'react'

import type { LocalVerdict } from './for-you-model'

export const FOR_YOU_KEY = 'cez.forYou'

export interface ForYouState {
  /** When the user last LEFT For you; the next visit's digest starts here. */
  mark?: string | undefined
  /** The digest's start for the current visit (the mark when it began). */
  since?: string | undefined
  /** On the page now; a reload mid-read keeps `since` instead of moving it. */
  inside: boolean
  fold: boolean
  handled: boolean
  verdicts: Record<string, LocalVerdict>
}

const DEFAULT: ForYouState = { inside: false, fold: true, handled: false, verdicts: {} }

function read(): ForYouState {
  try {
    const raw = globalThis.localStorage?.getItem(FOR_YOU_KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<ForYouState>) : {}
    return {
      ...DEFAULT,
      ...(typeof parsed.mark === 'string' ? { mark: parsed.mark } : {}),
      ...(typeof parsed.since === 'string' ? { since: parsed.since } : {}),
      inside: parsed.inside === true,
      fold: parsed.fold !== false,
      handled: parsed.handled === true,
      verdicts: parsed.verdicts && typeof parsed.verdicts === 'object' ? parsed.verdicts : {},
    }
  } catch {
    return DEFAULT
  }
}

let state: ForYouState | null = null
const listeners = new Set<() => void>()

export function forYouState(): ForYouState {
  state ??= read()
  return state
}

export function updateForYou(change: (current: ForYouState) => Partial<ForYouState>): void {
  state = { ...forYouState(), ...change(forYouState()) }
  try {
    globalThis.localStorage?.setItem(FOR_YOU_KEY, JSON.stringify(state))
  } catch {
    // Private mode: it lasts this visit.
  }
  for (const listener of listeners) listener()
}

/** Tests start over. */
export function resetForYouState(): void {
  state = null
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useForYouState(): ForYouState {
  return useSyncExternalStore(subscribe, forYouState, forYouState)
}

const startOfToday = (now: Date) => new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()

/** The digest's start: the mark of the last visit, else the start of today. */
export function digestSince(current: ForYouState, now: Date = new Date()): string {
  return current.since ?? current.mark ?? startOfToday(now)
}

export function enterForYou(): void {
  const current = forYouState()
  if (current.inside) return
  updateForYou(() => ({ inside: true, since: current.mark }))
}

export function leaveForYou(now: Date = new Date()): void {
  if (!forYouState().inside) return
  updateForYou(() => ({ inside: false, mark: now.toISOString() }))
}

/**
 * The mark moves when the user LEAVES (unmount, which is every route change), never on arrival.
 * The leave waits a tick so a remount (StrictMode, a re-keyed route) does not count as one.
 */
export function useForYouVisit(): void {
  useEffect(() => {
    clearTimeout(pendingLeave)
    enterForYou()
    return () => {
      pendingLeave = setTimeout(() => leaveForYou(), 0)
    }
  }, [])
}
let pendingLeave: ReturnType<typeof setTimeout> | undefined
