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
      // A skip started no task: a quiet check, not a cancelled run.
      return log.runId ? 'cancelled' : 'quiet';
    case 'error':
    case 'failed':
    case 'rate-limited':
      return 'failed';
    default:
      return 'acted';
  }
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
