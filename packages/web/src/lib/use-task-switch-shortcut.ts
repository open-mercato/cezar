import * as React from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'react-router'

import { runsForProjectQueryOptions, useHealth, useProjects, useRunsForProject } from '@/api/queries'
import { taskIdFromPath } from '@/components/task-palette/task-palette'

import { shortcutsBlocked } from './keybindings'
import { useActiveProjectId, useNavigate } from './project-router'
import { stepTaskRing, taskRing, type RingDirection } from './task-ring'
import { trackTaskSwitched } from './telemetry'

/** The ring an ⌥-arrow keydown walks, or null when it is not one. ⇧ picks the Needs-you ring. */
export function taskSwitchFromEvent(
  event: Pick<KeyboardEvent, 'key' | 'altKey' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'repeat'>,
): { direction: RingDirection; needsYouOnly: boolean } | null {
  if (!event.altKey || event.metaKey || event.ctrlKey || event.repeat) return null
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return null
  return { direction: event.key === 'ArrowUp' ? 'previous' : 'next', needsYouOnly: event.shiftKey }
}

/** The desktop shell's global ⌃⌥↑/⌃⌥↓ (packages/desktop, `register_task_switch_shortcuts`)
 *  lands here with `detail` `'previous'` | `'next'`: the Needs-you ring, from any app. */
export const SWITCH_TASK_EVENT = 'cezar:switch-task'

/**
 * ⌥↑/⌥↓ and ⌥⇧↑/⌥⇧↓ — previous/next task, and previous/next task that needs you — on every
 * page of the project on screen. Fires while typing too (Slack's ⌥↑/↓ does, and a text field's
 * paragraph jump is the only thing it displaces), but not in the terminal, where ⌥ sequences
 * are the shell's, and not under a dialog or menu.
 */
export function useTaskSwitchShortcut(onDemand = false): void {
  const queryClient = useQueryClient()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const activeProjectId = useActiveProjectId()
  const projects = useProjects(!onDemand)
  const health = useHealth()
  const bootProjectId = projects.data?.bootProject ?? health.data?.bootProject ?? null
  const runs = useRunsForProject(activeProjectId, bootProjectId, undefined, !onDemand)
  const state = React.useRef({ pathname, runs: runs.data, navigate, activeProjectId, bootProjectId })
  state.current = { pathname, runs: runs.data, navigate, activeProjectId, bootProjectId }

  React.useEffect(() => {
    const step = async (direction: RingDirection, needsYouOnly: boolean) => {
      const now = state.current
      const rows = onDemand
        ? await queryClient.fetchQuery(runsForProjectQueryOptions(now.activeProjectId, now.bootProjectId)).catch(() => undefined)
        : now.runs
      if (state.current.pathname !== now.pathname || state.current.activeProjectId !== now.activeProjectId || shortcutsBlocked()) return
      const target = stepTaskRing(taskRing(rows ?? [], needsYouOnly), taskIdFromPath(now.pathname), direction)
      if (target === null) return
      trackTaskSwitched('arrow')
      now.navigate(`/tasks/${target}`)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const chord = taskSwitchFromEvent(event)
      if (!chord || event.defaultPrevented) return
      if (event.target instanceof HTMLElement && event.target.closest('.xterm')) return
      if (shortcutsBlocked()) return
      event.preventDefault()
      void step(chord.direction, chord.needsYouOnly)
    }
    // From the shell the window was just raised: a dialog on screen is what the user came back
    // to, so it keeps the keyboard and the press does nothing, as for the in-window chord.
    const onSwitch = (event: Event) => {
      const direction = (event as CustomEvent<unknown>).detail
      if ((direction !== 'previous' && direction !== 'next') || shortcutsBlocked()) return
      step(direction, true)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener(SWITCH_TASK_EVENT, onSwitch)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener(SWITCH_TASK_EVENT, onSwitch)
    }
  }, [onDemand, queryClient])
}

/** The hook as global chrome, mounted beside the palettes in `AppShellContainer`. */
export function TaskSwitchShortcut({ onDemand = false }: { onDemand?: boolean }): null {
  useTaskSwitchShortcut(onDemand)
  return null
}
