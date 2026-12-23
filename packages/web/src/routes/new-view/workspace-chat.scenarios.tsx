import { useRef } from 'react'

import type { ComposerHandle } from '@/components/composer/composer'
import { HeldQuestionsHint, useChatComposer } from '@/components/composer/held-draft'
import { chatDraftKey, writeChatDraft } from '@/lib/chat-drafts'

import { defineScenarios } from '../../../design/types'
import { WorkspaceComposer, WORKSPACE_CHAT_HINT } from './workspace-chat'

// Synthetic fixtures only: a made-up workspace.
const keyOf = (id: string) => chatDraftKey.workspace(`design-${id}`)
const PLACEHOLDER = 'Tell me what you need: new work, a bug, a follow-up, or that something is finished or no longer wanted'

/** The workspace chat's reply box with the real per-chat draft store (as `WorkspaceChat` binds it). */
function Preview({ id, questions = 0, proposal = false }: { id: string; questions?: number; proposal?: boolean }) {
  const chat = useChatComposer(keyOf(id), questions > 0 ? 'proposal-1' : undefined)
  const ref = useRef<ComposerHandle>(null)
  const send = chat.track(() => new Promise<void>((resolve) => setTimeout(resolve, 600)))
  return (
    <div className="max-w-[860px] p-4">
      {proposal ? (
        <WorkspaceComposer composerRef={ref} placeholder="Or say something else…" label="Say something else" chat={chat.composer} onSend={send} compact />
      ) : (
        <WorkspaceComposer
          composerRef={ref}
          label="Tell the workspace what you need"
          placeholder={PLACEHOLDER}
          hint={WORKSPACE_CHAT_HINT}
          chat={chat.composer}
          held={chat.hold.held ? <HeldQuestionsHint count={questions} onOpen={chat.hold.open} /> : null}
          onSend={send}
        />
      )}
    </div>
  )
}

const draft = (id: string, text: string) => () => writeChatDraft(keyOf(id), text)

export default defineScenarios({
  component: 'WorkspaceComposer',
  tags: ['editor', 'chat', 'input'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'typing', label: 'Request typed', group: 'Ready', seed: draft('typing', 'The widget docs page 404s since the last release; can someone look?'), render: () => <Preview id="typing" /> },
    { id: 'blank', label: 'Nothing typed', group: 'Ready', render: () => <Preview id="blank" /> },
    { id: 'held', label: 'Draft restored, proposals waiting', group: 'Held draft', seed: draft('held', 'Also drop the old widget exporter, nobody uses it.'), render: () => <Preview id="held" questions={2} /> },
    { id: 'proposal-reply', label: 'Inside a proposal: say something else', group: 'Proposal open', render: () => <Preview id="proposal" proposal /> },
  ],
})
