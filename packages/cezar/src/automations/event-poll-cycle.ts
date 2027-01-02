import { changedStepPin, pauseChangedSteps } from './step-kinds.ts';
import { AutomationLaunchOutcome } from './task-template.ts';
import type { AutomationDefinition, AutomationRuntimeState } from './types.ts';
import type { AutomationStore } from './store.ts';

export class LeaseHeldError extends Error {
  constructor() { super('automation polling lease is held by another process'); }
}

/** One lease/eligibility/launch/checkpoint protocol for every event provider. */
export async function runEventPollCycle<C extends { timestamp: string }, R extends { candidates: C[] }>(input: {
  store: AutomationStore;
  definition: AutomationDefinition;
  mode: 'preview' | 'execute';
  scheduled?: boolean;
  poll: (state: AutomationRuntimeState) => Promise<R>;
  /** Runs under the snapshot mutation lease, only for a current execute cycle. */
  prepareState?: (state: AutomationRuntimeState) => void;
  eligible?: (candidate: C, state: AutomationRuntimeState) => boolean;
  isCurrent?: () => Promise<boolean>;
  launch?: (candidate: C) => Promise<void>;
  persist: (result: R, current: AutomationRuntimeState) => AutomationRuntimeState;
  /** What a completed execute cycle's `no-match` row says; defaults to a plain completion. */
  reason?: (result: R) => string;
  onChange?: (id: string, revision: number) => void;
}): Promise<R> {
  const { store, definition, mode } = input;
  const lease = store.acquireLease();
  if (!lease) {
    const error = new LeaseHeldError();
    store.appendLog({ automationId: definition.id, revision: definition.revision, result: 'skipped', reason: error.message });
    if (input.scheduled ?? mode === 'execute') {
      store.setState(definition.id, current => ({
        ...current, nextCheckAt: new Date(Date.now() + (definition.intervalSeconds ?? 60) * 1000).toISOString(),
      }));
      input.onChange?.(definition.id, definition.revision);
    }
    throw error;
  }
  const started = Date.now();
  let capturedState: AutomationRuntimeState | undefined;
  const current = () => {
    const found = store.get(definition.id);
    const latestState = store.state(definition.id) ?? {};
    return capturedState !== undefined
      && found?.revision === definition.revision
      && found.enabled === definition.enabled
      && latestState.baselineAt === capturedState.baselineAt
      && latestState.revision === capturedState.revision;
  };
  try {
    if (!lease.isValid()) throw new Error('automation polling lease was lost');
    const snapshotLease = store.acquireMutationLease();
    if (!snapshotLease) throw new Error('automation mutation conflict');
    try {
      capturedState = store.state(definition.id) ?? {};
      if (mode === 'execute' && current() && input.prepareState) {
        input.prepareState(capturedState);
        capturedState = store.state(definition.id) ?? {};
      }
    } finally {
      snapshotLease.release();
    }
    const state = capturedState;
    if (state.backoffUntil && Date.parse(state.backoffUntil) > Date.now()) {
      throw new Error(`automation is backed off until ${state.backoffUntil}`);
    }
    const result = await input.poll(state);
    if (!lease.isValid()) throw new Error('automation polling lease was lost');
    const stepChange = mode === 'execute' && current() ? changedStepPin(definition) : undefined;
    if (stepChange) {
      const revision = pauseChangedSteps(store, definition, stepChange);
      store.appendLog({
        automationId: definition.id, revision, result: 'failed',
        reason: `Paused: ${stepChange.path} changed or went missing. Review the script and enable the routine again.`,
      });
      input.onChange?.(definition.id, revision);
      return { ...result, candidates: [] };
    }
    const eligible = result.candidates.filter(candidate =>
      (!state.baselineAt || candidate.timestamp > state.baselineAt)
      && (!input.eligible || input.eligible(candidate, state)),
    );
    if (mode === 'execute') {
      for (const candidate of eligible) {
        if (!lease.isValid()) throw new Error('automation polling lease was lost');
        const mutation = store.acquireMutationLease();
        if (!mutation) throw new Error('automation mutation conflict');
        try {
          if (!current() || (input.isCurrent && !await input.isCurrent())) {
            return { ...result, candidates: [] };
          }
          if (!mutation.isValid()) throw new Error('automation mutation lease was lost');
          await input.launch?.(candidate);
        } finally {
          mutation.release();
        }
      }
      const mutation = store.acquireMutationLease();
      if (!mutation) throw new Error('automation mutation conflict');
      try {
        // The trailing `mutation.isValid()` is the deliberate re-check AFTER `isCurrent` is
        // awaited: the guard can be lost while that promise is pending, and a lost guard must
        // not publish state a successor already owns. Do not "simplify" it away.
        if (lease.isValid() && mutation.isValid() && current() && (!input.isCurrent || await input.isCurrent()) && mutation.isValid()) {
          store.setState(definition.id, state => input.persist(result, state));
        }
      } finally {
        mutation.release();
      }
    }
    store.appendLog({
      automationId: definition.id,
      revision: definition.revision,
      result: mode === 'preview' ? 'preview' : 'no-match',
      reason: mode === 'preview'
        ? `Bounded preview found ${eligible.length} match${eligible.length === 1 ? '' : 'es'}; no tasks were launched.`
        : input.reason?.(result) ?? 'Scheduled check completed.',
      durationMs: Date.now() - started,
    });
    input.onChange?.(definition.id, definition.revision);
    return { ...result, candidates: eligible };
  } catch (error) {
    // A compromised owner must not append backoff/error state after another
    // process has taken over this automation.
    if (!lease.isValid()) throw new Error('automation polling lease was lost');
    const mutation = store.acquireMutationLease();
    try {
      if (mutation && lease.isValid() && mode === 'execute' && current()) {
        store.setState(definition.id, state => {
          const consecutiveFailures = (state.consecutiveFailures ?? 0) + 1;
          const delay = Math.min(21_600_000, 60_000 * 2 ** (consecutiveFailures - 1));
          const nextCheckAt = new Date(Date.now() + delay).toISOString();
          return { ...state, consecutiveFailures, nextCheckAt, backoffUntil: nextCheckAt };
        });
      }
    } finally {
      mutation?.release();
    }
    store.appendLog({
      automationId: definition.id,
      revision: definition.revision,
      result: 'error',
      reason: error instanceof Error ? error.message : String(error),
    });
    input.onChange?.(definition.id, definition.revision);
    throw error;
  } finally {
    try {
      store.maybeCompact();
    } catch {
      // Retry maintenance next cycle.
    }
    lease.release();
  }
}

/**
 * A poll that sees an already-handled item again logs it once, not once per tick: a PR re-read
 * every 15 minutes otherwise buried the routine's real runs under identical duplicate rows.
 */
export function appendDuplicateOnce(
  store: AutomationStore,
  record: Omit<Parameters<AutomationStore['appendLog']>[0], 'result'> & Pick<import('./types.ts').AutomationLogRecord, 'automationId' | 'event' | 'githubNumber' | 'trackerKey'>,
): void {
  const seen = store.logs({ automationId: record.automationId, result: 'duplicate', ...(record.event ? { event: record.event } : {}) })
    .some(row => row.githubNumber === record.githubNumber && row.trackerKey === record.trackerKey);
  if (!seen) store.appendLog({ ...record, result: 'duplicate' });
}

/** Durable event reservation is shared too; facades supply only provider payload/log fields. */
export async function launchEventCandidate(input: {
  store: AutomationStore;
  definition: AutomationDefinition;
  receipt: Omit<Parameters<AutomationStore['reserveReceipt']>[0], 'automationId' | 'revision'>;
  log: Pick<import('./types.ts').AutomationLogRecord, 'event' | 'githubNumber' | 'githubTitle' | 'githubUrl' | 'trackerKey' | 'trackerTitle' | 'trackerUrl'>;
  launch: (receiptId: string) => Promise<{ runId: string }>;
}): Promise<void> {
  const { store, definition } = input;
  const identity = { automationId: definition.id, revision: definition.revision };
  const receipt = store.reserveReceipt({ ...identity, ...input.receipt });
  if (!receipt) {
    appendDuplicateOnce(store, { ...identity, ...input.log, reason: 'Already handled: a task was already started for this event.' });
    return;
  }
  try {
    const launched = await input.launch(receipt.receiptId);
    store.appendReceipt({ ...receipt, status: 'launched', runId: launched.runId, updatedAt: new Date().toISOString() });
    store.appendLog({ ...identity, ...input.log, result: 'launched', receiptId: receipt.receiptId, runId: launched.runId });
  } catch (error) {
    // A launch that ended without a run on purpose (a closed PR, a fork head) or on an
    // unreachable PR head: recorded against this event, never thrown into the poll cycle —
    // one PR's state must not back off the whole automation. `failed` keeps the retryable
    // `launch-error` receipt, so Retry works once the network or `gh` auth is back.
    if (error instanceof AutomationLaunchOutcome) {
      store.appendReceipt({
        ...receipt,
        status: error.result === 'skipped' ? 'skipped' : 'launch-error',
        ...(error.result === 'failed' ? { error: error.reason.slice(0, 2_000) } : {}),
        updatedAt: new Date().toISOString(),
      });
      store.appendLog({ ...identity, ...input.log, result: error.result, reason: error.reason, receiptId: receipt.receiptId });
      return;
    }
    store.appendReceipt({
      ...receipt, status: 'launch-error',
      error: error instanceof Error ? error.message : String(error),
      updatedAt: new Date().toISOString(),
    });
    throw error;
  }
}
