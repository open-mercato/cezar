import { describe, expect, it } from 'vitest'

import { flatSayPicker, sameSayTarget, sayAtQuery, sayDestination, sayPickerGroups, sayTargetHref, sayTargetLabel, stripSayAt } from './say-target'

const alpha = { workspaceId: 'alpha', workspaceName: 'Alpha', goalId: 'login', goalTitle: 'Login flow', paused: false }
const beta = { workspaceId: 'beta', workspaceName: 'Beta', paused: true }

describe('say target', () => {
  it('lets a pin win over the route, and offers the alternative only when guessing', () => {
    const why = 'the workspace decides · best guess: the workspace you are in'
    expect(sayDestination({ target: alpha, sure: false, alternative: beta, reason: why }, null)).toEqual({ target: alpha, pinned: false, guess: true, alternative: beta, reason: why })
    expect(sayDestination({ target: alpha, sure: true, alternative: beta, reason: '' }, null)?.alternative).toBeNull()
    expect(sayDestination({ target: alpha, sure: false, alternative: { ...alpha }, reason: '' }, null)?.alternative).toBeNull()
    expect(sayDestination({ target: alpha, sure: false, alternative: beta, reason: why }, beta)).toEqual({ target: beta, pinned: true, guess: false, alternative: null, reason: '' })
    expect(sayDestination(null, null)).toBeNull()
    expect(sayDestination(undefined, null)).toBeNull()
  })

  it('labels a goal, a workspace chat and the first run', () => {
    expect(sayTargetLabel(alpha)).toEqual({ workspace: 'Alpha', rest: 'Login flow' })
    expect(sayTargetLabel(beta)).toEqual({ workspace: 'Beta', rest: 'Workspace chat' })
    expect(sayTargetLabel(null)).toEqual({ workspace: 'New workspace', rest: 'New goal' })
  })

  it('links a goal or the workspace chat, and compares targets by workspace and goal', () => {
    expect(sayTargetHref(alpha)).toBe('/ws/alpha/goals/login')
    expect(sayTargetHref(beta)).toBe('/ws/beta/chat')
    expect(sameSayTarget(alpha, { ...alpha, goalTitle: 'Renamed' })).toBe(true)
    expect(sameSayTarget(alpha, { ...alpha, goalId: undefined })).toBe(false)
  })

  it('reads and strips the @word before the caret', () => {
    expect(sayAtQuery('fix it @sto')).toBe('sto')
    expect(sayAtQuery('mail me@home')).toBeNull()
    expect(sayAtQuery('@')).toBe('')
    expect(sayAtQuery('@ab rest', 3)).toBe('ab')
    expect(stripSayAt('fix @sto later', 8)).toEqual({ text: 'fix  later', caret: 4 })
  })

  it('lists chats and goals, filters by workspace or goal, and leaves closed workspaces out', () => {
    const workspaces = [
      { id: 'alpha', name: 'Alpha', paused: false, closed: false },
      { id: 'beta', name: 'Beta', paused: true, closed: false },
      { id: 'gone', name: 'Gone', paused: false, closed: true },
    ]
    const goals = (id: string) => (id === 'alpha' ? [{ id: 'login', title: 'Login flow' }] : [])
    const all = sayPickerGroups(workspaces, goals)
    expect(all.map((group) => group.workspace.id)).toEqual(['alpha', 'beta'])
    expect(flatSayPicker(all).map((entry) => entry.label)).toEqual(['Workspace chat', 'Login flow', 'Workspace chat'])
    expect(flatSayPicker(sayPickerGroups(workspaces, goals, 'log')).map((entry) => entry.target.goalId)).toEqual(['login'])
    expect(sayPickerGroups(workspaces, goals, 'bet')[0]?.entries[0]?.target).toEqual({ workspaceId: 'beta', workspaceName: 'Beta', paused: true })
  })
})
