import { useMemo } from 'react'
import { hasWorkflowGraph } from '@/lib/has-workflow-graph'
import { useLocation, useParams } from 'react-router'

import { useHealth, useRun, useRunArtifacts, useRunHandoff } from '@/api/queries'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { useNavigate } from '@/lib/project-router'
import { isNewViewPathname } from '@/routes/new-view/paths'

import { GitTabLoadError, GitTabLoading } from '../task-git/git-tab-loading'
import { LayoutCards } from '../task-workspace/layout-cards'
import { FIXED_VIEW_ORDER, VIEW_PATHS } from '../task-workspace/layout-state'
import { stripEntries, useStripKeyHints } from '../task-workspace/strip'
import { cn } from '@/lib/utils'

import { Markdown } from './markdown'
import { RunHeader } from './run-header'
import { THREAD_PROSE_MEASURE } from './thread-items'
import { useChangesCount } from '@/routes/task-git/changes-count'

/**
 * `/tasks/:id/notes` — the handoff journal (spec 007) as its own tab: what the agent did and
 * what's left. It used to be a toggle in the header's action row that unfolded a capped panel
 * above the thread; it is content, not an action, so it gets a tab and the whole page to read in.
 */
export function TaskNotesRoute() {
  const { id } = useParams<{ id: string }>()
  const run = useRun(id)

  if (run.isPending) return <GitTabLoading tab="notes" />
  if (run.isError) return <GitTabLoadError tab="notes" error={run.error} />
  return (
    <div data-route="task-notes" className="flex min-h-full min-w-0 flex-col">
      <NotesHeader run={run.data} />
      <div className="mx-auto w-full min-w-0 max-w-[var(--measure)] px-3 py-3 md:px-6 md:py-5">
        <NotesBody runId={run.data.id} />
      </div>
    </div>
  )
}

/** The workspace's own tab row, so the header reads the same on every page of a task. A view tab
 *  here navigates to that view's deep link; there are no layouts to switch on this page. */
function NotesHeader({ run }: { run: ApiRun }) {
  const navigate = useNavigate()
  const notesTab = !isNewViewPathname(useLocation().pathname)
  const terminal = useHealth().data?.capabilities?.terminal === true
  const fixedViews = useMemo(
    () => FIXED_VIEW_ORDER.filter((view) => (view !== 'graph' || hasWorkflowGraph(run)) && (view !== 'terminal' || terminal)),
    [run, terminal],
  )
  // Same numbering as the workspace's row (`strip.ts`). ⌘N works here too — the palette's `tab:N`
  // navigates to the view's page.
  const strip = useMemo(() => stripEntries(fixedViews, notesTab), [fixedViews, notesTab])
  const { hints, show } = useStripKeyHints(strip)
  const assetCount = useRunArtifacts(run.id).data?.artifacts?.length ?? 0
  const changedFiles = useChangesCount(run)
  const tabs = useMemo(
    () => (
      <LayoutCards
        keyHints={hints}
        showKeyHints={show}
        layouts={[]}
        active=""
        fixedViews={fixedViews}
        onSelectFixed={(view) => navigate(`/tasks/${run.id}/${VIEW_PATHS[view]}`)}
        onSelect={noop}
        onClose={noop}
        notesHref={notesTab ? `/tasks/${run.id}/notes` : undefined}
        notesActive
        showLayouts={false}
        badges={
          assetCount > 0 || changedFiles > 0
            ? { ...(assetCount > 0 ? { assets: assetCount } : {}), ...(changedFiles > 0 ? { changes: changedFiles } : {}) }
            : undefined
        }
      />
    ),
    [fixedViews, navigate, run.id, notesTab, hints, show, assetCount, changedFiles],
  )
  return <RunHeader run={run} tab="notes" tabs={tabs} wide />
}

const noop = () => {}

export function NotesBody({ runId }: { runId: string }) {
  const handoff = useRunHandoff(runId)
  return (
    <div data-slot="notes-panel" className={cn('leading-[1.65]', THREAD_PROSE_MEASURE)}>
      {handoff.isPending ? (
        <p className="text-label text-soft-foreground">Loading notes…</p>
      ) : handoff.isError ? (
        <p className="text-label text-danger">{handoff.error.message}</p>
      ) : handoff.data.trim().length > 0 ? (
        <Markdown>{handoff.data}</Markdown>
      ) : (
        <p className="text-label text-muted-foreground">
          No notes yet — the handoff file is seeded when the task starts.
        </p>
      )}
    </div>
  )
}
