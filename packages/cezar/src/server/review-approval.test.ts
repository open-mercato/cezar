import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { ApprovedReview } from '../managers/review-publish-receipts.ts';
import { runInRelayScope } from '../relay/scope.ts';
import { createReviewApproval } from './review-approval.ts';

const approved: ApprovedReview = {
  receipt: {
    status: 'posting', action: 'request-changes', prNumber: 42, prUrl: 'https://github.com/fixture-owner/review-fixture/pull/42',
    attemptId: '4c51df71-3ec9-4bb3-8151-de693518763e', startedAt: '2026-12-03T10:00:00Z',
    report: 'fixture/review', headSha: 'a'.repeat(40), commentCount: 1, includesBody: true,
  },
  preview: { kind: 'review', body: 'Exact review summary.', items: [
    { id: 'one', file: 'sample.ts', line: 9, side: 'LEFT', body: 'Original.' },
    { id: 'two', file: 'sample.ts', line: 14, body: 'Skipped.' },
  ] },
  answer: 'Publish: Post selected\nReview draft edits: [{"id":"one","body":"Exact edit."}]\nPost items: one · skip: two · state: request-changes · body: keep',
};
const browser = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' };

function fixture(hosted = false, available = true) {
  const origin = hosted ? 'https://cockpit.fixture.invalid' : 'http://127.0.0.1:5050';
  const app = new Hono();
  const native = vi.fn<(details: string) => Promise<boolean>>(async () => false);
  const post = vi.fn();
  const approval = createReviewApproval(
    (c) => c.req.header('x-cez-manager-turn') !== undefined,
    (_c, value) => new URL(value).origin === origin,
    () => hosted, native, available,
  );
  app.get('/read', (c) => {
    approval.open(c);
    return c.json({ ok: true });
  });
  app.post('/confirm', async (c) => {
    const authorize = approval.authority(c);
    if (!authorize) return c.json({ error: 'Requires user approval' }, 403);
    const refusal = await authorize(approved);
    if (refusal) return c.json({ error: refusal }, 403);
    post();
    return c.json({ ok: true });
  });
  const read = () => app.request('/read', { headers: { ...browser, referer: `${origin}/manager/fixture` } });
  const confirm = (headers: HeadersInit = {}) => app.request('/confirm', { method: 'POST', headers });
  return { origin, post, native, read, confirm };
}

describe('review approval principal', () => {
  it('does not mint local authority for an HTTP caller asserting browser metadata', async () => {
    const { origin, post, native, read, confirm } = fixture();
    const response = await read();
    expect(response.headers.get('set-cookie')).toBeNull();
    expect((await confirm({ ...browser, origin })).status).toBe(403);
    expect(native).toHaveBeenCalledOnce();
    expect(post).not.toHaveBeenCalled();
  });

  it('requires exact user-mediated native confirmation for every local approval', async () => {
    const { origin, post, native, confirm } = fixture();
    native.mockResolvedValueOnce(true);
    expect((await confirm({ ...browser, origin })).status).toBe(200);
    const details = native.mock.calls[0]![0];
    for (const exact of ['Request changes', approved.receipt.prUrl!, approved.receipt.headSha!, 'Review task: fixture/review',
      'Exact review summary.', 'sample.ts:9 (LEFT)', 'Exact edit.']) {
      expect(details).toContain(exact);
    }
    expect(details).not.toMatch(/Original|Skipped/);
    expect((await confirm({ ...browser, origin })).status).toBe(403);
    expect(post).toHaveBeenCalledOnce();
  });

  it('serializes and rate limits native confirmation requests', async () => {
    const { origin, post, native, confirm } = fixture();
    let finish!: (confirmed: boolean) => void;
    native.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const first = confirm({ ...browser, origin });
    await vi.waitFor(() => expect(native).toHaveBeenCalledOnce());
    const busy = await confirm({ ...browser, origin });
    expect(await busy.text()).toContain('Another review confirmation is open');
    finish(false);
    expect((await first).status).toBe(403);
    const limited = await confirm({ ...browser, origin });
    expect(await limited.text()).toContain('Wait a moment');
    expect(native).toHaveBeenCalledOnce();
    expect(post).not.toHaveBeenCalled();
  });

  it('keeps authenticated hosted browsers behind their existing ingress', async () => {
    const { origin, post, native, read, confirm } = fixture(true);
    const response = await read();
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly; SameSite=Strict; Secure');
    const session = cookie.split(';')[0]!;
    expect((await confirm()).status).toBe(403);
    expect((await confirm({ ...browser, origin })).status).toBe(403);
    expect((await confirm({ cookie: session })).status).toBe(403);
    expect((await confirm({ ...browser, origin, cookie: session })).status).toBe(200);
    expect((await confirm({ ...browser, origin, cookie: session, 'x-cez-manager-turn': 'fixture-agent' })).status).toBe(403);
    expect((await confirm({ ...browser, origin: 'https://different.fixture.invalid', cookie: session })).status).toBe(403);
    expect((await confirm({ ...browser, origin, cookie: `${session}0` })).status).toBe(403);
    expect(post).toHaveBeenCalledOnce();
    expect(native).not.toHaveBeenCalled();
  });

  it('offers authenticated paired relay when native confirmation is unavailable', async () => {
    const { origin, post, native, confirm } = fixture(false, false);
    expect((await confirm({ host: 'relay.invalid' })).status).toBe(403);
    const local = await confirm({ ...browser, origin });
    expect(local.status).toBe(403);
    expect(await local.text()).toContain('paired device');
    expect((await runInRelayScope({ deviceId: 'fixture-phone' }, () => confirm())).status).toBe(200);
    expect((await runInRelayScope({ deviceId: 'fixture-phone' }, () => confirm({ 'x-cez-manager-turn': 'fixture-agent' }))).status).toBe(403);
    expect(post).toHaveBeenCalledOnce();
    expect(native).not.toHaveBeenCalled();
  });
});
