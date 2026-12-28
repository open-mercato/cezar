import type { ChatSourceProvenance } from '@open-mercato/cezar-contract';
import { publicRunRecord, type RunRecord } from './store.ts';

/** No chat, user, bot or message identifier. */
export type PublicChatSource = ChatSourceProvenance;
type ProjectedRun = ReturnType<typeof publicRunRecord>;
export type PublicRun = Omit<ProjectedRun, 'chatSource' | 'reviewParked' | 'routineResults'> & { chatSource?: PublicChatSource };

/**
 * Every run that leaves the process (routes, SSE frames) goes through here (spec 2026-10-29):
 * the session-handle projection of `publicRunRecord`, then the chat identifiers and the engine's
 * own bookkeeping, which the contract does not declare, stripped.
 */
export function publicRun(run: RunRecord): PublicRun {
  const { chatSource, reviewParked: _parked, routineResults: _results, ...rest } = publicRunRecord(run);
  if (!chatSource) return rest;
  const { provider, id, projectId, receiverId, requestId, runId, createdAt } = chatSource;
  return { ...rest, chatSource: { provider, id, projectId, receiverId, requestId, ...(runId ? { runId } : {}), createdAt } };
}
