import { createHmac } from 'node:crypto';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import {
  MANAGER_TURN_TOKEN_HEADER, REVIEW_FORGE_UNREACHABLE, REVIEW_NOT_DIRECT, REVIEW_PREVIEW_ONLY, REVIEW_QUEUE_EXPIRED,
  goalReviewReceiptInputSchema, type GoalReviewReceiptInput,
} from '@open-mercato/cezar-contract';
import type { ApprovedReview } from '../managers/review-publish-receipts.ts';
import { runInRelayScope } from '../relay/scope.ts';
import { createReviewApproval, FORGE_QUEUED_AT_HEADER, proveDesktopReviewListener, reviewActionTarget, reviewApprovalError } from './review-approval.ts';

const approved: ApprovedReview = {
  receipt: {
    status: 'posting', action: 'request-changes', prNumber: 42, prUrl: 'https://github.com/fixture-owner/review-fixture/pull/42',
    attemptId: '4c51df71-3ec9-4bb3-8151-de693518763e', startedAt: '2026-12-03T10:00:00Z',
    report: 'fixture/review', headSha: 'a'.repeat(40), commentCount: 1, includesBody: true,
  },
  preview: { kind: 'review', body: 'Exact review summary.', items: [
    { id: 'one', file: 'sample.ts', line: 9, side: 'LEFT', body: 'Synthetic finding.' },
  ] },
  answer: 'Publish: Post selected\nPost items: one · state: request-changes · body: keep',
};
const localOrigin = 'http://127.0.0.1:5050';
const hostedOrigin = 'https://cockpit.fixture.invalid';
const desktopSecret = 'a'.repeat(64);
const ingressSecret = 'b'.repeat(64);
const previewSecret = 'e'.repeat(64);
const unverified = REVIEW_FORGE_UNREACHABLE;
const browserHeaders = (origin: string) => ({ origin, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' });
const managerHeaders = [MANAGER_TURN_TOKEN_HEADER, 'x-cezar-manager-agent'];
const submit = { operation: 'submit', answer: approved.answer } as const;
const receiptControls = [
  { operation: 'check', attemptId: approved.receipt.attemptId },
  { operation: 'next' },
  { operation: 'submit', answer: 'Publish: Don’t post. Publish nothing; keep the drafts local.' },
] satisfies GoalReviewReceiptInput[];
const paired = (fn: () => Response | Promise<Response>) => runInRelayScope({ deviceId: 'fixture-phone' }, fn);

function fixture(origin = localOrigin, sessions: NonNullable<Parameters<typeof createReviewApproval>[2]> = { desktopSecret }) {
  const app = new Hono();
  const post = vi.fn();
  const mutate = vi.fn();
  const approval = createReviewApproval(
    (c) => managerHeaders.some((name) => c.req.header(name) !== undefined),
    (_c, value) => value === origin,
    { hosted: () => origin === hostedOrigin, ...sessions },
  );
  app.get('/read', (c) => c.json({ ok: true }));
  app.post('/merge', async (c) => c.json({ writable: await approval.canWrite(c, (await c.req.json()).url) }));
  app.post('/confirm', async (c) => {
    const input = goalReviewReceiptInputSchema.parse(await c.req.json());
    const authorize = await approval.authority(c, reviewActionTarget(input, {
      // Stands in for the stored card: its draft names the PR the fixture's preview shows.
      receiptPrUrl: () => approved.receipt.prUrl,
      cardPrUrl: async () => input.operation === 'submit' ? input.preview?.prUrl : undefined,
    }));
    if (!authorize) return c.json({ error: 'Requires user approval' }, 403);
    const reason = reviewApprovalError(authorize, input);
    if (reason) return c.json({ error: reason }, 403);
    mutate(input);
    if (input.operation !== 'submit' || input.answer !== approved.answer) return c.json({ ok: true });
    const refusal = await authorize(approved);
    if (refusal) return c.json({ error: refusal }, 403);
    post(approved);
    return c.json({ ok: true });
  });
  const read = () => app.request('/read', { headers: { referer: `${origin}/manager/fixture` } });
  const confirm = (headers: RequestInit['headers'] = {}, input: GoalReviewReceiptInput = submit, socket?: {
    localAddress: string; remoteAddress: string; localPort: number;
  }) => app.request('/confirm', { method: 'POST', headers, body: JSON.stringify(input) }, socket && { incoming: { socket } });
  const merge = async (headers: RequestInit['headers'] = {}, url: string | undefined = approved.receipt.prUrl) =>
    (await app.request('/merge', { method: 'POST', headers, body: JSON.stringify({ url }) })).json();
  return { post, mutate, read, confirm, merge };
}

describe('review approval principal', () => {
  const localSocket = { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', localPort: 5050 };
  const localHeaders = { ...browserHeaders(localOrigin), host: '127.0.0.1:5050' };

  it('lets an ordinary same-origin browser use the local cockpit without launch proofs', async () => {
    const { confirm, post } = fixture(localOrigin, {});
    expect((await confirm(localHeaders, submit, localSocket)).status).toBe(200);
    expect(post).toHaveBeenCalledExactlyOnceWith(approved);
  });

  it('uses origin and Fetch Metadata as CSRF checks on a direct loopback socket', async () => {
    const { confirm, post } = fixture(localOrigin, {});
    expect((await confirm({ ...localHeaders, origin: 'http://127.0.0.1:5051' }, submit, localSocket)).status).toBe(403);
    expect((await confirm({ ...localHeaders, 'sec-fetch-site': 'cross-site' }, submit, localSocket)).status).toBe(403);
    expect((await confirm({ origin: localOrigin }, submit, localSocket)).status).toBe(403);
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    [localOrigin, REVIEW_NOT_DIRECT],
    [hostedOrigin, REVIEW_FORGE_UNREACHABLE],
  ])('refuses browser metadata without an eligible transport at %s, naming why', async (origin, reason) => {
    const { post, mutate, read, confirm } = fixture(origin);
    expect((await read()).headers.get('set-cookie')).toBeNull();
    const response = await confirm(browserHeaders(origin));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: reason });
    expect(response.headers.get('set-cookie')).toBeNull();
    expect((await confirm(browserHeaders(origin), { operation: 'retry', attemptId: approved.receipt.attemptId })).status).toBe(403);
    expect(mutate).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it.each(receiptControls)('keeps the existing hosted $operation control available', async (input) => {
    const { post, mutate, confirm } = fixture(hostedOrigin);
    expect((await confirm(browserHeaders(hostedOrigin), input)).status).toBe(200);
    expect(mutate).toHaveBeenCalledExactlyOnceWith(input);
    expect(post).not.toHaveBeenCalled();
  });

  it('lets the native shell verify the server has the private launch secret', () => {
    const challenge = 'd'.repeat(64);
    expect(proveDesktopReviewListener(challenge, desktopSecret))
      .toBe(createHmac('sha256', desktopSecret).update(challenge).digest('hex'));
    expect(proveDesktopReviewListener(challenge, undefined)).toBeUndefined();
    expect(proveDesktopReviewListener('malformed', desktopSecret)).toBeUndefined();
  });

  it('accepts a desktop signature bound to the exact native request', async () => {
    const { post, confirm } = fixture();
    const signature = createHmac('sha256', desktopSecret)
      .update(`review-receipt\n/confirm\n${JSON.stringify(submit)}`).digest('hex');
    const proof = { origin: localOrigin, 'x-cezar-desktop-review': signature };
    expect((await confirm({ ...proof, 'x-cezar-desktop-review': desktopSecret })).status).toBe(403);
    expect((await confirm({ ...proof, 'x-cezar-desktop-review': 'c'.repeat(64) })).status).toBe(403);
    expect((await confirm(proof, { ...submit, answer: 'A different selection.' })).status).toBe(403);
    expect((await confirm({ ...proof, origin: hostedOrigin })).status).toBe(403);
    expect((await confirm({ ...proof, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await confirm({ ...proof, [MANAGER_TURN_TOKEN_HEADER]: 'fixture-agent' })).status).toBe(403);
    expect((await confirm(proof)).status).toBe(200);
    expect(post).toHaveBeenCalledExactlyOnceWith(approved);
  });

  it('keeps even authenticated hosted ingress from writing without a desktop binding', async () => {
    const { post, confirm } = fixture(hostedOrigin);
    const proof = { ...browserHeaders(hostedOrigin), 'x-cezar-ingress-review': ingressSecret };
    expect((await confirm({ ...browserHeaders(hostedOrigin), 'x-forwarded-user': 'user' })).status).toBe(403);
    expect((await confirm({ ...proof, 'x-cezar-ingress-review': desktopSecret })).status).toBe(403);
    expect((await confirm({ ...proof, origin: localOrigin })).status).toBe(403);
    expect((await confirm({ ...proof, 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await confirm({ ...proof, [MANAGER_TURN_TOKEN_HEADER]: 'fixture-agent' })).status).toBe(403);
    expect((await confirm(proof)).status).toBe(403);
    expect(post).not.toHaveBeenCalled();
  });

  it('keeps recovery available when a hosted cockpit has no ingress key configured', async () => {
    const { confirm, mutate } = fixture(hostedOrigin, {});
    const response = await confirm(browserHeaders(hostedOrigin));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: unverified });
    expect(mutate).not.toHaveBeenCalled();
  });

  it('requires the private launch proof for a cross-port preview and for the local trial', async () => {
    const { confirm, post } = fixture(localOrigin, { previewSecret, previewOnly: () => true });
    const proxied = { ...localHeaders, host: '127.0.0.1:5051' };
    const socket = { ...localSocket, localPort: 5051 };
    const attested = { ...proxied, 'x-cezar-dev-review': previewSecret };
    expect((await confirm(localHeaders, submit, localSocket)).status).toBe(403);
    expect((await confirm(proxied, submit, socket)).status).toBe(403);
    expect((await confirm(attested)).status).toBe(403);
    expect((await confirm(attested, submit, { ...socket, remoteAddress: '192.0.2.1' })).status).toBe(403);
    expect((await confirm({ ...attested, 'x-forwarded-host': localHeaders.host }, submit, socket)).status).toBe(403);
    expect((await confirm({ ...attested, 'x-cezar-dev-review': ingressSecret }, submit, socket)).status).toBe(403);
    expect((await confirm({ ...attested, 'sec-fetch-site': 'cross-site' }, submit, socket)).status).toBe(403);
    expect((await confirm({ ...attested, [MANAGER_TURN_TOKEN_HEADER]: 'fixture-agent' }, submit, socket)).status).toBe(403);
    expect((await confirm(attested, submit, socket)).status).toBe(200);
    expect(post).toHaveBeenCalledExactlyOnceWith(approved);
  });

  it('accepts a desktop signature over an encoded task card id and hands the route the decoded id', async () => {
    // A card made from a task's question: its id carries `/` and `:`, so the cockpit percent-encodes it.
    const cardId = 'task-report:project-a/run-1:asked:2026-01-01T00:00:00.000Z';
    const path = `/api/v1/workspace/managers/manager-1/goals/goal-1/review-receipts/${encodeURIComponent(cardId)}`;
    expect(path).toContain('%2F');
    expect(path).toContain('%3A');
    const approval = createReviewApproval(() => false, (_c, value) => value === localOrigin, { desktopSecret });
    const seen: { path: string; messageId: string; authorized: boolean }[] = [];
    const app = new Hono().post('/api/v1/workspace/managers/:id/goals/:goalId/review-receipts/:messageId', async (c) => {
      const lease = await approval.authority(c);
      seen.push({ path: c.req.path, messageId: c.req.param('messageId'), authorized: lease !== undefined && !reviewApprovalError(lease, submit) });
      return c.json({ ok: true });
    });
    const body = JSON.stringify(submit);
    // The shell signs the pathname the cockpit hands it (review_approval.rs), unchanged.
    const signature = createHmac('sha256', desktopSecret).update(`review-receipt\n${path}\n${body}`).digest('hex');
    const response = await app.request(path, { method: 'POST', body, headers: { origin: localOrigin, 'x-cezar-desktop-review': signature } });
    expect(response.status).toBe(200);
    expect(seen).toEqual([{ path, messageId: cardId, authorized: true }]);
  });

  it('keeps hosted and forwarded requests from using loopback browser authority', async () => {
    const hosted = fixture(localOrigin, { hosted: () => true, previewSecret });
    const local = fixture(localOrigin);
    expect((await hosted.confirm(localHeaders, submit, localSocket)).status).toBe(403);
    expect((await hosted.confirm({ ...localHeaders, 'x-cezar-dev-review': previewSecret }, submit, localSocket)).status).toBe(403);
    for (const header of ['forwarded', 'via', 'x-real-ip', 'x-forwarded-host']) {
      expect((await local.confirm({ ...localHeaders, [header]: localHeaders.host }, submit, localSocket)).status).toBe(403);
    }
    expect((await local.confirm(localHeaders, submit, { ...localSocket, remoteAddress: '192.0.2.1' })).status).toBe(403);
    expect((await paired(() => hosted.confirm())).status).toBe(403);
    expect(hosted.post).not.toHaveBeenCalled();
    expect(local.post).not.toHaveBeenCalled();
  });

  it('lets the authenticated paired relay approve without browser metadata', async () => {
    const { post, confirm } = fixture();
    expect((await paired(() => confirm())).status).toBe(200);
    expect(post).toHaveBeenCalledExactlyOnceWith(approved);
  });

  it('only accepts a recent queued approval over its authenticated, unrevoked connection', async () => {
    const { post, confirm } = fixture();
    const queued = { [FORGE_QUEUED_AT_HEADER]: String(Date.now()) };
    expect((await confirm({ ...browserHeaders(localOrigin), ...queued })).status).toBe(403);
    expect((await paired(() => confirm({ [FORGE_QUEUED_AT_HEADER]: String(Date.now() - 3_600_000) }))).status).toBe(403);
    expect((await runInRelayScope({ deviceId: 'fixture-phone', stillAuthorized: () => false }, () => confirm(queued))).status).toBe(403);
    expect((await paired(() => confirm(queued))).status).toBe(200);
    expect(post).toHaveBeenCalledExactlyOnceWith(approved);
  });

  it.each(managerHeaders)('refuses %s even on a paired relay', async (header) => {
    const { post, confirm } = fixture();
    expect((await paired(() => confirm({ [header]: 'fixture-agent' }))).status).toBe(403);
    expect((await confirm({ ...localHeaders, [header]: 'fixture-agent' }, submit, localSocket)).status).toBe(403);
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { host: 'relay.invalid' },
    { origin: localOrigin },
    browserHeaders('https://unrelated.fixture.invalid'),
    { ...browserHeaders(localOrigin), 'sec-fetch-site': 'cross-site' },
    { ...browserHeaders(localOrigin), 'sec-fetch-mode': 'navigate' },
  ])('refuses unrelated request metadata %j', async (headers) => {
    const { post, confirm } = fixture();
    expect((await confirm(new Headers(Object.entries(headers)))).status).toBe(403);
    expect(post).not.toHaveBeenCalled();
  });
});

describe('hosted cockpit acting with its own GitHub credentials', () => {
  const prUrl = approved.receipt.prUrl!;
  const shown = { ...submit, preview: { ...approved.preview, prUrl } } satisfies GoalReviewReceiptInput;
  const reaches = (reachable: boolean) => vi.fn(async (url: string) => reachable && url === prUrl);

  it('posts the approved selection when its credentials reach the card’s pull request', async () => {
    const hostedForge = reaches(true);
    const { post, confirm } = fixture(hostedOrigin, { hostedForge });
    expect((await confirm(browserHeaders(hostedOrigin), shown)).status).toBe(200);
    expect(hostedForge).toHaveBeenCalledExactlyOnceWith(prUrl);
    expect(post).toHaveBeenCalledExactlyOnceWith(approved);
  });

  it.each([
    ['without credentials', reaches(false)],
    ['when the credentials fail', vi.fn(async () => { throw new Error('gh missing'); })],
  ])('keeps today’s refusal and the card’s selection %s', async (_case, hostedForge) => {
    const { post, mutate, confirm } = fixture(hostedOrigin, { hostedForge });
    const response = await confirm(browserHeaders(hostedOrigin), shown);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: unverified });
    expect(mutate).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses a card that names no pull request without asking GitHub', async () => {
    const hostedForge = reaches(true);
    const { post, confirm } = fixture(hostedOrigin, { hostedForge });
    expect(await (await confirm(browserHeaders(hostedOrigin), submit)).json()).toEqual({ error: unverified });
    expect(hostedForge).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it.each(receiptControls)('asks GitHub nothing for the $operation control', async (input) => {
    const hostedForge = reaches(true);
    const { confirm, mutate } = fixture(hostedOrigin, { hostedForge });
    expect((await confirm(browserHeaders(hostedOrigin), input)).status).toBe(200);
    expect(mutate).toHaveBeenCalledExactlyOnceWith(input);
    expect(hostedForge).not.toHaveBeenCalled();
  });

  it('acts for a phone paired with the hosted instance, and refuses without credentials', async () => {
    const acting = fixture(hostedOrigin, { hostedForge: reaches(true) });
    expect((await paired(() => acting.confirm({}, shown))).status).toBe(200);
    expect(acting.post).toHaveBeenCalledExactlyOnceWith(approved);
    const refused = fixture(hostedOrigin, { hostedForge: reaches(false) });
    expect(await (await paired(() => refused.confirm({}, shown))).json()).toEqual({ error: unverified });
    expect(refused.post).not.toHaveBeenCalled();
  });

  it('names the refusal: a local trial, and a hosted queued approval that expired', async () => {
    const localSocket = { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', localPort: 5050 };
    const trial = fixture(localOrigin, { previewSecret, previewOnly: () => true });
    const response = await trial.confirm({ ...browserHeaders(localOrigin), host: '127.0.0.1:5050' }, shown, localSocket);
    expect(await response.json()).toEqual({ error: REVIEW_PREVIEW_ONLY });
    const hosted = fixture(hostedOrigin, { hostedForge: reaches(true) });
    const stale = { [FORGE_QUEUED_AT_HEADER]: String(Date.now() - 3_600_000) };
    expect(await (await paired(() => hosted.confirm(stale, shown))).json()).toEqual({ error: REVIEW_QUEUE_EXPIRED });
    expect(trial.post).not.toHaveBeenCalled();
    expect(hosted.post).not.toHaveBeenCalled();
  });

  it('still refuses cross-site, mismatched-origin and manager requests on a hosted cockpit', async () => {
    const { post, confirm } = fixture(hostedOrigin, { hostedForge: reaches(true) });
    expect((await confirm({ ...browserHeaders(hostedOrigin), 'sec-fetch-site': 'same-site' }, shown)).status).toBe(403);
    expect((await confirm(browserHeaders(localOrigin), shown)).status).toBe(403);
    expect((await confirm({ ...browserHeaders(hostedOrigin), [MANAGER_TURN_TOKEN_HEADER]: 'fixture-agent' }, shown)).status).toBe(403);
    expect(post).not.toHaveBeenCalled();
  });

  it('leaves local, forwarded and relay-to-computer paths as they were', async () => {
    const hostedForge = reaches(true);
    const local = fixture(localOrigin, { hostedForge });
    const localSocket = { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', localPort: 5050 };
    const localHeaders = { ...browserHeaders(localOrigin), host: '127.0.0.1:5050' };
    expect((await local.confirm(localHeaders, shown, localSocket)).status).toBe(200);
    expect((await local.confirm({ ...localHeaders, 'x-forwarded-host': localHeaders.host }, shown, localSocket)).status).toBe(403);
    expect((await paired(() => local.confirm({}, shown))).status).toBe(200);
    expect(await local.merge(localHeaders)).toEqual({ writable: false });
    expect(hostedForge).not.toHaveBeenCalled();
  });

  it('lets an approved merge run only where the credentials reach that pull request', async () => {
    expect(await fixture(hostedOrigin, { hostedForge: reaches(true) }).merge(browserHeaders(hostedOrigin))).toEqual({ writable: true });
    expect(await fixture(hostedOrigin, { hostedForge: reaches(false) }).merge(browserHeaders(hostedOrigin))).toEqual({ writable: false });
    expect(await fixture(hostedOrigin, { hostedForge: reaches(true) }).merge(browserHeaders(hostedOrigin), '')).toEqual({ writable: false });
    expect(await fixture(hostedOrigin).merge(browserHeaders(hostedOrigin))).toEqual({ writable: false });
  });
});
