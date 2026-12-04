import { join } from 'node:path';
import { Hono, type Context, type Next } from 'hono';
import {
  BRIEF_CHANGE_LIMIT,
  BRIEF_RUN_LIMIT,
  BRIEF_FAILED_ROUTINE_LIMIT,
  BRIEF_GOAL_DECISION_LIMIT,
  NOW_SIGN_IN_LIMIT,
  NOW_FAILED_ROUTINE_LIMIT,
  deriveTaskState,
  managerAccessOf,
  PR_RUN_LIMIT,
  briefRunsQuerySchema,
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
import { paramZodValidator, queryZodValidator } from './validators.ts';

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
}

interface Candidate {
  projectId: string;
  run: RunRecord;
  at: string;
}

const newestFirst = (a: Candidate, b: Candidate) => compareIsoDesc(a.at, b.at);
const keyOf = (projectId: string, runId: string) => `${projectId}/${runId}`;

function pullRequestUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return undefined;
  return url.origin + url.pathname.replace(/\/$/, '');
}

function briefRuns(
  manager: Manager, goals: readonly Goal[], followed: readonly string[], projects: readonly ManagerProjectSource[],
  messages: readonly ManagerMessage[], jobGoalByMessage: ReadonlyMap<string, string>, since: string,
): Omit<BriefRunsResponse, 'goalDecisions' | 'goalDecisionCount'> {
  const goalByRun = new Map<string, Goal>();
  const landedItems = new Map<string, { at: string; sha?: string | undefined }>();
  for (const goal of goals) {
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
  const sources = projects.filter((project) => manager.projects === 'all' || manager.projects.includes(project.id) || projectsWithLinks.has(project.id));
  const context = cachedGoalPrContext(new Map(sources.map((source) => [source.id, source.root])));
  const candidates: Candidate[] = [];
  const taskChanges: BriefTaskChange[] = [];
  const landings = new Map<string, BriefTaskChange>();
  const routineSources: Array<{ projectId: string; dataDir: string; runs: RunRecord[] }> = [];
  const routineRunByKey = new Map<string, RunRecord>();
  const cutoff = Date.parse(since);
  const now = Date.now();
  const newer = (at: string) => {
    const time = Date.parse(at);
    return time > cutoff && time <= now;
  };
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
    const connected = manager.projects === 'all' || manager.projects.includes(projectId);
    const runs = project.runs();
    const projectPrs = context.get(projectId);
    const byId = new Map(runs.map((run) => [run.id, run]));
    if (connected) routineSources.push({ projectId, dataDir: project.dataDir ?? join(project.root, '.ai/cezar'), runs });
    for (const run of runs) {
      const key = keyOf(projectId, run.id);
      const filed = relevant.has(key);
      if (connected) routineRunByKey.set(key, run);
      if ((!connected && !filed) || run.archived) continue;
      const at = lastActivityAt(run);
      const automated = !run.deferredBinding && (run.automation || run.automationTrigger || run.automationTracker);
      if (!run.dispatch?.parentRunId && !automated) candidates.push({ projectId, run, at });

      const owner = run.startedByManager?.id;
      if (!filed && owner && owner !== manager.id) continue;
      const goal = goalByRun.get(key);
      const task = {
        kind: 'task' as const, projectId, runId: run.id, title: (run.titleSummary ?? run.title).slice(0, 512),
        ...(goal ? { goalId: goal.id, goalTitle: goal.title } : {}),
      };
      const merged = ownedGoalPrs(run, projectPrs, byId).filter((pr) =>
        pr.status === 'merged' && pr.endedAt && Date.parse(pr.endedAt) >= Date.parse(run.createdAt));
      const evidence = run.landing?.status === 'landed' ? run.landing : landedItems.get(key);
      const local = evidence && Date.parse(evidence.at) >= Date.parse(run.createdAt) ? evidence : undefined;
      if ((merged.length || local) && canFixChecklistItem(run)) {
        for (const pr of merged) {
          const prUrl = pullRequestUrl(pr.url);
          addLanding(prUrl ?? `pr:${projectId}/${pr.number}`, {
            ...task, at: pr.endedAt!, taskState: 'landed', prNumber: pr.number,
            ...(pr.title ? { title: pr.title.slice(0, 512) } : {}),
            ...(prUrl ? { prUrl } : {}),
          });
        }
        if (!merged.length && local) {
          addLanding(local.sha ? `commit:${projectId}/${local.sha}` : key, { ...task, taskState: 'landed', at: local.at });
        }
        // A later refresh of an old landing should not turn it into a new "task finished" row.
        continue;
      }

      if ((!filed && owner !== manager.id) || !newer(at)) continue;
      const state = goalRunTaskState(run, goalTaskPr(run, projectPrs));
      if (state === 'done' || state === 'waiting_on_you' || state === 'failed' || state === 'in_progress') {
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
    manager, goals, messages, projects: routineSources,
    onRuns: (routine, runs, reportManagerId) => {
      if (routine.enabled) enabledRoutineCount += 1;
      const latest = runs.reduce<RoutineRun | undefined>((latest, run) =>
        !latest || compareIsoDesc(run.at, latest.at) < 0 ? run : latest, undefined);
      if (routine.enabled && !routine.pausedWithGoal && latest?.outcome === 'failed') {
        const canRerun = !manager.inactive && !manager.closed && !runs.some(({ outcome }) => outcome === 'running' || outcome === 'queued') && (
          routine.source.kind === 'manager-job' || managerAccessOf(manager, routine.source.projectId) === 'write'
        );
        failedRoutines.push({ ...routineChange(routine, latest, 'failed', latest.at), outcome: 'failed', source: routine.source, canRerun });
      }
      if (reportManagerId && reportManagerId !== manager.id && !routine.goalId) return;
      for (const run of runs) {
        if (run.outcome !== 'done' && run.outcome !== 'failed' && run.outcome !== 'cancelled') continue;
        const { projectId, runId } = run.destination;
        const key = projectId && runId ? keyOf(projectId, runId) : undefined;
        const task = key ? routineRunByKey.get(key) : undefined;
        // A launch receipt by itself does not attest that its task finished.
        if (run.outcome === 'done' && routine.source.kind === 'automation' && !task) continue;
        const origin = task?.automation ?? task?.automationTracker ?? task?.automationTrigger;
        if (origin && routine.source.kind === 'automation' && origin.automationId !== routine.source.automationId) continue;
        const owner = task?.startedByManager?.id;
        if (key && owner && owner !== manager.id && !routine.goalId && !relevant.has(key)) continue;
        if (key) routineTasks.add(key);
        const at = task?.finishedAt && compareIsoDesc(task.finishedAt, run.at) < 0 ? task.finishedAt : run.at;
        const job = routine.source.kind === 'manager-job';
        const identity = job ? `job-message:${run.id}` : key ?? `${routine.id}/${run.id}`;
        const previous = routineChanges.get(identity);
        if (previous && compareIsoDesc(at, previous.at) >= 0) continue;
        const change = routineChange(routine, run, run.outcome, at);
        const goalId = (job ? jobGoalByMessage.get(run.id) : routine.goalId) ?? null;
        const goalTitle = goalId ? goalTitles.get(goalId) : undefined;
        const owningGoal = key ? goalByRun.get(key) : undefined;
        const { goalId: _goalId, ...destination } = change.destination;
        const targetGoalId = job ? goalId : owningGoal?.id;
        change.destination = {
          ...destination,
          ...(targetGoalId ? { goalId: targetGoalId } : {}),
          ...(job ? { label: `Posted in ${goalTitle ? `“${goalTitle}”` : manager.name}`.slice(0, 256) } : {}),
        };
        if (change.destination.kind === 'task' && !task) {
          change.destination = { kind: 'none', label: 'No task available' };
        }
        routineChanges.set(identity, {
          ...change,
          goalId,
          ...(goalTitle ? { goalTitle } : {}),
        });
      }
    },
  });
  const activity: BriefChange[] = [
    ...taskChanges.filter((change) => !routineTasks.has(keyOf(change.projectId, change.runId))),
    ...[...landings.values()].filter((change) => newer(change.at)),
    ...[...routineChanges.values()].filter((change) => newer(change.at)),
  ].sort((a, b) => compareIsoDesc(a.at, b.at));
  const changeCounts = { landed: 0, routine: 0, done: 0, waiting_on_you: 0, failed: 0, in_progress: 0 };
  for (const change of activity) changeCounts[change.kind === 'routine' ? 'routine' : change.taskState] += 1;
  return {
    candidates: candidates.sort(newestFirst).slice(0, BRIEF_RUN_LIMIT).map(({ projectId, run }) => {
      const prNumber = goalTaskPr(run, context.get(projectId))?.number;
      return {
        projectId, id: run.id, title: run.title.slice(0, 512), createdAt: run.createdAt,
        taskState: deriveTaskState(run),
        ...(prNumber !== undefined ? { prNumber } : {}),
      };
    }),
    changes: activity.slice(0, BRIEF_CHANGE_LIMIT),
    changeCounts,
    enabledRoutineCount,
    failedRoutines: failedRoutines.sort((a, b) => compareIsoDesc(a.at, b.at)).slice(0, BRIEF_FAILED_ROUTINE_LIMIT),
    failedRoutineCount: failedRoutines.length,
  };
}

function routineChange(routine: Routine, run: RoutineRun, outcome: BriefRoutineChange['outcome'], at: string): BriefRoutineChange {
  const { refs: _refs, ...destination } = run.destination;
  return {
    kind: 'routine', routineId: routine.id, runId: run.id, goalId: routine.goalId, name: routine.name, outcome, at,
    summary: run.summary.slice(0, 512), destination: { ...destination, label: destination.label.slice(0, 256) },
  };
}

function briefJobMessage(message: ManagerMessage): boolean {
  if (message.kind !== 'assistant' || message.turn !== 'job' || message.automationReport || message.resumeAt) return false;
  // Additional questions from one job turn have their own message IDs, but no job outcome.
  return !message.ask || Boolean(message.text.trim() || message.error || message.stopped || message.jobStartedTasks?.length);
}

function briefGoalDecisions(manager: Manager, goal: Goal, messages: ManagerMessage[]): BriefGoalDecision[] {
  if (manager.inactive || goal.status === 'done') return [];
  const mergeStyle = effectiveMergeProposals(manager, goal);
  return openGoalDecisions(messages, mergeStyle).flatMap((message) => {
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
      const { id } = c.req.valid('param');
      const manager = deps.manager(id);
      if (!manager) return c.json({ error: 'manager not found' }, 404);
      const projects = (await deps.projects()).filter((project) => project.available);
      const goals = deps.goals(id);
      const messages = manager.jobs.length ? deps.messages(id).filter(briefJobMessage) : [];
      const jobGoalByMessage = new Map<string, string>();
      const decisions: BriefGoalDecision[] = [];
      for (const goal of goals) {
        const hasJob = goal.routineRefs.some((ref) => ref.kind === 'manager-job');
        if (!hasJob && (manager.inactive || goal.status === 'done')) continue;
        const thread = deps.goalMessages(id, goal.id);
        decisions.push(...briefGoalDecisions(manager, goal, thread));
        if (hasJob) {
          for (const message of thread.filter(briefJobMessage)) {
            messages.push(message);
            jobGoalByMessage.set(message.id, goal.id);
          }
        }
      }
      const runs = briefRuns(manager, goals, deps.followed(id), projects, messages, jobGoalByMessage, c.req.valid('query').since);
      const tidy = deps.tidy();
      const body: BriefRunsResponse = {
        ...runs,
        goalDecisions: decisions.sort((a, b) => compareIsoDesc(a.at, b.at)).slice(0, BRIEF_GOAL_DECISION_LIMIT),
        goalDecisionCount: decisions.length,
        ...(tidy ? { tidy } : {}),
      };
      return c.json(body);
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
