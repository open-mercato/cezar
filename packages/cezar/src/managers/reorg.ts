import { existsSync, rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  MANAGER_MEMORY_LIMITS,
  type Goal,
  type Manager,
  type ManagerJob,
  type ManagerMessage,
} from '@open-mercato/cezar-contract';
import { assertCezarHomeWriteIsSandboxed } from '../paths.ts';
import type { GoalsStore } from './goals-store.ts';
import { memoryBytes, memoryPath, readMemory, writeMemory, type MemoryFile } from './memory.ts';
import type { ManagerState, ManagerStore } from './store.ts';

const UNDO_TTL_MS = 60_000;
const MAX_UNDOS = 50;
const MAX_INSTRUCTIONS = 20_000;
const MAX_JOBS = 32;

export interface ReorgRefusal {
  error: string;
  status: 400 | 404 | 409;
}

export interface MoveGoalOutcome {
  goal: Goal;
  fromManagerId: string;
  targetManagerId: string;
  addedProjects: string[];
  undoToken: string;
}

export interface UndoMoveGoalOutcome {
  goal: Goal;
  managerId: string;
}

export interface MergeWorkspaceOutcome {
  sourceManagerId: string;
  targetManagerId: string;
  movedGoals: number;
  movedActiveGoals: number;
  movedRoutines: number;
  addedProjects: string[];
  undoToken: string;
}

export interface UndoMergeWorkspaceOutcome {
  sourceManagerId: string;
  targetManagerId: string;
}

interface MoveGoalUndoEntry {
  createdAt: number;
  fromManagerId: string;
  targetManagerId: string;
  originalGoal: Goal;
  originalIndex: number;
  originalFiles: { chat?: string; memory?: string };
  movedGoalId: string;
  movedJobs: ManagerJob[];
  remappedJobIds: string[];
  addedProjects: string[];
  previousTargetProjects: Manager['projects'];
  previousTargetProjectAccess: Manager['projectAccess'];
  /** The notice the move posted in the source chat: undo removes it alone, never newer messages. */
  sourceNoticeId: string;
}

interface MergeWorkspaceUndoEntry {
  createdAt: number;
  sourceIndex: number;
  sourceManager: Manager;
  sourceState: ManagerState;
  sourceMessages: ManagerMessage[];
  sourceMemory: MemoryFile | undefined;
  sourceGoals: Array<{ goal: Goal; files: { chat?: string; memory?: string } }>;
  targetManagerId: string;
  previousTargetManager: Manager;
  /** What the merge wrote into the target: undo removes exactly these, keeping anything newer. */
  insertedTargetMessageIds: string[];
  mergedJobIds: string[];
  previousTargetMemory: MemoryFile | undefined;
  movedGoalIdsOnTarget: string[];
  sourceAttachments: string[];
}

export interface WorkspaceReorgDeps {
  managerStore: ManagerStore;
  goalsStore: GoalsStore;
  /** Stop and delete a manager completely (engine.remove). */
  removeManager: (id: string) => Promise<boolean>;
  /** Notify engine/timers/SSE after managers changed. */
  onChanged?: (managerIds: readonly string[]) => void;
  /** Notify engine/timers/SSE after a deleted manager was restored by Undo. */
  onRestored?: (managerId: string) => void;
  /** Resolve connected project IDs for a manager whose `projects === 'all'`. */
  connectedProjectIds?: (manager: Manager) => Promise<string[]>;
  now?: () => number;
}

/** True when a workspace only grants read-only access to its projects. */
export function isManagerReadOnly(manager: Manager): boolean {
  if (manager.access === 'read') {
    const overrides = Object.values(manager.projectAccess ?? {});
    return !overrides.some((level) => level === 'write');
  }
  if (Array.isArray(manager.projects) && manager.projects.length > 0) {
    return manager.projects.every((id) => manager.projectAccess?.[id] === 'read');
  }
  return false;
}

function uniqueJobId(desired: string, taken: ReadonlySet<string>): string {
  if (!taken.has(desired)) return desired;
  for (let i = 0; i < 16; i += 1) {
    const candidate = `${desired.slice(0, 48)}-${randomBytes(3).toString('hex')}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `job-${randomBytes(6).toString('hex')}`;
}

function mergeProjectAccess(
  target: Manager,
  addedProjects: readonly string[],
): Manager['projectAccess'] {
  if (addedProjects.length === 0) return target.projectAccess;
  const readOnly = isManagerReadOnly(target);
  if (!readOnly || target.access === 'read') return target.projectAccess;
  const next: Record<string, 'read' | 'write'> = { ...(target.projectAccess ?? {}) };
  for (const projectId of addedProjects) {
    if (!(projectId in next)) next[projectId] = 'read';
  }
  return next;
}

function mergeInstructions(target: Manager, source: Manager): string {
  const srcText = source.instructions.trim();
  if (!srcText) return target.instructions;
  const dstText = target.instructions.trim();
  if (dstText.includes(srcText)) return target.instructions;
  const addition = `From ${source.name}:\n${srcText}`;
  const combined = dstText ? `${dstText}\n\n${addition}` : addition;
  return combined.slice(0, MAX_INSTRUCTIONS);
}

function mergeMemoryFiles(target: MemoryFile | undefined, source: MemoryFile | undefined): MemoryFile | undefined {
  if (!source || source.entries.length === 0) return undefined;
  const base: MemoryFile = target ? { ...target, entries: [...target.entries] } : { entries: [] };
  const keys = new Set(base.entries.map((entry) => entry.key));
  const texts = new Set(base.entries.map((entry) => entry.text.trim().toLowerCase()));
  let changed = false;
  for (const entry of source.entries) {
    if (base.entries.length >= MANAGER_MEMORY_LIMITS.entries) break;
    const norm = entry.text.trim().toLowerCase();
    if (keys.has(entry.key) || texts.has(norm)) continue;
    const candidate = [...base.entries, entry];
    if (memoryBytes(candidate) > MANAGER_MEMORY_LIMITS.bytes) continue;
    base.entries.push(entry);
    keys.add(entry.key);
    texts.add(norm);
    changed = true;
  }
  return changed ? base : undefined;
}

export class WorkspaceReorg {
  private readonly moveUndos = new Map<string, MoveGoalUndoEntry>();
  private readonly mergeUndos = new Map<string, MergeWorkspaceUndoEntry>();

  constructor(private readonly deps: WorkspaceReorgDeps) {}

  private nowMs(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private prune(): void {
    const cutoff = this.nowMs() - UNDO_TTL_MS;
    for (const [token, entry] of this.moveUndos) {
      if (entry.createdAt < cutoff) this.moveUndos.delete(token);
    }
    for (const [token, entry] of this.mergeUndos) {
      if (entry.createdAt < cutoff) this.mergeUndos.delete(token);
    }
    while (this.moveUndos.size > MAX_UNDOS) {
      const oldest = this.moveUndos.keys().next().value;
      if (oldest) this.moveUndos.delete(oldest);
    }
    while (this.mergeUndos.size > MAX_UNDOS) {
      const oldest = this.mergeUndos.keys().next().value;
      if (oldest) this.mergeUndos.delete(oldest);
    }
  }

  /**
   * Move a goal (tasks, PRs, routines, open questions, checklist, chat, memory) to another workspace.
   * Missing projects are added to the target workspace (write, or read-only if target is read-only).
   */
  moveGoal(
    fromManagerId: string,
    goalId: string,
    targetManagerId: string,
    at: string,
  ): MoveGoalOutcome | ReorgRefusal {
    this.prune();
    if (fromManagerId === targetManagerId) {
      return { error: 'goal is already in that workspace', status: 400 };
    }
    const source = this.deps.managerStore.get(fromManagerId);
    const target = this.deps.managerStore.get(targetManagerId);
    if (!source || !target) return { error: 'manager not found', status: 404 };
    const goal = this.deps.goalsStore.get(fromManagerId, goalId);
    if (!goal) return { error: 'goal not found', status: 404 };

    const goalProjects = [...new Set([...(goal.projects ?? []), ...goal.taskRefs.map((ref) => ref.projectId)])];
    const addedProjects =
      target.projects === 'all' ? [] : goalProjects.filter((projectId) => !target.projects.includes(projectId));

    // Move manager-owned routines linked to this goal.
    const linkedJobIds = new Set(
      goal.routineRefs
        .filter((ref): ref is Extract<Goal['routineRefs'][number], { kind: 'manager-job' }> => ref.kind === 'manager-job')
        .map((ref) => ref.jobId),
    );
    const movedJobs = source.jobs.filter((job) => linkedJobIds.has(job.id));
    // Refuse rather than drop a routine the target has no room for (#2616 review).
    if (target.jobs.length + movedJobs.length > MAX_JOBS) {
      return { error: `${target.name} has no room for this goal's routines (at most ${MAX_JOBS})`, status: 409 };
    }
    const takenTargetJobIds = new Set(target.jobs.map((job) => job.id));
    const jobIdRemap = new Map<string, string>();
    const remappedTargetJobs: ManagerJob[] = [];
    for (const job of movedJobs) {
      const nextId = uniqueJobId(job.id, takenTargetJobIds);
      takenTargetJobIds.add(nextId);
      if (nextId !== job.id) jobIdRemap.set(job.id, nextId);
      remappedTargetJobs.push({ ...job, id: nextId });
    }

    const previousTargetProjects = target.projects === 'all' ? 'all' : [...target.projects];
    const previousTargetProjectAccess = target.projectAccess ? { ...target.projectAccess } : undefined;

    // Update target manager (projects + routines).
    if (addedProjects.length > 0 || remappedTargetJobs.length > 0) {
      const nextProjectAccess = mergeProjectAccess(target, addedProjects);
      this.deps.managerStore.update(targetManagerId, (current) => ({
        ...current,
        projects: current.projects === 'all' ? 'all' : [...new Set([...current.projects, ...addedProjects])],
        ...(nextProjectAccess ? { projectAccess: nextProjectAccess } : {}),
        jobs: [...current.jobs, ...remappedTargetJobs].slice(0, MAX_JOBS),
        updatedAt: at,
      }));
    }

    // Update source manager (remove moved routines).
    if (movedJobs.length > 0) {
      const movedSet = new Set(movedJobs.map((job) => job.id));
      this.deps.managerStore.update(fromManagerId, (current) => ({
        ...current,
        jobs: current.jobs.filter((job) => !movedSet.has(job.id)),
        updatedAt: at,
      }));
    }

    const moved = this.deps.goalsStore.moveToManager(fromManagerId, targetManagerId, goalId, {
      at,
      prepend: true,
      routineJobIdRemap: jobIdRemap,
    });
    if (!moved) return { error: 'goal not found', status: 404 };

    // Goal-chat attachments live in the workspace's directory: copy the ones this goal names.
    const goalFiles = this.deps.goalsStore.allMessages(targetManagerId, moved.goal.id)
      .flatMap((message) => ('attachments' in message && message.attachments ? message.attachments.map((a) => a.file) : []));
    if (goalFiles.length > 0) this.deps.managerStore.copyAttachments(fromManagerId, targetManagerId, goalFiles);
    this.deps.goalsStore.appendQuietNote(targetManagerId, moved.goal.id, `Moved here from ${source.name}.`, at);
    const sourceNoticeId = randomUUID();
    this.deps.managerStore.persistMessage(fromManagerId, {
      id: sourceNoticeId,
      seq: this.deps.managerStore.nextSeq(fromManagerId),
      at,
      kind: 'notice',
      text: `Moved “${goal.title}” to ${target.name}.`,
    });

    const undoToken = randomUUID();
    this.moveUndos.set(undoToken, {
      createdAt: this.nowMs(),
      fromManagerId,
      targetManagerId,
      originalGoal: moved.originalGoal,
      originalIndex: moved.originalIndex,
      originalFiles: moved.files,
      movedGoalId: moved.goal.id,
      movedJobs,
      remappedJobIds: remappedTargetJobs.map((job) => job.id),
      addedProjects,
      previousTargetProjects,
      previousTargetProjectAccess,
      sourceNoticeId,
    });

    this.deps.onChanged?.([fromManagerId, targetManagerId]);
    return {
      goal: moved.goal,
      fromManagerId,
      targetManagerId,
      addedProjects,
      undoToken,
    };
  }

  /** Undo a recent goal move. */
  undoMoveGoal(undoToken: string, at: string): UndoMoveGoalOutcome | ReorgRefusal {
    this.prune();
    const entry = this.moveUndos.get(undoToken);
    if (!entry) return { error: 'nothing to undo (expired or already undone)', status: 404 };
    const source = this.deps.managerStore.get(entry.fromManagerId);
    const target = this.deps.managerStore.get(entry.targetManagerId);
    if (!source || !target) return { error: 'workspace no longer exists', status: 409 };
    const currentMoved = this.deps.goalsStore.get(entry.targetManagerId, entry.movedGoalId);
    if (!currentMoved) return { error: 'moved goal no longer exists', status: 409 };

    this.moveUndos.delete(undoToken);

    // Move goal back to original position, restoring exact original record and files.
    this.deps.goalsStore.remove(entry.targetManagerId, entry.movedGoalId);
    this.deps.goalsStore.mutate(entry.fromManagerId, (goals) => {
      const next = goals.filter((g) => g.id !== entry.originalGoal.id);
      next.splice(Math.max(0, Math.min(entry.originalIndex, next.length)), 0, entry.originalGoal);
      return next;
    });
    this.deps.goalsStore.restoreGoalFiles(entry.fromManagerId, entry.originalGoal.id, entry.originalFiles);

    // Restore target projects & remove moved routines from target.
    if (entry.addedProjects.length > 0 || entry.remappedJobIds.length > 0) {
      const removeJobs = new Set(entry.remappedJobIds);
      this.deps.managerStore.update(entry.targetManagerId, (current) => {
        const { projectAccess: _pa, ...base } = current;
        return {
          ...base,
          projects: entry.previousTargetProjects,
          ...(entry.previousTargetProjectAccess ? { projectAccess: entry.previousTargetProjectAccess } : {}),
          jobs: current.jobs.filter((job) => !removeJobs.has(job.id)),
          updatedAt: at,
        };
      });
    }

    // Restore moved routines back onto source.
    if (entry.movedJobs.length > 0) {
      this.deps.managerStore.update(entry.fromManagerId, (current) => {
        const existing = new Set(current.jobs.map((job) => job.id));
        const restored = entry.movedJobs.filter((job) => !existing.has(job.id));
        return {
          ...current,
          jobs: [...current.jobs, ...restored].slice(0, MAX_JOBS),
          updatedAt: at,
        };
      });
    }

    // Remove the "Moved “...” to ..." notice from source workspace chat.
    this.deps.managerStore.rewriteMessages(
      entry.fromManagerId,
      this.deps.managerStore.messages(entry.fromManagerId).filter((message) => message.id !== entry.sourceNoticeId),
    );

    this.deps.onChanged?.([entry.fromManagerId, entry.targetManagerId]);
    return { goal: entry.originalGoal, managerId: entry.fromManagerId };
  }

  /**
   * Merge an entire workspace (active or closed) into another workspace.
   * Moves all goals, routines, chat (under "From <source>"), rules, memory, and projects;
   * target's agent, accounts, autonomy, and notification settings win; source is removed.
   */
  async mergeWorkspace(
    sourceManagerId: string,
    targetManagerId: string,
    at: string,
  ): Promise<MergeWorkspaceOutcome | ReorgRefusal> {
    this.prune();
    if (sourceManagerId === targetManagerId) {
      return { error: 'cannot merge a workspace into itself', status: 400 };
    }
    const managers = this.deps.managerStore.list();
    const sourceIndex = managers.findIndex((m) => m.id === sourceManagerId);
    const source = sourceIndex >= 0 ? managers[sourceIndex] : undefined;
    const target = managers.find((m) => m.id === targetManagerId);
    if (!source || !target) return { error: 'manager not found', status: 404 };

    if (target.jobs.length + source.jobs.length > MAX_JOBS) {
      return { error: `${target.name} has no room for ${source.name}'s routines (at most ${MAX_JOBS})`, status: 409 };
    }

    // Snapshot full before-state of both workspaces for exact Undo.
    const sourceState = this.deps.managerStore.state(sourceManagerId);
    const sourceMessages = this.deps.managerStore.messages(sourceManagerId);
    const sourceMemory = readMemory(this.deps.managerStore.dir(sourceManagerId));
    const sourceGoalList = this.deps.goalsStore.list(sourceManagerId);
    const sourceGoals = sourceGoalList.map((goal) => ({
      goal,
      files: this.deps.goalsStore.snapshotGoalFiles(sourceManagerId, goal.id),
    }));

    const previousTargetManager: Manager = structuredClone(target);
    const previousTargetMemory = readMemory(this.deps.managerStore.dir(targetManagerId));

    // Move routines (jobs) from source to target.
    const takenTargetJobIds = new Set(target.jobs.map((job) => job.id));
    const jobIdRemap = new Map<string, string>();
    const remappedJobs: ManagerJob[] = [];
    for (const job of source.jobs) {
      const nextId = uniqueJobId(job.id, takenTargetJobIds);
      takenTargetJobIds.add(nextId);
      if (nextId !== job.id) jobIdRemap.set(job.id, nextId);
      remappedJobs.push({ ...job, id: nextId });
    }

    // Merge projects (target's access policy wins: read-only if target is read-only).
    const sourceProjectIds =
      source.projects === 'all'
        ? (await this.deps.connectedProjectIds?.(source).catch(() => [])) ?? []
        : [...source.projects];
    for (const goal of sourceGoalList) {
      for (const p of goal.projects ?? []) sourceProjectIds.push(p);
      for (const ref of goal.taskRefs) sourceProjectIds.push(ref.projectId);
    }
    const addedProjects =
      target.projects === 'all'
        ? []
        : [...new Set(sourceProjectIds)].filter((projectId) => !target.projects.includes(projectId));

    // Move all goals (in reverse so prepending preserves their original top-to-bottom order).
    const movedGoalIdsOnTarget: string[] = [];
    let movedActiveGoals = 0;
    for (const goal of [...sourceGoalList].reverse()) {
      const moved = this.deps.goalsStore.moveToManager(sourceManagerId, targetManagerId, goal.id, {
        at,
        prepend: true,
        routineJobIdRemap: jobIdRemap,
      });
      if (moved) {
        movedGoalIdsOnTarget.push(moved.goal.id);
        if (moved.goal.status !== 'done') movedActiveGoals += 1;
      }
    }

    // Merge rules, projects, and routines into target (keeping target's agent, accounts, autonomy, and notifications).
    const nextInstructions = mergeInstructions(target, source);
    const nextProjectAccess = mergeProjectAccess(target, addedProjects);
    this.deps.managerStore.update(targetManagerId, (current) => ({
      ...current,
      instructions: nextInstructions,
      projects: current.projects === 'all' ? 'all' : [...new Set([...current.projects, ...addedProjects])],
      ...(nextProjectAccess ? { projectAccess: nextProjectAccess } : {}),
      jobs: [...current.jobs, ...remappedJobs].slice(0, MAX_JOBS),
      updatedAt: at,
    }));

    // Merge memory into target.
    const mergedMemory = mergeMemoryFiles(previousTargetMemory, sourceMemory);
    if (mergedMemory) {
      writeMemory(this.deps.managerStore.dir(targetManagerId), mergedMemory);
    }

    // Move workspace chat into target under a "From <source>" line, followed by a quiet summary notice.
    let seq = this.deps.managerStore.nextSeq(targetManagerId);
    const insertedTargetMessageIds: string[] = [];
    const insertedId = () => {
      const id = randomUUID();
      insertedTargetMessageIds.push(id);
      return id;
    };
    if (sourceMessages.length > 0) {
      this.deps.managerStore.persistMessage(targetManagerId, {
        id: insertedId(),
        seq: seq++,
        at,
        kind: 'notice',
        text: `From ${source.name}`,
      });
      for (const msg of sourceMessages) {
        this.deps.managerStore.persistMessage(targetManagerId, {
          ...msg,
          id: insertedId(),
          seq: seq++,
        });
      }
    }
    const movedGoals = movedGoalIdsOnTarget.length;
    const movedRoutines = remappedJobs.length;
    const parts: string[] = [
      `${movedGoals} ${movedGoals === 1 ? 'goal' : 'goals'}${movedGoals > 0 ? ` (${movedActiveGoals} active)` : ''}`,
    ];
    if (movedRoutines > 0) parts.push(`${movedRoutines} ${movedRoutines === 1 ? 'routine' : 'routines'}`);
    if (addedProjects.length > 0) parts.push(`projects ${addedProjects.join(', ')}`);
    this.deps.managerStore.persistMessage(targetManagerId, {
      id: insertedId(),
      seq: seq++,
      at,
      kind: 'notice',
      text: `Merged ${source.name} in: ${parts.join(', ')}. ${target.name}’s own settings stay as they were.`,
    });

    // Its chat lines and goal chats name these files; they must outlive the source directory.
    const sourceAttachments = this.deps.managerStore.attachmentFiles(sourceManagerId);
    this.deps.managerStore.copyAttachments(sourceManagerId, targetManagerId, sourceAttachments);

    // Remove the source workspace cleanly.
    await this.deps.removeManager(sourceManagerId);

    const undoToken = randomUUID();
    this.mergeUndos.set(undoToken, {
      createdAt: this.nowMs(),
      sourceIndex,
      sourceManager: structuredClone(source),
      sourceState,
      sourceMessages,
      sourceMemory,
      sourceGoals,
      targetManagerId,
      previousTargetManager,
      insertedTargetMessageIds,
      mergedJobIds: remappedJobs.map((job) => job.id),
      previousTargetMemory,
      movedGoalIdsOnTarget,
      sourceAttachments,
    });

    this.deps.onChanged?.([targetManagerId]);
    return {
      sourceManagerId,
      targetManagerId,
      movedGoals,
      movedActiveGoals,
      movedRoutines,
      addedProjects,
      undoToken,
    };
  }

  /** Undo a recent workspace merge. */
  undoMergeWorkspace(undoToken: string): UndoMergeWorkspaceOutcome | ReorgRefusal {
    this.prune();
    const entry = this.mergeUndos.get(undoToken);
    if (!entry) return { error: 'nothing to undo (expired or already undone)', status: 404 };
    const target = this.deps.managerStore.get(entry.targetManagerId);
    if (!target) return { error: 'target workspace no longer exists', status: 409 };
    if (this.deps.managerStore.get(entry.sourceManager.id)) {
      return { error: 'source workspace already exists', status: 409 };
    }

    this.mergeUndos.delete(undoToken);

    // 1. Restore source manager record at its previous position.
    this.deps.managerStore.mutate((managers) => {
      const next = [...managers];
      next.splice(Math.max(0, Math.min(entry.sourceIndex, next.length)), 0, entry.sourceManager);
      return next;
    });
    this.deps.managerStore.writeState(entry.sourceManager.id, entry.sourceState);
    this.deps.managerStore.rewriteMessages(entry.sourceManager.id, entry.sourceMessages);
    this.deps.managerStore.copyAttachments(entry.targetManagerId, entry.sourceManager.id, entry.sourceAttachments);
    if (entry.sourceMemory) {
      writeMemory(this.deps.managerStore.dir(entry.sourceManager.id), entry.sourceMemory);
    }

    // 2. Remove moved goals from target and restore original goals + files on source.
    for (const movedId of entry.movedGoalIdsOnTarget) {
      this.deps.goalsStore.remove(entry.targetManagerId, movedId);
    }
    this.deps.goalsStore.mutate(entry.sourceManager.id, () => entry.sourceGoals.map((item) => item.goal));
    for (const item of entry.sourceGoals) {
      this.deps.goalsStore.restoreGoalFiles(entry.sourceManager.id, item.goal.id, item.files);
    }

    // 3. Restore target manager config, chat messages, and memory.
    // Only what the merge changed goes back: a setting or a message added since stays.
    const mergedJobs = new Set(entry.mergedJobIds);
    const previous = entry.previousTargetManager;
    this.deps.managerStore.update(entry.targetManagerId, (current) => {
      const { projectAccess: _merged, ...base } = current;
      return {
        ...base,
        instructions: previous.instructions,
        projects: previous.projects,
        ...(previous.projectAccess ? { projectAccess: previous.projectAccess } : {}),
        jobs: current.jobs.filter((job) => !mergedJobs.has(job.id)),
      };
    });
    const inserted = new Set(entry.insertedTargetMessageIds);
    this.deps.managerStore.rewriteMessages(
      entry.targetManagerId,
      this.deps.managerStore.messages(entry.targetManagerId).filter((message) => !inserted.has(message.id)),
    );
    const targetMemPath = memoryPath(this.deps.managerStore.dir(entry.targetManagerId));
    if (entry.previousTargetMemory) {
      writeMemory(this.deps.managerStore.dir(entry.targetManagerId), entry.previousTargetMemory);
    } else if (existsSync(targetMemPath)) {
      assertCezarHomeWriteIsSandboxed(targetMemPath);
      rmSync(targetMemPath, { force: true });
    }

    this.deps.onRestored?.(entry.sourceManager.id);
    this.deps.onChanged?.([entry.sourceManager.id, entry.targetManagerId]);
    return {
      sourceManagerId: entry.sourceManager.id,
      targetManagerId: entry.targetManagerId,
    };
  }
}
