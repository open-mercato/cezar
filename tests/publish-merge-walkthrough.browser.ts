/**
 * Strict headless walkthrough of every publish and merge card flow (#2616 item 168879).
 *
 * Every flow runs on the goal reply line (stacked), the new view's workspace chat and the classic
 * manager chat (inline), at 1440×900 and 390×844, with a shot per step. A control a flow expects
 * that is missing FAILS the run; nothing is clicked "if visible". The forge and `gh` are fakes,
 * so nothing reaches GitHub, and every post is checked against what the fake forge received.
 *
 * Run: node --import tsx tests/publish-merge-walkthrough.browser.ts
 *   WALK_PHASE=before|after (default after) — shots go to <artifacts>/<phase>/, walkthrough.html
 *   pairs the phases. WALK_ONLY=<flow,flow> and WALK_SURFACES / WALK_SIZES narrow a run;
 *   WALK_RESUME=1 skips the walks the phase already finished; WALK_VIEW=classic keeps phones on the classic manager chat.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { chromium, type Locator, type Page } from 'playwright-core';
import { build, preview as servePreview } from 'vite';
import type { Goal, Manager, ManagerMessage } from '@open-mercato/cezar-contract';
import { RunStore } from '../packages/cezar/src/runs/store.ts';
import type { RunManager } from '../packages/cezar/src/workflows/run.ts';
import { createReviewPublishTask, ReviewForgeHttpError } from '../packages/cezar/src/server/forge/review-publish-task.ts';
import { connectedProviderAuth } from '../packages/cezar/src/server/provider-auth.testkit.ts';
import { createApp } from '../packages/cezar/src/server/server.ts';

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
type Surface = 'goal' | 'workspace' | 'manager';
type Size = { width: number; height: number };

const artifacts = process.env.CEZ_ARTIFACTS_DIR ?? join(homedir(), '.cezar', 'artifacts', 'walkthrough');
const phase = process.env.WALK_PHASE === 'before' ? 'before' : 'after';
const shotsDir = join(artifacts, phase);
const only = process.env.WALK_ONLY?.split(',').filter(Boolean);
const surfacesWanted = (process.env.WALK_SURFACES?.split(',') ?? ['goal', 'workspace', 'manager']) as Surface[];
const sizes: Size[] = (process.env.WALK_SIZES?.split(',') ?? ['1440x900', '390x844']).map((value) => {
  const [width, height] = value.split('x').map(Number);
  return { width: width!, height: height! };
});

const managerId = 'walk-fixture';
const GOAL = 'widget-reviews';
const OWNER = 'fixture-widgets';
const FIXTURE_AT = '2026-12-04T14:00:00.000Z';
const taskPageRun = '00000000-0000-4000-8000-000000000001';
const manager: Manager = {
  id: managerId, name: 'Widget workspace', instructions: '', avatar: 0, projects: [OWNER],
  cronMinutes: 0, jobs: [], followUp: false, createdAt: FIXTURE_AT, updatedAt: FIXTURE_AT,
};
const goal: Goal = {
  id: GOAL, managerId, title: 'Review widgets', kind: 'ongoing', status: 'active',
  taskRefs: [], routineRefs: [], createdAt: FIXTURE_AT, updatedAt: FIXTURE_AT,
};
const dir = mkdtempSync(join(tmpdir(), 'cez-walk-'));
const host = '127.0.0.1';
const HEAD = 'd'.repeat(40);
const MOVED = 'e'.repeat(40);
const MERGE_HEAD = 'a'.repeat(40);

/* ---------------------------------------------------------------- synthetic cards */

const ITEMS = ['timer', 'label', 'reset', 'batch', 'cache'];
const draftFiles = ITEMS.map((item) => `src/${item}.ts`);
const items = ITEMS.map((id, index) => ({ id, file: `src/${id}.ts`, line: 12 + index, side: 'RIGHT' as const, body: `Add a test for the ${id} setting.` }));
const template = {
  id: 'fixture-review', seq: 1, at: FIXTURE_AT, kind: 'assistant', turn: 'chat', streaming: false, commands: [],
  text: 'The widget review is ready.',
  ask: {
    questions: [{ header: 'Publish', question: 'Post the review?', options: [{ label: 'Post' }, { label: 'Don’t post' }] }],
    preview: {
      kind: 'review', body: 'Please cover these widget settings before merging.',
      recommendation: { state: 'request-changes', reason: 'Five settings need tests.' }, items,
    },
  },
} satisfies Assistant;
const plainTemplate = { ...template, ask: { ...template.ask, preview: { items } } } satisfies Assistant;
const CONTEXT_PATCH = `@@ -1,600 +1,600 @@\n${' line\n'.repeat(600)}`;
let clock = Date.parse('2026-12-04T15:00:00.000Z');
const at = () => new Date((clock += 60_000)).toISOString();
let seq = 100;

function reviewCard(id: string, pr: number, extra: { ask?: Record<string, unknown>; preview?: Record<string, unknown>; text?: string } = {}): Assistant {
  const ask = template.ask;
  return {
    ...template, id, seq: seq++, at: at(), sourceTasks: [],
    text: extra.text ?? `The review of [[pr:${OWNER}/${pr}]] is ready. Pick what to post.`,
    ask: {
      ...ask, id: `pr-${pr}-post`, about: [{ pr }],
      questions: [{ ...ask.questions[0]!, header: `${pr} post`, question: `How should I post your review on [[pr:${OWNER}/${pr}]]?` }],
      preview: { ...ask.preview!, prUrl: `https://github.com/${OWNER}/${OWNER}/pull/${pr}`, reviewHeadSha: HEAD, report: `${OWNER}/${runIdOf(pr)}`, ...extra.preview },
      ...extra.ask,
    },
  } as Assistant;
}

function plainCard(id: string, pr: number): Assistant {
  const ask = plainTemplate.ask!;
  return {
    ...plainTemplate, id, seq: seq++, at: at(), sourceTasks: [],
    text: `Drafts for [[pr:${OWNER}/${pr}]] are ready.`,
    ask: {
      ...ask, id: `pr-${pr}-post`, about: [{ pr }],
      questions: [{ ...ask.questions[0]!, header: `${pr} post`, question: `Post these comments on [[pr:${OWNER}/${pr}]] as which review type?` }],
      preview: { ...ask.preview!, prUrl: `https://github.com/${OWNER}/${OWNER}/pull/${pr}` },
    },
  } as Assistant;
}

function nextCard(id: string): Assistant {
  return {
    id, seq: seq++, at: at(), kind: 'assistant', turn: 'chat', streaming: false, commands: [], sourceTasks: [],
    text: 'One more thing.',
    ask: { id: `ask-${id}`, questions: [{ header: 'Follow-up', question: 'Start the follow-up task now?', multiSelect: false, options: [{ label: 'Yes' }, { label: 'Not now' }] }] },
  } as unknown as Assistant;
}

function mergeCard(id: string, pr: number): ManagerMessage {
  return {
    id, seq: seq++, at: at(), kind: 'action', status: 'pending',
    action: { type: 'merge-pr', projectId: OWNER, number: pr, title: `Fix OpenAPI schema ${pr}`, method: 'squash', headSha: MERGE_HEAD, prUrl: `https://github.com/${OWNER}/${OWNER}/pull/${pr}` },
    reason: 'Checks are green and the review approved it.',
  } as ManagerMessage;
}

/* ---------------------------------------------------------------- fakes */

type PrState = { state: 'OPEN' | 'MERGED' | 'CLOSED'; head: string; merge?: 'ok' | 'fail' };
const ghState = join(dir, 'gh-state.json');
const ghLog = join(dir, 'gh.log');
let forge: {
  heads: Record<number, string>;
  states: Record<number, 'open' | 'closed' | 'merged'>;
  failReads: Record<number, number>;
  failPost: Record<number, number>;
  /** Per-PR patch overrides: a selected draft's line can fall outside the diff. */
  patches: Record<number, Record<string, string>>;
  reviews: Array<{ pr: number; id: number; body: Record<string, unknown>; event?: string }>;
} = { heads: {}, states: {}, failReads: {}, failPost: {}, patches: {}, reviews: [] };
/** Review tasks pinned to HEAD (a checkout output), so Revise can continue them. */
const pinnedPrs = new Set<number>();
const continued: Array<{ runId: string; text: string }> = [];
let nextReview = 1;

function resetFakes(prs: Record<number, PrState> = {}) {
  forge = { heads: {}, states: {}, failReads: {}, failPost: {}, patches: {}, reviews: [] };
  pinnedPrs.clear();
  continued.length = 0;
  writeFileSync(ghState, JSON.stringify(prs));
}

const request = async (_host: string, method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) => {
  const pr = new RegExp(`^repos/${OWNER}/${OWNER}/pulls/(\\d+)(/.*)?$`).exec(path);
  if (!pr) throw new Error(`Unexpected forge ${method} ${path}`);
  const number = Number(pr[1]);
  const rest = pr[2] ?? '';
  const url = `https://github.com/${OWNER}/${OWNER}/pull/${number}`;
  if (method === 'GET' && rest === '') {
    if (forge.failReads[number]) {
      forge.failReads[number] -= 1;
      throw new ReviewForgeHttpError('GitHub is temporarily unavailable.', 503);
    }
    const state = forge.states[number] ?? 'open';
    return JSON.stringify({ html_url: url, state: state === 'merged' ? 'closed' : state, merged: state === 'merged', head: { sha: forge.heads[number] ?? HEAD }, base: { sha: 'b'.repeat(40) } });
  }
  if (method === 'GET' && rest.startsWith('/files')) {
    return JSON.stringify(rest.endsWith('page=1') ? draftFiles.map((filename) => ({ filename, patch: forge.patches[number]?.[filename] ?? CONTEXT_PATCH })) : []);
  }
  if (method === 'POST' && rest === '/reviews') {
    if (forge.failPost[number]) {
      forge.failPost[number] -= 1;
      throw new ReviewForgeHttpError('Unprocessable Entity', 422);
    }
    const id = nextReview++;
    forge.reviews.push({ pr: number, id, body: body ?? {}, ...(typeof body?.event === 'string' ? { event: body.event } : {}) });
    return JSON.stringify({ id, html_url: `${url}#pullrequestreview-${id}` });
  }
  const pending = /^\/reviews\/(\d+)\/events$/.exec(rest);
  if (method === 'POST' && pending) {
    const saved = forge.reviews.find((review) => review.id === Number(pending[1]));
    if (saved && typeof body?.event === 'string') saved.event = body.event;
    return JSON.stringify({ id: Number(pending[1]) });
  }
  const comments = /^\/reviews\/(\d+)\/comments/.exec(rest);
  if (method === 'GET' && comments) {
    const saved = forge.reviews.find((entry) => entry.id === Number(comments[1]));
    const posted = (saved?.body.comments ?? []) as Array<{ path: string; line: number; side: 'LEFT' | 'RIGHT'; body: string }>;
    return JSON.stringify(rest.includes('page=') && !rest.endsWith('per_page=100') ? [] : posted.map(({ line, ...entry }) => ({ ...entry, original_line: line })));
  }
  const review = /^\/reviews\/(\d+)/.exec(rest);
  if (method === 'GET' && review) {
    const saved = forge.reviews.find((entry) => entry.id === Number(review[1]));
    const event = saved?.event;
    return JSON.stringify({
      id: Number(review[1]),
      state: event === 'APPROVE' ? 'APPROVED' : event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : event ? 'COMMENTED' : 'PENDING',
      commit_id: saved?.body.commit_id, body: saved?.body.body ?? null, submitted_at: '2026-12-04T16:00:00.000Z',
      html_url: `${url}#pullrequestreview-${review[1]}`,
    });
  }
  throw new Error(`Unexpected forge ${method} ${path}`);
};

/** A `gh` that answers the merge path from a state file and refuses anything that could write. */
const FAKE_GH = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + '\\n');
const prs = JSON.parse(fs.readFileSync(${JSON.stringify(ghState)}, 'utf8'));
const out = (value) => { process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value)); process.exit(0); };
const fail = (text) => { process.stderr.write(text + '\\n'); process.exit(1); };
const numberOf = (value) => Number(String(value).split('/').pop());
const jsonFields = () => (args[args.indexOf('--json') + 1] || '').split(',');
const pr = (n) => prs[n] || { state: 'OPEN', head: ${JSON.stringify(HEAD)} };
const url = (n) => 'https://github.com/${OWNER}/${OWNER}/pull/' + n;
if (args[0] === 'pr' && args[1] === 'view') {
  const n = numberOf(args[2]); const p = pr(n); const fields = jsonFields();
  if (fields.includes('mergeCommit')) out({ number: n, url: url(n), state: p.state, headRefOid: p.head, mergeCommit: p.state === 'MERGED' ? { oid: 'c'.repeat(40) } : null });
  if (fields.length === 1 && fields[0] === 'statusCheckRollup') out({ statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS' }] });
  if (fields.includes('mergeStateStatus')) out({ number: n, title: 'Fix OpenAPI schema ' + n, url: url(n), state: p.state, isDraft: false, headRefName: 'fix/' + n, baseRefName: 'trunk', headRefOid: p.head, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED' });
  out({ number: n, url: url(n), state: p.state, headRefOid: p.head, headRefName: 'fix/' + n });
}
if (args[0] === 'pr' && args[1] === 'merge') {
  const n = numberOf(args[2]); const p = pr(n);
  if (p.merge === 'fail') fail('GraphQL: Pull Request is not mergeable: the base branch requires all conversations to be resolved (mergePullRequest)');
  prs[n] = { ...p, state: 'MERGED' }; fs.writeFileSync(${JSON.stringify(ghState)}, JSON.stringify(prs)); out('');
}
if (args[0] === 'api') {
  const path = args[1] || '';
  if (path === 'graphql') {
    const query = args.find((arg) => arg.startsWith('query=')) || '';
    const target = (args.find((arg) => arg.startsWith('url=')) || '').slice(4);
    if (query.includes('isInMergeQueue')) { const n = numberOf(target); const p = pr(n); out({ data: { resource: { number: n, url: url(n), state: p.state, headRefOid: p.head, isInMergeQueue: false } } }); }
    if (query.includes('reviewThreads')) {
      const numberArg = args.find((arg) => arg.startsWith('number=')) || '';
      const n = Number(numberArg.slice(7)); const p = pr(n);
      out({ data: { repository: { pullRequest: { url: url(n), headRefOid: p.head, author: { login: 'author' }, reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } } });
    }
    fail('gh: GraphQL is not faked here');
  }
  if (/\\/protection\\//.test(path)) fail('gh: Branch not protected (HTTP 404)');
  if (/\\/rules\\/branches\\//.test(path)) out([]);
  if (/\\/branches\\/[^/]+$/.test(path)) out({ name: 'trunk', protected: false });
  if (/^repos\\/[^/]+\\/[^/]+$/.test(path)) out({ allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true });
  fail('gh: ' + path + ' is not faked (HTTP 404)');
}
if (args[0] === 'auth') fail('You are not logged into any GitHub hosts.');
out('{}');
`;

/* ---------------------------------------------------------------- sandbox */

const home = join(dir, 'home');
const bin = join(dir, 'bin');
const root = join(dir, OWNER);
mkdirSync(join(root, '.ai/cezar'), { recursive: true });
mkdirSync(join(home, 'managers', managerId, 'goals', GOAL), { recursive: true });
mkdirSync(bin);
writeFileSync(join(bin, 'gh'), FAKE_GH, { mode: 0o700 });
for (const command of ['codex', 'claude', 'opencode', 'cursor-agent', 'gemini', 'npx']) {
  writeFileSync(join(bin, command), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
}
for (const key of Object.keys(process.env)) if (key.startsWith('CEZ_') && key !== 'CEZ_ARTIFACTS_DIR') delete process.env[key];
Object.assign(process.env, {
  CEZ_HOME: home, CEZ_TELEMETRY: '0', CEZ_SKILLS_AUTO_UPDATE: '0', CEZ_NO_BANNER: '1',
  CEZ_RELAY: '0', CEZ_MANAGERS: '1', CEZ_AUTOMATIONS: '0', CEZ_REMOTE: '0', CEZ_DRY_RUN: '0',
  CEZ_WORKTREE_DEPS: '0', CEZ_HEAVY_SHIMS: '0',
  GH_CONFIG_DIR: join(dir, 'empty-gh'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  PATH: `${bin}:${process.env.PATH ?? ''}`,
});
delete process.env.GH_TOKEN;
delete process.env.GITHUB_TOKEN;
execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: root, timeout: 5000 });
execFileSync('git', ['remote', 'add', 'origin', `https://github.com/${OWNER}/${OWNER}.git`], { cwd: root, timeout: 5000 });
// The forge needs a born branch to resolve its driver.
execFileSync('git', ['-c', 'user.name=walk', '-c', 'user.email=walk@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: root, timeout: 5000 });
const view = process.env.WALK_VIEW === 'classic' ? 'classic' : 'new';
writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: OWNER, root, name: OWNER }], ui: { view } }));
writeFileSync(join(home, 'ui-state.json'), JSON.stringify({ view }));
writeFileSync(join(home, 'managers.json'), JSON.stringify({ managers: [manager] }));

type Seed = { goalChat: ManagerMessage[]; managerChat: ManagerMessage[]; prRuns: number[] };
const ndjson = (rows: readonly ManagerMessage[]) => rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '');
const runIdOf = (pr: number) => `00000000-0000-4000-8000-${String(pr).padStart(12, '0')}`;

let current: { server: ServerType; backend: string; disposers: Array<() => void> } | undefined;
let seeded: Seed = { goalChat: [], managerChat: [], prRuns: [] };

function writeSeed(seed: Seed) {
  seeded = seed;
  const taskRefs = seed.prRuns.map((pr) => ({ projectId: OWNER, runId: runIdOf(pr), linkedAt: FIXTURE_AT }));
  writeFileSync(join(home, 'managers', managerId, 'goals.json'), JSON.stringify({ version: 1, goals: [{ ...goal, taskRefs }] }));
  writeFileSync(join(home, 'managers', managerId, 'goals', GOAL, 'chat.ndjson'), ndjson(seed.goalChat));
  writeFileSync(join(home, 'managers', managerId, 'chat.ndjson'), ndjson(seed.managerChat));
}

/** Append a row the way a later turn would, then restart so the store re-reads it. */
async function appendRow(where: 'goal' | 'manager', row: ManagerMessage) {
  await stopServer();
  if (where === 'goal') writeFileSync(join(home, 'managers', managerId, 'goals', GOAL, 'chat.ndjson'), ndjson([...readRows('goal'), row]));
  else writeFileSync(join(home, 'managers', managerId, 'chat.ndjson'), ndjson([...readRows('manager'), row]));
  await startServer();
}

function readRows(where: 'goal' | 'manager'): ManagerMessage[] {
  const path = where === 'goal' ? join(home, 'managers', managerId, 'goals', GOAL, 'chat.ndjson') : join(home, 'managers', managerId, 'chat.ndjson');
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as ManagerMessage) : [];
}

function cardPrs(seed: Seed): number[] {
  return [...seed.goalChat, ...seed.managerChat].flatMap((row) => {
    const url = row.kind === 'assistant' ? row.ask?.preview?.prUrl : undefined;
    return url ? [Number(url.split('/').pop())] : [];
  });
}

/** Text lines the next server start gives the review task's thread (the task-page sweep). */
let threadLines = 0;

async function startServer() {
  rmSync(join(root, '.ai/cezar/runs.json'), { force: true });
  const store = RunStore.open(join(root, '.ai/cezar'));
  const reviewRun = store.createRun({ id: taskPageRun, title: 'Review widget settings', task: 'Review the widget settings.', workflow: 'review-pr', steps: [] });
  store.updateRun(reviewRun.id, { status: 'waiting' });
  store.recordTaskAsk(reviewRun.id, { cardId: 'draft', requestId: 'ask', askedAt: FIXTURE_AT, ...template.ask });
  for (let line = 1; line <= threadLines; line++) store.appendEvent(reviewRun.id, { type: 'text', stepId: 'task', text: `Synthetic progress note ${line}: checked one more schema file.` });
  // Every card's PR has its task: a fix task (merges) or the review task that drafted the card.
  for (const pr of new Set([...seeded.prRuns, ...cardPrs(seeded)])) {
    const url = `https://github.com/${OWNER}/${OWNER}/pull/${pr}`;
    const merge = seeded.prRuns.includes(pr);
    const made = store.createRun({ id: runIdOf(pr), title: merge ? `Fix OpenAPI schema ${pr}` : `${pr}: review`, workflow: merge ? 'quick-task' : 'review-pr', task: merge ? `Fix ${pr}` : `Review ${url}`, steps: [] } as unknown as Parameters<RunStore['createRun']>[0]);
    store.updateRun(made.id, { status: merge ? 'review' : 'waiting', referencedPullRequestUrl: url, prNumber: pr, ...(merge ? { prUrl: url } : {}),
      ...(pinnedPrs.has(pr) ? { graphState: { loops: {}, taken: [], outputs: { checkout: { number: pr, head: HEAD } } } } : {}), prRefs: [{ number: pr, url, origin: 'marker', at: '2026-12-04T14:00:00.000Z' }] } as Parameters<RunStore['updateRun']>[1]);
  }
  store.flush();
  const disposers: Array<() => void> = [];
  const app = createApp({
    repoRoot: root, bootProjectId: OWNER, store, version: '0.0.0-walk',
    providerAuth: connectedProviderAuth(),
    manager: {
      isActive: () => false, sendMessage: () => true, startRun: () => { throw new Error('no agent in the walkthrough'); },
      continueRun: (runId: string, input: { text: string }) => { continued.push({ runId, text: input.text }); return { ok: true }; },
    } as unknown as RunManager,
    reviewPublishTask: createReviewPublishTask(request, async () => [], async () => undefined),
    onDispose: (dispose: () => void) => { disposers.push(dispose); },
  } as Parameters<typeof createApp>[0]);
  const server = serve({ fetch: app.fetch, hostname: host, port: 0 });
  if (!server.listening) await once(server, 'listening');
  current = { server, backend: `http://${host}:${(server.address() as AddressInfo).port}`, disposers };
}

async function stopServer() {
  if (!current) return;
  const { server, disposers } = current;
  current = undefined;
  for (const dispose of disposers) { try { dispose(); } catch { /* best effort */ } }
  if ('closeAllConnections' in server) server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}

/* ---------------------------------------------------------------- walk machinery */

type Step = { flow: string; surface: Surface; size: string; step: string; file?: string; ok: boolean; note?: string };
const steps: Step[] = [];
const failures: string[] = [];

class Walk {
  n = 0;
  constructor(readonly page: Page, readonly flow: string, readonly surface: Surface, readonly size: Size) {}
  get tag() { return `${this.size.width}x${this.size.height}`; }
  async shot(step: string, note?: string) {
    const file = `${this.flow}/${this.surface}-${this.tag}-${String(++this.n).padStart(2, '0')}-${step.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
    mkdirSync(join(shotsDir, this.flow), { recursive: true });
    await this.page.screenshot({ path: join(shotsDir, file) });
    steps.push({ flow: this.flow, surface: this.surface, size: this.tag, step, file, ok: true, ...(note ? { note } : {}) });
  }
  /** The control must be there: a missing one fails the flow instead of being skipped. */
  async need(locator: Locator, what: string, timeout = 10_000): Promise<Locator> {
    const first = locator.first();
    try {
      await first.waitFor({ state: 'visible', timeout });
    } catch {
      throw new Error(`missing: ${what}`);
    }
    await first.scrollIntoViewIfNeeded().catch(() => undefined);
    return first;
  }
  async needGone(locator: Locator, what: string, timeout = 10_000) {
    try {
      await locator.first().waitFor({ state: 'hidden', timeout });
    } catch {
      throw new Error(`still shown: ${what}`);
    }
  }
  async click(locator: Locator, what: string) {
    const target = await this.need(locator, what);
    if (!(await target.isEnabled())) throw new Error(`disabled: ${what}`);
    // A control a floating overlay sits on is one a reader cannot press (item 7f84e6).
    const cover = await target.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!hit || element === hit || element.contains(hit)) return null;
      return hit.closest('[data-slot]')?.getAttribute('data-slot') ?? hit.tagName.toLowerCase();
    });
    if (cover) {
      await this.shot(`covered ${what}`);
      throw new Error(`covered: ${what} by ${cover}`);
    }
    await target.click();
  }
  /**
   * Scroll the reader up from the tail in small steps; at every stop, no control in view may sit
   * under something else (the floating scroll-to-bottom arrow, item 7f84e6).
   */
  async sweep(locator: Locator, what: string) {
    const target = await this.need(locator, what);
    for (let up = 0; up <= 480; up += 12) {
      await target.evaluate((element, up) => {
        let box: HTMLElement | null = element.parentElement;
        while (box && !(/(auto|scroll)/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
        const scroller = box ?? (document.scrollingElement as HTMLElement);
        scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - up;
      }, up);
      await this.page.waitForTimeout(80);
      const cover = await target.evaluate((element) => {
        let box: HTMLElement | null = element.parentElement;
        while (box && !(/(auto|scroll)/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
        const scroller = box ?? (document.scrollingElement as HTMLElement);
        const view = scroller.getBoundingClientRect();
        const bottom = Math.min(view.bottom, window.innerHeight);
        for (const control of scroller.querySelectorAll<HTMLElement>('button, a[href], [role="button"]')) {
          const rect = control.getBoundingClientRect();
          if (rect.width === 0 || rect.top < view.top || rect.bottom > bottom) continue;
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          if (!hit || control === hit || control.contains(hit) || hit.contains(control)) continue;
          // Something of the page's own chrome (a sticky dock) is not an overlay on the control.
          if (!hit.closest('[data-slot="manager-floating"], [data-slot="jump-to-latest"], [data-slot="manager-scroll-bottom"], [data-slot="thread-jump-row"], [data-slot="my-messages"]')) continue;
          return `${control.innerText.trim().slice(0, 40) || control.getAttribute('aria-label') || control.tagName} under ${hit.closest('[data-slot]')?.getAttribute('data-slot')}`;
        }
        return null;
      });
      if (cover) {
        await this.shot(`covered while scrolling`);
        throw new Error(`covered at ${up}px above the tail: ${cover}`);
      }
      if (up === 96) await this.shot('scrolled 96px up');
    }
    await this.shot('scrolled up, nothing covered');
  }
  async text(locator: Locator, expected: RegExp, what: string) {
    const target = await this.need(locator, what);
    try {
      await assertEventually(async () => expected.test((await target.innerText()).replace(/\s+/g, ' ')));
    } catch {
      throw new Error(`${what}: expected ${expected}, saw “${(await target.innerText()).replace(/\s+/g, ' ').slice(0, 200)}”`);
    }
  }
  async noOverflow(where: string) {
    const wide = await this.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (wide > 1) throw new Error(`${where}: page scrolls sideways by ${wide}px`);
  }
}

async function assertEventually(check: () => Promise<boolean> | boolean, timeout = 8_000) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 150));
  }
}

const front = { origin: '' };
const pathOf = (surface: Surface) => surface === 'goal' ? `/ws/${managerId}/goals/${GOAL}`
  : surface === 'workspace' ? `/ws/${managerId}/chat` : `/manager/${managerId}`;

/** The card as a person finds it: the goal's reply line (moving to it with ›), or the chat row. */
async function cardOf(walk: Walk, id: string): Promise<Locator> {
  const { page } = walk;
  if (walk.surface === 'goal') {
    const card = page.locator(`[data-slot="goal-reply"][data-decision="${id}"]`);
    for (let i = 0; i < 8 && !(await card.count()); i++) {
      const next = page.getByRole('button', { name: /next question/i }).first();
      if (!(await next.count())) break;
      await next.click();
      await page.waitForTimeout(200);
    }
    return walk.need(card, `goal reply line for ${id}`);
  }
  return walk.need(page.locator(`#decision-${id}`), `chat card ${id}`);
}

const receiptOf = (walk: Walk, id: string) => walk.page.locator(`[data-slot="goal-review-receipt"][data-message-id="${id}"]`);

async function open(walk: Walk) {
  await walk.page.goto(`${front.origin}${pathOf(walk.surface)}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await walk.page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
}

function placeCard(surface: Surface, card: ManagerMessage, extra: ManagerMessage[] = []): Seed {
  return surface === 'goal'
    ? { goalChat: [card, ...extra], managerChat: [], prRuns: [] }
    : { goalChat: [], managerChat: [card, ...extra], prRuns: [] };
}

async function reviewActions(walk: Walk, card: Locator): Promise<Locator> {
  const more = card.getByRole('button', { name: 'More actions' });
  if (!await more.isVisible()) return card;
  await walk.click(more, 'More actions');
  return walk.page.getByRole('dialog', { name: 'More review actions' });
}

/** Advance from the goal's action dock or the workspace's inline receipt. */
async function nextQuestion(walk: Walk, cardId: string, nextId: string) {
  const advance = walk.surface === 'goal'
    ? walk.page.locator(`[data-slot="goal-reply"][data-decision="${cardId}"]`).getByRole('button', { name: /^(Next →|Back to chat)$/ })
    : receiptOf(walk, cardId).getByRole('button', { name: /Next question/ });
  await walk.click(advance, 'advance from the receipt');
  if (walk.surface === 'goal') {
    await walk.need(walk.page.locator(`[data-slot="goal-reply"][data-decision="${nextId}"]`), 'the next question in the reply line');
  } else {
    await walk.need(walk.page.locator(`#decision-${nextId}`), 'the next question card');
    await assertEventually(() => walk.page.evaluate((id) => document.getElementById(`decision-${id}`)?.contains(document.activeElement) ?? false, nextId))
      .catch(() => { throw new Error('Next question did not focus the next card'); });
  }
  await walk.shot('next question');
}

const reviewsFor = (pr: number) => forge.reviews.filter((review) => review.pr === pr);
function expectReview(pr: number, want: { event: string; comments: number; body: boolean }) {
  const posted = reviewsFor(pr);
  if (posted.length !== 1) throw new Error(`forge received ${posted.length} reviews for #${pr}, expected exactly 1`);
  const [review] = posted;
  const comments = (review!.body.comments as unknown[] | undefined)?.length ?? 0;
  if (review!.event !== want.event) throw new Error(`#${pr} posted as ${review!.event}, expected ${want.event}`);
  if (comments !== want.comments) throw new Error(`#${pr} posted ${comments} comments, expected ${want.comments}`);
  if (Boolean(review!.body.body) !== want.body) throw new Error(`#${pr} body ${review!.body.body ? 'posted' : 'absent'}, expected ${want.body ? 'posted' : 'absent'}`);
}
function expectNoReview(pr: number) {
  if (reviewsFor(pr).length) throw new Error(`forge received a review for #${pr}; nothing should be posted`);
}

const keep = (card: Locator, item: string) => card.locator(`[data-slot="ask-preview-item"][data-item="${item}"] [data-slot="ask-preview-keep"]`);

/* ---------------------------------------------------------------- flows */

type Flow = { name: string; title: string; surfaces?: Surface[]; run: (walk: Walk, pr: number) => Promise<void> };
let prCounter = 5000;

/** What a post button or a receipt says: the goal's review box splits it over lines, a chat card says it in one. */
type Said = { box: RegExp; chat: RegExp };
const saidOn = (walk: Walk, said: Said) => walk.surface === 'goal' ? said.box : said.chat;

/** Everything unticked: the goal box has one All tick, a chat card has Select none. */
async function selectNone(walk: Walk, card: Locator) {
  await walk.click(walk.surface === 'goal' ? card.getByRole('checkbox', { name: 'Select all' }) : card.getByRole('button', { name: 'Select none' }), 'Select none');
}

async function postReview(walk: Walk, pr: number, setup: (card: Locator) => Promise<void>, label: Said, want: { event: string; comments: number; body: boolean }, receipt: Said) {
  const id = `card-${pr}`;
  const next = `next-${pr}`;
  writeSeed(placeCard(walk.surface, reviewCard(id, pr), [nextCard(next)]));
  await startServer();
  await open(walk);
  const card = await cardOf(walk, id);
  await walk.shot('card');
  await walk.noOverflow('card');
  await setup(card);
  const post = card.locator('[data-slot="ask-post-selected"]');
  await walk.text(post, saidOn(walk, label), 'the post button label');
  await walk.shot('choices made');
  await walk.click(post, 'the post button');
  await walk.text(receiptOf(walk, id), saidOn(walk, receipt), 'the receipt');
  await walk.shot('receipt');
  expectReview(pr, want);
  await nextQuestion(walk, id, next);
}

const flows: Flow[] = [
  {
    name: 'task-page-sweep', title: 'The task page: its jump pill never sits on a control', surfaces: ['manager'],
    run: async (walk) => {
      writeSeed({ goalChat: [], managerChat: [], prRuns: [] });
      threadLines = 40;
      try {
        await startServer();
      } finally {
        threadLines = 0;
      }
      await walk.page.goto(`${front.origin}/p/${OWNER}/tasks/${taskPageRun}`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await walk.page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      await walk.shot('task page');
      await walk.sweep(walk.page.locator('[data-slot="thread-row"]').last(), 'the last thread row');
    },
  },
  {
    name: 'post-comment-all', title: 'Post selected as Comment, every item and the summary',
    run: (walk, pr) => postReview(walk, pr, async (card) => {
      await walk.click(card.getByRole('radio', { name: 'Comment' }), 'Comment review state');
    }, { box: /^Comment summary \+ 5 comments$/, chat: /^Comment with summary and 5 comments/ }, { event: 'COMMENT', comments: 5, body: true }, { box: /Posted ✓ Commented on PR \d+ summary \+ 5 comments/i, chat: /Posted ✓ Commented on PR \d+ · summary \+ 5 comments/ }),
  },
  {
    name: 'post-approve-subset', title: 'Approve with a subset of the comments',
    run: (walk, pr) => postReview(walk, pr, async (card) => {
      await walk.click(card.getByRole('radio', { name: 'Approve' }), 'Approve review state');
      await walk.click(keep(card, ITEMS[1]!), `Post checkbox of ${ITEMS[1]}`);
      await walk.click(keep(card, ITEMS[3]!), `Post checkbox of ${ITEMS[3]}`);
    }, { box: /^Approve summary \+ 3 comments$/, chat: /^Approve with summary and 3 comments/ }, { event: 'APPROVE', comments: 3, body: true }, { box: /Posted ✓ Approved on PR \d+ summary \+ 3 comments/i, chat: /Posted ✓ Approved on PR \d+ · summary \+ 3 comments/ }),
  },
  {
    name: 'post-request-changes-body-skip', title: 'Request changes, every comment, summary skipped',
    run: (walk, pr) => postReview(walk, pr, async (card) => {
      await walk.click(card.getByRole('radio', { name: 'Request changes' }), 'Request changes review state');
      await walk.click(card.getByRole('checkbox', { name: 'Post review summary' }), 'the summary checkbox');
    }, { box: /^Request changes 5 comments$/, chat: /^Request changes with 5 comments/ }, { event: 'REQUEST_CHANGES', comments: 5, body: false }, { box: /Posted ✓ Requested changes on PR \d+ 5 comments/, chat: /Posted ✓ Requested changes on PR \d+ · 5 comments/ }),
  },
  {
    name: 'post-no-items-body-keep', title: 'No items (“Post items: none”), summary kept',
    run: (walk, pr) => postReview(walk, pr, async (card) => {
      await walk.click(card.getByRole('radio', { name: 'Comment' }), 'Comment review state');
      await selectNone(walk, card);
      await walk.click(card.getByRole('checkbox', { name: 'Post review summary' }), 'the summary checkbox');
    }, { box: /^Comment summary$/, chat: /^Comment with summary$/ }, { event: 'COMMENT', comments: 0, body: true }, { box: /Posted ✓ Commented on PR \d+ summary(?! \+)/i, chat: /Posted ✓ Commented on PR \d+ · summary(?! \+)/ }),
  },
  {
    name: 'approve-no-comments', title: 'Approve with no comments and no summary',
    run: (walk, pr) => postReview(walk, pr, async (card) => {
      await walk.click(card.getByRole('radio', { name: 'Approve' }), 'Approve review state');
      await selectNone(walk, card);
    }, { box: /^Approve no comments$/, chat: /^Approve, no comments$/ }, { event: 'APPROVE', comments: 0, body: false }, { box: /Posted ✓ Approved on PR \d+ View on GitHub/, chat: /Posted ✓ Approved on PR \d+(?! ·)/ }),
  },
  {
    name: 'post-blocked-empty', title: 'Comment with nothing selected explains why it cannot post',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      writeSeed(placeCard(walk.surface, reviewCard(id, pr)));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.click(card.getByRole('radio', { name: 'Request changes' }), 'Request changes review state');
      await selectNone(walk, card);
      const post = await walk.need(card.locator('[data-slot="ask-post-selected"]'), 'the post button');
      if (await post.isEnabled()) throw new Error('post is enabled with nothing selected');
      await walk.need(card.getByText(walk.surface === 'goal' ? 'Select something to post' : 'Select the review summary or a comment to submit this review.'), 'the hint saying what to select');
      await walk.shot('nothing selected');
      expectNoReview(pr);
    },
  },
  {
    name: 'post-selected-plain', title: 'Post selected on a drafts card (no review kind), one item skipped',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      writeSeed(placeCard(walk.surface, plainCard(id, pr)));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.shot('card');
      await walk.click(card.getByRole('radio', { name: 'Comment' }), 'Comment review state');
      const first = plainTemplate.ask!.preview!.items![0]!.id ?? '1';
      await walk.click(keep(card, first), `Post checkbox of ${first}`);
      await walk.text(card.locator('[data-slot="ask-post-count"]'), /4 of 5 drafts/, 'the draft count');
      await walk.shot('one skipped');
      await walk.click(card.locator('[data-slot="ask-post-selected"]'), 'Post selected');
      await walk.text(receiptOf(walk, id), walk.surface === 'goal' ? /Posted ✓ Commented on PR \d+ 4 comments/ : /Posted ✓ Commented on PR \d+ · 4 comments/, 'the receipt');
      await walk.shot('receipt');
      expectReview(pr, { event: 'COMMENT', comments: 4, body: false });
    },
  },
  {
    name: 'dont-post-plain', title: 'Don’t post on a drafts card',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      writeSeed(placeCard(walk.surface, plainCard(id, pr)));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.click(card.locator('[data-slot="ask-dont-post"]'), 'Don’t post');
      await walk.text(receiptOf(walk, id), /Discarded, nothing posted/, 'the discard receipt');
      await walk.shot('discarded');
      expectNoReview(pr);
    },
  },
  {
    name: 'discard-review', title: 'Discard a review card',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      writeSeed(placeCard(walk.surface, reviewCard(id, pr)));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      const discard = card.locator('[data-slot="ask-dont-post"]');
      // A phone keeps Discard in the review box's More actions.
      await walk.click(await discard.count() ? discard : (await reviewActions(walk, card)).locator('[data-slot="ask-dont-post"]'), 'Discard');
      await walk.text(receiptOf(walk, id), /Discarded, nothing posted/, 'the discard receipt');
      await walk.shot('discarded');
      expectNoReview(pr);
    },
  },
  ...(['merged', 'closed'] as const).map((state): Flow => ({
    name: `discard-pr-${state}`, title: `Discard on top of a card whose PR was ${state}`,
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      forge.states[pr] = state;
      writeSeed(placeCard(walk.surface, reviewCard(id, pr, { ask: { prEnded: { state } } })));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.text(card.locator('[data-slot="ask-pr-ended"]'), state === 'merged' ? /PR merged/ : /PR closed/, 'the PR ended row');
      await walk.shot(`pr ${state}`);
      await walk.click(card.locator('[data-slot="ask-pr-ended-discard"]'), 'Discard on the PR ended row');
      await walk.text(receiptOf(walk, id), /Discarded, nothing posted/, 'the discard receipt');
      await walk.shot('discarded');
      expectNoReview(pr);
    },
  })),
  {
    name: 'rereview-versions', title: 'Re-review: the card hides, v2 arrives, switch v1 ↔ v2',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      writeSeed(placeCard(walk.surface, reviewCard(id, pr)));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.click((await reviewActions(walk, card)).locator('[data-slot="ask-rereview"]'), 'Re-review');
      await walk.page.waitForTimeout(600);
      const error = card.locator('[data-slot="ask-rereview-error"]');
      if (await error.count()) throw new Error(`Re-review failed on the card: ${await error.innerText()}`);
      await walk.shot('re-review asked');
      await walk.needGone(walk.page.locator(walk.surface === 'goal' ? `[data-slot="goal-reply"][data-decision="${id}"]` : `#decision-${id} [data-slot="ask-post-selected"]`), 'the old card after Re-review');
      // The re-ask: same card id, a new head and one more draft.
      const v2Id = `card-${pr}-v2`;
      const v2 = reviewCard(v2Id, pr, { preview: { reviewHeadSha: MOVED, summary: 'Re-reviewed at the new head: one finding resolved, one new.', items: template.ask!.preview!.items!.slice(1) } });
      forge.heads[pr] = MOVED;
      writeFileSync(ghState, JSON.stringify({ [pr]: { state: 'OPEN', head: MOVED } }));
      await appendRow(walk.surface === 'goal' ? 'goal' : 'manager', v2);
      await open(walk);
      const fresh = await cardOf(walk, v2Id);
      await walk.need(fresh.locator('[data-slot="ask-preview-versions"]'), 'the v1 · v2 switch');
      await walk.shot('v2 arrived');
      await walk.click(fresh.getByRole('button', { name: 'v1' }), 'v1');
      await walk.need(fresh.locator('[data-slot="ask-preview-older"]'), 'Earlier version · read only');
      const post = await walk.need(fresh.locator('[data-slot="ask-post-selected"]'), 'the post button');
      if (await post.isEnabled()) throw new Error('post is enabled while an earlier version is shown');
      await walk.shot('v1 read only');
      await walk.click(fresh.getByRole('button', { name: 'v2' }), 'v2');
      if (!(await post.isEnabled())) throw new Error('post stays disabled back on v2');
      await walk.shot('back on v2');
      await walk.click(post, 'the post button on v2');
      await walk.text(receiptOf(walk, v2Id), /Posted ✓/, 'the receipt');
      await walk.shot('posted v2');
      if (reviewsFor(pr).length !== 1 || reviewsFor(pr)[0]!.body.commit_id !== MOVED) throw new Error('v2 did not post once at the new head');
    },
  },
  {
    name: 'revise-notes', title: 'Revise with notes',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      writeSeed(placeCard(walk.surface, reviewCard(id, pr)));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.click(card.getByRole('button', { name: `Revise item ${ITEMS[0]}` }), `Revise on ${ITEMS[0]}`);
      const note = await walk.need(card.getByRole('textbox', { name: /revision|what should change/i }), 'the revise note field');
      await note.fill('Shorter, and link the guideline instead of quoting it.');
      await walk.shot('note written');
      await walk.click(card.locator('[data-slot="ask-preview-revise-send"]'), 'Ask for a revision');
      await walk.text(card.locator('[data-slot="ask-revising"]'), /Revising…/, 'the Revising… line');
      await walk.shot('revising');
      expectNoReview(pr);
    },
  },
  {
    name: 'replaced', title: 'A replaced card links to the newer card',
    run: async (walk, pr) => {
      const oldId = `card-${pr}-old`;
      const newId = `card-${pr}-new`;
      const older = reviewCard(oldId, pr);
      const newer = reviewCard(newId, pr, { preview: { summary: 'Updated drafts after your note.' } });
      writeSeed(walk.surface === 'goal'
        ? { goalChat: [older, newer], managerChat: [], prRuns: [] }
        : { goalChat: [], managerChat: [older, newer], prRuns: [] });
      await startServer();
      await open(walk);
      const link = walk.page.locator(`#decision-${oldId}`).getByRole('link', { name: /newer/ });
      if (walk.surface === 'goal') {
        // The goal shows the newer card only; the older one's marker in the stream points to it.
        const card = await cardOf(walk, newId);
        await walk.shot('only the newer card is asked');
        await walk.need(card, 'the newer card');
        const stale = walk.page.locator(`[data-slot="goal-reply"][data-decision="${oldId}"]`);
        if (await stale.count()) throw new Error('the replaced card is still in the reply line');
        return;
      }
      await walk.need(link, 'the link to the newer card');
      await walk.shot('replaced line');
      await walk.click(link, 'the link to the newer card');
      await assertEventually(() => walk.page.evaluate((id) => {
        const box = document.getElementById(`decision-${id}`)?.getBoundingClientRect();
        return Boolean(box && box.top < window.innerHeight && box.bottom > 0);
      }, newId)).catch(() => { throw new Error('the link did not bring the newer card into view'); });
      await walk.shot('newer card in view');
    },
  },
  {
    name: 'moved-head', title: 'The PR head moved after the review',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      forge.heads[pr] = MOVED;
      writeSeed(placeCard(walk.surface, reviewCard(id, pr)));
      writeFileSync(ghState, JSON.stringify({ [pr]: { state: 'OPEN', head: MOVED } }));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.need(card.locator('[data-slot="ask-review-stale-head"]'), 'the “head moved” line in the footer');
      await walk.shot('head moved line');
      const actions = await reviewActions(walk, card);
      const rereview = actions.locator('[data-slot="ask-rereview"]');
      if (actions === card) await walk.sweep(rereview, 'Re-review');
      else {
        await walk.need(rereview, 'Re-review in More actions');
        await walk.page.keyboard.press('Escape');
        await actions.waitFor({ state: 'hidden' });
      }
      await walk.click(card.locator('[data-slot="ask-post-selected"]'), 'the post button');
      await walk.need(receiptOf(walk, id), 'the receipt');
      await walk.shot('after post at old head');
      const posted = reviewsFor(pr);
      if (posted.length > 1) throw new Error('posted twice');
      if (posted.length === 1 && posted[0]!.body.commit_id !== HEAD) throw new Error('posted to a commit the user did not review');
    },
  },
  {
    name: 'restart-mid-card', title: 'The server restarts while the card is open',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      writeSeed(placeCard(walk.surface, reviewCard(id, pr)));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.click(card.getByRole('radio', { name: 'Approve' }), 'Approve review state');
      await walk.click(keep(card, ITEMS[2]!), `Post checkbox of ${ITEMS[2]}`);
      await stopServer();
      await walk.click(card.locator('[data-slot="ask-post-selected"]'), 'the post button while the server is down');
      const alert = await walk.need(card.getByRole('alert'), 'a readable error while the server is down');
      const said = await alert.innerText();
      if (!/cezar|cockpit|server|reach|connect|offline/i.test(said)) throw new Error(`error while down is not readable: “${said}”`);
      await walk.shot('server down error');
      // The tab stays open across a server restart; picks live for the tab (#1247), a reload starts fresh.
      await startServer();
      await walk.text(card.locator('[data-slot="ask-post-selected"]'), walk.surface === 'goal' ? /^Approve summary \+ 4 comments$/ : /^Approve with summary and 4 comments/, 'choices kept across the restart');
      await walk.shot('after restart, choices kept');
      await walk.click(card.locator('[data-slot="ask-post-selected"]'), 'the post button after restart');
      await walk.text(receiptOf(walk, id), /Posted ✓ Approved/, 'the receipt');
      await walk.shot('posted after restart');
      expectReview(pr, { event: 'APPROVE', comments: 4, body: true });
    },
  },
  {
    name: 'failed-post-retry', title: 'A failed post (GitHub unavailable), then Post again',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      writeSeed(placeCard(walk.surface, reviewCard(id, pr)));
      await startServer();
      forge.failReads[pr] = 3;
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.click(card.locator('[data-slot="ask-post-selected"]'), 'the post button');
      const receipt = receiptOf(walk, id);
      await walk.text(receipt, /Review not posted.*temporarily unavailable/, 'the failed receipt');
      await walk.shot('failed');
      expectNoReview(pr);
      // Double tap on Post again must not post twice. The goal's box keeps it in its footer.
      const retry = await walk.need((walk.surface === 'goal' ? card : receipt).getByRole('button', { name: 'Post again' }), 'Post again on the failed receipt');
      await retry.dblclick();
      await walk.text(receipt, /Posted ✓/, 'the receipt after Post again');
      await walk.shot('posted after retry');
      if (reviewsFor(pr).length !== 1) throw new Error(`Retry posted ${reviewsFor(pr).length} reviews`);
    },
  },
  {
    name: 'failed-post-redo', title: 'A failed post on a moved head, then Redo review',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      forge.heads[pr] = MOVED;
      forge.failPost[pr] = 1;
      writeSeed(placeCard(walk.surface, reviewCard(id, pr)));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.click(card.locator('[data-slot="ask-post-selected"]'), 'the post button');
      const failed = walk.page.locator(`[data-slot="goal-review-receipt"][data-message-id="${id}"], #decision-${id} [role="alert"]`);
      await walk.need(failed, 'the failure');
      await walk.shot('failed on moved head');
      const redo = walk.page.getByRole('button', { name: /Redo review/ });
      await walk.click(redo, 'Redo review');
      await walk.page.waitForTimeout(800);
      await walk.shot('after redo');
      const stuck = await walk.page.locator('[role="alert"]').allInnerTexts();
      if (stuck.some((text) => /not found|no agent|failed to fetch/i.test(text))) throw new Error(`Redo review ended in “${stuck.join(' | ')}”`);
      expectNoReview(pr);
    },
  },
  {
    name: 'stale-comments-revise', title: 'A selected comment no longer matches the diff: nothing posts, Revise, then post the new drafts',
    run: async (walk, pr) => {
      const id = `card-${pr}`;
      const stale = template.ask!.preview!.items![0]!;
      // The diff at the current head ends above the draft's line, so the draft no longer resolves.
      forge.patches[pr] = { [stale.file!]: `@@ -1,1 +1,1 @@\n-old\n+new` };
      pinnedPrs.add(pr);
      writeSeed(placeCard(walk.surface, reviewCard(id, pr)));
      await startServer();
      await open(walk);
      const card = await cardOf(walk, id);
      await walk.click(card.locator('[data-slot="ask-post-selected"]'), 'the post button');
      const where = new RegExp(`${stale.file!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:${stale.line}`);
      if (walk.surface === 'goal') {
        // The goal's card itself says so: one warning, an obsolete note on the comment, Revise first; no receipt box.
        const box = walk.page.locator(`[data-slot="goal-reply"][data-decision="${id}"]`);
        const warning = await walk.need(box.locator('[data-slot="ask-preview-stale"]'), 'the stale warning in the card');
        await walk.text(warning, /Nothing was posted/, 'nothing posted');
        await walk.need(box.locator('[data-slot="ask-preview-item"][data-obsolete] [data-slot="ask-preview-item-obsolete"]'), 'the obsolete comment');
        // The location is middle-truncated on screen, so its file name is what reads whole.
        const named = new RegExp(`${stale.file!.split('/').pop()!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:${stale.line}`);
        await walk.text(box.locator('[data-slot="ask-preview-item"][data-obsolete]'), named, 'the stale item named on the card');
        if (await receiptOf(walk, id).count()) throw new Error('a separate receipt box is still shown');
        if (await box.locator('[data-slot="ask-preview-item"][data-obsolete] input[type="checkbox"]').isChecked()) throw new Error('the obsolete comment is still ticked');
        await walk.need(box.locator('[data-slot="goal-receipt-next"]'), 'Next question on the stale card');
        await walk.shot('stale comments');
        expectNoReview(pr);
        await walk.click(box.locator('[data-slot="ask-revise-stale"]'), 'Revise comments for the new changes');
        await walk.text(receiptOf(walk, id), /Review restarted at the current head/, 'the revise receipt');
      } else {
        const receipt = receiptOf(walk, id);
        await walk.text(receipt, /Comments no longer match the pull request/, 'the stale-comments receipt');
        await walk.text(receipt, where, 'the stale item named on the card');
        await walk.text(receipt, /Nothing was posted/, 'nothing posted');
        await walk.need(receipt.getByRole('button', { name: 'Edit choices' }), 'Edit choices as the secondary action');
        await walk.shot('stale comments');
        expectNoReview(pr);
        await walk.click(receipt.getByRole('button', { name: 'Revise comments for the new changes' }), 'Revise comments for the new changes');
        await walk.text(receipt, /Review restarted at the current head/, 'the revise receipt');
      }
      await walk.shot('revise asked');
      const asked = continued.find((entry) => entry.runId === runIdOf(pr));
      if (!asked || !asked.text.includes('SAME card id') || !asked.text.includes(`${stale.file}:${stale.line}`) || !asked.text.includes('Do not post anything')) {
        throw new Error(`Revise did not continue the review task with the re-review request: ${asked?.text ?? 'nothing sent'}`);
      }
      expectNoReview(pr);
      // The task re-asks on the same card id without the obsolete draft; it now posts.
      delete forge.patches[pr];
      const v2Id = `card-${pr}-v2`;
      await appendRow(walk.surface === 'goal' ? 'goal' : 'manager', reviewCard(v2Id, pr, { preview: { items: template.ask!.preview!.items!.slice(1) } }));
      await open(walk);
      const fresh = await cardOf(walk, v2Id);
      await walk.shot('revised card');
      await walk.click(fresh.locator('[data-slot="ask-post-selected"]'), 'the post button on the revised card');
      await walk.text(receiptOf(walk, v2Id), /Posted ✓/, 'the receipt');
      await walk.shot('posted revised');
      if (reviewsFor(pr).length !== 1 || reviewsFor(pr)[0]!.body.commit_id !== HEAD) throw new Error('the revised drafts did not post once at the reviewed head');
    },
  },
  ...mergeFlows(),
];

function mergeFlows(): Flow[] {
  const walkMerge = async (walk: Walk, pr: number, state: PrState, act: 'approve' | 'reject', outcome: RegExp, shotName: string) => {
    const id = `merge-${pr}`;
    writeSeed({ goalChat: [], managerChat: [mergeCard(id, pr)], prRuns: walk.surface === 'goal' ? [pr] : [] });
    writeFileSync(ghState, JSON.stringify({ [pr]: state }));
    await startServer();
    await open(walk);
    if (state.state === 'MERGED') {
      // The PR merged elsewhere: the card must not offer a merge for long, and must say why.
      await walk.page.waitForTimeout(1500);
      await walk.shot('opened');
      const settled = walk.surface === 'goal'
        ? walk.page.locator(`[data-slot="goal-merge-outcome"][data-decision="${id}"]`)
        : walk.page.locator(`#decision-${id} [data-slot="manager-action-outcome"]`);
      await walk.text(settled, outcome, 'the already-merged outcome');
      await walk.shot(shotName);
      return;
    }
    const card = walk.surface === 'goal' ? await cardOf(walk, id) : await walk.need(walk.page.locator(`#decision-${id}`), 'the merge card');
    await walk.shot('proposal');
    await walk.noOverflow('merge card');
    const approve = walk.surface === 'goal' ? card.locator('[data-slot="goal-merge-approve"]') : card.getByRole('button', { name: /^Merge$/ });
    const reject = walk.surface === 'goal' ? card.locator('[data-slot="goal-merge-reject"]') : card.getByRole('button', { name: 'Don’t merge' });
    await walk.click(act === 'approve' ? approve : reject, act === 'approve' ? 'Approve and merge' : 'Don’t merge');
    if (act === 'approve' && state.merge === 'fail') {
      const error = walk.surface === 'goal'
        ? walk.page.locator(`[data-slot="goal-merge-outcome"][data-decision="${id}"], [data-slot="goal-merge-error"]`)
        : walk.page.locator(`#decision-${id} [data-slot="manager-action-outcome"], #decision-${id} [data-slot="manager-action-refusal"]`);
      await walk.text(error, outcome, 'the merge failure');
      await walk.shot(shotName);
      return;
    }
    const settled = walk.surface === 'goal'
      ? walk.page.locator(`[data-slot="goal-merge-outcome"][data-decision="${id}"]`)
      : walk.page.locator(`#decision-${id} [data-slot="manager-action-outcome"]`);
    await walk.text(settled, outcome, 'the merge outcome');
    if (walk.surface === 'goal') await walk.needGone(walk.page.locator(`[data-slot="goal-reply"][data-decision="${id}"]`), 'the merge question after deciding');
    await walk.shot(shotName);
  };
  const merges: Array<[string, string, PrState, 'approve' | 'reject', RegExp, string]> = [
    ['merge-approve', 'Merge proposal: approve and merge', { state: 'OPEN', head: MERGE_HEAD, merge: 'ok' }, 'approve', /Merged/, 'merged'],
    ['merge-decline', 'Merge proposal: Don’t merge', { state: 'OPEN', head: MERGE_HEAD }, 'reject', /not to merge|Rejected/, 'declined'],
    ['merge-fail', 'Merge proposal: a failing merge', { state: 'OPEN', head: MERGE_HEAD, merge: 'fail' }, 'approve', /not mergeable/, 'failed'],
    ['merge-already', 'Merge proposal: the PR is already merged', { state: 'MERGED', head: MERGE_HEAD }, 'approve', /already merged/i, 'already merged'],
  ];
  return merges.map(([name, title, state, act, outcome, shotName]) => ({
    name, title, run: (walk: Walk, pr: number) => walkMerge(walk, pr, state, act, outcome, shotName),
  }));
}

/* ---------------------------------------------------------------- main */

async function main() {
  // WALK_RESUME keeps the phase's finished walks and runs only the rest (a cockpit restart kills long runs).
  const done = new Set<string>();
  const log = join(shotsDir, 'steps.json');
  if (process.env.WALK_RESUME && existsSync(log)) {
    const kept = JSON.parse(readFileSync(log, 'utf8')) as { steps: Step[]; failures: string[]; walked?: string[] };
    steps.push(...kept.steps);
    failures.push(...kept.failures);
    for (const walked of kept.walked ?? []) done.add(walked);
  } else {
    rmSync(shotsDir, { recursive: true, force: true });
  }
  mkdirSync(shotsDir, { recursive: true });
  const saveLog = () => writeFileSync(log, JSON.stringify({ steps, failures, walked: [...done], flows: flows.map(({ name, title }) => ({ name, title })) }, null, 2));
  resetFakes();
  writeSeed({ goalChat: [], managerChat: [], prRuns: [] });

  const buildDir = join(dir, 'preview');
  await build({ logLevel: 'error', configFile: resolve('packages/web/vite.config.ts'), build: { outDir: buildDir, emptyOutDir: true } });
  const preview = await servePreview({ logLevel: 'error', configFile: resolve('packages/web/vite.config.ts'), build: { outDir: buildDir }, preview: { host, port: 0, open: false } });
  const staticOrigin = `http://${host}:${(preview.httpServer.address() as AddressInfo).port}`;
  const proxy = serve({
    hostname: host, port: 0,
    fetch: async (req) => {
      const url = new URL(req.url);
      const path = `${url.pathname}${url.search}`;
      if (!url.pathname.startsWith('/api/')) {
        const response = await fetch(new URL(path, staticOrigin), { redirect: 'manual', signal: AbortSignal.timeout(12_000) });
        const headers = new Headers(response.headers);
        headers.delete('content-encoding'); headers.delete('content-length'); headers.delete('transfer-encoding');
        return new Response(response.body, { status: response.status, headers });
      }
      if (url.pathname.endsWith('/ws')) return new Response(null, { status: 503 });
      if (!current) return new Response(null, { status: 502 });
      const headers = new Headers(req.headers);
      headers.set('origin', current.backend);
      headers.set('host', new URL(current.backend).host);
      try {
        return await fetch(`${current.backend}${path}`, { method: req.method, headers, ...(req.body ? { body: req.body, duplex: 'half' } : {}) } as RequestInit);
      } catch {
        return new Response(null, { status: 502 });
      }
    },
  });
  if (!proxy.listening) await once(proxy, 'listening');
  front.origin = `http://${host}:${(proxy.address() as AddressInfo).port}`;

  const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--use-mock-keychain'] });
  try {
    for (const flow of flows) {
      if (only && !only.includes(flow.name)) continue;
      for (const surface of flow.surfaces ?? surfacesWanted) {
        if (!surfacesWanted.includes(surface)) continue;
        for (const size of sizes) {
          const pr = ++prCounter;
          const id = `${flow.name} · ${surface} · ${size.width}x${size.height}`;
          if (done.has(id)) continue;
          resetFakes();
          const context = await browser.newContext({ viewport: size, isMobile: size.width < 500, hasTouch: size.width < 500, serviceWorkers: 'block' });
          context.setDefaultTimeout(15_000);
          await context.routeWebSocket('**/*', (socket) => socket.close());
          await context.route('**/*', (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== front.origin) return route.abort();
            // The server is down: the browser's connection is refused.
            if (!current && url.pathname.startsWith('/api/')) return route.abort('connectionrefused');
            return route.continue();
          });
          await context.addInitScript((value) => localStorage.setItem('cez-view', value), view);
          const page = await context.newPage();
          const walk = new Walk(page, flow.name, surface, size);
          try {
            await flow.run(walk, pr);
          } catch (error) {
            const note = error instanceof Error ? error.message : String(error);
            failures.push(`${flow.name} · ${surface} · ${walk.tag}: ${note}`);
            await walk.shot('FAILED', note).catch(() => undefined);
            steps[steps.length - 1]!.ok = false;
          } finally {
            await context.close();
            await stopServer();
          }
          console.log(`${failures.some((line) => line.startsWith(`${flow.name} · ${surface} · ${walk.tag}`)) ? 'FAIL' : 'ok  '} ${flow.name} · ${surface} · ${walk.tag}`);
          done.add(id);
          saveLog();
        }
      }
    }
  } finally {
    await browser.close();
    if ('closeAllConnections' in proxy) proxy.closeAllConnections();
    proxy.close();
    if ('closeAllConnections' in preview.httpServer) preview.httpServer.closeAllConnections();
    preview.httpServer.close();
  }
  saveLog();
  writeFileSync(join(artifacts, 'walkthrough.html'), renderHtml());
  if (failures.length) {
    console.error(`\n${failures.length} failing walk(s):\n${failures.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log(`Walkthrough clean: ${steps.length} shots in ${shotsDir}`);
  }
}

type PhaseLog = { steps: Step[]; failures: string[]; flows: Array<{ name: string; title: string }> };
function renderHtml(): string {
  const read = (name: string): PhaseLog | undefined => {
    const path = join(artifacts, name, 'steps.json');
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as PhaseLog : undefined;
  };
  const before = read('before');
  const after = read('after');
  const titles = new Map([...(before?.flows ?? []), ...(after?.flows ?? [])].map((flow) => [flow.name, flow.title]));
  const esc = (text: string) => text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
  const strip = (log: PhaseLog | undefined, phaseName: string, flow: string, surface: string, size: string) => {
    const shots = log?.steps.filter((step) => step.flow === flow && step.surface === surface && step.size === size) ?? [];
    if (!shots.length) return `<div class="strip empty">${phaseName}: not walked</div>`;
    return `<div class="strip"><b>${phaseName}</b>${shots.map((step) => `<figure class="${step.ok ? '' : 'bad'}"><img loading="lazy" src="${phaseName}/${step.file}" class="${size.startsWith('390') ? 'phone' : ''}"><figcaption>${esc(step.step)}${step.note ? `<br><i>${esc(step.note)}</i>` : ''}</figcaption></figure>`).join('')}</div>`;
  };
  const sections = [...titles.entries()].map(([flow, title]) => {
    const combos = [...new Set([...(before?.steps ?? []), ...(after?.steps ?? [])].filter((step) => step.flow === flow).map((step) => `${step.surface}|${step.size}`))];
    return `<section id="${flow}"><h2>${esc(title)} <code>${flow}</code></h2>${combos.map((combo) => {
      const [surface, size] = combo.split('|') as [string, string];
      return `<h3>${surface} · ${size}</h3>${strip(before, 'before', flow, surface, size)}${strip(after, 'after', flow, surface, size)}`;
    }).join('')}</section>`;
  }).join('\n');
  const failed = (log: PhaseLog | undefined, name: string) => log ? `<p><b>${name}:</b> ${log.failures.length ? `${log.failures.length} failing walks<ul>${log.failures.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : 'every walk passed'}</p>` : '';
  return `<!doctype html><meta charset="utf-8"><title>Publish and merge cards — every flow</title>
<style>
body{font:14px/1.45 system-ui;background:#111;color:#ddd;margin:24px}
h2{margin-top:36px;border-top:1px solid #333;padding-top:16px}h3{margin:14px 0 4px;color:#9cf;font-size:13px}
.strip{display:flex;gap:10px;overflow-x:auto;padding:6px 0;align-items:flex-start}.strip>b{writing-mode:vertical-rl;transform:rotate(180deg);color:#888}
.strip.empty{color:#666}figure{margin:0;flex:none}figure.bad img{outline:3px solid #e44}
img{width:480px;border:1px solid #333}img.phone{width:220px}figcaption{font-size:12px;color:#aaa;max-width:480px}
nav a{margin-right:10px;color:#9cf}code{color:#9cf}
</style>
<h1>Publish and merge cards — every flow, before and after</h1>
<p>Sandbox copy of the stored goals with synthetic cards; fake forge and fake <code>gh</code> (nothing reaches GitHub). Surfaces: goal reply line (stacked), workspace chat and manager chat (inline). Viewports 1440×900 and 390×844. A missing control fails the walk (red outline).</p>
${failed(before, 'Before')}${failed(after, 'After')}
<nav>${[...titles.keys()].map((flow) => `<a href="#${flow}">${flow}</a>`).join('')}</nav>
${sections}
`;
}

try {
  await main();
} finally {
  await stopServer();
  if (process.env.WALK_KEEP) console.log(`kept ${dir}`);
  else rmSync(dir, { recursive: true, force: true });
}
assert.ok(true);
