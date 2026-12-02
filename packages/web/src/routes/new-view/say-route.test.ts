import { describe, expect, it } from 'vitest'

import { projectIn, routineName, sayKind, saySpec, saySuggestions, scheduleFromText, tidyTitle, type SuggestionGoal } from './say-route'

describe('sayKind', () => {
  it.each([
    ['What is blocking the release?', 'ask'],
    ['is the deploy green', 'ask'],
    ['Add the billing repo to this workspace', 'ask'],
    ['Never merge on Fridays', 'ask'],
    ['When a PR opens, review it', 'ask'],
    ['Keep dependencies up to date every night', 'routine'],
    ['Check advisories weekly', 'routine'],
    ['Bump the date library', 'task'],
    ['Fix the login redirect', 'task'],
    ['Make checkout errors rarer', 'goal'],
    ['Fix the login redirect and also rewrite the session store so it scales', 'goal'],
  ] as const)('%s → %s', (text, kind) => {
    expect(sayKind(text)).toBe(kind)
  })
})

describe('scheduleFromText', () => {
  it('reads hours, clamped to a week', () => {
    expect(scheduleFromText('every 3 hours')).toEqual({ everyMinutes: 180, when: 'Every 3 hours' })
    expect(scheduleFromText('every 1 hour')).toEqual({ everyMinutes: 60, when: 'Every 1 hour' })
    expect(scheduleFromText('every 500 hours')).toEqual({ everyMinutes: 168 * 60, when: 'Every 168 hours' })
  })

  it('reads hourly, weekly, nightly and defaults to a day', () => {
    expect(scheduleFromText('hourly sync').everyMinutes).toBe(60)
    expect(scheduleFromText('every monday').everyMinutes).toBe(10_080)
    expect(scheduleFromText('nightly build')).toEqual({ everyMinutes: 1440, when: 'Every night' })
    expect(scheduleFromText('each day')).toEqual({ everyMinutes: 1440, when: 'Every day' })
  })
})

describe('routineName and tidyTitle', () => {
  it('drops the schedule from the name', () => {
    expect(routineName('keep dependencies up to date every night')).toBe('Keep dependencies up to date')
    expect(routineName('every night')).toBe('Every night')
  })

  it('capitalises, drops trailing punctuation and caps the length', () => {
    expect(tidyTitle('  ship it!! ')).toBe('Ship it')
    const long = tidyTitle('x'.repeat(100))
    expect(long).toHaveLength(70)
    expect(long.endsWith('…')).toBe(true)
  })
})

describe('projectIn', () => {
  const projects = [{ id: 'a', name: 'alpha' }, { id: 'b', name: 'Beta' }]
  it('picks the named project, else the first, else none', () => {
    expect(projectIn(projects, 'bump lodash in beta')).toBe('b')
    expect(projectIn(projects, 'bump lodash')).toBe('a')
    expect(projectIn([], 'bump lodash')).toBeNull()
  })
})

describe('saySpec', () => {
  it('makes a goal ongoing when it starts with keep or always', () => {
    expect(saySpec('Keep the build green', 'goal', [])).toEqual({ kind: 'goal', goal: { title: 'Keep the build green', kind: 'ongoing' } })
    expect(saySpec('make search faster.', 'goal', [])).toEqual({ kind: 'goal', goal: { title: 'Make search faster', kind: 'once' } })
  })

  it('runs a task as quick-task in the named project', () => {
    expect(saySpec('bump lodash in beta', 'task', [{ id: 'b', name: 'beta' }])).toEqual({
      kind: 'task',
      task: { title: 'Bump lodash in beta', projectId: 'b', workflow: 'quick-task' },
    })
  })

  it('keeps every word of a routine in its prompt, however long', () => {
    const said = `keep dependencies up to date every night, and ${'open one pull request per advisory with tests '.repeat(3).trim()}.`
    const spec = saySpec(said, 'routine', [])
    if (spec.kind !== 'routine') throw new Error('not a routine')
    expect(spec.routine.prompt).toBe(said.charAt(0).toUpperCase() + said.slice(1))
    expect(spec.routine.name.length).toBeLessThanOrEqual(80)
    expect(spec.routine).toMatchObject({ everyMinutes: 1440, when: 'Every night' })
  })

  it('sends a question to the manager', () => {
    expect(saySpec('why?', 'ask', [])).toEqual({ kind: 'ask' })
  })
})

const goal = (over: Partial<SuggestionGoal>): SuggestionGoal => ({
  title: 'Ship the share relay',
  kind: 'once',
  status: 'active',
  activeTaskCount: 0,
  waitingTaskCount: 0,
  routineCount: 0,
  ...over,
})
const projects = [{ id: 'p1', name: 'storefront' }, { id: 'p2', name: 'orders-api' }]

describe('saySuggestions', () => {
  it('suggests nothing for a workspace with no goals yet', () => {
    expect(saySuggestions([], projects)).toEqual([])
    expect(saySuggestions([goal({ title: 'Quick tasks', kind: 'ongoing' })], projects, ['Quick tasks'])).toEqual([])
    expect(saySuggestions([goal({ status: 'done' })], projects)).toEqual([])
  })

  it('reads the chips from the goals and their repositories', () => {
    const goals = [
      goal({ title: 'Checkout errors', activeTaskCount: 2, projects: ['p2'] }),
      goal({ title: 'Keep the docs current', kind: 'ongoing' }),
      goal({ title: 'Ship the share relay' }),
    ]
    expect(saySuggestions(goals, projects)).toEqual([
      'What is blocking “Checkout errors”?',
      'Check on “Keep the docs current” every morning',
      'How is “Ship the share relay” going?',
      'Keep dependencies up to date in orders-api every night',
    ])
  })

  it('asks how an idle goal is going when no goal has open tasks', () => {
    expect(saySuggestions([goal({ title: 'Ship the share relay' })], projects)).toEqual([
      'How is “Ship the share relay” going?',
      'Keep dependencies up to date in storefront every night',
    ])
  })
})
