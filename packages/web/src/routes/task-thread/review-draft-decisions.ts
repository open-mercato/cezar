import { useEffect, useState, useSyncExternalStore } from 'react'

import { previewItemIds, type QuestionPreview } from '@open-mercato/cezar-api-client'

import { draftItemIdentity, reviewSelectionTarget } from './draft-selection'

export type ReviewDraftDecision = { status: 'pending' | 'dismissed' | 'accepted'; body?: string }

type DraftChoices = {
  order: string | undefined
  reconfirm: boolean
  decisions: Map<string, ReviewDraftDecision>
}
const held = new Map<string, {
  target: string
  targetRevision: number
  evictedDrafts: boolean
  drafts: Map<string, DraftChoices>
}>()
const MAX_REPORTS = 100
const MAX_DRAFTS_PER_REPORT = 100
const pending = { status: 'pending' } as const
const listeners = new Set<() => void>()
let revision = 0
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const snapshot = () => revision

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
  return { report: preview.report, target: reviewSelectionTarget(preview), keys }
}

export function useReviewDraftDecisions(preview: QuestionPreview | undefined, initial?: ReadonlyMap<string, ReviewDraftDecision>) {
  const [local, setLocal] = useState(initial)
  useSyncExternalStore(subscribe, snapshot, snapshot)
  const scope = draftScope(preview)
  const { report, target } = scope ?? {}
  const entry = report === undefined ? undefined : held.get(report)
  const differentTarget = entry !== undefined && entry.target !== target
  // The pending value is distinct from a committed target revision. An already mounted
  // view of the old target can show pending choices without taking ownership back.
  const targetRevision = differentTarget ? -entry.targetRevision - 1 : entry?.targetRevision ?? 0
  useEffect(() => {
    if (report === undefined || target === undefined) return
    const previous = held.get(report)
    if (previous?.target === target) return
    held.delete(report)
    held.set(report, { target, targetRevision: previous ? revision + 1 : 0, evictedDrafts: false, drafts: new Map() })
    while (held.size > MAX_REPORTS) held.delete(held.keys().next().value!)
    if (previous) notify()
  }, [report, target])
  if (local) {
    return {
      targetRevision,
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
      const saved = differentTarget ? undefined : entry?.drafts.get(identity)
      const decision = saved?.order === order ? saved?.decisions.get(choiceId) : undefined
      if (decision) decisions.set(wireId, decision)
      // Choices for another target, evicted choices and ambiguous duplicates need a new keep.
      else if (targetRevision !== 0 || entry?.evictedDrafts || (saved && (saved.order !== order || saved.reconfirm))) decisions.set(wireId, pending)
    }
  }
  const update = (changes: ReadonlyMap<string, ReviewDraftDecision | undefined>) => {
    if (!scope || changes.size === 0) return
    const currentEntry = held.get(scope.report)
    if (!currentEntry || currentEntry.target !== scope.target || currentEntry.targetRevision !== targetRevision) return
    const { drafts } = currentEntry
    let changed = false
    for (const [wireId, decision] of changes) {
      const item = scope.keys.get(wireId)
      if (!item) continue
      const { identity, choiceId, order } = item
      const saved = drafts.get(identity)
      const current = saved?.order === order ? saved?.decisions : undefined
      if (current?.get(choiceId) === decision) continue
      if (decision) {
        const next = current ?? new Map<string, ReviewDraftDecision>()
        next.set(choiceId, decision)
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
    while (drafts.size > MAX_DRAFTS_PER_REPORT) {
      drafts.delete(drafts.keys().next().value!)
      currentEntry.evictedDrafts = true
    }
    notify()
  }
  return { decisions, update, targetRevision }
}
