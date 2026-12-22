/** Run with node --import tsx tests/review-publish-no-dialog.browser.ts. No real forge or agent calls. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { chromium } from 'playwright-core';
import { build, createServer as createViteServer } from 'vite';
import { MANAGER_TURN_TOKEN_HEADER, REVIEW_FORGE_UNREACHABLE, REVIEW_PREVIEW_ONLY, type ManagerMessage } from '@open-mercato/cezar-contract';
import { GoalsStore } from '../packages/cezar/src/managers/goals-store.ts';
import { ManagerStore } from '../packages/cezar/src/managers/store.ts';
import { runInRelayScope } from '../packages/cezar/src/relay/scope.ts';
import { RunStore } from '../packages/cezar/src/runs/store.ts';
import { createApp } from '../packages/cezar/src/server/server.ts';
import type { RunManager } from '../packages/cezar/src/workflows/run.ts';

const headSha = 'a'.repeat(40);
const projectId = 'fixture-project';
const forgeRepo = 'fixture-owner/review-fixture';
const prUrl = (pr: number) => `https://github.com/${forgeRepo}/pull/${pr}`;
const reviewUrl = (pr: number) => `${prUrl(pr)}#pullrequestreview-88`;
const desktopSecret = randomBytes(32).toString('hex');
const ingressSecret = randomBytes(32).toString('hex');
const devReviewSecret = randomBytes(32).toString('hex');
const fixtureCookie = randomBytes(16).toString('hex');
const githubTabPr = 91;
const actionPr = 92;
const scenarios = [
  { managerId: 'goal-local-browser', goal: true, width: 1440, height: 900, authority: 'local', empty: true, unpinned: true },
  { managerId: 'manager-local-browser', goal: false, width: 390, height: 844, authority: 'local', empty: true, unpinned: true },
  { managerId: 'goal-local-preview', goal: true, width: 1440, height: 900, authority: 'preview', empty: true },
  { managerId: 'manager-local-preview', goal: false, width: 390, height: 844, authority: 'preview', empty: true },
  { managerId: 'goal-local-comment', goal: true, width: 1440, height: 900, authority: 'preview', empty: false, six: true, linked: true },
  { managerId: 'manager-local-request', goal: false, width: 390, height: 844, authority: 'preview', empty: false, six: true },
  { managerId: 'goal-local-denied', goal: true, width: 1440, height: 900, authority: 'preview', empty: true, denied: true },
  { managerId: 'goal-desktop', goal: true, width: 1440, height: 900, authority: 'desktop', empty: true, linked: true },
  { managerId: 'manager-desktop', goal: false, width: 1440, height: 900, authority: 'desktop', empty: true },
  { managerId: 'goal-hosted', goal: true, width: 1440, height: 900, authority: 'hosted', empty: false, reviewer: true },
  { managerId: 'manager-hosted-phone', goal: false, width: 390, height: 844, authority: 'hosted', empty: false },
  { managerId: 'goal-relay-phone', goal: true, width: 390, height: 844, authority: 'relay', empty: true },
  { managerId: 'manager-relay-phone', goal: false, width: 390, height: 844, authority: 'relay', empty: true },
  { managerId: 'goal-wrong-project', goal: true, width: 390, height: 844, authority: 'relay', empty: true, wrongProject: true },
  { managerId: 'goal-unverified', goal: true, width: 1440, height: 900, authority: 'none', empty: true },
  { managerId: 'manager-unverified-phone', goal: false, width: 390, height: 844, authority: 'none', empty: true },
  { managerId: 'goal-trial-default', goal: true, width: 1440, height: 900, authority: 'trial-default', empty: true },
  { managerId: 'goal-relay-queued', goal: true, width: 390, height: 844, authority: 'relay-queued', empty: true },
].map((sample, index) => ({ ...sample, pr: index + 41 }));

const sixComments = Array.from({ length: 6 }, (_, index) => ({
  id: `note-${index + 1}`, file: 'sample.ts', line: index + 10, side: 'RIGHT' as const, body: `Synthetic note ${index + 1}.`,
}));

const draft = (sample: typeof scenarios[number]): Extract<ManagerMessage, { kind: 'assistant' }> => ({
  id: 'publish', seq: 1, at: '2026-12-03T10:00:00Z', kind: 'assistant', streaming: false,
  commands: [], turn: 'chat', text: '',
  ask: {
    questions: [{ header: 'Publish', question: `Post the review on PR ${sample.pr}?`, options: [{ label: 'Post' }, { label: 'Discard' }] }],
    about: [{ pr: sample.pr }, ...(sample.linked ? [{ task: `${projectId}/review-${sample.pr}` }] : [])],
    preview: {
      kind: 'review', prUrl: prUrl(sample.pr), body: 'Exact synthetic summary.',
      ...(sample.unpinned ? {} : { reviewHeadSha: headSha }),
      ...(sample.linked ? { report: `${projectId}/review-${sample.pr}` } : {}),
      recommendation: { state: 'request-changes', reason: 'Two synthetic findings.' },
      items: sample.six ? sixComments : [
        { id: 'keep', file: 'sample.ts', line: 9, side: 'LEFT', body: 'Exact synthetic finding.' },
        { id: 'skip', file: 'sample.ts', line: 15, side: 'RIGHT', body: 'Unselected synthetic finding.' },
      ],
    },
  },
});

const entry = `
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { useGoalMessages } from '@/api/goals'
import { managerChat, useManagerMessages } from '@/api/managers'
import { resumeQueuedForgeActions } from '@/api/queued-forge-actions'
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
const client = new QueryClient()
resumeQueuedForgeActions(() => { void client.invalidateQueries() })
createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}>
  <BrowserRouter><Fixture /></BrowserRouter>
</QueryClientProvider>)
`;

const scratch = mkdtempSync(join(tmpdir(), 'cez-review-current-session-'));
const disposers: Array<() => void | Promise<void>> = [];
async function listen(app: Hono) {
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  disposers.push(() => { server.close(); if ('closeAllConnections' in server) server.closeAllConnections(); });
  if (!server.listening) await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

try {
  const home = join(scratch, 'cezar-home');
  const root = join(scratch, 'fixture-repo');
  const buildDir = join(scratch, 'web');
  const tools = join(scratch, 'bin');
  mkdirSync(root);
  mkdirSync(tools);
  // The actual publication adapter runs this stub in place of gh. Every other
  // invocation fails locally, including unrelated GitHub reads from the SPA.
  writeFileSync(join(tools, 'gh'), `#!/usr/bin/env node
const args = process.argv.slice(2)
const repo = ${JSON.stringify(forgeRepo)}
const head = ${JSON.stringify(headSha)}
const mergeNumbers = ${JSON.stringify([githubTabPr, actionPr])}
const forge = process.env.REVIEW_QA_FORGE_ORIGIN
if (args[0] === 'pr') {
  const [, operation, subject] = args
  const pr = mergeNumbers.find((number) => subject === String(number) || subject === 'https://github.com/' + repo + '/pull/' + number)
  if (!pr) process.exit(1)
  const endpoint = forge + '/merge-fixture/' + pr
  if (operation === 'merge') {
    if (subject !== 'https://github.com/' + repo + '/pull/' + pr ||
        args[3] !== '--squash' || args[4] !== '--match-head-commit' || args[5] !== head || args.length !== 6) process.exit(1)
    fetch(endpoint, { method: 'POST', signal: AbortSignal.timeout(3000) })
      .then((response) => { if (!response.ok) process.exitCode = 1 })
      .catch(() => { process.exitCode = 1 })
  } else if (operation === 'view') {
    if (args.at(-1) === 'statusCheckRollup') console.log(JSON.stringify({ statusCheckRollup: [] }))
    else fetch(endpoint, { signal: AbortSignal.timeout(3000) })
      .then((response) => response.text()).then(console.log).catch(() => { process.exitCode = 1 })
  } else process.exitCode = 1
  return
}
if (args[0] === 'api' && args[2] === '--hostname' && args[3] === 'github.com') {
  const slug = 'repos/' + repo
  if (args[1] === slug) console.log(JSON.stringify({ allow_squash_merge: true }))
  else if (args[1] === slug + '/branches/main/protection/required_status_checks') console.log(JSON.stringify({ contexts: [] }))
  else if (args[1] === slug + '/branches/main/protection/required_pull_request_reviews') console.log(JSON.stringify({ required_approving_review_count: 0 }))
  else if (args[1] === slug + '/rules/branches/main?per_page=100') console.log('[]')
  else process.exitCode = 1
  return
}
if (args[0] !== 'api' || args[1] !== '--include' || args[2] !== '--method'
  || !['GET', 'POST'].includes(args[3]) || args[4] !== '--hostname' || args[5] !== 'github.com'
  || !args[6]?.startsWith('repos/fixture-owner/review-fixture/pulls/')) process.exit(1)
async function request() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const response = await fetch(forge + '/' + args[6], {
    method: args[3], body: args[7] === '--input' ? Buffer.concat(chunks) : undefined,
    signal: AbortSignal.timeout(3000),
  })
  process.stdout.write('HTTP/1.1 ' + response.status + ' Stub\\r\\nContent-Type: application/json\\r\\n\\r\\n' + await response.text())
  if (!response.ok) process.exitCode = 1
}
request().catch(() => { process.exitCode = 1 })
`, { mode: 0o700 });
  process.env.PATH = `${tools}${delimiter}${process.env.PATH}`;
  process.env.GH_CONFIG_DIR = join(scratch, 'gh-home');
  for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete process.env[key];
  Object.assign(process.env, {
    CEZ_HOME: home, CEZ_DRY_RUN: '0', CEZ_REMOTE: '0', CEZ_MANAGERS: '1', CEZ_RELAY: '0',
    CEZ_NO_BANNER: '1', CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_TELEMETRY: '0', VITE_CEZ_API_BASE: '',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  });

  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, timeout: 5000 });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'Fixture'], { cwd: root, timeout: 5000 });
  execFileSync('git', ['remote', 'add', 'origin', `https://github.com/${forgeRepo}.git`], { cwd: root, timeout: 5000 });
  const store = RunStore.open(join(root, '.ai/cezar'));
  const managers = new ManagerStore(() => {});
  const goals = new GoalsStore(() => {});
  managers.mutate(() => scenarios.map(({ managerId }) => ({
    id: managerId, name: 'Fixture manager', instructions: 'Fixture', projects: [projectId], cronMinutes: 0,
    avatar: 0, mergeProposals: 'chip', jobs: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  })));
  const samples = scenarios.map((sample) => {
    const message = draft(sample);
    const goal = sample.goal ? goals.create(sample.managerId, { title: 'Review fixture', projects: [sample.wrongProject ? 'different-project' : projectId] }, message.at) : undefined;
    if (goal) goals.persistMessage(sample.managerId, goal.id, message);
    else managers.persistMessage(sample.managerId, message);
    if (sample.linked || sample.reviewer) {
      const run = store.createRun({
        id: `review-${sample.pr}`, title: 'Fixture review', task: `Review ${prUrl(sample.pr)}`, workflow: 'review-pr', steps: [],
      });
      store.updateRun(run.id, {
        status: 'done', enforceReadOnly: true, referencedPullRequestUrl: prUrl(sample.pr),
        graphState: { loops: {}, taken: [], outputs: { checkout: { number: sample.pr, head: headSha } } },
      });
    }
    const workspacePath = `/workspace/managers/${sample.managerId}`;
    const goalPath = goal ? `/goals/${goal.id}` : '';
    const path = sample.authority === 'preview' ? `/ws/${sample.managerId}${goal ? goalPath : '/chat'}#decision-publish`
      : `/${sample.managerId}${goal ? `/${goal.id}` : ''}`;
    return { ...sample, path, receiptPath: `/api/v1${workspacePath}${goalPath}/review-receipts/publish` };
  });
  managers.persistMessage('manager-local-browser', {
    id: 'merge-fixture', kind: 'action', seq: 2, at: '2026-12-03T10:00:00Z', status: 'pending', reason: 'Synthetic merge',
    action: { type: 'merge-pr', projectId, number: actionPr, headSha, prUrl: prUrl(actionPr) },
  });
  store.flush({ throwOnError: true });
  const workspaceConfig = (instanceName: string) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: projectId, root, name: 'Fixture' }], branding: { name: instanceName } }));
  };
  workspaceConfig('Before preflight');

  type Payload = { commit_id: string; event: string; body?: string; comments?: Array<{ path: string; line: number; side: string; body: string }> };
  const writes = new Map<number, Payload[]>();
  const submissions = new Map<number, Array<{ event: string }>>();
  const denied = new Set(scenarios.filter((sample) => sample.denied).map(({ pr }) => pr));
  const readbacks = new Set<number>();
  const commentReadbacks = new Set<number>();
  const forge = new Hono();
  const merged = new Set<number>();
  const mergeCalls = new Map<number, number>();
  forge.get('/merge-fixture/:pr', (c) => {
    const number = Number(c.req.param('pr'));
    const landed = merged.has(number);
    workspaceConfig(`Merge preflight ${number}`);
    return c.json({
      number, title: 'Synthetic merge', url: prUrl(number), state: landed ? 'MERGED' : 'OPEN',
      headRefName: 'fixture-branch', baseRefName: 'main', headRefOid: headSha,
      mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED',
      mergeCommit: landed ? { oid: 'b'.repeat(40) } : null,
    });
  });
  forge.post('/merge-fixture/:pr', (c) => {
    const number = Number(c.req.param('pr'));
    mergeCalls.set(number, (mergeCalls.get(number) ?? 0) + 1);
    merged.add(number);
    return c.json({ merged: true });
  });
  const pulls = `/repos/${forgeRepo}/pulls/:pr`;
  forge.get(pulls, (c) => {
    const pr = Number(c.req.param('pr'));
    if (scenarios.some((sample) => pr === sample.pr && sample.authority === 'local')) workspaceConfig(`Review preflight ${pr}`);
    return c.json({ state: 'open', html_url: prUrl(pr), head: { sha: headSha } });
  });
  forge.post(`${pulls}/reviews`, async (c) => {
    const pr = Number(c.req.param('pr'));
    const payload = await c.req.json<Payload>();
    writes.set(pr, [...(writes.get(pr) ?? []), payload]);
    if (denied.has(pr)) return c.json({ message: 'Validation Failed', errors: [{ message: 'Can not approve your own pull request' }] }, 422);
    return c.json({ id: 88 });
  });
  forge.post(`${pulls}/reviews/88/events`, async (c) => {
    const pr = Number(c.req.param('pr'));
    const payload = await c.req.json<{ event: string }>();
    submissions.set(pr, [...(submissions.get(pr) ?? []), payload]);
    return c.json({ id: 88 });
  });
  forge.get(`${pulls}/reviews/88`, (c) => {
    const pr = Number(c.req.param('pr'));
    readbacks.add(pr);
    const payload = writes.get(pr)?.[0];
    assert.ok(payload);
    const event = submissions.get(pr)?.[0]?.event ?? payload.event;
    return c.json({
      id: 88, commit_id: payload.commit_id, submitted_at: new Date().toISOString(), html_url: reviewUrl(pr),
      state: event === 'APPROVE' ? 'APPROVED' : event === 'COMMENT' ? 'COMMENTED' : 'CHANGES_REQUESTED', body: payload.body ?? '',
    });
  });
  forge.get(`${pulls}/reviews/88/comments`, (c) => {
    const pr = Number(c.req.param('pr'));
    commentReadbacks.add(pr);
    return c.json((writes.get(pr)?.[0]?.comments ?? []).map(({ line, ...comment }) => ({ ...comment, original_line: line })));
  });
  process.env.REVIEW_QA_FORGE_ORIGIN = await listen(forge);
  const appFor = (connection: Pick<Parameters<typeof createApp>[0], 'bindHost' | 'desktopReviewSecret' | 'devReviewSecret'>) => createApp({
    repoRoot: root, bootProjectId: projectId, store, version: 'test',
    manager: { isActive: () => false, startRun: () => { throw new Error('Review publication reached an agent'); } } as unknown as RunManager,
    ...connection,
    onDispose: (dispose) => disposers.push(dispose),
  });
  const local = appFor({ desktopReviewSecret: desktopSecret });
  const localBrowser = appFor({});
  const hosted = appFor({ bindHost: '0.0.0.0' });
  const defaultTrial = appFor({});
  const previewApi = await listen(appFor({ devReviewSecret }));
  process.env.CEZ_API_PORT = new URL(previewApi).port;
  process.env.CEZ_DEV_REVIEW_SECRET = devReviewSecret;
  const vite = await createViteServer({
    configFile: resolve('packages/web/vite.config.ts'), logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false, watch: null },
  });
  delete process.env.CEZ_DEV_REVIEW_SECRET;
  disposers.push(() => vite.close());
  // Vite's listen(0) selects its default port. Bind the underlying test listener
  // to a true ephemeral port and keep the preview plugin's socket proof active.
  const previewServer = vite.httpServer;
  assert.ok(previewServer);
  const previewListening = once(previewServer, 'listening');
  previewServer.listen(0, '127.0.0.1');
  await previewListening;
  const previewOrigin = `http://127.0.0.1:${(previewServer.address() as AddressInfo).port}`;
  const app = new Hono();
  let desktopOnline = false;
  const queueRequests: string[] = [];
  app.all('/api/v1/*', async (c) => {
    const id = /\/managers\/([^/]+)/.exec(c.req.path)?.[1];
    const sample = samples.find(({ managerId }) => id === managerId);
    if (sample?.authority === 'local' || c.req.path.startsWith('/api/v1/github/prs/')) return localBrowser.fetch(c.req.raw, c.env);
    if (sample?.authority === 'relay-queued' && c.req.path === sample.receiptPath) {
      if (!desktopOnline) return c.body(null, 502, { 'x-cezar-forge-not-delivered': '1' });
      const queuedAt = c.req.header('x-cezar-forge-queued-at');
      if (queuedAt) {
        assert.match(queuedAt, /^\d{13}$/);
        queueRequests.push(await c.req.raw.clone().text());
      }
    }
    if (sample?.authority === 'relay' || sample?.authority === 'relay-queued') {
      return runInRelayScope({ deviceId: 'fixture-relay' }, () => local.fetch(c.req.raw));
    }
    if (sample?.authority === 'trial-default') return defaultTrial.fetch(c.req.raw);
    if (sample?.authority !== 'hosted' && sample?.authority !== 'none') return local.fetch(c.req.raw);
    // The test ingress strips caller input and supplies its assertion only for a valid session.
    const headers = new Headers(c.req.raw.headers);
    headers.delete('x-cezar-ingress-review');
    if (headers.get('cookie') === `fixture-session=${fixtureCookie}`) headers.set('x-cezar-ingress-review', ingressSecret);
    return hosted.fetch(new Request(c.req.raw, { headers }));
  });
  const moduleUrl = '/src/review-publish-current-session-fixture.tsx';
  const moduleId = resolve('packages/web', moduleUrl.slice(1));
  await build({
    configFile: resolve('packages/web/vite.config.ts'), logLevel: 'error',
    build: { outDir: buildDir, emptyOutDir: true },
    plugins: [{
      name: 'review-current-session-fixture',
      transformIndexHtml: { order: 'pre', handler: (html) => html.replace('/src/main.tsx', moduleUrl) },
      resolveId: (id) => id === moduleUrl ? moduleId : undefined,
      load: (id) => id === moduleId ? entry : undefined,
    }],
  });
  // serveStatic expects a path relative to the process root.
  const staticRoot = resolve(buildDir).slice(1);
  process.chdir('/');
  app.get('/assets/*', serveStatic({ root: staticRoot }));
  for (const { path, authority } of samples) {
    if (authority !== 'preview') app.get(path, serveStatic({ root: staticRoot, path: 'index.html' }));
  }
  const fixtureOrigin = await listen(app);
  const challenge = randomBytes(32).toString('hex');
  const response = await fetch(`${fixtureOrigin}/api/v1/health`, { headers: { 'x-cezar-desktop-challenge': challenge } });
  assert.equal(response.headers.get('x-cezar-desktop-proof'), createHmac('sha256', desktopSecret).update(challenge).digest('hex'));
  const executablePath = process.env.REVIEW_QA_CHROMIUM;
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  disposers.push(() => browser.close());

  for (const sample of samples) {
    // The try-my-data launcher keeps the rest of the cockpit in dry-run.
    process.env.CEZ_TRIAL = process.env.CEZ_DRY_RUN = ['preview', 'trial-default'].includes(sample.authority) ? '1' : '0';
    const origin = sample.authority === 'preview' ? previewOrigin : fixtureOrigin;
    const context = await browser.newContext({
      viewport: { width: sample.width, height: sample.height },
      isMobile: sample.width === 390, hasTouch: sample.width === 390, serviceWorkers: 'block',
      ...(sample.authority === 'relay-queued' ? { userAgent: 'CezarMobile/1.0' } : {}),
    });
    let receiptResponse: string | undefined;
    try {
      context.setDefaultTimeout(12_000);
      await context.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await context.routeWebSocket('**/*', (socket) => socket.close());
      if (sample.authority === 'hosted') await context.addCookies([{ name: 'fixture-session', value: fixtureCookie, url: origin, httpOnly: true }]);
      const page = await context.newPage();
      const dialogs: string[] = [];
      const nativeCalls: string[] = [];
      page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss(); });
      page.on('response', async (response) => {
        if (new URL(response.url()).pathname === sample.receiptPath) {
          receiptResponse = `${response.status()} ${await response.text().catch(() => '')}`;
        }
      });
      if (sample.authority === 'desktop') {
        // Only the simulated native bridge can send this proof. React uses its normal desktop ABI.
        await page.exposeBinding('fixtureNativeReceipt', async (_source, path: string, body: string) => {
          assert.equal(path, sample.receiptPath);
          nativeCalls.push(path);
          const signature = createHmac('sha256', desktopSecret).update(`review-receipt\n${path}\n${body}`).digest('hex');
          const response = await fetch(`${origin}${path}`, {
            method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-cezar-desktop-review': signature },
            body, signal: AbortSignal.timeout(6000),
          });
          return { status: response.status, body: await response.text() };
        });
        await page.addInitScript(() => {
          const fixture = window as Window & { fixtureNativeReceipt?: unknown; __CEZ_DESKTOP__?: object };
          fixture.__CEZ_DESKTOP__ = { platform: 'macos', reviewReceipt: fixture.fixtureNativeReceipt };
        });
      }
      if (sample.authority === 'none') {
        await context.route(`**${sample.receiptPath}`, (route) => route.continue({ headers: {
          ...route.request().headers(), 'x-forwarded-user': 'fixture-user', 'x-cezar-desktop-review': '1'.repeat(64),
          'x-cezar-ingress-review': '2'.repeat(64),
        } }));
      }
      await page.goto(`${origin}${sample.path}`, { waitUntil: 'domcontentloaded' });
      if (!sample.six) await page.locator('[data-slot="ask-preview-keep"]').nth(1).uncheck();
      if (sample.six) {
        await page.getByRole('checkbox', { name: 'Post review summary' }).uncheck();
        if (sample.goal) await page.getByRole('radio', { name: 'Comment', exact: true }).click();
      }
      if (sample.empty) {
        await page.locator('[data-slot="ask-preview-keep"]').first().uncheck();
        await page.getByRole('checkbox', { name: 'Post review summary' }).uncheck();
        await page.getByRole('radio', { name: 'Approve', exact: true }).click();
      }
      const button = page.getByRole('button', {
        name: sample.six ? `${sample.goal ? 'Comment' : 'Request changes'} with 6 comments`
          : sample.empty ? 'Approve, no comments' : 'Request changes with summary and 1 comment', exact: true,
      });
      assert.doesNotMatch(await page.locator('main').first().innerText(), /paired device|no linked task/i);
      if (sample.authority === 'preview') {
        const forwarded = await fetch(`${origin}${sample.receiptPath}`, {
          method: 'POST', signal: AbortSignal.timeout(3000),
          headers: {
            origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
            'x-forwarded-host': new URL(origin).host, 'x-cezar-dev-review': '1'.repeat(64),
          },
          body: JSON.stringify({ operation: 'submit', answer: 'Publish: Post selected\nPost items: none · state: approve · body: skip' }),
        });
        assert.equal(forwarded.status, 403);
        assert.equal(writes.has(sample.pr), false);
      }
      await button.click();
      if (sample.authority === 'relay-queued') {
        await page.getByText('Queued, posts when your Mac is online', { exact: true }).waitFor();
        await button.click();
        assert.equal(writes.has(sample.pr), false);
        assert.equal(queueRequests.length, 0);
        desktopOnline = true;
        await page.reload({ waitUntil: 'domcontentloaded' });
      }

      if (sample.denied) {
        await page.getByText('Validation Failed Can not approve your own pull request', { exact: true }).waitFor();
        assert.deepEqual(writes.get(sample.pr), [{ commit_id: headSha, event: 'APPROVE' }]);
        assert.equal(readbacks.has(sample.pr), false);
      } else if (['none', 'trial-default', 'hosted'].includes(sample.authority) || sample.wrongProject) {
        const reason = sample.wrongProject ? 'This pull request does not match a writable project in this chat.'
          : sample.authority === 'trial-default' ? REVIEW_PREVIEW_ONLY : REVIEW_FORGE_UNREACHABLE;
        await page.getByText(reason, { exact: true }).first().waitFor();
        assert.equal(await button.isEnabled(), true);
        assert.equal(writes.has(sample.pr), false);
        assert.equal(await page.getByRole('radio', { name: sample.empty ? 'Approve' : 'Request changes', exact: true }).isChecked(), true);
        assert.equal(await page.getByRole('checkbox', { name: 'Post review summary' }).isChecked(), !sample.empty);
        assert.equal(await page.locator('[data-slot="ask-preview-keep"]:checked').count(), sample.empty ? 0 : 1);
      } else {
        const receipt = page.locator('[data-slot="goal-review-receipt"][data-status="posted"]');
        await receipt.waitFor();
        assert.equal(await receipt.getByRole('link', { name: 'View on GitHub' }).getAttribute('href'), reviewUrl(sample.pr));
        if (sample.unpinned && sample.authority === 'local') {
          const artifacts = process.env.CEZ_ARTIFACTS_DIR;
          if (artifacts) {
            mkdirSync(artifacts, { recursive: true });
            await page.screenshot({
              path: join(artifacts, `unpinned-approve-${sample.width}x${sample.height}.png`),
              fullPage: true,
            });
          }
        }
        const body = await fetch(`${origin}${sample.receiptPath.replace('/review-receipts/publish', '/messages')}`).then((res) => res.json()) as {
          messages: Array<Extract<ManagerMessage, { kind: 'assistant' }>>,
        };
        assert.equal(body.messages[0]?.reviewPublishReceipt?.report, sample.linked ? `${projectId}/review-${sample.pr}` : undefined);
        const saved = body.messages[0]?.reviewPublishReceipt;
        assert.equal(saved && 'reviewer' in saved ? saved.reviewer : undefined, sample.reviewer ? `${projectId}/review-${sample.pr}` : undefined);
        assert.deepEqual(writes.get(sample.pr), [sample.six ? {
          commit_id: headSha, comments: sixComments.map(({ file, line, side, body }) => ({ path: file, line, side, body })),
        } : sample.empty ? { commit_id: headSha, event: 'APPROVE' } : {
          commit_id: headSha, event: 'REQUEST_CHANGES', body: 'Exact synthetic summary.',
          comments: [{ path: 'sample.ts', line: 9, side: 'LEFT', body: 'Exact synthetic finding.' }],
        }]);
        assert.deepEqual(submissions.get(sample.pr), sample.six ? [{ event: sample.goal ? 'COMMENT' : 'REQUEST_CHANGES' }] : undefined);
        assert.doesNotMatch(await receipt.innerText(), /\bsession\b|sign in again|pair(?:ing|ed)?/i);
        if (sample.six) assert.doesNotMatch(await page.locator('main').first().innerText(), /\bthis session\b|sign in again|paired device|pairing/i);
        assert.ok(readbacks.has(sample.pr));
        assert.ok(commentReadbacks.has(sample.pr));
        if (sample.authority === 'relay-queued') {
          assert.equal(queueRequests.length, 1);
          assert.match(queueRequests[0] ?? '', /Post items: none · skip: keep, skip · state: approve · body: skip/);
        }
      }
      assert.equal(nativeCalls.length, sample.authority === 'desktop' ? 1 : 0);
      assert.doesNotMatch(await page.locator('main').first().innerText(), /paired device|no linked task/i);
      assert.deepEqual(dialogs, []);
      assert.equal(await page.getByRole('alertdialog').count(), 0);
      assert.equal(await page.getByRole('dialog').count(), 0);
      if (sample.authority === 'local') {
        const mergePath = sample.goal ? `/api/v1/github/prs/${githubTabPr}/merge`
          : `/api/v1/workspace/managers/${sample.managerId}/actions/merge-fixture/decision`;
        const result = await page.evaluate(async ({ path, body }) => {
          const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
          return { status: response.status, body: await response.json() };
        }, { path: mergePath, body: sample.goal
          ? { method: 'squash', expectedHeadSha: headSha, url: prUrl(githubTabPr) }
          : { decision: 'approve', mergeMethod: 'squash', mergeHeadSha: headSha, mergePrUrl: prUrl(actionPr) } });
        if (sample.goal) assert.deepEqual(result, { status: 200, body: { outcome: 'merged', merged: true, method: 'squash', number: githubTabPr, url: prUrl(githubTabPr), mergeCommitSha: 'b'.repeat(40) } });
        else assert.deepEqual(result, { status: 200, body: { ok: true } });
        assert.equal(mergeCalls.get(sample.goal ? githubTabPr : actionPr), 1);
        console.log(`Pass ${sample.goal ? 'GitHub tab' : 'manager action'} merge API through the local browser at ${sample.width}x${sample.height}`);
      }

      const invalid = await fetch(`${origin}${sample.receiptPath}`, {
        method: 'POST', body: JSON.stringify({ operation: 'next' }),
        headers: { origin: 'https://unrelated.fixture.invalid', 'content-type': 'application/json',
          'x-cezar-desktop-review': desktopSecret, [MANAGER_TURN_TOKEN_HEADER]: 'fixture-agent' },
      });
      assert.equal(invalid.status, 403);
      console.log(`Pass ${sample.managerId} ${sample.width}x${sample.height}`);
    } catch (error) {
      const current = await fetch(`${origin}${sample.receiptPath.replace('/review-receipts/publish', '/messages')}`,
        { signal: AbortSignal.timeout(3000) }).then((res) => res.json()).catch(() => undefined) as {
          messages?: Array<Extract<ManagerMessage, { kind: 'assistant' }>>,
        } | undefined;
      throw new Error(`${sample.managerId} failed\nReview API: ${receiptResponse ?? 'no response'}\nSaved receipt: ${JSON.stringify(current?.messages?.[0]?.reviewPublishReceipt)}`, { cause: error });
    } finally {
      await context.close();
    }
  }
} finally {
  for (const dispose of disposers.reverse()) await dispose();
  rmSync(scratch, { recursive: true, force: true });
}
