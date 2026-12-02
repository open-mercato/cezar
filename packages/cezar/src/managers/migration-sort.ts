import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  deriveTaskState,
  goalMergeSchema,
  goalProposalSchema,
  migrationProposalSchema,
  routineIdOf,
  sortJobSchema,
  type ApplySortResponse,
  type GoalProposal,
  type Manager,
  type ManagerMessage,
  type MigrationProposal,
  type SaveSortInput,
  type SortFallback,
  type SortGoal,
  type SortItem,
  type SortJob,
  type TaskState,
} from '@open-mercato/cezar-contract';
import { parseStructured } from '../planner.ts';
import { assertCezarHomeWriteIsSandboxed, cezarHomeDir } from '../paths.ts';
import type { RunRecord } from '../runs/store.ts';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import { GOAL_LINKS_FULL, GOAL_TASK_REFS_MAX, type GoalsStore } from './goals-store.ts';
import { buildWorkspaceRoutines } from './routines.ts';
import type { SetupProject } from './new-view-setup.ts';

/**
 * Migration sort (AI-SORTING.md § 1, F7): reads recent work, asks the workspace manager's cheap
 * model to propose goals, and keeps the answer as a proposal in `~/.cezar/migrations/` until it is
 * applied or dropped. Every item lands in a goal; what the model is unsure of is marked, never left out.
 */

/** Finished work older than this goes to Earlier work, unread. */
export const SORT_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000;
/** Below this an assignment or a goal is a guess: marked "not sure" / "Check this". */
export const SORT_THRESHOLD = 0.6;
/** Items per model call. */
export const SORT_BATCH = 100;
/** Batches sorted in parallel (prototype `PREP_PAR = 4`). */
export const SORT_PARALLEL = 4;
export const OTHER_GOAL_ID = 'other';
const OTHER_TITLE = 'Other work';

const OPEN: ReadonlySet<TaskState> = new Set(['queued', 'in_progress', 'waiting_on_you']);
const FINISHED: ReadonlySet<TaskState> = new Set(['done', 'cancelled', 'closed_after_inactivity']);

export interface SortSource {
  managers: readonly Manager[];
  projects: readonly SetupProject[];
  goalsStore: GoalsStore;
  messages: (managerId: string) => ManagerMessage[];
  now?: Date;
}

type SourceItem = SortItem;

// ---- store ------------------------------------------------------------------------------------

/** One proposal per cockpit: the first visit sorts every workspace's work at once. */
export const proposalPath = (): string => join(cezarHomeDir(), 'migrations', 'workspace.json');
/** Persisted background sort job state (survives panel close, reload, and restart). */
export const sortJobPath = (): string => join(cezarHomeDir(), 'migrations', 'job.json');
/** Under `CEZ_DRY_RUN=1` the model's answer is read from here (the fixtures write it). */
export const dryRunAnswerPath = (): string => join(cezarHomeDir(), 'migrations', 'dry-run-answer.json');

export function readSortJob(): SortJob | null {
  const path = sortJobPath();
  if (!existsSync(path)) return null;
  try {
    return sortJobSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return null;
  }
}

export function writeSortJob(job: SortJob): void {
  const path = sortJobPath();
  assertCezarHomeWriteIsSandboxed(path);
  mkdirSync(dirname(path), { recursive: true });
  atomicWriteJsonSync(path, job);
}

export function dropSortJob(): void {
  const path = sortJobPath();
  assertCezarHomeWriteIsSandboxed(path);
  rmSync(path, { force: true });
}

export type SortProgressEvent =
  | { type: 'batch'; from: number; upto: number; of: number; parallel: number }
  | { type: 'place'; goalId: string; title: string; itemCount: number; recentTitles: string[] }
  | { type: 'merge'; fromIds: string[]; intoId: string; title: string; mergedCount: number; itemCount: number }
  | { type: 'achieved'; title: string; itemCount: number }
  | { type: 'closed'; workspaceName: string; lastActivity?: string };

export function initialSortJob(readTotal: number, parallel: number, account?: { id?: string; label?: string; model?: string }, startedAt?: string): SortJob {
  return {
    status: 'running',
    ...(startedAt ? { startedAt } : {}),
    ...(account?.id ? { accountId: account.id } : {}),
    ...(account?.label ? { accountLabel: account.label } : {}),
    ...(account?.model ? { model: account.model } : {}),
    readUpto: 0,
    readTotal,
    parallel,
    goals: [],
    recentTitles: [],
    notes: [],
  };
}

/** Apply one real engine progress event to a `SortJob` snapshot (immutable). */
export function applySortProgressEvent(job: SortJob, event: SortProgressEvent): SortJob {
  if (event.type === 'batch') {
    return {
      ...job,
      readUpto: Math.max(job.readUpto, Math.min(event.upto, event.of)),
      readTotal: event.of,
      parallel: event.parallel,
    };
  }
  if (event.type === 'place') {
    const existing = job.goals.find((g) => g.id === event.goalId);
    const goals = existing
      ? job.goals.map((g) => (g.id === event.goalId ? { ...g, title: event.title, itemCount: event.itemCount } : g))
      : [...job.goals, { id: event.goalId, title: event.title, itemCount: event.itemCount }];
    return {
      ...job,
      goals,
      newestGoalId: event.goalId,
      recentTitles: event.recentTitles.slice(0, 3),
    };
  }
  if (event.type === 'merge') {
    const drop = new Set(event.fromIds);
    const remaining = job.goals.filter((g) => !drop.has(g.id));
    const mergedGoal = { id: event.intoId, title: event.title, itemCount: event.itemCount, merged: true };
    const note = `Merged ${event.mergedCount} goals into ${event.title}`;
    return {
      ...job,
      goals: [...remaining, mergedGoal],
      newestGoalId: event.intoId,
      recentTitles: [],
      notes: job.notes.includes(note) ? job.notes : [...job.notes, note].slice(-60),
    };
  }
  if (event.type === 'achieved') {
    const note = `Filed ${event.title} as done: all ${event.itemCount} finished`;
    return {
      ...job,
      newestGoalId: undefined,
      recentTitles: [],
      notes: job.notes.includes(note) ? job.notes : [...job.notes, note].slice(-60),
    };
  }
  const note = event.lastActivity
    ? `Closed the ${event.workspaceName} workspace: no work since ${event.lastActivity}`
    : `Closed the ${event.workspaceName} workspace: everything finished`;
  return {
    ...job,
    newestGoalId: undefined,
    recentTitles: [],
    notes: job.notes.includes(note) ? job.notes : [...job.notes, note].slice(-60),
  };
}

export function readProposal(): MigrationProposal | null {
  const path = proposalPath();
  if (!existsSync(path)) return null;
  try {
    return migrationProposalSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return null;
  }
}

export function writeProposal(proposal: MigrationProposal): void {
  const path = proposalPath();
  assertCezarHomeWriteIsSandboxed(path);
  mkdirSync(dirname(path), { recursive: true });
  atomicWriteJsonSync(path, proposal);
}

export function dropProposal(): void {
  const path = proposalPath();
  assertCezarHomeWriteIsSandboxed(path);
  rmSync(path, { force: true });
}

// ---- items ------------------------------------------------------------------------------------

const size = (m: Manager, total: number) => (m.projects === 'all' ? total : m.projects.length);

/** The smallest workspace that sees a project (the same rule the first-visit plan uses). */
function homeOf(managers: readonly Manager[], projectId: string, total: number): Manager | undefined {
  return managers
    .filter((m) => m.projects === 'all' || m.projects.includes(projectId))
    .sort((a, b) => size(a, total) - size(b, total) || a.createdAt.localeCompare(b.createdAt))[0];
}

function prOf(run: RunRecord): number | undefined {
  const ref = run.prRefs?.find((r) => r.origin === 'created') ?? run.prRefs?.[0];
  if (ref?.number) return ref.number;
  const fromUrl = Number(/\/pull\/(\d+)/.exec(run.pullRequestUrl ?? '')?.[1]);
  return Number.isFinite(fromUrl) && fromUrl > 0 ? fromUrl : run.markerRefs?.pr;
}

export const taskItemId = (projectId: string, runId: string): string => `task:${projectId}/${runId}`;

/** A finished task older than the window: unread, it goes to its workspace's Earlier work goal. */
export interface EarlierRun { projectId: string; runId: string; managerId: string | null }

/** Open work, recent finished work and routines no goal holds yet; older finished work goes to Earlier work. */
export function collectItems(source: SortSource): { items: SourceItem[]; earlier: number; earlierRuns: EarlierRun[] } {
  const nowMs = (source.now ?? new Date()).getTime();
  const { managers } = source;
  const total = source.projects.length;
  const linkedTasks = new Set<string>();
  const linkedRoutines = new Set<string>();
  const goals = new Map(managers.map((m) => [m.id, source.goalsStore.list(m.id)]));
  for (const list of goals.values()) {
    for (const goal of list) {
      for (const ref of goal.taskRefs) linkedTasks.add(`${ref.projectId}/${ref.runId}`);
      for (const ref of goal.routineRefs) linkedRoutines.add(routineIdOf(ref));
    }
  }
  const items: SourceItem[] = [];
  const earlierRuns: EarlierRun[] = [];
  for (const project of source.projects) {
    for (const run of project.runs) {
      if (run.dispatch?.parentRunId || run.archived || linkedTasks.has(`${project.projectId}/${run.id}`)) continue;
      const starter = run.startedByManager ? managers.find((m) => m.id === run.startedByManager!.id) : undefined;
      // No workspace sees its project: it joins the "All projects" workspace made at apply (prototype `sort-list`).
      const home = starter ?? homeOf(managers, project.projectId, total);
      const state = deriveTaskState(run);
      if (!OPEN.has(state)) {
        const at = Date.parse(run.finishedAt ?? run.createdAt);
        if (!Number.isFinite(at) || nowMs - at > SORT_WINDOW_MS) {
          earlierRuns.push({ projectId: project.projectId, runId: run.id, managerId: home?.id ?? null });
          continue;
        }
      }
      const pr = prOf(run);
      items.push({
        id: taskItemId(project.projectId, run.id),
        kind: 'task',
        title: run.titleSummary ?? run.title,
        projectId: project.projectId,
        where: project.name,
        taskState: state,
        runId: run.id,
        ...(pr !== undefined ? { prNumber: pr } : {}),
        notSure: false,
        managerId: home?.id ?? null,
      });
    }
  }
  const seen = new Set<string>();
  // Automations of projects no workspace sees go to the "All projects" workspace too.
  const unseen = source.projects.filter((p) => !homeOf(managers, p.projectId, total));
  const homeless = { id: '__new', name: 'All projects', jobs: [], projects: 'all', createdAt: '' } as unknown as Manager;
  for (const routine of unseen.length ? buildWorkspaceRoutines({ manager: homeless, goals: [], messages: [], projects: unseen, now: source.now }) : []) {
    if (routine.source.kind !== 'automation' || linkedRoutines.has(routine.id)) continue;
    seen.add(routine.id);
    items.push({
      id: `routine:${routine.id}`,
      kind: 'routine',
      title: routine.name,
      projectId: routine.source.projectId,
      where: routine.trigger.label,
      routine: { kind: 'automation', projectId: routine.source.projectId, automationId: routine.source.automationId },
      notSure: false,
      managerId: null,
    });
  }
  for (const manager of managers) {
    const projects = manager.projects === 'all' ? source.projects : source.projects.filter((p) => (manager.projects as string[]).includes(p.projectId));
    const routines = buildWorkspaceRoutines({ manager, goals: goals.get(manager.id) ?? [], messages: [], projects, now: source.now });
    for (const routine of routines) {
      if (seen.has(routine.id) || linkedRoutines.has(routine.id) || routine.goalId !== null) continue;
      const job = routine.source.kind === 'manager-job';
      const home = job ? manager : homeOf(managers, routine.source.kind === 'automation' ? routine.source.projectId : '', total);
      if (!job && home?.id !== manager.id) continue;
      seen.add(routine.id);
      items.push({
        id: `routine:${routine.id}`,
        kind: 'routine',
        title: routine.name,
        ...(routine.source.kind === 'automation' ? { projectId: routine.source.projectId } : {}),
        where: routine.trigger.label,
        routine:
          routine.source.kind === 'manager-job'
            ? { kind: 'manager-job', jobId: routine.source.jobId }
            : { kind: 'automation', projectId: routine.source.projectId, automationId: routine.source.automationId },
        notSure: false,
        managerId: manager.id,
      });
    }
  }
  return { items, earlier: earlierRuns.length, earlierRuns };
}

// ---- the model call ---------------------------------------------------------------------------

export const SORT_SYSTEM_PROMPT =
  'You sort a developer\'s existing coding-agent work into meaningful goals. Respond with ONLY a JSON object: ' +
  '{"goals":[{"id":string,"title":string,"why":string,"confidence":number}],' +
  '"assignments":[{"itemId":string,"goalId":string|null,"confidence":number}]}. Rules: ' +
  'propose 3 to 8 goals representing real product, feature, or engineering OUTCOMES — NEVER name a goal after a repository/project (e.g. avoid "cezar work", "Shopware tasks") and NEVER create generic buckets like "Bug fixes" or "Misc". ' +
  'A title is the concrete outcome in sentence case, at most 60 characters (e.g. "Ship the checkout redesign", "Build the new manager workspace", "Harden PR security reviews"). ' +
  '"why" is one short sentence naming the evidence (shared initiative, PRs, manager history). ' +
  'Keep goals aligned with their workspace when items belong to different workspaces. ' +
  'Give every item exactly one assignment; use goalId null only when no real goal fits. ' +
  'Confidence is 0 to 1; be honest, a guess is below 0.6. ' +
  'Recurring automations and jobs belong with the outcome they maintain, or form an ongoing goal (e.g. "Keep CI and releases green"). No prose outside the JSON.';

const clip = (text: string, max: number) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** Item digests (local, no AI) plus each workspace's recent history, in one prompt. */
export function buildSortPrompt(batch: readonly SourceItem[], source: Pick<SortSource, 'managers' | 'messages'>, shortIds: ReadonlyMap<string, string>): string {
  const workspaces = source.managers.map((m) => {
    const lines = source
      .messages(m.id)
      .flatMap((msg) => ((msg.kind === 'user' || msg.kind === 'assistant') && msg.text.trim() ? [{ who: msg.kind === 'user' ? 'you' : 'manager', text: msg.text }] : []))
      .slice(-50)
      .map((msg) => `  ${msg.who}: ${clip(msg.text, 160)}`);
    return [`Workspace "${m.name}"${m.instructions ? ` — ${clip(m.instructions, 200)}` : ''}`, ...lines].join('\n');
  });
  const managerName = new Map(source.managers.map((m) => [m.id, m.name]));
  const items = batch.map((item) =>
    [
      shortIds.get(item.id),
      item.kind,
      clip(item.title, 120),
      item.kind === 'task' ? `project ${item.where}` : `runs ${item.where}`,
      item.managerId && managerName.has(item.managerId) ? `workspace ${managerName.get(item.managerId)}` : '',
      item.taskState,
      item.prNumber ? `PR #${item.prNumber}` : '',
    ]
      .filter(Boolean)
      .join(' | '),
  );
  return [
    workspaces.length ? `Workspaces and their recent chat:\n${workspaces.join('\n\n')}` : '',
    `Items (id | kind | title | where | workspace | state | PR):\n${items.join('\n')}`,
    // Run as a coding agent, the model reads a bare data dump as chat and answers in prose.
    SORT_ASK,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The request itself, last in each user prompt: the data above it is not a message to reply to. */
export const SORT_ASK = 'Sort the items above into goals now. Reply with ONLY the JSON object your instructions describe: no prose, no questions, no code fence.';
const MERGE_ASK = 'Merge the goals above now. Reply with ONLY the JSON object your instructions describe: no prose, no questions, no code fence.';

export type AskModel = (system: string, user: string) => Promise<string | null>;

export const SORT_MERGE_PROMPT =
  'You merge goal lists proposed for separate batches of one developer\'s work. Respond with ONLY a JSON object: ' +
  '{"goals":[{"title":string,"why":string,"ids":[string]}]}. Every input id appears in exactly one goal. Merge goals ' +
  'that mean the same real outcome; keep distinct initiatives apart. Never name a goal after a repository or generic bucket. ' +
  'A title is the concrete outcome in sentence case, at most 60 characters. No prose outside the JSON.';

/**
 * The merge call (AI-SORTING.md § 1): after several batches, one call names and de-duplicates their
 * goals. Its answer must cover every id exactly once; otherwise the title merge stands.
 */
export async function mergeBatchGoals(
  proposal: GoalProposal,
  ask: AskModel,
  opts?: { onProgress?: (event: SortProgressEvent) => void },
): Promise<GoalProposal> {
  if (proposal.goals.length < 2) return proposal;
  const prompt = `Goals (id | title | why):\n${proposal.goals.map((g) => `${g.id} | ${clip(g.title, 120)} | ${clip(g.why, 200)}`).join('\n')}\n\n${MERGE_ASK}`;
  let raw: string | null;
  try {
    raw = await ask(SORT_MERGE_PROMPT, prompt);
  } catch {
    raw = null;
  }
  const answer = raw ? parseStructured(raw, goalMergeSchema) : null;
  if (!answer) return proposal;
  const known = new Map(proposal.goals.map((g) => [g.id, g]));
  const seen = new Set<string>();
  for (const goal of answer.goals) for (const id of goal.ids) {
    if (!known.has(id) || seen.has(id)) return proposal;
    seen.add(id);
  }
  if (seen.size !== known.size) return proposal;
  const into = new Map<string, string>();
  const countsByGoal = new Map<string, number>();
  for (const a of proposal.assignments) {
    if (a.goalId) countsByGoal.set(a.goalId, (countsByGoal.get(a.goalId) ?? 0) + 1);
  }
  const goals = answer.goals.map((goal) => {
    const id = goal.ids[0]!;
    for (const from of goal.ids) into.set(from, id);
    const confidence = Math.max(...goal.ids.map((from) => known.get(from)!.confidence));
    if (goal.ids.length > 1) {
      const itemCount = goal.ids.reduce((sum, from) => sum + (countsByGoal.get(from) ?? 0), 0);
      opts?.onProgress?.({
        type: 'merge',
        fromIds: goal.ids,
        intoId: id,
        title: goal.title,
        mergedCount: goal.ids.length,
        itemCount,
      });
    }
    return { id, title: goal.title, why: goal.why, confidence };
  });
  return { goals, assignments: proposal.assignments.map((a) => ({ ...a, goalId: a.goalId === null ? null : (into.get(a.goalId) ?? null) })) };
}

/** Explain in plain words why a model's raw sort reply could not be parsed into `goalProposalSchema`. */
export function describeSortParseFailure(raw: string | null): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return 'The model returned an empty response.';
  const cleaned = trimmed
    .replace(/^```(?:json|javascript|js|jsonl)?\s*\n?/im, '')
    .replace(/\n?```\s*$/m, '')
    .trim();
  const firstBrace = cleaned.indexOf('{');
  if (firstBrace < 0) {
    const sample = clip(cleaned, 100);
    return `The model replied with text instead of JSON (“${sample}”).`;
  }
  const lastBrace = cleaned.lastIndexOf('}');
  const candidate = lastBrace > firstBrace ? cleaned.slice(firstBrace, lastBrace + 1) : cleaned.slice(firstBrace);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(candidate);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (lastBrace <= firstBrace || /unexpected end|unterminated|end of json/i.test(msg)) {
      return 'The model’s JSON response was cut off before finishing.';
    }
    return `The model returned malformed JSON (${clip(msg, 120)}).`;
  }
  const checked = goalProposalSchema.safeParse(parsedJson);
  if (checked.success) return 'The model’s goal list could not be read.';
  const issue = checked.error.issues[0];
  if (!issue) return 'The model’s JSON did not match the expected goal format.';
  const where = issue.path.length ? issue.path.join('.') : 'response';
  return `The model’s JSON did not match the expected goal format (${where}: ${clip(issue.message, 120)}).`;
}

/**
 * One call per `SORT_BATCH` items (up to `SORT_PARALLEL` batches concurrently); goals of several
 * batches merge by title, then one merge call names and de-duplicates them. Emits real progress
 * events per batch, per emerging goal placement, and per merge; retries a malformed batch once.
 */
export async function askForGoals(
  items: readonly SourceItem[],
  source: Pick<SortSource, 'managers' | 'messages'>,
  ask: AskModel,
  opts?: { onError?: (reason: string) => void; onProgress?: (event: SortProgressEvent) => void; parallel?: number },
): Promise<GoalProposal | null> {
  if (items.length === 0) return { goals: [], assignments: [] };
  const totalBatches = Math.ceil(items.length / SORT_BATCH);
  const parallel = Math.max(1, Math.min(opts?.parallel ?? SORT_PARALLEL, totalBatches));
  const titleById = new Map(items.map((item) => [item.id, item.title]));

  interface BatchSpec {
    index: number;
    start: number;
    batch: readonly SourceItem[];
    shortIds: Map<string, string>;
    back: Map<string, string>;
    basePrompt: string;
  }
  const batches: BatchSpec[] = [];
  for (let start = 0, index = 0; start < items.length; start += SORT_BATCH, index++) {
    const batch = items.slice(start, start + SORT_BATCH);
    const shortIds = new Map(batch.map((item, i) => [item.id, `i${start + i + 1}`]));
    const back = new Map([...shortIds].map(([id, short]) => [short, id]));
    batches.push({ index, start, batch, shortIds, back, basePrompt: buildSortPrompt(batch, source, shortIds) });
  }

  const merged: GoalProposal = { goals: [], assignments: [] };
  const byTitle = new Map<string, string>();
  const liveCounts = new Map<string, number>();
  let itemsRead = 0;
  let failed = false;
  let firstError: string | undefined;
  let nextIdx = 0;

  const integrateBatch = (spec: BatchSpec, answer: GoalProposal) => {
    itemsRead = Math.min(items.length, itemsRead + spec.batch.length);
    opts?.onProgress?.({
      type: 'batch',
      from: spec.start + 1,
      upto: itemsRead,
      of: items.length,
      parallel,
    });
    const goalIds = new Map<string, string>();
    const goalMeta = new Map<string, string>();
    for (const goal of answer.goals) {
      const key = goal.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const existing = byTitle.get(key);
      const id = existing ?? (spec.index === 0 ? goal.id : `b${spec.index}-${goal.id}`);
      goalIds.set(goal.id, id);
      goalMeta.set(id, goal.title);
      if (!existing) {
        byTitle.set(key, id);
        merged.goals.push({ ...goal, id });
      }
    }
    const placedTitles = new Map<string, string[]>();
    for (const a of answer.assignments) {
      const itemId = spec.back.get(a.itemId) ?? a.itemId;
      const resolvedGoalId = a.goalId === null ? null : (goalIds.get(a.goalId) ?? null);
      merged.assignments.push({ ...a, itemId, goalId: resolvedGoalId });
      if (resolvedGoalId) {
        liveCounts.set(resolvedGoalId, (liveCounts.get(resolvedGoalId) ?? 0) + 1);
        const list = placedTitles.get(resolvedGoalId) ?? [];
        const t = titleById.get(itemId);
        if (t) list.push(t);
        placedTitles.set(resolvedGoalId, list);
      }
    }
    for (const [goalId, titles] of placedTitles) {
      const title = goalMeta.get(goalId) ?? merged.goals.find((g) => g.id === goalId)?.title;
      if (!title) continue;
      opts?.onProgress?.({
        type: 'place',
        goalId,
        title,
        itemCount: liveCounts.get(goalId) ?? titles.length,
        recentTitles: titles.slice(-3),
      });
    }
  };

  const runBatch = async (spec: BatchSpec): Promise<void> => {
    const batchPrefix = totalBatches > 1 ? `Batch ${spec.index + 1} of ${totalBatches}: ` : '';
    let answer: GoalProposal | null = null;
    let lastReason: string | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (failed) return;
      const prompt = attempt === 0
        ? spec.basePrompt
        : `${spec.basePrompt}\n\nYour previous reply could not be parsed (${lastReason}). Reply with ONLY the raw JSON object matching the schema.`;
      let raw: string | null;
      try {
        raw = await ask(SORT_SYSTEM_PROMPT, prompt);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!firstError) firstError = `${batchPrefix}${clip(msg, 220)}`;
        failed = true;
        return;
      }
      if (raw === null) {
        failed = true;
        return;
      }
      answer = parseStructured(raw, goalProposalSchema);
      if (answer) break;
      lastReason = describeSortParseFailure(raw);
    }
    if (!answer) {
      if (!firstError) firstError = `${batchPrefix}${lastReason ?? 'The model returned an unreadable response.'}`;
      failed = true;
      return;
    }
    if (!failed) integrateBatch(spec, answer);
  };

  const workers = Array.from({ length: parallel }, async () => {
    while (!failed) {
      const i = nextIdx++;
      if (i >= batches.length) break;
      await runBatch(batches[i]!);
    }
  });
  await Promise.all(workers);

  if (failed) {
    if (firstError) opts?.onError?.(firstError);
    return null;
  }
  return items.length > SORT_BATCH ? mergeBatchGoals(merged, ask, { ...(opts?.onProgress ? { onProgress: opts.onProgress } : {}) }) : merged;
}

// ---- proposal ---------------------------------------------------------------------------------

/** The workspace most of a goal's items come from; `null` (the new "All projects" one) when none of them has one. */
export function goalWorkspace(itemIds: readonly string[], items: ReadonlyMap<string, SourceItem>, fallback: string | null): string | null {
  const votes = new Map<string, number>();
  for (const id of itemIds) {
    const home = items.get(id)?.managerId;
    if (home) votes.set(home, (votes.get(home) ?? 0) + 1);
  }
  if (itemIds.length && votes.size === 0) return null;
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? fallback;
}

const kindOf = (ids: readonly string[], items: ReadonlyMap<string, SourceItem>) =>
  ids.filter((id) => items.get(id)?.kind === 'routine').length * 2 > ids.length ? ('ongoing' as const) : ('once' as const);

function finish(
  goals: Array<Omit<SortGoal, 'kind' | 'managerId'>>,
  items: SourceItem[],
  earlier: number,
  meta: Pick<MigrationProposal, 'source' | 'fallback' | 'unsure'>,
  at: string,
): MigrationProposal {
  const byId = new Map(items.map((item) => [item.id, item]));
  const fallbackHome = items.find((i) => i.managerId)?.managerId ?? null;
  return {
    version: 1,
    createdAt: at,
    updatedAt: at,
    ...meta,
    goals: goals.map((g) => ({ ...g, kind: kindOf(g.itemIds, byId), managerId: goalWorkspace(g.itemIds, byId, fallbackHome) })),
    items,
    earlier,
  };
}

/** The model's answer → a review where every item is in a goal. Null when nothing clears the threshold. */
export function proposalFromAnswer(answer: GoalProposal, sourceItems: readonly SourceItem[], earlier: number, at: string): MigrationProposal | null {
  const items = sourceItems.map((item) => ({ ...item }));
  const goals = new Map(answer.goals.map((g) => [g.id, { ...g, itemIds: [] as string[] }]));
  const assigned = new Map(answer.assignments.map((a) => [a.itemId, a]));
  const other: string[] = [];
  for (const item of items) {
    const a = assigned.get(item.id);
    const goal = a?.goalId ? goals.get(a.goalId) : undefined;
    if (!a || !goal) {
      other.push(item.id);
      item.notSure = true;
      continue;
    }
    goal.itemIds.push(item.id);
    item.notSure = a.confidence < SORT_THRESHOLD || goal.confidence < SORT_THRESHOLD;
  }
  if (items.length === 0 || items.every((item) => item.notSure)) return null;
  const kept = [...goals.values()]
    .filter((g) => g.itemIds.length > 0)
    .map((g) => ({ id: g.id === OTHER_GOAL_ID ? 'ai-other' : g.id, title: g.title, why: g.why, sure: g.confidence >= SORT_THRESHOLD, itemIds: g.itemIds }))
    .sort((a, b) => Number(b.sure) - Number(a.sure) || b.itemIds.length - a.itemIds.length);
  if (other.length) {
    kept.push({ id: OTHER_GOAL_ID, title: OTHER_TITLE, why: 'Did not fit a topic clearly; move what belongs elsewhere.', sure: false, itemIds: other });
  }
  const notSure = items.filter((item) => item.notSure).length;
  return finish(kept, items, earlier, { source: 'ai', unsure: notSure * 2 >= items.length }, at);
}

/** Without AI: a first guess by project (routines without one together), every item "not sure". */
export function proposalByProject(sourceItems: readonly SourceItem[], earlier: number, fallback: SortFallback, at: string): MigrationProposal {
  const items = sourceItems.map((item) => ({ ...item, notSure: true }));
  const groups = new Map<string, { title: string; ids: string[] }>();
  for (const item of items) {
    const key = item.kind === 'task' || item.projectId ? (item.projectId ?? '') : '__routines';
    const name = item.kind === 'task' ? item.where : (items.find((i) => i.kind === 'task' && i.projectId === item.projectId)?.where ?? 'Recurring');
    const group = groups.get(key) ?? { title: key === '__routines' ? 'Recurring work' : `${name} work`, ids: [] };
    group.ids.push(item.id);
    groups.set(key, group);
  }
  const goals = [...groups].map(([key, g], i) => ({
    id: `p${i + 1}`,
    title: g.title,
    why: key === '__routines' ? 'Jobs that run on their own, as a starting point.' : 'Everything in this project, as a starting point.',
    sure: false,
    itemIds: g.ids,
  }));
  return finish(goals, items, earlier, { source: 'project', fallback, unsure: false }, at);
}

/** The user's edits, checked: every item in exactly one goal; a moved item is no longer "not sure". */
export function saveEdits(current: MigrationProposal, input: SaveSortInput, at: string): MigrationProposal | { error: string } {
  const all = new Set(current.items.map((i) => i.id));
  const seen = new Set<string>();
  for (const goal of input.goals) {
    for (const id of goal.itemIds) {
      if (!all.has(id)) return { error: `unknown item ${id}` };
      if (seen.has(id)) return { error: `item ${id} is in two goals` };
      seen.add(id);
    }
  }
  if (seen.size !== all.size) return { error: 'every item must be in a goal' };
  if (new Set(input.goals.map((g) => g.id)).size !== input.goals.length) return { error: 'goal ids must be unique' };
  const before = new Map(current.goals.flatMap((g) => g.itemIds.map((id) => [id, g.id] as const)));
  const items = current.items.map((item) => {
    const now = input.goals.find((g) => g.itemIds.includes(item.id))!.id;
    return now === before.get(item.id) ? item : { ...item, notSure: false };
  });
  const byId = new Map(items.map((item) => [item.id, item]));
  const fallbackHome = current.goals.find((g) => g.managerId)?.managerId ?? null;
  const goals: SortGoal[] = input.goals.map((g) => {
    const old = current.goals.find((x) => x.id === g.id);
    return {
      id: g.id,
      title: g.title,
      why: old?.why ?? 'Added by you.',
      sure: old?.sure ?? true,
      kind: g.itemIds.length ? kindOf(g.itemIds, byId) : (old?.kind ?? 'once'),
      managerId: g.itemIds.length ? goalWorkspace(g.itemIds, byId, fallbackHome) : (old?.managerId ?? fallbackHome),
      itemIds: g.itemIds,
    };
  });
  return { ...current, updatedAt: at, goals, items };
}

// ---- apply ------------------------------------------------------------------------------------

export interface ApplySortResult {
  created: ApplySortResponse['created'];
  skipped: number;
  filedGoals: number;
  closedWorkspaces: number;
  placedAfter: number;
}

/** True when every item in a non-ongoing goal (other than "Other work") is already finished (#uc=prep-tidy). */
export function isFinishedGoal(goal: Pick<SortGoal, 'id' | 'kind' | 'itemIds'>, items: ReadonlyMap<string, SourceItem>): boolean {
  if (goal.id === OTHER_GOAL_ID || goal.kind === 'ongoing' || goal.itemIds.length === 0) return false;
  return goal.itemIds.every((id) => {
    const item = items.get(id);
    if (!item || item.kind === 'routine') return false;
    return item.taskState !== undefined && FINISHED.has(item.taskState);
  });
}

/** Place tasks/routines created after the proposal was computed into their best matching goal at Switch. */
export function placeNewItemsIntoProposal(
  proposal: MigrationProposal,
  freshItems: readonly SourceItem[],
): { proposal: MigrationProposal; placedAfter: number } {
  const known = new Set(proposal.items.map((i) => i.id));
  const added = freshItems.filter((i) => !known.has(i.id));
  if (added.length === 0 || proposal.goals.length === 0) return { proposal, placedAfter: 0 };

  const items = [...proposal.items, ...added];
  const byId = new Map(items.map((i) => [i.id, i]));
  const goals = proposal.goals.map((g) => ({ ...g, itemIds: [...g.itemIds] }));
  const haystack = new Map(
    goals.map((g) => [
      g.id,
      `${g.title} ${g.itemIds.map((id) => byId.get(id)?.title ?? '').join(' ')}`.toLowerCase(),
    ]),
  );

  for (const item of added) {
    const words = item.title.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
    let best: (typeof goals)[number] | undefined;
    let bestScore = 0;
    for (const g of goals) {
      if (item.managerId && g.managerId && item.managerId !== g.managerId) continue;
      const text = haystack.get(g.id) ?? '';
      const score = words.filter((w) => text.includes(w)).length;
      if (score > bestScore) {
        bestScore = score;
        best = g;
      }
    }
    const fallback =
      goals.find((g) => g.id === OTHER_GOAL_ID && (!item.managerId || g.managerId === item.managerId)) ??
      goals.find((g) => !item.managerId || g.managerId === item.managerId) ??
      goals[goals.length - 1]!;
    (best ?? fallback).itemIds.push(item.id);
  }
  return { proposal: { ...proposal, goals, items }, placedAfter: added.length };
}

/**
 * Creates each non-empty goal in its workspace and links its tasks and routines. A job lives in its
 * own workspace, so one from another workspace gets a goal of the same name there: nothing is left out.
 * Finished goals are filed directly into Done (#uc=prep-tidy).
 */
export const EARLIER_WORK = { title: 'Earlier work', purpose: 'Everything finished before the move, kept for the record.' } as const;

export function applyProposal(
  proposal: MigrationProposal,
  deps: {
    goalsStore: GoalsStore;
    managerExists: (id: string) => boolean;
    newWorkspaceId?: string;
    now?: Date;
    earlierRuns?: readonly EarlierRun[];
    /** Optional: close workspaces whose goals are all finished and quiet since a past month. */
    closeWorkspace?: (managerId: string, closed: { reason: string; lastActivity?: string; closedAt: string }) => void;
    /** Optional: latest activity ISO timestamp per workspace for stale-workspace detection. */
    workspaceLastActivity?: ReadonlyMap<string, string>;
    /** Optional: freshly collected items so tasks started while sorting are placed too. */
    freshItems?: readonly SourceItem[];
  },
): ApplySortResult {
  const nowDate = deps.now ?? new Date();
  const at = nowDate.toISOString();
  const { proposal: merged, placedAfter } = deps.freshItems
    ? placeNewItemsIntoProposal(proposal, deps.freshItems)
    : { proposal, placedAfter: 0 };
  const items = new Map(merged.items.map((item) => [item.id, item]));
  const created: ApplySortResult['created'] = [];
  let skipped = 0;
  let filedGoals = 0;
  const touchedWorkspaces = new Set<string>();
  const activeWorkspaces = new Set<string>();

  for (const goal of merged.goals) {
    const home = goal.managerId ?? deps.newWorkspaceId;
    const parts = new Map<string, string[]>();
    for (const id of goal.itemIds) {
      const item = items.get(id);
      // A job stays in its own workspace; work no workspace sees goes to the new one, beside its goal's other items.
      const target = item?.routine?.kind === 'manager-job' && item.managerId ? item.managerId : item?.managerId === null ? (deps.newWorkspaceId ?? home) : home;
      if (!target || !deps.managerExists(target)) {
        skipped += 1;
        continue;
      }
      parts.set(target, [...(parts.get(target) ?? []), id]);
    }
    const goalDone = isFinishedGoal(goal, items);
    for (const [managerId, ids] of parts) {
      touchedWorkspaces.add(managerId);
      const projects = [...new Set(ids.map((id) => items.get(id)?.projectId).filter((p): p is string => Boolean(p)))];
      const made = deps.goalsStore.create(managerId, { title: goal.title, kind: goal.kind, ...(goal.why ? { purpose: goal.why } : {}), ...(projects.length ? { projects } : {}) }, at);
      let tasks = 0;
      let routines = 0;
      for (const id of ids) {
        const item = items.get(id)!;
        const result =
          item.kind === 'task' && item.projectId && item.runId
            ? deps.goalsStore.linkTask(managerId, made.id, { projectId: item.projectId, runId: item.runId }, at)
            : item.routine
              ? deps.goalsStore.linkRoutine(managerId, made.id, item.routine, at)
              : undefined;
        if (result === undefined || result === GOAL_LINKS_FULL) skipped += 1;
        else if (item.kind === 'task') tasks += 1;
        else routines += 1;
      }
      if (goalDone && routines === 0 && tasks > 0) {
        deps.goalsStore.setLifecycle(managerId, made.id, 'done', at);
        filedGoals += 1;
      } else {
        activeWorkspaces.add(managerId);
      }
      created.push({ managerId, goalId: made.id, title: made.title, kind: made.kind, tasks, routines });
    }
  }
  // Prototype `sort-list`: older finished work goes, unread, to a done "Earlier work" goal per workspace.
  const earlier = new Map<string, EarlierRun[]>();
  for (const run of deps.earlierRuns ?? []) {
    const home = run.managerId ?? deps.newWorkspaceId;
    if (!home || !deps.managerExists(home)) continue;
    earlier.set(home, [...(earlier.get(home) ?? []), run]);
  }
  for (const [managerId, all] of earlier) {
    touchedWorkspaces.add(managerId);
    // A goal holds at most GOAL_TASK_REFS_MAX tasks: a long history fills more than one, so none is left out.
    for (let start = 0; start < all.length; start += GOAL_TASK_REFS_MAX) {
      const runs = all.slice(start, start + GOAL_TASK_REFS_MAX);
      const projects = [...new Set(runs.map((run) => run.projectId))];
      const made = deps.goalsStore.create(managerId, { title: EARLIER_WORK.title, kind: 'once', purpose: EARLIER_WORK.purpose, projects }, at);
      // One write for the whole chunk: collectItems read these as linked nowhere, and one write per link is quadratic.
      const refs = runs.map((run) => ({ projectId: run.projectId, runId: run.runId, linkedAt: at }));
      deps.goalsStore.mutate(managerId, (goals) => goals.map((g) => (g.id === made.id ? { ...g, taskRefs: [...g.taskRefs, ...refs], updatedAt: at } : g)));
      deps.goalsStore.setLifecycle(managerId, made.id, 'done', at);
      created.push({ managerId, goalId: made.id, title: made.title, kind: made.kind, tasks: refs.length, routines: 0 });
    }
  }

  // Close stale workspaces: every goal is done and latest work is in a past month (quiet > 30 days).
  let closedWorkspaces = 0;
  if (deps.closeWorkspace && deps.workspaceLastActivity) {
    const nowMonth = `${nowDate.getUTCFullYear()}-${nowDate.getUTCMonth()}`;
    for (const managerId of touchedWorkspaces) {
      if (activeWorkspaces.has(managerId)) continue;
      const goals = deps.goalsStore.list(managerId);
      if (goals.length === 0 || goals.some((g) => g.status !== 'done')) continue;
      const lastIso = deps.workspaceLastActivity.get(managerId);
      if (!lastIso) continue;
      const lastMs = Date.parse(lastIso);
      if (!Number.isFinite(lastMs) || nowDate.getTime() - lastMs <= SORT_WINDOW_MS) continue;
      const lastDate = new Date(lastMs);
      if (`${lastDate.getUTCFullYear()}-${lastDate.getUTCMonth()}` === nowMonth) continue;
      const monthName = lastDate.toLocaleDateString('en-US', { month: 'long' });
      deps.closeWorkspace(managerId, {
        reason: `No tasks since ${monthName}, and everything in it finished.`,
        lastActivity: monthName,
        closedAt: at,
      });
      closedWorkspaces += 1;
    }
  }

  return { created, skipped, filedGoals, closedWorkspaces, placedAfter };
}
