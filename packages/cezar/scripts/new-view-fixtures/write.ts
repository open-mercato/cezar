// Writers for the new-view fixture seeder: every file goes through the real store or its zod schema.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  goalSchema,
  managerMessageSchema,
  managerSchema,
  type Manager,
  type ManagerMemoryEntry,
  type ManagerMessage,
} from '@open-mercato/cezar-contract';
import {
  automationDefinitionSchema,
  automationDefinitionsFileSchema,
  automationLogRecordSchema,
  automationStateFileSchema,
} from '../../src/automations/types.ts';
import { GoalsStore } from '../../src/managers/goals-store.ts';
import { writeMemory } from '../../src/managers/memory.ts';
import { readColdRuns } from '../../src/managers/snapshot.ts';
import { ManagerStore, type ManagerState } from '../../src/managers/store.ts';
import { RunStore, runRecordSchema, type RunRecord } from '../../src/runs/store.ts';
import { atomicWriteJsonSync } from '../../src/workspace/config.ts';
import { registerProject } from '../../src/workspace/projects.ts';

export const NOW = Date.now();
/** ISO instant `minutes` before now (negative = in the future). */
export const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
export const H = 60;
export const D = 24 * H;

// ---- projects -------------------------------------------------------------------------------

export interface FixtureProject {
  id: string;
  root: string;
  dataDir: string;
}

/** `git init` on main with one commit, then registered in this home's project registry. */
export async function createRepo(projectsDir: string, name: string, register: boolean): Promise<FixtureProject> {
  const root = join(projectsDir, name);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'README.md'), `# ${name}\n\nA fixture repository for cezar's new view (dry run).\n`);
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'cezar fixtures',
    GIT_AUTHOR_EMAIL: 'fixtures@example.invalid',
    GIT_COMMITTER_NAME: 'cezar fixtures',
    GIT_COMMITTER_EMAIL: 'fixtures@example.invalid',
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('add', 'README.md');
  git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'chore: initial commit');
  const dataDir = join(root, '.ai/cezar');
  mkdirSync(dataDir, { recursive: true });
  if (!register) return { id: name, root, dataDir };
  const entry = await registerProject(root);
  return { id: entry.id, root: entry.root, dataDir: join(entry.root, '.ai/cezar') };
}

// ---- runs -----------------------------------------------------------------------------------

/** The task shapes the view must show; each maps to one `deriveTaskState` outcome. */
export type TaskVariant =
  | 'queued'
  | 'running'
  | 'monitoring'
  | 'waiting-answer'
  | 'failed-awaiting-answer'
  | 'review'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'idle-closed'
  | 'usage-limit';

export interface TaskSpec {
  key: string;
  project: string;
  title: string;
  variant: TaskVariant;
  /** When it was created, minutes ago. */
  age: number;
  pr?: { number: number; repo: string };
  costUsd?: number;
  error?: string;
  /** Launched by a project automation. */
  automation?: { id: string; kind: 'schedule' | 'github'; githubUrl?: string };
  startedByManager?: { id: string; name: string };
}

const step = (status: RunRecord['steps'][number]['status'], startedAt?: string, finishedAt?: string) => ({
  id: 'agent',
  name: 'Agent',
  kind: 'agent' as const,
  status,
  iterations: status === 'pending' ? 0 : 1,
  tokensUsed: status === 'pending' ? 0 : 48_000,
  ...(startedAt ? { startedAt, sessionId: randomUUID(), backend: 'claude' as const } : {}),
  ...(finishedAt ? { finishedAt } : {}),
});

export function buildRun(spec: TaskSpec, id: string): RunRecord {
  const createdAt = ago(spec.age);
  const startedAt = ago(Math.max(spec.age - 1, 0.5));
  const settledAt = ago(Math.max(spec.age - 25, 0.2));
  const branch = `cez/${id.slice(0, 8)}`;
  const base = {
    id,
    title: spec.title,
    titleSummary: spec.title,
    workflow: 'quick-task',
    task: `${spec.title}.`,
    runner: 'claude' as const,
    model: 'claude-opus-5-5',
    branch,
    baseBranch: 'main',
    createdAt,
    tokensUsed: 0,
    archived: false,
    ...(spec.startedByManager ? { startedByManager: spec.startedByManager } : {}),
    ...(spec.pr
      ? { prNumber: spec.pr.number, pullRequestUrl: `https://github.com/${spec.pr.repo}/pull/${spec.pr.number}` }
      : {}),
    ...(spec.costUsd !== undefined ? { costUsd: spec.costUsd } : {}),
    ...(spec.automation?.kind === 'schedule'
      ? {
          automationTrigger: {
            automationId: spec.automation.id,
            automationRevision: 1,
            receiptId: randomUUID(),
            trigger: 'schedule' as const,
            occurrenceAt: createdAt,
          },
        }
      : {}),
    ...(spec.automation?.kind === 'github'
      ? {
          automation: {
            automationId: spec.automation.id,
            automationRevision: 1,
            receiptId: randomUUID(),
            event: 'pull_request.opened',
            githubUrl: spec.automation.githubUrl ?? 'https://github.com/acme/orders-api/pull/1',
          },
        }
      : {}),
  };
  const worked = { startedAt, tokensUsed: 48_000, costUsd: spec.costUsd ?? 0.42 };
  const settled = { ...worked, finishedAt: settledAt, steps: [step('done', startedAt, settledAt)] };
  let record: Record<string, unknown>;
  switch (spec.variant) {
    case 'queued':
      record = { ...base, status: 'queued', steps: [step('pending')] };
      break;
    case 'running':
      record = { ...base, ...worked, status: 'running', currentStepId: 'agent', steps: [step('running', startedAt)] };
      break;
    case 'monitoring':
      record = {
        ...base,
        ...worked,
        status: 'running',
        activity: 'monitoring',
        monitoringWakeAt: ago(-12),
        currentStepId: 'agent',
        steps: [step('running', startedAt)],
      };
      break;
    case 'waiting-answer':
      record = {
        ...base,
        ...worked,
        status: 'waiting',
        askParked: true,
        waitingSince: settledAt,
        awaitingAnswerSince: settledAt,
        currentStepId: 'agent',
        steps: [step('waiting', startedAt)],
      };
      break;
    case 'failed-awaiting-answer':
      record = {
        ...settled,
        ...base,
        ...worked,
        finishedAt: settledAt,
        status: 'failed',
        error: 'interrupted — cezar process exited while the task was waiting for an answer',
        awaitingAnswerSince: settledAt,
        steps: [step('failed', startedAt, settledAt)],
      };
      break;
    case 'review':
      record = { ...base, ...settled, status: 'review', steps: [step('review', startedAt, settledAt)] };
      break;
    case 'done':
      record = { ...base, ...settled, status: 'done' };
      break;
    case 'failed':
      record = {
        ...base,
        ...settled,
        status: 'failed',
        error: spec.error ?? 'check step `npm test` failed: 3 tests failing',
        steps: [step('failed', startedAt, settledAt)],
      };
      break;
    case 'cancelled':
      record = {
        ...base,
        ...settled,
        status: 'cancelled',
        cancelReason: 'Stopped by you',
        cancelledBy: 'user',
        steps: [step('cancelled', startedAt, settledAt)],
      };
      break;
    case 'idle-closed':
      record = {
        ...base,
        ...worked,
        status: 'waiting',
        waitingSince: settledAt,
        idleClosedAt: ago(Math.max(spec.age - 0.25 * H, 0.1)), // reaped 15 min in (idleTimeoutMinutes)
        steps: [step('waiting', startedAt)],
      };
      break;
    case 'usage-limit':
      record = {
        ...base,
        ...settled,
        status: 'failed',
        error: 'Claude usage limit reached — resumes automatically when it resets',
        autoResumeAt: ago(-3 * H),
        autoResumeReason: 'usage_limit',
        autoResumeAttempts: 1,
        usageLimitHolds: [{ account: 'claude:default', until: ago(-3 * H) }],
        steps: [step('failed', startedAt, settledAt)],
      };
      break;
  }
  return runRecordSchema.parse(record);
}

/** runs.json is the index the store and every cold reader parse; the store must load it back whole. */
export function writeRuns(project: FixtureProject, runs: RunRecord[]): void {
  mkdirSync(join(project.dataDir, 'runs'), { recursive: true });
  atomicWriteJsonSync(join(project.dataDir, 'runs.json'), runs);
  const loaded = RunStore.open(project.dataDir, { keepLive: true }).listRuns().length;
  const cold = readColdRuns(project.dataDir).length;
  if (loaded !== runs.length || cold !== runs.length) {
    throw new Error(`${project.id}: wrote ${runs.length} runs, store read ${loaded}, cold read ${cold}`);
  }
}

// ---- automations ----------------------------------------------------------------------------

export interface AutomationLogSpec {
  /** Minutes ago. */
  age: number;
  result: 'launched' | 'no-match' | 'skipped' | 'failed' | 'error' | 'rate-limited' | 'manual';
  reason?: string;
  runId?: string;
  github?: { number: number; title: string; url: string };
}

export interface AutomationSpec {
  definition: Record<string, unknown>;
  state?: Record<string, unknown>;
  logs: AutomationLogSpec[];
}

export function writeAutomations(project: FixtureProject, automations: AutomationSpec[]): void {
  const definitions = automations.map((a) => automationDefinitionSchema.parse(a.definition));
  atomicWriteJsonSync(
    join(project.dataDir, 'automations.json'),
    automationDefinitionsFileSchema.parse({ version: 1, automations: definitions }),
  );
  const states = Object.fromEntries(
    automations.filter((a) => a.state).map((a) => [String(a.definition.id), { revision: 1, ...a.state }]),
  );
  atomicWriteJsonSync(join(project.dataDir, 'automation-state.json'), automationStateFileSchema.parse({ version: 1, states }));
  const logs = automations
    .flatMap((a) => a.logs.map((log) => ({ automationId: String(a.definition.id), log, event: a.definition.events })))
    .sort((x, y) => y.log.age - x.log.age)
    .map(({ automationId, log, event }, index) =>
      automationLogRecordSchema.parse({
        seq: index + 1,
        ts: ago(log.age),
        automationId,
        revision: 1,
        ...(Array.isArray(event) ? { event: event[0] } : {}),
        result: log.result,
        ...(log.reason ? { reason: log.reason } : {}),
        durationMs: 1_200,
        ...(log.runId ? { runId: log.runId, receiptId: randomUUID() } : {}),
        ...(log.github
          ? { githubNumber: log.github.number, githubTitle: log.github.title, githubUrl: log.github.url }
          : {}),
      }),
    );
  writeFileSync(join(project.dataDir, 'automation-log.ndjson'), logs.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

// ---- managers (workspaces) ------------------------------------------------------------------

/** A chat line without its bookkeeping: `id`, `seq` and `at` are stamped on write. */
export type MessageSpec = { age: number } & DistributiveOmit<ManagerMessage, 'id' | 'seq' | 'at'>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export function toMessages(specs: MessageSpec[]): ManagerMessage[] {
  return specs.map(({ age, ...rest }, seq) =>
    managerMessageSchema.parse({ ...rest, id: randomUUID(), seq, at: ago(age) }),
  );
}

export interface MemorySpec {
  key: string;
  kind: ManagerMemoryEntry['kind'];
  text: string;
  why?: string;
  source?: ManagerMemoryEntry['source'];
  age: number;
}

const memoryEntries = (specs: MemorySpec[]): ManagerMemoryEntry[] =>
  specs.map((m) => ({
    key: m.key,
    kind: m.kind,
    text: m.text,
    ...(m.why ? { why: m.why } : {}),
    updatedAt: ago(m.age),
    source: m.source ?? 'user',
  }));

export interface ManagerSpec {
  manager: Omit<Manager, 'createdAt' | 'updatedAt'> & { age: number };
  messages: MessageSpec[];
  memory: MemorySpec[];
  /** Messages at or under this index count as read; the rest show as unread. */
  readThrough?: number;
  state?: (state: ManagerState) => ManagerState;
}

export function writeManagers(store: ManagerStore, specs: ManagerSpec[]): void {
  const managers = specs.map(({ manager: { age, ...manager } }) =>
    managerSchema.parse({ ...manager, createdAt: ago(age), updatedAt: ago(Math.min(age, 30)) }),
  );
  store.mutate(() => managers);
  for (const spec of specs) {
    const id = spec.manager.id;
    const messages = toMessages(spec.messages);
    for (const message of messages) store.persistMessage(id, message);
    const at = ago(0);
    writeMemory(store.dir(id), { entries: memoryEntries(spec.memory), imported: { at, count: 0 } });
    store.updateState(id, (state) => {
      const next: ManagerState = {
        ...state,
        lastCheckAt: ago(20),
        readSeq: spec.readThrough ?? messages.length - 1,
      };
      return spec.state ? spec.state(next) : next;
    });
  }
}

// ---- goals ----------------------------------------------------------------------------------

export interface GoalSpec {
  title: string;
  purpose?: string;
  kind: 'once' | 'ongoing';
  status: 'active' | 'paused' | 'done';
  age: number;
  projects?: string[];
  settings?: { mergeProposals?: 'inherit' | 'card' | 'chip' | 'off' };
  tasks: { project: string; runId: string }[];
  routines: ({ kind: 'manager-job'; jobId: string } | { kind: 'automation'; projectId: string; automationId: string })[];
  /** Routine ids (`job:<id>` / `automation:<p>:<id>`) marked as paused along with the goal. */
  pausedRoutineIds?: string[];
  memory?: MemorySpec[];
  chat?: MessageSpec[];
}

export function writeGoals(store: GoalsStore, managerId: string, specs: GoalSpec[]): string[] {
  const ids: string[] = [];
  for (const spec of specs) {
    const created = ago(spec.age);
    const goal = store.create(
      managerId,
      {
        title: spec.title,
        ...(spec.purpose ? { purpose: spec.purpose } : {}),
        kind: spec.kind,
        ...(spec.projects ? { projects: spec.projects } : {}),
        ...(spec.settings ? { settings: spec.settings } : {}),
      },
      created,
    );
    spec.tasks.forEach((task, i) =>
      store.linkTask(managerId, goal.id, { projectId: task.project, runId: task.runId }, ago(Math.max(spec.age - i * 30, 1))),
    );
    for (const routine of spec.routines) store.linkRoutine(managerId, goal.id, routine, ago(Math.max(spec.age - 60, 1)));
    if (spec.status !== 'active') {
      store.setLifecycle(managerId, goal.id, spec.status, ago(Math.max(spec.age / 3, 5)), {
        markPausedRoutineIds: new Set(spec.pausedRoutineIds ?? []),
      });
    }
    for (const m of spec.memory ?? []) {
      const result = store.setMemory(
        managerId,
        goal.id,
        m.key,
        { kind: m.kind, text: m.text, ...(m.why ? { why: m.why } : {}), source: m.source === 'manager' ? 'manager' : 'user' },
        ago(m.age),
      );
      if ('error' in result) throw new Error(`goal memory ${goal.id}/${m.key}: ${result.error}`);
    }
    if (spec.chat?.length) {
      // GoalsStore only appends user lines; the other kinds go through the same schema to the same file.
      const dir = store.goalDir(managerId, goal.id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const lines = toMessages(spec.chat).map((m) => JSON.stringify(m)).join('\n');
      appendFileSync(join(dir, 'chat.ndjson'), `${lines}\n`, { mode: 0o600 });
    }
    goalSchema.parse(store.get(managerId, goal.id));
    ids.push(goal.id);
  }
  return ids;
}
