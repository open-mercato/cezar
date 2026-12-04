import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  githubReviewPrRef, githubReviewThreadsSchema, managerMessagesResponseSchema, questionsResponseSchema,
  runRecordSchema, type ManagerMessage, type TaskAskRecord,
} from '@open-mercato/cezar-contract';
import { GoalsStore } from '../managers/goals-store.ts';
import { ManagerStore } from '../managers/store.ts';
import { RunStore } from '../runs/store.ts';
import { registerProject } from '../workspace/projects.ts';
import type { RunManager } from '../workflows/run.ts';
import { fetchGithubRefStatus } from './forge/github.ts';
import { reportPrClosed } from './forge/pr-closed.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

const pr = 'https://github.com/acme/widget/pull/42';
const otherPr = 'https://github.com/fork/widget/pull/42';
const at = new Date(Date.now() - 60_000).toISOString();
const preview = { kind: 'review' as const, prUrl: pr, body: 'Draft bytes\n  with indentation.\n' };
const questions = [{ header: 'Review', question: 'Send this review?', options: [{ label: 'Post review' }, { label: 'Discard review' }] }];
const closed = { reason: 'pr-ended', detail: 'PR #42 merged' };

describe('review proposals on normal reads', () => {
  let root: string;
  let store: RunStore;
  let managerStore: ManagerStore;
  let goalsStore: GoalsStore;
  let app: ReturnType<typeof createApp>;
  let manager: RunManager;
  let disposals: Array<() => void>;

  function answer(state: string, url = pr) {
    writeFileSync(join(root, 'forge.json'), JSON.stringify({ state, url }));
  }

  beforeEach(() => {
    root = mkdtempSync(join(realpathSync(tmpdir()), 'cez-review-question-'));
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const root = path.dirname(__dirname);
fs.appendFileSync(path.join(root, 'gh.log'), JSON.stringify(args) + '\\n');
const reply = JSON.parse(fs.readFileSync(path.join(root, 'forge.json'), 'utf8'));
if (reply.state === 'FAIL' || args[0] !== 'api' || args[1] !== 'graphql') process.exit(1);
const query = args.find(arg => arg.startsWith('query='));
if (!query?.startsWith('query=query') || query.includes('mutation')) process.exit(1);
if (query.includes('reviewThreads(')) {
  console.error('gh: Resource not accessible by integration');
  process.exit(1);
}
process.stdout.write(JSON.stringify({ data: { repository: {
  r0: { __typename: 'PullRequest', url: reply.url, state: reply.state },
} } }));
`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    vi.stubEnv('CEZ_HOME', join(root, 'home'));
    vi.stubEnv('CEZ_DRY_RUN', '1');
    vi.stubEnv('CEZ_TRIAL', '1');
    vi.stubEnv('CEZ_MANAGERS', '1');
    vi.stubEnv('CEZ_TELEMETRY', '0');
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/widget.git'], { cwd: root });
    execFileSync('git', ['remote', 'add', 'fork', 'https://github.com/fork/widget.git'], { cwd: root });
    store = RunStore.open(join(root, '.ai/cezar'));
    managerStore = new ManagerStore();
    goalsStore = new GoalsStore();
    managerStore.mutate(() => [{
      id: 'manager', name: 'Reviews', instructions: 'Review', avatar: 0, projects: ['project'],
      cronMinutes: 0, jobs: [], createdAt: at, updatedAt: at,
    }]);
    manager = { sendMessage: vi.fn(), continueRun: vi.fn(), isActive: () => false } as unknown as RunManager;
    disposals = [];
    app = createApp({ repoRoot: root, bootProjectId: 'project', store, manager, version: 'test',
      onDispose: (dispose) => disposals.push(dispose) });
  });

  afterEach(() => {
    for (const dispose of disposals.reverse()) dispose();
    store.flush();
    rmSync(root, { force: true, recursive: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function task(url = pr) {
    const run = store.createRun({ title: 'Review PR', task: 'Review PR', workflow: 'review-pr', steps: [] });
    store.updateRun(run.id, { status: 'waiting', referencedPullRequestUrl: url });
    store.recordTaskAsk(run.id, { requestId: 'draft', askedAt: at, questions, about: [{ pr: 42 }],
      preview: { ...preview, prUrl: url } } as TaskAskRecord);
    store.flush();
    return run.id;
  }

  function message(id: string, overrides: Partial<Extract<ManagerMessage, { kind: 'assistant' }>> = {}): ManagerMessage {
    return { kind: 'assistant', id, seq: 1, at, text: '', turn: 'chat', streaming: false, commands: [],
      ask: { about: [{ pr: 42 }], questions, preview }, ...overrides };
  }

  async function get<T>(path: string, schema: { parse(value: unknown): T }): Promise<T> {
    const response = await apiRequest(app, `/api/v1${path}`);
    expect(response.status).toBe(200);
    return schema.parse(await response.json());
  }

  function assertReadOnly() {
    const calls = readFileSync(join(root, 'gh.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[]);
    expect(calls.length).toBeGreaterThan(0);
    for (const args of calls) {
      expect(args.slice(0, 2)).toEqual(['api', 'graphql']);
      expect(args).not.toContain('--method');
      expect(args.find((arg) => arg.startsWith('query='))).toMatch(/^query=query/);
      expect(args.join(' ')).not.toContain('mutation');
    }
    expect(manager.sendMessage).not.toHaveBeenCalled();
    expect(manager.continueRun).not.toHaveBeenCalled();
  }

  it('withdraws a merged review from an already-open task and both chat scopes, preserving drafts', async () => {
    const id = task();
    const goal = goalsStore.create('manager', { title: 'Review work', projects: ['project'] }, at);
    const workspace = '/workspace/managers/manager/messages';
    const goalPath = `/workspace/managers/manager/goals/${goal.id}/messages`;
    const runPath = `/p/project/runs/${id}`;
    managerStore.persistMessage('manager', message('review'));
    goalsStore.persistMessage('manager', goal.id, message('review'));
    answer('OPEN');
    expect((await get(runPath, runRecordSchema)).asks?.[0]).not.toHaveProperty('closed');
    expect(await get(`${runPath}/review-threads`, githubReviewThreadsSchema)).toEqual({ available: false, reason: 'gh: Resource not accessible by integration' });
    expect((await get(workspace, managerMessagesResponseSchema)).messages[0]).not.toHaveProperty('askClosed');
    expect((await get(goalPath, managerMessagesResponseSchema)).messages[0]).not.toHaveProperty('askClosed');

    answer('MERGED');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    expect((await get(runPath, runRecordSchema)).asks?.[0]).toMatchObject({ closed, preview });
    expect((await get(workspace, managerMessagesResponseSchema)).messages[0]).toMatchObject({ askClosed: closed, ask: { preview } });
    expect((await get(goalPath, managerMessagesResponseSchema)).messages[0]).toMatchObject({ askClosed: closed, ask: { preview } });
    const again = (await get(runPath, runRecordSchema)).asks?.[0]?.closed;
    expect(again).toEqual(store.getRun(id)?.asks?.[0]?.closed);
    store.flush();
    expect(JSON.parse(readFileSync(join(root, '.ai/cezar/runs.json'), 'utf8'))[0].asks[0].preview.body).toBe(preview.body);
    const events = readFileSync(join(root, '.ai/cezar/runs', `${id}.ndjson`), 'utf8');
    expect(events.match(/"type":"ask.closed"/g)).toHaveLength(1);
    expect((await get('/workspace/questions', questionsResponseSchema)).open).toEqual([]);
    assertReadOnly();
  });

  it('reconciles an initially closed PR from the inbox without closing a fork PR or a posting receipt', async () => {
    const id = task();
    const fork = task(otherPr);
    const posting = task();
    managerStore.persistMessage('manager', message('posting', {
      askAnswer: 'Post selected',
      reviewPublishReceipt: { status: 'posting', action: 'approve', prNumber: 42, commentCount: 0,
        includesBody: true, attemptId: '4623b480-1cc0-44bc-9d6d-c69174576a7b', startedAt: at,
        taskQuestionKey: `r:project:${posting}:draft` },
    }));
    answer('CLOSED');
    // The historical number-only signal cannot distinguish origin and fork, or detect receipts.
    reportPrClosed(root, 42, 'closed');
    const inbox = await get('/workspace/questions', questionsResponseSchema);
    expect(inbox.closed).toEqual(expect.arrayContaining([expect.objectContaining({
      key: `r:project:${id}:draft`, closed: { reason: 'pr-ended', at: expect.any(String), detail: 'PR #42 closed' },
    })]));
    expect(inbox.open.map((item) => item.key).sort()).toEqual([`r:project:${fork}:draft`, `r:project:${posting}:draft`].sort());
    expect(managerStore.message('manager', 'posting')).toMatchObject({ reviewPublishReceipt: { status: 'posting' } });
    assertReadOnly();
  });

  it.each(['FAIL', 'UNKNOWN', 'OPEN'])('keeps the proposal on a %s lookup after a stale closed result', async (state) => {
    answer('CLOSED');
    const target = githubReviewPrRef(pr)!;
    expect(await fetchGithubRefStatus(root, { prs: [42] }, target)).toMatchObject({ available: true, prs: { 42: 'closed' } });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    answer(state);
    const id = task();
    const ask = (await get(`/p/project/runs/${id}`, runRecordSchema)).asks?.[0];
    expect(ask).toMatchObject({ requestId: 'draft' });
    expect(ask).not.toHaveProperty('closed');
    assertReadOnly();
  });

  it('withdraws a cold project proposal in the inbox without changing its run files', async () => {
    const coldRoot = join(root, 'secondary');
    mkdirSync(coldRoot);
    execFileSync('git', ['init', '-q'], { cwd: coldRoot });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/widget.git'], { cwd: coldRoot });
    const project = await registerProject(coldRoot);
    const dataDir = join(coldRoot, '.ai/cezar');
    const coldStore = RunStore.open(dataDir);
    const run = coldStore.createRun({ title: 'Review PR', task: 'Review PR', workflow: 'review-pr', steps: [] });
    coldStore.updateRun(run.id, { status: 'waiting', referencedPullRequestUrl: pr });
    coldStore.recordTaskAsk(run.id, { requestId: 'draft', askedAt: at, questions, preview });
    coldStore.flush();
    const runIndex = join(dataDir, 'runs.json');
    const indexBefore = readFileSync(runIndex, 'utf8');
    const key = `r:${project.id}:${run.id}:draft`;

    answer('MERGED');
    const inbox = await get('/workspace/questions', questionsResponseSchema);
    expect(inbox.open).not.toContainEqual(expect.objectContaining({ key }));
    expect(inbox.closed).toContainEqual(expect.objectContaining({ key, closed: { ...closed, at: expect.any(String) } }));
    expect(readFileSync(runIndex, 'utf8')).toBe(indexBefore);
    assertReadOnly();
  });
});
