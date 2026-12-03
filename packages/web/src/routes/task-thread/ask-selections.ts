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
const skippedStore = new Map<string, ReadonlyArray<{ id: string; item: string }>>()
/** A publishing card's picked review state (Comment · Approve · Request changes), for the drafts it judged. */
const stateStore = new Map<string, { state: string; preview: string }>()

/** What a publishing card's choice was made on: its drafts, or one draft. */
export type PreviewItemsOf = { items?: ReadonlyArray<{ id?: string | undefined }> | undefined }
const itemsOf = (preview: PreviewItemsOf | undefined) =>
  new Map((preview?.items ?? []).map((item, index) => [item.id ?? String(index + 1), JSON.stringify(item)]))

const keyOf = (runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>) =>
  JSON.stringify([
    runId,
    ask.id,
    ask.questions.map((q) => [q.header, q.question, q.options.map((o) => o.label)]),
  ])

export function readAskSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>): AskSelections {
  return store.get(keyOf(runId, ask)) ?? {}
}

export function writeAskSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, selections: AskSelections): void {
  store.set(keyOf(runId, ask), selections)
}

/** The skips that still apply: only those whose draft is unchanged in `preview`. */
export function readAskSkipped(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, preview: PreviewItemsOf | undefined): readonly string[] {
  const items = itemsOf(preview)
  return (skippedStore.get(keyOf(runId, ask)) ?? []).filter((entry) => items.get(entry.id) === entry.item).map((entry) => entry.id)
}

export function writeAskSkipped(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, skipped: readonly string[], preview: PreviewItemsOf | undefined): void {
  const items = itemsOf(preview)
  skippedStore.set(keyOf(runId, ask), skipped.flatMap((id) => {
    const item = items.get(id)
    return item === undefined ? [] : [{ id, item }]
  }))
}

/** The picked review state, only while the drafts it was picked for are the ones shown. */
export function readAskState(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, previewKey: string | undefined): string | undefined {
  const held = stateStore.get(keyOf(runId, ask))
  return held && held.preview === (previewKey ?? '') ? held.state : undefined
}

export function writeAskState(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, state: string, previewKey: string | undefined): void {
  stateStore.set(keyOf(runId, ask), { state, preview: previewKey ?? '' })
}

export function forgetAskSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>): void {
  store.delete(keyOf(runId, ask))
  skippedStore.delete(keyOf(runId, ask))
  stateStore.delete(keyOf(runId, ask))
}

/** Test isolation. */
export function resetAskSelections(): void {
  store.clear()
  skippedStore.clear()
  stateStore.clear()
}
