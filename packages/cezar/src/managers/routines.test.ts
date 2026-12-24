import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationDefinition, Goal, GoalChecklistUserItem, GoalRoutineItem, Manager, ManagerMessage } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { AutomationStore } from '../automations/store.ts';
import { automationReportMode, buildWorkspaceRoutines, effectiveMergeProposals, goalTaskMessageIndex, resolveGoalTasks, summarizeGoal, taskWorkLandedAt } from './routines.ts';

function makeManager(over: Partial<Manager> = {}): Manager {
  return {
    id: 'm1',
    name: 'Delivery',
    instructions: 'Land work',
    avatar: 0,
    projects: ['p1'],
    cronMinutes: 15,
    jobs: [
      {
        id: 'j1',
        name: 'Check #2318',
        prompt: 'Check PR #2318 status',
        everyMinutes: 60,
        enabled: true,
        lastRunAt: '2026-12-01T11:00:00.000Z',
      },
    ],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  };
}

function makeGoal(over: Partial<Goal> = {}): Goal {
  return {
    id: 'checkout',
    managerId: 'm1',
    title: 'Ship checkout',
    kind: 'once',
    status: 'active',
    taskRefs: [],
    routineRefs: [
      { kind: 'manager-job', jobId: 'j1', linkedAt: '2026-12-01T09:00:00.000Z' },
      { kind: 'automation', projectId: 'p1', automationId: 'a1', linkedAt: '2026-12-01T09:00:00.000Z' },
    ],
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    ...over,
  };
}

function makeRun(over: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run-1',
    title: 'Review #2318',
    workflow: 'review-pr',
    status: 'done',
    archived: false,
    steps: [],
    createdAt: '2026-12-01T09:00:00.000Z',
    finishedAt: '2026-12-01T09:40:00.000Z',
    ...over,
  } as RunRecord;
}

function makeFixRun(over: Partial<RunRecord> = {}): RunRecord {
  return makeRun({ title: 'Fix checkout', workflow: 'quick-task', ...over });
}

describe('routine read model & goal projections', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-routines-test-'));
    writeFileSync(
      join(dataDir, 'automations.json'),
      JSON.stringify({
        version: 1,
        automations: [
          {
            id: 'a1',
            revision: 1,
            name: 'Review pull requests',
            enabled: true,
            kind: 'github',
            events: ['pull_request.review_requested'],
            intervalSeconds: 300,
            filters: { lookbackDays: 7, maxRecords: 20 },
            task: { workflow: 'review-pr', prompt: 'Review PR {{github.number}}' },
            report: { managerId: 'm1', mode: 'notify-on-failure' },
            createdAt: '2026-11-01T00:00:00.000Z',
            updatedAt: '2026-11-01T00:00:00.000Z',
          },
          {
            id: 'a2',
            revision: 1,
            name: 'Nightly cleanup',
            enabled: false,
            kind: 'schedule',
            schedule: { type: 'daily', hour: 2, minute: 0 },
            task: { workflow: 'quick-task', prompt: 'Clean up' },
            createdAt: '2026-11-01T00:00:00.000Z',
            updatedAt: '2026-11-01T00:00:00.000Z',
          },
        ],
      }),
      'utf8',
    );
    writeFileSync(
      join(dataDir, 'automation-state.json'),
      JSON.stringify({
        version: 1,
        states: {
          a1: { nextCheckAt: '2026-12-01T12:05:00.000Z', lastSuccessAt: '2026-12-01T12:00:00.000Z' },
        },
      }),
      'utf8',
    );
    writeFileSync(
      join(dataDir, 'automation-log.ndjson'),
      [
        JSON.stringify({
          seq: 1,
          ts: '2026-12-01T11:30:00.000Z',
          automationId: 'a1',
          revision: 1,
          result: 'no-match',
          reason: 'No new review requests',
        }),
        JSON.stringify({
          seq: 2,
          ts: '2026-12-01T11:45:00.000Z',
          automationId: 'a1',
          revision: 1,
          event: 'pull_request.review_requested',
          result: 'launched',
          runId: 'run-1',
          githubNumber: 2318,
          githubTitle: 'Checkout: one-page flow',
          githubUrl: 'https://github.com/org/repo/pull/2318',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('a launched run still queued carries its wait reason; a started one does not', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const store = AutomationStore.open(dataDir, { now: () => now });
    store.create({ name: 'Sample sweep', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Sweep' } }, 'sweep');
    store.appendLog({ automationId: 'sweep', revision: 1, result: 'launched', runId: 'started-run', reason: 'Started a task' });
    store.appendLog({ automationId: 'sweep', revision: 1, result: 'launched', runId: 'queued-run', reason: 'Started a task' });
    const slots = { kind: 'parallel-slot' as const, running: 2, limit: 2, scope: 'workspace' as const };
    const runs = [
      makeRun({ id: 'queued-run', status: 'queued', queueWaitReason: slots }),
      makeRun({ id: 'started-run', status: 'running', queueWaitReason: { kind: 'heavy-slot', limit: 1 } }),
    ];
    const routines = buildWorkspaceRoutines({ manager: makeManager(), goals: [], messages: [], projects: [{ projectId: 'p1', dataDir, runs }], now });
    const sweep = routines.find((routine) => routine.id === 'automation:p1:sweep');
    expect(sweep?.runs.find((run) => run.id === 'run:queued-run')).toMatchObject({ outcome: 'queued', queueWaitReason: slots });
    expect(sweep?.runs.find((run) => run.id === 'run:started-run')).not.toHaveProperty('queueWaitReason');
  });

  it('a run reads its task’s live state, a script-first launch included', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const store = AutomationStore.open(dataDir, { now: () => now });
    store.create({ name: 'Sample sweep', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Sweep' } }, 'sweep');
    store.appendLog({ automationId: 'sweep', revision: 1, result: 'launched', runId: 'agent-run', reason: 'Started a task' });
    store.appendLog({ automationId: 'sweep', revision: 1, result: 'launched', runId: 'script-run', reason: 'Started a task. The script found work.', script: { verdict: 'work', exitCode: 0, durationMs: 40, agentStarted: true } });
    const build = (status: 'queued' | 'running' | 'done') => buildWorkspaceRoutines({
      manager: makeManager(), goals: [], messages: [], now,
      projects: [{ projectId: 'p1', dataDir, runs: [makeRun({ id: 'agent-run', status }), makeRun({ id: 'script-run', status })] }],
    }).find((routine) => routine.id === 'automation:p1:sweep')?.runs.map((run) => run.outcome);
    expect(build('queued')).toEqual(['queued', 'queued']);
    expect(build('running')).toEqual(['running', 'running']);
    expect(build('done')).toEqual(['done', 'done']);
  });

  it('a finished run carries when its task finished; a running one does not', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const store = AutomationStore.open(dataDir, { now: () => now });
    store.create({ name: 'Sample sweep', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Sweep' } }, 'sweep');
    store.appendLog({ automationId: 'sweep', revision: 1, result: 'launched', runId: 'done-run', reason: 'Started a task' });
    store.appendLog({ automationId: 'sweep', revision: 1, result: 'launched', runId: 'live-run', reason: 'Started a task' });
    const runs = [
      makeRun({ id: 'done-run', status: 'done', finishedAt: '2026-12-01T11:06:00.000Z' }),
      makeRun({ id: 'live-run', status: 'running', finishedAt: '2026-12-01T11:07:00.000Z' }),
    ];
    const routines = buildWorkspaceRoutines({ manager: makeManager(), goals: [], messages: [], projects: [{ projectId: 'p1', dataDir, runs }], now });
    const sweep = routines.find((routine) => routine.id === 'automation:p1:sweep');
    expect(sweep?.runs.find((run) => run.id === 'run:done-run')).toMatchObject({ finishedAt: '2026-12-01T11:06:00.000Z' });
    expect(sweep?.runs.find((run) => run.id === 'run:live-run')).not.toHaveProperty('finishedAt');
  });

  it('a parked run is its manager’s, its own Next step ask included, and needs the user only once a chat card asks them (#3090)', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const store = AutomationStore.open(dataDir, { now: () => now });
    store.create({ name: 'Sample sweep', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Sweep' } }, 'sweep');
    for (const id of ['with-manager', 'own-card', 'chat-card', 'answered-card']) store.appendLog({ automationId: 'sweep', revision: 1, result: 'launched', runId: id, reason: 'Started a task' });
    const question = { header: 'Next step', question: 'How should the sample task go on?', options: [{ label: 'A' }, { label: 'B' }] };
    const nextStep = { requestId: 'q1', cardId: 'cezar-next-step', askedAt: now.toISOString(), questions: [question] };
    const runs = [
      makeRun({ id: 'with-manager', status: 'waiting', title: 'Sample parked task' }),
      // #3090's park: the task's own Next step card, followed by its manager.
      makeRun({ id: 'own-card', status: 'waiting', askParked: true, asks: [nextStep] } as Partial<RunRecord>),
      makeRun({ id: 'chat-card', status: 'waiting', askParked: true, asks: [nextStep] } as Partial<RunRecord>),
      makeRun({ id: 'answered-card', status: 'waiting' }),
    ];
    const card = (id: string, runId: string, extra: Partial<ManagerMessage> = {}) => ({
      id, kind: 'assistant', seq: 1, at: now.toISOString(), text: 'Sample card.', streaming: false, commands: [],
      // As postTaskEvent copies it: `about` names the task and its ask.
      ask: { about: [{ task: `p1/${runId}`, ask: 'cezar-next-step' }], questions: [question] }, ...extra,
    } as ManagerMessage);
    const routines = buildWorkspaceRoutines({
      manager: makeManager(), goals: [], messages: [], projects: [{ projectId: 'p1', dataDir, runs }], now,
      cardMessages: () => [card('c1', 'chat-card'), card('c2', 'answered-card', { askAnswer: 'A' })],
    });
    const sweep = routines.find((routine) => routine.id === 'automation:p1:sweep');
    const of = (id: string) => sweep?.runs.find((run) => run.id === `run:${id}`);
    expect(of('with-manager')).toMatchObject({ outcome: 'waiting', waitingOn: 'manager' });
    // The task's own ask (#3090's Next step card) is the manager's until cezar or the manager puts it in the chat.
    expect(of('own-card')).toMatchObject({ outcome: 'waiting', waitingOn: 'manager' });
    expect(of('chat-card')).toMatchObject({ outcome: 'waiting', waitingOn: 'you' });
    expect(of('answered-card')).toMatchObject({ outcome: 'waiting', waitingOn: 'manager' });
    expect(sweep?.week).toMatchObject({ runs: 4, running: 0, waiting: 4 });
  });

  it('a finished task run carries its result line and the fire that launched it', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const store = AutomationStore.open(dataDir, { now: () => now });
    store.create({ name: 'Sample sweep', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Sweep' } }, 'sweep');
    for (const id of ['merged-run', 'failed-run', 'posted-then-failed', 'live-run']) store.appendLog({ automationId: 'sweep', revision: 1, result: 'launched', runId: id, reason: 'Started a task' });
    const trigger = { automationId: 'sweep', automationRevision: 1, receiptId: 'r1', trigger: 'schedule' as const, occurrenceAt: '2026-12-01T05:00:00.000Z' };
    const runs = [
      makeRun({ id: 'merged-run', status: 'done', title: 'Review PR #41: sample title', automationTrigger: trigger,
        routineResults: [{ kind: 'pr-merged', at: '2026-12-01T05:20:00.000Z', url: 'https://example.test/pull/41' }] }),
      makeRun({ id: 'failed-run', status: 'failed', title: 'Review PR #42: sample title', error: 'Sample failure: CI timed out', automationTrigger: trigger }),
      makeRun({ id: 'posted-then-failed', status: 'failed', title: 'Review PR #44: sample title', error: 'Sample failure: push rejected',
        routineResults: [{ kind: 'review-posted', at: '2026-12-01T05:10:00.000Z', url: 'https://example.test/pull/44', headSha: 'a'.repeat(40) }] }),
      makeRun({ id: 'live-run', status: 'running', title: 'Review PR #43: sample title' }),
    ];
    const routines = buildWorkspaceRoutines({ manager: makeManager(), goals: [], messages: [], projects: [{ projectId: 'p1', dataDir, runs }], now });
    const sweep = routines.find((routine) => routine.id === 'automation:p1:sweep');
    const byId = (id: string) => sweep?.runs.find((run) => run.id === `run:${id}`);
    expect(byId('merged-run')).toMatchObject({ summary: 'Review PR #41: sample title', result: 'PR merged', fire: 'schedule:2026-12-01T05:00:00.000Z' });
    expect(byId('failed-run')).toMatchObject({ result: 'Sample failure: CI timed out', fire: 'schedule:2026-12-01T05:00:00.000Z' });
    // A failure leads, so a run that posted a review and then failed never reads as a success.
    expect(byId('posted-then-failed')).toMatchObject({ outcome: 'failed', result: 'Review posted, then failed: Sample failure: push rejected' });
    expect(byId('live-run')).not.toHaveProperty('result');
    expect(byId('live-run')).not.toHaveProperty('fire');
  });

  it('projects goal-linked script actions and counts empty output as nothing to do', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const store = AutomationStore.open(dataDir, { now: () => now });
    const prepare = { run: 'bash scripts/sample-audit.sh' };
    store.create({ name: 'Sample audit', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: '' }, prepare: { ...prepare, agentWhen: 'never' } }, 'audit');
    store.create({ name: 'Review samples', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Review {{script.output}}' }, prepare: { ...prepare, pins: [] } }, 'review');
    store.appendLog({ automationId: 'audit', revision: 1, result: 'nothing-to-do', reason: 'Nothing to do: the script printed nothing.',
      script: { verdict: 'nothing', durationMs: 200, exitCode: 0, agentStarted: false } });

    const goal = makeGoal({ routineRefs: [{ kind: 'automation', projectId: 'p1', automationId: 'audit', linkedAt: now.toISOString() }] });
    const routines = buildWorkspaceRoutines({ manager: makeManager(), goals: [goal], messages: [], projects: [{ projectId: 'p1', dataDir, runs: [] }], now });
    expect(routines.find(routine => routine.id === 'automation:p1:audit')).toMatchObject({
      goalId: goal.id, target: { prepareMode: 'script', scriptApprovalRequired: true }, week: { done: 0, nothing: 1 },
      runs: [{ outcome: 'nothing', destination: { label: 'Script' } }],
    });
    expect(routines.find(routine => routine.id === 'automation:p1:review')?.target).toMatchObject({ prepareMode: 'script-agent' });
    expect(routines.find(routine => routine.id === 'automation:p1:review')?.target).not.toHaveProperty('scriptApprovalRequired');
  });

  it('lists the inline steps of an automation that runs no named workflow', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const store = AutomationStore.open(dataDir, { now: () => now });
    store.create({ name: 'Sample review', kind: 'schedule', enabled: false, schedule: { type: 'daily', hour: 5 }, prepare: { run: 'echo "[]"', output: 'json' },
      task: { prompt: 'Review {{item.key}}', steps: [{ id: 'review', name: 'Review the item', prompt: '{{task}}', skill: 'sample-review' }, { id: 'test', command: 'true' }] } }, 'inline');
    store.create({ name: 'Sample sweep', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Sweep' } }, 'sweep');
    const routines = buildWorkspaceRoutines({ manager: makeManager(), goals: [], messages: [], projects: [{ projectId: 'p1', dataDir, runs: [] }], now });
    expect(routines.find((routine) => routine.id === 'automation:p1:inline')?.target).toMatchObject({
      steps: [{ id: 'review', name: 'Review the item', skill: 'sample-review' }, { id: 'test', check: true }],
    });
    expect(routines.find((routine) => routine.id === 'automation:p1:sweep')?.target).not.toHaveProperty('steps');
  });

  it('reads a combined routine across projects: its projects, its script, a replaced original and item runs elsewhere', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const store = AutomationStore.open(dataDir, { now: () => now });
    store.create({ name: 'Self-review my PRs', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Review {{item.url}}' },
      prepare: { run: 'scripts/ready-prs.sh', output: 'json', fanOut: 'items' }, projects: ['p1', 'p2'] }, 'wide');
    store.create({ name: 'Review next ready PR', kind: 'schedule', enabled: false, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Review' },
      prepare: { run: 'scripts/next.sh' }, replacedBy: { projectId: 'p1', automationId: 'wide' } }, 'old');
    store.appendLog({ automationId: 'wide', revision: 1, result: 'launched', runId: 'item-run', projectId: 'p2', itemKey: 'https://example.test/o/r/pull/3', reason: 'Started a task' });
    const itemRun = makeRun({ id: 'item-run', title: 'Self-review #3', automationTrigger: { automationId: 'wide', automationRevision: 1, receiptId: 'x', trigger: 'schedule', occurrenceAt: now.toISOString() } } as Partial<RunRecord>);
    const routines = buildWorkspaceRoutines({
      manager: makeManager({ projects: ['p1', 'p2'] }), goals: [], messages: [],
      projects: [{ projectId: 'p1', dataDir, runs: [] }, { projectId: 'p2', dataDir: join(dataDir, 'none'), runs: [itemRun] }], now,
    });
    const wide = routines.find((routine) => routine.id === 'automation:p1:wide');
    expect(wide?.target).toMatchObject({ projectIds: ['p1', 'p2'], prepareRun: 'scripts/ready-prs.sh' });
    expect(wide?.runs[0]?.destination).toMatchObject({ kind: 'task', projectId: 'p2', runId: 'item-run' });
    expect(routines.find((routine) => routine.id === 'automation:p1:old')).toMatchObject({ replacedBy: 'automation:p1:wide' });
  });

  it('puts an automation task run’s tokens on its run row, and none on a quiet check', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const store = AutomationStore.open(dataDir, { now: () => now });
    store.create({ name: 'Sample audit', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Audit' } }, 'audit');
    store.appendLog({ automationId: 'audit', revision: 1, result: 'launched', runId: 'audit-run', reason: 'Started a task' });
    store.appendLog({ automationId: 'audit', revision: 1, result: 'nothing-to-do', reason: 'Nothing new' });
    const routines = buildWorkspaceRoutines({
      manager: makeManager({ projects: ['p1'] }), goals: [], messages: [],
      projects: [{ projectId: 'p1', dataDir, runs: [makeRun({ id: 'audit-run', title: 'Sample audit run', tokensUsed: 64_000 })] }], now,
    });
    const rows = routines.find((routine) => routine.id === 'automation:p1:audit')?.runs ?? [];
    expect(rows.find((run) => run.id === 'run:audit-run')?.tokensUsed).toBe(64_000);
    expect(rows.filter((run) => run.id.startsWith('log:')).map((run) => run.tokensUsed)).toEqual([undefined]);
  });

  it('puts each job turn’s tokens on its run row, the tasks it started included', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const turn = (id: string, seq: number, extra: Partial<ManagerMessage>): ManagerMessage => ({
      id, kind: 'assistant', seq, at: new Date(now.getTime() - seq * 3_600_000).toISOString(), turn: 'job', jobId: 'j1', jobName: 'Check',
      text: `Sample turn ${id}.`, streaming: false, commands: [], ...extra,
    } as ManagerMessage);
    const routines = buildWorkspaceRoutines({
      manager: makeManager({ projects: ['p1'] }), goals: [],
      messages: [
        turn('t1', 1, { tokensUsed: 40_000, jobStartedTasks: [{ projectId: 'p1', runId: 'started' }] }),
        turn('t2', 2, { tokensUsed: 30_000 }),
        turn('t3', 3, {}),
      ],
      projects: [{ projectId: 'p1', dataDir, runs: [makeRun({ id: 'started', tokensUsed: 150_000 })] }], now,
    });
    const job = routines.find((routine) => routine.source.kind === 'manager-job');
    expect(job?.runs.map((run) => run.tokensUsed)).toEqual([190_000, 30_000, undefined]);
  });

  it('counts unique recorded results within the week across both routine sources, beyond the visible history', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const edge = '2026-11-24T12:00:00.000Z';
    const outside = '2026-11-24T11:59:59.999Z';
    const pr = 'https://github.com/org/repo/pull/42';
    const issue = 'https://github.com/org/repo/issues/12';
    const alert = 'https://github.com/org/repo/security/dependabot/7';
    const jobs: ManagerMessage[] = [
      {
        id: 'm1', kind: 'assistant', seq: 1, at: outside, turn: 'job', jobId: 'j1', jobName: 'Previous name',
        text: 'Opened a task.', streaming: false, commands: [],
        jobStartedTasks: [{ projectId: 'p1', runId: 'job-task' }, { projectId: 'p1', runId: 'other-manager' }],
      },
      {
        id: 'm2', kind: 'assistant', seq: 2, at: now.toISOString(), turn: 'job', jobId: 'j1', jobName: 'Check #2318',
        text: 'Fixed eight issues. See [[task:p1/chat-reference]].', streaming: false, commands: [], manual: true,
        sourceTasks: [{ projectId: 'p1', runId: 'chat-reference' }],
      },
    ];
    const successLog = { automationId: 'a1', revision: 1, ts: outside, result: 'launched', runId: 'run-1', receiptId: 'r1' };
    const logs = [
      { ...successLog, seq: 1 },
      { ...successLog, seq: 2, ts: edge },
      { ...successLog, seq: 3, automationId: 'a2' },
      { ...successLog, seq: 4, ts: edge, result: 'duplicate', runId: 'chat-reference' },
      ...Array.from({ length: 41 }, (_, i) => ({ ...successLog, seq: i + 5, ts: edge, receiptId: `r${i + 2}`, runId: `quiet-${i}` })),
      { ...successLog, seq: 46, ts: edge, result: 'error', runId: undefined, reason: 'GitHub unavailable' },
    ];
    writeFileSync(join(dataDir, 'automation-log.ndjson'), logs.map((log) => JSON.stringify(log)).join('\n'));
    const projects = [{ projectId: 'p1', dataDir, runs: [
      makeRun({
        createdAt: '2026-11-23T12:00:00.000Z', pullRequestUrl: pr,
        prEnded: { number: 42, state: 'merged', at: edge },
        automation: { automationId: 'a1', automationRevision: 1, receiptId: 'r1', event: 'pull_request.review_requested', githubUrl: pr },
        routineResults: [
          { kind: 'issue-fixed', at: edge, url: issue },
          { kind: 'issue-fixed', at: outside, url: 'https://github.com/org/repo/issues/11' },
          { kind: 'alert-handled', at: '2026-12-01T12:00:00.001Z', url: alert },
        ],
      }),
      makeRun({
        id: 'job-task', createdAt: '2026-11-23T12:00:00.000Z', startedByManager: { id: 'm1', name: 'Delivery' },
        routineResults: [{ kind: 'issue-fixed', at: edge, url: issue + '#event' }, { kind: 'alert-handled', at: edge, url: alert }],
        referencedPullRequestUrl: pr, prEnded: { number: 42, state: 'merged', at: edge },
      }),
      ...['chat-reference', 'other-manager'].map((id) => makeRun({
        id, createdAt: outside, startedByManager: { id: id === 'other-manager' ? 'm2' : 'm1', name: 'Manager' },
        routineResults: [{ kind: 'issue-fixed', at: edge, url: 'https://github.com/org/repo/issues/404' }],
      })),
    ] }];
    const onRuns = vi.fn();
    const [job, automation, unrelated] = buildWorkspaceRoutines({ manager: makeManager(), goals: [makeGoal()], messages: jobs, projects, now, onRuns });

    expect(job?.runs.map(({ id, manual }) => [id, manual])).toEqual([['m2', true], ['m1', undefined]]);
    expect(job?.week).toMatchObject({ runs: 1, done: 1, results: [{ kind: 'issue-fixed', at: edge, url: issue }, { kind: 'alert-handled', at: edge, url: alert }] });
    expect(automation?.week).toMatchObject({ runs: 44, failed: 1, results: [{ kind: 'issue-fixed', at: edge, url: issue }, { kind: 'pr-merged', at: edge, url: pr }] });
    expect(unrelated?.week.results).toBeUndefined();
    expect(automation?.runs).toHaveLength(20);
    expect(automation?.runs.some((run) => run.destination.runId === 'run-1')).toBe(false);
    expect(onRuns.mock.calls[1]?.[1]).toHaveLength(45);

    const latest = buildWorkspaceRoutines({ manager: makeManager(), goals: [makeGoal()], messages: jobs, projects, now, latestEnabledOnly: true });
    expect(latest.map((routine) => [routine.runs.length, routine.week.results])).toEqual([[1, undefined], [1, undefined]]);
    expect(latest[1]?.runs[0]?.outcome).toBe('failed');
  });

  it('marks a job run queued by Run now, and a schedule launched by hand, as manual', () => {
    const job = (id: string, seq: number, manual: boolean): ManagerMessage => ({
      id, seq, at: `2026-12-01T11:0${seq}:00.000Z`, kind: 'assistant', turn: 'job', jobName: 'Check #2318',
      text: 'ok', streaming: false, commands: [], ...(manual ? { manual: true } : {}),
    });
    const run = makeRun({ automationTrigger: { automationId: 'a1', automationRevision: 1, receiptId: 'r1', trigger: 'manual', occurrenceAt: '2026-12-01T09:00:00.000Z' } });
    const routines = buildWorkspaceRoutines({
      manager: makeManager(),
      goals: [],
      messages: [job('m1', 1, false), job('m2', 2, true)],
      projects: [{ projectId: 'p1', dataDir, runs: [run] }],
      now: new Date('2026-12-01T12:00:00.000Z'),
    });
    expect(routines.find((r) => r.id === 'job:j1')?.runs.map((r) => [r.id, r.manual === true])).toEqual([['m2', true], ['m1', false]]);
    const auto = routines.find((r) => r.id === 'automation:p1:a1');
    expect(auto?.runs.find((r) => r.destination.runId === 'run-1')?.manual).toBe(true);
  });

  it('unifies manager jobs and project automations with outcomes, destinations, and goal filtering', () => {
    const manager = makeManager();
    const goal = makeGoal();
    const messages: ManagerMessage[] = [
      {
        id: 'msg-1',
        seq: 0,
        at: '2026-12-01T11:00:00.000Z',
        kind: 'assistant',
        turn: 'job',
        jobName: 'Check #2318',
        text: 'All 14 checks pass on [[pr:p1/2318]].',
        streaming: false,
        commands: [],
      },
    ];
    const run = makeRun();

    const all = buildWorkspaceRoutines({
      manager,
      goals: [goal],
      messages,
      projects: [{ projectId: 'p1', dataDir, runs: [run] }],
      now: new Date('2026-12-01T12:00:00.000Z'),
    });

    expect(all).toHaveLength(3);

    const jobRoutine = all.find((r) => r.id === 'job:j1');
    expect(jobRoutine).toBeDefined();
    expect(jobRoutine?.goalId).toBe('checkout');
    expect(jobRoutine?.trigger).toEqual({ kind: 'interval', everyMinutes: 60, label: 'Every hour' });
    expect(jobRoutine?.target.kind).toBe('ask-manager');
    expect(jobRoutine?.runs[0]?.outcome).toBe('done');
    expect(jobRoutine?.runs[0]?.destination.kind).toBe('message');
    expect(jobRoutine?.runs[0]?.destination.messageId).toBe('msg-1');
    expect(jobRoutine?.runs[0]?.destination.refs).toEqual([
      { kind: 'pr', label: '#2318', projectId: 'p1', number: 2318 },
    ]);
    expect(jobRoutine?.runs[0]).not.toHaveProperty('manual');

    const autoRoutine = all.find((r) => r.id === 'automation:p1:a1');
    expect(autoRoutine).toBeDefined();
    expect(autoRoutine?.goalId).toBe('checkout');
    expect(autoRoutine?.reportMode).toBe('failure');
    expect(autoRoutine?.runs).toHaveLength(2);
    expect(autoRoutine?.runs[0]?.outcome).toBe('done');
    expect(autoRoutine?.runs[0]?.destination.kind).toBe('task');
    expect(autoRoutine?.runs[0]?.destination.runId).toBe('run-1');
    expect(autoRoutine?.runs[0]?.destination.refs?.[0]).toMatchObject({ kind: 'pr', number: 2318 });
    expect(autoRoutine?.runs[1]?.outcome).toBe('nothing');
    expect(autoRoutine?.week).toMatchObject({ runs: 2, done: 1, nothing: 1, failed: 0 });

    const unlinked = buildWorkspaceRoutines({
      manager,
      goals: [goal],
      messages,
      projects: [{ projectId: 'p1', dataDir, runs: [run] }],
      now: new Date('2026-12-01T12:00:00.000Z'),
      filterGoalId: '__workspace',
    });
    expect(unlinked.map((r) => r.id)).toEqual(['automation:p1:a2']);
    expect(unlinked[0]?.trigger.label).toBe('Every day at 02:00');
  });

  it('a poll every 15 minutes keeps its real run listed; repeat already-handled reads fold to one quiet entry', () => {
    // seq 2 launched run-1; then 40 ticks, each a no-match plus the old per-tick duplicate of PR #16.
    const lines = readFileSync(join(dataDir, 'automation-log.ndjson'), 'utf8').trim().split('\n');
    let seq = 2;
    for (let tick = 0; tick < 40; tick++) {
      const ts = new Date(Date.parse('2026-12-01T11:46:00.000Z') + tick * 60_000).toISOString();
      lines.push(JSON.stringify({ seq: ++seq, ts, automationId: 'a1', revision: 1, result: 'no-match', reason: 'Scheduled check completed.' }));
      lines.push(JSON.stringify({ seq: ++seq, ts, automationId: 'a1', revision: 1, event: 'pull_request.review_requested', result: 'duplicate', reason: 'A durable receipt already exists for this automation and event.', githubNumber: 16, githubUrl: 'https://github.com/org/repo/pull/16' }));
    }
    lines.push(JSON.stringify({ seq: ++seq, ts: '2026-12-01T12:30:00.000Z', automationId: 'a1', revision: 1, result: 'skipped', reason: 'An earlier run is still queued.' }));
    writeFileSync(join(dataDir, 'automation-log.ndjson'), `${lines.join('\n')}\n`, 'utf8');

    const [routine] = buildWorkspaceRoutines({
      manager: makeManager(),
      goals: [],
      messages: [],
      projects: [{ projectId: 'p1', dataDir, runs: [makeRun()] }],
      now: new Date('2026-12-01T13:00:00.000Z'),
    }).filter((r) => r.id === 'automation:p1:a1');

    // A skip without a task is quiet, in plain words.
    expect(routine?.runs[0]).toMatchObject({ outcome: 'nothing', summary: 'Skipped: An earlier run is still queued.' });
    const handled = routine?.runs.filter((run) => run.summary === 'Already handled') ?? [];
    expect(handled).toHaveLength(1);
    expect(handled[0]?.destination).toMatchObject({ kind: 'pr', number: 16 });
    expect(JSON.stringify(routine?.runs)).not.toMatch(/durable receipt/i);
    // The launched run stays listed behind the 20 newest quiet entries.
    expect(routine?.runs.some((run) => run.destination.runId === 'run-1')).toBe(true);
    // 41 no-match + 1 handled + 1 skip quiet; 1 did something.
    expect(routine?.week).toMatchObject({ runs: 44, done: 1, nothing: 43, cancelled: 0 });
  });

  it('resolves effective merge proposals mode and task states for a goal', () => {
    const manager = makeManager({ mergeProposals: 'chip' });
    const inheritGoal = makeGoal({ settings: { mergeProposals: 'inherit' } });
    const offGoal = makeGoal({ settings: { mergeProposals: 'off' } });

    expect(effectiveMergeProposals(manager, inheritGoal)).toBe('chip');
    expect(effectiveMergeProposals(manager, offGoal)).toBe('off');
    expect(effectiveMergeProposals(makeManager(), makeGoal())).toBe('card');

    const idleRun = makeRun({
      id: 'run-idle',
      status: 'waiting',
      idleClosedAt: '2026-10-28T09:00:00.000Z',
    });
    const goalWithTasks = makeGoal({
      taskRefs: [{ projectId: 'p1', runId: 'run-idle', linkedAt: '2026-12-01T09:00:00.000Z' }],
    });
    const resolved = resolveGoalTasks(goalWithTasks, new Map([['p1', new Map([['run-idle', idleRun]])]]));
    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.taskState).toBe('closed_after_inactivity');
  });

  it('carries a queued run’s wait reason, and only while it is queued', () => {
    const goal = makeGoal({
      taskRefs: [
        { projectId: 'p1', runId: 'waiting', linkedAt: '2026-12-01T09:00:00.000Z' },
        { projectId: 'p1', runId: 'started', linkedAt: '2026-12-01T09:00:00.000Z' },
      ],
    });
    const slots = { kind: 'parallel-slot' as const, running: 2, limit: 2, scope: 'workspace' as const };
    const runs = new Map([['p1', new Map([
      ['waiting', makeRun({ id: 'waiting', status: 'queued', queueWaitReason: slots })],
      // A running check's heavy-slot wait is not a queue reason for the goal.
      ['started', makeRun({ id: 'started', status: 'running', queueWaitReason: { kind: 'heavy-slot', limit: 1 } })],
    ])]]);
    const resolved = resolveGoalTasks(goal, runs);
    expect(resolved.find((task) => task.runId === 'waiting')?.queueWaitReason).toEqual(slots);
    expect(resolved.find((task) => task.runId === 'started')).not.toHaveProperty('queueWaitReason');
  });

  it('marks an archived run, so the new view’s branch list can put it away (item-879fef)', () => {
    const goal = makeGoal({
      taskRefs: [
        { projectId: 'p1', runId: 'kept', linkedAt: '2026-12-01T09:00:00.000Z' },
        { projectId: 'p1', runId: 'shelved', linkedAt: '2026-12-01T09:00:00.000Z' },
      ],
    });
    const runs = new Map([['p1', new Map([['kept', makeRun({ id: 'kept' })], ['shelved', makeRun({ id: 'shelved', archived: true })]])]]);
    const resolved = resolveGoalTasks(goal, runs);
    expect(resolved.find((task) => task.runId === 'kept')).not.toHaveProperty('archived');
    expect(resolved.find((task) => task.runId === 'shelved')?.archived).toBe(true);
  });

  it('a goal routine with no saved report reads as summary; a saved choice stands (#uc=goal-routines)', () => {
    const def = (report?: AutomationDefinition['report']) => ({ id: 'a', name: 'A', ...(report ? { report } : {}) }) as AutomationDefinition;
    expect(automationReportMode(def(), true)).toBe('every');
    expect(automationReportMode(def(), false)).toBe('silent');
    expect(automationReportMode(def({ managerId: 'm1', mode: 'none' }), true)).toBe('silent');
    expect(automationReportMode(def({ managerId: 'm1', mode: 'notify-on-failure' }), true)).toBe('failure');
  });
});

describe('a task lands on a merged owned PR or an explicit landing', () => {
  it('uses a merged owned PR or an explicit landing as evidence', () => {
    expect(taskWorkLandedAt(makeRun())).toBeUndefined();
    expect(taskWorkLandedAt(makeRun({ status: 'running' }))).toBeUndefined();
    expect(taskWorkLandedAt(makeRun({ status: 'cancelled' }))).toBeUndefined();
    const opened = { pullRequestUrl: 'https://github.com/o/r/pull/7' };
    expect(taskWorkLandedAt(makeRun(opened))).toBeUndefined();
    expect(taskWorkLandedAt(makeRun({ ...opened, prEnded: { number: 7, state: 'closed', at: '2026-12-01T10:00:00.000Z' } }))).toBeUndefined();
    expect(taskWorkLandedAt(makeRun({ ...opened, prEnded: { number: 7, state: 'merged', at: '2026-12-01T10:00:00.000Z' } }))).toBe('2026-12-01T10:00:00.000Z');
    expect(taskWorkLandedAt(makeRun({ prRefs: [{ number: 7, url: 'https://github.com/o/r/pull/7', origin: 'marker' }] } as Partial<RunRecord>))).toBeUndefined();
    expect(taskWorkLandedAt(makeRun({ status: 'waiting', landing: { status: 'landed', at: '2026-12-01T11:00:00.000Z' } } as Partial<RunRecord>))).toBe('2026-12-01T11:00:00.000Z');
  });

});

describe('a goal task names its live pull request', () => {
  it('skips the PR closed unmerged when the task has another one', () => {
    const goal = {
      id: 'g1', managerId: 'm1', title: 'Ship', kind: 'once', status: 'active', routineRefs: [],
      taskRefs: [{ projectId: 'p1', runId: 'lead', linkedAt: '2026-12-01T00:00:00.000Z' }],
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    } satisfies Goal;
    const lead = makeRun({
      id: 'lead',
      prRefs: [
        { number: 2597, url: 'https://github.com/o/r/pull/2597', origin: 'created', at: '2026-12-01T00:00:00.000Z' },
        { number: 2616, url: 'https://github.com/o/r/pull/2616', origin: 'marker', at: '2026-12-01T00:00:00.000Z' },
      ],
      prEnded: { number: 2597, state: 'closed', at: '2026-12-01T01:00:00.000Z' },
    } as Partial<RunRecord>);
    expect(resolveGoalTasks(goal, new Map([['p1', new Map([['lead', lead]])]]))[0]).toMatchObject({ prNumber: 2616 });
  });

  it('a lead that opened a second PR after its first merged keeps the first as earlierPrs; its dispatched child gets none', () => {
    const goal = {
      id: 'g1', managerId: 'm1', title: 'Ship', kind: 'once', status: 'active', routineRefs: [],
      taskRefs: [
        { projectId: 'p1', runId: 'lead', linkedAt: '2026-12-01T00:00:00.000Z' },
        { projectId: 'p1', runId: 'child', linkedAt: '2026-12-02T00:00:00.000Z' },
      ],
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    } satisfies Goal;
    const lead = makeRun({
      id: 'lead',
      prRefs: [
        { number: 31, url: 'https://github.com/o/r/pull/31', origin: 'created', at: '2026-12-01T00:00:00.000Z' },
        { number: 35, url: 'https://github.com/o/r/pull/35', origin: 'created', at: '2026-12-02T00:00:00.000Z' },
      ],
      prEnded: { number: 31, state: 'merged', at: '2026-12-01T01:00:00.000Z' },
    } as Partial<RunRecord>);
    const child = makeRun({
      id: 'child',
      dispatch: { parentRunId: 'lead' },
      prRefs: [
        { number: 33, url: 'https://github.com/o/r/pull/33', origin: 'created', at: '2026-12-01T12:00:00.000Z' },
        { number: 34, url: 'https://github.com/o/r/pull/34', origin: 'created', at: '2026-12-02T12:00:00.000Z' },
      ],
    } as Partial<RunRecord>);
    const tasks = resolveGoalTasks(goal, new Map([['p1', new Map([['lead', lead], ['child', child]])]]));
    const leadEntry = tasks.find((task) => task.runId === 'lead')!;
    const childEntry = tasks.find((task) => task.runId === 'child')!;
    expect(leadEntry).toMatchObject({ prNumber: 35, earlierPrs: [{ number: 31, url: 'https://github.com/o/r/pull/31', status: 'merged' }] });
    expect(childEntry.leadRunId).toBe('lead');
    expect(childEntry.earlierPrs).toBeUndefined();
  });
});

describe('a goal\'s tasks', () => {
  const tree = { rootRunId: 'lead', parentRunId: 'lead' };
  const goal = {
    id: 'g1', managerId: 'm1', title: 'Ship', kind: 'once', status: 'active', routineRefs: [],
    taskRefs: [
      { projectId: 'p1', runId: 'lead', linkedAt: '2026-12-01T00:00:00.000Z' },
      { projectId: 'p1', runId: 'own', linkedAt: '2026-12-01T00:00:00.000Z' },
    ],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  } satisfies Goal;
  const runs = new Map([['p1', new Map([
    ['lead', makeRun({ id: 'lead' })],
    ['own', makeRun({ id: 'own', dispatch: tree } as Partial<RunRecord>)],
    ['kid', makeRun({ id: 'kid', status: 'running', dispatch: tree } as Partial<RunRecord>)],
  ])]]);

  it('counts the same tasks the rail shows', () => {
    const manager = { id: 'm1' } as Manager;
    const goalsStore = { memoryCount: () => 0, allMessages: () => [] } as unknown as Parameters<typeof summarizeGoal>[2];
    expect(summarizeGoal(manager, goal, goalsStore, runs)).toMatchObject({ taskCount: 2, activeTaskCount: 0 });
  });

  it('reports hasBranchChanges from diffStat and readOnly without emitting undefined', () => {
    const branchGoal: Goal = {
      ...goal,
      taskRefs: [
        { projectId: 'p1', runId: 'changed', linkedAt: '2026-12-01T00:00:00.000Z' },
        { projectId: 'p1', runId: 'empty', linkedAt: '2026-12-01T00:00:00.000Z' },
        { projectId: 'p1', runId: 'ro', linkedAt: '2026-12-01T00:00:00.000Z' },
        { projectId: 'p1', runId: 'pending', linkedAt: '2026-12-01T00:00:00.000Z' },
      ],
    };
    const branchRuns = new Map([['p1', new Map([
      ['changed', makeRun({ id: 'changed', branch: 'cez/changed', diffStat: { files: 2, adds: 10, dels: 1 } })],
      ['empty', makeRun({ id: 'empty', branch: 'cez/empty', workflow: 'review-pr', diffStat: { files: 0, adds: 0, dels: 0 } })],
      ['ro', makeRun({ id: 'ro', branch: 'cez/ro', readOnly: true })],
      ['pending', makeRun({ id: 'pending', branch: 'cez/pending', status: 'running' })],
    ])]]);
    const resolved = resolveGoalTasks(branchGoal, branchRuns);
    const byId = new Map(resolved.map((entry) => [entry.runId, entry]));
    expect(byId.get('changed')?.hasBranchChanges).toBe(true);
    expect(byId.get('empty')?.hasBranchChanges).toBe(false);
    expect(byId.get('ro')?.hasBranchChanges).toBe(false);
    expect('hasBranchChanges' in byId.get('pending')!).toBe(false);
  });

  it('reports hasWorktree only for live non-read-only isolated worktrees without emitting undefined', () => {
    const existingDir = mkdtempSync(join(tmpdir(), 'cez-wt-test-'));
    try {
      const wtGoal: Goal = {
        ...goal,
        taskRefs: [
          { projectId: 'p1', runId: 'live', linkedAt: '2026-12-01T00:00:00.000Z' },
          { projectId: 'p1', runId: 'detached', linkedAt: '2026-12-01T00:00:00.000Z' },
          { projectId: 'p1', runId: 'reclaimed', linkedAt: '2026-12-01T00:00:00.000Z' },
          { projectId: 'p1', runId: 'ro', linkedAt: '2026-12-01T00:00:00.000Z' },
          { projectId: 'p1', runId: 'inplace', linkedAt: '2026-12-01T00:00:00.000Z' },
          { projectId: 'p1', runId: 'gone', linkedAt: '2026-12-01T00:00:00.000Z' },
          { projectId: 'p1', runId: 'unchecked', linkedAt: '2026-12-01T00:00:00.000Z' },
        ],
      };
      const wtRuns = new Map([['p1', new Map([
        ['live', makeFixRun({ id: 'live', branch: 'sandbox/main', worktreePath: '/wt/live', diffStat: { files: 0, adds: 0, dels: 0 } })],
        // Checked worktree absent from source.branches (e.g. detached HEAD) but still present on disk.
        ['detached', makeFixRun({ id: 'detached', branch: 'sandbox/detached', worktreePath: existingDir, diffStat: { files: 0, adds: 0, dels: 0 } })],
        ['reclaimed', makeFixRun({ id: 'reclaimed', branch: 'cez/old', worktreePath: '/wt/reclaimed', worktreeReclaimedAt: '2026-12-02T00:00:00.000Z', diffStat: { files: 0, adds: 0, dels: 0 } })],
        ['ro', makeFixRun({ id: 'ro', branch: 'cez/ro', worktreePath: '/wt/ro', readOnly: true })],
        ['inplace', makeFixRun({ id: 'inplace', branch: 'main', worktree: false, worktreePath: existingDir })],
        ['gone', makeFixRun({ id: 'gone', branch: 'cez/gone', worktreePath: '/wt/does-not-exist-anywhere', diffStat: { files: 0, adds: 0, dels: 0 } })],
        ['unchecked', makeFixRun({ id: 'unchecked', branch: 'cez/unchecked', worktreePath: '/wt/other-goal', diffStat: { files: 0, adds: 0, dels: 0 } })],
      ])]]);
      const context = new Map([['p1', {
        root: '/repo',
        branches: new Map([['/wt/live', 'sandbox/main']]),
        checkedWorktrees: new Set(['/wt/live', existingDir, '/wt/does-not-exist-anywhere']),
      }]]);
      const resolved = resolveGoalTasks(wtGoal, wtRuns, context);
      const byId = new Map(resolved.map((entry) => [entry.runId, entry]));
      expect(byId.get('live')).toMatchObject({ branch: 'sandbox/main', hasBranchChanges: false, hasWorktree: true });
      expect(byId.get('detached')?.hasWorktree).toBe(true);
      expect('hasWorktree' in byId.get('reclaimed')!).toBe(false);
      expect('hasWorktree' in byId.get('ro')!).toBe(false);
      expect('hasWorktree' in byId.get('inplace')!).toBe(false);
      expect('hasWorktree' in byId.get('gone')!).toBe(false);
      expect(byId.get('unchecked')?.hasWorktree).toBe(true);
    } finally {
      rmSync(existingDir, { recursive: true, force: true });
    }
  });
});

describe('R1: the user message that started a goal task (spec 2026-12-17-goal-checklist-removal)', () => {
  const at = '2026-12-01T00:00:00.000Z';
  const goalOf = (taskRefs: Goal['taskRefs']): Goal => ({
    id: 'g1', managerId: 'm1', title: 'Ship', kind: 'once', status: 'active', routineRefs: [], taskRefs, createdAt: at, updatedAt: at,
  });
  const user = (id: string) => ({ id, seq: 0, at, kind: 'user', text: 'Please fix it', sourceTasks: [] }) as unknown as ManagerMessage;
  const reply = (id: string, runIds: string[]) => ({
    id, seq: 0, at, kind: 'assistant', turn: 'chat', text: 'Started.', sourceTasks: [], streaming: false, commands: [],
    startedTasks: runIds.map((runId) => ({ projectId: 'p1', runId, title: runId })),
  }) as unknown as ManagerMessage;
  const runsOf = (...runs: RunRecord[]) => new Map([['p1', new Map(runs.map((run) => [run.id, run]))]]);

  it('links one task, and several tasks, to the stored message ids', () => {
    const goal = goalOf([
      { projectId: 'p1', runId: 'a', linkedAt: at, fromMessageIds: ['u1'] },
      { projectId: 'p1', runId: 'b', linkedAt: at, fromMessageIds: ['u2'] },
      { projectId: 'p1', runId: 'c', linkedAt: at, fromMessageIds: ['u2'] },
    ]);
    const tasks = resolveGoalTasks(goal, runsOf(makeRun({ id: 'a' }), makeRun({ id: 'b' }), makeRun({ id: 'c' })));
    expect(Object.fromEntries(tasks.map((task) => [task.runId, task.fromMessageIds]))).toEqual({ a: ['u1'], b: ['u2'], c: ['u2'] });
  });

  it('falls back to an old chat: a burst of user messages links its tasks once, to the last of them', () => {
    const messages = [user('u1'), user('u2'), reply('a1', ['a', 'b']), reply('a2', ['c']), user('u3'), reply('a3', ['d'])];
    expect(goalTaskMessageIndex(messages)).toEqual(new Map([['p1/a', 'u2'], ['p1/b', 'u2'], ['p1/c', 'u2'], ['p1/d', 'u3']]));
    const goal = goalOf(['a', 'd'].map((runId) => ({ projectId: 'p1', runId, linkedAt: at })));
    const tasks = resolveGoalTasks(goal, runsOf(makeRun({ id: 'a' }), makeRun({ id: 'd' })), undefined, [], undefined, messages);
    expect(tasks.map((task) => task.fromMessageIds)).toEqual([['u2'], ['u3']]);
  });

  it('gives no message to a task no reply started, or to a dispatched child', () => {
    const messages = [user('u1'), reply('a1', ['kid'])];
    const goal = goalOf([
      { projectId: 'p1', runId: 'lead', linkedAt: at },
      { projectId: 'p1', runId: 'kid', linkedAt: at, fromMessageIds: ['u1'] },
    ]);
    const tasks = resolveGoalTasks(goal, runsOf(
      makeRun({ id: 'lead' }),
      makeRun({ id: 'kid', dispatch: { rootRunId: 'lead', parentRunId: 'lead' } } as Partial<RunRecord>),
    ), undefined, [], undefined, messages);
    expect(tasks.find((task) => task.runId === 'lead')).not.toHaveProperty('fromMessageIds');
    expect(tasks.find((task) => task.runId === 'kid')).toMatchObject({ leadRunId: 'lead' });
    expect(tasks.find((task) => task.runId === 'kid')).not.toHaveProperty('fromMessageIds');
  });
});
