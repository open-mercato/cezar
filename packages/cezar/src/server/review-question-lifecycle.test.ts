import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  githubReviewPrRef, githubReviewThreadsSchema, managerMessagesResponseSchema, questionMutationResponseSchema, questionsResponseSchema,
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

  function answer(state: string, url: string | null = pr, extra: { fail?: string; states?: Record<number, string>; head?: string } = {}) {
    writeFileSync(join(root, 'forge.json'), JSON.stringify({ state, ...(url ? { url } : {}), ...extra }));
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
const vars = Object.fromEntries(args.filter(arg => /^(owner|name)=/.test(arg)).map(arg => arg.split('=')));
if (reply.fail && vars.name === reply.fail) process.exit(1);
function respond(state) {
  const repository = {};
  for (const [, alias, number] of query.matchAll(/(r\\d+): issueOrPullRequest\\(number: (\\d+)\\)/g)) {
    repository[alias] = { __typename: 'PullRequest', state: reply.states?.[number] ?? state, mergeable: 'MERGEABLE', headRefOid: reply.head,
      url: reply.url ?? \`https://github.com/\${vars.owner}/\${vars.name}/pull/\${number}\` };
  }
  process.stdout.write(JSON.stringify({ data: { repository } }));
}
// Finish the delayed read with an open PR, so reconciliation can serve the result from cache.
if (reply.state === 'HANG') {
  const started = Date.now();
  const wait = () => {
    if (fs.existsSync(path.join(root, 'release'))) return respond('OPEN');
    if (Date.now() - started > 10000) process.exit(1);
    setTimeout(wait, 20);
  };
  wait();
} else respond(reply.state);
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

  function reviewCheckout(url: string, head: string | undefined) {
    return head ? { graphState: { loops: {}, taken: [], outputs: { checkout: { number: 42, head, reviewedPrUrl: url } } } } : {};
  }

  function task(url = pr, head?: string) {
    const run = store.createRun({ title: 'Review PR', task: 'Review PR', workflow: 'review-pr', steps: [] });
    store.updateRun(run.id, { status: 'waiting', referencedPullRequestUrl: url, ...reviewCheckout(url, head) });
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
    vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    // The task read never waits on GitHub either: it answers at once and the close lands a moment later.
    await vi.waitFor(async () => expect((await get(runPath, runRecordSchema)).asks?.[0]).toMatchObject({ closed, preview }));
    expect((await get(workspace, managerMessagesResponseSchema)).messages[0]).toMatchObject({ askClosed: closed, ask: { preview } });
    // The goal read never waits on GitHub (item-845533): the close lands a moment later.
    await vi.waitFor(async () => expect((await get(goalPath, managerMessagesResponseSchema)).messages[0]).toMatchObject({ askClosed: closed, ask: { preview } }));
    const again = (await get(runPath, runRecordSchema)).asks?.[0]?.closed;
    expect(again).toEqual(store.getRun(id)?.asks?.[0]?.closed);
    store.flush();
    expect(JSON.parse(readFileSync(join(root, '.ai/cezar/runs.json'), 'utf8'))[0].asks[0].preview.body).toBe(preview.body);
    const events = readFileSync(join(root, '.ai/cezar/runs', `${id}.ndjson`), 'utf8');
    expect(events.match(/"type":"ask.closed"/g)).toHaveLength(1);
    expect((await get('/workspace/questions', questionsResponseSchema)).open).toEqual([]);
    assertReadOnly();
  });

  it('answers a task read at once while the GitHub check hangs, with the ask still open', async () => {
    const id = task();
    answer('HANG');
    const read = get(`/p/project/runs/${id}`, runRecordSchema);
    const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 2000));
    try {
      const run = await Promise.race([read, timeout]);
      expect(run).not.toBe('timeout');
      expect(run === 'timeout' ? undefined : run.asks?.[0]).not.toHaveProperty('closed');
      // The check did start, in the background.
      await vi.waitFor(() => expect(graphqlCalls()).toHaveLength(1));
      // Reads while it is still out (hover, mount, poll) join the pending GitHub read.
      await get(`/p/project/runs/${id}`, runRecordSchema);
      await get(`/p/project/runs/${id}`, runRecordSchema);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(graphqlCalls()).toHaveLength(1);
    } finally {
      // Join the same exact-repo read and wait for the fixture process before removing its directory.
      writeFileSync(join(root, 'release'), '');
      await fetchGithubRefStatus(root, { prs: [42] }, githubReviewPrRef(pr)!);
      await read;
    }
    expect(graphqlCalls()).toHaveLength(1);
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

  async function coldProject(name: string, remote = 'https://github.com/acme/widget.git') {
    const coldRoot = join(root, name);
    mkdirSync(coldRoot);
    execFileSync('git', ['init', '-q'], { cwd: coldRoot });
    execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: coldRoot });
    const project = await registerProject(coldRoot);
    const dataDir = join(coldRoot, '.ai/cezar');
    const coldStore = RunStore.open(dataDir);
    const review = (url = pr, head?: string) => {
      const run = coldStore.createRun({ title: 'Review PR', task: 'Review PR', workflow: 'review-pr', steps: [] });
      coldStore.updateRun(run.id, { status: 'waiting', referencedPullRequestUrl: url, ...reviewCheckout(url, head) });
      coldStore.recordTaskAsk(run.id, { requestId: 'draft', askedAt: at, questions, preview: { ...preview, prUrl: url } });
      coldStore.flush();
      return { runId: run.id, key: `r:${project.id}:${run.id}:draft` };
    };
    return { project, dataDir, review, index: () => readFileSync(join(dataDir, 'runs.json'), 'utf8') };
  }

  function graphqlCalls() {
    return readFileSync(join(root, 'gh.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[])
      .filter((args) => args.some((arg) => arg.includes('issueOrPullRequest(')));
  }

  it.each([['MERGED', 'merged'], ['CLOSED', 'closed']] as const)('keeps an unopened project’s %s review open, marked prEnded, without writing', async (state, ended) => {
    const cold = await coldProject('secondary');
    const { key } = cold.review();
    const before = cold.index();
    answer(state, null);
    const inbox = await get('/workspace/questions', questionsResponseSchema);
    expect(inbox.open).toContainEqual(expect.objectContaining({ key, prEnded: { state: ended }, preview: expect.objectContaining({ body: preview.body }) }));
    expect(inbox.closed).not.toContainEqual(expect.objectContaining({ key }));
    expect(cold.index()).toBe(before);
    assertReadOnly();
  });

  it('leaves an open PR unmarked and isolates a failed repo lookup from its siblings', async () => {
    const good = await coldProject('secondary');
    const failing = await coldProject('other', 'https://github.com/acme/broken.git');
    const merged = good.review();
    const open = good.review('https://github.com/acme/widget/pull/43');
    const failed = failing.review('https://github.com/acme/broken/pull/42');
    answer('OPEN', null, { fail: 'broken', states: { 42: 'MERGED' } });
    const inbox = await get('/workspace/questions', questionsResponseSchema);
    const byKey = new Map(inbox.open.map((item) => [item.key, item]));
    expect(byKey.get(merged.key)).toMatchObject({ prEnded: { state: 'merged' } });
    expect(byKey.get(open.key)).toBeDefined();
    expect(byKey.get(open.key)).not.toHaveProperty('prEnded');
    expect(byKey.get(failed.key)).toBeDefined();
    expect(byKey.get(failed.key)).not.toHaveProperty('prEnded');
    // One batched read per repo: widget #42 and #43 share a call.
    const widget = graphqlCalls().filter((args) => args.includes('name=widget'));
    expect(widget).toHaveLength(1);
    expect(widget[0]!.join(' ')).toMatch(/number: 42\)[\s\S]*number: 43\)|number: 43\)[\s\S]*number: 42\)/);
    assertReadOnly();
  });

  it('serves repeated listings from the status cache instead of re-reading GitHub each poll', async () => {
    const cold = await coldProject('polled');
    const merged = cold.review();
    const open = cold.review('https://github.com/acme/widget/pull/43');
    answer('OPEN', null, { states: { 42: 'MERGED' } });
    const start = Date.now();
    // Review cards keep a one-minute cadence; only the chips need the 15 s status TTL.
    for (const offset of [0, 10_000, 31_000, 45_000]) {
      vi.spyOn(Date, 'now').mockReturnValue(start + offset);
      const inbox = await get('/workspace/questions', questionsResponseSchema);
      const byKey = new Map(inbox.open.map((item) => [item.key, item]));
      expect(byKey.get(merged.key)).toMatchObject({ prEnded: { state: 'merged' } });
      expect(byKey.get(open.key)).not.toHaveProperty('prEnded');
    }
    expect(graphqlCalls().filter((args) => args.includes('name=widget'))).toHaveLength(1);

    // Past a minute the open PR is read again, so a merge still withdraws its card.
    answer('MERGED', null);
    vi.spyOn(Date, 'now').mockReturnValue(start + 61_000);
    const later = await get('/workspace/questions', questionsResponseSchema);
    expect(later.open).toContainEqual(expect.objectContaining({ key: open.key, prEnded: { state: 'merged' } }));
    const widget = graphqlCalls().filter((args) => args.includes('name=widget'));
    expect(widget).toHaveLength(2);
    // The merged PR is final: only the open one is asked about again.
    const second = widget[1]!.find((arg) => arg.startsWith('query='))!;
    expect(second).toContain('issueOrPullRequest(number: 43)');
    expect(second).not.toContain('issueOrPullRequest(number: 42)');
    assertReadOnly();
  });

  it('annotates through an SSH host alias remote', async () => {
    const cold = await coldProject('aliased', 'git@github-work:acme/widget.git');
    const { key } = cold.review();
    answer('MERGED', null);
    const inbox = await get('/workspace/questions', questionsResponseSchema);
    expect(inbox.open).toContainEqual(expect.objectContaining({ key, prEnded: { state: 'merged' } }));
    assertReadOnly();
  });

  it.each([['MERGED', 'merged'], ['CLOSED', 'closed']] as const)('withdraws a goal and chat card about an unopened project’s %s PR', async (state, ended) => {
    managerStore.mutate((list) => list.map((entry) => ({ ...entry, projects: 'all' as const })));
    const cold = await coldProject('secondary');
    const { runId } = cold.review();
    const card = message('review', { ask: { about: [{ task: `${cold.project.id}/${runId}` }], questions,
      preview: { ...preview, report: `${cold.project.id}/${runId}` } } });
    const goal = goalsStore.create('manager', { title: 'Review work', projects: [cold.project.id] }, at);
    goalsStore.persistMessage('manager', goal.id, card);
    managerStore.persistMessage('manager', card);
    answer(state, null);
    const closure = { reason: 'pr-ended', detail: `PR #42 ${ended}` };
    const goalRead = async () => (await get(`/workspace/managers/manager/goals/${goal.id}/messages`, managerMessagesResponseSchema)).messages[0];
    await vi.waitFor(async () => expect(await goalRead()).toMatchObject({ askClosed: closure }));
    const chatRow = (await get('/workspace/managers/manager/messages', managerMessagesResponseSchema)).messages[0];
    expect(chatRow).toMatchObject({ askClosed: closure });
    const inbox = await get('/workspace/questions', questionsResponseSchema);
    expect(inbox.open.filter(({ source }) => source.kind === 'manager')).toEqual([]);
    expect(inbox.closed).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'm:manager:review', closed: expect.objectContaining(closure) }),
      expect.objectContaining({ key: `m:manager:review:${goal.id}`, closed: expect.objectContaining(closure) }),
    ]));
    expect(goalsStore.message('manager', goal.id, 'review')).toMatchObject({ askClosed: closure });
    assertReadOnly();
  });

  it('withdraws goal and task reviews pinned to a different head of the same PR', async () => {
    const goal = goalsStore.create('manager', { title: 'Review work', projects: ['project'] }, at);
    const old = '1'.repeat(40);
    const head = '2'.repeat(40);
    const staleTask = task(pr, old);
    const currentTask = task(pr, head);
    const cold = await coldProject('unopened');
    const staleColdTask = cold.review(pr, old);
    const coldIndex = cold.index();

    const review = (sha: string) => ({ about: [{ pr: 42 }], questions, preview: { ...preview, reviewHeadSha: sha } });
    goalsStore.persistMessage('manager', goal.id, message('previous-head', { ask: review(old) }));
    // A separate read with the same head must leave the new question open.
    const other = goalsStore.create('manager', { title: 'Review latest proof', projects: ['project'] }, at);
    goalsStore.persistMessage('manager', other.id, message('current-head', { ask: review(head) }));
    answer('OPEN', pr, { head });
    const inbox = await get('/workspace/questions', questionsResponseSchema);
    const moved = { reason: 'expired', prHeadMoved: true, detail: 'PR #42 moved to a new head' };
    for (const key of [`m:manager:previous-head:${goal.id}`, `r:project:${staleTask}:draft`, staleColdTask.key]) {
      expect(inbox.closed).toContainEqual(expect.objectContaining({ key, closed: expect.objectContaining(moved) }));
    }
    expect(inbox.open.map(({ key }) => key).sort()).toEqual([`m:manager:current-head:${other.id}`, `r:project:${currentTask}:draft`].sort());
    expect(store.getRun(staleTask)?.asks?.[0]?.closed).toMatchObject(moved);
    expect(cold.index()).toBe(coldIndex);
    assertReadOnly();
  });

  it('dismisses the goal review through Questions without calling GitHub or starting a task', async () => {
    const goal = goalsStore.create('manager', { title: 'Review work', projects: ['project'] }, at);
    goalsStore.persistMessage('manager', goal.id, message('review'));
    const key = `m:manager:review:${goal.id}`;
    const response = await apiRequest(app, `/api/v1/workspace/questions/${encodeURIComponent(key)}/dismiss`, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(questionMutationResponseSchema.parse(await response.json())).toMatchObject({
      item: { key, closed: { reason: 'dismissed' } },
    });
    expect(goalsStore.message('manager', goal.id, 'review')).toMatchObject({
      askClosed: { reason: 'dismissed' }, ask: { preview },
    });
    expect(existsSync(join(root, 'gh.log'))).toBe(false);
    expect(manager.sendMessage).not.toHaveBeenCalled();
    expect(manager.continueRun).not.toHaveBeenCalled();
  });

  it('auto-closes a merged PR review using stored PR identity even when the project remote is a different repo', async () => {
    managerStore.mutate((list) => list.map((entry) => ({ ...entry, projects: 'all' as const })));
    const cold = await coldProject('other-repo', 'https://github.com/acme/unrelated-repo.git');
    const { key, runId } = cold.review();
    const card = message('review-other', { ask: { about: [{ task: `${cold.project.id}/${runId}` }], questions,
      preview: { ...preview, report: `${cold.project.id}/${runId}` } } });
    const goal = goalsStore.create('manager', { title: 'Cross-repo review', projects: [cold.project.id] }, at);
    goalsStore.persistMessage('manager', goal.id, card);
    managerStore.persistMessage('manager', card);
    answer('MERGED', null);
    const inbox = await get('/workspace/questions', questionsResponseSchema);
    expect(inbox.open).toContainEqual(expect.objectContaining({ key, prEnded: { state: 'merged' } }));
    expect(inbox.closed).toContainEqual(expect.objectContaining({ key: 'm:manager:review-other', closed: expect.objectContaining(closed) }));
    assertReadOnly();
  });
});
