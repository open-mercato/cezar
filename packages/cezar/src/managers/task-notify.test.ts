import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GithubData, ManagerMessage } from '@open-mercato/cezar-contract';
import type { AgentRunner, AgentRunSpec, AgentSession, RunnerId } from '../core/agent-runner.ts';
import type { RunRecord } from '../runs/store.ts';
import { parseNotifyMarkers, stripTaskMarkers } from '../runs/task-markers.ts';
import { runTaskCommand } from '../dispatch/task-cli.ts';
import { ManagerEngine } from './engine.ts';
import { ManagerStore } from './store.ts';
import type { ManagerProjectSource } from './snapshot.ts';

/** A backend whose every turn ends at once and records its prompt. */
function quietBackend() {
  const specs: AgentRunSpec[] = [];
  const runner = {
    backend: 'claude',
    startSession(spec: AgentRunSpec): AgentSession {
      specs.push(spec);
      return {
        result: Promise.resolve({ text: '', toolCalls: [], tokensUsed: 0 }),
        sendMessage: () => false,
        end: () => undefined,
        interrupt: () => undefined,
        open: true,
      } as unknown as AgentSession;
    },
    run: () => { throw new Error('unused'); },
    interrupt: async () => undefined,
  } as unknown as AgentRunner;
  return { runner, specs };
}

describe('cez task notify wakes the manager while the task keeps running', () => {
  let home: string;
  let store: ManagerStore;
  let backend: ReturnType<typeof quietBackend>;
  let engine: ManagerEngine;
  const previous = process.env.CEZ_HOME;
  const longTask = { id: 'new-run', title: 'Make every backport PR mergeable', status: 'running', workflow: 'quick-task', createdAt: new Date().toISOString(), steps: [], tokensUsed: 0 } as unknown as RunRecord;
  const project: ManagerProjectSource = { id: 'alpha', name: 'alpha', root: '/alpha', available: true, runs: () => [longTask], automationFailures: () => [] };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-task-notify-'));
    process.env.CEZ_HOME = home;
    store = new ManagerStore(() => undefined);
    backend = quietBackend();
    engine = new ManagerEngine({
      store,
      emit: () => undefined,
      projects: async () => [project],
      github: {
        list: async (): Promise<GithubData> => ({ available: true, issues: [], prs: [] }),
        refStatus: async () => ({ available: true, prs: {}, issues: {}, recheckAfterMs: null }),
      },
      defaultRunner: async (): Promise<RunnerId> => 'claude',
      accountError: async () => null,
      costVisible: () => true,
      runnerFor: () => backend.runner,
      retryDelayMs: 0,
      request: async (path) => path.endsWith('/runs') ? Response.json({ id: 'new-run' }, { status: 201 }) : Response.json({ ok: true }),
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await engine.shutdown();
    process.env.CEZ_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });

  const turnPrompts = () => backend.specs.map((spec) => spec.userPrompt ?? '');
  const notifyCards = (id: string) => store.messages(id).filter((message): message is Extract<ManagerMessage, { kind: 'assistant' }> => message.kind === 'assistant' && message.taskNotify !== undefined);

  it('a long-running task reporting two PRs ready at different times gets a manager turn for each within 60 s, with no user input', async () => {
    const created = await engine.create({ instructions: 'Propose merge cards for ready PRs', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    expect(await engine.createTask(id, { projectId: 'alpha', task: 'Make every backport PR mergeable' })).toMatchObject({ runId: 'new-run' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    // First PR becomes mergeable; the task stays running.
    engine.taskNotified('alpha', longTask, { kind: 'ready-for-merge', pr: 101, head: 'aaaa1111' });
    expect(notifyCards(id).map((card) => card.taskNotify)).toEqual([{ projectId: 'alpha', runId: 'new-run', kind: 'ready-for-merge', pr: 101, head: 'aaaa1111' }]);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(backend.specs).toHaveLength(1));
    expect(turnPrompts()[0]).toContain('[cez-manager:followup]');
    expect(turnPrompts()[0]).toContain('PR #101 at head aaaa1111');
    expect(turnPrompts()[0]).toContain('if it moved, the report is stale');

    // Minutes later the second PR; still no user message.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    engine.taskNotified('alpha', longTask, { kind: 'conflict-free', pr: 102, head: 'bbbb2222' });
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(backend.specs).toHaveLength(2));
    expect(turnPrompts()[1]).toContain('PR #102 at head bbbb2222');
    expect(turnPrompts()[1]).not.toContain('PR #101');
    expect(store.messages(id).some((message) => message.kind === 'user')).toBe(false);
  });

  it('coalesces a burst into one turn and posts the same report at the same head once', async () => {
    const created = await engine.create({ instructions: 'Watch', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    await engine.createTask(created.id, { projectId: 'alpha', task: 'Fix conflicts' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    engine.taskNotified('alpha', longTask, { kind: 'ci-green', pr: 201, head: 'cccc3333' });
    engine.taskNotified('alpha', longTask, { kind: 'ci-green', pr: 201, head: 'cccc3333' });
    engine.taskNotified('alpha', longTask, { kind: 'ci-green', pr: 202, head: 'dddd4444' });
    expect(notifyCards(created.id)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(backend.specs).toHaveLength(1));
    expect(turnPrompts()[0]).toContain('PR #201');
    expect(turnPrompts()[0]).toContain('PR #202');
  });

  it('caps a looping task at 12 cards and turns an hour, headless notifies included', async () => {
    const created = await engine.create({ instructions: 'Watch', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    await engine.createTask(created.id, { projectId: 'alpha', task: 'Loop' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    for (let i = 0; i < 15; i += 1) {
      engine.taskNotified('alpha', longTask, { kind: 'needs-decision', note: `ask ${i}` });
      vi.setSystemTime(Date.now() + 1);
    }
    expect(notifyCards(created.id)).toHaveLength(12);
    expect(store.state(created.id).followups.filter((entry) => entry.ledger.startsWith('notify:'))).toHaveLength(12);
  });

  it('with follow-ups off posts the card and leaves a note instead of a turn', async () => {
    const created = await engine.create({ instructions: 'Watch', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    await engine.createTask(created.id, { projectId: 'alpha', task: 'Quiet' });
    await engine.update(created.id, { followUp: false });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    engine.taskNotified('alpha', longTask, { kind: 'ci-green', pr: 401, head: 'eeee5555' });
    expect(notifyCards(created.id)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(backend.specs).toEqual([]);
    expect(store.state(created.id).notes.some((note) => note.includes('PR #401'))).toBe(true);
  });

  it('a task nobody follows wakes no manager', async () => {
    const created = await engine.create({ instructions: 'Watch', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    engine.taskNotified('alpha', { ...longTask, id: 'stranger' } as RunRecord, { kind: 'ready-for-merge', pr: 301 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notifyCards(created.id)).toEqual([]);
    expect(backend.specs).toEqual([]);
  });
});

describe('CEZ:NOTIFY marker', () => {
  it('parses valid lines, ignores invalid ones and strips them from display', () => {
    const text = [
      'Pushed the fix.',
      'CEZ:NOTIFY {"kind":"ready-for-merge","pr":12,"head":"abc1234"}',
      'CEZ:NOTIFY {"kind":"not-a-kind"}',
      'CEZ:NOTIFY not json',
      'CEZ:MONITORING',
    ].join('\n');
    expect(parseNotifyMarkers(text)).toEqual([{ kind: 'ready-for-merge', pr: 12, head: 'abc1234' }]);
    expect(stripTaskMarkers(text)).not.toContain('"ready-for-merge"');
  });
});

describe('cez task notify', () => {
  it('posts the notify body for this task', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const logs: string[] = [];
    const code = await runTaskCommand(
      ['notify', '--kind', 'conflict-free', '--pr', '#42', '--head', 'abc1234', '--note', 'rebased'],
      { CEZ_API_URL: 'http://127.0.0.1:1', CEZ_PROJECT_ID: 'alpha', CEZ_TASK_ID: 'run-1' },
      {
        fetch: (async (url: string, init?: RequestInit) => {
          calls.push({ url, body: JSON.parse(String(init?.body)) });
          return Response.json({ ok: true });
        }) as typeof fetch,
        log: (line) => logs.push(line),
        error: (line) => logs.push(line),
      },
    );
    expect(code).toBe(0);
    expect(calls).toEqual([{ url: 'http://127.0.0.1:1/api/v1/p/alpha/runs/run-1/notify', body: { kind: 'conflict-free', pr: 42, head: 'abc1234', note: 'rebased' } }]);
  });

  it('refuses an unknown kind', async () => {
    const errors: string[] = [];
    const code = await runTaskCommand(['notify', '--kind', 'shipped'], { CEZ_API_URL: 'http://127.0.0.1:1', CEZ_TASK_ID: 'run-1' }, {
      fetch: (async () => Response.json({ ok: true })) as typeof fetch,
      log: () => undefined,
      error: (line) => errors.push(line),
    });
    expect(code).not.toBe(0);
    expect(errors.join('\n')).toContain('ready-for-merge');
  });
});
