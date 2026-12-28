import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GoalTaskEntry } from '@open-mercato/cezar-contract';
import { RunStore, type RunRecord } from '../runs/store.ts';
import { buildGoalBranchSessions, computeRunActiveTiming } from './goal-branch-sessions.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeRun(id: string, extra: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    title: `Task ${id}`,
    task: `Task ${id}`,
    workflow: 'quick-task',
    status: 'done',
    archived: false,
    tokensUsed: 0,
    steps: [],
    createdAt: '2026-12-10T09:00:00.000Z',
    ...extra,
  };
}

function makeGoalTask(runId: string, extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry {
  return {
    projectId: 'acme',
    runId,
    linkedAt: '2026-12-10T09:00:00.000Z',
    title: `Task ${runId}`,
    status: 'done',
    taskState: 'done',
    workflow: 'quick-task',
    lastActivityAt: '2026-12-10T09:30:00.000Z',
    createdAt: '2026-12-10T09:00:00.000Z',
    ...extra,
  };
}

describe('computeRunActiveTiming', () => {
  it('sums active step durations across continuations instead of finishedAt minus startedAt', () => {
    const timing = computeRunActiveTiming(makeRun('continued', {
      status: 'done',
      startedAt: '2026-12-10T09:00:00.000Z',
      finishedAt: '2026-12-10T09:30:00.000Z',
      steps: [
        {
          id: 'task',
          name: 'task',
          kind: 'agent',
          status: 'done',
          iterations: 1,
          tokensUsed: 100,
          startedAt: '2026-12-10T09:00:00.000Z',
          finishedAt: '2026-12-10T09:02:00.000Z',
        },
        {
          id: 'continue-1',
          name: 'continue-1',
          kind: 'agent',
          status: 'done',
          iterations: 1,
          tokensUsed: 50,
          startedAt: '2026-12-10T09:29:00.000Z',
          finishedAt: '2026-12-10T09:30:00.000Z',
        },
      ],
    }));

    // 2m + 1m = 3m active (not 30m wall-clock).
    expect(timing.activeMs).toBe(180_000);
    expect(timing.runs).toBe(2);
    expect(timing.startedAt).toBe('2026-12-10T09:00:00.000Z');
    expect(timing.lastFinishedAt).toBe('2026-12-10T09:30:00.000Z');
    expect(timing.runningSince).toBeUndefined();
  });
});

describe('buildGoalBranchSessions', () => {
  it('projects main, review, fix, and dispatched child sessions with cache tokens, active time, and seeded activity', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'cez-branch-sessions-'));
    dirs.push(dataDir);
    mkdirSync(join(dataDir, 'runs'), { recursive: true });
    writeFileSync(
      join(dataDir, 'runs', 'fix-1.ndjson'),
      JSON.stringify({
        seq: 1,
        type: 'item.started',
        ts: '2026-12-10T09:15:00.000Z',
        item: { kind: 'tool', title: 'Running vitest on retry-policy.test.ts' },
      }) + '\n',
    );

    const mainRun = makeRun('main-1', {
      title: 'Add retry backoff',
      branch: 'cez/main1',
      runner: 'claude',
      actualModel: 'claude-sonnet-4-6',
      agentProfile: 'work-primary',
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadTokens: 4500,
      cacheCreationTokens: 500,
      costUsd: 0.25,
      steps: [
        {
          id: 'task',
          name: 'task',
          kind: 'agent',
          status: 'done',
          iterations: 1,
          tokensUsed: 1500,
          startedAt: '2026-12-10T09:00:00.000Z',
          finishedAt: '2026-12-10T09:03:00.000Z',
        },
      ],
    });
    const revRun = makeRun('rev-1', {
      title: 'Review PR 418 retry backoff',
      workflow: 'review-pr',
      branch: 'cez/rev1',
      status: 'waiting',
      idleClosedAt: '2026-12-10T09:20:00.000Z',
      runner: 'codex',
      model: 'gpt-5.3-codex',
      inputTokens: 400,
      outputTokens: 100,
      cacheReadTokens: 1000,
      costUsd: 0.05,
      steps: [
        {
          id: 'task',
          name: 'task',
          kind: 'agent',
          status: 'done',
          iterations: 1,
          tokensUsed: 500,
          startedAt: '2026-12-10T09:05:00.000Z',
          finishedAt: '2026-12-10T09:06:00.000Z',
        },
      ],
    });
    const fixRun = makeRun('fix-1', {
      title: 'Fix review comments on #418',
      branch: 'cez/fix1',
      status: 'running',
      runner: 'claude',
      actualModel: 'claude-sonnet-4-6',
      steps: [
        {
          id: 'task',
          name: 'task',
          kind: 'agent',
          status: 'running',
          iterations: 1,
          tokensUsed: 200,
          startedAt: '2026-12-10T09:14:00.000Z',
        },
      ],
    });
    const childRun = makeRun('child-1', {
      title: 'Add unit tests for retry cap',
      branch: 'cez/child1',
      status: 'failed',
      error: 'Test assertion failed',
      dispatch: { rootRunId: 'main-1', parentRunId: 'main-1' },
      steps: [
        {
          id: 'task',
          name: 'task',
          kind: 'agent',
          status: 'failed',
          iterations: 1,
          tokensUsed: 150,
          startedAt: '2026-12-10T09:01:00.000Z',
          finishedAt: '2026-12-10T09:01:30.000Z',
        },
      ],
    });

    const runsByProject = new Map([
      ['acme', new Map([mainRun, revRun, fixRun, childRun].map((r) => [r.id, r]))],
    ]);
    const tasks: GoalTaskEntry[] = [
      makeGoalTask('main-1', { title: mainRun.title, branch: 'cez/main1', prNumber: 418, hasBranchChanges: true }),
      makeGoalTask('rev-1', { title: revRun.title, workflow: 'review-pr', branch: 'cez/rev1', prNumber: 418, hasBranchChanges: false, status: 'waiting', taskState: 'closed_after_inactivity', idleClosedAt: revRun.idleClosedAt }),
      makeGoalTask('fix-1', { title: fixRun.title, branch: 'cez/fix1', prNumber: 418, hasBranchChanges: true, status: 'running', taskState: 'in_progress' }),
    ];

    const res = await buildGoalBranchSessions({
      tasks,
      projectId: 'acme',
      runId: 'main-1',
      runsByProject,
      activityDataDir: () => dataDir,
    });

    expect(res.branch).toBe('cez/main1');
    expect(res.prNumber).toBe(418);
    expect(res.sessions.map((s) => [s.runId, s.role, s.state])).toEqual([
      ['main-1', 'main', 'done'],
      ['child-1', 'child', 'failed'],
      ['fix-1', 'fix', 'running'],
      ['rev-1', 'review', 'idle'],
    ]);
    expect(res.sessions.find((s) => s.runId === 'fix-1')?.currentActivity).toBe('Running vitest on retry-policy.test.ts');
    expect(res.sessions.find((s) => s.runId === 'child-1')).toMatchObject({ parentRunId: 'main-1', error: 'Test assertion failed' });
    expect(res.totals).toEqual({
      activeMs: 270_000,
      inputTokens: 1600,
      outputTokens: 400,
      cacheReadTokens: 5500,
      cacheCreationTokens: 500,
      costUsd: 0.3,
    });
  });

  it('labels the oldest non-review task as main when a newer session is running on the same branch', async () => {
    const originalBuild = makeRun('build-1', {
      title: 'Implement cache eviction',
      branch: 'cez/evict',
      status: 'done',
      createdAt: '2026-12-10T09:00:00.000Z',
      startedAt: '2026-12-10T09:00:00.000Z',
      finishedAt: '2026-12-10T09:10:00.000Z',
    });
    const review = makeRun('rev-2', {
      title: 'Review PR 512 cache eviction',
      workflow: 'review-pr',
      branch: 'cez/rev2',
      status: 'done',
      createdAt: '2026-12-10T09:15:00.000Z',
      startedAt: '2026-12-10T09:15:00.000Z',
      finishedAt: '2026-12-10T09:20:00.000Z',
    });
    const laterRunning = makeRun('later-3', {
      title: 'Address follow-up on cache eviction',
      branch: 'cez/evict',
      status: 'running',
      createdAt: '2026-12-10T09:30:00.000Z',
      startedAt: '2026-12-10T09:30:00.000Z',
    });
    const child = makeRun('child-4', {
      title: 'Benchmark eviction map',
      branch: 'cez/child4',
      status: 'done',
      createdAt: '2026-12-10T09:02:00.000Z',
      startedAt: '2026-12-10T09:02:00.000Z',
      finishedAt: '2026-12-10T09:05:00.000Z',
      dispatch: { rootRunId: 'build-1', parentRunId: 'build-1' },
    });

    const runsByProject = new Map([
      ['acme', new Map([originalBuild, review, laterRunning, child].map((r) => [r.id, r]))],
    ]);
    const tasks: GoalTaskEntry[] = [
      makeGoalTask('later-3', {
        title: laterRunning.title,
        branch: 'cez/evict',
        prNumber: 512,
        hasBranchChanges: true,
        status: 'running',
        taskState: 'in_progress',
        createdAt: laterRunning.createdAt,
        lastActivityAt: '2026-12-10T09:40:00.000Z',
      }),
      makeGoalTask('build-1', {
        title: originalBuild.title,
        branch: 'cez/evict',
        prNumber: 512,
        hasBranchChanges: true,
        status: 'done',
        taskState: 'done',
        createdAt: originalBuild.createdAt,
        lastActivityAt: '2026-12-10T09:10:00.000Z',
      }),
      makeGoalTask('rev-2', {
        title: review.title,
        workflow: 'review-pr',
        branch: 'cez/rev2',
        prNumber: 512,
        hasBranchChanges: false,
        status: 'done',
        taskState: 'done',
        createdAt: review.createdAt,
        lastActivityAt: '2026-12-10T09:20:00.000Z',
      }),
    ];

    const res = await buildGoalBranchSessions({
      tasks,
      projectId: 'acme',
      runId: 'later-3',
      runsByProject,
    });

    expect(res.sessions.map((s) => [s.runId, s.role, s.parentRunId ?? null])).toEqual([
      ['build-1', 'main', null],
      ['child-4', 'child', 'build-1'],
      ['later-3', 'fix', null],
      ['rev-2', 'review', null],
    ]);
  });

  it('includes a running review-pr task tied to the branch PR even when its goal task entry lacks prNumber', async () => {
    const mainRun = makeRun('main-pr', {
      title: 'Add session ledger',
      branch: 'cez/ledger',
      status: 'done',
      prNumber: 610,
      createdAt: '2026-12-10T09:00:00.000Z',
    });
    const reviewRun = makeRun('rev-pr', {
      title: 'Review PR 610 session ledger',
      workflow: 'review-pr',
      branch: 'cez/rev-610',
      readOnly: true,
      status: 'running',
      subject: { kind: 'pr', number: 610, headSha: 'abc1234' },
      createdAt: '2026-12-10T09:20:00.000Z',
      steps: [
        {
          id: 'review',
          name: 'review',
          kind: 'agent',
          status: 'running',
          iterations: 1,
          tokensUsed: 50,
          startedAt: '2026-12-10T09:20:05.000Z',
        },
      ],
    });
    const runsByProject = new Map([
      ['acme', new Map([mainRun, reviewRun].map((r) => [r.id, r]))],
    ]);
    const tasks: GoalTaskEntry[] = [
      makeGoalTask('main-pr', {
        title: mainRun.title,
        branch: 'cez/ledger',
        prNumber: 610,
        hasBranchChanges: true,
        status: 'done',
        taskState: 'done',
      }),
      makeGoalTask('rev-pr', {
        title: reviewRun.title,
        workflow: 'review-pr',
        branch: 'cez/rev-610',
        hasBranchChanges: false,
        status: 'running',
        taskState: 'in_progress',
        createdAt: reviewRun.createdAt,
        lastActivityAt: '2026-12-10T09:20:05.000Z',
      }),
    ];

    const res = await buildGoalBranchSessions({
      tasks,
      projectId: 'acme',
      runId: 'main-pr',
      runsByProject,
    });

    expect(res.sessions.map((s) => [s.runId, s.role, s.state])).toEqual([
      ['main-pr', 'main', 'done'],
      ['rev-pr', 'review', 'running'],
    ]);
  });

  it('aggregates cacheReadTokens and cacheCreationTokens in RunStore.updateStep', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-store-cache-'));
    dirs.push(dir);
    const store = RunStore.open(dir);
    const created = store.createRun({
      title: 'Cache token test',
      workflow: 'quick-task',
      task: 'Cache token test',
      steps: [
        { id: 'task', name: 'task', kind: 'agent' },
        { id: 'continue-1', name: 'continue-1', kind: 'agent' },
      ],
    });
    // Complete checkpoints: cache totals follow the same gate as input/output (store.test.ts).
    const complete = { iterations: 1, inputTokens: 10, outputTokens: 2, usageInvocationsStarted: 1, usageInvocationsObserved: 1, usageTurnsStarted: 1, usageTurnsRecorded: 1 };
    store.updateStep(created.id, 'task', { ...complete, cacheReadTokens: 1200, cacheCreationTokens: 300 });
    store.updateStep(created.id, 'continue-1', { ...complete, cacheReadTokens: 800, cacheCreationTokens: 100 });
    const loaded = store.getRun(created.id);
    expect(loaded?.cacheReadTokens).toBe(2000);
    expect(loaded?.cacheCreationTokens).toBe(400);
  });
});
