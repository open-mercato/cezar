import type { ChatMessageLocation } from '@open-mercato/cezar-api-client'

import { goalPath, workspaceChatPath } from '../paths'

/** A checklist "Raised in the chat" click, including a repeat click on the hash already in the URL. */
export const SEEK_CHAT_MESSAGE = 'cez-seek-chat-message'

const RING = ['rounded-xl', 'ring-2', 'ring-primary/50', 'ring-offset-4', 'ring-offset-background']

export function chatMessageHash(messageId: string): string {
  return `#message-${encodeURIComponent(messageId)}`
}

/** The thread that owns `messageId`. While the lookup is still out, stay on this goal. */
export function chatMessageHref(
  workspaceId: string,
  thread: ChatMessageLocation['thread'] | undefined,
  messageId: string,
  fallbackGoalId: string,
): string {
  const hash = chatMessageHash(messageId)
  if (!thread || (thread.kind === 'goal' && thread.goalId === fallbackGoalId)) return `${goalPath(workspaceId, fallbackGoalId)}${hash}`
  if (thread.kind === 'workspace') return `${workspaceChatPath(workspaceId)}${hash}`
  return `${goalPath(workspaceId, thread.goalId)}${hash}`
}

export function seekChatMessage(messageId: string): void {
  window.dispatchEvent(new CustomEvent(SEEK_CHAT_MESSAGE, { detail: messageId }))
}

/** Brief ring on the row a checklist item was raised in. */
export function highlightChatMessage(node: HTMLElement): void {
  node.classList.add(...RING)
  window.setTimeout(() => node.classList.remove(...RING), 2200)
}
