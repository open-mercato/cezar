import { GOAL_ITEM_DONE_UNDO_MS, type Goal } from '@open-mercato/cezar-contract';
import type { GoalsStore } from './goals-store.ts';

/** The notice waits out the cockpit's Undo toast plus a grace for an Undo clicked as it leaves. */
export const GOAL_ITEM_DONE_NOTICE_MS = GOAL_ITEM_DONE_UNDO_MS + 2_000;
/** `checklist.ticked` keys are bounded in the stored schema. */
const TICK_ID_MAX = 120;

export const markedDoneNotice = (title: string) =>
  `I marked “${title}” as done myself. No more work is needed on it; leave its task as it is.`;
export const reopenedNotice = (title: string) => `I reopened “${title}”: it is not done yet.`;

/**
 * The user's own tick, never a claim that work landed: a stored item is `doneBy: 'user'`, a derived
 * row (gap, PR, task, routine) a `checklist.ticked` override. `changed: false` when it already was
 * so (a repeated click). `null`: no such item; `'too-long'`: an id the tick map cannot hold.
 */
export function tickGoalItem(store: GoalsStore, managerId: string, goalId: string, itemId: string, done: boolean, at: string, by: 'user' | 'manager' = 'user'):
  { goal: Goal; changed: boolean } | null | 'too-long' | undefined {
  const goal = store.get(managerId, goalId);
  if (!goal) return undefined;
  const stored = goal.checklist?.mine?.find((item) => item.id === itemId);
  if (stored) {
    if (stored.done === done) return { goal, changed: false };
    const updated = store.updateChecklistItem(managerId, goalId, itemId, done ? { done: true, by } : { done: false }, at);
    return updated ? { goal: updated.goal, changed: true } : null;
  }
  if (itemId.length > TICK_ID_MAX) return 'too-long';
  const { tickedAt: _tickedAt, mine: _mine, ...rest } = goal.checklist ?? {};
  if ((rest.ticked?.[itemId] === true) === done) return { goal, changed: false };
  const ticked = { ...rest.ticked };
  if (done) ticked[itemId] = true;
  else delete ticked[itemId];
  const updated = store.update(managerId, goalId, { checklist: { ...rest, ticked } }, at);
  return updated ? { goal: updated, changed: true } : undefined;
}

/** Still ticked when the notice is due: a PATCH untick or a DELETE in the window means no notice. */
export function isGoalItemTicked(store: GoalsStore, managerId: string, goalId: string, itemId: string): boolean {
  const checklist = store.get(managerId, goalId)?.checklist;
  const stored = checklist?.mine?.find((item) => item.id === itemId);
  return stored ? stored.done : checklist?.ticked?.[itemId] === true;
}

/** Mark as done's goal-chat notices waiting out the Undo window, one per item. */
export class GoalItemDoneNotices {
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly delayMs = GOAL_ITEM_DONE_NOTICE_MS) {}

  private key(managerId: string, goalId: string, itemId: string) {
    return JSON.stringify([managerId, goalId, itemId]);
  }

  schedule(managerId: string, goalId: string, itemId: string, send: () => void | Promise<void>): void {
    const key = this.key(managerId, goalId, itemId);
    this.cancel(managerId, goalId, itemId);
    const timer = setTimeout(() => {
      this.pending.delete(key);
      void Promise.resolve().then(send).catch(() => {});
    }, this.delayMs);
    timer.unref?.();
    this.pending.set(key, timer);
  }

  /** `true` when a notice was still waiting: the manager never heard of the tick. */
  cancel(managerId: string, goalId: string, itemId: string): boolean {
    const key = this.key(managerId, goalId, itemId);
    const timer = this.pending.get(key);
    if (timer === undefined) return false;
    clearTimeout(timer);
    this.pending.delete(key);
    return true;
  }

  dispose(): void {
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }
}
