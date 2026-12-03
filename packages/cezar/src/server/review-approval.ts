import type { Context } from 'hono';
import { reviewPublishChoice, type GoalReviewReceiptInput } from '@open-mercato/cezar-contract';
import { relayDeviceId } from '../relay/scope.ts';
import type { AuthorizeReview } from '../managers/review-publish-receipts.ts';

const PAIRED_HANDOFF = 'To post this review, open the same chat on a paired device.';
const approveOnPairedDevice: AuthorizeReview = async () => PAIRED_HANDOFF;
const pairedApproval: AuthorizeReview = async () => undefined;

/** Hand off before saving a posting attempt, so the paired user sees the original card
 * and makes their own selection there. Existing receipt controls and discard stay available. */
export function reviewApprovalHandoff(authorize: AuthorizeReview, input: GoalReviewReceiptInput): string | undefined {
  if (authorize !== approveOnPairedDevice || input.operation === 'check' || input.operation === 'next') return undefined;
  if (input.operation === 'submit') {
    const choice = reviewPublishChoice(input.answer);
    if (!choice || choice.action === 'discard') return undefined;
  }
  return PAIRED_HANDOFF;
}

/** The authenticated relay binds this request to a paired device. The receipt service
 * binds that approval to the reconstructed draft and rechecks it before writing.
 * Matching browser metadata only admits the inline handoff and receipt controls. */
export function createReviewApproval(
  isManager: (c: Context) => boolean,
  sameCockpitOrigin: (c: Context, url: string) => boolean,
) {
  return {
    authority(c: Context): AuthorizeReview | undefined {
      if (isManager(c)) return undefined;
      if (relayDeviceId()) return pairedApproval;
      const origin = c.req.header('origin');
      if (!origin || c.req.header('sec-fetch-site') !== 'same-origin'
        || !['cors', 'same-origin'].includes(c.req.header('sec-fetch-mode') ?? '')
        || !sameCockpitOrigin(c, origin)) return undefined;
      return approveOnPairedDevice;
    },
  };
}
