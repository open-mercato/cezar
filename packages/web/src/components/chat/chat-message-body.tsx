import { QueryClientContext } from '@tanstack/react-query'
import { memo, useContext, useMemo, type ComponentProps } from 'react'
import type { ManagerCommand } from '@open-mercato/cezar-api-client'

import { ReferenceStatusProvider } from '@/components/reference-status'
import { MarkerReference, TaskMarker } from '@/routes/manager/manager-reference'
import { SessionCard } from '@/routes/manager/manager-session-card'
import { Markdown, TranscriptLink } from '@/routes/task-thread/markdown'
import { ReviewCommentsBlock } from '@/routes/task-thread/review-comments-block'

import {
  ISSUE_LINK_PREFIX,
  managerReferences,
  parseChatMessage,
  parseReferenceLink,
  PR_LINK_PREFIX,
  TASK_LINK_PREFIX,
} from './chat-message-parser'

import { ChatOriginContext, ManagerProjectsContext } from './chat-reference-scope'
import { ChatTodoBacklinks } from './chat-todo-backlinks'

/** Keep the Markdown block whole and replace just its generated reference links. */
function ChatLink({ href, children, ...props }: ComponentProps<'a'>) {
  const origin = useContext(ChatOriginContext)
  const pr = parseReferenceLink(href, PR_LINK_PREFIX)
  if (pr) return <MarkerReference kind="PR" projectId={pr.projectId} number={Number(pr.id)} />
  const issue = parseReferenceLink(href, ISSUE_LINK_PREFIX)
  if (issue) return <MarkerReference kind="Issue" projectId={issue.projectId} number={Number(issue.id)} />
  const task = parseReferenceLink(href, TASK_LINK_PREFIX)
  if (task) return <TaskMarker projectId={task.projectId} runId={task.id} origin={origin} />
  return <TranscriptLink href={href} {...props}>{children}</TranscriptLink>
}

const MARKDOWN_COMPONENTS = { a: ChatLink }

/** Message content within the host's row. The host owns delivery, controls and event placement. */
export const ChatMessageBody = memo(function ChatMessageBody({
  text,
  commands,
  user = false,
  streaming = false,
  taskCards = true,
  taskReviewLinks = false,
  messageId,
}: {
  text: string
  commands?: readonly ManagerCommand[]
  user?: boolean
  streaming?: boolean
  taskCards?: boolean
  taskReviewLinks?: boolean
  /** A user message's id: shows the TODO items raised from it (item-7979b2). */
  messageId?: string | undefined
}) {
  const projects = useContext(ManagerProjectsContext)
  const origin = useContext(ChatOriginContext)
  const hasQueryClient = useContext(QueryClientContext) !== undefined
  const segments = useMemo(() => parseChatMessage(text, commands, projects, { user, streaming, taskCards }), [text, commands, projects, user, streaming, taskCards])
  const references = useMemo(() => managerReferences(segments), [segments])
  if (segments.length === 0) return null
  const body = segments.map((segment, index) => {
    switch (segment.kind) {
      case 'markdown':
        return <Markdown key={index} breaks={user} components={MARKDOWN_COMPONENTS}>{segment.text}</Markdown>
      case 'task':
        return <SessionCard key={index} projectId={segment.projectId} runId={segment.runId} origin={origin} />
      case 'review':
        return <ReviewCommentsBlock key={index} items={segment.items} taskLinks={taskReviewLinks} />
      case 'note':
        return segment.tone === 'follow-up'
          ? <p key={index} data-slot="chat-control-note" className="my-1.5 text-label text-muted-foreground">{segment.text}</p>
          : <span key={index} data-slot="chat-control-note-system" title="cezar hid a control line it does not recognise" className="my-1 inline-flex rounded-full border border-border px-1.5 py-px text-micro text-soft-foreground">{segment.text}</span>
    }
  })
  return (
    <div data-slot="chat-message-content" className="min-w-0 wrap-anywhere">
      {hasQueryClient ? <ReferenceStatusProvider requests={references}>{body}</ReferenceStatusProvider> : body}
      {user && messageId ? <ChatTodoBacklinks messageId={messageId} queryable={hasQueryClient} /> : null}
    </div>
  )
})
