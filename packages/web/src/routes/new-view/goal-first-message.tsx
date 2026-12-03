import { useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { bounded } from '@/api/bounded'
import { createGoal, goalQueryKeys, sendGoalMessage, type CreateGoalInput, type GoalSummary } from '@/api/goals'
import { MANAGER_SEND_TIMEOUT_MS } from '@/api/managers'
import { Button } from '@/components/ui/button'
import { readChatDraft, writeChatDraft } from '@/lib/chat-drafts'
import { uuidv7 } from '@/lib/sid'

interface FirstMessage {
  goalId: string
  title: string
  text: string
  idempotencyKey: string
  error?: string
}

interface FirstMessageState {
  busy: boolean
  pending: FirstMessage | null
}

const idle: FirstMessageState = { busy: false, pending: null }
const states = new Map<string, FirstMessageState>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function readState(key: string): FirstMessageState {
  const current = states.get(key)
  if (current) return current
  try {
    const saved = JSON.parse(readChatDraft(key) || 'null') as Partial<FirstMessage> | null
    if (typeof saved?.goalId === 'string' && typeof saved.title === 'string'
      && typeof saved.text === 'string' && typeof saved.idempotencyKey === 'string') {
      const restored = {
        busy: false,
        pending: {
          goalId: saved.goalId, title: saved.title, text: saved.text, idempotencyKey: saved.idempotencyKey,
          ...(typeof saved.error === 'string' ? { error: saved.error } : {}),
        },
      }
      states.set(key, restored)
      return restored
    }
  } catch {
    // An unreadable draft cannot be resumed.
  }
  return idle
}

function publish(key: string, busy: boolean, pending: FirstMessage | null) {
  if (busy || pending) states.set(key, { busy, pending })
  else states.delete(key)
  for (const listener of listeners) listener()
}

interface NewGoal {
  input: CreateGoalInput
  text: string
  afterCreate?: (goal: GoalSummary) => Promise<void>
}

/** Once a goal exists, the only retryable step is sending its first message. */
export function useGoalFirstMessage(workspaceId: string, entry: 'new-goal' | 'brief') {
  const key = `goal-first-message:${workspaceId}:${entry}`
  const client = useQueryClient()
  const state = useSyncExternalStore(subscribe, () => readState(key))

  const run = async (start?: NewGoal): Promise<FirstMessage | undefined> => {
    const current = readState(key)
    if (current.busy || (start ? current.pending : !current.pending)) return

    let pending = current.pending
    // Check and set synchronously, including when a page remounts during the operation.
    publish(key, true, pending)
    try {
      if (start) {
        const idempotencyKey = uuidv7()
        const { goal } = await createGoal(workspaceId, start.input)
        pending = { goalId: goal.id, title: goal.title, text: start.text, idempotencyKey }
        writeChatDraft(key, JSON.stringify(pending))
        publish(key, true, pending)
        await start.afterCreate?.(goal)
        void client.invalidateQueries({ queryKey: goalQueryKeys.list(workspaceId) })
      }
      if (!pending) return

      const { goalId, text, idempotencyKey } = pending
      try {
        // A dropped connection can leave the request open. The server receipt covers a resend
        // even while the original request is still in flight.
        await bounded(() => sendGoalMessage(workspaceId, goalId, { text, idempotencyKey }),
          MANAGER_SEND_TIMEOUT_MS, 'Could not confirm delivery of the first message.')
      } catch (failure) {
        if (failure instanceof Error && failure.message) {
          pending = { ...pending, error: failure.message }
          writeChatDraft(key, JSON.stringify(pending))
        }
        return
      }

      const delivered = pending
      pending = null
      writeChatDraft(key, '')
      void client.invalidateQueries({ queryKey: goalQueryKeys.messages(workspaceId, goalId), exact: true })
      return delivered
    } finally {
      publish(key, false, pending)
    }
  }

  return { ...state, start: (goal: NewGoal) => run(goal), retry: () => run() }
}

export function GoalFirstMessageRecovery({ message, busy, onRetry }: { message: FirstMessage; busy: boolean; onRetry: () => void }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-card px-3 py-2 text-ui">
      <p className="font-semibold">{message.title}</p>
      <p className="whitespace-pre-wrap wrap-anywhere">{message.text}</p>
      {busy ? (
        <p role="status" className="text-muted-foreground">Sending the first message…</p>
      ) : (
        <>
          <div role="alert" className="text-danger">
            <p>The goal was created, but we couldn’t confirm delivery of its first message.</p>
            {message.error ? <p className="wrap-anywhere">{message.error}</p> : null}
          </div>
          <Button className="self-start" size="sm" onClick={onRetry}>Retry</Button>
        </>
      )}
    </div>
  )
}
