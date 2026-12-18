import * as React from 'react'
import { useNavigate } from 'react-router'
import { z } from 'zod'
import type { ForYouHistoryEntry, ForYouHistoryResponse } from '@open-mercato/cezar-api-client'

import { forYouKeys } from '@/api/for-you'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'
import { ForYouHistoryPage } from './for-you-history-page'
import { NewViewPhoneProvider } from './new-view-shell'

/** Synthetic only: three workspaces, four goals, no real names. */
const ada = { id: 'ws-store', name: 'Ada' }
const rook = { id: 'ws-billing', name: 'Rook' }
const juno = { id: 'ws-growth', name: 'Juno' }
const checkout = { id: 'g-checkout', title: 'Checkout speedup' }
const dark = { id: 'g-dark', title: 'Dark mode settings' }
const csv = { id: 'g-csv', title: 'Invoice CSV export' }
const mail = { id: 'g-mail', title: 'Welcome email series' }
const at = (hours: number, minutes: number, daysAgo = 0) => {
  const date = new Date()
  date.setDate(date.getDate() - daysAgo)
  date.setHours(hours, minutes, 0, 0)
  return date.toISOString()
}

const merged: ForYouHistoryEntry = {
  id: 'act_merge', at: at(11, 24), itemKey: 'approval:merge-412', kind: 'approve', title: 'Merge PR #412 · Lazy-load the product gallery', device: 'phone',
  workspace: ada, goal: checkout, source: { messageId: 'msg-412' }, task: { projectId: 'shop', runId: 'run-gallery' }, decision: { decision: 'approve' },
  outcomes: [
    { type: 'merge', ref: '#412', state: 'merged', label: 'Lazy-load the product gallery', at: at(11, 25) },
    { type: 'task', ref: 'run-cdn', state: 'started', label: 'Image cache on the CDN', task: { projectId: 'shop', runId: 'run-cdn' }, at: at(11, 31) },
  ],
  change: { changeable: false, why: 'Approved; it went ahead', next: 'revert-request' },
}
const posted: ForYouHistoryEntry = {
  id: 'act_review', at: at(11, 18), itemKey: 'question:review-87', kind: 'publish', title: 'Review on PR #87 · Stream CSV rows', device: 'phone',
  workspace: rook, goal: csv, source: { messageId: 'msg-87' },
  decision: { review: {
    state: 'request-changes', prUrl: 'https://github.com/acme/shop/pull/87',
    body: 'The streaming idea is right, but the writer still buffers every row before flushing.',
    posted: [
      { id: 'buffer', file: 'export/csv.ts', line: 41, body: 'This array collects every row; write each row to the stream instead.' },
      { id: 'close', file: 'export/csv.ts', line: 77, body: 'Close the stream in a finally block, so a failed export does not leak it.' },
    ],
    skipped: [{ id: 'name', file: 'export/csv.ts', line: 12, body: 'Nit: rowsToCsv reads better as writeRows.' }],
  } },
  outcomes: [{ type: 'message', ref: 'msg-rook', label: 'Pushed both fixes; re-review requested on #87.', at: at(11, 52) }],
  change: { changeable: false, why: 'Posted on GitHub', next: 'follow-up' },
}
const answered: ForYouHistoryEntry = {
  id: 'act_mail', at: at(11, 5), itemKey: 'question:mail', kind: 'ask', title: 'When should the first welcome email go out?', device: 'phone',
  workspace: juno, goal: mail, source: { messageId: 'msg-mail' },
  decision: {
    question: 'When should the first welcome email go out?', options: ['After 1 hour', 'After 1 day', 'After 3 days'],
    text: 'After 3 hours, but never between 22:00 and 07:00 in the user’s time zone.', messageId: 'msg-answer',
  },
  outcomes: [], change: { changeable: true, why: 'Until Juno reads it', next: 'reopen' },
}
const goodTry: ForYouHistoryEntry = {
  id: 'act_csv', at: at(10, 58), itemKey: 'try:ws-billing/g-csv/shop/run-csv', kind: 'try', title: 'CSV export on a 10,000-row month', device: 'desktop',
  workspace: rook, goal: csv, task: { projectId: 'shop', runId: 'run-csv' }, decision: { verdict: 'good', messageId: 'msg-good' },
  outcomes: [{ type: 'pr', ref: '#88', state: 'open', label: 'Stream invoice rows', at: at(11, 10) }],
  change: { changeable: true, why: 'Until the fix merges', next: 'reopen' },
}
const notYet: ForYouHistoryEntry = {
  id: 'act_dark', at: at(10, 40), itemKey: 'try:ws-store/g-dark/shop/run-dark', kind: 'try', title: 'Dark mode toggle', device: 'phone',
  workspace: ada, goal: dark, task: { projectId: 'shop', runId: 'run-dark' }, decision: { verdict: 'not-yet', note: 'The toggle flips, but the code blocks stay light.' },
  outcomes: [
    { type: 'message', ref: 'msg-ada', label: 'On it: the code theme ignores the setting.', at: at(10, 42) },
    { type: 'preview', ref: 'run-dark', state: 'ready', label: 'Dark code blocks', at: at(11, 2) },
  ],
  change: { changeable: false, why: 'Moved on: a new Try it', next: 'follow-up' },
}
const handBack: ForYouHistoryEntry = {
  id: 'act_ci', at: at(16, 12, 1), itemKey: 'branch:ws-growth/g-mail/shop/run-mail', kind: 'handback', title: 'Welcome email templates', device: 'phone',
  workspace: juno, goal: mail, task: { projectId: 'shop', runId: 'run-mail' }, decision: { need: 'fix-checks' },
  outcomes: [{ type: 'task', ref: 'run-mail', state: 'done', label: 'Welcome email templates', task: { projectId: 'shop', runId: 'run-mail' }, at: at(17, 3, 1) }],
  change: { changeable: false, why: 'Juno is on it', next: 'follow-up' },
}
const reopenedTry: ForYouHistoryEntry = {
  ...goodTry, id: 'act_csv_reopen', reopened: true, change: { changeable: true, why: 'Back in For you', next: 'keep' }, outcomes: [],
}
const noPost: ForYouHistoryEntry = {
  id: 'act_nopost', at: at(15, 30, 1), itemKey: 'question:review-80', kind: 'nopost', title: 'Review on PR #80 · Retry webhooks', device: 'desktop',
  workspace: rook, goal: csv, decision: { review: { body: 'Looks fine overall; one question about the retry cap.', posted: [], skipped: [{ id: 'cap', file: 'hooks/retry.ts', line: 9, body: 'Why five retries and not three?' }] } },
  outcomes: [], change: { changeable: false, why: 'Not posted; ask in the chat to post it', next: 'follow-up' },
}
const restart: ForYouHistoryEntry = {
  id: 'act_restart', at: at(9, 14, 3), itemKey: 'restart:ws-store/g-dark/shop/run-dark', kind: 'restart', title: 'Preview with the dark mode toggle', device: 'phone',
  workspace: ada, goal: dark, task: { projectId: 'shop', runId: 'run-dark' }, decision: {},
  outcomes: [{ type: 'preview', ref: 'run-dark', state: 'ready', label: 'Dark mode toggle', at: at(9, 30, 3) }],
  change: { changeable: false, why: 'Restart asked' },
}

const goals = [checkout, dark, csv, mail].map((goal) => ({ workspaceId: [checkout, dark].includes(goal) ? ada.id : goal === csv ? rook.id : juno.id, goalId: goal.id, title: goal.title }))
const page = (entries: ForYouHistoryEntry[]): ForYouHistoryResponse => ({
  entries, changeableCount: entries.filter((entry) => entry.change.changeable).length, goals: entries.length ? goals : [],
})

const dataSchema = z.object({ response: z.custom<ForYouHistoryResponse>(), open: z.string().optional() })
type Data = z.infer<typeof dataSchema>

/** The receipt a scenario opens, by its hash. */
function Opened({ id }: { id: string | undefined }) {
  const navigate = useNavigate()
  React.useEffect(() => { if (id) void navigate({ hash: id }, { replace: true }) }, [id, navigate])
  return null
}

const api = (_request: DesignApiRequest): unknown => undefined

export default defineScenarios<Data>({
  component: 'ForYouHistoryPage',
  tags: ['list', 'card', 'empty-state'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  controls: {
    schema: dataSchema,
    seed: (queryClient, data) => {
      queryClient.setQueryData(forYouKeys.history({ changeable: false }), { pages: [data.response], pageParams: [undefined] })
    },
    render: (data) => (
      <NewViewPhoneProvider value={typeof window !== 'undefined' && window.innerWidth < 768}>
        <Opened id={data.open} />
        <ForYouHistoryPage />
      </NewViewPhoneProvider>
    ),
  },
  scenarios: [
    { id: 'busy', label: 'Busy day', group: 'Timeline', data: { response: page([merged, posted, answered, goodTry, notYet, handBack, noPost, restart]) } },
    { id: 'review-receipt', label: 'Receipt: a posted review', group: 'Receipts', data: { response: page([merged, posted, answered, goodTry]), open: 'act_review' } },
    { id: 'answer-receipt', label: 'Receipt: an answer you can change', group: 'Receipts', data: { response: page([merged, posted, answered]), open: 'act_mail' } },
    { id: 'merge-receipt', label: 'Receipt: a merge, settled', group: 'Receipts', data: { response: page([merged, posted]), open: 'act_merge' } },
    { id: 'reopened', label: 'Reopened, back in For you', group: 'Receipts', data: { response: page([reopenedTry, answered]), open: 'act_csv_reopen' } },
    { id: 'empty', label: 'Nothing here yet', group: 'Empty', data: { response: page([]) } },
  ],
})
