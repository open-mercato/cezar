import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/api/client'

import { RunNowButton } from './run-now-button'
import type { Routine, RoutineRun } from './routines-source'

const job = (runs: RoutineRun[] = []) => ({ id: 'job:j1', pending: false, runs, source: { kind: 'job', managerId: 'm1', job: { id: 'j1' } } }) as unknown as Routine
const automation = (runs: RoutineRun[] = []) => ({ id: 'automation:p:a1', pending: false, runs, source: { kind: 'automation', projectId: 'p', automationId: 'a1', automationKind: 'schedule' } }) as unknown as Routine
const run = (state: RoutineRun['state'], at = new Date().toISOString()): RoutineRun => ({ id: `r-${state}`, at, state, text: state, dest: { label: '' } })

const button = () => document.querySelector('[data-slot="run-now-button"]') as HTMLButtonElement
const note = () => document.querySelector('[data-slot="run-now-note"]')?.textContent

describe('Run now button', () => {
  afterEach(() => { cleanup(); vi.useRealTimers() })

  it('rests on its idleLabel, and still shows its progress words in between', async () => {
    let finish!: () => void
    vi.useFakeTimers()
    render(<RunNowButton routine={job()} actions={{ runNow: vi.fn(() => new Promise<void>((resolve) => { finish = resolve })) }} idleLabel="Run again" />)
    expect(button().textContent).toBe('Run again')
    fireEvent.click(button())
    expect(button().textContent).toBe('Running…')
    await act(async () => { finish() })
    expect(button().textContent).toBe('Started')
    await act(async () => { vi.advanceTimersByTime(7000) })
    expect(button().textContent).toBe('Run again')
  })

  it('goes idle → running… → started → idle', async () => {
    let finish!: () => void
    const runNow = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    vi.useFakeTimers()
    render(<RunNowButton routine={job()} actions={{ runNow }} />)
    expect(button().textContent).toBe('Run now')
    fireEvent.click(button())
    expect(runNow).toHaveBeenCalledTimes(1)
    expect(button().textContent).toBe('Running…')
    expect(button().disabled).toBe(true)
    await act(async () => { finish() })
    expect(button().textContent).toBe('Started')
    await act(async () => { vi.advanceTimersByTime(7000) })
    expect(button().textContent).toBe('Run now')
    expect(button().disabled).toBe(false)
  })

  it('a job queued behind the manager\'s turn shows Queued until its run appears, past 6 s (#2616)', async () => {
    vi.useFakeTimers()
    const clicked = Date.now()
    const { rerender } = render(<RunNowButton routine={job()} actions={{ runNow: vi.fn(async () => ({ queued: true })) }} />)
    await act(async () => { fireEvent.click(button()) })
    expect(button().textContent).toBe('Queued')
    expect(button().disabled).toBe(true)
    expect(note()).toBe('Runs when the manager’s current turn ends')
    await act(async () => { vi.advanceTimersByTime(60_000) })
    expect(button().textContent).toBe('Queued')
    rerender(<RunNowButton routine={job([run('running', new Date(clicked + 60_000).toISOString())])} actions={{ runNow: vi.fn() }} />)
    expect(button().textContent).toBe('Running')
    await act(async () => { vi.advanceTimersByTime(0) })
    expect(note()).toBeUndefined()
  })

  it('is disabled as Running while the routine has a live or queued run', () => {
    const { rerender } = render(<RunNowButton routine={job([run('running')])} actions={{ runNow: vi.fn() }} />)
    expect(button().textContent).toBe('Running')
    expect(button().disabled).toBe(true)
    rerender(<RunNowButton routine={automation([run('queued')])} actions={{ runNow: vi.fn() }} />)
    expect(button().disabled).toBe(true)
  })

  it.each([
    ['this job is already running', 'Already running'],
    ['A watch check is read-only: it may ask the user to act, it may not act.', 'A watch check is running · try again in a moment'],
    ['a watch check is running: try again in a moment', 'A watch check is running · try again in a moment'],
    ['another job is running: try again in a moment', 'Another job is running · try again in a moment'],
    ['manager inactive','The manager is inactive · turn it on to run this'],
  ])('a job’s 409 (%s) is a calm inline note, not a failure', async (reason, text) => {
    render(<RunNowButton routine={job()} actions={{ runNow: vi.fn(async () => { throw new ApiError(409, reason) }) }} />)
    await act(async () => { fireEvent.click(button()) })
    expect(note()).toBe(text)
    expect(document.querySelector('[data-slot="run-now-note"]')?.className).toContain('text-muted-foreground')
    expect(button().textContent).toBe('Run now')
  })

  it('a 409 while the run shows up live keeps the button disabled as Running', async () => {
    const { rerender } = render(<RunNowButton routine={job()} actions={{ runNow: vi.fn(async () => { throw new ApiError(409, 'this job is already running') }) }} />)
    await act(async () => { fireEvent.click(button()) })
    rerender(<RunNowButton routine={job([run('running')])} actions={{ runNow: vi.fn() }} />)
    expect(button().textContent).toBe('Running')
    expect(button().disabled).toBe(true)
    expect(note()).toBe('Already running')
  })

  it('shows the error’s reason inline and retries', async () => {
    const runNow = vi.fn().mockRejectedValueOnce(new ApiError(409, 'this instant was already launched')).mockResolvedValueOnce(undefined)
    render(<RunNowButton routine={automation()} actions={{ runNow }} />)
    await act(async () => { fireEvent.click(button()) })
    expect(note()).toBe('this instant was already launched')
    expect(button().textContent).toBe('Retry')
    await act(async () => { fireEvent.click(button()) })
    expect(runNow).toHaveBeenCalledTimes(2)
    expect(button().textContent).toBe('Started')
    expect(note()).toBeUndefined()
  })

  it('hides for a routine still waiting for its yes', () => {
    render(<RunNowButton routine={{ ...job(), pending: true }} actions={{ runNow: vi.fn() }} />)
    expect(button()).toBeNull()
  })
})
