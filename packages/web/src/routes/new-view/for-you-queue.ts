/**
 * For you's queue (spec 2026-12-18-for-you-next-up): the server's ranked items, less what the user
 * just acted on here, with Later sent to the end and the picked card first.
 */
import type { ForYouItem } from '@open-mercato/cezar-api-client'

import type { ForYouState } from './for-you-store'

export interface ForYouQueue {
  /** The focus card, then Up next. Empty when nothing needs the user. */
  items: ForYouItem[]
  /** Acted on from this page today: the progress bar's done part. */
  doneToday: number
}

export function forYouQueue(
  items: readonly ForYouItem[],
  state: Pick<ForYouState, 'acted' | 'later' | 'focus'>,
  pendingQuestions: ReadonlySet<string> = new Set(),
  doneToday = 0,
): ForYouQueue {
  const acted = new Map(state.acted.map((entry) => [`${entry.key}\u0000${entry.since}`, entry.at]))
  // A card reopened from the history has its first action's key: only a newer action hides it.
  const done = (item: ForYouItem) => {
    const at = acted.get(`${item.key}\u0000${item.since}`)
    return at !== undefined && (!item.reopenedFrom || at > item.reopenedFrom.reopenedAt)
  }
  const open = items.filter((item) => !done(item)
    && !(item.attention?.questionKey && pendingQuestions.has(item.attention.questionKey)))
  const later = new Map(state.later.map((key, position) => [key, position]))
  const now = open.filter((item) => !later.has(item.key))
  const after = open.filter((item) => later.has(item.key)).sort((a, b) => later.get(a.key)! - later.get(b.key)!)
  const queue = [...now, ...after]
  const picked = state.focus ? queue.findIndex((item) => item.key === state.focus) : -1
  if (picked > 0) queue.unshift(...queue.splice(picked, 1))
  return { items: queue, doneToday }
}
