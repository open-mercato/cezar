import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useNavigate } from 'react-router'

import { goalQueryKeys, markGoalItemDone, reopenGoalItem, sendGoalMessage } from '@/api/goals'
import { toast } from '@/components/ui/toaster'
import { inlineReferenceText } from '@/lib/managers'
import { GOAL_ITEM_DONE_UNDO_MS, type GoalDetailResponse, type ManagerMessagesResponse, type SendGoalMessageInput } from '@open-mercato/cezar-api-client'

import { goalPath } from '../paths'
import type { WhatsLeftItem } from './goal-whats-left'

export interface ChecklistItemActions {
  askStatus: (item: WhatsLeftItem) => Promise<void>
  markDone: (item: WhatsLeftItem) => Promise<void>
  reopen: (item: WhatsLeftItem) => Promise<void>
  /** Ticked by the user (Mark as done or an earlier tick), so Done offers Reopen. */
  canReopen: (item: WhatsLeftItem) => boolean
}

export const statusQuestion = (title: string) => `What’s the status of “${title}”?`

const plainTitle = (item: WhatsLeftItem) => inlineReferenceText(item.title).replace(/\s+/g, ' ').trim().slice(0, 500) || item.id

function storedGoal(client: QueryClient, managerId: string, goalId: string) {
  return client.getQueryData<GoalDetailResponse>(goalQueryKeys.detail(managerId, goalId))?.goal
}

/**
 * Ask for status, Mark as done and Reopen on a checklist row's ⋯ menu. Mark as done's notice to the
 * manager is the server's, sent after the Undo window, so closing the tab cannot lose it.
 */
export function createChecklistItemActions({ client, managerId, goalId, paused, navigate }: {
  client: QueryClient
  managerId: string
  goalId: string
  /** A paused workspace holds the message for Resume instead of refusing it. */
  paused: boolean
  navigate: (to: string, options?: { state?: { toChatEnd: true } }) => void
}): ChecklistItemActions {
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, goalId), exact: true }),
    client.invalidateQueries({ queryKey: goalQueryKeys.list(managerId), exact: true }),
    client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, goalId), exact: true }),
  ])
  const failed = (what: string) => (cause: unknown) => {
    toast(`${what}: ${cause instanceof Error ? cause.message : String(cause)}`, { tone: 'danger' })
  }
  const reopenItem = async (item: WhatsLeftItem) => {
    try {
      return await reopenGoalItem(managerId, goalId, item.id, { title: plainTitle(item) })
    } finally {
      await refresh()
    }
  }

  return {
    askStatus: async (item) => {
      const input: SendGoalMessageInput = {
        text: statusQuestion(plainTitle(item)),
        aboutItem: { id: item.id, title: plainTitle(item) },
        ...(paused ? { hold: true as const } : {}),
      }
      try {
        const { message } = await sendGoalMessage(managerId, goalId, input)
        client.setQueryData<ManagerMessagesResponse>(goalQueryKeys.messages(managerId, goalId), (response) =>
          response ? { ...response, messages: [...response.messages.filter((m) => m.id !== message.id), message] } : response)
        void client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, goalId), exact: true })
        // Back to the chat, once, at its end. A state flag, not a `#message-` anchor that re-centred on every reply (item-fd376e).
        navigate(goalPath(managerId, goalId), { state: { toChatEnd: true } })
      } catch (cause) {
        failed('Could not ask for status')(cause)
      }
    },
    markDone: async (item) => {
      const title = plainTitle(item)
      try {
        await markGoalItemDone(managerId, goalId, item.id, { title })
      } catch (cause) {
        failed('Could not mark it done')(cause)
        return
      } finally {
        await refresh()
      }
      toast(`Marked “${title}” done`, {
        durationMs: GOAL_ITEM_DONE_UNDO_MS,
        action: { label: 'Undo', onClick: () => void reopenItem(item).catch(failed('Could not undo')) },
      })
    },
    reopen: async (item) => {
      try {
        await reopenItem(item)
        toast(`Reopened “${plainTitle(item)}”`)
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
