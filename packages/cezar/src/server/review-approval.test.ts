import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createReviewApproval } from './review-approval.ts';
import { runInRelayScope } from '../relay/scope.ts';

function fixture(origin: string) {
  const app = new Hono();
  const approval = createReviewApproval(
    (c) => c.req.header('x-cez-manager-turn') !== undefined,
    (_c, value) => new URL(value).origin === origin,
  );
  app.get('/read', (c) => {
    approval.open(c);
    return c.json({ ok: true });
  });
  app.post('/confirm', (c) => c.json({ ok: approval.permits(c) }, approval.permits(c) ? 200 : 403));
  const browser = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' };
  const cookie = (response: Response) => response.headers.get('set-cookie')?.split(';')[0];
  return { app, origin, browser, cookie };
}

describe('review approval principal', () => {
  for (const origin of ['http://127.0.0.1:5050', 'https://cockpit.fixture.invalid']) {
    it(`requires a cockpit session for ${origin}`, async () => {
      const { app, browser, cookie } = fixture(origin);
      const response = await app.request('/read', { headers: { ...browser, referer: `${origin}/manager/fixture` } });
      expect(response.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Strict');
      if (origin.startsWith('https:')) expect(response.headers.get('set-cookie')).toContain('; Secure');
      const session = cookie(response)!;
      const tryConfirm = (headers?: HeadersInit) => app.request('/confirm', { method: 'POST', ...(headers ? { headers } : {}) });
      expect((await tryConfirm()).status).toBe(403);
      expect((await tryConfirm({ ...browser, origin })).status).toBe(403);
      expect((await tryConfirm({ cookie: session })).status).toBe(403);
      expect((await tryConfirm({ ...browser, origin, cookie: session })).status).toBe(200);
      expect((await tryConfirm({ ...browser, origin, cookie: session, 'x-cez-manager-turn': 'fixture-agent' })).status).toBe(403);
      expect((await tryConfirm({ ...browser, origin: 'https://different.fixture.invalid', cookie: session })).status).toBe(403);
      expect((await tryConfirm({ ...browser, origin, cookie: `${session}0` })).status).toBe(403);
    });
  }

  it('accepts an authenticated relay principal, and rejects manager or plain requests', async () => {
    const { app } = fixture('http://127.0.0.1:5050');
    const confirm = (headers: HeadersInit = {}) => app.request('/confirm', { method: 'POST', headers });
    expect((await confirm({ host: 'relay.invalid' })).status).toBe(403);
    expect((await runInRelayScope({ deviceId: 'fixture-phone' }, () => confirm())).status).toBe(200);
    expect((await runInRelayScope({ deviceId: 'fixture-phone' }, () => confirm({ 'x-cez-manager-turn': 'fixture-agent' }))).status).toBe(403);
  });
});
