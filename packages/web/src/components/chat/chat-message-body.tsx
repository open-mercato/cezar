import { QueryClientContext } from '@tanstack/react-query'
import { MessageCircleQuestionIcon } from 'lucide-react'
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

/** A protocol line the manager could not turn into a question card. */
function AskSourceRow({ source }: { source: string }) {
  return (
    <details data-slot="manager-ask-source" className="my-2 rounded-md border border-border px-3 py-2 text-ui text-muted-foreground">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 [&::-webkit-details-marker]:hidden">
        <MessageCircleQuestionIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1">Couldn’t show this question. Ask the manager again, or answer in your own words.</span>
        <span className="font-medium text-foreground underline underline-offset-2">View source</span>
      </summary>
      <pre data-slot="manager-ask-source-text" className="mt-2 max-h-64 overflow-auto rounded bg-muted px-2 py-1.5 font-mono text-micro whitespace-pre-wrap break-all text-foreground">{source}</pre>
    </details>
  )
}

/** Message content within the host's row. The host owns delivery, controls and event placement. */
export const ChatMessageBody = memo(function ChatMessageBody({
  text,
  commands,
  user = false,
  askSources = !user,
  taskCards = true,
  taskReviewLinks = false,
}: {
  text: string
  commands?: readonly ManagerCommand[]
  user?: boolean
  /** The task reducer leaves a question that never became an event visible in its original text. */
  askSources?: boolean
  taskCards?: boolean
  taskReviewLinks?: boolean
}) {
  const projects = useContext(ManagerProjectsContext)
  const origin = useContext(ChatOriginContext)
  const hasQueryClient = useContext(QueryClientContext) !== undefined
  const segments = useMemo(() => parseChatMessage(text, commands, projects, { user, askSources, taskCards }), [text, commands, projects, user, askSources, taskCards])
  const references = useMemo(() => managerReferences(segments), [segments])
  if (segments.length === 0) return null
  const body = segments.map((segment, index) => {
    switch (segment.kind) {
      case 'markdown':
        return <Markdown key={index} breaks={user} components={MARKDOWN_COMPONENTS}>{segment.text}</Markdown>
      case 'ask-source':
        return <AskSourceRow key={index} source={segment.source} />
      case 'task':
        return <SessionCard key={index} projectId={segment.projectId} runId={segment.runId} origin={origin} />
      case 'review':
        return <ReviewCommentsBlock key={index} items={segment.items} taskLinks={taskReviewLinks} />
    }
  })
  return (
    <div data-slot="chat-message-content" className="min-w-0">
      {hasQueryClient ? <ReferenceStatusProvider requests={references}>{body}</ReferenceStatusProvider> : body}
    </div>
  )
})
