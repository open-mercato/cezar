import type { ProjectsResponse } from '@open-mercato/cezar-api-client'
import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { z } from 'zod'

import { workspaceQueryKeys } from '@/api/queries'

import { defineScenarios } from '../../design/types'
import { PhoneBottomBar } from './phone-bottom-bar'

// Synthetic fixtures only: one made-up project.
const PROJECT = 'acme-widget'

const projects: ProjectsResponse = {
  projects: [{ id: PROJECT, name: 'acme-widget', root: '/repos/acme-widget', addedAt: '2026-12-01T09:00:00Z', lastOpenedAt: '2026-12-01T09:00:00Z', source: 'local', status: 'ok', branch: 'main' }],
  bootProject: PROJECT,
  projectsDir: '/repos',
}

const dataSchema = z.object({
  /** The page under the bar: decides which tab is current. */
  page: z.enum(['now', 'tasks', 'git', 'manager-list', 'manager-chat', 'manager-now']),
  /** What needs you: the red count on Now. */
  nowCount: z.number().int().nonnegative(),
  /** The Manager tab's dot. */
  attention: z.enum(['none', 'needs-you', 'unread']),
  /** In a manager chat: Tasks opens the tasks it started, with their count. */
  managerTasks: z.number().int().min(-1),
})
type Data = z.infer<typeof dataSchema>

const PATHS: Record<Data['page'], string> = {
  now: `/p/${PROJECT}/`,
  tasks: `/p/${PROJECT}/tasks`,
  git: `/p/${PROJECT}/git`,
  'manager-list': '/manager',
  'manager-chat': '/manager/design-ops',
  'manager-now': '/manager/now',
}

const base: Data = { page: 'now', nowCount: 0, attention: 'none', managerTasks: -1 }

/** The design canvas mounts one MemoryRouter at `/`: move to the scenario's page before the bar renders. */
function At({ path, children }: { path: string; children: ReactNode }) {
  const navigate = useNavigate()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    void navigate(path, { replace: true })
    setReady(true)
  }, [navigate, path])
  return ready ? children : null
}

function Bar({ data }: { data: Data }) {
  const [more, setMore] = useState(false)
  const manager = data.page.startsWith('manager')
  return (
    <At path={PATHS[data.page]}>
      <div className="-mx-4 -mb-6 flex min-h-40 flex-col justify-end">
        <PhoneBottomBar
          menuOpen={more}
          onMore={() => setMore((open) => !open)}
          manager={manager}
          attention={data.attention === 'none' ? null : data.attention}
          nowCount={data.nowCount}
          managerTasks={data.managerTasks >= 0 && data.page === 'manager-chat' ? { count: data.managerTasks, open: () => {}, expanded: false } : null}
        />
      </div>
    </At>
  )
}

export default defineScenarios<Data>({
  component: 'PhoneBottomBar',
  tags: ['navigation', 'badge'],
  widths: [375, 390],
  themes: ['dark', 'light'],
  controls: {
    schema: dataSchema,
    seed: (queryClient) => queryClient.setQueryData(workspaceQueryKeys.projects, projects),
    render: (data) => <Bar data={data} />,
  },
  scenarios: [
    { id: 'now-current', label: 'Now current · 3 need you', group: 'Project tabs', data: { ...base, nowCount: 3 } },
    { id: 'tasks-current', label: 'Tasks current', group: 'Project tabs', data: { ...base, page: 'tasks' } },
    { id: 'other-page', label: 'A page without a tab (Git)', group: 'Project tabs', data: { ...base, page: 'git', nowCount: 1 } },
    { id: 'many-need-you', label: '99+ need you · Manager needs you', group: 'Badges & dots', data: { ...base, nowCount: 140, attention: 'needs-you' } },
    { id: 'manager-unread', label: 'Manager unread dot', group: 'Badges & dots', data: { ...base, page: 'tasks', attention: 'unread' } },
    { id: 'manager-list', label: 'Manager current (list)', group: 'Manager', data: { ...base, page: 'manager-list', nowCount: 2 } },
    { id: 'manager-chat-tasks', label: 'In a manager chat · its 4 tasks', group: 'Manager', data: { ...base, page: 'manager-chat', managerTasks: 4 } },
    { id: 'manager-now', label: 'Manager mode · Now current', group: 'Manager', data: { ...base, page: 'manager-now', nowCount: 5 } },
  ],
  // Projects are seeded; leave every other request pending.
  api: () => undefined,
})
