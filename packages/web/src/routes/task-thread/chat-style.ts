import { createContext, useContext, type CSSProperties } from 'react'

/**
 * The new view's task page draws the task's thread in the goal and workspace chats' style
 * (spec 2026-12-11-chat-first-task-view § 2): their column, bubbles and type. Only `ChatFirstTask`
 * provides it; Classic never does, so its thread is unchanged.
 */
export const ThreadChatStyleContext = createContext(false)

export const useThreadChatStyle = (): boolean => useContext(ThreadChatStyleContext)

/** The goal and workspace chats' message column (`goal-page.tsx`, `workspace-chat.tsx`). */
export const CHAT_COLUMN = 'mx-auto flex w-full min-w-0 max-w-[860px] flex-1 flex-col gap-5 px-4 py-6 md:px-6'

/** Their user bubble (`manager-message.tsx`, `manager-user-bubble`). */
export const CHAT_USER_BUBBLE = 'min-w-0 max-w-[80%] self-end rounded-xl bg-muted px-4 py-2.5 text-sm wrap-anywhere md:max-w-[75%]'

/** Their assistant text: the body's own size, no separate reading measure (the column is the measure). */
export const CHAT_ASSISTANT = 'group min-w-0 text-sm'

/** The composer on that same column: the dock pads outside its measure, so take the column's `md:px-6` off. */
export const CHAT_DOCK_STYLE = { '--measure': 'calc(860px - 12 * var(--spacing))' } as CSSProperties
