import type { ManagerAsk } from '@open-mercato/cezar-api-client'
import { FileSearchIcon } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'

import { continueExistingPrRun } from '../pr-task-reuse'

const PUBLISH_WORDS = /\b(post|posted|posting|publish|submit|approve|request changes|review state|inline comments?|drafts?|pr body|release note)\b/i
const TASK_MARKER = /\[\[task:([^/\]\s]+)\/([^\]\s]+)\]\]/

const PR_MARKER = /\[\[pr:[^\]\s]+\]\]/

/**
 * A card that asks to publish a task's drafts to a pull request (it names both the drafting task and
 * the PR) but carries no preview of them. Without both there is nothing blind to post, so "Approve
 * the plan this task proposed?" stays answerable.
 */
export function publishesBlind(ask: Pick<ManagerAsk, 'questions' | 'preview' | 'about'>): boolean {
  if (ask.preview || !draftingTask(ask)) return false
  const toPr = (ask.about ?? []).some((ref) => 'pr' in ref) || ask.questions.some((question) => PR_MARKER.test(`${question.header} ${question.question}`))
  if (!toPr) return false
  return ask.questions.some((question) => PUBLISH_WORDS.test([question.header, question.question, ...question.options.flatMap((option) => [option.label, option.description ?? ''])].join(' ')))
}

/** The task that drafted it: an `about` task ref first, else the first `[[task:…]]` in the question. */
export function draftingTask(ask: Pick<ManagerAsk, 'questions' | 'about'>): { projectId: string; runId: string } | undefined {
  for (const ref of ask.about ?? []) {
    if ('task' in ref) {
      const [projectId, runId] = ref.task.split('/')
      if (projectId && runId) return { projectId, runId }
    }
  }
  for (const question of ask.questions) {
    const match = TASK_MARKER.exec(question.question) ?? TASK_MARKER.exec(question.header)
    if (match?.[1] && match[2]) return { projectId: match[1], runId: match[2] }
  }
  return undefined
}

export const SHOW_DRAFTS_REQUEST = [
  'The user cannot answer your publishing question without seeing what would be posted.',
  'Ask it again with CEZ:ASK and include a "preview" object with the exact content:',
  'items, one per draft comment, each with "file", "line", "body" (the exact comment text), "hunk" (the diff hunk it sits on) and "severity" if you have one;',
  'a one-line "summary" of what the review found, a "recommendation" with the review state and the reason, "prUrl", and "report" (<projectId>/<runId> of this task).',
  'Do not post anything to GitHub before the user answers.',
].join(' ')

/**
 * An old card that asks to publish without its drafts: say so, refuse the blind picks, and ask the
 * task that drafted them to re-ask with the preview attached.
 */
export function DraftsMissing({ ask, onAskManager }: { ask: Pick<ManagerAsk, 'questions' | 'about'>; onAskManager: (text: string) => Promise<unknown> }) {
  const [state, setState] = useState<'idle' | 'asking' | 'asked'>('idle')
  const task = draftingTask(ask)
  const show = async () => {
    setState('asking')
    try {
      if (task) await continueExistingPrRun(task.projectId, task.runId, SHOW_DRAFTS_REQUEST)
      else await onAskManager(`Get the exact drafts for this question from the task that wrote them and ask again with them attached. ${SHOW_DRAFTS_REQUEST}`)
      setState('asked')
    } catch (error) {
      setState('idle')
      toast(error instanceof Error ? error.message : 'Could not ask for the drafts.', { tone: 'danger' })
    }
  }
  return (
    <div data-slot="drafts-missing" className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-pending/40 bg-pending/10 px-3 py-2 text-ui">
      <FileSearchIcon className="size-4 shrink-0 text-pending-strong" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <b className="font-semibold">Drafts not attached.</b>{' '}
        <span className="text-muted-foreground">
          {state === 'asked' ? 'Asked for them: the card comes back with the exact drafts.' : 'This can’t be answered blindly: see the exact drafts first.'}
        </span>
      </span>
      <Button size="sm" variant="outline" data-slot="drafts-show" disabled={state !== 'idle'} onClick={() => void show()}>
        {state === 'asking' ? 'Asking…' : state === 'asked' ? 'Asked' : 'Show drafts'}
      </Button>
    </div>
  )
}
