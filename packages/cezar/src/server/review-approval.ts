import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { relayDeviceId } from '../relay/scope.ts';
import type { AuthorizeReview } from '../managers/review-publish-receipts.ts';
import { macReviewConfirmation, reviewConfirmationDetails, type NativeReviewConfirmation } from './review-native-confirmation.ts';

const SESSION = 'cez-review-session';
const SESSION_AGE = 8 * 60 * 60;
const NATIVE_PROMPT_INTERVAL_MS = 1_000;

/** Local HTTP request metadata protects against browser CSRF. A native HTTP client can send
 * the same fields, so only the OS confirmation supplies local user consent. Hosted browsers
 * inherit the authenticated ingress, and paired devices carry the relay's verified principal. */
export function createReviewApproval(
  isManager: (c: Context) => boolean,
  sameCockpitOrigin: (c: Context, url: string) => boolean,
  isHosted: () => boolean,
  confirmNative: NativeReviewConfirmation = macReviewConfirmation,
  nativeAvailable = process.platform === 'darwin',
) {
  let nativeInFlight = false;
  let lastNativePromptAt = -Infinity;
  const authenticated: AuthorizeReview = async () => undefined;
  const authorizeLocal: AuthorizeReview = async (approved) => {
    if (!nativeAvailable) return 'To post this review, open the same chat on a paired device or use an authenticated hosted cockpit.';
    if (nativeInFlight) return 'Another review confirmation is open. Finish it and retry.';
    if (Date.now() - lastNativePromptAt < NATIVE_PROMPT_INTERVAL_MS) return 'Wait a moment, then retry the desktop confirmation.';
    nativeInFlight = true;
    try {
      const details = reviewConfirmationDetails(approved);
      lastNativePromptAt = Date.now();
      return await confirmNative(details)
        ? undefined : 'Review publication was not confirmed on this computer. You can also approve it from the same chat on a paired device.';
    } catch (error) {
      return error instanceof Error ? error.message : 'The desktop could not confirm this review.';
    } finally {
      nativeInFlight = false;
    }
  };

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
      if (!isHosted() || isManager(c) || relayDeviceId()) return;
      const origin = browserOrigin(c, c.req.header('referer'));
      if (!origin || session(c, origin)) return;
      const payload = `${Math.floor(Date.now() / 1000) + SESSION_AGE}-${randomBytes(16).toString('hex')}`;
      const secure = origin.startsWith('https:') ? '; Secure' : '';
      c.header('Set-Cookie', `${SESSION}=${payload}.${mac(`${origin} ${payload}`)}; Path=/api/v1/workspace; Max-Age=${SESSION_AGE}; HttpOnly; SameSite=Strict${secure}`, { append: true });
    },
    authority(c: Context): AuthorizeReview | undefined {
      if (isManager(c)) return undefined;
      if (relayDeviceId()) return authenticated;
      const origin = browserOrigin(c, c.req.header('origin'));
      if (!origin) return undefined;
      if (!isHosted()) return authorizeLocal;
      return session(c, origin) ? authenticated : undefined;
    },
  };
}
