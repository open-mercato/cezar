import { ChevronRightIcon, PlusIcon } from 'lucide-react'
import { useMemo } from 'react'
import { Link } from 'react-router'

import { ScreenLoading } from '@/components/loading-state'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'

import { NewViewPage } from './new-view-shell'
import { NEW_VIEW_WELCOME, workspacePath } from './paths'
import { PhoneServerSwitcher } from './phone-servers'
import { openTodoGroups } from './todos-model'
import { useWorkspaceIndex } from './workspace-index'

const ROW = 'flex min-h-[52px] w-full items-center gap-3 border-b border-border py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50'

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/** The Workspaces tab's root (prototype B `scrWsList`): one row per workspace, bold while it needs you. */
export function PhoneWorkspaces() {
  const index = useWorkspaceIndex()
  const groups = useMemo(() => openTodoGroups(index), [index])
  if (index.loading) return <ScreenLoading label="Loading workspaces…" />
  return (
    <NewViewPage title="Workspaces" slot="new-view-phone-workspaces">
      <PhoneServerSwitcher />
      <ul>
        {index.workspaces.map((workspace) => {
          const goals = (index.goals.get(workspace.id) ?? []).filter((goal) => goal.status !== 'done')
          const group = groups.find((entry) => entry.workspace.id === workspace.id)
          const needsYou = group?.goals.some((entry) => entry.rows.some((row) => row.needsYou)) ?? false
          const running = goals.reduce((sum, goal) => sum + goal.activeTaskCount, 0)
          const line = [plural(goals.length, 'goal'), `${group?.open ?? 0} open to-do${group?.open === 1 ? '' : 's'}`, ...(running ? [`${running} running`] : [])].join(' · ')
          return (
            <li key={workspace.id}>
              <Link to={workspacePath(workspace.id)} className={ROW} data-slot="phone-workspace-row">
                <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} inactive={Boolean(workspace.closed)} className="size-8 shrink-0" sizes="32px" />
                <span className="min-w-0 flex-1">
                  <span className={cn('block truncate', needsYou ? 'font-[650] text-foreground' : 'font-medium')}>
                    {workspace.name}{workspace.closed ? ' (closed)' : ''}
                  </span>
                  <span className="block truncate text-label text-muted-foreground">{line}</span>
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-soft-foreground" aria-hidden="true" />
              </Link>
            </li>
          )
        })}
        <li>
          <Link to={NEW_VIEW_WELCOME} className={cn(ROW, 'border-b-0 text-muted-foreground')}>
            <span className="flex size-8 shrink-0 items-center justify-center"><PlusIcon className="size-4" aria-hidden="true" /></span>New workspace
          </Link>
        </li>
      </ul>
    </NewViewPage>
  )
}
