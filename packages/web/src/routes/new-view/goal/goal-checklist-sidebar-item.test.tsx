import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ChecklistQuickChips } from './goal-checklist-quick-chips'
import { dueFirst } from './goal-checklist-order'
import { ChecklistDueChip, ChecklistSidebarItem, routineChecklistStatusText } from './goal-checklist-sidebar-item'
import { deriveWhatsLeftItems, type WhatsLeftItem } from './goal-whats-left'

afterEach(cleanup)

const item = { id: 'release-notes', title: 'Update the release notes for the new checkout flow', done: false, href: '/notes', gapId: 'notes' }

const linkedPr = { projectId: 'acme', number: 22948, url: 'https://github.com/acme/widget/pull/22948' }
const taskTitle = 'review plugin debug mode'
const prTitle = 'plugin debug mode'

function renderRow(row: WhatsLeftItem) {
  return render(
    <StrictMode>
      <MemoryRouter>
        <ChecklistSidebarItem
          item={row}
          onRequestRemoval={vi.fn()}
          startingGap={false}
          chips={<ChecklistQuickChips title={row.title} pr={linkedPr} prStatus="open" remaining={1} />}
        />
      </MemoryRouter>
    </StrictMode>,
  )
}

function titleNodes(container: HTMLElement) {
  return [...container.querySelectorAll('[data-slot="checklist-item-plain"], [data-slot="checklist-item-open"]')]
}

/** A row's title node, and the status its aria-describedby points at. */
function rowTitle(container: HTMLElement) {
  const node = titleNodes(container)[0] as HTMLElement
  const description = node.getAttribute('aria-describedby')
  return { node, status: description ? document.getElementById(description)?.textContent : undefined }
}

const base = { onRequestRemoval: vi.fn(), startingGap: false }

describe('ChecklistSidebarItem', () => {
  it('keeps the complete title, never expands, and lets chips act on their own (spec 2026-12-11 §4)', () => {
    const onChipClick = vi.fn()
    const { container } = render(
      <ChecklistSidebarItem {...base} item={item} chips={<button onClick={onChipClick}>Release notes task</button>} />,
      { wrapper: MemoryRouter },
    )
    const { node: title } = rowTitle(container)
    const chip = screen.getByRole('button', { name: 'Release notes task' })
    expect(title.getAttribute('title')).toBe(item.title)
    expect(title.firstElementChild?.classList.contains('truncate')).toBe(true)
    expect(title.hasAttribute('aria-expanded')).toBe(false)
    const titleLine = title.closest('[data-slot="checklist-item-title-line"]')!
    // An item with no task says so between its title and its chips (spec 2026-12-11 §4).
    expect(titleLine.nextElementSibling?.getAttribute('data-slot')).toBe('checklist-item-not-started')
    expect(titleLine.nextElementSibling?.nextElementSibling).toBe(chip)
    fireEvent.click(chip)
    expect(onChipClick).toHaveBeenCalledOnce()
    fireEvent.click(title)
    // No chevron, no detail: the row's extras live in its ⋯ menu.
    expect(container.querySelector('[data-slot="checklist-item-expand"]')).toBeNull()
    expect(container.querySelector('[data-slot="checklist-item-detail"]')).toBeNull()
  })

  it('lists the row’s links and Start task in its ⋯ menu', () => {
    const onStartGap = vi.fn()
    render(<ChecklistSidebarItem
      {...base}
      item={{ ...item, task: { projectId: 'acme', runId: 'r1' } }}
      taskHref="/ws/ws/goals/g/tasks/acme/r1"
      onStartGap={onStartGap}
      menuLinks={[
        { slot: 'checklist-item-pr-acme#7', label: 'Open PR #7', href: 'https://github.com/acme/widget/pull/7', external: true },
        { slot: 'goal-checklist-project', label: 'Tasks in acme', href: '/p/acme/tasks' },
      ]}
    />, { wrapper: MemoryRouter })
    fireEvent.keyDown(screen.getByRole('button', { name: `Actions for ${item.title}` }), { key: 'Enter' })
    expect(screen.getByRole('menuitem', { name: 'Open PR #7' }).getAttribute('href')).toBe('https://github.com/acme/widget/pull/7')
    expect(screen.getByRole('menuitem', { name: 'Tasks in acme' }).getAttribute('href')).toBe('/p/acme/tasks')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start task' }))
    expect(onStartGap).toHaveBeenCalledOnce()
  })

  it('marks the row of the open task as selected, and its title has no underline', () => {
    const href = '/ws/ws/goals/g/tasks/acme/r1'
    const row = (path: string) => render(
      <MemoryRouter initialEntries={[path]}>
        <ChecklistSidebarItem {...base} item={{ ...item, task: { projectId: 'acme', runId: 'r1' } }} taskHref={href} />
      </MemoryRouter>,
    )
    const open = row(href)
    const link = open.container.querySelector('[data-slot="checklist-item-open"]')!
    expect(open.container.querySelector('[data-selected]')).not.toBeNull()
    expect(link.getAttribute('aria-current')).toBe('page')
    expect(link.className).not.toMatch(/underline/)
    open.unmount()
    const other = row('/ws/ws/goals/g')
    expect(other.container.querySelector('[data-selected]')).toBeNull()
    expect(other.container.querySelector('[data-slot="checklist-item-open"]')!.hasAttribute('aria-current')).toBe(false)
  })

  it('says on the row whether a review left unposted is closed or still needs a decision', () => {
    const routine = (reviewNotPosted: 'nothing-to-post' | 'needs-decision', state: 'done' | 'open', prOutcome?: 'review-pending') => ({
      id: 'routine:pr:1', title: 'Review PR 42', done: state === 'done', task: { projectId: 'acme', runId: 'r' },
      routine: { id: 'routine:pr:1', title: 'Review PR 42', state, reviewNotPosted, subject: { kind: 'pr' as const, number: 42 }, ...(prOutcome ? { prOutcome } : {}) },
    }) satisfies WhatsLeftItem
    expect(routineChecklistStatusText(routine('nothing-to-post', 'done').routine)).toBe('Reviewed, nothing to post')
    expect(routineChecklistStatusText(routine('needs-decision', 'open', 'review-pending').routine)).toBe('Not posted, still needs a decision')
    const { container } = renderRow(routine('needs-decision', 'open', 'review-pending'))
    expect(container.querySelector('[data-slot="goal-routine-item-state"]')?.textContent).toBe('Not posted, still needs a decision')
  })

  it('overlays the reorder handle before the title, with no status circle and no reserved gutter', () => {
    render(<ChecklistSidebarItem
      item={item}
      onRequestRemoval={vi.fn()}
      startingGap={false}
      orderControl={<button type="button">Reorder {item.title}</button>}
    />, { wrapper: MemoryRouter })

    const handle = screen.getByRole('button', { name: `Reorder ${item.title}` })
    const title = document.querySelector<HTMLElement>('[data-slot="checklist-item-plain"]')!
    expect(handle.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Open' })).toBeNull()
    const slot = handle.closest('[data-slot="checklist-item-reorder"]')!
    expect(slot.className).toContain('absolute')
    // WCAG 2.5.8: a 24px hit target, overlaid so the title never moves.
    expect(slot.className).toContain('size-6')
    // The 24px hit target fills the 16px scroller gutter, clear of the title.
    expect(slot.className).toContain('-left-4')
    // The row's hover zone covers the grip gutter, so a pointer arriving from the left reveals it.
    const row = handle.closest(`[data-slot="whats-left-item-${item.id}"]`)!
    expect(row.className).toContain('before:-left-4')
    expect(row.className).toContain('before:w-4')
  })

  it('shows "Awaiting you" on a row waiting on the user, with or without running work', () => {
    const waiting = { ...item, linkedTaskState: 'waiting_on_you' as const }
    const props = { item: waiting, onRequestRemoval: vi.fn(), startingGap: false }
    const { container, rerender } = render(<ChecklistSidebarItem {...props} />, { wrapper: MemoryRouter })
    expect(container.querySelector('[data-slot="checklist-item-attention"]')!.textContent).toBe('Awaiting you')
    // Focus reads the description, browse mode the visible line: each hears the status once.
    expect(rowTitle(container).status).toBe('Awaiting you')

    rerender(<ChecklistSidebarItem {...props} running />)
    expect(container.querySelector('[data-slot="checklist-item-attention"]')!.textContent).toBe('Awaiting you')
    expect(screen.getByText('Awaiting you', { selector: '[data-slot="checklist-item-attention"] span' }).hasAttribute('aria-hidden')).toBe(false)
    expect(rowTitle(container).status).toBe('Awaiting you · work is running')

    rerender(<ChecklistSidebarItem {...props} item={{ ...waiting, done: true }} />)
    expect(container.querySelector('[data-slot="checklist-item-attention"]')).toBeNull()
  })

  it('shimmers the title of a working item and keeps phone reorder mode handles in their own slot', () => {
    const { container, rerender } = render(<ChecklistSidebarItem
      item={item}
      onRequestRemoval={vi.fn()}
      startingGap={false}
      running
    />, { wrapper: MemoryRouter })
    expect(container.querySelector('[data-slot="checklist-item-title"]')!.classList.contains('shimmer')).toBe(true)
    expect(rowTitle(container).status).toBe('Working')

    rerender(<ChecklistSidebarItem
      item={item}
      onRequestRemoval={vi.fn()}
      startingGap={false}
      reordering
      orderControl={<button type="button">Reorder {item.title}</button>}
    />)
    expect(container.querySelector('[data-slot="checklist-item-title"]')!.classList.contains('checklist-shimmer')).toBe(false)
    expect(screen.getByRole('button', { name: `Reorder ${item.title}` }).closest('[data-slot="checklist-item-reorder"]')!.className).not.toContain('absolute')
  })

  it('uses a touch hold on the title to enter reorder mode', () => {
    vi.useFakeTimers()
    try {
      const onToggleReordering = vi.fn()
      render(<ChecklistSidebarItem
        item={item}
        onRequestRemoval={vi.fn()}
        startingGap={false}
        onToggleReordering={onToggleReordering}
      />, { wrapper: MemoryRouter })
      const title = document.querySelector<HTMLElement>('[data-slot="checklist-item-plain"]')!
      expect(fireEvent.keyDown(title, { key: 'ArrowDown' })).toBe(true)
      expect(fireEvent.keyDown(title, { key: 'Enter', shiftKey: true })).toBe(true)
      expect(fireEvent.contextMenu(title, { button: 2 })).toBe(true)
      fireEvent.pointerDown(title, { button: 0, pointerType: 'mouse' })
      act(() => vi.advanceTimersByTime(450))
      fireEvent.pointerUp(title, { pointerType: 'mouse' })
      expect(onToggleReordering).not.toHaveBeenCalled()

      fireEvent.pointerDown(title, { button: 0, pointerType: 'touch' })
      fireEvent.scroll(document.body)
      act(() => vi.advanceTimersByTime(450))
      fireEvent.pointerUp(title, { pointerType: 'touch' })
      expect(onToggleReordering).not.toHaveBeenCalled()

      fireEvent.pointerDown(title, { button: 0, pointerType: 'touch' })
      const contextMenu = new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'touch' })
      expect(fireEvent(title, contextMenu)).toBe(false)
      expect(onToggleReordering).not.toHaveBeenCalled()
      act(() => vi.advanceTimersByTime(450))
      fireEvent.pointerUp(title, { pointerType: 'touch' })
      fireEvent.click(title, { detail: 1 })
      expect(onToggleReordering).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps confirmation and start-task actions separate', () => {
    const props = {
      item,
      onRequestRemoval: vi.fn(),
      onStartGap: vi.fn(),
    }
    const { container, rerender } = render(<ChecklistSidebarItem {...props} startingGap={false} />, { wrapper: MemoryRouter })

    expect(screen.queryByRole('img', { name: 'Open' })).toBeNull()
    fireEvent.keyDown(screen.getByRole('button', { name: `Actions for ${item.title}` }), { key: 'Enter' })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    expect(screen.getByRole('alertdialog', { name: 'Remove this item?' })).toBeTruthy()
    expect(props.onRequestRemoval).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }))
    expect(props.onRequestRemoval).not.toHaveBeenCalled()
    expect(props.onStartGap).toHaveBeenCalledOnce()

    rerender(<ChecklistSidebarItem {...props} startingGap />)
    const starting = screen.getByRole('button', { name: 'Starting…' }) as HTMLButtonElement
    expect(starting.disabled).toBe(true)

    rerender(<ChecklistSidebarItem {...props} item={{ ...item, done: true }} startingGap={false} />)
    expect(rowTitle(container).status).toBe('Done')
    expect(screen.queryByRole('button', { name: 'Start task' })).toBeNull()
  })

  it('paints exactly one title on a row with no status line whose item title and PR title differ', () => {
    const row: WhatsLeftItem = { id: 'mine-debug', title: taskTitle, done: false, mine: true }
    const { container, rerender } = renderRow(row)

    expect(container.querySelector('[data-slot="goal-routine-item-state"]')).toBeNull()
    expect(container.querySelector('[data-slot="checklist-item-attention"]')).toBeNull()
    expect(titleNodes(container)).toHaveLength(1)
    expect(container.querySelectorAll('[data-slot="checklist-item-title"]')).toHaveLength(1)
    const expand = titleNodes(container)[0]!
    expect(expand.className).toContain('relative')
    expect(expand.textContent).toBe(taskTitle)
    expect(expand.getAttribute('title')).toBe(taskTitle)
    expect(screen.getByRole('link').textContent).toBe('#22948')

    rerender(
      <StrictMode>
        <MemoryRouter>
          <ChecklistSidebarItem
            item={{ ...row, title: prTitle }}
            onRequestRemoval={vi.fn()}
            startingGap={false}
            chips={<ChecklistQuickChips title={prTitle} pr={linkedPr} prStatus="open" remaining={1} />}
          />
        </MemoryRouter>
      </StrictMode>,
    )
    expect(titleNodes(container)).toHaveLength(1)
    expect(container.querySelectorAll('[data-slot="checklist-item-title"]')).toHaveLength(1)
    expect(titleNodes(container)[0]?.textContent).toBe(prTitle)
    expect(screen.queryByText(taskTitle)).toBeNull()
  })

  it('keeps a single title after a goal switch replaces the row', () => {
    const first: WhatsLeftItem = { id: 'a', title: 'Review PR 23632: bump OpenAI', done: false }
    const { container, rerender } = renderRow(first)
    expect(titleNodes(container)[0]?.textContent).toBe(first.title)

    const next: WhatsLeftItem = { id: 'b', title: taskTitle, done: false, mine: true }
    rerender(
      <StrictMode>
        <MemoryRouter>
          <ChecklistSidebarItem
            item={next}
            onRequestRemoval={vi.fn()}
            startingGap={false}
          />
        </MemoryRouter>
      </StrictMode>,
    )
    expect(titleNodes(container)).toHaveLength(1)
    expect(titleNodes(container)[0]?.textContent).toBe(taskTitle)
    expect(screen.queryByText(first.title)).toBeNull()
  })

  describe('a brief’s action items (#2616 item-ebb93d)', () => {
    const scope = { workspaceId: 'ws', goalId: 'notes' }
    const brief = (id: string, title: string, due: string | undefined, state: 'open' | 'done' = 'open') => ({
      id, title, state, routineId: 'job:brief', messageId: 'brief-2', evidence: 'Listed unchecked',
      ...(due ? { due } : {}), source: 'notes/2026-11-28.md', owner: 'me',
      ...(state === 'done' ? { doneAt: '2026-12-03T07:45:00.000Z' } : {}),
    })
    const goal = (routineItems: ReturnType<typeof brief>[]) => ({ title: 'Track personal tasks with daily briefs', routineItems })

    it('keeps the checklist open while the brief lists open items', () => {
      const items = deriveWhatsLeftItems(goal([
        brief('a', 'Finish the API contract tests', '2026-12-03'),
        brief('b', 'Renew the library card', undefined, 'done'),
      ]), [], undefined, scope)
      expect(items.filter((entry) => !entry.done).map((entry) => entry.title)).toEqual(['Finish the API contract tests'])
      expect(items[0]?.sourceHref).toBe('/ws/ws/goals/notes#message-brief-2')
    })

    it('renders one title, the due or overdue chip and a source link', () => {
      const [row] = deriveWhatsLeftItems(goal([brief('a', 'Finish the API contract tests', '2000-01-01')]), [], undefined, scope)
      render(<ChecklistSidebarItem item={row!} onRequestRemoval={vi.fn()} startingGap={false} />, { wrapper: MemoryRouter })
      expect(screen.getAllByText('Finish the API contract tests')).toHaveLength(1)
      const chip = document.querySelector('[data-slot="goal-checklist-due"]')!
      expect(chip.getAttribute('data-due')).toBe('overdue')
      expect(chip.textContent).toMatch(/^Overdue · /)
      expect(chip.parentElement!.textContent).not.toMatch(/\bOpen\b/)
      const source = screen.getByRole('link', { name: 'Source' })
      expect(source.getAttribute('href')).toBe('/ws/ws/goals/notes#message-brief-2')
      expect(source.getAttribute('title')).toBe('notes/2026-11-28.md')
      cleanup()
      render(<ChecklistDueChip due="2026-12-04" today="2026-12-04" />)
      expect(screen.getByText('Due today').getAttribute('data-due')).toBe('today')
    })

    it('puts overdue, then due today, first and leaves a placed row where the user put it', () => {
      const rows = [
        { id: 'mine', title: 'Mine' },
        { id: 'later', title: 'Later', routine: { due: '2026-12-20' } },
        { id: 'today', title: 'Today', routine: { due: '2026-12-04' } },
        { id: 'late', title: 'Late', routine: { due: '2026-11-11' } },
        { id: 'placed', title: 'Placed late', routine: { due: '2026-11-01' } },
      ]
      expect(dueFirst(rows, undefined, '2026-12-04').map((row) => row.id)).toEqual(['placed', 'late', 'today', 'mine', 'later'])
      expect(dueFirst(rows, ['mine', 'placed'], '2026-12-04').map((row) => row.id)).toEqual(['late', 'today', 'mine', 'later', 'placed'])
    })
  })
})

describe('checklist title layout (headless Chromium)', () => {
  it('keeps one non-overlapping title per row at desktop and phone sizes', async () => {
    const { spawnSync } = await import('node:child_process')
    const { mkdirSync, mkdtempSync, writeFileSync, existsSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    // Inside a cezar task the screenshots land in its Assets; on CI a temp dir holds them.
    const artifacts = process.env.CEZ_ARTIFACTS_DIR || mkdtempSync(join(tmpdir(), 'cez-checklist-titles-'))
    mkdirSync(artifacts, { recursive: true })
    const htmlPath = join(artifacts, 'checklist-title-fixture.html')
    writeFileSync(htmlPath, checklistTitleFixtureHtml())
    const chrome = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
    ].find((bin) => existsSync(bin))
    expect(chrome).toBeTruthy()

    for (const [name, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]] as const) {
      const shot = join(artifacts, `checklist-titles-${name}.png`)
      const ran = spawnSync(chrome!, [
        '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
        // Ubuntu runners block the unprivileged user namespaces Chrome's sandbox needs.
        ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
        `--window-size=${width},${height}`,
        `--screenshot=${shot}`,
        '--virtual-time-budget=4000',
        '--dump-dom',
        `file://${htmlPath}`,
      ], { encoding: 'utf8', timeout: 30_000 })
      expect(ran.status, ran.stderr).toBe(0)
      const report = /data-title-check="([^"]+)"/.exec(ran.stdout)?.[1]
      expect(report, ran.stdout.slice(-1500)).toBe('ok')
      expect(existsSync(shot)).toBe(true)
    }
  }, 60_000)
})

function checklistTitleFixtureHtml(): string {
  const rows = [
    { id: '1', title: 'Review PR 23632: bump OpenAI SDK', status: 'Review pending', chip: '#23632' },
    { id: '2', title: 'Review PR 2930: check that permissions', status: 'Approved', chip: '#2930' },
    { id: '3', title: 'How should I handle the re-review?', status: 'Awaiting you', chip: '#23632', decision: true },
    { id: '4', title: 'How should I post your review on PR 2930?', status: 'Awaiting you', chip: '#2930', decision: true },
    { id: '5', from: 'review shared customer authentication', title: 'Add shared customer authentication helpers', chip: '#22426' },
    { id: '6', from: 'review plugin debug mode', title: 'plugin debug mode', chip: '#22948' },
    { id: '7', from: 'review deprecated override warnings', title: 'warn extensions whose override is deprecated', chip: '#23331' },
    { id: '8', from: 'review webhook enqueue', title: 'stop the webhook enqueue from dropping', chip: '#23579' },
  ]
  const rowHtml = rows.map((row) => `
    <div data-slot="whats-left-item-${row.id}" class="row">
      <div class="card">
        <div class="title-line" data-slot="checklist-item-title-line">
          <span class="dot"></span>
          <button type="button" data-slot="checklist-item-expand" class="expand" title="${escapeHtml(row.title)}">
            <span data-slot="checklist-item-title" class="title">${escapeHtml(row.title)}</span>
          </button>
        </div>
        ${row.status ? `<div class="status" data-slot="goal-routine-item-state">${escapeHtml(row.status)}${row.decision ? ' <a class="decision" href="#">Open decision</a>' : ''}</div>` : ''}
        <div class="chips" data-slot="goal-checklist-quick-chips"><a class="chip" href="#">${escapeHtml(row.chip)}</a>+1</div>
      </div>
    </div>`).join('')
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"/>
<title>Checklist</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #141414; color: #f4f4f5; font: 14px/1.4 ui-sans-serif, system-ui, sans-serif; }
  .list { width: 320px; padding: 16px; }
  h3 { margin: 0 0 8px; font-size: 12px; font-weight: 600; color: #a1a1aa; }
  .row { margin: 0 0 4px; }
  .card { position: relative; display: flex; flex-direction: column; gap: 2px; padding: 6px 8px 6px 0; }
  .title-line { display: flex; min-width: 0; align-items: center; gap: 6px; }
  .dot { width: 12px; height: 12px; margin: 9px; border: 2px solid #71717a; border-radius: 99px; flex: none; }
  .expand {
    position: relative; min-width: 0; flex: 1; margin: 0; padding: 0; border: 0;
    background: transparent; color: inherit; font: inherit; text-align: left; line-height: 20px;
  }
  .expand::after { content: ""; position: absolute; inset: 0; border-radius: 8px; }
  .title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .status { position: relative; z-index: 10; margin-left: 36px; color: #a1a1aa; font-size: 12px; }
  .decision { color: inherit; }
  .chips { position: relative; z-index: 10; margin-left: 36px; display: flex; align-items: center; gap: 4px; font-size: 12px; color: #a1a1aa; }
  .chip { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border: 1px solid #3f3f46; border-radius: 999px; color: inherit; text-decoration: none; font-family: ui-monospace, monospace; }
</style>
</head>
<body>
  <div class="list">
    <h3>Checklist <span>8 left</span></h3>
    ${rowHtml}
  </div>
  <script>
    const rows = ${JSON.stringify(rows)};
    // Same update the live row does: task/prompt title is replaced by the PR title.
    for (const row of rows) {
      if (!row.from) continue;
      const node = document.querySelector('[data-slot="whats-left-item-' + row.id + '"] [data-slot="checklist-item-title"]');
      if (node) node.textContent = row.title;
    }
    const problems = [];
    for (const row of document.querySelectorAll('[data-slot^="whats-left-item-"]')) {
      const expands = row.querySelectorAll('[data-slot="checklist-item-expand"]');
      const titles = row.querySelectorAll('[data-slot="checklist-item-title"]');
      if (expands.length !== 1 || titles.length !== 1) {
        problems.push(row.getAttribute('data-slot') + ' titles=' + titles.length + ' expands=' + expands.length);
        continue;
      }
      const after = getComputedStyle(expands[0], '::after').content;
      if (after && after !== '""' && after !== "''" && after !== 'none') {
        problems.push(row.getAttribute('data-slot') + ' after=' + after);
      }
      const box = titles[0].getBoundingClientRect();
      const others = [...document.querySelectorAll('[data-slot="checklist-item-title"]')].filter((node) => node !== titles[0]);
      for (const other of others) {
        const b = other.getBoundingClientRect();
        const overlap = !(box.right <= b.left || box.left >= b.right || box.bottom <= b.top || box.top >= b.bottom);
        if (overlap) problems.push(row.getAttribute('data-slot') + ' overlaps ' + other.textContent);
      }
    }
    document.body.dataset.titleCheck = problems.length ? problems.join('|') : 'ok';
  </script>
</body></html>`
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
}
