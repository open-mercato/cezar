import { formatPreviewKept, githubReviewPrRef, hasReviewDraftBody, previewItemIds, reviewDraftPrKey, REVIEW_DRAFT_EDITS_PREFIX, REVIEW_THREADS_INSTRUCTION, REVIEW_THREADS_PREFIX, type QuestionPreview, type QuestionPreviewItem, type QuestionReviewBodyChoice, type QuestionReviewState, type ReviewThreadSelection } from '@open-mercato/cezar-api-client'

import { previewFingerprint } from './publish-revise'

export { previewWithTaskReport as withTaskReport } from '@open-mercato/cezar-api-client'

/** Older cards used a recommended review state without setting the preview kind. */
export function normalizeReviewPreview(preview: QuestionPreview | undefined): QuestionPreview | undefined {
  return preview && preview.kind === undefined && preview.recommendation?.state ? { ...preview, kind: 'review' } : preview
}

export const hasPublishDrafts = (preview: QuestionPreview | undefined) => Boolean(preview?.items?.length)
  || hasReviewDraftBody(normalizeReviewPreview(preview))
  || (normalizeReviewPreview(preview)?.kind === 'review' && Boolean(preview?.report || githubReviewPrRef(preview?.prUrl)))

/** The cards whose actions the goal's review box draws itself; any other keeps the plain card. */
export const isBoxReview = (ask: { questions: readonly unknown[]; preview?: QuestionPreview | undefined }) =>
  ask.questions.length === 1 && hasPublishDrafts(ask.preview) && normalizeReviewPreview(ask.preview)?.kind === 'review'

/** A link to the draft set uses the same property order for authored and recovered previews. */
export function reviewDraftVersion(preview: QuestionPreview): string {
  return previewFingerprint({
    report: preview.report,
    prUrl: preview.prUrl,
    reviewHeadSha: preview.reviewHeadSha?.toLowerCase(),
    items: preview.items?.map(({ id, file, line, side, body, hunk }) => ({ id, file, line, side, body, hunk })),
  })
}

export function reviewSelectionTarget(preview: Pick<QuestionPreview, 'report' | 'prUrl' | 'reviewHeadSha'>): string {
  return JSON.stringify([preview.report, reviewDraftPrKey(preview.prUrl), preview.reviewHeadSha?.toLowerCase()])
}

/** Recovered legacy drafts get synthetic wire ids. Their exact content still identifies the draft. */
export function draftItemIdentity({ id, file, line, side, body, hunk }: QuestionPreviewItem, recovered?: boolean): string {
  const generated = recovered && id && /^draft-[0-9a-f]{32}(?:-\d+)?$/.test(id)
  return JSON.stringify([generated ? undefined : id, file, line, side, body, hunk])
}

/** Match the answer to the drafts the user saw, even if the stored report has since changed. */
export function formatDraftSelection(preview: QuestionPreview, kept: ReadonlySet<string>, state?: QuestionReviewState, body?: QuestionReviewBodyChoice, edits?: ReadonlyMap<string, string>, threads?: ReviewThreadSelection): string | undefined {
  const selection = formatPreviewKept(preview, kept, state, body)
  if (!selection) return undefined

  const entries = preview.recoveredItems ? recoveredDraftEntries(preview.items ?? [], kept) : []

  const source = preview.report ? ` from task ${quote(preview.report)}` : ''
  const replacements = previewItemIds(preview).flatMap((id) => {
    const body = edits?.get(id)
    return kept.has(id) && body !== undefined ? [{ id, body }] : []
  })
  return [
    ...(entries.length ? [
      `Match these selected IDs to the exact recovered drafts${source}. Use the original text for any excerpt.`,
      ...entries,
      'Verify generated IDs against the stored drafts before posting. The ID is draft- followed by the first 32 hex characters of SHA-256 of UTF-8 JSON.stringify([file ?? null, line ?? null, body, hunk ?? null]). A trailing repeat number distinguishes identical copies. Other IDs name items in the stored draft. Draft numbers refer to the displayed order. If an ID cannot be matched exactly, ask for a fresh preview before posting. Include this mapping and the Post items line if you hand off the posting.',
    ] : []),
    ...(replacements.length ? [
      'The user edited these selected inline drafts. Match the ID against the original draft first, then use the exact decoded JSON body at the original location. Forward the edits verbatim if you hand off the posting.',
      `${REVIEW_DRAFT_EDITS_PREFIX}${JSON.stringify(replacements).replaceAll('[[', '\\u005b[')}`,
    ] : []),
    ...(threads ? [
      REVIEW_THREADS_INSTRUCTION,
      `${REVIEW_THREADS_PREFIX}${JSON.stringify(threads)}`,
    ] : []),
    selection,
  ].join('\n')
}

const EXCERPT_LENGTH = 120

function recoveredDraftEntries(items: readonly QuestionPreviewItem[], kept: ReadonlySet<string>) {
  const excerptKey = ({ file, line, side, body }: QuestionPreviewItem) => JSON.stringify([file, line, side, body.slice(0, EXCERPT_LENGTH)])
  const byExcerpt = new Map<string, string[]>()
  for (const item of items) {
    const key = excerptKey(item)
    const bodies = byExcerpt.get(key) ?? []
    bodies.push(item.body)
    byExcerpt.set(key, bodies)
  }
  return items.flatMap((item, index) => {
    const { id, file, line, side, body } = item
    if (id === undefined || !kept.has(id)) return []
    const location = file === undefined ? '(no file)' : quote(line === undefined ? file : `${file}:${line}`)
    const where = location.length > 900 ? location.slice(0, 900) + '…' : location
    const matches = byExcerpt.get(excerptKey(item))!
    const position = matches.length > 1 ? `, draft ${index + 1}` : ''
    const excerpt = quote(body.slice(0, EXCERPT_LENGTH))
    const detail = distinguishingExcerpt(body, matches)
    return [`- ${id} → ${where}${side ? ` (${side})` : ''}${position}, ${body.length > EXCERPT_LENGTH ? 'starts with' : 'body'} ${excerpt}${detail}`]
  })
}

function distinguishingExcerpt(body: string, matches: readonly string[]): string {
  let divergence = -1
  for (const other of matches) {
    if (other === body) continue
    let offset = EXCERPT_LENGTH
    while (offset < body.length && offset < other.length && body[offset] === other[offset]) offset += 1
    divergence = Math.max(divergence, offset)
  }
  if (divergence < 0) return ''
  const start = Math.max(EXCERPT_LENGTH, divergence - 20)
  return `, at character ${start + 1} ${quote(body.slice(start, divergence + 60))} (${body.length} characters total)`
}

// Keep task and PR markers in quoted draft text from becoming references in the answer.
const quote = (value: string) => JSON.stringify(value).replaceAll('[[', '\\u005b[')
