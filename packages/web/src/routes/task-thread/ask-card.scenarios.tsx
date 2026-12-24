import type { ApiRun, QuestionPreview, UiAskQuestion } from '@open-mercato/cezar-api-client'

import type { QueryClient } from '@tanstack/react-query'

import { ProjectScopeContext } from '@/api/project-scope-context'
import { workspaceQueryKeys } from '@/api/queries'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'
import { AskCard } from './ask-card'
import type { ThreadAsk } from './thread-state'

// Synthetic project, run and questions only.
const PROJECT = 'widget'
const RUN_ID = 'run-design-ask'
const PR_URL = 'https://github.com/acme/widget/pull/20512'

const retry: UiAskQuestion = {
  header: 'Retry policy',
  question: 'Which retry policy should widget sync use when the upstream API times out?',
  multiSelect: false,
  options: [
    { label: 'Exponential backoff', description: 'Up to 5 tries, doubling the wait each time. Recommended for flaky upstreams.' },
    { label: 'Fixed interval', description: 'Every 30 seconds until it succeeds.' },
    { label: 'Fail fast', description: 'No retries: surface the error to the caller at once.' },
  ],
}

const storage: UiAskQuestion = {
  header: 'Storage',
  question: 'Where should the sync cursor live?',
  multiSelect: false,
  options: [
    { label: 'Database table', description: 'A new `sync_cursors` table, migrated with the release.' },
    { label: 'Redis', description: 'Faster, but lost on a cache flush.' },
  ],
}

const platforms: UiAskQuestion = {
  header: 'Platforms',
  question: 'Which platforms should the new widget picker ship on first?',
  multiSelect: true,
  options: [
    { label: 'Web', description: 'The storefront and the admin panel.' },
    { label: 'iOS', description: 'The native shopping app.' },
    { label: 'Android', description: 'The native shopping app.' },
    { label: 'Desktop', description: 'The Electron point-of-sale build.' },
  ],
}

const withRefs: UiAskQuestion = {
  header: 'Follow-up',
  question: `[[pr:${PROJECT}/20512]] conflicts with [[task:${PROJECT}/run-design-other]]. Which one should land first?`,
  multiSelect: false,
  options: [
    { label: 'Land the PR first', description: 'Rebase the other task on top of it afterwards.' },
    { label: 'Land the task first', description: 'The PR waits and rebases.' },
  ],
}

const releaseNote: QuestionPreview = {
  kind: 'release-note',
  summary: 'Release note for widget 2.4',
  body: '### Widget 2.4\n\n- Widget sync now retries timed-out requests with exponential backoff.\n- The sync cursor survives restarts.',
  links: [{ label: 'Draft release', url: 'https://github.com/acme/widget/releases' }],
}

const reviewPreview: QuestionPreview = {
  kind: 'review',
  summary: 'One naming nit in the sync client.',
  recommendation: { state: 'comment', reason: 'Only a minor naming suggestion.' },
  body: 'Clean change overall — one small naming suggestion inline.',
  items: [{ id: 'n1', file: 'src/sync/client.ts', line: 42, side: 'RIGHT', severity: 'nit', body: 'Rename `tmp` to `pendingBatch` so it reads like the other buffers.' }],
  prUrl: PR_URL,
}

const publishQuestion: UiAskQuestion = {
  header: '#20512 review',
  question: 'Post the review of acme/widget#20512 to GitHub?',
  multiSelect: false,
  options: [
    { label: 'Post selected', description: 'Submit the chosen review state and checked comments.' },
    { label: 'Discard review (post nothing)', description: 'Keep drafts local without posting.' },
  ],
}

// Design question-card-asset-link, Variant A: the options live in the task's design page.
const layout: UiAskQuestion = {
  header: 'Layout',
  question: 'Which layout should the widget settings page use?',
  multiSelect: false,
  options: [
    { label: 'A: Two columns', description: 'Sections on the left, the form on the right.', view: 'variant-a' },
    { label: 'B: One column', description: 'Everything stacked, a summary rail on wide screens.', view: 'variant-b' },
    { label: 'C: Tabs', description: 'One tab per settings area.', view: 'variant-c' },
  ],
}

type RunShape = { status?: string; stale?: boolean; session?: boolean }

function runOf(ask: ThreadAsk, { status = 'waiting', stale = false, session = true }: RunShape = {}): ApiRun {
  return {
    id: RUN_ID, projectId: PROJECT, title: 'Add retries to widget sync', workflow: 'quick-task', task: 'Add retries to widget sync', status,
    createdAt: '2026-11-20T08:00:00.000Z', tokensUsed: 0, archived: false, runner: 'claude',
    steps: session ? [{ name: 'agent', status: 'done', sessionId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' }] : [],
    asks: [{
      requestId: ask.id, askedAt: '2026-11-20T09:00:00.000Z', questions: ask.questions, ...(ask.preview ? { preview: ask.preview } : {}),
      ...(stale ? { stale: { why: 'replied-in-chat', detail: 'You replied in the chat 4m after it was asked.', since: '2026-11-20T09:04:00.000Z' } } : {}),
    }],
  } as unknown as ApiRun
}

function Card({ ask, run }: { ask: ThreadAsk; run?: RunShape }) {
  return (
    <ProjectScopeContext.Provider value={{ projectId: PROJECT, apiBase: `/api/v1/p/${PROJECT}` }}>
      <div className="max-w-2xl">
        <AskCard ask={ask} run={runOf(ask, run)} />
      </div>
    </ProjectScopeContext.Provider>
  )
}

const ask = (id: string, questions: UiAskQuestion[], over: Partial<ThreadAsk> = {}): ThreadAsk =>
  ({ kind: 'ask', id: `ask-${id}`, questions, resolved: false, ...over })

/** The other task the chip names, from the runs index. */
function seedRefs(queryClient: QueryClient) {
  queryClient.setQueryData(workspaceQueryKeys.runsIndex, {
    runs: [{ projectId: PROJECT, id: 'run-design-other', title: 'Rework the sync scheduler', status: 'running', archived: false, createdAt: '2026-11-19T08:00:00.000Z' }],
    referenceStatuses: {}, perProjectLimit: 200, truncated: [],
  })
}

/** Send lands at once; the run's own event would then resolve the card. */
async function askApi({ method, path }: DesignApiRequest): Promise<unknown> {
  if (method === 'GET' && path === `/runs/${RUN_ID}`) return { ...runOf(ask('asset', [layout])), branch: 'cez/7a41c2d9' }
  if (method === 'GET' && path === `/runs/${RUN_ID}/artifacts`) {
    return { artifacts: [{ name: 'settings-layouts.html', kind: 'html', title: 'Settings layouts', size: 2048, updatedAt: '2026-11-20T08:30:00.000Z' }], truncated: false }
  }
  if (method === 'POST' && path === `/runs/${RUN_ID}/messages`) return { ok: true }
  if (method === 'POST' && path === `/runs/${RUN_ID}/continue`) return { ok: true }
  return undefined
}

export default defineScenarios({
  component: 'AskCard',
  tags: ['card', 'chat', 'button', 'form'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api: askApi,
  scenarios: [
    { id: 'single', label: 'One question, one tap', group: 'Asking', render: () => <Card ask={ask('single', [retry])} /> },
    { id: 'multi-question', label: 'Two questions, one Send', group: 'Asking', render: () => <Card ask={ask('multi', [retry, storage])} /> },
    { id: 'multi-select', label: 'Pick several', group: 'Asking', render: () => <Card ask={ask('multi-select', [platforms])} /> },
    { id: 'references', label: 'PR and task chips in the question', group: 'Asking', seed: seedRefs, render: () => <Card ask={ask('refs', [withRefs])} /> },
    { id: 'workflow', label: 'The workflow is asking', group: 'Asking', render: () => <Card ask={ask('workflow', [storage], { fromWorkflow: true })} /> },
    { id: 'release-note', label: 'With a release-note preview', group: 'With a preview', render: () => <Card ask={ask('note', [{ ...storage, header: 'Release note', question: 'Publish this release note?', options: [{ label: 'Publish', description: 'Post it to the draft release.' }, { label: 'Hold', description: 'Keep it as a draft.' }] }], { preview: releaseNote })} /> },
    { id: 'review', label: 'With a review preview', group: 'With a preview', render: () => <Card ask={ask('review', [publishQuestion], { preview: reviewPreview })} /> },
    { id: 'asset', label: 'Options in the task’s design page', group: 'With an asset', render: () => <Card ask={ask('asset', [layout], { assets: [{ file: 'settings-layouts.html', label: 'Design page' }] })} /> },
    { id: 'asset-guessed', label: 'Asset guessed from the task', group: 'With an asset', render: () => <Card ask={ask('asset-guessed', [storage])} /> },
    { id: 'stale', label: 'You replied in the chat instead', group: 'Needs a look', render: () => <Card ask={ask('stale', [retry])} run={{ stale: true }} /> },
    { id: 'resume', label: 'Session ended: the answer resumes it', group: 'Needs a look', render: () => <Card ask={ask('resume', [retry])} run={{ status: 'review' }} /> },
    { id: 'unavailable', label: 'No session to answer into', group: 'Needs a look', render: () => <Card ask={ask('unavailable', [retry])} run={{ status: 'failed', session: false }} /> },
    { id: 'answered', label: 'Answered (picked options)', group: 'Answered', render: () => <Card ask={ask('answered', [retry, platforms], { resolved: true, answer: 'Retry policy: Exponential backoff\nPlatforms: Web, iOS' })} /> },
    { id: 'answered-own-words', label: 'Answered in your own words', group: 'Answered', render: () => <Card ask={ask('own', [retry], { resolved: true, answer: 'Use backoff, but cap the total wait at two minutes.' })} /> },
    {
      id: 'replaced',
      label: 'Replaced by a newer question',
      group: 'Closed',
      render: () => <Card ask={ask('replaced', [retry], { resolved: true, closed: { reason: 'replaced', at: '2026-11-20T09:10:00.000Z', replacedBy: 'ask-newer' } })} />,
    },
    {
      id: 'closed-task-ended',
      label: 'Closed: the task ended',
      group: 'Closed',
      render: () => <Card ask={ask('ended', [retry], { resolved: true, closed: { reason: 'ended', at: '2026-11-20T09:10:00.000Z', detail: 'The task was cancelled.' } })} />,
    },
  ],
})
