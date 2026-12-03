/** Headless regression for the product chat components. Run with node --import tsx tests/review-publish-no-dialog.browser.ts. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { chromium } from 'playwright-core';
import { build } from 'vite';
import {
  MANAGER_TURN_TOKEN_HEADER, goalReviewReceiptInputSchema, parseReviewThreadSelection,
  type GithubReviewThreads, type GoalReviewReceiptInput, type ManagerMessage,
} from '@open-mercato/cezar-contract';
import { createReviewPublishReceipts } from '../packages/cezar/src/managers/review-publish-receipts.ts';
import { runInRelayScope } from '../packages/cezar/src/relay/scope.ts';
import { selectedReviewDraft } from '../packages/cezar/src/server/forge/review-publish-task.ts';
import { createReviewApproval, reviewApprovalHandoff } from '../packages/cezar/src/server/review-approval.ts';

const prUrl = 'https://github.com/fixture-owner/review-fixture/pull/42';
const reviewUrl = `${prUrl}#pullrequestreview-88`;
const report = 'review-project/review-run';
const headSha = 'a'.repeat(40);
const threadId = 'PRRT_selected';
const cases = [
  { managerId: 'goal-desktop', goalId: 'fixture-goal', width: 1440, height: 900, paired: false },
  { managerId: 'manager-desktop', width: 1440, height: 900, paired: false },
  { managerId: 'goal-paired-desktop', goalId: 'fixture-goal', width: 1440, height: 900, paired: true },
  { managerId: 'manager-paired-desktop', width: 1440, height: 900, paired: true },
  { managerId: 'goal-phone', goalId: 'fixture-goal', width: 390, height: 844, paired: true },
  { managerId: 'manager-phone', width: 390, height: 844, paired: true },
];
const draft: Extract<ManagerMessage, { kind: 'assistant' }> = {
  id: 'publish', seq: 1, at: '2026-12-03T10:00:00Z', kind: 'assistant', streaming: false,
  commands: [], turn: 'chat', text: '',
  ask: {
    questions: [{ header: 'Publish', question: 'Post the review on PR 42?', options: [{ label: 'Post' }, { label: 'Discard' }] }],
    about: [{ task: report }, { pr: 42 }],
    preview: {
      kind: 'review', prUrl, report, reviewHeadSha: headSha, body: 'Exact synthetic summary.',
      recommendation: { state: 'request-changes', reason: 'Two synthetic findings.' },
      items: [
        { id: 'keep', file: 'sample.ts', line: 9, side: 'LEFT', body: 'Exact synthetic finding.' },
        { id: 'skip', file: 'sample.ts', line: 15, side: 'RIGHT', body: 'Unselected synthetic finding.' },
      ],
    },
  },
};
const threads: GithubReviewThreads = {
  available: true, prUrl, headSha,
  threads: [threadId, 'PRRT_unselected'].map((id, index) => ({
    id, path: 'sample.ts', line: 19 + index, originalLine: 19 + index, side: 'RIGHT', outdated: false,
    resolved: false, canResolve: true, moreReplies: false,
    comments: [{ author: 'fixture-reviewer', body: `Synthetic earlier thread ${index + 1}.`, fromPrAuthor: false }],
  })),
};

// Mount the real goal reply and manager transcript components with their real API hooks.
// The harness supplies only a synthetic message and a loopback Hono transport.
const entry = `
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { useGoalMessages } from '@/api/goals'
import { managerChat, useManagerMessages } from '@/api/managers'
import { ManagerMessageRow } from '@/routes/manager/manager-message'
import { GoalScopeContext } from '@/routes/new-view/goal/goal-panel'
import { GoalReplyLine } from '@/routes/new-view/goal/goal-reply-line'
import '@/styles/index.css'

const [, managerId, goalId] = location.pathname.split('/')
const unexpected = async () => { throw new Error('Review publication reached a chat action') }

function Fixture() {
  const goal = useGoalMessages(goalId ? managerId : undefined, goalId)
  const manager = useManagerMessages(managerId, !goalId)
  const message = (goalId ? goal.data?.messages : managerChat(manager.data))?.[0]
  if (!message) return null
  return <main className="mx-auto max-w-3xl p-4">
    {goalId
      ? <GoalScopeContext.Provider value={{ workspaceId: managerId, goalId }}>
          <GoalReplyLine decision={message} position={1} total={1} tasks={[]} ownerId={managerId}
            onDecide={unexpected} onAnswerSplit={unexpected} onAnswerAsk={unexpected} onSend={unexpected} />
        </GoalScopeContext.Provider>
      : <ManagerMessageRow message={message} origin={{ id: managerId, name: 'Fixture manager' }} onDecide={unexpected} />}
  </main>
}

window.__cezBootDone?.()
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}>
  <BrowserRouter><Fixture /></BrowserRouter>
</QueryClientProvider>)
`;

function fixture(buildDir: string) {
  const app = new Hono();
  const messages = new Map<string, ManagerMessage>();
  const writes: unknown[] = [];
  const service = createReviewPublishReceipts({
    goalMessage: ({ managerId }) => messages.get(managerId),
    workspaceMessage: ({ managerId }) => messages.get(managerId),
    decorate: async (_id, message) => message,
    taskQuestions: async () => [],
    nextSeq: () => 2,
    persist: ({ managerId }, message) => {
      messages.set(managerId, message);
      return message;
    },
    closeWorkspace: () => {},
    closeTask: async () => { throw new Error('Fixture has no linked question to close'); },
    pin: async () => ({ prUrl, headSha }),
    validateThreadTarget: async () => true,
    publish: async ({ managerId }, approved, exactApproval) => {
      assert.equal(exactApproval(), true);
      assert.equal(approved.receipt.status, 'posting');
      assert.ok(approved.receipt.attemptId);
      writes.push({
        managerId, report: approved.receipt.report, prUrl: approved.receipt.prUrl,
        commit: approved.receipt.headSha, action: approved.receipt.action,
        ...selectedReviewDraft(approved), threads: parseReviewThreadSelection(approved.answer),
      });
      return { reviewUrl, submittedAt: new Date().toISOString(), threads: { resolved: [threadId], unconfirmed: [] } };
    },
  });
  const approval = createReviewApproval(
    (c) => c.req.header(MANAGER_TURN_TOKEN_HEADER) !== undefined || c.req.header('x-cezar-manager-agent') !== undefined,
    (c, origin) => new URL(c.req.url).origin === origin,
  );
  app.get('/api/v1/workspace/questions', (c) => c.json({ open: [], closed: [], counts: { live: 0, older: 0 }, olderAfterDays: 7 }));
  app.get('/api/v1/p/review-project/runs/review-run/review-threads', (c) => c.json(threads));
  const samples = cases.map((sample) => {
    messages.set(sample.managerId, draft);
    const scope = { managerId: sample.managerId, ...(sample.goalId ? { goalId: sample.goalId } : {}), messageId: draft.id };
    const base = `/api/v1/workspace/managers/${sample.managerId}${sample.goalId ? `/goals/${sample.goalId}` : ''}`;
    const path = `/${sample.managerId}${sample.goalId ? `/${sample.goalId}` : ''}`;
    const receiptPath = `${base}/review-receipts/${draft.id}`;
    app.get(path, serveStatic({ root: buildDir, path: 'index.html' }));
    app.get(`${base}/messages`, (c) => c.json({ messages: [messages.get(sample.managerId)], hasMore: false }));
    const submits: GoalReviewReceiptInput[] = [];
    let release!: () => void;
    const unblocked = new Promise<void>((done) => { release = done; });
    app.post(receiptPath, async (c) => {
      const input = goalReviewReceiptInputSchema.parse(await c.req.json());
      if (input.operation === 'submit') {
        submits.push(input);
        await unblocked;
      }
      const respond = async () => {
        const authorize = approval.authority(c);
        if (!authorize) return c.json({ error: 'Requires user approval' }, 403);
        const handoff = reviewApprovalHandoff(authorize, input);
        if (handoff) return c.json({ error: handoff }, 409);
        const result = await service.mutate(scope, input, authorize);
        if ('error' in result) return c.json({ error: result.error }, result.status);
        return c.json(result);
      };
      // The fixture picks relay cases in server code, the same scope that the relay's
      // authenticated request handler establishes in production.
      return sample.paired ? runInRelayScope({ deviceId: 'fixture-phone' }, respond) : respond();
    });
    return { ...sample, path, receiptPath, release, submits };
  });
  app.get('/assets/*', serveStatic({ root: buildDir }));
  return { app, messages, writes, samples };
}

const buildDir = mkdtempSync(join(tmpdir(), 'cez-review-no-dialog-'));
const disposers: Array<() => void | Promise<void>> = [];
try {
  const started = performance.now();
  const moduleUrl = '/src/review-publish-no-dialog-fixture.tsx';
  const moduleId = resolve('packages/web', moduleUrl.slice(1));
  process.env.VITE_CEZ_API_BASE = '';
  await build({
    configFile: resolve('packages/web/vite.config.ts'), logLevel: 'error',
    build: { outDir: buildDir, emptyOutDir: true },
    plugins: [{
      name: 'review-no-dialog-fixture',
      transformIndexHtml: { order: 'pre', handler: (html) => html.replace('/src/main.tsx', moduleUrl) },
      resolveId: (id) => id === moduleUrl ? moduleId : undefined,
      load: (id) => id === moduleId ? entry : undefined,
    }],
  });
  console.log(`Built synthetic fixture in ${Math.round(performance.now() - started)} ms`);
  const { app, messages, samples, writes } = fixture(buildDir);
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  for (const sample of samples) disposers.push(sample.release);
  disposers.push(() => { server.close(); if ('closeAllConnections' in server) server.closeAllConnections(); });
  if (!server.listening) await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const executablePath = process.env.REVIEW_QA_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  disposers.push(() => browser.close());

  for (const sample of samples) {
    const caseStart = performance.now();
    const context = await browser.newContext({
      viewport: { width: sample.width, height: sample.height },
      isMobile: sample.width === 390, hasTouch: sample.width === 390, serviceWorkers: 'block',
    });
    try {
      context.setDefaultTimeout(12_000);
      await context.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await context.routeWebSocket('**/*', (socket) => socket.close());
      const page = await context.newPage();
      const dialogs: string[] = [];
      page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
      await page.goto(`${origin}${sample.path}`, { waitUntil: 'domcontentloaded' });
      await page.locator('[data-slot="ask-preview-keep"]').nth(1).uncheck();
      await page.getByText('Earlier review threads (2)', { exact: true }).click();
      await page.locator(`[data-thread-id="${threadId}"]`).getByRole('checkbox', { name: 'Resolve after posting' }).check();
      const exactThread = page.getByRole('region', { name: 'Threads to resolve after posting' });
      assert.match(await exactThread.innerText(), /Synthetic earlier thread 1\./);
      assert.doesNotMatch(await exactThread.innerText(), /Synthetic earlier thread 2\./);
      const before = writes.length;
      const request = page.waitForRequest((req) => req.method() === 'POST' && new URL(req.url()).pathname === sample.receiptPath);
      await page.getByRole('button', { name: 'Request changes with summary and 1 comment · resolve 1 thread', exact: true }).click();
      const posting = page.getByRole('button', { name: 'Posting…', exact: true });
      await Promise.all([posting.waitFor(), request]);
      assert.equal(await posting.isDisabled(), true);
      assert.deepEqual(dialogs, []);
      assert.equal(await page.getByRole('alertdialog').count(), 0);
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.equal(writes.length, before);
      sample.release();

      if (sample.paired) {
        await page.locator('[data-slot="goal-review-receipt"][data-status="posted"]').waitFor();
        assert.equal(await page.getByRole('link', { name: 'View on GitHub' }).getAttribute('href'), reviewUrl);
        assert.deepEqual(writes.slice(before), [{
          managerId: sample.managerId, report, prUrl, commit: headSha, action: 'request-changes',
          body: 'Exact synthetic summary.',
          comments: [{ path: 'sample.ts', line: 9, side: 'LEFT', body: 'Exact synthetic finding.' }],
          threads: { report, prUrl, headSha, ids: [threadId] },
        }]);
      } else {
        await page.getByText('To post this review, open the same chat on a paired device.', { exact: true }).waitFor();
        assert.equal(writes.length, before);
        assert.deepEqual(messages.get(sample.managerId), draft);
        assert.equal(await page.getByRole('button', { name: 'Request changes with summary and 1 comment · resolve 1 thread', exact: true }).isEnabled(), true);
      }
      assert.equal(sample.submits.length, 1);
      assert.deepEqual(dialogs, []);
      assert.equal(await page.getByRole('alertdialog').count(), 0);
      assert.equal(await page.getByRole('dialog').count(), 0);
      console.log(`Pass ${sample.managerId} ${sample.width}x${sample.height} (${Math.round(performance.now() - caseStart)} ms)`);
    } finally {
      sample.release();
      await context.close();
    }
  }
} finally {
  for (const dispose of disposers.reverse()) await dispose();
  rmSync(buildDir, { recursive: true, force: true });
}
