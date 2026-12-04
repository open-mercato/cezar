import type { SayTarget } from '@open-mercato/cezar-api-client'
import { useSyncExternalStore } from 'react'

import type { PendingAttachment } from '@/components/composer/composer-attachments'

/**
 * The desktop Say something modal's state that outlives the modal: whether it is open, the draft
 * (Esc closes and keeps it), and the sidebar row that flashes when a message lands (item-7d3375).
 */

export interface SayDraft {
  text: string
  files: PendingAttachment[]
  /** The destination the user chose; cleared with the draft, or by "Let cezar choose". */
  pinned: SayTarget | null
}

export interface SayFlash {
  workspaceId: string
  goalId: string | null
  seq: number
}

interface State {
  open: boolean
  draft: SayDraft
  flash: SayFlash | null
}

const EMPTY: SayDraft = { text: '', files: [], pinned: null }
const FLASH_MS = 1_700

let state: State = { open: false, draft: EMPTY, flash: null }
let flashSeq = 0
let flashTimer: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()

function set(next: Partial<State>) {
  state = { ...state, ...next }
  for (const fn of listeners) fn()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function openSaySomething(): void {
  set({ open: true })
}

/** Closing keeps the draft; an empty draft forgets its pin, as the prototype's `closeComposer`. */
export function closeSaySomething(): void {
  const { draft } = state
  set({ open: false, ...(!draft.text.trim() && draft.files.length === 0 ? { draft: EMPTY } : {}) })
}

export function getSayDraft(): SayDraft {
  return state.draft
}

export function setSayDraft(patch: Partial<SayDraft>): void {
  set({ draft: { ...state.draft, ...patch } })
}

export function clearSayDraft(): void {
  set({ draft: EMPTY })
}

export function flashSayTarget(target: { workspaceId: string; goalId?: string | undefined }): void {
  if (flashTimer !== null) clearTimeout(flashTimer)
  set({ flash: { workspaceId: target.workspaceId, goalId: target.goalId ?? null, seq: ++flashSeq } })
  flashTimer = setTimeout(() => { flashTimer = null; set({ flash: null }) }, FLASH_MS)
}

export function useSaySomethingOpen(): boolean {
  return useSyncExternalStore(subscribe, () => state.open)
}

export function useSayDraft(): SayDraft {
  return useSyncExternalStore(subscribe, () => state.draft)
}

export function useSayFlash(): SayFlash | null {
  return useSyncExternalStore(subscribe, () => state.flash)
}

/** Test seam. */
export function resetSaySomething(): void {
  if (flashTimer !== null) clearTimeout(flashTimer)
  flashTimer = null
  state = { open: false, draft: EMPTY, flash: null }
  for (const fn of listeners) fn()
}
