/**
 * Headless QA: the goal and workspace chats stay put when a message arrives while scrolled up.
 * Sandbox CEZ_HOME, synthetic chats, no agent.
 * Run: node --import tsx tests/chat-follow.browser.ts   (writes shots + chat-follow.html into CEZ_ARTIFACTS_DIR)
 */
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

const artifacts = process.env.CEZ_ARTIFACTS_DIR ?? join(homedir(), '.cezar', 'artifacts', 'chat-follow');
const shots = join(artifacts, 'shots');
const dir = mkdtempSync(join(tmpdir(), 'cez-cfol-'));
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
  const encoder = new TextEncoder();
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const push = (name: string, data: unknown) => {
    for (const sink of streams) sink.enqueue(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`));
  };
  disposers.push(() => { for (const sink of streams) { try { sink.close(); } catch { /* gone */ } } });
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
      // The cockpit's one SSE stream is ours: `push` sends a live manager-message as the engine would.
      if (current.pathname === '/api/v1/workspace/events') {
        let sink: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) { sink = controller; streams.add(controller); controller.enqueue(encoder.encode(': hi\n\n')); },
          cancel() { streams.delete(sink); },
        });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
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

  const userData = mkdtempSync(join(tmpdir(), 'cez-cfol-chrome-'));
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

  const transcriptOf = { goal: '[data-slot="goal-transcript"]', workspace: 'section[aria-label="Conversation with Delivery"]' } as const;
  const latestOf = { goal: '[data-slot="goal-chat-scroll-bottom"]', workspace: '[data-slot="wc-scroll-bottom"]' } as const;
  const fileOf = { goal: goalChat, workspace: join(home, 'managers', managerId, 'chat.ndjson') } as const;
  let seq = 100;
  // A reply arrives over the live stream, as the engine's would.
  const arrive = async (page: Page, kind: 'goal' | 'workspace', text: string) => {
    seq += 1;
    const message = { ...reply(seq, text), at: new Date().toISOString() } as ManagerMessage;
    appendFileSync(fileOf[kind], ndjson([message]));
    push('manager-message', { managerId, ...(kind === 'goal' ? { goalId: goal.id } : {}), message });
    await page.getByText(text).first().waitFor({ state: 'attached', timeout: 15_000 });
    await page.waitForTimeout(500);
  };

  async function walk(page: Page, tag: string, kind: 'goal' | 'workspace') {
    const transcript = page.locator(transcriptOf[kind]);
    await transcript.waitFor({ timeout: 20_000 });
    await page.waitForTimeout(900);
    await transcript.evaluate((node) => { node.scrollTop = node.scrollHeight / 2; });
    await page.waitForTimeout(400);
    const before = await transcript.evaluate((node) => node.scrollTop);
    await arrive(page, kind, `A new reply ${tag} ${kind} while you read`);
    const after = await transcript.evaluate((node) => node.scrollTop);
    if (Math.abs(after - before) > 1) findings.push(`${tag} ${kind}: scrolled up, an arrival moved the chat (${before} → ${after})`);
    const latest = page.locator(`${latestOf[kind]} >> visible=true`);
    const fresh = (await latest.count()) ? await latest.getAttribute('data-fresh') : null;
    if (fresh !== '1') findings.push(`${tag} ${kind}: navigator does not show the new message (data-fresh=${fresh})`);
    await shot(page, `${kind}-${tag}-1-arrived-away`);
    await arrive(page, kind, `Another reply ${tag} ${kind}`);
    if ((await latest.getAttribute('data-fresh').catch(() => null)) !== '2') findings.push(`${tag} ${kind}: second arrival not counted`);
    await shot(page, `${kind}-${tag}-2-two-new`);
    await latest.click();
    await page.waitForTimeout(500);
    const left = await transcript.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
    if (left > 80) findings.push(`${tag} ${kind}: Latest left ${left}px below`);
    await arrive(page, kind, `A reply at the bottom ${tag} ${kind}`);
    const tail = await transcript.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
    if (tail > 80) findings.push(`${tag} ${kind}: at the bottom, an arrival was not followed (${tail}px below)`);
    if (await page.locator('[data-slot="my-messages"]').count()) findings.push(`${tag} ${kind}: navigator shows at the bottom`);
    await shot(page, `${kind}-${tag}-3-followed`);
  }

  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const tag = `${size.width}x${size.height}`;
    seedGoal(false);
    writeFileSync(fileOf.workspace, ndjson(chat('Workspace')));
    for (const kind of ['goal', 'workspace'] as const) {
      const page = await browser.newPage();
      await page.setViewportSize(size);
      await page.addInitScript(() => localStorage.setItem('cez-view', 'new'));
      await page.goto(`${front}/ws/${managerId}/${kind === 'goal' ? `goals/${goal.id}` : 'chat'}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await walk(page, tag, kind);
      await page.close();
    }
  }

  const steps = ['1-arrived-away', '2-two-new', '3-followed'];
  const sections = ['1440x900', '390x844'].map((tag) => `<h2>${tag}</h2>` + (['goal', 'workspace'] as const).map((kind) => `<h3>${kind}</h3><div class="row">${steps
    .filter((step) => existsSync(join(shots, `${kind}-${tag}-${step}.png`)))
    .map((step) => `<div><p>${step}</p><img src="shots/${kind}-${tag}-${step}.png" ${tag === '390x844' ? 'style="max-width:300px"' : ''}></div>`).join('')}</div>`).join('')).join('\n');
  writeFileSync(join(artifacts, 'chat-follow.html'), `<!doctype html><meta charset="utf-8"><title>Chats stay put when scrolled up</title>
<style>body{font:14px/1.45 system-ui;background:#111;color:#ddd;margin:24px}img{max-width:100%;border:1px solid #333}.row{display:flex;gap:12px;flex-wrap:wrap;margin:12px 0}.row>div{flex:1;min-width:280px;max-width:480px}</style>
<h1>Chats stay put when scrolled up</h1>
<p>Sandbox workspace "Delivery", goal "Ship the parser", long chats. 1: scrolled halfway, a reply arrives: the chat stays, Latest says New message. 2: a second one: "2 new messages". 3: after Latest, a reply arrives at the bottom and is followed.</p>
${sections}
<h2>Findings</h2>${findings.length ? `<ul>${findings.map((finding) => `<li>${finding}</li>`).join('')}</ul>` : '<p>None.</p>'}`);
  console.log(findings.length ? `FINDINGS:\n${findings.join('\n')}` : 'QA ok');
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  for (const dispose of disposers.reverse()) await Promise.resolve(dispose()).catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});
