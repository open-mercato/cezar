import { useState, useSyncExternalStore } from 'react'

import { previewItemIds, type QuestionPreview } from '@open-mercato/cezar-api-client'

import { draftItemIdentity, reviewSelectionTarget } from './draft-selection'

export type ReviewDraftDecision = { status: 'pending' | 'dismissed' | 'accepted'; body?: string }

type DraftChoices = {
  order: string | undefined
  reconfirm: boolean
  decisions: Map<string, { decision: ReviewDraftDecision; revision: number }>
}
const held = new Map<string, {
  requireExplicit: boolean
  drafts: Map<string, DraftChoices>
}>()
const MAX_TARGETS = 100
const MAX_DRAFTS_PER_TARGET = 100
let evictedTargets = false
const pending = { status: 'pending' } as const
const listeners = new Set<() => void>()
let revision = 0
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const snapshot = () => revision

export type ReviewDraftReset = { after: number }
export const resetReviewDraftChoices = (): ReviewDraftReset => ({ after: revision })

/** A committed view can change targets without invalidating choices in other open views. */
export function useReviewDraftReset(target: string | undefined, owner?: string) {
  const [previous, setPrevious] = useState<{ owner: string | undefined; target: string | undefined; reset?: ReviewDraftReset }>({ owner, target })
  if (previous.owner === owner && (target === undefined || previous.target === target)) return target === undefined ? undefined : previous.reset
  const reset = previous.owner === owner && previous.target !== undefined ? resetReviewDraftChoices() : undefined
  setPrevious({ owner, target, ...(reset ? { reset } : {}) })
  return reset
}

function notify() {
  revision += 1
  for (const listener of listeners) listener()
}

/** The original ID and exact draft keep decisions attached across views, remounts and reorders. */
function draftScope(preview: QuestionPreview | undefined) {
  if (preview?.kind !== 'review' || !preview.report) return undefined
  const identities = (preview.items ?? []).map((item) => draftItemIdentity(item, preview.recoveredItems))
  const ids = previewItemIds(preview)
  const order = JSON.stringify([ids, identities])
  const keys = new Map(ids.map((id, index) => {
    const identity = identities[index]!
    const repeat = identities.indexOf(identity) !== identities.lastIndexOf(identity)
    return [id, { identity, choiceId: repeat ? id : '', order: repeat ? order : undefined }]
  }))
  return { target: reviewSelectionTarget(preview), keys }
}

export function useReviewDraftDecisions(preview: QuestionPreview | undefined, initial?: ReadonlyMap<string, ReviewDraftDecision>, cardReset?: ReviewDraftReset): {
  decisions: ReadonlyMap<string, ReviewDraftDecision>
  update: (changes: ReadonlyMap<string, ReviewDraftDecision | undefined>, onlyMissing?: boolean) => void
} {
  const [local, setLocal] = useState(initial)
  useSyncExternalStore(subscribe, snapshot, snapshot)
  const scope = draftScope(preview)
  const viewReset = useReviewDraftReset(scope?.target)
  const reset = cardReset ?? viewReset
  const entry = scope && held.get(scope.target)
  // A bounded cache cannot distinguish a first visit from an evicted target once full.
  const unavailable = !entry && (evictedTargets || held.size >= MAX_TARGETS)
  if (local) {
    return {
      decisions: local,
      update: (changes: ReadonlyMap<string, ReviewDraftDecision | undefined>) => {
        setLocal((previous) => {
          const next = new Map(previous)
          for (const [id, decision] of changes) {
            if (decision) next.set(id, decision)
            else next.delete(id)
          }
          return next
        })
      },
    }
  }
  const decisions = new Map<string, ReviewDraftDecision>()
  if (scope) {
    for (const [wireId, { identity, choiceId, order }] of scope.keys) {
      const saved = entry?.drafts.get(identity)
      const choice = saved?.order === order ? saved?.decisions.get(choiceId) : undefined
      if (choice && (!reset || choice.revision > reset.after)) decisions.set(wireId, choice.decision)
      else if (reset || unavailable || entry?.requireExplicit || (entry && entry.drafts.size >= MAX_DRAFTS_PER_TARGET)
        || (saved && (saved.order !== order || saved.reconfirm))) decisions.set(wireId, pending)
    }
  }
  const update = (changes: ReadonlyMap<string, ReviewDraftDecision | undefined>, onlyMissing = false) => {
    if (!scope || changes.size === 0) return
    const stored = held.get(scope.target)
    if (!stored && onlyMissing && held.size >= MAX_TARGETS) return
    const currentEntry = stored ?? { requireExplicit: evictedTargets || held.size >= MAX_TARGETS, drafts: new Map<string, DraftChoices>() }
    const { drafts } = currentEntry
    let changed = false
    for (const [wireId, decision] of changes) {
      const item = scope.keys.get(wireId)
      if (!item) continue
      const { identity, choiceId, order } = item
      const saved = drafts.get(identity)
      const current = saved?.order === order ? saved?.decisions : undefined
      const choice = current?.get(choiceId)
      if (onlyMissing && (choice || (saved ? saved.order !== order : drafts.size >= MAX_DRAFTS_PER_TARGET))) continue
      if (choice?.decision === decision && (!choice || !reset || choice.revision > reset.after)) continue
      if (decision) {
        const next = current ?? new Map<string, { decision: ReviewDraftDecision; revision: number }>()
        next.set(choiceId, { decision, revision: revision + 1 })
        const reconfirm = saved !== undefined && (saved.order !== order || saved.reconfirm)
        drafts.delete(identity)
        drafts.set(identity, { order, reconfirm, decisions: next })
      } else {
        current?.delete(choiceId)
        if (current?.size === 0 && !saved?.reconfirm) drafts.delete(identity)
      }
      changed = true
    }
    if (!changed) return
    if (reset && !onlyMissing) currentEntry.requireExplicit = true
    while (drafts.size > MAX_DRAFTS_PER_TARGET) {
      drafts.delete(drafts.keys().next().value!)
      currentEntry.requireExplicit = true
    }
    held.delete(scope.target)
    held.set(scope.target, currentEntry)
    if (held.size > MAX_TARGETS) {
      held.delete(held.keys().next().value!)
      evictedTargets = true
    }
    notify()
  }
  return { decisions, update }
}
