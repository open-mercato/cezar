import type { PendingAttachment } from '@/components/composer/composer-attachments'

/**
 * A chat's unsent reply, kept per chat in this browser (user, 3 Dec): the text in localStorage, the
 * attachments in memory for the tab (multi-MB base64 has no business in localStorage). Deleting a
 * goal or a workspace forgets its drafts, so nothing outlives the chat it was written for.
 */
const PREFIX = 'cez-chat-draft:'

export const chatDraftKey = {
  goal: (workspaceId: string, goalId: string) => `goal:${workspaceId}:${goalId}`,
  goalQuestion: (goalKey: string, questionId: string) => `${goalKey}:question:${questionId}`,
  workspace: (workspaceId: string) => `workspace:${workspaceId}`,
  manager: (managerId: string) => `manager:${managerId}`,
}

export function readChatDraft(key: string): string {
  try {
    return localStorage.getItem(PREFIX + key) ?? ''
  } catch {
    return ''
  }
}

export function writeChatDraft(key: string, text: string): void {
  try {
    if (text === '') localStorage.removeItem(PREFIX + key)
    else localStorage.setItem(PREFIX + key, text)
  } catch {
    // Private mode or a full disk: the draft lasts as long as the page.
  }
}

const attachments = new Map<string, PendingAttachment[]>()

export function readChatAttachments(key: string): PendingAttachment[] {
  return attachments.get(key) ?? []
}

export function writeChatAttachments(key: string, list: PendingAttachment[]): void {
  if (list.length === 0) attachments.delete(key)
  else attachments.set(key, list)
}

/** Forget every draft of chats matching `matches` (a deleted goal, or a workspace and its goals). */
function forget(matches: (key: string) => boolean): void {
  for (const key of [...attachments.keys()]) if (matches(key)) attachments.delete(key)
  try {
    for (const stored of Object.keys(localStorage)) {
      if (stored.startsWith(PREFIX) && matches(stored.slice(PREFIX.length))) localStorage.removeItem(stored)
    }
  } catch {
    // Nothing stored, nothing to forget.
  }
}

export function forgetGoalDrafts(workspaceId: string, goalId: string): void {
  const key = chatDraftKey.goal(workspaceId, goalId)
  const questions = chatDraftKey.goalQuestion(key, '')
  forget((candidate) => candidate === key || candidate.startsWith(questions))
}

/** A workspace is a manager: its own chat, its Classic chat and every goal chat under it. */
export function forgetWorkspaceDrafts(workspaceId: string): void {
  const own = new Set([chatDraftKey.workspace(workspaceId), chatDraftKey.manager(workspaceId)])
  const goals = chatDraftKey.goal(workspaceId, '')
  forget((candidate) => own.has(candidate) || candidate.startsWith(goals))
}
