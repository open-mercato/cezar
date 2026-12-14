import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunsIndexResponse } from '@open-mercato/cezar-contract';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { clearProjectProbeCache, listProjects, registerProject } from '../workspace/projects.ts';
import { ProjectContexts } from './project-context.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp, type ServerDeps } from './server.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { __clearChecksCacheForTests, __clearRefStatusCacheForTests, __seedChecksCacheForTests, __seedRefStatusCacheForTests } from './forge/github.ts';
import { GoalsStore } from '../managers/goals-store.ts';
import { ManagerStore } from '../managers/store.ts';
import type { Manager } from '@open-mercato/cezar-contract';

/**
 * `GET /api/v1/workspace/runs-index` — the ⌘K palette's cross-project task finder.
 *
 * The behaviours worth pinning are the ones a future change could quietly break: that a project
 * this process has never opened still contributes rows (read off disk), that reading them does
 * NOT build a context — which would prune worktrees and resume agents — and that the wire shape
 * stays slim, because the whole reason this route exists instead of N `/runs` calls is that
 * `RunRecord` carries `steps[]`.
 */

/** A stored record, written straight to a cold project's `runs.json`. */
function storedRun(over: Record<string, unknown> & { id: string; title: string }) {
  return {
    workflow: 'build',
    task: 'do the thing',
    status: 'done',
    createdAt: '2026-07-14T10:00:00Z',
    tokensUsed: 0,
    archived: false,
    steps: [{ id: 's1', name: 'work', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0 }],
    ...over,
  };
}

describe('workspace runs index API', () => {
  const savedHome = process.env.CEZ_HOME;
  const savedDryRun = process.env.CEZ_DRY_RUN;
  let home: string;
  let repoRoot: string;
  let otherRoot: string;
  let store: RunStore;

  beforeEach(() => {
    home = mkdtempSync(join(realpathSync(tmpdir()), 'cez-runs-index-home-'));
    repoRoot = mkdtempSync(join(realpathSync(tmpdir()), 'cez-runs-index-boot-'));
    otherRoot = mkdtempSync(join(realpathSync(tmpdir()), 'cez-runs-index-other-'));
    process.env.CEZ_HOME = home;
    process.env.CEZ_DRY_RUN = '1';
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    clearProjectProbeCache();
  });

  afterEach(() => {
    store.flush();
    for (const dir of [home, repoRoot, otherRoot]) rmSync(dir, { recursive: true, force: true });
    if (savedHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = savedHome;
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
  });

  const makeApp = (over: Partial<ServerDeps> = {}) =>
    createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test', ...over });

  const getIndex = async (over: Partial<ServerDeps> = {}): Promise<RunsIndexResponse> => {
    const res = await apiRequest(makeApp(over), '/api/v1/workspace/runs-index');
    expect(res.status).toBe(200);
    return (await res.json()) as RunsIndexResponse;
  };

  /** Give `root` a `runs.json` without ever opening a store on it — a genuinely COLD project. */
  const seedColdProject = (root: string, runs: unknown[]) => {
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    writeFileSync(join(root, '.ai/cezar/runs.json'), JSON.stringify(runs), 'utf8');
  };

  it('answers an empty index for an empty registry — never a 404', async () => {
    const body = await getIndex();
    expect(body).toEqual({ runs: [], perProjectLimit: 200, truncated: [], referenceStatuses: {} });
  });

  it('merges the boot project’s live store with a cold project read off disk, newest first', async () => {
    const boot = await registerProject(repoRoot);
    const other = await registerProject(otherRoot);
    const live = store.createRun({
      title: 'Boot task', workflow: 'build', task: 't', model: 'opus',
      steps: [{ id: 's1', name: 'Work', kind: 'agent' }],
    });
    store.updateRun(live.id, { createdAt: '2026-07-10T10:00:00Z' });
    store.appendEvent(live.id, {
      type: 'session.started', stepId: 's1', sessionId: 'session-1', backend: 'claude', model: 'claude-opus-5',
    });
    seedColdProject(otherRoot, [
      storedRun({ id: 'cold-1', title: 'Cold task', createdAt: '2026-07-15T10:00:00Z' }),
    ]);

    const body = await getIndex();

    expect(body.runs.map((run) => run.id)).toEqual(['cold-1', live.id]);
    expect(body.runs.map((run) => run.projectId)).toEqual([other.id, boot.id]);
    expect(body.runs[1]).toMatchObject({ model: 'opus', actualModel: 'claude-opus-5' });
    expect(body.runs[0]).not.toHaveProperty('actualModel');
    expect(body.truncated).toEqual([]);
  });

  it('never builds a project context — a search must not resume agents', async () => {
    await registerProject(repoRoot);
    const other = await registerProject(otherRoot);
    seedColdProject(otherRoot, [storedRun({ id: 'cold-1', title: 'Cold task' })]);
    const contexts = new ProjectContexts({ listProjects });

    const body = await getIndex({ contexts });

    expect(body.runs.map((run) => run.id)).toEqual(['cold-1']);
    // The row came from disk, and the project is still unopened: no store, no manager, no
    // `recover()`. This is the guarantee the whole read-only reader exists to provide.
    expect(contexts.peek(other.id)).toBeUndefined();
    expect(contexts.ids()).toEqual([]);
    contexts.disposeAll();
  });

  it('sends the slim row — no steps, and optional keys absent rather than null', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      storedRun({
        id: 'cold-1',
        title: 'raw title',
        titleSummary: 'Nice summary',
        titleOrigin: 'auto',
        finishedAt: '2026-07-14T11:00:00Z',
        seenAt: '2026-07-14T12:00:00Z',
      }),
    ]);

    const body = await getIndex();

    const [row] = body.runs;
    expect(row).toEqual({
      projectId: expect.any(String),
      id: 'cold-1',
      title: 'raw title',
      titleSummary: 'Nice summary',
      titleOrigin: 'auto',
      status: 'done',
      taskState: 'done',
      createdAt: '2026-07-14T10:00:00Z',
      finishedAt: '2026-07-14T11:00:00Z',
      // The read receipt and the archive flag ride along so the palette can compute `isUnread`
      // for a project it is not standing in — the same inputs the Tasks badge reads.
      seenAt: '2026-07-14T12:00:00Z',
      archived: false,
      // The global Tasks page's own columns: always-present workflow, plus branch/startedAt
      // when the run has them (this one does not — see the absent-key assertions below).
      workflow: 'build',
      // Always present: the sort key, computed from the steps the slim row leaves behind.
      lastActivityAt: '2026-07-14T11:00:00Z',
    });
    // The fat keys neither consumer has a use for never reach the wire — `workflow` rides along
    // as a plain string, `steps[]` and `workflowDef` (the expensive half) do not.
    expect(row).not.toHaveProperty('steps');
    expect(row).not.toHaveProperty('task');
    expect(row).not.toHaveProperty('workflowDef');
    // An absent optional is absent, not `undefined` — the wire has no such value.
    expect(Object.keys(row!)).not.toContain('activity');
    expect(Object.keys(row!)).not.toContain('branch');
    expect(Object.keys(row!)).not.toContain('startedAt');
    // …including every tracker-reference input and every usage field: an untracked, never-run
    // task carries none of them.
    for (const key of [
      'pullRequestUrl',
      'referencedPullRequestUrl',
      'referencedPrCandidates',
      'prNumber',
      'issueNumber',
      'referencedIssueUrl',
      'referencedIssueCandidates',
      'markerRefs',
      'prRefs',
      'prEnded',
      'costUsd',
      'peakRssBytes',
      'peakProcCount',
      'usage',
    ]) {
      expect(Object.keys(row!), key).not.toContain(key);
    }
  });

  it('carries cost and the persisted usage peaks the cross-project table paints', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      storedRun({
        id: 'measured',
        title: 'Measured',
        costUsd: 0.31,
        peakRssBytes: 943718400,
        peakProcCount: 4,
      }),
    ]);

    const body = await getIndex();
    const row = body.runs.find((entry) => entry.id === 'measured');

    expect(row).toMatchObject({ costUsd: 0.31, peakRssBytes: 943718400, peakProcCount: 4 });
    // The LIVE sample is not persisted, so a cold project's row never carries one.
    expect(Object.keys(row!)).not.toContain('usage');
  });

  it('carries the tracker-reference inputs so a cross-project row can show its PR/issue chip', async () => {
    // Verbatim, not pre-resolved: the rule that picks between them (#407, #526) lives in the
    // cockpit's `taskReference()`, and resolving it a second time here would be a second rule.
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      storedRun({
        id: 'tracked',
        title: 'Ship it',
        branch: 'feat/ship',
        startedAt: '2026-07-14T10:00:05Z',
        pullRequestUrl: 'https://github.com/acme/demo/pull/42',
        prNumber: 42,
        markerRefs: { pr: 42 },
        status: 'waiting',
        waitingSince: '2026-07-14T11:00:00Z',
        prEnded: { number: 42, state: 'merged', at: '2026-07-15T09:00:00Z' },
      }),
    ]);

    const body = await getIndex();
    const row = body.runs.find((entry) => entry.id === 'tracked');

    expect(row).toMatchObject({
      branch: 'feat/ship',
      startedAt: '2026-07-14T10:00:05Z',
      pullRequestUrl: 'https://github.com/acme/demo/pull/42',
      prNumber: 42,
      markerRefs: { pr: 42 },
      // Its own PR merged after the wait began: done, under the one rule (`supersedingPrEnd`).
      prEnded: { number: 42, state: 'merged', at: '2026-07-15T09:00:00Z' },
      taskState: 'done',
    });
    // Still the slim row — the expensive half never rides along.
    expect(row).not.toHaveProperty('steps');
    expect(row).not.toHaveProperty('workflowDef');
  });

  it('carries the issue candidates the client needs to refuse a foreign issue chip (#819)', async () => {
    // The candidates are evidence, never a link: `taskIssueUrl` uses them to prove a bare
    // `issueNumber` (which the auto-namer scrapes from a transcript, so it can name ANOTHER
    // repository) is not this project's, and paints nothing rather than a 404 chip. Drop them
    // from this row and the global Tasks page is the one surface that cannot run the check.
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      storedRun({
        id: 'foreign-number',
        title: 'Fix PR in another repo',
        issueNumber: 4143,
        referencedIssueCandidates: ['https://github.com/open-mercato/open-mercato/issues/4143'],
        markerRefs: { pr: 1977 },
      }),
    ]);

    const body = await getIndex();
    const row = body.runs.find((entry) => entry.id === 'foreign-number');

    expect(row).toMatchObject({
      issueNumber: 4143,
      referencedIssueCandidates: ['https://github.com/open-mercato/open-mercato/issues/4143'],
    });
  });

  it('carries the PR candidates the client needs to refuse a foreign PR chip (#854)', async () => {
    // The PR half of the same evidence rule: `prNumber` is seeded by the auto-namer too, so a
    // task driving another repository's pull request carries that repository's number. Without
    // these on the row the global Tasks page is the one surface that cannot refuse it.
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      storedRun({
        id: 'foreign-pr-number',
        title: 'Drive a PR in another repo',
        prNumber: 1977,
        referencedPrCandidates: ['https://github.com/open-mercato/open-mercato/pull/1977'],
      }),
    ]);

    const body = await getIndex();
    const row = body.runs.find((entry) => entry.id === 'foreign-pr-number');

    expect(row).toMatchObject({
      prNumber: 1977,
      referencedPrCandidates: ['https://github.com/open-mercato/open-mercato/pull/1977'],
    });
  });

  it('includes archived runs — findable from a project is findable from anywhere', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      storedRun({ id: 'live', title: 'Live', createdAt: '2026-07-14T11:00:00Z' }),
      storedRun({ id: 'filed', title: 'Archived', archived: true, createdAt: '2026-07-14T10:00:00Z' }),
    ]);

    const body = await getIndex();

    // The project-scoped `GET /runs` carries archived runs, so the cross-project finder must
    // too — otherwise a task disappears from search the moment you switch away from it.
    expect(body.runs.map((run) => run.id)).toEqual(['live', 'filed']);
  });

  it('caps each project and names it in `truncated`, so no cap is silent', async () => {
    await registerProject(repoRoot);
    const other = await registerProject(otherRoot);
    // 210 > the 200 cap. Ids sort with the timestamps so the newest survivors are predictable.
    seedColdProject(
      otherRoot,
      Array.from({ length: 210 }, (_, i) => {
        const n = String(i).padStart(3, '0');
        const hour = String(10 + Math.floor(i / 60)).padStart(2, '0');
        const minute = String(i % 60).padStart(2, '0');
        return storedRun({ id: `r-${n}`, title: `Task ${n}`, createdAt: `2026-07-14T${hour}:${minute}:00Z` });
      }),
    );

    const body = await getIndex();

    expect(body.runs).toHaveLength(200);
    expect(body.perProjectLimit).toBe(200);
    expect(body.truncated).toEqual([other.id]);
    // The NEWEST 200 survived, not the first 200 in file order.
    expect(body.runs[0]?.id).toBe('r-209');
    expect(body.runs.at(-1)?.id).toBe('r-010');
  });

  it('pages past the cap with per-tab counts when asked (All tasks view)', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(
      otherRoot,
      Array.from({ length: 210 }, (_, i) => {
        const n = String(i).padStart(3, '0');
        const hour = String(10 + Math.floor(i / 60)).padStart(2, '0');
        const minute = String(i % 60).padStart(2, '0');
        return storedRun({ id: `r-${n}`, title: `Task ${n}`, createdAt: `2026-07-14T${hour}:${minute}:00Z`, ...(i === 3 ? { status: 'failed' } : {}) });
      }),
    );

    const first = await apiRequest(makeApp(), '/api/v1/workspace/runs-index?limit=150');
    expect(first.status).toBe(200);
    const page1 = (await first.json()) as RunsIndexResponse;
    expect(page1.runs).toHaveLength(150);
    expect(page1.perProjectLimit).toBe(0);
    expect(page1.truncated).toEqual([]);
    expect(page1.counts).toMatchObject({ all: 210, failed: 1, needs: 1 });
    expect(page1.hasMore).toBe(true);

    const second = await apiRequest(makeApp(), `/api/v1/workspace/runs-index?limit=150&before=${encodeURIComponent(page1.nextCursor!)}`);
    const page2 = (await second.json()) as RunsIndexResponse;
    expect(page2.runs).toHaveLength(60);
    expect(page2.runs.at(-1)?.id).toBe('r-000');
    expect(page2.hasMore).toBe(false);

    const failed = await apiRequest(makeApp(), '/api/v1/workspace/runs-index?state=failed');
    expect(((await failed.json()) as RunsIndexResponse).runs.map((run) => run.id)).toEqual(['r-003']);

    const bad = await apiRequest(makeApp(), '/api/v1/workspace/runs-index?state=bogus');
    expect(bad.status).toBe(400);
  });

  it('counts a Continue step as activity — a live run keeps its first startedAt and no finishedAt', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      storedRun({ id: 'fresh-quiet', title: 'Quiet', createdAt: '2026-07-14T09:00:00Z', finishedAt: '2026-07-14T09:30:00Z' }),
      storedRun({
        id: 'old-continued',
        title: 'Continued',
        status: 'failed',
        createdAt: '2026-07-01T10:00:00Z',
        startedAt: '2026-07-01T10:00:00Z',
        steps: [
          { id: 'task', name: 'task', kind: 'agent', status: 'failed', iterations: 1, tokensUsed: 0, startedAt: '2026-07-01T10:00:01Z', finishedAt: '2026-07-01T10:20:00Z' },
          { id: 'continue-1', name: 'continue', kind: 'agent', status: 'waiting', iterations: 1, tokensUsed: 0, startedAt: '2026-07-14T11:00:00Z' },
        ],
      }),
    ]);

    const body = await getIndex();

    expect(body.runs.map((run) => run.id)).toEqual(['old-continued', 'fresh-quiet']);
    expect(body.runs[0]?.lastActivityAt).toBe('2026-07-14T11:00:00Z');
  });

  it('orders by last activity, so an old task finished today leads and survives the cap', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      // The oldest by creation — under a createdAt sort it would be the one the cap drops.
      storedRun({ id: 'old-finished-now', title: 'Old', status: 'failed', createdAt: '2026-05-01T10:00:00Z', finishedAt: '2026-07-20T10:00:00Z' }),
      ...Array.from({ length: 200 }, (_, i) => {
        const n = String(i).padStart(3, '0');
        const minute = String(i % 60).padStart(2, '0');
        const hour = String(10 + Math.floor(i / 60)).padStart(2, '0');
        return storedRun({ id: `r-${n}`, title: `Task ${n}`, createdAt: `2026-07-14T${hour}:${minute}:00Z` });
      }),
    ]);

    const body = await getIndex();

    expect(body.runs).toHaveLength(200);
    expect(body.runs[0]?.id).toBe('old-finished-now');
    expect(body.runs[1]?.id).toBe('r-199');
    expect(body.runs.at(-1)?.id).toBe('r-001');
  });

  it('carries `autoResumeAt`, so a usage-limit park does not read as a failure', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      storedRun({
        id: 'parked',
        title: 'Waiting out the limit',
        status: 'failed',
        finishedAt: '2026-07-14T11:00:00Z',
        autoResumeAt: '2026-07-14T15:00:00Z',
      }),
    ]);

    const body = await getIndex();

    // `deriveAttention` and `isUnread` both read this field. Dropping it from the slim row would
    // make the palette paint a red "failed" dot on work that is merely waiting for its slot.
    expect(body.runs[0]).toMatchObject({
      id: 'parked',
      status: 'failed',
      autoResumeAt: '2026-07-14T15:00:00Z',
    });
  });

  it('carries `awaitingAnswerSince`, so an unanswered question still reads as "needs you"', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      storedRun({
        id: 'asked',
        title: 'Waiting on an answer',
        status: 'failed',
        finishedAt: '2026-07-14T11:00:00Z',
        awaitingAnswerSince: '2026-07-14T11:00:00.000Z',
      }),
    ]);

    const body = await getIndex();

    expect(body.runs[0]).toMatchObject({
      id: 'asked',
      status: 'failed',
      awaitingAnswerSince: '2026-07-14T11:00:00.000Z',
    });
  });

  it('carries `idleClosedAt`, so an idle close reads as "closed · idle" rather than "failed"', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [
      storedRun({
        id: 'idle',
        title: 'Nobody replied',
        status: 'failed',
        finishedAt: '2026-07-14T11:00:00Z',
        idleClosedAt: '2026-07-14T11:00:00.000Z',
      }),
    ]);

    const body = await getIndex();

    expect(body.runs[0]).toMatchObject({ id: 'idle', status: 'failed', idleClosedAt: '2026-07-14T11:00:00.000Z' });
  });

  it('carries `automationId` from every provenance key, so the origin filter can split the rows', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    const base = { automationRevision: 1, receiptId: 'rc' };
    seedColdProject(otherRoot, [
      storedRun({ id: 'mine', title: 'A person’s task', createdAt: '2026-07-14T10:04:00Z' }),
      storedRun({
        id: 'gh',
        title: 'From a PR poll',
        createdAt: '2026-07-14T10:03:00Z',
        automation: { ...base, automationId: 'auto-gh', event: 'pull_request.opened', githubUrl: 'https://github.com/acme/demo/pull/1' },
      }),
      storedRun({
        id: 'cron',
        title: 'From a schedule',
        createdAt: '2026-07-14T10:02:00Z',
        automationTrigger: { ...base, automationId: 'auto-cron', trigger: 'schedule', occurrenceAt: '2026-07-14T10:00:00Z' },
      }),
      storedRun({
        id: 'jira',
        title: 'From a tracker',
        createdAt: '2026-07-14T10:01:00Z',
        automationTracker: { ...base, automationId: 'auto-jira', provider: 'jira', key: 'OPS-1', url: 'https://acme.atlassian.net/browse/OPS-1' },
      }),
    ]);

    const body = await getIndex();

    expect(body.runs.map((run) => [run.id, run.automationId])).toEqual([
      ['mine', undefined],
      ['gh', 'auto-gh'],
      ['cron', 'auto-cron'],
      ['jira', 'auto-jira'],
    ]);
    // Absent, not null, on a person's task — the slim row's rule for every optional key.
    expect(Object.keys(body.runs[0]!)).not.toContain('automationId');
  });

  it('carries the running step and the workspace slots, so a phone row says "Running checks (4 of 4 busy)"', async () => {
    await registerProject(repoRoot);
    const live = store.createRun({
      title: 'Merge prep', workflow: 'build', task: 't',
      steps: [{ id: 's1', name: 'implement', kind: 'agent' }, { id: 's2', name: 'checks', kind: 'check' }],
    });
    store.updateStep(live.id, 's1', { status: 'done' });
    store.updateStep(live.id, 's2', { status: 'running' });
    store.updateRun(live.id, { status: 'running' });
    const idle = store.createRun({ title: 'Queued', workflow: 'build', task: 't', steps: [{ id: 's1', name: 'work', kind: 'agent' }] });
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 4 } });
    semaphore.register({ busySlots: () => 4, oldestQueuedAt: () => null } as unknown as Parameters<WorkspaceSemaphore['register']>[0]);

    const body = await getIndex({ semaphore });

    expect(body.runs.find((run) => run.id === live.id)?.currentStep).toEqual({ name: 'checks', kind: 'check', index: 2, total: 2 });
    expect(body.runs.find((run) => run.id === idle.id)).not.toHaveProperty('currentStep');
    expect(body.slots).toEqual({ busy: 4, total: 4 });
    expect(await getIndex()).not.toHaveProperty('slots');
  });

  it('reads a crashed process’s `running` row as interrupted, exactly as opening it would', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    seedColdProject(otherRoot, [storedRun({ id: 'ghost', title: 'Ghost', status: 'running' })]);

    const body = await getIndex();

    // Shared with `RunStore.open` through `reconcileLoadedRun`: a task cannot read as running in
    // the palette and failed the moment it is opened.
    expect(body.runs[0]?.status).toBe('failed');
  });

  it('skips a project whose folder is gone and degrades a corrupt index to no rows', async () => {
    await registerProject(repoRoot);
    await registerProject(otherRoot);
    mkdirSync(join(otherRoot, '.ai/cezar'), { recursive: true });
    writeFileSync(join(otherRoot, '.ai/cezar/runs.json'), '{ not json', 'utf8');
    const live = store.createRun({ title: 'Boot task', workflow: 'build', task: 't', steps: [] });

    const body = await getIndex();

    // One unreadable project costs its own rows, never the whole workspace's search.
    expect(body.runs.map((run) => run.id)).toEqual([live.id]);
  });

  /**
   * Statuses ride along with the rows that carry the references, so the chips are coloured in the
   * same paint as the table rather than a round trip later. The rule that makes it free — and
   * therefore safe on a route the palette hits — is that it reads the ref-status cache and NEVER
   * asks the forge.
   */
  describe('reference statuses', () => {
    it('ships an empty map when the server has looked nothing up', async () => {
      await registerProject(repoRoot);
      const run = store.createRun({ title: 'Has a PR', workflow: 'build', task: 't', steps: [] });
      store.updateRun(run.id, { pullRequestUrl: 'https://github.com/acme/demo/pull/42' });

      const body = await getIndex();

      // Present but empty — never absent, so a consumer can read it without a guard, and never
      // invented, so a cold reference stays "nothing known" rather than a guessed status.
      expect(body.referenceStatuses).toEqual({});
      expect(body.runs.some((row) => row.id === run.id)).toBe(true);
    });

    it('ships what the cache holds, keyed by project', async () => {
      await registerProject(repoRoot);
      const run = store.createRun({ title: 'Has a PR', workflow: 'build', task: 't', steps: [] });
      store.updateRun(run.id, {
        pullRequestUrl: 'https://github.com/acme/demo/pull/42',
        issueNumber: 7,
      });
      // Warm the cache the way the lazy route would have.
      __seedRefStatusCacheForTests(realpathSync(repoRoot), [
        [42, { kind: 'pr', status: 'merged' }],
        [7, { kind: 'issue', status: 'open' }],
      ]);

      const body = await getIndex();

      const project = Object.keys(body.referenceStatuses)[0]!;
      expect(body.referenceStatuses[project]).toEqual({ prs: { 42: 'merged' }, issues: { 7: 'open' } });
    });

    it('looks up every number a run MENTIONS, not just the one its chip will show', async () => {
      // Which reference is displayed is the cockpit's rule (#407, #526) and is deliberately not
      // re-derived here. A cache read costs nothing per number, so the superset is free — and it
      // is what lets the client apply its own rule to whatever it gets.
      await registerProject(repoRoot);
      const run = store.createRun({ title: 'Several', workflow: 'build', task: 't', steps: [] });
      store.updateRun(run.id, {
        pullRequestUrl: 'https://github.com/acme/demo/pull/42',
        referencedPullRequestUrl: 'https://github.com/acme/demo/pull/40',
        referencedIssueUrl: 'https://github.com/acme/demo/issues/12',
      });
      __seedRefStatusCacheForTests(realpathSync(repoRoot), [
        [42, { kind: 'pr', status: 'merged' }],
        [40, { kind: 'pr', status: 'ready' }],
        [12, { kind: 'issue', status: 'completed' }],
      ]);

      const body = await getIndex();

      const project = Object.keys(body.referenceStatuses)[0]!;
      expect(body.referenceStatuses[project]).toEqual({
        prs: { 40: 'ready', 42: 'merged' },
        issues: { 12: 'completed' },
      });
    });
  });

  describe('paged mode (All tasks view)', () => {
    const query = async (path: string): Promise<RunsIndexResponse> => {
      const res = await apiRequest(makeApp(), `/api/v1/workspace/runs-index${path}`);
      expect(res.status).toBe(200);
      return (await res.json()) as RunsIndexResponse;
    };
    /** One synthetic workspace with one goal holding `lead`, and a Work account for Claude. */
    const seedPlaces = (projectId: string) => {
      const at = '2026-12-01T08:00:00.000Z';
      const manager = { id: 'w1', name: 'Acme product', instructions: '', avatar: 0, projects: [projectId], cronMinutes: 0, mergeProposals: 'chip', jobs: [], createdAt: at, updatedAt: at } as unknown as Manager;
      new ManagerStore(() => {}).mutate(() => [manager]);
      const goals = new GoalsStore(() => {});
      const goal = goals.create('w1', { title: 'Faster checkout' }, at);
      goals.linkTask('w1', goal.id, { projectId, runId: 'lead' }, at);
      writeFileSync(join(home, 'agent-accounts.json'), JSON.stringify({
        version: 1,
        accounts: [{ id: 'work', provider: 'claude', configDir: join(home, 'claude-work'), label: 'Work', addedAt: at }],
      }));
      return goal;
    };
    const seedTree = async () => {
      await registerProject(repoRoot);
      const other = await registerProject(otherRoot);
      seedColdProject(otherRoot, [
        storedRun({ id: 'lead', title: 'Lead task', createdAt: '2026-07-14T10:00:00Z', runner: 'claude-cli', agentProfile: 'work', prNumber: 41 }),
        storedRun({ id: 'kid', title: 'Child task', createdAt: '2026-07-14T10:05:00Z', status: 'waiting', dispatch: { rootRunId: 'lead', parentRunId: 'lead' } }),
        storedRun({ id: 'kid-2', title: 'Second child', createdAt: '2026-07-14T10:06:00Z', status: 'waiting', dispatch: { rootRunId: 'lead', parentRunId: 'lead' } }),
        storedRun({ id: 'loose', title: 'Loose task', createdAt: '2026-07-14T09:00:00Z' }),
      ]);
      return other;
    };

    afterEach(() => {
      __clearRefStatusCacheForTests();
      __clearChecksCacheForTests();
    });

    it('labels rows with their goal, workspace and agent account, children inheriting the goal', async () => {
      const other = await seedTree();
      const goal = seedPlaces(other.id);
      const body = await query('?paged=1');
      const byId = new Map(body.runs.map((run) => [run.id, run]));
      expect(byId.get('lead')).toMatchObject({ goal: { id: goal.id, title: 'Faster checkout' }, workspace: { id: 'w1', name: 'Acme product' }, agentProfile: 'work', agentProfileName: 'Work' });
      // The legacy `claude-cli` id goes out as `claude`, the only Claude id the contract knows.
      expect(byId.get('lead')?.runner).toBe('claude');
      expect(byId.get('kid')).toMatchObject({ goal: { id: goal.id }, workspace: { id: 'w1' } });
      expect(byId.get('loose')?.goal).toBeUndefined();
      expect(byId.get('loose')?.workspace).toEqual({ id: 'w1', name: 'Acme product' });
      // Tabs count tasks, children included: two waiting children read as two that need you.
      expect(body.counts).toMatchObject({ all: 2, needs: 2 });
      expect((await query(`?goal=${goal.id}`)).runs.map((run) => run.id)).toEqual(['lead', 'kid', 'kid-2']);
      expect((await query('?workspace=w1')).counts?.all).toBe(2);
    });

    it('answers counts alone without rows or labels', async () => {
      const other = await seedTree();
      seedPlaces(other.id);
      const body = await query('?view=counts');
      expect(body.runs).toEqual([]);
      expect(body.counts).toMatchObject({ all: 2, needs: 2, code: 1 });
    });

    it('keeps each project\'s counts until that project\'s runs change', async () => {
      await registerProject(repoRoot);
      await registerProject(otherRoot);
      // `done` plus two spaces of title is the same byte size as `failed`.
      seedColdProject(otherRoot, [storedRun({ id: 'cold', title: 'Cold task  ', status: 'done' })]);
      const app = makeApp();
      const counts = async () => {
        const res = await apiRequest(app, '/api/v1/workspace/runs-index?view=counts');
        return ((await res.json()) as RunsIndexResponse).counts;
      };
      const file = join(otherRoot, '.ai/cezar/runs.json');
      // Whole seconds, so restoring the stamp below is exact.
      const stamp = new Date('2026-12-01T08:00:00Z');
      utimesSync(file, stamp, stamp);
      expect(await counts()).toMatchObject({ all: 1, failed: 0 });

      // Same size, same mtime: the cold project's cached share answers, its file is not re-read.
      const before = statSync(file);
      seedColdProject(otherRoot, [storedRun({ id: 'cold', title: 'Cold task', status: 'failed' })]);
      expect(statSync(file).size).toBe(before.size);
      utimesSync(file, stamp, stamp);
      expect(await counts()).toMatchObject({ all: 1, failed: 0 });
      // A real write moves the mtime, and the count follows.
      utimesSync(file, stamp, new Date(stamp.getTime() + 5_000));
      expect(await counts()).toMatchObject({ all: 1, failed: 1 });

      // A live store's run event invalidates its share at once.
      const live = store.createRun({ title: 'Live task', workflow: 'build', task: 't', steps: [] });
      expect((await counts())?.all).toBe(2);
      store.updateRun(live.id, { status: 'failed' });
      expect(await counts()).toMatchObject({ failed: 2 });
    });

    it('cuts every page of one refresh from one scan', async () => {
      await registerProject(otherRoot);
      const cold = (titles: string[]) => seedColdProject(otherRoot, titles.map((title, index) =>
        storedRun({ id: `t${index}`, title, createdAt: `2026-07-14T10:0${index}:00Z` })));
      cold(['Task zero', 'Task one', 'Task two']);
      const app = makeApp();
      const page = async (path: string) => {
        const res = await apiRequest(app, `/api/v1/workspace/runs-index?paged=1&limit=1${path}`);
        expect(res.status).toBe(200);
        return (await res.json()) as RunsIndexResponse;
      };
      const first = await page('&snapshot=refresh-1');
      expect(first.runs.map((run) => run.title)).toEqual(['Task two']);

      // The workspace changes between pages: one refresh's later pages still read its one scan.
      cold(['Task zero', 'Task one', 'Task two', 'Task three']);
      const second = await page(`&snapshot=refresh-1&before=${encodeURIComponent(first.nextCursor!)}`);
      const third = await page(`&snapshot=refresh-1&before=${encodeURIComponent(second.nextCursor!)}`);
      expect([second, third].map((answer) => answer.runs[0]?.title)).toEqual(['Task one', 'Task zero']);
      expect(third.hasMore).toBe(false);
      expect(third.counts?.all).toBe(3);

      // A new refresh, or a plain page load, scans again.
      expect((await page('&snapshot=refresh-2')).counts?.all).toBe(4);
      expect((await page('')).counts?.all).toBe(4);
    });

    it('never answers a rebuilt store with the counts its predecessor cached', async () => {
      await registerProject(repoRoot);
      const other = await registerProject(otherRoot);
      const dirA = mkdtempSync(join(realpathSync(tmpdir()), 'cez-runs-index-store-a-'));
      const dirB = mkdtempSync(join(realpathSync(tmpdir()), 'cez-runs-index-store-b-'));
      const before = RunStore.open(dirA);
      const after = RunStore.open(dirB);
      try {
        before.createRun({ title: 'Before rebuild', workflow: 'build', task: 't', steps: [] });
        // The rebuilt project's recovery left two failed tasks, before anything subscribed to it.
        for (const title of ['Recovered one', 'Recovered two']) {
          const run = after.createRun({ title, workflow: 'build', task: 't', steps: [] });
          after.updateRun(run.id, { status: 'failed' });
        }
        const contexts = new ProjectContexts({ listProjects });
        let current = before;
        vi.spyOn(contexts, 'peek').mockImplementation((id) => (id === other.id ? ({ store: current } as unknown as ReturnType<ProjectContexts['peek']>) : undefined));
        const app = makeApp({ contexts });
        const counts = async () => ((await (await apiRequest(app, '/api/v1/workspace/runs-index?view=counts')).json()) as RunsIndexResponse).counts;
        expect(await counts()).toMatchObject({ all: 1, failed: 0 });
        current = after;
        expect(await counts()).toMatchObject({ all: 2, failed: 2 });
        contexts.disposeAll();
      } finally {
        before.flush();
        after.flush();
        rmSync(dirA, { recursive: true, force: true });
        rmSync(dirB, { recursive: true, force: true });
      }
    });

    it('reads no manager state with managers off', async () => {
      const other = await seedTree();
      seedPlaces(other.id);
      const saved = process.env.CEZ_MANAGERS;
      process.env.CEZ_MANAGERS = '0';
      try {
        const body = await query('?paged=1');
        expect(body.runs.some((run) => run.goal || run.workspace)).toBe(false);
      } finally {
        if (saved === undefined) delete process.env.CEZ_MANAGERS;
        else process.env.CEZ_MANAGERS = saved;
      }
    });

    it('ships the CI rollup per PR, from the status cache or else the checks cache', async () => {
      const other = await seedTree();
      seedPlaces(other.id);
      __seedRefStatusCacheForTests(realpathSync(otherRoot), [[41, { kind: 'pr', status: 'checks-failing', checks: 'failing' }]]);
      let body = await query('?paged=1');
      expect(body.referenceStatuses[other.id]).toEqual({ prs: { 41: 'checks-failing' }, issues: {}, prChecks: { 41: 'failing' } });

      __clearRefStatusCacheForTests();
      __seedChecksCacheForTests(realpathSync(otherRoot), 41, 'pending');
      body = await query('?paged=1');
      expect(body.referenceStatuses[other.id]).toEqual({ prs: {}, issues: {}, prChecks: { 41: 'pending' } });
    });

    it('keeps the unfiltered ⌘K answer exactly as before, managers and CI present', async () => {
      const other = await seedTree();
      seedPlaces(other.id);
      __seedRefStatusCacheForTests(realpathSync(otherRoot), [[41, { kind: 'pr', status: 'merged', checks: 'passing' }]]);
      const body = await getIndex();
      expect(Object.keys(body).sort()).toEqual(['perProjectLimit', 'referenceStatuses', 'runs', 'truncated']);
      for (const run of body.runs) {
        for (const key of ['goal', 'workspace', 'runner', 'agentProfile', 'agentProfileName']) expect(Object.keys(run), key).not.toContain(key);
      }
      expect(body.referenceStatuses[other.id]).toEqual({ prs: { 41: 'merged' }, issues: {} });
    });

    it('folds one PR into one Code changes row and refuses a number another repository owns', async () => {
      execFileSync('git', ['init', '-q', otherRoot]);
      execFileSync('git', ['-C', otherRoot, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git']);
      execFileSync('git', ['-C', otherRoot, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']);
      await registerProject(repoRoot);
      await registerProject(otherRoot);
      seedColdProject(otherRoot, [
        storedRun({ id: 'a', title: 'Opened it', createdAt: '2026-07-14T10:00:00Z', pullRequestUrl: 'https://github.com/acme/shop/pull/7' }),
        storedRun({ id: 'b', title: 'Reviewed it', createdAt: '2026-07-14T09:00:00Z', prRefs: [{ number: 7, url: 'https://github.com/acme/shop/pull/7', origin: 'derived' }] }),
        storedRun({ id: 'c', title: 'Elsewhere', createdAt: '2026-07-14T08:00:00Z', prNumber: 9, referencedPrCandidates: ['https://github.com/other/repo/pull/9'] }),
      ]);
      const body = await query('?state=code');
      expect(body.runs.map((run) => run.id)).toEqual(['a']);
    });
  });
});
