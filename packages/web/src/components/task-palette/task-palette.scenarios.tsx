import type { ApiRun, HealthResponse, ProjectsResponse } from '@open-mercato/cezar-api-client'
import { useContext, useEffect, useState } from 'react'
import { z } from 'zod'

import { queryKeys, runsForProjectQueryOptions, workspaceQueryKeys } from '@/api/queries'
import { ThemeProvider, useTheme } from '@/components/theme-provider'
import { PortalContainerContext } from '@/components/ui/portal-container'

import { defineScenarios } from '../../../design/types'
import { TaskPalette } from './task-palette'
import { openTaskPalette } from './open'

// Synthetic fixtures only: a made-up project, tasks.
const PROJECT = 'acme-widget'
const NOW = Date.now()
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

const health = {
  version: '0.0.0-design',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  repoRoot: '/repos/acme-widget',
  repo: { root: '/repos/acme-widget', branch: 'main' },
  checks: [],
  defaultRunner: 'claude',
  forge: { kind: 'github', available: true },
  projects: [{ id: PROJECT, name: 'acme-widget' }],
  bootProject: PROJECT,
  capabilities: { localHandoff: true, terminal: true, designMode: false, followups: true, phonePairing: false, singleProject: true, automations: true, webhooks: false, dispatch: false, fileEdit: false, managers: false },
} as unknown as HealthResponse

const projects: ProjectsResponse = {
  projects: [{ id: PROJECT, name: 'acme-widget', root: '/repos/acme-widget', addedAt: ago(9000), lastOpenedAt: ago(5), source: 'local', status: 'ok', branch: 'main' }],
  bootProject: PROJECT,
  projectsDir: '/repos',
}

function run(id: string, title: string, status: string, minutes: number, extra: Record<string, unknown> = {}): ApiRun {
  return { id, title, task: title, workflow: 'quick-task', status, createdAt: ago(minutes + 30), lastActivityAt: ago(minutes), tokensUsed: 0, archived: false, steps: [], ...extra } as unknown as ApiRun
}

const RUNS: ApiRun[] = [
  run('a1b2c3d4-0000-4000-8000-000000000001', 'Fix the CSV parser dropping quoted commas', 'review', 4, { finishedAt: ago(4) }),
  run('a1b2c3d4-0000-4000-8000-000000000002', 'Add dark mode to the widget settings page', 'done', 26, { finishedAt: ago(26) }),
  run('a1b2c3d4-0000-4000-8000-000000000003', 'Speed up the parser benchmark suite', 'running', 2, { activity: 'working' }),
  run('a1b2c3d4-0000-4000-8000-000000000004', 'Document the export API', 'waiting', 50),
  run('a1b2c3d4-0000-4000-8000-000000000005', 'Upgrade the build to the latest bundler', 'done', 600, { finishedAt: ago(600), seenAt: ago(500) }),
  run('a1b2c3d4-0000-4000-8000-000000000006', 'Flaky upload retry test', 'failed', 1400, { finishedAt: ago(1400), seenAt: ago(1300) }),
]


const dataSchema = z.object({
  /** The task the palette acts on; empty opens the task switcher. */
  subject: z.enum(['', 'review', 'running', 'failed']),
  /** Typed into the search box once the palette opens (`>` commands, `@` tasks, `#` files). */
  search: z.string(),
  tasks: z.boolean(),
})
type Data = z.infer<typeof dataSchema>

const SUBJECTS = { review: RUNS[0]!, running: RUNS[2]!, failed: RUNS[5]! }

const base: Data = { subject: 'review', search: '', tasks: true }

/** Opens the palette on mount and types the scenario's search, as a user would. */
function Opened({ subject, search }: { subject: Data['subject']; search: string }) {
  const portal = useContext(PortalContainerContext)
  useEffect(() => {
    openTaskPalette(subject ? { runId: SUBJECTS[subject].id, projectId: null } : undefined)
    if (!search) return
    const timer = window.setTimeout(() => {
      const input = (portal ?? document).querySelector<HTMLInputElement>('[cmdk-input]')
      if (!input) return
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, search)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, 50)
    return () => window.clearTimeout(timer)
  }, [portal, search, subject])
  return (
    <ThemeProvider>
      <CanvasTheme />
      <div className="min-h-[560px]" />
      <TaskPalette />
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
  component: 'TaskPalette',
  tags: ['dialog', 'list', 'input'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  controls: {
    schema: dataSchema,
    seed: (queryClient, data) => {
      queryClient.setQueryData(queryKeys.health, health)
      queryClient.setQueryData(workspaceQueryKeys.projects, projects)
      queryClient.setQueryData(runsForProjectQueryOptions(null, PROJECT).queryKey, data.tasks ? RUNS : [])
      for (const run of RUNS) queryClient.setQueryData(queryKeys.runs.detail(run.id), run)
      queryClient.setQueryData(queryKeys.uiState, {})
    },
    render: (data) => <Opened subject={data.subject} search={data.search} />,
  },
  scenarios: [
    { id: 'review-task', label: 'A task in review · its commands', group: 'Task commands', data: base },
    { id: 'running-task', label: 'A running task', group: 'Task commands', data: { ...base, subject: 'running' } },
    { id: 'failed-task', label: 'A failed task', group: 'Task commands', data: { ...base, subject: 'failed' } },
    { id: 'command-search', label: 'Filtering commands “copy”', group: 'Task commands', data: { ...base, search: 'copy' } },
    { id: 'switcher', label: 'Task switcher (no task on screen)', group: 'Switch task', data: { ...base, subject: '' } },
    { id: 'switcher-search', label: 'Switching, “parser”', group: 'Switch task', data: { ...base, subject: '', search: '@parser' } },
    { id: 'no-results', label: 'Nothing matches', group: 'Empty', data: { ...base, search: 'zxqv' } },
    { id: 'switcher-empty', label: 'Switcher with no tasks', group: 'Empty', data: { ...base, subject: '', tasks: false } },
  ],
  // Everything the palette reads is seeded; any other request stays pending.
  api: () => undefined,
})
