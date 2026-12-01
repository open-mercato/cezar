import { ChevronRightIcon } from 'lucide-react'
import { Link } from 'react-router'

import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { routinesPath } from '../paths'
import { attentionOf, stateDot } from '../routines-model'
import { plainLine, RoutineDot } from '../routines-page'
import { useWorkspaceRoutines } from '../routines-source'

/** The goal panel's Routines section (prototype task rail): the routines serving this goal, each opening on the Routines page. */
export function GoalRoutines({ manager, goalId }: { manager: ManagerSummary; goalId: string }) {
  const { routines, loading } = useWorkspaceRoutines(manager)
  const mine = routines.filter((routine) => routine.goalId === goalId)
  if (loading || mine.length === 0) return null
  const base = routinesPath(manager.id)
  return (
    <section data-slot="goal-panel-routines" className="flex flex-col gap-0.5">
      <h3 className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-meta font-semibold text-muted-foreground">
        Routines <span className="tabular-nums">{mine.length}</span>
      </h3>
      {mine.map((routine) => (
        <Link
          key={routine.id}
          to={`${base}?routine=${encodeURIComponent(routine.id)}`}
          data-slot="goal-panel-routine"
          className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-muted"
        >
          <RoutineDot tone={stateDot(routine, attentionOf(routine, []))} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-ui">{routine.title}</span>
            <span className="block truncate text-meta text-muted-foreground">{plainLine(routine)}</span>
          </span>
        </Link>
      ))}
      <Link to={base} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-ui hover:bg-muted">
        All routines
        <span className="flex-1" />
        <ChevronRightIcon aria-hidden="true" className="size-3.5" />
      </Link>
    </section>
  )
}
