import { MessageCircleQuestionIcon, PencilLineIcon } from 'lucide-react'
import { useCallback, useState } from 'react'

/**
 * A chat's unsent reply, kept per chat in this browser, and the questions it holds back (user,
 * 3 Dec): while the reply box has text, an incoming question never takes its place; it waits
 * behind a quiet hint until the box is empty (sent or cleared), or the hint opens it early.
 */
const PREFIX = 'cez-chat-draft:'

export const chatDraftKey = {
  goal: (workspaceId: string, goalId: string) => `goal:${workspaceId}:${goalId}`,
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

/** The draft for one chat: restored on mount and on a chat switch, written on every edit, empty once sent. */
export function useChatDraft(key: string): [string, (text: string) => void] {
  const [state, setState] = useState(() => ({ key, text: readChatDraft(key) }))
  // Adjusted during render, so one frame never shows the previous chat's words in this one.
  const current = state.key === key ? state : { key, text: readChatDraft(key) }
  if (current !== state) setState(current)
  const setText = useCallback((text: string) => {
    writeChatDraft(key, text)
    setState({ key, text })
  }, [key])
  return [current.text, setText]
}

/**
 * Whether the open question waits behind the draft. `peekId` is the question the hint opened early:
 * it shows despite the draft, and once it closes the draft comes back in its place.
 */
export function useHeldQuestions(draft: string, questionId: string | undefined) {
  const [peekId, setPeekId] = useState<string | undefined>(undefined)
  const held = questionId !== undefined && draft.trim() !== '' && peekId !== questionId
  const peeking = questionId !== undefined && peekId === questionId && draft.trim() !== ''
  return {
    held,
    peeking,
    open: () => setPeekId(questionId),
    back: () => setPeekId(undefined),
  }
}

const HINT = 'inline-flex items-center gap-1.5 self-start rounded px-1 text-meta text-soft-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11'

/** "1 question waiting" under the reply box: no modal and no focus taken; a click opens it early. */
export function HeldQuestionsHint({ count, onOpen }: { count: number; onOpen: () => void }) {
  if (count === 0) return null
  return (
    <button type="button" data-slot="held-questions" className={HINT} onClick={onOpen}>
      <MessageCircleQuestionIcon aria-hidden="true" className="size-3.5 shrink-0" />
      {count === 1 ? '1 question waiting' : `${count} questions waiting`}
    </button>
  )
}

/** Under a question opened early: the way back to the words you were writing. */
export function BackToDraft({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" data-slot="back-to-draft" className={HINT} onClick={onBack}>
      <PencilLineIcon aria-hidden="true" className="size-3.5 shrink-0" />
      Back to your draft
    </button>
  )
}
