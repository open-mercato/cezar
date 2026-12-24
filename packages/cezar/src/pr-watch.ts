/**
 * PR watches: what a manager's `cez-manager watch` and a parked task's CI wait read from GitHub,
 * and the one poller both share. A local cockpit receives no push from GitHub, so the "event" is a
 * cheap read of the existing merge-state seam with backoff, plus `poke` when cezar itself learns
 * something changed (a task's notify). Spec `.ai/specs/implemented/2026-10-31-managers.md` § PR watches.
 */
import type { GithubPrMergeState, PrWatchCondition } from '@open-mercato/cezar-contract';

/** A PR as a watch compares it: GitHub's text (title, check names) never enters it. */
export interface PrWatchView {
  state: 'open' | 'merged' | 'closed';
  head: string;
  /** Required checks, as the merge box gates; every check when none is required. `unknown`: the tier was unreadable. */
  checks: 'none' | 'pending' | 'passed' | 'failed' | 'unknown';
  mergeable: 'mergeable' | 'conflicting' | 'unknown';
  review: GithubPrMergeState['reviewDecision'];
}

export function prWatchViewOf(state: Pick<GithubPrMergeState, 'state' | 'headSha' | 'mergeable' | 'reviewDecision' | 'checks' | 'checksTier'>): PrWatchView {
  // Readable protection that requires nothing marks every check `required: false`: then all of them gate.
  const required = state.checks.filter((check) => check.required !== false);
  const gating = required.length > 0 ? required : state.checks;
  const checks: PrWatchView['checks'] = state.checksTier === 'none' ? 'unknown'
    : gating.some((check) => check.state === 'failing') ? 'failed'
      : gating.some((check) => check.state === 'pending') ? 'pending'
        : gating.some((check) => check.state === 'passing') ? 'passed'
          : 'none';
  return { state: state.state, head: state.headSha.toLowerCase(), checks, mergeable: state.mergeable, review: state.reviewDecision };
}

/**
 * The dedup key a condition holds under at this view, or undefined when it does not hold. A watch
 * fires once per key, so one per (PR, head, condition); a review also keys on its decision.
 */
export function prWatchKey(view: PrWatchView, condition: PrWatchCondition): string | undefined {
  const at = `${view.head}:${condition}`;
  switch (condition) {
    case 'merged-or-closed': return view.state !== 'open' ? `${at}:${view.state}` : undefined;
    case 'ci-green': return view.state === 'open' && view.checks === 'passed' ? at : undefined;
    case 'ci-failed': return view.state === 'open' && view.checks === 'failed' ? at : undefined;
    case 'mergeable': return view.state === 'open' && view.mergeable === 'mergeable' ? at : undefined;
    case 'conflicting': return view.state === 'open' && view.mergeable === 'conflicting' ? at : undefined;
    case 'review-submitted': return view.state === 'open' && (view.review === 'approved' || view.review === 'changes-requested') ? `${at}:${view.review}` : undefined;
  }
}

/** The keys that hold now and have not fired yet, in condition order. */
export function newlyHeld(view: PrWatchView, conditions: readonly PrWatchCondition[], fired: ReadonlySet<string>): Array<{ condition: PrWatchCondition; key: string }> {
  return conditions.flatMap((condition) => {
    const key = prWatchKey(view, condition);
    return key && !fired.has(key) ? [{ condition, key }] : [];
  });
}

/** Every condition, for a parked task's CI wait: any of them is worth a turn. */
export const TASK_WAIT_CONDITIONS: readonly PrWatchCondition[] = ['ci-green', 'ci-failed', 'conflicting', 'review-submitted', 'merged-or-closed'];

/** First read after a subscribe or a change; also what `poke` waits before reading. */
export const PR_WATCH_BASE_MS = 15_000;
/**
 * An unchanged PR is read less often, up to this ceiling (stretched by `PR_WATCH_PER_PR_MS` past 15 PRs).
 * With the 15 s merge-state cache and the 15 s follow-up coalesce, a manager wake comes within a minute
 * for up to 15 PRs per poller; 30 PRs read every 60 s, so a wake can take about 90 s.
 */
export const PR_WATCH_MAX_MS = 30_000;
/** A failed read (offline, no `gh`) backs off to this, so a dead forge costs nearly nothing. */
export const PR_WATCH_ERROR_MAX_MS = 5 * 60_000;
/**
 * Each watched PR stretches the unchanged interval by this, so ONE poller's steady reads stay under ~30 a
 * minute (#2981). The bound is per poller: one per project's RunManager plus the manager engine's, so
 * machine-wide it is about 30 × (projects + 1) a minute, and a manager read (merge-state) costs several gh calls.
 */
export const PR_WATCH_PER_PR_MS = 2_000;

export type PrWatchRead = () => Promise<PrWatchView | null>;
/** Starts a push source (`pr-watch-events.ts`) that calls `onEvent` when GitHub says the PR changed; returns the stop. */
export type PrWatchEvents = (onEvent: () => void) => () => void;
/** Every successful read; `changed` is false when it matches the previous one. */
export type PrWatchListener = (view: PrWatchView, changed: boolean) => void;

interface Entry {
  read: PrWatchRead;
  listeners: Set<PrWatchListener>;
  delay: number;
  timer?: ReturnType<typeof setTimeout>;
  reading: boolean;
  last?: string;
  view?: PrWatchView;
  events?: PrWatchEvents;
  stopEvents?: () => void;
}

/**
 * One poll per PR whatever the number of subscribers. Each listener hears every successful read,
 * flagged `changed` when it differs from the previous one (the first read included).
 */
export class PrWatchHub {
  private readonly entries = new Map<string, Entry>();
  private disposed = false;

  constructor(private readonly options: { baseMs?: number; maxMs?: number; errorMaxMs?: number; perPrMs?: number } = {}) {}

  private get base(): number { return this.options.baseMs ?? PR_WATCH_BASE_MS; }

  /** The unchanged-PR ceiling: `maxMs`, stretched by the number of PRs this hub reads. */
  private get max(): number {
    return Math.max(this.options.maxMs ?? PR_WATCH_MAX_MS, this.entries.size * (this.options.perPrMs ?? PR_WATCH_PER_PR_MS));
  }

  /**
   * `key` names the PR (`<root>#<n>`); `read` and `events` are used by the first subscriber of that
   * key. `events` starts after the first successful read, so it can use what that read learned.
   */
  subscribe(key: string, read: PrWatchRead, listener: PrWatchListener, events?: PrWatchEvents): () => void {
    if (this.disposed) return () => undefined;
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { read, listeners: new Set(), delay: this.base, reading: false, ...(events ? { events } : {}) };
      this.entries.set(key, entry);
      this.arm(key, entry, this.base);
    }
    entry.listeners.add(listener);
    return () => {
      const current = this.entries.get(key);
      if (!current) return;
      current.listeners.delete(listener);
      if (current.listeners.size > 0) return;
      if (current.timer) clearTimeout(current.timer);
      current.stopEvents?.();
      this.entries.delete(key);
    };
  }

  /** cezar learned the PR may have changed: read it soon instead of after the backoff. */
  poke(key: string): void {
    const entry = this.entries.get(key);
    if (!entry || entry.reading) return;
    entry.delay = this.base;
    this.arm(key, entry, Math.min(this.base, 5_000));
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** The last view read for `key`: a late subscriber's baseline. */
  current(key: string): PrWatchView | undefined {
    return this.entries.get(key)?.view;
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.entries.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.stopEvents?.();
    }
    this.entries.clear();
  }

  private arm(key: string, entry: Entry, delay: number): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      void this.tick(key, entry);
    }, delay);
    entry.timer.unref?.();
  }

  private async tick(key: string, entry: Entry): Promise<void> {
    if (this.disposed || this.entries.get(key) !== entry) return;
    entry.reading = true;
    let view: PrWatchView | null = null;
    try {
      view = await entry.read();
    } catch {
      view = null;
    } finally {
      entry.reading = false;
    }
    if (this.disposed || this.entries.get(key) !== entry) return;
    if (!view) {
      entry.delay = Math.min(Math.max(entry.delay * 2, this.base), this.options.errorMaxMs ?? PR_WATCH_ERROR_MAX_MS);
    } else {
      if (entry.events && !entry.stopEvents) entry.stopEvents = entry.events(() => this.poke(key));
      const seen = JSON.stringify(view);
      const changed = seen !== entry.last;
      entry.last = seen;
      entry.view = view;
      entry.delay = changed ? this.base : Math.min(Math.round(entry.delay * 1.5), this.max);
      for (const listener of [...entry.listeners]) {
        try {
          listener(view, changed);
        } catch (error) {
          console.warn(`[cezar] PR watch: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    // A listener may have unsubscribed the last of them, or ended the watch on a merge.
    if (this.entries.get(key) === entry && !this.disposed) this.arm(key, entry, entry.delay);
  }
}
