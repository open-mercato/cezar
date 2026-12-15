import { CheckCheckIcon, CheckIcon, CircleIcon } from 'lucide-react'
import { createContext, Fragment, useContext, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { useGoals, type GoalSummary } from '@/api/goals'
import { cn } from '@/lib/utils'
import { useNewViewPhone } from '@/routes/new-view/new-view-shell'
import { goalPath } from '@/routes/new-view/paths'

import { ChatOriginContext } from './chat-reference-scope'

/** `landed`: ticked because its work landed (item-7979b2). */
export type TodoBacklinkStatus = 'open' | 'done' | 'landed'
/** `about`: a message sent from the item's ⋯ menu (Ask for status, Mark as done), not one that raised it. */
export type TodoBacklink = { workspaceId: string; goalId: string; itemId: string; title: string; status: TodoBacklinkStatus; about?: true }
export type TodoBacklinkIndex = ReadonlyMap<string, readonly TodoBacklink[]>

type GoalWithChecklist = Pick<GoalSummary, 'id' | 'checklist'>

type AboutItemMessage = { id: string; kind: string; aboutItem?: { id: string; title: string } | undefined }

/**
 * The checklist items each user message raised (`fromMessageId`), from goals already loaded, plus
 * the item a goal's own message was sent about (`aboutItem`, from the row's ⋯ menu).
 */
export function todoBacklinkIndex(
  workspaceId: string,
  goals: readonly GoalWithChecklist[],
  goalMessages?: { goalId: string; messages: readonly AboutItemMessage[] },
): TodoBacklinkIndex {
  const index = new Map<string, TodoBacklink[]>()
  const add = (messageId: string, link: TodoBacklink) => index.set(messageId, [...index.get(messageId) ?? [], link])
  for (const goal of goals) {
    for (const item of goal.checklist?.mine ?? []) {
      if (!item.fromMessageId) continue
      const status: TodoBacklinkStatus = !item.done ? 'open' : item.doneBy === 'landed' ? 'landed' : 'done'
      add(item.fromMessageId, { workspaceId, goalId: goal.id, itemId: item.id, title: item.title, status })
    }
  }
  const goal = goalMessages && goals.find((entry) => entry.id === goalMessages.goalId)
  for (const message of goal ? goalMessages.messages : []) {
    if (message.kind !== 'user' || !message.aboutItem) continue
    const { id, title } = message.aboutItem
    const stored = goal!.checklist?.mine?.find((item) => item.id === id)
    const done = stored ? stored.done : goal!.checklist?.ticked?.[id] === true
    const status: TodoBacklinkStatus = !done ? 'open' : stored?.doneBy === 'landed' ? 'landed' : 'done'
    add(message.id, { workspaceId, goalId: goal!.id, itemId: id, title: stored?.title ?? title, status, about: true })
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

/** The one quiet chip under a chat message: TODO backlinks and goal task updates (item-f3b833). */
export const CHAT_CHIP_CLASS = 'inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full border border-border bg-background px-2 text-label text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'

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
      title={`${link.about ? 'Checklist item this message is about' : 'Checklist item raised from this message'} · ${label}`}
      aria-label={`Checklist: ${link.title} (${label})`}
      className={CHAT_CHIP_CLASS}
    >
      <Icon aria-hidden="true" className={cn('size-3 shrink-0', tone)} />
      <span className="shrink-0">→ Checklist:</span>
      <span className={cn('min-w-0 truncate', link.status !== 'open' && 'line-through decoration-muted-foreground/50')}>{link.title}</span>
    </Link>
  )
}

/** One chip per entry; three or more collapse behind "+N". */
export function ChatChipRow<T>({ items, keyOf, render, slot, moreLabel, align = 'end' }: {
  items: readonly T[]
  keyOf: (item: T) => string
  render: (item: T) => ReactNode
  slot: string
  moreLabel: (hidden: number) => string
  align?: 'start' | 'end'
}) {
  const [all, setAll] = useState(false)
  if (!items.length) return null
  const shown = all || items.length <= 2 ? items : items.slice(0, 1)
  const hidden = items.length - shown.length
  return (
    <div data-slot={slot} className={cn('mt-1.5 flex min-w-0 flex-wrap gap-1', align === 'end' ? 'justify-end' : 'justify-start')}>
      {shown.map((item) => <Fragment key={keyOf(item)}>{render(item)}</Fragment>)}
      {hidden > 0 ? (
        <button
          type="button"
          data-slot={`${slot}-more`}
          aria-label={moreLabel(hidden)}
          onClick={() => setAll(true)}
          className="inline-flex h-6 items-center rounded-full border border-border bg-background px-2 text-label text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground"
        >
          +{hidden}
        </button>
      ) : null}
    </div>
  )
}

export function TodoBacklinkChips({ links }: { links: readonly TodoBacklink[] | undefined }) {
  if (!links?.length) return null
  return (
    <ChatChipRow
      items={links}
      keyOf={(link) => `${link.goalId}/${link.itemId}`}
      render={(link) => <TodoChip link={link} />}
      slot="chat-todo-backlinks"
      moreLabel={(hidden) => `Show ${hidden} more checklist items`}
    />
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
