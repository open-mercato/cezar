import { useMemo, useSyncExternalStore } from 'react'

import { hasReviewDraftBody, type QuestionPreview } from '@open-mercato/cezar-api-client'

/**
 * A publishing card's revise round trip and its earlier versions, kept in the browser so leaving
 * and coming back keeps both. The server drops a replaced card's preview, so "v1 · v2" lives here.
 * Keyed by the card's stable id: a re-ask on the same id is the next version of the same card.
 */

const REVISE_PREFIX = 'cez:publish-revise:'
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
export interface ReviseMark { at: string; from: string; askId?: string; previousKey?: string }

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
    for (const key of Object.keys(storage)) if (key.startsWith(REVISE_PREFIX) || key.startsWith(VERSIONS_PREFIX)) storage.removeItem(key)
  } catch {
    // nothing to reset
  }
  notify()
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
