import { reviewDraftPrKey, type QuestionPreviewItem, type QuestionReviewState } from '@open-mercato/cezar-api-client'

import { draftItemIdentity } from './draft-selection'
import { REVIEW_BODY_DRAFT } from './publish-revise'
import type { ThreadAsk } from './thread-state'

/**
 * The picks on an unanswered multi-question ask card (#1247), held outside the card.
 *
 * The card is a thread row, and a row does not live as long as its question: a virtualized
 * thread unmounts every row that scrolls out of view, crossing the virtualization threshold
 * replaces the rows container, and leaving the task unmounts the whole thread. Component state
 * died with each of those, so a four-question card came back with its earlier picks silently
 * gone and Send disabled for a reason nobody could see.
 *
 * In memory for the life of the tab, keyed by run and ask: a remount within the SPA is the
 * failure, and a reload re-renders the card fresh, which is honest. An entry is dropped when
 * its ask resolves, so the map holds only questions still waiting for an answer.
 *
 * The key carries the questions themselves, not only the ask id: Codex names its asks
 * `codex-<rpc id>`, and that counter restarts with every app-server process, so a Continue can
 * mint a second `codex-0` in the same run. Without the questions in the key, the old card's
 * picks would seed the new one and resolving either would wipe the other.
 */

/** One question's answer: the agent's options picked, the user's own text ("Other…", open
 *  when defined), or a request for more context instead of an answer. */
export interface AskQuestionAnswer {
  labels: string[]
  other?: string
  moreInfo?: boolean
}

export type AskSelections = Record<number, AskQuestionAnswer>

const store = new Map<string, AskSelections>()
/** A publishing card's skipped preview items, held beside its picks for the same reason. Each skip
 *  remembers the draft it judged: a revised draft under the same id comes back unjudged. */
const skippedStore = new Map<string, { items: Map<string, string>; skipped: Set<string>; target: string | undefined }>()
/** A publishing card's picked review state (Comment · Approve · Request changes), for the drafts it judged. */
const stateStore = new Map<string, { state: QuestionReviewState; preview: string }>()

type PreviewItemsOf = {
  kind?: string | undefined
  items?: readonly QuestionPreviewItem[] | undefined
  prUrl?: string | undefined
  report?: string | undefined
}
function itemsOf(preview: PreviewItemsOf | undefined) {
  const items = new Map((preview?.items ?? []).map((item, index) => [item.id ?? String(index + 1), draftItemIdentity(item)]))
  // A body skip suppresses the entire top-level comment even if the drafting task revises it.
  if (preview?.kind === 'review') items.set(REVIEW_BODY_DRAFT, REVIEW_BODY_DRAFT)
  return items
}

const targetOf = (preview: PreviewItemsOf | undefined) => preview?.kind === 'review'
  ? JSON.stringify([preview.report, reviewDraftPrKey(preview.prUrl)]) : undefined

const keyOf = (runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>) =>
  JSON.stringify([
    runId,
    ask.id,
    ask.questions.map((q) => [q.header, q.question, q.options.map((o) => o.label)]),
  ])

/** Review drafts may be reissued under a fresh request id on the same logical card. */
const draftKeyOf = (runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, versionKey: string | undefined) =>
  versionKey === undefined ? keyOf(runId, ask) : JSON.stringify([runId, versionKey])

export function readAskSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>): AskSelections {
  return store.get(keyOf(runId, ask)) ?? {}
}

export function writeAskSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, selections: AskSelections): void {
  store.set(keyOf(runId, ask), selections)
}

/** The skips that still apply: only those whose draft is unchanged in `preview`. */
export function readAskSkipped(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, preview: PreviewItemsOf | undefined, versionKey?: string): readonly string[] {
  const saved = skippedStore.get(draftKeyOf(runId, ask, versionKey))
  if (!saved) return []
  const items = itemsOf(preview)
  const target = targetOf(preview)
  if (target !== undefined && saved.target !== target) return [...items.keys()]
  if (items.size === saved.items.size && [...items].every(([id, identity]) => saved.items.get(id) === identity)) {
    return [...saved.skipped]
  }
  // After a revision, any identical legacy copies are ambiguous. Keep them skipped until picked again.
  const excluded = new Set([...saved.skipped].map((id) => saved.items.get(id)))
  return [...items].filter(([, identity]) => excluded.has(identity)).map(([id]) => id)
}

export function writeAskSkipped(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, skipped: readonly string[], preview: PreviewItemsOf | undefined, versionKey?: string): void {
  const items = itemsOf(preview)
  skippedStore.set(draftKeyOf(runId, ask, versionKey), {
    items, skipped: new Set(skipped.filter((id) => items.has(id))), target: targetOf(preview),
  })
}

/** The picked review state, only while the drafts it was picked for are the ones shown. */
export function readAskState(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, previewKey: string | undefined, versionKey?: string): QuestionReviewState | undefined {
  const held = stateStore.get(draftKeyOf(runId, ask, versionKey))
  return held && held.preview === (previewKey ?? '') ? held.state : undefined
}

export function writeAskState(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, state: QuestionReviewState, previewKey: string | undefined, versionKey?: string): void {
  stateStore.set(draftKeyOf(runId, ask, versionKey), { state, preview: previewKey ?? '' })
}

export function forgetAskSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>): void {
  store.delete(keyOf(runId, ask))
  forgetAskDraftSelections(runId, ask)
}

export function forgetAskDraftSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, versionKey?: string): void {
  const key = draftKeyOf(runId, ask, versionKey)
  skippedStore.delete(key)
  stateStore.delete(key)
}

/** Test isolation. */
export function resetAskSelections(): void {
  store.clear()
  skippedStore.clear()
  stateStore.clear()
}
