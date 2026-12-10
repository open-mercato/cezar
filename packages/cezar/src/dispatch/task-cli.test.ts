import { describe, expect, it } from 'vitest';
import { RUNNER_IDS } from '../core/agent-runner.ts';
import { runTaskCommand, type TaskCliIo } from './task-cli.ts';

function containsRunnerToken(text: string, runner: string): boolean {
  return new RegExp(`(?:^|[^A-Za-z0-9_-])${runner}(?=$|[^A-Za-z0-9_-])`).test(text);
}

/** The `cez task` CLI is a thin client: what is pinned is the request it builds from flags and
 *  env, and how it answers a refusal — never the engine, which has its own tests. */
describe('cez task', () => {
  const env = { CEZ_API_URL: 'http://127.0.0.1:4321/', CEZ_PROJECT_ID: 'proj', CEZ_TASK_ID: 'run-1' };

  const harness = (reply: { status: number; body: unknown }) => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const out: string[] = [];
    const err: string[] = [];
    const io: TaskCliIo = {
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
      log: (line) => out.push(line),
      error: (line) => err.push(line),
    };
    return { calls, out, err, io };
  };

  it('create posts the task order to the parent’s dispatch route, scoped to the project', async () => {
    const h = harness({ status: 201, body: { id: 'child-1', branch: 'cez/child1' } });
    const code = await runTaskCommand(
      ['create', 'Review the login flow', '--title', 'Review login', '--kind', 'review', '--review-of', 'cez/abc', '--budget', '2.5', '--tools', 'Read,Bash', '--scope', 'src/auth/**'],
      env,
      h.io,
    );
    expect(code).toBe(0);
    expect(h.calls[0]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/runs/run-1/dispatch');
    expect(JSON.parse(String(h.calls[0]?.init?.body))).toEqual({
      objective: 'Review the login flow',
      title: 'Review login',
      kind: 'review',
      review_of: ['cez/abc'],
      scope: 'src/auth/**',
      max_cost: 2.5,
      allowed_tools: ['Read', 'Bash'],
    });
    expect(h.out[0]).toContain('dispatched child-1 on branch cez/child1');
  });

  describe('goal items', () => {
    const routed = (routes: Record<string, { status: number; body: unknown }>) => {
      const calls: Array<{ url: string; body?: unknown }> = [];
      const out: string[] = [];
      const err: string[] = [];
      const io: TaskCliIo = {
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
          calls.push({ url: String(url), ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
          const key = Object.keys(routes).find((path) => String(url).includes(path))!;
          return new Response(JSON.stringify(routes[key]!.body), { status: routes[key]!.status, headers: { 'content-type': 'application/json' } });
        }) as typeof fetch,
        log: (line) => out.push(line),
        error: (line) => err.push(line),
      };
      return { calls, out, err, io };
    };
    const items = { status: 200, body: { goal: { managerId: 'm1', id: 'g1', title: 'Ship' }, items: [{ id: 'item-a1', title: 'Badge', done: false }] } };

    it('create --goal-item checks the item first, dispatches, then links the item to the new child', async () => {
      const h = routed({ '/goal-items/link': { status: 200, body: { managerId: 'm1', goalId: 'g1', item: {} } }, '/goal-items?': items, '/dispatch': { status: 201, body: { id: 'child-1', branch: 'cez/child1' } } });
      expect(await runTaskCommand(['create', 'Fix the badge', '--goal-item', 'g1/item-a1'], env, h.io)).toBe(0);
      expect(h.calls.map((call) => call.url)).toEqual([
        'http://127.0.0.1:4321/api/v1/workspace/goal-items?projectId=proj&runId=run-1',
        'http://127.0.0.1:4321/api/v1/p/proj/runs/run-1/dispatch',
        'http://127.0.0.1:4321/api/v1/workspace/goal-items/link',
      ]);
      expect(h.calls[1]?.body).toEqual({ objective: 'Fix the badge' });
      expect(h.calls[2]?.body).toEqual({ projectId: 'proj', callerRunId: 'run-1', goalId: 'g1', itemId: 'item-a1', runId: 'child-1' });
      expect(h.out.join('\n')).toContain('linked goal item g1/item-a1');
    });

    it('create refuses an item its goal does not have before dispatching anything', async () => {
      const h = routed({ '/goal-items?': items, '/dispatch': { status: 201, body: { id: 'child-1' } } });
      expect(await runTaskCommand(['create', 'Fix', '--item', 'item-zz'], env, h.io)).toBe(1);
      expect(h.err[0]).toContain('no checklist item item-zz in goal g1');
      expect(h.calls.some((call) => call.url.includes('/dispatch'))).toBe(false);
    });

    it.each([
      ['--kind', 'review'],
      ['--verify'],
      ['--tools', 'Read,Grep,Glob'],
      ['--review-of', 'cez/abc'],
    ])('refuses --goal-item for a non-implementing order (%j)', async (...flags) => {
      const h = routed({ '/goal-items?': items, '/dispatch': { status: 201, body: { id: 'child-1' } } });
      expect(await runTaskCommand(['create', 'Check the outcome', '--goal-item', 'item-a1', ...flags], env, h.io)).toBe(1);
      expect(h.err[0]).toContain('only implementation tasks');
      expect(h.calls).toEqual([]);
    });

    it('sends verification intent with a dispatch that does not link an item', async () => {
      const h = routed({ '/dispatch': { status: 201, body: { id: 'child-1' } } });
      expect(await runTaskCommand(['create', 'Check the outcome', '--verify'], env, h.io)).toBe(0);
      expect(h.calls[0]?.body).toEqual({ objective: 'Check the outcome', verification: true });
    });

    it('item link defaults to this task; items lists the goal', async () => {
      const h = routed({ '/goal-items/link': { status: 200, body: {} }, '/goal-items?': items });
      expect(await runTaskCommand(['item', 'link', 'item-a1'], env, h.io)).toBe(0);
      expect(h.calls[1]?.body).toMatchObject({ goalId: 'g1', itemId: 'item-a1', runId: 'run-1' });
      expect(await runTaskCommand(['items'], env, h.io)).toBe(0);
      expect(h.out.at(-1)).toContain('g1/item-a1  open  Badge');
    });
  });

  it('create surfaces a refusal with the server’s reason and a non-zero exit', async () => {
    const h = harness({ status: 409, body: { error: 'no budget left' } });
    expect(await runTaskCommand(['create', 'x'], env, h.io)).toBe(1);
    expect(h.err[0]).toContain('dispatch refused — no budget left');
  });

  it('report posts the report with array defaults filled and the verdict', async () => {
    const h = harness({ status: 200, body: { ok: true } });
    const code = await runTaskCommand(
      ['report', '--status', 'done', '--result', 'all green', '--evidence', 'npm test → 3 passed', '--evidence', 'src/a.ts:1', '--verdict', 'approve', '--suggestions', 'split billing'],
      env,
      h.io,
    );
    expect(code).toBe(0);
    expect(h.calls[0]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/runs/run-1/report');
    expect(JSON.parse(String(h.calls[0]?.init?.body))).toEqual({
      status: 'done',
      result: 'all green',
      evidence: ['npm test → 3 passed', 'src/a.ts:1'],
      side_effects: [],
      errors: [],
      suggestions: ['split billing'],
      verdict: 'approve',
    });
  });

  it('falls back to the unscoped API without a project id, and refuses without a server', async () => {
    const h = harness({ status: 200, body: { ok: true } });
    await runTaskCommand(['report', '--status', 'done', '--result', 'r'], { CEZ_API_URL: 'http://127.0.0.1:1', CEZ_TASK_ID: 'r1' }, h.io);
    expect(h.calls[0]?.url).toBe('http://127.0.0.1:1/api/v1/runs/r1/report');
    const none = harness({ status: 200, body: {} });
    expect(await runTaskCommand(['create', 'x'], { CEZ_TASK_ID: 'r1' }, none.io)).toBe(2);
    expect(none.err[0]).toContain('CEZ_API_URL is not set');
    expect(none.err[0]).toContain('stop and report that dispatch is unavailable');
    expect(none.calls).toHaveLength(0);
    const shell = harness({ status: 200, body: {} });
    expect(await runTaskCommand(['tree', 'r1'], {}, shell.io)).toBe(2);
    expect(shell.err[0]).toContain('CEZ_API_URL=http://127.0.0.1:4321 cez task tree <run id>');
    expect(shell.err[0]).not.toContain('only works inside a task');
    expect(shell.calls).toHaveLength(0);
  });

  it('answers --help on a subcommand instead of refusing it as an unknown option', async () => {
    const h = harness({ status: 200, body: {} });
    expect(await runTaskCommand(['create', '--help'], env, h.io)).toBe(0);
    expect(h.out[0]).toContain('cez task create');
    expect(h.calls).toHaveLength(0);
  });

  it('advertises every supported runner in help as a standalone token', async () => {
    const h = harness({ status: 200, body: {} });
    expect(await runTaskCommand(['help'], {}, h.io)).toBe(0);
    for (const runner of RUNNER_IDS) expect(containsRunnerToken(h.out[0] ?? '', runner)).toBe(true);
  });

  it('list prints the tree this task belongs to, indented, with status, cost and verdicts', async () => {
    const h = harness({
      status: 200,
      body: [
        { id: 'root-0000', title: 'Root', status: 'running', costUsd: 1.5, dispatch: { rootRunId: 'root-0000' } },
        { id: 'run-1', title: 'Me', status: 'running', costUsd: 0.2, branch: 'cez/run1', dispatch: { rootRunId: 'root-0000', parentRunId: 'root-0000' } },
        { id: 'kid-0000', title: 'Kid', status: 'done', costUsd: 0.1, dispatch: { rootRunId: 'root-0000', parentRunId: 'run-1', kind: 'review', report: { status: 'done', verdict: 'approve' } } },
        { id: 'other', title: 'Unrelated', status: 'done' },
      ],
    });
    expect(await runTaskCommand(['list'], env, h.io)).toBe(0);
    expect(h.out).toEqual([
      'root-000  running $1.50  Root',
      '  run-1  running $0.20  Me  [cez/run1]',
      '    kid-0000  done $0.10  Kid → done (approve)',
    ]);
  });

  describe('task tags (spec 2026-11-23-task-tags)', () => {
    /** Answers by URL: the run record, then the tag delta. */
    const routed = (run: { id: string; tags?: Array<{ id: string; name: string }> }) => {
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      const out: string[] = [];
      const err: string[] = [];
      const io: TaskCliIo = {
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
          calls.push({ url: String(url), init });
          const body = String(url).endsWith('/tags')
            ? { tags: [{ id: 'tt-newtag00001', name: 'batch' }] }
            : run;
          return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        }) as typeof fetch,
        log: (line) => out.push(line),
        error: (line) => err.push(line),
      };
      return { calls, out, err, io };
    };

    it('create sends --tag as names or ids', async () => {
      const h = harness({ status: 201, body: { id: 'child-1' } });
      await runTaskCommand(['create', 'x', '--tag', 'review batch', '--tag', 'tt-abcdefgh01'], env, h.io);
      expect(JSON.parse(String(h.calls[0]?.init?.body)).tags).toEqual([{ name: 'review batch' }, { id: 'tt-abcdefgh01' }]);
    });

    it('tag defaults to CEZ_TASK_ID, adds by name and id, removes by name and id, and prints the result', async () => {
      const h = routed({ id: 'run-1', tags: [{ id: 'tt-oldtag00001', name: 'Old' }] });
      const code = await runTaskCommand(['tag', '--add', 'batch', '--add', 'tt-abcdefgh01', '--remove', 'old', '--remove', 'tt-zzzzzzzz01'], env, h.io);
      expect(code).toBe(0);
      expect(h.calls[0]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/runs/run-1');
      expect(h.calls[1]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/runs/run-1/tags');
      expect(JSON.parse(String(h.calls[1]?.init?.body))).toEqual({
        add: [{ name: 'batch' }, { id: 'tt-abcdefgh01' }],
        remove: ['tt-oldtag00001', 'tt-zzzzzzzz01'],
      });
      expect(h.out).toEqual(['batch']);
    });

    it('tag on another run, and refuses a name the run does not carry', async () => {
      const h = routed({ id: 'other-run' });
      expect(await runTaskCommand(['tag', 'other-run', '--remove', 'nope'], env, h.io)).toBe(1);
      expect(h.err[0]).toContain('has no tag named "nope"');
      expect(await runTaskCommand(['tag', 'other-run'], env, routed({ id: 'other-run' }).io)).toBe(1);
    });
  });
});
