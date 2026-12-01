import { useMutation, useQueryClient } from '@tanstack/react-query'

import { putWorkspaceQueue } from '@/api/client'
import { useWorkspaceQueue, workspaceQueryKeys } from '@/api/queries'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/toaster'
import { FormRow } from './form-row'

/**
 * Pause / Resume the workspace queue (#2542). Running tasks finish; no NEW queued task starts, and
 * queued ones keep their order. Renders nothing against a server that predates the route.
 */
export function QueuePauseRow() {
  const queryClient = useQueryClient()
  const queue = useWorkspaceQueue()
  const toggle = useMutation({
    mutationFn: (paused: boolean) => putWorkspaceQueue(paused),
    onSuccess: (result) => queryClient.setQueryData(workspaceQueryKeys.queue, result),
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })
  if (!queue.data) return null
  const { paused, queued } = queue.data
  return (
    <FormRow
      label="Pause queue"
      description={
        paused
          ? `Queue paused — ${queued} waiting. Running tasks finish; nothing new starts until you resume.`
          : 'Stop starting queued tasks (e.g. before maintenance). Running tasks are never stopped; queued ones keep their order.'
      }
    >
      <Switch
        aria-label="Pause queue"
        data-slot="queue-pause"
        checked={paused}
        disabled={toggle.isPending}
        onCheckedChange={(next) => toggle.mutate(next)}
      />
    </FormRow>
  )
}
