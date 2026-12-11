import type { QuestionPreview, QuestionReviewState } from '@open-mercato/cezar-api-client'

import { draftItemIdentity, reviewSelectionTarget } from './draft-selection'
import { REVIEW_BODY_DRAFT } from './publish-revise'
import { resetReviewDraftChoices, type ReviewDraftReset } from './review-draft-decisions'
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
 * Keyed by run and ask, in memory and mirrored to localStorage so the picks also survive a
 * reload. An entry is dropped when its ask is answered or closes; one left behind expires after
 * `PICKS_TTL_MS`.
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
type AskDraftChoices = {
  items: Map<string, string>
  skipped: Set<string>
  chosen?: true
  reset?: ReviewDraftReset | undefined
  reason?: 'target-changed' | 'unavailable' | undefined
  state?: { value: QuestionReviewState; preview: string } | undefined
}
const reviewChoices = new Map<string, Map<string, AskDraftChoices>>()
const otherChoices = new Map<string, AskDraftChoices>()
const MAX_CARDS = 100
const MAX_TARGETS_PER_CARD = 10
let evictedCards = false

type PreviewItemsOf = Pick<QuestionPreview, 'kind' | 'body' | 'items' | 'prUrl' | 'report' | 'reviewHeadSha' | 'recoveredItems'>
function itemsOf(preview: PreviewItemsOf | undefined, explicit: boolean) {
  const items = new Map((preview?.items ?? []).map((item, index) => [item.id ?? String(index + 1), draftItemIdentity(item, preview?.recoveredItems)]))
  // A body skip suppresses the entire top-level comment even if the drafting task revises it.
  // After a target change, a body keep applies to the exact body the user picked again.
  if (preview?.kind === 'review') items.set(REVIEW_BODY_DRAFT, explicit ? preview.body ?? '' : REVIEW_BODY_DRAFT)
  return items
}

const targetOf = (preview: PreviewItemsOf | undefined) => preview?.kind === 'review'
  ? reviewSelectionTarget(preview) : undefined

const keyOf = (runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>) =>
  JSON.stringify([
    runId,
    ask.id,
    ask.questions.map((q) => [q.header, q.question, q.options.map((o) => o.label)]),
  ])

/** Review drafts may be reissued under a fresh request id on the same logical card. */
const draftKeyOf = (runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, versionKey: string | undefined) =>
  versionKey === undefined ? keyOf(runId, ask) : JSON.stringify([runId, versionKey])

const PICKS_PREFIX = 'cez-ask-picks:'
const PICKS_TTL_MS = 14 * 24 * 60 * 60 * 1000
let prunedStored = false

const storage = (): Storage | undefined => {
  try {
    return globalThis.localStorage ?? undefined
  } catch {
    return undefined
  }
}

const isAnswer = (value: unknown): value is AskQuestionAnswer => {
  if (!value || typeof value !== 'object') return false
  const answer = value as Record<string, unknown>
  return Array.isArray(answer.labels) && answer.labels.every((label) => typeof label === 'string')
    && (answer.other === undefined || typeof answer.other === 'string')
    && (answer.moreInfo === undefined || typeof answer.moreInfo === 'boolean')
}

function parseStored(raw: string | null): { at: number; selections: AskSelections } | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as { at?: unknown; selections?: unknown }
    if (typeof parsed.at !== 'number' || !parsed.selections || typeof parsed.selections !== 'object') return undefined
    const selections: AskSelections = {}
    for (const [index, answer] of Object.entries(parsed.selections)) {
      if (!/^\d+$/.test(index) || !isAnswer(answer)) return undefined
      selections[Number(index)] = answer
    }
    return { at: parsed.at, selections }
  } catch {
    return undefined
  }
}

/** Once per tab: drop stored picks nobody came back to, so cards closed elsewhere cannot pile up. */
function pruneStored(local: Storage) {
  if (prunedStored) return
  prunedStored = true
  const now = Date.now()
  for (let index = local.length - 1; index >= 0; index -= 1) {
    const key = local.key(index)
    if (!key?.startsWith(PICKS_PREFIX)) continue
    const entry = parseStored(local.getItem(key))
    if (!entry || now - entry.at > PICKS_TTL_MS) local.removeItem(key)
  }
}

function readStored(key: string): AskSelections | undefined {
  const local = storage()
  if (!local) return undefined
  try {
    pruneStored(local)
    return parseStored(local.getItem(PICKS_PREFIX + key))?.selections
  } catch {
    return undefined
  }
}

function writeStored(key: string, selections: AskSelections | undefined) {
  const local = storage()
  if (!local) return
  try {
    if (!selections || Object.keys(selections).length === 0) local.removeItem(PICKS_PREFIX + key)
    else local.setItem(PICKS_PREFIX + key, JSON.stringify({ at: Date.now(), selections }))
  } catch {
    // Private mode or a full store: the picks still hold for this tab.
  }
}

export function readAskSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>): AskSelections {
  const key = keyOf(runId, ask)
  const held = store.get(key)
  if (held) return held
  const stored = readStored(key)
  if (stored) store.set(key, stored)
  return stored ?? {}
}

export function writeAskSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, selections: AskSelections): void {
  const key = keyOf(runId, ask)
  store.set(key, selections)
  writeStored(key, selections)
}

/** The card was answered or closed: its picks are spent, here and after a reload. */
export function forgetAskPicks(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>): void {
  const key = keyOf(runId, ask)
  store.delete(key)
  writeStored(key, undefined)
}

function draftSelection(key: string, preview: PreviewItemsOf | undefined, transition?: ReviewDraftReset) {
  const target = targetOf(preview)
  if (target === undefined) {
    return { saved: otherChoices.get(key), target, items: itemsOf(preview, false), reason: undefined, reset: undefined }
  }
  const card = reviewChoices.get(key)
  const saved = card?.get(target)
  let reason: AskDraftChoices['reason']
  if (transition && transition !== saved?.reset) reason = 'target-changed'
  else if (!saved) {
    if (card && [...card.values()].some((previous) => previous.chosen || previous.reset)) reason = 'target-changed'
    else if (card ? card.size >= MAX_TARGETS_PER_CARD : evictedCards || reviewChoices.size >= MAX_CARDS) {
      reason = 'unavailable'
    }
  }
  const reset = reason ? transition ?? resetReviewDraftChoices() : saved?.reset
  const items = itemsOf(preview, !!reset)
  return { saved: reason ? undefined : saved, target, reason, reset, items }
}

function saveDraftSelection(key: string, target: string | undefined, choices: AskDraftChoices) {
  if (target === undefined) {
    otherChoices.set(key, choices)
    return
  }
  const card = reviewChoices.get(key) ?? new Map<string, AskDraftChoices>()
  card.delete(target)
  card.set(target, choices)
  if (card.size > MAX_TARGETS_PER_CARD) card.delete(card.keys().next().value!)
  reviewChoices.delete(key)
  reviewChoices.set(key, card)
  if (reviewChoices.size > MAX_CARDS) {
    reviewChoices.delete(reviewChoices.keys().next().value!)
    evictedCards = true
  }
}

/** Unchanged drafts carry their choices forward. A new review target starts with no keeps. */
export function readAskDraftSelection(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, preview: PreviewItemsOf | undefined, versionKey?: string, transition?: ReviewDraftReset) {
  const { saved, reset, reason, items } = draftSelection(draftKeyOf(runId, ask, versionKey), preview, transition)
  const pending = { reset, reason: reason ?? saved?.reason }
  if (!saved) return { ...pending, skipped: reason ? [...items.keys()] : [] }
  if (items.size === saved.items.size && [...items].every(([id, identity]) => saved.items.get(id) === identity)) {
    return { ...pending, skipped: [...saved.skipped] }
  }
  if (reset) {
    // On a changed target, only a keep for a unique exact draft can survive a revision.
    const previous = [...saved.items]
    const current = [...items]
    const skipped = current.filter(([id, identity]) => {
      if (id === REVIEW_BODY_DRAFT) return saved.skipped.has(id) || saved.items.get(id) !== identity
      const matches = previous.filter(([other, prior]) => other !== REVIEW_BODY_DRAFT && prior === identity)
      return matches.length !== 1 || saved.skipped.has(matches[0]![0])
        || current.filter(([other, draft]) => other !== REVIEW_BODY_DRAFT && draft === identity).length !== 1
    }).map(([id]) => id)
    return { ...pending, skipped }
  }
  // After a revision, any identical legacy copies are ambiguous. Preserve any skip.
  const excluded = new Set([...saved.skipped].map((id) => saved.items.get(id)))
  const skipped = [...items].filter(([, identity]) => excluded.has(identity)).map(([id]) => id)
  return { ...pending, skipped }
}

/** Record a target even if the user leaves the card without touching its picks. */
export function rememberAskDraftTarget(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, preview: PreviewItemsOf | undefined, versionKey?: string, transition?: ReviewDraftReset): void {
  const key = draftKeyOf(runId, ask, versionKey)
  const { saved, target, reset, reason, items } = draftSelection(key, preview, transition)
  if (target === undefined || saved) return
  const card = reviewChoices.get(key)
  // Merely opening a card may record what it showed, but cannot evict other choices.
  if (!card && reviewChoices.size >= MAX_CARDS) return
  if (card && !card.has(target) && card.size >= MAX_TARGETS_PER_CARD) return
  saveDraftSelection(key, target, { items, skipped: new Set(reason ? items.keys() : []), reset, reason })
}

export function writeAskSkipped(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, skipped: readonly string[], preview: PreviewItemsOf | undefined, versionKey?: string, transition?: ReviewDraftReset): void {
  const key = draftKeyOf(runId, ask, versionKey)
  const { items, target, reset, saved } = draftSelection(key, preview, transition)
  saveDraftSelection(key, target, { items, skipped: new Set(skipped.filter((id) => items.has(id))), reset, state: saved?.state, chosen: true })
}

/** The picked review state, only while the drafts it was picked for are the ones shown. */
export function readAskState(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, previewKey: string | undefined, preview: PreviewItemsOf | undefined, versionKey?: string, transition?: ReviewDraftReset): QuestionReviewState | undefined {
  const { saved } = draftSelection(draftKeyOf(runId, ask, versionKey), preview, transition)
  return saved?.state?.preview === (previewKey ?? '') ? saved.state.value : undefined
}

export function writeAskState(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, state: QuestionReviewState, previewKey: string | undefined, preview: PreviewItemsOf | undefined, versionKey?: string, transition?: ReviewDraftReset): void {
  const key = draftKeyOf(runId, ask, versionKey)
  const { saved, target, items, reset, reason } = draftSelection(key, preview, transition)
  const choices = saved ?? { items, skipped: new Set(reason ? items.keys() : []), reset, reason }
  saveDraftSelection(key, target, { ...choices, chosen: true, state: { value: state, preview: previewKey ?? '' } })
}

export function forgetAskSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>): void {
  forgetAskPicks(runId, ask)
  forgetAskDraftSelections(runId, ask)
}

export function forgetAskDraftSelections(runId: string, ask: Pick<ThreadAsk, 'id' | 'questions'>, versionKey?: string): void {
  const key = draftKeyOf(runId, ask, versionKey)
  reviewChoices.delete(key)
  otherChoices.delete(key)
}

/** Test isolation; `reload` keeps what localStorage holds, as a page reload would. */
export function resetAskSelections({ reload = false }: { reload?: boolean } = {}): void {
  store.clear()
  const local = reload ? undefined : storage()
  for (let index = (local?.length ?? 0) - 1; index >= 0; index -= 1) {
    const key = local?.key(index)
    if (key?.startsWith(PICKS_PREFIX)) local?.removeItem(key)
  }
  prunedStored = false
  reviewChoices.clear()
  otherChoices.clear()
  evictedCards = false
}
