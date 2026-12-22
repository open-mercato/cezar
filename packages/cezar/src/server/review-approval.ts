import { createHmac, timingSafeEqual } from 'node:crypto';
import type { HttpBindings } from '@hono/node-server';
import type { Context } from 'hono';
import {
  REVIEW_FORGE_UNREACHABLE, REVIEW_NOT_DIRECT, REVIEW_PREVIEW_ONLY, REVIEW_QUEUE_EXPIRED,
  reviewPublishChoice, type GoalReviewReceiptInput,
} from '@open-mercato/cezar-contract';
import { relayApprovalCurrent, relayDeviceId } from '../relay/scope.ts';
import type { AuthorizeReview } from '../managers/review-publish-receipts.ts';
import { isLoopbackHostHeader } from './capabilities.ts';

const approved: AuthorizeReview = async () => undefined;
const queuedApproval: AuthorizeReview = Object.assign(async () => undefined, { queued: true as const });
// A lease that only reads status. Each names why this click cannot publish, so the card can say so.
const refusals = new Map<AuthorizeReview, string>();
const statusOnly = (reason: string): AuthorizeReview => {
  const lease: AuthorizeReview = async () => reason;
  refusals.set(lease, reason);
  return lease;
};
const previewOnlyLease = statusOnly(REVIEW_PREVIEW_ONLY);
const unreachableForge = statusOnly(REVIEW_FORGE_UNREACHABLE);
const notDirect = statusOnly(REVIEW_NOT_DIRECT);
const queueExpired = statusOnly(REVIEW_QUEUE_EXPIRED);
export const REVIEW_COCKPIT_ERROR = 'Open this review in the cockpit to use its publish controls.';
export const FORGE_QUEUED_AT_HEADER = 'x-cezar-forge-queued-at';

function matchesSecret(received: string | undefined, expected: string | undefined) {
  if (!received || !expected || !/^[a-f0-9]{64}$/.test(received) || !/^[a-f0-9]{64}$/.test(expected)) return false;
  return timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'));
}

/** Authenticate the sidecar to the shell before granting a loopback origin native IPC. */
export function proveDesktopReviewListener(challenge: string | undefined, secret: string | undefined) {
  if (!secret || !challenge || !/^[a-f0-9]{64}$/.test(challenge)) return undefined;
  return createHmac('sha256', secret).update(challenge).digest('hex');
}

function directLoopback(c: Context) {
  const socket = (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket;
  if (!isLoopbackHostHeader(socket?.localAddress) || !isLoopbackHostHeader(socket?.remoteAddress)) return false;
  return !Object.keys(c.req.header()).some((name) =>
    name === 'forwarded' || name === 'via' || name === 'x-real-ip' || name.startsWith('x-forwarded-'));
}

/** A direct loopback browser uses the local user's GitHub CLI authority. Origin and Fetch
 * Metadata defend against browser CSRF. Local processes under that user can set those headers
 * and already have the same authority through `gh`. The trial uses its own launch proof. */
export function createReviewApproval(
  isManager: (c: Context) => boolean,
  sameCockpitOrigin: (c: Context, url: string) => boolean,
  sessions: {
    desktopSecret?: string | undefined;
    previewSecret?: string | undefined;
    previewOnly?: () => boolean;
    hosted?: () => boolean;
    /** Whether this process's own GitHub credentials can read the pull request at this URL. */
    hostedForge?: (prUrl: string) => Promise<boolean>;
  } = {},
) {
  // A hosted process acts with its own GitHub credentials, only when they reach the card's pull request.
  const hostedAuthority = async (target: ReviewTarget, lease: AuthorizeReview) => {
    const url = typeof target === 'function' ? await target().catch(() => undefined) : target;
    return url && await sessions.hostedForge?.(url).catch(() => false) ? lease : unreachableForge;
  };
  const approval = {
    /** `target` is the pull request the action is about, resolved by the server and only on a hosted
     * cockpit; a hosted cockpit acts only on one its credentials reach. */
    async authority(c: Context, target?: ReviewTarget): Promise<AuthorizeReview | undefined> {
      if (isManager(c)) return undefined;
      const previewOnly = sessions.previewOnly?.() === true;
      const hosted = sessions.hosted?.() === true;
      const queuedAt = c.req.header(FORGE_QUEUED_AT_HEADER);
      if (relayDeviceId()) {
        if (!relayApprovalCurrent()) return undefined;
        if (previewOnly) return previewOnlyLease;
        if (queuedAt === undefined) return hosted ? hostedAuthority(target, approved) : approved;
        const age = Date.now() - Number(queuedAt);
        const lease = /^\d{13}$/.test(queuedAt) && age >= -60_000 && age <= 15 * 60_000 ? queuedApproval : undefined;
        if (hosted) return lease ? hostedAuthority(target, lease) : queueExpired;
        return lease;
      }
      if (queuedAt !== undefined) return undefined;
      const origin = c.req.header('origin');
      if (!origin || !sameCockpitOrigin(c, origin)) return undefined;
      const signature = c.req.header('x-cezar-desktop-review');
      if (!hosted && c.req.header('sec-fetch-site') === undefined && sessions.desktopSecret && signature) {
        const signed = createHmac('sha256', sessions.desktopSecret)
          .update('review-receipt\n').update(c.req.path).update('\n').update(await c.req.text()).digest('hex');
        if (matchesSecret(signature, signed)) return previewOnly ? previewOnlyLease : approved;
      }
      if (c.req.header('sec-fetch-site') !== 'same-origin'
        || !['cors', 'same-origin'].includes(c.req.header('sec-fetch-mode') ?? '')) return undefined;
      // The ingress authenticates access to the hosted cockpit, not the user's computer: a hosted
      // process acts only with its own GitHub credentials, the same ones its tasks already use.
      if (hosted) return previewOnly ? previewOnlyLease : hostedAuthority(target, approved);
      if (!directLoopback(c)) return notDirect;
      if (previewOnly && (sessions.desktopSecret || !matchesSecret(c.req.header('x-cezar-dev-review'), sessions.previewSecret))) return previewOnlyLease;
      return approved;
    },
  };
  return { ...approval, canWrite: async (c: Context, target?: ReviewTarget) => {
    const lease = await approval.authority(c, target);
    return lease === approved || lease === queuedApproval;
  } };
}

/** A pull request URL the server derives itself (never from the request body), resolved only when needed. */
export type ReviewTarget = string | undefined | (() => Promise<string | undefined>);

/** The pull request a hosted cockpit must reach before it acts on this click, read from the stored
 * card (its draft for a submit, its receipt for retry/redo/post-comment); none for reads and discards. */
export function reviewActionTarget(
  input: GoalReviewReceiptInput,
  stored: { receiptPrUrl?: () => string | undefined; cardPrUrl?: () => Promise<string | undefined> },
): ReviewTarget {
  if (input.operation === 'check' || input.operation === 'next') return undefined;
  if (input.operation !== 'submit') return async () => stored.receiptPrUrl?.();
  const choice = reviewPublishChoice(input.answer);
  return choice && choice.action !== 'discard' ? async () => stored.cardPrUrl?.() : undefined;
}

/** Keep an unverified click on the original card, with its exact selection available to retry, and say why. */
export function reviewApprovalError(authority: AuthorizeReview, input: GoalReviewReceiptInput): string | undefined {
  const reason = refusals.get(authority);
  if (!reason) return undefined;
  if (input.operation === 'check' || input.operation === 'next') return undefined;
  if (input.operation === 'submit') {
    const choice = reviewPublishChoice(input.answer);
    if (!choice || choice.action === 'discard') return undefined;
  }
  return reason;
}
