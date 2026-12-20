import { z } from 'zod'
import type { ForYouItem, ForYouResponse, QuestionItem } from '@open-mercato/cezar-api-client'

import { forYouKeys } from '@/api/for-you'
import { questionKeys } from '@/api/questions'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'
import { ForYouPage } from './for-you-page'
import { briefingSince, forYouState } from './for-you-store'
import { NewViewPhoneProvider } from './new-view-shell'

/** Synthetic only: three workspaces, four goals, no real names. */
const ada = { id: 'ws-store', name: 'Ada' }
const rook = { id: 'ws-billing', name: 'Rook' }
const juno = { id: 'ws-growth', name: 'Juno' }
const checkout = { id: 'g-checkout', title: 'Checkout speedup' }
const dark = { id: 'g-dark', title: 'Dark mode settings' }
const csv = { id: 'g-csv', title: 'Invoice CSV export' }
const mail = { id: 'g-mail', title: 'Welcome email series' }
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

const merge: ForYouItem = {
  key: 'approval:merge-58', kind: 'approve', title: 'Merge PR #58 · Lazy-load the product gallery', since: ago(48),
  detail: 'All 12 checks pass. First paint on the product page drops from 2.1 s to 1.3 s.',
  workspace: ada, goal: checkout, source: { messageId: 'msg-58' },
  attention: { key: 'approval:merge-58', kind: 'approval', title: 'Merge PR #58', since: ago(48), counted: true, managerId: ada.id, actionId: 'msg-58' },
}
const cache: ForYouItem = {
  key: 'question:cache', kind: 'ask', title: 'Where should product images be cached?', since: ago(35),
  detail: 'The CDN is cheaper at scale. In-app caching ships today without new config.',
  workspace: ada, goal: checkout, source: { messageId: 'msg-cache' },
  attention: { key: 'question:cache', kind: 'question', title: 'Where should product images be cached?', since: ago(35), counted: true, managerId: ada.id, goalId: checkout.id, questionKey: 'm:ws-store:msg-cache:g-checkout', options: ['On the CDN', 'In the app', 'Both'], header: 'Cache' },
}
const review = { kind: 'review' as const, summary: 'Request changes: the export holds every row in memory.', body: 'The streaming idea is right, but the writer still buffers every row before flushing.', recommendation: { state: 'request-changes' as const, reason: 'Memory grows with the file.' },
  items: [{ id: 'buffer', file: 'export/csv.ts', line: 41, body: 'This array collects every row; write each row to the stream instead.' }, { id: 'close', file: 'export/csv.ts', line: 77, body: 'Close the stream in a finally block.' }] }
const publish: ForYouItem = {
  key: 'question:review-87', kind: 'publish', title: 'Publish the review on PR #87 · Stream CSV rows', since: ago(62),
  workspace: rook, goal: csv, source: { messageId: 'msg-87' },
  attention: { key: 'question:review-87', kind: 'question', title: 'Publish the review on PR #87', since: ago(62), counted: true, managerId: rook.id, goalId: csv.id, questionKey: 'm:ws-billing:msg-87:g-csv', preview: review },
}
const waiting: ForYouItem = {
  key: 'task:contrast', kind: 'wait', title: 'Which contrast should muted text use?', since: ago(20),
  detail: 'The settings task paused on its own question.', workspace: ada, goal: dark, source: { messageId: 'msg-contrast' }, task: { projectId: 'shop', runId: 'run-contrast' },
}
const tryIt: ForYouItem = {
  key: 'try:ws-billing/g-csv/shop/run-csv', kind: 'try', title: 'Try the CSV export on a 10,000-row month', since: ago(25),
  detail: 'Billing › Invoices › Export should start at once and finish in about 3 s.', workspace: rook, goal: csv, task: { projectId: 'shop', runId: 'run-csv' },
  tryIt: { target: 'https://preview.example.test/invoices', label: 'Open preview', at: ago(25) },
}
const restart: ForYouItem = {
  key: 'restart:ws-store/g-dark/shop/run-dark', kind: 'restart', title: 'Preview with the dark mode toggle', since: ago(12),
  detail: 'Then flip the toggle in Settings › Appearance.', workspace: ada, goal: dark, task: { projectId: 'shop', runId: 'run-dark' }, previewReady: { at: ago(12) },
}
const ci: ForYouItem = {
  key: 'branch:ws-growth/g-mail/shop/run-mail', kind: 'branch', title: 'Welcome email templates', since: ago(40),
  workspace: juno, goal: mail, task: { projectId: 'shop', runId: 'run-mail', branch: 'growth/welcome-templates', prNumber: 31 }, branchNeed: 'fix-checks', handBack: 'fix-checks',
}

const since = () => briefingSince(forYouState())
const space = (workspace: { id: string; name: string }, merged: number[], goalsMoving: number, running: number): ForYouResponse['workspaces'][number] => ({
  ...workspace, running, retrying: 0, today: 1,
  briefing: { since: since(), merged: merged.map((number) => ({ projectId: 'shop', number, title: `Change ${number}` })), goalsDone: 0, goalsMoving },
})
/** Next up and Calm show one workspace: the page as it was before the stack. */
const response = (items: ForYouItem[], moving = { running: 4, retrying: 1 }, today = 5, workspaces = [space(ada, [409], 3, 4)]): ForYouResponse => ({
  items, moving,
  briefing: { since: since(), merged: [{ projectId: 'shop', number: 409, title: 'Responsive image sizes' }], goalsDone: 0, goalsMoving: 3 },
  history: { today, changeable: 2 },
  workspaces,
})
const quiet = { id: 'ws-infra', name: 'Vale' }
const three = [space(ada, [409], 2, 2), space(rook, [], 1, 1), space(juno, [88, 90], 1, 1), space(quiet, [], 1, 0)]
const reopened: ForYouItem = {
  key: 'reopen:act_mail', kind: 'ask', title: 'When should the first welcome email go out?', since: ago(3),
  workspace: juno, goal: mail, source: { messageId: 'msg-mail' },
  reopenedFrom: { actionId: 'act_mail', at: ago(9), what: 'Answered “After 1 day”', reopenedAt: ago(3) }, options: ['After 1 hour', 'After 1 day', 'After 3 days'],
}

const dataSchema = z.object({ response: z.custom<ForYouResponse>(), questions: z.array(z.custom<QuestionItem>()) })
type Data = z.infer<typeof dataSchema>

const draftQuestion = {
  key: 'm:ws-billing:msg-87:g-csv', askedAt: ago(62), source: { kind: 'manager', managerId: rook.id, name: rook.name, messageId: 'msg-87' },
  questions: [{ header: 'Publish', question: 'Post this review on PR #87?', multiSelect: false, options: [{ label: 'Post review' }, { label: 'Don’t post' }] }],
  preview: review,
} as unknown as QuestionItem

/** Leaves every request pending: the seeded cache is the scenario. */
const api = (_request: DesignApiRequest): unknown => undefined

export default defineScenarios<Data>({
  component: 'ForYouPage',
  tags: ['card', 'list', 'empty-state'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  controls: {
    schema: dataSchema,
    seed: (queryClient, data) => {
      queryClient.setQueryData(forYouKeys.list(briefingSince(forYouState())), data.response)
      queryClient.setQueryData(questionKeys.all, { open: data.questions, closed: [] })
    },
    render: () => (
      <NewViewPhoneProvider value={typeof window !== 'undefined' && window.innerWidth < 768}>
        <ForYouPage />
      </NewViewPhoneProvider>
    ),
  },
  scenarios: [
    { id: 'busy', label: 'Busy day, a merge first', group: 'Next up', data: { response: response([merge, cache, publish, waiting, tryIt, restart, ci]), questions: [draftQuestion] } },
    { id: 'publish', label: 'Review to publish', group: 'Next up', data: { response: response([publish, ci]), questions: [draftQuestion] } },
    { id: 'try', label: 'Something to try', group: 'Next up', data: { response: response([tryIt]), questions: [] } },
    { id: 'restart', label: 'Preview ready to restart', group: 'Next up', data: { response: response([restart, ci]), questions: [] } },
    { id: 'reopened', label: 'Reopened from history', group: 'Next up', data: { response: response([reopened, tryIt]), questions: [] } },
    { id: 'stack', label: 'Three workspaces, one quiet', group: 'Workspace stack', data: { response: response([merge, cache, publish, waiting, tryIt, restart, ci], undefined, 5, three), questions: [draftQuestion] } },
    { id: 'stack-calm', label: 'Every workspace clear', group: 'Workspace stack', data: { response: response([], { running: 4, retrying: 0 }, 5, three), questions: [] } },
    { id: 'calm', label: 'Nothing needs you', group: 'Calm', data: { response: response([], { running: 2, retrying: 0 }), questions: [] } },
    { id: 'calm-first-day', label: 'Nothing needs you, nothing done yet', group: 'Calm', data: { response: response([], { running: 0, retrying: 0 }, 0), questions: [] } },
  ],
})
