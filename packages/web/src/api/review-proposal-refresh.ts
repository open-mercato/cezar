import { isReviewPreview, type ManagerMessage } from '@open-mercato/cezar-api-client'

// Match the exact PR read's cache lifetime and stop as soon as the card settles.
export const REVIEW_PROPOSAL_REFRESH_MS = 30_000

export function isOpenReviewProposal(message: ManagerMessage): boolean {
  return message.kind === 'assistant' && !!message.ask && !message.streaming
    && message.askAnswer === undefined && !message.askClosed && !message.reviewPublishReceipt
    && isReviewPreview(message.ask.preview)
}
