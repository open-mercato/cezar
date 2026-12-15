import type { QueryClient } from '@tanstack/react-query'
import { z } from 'zod'

import { runReferenceQuery, ScopedRunReferences } from '@/api/new-view-runs'
import { workspaceQueryKeys } from '@/api/queries'
import {
  DESIGN_PROJECT,
  DESIGN_REPO,
  referenceStatusApi,
  seedReferenceStatuses,
} from '@/components/reference-chip.scenarios'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'
import { ChatMessageBody } from './chat-message-body'
import { managerReferences, parseChatMessage, REFERENCE_TOKEN } from './chat-message-parser'
import { ManagerProjectsContext } from './chat-reference-scope'

const PROJECTS = [{ id: DESIGN_PROJECT, name: 'widget', repoUrl: DESIGN_REPO }]

const RUNS = [
  { id: 'run-design-01', title: 'Speed up the widget parser', status: 'running', prNumber: 20101 },
  { id: 'run-design-02', title: 'Split the widget tokenizer into streaming stages', status: 'review', prNumber: 20109 },
  { id: 'run-design-03', title: 'Upgrade the widget renderer', status: 'failed', prNumber: 20103 },
].map((run) => ({
  projectId: DESIGN_PROJECT,
  archived: false,
  createdAt: '2026-12-14T09:00:00.000Z',
  lastActivityAt: '2026-12-14T09:30:00.000Z',
  workflow: 'quick-task',
  pullRequestUrl: `${DESIGN_REPO}/pull/${run.prNumber}`,
  diffStat: { files: 4, additions: 128, deletions: 37 },
  ...run,
}))

const runsFor = (target: { runId?: string | null; pr?: string | null }) =>
  RUNS.filter((run) => (target.runId ? run.id === target.runId : String(run.prNumber) === target.pr))

const dataSchema = z.object({
  text: z.string(),
  user: z.boolean().optional(),
  taskCards: z.boolean().optional(),
})
type Data = z.infer<typeof dataSchema>

/** Seeds projects, every run a marker names and the statuses its chips ask for. */
function seed(queryClient: QueryClient, data: Data): void {
  queryClient.setQueryData(workspaceQueryKeys.projects, { projects: PROJECTS })
  for (const run of RUNS) {
    queryClient.setQueryData(runReferenceQuery(DESIGN_PROJECT, { runId: run.id }).queryKey, { runs: [run] })
  }
  for (const match of data.text.matchAll(REFERENCE_TOKEN)) {
    if (match[1] === 'pr') queryClient.setQueryData(runReferenceQuery(DESIGN_PROJECT, { pr: match[3]! }).queryKey, { runs: runsFor({ pr: match[3]! }) })
  }
  const refs = managerReferences(parseChatMessage(data.text, [], PROJECTS, { user: data.user ?? false, taskCards: data.taskCards ?? true }))
  const pick = (kind: 'PR' | 'Issue') => refs.filter((ref) => ref.kind === kind).map((ref) => ref.number)
  seedReferenceStatuses(queryClient, DESIGN_PROJECT, pick('PR'), pick('Issue'))
  // The scoped PR lookups a bare or URL reference makes.
  for (const pr of pick('PR')) {
    queryClient.setQueryData(runReferenceQuery(DESIGN_PROJECT, { pr: String(pr) }).queryKey, { runs: runsFor({ pr: String(pr) }) })
  }
}

function api(request: DesignApiRequest): unknown {
  if (request.path === '/workspace/new-view/run-reference') {
    return { runs: runsFor({ runId: request.query.get('runId'), pr: request.query.get('pr') }) }
  }
  if (request.path === '/workspace/projects') return { projects: PROJECTS }
  return referenceStatusApi(request)
}

const REPLY = `Both PRs are up: [[pr:${DESIGN_PROJECT}/20101]] is ready to merge and [[pr:${DESIGN_PROJECT}/20103]] still has failing checks. Issue #12 stays open until the renderer split lands.

| PR | State |
| --- | --- |
| [[pr:${DESIGN_PROJECT}/20105]] | merged |
| [[pr:${DESIGN_PROJECT}/20102]] | checks running |`

export default defineScenarios<Data>({
  component: 'ChatMessageBody',
  tags: ['chat', 'markdown', 'badge'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  controls: {
    schema: dataSchema,
    seed,
    render: (data) => (
      <ScopedRunReferences.Provider value>
        <ManagerProjectsContext.Provider value={PROJECTS}>
          <div className="p-4 text-sm">
            <ChatMessageBody text={data.text} user={data.user ?? false} taskCards={data.taskCards ?? true} />
          </div>
        </ManagerProjectsContext.Provider>
      </ScopedRunReferences.Provider>
    ),
  },
  scenarios: [
    { id: 'reply', label: 'Manager reply with PR chips and a table', group: 'References', data: { text: REPLY } },
    {
      id: 'bare-and-urls',
      label: 'Bare numbers and GitHub URLs',
      group: 'References',
      data: { text: `Merged #20105, reverted ${DESIGN_REPO}/pull/20107 and closed ${DESIGN_REPO}/issues/14 as not planned. Draft #20106 waits on review.` },
    },
    {
      id: 'conflict',
      label: 'Conflicting PR in a sentence',
      group: 'References',
      data: { text: `[[pr:${DESIGN_PROJECT}/20109]] conflicts with main after the tokenizer change; want me to rebase it?` },
    },
    {
      id: 'task-in-sentence',
      label: 'Task marker inside a sentence',
      group: 'Tasks',
      data: { text: `I started [[task:${DESIGN_PROJECT}/run-design-01]] and will report back when its checks finish.`, taskCards: false },
    },
    {
      id: 'task-cards',
      label: 'Task lines become cards',
      group: 'Tasks',
      data: { text: `Started two tasks:\n\n[[task:${DESIGN_PROJECT}/run-design-02]]\n\n[[task:${DESIGN_PROJECT}/run-design-03]]` },
    },
    {
      id: 'long-title',
      label: 'Long text and long link',
      group: 'Long text',
      data: {
        text: `The refactor of the recursive-descent widget expression parser so nested groups stop overflowing the call stack is in [[pr:${DESIGN_PROJECT}/20101]]; the failing job is https://github.com/acme/widget/actions/runs/1234567890/job/9876543210?pr=20101#step:7:142`,
      },
    },
    { id: 'user', label: 'User message with a reference', group: 'User', data: { text: 'Can you rebase #20109?\nIt conflicts after #20105 merged.', user: true } },
  ],
})
