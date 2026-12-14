import { referenceStatusSchema, type ApiRun, type ReferenceStatus } from '@open-mercato/cezar-api-client'
import { useEffect, useRef, type ReactNode } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { z } from 'zod'

import { queryKeys } from '@/api/queries'

import { TaskReferenceChip } from '@/components/reference-conflict-action'
import { ReferenceOverflow } from '@/components/reference-overflow'
import { ReferenceStatusProvider } from '@/components/reference-status'

import { defineScenarios, type DesignApiRequest } from '../../design/types'
import { ReferenceChip } from './reference-chip'

export const DESIGN_PROJECT = 'widget'
export const DESIGN_REPO = 'https://github.com/acme/widget'

/** Synthetic forge answers, by number, for the `/github/ref-status` batch every provider asks. */
export const DESIGN_STATUSES: Record<number, ReferenceStatus> = {
  20101: 'ready',
  20102: 'checks-pending',
  20103: 'checks-failing',
  20104: 'review-required',
  20105: 'merged',
  20106: 'draft',
  20107: 'closed',
  20108: 'changes-requested',
  12: 'open',
  13: 'completed',
  14: 'not-planned',
}
export const DESIGN_CONFLICTS = [20109]

/** Answers the reference-status batch like the server: each asked number in its REAL bucket
 *  (synthetic PRs are 100+, issues below), whichever kind the cockpit guessed. */
export function referenceStatusApi({ method, path, query }: DesignApiRequest): unknown {
  if (method !== 'GET' || path !== '/github/ref-status') return undefined
  const asked = ['prs', 'issues'].flatMap((key) => (query.get(key) ?? '').split(',').filter(Boolean).map(Number))
  const prs: Record<number, ReferenceStatus> = {}
  const issues: Record<number, ReferenceStatus> = {}
  for (const n of asked) {
    const status = DESIGN_STATUSES[n] ?? (DESIGN_CONFLICTS.includes(n) ? 'review-required' : undefined)
    if (status) (n >= 100 ? prs : issues)[n] = status
  }
  return { available: true, prs, issues, conflicts: DESIGN_CONFLICTS.filter((n) => asked.includes(n)), recheckAfterMs: null }
}

/** Seeds the batch a provider asks for, so chips are coloured on first paint (numbers ascending). */
export function seedReferenceStatuses(queryClient: QueryClient, projectId: string, prs: number[], issues: number[] = []): void {
  const sortedPrs = [...prs].sort((a, b) => a - b)
  const sortedIssues = [...issues].sort((a, b) => a - b)
  const query = new URLSearchParams()
  if (sortedPrs.length) query.set('prs', sortedPrs.join(','))
  if (sortedIssues.length) query.set('issues', sortedIssues.join(','))
  const answer = referenceStatusApi({ method: 'GET', path: '/github/ref-status', query, headers: new Headers(), body: undefined })
  queryClient.setQueryData(queryKeys.githubRefStatus(projectId, sortedPrs, sortedIssues), answer)
}

const chipSchema = z.object({
  kind: z.enum(['PR', 'Issue']),
  number: z.number().int().positive().optional(),
  status: referenceStatusSchema.optional(),
  conflicting: z.boolean().optional(),
  compact: z.boolean().optional(),
  linked: z.boolean(),
  taskTitle: z.string(),
  /** Text around the chip, to see it inline; empty renders the chip alone. */
  sentence: z.string().optional(),
})
type ChipData = z.infer<typeof chipSchema>

const TITLE = 'Speed up the widget parser'
const LONG_TITLE =
  'Refactor the recursive-descent widget expression parser so nested groups stop overflowing the call stack on malformed input'

function chip(data: Partial<ChipData> & Pick<ChipData, 'kind'>): ChipData {
  return { linked: true, taskTitle: TITLE, ...data }
}

function renderChip(data: ChipData): ReactNode {
  const url = data.linked && data.number ? `${DESIGN_REPO}/${data.kind === 'PR' ? 'pull' : 'issues'}/${data.number}` : undefined
  const node = (
    <ReferenceChip
      reference={{ kind: data.kind, ...(data.number ? { number: data.number } : {}), ...(url ? { url } : {}) }}
      taskTitle={data.taskTitle}
      lookupStatus={false}
      {...(data.status ? { status: data.status } : {})}
      {...(data.conflicting !== undefined ? { conflicting: data.conflicting } : {})}
      compact={data.compact ?? false}
      className="align-middle"
    />
  )
  if (!data.sentence) return <div className="p-4">{node}</div>
  const [before, after] = data.sentence.split('{chip}')
  return (
    <p className="p-4 text-sm leading-6 text-foreground">
      {before}
      {node}
      {after}
    </p>
  )
}

/** Focuses the chip once mounted, which opens its status card the way a keyboard user sees it. */
function FocusChipOnMount({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const id = setTimeout(() => ref.current?.querySelector<HTMLElement>('[data-slot="pr-chip"], [data-slot="issue-chip"]')?.focus(), 50)
    return () => clearTimeout(id)
  }, [])
  return <div ref={ref} className="min-h-48 pt-36">{children}</div>
}

const multiPrRun = {
  id: 'run-design-01',
  title: 'Split the widget tokenizer into streaming stages',
  status: 'review',
  prRefs: [
    { number: 20109, url: `${DESIGN_REPO}/pull/20109`, origin: 'created' },
    { number: 20105, url: `${DESIGN_REPO}/pull/20105`, origin: 'created' },
    { number: 20103, url: `${DESIGN_REPO}/pull/20103`, origin: 'derived' },
  ],
} as unknown as ApiRun

export default defineScenarios<ChipData>({
  component: 'ReferenceChip',
  tags: ['badge', 'status', 'popover'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api: referenceStatusApi,
  controls: { schema: chipSchema, render: renderChip },
  scenarios: [
    { id: 'pr-ready', label: 'PR ready to merge (checks passing)', group: 'Pull requests', data: chip({ kind: 'PR', number: 20101, status: 'ready' }) },
    { id: 'pr-review-required', label: 'PR open, review required', group: 'Pull requests', data: chip({ kind: 'PR', number: 20104, status: 'review-required' }) },
    { id: 'pr-draft', label: 'PR draft', group: 'Pull requests', data: chip({ kind: 'PR', number: 20106, status: 'draft' }) },
    { id: 'pr-changes-requested', label: 'PR changes requested', group: 'Pull requests', data: chip({ kind: 'PR', number: 20108, status: 'changes-requested' }) },
    { id: 'pr-merged', label: 'PR merged', group: 'Pull requests', data: chip({ kind: 'PR', number: 20105, status: 'merged' }) },
    { id: 'pr-closed', label: 'PR closed', group: 'Pull requests', data: chip({ kind: 'PR', number: 20107, status: 'closed' }) },
    { id: 'checks-pending', label: 'Checks running', group: 'Checks', data: chip({ kind: 'PR', number: 20102, status: 'checks-pending' }) },
    { id: 'checks-failing', label: 'Checks failing', group: 'Checks', data: chip({ kind: 'PR', number: 20103, status: 'checks-failing' }) },
    { id: 'conflicting', label: 'Conflicting PR', group: 'Conflicts', data: chip({ kind: 'PR', number: 20109, status: 'review-required', conflicting: true }) },
    { id: 'conflicting-ready', label: 'Conflicting over a green PR', group: 'Conflicts', data: chip({ kind: 'PR', number: 20110, status: 'ready', conflicting: true }) },
    { id: 'issue-open', label: 'Issue open', group: 'Issues', data: chip({ kind: 'Issue', number: 12, status: 'open' }) },
    { id: 'issue-completed', label: 'Issue completed', group: 'Issues', data: chip({ kind: 'Issue', number: 13, status: 'completed' }) },
    { id: 'issue-not-planned', label: 'Issue closed as not planned', group: 'Issues', data: chip({ kind: 'Issue', number: 14, status: 'not-planned' }) },
    { id: 'no-status', label: 'No status known (neutral link)', group: 'Unknown & inert', data: chip({ kind: 'PR', number: 4021 }) },
    { id: 'inert', label: 'No link (inert text)', group: 'Unknown & inert', data: chip({ kind: 'Issue', number: 77, linked: false }) },
    { id: 'no-number', label: 'URL without a number', group: 'Unknown & inert', data: chip({ kind: 'PR', linked: false }) },
    { id: 'compact', label: 'Compact sidebar chip', group: 'Compact & inline', data: chip({ kind: 'Issue', number: 13, status: 'completed', compact: true }) },
    {
      id: 'inline-long-title',
      label: 'Inline in a long sentence',
      group: 'Compact & inline',
      data: chip({
        kind: 'PR',
        number: 1048576,
        status: 'checks-failing',
        taskTitle: LONG_TITLE,
        sentence: `The follow-up for ${LONG_TITLE.toLowerCase()} is {chip}, which still needs a green build before review.`,
      }),
    },
    {
      id: 'status-card',
      label: 'Status card open (conflict)',
      group: 'Status card',
      render: () => (
        <FocusChipOnMount>
          <div className="px-4">
            <ReferenceChip
              reference={{ kind: 'PR', number: 20109, url: 'https://github.com/acme-platform-engineering/widgets-monorepo-experimental/pull/20109' }}
              taskTitle={LONG_TITLE}
              lookupStatus={false}
              status="ready"
              conflicting
            />
          </div>
        </FocusChipOnMount>
      ),
    },
    {
      id: 'task-chip-overflow',
      label: 'Task chip with +N more PRs',
      group: 'Task chips',
      seed: (queryClient) => seedReferenceStatuses(queryClient, DESIGN_PROJECT, [20109, 20105, 20103]),
      render: () => (
        <div className="p-4">
          <ReferenceStatusProvider projectId={DESIGN_PROJECT} requests={[20109, 20105, 20103].map((number) => ({ projectId: DESIGN_PROJECT, kind: 'PR' as const, number }))}>
            <TaskReferenceChip run={multiPrRun} reference={{ kind: 'PR', number: 20109, url: `${DESIGN_REPO}/pull/20109` }} />
          </ReferenceStatusProvider>
        </div>
      ),
    },
    {
      id: 'overflow-list',
      label: 'Overflow +N on its own',
      group: 'Task chips',
      render: () => (
        <div className="flex items-center gap-1 p-4">
          <ReferenceChip reference={{ kind: 'PR', number: 20101, url: `${DESIGN_REPO}/pull/20101` }} taskTitle={TITLE} lookupStatus={false} status="ready" />
          <ReferenceOverflow
            references={[
              { kind: 'PR', number: 20101, url: `${DESIGN_REPO}/pull/20101` },
              { kind: 'PR', number: 20105, url: `${DESIGN_REPO}/pull/20105` },
              { kind: 'Issue', number: 12, url: `${DESIGN_REPO}/issues/12` },
            ]}
            taskTitle={TITLE}
            hidden={2}
          />
        </div>
      ),
    },
  ],
})
