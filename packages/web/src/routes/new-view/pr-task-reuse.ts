import { CHANGE_PATH } from '@open-mercato/cezar-api-client'
import type { QuestionPreview, RunIndexEntry } from '@open-mercato/cezar-api-client'

import { ApiError, continueProjectRun, sendProjectRunMessage } from '@/api/client'
import { taskReference } from '@/lib/tasks-table'

const PR_URL_RE = new RegExp(String.raw`${CHANGE_PATH}(\d+)\b`, 'i')
const PR_NUM_RE = /\bPR\s*#?(\d+)\b|#(\d+)\b|^\s*(\d+):\s*/i
const PR_FIX_RE = /\b(?:fix(?:es|ed|ing)?|address(?:es|ed|ing)?\s+(?:review|findings|comments)|follow-?up|rebase(?:d|s|ing)?|resolve\s+conflicts?|autofix)\b/i
const PR_REVIEW_RE = /\b(?:re-?)?review(?:s|ed|ing)?\b/i

export function extractPrNumberFromText(text: string): number | undefined {
  const url = PR_URL_RE.exec(text)?.[1]
  if (url) return Number(url)
  const match = PR_NUM_RE.exec(text)
  const raw = match?.[1] ?? match?.[2] ?? match?.[3]
  return raw ? Number(raw) : undefined
}

export function classifyNewViewPrTask(
  workflow: string,
  text: string,
): { kind: 'review' | 'fix'; prNumber: number } | undefined {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  const prNumber = extractPrNumberFromText(firstLine) ?? extractPrNumberFromText(text)
  if (prNumber === undefined) return undefined
  if (/review/i.test(workflow)) return { kind: 'review', prNumber }
  if (PR_FIX_RE.test(firstLine)) return { kind: 'fix', prNumber }
  if (PR_REVIEW_RE.test(firstLine)) return { kind: 'review', prNumber }
  return undefined
}

function isReviewRunEntry(run: RunIndexEntry): boolean {
  if (/review/i.test(run.workflow)) return true
  const label = run.titleSummary ?? run.title
  return PR_REVIEW_RE.test(label) && !PR_FIX_RE.test(label)
}

/** Find the newest reusable review or fix task for a PR in a given project. */
export function findExistingPrRun(
  runs: readonly RunIndexEntry[],
  projectId: string,
  prNumber: number,
  kind: 'review' | 'fix',
): RunIndexEntry | undefined {
  const matches = runs.filter((run) => {
    if (run.projectId !== projectId) return false
    if (run.archived || run.status === 'failed' || run.status === 'cancelled') return false
    const ref = taskReference(run)
    const runPr = (ref?.kind === 'PR' ? ref.number : undefined) ?? extractPrNumberFromText(run.titleSummary ?? run.title)
    if (runPr !== prNumber) return false
    const review = isReviewRunEntry(run)
    return kind === 'review' ? review : !review
  })
  matches.sort((a, b) => (b.lastActivityAt ?? b.createdAt).localeCompare(a.lastActivityAt ?? a.createdAt))
  return matches[0]
}

/** Deliver to a live task, or continue a finished one (409 from /messages). */
export async function continueExistingPrRun(projectId: string, runId: string, text: string): Promise<void> {
  try {
    await sendProjectRunMessage(projectId, runId, { text })
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      await continueProjectRun(projectId, runId, { text })
      return
    }
    throw error
  }
}

/** Continue the task named on a review preview's `report` (`projectId/runId`). */
export function continueFromReviewReport(preview: QuestionPreview | undefined, text: string): Promise<void> {
  const report = preview?.report
  const slash = report?.indexOf('/') ?? -1
  if (!report || slash <= 0 || slash === report.length - 1) {
    return Promise.reject(new Error('Couldn’t continue the review task.'))
  }
  return continueExistingPrRun(report.slice(0, slash), report.slice(slash + 1), text)
}
