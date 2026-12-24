import { previewItemIds, type GithubPrChange, type QuestionPreview, type QuestionPreviewItem } from '@open-mercato/cezar-api-client'
import type { DiffFileChange, DiffLineComment } from '@/components/diff'
import { parsePatch, type HunkLine } from '@/components/diff/parse-patch'

export function reviewDiffFiles(files: readonly GithubPrChange[]): DiffFileChange[] {
  return files.map((file) => ({
    path: file.path,
    ...(file.previousPath ? { oldPath: file.previousPath } : {}),
    status: file.status === 'removed' ? 'deleted' : file.status === 'changed' ? 'modified' : file.status,
    adds: file.additions,
    dels: file.deletions,
    binary: file.patchUnavailableReason === 'binary',
    patch: file.patch ?? '',
  }))
}

type Side = 'LEFT' | 'RIGHT'
type Match = { file: DiffFileChange; row: HunkLine; side: Side }

/** The patch renderer anchors context rows by their new number, even for an old-side draft. */
export function matchReviewDrafts(preview: QuestionPreview, files: DiffFileChange[]) {
  const byPath = new Map<string, DiffFileChange[]>()
  for (const file of files) {
    for (const path of new Set([file.path, ...(file.status === 'renamed' && file.oldPath ? [file.oldPath] : [])])) {
      byPath.set(path, [...(byPath.get(path) ?? []), file])
    }
  }
  const parsed = new Map<DiffFileChange, HunkLine[]>()
  const comments: DiffLineComment[] = []
  const matched = new Set<string>()
  const ids = previewItemIds(preview)
  for (const [index, item] of (preview.items ?? []).entries()) {
    if (!item.file || !item.line) continue
    const candidates = (byPath.get(item.file) ?? []).flatMap((file): Match[] => {
      let rows = parsed.get(file)
      if (!rows) {
        rows = parsePatch(file.patch).hunks.flatMap((hunk) => hunk.lines)
        parsed.set(file, rows)
      }
      return rows.flatMap((row): Match[] => [
        ...(row.oldLine === item.line ? [{ file, row, side: 'LEFT' as const }] : []),
        ...(row.newLine === item.line && file.path === item.file ? [{ file, row, side: 'RIGHT' as const }] : []),
      ])
    })
    const match = matchingRow(item, candidates)
    if (!match) continue
    const { file, row } = match
    const id = ids[index]!
    matched.add(id)
    comments.push({ path: file.path, side: row.kind === 'del' ? 'old' : 'new', line: (row.newLine ?? row.oldLine)!, id, body: item.body })
  }
  return { comments, matched }
}

function matchingRow(item: QuestionPreviewItem, candidates: Match[]): Match | undefined {
  const hunk = item.hunk ? parsePatch(item.hunk).hunks : []
  const evidence = hunk.flatMap(({ lines }) => lines).filter((row) => row.oldLine === item.line || row.newLine === item.line)
  const possible = candidates.filter(({ row, side }) => (!item.side || item.side === side) && (
    hunk.length === 0 || evidence.some((line) => (side === 'LEFT' ? line.oldLine : line.newLine) === item.line && line.kind === row.kind && line.text === row.text)
  ))
  // Without side metadata GitHub's right side is the default for a path in the head. Prefer
  // the old side for a removed file, a rename's old path or when the draft's hunk identifies it.
  const right = possible.filter((match) => match.side === 'RIGHT')
  const chosen = item.side === undefined && right.length > 0 ? right : possible
  return chosen.length === 1 ? chosen[0] : undefined
}
