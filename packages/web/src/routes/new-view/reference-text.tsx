import { useMemo } from 'react'
import { useQueries } from '@tanstack/react-query'

import { runReferenceQuery } from '@/api/new-view-runs'
import { ReferenceChip } from '@/components/reference-chip'
import { ReferenceStatusProvider } from '@/components/reference-status'

/** A plain-text piece, or a pull request / issue number that resolved to one project. */
export type ReferencePiece =
  | { kind: 'text'; text: string }
  | { kind: 'PR' | 'Issue'; number: number; projectId: string; url?: string }

type Run = { projectId: string; prNumber?: number | undefined; prUrl?: string | undefined }

/** `#57`, `PR 57`, `PR #57`, `issue #12`, `pull request 9`: the word stays text, the number a chip. */
const REFERENCE = /(?:\b(PRs?|pull requests?|issues?)\s+)?(?<![\w/#&[])#(\d{1,7})\b|\b(PRs?|pull requests?|issues?)\s+(\d{1,7})\b/gi

/**
 * Splits text the new view draws on its own (a workspace's headline) into words and references.
 * A number becomes a reference only when it names one project: a PR some task of the workspace
 * opened, else any number in a one-project workspace. Anything else stays words, never a guess.
 */
export function referencePieces(text: string, projectIds: readonly string[], runs: readonly Run[]): ReferencePiece[] {
  const out: ReferencePiece[] = []
  const push = (value: string) => {
    if (!value) return
    const last = out.at(-1)
    if (last?.kind === 'text') last.text += value
    else out.push({ kind: 'text', text: value })
  }
  let at = 0
  for (const match of text.matchAll(REFERENCE)) {
    const word = match[1] ?? match[3]
    const number = Number(match[2] ?? match[4])
    const said = word ? (/^issue/i.test(word) ? 'Issue' : 'PR') : undefined
    const opened = runs.filter((run) => run.prNumber === number && projectIds.includes(run.projectId))
    const projects = new Set(opened.map((run) => run.projectId))
    const run = said !== 'Issue' && projects.size === 1 ? opened[0] : undefined
    const projectId = run?.projectId ?? (projectIds.length === 1 && said ? projectIds[0] : undefined)
    const kind = run ? 'PR' : said
    if (!projectId || !kind) continue
    push(text.slice(at, match.index))
    if (word) push(`${word} `)
    out.push({ kind, number, projectId, ...(run?.prUrl ? { url: run.prUrl } : {}) })
    at = match.index + match[0].length
  }
  push(text.slice(at))
  return out
}

/** Text with its PR and issue numbers as cezar's chips (a PR chip opens its task's changes). */
export function ReferenceText({ text, projectIds, about }: { text: string; projectIds: readonly string[]; about: string }) {
  const targets = useMemo(() => {
    const numbers = new Set([...text.matchAll(REFERENCE)].filter((match) => !/^issue/i.test(match[1] ?? match[3] ?? '')).map((match) => match[2] ?? match[4]!))
    return [...numbers].flatMap((pr) => projectIds.map((projectId) => runReferenceQuery(projectId, { pr })))
  }, [text, projectIds])
  const runs = useQueries({
    queries: targets,
    combine: (results) => results.some((result) => result.isPending) ? [] : results.flatMap((result) => result.data?.runs ?? []),
  })
  const pieces = useMemo(() => referencePieces(text, projectIds, runs), [text, projectIds, runs])
  if (pieces.every((piece) => piece.kind === 'text')) return text
  const requests = pieces.flatMap((piece) => (piece.kind === 'text' ? [] : [{ projectId: piece.projectId, kind: piece.kind, number: piece.number }]))
  return (
    <ReferenceStatusProvider requests={requests}>
      {pieces.map((piece, index) => {
        if (piece.kind === 'text') return piece.text
        // No URL: the chip links the project's registered repository itself.
        return (
          <ReferenceChip
            key={index}
            reference={{ kind: piece.kind, number: piece.number, ...(piece.url ? { url: piece.url } : {}) }}
            taskTitle={about}
            projectId={piece.projectId}
            className="align-middle"
          />
        )
      })}
    </ReferenceStatusProvider>
  )
}
