import { legacyGoalChecklistPrNumber } from './goal-checklist-title.ts';
import type { GoalChecklistFinalRole } from './goals.ts';

const VERIFY_GATE = /^(?:run\s+)?(?:(?:final|pre[- ]merge|integration|manual|browser|pr)\s+)*(?:verify|verification|validate|validation|audit|qa|smoke test)\b/i;
const REVIEW_GATE = /^(?:(?:final|pre[- ]merge|independent|code|agent|pr)\s+)*(?:re[- ]?)?review\b/i;
const REVIEW_FOLLOWUP = /^(?:review (?:follow[- ]ups?|findings|feedback|comments|notes)\b)/i;
const REVIEW_WORKFLOW = /^(?:code-|pr-|re-)?review$/i;

/** A PR row's stable id survives outcome title changes. A task merely linking a PR is ordinary work. */
export function goalChecklistFinalRole({ id, title, finalRole, workflow }: {
  id?: string;
  title: string;
  finalRole?: GoalChecklistFinalRole | undefined;
  workflow?: string;
}): GoalChecklistFinalRole | undefined {
  if (finalRole) return finalRole;
  if (id?.startsWith('pr:') || legacyGoalChecklistPrNumber(title) !== undefined) return 'merge';
  const text = title.trim();
  if (VERIFY_GATE.test(text)) return 'verify';
  if (!REVIEW_FOLLOWUP.test(text) && (REVIEW_GATE.test(text) || (workflow && REVIEW_WORKFLOW.test(workflow)))) return 'review';
  return undefined;
}

type Row = { id: string; finalRole?: GoalChecklistFinalRole | undefined };
const finalRank = { verify: 1, review: 2, merge: 3 };

/**
 * Saved ranks win for every pair of ranked rows. Insert new rows after the last ranked ordinary
 * row (or before the first gate when all ranked rows are final). The remaining closing gates keep
 * their saved order, and unranked gates enter that tail in verify, review, merge order.
 */
export function sortGoalChecklistItems<T extends Row>(items: readonly T[], order?: readonly string[]): T[] {
  const rank = new Map(order?.map((id, index) => [id, index]));
  const ranked = items.filter((item) => rank.has(item.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  const unranked = items.filter((item) => !rank.has(item.id));
  const ordinary = unranked.filter((item) => item.finalRole === undefined);
  const roleRank = (item: Row) => item.finalRole ? finalRank[item.finalRole] : 0;
  const gates = unranked.filter((item) => item.finalRole !== undefined).sort((a, b) =>
    roleRank(a) - roleRank(b) || (a.finalRole === 'merge' ? a.id.localeCompare(b.id) : 0),
  );
  let endOfWork = ranked.length;
  while (endOfWork > 0 && ranked[endOfWork - 1]!.finalRole) endOfWork -= 1;

  const closing: T[] = [];
  let gate = 0;
  for (const item of ranked.slice(endOfWork)) {
    while (gate < gates.length && roleRank(gates[gate]!) < roleRank(item)) closing.push(gates[gate++]!);
    closing.push(item);
  }
  return [...ranked.slice(0, endOfWork), ...ordinary, ...closing, ...gates.slice(gate)];
}
