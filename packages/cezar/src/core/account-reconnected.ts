import type { ProviderId, ReconnectResumed } from '@open-mercato/cezar-contract';

/**
 * In-process seam between "an agent account is signed in again" (login sessions, Check again,
 * Settings' Connect watcher) and "resume what was blocked on it" (spec
 * 2026-11-18-inline-account-reconnect). The emitter never knows who resumes; the resumer never
 * knows how the login happened.
 */
export interface AccountReconnected {
  provider: ProviderId;
  /** `default` for the discovered login. */
  profileId: string;
}

export type AccountReconnectedListener = (event: AccountReconnected) => Promise<ReconnectResumed> | ReconnectResumed;

const listeners = new Set<AccountReconnectedListener>();

/** Subscribe; returns an unsubscribe. */
export function onAccountReconnected(listener: AccountReconnectedListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Runs every listener and merges what they resumed. A throwing listener resumes nothing. */
export async function emitAccountReconnected(event: AccountReconnected): Promise<ReconnectResumed> {
  const merged: ReconnectResumed = { runs: [], managers: [] };
  for (const listener of [...listeners]) {
    try {
      const resumed = await listener(event);
      merged.runs.push(...resumed.runs);
      merged.managers.push(...resumed.managers);
    } catch {
      // One resumer failing must not hide what the others restarted.
    }
  }
  return merged;
}

/**
 * An agent turn on this account just succeeded. A login done anywhere (a terminal included) shows
 * up this way, so the server can clear what still waits on it.
 */
const workedListeners = new Set<(event: AccountReconnected) => void>();

export function onAccountWorked(listener: (event: AccountReconnected) => void): () => void {
  workedListeners.add(listener);
  return () => workedListeners.delete(listener);
}

export function emitAccountWorked(event: AccountReconnected): void {
  for (const listener of [...workedListeners]) listener(event);
}

/**
 * Paces the work a successful turn triggers per account: a turn ends often, and the "is anything
 * waiting on this login?" check reads every chat and run index (#3125 review).
 */
export function accountWorkedGate(checkMs: number, cooldownMs: number, now: () => number = Date.now) {
  const nextAt = new Map<string, number>();
  const key = ({ provider, profileId }: AccountReconnected) => `${provider}\u0000${profileId}`;
  return {
    /** True when this account may be checked now; the next check then waits `checkMs`. */
    take(event: AccountReconnected): boolean {
      if (now() < (nextAt.get(key(event)) ?? 0)) return false;
      nextAt.set(key(event), now() + checkMs);
      return true;
    },
    /** Something was resumed: no further check for `cooldownMs`. */
    resumed(event: AccountReconnected): void {
      nextAt.set(key(event), now() + cooldownMs);
    },
  };
}
