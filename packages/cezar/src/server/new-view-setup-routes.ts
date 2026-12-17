import { promisify } from 'node:util';
import { Hono, type Context, type Next } from 'hono';
import { streamSSE } from 'hono/streaming';
import { dirname } from 'node:path';
import {
  applySetupInputSchema,
  applySortInputSchema,
  proposeSortInputSchema,
  saveSortInputSchema,
  setupBranchesParamSchema,
  setupFreshQuerySchema,
  type ApplySortResponse,
  type DropSortResponse,
  type Manager,
  type MigrationProposal,
  type SetupBranchesResponse,
  type SortJob,
  type SortStateResponse,
  type SetupPlanResponse,
  type SetupResultResponse,
} from '@open-mercato/cezar-contract';
import { execFile } from '../core/process-launch.ts';
import type { GoalsStore } from '../managers/goals-store.ts';
import {
  SORT_PARALLEL,
  applyProposal,
  applySortProgressEvent,
  askForGoals,
  collectItems,
  dropProposal,
  dropSortJob,
  initialSortJob,
  isFinishedGoal,
  proposalByProject,
  proposalFromAnswer,
  readProposal,
  readSortJob,
  saveEdits,
  writeProposal,
  writeSortJob,
  type AskModel,
} from '../managers/migration-sort.ts';
import { createSortSession, sortAvailability, type SortModelDeps } from '../managers/migration-sort-model.ts';
import { applySetup, planSetup, markSetupFresh, readSetupRecord, recordSortApplied, undoSetup, type SetupProject } from '../managers/new-view-setup.ts';
import { attachWorkspaceRoutinesToGoals } from '../managers/routine-goal-attach.ts';
import type { ManagerStore } from '../managers/store.ts';
import { readMemory } from '../managers/memory.ts';
import { resumePausedRoutines, type RoutineToggleDeps } from './goals-routes.ts';
import { jsonZodValidator, paramZodValidator, queryZodValidator } from './validators.ts';

const run = promisify(execFile);

/** HEAD and the local branches of one repo; never throws (an unreadable repo answers no branches). */
async function branchesOf(root: string): Promise<SetupBranchesResponse> {
  const git = async (args: string[]) => (await run('git', args, { cwd: root, timeout: 5_000 })).stdout.trim();
  const head = await git(['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '');
  const list = await git(['for-each-ref', '--format=%(refname:short)', '--sort=-committerdate', '--count=50', 'refs/heads']).catch(() => '');
  const branches = list.split('\n').filter(Boolean);
  const ordered = head ? [head, ...branches.filter((b) => b !== head)] : branches;
  return { ...(head ? { head } : {}), branches: ordered };
}

export interface NewViewSetupDeps extends Pick<RoutineToggleDeps, 'setAutomationEnabled' | 'onManagerJobsChanged'>, Pick<SortModelDeps, 'accountHolds' | 'accountLoad'> {
  requireManagers: (c: Context, next: Next) => Promise<Response | void>;
  managerStore: ManagerStore;
  goalsStore: GoalsStore;
  /** Every available registered project with its runs (read-only). */
  projects: () => Promise<SetupProject[]>;
  /** One available project's repository root, without reading any runs. */
  projectRoot: (projectId: string) => Promise<string | undefined>;
  now?: () => Date;
  /** OS notification when a background sort finishes or fails (local cockpit only). */
  notifySystem?: (title: string, body: string) => void;
  /** Tests: the migration sort's model call (default: main model on Main/Backup account chain). */
  askModel?: AskModel;
}

/** A home that cannot be written (read-only, full) answers 409 instead of a bare 500. */
function unwritable(c: Context, error: unknown) {
  const reason = error instanceof Error ? error.message : String(error);
  return c.json({ error: `could not save the setup state: ${reason}` }, 409);
}

/** The new view's first-visit review and its reversible setup step (spec 2026-11-26-manager-workspace, F7). */
export function newViewSetupRoutes(deps: NewViewSetupDeps) {
  const now = () => (deps.now ? deps.now() : new Date());
  const plan = async (): Promise<SetupPlanResponse> =>
    planSetup({
      managers: deps.managerStore.list(),
      projects: await deps.projects(),
      goalsStore: deps.goalsStore,
      messages: (id) => deps.managerStore.messages(id),
      memoryCount: (id) => readMemory(deps.managerStore.dir(id))?.entries.length ?? 0,
      now: now(),
    });
  const sortSource = async () => {
    const projects = await deps.projects();
    const managers = deps.managerStore.list();
    // Any registered repo's config names the runner and namer model when no workspace does.
    const configRoot = projects[0] ? dirname(dirname(projects[0].dataDir)) : undefined;
    return { projects, managers, configRoot, source: { managers, projects, goalsStore: deps.goalsStore, messages: (id: string) => deps.managerStore.messages(id), now: now() } };
  };
  const sortDeps = (): SortModelDeps => ({
    ...(deps.accountHolds ? { accountHolds: deps.accountHolds } : {}),
    ...(deps.accountLoad ? { accountLoad: deps.accountLoad } : {}),
    managerState: (id) => (typeof deps.managerStore.state === 'function' ? deps.managerStore.state(id) : undefined),
    now: () => now().getTime(),
  });
  let sorting = false;
  // One apply at a time: a double submit or a retry must not create every goal twice.
  let applying = false;
  let liveJob: SortJob | null = null;
  const listeners = new Set<(job: SortJob) => void>();

  const currentJob = (): SortJob | undefined => {
    if (liveJob) return liveJob;
    const saved = readSortJob();
    if (saved) {
      // A previous server process stopped mid-sort: never stay stuck in `running`.
      if (saved.status === 'running') {
        const recovered: SortJob = {
          ...saved,
          status: 'failed',
          failure: saved.failure ?? { reason: 'The server restarted while sorting. Try again.' },
        };
        try { writeSortJob(recovered); } catch { /* read-only home */ }
        return recovered;
      }
      return saved;
    }
    const proposal = readProposal();
    if (!proposal) return undefined;
    if (proposal.source === 'project' && proposal.fallback === 'failed') {
      return {
        status: 'failed',
        finishedAt: proposal.updatedAt,
        readUpto: proposal.items.length,
        readTotal: proposal.items.length,
        parallel: SORT_PARALLEL,
        goals: [],
        recentTitles: [],
        notes: [],
        ...(proposal.failure ? { failure: proposal.failure } : {}),
      };
    }
    return {
      status: 'ready',
      finishedAt: proposal.updatedAt,
      ...(proposal.accountId ? { accountId: proposal.accountId } : {}),
      ...(proposal.accountLabel ? { accountLabel: proposal.accountLabel } : {}),
      ...(proposal.model ? { model: proposal.model } : {}),
      readUpto: proposal.items.length,
      readTotal: proposal.items.length,
      parallel: SORT_PARALLEL,
      goals: proposal.goals.map((g) => ({ id: g.id, title: g.title, itemCount: g.itemIds.length })),
      recentTitles: [],
      notes: [],
    };
  };

  const publishJob = (next: SortJob, persist = false) => {
    liveJob = next;
    if (persist) {
      try { writeSortJob(next); } catch { /* best-effort persistence */ }
    }
    for (const fn of listeners) fn(next);
  };

  const executeSort = async (input: { mode: 'ai' | 'project'; accountId?: string }): Promise<MigrationProposal> => {
    const { managers, configRoot, source } = await sortSource();
    const { items, earlier } = collectItems(source);
    const startedMs = now().getTime();
    const at = new Date(startedMs).toISOString();
    const sd = sortDeps();
    const ai = await sortAvailability(managers, configRoot, sd);
    const picked = (input.accountId ? ai.accounts.find((a) => a.id === input.accountId) : undefined)
      ?? (ai.selectedAccountId ? ai.accounts.find((a) => a.id === ai.selectedAccountId) : undefined);

    let job = initialSortJob(
      items.length,
      Math.max(1, Math.min(SORT_PARALLEL, Math.ceil(Math.max(1, items.length) / 100))),
      picked ? { id: picked.id, label: picked.label, ...(picked.model ? { model: picked.model } : {}) } : undefined,
      at,
    );
    publishJob(job, true);

    let proposal: MigrationProposal;
    if (input.mode === 'project') {
      proposal = proposalByProject(items, earlier, ai.available ? 'manual' : (ai.reason ?? 'no-agent'), at);
    } else {
      const canRun = ai.available || Boolean(input.accountId);
      const session = canRun && !deps.askModel
        ? await createSortSession(managers, configRoot, { ...sd, ...(input.accountId ? { accountId: input.accountId } : {}) })
        : undefined;
      let parseFailure: string | undefined;
      const answer = canRun
        ? await askForGoals(items, source, deps.askModel ?? session!.ask, {
            onError: (reason) => { parseFailure = reason; },
            onProgress: (event) => {
              const usedNow = session?.usedAccount();
              job = applySortProgressEvent(
                usedNow ? { ...job, accountId: usedNow.id, accountLabel: usedNow.label, ...(usedNow.model ? { model: usedNow.model } : {}) } : job,
                event,
              );
              publishJob(job, event.type === 'batch' || event.type === 'merge');
            },
          })
        : null;
      const fromAi = answer ? proposalFromAnswer(answer, items, earlier, at) : null;
      if (fromAi) {
        const used = session?.usedAccount();
        const costUsd = session?.costUsd();
        const durationMs = Math.max(0, Date.now() - startedMs);
        // Report finished goals that will be filed as Done at Switch.
        const itemMap = new Map(fromAi.items.map((item) => [item.id, item]));
        for (const g of fromAi.goals) {
          if (isFinishedGoal(g, itemMap)) {
            job = applySortProgressEvent(job, { type: 'achieved', title: g.title, itemCount: g.itemIds.length });
          }
        }
        proposal = {
          ...fromAi,
          ...(used ? { accountId: used.id, accountLabel: used.label, ...(used.model ? { model: used.model } : {}) } : {}),
          ...(costUsd !== undefined && costUsd > 0 ? { costUsd } : {}),
          durationMs,
        };
      } else {
        const used = session?.usedAccount();
        const fallback = !canRun ? (ai.reason ?? 'no-agent') : !answer ? 'failed' : 'below-threshold';
        const failure = session?.failure() ?? (parseFailure
          ? { ...(used ? { accountId: used.id, accountLabel: used.label } : {}), reason: parseFailure }
          : fallback === 'failed'
            ? { ...(used ? { accountId: used.id, accountLabel: used.label } : {}), reason: 'The sort stopped before the model returned an answer.' }
            : undefined);
        proposal = {
          ...proposalByProject(items, earlier, fallback, at),
          ...(failure ? { failure } : {}),
        };
      }
    }
    writeProposal(proposal);
    const finishedAt = now().toISOString();
    if (proposal.source === 'project' && proposal.fallback === 'failed') {
      publishJob({
        ...job,
        status: 'failed',
        finishedAt,
        ...(proposal.failure ? { failure: proposal.failure } : {}),
      }, true);
      const who = proposal.failure?.accountLabel ? `${proposal.failure.accountLabel}: ` : '';
      const why = proposal.failure?.reason ?? 'The sort stopped before finishing.';
      deps.notifySystem?.('Preparing your new view stopped', `${who}${why}`);
    } else {
      const goalCount = proposal.goals.filter((g) => g.itemIds.length > 0).length;
      publishJob({
        ...job,
        status: 'ready',
        finishedAt,
        readUpto: proposal.items.length,
        readTotal: proposal.items.length,
        goals: proposal.goals.map((g) => ({ id: g.id, title: g.title, itemCount: g.itemIds.length })),
        recentTitles: [],
      }, true);
      deps.notifySystem?.(
        'Your new view is ready',
        `${goalCount} ${goalCount === 1 ? 'goal' : 'goals'} ready. Switch in cezar whenever you’re ready.`,
      );
    }
    return proposal;
  };

  return new Hono()
    .use('/workspace/new-view/setup', deps.requireManagers)
    .use('/workspace/new-view/setup/*', deps.requireManagers)
    .use('/workspace/new-view/sort', deps.requireManagers)
    .use('/workspace/new-view/sort/*', deps.requireManagers)
    .get('/workspace/new-view/setup', async (c) => c.json(await plan()))
    // Migration sort (AI-SORTING.md § 1): the stored review, live job progress, or what a new one would read.
    .get('/workspace/new-view/sort', async (c) => {
      const { managers, configRoot, source } = await sortSource();
      const { items, earlier } = collectItems(source);
      const job = currentJob();
      const body: SortStateResponse = {
        proposal: readProposal(),
        ...(job ? { job } : {}),
        count: items.length,
        earlier,
        managers: managers.length,
        ai: await sortAvailability(managers, configRoot, sortDeps()),
      };
      return c.json(body);
    })
    // Live SSE progress for the background migration sort (batches, emerging goals, merges).
    .get('/workspace/new-view/sort/events', (c) =>
      streamSSE(c, async (stream) => {
        const send = async (job: SortJob) => {
          await stream.writeSSE({ event: 'job', data: JSON.stringify(job) });
        };
        const initial = currentJob();
        if (initial) await send(initial);
        const onJob = (job: SortJob) => {
          void send(job);
        };
        listeners.add(onJob);
        let open = true;
        stream.onAbort(() => {
          open = false;
          listeners.delete(onJob);
        });
        while (open) {
          await stream.sleep(15_000);
          if (!open) break;
          await stream.writeSSE({ event: 'ping', data: '' });
        }
        listeners.delete(onJob);
      }),
    )
    // Start the migration sort in the background; returns the running job immediately.
    .post('/workspace/new-view/sort/start', jsonZodValidator(proposeSortInputSchema), async (c) => {
      if (sorting) {
        const running = currentJob();
        if (running) return c.json(running);
        return c.json({ error: 'a sort is already running' }, 409);
      }
      // Claimed before the first await: two clicks or two tabs must not both start a sort.
      sorting = true;
      const input = c.req.valid('json');
      let managers: Awaited<ReturnType<typeof sortSource>>['managers'];
      let items: ReturnType<typeof collectItems>['items'];
      let ai: Awaited<ReturnType<typeof sortAvailability>>;
      try {
        const loaded = await sortSource();
        managers = loaded.managers;
        items = collectItems(loaded.source).items;
        ai = await sortAvailability(managers, loaded.configRoot, sortDeps());
      } catch (error) {
        sorting = false;
        throw error;
      }
      const picked = (input.accountId ? ai.accounts.find((a) => a.id === input.accountId) : undefined)
        ?? (ai.selectedAccountId ? ai.accounts.find((a) => a.id === ai.selectedAccountId) : undefined);
      const job = initialSortJob(
        items.length,
        Math.max(1, Math.min(SORT_PARALLEL, Math.ceil(Math.max(1, items.length) / 100))),
        picked ? { id: picked.id, label: picked.label, ...(picked.model ? { model: picked.model } : {}) } : undefined,
        now().toISOString(),
      );
      try {
        publishJob(job, true);
      } catch (error) {
        sorting = false;
        throw error;
      }
      void executeSort(input)
        .catch((err) => {
          const reason = err instanceof Error ? err.message : String(err);
          publishJob({
            ...job,
            status: 'failed',
            finishedAt: now().toISOString(),
            failure: { ...(picked ? { accountId: picked.id, accountLabel: picked.label } : {}), reason },
          }, true);
          const who = picked ? `${picked.label}: ` : '';
          deps.notifySystem?.('Preparing your new view stopped', `${who}${reason}`);
        })
        .finally(() => {
          sorting = false;
        });
      return c.json(job);
    })
    .post('/workspace/new-view/sort/propose', jsonZodValidator(proposeSortInputSchema), async (c) => {
      if (sorting) return c.json({ error: 'a sort is already running' }, 409);
      sorting = true;
      try {
        const proposal = await executeSort(c.req.valid('json'));
        return c.json(proposal);
      } catch (error) {
        return unwritable(c, error);
      } finally {
        sorting = false;
      }
    })
    .put('/workspace/new-view/sort', jsonZodValidator(saveSortInputSchema), (c) => {
      if (sorting || applying) return c.json({ error: 'the sort is busy' }, 409);
      const current = readProposal();
      if (!current) return c.json({ error: 'no sort to change' }, 404);
      const next = saveEdits(current, c.req.valid('json'), now().toISOString());
      if ('error' in next) return c.json({ error: next.error }, 400);
      try {
        writeProposal(next);
      } catch (error) {
        return unwritable(c, error);
      }
      return c.json(next);
    })
    .delete('/workspace/new-view/sort', (c) => {
      if (sorting || applying) return c.json({ error: 'the sort is busy' }, 409);
      try {
        dropProposal();
        dropSortJob();
        liveJob = null;
      } catch (error) {
        return unwritable(c, error);
      }
      const body: DropSortResponse = { ok: true };
      return c.json(body);
    })
    .post('/workspace/new-view/sort/apply', jsonZodValidator(applySortInputSchema), async (c) => {
      if (sorting || applying) return c.json({ error: 'the sort is busy' }, 409);
      const proposal = readProposal();
      if (!proposal) return c.json({ error: 'no sort to apply' }, 404);
      const { newWorkspaceId } = c.req.valid('json');
      applying = true;
      try {
        // Read at apply time: pick up tasks made while sorting and older finished tasks.
        const { managers, projects, source } = await sortSource();
        const { items: freshItems, earlierRuns } = collectItems(source);
        // Without a workspace, neither the goals nor Earlier work would have a home: nothing may be left out.
        const homeless = proposal.items.some((item) => item.managerId === null)
          || freshItems.some((item) => item.managerId === null)
          || earlierRuns.some((run) => run.managerId === null);
        if (homeless && !newWorkspaceId) return c.json({ error: 'these goals need a workspace first' }, 409);

        // Latest run/message activity per workspace for stale-workspace closing (#uc=prep-tidy).
        const workspaceLastActivity = new Map<string, string>();
        const bump = (id: string, iso: string | undefined) => {
          if (!iso) return;
          const prev = workspaceLastActivity.get(id);
          if (!prev || iso > prev) workspaceLastActivity.set(id, iso);
        };
        for (const m of managers) {
          for (const msg of deps.managerStore.messages(m.id)) bump(m.id, msg.at);
          for (const project of projects) {
            if (m.projects !== 'all' && !m.projects.includes(project.projectId)) continue;
            for (const run of project.runs) {
              if (!run.archived) bump(m.id, run.finishedAt ?? run.createdAt);
            }
          }
        }

        const closedIds: string[] = [];
        const result = applyProposal(proposal, {
          earlierRuns,
          freshItems,
          goalsStore: deps.goalsStore,
          managerExists: (id) => deps.managerStore.get(id) !== undefined,
          ...(typeof deps.managerStore.update === 'function'
            ? {
                closeWorkspace: (managerId, closed) => {
                  closedIds.push(managerId);
                  deps.managerStore.update(managerId, (current) => ({ ...current, closed, updatedAt: now().toISOString() }));
                },
              }
            : {}),
          workspaceLastActivity,
          ...(newWorkspaceId ? { newWorkspaceId } : {}),
          now: now(),
        });
        const appliedAt = now().toISOString();
        for (const m of deps.managerStore.list()) {
          if (typeof deps.managerStore.nextSeq === 'function' && typeof deps.managerStore.persistMessage === 'function') {
            attachWorkspaceRoutinesToGoals(deps.managerStore, deps.goalsStore, m.id, appliedAt);
          }
        }
        recordSortApplied(result.created, now(), { filedGoals: result.filedGoals, closedWorkspaces: result.closedWorkspaces }, closedIds);
        dropProposal();
        dropSortJob();
        liveJob = null;
        const body: ApplySortResponse = {
          created: result.created,
          skipped: result.skipped,
          ...(result.filedGoals > 0 ? { filedGoals: result.filedGoals } : {}),
          ...(result.closedWorkspaces > 0 ? { closedWorkspaces: result.closedWorkspaces } : {}),
          ...(result.placedAfter > 0 ? { placedAfter: result.placedAfter } : {}),
        };
        return c.json(body);
      } catch (error) {
        return unwritable(c, error);
      } finally {
        applying = false;
      }
    })
    .post('/workspace/new-view/setup/apply', jsonZodValidator(applySetupInputSchema), (c) => {
      try {
        const body: SetupResultResponse = applySetup(c.req.valid('json'), {
          goalsStore: deps.goalsStore,
          managerExists: (id) => deps.managerStore.get(id) !== undefined,
          now: now(),
        });
        const appliedAt = now().toISOString();
        for (const m of deps.managerStore.list()) {
          if (typeof deps.managerStore.nextSeq === 'function' && typeof deps.managerStore.persistMessage === 'function') {
            attachWorkspaceRoutinesToGoals(deps.managerStore, deps.goalsStore, m.id, appliedAt);
          }
        }
        return c.json(body);
      } catch (error) {
        return unwritable(c, error);
      }
    })
    .get('/workspace/new-view/setup/branches/:projectId', paramZodValidator(setupBranchesParamSchema), async (c) => {
      const root = await deps.projectRoot(c.req.valid('param').projectId);
      if (!root) return c.json({ error: 'project not found' }, 404);
      return c.json(await branchesOf(root));
    })
    .post('/workspace/new-view/setup/fresh', queryZodValidator(setupFreshQuerySchema), (c) => {
      const { managerId } = c.req.valid('query');
      try {
        const managers = deps.managerStore.list();
        if (managerId !== undefined && (managers.length !== 1 || managers[0]?.id !== managerId)) {
          return c.json({ error: 'only the first workspace can complete first-run setup' }, 409);
        }
        if (sorting || applying || readProposal() || readSetupRecord().status === 'applied') {
          return c.json({ error: 'a setup review already exists' }, 409);
        }
        const body: SetupResultResponse = markSetupFresh(now());
        return c.json(body);
      } catch (error) {
        return unwritable(c, error);
      }
    })
    .post('/workspace/new-view/setup/undo', async (c) => {
      let result: Omit<SetupResultResponse, 'status'>;
      try {
        result = await undoSetup({
          goalsStore: deps.goalsStore,
          manager: (id) => deps.managerStore.get(id),
          resumeRoutines: (manager: Manager, goal) => resumePausedRoutines(deps, manager, goal, now().toISOString()),
          ...(typeof deps.managerStore.update === 'function'
            ? {
                reopenWorkspace: (id: string) => {
                  deps.managerStore.update(id, (current) => {
                    const { closed: _closed, ...open } = current;
                    return { ...open, updatedAt: now().toISOString() };
                  });
                },
              }
            : {}),
        });
      } catch (error) {
        return unwritable(c, error);
      }
      // The status the review shows next: new, pending or nothing, as a fresh plan computes it.
      const body: SetupResultResponse = { status: (await plan()).status, ...result };
      return c.json(body);
    });
}
