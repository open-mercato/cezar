import type { ApiRun, RunStatus } from '@open-mercato/cezar-api-client'
import { useState } from 'react'

import type { PendingAttachment } from '@/components/composer/composer-attachments'

import { defineScenarios, type DesignApiContext, type DesignApiRequest } from '../../../design/types'
import type { DiffComments, ReviewComment } from './diff-comments'
import { useContinueAction } from './follow-up-engine'
import { TaskComposer, TaskDock } from './task-composer'
import type { Draft } from './thread-draft'

// Synthetic fixtures only: a made-up widget task.
const at = '2026-12-01T10:00:00.000Z'
const runOf = (status: RunStatus, extra: Partial<ApiRun> = {}): ApiRun => ({
  id: `design-run-${status}`,
  title: 'Reject trailing commas in widget lists',
  workflow: 'quick-task',
  task: 'Reject trailing commas in widget lists',
  status,
  createdAt: at,
  steps: [],
  tokensUsed: 0,
  archived: false,
  runner: 'claude',
  model: 'opus',
  ...extra,
})

const DRAFT = 'Also cover nested widget lists, then rerun the parser tests.'
const swatch = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="hsl(210 60% 45%)"/><rect x="14" y="20" width="68" height="10" rx="3" fill="white" opacity=".7"/><rect x="14" y="40" width="44" height="8" rx="3" fill="white" opacity=".5"/></svg>')}`
const IMAGES: PendingAttachment[] = [
  { name: 'widget-list.png', isImage: true, mediaType: 'image/png', data: 'iVBORw0KGgo=', preview: swatch },
  { name: 'parser-trace.txt', isImage: false, mediaType: 'text/plain', data: 'dHJhY2U=' },
]
const COMMENTS: ReviewComment[] = [
  { id: 'c1', path: 'src/widgets/parser.ts', side: 'new', line: 42, body: 'Use the shared error message here.', excerpt: 'throw new Error("bad list")' },
  { id: 'c2', path: 'src/widgets/tokenizer.ts', side: 'new', line: 17, start: { side: 'new', line: 12 }, body: 'This loop can go now that the parser checks commas.', excerpt: 'for (const token of tokens) {' },
  { kind: 'quote', id: 'q1', excerpt: 'I left the docs build untouched.', body: 'Please regenerate the docs too.' },
]

/** The run's draft store, held in memory: the real one reads and writes the server. */
function useLocalDraft(text: string, images: PendingAttachment[]): Draft {
  const [state, setState] = useState({ text, images })
  return {
    ready: true,
    hasDraft: state.text !== '' || state.images.length > 0,
    text: state.text,
    setText: (next) => setState((prev) => ({ ...prev, text: next })),
    images: state.images,
    setImages: (next) => setState((prev) => ({ ...prev, images: next })),
    submit: (action) => action(),
    clear: () => setState({ text: '', images: [] }),
  }
}

function useLocalComments(initial: ReviewComment[]): DiffComments {
  const [all, setAll] = useState(initial)
  return {
    ready: true,
    comments: [],
    assetComments: [],
    all,
    add: () => false,
    addAsset: () => undefined,
    addQuote: () => false,
    update: () => false,
    remove: (id: string) => setAll((prev) => prev.filter((c) => c.id !== id)),
    clear: () => setAll([]),
    submit: async <T,>(send: (comments: ReviewComment[]) => Promise<T>) => {
      const result = await send(all)
      setAll([])
      return result
    },
  } as unknown as DiffComments
}

function Preview({ run, text = '', images = [], comments = [] }: { run: ApiRun; text?: string; images?: PendingAttachment[]; comments?: ReviewComment[] }) {
  const draft = useLocalDraft(text, images)
  const diffComments = useLocalComments(comments)
  const continueAction = useContinueAction(run)
  return (
    <TaskDock>
      <TaskComposer run={run} draft={draft} diffComments={diffComments} continueAction={continueAction} getMentionCandidates={() => ['src/widgets/parser.ts']} />
    </TaskDock>
  )
}

/** A message lands after a moment; everything else stays pending (the pickers' catalogs). */
async function api({ method, path }: DesignApiRequest, { wait }: DesignApiContext): Promise<unknown> {
  if (method === 'POST' && /\/runs\/[^/]+\/(messages|continue)$/.test(path)) {
    await wait(800)
    return { ok: true }
  }
  return undefined
}

export default defineScenarios({
  component: 'TaskComposer',
  tags: ['editor', 'chat', 'input'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  scenarios: [
    { id: 'waiting-reply', label: 'Agent waiting for a reply', group: 'Session open', render: () => <Preview run={runOf('waiting')} text={DRAFT} /> },
    { id: 'waiting-blank', label: 'Waiting, nothing typed', group: 'Session open', render: () => <Preview run={runOf('waiting')} /> },
    { id: 'running', label: 'Agent running (Stop)', group: 'Agent running', render: () => <Preview run={runOf('running')} /> },
    { id: 'running-draft', label: 'Running, follow-up typed', group: 'Agent running', render: () => <Preview run={runOf('running')} text={DRAFT} /> },
    { id: 'queued-run', label: 'Run queued: add to the prompt', group: 'Agent running', render: () => <Preview run={runOf('queued')} text="Start with the tokenizer." /> },
    { id: 'queued-full', label: 'Run queued: stack full (send disabled)', group: 'Agent running', render: () => <Preview run={runOf('queued', { queuedMessages: Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, text: `Follow-up ${i + 1}`, createdAt: at })) })} text="One more thing." /> },
    { id: 'attachments', label: 'Images and files attached', group: 'Attachments', render: () => <Preview run={runOf('waiting')} text="The list renders like this now." images={IMAGES} /> },
    { id: 'diff-comments', label: 'Diff comments ride the next message', group: 'Attachments', render: () => <Preview run={runOf('waiting')} comments={COMMENTS} /> },
    { id: 'continue', label: 'Closed session: Continue', group: 'Closed', render: () => <Preview run={runOf('review', { steps: [{ id: 's1', name: 'agent', status: 'done', backend: 'claude', sessionId: 'session-design-1' }] as ApiRun['steps'] })} /> },
    { id: 'no-session', label: 'Closed, no session to resume', group: 'Closed', render: () => <Preview run={runOf('failed')} /> },
  ],
})
