import {
  isDefinitiveProviderAuthFailure,
  isRuntimeProviderAuthFailure,
  PROVIDER_IDS,
  type ProviderAuthService,
  type ProviderId,
  type ProviderStatus,
} from '../core/provider-auth.ts';
import type { RunEvent, RunRecord, RunStore } from '../runs/store.ts';
import { emitAccountWorked } from '../core/account-reconnected.ts';
import { DEFAULT_AGENT_ACCOUNT_ID } from '@open-mercato/cezar-contract';
import { recordedProfileFor } from './recorded-profile.ts';

const AUTH_ERROR_EVENT_TYPES = new Set(['error', 'session.error', 'note']);

/** The login a run's step ran on; `profileId` absent for the default one. */
function loginOf(run: RunRecord, event: RunEvent): { provider: ProviderId; profileId?: string } {
  const { stepId } = event;
  const step = typeof stepId === 'string' ? run.steps.find(({ id }) => id === stepId) : undefined;
  // Concurrent reviewers own their attribution, even when sharing a step.
  const attributed = PROVIDER_IDS.find((provider) => provider === event.backend);
  const provider: ProviderId = attributed ?? step?.backend ?? run.runner ?? 'claude';
  const recorded = attributed && typeof event.profileId === 'string'
    ? event.profileId : step?.profileId ?? recordedProfileFor(run, provider);
  return { provider, ...(recorded && recorded !== DEFAULT_AGENT_ACCOUNT_ID ? { profileId: recorded } : {}) };
}

/**
 * Watch a run store for the vendor errors that mean "your credentials were rejected", latch the
 * provider, and — because the latch is only ever as good as the pattern match that raised it —
 * immediately ask the provider's own CLI whether it was true.
 *
 * `onProviderStatus` carries BOTH edges: the invalidation, and the recovery when the self-check
 * finds the credentials were never gone. One callback rather than two on purpose — every caller
 * wires it to the same `provider-status` fan-out, and the cockpit already folds a `connected` row
 * over a latched one (`applyProviderStatusRow` drops the stale incident id), so recovery needs no
 * new wiring at any of the observer's construction sites.
 */
export function watchProviderRuntimeAuthFailures(
  store: RunStore,
  providerAuth: ProviderAuthService,
  onProviderStatus: (status: ProviderStatus) => void,
  dedupe = new Set<string>(),
): () => void {
  const pending = new Set<string>();
  const transcriptKey = (runId: string, provider: ProviderId, authFailureId: string): string =>
    JSON.stringify([store.getDataDir(), runId, provider, authFailureId]);
  const clearTranscript = (runId: string): void => {
    for (const key of dedupe) {
      try {
        const [dataDir, keyRunId] = JSON.parse(key) as [string, string];
        if (dataDir === store.getDataDir() && keyRunId === runId) dedupe.delete(key);
      } catch {
        // The set is private to this module; malformed keys are not expected.
      }
    }
  };
  const onEvent = ({ runId, event }: { runId: string; event: RunEvent }): void => {
    if (event.type === 'turn.completed' && event.stopReason === 'end_turn') {
      const worked = store.getRun(runId);
      if (!worked) return;
      const { provider, profileId } = loginOf(worked, event);
      emitAccountWorked({ provider, profileId: profileId ?? DEFAULT_AGENT_ACCOUNT_ID });
      return;
    }
    if (!AUTH_ERROR_EVENT_TYPES.has(event.type)) return;
    // A harness driver note quotes another provider's or an advisor's failure.
    if (event.origin === 'driver') return;
    const message = event.message;
    if (typeof message !== 'string' || !isRuntimeProviderAuthFailure(message)) return;

    const run = store.getRun(runId);
    if (!run) return;
    // The account the rejected session ran on: a named one is latched on its own, never on the
    // default login (telemetry 9e4a95db).
    const { provider, profileId } = loginOf(run, event);
    // A dead stored login is one the CLI's own status still calls connected, so it must not be
    // self-checked away — that is how 9e4a95db came back after #1511.
    const options = { definitive: isDefinitiveProviderAuthFailure(message) };
    const report = profileId
      ? providerAuth.reportProfileAuthFailure(provider, profileId, options)
      : providerAuth.reportRuntimeAuthFailure(provider, options);
    if (!report) return;
    // `provider-status` rows fold into the default login's card, so an account incident stays off it.
    if (report.transitioned && !profileId) onProviderStatus(report.status);

    // Production incident ids are fresh UUIDs after a restart. The cache intentionally starts
    // cold and does not seed itself from disk; a restarted service cannot normally collide with an
    // older persisted marker. The observer cache is retained across RunStore reopening in-process.
    const key = transcriptKey(runId, provider, report.status.authFailureId);
    if (!dedupe.has(key) && !pending.has(key)) {
      pending.add(key);
      try {
        store.appendEvent(runId, {
          type: 'provider-auth-required',
          provider,
          authFailureId: report.status.authFailureId,
          ...(profileId ? { profileId } : {}),
          ...(event.stepId ? { stepId: event.stepId } : {}),
        });
        dedupe.add(key);
      } finally {
        // A failed append must not permanently suppress a later retry.
        pending.delete(key);
      }
    }
    // An account's incident lifts on its next connected probe (`reportProfileAuthFailure`).
    if (profileId) return;

    // The self-check rides the LATCH EDGE, not every matching line: the second and third auth-shaped
    // error of one failing run describe the incident already standing, and re-asking the CLI about it
    // would only spend spawns on an answer we have. The service's own cooldown backstops the case the
    // edge cannot see — a rejection that re-latches right after a successful recovery.
    if (!report.transitioned) return;
    void providerAuth.verifyRuntimeAuthFailure(provider).then(
      (recovered) => { if (recovered) onProviderStatus(recovered); },
      // A self-check that cannot run leaves the latch exactly as it found it. That is the behavior
      // this whole path had before it existed, and Settings' Try again is still there.
      () => {},
    );
  };

  store.on('event', onEvent);
  const onDeleted = (runId: string): void => clearTranscript(runId);
  store.on('deleted', onDeleted);
  return () => {
    store.off('event', onEvent);
    store.off('deleted', onDeleted);
  };
}

/**
 * Process-wide dedupe for store observation. The same boot store is wired
 * before recovery and again when the HTTP app is constructed; lazy stores are
 * wired both at creation and at the existing context-built hook. One listener
 * per RunStore keeps those lifecycle overlaps harmless.
 */
export class ProviderRuntimeAuthObserver {
  private readonly watched = new WeakSet<RunStore>();
  private readonly dedupe = new Set<string>();

  constructor(
    private readonly providerAuth: ProviderAuthService,
    private readonly onProviderStatus: (status: ProviderStatus) => void,
  ) {}

  watch(store: RunStore): void {
    if (this.watched.has(store)) return;
    this.watched.add(store);
    watchProviderRuntimeAuthFailures(store, this.providerAuth, this.onProviderStatus, this.dedupe);
  }
}

/**
 * Boot ordering seam: observation must exist before recovery starts because a
 * resumed runner can emit its first normalized error before recover() returns.
 */
export async function recoverWithProviderRuntimeAuthObservation(
  store: RunStore,
  recover: () => Promise<void>,
  observer: ProviderRuntimeAuthObserver,
): Promise<void> {
  observer.watch(store);
  await recover();
}
