import { deferredCreationRecordSchema, schedulesOf, type DeferredCreationRecord } from '@open-mercato/cezar-contract';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { renameSyncWithRetry } from '../fs-rename.ts';
import { collectSecretValues, redactDeep } from '../core/secret-redaction.ts';
import { join } from 'node:path';
import type { AutomationInFlightRun } from './paused-work.ts';
import { removePrepareState } from './prepare-lifecycle.ts';
import {
  automationDefinitionSchema,
  automationDefinitionsFileSchema,
  automationLogRecordSchema,
  automationReceiptSchema,
  automationStateFileSchema,
  type AutomationDefinition,
  type AutomationLogRecord,
  type AutomationReceipt,
  type AutomationRuntimeState,
} from './types.ts';
import type { GithubCandidate } from './github-poller.ts';
import type { TrackerAutomationCandidate } from './tracker-poller.ts';

export const AUTOMATION_DEFINITIONS = 'automations.json';
/** Prepare-script definitions, mirrored (spec 2026-12-15-automation-prepare-scripts § Downgrade). */
export const AUTOMATION_ACTIONS = 'automations-actions.json';
/** A fan-out item's receipt event: `item:<projectId>:<key>` (spec 2026-12-16-multi-project-automations § 5). */
export const ITEM_EVENT_PREFIX = 'item:';
export const itemEventId = (projectId: string, key: string): string => `${ITEM_EVENT_PREFIX}${projectId}:${key}`;
const DEFINITIONS = AUTOMATION_DEFINITIONS;
const ACTIONS = AUTOMATION_ACTIONS;
const STATE = 'automation-state.json';
const RECEIPTS = 'automation-receipts.ndjson';
const LOG = 'automation-log.ndjson';
const POLL_LOCK = 'automation-poll.lock';
const MUTATION_LOCK = 'automation-mutation.lock';
const GUARD_SUFFIX = '.guard';
/**
 * Keep a contending process from reclaiming a live guard while its owner's event loop is stalled.
 *
 * The 2s proper-lockfile minimum is too short for a busy cockpit: a contender can replace the
 * guard during a stall, then the live-pid check rejects that contender and leaves the owner
 * compromised. Fifteen seconds is a deliberate bounded trade-off: it covers the multi-second
 * stall we protect against, while keeping SIGKILL recovery finite and tested below.
 */
const GUARD_STALE_MS = 15_000;
const RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;

type DefinitionsFile = ReturnType<typeof automationDefinitionsFileSchema.parse>;
type StateFile = ReturnType<typeof automationStateFileSchema.parse>;
type PrepareLeaseMetadata = Pick<AutomationInFlightRun, 'occurrenceAt' | 'trigger'> & { preview?: true };

export interface AutomationStoreOptions {
  warn?: (message: string) => void;
  now?: () => Date;
  /** Liveness probe for the pid recorded in the poll lock. Injected by tests only. */
  processAlive?: (pid: number) => boolean;
  /** Test-only hook for exercising a replacement between metadata validation and creation. */
  beforeLeaseMetadataWrite?: (path: string) => void;
}

export class AutomationStore {
  private definitionsFile: DefinitionsFile = { version: 1, automations: [] };
  private stateFile: StateFile = { version: 1, states: {} };
  private definitions = new Map<string, AutomationDefinition>();
  private warned = new Set<string>();
  private logSeq = 0;
  private logCache?: { version: string; rows: AutomationLogRecord[] };
  private readonly now: () => Date;
  private readonly secrets = collectSecretValues();

  static open(dataDir: string, options: AutomationStoreOptions = {}): AutomationStore {
    const store = new AutomationStore(dataDir, options);
    store.load();
    return store;
  }

  private constructor(
    readonly dataDir: string,
    private readonly options: AutomationStoreOptions,
  ) {
    this.now = options.now ?? (() => new Date());
  }

  list(): AutomationDefinition[] {
    this.loadDefinitions();
    return [...this.definitions.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id: string): AutomationDefinition | undefined {
    this.loadDefinitions();
    return this.definitions.get(id);
  }

  create(
    input: Omit<AutomationDefinition, 'id' | 'revision' | 'createdAt' | 'updatedAt'>,
    id: string = randomUUID(),
    initializeState?: (definition: AutomationDefinition) => void,
  ): AutomationDefinition {
    const mutation = this.acquireMutationLease();
    if (!mutation) throw new Error('automation mutation conflict: a launch is in progress');
    try {
      this.loadDefinitions();
      if (this.definitions.has(id) || this.isTombstoned(id)) throw new Error('automation id unavailable');
      const now = this.now().toISOString();
      const definition = automationDefinitionSchema.parse({
        ...input,
        id,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      });
      if (definition.deferredStart) {
        const { creationKey, requestDigest } = definition.deferredStart;
        if (this.readCreation(creationKey)) throw new Error('creation key already used');
        this.definitionsFile.deferredCreations = { ...this.creationLedger(),
          [creationKey]: { id, requestDigest, outcome: 'pending', runIds: [] } };
      }
      this.definitions.set(id, definition);
      // Baseline and definition publish under one lease; readers snapshot under that lease too.
      initializeState?.(definition);
      this.persistDefinitions();
      return definition;
    } finally { this.loadDefinitions(); mutation.release(); }
  }

  update(
    id: string,
    expectedRevision: number,
    input: Omit<AutomationDefinition, 'id' | 'revision' | 'createdAt' | 'updatedAt'>,
    initializeState?: (definition: AutomationDefinition) => void,
  ): AutomationDefinition {
    const mutation = this.acquireMutationLease();
    if (!mutation) throw new Error('automation mutation conflict: a launch is in progress');
    try {
      this.loadDefinitions();
      const current = this.definitions.get(id);
      if (!current) throw new Error('automation not found');
      if (current.revision !== expectedRevision) throw new Error('automation revision conflict');
      const definition = automationDefinitionSchema.parse({
        ...current,
        ...input,
        // #1818: an old client's explicit single schedule REPLACES the union. Retaining an
        // unknown list would make its successful edit leave hidden triggers firing.
        ...(input.schedule && input.schedules === undefined ? { schedules: undefined } : {}),
        // Likewise a schedule edit without a zone goes back to the machine's clock.
        ...(input.schedule && input.timeZone === undefined ? { timeZone: undefined } : {}),
        ...(Array.isArray(input.schedules) ? { schedule: input.schedule ?? input.schedules[0] } : {}),
        id,
        revision: current.revision + 1,
        createdAt: current.createdAt,
        updatedAt: this.now().toISOString(),
      });
      this.definitions.set(id, definition);
      // `pinnedCursor` records that a cursor was unescapable *under the previous definition*, and the
      // pinned poll log tells the operator to narrow the filter to escape it. Carrying the marker across
      // an edit would skip the widening re-poll that makes the narrowed filter take effect, so the very
      // remediation the log prescribes would silently do nothing (#982).
      if (this.state(id)) {
        const timingChanged = JSON.stringify(schedulesOf(current)) !== JSON.stringify(schedulesOf(definition))
          || current.timeZone !== definition.timeZone;
        this.setState(id, (state) => ({ ...state, revision: definition.revision, pinnedCursor: undefined,
          ...(timingChanged ? { nextRunAt: undefined, previewHeldOccurrenceAt: undefined } : {}),
        }));
      }
      // Baseline and definition publish under one lease; readers snapshot under that lease too.
      initializeState?.(definition);
      this.persistDefinitions();
      return definition;
    } finally { this.loadDefinitions(); mutation.release(); }
  }

  /** The manager link alone (spec 2026-10-31-managers § Automation reports): no revision bump, so
   *  it never re-baselines a poll, stales a proposal, or conflicts with an open editor. */
  setReport(id: string, report: AutomationDefinition['report']): AutomationDefinition {
    const mutation = this.acquireMutationLease();
    if (!mutation) throw new Error('automation mutation conflict: a launch is in progress');
    try {
      this.loadDefinitions();
      const current = this.definitions.get(id);
      if (!current) throw new Error('automation not found');
      const { report: _previous, ...rest } = current;
      const definition = automationDefinitionSchema.parse({ ...rest, ...(report ? { report } : {}), updatedAt: this.now().toISOString() });
      this.definitions.set(id, definition);
      this.persistDefinitions();
      return definition;
    } finally { this.loadDefinitions(); mutation.release(); }
  }

  /**
   * An import (spec 2026-11-04-automations-and-config-export-import): every row validated first,
   * then published in ONE definitions write under one mutation lease — all of it or none. Every
   * row lands paused; created rows get fresh ids, a replaced row keeps its id with reset state.
   */
  importMany(input: {
    creates: Array<Omit<AutomationDefinition, 'id' | 'revision' | 'createdAt' | 'updatedAt'>>;
    replaces: Array<{ id: string; expectedRevision: number; input: Omit<AutomationDefinition, 'id' | 'revision' | 'createdAt' | 'updatedAt'> }>;
  }): { created: AutomationDefinition[]; replaced: AutomationDefinition[] } {
    const mutation = this.acquireMutationLease();
    if (!mutation) throw new Error('automation mutation conflict: a launch is in progress');
    try {
      this.loadDefinitions();
      const now = this.now().toISOString();
      const replaced = input.replaces.map(({ id, expectedRevision, input: row }) => {
        const current = this.definitions.get(id);
        if (!current) throw new Error('automation not found');
        if (current.revision !== expectedRevision) throw new Error('automation revision conflict');
        const { deferredStart: _deferred, ...fields } = row;
        return automationDefinitionSchema.parse({
          ...fields, enabled: false, id, revision: current.revision + 1, createdAt: current.createdAt, updatedAt: now,
        });
      });
      const created = input.creates.map((row) => {
        let id = randomUUID();
        while (this.definitions.has(id) || this.isTombstoned(id)) id = randomUUID();
        const { deferredStart: _deferred, ...fields } = row;
        return automationDefinitionSchema.parse({ ...fields, enabled: false, id, revision: 1, createdAt: now, updatedAt: now });
      });
      for (const definition of [...replaced, ...created]) this.definitions.set(definition.id, definition);
      this.persistDefinitions();
      // Paused rows have no baseline to keep; enabling re-establishes one from the current time.
      for (const definition of replaced) if (this.state(definition.id)) this.setState(definition.id, () => ({ revision: definition.revision }));
      return { created, replaced };
    } finally { this.loadDefinitions(); mutation.release(); }
  }

  creation(key: string): DeferredCreationRecord | undefined {
    this.loadDefinitions();
    return this.readCreation(key);
  }

  /** The settled creation record of a composer start, found by its definition id. */
  creationFor(id: string): DeferredCreationRecord | undefined {
    this.loadDefinitions();
    let ledger: Record<string, unknown>;
    try { ledger = this.creationLedger(); } catch { return undefined; }
    for (const row of Object.values(ledger)) {
      const parsed = deferredCreationRecordSchema.safeParse(row);
      if (parsed.success && parsed.data.id === id) return parsed.data;
    }
    return undefined;
  }

  /** Unknown ownership blocks every key; a damaged row blocks only its own key. */
  private creationLedger(): Record<string, unknown> {
    const ledger = this.definitionsFile.deferredCreations;
    if (ledger === undefined) return {};
    if (ledger === null || typeof ledger !== 'object' || Array.isArray(ledger)) {
      throw new Error('corrupt deferred creation ledger: key ownership is unknown');
    }
    return ledger as Record<string, unknown>;
  }

  private readCreation(key: string): DeferredCreationRecord | undefined {
    const ledger = this.creationLedger();
    if (!Object.hasOwn(ledger, key)) return undefined;
    const parsed = deferredCreationRecordSchema.safeParse(ledger[key]);
    if (!parsed.success) throw new Error('corrupt deferred creation record: creation key is blocked');
    return parsed.data;
  }

  /** Caller holds the poll lease; record + cleanup publish in the same atomic definition write. */
  finishDeferred(id: string, outcome: 'launched' | 'cancelled', runIds: string[] = []): void {
    const mutation = this.acquireMutationLease();
    if (!mutation) throw new Error('automation mutation conflict');
    try {
      this.loadDefinitions();
      const current = this.definitions.get(id);
      if (!current?.deferredStart) throw new Error('scheduled task not found');
      const { creationKey, requestDigest } = current.deferredStart;
      // Never overwrite damaged evidence with a seemingly successful cleanup.
      this.readCreation(creationKey);
      this.definitionsFile.deferredCreations = { ...this.creationLedger(),
        [creationKey]: { id, requestDigest, outcome, runIds } };
      this.definitions.delete(id);
      this.persistDefinitions();
    } finally { this.loadDefinitions(); mutation.release(); }
  }

  delete(id: string): boolean {
    const mutation = this.acquireMutationLease();
    if (!mutation) throw new Error('automation mutation conflict: a launch is in progress');
    try {
      this.loadDefinitions();
      const definition = this.definitions.get(id);
      if (!definition) return false;
      this.definitions.delete(id);
      this.definitionsFile.tombstones = {
        ...this.definitionsFile.tombstones,
        [id]: this.now().toISOString(),
      };
      this.persistDefinitions();
      removePrepareState(this.dataDir, id);
      return true;
    } finally { this.loadDefinitions(); mutation.release(); }
  }

  state(id: string): AutomationRuntimeState | undefined {
    this.stateFile = this.readJson(STATE, automationStateFileSchema, { version: 1, states: {} });
    return this.stateFile.states[id];
  }

  /**
   * Read-modify-write (spec 2026-09-14 § Edge cases): two cockpits on one project each hold their
   * own in-memory copy of the state file, and a write from memory alone would clobber the other's
   * cursor or `nextRunAt`. Re-reading first merges this ONE id over whatever is on disk, so the
   * two converge — the `mergeWriteWorkspaceConfig` pattern.
   *
   * The convergence promise only holds if the write for THIS id is also computed from a fresh
   * disk read, not from the caller's own possibly-stale in-memory snapshot — two processes racing
   * on the SAME automation id (e.g. one holds the poll/schedule lease and launches while the
   * other, having failed to acquire it, still advances its own `nextRunAt`) would otherwise have
   * the loser's write silently revert the winner's `lastRunAt`/`consecutiveFailures`. `update`
   * therefore takes the CURRENT on-disk record (or `{}` when none exists yet) and must return the
   * full next record from it — never close over an outer `state` read from before this call.
   */
  setState(id: string, update: (current: AutomationRuntimeState) => AutomationRuntimeState): AutomationRuntimeState {
    const onDisk = this.readJson(STATE, automationStateFileSchema, { version: 1, states: {} });
    const next = update(onDisk.states[id] ?? {});
    this.stateFile = { ...onDisk, states: { ...onDisk.states, [id]: next } };
    this.atomicJson(STATE, this.stateFile);
    return next;
  }

  receipts(): AutomationReceipt[] {
    return this.readNdjson(RECEIPTS, automationReceiptSchema);
  }

  latestReceipts(): Map<string, AutomationReceipt> {
    const latest = new Map<string, AutomationReceipt>();
    // receiptKey is redundant with the durable identity.  Normalize from the identity rather
    // than trusting the persisted spelling so imported or otherwise legacy rows cannot split
    // deduplication across equivalent event identities.
    for (const row of this.receipts()) latest.set(receiptKeyFor(row.automationId, row.eventId), row);
    return latest;
  }

  appendReceipt(receipt: AutomationReceipt): void {
    this.appendNdjson(RECEIPTS, redactDeep(automationReceiptSchema.parse(receipt), this.secrets));
  }

  reserveReceipt(input: {
    automationId: string;
    revision: number;
    eventId: string;
    candidate?: GithubCandidate;
    trackerCandidate?: TrackerAutomationCandidate;
    /** schedule kind: the occurrence being reserved. */
    occurrenceAt?: string;
  }): AutomationReceipt | undefined {
    const receiptKey = receiptKeyFor(input.automationId, input.eventId);
    if (this.latestReceipts().has(receiptKey)) return undefined;
    const now = this.now().toISOString();
    const receipt = automationReceiptSchema.parse({
      ...input,
      receiptKey,
      receiptId: randomUUID(),
      status: 'reserved',
      observedAt: now,
      updatedAt: now,
    });
    this.appendReceipt(receipt);
    return receipt;
  }

  /** The latest receipt for one event of one automation (a fan-out item's dedupe key). */
  receiptFor(automationId: string, eventId: string): AutomationReceipt | undefined {
    return this.latestReceipts().get(receiptKeyFor(automationId, eventId));
  }

  /** Record events as already handled, launching nothing: Combine's seen PRs (spec 2026-12-16 § 6). */
  seedReceipts(automationId: string, revision: number, eventIds: readonly string[]): number {
    const latest = this.latestReceipts();
    const now = this.now().toISOString();
    let added = 0;
    for (const eventId of new Set(eventIds)) {
      const receiptKey = receiptKeyFor(automationId, eventId);
      if (latest.has(receiptKey)) continue;
      this.appendReceipt(automationReceiptSchema.parse({
        receiptId: randomUUID(), receiptKey, eventId, automationId, revision, status: 'skipped', observedAt: now, updatedAt: now,
      }));
      added++;
    }
    return added;
  }

  /** Fan-out items printed again: their receipts' 90 days start over (spec 2026-12-16 § 5). */
  touchReceipts(receipts: readonly AutomationReceipt[], seenAt: string): void {
    for (const receipt of receipts) this.appendReceipt({ ...receipt, seenAt });
  }

  /**
   * A fan-out item whose task failed or was cancelled starts again under a NEW receipt id, so
   * reconciliation never maps the new reservation back onto the old run (which carries the old id).
   */
  reserveRelaunch(prior: AutomationReceipt, revision: number): AutomationReceipt | undefined {
    const latest = this.latestReceipts().get(prior.receiptKey);
    if (!latest || latest.receiptId !== prior.receiptId || latest.status !== 'launched' || latest.runId !== prior.runId) return undefined;
    const now = this.now().toISOString();
    const reserved = automationReceiptSchema.parse({
      receiptId: randomUUID(), receiptKey: latest.receiptKey, eventId: latest.eventId, automationId: latest.automationId, revision,
      status: 'reserved', observedAt: now, updatedAt: now, relaunches: (latest.relaunches ?? 0) + 1,
      ...(latest.occurrenceAt ? { occurrenceAt: latest.occurrenceAt } : {}), ...(latest.seenAt ? { seenAt: latest.seenAt } : {}),
    });
    this.appendReceipt(reserved);
    return reserved;
  }

  /** Called under both polling and mutation leases, after run reconciliation. */
  reserveRetry(receiptId: string): AutomationReceipt | undefined {
    const current = [...this.latestReceipts().values()].find(row => row.receiptId === receiptId);
    if (!current || current.status !== 'launch-error' || current.runId) return undefined;
    const reserved: AutomationReceipt = { ...current, status: 'reserved', error: undefined, updatedAt: this.now().toISOString() };
    this.appendReceipt(reserved);
    return reserved;
  }

  appendLog(
    record: Omit<AutomationLogRecord, 'seq' | 'ts'> & Partial<Pick<AutomationLogRecord, 'ts'>>,
  ): AutomationLogRecord {
    const parsed = automationLogRecordSchema.parse({
      ...record,
      seq: ++this.logSeq,
      ts: record.ts ?? this.now().toISOString(),
    });
    this.appendNdjson(LOG, redactDeep(parsed, this.secrets));
    return parsed;
  }

  logs(options: { automationId?: string; result?: AutomationLogRecord['result']; event?: AutomationLogRecord['event']; since?: string; cursor?: number; limit?: number } = {}): AutomationLogRecord[] {
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 100);
    return this.logRows()
      .filter((row) => !options.automationId || row.automationId === options.automationId)
      .filter((row) => !options.result || row.result === options.result)
      .filter((row) => !options.event || row.event === options.event)
      .filter((row) => !options.since || row.ts >= options.since)
      .filter((row) => !options.cursor || row.seq < options.cursor)
      .slice(-limit)
      .reverse();
  }

  /** Every row since `since`, uncapped: a week's stats must see every round, not the newest 100. */
  logsSince(since: string): AutomationLogRecord[] {
    return this.logRows().filter((row) => row.ts >= since);
  }

  /** One snapshot and one pass for the list's capped per-automation history and uncapped stats. */
  listLogRows(ids: readonly string[], since: string): { latestById: Map<string, AutomationLogRecord[]>; statsRows: AutomationLogRecord[] } {
    const latestById = new Map(ids.map(id => [id, [] as AutomationLogRecord[]]));
    const statsRows: AutomationLogRecord[] = [];
    const rows = this.logRows();
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index]!;
      const recent = latestById.get(row.automationId);
      const inPage = recent !== undefined && recent.length < 100;
      if (inPage) recent.push(row);
      if (inPage || row.ts >= since) statsRows.push(row);
    }
    return { latestById, statsRows };
  }

  private logRows(): AutomationLogRecord[] {
    let version: string;
    try {
      const { dev, ino, size, mtimeNs, ctimeNs } = statSync(join(this.dataDir, LOG), { bigint: true });
      version = `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
    } catch {
      this.logCache = undefined;
      return this.readNdjson(LOG, automationLogRecordSchema);
    }
    if (this.logCache?.version === version) return this.logCache.rows;
    const rows = this.readNdjson(LOG, automationLogRecordSchema);
    this.logCache = { version, rows };
    return rows;
  }

  compact(): void {
    const cutoff = this.now().getTime() - RETENTION_MS;
    const latest = [...this.latestReceipts().values()].filter(
      // A fan-out item's receipt is its "already has a task" memory: it lives 90 days past the
      // last round that printed its key, however old its launch is.
      (row) => row.eventId.startsWith(ITEM_EVENT_PREFIX)
        ? Date.parse(row.seenAt ?? row.updatedAt) >= cutoff
        : Date.parse(row.updatedAt) >= cutoff || (this.get(row.automationId)?.kind === 'tracker'),
    );
    this.rewriteNdjson(RECEIPTS, latest);
    const logs = this.logRows();
    this.rewriteNdjson(LOG, logs.slice(-10_000));
  }

  maybeCompact(): void {
    if (this.receipts().length > 20_000 || this.logRows().length > 10_500) {
      this.compact();
    }
  }

  acquireMutationLease(): AutomationLease | undefined {
    return this.acquireLease(10 * 60_000, MUTATION_LOCK);
  }

  /** While a script runs the project poll lease is free, but its automation stays in flight. */
  acquirePrepareLease(id: string, occurrence: Required<Pick<PrepareLeaseMetadata, 'occurrenceAt' | 'trigger'>> & { preview?: true }): AutomationLease | undefined {
    return this.tryAcquireLease(this.prepareLeasePath(id), GUARD_STALE_MS, occurrence);
  }

  preparingRun(id: string): AutomationInFlightRun | undefined {
    const path = this.prepareLeasePath(id);
    try {
      if (Date.now() - statSync(`${path}${GUARD_SUFFIX}`).mtimeMs >= GUARD_STALE_MS) return undefined;
    } catch { return undefined; }
    const owner = readLeaseMetadata(path);
    if (!owner?.pid || !(this.options.processAlive ?? isProcessAlive)(owner.pid)) return undefined;
    return { status: owner.preview ? 'previewing' : 'preparing', ...(owner.occurrenceAt ? { occurrenceAt: owner.occurrenceAt } : {}), ...(owner.trigger ? { trigger: owner.trigger } : {}) };
  }

  private prepareLeasePath(id: string): string {
    const key = createHash('sha256').update(id).digest('hex');
    return join(this.dataDir, `automation-prepare-${key}.lock`);
  }

  /**
   * Take the project's poll lock, reclaiming one nobody is holding any more (#983). A cockpit
   * killed mid-poll leaves the lock behind with its own pid inside; consulting that pid makes the
   * crash case instant instead of a ten-minute, workspace-wide outage. `staleAfterMs` stays as the
   * fallback for a lock whose pid we cannot read or trust.
   */
  acquireLease(staleAfterMs = 10 * 60_000, filename = POLL_LOCK): AutomationLease | undefined {
    mkdirSync(this.dataDir, { recursive: true });
    return this.tryAcquireLease(join(this.dataDir, filename), staleAfterMs);
  }

  private tryAcquireLease(path: string, staleAfterMs: number, occurrence?: PrepareLeaseMetadata): AutomationLease | undefined {
    try {
      return this.createLease(path, staleAfterMs, occurrence);
    } catch {
      // A held, live, malformed, or unrecoverable guard reports busy. The lock primitive owns
      // stale recovery and performs it under its cross-platform atomic mkdir protocol (#998).
      return undefined;
    }
  }

  private createLease(path: string, staleAfterMs: number, occurrence?: PrepareLeaseMetadata): AutomationLease {
    let compromised = false;
    const releaseGuard = lockfile.lockSync(path, {
      lockfilePath: `${path}${GUARD_SUFFIX}`,
      realpath: false,
      stale: GUARD_STALE_MS,
      // Keep compromise detection responsive even though stale recovery is deliberately longer:
      // proper-lockfile otherwise defaults heartbeat checks to stale / 2 (7.5s here), which lets
      // a deleted guard go unnoticed through an entire poll await.
      update: 1_000,
      // proper-lockfile's default throws from its heartbeat timer. Never take the
      // cockpit down for a lost guard; callers check validity before launching or
      // publishing after an asynchronous compromise notification.
      onCompromised: () => { compromised = true; },
    });
    try {
      const existed = existsSync(path);
      const previous = existed ? readLeaseMetadata(path) : undefined;
      const ageMs = existed ? Math.max(0, this.now().getTime() - statSync(path).mtimeMs) : 0;
      // Prepare leases take their liveness from the heartbeat. Once the guard is ours,
      // old metadata can name a recycled PID and must not prevent recovery.
      if (!occurrence && (previous?.pid === process.pid || (previous?.pid && (this.options.processAlive ?? isProcessAlive)(previous.pid)))) {
        throw new Error('lease is held by a live process');
      }
      if (existed && !previous?.pid && ageMs < staleAfterMs) {
        throw new Error('lease metadata is not stale');
      }
      const token = randomUUID();
      if (existed) {
        try {
          unlinkSync(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      this.options.beforeLeaseMetadataWrite?.(path);
      writeLeaseMetadataExclusive(path, JSON.stringify({ pid: process.pid, token, startedAt: this.now().toISOString(), ...occurrence }));
      return new AutomationLease(path, token, releaseGuard, () => !compromised);
    } catch (error) {
      try { releaseGuard(); } catch { /* guard was already recovered */ }
      throw error;
    }
  }

  private load(): void {
    // Read-only: every writer creates the dir itself, so an uncreatable one cannot fail boot (5af5aec6).
    this.loadDefinitions();
    this.stateFile = this.readJson(STATE, automationStateFileSchema, {
      version: 1,
      states: {},
    });
    const logs = this.logRows();
    this.logSeq = logs.at(-1)?.seq ?? 0;
  }

  private loadDefinitions(): void {
    this.definitions.clear();
    this.definitionsFile = this.readJson(DEFINITIONS, automationDefinitionsFileSchema, {
      version: 1,
      automations: [],
    });
    const mirror = existsSync(join(this.dataDir, ACTIONS))
      ? this.readJson(ACTIONS, automationDefinitionsFileSchema, { version: 1, automations: [] })
      : undefined;
    for (const raw of definitionRows(this.definitionsFile, mirror)) {
      const parsed = automationDefinitionSchema.safeParse(raw);
      if (parsed.success) this.definitions.set(parsed.data.id, parsed.data);
      else this.warnOnce('definitions', 'Ignored an invalid GitHub automation definition.');
    }
  }

  private persistDefinitions(): void {
    this.pruneTombstones();
    const definitions = [...this.definitions.values()];
    // Mirror first: a crash between the two writes leaves the mirror a superset, never short.
    const actions = definitions.filter((definition) => definition.prepare);
    if (actions.length || existsSync(join(this.dataDir, ACTIONS))) {
      this.atomicJson(ACTIONS, { version: 1, automations: actions.map(encodeDefinition) });
    }
    this.definitionsFile.automations = definitions.map(encodeDefinition);
    this.atomicJson(DEFINITIONS, this.definitionsFile);
  }

  private isTombstoned(id: string): boolean {
    const deletedAt = this.definitionsFile.tombstones?.[id];
    return Boolean(deletedAt && Date.parse(deletedAt) >= this.now().getTime() - RETENTION_MS);
  }

  private pruneTombstones(): void {
    const cutoff = this.now().getTime() - RETENTION_MS;
    this.definitionsFile.tombstones = Object.fromEntries(
      Object.entries(this.definitionsFile.tombstones ?? {}).filter(
        ([, timestamp]) => Date.parse(timestamp) >= cutoff,
      ),
    );
  }

  private readJson<T>(
    filename: string,
    schema: { safeParse(value: unknown): { success: boolean; data?: T } },
    fallback: T,
  ): T {
    const path = join(this.dataDir, filename);
    if (!existsSync(path)) return fallback;
    try {
      const parsed = schema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
      if (parsed.success) return parsed.data as T;
    } catch {
      // Warn once below.
    }
    this.warnOnce(filename, `Ignored corrupt automation state in ${filename}.`);
    return fallback;
  }

  private readNdjson<T>(
    filename: string,
    schema: { safeParse(value: unknown): { success: boolean; data?: T } },
  ): T[] {
    const path = join(this.dataDir, filename);
    if (!existsSync(path)) return [];
    const rows: T[] = [];
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      // Receipts dedupe launches: reading them as empty would re-launch every match, so only the
      // display-only log degrades (EPERM/TCC, telemetry 73c6e796).
      if (filename !== LOG) throw error;
      this.warnOnce(filename, `Could not read ${filename}; continuing without it.`);
      return rows;
    }
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const parsed = schema.safeParse(JSON.parse(line));
        if (parsed.success) rows.push(parsed.data as T);
        else this.warnOnce(filename, `Skipped a malformed row in ${filename}.`);
      } catch {
        this.warnOnce(filename, `Skipped a malformed row in ${filename}.`);
      }
    }
    return rows;
  }

  private atomicJson(filename: string, value: unknown): void {
    mkdirSync(this.dataDir, { recursive: true });
    const path = join(this.dataDir, filename);
    const temporary = `${path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSyncWithRetry(temporary, path);
  }

  private appendNdjson(filename: string, value: unknown): void {
    mkdirSync(this.dataDir, { recursive: true });
    const path = join(this.dataDir, filename);
    const fd = openSync(path, 'a', 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify(value)}\n`);
    } finally {
      closeSync(fd);
    }
  }

  private rewriteNdjson(filename: string, rows: unknown[]): void {
    const path = join(this.dataDir, filename);
    const temporary = `${path}.tmp`;
    writeFileSync(temporary, rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''), {
      mode: 0o600,
    });
    renameSyncWithRetry(temporary, path);
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.options.warn?.(message);
  }
}

function receiptKeyFor(automationId: string, eventId: string): string {
  return `${automationId}:${eventId}`;
}

/**
 * Create metadata without ever truncating a pathname that appeared after the
 * stale check. EEXIST is deliberately surfaced as busy to the lease caller.
 */
function writeLeaseMetadataExclusive(path: string, contents: string): void {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, contents);
  } finally {
    closeSync(fd);
  }
}

/** Metadata written by `acquireLease`, or an empty object for malformed state. */
function readLeaseMetadata(path: string): { pid?: number; token?: string } & PrepareLeaseMetadata | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
    return {
      pid: typeof parsed?.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0 ? parsed.pid : undefined,
      token: typeof parsed?.token === 'string' ? parsed.token : undefined,
      ...(typeof parsed?.occurrenceAt === 'string' && Number.isFinite(Date.parse(parsed.occurrenceAt)) ? { occurrenceAt: parsed.occurrenceAt } : {}),
      ...(parsed?.trigger === 'schedule' || parsed?.trigger === 'catch-up' || parsed?.trigger === 'manual' ? { trigger: parsed.trigger } : {}),
      ...(parsed?.preview === true ? { preview: true as const } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Signal 0 probes a pid without touching the process. `EPERM` means it exists and belongs to
 * somebody else — alive, as far as the lock is concerned. A recycled pid, or a pid from a
 * namespace we do not share, reads as alive and degrades to the age rule: never worse than not
 * looking at all.
 */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class AutomationLease {
  private released = false;

  constructor(
    private readonly path: string,
    private readonly token: string,
    private readonly releaseGuard: () => void,
    private readonly guardIsHealthy: () => boolean = () => true,
  ) {}

  /** False after the lock primitive reports that another owner replaced this guard. */
  isValid(): boolean { return !this.released && this.guardIsHealthy(); }

  release(): void {
    if (this.released) return;
    this.released = true;
    try {
      const owner = JSON.parse(readFileSync(this.path, 'utf8')) as { token?: unknown };
      if (owner.token === this.token) unlinkSync(this.path);
    } catch {
      // Already removed, malformed, or replaced during shutdown cleanup.
    }
    try { this.releaseGuard(); } catch { /* already released or recovered during shutdown */ }
  }
}

function rawId(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const id = (raw as Record<string, unknown>).id;
  return typeof id === 'string' && id ? id : undefined;
}

/** Recover rows dropped by an older cezar. An explicit primary row or deletion always wins. */
export function definitionRows(primary: DefinitionsFile, mirror?: DefinitionsFile): unknown[] {
  const rows = primary.automations.map(decodeDefinition);
  const ids = new Set(primary.automations.map(rawId));
  for (const raw of mirror?.automations ?? []) {
    const id = rawId(raw);
    if (!id || ids.has(id) || Object.hasOwn(primary.tombstones ?? {}, id)) continue;
    const parsed = automationDefinitionSchema.safeParse(decodeDefinition(raw));
    if (!parsed.success || !parsed.data.prepare) continue;
    rows.push(parsed.data);
    ids.add(id);
  }
  return rows;
}

/**
 * On disk a prepare definition keeps its agent task under `action` and has no `task` key. Every
 * released cezar requires `task`, so it ignores the row instead of starting the agent on every
 * occurrence without the script — which would spend exactly what the script saves.
 */
export function encodeDefinition(definition: AutomationDefinition): unknown {
  if (!definition.prepare) return definition;
  const { task, prepare, conversion, ...rest } = definition;
  return { ...rest, action: { prepare, task, ...(conversion ? { conversion } : {}) } };
}

export function decodeDefinition(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  const action = record.action;
  if (record.task !== undefined || !action || typeof action !== 'object' || Array.isArray(action)) return raw;
  const { action: _action, ...rest } = record;
  const { prepare, task, conversion } = action as Record<string, unknown>;
  return { ...rest, task, prepare, ...(conversion !== undefined ? { conversion } : {}) };
}
