/**
 * Headless human walkthrough of publish and merge cards (#2616 items 168879 + bc2f94).
 * Run: node --import tsx tests/publish-merge-walkthrough.browser.ts
 * Writes shots + walkthrough.html into CEZ_ARTIFACTS_DIR.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { chromium, type Page } from 'playwright-core';
import { build, preview as servePreview } from 'vite';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { RunStore } from '../packages/cezar/src/runs/store.ts';
import type { RunManager } from '../packages/cezar/src/workflows/run.ts';
import { createReviewPublishTask } from '../packages/cezar/src/server/forge/review-publish-task.ts';
import { connectedProviderAuth } from '../packages/cezar/src/server/provider-auth.testkit.ts';
import { createApp } from '../packages/cezar/src/server/server.ts';

const artifacts = process.env.CEZ_ARTIFACTS_DIR ?? join(homedir(), '.cezar', 'artifacts', 'walkthrough');
const shots = join(artifacts, 'shots');
const fixture = JSON.parse(readFileSync(new URL('../packages/cezar/src/server/fixtures/review-publish-real-cards.json', import.meta.url), 'utf8')) as {
  manager: { id: string } & Record<string, unknown>;
  goals: Array<{ id: string } & Record<string, unknown>>;
  reviewGoal: ManagerMessage[];
  openapiGoal: ManagerMessage[];
  run: { id: string; asks: unknown[] } & Record<string, unknown>;
};
const managerId = fixture.manager.id;
const OPENAPI = 'openapi-pr-reviews';
const REVIEW = 'review-prs-i-m-marked-as-reviewer';
const dir = mkdtempSync(join(tmpdir(), 'cez-walk-'));
const disposers: Array<() => void | Promise<void>> = [];
const host = '127.0.0.1';
const captions: Array<{ file: string; caption: string }> = [];
const frictions: string[] = [];

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
const CONTEXT_PATCH = `@@ -1,600 +1,600 @@\n${' line\n'.repeat(600)}`;
const draftFiles = () => [...new Set([...fixture.reviewGoal, ...fixture.openapiGoal].flatMap((message) => {
  if (message.kind !== 'assistant') return [];
  return message.ask?.preview?.items ?? [];
}).flatMap((item) => item.file ? [item.file] : []))];

const mergePending = (id: string, seq: number, number: number, extra: Record<string, unknown> = {}): ManagerMessage => ({
  id, seq, at: '2026-12-04T15:00:00.000Z', kind: 'action', status: 'pending',
  action: { type: 'merge-pr', projectId: 'shopware', number, title: `PR ${number}`, method: 'squash', headSha: 'a'.repeat(40) },
  reason: 'Checks are green.',
  ...extra,
} as ManagerMessage);

async function shot(page: Page, name: string, caption: string) {
  const file = `${name}.png`;
  await page.screenshot({ path: join(shots, file), fullPage: false });
  captions.push({ file, caption });
}

async function overflowOk(page: Page, where: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (wide > 1) frictions.push(`${where}: page scrollWidth exceeds viewport by ${wide}px`);
  assert.ok(wide <= 1, `${where}: horizontal page scroll ${wide}px`);
}

async function main() {
  mkdirSync(shots, { recursive: true });
  const beforeDir = '/Users/patryk/cezar/projects/cezar/.ai/cezar/artifacts/248dbac1-0ce0-46de-99ca-2642155646ee/shots';
  try {
    cpSync(join(beforeDir, 'after-390x844-1-card.png'), join(shots, 'before-390x844-card.png'));
    cpSync(join(beforeDir, 'after-1440x900-1-card.png'), join(shots, 'before-1440x900-card.png'));
    cpSync(join(beforeDir, 'after-390x844-2-after-post.png'), join(shots, 'before-390x844-post.png'));
    captions.push(
      { file: 'before-390x844-card.png', caption: 'Before (248dbac1): 390×844 publish card still overflowed the page' },
      { file: 'before-1440x900-card.png', caption: 'Before (248dbac1): 1440×900 OpenAPI card' },
    );
  } catch { /* sibling artifacts may be gone */ }

  const home = join(dir, 'home');
  const bin = join(dir, 'bin');
  const root = join(dir, 'shopware');
  mkdirSync(join(root, '.ai/cezar'), { recursive: true });
  mkdirSync(join(home, 'managers', managerId, 'goals', OPENAPI), { recursive: true });
  mkdirSync(join(home, 'managers', managerId, 'goals', REVIEW), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
echo "$@" >> "${join(dir, 'gh.log')}"
case " $* " in
  *" pr merge "*' 1 '*|*" pr merge 1 "*) echo 'GraphQL: Pull Request is not mergeable'; exit 1 ;;
  *" pr merge "*) echo '{"merged":true}'; exit 0 ;;
  *" pr view "*) echo '{"url":"https://github.com/shopware/shopware/pull/23687","state":"OPEN","mergeStateStatus":"CLEAN","reviewDecision":"","statusCheckRollup":[],"headRefOid":"${'a'.repeat(40)}"}'; exit 0 ;;
esac
echo '{}'; exit 0
`, { mode: 0o700 });
  for (const command of ['codex', 'claude', 'opencode', 'cursor-agent', 'gemini', 'npx']) {
    writeFileSync(join(bin, command), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  }
  Object.assign(process.env, {
    CEZ_HOME: home, CEZ_TELEMETRY: '0', CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_NO_BANNER: '1',
    CEZ_RELAY: '0', CEZ_MANAGERS: '1', CEZ_AUTOMATIONS: '0', CEZ_REMOTE: '0', CEZ_DRY_RUN: '0',
    GH_CONFIG_DIR: join(dir, 'empty-gh'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    PATH: `${bin}:${process.env.PATH ?? ''}`,
  });
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;

  execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: root, timeout: 5000 });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/shopware/shopware.git'], { cwd: root, timeout: 5000 });
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    projects: [{ id: 'shopware', root, name: 'shopware' }],
    ui: { view: 'new' },
  }));
  writeFileSync(join(home, 'managers.json'), JSON.stringify({ managers: [fixture.manager] }));
  writeFileSync(join(home, 'managers', managerId, 'goals.json'), JSON.stringify({ version: 1, goals: fixture.goals }));

  const mergeOk = mergePending('merge-ok', 90, 23687);
  const mergeDecline = mergePending('merge-decline', 93, 99);
  const mergeFail = mergePending('merge-fail', 91, 1);
  const mergeDone = { ...mergePending('merge-done', 92, 23632), status: 'done', mergeOutcome: 'already-merged', result: '#23632 was already merged' } as ManagerMessage;
  const openapiChat = [...fixture.openapiGoal, mergeOk, mergeDecline];
  const reviewChat = fixture.reviewGoal;
  const managerChat = [
    fixture.openapiGoal.find((row) => row.id.startsWith('9b3f8a1c'))!,
    mergeFail,
    mergeDone,
  ];
  const seedChats = () => {
    writeFileSync(join(home, 'managers', managerId, 'goals', OPENAPI, 'chat.ndjson'),
      openapiChat.map((row) => JSON.stringify(row)).join('\n') + '\n');
    writeFileSync(join(home, 'managers', managerId, 'goals', REVIEW, 'chat.ndjson'),
      reviewChat.map((row) => JSON.stringify(row)).join('\n') + '\n');
    writeFileSync(join(home, 'managers', managerId, 'chat.ndjson'),
      managerChat.map((row) => JSON.stringify(row)).join('\n') + '\n');
  };
  seedChats();

  const store = RunStore.open(join(root, '.ai/cezar'));
  const { asks, ...run } = fixture.run;
  const created = store.createRun({ ...run, steps: [] } as Parameters<RunStore['createRun']>[0]);
  store.updateRun(created.id, { ...run, status: 'waiting' } as Parameters<RunStore['updateRun']>[1]);
  for (const ask of asks as Parameters<RunStore['recordTaskAsk']>[1][]) store.recordTaskAsk(created.id, ask);
  store.flush();

  const heads: Record<number, string> = { 23632: 'dd3d755bef1fac35b470ffe7acf5f7a3d5312015', 23687: 'a8b153bf'.padEnd(40, '0'), 1: 'b'.repeat(40) };
  let nextReview = 1;
  const reviews = new Map<number, Record<string, unknown>>();
  const request = async (_host: string, method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) => {
    const pr = /^repos\/shopware\/shopware\/pulls\/(\d+)(\/.*)?$/.exec(path);
    if (!pr) throw new Error(`Unexpected forge ${method} ${path}`);
    const number = Number(pr[1]);
    const rest = pr[2] ?? '';
    const url = `https://github.com/shopware/shopware/pull/${number}`;
    if (method === 'GET' && rest === '') {
      return JSON.stringify({ html_url: url, state: number === 1 ? 'open' : 'open', head: { sha: heads[number] }, merged: false });
    }
    if (method === 'GET' && rest.startsWith('/files')) {
      return JSON.stringify(rest.endsWith('page=1') ? draftFiles().map((filename) => ({ filename, patch: CONTEXT_PATCH })) : []);
    }
    if (method === 'POST' && rest === '/reviews') {
      const id = nextReview++;
      reviews.set(id, body ?? {});
      return JSON.stringify({ id, html_url: `${url}#pullrequestreview-${id}` });
    }
    const pending = /^\/reviews\/(\d+)\/events$/.exec(rest);
    if (method === 'POST' && pending) {
      reviews.set(Number(pending[1]), { ...reviews.get(Number(pending[1])), event: body?.event });
      return JSON.stringify({ id: Number(pending[1]) });
    }
    const review = /^\/reviews\/(\d+)/.exec(rest);
    if (method === 'GET' && review) {
      const saved = reviews.get(Number(review[1])) ?? {};
      const event = saved.event;
      return JSON.stringify({
        id: Number(review[1]),
        state: event === 'APPROVE' ? 'APPROVED' : event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : 'COMMENTED',
        commit_id: saved.commit_id, body: saved.body ?? null, submitted_at: '2026-12-04T16:00:00.000Z',
        html_url: `${url}#pullrequestreview-${review[1]}`,
      });
    }
    throw new Error(`Unexpected forge ${method} ${path}`);
  };
  const app = createApp({
    repoRoot: root, bootProjectId: 'shopware', store, version: '0.0.0-walk',
    providerAuth: connectedProviderAuth(),
    manager: { isActive: () => false, sendMessage: () => true, startRun: () => { throw new Error('no agent'); } } as unknown as RunManager,
    reviewPublishTask: createReviewPublishTask(request),
  });
  const api = serve({ fetch: app.fetch, hostname: host, port: 0 });
  if (!api.listening) await once(api, 'listening');
  disposers.push(() => { if ('closeAllConnections' in api) api.closeAllConnections(); api.close(); });
  const backend = `http://${host}:${(api.address() as AddressInfo).port}`;

  const buildDir = join(dir, 'preview');
  await build({ logLevel: 'error', configFile: resolve('packages/web/vite.config.ts'), build: { outDir: buildDir, emptyOutDir: true } });
  const preview = await servePreview({ logLevel: 'error', configFile: resolve('packages/web/vite.config.ts'), build: { outDir: buildDir }, preview: { host, port: 0 } });
  disposers.push(() => { if ('closeAllConnections' in preview.httpServer) preview.httpServer.closeAllConnections(); preview.httpServer.close(); });
  const staticOrigin = `http://${host}:${(preview.httpServer.address() as AddressInfo).port}`;
  const proxy = serve({
    hostname: host, port: 0,
    fetch: async (req) => {
      const current = new URL(req.url);
      const path = `${current.pathname}${current.search}`;
      if (!current.pathname.startsWith('/api/')) {
        const response = await fetch(new URL(path, staticOrigin), { redirect: 'manual', signal: AbortSignal.timeout(12_000) });
        const headers = new Headers(response.headers);
        headers.delete('content-encoding'); headers.delete('content-length'); headers.delete('transfer-encoding');
        return new Response(response.body, { status: response.status, headers });
      }
      if (req.headers.get('accept')?.includes('text/event-stream') || /\/events$/.test(current.pathname) || current.pathname.endsWith('/ws')) {
        return new Response(null, { status: 503 });
      }
      const headers = new Headers(req.headers);
      const target = new URL(backend);
      headers.set('origin', backend);
      headers.set('host', target.host);
      return fetch(`${backend}${path}`, {
        method: req.method, headers,
        ...(req.body ? { body: req.body, duplex: 'half' } : {}),
      } as RequestInit);
    },
  });
  if (!proxy.listening) await once(proxy, 'listening');
  disposers.push(() => { if ('closeAllConnections' in proxy) proxy.closeAllConnections(); proxy.close(); });
  const front = `http://${host}:${(proxy.address() as AddressInfo).port}`;

  await fetch(`${backend}/api/v1/workspace/ui-state`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view: 'new' }),
  });

  const browser = await chromium.launch({
    headless: true,
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  disposers.push(() => browser.close());

  const showCard = async (page: Page, prefix: string) => {
    await page.locator('[data-slot="goal-reply"]').first().waitFor({ timeout: 20_000 });
    for (let i = 0; i < 10; i++) {
      const card = page.locator(`[data-slot="goal-reply"][data-decision^="${prefix}"]`).first();
      if (await card.count()) {
        await card.scrollIntoViewIfNeeded().catch(() => undefined);
        return;
      }
      const next = page.locator('[data-slot="question-next"]').first();
      if (!(await next.count()) || !(await next.isEnabled())) break;
      await next.click();
      await page.waitForTimeout(300);
    }
    await page.locator('[data-slot="goal-reply"]').first().scrollIntoViewIfNeeded().catch(() => undefined);
  };

  const assertUnclipped = async (page: Page, where: string, slot: string) => {
    const hits = await page.locator(`[data-slot="${slot}"]`).evaluateAll((els) => {
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      return els.flatMap((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > vh || r.left >= vw || r.right <= 0) return [];
        return [{ right: r.right, vw, scroll: el.scrollWidth - el.clientWidth, text: (el.textContent ?? '').trim().slice(0, 80) }];
      });
    }).catch(() => [] as Array<{ right: number; vw: number; scroll: number; text: string }>);
    for (const info of hits) {
      if (info.scroll > 4) {
        frictions.push(`${where}: ${slot} clips its contents (“${info.text}”, inner-scroll ${info.scroll}px)`);
      }
    }
  };

  const walk = async (size: { width: number; height: number }) => {
    seedChats();
    const tag = `${size.width}x${size.height}`;
    const context = await browser.newContext({ viewport: size, isMobile: size.width === 390, hasTouch: size.width === 390, serviceWorkers: 'block' });
    context.setDefaultTimeout(15_000);
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.route('**/*', (route) => new URL(route.request().url()).origin === front ? route.continue() : route.abort());
    await context.addInitScript(() => localStorage.setItem('cez-view', 'new'));
    const page = await context.newPage();

    await page.goto(`${front}/ws/${managerId}/goals/${OPENAPI}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await showCard(page, '9b3f8a1c');
    await page.locator('[data-slot="ask-publish-footer"]').first().scrollIntoViewIfNeeded().catch(() => undefined);
    await shot(page, `after-${tag}-openapi-card`, `${tag} OpenAPI stacked card (9b3f8a1c)`);
    await overflowOk(page, `${tag} OpenAPI`);
    await assertUnclipped(page, `${tag} OpenAPI`, 'ask-post-selected');
    await assertUnclipped(page, `${tag} OpenAPI`, 'ask-dont-post');
    await assertUnclipped(page, `${tag} OpenAPI`, 'goal-asked');
    await assertUnclipped(page, `${tag} OpenAPI`, 'goal-reply-question');

    const approve = page.getByRole('radio', { name: 'Approve' }).first();
    if (await approve.count()) {
      await approve.click();
      await shot(page, `after-${tag}-approve-radio`, `${tag} Approve selected`);
    }
    const requestChanges = page.getByRole('radio', { name: 'Request changes' }).first();
    if (await requestChanges.count()) {
      await requestChanges.click();
      await shot(page, `after-${tag}-request-changes`, `${tag} Request changes selected`);
    }
    const comment = page.getByRole('radio', { name: 'Comment' }).first();
    if (await comment.count()) await comment.click();
    const posts = page.getByRole('checkbox', { name: 'Post' });
    if (await posts.count() > 1) {
      await posts.last().click();
      await shot(page, `after-${tag}-subset`, `${tag} subset of drafts (one skipped)`);
    }
    const post = page.getByRole('button', { name: /Post selected|Comment with|Approve|Request changes/ }).first();
    if (await post.count()) {
      await post.click();
      await page.waitForTimeout(900);
      await shot(page, `after-${tag}-openapi-post`, `${tag} after Post selected (busy, receipt, or error with next step)`);
    }

    await showCard(page, 'merge-ok');
    await shot(page, `after-${tag}-merge-pending`, `${tag} merge proposal pending`);
    const mergeBtn = page.getByRole('button', { name: /^(Merge|Approve and merge)$/ }).first();
    if (await mergeBtn.count()) {
      await mergeBtn.click();
      await page.waitForTimeout(800);
      await shot(page, `after-${tag}-merge-ok`, `${tag} Merge (Merging… then receipt or error)`);
    }
    await showCard(page, 'merge-decline');
    const dont = page.getByRole('button', { name: 'Don’t merge' }).first();
    if (await dont.count()) {
      await dont.click();
      await page.waitForTimeout(500);
      await shot(page, `after-${tag}-dont-merge`, `${tag} Don’t merge`);
    }

    await page.goto(`${front}/ws/${managerId}/goals/${REVIEW}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForTimeout(600);
    await shot(page, `after-${tag}-23632-goal`, `${tag} Review PRs I’m marked as reviewer (replaced 23632 cards)`);
    await overflowOk(page, `${tag} 23632`);
    const replaced = page.locator('[data-slot="publish-replaced"]').first();
    if (await replaced.count()) {
      await shot(page, `after-${tag}-replaced`, `${tag} replaced-card link`);
    }

    await page.goto(`${front}/ws/${managerId}/chat`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForTimeout(800);
    await shot(page, `after-${tag}-workspace-chat`, `${tag} workspace chat (inline publish + merge)`);
    await overflowOk(page, `${tag} workspace chat`);
    await assertUnclipped(page, `${tag} workspace`, 'ask-publish-footer');

    const failMerge = page.getByRole('button', { name: /^(Merge|Approve and merge)$/ }).first();
    if (await failMerge.count()) {
      await failMerge.click();
      await page.waitForTimeout(800);
      await shot(page, `after-${tag}-merge-fail`, `${tag} failing merge (on-card error)`);
    }

    await page.goto(`${front}/manager/${managerId}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForTimeout(800);
    await shot(page, `after-${tag}-manager-chat`, `${tag} manager chat (already-merged + publish)`);
    const already = page.getByText(/Already merged|was already merged/).first();
    if (await already.count()) {
      await shot(page, `after-${tag}-already-merged`, `${tag} already-merged receipt`);
    }
    const discard = page.getByRole('button', { name: /Discard|Don’t post/ }).first();
    if (await discard.count()) {
      await shot(page, `after-${tag}-discard-ready`, `${tag} Discard / Don’t post visible`);
    }
    await overflowOk(page, `${tag} manager chat`);
    await context.close();
  };

  await walk({ width: 1440, height: 900 });
  await walk({ width: 390, height: 844 });

  const html = `<!doctype html><meta charset="utf-8"><title>Publish and merge walkthrough</title>
<style>
body{font:14px/1.45 system-ui;background:#111;color:#ddd;margin:24px;max-width:1100px}
img{max-width:100%;border:1px solid #333;margin:6px 0}
h2{margin-top:28px}.row{display:flex;gap:16px;flex-wrap:wrap}.row>div{flex:1;min-width:280px}
code{color:#9cf} li{margin:6px 0}
</style>
<h1>Publish and merge cards — human walkthrough</h1>
<p>Sandbox copy of stored goals “OpenAPI PR reviews” (card <code>9b3f8a1c</code>, PR 23687) and “Review PRs I’m marked as reviewer” (23632). Fake forge, never the 5273 preview. Viewports 1440×900 and 390×844.</p>
<h2>Before / after (overflow, item-bc2f94)</h2>
<div class="row">
  <div><p>Before 390×844 (248dbac1, still overflowing)</p><img src="shots/before-390x844-card.png" style="max-width:390px"></div>
  <div><p>After 390×844</p><img src="shots/after-390x844-openapi-card.png" style="max-width:390px"></div>
</div>
<div class="row">
  <div><p>Before 1440×900</p><img src="shots/before-1440x900-card.png"></div>
  <div><p>After 1440×900</p><img src="shots/after-1440x900-openapi-card.png"></div>
</div>
<h2>Every step</h2>
${captions.map(({ file, caption }) => `<p>${caption}</p><img src="shots/${file}" ${file.includes('390') ? 'style="max-width:390px"' : ''}>`).join('\n')}
<h2>Friction found in this pass</h2>
${frictions.length ? `<ul>${frictions.map((item) => `<li>${item}</li>`).join('')}</ul>` : '<p>No remaining overflow or dead-end in the screenshots above.</p>'}
`;
  writeFileSync(join(artifacts, 'walkthrough.html'), html);
  writeFileSync(join(artifacts, 'friction.md'), `# Friction list

## Fixes in this branch

1. **Publish card wider than the phone (item-bc2f94)** — wrap-anywhere + min-w-0 + overflow-x-hidden on the card chain; hunks scroll only inside themselves; actions stack full-width on a phone.
2. **Post selected / Don’t post clipped on 390** — max-md:w-full + whitespace-normal on every publish action; footer no longer overflow-x-hidden.
3. **Asked line and question titles clipped on a phone** — wrap-anywhere + min-w-0.
4. **Unframed sticky footer floated Post selected off the card** — sticky only when framed (task thread).
5. **Double-tap posted twice** — postingLock ref, not just React state.
6. **Merge said “Merge” while Don’t merge was in flight as “Merging…”** — busy label only when that action is the one in flight.
7. **Decline said “Decline” on some cards and “Don’t merge” on others** — Don’t merge everywhere.
8. **Merge disabled with no hint** — “Choose a merge method first.”
9. **Goal merge errors were toast-only** — on-card alert + Open on GitHub.
10. **A replaced live manager card still offered Post selected** — hide it and link the newer card, without a second /messages fetch.
11. **Missing merge method locked the card forever** — refuse before taking the in-flight lock.

${frictions.length ? `## Remaining\n\n${frictions.map((item) => `- ${item}`).join('\n')}\n` : '## Remaining\n\nNone from this walkthrough.\n'}
`);
  if (frictions.length) throw new Error(frictions.join('\n'));
  console.log(`Walkthrough wrote ${captions.length} shots to ${artifacts}`);
}

try {
  await main();
} finally {
  for (const dispose of disposers.reverse()) await dispose();
  rmSync(dir, { recursive: true, force: true });
}
