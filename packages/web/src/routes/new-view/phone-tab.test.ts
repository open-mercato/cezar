import { describe, expect, it } from 'vitest'

import {
  currentTab,
  emptyPhoneTabs,
  loadPhoneTabs,
  NEW_VIEW_PHONE_TASKS,
  NEW_VIEW_WORKSPACES,
  newViewHomeTarget,
  phoneGoalContext,
  phoneGoalTodoPath,
  phonePlaceTab,
  phoneStackBack,
  phoneStackLabel,
  phoneTabHref,
  visitPhoneTab,
  workspacesUp,
  type PhoneTabState,
  type PhoneVisit,
} from './phone-navigation'

const walk = (steps: [string, PhoneVisit?][], from: PhoneTabState = emptyPhoneTabs()) =>
  steps.reduce((state, [url, how]) => visitPhoneTab(state, url, how ?? 'push'), from)

describe('newViewHomeTarget', () => {
  const workspaces = [{ id: 'm1' }, { id: 'm2' }] as unknown as Parameters<typeof newViewHomeTarget>[1]

  it('opens For you on a phone, the remembered workspace on desktop', () => {
    expect(newViewHomeTarget(true, workspaces, 'm2')).toBe('/w/for-you')
    expect(newViewHomeTarget(false, workspaces, 'm2')).toBe('/ws/m2/chat')
    expect(newViewHomeTarget(false, workspaces, 'gone')).toBe('/ws/m1/chat')
  })
})

describe('the /w redirect', () => {
  it('leaves no trace in a stack, so Workspaces never bounces back to For you', () => {
    const state = walk([['/w'], ['/w/for-you', 'replace']])
    expect(phoneTabHref('workspaces', state, '/w/for-you')).toBe(NEW_VIEW_WORKSPACES)
  })

  it('opens a legacy deep link with its workspace under it, not the Workspaces list', () => {
    const state = walk([['/manager/m1', 'pop'], ['/ws/m1/goals/g1', 'replace']])
    expect(phoneStackBack(state)).toBe('/ws/m1/goals')
  })
})

describe('currentTab', () => {
  it.each([
    ['/w/for-you', 'todos'],
    ['/w/now', 'todos'],
    ['/w/tasks', 'tasks'],
    ['/w/tasks/p1/run', 'tasks'],
    ['/ws/m1/goals/g1/todo', 'tasks'],
    ['/w/workspaces', 'workspaces'],
    ['/w', null],
    ['/ws/m1/chat', 'workspaces'],
    ['/ws/m1/goals/g1', 'workspaces'],
    ['/ws/m1/goals/g1/tasks/p1/r1', 'workspaces'],
    ['/ws/m1/chat', 'workspaces'],
    ['/w/more', null],
    ['/manager/m1', null],
    ['/now', null],
  ])('%s is the %s tab', (pathname, tab) => {
    expect(currentTab(pathname)).toBe(tab)
  })

  it('points the Tasks tab at the Running / Queued page', () => {
    expect(NEW_VIEW_PHONE_TASKS).toBe('/w/running')
  })
})

describe('per-tab back stacks', () => {
  it('opens a goal from For you as list › workspace › goal in the Workspaces stack (prototype openGoal)', () => {
    const state = walk([['/w/for-you'], ['/ws/m1/goals/g1?item=i1']])
    expect(state.tab).toBe('workspaces')
    expect(state.stacks.workspaces).toEqual([NEW_VIEW_WORKSPACES, '/ws/m1/goals', '/ws/m1/goals/g1?item=i1'])
    expect(state.stacks.todos).toEqual(['/w/for-you'])
    expect(phoneStackBack(state)).toBe('/ws/m1/goals')
  })

  it('keeps each tab where it was left: a tab tap returns to the top of that tab', () => {
    let state = walk([['/w/workspaces'], ['/ws/m1/chat'], ['/ws/m1/goals/g1']])
    state = walk([[phoneTabHref('todos', state, '/ws/m1/goals/g1'), 'tab']], state)
    expect(state.tab).toBe('todos')
    expect(phoneTabHref('workspaces', state, '/w/for-you')).toBe('/ws/m1/goals/g1')
    state = walk([['/ws/m1/goals/g1', 'tab']], state)
    expect(state.stacks.workspaces).toEqual([NEW_VIEW_WORKSPACES, '/ws/m1/chat', '/ws/m1/goals/g1'])
  })

  it('keeps the goal in the bar while visiting For you', () => {
    const state = walk([['/ws/m1/goals/g1'], ['/w/for-you', 'tab']])
    expect(state.tab).toBe('todos')
    expect(phoneGoalContext(state)).toEqual({ workspaceId: 'm1', goalId: 'g1' })
  })

  it('cuts the stack when Back revisits an earlier page', () => {
    const state = walk([['/w/workspaces'], ['/ws/m1/chat'], ['/ws/m1/goals/g1'], ['/ws/m1/chat', 'replace']])
    expect(state.stacks.workspaces).toEqual([NEW_VIEW_WORKSPACES, '/ws/m1/chat'])
    expect(phoneStackBack(state)).toBe(NEW_VIEW_WORKSPACES)
  })

  it('gives the Tasks tab the goal’s Checklist stack inside a goal, and a fresh one for another goal', () => {
    let state = walk([['/ws/m1/goals/g1'], [phoneGoalTodoPath('m1', 'g1'), 'tab'], ['/w/tasks']])
    expect(state.stacks.goalTodo).toEqual(['/ws/m1/goals/g1/todo', '/w/tasks'])
    expect(state.stacks.tasks).toEqual([])
    state = walk([['/ws/m1/goals/g2']], state)
    expect(phoneTabHref('tasks', state, '/ws/m1/goals/g2')).toBe('/ws/m1/goals/g2/todo')
  })

  it('a tab’s root has nothing to go back to', () => {
    expect(phoneStackBack(walk([['/w/for-you']]))).toBeNull()
    expect(phoneStackBack(walk([['/w/workspaces']]))).toBeNull()
    expect(phoneStackBack(walk([['/w/more']]))).toBeNull()
  })
})

describe('tapping the current tab again', () => {
  it('goes up one level in Workspaces: under a goal → goal → workspace → list', () => {
    expect(workspacesUp('/ws/m1/goals/g1/tasks/p1/r1')).toBe('/ws/m1/goals/g1')
    expect(workspacesUp('/ws/m1/goals/g1')).toBe('/ws/m1/goals')
    expect(workspacesUp('/ws/m1/routines')).toBe('/ws/m1/goals')
    expect(workspacesUp('/ws/m1/chat')).toBe('/ws/m1/goals')
    expect(workspacesUp('/ws/m1/goals')).toBe(NEW_VIEW_WORKSPACES)
    expect(workspacesUp(NEW_VIEW_WORKSPACES)).toBe(NEW_VIEW_WORKSPACES)
    const state = walk([['/ws/m1/goals/g1']])
    expect(phoneTabHref('workspaces', state, '/ws/m1/goals/g1')).toBe('/ws/m1/goals')
  })

  it('returns the other tabs to their root', () => {
    const state = walk([['/w/tasks'], ['/w/tasks/p1/r1']])
    expect(phoneTabHref('tasks', state, '/w/tasks/p1/r1')).toBe('/w/running')
  })
})

describe('a deep-linked question', () => {
  const link = '/w/now?ws=m1#now-decision-approval%3Am1%3Anotes'

  it('never becomes the For you tab home: Back, then one or two taps open the list', () => {
    let state = walk([['/w/for-you'], ['/ws/m1', 'push'], [link, 'push'], ['/ws/m1/chat#decision-notes', 'replace'], ['/ws/m1', 'pop']])
    expect(state.stacks.todos).toEqual(['/w/for-you'])
    expect(phoneTabHref('todos', state, '/ws/m1')).toBe('/w/for-you')
    state = visitPhoneTab(state, '/w/for-you', 'tab')
    expect(phoneTabHref('todos', state, '/w/for-you')).toBe('/w/for-you')
  })

  it('drops a remembered question link from stored stacks', () => {
    sessionStorage.setItem('cez-phone-tabs', JSON.stringify({ stacks: { todos: ['/w/for-you', link, '/w/todos'] } }))
    try {
      expect(loadPhoneTabs().stacks.todos).toEqual(['/w/for-you'])
    } finally {
      sessionStorage.removeItem('cez-phone-tabs')
    }
  })
})

describe('phoneStackLabel', () => {
  const names = { workspace: (id: string) => (id === 'm1' ? 'cezar' : undefined), goal: () => 'New view on phones' }
  it.each([
    ['/w/for-you', 'For you'],
    ['/w/tasks', 'Tasks'],
    ['/ws/m1/goals/g1/todo', 'Checklist'],
    [NEW_VIEW_WORKSPACES, 'Workspaces'],
    ['/ws/m1/goals', 'cezar'],
    ['/ws/m1/chat', 'cezar'],
    // A stack saved before the overview became the chat still names the workspace.
    ['/ws/m1', 'cezar'],
    ['/ws/m1/goals/g1?item=x', 'New view on phones'],
    ['/ws/m1/routines', 'Back'],
  ])('%s reads %s', (url, label) => {
    expect(phoneStackLabel(url, names)).toBe(label)
  })
})

describe('phonePlaceTab', () => {
  const names = { workspace: (id: string) => (id === 'm1' ? 'cezar' : undefined), goal: () => 'New view on phones' }
  it('sends a task with no goal to its workspace goals list, a goal task to its goal', () => {
    expect(phonePlaceTab(emptyPhoneTabs(), '/w/tasks/p1/r1', names, () => ({ workspaceId: 'm1' }))).toEqual({ href: '/ws/m1/goals', label: 'cezar' })
    expect(phonePlaceTab(emptyPhoneTabs(), '/w/tasks/p1/r1', names, () => ({ workspaceId: 'm1', goalId: 'g1' }))).toEqual({ href: '/ws/m1/goals/g1', label: 'New view on phones' })
  })
})
