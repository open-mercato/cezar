import { CheckCheckIcon, CheckIcon, CircleIcon } from 'lucide-react'
import { createContext, useContext, useMemo, useState } from 'react'
import { Link } from 'react-router'

import { useGoals, type GoalSummary } from '@/api/goals'
import { cn } from '@/lib/utils'
import { useNewViewPhone } from '@/routes/new-view/new-view-shell'
import { goalPath } from '@/routes/new-view/paths'

import { ChatOriginContext } from './chat-reference-scope'

/** `landed`: ticked because its work landed (item-7979b2). */
export type TodoBacklinkStatus = 'open' | 'done' | 'landed'
export type TodoBacklink = { workspaceId: string; goalId: string; itemId: string; title: string; status: TodoBacklinkStatus }
export type TodoBacklinkIndex = ReadonlyMap<string, readonly TodoBacklink[]>

type GoalWithChecklist = Pick<GoalSummary, 'id' | 'checklist'>

/** The checklist items each user message raised (`fromMessageId`), from goals already loaded. */
export function todoBacklinkIndex(workspaceId: string, goals: readonly GoalWithChecklist[]): TodoBacklinkIndex {
  const index = new Map<string, TodoBacklink[]>()
  for (const goal of goals) {
    for (const item of goal.checklist?.mine ?? []) {
      if (!item.fromMessageId) continue
      const status: TodoBacklinkStatus = !item.done ? 'open' : item.doneBy === 'landed' ? 'landed' : 'done'
      const links = index.get(item.fromMessageId) ?? []
      links.push({ workspaceId, goalId: goal.id, itemId: item.id, title: item.title, status })
      index.set(item.fromMessageId, links)
    }
  }
  return index
}

/** The goal page provides its live checklist; other chats fall back to the workspace's cached goal list. */
export const TodoBacklinksContext = createContext<TodoBacklinkIndex | null>(null)

/** Open items in the checklist, finished ones in the Done list; the goal page selects `item`. */
export function todoBacklinkHref(link: TodoBacklink): string {
  const item = `item=${encodeURIComponent(link.itemId)}`
  return `${goalPath(link.workspaceId, link.goalId)}?${link.status === 'open' ? item : `checklist=done&${item}`}`
}

const STATUS: Record<TodoBacklinkStatus, { label: string; Icon: typeof CircleIcon; tone: string }> = {
  open: { label: 'Open', Icon: CircleIcon, tone: 'text-muted-foreground' },
  done: { label: 'Done', Icon: CheckIcon, tone: 'text-success-strong' },
  landed: { label: 'Done, work landed', Icon: CheckCheckIcon, tone: 'text-success-strong' },
}

function TodoChip({ link }: { link: TodoBacklink }) {
  const phone = useNewViewPhone()
  const goalHref = goalPath(link.workspaceId, link.goalId)
  const { label, Icon, tone } = STATUS[link.status]
  // Closing the checklist sheet or the Done list goes back to the chat the chip was in.
  const state = link.status === 'open' ? (phone ? { phoneGoalList: { kind: 'rail' }, phoneChecklistFrom: true } : undefined) : { doneFromChat: goalHref }
  return (
    <Link
      to={todoBacklinkHref(link)}
      state={state}
      data-slot="chat-todo-backlink"
      data-status={link.status}
      title={`TODO item raised from this message · ${label}`}
      aria-label={`TODO: ${link.title} (${label})`}
      className="inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full border border-border bg-background px-2 text-label text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <Icon aria-hidden="true" className={cn('size-3 shrink-0', tone)} />
      <span className="shrink-0">→ TODO:</span>
      <span className={cn('min-w-0 truncate', link.status !== 'open' && 'line-through decoration-muted-foreground/50')}>{link.title}</span>
    </Link>
  )
}

/** One chip per item; three or more collapse behind "+N". */
export function TodoBacklinkChips({ links }: { links: readonly TodoBacklink[] | undefined }) {
  const [all, setAll] = useState(false)
  if (!links?.length) return null
  const shown = all || links.length <= 2 ? links : links.slice(0, 1)
  const hidden = links.length - shown.length
  return (
    <div data-slot="chat-todo-backlinks" className="mt-1.5 flex min-w-0 flex-wrap justify-end gap-1">
      {shown.map((link) => <TodoChip key={`${link.goalId}/${link.itemId}`} link={link} />)}
      {hidden > 0 ? (
        <button
          type="button"
          data-slot="chat-todo-backlinks-more"
          aria-label={`Show ${hidden} more TODO items`}
          onClick={() => setAll(true)}
          className="inline-flex h-6 items-center rounded-full border border-border bg-background px-2 text-label text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground"
        >
          +{hidden}
        </button>
      ) : null}
    </div>
  )
}

function WorkspaceTodoBacklinks({ workspaceId, messageId }: { workspaceId: string; messageId: string }) {
  const goals = useGoals(workspaceId).data?.goals
  const links = useMemo(() => (goals ? todoBacklinkIndex(workspaceId, goals).get(messageId) : undefined), [goals, workspaceId, messageId])
  return <TodoBacklinkChips links={links} />
}

/** The TODO items a user message raised (item-7979b2). */
export function ChatTodoBacklinks({ messageId, queryable }: { messageId: string; queryable: boolean }) {
  const index = useContext(TodoBacklinksContext)
  const origin = useContext(ChatOriginContext)
  if (index) return <TodoBacklinkChips links={index.get(messageId)} />
  return origin && queryable ? <WorkspaceTodoBacklinks workspaceId={origin.id} messageId={messageId} /> : null
}
