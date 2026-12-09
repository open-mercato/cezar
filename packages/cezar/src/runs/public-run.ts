import type { RunRecord } from './store.ts';

export type PublicRun = RunRecord;

/** The chat-aware projection is introduced by the next stacked PR. */
export function publicRun(run: RunRecord): PublicRun {
  return run;
}
