import type { GoalTaskEntry, QuestionItem, QuestionsResponse } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'

import { questionKeys } from '@/api/questions'
import type { TaskReportMessage } from '@/components/chat/chat-task-chips'

import { defineScenarios, type DesignApiRequest } from '../../../../design/types'
import { TaskReportCards } from './task-report-cards'

// Synthetic goal tasks, reports and questions only.
const PROJECT = 'widget'
const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`
const task = (runId: string, title: string, extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
  projectId: PROJECT, runId, linkedAt: at(0), title, status: 'review', taskState: 'waiting_on_you',
  workflow: 'quick-task', lastActivityAt: at(5), createdAt: at(0), branch: `cez/${runId}`, ...extra,
})
const report = (id: string, runId: string, state: TaskReportMessage['taskReport']['state'], text: string): TaskReportMessage =>
  ({ id, seq: Number(id.replace(/\D/g, '')) || 1, at: at(6), kind: 'assistant', turn: 'watch', text, taskReport: { projectId: PROJECT, runId, state } }) as unknown as TaskReportMessage

const PARSER = task('widget-parser', 'Speed up the widget parser', { prNumber: 20101 })
const BENCH = task('tokenizer-bench', 'Add tokenizer benchmarks', { status: 'done', taskState: 'done' })
const CACHE = task('widget-cache', 'Pick a widget cache policy')
const EXPORT = task('gadget-export', 'Fix the gadget export crash', { status: 'failed', taskState: 'failed' })

const REPORTS = [
  report('m1', 'widget-parser', 'review', '**Ready for review** — the tokenizer is about 3× faster on large widget files. Nested groups no longer recurse; tests cover the malformed-input cases.'),
  report('m2', 'tokenizer-bench', 'done', '**Done** — added `npm run bench:tokenizer` with three fixture sizes and a baseline file.'),
]
const ASKING = report('m3', 'widget-cache', 'needs-you', '**Needs you** — two cache policies fit; the task wants your pick before it writes the eviction code.')
const FAILED = report('m4', 'gadget-export', 'failed', '**Failed** — the type check broke in `exporter.ts` after the renderer upgrade.')

const QUESTION: QuestionItem = {
  key: `r:${PROJECT}:widget-cache:ask-1`,
  source: { kind: 'task', projectId: PROJECT, runId: 'widget-cache', title: 'Pick a widget cache policy', status: 'waiting' },
  askedAt: at(6),
  older: false,
  questions: [{
    header: 'Eviction',
    question: 'Which eviction policy should the widget cache use?',
    options: [
      { label: 'LRU', description: 'Evict the least recently used widget. Recommended for the editor.' },
      { label: 'TTL', description: 'Evict after five minutes, whatever the use.' },
    ],
  }],
}

const questionsOf = (open: QuestionItem[]): QuestionsResponse => ({ open, closed: [], counts: { live: open.length, older: 0 }, olderAfterDays: 7 })
const seedQuestions = (open: QuestionItem[]) => (queryClient: QueryClient) => queryClient.setQueryData(questionKeys.all, questionsOf(open))

function api({ method, path }: DesignApiRequest): unknown {
  if (method === 'POST' && path.startsWith('/workspace/questions/')) return { item: { ...QUESTION, closed: { reason: 'answered', at: at(7) } } }
  if (method === 'GET' && path === '/workspace/questions') return questionsOf([])
  return undefined
}

function Cards({ reports, tasks }: { reports: TaskReportMessage[]; tasks: GoalTaskEntry[] }) {
  return (
    <div className="max-w-[760px] p-4">
      <TaskReportCards reports={reports} workspaceId="acme" goalId="goal-1" tasks={tasks} />
    </div>
  )
}

export default defineScenarios({
  component: 'TaskReportCards',
  tags: ['card', 'chat', 'status', 'form'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  scenarios: [
    { id: 'reports', label: 'Two task updates, folded', group: 'Updates', seed: seedQuestions([]), render: () => <Cards reports={REPORTS} tasks={[PARSER, BENCH]} /> },
    { id: 'failed', label: 'A failed task among them', group: 'Updates', seed: seedQuestions([]), render: () => <Cards reports={[...REPORTS, FAILED]} tasks={[PARSER, BENCH, EXPORT]} /> },
    { id: 'asking', label: 'A task asks: opens with its question', group: 'Question', seed: seedQuestions([QUESTION]), render: () => <Cards reports={[...REPORTS, ASKING]} tasks={[PARSER, BENCH, CACHE]} /> },
  ],
})
