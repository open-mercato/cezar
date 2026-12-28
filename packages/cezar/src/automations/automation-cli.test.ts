import { describe, expect, it } from 'vitest';
import { RUNNER_IDS } from '../core/agent-runner.ts';
import { bodyFromAddFlags, cronPreview, parseEvery, runAutomationCommand, type AutomationCliIo } from './automation-cli.ts';
import { AUTOMATION_SCHEMA_REFERENCE } from './prompts.ts';

function containsRunnerToken(text: string, runner: string): boolean {
  return new RegExp(`(?:^|[^A-Za-z0-9_-])${runner}(?=$|[^A-Za-z0-9_-])`).test(text);
}

/** The `cez automation` CLI is a thin client: what is pinned is the request it builds from the
 *  definition and env, how it relays a refusal, and that it never talks to a server it was not
 *  given — never the routes, which have their own tests (`server/automations-api.test.ts`). */
describe('cez automation', () => {
  const env = { CEZ_API_URL: 'http://127.0.0.1:4321/', CEZ_PROJECT_ID: 'proj' };

  const definition = {
    name: 'Review new PRs',
    events: ['pull_request.opened'],
    intervalSeconds: 300,
    filters: { lookbackDays: 7, maxRecords: 25 },
    task: { prompt: 'Review #{{github.number}}', worktree: true, autonomous: true },
  };

  type Reply = { status: number; body?: unknown };
  const harness = (replies: Reply[] | ((url: string, init?: RequestInit) => Reply), files: Record<string, string> = {}, stdin = '') => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const out: string[] = [];
    const err: string[] = [];
    const queue = Array.isArray(replies) ? [...replies] : null;
    const io: AutomationCliIo = {
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        const reply = queue ? (queue.shift() ?? { status: 500, body: { error: 'unexpected call' } }) : (replies as (url: string, init?: RequestInit) => Reply)(String(url), init);
        return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
          status: reply.status,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
      log: (line) => out.push(line),
      error: (line) => err.push(line),
      readFile: async (path) => {
        if (!(path in files)) throw new Error(`ENOENT: ${path}`);
        return files[path]!;
      },
      readStdin: async () => stdin,
      sleep: async () => {},
    };
    return { calls, out, err, io };
  };

  describe('prepare scripts (spec 2026-12-15-automation-prepare-scripts)', () => {
    it('add --run builds a prepare block for repeated cron flags with a pinned zone', () => {
      expect(bodyFromAddFlags({
        name: 'Review new PRs', cron: ['0 9 * * 1-5', '0 18 L * *'], tz: 'Asia/Tokyo',
        run: 'scripts/new-prs.sh', 'json-output': true, cwd: 'worktree', timeout: '120',
        env: ['SINCE=24h'], 'max-output-kb': '4', 'agent-when': 'always',
      }, 'Review {{script.output}}')).toMatchObject({
        kind: 'schedule', timeZone: 'Asia/Tokyo', task: { prompt: 'Review {{script.output}}' },
        schedules: [{ type: 'weekdays', hour: 9, minute: 0 }, { type: 'cron', expr: '0 18 L * *' }],
        prepare: { run: 'scripts/new-prs.sh', output: 'json', cwd: 'worktree', timeoutSec: 120, env: { SINCE: '24h' }, maxOutputKb: 4, agentWhen: 'always' },
      });
    });

    it('add --run without a prompt is a script-only automation', () => {
      expect(bodyFromAddFlags({ name: 'Nightly backup', cron: '0 2 * * *', run: 'scripts/backup.sh' }, '')).toMatchObject({
        task: { prompt: '' }, prepare: { run: 'scripts/backup.sh', agentWhen: 'never' },
      });
    });

    it('refuses --run on a poll, its companions without it, and bad values', () => {
      expect(() => bodyFromAddFlags({ name: 'x', on: 'issue.opened', run: 'true' }, 'p')).toThrow('--run works with a schedule');
      expect(() => bodyFromAddFlags({ name: 'x', cron: '0 9 * * *', 'json-output': true }, 'p')).toThrow('go with --run');
      expect(() => bodyFromAddFlags({ name: 'x', cron: '0 9 * * *', run: 'true', timeout: '4000' }, 'p')).toThrow('--timeout wants');
      expect(() => bodyFromAddFlags({ name: 'x', cron: '0 9 * * *', run: 'true', 'agent-when': 'failure' }, '')).toThrow('--agent-when needs --prompt');
    });

    it('marks an agent\'s calls, so the cockpit can refuse to enable a script', async () => {
      const h = harness([{ status: 409, body: { error: 'An agent cannot enable an automation that runs a script' } }]);
      expect(await runAutomationCommand(['enable', 'a1'], { ...env, CEZ_TASK_ID: 't1' }, h.io)).toBe(1);
      expect((h.calls[0]?.init?.headers as Record<string, string>)['x-cez-agent']).toBe('task');
      const person = harness([{ status: 200, body: { automation: { id: 'a1', name: 'n' } } }]);
      await runAutomationCommand(['enable', 'a1'], env, person.io);
      expect((person.calls[0]?.init?.headers as Record<string, string>)['x-cez-agent']).toBeUndefined();
    });

    it('try prints the verdict and the prompt the agent would get', async () => {
      const h = harness([{ status: 200, body: { verdict: 'nothing', agentStarts: false, exitCode: 0, timedOut: false, durationMs: 1_500, stdout: '', stderr: '0 new PRs', summary: '0 new PRs' } }]);
      expect(await runAutomationCommand(['try', '--run', 'scripts/new-prs.sh', '--prompt', 'Review {{script.output}}'], env, h.io)).toBe(0);
      expect(h.calls[0]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/automations/prepare/try');
      expect(JSON.parse(String(h.calls[0]?.init?.body))).toEqual({ prepare: { run: 'scripts/new-prs.sh' }, prompt: 'Review {{script.output}}' });
      expect(h.out[0]).toBe('nothing to do in 1.5 s — no agent would start: 0 new PRs');
    });

    it('run reports a script that started instead of a task', async () => {
      const h = harness([{ status: 202, body: { preparing: true } }]);
      expect(await runAutomationCommand(['run', 'a1'], env, h.io)).toBe(0);
      expect(h.out[0]).toContain('its prepare script is running');
    });

    it('sends the saved automation id when trying a definition', async () => {
      const h = harness([
        { status: 200, body: { automation: { id: 'a1', prepare: { run: 'true', pins: [] }, task: { prompt: 'Review input' } } } },
        { status: 200, body: { verdict: 'nothing', agentStarts: false, exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '' } },
      ]);
      expect(await runAutomationCommand(['try', 'a1'], env, h.io)).toBe(0);
      expect(JSON.parse(String(h.calls[1]?.init?.body))).toEqual({ automationId: 'a1', prepare: { run: 'true' }, prompt: 'Review input' });
    });
  });

  describe('report to a manager', () => {
    const created = { status: 201, body: { automation: { id: 'a1', name: 'Brief', kind: 'schedule', enabled: false, schedule: { type: 'daily', hour: 7, minute: 45 }, report: { managerId: 'm1', mode: 'post-result' } } } };

    it('add --report-to-manager links to the named manager, with the mode mapped', async () => {
      const h = harness([created]);
      expect(await runAutomationCommand(['add', '--name', 'Brief', '--cron', '45 7 * * *', '--prompt', 'brief', '--report-to-manager', '--manager', 'm1', '--report-mode', 'failure-only'], env, h.io)).toBe(0);
      expect(JSON.parse(String(h.calls[0]?.init?.body))).toMatchObject({ report: { managerId: 'm1', mode: 'notify-on-failure' } });
      expect(h.out.join('\n')).toContain('reports to manager m1: every result');
    });

    it('a routine\'s task reports to the manager it serves when it asks to, and only then', async () => {
      const routine = { ...env, CEZ_TASK_ID: 'r1', CEZ_MANAGER_ID: 'm1' };
      const asked = harness([created]);
      expect(await runAutomationCommand(['add', '--name', 'Brief', '--cron', '45 7 * * *', '--prompt', 'brief', '--report-to-manager'], routine, asked.io)).toBe(0);
      expect(JSON.parse(String(asked.calls[0]?.init?.body))).toMatchObject({ report: { managerId: 'm1', mode: 'post-result' } });
      const plain = harness([created]);
      expect(await runAutomationCommand(['add', '--name', 'Brief', '--cron', '45 7 * * *', '--prompt', 'brief'], routine, plain.io)).toBe(0);
      expect(JSON.parse(String(plain.calls[0]?.init?.body)).report).toBeUndefined();
    });

    it('add without the flag sends no report; a flag with no manager is a usage error', async () => {
      const h = harness([created]);
      await runAutomationCommand(['add', '--name', 'Brief', '--cron', '45 7 * * *', '--prompt', 'brief'], env, h.io);
      expect(JSON.parse(String(h.calls[0]?.init?.body))).not.toHaveProperty('report');
      const bare = harness([]);
      expect(await runAutomationCommand(['add', '--name', 'Brief', '--cron', '45 7 * * *', '--prompt', 'brief', '--report-to-manager'], env, bare.io)).toBe(2);
      expect(bare.calls).toEqual([]);
      expect(await runAutomationCommand(['add', '--name', 'Brief', '--cron', '45 7 * * *', '--prompt', 'brief', '--report-to-manager', '--manager', 'm1', '--report-mode', 'loud'], env, bare.io)).toBe(2);
    });

    it('report shows, changes and drops the link', async () => {
      const current = { status: 200, body: created.body };
      const shown = harness([current]);
      expect(await runAutomationCommand(['report', 'a1', '--json'], env, shown.io)).toBe(0);
      expect(JSON.parse(shown.out.join('\n'))).toEqual({ id: 'a1', report: { managerId: 'm1', mode: 'post-result' } });
      expect(shown.calls).toHaveLength(1);
      const changed = harness([current, { status: 200, body: { automation: { ...created.body.automation, report: { managerId: 'm1', mode: 'none' } } } }]);
      expect(await runAutomationCommand(['report', 'a1', '--mode', 'none'], env, changed.io)).toBe(0);
      expect(changed.calls[1]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/automations/a1/report');
      expect(JSON.parse(String(changed.calls[1]?.init?.body))).toEqual({ report: { managerId: 'm1', mode: 'none' } });
      const dropped = harness([current, { status: 200, body: { automation: { ...created.body.automation, report: undefined } } }]);
      expect(await runAutomationCommand(['report', 'a1', '--unlink'], env, dropped.io)).toBe(0);
      expect(JSON.parse(String(dropped.calls[1]?.init?.body))).toEqual({ report: null });
      expect(dropped.out[0]).toContain('reports to no manager');
    });

    it('report --mode on an unlinked automation in a routine\'s task links it to the routine\'s manager', async () => {
      const unlinked = { status: 200, body: { automation: { ...created.body.automation, report: undefined } } };
      const routine = { ...env, CEZ_TASK_ID: 'r1', CEZ_MANAGER_ID: 'm9' };
      const h = harness([unlinked, { status: 200, body: { automation: { ...created.body.automation, report: { managerId: 'm9', mode: 'none' } } } }]);
      expect(await runAutomationCommand(['report', 'a1', '--mode', 'none'], routine, h.io)).toBe(0);
      expect(JSON.parse(String(h.calls[1]?.init?.body))).toEqual({ report: { managerId: 'm9', mode: 'none' } });
    });

    it('list --json prints the rows, link included', async () => {
      const h = harness([{ status: 200, body: { available: true, scheduler: { state: 'idle' }, timeZone: 'UTC', stats: {}, automations: [{ ...created.body.automation, counts: { launched: 0, duplicates: 0, errors: 0, matches: 0 }, runs7d: 0 }] } }]);
      expect(await runAutomationCommand(['list', '--json'], env, h.io)).toBe(0);
      expect(JSON.parse(h.out.join('\n'))[0].report).toEqual({ managerId: 'm1', mode: 'post-result' });
    });
  });

  it('partial updates preserve the union unless a timing replacement is explicit (#1818)', async () => {
    const schedule = { type: 'daily', hour: 4 };
    const schedules = [schedule, { type: 'weekly', day: 5, hour: 16 }];
    for (const patch of [{ name: 'Renamed' }, { schedule: { type: 'daily', hour: 7 } }, { schedules: [{ type: 'daily', hour: 8 }] }]) {
      const h = harness([
        { status: 200, body: { automation: { ...definition, id: 'a1', revision: 1, kind: 'schedule', enabled: false, schedule, schedules } } },
        { status: 200, body: { automation: { id: 'a1', name: 'Renamed', revision: 2, enabled: false } } },
      ]);
      expect(await runAutomationCommand(['update', 'a1', '--json', JSON.stringify(patch)], env, h.io)).toBe(0);
      const sent = JSON.parse(String(h.calls[1]?.init?.body));
      if ('schedule' in patch) expect(sent.schedules).toBeUndefined();
      else if ('schedules' in patch) { expect(sent.schedule).toBeUndefined(); expect(sent.schedules).toEqual(patch.schedules); }
      else expect(sent.schedules).toEqual(schedules);
    }
  });

  it('update keeps a pinned zone, pins one with --tz and unpins with --clear-tz or "timeZone": null', async () => {
    const stored = { ...definition, id: 'a1', revision: 1, kind: 'schedule', enabled: false, schedule: { type: 'cron', expr: '0 18 L * *' }, timeZone: 'Asia/Tokyo' };
    const sentFor = async (args: string[]) => {
      const h = harness([{ status: 200, body: { automation: stored } }, { status: 200, body: { automation: { id: 'a1', name: 'n', revision: 2, enabled: false } } }]);
      expect(await runAutomationCommand(['update', 'a1', ...args], env, h.io)).toBe(0);
      return JSON.parse(String(h.calls[1]?.init?.body));
    };
    expect((await sentFor(['--json', '{"name":"Renamed"}'])).timeZone).toBe('Asia/Tokyo');
    expect((await sentFor(['--tz', 'Europe/Lisbon'])).timeZone).toBe('Europe/Lisbon');
    expect(await sentFor(['--clear-tz'])).not.toHaveProperty('timeZone');
    expect(await sentFor(['--json', '{"timeZone":null}'])).not.toHaveProperty('timeZone');
    const h = harness([]);
    expect(await runAutomationCommand(['update', 'a1', '--tz', 'Mars/Olympus'], env, h.io)).not.toBe(0);
  });

  it('create posts the definition from --file to the project-scoped route, paused, and prints the cockpit link', async () => {
    const h = harness([{ status: 201, body: { automation: { id: 'auto-1', name: 'Review new PRs', enabled: false } } }], { '/tmp/def.json': JSON.stringify(definition) });
    const code = await runAutomationCommand(['create', '--file', '/tmp/def.json'], env, h.io);
    expect(code).toBe(0);
    expect(h.calls[0]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/automations');
    expect(h.calls[0]?.init?.method).toBe('POST');
    expect(JSON.parse(String(h.calls[0]?.init?.body))).toEqual(definition);
    expect(h.out[0]).toContain('created automation auto-1 "Review new PRs" — paused');
    expect(h.out[1]).toBe('cockpit: http://127.0.0.1:4321/p/proj/automations/auto-1');
    expect(h.out[2]).toContain('cez automation check auto-1');
  });

  it('create --enable (or a definition carrying enabled: true) sends the route’s enable flag, never a body key it refuses', async () => {
    const h = harness([
      { status: 201, body: { automation: { id: 'a', name: 'n', enabled: true } } },
      { status: 201, body: { automation: { id: 'b', name: 'n', enabled: true } } },
    ]);
    expect(await runAutomationCommand(['create', '--enable', '--json', JSON.stringify(definition)], env, h.io)).toBe(0);
    expect(JSON.parse(String(h.calls[0]?.init?.body))).toEqual({ ...definition, enable: true });
    expect(h.out[0]).toContain('ENABLED from a current-time baseline');
    expect(await runAutomationCommand(['create', '--json', JSON.stringify({ ...definition, enabled: true })], env, h.io)).toBe(0);
    const second = JSON.parse(String(h.calls[1]?.init?.body)) as Record<string, unknown>;
    expect(second.enable).toBe(true);
    expect('enabled' in second).toBe(false);
  });

  it('create reads the definition from stdin when neither --file nor --json is given', async () => {
    const h = harness([{ status: 201, body: { automation: { id: 'a', name: 'n', enabled: false } } }], {}, JSON.stringify(definition));
    expect(await runAutomationCommand(['create'], env, h.io)).toBe(0);
    expect(JSON.parse(String(h.calls[0]?.init?.body))).toEqual(definition);
    const empty = harness([], {}, '');
    expect(await runAutomationCommand(['create'], env, empty.io)).toBe(1);
    expect(empty.err[0]).toContain('no definition given');
    expect(empty.calls).toHaveLength(0);
  });

  it('create rejects malformed input before any request: invalid JSON, a non-object, both flags at once', async () => {
    const bad = harness([]);
    expect(await runAutomationCommand(['create', '--json', '{not json'], env, bad.io)).toBe(1);
    expect(bad.err[0]).toContain('not valid JSON');
    const array = harness([]);
    expect(await runAutomationCommand(['create', '--json', '[1]'], env, array.io)).toBe(1);
    expect(array.err[0]).toContain('must be a JSON object');
    const both = harness([], { '/d.json': '{}' });
    expect(await runAutomationCommand(['create', '--file', '/d.json', '--json', '{}'], env, both.io)).toBe(1);
    expect(both.err[0]).toContain('--file OR --json');
    expect([...bad.calls, ...array.calls, ...both.calls]).toHaveLength(0);
  });

  it('create relays the cockpit’s refusal — the automations-off 409 included — with a non-zero exit', async () => {
    const h = harness([{ status: 409, body: { error: 'GitHub automations are disabled — set CEZ_AUTOMATIONS=1 to enable them' } }]);
    expect(await runAutomationCommand(['create', '--json', JSON.stringify(definition)], env, h.io)).toBe(1);
    expect(h.err[0]).toBe('cez automation: create refused — GitHub automations are disabled — set CEZ_AUTOMATIONS=1 to enable them');
  });

  it('update reads the current definition, merges the patch over its editable keys, restates enabled and echoes the revision', async () => {
    const stored = { id: 'auto-1', revision: 3, enabled: true, createdAt: 't', updatedAt: 't', description: 'old', ...definition };
    const h = harness([
      { status: 200, body: { automation: stored } },
      { status: 200, body: { automation: { id: 'auto-1', name: 'Review new PRs', revision: 4, enabled: true } } },
    ]);
    const code = await runAutomationCommand(['update', 'auto-1', '--json', JSON.stringify({ intervalSeconds: 900, task: { prompt: 'new prompt' } })], env, h.io);
    expect(code).toBe(0);
    expect(h.calls[0]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/automations/auto-1');
    expect(h.calls[1]?.init?.method).toBe('PUT');
    expect(JSON.parse(String(h.calls[1]?.init?.body))).toEqual({
      name: 'Review new PRs',
      description: 'old',
      events: ['pull_request.opened'],
      intervalSeconds: 900,
      filters: { lookbackDays: 7, maxRecords: 25 },
      task: { prompt: 'new prompt' },
      enabled: true,
      expectedRevision: 3,
    });
    expect(h.out[0]).toContain('updated automation auto-1 "Review new PRs" (revision 4, enabled)');
  });

  it('check queues a preview, polls the workspace-level check until it completes, and launches nothing', async () => {
    let polls = 0;
    const h = harness((url, init) => {
      if (url.endsWith('/check')) return { status: 202, body: { checkId: 'chk-9' } };
      expect(url).toBe('http://127.0.0.1:4321/api/v1/automation-checks/chk-9');
      expect(init?.method).toBeUndefined();
      polls += 1;
      return polls < 3
        ? { status: 200, body: { id: 'chk-9', status: 'running' } }
        : { status: 200, body: { id: 'chk-9', status: 'complete', matches: 2, truncated: false } };
    });
    expect(await runAutomationCommand(['check', 'auto-1'], env, h.io)).toBe(0);
    expect(h.calls[0]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/automations/auto-1/check');
    expect(JSON.parse(String(h.calls[0]?.init?.body))).toEqual({ mode: 'preview' });
    expect(polls).toBe(3);
    expect(h.out[0]).toBe('preview: 2 matches right now — nothing was launched');
  });

  it('check --execute sends the execute mode, and a failed check exits non-zero with its error', async () => {
    const ok = harness([
      { status: 202, body: { checkId: 'c' } },
      { status: 200, body: { status: 'complete', matches: 1 } },
    ]);
    expect(await runAutomationCommand(['check', 'auto-1', '--execute'], env, ok.io)).toBe(0);
    expect(JSON.parse(String(ok.calls[0]?.init?.body))).toEqual({ mode: 'execute' });
    expect(ok.out[0]).toContain('execute: 1 match');
    const failed = harness([
      { status: 202, body: { checkId: 'c' } },
      { status: 200, body: { status: 'error', error: 'No GitHub remote is configured' } },
    ]);
    expect(await runAutomationCommand(['check', 'auto-1'], env, failed.io)).toBe(1);
    expect(failed.err[0]).toContain('check failed — No GitHub remote is configured');
  });

  it('list, show, enable, pause and delete address the project-scoped routes', async () => {
    const list = harness([{ status: 200, body: { available: true, automations: [
      { id: 'a1', name: 'One', enabled: true, events: ['issue.opened'], intervalSeconds: 300, counts: { launched: 2, duplicates: 0, errors: 1 }, state: { nextCheckAt: '2026-09-13T10:00:00.000Z' } },
      { id: 'a2', name: 'Two', enabled: false, events: ['pull_request.opened'], intervalSeconds: 3600, counts: { launched: 0, duplicates: 0, errors: 0 } },
    ] } }]);
    expect(await runAutomationCommand(['list'], env, list.io)).toBe(0);
    expect(list.calls[0]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/automations');
    expect(list.out[0]).toContain('a1  enabled  every 300s  issue.opened  launched 2, duplicates 0, errors 1  next 2026-09-13T10:00:00.000Z  One');
    expect(list.out[1]).toContain('a2  paused ');

    const show = harness([{ status: 200, body: { automation: { id: 'a1' }, state: { revision: 1 } } }]);
    expect(await runAutomationCommand(['show', 'a1'], env, show.io)).toBe(0);
    expect(JSON.parse(show.out[0]!)).toEqual({ automation: { id: 'a1' }, state: { revision: 1 } });

    const enable = harness([{ status: 200, body: { automation: { id: 'a1', name: 'One' } } }]);
    expect(await runAutomationCommand(['enable', 'a1'], env, enable.io)).toBe(0);
    expect(enable.calls[0]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/automations/a1/enable');
    expect(enable.calls[0]?.init?.method).toBe('POST');
    expect(enable.out[0]).toContain('enabled automation a1 "One" from a current-time baseline');

    const pause = harness([{ status: 200, body: { automation: { id: 'a1', name: 'One' } } }]);
    expect(await runAutomationCommand(['pause', 'a1'], env, pause.io)).toBe(0);
    expect(pause.calls[0]?.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/automations/a1/pause');

    const del = harness([{ status: 204 }]);
    expect(await runAutomationCommand(['delete', 'a1'], env, del.io)).toBe(0);
    expect(del.calls[0]?.init?.method).toBe('DELETE');
    expect(del.out[0]).toBe('deleted automation a1');
  });

  it('schema prints the reference without a server; every other command refuses without one', async () => {
    const schema = harness([]);
    expect(await runAutomationCommand(['schema'], {}, schema.io)).toBe(0);
    expect(schema.out[0]).toBe(AUTOMATION_SCHEMA_REFERENCE);
    const none = harness([]);
    expect(await runAutomationCommand(['list'], { CEZ_TASK_ID: 'run-1' }, none.io)).toBe(2);
    expect(none.err[0]).toContain('CEZ_API_URL is not set');
    expect(none.err[0]).toContain('Do not substitute a cron job');
    expect(none.calls).toHaveLength(0);
  });

  it('outside a task, a missing address is explained to the person instead of calling it task-only (#1080)', async () => {
    const none = harness([]);
    expect(await runAutomationCommand(['list'], {}, none.io)).toBe(2);
    expect(none.err[0]).toContain('CEZ_API_URL=http://127.0.0.1:4321 cez automation list');
    expect(none.err[0]).not.toContain('only works inside a task');
    expect(none.calls).toHaveLength(0);
  });

  it('falls back to the unscoped API and link without a project id', async () => {
    const h = harness([{ status: 201, body: { automation: { id: 'x', name: 'n', enabled: false } } }]);
    expect(await runAutomationCommand(['create', '--json', JSON.stringify(definition)], { CEZ_API_URL: 'http://127.0.0.1:1' }, h.io)).toBe(0);
    expect(h.calls[0]?.url).toBe('http://127.0.0.1:1/api/v1/automations');
    expect(h.out[1]).toBe('cockpit: http://127.0.0.1:1/automations/x');
  });

  it('prints usage for help and for an unknown command', async () => {
    const help = harness([]);
    expect(await runAutomationCommand(['help'], {}, help.io)).toBe(0);
    expect(help.out[0]).toContain('cez automation create');
    // `--runner` advertises the runners that exist — derived, so it cannot drop a runner the
    // server accepts or name one it rejects.
    expect(help.out[0]).toContain(`[--runner ${RUNNER_IDS.join('|')}]`);
    for (const runner of RUNNER_IDS) expect(containsRunnerToken(help.out[0] ?? '', runner)).toBe(true);
    const unknown = harness([]);
    expect(await runAutomationCommand(['frobnicate'], env, unknown.io)).toBe(2);
    expect(unknown.err[0]).toContain('unknown command "frobnicate"');
    const bare = harness([]);
    expect(await runAutomationCommand([], env, bare.io)).toBe(2);
  });

  describe('export and import (spec 2026-11-04-automations-and-config-export-import)', () => {
    const file = { format: 'cezar-automations', version: 1, exportedAt: '2026-11-05T00:00:00.000Z', automations: [definition] };
    const row = { index: 0, name: definition.name, kind: 'github', issues: [], warnings: [], runsCommands: false };

    it('exports the ids given to --out', async () => {
      const h = harness([{ status: 200, body: file }]);
      const written: Record<string, string> = {};
      h.io.writeFile = async (path, contents) => { written[path] = contents; };
      expect(await runAutomationCommand(['export', 'a1', 'a2', '--out', 'x.json'], env, h.io)).toBe(0);
      expect(h.calls[0]!.url).toBe('http://127.0.0.1:4321/api/v1/p/proj/automations/export?ids=a1%2Ca2');
      expect(JSON.parse(written['x.json']!)).toEqual(file);
    });

    it('previews without --apply and writes nothing', async () => {
      const h = harness([{ status: 200, body: { rows: [{ ...row, action: 'create' }], planDigest: 'd' } }], { 'f.json': JSON.stringify(file) });
      expect(await runAutomationCommand(['import', 'f.json'], env, h.io)).toBe(0);
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]!.url).toMatch(/\/automations\/import\/preview$/);
      expect(h.out.at(-1)).toMatch(/nothing was written/);
    });

    it('applies --on-conflict to the colliding rows and imports with the last digest', async () => {
      const h = harness([
        { status: 200, body: { rows: [{ ...row, action: 'skip', collision: { id: 'x', name: definition.name } }], planDigest: 'd1' } },
        { status: 200, body: { rows: [{ ...row, action: 'rename', newName: 'Review new PRs (imported)' }], planDigest: 'd2' } },
        { status: 201, body: { created: ['n1'], replaced: [], skipped: 0 } },
      ], { 'f.json': JSON.stringify(file) });
      expect(await runAutomationCommand(['import', 'f.json', '--on-conflict', 'rename', '--apply'], env, h.io)).toBe(0);
      expect(JSON.parse(String(h.calls[1]!.init?.body)).resolutions).toEqual({ 0: { action: 'rename' } });
      expect(JSON.parse(String(h.calls[2]!.init?.body))).toMatchObject({ planDigest: 'd2', resolutions: { 0: { action: 'rename' } } });
      expect(h.out.at(-1)).toMatch(/imported 1 new.*paused/);
    });

    it('renames, not replaces, a row that collides only inside the file', async () => {
      const h = harness([
        { status: 200, body: { rows: [{ ...row, action: 'skip', collision: { id: 'x', name: definition.name } }, { ...row, index: 1, action: 'skip', collision: { name: definition.name } }], planDigest: 'd1' } },
        { status: 200, body: { rows: [], planDigest: 'd2' } },
      ], { 'f.json': JSON.stringify(file) });
      expect(await runAutomationCommand(['import', 'f.json', '--on-conflict', 'replace'], env, h.io)).toBe(0);
      expect(JSON.parse(String(h.calls[1]!.init?.body)).resolutions).toEqual({ 0: { action: 'replace' }, 1: { action: 'rename' } });
    });

    it('refuses to apply while a row is blocked, and relays a 400', async () => {
      const blocked = harness([{ status: 200, body: { rows: [{ ...row, action: 'create', issues: ['unknown account'] }], planDigest: 'd' } }], { 'f.json': JSON.stringify(file) });
      expect(await runAutomationCommand(['import', 'f.json', '--apply'], env, blocked.io)).toBe(1);
      expect(blocked.calls).toHaveLength(1);
      const newer = harness([{ status: 400, body: { error: 'file.version: this file was written by a newer cezar (version 2)' } }], { 'f.json': '{}' });
      expect(await runAutomationCommand(['import', 'f.json'], env, newer.io)).toBe(1);
      expect(newer.err[0]).toMatch(/newer cezar/);
      const bad = harness([], { 'f.json': 'not json' });
      expect(await runAutomationCommand(['import', 'f.json'], env, bad.io)).toBe(1);
    });
  });
});

describe('cez automation add / run (spec 2026-09-14)', () => {
  const env = { CEZ_API_URL: 'http://127.0.0.1:4321', CEZ_PROJECT_ID: 'proj' };
  const harness = (replies: Array<{ status: number; body?: unknown }>) => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const out: string[] = [];
    const err: string[] = [];
    const io: AutomationCliIo = {
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        const reply = replies.shift() ?? { status: 500, body: { error: 'unexpected call' } };
        return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
      log: (line) => out.push(line),
      error: (line) => err.push(line),
      readFile: async (path) => (path === '/tmp/prompt.md' ? 'Bump deps on {{date}}' : Promise.reject(new Error('ENOENT'))),
      sleep: async () => {},
    };
    return { calls, out, err, io };
  };

  it('add --cron posts a schedule built from the flags and prints its label', async () => {
    const h = harness([{ status: 201, body: { automation: { id: 's1', name: 'Nightly', enabled: false, kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 } } } }]);
    const code = await runAutomationCommand(['add', '--name', 'Nightly', '--cron', '0 4 * * *', '--prompt-file', '/tmp/prompt.md', '--workflow', 'fix-and-verify', '--runner', 'claude', '--model', 'sonnet', '--dispatch', '--max-subtasks', '4', '--review-child'], env, h.io);
    expect(code).toBe(0);
    expect(JSON.parse(String(h.calls[0]?.init?.body))).toEqual({
      name: 'Nightly', kind: 'schedule', schedule: { type: 'daily', hour: 4, minute: 0 },
      task: { prompt: 'Bump deps on {{date}}', worktree: true, autonomous: true, workflow: 'fix-and-verify', runner: 'claude', model: 'sonnet', dispatch: { maxSubtasks: 4, reviewChild: true } },
    });
    expect(h.out[0]).toContain('paused — every day at 04:00');
    expect(h.out[2]).toContain('cez automation run s1');
  });

  it('add --on posts a GitHub poll with labels, authors and the interval; --enable rides along', async () => {
    const h = harness([{ status: 201, body: { automation: { id: 'g1', name: 'Triage', enabled: true, kind: 'github' } } }]);
    const code = await runAutomationCommand(['add', '--name', 'Triage', '--on', 'issue.opened,issue.labeled', '--every', '1h', '--label', 'bug', '--label', 'regression', '--author', 'alice', '--no-autonomous', '--enable', '--prompt', 'Read {{github.url}}'], env, h.io);
    expect(code).toBe(0);
    expect(JSON.parse(String(h.calls[0]?.init?.body))).toEqual({
      name: 'Triage', kind: 'github', events: ['issue.opened', 'issue.labeled'], intervalSeconds: 3600,
      filters: { lookbackDays: 7, maxRecords: 25, anyLabels: ['bug', 'regression'], authors: ['alice'] },
      task: { prompt: 'Read {{github.url}}', worktree: true, autonomous: false }, enable: true,
    });
    expect(h.out[0]).toContain('ENABLED from a current-time baseline');
  });

  it('cron answers an unknown flag as a usage error (exit 2), like add', async () => {
    const h = harness([]);
    expect(await runAutomationCommand(['cron', '0 9 * * 1-5', '--bogus'], env, h.io)).toBe(2);
    expect(h.err[0]).toContain('cez automation cron');
    expect(h.calls).toHaveLength(0);
  });

  it('add refuses a bad or too-frequent cron, and missing flags, as usage errors before any request', async () => {
    const h = harness([]);
    expect(await runAutomationCommand(['add', '--name', 'x', '--cron', '0 9 * *', '--prompt', 'p'], env, h.io)).toBe(2);
    expect(h.err[0]).toContain('cron needs 5');
    expect(h.err[0]).toContain('cez automation cron');
    expect(await runAutomationCommand(['add', '--name', 'x', '--cron', '* * * * *', '--prompt', 'p'], env, h.io)).toBe(2);
    expect(h.err[1]).toContain('every 5 minutes');
    expect(await runAutomationCommand(['add', '--name', 'x', '--cron', '0 9 * * 1', '--tz', 'Mars/Olympus', '--prompt', 'p'], env, h.io)).toBe(2);
    expect(h.err[2]).toContain('IANA');
    expect(await runAutomationCommand(['add', '--name', 'x', '--prompt', 'p'], env, h.io)).toBe(2);
    expect(await runAutomationCommand(['add', '--cron', '0 4 * * *', '--prompt', 'p'], env, h.io)).toBe(2);
    expect(await runAutomationCommand(['add', '--name', 'x', '--cron', '0 4 * * *', '--on', 'issue.opened', '--prompt', 'p'], env, h.io)).toBe(2);
    expect(h.calls).toEqual([]);
  });

  it('run posts to the run route and reports the queued task', async () => {
    const h = harness([{ status: 202, body: { runId: 'run-9' } }]);
    expect(await runAutomationCommand(['run', 's1'], env, h.io)).toBe(0);
    expect(h.calls[0]).toMatchObject({ url: 'http://127.0.0.1:4321/api/v1/p/proj/automations/s1/run', init: { method: 'POST' } });
    expect(h.out[0]).toContain('task run-9 is queued');
    const refused = harness([{ status: 409, body: { error: 'a GitHub automation is run through check with mode execute' } }]);
    expect(await runAutomationCommand(['run', 'g1'], env, refused.io)).toBe(1);
    expect(refused.err[0]).toContain('run refused — a GitHub automation is run through check');
  });

  it('parses --every and maps flags to a body', () => {
    expect(parseEvery('5m')).toBe(300);
    expect(parseEvery('2h')).toBe(7200);
    expect(parseEvery('90s')).toBe(90);
    expect(parseEvery('45')).toBe(45);
    expect(() => parseEvery('soon')).toThrow('--every');
    expect(bodyFromAddFlags({ name: 't', cron: '0 4 * * *', tag: ['nightly', 'deps'] }, 'p')).toMatchObject({ task: { tags: [{ name: 'nightly' }, { name: 'deps' }] } });
    expect(bodyFromAddFlags({ name: 'w', cron: '30 7 * * 1-5' }, 'p')).toMatchObject({ kind: 'schedule', schedule: { type: 'weekdays', hour: 7, minute: 30 } });
  });

  it('maps repeated --cron and --tz to schedules, keeping legacy shapes where they fit (spec 2026-12-15-cron-schedules)', () => {
    expect(bodyFromAddFlags({ name: 'w', cron: ['0 9 * * *', '30 17 * * 2,4'], tz: 'Asia/Tokyo' }, 'p')).toEqual(expect.objectContaining({
      kind: 'schedule', timeZone: 'Asia/Tokyo',
      schedules: [{ type: 'daily', hour: 9, minute: 0 }, { type: 'cron', expr: '30 17 * * 2,4' }],
    }));
    expect(bodyFromAddFlags({ name: 'w', cron: ['0 18 L * *'] }, 'p')).toMatchObject({ schedule: { type: 'cron', expr: '0 18 L * *' } });
    expect(() => bodyFromAddFlags({ name: 'w', on: 'issue.opened', tz: 'UTC' }, 'p')).toThrow('--tz');
  });

  it('cron previews an expression without a cockpit', async () => {
    const h = harness([]);
    expect(await runAutomationCommand(['cron', '0 18 L * *', '--tz', 'UTC', '--count', '3'], {}, h.io)).toBe(0);
    expect(h.out[0]).toBe('On the last day of every month at 18:00 (UTC)');
    expect(h.out).toHaveLength(4);
    expect(cronPreview(['0 9 L 2 *'], { timeZone: 'UTC', count: 2, now: Date.UTC(2027, 0, 1) }).lines).toEqual([
      'On the last day of February at 09:00 (UTC)', '  Sun, 28 Feb 2027, 09:00', '  Tue, 29 Feb 2028, 09:00',
    ]);
    expect(await runAutomationCommand(['cron', '0 0 30 2 *'], {}, h.io)).toBe(2);
    expect(h.err.at(-1)).toContain('never runs');
    expect(h.calls).toEqual([]);
  });

  it('maps --at to a one-time schedule and refuses what is not a date and time (#771)', () => {
    expect(bodyFromAddFlags({ name: 'later', at: '2026-10-05 23:00' }, 'p')).toMatchObject({ kind: 'schedule', schedule: { type: 'once', date: '2026-10-05', hour: 23, minute: 0 } });
    expect(bodyFromAddFlags({ name: 'later', at: '2026-10-05T07:30', kind: 'schedule' }, 'p')).toMatchObject({ schedule: { type: 'once', date: '2026-10-05', hour: 7, minute: 30 } });
    for (const bad of ['2026-02-30 10:00', '2026-10-05 24:00', 'tonight']) {
      expect(() => bodyFromAddFlags({ name: 'later', at: bad }, 'p'), bad).toThrow('--at');
    }
    expect(() => bodyFromAddFlags({ name: 'later', at: '2026-10-05 23:00', cron: '0 4 * * *' }, 'p')).toThrow('not both');
    expect(() => bodyFromAddFlags({ name: 'later', at: '2026-10-05 23:00', on: 'issue.opened' }, 'p')).toThrow('not both');
  });
});

it('tracker flags build a provider event trigger with a 30 minute default', () => {
  expect(bodyFromAddFlags({ name: 'Jira work', kind: 'tracker', on: 'issue.status_changed', 'to-status': ['todo-id'] }, 'Implement')).toMatchObject({
    kind: 'tracker', intervalSeconds: 1800,
    trackerTrigger: { events: ['issue.status_changed'], targetStatusIds: ['todo-id'] },
  });
});
it('rejects tracker-only filters on GitHub flags instead of silently dropping them', () => {
  expect(() => bodyFromAddFlags({ name: 'work', on: 'issue.opened', 'to-status': ['todo'] }, 'Implement')).toThrow(/tracker/);
});

it('tracker add resolves the project association before posting the trigger', async () => {
  const association = { kind: 'jira', source: { id: 'cloud', webUrl: 'https://example.atlassian.net' }, externalId: '100', externalName: 'Team', connectionId: '11111111-1111-4111-8111-111111111111' };
  const calls: Array<{ url: string; body?: unknown }> = [];
  const errors: string[] = [];
  const code = await runAutomationCommand(['add', '--kind', 'tracker', '--name', 'Jira work', '--on', 'issue.status_changed', '--to-status', 'todo-id', '--require-label', 'bug', '--require-label', 'urgent', '--prompt', 'Implement'], { CEZ_API_URL: 'http://localhost:4321', CEZ_PROJECT_ID: 'project' }, {
    fetch: (async (input, init) => {
      const url = String(input); calls.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      return new Response(JSON.stringify(url.endsWith('/automation-options')
        ? { available: true, association, events: ['issue.status_changed'], statuses: [{ id: 'todo-id', name: 'To Do' }], labels: [], limitations: [] }
        : { automation: { id: 'auto', name: 'Jira work', kind: 'tracker', enabled: false } }), { status: url.endsWith('/automation-options') ? 200 : 201, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch,
    log: () => {}, error: message => errors.push(message),
  });
  expect(errors).toEqual([]); expect(code).toBe(0);
  expect(calls[0]?.url).toBe('http://localhost:4321/api/v1/p/project/tracker/automation-options');
  expect(calls[1]?.body).toMatchObject({ trackerTrigger: { association, events: ['issue.status_changed'], targetStatusIds: ['todo-id'], requiredLabels: ['bug', 'urgent'] } });
});

it('rejects required tracker labels on other automation kinds', () => {
  expect(() => bodyFromAddFlags({ name: 'work', on: 'issue.opened', 'require-label': ['bug'] }, 'Implement')).toThrow(/tracker/);
});

describe('cez automation tracker write grants', () => {
  const env = { CEZ_API_URL: 'http://127.0.0.1:4321/', CEZ_PROJECT_ID: 'proj' };
  const trigger = { events: ['issue.opened'], association: { kind: 'linear', source: { id: 's', webUrl: 'https://linear.app/a' }, externalId: 't', externalName: 'T' } };
  const tracker = { name: 'Linear work', kind: 'tracker', intervalSeconds: 1800, filters: { lookbackDays: 7, maxRecords: 25 }, task: { prompt: 'Do {{tracker.key}}', worktree: true }, trackerTrigger: trigger };
  const run = async (args: string[], current?: Record<string, unknown>) => {
    const bodies: unknown[] = [];
    const err: string[] = [];
    const io: AutomationCliIo = {
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        if (init?.body) bodies.push(JSON.parse(String(init.body)));
        const body = init?.method ? { automation: { id: 'a', name: 'n', revision: 2, enabled: false } } : { automation: current };
        return new Response(JSON.stringify(body), { status: init?.method === 'POST' ? 201 : 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
      log: () => {}, error: (line) => err.push(line),
    };
    return { code: await runAutomationCommand(args, env, io), bodies, err };
  };
  it('creates tracker automations read-only and refuses a write grant', async () => {
    const created = await run(['create', '--json', JSON.stringify(tracker)]);
    expect(created.bodies[0]).toMatchObject({ trackerTrigger: { access: { version: 1, writes: [] } } });
    const widened = await run(['create', '--json', JSON.stringify({ ...tracker, trackerTrigger: { ...trigger, access: { version: 1, writes: ['comment'] } } })]);
    expect(widened.code).not.toBe(0);
    expect(widened.bodies).toEqual([]);
    expect(widened.err.join(' ')).toContain('automation editor');
  });
  it('keeps existing grants on update and refuses to add one', async () => {
    const current = { ...tracker, enabled: true, revision: 1, trackerTrigger: { ...trigger, access: { version: 1, writes: ['comment'] } } };
    const kept = await run(['update', 'a', '--json', JSON.stringify({ trackerTrigger: trigger })], current);
    expect(kept.bodies[0]).toMatchObject({ trackerTrigger: { access: { writes: ['comment'] } } });
    const widened = await run(['update', 'a', '--json', JSON.stringify({ trackerTrigger: { ...trigger, access: { version: 1, writes: ['comment', 'transition'] } } })], current);
    expect(widened.code).not.toBe(0);
    expect(widened.bodies).toEqual([]);
  });
});
