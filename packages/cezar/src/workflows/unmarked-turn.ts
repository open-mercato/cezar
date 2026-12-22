import type { AskRequest } from '../core/ask.ts';
import type { RunRecord } from '../runs/store.ts';
import { openTaskAsks } from '../runs/task-asks.ts';

/**
 * A managed task (a manager started or follows it, or a routine reporting to a manager launched it) never waits on a reply in its own chat: nobody
 * reads it there. A turn that ends without `CEZ:DONE`, `CEZ:ASK` or `CEZ:MONITORING` gets this
 * nudge once; a second unmarked end becomes `unmarkedTurnAsk`, a question card the manager relays.
 * Runner-agnostic: it only uses `AgentSession.sendMessage`.
 */
export const UNMARKED_TURN_NUDGE =
  'Your turn ended without a turn-end marker. A cezar manager follows this task and nobody reads replies in its chat, so do not wait for one here. If the task is finished, end with CEZ:DONE. If you need a decision or feedback, end with a CEZ:ASK question card: it reaches the user as a question box and the answer comes back to you. If you are still working on your own downstream work, end with CEZ:MONITORING. Otherwise carry on with the work.';

/** An autonomous routine run's nudge: nobody reads its chat or answers a card, so a second unmarked end finishes it. */
export const UNMARKED_ROUTINE_NUDGE =
  'Your turn ended without a turn-end marker. A routine started this task and nobody reads replies in its chat, so do not wait for one here. If the task is finished, end with CEZ:DONE. If you are still working on your own downstream work, end with CEZ:MONITORING. Otherwise carry on with the work. Ending another turn without a marker finishes the task with that message as its result.';

/** The synthesized card's stable id: a newer one replaces it rather than stacking. */
export const UNMARKED_TURN_CARD_ID = 'cezar-next-step';
export const UNMARKED_CONTINUE_LABEL = 'Continue with the next step';
export const UNMARKED_FINISH_LABEL = 'Finish the task now';
const EXCERPT_MAX = 600;

/** The question card cezar raises for a task that stopped without saying whether it is done. */
export function unmarkedTurnAsk(lastMessage?: string): AskRequest {
  const text = lastMessage?.trim().replace(/\s+/g, ' ');
  // The tail: a turn's text accumulates every block, and the last one is what it ended on.
  const excerpt = text ? (text.length > EXCERPT_MAX ? `…${text.slice(-EXCERPT_MAX)}` : text) : undefined;
  return {
    id: UNMARKED_TURN_CARD_ID,
    questions: [{
      header: 'Next step',
      question: `The task stopped without finishing or asking a question.${excerpt ? ` Its last message: "${excerpt}"` : ''} How should it go on?`,
      options: [
        { label: UNMARKED_CONTINUE_LABEL, description: 'Carry on with the next step it described' },
        { label: UNMARKED_FINISH_LABEL, description: 'Wrap up and end with CEZ:DONE' },
      ],
    }],
  };
}

/**
 * A wait nothing will ever answer: `waiting` on a turn that ended in prose, with no question card, no
 * account, worktree, stall or budget park behind it. Those are the tasks stuck before this fix.
 */
export function isUnmarkedWait(run: RunRecord): boolean {
  return run.status === 'waiting'
    && !run.archived
    && !run.askParked
    && !run.reviewParked
    && run.attentionRequest === undefined
    && openTaskAsks(run.asks).length === 0
    && run.parked === undefined
    && run.error === undefined
    && run.stalledAt === undefined
    && run.dispatch?.overBudget !== true
    && run.dispatch?.pendingAsk === undefined
    && run.worktreeLifecycle?.needsAttention !== true;
}
