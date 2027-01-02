import { ChatMessageBody } from '@/components/chat/chat-message-body'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { actionTitle } from '@/lib/managers'
import type { DecideGoalCompletionInput, ManagerMessage } from '@open-mercato/cezar-api-client'

type CompletionAction = Extract<Extract<ManagerMessage, { kind: 'action' }>['action'], { type: 'complete-goal' }>
type CompletionMessage = Extract<ManagerMessage, { kind: 'action' }> & { action: CompletionAction }

export function isGoalCompletion(message: ManagerMessage): message is CompletionMessage {
  return message.kind === 'action' && message.action.type === 'complete-goal'
}

export function GoalCompletionEvidence({ text }: { text: string }) {
  return <div data-slot="goal-completion-evidence" className="min-w-0 wrap-anywhere"><ChatMessageBody text={text} taskCards={false} /></div>
}

export type GoalCompletionReply = {
  /** Branches still open (`openGoalBranches`), each named in the warning. */
  openBranches: string[]
  busy: boolean
  /** The goal detail is still out: say why the buttons wait. */
  loading?: boolean
  decide: (input: DecideGoalCompletionInput) => Promise<unknown>
}

/** "2 branches still open: a, b." (spec 2026-12-17-goal-checklist-removal, R5) */
export function openBranchesText(names: readonly string[]): string {
  return `${names.length === 1 ? '1 branch' : `${names.length} branches`} still open: ${names.join(', ')}.`
}

export function GoalCompletionButtons({ openBranches, busy, loading = false, decide }: GoalCompletionReply) {
  const submit = (input: DecideGoalCompletionInput) => {
    void decide(input).catch((error: unknown) =>
      toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }),
    )
  }
  return (
    <div aria-busy={loading || undefined} data-slot="goal-completion-buttons" className="flex flex-wrap items-center gap-2">
      {openBranches.length > 0 ? (
        <p className="basis-full text-ui text-muted-foreground" data-slot="goal-completion-warning">
          {openBranchesText(openBranches)}
        </p>
      ) : null}
      <Button size="sm" disabled={busy} onClick={() => submit({ decision: 'approve', ...(openBranches.length ? { openBranches } : {}) })}>
        {openBranches.length ? 'Mark done anyway' : 'Mark done'}
      </Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => submit({ decision: 'reject' })}>Keep open</Button>
      {loading ? <span data-slot="goal-completion-loading" className="text-meta text-muted-foreground">Loading…</span> : null}
    </div>
  )
}

export function GoalCompletionHistory({ message }: { message: CompletionMessage }) {
  return (
    <div id={`decision-${message.id}`} data-slot="goal-completion-history" className="rounded-xl border border-border px-3 py-2 text-ui text-muted-foreground">
      <p className="mb-1 font-semibold text-foreground">{message.result ?? actionTitle(message.action)}</p>
      <GoalCompletionEvidence text={message.action.evidence} />
    </div>
  )
}
