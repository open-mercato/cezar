import { describe, expect, it, vi } from 'vitest';
import { managerMessageSchema, REVIEW_HEAD_MOVED, reviewCardMatchesGoal, type ManagerMessage } from '@open-mercato/cezar-contract';
import { createReviewPublishReceipts, unconfirmedReviewReceiptIds, type ReviewPublishDeps } from './review-publish-receipts.ts';
import { verifyPublishedReview } from '../server/forge/review-publish-result.ts';

const scope = { managerId: 'ws', goalId: 'goal', messageId: 'review' };
const prUrl = 'https://github.com/acme/widget/pull/42';
const reviewUrl = `${prUrl}#pullrequestreview-88`;
const taskKey = 'r:widget:run:ask';
const approval = [
  'Publish: Post selected',
  'Match these selected IDs to the exact recovered drafts from task "widget/run".',
  'Review draft edits: [{"id":"first","body":"the edited comment"}]',
  'Post items: first · skip: second · state: request-changes · body: skip',
].join('\n');
const discard = 'Publish: Don’t post. Publish nothing; keep the drafts local.';
const asked: Extract<ManagerMessage, { kind: 'assistant' }> = {
  id: scope.messageId,
  kind: 'assistant',
  seq: 4,
  streaming: false,
  commands: [],
  turn: 'chat',
  at: '2026-12-03T10:00:00.000Z',
  text: 'Ready to review.',
  ask: {
    about: [{ pr: 42 }, { task: 'widget/run', ask: 'ask' }],
    questions: [{ header: 'Publish', question: 'Post the review?', options: [{ label: 'Post' }, { label: 'Discard' }] }],
    preview: {
      kind: 'review',
      report: 'widget/run',
      prUrl,
      recoveredItems: true,
      items: [{ id: 'first', body: 'First comment' }, { id: 'second', body: 'Second comment' }],
    },
  },
};

function fixture() {
  let disk = JSON.stringify(asked);
  const deliver = vi.fn<NonNullable<ReviewPublishDeps['deliver']>>(async () => undefined);
  const evidence = vi.fn<NonNullable<ReviewPublishDeps['evidence']>>(async () => ({}));
  const verify = vi.fn<NonNullable<ReviewPublishDeps['verify']>>(async () => undefined);
  const closeTask = vi.fn<ReviewPublishDeps['closeTask']>(async (key) => {
    const item = (await deps.taskQuestions(scope.managerId)).find((candidate) => candidate.key === key);
    return item ? { ok: true, item: { ...item, closed: { reason: 'answered', at: asked.at } } }
      : { ok: false, status: 404, error: 'Question not found' };
  });
  const deps: ReviewPublishDeps = {
    goalMessage: () => managerMessageSchema.parse(JSON.parse(disk)),
    workspaceMessage: () => undefined,
    decorate: async (_id, message) => message,
    taskQuestions: async () => [{
      key: taskKey, source: { kind: 'task', projectId: 'widget', runId: 'run', title: 'Review', status: 'waiting' },
      cardId: 'ask', askedAt: asked.at, questions: asked.ask!.questions, preview: asked.ask!.preview,
      older: false,
    }],
    nextSeq: () => 10,
    persist: (_scope, message) => {
      disk = JSON.stringify(message);
      return managerMessageSchema.parse(JSON.parse(disk));
    },
    closeWorkspace: vi.fn(),
    closeTask,
    deliver,
    evidence,
    verify,
    now: () => Date.parse('2026-12-03T10:01:00.000Z'),
  };
  return { deps, deliver, evidence, verify, closeTask, service: createReviewPublishReceipts(deps) };
}

const receiptFrom = (reply: Awaited<ReturnType<ReturnType<typeof createReviewPublishReceipts>['mutate']>>) => {
  if (!('message' in reply) || reply.message.kind !== 'assistant' || !reply.message.reviewPublishReceipt) throw new Error(JSON.stringify(reply));
  return reply.message.reviewPublishReceipt;
};

describe('review publish receipt', () => {
  it.each([
    'Review draft edits: {"first":"not a list"}',
    'Review draft edits:',
    'Review draft edits:[]',
    'Review draft edits: [{"id":"first","body":"   "}]',
    'Review draft edits: [{"id":"first","body":"One"},{"id":"first","body":"Two"}]',
    'Review draft edits: [{"id":"other","body":"Unknown draft"}]',
    'Review draft edits: []\nReview draft edits: []',
  ])('refuses invalid edits before writing a receipt (%s)', async (line) => {
    const { deps, service, deliver } = fixture();
    const persist = vi.fn(deps.persist);
    deps.persist = persist;
    const answer = approval.replace(/^Review draft edits:.*$/m, line);
    expect(await service.mutate(scope, { operation: 'submit', answer })).toMatchObject({ status: 409 });
    expect(persist).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('preserves the approved answer bytes and leaves a known skipped draft out of the receipt count', async () => {
    const { deps, service, deliver } = fixture();
    const answer = approval.replace(/^Review draft edits:.*$/m,
      'Review draft edits: [ {"id":"first","body":" First \\n line "}, {"id":"second","body":"Skipped"} ]');
    const posting = receiptFrom(await service.mutate(scope, { operation: 'submit', answer }));
    expect(posting).toMatchObject({ status: 'posting', commentCount: 1, includesBody: false });
    expect(deps.goalMessage(scope)).toMatchObject({ askAnswer: answer });
    expect(deliver).toHaveBeenCalledWith(scope, posting, answer, expect.any(String));
  });

  it('posts to its own review when the question mentions another task, and refuses disagreeing structured refs', async () => {
    const questions = [{ header: 'Publish', question: 'Post the review? It builds on [[task:gadget/other]].', options: [{ label: 'Post' }, { label: 'Discard' }] }];
    const mentions = fixture();
    const card = { ...asked, ask: { ...asked.ask!, questions } };
    let disk: ManagerMessage = card;
    mentions.deps.goalMessage = () => disk;
    mentions.deps.persist = (_scope, message) => (disk = message);
    const item = (await mentions.deps.taskQuestions(scope.managerId))[0]!;
    mentions.deps.taskQuestions = async () => [{ ...item, questions }];
    const service = createReviewPublishReceipts(mentions.deps);
    expect(receiptFrom(await service.mutate(scope, { operation: 'submit', answer: approval })))
      .toMatchObject({ status: 'posting', prNumber: 42, report: 'widget/run' });
    expect(mentions.deliver).toHaveBeenCalledOnce();

    // A structured `about` task that disagrees with the draft's report still refuses.
    const conflict = fixture();
    conflict.deps.goalMessage = () => ({ ...asked, ask: { ...asked.ask!, about: [{ pr: 42 }, { task: 'widget/other' }] } });
    conflict.deps.taskQuestions = async () => [];
    expect(await createReviewPublishReceipts(conflict.deps).mutate(scope, { operation: 'submit', answer: approval }))
      .toMatchObject({ status: 409, error: 'This card names more than one review. Open the latest card.' });
    expect(conflict.deliver).not.toHaveBeenCalled();
  });

  it('lets no [[task:…]] chip tie a card to a task question', async () => {
    const { deps, deliver } = fixture();
    const questions = [{ header: 'Publish', question: 'Post the review from [[task:widget/run]]?', options: [{ label: 'Post' }, { label: 'Discard' }] }];
    const { report: _report, ...preview } = asked.ask!.preview!;
    deps.goalMessage = () => ({ ...asked, ask: { questions, about: [{ pr: 42 }], preview } });
    const item = (await deps.taskQuestions(scope.managerId))[0]!;
    deps.taskQuestions = async () => [{ ...item, questions, preview }];
    expect(await createReviewPublishReceipts(deps).mutate(scope, { operation: 'submit', answer: approval, taskQuestionKey: taskKey }))
      .toMatchObject({ status: 409, error: expect.stringContaining('does not name its review task') });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('treats drafts from a dispatched child of the card’s review task as the same review', async () => {
    const trees: Record<string, string> = { 'widget/child': 'widget/root', 'widget/root': 'widget/root', 'widget/other': 'widget/other' };
    const reviewTree = async (ref: string) => trees[ref];
    const preview = { ...asked.ask!.preview!, report: 'widget/child' };
    const card = (task: string): ManagerMessage => ({ ...asked, ask: { ...asked.ask!, about: [{ pr: 42 }, { task }], preview } });
    const child = fixture();
    let disk = card('widget/root');
    child.deps.goalMessage = () => disk;
    child.deps.persist = (_scope, message) => (disk = message);
    child.deps.taskQuestions = async () => [];
    expect(receiptFrom(await createReviewPublishReceipts({ ...child.deps, reviewTree }).mutate(scope, { operation: 'submit', answer: approval })))
      .toMatchObject({ status: 'posting', prNumber: 42, report: 'widget/child' });
    expect(child.deliver).toHaveBeenCalledOnce();

    // Two unrelated review trees still refuse.
    const unrelated = fixture();
    unrelated.deps.goalMessage = () => card('widget/other');
    unrelated.deps.taskQuestions = async () => [];
    expect(await createReviewPublishReceipts({ ...unrelated.deps, reviewTree }).mutate(scope, { operation: 'submit', answer: approval }))
      .toMatchObject({ status: 409, error: 'This card names more than one review. Open the latest card.' });
    expect(unrelated.deliver).not.toHaveBeenCalled();
  });

  it('pins drafts a dispatched child wrote, through its root’s PR pin, so a moved PR head is refused', async () => {
    const reviewed = 'a'.repeat(40);
    const moved = 'b'.repeat(40);
    // Like the server's pin: the run's own PR pin, else its tree root's, else the drafted head.
    const pins: Record<string, string | undefined> = { 'widget/root': moved, 'widget/child': undefined };
    const pin = vi.fn<NonNullable<ReviewPublishDeps['pin']>>(async (_scope, report, hint) =>
      ({ prUrl, headSha: pins[report] ?? (report === 'widget/child' ? pins['widget/root'] : undefined) ?? hint.headSha ?? moved, projectId: 'widget' }));
    const reviewTree = async (ref: string) => (ref === 'widget/child' || ref === 'widget/root' ? 'widget/root' : undefined);
    const { deps, deliver } = fixture();
    const preview = { ...asked.ask!.preview!, report: 'widget/child', reviewHeadSha: reviewed };
    deps.goalMessage = () => ({ ...asked, ask: { ...asked.ask!, about: [{ pr: 42 }, { task: 'widget/root' }], preview } });
    deps.taskQuestions = async () => [];
    expect(await createReviewPublishReceipts({ ...deps, pin, reviewTree }).mutate(scope, { operation: 'submit', answer: approval }))
      .toMatchObject({ status: 409, error: REVIEW_HEAD_MOVED });
    expect(pin).toHaveBeenCalledWith(scope, 'widget/child', expect.anything());
    expect(deliver).not.toHaveBeenCalled();
  });

  it('refuses a linked draft with the same comments but a different pull request', async () => {
    const { deps, service, deliver } = fixture();
    const [item] = await deps.taskQuestions(scope.managerId);
    deps.taskQuestions = async () => [{ ...item!, preview: { ...item!.preview, prUrl: prUrl.replace('/acme/', '/other/') } }];
    expect(await service.mutate(scope, { operation: 'submit', answer: approval })).toMatchObject({ status: 409 });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('refuses a stale card replaced while locating its stored draft', async () => {
    const { deps, service, deliver } = fixture();
    let source = asked;
    deps.goalMessage = () => source;
    const persist = vi.fn<ReviewPublishDeps['persist']>((_scope, message) => (source = message));
    deps.persist = persist;
    deps.decorate = async (_id, message) => {
      source = { ...asked, ask: { ...asked.ask!, preview: { ...asked.ask!.preview!, body: 'New review' } } };
      return message;
    };
    expect(await service.mutate(scope, { operation: 'submit', answer: approval, taskQuestionKey: taskKey }))
      .toMatchObject({ status: 409, error: 'This review card is closed. Open the latest card.' });
    expect(persist).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('keeps the approved card slot and only posts after confirming the bound result on the forge', async () => {
    const { service, deps, deliver, evidence, verify } = fixture();
    const selected = { operation: 'submit', answer: approval, taskQuestionKey: taskKey } as const;
    const posting = receiptFrom(await service.mutate(scope, selected));
    expect(posting).toMatchObject({ status: 'posting', action: 'request-changes', prNumber: 42, commentCount: 1 });
    expect(deps.goalMessage(scope)).toMatchObject({ id: asked.id, seq: asked.seq, askAnswer: approval });
    expect(deliver).toHaveBeenCalledWith(scope, posting, approval, expect.stringContaining('CEZ:REVIEW-RESULT'));
    if (posting.status !== 'posting') throw new Error('Expected posting');

    const restarted = createReviewPublishReceipts(deps);
    evidence.mockResolvedValueOnce({ text: `I posted the review. ${reviewUrl}` });
    expect(receiptFrom(await restarted.refresh(scope))).toEqual(posting);
    expect(verify).not.toHaveBeenCalled();

    evidence.mockResolvedValue({ text: `CEZ:REVIEW-RESULT ${posting.attemptId} ${reviewUrl}` });
    verify.mockResolvedValue(reviewUrl);
    const posted = receiptFrom(await restarted.refresh(scope));
    expect(posted).toMatchObject({ status: 'posted', reviewUrl });
    expect(receiptFrom(await restarted.mutate(scope, selected))).toEqual(posted);
    expect(receiptFrom(await restarted.mutate(scope, { operation: 'retry', attemptId: posting.attemptId }))).toEqual(posted);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('preserves selected thread IDs across a definite refusal and prevents a mismatched approval', async () => {
    const { deps, service, deliver } = fixture();
    const selection = { report: 'widget/run', prUrl, headSha: 'a'.repeat(40), ids: ['PRRT_first'] };
    const withThreads = (target: typeof selection) => approval.replace('Post items:', `Resolve review threads: ${JSON.stringify(target)}\nPost items:`);
    const wrong = await service.mutate(scope, { operation: 'submit', answer: withThreads({ ...selection, prUrl: prUrl.replace('/acme/', '/other/') }) });
    expect(wrong).toMatchObject({ status: 409 });
    expect(deliver).not.toHaveBeenCalled();
    const answer = withThreads(selection);
    deliver.mockResolvedValueOnce({ refused: 'Account disconnected.' });
    const failed = receiptFrom(await service.mutate(scope, { operation: 'submit', answer }));
    expect(failed.status).toBe('failed');
    if (failed.status !== 'failed') throw new Error('Expected failed');
    const restarted = createReviewPublishReceipts(deps);
    await restarted.mutate(scope, { operation: 'retry', attemptId: failed.attemptId });
    expect(deliver.mock.calls.map((call) => call[2])).toEqual([answer, answer]);
  });

  it('retries a definite refusal once per attempt and replays the entire persisted answer after reload', async () => {
    const { service, deps, deliver } = fixture();
    deliver.mockResolvedValueOnce({ refused: 'Account disconnected.' });
    const first = receiptFrom(await service.mutate(scope, { operation: 'submit', answer: approval }));
    expect(first).toMatchObject({ status: 'failed', retryable: true, error: 'Account disconnected.' });
    if (first.status !== 'failed') throw new Error('Expected failure');
    const restarted = createReviewPublishReceipts(deps);
    const retry = { operation: 'retry', attemptId: first.attemptId } as const;
    const results = await Promise.all([restarted.mutate(scope, retry), restarted.mutate(scope, retry)]);
    const second = receiptFrom(results[0]!);
    expect(second).toMatchObject({ status: 'posting', action: 'request-changes', commentCount: 1 });
    expect(second).not.toHaveProperty('attemptId', first.attemptId);
    expect(receiptFrom(results[1]!)).toEqual(second);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls.map((call) => call[2])).toEqual([approval, approval]);
  });

  it('checks an uncertain submission without dispatching it again', async () => {
    const { service, deliver, evidence, verify } = fixture();
    deliver.mockRejectedValueOnce(new Error('Lost delivery connection'));
    const failed = receiptFrom(await service.mutate(scope, { operation: 'submit', answer: approval }));
    expect(failed).toMatchObject({ status: 'failed', retryable: false });
    if (failed.status !== 'failed') throw new Error('Expected failure');
    await service.mutate(scope, { operation: 'retry', attemptId: failed.attemptId });
    evidence.mockResolvedValue({ text: `CEZ:REVIEW-RESULT ${failed.attemptId} ${reviewUrl}` });
    verify.mockResolvedValue(reviewUrl);
    expect(receiptFrom(await service.mutate(scope, { operation: 'check', attemptId: failed.attemptId }))).toMatchObject({ status: 'posted', reviewUrl });
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('persists discard and closes the linked task draft without sending a posting message', async () => {
    const { service, deps, deliver, closeTask } = fixture();
    const selected = { operation: 'submit', answer: discard, taskQuestionKey: taskKey } as const;
    const settled = receiptFrom(await service.mutate(scope, selected));
    expect(settled).toMatchObject({ status: 'discarded', prNumber: 42, taskQuestionKey: taskKey, taskQuestionSettled: true });
    expect(receiptFrom(await createReviewPublishReceipts(deps).mutate(scope, selected))).toEqual(settled);
    expect(closeTask).toHaveBeenCalledExactlyOnceWith(taskKey);
    expect(deliver).not.toHaveBeenCalled();
  });

  it.each(['inline', 'stored'])('discards the displayed %s card when the linked task question has already closed', async (draftSource) => {
    const { deps, deliver, closeTask } = fixture();
    const [linked] = await deps.taskQuestions(scope.managerId);
    const unrelated = { ...linked!, key: 'r:widget:run:unrelated', cardId: 'unrelated' };
    deps.taskQuestions = async () => [
      { ...linked!, closed: { reason: 'answered', at: asked.at } },
      unrelated,
    ];
    if (draftSource === 'stored') {
      const { preview, ...ask } = asked.ask!;
      deps.persist(scope, { ...asked, ask });
      deps.decorate = async (_id, message) => ({ ...message, ask: { ...ask, preview } });
    }
    const publish = vi.fn(async () => ({ reviewUrl }));
    const service = createReviewPublishReceipts({ ...deps, publish });
    const discardInput = { operation: 'submit', answer: discard } as const;
    expect(await service.mutate(scope, { ...discardInput, taskQuestionKey: unrelated.key })).toMatchObject({ status: 409 });
    expect(receiptFrom(await service.mutate(scope, discardInput))).toMatchObject({ status: 'discarded', prNumber: 42 });
    expect(deps.goalMessage(scope)).toMatchObject({ id: scope.messageId, askAnswer: discard });
    expect(receiptFrom(await service.refresh(scope))).toMatchObject({ status: 'discarded' });
    expect(closeTask).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it.each(['refused', 'threw'] as const)('keeps discard when task closure %s and checks only that request again', async (failure) => {
    const { deps, closeTask, deliver } = fixture();
    const publish = vi.fn(async () => ({ reviewUrl }));
    const reconcile = vi.fn(async () => ({ reviewUrl }));
    if (failure === 'refused') closeTask.mockResolvedValueOnce({ ok: false, status: 409, error: 'Storage unavailable' });
    else closeTask.mockRejectedValueOnce(new Error('Storage unavailable'));
    const service = createReviewPublishReceipts({ ...deps, publish, reconcile });
    const first = receiptFrom(await service.mutate(scope, { operation: 'submit', answer: discard, taskQuestionKey: taskKey }));
    if (first.status !== 'discarded' || !first.attemptId) throw new Error('Expected discard closure tracking');
    expect(first.taskQuestionSettled).toBeUndefined();
    const [original] = await deps.taskQuestions(scope.managerId);
    deps.taskQuestions = async () => [{ ...original!, key: 'r:widget:run:successor' }, original!];
    const restored = createReviewPublishReceipts({ ...deps, publish, reconcile });
    const check = { operation: 'check', attemptId: first.attemptId } as const;
    expect(receiptFrom(await restored.mutate(scope, check))).toMatchObject({ status: 'discarded', taskQuestionKey: taskKey, taskQuestionSettled: true });
    expect(receiptFrom(await restored.mutate(scope, check))).toMatchObject({ status: 'discarded', taskQuestionSettled: true });
    expect(closeTask.mock.calls).toEqual([[taskKey], [taskKey]]);
    expect(publish).not.toHaveBeenCalled();
    expect(reconcile).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('refuses to deliver through the manager when the linked task question has already closed', async () => {
    const { deps, deliver } = fixture();
    const service = createReviewPublishReceipts({ ...deps, taskQuestions: async () => [] });
    expect(await service.mutate(scope, { operation: 'submit', answer: approval })).toMatchObject({ status: 409 });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('refuses a second open question on the linked task for both post and discard', async () => {
    const { deps, deliver, closeTask } = fixture();
    const [original] = await deps.taskQuestions(scope.managerId);
    const unrelated = { ...original!, key: 'r:widget:run:unrelated', cardId: 'unrelated' };
    deps.taskQuestions = async () => [original!, unrelated];
    const service = createReviewPublishReceipts(deps);
    for (const answer of [approval, discard]) {
      expect(await service.mutate(scope, { operation: 'submit', answer, taskQuestionKey: unrelated.key }))
        .toMatchObject({ status: 409, error: expect.stringContaining('a different review') });
    }
    expect(deliver).not.toHaveBeenCalled();
    expect(closeTask).not.toHaveBeenCalled();
    deps.confirmSuccessor = async (_scope, report, linked, picked) => report === 'widget/run' && linked === 'ask' && picked === unrelated.key;
    expect(receiptFrom(await service.mutate(scope, { operation: 'submit', answer: discard, taskQuestionKey: unrelated.key }))).toMatchObject({ status: 'discarded' });
    expect(closeTask).toHaveBeenCalledExactlyOnceWith(unrelated.key);
  });

  it('does not rebind an identical displayed draft to a changed head', async () => {
    const { deps, deliver } = fixture();
    const headA = 'a'.repeat(40);
    const headB = 'b'.repeat(40);
    const preview = { ...asked.ask!.preview!, reviewHeadSha: headA };
    deps.decorate = async (_id, message) => ({ ...message, ask: { ...message.ask!, preview } });
    deps.pin = async () => ({ prUrl, headSha: headB });
    const service = createReviewPublishReceipts(deps);
    expect(await service.mutate(scope, { operation: 'submit', answer: approval, preview }))
      .toMatchObject({ status: 409, error: expect.stringContaining('moved past the reviewed commit') });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('settles the linked ask on late success and checks unconfirmed posted threads without publishing again', async () => {
    const { deps, closeTask } = fixture();
    const preview = asked.ask!.preview!;
    const publish = vi.fn(async () => ({ error: 'Synthetic lost response', retryable: false }));
    const reconcile = vi.fn<NonNullable<ReviewPublishDeps['reconcile']>>(async () => undefined);
    const service = createReviewPublishReceipts({ ...deps, publish, reconcile });
    const first = receiptFrom(await service.mutate(scope, { operation: 'submit', answer: approval, preview }, async () => undefined));
    if (first.status !== 'posting') throw new Error('Expected posting');
    await vi.waitFor(() => expect(deps.goalMessage(scope)).toMatchObject({ reviewPublishReceipt: { status: 'failed' } }));
    expect(closeTask).not.toHaveBeenCalled();
    reconcile.mockResolvedValueOnce({ reviewUrl, threads: { resolved: [], unconfirmed: ['PRRT_one'] } });
    expect(receiptFrom(await service.refresh(scope))).toMatchObject({ status: 'posted', reviewUrl });
    expect(closeTask).toHaveBeenCalledExactlyOnceWith(taskKey);
    reconcile.mockResolvedValueOnce({ reviewUrl, threads: { resolved: ['PRRT_one'], unconfirmed: [] } });
    const checked = receiptFrom(await service.mutate(scope, { operation: 'check', attemptId: first.attemptId }));
    expect(checked).toMatchObject({ status: 'posted', threads: { resolved: ['PRRT_one'], unconfirmed: [] } });
    expect(closeTask).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each(['provider refusal', 'thrown error'] as const)('retries exact ask settlement after a %s without reposting', async (failure) => {
    const { deps, closeTask } = fixture();
    const [original] = await deps.taskQuestions(scope.managerId);
    const successor = { ...original!, key: 'r:widget:run:successor', cardId: 'ask' };
    const submittedAt = '2026-12-03T10:01:07.000Z';
    const publish = vi.fn(async () => ({ reviewUrl, submittedAt }));
    if (failure === 'provider refusal') closeTask.mockResolvedValueOnce({ ok: false, status: 409, error: 'Project temporarily unavailable' });
    else closeTask.mockRejectedValueOnce(new Error('Synthetic close error'));
    const posting = createReviewPublishReceipts({ ...deps, publish });
    const first = receiptFrom(await posting.mutate(scope, { operation: 'submit', answer: approval, preview: asked.ask!.preview! }, async () => undefined));
    if (first.status !== 'posting') throw new Error('Expected posting');
    await vi.waitFor(() => {
      expect(deps.goalMessage(scope)).toMatchObject({ reviewPublishReceipt: { status: 'posted', reviewUrl } });
      expect(closeTask).toHaveBeenCalledExactlyOnceWith(taskKey);
    });
    deps.taskQuestions = async () => [successor, original!];
    const reloaded = createReviewPublishReceipts({ ...deps, publish });
    const check = { operation: 'check', attemptId: first.attemptId } as const;
    expect(receiptFrom(await reloaded.mutate(scope, check))).toMatchObject({ status: 'posted', reviewUrl, submittedAt, taskQuestionSettled: true });
    await reloaded.mutate(scope, check);
    expect(closeTask.mock.calls).toEqual([[taskKey], [taskKey]]);
    expect(publish).toHaveBeenCalledOnce();
  });

  it.each(['none', '"none"'] as const)('binds only the explicitly selected none ID to an edit (%s)', async (wire) => {
    const { deps, deliver } = fixture();
    const preview = { ...asked.ask!.preview!, items: [{ id: 'none', body: 'Legacy comment' }] };
    deps.decorate = async (_id, message) => ({ ...message, ask: { ...message.ask!, preview } });
    deps.taskQuestions = async () => [{ key: taskKey, source: { kind: 'task', projectId: 'widget', runId: 'run', title: 'Review', status: 'waiting' },
      cardId: 'ask', askedAt: asked.at, questions: asked.ask!.questions, preview, older: false }];
    const service = createReviewPublishReceipts(deps);
    const answer = `Publish: Post selected\nReview draft edits: [{"id":"none","body":"Exact edit."}]\nPost items: ${wire} · state: approve · body: skip`;
    const sent = receiptFrom(await service.mutate(scope, { operation: 'submit', answer, preview }));
    expect(sent).toMatchObject({ status: 'posting', action: 'approve', commentCount: wire === 'none' ? 0 : 1, includesBody: false });
    expect(deliver).toHaveBeenCalledWith(scope, sent, answer, expect.any(String));
  });

  it('binds a blind goal to its workspace draft without accepting submitted draft bytes as authority', async () => {
    const { deps } = fixture();
    const headSha = 'a'.repeat(40);
    const preview = { ...asked.ask!.preview!, reviewHeadSha: headSha };
    let blind = { ...asked, ask: { about: [{ pr: 42 }, { task: 'widget/run' }], questions: asked.ask!.questions } } as ManagerMessage;
    const donor = { ...asked, id: 'manager-draft', ask: { ...asked.ask!, preview } };
    deps.goalMessage = () => blind;
    deps.workspaceMessage = ({ messageId }) => messageId === donor.id ? donor : undefined;
    deps.persist = (_scope, message) => (blind = message);
    deps.pin = async () => ({ prUrl, headSha });
    const publish = vi.fn(async () => ({ reviewUrl, submittedAt: '2026-12-03T10:01:07.000Z' }));
    const service = createReviewPublishReceipts({ ...deps, publish });
    const selected = { operation: 'submit', answer: approval, draftMessageId: donor.id, preview } as const;
    expect(await service.mutate(scope, { ...selected, preview: { ...preview, body: 'Synthetic unapproved change' } }))
      .toMatchObject({ status: 409, error: expect.stringContaining('drafts changed') });
    expect(await service.mutate(scope, { ...selected, draftMessageId: 'stale-draft' })).toMatchObject({ status: 409 });
    expect(publish).not.toHaveBeenCalled();
    const receipt = receiptFrom(await service.mutate(scope, selected, async () => undefined));
    expect(receipt).toMatchObject({ status: 'posting', report: 'widget/run', prUrl, headSha });
    expect(receipt).not.toHaveProperty('taskQuestionKey');
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
  });

  it('keeps the workspace receipt on only the goal tied to its exact report', async () => {
    const { deps, deliver } = fixture();
    const goals = new Map<string, ManagerMessage>();
    let original = asked;
    const goalTasks = new Map([
      ['correct', [{ projectId: 'widget', runId: 'run', prNumber: 42, prUrl }]],
      ['other', [{ projectId: 'other', runId: 'run', prNumber: 42, prUrl: 'https://github.com/fixture-owner/other/pull/42' }]],
    ]);
    deps.workspaceMessage = () => original;
    deps.goalMessage = ({ goalId }) => goals.get(goalId);
    deps.workspaceGoalMatches = async ({ goalId }, source) => reviewCardMatchesGoal(source, goalTasks.get(goalId) ?? []);
    deps.persist = ({ goalId }, message) => {
      original = message;
      if (goalId) goals.set(goalId, message);
      return message;
    };
    const service = createReviewPublishReceipts(deps);
    const selected = { operation: 'submit', answer: discard } as const;
    expect(await service.mutate({ ...scope, goalId: 'other' }, selected)).toMatchObject({ status: 404 });
    expect(goals.size).toBe(0);
    const result = await service.mutate({ ...scope, goalId: 'correct' }, selected);
    expect(receiptFrom(result)).toMatchObject({ status: 'discarded', workspace: true, report: 'widget/run' });
    expect([...goals.keys()]).toEqual(['correct']);
    const receipt = goals.get('correct')!;
    goals.set('other', receipt);
    const advancing = service.mutate({ ...scope, goalId: 'correct' }, { operation: 'next' });
    expect(await service.refresh({ ...scope, goalId: 'other' })).toMatchObject({ status: 404 });
    await advancing;
    expect(deliver).not.toHaveBeenCalled();
  });

  it('binds a standalone card with a PR link and no stored head to the live commit', async () => {
    const { deps } = fixture();
    const headSha = 'a'.repeat(40);
    const preview = { kind: 'review' as const, prUrl, body: 'Exact synthetic summary.' };
    let card: ManagerMessage = { ...asked, ask: { questions: asked.ask!.questions, about: [{ pr: 42 }], preview } };
    deps.goalMessage = () => card;
    deps.persist = (_scope, message) => (card = message);
    deps.taskQuestions = async () => [];
    deps.pin = undefined;
    deps.locate = async (_scope, hint) => {
      expect(hint).toEqual({ number: 42, url: prUrl, headSha: undefined });
      return { prUrl, headSha, liveHead: true as const, projectId: 'widget' };
    };
    const publish = vi.fn<NonNullable<ReviewPublishDeps['publish']>>(async () => ({ reviewUrl, submittedAt: '2026-12-03T10:01:07.000Z' }));
    const service = createReviewPublishReceipts({ ...deps, publish });
    const answer = 'Publish: Post selected\nPost items: none · state: approve · body: skip';
    const receipt = receiptFrom(await service.mutate(scope, { operation: 'submit', answer, preview }, async () => undefined));
    expect(receipt).toMatchObject({
      status: 'posting', action: 'approve', prNumber: 42, prUrl, headSha, liveHead: true, commentCount: 0, includesBody: false,
    });
    expect(receipt).not.toHaveProperty('report');
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    expect(publish.mock.calls[0]?.[1]).toMatchObject({ answer, receipt: expect.objectContaining({ liveHead: true, headSha }) });
  });

  it('posts to the declared PR when the question mentions another repository’s PR', async () => {
    const { deps } = fixture();
    const preview = { kind: 'review' as const, prUrl, body: 'Exact synthetic summary.' };
    const questions = [{
      header: 'Publish',
      question: 'Approve [[pr:widget/42]]? Note: pinned 5 commits newer than [[pr:gadget/9001]].',
      options: [{ label: 'Post' }, { label: 'Discard' }],
    }];
    let card: ManagerMessage = { ...asked, ask: { questions, about: [{ pr: 42 }], preview } };
    deps.goalMessage = () => card;
    deps.persist = (_scope, message) => (card = message);
    deps.taskQuestions = async () => [];
    deps.pin = undefined;
    const locate = vi.fn(async (_scope: unknown, hint: unknown, project?: string) => {
      expect(hint).toEqual({ number: 42, url: prUrl, headSha: undefined });
      // The prUrl's repository decides the project, never a chip in the text.
      expect(project).toBeUndefined();
      return { prUrl, headSha: 'a'.repeat(40), liveHead: true as const, projectId: 'widget' };
    });
    const publish = vi.fn<NonNullable<ReviewPublishDeps['publish']>>(async () => ({ reviewUrl, submittedAt: '2026-12-03T10:01:07.000Z' }));
    const service = createReviewPublishReceipts({ ...deps, locate, publish });
    const answer = 'Publish: Post selected\nPost items: none · state: approve · body: skip';
    expect(receiptFrom(await service.mutate(scope, { operation: 'submit', answer, preview }, async () => undefined)))
      .toMatchObject({ status: 'posting', action: 'approve', prNumber: 42, prUrl });
    expect(locate).toHaveBeenCalledOnce();
  });

  it('lets no text chip pick the project for a same-numbered PR', async () => {
    const { deps } = fixture();
    const questions = [{
      header: 'Publish',
      question: 'Approve [[pr:gadget/42]]? It mirrors [[pr:widget/42]].',
      options: [{ label: 'Post' }, { label: 'Discard' }],
    }];
    const ambiguous = 'This pull request number matches more than one GitHub repository. The card needs a repository link.';
    const projects: (string | undefined)[] = [];
    const locate = vi.fn(async (_scope: unknown, hint: { url?: string }, project?: string) => {
      projects.push(project);
      return hint.url ? { prUrl, headSha: 'a'.repeat(40), liveHead: true as const, projectId: 'widget' } : { error: ambiguous };
    });
    const publish = vi.fn<NonNullable<ReviewPublishDeps['publish']>>(async () => ({ reviewUrl, submittedAt: '2026-12-03T10:01:07.000Z' }));
    deps.taskQuestions = async () => [];
    deps.pin = undefined;
    const answer = 'Publish: Post selected\nPost items: none · state: approve · body: skip';
    // A chip from another project with the same number: the prUrl's repository still decides.
    const linked = { kind: 'review' as const, prUrl, body: 'Exact synthetic summary.' };
    let card: ManagerMessage = { ...asked, ask: { questions, about: [{ pr: 42 }], preview: linked } };
    deps.goalMessage = () => card;
    deps.persist = (_scope, message) => (card = message);
    const service = createReviewPublishReceipts({ ...deps, locate, publish });
    expect(receiptFrom(await service.mutate(scope, { operation: 'submit', answer, preview: linked }, async () => undefined)))
      .toMatchObject({ status: 'posting', prNumber: 42, prUrl, projectId: 'widget' });
    // No prUrl and no task: every project is searched, and an ambiguous number refuses.
    const unlinked = { kind: 'review' as const, body: 'Exact synthetic summary.' };
    card = { ...asked, ask: { questions, about: [{ pr: 42 }], preview: unlinked } };
    const second = fixture();
    second.deps.taskQuestions = async () => [];
    second.deps.pin = undefined;
    second.deps.goalMessage = () => card;
    expect(await createReviewPublishReceipts({ ...second.deps, locate, publish })
      .mutate(scope, { operation: 'submit', answer, preview: unlinked }))
      .toMatchObject({ status: 409, error: ambiguous });
    expect(projects).toEqual([undefined, undefined]);
  });

  it('lets no chip pick the project of an unlinked {pr} card, and treats a PR link in the text as a reference', async () => {
    const { deps } = fixture();
    const questions = [{
      header: 'Publish',
      question: 'Approve [[pr:gadget/42]]? It follows [[pr:widget/9]].',
      options: [{ label: 'Post' }, { label: 'Discard' }],
    }];
    const preview = { kind: 'review' as const, body: 'Exact synthetic summary.' };
    let card: ManagerMessage = { ...asked, ask: { questions, about: [{ pr: 42 }], preview } };
    deps.goalMessage = () => card;
    deps.persist = (_scope, message) => (card = message);
    deps.taskQuestions = async () => [];
    deps.pin = undefined;
    const locate = vi.fn(async (_scope: unknown, _hint: unknown, project?: string) => {
      // No prUrl and no task: locate searches every project rather than trusting the chip.
      expect(project).toBeUndefined();
      return { prUrl, headSha: 'a'.repeat(40), liveHead: true as const, projectId: 'widget' };
    });
    const publish = vi.fn<NonNullable<ReviewPublishDeps['publish']>>(async () => ({ reviewUrl, submittedAt: '2026-12-03T10:01:07.000Z' }));
    const answer = 'Publish: Post selected\nPost items: none · state: approve · body: skip';
    expect(receiptFrom(await createReviewPublishReceipts({ ...deps, locate, publish })
      .mutate(scope, { operation: 'submit', answer, preview }, async () => undefined)))
      .toMatchObject({ status: 'posting', prNumber: 42, prUrl, projectId: 'widget' });
    expect(locate).toHaveBeenCalledOnce();

    // A full PR link only in the question text: refused, nothing located or posted.
    const second = fixture();
    second.deps.taskQuestions = async () => [];
    second.deps.pin = undefined;
    second.deps.goalMessage = () => ({
      ...asked, ask: { questions: [{ ...questions[0]!, question: `Approve ${prUrl}?` }], preview },
    });
    const otherLocate = vi.fn();
    const otherPublish = vi.fn();
    expect(await createReviewPublishReceipts({ ...second.deps, locate: otherLocate, publish: otherPublish })
      .mutate(scope, { operation: 'submit', answer, preview }))
      .toMatchObject({ status: 409, error: expect.stringContaining('Links in the question text do not count') });
    expect(otherLocate).not.toHaveBeenCalled();
    expect(otherPublish).not.toHaveBeenCalled();
  });

  it('refuses a card whose about and prUrl conflict without locating or posting', async () => {
    const { deps } = fixture();
    const preview = { kind: 'review' as const, prUrl, body: 'Exact synthetic summary.' };
    deps.goalMessage = () => ({ ...asked, ask: { questions: asked.ask!.questions, about: [{ pr: 41 }], preview } });
    deps.taskQuestions = async () => [];
    deps.pin = undefined;
    const locate = vi.fn();
    const publish = vi.fn();
    const service = createReviewPublishReceipts({ ...deps, locate, publish });
    expect(await service.mutate(scope, {
      operation: 'submit', answer: 'Publish: Post selected\nPost items: none · state: approve · body: skip', preview,
    })).toMatchObject({ status: 409, error: expect.stringContaining('#41') });
    expect(locate).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('refuses empty Comment and Request changes without posting, and discards without GitHub work', async () => {
    const { deps, deliver } = fixture();
    const preview = { kind: 'review' as const, prUrl, body: 'Exact synthetic summary.', items: asked.ask!.preview!.items };
    deps.goalMessage = () => ({ ...asked, ask: { questions: asked.ask!.questions, about: [{ pr: 42 }], preview } });
    deps.taskQuestions = async () => [];
    const locate = vi.fn(async () => ({ prUrl, headSha: 'a'.repeat(40), liveHead: true as const, projectId: 'widget' }));
    const publish = vi.fn(async () => ({ reviewUrl, submittedAt: '2026-12-03T10:01:07.000Z' }));
    const service = createReviewPublishReceipts({ ...deps, pin: undefined, locate, publish });
    for (const state of ['comment', 'request-changes'] as const) {
      expect(await service.mutate(scope, {
        operation: 'submit', preview,
        answer: `Publish: Post selected\nPost items: none · state: ${state} · body: skip`,
      })).toMatchObject({ status: 409, error: 'Select the review summary or at least one comment to submit this review.' });
    }
    expect(locate).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    expect(receiptFrom(await service.mutate(scope, { operation: 'submit', answer: discard, preview }))).toMatchObject({
      status: 'discarded', prNumber: 42, prUrl,
    });
    expect(locate).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('names the missing or conflicting pull request instead of asking for another card', async () => {
    const { deps, deliver } = fixture();
    deps.taskQuestions = async () => [];
    deps.pin = undefined;
    const locate = vi.fn(async (_scope, hint: { number?: number; url?: string }) => (
      !hint.url && !hint.number
        ? { error: 'This review card does not identify a GitHub pull request.' }
        : { error: 'This pull request does not match a writable project in this chat.' }
    ));
    let card: ManagerMessage = { ...asked, ask: { questions: asked.ask!.questions, preview: { kind: 'review', body: 'Exact synthetic summary.' } } };
    deps.goalMessage = () => card;
    const service = createReviewPublishReceipts({ ...deps, locate });
    expect(await service.mutate(scope, {
      operation: 'submit',
      answer: 'Publish: Post selected\nPost items: none · state: approve · body: skip',
      preview: { kind: 'review', body: 'Exact synthetic summary.' },
    })).toMatchObject({ status: 409, error: expect.stringContaining('This review card does not identify a GitHub pull request.') });
    card = { ...asked, ask: { questions: asked.ask!.questions, about: [{ pr: 42 }], preview: { kind: 'review', prUrl, body: 'Exact synthetic summary.' } } };
    expect(await service.mutate(scope, {
      operation: 'submit',
      answer: 'Publish: Post selected\nPost items: none · state: approve · body: skip',
      preview: { kind: 'review', prUrl, body: 'Exact synthetic summary.' },
    })).toMatchObject({ status: 409, error: 'This pull request does not match a writable project in this chat.' });
    expect(locate).toHaveBeenCalledOnce();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('verifies a specific submitted review on the selected PR and rejects stale or pending reviews', async () => {
    const { service } = fixture();
    const posting = receiptFrom(await service.mutate(scope, { operation: 'submit', answer: approval }));
    if (posting.status !== 'posting') throw new Error('Expected posting');
    const row = { id: 88, state: 'CHANGES_REQUESTED', submitted_at: posting.startedAt, html_url: reviewUrl };
    const read = vi.fn(async () => JSON.stringify(row));
    await expect(verifyPublishedReview(posting, reviewUrl.replace('/widget/', '/other/'), read)).resolves.toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    await expect(verifyPublishedReview(posting, reviewUrl, read)).resolves.toBe(reviewUrl);
    expect(read).toHaveBeenCalledExactlyOnceWith('github.com', 'repos/acme/widget/pulls/42/reviews/88');
    read.mockResolvedValueOnce(JSON.stringify({ ...row, state: 'PENDING' }));
    await expect(verifyPublishedReview(posting, reviewUrl, read)).resolves.toBeUndefined();
    read.mockResolvedValueOnce(JSON.stringify({ ...row, submitted_at: asked.at }));
    await expect(verifyPublishedReview(posting, reviewUrl, read)).resolves.toBeUndefined();
  });
});

describe('review recovery actions', () => {
  const authorize = vi.fn(async () => undefined);
  const preset = { operation: 'submit', answer: approval, preview: asked.ask!.preview!, taskQuestionKey: taskKey } as const;

  it.each(['transient', 'refused'] as const)('allows manual retry of a proved %s outcome only if it can succeed', async (failure) => {
    const { deps } = fixture();
    const publish = vi.fn<NonNullable<ReviewPublishDeps['publish']>>(async () => ({ error: 'Synthetic refusal', failure, retryable: true }));
    const service = createReviewPublishReceipts({ ...deps, publish });
    const posted = receiptFrom(await service.mutate(scope, preset, authorize));
    await vi.waitFor(() => expect(receiptFrom({ message: deps.goalMessage(scope)! })).toMatchObject({ status: 'failed', failure }));
    await service.mutate(scope, { operation: 'retry', attemptId: posted.attemptId! }, authorize);
    if (failure === 'transient') {
      await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
      expect(publish.mock.calls.map(([, approved]) => approved.answer)).toEqual([approval, approval]);
    } else {
      expect(publish).toHaveBeenCalledTimes(1);
    }
  });

  it('revises stale comments a failure saved without a new head, instead of a generic refusal (item-c419f8)', async () => {
    const { deps } = fixture();
    const headSha = 'b'.repeat(40);
    const publish = vi.fn(async () => ({ error: 'Synthetic stale text.', failure: 'refused' as const, retryable: true, staleComments: ['src/a.ts:3'] }));
    const redo = vi.fn<NonNullable<ReviewPublishDeps['redo']>>(async () => ({ task: 'widget/run', headSha }));
    const service = createReviewPublishReceipts({ ...deps, publish, redo });
    const current = receiptFrom(await service.mutate(scope, preset, authorize));
    await vi.waitFor(() => expect(receiptFrom({ message: deps.goalMessage(scope)! })).toMatchObject({ status: 'failed' }));
    expect(receiptFrom(await service.mutate(scope, { operation: 'redo', attemptId: current.attemptId! }, authorize)))
      .toMatchObject({ status: 'failed', staleComments: ['src/a.ts:3'], revising: { task: 'widget/run', headSha } });
    expect(redo).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('finds the review task a manager-asked card only quotes, and keeps the card in place while it revises (item-c419f8)', async () => {
    const { deps } = fixture();
    const headSha = 'b'.repeat(40);
    const quoted = { ...asked, sourceTasks: [{ projectId: 'widget', runId: 'quoted-review' }], ask: { ...asked.ask!, id: 'pr-42-review' } };
    const publish = vi.fn(async () => ({ error: 'Synthetic stale text.', failure: 'refused' as const, retryable: true, staleComments: ['src/a.ts:3'] }));
    const redo = vi.fn<NonNullable<ReviewPublishDeps['redo']>>(async (_scope, _receipt, _exact, card) => {
      expect(card.candidates).toEqual(['widget/run', 'widget/quoted-review']);
      expect(card.projectIds).toEqual(['widget']);
      expect(card.cardId).toBe(quoted.ask.id);
      return { task: 'widget/quoted-review', headSha };
    });
    const service = createReviewPublishReceipts({ ...deps, publish, redo });
    deps.persist(scope, managerMessageSchema.parse(quoted) as Parameters<ReviewPublishDeps['persist']>[1]);
    const current = receiptFrom(await service.mutate(scope, preset, authorize));
    await vi.waitFor(() => expect(receiptFrom({ message: deps.goalMessage(scope)! })).toMatchObject({ status: 'failed' }));
    const op = { operation: 'redo', attemptId: current.attemptId! } as const;
    const replies = await Promise.all([service.mutate(scope, op, authorize), service.mutate(scope, op, authorize)]);
    expect(replies.map(receiptFrom)).toEqual([
      expect.objectContaining({ revising: expect.objectContaining({ task: 'widget/quoted-review' }) }),
      expect.objectContaining({ revising: expect.objectContaining({ task: 'widget/quoted-review' }) }),
    ]);
    expect(redo).toHaveBeenCalledTimes(1);
    expect(deps.goalMessage(scope)).not.toHaveProperty('reviewPublishAdvanced');
    // Posting the old drafts waits for the revision; moving on does not.
    expect(await service.mutate(scope, { operation: 'retry', attemptId: current.attemptId! }, authorize)).toMatchObject({ status: 409 });
    expect(await service.mutate(scope, { ...preset, replaceAttemptId: current.attemptId! }, authorize)).toMatchObject({ status: 409 });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('puts the revised preview on the same card and reopens it, or says what failed and offers Revise again (item-c419f8)', async () => {
    const { deps } = fixture();
    const headSha = 'b'.repeat(40);
    const publish = vi.fn(async () => ({ error: 'Synthetic stale text.', failure: 'refused' as const, retryable: true, staleComments: ['src/a.ts:3'] }));
    const redo = vi.fn<NonNullable<ReviewPublishDeps['redo']>>(async () => ({ task: 'widget/run', headSha }));
    let state: Awaited<ReturnType<NonNullable<ReviewPublishDeps['revision']>>>;
    const revision = vi.fn<NonNullable<ReviewPublishDeps['revision']>>(async () => state);
    const service = createReviewPublishReceipts({ ...deps, publish, redo, revision });
    const current = receiptFrom(await service.mutate(scope, preset, authorize));
    await vi.waitFor(() => expect(receiptFrom({ message: deps.goalMessage(scope)! })).toMatchObject({ status: 'failed' }));
    const op = { operation: 'redo', attemptId: current.attemptId! } as const;
    await service.mutate(scope, op, authorize);
    state = undefined;
    expect(receiptFrom(await service.refresh(scope))).toHaveProperty('revising');
    state = { error: 'The review task failed: synthetic crash. Revise again to retry.' };
    expect(receiptFrom(await service.refresh(scope))).toMatchObject({ status: 'failed', revisionError: state.error, staleComments: ['src/a.ts:3'] });
    expect(receiptFrom(await service.refresh(scope))).not.toHaveProperty('revising');
    expect(receiptFrom(await service.mutate(scope, op, authorize))).not.toHaveProperty('revisionError');
    expect(redo).toHaveBeenCalledTimes(2);
    state = { requestId: 'revised', preview: { kind: 'review', items: [{ id: 'first', file: 'src/a.ts', line: 9, body: 'Moved comment' }, { id: 'third', body: 'New comment' }] } };
    const reopened = await service.refresh(scope);
    if (!('message' in reopened) || reopened.message.kind !== 'assistant') throw new Error('no card');
    expect(reopened.message).not.toHaveProperty('reviewPublishReceipt');
    expect(reopened.message).not.toHaveProperty('askAnswer');
    expect(reopened.message.id).toBe(scope.messageId);
    expect(reopened.message.ask).toMatchObject({
      about: [{ pr: 42 }, { task: 'widget/run', ask: 'revised' }],
      preview: { report: 'widget/run', reviewHeadSha: headSha, prUrl, items: state.preview.items },
    });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('only continues the exact existing task after a proven moved head and current approval', async () => {
    const { deps, closeTask } = fixture();
    const headSha = 'b'.repeat(40);
    const publish = vi.fn(async () => ({ error: 'Synthetic diff unavailable', failure: 'unverified' as const, retryable: true, redoHeadSha: headSha }));
    const redo = vi.fn<NonNullable<ReviewPublishDeps['redo']>>(async (_scope, receipt, exactApproval) => {
      expect(exactApproval()).toBe(true);
      expect(receipt).toMatchObject({ report: 'widget/run', taskQuestionKey: taskKey, prUrl, redoHeadSha: headSha });
      return { task: 'widget/run', headSha };
    });
    const service = createReviewPublishReceipts({ ...deps, publish, redo });
    const current = receiptFrom(await service.mutate(scope, preset, authorize));
    await vi.waitFor(() => expect(receiptFrom({ message: deps.goalMessage(scope)! })).toMatchObject({ status: 'failed' }));
    const op = { operation: 'redo', attemptId: current.attemptId! } as const;
    expect(await service.mutate(scope, op, async () => 'Synthetic approval refusal')).toMatchObject({ status: 409 });
    expect(redo).not.toHaveBeenCalled();
    const replies = await Promise.all([service.mutate(scope, op, authorize), service.mutate(scope, op, authorize)]);
    expect(replies.map(receiptFrom)).toEqual([
      expect.objectContaining({ revising: expect.objectContaining({ headSha }) }), expect.objectContaining({ revising: expect.objectContaining({ headSha }) }),
    ]);
    expect(redo).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(closeTask).not.toHaveBeenCalled();
  });

  it('re-approves the saved exact selection for the closed-PR comment and fences repeated clicks', async () => {
    const { deps, closeTask } = fixture();
    const result = `${prUrl}#issuecomment-72`;
    const publish = vi.fn<NonNullable<ReviewPublishDeps['publish']>>(async (_scope, exact, current) => {
      expect(current()).toBe(true);
      expect(exact.answer).toBe(approval);
      expect(exact.preview).toEqual(asked.ask!.preview);
      expect(exact.receipt).toMatchObject({ report: 'widget/run', taskQuestionKey: taskKey, prUrl });
      return exact.receipt.publication
        ? { reviewUrl: result, submittedAt: '2026-12-03T10:01:00Z' }
        : { error: 'The pull request is closed.', retryable: true, failure: 'closed', canPostComment: true };
    });
    const service = createReviewPublishReceipts({ ...deps, publish });
    const first = receiptFrom(await service.mutate(scope, preset, authorize));
    await vi.waitFor(() => expect(receiptFrom({ message: deps.goalMessage(scope)! })).toMatchObject({ status: 'failed', canPostComment: true }));
    await service.mutate(scope, { operation: 'retry', attemptId: first.attemptId! }, authorize);
    expect(publish).toHaveBeenCalledTimes(1);
    const op = { operation: 'post-comment', attemptId: first.attemptId! } as const;
    const fallbackApproval = vi.fn(async () => undefined);
    await Promise.all([service.mutate(scope, op, fallbackApproval), service.mutate(scope, op, fallbackApproval)]);
    await vi.waitFor(() => expect(receiptFrom({ message: deps.goalMessage(scope)! })).toMatchObject({
      status: 'posted', publication: 'pr-comment', reviewUrl: result, taskQuestionSettled: true,
    }));
    expect(fallbackApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ answer: approval,
      receipt: expect.objectContaining({ publication: 'pr-comment', attemptId: expect.not.stringMatching(first.attemptId!) }) }));
    expect(publish).toHaveBeenCalledTimes(2);
    expect(closeTask).toHaveBeenCalledExactlyOnceWith(taskKey);
  });
});

describe('startup review receipt reconcile', () => {
  it('reads back only unconfirmed writes and unsettled posts, by each card’s latest receipt', () => {
    const base = { prNumber: 42, prUrl, action: 'approve', commentCount: 1, includesBody: false, startedAt: '2026-12-01T10:00:00Z' } as const;
    const card = (id: string, receipt: Record<string, unknown>) => ({ ...asked, id, reviewPublishReceipt: { ...base, attemptId: crypto.randomUUID(), ...receipt } }) as ManagerMessage;
    const messages = [
      card('unconfirmed', { status: 'posting' }),
      card('unconfirmed', { status: 'failed', error: 'GitHub has not confirmed review 88.', failure: 'ambiguous', retryable: false, forgeReviewId: 88 }),
      card('in-flight', { status: 'posting' }),
      card('retryable', { status: 'failed', error: 'Rate limited', failure: 'transient', retryable: true }),
      card('posted', { status: 'posting' }),
      card('posted', { status: 'posted', reviewUrl }),
      { ...asked, id: 'plain' },
    ];
    expect(unconfirmedReviewReceiptIds(messages)).toEqual(['unconfirmed', 'in-flight']);
  });
});
