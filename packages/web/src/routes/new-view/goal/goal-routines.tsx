import { ChevronRightIcon } from 'lucide-react'
import { Link, useNavigate } from 'react-router'

import { cn } from '@/lib/utils'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { routinesPath } from '../paths'
import { attentionOf, stateDot } from '../routines-model'
import { useNewViewPhone } from '../new-view-shell'
import { RoutineDot, RoutineLine, routineMenuItems, RowButtons } from '../routines-page'
import { RowMenu, useRowMenu } from '../row-menu'
import { useRoutineActions, useWorkspaceRoutines, type Routine, type RoutineActions } from '../routines-source'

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
        return <RailRoutine key={routine.id} routine={routine} actions={actions} phone={phone} onOpen={() => void navigate(to)} to={to} navigate={(path) => void navigate(path)} />
      })}
      <Link to={base} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-ui hover:bg-muted">
        All routines
        <span className="flex-1" />
        <ChevronRightIcon aria-hidden="true" className="size-3.5" />
      </Link>
    </section>
  )
}

function RailRoutine({ routine, actions, phone, to, onOpen, navigate }: { routine: Routine; actions: RoutineActions; phone: boolean; to: string; onOpen: () => void; navigate: (to: string) => void }) {
  const menu = useRowMenu({ nativeLinkMenu: true })
  return (
    <div {...menu.press} data-slot="goal-panel-routine" className={cn('group/rail relative flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-muted', menu.press.className)}>
      <RoutineDot tone={stateDot(routine, attentionOf(routine, []))} />
      <span className="min-w-0 flex-1">
        <Link to={to} className="block truncate text-ui outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50">{routine.title}</Link>
        <RoutineLine routine={routine} actions={actions} />
        {/* Above the row's link overlay. */}
        <span className="relative z-10 block">
          <RowButtons routine={routine} actions={actions} phone={phone} onOpen={onOpen} hoverGroup="group-hover/rail:opacity-100" />
        </span>
      </span>
      <RowMenu label={`More for “${routine.title}”`} title={routine.title} items={routineMenuItems(routine, actions, onOpen, navigate)} open={menu.open} onOpenChange={menu.setOpen} reveal="group-hover/rail:opacity-100" className="-my-1 size-6 text-soft-foreground" />
    </div>
  )
}
