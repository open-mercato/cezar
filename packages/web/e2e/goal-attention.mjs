// Run from the repository root with CEZ_GOAL_ATTENTION_ORIGIN set to the frontend's loopback origin.
// Every API response below is synthetic. Only code and assets come from that frontend.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const frontend = new URL(process.env.CEZ_GOAL_ATTENTION_ORIGIN)
assert.equal(frontend.protocol, 'http:')
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(frontend.hostname))
const origin = frontend.origin
const at = new Date().toISOString()
const primary = 'paper-studio'
const other = 'stone-studio'
const projectId = 'paper'
const otherProjectId = 'stone'
const home = (workspaceId) => `/ws/${workspaceId}`
const goalUrl = (workspaceId, goalId) => `${home(workspaceId)}/goals/${goalId}`
const prUrl = (number) => `https://github.com/fixture-workshop/paper-sample/pull/${number}`
const pr = (number) => ({ projectId, number, url: prUrl(number) })
const task = (runId, id = projectId) => ({ projectId: id, runId })
const decision = (messageId, title) => ({ messageId, kind: 'question', title })
const firstAsk = decision('paper-question-1', 'Which paper should we use?')
const secondAsk = decision('paper-question-2', 'Which ink should we use?')
const attentionOf = (fields) => ({ unread: false, tasks: [], pullRequests: [], decisions: [], ...fields })

function goal(managerId, id, title, attention, waitingTaskCount = 0) {
  return {
    managerId, id, title, attention, waitingTaskCount, kind: 'once', status: 'active', createdAt: at, updatedAt: at,
    taskRefs: attention.tasks.map((ref) => ({ projectId: ref.projectId, runId: ref.runId, linkedAt: at })),
    routineRefs: [], activeTaskCount: 0, routineCount: 0, memoryCount: 0, taskCount: attention.tasks.length, effectiveMergeProposals: 'card',
  }
}

const quiet = goal(primary, 'verdict', 'Read the samples', attentionOf({ unread: true, tasks: [task('verdict'), task('finished')] }), 1)
const active = goal(primary, 'press', 'Print the catalogue', attentionOf({
  unread: true,
  tasks: [task('print'), { ...task('broken'), failure: 'failed' }],
  decisions: [firstAsk, secondAsk],
  pullRequests: [pr(16), pr(18), pr(27)],
}), 1)
const failure = goal(primary, 'check', 'Check the dye', attentionOf({ tasks: [{ ...task('failed-check'), failure: 'failed' }] }))
const approval = goal(primary, 'pack', 'Pack the sheets', attentionOf({}))
const outOfScope = goal(other, 'press', 'Cut the stone', attentionOf({ tasks: [task('broken', otherProjectId)] }))
const byWorkspace = { [primary]: [quiet, active, failure, approval], [other]: [outOfScope] }
const projects = [
  { id: projectId, name: 'Paper fixture', root: '/fixture/paper', available: true },
  { id: otherProjectId, name: 'Stone fixture', root: '/fixture/stone', available: true },
]
const manager = (id, name, project) => ({
  id, name, projects: [project], connectedProjectIds: [project], avatar: 0, status: 'idle', jobs: [], cronMinutes: 0,
  pendingQuestions: 0, pendingActions: id === primary ? 1 : 0, unread: 0, important: 0, costUsd: 0, followedTasks: [],
  createdAt: at, updatedAt: at, instructions: '',
})
const managers = [manager(primary, 'Paper Studio', projectId), manager(other, 'Stone Studio', otherProjectId)]
const workspaceAsk = (ask, seq) => ({
  kind: 'assistant', id: ask.messageId, text: '', commands: [], at, seq,
  ask: { id: ask.messageId, questions: [{ header: 'Finish', question: ask.title, multiSelect: false, options: [{ label: 'Matte' }, { label: 'Gloss' }] }] },
})
const packAction = {
  kind: 'action', id: 'pack-action', seq: 1, at, status: 'pending',
  action: { type: 'split', goalId: approval.id, title: 'Pack the sheets' },
}
const item = (kind, key, title, fields) => ({ key, kind, title, since: at, counted: kind !== 'failed', ...fields })
const attention = {
  revision: 'goal-attention-fixture', olderAfterDays: 0, overrides: [],
  items: [
    item('task', 'review-wait', 'Review verdict', task('verdict')),
    item('review', 'generic-review', 'Generic review', task('verdict')),
    item('failed', 'failure-print', 'Repair paper feed', task('broken')),
    item('failed', 'failure-dye', 'Investigate the dye check', task('failed-check')),
    item('approval', 'approval-paper-pack', 'Approve package', { managerId: primary, goalId: approval.id, actionId: packAction.id }),
  ],
  counts: { total: 3, task: 1, review: 1, question: 0, approval: 1, failed: 2, message: 0 },
}
const routines = { routines: [], enabledCount: 0, needsAttention: 0 }
const statuses = {
  available: true, prs: { 16: 'ready', 18: 'ready', 27: 'ready' }, issues: {}, conflicts: [27],
  mergeReady: { 16: prUrl(16), 18: prUrl(18), 99: prUrl(99) }, recheckAfterMs: null,
}

function fixture(path) {
  if (path === '/health') return { version: '0.21.0', bootProject: projectId, checks: [], capabilities: { managers: true }, repo: null }
  if (path === '/projects') return { bootProject: projectId, projects }
  if (path === '/star-count') return { available: false }
  if (path === '/telemetry/consent') return { consent: 'denied', blockedBy: 'env', policyVersion: 1, endpoint: '' }
  if (path === '/workspace/config') return { resources: {}, branding: { name: 'Cockpit', logoUrl: null } }
  if (path === '/workspace/ui-state') return { view: 'new' }
  if (path === '/workspace/attention') return attention
  if (path === '/workspace/new-view/setup') return { status: 'applied', found: { projects: [], tasks: 0, openTasks: 0, automations: 0, managers: 2, jobs: 0 }, workspaces: [], created: [] }
  if (path === '/workspace/managers') return { managers }
  if (path === `/p/${projectId}/github/ref-status`) return statuses
  const scope = /^\/workspace\/managers\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(path)
  if (!scope) return undefined
  const [, workspaceId, route, goalId, suffix] = scope
  if (route === 'messages') return { messages: workspaceId === primary ? [packAction] : [], hasMore: false }
  if (route === 'routines') return routines
  if (route !== 'goals') return undefined
  const goals = byWorkspace[workspaceId] ?? []
  if (!goalId) return { goals }
  const found = goals.find((entry) => entry.id === goalId)
  if (!found) return undefined
  if (suffix === 'messages') return { messages: found === active ? [workspaceAsk(firstAsk, 1), workspaceAsk(secondAsk, 2)] : [], hasMore: false }
  if (suffix) return undefined
  const tasks = found.attention.tasks.map(({ projectId, runId, failure }) => ({
    projectId, runId, linkedAt: at, title: runId === 'verdict' ? 'Reviewer reported approve' : runId,
    status: runId === 'verdict' ? 'waiting' : failure ? 'failed' : 'done',
    taskState: runId === 'verdict' ? 'waiting_on_you' : failure ? 'failed' : 'done',
    workflow: runId === 'verdict' ? 'review-pr' : 'quick-task', lastActivityAt: at, createdAt: at, finishedAt: at,
  }))
  return { goal: found, routines, tasks, checklistPriorities: {} }
}

async function checkQuiet(row, phone, unread) {
  await row.waitFor()
  const label = row.getByText(unread ? quiet.title : outOfScope.title, { exact: true })
  const weight = Number(await (phone ? label : row).evaluate((element) => getComputedStyle(element).fontWeight))
  assert.ok(weight < 650, `quiet row font weight ${weight}`)
  assert.equal(await row.locator('[data-slot="goal-unread"]').count(), Number(unread))
}

async function testLayout(browser, phone) {
  const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }
  const context = await browser.newContext({ viewport, hasTouch: phone, isMobile: phone, serviceWorkers: 'block' })
  const reads = []
  const forwardedWrites = []
  try {
    await context.addInitScript(() => localStorage.setItem('cez-view', 'new'))
    await context.routeWebSocket('**/*', (socket) => socket.close())
    await context.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (!['GET', 'HEAD'].includes(request.method())) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      reads.push(url.pathname)
      const json = fixture(url.pathname.slice('/api/v1'.length))
      return route.fulfill(json === undefined ? { status: 404, json: { error: 'No synthetic fixture' } } : { json })
    })
    const page = await context.newPage()
    page.setDefaultTimeout(7500)
    page.on('requestfinished', (request) => {
      if (!['GET', 'HEAD'].includes(request.method())) forwardedWrites.push(new URL(request.url()).pathname)
    })
    const row = (title) => page.locator(`[data-slot="${phone ? 'phone-goal' : 'new-view-goal'}"]`).filter({ hasText: title })
    await page.goto(origin + (phone ? '/w' : goalUrl(primary, quiet.id)))
    await checkQuiet(row(quiet.title), phone, true)
    const waiting = row(active.title)
    const title = waiting.getByText(active.title, { exact: true })
    await page.waitForFunction(({ slot, text, phone }) => {
      const row = [...document.querySelectorAll(`[data-slot="${slot}"]`)].find((element) => element.textContent.includes(text))
      const label = phone && row ? [...row.querySelectorAll('span')].find((element) => element.textContent === text) : row
      return label && Number(getComputedStyle(label).fontWeight) >= 650
    }, { slot: phone ? 'phone-goal' : 'new-view-goal', text: active.title, phone })
    await title.waitFor()
    assert.equal(await waiting.locator('[data-slot="goal-unread"]').count(), 1)
    const reason = '2 PRs ready to merge · 2 questions · 1 failure'
    if (phone) {
      const bounds = await waiting.boundingBox()
      assert.ok(bounds)
      const cdp = await context.newCDPSession(page)
      try {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: bounds.x + 12, y: bounds.y + bounds.height / 2 }] })
        await page.getByRole('dialog').getByText(reason, { exact: true }).waitFor()
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } finally {
        await cdp.detach()
      }
      assert.equal(new URL(page.url()).pathname, '/w')
      await page.getByRole('menuitem', { name: 'Open goal' }).tap()
    } else {
      const tooltip = page.getByRole('tooltip').filter({ hasText: reason })
      await waiting.hover()
      await tooltip.waitFor()
      await page.keyboard.press('Escape')
      await tooltip.waitFor({ state: 'hidden' })
      await page.mouse.move(900, 85)
      await waiting.focus()
      await tooltip.waitFor()
      await waiting.press('Enter')
    }

    const goalTop = page.getByRole('region', { name: 'Goal attention' })
    const askButton = goalTop.getByRole('link', { name: `Open question ${firstAsk.title}` })
    await askButton.waitFor()
    assert.equal(await askButton.getAttribute('href'), `${goalUrl(primary, active.id)}#decision-${firstAsk.messageId}`)
    const transcript = await page.locator('[data-slot="goal-transcript"]').boundingBox()
    const bar = await goalTop.boundingBox()
    assert.ok(bar && transcript && bar.y < transcript.y, 'goal attention belongs above the transcript')
    const more = goalTop.getByRole('button', { name: '4 more actions' })
    await more.click()
    for (const number of [16, 18]) {
      const link = page.getByRole('menuitem', { name: `Open pull request PR #${number} ready to merge` })
      assert.equal(await link.getAttribute('href'), prUrl(number))
    }
    assert.equal(await page.getByRole('menuitem', { name: /PR #(27|99)/ }).count(), 0)
    const failed = page.getByRole('menuitem', { name: 'Open failed task Repair paper feed' })
    assert.equal(await failed.getAttribute('href'), `${goalUrl(primary, active.id)}/tasks/${projectId}/broken`)
    await page.getByRole('menuitem', { name: `Open question ${secondAsk.title}` }).click()
    await page.waitForURL((url) => url.hash === `#decision-${secondAsk.messageId}`)
    const reply = (ask) => page.locator(`[data-slot="goal-reply"][data-decision="${ask.messageId}"]`)
    await reply(secondAsk).getByRole('textbox', { name: 'Answer: Needs your answer' }).waitFor()
    await page.getByRole('button', { name: 'Previous question' }).click()
    await reply(firstAsk).getByRole('textbox', { name: 'Answer: Needs your answer' }).waitFor()

    await page.goto(origin + goalUrl(primary, failure.id))
    const failingLink = goalTop.getByRole('link', { name: 'Open failed task Investigate the dye check' })
    assert.equal(await failingLink.getAttribute('href'), `${goalUrl(primary, failure.id)}/tasks/${projectId}/failed-check`)
    await failingLink.click()
    await page.waitForURL((url) => url.pathname === `${goalUrl(primary, failure.id)}/tasks/${projectId}/failed-check`)
    await page.goto(origin + goalUrl(primary, approval.id))
    const approveLink = goalTop.getByRole('link', { name: 'Open approval Approve package' })
    assert.equal(await approveLink.getAttribute('href'), `${goalUrl(primary, approval.id)}#decision-${packAction.id}`)
    await approveLink.click()
    await page.locator(`[data-slot="goal-reply"][data-decision="${packAction.id}"]`).waitFor()

    await page.goto(origin + (phone ? '/w' : goalUrl(other, outOfScope.id)))
    if (phone) await page.getByRole('button', { name: 'Stone Studio', exact: true }).click()
    await checkQuiet(row(outOfScope.title), phone, false)
    await row(outOfScope.title).click()
    await page.getByRole('heading', { name: outOfScope.title }).waitFor()
    assert.equal(await goalTop.count(), 0)
    assert.deepEqual(reads.filter((path) => path.includes('runs-index')), [])
    assert.deepEqual(forwardedWrites, [])
    console.log(`${viewport.width}×${viewport.height}: ${phone ? 'touch hold' : 'hover and focus'}, quiet unread, scoped merge/failure/approval, exact goal question and pager`)
  } finally {
    await context.close()
  }
}

const browser = await chromium.launch({ headless: true, timeout: 15_000 })
try {
  await testLayout(browser, false)
  await testLayout(browser, true)
} finally {
  await browser.close()
}
