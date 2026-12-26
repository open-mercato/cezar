import { useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { BotIcon, CheckIcon, ChevronRightIcon, ListTodoIcon, MessageSquareIcon, TargetIcon } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { Link, Navigate, useLocation } from 'react-router'

import { goalQueryKeys, useGoals } from '@/api/goals'
import { applyManagerMessage, decideManagerAction, managerKeys, refreshManagerChat, sendManagerMessage, useManagerChat, useWorkingResync } from '@/api/managers'
import {
  beginOutboxSend,
  managerThreadKey,
  markOutboxFailed,
  optimisticAttachmentsOf,
  pendingOutboxFor,
  reconcileOutboxMessage,
  useThreadOutbox,
} from '@/api/manager-outbox'
import { ChatMessageBody } from '@/components/chat/chat-message-body'
import { ChatOriginContext, ManagerProjectsContext, useChatProjects } from '@/components/chat/chat-reference-scope'
import { Composer as TaskComposer, type ComposerHandle } from '@/components/composer/composer'
import type { AttachmentsChangeReason } from '@/components/composer/composer-attachments'
import { BackToDraft, chatDraftKey, HeldQuestionsHint, useChatComposer, type ChatComposerBinding } from '@/components/composer/held-draft'
import { ScreenLoading } from '@/components/loading-state'
import { ChatJumpControl, ChatJumpStrip } from '@/components/my-messages/chat-jump-control'
import { useChatAway, useChatMyMessages } from '@/components/my-messages/use-chat-my-messages'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { goalProposalLabel, goalProposalOptions, goalProposalQuestion, type GoalProposalPick } from '@/lib/managers'
import { scrollWithin } from '@/lib/scroll-within'
import { cn } from '@/lib/utils'
import { useDismissStaleMerges, type DecideAction } from '@/routes/manager/manager-approval'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import { ManagerMessageRow, OptimisticUserMessageRow } from '@/routes/manager/manager-message'
import { ConnectorRetryGroupsContext, connectorRetryGroups } from '@/routes/manager/connector-call-guidance'
import { PrTitlesContext, usePrTitles } from '@/routes/manager/manager-reference'
import { ReplySelection, useReplyQuoteActions } from '@/routes/task-thread/reply-selection'
import { supersededAskIds, type AttachmentEntry, type ManagerMessage, type ManagerMessagesResponse, type ManagerSummary } from '@open-mercato/cezar-api-client'

import { anchorTarget } from './anchor-seek'
import { highlightChatMessage, SEEK_CHAT_MESSAGE } from './goal/chat-message-href'
import { chatNavItems } from './chat-nav-items'
import { QuestionNav, useQuestionCursor, useQuestionKeys, useQuestionSwipe } from './goal/question-nav'
import { NewViewPage, useNewViewPhone } from './new-view-shell'
import { isGoalProposal, movedOutcome, outcomesOf, type GoalProposalCard, type Outcome } from './chat-outcome'
import { MoveLanded } from './move-landed'
import { goalDecisionPath, goalPath, newViewTaskPath } from './paths'
import { questionStackWorkspace } from './phone-navigation'
import { refreshPhoneQuestions } from './phone-questions'

export { isGoalProposal, outcomeOf, outcomesOf, type GoalProposalCard, type Outcome } from './chat-outcome'

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

function decisionIdOf(target: string | null) {
  return target?.startsWith('decision-') ? target.slice('decision-'.length) : undefined
}

/** "Where it went", with a quiet Move when the message started a task here (item-a7bf0f). */
function OutcomeLine({ outcome: landed, workspaceId, request, goals }: { outcome: Outcome; workspaceId: string; request: string; goals: Parameters<typeof movedOutcome>[1] }) {
  const outcome = movedOutcome(landed, goals)
  if (outcome.state === 'ask') {
    return (
      <p data-slot="wc-outcome" data-state="ask" className="flex items-center justify-end gap-1.5 text-meta text-pending-strong">
        <MessageSquareIcon className="size-3" aria-hidden="true" />
        Waiting for your answer below
      </p>
    )
  }
  return (
    <p data-slot="wc-outcome" data-state={outcome.state} className={cn('flex items-center justify-end gap-1.5 text-meta', outcome.state === 'failed' ? 'text-danger' : 'text-muted-foreground')}>
      <CheckIcon className="size-3" aria-hidden="true" />
      {outcome.goalId ? (
        <Link to={goalPath(outcome.workspaceId ?? workspaceId, outcome.goalId)} className="underline decoration-foreground/30 underline-offset-2 hover:text-foreground">{outcome.text}</Link>
      ) : outcome.text}
      {outcome.state === 'done' && outcome.task && !outcome.workspaceId ? (
        <>
          <span aria-hidden="true">·</span>
          <MoveLanded workspaceId={workspaceId} currentGoalId={outcome.goalId} task={outcome.task} request={request} />
        </>
      ) : null}
    </p>
  )
}

type Found = NonNullable<Extract<ManagerMessage, { kind: 'assistant' }>['found']>

const FIND_ROW = 'flex w-full items-center gap-2.5 rounded-[10px] border border-border bg-card px-3 py-2 text-left hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-primary'

/** "Where is…": its line and the goals and tasks it names, each opening its page (prototype `wcFindMsg`, #uc=palette). */
function FindResults({ found, workspaceId }: { found: Found; workspaceId: string }) {
  return (
    <div data-slot="wc-find" className="flex max-w-[640px] flex-col gap-2">
      {found.goals.length + found.tasks.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {found.goals.map((goal) => (
            <Link key={goal.id} to={goalPath(workspaceId, goal.id)} data-slot="wc-find-goal" className={FIND_ROW}>
              <TargetIcon className="size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-ui font-[550]">{goal.title}{goal.done ? <span className="font-normal text-soft-foreground"> · done</span> : null}</span>
              <ChevronRightIcon className="size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" />
            </Link>
          ))}
          {found.tasks.map((task) => (
            <Link key={`${task.projectId}/${task.runId}`} to={newViewTaskPath(task.projectId, task.runId)} data-slot="wc-find-task" className={FIND_ROW}>
              <ListTodoIcon className="size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-ui font-[550]">{task.title}</span>
                <span className="truncate text-meta text-soft-foreground">in {task.goalTitle}</span>
              </span>
              <ChevronRightIcon className="size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" />
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** Older clients read these generated result lines as prose. The links below replace that suffix. */
function findLead(text: string, found: Found): string {
  const suffix = [
    '',
    ...found.goals.map((goal) => `- ${goal.title}${goal.done ? ' (done)' : ''}`),
    ...found.tasks.map((task) => `[[task:${task.projectId}/${task.runId}]]`),
  ].join('\n')
  return suffix && text.endsWith(suffix) ? text.slice(0, -suffix.length) : text
}

/** The reply line while a proposal is open (prototype `responseArea`): its question, why, and the picks. */
function ProposalReplyLine({ card, position, total, onPrev, onNext, onPick, children }: {
  card: GoalProposalCard
  position: number
  total: number
  onPrev: () => void
  onNext: () => void
  onPick: (pick: GoalProposalPick) => Promise<unknown>
  children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const canMove = total > 1
  useQuestionKeys(box, canMove, onPrev, onNext)
  const swipe = useQuestionSwipe(canMove, onPrev, onNext)
  const pick = (choice: GoalProposalPick) => {
    setBusy(true)
    void onPick(choice).catch((error: unknown) => toast(errorText(error), { tone: 'danger' })).finally(() => setBusy(false))
  }
  return (
    <div ref={box} {...swipe} data-slot="wc-proposal" data-kind={card.action.proposalKind} className="flex min-w-0 max-w-full flex-col overflow-x-hidden rounded-[14px] border border-[color-mix(in_srgb,var(--foreground)_24%,var(--border))] bg-card px-3.5 pt-[13px] pb-2.5">
      <div className="mb-[3px] flex min-w-0 items-center gap-1">
        <p data-slot="wc-proposal-label" aria-live="polite" className="min-w-0 truncate text-label text-soft-foreground">{goalProposalLabel(card.action)}{canMove ? ` · ${position} of ${total}` : ''}</p>
        {canMove ? <QuestionNav onPrev={onPrev} onNext={onNext} /> : null}
      </div>
      <p className="mb-[3px] text-base font-[650] tracking-[-0.01em] max-md:text-lead">{goalProposalQuestion(card.action)}</p>
      {card.reason ? <div className="mb-[7px] text-ui leading-normal text-muted-foreground"><ChatMessageBody text={card.reason} taskCards={false} /></div> : null}
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        {goalProposalOptions(card.action).map((option, index) => (
          <Button key={option.pick} size="sm" variant={index === 0 ? 'primary' : option.pick === 'keep' ? 'ghost' : 'outline'} disabled={busy || card.status !== 'pending'} data-slot="wc-proposal-pick" data-pick={option.pick} onClick={() => pick(option.pick)}>
            {option.label}
          </Button>
        ))}
      </div>
      {children}
    </div>
  )
}

/** The task composer itself (paste, drop, picker, camera; same previews, limits and removal), with the chat's hint. */
export function WorkspaceComposer({ placeholder, label, onSend, compact = false, hint, chat, held, composerRef }: {
  placeholder: string
  label: string
  onSend: (text: string, attachments: AttachmentEntry[]) => Promise<unknown>
  compact?: boolean
  hint?: string
  chat: ChatComposerBinding
  held?: ReactNode
  composerRef: Ref<ComposerHandle>
}) {
  return (
    <div data-slot={compact ? undefined : 'wc-composer'} className="flex flex-col gap-1.5">
      <TaskComposer
        ref={composerRef}
        dictation={false}
        {...chat}
        onSubmit={(text, attachments) => onSend(text, attachments)}
        placeholder={placeholder}
        ariaLabel={label}
        sendShortcut="↵"
        sendHint={false}
        roomy
      />
      {held}
      {hint ? (
        <span className="flex min-w-0 items-center gap-1.5 px-1 text-meta text-soft-foreground" data-slot="wc-hint">
          <BotIcon className="size-3 shrink-0" aria-hidden="true" />
          <span>{hint}</span>
        </span>
      ) : null}
    </div>
  )
}

export const WORKSPACE_CHAT_HINT = 'Talk to the workspace manager: it keeps up with what you mean and files the work itself.'

/**
 * The workspace chat page (WORKSPACE-CHAT.md, #uc=wc-chat): say what you need, the manager proposes
 * where it goes in the reply line, and each thing you said shows what became of it.
 */
export function WorkspaceChat({ workspace }: { workspace: ManagerSummary }) {
  const queryClient = useQueryClient()
  const connected = useChatProjects(workspace.connectedProjectIds)
  const { messages, isLoading, hasNextPage, fetchNextPage, isFetching, isFetchNextPageError } = useManagerChat(workspace.id)
  useWorkingResync(workspace.id, workspace.status === 'working' || messages.some((message) => message.kind === 'assistant' && message.streaming))
  // Where each message's task is now: a Move re-files it, and its line follows.
  const workspaceGoals = useGoals(workspace.id).data?.goals
  const location = useLocation()
  const phone = useNewViewPhone()
  const inQuestionStack = phone && Boolean(questionStackWorkspace(location.state))
  const hashTarget = anchorTarget(location.hash)
  const linkedMessageId = hashTarget?.startsWith('message-') ? hashTarget.slice('message-'.length) : null
  const target = phone ? hashTarget : null
  const navigationKey = target ? location.key : undefined
  const decisionId = decisionIdOf(target)
  const prTitles = usePrTitles(messages)
  const superseded = useMemo(() => supersededAskIds(messages), [messages])
  const retryGroups = useMemo(() => connectorRetryGroups(messages), [messages])
  const box = useRef<HTMLDivElement>(null)
  const jumped = useRef<string>(null)
  const composer = useRef<ComposerHandle>(null)
  const replyQuotes = useReplyQuoteActions({ composer })
  const origin = useMemo(() => ({ id: workspace.id, name: workspace.name }), [workspace.id, workspace.name])
  // One question at a time in the reply line, oldest first; ‹ › move through the open ones.
  const proposals = useMemo(() => messages.filter((message): message is GoalProposalCard => isGoalProposal(message) && (message.status === 'pending' || message.status === 'running')), [messages])
  const linkedProposal = decisionId ?? (target === 'needs-you' ? proposals.find((proposal) => proposal.status === 'pending')?.id : undefined)
  const cursor = useQuestionCursor(proposals, workspace.id, linkedProposal && navigationKey ? { id: linkedProposal, key: navigationKey } : undefined)
  const exact = phone && decisionId ? proposals.find((proposal) => proposal.id === decisionId) : undefined
  const open = inQuestionStack ? exact : cursor.current
  // A settled proposal is told by its outcome line; an open one sits in the reply line.
  const stream = useMemo(() => messages.filter((message) => !isGoalProposal(message)), [messages])
  const threadKey = managerThreadKey(workspace.id)
  const outbox = useThreadOutbox(threadKey)
  const pendingOutbox = useMemo(() => pendingOutboxFor(stream, outbox), [stream, outbox])
  const lastStreamingIndex = useMemo(() => {
    for (let i = stream.length - 1; i >= 0; i -= 1) {
      const row = stream[i]!
      if (row.kind === 'assistant' && row.streaming) return i
    }
    return -1
  }, [stream])
  // Your unsent words keep the reply box: a proposal waits behind them until it is empty (user, 3 Dec).
  const chat = useChatComposer(chatDraftKey.workspace(workspace.id), proposals[0]?.id)
  const { hold } = chat
  const held = hold.held && !exact
  const waiting = proposals.length
  // When the draft starts in the proposal's reply box, keep that box open while editing it.
  const proposalComposer: ChatComposerBinding = {
    ...chat.composer,
    onValueChange(text, reason?: 'restore') {
      if (reason !== 'restore' && text.trim()) hold.open()
      chat.composer.onValueChange(text)
    },
    onImagesChange(images, reason?: AttachmentsChangeReason) {
      if (reason !== 'restore' && images.length > 0) hold.open()
      chat.composer.onImagesChange(images)
    },
  }

  const refresh = useCallback(() => Promise.allSettled([
    refreshManagerChat(queryClient, workspace.id),
    queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id), exact: true }),
    queryClient.invalidateQueries({ queryKey: managerKeys.approvals(workspace.id) }),
  ]), [queryClient, workspace.id])

  const decide = useCallback(async (actionId: string, decision: Parameters<DecideAction>[1], opts?: Parameters<typeof decideManagerAction>[3]) => {
    try {
      const result = await decideManagerAction(workspace.id, actionId, decision, opts)
      if (phone) refreshPhoneQuestions(queryClient, workspace.id)
      return result
    } finally {
      await refresh()
    }
  }, [phone, queryClient, refresh, workspace.id])

  // A merge card whose PR merged or closed elsewhere closes instead of offering Merge (#2616 walk).
  useDismissStaleMerges(messages, decide)

  const send = useCallback(async (text: string, attachments: AttachmentEntry[] = [], existingClientId?: string) => {
    const key = managerThreadKey(workspace.id)
    let clientId: string | undefined
    clientId = beginOutboxSend(key, {
      text,
      attachments: optimisticAttachmentsOf(attachments),
      ...(existingClientId ? { clientId: existingClientId } : {}),
      retry: () => send(text, attachments, clientId),
    })
    try {
      // Conversation for the manager, never routed as new work (item-61b916): Do something is where work gets filed.
      const sent = await sendManagerMessage(workspace.id, text, attachments, undefined, {
        ...(workspace.inactive ? { reactivate: true as const } : {}),
        idempotencyKey: clientId,
      })
      if (sent?.message) {
        queryClient.setQueryData<InfiniteData<ManagerMessagesResponse, number | undefined>>(
          managerKeys.messages(workspace.id),
          (pages) => applyManagerMessage(pages, sent.message!),
        )
      }
      reconcileOutboxMessage(key, clientId)
      // Delivered: held questions come back now, not after the chat re-reads.
      void refresh()
      return sent
    } catch (error) {
      markOutboxFailed(key, clientId, error instanceof Error ? error.message : String(error))
      throw error
    }
  }, [queryClient, refresh, workspace.id, workspace.inactive])

  const pick = (card: GoalProposalCard) => (choice: GoalProposalPick) =>
    choice === 'keep' ? decide(card.id, 'reject') : decide(card.id, 'approve', { proposalChoice: choice })

  // Notification links can point to a card before the latest page of history.
  useEffect(() => {
    if (decisionId && hasNextPage && !isFetching && !isFetchNextPageError && !messages.some((message) => message.id === decisionId)) {
      void fetchNextPage()
    }
  }, [decisionId, fetchNextPage, hasNextPage, isFetching, isFetchNextPageError, messages])
  // A message a branch links to may sit on an older page.
  useEffect(() => {
    if (linkedMessageId && hasNextPage && fetchNextPage && !isFetching && !isFetchNextPageError && !messages.some((message) => message.id === linkedMessageId)) {
      void fetchNextPage()
    }
  }, [fetchNextPage, hasNextPage, isFetching, isFetchNextPageError, linkedMessageId, messages])
  const messageMark = useRef<string | null>(null)
  const [messageSeek, setMessageSeek] = useState(0)
  useEffect(() => {
    const onSeek = (event: Event) => {
      const id = (event as CustomEvent<unknown>).detail
      if (id === linkedMessageId) setMessageSeek((tick) => tick + 1)
    }
    window.addEventListener(SEEK_CHAT_MESSAGE, onSeek)
    return () => window.removeEventListener(SEEK_CHAT_MESSAGE, onSeek)
  }, [linkedMessageId])

  // Follow the tail only from the tail: a reader scrolled up stays put and the control counts what arrived.
  const scroll = useChatAway(box, workspace.id)
  const tail = useMemo(() => [
    ...stream.map((message) => ({ id: message.kind === 'user' && message.clientId ? message.clientId : message.id, mine: message.kind === 'user' })),
    ...pendingOutbox.filter((entry) => entry.status === 'sending').map((entry) => ({ id: entry.clientId, mine: true })),
  ], [stream, pendingOutbox])
  const { settle, atTail, sync } = scroll
  useLayoutEffect(() => {
    const node = box.current
    if (!node) return
    settle(tail)
    // Land once per link click; later messages follow the tail as usual.
    const mark = linkedMessageId ? `${location.key}:${linkedMessageId}:${messageSeek}` : null
    if (linkedMessageId && messageMark.current !== mark) {
      const row = node.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(linkedMessageId)}"]`)
      if (row) {
        messageMark.current = mark
        scrollWithin(node, row)
        sync()
        highlightChatMessage(row)
        return
      }
    }
    if (target && navigationKey && jumped.current !== navigationKey) {
      const card = target === 'needs-you' && !linkedProposal
        ? node.querySelector('[data-slot="manager-ask"][data-resolved="false"], [data-slot="manager-action"][data-status="pending"]')
        : document.getElementById(target)
      if (card && node.contains(card)) {
        card.scrollIntoView({ block: 'start' })
        sync()
        jumped.current = navigationKey
        return
      }
    }
    // The reply line changing height keeps a pinned reader at the tail too.
    if (atTail()) node.scrollTop = node.scrollHeight
  }, [linkedMessageId, linkedProposal, location.key, messageSeek, navigationKey, tail, settle, atTail, sync, open?.id, target])

  // The task page's "your messages" control (item-131d7d): your messages and the questions asked you.
  const navItems = useMemo(() => chatNavItems(stream), [stream])
  const nav = useChatMyMessages({ items: navItems, scrollRef: box, away: scroll.away, revealAt: scroll.revealAt })

  return (
    <ChatOriginContext.Provider value={origin}>
    <ManagerProjectsContext.Provider value={connected}>
    <PrTitlesContext.Provider value={prTitles}>
    <ConnectorRetryGroupsContext.Provider value={retryGroups}>
    <div data-slot="workspace-chat" className="flex min-h-0 flex-1 flex-col">
      <ReplySelection key={chat.key} scope={{ within: box }} {...replyQuotes} />
      <section ref={box} aria-label={`Conversation with ${workspace.name}`} tabIndex={0} className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain outline-none">
        <div className="mx-auto flex w-full min-w-0 max-w-[860px] max-md:max-w-[100vw] flex-col gap-4 px-4 py-6 md:px-6">
          {!isLoading && stream.length === 0 && pendingOutbox.length === 0 ? (
            <p className="py-8 text-center text-ui text-muted-foreground">Say what you need. I file it under a goal, start or close one, after you agree.</p>
          ) : null}
          {stream.map((message, index) => {
            const outcomes = message.kind === 'user' ? outcomesOf(message, messages) : []
            const found = message.kind === 'assistant' ? message.found : undefined
            const row = found && message.kind === 'assistant' ? { ...message, text: findLead(message.text, found) } : message
            const rowKey = message.kind === 'user' && message.clientId ? message.clientId : message.id
            const queued = message.kind === 'user' && lastStreamingIndex !== -1 && index > lastStreamingIndex
            return (
              <div key={rowKey} className="flex min-w-0 flex-col gap-1">
                <ManagerMessageRow message={row} origin={origin} onDecide={decide} superseded={superseded.has(message.id)} queued={queued} />
                {found ? <FindResults found={found} workspaceId={workspace.id} /> : null}
                {outcomes.map((outcome, idx) => <OutcomeLine key={idx} outcome={outcome} workspaceId={workspace.id} request={message.kind === 'user' ? message.text : ''} goals={workspaceGoals} />)}
              </div>
            )
          })}
          {pendingOutbox.map((entry) => (
            <OptimisticUserMessageRow key={entry.clientId} entry={entry} />
          ))}
        </div>
      </section>
      <ChatJumpStrip slot="wc-floating">
        {scroll.away ? <ChatJumpControl nav={nav} onLatest={scroll.jump} latestSlot="wc-scroll-bottom" fresh={scroll.fresh} /> : null}
      </ChatJumpStrip>
      <div className="mx-auto w-full min-w-0 max-w-[860px] overflow-x-hidden px-4 pt-2 pb-4 md:px-6" data-slot="wc-reply">
        {open && !held ? (
          <>
            <ProposalReplyLine key={open.id} card={open} position={inQuestionStack ? 1 : cursor.index + 1} total={inQuestionStack ? 1 : proposals.length} onPrev={cursor.prev} onNext={cursor.next} onPick={pick(open)}>
              <WorkspaceComposer
                key={chat.key}
                composerRef={composer}
                placeholder="Or say something else…"
                label="Say something else"
                chat={proposalComposer}
                onSend={chat.track(send)}
                compact
              />
            </ProposalReplyLine>
            {hold.peeking ? <BackToDraft onBack={hold.back} /> : null}
          </>
        ) : (
          <WorkspaceComposer
            key={chat.key}
            composerRef={composer}
            label="Tell the workspace what you need"
            placeholder="Tell me what you need: new work, a bug, a follow-up, or that something is finished or no longer wanted"
            hint={WORKSPACE_CHAT_HINT}
            chat={chat.composer}
            held={held ? <HeldQuestionsHint count={waiting} onOpen={hold.open} /> : null}
            onSend={chat.track(send)}
          />
        )}
      </div>
    </div>
    </ConnectorRetryGroupsContext.Provider>
    </PrTitlesContext.Provider>
    </ManagerProjectsContext.Provider>
    </ChatOriginContext.Provider>
  )
}

/** A workspace's page (the old overview redirects here): its manager chat under the workspace's name. */
export function WorkspaceChatRoute({ workspace, actions }: { workspace: ManagerSummary; actions?: ReactNode }) {
  const phone = useNewViewPhone()
  const { hash, state } = useLocation()
  const decisionId = phone ? decisionIdOf(anchorTarget(hash)) : undefined
  const goals = useGoals(decisionId ? workspace.id : undefined)
  // A legacy manager link can name a question that has since been filed in a goal.
  if (decisionId && goals.isLoading) return <ScreenLoading label="Opening question…" />
  const owners = decisionId ? goals.data?.goals.filter((goal) => goal.attention?.openCards?.messageIds?.includes(decisionId)) : undefined
  if (decisionId && owners?.length === 1 && owners[0]) {
    return <Navigate to={goalDecisionPath(workspace.id, owners[0].id, decisionId)} state={state} replace />
  }
  return (
    <NewViewPage
      title={workspace.name}
      leading={<ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className={phone ? 'size-6' : 'size-[30px]'} sizes={phone ? '24px' : '30px'} />}
      {...(actions ? { actions } : {})}
      fill
      slot="new-view-workspace-chat-page"
    >
      <WorkspaceChat workspace={workspace} />
    </NewViewPage>
  )
}
