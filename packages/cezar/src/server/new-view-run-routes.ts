import { join } from 'node:path';
import { Hono, type Context, type Next } from 'hono';
import {
  BRIEF_CHANGE_LIMIT,
  BRIEF_RUN_LIMIT,
  NOW_SIGN_IN_LIMIT,
  NOW_FAILED_ROUTINE_LIMIT,
  deriveTaskState,
  PR_RUN_LIMIT,
  briefRunsQuerySchema,
  managerIdParamSchema,
  runReferenceQuerySchema,
  type BriefChange,
  type BriefRunsResponse,
  type Goal,
  type Manager,
  type NowRunsResponse,
  type ManagerMessage,
  type RunIndexEntry,
  type RunReferenceResponse,
} from '@open-mercato/cezar-contract';

import { cachedGoalPrContext, goalRunTaskState, goalTaskPr } from '../managers/goal-prs.ts';
import { buildWorkspaceRoutines, goalRunRefs } from '../managers/routines.ts';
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

function briefRuns(manager: Manager, goals: readonly Goal[], followed: readonly string[], projects: readonly ManagerProjectSource[], since: string): BriefRunsResponse {
  const relevant = new Set(followed);
  const refsByProject = new Map<string, Array<{ goal: Goal; runId: string }>>();
  for (const goal of goals) {
    for (const ref of goalRunRefs(goal)) {
      relevant.add(keyOf(ref.projectId, ref.runId));
      if (goal.status === 'done') continue;
      const list = refsByProject.get(ref.projectId) ?? [];
      list.push({ goal, runId: ref.runId });
      refsByProject.set(ref.projectId, list);
    }
  }
  const projectsWithLinks = new Set([...relevant].map((key) => key.split('/', 1)[0]));
  const context = cachedGoalPrContext(new Map(projects.map((project) => [project.id, project.root])));
  const candidates: Candidate[] = [];
  const changes = new Map<string, BriefChange>();
  const changeCounts = { done: 0, waiting_on_you: 0, failed: 0, in_progress: 0 };
  for (const project of projects) {
    const connected = manager.projects === 'all' || manager.projects.includes(project.id);
    if (!connected && !projectsWithLinks.has(project.id)) continue;
    const runs = project.runs();
    for (const run of runs) {
      if (!connected && !relevant.has(keyOf(project.id, run.id))) continue;
      const automated = !run.deferredBinding && (run.automation || run.automationTrigger || run.automationTracker);
      if (run.archived || run.dispatch?.parentRunId || automated) continue;
      candidates.push({ projectId: project.id, run, at: lastActivityAt(run) });
    }
    const refs = refsByProject.get(project.id);
    if (!refs?.length) continue;
    const byId = new Map(runs.map((run) => [run.id, run]));
    for (const { goal, runId } of refs) {
      const run = byId.get(runId);
      if (!run) continue;
      const at = run.finishedAt ?? lastActivityAt(run);
      if (compareIsoDesc(at, since) >= 0) continue;
      const taskState = goalRunTaskState(run, goalTaskPr(run, context.get(project.id)));
      if (taskState !== 'done' && taskState !== 'waiting_on_you' && taskState !== 'failed' && taskState !== 'in_progress') continue;
      const key = keyOf(project.id, run.id);
      if (!changes.has(key)) {
        changeCounts[taskState] += 1;
        changes.set(key, { projectId: project.id, runId, goalId: goal.id, goalTitle: goal.title, title: (run.titleSummary ?? run.title).slice(0, 512), at, taskState });
      }
    }
  }
  return {
    candidates: candidates.sort(newestFirst).slice(0, BRIEF_RUN_LIMIT).map(({ projectId, run }) => {
      const prNumber = goalTaskPr(run, context.get(projectId))?.number;
      return {
        projectId, id: run.id, title: run.title.slice(0, 512), createdAt: run.createdAt,
        taskState: deriveTaskState(run),
        ...(prNumber !== undefined ? { prNumber } : {}),
      };
    }),
    changes: [...changes.values()].sort((a, b) => compareIsoDesc(a.at, b.at)).slice(0, BRIEF_CHANGE_LIMIT),
    changeCounts,
  };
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
      const runs = briefRuns(manager, deps.goals(id), deps.followed(id), projects, c.req.valid('query').since);
      const tidy = deps.tidy();
      const body: BriefRunsResponse = { ...runs, ...(tidy ? { tidy } : {}) };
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
