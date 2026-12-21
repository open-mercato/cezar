import { describe, expect, it, vi } from 'vitest';
import { capped, readManagerFile, runManagerCommand, SANDBOX_BLOCKED_HINT, sinceOf, taskModelLabel, type ManagerCliIo } from './manager-cli.ts';
import { recentTasks } from './snapshot.ts';
import { MANAGER_TURN_TOKEN_HEADER } from '@open-mercato/cezar-contract';

const snapshot = {
  generatedAt: '',
  attention: [{ key: 'k', kind: 'pr-ready', projectId: 'alpha', title: 'Ship it', number: 4 }, { key: 'q', kind: 'task-needs-you', projectId: 'alpha', title: 'Gate', runId: 'r2', detail: 'Ship it?' }],
  projects: [{ projectId: 'alpha', name: 'alpha', available: true, tasks: [{ runId: 'r1', title: 't', status: 'running', workflow: 'w', childCount: 2 }], prs: [{ number: 4, title: 'Ship it', status: 'ready' }] }],
};

let workflows: unknown = { workflows: [] };

/** What `POST /actions` answers; the default is a new pending card. */
let actionsReply: unknown;

function harness(env: Record<string, string> = {}, manager: Record<string, unknown> = {}, pending: Array<{ id: string; at: string }> = [], extra: Partial<ManagerCliIo> = {}) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const logs: string[] = [];
  const errors: string[] = [];
  const io: ManagerCliIo = {
    log: (line) => logs.push(line),
    error: (line) => errors.push(line),
    fetch: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      const token = (init?.headers as Record<string, string> | undefined)?.[MANAGER_TURN_TOKEN_HEADER];
      calls.push({ url: String(url), method: init?.method ?? 'GET', ...(body !== undefined ? { body } : {}), ...(token ? { token } : {}) });
      if (String(url).endsWith('/snapshot')) return Response.json(snapshot);
      if (String(url).endsWith('/managers/m1')) return Response.json({ id: 'm1', ...manager });
      if (String(url).includes('/messages?pending=1')) return Response.json({ messages: pending, hasMore: false });
      if (String(url).endsWith('/actions')) return Response.json(actionsReply ?? { actionId: 'a1', status: 'pending' }, { status: 201 });
      if (String(url).endsWith('/tasks')) return Response.json({ projectId: 'alpha', runId: 'new', ...(body?.fromMessage ? { forwarded: { messageId: 'u1', chars: 20_000, attachments: 1, skipped: ['huge.mov'] } } : {}), ...(body?.dispatch ? { notice: 'dispatch ignored: alpha runs tasks in place' } : {}), ...(body?.pr ? { runId: 'fix-run', continued: { kind: 'fix', prNumber: body.pr } } : {}) }, { status: 201 });
      if (String(url).endsWith('/task-message')) return Response.json({ ok: true, ...(body?.fromMessage ? { forwarded: { messageId: 'u1', chars: 20_000, attachments: 0 } } : {}) });
      if (String(url).endsWith('/task-cancel')) return Response.json({ runId: body?.runId, cancelled: true, status: 'cancelled', children: ['c1', 'c2'] });
      if (String(url).endsWith('/task-switch') || (String(url).endsWith('/task-retry') && body?.runner)) {
        return Response.json({ projectId: 'alpha', runId: body.runId, notice: 'Switched from claude to codex by Release Manager' });
      }
      if (String(url).endsWith('/task-retry')) return Response.json({ projectId: 'alpha', runId: 'retried' }, { status: 201 });
      if (String(url).endsWith('/failure-call')) return Response.json({ projectId: body.projectId, runId: body.runId, key: 'task-failed:alpha:r1:x', failureCall: body.call ? { call: body.call, at: 'now' } : null });
      if (String(url).endsWith('/workflows')) return Response.json(workflows);
      if (/\/automations\/[^/]+(\/report)?$/.test(String(url))) return Response.json({ automation: { id: 'a1', name: 'n', revision: 1, enabled: true } });
      return Response.json({ automations: [], ok: true });
    }) as typeof fetch,
    ...extra,
  };
  const run = (...args: string[]) => runManagerCommand(args, { CEZ_API_URL: 'http://x', CEZ_MANAGER_ID: 'm1', ...env }, io);
  return { run, calls, logs, errors };
}

describe('cez manager', () => {
  it('refuses without a cockpit or a manager id', async () => {
    const error = vi.fn();
    const io = { fetch, log: vi.fn(), error };
    expect(await runManagerCommand(['status'], {}, io)).toBe(2);
    expect(await runManagerCommand(['status'], { CEZ_API_URL: 'http://x' }, io)).toBe(2);
    expect(error.mock.calls[1]?.[0]).toContain('CEZ_MANAGER_ID');
  });

  it('passes the selected task runner and account together', async () => {
    const { run, calls } = harness();
    expect(await run('task', 'create', '--project', 'alpha', '--runner', 'claude', '--account', 'claude-second', 'Review it')).toBe(0);
    expect(calls.at(-1)?.body).toMatchObject({ runner: 'claude', agentProfile: 'claude-second', task: 'Review it' });
  });

  it('task create passes --pr and --new, says when it continued an existing task, and refuses both together', async () => {
    const { run, calls, logs, errors } = harness();
    expect(await run('task', 'create', '--project', 'alpha', '--pr', '#12', 'Handle the edge cases')).toBe(0);
    expect(calls.at(-1)?.body).toMatchObject({ pr: 12 });
    expect(logs[0]).toBe('continued: no new task — sent to the existing fix task for PR #12; rerun with --new to force a fresh task');
    expect(await run('task', 'create', '--project', 'alpha', '--new', 'Fix findings on PR #12')).toBe(0);
    expect(calls.at(-1)?.body).toMatchObject({ new: true });
    expect(calls.at(-1)?.body).not.toHaveProperty('pr');
    const before = calls.length;
    expect(await run('task', 'create', '--project', 'alpha', '--pr', '12', '--new', 'x')).not.toBe(0);
    expect(await run('task', 'create', '--project', 'alpha', '--pr', 'abc', 'x')).not.toBe(0);
    expect(calls.slice(before).some((call) => call.url.endsWith('/tasks'))).toBe(false);
    expect(errors.join('\n')).toContain('--pr takes a pull request number');
  });

  it('prints attention and tasks', async () => {
    const { run, logs } = harness();
    expect(await run('status')).toBe(0);
    expect(logs.join('\n')).toContain('pr-ready');
    expect(logs.join('\n')).toContain('2 dispatched)');
  });

  it('names the model a task asked for and the one it ran, arrow only when they differ', () => {
    expect(taskModelLabel(undefined, 'claude-opus-5-5')).toBe('auto → claude-opus-5-5');
    expect(taskModelLabel('anthropic/opus', 'claude-opus-5-5[1m]')).toBe('anthropic/opus → claude-opus-5-5[1m]');
    expect(taskModelLabel('anthropic/claude-opus-5-5', 'claude-opus-5-5[1m]')).toBe('anthropic/claude-opus-5-5');
    expect(taskModelLabel('anthropic/claude-opus-5-5', undefined)).toBe('anthropic/claude-opus-5-5');
  });

  it('every call carries the turn token, never a turn the server would trust; a job or watch turn may not run a job (#2616)', async () => {
    const chat = harness({ CEZ_MANAGER_TURN: 'chat', CEZ_MANAGER_TURN_TOKEN: 'tok-1' });
    expect(await chat.run('job', 'run', 'j1')).toBe(0);
    expect(chat.calls.at(-1)).toEqual({ url: 'http://x/api/v1/workspace/managers/m1/jobs/j1/run', method: 'POST', token: 'tok-1' });
    expect(await chat.run('status')).toBe(0);
    expect(chat.calls.at(-1)).toMatchObject({ token: 'tok-1' });
    for (const turn of ['job', 'watch']) {
      const other = harness({ CEZ_MANAGER_TURN: turn });
      expect(await other.run('job', 'run', 'j1')).toBe(1);
      expect(other.errors.at(-1)).toContain('cannot run a job');
      expect(other.calls).toHaveLength(0);
    }
  });

  it('task needs-you, retrying and clear-call send the manager\'s call on a failed task, finding its project (item-a18b49)', async () => {
    const { run, calls, logs, errors } = harness();
    expect(await run('task', 'needs-you', '--why', 'Sign in to the registry', 'r1')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ url: 'http://x/api/v1/workspace/managers/m1/failure-call', method: 'POST', body: { projectId: 'alpha', runId: 'r1', call: 'needs-you', why: 'Sign in to the registry' } });
    expect(await run('task', 'retrying', 'r1')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ projectId: 'alpha', runId: 'r1', call: 'retrying' });
    expect(await run('task', 'clear-call', '--project', 'alpha', 'r1')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ projectId: 'alpha', runId: 'r1', call: null });
    expect(logs.join('\n')).toContain('cleared your call on r1');
    const before = calls.length;
    expect(await run('task', 'needs-you', 'r1')).not.toBe(0);
    expect(await run('task', 'clear-call', '--why', 'x', 'r1')).not.toBe(0);
    expect(errors.join('\n')).toContain('--why');
    expect(calls.length).toBe(before);
    const watch = harness({ CEZ_MANAGER_TURN: 'watch' });
    expect(await watch.run('task', 'retrying', 'r1')).not.toBe(0);
    expect(watch.calls.some((call) => call.url.endsWith('/failure-call'))).toBe(false);
    expect((await harness().run('task', 'needs-you', '--help'))).toBe(0);
  });

  it('task files and task log read a task\'s changed files and messages, finding its project', async () => {
    const files = { runId: 'r1', worktreePath: '/w/r1', base: 'abc123', head: 'def456', files: [{ path: 'a.ts', absolutePath: '/w/r1/a.ts', status: 'M' }, { path: 'b.md', absolutePath: '/w/r1/b.md', status: '?' }] };
    const log = { runId: 'r1', messages: [{ role: 'user', text: 'Add the scenarios', at: 't1' }, { role: 'assistant', text: 'Added two scenarios', at: 't2' }], omitted: 3 };
    const { run, calls, logs, errors } = harness({}, {}, [], {
      fetch: vi.fn(async (url: string | URL | Request) => {
        calls.push({ url: String(url), method: 'GET' });
        if (String(url).endsWith('/snapshot')) return Response.json(snapshot);
        if (String(url).includes('/task-files?')) return Response.json(files);
        if (String(url).includes('/task-log?')) return Response.json(log);
        return Response.json({});
      }) as typeof fetch,
    });
    expect(await run('task', 'files', 'r1')).toBe(0);
    expect(calls.at(-1)?.url).toBe('http://x/api/v1/workspace/managers/m1/task-files?projectId=alpha&runId=r1');
    expect(logs).toContain('M  /w/r1/a.ts');
    expect(logs).toContain('?  /w/r1/b.md');
    expect(await run('task', 'log', '--limit', '2', '--grep', 'scenario', 'r1')).toBe(0);
    expect(calls.at(-1)?.url).toBe('http://x/api/v1/workspace/managers/m1/task-log?projectId=alpha&runId=r1&limit=2&grep=scenario');
    expect(logs.at(-1)).toBe('[t2 assistant] Added two scenarios');
    expect(logs.join('\n')).toContain('3 older messages not shown');
    const before = calls.length;
    expect(await run('task', 'log', '--limit', '0', 'r1')).toBe(1);
    expect(errors.at(-1)).toContain('--limit');
    expect(await run('task', 'files')).toBe(1);
    expect(errors.at(-1)).toContain('usage: cez manager task files');
    expect(calls.slice(before).some((call) => call.url.includes('/task-'))).toBe(false);
    expect(await run('task', 'files', '--help')).toBe(0);
  });

  it('follows and unfollows a task, finding its project from the snapshot', async () => {
    const { run, calls, logs, errors } = harness();
    expect(await run('task', 'follow', 'r1')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: 'http://x/api/v1/workspace/managers/m1/follows', method: 'POST', body: { projectId: 'alpha', runId: 'r1', follow: true } });
    expect(logs.at(-1)).toContain('following r1');
    expect(await run('task', 'unfollow', '--project', 'alpha', 'r1')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ projectId: 'alpha', runId: 'r1', follow: false });
    expect(await run('task', 'follow')).toBe(1);
    expect(errors.at(-1)).toContain('usage: cez manager task follow');
  });

  it('in a goal chat turn on the user\'s message, --goal <other>/--no-goal are refused without --approved', async () => {
    const { run, calls, errors } = harness({ CEZ_GOAL_ID: 'g1', CEZ_TURN_TRIGGER: 'user' });
    expect(await run('task', 'create', '--project', 'alpha', '--goal', 'g2', 'Write docs')).toBe(1);
    expect(errors.at(-1)).toContain('propose-split');
    expect(await run('task', 'create', '--project', 'alpha', '--no-goal', 'Write docs')).toBe(1);
    expect(calls.filter((call) => call.url.endsWith('/tasks'))).toHaveLength(0);
    // A follow is left to the engine: only it knows whether the task is in this goal (#2616).
    expect(await run('task', 'follow', '--no-goal', 'r1')).toBe(0);
    expect(await run('task', 'follow', '--goal', 'g2', 'r1')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ projectId: 'alpha', runId: 'r1', follow: true, goalId: 'g2' });
    expect(await run('task', 'create', '--project', 'alpha', '--goal', 'g1', 'Same goal')).toBe(0);
    expect(await run('task', 'create', '--project', 'alpha', '--goal', 'g2', '--approved', 'card-1', 'Write docs')).toBe(0);
    expect(calls.at(-1)?.body).toMatchObject({ goalId: 'g2', approved: 'card-1' });
    for (const trigger of ['followup', 'job']) {
      const other = harness({ CEZ_GOAL_ID: 'g1', CEZ_TURN_TRIGGER: trigger });
      expect(await other.run('task', 'create', '--project', 'alpha', '--goal', 'g2', 'Write docs')).toBe(0);
      expect(other.calls.at(-1)?.body).toMatchObject({ goalId: 'g2' });
    }
  });

  it('task create and follow pass --goal or --no-goal, refuse both, and say which goal the task joined', async () => {
    const goalFetch = (inner: typeof fetch) => (async (url: string | URL | Request, init?: RequestInit) => {
      const response = await inner(url, init);
      if (!String(url).endsWith('/tasks') && !String(url).endsWith('/follows')) return response;
      const body = await response.json() as Record<string, unknown>;
      return Response.json({ ...body, goal: { id: 'g2', title: 'Docs' } });
    }) as typeof fetch;
    const { run, calls, logs, errors } = harness();
    expect(await run('task', 'create', '--project', 'alpha', '--goal', 'g2', 'Write docs')).toBe(0);
    expect(calls.at(-1)?.body).toMatchObject({ projectId: 'alpha', task: 'Write docs', goalId: 'g2' });
    expect(await run('task', 'create', '--project', 'alpha', '--no-goal', 'Unrelated')).toBe(0);
    expect(calls.at(-1)?.body).toMatchObject({ task: 'Unrelated', noGoal: true });
    expect(calls.at(-1)?.body).not.toHaveProperty('goalId');
    // Neither flag leaves it to the engine, which files it under the goal chat's goal.
    expect(await run('task', 'create', '--project', 'alpha', 'Plain')).toBe(0);
    expect(calls.at(-1)?.body).not.toHaveProperty('goalId');
    expect(calls.at(-1)?.body).not.toHaveProperty('noGoal');
    expect(await run('task', 'create', '--project', 'alpha', '--goal', 'g2', '--no-goal', 'Both')).toBe(1);
    expect(errors.at(-1)).toContain('--goal and --no-goal: pick one');
    expect(await run('task', 'follow', '--goal', 'g2', 'r1')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ projectId: 'alpha', runId: 'r1', follow: true, goalId: 'g2' });
    expect(await run('task', 'follow', '--no-goal', 'r1')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ projectId: 'alpha', runId: 'r1', follow: true, noGoal: true });
    expect(logs.join('\n')).not.toContain('filed under goal');
    const inner = (async (url: string | URL | Request) => String(url).endsWith('/snapshot') ? Response.json(snapshot) : Response.json({ projectId: 'alpha', runId: 'new', following: true })) as typeof fetch;
    const withGoal = harness({}, {}, [], { fetch: goalFetch(inner) });
    expect(await withGoal.run('task', 'create', '--project', 'alpha', 'In a goal chat')).toBe(0);
    expect(withGoal.logs).toContain('filed under goal “Docs” (g2): it shows in that goal\'s Tasks');
    expect(await withGoal.run('task', 'follow', 'r1')).toBe(0);
    expect(withGoal.logs.at(-1)).toContain('filed under goal “Docs” (g2)');
  });

  it('goal create sends --step/--ask/--done as the opening summary, blank lines dropped', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), method: init?.method ?? 'GET', ...(body !== undefined ? { body } : {}) });
      return Response.json({ goal: { id: 'g9', title: 'Weekly digest' } }, { status: 201 });
    }) as typeof fetch;
    const { run, errors } = harness({}, {}, [], { fetch: fetcher });
    expect(await run('goal', 'create', '--title', 'Weekly digest', '--purpose', 'Leads get a Monday digest.', '--step', 'Collect PRs', '--step', ' ', '--step', 'Draft it', '--ask', 'Approve the test email', '--done', 'It arrives on Mondays')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({
      title: 'Weekly digest',
      purpose: 'Leads get a Monday digest.',
      opening: { steps: ['Collect PRs', 'Draft it'], asks: ['Approve the test email'], done: ['It arrives on Mondays'] },
    });
    expect(await run('goal', 'create', '--title', 'Plain goal')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ title: 'Plain goal' });
    expect(await run('goal', 'create', '--title', 'Too long', '--step', 'x'.repeat(301))).toBe(1);
    expect(errors.at(-1)).toContain('each --step is up to 300 characters');
  });

  it('goal list, link and unlink file an existing task under a goal, completing a short run id', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const tasks = [{ runId: 'ab12cd34-0000-4000-8000-000000000001', title: 'Shell', status: 'running', workflow: 'w', childCount: 0 }];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), method: init?.method ?? 'GET', ...(body !== undefined ? { body } : {}) });
      if (String(url).endsWith('/snapshot')) return Response.json({ ...snapshot, projects: [{ ...snapshot.projects[0], tasks }] });
      if (String(url).endsWith('/goals')) return Response.json({ goals: [{ id: 'g1', title: 'Ship the new view', status: 'active', kind: 'once', taskCount: 0 }] });
      return Response.json({ goal: { id: 'g1' } });
    }) as typeof fetch;
    const { run, logs, errors } = harness({}, {}, [], { fetch: fetcher });
    expect(await run('goal', 'list')).toBe(0);
    expect(logs.at(-1)).toBe('g1  active  Ship the new view  (0 tasks)');
    expect(await run('goal', 'link', '--goal', 'g1', 'ab12cd34')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: 'http://x/api/v1/workspace/managers/m1/goal-task', method: 'POST', body: { goalId: 'g1', projectId: 'alpha', runId: tasks[0]!.runId } });
    expect(logs.at(-1)).toContain(`filed [[task:alpha/${tasks[0]!.runId}]] under goal “Ship the new view” (g1)`);
    expect(await run('goal', 'unlink', '--goal', 'g1', '--project', 'alpha', 'ab12cd34')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: 'http://x/api/v1/workspace/managers/m1/goal-task', method: 'POST', body: { goalId: 'g1', projectId: 'alpha', runId: tasks[0]!.runId, unlink: true } });
    expect(await run('goal', 'link', '--goal', 'nope', 'ab12cd34')).toBe(1);
    expect(errors.at(-1)).toContain('no goal nope in this workspace. Its goals: g1 (Ship the new view)');
    expect(await run('goal', 'link', '--goal', 'g1', 'ffffffff')).toBe(1);
    expect(errors.at(-1)).toContain('no task ffffffff in alpha');
    expect(await run('goal', 'link', 'ab12cd34')).toBe(1);
    expect(errors.at(-1)).toContain('usage: cez manager goal link');
    const watch = harness({ CEZ_MANAGER_TURN: 'watch' }, {}, [], { fetch: fetcher });
    expect(await watch.run('goal', 'link', '--goal', 'g1', 'ab12cd34')).toBe(1);
    expect(watch.errors.at(-1)).toContain('read-only');
  });

  it('goal create starts a goal through the goals route and prints its id first (item-a7bf0f)', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), method: init?.method ?? 'GET', ...(body !== undefined ? { body } : {}) });
      if (String(url).endsWith('/snapshot')) return Response.json(snapshot);
      return Response.json({ goal: { id: 'make-search-faster', title: body?.title } }, { status: 201 });
    }) as typeof fetch;
    const { run, logs, errors } = harness({}, {}, [], { fetch: fetcher });
    expect(await run('goal', 'create', '--title', 'Make search faster', '--purpose', 'Results in 100 ms', '--kind', 'ongoing', '--projects', 'alpha', '--from-message', 'last')).toBe(0);
    expect(calls.at(-1)).toEqual({
      url: 'http://x/api/v1/workspace/managers/m1/goals',
      method: 'POST',
      body: { title: 'Make search faster', purpose: 'Results in 100 ms', kind: 'ongoing', projects: ['alpha'], fromMessage: 'last' },
    });
    expect(logs.at(-2)).toBe('make-search-faster');
    expect(logs.at(-1)).toContain('cez manager task create --goal make-search-faster');
    // A bare title works too.
    expect(await run('goal', 'create', 'Fix the footer')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ title: 'Fix the footer' });
    expect(await run('goal', 'create')).toBe(1);
    expect(errors.at(-1)).toContain('usage: cez manager goal create');
    expect(await run('goal', 'create', '--title', 'X', '--kind', 'weekly')).toBe(1);
    expect(errors.at(-1)).toContain('--kind is once or ongoing');
    expect(await run('goal', 'create', '--title', 'X', '--projects', 'beta')).toBe(1);
    expect(errors.at(-1)).toContain('not connected to beta');
    const watch = harness({ CEZ_MANAGER_TURN: 'watch' }, {}, [], { fetch: fetcher });
    expect(await watch.run('goal', 'create', '--title', 'X')).toBe(1);
    expect(watch.errors.at(-1)).toContain('read-only');
  });

  it('goal propose-cleanup posts a cleanup-goals confirmation card using CEZ_GOAL_ID as default target', async () => {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}) });
      if (String(url).includes('/messages')) return Response.json({ messages: [] });
      return Response.json({ actionId: 'act-clean', status: 'pending' }, { status: 201 });
    }) as typeof fetch;
    const { run, errors } = harness({ CEZ_GOAL_ID: 'example-goal-a' }, {}, [], { fetch: fetcher });
    expect(await run('goal', 'propose-cleanup', '--mode', 'merge-and-delete', '--goals', 'example-goal-b,example-goal-c', '--reason', 'Consolidate duplicates')).toBe(0);
    expect(calls.at(-1)).toMatchObject({
      method: 'POST',
      body: {
        action: { type: 'cleanup-goals', mode: 'merge-and-delete', goalIds: ['example-goal-b', 'example-goal-c'], targetGoalId: 'example-goal-a', goalId: 'example-goal-a' },
        reason: 'Consolidate duplicates',
      },
    });
    expect(await run('goal', 'propose-cleanup', '--mode', 'invalid', '--goals', 'example-goal-b')).toBe(1);
    expect(errors.at(-1)).toContain('--mode must be');
  });

  it('in a goal chat turn on the user\'s message, goal link|unlink keep that goal\'s task there without --approved', async () => {
    const runId = 'ab12cd34-0000-4000-8000-000000000001';
    const tasks = [{ runId, title: 'Shell', status: 'running', workflow: 'w', childCount: 0 }, { runId: 'ee000000-0000-4000-8000-000000000002', title: 'Other', status: 'running', workflow: 'w', childCount: 0 }];
    const goals = [
      { id: 'g1', title: 'Here', status: 'active', kind: 'once', taskCount: 1, taskRefs: [{ projectId: 'alpha', runId }] },
      { id: 'g2', title: 'Elsewhere', status: 'active', kind: 'once', taskCount: 0, taskRefs: [] },
    ];
    const setup = (env: Record<string, string>) => {
      const calls: Array<{ url: string; body?: unknown }> = [];
      const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) } : {}) });
        if (String(url).endsWith('/snapshot')) return Response.json({ ...snapshot, projects: [{ ...snapshot.projects[0], tasks }] });
        if (String(url).endsWith('/goals')) return Response.json({ goals });
        return Response.json({ goal: { id: 'g1', title: 'Here' }, linked: true });
      }) as typeof fetch;
      return { ...harness(env, {}, [], { fetch: fetcher }), posts: () => calls.filter((call) => call.url.endsWith('/goal-task')) };
    };
    const user = setup({ CEZ_GOAL_ID: 'g1', CEZ_TURN_TRIGGER: 'user' });
    expect(await user.run('goal', 'link', '--goal', 'g2', 'ab12cd34')).toBe(1);
    expect(user.errors.at(-1)).toContain('propose-split');
    expect(await user.run('goal', 'unlink', '--goal', 'g1', 'ab12cd34')).toBe(1);
    expect(user.posts()).toHaveLength(0);
    expect(await user.run('goal', 'link', '--goal', 'g2', '--approved', 'card-1', 'ab12cd34')).toBe(0);
    expect(user.posts().at(-1)?.body).toEqual({ goalId: 'g2', projectId: 'alpha', runId, approved: 'card-1' });
    expect(await user.run('goal', 'unlink', '--goal', 'g1', '--approved', 'card-1', 'ab12cd34')).toBe(0);
    // Into this goal, or a task that was never in it, is fine.
    expect(await user.run('goal', 'link', '--goal', 'g1', 'ee000000')).toBe(0);
    expect(await user.run('goal', 'link', '--goal', 'g2', 'ee000000')).toBe(0);
    for (const trigger of ['followup', 'job']) {
      const other = setup({ CEZ_GOAL_ID: 'g1', CEZ_TURN_TRIGGER: trigger });
      expect(await other.run('goal', 'link', '--goal', 'g2', 'ab12cd34')).toBe(0);
      expect(await other.run('goal', 'unlink', '--goal', 'g1', 'ab12cd34')).toBe(0);
    }
  });

  it('goal color tints a goal with a preset, or takes the tint off with default', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), method: init?.method ?? 'GET', ...(body !== undefined ? { body } : {}) });
      if (String(url).endsWith('/goals')) return Response.json({ goals: [{ id: 'g1', title: 'Ship the new view', status: 'active', kind: 'once', taskCount: 0 }] });
      return Response.json({ goal: { id: 'g1' } });
    }) as typeof fetch;
    const goal = 'http://x/api/v1/workspace/managers/m1/goals/g1';
    const { run, logs, errors } = harness({}, {}, [], { fetch: fetcher });
    expect(await run('goal', 'color', 'g1', 'teal')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: goal, method: 'PATCH', body: { color: 'teal' } });
    expect(logs.at(-1)).toBe('goal “Ship the new view” (g1) is teal now');
    expect(await run('goal', 'color', 'g1', 'default')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: goal, method: 'PATCH', body: { color: null } });
    expect(await run('goal', 'color', 'g1', 'chartreuse')).toBe(1);
    expect(errors.at(-1)).toContain('unknown color chartreuse');
    expect(await run('goal', 'color', 'blue')).toBe(1);
    expect(errors.at(-1)).toContain('not in a goal chat');
    expect(await run('goal', 'color', 'nope', 'blue')).toBe(1);
    expect(errors.at(-1)).toContain('no goal nope in this workspace');

    const chat = harness({ CEZ_GOAL_ID: 'g1' }, {}, [], { fetch: fetcher });
    expect(await chat.run('goal', 'color', 'violet')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: goal, method: 'PATCH', body: { color: 'violet' } });
    const watch = harness({ CEZ_MANAGER_TURN: 'watch' }, {}, [], { fetch: fetcher });
    expect(await watch.run('goal', 'color', 'g1', 'blue')).toBe(1);
    expect(watch.errors.at(-1)).toContain('read-only');
  });

  it('goal item add, link, done, remove and list keep a goal\'s checklist, defaulting to the goal chat\'s goal', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const runId = 'ab12cd34-0000-4000-8000-000000000001';
    const tasks = [{ runId, title: 'Fix drafts', status: 'running', workflow: 'w', childCount: 0 }];
    const item = { id: 'item-a1b2c3', title: 'Drafts card blocks the view', done: false, fromMessageId: 'msg-1' };
    let mine: unknown[] = [item];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      const method = init?.method ?? 'GET';
      calls.push({ url: String(url), method, ...(body !== undefined ? { body } : {}) });
      if (String(url).endsWith('/snapshot')) return Response.json({ ...snapshot, projects: [{ ...snapshot.projects[0], tasks }] });
      if (String(url).endsWith('/goals')) return Response.json({ goals: [{ id: 'g1', title: 'Ship the new view', status: 'active', kind: 'once', taskCount: 0, checklist: { mine } }] });
      if (method === 'POST') return Response.json({ goal: { id: 'g1' }, item: { ...item, ...(body.task ? { task: body.task } : {}) } }, { status: 201 });
      if (method === 'PATCH') return Response.json({ goal: { id: 'g1' }, item: { ...item, ...(body.done ? { done: true, doneBy: 'manager' } : {}), ...(body.task ? { task: body.task } : {}) } });
      return Response.json({ goal: { id: 'g1' } });
    }) as typeof fetch;
    const { run, logs, errors } = harness({ CEZ_GOAL_ID: 'g1' }, {}, [], { fetch: fetcher });
    const items = 'http://x/api/v1/workspace/managers/m1/goals/g1/items';

    expect(await run('goal', 'item', 'add', '--task', 'ab12cd34', '--from-message', 'msg-1', 'Drafts card blocks the view')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: items, method: 'POST', body: { title: 'Drafts card blocks the view', addedBy: 'manager', task: { projectId: 'alpha', runId }, fromMessageId: 'msg-1' } });
    expect(logs.at(-1)).toContain(`added item-a1b2c3 to goal “Ship the new view” (g1): Drafts card blocks the view, linked to [[task:alpha/${runId}]]; it ticks itself when that task's work lands`);
    expect(await run('goal', 'item', 'link', '--task', 'other/child-1', 'item-a1b2c3')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: `${items}/item-a1b2c3`, method: 'PATCH', body: { task: { projectId: 'other', runId: 'child-1' } } });
    expect(await run('goal', 'item', 'done', 'item-a1b2c3')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: `${items}/item-a1b2c3`, method: 'PATCH', body: { done: true, by: 'manager' } });
    expect(logs.at(-1)).toBe('ticked item-a1b2c3 in goal “Ship the new view”: Drafts card blocks the view');
    expect(await run('goal', 'item', 'list')).toBe(0);
    expect(logs.at(-1)).toBe('item-a1b2c3  open  Drafts card blocks the view  raised in message msg-1');
    expect(await run('goal', 'item', 'remove', 'item-a1b2c3')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: `${items}/item-a1b2c3`, method: 'DELETE' });
    expect(await run('goal', 'item', 'done', 'item-zzz')).toBe(1);
    expect(errors.at(-1)).toContain('no checklist item item-zzz in goal g1');
    mine = [];
    expect(await run('goal', 'item', 'list', '--goal', 'g1')).toBe(0);
    expect(logs.at(-1)).toContain('has no checklist items');

    const outside = harness({}, {}, [], { fetch: fetcher });
    expect(await outside.run('goal', 'item', 'add', 'No goal named')).toBe(1);
    expect(outside.errors.at(-1)).toContain('name the goal with --goal');
    const watch = harness({ CEZ_MANAGER_TURN: 'watch', CEZ_GOAL_ID: 'g1' }, {}, [], { fetch: fetcher });
    expect(await watch.run('goal', 'item', 'add', 'x')).toBe(1);
    expect(watch.errors.at(-1)).toContain('read-only');

    // `<project>/<short id>` completes from the snapshot like the bare form; the server decides the turn, not a query (#2616 review).
    const chat = harness({ CEZ_MANAGER_TURN: 'chat', CEZ_GOAL_ID: 'g1' }, {}, [], { fetch: fetcher });
    mine = [item];
    expect(await chat.run('goal', 'item', 'link', '--task', 'alpha/ab12cd34', 'item-a1b2c3')).toBe(0);
    expect(calls.at(-1)).toEqual({ url: `${items}/item-a1b2c3`, method: 'PATCH', body: { task: { projectId: 'alpha', runId } } });
  });

  it('goal item try sets or clears ready to try, validating the target, and never from a watch check (item-a18b49)', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const item = { id: 'item-a1b2c3', title: 'Search loads fast', done: false };
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), method: init?.method ?? 'GET', ...(body !== undefined ? { body } : {}) });
      if (String(url).endsWith('/goals')) return Response.json({ goals: [{ id: 'g1', title: 'Search', status: 'active', kind: 'once', taskCount: 0, checklist: { mine: [item] } }] });
      return Response.json({ goal: { id: 'g1' }, item: { ...item, ...(body?.tryIt ? { tryIt: { ...body.tryIt, at: 'now' } } : {}) } });
    }) as typeof fetch;
    const { run, logs, errors } = harness({ CEZ_GOAL_ID: 'g1' }, {}, [], { fetch: fetcher });
    const url = 'http://x/api/v1/workspace/managers/m1/goals/g1/items/item-a1b2c3';
    expect(await run('goal', 'item', 'try', 'item-a1b2c3', '--target', '/ws/search', '--label', 'Open search', '--note', 'Type a long query')).toBe(0);
    expect(calls.at(-1)).toEqual({ url, method: 'PATCH', body: { tryIt: { target: '/ws/search', label: 'Open search', note: 'Type a long query' } } });
    expect(logs.at(-1)).toContain('does not tick the item');
    expect(await run('goal', 'item', 'try', 'item-a1b2c3', '--target', 'https://preview.example.test/')).toBe(0);
    expect(await run('goal', 'item', 'try', '--clear', 'item-a1b2c3')).toBe(0);
    expect(calls.at(-1)).toEqual({ url, method: 'PATCH', body: { tryIt: null } });
    const before = calls.length;
    for (const target of ['javascript:alert(1)', '//evil.example', 'ws/search', 'file:///etc/passwd']) {
      expect(await run('goal', 'item', 'try', 'item-a1b2c3', '--target', target)).toBe(1);
      expect(errors.at(-1)).toContain('--target');
    }
    expect(await run('goal', 'item', 'try', 'item-a1b2c3')).toBe(1);
    expect(await run('goal', 'item', 'try', '--clear', '--target', '/x', 'item-a1b2c3')).toBe(1);
    expect(calls.length).toBe(before);
    const watch = harness({ CEZ_GOAL_ID: 'g1', CEZ_MANAGER_TURN: 'watch' }, {}, [], { fetch: fetcher });
    expect(await watch.run('goal', 'item', 'try', 'item-a1b2c3', '--target', '/ws/search')).toBe(1);
    expect(watch.errors.at(-1)).toContain('read-only');
  });

  it('handles a removal only in the current goal turn and forwards its request id and token', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
    const requestId = 'c0d32415-8381-490c-8dcb-4d287b2d0100';
    const outside = harness({ CEZ_GOAL_ID: 'g1' }, {}, [], { fetch: fetcher });
    expect(await outside.run('goal', 'item', 'complete-removal', requestId)).toBe(1);
    expect(fetcher).not.toHaveBeenCalled();
    const scoped = harness({ CEZ_MANAGER_TURN: 'chat', CEZ_MANAGER_TURN_TOKEN: 'turn-test', CEZ_GOAL_ID: 'g1' }, {}, [], { fetch: fetcher });
    expect(await scoped.run('goal', 'item', 'complete-removal', requestId)).toBe(0);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      'http://x/api/v1/workspace/managers/m1/goals/g1/complete-item-removal',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ requestId }) }),
    );
    expect(new Headers(fetcher.mock.lastCall?.[1]?.headers).get(MANAGER_TURN_TOKEN_HEADER)).toBe('turn-test');
  });

  it('uses the placement flags for add and move, and rejects invalid flags before writing', async () => {
    const goal = { id: 'g1', title: 'Ship checkout' };
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'POST') return Response.json({ goal, item: { id: 'item-new', title: 'Fix checkout' } }, { status: 201 });
      if (init?.method === 'PATCH') return Response.json({ goal });
      return Response.json({ goals: [goal] });
    });
    const { run, errors } = harness({ CEZ_GOAL_ID: 'g1' }, {}, [], { fetch: fetcher });
    const placements = [
      { flags: ['--top'], placement: { top: true } },
      { flags: ['--before', 'pr:alpha#3'], placement: { before: 'pr:alpha#3' } },
      { flags: ['--after', 'task:alpha/run'], placement: { after: 'task:alpha/run' } },
      { flags: ['--position', '2'], placement: { position: 2 } },
    ];
    for (const { flags, placement } of placements) {
      expect(await run('goal', 'item', 'add', ...flags, 'Fix checkout')).toBe(0);
      expect(JSON.parse(String(fetcher.mock.lastCall?.[1]?.body))).toEqual({ title: 'Fix checkout', addedBy: 'manager', placement });
    }
    for (const { flags, placement } of [...placements, { flags: ['--bottom'], placement: { bottom: true } }]) {
      expect(await run('goal', 'item', 'move', 'pr:alpha#3', ...flags)).toBe(0);
      expect(fetcher.mock.lastCall?.[0]).toBe('http://x/api/v1/workspace/managers/m1/goals/g1/checklist-order');
      expect(JSON.parse(String(fetcher.mock.lastCall?.[1]?.body))).toEqual({ itemId: 'pr:alpha#3', placement });
    }
    fetcher.mockClear();
    for (const args of [
      ['add', '--top', '--before', 'item-2', 'Fix checkout'],
      ['add', '--before', 'item-1', '--before', 'item-2', 'Fix checkout'],
      ['add', '--before', '', 'Fix checkout'],
      ['add', '--bottom', 'Fix checkout'],
      ['move', 'item-new'],
      ['move', 'item-new', '--bottom', '--after', 'item-2'],
      ['move', 'item-new', '--position=0'],
      ['move', 'item-new', '--position=2.5'],
      ['move', 'item-new', '--position=1e2'],
    ]) {
      expect(await run('goal', 'item', ...args)).toBe(1);
    }
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringContaining('choose exactly one placement flag'),
      expect.stringContaining('--position needs a positive one-based integer'),
    ]));
    const watch = harness({ CEZ_MANAGER_TURN: 'watch', CEZ_GOAL_ID: 'g1' }, {}, [], { fetch: fetcher });
    expect(await watch.run('goal', 'item', 'move', 'item-new', '--top')).toBe(1);
    expect(watch.errors.at(-1)).toContain('read-only');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('lists mixed goal priorities and final roles top-down without saved ranks', async () => {
    const goalsUrl = 'http://x/api/v1/workspace/managers/m1/goals';
    const checklistPriorities = [
      { id: 'gap:acceptance', title: 'Confirm acceptance', done: false, kind: 'gap' },
      { id: 'item-x', title: 'Fix the banner', done: false },
      { id: 'item-verify', title: 'Audit checkout retries', done: false, finalRole: 'verify' },
      { id: 'item-review', title: 'Final review', done: false, finalRole: 'review' },
      { id: 'pr:alpha#3', title: 'Implement checkout', done: false, kind: 'pr', finalRole: 'merge' },
    ];
    const goal = { id: 'g1', title: 'Ship checkout' };
    const fetcher = vi.fn<typeof fetch>(async (url) => String(url) === goalsUrl
      ? Response.json({ goals: [goal] })
      : Response.json({ goal, checklistPriorities }));
    const { run, logs } = harness({ CEZ_GOAL_ID: 'g1' }, {}, [], { fetch: fetcher });

    expect(await run('goal', 'item', 'list')).toBe(0);
    expect(logs).toEqual([
      'gap:acceptance  open  Confirm acceptance  (derived)',
      'item-x  open  Fix the banner',
      'item-verify  open  Audit checkout retries  (final: verify)',
      'item-review  open  Final review  (final: review)',
      'pr:alpha#3  open  Implement checkout  (derived)  (final: merge)',
    ]);
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([[goalsUrl, 'GET'], [`${goalsUrl}/g1`, 'GET']]);
    expect(await run('goal', 'item', 'list', '--json')).toBe(0);
    expect(JSON.parse(logs.at(-1)!)).toEqual(checklistPriorities);
  });

  it('says what a waiting task is asking', async () => {
    const { run, logs } = harness();
    expect(await run('attention')).toBe(0);
    expect(logs.join('\n')).toContain('Gate — Ship it?');
  });

  it('propose-action posts one connector-call, by key and tool or by the full tool name', async () => {
    const { run, calls, logs } = harness();
    const args = '{"summary":"Kick-Off","start":"2027-01-21"}';
    expect(await run('propose-action', '--connector', 'claude_ai_Google_Calendar', '--tool', 'create_event', '--args', args, '--reason', 'asked')).toBe(0);
    const action = { type: 'connector-call', connector: 'claude_ai_Google_Calendar', tool: 'create_event', args: { summary: 'Kick-Off', start: '2027-01-21' } };
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { action, reason: 'asked' } });
    expect(logs.at(-1)).toContain('proposed a1');
    expect(await run('propose-action', '--tool', 'mcp__claude_ai_Google_Calendar__create_event', '--args', args)).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ action });
  });

  it('propose-action refuses a bad tool, a mismatched connector and args that are not a JSON object', async () => {
    const { run, calls, errors } = harness();
    expect(await run('propose-action', '--tool', 'create_event')).toBe(1);
    expect(await run('propose-action', '--connector', 'x', '--tool', 'mcp__claude_ai_Gmail__send_message')).toBe(1);
    expect(await run('propose-action', '--tool', 'mcp__nope')).toBe(1);
    expect(await run('propose-action', '--connector', 'c', '--tool', 't', '--args', '[1]')).toBe(1);
    expect(await run('propose-action', '--connector', 'c', '--tool', 't', '--args', '{oops')).toBe(1);
    expect(errors.join('\n')).toContain('does not match');
    expect(errors.join('\n')).toContain('not valid JSON');
    expect(calls).toEqual([]);
  });

  it('propose-split proposes a split action for a task or a message, goal from the goal chat', async () => {
    const { run, calls, logs, errors } = harness({ CEZ_GOAL_ID: 'reviews' });
    expect(await run('propose-split', '--task', 'r1', '--to', 'search', '--reason', 'search speed')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { action: { type: 'split', goalId: 'reviews', projectId: 'alpha', runId: 'r1', title: 't', targetGoalId: 'search' }, reason: 'search speed' } });
    expect(logs.at(-1)).toContain('proposed a1');
    expect(await run('propose-split', '--goal', 'checkout', '--text', 'Also fix the search ranking', '--title', 'Search ranking')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ action: { type: 'split', goalId: 'checkout', title: 'Search ranking', text: 'Also fix the search ranking' } });
    expect(await run('propose-split', '--task', 'r1', '--text', 'x')).toBe(1);
    expect(errors.at(-1)).toContain('exactly one of --task, --text or --file');
    const outside = harness();
    expect(await outside.run('propose-split', '--text', 'x')).toBe(1);
    expect(outside.errors.at(-1)).toContain('name the goal with --goal');
  });

  it('propose-handoff proposes a handoff card from the goal chat and relays the server\'s refusal (#uc=handoff)', async () => {
    const { run, calls, logs, errors } = harness({ CEZ_GOAL_ID: 'login' });
    expect(await run('propose-handoff', '--project', 'storefront', '--text', 'A 451 drops the reset email.\nRetry it.', '--task', 'repro', '--reason', 'read-only here')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { action: { type: 'handoff', goalId: 'login', projectId: 'storefront', title: 'A 451 drops the reset email.', text: 'A 451 drops the reset email.\nRetry it.', evidence: { projectId: 'storefront', runId: 'repro' } }, reason: 'read-only here' } });
    expect(logs.at(-1)).toContain('you cannot approve it yourself');
    expect(await run('propose-handoff', '--project', 'storefront', '--to', 'delivery', '--title', 'Mailer retry', '--text', 'x')).toBe(0);
    expect(calls.at(-1)?.body).toEqual({ action: { type: 'handoff', goalId: 'login', projectId: 'storefront', title: 'Mailer retry', text: 'x', workspaceId: 'delivery' } });
    expect(await run('propose-handoff', '--text', 'x')).toBe(1);
    expect(errors.at(-1)).toContain('--project');
    const outside = harness();
    expect(await outside.run('propose-handoff', '--project', 'storefront', '--text', 'x')).toBe(1);
    expect(outside.errors.at(-1)).toContain('name the goal with --goal');
  });

  it('has no command that decides a card: approving stays with the user', async () => {
    const { run, calls } = harness({ CEZ_GOAL_ID: 'login' });
    for (const word of ['approve', 'decide', 'decision']) expect(await run(word, 'a1')).toBe(2);
    expect(calls.some((call) => call.url.includes('/decision'))).toBe(false);
  });

  it('merge only ever proposes', async () => {
    const { run, calls, logs } = harness();
    expect(await run('merge', '--project', 'alpha', '4', '--reason', 'green')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { action: { type: 'merge-pr', projectId: 'alpha', number: 4 }, reason: 'green' } });
    expect(calls.at(-1)?.url).toMatch(/\/workspace\/managers\/m1\/actions$/);
    expect(logs.join()).toContain('approval');
  });

  it.each([
    [{ outcome: 'merged', result: 'Merged #4 automatically' }, /^Merged #4 automatically: merges are automatic/],
    [{ outcome: 'fallback', result: 'Checks are still running' }, /^not merged automatically: Checks are still running\./],
  ])('reports an automatic merge %j', async (autoMerge, said) => {
    actionsReply = { actionId: 'a1', status: autoMerge.outcome === 'fallback' ? 'pending' : 'done', autoMerge };
    const { run, logs } = harness();
    try {
      expect(await run('merge', '--project', 'alpha', '4')).toBe(0);
    } finally {
      actionsReply = undefined;
    }
    expect(logs[0]).toMatch(said);
    expect(logs).toHaveLength(autoMerge.outcome === 'fallback' ? 2 : 1);
  });

  it('says CI is still running when the merge waits on checks', async () => {
    actionsReply = { actionId: 'h1', status: 'pending', waitingOnChecks: true };
    const { run, logs } = harness();
    try {
      expect(await run('merge', '--project', 'alpha', '4')).toBe(0);
    } finally {
      actionsReply = undefined;
    }
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^waiting on checks: merging #4 has CI still running/);
    expect(logs[0]).toContain('Tell the user CI is still running');
  });

  it('says so when the proposal is already waiting, instead of claiming a new card', async () => {
    const { run, logs } = harness({}, {}, [{ id: 'a1', at: '2026-11-10T02:00:00.000Z' }]);
    expect(await run('merge', '--project', 'alpha', '4')).toBe(0);
    expect(logs.at(-1)).toMatch(/^already pending a1 \(proposed 2026-11-10T02:00:00.000Z\): merging #4 still waits/);
    expect(logs.at(-1)).toContain('No new card');
    const fresh = harness({}, {}, [{ id: 'other', at: '2026-11-10T02:00:00.000Z' }]);
    expect(await fresh.run('merge', '--project', 'alpha', '4')).toBe(0);
    expect(fresh.logs.at(-1)).toMatch(/^proposed a1: merging #4 waits/);
  });

  it('passes CEZ_GOAL_ID on merge and reports when an existing pending card was surfaced in this chat', async () => {
    actionsReply = { actionId: 'a1', status: 'pending', surfaced: true };
    const { run, calls, logs } = harness({ CEZ_GOAL_ID: 'goal-alpha' }, {}, [{ id: 'a1', at: '2026-11-10T02:00:00.000Z' }]);
    try {
      expect(await run('merge', '--project', 'alpha', '4')).toBe(0);
    } finally {
      actionsReply = undefined;
    }
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { action: { type: 'merge-pr', projectId: 'alpha', number: 4, goalId: 'goal-alpha' } } });
    expect(logs.at(-1)).toMatch(/^surfaced a1: merging #4 now waits for the user's approval in this chat/);
    expect(logs.at(-1)).toContain('no duplicate');
  });

  describe('automations', () => {
    const json = '{"name":"n","enabled":true,"enable":true}';

    it('never creates one enabled, however the definition spells it', async () => {
      const { run, calls } = harness();
      await run('automation', '--project', 'alpha', 'create', '--json', json);
      const post = calls.find((call) => call.method === 'POST');
      expect(post?.url).toMatch(/\/automations$/);
      expect(post?.body).not.toHaveProperty('enable');
      expect(post?.body).not.toHaveProperty('enabled');
    });

    it('links what it creates to the calling manager, unless told otherwise', async () => {
      const { run, calls } = harness();
      await run('automation', '--project', 'alpha', 'create', '--json', '{"name":"n","report":{"managerId":"someone-else","mode":"none"}}');
      await run('automation', '--project', 'alpha', 'add', '--name', 'Brief', '--cron', '45 7 * * *', '--prompt', 'brief', '--report-mode', 'failure-only');
      await run('automation', '--project', 'alpha', 'add', '--name', 'Quiet', '--cron', '45 7 * * *', '--prompt', 'brief', '--no-report');
      const posts = calls.filter((call) => call.method === 'POST' && /\/automations$/.test(call.url)).map((call) => (call.body as { report?: unknown }).report);
      expect(posts).toEqual([{ managerId: 'm1', mode: 'none' }, { managerId: 'm1', mode: 'notify-on-failure' }, undefined]);
      expect(calls.every((call) => !(call.body as { enable?: unknown } | undefined)?.enable)).toBe(true);
    });

    it('changes the link of an existing automation, to itself only', async () => {
      const { run, calls, errors } = harness();
      expect(await run('automation', '--project', 'alpha', 'report', 'a1', '--mode', 'failure-only')).toBe(0);
      expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: { report: { managerId: 'm1', mode: 'notify-on-failure' } } });
      expect(calls.at(-1)?.url).toMatch(/\/p\/alpha\/automations\/a1\/report$/);
      expect(await run('automation', '--project', 'alpha', 'report', 'a1', '--unlink')).toBe(0);
      expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: { report: null } });
      expect(await run('automation', '--project', 'alpha', 'report', 'a1', '--manager', 'other')).toBe(1);
      expect(errors.at(-1)).toContain('itself only');
    });

    it('an edit pauses, even one that asks for enabled', async () => {
      const { run, calls } = harness();
      await run('automation', '--project', 'alpha', 'update', 'a1', '--json', json);
      const put = calls.find((call) => call.method === 'PUT');
      expect(put?.body).toMatchObject({ enabled: false });
    });

    it.each([[['check', 'a1', '--execute']], [['run', 'a1']], [['delete', 'a1']], [['create', '--enable', '--json', '{}']]])('refuses %j in any turn', async (sub) => {
      const { run, calls } = harness();
      expect(await run('automation', '--project', 'alpha', ...sub)).toBe(1);
      expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    });

    it.each(['create', 'add', 'update', 'pause', 'mystery'])('a watch check refuses %s', async (sub) => {
      const { run, calls } = harness({ CEZ_MANAGER_TURN: 'watch' });
      expect(await run('automation', '--project', 'alpha', sub, 'a1')).toBe(1);
      expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    });

    it('a watch check may still read', async () => {
      const { run } = harness({ CEZ_MANAGER_TURN: 'watch' });
      expect(await run('automation', '--project', 'alpha', 'list')).toBe(0);
    });
  });

  it('renames, but not from a watch check', async () => {
    const { run, calls } = harness();
    expect(await run('rename', 'Mobile', 'Manager')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { name: 'Mobile Manager' } });
    const watching = harness({ CEZ_MANAGER_TURN: 'watch' });
    expect(await watching.run('rename', 'Pwned')).toBe(1);
    expect(watching.calls).toEqual([]);
  });

  it('cannot switch a manager off or on: rename sends the name alone, and nothing reaches the activity route', async () => {
    const { run, calls } = harness();
    expect(await run('rename', '{"active":false}')).toBe(0);
    expect(calls.at(-1)).toEqual(expect.objectContaining({ method: 'PATCH', body: { name: '{"active":false}' } }));
    expect(calls.some((call) => call.url.includes('/activity'))).toBe(false);
  });

  it('refuses to set up automations on a read-only project, and still reads them', async () => {
    const { run, calls } = harness({}, { access: 'read' });
    expect(await run('automation', '--project', 'alpha', 'create', '--json', '{"name":"n"}')).toBe(1);
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    expect(await run('automation', '--project', 'alpha', 'list')).toBe(0);
  });

  it('job add only proposes', async () => {
    const { run, calls, logs } = harness();
    expect(await run('job', 'add', '--name', 'Digest', '--every', '60', 'Summarize')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { action: { type: 'add-job', name: 'Digest', everyMinutes: 60, prompt: 'Summarize' } } });
    expect(logs.join()).toContain('approval');
    expect(logs.join()).toContain('Pass --goal <goal id>');
  });

  it('job add --cron proposes wall-clock schedules, and refuses a bad one before any request', async () => {
    const { run, calls } = harness();
    expect(await run('job', 'add', '--name', 'Report', '--cron', '0 18 L * *', '--cron', '0 9 * * 1-5', '--tz', 'Europe/Warsaw', 'Summarize')).toBe(0);
    expect(calls.at(-1)?.body).toMatchObject({ action: { type: 'add-job', everyMinutes: 1440, timeZone: 'Europe/Warsaw',
      schedules: [{ type: 'cron', expr: '0 18 L * *' }, { type: 'weekdays', hour: 9, minute: 0 }] } });
    const bad = harness();
    expect(await bad.run('job', 'add', '--name', 'R', '--cron', '* * * * *', 'x')).toBe(1);
    expect(await bad.run('job', 'add', '--name', 'R', '--cron', '0 9 * * 1', '--every', '60', 'x')).toBe(1);
    expect(bad.errors.join('\n')).toMatch(/every 5 minutes[\s\S]*not both/);
    expect(bad.calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('job add carries the goal it serves: --goal, else this goal chat', async () => {
    const named = harness();
    expect(await named.run('job', 'add', '--name', 'Digest', '--every', '60', '--goal', 'deps-goal', 'Summarize')).toBe(0);
    expect(named.calls.at(-1)?.body).toMatchObject({ action: { type: 'add-job', goalId: 'deps-goal' } });
    const inGoal = harness({ CEZ_GOAL_ID: 'g1' });
    expect(await inGoal.run('job', 'add', '--name', 'Digest', '--every', '60', 'Summarize')).toBe(0);
    expect(inGoal.calls.at(-1)?.body).toMatchObject({ action: { type: 'add-job', goalId: 'g1' } });
    expect(inGoal.logs.join()).not.toContain('no goal named');
  });

  it('task create prints the card', async () => {
    const { run, logs, calls } = harness();
    expect(await run('task', 'create', '--title', 'T', 'Do', 'it')).toBe(0);
    expect(calls.at(-1)?.body).toMatchObject({ projectId: 'alpha', task: 'Do it', title: 'T' });
    expect(logs).toContain('[[task:alpha/new]]');
  });

  it('task create names the chosen account, why, a queue wait and an out-of-limits warning; status lists account limits', async () => {
    const reply = {
      projectId: 'alpha', runId: 'new',
      agent: { runner: 'claude', agentProfile: 'first', account: 'first', label: 'Work', reason: 'explicit --account; claude Work is out of limits', queuedUntil: '2099-01-01T05:00:00.000Z' },
      warning: 'claude Work is out of usage limits until 2099-01-01T05:00:00.000Z; claude Home has capacity (--runner claude --account second)',
    };
    const accounts = [
      { runner: 'claude', agentProfile: 'first', account: 'first', label: 'Work', outOfLimitsUntil: '2099-01-01T05:00:00.000Z' },
      { runner: 'claude', agentProfile: 'second', account: 'second', label: 'Home' },
    ];
    const fetchStub = vi.fn(async (url: string | URL | Request) => String(url).endsWith('/tasks')
      ? Response.json(reply, { status: 201 })
      : Response.json({ ...snapshot, accounts })) as unknown as typeof fetch;
    const { run, logs } = harness({}, {}, [], { fetch: fetchStub });
    expect(await run('task', 'create', '--project', 'alpha', '--account', 'first', 'Do it')).toBe(0);
    expect(logs).toEqual([
      '[[task:alpha/new]]',
      'agent: --runner claude --account first — Work; explicit --account; claude Work is out of limits',
      'queued: Work is out of usage limits; the task starts when it resets at 2099-01-01T05:00:00.000Z',
      `warning: ${reply.warning}`,
    ]);
    // Without a free alternative there is no warning, and the queue line says so.
    const { warning: _warning, ...exhausted } = reply;
    const allHeld = vi.fn(async (url: string | URL | Request) => String(url).endsWith('/tasks')
      ? Response.json(exhausted, { status: 201 })
      : Response.json(snapshot)) as unknown as typeof fetch;
    const second = harness({}, {}, [], { fetch: allHeld });
    expect(await second.run('task', 'create', '--project', 'alpha', 'Do it')).toBe(0);
    expect(second.logs).toContain('queued: no allowed account has capacity; the task starts when Work resets at 2099-01-01T05:00:00.000Z');
    expect(second.logs.some((line) => line.startsWith('warning:'))).toBe(false);
    logs.length = 0;
    expect(await run('status')).toBe(0);
    expect(logs).toContain('account  --runner claude --account first  Work  out of usage limits until 2099-01-01T05:00:00.000Z');
    expect(logs).toContain('account  --runner claude --account second  Home  has capacity');
  });

  it('task create with --runner narrowed to exhausted accounts never claims no allowed account has capacity', async () => {
    // Exactly what the engine answers for this setup (engine.test.ts, "--runner narrowed to exhausted accounts").
    const reply = {
      projectId: 'alpha', runId: 'new-run',
      agent: {
        runner: 'codex', agentProfile: 'team', account: 'team', label: 'team login', queuedUntil: '2099-01-01T05:00:00.000Z',
        reason: 'default from manager settings: every allowed account for --runner codex is out of limits (codex work login out of limits until 2099-01-01T05:01:00.000Z; codex team login out of limits until 2099-01-01T05:00:00.000Z); queued on codex team login, the first to reset',
      },
      warning: '--runner codex has no account with capacity until 2099-01-01T05:00:00.000Z; claude first login has capacity (--runner claude --account first)',
    };
    const fetchStub = vi.fn(async (url: string | URL | Request) => String(url).endsWith('/tasks')
      ? Response.json(reply, { status: 201 })
      : Response.json(snapshot)) as unknown as typeof fetch;
    const { run, logs } = harness({}, {}, [], { fetch: fetchStub });
    expect(await run('task', 'create', '--project', 'alpha', '--runner', 'codex', 'Do it')).toBe(0);
    expect(logs).toEqual([
      '[[task:alpha/new-run]]',
      `agent: --runner codex --account team — team login; ${reply.agent.reason}`,
      'queued: team login is out of usage limits; the task starts when it resets at 2099-01-01T05:00:00.000Z',
      `warning: ${reply.warning}`,
    ]);
  });

  it('task create says when the project ignored --dispatch', async () => {
    const { run, logs } = harness();
    expect(await run('task', 'create', '--dispatch', 'Do', 'it')).toBe(0);
    expect(logs).toEqual(['[[task:alpha/new]]', 'dispatch ignored: alpha runs tasks in place']);
  });

  describe('content that does not fit a command', () => {
    it('forwards the newest user message server-side: nothing but the flag crosses the shell', async () => {
      const { run, calls, logs } = harness();
      expect(await run('task', 'create', '--title', 'Notes', '--attach-last-user-message', 'File', 'this')).toBe(0);
      expect(calls.at(-1)?.body).toEqual({ projectId: 'alpha', task: 'File this', title: 'Notes', fromMessage: 'last' });
      expect(logs.join('\n')).toContain('forwarded the user\'s message u1 verbatim: 20000 characters, 1 attachment');
      expect(logs.join('\n')).toContain('huge.mov');
    });

    it('needs no objective of its own when it forwards', async () => {
      const { run, calls } = harness();
      expect(await run('task', 'create', '--from-message', 'm-42')).toBe(0);
      expect(calls.at(-1)?.body).toEqual({ projectId: 'alpha', fromMessage: 'm-42' });
    });

    it('task say forwards too', async () => {
      const { run, calls, logs } = harness();
      expect(await run('task', 'say', 'r1', '--attach-last-user-message')).toBe(0);
      expect(calls.at(-1)?.body).toEqual({ projectId: 'alpha', runId: 'r1', fromMessage: 'last' });
      expect(logs.join('\n')).toContain('forwarded');
    });

    it('reads --file and --stdin verbatim, after the typed words', async () => {
      const text = 'Zażółć "gęślą" — it\'s $HOME `id`\nline 2';
      const readFile = vi.fn(async () => text);
      const { run, calls } = harness({}, {}, [], { readFile, readStdin: async () => text });
      expect(await run('task', 'create', '--file', 'files/t.txt', 'Summarize')).toBe(0);
      expect(readFile).toHaveBeenCalledWith('files/t.txt');
      expect(calls.at(-1)?.body).toMatchObject({ task: `Summarize\n\n${text}` });
      expect(await run('task', 'say', 'r1', '--stdin')).toBe(0);
      expect(calls.at(-1)?.body).toMatchObject({ runId: 'r1', text });
    });

    it('passes --allow-placeholder through, and refuses contradictory flags before any call', async () => {
      const { run, calls, errors } = harness();
      expect(await run('task', 'create', '--allow-placeholder', 'Fix the PASTE button')).toBe(0);
      expect(calls.at(-1)?.body).toMatchObject({ allowPlaceholder: true });
      const before = calls.length;
      expect(await run('task', 'create', '--attach-last-user-message', '--from-message', 'x')).toBe(1);
      expect(await run('task', 'create', '--file', 'a', '--stdin')).toBe(1);
      expect(await run('task', 'say', 'r1')).toBe(1);
      expect(calls.length).toBe(before);
      expect(errors.join()).toContain('not both');
    });

    it('says what it could not read', async () => {
      const { run, errors } = harness({}, {}, [], { readFile: async () => { throw new Error('ENOENT'); } });
      expect(await run('task', 'create', '--file', 'nope.txt')).toBe(1);
      expect(errors.join()).toContain('cannot read nope.txt');
    });
  });

  it('refuses a project it is not connected to before any tool call', async () => {
    const { run, errors, calls } = harness();
    expect(await run('merge', '--project', 'other', '4')).toBe(1);
    expect(errors.join()).toContain('not connected');
    expect(calls.every((call) => call.url.endsWith('/snapshot'))).toBe(true);
  });

  it('automation pins the project, and enable proposes instead of enabling', async () => {
    const { run, calls } = harness();
    expect(await run('automation', '--project', 'alpha', 'list')).toBe(0);
    expect(calls.at(-1)?.url).toContain('/p/alpha/automations');
    expect(await run('automation', '--project', 'alpha', 'enable', 'auto1')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ body: { action: { type: 'enable-automation', projectId: 'alpha', automationId: 'auto1' } } });
    expect(calls.some((call) => call.url.endsWith('/enable'))).toBe(false);
  });

  it('refuses to create an enabled automation', async () => {
    const { run, errors } = harness();
    expect(await run('automation', '--project', 'alpha', 'add', '--name', 'n', '--enable')).toBe(1);
    expect(errors.join()).toContain('paused');
  });

  it('a watch turn may read automations but not change them', async () => {
    const { run, errors } = harness({ CEZ_MANAGER_TURN: 'watch' });
    expect(await run('automation', '--project', 'alpha', 'list')).toBe(0);
    expect(await run('automation', '--project', 'alpha', 'pause', 'a')).toBe(1);
    expect(errors.join()).toContain('read-only');
  });

  describe('task lifecycle and strict parsing', () => {
    it('cancels a task with a reason and reports its dispatched children', async () => {
      const { run, calls, logs } = harness();
      expect(await run('task', 'cancel', '--project', 'alpha', 'r1', '--reason', 'review only')).toBe(0);
      expect(calls.at(-1)).toMatchObject({ url: 'http://x/api/v1/workspace/managers/m1/task-cancel', method: 'POST', body: { projectId: 'alpha', runId: 'r1', reason: 'review only' } });
      expect(logs.at(-1)).toBe('cancelled r1, and 2 dispatched tasks: c1, c2. Its worktree and branch are kept.');
    });

    it('a watch turn may not cancel', async () => {
      const { run, calls, errors } = harness({ CEZ_MANAGER_TURN: 'watch' });
      expect(await run('task', 'cancel', '--project', 'alpha', 'r1')).toBe(1);
      expect(errors.join('\n')).toContain('read-only');
      expect(calls.some((call) => call.url.endsWith('/task-cancel'))).toBe(false);
    });

    it('retries a task as a new one', async () => {
      const { run, calls, logs } = harness();
      expect(await run('task', 'retry', '--project', 'alpha', 'r1')).toBe(0);
      expect(calls.at(-1)).toMatchObject({ url: 'http://x/api/v1/workspace/managers/m1/task-retry', body: { projectId: 'alpha', runId: 'r1' } });
      expect(logs.at(-1)).toBe('[[task:alpha/retried]]');
    });

    it.each(['switch', 'retry'])('%s sends agent flags and prints the existing task card and switch', async (command) => {
      const { run, calls, logs } = harness();
      expect(await run('task', command, 'r1', '--runner', 'codex', '--account', 'work', '--model', 'gpt-6.2-sol', '--effort', 'high')).toBe(0);
      expect(calls.at(-1)).toMatchObject({
        url: `http://x/api/v1/workspace/managers/m1/task-${command}`,
        body: { projectId: 'alpha', runId: 'r1', runner: 'codex', agentProfile: 'work', model: 'gpt-6.2-sol', effort: 'high' },
      });
      expect(logs).toEqual(['[[task:alpha/r1]]', 'Switched from claude to codex by Release Manager']);
    });

    it('refuses an empty switch before contacting the cockpit', async () => {
      const { run, calls, errors } = harness();
      expect(await run('task', 'switch', 'r1')).toBe(1);
      expect(errors.at(-1)).toContain('choose at least one of --runner, --account, --model or --effort');
      expect(calls).toEqual([]);
    });

    it('sends --model and --effort, and refuses an effort it does not know', async () => {
      const { run, calls, errors } = harness();
      expect(await run('task', 'create', '--project', 'alpha', '--model', 'opus', '--effort', 'max', 'Review it')).toBe(0);
      expect(calls.at(-1)).toMatchObject({ url: 'http://x/api/v1/workspace/managers/m1/tasks', body: { model: 'opus', effort: 'max', task: 'Review it' } });
      expect(await run('task', 'say', '--project', 'alpha', 'r1', '--model', 'sonnet', '--effort', 'low', 'again')).toBe(0);
      expect(calls.at(-1)).toMatchObject({ url: 'http://x/api/v1/workspace/managers/m1/task-message', body: { runId: 'r1', text: 'again', model: 'sonnet', effort: 'low' } });
      const before = calls.length;
      expect(await run('task', 'create', '--project', 'alpha', '--effort', 'extreme', 'x')).toBe(1);
      expect(errors.at(-1)).toContain('--effort must be one of low, medium, high, max');
      expect(calls).toHaveLength(before);
    });

    it('task say --fresh asks for a fresh session; without it freshContext is absent', async () => {
      const { run, calls, logs } = harness();
      expect(await run('task', 'say', '--project', 'alpha', 'r1', '--fresh', 'Re-review PR 7')).toBe(0);
      expect(calls.at(-1)).toMatchObject({ url: 'http://x/api/v1/workspace/managers/m1/task-message', body: { runId: 'r1', text: 'Re-review PR 7', freshContext: true } });
      expect(logs.at(-1)).toBe('continued r1 in a fresh session');
      expect(await run('task', 'say', '--project', 'alpha', 'r1', 'again')).toBe(0);
      expect(calls.at(-1)?.body).not.toHaveProperty('freshContext');
    });

    it('an unknown subcommand fails instead of being read as a run id', async () => {
      const { run, calls, errors } = harness();
      expect(await run('task', 'foo')).toBe(1);
      expect(errors.at(-1)).toContain("unknown subcommand 'foo' for 'task'. Valid: create, files, log, say, switch, cancel, retry, follow, unfollow, needs-you, retrying, clear-call, or a run id");
      expect(await run('job', 'frob')).toBe(1);
      expect(errors.at(-1)).toContain("unknown subcommand 'frob' for 'job'. Valid: add, list, run, remove");
      expect(calls).toEqual([]);
    });

    it('still reads a run id, or its eight-character prefix', async () => {
      const { run, calls } = harness();
      expect(await run('task', '0123abcd', '--project', 'alpha')).toBe(0);
      expect(calls.at(-1)?.url).toBe('http://x/api/v1/workspace/managers/m1/task?projectId=alpha&runId=0123abcd');
      expect(await run('task', '--project', 'alpha', '0123abcd-1111-2222-3333-444455556666')).toBe(0);
    });

    it('an unknown command or flag names what is valid', async () => {
      const { run, errors } = harness();
      expect(await run('frobnicate')).toBe(2);
      expect(errors.at(-1)).toContain("unknown command 'frobnicate'. Valid: status, attention, tasks");
      expect(await run('task', 'cancel', '--project', 'alpha', 'r1', '--force')).toBe(1);
      expect(errors.at(-1)).toContain("unknown flag '--force' for 'task cancel'. Flags: --project, --reason. See: cez manager task cancel --help");
    });

    it('--help works on every command and subcommand, without a cockpit', async () => {
      const io = { fetch: vi.fn() as unknown as typeof fetch, log: vi.fn(), error: vi.fn() };
      for (const args of [['status', '--help'], ['task', '--help'], ['task', 'cancel', '-h'], ['task', 'say', '--help'], ['task', 'switch', '--help'], ['task', 'retry', '--help'], ['workflows', '--help'], ['merge', '--help'], ['job', 'add', '--help'], ['rename', '--help'], ['automation', '--help'], ['help', 'task', 'cancel']]) {
        io.log.mockClear();
        expect(await runManagerCommand(args, {}, io)).toBe(0);
        expect(String(io.log.mock.calls[0]?.[0])).toContain(`cez manager ${args[0] === 'help' ? 'task cancel' : args[0]}`);
      }
      io.log.mockClear();
      await runManagerCommand(['task', 'cancel', '--help'], {}, io);
      expect(String(io.log.mock.calls[0]?.[0])).toContain('--reason');
    });

    // #2258: a sandboxed connect is EPERM, not ECONNREFUSED; the agent needs the way out.
    it('says a sandbox blocked the call, and only then', async () => {
      const failing = (code: string) => ({
        fetch: vi.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code } }); }) as unknown as typeof fetch,
        log: vi.fn(),
        error: vi.fn(),
      });
      const env = { CEZ_API_URL: 'http://127.0.0.1:4321', CEZ_MANAGER_ID: 'm1' };
      const blocked = failing('EPERM');
      expect(await runManagerCommand(['status'], env, blocked)).toBe(1);
      expect(String(blocked.error.mock.calls[0]?.[0])).toBe(`cez manager: fetch failed\n${SANDBOX_BLOCKED_HINT}`);
      const down = failing('ECONNREFUSED');
      expect(await runManagerCommand(['status'], env, down)).toBe(1);
      expect(String(down.error.mock.calls[0]?.[0])).toBe('cez manager: fetch failed');
    });

    it('task create --help lists the workflows, and says so when it cannot', async () => {
      workflows = { workflows: [{ name: 'quick-task', description: 'One agent' }, { name: 'review-pr', description: 'Review a PR' }] };
      const { run, logs } = harness();
      expect(await run('task', 'create', '--help')).toBe(0);
      expect(logs.join('\n')).toContain('--effort');
      expect(logs.join('\n')).toContain('Workflows in alpha:');
      expect(logs.join('\n')).toContain('review-pr  Review a PR');
      const io = { fetch: vi.fn() as unknown as typeof fetch, log: vi.fn(), error: vi.fn() };
      expect(await runManagerCommand(['task', 'create', '--help'], {}, io)).toBe(0);
      expect(io.log.mock.calls.flat().join('\n')).toContain('Workflows: unavailable');
    });

    it('flags what each workflow can do, and keeps --json raw', async () => {
      workflows = { workflows: [
        { name: 'review-council', description: 'Council\nreview', capabilities: { push: true, openPr: true, postToGithub: false } },
        { name: 'review-pr', description: 'Review a PR', capabilities: { push: false, openPr: false, postToGithub: false } },
        { name: 'custom', description: '' },
      ] };
      const { run, logs } = harness();
      expect(await run('workflows', '--project', 'alpha')).toBe(0);
      expect(logs).toEqual([
        'review-council  Council review  [push, open-pr]',
        'review-pr  Review a PR  [read-only]',
        'custom  -  [capabilities unknown]',
      ]);
      logs.length = 0;
      expect(await run('workflows', '--project', 'alpha', '--json')).toBe(0);
      expect(JSON.parse(logs.join('\n'))).toEqual(workflows);
    });

    it('prints the raw list from a cockpit without capabilities', async () => {
      workflows = { workflows: [{ name: 'quick-task' }] };
      const { run, logs } = harness();
      expect(await run('workflows', '--project', 'alpha')).toBe(0);
      expect(JSON.parse(logs.join('\n'))).toEqual(workflows);
    });
  });
});

describe('memory and history (spec 2026-11-21-manager-short-sessions-and-memory)', () => {
  const why = 'r'.repeat(599) + '.';
  const memory = { entries: [{ key: 'full-prs', kind: 'feedback', text: 'Open full PRs', why, updatedAt: 't', source: 'user' }], limits: { entries: 40, bytes: 6144 }, usedBytes: 36 };
  const messages = Array.from({ length: 30 }, (_, i) => ({
    id: `m${i}`, seq: i, at: new Date(Date.parse('2026-11-21T00:00:00Z') + i * 3_600_000).toISOString(),
    ...(i % 2 === 0 ? { kind: 'user', text: `question ${i}` } : { kind: 'assistant', text: `answer ${i}`, turn: 'chat', streaming: false, commands: [] }),
  }));
  const fetchFor = (calls: Array<{ url: string; method: string; body?: unknown }>) => vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url: String(url), method: init?.method ?? 'GET', ...(body !== undefined ? { body } : {}) });
    if (String(url).includes('/memory')) return Response.json(memory);
    const before = Number(new URL(String(url)).searchParams.get('before') ?? Infinity);
    return Response.json({ messages: messages.filter((message) => message.seq < before).slice(-200), hasMore: false });
  }) as typeof fetch;

  it('lists rules by default and includes full why notes on request in text or JSON', async () => {
    const { run, logs } = harness({}, {}, [], { fetch: fetchFor([]) });
    expect(await run('memory', 'list')).toBe(0);
    expect(logs.at(-1)).toBe('full-prs  [feedback]  Open full PRs');
    expect(await run('memory', 'list', '--json')).toBe(0);
    expect(JSON.parse(logs.at(-1)!)).toEqual({
      ...memory,
      entries: [{ key: 'full-prs', kind: 'feedback', text: 'Open full PRs', updatedAt: 't', source: 'user' }],
    });
    expect(await run('memory', 'list', '--why')).toBe(0);
    expect(logs.at(-1)).toBe(`full-prs  [feedback]  Open full PRs  (why: ${why})`);
    expect(await run('memory', 'list', '--why', '--json')).toBe(0);
    expect(JSON.parse(logs.at(-1)!)).toEqual(memory);
  });

  it('shows one key with its full why using the scoped read, including during a watch', async () => {
    const fetch = fetchFor([]);
    const { run, logs, errors } = harness({ CEZ_MANAGER_TURN: 'watch', CEZ_MANAGER_TURN_TOKEN: 'turn-token' }, {}, [], { fetch });
    expect(await run('memory', 'show', 'full-prs')).toBe(0);
    expect(logs.at(-1)).toBe(`full-prs  [feedback]  Open full PRs  (why: ${why})`);
    expect(fetch).toHaveBeenLastCalledWith('http://x/api/v1/workspace/managers/m1/memory', {
      method: 'GET', headers: { [MANAGER_TURN_TOKEN_HEADER]: 'turn-token' },
    });
    expect(await run('memory', 'show', 'unknown')).not.toBe(0);
    expect(errors.at(-1)).toContain('no memory "unknown"');
  });

  it('documents how to read why notes and their write limit', async () => {
    const { run, logs, calls } = harness();
    expect(await run('memory', 'list', '--help')).toBe(0);
    expect(logs.at(-1)).toContain('memory list [--why] [--json]');
    expect(await run('memory', 'show', '--help')).toBe(0);
    expect(logs.at(-1)).toContain('memory show <key>');
    expect(await run('memory', 'set', '--help')).toBe(0);
    expect(logs.at(-1)).toContain('600-character limit');
    expect(calls).toEqual([]);
  });

  it('sets and removes memory', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const { run } = harness({}, {}, [], { fetch: fetchFor(calls) });
    expect(await run('memory', 'set', 'full-prs', '--kind', 'feedback', '--why', 'reviews start sooner', 'Open', 'full', 'PRs')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', url: 'http://x/api/v1/workspace/managers/m1/memory/full-prs', body: { kind: 'feedback', text: 'Open full PRs', why: 'reviews start sooner', source: 'manager' } });
    expect(await run('memory', 'remove', 'full-prs')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE' });
  });

  it('reviews goal memory read-only in a goal turn and attaches the compact token to a retry', async () => {
    const token = '30fdda6a-4c38-40c3-9dd7-c4d76d1a947e';
    const review = {
      ...memory,
      entries: [{ key: 'full-prs', kind: 'feedback', text: 'Open full PRs' }],
      duplicates: [{ source: 'goal checklist', keys: ['full-prs'] }],
      longest: [{ key: 'full-prs', bytes: 36 }],
      retry: { key: 'another-rule', token },
    };
    const fetch = vi.fn(async (url: string | URL | Request) => Response.json(String(url).endsWith('/compact') ? review : memory));
    const { run, logs } = harness({ CEZ_GOAL_ID: 'goal-a', CEZ_MANAGER_TURN_TOKEN: 'turn-token' }, {}, [], { fetch });
    expect(await run('memory', 'compact')).toBe(0);
    expect(logs.join('\n')).toContain('Likely duplicates with goal checklist: full-prs');
    expect(logs.join('\n')).toContain(`--after-compact ${token}`);
    expect(logs.join('\n')).not.toContain(why);
    expect(fetch).toHaveBeenLastCalledWith('http://x/api/v1/workspace/managers/m1/goals/goal-a/memory/compact', {
      method: 'GET', headers: { [MANAGER_TURN_TOKEN_HEADER]: 'turn-token' },
    });
    expect(await run('memory', 'set', 'another-rule', '--kind', 'feedback', '--after-compact', token, 'Use UTC dates')).toBe(0);
    expect(fetch).toHaveBeenLastCalledWith('http://x/api/v1/workspace/managers/m1/goals/goal-a/memory/another-rule', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ kind: 'feedback', text: 'Use UTC dates', source: 'manager', retryToken: token }),
    }));
  });

  it.each([
    { args: ['list'], suffix: '', method: 'GET' },
    { args: ['show', 'full-prs'], suffix: '', method: 'GET' },
    { args: ['set', 'full-prs', '--kind', 'feedback', 'Use sortable dates'], suffix: '/full-prs', method: 'PUT' },
    { args: ['remove', 'full-prs'], suffix: '/full-prs', method: 'DELETE' },
    { args: ['compact', '--json'], suffix: '/compact', method: 'GET' },
  ])('selects and validates one memory scope for $args', async ({ args, suffix, method }) => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const { run, errors } = harness({ CEZ_GOAL_ID: 'goal-a' }, {}, [], { fetch: fetchFor(calls) });
    const base = 'http://x/api/v1/workspace/managers/m1';
    for (const [flags, path] of [
      [[], '/goals/goal-a'],
      [['--goal', 'goal-b'], '/goals/goal-b'],
      [['--workspace'], ''],
    ] as const) {
      expect(await run('memory', ...args, ...flags)).toBe(0);
      expect(calls.at(-1)).toMatchObject({ method, url: `${base}${path}/memory${suffix}` });
    }
    expect(await run('memory', ...args, '--workspace', '--goal', 'goal-b')).toBe(1);
    expect(errors.at(-1)).toContain('--goal and --workspace');
    expect(await run('memory', ...args, '--goal=')).toBe(1);
    expect(errors.at(-1)).toContain('--goal needs a goal id');
    expect(await run('memory', ...args, '--goal', 'goal-a', '--goal', 'goal-b')).toBe(1);
    expect(errors.at(-1)).toContain('pass --goal once');
    expect(calls).toHaveLength(3);
  });

  it('refuses a bad key or kind, and any write during a watch', async () => {
    const { run, errors } = harness({}, {}, [], { fetch: fetchFor([]) });
    expect(await run('memory', 'set', 'Bad Key', '--kind', 'feedback', 'x')).not.toBe(0);
    expect(await run('memory', 'set', 'ok', '--kind', 'whim', 'x')).not.toBe(0);
    const watch = harness({ CEZ_MANAGER_TURN: 'watch' }, {}, [], { fetch: fetchFor([]) });
    expect(await watch.run('memory', 'set', 'ok', '--kind', 'feedback', 'x')).not.toBe(0);
    expect(watch.errors.join('\n')).toContain('read-only');
    expect(errors.join('\n')).toContain('lowercase');
  });

  it('prints the newest matching messages oldest first, filtered by --since and --grep', async () => {
    const { run, logs } = harness({}, {}, [], { fetch: fetchFor([]) });
    expect(await run('history', '--limit', '3')).toBe(0);
    expect(logs.at(-1)).toMatch(/^[^\n]*answer 27[\s\S]*question 28[\s\S]*answer 29$/);
    expect(await run('history', '--grep', 'ANSWER 1', '--limit', '200')).toBe(0);
    expect(logs.at(-1)!.split('\n\n').map((line) => line.replace(/^.*?: /, ''))).toEqual(['answer 1', 'answer 11', 'answer 13', 'answer 15', 'answer 17', 'answer 19']);
    expect(await run('history', '--since', '2026-11-21T27:00Z')).not.toBe(0);
  });

  it('reads --since as a duration or an ISO time', () => {
    const now = Date.parse('2026-11-21T12:00:00Z');
    expect(sinceOf('2h', now)).toBe(now - 7_200_000);
    expect(sinceOf('1d', now)).toBe(now - 86_400_000);
    expect(sinceOf('2026-11-21T10:00:00Z', now)).toBe(Date.parse('2026-11-21T10:00:00Z'));
    expect(sinceOf('soon', now)).toBeUndefined();
  });
});

describe('compact listings (spec 2026-11-21-manager-short-sessions-and-memory § 2.4)', () => {
  const busy = {
    generatedAt: '',
    attention: [
      { key: 'w', kind: 'task-needs-you', projectId: 'alpha', title: 'Gate', runId: 'r0' },
      ...Array.from({ length: 3 }, (_, i) => ({ key: `f${i}`, kind: 'task-finished', projectId: 'alpha', title: `Done ${i}`, runId: `d${i}` })),
    ],
    projects: [{
      projectId: 'alpha', name: 'alpha', available: true, prs: [],
      tasks: [
        { runId: 'live', title: 'Live', status: 'running', workflow: 'w', childCount: 0, startedBy: 'user' },
        ...Array.from({ length: 25 }, (_, i) => ({ runId: `d${i}`, title: `Done ${i}`, status: 'done', workflow: 'w', childCount: 0, startedBy: 'user', lastActivityAt: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z` })),
      ],
    }],
  };
  const fetchBusy = vi.fn(async () => Response.json(busy)) as typeof fetch;

  it('hides finished tasks from attention unless --all', async () => {
    const { run, logs } = harness({}, {}, [], { fetch: fetchBusy });
    expect(await run('attention')).toBe(0);
    expect(logs).toEqual(['task-needs-you  alpha  r0  Gate', '(3 finished tasks the user has not opened yet: --all lists them)']);
    logs.length = 0;
    expect(await run('attention', '--all')).toBe(0);
    expect(logs).toHaveLength(4);
  });

  it('lists unfinished tasks and the 20 newest finished ones', async () => {
    const { run, logs } = harness({}, {}, [], { fetch: fetchBusy });
    expect(await run('tasks')).toBe(0);
    expect(logs).toHaveLength(22);
    expect(logs[0]).toContain('live  running');
    expect(logs.join('\n')).toContain('d24  done');
    expect(logs.join('\n')).not.toContain('d4  done');
    expect(logs.at(-1)).toBe('alpha: 5 older finished tasks not shown (--all lists them)');
  });

  it('caps a listing and counts what it cut', () => {
    expect(capped(['aaaa', 'bbbb', 'cccc'], 10)).toEqual(['aaaa', 'bbbb', '… 1 more line: narrow with --project, or use --all or --json']);
    expect(capped(['aaaa'], undefined)).toEqual(['aaaa']);
    expect(recentTasks([{ status: 'cancelled' }, { status: 'failed' }]).hidden).toBe(0);
  });
});

describe('cez-manager --file stays inside the manager', () => {
  it('reads files/ and attachments, and refuses anything else, symlinks included', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const home = mkdtempSync(join(tmpdir(), 'cez-manager-file-'));
    const base = join(home, 'managers', 'm1');
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(join(base, 'workdir'));
    try {
      mkdirSync(join(base, 'workdir', 'files'), { recursive: true });
      mkdirSync(join(base, 'attachments'), { recursive: true });
      writeFileSync(join(base, 'workdir', 'files', 'task.md'), 'objective');
      writeFileSync(join(base, 'attachments', 'note.txt'), 'attached');
      const secret = join(home, 'secret.txt');
      writeFileSync(secret, 'do not read');
      symlinkSync(secret, join(base, 'workdir', 'files', 'link.md'));
      const otherWorkdir = join(home, 'managers', 'm2', 'workdir');
      const siblingWorkdir = join(base, 'workdir-x');
      for (const dir of [otherWorkdir, siblingWorkdir]) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'task.md'), 'out of scope');
      }
      const env = { CEZ_HOME: home, CEZ_MANAGER_ID: 'm1' };
      expect(await readManagerFile(join(base, 'workdir', 'files', 'task.md'), env)).toBe('objective');
      expect(await readManagerFile(join(base, 'attachments', 'note.txt'), env)).toBe('attached');
      for (const path of [secret, join(base, 'workdir', 'files', 'link.md'), join(base, 'workdir', '..', '..', '..', 'secret.txt')]) {
        await expect(readManagerFile(path, env)).rejects.toThrow("only files in the manager's workdir (files/) or its attachments can be read");
      }
      // Through the command: the default reader is the confined one.
      const { run, errors, calls } = harness({ CEZ_HOME: home });
      expect(await run('task', 'create', '--file', 'files/task.md', 'Summarize')).toBe(0);
      expect(calls.at(-1)?.body).toMatchObject({ task: 'Summarize\n\nobjective' });
      const before = calls.length;
      for (const path of [secret, join(otherWorkdir, 'task.md'), join(siblingWorkdir, 'task.md')]) {
        expect(await run('task', 'create', '--file', path, 'Summarize')).toBe(1);
        expect(errors.at(-1)).toContain(`cannot read ${path}: only files in the manager's workdir`);
      }
      expect(calls.filter((call) => call.method === 'POST')).toHaveLength(calls.slice(0, before).filter((call) => call.method === 'POST').length);
    } finally {
      cwd.mockRestore();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
