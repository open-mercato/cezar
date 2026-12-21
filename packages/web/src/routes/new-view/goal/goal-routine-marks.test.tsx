import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Routine, RoutineRun } from '../routines-source'
import { liveTaskRoutines, RoutineFocusBar, RoutineMarksProvider, routineMarks, useRoutineMarks } from './goal-routine-marks'
import { GoalRoutineRunRows, useOpenRuns, type RunRowsContext } from './goal-routine-run-rows'
import { runEntries, type ThreadRun } from './goal-routine-runs'

vi.mock('@/components/reference-chip', () => ({ ReferenceChip: () => null }))
vi.mock('../run-now-button', () => ({ RunNowButton: () => null }))

// Synthetic routines only; two share most of their name on purpose.
const API = { id: 'automation:p1:api', title: 'Fix alerts in api service', canRunNow: true } as Routine
const WEB = { id: 'automation:p1:web', title: 'Fix alerts in web app', canRunNow: true } as Routine
const DEPS = { id: 'automation:p1:deps', title: 'Patch dependency alerts', canRunNow: true } as Routine
const at = (hhmm: string) => new Date(2026, 4, 10, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3, 5))).toISOString()
const run = (routine: Routine, id: string, hhmm: string, over: Partial<RoutineRun> = {}): ThreadRun => ({ routine, run: { id, at: at(hhmm), state: 'done', text: 'Sample', dest: { label: 'Task' }, ...over } })
const RUNS = [run(API, 'a1', '09:00'), run(WEB, 'w1', '10:00'), run(DEPS, 'd1', '11:00'), run(API, 'a2', '12:00')]

function Log({ runs }: { runs: ThreadRun[] }) {
  const { focus } = useRoutineMarks()
  const shown = focus ? runs.filter((entry) => entry.routine.id === focus) : runs
  const context: RunRowsContext = { workspaceId: 'ws', routines: new Map([API, WEB, DEPS].map((item) => [item.id, item])), actions: { runNow: vi.fn() }, ...useOpenRuns() }
  return <><RoutineFocusBar runCount={shown.length} /><GoalRoutineRunRows entries={runEntries(shown)} context={context} /></>
}

const draw = (routines: Routine[], runs: ThreadRun[] = RUNS) => render(
  <MemoryRouter><RoutineMarksProvider routines={routines} goalId="g1"><Log runs={runs} /></RoutineMarksProvider></MemoryRouter>,
)
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-slot="goal-run-row"]')]

afterEach(cleanup)

describe('routineMarks', () => {
  it('letters routines in card order and gives none to a single routine', () => {
    expect(routineMarks([API]).size).toBe(0)
    expect([...routineMarks([API, WEB, DEPS]).values()].map((mark) => mark.letter)).toEqual(['A', 'B', 'C'])
    expect(routineMarks(Array.from({ length: 28 }, (_, index) => ({ id: `r${index}` }))).get('r27')?.letter).toBe('AB')
  })

  it('maps each live run’s task to its routine, finished runs left out', () => {
    const task = (runId: string) => ({ label: 'Task', task: { projectId: 'p1', runId } })
    const map = liveTaskRoutines([
      { id: API.id, runs: [{ id: 'x', at: at('09:00'), state: 'running', text: '', dest: task('t1') }, { id: 'y', at: at('08:00'), state: 'done', text: '', dest: task('t0') }] },
      { id: WEB.id, runs: [{ id: 'z', at: at('09:00'), state: 'queued', text: '', dest: task('t2') }] },
    ])
    expect([...map].map(([key, routine]) => [key, routine.id])).toEqual([['p1/t1', API.id], ['p1/t2', WEB.id]])
  })
})

describe('routine markers in the goal log', () => {
  it('draws no marker and no new chrome when the goal has one routine', () => {
    draw([API], RUNS.filter((entry) => entry.routine.id === API.id))
    expect(document.querySelector('[data-slot="goal-routine-mark"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-routine-focus"]')).toBeNull()
  })

  it('letters each row by its routine and focuses one routine from its marker, with Show all to go back', () => {
    draw([API, WEB, DEPS])
    expect(rows().map((row) => row.querySelector('[data-slot="goal-routine-mark"]')?.textContent)).toEqual(['A', 'B', 'C', 'A'])
    fireEvent.click(screen.getAllByRole('button', { name: `Show only ${WEB.title}'s runs` })[0]!)
    expect(rows().map((row) => row.dataset.routine)).toEqual([WEB.id])
    expect(screen.getByText(WEB.title)).toBeTruthy()
    // The marker's click focuses; it never also toggles the row's details.
    expect(document.querySelector('[data-slot="goal-run-details"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show all 3' }))
    expect(rows()).toHaveLength(4)
  })

  it('lights the hovered routine and fades the rest when a card points at it', () => {
    function Card() {
      const { hover } = useRoutineMarks()
      return <div data-testid="card" onMouseEnter={() => hover.set({ id: DEPS.id, from: 'card' })} />
    }
    render(<MemoryRouter><RoutineMarksProvider routines={[API, WEB, DEPS]} goalId="g1"><Card /><Log runs={RUNS} /></RoutineMarksProvider></MemoryRouter>)
    fireEvent.mouseEnter(screen.getByTestId('card'))
    expect(rows().map((row) => row.dataset.hover)).toEqual(['faded', 'faded', 'lit', 'faded'])
    fireEvent.mouseEnter(rows()[0]!)
    expect(rows().map((row) => row.dataset.hover)).toEqual(['lit', undefined, undefined, 'lit'])
  })

  it('drops a card hover when that routine leaves, so no row stays faded', () => {
    function Card() {
      const { hover } = useRoutineMarks()
      return <div data-testid="card" onMouseEnter={() => hover.set({ id: DEPS.id, from: 'card' })} />
    }
    const tree = (routines: Routine[]) => <MemoryRouter><RoutineMarksProvider routines={routines} goalId="g1"><Card /><Log runs={RUNS.filter((entry) => entry.routine.id !== DEPS.id)} /></RoutineMarksProvider></MemoryRouter>
    const view = render(tree([API, WEB, DEPS]))
    fireEvent.mouseEnter(screen.getByTestId('card'))
    expect(rows().map((row) => row.dataset.hover)).toEqual(['faded', 'faded', 'faded'])
    // Removed from its own card: the card unmounts under the pointer and never sends mouseleave.
    view.rerender(tree([API, WEB]))
    expect(rows().map((row) => row.dataset.hover)).toEqual([undefined, undefined, undefined])
  })
})
