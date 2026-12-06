// Run against a standalone loopback Vite server. All API traffic is fulfilled by this fixture.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const origin = new URL(process.env.CEZ_BRIEF_ORIGIN).origin
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)

const workspaceId = 'paper-studio'
const projectId = 'paper'
const managerPath = `/workspace/managers/${workspaceId}`
const workspacePath = `/ws/${workspaceId}`
const at = '2026-12-03T11:30:00.000Z'
const firstReadAt = '2026-12-03T11:00:00.000Z'
const secondReadAt = '2026-12-03T11:10:00.000Z'
const lastReadAt = '2026-12-03T11:20:00.000Z'
const secondClickAt = '2026-12-03T11:35:00.000Z'
const midnight = '2026-12-03T00:00:00.000Z'
const overnight = '2026-12-04T00:02:00.000Z'
const nextMidnight = '2026-12-04T00:00:00.000Z'
const landingAt = '2026-12-03T10:45:00.000Z'
const routineAt = '2026-12-03T09:00:00.000Z'
const freshAt = '2026-12-03T11:15:00.000Z'
const prUrl = 'https://github.com/example/paper/pull/42'
const workspace = {
  id: workspaceId, name: 'Paper Studio', avatar: 0, instructions: '', projects: [projectId],
  connectedProjectIds: [projectId], cronMinutes: 0, jobs: [], createdAt: at, updatedAt: at,
  status: 'idle', unread: 2, important: 0, pendingQuestions: 0, pendingActions: 0, costUsd: 0, followedTasks: [],
}
const other = { ...workspace, id: 'back-room', name: 'Back room', unread: 0 }
const goal = (id, title) => ({
  id, managerId: workspaceId, title, kind: 'once', status: 'active', createdAt: at, updatedAt: at,
  activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0, taskCount: 0,
  taskRefs: [], routineRefs: [], effectiveMergeProposals: 'card',
})
const paper = {
  ...goal('paper-samples', 'Paper samples'),
  attention: {
    unread: false, tasks: [], pullRequests: [], decisions: [],
    openCards: { questions: 1, approvals: 0, messageIds: ['shared-question'] },
  },
}
const finished = { ...goal('archived-samples', 'Archived samples'), status: 'done' }
const projects = { bootProject: projectId, projects: [{ id: projectId, name: 'Paper fixture', root: '/fixture/paper', available: true }] }
const attention = {
  revision: 'synthetic', olderAfterDays: 0, overrides: [],
  counts: { total: 3, question: 1, approval: 0, task: 1, review: 1, failed: 1, message: 0 },
  items: [
    { key: 'shared-question', managerId: workspaceId, kind: 'question', questionKey: `m:${workspaceId}:shared-question`, counted: true, title: 'What finish?', since: at },
    { key: 'ready', kind: 'review', title: 'Ready PR', counted: true, since: at },
    { key: 'failed', kind: 'failed', title: 'Failed task', counted: false, since: at },
    { key: 'waiting', kind: 'task', title: 'Ambient waiting', counted: true, since: at },
  ],
}
const reads = new Map([
  ['/health', { version: '0.21.0', bootProject: projectId, checks: [], capabilities: { managers: true }, repo: null }],
  ['/projects', projects],
  ['/star-count', { available: false }],
  ['/telemetry/consent', { consent: 'denied', blockedBy: 'env', policyVersion: 1, endpoint: '' }],
  ['/workspace/config', { resources: {}, branding: { name: 'Cockpit', logoUrl: null } }],
  ['/workspace/ui-state', { view: 'new' }],
  ['/workspace/attention', attention],
  ['/workspace/managers', { managers: [workspace, other] }],
  [managerPath, workspace],
  ['/workspace/managers/back-room', other],
  ['/workspace/managers/back-room/goals', { goals: [] }],
  [`${managerPath}/routines`, { routines: [{
    id: 'job:nightly', managerId: workspaceId, name: 'Nightly check', goalId: null, enabled: true, pausedWithGoal: false,
    source: { kind: 'manager-job', managerId: workspaceId, jobId: 'nightly' },
    trigger: { kind: 'interval', everyMinutes: 1440, label: 'Every day' },
    target: { kind: 'ask-manager', prompt: 'Check the trays' }, reportMode: 'every', runs: [],
    week: { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0 },
  }] }],
  [`${managerPath}/messages`, { messages: [], hasMore: false }],
])

const routine = (runId, summary, outcome, time) => ({
  kind: 'routine', routineId: 'job:nightly', runId, goalId: paper.id, goalTitle: paper.title,
  name: 'Nightly check', summary, outcome, at: time,
  destination: { kind: 'message', label: 'Posted in Paper samples', managerId: workspaceId, goalId: paper.id, messageId: runId },
})
const landing = {
  kind: 'task', projectId, runId: 'rolled-out', title: 'Paper feed fix', taskState: 'landed', at: landingAt,
  goalId: paper.id, goalTitle: paper.title, prNumber: 42, prUrl,
}
const history = [
  landing,
  routine('passed', 'All trays passed', 'done', routineAt),
  { ...routine('failed', 'Test tray jammed', 'failed', '2026-12-03T08:00:00.000Z'), goalTitle: undefined, goalId: null, destination: { kind: 'none', label: 'Nothing posted' } },
  { ...landing, runId: 'old', title: 'Yesterday only', at: '2026-12-02T10:00:00.000Z' },
]
const fresh = routine('fresh', 'Alignment verified', 'done', freshAt)
const transition = { kind: 'task', projectId, runId: 'alignment', title: 'Align the feeder', taskState: 'done', at: '2026-12-03T11:05:00.000Z' }
const lateLanding = { ...landing, runId: 'late-cache', title: 'Paper guide fix', at: '2026-12-03T10:00:00.000Z', prNumber: 23, prUrl: 'https://github.com/example/paper/pull/23' }
const eventPr = 'https://github.example.com/paper/source/pull/73'
const eventIssue = 'https://tracker.example.com/browse/PAPER-28'
const eventOutcomes = [
  {
    ...routine('dispatch', 'Guide check from pull request', 'done', '2026-12-03T07:45:00.000Z'),
    routineId: 'automation:paper:guides', name: 'Check the guides',
    destination: { kind: 'task', label: 'Task', projectId: 'paper-lab', runId: 'guide-task', goalId: paper.id },
    subject: { kind: 'pr', label: '#73', url: eventPr },
  },
  {
    ...routine('issue', 'The issue could not be checked', 'failed', '2026-12-03T07:40:00.000Z'),
    destination: { kind: 'issue', label: 'PAPER-28', url: eventIssue },
  },
  {
    ...routine('unsafe', 'Unusable destination', 'failed', '2026-12-03T07:30:00.000Z'),
    destination: { kind: 'issue', label: 'Bad issue', url: 'https://user:pass@tracker.example.com/browse/PAPER-29' },
  },
]
const factId = (change) => createHash('sha256').update(change.runId).digest().subarray(0, 16).toString('base64url')
const isFact = (change) => change.kind === 'routine' || change.taskState === 'landed'
const factReceipt = (change) => ({ id: factId(change), at: change.at })

const cases = [
  { width: 1440, height: 900, phone: false },
  { width: 390, height: 844, phone: true },
]
const browser = await chromium.launch({ headless: true })
try {
  for (const { width, height, phone } of cases) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone, serviceWorkers: 'block', timezoneId: 'UTC' })
    try {
      const writes = []
      const readCutoffs = []
      let includeFresh = false
      let transitionFinished = false
      const goals = [paper, finished]
      await context.addInitScript(() => localStorage.setItem('cez-view', 'new'))
      await context.routeWebSocket('**/*', (socket) => socket.close())
      await context.route('**/*', async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== origin) return route.abort()
        if (!url.pathname.startsWith('/api/')) return route.continue()
        const path = url.pathname.slice('/api/v1'.length)
        if (path.endsWith('/brief-runs')) {
          const selection = request.method() === 'POST' ? request.postDataJSON() : { since: url.searchParams.get('since'), seenFacts: [] }
          const { since, seenFacts, tasksSeenThrough } = selection
          assert(Number.isFinite(Date.parse(since)))
          const isCurrent = path === `${managerPath}/brief-runs`
          readCutoffs.push({ isCurrent, ...selection })
          const initial = [...history, ...eventOutcomes]
          const asOf = !isCurrent || includeFresh ? lastReadAt : transitionFinished ? secondReadAt : firstReadAt
          const available = !isCurrent ? [landing] : [
            ...initial, ...(transitionFinished ? [transition] : []), ...(includeFresh ? [fresh, lateLanding] : []),
          ]
          const changes = available.filter((change) => change.at > since && change.at <= asOf && (isFact(change)
            ? !seenFacts.includes(factId(change)) : change.at > (tasksSeenThrough ?? since)))
            .sort((a, b) => b.at.localeCompare(a.at))
          return route.fulfill({ json: {
            since, asOf, changes, newFacts: changes.filter(isFact).map(factReceipt), candidates: [], enabledRoutineCount: 1,
            failedRoutines: [], failedRoutineCount: 0, goalDecisions: [], goalDecisionCount: 0,
            changeCounts: { landed: changes.filter((change) => change.taskState === 'landed').length, routine: changes.filter((change) => change.kind === 'routine').length, done: changes.filter((change) => change.taskState === 'done').length, failed: 0, in_progress: 0, waiting_on_you: 0 },
          } })
        }
        if (request.method() === 'GET') {
          const json = path === `${managerPath}/goals` ? { goals } : reads.get(path)
          return route.fulfill(json ? { json } : { status: 404, json: { error: 'Unimplemented fixture read' } })
        }
        writes.push({ path, body: request.postDataJSON() })
        if (path === `${managerPath}/messages`) {
          const text = request.postDataJSON().text
          return route.fulfill({ json: { ok: true, attachments: 0, routing: text.startsWith('For Paper samples') ? {
            id: 'routed-reply', kind: 'assistant', seq: 1, at, turn: 'chat', streaming: false, commands: [],
            routedGoal: { workspaceId, goalId: paper.id }, text: 'Passed to “Paper samples”.',
          } : null } })
        }
        if (path === `${managerPath}/goals`) {
          const created = goal('new-trays', 'Make the trays easier to reload')
          goals.push(created)
          return route.fulfill({ json: { goal: created } })
        }
        if (path === `${managerPath}/goals/new-trays/messages`) {
          return route.fulfill({ json: { ok: true, attachments: 0 } })
        }
        return route.fulfill({ status: 404, json: { error: 'Unimplemented fixture write' } })
      })
      const page = await context.newPage()
      page.setDefaultTimeout(10_000)
      await page.clock.setFixedTime(new Date(at))
      await page.goto(origin + workspacePath)
      assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [width, height])
      // Workspace home V1 (workspace-home/DECISIONS.md): heading, one fixed input, no waiting items.
      const heading = 'What should Paper Studio do next?'
      const brief = page.locator('[data-slot="workspace-brief"]')
      const composer = brief.locator('[data-slot="ws-say"]')
      const input = composer.getByRole('textbox', { name: heading, exact: true })
      await brief.getByRole('heading', { name: heading, exact: true }).waitFor()
      await input.waitFor()
      assert.equal(await brief.getByRole('textbox').count(), 1)
      assert.equal(await page.locator('[data-slot="ws-changed"]').count(), 0)
      assert.equal(await brief.getByText(/question waiting|Nothing new\./).count(), 0)
      if (phone) {
        await page.getByRole('heading', { name: 'Active and recent goals' }).waitFor()
        assert.equal(await page.getByRole('link', { name: /^Questions/ }).count(), 0)
      } else {
        await page.getByRole('link', { name: /^Chat/ }).waitFor()
        await page.getByRole('link', { name: 'Settings for Paper Studio' }).waitFor()
      }

      const dimensions = await composer.evaluate((element) => {
        const { top, left, right, width, height } = element.getBoundingClientRect()
        const body = element.closest('[data-slot="new-view-body"]').getBoundingClientRect()
        return { top, left, right, width, height, viewportWidth: innerWidth, viewportHeight: innerHeight, bodyMidX: body.left + body.width / 2 }
      })
      assert.equal(dimensions.viewportWidth, width)
      assert.equal(dimensions.viewportHeight, height)
      assert(dimensions.left >= 0 && dimensions.right <= width)
      assert(Math.abs((dimensions.left + dimensions.right) / 2 - dimensions.bodyMidX) <= 2)
      assert(dimensions.width >= (phone ? 340 : 560))
      // The input never moves: every later state is checked against this top.
      // Measured inside the page body: the shell's connection banner may appear above it in this fixture.
      const inputTop = () => composer.evaluate((element) =>
        element.getBoundingClientRect().top - element.closest('[data-slot="new-view-body"]').getBoundingClientRect().top)
      const fixedTop = await inputTop()

      if (process.env.CEZ_ARTIFACTS_DIR) await page.screenshot({ path: join(process.env.CEZ_ARTIFACTS_DIR, `workspace-brief-${width}x${height}.png`) })

      const rawDraft = '  Fix the paper feed\nKeep envelopes aligned  '
      const send = composer.getByRole('button', { name: 'Send' })
      await input.fill(rawDraft)
      await send.click()
      await brief.getByText('Sending shortly…').waitFor()
      assert.equal(writes.length, 0)
      await brief.getByRole('button', { name: 'Undo' }).click()
      assert.equal(await input.inputValue(), rawDraft)
      await send.click()
      await brief.getByRole('button', { name: 'Change' }).click()
      assert.equal(await input.inputValue(), rawDraft)
      assert.equal(writes.length, 0)
      await input.fill('For Paper samples, check the guides')
      await send.click()
      const receipt = brief.locator('[data-slot="ws-say-done"]')
      await receipt.getByText('Added to Paper samples', { exact: true }).waitFor()
      assert.equal(await receipt.getByRole('link', { name: /^Open goal: Paper samples/ }).getAttribute('href'), `${workspacePath}/goals/paper-samples`)
      assert.equal(await inputTop(), fixedTop)
      assert.equal(writes.filter(({ path }) => path === `${managerPath}/messages`).length, 1)
      assert.equal(await brief.getByRole('button', { name: 'Undo' }).count(), 0)

      await input.fill('Make the trays easier to reload')
      await send.click()
      await receipt.getByText(/New goal: Make the trays easier to reload/).first().waitFor()
      assert.equal(await receipt.getByRole('link', { name: /^Open goal: Make the trays/ }).getAttribute('href'), `${workspacePath}/goals/new-trays`)
      await brief.getByRole('button', { name: 'Back to suggestions' }).click()
      assert.equal(await receipt.count(), 0)
      assert.equal(await inputTop(), fixedTop)
      assert.equal(writes.filter(({ path }) => path === `${managerPath}/goals`).length, 1)
      assert.equal(writes.filter(({ path }) => path === `${managerPath}/goals/new-trays/messages`).length, 1)
      console.log(`${width}x${height}: V1 home, fixed input and Say routing passed`)
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
