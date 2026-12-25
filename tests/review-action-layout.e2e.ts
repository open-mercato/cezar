import { test } from '@e2e-dev/web'
import type { GoalDetailResponse, GoalReviewReceiptInput, HealthResponse, ManagerMessage, ManagerSummary, ProjectsResponse } from '@open-mercato/cezar-contract'
import { expect } from 'e2e'

import { reviewPeopleFixture } from '../packages/web/src/routes/new-view/goal/review-people.fixture'

const at = '2026-12-01T10:00:00.000Z'
const prUrl = 'https://github.com/example/widgets/pull/42'
const project = { id: 'sample', name: 'Sample' }
const manager = {
  id: 'workspace', name: 'Sample workspace', instructions: '', avatar: 0, projects: [project.id],
  cronMinutes: 0, jobs: [], createdAt: at, updatedAt: at, status: 'idle',
  connectedProjectIds: [project.id], unread: 0, important: 0, pendingActions: 0,
  pendingQuestions: 1, costUsd: 0, followedTasks: [],
} satisfies ManagerSummary
const health = {
  version: '0.0.0-fixture', runtimeId: '00000000-0000-4000-8000-000000000001', repoRoot: '/tmp/sample',
  repo: null, checks: [], defaultRunner: 'codex', forge: null, projects: [project], bootProject: project.id,
  capabilities: {
    localHandoff: false, terminal: false, designMode: false, followups: false, phonePairing: false,
    singleProject: false, automations: false, managers: true, webhooks: false, dispatch: false,
    tokenMetrics: false, tokenUsageMetrics: false, costMetrics: false,
  },
} satisfies HealthResponse
const projects = {
  projects: [{ ...project, root: '/tmp/sample', addedAt: at, lastOpenedAt: at, source: 'local', status: 'ok' }],
  bootProject: project.id, projectsDir: '/tmp',
} satisfies ProjectsResponse
const detail = {
  goal: {
    id: 'review-layout', managerId: manager.id, title: 'Review requests', kind: 'ongoing', status: 'active',
    taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at, taskCount: 0, activeTaskCount: 0,
    waitingTaskCount: 0, routineCount: 0, memoryCount: 0, effectiveMergeProposals: 'card',
  },
  tasks: [], routines: [], checklistPriorities: [],
} satisfies GoalDetailResponse
const decision = {
  id: 'review-actions', seq: 1, at, kind: 'assistant', turn: 'chat', streaming: false, text: '', commands: [],
  ask: {
    about: [{ pr: 42 }],
    questions: [{ header: 'Publish', question: 'Publish the review drafts?\n---\nPosts to the sample pull request.', options: [{ label: 'Post selected' }] }],
    preview: {
      kind: 'review',
      prUrl,
      report: `${project.id}/widget-review`,
      recommendation: { state: 'request-changes', reason: 'Four findings need attention.' },
      body: 'Please fix these issues before we merge.',
      items: [
        { id: 'redirect', file: 'src/auth/session-redirect.ts', line: 42, body: 'Keep the callback URL after signing in.' },
        { id: 'expired', file: 'src/auth/session-cache.ts', line: 76, body: 'Clear the cached session when it expires.' },
        { id: 'loading', file: 'src/settings/account-access.ts', line: 85, body: 'Keep the loading state visible until access is confirmed.' },
        { id: 'test', file: 'src/auth/session-redirect.test.ts', line: 95, body: 'Cover the redirect when sign-in finishes in another tab.' },
      ],
    },
  },
} satisfies ManagerMessage

test('review actions fit the goal decision card', async ({ app, browser, screen }) => {
  const managerApi = `/workspace/managers/${manager.id}`
  const goalApi = `${managerApi}/goals/${detail.goal.id}`
  const origin = new URL(app.baseUrl!).origin
  const second = { ...decision, id: 'review-second', seq: 2, at: '2026-12-01T10:01:00.000Z',
    ask: { about: [{ pr: 43 }], questions: [{ header: 'Guide', question: 'Approve the widget guide?', options: [{ label: 'Post selected' }] }],
      preview: { kind: 'review', prUrl: 'https://github.com/example/widgets/pull/43', recommendation: { state: 'approve', reason: 'The examples are clear.' }, items: [] } } } satisfies ManagerMessage
  let first: ManagerMessage = decision
  let releasePeople!: () => void
  const peopleReady = new Promise<void>((resolve) => { releasePeople = resolve })
  const responses: Record<string, unknown> = {
    '/health': health,
    '/projects': projects,
    '/workflows': { workflows: [] },
    '/workspace/managers': { managers: [manager] },
    [managerApi]: manager,
    [`${managerApi}/goals`]: { goals: [detail.goal] },
    [goalApi]: detail,
    [`${managerApi}/messages`]: { messages: [], hasMore: false },
    '/telemetry/consent': { enabled: false, asked: true, state: 'disabled', policyVersion: 1 },
  }
  await browser.route(/^https?:\/\//, async (route) => {
    const url = new URL(route.request.url)
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const path = url.pathname.replace(/^\/api\/v1(?:\/p\/[^/]+)?/, '')
    if (path === `${goalApi}/review-receipts/${decision.id}` && route.request.method === 'POST') {
      const input = JSON.parse(route.request.postData ?? '{}') as GoalReviewReceiptInput
      if (input.operation === 'submit') {
        first = { ...decision, askAnswer: input.answer, reviewPublishReceipt: {
          status: 'posted', action: 'request-changes', prNumber: 42, commentCount: 4, includesBody: true,
          startedAt: at, attemptId: '00000000-0000-4000-8000-000000000042',
          reviewUrl: 'https://github.com/example/widgets/pull/42#pullrequestreview-1',
        } }
      } else if (input.operation === 'next' && first.kind === 'assistant') first = { ...first, reviewPublishAdvanced: true }
      else return route.abort()
      return route.fulfill({ json: { message: first } })
    }
    if (route.request.method !== 'GET') return route.abort()
    if (route.request.headers.accept?.includes('text/event-stream')) {
      return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 60000\n: fixture\n\n' })
    }
    if (path === '/github/prs/42/merge-state') {
      await peopleReady
      return route.fulfill({ json: reviewPeopleFixture(42, prUrl) })
    }
    if (path === `${goalApi}/messages`) return route.fulfill({ json: { messages: [first, second], hasMore: false } })
    return route.fulfill({ json: responses[path] ?? {} })
  })

  const details = screen.getByRole('region', 'Decision details')
  const draftTop = () => browser.evaluate(async () => {
    await document.fonts.ready
    return document.querySelector('[data-slot="goal-reply-content"]')!.getBoundingClientRect().top
  })
  let draftTopWhileLoading: number
  try {
    await app.open(`/ws/${manager.id}/goals/${detail.goal.id}#decision-${decision.id}`)
    await expect(details.getByRole('checkbox', 'Post')).toHaveCount(4)
    draftTopWhileLoading = await draftTop()
  } finally {
    releasePeople()
  }
  const people = screen.getByRole('button', 'People and labels: by the-widget-workshop-contributor, 1 asks for changes, 16 labels')
  await expect(people).toBeVisible()
  expect(await draftTop()).toBe(draftTopWhileLoading)
  await people.click()
  await expect(screen.getByRole('dialog')).toBeVisible()
  const peopleLayout = await browser.evaluate(() => {
    const list = document.querySelector('[data-slot="merge-card-people-list"]')!
    const row = document.querySelector('[data-slot="goal-review-people"]')!
    return {
      reviewers: list.querySelectorAll('[data-slot="merge-card-reviewer"]').length,
      labels: list.querySelectorAll('[data-slot="merge-card-label"]').length,
      overflow: [row, list].map((element) => element.scrollWidth - element.clientWidth),
    }
  })
  expect(peopleLayout).toEqual({ reviewers: 7, labels: 16, overflow: [0, 0] })
  await browser.keyboard.press('Escape')
  await expect(screen.getByRole('dialog')).toBeHidden()
  await expect(screen.getByRole('button', 'Request changes with summary and 4 comments')).toBeVisible()
  const phone = await browser.evaluate(() => window.innerWidth < 768)
  if (phone) {
    await screen.getByRole('button', 'More actions').click()
    await expect(screen.getByRole('button', 'Discard review (post nothing)')).toBeVisible()
    await browser.keyboard.press('Escape')
    await expect(screen.getByRole('dialog')).toBeHidden()
  }

  const layout = await browser.evaluate(async () => {
    await document.fonts.ready
    const card = document.querySelector<HTMLElement>('[data-slot="goal-reply"]')!
    const pane = card.querySelector<HTMLElement>('[data-slot="goal-reply-content"]')!
    const ask = pane.querySelector<HTMLElement>('[data-slot="ask-card"]')!
    const actions = card.querySelector<HTMLElement>('[data-slot="goal-review-actions"]')!
    const primary = actions.querySelector<HTMLButtonElement>('[data-slot="ask-post-selected"]')!
    const discard = actions.querySelector<HTMLButtonElement>('[data-slot="ask-dont-post"]')
    const row = actions.querySelector<HTMLElement>('[data-slot="ask-publish-buttons"]')!
    const postBeforeScroll = primary.getBoundingClientRect().top
    pane.scrollTo(0, pane.scrollHeight)
    const bounds = (element: HTMLElement) => {
      const { left, right, top, bottom } = element.getBoundingClientRect()
      return { left, right, top, bottom }
    }
    const labelBounds = (button: HTMLButtonElement) => {
      const range = document.createRange()
      range.selectNodeContents(button)
      const { left, right, top, bottom } = range.getBoundingClientRect()
      return { left, right, top, bottom }
    }
    return {
      viewport: window.innerWidth,
      overflow: [card, pane, ask, row].map((element) => element.scrollWidth - element.clientWidth),
      primary: bounds(primary), primaryLabel: labelBounds(primary),
      discard: discard && { ...bounds(discard), label: labelBounds(discard), text: discard.textContent },
      targets: [...actions.querySelectorAll<HTMLElement>('button'), ...pane.querySelectorAll<HTMLElement>('summary, button')].map((target) => target.getBoundingClientRect().height),
      details: Boolean(pane.querySelector('[data-slot="ask-details"] summary')),
      actions: bounds(actions),
      cardHeight: card.getBoundingClientRect().height,
      postBeforeScroll,
    }
  })

  await app.screenshot(`review-actions-${layout.viewport}`)
  const queueCounter = screen.getByRole('button', 'All 2 waiting cards')
  await queueCounter.click()
  let reviewQueue = screen.getByRole('group', 'Reviews')
  await reviewQueue.getByRole('button', '#43 Approve the widget guide? Needs your answer').click()
  await expect(screen.getByRole('button', 'Approve, no comments')).toBeVisible()
  await expect(queueCounter).toBeFocused()
  await queueCounter.click()
  reviewQueue = screen.getByRole('group', 'Reviews')
  await reviewQueue.getByRole('button', /^#42 Publish the review drafts\?/).click()
  const postReview = screen.getByRole('button', 'Request changes with summary and 4 comments')
  await expect(postReview).toBeVisible()
  await expect(queueCounter).toBeFocused()
  expect(layout.primary.top).toBe(layout.postBeforeScroll)
  expect(layout.details).toBe(true)
  expect(Math.min(...layout.targets)).toBeGreaterThanOrEqual(phone ? 44 : 32)
  for (const [button, label] of [[layout.primary, layout.primaryLabel] as const, ...(layout.discard ? [[layout.discard, layout.discard.label] as const] : [])]) {
    expect(button.left).toBeGreaterThanOrEqual(layout.actions.left)
    expect(button.right).toBeLessThanOrEqual(layout.actions.right)
    expect(button.top).toBeGreaterThanOrEqual(layout.actions.top)
    expect(button.bottom).toBeLessThanOrEqual(layout.actions.bottom)
    expect(label.left).toBeGreaterThanOrEqual(button.left)
    expect(label.right).toBeLessThanOrEqual(button.right)
    expect(label.top).toBeGreaterThanOrEqual(button.top)
    expect(label.bottom).toBeLessThanOrEqual(button.bottom)
  }
  // A phone keeps the post button alone beside ⋯; a wide box shows Discard next to it.
  expect(layout.discard === null).toBe(phone)
  if (layout.discard) {
    expect(layout.discard.text).toBe('Discard')
    expect((layout.discard.top + layout.discard.bottom) / 2).toBe((layout.primary.top + layout.primary.bottom) / 2)
    expect(layout.discard.left).toBeGreaterThan(layout.primary.right)
  }
  await expect(postReview).toBeEnabled()
  await postReview.click()
  await expect(screen.getByRole('button', 'Next →', { exact: true })).toBeVisible()
  const postedHeight = await browser.evaluate(() => document.querySelector('[data-slot="goal-reply"]')!.getBoundingClientRect().height)
  expect(postedHeight).toBe(layout.cardHeight)
  await screen.getByRole('button', 'Next →', { exact: true }).click()
  await expect(screen.getByRole('button', 'Approve, no comments')).toBeVisible()
  expect(await browser.evaluate(() => document.querySelector('[data-slot="goal-reply"]')!.getBoundingClientRect().height)).toBe(postedHeight)
  expect(layout.overflow).toEqual([0, 0, 0, 0])
})
