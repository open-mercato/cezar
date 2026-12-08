/**
 * The phone's Needs you tab (item-3f6bbf, spec 2026-12-04-phone-bottom-nav): only what waits on the
 * user, across every workspace. The attention list's live cards (questions, approvals, merges and
 * reviews, failed tasks) and checklist items waiting on the user that no card already covers, newest last.
 * One list feeds both the page and the bar's count, so the badge always equals the rows.
 */
import { parseQuestionKey, type AttentionItem, type AttentionOverride } from '@open-mercato/cezar-api-client'

import { isHidden, itemTarget } from '@/routes/now/now-triage-model'

import { openTodoGroups, type TodoRow } from './todos-model'
import { placeOf, placeTasks, type TaskPlace, type WorkspaceIndex } from './workspace-index'

export interface NeedsYouCard {
  kind: 'card'
  key: string
  item: AttentionItem
  place: TaskPlace
}

export interface NeedsYouItem {
  kind: 'item'
  key: string
  row: TodoRow
}

export type NeedsYouRow = NeedsYouCard | NeedsYouItem

type Index = Pick<WorkspaceIndex, 'workspaces' | 'goals' | 'checklistTasks'>

/** The message a card stands for, so a checklist item raised from it is not listed twice. */
function cardMessageId(item: AttentionItem): string | undefined {
  if (item.actionId) return item.actionId
  const source = item.questionKey ? parseQuestionKey(item.questionKey) : null
  return source?.kind === 'manager' ? source.messageId : undefined
}

const rowTime = (row: NeedsYouRow) =>
  (row.kind === 'card' ? row.item.since : row.row.goal.checklist?.mine?.find((entry) => entry.id === row.row.item.id)?.addedAt) ?? ''

export function needsYouRows(
  index: Index,
  attention: { items: readonly AttentionItem[]; overrides?: readonly AttentionOverride[] } | undefined,
  pendingQuestions: ReadonlySet<string> = new Set(),
): NeedsYouRow[] {
  const items = (attention?.items ?? []).filter((item) => !item.settled && !isHidden(itemTarget(item), attention?.overrides, pendingQuestions))
  const places = placeTasks(items.flatMap((item) => (item.projectId && item.runId ? [{ projectId: item.projectId, id: item.runId }] : [])), index)
  const byId = new Map(index.workspaces.map((workspace) => [workspace.id, workspace]))
  const cards = items.map((item): NeedsYouCard => {
    if (item.managerId) {
      const workspace = byId.get(item.managerId)
      const goal = item.goalId ? index.goals.get(item.managerId)?.find((entry) => entry.id === item.goalId) : undefined
      return { kind: 'card', key: item.key, item, place: { workspace, goal } }
    }
    const place = item.projectId && item.runId ? placeOf(places, item.projectId, item.runId) : { workspace: undefined, goal: undefined }
    return { kind: 'card', key: item.key, item, place }
  })
  const messages = new Set(items.flatMap((item) => cardMessageId(item) ?? []))
  const runs = new Set(items.flatMap((item) => (item.runId ? [item.runId] : [])))
  const covered = (row: TodoRow) => {
    const { item } = row
    if (item.fromMessageId && messages.has(item.fromMessageId)) return true
    const run = item.work?.worker?.runId ?? item.task?.runId
    return run !== undefined && runs.has(run)
  }
  const rows = openTodoGroups(index)
    .flatMap((group) => group.goals.flatMap((goal) => goal.rows))
    .filter((row) => row.needsYou && !covered(row))
    .map((row): NeedsYouItem => ({ kind: 'item', key: row.key, row }))
  // Newest last (spec index.html § First tab); a row with no time keeps its place at the top.
  return [...cards, ...rows].sort((a, b) => rowTime(a).localeCompare(rowTime(b)))
}
