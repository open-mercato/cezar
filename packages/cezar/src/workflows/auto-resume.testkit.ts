import type { RunStore } from '../runs/store.ts';
import type { RunManager } from './run.ts';

/** Deliver the scheduled timer at its recorded deadline, without waiting for a real quota reset. */
export function fireDueAutoResume(manager: RunManager, store: RunStore, id: string): void {
  const scheduler = manager as unknown as {
    autoResumeTimers: Map<string, ReturnType<typeof setTimeout>>;
    fireAutoResume(id: string): void;
  };
  const deadline = store.getRun(id)?.autoResumeAt;
  if (!deadline || !Number.isFinite(Date.parse(deadline))) throw new Error('Expected a scheduled auto-resume');
  clearTimeout(scheduler.autoResumeTimers.get(id));
  store.updateRun(id, { autoResumeAt: new Date(Date.now() - 1).toISOString() });
  scheduler.fireAutoResume(id);
}
