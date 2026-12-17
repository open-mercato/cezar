import { ROUTINE_FOLLOW_UPS_MAX, routineFollowUpSchema, type RoutineFollowUp } from '@open-mercato/cezar-contract';

const prefix = 'CEZ:ROUTINE-FOLLOW-UP ';

/** Generic on purpose: briefs, digests and ingestions of any source share it (item-ebb93d). */
export const routineFollowUpInstructions = `Keep the report in your final message as usual. Work that still needs doing becomes a row on the goal's checklist through a separate line ${prefix}{"state":"action","key":"stable-work-key","title":"Do the specific next action","evidence":"What you verified and where"}. When your output is a brief, digest or ingestion (tasks due or overdue, action items or follow-ups from a meeting, items from notes or an inbox, decisions to make), add one such line for EVERY actionable item on every run, each with "snapshot":true, and when known "due":"YYYY-MM-DD", "owner":"who does it" and "source":"the note file path or meeting it came from". An item a later snapshot leaves out drops off the checklist. Keep the title short; the brief itself stays in your message. Reuse the key for the same item across runs (the note path plus the item's id, or the source plus the item's normalized text), so its row updates instead of repeating. If you verify that previously reported work is finished or the source marks it done, use ${prefix}{"state":"resolved","key":"same-stable-work-key","evidence":"What confirms completion"}. You may include an HTTP(S) url. Never add a line whose only action is to approve or answer something that already has a card (a merge card, a question or an approval): the card is already the to-do. Outside a brief, unchanged findings, skipped checks and unverified outcomes need no marker. At most ${ROUTINE_FOLLOW_UPS_MAX} lines. Use the normal question protocol for a decision you need answered now.`;

/** Manager-job passes only: the newest pass replaces the actions earlier passes listed (goal-routine-followups.ts). */
export const jobRoutineFollowUpInstructions = `${routineFollowUpInstructions} This routine re-lists every item that is still open on every run, under the same key; work still open is not an unchanged finding, so list it again: its newest run replaces the items its earlier runs listed.`;

export function readRoutineFollowUps(text: string): { text: string; followUps: RoutineFollowUp[] } {
  if (!text.includes(prefix)) return { text, followUps: [] };
  const followUps = new Map<string, RoutineFollowUp>();
  const report = text.split('\n').filter((line) => {
    if (!line.startsWith(prefix)) return true;
    try {
      const result = routineFollowUpSchema.safeParse(JSON.parse(line.slice(prefix.length)));
      if (!result.success) return true;
      if (followUps.size < ROUTINE_FOLLOW_UPS_MAX || followUps.has(result.data.key)) followUps.set(result.data.key, result.data);
      return false;
    } catch {
      return true;
    }
  });
  return { text: report.join('\n'), followUps: [...followUps.values()] };
}

/** Folds one turn's markers into the run's list. A new snapshot replaces the previous one (item-ebb93d). */
export function mergeRoutineFollowUps(previous: readonly RoutineFollowUp[] = [], next: readonly RoutineFollowUp[]): RoutineFollowUp[] {
  const snapshot = next.some((entry) => entry.state === 'action' && entry.snapshot);
  const entries = new Map(previous.filter((entry) => !snapshot || entry.state !== 'action' || !entry.snapshot).map((entry) => [entry.key, entry]));
  for (const entry of next) {
    entries.delete(entry.key);
    entries.set(entry.key, entry);
  }
  return [...entries.values()].slice(-ROUTINE_FOLLOW_UPS_MAX);
}
