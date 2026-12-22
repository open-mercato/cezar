import { useEffect, useRef, type ReactNode } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router'
import type { RoutineScriptCommit, RoutineScriptImprovement, RoutineScriptRun, RoutineScriptsResponse } from '@open-mercato/cezar-api-client'

import { workspaceQueryKeys } from '@/api/queries'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'

import { ScriptsPage } from './routine-scripts-ui'

// Synthetic fixtures only: the Scripts page for one sample project (the card has its own module).
const at = (hours: number) => new Date(Date.parse('2026-12-18T12:00:00.000Z') - hours * 3_600_000).toISOString()
const commit = (sha: string, hours: number, message: string, author: RoutineScriptCommit['author'], files: string[]): RoutineScriptCommit =>
  ({ sha: sha.repeat(40).slice(0, 40), at: at(hours), message, author, files })
const you = { kind: 'you' as const, label: 'you' }
const history = [
  commit('c', 2, 'Skip draft pull requests', { kind: 'manager', label: 'manager sample' }, ['widget-kit/stale-prs.sh']),
  commit('b', 26, 'Ignore bots', you, ['widget-kit/stale-prs.sh']),
  commit('a', 70, 'Move stale-prs.sh from .ai/cezar/scripts/stale-prs.sh', { kind: 'cezar', label: 'cezar' }, ['widget-kit/stale-prs.sh']),
]
const SCRIPT = '#!/usr/bin/env bash\n# Pull requests with no activity for a week.\nset -euo pipefail\ngh pr list --state open --json number,title,updatedAt,isDraft \\\n  | jq \'[.[] | select(.isDraft | not)]\'\n'
const listing: RoutineScriptsResponse = {
  dir: '/home/sample/.cezar/scripts',
  project: 'widget-kit',
  commits: 5,
  files: [
    { path: 'widget-kit/stale-prs.sh', size: 180, lastCommit: history[0], routines: [{ id: 'stale', name: 'Stale pull requests', enabled: true }] },
    { path: 'tests/stale-prs.test.sh', size: 90, lastCommit: commit('d', 30, 'Add a test', you, ['tests/stale-prs.test.sh']), routines: [] },
  ],
  routines: [
    { id: 'stale', name: 'Stale pull requests', enabled: true, refs: [{ kind: 'store', path: 'widget-kit/stale-prs.sh', exists: true }] },
    { id: 'gone', name: 'Release notes check', enabled: true, refs: [{ kind: 'project', path: '.ai/cezar/scripts/release-notes.sh', exists: false }] },
    { id: 'worktree', name: 'Flaky test sweep', enabled: false, refs: [{ kind: 'project', path: '.ai/cezar/worktrees/a1b2c3d4/scripts/flaky.sh', exists: true, inWorktree: true }] },
  ],
  git: { kind: 'remote', target: 'git@example.com:sample/scripts.git', branch: 'main', autoPush: true, ahead: 0, behind: 0, unpushed: [], lastPush: { ok: true, at: at(2) } },
}

const DRAFT = SCRIPT.replace("select(.isDraft | not)", "select((.isDraft | not) and (.labels | map(.name) | index(\"wip\") | not))")
const ran = (patch: Partial<RoutineScriptRun> = {}): RoutineScriptRun => ({
  id: 'run-1', path: 'widget-kit/stale-prs.sh', draft: false, gate: true, automationId: 'stale', automationName: 'Stale pull requests',
  command: 'bash "$CEZ_SCRIPTS_DIR/widget-kit/stale-prs.sh"', cwd: 'the project folder', timeoutSec: 300,
  startedAt: at(0.01), finishedAt: at(0.005), status: 'done',
  result: { verdict: 'work', agentStarts: true, exitCode: 0, timedOut: false, durationMs: 2_400, stderr: '',
    stdout: '[{"number":4182,"title":"Cache the widget manifest between builds","reason":"new"},{"number":4177,"title":"Fix focus ring on the date picker","reason":"stale"},{"number":4169,"title":"WIP: split the theme tokens file","reason":"stale"}]\n' },
  ...patch,
})
const improvement = (patch: Partial<RoutineScriptImprovement> = {}): RoutineScriptImprovement => ({
  taskId: 'task-sample', path: 'widget-kit/stale-prs.sh', request: 'Also skip pull requests labelled wip', createdAt: at(0.2), status: 'working', base: SCRIPT, ...patch,
})
let runs: RoutineScriptRun[] = []
let improvements: RoutineScriptImprovement[] = []

function api(request: DesignApiRequest): unknown {
  if (request.path === '/routine-scripts/runs') return { runs: runs.filter((run) => run.path === request.query.get('path')) }
  if (request.path === '/routine-scripts/improvements') return { improvements }
  if (request.path === '/routine-scripts/run') return { runId: 'run-new' }
  if (request.path === '/routine-scripts/improve') return { taskId: 'task-sample' }
  if (request.path.endsWith('/agent')) return { summary: 'Switched' }
  if (request.path === '/routine-scripts/agents') return {
    automatic: { runner: 'claude', agentProfile: 'spare', label: 'Spare', model: 'claude-sample-4' },
    limits: [{ runner: 'claude', agentProfile: 'main', until: soon }],
  }
  if (request.path.startsWith('/routine-scripts/improve/')) return { ok: true }
  if (request.path === '/routine-scripts') return { ...listing, ...(current ? { git: current } : {}) }
  if (request.path === '/routine-scripts/history') return { commits: history }
  if (request.path === '/routine-scripts/file') {
    return request.query.get('sha') ? { path: 'widget-kit/stale-prs.sh', content: SCRIPT, previous: SCRIPT.replace(" | jq '[.[] | select(.isDraft | not)]'", '') } : { path: 'widget-kit/stale-prs.sh', content: SCRIPT }
  }
  if (request.path === '/routine-scripts/copies') {
    return request.query.get('id') === 'gone'
      ? { path: '.ai/cezar/scripts/release-notes.sh', copies: [
          { id: 'worktree:e5f6a7b8', source: 'worktree', ref: 'e5f6a7b8', at: at(20), sha256: 'e'.repeat(64), size: 64, content: '#!/usr/bin/env bash\ngit log --oneline "$(git describe --tags --abbrev=0)"..HEAD\n' },
          { id: 'commit:f', source: 'branch', ref: 'cez/e5f6a7b8', at: at(22), sha256: 'f'.repeat(64), size: 40, content: '#!/usr/bin/env bash\ngit log --oneline -20\n' },
        ] }
      : { path: '', copies: [] }
  }
  if (request.path === '/routine-scripts/restore') return { ok: true, revision: 2 }
  if (request.path === '/routine-scripts/migrate') return { moved: [{ id: 'worktree', paths: ['widget-kit/flaky.sh'] }], failed: [] }
  return undefined
}

/** A reset 90 minutes from now, so the picker reads "resumes <time>" today. */
const soon = new Date(Date.now() + 90 * 60_000).toISOString()
/** Two Claude logins and Codex, all connected: the agent picker has accounts to choose from. */
const seedAgents = (client: QueryClient) => {
  client.setQueryData(workspaceQueryKeys.providerStatus, { providers: ['claude', 'codex'].map((provider) => ({ provider, status: 'connected', enabled: true })) })
  client.setQueryData(workspaceQueryKeys.agentProfiles, {
    profiles: [
      { id: 'main', provider: 'claude', label: 'Main', configDir: '~/.claude-main' },
      { id: 'spare', provider: 'claude', label: 'Spare', configDir: '~/.claude-spare' },
      { id: 'default', provider: 'codex', label: 'default', configDir: '~/.codex' },
    ],
    defaults: { claude: 'main' },
  })
}

/** Opens Edit with agent, then the agent picker, the way a user would. */
function OpenPicker({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let clicked = false
    // Keeps the menu open: a focus move can close it before the capture.
    const timer = setInterval(() => {
      const within = root.current
      const button = within?.querySelector<HTMLButtonElement>('[data-slot="script-edit-agent"]')
      const pill = within?.querySelector<HTMLElement>('[data-slot="script-edit-agent-engine"] [data-slot="script-agent-pill"]')
      if (!clicked && button) { button.click(); clicked = true } else if (pill?.textContent?.includes('(') && pill.getAttribute('aria-expanded') !== 'true') {
        pill.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
      }
    }, 50)
    const stop = setTimeout(() => clearInterval(timer), 4000)
    return () => { clearInterval(timer); clearTimeout(stop) }
  }, [])
  return <div ref={root} className="min-h-[34rem]">{children}</div>
}

/** Opens one script the way a link from the routine does (`?project=&script=`). */
function Opened({ children }: { children: ReactNode }) {
  const [params, setParams] = useSearchParams()
  useEffect(() => { setParams({ project: 'widget-kit', script: 'widget-kit/stale-prs.sh' }, { replace: true }) }, [setParams])
  return params.get('script') ? children : null
}

const page = (git: RoutineScriptsResponse['git'], state: { open?: boolean; runs?: RoutineScriptRun[]; improvements?: RoutineScriptImprovement[] } = {}) => {
  current = git
  runs = state.runs ?? []
  improvements = state.improvements ?? []
  const body = <div className="p-6"><ScriptsPage workspaceId="sample" projects={[{ id: 'widget-kit', name: 'widget-kit' }]} /></div>
  return state.open ? <Opened>{body}</Opened> : body
}
let current: RoutineScriptsResponse['git'] = listing.git

export default defineScenarios({
  component: 'ScriptsPage',
  tags: ['list', 'code', 'button'],
  widths: [1280, 390],
  themes: ['dark'],
  api,
  scenarios: [
    { id: 'ran', group: 'Run', label: 'Open script after Run: the gate found work', render: () => page(listing.git, { open: true, runs: [ran()] }) },
    { id: 'run-failed', group: 'Run', label: 'Run failed: ask the agent to fix it', render: () => page(listing.git, { open: true, runs: [ran({ result: { verdict: 'failed', agentStarts: false, exitCode: 4, timedOut: false, durationMs: 610, stdout: '', stderr: 'gh: HTTP 401: Bad credentials\n', summary: 'gh: HTTP 401: Bad credentials' } })] }) },
    { id: 'open', group: 'Run', label: 'Open script, never run', render: () => page(listing.git, { open: true }) },
    { id: 'agent-working', group: 'Edit with agent', label: 'Agent working (row)', render: () => page(listing.git, { improvements: [improvement()] }) },
    { id: 'describe-agent', group: 'Edit with agent', label: 'Describe a change: pick the agent before it runs', seed: seedAgents, render: () => <OpenPicker>{page(listing.git, { open: true })}</OpenPicker> },
    { id: 'agent-working-open', group: 'Edit with agent', label: 'Agent working: the runner · account it is on', seed: seedAgents, render: () => page(listing.git, { open: true, improvements: [improvement({ agent: { runner: 'claude', agentProfile: 'spare', model: 'claude-sample-4' } })] }) },
    { id: 'out-of-limits', group: 'Edit with agent', label: 'Out of limits: which account, when, and switch it', seed: seedAgents, render: () => page(listing.git, { open: true, improvements: [improvement({ status: 'waiting', agent: { runner: 'claude', agentProfile: 'main', model: 'claude-sample-4' }, limitResetsAt: soon })] }) },
    { id: 'change-ready', group: 'Edit with agent', label: 'Change ready · Review (row)', render: () => page(listing.git, { improvements: [improvement({ status: 'ready', draft: DRAFT })] }) },
    { id: 'review', group: 'Edit with agent', label: 'Reviewing the change: diff, new output, Keep / Discard', render: () => page(listing.git, {
      open: true,
      improvements: [improvement({ status: 'ready', draft: DRAFT, summary: 'Skips pull requests with the wip label; the run found 2 instead of 3.' })],
      runs: [ran({ id: 'run-d', draft: true, taskId: 'task-sample', result: { ...ran().result!, durationMs: 2_200, stdout: '[{"number":4182,"title":"Cache the widget manifest between builds","reason":"new"},{"number":4177,"title":"Fix focus ring on the date picker","reason":"stale"}]\n' } }), ran()],
    }) },
    { id: 'pushed', group: 'Repository', label: 'Every script, one missing, one in a worktree', render: () => page(listing.git) },
    { id: 'push-failed', group: 'Repository', label: 'Push failing', render: () => page({ ...listing.git!, ahead: 1, unpushed: ['widget-kit/stale-prs.sh'], lastPush: { ok: false, at: at(1), error: 'remote rejected: permission denied' } }) },
  ],
})
