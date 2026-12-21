import type { ApiRun } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'

import { queryKeys } from '@/api/queries'

import { defineScenarios, type DesignApiRequest } from '../../../../design/types'
import { WorkCards, type AppState } from './work-cards'

// Synthetic runs, files and commits only.
const at = '2026-12-04T09:00:00.000Z'
const runOf = (id: string, extra: Record<string, unknown> = {}): ApiRun =>
  ({
    id, title: 'Speed up the widget parser', task: 'Speed up the widget parser', workflow: 'quick-task', status: 'review',
    createdAt: at, lastActivityAt: at, tokensUsed: 0, archived: false, steps: [], branch: 'cez/widget-parser',
    worktreePath: `/tmp/design/${id}`, diffStat: { files: 4, adds: 182, dels: 47 }, ...extra,
  }) as unknown as ApiRun

const file = (path: string, adds: number, dels: number) => ({ path, status: 'modified', adds, dels, binary: false, patch: '' })
const FILES = [
  file('packages/widget/src/parser/tokenizer.ts', 96, 31),
  file('packages/widget/src/parser/parse-group.ts', 54, 12),
  file('packages/widget/src/parser/tokenizer.test.ts', 28, 0),
  file('packages/widget/README.md', 4, 4),
]
const commit = (sha: string, subject: string) => ({ sha, subject, author: 'Design Author', when: '2 hours ago' })

interface Fixture {
  files: ReturnType<typeof file>[]
  stat: { files: number; adds: number; dels: number }
  commits: ReturnType<typeof commit>[]
  unpushed: number | null
}
const FIXTURES: Record<string, Fixture> = {
  'run-work': { files: FILES, stat: { files: 4, adds: 182, dels: 47 }, commits: [commit('a1b2c3d', 'Speed up the tokenizer'), commit('d4e5f6a', 'Cover nested groups')], unpushed: 2 },
  'run-pushed': { files: FILES, stat: { files: 4, adds: 182, dels: 47 }, commits: [commit('a1b2c3d', 'Speed up the tokenizer')], unpushed: 0 },
  'run-empty': { files: [], stat: { files: 0, adds: 0, dels: 0 }, commits: [], unpushed: null },
}

function api({ method, path }: DesignApiRequest): unknown {
  if (method !== 'GET') return undefined
  const match = /^\/runs\/([^/]+)\/(changes|commits|git\/status)$/.exec(path)
  const fixture = match ? FIXTURES[decodeURIComponent(match[1]!)] : undefined
  if (!match || !fixture) return undefined
  if (match[2] === 'changes') return { files: fixture.files, stat: fixture.stat }
  if (match[2] === 'commits') return { commits: fixture.commits }
  return { uncommitted: 0, unpushed: fixture.unpushed, behind: 0, ahead: fixture.commits.length }
}

/** The same answers in the cache before mount, so the cards draw complete on first paint. */
const seed = (id: string) => (queryClient: QueryClient) => {
  for (const [key, tail] of [[queryKeys.runs.changes(id), 'changes'], [queryKeys.runs.commits(id), 'commits'], [queryKeys.runs.gitStatus(id), 'git/status']] as const) {
    queryClient.setQueryData(key, api({ method: 'GET', path: `/runs/${id}/${tail}`, query: new URLSearchParams(), headers: new Headers(), body: undefined }))
  }
}

const RUNNING: AppState = { url: 'http://127.0.0.1:5173/', running: true }
const STOPPED: AppState = { url: null, running: false }

function Column({ run, app }: { run: ApiRun; app: AppState }) {
  return <WorkCards run={run} app={app} onOpenChanges={() => {}} onOpenApp={() => {}} className="max-w-xs" />
}

// The phone task page's own row (`chat-first-task.tsx`).
function PhoneRow({ run, app }: { run: ApiRun; app: AppState }) {
  return (
    <WorkCards
      run={run}
      app={app}
      onOpenChanges={() => {}}
      onOpenApp={() => {}}
      className="shrink-0 flex-row overflow-x-auto border-b border-border p-2 [&>*]:min-w-[220px]"
    />
  )
}

export default defineScenarios({
  component: 'WorkCards',
  tags: ['card', 'diff', 'status'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  scenarios: [
    { id: 'working', label: 'Changes committed, app running', group: 'Cards', seed: seed('run-work'), render: () => <Column run={runOf('run-work')} app={RUNNING} /> },
    { id: 'pushed', label: 'Pushed, app stopped', group: 'Cards', seed: seed('run-pushed'), render: () => <Column run={runOf('run-pushed')} app={STOPPED} /> },
    { id: 'no-changes', label: 'No changes yet', group: 'Cards', seed: seed('run-empty'), render: () => <Column run={runOf('run-empty', { diffStat: { files: 0, adds: 0, dels: 0 } })} app={STOPPED} /> },
    { id: 'phone-row', label: 'Phone: one scrolling row above the chat', group: 'Phone', seed: seed('run-work'), render: () => <PhoneRow run={runOf('run-work')} app={RUNNING} /> },
  ],
})
