import type { ManagerMessage } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'

import { workspaceQueryKeys } from '@/api/queries'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'
import { ManagerMessageRow } from './manager-message'

// Synthetic workspace, project, tasks and messages only.
const PROJECT = 'widget'
const ORIGIN = { id: 'design-manager', name: 'Release desk' }
const AT = '2026-12-01T10:00:00.000Z'
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>

const RUNS = [
  { id: 'run-sync', title: 'Add retries to widget sync', status: 'running', minutes: 4, diffStat: { adds: 128, dels: 14, files: 6 } },
  { id: 'run-badge', title: 'Fix badge spacing on the order summary', status: 'review', minutes: 30, diffStat: { adds: 9, dels: 3, files: 1 } },
  { id: 'run-bundler', title: 'Migrate the sprocket build to the new bundler', status: 'failed', minutes: 55 },
  { id: 'run-cache', title: 'Choose a cache for the gadget API', status: 'waiting', minutes: 8 },
] as const

function seed(queryClient: QueryClient) {
  queryClient.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: PROJECT, name: 'widget', root: '/work/widget', repoUrl: 'https://github.com/acme/widget', status: 'ok' }] })
  queryClient.setQueryData(workspaceQueryKeys.runsIndex, {
    runs: RUNS.map(({ minutes, ...run }) => ({ projectId: PROJECT, archived: false, createdAt: ago(minutes + 30), lastActivityAt: ago(minutes), workflow: 'quick-task', ...run })),
    referenceStatuses: {}, perProjectLimit: 200, truncated: [],
  })
}

const assistant = (id: string, over: Partial<Assistant>): Assistant => ({
  id, seq: 1, at: AT, kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [], ...over,
})

const MESSAGES: Record<string, ManagerMessage> = {
  status: assistant('status', {
    text: `Here is where the release stands:\n\n[[task:${PROJECT}/run-sync]]\n\n[[task:${PROJECT}/run-badge]]\n\nThe sync retries are still running; the badge fix is ready for your review.`,
  }),
  watch: assistant('watch', {
    turn: 'watch', important: true, headline: 'A task failed',
    text: `The bundler migration failed on the type check.\n\n[[task:${PROJECT}/run-bundler]]`,
  }),
  taskReport: assistant('report', {
    turn: 'watch',
    taskReport: { projectId: PROJECT, runId: 'run-badge', state: 'review', title: 'Fix badge spacing on the order summary' },
    text: `[[task:${PROJECT}/run-badge]]\n\nThe badge now sits on the baseline at every width; one snapshot was updated.`,
  }),
  taskReportGoal: assistant('report-goal', {
    turn: 'watch',
    taskReport: { projectId: PROJECT, runId: 'run-cache', state: 'needs-you', title: 'Choose a cache for the gadget API', goal: { id: 'goal-gadget', title: 'Faster gadget API' } },
    text: `[[task:${PROJECT}/run-cache]] needs your answer on which cache to use.`,
  }),
  taskWaitQuiet: assistant('report-wait', {
    turn: 'watch',
    taskReport: { projectId: PROJECT, runId: 'run-cache', state: 'needs-you', title: 'Choose a cache for the gadget API' },
    text: `[[task:${PROJECT}/run-cache]]\n\n**Waiting: its turn ended without a question for you.**\n\nI'll wait until the sync task pushes, then compare both caches.`,
  }),
  taskQuestion: assistant('report-question', {
    turn: 'watch', important: true, headline: 'Choose a cache for the gadget API: needs you (Which cache should the gadget API use?)',
    taskReport: { projectId: PROJECT, runId: 'run-cache', state: 'needs-you', title: 'Choose a cache for the gadget API' },
    text: `[[task:${PROJECT}/run-cache]]\n\n**Needs you: Which cache should the gadget API use?**`,
    ask: {
      about: [{ task: `${PROJECT}/run-cache`, ask: 'cache-choice' }],
      questions: [{ header: 'Cache', question: 'Which cache should the gadget API use?', options: [{ label: 'In-memory LRU', description: 'Per process, no new service.' }, { label: 'Redis', description: 'Shared across instances.' }] }],
    },
  }),
  taskReportLong: assistant('report-long', {
    turn: 'watch',
    taskReport: { projectId: PROJECT, runId: 'run-sync', state: 'done' },
    text: [`[[task:${PROJECT}/run-sync]]`, '', ...Array.from({ length: 14 }, (_, i) => `- Step ${i + 1}: adjusted the widget sync client and its tests for case ${i + 1}.`)].join('\n'),
  }),
  taskNotify: assistant('task-notify:sync', {
    turn: 'watch',
    taskNotify: { projectId: PROJECT, runId: 'run-sync', kind: 'ready-for-merge', pr: 4821, head: 'a1b2c3d4' },
    text: `[[task:${PROJECT}/run-sync]]\n\n**Ready for merge: [[pr:${PROJECT}/4821]] at head a1b2c3d4** (still running)`,
  }),
  taskNotifyGoal: assistant('task-notify:cache', {
    turn: 'watch', important: true, headline: 'Choose a cache for the gadget API: needs a decision',
    taskNotify: { projectId: PROJECT, runId: 'run-cache', kind: 'needs-decision', goal: { id: 'goal-gadget', title: 'Faster gadget API' } },
    text: '"Choose a cache for the gadget API" needs a decision: the update is in the goal chat "Faster gadget API".',
  }),
  prWatch: assistant('pr-watch:green', {
    turn: 'watch',
    prWatch: { projectId: PROJECT, watchId: 'w1', pr: 4822, conditions: ['ci-green', 'mergeable'], head: 'c0ffee00c0ffee00' },
    text: `[[pr:${PROJECT}/4822]]\n\n**CI green, Mergeable** at head c0ffee00c0ff`,
  }),
  prWatchEnded: assistant('pr-watch:merged', {
    turn: 'watch',
    prWatch: { projectId: PROJECT, watchId: 'w2', pr: 4823, conditions: ['merged-or-closed'], head: 'facade00facade00', ended: 'merged' },
    text: `[[pr:${PROJECT}/4823]]\n\n**Merged or closed** at head facade00faca (merged: the watch ended)`,
  }),
  question: assistant('question', {
    text: 'Before I start the cache task I need one decision.',
    ask: {
      id: 'cache-choice',
      questions: [{
        header: 'Cache', question: `Which cache should [[task:${PROJECT}/run-cache]] use?`,
        options: [{ label: 'In-memory LRU', description: 'Per process, no new service.' }, { label: 'Redis', description: 'Shared across instances.' }],
      }],
    },
  }),
  answered: assistant('answered', {
    text: 'Before I start the cache task I need one decision.',
    ask: { id: 'cache-answered', questions: [{ header: 'Cache', question: 'Which cache should the gadget API use?', options: [{ label: 'In-memory LRU' }, { label: 'Redis' }] }] },
    askAnswer: 'Cache: Redis',
  }),
  checkFailed: assistant('check-failed', { turn: 'watch', error: 'widget-agent exited with code 1: usage limit reached', text: '' }),
  chatError: assistant('chat-error', { error: 'The agent stopped before it answered.', text: '' }),
  thinking: assistant('thinking', { streaming: true, text: '' }),
  user: { id: 'user', seq: 1, at: AT, kind: 'user', text: `How is the release going? Anything blocking [[pr:${PROJECT}/4821]]?` },
  notice: { id: 'notice', seq: 1, at: AT, kind: 'notice', text: 'Watching widget every 15 minutes' },
  // Goal opening variant B: the request where it was said, then the summary in its fixed shape.
  openingRequest: { id: 'opening-request', seq: 1, at: AT, kind: 'user', text: 'Can we email team leads every Monday with last week’s merged PRs and anything still blocked? Keep it to one screen.', via: 'the workspace chat' },
  openingSummary: assistant('opening-brief:design', {
    text: [
      '**Goal:** Team leads get a short Monday email with last week’s merged PRs and open blockers.',
      '**Plan**\n1. Collect merged PRs and open blockers per team\n2. Draft the email template\n3. Send you a test digest',
      '**I’ll ask you to**\n- Approve the test email before it goes out',
      '**Done when**\n- Leads receive it every Monday at 08:00',
      'Started “Collect weekly PR and blocker data”. I’ll report back here when it settles, or sooner if a decision comes up.',
    ].join('\n\n'),
  }),
}

const opening = () => (
  <div className="flex max-w-3xl flex-col gap-5">
    <ManagerMessageRow message={MESSAGES.openingRequest!} origin={ORIGIN} onDecide={async () => {}} />
    <ManagerMessageRow message={MESSAGES.openingSummary!} origin={ORIGIN} onDecide={async () => {}} />
  </div>
)

const row = (key: keyof typeof MESSAGES, retry = false) => (
  <div className="max-w-3xl">
    <ManagerMessageRow message={MESSAGES[key]!} origin={ORIGIN} onDecide={async () => {}} {...(retry ? { onRetry: () => {} } : {})} />
  </div>
)

/** Answers and retries land at once; the chat's own refetch would then show the result. */
async function messageApi({ method }: DesignApiRequest): Promise<unknown> {
  return method === 'POST' ? { ok: true } : undefined
}

export default defineScenarios({
  component: 'ManagerMessageRow',
  tags: ['chat', 'card', 'status', 'markdown'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api: messageApi,
  scenarios: [
    { id: 'status-cards', label: 'Reply with task status cards', group: 'Task cards', seed, render: () => row('status') },
    { id: 'task-report', label: 'Task update: ready for review', group: 'Task cards', seed, render: () => row('taskReport') },
    { id: 'task-report-goal', label: 'Task update filed in a goal', group: 'Task cards', seed, render: () => row('taskReportGoal') },
    { id: 'task-wait-quiet', label: 'Task waiting on its manager, quiet', group: 'Task cards', seed, render: () => row('taskWaitQuiet') },
    { id: 'task-question', label: 'Task question, answerable here', group: 'Task cards', seed, render: () => row('taskQuestion') },
    { id: 'task-report-long', label: 'Long task update, clamped', group: 'Task cards', seed, render: () => row('taskReportLong') },
    { id: 'task-notify', label: 'Task notify while running', group: 'Task cards', seed, render: () => row('taskNotify') },
    { id: 'task-notify-goal', label: 'Task notify pointing to a goal', group: 'Task cards', seed, render: () => row('taskNotifyGoal') },
    { id: 'pr-watch', label: 'PR watch: CI green and mergeable', group: 'Task cards', seed, render: () => row('prWatch') },
    { id: 'pr-watch-ended', label: 'PR watch ended on merge', group: 'Task cards', seed, render: () => row('prWatchEnded') },
    { id: 'watch-important', label: 'Important watch check', group: 'Task cards', seed, render: () => row('watch') },
    { id: 'question', label: 'Question card', group: 'Questions', seed, render: () => row('question') },
    { id: 'answered', label: 'Answered question', group: 'Questions', seed, render: () => row('answered') },
    { id: 'user', label: 'Your message', group: 'Conversation', seed, render: () => row('user') },
    { id: 'notice', label: 'Notice line', group: 'Conversation', seed, render: () => row('notice') },
    { id: 'goal-opening', label: 'New goal: request and opening summary', group: 'Conversation', seed, render: opening },
    { id: 'thinking', label: 'Thinking…', group: 'Conversation', seed, render: () => row('thinking') },
    { id: 'check-failed', label: 'Watch check failed', group: 'Errors', seed, render: () => row('checkFailed') },
    { id: 'chat-error', label: 'Reply failed, try again', group: 'Errors', seed, render: () => row('chatError', true) },
  ],
})
