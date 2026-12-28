import { parseQuestionKey, type QuestionClosed, type QuestionItem, type QuestionsResponse } from '@open-mercato/cezar-api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { XIcon } from 'lucide-react'

import { attentionKeys } from '@/api/attention'
import { goalQueryKeys } from '@/api/goals'
import { managerKeys } from '@/api/managers'
import { dismissQuestion, questionKeys, settleQuestion, type PendingDismissal } from '@/api/questions'
import { queryKeys } from '@/api/queries'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { MENU_ROW, MenuText } from '@/routes/task-thread/review-box'

const itemKeys = (item: QuestionItem) => item.linked ? [item.key, item.linked.key] : [item.key]

function inboxClosures(data: QuestionsResponse | undefined): Map<string, QuestionClosed> {
  const closures = new Map<string, QuestionClosed>()
  const openKeys = new Set(data?.open.flatMap(itemKeys))
  for (const item of data?.closed ?? []) {
    if (!item.closed || openKeys.has(item.key)) continue
    for (const key of itemKeys(item)) {
      if (!openKeys.has(key) && !closures.has(key)) closures.set(key, item.closed)
    }
  }
  return closures
}

export function inboxQuestionClosure(data: QuestionsResponse | undefined, key: string): QuestionClosed | undefined {
  return inboxClosures(data).get(key)
}

export function closedQuestionKeys(data: QuestionsResponse | undefined, pending: readonly PendingDismissal[]): Set<string> {
  return new Set([...inboxClosures(data).keys(), ...pending.filter((entry) => !entry.error).map((entry) => entry.key)])
}

function useDismissQuestion() {
  const client = useQueryClient()
  return useMutation({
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
}

export function DismissQuestionButton({ questionKey, compact = false, disabled = false, menu = false }: {
  questionKey: string
  compact?: boolean
  disabled?: boolean
  /** A row of the review box's ⋯ menu. */
  menu?: boolean
}) {
  const dismiss = useDismissQuestion()
  if (menu) {
    return (
      <button type="button" aria-label="Dismiss question" className={MENU_ROW} disabled={disabled || dismiss.isPending} onClick={() => dismiss.mutate(questionKey)}>
        <XIcon aria-hidden="true" /><MenuText>Dismiss question</MenuText>
      </button>
    )
  }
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

export function DismissQuestionMenuItem({ questionKey, label }: { questionKey: string; label: string }) {
  const dismiss = useDismissQuestion()
  return (
    <DropdownMenuItem
      className="shrink-0 pointer-coarse:min-h-11 pointer-coarse:min-w-11 justify-center"
      aria-label={`Dismiss question ${label}`}
      title="Dismiss question"
      disabled={dismiss.isPending}
      onSelect={(event) => {
        event.preventDefault()
        dismiss.mutate(questionKey)
      }}
    >
      <XIcon aria-hidden="true" />
    </DropdownMenuItem>
  )
}
