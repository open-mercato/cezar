import type { RoutineScriptCommit, RoutineScriptsResponse } from '@open-mercato/cezar-api-client'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'

import { RoutineScriptCard } from './routine-scripts-ui'

// Synthetic fixtures only: one sample project with three script routines.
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
    { id: 'root', name: 'Lint sweep', enabled: true, refs: [{ kind: 'project', path: '.ai/cezar/scripts/lint-sweep.sh', exists: true, notMoved: 'lint-sweep.sh line 2 reaches above its own folder (ROOT="$(cd "$(dirname "$0")/../.." && pwd)"). In the scripts folder that path no longer leads to the repository; a routine runs in the project, so use paths relative to the working directory, or move it by hand.' }] },
  ],
  git: { kind: 'remote', target: 'git@example.com:sample/scripts.git', branch: 'main', autoPush: true, ahead: 0, behind: 0, unpushed: [], lastPush: { ok: true, at: at(2) } },
}

function api(request: DesignApiRequest): unknown {
  if (request.path === '/routine-scripts') return listing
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

const card = (automationId: string) => (
  <div className="max-w-[520px] p-4">
    <RoutineScriptCard workspaceId="sample" projectId="widget-kit" automationId={automationId} canEdit />
  </div>
)

export default defineScenarios({
  component: 'RoutineScriptCard',
  tags: ['card', 'code', 'button'],
  widths: [560],
  themes: ['dark'],
  api,
  scenarios: [
    { id: 'stored', group: 'Stored', label: 'Stored script, pushed', render: () => card('stale') },
    { id: 'missing', group: 'Needs you', label: 'Missing script with copies to restore', render: () => card('gone') },
    { id: 'in-worktree', group: 'Needs you', label: 'Runs from a task worktree', render: () => card('worktree') },
    { id: 'not-moved', group: 'Needs you', label: 'Kept in the project: reaches above its folder', render: () => card('root') },
  ],
})
