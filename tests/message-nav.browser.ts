/**
 * Headless QA of the "your messages" navigator in the goal and workspace chats (item-131d7d).
 * Sandbox CEZ_HOME, synthetic chats, no agent.
 * Run: node --import tsx tests/message-nav.browser.ts   (writes shots + message-nav.html into CEZ_ARTIFACTS_DIR)
 */
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

const artifacts = process.env.CEZ_ARTIFACTS_DIR ?? join(homedir(), '.cezar', 'artifacts', 'message-nav');
const shots = join(artifacts, 'shots');
const dir = mkdtempSync(join(tmpdir(), 'cez-mnav-'));
const host = '127.0.0.1';
const managerId = 'qa-delivery';
const disposers: Array<() => void | Promise<void>> = [];
const at = (minute: number) => `2026-12-04T15:${String(minute).padStart(2, '0')}:00.000Z`;


const user = (seq: number, text: string): ManagerMessage => ({ id: `u${seq}`, seq, at: at(seq), kind: 'user', text } as ManagerMessage);
const reply = (seq: number, text: string): ManagerMessage => ({ id: `a${seq}`, seq, at: at(seq), kind: 'assistant', turn: 'chat', text, streaming: false, commands: [] } as ManagerMessage);
const LONG = 'I looked at it. '.repeat(18) + '\n\n- changed `parser.ts`\n- added three tests\n- the PR is ready for a look.';
const ask = (seq: number, question: string, answer?: string): ManagerMessage => ({
  id: `q${seq}`, seq, at: at(seq), kind: 'assistant', turn: 'chat', streaming: false, commands: [], text: 'One thing first.',
  ask: { questions: [{ header: 'Choice', question, options: [{ label: 'Tabs' }, { label: 'Spaces' }] }] },
  ...(answer ? { askAnswer: answer } : {}),
} as ManagerMessage);

function chat(prefix: string): ManagerMessage[] {
  const rows: ManagerMessage[] = [];
  let seq = 1;
  for (let i = 1; i <= 8; i += 1) {
    rows.push(user(seq++, `${prefix} request ${i}: fix the parser case number ${i}, then tell me what changed.`));
    rows.push(reply(seq++, LONG));
    if (i === 4) {
      rows.push(ask(seq++, 'Tabs or spaces for the default indentation?', 'Tabs'));
      rows.push(user(seq++, 'Tabs'));
    }
  }
  return rows;
}

async function main() {
  mkdirSync(shots, { recursive: true });
  const home = join(dir, 'home');
  const root = join(dir, 'demo');
  mkdirSync(join(root, '.ai/cezar'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, timeout: 5000 });
  Object.assign(process.env, {
    CEZ_HOME: home, CEZ_DRY_RUN: '1', CEZ_TELEMETRY: '0', CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_NO_BANNER: '1', CEZ_RELAY: '0',
    CEZ_MANAGERS: '1', CEZ_AUTOMATIONS: '0', CEZ_REMOTE: '0', CEZ_TASK_PROCESS_REAP: '0', CEZ_WORKTREE_DEPS: '0',
    GH_CONFIG_DIR: join(dir, 'empty-gh'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'demo', root, name: 'demo' }], ui: { view: 'new' } }));
  writeFileSync(join(home, 'managers.json'), JSON.stringify({ managers: [{
    id: managerId, name: 'Delivery', instructions: '', avatar: 2, projects: ['demo'], cronMinutes: 0, createdAt: at(0), updatedAt: at(0), jobs: [],
  }] }));
  const store = RunStore.open(join(root, '.ai/cezar'));
  store.flush();

  const { GoalsStore } = await import('../packages/cezar/src/managers/goals-store.ts');
  const { createApp } = await import('../packages/cezar/src/server/server.ts');
  const goals = new GoalsStore(() => {});
  const goal = goals.create(managerId, { title: 'Ship the parser' }, at(1));
  const ndjson = (rows: ManagerMessage[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  mkdirSync(join(home, 'managers', managerId, 'goals', goal.id), { recursive: true });
  const goalChat = join(home, 'managers', managerId, 'goals', goal.id, 'chat.ndjson');
  const seedGoal = (open: boolean) => writeFileSync(goalChat, ndjson([...chat('Goal'), ...(open ? [ask(40, 'Ship the parser fix today, or wait for the benchmark?')] : [])]));
  writeFileSync(join(home, 'managers', managerId, 'chat.ndjson'), ndjson(chat('Workspace')));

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

  const userData = mkdtempSync(join(tmpdir(), 'cez-mnav-chrome-'));
  const browser = await chromium.launchPersistentContext(userData, {
    headless: true,
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--use-mock-keychain', '--password-store=basic'],
  });
  disposers.push(() => browser.close());
  const findings: string[] = [];
  const shot = async (page: Page, name: string) => page.screenshot({ path: join(shots, `${name}.png`), fullPage: false });
  const box = async (page: Page, selector: string) => {
    const node = page.locator(`${selector} >> visible=true`).first();
    return (await node.count()) ? node.boundingBox() : null;
  };
  const overlaps = (a: { x: number; y: number; width: number; height: number } | null, b: { x: number; y: number; width: number; height: number } | null) =>
    Boolean(a && b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height);
  const nav = '[data-slot="my-messages"]';

  async function walk(page: Page, tag: string, transcript: string, composer: string, name: string) {
    await page.locator(transcript).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(900);
    if (await page.locator(nav).count()) findings.push(`${tag} ${name}: navigator shows at the bottom`);
    await shot(page, `${name}-${tag}-1-bottom`);
    await page.locator(transcript).evaluate((node) => { node.scrollTop = node.scrollHeight / 2; });
    await page.waitForTimeout(400);
    if (!(await page.locator(nav).count())) { findings.push(`${tag} ${name}: no navigator off the bottom`); return; }
    const pill = await box(page, nav);
    for (const other of [composer, '[data-slot="goal-reply"]', '[data-slot="new-view-tab-bar"]']) {
      if (overlaps(pill, await box(page, other))) findings.push(`${tag} ${name}: navigator overlaps ${other}`);
    }
    if (await page.locator('[data-slot="manager-scroll-bottom"], [data-slot="goal-chat-scroll-bottom"] >> visible=true').count() > 1) findings.push(`${tag} ${name}: two scroll-to-bottom controls`);
    await shot(page, `${name}-${tag}-2-away`);
    const before = await page.locator(transcript).evaluate((node) => node.scrollTop);
    await page.getByRole('button', { name: 'Previous message of yours' }).click();
    await page.waitForTimeout(400);
    const after = await page.locator(transcript).evaluate((node) => node.scrollTop);
    if (!(after < before)) findings.push(`${tag} ${name}: ▲ did not move up (${before} → ${after})`);
    await shot(page, `${name}-${tag}-3-prev`);
    await page.getByRole('button', { name: 'Your messages' }).last().click();
    await page.waitForTimeout(500);
    const options = page.getByRole('option');
    const count = await options.count();
    if (count < 5) findings.push(`${tag} ${name}: list has ${count} entries`);
    await shot(page, `${name}-${tag}-4-list`);
    await options.first().click();
    await page.waitForTimeout(600);
    const top = await page.locator(transcript).evaluate((node) => node.scrollTop);
    if (top > 400) findings.push(`${tag} ${name}: list jump to the first message left scrollTop ${top}`);
    await shot(page, `${name}-${tag}-5-jumped`);
    await page.locator('[data-slot="my-messages-latest"], [data-slot$="scroll-bottom"]').first().click();
    await page.waitForTimeout(500);
    const left = await page.locator(transcript).evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
    if (left > 80) findings.push(`${tag} ${name}: Latest left ${left}px below`);
    if (await page.locator(nav).count()) findings.push(`${tag} ${name}: navigator still shows after Latest`);
    await shot(page, `${name}-${tag}-6-latest`);
  }

  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const tag = `${size.width}x${size.height}`;
    const phone = size.width < 500;
    for (const open of [false, true]) {
      seedGoal(open);
      const page = await browser.newPage();
      await page.setViewportSize(size);
      await page.addInitScript(() => localStorage.setItem('cez-view', 'new'));
      await page.goto(`${front}/ws/${managerId}/goals/${goal.id}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      if (open && phone) {
        await page.locator('[data-slot="goal-reply"]').waitFor({ timeout: 20_000 });
        const fold = page.locator('[data-slot="goal-reply-fold"]');
        if (await fold.count()) await fold.click();
        await page.waitForTimeout(300);
        if (!(await page.locator('[data-slot="goal-reply-unfold"]').count())) findings.push(`${tag}: question did not fold`);
      }
      await walk(page, tag, '[data-slot="goal-transcript"]', '[data-slot="goal-composer"]', open ? (phone ? 'goal-folded' : 'goal-question') : 'goal');
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (wide > 1) findings.push(`${tag}: page scrolls sideways by ${wide}px`);
      await page.close();
    }
    const page = await browser.newPage();
    await page.setViewportSize(size);
    await page.addInitScript(() => localStorage.setItem('cez-view', 'new'));
    await page.goto(`${front}/ws/${managerId}/chat`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await walk(page, tag, 'section[aria-label="Conversation with Delivery"]', '[data-slot="wc-reply"]', 'workspace');
    await page.close();
  }

  const names = ['goal', 'goal-question', 'goal-folded', 'workspace'];
  const steps = ['1-bottom', '2-away', '3-prev', '4-list', '5-jumped', '6-latest'];
  const sections = ['1440x900', '390x844'].map((tag) => {
    const phone = tag === '390x844';
    return `<h2>${tag}</h2>` + names.filter((name) => existsSync(join(shots, `${name}-${tag}-1-bottom.png`))).map((name) => `<h3>${name}</h3><div class="row">${steps
      .filter((step) => existsSync(join(shots, `${name}-${tag}-${step}.png`)))
      .map((step) => `<div><p>${step}</p><img src="shots/${name}-${tag}-${step}.png" ${phone ? 'style="max-width:300px"' : ''}></div>`).join('')}</div>`).join('');
  }).join('\n');
  writeFileSync(join(artifacts, 'message-nav.html'), `<!doctype html><meta charset="utf-8"><title>Message navigator in goal and workspace chats</title>
<style>body{font:14px/1.45 system-ui;background:#111;color:#ddd;margin:24px}img{max-width:100%;border:1px solid #333}.row{display:flex;gap:12px;flex-wrap:wrap;margin:12px 0}.row>div{flex:1;min-width:280px;max-width:480px}</style>
<h1>Message navigator in goal and workspace chats (item-131d7d)</h1>
<p>Sandbox workspace "Delivery", goal "Ship the parser": a long chat with your messages, replies and an answered question. Steps: at the bottom (no navigator), scrolled halfway, ▲, the list, a jump from the list, Latest. "goal-question" adds an open question in the reply line; "goal-folded" is the phone with that question folded.</p>
${sections}
<h2>Findings</h2>${findings.length ? `<ul>${findings.map((finding) => `<li>${finding}</li>`).join('')}</ul>` : '<p>None.</p>'}`);
  console.log(findings.length ? `FINDINGS:\n${findings.join('\n')}` : 'QA ok');
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  for (const dispose of disposers.reverse()) await Promise.resolve(dispose()).catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});
