import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { relayDeviceId } from '../relay/scope.ts';

const SESSION = 'cez-review-session';
const SESSION_AGE = 8 * 60 * 60;

/** A browser session is issued only from the same-origin cockpit. Hosted mode inherits the cockpit
 * ingress's authentication. A paired phone has its own authenticated principal in relay scope.
 * As elsewhere in the local cockpit, processes running as the same OS user are inside the OS
 * trust boundary. Plain API requests and the manager's tool transport are not browser sessions. */
export function createReviewApproval(isManager: (c: Context) => boolean, sameCockpitOrigin: (c: Context, url: string) => boolean) {
  const secret = randomBytes(32);
  const mac = (value: string) => createHmac('sha256', secret).update(value).digest('hex');
  function session(c: Context, origin: string) {
    const value = c.req.header('cookie')?.split(';').map((field) => field.trim()).find((field) => field.startsWith(`${SESSION}=`))?.slice(SESSION.length + 1);
    const match = /^(\d{10})-([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(value ?? '');
    if (!match || Number(match[1]) < Math.floor(Date.now() / 1000)) return undefined;
    const payload = `${match[1]}-${match[2]}`;
    return timingSafeEqual(Buffer.from(match[3]!, 'hex'), Buffer.from(mac(`${origin} ${payload}`), 'hex')) ? payload : undefined;
  }
  function browserOrigin(c: Context, url: string | undefined) {
    if (url === undefined || c.req.header('sec-fetch-site') !== 'same-origin'
      || !['cors', 'same-origin'].includes(c.req.header('sec-fetch-mode') ?? '')
      || !sameCockpitOrigin(c, url)) return undefined;
    try {
      const parsed = new URL(url);
      return ['https:', 'http:'].includes(parsed.protocol) ? parsed.origin : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    /** Called by chat reads, before the user can act on the reply card. */
    open(c: Context) {
      if (isManager(c) || relayDeviceId()) return;
      const origin = browserOrigin(c, c.req.header('referer'));
      if (!origin || session(c, origin)) return;
      const payload = `${Math.floor(Date.now() / 1000) + SESSION_AGE}-${randomBytes(16).toString('hex')}`;
      const secure = origin.startsWith('https:') ? '; Secure' : '';
      c.header('Set-Cookie', `${SESSION}=${payload}.${mac(`${origin} ${payload}`)}; Path=/api/v1/workspace; Max-Age=${SESSION_AGE}; HttpOnly; SameSite=Strict${secure}`, { append: true });
    },
    permits(c: Context) {
      if (isManager(c)) return false;
      if (relayDeviceId()) return true;
      const origin = browserOrigin(c, c.req.header('origin'));
      return origin !== undefined && session(c, origin) !== undefined;
    },
  };
}
