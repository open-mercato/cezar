import { useMutation, useQueryClient } from '@tanstack/react-query'
import { FileDiffIcon, GitCommitHorizontalIcon } from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { useParams, useSearchParams } from 'react-router'

import { ApiError, getRunFile, openRunFileInApp, runFileRawUrl } from '@/api/client'
import { queryKeys, useGithubReviewComments, useReplyToGithubReviewComment, useHealth, useRepo, useRun, useRunChanges } from '@/api/queries'
import type { ApiRun, ChangedFile } from '@open-mercato/cezar-api-client'
import { CenteredState } from '@/components/centered-state'
import { canPreviewMarkdown, Diff, type DiffHandle, type DiffMode, type DiffRevealTarget } from '@/components/diff'
import { toast } from '@/components/ui/toaster'
import { gitActionPolicy, type GitActionId } from '@/lib/git-actions'
import { useIsDesktop } from '@/lib/use-desktop'

import { isOwnLineComment, useDiffComments } from '../task-thread/diff-comments'
import { useContinueAction } from '../task-thread/follow-up-engine'
import { revealFromSearch } from '../task-thread/review-comments-block'
import { TaskComposer, TaskDock } from '../task-thread/task-composer'
import { useDraft } from '../task-thread/thread-draft'
import { useKeyboardInsetVar } from '@/lib/keyboard-inset'
import { isRunActive } from '../task-thread/run-actions'
import { cn } from '@/lib/utils'
import { useRememberedState } from '@/lib/view-memory'
import { RunHeader } from '../task-thread/run-header'
import { RunUsage } from '../task-thread/run-usage'
import { ChangesTree } from './changes-tree'
import { TreePaneResizeHandle, treePaneWidthProps, useTreePaneWidth } from './tree-pane-resize'
import { buildFileTree } from './file-tree'
import { GitTabLoadError, GitTabLoading } from './git-tab-loading'
import { GitToolbar } from './git-toolbar'
import { ReviewTaskDrafts, useReviewTaskDrafts } from './review-task-drafts'
import type { DiffNewLineComment } from '@/components/diff/types'
import { trackDiffCommentAdded } from '@/lib/telemetry'
import { reviewCommentsBelong, taskReviewPr } from '@/lib/task-review-pr'
import type { DiffExternalThread } from '@/components/diff'
import {
  GithubCommentsOffDiff,
  GithubReviewThreadCard,
  reviewThreadComment,
  type ReviewThread,
  groupReviewThreads,
  placeReviewThreads,
} from './github-review-comments'

/**
 * `/tasks/:id/changes` — the session git view's Changes tab (spec §"Session git view —
 * Changes & Files tabs (#390)", R5 Step 1.5): the run header with the Changes tab active,
 * the git action toolbar (rendered VERBATIM from `gitActionPolicy` — the rules live there),
 * the collapsible file tree, and the `<Diff>` facade over `GET /api/runs/:id/changes`.
 *
 * Below `md` the view forces unified+wrap (spec: "unified+wrap forced <md") and hides the
 * tree — the per-file sticky headers carry the file names, and a 360px phone has no honest
 * room for a second column.
 *
 * From `md` up the view is a SPLIT layout, in CSS alone: the route fills `main` (`md:h-full`), the
 * header and toolbar keep their natural height, and the body below is two columns that each scroll
 * on their own. Nothing is sized from the header (#918, and the takeover line that outgrew a
 * hard-coded `10rem` offset), so a header of any height can neither clip the tree nor cover a
 * diff file header. Below `md` the page scrolls as one, as before.
 */
export function TaskChangesRoute() {
  const { id } = useParams<{ id: string }>()
  const run = useRun(id)

  if (run.isPending) return <GitTabLoading tab="changes" />
  if (run.isError) return <GitTabLoadError tab="changes" error={run.error} />
  // Keyed on the run: its tree and diff columns are scrollers of their own, which the shell's
  // per-pathname reset of `main` never touches, so a new task must mean a fresh pair at the top.
  return <ChangesView key={run.data.id} run={run.data} />
}

type ChangesViewProps = {
  run: ApiRun
  /** `embedded` drops the run header for a task-workspace column (spec `2026-10-07-task-workspace` §5.1);
   *  `stateKey` remembers the selection across layout switches (`lib/view-memory.ts`). */
  embedded?: boolean
  stateKey?: string
}

export function ChangesView(props: ChangesViewProps) {
  const review = useReviewTaskDrafts(props.run)
  return review ? <ReviewTaskDrafts run={props.run} source={review} embedded={props.embedded ?? false} /> : <WorktreeChangesView {...props} />
}

function WorktreeChangesView({ run, embedded = false, stateKey }: ChangesViewProps) {
  const health = useHealth()
  // The remote that decides whether Push is offered comes from the PROJECT-scoped `/repo`, not
  // from `/api/health.repo`: health is bound to the boot folder, so a cezar booted outside a git
  // repo reported no remote for every project (#791).
  const repo = useRepo()
  // Poll while the run is active so writes appear as the agent makes them.
  const changes = useRunChanges(run.id, isRunActive(run.status))
  const desktop = useIsDesktop()

  const [mode, setMode] = useState<DiffMode>('unified')
  const [wrap, setWrap] = useState(false)
  const [preview, setPreview] = useState(false)
  const [selected, setSelected] = useRememberedState<string | null>(stateKey, null)
  const diffRef = useRef<DiffHandle | null>(null)
  const treePaneRef = useRef<HTMLElement | null>(null)
  const [treeWidth, setTreeWidth] = useTreePaneWidth()
  const treeWidthProps = treePaneWidthProps(treeWidth)
  // Line comments for the agent (self-review): drafted here, and sent from the SAME composer the
  // Session tab docks — floated here while there is something to send, so the review can be given
  // a message (or a skill) without leaving the diff. This route is the one host of both drafts.
  const diffComments = useDiffComments(run.id)
  const { add: addDiffComment } = diffComments
  // Counted only once the store accepted it; `start` is set exactly when the comment covers a range.
  const addComment = useCallback(
    (comment: DiffNewLineComment) => {
      const added = addDiffComment(comment)
      if (added) trackDiffCommentAdded(comment.start ? 'multi_line' : 'single_line')
      return added
    },
    [addDiffComment],
  )
  const commentCount = diffComments.comments.length
  const composerDraft = useDraft(run.id, 'composer')
  // Shown once there are comments, kept while a typed message is unsent — so deleting the last
  // comment never whisks away a half-written reply — and kept while a send is in flight: the
  // composer clears optimistically, and a box that vanished mid-send could not show the outcome.
  const [sending, setSending] = useState(false)
  // The dock opens for COMMENTS. Once open, a typed message keeps it up after the last comment
  // goes; but a draft left on the Session tab, with no comment here, never pulls it up on its own.
  const [dockHeld, setDockHeld] = useState(false)
  if (commentCount > 0 && !dockHeld) setDockHeld(true)
  if (dockHeld && commentCount === 0 && !composerDraft.hasDraft && !sending) setDockHeld(false)
  const showDock = commentCount > 0 || sending || (dockHeld && composerDraft.hasDraft)
  // The dock floats OVER the diff and the file tree. It takes no room of its own (a negative top
  // margin cancels its height), so the content gets that height back as bottom padding instead —
  // from md up inside each scroll column, on phones on the page body — and its last lines can still
  // be scrolled up above the box while the columns stay visible around it.
  const [dockHeight, setDockHeight] = useState(0)
  const dockRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) {
      setDockHeight(0)
      return
    }
    setDockHeight(element.offsetHeight)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setDockHeight(element.offsetHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  // The user's own line comments: what the diff draws and the tree counts. GitHub threads added to
  // the chat ride the review (and keep the dock up) but are drawn as the GitHub thread itself.
  const ownLineComments = useMemo(() => diffComments.comments.filter(isOwnLineComment), [diffComments.comments])
  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const comment of ownLineComments) counts.set(comment.path, (counts.get(comment.path) ?? 0) + 1)
    return counts
  }, [ownLineComments])

  const queryClient = useQueryClient()
  const invalidateRuns = () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
  const onError = (error: Error) => toast(error.message, { tone: 'danger' })

  // Diff pane "open in default app" (#365, local mode only) — the mutation itself is safe to
  // wire unconditionally; only its trigger (the `onOpenInApp` prop below) is capability-gated.
  const openImage = useMutation({
    mutationFn: (path: string) => openRunFileInApp(run.id, path),
    onError,
  })

  // A 409 from /changes is an answer, not an outage: "no worktree — …" (or a git failure).
  const changesRefused = changes.isError && changes.error instanceof ApiError && changes.error.status === 409

  const files = changes.data?.files ?? NO_FILES
  const baseSha = changes.data?.baseSha
  // The toolbar, totals and tree are cheap and paint at once; the diff renders in the background
  // as a deferred value, which React interrupts for anything urgent — a click on Chat never waits
  // for a big diff to finish rendering. Until its first pass lands the pane says so.
  const diffFiles = useDeferredValue(files, NO_FILES)
  const diffRendering = diffFiles !== files
  const diffShown = !changes.isPending && !changes.isError && files.length > 0
  const tree = useMemo(() => buildFileTree(files), [files])
  // The task PR's GitHub review threads: read-only, drawn beside the user's own self-review
  // comments; one enters them only through its "Add to chat" button.
  // A PR only declared with `CEZ:PR` counts once GitHub confirms its head is this task's branch: a
  // review task declares the PR it reviews the same way. The server checks the head before fetching
  // any comment, and a mismatch is never asked again.
  const taskPr = taskReviewPr(run)
  const reviewPr = taskPr?.number
  const reviewComments = useGithubReviewComments(reviewPr, taskPr?.requireHead)
  const reviewData = reviewCommentsBelong(taskPr, reviewComments.data) ? reviewComments.data : undefined
  const placed = useMemo(
    () => placeReviewThreads(groupReviewThreads(reviewData?.comments ?? []), files),
    [reviewData, files],
  )
  const externalThreads = useMemo(() => [...placed.anchored.values()].map((entry) => entry.anchor), [placed])
  // Every GitHub comment on a file, replies and off-diff ones included — badged like the user's own.
  const githubCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const comment of reviewData?.comments ?? []) counts.set(comment.path, (counts.get(comment.path) ?? 0) + 1)
    return counts
  }, [reviewData])
  // "Add to chat": the thread joins the review as a chip in the message box, like any other comment,
  // and goes with the next message. The diff draws no extra card for it. Pressed twice, kept once.
  const { comments: ownComments, ready: commentsReady } = diffComments
  const addThreadToChat = useCallback(
    (thread: ReviewThread, anchor?: DiffExternalThread) => {
      const comment = reviewThreadComment(thread, anchor)
      if (!comment || !commentsReady) return undefined
      return () => {
        const held = ownComments.some((c) => c.github?.url === comment.github?.url)
        if (held) return toast('Already in the chat — it goes with your next message.')
        if (addDiffComment(comment)) toast('Added to the chat — it goes with your next message.')
        else toast('Could not add it — your review is full.', { tone: 'danger' })
      }
    },
    [addDiffComment, commentsReady, ownComments],
  )
  // "Reply": posted to the GitHub thread with the user's own `gh` (always under the thread's root —
  // GitHub threads no deeper). A refusal keeps the text in the box and says why.
  const { mutateAsync: postReply } = useReplyToGithubReviewComment(reviewPr, taskPr?.requireHead)
  const replyToThread = useCallback(
    (thread: ReviewThread) => async (body: string) => {
      try {
        await postReply({ commentId: thread.root.id, body })
        toast('Reply posted on GitHub.')
        return true
      } catch (error) {
        toast(error instanceof Error ? error.message : 'GitHub did not take the reply.', { tone: 'danger' })
        return false
      }
    },
    [postReply],
  )
  const canReply = reviewData?.available === true
  const renderExternalThread = useCallback(
    (anchor: DiffExternalThread) => {
      const entry = placed.anchored.get(anchor.id)
      return entry ? (
        <GithubReviewThreadCard
          thread={entry.thread}
          onAddToChat={addThreadToChat(entry.thread, entry.anchor)}
          onReply={canReply ? replyToThread(entry.thread) : undefined}
        />
      ) : null
    },
    [placed, addThreadToChat, canReply, replyToThread],
  )
  const hasMarkdown = useMemo(() => files.some(canPreviewMarkdown), [files])

  // Phones force the readable combination; the toggles only exist ≥md (toolbar hides them).
  const effectiveMode: DiffMode = desktop ? mode : 'unified'
  const effectiveWrap = desktop ? wrap : true

  // The renderer's own ready signal (#1286): it lands after a lazy chunk, or never (fallback).
  const [diffReady, setDiffReady] = useState(false)
  // Through the facade's handle, not the DOM: past `diff-scroll.ts`'s threshold the diff is
  // virtualized and the picked file may not be mounted to scroll to. A file alone scrolls to its
  // top (and leaves a held-back large file closed); a comment or line reveals that exact spot.
  type Jump = { path: string } | DiffRevealTarget
  const jump = useCallback((target: Jump) => {
    const handle = diffRef.current
    if ('side' in target && handle?.reveal) handle.reveal(target)
    else handle?.scrollToPath(target.path)
  }, [])
  // The tree and the dock paint before the diff: a jump asked for meanwhile waits for the diff and
  // its lazily loaded renderer, the way a reveal from the URL does below.
  const [pendingJump, setPendingJump] = useState<Jump | null>(null)
  const jumpOrWait = useCallback(
    (target: Jump) => {
      if (diffReady && !diffRendering) jump(target)
      else setPendingJump(target)
    },
    [diffReady, diffRendering, jump],
  )
  useEffect(() => {
    if (pendingJump === null || diffRendering) return
    if (!diffReady) return
    jump(pendingJump)
    setPendingJump(null)
  }, [diffReady, diffRendering, jump, pendingJump])
  const selectFile = (path: string) => {
    setSelected(path)
    jumpOrWait({ path })
  }
  /** To one comment or line — the exact spot, not the top of its file — wherever the renderer can. */
  const revealOrScroll = useCallback(
    (target: DiffRevealTarget) => {
      setSelected(target.path)
      jumpOrWait(target)
    },
    [jumpOrWait, setSelected],
  )

  // Arrived from a link to a comment or a line (a chip on the Session tab, a review in the
  // transcript): reveal it once the diff has rendered. The renderer is a lazy chunk, so its handle
  // may appear a moment after the files do — wait for its ready signal. Once per target.
  const [searchParams] = useSearchParams()
  const searchTarget = useMemo(() => revealFromSearch(searchParams), [searchParams])
  const revealed = useRef<string | null>(null)
  useEffect(() => {
    if (!searchTarget || !diffShown || diffRendering) return
    const key = searchParams.toString()
    if (revealed.current === key) return
    if (!diffReady) return
    revealed.current = key
    revealOrScroll(searchTarget)
  }, [diffReady, diffRendering, diffShown, revealOrScroll, searchParams, searchTarget])

  return (
    // Embedded, the tree follows the COLUMN's width (container query), not the window's: a third
    // of a wide screen has no room for a 240px tree beside the diff.
    <div data-route="task-changes" className={cn('flex min-h-full flex-col md:h-full', embedded && '@container')}>
      {embedded ? null : <RunHeader run={run} tab="changes" />}

      <GitToolbar
        branch={run.branch}
        stat={changes.data?.stat}
        mode={effectiveMode}
        wrap={effectiveWrap}
        preview={preview}
        onModeChange={setMode}
        onWrapChange={setWrap}
        onPreviewChange={hasMarkdown ? setPreview : undefined}
      />

      {changes.data?.repointedHead ? (
        <p data-slot="repointed-head-note" className="border-b px-4 py-2 text-label text-muted-foreground md:px-6">
          HEAD is on <code>{changes.data.repointedHead.headBranch}</code>, not this task&apos;s branch{' '}
          <code>{changes.data.repointedHead.taskBranch}</code> — showing only what this task changed there.
        </p>
      ) : null}

      {changes.data?.fromBranch ? (
        <p data-slot="reclaimed-branch-note" className="border-b px-4 py-2 text-label text-muted-foreground md:px-6">
          This task&apos;s worktree was reclaimed, so these are the changes committed on its kept branch{' '}
          <code>{changes.data.fromBranch}</code>. Continue restores the worktree.
        </p>
      ) : null}

      {changes.isPending ? (
        <p data-slot="changes-loading" className="px-4 py-6 text-center text-label text-soft-foreground md:px-6">
          Loading changes…
        </p>
      ) : changes.isError ? (
        <CenteredState
          icon={changesRefused ? <FileDiffIcon /> : <GitCommitHorizontalIcon />}
          tone={changesRefused ? 'neutral' : 'danger'}
          heading="h2"
          title={changesRefused ? 'No changes to show' : 'Could not load the changes'}
          subtitle={changes.error.message}
        />
      ) : files.length === 0 ? (
        <CenteredState
          icon={<FileDiffIcon />}
          tone="neutral"
          heading="h2"
          title="No changes yet"
          subtitle="The worktree matches its base branch. Changes appear here as the agent works."
        />
      ) : (
        // The dock floats over the bottom of this body (see `dockHeight`). The body itself must
        // NOT stop above it on desktop — the transparent dock would then sit on an empty band — so
        // the clearance is padding INSIDE each scroll column there, and page padding on phones.
        <div
          className="flex min-h-0 flex-1 gap-5 px-4 py-4 max-md:pb-[calc(1rem_+_var(--changes-dock,0px))] md:px-6 md:py-0"
          style={{ '--changes-dock': `${showDock ? dockHeight : 0}px` } as React.CSSProperties}
        >
          {/* The tree: its own scroller, as tall as the body (flex stretch), so its last file is
              always reachable without moving the diff; `overscroll-contain` keeps a wheel that
              bottoms out in it from chaining into anything else. */}
          <aside
            ref={treePaneRef}
            data-slot="changes-tree-pane"
            style={treeWidthProps.style}
            className={cn(
              'hidden w-60 max-w-[60%] shrink-0 overflow-y-auto overscroll-contain pt-4 pb-[calc(1rem_+_var(--changes-dock,0px))]',
              embedded ? 'md:@xl:block @4xl:w-72' : 'md:block lg:w-72',
              treeWidthProps.className,
            )}
          >
            <ChangesTree root={tree} selected={selected} onSelect={selectFile} commentCounts={commentCounts} githubCounts={githubCounts} />
          </aside>
          <TreePaneResizeHandle
            paneRef={treePaneRef}
            width={treeWidth}
            onWidthChange={setTreeWidth}
            className={cn('hidden', embedded ? 'md:@xl:block' : 'md:block')}
          />
          {/* The diff's own scroller from md up; its file headers stick to ITS top, so the
              header above never covers them. Its vertical padding lives on the Diff inside, not on
              the scroller: sticky offsets count from the scroller's padding edge, so padding here
              would park every stuck header 16px below the top with rows scrolling past above it. */}
          <div
            data-slot="diff-pane"
            data-diff-scroller={desktop ? '' : undefined}
            className="min-w-0 flex-1 md:overflow-y-auto md:overscroll-contain"
          >
            <div className="md:pt-4 empty:hidden">
              {reviewData && !reviewData.available ? (
                <p data-slot="gh-review-unavailable" className="mb-3 px-1 text-label text-soft-foreground">
                  GitHub review comments unavailable — {reviewData.reason ?? 'GitHub did not answer'}
                </p>
              ) : null}
              {reviewData?.available && reviewData.truncated ? (
                <p data-slot="gh-review-truncated" className="mb-3 px-1 text-label text-soft-foreground">
                  Showing the first {reviewData.comments.length.toLocaleString()} GitHub review comments
                  {run.pullRequestUrl ? (
                    <>
                      {' — '}
                      <a href={run.pullRequestUrl} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">
                        open the PR on GitHub
                      </a>{' '}
                      for the rest
                    </>
                  ) : null}
                </p>
              ) : null}
              <GithubCommentsOffDiff
                items={placed.offDiff}
                onAddToChat={addThreadToChat}
                onReply={canReply ? replyToThread : undefined}
              />
            </div>
            {diffFiles.length === 0 ? (
              <p data-slot="diff-rendering" className="px-1 pt-4 text-label text-soft-foreground">
                Rendering {files.length.toLocaleString()} {files.length === 1 ? 'file' : 'files'}…
              </p>
            ) : (
              <Diff
                // Keyed by run: the open comment editor and its unsent text are keyed by path + line
                // only, so a half-written note must not reappear on the same path + line of another
                // task. NOT keyed by breakpoint: crossing md swaps the scroller (this column ↔ `main`),
                // and the Diff rebinds its virtualized list itself, keeping an unsent note.
                key={run.id}
                files={diffFiles}
                viewRef={diffRef}
                onReady={setDiffReady}
                mode={effectiveMode}
                wrap={effectiveWrap}
                preview={desktop && hasMarkdown && preview}
                loadFileText={(path) => loadWorktreeText(run.id, path)}
                imageSrc={(path) => runFileRawUrl(run.id, path)}
                oldImageSrc={baseSha ? (path) => runFileRawUrl(run.id, path, baseSha) : undefined}
                onOpenInApp={
                  health.data?.capabilities.localHandoff ? (path) => openImage.mutate(path) : undefined
                }
                comments={ownLineComments}
                // Not until the stored comments have loaded — see `DiffComments.ready`.
                onAddComment={diffComments.ready ? addComment : undefined}
                onEditComment={diffComments.update}
                onRemoveComment={diffComments.remove}
                externalThreads={externalThreads}
                renderExternalThread={renderExternalThread}
                externalCounts={githubCounts}
                // The column runs under the floating dock, so its content pads its end by the dock's
                // height, and reveals keep their target above the box. Diff targets only: scroll
                // padding on a scroller also affects the dock textarea, and Chromium scrolls the page
                // on every keystroke trying to bring its caret above the very dock it lives in.
                className="min-w-0 md:pt-4 md:pb-[calc(1rem_+_var(--changes-dock,0px))] [&_[data-slot=diff-comment-editor]]:scroll-mb-[var(--changes-dock,0px)] [&_[data-slot=diff-line-comment]]:scroll-mb-[var(--changes-dock,0px)] [&_[data-slot=diff-line]]:scroll-mb-[var(--changes-dock,0px)]"
              />
            )}
          </div>
        </div>
      )}

      {showDock ? (
        // `mt-auto` so a short view still parks it at the bottom, exactly where the Session tab's is.
        // Only over the diff does it float (the negative margin): above a loading line or an empty
        // state there is nothing to see through, and pulling it up would overlap the toolbar.
        <TaskDock
          ref={dockRef}
          floating
          className="mt-auto"
          style={{ marginTop: diffShown && dockHeight ? -dockHeight : undefined }}
        >
          <DockedComposer
            run={run}
            draft={composerDraft}
            diffComments={diffComments}
            onSendingChange={setSending}
            onOpenComment={(comment) =>
              revealOrScroll({ path: comment.path, side: comment.side, line: comment.line, commentId: comment.id })
            }
            getMentionCandidates={() => files.map((file) => file.path)}
          />
        </TaskDock>
      ) : null}

    </div>
  )
}

/**
 * The composer as the Changes tab docks it. Its own component so that what only a VISIBLE
 * composer needs — the continue engine's queries (runner models, accounts, providers) and the
 * iOS keyboard tracking behind the dock's `bottom: var(--kb)` — runs only while the dock is shown,
 * not on every visit to the tab.
 */
function DockedComposer(props: Omit<ComponentProps<typeof TaskComposer>, 'continueAction'>) {
  const continueAction = useContinueAction(props.run)
  useKeyboardInsetVar()
  const { run } = props
  // The Session tab's rule (task-thread.tsx): the engine picker only for a closed, reopenable run.
  const continuable =
    !isRunActive(run.status) && run.status !== 'queued' && continueAction.available && continueAction.canContinue
  return (
    <>
      <TaskComposer {...props} continueAction={continueAction} />
      {/* Spend and engine under this composer too: a Changes-only layout has no Session one. */}
      <div data-slot="changes-usage" className="flex justify-end px-1">
        <RunUsage run={run} continuationEngine={continuable ? continueAction.pills : undefined} />
      </div>
    </>
  )
}

/** One stable empty list: `useDeferredValue` re-renders on every new identity it is handed. */
const NO_FILES: ChangedFile[] = []

/** The facade's expandable-context source: the file's current text from the worktree, or
 *  null wherever the server can't honestly serve it (dir, binary, too large, gone). */
async function loadWorktreeText(runId: string, path: string): Promise<string | null> {
  try {
    const entry = await getRunFile(runId, path)
    if (entry.type !== 'file' || entry.binary || entry.tooLarge) return null
    return entry.content ?? null
  } catch {
    return null
  }
}
