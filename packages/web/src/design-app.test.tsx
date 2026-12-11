import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { DesignApp, isTrustedDesignMessage } from '../design/app'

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
})
