import { describe, expect, it } from 'vitest';
import { closeReason, failureName, findText, moveSpec, planWorkspaceChat, planWorkspaceChatMessage, proposalTitle, workspaceChatSegments } from './workspace-chat-proposal.ts';

const goals = [
  { id: 'checkout', title: 'Ship the checkout redesign', purpose: 'Customers check out on one page: coupon field, pay button and footer layout.', status: 'active' as const },
  { id: 'search', title: 'Make search faster', purpose: 'Search filters answer in under 300ms.', status: 'active' as const },
  { id: 'offline', title: 'Design offline mode', purpose: 'The mobile app works without a connection.', status: 'active' as const },
  { id: 'misc', title: 'Misc chores', status: 'active' as const },
  { id: 'old', title: 'Ship the old checkout', status: 'done' as const },
];

describe('planWorkspaceChatMessage', () => {
  it('proposes adding work to the goal it clearly names (#uc=wcj-bug)', () => {
    expect(planWorkspaceChatMessage(goals, 'Ship the checkout redesign: the coupon field rejects lowercase codes.')).toMatchObject({
      kind: 'propose', proposalKind: 'add-to-goal', goalId: 'checkout', goalTitle: 'Ship the checkout redesign', title: 'Ship the checkout redesign: the coupon field rejects lowercase codes',
    });
  });

  it('a shared word is not enough to add to a goal: it becomes the card’s alternative (item-a7bf0f)', () => {
    expect(planWorkspaceChatMessage(goals, 'The coupon field on checkout rejects lowercase codes.')).toMatchObject({
      kind: 'propose', proposalKind: 'new-goal', goalId: 'checkout', goalTitle: 'Ship the checkout redesign', title: 'The coupon field on checkout rejects lowercase codes',
    });
  });

  it('the title near word for word is a clear match; a topic word or two is not; activity words never count', () => {
    const v2 = [{ id: 'v2', title: 'Ship checkout v2', purpose: 'New checkout live for all EU shoppers.', status: 'active' as const }, { id: 'speed', title: 'Make search faster', status: 'active' as const }];
    expect(planWorkspaceChatMessage(v2, 'Ship checkout v2 summary')).toMatchObject({ proposalKind: 'add-to-goal', goalId: 'v2' });
    expect(planWorkspaceChatMessage(v2, 'The checkout v2 summary step shows the wrong total')).toMatchObject({ proposalKind: 'new-goal', goalId: 'v2' });
    expect(planWorkspaceChatMessage(v2, 'Product pages should feel faster on phones')).toMatchObject({ proposalKind: 'new-goal' });
  });

  it('proposes a new goal for a bigger idea no goal owns, naming the closest (#uc=wcj-idea)', () => {
    const plan = planWorkspaceChatMessage(goals, 'We should make the product pages feel faster on phones.');
    expect(plan).toMatchObject({ kind: 'propose', proposalKind: 'new-goal', title: 'Make the product pages feel faster on phones' });
    expect(planWorkspaceChatMessage(goals, 'Add offline mode with background sync for tablets and phones everywhere')).toMatchObject({ proposalKind: 'new-goal', goalId: 'offline' });
  });

  it('proposes a small goal of its own for small work with no goal', () => {
    expect(planWorkspaceChatMessage(goals, 'Bump vite in storefront')).toMatchObject({ kind: 'propose', proposalKind: 'new-goal', title: 'Bump vite in storefront', reason: 'Small and on its own: it gets a small goal of its own and ends at review, as usual.' });
  });

  it('proposes marking a goal done when the user says it shipped (#uc=wcj-shipped)', () => {
    expect(planWorkspaceChatMessage(goals, "The checkout redesign shipped yesterday, we're done with it.")).toMatchObject({
      kind: 'propose', proposalKind: 'complete-goal', goalId: 'checkout',
    });
  });

  it('proposes closing a goal nobody wants any more (#uc=wcj-drop)', () => {
    expect(planWorkspaceChatMessage(goals, 'Drop the offline thing, the mobile team postponed it.')).toMatchObject({
      kind: 'propose', proposalKind: 'close-goal', goalId: 'offline',
    });
  });

  it('passes a follow-up on to the goal already doing that work (#uc=wcj-follow)', () => {
    expect(planWorkspaceChatMessage(goals, 'For search, try caching the facet counts too.')).toMatchObject({
      kind: 'propose', proposalKind: 'pass-to-goal', goalId: 'search', goalTitle: 'Make search faster', title: 'For search, try caching the facet counts too',
    });
    // Without "for search, …" a shared word only names the closest goal.
    expect(planWorkspaceChatMessage(goals, 'Search filters ignore the brand facet')).toMatchObject({ proposalKind: 'new-goal', goalId: 'search' });
  });

  it('a pasted failure goes to the goal whose work it names, else a small goal of its own (#uc=wcj-log)', () => {
    const log = 'FAIL tests/cart.spec.ts › cart badge shows 0 after reload\n  Expected: 1\n  Received: 0\n    at tests/cart.spec.ts:42:18'
    const green = { id: 'green', title: 'Keep main green', status: 'active' as const, tasks: [{ projectId: 'app', runId: 'n1', title: 'Nightly tests: cart badge failed', live: false }] }
    expect(planWorkspaceChatMessage([...goals, green], log)).toMatchObject({
      kind: 'propose', proposalKind: 'add-to-goal', goalId: 'green', title: 'Investigate: cart badge shows 0 after reload', failure: 'cart badge shows 0 after reload',
      reason: '“cart badge shows 0 after reload” failed, and that goal works on it.',
    });
    expect(planWorkspaceChatMessage(goals, log)).toMatchObject({ proposalKind: 'new-goal', failure: 'cart badge shows 0 after reload', reason: 'No goal here covers it yet: it gets a small goal of its own.' });
    expect(planWorkspaceChatMessage(goals, "TypeError: Cannot read properties of undefined (reading 'id')\n    at render (src/app.tsx:12:5)")).toMatchObject({ failure: "Cannot read properties of undefined (reading 'id')" });
    // Several plain lines are not a log.
    expect(planWorkspaceChatMessage(goals, 'Bump vite\nin storefront\nplease')).not.toHaveProperty('failure');
    expect(failureName('nothing named')).toBe('the failure');
  });

  it('a close names how many of its tasks still run, and that they are cancelled', () => {
    const task = (runId: string, live: boolean) => ({ projectId: 'app', runId, title: `Offline ${runId}`, live });
    const withTasks = goals.map((goal) => (goal.id === 'offline' ? { ...goal, tasks: [task('a', true), task('b', true), task('c', false)] } : goal));
    expect(planWorkspaceChatMessage(withTasks, 'Drop the offline thing, the mobile team postponed it.')).toMatchObject({
      proposalKind: 'close-goal', liveTasks: 2, reason: 'You said it’s no longer wanted. It stops, its two running tasks are cancelled, and it moves to Done with what it made.',
    });
    expect(closeReason(1)).toBe('You said it’s no longer wanted. It stops, its one running task is cancelled, and it moves to Done with what it made.');
    expect(closeReason(0)).toBe('You said it’s no longer wanted. It stops, and it moves to Done with what it made.');
  });

  it('answers questions, rules and routines with the goal they are about, proposing nothing (#uc=wcj-status)', () => {
    expect(planWorkspaceChatMessage(goals, "What's going on with checkout?")).toEqual({ kind: 'answer', goalId: 'checkout' });
    expect(planWorkspaceChatMessage(goals, 'Status of search')).toEqual({ kind: 'answer', goalId: 'search' });
    expect(planWorkspaceChatMessage(goals, 'Where is the dependency work?')).toMatchObject({ kind: 'find', goals: [], tasks: [] });
    expect(planWorkspaceChatMessage(goals, 'Always squash PRs')).toEqual({ kind: 'answer' });
    expect(planWorkspaceChatMessage(goals, 'Check the search speed every morning')).toEqual({ kind: 'answer', goalId: 'search' });
    expect(planWorkspaceChatMessage(goals, 'thanks!')).toEqual({ kind: 'answer' });
  });

  it('never lands work in a done goal by topic', () => {
    expect(planWorkspaceChatMessage(goals, 'Rework the old checkout')).not.toMatchObject({ goalId: 'old' });
  });
});

describe('proposalTitle', () => {
  it('drops the hand-off and the lead-in', () => {
    expect(proposalTitle('The pay button sits under the footer. Give it to the checkout goal.')).toBe('The pay button sits under the footer');
    expect(proposalTitle('please add dark mode!')).toBe('Add dark mode');
  });
});

describe('workspaceChatSegments (#uc=wcj-multi)', () => {
  it('splits sentences and “…, and the …”; keeps “Give it to…”, fragments, topic-less tails and pasted logs whole', () => {
    expect(workspaceChatSegments('Bump vite in storefront, and the release notes for 2.15 need the new payment SDK.')).toEqual(['Bump vite in storefront', 'The release notes for 2.15 need the new payment SDK']);
    expect(workspaceChatSegments('The pay button sits under the footer. Give it to checkout.')).toEqual(['The pay button sits under the footer. Give it to checkout.']);
    expect(workspaceChatSegments("The checkout redesign shipped yesterday. We're done with it.")).toHaveLength(1);
    expect(workspaceChatSegments('FAIL a.spec.ts › x\n  at a.spec.ts:1:2')).toHaveLength(1);
  });

  it('plans each request, numbered', () => {
    expect(planWorkspaceChat(goals, 'Ship the checkout redesign: the coupon field rejects lowercase codes, and bump vite in storefront.').map((entry) => entry.plan)).toMatchObject([
      { kind: 'propose', proposalKind: 'add-to-goal', goalId: 'checkout', segment: 0 },
      { kind: 'propose', proposalKind: 'new-goal', segment: 1 },
    ]);
    // Two requests that would each start a goal stay one request: a message never spawns two goals.
    expect(planWorkspaceChat(goals, 'Bump vite in storefront, and the coupon field on checkout rejects lowercase codes.')).toHaveLength(1);
    expect(planWorkspaceChat(goals, 'Bump vite in storefront.')).toEqual([{ text: 'Bump vite in storefront.', plan: expect.not.objectContaining({ segment: expect.anything() }) }]);
  });

  it('keeps multi-line pasted chats and multi-sentence work descriptions as one request (at most one new goal)', () => {
    const pastedChat = [
      'Example multi-line request:',
      '',
      'Alice — 10:00 AM',
      'We want a new export pipeline for quarterly reports.',
      'It should be configurable via an environment variable.',
      '',
      'Bob — 10:05 AM',
      'Sounds good, I can pick this up next week.',
    ].join('\n');
    expect(workspaceChatSegments(pastedChat)).toEqual([pastedChat]);
    const multiLinePlans = planWorkspaceChat(goals, pastedChat);
    expect(multiLinePlans).toHaveLength(1);
    expect(multiLinePlans[0]).toMatchObject({
      text: pastedChat,
      plan: { kind: 'propose', proposalKind: 'new-goal', title: 'Example multi-line request:' },
    });

    const multiSentence = 'Build a new export pipeline for quarterly reports. Make it configurable via an environment variable. Document the usage in the guide.';
    const singleLinePlans = planWorkspaceChat(goals, multiSentence);
    expect(singleLinePlans).toHaveLength(1);
    expect(singleLinePlans[0]).toMatchObject({
      text: multiSentence,
      plan: { kind: 'propose', proposalKind: 'new-goal' },
    });
  });
});

describe('moving work from the chat (#uc=wcj-move)', () => {
  const task = (runId: string, title: string, live = false) => ({ projectId: 'storefront', runId, title, live });
  const withTasks = [
    { ...goals[0]!, tasks: [task('safari', 'Safari: the pay button sits under the footer', true)] },
    { ...goals[1]!, tasks: [task('cache', 'Cache search suggestions')] },
    goals[2]!,
    { ...goals[3]!, tasks: [task('badge', 'Rename CartBadge to CartCount', true), task('drawer', 'Fix the cart drawer spacing on small screens'), task('vite', 'Bump vite')] },
  ];

  it('the goal after “to”, the tasks before it', () => {
    expect(moveSpec(withTasks, 'Move the cart tasks to the checkout goal.')).toMatchObject({ target: { id: 'checkout' }, tasks: [{ runId: 'badge', fromGoalId: 'misc' }, { runId: 'drawer', fromGoalId: 'misc', fromGoalTitle: 'Misc chores' }] });
    expect(planWorkspaceChatMessage(withTasks, 'Move the cart tasks to the checkout goal.')).toMatchObject({
      kind: 'propose', proposalKind: 'move-tasks', goalId: 'checkout', goalTitle: 'Ship the checkout redesign', title: 'Move two tasks to “Ship the checkout redesign”',
      reason: 'Rename CartBadge to CartCount (from Misc chores) · Fix the cart drawer spacing on small screens (from Misc chores)',
    });
    expect(moveSpec(withTasks, 'Move the suggestions work to offline mode')).toMatchObject({ target: { id: 'offline' }, tasks: [{ runId: 'cache', fromGoalId: 'search' }] });
  });

  it('no tasks or no goal it can tell: it says which, nothing proposed', () => {
    expect(planWorkspaceChatMessage(withTasks, 'Move the billing tasks to the checkout goal.')).toMatchObject({ kind: 'find', goals: [{ id: 'checkout' }] });
    expect(planWorkspaceChatMessage(withTasks, 'Move the cart tasks somewhere else.')).toMatchObject({ kind: 'find', text: 'Which goal should they go to? These look closest.' });
  });
});

describe('work another workspace tracks (#uc=route, handoff)', () => {
  const others = [{ workspaceId: 'docs', workspaceName: 'Docs', goals: [
    { id: 'notes', title: 'Release notes for 2.15', purpose: 'Write up the payment SDK and the new checkout.', status: 'active' as const },
    { id: 'old-notes', title: 'Release notes for 2.14 payment SDK', status: 'done' as const },
  ] }];

  it('passes it to the goal there, when no goal here takes it', () => {
    expect(planWorkspaceChatMessage(goals, 'The release notes for 2.15 need the new payment SDK', others)).toEqual({
      kind: 'propose', proposalKind: 'pass-to-workspace', goalId: 'notes', goalTitle: 'Release notes for 2.15', workspaceId: 'docs', workspaceName: 'Docs',
      title: 'The release notes for 2.15 need the new payment SDK', reason: 'Docs already tracks that work.', sure: false,
    });
    expect(planWorkspaceChat(goals, 'Bump vite in storefront, and the release notes for 2.15 need the new payment SDK.', others).map((entry) => entry.plan)).toMatchObject([
      { proposalKind: 'new-goal', segment: 0 }, { proposalKind: 'pass-to-workspace', workspaceId: 'docs', segment: 1 },
    ]);
  });

  it('a goal here wins; shared words never reach a goal there (item-a7bf0f)', () => {
    expect(planWorkspaceChatMessage(goals, 'Ship the checkout redesign release notes', others)).toMatchObject({ proposalKind: 'add-to-goal', goalId: 'checkout' });
    expect(planWorkspaceChatMessage(goals, 'Release notes for the checkout redesign', others)).toMatchObject({ proposalKind: 'new-goal', goalId: 'checkout' });
    // A near-identical title there ("Release notes for 2.15") is still another goal.
    expect(planWorkspaceChatMessage(goals, 'Release notes for 2.16 need the payment SDK', others)).toMatchObject({ proposalKind: 'new-goal' });
    expect(planWorkspaceChatMessage(goals, 'Plan the meetup notes', others)).toMatchObject({ proposalKind: 'new-goal' });
  });
});

describe('“where is…” (#uc=palette)', () => {
  const withTasks = [...goals, { ...goals[3]!, id: 'misc2', tasks: [{ projectId: 'storefront', runId: 'badge', title: 'Rename CartBadge to CartCount', live: true }] }];

  it('lists the goals it names, done ones too, and proposes nothing', () => {
    expect(planWorkspaceChatMessage(goals, 'Where is the offline work?')).toEqual({ kind: 'find', text: 'This one:', goals: [{ id: 'offline', title: 'Design offline mode', done: false }], tasks: [] });
    expect(planWorkspaceChatMessage(goals, 'Find the checkout goals')).toMatchObject({ kind: 'find', text: 'Two goals match:', goals: [{ id: 'checkout' }, { id: 'old', done: true }] });
  });

  it('the goal holding a task it names, and a miss', () => {
    expect(planWorkspaceChatMessage(withTasks, 'Where is the CartBadge rename?')).toMatchObject({ kind: 'find', text: 'This one:', goals: [{ id: 'misc2', title: 'Misc chores' }], tasks: [] });
    expect(planWorkspaceChatMessage(goals, 'Where is the billing migration?')).toEqual({ kind: 'find', text: 'No goal matches “Where is the billing migration?”. Say it as work, and I will propose one.', goals: [], tasks: [] });
    expect(findText('x', 1, 2)).toBe('These match:');
  });

  it('a move it cannot place says why, with the goals closest', () => {
    expect(planWorkspaceChatMessage(goals, 'Move the billing tasks to the checkout goal.')).toEqual({ kind: 'find', text: 'I could not tell which tasks you mean. Name a word from their titles.', goals: [{ id: 'checkout', title: 'Ship the checkout redesign', done: false }], tasks: [] });
  });
});
