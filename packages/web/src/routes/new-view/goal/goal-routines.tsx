import { ChevronRightIcon } from 'lucide-react'
import { Link, useNavigate } from 'react-router'

import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { routinesPath } from '../paths'
import { attentionOf, stateDot } from '../routines-model'
import { useNewViewPhone } from '../new-view-shell'
import { plainLine, RoutineDot, RowButtons } from '../routines-page'
import { useRoutineActions, useWorkspaceRoutines } from '../routines-source'

/**
 * The goal panel's Routines section (prototype `rtRailSection`): the routines serving this goal,
 * each opening on the Routines page, with Open failed run / Rerun / Run again as there.
 */
export function GoalRoutines({ manager, goalId }: { manager: ManagerSummary; goalId: string }) {
  const { routines, loading } = useWorkspaceRoutines(manager)
  const actions = useRoutineActions(manager)
  const phone = useNewViewPhone()
  const navigate = useNavigate()
  const mine = routines.filter((routine) => routine.goalId === goalId)
  if (loading || mine.length === 0) return null
  const base = routinesPath(manager.id)
  return (
    <section data-slot="goal-panel-routines" className="flex flex-col gap-0.5">
      <h3 className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-meta font-semibold text-muted-foreground">
        Routines <span className="tabular-nums">{mine.length}</span>
      </h3>
      {mine.map((routine) => {
        const to = `${base}?routine=${encodeURIComponent(routine.id)}`
        return (
          <div key={routine.id} data-slot="goal-panel-routine" className="group/rail relative flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-muted">
            <RoutineDot tone={stateDot(routine, attentionOf(routine, []))} />
            <span className="min-w-0 flex-1">
              <Link to={to} className="block truncate text-ui outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50">{routine.title}</Link>
              <span className="block truncate text-meta text-muted-foreground">{plainLine(routine)}</span>
              {/* Above the row's link overlay. */}
              <span className="relative z-10 block">
                <RowButtons routine={routine} actions={actions} phone={phone} onOpen={() => void navigate(to)} hoverGroup="group-hover/rail:opacity-100" />
              </span>
            </span>
          </div>
        )
      })}
      <Link to={base} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-ui hover:bg-muted">
        All routines
        <span className="flex-1" />
        <ChevronRightIcon aria-hidden="true" className="size-3.5" />
      </Link>
    </section>
  )
}
