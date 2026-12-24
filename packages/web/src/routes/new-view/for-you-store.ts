/**
 * For you's browser state (spec 2026-12-18-for-you-next-up): the briefing's mark, Later, the card in
 * focus and what the user did here today, all surviving a reload.
 */
import { useEffect, useSyncExternalStore } from 'react'

import type { ForYouKind } from '@open-mercato/cezar-api-client'

export const FOR_YOU_KEY = 'cez.forYou'

/** One thing the user did from For you. Kept for today's calm state; a history view can read it later. */
export interface ActedEntry {
  key: string
  /** The item's `since`: a re-raised ask with the same key is a new ask. */
  since: string
  kind: ForYouKind
  title: string
  /** "Merged", "Answered: On the CDN", "Handed to Ada". */
  what: string
  at: string
  goal?: { workspaceId: string; goalId: string; title: string } | undefined
  /** The item's workspace, goal or not: a workspace's own progress counts it. */
  workspaceId?: string | undefined
  messageId?: string | undefined
}

export interface ForYouState {
  /** When the user last LEFT For you; the next visit's briefing starts here. */
  mark?: string | undefined
  /** The briefing's start for the current visit (the mark when it began). */
  since?: string | undefined
  /** On the page now; a reload mid-read keeps `since` instead of moving it. */
  inside: boolean
  /** Keys sent to the end of the queue with Later, oldest first. */
  later: string[]
  /** The card the user brought to the front from Up next. */
  focus?: string | undefined
  /** Newest last, capped. */
  acted: ActedEntry[]
}

const ACTED_MAX = 60
const DEFAULT: ForYouState = { inside: false, later: [], acted: [] }

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [])

function read(): ForYouState {
  try {
    const raw = globalThis.localStorage?.getItem(FOR_YOU_KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<ForYouState>) : {}
    return {
      ...DEFAULT,
      ...(typeof parsed.mark === 'string' ? { mark: parsed.mark } : {}),
      ...(typeof parsed.since === 'string' ? { since: parsed.since } : {}),
      ...(typeof parsed.focus === 'string' ? { focus: parsed.focus } : {}),
      inside: parsed.inside === true,
      later: strings(parsed.later),
      acted: Array.isArray(parsed.acted)
        ? parsed.acted.filter((entry): entry is ActedEntry => Boolean(entry) && typeof entry.key === 'string' && typeof entry.at === 'string' && typeof entry.since === 'string')
        : [],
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

/** The briefing's start: the mark of the last visit, else the start of today. */
export function briefingSince(current: ForYouState, now: Date = new Date()): string {
  return current.since ?? current.mark ?? startOfToday(now)
}

/** Record an action; the item stays out of the list until the server drops it or re-raises it. */
export function noteActed(entry: ActedEntry): void {
  updateForYou((current) => ({
    acted: [...current.acted.filter((old) => !(old.key === entry.key && old.since === entry.since)), entry].slice(-ACTED_MAX),
    later: current.later.filter((key) => key !== entry.key),
    ...(current.focus === entry.key ? { focus: undefined } : {}),
  }))
}

/** Undo a local record (the action failed, or Undo). */
export function forgetActed(key: string, since: string): void {
  updateForYou((current) => ({ acted: current.acted.filter((old) => !(old.key === key && old.since === since)) }))
}

/** Later: to the end of the queue. */
export function sendLater(key: string): void {
  updateForYou((current) => ({ later: [...current.later.filter((old) => old !== key), key], ...(current.focus === key ? { focus: undefined } : {}) }))
}

export function focusItem(key: string | undefined): void {
  updateForYou(() => ({ focus: key }))
}

/** Today's actions, newest first. */
export function actedToday(current: ForYouState, now: Date = new Date()): ActedEntry[] {
  const start = Date.parse(startOfToday(now))
  return current.acted.filter((entry) => Date.parse(entry.at) >= start).reverse()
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
