import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { Link } from 'react-router'

import { useProjects } from '@/api/queries'
import { ReferenceChip } from '@/components/reference-chip'
import { ResolveConflictsForPr, TaskReferenceChip } from '@/components/reference-conflict-action'
import { ReferenceStatusProvider } from '@/components/reference-status'
import {
  hasReferenceMarker,
  inlineReferenceRequests,
  inlineReferenceText,
  parseInlineReferences,
  referenceProjectOf,
  UNKNOWN_PROJECT,
  type InlineReference,
  type ManagerReferenceProject,
} from '@/components/chat/chat-message-parser'
import { ChatOriginContext, ManagerProjectsContext } from '@/components/chat/chat-reference-scope'
import type { ManagerOrigin } from '@/lib/managers'
import { runTitle } from '@/lib/task-groups'
import { taskReferences, type TaskReferenceInput } from '@/lib/tasks-table'
import { cn } from '@/lib/utils'
import { AskTextContext, type AskTextRenderer } from '@/routes/task-thread/ask-text'
import type { ManagerAsk, ManagerMessage, RunRecord } from '@open-mercato/cezar-api-client'

import { useReferenceRows } from './reference-rows'
import { TaskChipLabel, taskPath } from './manager-session-card'

/** Pull request titles the chat already knows, from its merge proposals, keyed `project/number`. */
export const PrTitlesContext = createContext<ReadonlyMap<string, string>>(new Map())

/** Stable while no proposal changes, so a streamed delta does not re-render every chip. */
export function usePrTitles(messages: readonly ManagerMessage[]): ReadonlyMap<string, string> {
  const entries = JSON.stringify(messages.flatMap((message) =>
    message.kind === 'action' && message.action.type === 'merge-pr' && message.action.title
      ? [[`${message.action.projectId}/${message.action.number}`, message.action.title]]
      : []))
  return useMemo(() => new Map(JSON.parse(entries) as Array<[string, string]>), [entries])
}

/** A `[[pr:…]]` or `[[issue:…]]`: the shared `ReferenceChip`, exactly as the task header paints it.
 *  Coarse pointers get a 44 px target unless `tight` (inside a pick button it would swallow taps). */
export function MarkerReference({ kind, projectId, number, title, tight = false }: {
  kind: 'PR' | 'Issue'
  projectId: string
  number: number
  title?: string | undefined
  tight?: boolean
}) {
  const known = projectId !== UNKNOWN_PROJECT
  const project = useProjects().data?.projects.find((entry) => entry.id === projectId)
  const proposed = useContext(PrTitlesContext).get(`${projectId}/${number}`)
  // Named by the reference, not the manager: its title, the task that opened it, else its project.
  const task = useReferenceRows(known && kind === 'PR' && !title && !proposed ? [{ projectId, pr: String(number) }] : []).runs?.find((run) =>
    kind === 'PR' && run.projectId === projectId && (run.prNumber === number || run.markerRefs?.pr === number))
  const about = title ?? (kind === 'PR' ? proposed : undefined) ?? (task ? runTitle(task as unknown as RunRecord) : project?.name)
  return (
    <ReferenceChip
      reference={{ kind, number }}
      taskTitle={about ? `#${number}, ${about}` : `#${number}`}
      {...(known ? { projectId, conflictAction: <ResolveConflictsForPr projectId={projectId} prNumber={number} /> } : {})}
      className={cn('align-middle', !tight && 'pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:-inset-3')}
    />
  )
}

/** A `[[task:…]]`: the task's title as a link into its thread, then its PR or issue as the tasks
 *  list paints it (`TaskReferenceChip`). */
export function TaskMarker({ projectId, runId, origin }: { projectId: string; runId: string; origin?: ManagerOrigin | undefined }) {
  const run = useReferenceRows([{ projectId, runId }]).runs?.find((entry) => entry.projectId === projectId && entry.id === runId)
  const repoBase = useProjects().data?.projects.find((project) => project.id === projectId)?.repoUrl
  const references = run ? taskReferences(run as unknown as TaskReferenceInput, repoBase) : []
  const reference = references[0]
  return (
    <span data-slot="task-marker" className="inline-flex max-w-full items-center gap-1 align-middle">
      <Link
        to={taskPath(projectId, runId)}
        state={origin ? { manager: origin } : undefined}
        data-slot="task-marker-link"
        className="inline-flex min-w-0 font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
      >
        <TaskChipLabel projectId={projectId} runId={runId} />
      </Link>
      {run && reference ? (
        <ReferenceStatusProvider projectId={projectId} requests={references.flatMap((item) => (item.number === undefined ? [] : [{ projectId, kind: item.kind, number: item.number }]))}>
          <TaskReferenceChip run={run as unknown as TaskRun} projectId={projectId} reference={reference} />
        </ReferenceStatusProvider>
      ) : null}
    </span>
  )
}

type TaskRun = TaskReferenceInput & Parameters<typeof runTitle>[0] & { id: string }

/** One reference piece of a card text, through the shared components. It sits above whatever
 *  overlays the card (an option's button), so a click on it opens it rather than picking. */
function InlinePieces({ pieces, origin, tight = false }: { pieces: readonly InlineReference[]; origin?: ManagerOrigin | undefined; tight?: boolean }) {
  return pieces.map((piece, index) => {
    if (piece.kind === 'text') return piece.text
    return (
      <span key={index} data-slot="manager-inline-reference" className="relative z-10 inline-flex align-middle">
        {piece.kind === 'task' ? (
          <TaskMarker projectId={piece.projectId} runId={piece.runId} origin={origin} />
        ) : (
          <MarkerReference kind={piece.kind === 'pr' ? 'PR' : 'Issue'} projectId={piece.projectId} number={piece.number} tight={tight} />
        )}
      </span>
    )
  })
}

/** The chat's connected projects, for card text a row draws outside the reply's own markdown. */
export { ManagerProjectsContext }

/** The projects a question's markers resolve against: the chat's connected ones, else every
 *  registered project, so a task's card or a goal's reply line paints the same chips. */
function useReferenceProjects(): { projects: readonly ManagerReferenceProject[]; bare: boolean; registered: readonly ManagerReferenceProject[] } {
  const connected = useContext(ManagerProjectsContext)
  const registry = useProjects().data?.projects
  // Outside a manager's chat only explicit markers are references: bare `#12`s stay words. A marker
  // naming a registered project the chat is not connected to is still a chip.
  return useMemo(() => (connected.length > 0
    ? { projects: connected, bare: true, registered: registry ?? [] }
    : { projects: registry ?? [], bare: false, registered: [] }), [connected, registry])
}

/** One plain text with chips (a proposal's reason, a question's line), its own status lookup included.
 *  Without `origin` (a task's question) a task chip opens the thread with no manager to return to. */
export function ManagerReferenceText({ text, origin }: { text: string; origin?: ManagerOrigin | undefined }) {
  const chatOrigin = useContext(ChatOriginContext)
  // Outside a chat, a text with no marker has nothing to paint.
  if (useContext(ManagerProjectsContext).length === 0 && !hasReferenceMarker(text)) return text
  return <ReferenceText text={text} origin={origin ?? chatOrigin} />
}

function ReferenceText({ text, origin }: { text: string; origin?: ManagerOrigin | undefined }) {
  const { projects, bare, registered } = useReferenceProjects()
  const pieces = useMemo(() => parseInlineReferences(text, projects, undefined, bare, registered), [text, projects, bare, registered])
  return (
    <ReferenceStatusProvider requests={inlineReferenceRequests([pieces])}>
      <InlinePieces pieces={pieces} origin={origin} />
    </ReferenceStatusProvider>
  )
}

/** Every text a `CEZ:ASK` card shows, so its bare `#12`s resolve against one project. */
function askTexts(ask: Pick<ManagerAsk, 'questions'>): string[] {
  return ask.questions.flatMap((question) => [
    question.header,
    question.question,
    ...question.options.flatMap((option) => [option.label, ...(option.description ? [option.description] : [])]),
  ])
}

/** A question card, a manager's or a task's, paints PR, issue and task references as the chat's chips. */
export function ManagerAskText({ ask, origin, children }: { ask: Pick<ManagerAsk, 'questions'>; origin?: ManagerOrigin | undefined; children: ReactNode }) {
  const chatOrigin = useContext(ChatOriginContext)
  if (useContext(ManagerProjectsContext).length === 0 && !askTexts(ask).some(hasReferenceMarker)) return children
  return <AskReferences ask={ask} origin={origin ?? chatOrigin}>{children}</AskReferences>
}

function AskReferences({ ask, origin, children }: { ask: Pick<ManagerAsk, 'questions'>; origin?: ManagerOrigin | undefined; children: ReactNode }) {
  const { projects, bare, registered } = useReferenceProjects()
  const { renderer, requests } = useMemo(() => {
    const texts = askTexts(ask)
    const project = referenceProjectOf(texts, projects)
    const parsed = new Map(texts.map((text) => [text, parseInlineReferences(text, projects, project, bare, registered)]))
    const piecesOf = (text: string) => parsed.get(text) ?? parseInlineReferences(text, projects, project, bare, registered)
    const renderer: AskTextRenderer = {
      render: (text, where) => <InlinePieces pieces={piecesOf(text)} origin={origin} tight={where === 'option'} />,
      plain: inlineReferenceText,
      interactive: (text) => piecesOf(text).some((piece) => piece.kind !== 'text'),
    }
    return { renderer, requests: inlineReferenceRequests([...parsed.values()]) }
  }, [ask, projects, bare, registered, origin])
  return (
    <AskTextContext.Provider value={renderer}>
      <ReferenceStatusProvider requests={requests}>{children}</ReferenceStatusProvider>
    </AskTextContext.Provider>
  )
}
