/** Isolated stub-forge QA: node --import tsx tests/review-publish-head-moved.browser.ts */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';
import type { ManagerMessage, QuestionPreview } from '@open-mercato/cezar-contract';
import { GoalsStore } from '../packages/cezar/src/managers/goals-store.ts';
import { ManagerStore } from '../packages/cezar/src/managers/store.ts';
import { runInRelayScope } from '../packages/cezar/src/relay/scope.ts';
import { RunStore } from '../packages/cezar/src/runs/store.ts';
import { createReviewPublishTask } from '../packages/cezar/src/server/forge/review-publish-task.ts';
import { connectedProviderAuth } from '../packages/cezar/src/server/provider-auth.testkit.ts';
import { createApp } from '../packages/cezar/src/server/server.ts';
import { registerProject } from '../packages/cezar/src/workspace/projects.ts';
import type { RunManager } from '../packages/cezar/src/workflows/run.ts';

const dir = mkdtempSync(join(tmpdir(), 'cez-review-head-'));
const stop: Array<() => void | Promise<void>> = [];
const host = '127.0.0.1';
const repo = 'fixture-owner/review-fixture';
const pr = (number: number) => `https://github.com/${repo}/pull/${number}`;
const reviewed = 'a'.repeat(40);
const moved = 'b'.repeat(40);
const base = 'c'.repeat(40);
const summary = 'Synthetic summary.';
const draftOne = 'First synthetic finding.';
const draftTwo = 'Second synthetic finding.';
const reviewBody = summary;
const commentBody = `${summary}\n\nOn sample.ts:9 (outdated)\n\n${draftOne}\n\nOn sample.ts:20 (outdated)\n\n${draftTwo}`;
const at = new Date(Date.now() - 10_000).toISOString();
const questions = [{ header: 'Publish', question: 'Post the synthetic review?', options: [{ label: 'Post' }, { label: 'Discard' }] }];

async function main() {
  const checkout = join(dir, 'checkout');
  const bin = join(dir, 'bin');
  mkdirSync(checkout);
  mkdirSync(bin);
  for (const command of ['gh', 'codex', 'claude', 'opencode', 'cursor-agent', 'gemini', 'npx']) {
    writeFileSync(join(bin, command), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  }
  Object.assign(process.env, {
    CEZ_HOME: join(dir, 'home'), CEZ_TELEMETRY: '0', CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_NO_BANNER: '1',
    CEZ_RELAY: '0', CEZ_MANAGERS: '1', CEZ_AUTOMATIONS: '0', CEZ_REMOTE: '0', CEZ_DRY_RUN: '0',
    GH_CONFIG_DIR: join(dir, 'empty-gh'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    PATH: `${bin}:${process.env.PATH ?? ''}`,
  });
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: checkout, timeout: 5000 });
  execFileSync('git', ['remote', 'add', 'origin', `https://github.com/${repo}.git`], { cwd: checkout, timeout: 5000 });
  const project = await registerProject(checkout);
  const store = RunStore.open(join(checkout, '.ai', 'cezar'));
  const managers = new ManagerStore(() => {});
  const goals = new GoalsStore(() => {});
  const cases = [1440, 390].flatMap((width) => [false, true].map((closed) => ({ width, closed }))).map(({ width, closed }, i) => {
    const number = 42 + i;
    const managerId = `fixture-${number}`;
    const goalSurface = width === 1440;
    managers.mutate((all) => [...all, {
      id: managerId, name: 'Synthetic workspace', projects: [project.id], instructions: '', avatar: 0,
      cronMinutes: 0, jobs: [], followUp: false, createdAt: at, updatedAt: at,
    }]);
    const goal = goals.create(managerId, { title: 'Synthetic goal' }, at);
    const run = store.createRun({ title: 'Synthetic review', workflow: 'review-pr', task: `Review ${pr(number)}`, steps: [] });
    store.updateRun(run.id, {
      status: 'waiting', idleClosedAt: at, enforceReadOnly: true, referencedPullRequestUrl: pr(number),
      graphState: { loops: {}, taken: [], outputs: { checkout: { number, head: reviewed } } },
    });
    const report = `${project.id}/${run.id}`;
    const draft: QuestionPreview = {
      kind: 'review', prUrl: pr(number), report, reviewHeadSha: reviewed, body: summary,
      recommendation: { state: 'request-changes', reason: 'Two synthetic findings.' },
      items: [
        { id: 'one', file: 'sample.ts', line: 9, side: 'LEFT', body: draftOne },
        { id: 'two', file: 'sample.ts', line: 20, side: 'RIGHT', body: draftTwo },
      ],
    };
    store.recordTaskAsk(run.id, { cardId: 'draft', requestId: 'draft-request', askedAt: at, questions, preview: draft });
    const message: ManagerMessage = {
      id: 'publish', seq: 1, at, kind: 'assistant', streaming: false, turn: 'chat', text: '', commands: [],
      ask: { about: [{ pr: number }, { task: report, ask: 'draft' }], questions, preview: draft },
    };
    if (goalSurface) {
      goals.linkTask(managerId, goal.id, { projectId: project.id, runId: run.id }, at);
      goals.persistMessage(managerId, goal.id, message);
    } else managers.persistMessage(managerId, message);
    return {
      width, closed, number, run, goalSurface, writes: [] as object[],
      path: goalSurface ? `/ws/${managerId}/goals/${goal.id}` : `/manager/${managerId}`,
    };
  });
  store.flush({ throwOnError: true });

  const publisher = createReviewPublishTask(async (forge, method, path, body) => {
    assert.equal(forge, 'github.com');
    const match = /\/(?:pulls|issues)\/(?:comments\/)?(\d+)/.exec(path);
    const sample = cases.find(({ number }) => number === Number(match?.[1]));
    assert.ok(sample, path);
    const { closed, number, writes } = sample;
    const pull = `repos/${repo}/pulls/${number}`;
    if (method === 'GET' && path === pull) {
      return JSON.stringify({ html_url: pr(number), state: closed ? 'closed' : 'open', merged: false, head: { sha: moved }, base: { sha: base } });
    }
    if (method === 'POST') {
      assert.equal(path, closed ? `repos/${repo}/issues/${number}/comments` : `${pull}/reviews`);
      assert.deepEqual(body, closed ? { body: commentBody } : {
        body: reviewBody, commit_id: reviewed, event: 'REQUEST_CHANGES',
        comments: [
          { path: 'sample.ts', line: 9, side: 'LEFT', body: draftOne },
          { path: 'sample.ts', line: 20, side: 'RIGHT', body: draftTwo },
        ],
      });
      writes.push(body!);
      return JSON.stringify({ id: number });
    }
    assert.equal(writes.length, 1);
    const time = new Date().toISOString();
    if (closed) {
      assert.equal(path, `repos/${repo}/issues/comments/${number}`);
      return JSON.stringify({ id: number, body: commentBody, created_at: time, html_url: `${pr(number)}#issuecomment-${number}` });
    }
    if (path === `${pull}/reviews/${number}/comments?per_page=100`) {
      return JSON.stringify([
        { path: 'sample.ts', original_line: 9, side: 'LEFT', body: draftOne },
        { path: 'sample.ts', original_line: 20, side: 'RIGHT', body: draftTwo },
      ]);
    }
    assert.equal(path, `${pull}/reviews/${number}`);
    return JSON.stringify({ id: number, body: reviewBody, submitted_at: time,
      html_url: `${pr(number)}#pullrequestreview-${number}`, commit_id: reviewed, state: 'CHANGES_REQUESTED' });
  });
  const app = createApp({
    repoRoot: checkout, bootProjectId: project.id, store, version: 'test',
    manager: { isActive: () => false } as unknown as RunManager,
    providerAuth: connectedProviderAuth(), onDispose: (fn) => stop.push(fn), reviewPublishTask: publisher,
    managerRunnerFor: () => { throw new Error('Review publication started a manager turn'); },
  });
  const buildDir = join(dir, 'preview');
  const vite = { logLevel: 'error' as const, configFile: resolve('packages/web/vite.config.ts'), build: { outDir: buildDir, emptyOutDir: true } };
  await build(vite);
  const staticServer = await preview({ ...vite, preview: { host, port: 0 } });
  stop.push(() => {
    if ('closeAllConnections' in staticServer.httpServer) staticServer.httpServer.closeAllConnections();
    staticServer.httpServer.close();
  });
  const staticOrigin = `http://${host}:${(staticServer.httpServer.address() as AddressInfo).port}`;
  const server = serve({
    hostname: host, port: 0, fetch: async (req) => {
      const url = new URL(req.url);
      const path = `${url.pathname}${url.search}`;
      if (!url.pathname.startsWith('/api/')) {
        const response = await fetch(new URL(path, staticOrigin), { signal: AbortSignal.timeout(10_000) });
        const headers = new Headers(response.headers);
        if (headers.has('content-encoding')) {
          headers.delete('content-encoding');
          headers.delete('content-length');
        }
        headers.delete('transfer-encoding');
        return new Response(response.body, { status: response.status, headers });
      }
      if (req.headers.get('accept')?.includes('text/event-stream') || /\/events$/.test(url.pathname)) return new Response(null, { status: 503 });
      if (!url.pathname.includes('/review-receipts/')) return app.fetch(req);
      const headers = new Headers(req.headers);
      for (const header of ['cookie', 'origin', 'authorization']) headers.delete(header);
      headers.set('host', 'relay.invalid');
      const options = { method: req.method, headers, ...(req.body ? { body: req.body, duplex: 'half' } : {}) };
      return runInRelayScope({ deviceId: 'fixture-device' }, () => app.request(path, options));
    },
  });
  if (!server.listening) await once(server, 'listening');
  stop.push(() => { if ('closeAllConnections' in server) server.closeAllConnections(); server.close(); });
  const origin = `http://${host}:${(server.address() as AddressInfo).port}`;
  const executablePath = process.env.REVIEW_QA_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  stop.push(() => browser.close());

  for (const { width, closed, number, run, goalSurface, path, writes } of cases) {
    const height = width === 1440 ? 900 : 844;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: !goalSurface, hasTouch: !goalSurface, serviceWorkers: 'block' });
    context.setDefaultTimeout(12_000);
    try {
      await context.routeWebSocket('**/*', (socket) => socket.close());
      await context.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const view = goalSurface ? 'new' : 'classic';
      assert.equal((await fetch(`${origin}/api/v1/workspace/ui-state`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view }),
      })).status, 200);
      await context.addInitScript((value) => localStorage.setItem('cez-view', value), view);
      const page = await context.newPage();
      page.on('dialog', () => { throw new Error('Unexpected browser dialog'); });
      await page.goto(`${origin}${path}`, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      const card = goalSurface ? page.locator('[data-slot="goal-reply"][data-decision="publish"]') : page.locator('[data-message-id="publish"]').first();
      await card.getByRole('button', { name: 'Request changes with summary and 2 comments', exact: true }).click();
      const receipt = page.locator('[data-slot="goal-review-receipt"][data-message-id="publish"]').first();
      if (closed) {
        const failed = receipt.locator('[role="alert"]');
        await failed.getByText('The pull request is closed.').waitFor();
        assert.equal(writes.length, 0);
        // The goal's review box keeps a receipt's actions in its footer.
        const actions = goalSurface ? card.locator('[data-slot="goal-review-actions"]') : receipt;
        const buttons = (await actions.getByRole('button').allTextContents()).filter(Boolean);
        assert.deepEqual(buttons, ['Post anyway as a comment', 'Edit choices', goalSurface ? 'Next →' : 'Next question →']);
        await actions.getByRole('button', { name: 'Post anyway as a comment', exact: true }).click();
      }
      const link = receipt.getByRole('link', { name: 'View on GitHub' });
      await link.waitFor();
      assert.equal(await link.getAttribute('href'), `${pr(number)}#${closed ? 'issuecomment' : 'pullrequestreview'}-${number}`);
      assert.equal(writes.length, 1);
      assert.equal(store.getRun(run.id)?.asks?.find(({ requestId }) => requestId === 'draft-request')?.closed?.reason, 'answered');
      console.log(`${width}x${height} ${goalSurface ? 'goal' : 'manager'}: ${closed ? 'explicit closed PR comment' : 'pinned moved-head review'} verified`);
    } finally {
      await context.close();
    }
  }
}

try {
  await main();
} finally {
  for (const dispose of stop.reverse()) await dispose();
  rmSync(dir, { force: true, recursive: true });
}
