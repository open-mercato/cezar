import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { questionKey, type TaskAskRecord } from '@open-mercato/cezar-contract';

import { reportPrClosed } from '../server/forge/pr-closed.ts';
import { ProjectContextError, type ProjectContext, type ProjectContexts } from '../server/project-context.ts';
import type { QuestionChange } from '../questions/types.ts';
import { coldAskKey } from '../server/review-question-lifecycle.ts';
import { createTaskQuestionProvider } from './questions.ts';
import { RunStore } from './store.ts';

const ask = (requestId: string, extra: Partial<TaskAskRecord> = {}): TaskAskRecord => ({
  requestId,
  askedAt: new Date().toISOString(),
  questions: [{ header: 'Scope', question: 'Which scope?', options: [{ label: 'A' }, { label: 'B' }] }],
  ...extra,
});

/** A stand-in for the run manager: the provider only forwards to these. */
const fakeManager = () => ({
  sendMessage: vi.fn(() => false),
  deferMessage: vi.fn(() => false),
  continueRun: vi.fn(() => ({ ok: false })),
  dismissAsk: vi.fn(),
});

describe('createTaskQuestionProvider', () => {
  let root: string;
  let built: Map<string, ProjectContext>;
  let builtListeners: Array<(ctx: ProjectContext) => void>;
  let registry: Array<{ id: string; root: string }>;
  let contexts: ProjectContexts;
  let disposers: Array<() => void>;

  const project = (id: string): ProjectContext => {
    const dir = join(root, id);
    mkdirSync(dir, { recursive: true });
    const store = RunStore.open(join(dir, '.ai', 'cezar'));
    return { id, root: dir, dataDir: join(dir, '.ai', 'cezar'), store, manager: fakeManager() as never, automationStore: {} as never, launchKey: 'k' };
  };
  const build = (ctx: ProjectContext) => {
    built.set(ctx.id, ctx);
    for (const listener of builtListeners) listener(ctx);
  };
  const newRun = (ctx: ProjectContext, status: 'waiting' | 'running' = 'waiting') => {
    const id = ctx.store.createRun({ title: 'Fix login', workflow: 'quick-task', task: 't', steps: [{ id: 'task', name: 'Task', kind: 'agent' }] }).id;
    ctx.store.updateRun(id, { status });
    return id;
  };
  const provider = (projectScope?: () => Promise<string | undefined>) => {
    const p = createTaskQuestionProvider({ contexts, listProjects: async () => registry, projectScope });
    disposers.push(() => p.dispose());
    return p;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-tq-'));
    built = new Map();
    builtListeners = [];
    registry = [];
    disposers = [];
    contexts = {
      ids: () => [...built.keys()],
      peek: (id: string) => built.get(id),
      context: async (id: string) => {
        const ctx = built.get(id);
        if (!ctx) throw new Error(`unknown project: ${id}`);
        return ctx;
      },
      onContextBuilt: (listener: (ctx: ProjectContext) => void) => {
        builtListeners.push(listener);
        return () => {};
      },
    } as unknown as ProjectContexts;
  });

  afterEach(() => {
    for (const dispose of disposers) dispose();
    for (const ctx of built.values()) ctx.store.flush();
    rmSync(root, { recursive: true, force: true });
  });

  it('lists open questions and those closed in the last 7 days, sourced from the task', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('open', { cardId: 'plan', about: [{ pr: 7 }] }));
    ctx.store.recordTaskAsk(runId, ask('recent', { questions: [{ header: 'Other', question: '?', options: [{ label: 'a' }, { label: 'b' }] }] }));
    ctx.store.closeTaskAsks(runId, (a) => a.requestId === 'recent', { reason: 'dismissed', at: new Date().toISOString() });
    ctx.store.recordTaskAsk(runId, ask('old', { questions: [{ header: 'Old', question: '?', options: [{ label: 'a' }, { label: 'b' }] }] }));
    ctx.store.closeTaskAsks(runId, (a) => a.requestId === 'old', { reason: 'dismissed', at: new Date(Date.now() - 8 * 86_400_000).toISOString() });

    const items = await provider().list();
    expect(items.map((item) => item.key).sort()).toEqual([
      questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'open' }),
      questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'recent' }),
    ].sort());
    const open = items.find((item) => item.key.endsWith(':open'))!;
    expect(open).toMatchObject({
      source: { kind: 'task', projectId: 'alpha', runId, title: 'Fix login', status: 'waiting' },
      cardId: 'plan',
      about: [{ pr: 7 }],
      older: false,
    });
    expect(open.sourceTasks).toBeUndefined();
    expect(open.closed).toBeUndefined();
  });

  it('acknowledges exact task ask closure only after a fresh store can see it', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('selected'));
    ctx.store.recordTaskAsk(runId, ask('other', {
      questions: [{ header: 'Other', question: 'Which option?', options: [{ label: 'A' }, { label: 'B' }] }],
    }));
    ctx.store.flush({ throwOnError: true });
    const key = questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'selected' });
    const closed = { reason: 'answered' as const, at: new Date().toISOString() };
    expect(await provider().close(key, closed, { durable: true })).toMatchObject({ ok: true, item: { key, closed } });
    const durable = RunStore.open(ctx.dataDir).getRun(runId)?.asks;
    expect(durable?.find(({ requestId }) => requestId === 'selected')?.closed).toEqual(closed);
    expect(durable?.find(({ requestId }) => requestId === 'other')?.closed).toBeUndefined();
  });

  it('refuses durable closure when index rename fails and retries the in-memory close', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('selected'));
    ctx.store.recordTaskAsk(runId, ask('other', {
      questions: [{ header: 'Other', question: 'Which option?', options: [{ label: 'A' }, { label: 'B' }] }],
    }));
    ctx.store.flush({ throwOnError: true });
    const key = questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'selected' });
    const closed = { reason: 'answered' as const, at: new Date().toISOString() };
    const index = join(ctx.dataDir, 'runs.json');
    const saved = `${index}.before-close`;
    const questions = provider();
    const flush = ctx.store.flush.bind(ctx.store);
    vi.spyOn(ctx.store, 'flush').mockImplementationOnce((options) => {
      renameSync(index, saved);
      mkdirSync(index);
      try {
        flush(options);
      } finally {
        rmSync(index, { recursive: true, force: true });
        renameSync(saved, index);
      }
    });
    expect(await questions.close(key, closed, { durable: true })).toMatchObject({ ok: false, status: 409 });
    expect(ctx.store.getRun(runId)?.asks?.find(({ requestId }) => requestId === 'selected')?.closed).toEqual(closed);
    const reopen = () => RunStore.open(ctx.dataDir).getRun(runId)?.asks;
    expect(reopen()?.find(({ requestId }) => requestId === 'selected')?.closed).toBeUndefined();
    expect(await questions.close(key, closed, { durable: true })).toMatchObject({ ok: true, item: { key, closed } });
    expect(reopen()?.find(({ requestId }) => requestId === 'selected')?.closed).toEqual(closed);
    expect(reopen()?.find(({ requestId }) => requestId === 'other')?.closed).toBeUndefined();
  });

  it('settles an exact ask while preserving another store’s later open question', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('selected'));
    ctx.store.flush({ throwOnError: true });
    const peer = RunStore.open(ctx.dataDir, { keepLive: true });
    peer.recordTaskAsk(runId, ask('other', {
      questions: [{ header: 'New task question', question: 'Choose a result?', options: [{ label: 'A' }, { label: 'B' }] }],
    }));
    peer.flush({ throwOnError: true });
    const key = questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'selected' });
    const closed = { reason: 'answered' as const, at: new Date().toISOString() };
    expect(await provider().close(key, closed, { durable: true })).toMatchObject({ ok: true, item: { key, closed } });
    const reopened = RunStore.open(ctx.dataDir).getRun(runId)?.asks;
    expect(reopened).toMatchObject([{ requestId: 'selected', closed }, { requestId: 'other' }]);
    expect(reopened?.[1]?.closed).toBeUndefined();
  });

  it('reads back the other store’s exact closure and leaves its successor open', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('selected', { cardId: 'draft' }));
    ctx.store.flush({ throwOnError: true });
    const peer = RunStore.open(ctx.dataDir, { keepLive: true });
    peer.recordTaskAsk(runId, ask('successor', { cardId: 'draft' }));
    peer.flush({ throwOnError: true });
    expect(ctx.store.getRun(runId)?.asks?.[0]?.closed).toBeUndefined();
    const key = questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'selected' });
    expect(await provider().close(key, { reason: 'answered', at: new Date().toISOString() }, { durable: true })).toMatchObject({
      ok: true, item: { key, closed: { reason: 'replaced', replacedByRequestId: 'successor' } },
    });
    ctx.store.flush({ throwOnError: true });
    const reopened = RunStore.open(ctx.dataDir).getRun(runId)?.asks;
    expect(reopened).toMatchObject([{ requestId: 'selected', closed: { reason: 'replaced' } }, { requestId: 'successor' }]);
    expect(reopened?.[1]?.closed).toBeUndefined();
  });

  it('lists a task card’s preview with its own report and PR filled in, and drops it once closed', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.updateRun(runId, { referencedPullRequestUrl: 'https://github.com/o/r/pull/466' });
    const preview = { kind: 'review' as const, summary: 'One bug.', items: [{ file: 'a.ts', line: 3, body: 'Off by one.', hunk: '@@ -1 +1 @@', severity: 'important' }] };
    ctx.store.recordTaskAsk(runId, ask('open', { preview }));
    const [open] = await provider().list();
    expect(open?.preview).toEqual({ ...preview, report: `alpha/${runId}`, prUrl: 'https://github.com/o/r/pull/466' });
    ctx.store.closeTaskAsks(runId, () => true, { reason: 'answered', at: new Date().toISOString(), answer: 'POST: Comment\nPost items: 1' });
    expect(ctx.store.getRun(runId)?.asks?.[0]?.preview).toBeUndefined();
    const [closed] = await provider().list();
    expect(closed?.preview).toBeUndefined();
    expect(closed?.closed?.answer).toContain('Post items: 1');
  });

  it('drafts-extract: a publish card asked without drafts lists with the ones the task stored, built or cold', async () => {
    const ctx = project('alpha');
    const runId = newRun(ctx);
    ctx.store.updateRun(runId, { referencedPullRequestUrl: 'https://github.com/acme/widget/pull/12' });
    const publish = ask('post', { questions: [{ header: 'Post', question: 'Post these review comments to the PR?', options: [{ label: 'Post them' }, { label: "Don't post" }] }] });
    ctx.store.recordTaskAsk(runId, publish);
    ctx.store.recordTaskAsk(runId, ask('scope'));
    ctx.store.flush();
    const judge = '## Draft comments\n- `src/cart/total.ts:42` — **important** Read the discount after restoration.';
    writeFileSync(join(ctx.dataDir, 'runs', `${runId}.ndjson`), `${JSON.stringify({ type: 'text', text: judge, stepId: 'task', seq: 1, ts: new Date().toISOString() })}\n`);
    // Cold: the project was never opened in this process.
    registry = [{ id: 'alpha', root: ctx.root }];
    const cold = await provider().list();
    expect(cold.find((item) => item.key.endsWith(':post'))?.preview).toMatchObject({
      report: `alpha/${runId}`, prUrl: 'https://github.com/acme/widget/pull/12', items: [{ file: 'src/cart/total.ts', line: 42, severity: 'important' }],
    });
    // Not a publish question: untouched.
    expect(cold.find((item) => item.key.endsWith(':scope'))?.preview).toBeUndefined();
    build(ctx);
    const live = await provider().list();
    expect(live.find((item) => item.key.endsWith(':post'))?.preview?.items).toHaveLength(1);
  });

  it('drafts-extract: a fixed workspace reads no blind questions or drafts from another cold project', async () => {
    const current = project('alpha');
    const other = project('elsewhere');
    build(current);
    const runId = newRun(other);
    other.store.updateRun(runId, { referencedPullRequestUrl: 'https://github.com/acme/widget/pull/12' });
    other.store.recordTaskAsk(runId, ask('post', {
      about: [{ pr: 12 }],
      questions: [{ header: 'Post', question: 'Post the review comments?', options: [{ label: 'Post' }, { label: 'Skip' }] }],
    }));
    other.store.flush();
    writeFileSync(join(other.dataDir, 'runs', `${runId}.ndjson`), JSON.stringify({
      type: 'text', text: '## Draft comments\n- `src/widget.ts:2` — Use the saved value.', stepId: 'task',
    }));
    registry = [{ id: other.id, root: other.root }];
    expect((await provider().list())[0]?.preview?.items).toHaveLength(1);
    expect(await provider(async () => 'alpha').list()).toEqual([]);
  });

  it('a session closed on its question reads as waiting, not failed', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('open'));
    ctx.store.updateRun(runId, { status: 'failed', awaitingAnswerSince: new Date().toISOString() });
    expect((await provider().list())[0]?.source).toMatchObject({ status: 'waiting' });
    ctx.store.updateRun(runId, { awaitingAnswerSince: undefined, idleClosedAt: new Date().toISOString() });
    expect((await provider().list())[0]?.source).toMatchObject({ status: 'waiting' });
    ctx.store.updateRun(runId, { idleClosedAt: undefined });
    expect((await provider().list())[0]?.source).toMatchObject({ status: 'failed' });
  });

  it('reads a project nobody opened from disk, without building its context', async () => {
    const cold = project('cold');
    const runId = newRun(cold);
    cold.store.recordTaskAsk(runId, ask('r1'));
    cold.store.flush();
    registry = [{ id: 'cold', root: cold.root }];
    const contextSpy = vi.spyOn(contexts, 'context');
    const items = await provider().list();
    expect(items.map((item) => item.key)).toEqual([questionKey({ kind: 'task', projectId: 'cold', runId, requestId: 'r1' })]);
    expect(contextSpy).not.toHaveBeenCalled();
  });

  it('keeps an unopened project’s ended review open with prEnded, without building its context; one failure isolates', async () => {
    const cold = project('cold');
    const broken = project('broken');
    const runId = newRun(cold);
    const brokenRun = newRun(broken);
    const asked = ask('r1');
    cold.store.recordTaskAsk(runId, asked);
    broken.store.recordTaskAsk(brokenRun, ask('r1'));
    cold.store.flush();
    broken.store.flush();
    registry = [{ id: 'broken', root: broken.root }, { id: 'cold', root: cold.root }];
    const contextSpy = vi.spyOn(contexts, 'context');
    const p = createTaskQuestionProvider({
      contexts, listProjects: async () => registry,
      reconcileColdReview: async (target) => {
        if (target.id === 'broken') throw new Error('gh failed');
        return new Map([[coldAskKey(runId, asked), { prEnded: { state: 'merged' as const } }]]);
      },
    });
    disposers.push(() => p.dispose());
    const items = await p.list({ reconcileReviews: true });
    expect(items.find((item) => item.key === questionKey({ kind: 'task', projectId: 'cold', runId, requestId: 'r1' })))
      .toMatchObject({ prEnded: { state: 'merged' } });
    expect(items.find((item) => item.source.kind === 'task' && item.source.projectId === 'broken')).not.toHaveProperty('prEnded');
    expect(items.every((item) => !item.closed)).toBe(true);
    expect(contextSpy).not.toHaveBeenCalled();
    // A plain read (no reconcile) carries no note.
    expect((await p.list()).some((item) => item.prEnded)).toBe(false);
  });

  it('answer() delivers with askRequestId, falling back to Continue; a closed question is 409', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('r1'));
    const manager = ctx.manager as unknown as ReturnType<typeof fakeManager>;
    manager.continueRun.mockImplementation(() => {
      ctx.store.closeTaskAsks(runId, () => true, { reason: 'answered', at: new Date().toISOString(), answer: 'A' });
      return { ok: true };
    });
    const key = questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'r1' });
    const result = await provider().answer(key, 'A');
    expect(manager.sendMessage).toHaveBeenCalledWith(runId, [{ type: 'text', text: 'A' }], { askRequestId: 'r1' });
    expect(manager.continueRun).toHaveBeenCalledWith(runId, { text: 'A', reply: { askRequestId: 'r1' } });
    // A user answer (no manager header at the route) reaches the Continue as a user turn.
    ctx.store.recordTaskAsk(runId, ask('r2'));
    await provider().answer(questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'r2' }), 'A', { userTurn: true });
    expect(manager.continueRun).toHaveBeenLastCalledWith(runId, { text: 'A', reply: { askRequestId: 'r2' }, userTurn: true });
    expect(result).toMatchObject({ ok: true, item: { closed: { reason: 'answered', answer: 'A' } } });
    expect(await provider().answer(key, 'B')).toMatchObject({ ok: false, status: 409 });
    expect(await provider().answer(questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'nope' }), 'A')).toMatchObject({ ok: false, status: 404 });
    expect(await provider().answer('m:mgr:msg', 'A')).toMatchObject({ ok: false, status: 404 });
  });

  // PR #2430: the boot project never enters the lazy map, which now refuses it (its data-dir lock is
  // this process's own). Answering its question must use the boot context, never build a second one.
  it('answers a boot-project question through the boot context, never the lazy map', async () => {
    const home = project('home');
    const runId = newRun(home);
    home.store.recordTaskAsk(runId, ask('r1'));
    registry = [{ id: 'home', root: home.root }];
    contexts.context = (async (id: string) => {
      throw new ProjectContextError('in-use', id, 'another cezar (pid 1) already serves the tasks');
    }) as ProjectContexts['context'];
    const manager = home.manager as unknown as ReturnType<typeof fakeManager>;
    manager.sendMessage.mockImplementation(() => {
      home.store.closeTaskAsks(runId, () => true, { reason: 'answered', at: new Date().toISOString(), answer: 'A' });
      return true;
    });
    const context = async (id: string) => (id === 'home' ? home : contexts.context(id));
    const p = createTaskQuestionProvider({ contexts, context, listProjects: async () => registry });
    disposers.push(() => p.dispose());

    const result = await p.answer(questionKey({ kind: 'task', projectId: 'home', runId, requestId: 'r1' }), 'A');
    expect(result).toMatchObject({ ok: true, item: { closed: { reason: 'answered', answer: 'A' } } });
    expect(manager.sendMessage).toHaveBeenCalledWith(runId, [{ type: 'text', text: 'A' }], { askRequestId: 'r1' });
    home.store.flush();
  });

  it('a project whose folder is gone answers 409, an unknown one 404', async () => {
    const missing = questionKey({ kind: 'task', projectId: 'gone', runId: 'run1', requestId: 'r1' });
    contexts.context = (async (id: string) => {
      throw new ProjectContextError(id === 'gone' ? 'missing-root' : 'unknown-project', id);
    }) as ProjectContexts['context'];
    expect(await provider().answer(missing, 'A')).toEqual({ ok: false, status: 409, error: 'project folder not found: gone' });
    expect(await provider().dismiss(missing)).toMatchObject({ ok: false, status: 409 });
    expect(await provider().answer(questionKey({ kind: 'task', projectId: 'nope', runId: 'run1', requestId: 'r1' }), 'A')).toMatchObject({ ok: false, status: 404 });
  });

  it('answer() answers 409 when no rung can take the message', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('r1'));
    const result = await provider().answer(questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'r1' }), 'A');
    expect(result).toMatchObject({ ok: false, status: 409 });
  });

  it('dismiss() goes through the run manager and returns the closed item', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('r1'));
    const manager = ctx.manager as unknown as ReturnType<typeof fakeManager>;
    manager.dismissAsk.mockImplementation(() => {
      ctx.store.closeTaskAsks(runId, () => true, { reason: 'dismissed', at: new Date().toISOString() });
      return { ok: true, delivered: 'session' };
    });
    const result = await provider().dismiss(questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'r1' }));
    expect(manager.dismissAsk).toHaveBeenCalledWith(runId, 'r1', {});
    expect(result).toMatchObject({ ok: true, item: { closed: { reason: 'dismissed' } } });
    manager.dismissAsk.mockReturnValue({ ok: false, status: 409, error: 'question already closed' });
    expect(await provider().dismiss(questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'r1' }))).toMatchObject({ ok: false, status: 409 });
  });

  it('close() records the linked copy\'s close without delivering anything, and is a no-op when closed', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('r1'));
    const key = questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'r1' });
    const p = provider();
    const closed = { reason: 'dismissed' as const, at: new Date().toISOString(), detail: "in the manager's chat" };
    expect(await p.close(key, closed)).toMatchObject({ ok: true, item: { closed: { reason: 'dismissed' } } });
    expect(await p.close(key, { reason: 'retracted', at: new Date().toISOString() })).toMatchObject({ ok: true, item: { closed: { reason: 'dismissed' } } });
    const manager = ctx.manager as unknown as ReturnType<typeof fakeManager>;
    expect(manager.sendMessage).not.toHaveBeenCalled();
    expect(ctx.store.readEvents(runId).filter((event) => event.type === 'ask.closed')).toHaveLength(1);
  });

  it('onChange fires on open, flag and close, with closedItem on a close', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    const p = provider();
    const changes: QuestionChange[] = [];
    p.onChange((change) => changes.push(change));
    ctx.store.recordTaskAsk(runId, ask('r1'));
    ctx.store.flagTaskAsks(runId, () => true, { why: 'replied-in-chat', detail: 'x', since: new Date().toISOString() });
    ctx.store.closeTaskAsks(runId, () => true, { reason: 'retracted', at: new Date().toISOString() });
    expect(changes).toHaveLength(3);
    expect(changes[0]?.closedItem).toBeUndefined();
    expect(changes[1]?.closedItem).toBeUndefined();
    expect(changes[2]?.closedItem).toMatchObject({ key: questionKey({ kind: 'task', projectId: 'alpha', runId, requestId: 'r1' }), closed: { reason: 'retracted' } });
  });

  it('a project opened later is attached: its changes reach the listeners', async () => {
    const p = provider();
    const changes: QuestionChange[] = [];
    p.onChange((change) => changes.push(change));
    const ctx = project('late');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('r1'));
    expect(changes.length).toBeGreaterThanOrEqual(2); // the build, then the open
  });

  it('a deleted run reports its open questions closed as ended', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('r1'));
    const p = provider();
    const changes: QuestionChange[] = [];
    p.onChange((change) => changes.push(change));
    ctx.store.deleteRun(runId);
    expect(changes.map((change) => change.closedItem?.closed)).toEqual([expect.objectContaining({ reason: 'ended', detail: 'Task deleted' })]);
  });

  it('expires a card declaring {task} when that task finishes, in any opened project; failed does not', async () => {
    const asking = project('alpha');
    const other = project('beta');
    build(asking);
    build(other);
    const subject = newRun(other, 'running');
    const runId = newRun(asking);
    asking.store.recordTaskAsk(runId, ask('r1', { about: [{ task: `beta/${subject}` }] }));
    provider();
    other.store.updateRun(subject, { status: 'failed', awaitingAnswerSince: new Date().toISOString() });
    expect(asking.store.getRun(runId)?.asks?.[0]?.closed).toBeUndefined();
    other.store.updateRun(subject, { status: 'done' });
    expect(asking.store.getRun(runId)?.asks?.[0]?.closed).toMatchObject({ reason: 'expired', detail: 'Task done' });
  });

  it('expires a card declaring {pr} when that PR closes in the same repo; another repo or a verify read does not', async () => {
    const ctx = project('alpha');
    build(ctx);
    const runId = newRun(ctx);
    ctx.store.recordTaskAsk(runId, ask('r1', { about: [{ pr: 2891 }] }));
    ctx.store.recordTaskAsk(runId, ask('r2', { questions: [{ header: 'Mention', question: '?', options: [{ label: 'a' }, { label: 'b' }] }] }));
    provider();
    reportPrClosed('/somewhere/else', 2891, 'merged');
    reportPrClosed(ctx.root, 2891, 'merged', { verify: true });
    expect(ctx.store.getRun(runId)?.asks?.[0]?.closed).toBeUndefined();
    reportPrClosed(ctx.root, 2891, 'merged');
    expect(ctx.store.getRun(runId)?.asks?.[0]?.closed).toMatchObject({ reason: 'expired', detail: 'PR #2891 merged' });
    expect(ctx.store.getRun(runId)?.asks?.[1]?.closed).toBeUndefined(); // no `about`: never expires
  });

  it('owns only task keys', () => {
    const p = provider();
    expect(p.owns('r:alpha:run:req')).toBe(true);
    expect(p.owns('m:mgr:msg')).toBe(false);
  });
});
