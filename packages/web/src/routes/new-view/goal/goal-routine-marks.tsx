/**
 * Which routine a goal-log row belongs to (design routine-log-attribution.html, variant A): a
 * lettered marker on each run row and on the matching routine card, hover linking between them,
 * and a focus that shows one routine's runs. With fewer than two routines there are no marks and
 * the log renders as before.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'

import { cn } from '@/lib/utils'

import type { Routine, RoutineRun } from '../routines-source'
import { isLive, runTask } from './goal-routine-runs'

export interface RoutineMark {
  /** A, B, C… in the routine cards' order: the letter carries the meaning, the hue only repeats it. */
  letter: string
  hue: string
}

// Per-theme goal tokens, at a 15% fill: quiet enough for every row.
const HUES = [
  'bg-goal-violet/15 text-goal-violet',
  'bg-goal-teal/15 text-goal-teal',
  'bg-goal-amber/15 text-goal-amber',
  'bg-goal-pink/15 text-goal-pink',
  'bg-goal-blue/15 text-goal-blue',
]

const letterOf = (index: number) => {
  let letters = ''
  for (let n = index; n >= 0; n = Math.floor(n / 26) - 1) letters = String.fromCharCode(65 + (n % 26)) + letters
  return letters
}

/** Every routine's mark, in card order; empty when the goal has fewer than two routines. */
export function routineMarks(routines: ReadonlyArray<Pick<Routine, 'id'>>): ReadonlyMap<string, RoutineMark> {
  if (routines.length < 2) return new Map()
  return new Map(routines.map((routine, index) => [routine.id, { letter: letterOf(index), hue: HUES[index % HUES.length]! }]))
}

/** The routine behind each live run's task, keyed `projectId/runId`: the working line names it. */
export function liveTaskRoutines<R extends Pick<Routine, 'id' | 'runs'>>(routines: readonly R[]): ReadonlyMap<string, R> {
  const byTask = new Map<string, R>()
  for (const routine of routines) {
    for (const run of routine.runs as readonly RoutineRun[]) {
      const task = isLive(run) ? runTask(run) : undefined
      if (task) byTask.set(`${task.projectId}/${task.runId}`, routine)
    }
  }
  return byTask
}

/** The routine a row or card points at, and from where. */
export interface HoverTarget { id: string; from: 'row' | 'card' }

/** The hovered routine, outside React state: a hover re-renders only what it lights. */
export interface HoverStore {
  get: () => HoverTarget | null
  set: (target: HoverTarget | null) => void
  subscribe: (listener: () => void) => () => void
}

export function createHoverStore(): HoverStore {
  let current: HoverTarget | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set: (target) => {
      if (target?.id === current?.id && target?.from === current?.from) return
      current = target
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export interface RoutineMarksValue {
  marks: ReadonlyMap<string, RoutineMark>
  titles: ReadonlyMap<string, string>
  /** The routine whose runs alone the log shows; null shows every run. */
  focus: string | null
  setFocus: (id: string | null) => void
  hover: HoverStore
}

const NO_MARKS: RoutineMarksValue = {
  marks: new Map(),
  titles: new Map(),
  focus: null,
  setFocus: () => {},
  hover: createHoverStore(),
}

const RoutineMarksContext = createContext<RoutineMarksValue>(NO_MARKS)

export const useRoutineMarks = () => useContext(RoutineMarksContext)

/**
 * One goal's marks, focus and hover for its log, cards and working line. Focus is view state of
 * this goal: it resets with the goal and drops when its routine leaves.
 */
export function RoutineMarksProvider({ routines, goalId, onFocus, children }: {
  routines: ReadonlyArray<Pick<Routine, 'id' | 'title'>>
  goalId: string
  /** After a focus is set (a phone closes the routines sheet). */
  onFocus?: (() => void) | undefined
  children: ReactNode
}) {
  const [hover] = useState(createHoverStore)
  const after = useRef(onFocus)
  useEffect(() => { after.current = onFocus })
  const [chosen, setChosen] = useState<{ goalId: string; id: string } | null>(null)
  const marks = useMemo(() => routineMarks(routines), [routines])
  const titles = useMemo(() => new Map(routines.map((routine) => [routine.id, routine.title])), [routines])
  const focus = chosen?.goalId === goalId && marks.has(chosen.id) ? chosen.id : null
  // A card removed under the pointer never sends mouseleave, and a focus on a routine that left
  // must not come back with it: both drop when their routine leaves the marks.
  useEffect(() => {
    const target = hover.get()
    if (target && !marks.has(target.id)) hover.set(null)
    setChosen((was) => (was && !marks.has(was.id) ? null : was))
  }, [hover, marks])
  // Another goal starts clean: no hover, no focus.
  useEffect(() => {
    hover.set(null)
    setChosen((was) => (was && was.goalId !== goalId ? null : was))
  }, [hover, goalId])
  const value = useMemo<RoutineMarksValue>(() => ({
    marks,
    titles,
    focus,
    setFocus: (id) => {
      setChosen(id ? { goalId, id } : null)
      hover.set(null)
      if (id) after.current?.()
    },
    hover,
  }), [marks, titles, focus, goalId, hover])
  return <RoutineMarksContext.Provider value={value}>{children}</RoutineMarksContext.Provider>
}

/**
 * How a hover touches `id`: `lit` when it is the hovered routine, `faded` when a card points at
 * another one (its rows stay bright, the rest step back). Re-renders only when that answer changes.
 */
export function useRoutineHover(id: string | undefined): 'lit' | 'faded' | null {
  const { hover, marks } = useRoutineMarks()
  const read = () => {
    const target = hover.get()
    // A card unmounted under the pointer never sends its mouseleave: ignore a routine that left.
    if (!target || !id || !marks.has(target.id)) return null
    if (target.id === id) return 'lit'
    return target.from === 'card' ? 'faded' : null
  }
  return useSyncExternalStore(hover.subscribe, read, () => null)
}

/** Hover handlers that light `id` on the other side (row ↔ card). */
export function useHoverLink(id: string | undefined, from: HoverTarget['from']) {
  const { hover, marks } = useRoutineMarks()
  if (!id || !marks.has(id)) return {}
  return {
    onMouseEnter: () => hover.set({ id, from }),
    onMouseLeave: () => { if (hover.get()?.id === id) hover.set(null) },
  }
}

/**
 * The lettered marker. As a button it focuses its routine (a tap on a phone, a click on desktop);
 * pressed again it shows every run.
 */
export function RoutineMarker({ routineId, interactive = false, className }: { routineId: string; interactive?: boolean; className?: string }) {
  const { marks, titles, focus, setFocus } = useRoutineMarks()
  const mark = marks.get(routineId)
  if (!mark) return null
  const title = titles.get(routineId) ?? ''
  const look = cn('inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] text-micro leading-none font-semibold tabular-nums', mark.hue, className)
  if (!interactive) return <span data-slot="goal-routine-mark" aria-hidden="true" title={title} className={look}>{mark.letter}</span>
  const pressed = focus === routineId
  return (
    <button
      type="button"
      data-slot="goal-routine-mark"
      aria-pressed={pressed}
      aria-label={pressed ? `Show every routine's runs` : `Show only ${title}'s runs`}
      title={title}
      onClick={(event) => { event.stopPropagation(); setFocus(pressed ? null : routineId) }}
      className={cn(look, 'outline-none hover:ring-1 hover:ring-current focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5')}
    >
      {mark.letter}
    </button>
  )
}

/** "Only [A] Fix … · Show all 3": the way back from a focus, pinned above the log. */
export function RoutineFocusBar({ runCount }: { runCount: number }) {
  const { focus, marks, titles, setFocus } = useRoutineMarks()
  if (!focus) return null
  return (
    <div data-slot="goal-routine-focus" className="sticky top-0 z-10 -mb-2 flex min-w-0 items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-meta text-muted-foreground shadow-sm">
      <RoutineMarker routineId={focus} />
      <span className="shrink-0">Only</span>
      <span className="min-w-0 truncate text-foreground">{titles.get(focus)}</span>
      <span className="shrink-0 whitespace-nowrap text-soft-foreground">· {runCount} {runCount === 1 ? 'run' : 'runs'}</span>
      <button
        type="button"
        data-slot="goal-routine-focus-clear"
        onClick={() => setFocus(null)}
        className="ml-auto shrink-0 rounded-md px-1.5 py-0.5 whitespace-nowrap text-violet outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2"
      >
        Show all {marks.size}
      </button>
    </div>
  )
}
