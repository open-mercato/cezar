import type { ReferenceStatus } from '@open-mercato/cezar-api-client'

import { itemPrKey } from './goal-checklist-quick-chips'
import type { ItemPr } from './goal-whats-left'

export interface ChecklistPrGroup {
  key: string
  pr: ItemPr
  /** Member item ids, in checklist order; the first is the row the group stands in for. */
  ids: string[]
}

const PR_GROUP_STATUS: Partial<Record<ReferenceStatus, string>> = {
  ready: 'ready to merge',
  'changes-requested': 'changes requested',
  'checks-failing': 'checks failing',
  'checks-pending': 'checks running',
  'review-required': 'waiting for review',
  draft: 'draft',
}

/** "ready to merge", "checks failing", … for a group's header; an unknown status reads as open. */
export function prGroupStatusText(status: ReferenceStatus | undefined): string {
  return (status && PR_GROUP_STATUS[status]) ?? 'open'
}

/**
 * Open items whose work sits in the same open PR, so the checklist shows that PR once instead of
 * one chip per item (item-4a914d). `ordered` is the open list in display order; a PR only one item
 * carries stays on that item's row.
 */
export function groupOpenItemsByPr(
  ordered: ReadonlyArray<{ id: string }>,
  openPr: (id: string) => ItemPr | undefined,
): { groups: ChecklistPrGroup[]; groupOf: Map<string, ChecklistPrGroup> } {
  const byKey = new Map<string, ChecklistPrGroup>()
  for (const item of ordered) {
    const pr = openPr(item.id)
    if (!pr) continue
    const key = itemPrKey(pr)
    const group = byKey.get(key)
    if (group) group.ids.push(item.id)
    else byKey.set(key, { key, pr, ids: [item.id] })
  }
  const groups = [...byKey.values()].filter((group) => group.ids.length > 1)
  const groupOf = new Map(groups.flatMap((group) => group.ids.map((id) => [id, group] as const)))
  return { groups, groupOf }
}
