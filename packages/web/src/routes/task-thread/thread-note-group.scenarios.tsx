import { defineScenarios } from '../../../design/types'
import { groupThreadItems } from './thread-groups'
import { NoteGroup } from './thread-items'

function group(texts: string[]) {
  const block = groupThreadItems(texts.map((text, index) => ({ kind: 'note' as const, id: `n${index}`, text, tone: 'dim' as const })))[0]
  return block?.kind === 'note-group' ? <NoteGroup group={block} /> : null
}

const closing = [
  'goal achieved — session closed',
  'run finished',
  'worktree kept: it has commits that are not pushed or merged — push or land them and it is removed automatically',
  'worktree slimmed: removed 24 regenerable directories (.turbo, dist) — a rebuild restores them',
]

export default defineScenarios({
  component: 'NoteGroup',
  tags: ['chat', 'status'],
  scenarios: [
    { id: 'closing', label: 'Session closing', render: () => group(closing) },
    {
      id: 'setup',
      label: 'Set up with a warning',
      render: () => group([
        'worktree ready — branch cez/demo1234 (base origin/main)',
        'local "main" diverged from "origin/main" — forking from "origin/main"',
        'run started — workflow "quick-task" (runner: claude)',
      ]),
    },
  ],
})
