import type { ManagerIdleReason, ManagerIdleStatus, ManagerNextWakeSource } from '@open-mercato/cezar-contract';

/** A scheduled evaluation the engine already knows; `at` absent = a routine that fires on an event. */
export interface WakeCandidate {
  source: Extract<ManagerNextWakeSource, 'watch' | 'job' | 'goal-routine'>;
  at?: number;
}

export interface IdleStatusInput {
  inactive: boolean;
  /** `state.resume.at` of a usage-limit hold, epoch ms. */
  resumeAt?: number;
  pendingForYou: number;
  followed: ManagerIdleStatus['followed'];
  candidates: readonly WakeCandidate[];
  /** A goal routine's schedule could not be read: its time is unknown, not absent. */
  routineUnreadable: boolean;
  /** Goals exist and none has an enabled routine, and no cadence or job covers them. */
  noRunnableRoutine: boolean;
}

/** Spec 2026-10-31-managers § Idle status (#3026): reads existing scheduler state, starts nothing. */
export function idleStatusOf(input: IdleStatusInput): ManagerIdleStatus {
  const timed = input.candidates.filter((candidate): candidate is WakeCandidate & { at: number } => candidate.at !== undefined);
  const earliest = timed.length > 0 ? timed.reduce((a, b) => (b.at < a.at ? b : a)) : undefined;
  const nextWake: ManagerIdleStatus['nextWake'] = input.inactive
    ? { source: 'event-driven' }
    : input.resumeAt !== undefined
      ? { at: new Date(input.resumeAt).toISOString(), source: 'usage-limit-reset' }
      : earliest
        ? { at: new Date(earliest.at).toISOString(), source: earliest.source }
        : { source: input.routineUnreadable ? 'unknown' : 'event-driven' };

  const held: ManagerIdleReason[] = [];
  const add = (applies: boolean, reason: ManagerIdleReason) => { if (applies) held.push(reason); };
  add(input.inactive, 'deactivated');
  add(!input.inactive && input.resumeAt !== undefined, 'usage-limit');
  add(input.pendingForYou > 0 || input.followed.waitingForHuman > 0, 'waiting-for-you');
  add(input.followed.queued > 0, 'queued');
  add(input.followed.monitoring > 0, 'monitoring');
  add(!input.inactive && earliest !== undefined, 'scheduled');
  add(input.noRunnableRoutine, 'no-runnable-routine');
  const primary = held[0] ?? (input.routineUnreadable || input.followed.unknown > 0 ? 'unknown' : 'event-driven');
  const also = held.slice(1);
  if (input.followed.unknown > 0 && primary !== 'unknown') also.push('unknown');
  return {
    reason: primary,
    ...(also.length > 0 ? { also } : {}),
    nextWake,
    followed: input.followed,
  };
}
