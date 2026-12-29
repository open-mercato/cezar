import type { Browser } from '@e2e-dev/web'

export const workspacePath = '/ws/paper-studio'
export const apiPath = '/workspace/managers/paper-studio'
const at = new Date().toISOString()
const later = new Date(Date.parse(at) + 60_000).toISOString()
const workspace = {
  id: 'paper-studio', name: 'Paper Studio', avatar: 0, instructions: '', projects: ['sample'],
  connectedProjectIds: ['sample'], cronMinutes: 0, jobs: [], createdAt: at, updatedAt: at,
  status: 'idle', unread: 0, important: 0, pendingQuestions: 0, pendingActions: 1, costUsd: 0, followedTasks: [],
}
const secondWorkspace = { ...workspace, id: 'ink-studio', name: 'Ink Studio', pendingActions: 0 }
const finish = {
  id: 'finish', seq: 1, at, kind: 'assistant', text: 'I laid out the three sample sheets.',
  turn: 'chat', streaming: false, commands: [],
  ask: { questions: [{ header: 'Finish', question: 'What paper finish should we use?', options: [{ label: 'Matte' }, { label: 'Gloss' }] }] },
}
const review = {
  id: 'review', seq: 2, at, kind: 'assistant', text: 'The updated delivery form is ready.',
  turn: 'chat', streaming: false, commands: [],
  ask: {
    questions: [{ header: 'Review', question: 'Approve the delivery form?', options: [{ label: 'Approve with comment' }, { label: "Don't post" }] }],
    preview: {
      kind: 'review', summary: 'The form preserves the address during edits.',
      prUrl: 'https://github.com/example/sample/pull/42',
      recommendation: { state: 'approve', reason: 'The address check passed.' },
      items: [{ id: 'label', file: 'sample.txt', line: 12, body: 'Clarify the error label.' }],
    },
  },
}
const proposal = {
  id: 'notes', seq: 3, at, kind: 'action', status: 'pending', reason: 'This is a workspace decision.',
  action: { type: 'goal-proposal', proposalKind: 'close-goal', sourceMessageId: 'draft', goalId: 'studio', goalTitle: 'Publish the studio notes', title: 'Close studio notes' },
}
const task = {
  projectId: 'sample', runId: 'review-task', status: 'done', taskState: 'done', workflow: 'quick-task',
  title: 'Check the delivery form', linkedAt: at, lastActivityAt: at, createdAt: at,
}
/** A running task with its pull request, linked to Simplify checkout: a PR row in the checklist and a check step in Tasks. */
const prTask = {
  projectId: 'sample', runId: 'tab-bar', status: 'running', taskState: 'in_progress', workflow: 'build',
  title: 'Phone tab bar merge prep', linkedAt: at, lastActivityAt: later, createdAt: at, prNumber: 42, prStatus: 'checks-pending',
}
const run = (id: string, title: string, status: string, extra: Record<string, unknown> = {}) => ({
  projectId: 'sample', id, title, status, taskState: status === 'running' ? 'in_progress' : status, archived: false,
  workflow: 'build', createdAt: at, startedAt: at, lastActivityAt: later, ...extra,
})
const runsIndex = {
  runs: [
    run('tab-bar', prTask.title, 'running', { prNumber: 42, currentStep: { name: 'checks', kind: 'check', index: 2, total: 2 } }),
    run('composer', 'Composer bottom sheet', 'queued'),
  ],
  slots: { busy: 4, total: 4 }, referenceStatuses: {}, perProjectLimit: 200, truncated: [],
}
/** The All tasks view's paged answer (`?paged=1`): the tab's rows and the tab counts. */
const pagedRunsIndex = (state: string | null) => ({
  ...runsIndex,
  runs: runsIndex.runs.filter((entry) => !state || state === 'all' || (state === 'running' ? entry.status === 'running' : entry.status === state)),
  perProjectLimit: 0,
  counts: { all: 2, needs: 0, running: 1, queued: 1, failed: 0, code: 1 },
  nextCursor: null,
  hasMore: false,
})
const goal = (id: string, title: string) => ({
  id, managerId: workspace.id, title, kind: 'once', status: 'active', createdAt: at, updatedAt: at,
  taskCount: 0, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0,
  effectiveMergeProposals: 'card', taskRefs: [], routineRefs: [],
})
const goals = [
  { ...goal('paper', 'Prepare paper samples'), checklist: { mine: [{ id: 'proof', title: 'Check the first proof', done: false }] } },
  { ...goal('checkout', 'Simplify checkout'), checklist: { mine: [{ id: 'review-item', title: 'Decide the delivery form review', done: false, fromMessageId: 'review' }] }, taskCount: 2, activeTaskCount: 1, taskRefs: [{ projectId: 'sample', runId: task.runId, linkedAt: at }, { projectId: 'sample', runId: prTask.runId, linkedAt: at }] },
  goal('studio', 'Publish the studio notes'),
  { ...goal('archive-proof', 'Archive the first proof'), updatedAt: '2025-01-01T00:00:00Z' },
]
const projects = { bootProject: 'sample', projects: [{ id: 'sample', name: 'Synthetic project', root: '/fixture/sample', available: true }] }

export async function installFixture(browser: Browser, baseUrl: string, count: number) {
  const origin = new URL(baseUrl).origin
  let view = 'new'
  const pending = new Set([finish.id, review.id, proposal.id].slice(0, count))
  const writes: { path: string; body: Record<string, unknown> }[] = []
  const reads: string[] = []
  await browser.addInitScript(() => {
    if (location.protocol !== 'http:') return
    localStorage.setItem('cez-view', 'new')
    // The cockpit is intentionally offline apart from this loopback HTTP fixture.
    window.WebSocket = class {
      addEventListener() {}
      removeEventListener() {}
      close() {}
    } as unknown as typeof WebSocket
  })
  await browser.route('**/*', async (route) => {
    const { method, postData, url: raw } = route.request
    const url = new URL(raw)
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const path = url.pathname.slice('/api/v1'.length)
    const respond = (data: unknown, status = 200) => route.fulfill({ status, body: JSON.stringify(data), contentType: 'application/json' })
    if (path === '/workspace/events') return route.fulfill({ contentType: 'text/event-stream', body: 'data: {}\n\n' })
    if (path.startsWith('/telemetry/') && method !== 'GET') return respond({ blocked: true }, 403)
    if (method === 'GET') {
      reads.push(path)
      const list = goals.map((entry) => {
        const card = entry.id === 'paper' ? finish : entry.id === 'checkout' ? review : undefined
        const ids = card && pending.has(card.id) ? [card.id] : []
        return { ...entry, attention: { unread: false, tasks: entry.taskRefs.filter((ref) => ref.runId !== prTask.runId), pullRequests: [],
          decisions: ids.map((messageId) => ({ messageId, kind: 'question', title: card?.ask.questions[0]?.question })),
          openCards: { questions: ids.length, approvals: 0, messageIds: ids },
        } }
      })
      const attention = [...pending].filter((id) => id === proposal.id).map((id) => ({
        key: `approval:paper-studio:${id}`, kind: 'approval', title: proposal.action.title,
        managerId: workspace.id, actionId: id, counted: true, since: later,
      }))
      const questions = [finish, review].filter((card) => pending.has(card.id)).map((card) => ({
        ...card.ask, key: `m:paper-studio:${card.id}`, source: { kind: 'manager', managerId: workspace.id, name: workspace.name },
        askedAt: at, older: false,
      }))
      const map = new Map<string, unknown>([
        ['/health', { version: '0.21.0', bootProject: 'sample', checks: [], capabilities: { managers: true }, repo: null }],
        ['/projects', projects],
        ['/star-count', { available: false }],
        ['/telemetry/consent', { consent: 'denied', blockedBy: 'env', policyVersion: 1, endpoint: '' }],
        ['/workspace/config', { resources: {}, branding: { name: 'Cockpit', logoUrl: null } }],
        ['/workspace/ui-state', { view }],
        ['/ui-state', {}],
        ['/workspace/managers', { managers: [workspace, secondWorkspace] }],
        ['/workspace/questions', { open: questions, closed: [], counts: { live: questions.length, older: 0 }, olderAfterDays: 0 }],
        ['/workspace/attention', {
          revision: String(pending.size), olderAfterDays: 0, overrides: [],
          counts: { total: attention.length + 2, question: 0, approval: attention.length, task: 1, review: 0, failed: 1, message: 0 },
          items: [...attention, { key: 'wait', kind: 'task', title: 'Ambient wait', since: at, counted: true },
            { key: 'failure', kind: 'failed', title: 'Ambient failure', since: at, counted: true }],
        }],
        ['/workspace/runs-index', runsIndex],
        ['/workspace/new-view/setup', { status: 'applied', found: { projects: [], tasks: 0, openTasks: 0, automations: 0, managers: 2, jobs: 0 }, workspaces: [], created: [] }],
        ['/providers/status', { providers: [] }],
        ['/workspace/managers/ink-studio/goals', { goals: [] }],
        [`${apiPath}/goals`, { goals: list, checklistTasks: { checkout: [prTask] } }],
        [`${apiPath}/messages`, { messages: pending.has('notes') ? [{ ...proposal, seq: 1 }] : [], hasMore: false }],
        [`${apiPath}/routines`, { routines: [], enabledCount: 0, needsAttention: 0 }],
      ])
      for (const goal of list) {
        const path = `${apiPath}/goals/${goal.id}`
        const messages = goal.id === 'paper'
          ? [{ ...finish, ...(!pending.has(finish.id) ? { askAnswer: 'Finish: Matte' } : {}) }]
          : goal.id === 'checkout'
            ? [{ ...review, ...(!pending.has(review.id) ? { askAnswer: 'Discard review', reviewPublishReceipt: { status: 'discarded', discardedAt: at } } : {}) }]
            : []
        map.set(path, { goal, tasks: goal.id === 'checkout' ? [prTask, task] : [], routines: [] })
        map.set(`${path}/messages`, { messages, hasMore: false })
      }
      if (path === '/workspace/runs-index' && url.searchParams.has('paged')) return respond(pagedRunsIndex(url.searchParams.get('state')))
      return map.has(path) ? respond(map.get(path)) : respond({ error: 'Unused fixture read' }, 404)
    }
    const body = JSON.parse(postData ?? '{}') as Record<string, unknown>
    // Say something asks where a message goes first; a read, so not a write.
    if (path === '/workspace/say/route') {
      return respond({ target: { workspaceId: workspace.id, workspaceName: workspace.name, goalId: 'paper', goalTitle: 'Prepare paper samples', paused: false }, sure: true, alternative: null })
    }
    writes.push({ path, body })
    if (path === '/workspace/ui-state' && body.view === 'classic') {
      view = 'classic'
      return respond({ view })
    }
    if (path === `${apiPath}/goals/paper/messages` && body.askId === finish.id) {
      pending.delete(finish.id)
      return respond({ ok: true, attachments: 0, message: { id: 'answer', kind: 'user', seq: 4, at, text: body.text } })
    }
    if (path === `${apiPath}/goals/paper/messages` && body.askId === undefined) {
      return respond({ ok: true, attachments: 0, message: { id: 'said', kind: 'user', seq: 5, at, text: body.text } })
    }
    if (path === `${apiPath}/actions/notes/decision` && body.decision === 'reject') {
      pending.delete(proposal.id)
      return respond({ ok: true })
    }
    if (path === `${apiPath}/goals/checkout/review-receipts/review` && body.operation === 'submit'
      && String(body.answer).includes('Publish nothing; keep the drafts local.')) {
      pending.delete(review.id)
      return respond({ message: { ...review, askAnswer: body.answer, reviewPublishReceipt: { status: 'discarded' } } })
    }
    // Any attempted publication is recorded and rejected by the fixture.
    return respond({ error: 'Unexpected fixture write' }, 400)
  })
  return { writes, reads }
}
