import { routineFollowUpSchema, type RoutineFollowUp } from '@open-mercato/cezar-contract';

const prefix = 'CEZ:ROUTINE-FOLLOW-UP ';

export const routineFollowUpInstructions = `Keep the report in your final message. Only when you find concrete work that still needs doing, use a separate line ${prefix}{"state":"action","key":"stable-work-key","title":"Do the specific next action","evidence":"What you verified and where"}. If you verify that previously reported work is finished, use ${prefix}{"state":"resolved","key":"same-stable-work-key","evidence":"What confirms completion"}. Reuse the key for the same work across runs. You may include an HTTP(S) url. Ordinary briefs, unchanged findings, skipped checks and unverified outcomes need no marker. Use the normal question protocol for a decision.`;

export function readRoutineFollowUps(text: string): { text: string; followUps: RoutineFollowUp[] } {
  if (!text.includes(prefix)) return { text, followUps: [] };
  const followUps = new Map<string, RoutineFollowUp>();
  const report = text.split('\n').filter((line) => {
    if (!line.startsWith(prefix)) return true;
    try {
      const result = routineFollowUpSchema.safeParse(JSON.parse(line.slice(prefix.length)));
      if (!result.success) return true;
      if (followUps.size < 20 || followUps.has(result.data.key)) followUps.set(result.data.key, result.data);
      return false;
    } catch {
      return true;
    }
  });
  return { text: report.join('\n'), followUps: [...followUps.values()] };
}
