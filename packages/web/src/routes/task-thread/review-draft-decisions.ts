import { useState, useSyncExternalStore } from 'react'

import { previewItemIds, reviewDraftPrKey, type QuestionPreview } from '@open-mercato/cezar-api-client'

import { draftItemIdentity } from './draft-selection'

export type ReviewDraftDecision = { status: 'pending' | 'dismissed' | 'accepted'; body?: string }

const held = new Map<string, {
  report: string
  target: string | undefined
  order: string | undefined
  reconfirm: boolean
  decisions: Map<string, ReviewDraftDecision>
}>()
const pending = { status: 'pending' } as const
const listeners = new Set<() => void>()
let revision = 0
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const snapshot = () => revision

/** The original ID and exact draft keep decisions attached across views, remounts and reorders. */
function draftScope(preview: QuestionPreview | undefined) {
  if (preview?.kind !== 'review' || !preview.report) return undefined
  const report = preview.report
  const target = reviewDraftPrKey(preview.prUrl)
  const identities = (preview.items ?? []).map(draftItemIdentity)
  const order = JSON.stringify(identities)
  const keys = new Map(previewItemIds(preview).map((id, index) => {
    const identity = identities[index]!
    const repeat = identities.indexOf(identity) !== identities.lastIndexOf(identity)
    const key = JSON.stringify([report, target, identity])
    return [id, { key, choiceId: repeat ? id : '', order: repeat ? order : undefined }]
  }))
  return { report, target, keys }
}

export function useReviewDraftDecisions(preview: QuestionPreview | undefined, initial?: ReadonlyMap<string, ReviewDraftDecision>) {
  const [local, setLocal] = useState(initial)
  useSyncExternalStore(subscribe, snapshot, snapshot)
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
  const scope = draftScope(preview)
  const decisions = new Map<string, ReviewDraftDecision>()
  if (scope) {
    const differentTarget = [...held.values()].some((entry) => entry.report === scope.report && entry.target !== scope.target)
    for (const [wireId, { key, choiceId, order }] of scope.keys) {
      const saved = held.get(key)
      const decision = saved?.order === order ? saved?.decisions.get(choiceId) : undefined
      if (decision) decisions.set(wireId, decision)
      // Choices for another PR, or ambiguous legacy duplicates, require an explicit new keep.
      else if (differentTarget || (saved && (saved.order !== order || saved.reconfirm))) decisions.set(wireId, pending)
    }
  }
  const update = (changes: ReadonlyMap<string, ReviewDraftDecision | undefined>) => {
    if (!scope) return
    let changed = false
    for (const [wireId, decision] of changes) {
      const item = scope.keys.get(wireId)
      if (!item) continue
      const { key, choiceId, order } = item
      const saved = held.get(key)
      const current = saved?.order === order ? saved?.decisions : undefined
      if (current?.get(choiceId) === decision) continue
      if (decision) {
        const next = current ?? new Map<string, ReviewDraftDecision>()
        next.set(choiceId, decision)
        const reconfirm = saved !== undefined && (saved.order !== order || saved.reconfirm)
        held.set(key, { report: scope.report, target: scope.target, order, reconfirm, decisions: next })
      } else {
        current?.delete(choiceId)
        if (current?.size === 0) held.delete(key)
      }
      changed = true
    }
    if (!changed) return
    while (held.size > 2000) held.delete(held.keys().next().value!)
    revision += 1
    for (const listener of listeners) listener()
  }
  return { decisions, update }
}
