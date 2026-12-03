import { test } from '@e2e-dev/web'
import { expect } from 'e2e'
import type { GoalDetailResponse, GoalRoutineItem, GoalSummary, GoalTaskEntry, HealthResponse, ManagerMessage, ManagerSummary, ProjectsResponse } from '@open-mercato/cezar-contract'

const at = '2026-12-01T10:00:00.000Z'
const projectId = 'sample'
const managerId = 'workspace'
const goalId = 'review-requests'
const goalPath = `/ws/${managerId}/goals/${goalId}`
const managerApi = `/workspace/managers/${managerId}`
const goalApi = `${managerApi}/goals/${goalId}`
const sample = { id: projectId, name: 'Sample' }
const prUrl = 'https://github.com/example/sample/pull/42'
const reviewTitle = 'Review PR 42: Agent sign-in'
const manualTitle = 'Read the release notes'
const manager = {
  id: managerId, name: 'Sample workspace', instructions: '', avatar: 0, projects: [projectId],
  cronMinutes: 0, jobs: [], createdAt: at, updatedAt: at, status: 'idle',
  connectedProjectIds: [projectId], unread: 0, important: 0, pendingActions: 0,
  pendingQuestions: 0, costUsd: 0, followedTasks: [],
} satisfies ManagerSummary
const health = {
  version: '0.0.0-fixture',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  repoRoot: '/tmp/sample',
  repo: null, checks: [], defaultRunner: 'codex', forge: null,
  projects: [sample], bootProject: projectId,
  capabilities: {
    localHandoff: false, terminal: false, designMode: false, followups: false, phonePairing: false,
    singleProject: false, automations: true, managers: true, webhooks: false, dispatch: true,
    tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true,
  },
} satisfies HealthResponse
const projects = {
  projects: [{ ...sample, root: '/tmp/sample', addedAt: at, lastOpenedAt: at, source: 'local', status: 'ok', repoUrl: 'https://github.com/example/sample' }],
  bootProject: projectId, projectsDir: '/tmp',
} satisfies ProjectsResponse
const baseGoal = {
  id: goalId, managerId, title: 'Review requests', kind: 'ongoing', status: 'active',
  taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at,
  taskCount: 0, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0, effectiveMergeProposals: 'card',
} satisfies GoalSummary
const draft = {
  id: 'routine:sample/pr:42', title: reviewTitle, task: { projectId, runId: 'review-new' },
  state: 'awaiting-you', subject: { kind: 'pr', number: 42, url: prUrl },
  decision: { kind: 'goal-message', messageId: 'publish-drafts' },
} satisfies GoalRoutineItem
const historical = {
  projectId, runId: 'review-old', title: 'Earlier review', linkedAt: at, lastActivityAt: at, createdAt: at,
  finishedAt: at, status: 'done', taskState: 'done', workflow: 'review-pr', viaRoutine: true,
} satisfies GoalTaskEntry
const question = {
  id: draft.decision.messageId, seq: 1, at, kind: 'assistant', turn: 'chat',
  streaming: false, text: '', commands: [],
  ask: {
    questions: [{ header: 'Publish', question: 'Publish the review drafts?', options: [{ label: 'Post', description: '' }] }],
    preview: { kind: 'review', prUrl, body: 'The current change is ready for another look.' },
  },
} satisfies ManagerMessage
type Phase = 'empty' | 'draft' | 'posting' | 'unconfirmed' | 'posted'

function fixture(phase: Phase): GoalDetailResponse {
  if (phase === 'empty') return { goal: baseGoal, tasks: [], routines: [], checklistPriorities: [] }
  const { decision, ...item } = draft
  const phaseItems = {
    draft,
    posting: { ...item, state: 'working' },
    unconfirmed: { ...item, state: 'unconfirmed' },
    posted: { ...item, state: 'done', resultUrl: `${prUrl}#pullrequestreview-17` },
  } satisfies Record<Exclude<Phase, 'empty'>, GoalRoutineItem>
  return {
    goal: {
      ...baseGoal, taskCount: 2, waitingTaskCount: phase === 'draft' ? 1 : 0,
      checklist: { mine: [{ id: 'manual-1', title: manualTitle, done: false }] },
      routineItems: [phaseItems[phase]],
    },
    tasks: [
      { ...historical, runId: draft.task.runId, title: reviewTitle, prNumber: 42, prUrl, lastActivityAt: '2026-12-01T11:00:00.000Z' },
      historical,
    ],
    routines: [],
    checklistPriorities: [],
  }
}

test('recurring goals show the checklist, the prior task, and the verified review result', async ({ app, browser, screen }) => {
  let phase: Phase = 'empty'
  const origin = new URL(app.baseUrl!).origin
  await browser.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request.url)
    if (url.origin !== origin || route.request.method !== 'GET') return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const detail = fixture(phase)
    const path = url.pathname.replace(/^\/api\/v1(?:\/p\/[^/]+)?/, '')
    if (route.request.headers.accept?.includes('text/event-stream')) {
      return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 60000\n: fixture\n\n' })
    }
    const responses: Record<string, unknown> = {
      '/health': health,
      '/projects': projects,
      '/workspace/managers': { managers: [manager] },
      [managerApi]: manager,
      [`${managerApi}/goals`]: { goals: [detail.goal] },
      [goalApi]: detail,
      [`${goalApi}/messages`]: { messages: phase === 'draft' ? [question] : [], hasMore: false },
      [`${managerApi}/messages`]: { messages: [], hasMore: false },
      [`${managerApi}/routines`]: { routines: [] },
      '/telemetry/consent': { enabled: false, asked: true, state: 'disabled', policyVersion: 1 },
      '/github/ref-status': { prs: {}, issues: {} },
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(responses[path] ?? {}) })
  })

  const openChecklist = async () => {
    await app.open(goalPath)
    const tasks = browser.locator('[data-slot="goal-panel-toggle"]')
    await expect(tasks).toBeVisible()
    if (await tasks.getAttribute('aria-pressed') === 'false') await tasks.tap()
    await expect(screen.getByRole('heading', /TODO Checklist/)).toBeVisible()
  }
  await openChecklist()
  await expect(screen.getByText('Nothing on the checklist yet.')).toBeVisible()

  phase = 'draft'
  await openChecklist()
  await expect(browser.locator('[data-slot="goal-panel-toggle"]')).toContainText('2')
  await expect(screen.getByRole('button', manualTitle, { exact: true })).toBeVisible()
  const row = browser.locator(`[data-slot="whats-left-item-${draft.id}"]`)
  const phaseText = browser.locator(`[data-slot="whats-left-item-${draft.id}"] [data-slot="goal-routine-item-state"]`)
  await expect(row.getByRole('image', 'Awaiting you')).toBeVisible()
  await expect(row.getByRole('checkbox')).toHaveCount(0)
  await expect(phaseText).toContainText('Awaiting you')
  await expect(screen.getByRole('link', 'Open decision')).toHaveAttribute('href', `${goalPath}#decision-publish-drafts`)
  await expect(screen.getByText('Earlier review', { exact: true })).toBeVisible()
  await app.screenshot('routine-checklist-awaiting')
  await screen.getByRole('link', 'Open decision').tap()
  await expect(browser).toHaveURL(`${goalPath}#decision-publish-drafts`)
  await expect(screen.getByText('Publish the review drafts?', { exact: true })).toBeVisible()

  phase = 'posting'
  await openChecklist()
  await expect(row.getByRole('image', 'Working')).toBeVisible()
  await expect(phaseText).toHaveText('Working')

  phase = 'unconfirmed'
  await openChecklist()
  await expect(row.getByRole('image', 'Open')).toBeVisible()
  await expect(phaseText).toHaveText('Outcome unconfirmed')
  await expect(screen.getByRole('button', /Done \(\d+\)/)).toHaveCount(0)

  phase = 'posted'
  await openChecklist()
  await screen.getByRole('button', /Done \(1\)/).tap()
  await expect(row.getByRole('image', 'Done')).toBeVisible()
  await expect(row.getByRole('checkbox')).toHaveCount(0)
  await expect(row.getByRole('link', 'View result')).toHaveAttribute('href', `${prUrl}#pullrequestreview-17`)
  await app.screenshot('routine-checklist-posted')
})
