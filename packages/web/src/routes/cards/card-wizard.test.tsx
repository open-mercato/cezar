import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { FrameworkFile } from '@open-mercato/cezar-api-client'
import { setApiScope } from '@open-mercato/cezar-api-client'
import { createQueryClient } from '@/api/query-client'
import { cardAtGate, cardInConversation, cardRun, cardWentBack, HUMAN_ASK } from '@/lib/card-fixtures'
import type { CardRun } from '@/lib/cards'
import { CardWizard, eventsSince, stageStartedAt } from './card-wizard'

/** The card wizard's gate body (spec 2026-11-15-framework-board, mockup 2). */

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const NAMES = new Map([
  ['plan', 'Plan'],
  ['build', 'Build'],
  ['review', 'Review'],
])
const FRAMEWORK: FrameworkFile = {
  id: 'generic',
  name: 'Generic',
  stages: [
    { id: 'plan', name: 'Plan', artifacts: ['.ai/cezar/plans/*.md'], gate: { kind: 'approve' } },
    { id: 'build', name: 'Build' },
    { id: 'review', name: 'Review', review: true },
  ],
}

let posts: { url: string; body: unknown }[] = []
beforeEach(() => {
  posts = []
  setApiScope(null)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method && init.method !== 'GET') {
        posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined })
        if (url.includes('/messages')) return json({ ok: true, delivered: true })
        return json({ ok: true })
      }
      if (url.endsWith('/health')) return json({ capabilities: { localHandoff: true } })
      if (url.endsWith('/providers/status')) return json({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
      if (url.includes('/runs') || url.includes('/drafts')) return json([])
      return json({})
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function wizard(run: CardRun) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <CardWizard run={run} framework={FRAMEWORK} frameworkName="Generic" names={NAMES} thread={{ turns: [] }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('card wizard — gate', () => {
  it('approves a framework gate through the approve route after a confirm naming the change and the stage', async () => {
    wizard(cardAtGate('plan', { id: 'card-1', branch: 'cez/card1' }, ))
    const gate = document.querySelector('[data-slot="card-gate"]') as HTMLElement
    expect(within(gate).getByText('⏸ Approve Plan to start Build')).toBeTruthy()
    // A framework gate has no Request changes (that is the framework's own loop).
    expect(within(gate).queryByRole('button', { name: /Request changes/ })).toBeNull()

    fireEvent.click(within(gate).getByRole('button', { name: 'Approve & continue → Build' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('Approve Plan and start Build?')
    expect(dialog.textContent).toContain('cez/card1')
    expect(posts).toEqual([])

    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve & continue → Build' }))
    await waitFor(() => expect(posts).toEqual([{ url: '/api/v1/cards/card-1/approve', body: {} }]))
  })

  it('answers a gate.human through the ask-answer path, and sends Request changes with the comment', async () => {
    const run = cardAtGate('plan', { id: 'card-2', asks: [HUMAN_ASK] })
    wizard(run)
    const gate = document.querySelector('[data-slot="card-gate"]') as HTMLElement

    const request = within(gate).getByRole('button', { name: /Request changes → re-run Plan \(loop 1\/2\)/ }) as HTMLButtonElement
    expect(request.disabled).toBe(true) // the comment is required
    fireEvent.change(within(gate).getByLabelText('What should change'), { target: { value: 'Split the plan in two' } })
    fireEvent.click(request)
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]!.url).toBe('/api/v1/runs/card-2/messages')
    expect(posts[0]!.body).toMatchObject({ text: 'Approval: Request changes: Split the plan in two', askRequestId: 'q1' })

    fireEvent.click(within(gate).getByRole('button', { name: 'Approve & continue → Build' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve & continue → Build' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1]!.body).toMatchObject({ text: 'Approval: Approve', askRequestId: 'q1' })
  })

  it('offers Let the agent decide and Finish stage in a conversation stage, with the run’s thread', async () => {
    wizard(cardInConversation({ id: 'card-3' }))
    expect(document.querySelector('[data-slot="card-chat"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Finish stage → Build' }))
    await waitFor(() => expect(posts).toEqual([{ url: '/api/v1/cards/card-3/finish-stage', body: {} }]))
    fireEvent.click(screen.getByRole('button', { name: '🤖 Let the agent decide' }))
    await waitFor(() => expect(posts[1]).toEqual({ url: '/api/v1/cards/card-3', body: { autonomous: true } }))
  })

  it('never offers Finish stage without the engine’s conversation flag — a question park or an interactive tail', () => {
    const ask = { ...HUMAN_ASK, questions: [{ header: 'Scope', question: 'Which module?', options: [] }] }
    wizard(cardRun({ id: 'card-5', status: 'waiting', asks: [ask], graphState: { loops: {}, taken: [], cursor: 'plan-agent' } }, { stages: { plan: 'waiting', build: 'pending', review: 'pending' } }))
    expect(screen.queryByRole('button', { name: /Finish stage/ })).toBeNull()
    expect(screen.queryByText(/your turn/)).toBeNull()
  })

  it('hides Approve on a gate the framework confirms itself, and says why', () => {
    wizard(cardAtGate('plan', { id: 'card-6' }, { kind: 'framework', approve: null }))
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull()
    expect(screen.getByText(/confirmed by the framework’s own `done plan`/)).toBeTruthy()
  })

  it('shows a card re-queued mid-walk as waiting for a slot, with no way back to the Backlog', () => {
    wizard(cardRun({ id: 'card-7', status: 'queued', graphState: { loops: {}, taken: [], cursor: 'build-agent' } }, { stage: 'build', stages: { plan: 'done', build: 'running', review: 'pending' } }))
    expect(screen.getByText('Build — waiting for a slot')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back to Backlog' })).toBeNull()
  })

  it('names the blocker of a card parked at a full stage', () => {
    wizard(cardRun({ id: 'card-4', status: 'waiting' }, { blocked: { reason: 'wip', since: '2026-11-23T10:00:00.000Z' } }))
    expect(screen.getByText('⏸ Plan is full (WIP)')).toBeTruthy()
  })
})

describe('card wizard — stepper', () => {
  it('lays the stepper out as the framework’s stages plus Ship, the current one marked', () => {
    wizard(cardAtGate('build', { id: 'card-8' }))
    const steps = [...document.querySelectorAll('[data-slot="card-stepper"] [data-stage]')]
    expect(steps.map((s) => [s.getAttribute('data-stage'), s.getAttribute('data-state')])).toEqual([
      ['plan', 'done'],
      ['build', 'waiting'],
      ['review', 'pending'],
      ['ship', 'pending'],
    ])
    expect(steps[1]!.getAttribute('aria-current')).toBe('step')
  })
})

describe('card wizard — a question the restart closed', () => {
  const stages = { plan: 'failed', build: 'pending', review: 'pending' } as const
  it('shows the question, not a failure, with Re-run as a secondary action', () => {
    wizard(cardRun({ id: 'card-q', status: 'failed', runner: 'claude', awaitingAnswerSince: '2026-11-23T11:00:00.000Z' }, { stages: { ...stages } }))
    const body = document.querySelector('[data-slot="card-body"]') as HTMLElement
    expect(within(body).getByText('❓ Plan — a question for you')).toBeTruthy()
    expect(body.textContent).toContain('Claude Code asked — answer to continue (the session ended; sending reopens it).')
    expect(body.textContent).not.toContain('failed')
    expect(body.querySelector('[data-slot="card-chat"]')).toBeTruthy()
    expect(within(body).getByRole('button', { name: 'Re-run Plan' })).toBeTruthy()
    const dot = document.querySelector('[data-slot="card-stepper"] [data-stage="plan"]')!
    expect(dot.getAttribute('data-state')).toBe('waiting')
  })

  it('keeps a plain failure a failure', () => {
    wizard(cardRun({ id: 'card-f', status: 'failed' }, { stages: { ...stages } }))
    const body = document.querySelector('[data-slot="card-body"]') as HTMLElement
    expect(within(body).getByText('✕ Plan failed')).toBeTruthy()
    expect(document.querySelector('[data-slot="card-stepper"] [data-stage="plan"]')!.getAttribute('data-state')).toBe('failed')
  })
})

describe('card wizard — the chat is the current stage only', () => {
  it('starts at the stage\'s enter node, so a fresh stage does not show the previous stage\'s session', () => {
    const run = cardRun({ id: 'card-s', status: 'running' }, { stage: 'build' })
    run.steps = [
      { id: 'plan-enter', status: 'done', startedAt: '2026-11-27T13:00:00.000Z' },
      { id: 'build-enter', status: 'done', startedAt: '2026-11-30T08:34:30.887Z' },
    ] as CardRun['steps']
    const since = stageStartedAt(run)
    expect(since).toBe('2026-11-30T08:34:30.887Z')
    const events = [
      { seq: 1, ts: '2026-11-27T13:05:00.000Z', text: 'plan said' },
      { seq: 2 },
      { seq: 3, ts: '2026-11-30T08:35:00.000Z', text: 'build said' },
    ]
    expect(eventsSince(events, since).map((e) => e.seq)).toEqual([2, 3])
    expect(eventsSince(events, undefined)).toHaveLength(3)
  })
})

describe('card wizard — rounds (spec § Rounds)', () => {
  const ROUND_FRAMEWORK: FrameworkFile = {
    ...FRAMEWORK,
    stages: [
      { id: 'plan', name: 'Plan', artifacts: ['docs/plan.md'] },
      { id: 'build', name: 'Build' },
      { id: 'review', name: 'Review', artifacts: ['docs/review.md'], verdicts: ['go', 'no-go'], onVerdict: { 'no-go': 'plan' } },
    ],
  }
  const files: Record<string, string> = {
    'docs/plan.md': '# Plan\n\n## TLDR\n\nShip the parser first.\n\n## Steps\n\n1. x',
    'docs/review.md': '# Review\n\nNo-go.',
  }
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), 'http://x')
        const path = url.searchParams.get('path') ?? ''
        if (url.pathname.endsWith('/round-diff')) return json({ sha: 'abc1234', patch: '--- a/docs/plan.md\n+++ b/docs/plan.md\n@@ -1 +1 @@\n-old step\n+new step\n', added: 1, removed: 1 })
        if (url.pathname.endsWith('/files') && files[path] !== undefined) {
          return json({ type: 'file', path, size: files[path]!.length, binary: false, tooLarge: false, content: files[path] })
        }
        if (url.pathname.endsWith('/files')) return json({ error: 'missing' }, 409)
        if (url.pathname.endsWith('/health')) return json({ capabilities: { localHandoff: true } })
        return json({})
      }),
    )
  })
  function roundWizard(run: CardRun) {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <CardWizard run={run} framework={ROUND_FRAMEWORK} frameworkName="Generic" names={NAMES} thread={{ turns: [] }} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  const step = (id: string) => document.querySelector(`[data-slot="card-stepper"] [data-stage="${id}"]`) as HTMLElement

  it('the stepper shows the stages reached earlier as visited, the walked stretch dashed, and ↺ on the target', () => {
    roundWizard(cardWentBack({ id: 'card-r', worktreePath: '/wt' }))
    expect(step('build').getAttribute('data-state')).toBe('visited')
    expect(step('review').getAttribute('data-state')).toBe('visited')
    expect(step('build').textContent).toContain('round 2')
    expect(step('plan').textContent).toContain('round 2')
    expect(step('plan').querySelector('[data-slot="card-round-marker"]')).toBeTruthy()
    expect(document.querySelectorAll('[data-slot="card-stepper"] [data-walked]')).toHaveLength(2)
  })

  it('the banner says who sent it back and why, with the from stage files and summary', async () => {
    roundWizard(cardWentBack({ id: 'card-r', worktreePath: '/wt' }))
    const banner = document.querySelector('[data-slot="card-round-banner"]') as HTMLElement
    expect(banner.textContent).toContain('↺ Round 2 · Review said no-go → back to Plan')
    expect(banner.textContent).toContain('(loop 1/2)')
    expect(banner.textContent).toContain('a command that does not exist')
    expect(await within(banner).findByRole('button', { name: 'docs/review.md' })).toBeTruthy()
  })

  it('what changes this round: the TLDR, and the diff since the return on demand', async () => {
    roundWizard(cardWentBack({ id: 'card-r', worktreePath: '/wt' }))
    const doc = await waitFor(() => {
      const el = document.querySelector('[data-slot="card-round-doc"]') as HTMLElement | null
      expect(el?.textContent).toContain('Ship the parser first.')
      return el!
    })
    fireEvent.click(await within(doc).findByRole('button', { name: /Changes since round 1/ }))
    expect(doc.querySelector('[data-slot="card-round-patch"]')?.textContent).toContain('+new step')
    // The running stage also lists its own files above the chat.
    expect(document.querySelector('[data-slot="card-stage-files"]')).toBeTruthy()
  })

  it('a card that went back before returns were recorded still shows its round, without a diff', async () => {
    const run = cardRun(
      { id: 'card-old', worktreePath: '/wt', graphState: { loops: { 'review-no-go-loop': 1 }, taken: [] } },
      { stage: 'plan', history: [{ at: 't1', text: 'moved to build' }, { at: 't2', text: 'moved to review' }, { at: 't3', text: 'back to plan' }] },
    )
    roundWizard(run)
    expect(document.querySelector('[data-slot="card-round-banner"]')?.textContent).toContain('Round 2 · Review said no-go → back to Plan')
    expect(step('review').getAttribute('data-state')).toBe('visited')
    await waitFor(() => expect(document.querySelector('[data-slot="card-round-doc"]')?.textContent).toContain('Ship the parser first.'))
    expect(screen.queryByRole('button', { name: /Changes since round/ })).toBeNull()
  })

  it('the banner stays while the card walks back up to the stage it had reached', () => {
    roundWizard(cardWentBack({ id: 'card-r', worktreePath: '/wt' }, { stage: 'build', stages: { plan: 'done', build: 'running', review: 'pending' } }))
    expect(document.querySelector('[data-slot="card-round-banner"]')?.textContent).toContain('Round 2 · Review said no-go → back to Plan')
    expect(step('review').getAttribute('data-state')).toBe('visited')
  })

  it('a past stage shows what changed in its documents since the card went back to it', async () => {
    roundWizard(cardWentBack({ id: 'card-r', worktreePath: '/wt' }, { stage: 'build', stages: { plan: 'done', build: 'running', review: 'pending' } }))
    fireEvent.click(step('plan'))
    const body = document.querySelector('[data-slot="card-body"]') as HTMLElement
    const doc = await waitFor(() => {
      const el = body.querySelector('[data-slot="card-round-doc"]') as HTMLElement | null
      expect(el?.textContent).toContain('Ship the parser first.')
      return el!
    })
    expect(await within(doc).findByRole('button', { name: /Changes since round 1/ })).toBeTruthy()
  })

  it('a past stage no return went into shows its summary only', async () => {
    const run = cardRun({ id: 'card-p', worktreePath: '/wt' }, { stage: 'build', stages: { plan: 'done', build: 'running', review: 'pending' } })
    roundWizard(run)
    fireEvent.click(step('plan'))
    await waitFor(() => expect(document.querySelector('[data-slot="card-body"] [data-slot="card-round-doc"]')?.textContent).toContain('Ship the parser first.'))
    expect(screen.queryByRole('button', { name: /Changes since round/ })).toBeNull()
  })

  it('guard: a card that never went back shows no round', () => {
    roundWizard(cardRun({ id: 'card-n' }))
    expect(document.querySelector('[data-slot="card-round-banner"]')).toBeNull()
    expect(document.querySelectorAll('[data-slot="card-stepper"] [data-walked]')).toHaveLength(0)
    expect(step('build').getAttribute('data-state')).toBe('pending')
    expect(step('plan').textContent).not.toContain('round')
  })
})
