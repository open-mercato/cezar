import { test, type Browser } from '@e2e-dev/web'
import { expect, type App, type Screen } from 'e2e'
import type { GoalDetailResponse, GoalRoutineItem, GoalSummary, GoalTaskEntry, HealthResponse, ManagerMemoryEntry, ManagerMessage, ManagerSummary, ProjectsResponse, Routine } from '@open-mercato/cezar-contract'

const at = '2026-12-01T10:00:00.000Z'
const projectId = 'sample'
const managerId = 'workspace'
const goalId = 'review-requests'
const goalPath = `/ws/${managerId}/goals/${goalId}`
const managerApi = `/workspace/managers/${managerId}`
const goalApi = `${managerApi}/goals/${goalId}`
const sample = { id: projectId, name: 'Sample' }
const rome = { id: 'rome', name: 'Rome' }
const prUrl = 'https://github.com/example/sample/pull/42'
const reviewTitle = 'Review PR 42: Agent sign-in'
const manualTitle = 'Read the release notes'
const fallbackTaskTitle = 'Update the confirmation copy'
const plainTaskTitle = 'Check the setup guide'
const sharedRule: ManagerMemoryEntry = { key: 'example-rule', kind: 'preference', text: 'Use plain labels', updatedAt: at, source: 'user' }
const goalRule: ManagerMemoryEntry = { ...sharedRule, key: 'goal-rule', text: 'Group examples by topic' }
const memory = (entry: ManagerMemoryEntry) => ({ entries: [entry], limits: { entries: 40, bytes: 6144 }, usedBytes: 120 })
const routine = {
  id: 'job:check-docs', managerId, goalId, name: 'Check the documentation', enabled: true, pausedWithGoal: false,
  source: { kind: 'manager-job', managerId, jobId: 'check-docs' },
  trigger: { kind: 'interval', everyMinutes: 240, label: 'Every 4 hours' },
  target: { kind: 'ask-manager', prompt: 'Check the documentation' },
  reportMode: 'every', runs: [], week: { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0 },
} satisfies Routine
const manager = {
  id: managerId, name: 'Sample workspace', instructions: '', avatar: 0, projects: [projectId, rome.id],
  cronMinutes: 0, jobs: [], createdAt: at, updatedAt: at, status: 'idle',
  connectedProjectIds: [projectId, rome.id], unread: 0, important: 0, pendingActions: 0,
  pendingQuestions: 0, costUsd: 0, followedTasks: [],
} satisfies ManagerSummary
const health = {
  version: '0.0.0-fixture',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  repoRoot: '/tmp/sample',
  repo: null, checks: [], defaultRunner: 'codex', forge: null,
  projects: [sample, rome], bootProject: projectId,
  capabilities: {
    localHandoff: false, terminal: false, designMode: false, followups: false, phonePairing: false,
    singleProject: false, automations: true, managers: true, webhooks: false, dispatch: true,
    tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true,
  },
} satisfies HealthResponse
const projects = {
  projects: [sample, rome].map((project) => ({
    ...project, root: `/tmp/${project.id}`, addedAt: at, lastOpenedAt: at, source: 'local',
    status: 'ok', repoUrl: `https://github.com/example/${project.id}`,
  })),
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
type Phase = 'empty' | 'draft' | 'posting' | 'unconfirmed' | 'posted' | 'forge-unavailable' | 'forge-recovered'

const romePr = 'https://github.com/example/rome/pull/16'
const closedPr = 'https://github.com/example/rome/pull/19'
const openPr = 'https://github.com/example/rome/pull/20'
const endedAt = '2026-12-01T10:07:00.000Z'
const checklistItem = (number: number, url: string): GoalRoutineItem => ({
  id: `routine:rome/pr:${number}`, title: `Work on PR ${number}`,
  task: { projectId: 'rome', runId: `rome-${number}` }, subject: { kind: 'pr', number, url },
  state: 'unconfirmed',
})
const romeItems = [checklistItem(16, romePr), checklistItem(19, closedPr), checklistItem(20, openPr)]
const reconciledItems: GoalRoutineItem[] = [
  { ...romeItems[0]!, title: 'Handle agent sign-in', prOutcome: 'merged', state: 'done', doneAt: endedAt, resultUrl: romePr },
  { ...romeItems[1]!, title: 'Clarify the launch guide', prOutcome: 'closed', state: 'done', doneAt: endedAt, resultUrl: closedPr },
  { ...romeItems[2]!, title: 'Review PR 20: Preserve session redirects', prOutcome: 'ci-failing' },
]

function fixture(phase: Phase): GoalDetailResponse {
  if (phase === 'empty') return { goal: baseGoal, tasks: [], routines: [], checklistPriorities: [] }
  if (phase === 'forge-unavailable' || phase === 'forge-recovered') return {
    goal: {
      ...baseGoal, taskCount: 3, routineCount: 1,
      routineItems: phase === 'forge-recovered' ? reconciledItems : romeItems,
    },
    tasks: [], routines: [], checklistPriorities: [],
  }
  const { decision, ...item } = draft
  const phaseItems = {
    draft,
    posting: { ...item, state: 'working' },
    unconfirmed: { ...item, state: 'unconfirmed' },
    posted: { ...item, state: 'done', resultUrl: `${prUrl}#pullrequestreview-17` },
  } satisfies Record<Exclude<Phase, 'empty' | 'forge-unavailable' | 'forge-recovered'>, GoalRoutineItem>
  return {
    goal: {
      ...baseGoal, taskCount: 2, waitingTaskCount: phase === 'draft' ? 1 : 0,
      checklist: { mine: [{ id: 'manual-1', title: manualTitle, done: false }] },
      routineItems: [phaseItems[phase]],
    },
    tasks: [
      { ...historical, runId: draft.task.runId, title: reviewTitle, prNumber: 42, prUrl, lastActivityAt: '2026-12-01T11:00:00.000Z' },
      historical,
      ...(phase === 'posting' ? [{
        projectId, runId: 'confirmation-copy', title: fallbackTaskTitle, prNumber: 43,
        linkedAt: at, lastActivityAt: at, createdAt: at, workflow: 'quick-task',
        status: 'running' as const, taskState: 'in_progress' as const,
      }, {
        projectId, runId: 'setup-guide', title: plainTaskTitle,
        linkedAt: at, lastActivityAt: at, createdAt: at, workflow: 'quick-task',
        status: 'running' as const, taskState: 'in_progress' as const,
      }] : []),
    ],
    routines: [],
    checklistPriorities: [],
  }
}

async function setupGoal({ app, browser, screen }: { app: App; browser: Browser; screen: Screen }, initialPhase: Phase) {
  let phase = initialPhase
  let routineRuns = 0
  let checklistOrder: string[] | undefined
  let updatedSharedRule = sharedRule
  const memoryWrites: string[] = []
  let recover!: () => void
  const recovered = new Promise<void>((resolve) => { recover = resolve })
  const origin = new URL(app.baseUrl!).origin
  await browser.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request.url)
    if (url.origin !== origin) return route.abort()
    if (url.pathname === `/api/v1${managerApi}/jobs/check-docs/run` && route.request.method === 'POST') {
      routineRuns++
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, queued: false }) })
    }
    if (url.pathname === `/api/v1${goalApi}/checklist-order` && route.request.method === 'PATCH') {
      checklistOrder = JSON.parse(route.request.postData!).order
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ goal: { ...fixture(phase).goal, checklistOrder } }) })
    }
    if (route.request.method === 'PUT' && url.pathname.includes('/memory/')) {
      memoryWrites.push(url.pathname)
      if (url.pathname !== `/api/v1${managerApi}/memory/${sharedRule.key}`) return route.abort()
      updatedSharedRule = { ...sharedRule, text: JSON.parse(route.request.postData!).text }
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(memory(updatedSharedRule)) })
    }
    if (route.request.method !== 'GET') return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const detail = fixture(phase)
    const path = url.pathname.replace(/^\/api\/v1(?:\/p\/[^/]+)?/, '')
    if (route.request.headers.accept?.includes('text/event-stream')) {
      if (path === '/workspace/events' && phase === 'forge-unavailable') {
        await recovered
        return route.fulfill({
          contentType: 'text/event-stream',
          body: `retry: 60000\nevent: goal-change\ndata: ${JSON.stringify({ managerId })}\n\n`,
        })
      }
      return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 60000\n: fixture\n\n' })
    }
    const responses: Record<string, unknown> = {
      '/health': health,
      '/projects': projects,
      '/workflows': { workflows: [] },
      '/workspace/managers': { managers: [manager] },
      [managerApi]: manager,
      [`${managerApi}/goals`]: { goals: [detail.goal] },
      [goalApi]: { ...detail, goal: { ...detail.goal, checklistOrder } },
      [`${goalApi}/memory`]: memory(goalRule),
      [`${managerApi}/memory`]: memory(updatedSharedRule),
      [`${goalApi}/messages`]: { messages: phase === 'draft' ? [question] : [], hasMore: false },
      [`${managerApi}/messages`]: { messages: [], hasMore: false },
      [`${managerApi}/routines`]: { routines: [routine] },
      '/telemetry/consent': { enabled: false, asked: true, state: 'disabled', policyVersion: 1 },
      '/github/ref-status': { prs: {}, issues: {} },
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(responses[path] ?? {}) })
  })

  const openChecklist = async () => {
    await app.open(goalPath)
    const tasks = browser.locator('[data-slot="goal-panel-toggle"]')
    await expect(tasks).toBeVisible()
    if (await tasks.getAttribute('aria-pressed') === 'false' || await tasks.getAttribute('aria-expanded') === 'false') await tasks.tap()
    await expect(screen.getByRole('heading', /TODO Checklist/)).toBeVisible()
  }
  return {
    openChecklist,
    setPhase: (next: Phase) => { phase = next },
    get checklistOrder() { return checklistOrder },
    get routineRuns() { return routineRuns },
    memoryWrites,
    recover,
  }
}

test('recurring goals show the checklist, the prior task, and the verified review result', async ({ app, browser, screen }) => {
  const { openChecklist, setPhase, recover } = await setupGoal({ app, browser, screen }, 'empty')
  await openChecklist()
  await expect(screen.getByText('Nothing on the checklist yet.')).toBeVisible()

  setPhase('draft')
  await openChecklist()
  await expect(browser.locator('[data-slot="goal-checklist-count"]')).toHaveText('2 left')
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

  setPhase('unconfirmed')
  await openChecklist()
  await expect(row.getByRole('image', 'Open')).toBeVisible()
  await expect(phaseText).toHaveText('Outcome unconfirmed')
  await expect(screen.getByRole('button', /Done \(\d+\)/)).toHaveCount(0)

  setPhase('posted')
  await openChecklist()
  await screen.getByRole('button', /Done \(1\)/).tap()
  await expect(row.getByRole('image', 'Done')).toBeVisible()
  await expect(row.getByRole('checkbox')).toHaveCount(0)
  await expect(row.getByRole('link', 'View result')).toHaveAttribute('href', `${prUrl}#pullrequestreview-17`)
  await app.screenshot('routine-checklist-posted')

  setPhase('forge-unavailable')
  await openChecklist()
  const romeRow = browser.locator(`[data-slot="whats-left-item-${romeItems[0]!.id}"]`)
  await expect(romeRow.getByText('Outcome unconfirmed')).toBeVisible()
  await expect(screen.getByText('Outcome unconfirmed')).toHaveCount(3)
  await expect(screen.getByRole('button', /Done \(\d+\)/)).toHaveCount(0)
  await app.screenshot('routine-forge-unavailable')

  // Deliver the existing workspace invalidation while the same checklist remains visible.
  setPhase('forge-recovered')
  recover()
  await expect(screen.getByText('CI failing', { exact: true })).toBeVisible()
  await expect(screen.getByText('Outcome unconfirmed')).toHaveCount(0)
  await screen.getByRole('button', /Done \(2\)/).tap()
  await expect(romeRow.getByRole('image', 'Done')).toBeVisible()
  await expect(romeRow.getByText('Handle agent sign-in', { exact: true })).toBeVisible()
  await expect(romeRow.getByText(/^Merged · /)).toBeVisible()
  await expect(romeRow.getByRole('link', /Open the pull request/)).toBeVisible()
  const closedRow = browser.locator(`[data-slot="whats-left-item-${romeItems[1]!.id}"]`)
  await expect(closedRow.getByText('Clarify the launch guide', { exact: true })).toBeVisible()
  await expect(closedRow.getByText(/^Closed, not merged · /)).toBeVisible()
  await expect(screen.getByText(/Folded into/)).toHaveCount(0)
  await app.screenshot('routine-forge-recovered')
})

test('goal rail preserves title gestures, reorder controls, and native link context menus', async ({ app, browser, screen }) => {
  const fixture = await setupGoal({ app, browser, screen }, 'posting')
  await fixture.openChecklist()
  const phaseText = browser.locator(`[data-slot="whats-left-item-${draft.id}"] [data-slot="goal-routine-item-state"]`)
  const phone = await browser.evaluate(() => innerWidth < 768)
  const activitySlot = phone ? 'goal-checklist-working-indicator' : 'goal-checklist-order-handle'
  await expect(browser.locator(`[data-slot="whats-left-item-${draft.id}"] [data-slot="${activitySlot}"]`)).toBeVisible()
  expect(await browser.evaluate((selector) => {
    const icon = document.querySelector(selector)!
    return getComputedStyle(icon).animationName
  }, `[data-slot="whats-left-item-${draft.id}"] [data-slot="${activitySlot}"] svg`)).toBe('pulse')
  await expect(phaseText).toHaveText('Working')

  const manual = screen.getByRole('button', manualTitle, { exact: true })
  const handle = browser.locator('[data-slot="whats-left-item-manual-1"] [data-slot="goal-checklist-order-handle"]')
  if (phone) {
    // This viewport deliberately still has a mouse, like a narrow desktop window.
    await manual.press('ArrowDown')
    await manual.press('Shift+Enter')
    await manual.secondaryTap()
    await expect(handle).toHaveCount(0)
    if (await manual.getAttribute('aria-expanded') === 'true') await manual.press('Enter')

    const selector = '[data-slot="whats-left-item-manual-1"] [data-slot="checklist-item-expand"]'
    await browser.evaluate((selector) => document.querySelector(selector)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'touch' })), selector)
    await expect(handle).toBeVisible()
    await browser.evaluate((selector) => {
      const title = document.querySelector(selector)!
      title.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))
      title.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
      return null
    }, selector)
    await expect(manual).toHaveAttribute('aria-expanded', 'false')
    const actions = screen.getByRole('button', `Actions for ${manualTitle}`)
    await actions.press('Enter')
    await screen.getByRole('menuitem', 'Finish reordering').tap()
    await expect(handle).toHaveCount(0)
    await expect(actions).toBeFocused()
    await actions.press('Enter')
    await screen.getByRole('menuitem', 'Reorder checklist').tap()
    await expect(handle).toBeVisible()
  } else {
    const firstItem = browser.locator('[data-slot="whats-left-item-manual-1"]')
    await firstItem.hover()
    const { initialOrder, x, fromY, toY } = await browser.evaluate((routineId) => {
      const checklist = document.querySelector('[data-slot="whats-left-open"]')!
      const prefix = 'whats-left-item-'
      const initialOrder = Array.from(checklist.querySelectorAll(`[data-slot^="${prefix}"]`), (item) => item.getAttribute('data-slot')!.slice(prefix.length))
      const start = checklist.querySelector('[data-slot="whats-left-item-manual-1"] [data-slot="goal-checklist-order-handle"]')!.getBoundingClientRect()
      const end = checklist.querySelector(`[data-slot="${prefix}${routineId}"]`)!.getBoundingClientRect()
      return { initialOrder, x: start.x + start.width / 2, fromY: start.y + start.height / 2, toY: end.y + end.height / 2 }
    }, draft.id)
    await browser.mouse.move(x, fromY)
    await browser.mouse.down()
    await browser.mouse.move(x, fromY + 8)
    await browser.mouse.move(x, toY)
    await expect(browser.locator('[id^="DndLiveRegion"]')).toContainText(`was moved over droppable area ${draft.id}`)
    await browser.mouse.up()
    const reordered = [...initialOrder]
    reordered.splice(reordered.indexOf('manual-1'), 1)
    reordered.splice(initialOrder.indexOf(draft.id), 0, 'manual-1')
    await expect.poll(() => fixture.checklistOrder).toEqual(reordered)
    await handle.press('ArrowUp')
    await expect.poll(() => fixture.checklistOrder).toEqual(initialOrder)
  }

  const fallbackPr = `https://github.com/example/${projectId}/pull/43`
  const railPr = browser.locator('[data-slot="pr-group-43"]')
  const activeMenu = browser.locator('[data-slot="row-menu"][data-state="open"]')
  await expect(railPr.getByRole('link', new RegExp(`Open the pull request for ${fallbackTaskTitle}`))).toHaveAttribute('href', fallbackPr)
  expect(await browser.evaluate(({ taskTitle, routineTitle }) => {
    window.open = (url) => {
      document.documentElement.dataset.openedLink = String(url)
      return null
    }
    const links = Array.from(document.querySelectorAll('[data-slot="pr-group-43"] a, [data-slot="goal-panel-routine"] a'))
    const subjectLinks = [
      links.find((link) => link.textContent === taskTitle),
      links.find((link) => link.getAttribute('aria-label')?.startsWith(`Open the pull request for ${taskTitle}`)),
      links.find((link) => link.textContent === routineTitle),
    ]
    return subjectLinks.map((link) => link?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })) ?? false)
  }, { taskTitle: fallbackTaskTitle, routineTitle: routine.name })).toEqual([true, true, true])
  await expect(activeMenu).toHaveCount(0)
  if (!phone) {
    const ordinaryBodies = [
      railPr.getByText(/^In progress ·/),
      browser.locator('[data-slot="goal-panel-other"]').getByText(/^In progress ·/),
      browser.locator('[data-slot="goal-panel-routine"]').getByText(/^Every 4 hours/),
    ]
    for (const [index, title] of [fallbackTaskTitle, plainTaskTitle, routine.name].entries()) {
      await ordinaryBodies[index]!.secondaryTap()
      await expect(activeMenu).toContainText(title)
      await browser.keyboard.press('Escape')
      await expect(activeMenu).toHaveCount(0)
    }
    await screen.getByRole('button', `More for “${fallbackTaskTitle}”`).press('Shift+F10')
    await expect(activeMenu.getByRole('menuitem', 'Open task')).toBeVisible()
    await browser.keyboard.press('Escape')
  }

  const openRowMenu = async (title: string) => {
    const trigger = screen.getByRole('button', `More for “${title}”`)
    if (phone) await trigger.tap()
    else {
      await trigger.focus()
      await browser.keyboard.press('Enter')
    }
  }
  await openRowMenu(fallbackTaskTitle)
  await activeMenu.getByRole('menuitem', 'Open pull request #43').tap()
  await expect.poll(() => browser.evaluate(() => document.documentElement.dataset.openedLink ?? null)).toBe(fallbackPr)
  await openRowMenu(routine.name)
  await activeMenu.getByRole('menuitem', 'Run now').tap()
  await expect.poll(() => fixture.routineRuns).toBe(1)

  await browser.locator('[data-slot="goal-panel-routine"]').getByText(/^Every 4 hours/).tap()
  await expect(browser).toHaveURL(`/ws/${managerId}/routines?routine=${encodeURIComponent(routine.id)}`)
})

test('goal memory links to the shared editor and retains legacy and section links', async ({ app, browser, screen }) => {
  const { memoryWrites } = await setupGoal({ app, browser, screen }, 'empty')
  const settings = `${goalPath}/settings`
  const workspaceSettings = `/ws/${managerId}/settings`
  const sharedEditor = `${workspaceSettings}?memory=edit#memory`
  await app.open(`${settings}#memory-section`)
  await expect(browser.locator('section#memory')).toHaveAttribute('data-highlighted', 'true')
  await screen.getByRole('link', 'Open goal memory').tap()
  await expect(browser).toHaveURL(`${settings}?memory=edit`)
  await expect(screen.getByRole('dialog', 'Goal memory')).toBeVisible()

  await app.open(`${settings}#memory`)
  const goalMemory = screen.getByRole('dialog', 'Goal memory')
  await expect(goalMemory.getByText(sharedRule.text)).toBeVisible()
  await expect(goalMemory.getByRole('button', `Edit ${sharedRule.key}`)).toHaveCount(0)
  await expect(goalMemory.getByRole('button', `Edit ${goalRule.key}`)).toBeVisible()
  await goalMemory.getByRole('link', 'Manage shared memory').tap()
  await expect(browser).toHaveURL(sharedEditor)
  const sharedMemory = screen.getByRole('dialog', 'Memory', { exact: true })
  await expect(sharedMemory.getByRole('combobox', 'Memory scope')).toHaveValue('')
  await sharedMemory.getByRole('button', `Edit ${sharedRule.key}`).tap()
  await sharedMemory.getByRole('textbox', 'What to remember').fill('Use clear labels')
  await sharedMemory.getByRole('button', 'Save').tap()
  await expect(sharedMemory.getByText('Use clear labels')).toBeVisible()
  expect(memoryWrites).toEqual([`/api/v1${managerApi}/memory/${sharedRule.key}`])
  await sharedMemory.getByRole('button', 'Close').tap()
  await expect(browser).toHaveURL(`${settings}#memory`)
  await expect(goalMemory.getByText('Use clear labels')).toBeVisible()

  await goalMemory.getByRole('link', 'Manage shared memory').tap()
  await browser.back()
  await expect(goalMemory).toBeVisible()
  await app.open(sharedEditor)
  await sharedMemory.getByRole('button', 'Close').tap()
  await expect(browser).toHaveURL(`${workspaceSettings}#memory`)
  await expect(screen.getByRole('link', 'Open shared memory')).toBeFocused()
})
