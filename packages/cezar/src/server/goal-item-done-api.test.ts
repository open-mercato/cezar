import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MANAGER_TURN_TOKEN_HEADER,
  type GoalChecklistItemResponse,
  type GoalItemReopenResponse,
  type GoalResponse,
  type GoalDetailResponse,
  type ManagerMessagesResponse,
  type ManagerSummary,
} from '@open-mercato/cezar-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunner, AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import { GOAL_ITEM_DONE_NOTICE_MS, markedDoneNotice, reopenedNotice } from '../managers/goal-item-done.ts';
import { runManagerCommand } from '../managers/manager-cli.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp, WorkspaceEventBus } from './server.ts';

// A checklist row's Mark as done and Reopen: the user's tick now, the manager's notice after Undo.
describe('goal item mark-done', () => {
  let scratch: string;
  let store: RunStore;
  let app: ReturnType<typeof createApp>;
  let dispose: Array<() => void | Promise<void>>;
  let workspace: string;
  let goal: string;
  let turns: AgentRunSpec[];
  /** What the manager does inside its turn, with the turn's own env (`cez-manager` calls). */
  let duringTurn: ((spec: AgentRunSpec) => Promise<void>) | undefined;

  const startSession: AgentRunner['startSession'] = (spec) => {
    turns.push(spec);
    const result = (async (): Promise<AgentRunResult> => {
      await duringTurn?.(spec);
      return { text: 'Noted.', toolCalls: [], tokensUsed: 0 };
    })();
    return { result, end: () => {}, interrupt: () => {}, sendMessage: () => false, open: false };
  };
  const request = (path: string, init: { method?: string; body?: unknown; token?: string } = {}) => app.request(`/api/v1${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: {
      host: '127.0.0.1',
      'content-type': 'application/json',
      ...(init.token ? { [MANAGER_TURN_TOKEN_HEADER]: init.token } : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const goalPath = (suffix = '') => `/workspace/managers/${workspace}/goals/${goal}${suffix}`;
  const goalMessages = async () => ((await (await request(goalPath('/messages'))).json()) as ManagerMessagesResponse).messages;

  beforeEach(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'cezar-goal-item-done-'));
    vi.stubEnv('CEZ_HOME', join(scratch, 'cezar-home'));
    vi.stubEnv('CEZ_DRY_RUN', '1');
    vi.stubEnv('CEZ_MANAGERS', undefined);
    vi.stubEnv('CEZ_SKILLS_AUTO_UPDATE', '0');
    turns = [];
    duringTurn = undefined;
    dispose = [];
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: scratch, timeout: 5000 });
    store = RunStore.open(join(scratch, '.ai/cezar'));
    app = createApp({
      repoRoot: scratch,
      version: 'test',
      store,
      manager: { isActive: () => false } as unknown as RunManager,
      managerRunnerFor: () => ({ backend: 'claude', startSession }) as AgentRunner,
      workspaceEvents: new WorkspaceEventBus(),
      onDispose: (fn) => dispose.push(fn),
    });
    const created = await request('/workspace/managers', { body: { name: 'Shop', instructions: '', projects: 'all', cronMinutes: 0 } });
    expect(created.status).toBe(201);
    workspace = ((await created.json()) as ManagerSummary).id;
    const made = await request(`/workspace/managers/${workspace}/goals`, { body: { title: 'Faster search' } });
    expect(made.status).toBe(201);
    goal = ((await made.json()) as GoalDetailResponse).goal.id;
  });

  afterEach(async () => {
    for (const fn of dispose.reverse()) await fn();
    store.flush();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });

  let itemId: string;
  const title = 'Write the setup guide';
  const userTexts = async () => (await goalMessages()).filter((message) => message.kind === 'user').map((message) => message.text);
  const itemIn = (goalBody: GoalResponse) => goalBody.goal.checklist?.mine?.find((entry) => entry.id === itemId);

  beforeEach(async () => {
    const added = await request(goalPath('/items'), { body: { title } });
    expect(added.status).toBe(201);
    itemId = ((await added.json()) as GoalChecklistItemResponse).item.id;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ticks the item as the user’s and tells the manager only after the Undo window', async () => {
    const marked = await request(goalPath(`/items/${itemId}/mark-done`), { body: { title } });
    expect(marked.status).toBe(200);
    expect(itemIn((await marked.json()) as GoalResponse)).toMatchObject({ done: true, doneBy: 'user' });
    expect(await userTexts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(GOAL_ITEM_DONE_NOTICE_MS - 100);
    expect(await userTexts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    const notice = (await goalMessages()).find((message) => message.kind === 'user');
    expect(notice).toMatchObject({ text: markedDoneNotice(title), aboutItem: { id: itemId, title } });
  });

  it('Undo inside the window unticks and the manager never hears of it', async () => {
    expect((await request(goalPath(`/items/${itemId}/mark-done`), { body: { title } })).status).toBe(200);
    const reopened = await request(goalPath(`/items/${itemId}/reopen`), { body: { title } });
    expect(reopened.status).toBe(200);
    const body = (await reopened.json()) as GoalItemReopenResponse;
    expect(body.undone).toBe(true);
    expect(itemIn(body)?.done).toBe(false);
    await vi.advanceTimersByTimeAsync(GOAL_ITEM_DONE_NOTICE_MS * 2);
    expect(await userTexts()).toEqual([]);
  });

  it('Reopen after the notice went out tells the manager it is open again', async () => {
    expect((await request(goalPath(`/items/${itemId}/mark-done`), { body: { title } })).status).toBe(200);
    await vi.advanceTimersByTimeAsync(GOAL_ITEM_DONE_NOTICE_MS + 100);
    const reopened = await request(goalPath(`/items/${itemId}/reopen`), { body: { title } });
    expect(((await reopened.json()) as GoalItemReopenResponse).undone).toBe(false);
    expect(await userTexts()).toEqual([markedDoneNotice(title), reopenedNotice(title)]);
  });

  it('ticks a derived row through the checklist override and unticks it on Undo', async () => {
    const marked = await request(goalPath('/items/gap%3Asynthetic/mark-done'), { body: { title: 'A gap' } });
    expect(marked.status).toBe(200);
    expect(((await marked.json()) as GoalResponse).goal.checklist?.ticked).toEqual({ 'gap:synthetic': true });
    const reopened = await request(goalPath('/items/gap%3Asynthetic/reopen'), { body: { title: 'A gap' } });
    expect(((await reopened.json()) as GoalItemReopenResponse).goal.checklist?.ticked ?? {}).toEqual({});
  });

  const markDone = () => request(goalPath(`/items/${itemId}/mark-done`), { body: { title } });
  const reopen = async () => ((await (await request(goalPath(`/items/${itemId}/reopen`), { body: { title } })).json()) as GoalItemReopenResponse);

  it('a double-clicked Undo posts nothing', async () => {
    expect((await markDone()).status).toBe(200);
    expect((await reopen()).undone).toBe(true);
    expect((await reopen()).undone).toBe(false);
    await vi.advanceTimersByTimeAsync(GOAL_ITEM_DONE_NOTICE_MS * 2);
    expect(await userTexts()).toEqual([]);
  });

  it('reopening twice after the notice posts one reopen notice', async () => {
    expect((await markDone()).status).toBe(200);
    await vi.advanceTimersByTimeAsync(GOAL_ITEM_DONE_NOTICE_MS + 100);
    await reopen();
    await reopen();
    expect(await userTexts()).toEqual([markedDoneNotice(title), reopenedNotice(title)]);
  });

  it('marking an item that is already done posts no second notice', async () => {
    expect((await markDone()).status).toBe(200);
    expect((await markDone()).status).toBe(200);
    await vi.advanceTimersByTimeAsync(GOAL_ITEM_DONE_NOTICE_MS + 100);
    expect((await markDone()).status).toBe(200);
    await vi.advanceTimersByTimeAsync(GOAL_ITEM_DONE_NOTICE_MS * 2);
    expect(await userTexts()).toEqual([markedDoneNotice(title)]);
  });

  it('skips the notice when the item was unticked through PATCH in the window', async () => {
    expect((await markDone()).status).toBe(200);
    expect((await request(goalPath(`/items/${itemId}`), { method: 'PATCH', body: { done: false } })).status).toBe(200);
    await vi.advanceTimersByTimeAsync(GOAL_ITEM_DONE_NOTICE_MS * 2);
    expect(await userTexts()).toEqual([]);
  });

  it('skips the notice when the item was deleted in the window', async () => {
    expect((await markDone()).status).toBe(200);
    expect((await request(goalPath(`/items/${itemId}`), { method: 'DELETE' })).status).toBe(200);
    await vi.advanceTimersByTimeAsync(GOAL_ITEM_DONE_NOTICE_MS * 2);
    expect(await userTexts()).toEqual([]);
  });

  it('clears a pending notice on server teardown', async () => {
    expect((await markDone()).status).toBe(200);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    for (const fn of dispose.reverse()) await fn();
    dispose = [];
    expect(vi.getTimerCount()).toBe(0);
  });

  it('refuses a manager turn and an unknown goal', async () => {
    expect((await request(goalPath(`/items/${itemId}/mark-done`), { body: { title }, token: 'any-turn-token' })).status).toBe(403);
    expect((await request(goalPath(`/items/${itemId}/reopen`), { body: { title }, token: 'any-turn-token' })).status).toBe(403);
    expect((await request(`/workspace/managers/${workspace}/goals/nope/items/${itemId}/mark-done`, { body: { title } })).status).toBe(404);
    await vi.advanceTimersByTimeAsync(GOAL_ITEM_DONE_NOTICE_MS * 2);
    expect(await userTexts()).toEqual([]);
  });

  // Ask for status on a derived row (routine, PR, task, gap): the turn runs in the item's goal and can tick it.
  it('an Ask for status turn lists the derived row as open and ticks it with goal item done', async () => {
    vi.useRealTimers();
    const gapTitle = 'Land the synthetic lint fix';
    expect((await request(goalPath(), { method: 'PATCH', body: { checklist: { gaps: [{ id: 'g-1', title: gapTitle }] } } })).status).toBe(200);
    const outputs: string[] = [];
    duringTurn = async (spec) => {
      for (const args of [['goal', 'item', 'list'], ['goal', 'item', 'done', 'gap:g-1']]) {
        const log = (line: unknown) => outputs.push(String(line));
        const code = await runManagerCommand(args, { ...spec.env, CEZ_API_URL: 'http://127.0.0.1' }, {
          fetch: async (url, init) => {
            const headers = new Headers(init?.headers);
            headers.set('host', '127.0.0.1');
            return app.request(String(url), { ...init, headers });
          },
          log, error: log,
        });
        outputs.push(`exit ${code}`);
      }
    };
    const asked = await request(goalPath('/messages'), { body: { text: `What’s the status of “${gapTitle}”?`, aboutItem: { id: 'gap:g-1', title: gapTitle } } });
    expect(asked.status).toBe(201);
    await vi.waitFor(() => expect(outputs.filter((line) => line.startsWith('exit '))).toHaveLength(2));
    expect(turns[0]?.env?.CEZ_GOAL_ID).toBe(goal);
    expect(turns[0]?.userPrompt).toContain('cez manager goal item done gap:g-1');
    expect(outputs).toContain(`gap:g-1  open  ${gapTitle}  (derived)`);
    expect(outputs).toContain(`ticked gap:g-1 in goal “Faster search”: ${gapTitle}`);
    expect(outputs.filter((line) => line.startsWith('exit '))).toEqual(['exit 0', 'exit 0']);
    const detail = (await (await request(goalPath())).json()) as GoalDetailResponse;
    expect(detail.goal.checklist?.ticked).toEqual({ 'gap:g-1': true });
    expect(detail.checklistPriorities?.some((row) => row.id === 'gap:g-1' && !row.done)).toBe(false);
  });

  it('refuses the manager tick route without a turn and for an unknown row', async () => {
    expect((await request(goalPath('/items/gap%3Ag-1/tick'), { body: {} })).status).toBe(403);
    expect((await request(goalPath('/items/item-nope/tick'), { body: {}, token: 'stale-token' })).status).not.toBe(200);
  });
});
