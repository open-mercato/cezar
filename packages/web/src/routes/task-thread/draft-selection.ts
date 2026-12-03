import { formatPreviewKept, githubReviewPrRef, hasReviewDraftBody, previewItemIds, REVIEW_DRAFT_EDITS_PREFIX, REVIEW_THREADS_INSTRUCTION, REVIEW_THREADS_PREFIX, type ApiRun, type QuestionPreview, type QuestionReviewBodyChoice, type QuestionReviewState, type ReviewThreadSelection } from '@open-mercato/cezar-api-client'

import { previewFingerprint } from './publish-revise'

/** Older cards used a recommended review state without setting the preview kind. */
export function normalizeReviewPreview(preview: QuestionPreview | undefined): QuestionPreview | undefined {
  return preview && preview.kind === undefined && preview.recommendation?.state ? { ...preview, kind: 'review' } : preview
}

export const hasPublishDrafts = (preview: QuestionPreview | undefined) => Boolean(preview?.items?.length)
  || hasReviewDraftBody(normalizeReviewPreview(preview))
  || (normalizeReviewPreview(preview)?.kind === 'review' && Boolean(preview?.report || githubReviewPrRef(preview?.prUrl)))

/** A link to the draft set uses the same property order for authored and recovered previews. */
export function reviewDraftVersion(preview: QuestionPreview): string {
  return previewFingerprint({
    report: preview.report,
    prUrl: preview.prUrl,
    items: preview.items?.map(({ id, file, line, side, body, hunk }) => ({ id, file, line, side, body, hunk })),
  })
}

/** The asking task supplies the report and PR when the card didn't name its own. */
export function withTaskReport(preview: QuestionPreview, projectId: string | null, run: ApiRun): QuestionPreview {
  const prUrl = preview.prUrl ?? run.referencedPullRequestUrl ?? run.pullRequestUrl
  return {
    ...preview,
    ...(preview.report || !projectId ? {} : { report: `${projectId}/${run.id}` }),
    ...(prUrl && /^https?:\/\//.test(prUrl) ? { prUrl } : {}),
  }
}

/** Match the answer to the drafts the user saw, even if the stored report has since changed. */
export function formatDraftSelection(preview: QuestionPreview, kept: ReadonlySet<string>, state?: QuestionReviewState, body?: QuestionReviewBodyChoice, edits?: ReadonlyMap<string, string>, threads?: ReviewThreadSelection): string | undefined {
  const selection = formatPreviewKept(preview, kept, state, body)
  if (!selection) return undefined

  const entries = preview.recoveredItems ? (preview.items ?? []).flatMap(({ id, file, line, side, body }) => {
    if (id === undefined || !kept.has(id)) return []
    const location = file === undefined ? '(no file)' : quote(line === undefined ? file : `${file}:${line}`)
    const where = location.length > 900 ? location.slice(0, 900) + '…' : location
    const excerpt = quote(body.slice(0, 120))
    return [`- ${id} → ${where}${side ? ` (${side})` : ''}, ${body.length > 120 ? 'starts with' : 'body'} ${excerpt}`]
  }) : []

  const source = preview.report ? ` from task ${quote(preview.report)}` : ''
  const replacements = previewItemIds(preview).flatMap((id) => {
    const body = edits?.get(id)
    return kept.has(id) && body !== undefined ? [{ id, body }] : []
  })
  return [
    ...(entries.length ? [
      `Match these selected IDs to the exact recovered drafts${source}. Use the original text for any excerpt.`,
      ...entries,
      'Verify generated IDs against the stored drafts before posting. The ID is draft- followed by the first 32 hex characters of SHA-256 of UTF-8 JSON.stringify([file ?? null, line ?? null, body, hunk ?? null]). A trailing repeat number distinguishes identical copies. Other IDs name items in the stored draft. If an ID cannot be matched exactly, ask for a fresh preview before posting. Include this mapping and the Post items line if you hand off the posting.',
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

// Keep task and PR markers in quoted draft text from becoming references in the answer.
const quote = (value: string) => JSON.stringify(value).replaceAll('[[', '\\u005b[')
