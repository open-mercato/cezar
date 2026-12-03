import { useMutation, useQueryClient } from '@tanstack/react-query'
import { XIcon } from 'lucide-react'
import { useRef, useState } from 'react'

import { cez, unwrap } from '@/api/client'
import { goalQueryKeys } from '@/api/goals'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { GoalDetailResponse } from '@open-mercato/cezar-api-client'

import type { WhatsLeftItem } from './goal-whats-left'

export function useRequestChecklistRemoval(managerId: string, goalId: string) {
  const client = useQueryClient()
  const key = goalQueryKeys.detail(managerId, goalId)
  return useMutation({
    mutationFn: async (item: WhatsLeftItem) => {
      const param = { id: encodeURIComponent(managerId), goalId: encodeURIComponent(goalId), itemId: encodeURIComponent(item.id) }
      return unwrap(
        await cez.api.v1.workspace.managers[':id'].goals[':goalId'].items[':itemId'].removal.$post({
          param,
          json: item.removal?.status === 'failed' ? { retry: item.removal.attemptId } : {},
        }),
        'request checklist removal',
      )
    },
    onSuccess: ({ request }) => {
      client.setQueryData<GoalDetailResponse>(key, (previous) => {
        if (!previous || request.status === 'completed') return previous
        const removals = previous.goal.checklistRemovals ?? []
        return { ...previous, goal: {
          ...previous.goal,
          checklistRemovals: [...removals.filter((entry) => entry.itemId !== request.itemId), request],
        } }
      })
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: key, exact: true })
      void client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, goalId), exact: true })
    },
  }).mutateAsync
}

export function GoalChecklistRemovalControl({ item, onRequest }: {
  item: WhatsLeftItem
  onRequest: (item: WhatsLeftItem) => Promise<unknown>
}) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const inFlight = useRef(false)
  const pending = item.removal?.status === 'pending'
  const failed = item.removal?.status === 'failed'

  const request = async () => {
    if (inFlight.current || pending) return
    inFlight.current = true
    setSending(true)
    setError(undefined)
    try {
      await onRequest(item)
      setDialogOpen(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not request checklist removal.')
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }

  return (
    <div className="flex items-center gap-1">
      {pending ? <span role="status" className="text-label text-muted-foreground">Removal requested</span> : null}
      {failed ? <span className="text-label text-muted-foreground">Removal request failed</span> : null}
      <AlertDialog open={dialogOpen} onOpenChange={(open) => {
        if (inFlight.current) return
        setError(undefined)
        setDialogOpen(open)
      }}>
        <AlertDialogTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" className="size-6 shrink-0" aria-label={`Remove ${item.title}`} disabled={pending}>
            <XIcon className="size-3" aria-hidden="true" />
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent className="max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this item?</AlertDialogTitle>
            <AlertDialogDescription>Work may already have started on it.</AlertDialogDescription>
          </AlertDialogHeader>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sending}>Cancel</AlertDialogCancel>
            <Button type="button" onClick={() => void request()} disabled={sending || pending}>
              {sending ? 'Requesting…' : 'Ask manager to remove'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
