import type { AttachmentEntry } from '@open-mercato/cezar-api-client'

import { HeldQuestionsHint, useChatComposer } from '@/components/composer/held-draft'
import { chatDraftKey, writeChatDraft } from '@/lib/chat-drafts'

import { defineScenarios } from '../../../../design/types'
import type { GoalSummary } from './goal-data'
import { GoalReplyBox } from './goal-reply'

// Synthetic fixtures only: a made-up goal in a made-up workspace.
const at = '2026-12-01T10:00:00.000Z'
const goalOf = (id: string, extra: Partial<GoalSummary> = {}): GoalSummary => ({
  id, managerId: 'design-ws', title: 'Widget parser hardening', kind: 'once', status: 'active',
  taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at,
  taskCount: 2, activeTaskCount: 1, waitingTaskCount: 0, routineCount: 0, memoryCount: 0,
  effectiveMergeProposals: 'card',
  ...extra,
})
const keyOf = (id: string) => chatDraftKey.goal('design-ws', id)
const send = (_text: string, _attachments: AttachmentEntry[]) => new Promise<void>((resolve) => setTimeout(resolve, 600))

/** The box as the goal page binds it: the real per-chat draft store, and questions held behind a draft. */
function Preview({ goal, questions = 0 }: { goal: GoalSummary; questions?: number }) {
  const chat = useChatComposer(keyOf(goal.id), questions > 0 ? 'question-1' : undefined)
  return (
    <div className="max-w-[860px] p-4">
      <GoalReplyBox
        goal={goal}
        decisions={[]}
        composer={chat.composer}
        held={chat.hold.held ? <HeldQuestionsHint count={questions} onOpen={chat.hold.open} /> : null}
        onSend={chat.track(send)}
        onReopen={() => {}}
      />
    </div>
  )
}

const draft = (id: string, text: string) => () => writeChatDraft(keyOf(id), text)

export default defineScenarios({
  component: 'GoalReplyBox',
  tags: ['editor', 'chat', 'input'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'typing', label: 'Reply typed', group: 'Open goal', seed: draft('typing', 'Split the tokenizer work into its own task, please.'), render: () => <Preview goal={goalOf('typing')} /> },
    { id: 'blank', label: 'Nothing typed', group: 'Open goal', render: () => <Preview goal={goalOf('blank')} /> },
    { id: 'restored', label: 'Draft restored, a question waiting', group: 'Held draft', seed: draft('restored', 'Before merging, check that the docs build still passes with the new widget lists.'), render: () => <Preview goal={goalOf('restored')} questions={1} /> },
    { id: 'done', label: 'Goal done: Reopen', group: 'Done', render: () => <Preview goal={goalOf('done', { status: 'done', doneAt: at })} /> },
    { id: 'done-routines', label: 'Done, routines paused', group: 'Done', render: () => <Preview goal={goalOf('done-routines', { status: 'done', doneAt: at, routineRefs: [{ kind: 'manager-job', jobId: 'nightly-widget-check', pausedWithGoal: true, linkedAt: at }] })} /> },
  ],
})
