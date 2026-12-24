import { isDeepStrictEqual } from 'node:util';
import { appendFileSync, chmodSync, closeSync, cpSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import {
  goalSchema,
  managerMessageSchema,
  routineIdOf,
  type CreateGoalInput,
  type Goal,
  type GoalHandedFrom,
  type GoalHandoff,
  type GoalRoutineRef,
  type GoalPastRoutineRef,
  GOAL_PAST_ROUTINE_REFS_MAX,
  type GoalTaskRef,
  type GoalTryItInput,
  type GoalTryVerdict,
  type GoalPreviewReady,
  type GoalHandedBack,
  type LinkGoalRoutineInput,
  type LinkGoalTaskInput,
  type ManagerMemoryResponse,
  type ManagerMessage,
  type ManagerMessagesResponse,
  type PutManagerMemoryInput,
  type UpdateGoalInput,
  OPENING_BRIEF_ID_PREFIX,
} from '@open-mercato/cezar-contract';
import { collectSecretValues, redactDeep } from '../core/secret-redaction.ts';
import { assertCezarHomeWriteIsSandboxed, managersDir } from '../paths.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import { openAsk, type AskMessage } from './questions.ts';
import { carryOverChecklist, GOAL_TASK_FROM_MESSAGES_MAX, repairChecklistCarry } from './goal-checklist-carry.ts';
import { readRoutinePrEnds, recordTickHistory, type RoutinePrCheck } from './goal-tick-history.ts';
import {
  memoryCompaction,
  memoryResponse,
  persistMemoryResult,
  readMemory,
  removeMemoryEntry,
  renderMemory,
  setMemoryEntry,
  type MemoryFile,
  type MemoryInstructionSource,
  type MemoryRefusal,
} from './memory.ts';

/**
 * Persistent goals per workspace (manager):
 * - `~/.cezar/managers/<managerId>/goals.json`
 * - `~/.cezar/managers/<managerId>/goals/<goalId>/memory.json`
 * - `~/.cezar/managers/<managerId>/goals/<goalId>/chat.ndjson`
 * - `~/.cezar/managers/<managerId>/goals/<goalId>/tick-history.json`
 *
 * Zero-config & additive-zod: missing files read as empty; unknown keys survive round trips;
 * a corrupt file is preserved aside rather than crashing boot or losing data.
 */

const goalsFileSchema = z
  .object({
    version: z.number().int().optional(),
    goals: z.array(z.unknown()).catch([]),
  })
  .passthrough();

/** Set on every write once Quick tasks is retired, so a later goal of that name is never touched. */
const QUICK_TASKS_RETIRED_KEY = 'quickTasksRetired';

/** The old pinned catch-all (item-3ce5f2): its pinned id, or its title from before the id was pinned. */
const isRetiredQuickTasks = (goal: Goal) => goal.id === 'quick-tasks' || goal.title.trim() === 'Quick tasks';

interface GoalRow {
  raw: Record<string, unknown>;
  goal?: Goal;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function mergeGoalRow(row: GoalRow): Record<string, unknown> {
  if (!row.goal) return row.raw;
  const extras = Object.fromEntries(Object.entries(row.raw).filter(([key]) => !(key in goalSchema.shape)));
  return { ...extras, ...row.goal };
}

/** Files cezar owns in a goal folder; anything else is the user's or the agent's, carried by merge-and-delete. */
const INTERNAL_GOAL_FILES = new Set([
  'chat.ndjson',
  'session.json',
  'memory.json',
  'notified-steps.json',
  'tick-history.json',
  'routine-checklist-seen.json',
]);

function extraGoalFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir).filter(
      (entry) => !INTERNAL_GOAL_FILES.has(entry) && !/\.(?:tmp|lock)$/i.test(entry) && !entry.includes('.tmp.'),
    );
  } catch {
    return [];
  }
}

const normalizedMemoryText = (text: string): string =>
  text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

function readFileOrDir(path: string): { kind: 'file'; data: Buffer } | { kind: 'dir'; entries: string[] } | undefined {
  try {
    return { kind: 'file', data: readFileSync(path) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'EISDIR') return undefined;
    try {
      return { kind: 'dir', entries: readdirSync(path).sort() };
    } catch {
      return undefined;
    }
  }
}

function entriesEqual(a: string, b: string): boolean {
  const left = readFileOrDir(a);
  const right = readFileOrDir(b);
  if (!left || !right || left.kind !== right.kind) return false;
  if (left.kind === 'file' && right.kind === 'file') return left.data.equals(right.data);
  if (left.kind === 'dir' && right.kind === 'dir') {
    return left.entries.length === right.entries.length
      && left.entries.every((name, idx) => name === right.entries[idx] && entriesEqual(join(a, name), join(b, name)));
  }
  return false;
}

/**
 * A merged-in chat message as history only: an open question it asked closes, and its review
 * receipt is dropped, so it never reopens as a decision in the target goal's reply line.
 */
function archivedCopy(message: ManagerMessage, id: string, seq: number, at: string): ManagerMessage {
  if (message.kind !== 'assistant') return { ...message, id, seq };
  const { reviewPublishReceipt: _receipt, ...rest } = message;
  const openAsk = rest.ask !== undefined && rest.askAnswer === undefined && rest.askClosed === undefined;
  return { ...rest, id, seq, streaming: false, ...(openAsk ? { askClosed: { reason: 'ended' as const, at, detail: 'Goal merged' } } : {}) };
}

/** The source's memory as it would land in the target: one planner for the dry run and the merge, so they cannot drift. */
function planMemoryCarry(
  target: MemoryFile,
  fromEntries: readonly MemoryFile['entries'][number][],
  fromGoalId: string,
  at: string,
): { file: MemoryFile; moved: number; unmoved: number } {
  let file = target;
  let moved = 0;
  let unmoved = 0;
  const existingKeys = new Set(file.entries.map((entry) => entry.key));
  const suffix = fromGoalId.replace(/[^a-z0-9-]/gi, '').slice(0, 12) || 'merged';
  for (const entry of fromEntries) {
    const norm = normalizedMemoryText(entry.text);
    const alreadyPresent = file.entries.some((existing) =>
      norm ? normalizedMemoryText(existing.text) === norm : existing.text.trim() === entry.text.trim(),
    );
    if (alreadyPresent) continue;
    let key = entry.key;
    if (existingKeys.has(key)) {
      key = `${entry.key.slice(0, 44)}-from-${suffix}`.slice(0, 64);
      let n = 2;
      while (existingKeys.has(key)) {
        key = `${entry.key.slice(0, 40)}-m${n}`.slice(0, 64);
        n += 1;
      }
    }
    const source = entry.source === 'user' ? 'user' : 'manager';
    const next = setMemoryEntry(file, key, { kind: entry.kind, text: entry.text, ...(entry.why ? { why: entry.why } : {}) }, at, source, []);
    // Never persist a refusal's pendingOverflow compaction token into the target as a merge side effect.
    if ('error' in next) {
      unmoved += 1;
      continue;
    }
    file = next;
    existingKeys.add(key);
    moved += 1;
  }
  return { file, moved, unmoved };
}

/** The schema caps (`goalSchema`): a write past them would make the goal unreadable. */
/** Id of a goal's server-seeded opening brief (Variant A, #2779). */
export const openingBriefId = (): string => `${OPENING_BRIEF_ID_PREFIX}${randomUUID()}`;
export const isOpeningBriefId = (id: string): boolean => id.startsWith(OPENING_BRIEF_ID_PREFIX);

export const GOAL_TASK_REFS_MAX = 2000;
export const GOAL_ROUTINE_REFS_MAX = 500;
export const GOAL_LINKS_FULL = { error: 'goal link limit reached', status: 409 } as const;

/** The goal's past automations after `ref` leaves it: newest last, oldest dropped past the cap. */
function pastRefsAfter(goal: Goal, ref: GoalRoutineRef, at: string, name?: string): Pick<Goal, 'pastRoutineRefs'> {
  if (ref.kind !== 'automation') return goal.pastRoutineRefs ? { pastRoutineRefs: goal.pastRoutineRefs } : {};
  const rid = routineIdOf(ref);
  const earlier = (goal.pastRoutineRefs ?? []).filter((past) => routineIdOf(past) !== rid);
  const past: GoalPastRoutineRef = {
    kind: 'automation', projectId: ref.projectId, automationId: ref.automationId,
    ...(name ? { name: name.slice(0, 200) } : {}), linkedAt: ref.linkedAt, unlinkedAt: at,
  };
  return { pastRoutineRefs: [...earlier, past].slice(-GOAL_PAST_ROUTINE_REFS_MAX) };
}
export { GOAL_TASK_FROM_MESSAGES_MAX };

/** Equal but for `updatedAt`: a write that changes nothing else is a no-op. */
function sameGoal(a: Goal, b: Goal): boolean {
  return a === b || isDeepStrictEqual({ ...a, updatedAt: '' }, { ...b, updatedAt: '' });
}

/** A goal still holding old checklist items the carry-over has not seen. */
function needsChecklistCarry(goal: Goal): boolean {
  if ((goal.checklist?.mine?.length ?? 0) === 0) return false;
  return goal.checklistCarriedAt === undefined || goal.checklistCarryRepairedAt === undefined;
}

/** `onDisk` also refuses an id whose directory is still on disk, so no new goal inherits an old chat. */
function makeGoalId(title: string, existingIds: ReadonlySet<string>, onDisk: (id: string) => boolean = () => false): string {
  const free = (id: string) => !existingIds.has(id) && !onDisk(id);
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '') || 'goal';
  if (free(base)) return base;
  for (let i = 0; i < 16; i += 1) {
    const candidate = `${base.slice(0, 55)}-${randomBytes(3).toString('hex')}`;
    if (free(candidate)) return candidate;
  }
  return `goal-${randomBytes(6).toString('hex')}`;
}

const goalSessionSchema = z.object({
  sessionId: z.string().optional(),
  sessionKey: z.string().optional(),
  /** The workspace chat's resume rule applies to a goal thread too (spec 2026-11-21 § 2.2). Absent: an older file, never resumed. */
  meta: z.object({
    startedAt: z.string(),
    lastAt: z.string(),
    turns: z.number().int().min(0),
    contextTokens: z.number().int().min(0).optional(),
    /** The goal context this transcript was last shown in full (`goalContextBlock`). */
    contextDigest: z.string().optional(),
    /** A goal chat or follow-up turn showed the goal guidance; a routine's turn never does. */
    guidanceShown: z.boolean().optional(),
  }).optional().catch(undefined),
});
export type GoalSessionState = z.infer<typeof goalSessionSchema>;

export class GoalsStore {
  private readonly warned = new Set<string>();
  private readonly secrets = collectSecretValues();
  /** In-memory live streaming messages keyed by `<managerId>\0<goalId>\0<messageId>`. */
  private readonly live = new Map<string, ManagerMessage>();

  constructor(
    private readonly warn: (message: string) => void = (message) => console.warn(message),
    /** Every write to a workspace's goals (create, edit, done, task and routine links, delete): the
     *  server turns it into a `goal-change` workspace event so open goal pages refresh. */
    private readonly onChange?: (managerId: string) => void,
  ) {}

  private automationName?: (projectId: string, automationId: string) => string | undefined;

  /** How a routine leaving a goal by any path (cockpit, CLI, manager) gets its name recorded. */
  nameAutomationsWith(resolve: (projectId: string, automationId: string) => string | undefined): void {
    this.automationName = resolve;
  }

  /** The name a leaving automation keeps on its past rows: the caller's, else the resolver's. */
  private leavingName(ref: GoalRoutineRef, name?: string): string | undefined {
    if (name || ref.kind !== 'automation') return name;
    try { return this.automationName?.(ref.projectId, ref.automationId); } catch { return undefined; }
  }

  private liveKey(managerId: string, goalId: string, messageId: string): string {
    return `${managerId}\0${goalId}\0${messageId}`;
  }

  private livePrefix(managerId: string, goalId: string): string {
    return `${managerId}\0${goalId}\0`;
  }

  private sessionPath(managerId: string, goalId: string): string {
    return join(this.goalDir(managerId, goalId), 'session.json');
  }

  private warnOnce(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    this.warn(message);
  }

  private managerDir(managerId: string): string {
    return join(managersDir(), managerId);
  }

  private goalsPath(managerId: string): string {
    return join(this.managerDir(managerId), 'goals.json');
  }

  goalDir(managerId: string, goalId: string): string {
    return join(this.managerDir(managerId), 'goals', goalId);
  }

  private chatPath(managerId: string, goalId: string): string {
    return join(this.goalDir(managerId, goalId), 'chat.ndjson');
  }

  private ensureDir(dir: string): void {
    assertCezarHomeWriteIsSandboxed(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(dir, 0o700);
    } catch {
      // best effort on filesystems without POSIX modes
    }
  }

  /** Parsed goals.json per workspace, reused while the file is unchanged: a goal page, the goal
   *  list and every followed task's change read it many times a second. Writes replace the file
   *  (tmp + rename), so its identity changes with every save. Callers never mutate a goal in place
   *  (`mutate` and `sameGoal` already rely on that); tests freeze the cached rows to keep it so. */
  private readonly rowsCache = new Map<string, { signature: string; read: { file: Record<string, unknown>; rows: GoalRow[]; corrupt: false } }>();

  private readRows(managerId: string): { file: Record<string, unknown>; rows: GoalRow[]; corrupt: boolean } {
    const path = this.goalsPath(managerId);
    // One descriptor for the signature and the content, so both describe the same file.
    let fd: number;
    try {
      fd = openSync(path, 'r');
    } catch (error) {
      this.rowsCache.delete(path);
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { file: { version: 1 }, rows: [], corrupt: false };
      this.warnOnce(`[cezar] ${path} is unreadable; goals start empty`);
      return { file: { version: 1 }, rows: [], corrupt: true };
    }
    let signature: string;
    let parsed: z.infer<typeof goalsFileSchema>;
    try {
      const stat = fstatSync(fd);
      signature = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      const hit = this.rowsCache.get(path);
      if (hit?.signature === signature) return hit.read;
      this.rowsCache.delete(path);
      parsed = goalsFileSchema.parse(JSON.parse(readFileSync(fd, 'utf8')));
    } catch {
      this.warnOnce(`[cezar] ${path} is unreadable; goals start empty`);
      return { file: { version: 1 }, rows: [], corrupt: true };
    } finally {
      closeSync(fd);
    }
    const { goals, ...file } = parsed;
    const rows = goals.flatMap((entry): GoalRow[] => {
      if (typeof entry !== 'object' || entry === null) return [];
      const result = goalSchema.safeParse(entry);
      if (!result.success) this.warnOnce(`[cezar] ${path}: skipped an invalid goal entry`);
      return [{ raw: entry as Record<string, unknown>, ...(result.success ? { goal: result.data } : {}) }];
    });
    const read = { file: { version: 1, ...file }, rows, corrupt: false as const };
    this.rowsCache.set(path, { signature, read: process.env.VITEST ? deepFreeze(read) : read });
    return read;
  }

  list(managerId: string): Goal[] {
    const { file, rows } = this.readRows(managerId);
    let goals = rows.flatMap((row) => (row.goal ? [row.goal] : []));
    // A read retires the old Quick tasks goal too; `mutate` does the work, as on every write.
    if (file[QUICK_TASKS_RETIRED_KEY] !== true && goals.some(isRetiredQuickTasks) && !this.retireFailed.has(managerId) && !this.retireReadFailed.has(managerId)) {
      try {
        goals = this.mutate(managerId, (current) => current);
      } catch {
        // goals.json could not be written (a read-only home): reads stop retrying, the next real write tries again.
        this.retireReadFailed.add(managerId);
        this.warnOnce(`[cezar] Could not retire the Quick tasks goal of workspace ${managerId}`);
      }
    }
    return goals.some(needsChecklistCarry) ? this.carryOverChecklists(managerId, goals) : goals;
  }

  /**
   * The one-time removal of the Quick tasks goal, run by every write until it succeeds: its tasks and
   * routines stay, unfiled, and its chat moves aside to `<id>.retired-<ms>` FIRST, so the file is
   * stamped retired only once no goal directory of that id is left. A failed move keeps the goal.
   */
  private retireQuickTasks(managerId: string, file: Record<string, unknown>, goals: Goal[]): { goals: Goal[]; retired: boolean } {
    if (file[QUICK_TASKS_RETIRED_KEY] === true) return { goals, retired: true };
    const retiring = goals.filter(isRetiredQuickTasks);
    if (!retiring.length) return { goals, retired: true };
    if (this.retireFailed.has(managerId)) return { goals, retired: false };
    try {
      for (const { id: goalId } of retiring) {
        const dir = this.goalDir(managerId, goalId);
        if (existsSync(dir)) {
          assertCezarHomeWriteIsSandboxed(dir);
          renameSync(dir, `${dir}.retired-${Date.now()}`);
        }
        const prefix = this.livePrefix(managerId, goalId);
        for (const key of this.live.keys()) if (key.startsWith(prefix)) this.live.delete(key);
        this.chatCache.delete(this.chatPath(managerId, goalId));
      }
    } catch {
      this.retireFailed.add(managerId);
      this.warnOnce(`[cezar] Could not retire the Quick tasks goal of workspace ${managerId}`);
      return { goals, retired: false };
    }
    const ids = new Set(retiring.map((goal) => goal.id));
    return { goals: goals.filter((goal) => !ids.has(goal.id)), retired: true };
  }

  private readonly retireFailed = new Set<string>();
  /** Workspaces whose read-path retirement could not write goals.json; only a write retries them. */
  private readonly retireReadFailed = new Set<string>();

  private readonly carrying = new Set<string>();
  /** A workspace whose carry-over failed (a read-only home) is not retried on every read. */
  private readonly carryFailed = new Set<string>();

  /**
   * The one-time checklist carry-over (spec 2026-12-17-goal-checklist-removal § Migration), lazily on
   * the first read after upgrade. Additive and idempotent; a failure leaves the goals as they read.
   */
  private carryOverChecklists(managerId: string, goals: Goal[]): Goal[] {
    if (this.carrying.has(managerId) || this.carryFailed.has(managerId)) return goals;
    this.carrying.add(managerId);
    try {
      const at = new Date().toISOString();
      const notes = new Map<string, string[]>();
      const next = this.mutate(managerId, (current) => current.map((goal) => {
        if (!needsChecklistCarry(goal)) return goal;
        if (goal.checklistCarriedAt !== undefined) return repairChecklistCarry(goal, at);
        const carried = carryOverChecklist(goal, at);
        // A done goal still migrates, but gets no notice in its finished chat.
        if (carried.notStarted.length && goal.status !== 'done') notes.set(goal.id, carried.notStarted);
        return carried.goal;
      }));
      for (const [goalId, titles] of notes) {
        const id = `checklist-carry:${goalId}`;
        if (this.allMessages(managerId, goalId).some((message) => message.id === id)) continue;
        this.persistMessage(managerId, goalId, {
          id,
          seq: this.nextSeq(managerId, goalId),
          at,
          kind: 'notice',
          text: ['Carried over from the old checklist, not started yet:', ...titles.map((title) => `- ${title}`)].join('\n'),
        });
      }
      return next;
    } catch {
      this.carryFailed.add(managerId);
      this.warnOnce(`[cezar] Could not carry over the old goal checklists of workspace ${managerId}`);
      return goals;
    } finally {
      this.carrying.delete(managerId);
    }
  }

  get(managerId: string, goalId: string): Goal | undefined {
    return this.list(managerId).find((goal) => goal.id === goalId);
  }

  /**
   * Routine steps that wait on the user and were never announced (item-e188be): records them and
   * returns the new ones. The first read only records, so an existing backlog never notifies.
   */
  claimRoutineSteps(managerId: string, goalId: string, ids: readonly string[]): string[] {
    const dir = this.goalDir(managerId, goalId);
    const path = join(dir, 'notified-steps.json');
    let seen: string[] | undefined;
    try {
      const parsed = z.object({ seen: z.array(z.string()) }).safeParse(JSON.parse(readFileSync(path, 'utf8')));
      if (parsed.success) seen = parsed.data.seen;
    } catch {
      // Missing or unreadable: the baseline below records what is open now.
    }
    const known = new Set(seen ?? []);
    const fresh = ids.filter((id) => !known.has(id));
    if (seen !== undefined && !fresh.length) return [];
    try {
      this.ensureDir(dir);
      atomicWriteJsonSync(path, { seen: [...known, ...fresh].slice(-500) });
    } catch {
      this.warnOnce(`[cezar] Could not record announced routine steps in ${path}`);
      return [];
    }
    return seen === undefined ? [] : fresh;
  }

  routinePrEnds(managerId: string, goalId: string): ReturnType<typeof readRoutinePrEnds> {
    const path = join(this.goalDir(managerId, goalId), 'tick-history.json');
    try {
      return readRoutinePrEnds(path);
    } catch {
      this.warnOnce(`[cezar] Could not read checklist tick history in ${path}`);
      return {};
    }
  }

  observeRoutinePrs(managerId: string, goalId: string, checks: readonly RoutinePrCheck[], aliases: ReadonlyMap<string, string>): void {
    if (!checks.length && !aliases.size) return;
    const goal = this.get(managerId, goalId);
    if (!goal) return;
    const dir = this.goalDir(managerId, goalId);
    const path = join(dir, 'tick-history.json');
    try {
      recordTickHistory(path, goal, () => this.ensureDir(dir), checks, aliases);
    } catch {
      this.warnOnce(`[cezar] Could not record checklist tick history in ${path}`);
    }
  }

  mutate(managerId: string, change: (goals: Goal[]) => Goal[]): Goal[] {
    const { file, rows, corrupt } = this.readRows(managerId);
    const path = this.goalsPath(managerId);
    if (corrupt && existsSync(path)) renameSync(path, `${path}.corrupt-${Date.now()}`);
    const invalid = rows.filter((row) => !row.goal);
    const byId = new Map(rows.flatMap((row) => (row.goal ? [[row.goal.id, row] as const] : [])));
    const stored = rows.flatMap((row) => (row.goal ? [row.goal] : []));
    const retirement = this.retireQuickTasks(managerId, file, stored);
    const current = retirement.goals;
    const next = change(current);
    // A refused or no-op change returns the same goals: no rewrite, no change event (#2616 review).
    const unchanged = next.length === current.length && next.every((goal, index) => sameGoal(goal, current[index]!));
    // Nothing retired either: the stamp waits for the next real write.
    if (!corrupt && unchanged && current.length === stored.length) return current;
    this.ensureDir(this.managerDir(managerId));
    atomicWriteJsonSync(path, {
      ...file,
      version: 1,
      ...(retirement.retired ? { [QUICK_TASKS_RETIRED_KEY]: true } : {}),
      goals: [...next.map((goal) => mergeGoalRow({ raw: byId.get(goal.id)?.raw ?? {}, goal })), ...invalid.map(mergeGoalRow)],
    });
    this.onChange?.(managerId);
    return next;
  }

  create(managerId: string, input: CreateGoalInput, at: string): Goal {
    let created!: Goal;
    this.mutate(managerId, (goals) => {
      const existingIds = new Set(goals.map((g) => g.id));
      const id = makeGoalId(input.title, existingIds, (candidate) => existsSync(this.goalDir(managerId, candidate)));
      created = {
        id,
        managerId,
        title: input.title.trim(),
        ...(input.purpose?.trim() ? { purpose: input.purpose.trim() } : {}),
        kind: input.kind ?? 'once',
        status: 'active',
        ...(input.projects && input.projects.length > 0 ? { projects: [...new Set(input.projects)] } : {}),
        ...(input.settings ? { settings: input.settings } : {}),
        taskRefs: [],
        routineRefs: [],
        createdAt: at,
        updatedAt: at,
      };
      return [...goals, created];
    });
    return created;
  }

  update(managerId: string, goalId: string, input: UpdateGoalInput, at: string): Goal | undefined {
    let updated: Goal | undefined;
    this.mutate(managerId, (goals) =>
      goals.map((goal) => {
        if (goal.id !== goalId) return goal;
        const { purpose: _prevPurpose, projects: _prevProjects, settings: _prevSettings, color: _prevColor, ...base } = goal;
        const nextColor = input.color === null ? undefined : input.color ?? goal.color;
        const nextPurpose =
          input.purpose === null
            ? undefined
            : input.purpose !== undefined
              ? input.purpose.trim() || undefined
              : goal.purpose;
        const nextProjects =
          input.projects === null
            ? undefined
            : input.projects !== undefined
              ? input.projects.length > 0
                ? [...new Set(input.projects)]
                : undefined
              : goal.projects;
        const mergedSettings =
          input.settings !== undefined ? { ...(goal.settings ?? {}), ...input.settings } : goal.settings;
        updated = {
          ...base,
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(nextPurpose !== undefined ? { purpose: nextPurpose } : {}),
          ...(input.kind !== undefined ? { kind: input.kind } : {}),
          ...(nextProjects !== undefined ? { projects: nextProjects } : {}),
          ...(mergedSettings && Object.keys(mergedSettings).length > 0 ? { settings: mergedSettings } : {}),
          ...(nextColor ? { color: nextColor } : {}),
          updatedAt: at,
        };
        return updated;
      }),
    );
    return updated;
  }

  /** Reasons a goal is not empty (cannot be directly deleted without merging first). */
  nonEmptyReasons(managerId: string, goalId: string): string[] {
    const goal = this.get(managerId, goalId);
    if (!goal) return [];
    const reasons: string[] = [];
    if (goal.taskRefs.length > 0) reasons.push('tasks');
    if (goal.routineRefs.length > 0) reasons.push('routines');
    if (this.memory(managerId, goalId).entries.length > 0) reasons.push('memory');
    if (extraGoalFiles(this.goalDir(managerId, goalId)).length > 0) reasons.push('files');
    // A handoff links this goal to another workspace's goal; deleting it would leave that link dangling.
    if ((goal.handoffs ?? []).length > 0 || goal.handedFrom) reasons.push('handoffs');
    const messages = this.allMessages(managerId, goalId);
    const userCount = messages.filter((message) => message.kind === 'user').length;
    // A seeded opening brief is the server's, not a conversation (#2779).
    const assistantCount = messages.filter((message) => message.kind === 'assistant' && !isOpeningBriefId(message.id)).length;
    if (userCount > 1 || assistantCount > 0) reasons.push('chat history');
    return reasons;
  }

  /** Dry-run capacity check before merge-and-delete so a blocked target is left byte-identical. */
  canMergeAndDelete(
    managerId: string,
    fromGoalId: string,
    targetGoalId: string,
    at: string,
  ): { ok: true } | { ok: false; reason: string } {
    if (fromGoalId === targetGoalId) return { ok: false, reason: 'cannot merge a goal into itself' };
    const from = this.get(managerId, fromGoalId);
    const into = this.get(managerId, targetGoalId);
    if (!from || !into) return { ok: false, reason: 'goal not found' };
    const existingTasks = new Set(into.taskRefs.map((r) => `${r.projectId}/${r.runId}`));
    const addedTasks = from.taskRefs.filter((r) => !existingTasks.has(`${r.projectId}/${r.runId}`)).length;
    if (into.taskRefs.length + addedTasks > GOAL_TASK_REFS_MAX) {
      return { ok: false, reason: 'target goal cannot fit all tasks' };
    }
    const existingRoutines = new Set(into.routineRefs.map((r) => routineIdOf(r)));
    const addedRoutines = from.routineRefs.filter((r) => !existingRoutines.has(routineIdOf(r))).length;
    if (into.routineRefs.length + addedRoutines > GOAL_ROUTINE_REFS_MAX) {
      return { ok: false, reason: 'target goal cannot fit all routines' };
    }
    if ((from.handoffs ?? []).length > 0 || from.handedFrom) {
      return { ok: false, reason: `“${from.title}” is linked to another workspace by a handoff` };
    }
    const fromMem = this.memory(managerId, fromGoalId).entries;
    if (fromMem.length > 0 && planMemoryCarry(this.memoryFile(managerId, targetGoalId), fromMem, fromGoalId, at).unmoved > 0) {
      return { ok: false, reason: 'target memory could not fit all entries' };
    }
    return { ok: true };
  }

  /** Merge `fromGoalId` into `targetGoalId`: move tasks and routines, mark `fromGoalId` done, and note both chats. */
  merge(
    managerId: string,
    fromGoalId: string,
    targetGoalId: string,
    at: string,
    opts: { carryContents?: boolean } = {},
  ): {
    merged: Goal;
    target: Goal;
    movedTasks: number;
    movedRoutines: number;
    movedMemory: number;
    unmovedMemory: number;
    movedMessages: number;
    movedFiles: number;
  } | undefined {
    if (fromGoalId === targetGoalId) return undefined;
    const initialFrom = this.get(managerId, fromGoalId);
    const initialInto = this.get(managerId, targetGoalId);
    if (!initialFrom || !initialInto) return undefined;

    // Only merge-and-delete carries chat, memory and files; plain merge leaves them on the done source goal.
    // Run carry-over before mutating goals.json and make each step idempotent so a mid-merge disk error can be retried cleanly.
    let movedMemory = 0;
    let unmovedMemory = 0;
    let movedFiles = 0;
    let movedMessages = 0;

    if (opts.carryContents) {
      const fromMem = this.memory(managerId, fromGoalId).entries;
      if (fromMem.length > 0) {
        const planned = planMemoryCarry(this.memoryFile(managerId, targetGoalId), fromMem, fromGoalId, at);
        movedMemory = planned.moved;
        unmovedMemory = planned.unmoved;
        if (planned.moved > 0) persistMemoryResult(this.goalDir(managerId, targetGoalId), planned.file);
      }

      const fromDir = this.goalDir(managerId, fromGoalId);
      const toDir = this.goalDir(managerId, targetGoalId);
      const extras = extraGoalFiles(fromDir);
      if (extras.length > 0) {
        this.ensureDir(toDir);
        for (const name of extras) {
          const src = join(fromDir, name);
          let dest = join(toDir, name);
          // Retry-safe: if an identical copy already exists in target, skip instead of creating name-2.
          let alreadyCopied = false;
          let n = 2;
          while (existsSync(dest)) {
            if (entriesEqual(src, dest)) {
              alreadyCopied = true;
              break;
            }
            dest = join(toDir, `${name}-${n}`);
            n += 1;
          }
          if (alreadyCopied) continue;
          cpSync(src, dest, { recursive: true });
          movedFiles += 1;
        }
      }

      const carried = this.allMessages(managerId, fromGoalId).filter((message) => {
        if (message.kind === 'user') return Boolean(message.text.trim() || message.attachments?.length);
        if (message.kind === 'assistant') return Boolean(!message.streaming && (message.text.trim() || message.error));
        return false;
      });
      if (carried.length > 0) {
        const existingIds = new Set(this.allMessages(managerId, targetGoalId).map((message) => message.id));
        const headerId = `merged-chat:${fromGoalId}:header`;
        let seq = this.nextSeq(managerId, targetGoalId);
        if (!existingIds.has(headerId)) {
          this.persistMessage(managerId, targetGoalId, {
            id: headerId,
            seq,
            at,
            kind: 'notice',
            text: `Archived chat merged from “${initialFrom.title}”:`,
          });
          existingIds.add(headerId);
          seq += 1;
        }
        for (const message of carried) {
          const carriedId = `merged-chat:${fromGoalId}:${message.id}`;
          if (existingIds.has(carriedId)) continue;
          this.persistMessage(managerId, targetGoalId, archivedCopy(message, carriedId, seq, at));
          existingIds.add(carriedId);
          seq += 1;
          movedMessages += 1;
        }
      }
    }

    let merged: Goal | undefined;
    let target: Goal | undefined;
    let movedTasks = 0;
    let movedRoutines = 0;
    this.mutate(managerId, (goals) => {
      const from = goals.find((g) => g.id === fromGoalId);
      const into = goals.find((g) => g.id === targetGoalId);
      if (!from || !into) return goals;
      const existingTasks = new Set(into.taskRefs.map((r) => `${r.projectId}/${r.runId}`));
      const nextTasks = [...into.taskRefs];
      // Past the cap a ref stays on the merged goal rather than vanishing (#2616 review).
      const leftTasks: typeof from.taskRefs = [];
      for (const ref of from.taskRefs) {
        const key = `${ref.projectId}/${ref.runId}`;
        if (existingTasks.has(key)) continue;
        if (nextTasks.length < GOAL_TASK_REFS_MAX) {
          existingTasks.add(key);
          nextTasks.push(ref);
          movedTasks += 1;
        } else leftTasks.push(ref);
      }
      const existingRoutines = new Set(into.routineRefs.map((r) => routineIdOf(r)));
      const nextRoutines = [...into.routineRefs];
      const leftRoutines: typeof from.routineRefs = [];
      for (const ref of from.routineRefs) {
        const key = routineIdOf(ref);
        if (existingRoutines.has(key)) continue;
        if (nextRoutines.length < GOAL_ROUTINE_REFS_MAX) {
          existingRoutines.add(key);
          nextRoutines.push(ref);
          movedRoutines += 1;
        } else leftRoutines.push(ref);
      }
      const nextProjects = [...new Set([...(into.projects ?? []), ...(from.projects ?? [])])];
      target = {
        ...into,
        ...(nextProjects.length > 0 ? { projects: nextProjects } : {}),
        taskRefs: nextTasks,
        routineRefs: nextRoutines,
        updatedAt: at,
      };
      const { pausedAt: _pausedAt, ...fromBase } = from;
      merged = {
        ...fromBase,
        status: 'done',
        doneAt: at,
        taskRefs: leftTasks,
        routineRefs: leftRoutines,
        updatedAt: at,
      };
      return goals.map((g) => (g.id === fromGoalId ? merged! : g.id === targetGoalId ? target! : g));
    });
    if (!merged || !target) return undefined;

    this.appendQuietNote(managerId, merged.id, `Merged into “${target.title}”.`, at);
    const movedParts = [
      `${movedTasks} ${movedTasks === 1 ? 'task' : 'tasks'}`,
      ...(movedRoutines ? [`${movedRoutines} ${movedRoutines === 1 ? 'routine' : 'routines'}`] : []),
      ...(movedMemory ? [`${movedMemory} memory ${movedMemory === 1 ? 'entry' : 'entries'}`] : []),
      ...(movedMessages ? [`${movedMessages} chat ${movedMessages === 1 ? 'message' : 'messages'}`] : []),
      ...(movedFiles ? [`${movedFiles} ${movedFiles === 1 ? 'file' : 'files'}`] : []),
    ];
    this.appendQuietNote(
      managerId,
      target.id,
      `“${merged.title}” merged in: ${movedParts.join(', ')} moved here.`,
      at,
    );
    return { merged, target, movedTasks, movedRoutines, movedMemory, unmovedMemory, movedMessages, movedFiles };
  }

  remove(managerId: string, goalId: string): boolean {
    let existed = false;
    this.mutate(managerId, (goals) => {
      const next = goals.filter((goal) => {
        if (goal.id === goalId) {
          existed = true;
          return false;
        }
        return true;
      });
      return next;
    });
    if (existed) {
      const prefix = this.livePrefix(managerId, goalId);
      for (const key of this.live.keys()) {
        if (key.startsWith(prefix)) this.live.delete(key);
      }
      const dir = this.goalDir(managerId, goalId);
      if (existsSync(dir)) {
        assertCezarHomeWriteIsSandboxed(dir);
        rmSync(dir, { recursive: true, force: true });
      }
    }
    return existed;
  }

  /** Link a task to this goal; enforces at most one goal per task within a workspace. */
  linkTask(managerId: string, goalId: string, input: LinkGoalTaskInput, at: string, job?: GoalTaskRef['job']): Goal | typeof GOAL_LINKS_FULL | undefined {
    let target: Goal | undefined;
    let full = false;
    this.mutate(managerId, (goals) => {
      const goal = goals.find((candidate) => candidate.id === goalId);
      if (!goal) return goals;
      const linked = goal.taskRefs.some((ref) => ref.projectId === input.projectId && ref.runId === input.runId);
      if (!linked && goal.taskRefs.length >= GOAL_TASK_REFS_MAX) {
        full = true;
        return goals;
      }
      // A move keeps what the task's link knew: the message that started it (its chip) and its Try it.
      const previous = goals.flatMap((candidate) => candidate.id === goalId ? [] : candidate.taskRefs)
        .find((ref) => ref.projectId === input.projectId && ref.runId === input.runId);
      const carried = previous ? {
        ...(previous.fromMessageIds ? { fromMessageIds: previous.fromMessageIds } : {}),
        ...(previous.tryIt ? { tryIt: previous.tryIt } : {}),
        ...(previous.tryVerdict ? { tryVerdict: previous.tryVerdict } : {}),
        ...(previous.previewReady ? { previewReady: previous.previewReady } : {}),
      } : {};
      return goals.map((goal) => {
        const filtered = goal.taskRefs.filter(
          (ref) => !(ref.projectId === input.projectId && ref.runId === input.runId),
        );
        if (goal.id !== goalId) {
          return filtered.length === goal.taskRefs.length ? goal : { ...goal, taskRefs: filtered, updatedAt: at };
        }
        const existing = goal.taskRefs.find(
          (ref) => ref.projectId === input.projectId && ref.runId === input.runId,
        );
        const taskRefs = existing
          ? (job && (!existing.job || existing.job.requestedAt <= job.requestedAt)
            ? goal.taskRefs.map((ref) => ref === existing ? { ...ref, job } : ref)
            : goal.taskRefs)
          : [...filtered, { projectId: input.projectId, runId: input.runId, linkedAt: at, ...carried, ...(job ? { job } : {}) }];
        target = { ...goal, taskRefs, updatedAt: at };
        return target;
      });
    });
    return full ? GOAL_LINKS_FULL : target;
  }

  /** Updates one task ref in place; `null` when the goal does not link that task. */
  private updateTaskRef(
    managerId: string,
    goalId: string,
    projectId: string,
    runId: string,
    change: (ref: GoalTaskRef) => GoalTaskRef,
    at: string,
  ): { goal: Goal; ref: GoalTaskRef } | null | undefined {
    let result: { goal: Goal; ref: GoalTaskRef } | null | undefined;
    this.mutate(managerId, (goals) => goals.map((goal) => {
      if (goal.id !== goalId) return goal;
      const current = goal.taskRefs.find((ref) => ref.projectId === projectId && ref.runId === runId);
      if (!current) {
        result = null;
        return goal;
      }
      const ref = change(current);
      if (isDeepStrictEqual(ref, current)) {
        result = { goal, ref };
        return goal;
      }
      const next = { ...goal, taskRefs: goal.taskRefs.map((entry) => (entry === current ? ref : entry)), updatedAt: at };
      result = { goal: next, ref };
      return next;
    }));
    return result;
  }

  /** R1: the goal-chat user messages whose turn started this task (merged, deduped, newest kept). */
  stampTaskMessages(managerId: string, goalId: string, projectId: string, runId: string, messageIds: readonly string[], at: string): boolean {
    if (!messageIds.length) return false;
    const result = this.updateTaskRef(managerId, goalId, projectId, runId, (ref) => {
      const merged = [...new Set([...(ref.fromMessageIds ?? []), ...messageIds])].slice(-GOAL_TASK_FROM_MESSAGES_MAX);
      return isDeepStrictEqual(merged, ref.fromMessageIds) ? ref : { ...ref, fromMessageIds: merged };
    }, at);
    return Boolean(result);
  }

  /** R3: `cez manager goal task try`: sets "ready to try" (a new one asks again); `null` clears both. A Try it ends "preview ready". */
  setTaskTryIt(managerId: string, goalId: string, projectId: string, runId: string, tryIt: GoalTryItInput | null, at: string): { goal: Goal; ref: GoalTaskRef } | null | undefined {
    return this.updateTaskRef(managerId, goalId, projectId, runId, ({ tryIt: _old, tryVerdict: _verdict, previewReady: _preview, ...ref }) =>
      tryIt ? { ...ref, tryIt: { ...tryIt, at } } : ref, at);
  }

  /** `cez manager goal task preview-ready`: the preview was rebuilt and wants a Restart; `null` clears it. */
  setTaskPreviewReady(
    managerId: string,
    goalId: string,
    projectId: string,
    runId: string,
    previewReady: Omit<GoalPreviewReady, 'at' | 'restartRequestedAt'> | null,
    at: string,
  ): { goal: Goal; ref: GoalTaskRef } | null | undefined {
    return this.updateTaskRef(managerId, goalId, projectId, runId, ({ previewReady: _old, ...ref }) =>
      previewReady ? { ...ref, previewReady: { ...previewReady, at } } : ref, at);
  }

  /** The user pressed Restart preview. `'no-preview'` when nothing is waiting for one. */
  requestPreviewRestart(managerId: string, goalId: string, projectId: string, runId: string, at: string): { goal: Goal; ref: GoalTaskRef } | 'no-preview' | null | undefined {
    const current = this.get(managerId, goalId)?.taskRefs.find((ref) => ref.projectId === projectId && ref.runId === runId);
    if (current && !current.previewReady) return 'no-preview';
    return this.updateTaskRef(managerId, goalId, projectId, runId, (ref) => ref.previewReady
      ? { ...ref, previewReady: { ...ref.previewReady, restartRequestedAt: at } }
      : ref, at);
  }

  /** For you's hand-back: the manager has this task's need; newer task activity asks the user again. */
  setTaskHandedBack(managerId: string, goalId: string, projectId: string, runId: string, need: GoalHandedBack['need'], at: string): { goal: Goal; ref: GoalTaskRef } | null | undefined {
    return this.updateTaskRef(managerId, goalId, projectId, runId, (ref) => ({ ...ref, handedBack: { need, at } }), at);
  }

  /** For you history's Reopen (spec 2026-12-18-for-you-history): the verdict or hand-back is undone, so the item asks again. */
  clearTaskDecision(managerId: string, goalId: string, projectId: string, runId: string, field: 'tryVerdict' | 'handedBack', at: string): { goal: Goal; ref: GoalTaskRef } | null | undefined {
    return this.updateTaskRef(managerId, goalId, projectId, runId, (ref) => {
      if (!ref[field]) return ref;
      const { [field]: _gone, ...rest } = ref;
      return rest;
    }, at);
  }

  /** History's Keep after a Reopen: puts the earlier verdict or hand-back back, with its own time. */
  restoreTaskDecision(
    managerId: string,
    goalId: string,
    projectId: string,
    runId: string,
    restore: { tryVerdict: GoalTryVerdict } | { handedBack: GoalHandedBack },
    at: string,
  ): { goal: Goal; ref: GoalTaskRef } | null | undefined {
    return this.updateTaskRef(managerId, goalId, projectId, runId, (ref) => ('tryVerdict' in restore && !ref.tryIt ? ref : { ...ref, ...restore }), at);
  }

  /** The user's Looks good / Not yet on a task's Try it. `'no-try'` when nothing is to try. */
  setTaskTryVerdict(
    managerId: string,
    goalId: string,
    projectId: string,
    runId: string,
    verdict: Omit<GoalTryVerdict, 'at'>,
    at: string,
  ): { goal: Goal; ref: GoalTaskRef } | 'no-try' | null | undefined {
    const current = this.get(managerId, goalId)?.taskRefs.find((ref) => ref.projectId === projectId && ref.runId === runId);
    if (current && !current.tryIt) return 'no-try';
    return this.updateTaskRef(managerId, goalId, projectId, runId, (ref) => ref.tryIt
      ? { ...ref, tryVerdict: { verdict: verdict.verdict, ...(verdict.note ? { note: verdict.note } : {}), at } }
      : ref, at);
  }

  /** An approved handoff's two ends (#uc=handoff): `handoffs` on the asking goal, `handedFrom` on the new one. */
  linkHandoff(managerId: string, goalId: string, link: { handoff: GoalHandoff } | { handedFrom: GoalHandedFrom }, at: string): Goal | undefined {
    let target: Goal | undefined;
    this.mutate(managerId, (goals) =>
      goals.map((goal) => {
        if (goal.id !== goalId) return goal;
        target = 'handoff' in link
          // Newest last; the cap drops the oldest rather than refusing an approved handoff.
          ? { ...goal, handoffs: [...(goal.handoffs ?? []), link.handoff].slice(-50), updatedAt: at }
          : { ...goal, handedFrom: link.handedFrom, updatedAt: at };
        return target;
      }),
    );
    return target;
  }

  unlinkTask(managerId: string, goalId: string, projectId: string, runId: string, at: string): Goal | undefined {
    let target: Goal | undefined;
    this.mutate(managerId, (goals) =>
      goals.map((goal) => {
        if (goal.id !== goalId) return goal;
        const taskRefs = goal.taskRefs.filter((ref) => !(ref.projectId === projectId && ref.runId === runId));
        target = { ...goal, taskRefs, updatedAt: at };
        return target;
      }),
    );
    return target;
  }

  /** Link a manager job or project automation to this goal; unlinks from any other goal in this workspace. */
  linkRoutine(managerId: string, goalId: string, input: LinkGoalRoutineInput, at: string): Goal | typeof GOAL_LINKS_FULL | undefined {
    const rid = routineIdOf(input);
    let target: Goal | undefined;
    let full = false;
    this.mutate(managerId, (goals) => {
      const goal = goals.find((candidate) => candidate.id === goalId);
      if (!goal) return goals;
      if (!goal.routineRefs.some((ref) => routineIdOf(ref) === rid) && goal.routineRefs.length >= GOAL_ROUTINE_REFS_MAX) {
        full = true;
        return goals;
      }
      return goals.map((goal) => {
        const filtered = goal.routineRefs.filter((ref) => routineIdOf(ref) !== rid);
        if (goal.id !== goalId) {
          if (filtered.length === goal.routineRefs.length) return goal;
          // Its runs while it served that goal stay in that goal's thread.
          const left = goal.routineRefs.find((ref) => routineIdOf(ref) === rid)!;
          return { ...goal, routineRefs: filtered, ...pastRefsAfter(goal, left, at, this.leavingName(left)), updatedAt: at };
        }
        // Back in this goal: its live link shows every run again.
        if (goal.pastRoutineRefs?.some((past) => routineIdOf(past) === rid)) {
          goal = { ...goal, pastRoutineRefs: goal.pastRoutineRefs.filter((past) => routineIdOf(past) !== rid) };
        }
        const existing = goal.routineRefs.find((ref) => routineIdOf(ref) === rid);
        const newRef: GoalRoutineRef =
          input.kind === 'manager-job'
            ? { kind: 'manager-job', jobId: input.jobId, linkedAt: at }
            : { kind: 'automation', projectId: input.projectId, automationId: input.automationId, ...(input.projectIds?.length ? { projectIds: input.projectIds } : {}), linkedAt: at };
        // Re-linking a routine that now covers more projects refreshes the projects its tasks start in.
        const refreshed = existing && newRef.kind === 'automation' && newRef.projectIds
          ? goal.routineRefs.map((ref) => (routineIdOf(ref) === rid ? { ...ref, projectIds: newRef.projectIds } : ref))
          : undefined;
        const routineRefs = refreshed ?? (existing ? goal.routineRefs : [...filtered, newRef]);
        target = { ...goal, routineRefs, updatedAt: at };
        return target;
      });
    });
    return full ? GOAL_LINKS_FULL : target;
  }

  /** `name` is the automation's name as it leaves, kept for its past rows once it is deleted. */
  unlinkRoutine(managerId: string, goalId: string, routineId: string, at: string, name?: string): Goal | undefined {
    let target: Goal | undefined;
    this.mutate(managerId, (goals) =>
      goals.map((goal) => {
        if (goal.id !== goalId) return goal;
        const routineRefs = goal.routineRefs.filter((ref) => routineIdOf(ref) !== routineId);
        const left = goal.routineRefs.find((ref) => routineIdOf(ref) === routineId);
        // Unlinking (before a delete or a move to another project) never hides the runs it had.
        target = { ...goal, routineRefs, ...(left ? pastRefsAfter(goal, left, at, this.leavingName(left, name)) : {}), updatedAt: at };
        return target;
      }),
    );
    return target;
  }

  setLifecycle(
    managerId: string,
    goalId: string,
    status: 'active' | 'paused' | 'done',
    at: string,
    opts?: { markPausedRoutineIds?: ReadonlySet<string>; clearPausedRoutineIds?: ReadonlySet<string> },
  ): Goal | undefined {
    let updated: Goal | undefined;
    this.mutate(managerId, (goals) =>
      goals.map((goal) => {
        if (goal.id !== goalId) return goal;
        const { doneAt: _d, pausedAt: _p, ...base } = goal;
        const routineRefs = goal.routineRefs.map((ref): GoalRoutineRef => {
          const rid = routineIdOf(ref);
          if (opts?.markPausedRoutineIds?.has(rid)) return { ...ref, pausedWithGoal: true };
          if (opts?.clearPausedRoutineIds?.has(rid)) {
            const { pausedWithGoal: _pwg, ...clean } = ref;
            return clean;
          }
          return ref;
        });
        updated = {
          ...base,
          status,
          ...(status === 'done' ? { doneAt: at } : {}),
          ...(status === 'paused' ? { pausedAt: at } : {}),
          routineRefs,
          updatedAt: at,
        };
        return updated;
      }),
    );
    return updated;
  }

  // ---- goal memory (reuses managers/memory.ts) ----------------------------------------------

  private memoryFile(managerId: string, goalId: string) {
    return readMemory(this.goalDir(managerId, goalId), (message) => this.warnOnce(message)) ?? { entries: [] };
  }

  memoryCount(managerId: string, goalId: string): number {
    return this.memoryFile(managerId, goalId).entries.length;
  }

  memory(managerId: string, goalId: string): ManagerMemoryResponse {
    return memoryResponse(this.memoryFile(managerId, goalId));
  }

  renderActiveMemory(managerId: string, goalId: string, createdAt?: string): string {
    const goal = this.get(managerId, goalId);
    if (goal?.status !== 'active' || (createdAt !== undefined && goal.createdAt !== createdAt)) return '';
    return renderMemory(this.memoryFile(managerId, goalId).entries, 'Goal memory:');
  }

  compactMemory(managerId: string, goalId: string, sources: readonly MemoryInstructionSource[] = []) {
    return memoryCompaction(this.memoryFile(managerId, goalId), sources);
  }

  setMemory(
    managerId: string,
    goalId: string,
    key: string,
    input: PutManagerMemoryInput,
    at: string,
    sources: readonly MemoryInstructionSource[] = [],
  ): ManagerMemoryResponse | MemoryRefusal {
    const dir = this.goalDir(managerId, goalId);
    const next = setMemoryEntry(this.memoryFile(managerId, goalId), key, input, at, input.source, sources);
    return persistMemoryResult(dir, next);
  }

  removeMemory(managerId: string, goalId: string, key: string): ManagerMemoryResponse | MemoryRefusal {
    const next = removeMemoryEntry(this.memoryFile(managerId, goalId), key);
    return persistMemoryResult(this.goalDir(managerId, goalId), next);
  }

  // ---- goal session (isolated from Classic manager session) ---------------------------------

  session(managerId: string, goalId: string): GoalSessionState {
    const path = this.sessionPath(managerId, goalId);
    if (!existsSync(path)) return {};
    try {
      const parsed = goalSessionSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }

  saveSession(managerId: string, goalId: string, sessionId: string, sessionKey: string): void {
    // A turn outliving its goal must not recreate the directory: ids are title slugs, so a new
    // goal with the same title would inherit the session.
    if (!this.get(managerId, goalId)) return;
    const dir = this.goalDir(managerId, goalId);
    this.ensureDir(dir);
    const prior = this.session(managerId, goalId);
    // The same transcript keeps its meta; a new one starts without it until its turn settles.
    const meta = prior.sessionId === sessionId && prior.sessionKey === sessionKey ? prior.meta : undefined;
    atomicWriteJsonSync(this.sessionPath(managerId, goalId), { sessionId, sessionKey, ...(meta ? { meta } : {}) });
  }

  /** After a turn settles: what decides whether the next one resumes this transcript. */
  saveSessionMeta(managerId: string, goalId: string, sessionId: string, meta: NonNullable<GoalSessionState['meta']>): void {
    if (!this.get(managerId, goalId)) return;
    const prior = this.session(managerId, goalId);
    if (prior.sessionId !== sessionId) return;
    atomicWriteJsonSync(this.sessionPath(managerId, goalId), { ...prior, meta });
  }

  // ---- goal chat (append-only NDJSON of ManagerMessage + in-memory live overlay) ------------

  allMessages(managerId: string, goalId: string): ManagerMessage[] {
    const byId = new Map(this.diskMessages(this.chatPath(managerId, goalId)));
    const prefix = this.livePrefix(managerId, goalId);
    for (const [key, live] of this.live) {
      if (key.startsWith(prefix)) byId.set(live.id, live);
    }
    return [...byId.values()].sort((a, b) => a.seq - b.seq);
  }

  /** Use the cached ask index so task and PR events need only the open cards. */
  openAsks(managerId: string, goalId: string): AskMessage[] {
    const path = this.chatPath(managerId, goalId);
    const messages = this.diskMessages(path);
    const open = new Map(this.chatCache.get(path)?.openAsks
      ?? [...messages.values()].filter(openAsk).map((message) => [message.id, message] as const));
    const prefix = this.livePrefix(managerId, goalId);
    for (const [key, live] of this.live) if (key.startsWith(prefix)) {
      if (openAsk(live)) open.set(live.id, live);
      else open.delete(live.id);
    }
    return [...open.values()];
  }

  /** Parsed chat lines and open asks per file, reused while unchanged and extended by the tail. */
  private readonly chatCache = new Map<string, {
    ino: number; size: number; mtimeMs: number;
    byId: Map<string, ManagerMessage>; openAsks: Map<string, AskMessage>;
  }>();

  private diskMessages(path: string): Map<string, ManagerMessage> {
    // Identity and contents come from one descriptor, so they describe the same file.
    let fd: number;
    try { fd = openSync(path, 'r'); } catch { this.chatCache.delete(path); return new Map(); }
    const hit = this.chatCache.get(path);
    let stat;
    let text: string | undefined;
    let complete = true;
    let byId = new Map<string, ManagerMessage>();
    let openAsks = new Map<string, AskMessage>();
    try {
      stat = fstatSync(fd);
      if (hit && hit.ino === stat.ino && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.byId;
      if (hit && hit.ino === stat.ino && stat.size > hit.size && hit.size > 0) {
        // The cached part must still end where it did: a rewrite in place reads whole.
        const buf = Buffer.alloc(stat.size - hit.size + 1);
        const read = readSync(fd, buf, 0, buf.length, hit.size - 1);
        if (read === buf.length && buf[0] === 0x0a) {
          text = buf.subarray(1).toString('utf8');
          byId = new Map(hit.byId);
          openAsks = new Map(hit.openAsks);
        }
      }
      if (text === undefined) {
        const whole = Buffer.alloc(stat.size);
        const read = readSync(fd, whole, 0, whole.length, 0);
        text = whole.subarray(0, read).toString('utf8');
        complete = read === whole.length;
      }
    } catch {
      this.chatCache.delete(path);
      return new Map(); // live messages only when the disk read fails
    } finally {
      closeSync(fd);
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = managerMessageSchema.safeParse(JSON.parse(line));
        if (parsed.success) {
          byId.set(parsed.data.id, parsed.data);
          if (openAsk(parsed.data)) openAsks.set(parsed.data.id, parsed.data);
          else openAsks.delete(parsed.data.id);
        }
      } catch {
        // skip unreadable line
      }
    }
    // Only a file ending on a line boundary is safe to extend from its size later.
    if (complete && (text.endsWith('\n') || text.length === 0)) this.chatCache.set(path, { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, byId, openAsks });
    else this.chatCache.delete(path);
    return byId;
  }

  message(managerId: string, goalId: string, messageId: string): ManagerMessage | undefined {
    const live = this.live.get(this.liveKey(managerId, goalId, messageId));
    if (live) return live;
    return this.diskMessages(this.chatPath(managerId, goalId)).get(messageId);
  }

  nextSeq(managerId: string, goalId: string): number {
    const all = this.allMessages(managerId, goalId);
    let max = -1;
    for (const m of all) if (m.seq > max) max = m.seq;
    return max + 1;
  }

  pendingCompletion(managerId: string, goalId: string): Extract<ManagerMessage, { kind: 'action' }> | undefined {
    return this.allMessages(managerId, goalId).filter(
      (message): message is Extract<ManagerMessage, { kind: 'action' }> =>
        message.kind === 'action' && message.action.type === 'complete-goal' && message.status === 'pending',
    ).at(-1);
  }

  messages(
    managerId: string,
    goalId: string,
    query: { before?: number; limit?: number } = {},
  ): ManagerMessagesResponse {
    const all = this.allMessages(managerId, goalId);
    const filtered = query.before !== undefined ? all.filter((m) => m.seq < query.before!) : all;
    const limit = query.limit ?? 50;
    const hasMore = filtered.length > limit;
    const slice = hasMore ? filtered.slice(filtered.length - limit) : filtered;
    return { messages: slice, hasMore };
  }

  setLiveMessage(managerId: string, goalId: string, message: ManagerMessage): ManagerMessage {
    const safe = redactDeep(message, this.secrets) as ManagerMessage;
    if (this.get(managerId, goalId)) this.live.set(this.liveKey(managerId, goalId, safe.id), safe);
    return safe;
  }

  /** A deleted goal's in-flight turn writes nothing (see `saveSession`). */
  persistMessage(managerId: string, goalId: string, message: ManagerMessage): ManagerMessage {
    const safe = redactDeep(message, this.secrets) as ManagerMessage;
    if (!this.get(managerId, goalId)) return safe;
    const key = this.liveKey(managerId, goalId, safe.id);
    if (safe.kind === 'assistant' && safe.streaming) this.live.set(key, safe);
    else this.live.delete(key);
    const dir = this.goalDir(managerId, goalId);
    this.ensureDir(dir);
    appendFileSync(this.chatPath(managerId, goalId), `${JSON.stringify(safe)}\n`, { encoding: 'utf8', mode: 0o600 });
    return safe;
  }

  appendUserMessage(managerId: string, goalId: string, text: string, at: string, clientId?: string): ManagerMessage {
    if (clientId) {
      const existing = this.allMessages(managerId, goalId).find((m) => m.kind === 'user' && m.clientId === clientId);
      if (existing) return existing;
    }
    const seq = this.nextSeq(managerId, goalId);
    return this.persistMessage(managerId, goalId, {
      id: randomUUID(),
      seq,
      at,
      kind: 'user' as const,
      text,
      ...(clientId ? { clientId } : {}),
    });
  }

  /** Record a quiet system/audit note in a goal's chat (merge, mark done with open items, etc.). */
  appendQuietNote(managerId: string, goalId: string, text: string, at: string): ManagerMessage {
    const seq = this.nextSeq(managerId, goalId);
    return this.persistMessage(managerId, goalId, {
      id: randomUUID(),
      seq,
      at,
      kind: 'notice' as const,
      text,
    });
  }

  /** Capture raw goal chat & memory files on disk so a move/merge can be undone cleanly. */
  snapshotGoalFiles(managerId: string, goalId: string): { chat?: string; memory?: string } {
    const chat = this.chatPath(managerId, goalId);
    const memory = join(this.goalDir(managerId, goalId), 'memory.json');
    return {
      ...(existsSync(chat) ? { chat: readFileSync(chat, 'utf8') } : {}),
      ...(existsSync(memory) ? { memory: readFileSync(memory, 'utf8') } : {}),
    };
  }

  /** Restore raw goal chat & memory files on disk (used on move & undo). */
  restoreGoalFiles(managerId: string, goalId: string, files: { chat?: string; memory?: string }): void {
    this.chatCache.delete(this.chatPath(managerId, goalId));
    const prefix = this.livePrefix(managerId, goalId);
    for (const key of this.live.keys()) {
      if (key.startsWith(prefix)) this.live.delete(key);
    }
    const dir = this.goalDir(managerId, goalId);
    if (files.chat === undefined && files.memory === undefined) {
      if (existsSync(dir)) {
        assertCezarHomeWriteIsSandboxed(dir);
        rmSync(dir, { recursive: true, force: true });
      }
      return;
    }
    this.ensureDir(dir);
    const chat = this.chatPath(managerId, goalId);
    const memory = join(dir, 'memory.json');
    if (files.chat !== undefined) {
      writeFileSync(chat, files.chat, { encoding: 'utf8', mode: 0o600 });
    } else if (existsSync(chat)) {
      rmSync(chat, { force: true });
    }
    if (files.memory !== undefined) {
      writeFileSync(memory, files.memory, { encoding: 'utf8', mode: 0o600 });
    } else if (existsSync(memory)) {
      rmSync(memory, { force: true });
    }
  }

  /**
   * Move a goal (with its tasks, routines, checklist, chat, open questions, and memory)
   * from `fromManagerId` into `toManagerId`.
   */
  moveToManager(
    fromManagerId: string,
    toManagerId: string,
    goalId: string,
    opts: {
      at: string;
      preferredId?: string;
      prepend?: boolean;
      index?: number;
      routineJobIdRemap?: ReadonlyMap<string, string>;
    },
  ): { goal: Goal; originalGoal: Goal; originalIndex: number; files: { chat?: string; memory?: string } } | undefined {
    if (fromManagerId === toManagerId) return undefined;
    const fromGoals = this.list(fromManagerId);
    const originalIndex = fromGoals.findIndex((g) => g.id === goalId);
    if (originalIndex < 0) return undefined;
    const originalGoal = fromGoals[originalIndex]!;
    const files = this.snapshotGoalFiles(fromManagerId, goalId);

    let movedGoal!: Goal;
    this.mutate(toManagerId, (targetGoals) => {
      const existingIds = new Set(targetGoals.map((g) => g.id));
      const desired = opts.preferredId ?? originalGoal.id;
      const candidateFrom = `${originalGoal.id.slice(0, 48)}-${fromManagerId.slice(0, 14)}`.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
      const newId = !existingIds.has(desired)
        ? desired
        : candidateFrom && !existingIds.has(candidateFrom)
          ? candidateFrom
          : makeGoalId(originalGoal.title, existingIds, (candidate) => existsSync(this.goalDir(toManagerId, candidate)));
      const routineRefs = opts.routineJobIdRemap?.size
        ? originalGoal.routineRefs.map((ref) =>
            ref.kind === 'manager-job' && opts.routineJobIdRemap!.has(ref.jobId)
              ? { ...ref, jobId: opts.routineJobIdRemap!.get(ref.jobId)! }
              : ref,
          )
        : originalGoal.routineRefs;
      movedGoal = {
        ...originalGoal,
        id: newId,
        managerId: toManagerId,
        routineRefs,
        updatedAt: opts.at,
      };
      if (opts.index !== undefined) {
        const next = [...targetGoals];
        next.splice(Math.max(0, Math.min(opts.index, next.length)), 0, movedGoal);
        return next;
      }
      return opts.prepend ? [movedGoal, ...targetGoals] : [...targetGoals, movedGoal];
    });
    this.restoreGoalFiles(toManagerId, movedGoal.id, files);
    this.remove(fromManagerId, goalId);
    return { goal: movedGoal, originalGoal, originalIndex, files };
  }
}
