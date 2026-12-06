import type { ManagerSummary } from '@open-mercato/cezar-api-client'

/**
 * Workspace home V1 (spec 2026-11-26-manager-workspace/workspace-home, DECISIONS.md): the rows under
 * the input are predicted next actions, never waiting questions, decisions, merges or proposals —
 * those live in To-dos and the goal chats.
 */
export type WorkspacePredictionIcon = 'merge' | 'fix' | 'continue' | 'review' | 'release' | 'open' | 'start'

export type WorkspacePrediction = {
  /** Stable across refetches, so a row never re-mounts while the user reads it. */
  id: string
  icon: WorkspacePredictionIcon
  /** The bold lead word(s), e.g. "Fix", "Continue", "Open". */
  label: string
  /** The object of the action, e.g. "failing CI on PR 2616". */
  title: string
  /** What a click does, e.g. "Prefills the request; you press Send". */
  detail: string
  /** Prefill puts `text` in the home input (it then goes through the normal Say routing); open navigates. */
  action: { kind: 'prefill'; text: string } | { kind: 'open'; to: string }
}

/** At most this many rows: the home stays one calm place to look. */
export const MAX_PREDICTIONS = 3

export function useWorkspacePredictions(_workspace: ManagerSummary): { predictions: WorkspacePrediction[]; loading: boolean } {
  return { predictions: [], loading: false }
}
