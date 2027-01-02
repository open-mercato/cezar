import { ApiError } from '@/api/client'

/** The server's own cap on messages stacked onto a queued run (`queued-bounds.ts`). */
export const MAX_QUEUED_MESSAGES = 20

/**
 * A refusal the server answers on purpose — a 409 guarding a precondition ("run is active — cancel
 * it first", "this account has no config.toml yet") or the queued-message cap — is shown to the
 * user, never reported as a crash (telemetry e06065bd, c1aa742c, 45a4614e).
 */
export function isExpectedRefusal(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return error.status === 409 || (error.status === 400 && error.message.startsWith('too many queued '))
}

/** A queued run whose stack already holds the most the server accepts — a further send would 400. */
export function isQueueFull(run: { status: string; queuedMessages?: readonly unknown[] }): boolean {
  return run.status === 'queued' && (run.queuedMessages?.length ?? 0) >= MAX_QUEUED_MESSAGES
}
