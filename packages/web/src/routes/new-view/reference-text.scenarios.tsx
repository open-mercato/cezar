import type { QueryClient } from '@tanstack/react-query'
import { z } from 'zod'

import { runReferenceQuery } from '@/api/new-view-runs'
import {
  DESIGN_PROJECT,
  DESIGN_REPO,
  referenceStatusApi,
  seedReferenceStatuses,
} from '@/components/reference-chip.scenarios'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'
import { ReferenceText } from './reference-text'

/** PR numbers some task of the workspace opened: a bare `#N` becomes a chip only for these. */
const OPENED = [20101, 20103, 20105, 20109]

const dataSchema = z.object({ text: z.string(), about: z.string() })
type Data = z.infer<typeof dataSchema>

const REFERENCE = /(?:\b(PRs?|pull requests?|issues?)\s+)?(?<![\w/#&[])#(\d{1,7})\b|\b(PRs?|pull requests?|issues?)\s+(\d{1,7})\b/gi

function runsFor(pr: number) {
  return OPENED.includes(pr)
    ? [{ projectId: DESIGN_PROJECT, id: `run-${pr}`, title: `Widget task ${pr}`, status: 'review', archived: false, createdAt: '2026-12-01T10:00:00.000Z', workflow: 'quick-task', prNumber: pr, prUrl: `${DESIGN_REPO}/pull/${pr}` }]
    : []
}

/** Seeds the run lookups and statuses `ReferenceText` asks for, so chips paint on first render. */
function seed(queryClient: QueryClient, { text }: Data): void {
  const prs = new Set<number>()
  const issues = new Set<number>()
  for (const match of text.matchAll(REFERENCE)) {
    const word = match[1] ?? match[3]
    const number = Number(match[2] ?? match[4])
    if (word && /^issue/i.test(word)) issues.add(number)
    else {
      queryClient.setQueryData(runReferenceQuery(DESIGN_PROJECT, { pr: String(number) }).queryKey, { runs: runsFor(number) })
      if (word || OPENED.includes(number)) prs.add(number)
    }
  }
  seedReferenceStatuses(queryClient, DESIGN_PROJECT, [...prs], [...issues])
}

function api(request: DesignApiRequest): unknown {
  if (request.path === '/workspace/new-view/run-reference') return { runs: runsFor(Number(request.query.get('pr'))) }
  return referenceStatusApi(request)
}

const ABOUT = 'Widget parser goal'

export default defineScenarios<Data>({
  component: 'ReferenceText',
  tags: ['badge', 'status'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  controls: {
    schema: dataSchema,
    seed,
    render: (data) => (
      <p className="p-4 text-sm leading-6 text-foreground">
        <ReferenceText text={data.text} projectIds={[DESIGN_PROJECT]} about={data.about} />
      </p>
    ),
  },
  scenarios: [
    { id: 'headline', label: 'Headline with PR and issue', group: 'Inline chips', data: { text: 'Ship #20101 and close issue #12 before Friday', about: ABOUT } },
    { id: 'pr-words', label: 'PR and pull request spellings', group: 'Inline chips', data: { text: 'PR #20105 merged; pull request 20103 still failing checks', about: ABOUT } },
    { id: 'conflict', label: 'Conflicting PR in a sentence', group: 'Inline chips', data: { text: 'Rebase #20109 onto main, it conflicts with the tokenizer change', about: ABOUT } },
    { id: 'unresolved', label: 'Bare number no task opened stays text', group: 'Plain text', data: { text: 'Compare #24242 with the old exporter — no chip, only words', about: ABOUT } },
    {
      id: 'long',
      label: 'Long headline wrapping at 375',
      group: 'Long text',
      data: {
        text: 'Refactor the recursive-descent widget expression parser (#20101, #20103 and #20105) so nested groups stop overflowing the call stack, then close issue #13 and issue #14 once the renderer split lands',
        about: ABOUT,
      },
    },
  ],
})
