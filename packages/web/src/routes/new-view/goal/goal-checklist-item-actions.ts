import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useNavigate } from 'react-router'

import { goalQueryKeys, sendGoalMessage, updateGoal, updateGoalChecklistItem } from '@/api/goals'
import { toast } from '@/components/ui/toaster'
import { inlineReferenceText } from '@/lib/managers'
import type { GoalDetailResponse, ManagerMessagesResponse, SendGoalMessageInput } from '@open-mercato/cezar-api-client'

import { goalPath } from '../paths'
import { emptyChecklist, type WhatsLeftItem } from './goal-whats-left'

/** Mark as done's Undo window: the manager hears about the tick only once it has passed. */
export const MARK_DONE_UNDO_MS = 5_000

export interface ChecklistItemActions {
  askStatus: (item: WhatsLeftItem) => Promise<void>
  markDone: (item: WhatsLeftItem) => Promise<void>
  reopen: (item: WhatsLeftItem) => Promise<void>
  /** Ticked by the user (Mark as done or an earlier tick), so Done offers Reopen. */
  canReopen: (item: WhatsLeftItem) => boolean
}

export const statusQuestion = (title: string) => `What’s the status of “${title}”?`
export const markedDoneNotice = (title: string) => `I marked “${title}” as done myself. No more work is needed on it; leave its task as it is.`
export const reopenedNotice = (title: string) => `I reopened “${title}”: it is not done yet.`

const plainTitle = (item: WhatsLeftItem) => inlineReferenceText(item.title).replace(/\s+/g, ' ').trim().slice(0, 500) || item.id

/** A pausable one-shot timer: reading the Undo toast holds it, as Needs you's close does. */
function pausableTimer(ms: number, fire: () => void) {
  let remaining = ms
  let startedAt = Date.now()
  let handle: ReturnType<typeof setTimeout> | undefined = setTimeout(fire, ms)
  return {
    hold(held: boolean) {
      if (held && handle !== undefined) {
        clearTimeout(handle)
        handle = undefined
        remaining = Math.max(0, remaining - (Date.now() - startedAt))
      } else if (!held && handle === undefined) {
        startedAt = Date.now()
        handle = setTimeout(fire, remaining)
      }
    },
    cancel() {
      if (handle !== undefined) clearTimeout(handle)
      handle = undefined
    },
  }
}

function storedGoal(client: QueryClient, managerId: string, goalId: string) {
  return client.getQueryData<GoalDetailResponse>(goalQueryKeys.detail(managerId, goalId))?.goal
}

/** Ask for status, Mark as done and Reopen on a checklist row's ⋯ menu. */
export function createChecklistItemActions({ client, managerId, goalId, paused, navigate }: {
  client: QueryClient
  managerId: string
  goalId: string
  /** A paused workspace holds the message for Resume instead of refusing it. */
  paused: boolean
  navigate: (to: string) => void
}): ChecklistItemActions {
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, goalId), exact: true }),
    client.invalidateQueries({ queryKey: goalQueryKeys.list(managerId), exact: true }),
  ])
  const say = async (item: WhatsLeftItem, text: string) => {
    const input: SendGoalMessageInput = { text, aboutItem: { id: item.id, title: plainTitle(item) }, ...(paused ? { hold: true as const } : {}) }
    const { message } = await sendGoalMessage(managerId, goalId, input)
    client.setQueryData<ManagerMessagesResponse>(goalQueryKeys.messages(managerId, goalId), (response) =>
      response ? { ...response, messages: [...response.messages.filter((m) => m.id !== message.id), message] } : response)
    void client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, goalId), exact: true })
    return message
  }
  // A stored item has its own route; a derived row (gap, PR, task, routine) is a tick in the goal's checklist.
  const tick = async (item: WhatsLeftItem, done: boolean) => {
    if (item.mine) {
      await updateGoalChecklistItem(managerId, goalId, item.id, done ? { done: true, by: 'user' } : { done: false })
    } else {
      const next = emptyChecklist(storedGoal(client, managerId, goalId)?.checklist)
      const ticked = { ...next.ticked }
      if (done) ticked[item.id] = true
      else delete ticked[item.id]
      await updateGoal(managerId, goalId, { checklist: { ...next, ticked } })
    }
    await refresh()
  }
  const failed = (what: string) => (cause: unknown) => {
    toast(`${what}: ${cause instanceof Error ? cause.message : String(cause)}`, { tone: 'danger' })
  }

  return {
    askStatus: async (item) => {
      try {
        const message = await say(item, statusQuestion(plainTitle(item)))
        navigate(`${goalPath(managerId, goalId)}#message-${encodeURIComponent(message.id)}`)
      } catch (cause) {
        failed('Could not ask for status')(cause)
      }
    },
    markDone: async (item) => {
      const title = plainTitle(item)
      try {
        await tick(item, true)
      } catch (cause) {
        failed('Could not mark it done')(cause)
        return
      }
      let undone = false
      const notice = pausableTimer(MARK_DONE_UNDO_MS, () => {
        if (!undone) void say(item, markedDoneNotice(title)).catch(failed('Could not tell the manager'))
      })
      toast(`Marked “${title}” done`, {
        durationMs: MARK_DONE_UNDO_MS,
        onHold: (held) => notice.hold(held),
        action: {
          label: 'Undo',
          onClick: () => {
            undone = true
            notice.cancel()
            void tick(item, false).catch(failed('Could not undo'))
          },
        },
      })
    },
    reopen: async (item) => {
      try {
        await tick(item, false)
        toast(`Reopened “${plainTitle(item)}”`)
        await say(item, reopenedNotice(plainTitle(item)))
      } catch (cause) {
        failed('Could not reopen it')(cause)
      }
    },
    canReopen: (item) => item.done && (item.mine
      ? item.doneBy === 'user'
      : storedGoal(client, managerId, goalId)?.checklist?.ticked?.[item.id] === true),
  }
}

export function useChecklistItemActions(managerId: string, goalId: string, paused: boolean): ChecklistItemActions {
  const client = useQueryClient()
  const navigate = useNavigate()
  return useMemo(() => createChecklistItemActions({ client, managerId, goalId, paused, navigate }), [client, managerId, goalId, paused, navigate])
}
