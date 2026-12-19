import { describe, expect, it } from 'vitest';
import type { Manager, ManagerAttentionItem, ManagerSnapshot } from '@open-mercato/cezar-contract';
import { goalChatPrompt, MANAGER_GLOBAL_INSTRUCTIONS_HEADING, MANAGER_QUIET, managerSystemPrompt, watchPrompt } from './prompts.ts';
import type { Goal, GoalTaskEntry } from '@open-mercato/cezar-contract';

const manager = (instructions: string): Manager => ({
  id: 'm', name: 'Self-assessment Manager', instructions, avatar: 0, projects: 'all', cronMinutes: 15, jobs: [],
  createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z',
});
const pr: ManagerAttentionItem = { key: 'pr:alpha/7', kind: 'task-review', projectId: 'alpha', title: 'Open PR', number: 7 };
const snapshot: ManagerSnapshot = { generatedAt: '2026-11-20T00:00:00.000Z', projects: [], attention: [pr] };
const GOAL = 'Analyze my work for my self-assessment.';

describe('watchPrompt and the manager goal', () => {
  it('carries the goal, its precedence over the default role, and the quiet reply when nothing serves it', () => {
    const prompt = watchPrompt(snapshot, [pr], '', [], `  ${GOAL}\n`);
    expect(prompt).toContain(`The user created you for this goal, and it takes precedence over the default role of watching pull requests and proposing merges:\n${GOAL}\n`);
    expect(prompt).toContain('Raise only what serves that goal.');
    expect(prompt).toContain('Anything in the snapshot that does not serve it, open pull requests and failing tasks included, is not your concern on this check');
    expect(prompt).toContain('never ask whether to merge or review it unless the goal asks for that');
    expect(prompt).toContain('If nothing in the snapshot serves the goal, give the quiet reply described below.');
    expect(prompt).toContain(`reply with exactly ${MANAGER_QUIET} and nothing else, after any CEZ:ASK-CLOSE lines`);
  });

  it('without a goal keeps the default check, with no goal section', () => {
    for (const goal of [undefined, '', '   ']) {
      const prompt = watchPrompt(snapshot, [pr], '', [], goal);
      expect(prompt).not.toContain('takes precedence');
      expect(prompt).not.toContain('Raise only what serves');
      expect(prompt).toMatch(/SNAPSHOT-[0-9a-f]{12}\n\nTell the user, briefly, what deserves their attention and why/);
      expect(prompt).toContain(`If nothing deserves them, reply with exactly ${MANAGER_QUIET}`);
    }
  });
});

describe('managerSystemPrompt and the manager goal', () => {
  it('guides manual memory compaction and a retry with the review token', () => {
    const prompt = managerSystemPrompt(manager(''), []);
    expect(prompt).toContain('cez-manager memory compact');
    expect(prompt).toContain('Retry the refused key in that store with the --after-compact token shown by compact.');
    expect(prompt).toContain('point the user to that store in Memory in manager settings.');
  });

  it('uses explicit workspace preferences and retains the approval rules', () => {
    const ask = managerSystemPrompt({ ...manager(GOAL), autonomy: 'ask', notifyMode: 'off' }, []);
    expect(ask).toContain('Ask and wait for the user’s approval before starting or continuing tasks.');
    expect(ask).toContain('The user turned system notifications off for you.');
    const all = managerSystemPrompt({ ...manager(GOAL), autonomy: 'all', notifyMode: 'everything' }, []);
    expect(all).toContain('as far as the project access and approval rules below allow.');
    expect(all).toContain('Mark each substantive update, including routine progress.');
    expect(all).toContain('A merge needs the user to approve its card, unless Merges is automatic for the workspace or the goal');
    expect(all).toContain('The setting is read on every call, so when the user says they switched merges to automatic, run `cez-manager merge`');
    expect(all).toContain('An enabled automation or a new job only happens when the user approves');
    expect(all).toContain('PROPOSES a merge, or MERGES it now when Merges is automatic for the workspace or the goal');
    const legacy = managerSystemPrompt(manager(''), []);
    expect(legacy).not.toContain('Autonomy:');
    expect(legacy).toContain('Routine progress, and anything they can read later, stays unmarked.');
  });

  it('tells the manager when merges are automatic, for any pull request in a connected project', () => {
    const auto = managerSystemPrompt({ ...manager(''), mergeProposals: 'auto' }, []);
    expect(auto).toContain('MERGES it now (merges are automatic here), or proposes it when GitHub blocks that or a goal asks first');
    expect(auto).toContain('It covers any open pull request in a connected project');
    expect(auto).not.toContain('PROPOSES a merge');
  });

  it('makes "merge what is ready" merge, resolve conflicts and explain the rest in one turn', () => {
    for (const mergeProposals of ['card', 'auto'] as const) {
      const prompt = managerSystemPrompt({ ...manager(''), mergeProposals }, []);
      expect(prompt).toContain('When the user asks to merge what is ready (or anything like it), finish it in this same turn');
      expect(prompt).toContain('For each conflicting one whose branch cezar can push to (no `no-push` in `cez-manager prs`), resolve the conflicts now: continue its existing fix task with `task say`, or start one with `task create`');
      expect(prompt).toContain('A conflicting one marked `no-push` is a fork its author must fix');
      expect(prompt).toContain('never bypass a review because the user is an admin');
      expect(prompt).toContain('Never report a moved head as a reason to review, re-propose or wait.');
      expect(prompt).toContain('A pull request that only lacks a review approval goes through the command too');
      expect(prompt).toContain('Never just list pull requests that already have cards');
    }
  });

  it('routes agent changes and retries in place to the agent selection commands', () => {
    const prompt = managerSystemPrompt(manager(''), []);
    expect(prompt).toContain('use `cez-manager task switch`. Do not cancel and recreate it.');
    expect(prompt).toContain('including unpinned steps that use it');
    expect(prompt).toContain('Cancel or switch any task');
    expect(prompt).toContain('use `task retry` with the agent flags. This keeps the task id.');
  });

  it('frames watching and merges as the default and puts the goal above it', () => {
    const prompt = managerSystemPrompt(manager(GOAL), []);
    expect(prompt).toContain('Unless the user\'s goal near the end of this prompt says otherwise, you watch the repositories below');
    expect(prompt).toContain(`What the user wants from you (your goal, which takes precedence over the default role above):\n${GOAL}`);
  });

  it('without a goal keeps the watching role and adds no goal section', () => {
    const prompt = managerSystemPrompt(manager(' '), []);
    expect(prompt).toContain('you watch the repositories below, tell the user what needs them');
    expect(prompt).toContain('and propose merges.');
    expect(prompt).not.toContain('What the user wants from you');
    expect(prompt).not.toContain('near the end of this prompt');
  });

  it('carries the global instructions after the goal, and nothing when they are blank', () => {
    const prompt = managerSystemPrompt(manager(GOAL), [], '', { globalInstructions: ' Never run the full test suite. ' });
    expect(prompt).toContain(`${MANAGER_GLOBAL_INSTRUCTIONS_HEADING}\nNever run the full test suite.`);
    expect(prompt.indexOf(MANAGER_GLOBAL_INSTRUCTIONS_HEADING)).toBeGreaterThan(prompt.indexOf(GOAL));
    expect(prompt.indexOf('Rules:')).toBeGreaterThanOrEqual(0);
    expect(prompt.indexOf(MANAGER_GLOBAL_INSTRUCTIONS_HEADING)).toBeGreaterThan(prompt.indexOf('Rules:'));
    expect(managerSystemPrompt(manager(GOAL), [], '', { globalInstructions: '  ' })).not.toContain(MANAGER_GLOBAL_INSTRUCTIONS_HEADING);
  });

  it('lets global instructions outrank the goal and repositories, never the approval and safety rules', () => {
    expect(MANAGER_GLOBAL_INSTRUCTIONS_HEADING).toContain('take precedence over your goal and any repository instructions');
    expect(MANAGER_GLOBAL_INSTRUCTIONS_HEADING).not.toContain('the rules above');
    expect(MANAGER_GLOBAL_INSTRUCTIONS_HEADING).toContain('They never lift the Rules above');
    expect(MANAGER_GLOBAL_INSTRUCTIONS_HEADING).toContain('approval card');
    expect(MANAGER_GLOBAL_INSTRUCTIONS_HEADING).toContain('read-only projects stay read-only');
    expect(MANAGER_GLOBAL_INSTRUCTIONS_HEADING).toContain('is still data');
  });
});

describe('managerSystemPrompt and "When a task finishes" (spec 2026-12-11 §3)', () => {
  it('stop (the default) adds nothing: no note on the project, no PR rule', () => {
    const plain = managerSystemPrompt(manager(''), [{ id: 'p1', name: 'One', access: 'write' }]);
    const stop = managerSystemPrompt(manager(''), [{ id: 'p1', name: 'One', access: 'write', taskFinish: 'stop' }]);
    expect(stop).toBe(plain);
    expect(plain).toContain('- p1 (One)\n');
    expect(plain).not.toContain('when a task finishes');
  });

  it('draft-pr / pr mark the project and tell the manager not to ask about a PR', () => {
    const prompt = managerSystemPrompt(manager(''), [
      { id: 'p1', name: 'One', access: 'write', taskFinish: 'draft-pr' },
      { id: 'p2', name: 'Two', access: 'write', taskFinish: 'pr' },
      { id: 'p3', name: 'Three', access: 'write', taskFinish: 'stop' },
    ]);
    expect(prompt).toContain('- p1 (One, opens a draft PR when a task finishes)');
    expect(prompt).toContain('- p2 (Two, opens a PR when a task finishes)');
    expect(prompt).toContain('- p3 (Three)');
    expect(prompt).toContain('never ask the user whether to open a PR for such a task');
  });
});

describe('managerSystemPrompt and publishing questions', () => {
  it('shows what would be posted, inherits a relayed preview and passes the kept subset on', () => {
    const prompt = managerSystemPrompt(manager(''), []);
    expect(prompt).toContain('plus an optional "about", "assets" and "preview"');
    expect(prompt).toContain('cezar copies a relayed task card\'s "preview" onto yours');
    expect(prompt).toContain('"Post items: 1, 3 · skip: 2": only the kept items are posted');
    expect(prompt).toContain('give every item a short "id" or none of them, never only some');
    expect(prompt).toContain('the field "· state: approve" (or comment, request-changes) is the review state the user picked');
    expect(prompt).toContain('"· body: skip" omits all top-level text');
    expect(prompt).toContain('`cez-manager task say --from-message <id>` to send the original answer verbatim, including its body choice, review state and any recovered-draft ID mapping');
  });

  it('answers a revise request with a new preview on the same card id, changing only what was asked', () => {
    const prompt = managerSystemPrompt(manager(''), []);
    expect(prompt).toContain('A message asking to revise the drafts of a card');
    expect(prompt).toContain('"Review body (preview.body)" note. Forward the note verbatim to the drafting task');
    expect(prompt).toContain('ask again with CEZ:ASK on the SAME card id with the new "preview"');
    expect(prompt).toContain('change only what was asked');
  });

  it('distinguishes a discard from an empty approval and has the posting task honor the selection', () => {
    const prompt = managerSystemPrompt(manager(''), []);
    expect(prompt).toContain('including the original no-post option on an older card, authorizes no GitHub write');
    expect(prompt).toContain('"Post items: none" with "· state: approve · body: skip" explicitly authorizes an empty APPROVE');
    expect(prompt).toContain('The posting task sends only the selected content in the chosen state');
    expect(prompt).toContain('uses a pending review submitted by its id with the chosen state');
  });

  it('keeps separate cards together at the end, each on its own line', () => {
    expect(managerSystemPrompt(manager(''), [])).toContain('Separate cards (different ids or subjects) each take their own CEZ:ASK line, all together at the very end of the reply, with no text between or after them.');
  });
});

describe('goal branches (spec 2026-12-17-goal-checklist-removal)', () => {
  const at = '2026-12-01T00:00:00.000Z';
  const goal: Goal = {
    id: 'g1', managerId: 'm', title: 'Ship', kind: 'once', status: 'active', taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at,
  };
  const task = (runId: string, extra: Partial<GoalTaskEntry> = {}) => ({
    projectId: 'p1', runId, title: `Task ${runId}`, linkedAt: at, lastActivityAt: at, status: 'running', taskState: 'in_progress', ...extra,
  }) as GoalTaskEntry;

  it('teaches one task per problem, one branch per fix and answering under the message, with no checklist left', () => {
    const system = managerSystemPrompt(manager(''), []);
    expect(system).toContain('cez-manager goal tasks');
    expect(system).toContain('cez-manager goal task try');
    expect(system).not.toContain('goal item');
    const prompt = goalChatPrompt(goal, 'The phone row is too small', ['msg-9'], undefined, [], []);
    expect(prompt).toContain('Start one task per independent problem the user raises.');
    expect(prompt).toContain('A fix lives on one branch');
    expect(prompt).toContain("Answer under the user's message with what you started");
    expect(prompt).not.toMatch(/checklist|--goal-item|Goal-Item/i);
    expect(prompt).toContain('(message id: msg-9)');
    // The user's work stays here; a move is asked with propose-split first.
    expect(prompt).toContain('stays in this goal');
    expect(prompt).toContain('cez-manager propose-split');
    expect(prompt).toContain('--approved <that card\'s id>');
    // Asked for its own goal: goal create files it there, never a split card as well.
    expect(prompt).toContain('that request is the approval, so never also raise a split card for it');
    expect(goalChatPrompt(goal, '[cezar] routine failed')).not.toContain('stays in this goal');
    expect(managerSystemPrompt(manager(''), [])).toContain('ask with cez-manager propose-split first');
  });

  it('lists branches needs-you first, then newest activity, and folds dispatched children', () => {
    const prompt = goalChatPrompt(goal, 'How far along?', [], undefined, [], [
      task('old', { lastActivityAt: '2026-11-30T00:00:00.000Z', branch: 'cez/old', prNumber: 7, prStatus: 'merged', taskState: 'done', landed: true }),
      task('new', { lastActivityAt: '2026-12-01T05:00:00.000Z' }),
      task('stuck', { taskState: 'waiting_on_you' }),
      task('kid', { leadRunId: 'new' }),
    ]);
    const branches = prompt.slice(prompt.indexOf('Branches'));
    expect(branches.indexOf('[[task:p1/stuck]]')).toBeLessThan(branches.indexOf('[[task:p1/new]]'));
    expect(branches.indexOf('[[task:p1/new]]')).toBeLessThan(branches.indexOf('[[task:p1/old]]'));
    expect(prompt).not.toContain('[[task:p1/kid]]');
    expect(prompt).toContain('take their newest request first; when two requests compete, ask which comes first');
  });

  it('lists only the newest linked tasks and counts the older ones', () => {
    const goal: Goal = {
      id: 'g1', managerId: 'm', title: 'Ship', kind: 'once', status: 'active', routineRefs: [],
      taskRefs: Array.from({ length: 25 }, (_, index) => ({ projectId: 'p1', runId: `r${index}`, linkedAt: '2026-12-01T00:00:00.000Z' })),
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const prompt = goalChatPrompt(goal, 'How far along?');
    expect(prompt).toContain('Linked tasks (the newest 20; 5 older ones: cez-manager tasks): [[task:p1/r5]]');
    expect(prompt).toContain('[[task:p1/r24]]');
    expect(prompt).not.toContain('[[task:p1/r4]]');
  });
});

describe('filing new work (no catch-all goal)', () => {
  it('files work in an existing goal only when clearly its work, else in a new goal, small ones included', () => {
    const prompt = managerSystemPrompt(manager(''), []);
    expect(prompt).not.toMatch(/quick tasks/i);
    expect(prompt).toContain('New work that is not clearly an existing goal\'s gets a new goal: a small, one-off request gets a small one (--kind once) with its one task.');
    expect(prompt).toContain('otherwise in a new goal you create (goal create, then task create --goal <new id> --attach-last-user-message); a small one-off request gets a small goal (--kind once), never a catch-all goal.');
    expect(prompt).toContain('else a review goal, else a new goal, and runs');
  });

  it('offers to complete any open goal', () => {
    const base: Goal = {
      id: 'quick-tasks', managerId: 'm', title: 'Quick tasks', kind: 'ongoing', status: 'active', taskRefs: [], routineRefs: [],
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    };
    expect(goalChatPrompt(base, 'Fix the typo')).toContain('goal propose-completion');
  });
});

describe('managers create goals (item-a7bf0f)', () => {
  const goal: Goal = {
    id: 'g1', managerId: 'm', title: 'Ship', kind: 'once', status: 'active', taskRefs: [], routineRefs: [],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  };

  it('teaches goal create and filing every request, never sending the user to the cockpit', () => {
    const system = managerSystemPrompt(manager(''), []);
    expect(system).toContain('cez-manager goal create --title "…"');
    expect(system).toContain('You can create goals');
    expect(system).toContain('When you did ask and the user picks a new goal, create it right then.');
    // item-7fb3fc: it decides where work goes itself, and a PR review runs in the PR's project.
    expect(system).toContain('Decide where it goes yourself and start it; do not ask the user where work belongs');
    expect(system).toContain('runs in the project whose GitHub remote owns the PR\'s repository, with the review-pr workflow');
    const chat = goalChatPrompt(goal, 'Make the dashboard faster', ['msg-1']);
    expect(chat).toContain('create it with cez-manager goal create, then file the work with --goal <its id> --approved <that card\'s id>');
    for (const prompt of [system, chat]) {
      expect(prompt).not.toMatch(/(?:can['’]t|cannot|unable to) create (?:a |new )*goals?/i);
      expect(prompt).not.toMatch(/create it in the cockpit/i);
    }
  });
});
