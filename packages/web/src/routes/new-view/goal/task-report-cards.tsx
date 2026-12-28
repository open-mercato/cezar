import { useQueryClient } from '@tanstack/react-query'
import { ChevronRightIcon } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import { ApiError } from '@/api/client'
import { answerQuestion, questionKeys, useQuestions } from '@/api/questions'
import type { QuestionItem } from '@open-mercato/cezar-api-client'
import { ChatMessageBody } from '@/components/chat/chat-message-body'
import { taskUpdateChips, type TaskReportMessage, type TaskUpdateChip } from '@/components/chat/chat-task-chips'
import { TaskStateDot } from '@/components/task-state-dot'
import { TASK_STATE_META } from '@/lib/task-state'
import { cn } from '@/lib/utils'
import { ManagerAskText } from '@/routes/manager/manager-reference'
import { AskForm } from '@/routes/task-thread/ask-card'

import { branchTitle } from './goal-branch-list'
import type { GoalTask } from './goal-data'

/** An open question a task asked itself (the Questions inbox's `r:` rows), keyed by its run. */
function taskQuestion(open: readonly QuestionItem[] | undefined, projectId: string, runId: string): QuestionItem | undefined {
  return open?.find((item) => item.source.kind === 'task' && item.source.projectId === projectId && item.source.runId === runId && !item.closed)
}

/**
 * The new view's goal chat shows each task's updates as a collapsible card tagged with its branch
 * (item-879fef): the report, and the task's own open question, answerable in place. The user
 * still talks to tasks through the manager; only a task's question is answered here directly.
 */
export function TaskReportCards({ reports, workspaceId, goalId, tasks }: {
  reports: readonly TaskReportMessage[]
  workspaceId: string
  goalId: string
  tasks: readonly GoalTask[]
}) {
  const chips = taskUpdateChips(reports, { workspaceId, goalId, tasks })
  const open = useQuestions().data?.open
  return (
    <div data-slot="task-report-cards" className="flex min-w-0 flex-col gap-1.5">
      {chips.map((chip) => {
        const message = reports.find((report) => report.id === chip.messageId)
        const task = tasks.find((entry) => entry.projectId === chip.projectId && entry.runId === chip.runId)
        return (
          <TaskReportCard
            key={`${chip.projectId}/${chip.runId}`}
            chip={chip}
            text={message?.text ?? ''}
            branch={task?.branch}
            question={taskQuestion(open, chip.projectId, chip.runId)}
          />
        )
      })}
    </div>
  )
}

function TaskReportCard({ chip, text, branch, question }: { chip: TaskUpdateChip; text: string; branch: string | undefined; question: QuestionItem | undefined }) {
  // A task waiting on an answer opens by itself, even when the question loads later; the rest stay one line until asked.
  const [toggled, setToggled] = useState<boolean>()
  const expanded = toggled ?? question !== undefined
  const label = TASK_STATE_META[chip.state].label
  const branched = Boolean(branch)
  const name = branchTitle({ title: chip.title, branch })
  const bodyId = `task-report-${chip.messageId}`
  return (
    <article
      data-slot="task-report-card"
      data-message-id={chip.messageId}
      data-task-state={chip.state}
      data-asking={question ? '' : undefined}
      className={cn('min-w-0 rounded-xl border border-border bg-card', question && 'border-pending/40')}
    >
      {/* The whole line toggles (the chevron is its keyboard handle); a branch's one name is its link (item-879fef). */}
      <div data-slot="task-report-head" onClick={() => setToggled(!expanded)} className="flex min-w-0 cursor-pointer items-center gap-2 px-3 py-2">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={bodyId}
          aria-label={`${expanded ? 'Hide' : 'Show'} the update from ${name}`}
          data-slot="task-report-toggle"
          onClick={(event) => { event.stopPropagation(); setToggled(!expanded) }}
          className="flex shrink-0 items-center rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <ChevronRightIcon aria-hidden="true" className={cn('size-3.5 text-muted-foreground transition-transform', expanded && 'rotate-90')} />
        </button>
        <TaskStateDot state={chip.state} decorative />
        {branched ? (
          <Link
            to={chip.href}
            data-slot="task-report-branch"
            title={`Open ${name}`}
            onClick={(event) => event.stopPropagation()}
            className="min-w-0 truncate rounded-sm text-label font-medium outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {name}
          </Link>
        ) : (
          <span className="min-w-0 truncate text-label font-medium">{name}</span>
        )}
        <span className="shrink-0 text-meta text-muted-foreground">· {question ? 'Asks you' : label}</span>
      </div>
      <div id={bodyId} hidden={!expanded} className="flex min-w-0 flex-col gap-2.5 border-t border-border px-3 py-2.5 text-sm">
        {expanded && text.trim() ? <ChatMessageBody text={text} commands={[]} streaming={false} /> : null}
        {expanded && question ? <TaskQuestion item={question} /> : null}
      </div>
    </article>
  )
}

/** The task's own CEZ:ASK, answered through the Questions inbox route (the answer goes to the task). */
function TaskQuestion({ item }: { item: QuestionItem }) {
  const queryClient = useQueryClient()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const send = async (text: string) => {
    setPending(true)
    setError(undefined)
    try {
      await answerQuestion(item.key, text)
      void queryClient.invalidateQueries({ queryKey: questionKeys.all })
      return undefined
    } catch (failure) {
      const message = failure instanceof ApiError && failure.status === 409
        ? 'This question closed before your answer arrived.'
        : failure instanceof Error ? failure.message : 'Your answer was not delivered.'
      setError(message)
      return message
    } finally {
      setPending(false)
    }
  }
  return (
    <div data-slot="task-report-question" className="flex min-w-0 flex-col gap-2">
      <ManagerAskText ask={item}>
        <AskForm
          oneAtATime
          ask={{ id: item.cardId ?? item.key, questions: item.questions, ...(item.preview ? { preview: item.preview } : {}), ...(item.prEnded ? { prEnded: item.prEnded } : {}), assets: item.assets, about: item.about, askedAt: item.askedAt }}
          askingTask={item.source.kind === 'task' ? `${item.source.projectId}/${item.source.runId}` : undefined}
          ownerId={item.key}
          delivery={{ mode: 'live', isPending: pending, ...(error ? { error } : {}), send }}
          asker="The task asks"
          framed={false}
          questionKey={item.key}
          inboxKeys={[item.key]}
        />
      </ManagerAskText>
    </div>
  )
}
