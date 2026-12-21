import { DESIGN_PROJECT, referenceStatusApi, seedReferenceStatuses } from '@/components/reference-chip.scenarios'

import { defineScenarios } from '../../../../design/types'
import { NewViewPhoneProvider } from '../new-view-shell'
import type { GoalTask } from './goal-data'
import { GoalScopeContext } from './goal-panel'
import type { Decision } from './goal-reply'
import { GoalReplyLine } from './goal-reply-line'

// Synthetic pull request, task and reason only.
const PR = 20101
const at = '2026-12-04T09:00:00.000Z'
const merge = (extra: Record<string, unknown> = {}): Decision => ({
  id: 'merge-card', seq: 1, at, kind: 'action', status: 'pending',
  reason: 'Two reviews approved, every finding fixed, CI green at a1b2c3d.',
  action: { type: 'merge-pr', projectId: DESIGN_PROJECT, number: PR, title: 'Show widget runs as timed rows in the gadget list', method: 'squash', headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' },
  ...extra,
}) as unknown as Decision
const task = {
  projectId: DESIGN_PROJECT, runId: 'a1', linkedAt: at, title: 'Show widget runs as timed rows', status: 'review', taskState: 'waiting_on_you',
  workflow: 'quick-task', lastActivityAt: at, createdAt: at, prNumber: PR, prUrl: `https://example.test/acme/widget/pull/${PR}`,
} as GoalTask

function Card({ decision, phone = true }: { decision: Decision; phone?: boolean }) {
  return (
    <NewViewPhoneProvider value={phone}>
      <GoalScopeContext.Provider value={{ workspaceId: 'acme', goalId: 'goal-1' }}>
        <div className="mx-auto w-full max-w-3xl p-2">
          <GoalReplyLine decision={decision} position={1} total={1} tasks={[task]} ownerId="acme" draftKey="design:merge-card"
            onDecide={() => new Promise(() => {})} onAnswerSplit={async () => undefined} onAnswerAsk={async () => undefined}
            onSkipAsk={() => undefined} onSend={async () => undefined} />
        </div>
      </GoalScopeContext.Provider>
    </NewViewPhoneProvider>
  )
}

const seed = (queryClient: Parameters<typeof seedReferenceStatuses>[0]) => seedReferenceStatuses(queryClient, DESIGN_PROJECT, [PR])

export default defineScenarios({
  component: 'GoalReplyLine',
  tags: ['card', 'button', 'form'],
  widths: [375, 1280],
  themes: ['dark'],
  api: referenceStatusApi,
  scenarios: [
    { id: 'merge', label: 'Merge proposed', group: 'Propose merge', seed, render: () => <Card decision={merge()} /> },
    { id: 'merging', label: 'Merging', group: 'Propose merge', seed, render: () => <Card decision={merge({ status: 'running' })} /> },
    { id: 'refused', label: 'GitHub refused', group: 'Propose merge', seed, render: () => <Card decision={merge({ mergeError: { reason: 'Blocked: a review is required.', at } })} /> },
  ],
})
