import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { reviewPublishChoice, type GoalReviewReceiptInput } from '@open-mercato/cezar-contract';
import { relayDeviceId } from '../relay/scope.ts';
import type { AuthorizeReview } from '../managers/review-publish-receipts.ts';

const approved: AuthorizeReview = async () => undefined;
const AUTHORITY_ERROR = 'This session could not be verified. Sign in again and reopen the review.';
const INGRESS_ERROR = 'Review publishing is unavailable in this cockpit.';
const statusOnly: AuthorizeReview = async () => AUTHORITY_ERROR;
const unconfiguredIngress: AuthorizeReview = async () => INGRESS_ERROR;
export const REVIEW_COCKPIT_ERROR = 'Open this review in the cockpit to use its publish controls.';

function matchesSecret(received: string | undefined, expected: string | undefined) {
  if (!received || !expected || !/^[a-f0-9]{64}$/.test(received) || !/^[a-f0-9]{64}$/.test(expected)) return false;
  return timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'));
}

/** Authenticate the sidecar to the shell before granting a loopback origin native IPC. */
export function proveDesktopReviewListener(challenge: string | undefined, secret: string | undefined) {
  if (!secret || !challenge || !/^[a-f0-9]{64}$/.test(challenge)) return undefined;
  return createHmac('sha256', secret).update(challenge).digest('hex');
}

/** Only native IPC, an authenticated ingress, or the encrypted relay can authorize a write.
 * Browser metadata remains a CSRF check, including when a browser has signed in to the ingress. */
export function createReviewApproval(
  isManager: (c: Context) => boolean,
  sameCockpitOrigin: (c: Context, url: string) => boolean,
  sessions: { desktopSecret?: string | undefined; ingressSecret?: string | undefined; hosted?: () => boolean } = {},
) {
  return {
    async authority(c: Context): Promise<AuthorizeReview | undefined> {
      if (isManager(c)) return undefined;
      if (relayDeviceId()) return approved;
      const origin = c.req.header('origin');
      if (!origin || !sameCockpitOrigin(c, origin)) return undefined;
      const hosted = sessions.hosted?.() === true;
      const signature = c.req.header('x-cezar-desktop-review');
      if (!hosted && c.req.header('sec-fetch-site') === undefined && sessions.desktopSecret && signature) {
        const signed = createHmac('sha256', sessions.desktopSecret)
          .update('review-receipt\n').update(c.req.path).update('\n').update(await c.req.text()).digest('hex');
        if (matchesSecret(signature, signed)) return approved;
      }
      if (c.req.header('sec-fetch-site') !== 'same-origin'
        || !['cors', 'same-origin'].includes(c.req.header('sec-fetch-mode') ?? '')) return undefined;
      if (!hosted) return statusOnly;
      if (!sessions.ingressSecret || !/^[a-f0-9]{64}$/.test(sessions.ingressSecret)) return unconfiguredIngress;
      return matchesSecret(c.req.header('x-cezar-ingress-review'), sessions.ingressSecret) ? approved : statusOnly;
    },
  };
}

/** Keep an unverified click on the original card, with its exact selection available to retry. */
export function reviewApprovalError(authority: AuthorizeReview, input: GoalReviewReceiptInput): string | undefined {
  if (authority !== statusOnly && authority !== unconfiguredIngress) return undefined;
  if (input.operation === 'check' || input.operation === 'next') return undefined;
  if (input.operation === 'submit') {
    const choice = reviewPublishChoice(input.answer);
    if (!choice || choice.action === 'discard') return undefined;
  }
  return authority === unconfiguredIngress ? INGRESS_ERROR : AUTHORITY_ERROR;
}
