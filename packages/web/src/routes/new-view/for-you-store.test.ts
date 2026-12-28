import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  actedToday, briefingSince, enterForYou, FOR_YOU_KEY, forYouState, leaveForYou, noteActed, resetForYouState, sendLater, updateForYou,
} from './for-you-store'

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
    expect(briefingSince(forYouState())).toBe('2026-12-10T10:30:00.000Z')
    reload()
    enterForYou()
    expect(briefingSince(forYouState())).toBe('2026-12-10T10:30:00.000Z')
    leaveForYou(new Date('2026-12-10T12:10:00.000Z'))
    reload()
    expect(forYouState().mark).toBe('2026-12-10T12:10:00.000Z')
    enterForYou()
    expect(briefingSince(forYouState())).toBe('2026-12-10T12:10:00.000Z')
  })

  it('starts the first briefing at the start of today', () => {
    const now = new Date(2026, 11, 10, 15, 0)
    expect(briefingSince(forYouState(), now)).toBe(new Date(2026, 11, 10).toISOString())
  })

  it('persists Later and what the user did, and acting takes an item out of Later', () => {
    sendLater('a')
    sendLater('b')
    noteActed({ key: 'a', since: 's1', kind: 'ask', title: 'Cache where?', what: 'Answered: CDN', at: new Date().toISOString() })
    reload()
    expect(forYouState().later).toEqual(['b'])
    expect(actedToday(forYouState()).map((entry) => entry.what)).toEqual(['Answered: CDN'])
    expect(JSON.parse(localStorage.getItem(FOR_YOU_KEY)!).later).toEqual(['b'])
  })

  it('survives a corrupt entry', () => {
    localStorage.setItem(FOR_YOU_KEY, '{nope')
    expect(forYouState()).toMatchObject({ later: [], acted: [], inside: false })
  })
})
