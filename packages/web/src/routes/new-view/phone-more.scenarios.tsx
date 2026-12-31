import type { HealthResponse, ManagerSummary } from '@open-mercato/cezar-api-client'
import { useContext, useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { z } from 'zod'

import { managerKeys } from '@/api/managers'
import { queryKeys } from '@/api/queries'
import { ThemeProvider, useTheme } from '@/components/theme-provider'
import { PortalContainerContext } from '@/components/ui/portal-container'

import { defineScenarios } from '../../../design/types'
import { NewViewPhoneProvider } from './new-view-shell'
import { NEW_VIEW_MORE, workspaceGoalsPath } from './paths'
import { type PhoneMoreState } from './phone-navigation'
import { PhoneMore } from './phone-more'
import { PhoneWorkspacesContext } from './phone-workspace-chrome'

// Synthetic fixtures only: made-up workspaces.
const NOW = Date.now()
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

const dataSchema = z.object({
  /** ⋯ was tapped on a workspace's page: More leads with that workspace's own actions. */
  fromWorkspace: z.boolean(),
  /** Workspaces exist: "Settings for …" and "Add a repo to …" rows. */
  workspaces: z.boolean(),
  workspaceName: z.string(),
})
type Data = z.infer<typeof dataSchema>

const base: Data = { fromWorkspace: true, workspaces: true, workspaceName: 'Widget storefront' }

const health = {
  version: '0.0.0-design', runtimeId: '00000000-0000-4000-8000-000000000001', repoRoot: '/repos/acme-widget', repo: null, checks: [], defaultRunner: 'claude', forge: null,
  projects: [], bootProject: 'acme-widget',
  capabilities: { localHandoff: true, terminal: false, designMode: false, followups: true, phonePairing: false, singleProject: true, automations: false, webhooks: false, dispatch: false, fileEdit: false, managers: true },
} as unknown as HealthResponse

const workspaceOf = (data: Data): ManagerSummary => ({
  id: 'design-storefront', name: data.workspaceName, instructions: '', avatar: 7, projects: [], cronMinutes: 0, status: 'idle', connectedProjectIds: [],
  unread: 0, important: 0, pendingActions: 0, pendingQuestions: 0, costUsd: 0, followedTasks: [], createdAt: ago(9000), updatedAt: ago(10),
}) as unknown as ManagerSummary

/** Open More the way ⋯ does: on its own path, carrying the page it was tapped on. */
function At({ from, children }: { from: string | null; children: ReactNode }) {
  const navigate = useNavigate()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    void navigate(NEW_VIEW_MORE, { replace: true, state: from ? ({ phoneMoreFrom: from } satisfies PhoneMoreState) : null })
    setReady(true)
  }, [navigate, from])
  return ready ? children : null
}

function More({ data }: { data: Data }) {
  const all = data.workspaces ? [workspaceOf(data)] : []
  return (
    <ThemeProvider>
      <CanvasTheme />
      <NewViewPhoneProvider value>
        <PhoneWorkspacesContext.Provider value={{ active: all[0], all }}>
          <At from={data.fromWorkspace && data.workspaces ? workspaceGoalsPath('design-storefront') : null}>
            <div className="-m-4"><PhoneMore /></div>
          </At>
        </PhoneWorkspacesContext.Provider>
      </NewViewPhoneProvider>
    </ThemeProvider>
  )
}

const documentTheme = (): 'light' | 'dark' => (document.documentElement.classList.contains('light') ? 'light' : 'dark')

/** Keeps the theme provider on the canvas's own theme. An inline cell (it has a portal host) reads
 *  the page's theme before the provider first paints; a frame applies its theme after this mounts. */
function CanvasTheme() {
  const { theme, setTheme } = useTheme()
  const inline = useContext(PortalContainerContext) !== null
  const [atMount] = useState(documentTheme)
  useEffect(() => {
    const canvas = inline ? atMount : documentTheme()
    if (theme !== canvas) setTheme(canvas)
  }, [theme, setTheme, inline, atMount])
  return null
}

export default defineScenarios<Data>({
  component: 'PhoneMore',
  tags: ['list', 'navigation', 'header'],
  widths: [375, 390],
  themes: ['dark', 'light'],
  controls: {
    schema: dataSchema,
    seed: (queryClient, data) => {
      queryClient.setQueryData(queryKeys.health, health)
      queryClient.setQueryData(managerKeys.list, { managers: data.workspaces ? [workspaceOf(data)] : [] })
    },
    render: (data) => <More data={data} />,
  },
  scenarios: [
    { id: 'from-workspace', label: 'From a workspace page · its actions first', group: 'More', data: base },
    { id: 'from-elsewhere', label: 'From a page outside every workspace', group: 'More', data: { ...base, fromWorkspace: false } },
    { id: 'no-workspaces', label: 'No workspaces yet', group: 'More', data: { ...base, workspaces: false } },
  ],
  // Health and workspaces are seeded; meters and other requests stay pending.
  api: () => undefined,
})
