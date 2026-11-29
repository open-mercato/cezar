import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { AgentBrowser, bootProjectId, cezarCli, fixtureServeEnv, stopFixtureServer } from './agent-browser'

/**
 * The task quick-list, in a real browser, against a real cezar serving real runs.
 *
 * Why this spec boots its own server instead of using the shared test env: the run store reads
 * `.ai/cezar/runs.json` **once, at startup** (`RunStore.open`) and is in-memory from then on, so
 * writing that file under the already-running instance would change nothing — the way the inbox
 * spec can, because todos are file-watched and re-broadcast. The list would just render the empty
 * state. And "whatever runs happen to be in the dev checkout" is not a fixture: it is whatever the
 * last person did.
 *
 * So: a throwaway data dir, a fixture `runs.json`, one `node dist/index.js serve --repo <tmp>`.
 * The fixture is not invented data — `runs.json` is cezar's documented state contract (a
 * `RunRecord[]`, the exact shape `GET /api/v1/runs` answers with and `src/runs/store.ts` parses with
 * zod). If a record here were wrong, the store would drop it and these assertions would fail.
 *
 * Deliberate limitation: the statuses below are all terminal (`review`/`done`/`failed`). A serve
 * boot *recovers* live runs — `manager.recover()` re-queues `queued`, settles `waiting`, resumes
 * `running` — so a fixture cannot hold those still, and the "Working" bucket is therefore not
 * covered here. It is covered by the jsdom tests, which drive the component directly.
 */

const artifactsDir = resolve(import.meta.dirname, '../../../.ai/qa/artifacts_e2e')
const runId = `e2e-quick-list-${process.pid}`

const now = Date.now()
const ago = (ms: number) => new Date(now - ms).toISOString()

/** A `RunRecord[]` — cezar's on-disk run index. */
const FIXTURE = [
  {
    id: 'fix-review-pr',
    // The raw title is the user's prompt-ish phrasing; `titleSummary` is what the server derived
    // on turn-end (#389). Every surface must show the summary — the raw title appearing anywhere
    // is a regression these specs now catch.
    title: 'add a structured changes endpoint plz',
    titleSummary: 'Structured changes endpoint for the git view',
    workflow: 'default',
    task: 'add a structured changes endpoint',
    status: 'review',
    createdAt: ago(40 * 60_000),
    finishedAt: ago(26 * 60_000),
    tokensUsed: 128_400,
    // The table shows directional IN/OUT usage (#742), not the lump `tokensUsed`.
    inputTokens: 100_000,
    outputTokens: 28_400,
    diffStat: { adds: 128, dels: 14, files: 6 },
    pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/396',
    archived: false,
    steps: [],
  },
  {
    id: 'fix-var-a',
    title: 'Add skills autocomplete to composer (A)',
    workflow: 'default',
    task: 'add skills autocomplete',
    status: 'review',
    createdAt: ago(30 * 60_000),
    finishedAt: ago(12 * 60_000),
    tokensUsed: 96_249,
    inputTokens: 80_000,
    outputTokens: 16_249,
    runner: 'claude',
    groupId: 'fix-group-1',
    variant: 'A',
    archived: false,
    steps: [],
  },
  {
    id: 'fix-var-b',
    title: 'Add skills autocomplete to composer (B)',
    workflow: 'default',
    task: 'add skills autocomplete',
    status: 'review',
    createdAt: ago(30 * 60_000),
    finishedAt: ago(11 * 60_000),
    tokensUsed: 41_800,
    inputTokens: 30_000,
    outputTokens: 11_800,
    runner: 'codex',
    groupId: 'fix-group-1',
    variant: 'B',
    archived: false,
    steps: [],
  },
  {
    id: 'fix-done',
    title: 'README parallel-agents tagline',
    workflow: 'default',
    task: 'update the readme',
    status: 'done',
    createdAt: ago(3 * 3_600_000),
    finishedAt: ago(2 * 3_600_000),
    tokensUsed: 12_000,
    diffStat: { adds: 9, dels: 2, files: 1 },
    archived: false,
    steps: [],
  },
  {
    id: 'fix-failed',
    title: 'Bump zod to v4',
    workflow: 'default',
    task: 'bump zod',
    status: 'failed',
    createdAt: ago(4 * 3_600_000),
    finishedAt: ago(3 * 3_600_000),
    tokensUsed: 4_100,
    error: 'checks failed',
    archived: false,
    steps: [],
  },
  {
    id: 'fix-archived',
    title: 'Sync merged PR issues',
    workflow: 'default',
    task: 'sync issues',
    status: 'done',
    createdAt: ago(30 * 3_600_000),
    finishedAt: ago(29 * 3_600_000),
    tokensUsed: 8_000,
    archived: true,
    archivedAt: ago(28 * 3_600_000),
    steps: [],
  },
]

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer()
    probe.once('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close(() => done(port))
    })
  })
}

async function waitForHealth(url: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(`${url}/api/v1/health`)).ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`cezar e2e: the fixture server never answered at ${url}`)
}

let browser: AgentBrowser
let server: ChildProcess
let dataRoot: string
let baseUrl: string
let bootProject: string

const ROW = '[data-slot="task-row"]'

/** A flat route target under this server's own project prefix (multi-project spec, step 3.2).
 *  Every in-app link the cockpit renders is scoped, so every href assertion below is too. */
const scoped = (path: string) => `/p/${bootProject}${path}`

/** An element's `textContent`, not the provider's `get text` — that returns *rendered* text, so a
 *  flex row comes back newline-separated and every assertion here would be about whitespace. */
const textOf = (selector: string) =>
  browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent`) as string

beforeAll(async () => {
  dataRoot = mkdtempSync(join(tmpdir(), 'cezar-e2e-'))
  mkdirSync(join(dataRoot, '.ai/cezar'), { recursive: true })
  writeFileSync(join(dataRoot, '.ai/cezar/runs.json'), JSON.stringify(FIXTURE, null, 2), 'utf8')

  const port = await freePort()
  baseUrl = `http://localhost:${port}`
  server = spawn(process.execPath, [cezarCli, 'serve', '--repo', dataRoot, '--port', String(port), '--no-open'], {
    // Dry-run + a pinned CEZ_HOME, exactly as the shared test env does — see `fixtureServeEnv`.
    // Nothing in this spec starts a run, but the boot probes the backends.
    env: fixtureServeEnv(dataRoot),
    stdio: 'ignore',
  })
  await waitForHealth(baseUrl)
  bootProject = await bootProjectId(baseUrl)

  browser = AgentBrowser.open(runId)
  browser.setViewport(1440, 900)
}, 90_000)

afterAll(async () => {
  browser?.close()
  await stopFixtureServer(server, dataRoot)
})

describe('task quick-list', () => {
  beforeAll(() => {
    browser.goto(`${baseUrl}${scoped('/')}`)
    // The list is async — it renders once `/api/v1/runs` answers.
    browser.waitForFunction(`document.querySelector('[data-slot="current-tasks"]') !== null`)
  })

  it('serves the fixture through the real API', async () => {
    // The store parsed and kept every record: if the shape were wrong, zod would have dropped the
    // index and the sidebar below would be asserting against an empty list that "passes" nothing.
    const runs = (await fetch(`${baseUrl}/api/v1/runs`).then((r) => r.json())) as Array<{ id: string }>
    expect(runs.map((r) => r.id).sort()).toEqual(
      ['fix-archived', 'fix-done', 'fix-failed', 'fix-review-pr', 'fix-var-a', 'fix-var-b'].sort()
    )
  })

  it('orders the current tasks by attention and recency and omits the archived task', () => {
    expect(browser.evaluate(`[...document.querySelectorAll('${ROW}')].map(row => row.dataset.runId)`)).toEqual([
      'fix-failed', 'fix-var-b', 'fix-var-a', 'fix-review-pr', 'fix-done',
    ])
    expect(textOf(`${ROW}[data-run-id="fix-review-pr"] [data-slot="task-row-title"]`)).toBe(
      'Structured changes endpoint for the git view',
    )
  })

  it('paints one dot per row, in the tone deriveAttention picked', () => {
    const tones = browser.evaluate(`(() => {
      const of = (id) => {
        const dot = document.querySelector('[data-run-id="' + id + '"] [data-slot="status-dot"]')
        return dot && { tone: dot.dataset.tone, pulses: getComputedStyle(dot).animationName !== 'none' }
      }
      return { review: of('fix-review-pr'), done: of('fix-done'), failed: of('fix-failed') }
    })()`) as Record<string, { tone: string; pulses: boolean }>

    expect(tones.review).toEqual({ tone: 'info', pulses: true })
    // Terminal rows are still — the pulse means "transitioning", and these are not.
    expect(tones.done).toEqual({ tone: 'success', pulses: false })
    expect(tones.failed).toEqual({ tone: 'danger', pulses: false })

    // The design system's size rule, resolved by the real CSS rather than asserted from a class.
    expect(
      browser.evaluate(
        `getComputedStyle(document.querySelector('[data-run-id="fix-done"] [data-slot="status-dot"]')).width`
      )
    ).toBe('7px')
  })

  it('links a row to its task, and the PR chip to the PR', () => {
    expect(browser.evaluate(`document.querySelector('[data-run-id="fix-done"] a').getAttribute('href')`)).toBe(
      scoped('/tasks/fix-done')
    )

    const chip = browser.evaluate(`(() => {
      const el = document.querySelector('[data-run-id="fix-review-pr"] [data-slot="pr-chip"]')
      return { href: el.href, target: el.target }
    })()`) as { href: string; target: string }
    expect(chip.href).toBe('https://github.com/open-mercato/cezar/pull/396')
    expect(chip.target).toBe('_blank')

    // Only the run that has one.
    expect(browser.count('[data-run-id="fix-done"] [data-slot="pr-chip"]')).toBe(0)
  })

  it('links each variant independently and the More action opens the full task list', () => {
    for (const id of ['fix-var-a', 'fix-var-b']) {
      expect(browser.evaluate(`document.querySelector('${ROW}[data-run-id="${id}"] [data-slot="task-row-link"]').getAttribute('href')`)).toBe(scoped(`/tasks/${id}`))
    }
    browser.click('[data-slot="current-tasks-more"]')
    browser.waitForFunction(`document.querySelectorAll('[data-slot="task-table-row"]').length === 5`)
    expect(browser.evaluate('location.pathname')).toBe(scoped('/tasks'))
  })

  it('lights the row for the task the route has open', () => {
    // A LEGACY flat deep link, on purpose: pre-multi-project bookmarks must still land, and the
    // cockpit rewrites them onto the boot project's scoped twin (BACKWARD_COMPATIBILITY.md).
    browser.goto(`${baseUrl}/tasks/fix-done`)
    browser.waitForFunction(`location.pathname === '${scoped('/tasks/fix-done')}'`)
    browser.waitForFunction(`document.querySelector('${ROW}[data-active]') !== null`)

    expect(browser.evaluate(`[...document.querySelectorAll('${ROW}[data-active]')].map((r) => r.dataset.runId)`)).toEqual(
      ['fix-done']
    )
    browser.screenshot(`${artifactsDir}/quick-list-active-row.png`)
  })

})

/**
 * The Tasks table overview (Step 3.4) — the same fixture server, through the real `/` home.
 *
 * Same deliberate limitation as above: every fixture status is terminal, so the live/queued
 * columns cannot be exercised here (a serve boot recovers non-terminal runs). Those are covered
 * by the jsdom suite (`src/routes/tasks-overview.test.tsx`), which drives the components with
 * queued/running records and a stubbed usage stream directly.
 */
describe('tasks table overview', () => {
  const TABLE_ROW = '[data-slot="task-table-row"]'

  beforeAll(() => {
    browser.setViewport(1440, 900)
    browser.goto(`${baseUrl}${scoped('/tasks')}`)
    browser.waitForFunction(`document.querySelectorAll('${TABLE_ROW}').length > 0`)
  })

  it('is the home: the table renders every active fixture run with its status', () => {
    const rows = browser.evaluate(`[...document.querySelectorAll('${TABLE_ROW}')].map((tr) => ({
      id: tr.dataset.runId,
      status: tr.querySelector('[data-column-id="status"] [role="img"]')?.getAttribute('aria-label') ||
        tr.querySelector('[data-column-id="status"]').textContent,
    }))`) as Array<{ id: string; status: string }>

    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({
      'fix-review-pr': 'needs review',
      'fix-var-a': 'needs review',
      'fix-var-b': 'needs review',
      'fix-done': 'done',
      'fix-failed': 'failed',
    })
    // Needs-you first, history after — the sidebar's order, because it is the sidebar's sort.
    expect(rows.slice(0, 3).map((r) => r.id).sort()).toEqual(['fix-review-pr', 'fix-var-a', 'fix-var-b'])
    expect(rows.slice(3).map((r) => r.id)).toEqual(['fix-done', 'fix-failed'])

    // A spot check across the columns: tokens formatted, the PR chip numbered and pointed out —
    // and the Task cell shows the auto-summary, never the raw fixture title behind it.
    const reviewRow = browser.evaluate(`(() => {
      const tr = document.querySelector('${TABLE_ROW}[data-run-id="fix-review-pr"]')
      const pr = tr.querySelector('[data-slot="pr-chip"]')
      return { text: tr.textContent, prHref: pr.href, prTarget: pr.target }
    })()`) as { text: string; prHref: string; prTarget: string }
    expect(reviewRow.text).toContain('100.0k / 28.4k')
    expect(reviewRow.text).toContain('Structured changes endpoint for the git view')
    expect(reviewRow.text).not.toContain('add a structured changes endpoint plz')
    expect(reviewRow.prHref).toBe('https://github.com/open-mercato/cezar/pull/396')
    expect(reviewRow.prTarget).toBe('_blank')

    browser.screenshot(`${artifactsDir}/tasks-table.png`)
  })

  it('fills the ± column where a run recorded a diff, and keeps the honest dash where none exists', () => {
    const diffs = browser.evaluate(`Object.fromEntries(
      [...document.querySelectorAll('${TABLE_ROW}')].map((tr) => [
        tr.dataset.runId,
        tr.querySelector('td[data-column-id="diff"]').textContent,
      ])
    )`) as Record<string, string>

    expect(diffs).toEqual({
      'fix-review-pr': '+128 −14',
      'fix-var-a': '—', // no diffStat on these fixture records — nothing is fabricated
      'fix-var-b': '—',
      'fix-done': '+9 −2',
      'fix-failed': '—',
    })
  })

  it('uses distinct success and danger colors for additions and deletions', () => {
    const pair = browser.evaluate(`(() => {
      const diff = document.querySelector('${TABLE_ROW}[data-run-id="fix-review-pr"] [data-slot="diff-stat"]')
      return [...diff.children].map(el => ({ text: el.textContent, color: getComputedStyle(el).color }))
    })()`) as Array<{ text: string; color: string }>
    expect(pair.map(part => part.text)).toEqual(['+128', '−14'])
    expect(pair[0]!.color).not.toBe(pair[1]!.color)
  })

  it('offers the compare strip for the finished variant group', () => {
    expect(browser.text('[data-slot="compare-strip"]')).toContain('Add skills autocomplete to composer')
    expect(
      browser.evaluate(
        `document.querySelector('[data-slot="compare-strip"] a[href$="/compare/fix-group-1"]').getAttribute('href')`
      )
    ).toBe(scoped('/compare/fix-group-1'))
  })

  it('filters the table by archive state while the sidebar keeps the current tasks', () => {
    browser.click('[data-slot="overview-tab"][data-view="archived"]')
    browser.waitForFunction(`document.querySelector('${TABLE_ROW}[data-run-id="fix-archived"]') !== null`)
    expect(browser.count(TABLE_ROW)).toBe(1)
    expect(browser.count(`${ROW}[data-run-id="fix-review-pr"]`)).toBe(1)
    expect(browser.count(`${ROW}[data-run-id="fix-archived"]`)).toBe(0)
    browser.click('[data-slot="overview-tab"][data-view="active"]')

    browser.waitForFunction(`document.querySelector('${TABLE_ROW}[data-run-id="fix-review-pr"]') !== null`)
    expect(
      browser.evaluate(
        `document.querySelector('[data-slot="overview-tab"][data-view="active"]').getAttribute('aria-pressed')`
      )
    ).toBe('true')
    expect(browser.count(`${TABLE_ROW}[data-run-id="fix-archived"]`)).toBe(0)
  })

  it('archives a sidebar task and restores it from the archived table', () => {
    const row = `${ROW}[data-run-id="fix-done"]`
    browser.hover(row)
    browser.click(`${row} [data-slot="archive-toggle"]`)
    browser.waitForFunction(`document.querySelector('${row}') === null`)
    browser.click('[data-slot="overview-tab"][data-view="archived"]')
    const archivedRow = `${TABLE_ROW}[data-run-id="fix-done"]`
    browser.waitForFunction(`document.querySelector('${archivedRow}') !== null`)
    browser.hover(archivedRow)
    browser.click(`${archivedRow} button[aria-label^="Restore:"]`)
    browser.waitForFunction(`document.querySelector('${archivedRow}') === null && document.querySelector('${row}') !== null`)
    browser.click('[data-slot="overview-tab"][data-view="active"]')
    browser.waitForFunction(`document.querySelector('${archivedRow}') !== null`)
  })

  it('opens the task from a row click', () => {
    browser.click(`${TABLE_ROW}[data-run-id="fix-done"]`)
    browser.waitForFunction(`location.pathname === '${scoped('/tasks/fix-done')}'`)
    expect(browser.url()).toContain(scoped('/tasks/fix-done'))
    browser.goto(`${baseUrl}${scoped('/tasks')}`)
    browser.waitForFunction(`document.querySelectorAll('${TABLE_ROW}').length > 0`)
  })

  it('renames a task inline from its row — the hover pencil, committed by Enter, stored for real', async () => {
    const row = `${TABLE_ROW}[data-run-id="fix-failed"]`
    // The pencil is a hover affordance (mockup `.task-title .pencil`): produce a real pointer.
    browser.hover(row)
    browser.click(`${row} [data-slot="row-rename"]`)
    browser.waitForFunction(`document.querySelector('${row} [data-slot="title-input"]') !== null`)
    // Viewport mode: a full-page capture scrolls the document, and this shot exists to show the
    // open editor exactly as the user sees it.
    browser.screenshot(`${artifactsDir}/tasks-table-row-edit.png`, { viewport: true })

    browser.fill(`${row} [data-slot="title-input"]`, 'Bump zod to v4 — second attempt')
    browser.press('Enter')

    // The readback, twice over. First the UI: the PATCH invalidates `runs`, the refetched list
    // re-renders the row under its new name and the editor is gone.
    browser.waitForFunction(
      `document.querySelector('${row}').textContent.includes('Bump zod to v4 — second attempt')`
    )
    expect(browser.count(`${row} [data-slot="title-input"]`)).toBe(0)

    // Then the record: the server stored the edit as BOTH title and the displayed summary
    // (an edit must beat any past or future auto-summary).
    const runs = (await fetch(`${baseUrl}/api/v1/runs`).then((r) => r.json())) as Array<{
      id: string
      title: string
      titleSummary?: string
    }>
    const renamed = runs.find((r) => r.id === 'fix-failed')
    expect(renamed?.title).toBe('Bump zod to v4 — second attempt')
    expect(renamed?.titleSummary).toBe('Bump zod to v4 — second attempt')
  })

  it('reflows to cards with the Tasks shortcut to create a task and no horizontal overflow', () => {
    browser.setViewport(390, 844)
    browser.goto(`${baseUrl}${scoped('/tasks')}`)
    browser.waitForFunction(`document.querySelectorAll('[data-slot="task-card"]').length > 0`)

    expect(browser.count('[data-slot="task-card"]')).toBe(5)
    const tasksTab = '[data-slot="phone-bottom-bar"] a[href$="/tasks"]'
    browser.waitForFunction(`document.querySelector('${tasksTab}') !== null`)
    browser.evaluate(`document.querySelector('${tasksTab}').focus()`)
    browser.press('Shift+F10')
    browser.waitForFunction(`document.querySelector('[data-slot="quick-tasks-new"]') !== null`)
    expect(browser.text('[data-slot="quick-tasks-new"]')).toBe('New task')
    browser.press('Escape')

    // The table is the desktop framing — at phone width the cards replace it, not join it.
    expect(
      browser.evaluate(`getComputedStyle(document.querySelector('[data-slot="tasks-table"]')).display`)
    ).toBe('none')
    // Nothing forces the page wider than the phone.
    expect(browser.evaluate(`document.documentElement.scrollWidth <= window.innerWidth`)).toBe(true)
    expect(
      browser.evaluate(`(() => {
        const main = document.querySelector('[data-slot="main"]')
        return main.scrollWidth <= main.clientWidth
      })()`)
    ).toBe(true)

    browser.screenshot(`${artifactsDir}/tasks-cards-mobile.png`)
    browser.setViewport(1440, 900)
  })
})

/**
 * A row under width contention, and the column the user can widen (#788, option C).
 *
 * Its own fixture server, like the empty case below: this is one deliberately worst-case record —
 * a long `NNN: `-prefixed title competing with a PR chip, age and hover actions —
 * plus a dispatched chain two levels deep, and dropping them into the shared fixture above would
 * rewrite every ordering, count and screenshot assertion in this file for a few rows' sake.
 *
 * jsdom cannot answer any of this: the whole question is what the REAL CSS does with 264px, so
 * every assertion below reads a resolved computed style or a measured rectangle.
 */
describe('a row under width contention, in a column the user can widen', () => {
  let wideServer: ChildProcess
  let wideRoot: string
  let wideUrl: string
  let wideProject: string

  const ROW_ID = '[data-slot="task-row"][data-run-id="wide-load"]'
  const HANDLE = '[data-slot="sidebar-resize-handle"]'
  const FULL_TITLE = '775: implementing comment threads across the whole thread view'
  /** The dispatched chain: a root, its `review` child, and that child's `implement` child. */
  const NESTED: { id: string; parent?: string; kind?: 'review' | 'implement' }[] = [
    { id: 'nest-root' },
    { id: 'nest-review', parent: 'nest-root', kind: 'review' },
    { id: 'nest-impl', parent: 'nest-review', kind: 'implement' },
  ]

  /** The `<aside>`'s resolved width in px — the number the drag is actually moving. */
  const sidebarWidth = () =>
    Number(
      browser.evaluate(
        `document.querySelector('[data-slot="sidebar"]').getBoundingClientRect().width`
      )
    )

  /** The row title's measured width — how much of the column the NAME actually got. */
  const titleWidth = () =>
    Number(
      browser.evaluate(
        `document.querySelector('${ROW_ID} [data-slot="task-row-title"]').getBoundingClientRect().width`
      )
    )

  /** Set the width through the stored preference and reload — the non-pointer path to a width,
   *  used where the assertion is about the LAYOUT at that width rather than about dragging. */
  const setStoredWidth = (width: number) => {
    browser.evaluate(`localStorage.setItem('cez-sidebar-width', '${width}')`)
    browser.goto(`${wideUrl}/p/${wideProject}/`)
    browser.waitForFunction(`document.querySelector('${ROW_ID}') !== null`)
  }

  /** Grab the handle at its middle and pull it `dx` px horizontally. */
  const dragHandle = (dx: number) => {
    const box = browser.evaluate(`(() => {
      const r = document.querySelector('${HANDLE}').getBoundingClientRect()
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
    })()`) as { x: number; y: number }
    browser.dragTo(box, { x: box.x + dx, y: box.y })
  }

  beforeAll(async () => {
    wideRoot = mkdtempSync(join(tmpdir(), 'cezar-e2e-wide-'))
    mkdirSync(join(wideRoot, '.ai/cezar'), { recursive: true })
    writeFileSync(
      join(wideRoot, '.ai/cezar/runs.json'),
      JSON.stringify(
        [
          {
            id: 'wide-load',
            title: FULL_TITLE,
            workflow: 'default',
            task: 'implement comment threads',
            status: 'done',
            createdAt: ago(4 * 3_600_000),
            // Finished and never opened, so the row is unread. That is now the title's weight
            // alone; it used to be a trailing dot, a fourth element competing with the name.
            finishedAt: ago(3_600_000),
            tokensUsed: 512_000,
            diffStat: { adds: 59_514, dels: 12_160, files: 208 },
            pullRequestUrl: 'https://github.com/open-mercato/cezar/pull/775',
            archived: false,
            steps: [],
          },
          // The sidebar lists each dispatched task with its own link, age and hover actions.
          ...NESTED.map(({ id, parent, kind }, index) => ({
            id,
            title: `${kind ?? 'adding'} the comment thread draft endpoint and its stale diff guard`,
            workflow: 'default',
            task: 'nested dispatch row',
            status: 'done',
            // Required by the run schema: one record without it empties the WHOLE index.
            tokensUsed: 0,
            createdAt: ago(3 * 3_600_000),
            finishedAt: ago((3 - index) * 600_000),
            seenAt: ago(60_000),
            ...(parent ? { dispatch: { rootRunId: NESTED[0]!.id, parentRunId: parent, kind } } : {}),
            archived: false,
            steps: [],
          })),
        ],
        null,
        2
      ),
      'utf8'
    )

    const port = await freePort()
    wideUrl = `http://localhost:${port}`
    wideServer = spawn(
      process.execPath,
      [cezarCli, 'serve', '--repo', wideRoot, '--port', String(port), '--no-open'],
      { env: fixtureServeEnv(wideRoot), stdio: 'ignore' }
    )
    await waitForHealth(wideUrl)
    wideProject = await bootProjectId(wideUrl)
  }, 90_000)

  afterAll(async () => {
    await stopFixtureServer(wideServer, wideRoot)
  })

  beforeEach(() => {
    browser.setViewport(1440, 900)
    browser.goto(`${wideUrl}/p/${wideProject}/`)
    // A width the last test dragged must not leak into the next one — the preference is real.
    browser.evaluate(`localStorage.removeItem('cez-sidebar-width')`)
    browser.goto(`${wideUrl}/p/${wideProject}/`)
    browser.waitForFunction(`document.querySelector('${ROW_ID}') !== null`)
  })

  it('names the task instead of its number: the prefix is gone and the chip carries it', () => {
    const painted = browser.evaluate(`(() => {
      const row = document.querySelector('${ROW_ID}')
      const chip = row.querySelector('[data-slot="pr-chip"]')
      return {
        title: row.querySelector('[data-slot="task-row-title"]').textContent,
        chip: chip.textContent,
        chipHref: chip.href,
        tooltip: row.querySelector('[data-slot="task-row-link"]').getAttribute('title'),
      }
    })()`) as { title: string; chip: string; chipHref: string; tooltip: string }

    expect(painted.title).toBe('implementing comment threads across the whole thread view')
    expect(painted.chip).toBe('#775')
    expect(painted.chipHref).toBe('https://github.com/open-mercato/cezar/pull/775')
    // The number was moved, not deleted — the stored title is still one hover away.
    expect(painted.tooltip).toBe(FULL_TITLE)
  })

  it('gives the name real width at the default 264px and keeps the sidebar within its bounds', () => {
    expect(sidebarWidth()).toBe(264)
    expect(titleWidth()).toBeGreaterThanOrEqual(112)
    expect(browser.evaluate(`(() => {
      const sidebar = document.querySelector('[data-slot="sidebar-scroll"]')
      return sidebar.scrollWidth <= sidebar.clientWidth
    })()`)).toBe(true)
    browser.screenshot(`${artifactsDir}/quick-list-width-contention-264.png`, { viewport: true })
  })

  it('fits a nested dispatched row at 264px, at rest and with the pin revealed', () => {
    expect(sidebarWidth()).toBe(264)

    /** Every nested row's painted children against the row's own box, in px past its right edge. */
    const overflowPx = (id: string) =>
      Number(
        browser.evaluate(`(() => {
          const row = document.querySelector('[data-slot="task-row"][data-run-id="${id}"]')
          const edge = row.getBoundingClientRect().right
          let worst = 0
          for (const el of row.querySelectorAll('*')) {
            const r = el.getBoundingClientRect()
            if (r.width === 0 || getComputedStyle(el).display === 'none') continue
            if (el.classList.contains('sr-only')) continue
            // At rest the row actions (pin/archive) are a 0-wide, clipped, transparent box (#1417):
            // painted nowhere. Hovered, the box has width and its buttons are measured like the rest.
            const actions = el.closest('[data-slot="task-row-actions"]')
            if (actions && actions.getBoundingClientRect().width === 0) continue
            worst = Math.max(worst, r.right - edge)
          }
          return worst
        })()`)
      )
    for (const { id, parent } of NESTED) {
      if (!parent) continue
      const row = `${ROW}[data-run-id="${id}"]`
      expect(browser.evaluate(`document.querySelector('${row} [data-slot="task-row-link"]').getAttribute('href')`)).toBe(`/p/${wideProject}/tasks/${id}`)

      expect(overflowPx(id)).toBeLessThanOrEqual(0.5)

      browser.hover(row)
      browser.waitForFunction(`document.querySelector('${row} [data-slot="pin-toggle"]').getBoundingClientRect().width > 0`)
      expect(browser.evaluate(`document.querySelector('${row} [data-slot="task-row-age"]').getClientRects().length`)).toBe(0)

      expect(overflowPx(id)).toBeLessThanOrEqual(0.5)
    }

    browser.hover(`[data-slot="task-row"][data-run-id="nest-impl"]`)
    browser.screenshot(`${artifactsDir}/quick-list-nested-264-hover.png`, { viewport: true })
  })

  it('grows the name as the column grows, without ever shrinking it', () => {
    // A wider column should always leave at least as much room for the title.
    const baseline = titleWidth()
    let previousWidth = baseline
    for (const width of [280, 320, 360, 368, 400, 420]) {
      setStoredWidth(width)
      expect(sidebarWidth()).toBe(width)
      expect(titleWidth()).toBeGreaterThanOrEqual(baseline)
      expect(titleWidth()).toBeGreaterThanOrEqual(previousWidth)
      previousWidth = titleWidth()
    }
  })

  it('drags wider, gives the title more space, and remembers the width across a reload', () => {
    const start = titleWidth()
    dragHandle(100)
    expect(sidebarWidth()).toBe(364)
    expect(browser.evaluate(`document.querySelector('${HANDLE}').getAttribute('aria-valuenow')`)).toBe('364')
    expect(titleWidth()).toBeGreaterThan(start)

    dragHandle(56)
    expect(sidebarWidth()).toBe(420)
    expect(titleWidth()).toBeGreaterThan(start + 100)

    browser.screenshot(`${artifactsDir}/quick-list-width-contention-420.png`, { viewport: true })

    expect(browser.evaluate(`localStorage.getItem('cez-sidebar-width')`)).toBe('420')
    browser.goto(`${wideUrl}/p/${wideProject}/`)
    browser.waitForFunction(`document.querySelector('${ROW_ID}') !== null`)
    expect(sidebarWidth()).toBe(420)
  })

  it('clamps at both ends — the column can never collapse or swallow the view', () => {
    dragHandle(4000)
    expect(sidebarWidth()).toBe(420)
    dragHandle(-4000)
    expect(sidebarWidth()).toBe(264)
  })

  it('resizes from the keyboard and resets on double-click', () => {
    browser.evaluate(`document.querySelector('${HANDLE}').focus()`)
    browser.press('End')
    expect(sidebarWidth()).toBe(420)
    browser.press('ArrowLeft')
    expect(sidebarWidth()).toBe(404)
    browser.press('Home')
    expect(sidebarWidth()).toBe(264)

    browser.press('ArrowRight')
    expect(sidebarWidth()).toBe(280)
    browser.evaluate(`(() => {
      const el = document.querySelector('${HANDLE}')
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })()`)
    browser.waitForFunction(`document.querySelector('[data-slot="sidebar"]').getBoundingClientRect().width === 264`)
  })

  it('is a desktop affordance only: below md there is no handle to reach', () => {
    browser.setViewport(390, 844)
    browser.goto(`${wideUrl}/p/${wideProject}/`)
    browser.waitForFunction(`document.querySelector('[data-slot="mobile-top-bar"]') !== null`)

    browser.waitForFunction(`document.querySelector('[data-slot="phone-bottom-bar"]') !== null`)
    expect(browser.count(HANDLE)).toBe(0)
    browser.click('[data-slot="phone-bottom-bar"] button[aria-haspopup="dialog"]')
    browser.waitForFunction(`document.querySelector('[data-slot="mobile-nav-drawer"]') !== null`)
    expect(browser.count(`[data-slot="mobile-nav-drawer"] ${HANDLE}`)).toBe(0)
    expect(browser.isVisible('[data-slot="mobile-nav-drawer"]')).toBe(true)

  })
})

/** The other half of the truth: with no runs, the sidebar says so rather than inventing any. */
describe('empty quick-list', () => {
  let emptyServer: ChildProcess
  let emptyRoot: string
  let emptyUrl: string
  let emptyProject: string

  beforeAll(async () => {
    emptyRoot = mkdtempSync(join(tmpdir(), 'cezar-e2e-empty-'))
    const port = await freePort()
    emptyUrl = `http://localhost:${port}`
    emptyServer = spawn(
      process.execPath,
      [cezarCli, 'serve', '--repo', emptyRoot, '--port', String(port), '--no-open'],
      { env: fixtureServeEnv(emptyRoot), stdio: 'ignore' }
    )
    await waitForHealth(emptyUrl)
    emptyProject = await bootProjectId(emptyUrl)
  }, 60_000)

  afterAll(async () => {
    await stopFixtureServer(emptyServer, emptyRoot)
  })

  it('shows the honest empty state — a fresh cezar has nothing to list', () => {
    browser.setViewport(1440, 900)
    browser.goto(`${emptyUrl}/p/${emptyProject}/`)
    browser.waitForFunction(`document.querySelector('[data-slot="current-tasks"]') !== null`)

    expect(browser.text('[data-slot="current-tasks"]')).toContain('No tasks yet — describe one.')
    expect(browser.count(ROW)).toBe(0)
    expect(browser.count('[data-slot="current-tasks-more"]')).toBe(1)

    browser.screenshot(`${artifactsDir}/quick-list-empty.png`)
  })
})
