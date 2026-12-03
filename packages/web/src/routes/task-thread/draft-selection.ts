import { formatPreviewKept, hasReviewDraftBody, type QuestionPreview, type QuestionReviewBodyChoice, type QuestionReviewState } from '@open-mercato/cezar-api-client'

/** Older cards used a recommended review state without setting the preview kind. */
export function normalizeReviewPreview(preview: QuestionPreview | undefined): QuestionPreview | undefined {
  return preview && preview.kind === undefined && preview.recommendation?.state ? { ...preview, kind: 'review' } : preview
}

export const hasPublishDrafts = (preview: QuestionPreview | undefined) => Boolean(preview?.items?.length) || hasReviewDraftBody(normalizeReviewPreview(preview))

/** Match the answer to the drafts the user saw, even if the stored report has since changed. */
export function formatDraftSelection(preview: QuestionPreview, kept: ReadonlySet<string>, state?: QuestionReviewState, body?: QuestionReviewBodyChoice): string | undefined {
  const selection = formatPreviewKept(preview, kept, state, body)
  if (!preview.recoveredItems) return selection

  const entries = (preview.items ?? []).flatMap(({ id, file, line, body }) => {
    if (id === undefined || !kept.has(id)) return []
    const location = file === undefined ? '(no file)' : quote(line === undefined ? file : `${file}:${line}`)
    const where = location.length > 900 ? location.slice(0, 900) + '…' : location
    const excerpt = quote(body.slice(0, 120))
    return [`- ${id} → ${where}, ${body.length > 120 ? 'starts with' : 'body'} ${excerpt}`]
  })
  if (!entries.length) return selection

  const source = preview.report ? ` from task ${quote(preview.report)}` : ''
  return [
    `Match these selected IDs to the exact recovered drafts${source}. Use the original text for any excerpt.`,
    ...entries,
    'Verify generated IDs against the stored drafts before posting. The ID is draft- followed by the first 32 hex characters of SHA-256 of UTF-8 JSON.stringify([file ?? null, line ?? null, body, hunk ?? null]). A trailing repeat number distinguishes identical copies. Other IDs name items in the stored draft. If an ID cannot be matched exactly, ask for a fresh preview before posting. Include this mapping and the Post items line if you hand off the posting.',
    selection,
  ].join('\n')
}

// Keep task and PR markers in quoted draft text from becoming references in the answer.
const quote = (value: string) => JSON.stringify(value).replaceAll('[[', '\\u005b[')
