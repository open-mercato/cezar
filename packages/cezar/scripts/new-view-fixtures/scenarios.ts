// Scenario data for the new-view fixture seeder (.ai/specs/2026-11-26-manager-workspace/FIXTURES.md).
import { randomUUID } from 'node:crypto';
import type { RunRecord } from '../../src/runs/store.ts';
import {
  D,
  H,
  ago,
  buildRun,
  type AutomationSpec,
  type FixtureProject,
  type GoalSpec,
  type ManagerSpec,
  type MessageSpec,
  type TaskSpec,
} from './write.ts';

export const PROJECT_NAMES = ['storefront', 'orders-api', 'mobile-app', 'docs-site'] as const;
/** The project the dev script boots on: it holds only settled states, because boot recovery
 *  revives or fails the live runs of the boot project (the others are read cold). */
export const BOOT_PROJECT = 'docs-site';

const REPO: Record<string, string> = {
  storefront: 'acme/storefront',
  'orders-api': 'acme/orders-api',
  'mobile-app': 'acme/mobile-app',
  'docs-site': 'acme/docs-site',
};
const prUrl = (project: string, n: number) => `https://github.com/${REPO[project]}/pull/${n}`;

const DELIVERY = { id: 'delivery', name: 'Delivery' };
const MOBILE = { id: 'mobile', name: 'Mobile app' };
const REVIEWS = { id: 'reviews', name: 'Reviews' };
const DOCS = { id: 'docs', name: 'Docs site' };

// ---- tasks ------------------------------------------------------------------------------------

const pr = (project: string, number: number) => ({ number, repo: REPO[project]! });

export const TASKS: TaskSpec[] = [
  // storefront: the live states (read cold, so they stay as seeded)
  { key: 'checkout-api', project: 'storefront', title: 'Wire checkout v2 to the payments API', variant: 'running', age: 18, startedByManager: DELIVERY },
  { key: 'checkout-ci', project: 'storefront', title: 'Fix flaky checkout e2e on CI', variant: 'monitoring', age: 95, pr: pr('storefront', 214), costUsd: 1.12 },
  { key: 'checkout-copy', project: 'storefront', title: 'Checkout error messages: pick a tone', variant: 'waiting-answer', age: 3 * H, costUsd: 0.38 },
  { key: 'checkout-summary', project: 'storefront', title: 'Checkout v2 summary step', variant: 'review', age: 6 * H, pr: pr('storefront', 212), costUsd: 2.4 },
  { key: 'checkout-vat', project: 'storefront', title: 'Add VAT breakdown to the order summary', variant: 'queued', age: 4 },
  { key: 'cart-rounding', project: 'storefront', title: 'Fix cart total rounding for 3-decimal currencies', variant: 'done', age: 5 * D, pr: pr('storefront', 198), costUsd: 0.9 },
  { key: 'playwright-bump', project: 'storefront', title: 'Bump Playwright to 1.52', variant: 'failed', age: 9 * H, error: 'check step `npm run test:e2e` failed: 3 specs timed out', costUsd: 0.7 },
  { key: 'image-loader', project: 'storefront', title: 'Refactor the product image loader', variant: 'usage-limit', age: 2 * H, costUsd: 1.6 },
  { key: 'nightly-1', project: 'storefront', title: 'Nightly e2e: all green', variant: 'done', age: 10 * H, automation: { id: 'nightly-e2e', kind: 'schedule' }, costUsd: 0.3 },
  { key: 'nightly-2', project: 'storefront', title: 'Nightly e2e: 2 checkout specs failing', variant: 'failed', age: 34 * H, automation: { id: 'nightly-e2e', kind: 'schedule' }, error: 'check step `npm run test:e2e` failed: 2 specs failing', costUsd: 0.3 },
  // orders-api
  { key: 'pg-migrate', project: 'orders-api', title: 'Migrate the orders schema to Postgres 16', variant: 'idle-closed', age: 9 * D, costUsd: 3.1 },
  { key: 'pg-bench', project: 'orders-api', title: 'Benchmark Postgres 16 query plans', variant: 'cancelled', age: 4 * D + 3 * H },
  { key: 'refunds', project: 'orders-api', title: 'Partial refunds endpoint', variant: 'review', age: 26 * H, pr: pr('orders-api', 88), costUsd: 1.9 },
  { key: 'webhook-retry', project: 'orders-api', title: 'Retry policy for outgoing webhooks', variant: 'failed-awaiting-answer', age: 7 * H, costUsd: 0.6 },
  { key: 'review-87', project: 'orders-api', title: 'Review PR #87: idempotency keys', variant: 'done', age: 2 * D, automation: { id: 'review-prs', kind: 'github', githubUrl: prUrl('orders-api', 87) }, costUsd: 0.5 },
  { key: 'review-90', project: 'orders-api', title: 'Review PR #90: rate-limit headers', variant: 'failed', age: 20 * H, automation: { id: 'review-prs', kind: 'github', githubUrl: prUrl('orders-api', 90) }, error: 'the PR head could not be checked out: branch was force-pushed', costUsd: 0.2 },
  { key: 'auth-review', project: 'orders-api', title: 'Security review: token refresh flow', variant: 'done', age: 8 * D, pr: pr('orders-api', 79), costUsd: 2.2 },
  // Workspace-page hints (hint-say): loose search tasks, a second topic in Keep main green, Other work.
  { key: 'search-exact', project: 'storefront', title: 'Boost exact matches in product search', variant: 'done', age: 3 * D, costUsd: 0.6 },
  { key: 'search-stock', project: 'storefront', title: 'Rank in-stock products first in search', variant: 'done', age: 2 * D, costUsd: 0.5 },
  { key: 'search-sizes', project: 'storefront', title: 'Search: synonyms for sizes', variant: 'done', age: 26 * H, costUsd: 0.4 },
  // A task that landed in the wrong goal (split-task): started from Ship checkout v2, reads like Keep main green.
  { key: 'nightly-retry', project: 'storefront', title: 'Retry the nightly e2e when CI fails on main', variant: 'done', age: 5 * H, costUsd: 0.3 },
  { key: 'ci-cache', project: 'storefront', title: 'Cache node_modules in CI', variant: 'done', age: 4 * D, costUsd: 0.3 },
  { key: 'ci-shards', project: 'storefront', title: 'Split the e2e suite into four CI shards', variant: 'done', age: 3 * D, costUsd: 0.9 },
  { key: 'ci-time', project: 'storefront', title: 'Measure CI time per job', variant: 'done', age: 2 * D, costUsd: 0.2 },
  { key: 'export-oom', project: 'orders-api', title: 'Export worker runs out of memory on big months', variant: 'done', age: 6 * D, costUsd: 0.7 },
  { key: 'export-heap', project: 'orders-api', title: 'Cap the export worker heap at 512 MB', variant: 'done', age: 5 * D, costUsd: 0.4 },
  { key: 'export-profile', project: 'orders-api', title: 'Profile memory in the export worker', variant: 'done', age: 5 * D, costUsd: 0.5 },
  { key: 'export-rename', project: 'orders-api', title: 'Rename the order export job', variant: 'done', age: 7 * D, costUsd: 0.1 },
  // mobile-app
  { key: 'release-notes', project: 'mobile-app', title: 'Draft the 3.4 release notes', variant: 'running', age: 9, startedByManager: MOBILE },
  { key: 'ios-warnings', project: 'mobile-app', title: 'Fix iOS 18 build warnings', variant: 'review', age: 30 * H, pr: pr('mobile-app', 341), costUsd: 1.3 },
  { key: 'store-shots', project: 'mobile-app', title: 'Regenerate App Store screenshots', variant: 'queued', age: 2 },
  { key: 'android-resume', project: 'mobile-app', title: 'Android crash on resume from background', variant: 'waiting-answer', age: 50, costUsd: 0.8 },
  { key: 'dark-mode', project: 'mobile-app', title: 'Dark mode for the settings screens', variant: 'done', age: 12 * D, pr: pr('mobile-app', 322), costUsd: 2.8 },
  { key: 'tablet', project: 'mobile-app', title: 'Two-pane tablet layout', variant: 'done', age: 9 * D, pr: pr('mobile-app', 330), costUsd: 3.4 },
  { key: 'crash-1', project: 'mobile-app', title: 'Triage crash: NullPointerException in CartFragment', variant: 'done', age: 3 * D, automation: { id: 'crash-triage', kind: 'github', githubUrl: 'https://github.com/acme/mobile-app/issues/351' }, costUsd: 0.4 },
  { key: 'offline-queue', project: 'mobile-app', title: 'Offline queue for analytics events', variant: 'idle-closed', age: 8 * D, costUsd: 1.1 },
  // docs-site (boot project: settled states only)
  { key: 'getting-started', project: 'docs-site', title: 'Rewrite the getting-started guide', variant: 'review', age: 20 * H, pr: pr('docs-site', 57), costUsd: 1.0 },
  { key: 'api-reference', project: 'docs-site', title: 'Generate the API reference from OpenAPI', variant: 'done', age: 6 * D, pr: pr('docs-site', 52), costUsd: 1.7 },
  // Finished over a month ago: the migration sort puts them, unread, in Earlier work (prototype sort-list).
  { key: 'old-logo', project: 'storefront', title: 'Swap in the new logo', variant: 'done', age: 41 * D, costUsd: 0.2 },
  { key: 'old-node', project: 'orders-api', title: 'Upgrade to Node 22', variant: 'done', age: 55 * D, costUsd: 0.8 },
  { key: 'old-icons', project: 'mobile-app', title: 'Replace the app icons', variant: 'done', age: 63 * D, costUsd: 0.3 },
  { key: 'broken-links', project: 'docs-site', title: 'Fix broken links in /guides', variant: 'failed', age: 2 * D, error: 'check step `npm run check:links` failed: 14 broken links', costUsd: 0.3 },
  { key: 'docsearch', project: 'docs-site', title: 'Try Algolia DocSearch', variant: 'cancelled', age: 3 * D },
  { key: 'setup-video', project: 'docs-site', title: 'Embed the setup video', variant: 'idle-closed', age: 10 * D, costUsd: 0.2 },
];

export type RunIds = Record<string, { project: string; runId: string }>;

export function buildRuns(projects: Record<string, FixtureProject>): { byProject: Record<string, RunRecord[]>; ids: RunIds } {
  const byProject: Record<string, RunRecord[]> = {};
  const ids: RunIds = {};
  for (const spec of TASKS) {
    const project = projects[spec.project]!;
    const runId = randomUUID();
    ids[spec.key] = { project: project.id, runId };
    (byProject[spec.project] ??= []).push(buildRun(spec, runId));
  }
  return { byProject, ids };
}

const taskCard = (ids: RunIds, key: string) => `[[task:${ids[key]!.project}/${ids[key]!.runId}]]`;
const prCard = (project: string, n: number) => `[[pr:${project}/${n}]]`;

// ---- automations ------------------------------------------------------------------------------

const scheduleDef = (id: string, name: string, schedule: Record<string, unknown>, enabled: boolean, prompt: string, report?: string) => ({
  id,
  revision: 1,
  name,
  enabled,
  kind: 'schedule',
  schedule,
  task: { prompt, workflow: 'quick-task' },
  ...(report ? { report: { managerId: report, mode: 'post-result' } } : {}),
  createdAt: ago(20 * D),
  updatedAt: ago(20 * D),
});

const githubDef = (id: string, name: string, events: string[], enabled: boolean, prompt: string, filters: Record<string, unknown> = {}, report?: string) => ({
  id,
  revision: 1,
  name,
  enabled,
  kind: 'github',
  events,
  intervalSeconds: 300,
  filters,
  task: { prompt, workflow: 'quick-task' },
  ...(report ? { report: { managerId: report, mode: 'notify-on-failure' } } : {}),
  createdAt: ago(15 * D),
  updatedAt: ago(15 * D),
});

/** Which automations each scenario seeds, per project. `existing` takes four of them. */
export function buildAutomations(ids: RunIds, scenario: 'full' | 'existing'): Record<string, AutomationSpec[]> {
  const nightly: AutomationSpec = {
    definition: scheduleDef('nightly-e2e', 'Nightly e2e', { type: 'daily', hour: 2, minute: 0 }, true, 'Run the full e2e suite on main and report failures.', 'delivery'),
    state: { baselineAt: ago(20 * D), lastRunAt: ago(10 * H), nextRunAt: ago(-14 * H), consecutiveFailures: 0 },
    logs: [
      { age: 4 * D + 10 * H, result: 'launched', reason: 'scheduled' },
      { age: 3 * D + 10 * H, result: 'skipped', reason: 'Skipped: the previous night\'s run was still going' },
      { age: 2 * D + 10 * H, result: 'failed', reason: 'Could not start the task: the base branch failed to fetch' },
      { age: 34 * H, result: 'launched', runId: ids['nightly-2']!.runId },
      { age: 10 * H, result: 'launched', runId: ids['nightly-1']!.runId },
    ],
  };
  const triage: AutomationSpec = {
    definition: githubDef('triage-issues', 'Triage new issues', ['issue.opened'], false, 'Label the issue, find a likely owner and reply with next steps.'),
    logs: [{ age: 6 * D, result: 'manual', reason: 'Run by hand from the automation page' }],
  };
  const reviewPrs: AutomationSpec = {
    definition: githubDef('review-prs', 'Review new pull requests', ['pull_request.opened'], true, 'Review the pull request and leave one summary comment.', {}, 'reviews'),
    state: { baselineAt: ago(15 * D), nextCheckAt: ago(-4), lastSuccessAt: ago(1), consecutiveFailures: 0 },
    logs: [
      { age: 2 * D, result: 'launched', runId: ids['review-87']!.runId, github: { number: 87, title: 'Idempotency keys for POST /orders', url: prUrl('orders-api', 87) } },
      { age: 36 * H, result: 'no-match', reason: 'No new pull requests' },
      { age: 30 * H, result: 'rate-limited', reason: 'GitHub rate limit reached; next check after the reset' },
      { age: 20 * H, result: 'launched', runId: ids['review-90']!.runId, github: { number: 90, title: 'Rate-limit headers on every response', url: prUrl('orders-api', 90) } },
      { age: 8 * H, result: 'skipped', reason: 'Cancelled: PR #91 was closed before the review started', github: { number: 91, title: 'WIP: experiment', url: prUrl('orders-api', 91) } },
      { age: 3 * H, result: 'error', reason: 'gh: HTTP 502 from api.github.com' },
    ],
  };
  const crash: AutomationSpec = {
    definition: githubDef('crash-triage', 'Crash triage', ['issue.opened'], true, 'Reproduce the crash from the report, find the cause and propose a fix.', { anyLabels: ['crash'] }, 'mobile'),
    state: { baselineAt: ago(15 * D), nextCheckAt: ago(-2), lastSuccessAt: ago(3), consecutiveFailures: 0 },
    logs: [
      { age: 3 * D, result: 'launched', runId: ids['crash-1']!.runId, github: { number: 351, title: 'Crash in CartFragment after rotation', url: 'https://github.com/acme/mobile-app/issues/351' } },
      { age: 2 * D, result: 'failed', reason: 'Could not start the task: the issue body was empty' },
      { age: 26 * H, result: 'skipped', reason: 'Cancelled: issue #356 was a duplicate of #351' },
    ],
  };
  const linkCheck: AutomationSpec = {
    definition: scheduleDef('link-check', 'Nightly link check', { type: 'daily', hour: 3, minute: 30 }, true, 'Check every docs page for broken links and open a fix task.'),
    state: { baselineAt: ago(10 * D), lastRunAt: ago(9 * H), nextRunAt: ago(-15 * H), consecutiveFailures: 2 },
    logs: [
      { age: 2 * D + 9 * H, result: 'launched', runId: ids['broken-links']!.runId },
      { age: D + 9 * H, result: 'failed', reason: 'Could not start the task: the project is at its parallel-task limit' },
      { age: 9 * H, result: 'skipped', reason: 'Cancelled: the task was stopped before it started' },
    ],
  };
  const digest: AutomationSpec = {
    definition: scheduleDef('docs-digest', 'Weekly docs digest', { type: 'weekly', day: 5, hour: 16, minute: 0 }, false, 'Summarize this week\'s docs changes.'),
    logs: [],
  };
  if (scenario === 'existing') {
    return { storefront: [nightly], 'orders-api': [reviewPrs], 'mobile-app': [crash], 'docs-site': [linkCheck] };
  }
  return { storefront: [nightly, triage], 'orders-api': [reviewPrs], 'mobile-app': [crash], 'docs-site': [linkCheck, digest] };
}

// ---- workspaces (managers) --------------------------------------------------------------------

const base = (age: number) => ({ age, commands: [] as never[], streaming: false });
const say = (age: number, text: string): MessageSpec => ({ age, kind: 'user', text });
const reply = (age: number, text: string, extra: Partial<Extract<MessageSpec, { kind: 'assistant' }>> = {}): MessageSpec => ({
  ...base(age),
  kind: 'assistant',
  turn: 'chat',
  text,
  ...extra,
});
const jobTurn = (age: number, jobName: string, text: string, extra: Partial<Extract<MessageSpec, { kind: 'assistant' }>> = {}): MessageSpec => ({
  ...base(age),
  kind: 'assistant',
  turn: 'job',
  jobName,
  text,
  ...extra,
});
const notice = (age: number, text: string): MessageSpec => ({ age, kind: 'notice', text });

const managerBase = {
  avatar: 0,
  runner: 'claude',
  cronMinutes: 0 as const,
  followUp: true,
};

export function buildManagers(ids: RunIds, projects: Record<string, FixtureProject>, scenario: 'full' | 'existing'): ManagerSpec[] {
  const p = (name: string) => projects[name]!.id;
  const delivery: ManagerSpec = {
    manager: {
      ...managerBase,
      id: 'delivery',
      name: 'Delivery',
      mascot: 'builder',
      avatar: 3,
      instructions: 'Keep checkout and orders moving. Propose merges when CI is green; ask before anything touching payments.',
      projects: [p('storefront'), p('orders-api')],
      backups: [{ runner: 'codex' }],
      mergeProposals: 'card',
      jobs: [
        { id: 'morning-sweep', name: 'Morning PR sweep', prompt: 'List open PRs in storefront and orders-api, flag stale ones and failing CI.', everyMinutes: 1440, enabled: true, lastRunAt: ago(5 * H) },
        { id: 'dependency-check', name: 'Dependency check', prompt: 'Check for outdated dependencies with security advisories.', everyMinutes: 10_080, enabled: false, lastRunAt: ago(9 * D) },
        ...(scenario === 'full'
          ? [{ id: 'replica-lag', name: 'Replica lag check', prompt: 'Check the Postgres 16 replica lag on staging.', everyMinutes: 240, enabled: false, lastRunAt: ago(4 * D) }]
          : []),
      ],
      age: 30 * D,
    },
    memory: [
      { key: 'merge-policy', kind: 'preference', text: 'Squash-merge only, and only after CI is green.', age: 20 * D },
      { key: 'payments-owner', kind: 'pointer', text: 'Payments questions go to Ola (payments team).', age: 12 * D },
      { key: 'no-friday-deploys', kind: 'decision', text: 'No storefront deploys on Fridays.', why: 'Weekend on-call is thin', age: 6 * D, source: 'manager' },
    ],
    messages: [
      say(26 * H, 'Morning, where are we with checkout v2?'),
      reply(26 * H - 1, `Three pieces are moving:\n\n- ${taskCard(ids, 'checkout-summary')} is ready for your review.\n- ${taskCard(ids, 'checkout-ci')} is watching CI.\n- ${taskCard(ids, 'refunds')} waits on review in orders-api.`),
      notice(25 * H, 'Connected to storefront and orders-api'),
      jobTurn(29 * H, 'Morning PR sweep', `Two PRs are older than three days: ${prCard(p('storefront'), 205)} and ${prCard(p('orders-api'), 84)}. CI is green on main.`),
      jobTurn(5 * H, 'Morning PR sweep', 'The sweep could not list pull requests.', { error: 'gh: API rate limit exceeded for this token' }),
      jobTurn(4 * D, 'Dependency check', 'Stopped before it finished.', { stopped: true }),
      jobTurn(2 * D, 'Morning PR sweep', `All clear: no stale PRs, main is green.`),
      {
        ...base(3 * H),
        kind: 'assistant',
        turn: 'job',
        jobName: 'Nightly e2e',
        text: `Nightly e2e failed on main: ${taskCard(ids, 'nightly-2')}.`,
        automationReport: { projectId: p('storefront'), automationId: 'nightly-e2e', runId: ids['nightly-2']!.runId, outcome: 'failure' },
      },
      {
        ...base(2 * H),
        kind: 'notice',
        text: 'Claude reached its usage limit; Codex answers until it resets.',
        agentSwitch: {
          from: { slot: 0, runner: 'claude', profileId: 'default' },
          to: { slot: 1, runner: 'codex', profileId: 'default' },
          reason: 'usage-limit',
          until: ago(-3 * H),
        },
      },
      reply(90, `${taskCard(ids, 'checkout-copy')} needs a decision before it can carry on.`, {
        important: true,
        headline: 'Pick a tone for checkout errors',
        ask: {
          id: 'checkout-tone',
          questions: [
            {
              header: 'Error tone',
              question: 'Which tone should checkout error messages use?',
              options: [
                { label: 'Plain', description: 'Short and neutral: "Card declined. Try another card."' },
                { label: 'Friendly', description: 'Warmer, with a next step: "That card didn\'t go through, want to try another?"' },
              ],
            },
          ],
        },
        agent: { slot: 1, runner: 'codex', profileId: 'default' },
      }),
      {
        age: 60,
        kind: 'action',
        action: { type: 'merge-pr', projectId: p('storefront'), number: 212, title: 'Checkout v2 summary step', method: 'squash' },
        reason: 'CI is green and the review comments are resolved.',
        status: 'pending',
      },
      {
        age: 5 * D - 60,
        kind: 'action',
        action: { type: 'merge-pr', projectId: p('storefront'), number: 198, title: 'Fix cart total rounding', method: 'squash' },
        reason: 'Approved by two reviewers, CI green.',
        status: 'done',
        result: 'Merged #198',
      },
      {
        ...base(40),
        kind: 'assistant',
        turn: 'watch',
        text: `${taskCard(ids, 'refunds')} is ready for review.`,
        taskReport: { projectId: p('orders-api'), runId: ids['refunds']!.runId, state: 'review' },
      },
    ],
    readThrough: 6,
    state: (state) => ({
      ...state,
      chain: {
        active: { slot: 1, reason: 'usage-limit', since: ago(2 * H) },
        holds: { 'claude|default': { until: ago(-3 * H), reason: 'usage-limit', accountKey: 'claude:default' } },
      },
    }),
  };

  const mobile: ManagerSpec = {
    manager: {
      ...managerBase,
      id: 'mobile',
      name: 'Mobile app',
      mascot: 'planner',
      avatar: 7,
      instructions: 'Get 3.4 into both stores and keep crash-free sessions up.',
      projects: [p('mobile-app')],
      mergeProposals: 'chip',
      jobs: [
        { id: 'store-reviews', name: 'Store reviews digest', prompt: 'Summarize new App Store and Play reviews mentioning bugs.', everyMinutes: 1440, enabled: true, lastRunAt: ago(7 * H) },
        { id: 'beta-feedback', name: 'TestFlight feedback', prompt: 'Collect TestFlight feedback for the current beta.', everyMinutes: 720, enabled: false },
      ],
      age: 21 * D,
    },
    memory: [
      { key: 'release-train', kind: 'decision', text: 'Release trains leave every second Tuesday.', age: 15 * D },
      { key: 'crash-tool', kind: 'pointer', text: 'Crash reports live in Sentry, project mobile-prod.', age: 10 * D },
    ],
    messages: [
      say(2 * D, 'Can you start on the 3.4 release notes?'),
      reply(2 * D - 2, `Started ${taskCard(ids, 'release-notes')}. I will send it for review when the draft is ready.`),
      jobTurn(31 * H, 'Store reviews digest', '4 new reviews mention the cart crash after rotation; the rest are fine.'),
      jobTurn(7 * H, 'Store reviews digest', 'No new reviews about bugs.'),
      {
        ...base(3 * D),
        kind: 'assistant',
        turn: 'job',
        jobName: 'Crash triage',
        text: `Triaged #351: ${taskCard(ids, 'crash-1')}.`,
        automationReport: { projectId: p('mobile-app'), automationId: 'crash-triage', runId: ids['crash-1']!.runId, outcome: 'success' },
      },
      reply(45, `${taskCard(ids, 'android-resume')} asks whether to drop Android 9 support for the fix.`),
    ],
    readThrough: 3,
  };

  if (scenario === 'existing') return [delivery, mobile];

  const reviews: ManagerSpec = {
    manager: {
      ...managerBase,
      id: 'reviews',
      name: 'Reviews',
      mascot: 'reviewer',
      avatar: 11,
      instructions: 'Every pull request gets a first review within a day.',
      projects: [p('storefront'), p('orders-api'), p('mobile-app')],
      projectAccess: { [p('storefront')]: 'read', [p('orders-api')]: 'read', [p('mobile-app')]: 'read' },
      cronMinutes: 60,
      jobs: [{ id: 'review-digest', name: 'Review digest', prompt: 'List PRs still waiting for a first review.', everyMinutes: 1440, enabled: true, lastRunAt: ago(3 * H) }],
      age: 14 * D,
    },
    memory: [{ key: 'review-style', kind: 'preference', text: 'One summary comment per PR, no nitpicks.', age: 13 * D }],
    messages: [
      jobTurn(27 * H, 'Review digest', `${prCard(p('orders-api'), 90)} has waited 20 hours; the review task failed, see ${taskCard(ids, 'review-90')}.`),
      jobTurn(3 * H, 'Review digest', 'The digest timed out.', { error: 'turn timed out after 10 minutes' }),
      {
        ...base(20 * H),
        kind: 'assistant',
        turn: 'job',
        jobName: 'Review new pull requests',
        text: `The review of #90 failed: ${taskCard(ids, 'review-90')}.`,
        automationReport: { projectId: p('orders-api'), automationId: 'review-prs', runId: ids['review-90']!.runId, outcome: 'failure' },
      },
    ],
  };

  const docs: ManagerSpec = {
    manager: {
      ...managerBase,
      id: 'docs',
      name: 'Docs site',
      mascot: 'analyst',
      avatar: 15,
      instructions: 'Keep the docs accurate and the getting-started path short.',
      projects: [p('docs-site')],
      notifyMode: 'everything',
      jobs: [],
      age: 9 * D,
    },
    memory: [],
    messages: [
      say(22 * H, 'The getting-started guide is too long. Can you cut it to one page?'),
      reply(22 * H - 3, `On it: ${taskCard(ids, 'getting-started')}.`),
      reply(20 * H, `Draft is up for review in ${prCard(p('docs-site'), 57)}.`),
    ],
    readThrough: 0,
  };

  return [delivery, mobile, reviews, docs];
}

// ---- Quick tasks (full only) -------------------------------------------------------------------

/** The Quick tasks chat's own open question, so For you and the phone stack list one (item-cfec0d). */
export function buildQuickTasksChat(): MessageSpec[] {
  return [
    say(5 * H, 'Bump the footer year to 2027.'),
    reply(5 * H - 2, 'One thing first.', {
      ask: {
        id: 'footer-year-scope',
        questions: [{
          header: 'Footer year',
          question: 'Should the footer year bump also go to the docs site?',
          options: [
            { label: 'Storefront only', description: 'Leave the docs site as it is.' },
            { label: 'Both sites', description: 'Same change in the docs footer.' },
          ],
        }],
      },
    }),
  ];
}

// ---- goals (full only) ------------------------------------------------------------------------

export function buildGoals(ids: RunIds, projects: Record<string, FixtureProject>): Record<string, GoalSpec[]> {
  const t = (...keys: string[]) => keys.map((key) => ({ project: ids[key]!.project, runId: ids[key]!.runId }));
  const p = (name: string) => projects[name]!.id;
  const auto = (project: string, automationId: string) => ({ kind: 'automation' as const, projectId: p(project), automationId });
  const job = (jobId: string) => ({ kind: 'manager-job' as const, jobId });
  return {
    delivery: [
      {
        title: 'Ship checkout v2',
        purpose: 'New checkout live for all EU shoppers before the December sale.',
        kind: 'once',
        status: 'active',
        age: 10 * D,
        tasks: t('checkout-api', 'checkout-ci', 'checkout-copy', 'checkout-summary', 'checkout-vat', 'refunds', 'webhook-retry', 'nightly-retry'),
        routines: [],
        memory: [
          { key: 'launch-date', kind: 'decision', text: 'Launch on 9 December, behind the checkout-v2 flag.', age: 8 * D },
          { key: 'scope', kind: 'preference', text: 'No new payment methods in v2; cards and PayPal only.', age: 7 * D },
        ],
        chat: [
          say(2 * D, 'What is left before we can flip the flag?'),
          reply(2 * D - 1, `The summary step (${taskCard(ids, 'checkout-summary')}), VAT breakdown, and partial refunds. The copy question is open.`),
          reply(4 * H, `${taskCard(ids, 'nightly-retry')} is about keeping main green, not checkout. It landed here because it was started from this chat.`),
          // The goal's own questions: answered on the goal page by their ask id.
          reply(3 * H, 'Before the flag flips, one call on rollout.', {
            ask: {
              id: 'checkout-rollout',
              questions: [{
                header: 'Rollout',
                question: 'How should checkout v2 roll out on 9 December?',
                options: [
                  { label: 'All at once', description: 'Flip the flag for every EU shopper.' },
                  { label: 'Ten percent first', description: 'A day at 10%, then everyone if errors stay flat.' },
                ],
              }],
            },
          }),
          reply(2 * H, 'And one on the VAT line.', {
            ask: {
              id: 'checkout-vat-label',
              questions: [{
                header: 'VAT label',
                question: 'What should the VAT line in the summary say?',
                options: [
                  { label: 'incl. VAT', description: 'Short, as on product pages.' },
                  { label: 'VAT included', description: 'Spelled out.' },
                ],
              }],
            },
          }),
        ],
      },
      {
        title: 'Keep main green',
        purpose: 'Nightly e2e and CI on main stay green; failures get a task the same day.',
        kind: 'ongoing',
        status: 'active',
        age: 25 * D,
        tasks: t('playwright-bump', 'image-loader', 'nightly-1', 'nightly-2', 'ci-cache', 'ci-shards', 'ci-time'),
        routines: [job('morning-sweep'), auto('storefront', 'nightly-e2e')],
      },
      {
        title: 'Move orders to Postgres 16',
        kind: 'once',
        status: 'paused',
        age: 6 * D,
        projects: [p('orders-api')],
        tasks: t('pg-migrate', 'pg-bench'),
        routines: [job('replica-lag')],
        pausedRoutineIds: ['job:replica-lag'],
      },
      {
        title: 'Other work',
        purpose: 'What the move to goals could not place.',
        kind: 'ongoing',
        status: 'active',
        age: 8 * D,
        tasks: t('export-oom', 'export-heap', 'export-profile', 'export-rename'),
        routines: [],
      },
      {
        title: 'Fix cart rounding',
        kind: 'once',
        status: 'done',
        age: 6 * D,
        tasks: t('cart-rounding'),
        routines: [],
      },
    ],
    mobile: [
      {
        title: 'Release 3.4 to the stores',
        purpose: 'Ship 3.4 to App Store and Play by 12 December.',
        kind: 'once',
        status: 'active',
        age: 4 * D,
        tasks: t('release-notes', 'ios-warnings', 'store-shots'),
        routines: [],
        settings: { mergeProposals: 'card' },
      },
      {
        title: 'Crash-free sessions above 99.5%',
        kind: 'ongoing',
        status: 'active',
        age: 18 * D,
        tasks: t('android-resume', 'crash-1', 'offline-queue'),
        routines: [auto('mobile-app', 'crash-triage')],
        memory: [{ key: 'target', kind: 'decision', text: 'Measure on the 7-day rolling window in Sentry.', age: 17 * D }],
      },
      { title: 'Dark mode', kind: 'once', status: 'done', age: 14 * D, tasks: t('dark-mode'), routines: [] },
      { title: 'Tablet layout', kind: 'once', status: 'done', age: 11 * D, tasks: t('tablet'), routines: [] },
    ],
    reviews: [
      {
        title: 'Review every PR within a day',
        kind: 'ongoing',
        status: 'active',
        age: 14 * D,
        tasks: t('review-87', 'review-90'),
        routines: [auto('orders-api', 'review-prs'), job('review-digest')],
      },
      { title: 'Security review of auth', kind: 'once', status: 'done', age: 9 * D, tasks: t('auth-review'), routines: [] },
    ],
    docs: [
      {
        title: 'One-page getting started',
        kind: 'once',
        status: 'active',
        age: D,
        tasks: t('getting-started', 'setup-video', 'docsearch'),
        routines: [],
      },
      {
        title: 'API reference from OpenAPI',
        kind: 'once',
        status: 'done',
        age: 7 * D,
        tasks: t('api-reference', 'broken-links'),
        routines: [],
      },
    ],
  };
}

/** The pending split the goal manager proposed for `nightly-retry` (AI-SORTING.md §3); goal ids exist only once goals are written. */
export function buildSplit(ids: RunIds, goalIdOf: (title: string) => string): MessageSpec {
  const from = 'Ship checkout v2';
  const to = 'Keep main green';
  return {
    age: 4 * H - 1,
    kind: 'action',
    action: {
      type: 'split',
      goalId: goalIdOf(from),
      title: 'Retry the nightly e2e when CI fails on main',
      targetGoalId: goalIdOf(to),
      projectId: ids['nightly-retry']!.project,
      runId: ids['nightly-retry']!.runId,
      goalTitle: from,
      targetTitle: to,
    },
    reason: 'It reads like “Keep main green”: nightly e2e and main, nothing about checkout.',
    status: 'pending',
  };
}
