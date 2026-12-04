import { createHmac, timingSafeEqual } from 'node:crypto';
import type { HttpBindings } from '@hono/node-server';
import type { Context } from 'hono';
import { reviewPublishChoice, type GoalReviewReceiptInput } from '@open-mercato/cezar-contract';
import { relayDeviceId } from '../relay/scope.ts';
import { REVIEW_SESSION_UNAVAILABLE, type AuthorizeReview } from '../managers/review-publish-receipts.ts';
import { isLoopbackHostHeader } from './capabilities.ts';

const approved: AuthorizeReview = async () => undefined;
const statusOnly: AuthorizeReview = async () => REVIEW_SESSION_UNAVAILABLE;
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

function localPreviewAuthority(c: Context, previewSecret?: string) {
  if (!matchesSecret(c.req.header('x-cezar-dev-review'), previewSecret)) return false;
  const socket = (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket;
  if (!isLoopbackHostHeader(socket?.localAddress) || !isLoopbackHostHeader(socket?.remoteAddress)) return false;
  return !Object.keys(c.req.header()).some((name) =>
    name === 'forwarded' || name === 'via' || name === 'x-real-ip' || name.startsWith('x-forwarded-'));
}

/** Browser metadata is a CSRF check. Publishing also needs the private preview launch
 * proof on a loopback connection, native IPC, authenticated ingress or encrypted relay. */
export function createReviewApproval(
  isManager: (c: Context) => boolean,
  sameCockpitOrigin: (c: Context, url: string) => boolean,
  sessions: {
    desktopSecret?: string | undefined;
    ingressSecret?: string | undefined;
    previewSecret?: string | undefined;
    previewOnly?: () => boolean;
    hosted?: () => boolean;
  } = {},
) {
  return {
    async authority(c: Context): Promise<AuthorizeReview | undefined> {
      if (isManager(c)) return undefined;
      const previewOnly = sessions.previewOnly?.() === true;
      if (relayDeviceId()) return previewOnly ? statusOnly : approved;
      const origin = c.req.header('origin');
      if (!origin || !sameCockpitOrigin(c, origin)) return undefined;
      const hosted = sessions.hosted?.() === true;
      const signature = c.req.header('x-cezar-desktop-review');
      if (!hosted && c.req.header('sec-fetch-site') === undefined && sessions.desktopSecret && signature) {
        const signed = createHmac('sha256', sessions.desktopSecret)
          .update('review-receipt\n').update(c.req.path).update('\n').update(await c.req.text()).digest('hex');
        if (matchesSecret(signature, signed)) return previewOnly ? statusOnly : approved;
      }
      if (c.req.header('sec-fetch-site') !== 'same-origin'
        || !['cors', 'same-origin'].includes(c.req.header('sec-fetch-mode') ?? '')) return undefined;
      if (!hosted) {
        return !sessions.desktopSecret && localPreviewAuthority(c, sessions.previewSecret)
          ? approved : statusOnly;
      }
      return matchesSecret(c.req.header('x-cezar-ingress-review'), sessions.ingressSecret) ? approved : statusOnly;
    },
  };
}

/** Keep an unverified click on the original card, with its exact selection available to retry. */
export function reviewApprovalError(authority: AuthorizeReview, input: GoalReviewReceiptInput): string | undefined {
  if (authority !== statusOnly) return undefined;
  if (input.operation === 'check' || input.operation === 'next') return undefined;
  if (input.operation === 'submit') {
    const choice = reviewPublishChoice(input.answer);
    if (!choice || choice.action === 'discard') return undefined;
  }
  return REVIEW_SESSION_UNAVAILABLE;
}
