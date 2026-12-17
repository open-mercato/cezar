/**
 * Headless before/after of goal task updates (item-f3b833): the card in the main chat versus
 * chips in the goal chat with a pointer in the main chat. Sandbox CEZ_HOME, fake runs, no agent.
 * Run: node --import tsx tests/goal-task-chips.browser.ts   (writes shots + report.html into CEZ_ARTIFACTS_DIR)
 */
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { chromium, type Page } from 'playwright-core';
import { build, preview as servePreview } from 'vite';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { RunStore } from '../packages/cezar/src/runs/store.ts';
import type { RunManager } from '../packages/cezar/src/workflows/run.ts';
import { connectedProviderAuth } from '../packages/cezar/src/server/provider-auth.testkit.ts';

const artifacts = process.env.CEZ_ARTIFACTS_DIR ?? join(homedir(), '.cezar', 'artifacts', 'goal-task-chips');
const shots = join(artifacts, 'shots');
const dir = mkdtempSync(join(tmpdir(), 'cez-chips-'));
const host = '127.0.0.1';
const managerId = 'qa-delivery';
const disposers: Array<() => void | Promise<void>> = [];
const at = (minute: number) => `2026-12-04T15:${String(minute).padStart(2, '0')}:00.000Z`;

const RUNS = [
  { id: 'qa-run-parser-0001', title: 'Fix the parser on nested blocks', status: 'review' as const, line: 'Finished, ready for review.' },
  { id: 'qa-run-lexer-00002', title: 'Lexer: handle tabs in indentation', status: 'waiting' as const, line: 'Waiting for you: tabs or spaces for the default?' },
  { id: 'qa-run-docs-000003', title: 'Document the grammar changes', status: 'done' as const, line: 'Finished.' },
  { id: 'qa-run-bench-00004', title: 'Benchmark the parser', status: 'failed' as const, line: 'Failed: the benchmark fixture is missing.' },
];
const FINAL = 'Summary of the work, as the task wrote it:\n\n- changed `parser.ts`\n- added three tests\n- the PR is ready.';

const card = (run: (typeof RUNS)[number], seq: number, goal?: { id: string; title: string }): ManagerMessage => {
  const state = run.status === 'review' ? 'review' : run.status === 'waiting' ? 'needs-you' : run.status === 'done' ? 'done' : 'failed';
  const important = state === 'needs-you' || state === 'failed';
  return {
    id: `task-report:${run.id}`, seq, at: at(seq), kind: 'assistant', turn: 'watch', streaming: false, commands: [],
    text: goal ? `"${run.title}" ${state === 'needs-you' ? 'needs you' : state}: the update is in the goal chat "${goal.title}".` : `[[task:demo/${run.id}]]\n\n**${run.line}**\n\n${FINAL}`,
    ...(important ? { important: true, headline: `${run.title}: ${run.line.split(':')[0]!.toLowerCase()}` } : {}),
    taskReport: { projectId: 'demo', runId: run.id, state, title: run.title, ...(goal ? { goal } : {}) },
  } as ManagerMessage;
};
const user = (seq: number, text: string): ManagerMessage => ({ id: `u${seq}`, seq, at: at(seq), kind: 'user', text } as ManagerMessage);
const reply = (seq: number, text: string): ManagerMessage => ({ id: `a${seq}`, seq, at: at(seq), kind: 'assistant', turn: 'chat', text, streaming: false, commands: [] } as ManagerMessage);

async function main() {
  mkdirSync(shots, { recursive: true });
  const home = join(dir, 'home');
  const root = join(dir, 'demo');
  mkdirSync(join(root, '.ai/cezar'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, timeout: 5000 });
  Object.assign(process.env, {
    CEZ_HOME: home, CEZ_TELEMETRY: '0', CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_NO_BANNER: '1', CEZ_RELAY: '0',
    CEZ_MANAGERS: '1', CEZ_AUTOMATIONS: '0', CEZ_REMOTE: '0', CEZ_TASK_PROCESS_REAP: '0', CEZ_WORKTREE_DEPS: '0',
    GH_CONFIG_DIR: join(dir, 'empty-gh'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'demo', root, name: 'demo' }], ui: { view: 'new' } }));
  writeFileSync(join(home, 'managers.json'), JSON.stringify({ managers: [{
    id: managerId, name: 'Delivery', instructions: '', avatar: 2, projects: ['demo'], cronMinutes: 0, createdAt: at(0), updatedAt: at(0), jobs: [],
  }] }));

  const store = RunStore.open(join(root, '.ai/cezar'));
  for (const run of RUNS) {
    store.createRun({ id: run.id, title: run.title, workflow: 'quick-task', task: run.title, steps: [], worktree: false });
    store.updateRun(run.id, { status: run.status, finishedAt: at(10), ...(run.status === 'waiting' ? { waitingSince: at(10) } : {}) } as Parameters<RunStore['updateRun']>[1]);
  }
  store.flush();

  // Imported after CEZ_HOME is set: both resolve it at call time, but keep it obvious.
  const { GoalsStore } = await import('../packages/cezar/src/managers/goals-store.ts');
  const { createApp } = await import('../packages/cezar/src/server/server.ts');
  const goals = new GoalsStore(() => {});
  const goal = goals.create(managerId, { title: 'Ship the parser' }, at(1));
  for (const run of RUNS) goals.linkTask(managerId, goal.id, { projectId: 'demo', runId: run.id }, at(2));
  goals.addChecklistItem(managerId, goal.id, { title: 'Tabs in indentation', task: { projectId: 'demo', runId: RUNS[1]!.id } }, at(2));
  const ref = { id: goal.id, title: goal.title };
  const chatFile = join(home, 'managers', managerId, 'chat.ndjson');
  const goalChat = join(home, 'managers', managerId, 'goals', goal.id, 'chat.ndjson');
  const ndjson = (rows: ManagerMessage[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  mkdirSync(join(home, 'managers', managerId, 'goals', goal.id), { recursive: true });
  const seed = (mode: 'before' | 'after') => {
    const goalRows = [user(3, 'Fix the parser on nested blocks, the lexer tabs, and document it.'), reply(4, 'Started four tasks for this goal.')];
    if (mode === 'before') {
      writeFileSync(goalChat, ndjson(goalRows));
      writeFileSync(chatFile, ndjson([user(1, 'What is going on?'), reply(2, 'Four tasks run under "Ship the parser".'), ...RUNS.map((run, index) => card(run, 5 + index))]));
    } else {
      writeFileSync(goalChat, ndjson([...goalRows, ...RUNS.map((run, index) => card(run, 5 + index)), user(9, 'Tabs, please.')]));
      writeFileSync(chatFile, ndjson([user(1, 'What is going on?'), reply(2, 'Four tasks run under "Ship the parser".'),
        ...RUNS.filter((run) => run.status === 'waiting' || run.status === 'failed').map((run, index) => card(run, 5 + index, ref))]));
    }
  };

  const app = createApp({
    repoRoot: root, bootProjectId: 'demo', store, version: '0.0.0-qa', providerAuth: connectedProviderAuth(),
    manager: { isActive: () => false, sendMessage: () => true, startRun: () => { throw new Error('no agent'); } } as unknown as RunManager,
  });
  const api = serve({ fetch: app.fetch, hostname: host, port: 0 });
  if (!api.listening) await once(api, 'listening');
  disposers.push(() => { if ('closeAllConnections' in api) api.closeAllConnections(); api.close(); });
  const backend = `http://${host}:${(api.address() as AddressInfo).port}`;

  const buildDir = join(dir, 'preview');
  await build({ logLevel: 'error', configFile: resolve('packages/web/vite.config.ts'), build: { outDir: buildDir, emptyOutDir: true } });
  const preview = await servePreview({ logLevel: 'error', configFile: resolve('packages/web/vite.config.ts'), build: { outDir: buildDir }, preview: { host, port: 0, open: false } });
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
      if (req.headers.get('accept')?.includes('text/event-stream') || /\/events$/.test(current.pathname) || current.pathname.endsWith('/ws')) return new Response(null, { status: 503 });
      const headers = new Headers(req.headers);
      headers.set('origin', backend);
      headers.set('host', new URL(backend).host);
      return fetch(`${backend}${path}`, { method: req.method, headers, ...(req.body ? { body: req.body, duplex: 'half' } : {}) } as RequestInit);
    },
  });
  if (!proxy.listening) await once(proxy, 'listening');
  disposers.push(() => { if ('closeAllConnections' in proxy) proxy.closeAllConnections(); proxy.close(); });
  const front = `http://${host}:${(proxy.address() as AddressInfo).port}`;

  const userData = mkdtempSync(join(tmpdir(), 'cez-chips-chrome-'));
  const browser = await chromium.launchPersistentContext(userData, {
    headless: true,
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--use-mock-keychain', '--password-store=basic'],
  });
  disposers.push(() => browser.close());
  const findings: string[] = [];

  const shot = async (page: Page, name: string) => page.screenshot({ path: join(shots, `${name}.png`), fullPage: false });
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const tag = `${size.width}x${size.height}`;
    for (const mode of ['before', 'after'] as const) {
      seed(mode);
      const page = await browser.newPage();
      await page.setViewportSize(size);
      await page.addInitScript(() => localStorage.setItem('cez-view', 'new'));
      await page.goto(`${front}/ws/${managerId}/goals/${goal.id}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.locator('[data-slot="goal-transcript"]').waitFor({ timeout: 20_000 });
      await page.waitForTimeout(900);
      await shot(page, `${mode}-${tag}-goal-chat`);
      if (mode === 'after') {
        const chips = await page.locator('[data-slot="chat-task-update"]').count();
        if (chips < 1) findings.push(`${tag}: no task chip in the goal chat`);
        const more = page.locator('[data-slot="chat-task-updates-more"]');
        if (await more.count()) {
          await more.click();
          await page.waitForTimeout(200);
          await shot(page, `${mode}-${tag}-goal-chat-expanded`);
        }
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (wide > 1) findings.push(`${tag}: page scrolls sideways by ${wide}px`);
        const first = page.locator('[data-slot="chat-task-update"]').first();
        const href = await first.getAttribute('href');
        await first.click();
        await page.waitForTimeout(900);
        if (!page.url().includes('/tasks/demo/')) findings.push(`${tag}: chip click went to ${page.url()}, expected ${href}`);
        await shot(page, `${mode}-${tag}-chip-opens-task`);
      }
      await page.goto(`${front}/ws/${managerId}/chat`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForTimeout(1200);
      await page.evaluate(() => document.querySelectorAll('[data-slot="workspace-transcript"], main section').forEach((node) => { node.scrollTop = node.scrollHeight; }));
      await shot(page, `${mode}-${tag}-main-chat`);
      if (mode === 'after' && await page.locator('[data-slot="manager-task-report"]').count()) findings.push(`${tag}: full task card still in the main chat`);
      await page.close();
    }
  }

  const img = (name: string, phone: boolean) => `<img src="shots/${name}.png" ${phone ? 'style="max-width:390px"' : ''}>`;
  const sections = ['1440x900', '390x844'].map((tag) => {
    const phone = tag === '390x844';
    return `<h2>${tag}</h2>
<div class="row"><div><p>Before: goal chat (silent)</p>${img(`before-${tag}-goal-chat`, phone)}</div><div><p>After: goal chat, task chips (+N)</p>${img(`after-${tag}-goal-chat`, phone)}</div></div>
<div class="row"><div><p>After: chips expanded</p>${img(`after-${tag}-goal-chat-expanded`, phone)}</div><div><p>After: a chip opens its task</p>${img(`after-${tag}-chip-opens-task`, phone)}</div></div>
<div class="row"><div><p>Before: main chat, full cards</p>${img(`before-${tag}-main-chat`, phone)}</div><div><p>After: main chat, pointer only for tasks that need you</p>${img(`after-${tag}-main-chat`, phone)}</div></div>`;
  }).join('\n');
  writeFileSync(join(artifacts, 'goal-task-chips.html'), `<!doctype html><meta charset="utf-8"><title>Goal task updates in the goal chat</title>
<style>body{font:14px/1.45 system-ui;background:#111;color:#ddd;margin:24px;max-width:1300px}img{max-width:100%;border:1px solid #333}.row{display:flex;gap:16px;flex-wrap:wrap;margin:12px 0}.row>div{flex:1;min-width:300px}</style>
<h1>Goal task updates in the goal chat (item-f3b833)</h1>
<p>Sandbox workspace "Delivery", goal "Ship the parser", four fake tasks (review, waiting with a linked TODO, done, failed). "Before" seeds the old placement (cards in the main chat); both render with this branch's build.</p>
${sections}
<h2>Findings</h2>${findings.length ? `<ul>${findings.map((finding) => `<li>${finding}</li>`).join('')}</ul>` : '<p>None.</p>'}`);
  console.log(findings.length ? `FINDINGS:\n${findings.join('\n')}` : 'QA ok');
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  for (const dispose of disposers.reverse()) await Promise.resolve(dispose()).catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});
