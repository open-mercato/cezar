import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DesignApp,
  enqueueIframeBoot,
  findDesignEntry,
  FRAME_BREATHING_PX,
  isHeightOnlyOverlayResize,
  isTrustedDesignMessage,
  measureFrameExtent,
  OVERLAY_BREATHING_PX,
  resetIframeBootQueue,
  shouldSuppressOverlayResize,
} from '../design/app'
import { installInlineStorage } from '../design/frame'
import type { DesignScenarioModule } from '../design/types'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './components/ui/dialog'
import mergeBoxScenarios from './routes/github/github-merge-box.scenarios'

describe('design frame height messages', () => {
  it('trusts only messages from the design server origin', () => {
    expect(isTrustedDesignMessage({ origin: 'http://127.0.0.1:4100' }, 'http://127.0.0.1:4100')).toBe(true)
    expect(isTrustedDesignMessage({ origin: 'https://evil.example' }, 'http://127.0.0.1:4100')).toBe(false)
    expect(isTrustedDesignMessage({ origin: 'null' }, 'http://127.0.0.1:4100')).toBe(false)
  })
})

describe('DesignApp', () => {
  afterEach(() => {
    cleanup()
    resetIframeBootQueue()
    window.localStorage.clear()
    window.history.replaceState({}, '', '/')
  })

  it('registers an empty window.__cezDesign when a matched module has scenarios: [] in frame mode', async () => {
    delete (window as { __cezDesign?: unknown }).__cezDesign
    window.history.replaceState({}, '', '/design/index.html?mode=frame&component=EmptyWidget')
    render(<DesignApp modules={[{ component: 'EmptyWidget', scenarios: [] }]} />)
    await waitFor(() => expect(window.__cezDesign).toBeDefined())
    expect(window.__cezDesign?.list()).toEqual([])
    expect(window.__cezDesign?.loadError).toBeUndefined()
  })

  it('defaults gallery view to one width and switches to all widths on click', async () => {
    window.history.replaceState({}, '', '/design/index.html?component=SampleBox')
    render(
      <DesignApp
        modules={[
          {
            component: 'SampleBox',
            widths: [375, 768, 1280],
            themes: ['dark', 'light'],
            scenarios: [{ id: 'ready', label: 'Ready', render: () => <div>ok</div> }],
          },
        ]}
      />,
    )
    await waitFor(() => expect(screen.getByRole('button', { name: '768px' }).getAttribute('aria-pressed')).toBe('true'))
    await waitFor(() => expect(window.location.search).toContain('scenario=ready'))
    expect(screen.getByRole('button', { name: 'All widths' }).getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: 'All widths' }))
    expect(screen.getByRole('button', { name: 'All widths' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('dark · 375px')).toBeTruthy()
    expect(screen.getByText('dark · 1280px')).toBeTruthy()
  })

  it('keeps warm-up concurrency at 1 after StrictMode cleanup and lifts to 4 only after a frame finishes', () => {
    resetIframeBootQueue()
    const started: number[] = []
    const r1 = enqueueIframeBoot(() => started.push(1))
    const r2 = enqueueIframeBoot(() => started.push(2))
    const r3 = enqueueIframeBoot(() => started.push(3))
    const r4 = enqueueIframeBoot(() => started.push(4))
    const r5 = enqueueIframeBoot(() => started.push(5))
    expect(started).toEqual([1])

    // Effect cleanup before load (didFinish = false) must NOT lift the warm-up cap.
    r1(false)
    expect(started).toEqual([1, 2])

    // Once a frame actually finishes (didFinish = true), concurrency lifts to 4.
    r2(true)
    expect(started).toEqual([1, 2, 3, 4, 5])

    r3(true)
    r4(true)
    r5(true)
    resetIframeBootQueue()
  })

  it('opens the component index with nothing compiled, then lazy-loads a ⌘K pick and pushes the address', async () => {
    window.history.replaceState({}, '', '/design/index.html?widths=375,768&themes=dark')
    const loadAlpha = vi.fn(async () => ({
      component: 'AlphaBox',
      scenarios: [
        { id: 'ready', label: 'Ready', render: () => <div>alpha</div> },
        { id: 'empty', label: 'Empty', render: () => <div>empty</div> },
      ],
    }))
    const loadBeta = vi.fn(async () => ({
      component: 'BetaCard',
      scenarios: [{ id: 'default', label: 'Default', render: () => <div>beta</div> }],
    }))
    const historyLength = window.history.length

    render(
      <DesignApp
        entries={[
          { component: 'AlphaBox', scenarioCount: 2, scenarios: [{ id: 'ready', label: 'Ready' }, { id: 'empty', label: 'Empty' }], load: loadAlpha },
          { component: 'BetaCard', scenarioCount: 1, scenarios: [{ id: 'default', label: 'Default' }], load: loadBeta },
        ]}
      />,
    )

    // No component in the URL: the index lists every component unloaded, and ⌘K searches them.
    const index = await screen.findByRole('textbox', { name: 'Search the component index' })
    expect(index).toBeTruthy()
    expect(document.querySelectorAll('[data-slot="design-index-card"]')).toHaveLength(2)
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const listbox = await screen.findByRole('listbox')
    expect(listbox.textContent).toContain('AlphaBox')
    expect(listbox.textContent).toContain('BetaCard')
    expect(loadAlpha).not.toHaveBeenCalled()
    expect(loadBeta).not.toHaveBeenCalled()

    // Typing a scenario label finds it across components without importing anything.
    fireEvent.change(screen.getByRole('textbox', { name: 'Search components' }), { target: { value: 'empty' } })
    const hit = screen.getAllByRole('option').find((o) => o.textContent?.includes('Empty'))
    expect(hit?.textContent).toContain('AlphaBox')
    expect(loadAlpha).not.toHaveBeenCalled()

    fireEvent.click(hit!)
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Empty' })).toBeTruthy())
    expect(loadAlpha).toHaveBeenCalledTimes(1)
    expect(loadBeta).not.toHaveBeenCalled()
    expect(new URLSearchParams(window.location.search).get('component')).toBe('AlphaBox')
    expect(new URLSearchParams(window.location.search).get('scenario')).toBe('empty')
    expect(new URLSearchParams(window.location.search).get('widths')).toBe('375,768')
    expect(window.history.length).toBeGreaterThan(historyLength)
    // Frames mount through the boot queue, which may lag the heading by a tick.
    await waitFor(() => expect(screen.getAllByTitle(/AlphaBox — Empty/)[0]?.getAttribute('src')).toContain('mode=frame'))

    // `[` steps to the previous scenario.
    fireEvent.keyDown(window, { key: '[' })
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('scenario')).toBe('ready'))
  })

  const indexEntries = () => [
    { component: 'MergeBox', file: 'routes/github/merge-box.scenarios.tsx', tags: ['card', 'button'], scenarioCount: 1, load: async () => ({ component: 'MergeBox', scenarios: [{ id: 'ready', label: 'Ready', render: () => <div>merge</div> }] }) },
    { component: 'StatusChip', file: 'routes/github/status-chip.scenarios.tsx', tags: ['badge', 'status'], scenarioCount: 1, load: async () => ({ component: 'StatusChip', scenarios: [{ id: 'open', label: 'Open', render: () => <div>chip</div> }] }) },
    { component: 'NewTaskDialog', file: 'routes/tasks/new-task-dialog.scenarios.tsx', tags: ['dialog', 'form'], scenarioCount: 1, load: async () => ({ component: 'NewTaskDialog', scenarios: [{ id: 'empty', label: 'Empty form', render: () => <div>dialog</div> }] }) },
  ]
  const cardNames = () => [...document.querySelectorAll('[data-slot="design-index-card"] .truncate')].map((n) => n.textContent)

  it('filters the index by category, tag and search, and comes back to the same filters from a component', async () => {
    window.history.replaceState({}, '', '/design/index.html')
    render(<DesignApp entries={indexEntries()} />)
    await screen.findByRole('textbox', { name: 'Search the component index' })
    expect(cardNames()).toEqual(['MergeBox', 'StatusChip', 'NewTaskDialog'])
    expect(screen.getByRole('region', { name: 'github' })).toBeTruthy()

    fireEvent.click(within(screen.getByRole('group', { name: 'Tags' })).getByRole('button', { name: /^status/ }))
    expect(cardNames()).toEqual(['StatusChip'])
    expect(new URLSearchParams(window.location.search).get('tags')).toBe('status')
    expect(document.querySelector('[data-slot="design-index-cli"]')?.textContent).toBe('npm run design -- --tag status --sheet status.png --no-open')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

    fireEvent.click(within(screen.getByRole('group', { name: 'Category' })).getByRole('button', { name: /^tasks/ }))
    expect(cardNames()).toEqual(['NewTaskDialog'])
    fireEvent.click(within(screen.getByRole('group', { name: 'Category' })).getByRole('button', { name: /^all/ }))
    // A tag outside the top row is one click away, and a search word matches a tag's start.
    fireEvent.change(screen.getByRole('textbox', { name: 'Search the component index' }), { target: { value: 'dia' } })
    expect(cardNames()).toEqual(['NewTaskDialog'])
    fireEvent.click(screen.getByRole('button', { name: 'All 25 tags' }))
    expect(document.querySelector('[data-slot="design-index-all-tags"]')?.textContent).toContain('markdown')

    fireEvent.click(document.querySelector('[data-slot="design-index-card"]')!)
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('component')).toBe('NewTaskDialog'))
    expect(new URLSearchParams(window.location.search).get('q')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('q')).toBe('dia'))
    expect(new URLSearchParams(window.location.search).get('component')).toBeNull()
    expect(cardNames()).toEqual(['NewTaskDialog'])

    // A reload without filters in the URL restores the last ones.
    cleanup()
    window.history.replaceState({}, '', '/design/index.html')
    render(<DesignApp entries={indexEntries()} />)
    expect(((await screen.findByRole('textbox', { name: 'Search the component index' })) as HTMLInputElement).value).toBe('dia')
  })

  it('restores the filters of the index address Back returns to, and keeps search out of the CLI line', async () => {
    window.history.replaceState({}, '', '/design/index.html')
    render(<DesignApp entries={indexEntries()} />)
    const search = await screen.findByRole('textbox', { name: 'Search the component index' })
    expect(window.__cezDesign?.entries?.()[0]).toMatchObject({ component: 'MergeBox', category: 'github', tags: ['card', 'button'] })

    // The CLI has no search: no line while only a search narrows, a note beside filters.
    fireEvent.change(search, { target: { value: 'chip' } })
    expect(document.querySelector('[data-slot="design-index-cli"]')).toBeNull()
    fireEvent.click(within(screen.getByRole('group', { name: 'Tags' })).getByRole('button', { name: /^status/ }))
    expect(document.querySelector('[data-slot="design-index-cli-note"]')?.textContent).toBe('search not included')

    // A link's unknown category and tags leave the URL once, at mount.
    cleanup()
    window.history.replaceState({}, '', '/design/index.html?category=nope&tags=status,widget')
    render(<DesignApp entries={indexEntries()} />)
    await screen.findByRole('textbox', { name: 'Search the component index' })
    await waitFor(() => expect(window.location.search).toBe('?tags=status'))
    expect(cardNames()).toEqual(['StatusChip'])

    // Leave for a component, then Back to a bare index address: its (empty) filters, not the last ones.
    window.history.pushState({}, '', '/design/index.html?category=tasks&tags=widget')
    fireEvent(window, new PopStateEvent('popstate'))
    await waitFor(() => expect(cardNames()).toEqual(['NewTaskDialog']))
    expect((screen.getByRole('textbox', { name: 'Search the component index' }) as HTMLInputElement).value).toBe('')
    window.history.pushState({}, '', '/design/index.html')
    fireEvent(window, new PopStateEvent('popstate'))
    await waitFor(() => expect(cardNames()).toEqual(['MergeBox', 'StatusChip', 'NewTaskDialog']))
  })

  it('filters the phone index through a sheet applied on tap, with removable pills', async () => {
    const originalMatchMedia = window.matchMedia
    window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
    try {
      window.history.replaceState({}, '', '/design/index.html')
      render(<DesignApp entries={indexEntries()} />)
      await screen.findByRole('textbox', { name: 'Search the component index' })
      const rows = () => document.querySelectorAll('[data-slot="design-index-row"]').length
      expect(rows()).toBe(3)

      fireEvent.click(document.querySelector('[data-slot="design-index-filter"]')!)
      const sheet = screen.getByRole('dialog', { name: 'Filter components' })
      fireEvent.click(within(within(sheet).getByRole('group', { name: 'Category' })).getByRole('button', { name: /^github/ }))
      expect(within(sheet).getByRole('button', { name: 'Show 2 components' })).toBeTruthy()
      fireEvent.click(within(within(sheet).getByRole('group', { name: 'Display' })).getByRole('button', { name: /^badge/ }))
      // Nothing applies until the button: the list behind the sheet is unchanged.
      expect(rows()).toBe(3)
      fireEvent.click(within(sheet).getByRole('button', { name: 'Show 1 component' }))
      expect(screen.queryByRole('dialog', { name: 'Filter components' })).toBeNull()
      expect(rows()).toBe(1)
      expect(document.querySelector('[data-slot="design-index-filter"]')?.textContent).toContain('2')

      fireEvent.click(screen.getByRole('button', { name: 'Remove in github' }))
      expect(rows()).toBe(1)
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
      expect(rows()).toBe(3)

      // The sheet is modal: focus moves in, Tab wraps inside it, Escape closes it and returns focus.
      const filterButton = document.querySelector<HTMLButtonElement>('[data-slot="design-index-filter"]')!
      fireEvent.click(filterButton)
      const modal = screen.getByRole('dialog', { name: 'Filter components' })
      expect(modal.getAttribute('aria-modal')).toBe('true')
      expect(document.activeElement).toBe(modal)
      const apply = within(modal).getByRole('button', { name: /^Show/ })
      apply.focus()
      fireEvent.keyDown(apply, { key: 'Tab' })
      expect(modal.contains(document.activeElement)).toBe(true)
      expect(document.activeElement).not.toBe(apply)
      fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(apply)
      fireEvent.keyDown(apply, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: 'Filter components' })).toBeNull()
      expect(document.activeElement).toBe(filterButton)

      // ⌘K inside the sheet stays there: no switcher opens over it, and focus does not leave.
      fireEvent.click(filterButton)
      const kSheet = screen.getByRole('dialog', { name: 'Filter components' })
      fireEvent.keyDown(kSheet, { key: 'k', metaKey: true })
      expect(screen.queryByRole('listbox')).toBeNull()
      expect(document.activeElement).toBe(kSheet)
      fireEvent.keyDown(kSheet, { key: 'Escape' })

      // Reset keeps focus inside the sheet, so Escape still closes it.
      fireEvent.click(filterButton)
      const resetSheet = screen.getByRole('dialog', { name: 'Filter components' })
      const reset = within(resetSheet).getByRole('button', { name: 'Reset' }) as HTMLButtonElement
      expect(reset.disabled).toBe(true)
      fireEvent.click(within(within(resetSheet).getByRole('group', { name: 'Category' })).getByRole('button', { name: /^github/ }))
      expect(reset.disabled).toBe(false)
      reset.focus()
      fireEvent.click(reset)
      expect(reset.isConnected && reset.disabled).toBe(true)
      expect(document.activeElement).toBe(resetSheet)
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: 'Filter components' })).toBeNull()
      expect(document.activeElement).toBe(filterButton)

      // ⌘K works from the phone index too, pinned to the top of the screen.
      fireEvent.keyDown(window, { key: 'k', metaKey: true })
      expect((await screen.findByRole('listbox')).textContent).toContain('MergeBox')
      expect(document.querySelector('[data-slot="design-switcher"]')?.parentElement?.className).toContain('fixed')
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())

      // No match: one tap clears the search and filters.
      fireEvent.change(screen.getByRole('textbox', { name: 'Search the component index' }), { target: { value: 'zzzz' } })
      expect(rows()).toBe(0)
      fireEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }))
      expect(rows()).toBe(3)

      // Cancel keeps the filters as they were.
      fireEvent.click(document.querySelector('[data-slot="design-index-filter"]')!)
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Filter components' })).getByRole('button', { name: /^tasks/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(rows()).toBe(3)

      fireEvent.click(document.querySelector('[data-slot="design-index-row"]')!)
      await waitFor(() => expect(document.querySelector('[data-slot="design-phone"]')).toBeTruthy())
      fireEvent.click(screen.getByRole('button', { name: 'All' }))
      await waitFor(() => expect(document.querySelector('[data-slot="design-index-phone"]')).toBeTruthy())
    } finally {
      window.matchMedia = originalMatchMedia
    }
  })

  const groupedModule = (): DesignScenarioModule => ({
    component: 'GroupBox',
    widths: [375],
    themes: ['dark'],
    scenarios: [
      { id: 'ready', label: 'Ready to go', group: 'Ready', render: () => <div>ready</div> },
      { id: 'blocked', label: 'Blocked by review', group: 'Blocked', render: () => <div>blocked</div> },
      { id: 'no-checks', label: 'No checks', group: 'Ready', render: () => <div>no checks</div> },
      { id: 'conflicts', label: 'Has conflicts', group: 'Blocked', render: () => <div>conflicts</div> },
      { id: 'merged', label: 'Merged', group: 'Done', render: () => <div>merged</div> },
      { id: 'stray', label: 'Stray one', render: () => <div>stray</div> },
    ],
  })
  const sidebar = () => screen.getByRole('complementary', { name: 'Scenarios' })
  const groupHeads = () => [...sidebar().querySelectorAll('[data-slot="design-scenario-group"] > div > button[aria-expanded]')].map((b) => b.textContent)

  it('groups scenarios in the sidebar, collapses a group across reloads, and stacks one group from its address', async () => {
    window.history.replaceState({}, '', '/design/index.html?component=GroupBox')
    render(<DesignApp modules={[groupedModule()]} />)
    await waitFor(() => expect(window.location.search).toContain('scenario=ready'))
    // First-use order, Other last, with counts.
    expect(groupHeads()).toEqual(['Ready2', 'Blocked2', 'Done1', 'Other1'])
    // [ ] follow the sidebar's grouped order: ready → no-checks, not the declared blocked.
    fireEvent.keyDown(window, { key: ']' })
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('scenario')).toBe('no-checks'))
    expect(screen.getByRole('button', { name: /Ready ›\s*No checks/ })).toBeTruthy()

    const blocked = within(sidebar()).getByRole('button', { name: /^Blocked\s*2$/ })
    fireEvent.click(blocked)
    expect(blocked.getAttribute('aria-expanded')).toBe('false')
    expect(within(sidebar()).queryByRole('button', { name: /Has conflicts/ })).toBeNull()
    cleanup()
    render(<DesignApp modules={[groupedModule()]} />)
    await waitFor(() => expect(within(sidebar()).getByRole('button', { name: /^Blocked\s*2$/ }).getAttribute('aria-expanded')).toBe('false'))

    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Show all Done' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('group')).toBe('done'))
    expect(new URLSearchParams(window.location.search).get('scenario')).toBe('all')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Done 1 scenarios')
    expect(document.querySelector('[data-slot="design-scenario-switcher"]')?.textContent).toContain('All Done')
    // All scenarios stacks every group under its heading, in order.
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'All scenarios' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('group')).toBeNull())
    expect([...document.querySelectorAll('[data-slot="design-group-heading"]')].map((h) => h.textContent)).toEqual(['Ready · 2', 'Blocked · 2', 'Done · 1', 'Other · 1'])
  })

  it('finds a group from ⌘K and shows groups in the / scenario switcher', async () => {
    window.history.replaceState({}, '', '/design/index.html?component=GroupBox&scenario=ready')
    render(<DesignApp modules={[groupedModule()]} />)
    await screen.findByRole('complementary', { name: 'Scenarios' })
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByRole('textbox', { name: 'Search components' }), { target: { value: 'block' } })
    const groupRow = await waitFor(() => document.querySelector('[data-slot="design-switcher-group"]')!)
    expect(groupRow.textContent).toContain('All Blocked')
    expect(screen.getByRole('listbox').textContent).toContain('GroupBox › Blocked')
    fireEvent.click(groupRow)
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('group')).toBe('blocked'))

    fireEvent.keyDown(window, { key: '/' })
    const list = await screen.findByRole('listbox')
    expect([...list.querySelectorAll('.uppercase')].map((h) => h.textContent)).toEqual(['Ready · 2', 'Blocked · 2', 'Done · 1', 'Other · 1'])
    // Typing a group's name keeps all of its scenarios.
    fireEvent.change(screen.getByRole('textbox', { name: 'Search scenarios' }), { target: { value: 'done' } })
    expect(screen.getByRole('listbox').textContent).toContain('Merged')
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: /Merged/ }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('scenario')).toBe('merged'))
    expect(new URLSearchParams(window.location.search).get('group')).toBeNull()
  })

  it('opens the best-matching scenario, never a whole group, on Enter in the / switcher', async () => {
    window.history.replaceState({}, '', '/design/index.html?component=GroupBox&scenario=all&group=done')
    render(<DesignApp modules={[groupedModule()]} />)
    await screen.findByRole('complementary', { name: 'Scenarios' })
    const address = () => new URLSearchParams(window.location.search)
    const enter = (query: string) => {
      fireEvent.keyDown(window, { key: '/' })
      const input = screen.getByRole('textbox', { name: 'Search scenarios' })
      if (query) fireEvent.change(input, { target: { value: query } })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    // No query: the first scenario, not "All Ready".
    enter('')
    await waitFor(() => expect(address().get('scenario')).toBe('ready'))
    expect(address().get('group')).toBeNull()
    // A scenario query: that scenario, and no group row competing for it.
    fireEvent.keyDown(window, { key: '/' })
    fireEvent.change(screen.getByRole('textbox', { name: 'Search scenarios' }), { target: { value: 'conflicts' } })
    expect(document.querySelector('[data-slot="design-switcher-group"]')).toBeNull()
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search scenarios' }), { key: 'Enter' })
    await waitFor(() => expect(address().get('scenario')).toBe('conflicts'))
    expect(address().get('group')).toBeNull()
    // A group's name: Enter still opens its first scenario; ArrowUp reaches "All Blocked".
    enter('blocked')
    await waitFor(() => expect(address().get('scenario')).toBe('blocked'))
    fireEvent.keyDown(window, { key: '/' })
    const input = screen.getByRole('textbox', { name: 'Search scenarios' })
    fireEvent.change(input, { target: { value: 'blocked' } })
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(address().get('group')).toBe('blocked'))
    expect(address().get('scenario')).toBe('all')
  })

  it('groups the phone scenario sheet and names the group above the scenario', async () => {
    const originalMatchMedia = window.matchMedia
    window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
    try {
      // A group address lands on the group's first scenario: the phone shows one at a time.
      window.history.replaceState({}, '', '/design/index.html?component=GroupBox&scenario=all&group=blocked')
      render(<DesignApp modules={[groupedModule()]} />)
      await waitFor(() => expect(new URLSearchParams(window.location.search).get('scenario')).toBe('blocked'))
      const open = document.querySelector<HTMLButtonElement>('[data-slot="design-sheet-open"]')!
      expect(open.textContent).toContain('Blocked')
      expect(open.textContent).toContain('Blocked by review')
      fireEvent.click(open)
      const sheet = screen.getByRole('dialog', { name: 'Scenarios and controls' })
      const heads = [...sheet.querySelectorAll('[data-slot="design-scenario-group"] > button')]
      expect(heads.map((h) => h.textContent)).toEqual(['Ready2', 'Blocked2', 'Done1', 'Other1'])
      fireEvent.click(heads[0]!)
      expect(within(sheet).queryByRole('button', { name: /Ready to go/ })).toBeNull()
      fireEvent.click(within(sheet).getByRole('button', { name: /Merged/ }))
      await waitFor(() => expect(new URLSearchParams(window.location.search).get('scenario')).toBe('merged'))
    } finally {
      window.matchMedia = originalMatchMedia
    }
  })

  it('lists each component’s groups with counts in the index', async () => {
    window.history.replaceState({}, '', '/design/index.html')
    render(
      <DesignApp
        entries={[
          { component: 'GroupBox', file: 'routes/sample/group-box.scenarios.tsx', tags: ['card', 'button'], scenarioCount: 3, scenarios: [{ id: 'a', label: 'A', group: 'Ready' }, { id: 'b', label: 'B', group: 'Blocked' }, { id: 'c', label: 'C', group: 'Ready' }], load: async () => groupedModule() },
          { component: 'FlatBox', file: 'routes/sample/flat-box.scenarios.tsx', tags: ['card', 'button'], scenarioCount: 1, scenarios: [{ id: 'a', label: 'A' }], load: async () => groupedModule() },
        ]}
      />,
    )
    await screen.findByRole('textbox', { name: 'Search the component index' })
    expect([...document.querySelectorAll('[data-slot="design-index-groups"]')].map((n) => n.textContent)).toEqual(['Ready 2Blocked 1'])
  })

  it('edits a real scenario through its generated controls and writes the edit to the URL and storage', async () => {
    window.history.replaceState({}, '', '/design/index.html?component=GithubMergeBox&scenario=ready')
    render(<DesignApp modules={[mergeBoxScenarios]} />)

    const draft = await screen.findByRole('switch', { name: 'mergeState.isDraft' })
    expect(draft.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(draft)
    await waitFor(() => expect(screen.getByRole('switch', { name: 'mergeState.isDraft' }).getAttribute('aria-checked')).toBe('true'))
    expect(JSON.parse(new URLSearchParams(window.location.search).get('patch')!)).toEqual({ mergeState: { isDraft: true } })
    expect(window.localStorage.getItem('cez-design:edits:v1')).toContain('isDraft')
    expect(screen.getByText('1 edited')).toBeTruthy()

    // Clearing a number keeps the empty draft instead of snapping back; a valid number commits.
    const number = screen.getByRole('spinbutton', { name: 'mergeState.number' }) as HTMLInputElement
    fireEvent.change(number, { target: { value: '' } })
    expect(number.value).toBe('')
    fireEvent.change(number, { target: { value: '7' } })
    await waitFor(() => expect(JSON.parse(new URLSearchParams(window.location.search).get('patch')!)).toEqual({ mergeState: { isDraft: true, number: 7 } }))

    // The changed dot inside a section summary resets without collapsing the section.
    const section = document.querySelector('details[data-path="mergeState"]') as HTMLDetailsElement
    expect(section.open).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Reset mergeState' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('patch')).toBeNull())
    expect(section.open).toBe(true)
  })

  it('renders a real scenario with ?patch= in frame mode and switches it through __cezDesign.set', async () => {
    delete (window as { __cezDesign?: unknown }).__cezDesign
    const patch = encodeURIComponent(JSON.stringify({ mergeState: { isDraft: true } }))
    window.history.replaceState({}, '', `/design/index.html?mode=frame&component=GithubMergeBox&scenario=ready&patch=${patch}`)
    render(<DesignApp modules={[mergeBoxScenarios]} />)

    await waitFor(() => expect(document.querySelector('[data-cez-design-shown="GithubMergeBox:ready"]')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('Draft')).toBeTruthy())
    // Published in a passive effect, which can run after the commit that shows the text.
    await waitFor(() => expect(window.__cezDesign).toBeDefined())

    // set() resolves after React commits the switch, so it is awaited outside act().
    await window.__cezDesign!.set({ component: 'GithubMergeBox', scenario: 'ready', theme: 'dark' })
    await waitFor(() => expect(screen.queryByText('Draft')).toBeNull())

    await window.__cezDesign!.set({ component: 'GithubMergeBox', scenario: 'conflicts', theme: 'light', patch: { mergeState: { isDraft: true } } })
    await waitFor(() => expect(document.querySelector('[data-cez-design-shown="GithubMergeBox:conflicts"]')).toBeTruthy())
    expect(screen.getByText('Draft')).toBeTruthy()
  })

  it('lets only the newest __cezDesign.set land when an older one is still loading its module', async () => {
    delete (window as { __cezDesign?: unknown }).__cezDesign
    let releaseSlow: (m: unknown) => void = () => {}
    const slow = {
      component: 'SlowBox',
      scenarios: [{ id: 'one', label: 'One', render: () => <div>slow box</div> }],
    }
    const fast = {
      component: 'FastBox',
      scenarios: [{ id: 'one', label: 'One', render: () => <div>fast box</div> }],
    }
    window.history.replaceState({}, '', '/design/index.html?mode=frame&component=FastBox&scenario=one')
    render(
      <DesignApp
        entries={[
          { component: 'FastBox', load: async () => fast },
          { component: 'SlowBox', load: () => new Promise((resolve) => (releaseSlow = resolve as (m: unknown) => void)) },
        ]}
      />,
    )
    await waitFor(() => expect(screen.getByText('fast box')).toBeTruthy())
    // Published in a passive effect, which can run after the commit that shows the text.
    await waitFor(() => expect(window.__cezDesign).toBeDefined())
    const stale = window.__cezDesign!.set({ component: 'SlowBox', scenario: 'one', theme: 'dark' })
    await window.__cezDesign!.set({ component: 'FastBox', scenario: 'one', theme: 'light' })
    releaseSlow(slow)
    await stale
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.getByText('fast box')).toBeTruthy()
    expect(screen.queryByText('slow box')).toBeNull()
  })

  it('clears a failed load when switching away, and ignores a load that fails after the user left', async () => {
    let rejectLate: (e: Error) => void = () => {}
    const okBox = { component: 'SteadyBox', scenarios: [{ id: 'one', label: 'Steady one', render: () => <div>steady box</div> }] }
    window.history.replaceState({}, '', '/design/index.html?component=SteadyBox&scenario=one')
    render(
      <DesignApp
        entries={[
          { component: 'SteadyBox', scenarios: [{ id: 'one', label: 'Steady one' }], load: async () => okBox },
          { component: 'BrokenBox', scenarios: [{ id: 'one', label: 'Broken one' }], load: () => Promise.reject(new Error('synthetic load failure')) },
          { component: 'LateBox', scenarios: [{ id: 'one', label: 'Late one' }], load: () => new Promise((_, reject) => (rejectLate = reject)) },
        ]}
      />,
    )
    const pick = async (component: string) => {
      fireEvent.click(document.querySelector('[data-slot="design-component-switcher"]')!)
      const option = (await screen.findAllByRole('option')).find((o) => o.textContent?.startsWith(component))
      fireEvent.click(option!)
    }
    await screen.findByRole('heading', { level: 1, name: 'Steady one' })

    await pick('BrokenBox')
    expect((await screen.findByRole('alert')).textContent).toContain('Failed to load BrokenBox: synthetic load failure')

    // SteadyBox is already loaded, so this is the early-return path that used to keep the error.
    await pick('SteadyBox')
    await screen.findByRole('heading', { level: 1, name: 'Steady one' })
    expect(screen.queryByRole('alert')).toBeNull()

    await pick('LateBox')
    await screen.findByText('Loading LateBox…')
    await pick('SteadyBox')
    await screen.findByRole('heading', { level: 1, name: 'Steady one' })
    rejectLate(new Error('late synthetic failure'))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Steady one' })).toBeTruthy()
  })

  it('keeps a section the user collapsed closed across later control edits', async () => {
    window.history.replaceState({}, '', '/design/index.html?component=GithubMergeBox&scenario=ready')
    render(<DesignApp modules={[mergeBoxScenarios]} />)
    await screen.findByRole('switch', { name: 'mergeState.isDraft' })

    const checks = document.querySelector('details[data-path="mergeState.checks"]') as HTMLDetailsElement
    expect(checks.open).toBe(true)
    fireEvent.click(checks.querySelector('summary')!)
    await waitFor(() => expect(checks.open).toBe(false))

    fireEvent.click(screen.getByRole('switch', { name: 'mergeState.isDraft' }))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'mergeState.isDraft' }).getAttribute('aria-checked')).toBe('true'))
    expect((document.querySelector('details[data-path="mergeState.checks"]') as HTMLDetailsElement).open).toBe(false)
  })

  it('measures portalled overlays (listbox, tooltip) beyond the canvas root and shrinks back when removed', () => {
    const rect = (top: number, bottom: number, left = 0, right = 768) => () =>
      ({ top, bottom, left, right, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect
    const canvas = document.createElement('main')
    canvas.getBoundingClientRect = rect(0, 260)
    document.body.appendChild(canvas)
    expect(measureFrameExtent(canvas, document)).toEqual({ height: 260 + FRAME_BREATHING_PX, hasOverlay: false, hasPortaledOverlay: false })

    // An inline listbox inside the canvas is an overlay, but not a portalled one.
    const inline = document.createElement('div')
    inline.setAttribute('role', 'listbox')
    inline.getBoundingClientRect = rect(100, 200, 16, 200)
    canvas.appendChild(inline)
    expect(measureFrameExtent(canvas, document)).toEqual({ height: 260 + FRAME_BREATHING_PX, hasOverlay: true, hasPortaledOverlay: false })
    inline.remove()

    // A force-mounted overlay whose state is closed takes no room.
    const closedMenu = document.createElement('div')
    closedMenu.setAttribute('data-state', 'closed')
    closedMenu.innerHTML = '<div role="listbox">synthetic closed menu</div>'
    ;(closedMenu.firstElementChild as HTMLElement).getBoundingClientRect = rect(200, 420, 16, 300)
    document.body.appendChild(closedMenu)
    expect(measureFrameExtent(canvas, document)).toEqual({ height: 260 + FRAME_BREATHING_PX, hasOverlay: false, hasPortaledOverlay: false })
    closedMenu.remove()

    // A portalled menu capped at the old frame bottom still reports its full scroll height.
    const listbox = document.createElement('div')
    listbox.setAttribute('role', 'listbox')
    listbox.getBoundingClientRect = rect(200, 260, 16, 300)
    Object.defineProperty(listbox, 'scrollHeight', { value: 140, configurable: true })
    document.body.appendChild(listbox)
    expect(measureFrameExtent(canvas, document)).toEqual({ height: 340 + OVERLAY_BREATHING_PX, hasOverlay: true, hasPortaledOverlay: true })

    const tooltip = document.createElement('div')
    tooltip.setAttribute('role', 'tooltip')
    tooltip.getBoundingClientRect = rect(350, 382, 20, 180)
    document.body.appendChild(tooltip)
    expect(measureFrameExtent(canvas, document)).toEqual({ height: 382 + OVERLAY_BREATHING_PX, hasOverlay: true, hasPortaledOverlay: true })

    listbox.remove()
    tooltip.remove()
    expect(measureFrameExtent(canvas, document)).toEqual({ height: 260 + FRAME_BREATHING_PX, hasOverlay: false, hasPortaledOverlay: false })

    // A menu anchored to the frame bottom (it moves down as the frame grows) keeps the current
    // height instead of asking for breathing room again on every measurement.
    const anchored = document.createElement('div')
    anchored.setAttribute('role', 'listbox')
    anchored.getBoundingClientRect = () => rect(window.innerHeight - 110, window.innerHeight - 8, 16, 300)()
    document.body.appendChild(anchored)
    expect(measureFrameExtent(canvas, document)).toEqual({ height: window.innerHeight, hasOverlay: true, hasPortaledOverlay: true })
    anchored.remove()
    canvas.remove()
  })

  it('posts an overlay-aware height from the frame canvas and exposes measureHeight', async () => {
    delete (window as { __cezDesign?: unknown }).__cezDesign
    const posted: number[] = []
    const spy = vi.spyOn(window, 'postMessage').mockImplementation((message: unknown) => {
      const m = message as { type?: string; height?: number }
      if (m?.type === 'cez-design-height' && typeof m.height === 'number') posted.push(m.height)
    })
    const menuBox = {
      component: 'MenuBox',
      scenarios: [
        { id: 'closed', label: 'Closed', render: () => <div>menu closed</div> },
        {
          id: 'open',
          label: 'Open',
          render: () => (
            <div role="menu" ref={(el) => {
                if (el) el.getBoundingClientRect = () => ({ top: 40, bottom: 640, left: 0, right: 200, width: 200, height: 600, x: 0, y: 40, toJSON: () => ({}) }) as DOMRect
              }}>
              synthetic option
            </div>
          ),
        },
      ],
    }
    window.history.replaceState({}, '', '/design/index.html?mode=frame&component=MenuBox&scenario=closed')
    render(<DesignApp modules={[menuBox]} />)
    await screen.findByText('menu closed')
    await waitFor(() => expect(posted.length).toBeGreaterThan(0))
    const closedHeight = posted.at(-1)!
    expect(closedHeight).toBeLessThan(640)

    await window.__cezDesign!.set({ component: 'MenuBox', scenario: 'open', theme: 'dark' })
    await waitFor(() => expect(posted.at(-1)).toBe(640 + OVERLAY_BREATHING_PX))
    expect(window.__cezDesign!.measureHeight()).toBe(640 + OVERLAY_BREATHING_PX)

    await window.__cezDesign!.set({ component: 'MenuBox', scenario: 'closed', theme: 'dark' })
    await waitFor(() => expect(posted.at(-1)).toBe(closedHeight))
    spy.mockRestore()
  })

  it('suppresses a height-only resize only when embedded or headless, with a portalled overlay open', () => {
    const rect = (top: number, bottom: number) => () => ({ top, bottom, left: 0, right: 300, width: 300, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    const canvas = document.createElement('main')
    canvas.getBoundingClientRect = rect(0, 200)
    document.body.appendChild(canvas)
    const menu = document.createElement('div')
    menu.setAttribute('role', 'listbox')
    menu.getBoundingClientRect = rect(150, 300)
    document.body.appendChild(menu)
    const embedded = { parent: {}, innerWidth: 768, document, navigator: { webdriver: false } } as unknown as Window
    const standalone = { innerWidth: 768, document, navigator: { webdriver: false } } as unknown as Window
    ;(standalone as { parent: Window }).parent = standalone
    // screenshot.ts drives a standalone frame through webdriver and grows it with setViewportSize.
    const headless = { innerWidth: 768, document, navigator: { webdriver: true } } as unknown as Window
    ;(headless as { parent: Window }).parent = headless

    expect(shouldSuppressOverlayResize(standalone)).toBe(false)
    expect(shouldSuppressOverlayResize(headless)).toBe(true)
    expect(shouldSuppressOverlayResize(embedded)).toBe(true)

    expect(isHeightOnlyOverlayResize(embedded, 768, canvas)).toBe(true)
    expect(isHeightOnlyOverlayResize(headless, 768, canvas)).toBe(true)
    expect(isHeightOnlyOverlayResize(standalone, 768, canvas)).toBe(false)
    expect(isHeightOnlyOverlayResize(headless, 375, canvas)).toBe(false)
    expect(isHeightOnlyOverlayResize(embedded, 375, canvas)).toBe(false)
    // The same listbox inline in the canvas is not portalled, so a real resize passes through.
    canvas.appendChild(menu)
    expect(isHeightOnlyOverlayResize(embedded, 768, canvas)).toBe(false)
    canvas.remove()
  })

  it('resolves partial component names and rewrites the Workbench address to the canonical one', async () => {
    const entries = [
      { component: 'GithubMergeBox', file: 'routes/github/github-merge-box.scenarios.tsx', load: vi.fn() },
      { component: 'ReviewPublishCard', load: vi.fn() },
    ]
    expect(findDesignEntry(entries, 'mergebox')?.component).toBe('GithubMergeBox')
    expect(findDesignEntry(entries, 'review-publish-card')?.component).toBe('ReviewPublishCard')
    expect(findDesignEntry(entries, 'github/github-merge-box')?.component).toBe('GithubMergeBox')
    expect(findDesignEntry([entries[1]!], 'something-else')?.component).toBe('ReviewPublishCard')
    expect(findDesignEntry(entries, 'something-else')).toBeUndefined()

    window.history.replaceState({}, '', '/design/index.html?component=mergebox&scenario=ready')
    const historyLength = window.history.length
    render(<DesignApp modules={[mergeBoxScenarios]} />)
    await screen.findByRole('switch', { name: 'mergeState.isDraft' })
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('component')).toBe('GithubMergeBox'))
    expect(new URLSearchParams(window.location.search).get('scenario')).toBe('ready')
    expect(window.history.length).toBe(historyLength)
  })

  it('shows a load error alert and publishes __cezDesign.loadError in frame mode when the module fails to import', async () => {
    delete (window as { __cezDesign?: unknown }).__cezDesign
    window.history.replaceState({}, '', '/design/index.html?mode=frame&component=FailingFrameBox')
    render(<DesignApp entries={[{ component: 'FailingFrameBox', load: () => Promise.reject(new Error('synthetic syntax error')) }]} />)
    expect((await screen.findByRole('alert')).textContent).toContain('Failed to load FailingFrameBox: synthetic syntax error')
    expect(window.__cezDesign?.list()).toEqual([])
    expect(window.__cezDesign?.loadError).toBe('Failed to load FailingFrameBox: synthetic syntax error')
  })

  it('shows EmptyDesignHost in frame mode for an unmatched component instead of falling back to the first one', async () => {
    delete (window as { __cezDesign?: unknown }).__cezDesign
    const firstLoad = vi.fn(async () => ({ component: 'FirstSampleBox', scenarios: [{ id: 'one', label: 'One', render: () => <div>first sample</div> }] }))
    const secondLoad = vi.fn(async () => ({ component: 'SecondSampleBox', scenarios: [{ id: 'one', label: 'One', render: () => <div>second sample</div> }] }))
    window.history.replaceState({}, '', '/design/index.html?mode=frame&component=NoSuchSampleBox')
    render(
      <DesignApp
        entries={[
          { component: 'FirstSampleBox', load: firstLoad },
          { component: 'SecondSampleBox', load: secondLoad },
        ]}
      />,
    )
    expect(await screen.findByText('No matching *.scenarios.tsx module found.')).toBeTruthy()
    expect(window.__cezDesign?.list()).toEqual([])
    expect(window.__cezDesign?.loadError).toBeUndefined()
    expect(firstLoad).not.toHaveBeenCalled()
    expect(secondLoad).not.toHaveBeenCalled()
  })

  it('still shows the first component in frame mode when no component is requested', async () => {
    window.history.replaceState({}, '', '/design/index.html?mode=frame')
    render(
      <DesignApp
        entries={[
          { component: 'FirstDefaultBox', load: async () => ({ component: 'FirstDefaultBox', scenarios: [{ id: 'one', label: 'One', render: () => <div>first default</div> }] }) },
          { component: 'SecondDefaultBox', load: async () => ({ component: 'SecondDefaultBox', scenarios: [{ id: 'one', label: 'One', render: () => <div>second default</div> }] }) },
        ]}
      />,
    )
    expect(await screen.findByText('first default')).toBeTruthy()
  })

  describe('single-file build', () => {
    const originalMatchMedia = window.matchMedia
    afterEach(() => {
      window.matchMedia = originalMatchMedia
      document.documentElement.classList.remove('light')
    })

    it('renders the one component inline with one document theme, and edits it live', async () => {
      window.history.replaceState({}, '', '/design-GithubMergeBox.html?scenario=ready&themes=light')
      render(<DesignApp modules={[mergeBoxScenarios]} renderMode="inline" />)

      await waitFor(() => expect(document.querySelector('[data-slot="design-inline-frame"]')?.textContent).toContain('Ready to merge'))
      expect(document.querySelector('iframe')).toBeNull()
      expect(document.documentElement.classList.contains('light')).toBe(true)
      expect(screen.queryByRole('button', { name: 'Dark + Light' })).toBeNull()

      fireEvent.click(screen.getByRole('switch', { name: 'mergeState.isDraft' }))
      await waitFor(() => expect(document.querySelector('[data-slot="design-inline-frame"]')?.textContent).toContain('Draft'))
      // The address keeps the file's own path.
      expect(window.location.pathname).toBe('/design-GithubMergeBox.html')
      expect(new URLSearchParams(window.location.search).get('component')).toBe('GithubMergeBox')
    })

    it('shows one scenario on a phone and picks another from the bottom sheet', async () => {
      window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
      window.history.replaceState({}, '', '/design-GithubMergeBox.html?scenario=all')
      render(<DesignApp modules={[mergeBoxScenarios]} renderMode="inline" />)

      // "All scenarios" lands on the first one: the phone shows one at a time.
      await waitFor(() => expect(new URLSearchParams(window.location.search).get('scenario')).toBe(mergeBoxScenarios.scenarios[0]!.id))
      expect(document.querySelector('[data-slot="design-phone"]')).toBeTruthy()
      expect(document.querySelectorAll('[data-slot="design-inline-frame"]')).toHaveLength(1)

      fireEvent.click(document.querySelector('[data-slot="design-sheet-open"]')!)
      const sheet = screen.getByRole('dialog', { name: 'Scenarios and controls' })
      fireEvent.click(within(sheet).getByText('Blocked (changes requested + failing CI)'))
      await waitFor(() => expect(new URLSearchParams(window.location.search).get('scenario')).toBe('blocked'))
      expect(screen.queryByRole('dialog', { name: 'Scenarios and controls' })).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'Switch to light theme' }))
      await waitFor(() => expect(document.documentElement.classList.contains('light')).toBe(true))
    })

    it('gives components in-memory storage apart from the Workbench keys, cleared on each scenario', async () => {
      const real = window.localStorage
      real.removeItem('probe-draft')
      function DraftProbe({ label }: { label: string }) {
        const [seen] = useState(() => window.localStorage.getItem('probe-draft'))
        useEffect(() => window.localStorage.setItem('probe-draft', label), [label])
        return <div>seen:{seen ?? 'none'}</div>
      }
      const probe: DesignScenarioModule = {
        component: 'StorageProbe',
        scenarios: [
          { id: 'a', label: 'Probe A', render: () => <DraftProbe label="a" /> },
          { id: 'b', label: 'Probe B', render: () => <DraftProbe label="b" /> },
        ],
      }
      const restore = installInlineStorage()
      try {
        window.history.replaceState({}, '', '/design-StorageProbe.html?scenario=a')
        render(<DesignApp modules={[probe]} renderMode="inline" />)
        expect(await screen.findByText('seen:none')).toBeTruthy()
        await waitFor(() => expect(window.localStorage.getItem('probe-draft')).toBe('a'))
        expect(real.getItem('probe-draft')).toBeNull()

        fireEvent.click(within(document.querySelector('[data-slot="design-scenario-list"]') as HTMLElement).getByText('Probe B'))
        await waitFor(() => expect(window.localStorage.getItem('probe-draft')).toBe('b'))
        // Scenario B started from empty component storage, not A's draft.
        expect(screen.getByText('seen:none')).toBeTruthy()
        expect(real.getItem('probe-draft')).toBeNull()
        // The Workbench's own keys still reach the page's storage.
        expect(real.getItem('cez-design:last-scenario:v1')).toContain('storageprobe')
      } finally {
        restore()
      }
    })

    it('portals a cell\'s overlays into that cell', async () => {
      const overlay: DesignScenarioModule = {
        component: 'OverlayProbe',
        scenarios: [
          {
            id: 'open',
            label: 'Open',
            render: () => (
              <Dialog open>
                <DialogContent>
                  <DialogTitle>probe dialog</DialogTitle>
                  <DialogDescription>inside the cell</DialogDescription>
                </DialogContent>
              </Dialog>
            ),
          },
        ],
      }
      window.history.replaceState({}, '', '/design-OverlayProbe.html?scenario=open')
      render(<DesignApp modules={[overlay]} renderMode="inline" />)
      const dialog = await screen.findByRole('dialog', { name: 'probe dialog' })
      const host = document.querySelector('[data-slot="design-inline-frame"] [data-slot="design-inline-portal"]')
      expect(host?.contains(dialog)).toBe(true)
    })

    it('shows the schema mismatch on a phone too', async () => {
      window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
      const patch = encodeURIComponent(JSON.stringify({ mergeState: { number: 'x' } }))
      window.history.replaceState({}, '', `/design-GithubMergeBox.html?scenario=ready&patch=${patch}`)
      render(<DesignApp modules={[mergeBoxScenarios]} renderMode="inline" />)
      expect((await screen.findByRole('status')).textContent).toContain('Doesn’t match the schema')
    })

    it('opens on the first scenario, not one remembered from an earlier build', async () => {
      window.localStorage.setItem('cez-design:last-scenario:v1', JSON.stringify({ githubmergebox: 'loading' }))
      window.history.replaceState({}, '', '/design-GithubMergeBox.html')
      render(<DesignApp modules={[mergeBoxScenarios]} renderMode="inline" />)
      await waitFor(() => expect(new URLSearchParams(window.location.search).get('scenario')).toBe('ready'))
      expect(mergeBoxScenarios.scenarios[0]!.id).toBe('ready')
      await waitFor(() => expect(document.querySelector('[data-slot="design-inline-frame"]')?.textContent).toContain('Ready to merge'))
    })

    it('keeps the one component when Back lands on an empty query', async () => {
      window.history.replaceState({}, '', '/design-GithubMergeBox.html?scenario=ready')
      render(<DesignApp modules={[mergeBoxScenarios]} renderMode="inline" />)
      await waitFor(() => expect(document.querySelector('[data-slot="design-inline-frame"]')).toBeTruthy())
      window.history.pushState({}, '', '/design-GithubMergeBox.html')
      fireEvent(window, new PopStateEvent('popstate'))
      await waitFor(() => expect(new URLSearchParams(window.location.search).get('component')).toBe('GithubMergeBox'))
      expect(screen.queryByText('Pick a component')).toBeNull()
      expect(document.querySelector('[data-slot="design-inline-frame"]')).toBeTruthy()
    })
  })
})
