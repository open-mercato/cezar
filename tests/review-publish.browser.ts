/**
 * Isolated headless QA. Run with node --import tsx tests/review-publish.browser.ts.
 * REVIEW_QA_ORIGIN points at an optional compiled cockpit. An isolated loopback proxy serves
 * its static files and routes API traffic to this process's disposable Hono instance.
 * REVIEW_QA_CHROMIUM can select a locally installed Chromium executable.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright-core';
import { build, preview as servePreview } from 'vite';
import { MANAGER_TURN_TOKEN_HEADER, questionKey, type Manager, type ManagerMessage, type QuestionPreview } from '@open-mercato/cezar-contract';
import { GoalsStore } from '../packages/cezar/src/managers/goals-store.ts';
import { ManagerStore } from '../packages/cezar/src/managers/store.ts';
import { runInRelayScope } from '../packages/cezar/src/relay/scope.ts';
import { artifactsDir, RunStore } from '../packages/cezar/src/runs/store.ts';
import { createReviewPublishTask, ReviewForgeHttpError, ReviewForgeNetworkError } from '../packages/cezar/src/server/forge/review-publish-task.ts';
import { connectedProviderAuth } from '../packages/cezar/src/server/provider-auth.testkit.ts';
import { createApp } from '../packages/cezar/src/server/server.ts';
import { registerProject } from '../packages/cezar/src/workspace/projects.ts';
import type { RunManager } from '../packages/cezar/src/workflows/run.ts';

const dir = mkdtempSync(join(tmpdir(), 'cez-review-browser-'));
const disposers: Array<() => void | Promise<void>> = [];
const host = '127.0.0.1';
const pr = 'https://github.com/fixture-owner/review-fixture/pull/42';
const reviewUrl = `${pr}#pullrequestreview-88`;
const head = 'a'.repeat(40);
const approveText = 'Publish: Post selected\nPost items: one, two, three, four · state: request-changes · body: keep';
const initial = 'Request changes with summary and 4 comments';
const matchesPosting = `Posting: ${initial}…`;
const confirmed = 'Posted ✓ Requested changes on PR 42 · summary + 4 comments';
const endpoint = 'repos/fixture-owner/review-fixture/pulls/42';
type Submit = { operation?: string; answer?: string; taskQuestionKey?: string; draftMessageId?: string };
const questions = [{ header: 'Publish', question: 'Post the review on PR 42?', options: [{ label: 'Post' }, { label: 'Discard' }] }];
const quiet = { logLevel: 'error' as const, configFile: resolve('packages/web/vite.config.ts') };

type Gate = 'ready' | 'refused' | 'ambiguous' | 'transient';
function gate<T = Gate>() {
  let open!: (value: T) => void;
  const waiting = new Promise<T>((done) => { open = done; });
  return { waiting, open };
}

async function poll(test: () => boolean | Promise<boolean>) {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    if (await test()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for fixture state.');
}

async function main() {
  const isolated = join(dir, 'cezar-home');
  const bin = join(dir, 'bin');
  mkdirSync(isolated);
  mkdirSync(bin);
  // A new route inadvertently calling GitHub or starting a backend must stay offline.
  for (const command of ['gh', 'codex', 'claude', 'opencode', 'cursor-agent', 'gemini', 'npx']) {
    writeFileSync(join(bin, command), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  }
  Object.assign(process.env, {
    CEZ_HOME: isolated, CEZ_TELEMETRY: '0', CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_NO_BANNER: '1',
    CEZ_RELAY: '0', CEZ_MANAGERS: '1', CEZ_AUTOMATIONS: '0', CEZ_REMOTE: '0', CEZ_DRY_RUN: '0',
    GH_CONFIG_DIR: join(dir, 'empty-gh'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    E2E_TELEMETRY_DISABLED: '1', E2E_UPDATE_CHECK_DISABLED: '1',
  });
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  const boot = join(dir, 'boot-fixture');
  const other = join(dir, 'review-fixture');
  for (const root of [boot, other]) {
    mkdirSync(root);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, timeout: 5000 });
    mkdirSync(join(root, '.ai', 'cezar'), { recursive: true });
  }
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/fixture-owner/review-fixture.git'], { cwd: other, timeout: 5000 });
  const bootProject = await registerProject(boot);
  const reviewProject = await registerProject(other);
  const bootData = join(boot, '.ai', 'cezar');
  const otherData = join(other, '.ai', 'cezar');
  const managerStore = new ManagerStore(() => {});
  const goalStore = new GoalsStore(() => {});
  const reviewStore = RunStore.open(otherData);
  const bootStore = RunStore.open(bootData);
  const cases: Array<{
    surface: 'goal' | 'manager'; size: { width: number; height: number };
    mode: 'retry' | 'edit'; showDrafts?: 'task' | 'manager'; workspace: string; path: string; messages: string; receipts: string; report: string; draft: QuestionPreview;
  }> = [];

  const at = new Date(Date.now() - 10_000).toISOString();
  const assistant = (id: string, seq: number, ask: Extract<ManagerMessage, { kind: 'assistant' }>['ask']): ManagerMessage => ({
    id, seq, at: new Date(Date.parse(at) + seq).toISOString(), kind: 'assistant', streaming: false,
    turn: 'chat', text: '', commands: [], ...(ask ? { ask } : {}),
  });
  for (const [index, [surface, size, showDrafts]] of ([
    ['goal', { width: 1440, height: 900 }], ['manager', { width: 1440, height: 900 }],
    ['goal', { width: 390, height: 844 }], ['manager', { width: 390, height: 844 }],
    ['goal', { width: 1440, height: 900 }, 'task'], ['goal', { width: 390, height: 844 }, 'manager'],
  ] as const).entries()) {
    const workspace = `fixture-${index}`;
    const manager: Manager = {
      id: workspace, name: `Review workspace ${index}`, projects: [reviewProject.id],
      instructions: '', avatar: 0, cronMinutes: 0, jobs: [], followUp: false, createdAt: at, updatedAt: at,
    };
    managerStore.mutate((all) => [...all, manager]);
    const goal = goalStore.create(workspace, { title: 'Review receipt fixture' }, at);
    const persist = (message: ManagerMessage) => surface === 'goal'
      ? goalStore.persistMessage(workspace, goal.id, message) : managerStore.persistMessage(workspace, message);
    const run = reviewStore.createRun({ title: 'Read-only review fixture', workflow: 'review-pr', task: `Review ${pr}`, steps: [] });
    const report = `${reviewProject.id}/${run.id}`;
    const linked = surface === 'goal' && showDrafts === undefined;
    const taskCard = linked || showDrafts === 'task';
    reviewStore.updateRun(run.id, {
      status: taskCard ? 'waiting' : 'done', enforceReadOnly: true, referencedPullRequestUrl: pr,
      graphState: { loops: {}, taken: [], outputs: { checkout: { number: 42, head } } },
    });
    if (taskCard) reviewStore.updateRun(run.id, { idleClosedAt: at });
    const draft: QuestionPreview = {
      kind: 'review', prUrl: pr, report, reviewHeadSha: head, body: `Exact synthetic summary ${index}.`,
      recommendation: { state: 'request-changes', reason: 'Four synthetic findings.' },
      items: ['one', 'two', 'three', 'four'].map((id, i) => ({ id, file: 'sample.ts', side: 'RIGHT', line: 2 + i, body: `Exact finding ${i + 1}.` })),
    };
    if (linked) {
      reviewStore.recordTaskAsk(run.id, { cardId: 'draft', requestId: 'ask', askedAt: at, questions, preview: draft });
      reviewStore.recordTaskAsk(run.id, {
        cardId: 'unrelated', requestId: 'unrelated', askedAt: at,
        questions: [{ ...questions[0]!, header: 'Unrelated review' }], preview: draft,
      });
    } else if (showDrafts === 'task') {
      // The neutral legacy ask's preview is available in Questions, not recovered onto the goal.
      reviewStore.recordTaskAsk(run.id, {
        cardId: 'draft', requestId: 'ask', askedAt: at,
        questions: [{ header: 'Decision', question: 'Which result?', options: [{ label: 'A' }, { label: 'B' }] }],
        preview: draft,
      });
    } else if (showDrafts === 'manager') {
      const { reviewHeadSha: _head, prUrl: _pr, ...unbound } = draft;
      managerStore.persistMessage(workspace, assistant('manager-draft', 1, {
        questions, preview: unbound,
      }));
    } else {
      const artifact = artifactsDir(otherData, run.id);
      mkdirSync(artifact, { recursive: true });
      // Exercise cold decoration from a report with no open task question.
      writeFileSync(join(artifact, 'review.json'), JSON.stringify({ preview: draft }));
    }
    const card = assistant('publish', 1, {
      about: [{ pr: 42 }, { task: report, ...(linked ? { ask: 'draft' } : {}) }],
      questions, ...(linked ? { preview: draft } : {}),
    });
    persist(index === 3 && card.kind === 'assistant'
      ? { ...card, askClosed: { reason: 'expired', at, detail: 'Task finished' } } : card);
    persist(assistant('next', 2, { questions: [{ header: 'Next', question: 'Which fixture comes next?', options: [{ label: 'First' }, { label: 'Second' }] }] }));
    const discardRun = reviewStore.createRun({ title: 'Discard fixture', workflow: 'review-pr', task: `Review ${pr}`, steps: [] });
    reviewStore.updateRun(discardRun.id, { status: 'waiting' });
    reviewStore.updateRun(discardRun.id, { idleClosedAt: at });
    persist(assistant('discard', 3, {
      about: [{ pr: 42 }, { task: `${reviewProject.id}/${discardRun.id}` }],
      questions: [{ ...questions[0]!, header: 'Discard fixture', question: 'Discard fixture review?' }],
      preview: { ...draft, report: `${reviewProject.id}/${discardRun.id}` },
    }));
    goalStore.linkTask(workspace, goal.id, { projectId: reviewProject.id, runId: run.id }, at);
    const base = `/api/v1/workspace/managers/${workspace}${surface === 'goal' ? `/goals/${goal.id}` : ''}`;
    cases.push({
      surface, size, mode: index < 2 ? 'retry' : 'edit', ...(showDrafts ? { showDrafts } : {}), workspace, report, draft,
      path: surface === 'goal' ? `/ws/${workspace}/goals/${goal.id}` : `/manager/${workspace}`,
      messages: `${base}/messages`, receipts: `${base}/review-receipts/publish`,
    });
  }
  const noneCases = (['paired', 'hosted'] as const).map((authority) => {
    const workspace = `fixture-none-${authority}`;
    managerStore.mutate((all) => [...all, {
      id: workspace, name: 'Selection fixture', projects: [reviewProject.id],
      instructions: '', avatar: 0, cronMinutes: 0, jobs: [], followUp: false, createdAt: at, updatedAt: at,
    }]);
    const run = reviewStore.createRun({ title: 'Selection fixture', workflow: 'review-pr', task: `Review ${pr}`, steps: [] });
    reviewStore.updateRun(run.id, { status: 'done', enforceReadOnly: true, graphState: { loops: {}, taken: [], outputs: { checkout: { number: 42, head } } } });
    const report = `${reviewProject.id}/${run.id}`;
    const draft: QuestionPreview = {
      kind: 'review', prUrl: pr, report, reviewHeadSha: head,
      items: [{ id: 'none', body: 'Exact synthetic none comment.', file: 'sample.ts', line: 9, side: 'LEFT' }],
    };
    managerStore.persistMessage(workspace, assistant('none', 1, { questions, about: [{ task: report }, { pr: 42 }], preview: draft }));
    return { authority, draft, messages: `/api/v1/workspace/managers/${workspace}/messages`, receipts: `/api/v1/workspace/managers/${workspace}/review-receipts/none` };
  });
  reviewStore.flush({ throwOnError: true });

  let next = gate();
  let active: Gate;
  let postedState = 'CHANGES_REQUESTED';
  let readbackAt = '';
  const delivery: Array<{ report: string | undefined; answer: string; attempt: string }> = [];
  const writes: unknown[] = [];
  let liveTurns = 0;
  const task = createReviewPublishTask(async (forge, method, path, body) => {
    assert.equal(forge, 'github.com');
    if (method === 'GET' && path === endpoint) {
      if (active === 'refused') throw new ReviewForgeHttpError('Synthetic preflight refusal', 403);
      if (active === 'transient') throw new ReviewForgeNetworkError('Synthetic network error');
      return JSON.stringify({ html_url: pr, state: 'open', head: { sha: head } });
    }
    if (method === 'POST' && path === `${endpoint}/reviews`) {
      writes.push(body);
      if (active === 'ambiguous') throw new Error('Synthetic connection loss after write');
      postedState = (body as { event: string }).event === 'APPROVE' ? 'APPROVED' : 'CHANGES_REQUESTED';
      readbackAt = new Date().toISOString();
      return JSON.stringify({ id: 88, html_url: reviewUrl });
    }
    assert.equal(method, 'GET');
    const posted = writes.at(-1) as { body?: string; comments?: Array<{ line: number }> };
    if (path.startsWith(`${endpoint}/reviews/88/comments`)) {
      return JSON.stringify((posted.comments ?? []).map(({ line, ...comment }) => ({ ...comment, original_line: line })));
    }
    assert.equal(path, `${endpoint}/reviews/88`);
    return JSON.stringify({ id: 88, state: postedState, body: posted.body ?? '', submitted_at: readbackAt, commit_id: head, html_url: reviewUrl });
  });
  const app = createApp({
    repoRoot: boot, bootProjectId: bootProject.id, store: bootStore,
    manager: { isActive: () => false } as unknown as RunManager, version: 'test',
    providerAuth: connectedProviderAuth(),
    onDispose: (fn) => disposers.push(fn),
    managerRunnerFor: () => { liveTurns += 1; throw new Error('A publish must not start a manager turn'); },
    reviewPublishTask: {
      ...task,
      run: async (target, approval, authorized) => {
        assert.equal(target.root, reviewProject.root);
        assert.equal(approval.receipt.report, `${reviewProject.id}/${target.run.id}`);
        assert.equal(target.run.enforceReadOnly, true);
        delivery.push({ report: approval.receipt.report, answer: approval.answer, attempt: approval.receipt.attemptId });
        const current = next;
        next = gate();
        active = await current.waiting;
        return task.run(target, approval, authorized);
      },
    },
  });
  const api = serve({ fetch: app.fetch, hostname: host, port: 0 });
  if (!api.listening) await once(api, 'listening');
  disposers.push(() => {
    if ('closeAllConnections' in api) api.closeAllConnections();
    api.close();
  });
  const backend = `http://${host}:${(api.address() as AddressInfo).port}`;
  function request(path: string, body?: unknown, headers: Record<string, string> = {}) {
    return forward(new URL(path, backend), {
      signal: AbortSignal.timeout(10_000), headers,
      ...(body === undefined ? {} : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  }

  const phoneRequest = (path: string, body: unknown, headers: HeadersInit = {}) =>
    runInRelayScope({ deviceId: 'fixture-paired-device' }, () => {
      const requestHeaders = new Headers(headers);
      requestHeaders.set('host', 'relay.invalid');
      requestHeaders.set('content-type', 'application/json');
      return app.request(path, { method: 'POST', headers: requestHeaders, body: JSON.stringify(body) });
    });

  let origin = process.env.REVIEW_QA_ORIGIN;
  if (!origin) {
    const buildDir = join(dir, 'preview');
    await build({ ...quiet, build: { outDir: buildDir, emptyOutDir: true } });
    const preview = await servePreview({ ...quiet, build: { outDir: buildDir }, preview: { host, port: 0 } });
    disposers.push(() => {
      if ('closeAllConnections' in preview.httpServer) preview.httpServer.closeAllConnections();
      preview.httpServer.close();
    });
    origin = `http://${host}:${(preview.httpServer.address() as AddressInfo).port}`;
  }
  const staticOrigin = new URL(origin).origin;
  const approvals = new Map<string, Submit[]>();
  // Forward real Chromium requests through a loopback proxy. Playwright's interception sees
  // requests before Chromium adds Fetch Metadata and cannot stand in for the browser principal.
  const forward = async (target: URL, init: RequestInit = {}) => {
    const response = await fetch(target, { ...init, redirect: 'manual', signal: AbortSignal.timeout(12_000) });
    const headers = new Headers(response.headers);
    if (headers.has('content-encoding')) {
      // Node fetch delivers decoded bytes.
      headers.delete('content-encoding');
      headers.delete('content-length');
    }
    headers.delete('transfer-encoding');
    return new Response(response.body, { status: response.status, headers });
  };
  const proxy = serve({
    hostname: host, port: 0,
    fetch: async (req) => {
      const current = new URL(req.url);
      const path = `${current.pathname}${current.search}`;
      if (!current.pathname.startsWith('/api/')) return forward(new URL(path, staticOrigin));
      if (req.headers.get('accept')?.includes('text/event-stream') || /\/events$/.test(current.pathname)) return new Response(null, { status: 503 });
      const clicked = approvals.get(current.pathname);
      if (clicked && req.method === 'POST') {
        const incoming = await req.clone().json().catch(() => undefined) as Submit | undefined;
        if (incoming?.operation === 'submit' && incoming.answer) clicked.push(incoming);
      }
      const pairedBrowser = cases.some((sample) =>
        (current.pathname === sample.receipts || current.pathname.startsWith(sample.receipts.replace(/publish$/, ''))));
      if (pairedBrowser) {
        const headers = new Headers(req.headers);
        for (const header of ['cookie', 'origin', 'authorization']) headers.delete(header);
        headers.set('host', 'relay.invalid');
        const options = { method: req.method, headers, ...(req.body ? { body: req.body, duplex: 'half' } : {}) };
        return runInRelayScope({ deviceId: 'fixture-browser-phone' }, () => app.request(path, options));
      }
      return fetch(`${backend}${path}`, {
        method: req.method, headers: req.headers,
        ...(req.body ? { body: req.body, duplex: 'half' } : {}),
      } as RequestInit);
    },
  });
  if (!proxy.listening) await once(proxy, 'listening');
  disposers.push(() => {
    if ('closeAllConnections' in proxy) proxy.closeAllConnections();
    proxy.close();
  });
  const front = `http://${host}:${(proxy.address() as AddressInfo).port}`;
  const executablePath = process.env.REVIEW_QA_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  disposers.push(() => browser.close());

  for (const sample of cases) {
    const context = await browser.newContext({ viewport: sample.size, isMobile: sample.size.width === 390, hasTouch: sample.size.width === 390, serviceWorkers: 'block' });
    context.setDefaultTimeout(12_000);
    const clickedApprovals: Submit[] = [];
    approvals.set(sample.receipts, clickedApprovals);
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', (route) => new URL(route.request().url()).origin === front ? route.continue() : route.abort());
    const view = sample.surface === 'goal' ? 'new' : 'classic';
    assert.equal((await fetch(`${backend}/api/v1/workspace/ui-state`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view }),
    })).status, 200);
    await context.addInitScript((value) => localStorage.setItem('cez-view', value), view);
    const page = await context.newPage();
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => { dialogs.push(dialog.type()); void dialog.dismiss(); });
    await page.goto(`${front}${sample.path}`, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    const box = sample.surface === 'goal' ? page.locator('[data-slot="goal-reply"][data-decision="publish"]') : page.locator('[data-message-id="publish"]').first();
    const status = () => box.getByText(matchesPosting, { exact: true });
    const sign = { operation: 'submit', preview: sample.draft, answer: approveText };
    assert.equal((await request(sample.receipts, sign)).status, 403);
    assert.equal((await phoneRequest(sample.receipts, sign, { [MANAGER_TURN_TOKEN_HEADER]: 'fixture-agent' })).status, 403);
    assert.equal((await phoneRequest(sample.receipts, { ...sign, preview: { ...sample.draft, prUrl: pr.replace('review-fixture', 'different-fixture') } })).status, 409);
    assert.equal((await phoneRequest(sample.receipts, { ...sign, preview: { ...sample.draft, reviewHeadSha: 'b'.repeat(40) } })).status, 409);
    assert.equal((await phoneRequest(sample.receipts, { ...sign, taskQuestionKey: questionKey({ kind: 'task', projectId: bootProject.id, runId: 'wrong', requestId: 'ask' }) })).status, 409);
    if (sample.surface === 'goal' && !sample.showDrafts) {
      const [projectId, runId] = sample.report.split('/') as [string, string];
      const otherAsk = questionKey({ kind: 'task', projectId, runId, requestId: 'unrelated' });
      const unrelated = await phoneRequest(sample.receipts, { ...sign, taskQuestionKey: otherAsk });
      assert.equal(unrelated.status, 409);
      assert.match(await unrelated.text(), /different review/);
      assert.equal((await phoneRequest(sample.receipts, {
        operation: 'submit', answer: 'Publish: Don’t post. Publish nothing; keep the drafts local.', taskQuestionKey: otherAsk,
      })).status, 409);
      const taskKey = questionKey({ kind: 'task', projectId, runId, requestId: 'ask' });
      const inbox = await request(`/api/v1/workspace/questions/${encodeURIComponent(taskKey)}/answer`, { text: approveText });
      assert.equal(inbox.status, 409);
      assert.match(await inbox.text(), /Use Post selected or Discard on the review card/);
    }

    if (sample.showDrafts) {
      const [projectId, runId] = sample.report.split('/') as [string, string];
      const taskKey = questionKey({ kind: 'task', projectId, runId, requestId: 'ask' });
      const source = sample.showDrafts === 'task' ? { taskQuestionKey: taskKey } : { draftMessageId: 'manager-draft' };
      const rejected = await phoneRequest(sample.receipts, { ...sign, ...source, preview: { ...sample.draft, body: 'Unmatched synthetic draft' } });
      assert.equal(rejected.status, 409);
      assert.match(await rejected.text(), /drafts changed/);
      await box.getByRole('button', { name: 'Show drafts', exact: true }).click();
    }

    const before = delivery.length;
    const failFirst = next;
    try {
      await box.getByRole('button', { name: initial, exact: true }).click();
    } catch (error) {
      console.error('Fixture page:', new URL(page.url()).pathname, (await page.locator('body').innerText()).slice(0, 2500));
      console.error('Fixture chat:', await (await request(sample.messages)).text());
      throw error;
    }
    await status().waitFor();
    if (sample.surface === 'goal') {
      // The box swaps its actions for one busy button; nothing is left to post twice with.
      await box.getByRole('button', { name: 'Posting…', exact: true }).waitFor();
      assert.equal(await box.getByRole('button', { name: initial, exact: true }).count(), 0);
      await box.getByRole('button', { name: 'More actions' }).click();
      await page.getByText('Reviewed commit').waitFor();
      await page.keyboard.press('Escape');
    } else {
      await box.getByText('Reviewed commit').waitFor();
      assert.equal(await box.getByRole('button', { name: initial, exact: true }).isDisabled(), true);
    }
    await poll(() => delivery.length === before + 1);
    const clickedSource = clickedApprovals[0]!;
    const clicked = clickedSource.answer!;
    if (sample.showDrafts === 'manager') {
      assert.equal(clickedSource.draftMessageId, 'manager-draft');
      assert.equal(clickedSource.taskQuestionKey, undefined);
    } else if (sample.showDrafts === 'task') {
      const [projectId, runId] = sample.report.split('/') as [string, string];
      assert.equal(clickedSource.taskQuestionKey, questionKey({ kind: 'task', projectId, runId, requestId: 'ask' }));
      assert.equal(clickedSource.draftMessageId, undefined);
    }
    if (sample.surface === 'goal') assert.equal(clicked, approveText);
    else {
      assert.ok(clicked.startsWith('Publish: Post selected\nMatch these selected IDs to the exact recovered drafts'));
      assert.ok(clicked.endsWith(approveText.split('\n')[1]!));
      for (const [index, id] of ['one', 'two', 'three', 'four'].entries()) {
        assert.ok(clicked.includes(`- ${id} → "sample.ts:${index + 2}" (RIGHT), body "Exact finding ${index + 1}."`));
      }
    }
    assert.equal(delivery.at(-1)?.answer, clicked);
    assert.equal(delivery.at(-1)?.report, sample.report);
    await page.reload();
    await status().waitFor();
    assert.equal(delivery.length, before + 1);
    const attempt = delivery.at(-1)!.attempt;
    assert.equal((await phoneRequest(sample.receipts, { ...sign, answer: clicked })).status, 200);
    assert.equal(delivery.length, before + 1);

    if (sample.mode === 'retry') {
      await box.getByRole('button', { name: 'Next question →' }).click();
      if (sample.surface === 'goal') await page.locator('[data-slot="goal-reply"][data-decision="next"]').waitFor();
    }
    failFirst.open(sample.mode === 'edit' ? 'refused' : 'transient');
    const receipt = page.locator('[data-slot="goal-review-receipt"][data-message-id="publish"]');
    await receipt.getByText(sample.mode === 'edit' ? 'GitHub refused access. Check the cockpit’s GitHub permissions.' : 'GitHub did not answer. Check your connection.').waitFor();
    const succeed = next;
    const priorWrites = writes.length;
    if (sample.mode === 'retry') {
      await receipt.getByRole('button', { name: 'Post again', exact: true }).click();
      await receipt.getByText(matchesPosting, { exact: true }).waitFor();
      await phoneRequest(sample.receipts, { operation: 'retry', attemptId: attempt });
      assert.equal(delivery.at(-1)?.answer, clicked);
    } else {
      await (sample.surface === 'goal' ? box : receipt).getByRole('button', { name: 'Edit choices', exact: true }).click();
      await box.getByRole('radio', { name: 'Approve', exact: true }).click();
      assert.equal(delivery.length, before + 1);
      await box.getByRole('button', { name: 'Approve with summary and 4 comments', exact: true }).click();
      await receipt.getByText('Posting: Approve with summary and 4 comments…', { exact: true }).waitFor();
      assert.equal(clickedApprovals[1]?.answer, clicked.replace('state: request-changes', 'state: approve'));
      assert.equal(delivery.at(-1)?.answer, clickedApprovals[1]?.answer);
    }
    await poll(() => delivery.length === before + 2);
    succeed.open('ready');
    try {
      const text = sample.mode === 'edit' ? confirmed.replace('Requested changes', 'Approved') : confirmed;
      // The box splits the line: what was posted, then how much.
      const parts = sample.surface === 'goal' && await box.count() ? text.split(' · ') : [text];
      for (const part of parts) await receipt.getByText(part, { exact: true }).waitFor();
    } catch (error) {
      console.error('Fixture receipt:', await receipt.allTextContents(), 'writes:', writes.length);
      console.error('Fixture chat:', await (await request(sample.messages)).text());
      throw error;
    }
    const readback = await (await request(sample.messages)).json() as { messages: ManagerMessage[] };
    const published = readback.messages.find((message) => message.id === 'publish');
    assert.equal(published?.kind === 'assistant' && published.reviewPublishReceipt?.status === 'posted' &&
      published.reviewPublishReceipt.submittedAt, readbackAt);
    assert.equal(await receipt.getByRole('link', { name: 'View on GitHub' }).getAttribute('href'), reviewUrl);
    assert.deepEqual(dialogs, []);
    assert.equal(writes.length, priorWrites + 1);
    assert.deepEqual(writes.at(-1), {
      event: sample.mode === 'edit' ? 'APPROVE' : 'REQUEST_CHANGES',
      commit_id: head, body: sample.draft.body,
      comments: sample.draft.items!.map(({ file, line, side, body }) => ({ path: file, line, side, body })),
    });

    if (sample.mode === 'edit') {
      const advance = sample.surface === 'goal'
        ? box.getByRole('button', { name: 'Next →' })
        : receipt.getByRole('button', { name: 'Next question →' });
      await advance.click();
    }
    if (sample.showDrafts) {
      console.log(`Pass Show drafts from ${sample.showDrafts} at ${sample.size.width}x${sample.size.height}: exact source, refusal for unmatched bytes, verified publication`);
      await context.close();
      continue;
    }
    if (sample.surface === 'goal') await page.locator('[data-slot="goal-reply"][data-decision="next"]').getByRole('button', { name: 'Next question', exact: true }).click();
    const discard = sample.surface === 'goal' ? page.locator('[data-slot="goal-reply"][data-decision="discard"]') : page.locator('[data-message-id="discard"]').first();
    if (sample.surface === 'goal' && sample.size.width < 768) {
      await discard.getByRole('button', { name: 'More actions' }).click();
      await page.getByRole('dialog', { name: 'More review actions' }).getByRole('button', { name: /Discard review/i }).click();
    } else await discard.getByRole('button', { name: /Don.t post|Discard review/i }).click();
    await discard.getByText('Discarded, nothing posted.', { exact: true }).waitFor();
    assert.equal(writes.length, priorWrites + 1);
    assert.equal(liveTurns, 0);
    console.log(`Pass ${sample.surface} ${sample.size.width}x${sample.size.height} (paired relay): exact delivery, reload, ${sample.mode}, verified link, Next and discard`);
    await context.close();
  }

  for (const sample of noneCases) {
    const choice = sample.authority === 'paired' ? 'none' : '"none"';
    const body = { operation: 'submit', preview: sample.draft, answer: `Publish: Post selected\nPost items: ${choice} · state: approve · body: skip` };
    const priorWrites = writes.length;
    const scheduled = next;
    if (sample.authority === 'paired') {
      assert.equal((await phoneRequest(sample.receipts, body)).status, 200);
    } else {
      process.env.CEZ_REMOTE = '1';
      try {
        const headers = { origin: backend, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' };
        const chat = await request(sample.messages, undefined, { ...headers, referer: `${backend}/manager/fixture` });
        assert.equal(chat.headers.get('set-cookie'), null);
        const response = await request(sample.receipts, body, headers);
        assert.equal(response.status, 409);
        assert.match((await response.json() as { error: string }).error, /paired device/);
        const history = await (await request(sample.messages)).json() as { messages: ManagerMessage[] };
        assert.equal(history.messages.some((item) => item.id === 'none' && item.kind === 'assistant' && item.reviewPublishReceipt !== undefined), false);
        assert.equal(writes.length, priorWrites);
        assert.equal((await phoneRequest(sample.receipts, body)).status, 200);
      } finally {
        process.env.CEZ_REMOTE = '0';
      }
    }
    scheduled.open('ready');
    await poll(async () => {
      const chat = await (await request(sample.messages)).json() as { messages: ManagerMessage[] };
      const row = chat.messages.find((item) => item.id === 'none');
      return row?.kind === 'assistant' && row.reviewPublishReceipt?.status === 'posted';
    });
    assert.equal(writes.length, priorWrites + 1);
    assert.deepEqual(writes.at(-1), {
      commit_id: head, event: 'APPROVE',
      ...(sample.authority === 'hosted' ? { comments: [{ path: 'sample.ts', line: 9, side: 'LEFT', body: 'Exact synthetic none comment.' }] } : {}),
    });
    console.log(`Pass ${sample.authority === 'hosted' ? 'hosted fallback to paired' : 'paired approval'}: exact ${choice} selection sent to the fixture forge`);
  }

  const sample = cases.find(({ surface }) => surface === 'manager')!;
  const prior = managerStore.message(sample.workspace, 'publish');
  assert.equal(prior?.kind, 'assistant');
  if (prior?.kind !== 'assistant') throw new Error('Review fixture not found');
  const localRefusal = 'local-refusal';
  managerStore.persistMessage(sample.workspace, assistant(localRefusal, 100, prior.ask));
  const localMetadata = { origin: new URL(backend).origin, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' };
  const chatRead = await request(sample.messages, undefined, { ...localMetadata, referer: `${backend}/manager/fixture` });
  assert.equal(chatRead.headers.get('set-cookie'), null);
  const beforeDenial = delivery.length;
  const denied = await request(sample.receipts.replace(/publish$/, localRefusal), {
    operation: 'submit', preview: sample.draft, answer: approveText,
  }, localMetadata);
  assert.equal(denied.status, 409);
  assert.match((await denied.json() as { error: string }).error, /paired device/);
  const history = await (await request(sample.messages)).json() as { messages: ManagerMessage[] };
  const unanswered = history.messages.find((message) => message.id === localRefusal);
  assert.equal(unanswered?.kind === 'assistant' ? unanswered.reviewPublishReceipt : undefined, undefined);
  assert.equal(delivery.length, beforeDenial);
  console.log('Pass unpaired local HTTP caller: inline handoff with no receipt or forge delivery');
}

try {
  await main();
} finally {
  for (const dispose of disposers.reverse()) await dispose();
  rmSync(dir, { recursive: true, force: true });
}
