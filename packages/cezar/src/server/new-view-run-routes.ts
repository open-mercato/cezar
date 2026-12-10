import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Hono, type Context, type Next } from 'hono';
import {
  BRIEF_CHANGE_LIMIT,
  BRIEF_RETENTION_MS,
  BRIEF_RUN_LIMIT,
  BRIEF_FAILED_ROUTINE_LIMIT,
  BRIEF_GOAL_DECISION_LIMIT,
  NOW_SIGN_IN_LIMIT,
  NOW_FAILED_ROUTINE_LIMIT,
  deriveTaskState,
  managerAccessOf,
  PR_RUN_LIMIT,
  boundBriefFacts,
  briefRunsQuerySchema,
  briefRunsSelectionSchema,
  managerIdParamSchema,
  runReferenceQuerySchema,
  type BriefChange,
  type BriefFailedRoutine,
  type BriefGoalDecision,
  type BriefRoutineChange,
  type BriefTaskChange,
  type Routine,
  type RoutineRun,
  type BriefRunsResponse,
  type BriefRunsSelection,
  type Goal,
  type Manager,
  type NowRunsResponse,
  type ManagerMessage,
  type RunIndexEntry,
  type RunReferenceResponse,
} from '@open-mercato/cezar-contract';

import { describeAction } from '../managers/engine.ts';
import { canFixChecklistItem } from '../managers/goal-items.ts';
import { cachedGoalPrContext, goalRunTaskState, goalTaskPr, ownedGoalPrs } from '../managers/goal-prs.ts';
import { openGoalDecisions } from '../managers/goal-attention.ts';
import { buildWorkspaceRoutines, effectiveMergeProposals, goalRunRefs } from '../managers/routines.ts';
import type { ManagerProjectSource } from '../managers/snapshot.ts';
import { compareIsoDesc, lastActivityAt } from '../runs/run-index.ts';
import type { RunRecord } from '../runs/store.ts';
import { jsonZodValidator, paramZodValidator, queryZodValidator } from './validators.ts';

interface NewViewRunsDeps {
  requireManagers: (c: Context, next: Next) => Promise<Response | void>;
  projects: () => Promise<ManagerProjectSource[]>;
  manager: (id: string) => Manager | undefined;
  managers: () => Manager[];
  messages: (id: string) => ManagerMessage[];
  goalMessages: (id: string, goalId: string) => ManagerMessage[];
  goals: (id: string) => Goal[];
  followed: (id: string) => string[];
  tidy: () => BriefRunsResponse['tidy'];
  indexEntry: (projectId: string, run: RunRecord) => RunIndexEntry;
  /** Skipped cards (item-cfec0d) leave the brief's decisions too. */
  skipped?: (managerId: string) => ((message: ManagerMessage) => boolean) | undefined;
}

interface Candidate {
  projectId: string;
  run: RunRecord;
  at: string;
}

const newestFirst = (a: Candidate, b: Candidate) => compareIsoDesc(a.at, b.at);
const keyOf = (projectId: string, runId: string) => `${projectId}/${runId}`;

function externalUrl(value: string | undefined): URL | undefined {
  if (!value) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return undefined;
  return url;
}

function taskStateAt(run: RunRecord, state: BriefTaskChange['taskState']): string {
  const started = run.startedAt ?? run.createdAt;
  switch (state) {
    case 'in_progress':
      // Continue has its own persisted step. Ordinary step or transcript activity stays
      // within the same running state.
      return [...run.steps].reverse().find((step) => /^continue-\d+$/.test(step.id) && step.startedAt)?.startedAt ?? started;
    case 'waiting_on_you':
      return run.waitingSince ?? run.awaitingAnswerSince ?? run.parked?.at ?? run.finishedAt ??
        [...run.steps].reverse().find((step) => step.status === 'waiting')?.finishedAt ?? started;
    default:
      return run.finishedAt ?? started;
  }
}

function briefRuns(
  manager: Manager, goals: readonly Goal[], followed: readonly string[], projects: readonly ManagerProjectSource[],
  messages: readonly ManagerMessage[], jobGoalByMessage: ReadonlyMap<string, string>,
  { since, tasksSeenThrough, seenFacts }: Pick<BriefRunsSelection, 'since'> & Partial<Omit<BriefRunsSelection, 'since'>>,
  now: number,
): Omit<BriefRunsResponse, 'goalDecisions' | 'goalDecisionCount'> {
  const goalByRun = new Map<string, Goal>();
  const landedItems = new Map<string, { at: string; sha?: string | undefined }>();
  const automationIdsByProject = new Map<string, Set<string>>();
  for (const goal of goals) {
    for (const ref of goal.routineRefs) {
      if (ref.kind !== 'automation') continue;
      const ids = automationIdsByProject.get(ref.projectId) ?? new Set<string>();
      ids.add(ref.automationId);
      automationIdsByProject.set(ref.projectId, ids);
    }
    for (const ref of goalRunRefs(goal)) {
      const key = keyOf(ref.projectId, ref.runId);
      const current = goalByRun.get(key);
      if (!current || (current.status === 'done' && goal.status !== 'done')) goalByRun.set(key, goal);
    }
    for (const { task, fixedIn } of goal.checklist?.mine ?? []) {
      if (task && fixedIn) landedItems.set(keyOf(task.projectId, task.runId), fixedIn);
    }
  }
  const relevant = new Set([...followed, ...goalByRun.keys()]);
  const projectsWithLinks = new Set([...relevant].map((key) => key.split('/', 1)[0]));
  const connected = (id: string) => manager.projects === 'all' || manager.projects.includes(id);
  const sources = projects.filter(({ id }) => connected(id) || projectsWithLinks.has(id) || automationIdsByProject.has(id));
  const context = cachedGoalPrContext(new Map(sources.map((source) => [source.id, source.root])));
  const candidates: Candidate[] = [];
  const taskChanges: BriefTaskChange[] = [];
  const landings = new Map<string, BriefTaskChange>();
  const routineSources: Array<{ projectId: string; dataDir: string; runs: RunRecord[] }> = [];
  const runsByProject = new Map<string, Map<string, RunRecord>>();
  const factFloor = Date.parse(since);
  const taskCutoff = Math.max(factFloor, Math.min(now, tasksSeenThrough ? Date.parse(tasksSeenThrough) : factFloor));
  const inWindow = (time: number) => time > factFloor && time <= now;
  const runsOf = (project: ManagerProjectSource) => {
    const saved = runsByProject.get(project.id);
    if (saved) return saved;
    const runs = new Map(project.runs().map((run) => [run.id, run]));
    runsByProject.set(project.id, runs);
    return runs;
  };
  const factsOf = (changes: ReadonlyMap<string, BriefChange>) =>
    [...changes].flatMap(([key, change]) => {
      const time = Date.parse(change.at);
      if (!inWindow(time)) return [];
      const identity = change.kind === 'task' ? key : [key, change.routineId, change.outcome, change.at];
      const id = createHash('sha256').update(JSON.stringify([manager.id, change.kind, identity])).digest().subarray(0, 16).toString('base64url');
      return [{ id, at: new Date(time).toISOString(), change }];
    });
  const addLanding = (key: string, change: BriefTaskChange) => {
    const previous = landings.get(key);
    if (!previous) {
      landings.set(key, change);
    } else {
      // Duplicated task records can know different things about the same landing. Keep the
      // first landing time, but link to the goal's task if one of the copies is filed there.
      const first = compareIsoDesc(change.at, previous.at) > 0 ? change : previous;
      const target = change.goalId && !previous.goalId ? change : previous;
      landings.set(key, { ...target, at: first.at });
    }
  };

  for (const project of sources) {
    const projectId = project.id;
    const isConnected = connected(projectId);
    const byId = runsOf(project);
    const projectPrs = context.get(projectId);
    if (isConnected || automationIdsByProject.has(projectId)) {
      routineSources.push({ projectId, dataDir: project.dataDir ?? join(project.root, '.ai/cezar'), runs: [...byId.values()] });
    }
    for (const run of byId.values()) {
      const key = keyOf(projectId, run.id);
      const filed = relevant.has(key);
      if ((!isConnected && !filed) || run.archived) continue;
      const automated = !run.deferredBinding && (run.automation || run.automationTrigger || run.automationTracker);
      if (!run.dispatch?.parentRunId && !automated) candidates.push({ projectId, run, at: lastActivityAt(run) });

      const owner = run.startedByManager?.id;
      if (!filed && owner && owner !== manager.id) continue;
      const goal = goalByRun.get(key);
      const task = {
        kind: 'task' as const, projectId, runId: run.id, title: (run.titleSummary ?? run.title).slice(0, 512),
        ...(goal ? { goalId: goal.id, goalTitle: goal.title } : {}),
      };
      let landedAt = 0;
      if (canFixChecklistItem(run)) {
        // An old task can have a newly cached merge. Keep checking its PR evidence,
        // even when the task itself has had no recent activity.
        const created = Date.parse(run.createdAt);
        const merged = ownedGoalPrs(run, projectPrs, byId).filter((pr) =>
          pr.status === 'merged' && pr.endedAt && Date.parse(pr.endedAt) >= created);
        for (const pr of merged) {
          const url = externalUrl(pr.url);
          const prUrl = url && (url.origin + url.pathname.replace(/\/$/, ''));
          landedAt = Math.max(landedAt, Date.parse(pr.endedAt!));
          addLanding(prUrl ?? `pr:${projectId}/${pr.number}`, {
            ...task, at: pr.endedAt!, taskState: 'landed', prNumber: pr.number,
            ...(pr.title ? { title: pr.title.slice(0, 512) } : {}),
            ...(prUrl ? { prUrl } : {}),
          });
        }
        const local = run.landing?.status === 'landed' ? run.landing : landedItems.get(key);
        if (!merged.length && local && Date.parse(local.at) >= created) {
          landedAt = Date.parse(local.at);
          addLanding(local.sha ? `commit:${projectId}/${local.sha}` : key, { ...task, taskState: 'landed', at: local.at });
        }
      }

      if (!filed && owner !== manager.id) continue;
      const state = goalRunTaskState(run, run.prEnded ? goalTaskPr(run, projectPrs) : undefined);
      if (state === 'done' || state === 'waiting_on_you' || state === 'failed' || state === 'in_progress') {
        const at = taskStateAt(run, state);
        const time = Date.parse(at);
        // A landing settles the task's earlier state. A subsequent Continue can bring a new one.
        if (!(time > Math.max(taskCutoff, landedAt) && time <= now)) continue;
        taskChanges.push({ ...task, at, taskState: state });
      }
    }
  }

  const routineTasks = new Set<string>();
  const routineChanges = new Map<string, BriefRoutineChange>();
  const goalTitles = new Map(goals.map(({ id, title }) => [id, title]));
  const failedRoutines: BriefFailedRoutine[] = [];
  let enabledRoutineCount = 0;
  buildWorkspaceRoutines({
    manager, goals, messages, projects: routineSources, now: new Date(now),
    includeAutomation: (projectId, definition) => automationIdsByProject.get(projectId)?.has(definition.id) === true ||
      (connected(projectId) && (!definition.report?.managerId || definition.report.managerId === manager.id)),
    findAutomationRun: (source, log) => {
      if (!log.runId || !log.receiptId) return undefined;
      const { runId, receiptId, automationId } = log;
      const matches = projects.flatMap((project) => {
        if (project.id === source) return [];
        const run = runsOf(project).get(runId);
        const origin = run?.automation ?? run?.automationTracker ?? run?.automationTrigger;
        if (!run || origin?.automationId !== automationId || origin.receiptId !== receiptId) return [];
        return [{ projectId: project.id, run }];
      });
      return matches.length === 1 ? matches[0] : undefined;
    },
    onRuns: (routine, runs) => {
      const job = routine.source.kind === 'manager-job';
      const scoped = runs.flatMap((run) => {
        const { projectId, runId } = run.destination;
        const key = projectId && runId ? keyOf(projectId, runId) : undefined;
        const task = projectId && runId ? runsByProject.get(projectId)?.get(runId) : undefined;
        // A launch receipt by itself does not attest that its task finished.
        if (run.outcome === 'done' && !job && !task) return [];
        const owner = task?.startedByManager?.id;
        if (key && owner && owner !== manager.id && !routine.goalId && !relevant.has(key)) return [];
        return [{ run, key, task }];
      });
      if (routine.enabled) enabledRoutineCount += 1;
      const latest = scoped.reduce<RoutineRun | undefined>((latest, { run }) =>
        !latest || compareIsoDesc(run.at, latest.at) < 0 ? run : latest, undefined);
      if (routine.enabled && !routine.pausedWithGoal && latest?.outcome === 'failed') {
        const canRerun = !manager.inactive && !manager.closed && !scoped.some(({ run }) => run.outcome === 'running' || run.outcome === 'queued') && (
          routine.source.kind === 'manager-job' || (connected(routine.source.projectId) && managerAccessOf(manager, routine.source.projectId) === 'write')
        );
        failedRoutines.push({ ...routineChange(routine, latest, 'failed', latest.at), outcome: 'failed', source: routine.source, canRerun });
      }
      for (const { run, key, task } of scoped) {
        if (run.outcome !== 'done' && run.outcome !== 'failed' && run.outcome !== 'cancelled') continue;
        if (key) routineTasks.add(key);
        const at = task?.finishedAt ?? run.at;
        if (!inWindow(Date.parse(at))) continue;
        const identity = job ? `job-message:${run.id}` : key ?? `${routine.id}/${run.id}`;
        const previous = routineChanges.get(identity);
        if (previous && compareIsoDesc(at, previous.at) >= 0) continue;
        const change = routineChange(routine, run, run.outcome, at);
        const goalId = (job ? jobGoalByMessage.get(run.id) : routine.goalId) ?? null;
        const goalTitle = goalId ? goalTitles.get(goalId) : undefined;
        const owningGoal = key ? goalByRun.get(key) : undefined;
        const { goalId: _goalId, ...destination } = change.destination;
        const targetGoalId = goalId ?? owningGoal?.id;
        change.destination = {
          ...destination,
          ...(targetGoalId ? { goalId: targetGoalId } : {}),
          ...(job ? { label: `Posted in ${goalTitle ? `“${goalTitle}”` : manager.name}`.slice(0, 256) } : {}),
        };
        if (change.destination.kind === 'task' && !task) {
          change.destination = { kind: 'none', label: 'No task available', ...(targetGoalId ? { goalId: targetGoalId } : {}) };
        }
        routineChanges.set(identity, {
          ...change,
          goalId,
          ...(goalTitle ? { goalTitle } : {}),
        });
      }
    },
  });
  const retained = boundBriefFacts(since, [...factsOf(landings), ...factsOf(routineChanges)]);
  const acknowledged = new Set(seenFacts);
  const unseen = retained.facts.filter(({ id }) => !acknowledged.has(id));
  const retainedFloor = Date.parse(retained.since);
  const activity: BriefChange[] = [
    ...taskChanges.filter((change) => Date.parse(change.at) > retainedFloor && !routineTasks.has(keyOf(change.projectId, change.runId))),
    ...unseen.map(({ change }) => change),
  ].sort((a, b) => compareIsoDesc(a.at, b.at));
  const changeCounts = { landed: 0, routine: 0, done: 0, waiting_on_you: 0, failed: 0, in_progress: 0 };
  for (const change of activity) changeCounts[change.kind === 'routine' ? 'routine' : change.taskState] += 1;
  return {
    since: retained.since,
    asOf: new Date(now).toISOString(),
    candidates: candidates.sort(newestFirst).slice(0, BRIEF_RUN_LIMIT).map(({ projectId, run }) => {
      const prNumber = goalTaskPr(run, context.get(projectId))?.number;
      return {
        projectId, id: run.id, title: run.title.slice(0, 512), createdAt: run.createdAt,
        taskState: deriveTaskState(run),
        ...(prNumber !== undefined ? { prNumber } : {}),
      };
    }),
    changes: activity.slice(0, BRIEF_CHANGE_LIMIT),
    newFacts: unseen.map(({ id, at }) => ({ id, at })),
    changeCounts,
    enabledRoutineCount,
    failedRoutines: failedRoutines.sort((a, b) => compareIsoDesc(a.at, b.at)).slice(0, BRIEF_FAILED_ROUTINE_LIMIT),
    failedRoutineCount: failedRoutines.length,
  };
}

function routineChange(routine: Routine, run: RoutineRun, outcome: BriefRoutineChange['outcome'], at: string): BriefRoutineChange {
  const { refs, url: rawUrl, ...destination } = run.destination;
  const url = externalUrl(rawUrl);
  const subject = routine.source.kind === 'automation' && routine.source.automationKind !== 'schedule'
    ? refs?.flatMap((ref) => {
      if (ref.kind !== 'pr' && ref.kind !== 'issue') return [];
      const url = externalUrl(ref.url);
      return url ? [{ kind: ref.kind, label: ref.label.slice(0, 128), url: url.href }] : [];
    })[0] : undefined;
  return {
    kind: 'routine', routineId: routine.id, runId: run.id, goalId: routine.goalId, name: routine.name, outcome, at,
    summary: run.summary.slice(0, 512),
    destination: { ...destination, label: destination.label.slice(0, 256), ...(url ? { url: url.href } : {}) },
    ...(subject ? { subject } : {}),
  };
}

function briefJobMessage(message: ManagerMessage): message is Extract<ManagerMessage, { kind: 'assistant' }> {
  if (message.kind !== 'assistant' || message.turn !== 'job' || message.automationReport || message.resumeAt) return false;
  // Additional questions from one job turn have their own message IDs, but no job outcome.
  return !message.ask || Boolean(message.text.trim() || message.error || message.stopped || message.jobStartedTasks?.length);
}

function briefGoalDecisions(manager: Manager, goal: Goal, messages: ManagerMessage[], skipped?: (message: ManagerMessage) => boolean): BriefGoalDecision[] {
  if (manager.inactive || goal.status === 'done') return [];
  const mergeStyle = effectiveMergeProposals(manager, goal);
  return openGoalDecisions(messages, mergeStyle, skipped).flatMap((message) => {
    const title = message.kind === 'action' ? describeAction(message.action) : message.ask.questions[0]?.question;
    return title ? [{ goalId: goal.id, goalTitle: goal.title, messageId: message.id, title: title.slice(0, 512), at: message.at }] : [];
  });
}

function matchesPr(run: RunRecord, number: number): boolean {
  const fromUrl = (url: string | undefined) => Number(/\/(?:pull|merge_requests)\/(\d+)(?:[/?#]|$)/.exec(url ?? '')?.[1]);
  const title = run.titleSummary ?? run.title;
  const fromTitle = /\/pull\/(\d+)\b/i.exec(title)?.[1] ??
    /\bPR\s*#?(\d+)\b|#(\d+)\b|^\s*(\d+):\s*/i.exec(title)?.slice(1).find(Boolean);
  return run.prNumber === number || run.markerRefs?.pr === number || run.prRefs?.some((ref) => ref.number === number) === true ||
    fromUrl(run.pullRequestUrl) === number || fromUrl(run.referencedPullRequestUrl) === number || Number(fromTitle) === number;
}

export function newViewRunRoutes(deps: NewViewRunsDeps) {
  const readBrief = async (id: string, selection: Pick<BriefRunsSelection, 'since'> | BriefRunsSelection) => {
    const manager = deps.manager(id);
    if (!manager) return undefined;
    const projects = (await deps.projects()).filter((project) => project.available);
    const now = Date.now();
    const since = new Date(Math.min(now, Math.max(Date.parse(selection.since), now - BRIEF_RETENTION_MS))).toISOString();
    const floor = Date.parse(since);
    const goals = deps.goals(id);
    const messages: ManagerMessage[] = [];
    const oldJobResults = new Map<string, Extract<ManagerMessage, { kind: 'assistant' }>>();
    const jobGoalByMessage = new Map<string, string>();
    const collectJobs = (thread: ManagerMessage[], goalId?: string) => {
      for (const message of thread) {
        if (!briefJobMessage(message)) continue;
        if (Date.parse(message.at) > floor || message.streaming) {
          messages.push(message);
          if (goalId) jobGoalByMessage.set(message.id, goalId);
          continue;
        }
        // Keep the latest older outcome for the failed-routine summary without projecting
        // the whole job transcript into routine history. Streaming jobs still affect rerun access.
        const key = message.jobId ? `id:${message.jobId}` : `name:${message.jobName}`;
        const last = oldJobResults.get(key);
        if (!last || compareIsoDesc(message.at, last.at) < 0 || (message.at === last.at && message.seq > last.seq)) {
          oldJobResults.set(key, message);
        }
      }
    };
    if (manager.jobs.length) collectJobs(deps.messages(id));
    const decisions: BriefGoalDecision[] = [];
    for (const goal of goals) {
      const hasJob = goal.routineRefs.some((ref) => ref.kind === 'manager-job');
      if (!hasJob && (manager.inactive || goal.status === 'done')) continue;
      const thread = deps.goalMessages(id, goal.id);
      decisions.push(...briefGoalDecisions(manager, goal, thread, deps.skipped?.(id)));
      if (hasJob) collectJobs(thread, goal.id);
    }
    messages.push(...oldJobResults.values());
    const runs = briefRuns(manager, goals, deps.followed(id), projects, messages, jobGoalByMessage, { ...selection, since }, now);
    const tidy = deps.tidy();
    return {
      ...runs,
      goalDecisions: decisions.sort((a, b) => compareIsoDesc(a.at, b.at)).slice(0, BRIEF_GOAL_DECISION_LIMIT),
      goalDecisionCount: decisions.length,
      ...(tidy ? { tidy } : {}),
    } satisfies BriefRunsResponse;
  };
  return new Hono()
    .use('/workspace/new-view/now-runs', deps.requireManagers)
    .use('/workspace/managers/:id/brief-runs', deps.requireManagers)
    .get('/workspace/new-view/now-runs', async (c) => {
      const projects = (await deps.projects()).filter((project) => project.available);
      const sources = projects.map((source) => ({
        projectId: source.id, dataDir: source.dataDir ?? join(source.root, '.ai/cezar'), runs: source.runs(),
      }));
      const waiting = sources.flatMap((project) => project.runs.flatMap((run) => {
        if (run.archived || run.status !== 'waiting' || run.parked?.kind !== 'auth') return [];
        const { provider, profileId } = run.parked;
        return [{ projectId: project.projectId, id: run.id, title: (run.titleSummary ?? run.title).slice(0, 512), provider, profileId, at: lastActivityAt(run) }];
      }));
      const failingRoutines = deps.managers().flatMap((manager) => buildWorkspaceRoutines({
        manager,
        goals: deps.goals(manager.id),
        messages: deps.messages(manager.id),
        projects: sources.filter((source) => manager.projects === 'all' || manager.projects.includes(source.projectId)),
        latestEnabledOnly: true,
      }).flatMap((routine) => {
        const last = routine.runs[0];
        return last?.outcome === 'failed' ? [{ managerId: manager.id, id: routine.id, name: routine.name, at: last.at, summary: last.summary }] : [];
      }));
      const body: NowRunsResponse = {
        failingRoutines: failingRoutines.sort((a, b) => compareIsoDesc(a.at, b.at)).slice(0, NOW_FAILED_ROUTINE_LIMIT),
        signIns: waiting.sort((a, b) => compareIsoDesc(a.at, b.at)).slice(0, NOW_SIGN_IN_LIMIT).map(({ at, ...run }) => run),
      };
      return c.json(body);
    })
    .get('/workspace/managers/:id/brief-runs', paramZodValidator(managerIdParamSchema), queryZodValidator(briefRunsQuerySchema), async (c) => {
      const brief = await readBrief(c.req.valid('param').id, c.req.valid('query'));
      return brief ? c.json(brief) : c.json({ error: 'manager not found' }, 404);
    })
    // The browser's fact selection can outgrow a query string. Both methods are read-only.
    .post('/workspace/managers/:id/brief-runs', paramZodValidator(managerIdParamSchema), jsonZodValidator(briefRunsSelectionSchema), async (c) => {
      const brief = await readBrief(c.req.valid('param').id, c.req.valid('json'));
      return brief ? c.json(brief) : c.json({ error: 'manager not found' }, 404);
    })
    .get('/workspace/new-view/run-reference', queryZodValidator(runReferenceQuerySchema), async (c) => {
      const { projectId, runId, pr } = c.req.valid('query');
      const project = (await deps.projects()).find((source) => source.id === projectId && source.available);
      const list = project?.runs() ?? [];
      const runs = runId !== undefined
        ? list.filter((run) => run.id === runId).slice(0, 1)
        : list.filter((run) => matchesPr(run, Number(pr)))
          .map((run) => ({ projectId, run, at: lastActivityAt(run) }))
          .sort(newestFirst).slice(0, PR_RUN_LIMIT).map(({ run }) => run);
      const body: RunReferenceResponse = { runs: runs.map((run) => deps.indexEntry(projectId, run)) };
      return c.json(body);
    });
}
