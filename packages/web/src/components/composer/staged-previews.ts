/**
 * Preview metadata for recently staged uploads, so optimistic chat bubbles show thumbnails at once.
 * A leaf with no imports: the outbox reads it, and test-setup loads the outbox before any test's
 * mocks, so pulling in attachment-staging (and the real API client) here would defeat them.
 */
export interface StagedPreview {
  name: string
  mediaType: string
  previewUrl?: string
}

const stagedPreviews = new Map<string, StagedPreview>()
const STAGED_PREVIEW_LIMIT = 64

export function getStagedPreview(uploadId: string): StagedPreview | undefined {
  return stagedPreviews.get(uploadId)
}

export function rememberStagedPreview(uploadId: string, preview: StagedPreview): void {
  stagedPreviews.delete(uploadId)
  stagedPreviews.set(uploadId, preview)
  if (stagedPreviews.size > STAGED_PREVIEW_LIMIT) {
    const oldest = stagedPreviews.keys().next().value
    if (oldest !== undefined) stagedPreviews.delete(oldest)
  }
}

export function resetStagedPreviews(): void {
  stagedPreviews.clear()
}
