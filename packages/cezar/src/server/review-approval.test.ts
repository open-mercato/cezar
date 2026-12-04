import { createHmac } from 'node:crypto';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { MANAGER_TURN_TOKEN_HEADER, goalReviewReceiptInputSchema, type GoalReviewReceiptInput } from '@open-mercato/cezar-contract';
import type { ApprovedReview } from '../managers/review-publish-receipts.ts';
import { runInRelayScope } from '../relay/scope.ts';
import { createReviewApproval, proveDesktopReviewListener, reviewApprovalError } from './review-approval.ts';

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
const browserHeaders = (origin: string) => ({ origin, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' });
const managerHeaders = [MANAGER_TURN_TOKEN_HEADER, 'x-cezar-manager-agent'];
const submit = { operation: 'submit', answer: approved.answer } as const;
const receiptControls = [
  { operation: 'check', attemptId: approved.receipt.attemptId },
  { operation: 'next' },
  { operation: 'submit', answer: 'Publish: Don’t post. Publish nothing; keep the drafts local.' },
] satisfies GoalReviewReceiptInput[];
const paired = (fn: () => Response | Promise<Response>) => runInRelayScope({ deviceId: 'fixture-phone' }, fn);

function fixture(origin = localOrigin, configureIngress = true) {
  const app = new Hono();
  const post = vi.fn();
  const mutate = vi.fn();
  const approval = createReviewApproval(
    (c) => managerHeaders.some((name) => c.req.header(name) !== undefined),
    (_c, value) => value === origin,
    { desktopSecret, ...(configureIngress ? { ingressSecret } : {}), hosted: () => origin === hostedOrigin },
  );
  app.get('/read', (c) => c.json({ ok: true }));
  app.post('/confirm', async (c) => {
    const authorize = await approval.authority(c);
    if (!authorize) return c.json({ error: 'Requires user approval' }, 403);
    const input = goalReviewReceiptInputSchema.parse(await c.req.json());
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
  const confirm = (headers: HeadersInit = {}, input: GoalReviewReceiptInput = submit) =>
    app.request('/confirm', { method: 'POST', headers, body: JSON.stringify(input) });
  return { post, mutate, read, confirm };
}

describe('review approval principal', () => {
  it.each([localOrigin, hostedOrigin])('refuses spoofable browser metadata sent to %s', async (origin) => {
    const { post, mutate, read, confirm } = fixture(origin);
    expect((await read()).headers.get('set-cookie')).toBeNull();
    const response = await confirm(browserHeaders(origin));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'This session could not be verified. Sign in again and reopen the review.' });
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

  it('requires an authenticated ingress assertion as well as a same-origin request', async () => {
    const { post, confirm } = fixture(hostedOrigin);
    const proof = { ...browserHeaders(hostedOrigin), 'x-cezar-ingress-review': ingressSecret };
    expect((await confirm({ ...browserHeaders(hostedOrigin), 'x-forwarded-user': 'user' })).status).toBe(403);
    expect((await confirm({ ...proof, 'x-cezar-ingress-review': desktopSecret })).status).toBe(403);
    expect((await confirm({ ...proof, origin: localOrigin })).status).toBe(403);
    expect((await confirm({ ...proof, 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await confirm({ ...proof, [MANAGER_TURN_TOKEN_HEADER]: 'fixture-agent' })).status).toBe(403);
    expect((await confirm(proof)).status).toBe(200);
    expect(post).toHaveBeenCalledExactlyOnceWith(approved);
  });

  it('explains why an unconfigured hosted cockpit cannot verify the approval', async () => {
    const { confirm, mutate } = fixture(hostedOrigin, false);
    const response = await confirm(browserHeaders(hostedOrigin));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Review publishing is unavailable in this cockpit.' });
    expect(mutate).not.toHaveBeenCalled();
  });

  it('lets the authenticated paired relay approve without browser metadata', async () => {
    const { post, confirm } = fixture();
    expect((await paired(() => confirm())).status).toBe(200);
    expect(post).toHaveBeenCalledExactlyOnceWith(approved);
  });

  it.each(managerHeaders)('refuses %s even on a paired relay', async (header) => {
    const { post, confirm } = fixture();
    expect((await paired(() => confirm({ [header]: 'fixture-agent' }))).status).toBe(403);
    expect((await confirm({ ...browserHeaders(localOrigin), [header]: 'fixture-agent' })).status).toBe(403);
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
