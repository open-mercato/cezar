import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DesignApp,
  enqueueIframeBoot,
  findDesignEntry,
  FRAME_BREATHING_PX,
  isTrustedDesignMessage,
  measureFrameExtent,
  OVERLAY_BREATHING_PX,
  resetIframeBootQueue,
  shouldSuppressOverlayResize,
} from '../design/app'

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
    window.history.replaceState({}, '', '/')
  })

  it('registers an empty window.__cezDesign when a matched module has scenarios: [] in frame mode', () => {
    window.history.replaceState({}, '', '/design/index.html?mode=frame&component=EmptyWidget')
    render(<DesignApp modules={[{ component: 'EmptyWidget', scenarios: [] }]} />)
    expect(window.__cezDesign).toBeDefined()
    expect(window.__cezDesign?.list()).toEqual([])
  })

  it('defaults gallery view to one width and switches to all widths on click', () => {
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
    expect(screen.getByRole('button', { name: '768px' }).getAttribute('aria-pressed')).toBe('true')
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

  it('lists components on the index page without loading them, then lazy-loads on click while preserving params', async () => {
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

    render(
      <DesignApp
        entries={[
          { component: 'AlphaBox', scenarioCount: 2, load: loadAlpha },
          { component: 'BetaCard', scenarioCount: 1, load: loadBeta },
        ]}
      />,
    )

    expect(screen.getByText('AlphaBox')).toBeTruthy()
    expect(screen.getByText('2 scenarios')).toBeTruthy()
    expect(screen.getByText('BetaCard')).toBeTruthy()
    expect(screen.getByText('1 scenario')).toBeTruthy()
    expect(loadAlpha).not.toHaveBeenCalled()
    expect(loadBeta).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('link', { name: /AlphaBox/ }))
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'AlphaBox' })).toBeTruthy())
    expect(loadAlpha).toHaveBeenCalledTimes(1)
    expect(loadBeta).not.toHaveBeenCalled()
    expect(window.location.search).toBe('?component=AlphaBox&widths=375%2C768&themes=dark')
    expect(screen.getByRole('combobox', { name: 'Switch component' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'ready' }).getAttribute('href')).toBe('#scenario-ready')
    expect(screen.getAllByRole('link', { name: 'Open frame' })[0]?.getAttribute('href')).toContain('mode=frame')
  })

  it('measures portalled overlays (listbox, tooltip, dialog) beyond the canvas root and shrinks back when removed', () => {
    const canvas = document.createElement('main')
    canvas.getBoundingClientRect = () => ({ top: 0, left: 0, right: 768, bottom: 260, width: 768, height: 260, x: 0, y: 0, toJSON: () => ({}) })
    document.body.appendChild(canvas)

    const base = measureFrameExtent(canvas, document)
    expect(base).toEqual({ height: 260 + FRAME_BREATHING_PX, hasOverlay: false, hasPortaledOverlay: false })

    // Inline listbox inside canvas sets hasOverlay but NOT hasPortaledOverlay.
    const inlineListbox = document.createElement('div')
    inlineListbox.setAttribute('role', 'listbox')
    inlineListbox.getBoundingClientRect = () => ({ top: 100, left: 16, right: 200, bottom: 200, width: 184, height: 100, x: 16, y: 100, toJSON: () => ({}) })
    canvas.appendChild(inlineListbox)
    expect(measureFrameExtent(canvas, document)).toEqual({ height: 260 + FRAME_BREATHING_PX, hasOverlay: true, hasPortaledOverlay: false })
    inlineListbox.remove()

    // Closed forceMount overlay (data-state="closed") must be skipped so hasOverlay clears.
    const closedMenu = document.createElement('div')
    closedMenu.setAttribute('role', 'listbox')
    closedMenu.setAttribute('data-state', 'closed')
    closedMenu.getBoundingClientRect = () => ({ top: 200, left: 16, right: 300, bottom: 420, width: 284, height: 220, x: 16, y: 200, toJSON: () => ({}) })
    document.body.appendChild(closedMenu)
    expect(measureFrameExtent(canvas, document)).toEqual({ height: 260 + FRAME_BREATHING_PX, hasOverlay: false, hasPortaledOverlay: false })
    closedMenu.remove()

    // Simulate a portalled Radix select menu clipped to 260px visually, but with scrollHeight 140px starting at top=200.
    const listbox = document.createElement('div')
    listbox.setAttribute('role', 'listbox')
    listbox.getBoundingClientRect = () => ({ top: 200, left: 16, right: 300, bottom: 260, width: 284, height: 60, x: 16, y: 200, toJSON: () => ({}) })
    Object.defineProperty(listbox, 'scrollHeight', { value: 140, configurable: true })
    document.body.appendChild(listbox)

    const withMenu = measureFrameExtent(canvas, document)
    expect(withMenu).toEqual({ height: 340 + OVERLAY_BREATHING_PX, hasOverlay: true, hasPortaledOverlay: true })

    // Simulate a tooltip extending even further down.
    const tooltip = document.createElement('div')
    tooltip.setAttribute('role', 'tooltip')
    tooltip.getBoundingClientRect = () => ({ top: 350, left: 20, right: 180, bottom: 382, width: 160, height: 32, x: 20, y: 350, toJSON: () => ({}) })
    document.body.appendChild(tooltip)

    const withTooltip = measureFrameExtent(canvas, document)
    expect(withTooltip).toEqual({ height: 382 + OVERLAY_BREATHING_PX, hasOverlay: true, hasPortaledOverlay: true })

    // Removing overlays shrinks back to base height.
    listbox.remove()
    tooltip.remove()
    expect(measureFrameExtent(canvas, document)).toEqual({ height: 260 + FRAME_BREATHING_PX, hasOverlay: false, hasPortaledOverlay: false })
    canvas.remove()
  })

  it('resolves non-exact component filters via normalized match or single-entry fallback', () => {
    const entries = [
      { component: 'GithubMergeBox', load: vi.fn() },
      { component: 'ReviewPublishCard', load: vi.fn() },
    ]
    expect(findDesignEntry(entries, 'mergebox')?.component).toBe('GithubMergeBox')
    expect(findDesignEntry(entries, 'review-publish-card')?.component).toBe('ReviewPublishCard')
    expect(findDesignEntry([entries[0]!], 'routes/github/github-merge-box.scenarios.tsx')?.component).toBe('GithubMergeBox')
  })

  it('suppresses height-only overlay resize when embedded or under webdriver, not in standalone frames', () => {
    const standalone = { navigator: { webdriver: false } } as { parent: unknown; navigator: { webdriver: boolean } }
    standalone.parent = standalone
    expect(shouldSuppressOverlayResize(standalone)).toBe(false)

    const headless = { navigator: { webdriver: true } } as { parent: unknown; navigator: { webdriver: boolean } }
    headless.parent = headless
    expect(shouldSuppressOverlayResize(headless)).toBe(true)

    const embedded = { parent: {}, navigator: { webdriver: false } }
    expect(shouldSuppressOverlayResize(embedded)).toBe(true)
  })

  it('shows a load error and registers window.__cezDesign.loadError in frame mode when a scenario module fails to import', async () => {
    window.history.replaceState({}, '', '/design/index.html?mode=frame&component=BrokenBox')
    render(
      <DesignApp
        entries={[
          {
            component: 'BrokenBox',
            load: () => Promise.reject(new Error('Module syntax error')),
          },
        ]}
      />,
    )
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Failed to load BrokenBox: Module syntax error'))
    expect(window.__cezDesign?.loadError).toBe('Failed to load BrokenBox: Module syntax error')
  })
})
