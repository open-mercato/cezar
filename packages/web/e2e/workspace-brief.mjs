// Run against a standalone loopback Vite server. All API traffic is fulfilled by this fixture.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const origin = new URL(process.env.CEZ_BRIEF_ORIGIN).origin
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)

const workspaceId = 'paper-studio'
const projectId = 'paper'
const managerPath = `/workspace/managers/${workspaceId}`
const workspacePath = `/ws/${workspaceId}`
const at = new Date().toISOString()
const workspace = {
  id: workspaceId, name: 'Paper Studio', avatar: 0, instructions: '', projects: [projectId],
  connectedProjectIds: [projectId], cronMinutes: 0, jobs: [], createdAt: at, updatedAt: at,
  status: 'idle', unread: 2, important: 0, pendingQuestions: 0, pendingActions: 0, costUsd: 0, followedTasks: [],
}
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
  ['/workspace/managers', { managers: [workspace] }],
  [`${managerPath}/routines`, { routines: [], enabledCount: 0, needsAttention: 0 }],
  [`${managerPath}/messages`, { messages: [], hasMore: false }],
])

const cases = [
  { width: 1440, height: 900, phone: false },
  { width: 390, height: 844, phone: true },
]
const browser = await chromium.launch({ headless: true })
try {
  for (const { width, height, phone } of cases) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone, serviceWorkers: 'block' })
    try {
      const writes = []
      const goals = [paper, finished]
      await context.addInitScript(() => localStorage.setItem('cez-view', 'new'))
      await context.routeWebSocket('**/*', (socket) => socket.close())
      await context.route('**/*', async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== origin) return route.abort()
        if (!url.pathname.startsWith('/api/')) return route.continue()
        const path = url.pathname.slice('/api/v1'.length)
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
      await page.goto(origin + workspacePath)
      if (phone) await page.getByRole('button', { name: 'Say something' }).click()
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
        assert.equal((await brief.textContent()).trim(), '1 question waiting · open')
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
        await page.getByRole('link', { name: /^Done/ }).waitFor()
        await page.getByRole('link', { name: /^Routines/ }).waitFor()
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
      console.log(`${width}x${height}: composer ${dimensions.width}×${dimensions.height}; ${phone ? 'focused in a sheet' : 'centered with waiting card'}; Undo, Change, goal routing and new goal passed`)
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
