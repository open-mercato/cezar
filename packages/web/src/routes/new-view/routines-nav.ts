import { useEffect, useMemo, useState } from 'react'

import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { attentionOf, findOverlaps, needItems, readKeptApart, subscribeKeptApart } from './routines-model'
import { useWorkspaceRoutines } from './routines-source'

export interface RoutinesNavCount {
  /** Routines that still run (all of them, paused included). */
  total: number
  /** Things to look at, counted as the Routines page flags them. */
  toLookAt: number
}

/**
 * The sidebar's Routines row (prototype `nav-routines`): "2 to look at" when something is flagged,
 * else how many routines there are. `null` while loading or when the workspace has none: the row
 * then shows no count.
 */
export function useRoutinesNavCount(workspace: ManagerSummary | undefined): RoutinesNavCount | null {
  const { routines, loading } = useWorkspaceRoutines(workspace)
  // "Keep them apart" on the page drops an overlap from this count too.
  const [keptApart, setKeptApart] = useState(readKeptApart)
  useEffect(() => subscribeKeptApart(() => setKeptApart(readKeptApart())), [])
  return useMemo(() => {
    if (loading || routines.length === 0) return null
    const overlaps = findOverlaps(routines, keptApart)
    const attention = new Map(routines.map((routine) => [routine.id, attentionOf(routine, overlaps)]))
    return { total: routines.length, toLookAt: needItems(routines, attention, overlaps).length }
  }, [routines, loading, keptApart])
}

/** The row's count text: "2 to look at", else the number of routines. */
export function routinesNavLabel(count: RoutinesNavCount | null): string | undefined {
  if (!count) return undefined
  return count.toLookAt ? `${count.toLookAt} to look at` : String(count.total)
}
