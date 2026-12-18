/**
 * Preview metadata for recently staged uploads, so optimistic chat bubbles show thumbnails at once.
 * Its own module, free of the API client: the manager outbox reads it, and the test setup imports
 * the outbox before any test file's `vi.mock('@/api/client')` could apply.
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

export function clearStagedPreviews(): void {
  stagedPreviews.clear()
}
