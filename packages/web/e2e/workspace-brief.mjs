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
      const line = page.locator('[data-slot="ws-changed"]')
      const sheet = page.getByRole('dialog', { name: 'What changed' })
      const summary = line.getByRole('button', { name: 'One change landed, routines reported 5 times', exact: true })
      const seen = (id = workspaceId) => page.evaluate((key) => JSON.parse(localStorage.getItem(`cez-new-view-seen:${key}`)), id)
      if (phone) {
        await page.getByRole('heading', { name: 'Active and recent goals' }).waitFor()
        await page.getByRole('link', { name: 'Questions 1', exact: true }).waitFor()
        await page.locator('[data-slot="new-view-tab-say"]').waitFor()
      }
      await summary.click()
      await sheet.waitFor()
      const rows = sheet.getByRole('listitem')
      assert.equal(await rows.count(), 6)
      assert.equal(await rows.nth(0).getByRole('link', { name: /Paper feed fix/ }).getAttribute('href'), `${workspacePath}/goals/${paper.id}/tasks/${projectId}/rolled-out`)
      assert.equal(await sheet.getByRole('link', { name: 'Open pull request #42' }).getAttribute('href'), prUrl)
      assert.equal(await rows.nth(1).getByRole('link', { name: /All trays passed/ }).getAttribute('href'), `${workspacePath}/goals/${paper.id}#message-passed`)
      assert.equal(await rows.nth(2).getByRole('link', { name: /Test tray jammed/ }).getAttribute('href'), `${workspacePath}/routines?routine=job%3Anightly`)
      assert.equal(await sheet.getByRole('link', { name: /Guide check from pull request/ }).getAttribute('href'), `${workspacePath}/goals/${paper.id}/tasks/paper-lab/guide-task`)
      assert.equal(await sheet.getByRole('link', { name: 'Open pull request #73' }).getAttribute('href'), eventPr)
      const issue = sheet.getByRole('link', { name: /The issue could not be checked/ })
      assert.equal(await issue.getAttribute('href'), eventIssue)
      assert.equal(await issue.getAttribute('target'), '_blank')
      assert.equal(await sheet.getByRole('link', { name: /Unusable destination/ }).getAttribute('href'), `${workspacePath}/routines?routine=job%3Anightly`)
      assert.equal(await sheet.getByText('Yesterday only').count(), 0)
      await page.clock.setFixedTime(new Date(secondClickAt))
      await sheet.getByRole('button', { name: 'Close', exact: true }).click()
      await sheet.waitFor({ state: 'hidden' })
      await summary.click()
      await sheet.getByRole('link', { name: /Paper feed fix/ }).waitFor()
      assert(!readCutoffs.some((read) => read.isCurrent && read.since !== midnight))
      await page.clock.setFixedTime(new Date(at))
      await sheet.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)))
      const bounds = await sheet.boundingBox()
      assert(bounds && bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1, JSON.stringify(bounds))
      if (process.env.CEZ_ARTIFACTS_DIR) await page.screenshot({ path: join(process.env.CEZ_ARTIFACTS_DIR, `workspace-brief-activity-${width}x${height}.png`), animations: 'disabled' })
      await rows.nth(2).getByRole('link', { name: /Test tray jammed/ }).click()
      await page.getByRole('dialog', { name: 'Nightly check' }).waitFor()
      await page.goBack()
      await summary.click()
      await sheet.getByRole('button', { name: 'Close', exact: true }).click()
      await sheet.waitFor({ state: 'hidden' })
      assert.equal(await seen(), null)
      await summary.click()
      transitionFinished = true
      await sheet.getByRole('button', { name: 'Mark as seen', exact: true }).click()
      await sheet.getByRole('link', { name: /Align the feeder/ }).waitFor()
      assert.deepEqual(await seen(), { since: midnight, seenAt: at, tasksSeenThrough: firstReadAt, seenFacts: [landing, ...history.slice(1, 3), ...eventOutcomes].map(factReceipt) })
      assert(readCutoffs.some((read) => read.isCurrent && read.tasksSeenThrough === firstReadAt && !('seenAt' in read)))
      await sheet.getByRole('button', { name: 'Mark as seen', exact: true }).click()
      await sheet.getByText('Nothing new.', { exact: true }).waitFor()
      await sheet.getByRole('button', { name: 'Close', exact: true }).click()
      await sheet.waitFor({ state: 'hidden' })
      await page.reload()
      await line.getByText('Nothing new.', { exact: true }).waitFor()
      if (phone) {
        // The phone switches workspaces from the tab bar's Workspaces list (2ddfcc9f2).
        await page.locator('[data-slot="new-view-tab-workspaces"]').click()
        await page.getByRole('link', { name: new RegExp(`^${other.name}`) }).first().click()
      } else {
        await page.getByRole('link', { name: other.name, exact: true }).click()
      }
      await line.getByText('Today', { exact: true }).waitFor()
      await line.getByRole('button', { name: 'One change landed', exact: true }).waitFor()
      assert.equal(await seen(other.id), null)
      assert(readCutoffs.some((read) => !read.isCurrent && read.since === midnight))
      const rollover = await context.newPage()
      rollover.setDefaultTimeout(10_000)
      await rollover.clock.install({ time: new Date('2026-12-03T23:59:30.000Z') })
      await rollover.goto(origin + `/ws/${other.id}`)
      const rolloverLine = rollover.locator('[data-slot="ws-changed"]')
      await rolloverLine.getByRole('button', { name: 'One change landed', exact: true }).waitFor()
      await rollover.clock.runFor(30_001)
      await rolloverLine.getByText('Nothing new.', { exact: true }).waitFor()
      assert(readCutoffs.some((read) => !read.isCurrent && read.since === nextMidnight))
      await rollover.clock.setSystemTime(new Date('2026-12-05T12:00:00.000Z'))
      const resumed = rollover.waitForResponse((response) => response.url().includes('since=2026-12-05'))
      await rollover.evaluate(() => window.dispatchEvent(new Event('pageshow')))
      await resumed
      await rollover.close()
      await page.clock.setFixedTime(new Date(overnight))
      await page.goto(origin + workspacePath)
      await line.getByText('Nothing new.', { exact: true }).waitFor()
      assert(readCutoffs.filter((read) => read.isCurrent).every((read) => read.since === midnight))
      await page.clock.setFixedTime(new Date(secondClickAt))
      includeFresh = true
      await page.goto(origin + workspacePath)
      await line.getByRole('button', { name: 'One change landed, routines reported once' }).click()
      await sheet.getByRole('link', { name: /Alignment verified/ }).waitFor()
      await sheet.getByRole('link', { name: /Paper guide fix/ }).waitFor()
      assert.equal(await sheet.getByRole('listitem').count(), 2)
      assert.equal((await seen()).seenAt, at)
      await sheet.getByRole('button', { name: 'Close', exact: true }).click()
      await line.getByRole('button', { name: 'Mark as seen' }).click()
      await line.getByText('Nothing new.', { exact: true }).waitFor()
      assert.equal((await seen()).seenAt, secondClickAt)
      await page.reload()
      await line.getByText('Nothing new.', { exact: true }).waitFor()
      assert.equal(writes.length, 0)
      // On the phone Say lives in the tab bar's ＋ composer (phone-say.tsx, covered by e2e/phone-workflow).
      if (phone) {
        console.log(`${width}x${height}: safe routine links and scoped task, midnight timer and resume, marked flow, skewed click, late facts and reload/isolation passed`)
        continue
      }
      const brief = page.locator('[data-slot="workspace-brief"]')
      const composer = brief.locator('[data-slot="ws-say"]')
      const input = composer.getByPlaceholder('What do you want done?', { exact: true })
      const waiting = brief.getByRole('link', { name: '1 question waiting · open', exact: true })
      await input.waitFor()
      assert.equal(await brief.getByRole('textbox').count(), 1)
      if (phone) {
        assert.equal(await waiting.count(), 0)
      } else {
        await waiting.waitFor()
        assert.equal(await waiting.getAttribute('href'), `${workspacePath}/goals/paper-samples`)
        await page.getByRole('link', { name: /^Chat/ }).waitFor()
        await page.getByRole('link', { name: 'Settings for Paper Studio' }).waitFor()
      }

      const dimensions = await composer.evaluate((element) => {
        const { top, bottom, left, right, width, height } = element.getBoundingClientRect()
        const body = element.closest('[data-slot="new-view-body"], [role=dialog]').getBoundingClientRect()
        return {
          top, bottom, left, right, width, height, viewportWidth: innerWidth, viewportHeight: innerHeight,
          bodyTop: body.top, bodyMidY: body.top + body.height / 2, bodyMidX: body.left + body.width / 2,
          focused: element.contains(document.activeElement),
        }
      })
      assert.equal(dimensions.viewportWidth, width)
      assert.equal(dimensions.viewportHeight, height)
      assert(dimensions.height >= 120)
      assert(dimensions.left >= 0 && dimensions.right <= width)
      assert(Math.abs((dimensions.left + dimensions.right) / 2 - dimensions.bodyMidX) <= 2)
      if (phone) {
        assert(dimensions.focused)
        assert(dimensions.top - dimensions.bodyTop <= 84)
        assert(dimensions.width >= 340)
        await page.getByRole('dialog', { name: 'Tell Paper Studio what you need' }).waitFor()
      } else {
        assert(Math.abs((dimensions.top + dimensions.bottom) / 2 - dimensions.bodyMidY) < 30)
        assert(dimensions.width >= 560)
      }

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
      assert.equal(await receipt.getByRole('link', { name: 'Open' }).getAttribute('href'), `${workspacePath}/goals/paper-samples`)
      assert.equal(writes.filter(({ path }) => path === `${managerPath}/messages`).length, 1)
      assert.equal(await brief.getByRole('button', { name: 'Undo' }).count(), 0)

      await input.fill('Make the trays easier to reload')
      await send.click()
      await receipt.getByText('New goal: Make the trays easier to reload', { exact: true }).waitFor()
      assert.equal(await receipt.getByRole('link', { name: 'Open' }).getAttribute('href'), `${workspacePath}/goals/new-trays`)
      assert.equal(writes.filter(({ path }) => path === `${managerPath}/goals`).length, 1)
      assert.equal(writes.filter(({ path }) => path === `${managerPath}/goals/new-trays/messages`).length, 1)
      console.log(`${width}x${height}: safe routine links and scoped task, midnight timer and resume, marked flow, skewed click, late facts, reload/isolation and Say routing passed`)
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
