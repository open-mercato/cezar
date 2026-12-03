import { useState, useSyncExternalStore } from 'react'

import { previewItemIds, type QuestionPreview } from '@open-mercato/cezar-api-client'

export type ReviewDraftDecision = { status: 'pending' | 'dismissed' | 'accepted'; body?: string }

const held = new Map<string, ReviewDraftDecision>()
const listeners = new Set<() => void>()
let revision = 0
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const snapshot = () => revision

/** The original ID and exact draft keep decisions attached across views, remounts and reorders. */
function keys(preview: QuestionPreview | undefined): Map<string, string> {
  if (preview?.kind !== 'review' || !preview.report) return new Map()
  return new Map(previewItemIds(preview).map((id, index) => {
    const item = preview.items![index]!
    return [id, JSON.stringify([preview.report, preview.prUrl?.replace(/\/+$/, ''), id, item.file, item.line, item.side, item.body, item.hunk])]
  }))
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
  const itemKeys = keys(preview)
  const decisions = new Map<string, ReviewDraftDecision>()
  for (const [id, key] of itemKeys) {
    const decision = held.get(key)
    if (decision) decisions.set(id, decision)
  }
  const update = (changes: ReadonlyMap<string, ReviewDraftDecision | undefined>) => {
    let changed = false
    for (const [id, decision] of changes) {
      const key = itemKeys.get(id)
      if (!key || held.get(key) === decision) continue
      if (decision) held.set(key, decision)
      else held.delete(key)
      changed = true
    }
    if (!changed) return
    while (held.size > 2000) held.delete(held.keys().next().value!)
    revision += 1
    for (const listener of listeners) listener()
  }
  return { decisions, update }
}
