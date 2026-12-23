import { describe, expect, it, vi } from 'vitest';
import type { Routine } from '@open-mercato/cezar-contract';
import { pickRoutine, runManagerCommand, type ManagerCliIo } from './manager-cli.ts';

// `cez manager goal routine link|unlink` (spec 2026-12-16-multi-project-automations § 3).
const week = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0, waiting: 0 };
const routine = (id: string, name: string, extra: Partial<Routine> = {}): Routine => ({
  id, name, managerId: 'm1', goalId: null, enabled: true, pausedWithGoal: false,
  source: { kind: 'automation', projectId: 'web', automationId: id.split(':').at(-1)!, automationKind: 'schedule' },
  trigger: { kind: 'schedule', label: 'every day at 09:00' },
  target: { kind: 'run-task', projectId: 'web', workflow: 'quick-task', prompt: 'Review it' },
  reportMode: 'summary', runs: [], week, ...extra,
} as Routine);

const routines = [
  routine('automation:web:aaa111', 'Self-review my PRs', { target: { kind: 'run-task', projectId: 'web', workflow: 'quick-task', prompt: 'p', projectIds: ['web', 'api'] } }),
  routine('automation:api:bbb222', 'Dependency check'),
  routine('job:ccc333', 'Morning summary', { source: { kind: 'manager-job', managerId: 'm1', jobId: 'ccc333' }, goalId: 'g1' }),
];

function harness(env: Record<string, string> = {}) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const logs: string[] = [];
  const errors: string[] = [];
  const io: ManagerCliIo = {
    log: (line) => logs.push(line),
    error: (line) => errors.push(line),
    fetch: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url: String(url), method: init?.method ?? 'GET', ...(body !== undefined ? { body } : {}) });
      if (String(url).endsWith('/routines')) return Response.json({ routines });
      if (String(url).endsWith('/goals')) return Response.json({ goals: [{ id: 'g1', title: 'Keep PRs moving', status: 'active', kind: 'ongoing', taskCount: 0, taskRefs: [] }] });
      return Response.json({ goal: { id: 'g1' } });
    }) as typeof fetch,
  };
  const run = (...args: string[]) => runManagerCommand(args, { CEZ_API_URL: 'http://x', CEZ_MANAGER_ID: 'm1', ...env }, io);
  return { run, calls, logs, errors };
}

describe('cez manager goal routine', () => {
  it('picks a routine by id, project/automation, id prefix or exact name', () => {
    expect(pickRoutine(routines, 'automation:api:bbb222')).toMatchObject({ name: 'Dependency check' });
    expect(pickRoutine(routines, 'web/aaa111')).toMatchObject({ name: 'Self-review my PRs' });
    expect(pickRoutine(routines, 'ccc')).toMatchObject({ name: 'Morning summary' });
    expect(pickRoutine(routines, 'dependency check')).toMatchObject({ id: 'automation:api:bbb222' });
    expect(pickRoutine(routines, 'zzz')).toMatchObject({ error: expect.stringContaining('no routine zzz') });
  });

  it('links an automation with the projects it covers, so its tasks show in the goal', async () => {
    const { run, calls, logs } = harness();
    expect(await run('goal', 'routine', 'link', '--goal', 'g1', 'aaa111')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ url: 'http://x/api/v1/workspace/managers/m1/goals/g1/routines', method: 'POST', body: { kind: 'automation', projectId: 'web', automationId: 'aaa111', projectIds: ['web', 'api'] } });
    expect(logs.at(-1)).toContain('filed routine “Self-review my PRs”');
  });

  it('accepts its options before the action', async () => {
    const { run, calls } = harness();
    expect(await run('goal', 'routine', '--goal', 'g1', 'link', 'aaa111')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ url: 'http://x/api/v1/workspace/managers/m1/goals/g1/routines', method: 'POST' });
  });

  it('defaults to the goal chat it runs in, and unlinks only a routine of that goal', async () => {
    const { run, calls } = harness({ CEZ_GOAL_ID: 'g1' });
    expect(await run('goal', 'routine', 'unlink', 'ccc333')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ url: 'http://x/api/v1/workspace/managers/m1/goals/g1/routines/job%3Accc333', method: 'DELETE' });
    expect(await run('goal', 'routine', 'unlink', 'bbb222')).not.toBe(0);
  });

  it('is refused in a read-only watch check', async () => {
    const { run, calls, errors } = harness({ CEZ_MANAGER_TURN: 'watch' });
    expect(await run('goal', 'routine', 'link', '--goal', 'g1', 'aaa111')).not.toBe(0);
    expect(errors.join('\n')).toContain('read-only');
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('lists routines with their ids and goals', async () => {
    const { run, logs } = harness();
    expect(await run('goal', 'routine', '--list')).toBe(0);
    expect(logs.join('\n')).toContain('job:ccc333');
  });
});
