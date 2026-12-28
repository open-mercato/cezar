// Real-route tests for the publish card on the user's stored cards (#2616 item-bef856).
// Fixture: copied from ~/.cezar (goal chats + review task 7f74670f); only the forge request is stubbed.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  goalReviewReceiptResponseSchema, managerMessagesResponseSchema, questionsResponseSchema, REVIEW_ATTEMPT_UNCONFIRMED,
  REVIEW_CARD_REPLACED, REVIEW_DRAFTS_CHANGED, reviewRefusalStep, type ManagerMessage, type TaskAskRecord,
} from '@open-mercato/cezar-contract';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';
import { connectedProviderAuth } from './provider-auth.testkit.ts';
import { createReviewPublishTask } from './forge/review-publish-task.ts';

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
const fixture = JSON.parse(readFileSync(new URL('./fixtures/review-publish-real-cards.json', import.meta.url), 'utf8')) as {
  manager: { id: string; projects: string[] } & Record<string, unknown>;
  goals: Array<{ id: string } & Record<string, unknown>>;
  reviewGoal: Assistant[];
  openapiGoal: Assistant[];
  run: { id: string; asks: TaskAskRecord[] } & Record<string, unknown>;
};
const managerId = fixture.manager.id;
const REVIEW_GOAL = 'review-prs-i-m-marked-as-reviewer';
const OPENAPI_GOAL = 'openapi-pr-reviews';
// Every file a stored draft comments on, each with a diff covering lines 1–600.
const draftFiles = () => [...new Set([...fixture.reviewGoal, ...fixture.openapiGoal].flatMap((message) => message.ask?.preview?.items ?? [])
  .concat(fixture.run.asks.flatMap((ask) => ask.preview?.items ?? [])).flatMap((item) => item.file ? [item.file] : []))];
const CONTEXT_PATCH = `@@ -1,600 +1,600 @@\n${' line\n'.repeat(600)}`;
const card = (list: Assistant[], prefix: string) => structuredClone(list.find((message) => message.id.startsWith(prefix))!);

const sameOrigin = {
  'content-type': 'application/json', host: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321',
  'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
};
const incoming = { incoming: { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } } };

describe('publish card on the real stored cards', () => {
  let dir: string;
  let home: string;
  let store: RunStore;
  let app: Hono;
  let heads: Record<number, string>;
  let request: ReturnType<typeof vi.fn>;
  const sendMessage = vi.fn(() => true);

  const writeGoalChat = (goalId: string, messages: Assistant[]) => {
    const goalDir = join(home, 'managers', managerId, 'goals', goalId);
    mkdirSync(goalDir, { recursive: true });
    writeFileSync(join(goalDir, 'chat.ndjson'), messages.map((message) => JSON.stringify(message)).join('\n') + '\n');
  };

  const boot = (reviewGoal: Assistant[] = fixture.reviewGoal, openapiGoal: Assistant[] = fixture.openapiGoal) => {
    writeGoalChat(REVIEW_GOAL, reviewGoal);
    writeGoalChat(OPENAPI_GOAL, openapiGoal);
    app = createApp({
      repoRoot: join(dir, 'shopware'), bootProjectId: 'shopware', store, version: '0.0.0-test', providerAuth: connectedProviderAuth(),
      manager: { isActive: () => false, sendMessage, startRun: () => { throw new Error('Review publication reached an agent'); } } as unknown as RunManager,
      reviewPublishTask: createReviewPublishTask(request as never),
    });
  };

  beforeEach(() => {
    // The fixture's cards carry fixed dates; past QUESTIONS_OLDER_DEFAULT_DAYS the inbox flags a card
    // older and attention settles it as quiet: pin the clock just after the newest card.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T15:00:00.000Z') });
    dir = mkdtempSync(join(realpathSync(tmpdir()), 'cez-real-cards-'));
    home = join(dir, 'home');
    const root = join(dir, 'shopware');
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    mkdirSync(join(home, 'managers', managerId), { recursive: true });
    vi.stubEnv('CEZ_HOME', home);
    vi.stubEnv('CEZ_DRY_RUN', '0');
    vi.stubEnv('CEZ_MANAGERS', '1');
    vi.stubEnv('CEZ_TELEMETRY', '0');
    execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: root, timeout: 5000 });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/shopware/shopware.git'], { cwd: root, timeout: 5000 });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: 'shopware', root, name: 'shopware' }] }));
    writeFileSync(join(home, 'managers.json'), JSON.stringify({ managers: [fixture.manager] }));
    writeFileSync(join(home, 'managers', managerId, 'goals.json'), JSON.stringify({ version: 1, goals: fixture.goals }));
    sendMessage.mockClear();
    store = RunStore.open(join(root, '.ai/cezar'));
    const { asks, ...run } = fixture.run;
    const created = store.createRun({ ...run, steps: [] } as unknown as Parameters<RunStore['createRun']>[0]);
    store.updateRun(created.id, { ...run, status: 'waiting' } as Parameters<RunStore['updateRun']>[1]);
    for (const ask of asks) store.recordTaskAsk(created.id, ask);
    store.flush();
    heads = { 23632: 'dd3d755bef1fac35b470ffe7acf5f7a3d5312015', 23687: 'a8b153bf'.padEnd(40, '0'), 18747: '7de1384c'.padEnd(40, '0') };
    let nextReview = 6189641200;
    const reviews = new Map<number, { body: Record<string, unknown>; number: number }>();
    request = vi.fn(async (_host: string, method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) => {
      const pr = /^repos\/shopware\/shopware\/pulls\/(\d+)(\/.*)?$/.exec(path);
      if (!pr) throw new Error(`Unexpected forge request ${method} ${path}`);
      const number = Number(pr[1]);
      const url = `https://github.com/shopware/shopware/pull/${number}`;
      const rest = pr[2] ?? '';
      if (method === 'GET' && rest === '') return JSON.stringify({ html_url: url, state: 'open', head: { sha: heads[number] } });
      if (method === 'GET' && rest.startsWith('/files?per_page=100&page=')) {
        return JSON.stringify(rest.endsWith('page=1') ? draftFiles().map((filename) => ({ filename, patch: CONTEXT_PATCH })) : []);
      }
      if (method === 'POST' && rest === '/reviews') {
        const id = nextReview++;
        reviews.set(id, { body: body ?? {}, number });
        return JSON.stringify({ id });
      }
      const pending = /^\/reviews\/(\d+)\/events$/.exec(rest);
      const draft = pending && reviews.get(Number(pending[1]));
      if (method === 'POST' && draft) {
        draft.body = { ...draft.body, event: body?.event };
        return JSON.stringify({ id: Number(pending![1]) });
      }
      const review = /^\/reviews\/(\d+)(\/comments\?per_page=100)?$/.exec(rest);
      const saved = review && reviews.get(Number(review[1]));
      if (method === 'GET' && review && saved) {
        if (review[2]) {
          const comments = (saved.body.comments ?? []) as Array<{ path: string; line: number; side: string; body: string }>;
          return JSON.stringify(comments.map(({ line, ...comment }) => ({ ...comment, original_line: line })));
        }
        const event = saved.body.event;
        return JSON.stringify({
          id: Number(review[1]), state: event === 'APPROVE' ? 'APPROVED' : event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : 'COMMENTED',
          commit_id: saved.body.commit_id, body: saved.body.body ?? null, submitted_at: '2026-12-04T14:30:00.000Z',
          html_url: `${url}#pullrequestreview-${review[1]}`,
        });
      }
      throw new Error(`Unexpected forge request ${method} ${path}`);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    store.flush();
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  const goalCards = async (goalId: string) => {
    const response = await app.request(`/api/v1/workspace/managers/${managerId}/goals/${goalId}/messages`, { headers: sameOrigin }, incoming);
    expect(response.status).toBe(200);
    return managerMessagesResponseSchema.parse(await response.json()).messages;
  };
  const shownPreview = async (goalId: string, id: string) => {
    const shown = (await goalCards(goalId)).find((message) => message.id === id);
    if (shown?.kind !== 'assistant' || !shown.ask?.preview) throw new Error(`card ${id} shows no drafts`);
    return shown.ask.preview;
  };
  const submit = (goalId: string, id: string, body: Record<string, unknown>) =>
    app.request(`/api/v1/workspace/managers/${managerId}/goals/${goalId}/review-receipts/${id}`, {
      method: 'POST', headers: sameOrigin, body: JSON.stringify({ operation: 'submit', ...body }),
    }, incoming);
  /** Every GitHub write, in order: the review it created and any submit of a pending one. */
  const posts = () => request.mock.calls.filter(([, method]) => method === 'POST')
    .map(([, , path, body]) => ({ path, body: body as Record<string, unknown> }));
  const settled = async (goalId: string, id: string) => {
    await vi.waitFor(() => {
      const receipt = readFileSync(join(home, 'managers', managerId, 'goals', goalId, 'chat.ndjson'), 'utf8').trim().split('\n')
        .map((line) => JSON.parse(line) as Assistant).filter((message) => message.id === id).at(-1)?.reviewPublishReceipt;
      expect(receipt?.status).toMatch(/posted|failed/);
    });
    return (await goalCards(goalId)).find((message) => message.id === id) as Assistant;
  };

  it('posts Comment with all 5 drafts from the kind-less 23687 card the screenshot showed (9b3f8a1c)', async () => {
    boot();
    const id = card(fixture.openapiGoal, '9b3f8a1c').id;
    const preview = await shownPreview(OPENAPI_GOAL, id);
    expect(preview.items).toHaveLength(5);
    const answer = '23687 post: Post selected\nPost items: 1, 2, 3, 4, 5 · state: comment · body: skip';
    const response = await submit(OPENAPI_GOAL, id, { answer, preview });
    expect(await response.json()).not.toEqual({ error: 'The review draft is no longer available.' });
    expect(response.status).toBe(200);
    const saved = await settled(OPENAPI_GOAL, id);
    expect(saved.reviewPublishReceipt).toMatchObject({ status: 'posted', action: 'comment', commentCount: 5, prNumber: 23687 });
    const [created, submitted] = posts();
    expect(created).toEqual({ path: 'repos/shopware/shopware/pulls/23687/reviews', body: {
      commit_id: heads[23687],
      comments: preview.items!.map((item) => ({ path: item.file, line: item.line, side: 'RIGHT', body: item.body })),
    } });
    expect(submitted?.path).toMatch(/^repos\/shopware\/shopware\/pulls\/23687\/reviews\/\d+\/events$/);
    expect(submitted?.body).toEqual({ event: 'COMMENT' });
  });

  const v2 = () => withoutReceipt(card(fixture.reviewGoal, '026b8ee3'));
  const reviewGoalWith = (newest: Assistant) => fixture.reviewGoal.map((message) => message.id === newest.id ? newest : message);

  it('posts Request changes with the summary and the 4 of 5 drafts the user kept on the 23632 card (026b8ee3)', async () => {
    const stored = card(fixture.reviewGoal, '026b8ee3');
    const kept = 'features-required-enum, changelog-type-lists, version-test, format-regex';
    boot(reviewGoalWith(v2()));
    const preview = await shownPreview(REVIEW_GOAL, stored.id);
    const answer = `23632 post: Post selected\nPost items: ${kept} · skip: extension-nullable · state: request-changes · body: keep`;
    const response = await submit(REVIEW_GOAL, stored.id, { answer, preview });
    expect(response.status).toBe(200);
    expect((await settled(REVIEW_GOAL, stored.id)).reviewPublishReceipt).toMatchObject({
      status: 'posted', action: 'request-changes', commentCount: 4, includesBody: true, headSha: heads[23632],
      taskQuestionKey: 'r:shopware:7f74670f-173a-4626-95f8-c7a4cde1b17c:0467cf04-0063-47f8-9623-db6b12e71599',
    });
    const items = stored.ask!.preview!.items!.filter((item) => item.id !== 'extension-nullable');
    expect(posts()).toEqual([{ path: 'repos/shopware/shopware/pulls/23632/reviews', body: {
      commit_id: heads[23632], event: 'REQUEST_CHANGES', body: stored.ask!.preview!.body,
      comments: items.map((item) => ({ path: item.file, line: item.line, side: item.side ?? 'RIGHT', body: item.body })),
    } }]);
  });

  it('posts a bodyless Approve with no inline drafts from the 23632 card', async () => {
    const id = v2().id;
    boot(reviewGoalWith(v2()));
    const preview = await shownPreview(REVIEW_GOAL, id);
    const answer = '23632 post: Post selected\nPost items: none · skip: features-required-enum, changelog-type-lists, extension-nullable, version-test, format-regex · state: approve · body: skip';
    expect((await submit(REVIEW_GOAL, id, { answer, preview })).status).toBe(200);
    expect((await settled(REVIEW_GOAL, id)).reviewPublishReceipt).toMatchObject({ status: 'posted', action: 'approve', commentCount: 0, includesBody: false });
    expect(posts()).toEqual([{ path: 'repos/shopware/shopware/pulls/23632/reviews', body: { commit_id: heads[23632], event: 'APPROVE' } }]);
  });

  it('posts Approve with a subset of items from the kind-less 18747 card (49d0fb33)', async () => {
    boot();
    const id = card(fixture.openapiGoal, '49d0fb33').id;
    const preview = await shownPreview(OPENAPI_GOAL, id);
    const answer = '18747 post: Post selected\nPost items: 1, 3 · skip: 2, 4, 5 · state: approve · body: skip';
    expect((await submit(OPENAPI_GOAL, id, { answer, preview })).status).toBe(200);
    expect((await settled(OPENAPI_GOAL, id)).reviewPublishReceipt).toMatchObject({ status: 'posted', action: 'approve', commentCount: 2, prNumber: 18747 });
    expect(posts()).toEqual([{ path: 'repos/shopware/shopware/pulls/18747/reviews', body: {
      commit_id: heads[18747], event: 'APPROVE',
      comments: [preview.items![0]!, preview.items![2]!].map((item) => ({ path: item.file, line: item.line, side: 'RIGHT', body: item.body })),
    } }]);
  });

  it('Don’t post discards the kind-less card without a GitHub write', async () => {
    boot();
    const id = card(fixture.openapiGoal, '9b3f8a1c').id;
    const response = await submit(OPENAPI_GOAL, id, { answer: '23687 post: Don’t post. Publish nothing; keep the drafts local.' });
    expect(response.status).toBe(200);
    expect(goalReviewReceiptResponseSchema.parse(await response.json()).message).toMatchObject({ reviewPublishReceipt: { status: 'discarded', prNumber: 23687 } });
    expect(request).not.toHaveBeenCalledWith(expect.anything(), 'POST', expect.anything(), expect.anything());
  });

  it('Discard on top settles a card whose PR merged, without touching GitHub', async () => {
    const merged = { ...card(fixture.openapiGoal, '49d0fb33') };
    merged.ask = { ...merged.ask!, prEnded: { state: 'merged' } };
    boot(fixture.reviewGoal, fixture.openapiGoal.map((message) => message.id === merged.id ? merged : message));
    const response = await submit(OPENAPI_GOAL, merged.id, { answer: '18747 post: Don’t post. Publish nothing; keep the drafts local.' });
    expect(response.status).toBe(200);
    expect(goalReviewReceiptResponseSchema.parse(await response.json()).message).toMatchObject({ reviewPublishReceipt: { status: 'discarded' } });
    expect(posts()).toEqual([]);
  });

  it('an older replaced 23632 card (7715db63) says Replaced, open the newer card, and posts nothing', async () => {
    boot();
    const older = card(fixture.reviewGoal, '7715db63');
    const preview = await shownPreview(REVIEW_GOAL, older.id);
    const answer = '23632 post: Post selected\nPost items: guard-test, features-items, nullable-allof, admin-criteria, changelog-section · state: request-changes · body: keep';
    const response = await submit(REVIEW_GOAL, older.id, { answer, preview });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: REVIEW_CARD_REPLACED });
    expect(reviewRefusalStep(REVIEW_CARD_REPLACED)).toBe('open-newer');
    expect(posts()).toEqual([]);
  });

  it('a relayed blind card posts the drafts its task re-asked, then closes that task question (198a907d)', async () => {
    boot(fixture.reviewGoal.filter((message) => !message.id.startsWith('026b8ee3')));
    const blind = card(fixture.reviewGoal, '198a907d');
    const questions = await app.request('/api/v1/workspace/questions', { headers: sameOrigin }, incoming);
    const reasked = questionsResponseSchema.parse(await questions.json()).open
      .find((item) => item.source.kind === 'task' && item.key.endsWith(':0467cf04-0063-47f8-9623-db6b12e71599'));
    if (!reasked?.preview) throw new Error('the task’s re-asked card is missing');
    const answer = 'Publish: Post selected\nPost items: features-required-enum, version-test · skip: changelog-type-lists, extension-nullable, format-regex · state: comment · body: skip';
    const response = await submit(REVIEW_GOAL, blind.id, { answer, preview: reasked.preview, taskQuestionKey: reasked.key });
    expect(response.status).toBe(200);
    expect((await settled(REVIEW_GOAL, blind.id)).reviewPublishReceipt).toMatchObject({ status: 'posted', commentCount: 2, taskQuestionKey: reasked.key });
    expect(posts()[0]?.body.comments).toEqual(reasked.preview.items!.filter((item) => ['features-required-enum', 'version-test'].includes(item.id!))
      .map((item) => ({ path: item.file, line: item.line, side: item.side ?? 'RIGHT', body: item.body })));
    await vi.waitFor(() => expect(store.getRun(fixture.run.id)?.asks?.find((ask) => ask.requestId.startsWith('0467cf04'))?.closed).toBeDefined());
  });

  it('posts after a cezar restart from the same stored card', async () => {
    boot();
    const id = card(fixture.openapiGoal, '9b3f8a1c').id;
    const preview = await shownPreview(OPENAPI_GOAL, id);
    boot();
    const answer = '23687 post: Post selected\nPost items: 2, 4 · skip: 1, 3, 5 · state: request-changes · body: skip';
    expect((await submit(OPENAPI_GOAL, id, { answer, preview })).status).toBe(200);
    expect((await settled(OPENAPI_GOAL, id)).reviewPublishReceipt).toMatchObject({ status: 'posted', action: 'request-changes', commentCount: 2 });
    const [created, submitted] = posts();
    expect(created?.body.comments).toEqual([preview.items![1]!, preview.items![3]!].map((item) => expect.objectContaining({ body: item.body })));
    expect(submitted?.body).toEqual({ event: 'REQUEST_CHANGES' });
  });

  it('after the PR head moved, posts on the reviewed commit the card showed, never the new head', async () => {
    const id = v2().id;
    const reviewed = heads[23632]!;
    boot(reviewGoalWith(v2()));
    const preview = await shownPreview(REVIEW_GOAL, id);
    expect(preview.reviewHeadSha).toBe(reviewed);
    heads[23632] = 'e'.repeat(40);
    const answer = '23632 post: Post selected\nPost items: features-required-enum · skip: changelog-type-lists, extension-nullable, version-test, format-regex · state: comment · body: keep';
    expect((await submit(REVIEW_GOAL, id, { answer, preview })).status).toBe(200);
    expect((await settled(REVIEW_GOAL, id)).reviewPublishReceipt).toMatchObject({ status: 'posted', headSha: reviewed });
    expect(posts()).toEqual([expect.objectContaining({ body: expect.objectContaining({ commit_id: reviewed, event: 'COMMENT' }) })]);
  });

  // Re-review and Revise both continue the drafting task, which re-asks on the SAME card id with new drafts.
  const newestVersion = async (request: string, label: string) => {
    const id = v2().id;
    boot(reviewGoalWith(v2()));
    const sent = await app.request(`/api/v1/runs/${fixture.run.id}/messages`, {
      method: 'POST', headers: sameOrigin, body: JSON.stringify({ text: request }),
    }, incoming);
    expect(sent.status).toBe(200);
    expect(sendMessage).toHaveBeenCalledWith(fixture.run.id, [{ type: 'text', text: request }], {});
    const v3 = structuredClone(fixture.run.asks.find((ask) => ask.requestId.startsWith('0467cf04'))!);
    v3.requestId = `v3-${label}`;
    v3.askedAt = '2026-12-04T14:40:00.000Z';
    v3.preview = { ...v3.preview!, items: v3.preview!.items!.map((item) => ({ ...item, id: `${item.id}-v3`, body: `${item.body}\n\n(${label})` })) };
    store.updateRun(fixture.run.id, { asks: (store.getRun(fixture.run.id)?.asks ?? []).map((ask) =>
      ask.requestId.startsWith('0467cf04') ? { ...ask, closed: { reason: 'replaced' as const, at: v3.askedAt, replacedByRequestId: v3.requestId } } : ask).concat(v3) });
    store.flush();
    const questions = await app.request('/api/v1/workspace/questions', { headers: sameOrigin }, incoming);
    const newer = questionsResponseSchema.parse(await questions.json()).open.find((item) => item.key.endsWith(`:v3-${label}`));
    if (!newer?.preview) throw new Error('v3 is missing');
    const answer = '23632 post: Post selected\nPost items: version-test-v3 · skip: features-required-enum-v3, changelog-type-lists-v3, extension-nullable-v3, format-regex-v3 · state: comment · body: skip';
    // The older v2 bytes against v3's question: refused with a step, never posted.
    const stale = await submit(REVIEW_GOAL, id, { answer: answer.replaceAll('-v3', ''), preview: await shownPreview(REVIEW_GOAL, id), taskQuestionKey: newer.key });
    expect(stale.status).toBe(409);
    expect(posts()).toEqual([]);
    const response = await submit(REVIEW_GOAL, id, { answer, preview: newer.preview, taskQuestionKey: newer.key });
    expect(response.status).toBe(200);
    expect((await settled(REVIEW_GOAL, id)).reviewPublishReceipt).toMatchObject({ status: 'posted', commentCount: 1, taskQuestionKey: newer.key });
    expect(posts()[0]?.body.comments).toEqual([expect.objectContaining({ body: expect.stringMatching(new RegExp(`\\(${label}\\)$`)) })]);
  };

  it('Re-review: the card posts the new version the task re-asked on card pr-23632-review', async () => {
    await newestVersion('Re-review this PR at the current head.\nAsk again with CEZ:ASK on the SAME card id "pr-23632-review" with a new "preview". Do not post anything to GitHub.', 'rereview');
  });

  it('Revise: the card posts the revised drafts, not the ones it showed before', async () => {
    await newestVersion('Revise the review drafts for card "pr-23632-review":\n- Item version-test (src/Core/Framework/Api/ApiDefinition/Generator/StoreApiGenerator.php:61): shorter', 'revise');
  });

  it('the stored 23632 card with GitHub’s unconfirmed attempt offers Check status, not “closed”', async () => {
    boot();
    const stored = card(fixture.reviewGoal, '026b8ee3');
    const preview = await shownPreview(REVIEW_GOAL, stored.id);
    const answer = '23632 post: Post selected\nPost items: features-required-enum · skip: changelog-type-lists, extension-nullable, version-test, format-regex · state: comment · body: keep';
    const response = await submit(REVIEW_GOAL, stored.id, { answer, preview });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: REVIEW_ATTEMPT_UNCONFIRMED });
    expect(reviewRefusalStep(REVIEW_ATTEMPT_UNCONFIRMED)).toBe('check');
    expect(posts()).toEqual([]);
  });

  it('a relayed goal card with rewritten drafts shows and posts the task’s exact drafts (c1910ce03a36)', async () => {
    const reviewHeadSha = 'c1910ce03a36b7b2376d1844906514a9040535a9';
    heads[23900] = reviewHeadSha;
    const run = store.createRun({
      title: '23900: review OpenAPI builders internal',
      task: 'Review https://github.com/shopware/shopware/pull/23900',
      workflow: 'review-pr',
      branch: 'cez/1d3330d7',
      worktreePath: join(dir, 'wt-23900'),
      prNumber: 23900,
      referencedPullRequestUrl: 'https://github.com/shopware/shopware/pull/23900',
      steps: [],
    } as unknown as Parameters<RunStore['createRun']>[0]);
    const file = draftFiles()[0]!;
    const taskPreview = {
      kind: 'review' as const,
      summary: 'No correctness bugs; two optional nits.',
      recommendation: { state: 'approve' as const, reason: 'Safe to approve.' },
      body: 'Looks good. Two optional nits inline.',
      items: [
        {
          id: 'schema-subfolder',
          file,
          line: 25,
          side: 'RIGHT' as const,
          body: 'Could we name both subfolders here?',
          hunk: '+Extensions should contribute API schema',
          severity: 'nit' as const,
        },
        {
          id: 'deprecation-trigger-scope',
          file,
          line: 26,
          side: 'RIGHT' as const,
          body: 'Minor: the deprecation only fires in validate().',
          hunk: '+Feature::triggerDeprecationOrThrow(',
          severity: 'nit' as const,
        },
      ],
      prUrl: 'https://github.com/shopware/shopware/pull/23900',
      reviewHeadSha,
    };
    const taskAsk: TaskAskRecord = {
      requestId: 'ae79c959-0be9-4bea-a595-3a3655552228',
      askedAt: '2026-12-10T14:01:28.274Z',
      cardId: 'pr23900-correctness-review',
      about: [{ pr: 23900 }],
      questions: [{
        header: 'Review',
        question: 'How should the correctness review of PR 23900 be published?',
        options: [
          { label: 'Approve with nits', description: 'Approve and post the inline nits.' },
          { label: 'Don’t post', description: 'Keep drafts local.' },
        ],
      }],
      preview: taskPreview,
    };
    store.recordTaskAsk(run.id, taskAsk);
    store.updateRun(run.id, { status: 'failed' });
    store.flush();

    const relayedId = 'ec066943-c7bd-486c-aad9-67b6f0f022a8';
    const relayed: Assistant = {
      id: relayedId,
      seq: 79,
      at: '2026-12-10T14:01:30.489Z',
      kind: 'assistant',
      turn: 'chat',
      text: `The [[pr:shopware/23900]] review in [[task:shopware/${run.id}]] recommends approving.`,
      ask: {
        id: 'pr-23900-review',
        about: [{ task: `shopware/${run.id}`, ask: 'pr23900-correctness-review' }],
        preview: {
          ...taskPreview,
          body: 'LGTM, rewritten by manager.',
          items: [
            { ...taskPreview.items[0]!, id: '1', body: 'Rewritten nit 1' },
            { ...taskPreview.items[1]!, id: '2', body: 'Rewritten nit 2' },
          ],
          report: `shopware/${run.id}`,
        },
        questions: [{
          header: '23900 review',
          question: 'How should the review of [[pr:shopware/23900]] be published?',
          options: [
            { label: 'Approve with the nits inline (recommended)', description: 'Approve with inline nits' },
            { label: 'Don’t post', description: 'Keep the drafts local' },
          ],
        }],
      },
      streaming: false,
      commands: [],
    };
    boot([relayed]);

    // Both goal chat and Questions inbox surface the task's exact drafts, never the manager's stale rewrite.
    const shown = await shownPreview(REVIEW_GOAL, relayedId);
    expect(shown.items?.map((item) => item.id)).toEqual(['schema-subfolder', 'deprecation-trigger-scope']);
    expect(shown.body).toBe(taskPreview.body);
    expect(shown.reviewHeadSha).toBe(reviewHeadSha);

    const inbox = questionsResponseSchema.parse(await (await app.request('/api/v1/workspace/questions', { headers: sameOrigin }, incoming)).json());
    const inboxCard = inbox.open.find((item) => item.key.includes(`:${relayedId}`) || item.linked?.key.includes(`:${relayedId}`));
    expect(inboxCard?.preview?.items?.map((item) => item.id)).toEqual(['schema-subfolder', 'deprecation-trigger-scope']);

    // Acting on the card posts Approve with 1 comment and settles the linked task ask.
    const answer = '23900 review: Post selected\nPost items: schema-subfolder · skip: deprecation-trigger-scope · state: approve · body: skip';
    const response = await submit(REVIEW_GOAL, relayedId, { answer, preview: shown });
    expect(await response.clone().json()).not.toHaveProperty('error');
    expect(response.status).toBe(200);
    expect((await settled(REVIEW_GOAL, relayedId)).reviewPublishReceipt).toMatchObject({
      status: 'posted', action: 'approve', commentCount: 1, headSha: reviewHeadSha,
    });
    expect(posts()).toEqual([expect.objectContaining({
      path: 'repos/shopware/shopware/pulls/23900/reviews',
      body: expect.objectContaining({
        event: 'APPROVE',
        commit_id: reviewHeadSha,
        comments: [expect.objectContaining({ body: taskPreview.items[0]!.body })],
      }),
    })]);
    expect(store.getRun(run.id)?.asks?.[0]?.closed).toBeDefined();
  });

  it('when a task re-asks with changed drafts, every surface serves v2 and stale v1 returns REVIEW_DRAFTS_CHANGED', async () => {
    const id = v2().id;
    boot(reviewGoalWith(v2()));
    const v1Preview = await shownPreview(REVIEW_GOAL, id);
    const v3 = structuredClone(fixture.run.asks.find((ask) => ask.requestId.startsWith('0467cf04'))!);
    v3.requestId = 'v3-changed';
    v3.askedAt = '2026-12-04T14:45:00.000Z';
    v3.preview = {
      ...v3.preview!,
      body: 'Updated review summary (v2).',
      items: v3.preview!.items!.map((item) => ({ ...item, id: `${item.id}-v2`, body: `${item.body} (v2)` })),
    };
    store.updateRun(fixture.run.id, {
      asks: (store.getRun(fixture.run.id)?.asks ?? []).map((ask) =>
        ask.requestId.startsWith('0467cf04')
          ? { ...ask, closed: { reason: 'replaced' as const, at: v3.askedAt, replacedByRequestId: v3.requestId } }
          : ask).concat(v3),
    });
    store.flush();

    // Goal chat and Questions inbox immediately serve the latest (v2) drafts, never v1.
    const latest = await shownPreview(REVIEW_GOAL, id);
    expect(latest.body).toBe('Updated review summary (v2).');
    expect(latest.items?.map((item) => item.id)).toEqual(v3.preview.items!.map((item) => item.id));
    const inbox = questionsResponseSchema.parse(await (await app.request('/api/v1/workspace/questions', { headers: sameOrigin }, incoming)).json());
    const inboxCard = inbox.open.find((item) => item.linked?.key.includes(`:${id}`));
    expect(inboxCard?.preview?.body).toBe('Updated review summary (v2).');

    // Acting with the stale v1 preview returns REVIEW_DRAFTS_CHANGED (never "Open the task’s card").
    const staleAnswer = '23632 post: Post selected\nPost items: features-required-enum · skip: changelog-type-lists, extension-nullable, version-test, format-regex · state: approve · body: skip';
    const staleRes = await submit(REVIEW_GOAL, id, { answer: staleAnswer, preview: v1Preview });
    expect(staleRes.status).toBe(409);
    expect(await staleRes.json()).toEqual({ error: REVIEW_DRAFTS_CHANGED });
    expect(posts()).toEqual([]);

    // Posting with the refreshed v2 preview succeeds on the same card and closes v2 on the task.
    const v2Answer = '23632 post: Post selected\nPost items: features-required-enum-v2 · skip: changelog-type-lists-v2, extension-nullable-v2, version-test-v2, format-regex-v2 · state: approve · body: skip';
    const ok = await submit(REVIEW_GOAL, id, { answer: v2Answer, preview: latest });
    expect(ok.status).toBe(200);
    expect((await settled(REVIEW_GOAL, id)).reviewPublishReceipt).toMatchObject({ status: 'posted', action: 'approve', commentCount: 1 });
    expect(store.getRun(fixture.run.id)?.asks?.find((ask) => ask.requestId === 'v3-changed')?.closed).toBeDefined();
  });
});

function withoutReceipt(message: Assistant): Assistant {
  const { askAnswer: _answer, reviewPublishReceipt: _receipt, reviewPublishAdvanced: _advanced, ...open } = message;
  return open;
}
