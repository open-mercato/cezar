import type { ManagerMessage } from '@open-mercato/cezar-api-client'

import type { MyMessage } from '@/components/my-messages/my-messages'
import { managerMyMessages } from '@/routes/manager/use-manager-my-messages'

import { decisionQuestion } from './goal/goal-reply-line'

/**
 * What ▲ / ▼ step over in a goal or workspace chat (item-131d7d): your messages and the
 * questions asked you, in the order the chat shows them. `open` names the open decisions shown
 * as an "Asked you" line; `skip` those with no row on screen (the one in the reply box).
 */
export function chatNavItems(
  rows: readonly (ManagerMessage | { id: string; reports: unknown })[],
  { open = new Set<string>(), skip = new Set<string>() }: { open?: ReadonlySet<string>; skip?: ReadonlySet<string> } = {},
): MyMessage[] {
  const out: MyMessage[] = []
  rows.forEach((row, order) => {
    if ('reports' in row || skip.has(row.id)) return
    if (row.kind === 'user') {
      if (row.reviewReceiptAnswer) return
      for (const item of managerMyMessages([row])) out.push({ ...item, order })
      return
    }
    const asked = row.kind === 'assistant' ? row.ask !== undefined : row.kind === 'action' && open.has(row.id)
    if (asked) out.push({ id: row.id, order, ts: row.at, text: `Asked you: ${decisionQuestion(row as Parameters<typeof decisionQuestion>[0])}`, images: 0, files: 0 })
  })
  return out
}
