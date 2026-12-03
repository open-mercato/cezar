import type { Context } from 'hono';
import { relayDeviceId } from '../relay/scope.ts';
import type { AuthorizeReview } from '../managers/review-publish-receipts.ts';
import { macReviewConfirmation, reviewConfirmationDetails, type NativeReviewConfirmation } from './review-native-confirmation.ts';

const NATIVE_PROMPT_INTERVAL_MS = 1_000;
const approveOnPairedDevice: AuthorizeReview = async () =>
  'To post this review, open the same chat on a paired device.';

/** Local HTTP request metadata protects against browser CSRF. A native HTTP client can send
 * the same fields. Local consent needs OS confirmation. Hosted mode supplies no verified
 * ingress principal to this app, so hosted users can approve on a paired device. */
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
    if (!nativeAvailable) return approveOnPairedDevice(approved);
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

  return {
    authority(c: Context): AuthorizeReview | undefined {
      if (isManager(c)) return undefined;
      if (relayDeviceId()) return authenticated;
      const origin = c.req.header('origin');
      if (!origin || c.req.header('sec-fetch-site') !== 'same-origin'
        || !['cors', 'same-origin'].includes(c.req.header('sec-fetch-mode') ?? '')
        || !sameCockpitOrigin(c, origin)) return undefined;
      return isHosted() ? approveOnPairedDevice : authorizeLocal;
    },
  };
}
