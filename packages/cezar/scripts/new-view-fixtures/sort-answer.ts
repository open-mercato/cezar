// The migration sort's canned dry-run answer for the `existing` fixtures (AI-SORTING.md § 1):
// what a model would answer about these tasks and routines, keyed by their real ids.
import type { GoalProposal } from '@open-mercato/cezar-contract';
import type { RunIds } from './scenarios.ts';

export type SortAnswerMode = 'sure' | 'unsure';

type Goal = { id: string; title: string; why: string; confidence: number; items: Array<string | [string, number]> };

const GOALS: Goal[] = [
  { id: 'checkout', title: 'Ship checkout v2', why: 'All touch the checkout in storefront, and Delivery tracked it for two weeks.', confidence: 0.92, items: ['checkout-api', 'checkout-ci', 'checkout-copy', 'checkout-summary', 'checkout-vat', ['cart-rounding', 0.55]] },
  { id: 'reviews', title: 'Review every PR within a day', why: 'Pull request reviews, most started by the review automation.', confidence: 0.88, items: ['review-87', 'review-90', 'auth-review', 'auto:orders-api:review-prs', 'job:review-digest', 'job:morning-sweep'] },
  { id: 'green', title: 'Keep main green', why: 'The nightly e2e run and the test fixes it led to.', confidence: 0.84, items: ['nightly-1', 'nightly-2', 'playwright-bump', 'auto:storefront:nightly-e2e'] },
  { id: 'release', title: 'Release 3.4 to the stores', why: 'Mobile app work the Mobile app manager lined up for 3.4.', confidence: 0.8, items: ['release-notes', 'ios-warnings', 'store-shots', ['android-resume', 0.5], 'crash-1', 'auto:mobile-app:crash-triage', 'job:store-reviews', 'job:beta-feedback'] },
  { id: 'postgres', title: 'Move orders to Postgres 16', why: 'The schema migration and its benchmark, both in orders-api.', confidence: 0.78, items: ['pg-migrate', 'pg-bench'] },
  { id: 'docs', title: 'Keep the docs current', why: 'Docs-site pages, links and the reference.', confidence: 0.74, items: ['getting-started', 'api-reference', 'broken-links', 'setup-video', ['docsearch', 0.45], 'auto:docs-site:link-check'] },
  { id: 'orders', title: 'Refunds and webhooks', why: 'Two orders-api endpoints; could also be two goals.', confidence: 0.52, items: ['refunds', 'webhook-retry'] },
];
/** Left without a goal: they land in Other work. */
const UNASSIGNED = ['image-loader', 'offline-queue', 'dark-mode', 'tablet', 'job:dependency-check'];
/** `unsure`: only these two are clear, the rest are guesses. `projectIds` maps a project's name to its id. */
const SURE_WHEN_UNSURE = new Set(['checkout', 'reviews']);

export function buildSortAnswer(ids: RunIds, projectIds: Record<string, string>, mode: SortAnswerMode): GoalProposal {
  const itemId = (key: string): string | undefined => {
    if (key.startsWith('job:')) return `routine:${key}`;
    if (key.startsWith('auto:')) {
      const [, project, automation] = key.split(':');
      return `routine:automation:${projectIds[project!]}:${automation}`;
    }
    const run = ids[key];
    return run ? `task:${run.project}/${run.runId}` : undefined;
  };
  const assignments: GoalProposal['assignments'] = [];
  const goals = GOALS.map((g) => {
    const confidence = mode === 'unsure' && !SURE_WHEN_UNSURE.has(g.id) ? 0.45 : g.confidence;
    for (const entry of g.items) {
      const [key, c] = typeof entry === 'string' ? [entry, 0.9] : entry;
      const id = itemId(key);
      if (id) assignments.push({ itemId: id, goalId: g.id, confidence: mode === 'unsure' && !SURE_WHEN_UNSURE.has(g.id) ? 0.4 : c });
    }
    return { id: g.id, title: g.title, why: g.why, confidence };
  });
  for (const key of UNASSIGNED) {
    const id = itemId(key);
    if (id) assignments.push({ itemId: id, goalId: null, confidence: 0.2 });
  }
  return { goals, assignments };
}
