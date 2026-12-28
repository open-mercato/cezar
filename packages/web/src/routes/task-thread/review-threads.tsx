import { useQuery } from '@tanstack/react-query'
import { useState, useSyncExternalStore } from 'react'

import { githubReviewPrRef, isReviewPreview, type GithubReviewThread, type GithubReviewThreads, type QuestionPreview, type ReviewThreadSelection } from '@open-mercato/cezar-api-client'
import { getReviewThreads } from '@/api/client'
import { cn } from '@/lib/utils'

import { BoxCheck, useReviewBox } from './review-box'
import { ReviewDraftText } from './review-draft-presentation'

const choices = new Map<string, ReadonlySet<string>>()
const listeners = new Set<() => void>()
const emptyIds: ReadonlySet<string> = new Set()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const hasReviewThreads = (response: GithubReviewThreads | undefined): response is Extract<GithubReviewThreads, { available: true }> =>
  response?.available === true

export function useReviewThreads(preview: QuestionPreview | undefined, editing?: { prior?: ReviewThreadSelection | undefined }) {
  const [localIds, setLocalIds] = useState<ReadonlySet<string> | undefined>(() => editing ? new Set(editing.prior?.ids) : undefined)
  const report = isReviewPreview(preview) ? preview?.report : undefined
  const [projectId, runId, extra] = report?.split('/') ?? []
  const prUrl = githubReviewPrRef(preview?.prUrl)?.url
  const badUrl = preview?.prUrl !== undefined && !prUrl
  const enabled = Boolean(projectId && runId && extra === undefined && !badUrl)
  const query = useQuery({
    queryKey: ['review-threads', report, prUrl?.toLowerCase()],
    queryFn: ({ signal }) => getReviewThreads(projectId!, runId!, prUrl, { signal }),
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    retry: false,
  })
  const data = enabled ? query.data : undefined
  const available = hasReviewThreads(data) ? data : undefined
  const mismatched = available && prUrl && available.prUrl.toLowerCase() !== prUrl.toLowerCase()
  const current = !mismatched && !query.isError ? available : undefined
  const key = available && !mismatched && report
    ? JSON.stringify([report, available.prUrl.toLowerCase(), available.headSha.toLowerCase()])
    : undefined
  const rememberedIds = useSyncExternalStore(subscribe, () => key ? choices.get(key) ?? emptyIds : emptyIds, () => emptyIds)
  const selectedIds = localIds ?? rememberedIds
  const set = (next: ReadonlySet<string>) => {
    if (!key) return
    if (localIds) { setLocalIds(next); return }
    if (next.size) choices.set(key, next)
    else choices.delete(key)
    while (choices.size > 100) choices.delete(choices.keys().next().value!)
    for (const listener of listeners) listener()
  }
  const threads = current?.threads ?? []
  const selected = threads.filter((thread) => thread.canResolve && selectedIds.has(thread.id))
  const selection: ReviewThreadSelection | undefined = current && report && !query.isError && selected.length
    ? { report, prUrl: current.prUrl, headSha: current.headSha, ids: selected.map((thread) => thread.id) }
    : undefined
  return {
    threads,
    headSha: current?.headSha,
    selected: selection ? selected : [],
    selection,
    reason: badUrl || mismatched ? 'The review’s GitHub pull request could not be verified.'
      : query.isError ? 'Earlier review threads could not load.'
        : data?.available === false ? data.reason
        : current?.reason,
    loading: enabled && query.isPending,
    toggle: (id: string) => {
      if (!threads.some((thread) => thread.id === id && thread.canResolve)) return
      const next = new Set(selectedIds)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      set(next)
    },
    clear: () => set(emptyIds),
  }
}

export function ReviewThreadsStatus({ loading, reason }: { loading: boolean; reason?: string | undefined }) {
  if (loading) return <p role="status" className="text-label text-muted-foreground">Loading earlier review threads…</p>
  if (reason) return <p role="status" className="text-label text-muted-foreground [overflow-wrap:anywhere]">{reason}</p>
  return null
}

function location(thread: GithubReviewThread) {
  const line = thread.line ?? thread.originalLine
  return line === null ? thread.path : `${thread.path}:${line}`
}

export function ReviewThreadCard({ thread, selected, disabled, onToggle, showLocation }: {
  thread: GithubReviewThread
  selected: boolean
  disabled?: boolean | undefined
  onToggle: () => void
  showLocation?: boolean | undefined
}) {
  const box = useReviewBox()
  const hasAuthorReply = thread.comments.slice(1).some((comment) => comment.fromPrAuthor)
  return (
    <article data-slot="earlier-review-thread" data-thread-id={thread.id} className={cn('flex min-w-0 flex-col gap-2 rounded-md border border-border bg-card p-3 whitespace-normal', box && 'rounded-xl border-0 bg-foreground/4 px-3.5')}>
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-meta text-muted-foreground">
        <h4 className="font-semibold text-foreground">Earlier thread</h4>
        {showLocation ? <code className="[overflow-wrap:anywhere]">{location(thread)}</code> : null}
        <span>{thread.resolved ? 'Resolved' : 'Unresolved'}</span>
        {hasAuthorReply ? <span>Author replied</span> : null}
        {thread.outdated ? <span>Outdated line</span> : null}
      </header>
      {thread.comments.map((comment, index) => (
        <div key={index} className={index === 0 ? undefined : 'min-w-0 border-l border-border pl-3'}>
          <p className="mb-1 text-meta font-semibold text-muted-foreground">
            {comment.author ?? 'Deleted user'}{comment.fromPrAuthor ? ' · PR author' : ''}
          </p>
          <ReviewDraftText text={comment.body} slot="earlier-review-comment" />
        </div>
      ))}
      {thread.moreReplies ? <p className="text-label text-muted-foreground">More replies are available on GitHub.</p> : null}
      {thread.canResolve ? box ? (
        <BoxCheck className="-ml-2 w-fit flex-row-reverse px-2 text-label font-medium" checked={selected} disabled={disabled} onChange={onToggle}>Resolve after posting</BoxCheck>
      ) : (
        <label className="inline-flex w-fit items-center gap-2 text-label font-medium pointer-coarse:min-h-11">
          <input type="checkbox" className="size-4 accent-primary" checked={selected} disabled={disabled} onChange={onToggle} />
          Resolve after posting
        </label>
      ) : !thread.resolved ? <p className="text-label text-muted-foreground">Resolution is unavailable with this review or GitHub account.</p> : null}
    </article>
  )
}

export function SelectedReviewThreads({ threads }: { threads: readonly GithubReviewThread[] }) {
  if (!threads.length) return null
  return (
    <section aria-label="Threads to resolve after posting" className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3 text-label">
      <h3 className="font-semibold text-foreground">Threads to resolve after posting ({threads.length})</h3>
      <ul className="flex min-w-0 flex-col gap-2">
        {threads.map((thread) => (
          <li key={thread.id} data-thread-id={thread.id} className="min-w-0 [overflow-wrap:anywhere]">
            <code>{location(thread)}</code>
            <p className="text-muted-foreground">{thread.comments[0]!.author ?? 'Deleted user'}</p>
            <ReviewDraftText text={thread.comments[0]!.body} slot="selected-review-thread-comment" />
          </li>
        ))}
      </ul>
    </section>
  )
}
