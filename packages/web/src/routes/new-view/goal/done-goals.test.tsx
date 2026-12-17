import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { GoalSummary } from './goal-data'

const list = vi.hoisted(() => ({ current: { goals: [] as GoalSummary[], available: true, loading: false, error: null as Error | null } }))
vi.mock('./goal-data', () => ({ useGoalList: () => list.current }))

import { bucketOf, DoneGoals } from './done-goals'

afterEach(cleanup)

const DAY = 86_400_000
const now = Date.parse('2026-12-01T12:00:00.000Z')
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const goal = (id: string, overrides: Partial<GoalSummary>): GoalSummary => ({ id, title: id, status: 'done', kind: 'once', ...overrides } as GoalSummary)

describe('bucketOf', () => {
  it('groups by how long ago a goal was finished', () => {
    const at = (days: number) => new Date(now - days * DAY).toISOString()
    expect(bucketOf(at(0), now)).toBe('This week')
    expect(bucketOf(at(6.9), now)).toBe('This week')
    expect(bucketOf(at(7), now)).toBe('Last week')
    expect(bucketOf(at(14), now)).toBe('Two to four weeks ago')
    expect(bucketOf(at(28), now)).toBe('Older')
    expect(bucketOf(undefined, now)).toBe('Older')
  })
})

describe('DoneGoals', () => {
  const renderDone = () => render(<MemoryRouter><DoneGoals workspaceId="w1" /></MemoryRouter>)

  it('lists only done goals, newest first, grouped and searchable', () => {
    list.current = { goals: [goal('Recent', { doneAt: ago(1) }), goal('Older one', { doneAt: ago(40) }), goal('Newest', { doneAt: ago(0) }), goal('Open', { status: 'active' as GoalSummary['status'] })], available: true, loading: false, error: null }
    renderDone()
    expect([...document.querySelectorAll('[data-slot="done-goal"] b')].map((b) => b.textContent)).toEqual(['Newest', 'Recent', 'Older one'])
    expect(screen.getByText('This week')).toBeTruthy()
    expect(screen.getByText('Older')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Find a done goal'), { target: { value: 'older' } })
    expect([...document.querySelectorAll('[data-slot="done-goal"] b')].map((b) => b.textContent)).toEqual(['Older one'])
    fireEvent.change(screen.getByLabelText('Find a done goal'), { target: { value: 'zzz' } })
    expect(screen.getByText('No done goal matches.')).toBeTruthy()
  })

  it('tells a failed read apart from a cezar without goals', () => {
    list.current = { goals: [], available: false, loading: false, error: new Error('Server unreachable') }
    renderDone()
    expect(screen.getByText('Done goals could not load')).toBeTruthy()
    expect(screen.getByText('Server unreachable')).toBeTruthy()
    cleanup()
    list.current = { goals: [], available: false, loading: false, error: null }
    renderDone()
    expect(screen.getByText('This cezar does not keep goals yet.')).toBeTruthy()
  })
})
