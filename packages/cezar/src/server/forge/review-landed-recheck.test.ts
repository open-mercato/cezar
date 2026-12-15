import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { managerMessageSchema, type Goal, type GoalTaskRef, type Manager, type ManagerMessage } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../../runs/store.ts';
import { createReviewPublishReceipts, type ReviewPublishDeps } from '../../managers/review-publish-receipts.ts';
import { goalRoutineInput, goalRoutineTasks, projectGoalRoutineWork } from '../../managers/goal-routine-checklist.ts';
import { summarizeGoal } from '../../managers/routines.ts';
import { createReviewPublishTask } from './review-publish-task.ts';

// A post recorded as failed that GitHub accepted anyway re-checks itself (item-e188be).
const day1 = '2026-12-05T09:00:00.000Z';
const startedAt = '2026-12-05T10:00:00.000Z';
const projectId = 'acme';
const prUrl = 'https://github.com/acme/shop/pull/106';
const endpoint = 'repos/acme/shop/pulls/106';
const head = 'a'.repeat(40);
const manager = {
  id: 'mgr', name: 'Shop Manager', instructions: '', avatar: 0, projects: [projectId], cronMinutes: 0,
  jobs: [{ id: 'job-1', name: 'Reviews', prompt: 'Review', everyMinutes: 1440, enabled: true, lastRunAt: day1 }],
  createdAt: day1, updatedAt: day1,
} satisfies Manager;
const ref: GoalTaskRef = { projectId, runId: 'r6', linkedAt: day1, job: { id: 'job-1', requestedAt: day1 } };
const goal: Goal = {
  id: 'reviews', managerId: manager.id, title: 'Reviews', kind: 'ongoing', status: 'active',
  taskRefs: [ref], routineRefs: [{ kind: 'manager-job', jobId: 'job-1', linkedAt: day1 }], createdAt: day1, updatedAt: day1,
};
const run = {
  id: 'r6', status: 'done', title: '106: review', workflow: 'review-pr', archived: false, steps: [], finishedAt: day1,
  createdAt: day1, referencedPullRequestUrl: prUrl, startedByManager: { id: manager.id, name: manager.name },
} as unknown as RunRecord;
const failedCard = managerMessageSchema.parse({
  id: 'c6', seq: 0, at: day1, kind: 'assistant', turn: 'chat', text: '', streaming: false, commands: [],
  ask: { id: 'pr-106-review', about: [{ task: `${projectId}/r6` }], preview: { kind: 'review', prUrl }, questions: [{ header: '106 post', question: 'Post the review of #106?', multiSelect: false, options: [{ label: 'Post', description: '' }, { label: 'Don’t post', description: '' }] }] },
  askAnswer: '106 post: Post selected',
  reviewPublishReceipt: {
    status: 'failed', action: 'comment', prNumber: 106, prUrl, projectId, headSha: head, liveHead: true, commentCount: 11, includesBody: false,
    attemptId: 'a43374b9-77f0-4e6c-962f-599fc197b51e', startedAt, error: 'Pending review 501. Validation Failed', failure: 'ambiguous', retryable: false, forgeReviewId: 501,
  },
});
const scope = { managerId: manager.id, goalId: goal.id, messageId: 'c6' };

function summary(message: ManagerMessage) {
  const byProject = new Map([[projectId, new Map([[run.id, run]])]]);
  const input = goalRoutineInput(manager, goal, [message]);
  const routine = projectGoalRoutineWork(goalRoutineTasks(manager, input, byProject), input, byProject);
  return summarizeGoal(manager, goal, { memoryCount: () => 0, allMessages: () => [message] }, byProject, undefined, routine);
}
const prRow = (message: ManagerMessage) => summary(message).routineItems?.find((item) => item.subject?.kind === 'pr');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cez-landed-'));
  vi.stubEnv('CEZ_DRY_RUN', '0');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { force: true, recursive: true });
});

function fixture(reviews: object[]) {
  const request = vi.fn(async (_host: string, method: 'GET' | 'POST', path: string): Promise<string> => {
    if (method === 'GET' && path === 'user') return JSON.stringify({ login: 'Reviewer' });
    if (method === 'GET' && path.startsWith(`${endpoint}/reviews?`)) return JSON.stringify(reviews);
    throw new Error(`Unexpected forge request ${method} ${path}`);
  });
  const forge = createReviewPublishTask(request);
  let disk = JSON.stringify(failedCard);
  const deps: ReviewPublishDeps = {
    goalMessage: () => managerMessageSchema.parse(JSON.parse(disk)),
    workspaceMessage: () => undefined,
    decorate: async (_id, message) => message,
    taskQuestions: async () => [],
    nextSeq: () => 1,
    persist: (_scope, message) => { disk = JSON.stringify(message); return managerMessageSchema.parse(JSON.parse(disk)); },
    closeWorkspace: vi.fn(),
    closeTask: vi.fn(),
    publish: vi.fn(),
    reconcile: (_scope, receipt) => forge.reconcile({ root: dir, dataDir: join(dir, '.ai', 'cezar'), projectId }, receipt),
  };
  return { request, service: createReviewPublishReceipts(deps), saved: () => managerMessageSchema.parse(JSON.parse(disk)) };
}

const mine = (id: number, submitted = '2026-12-05T10:00:09Z') =>
  ({ id, state: 'COMMENTED', commit_id: head, submitted_at: submitted, user: { login: 'reviewer' } });

describe('a failed review post re-checks GitHub (item-e188be)', () => {
  it('marks the receipt posted with the user’s review at that head, and the goal row ticks', async () => {
    expect(prRow(failedCard)).toMatchObject({ state: 'failed', needsYou: true });
    const { service, saved } = fixture([
      { ...mine(400), user: { login: 'someone-else' } },
      { ...mine(401), commit_id: 'b'.repeat(40) },
      mine(502, '2026-12-05T10:01:00Z'),
      mine(501),
    ]);
    await service.refresh(scope);
    const receipt = saved().kind === 'assistant' ? (saved() as Extract<ManagerMessage, { kind: 'assistant' }>).reviewPublishReceipt : undefined;
    expect(receipt).toMatchObject({ status: 'posted', reviewUrl: `${prUrl}#pullrequestreview-501`, submittedAt: '2026-12-05T10:00:09Z' });
    expect(receipt).not.toHaveProperty('forgeReviewId');
    expect(prRow(saved())).toMatchObject({ state: 'done' });
    expect(summary(saved()).attention?.routineSteps).toBeUndefined();
  });

  it('keeps the receipt failed when GitHub has no review by the user at that head, and does not ask again at once', async () => {
    const { service, saved, request } = fixture([{ ...mine(401), commit_id: 'b'.repeat(40) }, { ...mine(400), state: 'PENDING' }]);
    await service.refresh(scope);
    await service.refresh(scope);
    expect(saved()).toEqual(failedCard);
    expect(request.mock.calls.filter(([, , path]) => path.startsWith(`${endpoint}/reviews?`))).toHaveLength(1);
  });

  it('never asks GitHub in dry-run mode', async () => {
    vi.stubEnv('CEZ_DRY_RUN', '1');
    const { service, saved, request } = fixture([mine(501)]);
    await service.refresh(scope);
    expect(request).not.toHaveBeenCalled();
    expect(saved()).toEqual(failedCard);
  });
});
