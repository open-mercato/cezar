import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useMemo, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'

import { CHANGE_PATH, parseQuestionKey, previewItemIds, reviewRunPrPin, type ApiRun, type GithubReviewThread, type QuestionPreview, type QuestionPreviewItem } from '@open-mercato/cezar-api-client'
import { getGithubPrChanges } from '@/api/client'
import { useGoalMessages } from '@/api/goals'
import { useQuestions } from '@/api/questions'
import { useProjectRepoBase, useProjects } from '@/api/queries'
import { Diff } from '@/components/diff'
import { Button, buttonVariants } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useActiveProjectId } from '@/lib/project-router'
import { taskWorkspaceFor } from '@/lib/task-workspace-bridge'
import { cn } from '@/lib/utils'
import { taskPath } from '@/routes/manager/manager-session-card'
import { goalIdOf, goalPath, goalTaskPath, isNewViewPathname, workspaceIdOf } from '@/routes/new-view/paths'

import { draftItemIdentity, normalizeReviewPreview, reviewDraftVersion, reviewSelectionTarget, withTaskReport } from '../task-thread/draft-selection'
import { RunHeader } from '../task-thread/run-header'
import { useReviewDraftDecisions, type ReviewDraftDecision } from '../task-thread/review-draft-decisions'
import { ReviewDraftText } from '../task-thread/review-draft-presentation'
import { ReviewThreadCard, ReviewThreadsStatus, useReviewThreads } from '../task-thread/review-threads'
import { matchReviewDrafts, reviewDiffFiles } from './review-draft-anchors'

const CHANGE_PATHNAME = new RegExp(String.raw`^(.*)${CHANGE_PATH}(\d+)\/?$`)

type ReviewSource = { preview: QuestionPreview; confirm: string; at: string; projectId: string; own?: boolean }

export function useReviewTaskDrafts(run: ApiRun) {
  const projectId = useActiveProjectId()
  const { pathname, state } = useLocation()
  const managerId = workspaceIdOf(pathname)
  const goalId = goalIdOf(pathname)
  const [params] = useSearchParams()
  const requested = params.get('review')
  const enabled = isNewViewPathname(pathname) || requested !== null
  const likelyReview = enabled && (requested !== null || /\breview\b/i.test(`${run.workflow} ${run.titleSummary ?? run.title}`) || run.asks?.some((ask) => normalizeReviewPreview(ask.preview)?.kind === 'review') === true)
  const questions = useQuestions(likelyReview)
  const goal = useGoalMessages(managerId ?? undefined, goalId ?? undefined)
  if (!enabled || !projectId || run.archived) return undefined

  const report = `${projectId}/${run.id}`
  const taskUrl = managerId && goalId
    ? `${goalTaskPath(managerId, goalId, projectId, run.id)}#ask`
    : `${taskPath(projectId, run.id)}/chat#ask`
  const back = typeof state?.from === 'string' && /^\/(?![/\\])/.test(state.from) ? state.from : undefined
  const sources: ReviewSource[] = []
  const add = (value: QuestionPreview | undefined, at: string, confirm: string, own?: boolean) => {
    const preview = normalizeReviewPreview(value)
    if (preview?.kind === 'review' && preview.report === report) sources.push({ preview, at, confirm, projectId, ...(own ? { own } : {}) })
  }
  for (const ask of run.asks ?? []) {
    if (!ask.closed && ask.questions.length === 1 && ask.preview) add(withTaskReport(ask.preview, projectId, run), ask.askedAt, taskUrl, true)
  }
  for (const item of questions.data?.open ?? []) {
    if (item.questions.length !== 1 || !item.preview) continue
    if (item.source.kind === 'task' && item.source.projectId === projectId && item.source.runId === run.id) {
      add(withTaskReport(item.preview, projectId, run), item.askedAt, taskUrl, true)
    } else if (item.source.kind === 'manager') {
      const key = parseQuestionKey(item.key)
      if (key?.kind === 'manager') add(item.preview, item.askedAt, back ?? `/manager/${encodeURIComponent(key.managerId)}#decision-${encodeURIComponent(key.messageId)}`)
    }
  }
  if (managerId && goalId) {
    for (const message of goal.data?.messages ?? []) {
      if (message.kind !== 'assistant' || message.streaming || message.askAnswer !== undefined || message.askClosed || message.ask?.questions.length !== 1) continue
      add(message.ask.preview, message.at, `${goalPath(managerId, goalId)}#decision-${encodeURIComponent(message.id)}`)
    }
  }
  const sorted = sources.sort((first, second) => second.at.localeCompare(first.at))
  return requested ? sorted.find(({ preview }) => reviewDraftVersion(preview) === requested) : sorted[0]
}

/** A PR number by itself is meaningful only in the project that owns the report. */
export function reviewTarget(run: ApiRun, preview: QuestionPreview, repoBase: string | undefined) {
  const pinned = reviewRunPrPin(run)
  const head = preview.reviewHeadSha ?? pinned?.headSha
  const url = preview.prUrl ?? run.referencedPullRequestUrl ?? run.pullRequestUrl
  if (!repoBase) return undefined
  if (!url) {
    const number = pinned?.number ?? run.prNumber
    return number && Number.isSafeInteger(number) && number > 0 ? { number, head } : undefined
  }
  try {
    const target = new URL(url)
    const repo = new URL(repoBase)
    if (!/^https?:$/.test(target.protocol) || target.host.toLowerCase() !== repo.host.toLowerCase() || target.username || target.password) return undefined
    const match = CHANGE_PATHNAME.exec(target.pathname)
    if (match?.[1]?.toLowerCase() !== repo.pathname.replace(/\/+$/, '').toLowerCase()) return undefined
    const number = Number(match?.[2])
    if (!Number.isSafeInteger(number) || number <= 0 || (pinned && pinned.number !== number)) return undefined
    return { number, head }
  } catch {
    return undefined
  }
}

const NO_FILES = [] as const
const NO_THREADS = [] as const
const BODY_MAX = 8000
const PENDING = { status: 'pending' } as const

export function ReviewTaskDrafts({ run, source, embedded }: { run: ApiRun; source: ReviewSource; embedded?: boolean }) {
  const { preview, projectId, confirm } = source
  const repoBase = useProjectRepoBase(projectId)
  const projects = useProjects()
  const target = reviewTarget(run, preview, repoBase)
  const changes = useQuery({
    queryKey: ['review-pr-changes', projectId, target?.number],
    queryFn: ({ signal }) => getGithubPrChanges(target!.number, { projectId }, { signal }),
    enabled: target !== undefined,
    staleTime: 60_000,
    retry: false,
  })
  const data = changes.data
  const changedHead = data?.available === true && target?.head && data.headSha.toLowerCase() !== target.head.toLowerCase()
  const diffFiles = data?.available && !changedHead ? data.files : NO_FILES
  const files = useMemo(() => reviewDiffFiles(diffFiles), [diffFiles])
  const { comments, matched } = useMemo(() => matchReviewDrafts(preview, files), [preview, files])
  const { decisions, update } = useReviewDraftDecisions(preview)
  const earlier = useReviewThreads(preview)
  const sameHead = data?.available && data.headSha.toLowerCase() === earlier.headSha?.toLowerCase()
  const unmatchedHeadingId = useId()
  const unmatchedThreadsId = useId()
  const ids = previewItemIds(preview)
  const items = new Map((preview.items ?? []).map((item, index) => [ids[index]!, item]))
  const loading = repoBase === undefined ? projects.isPending : target !== undefined && changes.isPending
  // An unmatched draft stays available for individual review, but needs an explicit keep decision.
  useEffect(() => {
    if (!loading) update(new Map(ids.filter((id) => !matched.has(id) && !decisions.has(id)).map((id) => [id, PENDING])), true)
  }, [loading, ids, matched, decisions, update])
  const card = (id: string, unmatched = false) => {
    const item = items.get(id)!
    const key = JSON.stringify([reviewSelectionTarget(preview), id, draftItemIdentity(item)])
    return <DraftCard key={key} id={id} item={item} decision={decisions.get(id)} onChange={(decision) => update(new Map([[id, decision]]))} unmatched={unmatched} />
  }
  const unmatched = loading ? [] : ids.filter((id) => !matched.has(id))
  const anchoredThreads = useMemo(() => matchReviewDrafts({
    items: (sameHead ? earlier.threads : NO_THREADS).flatMap((thread) => thread.outdated || !thread.line ? [] : [{
      id: thread.id, file: thread.path, line: thread.line, side: thread.side, body: thread.comments[0]!.body,
    }]),
  }, files), [sameHead, earlier.threads, files])
  const unmatchedThreads = loading ? [] : earlier.threads.filter((thread) => !anchoredThreads.matched.has(thread.id))
  // Diff comment keys must be distinct even if a draft ID happens to match a GitHub node ID.
  const threadPrefix = 'earlier:'
  const threadByKey = new Map(earlier.threads.map((thread) => [`${threadPrefix}${thread.id}`, thread]))
  const allComments = [...comments, ...anchoredThreads.comments.map((comment) => ({ ...comment, id: `${threadPrefix}${comment.id}` }))]
  const threadCard = (thread: GithubReviewThread, showLocation = false) => (
    <ReviewThreadCard key={thread.id} thread={thread} showLocation={showLocation} selected={earlier.selection?.ids.includes(thread.id) ?? false} onToggle={() => earlier.toggle(thread.id)} />
  )
  return (
    <div data-route="task-changes" className="flex min-h-full min-w-0 flex-col md:h-full">
      {embedded ? null : <RunHeader run={run} tab="changes" />}
      <section data-slot="review-task-drafts" aria-label="Review drafts" className="min-h-0 min-w-0 flex-1 space-y-4 px-4 py-4 md:overflow-auto md:px-6">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ui font-semibold text-foreground">Review drafts</h2>
          {unmatched.length > 0 && files.length > 0 ? <a href={`#${unmatchedHeadingId}`} className="text-label text-muted-foreground underline underline-offset-4">Review {unmatched.length} without line context</a> : null}
          {unmatchedThreads.length > 0 && files.length > 0 ? <a href={`#${unmatchedThreadsId}`} className="text-label text-muted-foreground underline underline-offset-4">Earlier threads without line context ({unmatchedThreads.length})</a> : null}
          {loading ? null : (
            <Link
              to={confirm}
              onClick={(event) => {
                if (embedded && source.own && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) taskWorkspaceFor(run.id)?.openView('session')
              }}
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'pointer-coarse:min-h-11')}
            >Review and confirm</Link>
          )}
        </header>
        {loading ? <p role="status" className="text-label text-muted-foreground">Loading pull request diff…</p> : null}
        {changedHead ? <p role="status" className="text-label text-muted-foreground">The pull request head changed since this review.</p> : null}
        {data?.available && data.truncated ? <p role="status" className="text-label text-muted-foreground">{data.reason ?? 'The pull request diff is incomplete.'}</p> : null}
        <ReviewThreadsStatus loading={earlier.loading} reason={earlier.reason} />
        {files.length ? <Diff files={files} wrap comments={allComments} renderComment={(comment) => {
          const thread = threadByKey.get(comment.id)
          return thread ? threadCard(thread) : card(comment.id)
        }} /> : null}
        {unmatched.length > 0 ? (
          <section aria-label="Drafts without a matching line" className="flex min-w-0 flex-col gap-2">
            <h3 id={unmatchedHeadingId} className="font-semibold text-foreground">Drafts without a matching line</h3>
            <p className="text-label text-muted-foreground">Review these individually. Accept a draft to include it in the final selection.</p>
            {unmatched.map((id) => card(id, true))}
          </section>
        ) : null}
        {unmatchedThreads.length > 0 ? (
          <section aria-labelledby={unmatchedThreadsId} className="flex min-w-0 flex-col gap-2">
            <h3 id={unmatchedThreadsId} className="font-semibold text-foreground">Earlier threads without a matching line</h3>
            {unmatchedThreads.map((thread) => threadCard(thread, true))}
          </section>
        ) : null}
      </section>
    </div>
  )
}

function DraftCard({ id, item, decision, onChange, unmatched }: {
  id: string
  item: QuestionPreviewItem
  decision: ReviewDraftDecision | undefined
  onChange: (decision: ReviewDraftDecision | undefined) => void
  unmatched: boolean
}) {
  const [edit, setEdit] = useState<string>()
  const [why, setWhy] = useState(false)
  const body = decision?.body ?? item.body
  const status = decision?.status
  return (
    <article data-slot="review-draft" data-comment-id={id} data-side={item.side} data-status={status ?? 'proposed'} className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-card p-3 whitespace-normal">
      <header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground">
        {unmatched ? <code className="min-w-0 [overflow-wrap:anywhere]">{item.file ? `${item.file}${item.line ? `:${item.line}` : ''}` : `Draft ${id}`}{item.side ? ` (${item.side.toLowerCase()})` : ''}</code> : null}
        {item.severity ? <strong className="rounded bg-muted px-1.5 py-0.5 text-foreground">{item.severity}</strong> : null}
        {status === 'accepted' ? <span>{decision?.body === undefined ? 'Accepted' : 'Edited · accepted'}</span> : status === 'dismissed' ? <span>Dismissed</span> : null}
      </header>
      {edit !== undefined ? (
        <>
          <Textarea value={edit} onChange={(event) => setEdit(event.target.value)} rows={3} maxLength={BODY_MAX} aria-label="Edit draft comment" autoFocus />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={!edit.trim()} className="pointer-coarse:min-h-11" onClick={() => {
              onChange({ status: 'accepted', ...(edit !== item.body ? { body: edit } : {}) })
              setEdit(undefined)
            }}>Save and accept</Button>
            <Button type="button" size="sm" variant="ghost" className="pointer-coarse:min-h-11" onClick={() => setEdit(undefined)}>Cancel</Button>
          </div>
        </>
      ) : (
        <>
          <ReviewDraftText text={body} slot="review-draft-text" className={cn(status === 'dismissed' && 'line-through opacity-60')} />
          <div className="flex flex-wrap gap-1">
            {status !== 'accepted' && status !== 'dismissed' ? <Button type="button" size="sm" variant="outline" className="pointer-coarse:min-h-11" onClick={() => onChange({ ...decision, status: 'accepted' })}>Accept</Button> : null}
            {status !== 'dismissed' ? (
              <>
                <Button type="button" size="sm" variant="ghost" className="pointer-coarse:min-h-11" onClick={() => setEdit(body)}>Edit</Button>
                <Button type="button" size="sm" variant="ghost" className="pointer-coarse:min-h-11" onClick={() => onChange({ ...decision, status: 'dismissed' })}>Dismiss</Button>
              </>
            ) : <Button type="button" size="sm" variant="ghost" className="pointer-coarse:min-h-11" onClick={() => onChange(unmatched ? PENDING : undefined)}>Undo</Button>}
            <Button type="button" size="sm" variant="ghost" className="pointer-coarse:min-h-11" aria-expanded={why} onClick={() => setWhy(!why)}>Why</Button>
          </div>
          {why ? <ReviewDraftText text={item.why ?? 'This draft has no separate explanation.'} slot="review-draft-why" /> : null}
        </>
      )}
    </article>
  )
}
