import { mergeWriteWorkspaceUiState, readWorkspaceUiState } from '../workspace/ui-state.ts';
import { repairLooseJobsOnce, ROUTINE_JOB_REPAIR_KEY } from './routine-goal-attach.ts';
import type { GoalsStore } from './goals-store.ts';
import type { ManagerStore } from './store.ts';

/**
 * The boot wiring of the one-time loose-job repair (#2761), against the real `~/.cezar/ui-state.json`.
 * Never throws: a failure is logged, because a lost `markDone` would rerun the repair on every boot.
 */
export async function bootRepairLooseJobs(
  managerStore: Pick<ManagerStore, 'get' | 'list'>,
  goalsStore: GoalsStore,
  opts: { at?: string; warn?: (message: string) => void; markDone?: (at: string) => Promise<unknown> } = {},
): Promise<Array<{ jobId: string; goalId: string }> | undefined> {
  const warn = opts.warn ?? ((message: string) => console.warn(`[cezar] ${message}`));
  try {
    return await repairLooseJobsOnce({
      readState: () => readWorkspaceUiState(),
      markDone: opts.markDone ?? ((at) => mergeWriteWorkspaceUiState((state) => ({ ...state, [ROUTINE_JOB_REPAIR_KEY]: at }))),
      managerStore,
      goalsStore,
      at: opts.at ?? new Date().toISOString(),
    });
  } catch (err) {
    warn(`could not record the one-time routine link repair, it will run again next boot: ${String(err)}`);
    return undefined;
  }
}
