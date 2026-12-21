import type { AutomationLogRecord } from './types.ts';

/**
 * How one automation log row counts as a round, shared by the Runs list and Cost so their run
 * counts and "found nothing" shares always agree. `null` rows are not rounds (baseline, preview).
 */
export type LogRoundKind = 'quiet' | 'cancelled' | 'failed' | 'acted';

export function logRoundKind(log: Pick<AutomationLogRecord, 'result' | 'runId'>): LogRoundKind | null {
  switch (log.result) {
    case 'baseline':
    case 'preview':
      return null;
    case 'no-match':
    case 'duplicate':
    case 'nothing-to-do':
      return 'quiet';
    case 'skipped':
      // A skip started no task: a quiet check, not a cancelled run. A round whose lease another
      // process held is logged as such a skip (`skipPrepared`): nothing ran.
      return log.runId ? 'cancelled' : 'quiet';
    case 'error':
    case 'failed':
    case 'rate-limited':
      return 'failed';
    default:
      return 'acted';
  }
}

type RunOrigin = { automationId: string; receiptId: string };

/**
 * Whether a row's run was started by another automation or another receipt (a reused run id), so
 * neither the Runs list nor Cost counts it as this automation's round.
 */
export function runBelongsElsewhere(
  log: Pick<AutomationLogRecord, 'receiptId'>,
  run: { automation?: RunOrigin; automationTracker?: RunOrigin; automationTrigger?: RunOrigin } | undefined,
  automationId: string,
): boolean {
  const origin = run?.automation ?? run?.automationTracker ?? run?.automationTrigger;
  return Boolean(origin && (origin.automationId !== automationId || (log.receiptId && origin.receiptId !== log.receiptId)));
}

/** An already-handled item re-read on every poll is one entry, not one per tick (older logs). */
export function foldRepeatDuplicates(logs: readonly AutomationLogRecord[]): AutomationLogRecord[] {
  const seen = new Set<string>();
  return logs.filter((log) => {
    if (log.result !== 'duplicate') return true;
    const key = `${log.event ?? ''}|${log.githubNumber ?? ''}|${log.trackerKey ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
