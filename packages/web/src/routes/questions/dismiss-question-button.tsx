import { parseQuestionKey, type QuestionsResponse } from '@open-mercato/cezar-api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { XIcon } from 'lucide-react'

import { attentionKeys } from '@/api/attention'
import { goalQueryKeys } from '@/api/goals'
import { managerKeys } from '@/api/managers'
import { dismissQuestion, questionKeys, settleQuestion, type PendingDismissal } from '@/api/questions'
import { queryKeys } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'

export function closedQuestionKeys(data: QuestionsResponse | undefined, pending: readonly PendingDismissal[]): Set<string> {
  const keys = new Set(pending.filter((entry) => !entry.error).map((entry) => entry.key))
  const openKeys = new Set(data?.open.map((item) => item.key))
  for (const item of data?.closed ?? []) {
    if (openKeys.has(item.key)) continue
    keys.add(item.key)
    if (item.linked) keys.add(item.linked.key)
  }
  return keys
}

export function DismissQuestionButton({ questionKey, compact = false, disabled = false }: {
  questionKey: string
  compact?: boolean
  disabled?: boolean
}) {
  const client = useQueryClient()
  const dismiss = useMutation({
    mutationFn: dismissQuestion,
    onSuccess: (item) => settleQuestion(client, item),
    onError: (error) => toast(error.message, { tone: 'danger' }),
    onSettled: (_item, _error, key) => {
      const source = parseQuestionKey(key)
      void client.invalidateQueries({ queryKey: questionKeys.all })
      void client.invalidateQueries({ queryKey: attentionKeys.all })
      if (source?.kind === 'manager') {
        void client.invalidateQueries({ queryKey: goalQueryKeys.list(source.managerId) })
        if (!source.goalId) void client.invalidateQueries({ queryKey: managerKeys.messages(source.managerId) })
      } else if (source) {
        void client.invalidateQueries({ queryKey: queryKeys.runs.detail(source.runId) })
      }
    },
  })
  return (
    <Button
      type="button"
      size={compact ? 'icon-sm' : 'sm'}
      variant="ghost"
      className="shrink-0 text-muted-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
      aria-label="Dismiss question"
      title="Dismiss question"
      disabled={disabled || dismiss.isPending}
      onClick={() => dismiss.mutate(questionKey)}
    >
      {compact ? <XIcon aria-hidden="true" /> : 'Dismiss question'}
    </Button>
  )
}
