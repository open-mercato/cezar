import { describe, expect, it } from 'vitest';
import { RUNNER_IDS } from '../core/agent-runner.ts';
import { DISPATCH_PROMPT, REVIEW_PROMPT, composeDispatchPrompt, dispatchIntentPrompt } from './prompts.ts';

function containsRunnerToken(text: string, runner: string): boolean {
  return new RegExp(`(?:^|[^A-Za-z0-9_-])${runner}(?=$|[^A-Za-z0-9_-])`).test(text);
}

/** The prompt is the ONLY place an agent learns the CLI, so it must name every flag the
 *  contract accepts and the rules the engine enforces. */
describe('the dispatch prompt', () => {
  it('teaches the CLI with every task-order flag the contract accepts', () => {
    for (const flag of ['--title', '--kind', '--review-of', '--scope', '--budget', '--success', '--evidence', '--tools', '--runner', '--model', '--tag']) {
      expect(DISPATCH_PROMPT).toContain(flag);
    }
    expect(DISPATCH_PROMPT).toContain('cez task create');
    // The first live run found an older `cez` on the agents' PATH: the prompt must route through
    // the cockpit's own entrypoint.
    expect(DISPATCH_PROMPT).toContain('node "$CEZ_BIN" task');
    expect(DISPATCH_PROMPT).toContain('cez task report');
    // The goal checklist went away (spec 2026-12-17-goal-checklist-removal).
    expect(DISPATCH_PROMPT).not.toContain('--goal-item');
    expect(DISPATCH_PROMPT).not.toContain('Goal-Item');
    expect(DISPATCH_PROMPT).not.toContain('cez task item');
    expect(DISPATCH_PROMPT).toContain('--verdict');
    expect(DISPATCH_PROMPT).toContain('--suggestions');
  });

  it('warns against leaving processes behind and against pkill -f on a generic pattern (#1411)', () => {
    expect(DISPATCH_PROMPT).toContain('timeout 300');
    expect(DISPATCH_PROMPT).toContain('never with pkill -f');
    expect(DISPATCH_PROMPT).toContain('check ps');
  });

  it('tells the parent how to pick a runner and model for a child, and that omitted means inherited', () => {
    expect(DISPATCH_PROMPT).toContain('--runner and --model choose who runs the child; omitted, it inherits yours');
    expect(DISPATCH_PROMPT).toContain("If the user's instructions name a runner or model, use that");
    expect(DISPATCH_PROMPT).toContain('cheaper or faster model');
    for (const runner of RUNNER_IDS) expect(containsRunnerToken(DISPATCH_PROMPT, runner)).toBe(true);
  });

  it('keeps --budget optional so an uncapped parent does not invent a cap for its children', () => {
    expect(DISPATCH_PROMPT).toContain('--budget is optional: OMIT it unless the user asked for a cost limit');
    expect(DISPATCH_PROMPT).toContain('Never invent a figure');
    expect(DISPATCH_PROMPT).not.toContain('each with its own budget');
  });

  it('tells parents to pass --tag only when the user explicitly asks, not on every batch', () => {
    expect(DISPATCH_PROMPT).toContain('Pass it only when the user explicitly asks for tags; never tag on your own initiative.');
    expect(DISPATCH_PROMPT).toContain('A child never inherits your tags.');
    expect(DISPATCH_PROMPT).not.toContain('Give every task of one batch the same tag');
  });

  it('says when NOT to dispatch — the task-shape gate the evidence demands', () => {
    expect(DISPATCH_PROMPT).toMatch(/genuinely INDEPENDENT/);
    expect(DISPATCH_PROMPT).toMatch(/NOT for one tightly coupled change/);
    expect(DISPATCH_PROMPT).toMatch(/When in doubt, do it yourself/);
  });

  it('states the mechanics no code enforces: commit before dispatching, disjoint scopes, merge into own branch only', () => {
    expect(DISPATCH_PROMPT).toMatch(/COMMIT before dispatching/);
    expect(DISPATCH_PROMPT).toMatch(/DISJOINT scope/);
    expect(DISPATCH_PROMPT).toContain('git merge --no-ff');
    expect(DISPATCH_PROMPT).toMatch(/Never merge into the repository's base branch/);
    expect(DISPATCH_PROMPT).toMatch(/At most 4 children in flight/);
  });

  it('treats a report as a claim and keeps the Guard and the tree directory', () => {
    expect(DISPATCH_PROMPT).toMatch(/A report is a CLAIM/);
    expect(DISPATCH_PROMPT).toContain('CEZ:ASK');
    expect(DISPATCH_PROMPT).toContain('CEZ:MONITORING');
    expect(DISPATCH_PROMPT).toContain('brief.md');
    expect(DISPATCH_PROMPT).toContain('inbox/root/');
    expect(DISPATCH_PROMPT).toContain('CEZ_TREE_DIR');
  });

  it('keeps task-granted authorization (non-force PR pushes) out of the Guard, and the hard stops in', () => {
    for (const kind of [undefined, 'implement', 'review'] as const) {
      const p = composeDispatchPrompt(kind);
      expect(p).toMatch(/Authorization the user already gave .* stays in force across turns and continuations/);
      expect(p).toMatch(/non-force push to that PR's head branch is already authorized and needs no CEZ:ASK/);
      expect(p).toMatch(/Force pushes, history rewrites, merging into the base branch, deleting branches/);
    }
  });

  it('composes the review addendum only for a review task', () => {
    expect(composeDispatchPrompt(undefined)).toBe(DISPATCH_PROMPT);
    expect(composeDispatchPrompt('implement')).toBe(DISPATCH_PROMPT);
    const review = composeDispatchPrompt('review');
    expect(review.startsWith(DISPATCH_PROMPT)).toBe(true);
    expect(review).toContain(REVIEW_PROMPT);
    expect(REVIEW_PROMPT).toMatch(/FALSIFY/);
    expect(REVIEW_PROMPT).toMatch(/The verdict is required/);
  });

  it('tells parents and reviewers to run tests related to the change rather than the whole repository suite', () => {
    expect(DISPATCH_PROMPT).toContain('re-running the tests related to your change after each');
    expect(DISPATCH_PROMPT).not.toContain("re-running the repository's checks");
    expect(REVIEW_PROMPT).toContain('Run the tests related to the change against that branch yourself');
    expect(REVIEW_PROMPT).not.toContain("Run the repository's tests and checks");
  });

  describe('the intent block (the composer’s Dispatch toggle)', () => {
    it('is appended to the root’s prompt only when an intent is given', () => {
      expect(composeDispatchPrompt(undefined)).not.toContain('Dispatch mode.');
      const withIntent = composeDispatchPrompt(undefined, {});
      expect(withIntent.startsWith(DISPATCH_PROMPT)).toBe(true);
      expect(withIntent).toContain('Dispatch mode. The user started this task expecting it to be split.');
      expect(withIntent).toContain('CEZ:MONITORING');
    });

    it('turns the user’s limits and child defaults into sentences the agent can plan by', () => {
      const block = dispatchIntentPrompt({ maxSubtasks: 10, inFlight: 2, runner: 'claude', model: 'sonnet', budgetUsd: 2 });
      expect(block).toContain('at most 10 subtasks in total and 2 in flight at once; a dispatch past them is refused');
      expect(block).toContain('--runner claude --model sonnet --budget 2');
      // The bare toggle names no limits and no defaults — and says nothing about either.
      const bare = dispatchIntentPrompt({});
      expect(bare).not.toContain('Limits set by the user');
      expect(bare).not.toContain('Subtasks run with');
    });
  });
});
