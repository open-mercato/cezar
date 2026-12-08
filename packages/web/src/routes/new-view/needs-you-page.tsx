import { InboxIcon } from 'lucide-react'

import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { LiveNowProvider } from '@/lib/live-now'
import { inlineReferenceText } from '@/lib/managers'

import { useNeedsYou } from './needs-you'
import { NewViewPage } from './new-view-shell'
import { PhoneAttentionRow } from './now-page'
import { TodoRowLink } from './todos-page'
import { useWorkspaceIndex } from './workspace-index'

/**
 * Needs you (item-3f6bbf, spec 2026-12-04-phone-bottom-nav): only what waits on the user, across
 * every workspace. Each row names its workspace and goal and opens the exact place. A goal's full
 * list stays in its Checklist; this tab never lists work that is not waiting on you.
 */
export function NeedsYouPage() {
  const index = useWorkspaceIndex()
  const { rows, loading, error } = useNeedsYou(index)
  return (
    <NewViewPage title="Needs you" slot="new-view-needs-you-tab">
      {loading ? <ScreenLoading label="Loading what needs you…" /> : error && rows.length === 0 ? (
        <CenteredState icon={<InboxIcon />} tone="danger" heading="h2" title="What needs you did not load" subtitle={error.message} />
      ) : rows.length === 0 ? (
        <div data-slot="needs-you-empty" className="flex flex-col items-center px-5 py-15 text-center text-muted-foreground">
          <p className="mb-1.5 text-base font-semibold text-foreground">Nothing needs you</p>
          <p>Questions, approvals and failures that wait on you show up here.</p>
        </div>
      ) : (
        <LiveNowProvider intervalMs={30_000}>
          <div data-slot="needs-you-list">
            {rows.map((row) => row.kind === 'card'
              ? <PhoneAttentionRow key={row.key} entry={row} />
              : <TodoRowLink key={row.key} row={row.row} status={`Waiting on you · ${row.row.workspace.name} › ${inlineReferenceText(row.row.goal.title)}`} />)}
          </div>
        </LiveNowProvider>
      )}
    </NewViewPage>
  )
}
