import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { DesignApp } from '../design/app'

describe('DesignApp empty scenario handling', () => {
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
})
