import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { digestSince, enterForYou, FOR_YOU_KEY, forYouState, leaveForYou, resetForYouState, updateForYou } from './for-you-store'

beforeEach(() => {
  localStorage.clear()
  resetForYouState()
})
afterEach(() => localStorage.clear())

const reload = () => resetForYouState()

describe('For you state', () => {
  it('moves the mark when the user leaves, never on arrival, and keeps it across a reload', () => {
    updateForYou(() => ({ mark: '2026-12-10T10:30:00.000Z' }))
    enterForYou()
    expect(digestSince(forYouState())).toBe('2026-12-10T10:30:00.000Z')
    // A reload mid-read keeps the digest.
    reload()
    enterForYou()
    expect(digestSince(forYouState())).toBe('2026-12-10T10:30:00.000Z')
    leaveForYou(new Date('2026-12-10T12:10:00.000Z'))
    reload()
    expect(forYouState().mark).toBe('2026-12-10T12:10:00.000Z')
    enterForYou()
    expect(digestSince(forYouState())).toBe('2026-12-10T12:10:00.000Z')
  })

  it('starts the first digest at the start of today', () => {
    const now = new Date(2026, 11, 10, 15, 0)
    expect(digestSince(forYouState(), now)).toBe(new Date(2026, 11, 10).toISOString())
  })

  it('persists the fold, the handled line and verdicts', () => {
    expect(forYouState().fold).toBe(true)
    updateForYou(() => ({ fold: false, handled: true, verdicts: { 'a/b/c': { verdict: 'good', tryAt: 'x' } } }))
    reload()
    expect(forYouState()).toMatchObject({ fold: false, handled: true, verdicts: { 'a/b/c': { verdict: 'good', tryAt: 'x' } } })
    expect(JSON.parse(localStorage.getItem(FOR_YOU_KEY)!).fold).toBe(false)
  })

  it('survives a corrupt entry', () => {
    localStorage.setItem(FOR_YOU_KEY, '{nope')
    expect(forYouState()).toMatchObject({ fold: true, handled: false, verdicts: {} })
  })
})
