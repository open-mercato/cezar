/**
 * The goal's chat, answered by its workspace's manager (prototype `goalSay` → `reply`).
 *
 * The data layer stores goal messages without a model turn (its OPEN-QUESTIONS #4), so a goal
 * message goes to the manager's own chat with a goal marker, and the goal thread is that
 * message plus the manager's reply to it. When the server runs goal turns itself, the marker goes
 * and `useGoalThread` reads the goal's stream alone [nv-goal-chat-reply].
 */
import { useMemo } from 'react'

import { sendManagerMessage, useManagerChat } from '@/api/managers'
import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

const MARK = /^About the goal “[^\n]*” \[goal:([a-z0-9][a-z0-9-]{0,63})\]:\n/

/** What the manager reads: the goal named on the first line, then the user's words. */
export function goalPrompt(goal: { id: string; title: string }, text: string): string {
  return `About the goal “${goal.title.replace(/\n/g, ' ')}” [goal:${goal.id}]:\n${text}`
}

/**
 * The part of the manager's chat that belongs to one goal: each marked user message (shown without
 * its marker) and what the manager posted after it, up to the next message from the user.
 */
export function goalThread(messages: readonly ManagerMessage[], goalId: string): ManagerMessage[] {
  const out: ManagerMessage[] = []
  let inGoal = false
  for (const message of messages) {
    if (message.kind === 'user') {
      const match = MARK.exec(message.text)
      inGoal = match?.[1] === goalId
      if (inGoal) out.push({ ...message, text: message.text.slice(match![0].length) })
    } else if (inGoal && message.kind !== 'action') {
      out.push(message)
    }
  }
  return out
}

/** The goal's own stored messages and its manager thread, in time order. */
export function useGoalThread(manager: ManagerSummary, goalId: string, stored: readonly ManagerMessage[]): ManagerMessage[] {
  const chat = useManagerChat(manager.id)
  return useMemo(() => {
    const seen = new Set<string>()
    return [...stored, ...goalThread(chat.messages, goalId)]
      .filter((message) => (seen.has(message.id) ? false : (seen.add(message.id), true)))
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  }, [stored, chat.messages, goalId])
}

/** Send to the goal: the workspace manager answers it in the goal's thread. */
export async function sendToGoal(manager: ManagerSummary, goal: { id: string; title: string }, text: string): Promise<unknown> {
  if (manager.inactive !== undefined) throw new Error(`Not sent: ${manager.name} is inactive. Reactivate it in its settings first.`)
  return sendManagerMessage(manager.id, goalPrompt(goal, text), [])
}
