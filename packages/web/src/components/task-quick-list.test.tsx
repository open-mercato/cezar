import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { HealthResponse, RunRecord } from '@open-mercato/cezar-api-client'
import { ListViewProvider } from '@/components/list-view'
import { RepoBaseContext, TaskQuickList, TaskQuickListContainer } from '@/components/task-quick-list'
import { markScheduledTasks, resetScheduledTasksGate } from '@/lib/scheduled-tasks-gate'

/** A sign-in park: the wait that still needs the user (a turn-end park is off, `isOffPark`). */
const SIGN_IN = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'main', at: '2026-07-14T05:00:00.000Z' }


const NOW = Date.parse('2026-07-14T12:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const HEALTH: HealthResponse = {
  version: '0.0.0-test',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  repoRoot: '/home/u/cezar',
  repo: null,
  checks: [],
  defaultRunner: 'claude',
  forge: null,
  capabilities: {
    localHandoff: true,
    terminal: false,
    designMode: false,
    followups: true,
    phonePairing: false,
    singleProject: false,
    automations: false, webhooks: false,
    dispatch: false,
    tokenMetrics: true,
    tokenUsageMetrics: true,
    costMetrics: true,
  },
  projects: [{ id: 'boot', name: 'cezar' }],
  bootProject: 'boot',
}

let seq = 0

function run(over: Partial<RunRecord> = {}): RunRecord {
  seq += 1
  return {
    id: `r${seq}`,
    title: `Task ${seq}`,
    workflow: 'default',
    task: `task ${seq}`,
    status: 'done',
    createdAt: ago(60_000),
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

function renderList(props: Partial<Parameters<typeof TaskQuickList>[0]> = {}, route = '/') {
  const onViewChange = props.onViewChange ?? vi.fn()
  const utils = render(
    <MemoryRouter initialEntries={[route]}>
      <TaskQuickList runs={[]} view="active" now={NOW} {...props} onViewChange={onViewChange} />
    </MemoryRouter>
  )
  return { ...utils, onViewChange }
}

const bucket = (label: string): HTMLElement => {
  const node = document.querySelector(`[data-bucket="${label}"]`)
  if (!node) throw new Error(`no "${label}" bucket rendered`)
  return node as HTMLElement
}

const row = (id: string) => document.querySelector(`[data-run-id="${id}"]`)
const dotOf = (id: string) => document.querySelector(`[data-run-id="${id}"] [data-slot="task-state-dot"]`)

/** The rendered text of each row under one bucket header, in order. */
/** What an element PAINTS — screen-reader-only text (the unread marker) is not painted. */
const paintedText = (el: Element | null | undefined): string | undefined => {
  if (!el) return undefined
  const painted = el.cloneNode(true) as Element
  painted.querySelectorAll('.sr-only').forEach((hidden) => hidden.remove())
  return painted.textContent ?? ''
}

const rowsIn = (label: string): string[] =>
  [...bucket(label).querySelectorAll('[data-slot="task-row"], [data-slot="group-tile"]')].map((el) =>
    (paintedText(el) ?? '').trim()
  )

afterEach(cleanup)

describe('TaskQuickList', () => {
  it('renders the buckets in the mockup order with their runs', () => {
    renderList({
      runs: [
        run({ id: 'a', title: 'Structured changes endpoint', status: 'review' }),
        run({ id: 'b', title: 'Normalize agent-event protocol', status: 'running' }),
        run({ id: 'c', title: 'README parallel-agents tagline', status: 'done' }),
      ],
    })

    const headers = [...document.querySelectorAll('[data-slot="quick-list-bucket"] h2')].map((h) => h.textContent)
    expect(headers).toEqual(['Needs you', 'Working', 'Recent'])
    expect(rowsIn('Needs you')).toEqual(['Structured changes endpoint1m'])
    expect(rowsIn('Working')).toEqual(['Normalize agent-event protocol1m'])
    expect(rowsIn('Recent')).toEqual(['README parallel-agents tagline1m'])
  })

  it('shows a queued worktree wait and a running check step heavy-run wait under the row title (spec 2026-12-04-machine-resource-caps)', () => {
    const queued = run({ status: 'queued', queueWaitReason: { kind: 'worktree-slot', limit: 6 } })
    const checking = run({ status: 'running', queueWaitReason: { kind: 'heavy-slot', limit: 2 } })
    renderList({ runs: [queued, checking] })
    expect(row(queued.id)?.textContent).toContain('Waiting for a worktree slot: 6 active on this computer')
    expect(row(checking.id)?.textContent).toContain('Waiting for a heavy-run slot: 2 at a time on this computer')
  })

  it('links every row to its task', () => {
    renderList({ runs: [run({ id: 'abc123', title: 'Bump zod to v4' })] })
    expect(screen.getByRole('link', { name: /Bump zod to v4/ }).getAttribute('href')).toBe('/tasks/abc123')
  })

  it('names a row by its auto-summary once one exists — the title, the tooltip and the PR chip agree', () => {
    renderList({
      runs: [
        run({
          id: 'sum',
          title: 'fix the login bug plz',
          titleSummary: 'Catch AuthError in the login handler',
          status: 'review',
          pullRequestUrl: 'https://github.com/o/r/pull/9',
        }),
        run({ id: 'raw', title: 'fix the search crash' }),
      ],
    })

    const link = row('sum')?.querySelector('[data-slot="task-row-link"]') as HTMLElement
    expect(link.textContent).toContain('Catch AuthError in the login handler')
    expect(link.getAttribute('title')).toBe('Catch AuthError in the login handler')
    expect(row('sum')?.textContent).not.toContain('fix the login bug plz')
    expect(
      within(row('sum') as HTMLElement).getByRole('link', {
        name: 'Open the pull request for Catch AuthError in the login handler',
      })
    ).not.toBeNull()
    // No summary yet (or a pre-R2 record) → the raw title, honestly.
    expect(within(row('raw') as HTMLElement).getByRole('link', { name: /fix the search crash/ })).not.toBeNull()
  })

  it('shows the diff pair when a turn recorded one, and nothing when none exists', () => {
    renderList({
      runs: [
        run({ id: 'diffed', title: 'Has a diff', status: 'review', diffStat: { adds: 42, dels: 7, files: 3 } }),
        run({ id: 'plain', title: 'No diff yet', status: 'review' }),
      ],
    })

    const pair = row('diffed')?.querySelector('[data-slot="diff-stat"]')
    expect(pair?.textContent).toBe('+42 −7')
    // Two colored halves through the design tokens — green adds, red dels, like the mockup.
    expect(pair?.querySelector('.text-success')?.textContent).toBe('+42')
    expect(pair?.querySelector('.text-danger')?.textContent).toBe('−7')
    // A sidebar row has no ± column to hold an em dash open for — absence is just absence.
    expect(row('plain')?.querySelector('[data-slot="diff-stat"]')).toBeNull()
    expect(row('plain')?.textContent).not.toContain('—')
  })

  it('flags a repointed-worktree diff so the sidebar number explains itself (#751)', () => {
    renderList({
      runs: [
        run({ id: 'review', title: 'Review PR 694', status: 'review', diffStat: { adds: 1, dels: 0, files: 1, repointed: true } }),
        run({ id: 'own', title: 'Own work', status: 'review', diffStat: { adds: 42, dels: 7, files: 3 } }),
      ],
    })

    const narrowed = row('review')?.querySelector('[data-slot="diff-stat"]')
    expect(narrowed?.textContent).toBe('+1 −0')
    expect(narrowed?.getAttribute('data-repointed')).toBe('true')
    expect(narrowed?.getAttribute('title')).toContain('as this task found it')
    // A task working on its own branch is untouched by the annotation.
    expect(row('own')?.querySelector('[data-slot="diff-stat"]')?.getAttribute('data-repointed')).toBeNull()
  })

  it('marks the row for the open task active, from the route', () => {
    const runs = [run({ id: 'open', title: 'Open one' }), run({ id: 'other', title: 'Other one' })]
    renderList({ runs, currentRunId: 'open' }, '/tasks/open')

    const active = document.querySelectorAll('[data-slot="task-row"] a[aria-current="page"]')
    expect(active).toHaveLength(1)
    expect(active[0]?.getAttribute('href')).toBe('/tasks/open')
    expect(row('open')?.getAttribute('data-active')).toBe('true')
    expect(row('other')?.getAttribute('data-active')).toBeNull()
  })

  describe('status dots', () => {
    it('paints one dot per row, from the canonical task state', () => {
      renderList({
        runs: [
          run({ id: 'w', status: 'waiting', parked: SIGN_IN }),
          run({ id: 'v', status: 'review' }),
          run({ id: 'r', status: 'running' }),
          run({ id: 'd', status: 'done' }),
          run({ id: 'f', status: 'failed' }),
        ],
      })
      expect(dotOf('w')?.getAttribute('data-task-state')).toBe('waiting_on_you')
      expect(dotOf('v')?.getAttribute('data-task-state')).toBe('waiting_on_you')
      expect(dotOf('r')?.getAttribute('data-task-state')).toBe('in_progress')
      expect(dotOf('d')?.getAttribute('data-task-state')).toBe('done')
      expect(dotOf('f')?.getAttribute('data-task-state')).toBe('failed')

      // Exactly one dot per row — the design system's "a single 7px dot per row" rule.
      expect(document.querySelectorAll('[data-run-id="w"] [data-slot="task-state-dot"]')).toHaveLength(1)
      expect(dotOf('w')?.getAttribute('aria-label')).toBe('Waiting on you')
    })

    it('pulses the transitioning rows only', () => {
      renderList({ runs: [run({ id: 'r', status: 'running' }), run({ id: 'd', status: 'done' })] })
      expect(dotOf('r')?.className).toContain('animate-pulse')
      expect(dotOf('d')?.className).not.toContain('animate-pulse')
    })

    it('opens the task from the dot too, for a row whose chips leave the title no room', () => {
      renderList({
        runs: [run({ id: 'chips', title: 'Many PRs', status: 'review', pullRequestUrl: 'https://github.com/o/r/pull/7' })],
      })
      const dotLink = dotOf('chips')?.closest('a') as HTMLElement
      expect(dotLink.getAttribute('href')).toBe('/tasks/chips')
      // A pointer-only duplicate of the row link: out of the tab order and the accessibility tree.
      expect(dotLink.getAttribute('tabindex')).toBe('-1')
      expect(dotLink.getAttribute('aria-hidden')).toBe('true')
      expect(screen.getAllByRole('link', { name: /Many PRs/ }).map((a) => a.getAttribute('href'))).toEqual([
        'https://github.com/o/r/pull/7',
        '/tasks/chips',
      ])
      // The row link still announces the status the hidden dot paints.
      const rowLink = row('chips')?.querySelector('a[title="Many PRs"]') as HTMLElement
      expect(rowLink.getAttribute('aria-describedby')).toBe(dotOf('chips')?.id)
    })
  })

  describe('the PR chip', () => {
    it('appears only when the run has a pullRequestUrl, and opens it', () => {
      renderList({
        runs: [
          run({ id: 'with', title: 'Has a PR', status: 'review', pullRequestUrl: 'https://github.com/o/r/pull/7' }),
          run({ id: 'without', title: 'No PR', status: 'review' }),
        ],
      })

      const chip = within(row('with') as HTMLElement).getByRole('link', {
        name: 'Open the pull request for Has a PR',
      })
      expect(chip.getAttribute('href')).toBe('https://github.com/o/r/pull/7')
      expect(chip.getAttribute('target')).toBe('_blank')
      expect(chip.getAttribute('rel')).toBe('noopener noreferrer')

      expect(document.querySelector('[data-run-id="without"] [data-slot="pr-chip"]')).toBeNull()
    })

    it('also appears for a referenced PR — the task worked ON it (#407)', () => {
      renderList({
        runs: [
          run({
            id: 'ref',
            title: 'Review task',
            status: 'review',
            referencedPullRequestUrl: 'https://github.com/o/r/pull/4170',
          }),
        ],
      })
      const chip = within(row('ref') as HTMLElement).getByRole('link', {
        name: 'Open the pull request for Review task',
      })
      expect(chip.getAttribute('href')).toBe('https://github.com/o/r/pull/4170')
    })

    it('is a sibling of the row link, not nested inside it', () => {
      // Two independent targets: the row opens the task, the chip opens the PR. An anchor inside
      // an anchor is invalid HTML, and only one of them would ever fire.
      renderList({ runs: [run({ id: 'x', pullRequestUrl: 'https://github.com/o/r/pull/7' })] })
      const chip = document.querySelector('[data-slot="pr-chip"]') as HTMLElement
      expect(chip.closest('a[href^="/tasks/"]')).toBeNull()
      expect(chip.parentElement?.getAttribute('data-slot')).toBe('task-row')
    })

    it('leads the row and takes the age slot, spelling the number rather than the word "PR" (#788)', () => {
      renderList({
        runs: [run({ id: 'x', title: 'Has a PR', status: 'review', pullRequestUrl: 'https://github.com/o/r/pull/7' })],
      })
      // Chip first, then the name: the number is the row's leading identifier, and the age it
      // displaces was the weaker of the two signals.
      expect(rowsIn('Needs you')).toEqual(['#7Has a PR'])
    })

    it('carries the issue when no PR exists yet — the number the title prefix was about', () => {
      renderList({
        runs: [
          run({
            id: 'iss',
            title: '788: implementing readable task names',
            status: 'running',
            referencedIssueUrl: 'https://github.com/o/r/issues/788',
          }),
        ],
      })
      const chip = within(row('iss') as HTMLElement).getByRole('link', {
        name: 'Open the issue for 788: implementing readable task names',
      })
      expect(chip.getAttribute('href')).toBe('https://github.com/o/r/issues/788')
      // `#788`, not `Issue #788`: in this column the word costs six glyphs the name needs.
      expect(chip.textContent).toBe('#788')
    })

    it('still paints a number it cannot link — an inert chip beats losing the reference', () => {
      // A record that knows its PR number but has no URL (or a non-http one, #431). The title's
      // prefix is dropped in favour of the chip, so the chip has to exist or the number is gone.
      renderList({ runs: [run({ id: 'noturl', title: '402: no url for this one', prNumber: 402 })] })
      const chip = document.querySelector('[data-run-id="noturl"] [data-slot="pr-chip"]') as HTMLElement
      expect(chip.tagName).toBe('SPAN')
      expect(chip.textContent).toBe('#402')
    })
  })

  describe('the title vs. its metadata (#788, option C)', () => {
    it('drops the NNN: prefix the chip is already showing, and keeps the full title on hover', () => {
      renderList({
        runs: [
          run({
            id: 'dedup',
            title: '775: implementing comment threads',
            status: 'review',
            pullRequestUrl: 'https://github.com/o/r/pull/775',
          }),
        ],
      })

      const title = document.querySelector('[data-run-id="dedup"] [data-slot="task-row-title"]')
      expect(title?.textContent).toBe('implementing comment threads')
      // Nothing is lost: the number is a chip, and the stored title is still the row's tooltip.
      expect(document.querySelector('[data-run-id="dedup"] [data-slot="pr-chip"]')?.textContent).toBe('#775')
      expect(
        document.querySelector('[data-run-id="dedup"] [data-slot="task-row-link"]')?.getAttribute('title')
      ).toBe('775: implementing comment threads')
    })

    it('keeps the prefix when it is a DIFFERENT number from the chip — two facts, not one', () => {
      // Opened on issue #788, shipped as PR #790. Stripping `788: ` here would delete the only
      // place the issue number appears.
      renderList({
        runs: [
          run({
            id: 'two',
            title: '788: implementing readable task names',
            status: 'review',
            pullRequestUrl: 'https://github.com/o/r/pull/790',
            referencedIssueUrl: 'https://github.com/o/r/issues/788',
          }),
        ],
      })
      expect(document.querySelector('[data-run-id="two"] [data-slot="task-row-title"]')?.textContent).toBe(
        '788: implementing readable task names'
      )
      expect(document.querySelector('[data-run-id="two"] [data-slot="pr-chip"]')?.textContent).toBe('#790')
    })

    it('keeps a leading number that is not a reference at all', () => {
      renderList({ runs: [run({ id: 'year', title: '2026: the year in review' })] })
      expect(document.querySelector('[data-run-id="year"] [data-slot="task-row-title"]')?.textContent).toBe(
        '2026: the year in review'
      )
    })

    it('gives the title a floor and makes the diff pair the element that drops', () => {
      // The worst case from the issue: a title competing with a 5-digit diff pair and a PR chip
      // at once (the unread dot it once also competed with is retired). The title must still be the growing element with a floor,
      // and the diff pair must be the one carrying the container query that drops it.
      renderList({
        runs: [
          run({
            id: 'worst',
            title: '775: implementing comment threads across the whole thread view',
            status: 'done',
            finishedAt: ago(60_000),
            diffStat: { adds: 59_514, dels: 12_160, files: 208 },
            pullRequestUrl: 'https://github.com/o/r/pull/775',
          }),
        ],
      })

      const rowEl = row('worst') as HTMLElement
      const title = rowEl.querySelector('[data-slot="task-row-title"]') as HTMLElement
      expect(title.className).toContain('min-w-[7rem]')
      expect(title.className).toContain('flex-1')
      expect(title.textContent).toBe('implementing comment threads across the whole thread view')

      const diff = rowEl.querySelector('[data-slot="diff-stat"]') as HTMLElement
      // Hidden by default at the 264px column, back once the column is dragged past 23rem —
      // the width at which the pair fits without costing the name any of its default budget.
      expect(diff.className).toContain('hidden')
      expect(diff.className).toContain('@min-[23rem]/sidebar:inline')
      // Dropped from view, never from reach — the exact numbers stay in its tooltip.
      expect(diff.getAttribute('title')).toBe('+59514 −12160 across 208 files')

      // Everything the row paints, in reading order: reference, name, diff. No age — the
      // reference took that slot. Unread is the title's weight, so it paints no text either.
      expect(rowsIn('Recent')).toEqual(['#775implementing comment threads across the whole thread view+59514 −12160'])
    })

    it('gives the collapsed variant tile the same floor', () => {
      renderList({
        runs: [
          run({ id: 'ga', title: 'Add skills autocomplete (A)', groupId: 'g', variant: 'A' }),
          run({ id: 'gb', title: 'Add skills autocomplete (B)', groupId: 'g', variant: 'B' }),
        ],
      })
      const tileTitle = document.querySelector('[data-slot="group-tile"] span') as HTMLElement
      expect(tileTitle.className).toContain('min-w-[7rem]')
    })
  })

  describe('ages and queue positions', () => {
    it('shows a compact age, from finishedAt once the run is over', () => {
      renderList({
        runs: [
          run({
            id: 'old',
            title: 'Old',
            status: 'done',
            createdAt: ago(9 * 3_600_000),
            finishedAt: ago(2 * 3_600_000),
          }),
          run({ id: 'new', title: 'New', status: 'running', createdAt: ago(4 * 60_000) }),
        ],
      })
      expect(paintedText(row('old'))).toBe('Old2h')
      expect(paintedText(row('new'))).toBe('New4m')
    })

    it('shows the queue position instead of an age for queued runs', () => {
      renderList({
        runs: [
          run({ id: 'q1', title: 'First', status: 'queued', createdAt: ago(120_000) }),
          run({ id: 'q2', title: 'Second', status: 'queued', createdAt: ago(60_000) }),
        ],
      })
      expect(row('q1')?.textContent).toBe('First#1')
      expect(row('q2')?.textContent).toBe('Second#2')
    })

    it('keeps the queue position even when the row has a reference chip', () => {
      // The chip takes the AGE's slot, never the queue position's: `#1` is where the engine will
      // pick this run up, it is carried nowhere else in the row, and an issue-driven queued run —
      // an issue reference, no PR yet — is exactly the shape that would have silently lost it.
      renderList({
        runs: [
          run({
            id: 'qref',
            title: '788: queued on an issue',
            status: 'queued',
            createdAt: ago(120_000),
            referencedIssueUrl: 'https://github.com/o/r/issues/788',
          }),
        ],
      })
      expect(row('qref')?.textContent).toBe('#788queued on an issue#1')
    })

    it('still drops the age for a referenced row that is not queued', () => {
      renderList({
        runs: [
          run({
            id: 'aged',
            title: 'Finished with a PR',
            status: 'done',
            finishedAt: ago(2 * 3_600_000),
            pullRequestUrl: 'https://github.com/o/r/pull/9',
          }),
        ],
      })
      expect(paintedText(row('aged'))).toBe('#9Finished with a PR')
    })
  })

  describe('variant groups', () => {
    const variants = () => [
      run({
        id: 'va',
        groupId: 'g1',
        variant: 'A',
        title: 'Add skills autocomplete (A)',
        status: 'running',
        runner: 'claude',
        tokensUsed: 96_249,
        inputTokens: 92_000,
        outputTokens: 4_249,
        costUsd: 0.31,
      }),
      run({
        id: 'vb',
        groupId: 'g1',
        variant: 'B',
        title: 'Add skills autocomplete (B)',
        status: 'running',
        runner: 'codex',
        tokensUsed: 41_800,
        inputTokens: 40_000,
        outputTokens: 1_800,
        costUsd: 0.12,
      }),
    ]

    it('collapses into one tile with the shared title and an ×N count', () => {
      renderList({ runs: variants() })

      const tile = screen.getByRole('button', { expanded: false })
      expect(tile.textContent).toBe('Add skills autocomplete×2')
      // Collapsed: the members are not rows of their own.
      expect(row('va')).toBeNull()
      expect(row('vb')).toBeNull()
    })

    it('expands and collapses on click, showing a lettered row per variant', () => {
      renderList({ runs: variants() })

      fireEvent.click(screen.getByRole('button', { expanded: false }))
      expect(screen.getByRole('button', { expanded: true })).not.toBeNull()

      // The letter chip, its own dot, and what actually differs between the variants.
      expect(row('va')?.textContent).toBe('Aclaude · IN 92.0k · OUT 4.2k · $0.31')
      expect(row('vb')?.textContent).toBe('Bcodex · IN 40.0k · OUT 1.8k · $0.12')
      expect(dotOf('va')?.getAttribute('data-task-state')).toBe('in_progress')
      // Each variant is still its own deep link.
      expect(row('vb')?.querySelector('a')?.getAttribute('href')).toBe('/tasks/vb')

      fireEvent.click(screen.getByRole('button', { expanded: true }))
      expect(row('va')).toBeNull()
    })

    it('offers a ⚖ compare link beside the tile, pointing at /compare/:groupId', () => {
      renderList({ runs: variants() })

      // A sibling of the toggle button, never its child — a link inside a button is invalid.
      const link = screen.getByRole('link', { name: 'Compare the variants of Add skills autocomplete' })
      expect(link.getAttribute('href')).toBe('/compare/g1')
      expect(link.closest('button')).toBeNull()
    })

    it('omits unknown token directions while preserving independently visible cost', () => {
      renderList({
        runs: variants().map((v, i) =>
          i === 0 ? { ...v, inputTokens: undefined, outputTokens: undefined } : v,
        ),
      })
      fireEvent.click(screen.getByRole('button', { expanded: false }))
      expect(row('va')?.textContent).toBe('Aclaude · $0.31')
    })

    it('gates variant token directions and cost independently', () => {
      renderList({ runs: variants(), showTokens: false, showCost: true })
      fireEvent.click(screen.getByRole('button', { expanded: false }))
      expect(row('va')?.textContent).toBe('Aclaude · $0.31')
      expect(row('vb')?.textContent).toBe('Bcodex · $0.12')
    })
  })

  describe('the pin (#935)', () => {
    it('renders pinned runs under a Pinned header at the top, once', () => {
      renderList({
        runs: [
          run({ id: 'waiting', title: 'Wants you', status: 'waiting', parked: SIGN_IN }),
          run({ id: 'kept', title: 'The one I live in', status: 'done', pinned: true }),
        ],
        onTogglePin: vi.fn(),
      })
      const headers = [...document.querySelectorAll('[data-slot="quick-list-bucket"] h2')].map((h) => h.textContent)
      expect(headers).toEqual(['Pinned', 'Needs you'])
      expect(rowsIn('Pinned')).toHaveLength(1)
      expect(bucket('Pinned').querySelector('[data-run-id="kept"]')).not.toBeNull()
      expect(bucket('Needs you').querySelector('[data-run-id="kept"]')).toBeNull()
    })

    it('offers Pin on an ordinary row and Unpin on a pinned one, reporting the state asked for', () => {
      const onTogglePin = vi.fn()
      renderList({
        runs: [run({ id: 'plain', status: 'done' }), run({ id: 'kept', status: 'done', pinned: true })],
        onTogglePin,
      })

      fireEvent.click(within(row('plain') as HTMLElement).getByRole('button', { name: 'Pin task' }))
      expect(onTogglePin.mock.calls[0]?.[1]).toBe(true)

      fireEvent.click(within(row('kept') as HTMLElement).getByRole('button', { name: 'Unpin task' }))
      expect(onTogglePin.mock.calls[1]?.[1]).toBe(false)
      expect(onTogglePin.mock.calls[1]?.[0]).toMatchObject({ id: 'kept' })
    })

    it('stays reachable on a device that cannot hover — the drawer has no pointer', () => {
      // The bug this pins: the control was revealed by `group-hover` and focus alone, so on a
      // phone (where this same list IS the drawer) there was no way to reach it at all. The
      // honest axis is the pointer, not the viewport — the drawer keeps the sidebar's fixed
      // 264px, so a `md:` rule would have been wrong in both directions.
      renderList({ runs: [run({ id: 'plain', status: 'done' })], onTogglePin: vi.fn() })
      const actions = document.querySelector('[data-slot="task-row-actions"]') as HTMLElement
      expect(actions.className).toContain('no-hover:opacity-100')
      // …and big enough for a thumb there, where 20px is not a target.
      expect(document.querySelector('[data-slot="pin-toggle"]')?.className).toContain('no-hover:size-7')
      // The quiet default survives for pointer devices: still zero-width until hovered.
      expect(actions.className.split(' ')).toContain('w-0')
      expect(actions.className).toContain('group-hover/task-row:w-auto')
    })

    it('keeps the age and queue position on a device that cannot hover, where the actions never leave', () => {
      renderList({
        runs: [run({ id: 'q', status: 'queued' }), run({ id: 'fin', status: 'done' })],
        onTogglePin: vi.fn(),
        onToggleArchive: vi.fn(),
      })
      for (const id of ['q', 'fin']) {
        const age = row(id)?.querySelector('[data-slot="task-row-age"]') as HTMLElement
        expect(age.closest('[data-slot="task-row-meta-droppable"]')).toBeNull()
        let el: HTMLElement | null = age
        while (el && el !== row(id)) {
          expect(el.className).not.toContain('no-hover:hidden')
          el = el.parentElement
        }
      }
      expect(row('q')?.querySelector('[data-slot="task-row-age"]')?.textContent).toBe('#1')
    })

    it('paints no pin control at all when no container wired one', () => {
      renderList({ runs: [run({ id: 'plain', status: 'done' })] })
      expect(document.querySelector('[data-slot="pin-toggle"]')).toBeNull()
    })

    it('paints none in the archived view either — `groupRuns` never reads the pin there', () => {
      renderList({
        view: 'archived',
        runs: [run({ id: 'gone', status: 'done', archived: true })],
        onTogglePin: vi.fn(),
      })
      expect(document.querySelector('[data-slot="pin-toggle"]')).toBeNull()
    })

    it('keeps the status dot on a pinned row — Pinned says where it is, not how it is', () => {
      renderList({ runs: [run({ id: 'kept', status: 'waiting', parked: SIGN_IN, pinned: true })], onTogglePin: vi.fn() })
      expect(dotOf('kept')?.getAttribute('data-task-state')).toBe('waiting_on_you')
    })
  })

  describe('the archive action', () => {
    it('archives a finished row and restores an archived one, reporting the state asked for', () => {
      const onToggleArchive = vi.fn()
      renderList({ runs: [run({ id: 'fin', status: 'done' })], onToggleArchive })
      fireEvent.click(within(row('fin') as HTMLElement).getByRole('button', { name: 'Archive task' }))
      expect(onToggleArchive.mock.calls[0]?.[0]).toMatchObject({ id: 'fin' })
      expect(onToggleArchive.mock.calls[0]?.[1]).toBe(true)
    })

    it('offers restore in the archived view, where the pin is withheld', () => {
      const onToggleArchive = vi.fn()
      renderList({
        view: 'archived',
        runs: [run({ id: 'gone', status: 'done', archived: true })],
        onTogglePin: vi.fn(),
        onToggleArchive,
      })
      expect(document.querySelector('[data-slot="pin-toggle"]')).toBeNull()
      fireEvent.click(within(row('gone') as HTMLElement).getByRole('button', { name: 'Unarchive task' }))
      expect(onToggleArchive.mock.calls[0]?.[1]).toBe(false)
    })

    it('is offered on a running task with its live status in the label', () => {
      const onToggleArchive = vi.fn()
      renderList({ runs: [run({ id: 'live', status: 'running' })], onTogglePin: vi.fn(), onToggleArchive })
      const button = within(row('live') as HTMLElement).getByRole('button', { name: 'Archive task (running)' })
      fireEvent.click(button)
      expect(onToggleArchive.mock.calls[0]?.[1]).toBe(true)
      expect(row('live')?.querySelector('[data-slot="pin-toggle"]')).not.toBeNull()
    })

    it('sits beside the pin, and the title gives up its floor while they show', () => {
      renderList({ runs: [run({ id: 'fin', status: 'done' })], onTogglePin: vi.fn(), onToggleArchive: vi.fn() })
      const actions = row('fin')?.querySelector('[data-slot="task-row-actions"]') as HTMLElement
      expect([...actions.children].map((el) => el.getAttribute('data-slot'))).toEqual(['pin-toggle', 'archive-toggle'])
      expect(row('fin')?.querySelector('[data-slot="task-row-title"]')?.className).toContain('group-hover/task-row:min-w-0')
    })

    it('keeps the metadata unconditionally on a row with no actions', () => {
      renderList({ runs: [run({ id: 'live', status: 'running' })] })
      expect(row('live')?.querySelector('[data-slot="task-row-actions"]')).toBeNull()
      expect(row('live')?.querySelector('[data-slot="task-row-meta"]')?.className).toBe('contents')
    })
  })

  describe('the Active/Archived tabs', () => {
    const runs = () => [
      run({ id: 'a', status: 'running' }),
      run({ id: 'b', status: 'waiting', parked: SIGN_IN }),
      run({ id: 'c', status: 'done', archived: true }),
    ]

    it('shows counts and which view is on', () => {
      renderList({ runs: runs(), view: 'active' })
      const active = screen.getByRole('button', { name: /Active/ })
      const archived = screen.getByRole('button', { name: /Archived/ })
      expect(active.textContent).toBe('Active2')
      expect(archived.textContent).toBe('Archived1')
      expect(active.getAttribute('aria-pressed')).toBe('true')
      expect(archived.getAttribute('aria-pressed')).toBe('false')
    })

    it('reports the view the user picked', () => {
      const { onViewChange } = renderList({ runs: runs(), view: 'active' })
      fireEvent.click(screen.getByRole('button', { name: /Archived/ }))
      expect(onViewChange).toHaveBeenCalledWith('archived')
    })

    it('renders no count for an empty bucket', () => {
      renderList({ runs: [run({ status: 'running' })] })
      // "Archived 0" is noise — an empty bucket says so by being empty.
      expect(screen.getByRole('button', { name: /Archived/ }).textContent).toBe('Archived')
    })

    it('flags waiting runs on the Active tab only while you are looking elsewhere', () => {
      const { unmount } = renderList({ runs: runs(), view: 'archived' })
      expect(document.querySelector('[data-slot="waiting-dot"]')?.getAttribute('data-tone')).toBe('pending')
      unmount()

      // On the Active view the rows themselves say it — the tab dot would be noise.
      renderList({ runs: runs(), view: 'active' })
      expect(document.querySelector('[data-slot="waiting-dot"]')).toBeNull()
    })

    it('shows the archived view when asked', () => {
      renderList({ runs: runs(), view: 'archived' })
      expect(rowsIn('Archived')).toHaveLength(1)
      expect(row('a')).toBeNull()
      expect(row('c')).not.toBeNull()
    })
  })

  describe('empty states', () => {
    it('says there are no tasks, without inventing any', () => {
      renderList({ runs: [], view: 'active' })
      expect(screen.getByText('No tasks yet — describe one.')).not.toBeNull()
      expect(document.querySelectorAll('[data-slot="task-row"]')).toHaveLength(0)
    })

    it('says the archive is empty', () => {
      renderList({ runs: [run({ status: 'done' })], view: 'archived' })
      expect(screen.getByText('Nothing archived yet.')).not.toBeNull()
    })
  })
})

describe('TaskQuickListContainer', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    cleanup()
    fetchMock.mockReset()
    vi.unstubAllGlobals()
  })

  function renderContainer(runs: RunRecord[], route = '/') {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const path = String(input)
      const body = path === '/api/v1/health' ? HEALTH : runs
      return new Response(JSON.stringify(body), { status: 200 })
    })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[route]}>
          <ListViewProvider>{children}</ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
    return render(<TaskQuickListContainer />, { wrapper })
  }

  it('renders nothing until /api/v1/runs answers — no invented rows, no premature empty state', () => {
    fetchMock.mockImplementation(() => new Promise(() => {}))
    renderContainer([])
    expect(screen.queryByText('No tasks yet — describe one.')).toBeNull()
    expect(document.querySelector('[data-slot="quick-list"]')).toBeNull()
  })

  it('renders the live run list', async () => {
    renderContainer([run({ id: 'live', title: 'A real run', status: 'running' })])
    expect(await screen.findByText('A real run')).not.toBeNull()
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain('/api/v1/runs')
  })

  it('reads a URL-scoped project list without a provider above it', async () => {
    renderContainer([run({ id: 'scoped', title: 'Scoped run', status: 'running' })], '/p/other/')
    expect(await screen.findByText('Scoped run')).not.toBeNull()
    const paths = fetchMock.mock.calls.map((call) => String(call[0]))
    expect(paths).toContain('/api/v1/p/other/runs')
    expect(paths).not.toContain('/api/v1/runs')
  })

  it('lights the row for the task open at /tasks/:id, including its child routes', async () => {
    renderContainer([run({ id: 'open', title: 'Open one' })], '/tasks/open/changes')
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="task-row"] a[aria-current="page"]')?.getAttribute('href')
      ).toBe('/tasks/open')
    )
  })

  it('pins a row through POST /pin, in the active project scope (#935)', async () => {
    const sent: Array<{ path: string; body: unknown }> = []
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input)
      if (init.method === 'POST') {
        sent.push({ path, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
        return new Response('{}', { status: 200 })
      }
      return new Response(JSON.stringify([run({ id: 'live', title: 'A real run', status: 'running' })]), {
        status: 200,
      })
    })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/']}>
          <ListViewProvider>{children}</ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
    render(<TaskQuickListContainer />, { wrapper })

    fireEvent.click(await screen.findByRole('button', { name: 'Pin task' }))
    await waitFor(() =>
      expect(sent).toEqual([{ path: '/api/v1/runs/live/pin', body: { pinned: true, surface: 'sidebar' } }]),
    )
  })

  it('drives the shared Active/Archived view', async () => {
    renderContainer([run({ id: 'a', status: 'running' }), run({ id: 'b', status: 'done', archived: true })])

    fireEvent.click(await screen.findByRole('button', { name: /Archived/ }))

    await waitFor(() => expect(row('b')).not.toBeNull())
    expect(row('a')).toBeNull()
  })
})

/**
 * Task dispatch in the sidebar (spec `.ai/specs/2026-09-10-dispatch.md`): a dispatched child sits
 * under the task that ordered it, indented, rather than as a second top-level row. Nesting is per
 * BUCKET — a child asking for you in `Needs you` while its parent is still `Working` stays where
 * someone is looking for it.
 */
describe('dispatched subtasks in the quick-list', () => {
  const idsIn = (label: string) =>
    [...bucket(label).querySelectorAll('[data-slot="task-row"]')].map((el) =>
      el.getAttribute('data-run-id'),
    )

  it('nests a child under its parent, indented, in the parent’s own position', () => {
    renderList({
      runs: [
        run({ id: 'newer', status: 'done', createdAt: ago(1_000) }),
        run({ id: 'parent', status: 'done', createdAt: ago(50_000) }),
        run({
          id: 'child',
          status: 'done',
          createdAt: ago(10_000),
          dispatch: { rootRunId: 'parent', parentRunId: 'parent' },
        }),
      ],
    })
    expect(idsIn('Recent')).toEqual(['newer', 'parent', 'child'])
    expect(row('child')?.getAttribute('data-depth')).toBe('1')
    expect(row('parent')?.getAttribute('data-depth')).toBe('0')
    expect(row('parent')?.querySelector('[data-slot="subtask-count"]')?.textContent).toBe('1')
  })

  // Buckets are the unit the sidebar renders: a child that needs you must not be filed under a
  // parent sitting in a bucket nobody is watching.
  it('keeps a child in its own bucket when the parent is in another one', () => {
    renderList({
      runs: [
        run({ id: 'p', status: 'running' }),
        run({ id: 'c', status: 'waiting', parked: SIGN_IN, dispatch: { rootRunId: 'p', parentRunId: 'p' } }),
      ],
    })
    expect(idsIn('Working')).toEqual(['p'])
    expect(idsIn('Needs you')).toEqual(['c'])
    expect(row('c')?.getAttribute('data-depth')).toBe('0')
  })

  it('shows a child whose parent is not in the list at all as a top-level row', () => {
    renderList({ runs: [run({ id: 'orphan', dispatch: { rootRunId: 'gone', parentRunId: 'gone' } })] })
    expect(idsIn('Recent')).toEqual(['orphan'])
    expect(row('orphan')?.getAttribute('data-depth')).toBe('0')
  })

  // The kind chip tells a dispatched row from a typed one at a glance, and it is the one piece
  // of metadata the sidebar keeps at every width (it only yields to the hover pin). Never on the root.
  it('labels a child with its kind, an absent kind as implement, and a root with nothing', () => {
    renderList({
      runs: [
        run({ id: 'p', status: 'done' }),
        run({ id: 'rev', status: 'done', dispatch: { rootRunId: 'p', parentRunId: 'p', kind: 'review' } }),
        run({ id: 'imp', status: 'done', dispatch: { rootRunId: 'p', parentRunId: 'p' } }),
      ],
    })
    const kindOf = (id: string) => row(id)?.querySelector('[data-slot="dispatch-kind"]')?.textContent ?? null
    expect(kindOf('rev')).toBe('review')
    expect(kindOf('imp')).toBe('implement')
    expect(kindOf('p')).toBeNull()
  })

  // A nested row at the 264px minimum had no room for indent + title floor + kind + age, and the
  // hover actions pushed the row past the column. The metadata (kind included) yields its slot to
  // the actions while they show, and a child's age is droppable metadata below 19rem.
  it('swaps the metadata for the actions on hover and drops a child age in a narrow column', () => {
    renderList({
      runs: [
        run({ id: 'p', status: 'done' }),
        run({ id: 'rev', status: 'done', dispatch: { rootRunId: 'p', parentRunId: 'p', kind: 'review' } }),
      ],
      onTogglePin: vi.fn(),
    })
    const meta = row('rev')?.querySelector('[data-slot="task-row-meta"]') as HTMLElement
    expect(meta.querySelector('[data-slot="dispatch-kind"]')).not.toBeNull()
    expect(meta.className).toContain('group-hover/task-row:hidden')
    expect(meta.className).toContain('group-focus-within/task-row:hidden')
    // Without hover the actions never leave, so only the droppable part yields there.
    const droppable = meta.querySelector('[data-slot="task-row-meta-droppable"]') as HTMLElement
    expect(droppable.querySelector('[data-slot="dispatch-kind"]')).not.toBeNull()
    expect(droppable.className).toContain('no-hover:hidden')

    const childAge = row('rev')?.querySelector('[data-slot="task-row-age"]') as HTMLElement
    expect(childAge.className).toContain('hidden')
    expect(childAge.className).toContain('@min-[19rem]/sidebar:inline')
    // A root row keeps its age at every width.
    const rootAge = row('p')?.querySelector('[data-slot="task-row-age"]') as HTMLElement
    expect(rootAge.className).not.toContain('hidden')
  })

  // Violet is the status dot's colour for running / needs review, so a trailing violet dot that
  // meant "unread" read as the same signal. Unread is the title's weight, plus a word for AT.
  it('marks an unread row by weight and a screen-reader word, with no trailing dot', () => {
    renderList({ runs: [run({ id: 'u', status: 'done', finishedAt: '2026-07-14T09:00:00Z' })] })
    const rowEl = row('u') as HTMLElement
    const marker = rowEl.querySelector('[data-slot="unread-marker"]') as HTMLElement
    expect(marker.className).toContain('sr-only')
    expect(marker.closest('a')).not.toBeNull()
    expect(rowEl.querySelector('[data-slot="task-row-title"]')?.className).toContain('font-semibold')
    // Only the leading status dot remains.
    expect(rowEl.querySelectorAll('[data-slot="task-state-dot"]')).toHaveLength(1)
  })

  // A child filed in another bucket than its parent is a TOP-LEVEL row: no indent to pay for and
  // no parent above it to date it, so it keeps its age at every width.
  it('keeps the age on a dispatched row that is not nested', () => {
    renderList({
      runs: [
        run({ id: 'p', status: 'running' }),
        run({ id: 'c', status: 'done', dispatch: { rootRunId: 'p', parentRunId: 'p', kind: 'review' } }),
      ],
      onTogglePin: vi.fn(),
    })
    expect(row('c')?.getAttribute('data-depth')).toBe('0')
    const age = row('c')?.querySelector('[data-slot="task-row-age"]') as HTMLElement
    expect(age.className).not.toContain('hidden')
    // Still a dispatched row, so the kind chip is there to tell it apart.
    expect(row('c')?.querySelector('[data-slot="dispatch-kind"]')?.textContent).toBe('review')
  })

  // A pinned row's pin is hover-revealed like every other row's: a permanent one overlapped the
  // title on rows whose chips fill the column. The kind chip swaps with it the same way.
  it('reveals a pinned row’s pin on hover only, like any other row', () => {
    renderList({
      runs: [
        run({ id: 'p', status: 'done' }),
        run({
          id: 'rev',
          status: 'done',
          pinned: true,
          dispatch: { rootRunId: 'p', parentRunId: 'p', kind: 'review' },
        }),
      ],
      onTogglePin: vi.fn(),
    })
    const meta = row('rev')?.querySelector('[data-slot="task-row-meta"]') as HTMLElement
    expect(meta.className.split(' ')).not.toContain('hidden')
    expect(meta.className).toContain('group-hover/task-row:hidden')
    expect(row('rev')?.querySelector('[data-slot="pin-toggle"]')?.getAttribute('data-pinned')).toBe('true')
    const actions = row('rev')?.querySelector('[data-slot="task-row-actions"]') as HTMLElement
    expect(actions.className.split(' ')).toContain('opacity-0')
    expect(actions.className).not.toContain('pinned')
  })

  it('keeps the kind chip unconditionally when the row has no pin to swap in', () => {
    renderList({
      runs: [
        run({ id: 'p', status: 'done' }),
        run({ id: 'rev', status: 'done', dispatch: { rootRunId: 'p', parentRunId: 'p', kind: 'review' } }),
      ],
    })
    const kind = row('rev')?.querySelector('[data-slot="dispatch-kind"]') as HTMLElement
    expect(kind.className).not.toContain('hidden')
  })
})

describe('a PR known only by number', () => {
  it('links to the repo the list provides, and stays a plain chip without one', () => {
    const marked = run({ markerRefs: { pr: 1497 } } as Partial<RunRecord>)
    const { unmount } = render(
      <MemoryRouter>
        <RepoBaseContext.Provider value="https://github.com/o/shop">
          <TaskQuickList runs={[marked]} view="active" now={NOW} onViewChange={vi.fn()} />
        </RepoBaseContext.Provider>
      </MemoryRouter>,
    )
    expect(document.querySelector('[data-slot="pr-chip"]')?.closest('a')?.getAttribute('href')).toBe('https://github.com/o/shop/pull/1497')
    unmount()
    renderList({ runs: [run({ markerRefs: { pr: 1497 } } as Partial<RunRecord>)] })
    expect(document.querySelector('[data-slot="pr-chip"]')?.closest('a')).toBeNull()
  })
})

/** #1340: the Scheduled group must not cost every user a `GET /automations`. */
describe('TaskQuickListContainer — scheduled tasks gate', () => {
  const fetchMock = vi.fn<typeof fetch>()
  const scheduled = {
    id: 'later', name: 'Later', kind: 'schedule', enabled: true,
    deferredStart: { notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', status: 'pending', runIds: [] },
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    fetchMock.mockReset()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  function renderContainer(automations: unknown[]) {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const path = String(input)
      const body = path === '/api/v1/health'
        ? { ...HEALTH, capabilities: { ...HEALTH.capabilities, automations: true } }
        : path.endsWith('/automations') ? { automations } : [run({ id: 'live', title: 'A real run', status: 'running' })]
      return new Response(JSON.stringify(body), { status: 200 })
    })
    return render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/']}>
          <ListViewProvider><TaskQuickListContainer /></ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  const asked = () => fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/automations'))

  const asks = () => fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/automations')).length

  it('asks once per session and stops once the list holds no scheduled task', async () => {
    resetScheduledTasksGate()
    const first = renderContainer([])
    await waitFor(() => expect(asks()).toBe(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    first.unmount()
    renderContainer([])
    await screen.findByText('A real run').catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(asks()).toBe(1)
    expect(screen.queryByRole('region', { name: 'Scheduled tasks' })).toBeNull()
  })

  it('shows the Scheduled group, including one made in another browser', async () => {
    resetScheduledTasksGate()
    renderContainer([scheduled])
    expect(await screen.findByRole('region', { name: 'Scheduled tasks' })).not.toBeNull()
    expect(asked()).toBe(true)
  })

  it('asks again after this cockpit schedules a task', async () => {
    resetScheduledTasksGate()
    const first = renderContainer([])
    await waitFor(() => expect(asks()).toBe(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    first.unmount()
    markScheduledTasks('default')
    renderContainer([scheduled])
    await waitFor(() => expect(asks()).toBe(2))
  })
})
