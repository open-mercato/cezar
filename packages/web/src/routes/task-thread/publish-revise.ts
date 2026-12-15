import { useMemo, useSyncExternalStore } from 'react'

import { hasReviewDraftBody, type QuestionPreview } from '@open-mercato/cezar-api-client'

/**
 * A publishing card's revise round trip and its earlier versions, kept in the browser so leaving
 * and coming back keeps both. The server drops a replaced card's preview, so "v1 · v2" lives here.
 * Keyed by the card's stable id: a re-ask on the same id is the next version of the same card.
 */

const REVISE_PREFIX = 'cez:publish-revise:'
const REREVIEW_PREFIX = 'cez:publish-rereview:'
const VERSIONS_PREFIX = 'cez:publish-versions:'
/** Older drafts are a look back, not an archive: a long card is up to 50 items of 8 KB. */
const VERSIONS_MAX = 5

const listeners = new Set<() => void>()
let tick = 0
const notify = () => {
  tick += 1
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function read<T>(key: string): T | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(key)
    return raw ? (JSON.parse(raw) as T) : undefined
  } catch {
    return undefined
  }
}

function write(key: string, value: unknown): void {
  try {
    if (value === undefined) globalThis.localStorage?.removeItem(key)
    else globalThis.localStorage?.setItem(key, JSON.stringify(value))
  } catch {
    // A private window or a full store keeps it for this render only.
  }
}

/** A short stable fingerprint of a preview: tells a new version from the one on screen. */
export function previewFingerprint(preview: QuestionPreview): string {
  const text = JSON.stringify(preview)
  let hash = 5381
  for (let index = 0; index < text.length; index += 1) hash = ((hash * 33) ^ text.charCodeAt(index)) >>> 0
  return `${text.length.toString(36)}.${hash.toString(36)}`
}

/** When a revision was asked for, and of which version. */
export interface ReviseMark { at: string; from: string; askId?: string; previousKey?: string; /** The drafts the notes named. */ ids?: string[] }

export function readReviseMark(key: string): ReviseMark | undefined {
  const mark = read<ReviseMark>(`${REVISE_PREFIX}${key}`)
  return mark && typeof mark.at === 'string' && typeof mark.from === 'string' ? mark : undefined
}

export function writeReviseMark(key: string, mark: ReviseMark | undefined): void {
  write(`${REVISE_PREFIX}${key}`, mark)
  notify()
}

/** The card's revise mark, live across every reader (the card and the reply line around it). */
export function useReviseMark(key: string | undefined): ReviseMark | undefined {
  useSyncExternalStore(subscribe, () => tick, () => tick)
  return key ? readReviseMark(key) : undefined
}

/** Every version of the card this browser has seen, oldest first, with the shown one recorded. */
export function usePreviewVersions(key: string, preview: QuestionPreview | undefined): QuestionPreview[] {
  const fingerprint = preview ? previewFingerprint(preview) : undefined
  // Idempotent: a repeat render with the same preview writes nothing.
  return useMemo(() => {
    const stored = (read<QuestionPreview[]>(`${VERSIONS_PREFIX}${key}`) ?? []).filter((entry) => typeof entry === 'object' && entry !== null)
    if (!preview || !fingerprint) return stored
    if (stored.some((entry) => previewFingerprint(entry) === fingerprint)) return stored
    const next = [...stored, preview].slice(-VERSIONS_MAX)
    write(`${VERSIONS_PREFIX}${key}`, next)
    return next
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, fingerprint])
}

/** Test isolation. */
export function resetPublishRevise(): void {
  try {
    const storage = globalThis.localStorage
    if (!storage) return
    for (const key of Object.keys(storage)) {
      if (key.startsWith(REVISE_PREFIX) || key.startsWith(VERSIONS_PREFIX) || key.startsWith(REREVIEW_PREFIX)) storage.removeItem(key)
    }
  } catch {
    // nothing to reset
  }
  notify()
}

/** First line of a Re-review continue — the server parks the open card on this text. */
export const REREVIEW_CONTINUE_PREFIX = 'Re-review this PR at the current head.'

export interface RereviewMark {
  at: string
  from: string
  askId: string
  state: 'inflight' | 'failed'
  keys?: string[]
  hidden?: boolean
  error?: string
}

function readRereviewMark(key: string): RereviewMark | undefined {
  const mark = read<RereviewMark>(`${REREVIEW_PREFIX}${key}`)
  if (!mark || typeof mark.at !== 'string' || typeof mark.from !== 'string' || typeof mark.askId !== 'string') return undefined
  if (mark.state !== 'inflight' && mark.state !== 'failed') return undefined
  return mark
}

export function writeRereviewMark(key: string, mark: RereviewMark | undefined): void {
  write(`${REREVIEW_PREFIX}${key}`, mark)
  notify()
}

export function useRereviewMark(key: string | undefined): RereviewMark | undefined {
  useSyncExternalStore(subscribe, () => tick, () => tick)
  return key ? readRereviewMark(key) : undefined
}

/** Subscribe to Re-review marks from a list (goal 1 of N, manager chat). */
export function useRereviewTick(): number {
  return useSyncExternalStore(subscribe, () => tick, () => tick)
}

function everyRereviewMark(): Array<{ key: string; mark: RereviewMark }> {
  try {
    const storage = globalThis.localStorage
    if (!storage) return []
    const out: Array<{ key: string; mark: RereviewMark }> = []
    for (const stored of Object.keys(storage)) {
      if (!stored.startsWith(REREVIEW_PREFIX)) continue
      const mark = readRereviewMark(stored.slice(REREVIEW_PREFIX.length))
      if (mark) out.push({ key: stored.slice(REREVIEW_PREFIX.length), mark })
    }
    return out
  } catch {
    return []
  }
}

/**
 * True while a continue for this card id has been accepted and no new preview has landed. Given the
 * card's preview, a newer version (same id, other fingerprint) is never hidden: it is what ends the mark.
 */
export function isRereviewingAskId(askId: string | undefined, preview?: QuestionPreview): boolean {
  if (!askId) return false
  const fingerprint = preview ? previewFingerprint(preview) : undefined
  return everyRereviewMark().some(({ mark }) => mark.state === 'inflight' && mark.askId === askId && (!fingerprint || !mark.from || mark.from === fingerprint))
}

export function rereviewingQuestionKeys(): readonly string[] {
  return everyRereviewMark().flatMap(({ mark }) => (mark.state === 'inflight' ? mark.keys ?? [] : []))
}

export function failRereviewMark(key: string, error: string): void {
  const mark = readRereviewMark(key)
  if (!mark || mark.state === 'failed') return
  writeRereviewMark(key, { ...mark, state: 'failed', error, hidden: undefined })
}

/** Inbox open-list: remember the drop, then restore + error when the same card reappears. */
export function syncRereviewAgainstOpen(open: ReadonlyArray<{ key: string; cardId?: string | undefined }>): void {
  const present = new Set(open.flatMap((item) => [item.key, item.cardId].filter((value): value is string => Boolean(value))))
  for (const { key, mark } of everyRereviewMark()) {
    if (mark.state !== 'inflight') continue
    const ids = [mark.askId, ...(mark.keys ?? [])]
    const shown = ids.some((id) => present.has(id))
    if (!shown && !mark.hidden) {
      writeRereviewMark(key, { ...mark, hidden: true })
      continue
    }
    if (shown && mark.hidden) failRereviewMark(key, 'The re-review ended without a new preview.')
  }
}

/** Short SHAs for the publish footer when the live PR head has moved. */
export function staleReviewHeadLine(reviewed: string | undefined, live: string | undefined): string | undefined {
  if (!reviewed || !live) return undefined
  if (reviewed.toLowerCase() === live.toLowerCase()) return undefined
  return `reviewed at ${reviewed.slice(0, 7)}, PR is now at ${live.slice(0, 7)}`
}

/** The note for the whole set, beside the per-item ones. */
export const REVISE_ALL = '*'
/** Inline IDs start with an alphanumeric character. */
export const REVIEW_BODY_DRAFT = '@review-body'

/**
 * The message a revise sends to the task that drafted the card: which card, which items and what to
 * change, and that the answer is a new preview on the SAME card id, changing only what was asked.
 */
export function reviseRequest({ askId, preview, notes }: {
  askId: string
  preview: QuestionPreview
  notes: Readonly<Record<string, string>>
}): string {
  const items = preview.items ?? []
  const lines = items.flatMap((item, index) => {
    const id = item.id ?? String(index + 1)
    const note = notes[id]?.trim()
    if (!note) return []
    const where = item.file ? ` (${item.file}${item.line ? `:${item.line}` : ''})` : ''
    return [`- Item ${id}${where}: ${note.replace(/\s+/g, ' ')}`]
  })
  const all = notes[REVISE_ALL]?.trim()
  if (all) lines.push(`- All items: ${all.replace(/\s+/g, ' ')}`)
  const body = hasReviewDraftBody(preview) ? notes[REVIEW_BODY_DRAFT]?.trim() : undefined
  if (body) lines.push(`- Review body (preview.body): ${body.replace(/\s+/g, ' ')}`)
  return [
    `Revise the drafts of your publishing question (card id "${askId}") before the user answers it.`,
    'Change only what these notes ask; keep every other item, its id and its text exactly as they are. Do not review again, change code or post anything to GitHub.',
    ...(hasReviewDraftBody(preview) ? ['A Review body note applies to preview.body alone. Keep the existing review body verbatim when there is no Review body note.'] : []),
    `Then ask again with CEZ:ASK on the SAME card id "${askId}", the same question, and a new "preview" with the revised drafts.`,
    ...lines,
  ].join('\n')
}

/** Any note worth sending. */
export const hasReviseNotes = (notes: Readonly<Record<string, string>>) => Object.values(notes).some((note) => note.trim() !== '')

/**
 * Continue the same review task at the current PR head. The new CEZ:ASK must reuse this card id
 * so the next preview is a version, not a second card. Default no --fresh.
 */
export function rereviewRequest({ askId, staleComments }: { askId: string; staleComments?: readonly string[] }): string {
  return [
    REREVIEW_CONTINUE_PREFIX,
    ...(staleComments?.length ? [
      `These selected comments no longer match the pull request diff, so nothing was posted: ${staleComments.join(', ')}.`,
      'Recheck each against the new changes: move one that still applies onto a line in the current diff, and drop one the changes made obsolete.',
    ] : []),
    `Ask again with CEZ:ASK on the SAME card id "${askId}" with a new "preview". Do not post anything to GitHub.`,
    'Keep draft ids only if they still apply to the current head. Default to keeping the conversation (no --fresh).',
  ].join('\n')
}
