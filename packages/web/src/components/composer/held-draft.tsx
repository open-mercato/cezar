import { MessageCircleQuestionIcon, PencilLineIcon } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import type { AttachmentEntry } from '@open-mercato/cezar-api-client'

import {
  carryChatDraft,
  chatDraftKey,
  hasChatDraft,
  hydrateChatAttachments,
  readChatAttachments,
  readChatDraft,
  readChatDraftBorrow,
  subscribeChatDraft,
  subscribeChatDraftBorrow,
  writeChatDraftBorrow,
  type ChatDraftBorrow,
  writeChatAttachments,
  writeChatDraft,
} from '@/lib/chat-drafts'

import type { PendingAttachment } from './composer-attachments'

/**
 * A chat's unsent reply and the questions it holds back (user, 3 Dec): while the reply box has text
 * or attachments, or its message is still on the way, an incoming question never takes its place; it
 * waits behind a quiet hint until the box is empty (sent or cleared), or the hint opens it early.
 */
export { carryChatDraft, chatDraftKey, hasChatDraft, readChatDraft, writeChatDraft }

const EMPTY_ATTACHMENTS: PendingAttachment[] = []

/** The draft for one chat: restored on mount and on a chat switch, written on every edit, empty once sent. */
export function useChatDraft(key: string | undefined): [string, (text: string) => void] {
  const [state, setState] = useState(() => ({ key, text: key === undefined ? '' : readChatDraft(key) }))
  // Adjusted during render, so one frame never shows the previous chat's words in this one.
  const current = state.key === key ? state : { key, text: key === undefined ? '' : readChatDraft(key) }
  if (current !== state) setState(current)
  useEffect(() => {
    if (key === undefined) return
    const sync = () => {
      const stored = readChatDraft(key)
      setState((prev) => (prev.key === key && prev.text === stored ? prev : { key, text: stored }))
    }
    sync()
    return subscribeChatDraft(key, sync)
  }, [key])
  const setText = useCallback((text: string) => {
    if (key !== undefined) writeChatDraft(key, text)
    setState({ key, text })
  }, [key])
  return [current.text, setText]
}

/** The same for the chat's attachments, persisted in IndexedDB and synced in memory for the tab. */
export function useChatAttachments(key: string | undefined): [PendingAttachment[], (images: PendingAttachment[]) => void] {
  const [state, setState] = useState(() => ({ key, images: key === undefined ? EMPTY_ATTACHMENTS : readChatAttachments(key) }))
  const current = state.key === key ? state : { key, images: key === undefined ? EMPTY_ATTACHMENTS : readChatAttachments(key) }
  if (current !== state) setState(current)
  useEffect(() => {
    if (key === undefined) return
    const sync = () => {
      const stored = readChatAttachments(key)
      setState((prev) => (prev.key === key && prev.images === stored ? prev : { key, images: stored }))
    }
    sync()
    void hydrateChatAttachments(key)
    return subscribeChatDraft(key, sync)
  }, [key])
  const setImages = useCallback((images: PendingAttachment[]) => {
    if (key !== undefined) writeChatAttachments(key, images)
    setState({ key, images })
  }, [key])
  return [current.images, setImages]
}

/** The card a chat's draft is lent to, persisted with the drafts so a reload or a chat switch keeps it. */
export function useChatDraftBorrow(key: string): [ChatDraftBorrow | undefined, (borrow: ChatDraftBorrow | undefined) => void] {
  const [state, setState] = useState(() => ({ key, borrow: readChatDraftBorrow(key) }))
  const current = state.key === key ? state : { key, borrow: readChatDraftBorrow(key) }
  if (current !== state) setState(current)
  useEffect(() => {
    const sync = () => {
      const stored = readChatDraftBorrow(key)
      setState((prev) => (prev.key === key && prev.borrow?.cardKey === stored?.cardKey && prev.borrow?.cardId === stored?.cardId
        ? prev
        : { key, borrow: stored }))
    }
    sync()
    return subscribeChatDraftBorrow(key, sync)
  }, [key])
  const set = useCallback((borrow: ChatDraftBorrow | undefined) => writeChatDraftBorrow(key, borrow), [key])
  return [current.borrow, set]
}

/** Reactive check for whether a draft target currently holds unsent text or attachments. */
export function useHasChatDraft(key: string | undefined): boolean {
  const [present, setPresent] = useState(() => (key === undefined ? false : hasChatDraft(key)))
  useEffect(() => {
    if (key === undefined) {
      setPresent(false)
      return
    }
    const sync = () => setPresent(hasChatDraft(key))
    sync()
    return subscribeChatDraft(key, sync)
  }, [key])
  return key === undefined ? false : present
}

/** How long an emptied box keeps holding: a select-all and delete mid-edit must not swap the question in. */
export const HOLD_RELEASE_MS = 1500

/** How long a send still in flight holds questions back at most. */
export const SEND_HOLD_MAX_MS = 30_000

/** What the reply box holds: its text, how many attachments, and whether its message is still sending. */
export interface DraftPresence { text: string; attachments?: number; sending?: boolean }

/**
 * Whether the open question waits behind the draft. `peekId` is the question the hint opened early:
 * it shows despite the draft, and once it closes the draft comes back in its place. A box emptied by
 * hand lets go only after `HOLD_RELEASE_MS`; one emptied by a send holds until the send settles.
 */
export function useHeldQuestions(draft: string | DraftPresence, questionId: string | undefined) {
  const presence = typeof draft === 'string' ? { text: draft } : draft
  const typed = presence.text.trim() !== '' || (presence.attachments ?? 0) > 0
  const sending = presence.sending === true
  const [peekId, setPeekId] = useState<string | undefined>(undefined)
  const [seen, setSeen] = useState({ typed, sending, lingerUntil: 0 })
  let current = seen
  if (seen.typed !== typed || seen.sending !== sending) {
    // Emptied by hand (not by a send that just settled): keep holding a moment.
    const byHand = seen.typed && !typed && !sending && !seen.sending
    current = { typed, sending, lingerUntil: byHand ? Date.now() + HOLD_RELEASE_MS : typed || sending ? 0 : seen.lingerUntil }
    setSeen(current)
  }
  const [, wake] = useState(0)
  const lingerUntil = current.lingerUntil
  useEffect(() => {
    const left = lingerUntil - Date.now()
    if (left <= 0) return
    const timer = setTimeout(() => wake((tick) => tick + 1), left)
    return () => clearTimeout(timer)
  }, [lingerUntil])
  const present = typed || sending || lingerUntil > Date.now()
  const peeked = questionId !== undefined && peekId === questionId
  const held = questionId !== undefined && present && !peeked
  const peeking = peeked && (typed || sending)
  return {
    held,
    peeking,
    peeked,
    open: () => setPeekId(questionId),
    back: () => setPeekId(undefined),
  }
}

/**
 * Everything a chat's reply box keeps per chat: its text and attachments, whether its message is
 * still sending, and the questions held behind them. Spread `composer` onto the Composer and key it on
 * `key`: a send that fails after a chat switch then restores into the chat it came from.
 */
export function useChatComposer(key: string, questionId: string | undefined) {
  const [text, setText] = useChatDraft(key)
  const [images, setImages] = useChatAttachments(key)
  // Each chat's send in flight, by a token: an earlier send settling late never clears a newer one.
  const [sendingKeys, setSendingKeys] = useState<ReadonlyMap<string, symbol>>(() => new Map())
  const hold = useHeldQuestions({ text, attachments: images.length, sending: sendingKeys.has(key) }, questionId)
  const track = useCallback(<Rest extends unknown[]>(send: (text: string, attachments: AttachmentEntry[], ...rest: Rest) => Promise<unknown>) =>
    (body: string, attachments: AttachmentEntry[], ...rest: Rest) => {
      const token = Symbol(key)
      setSendingKeys((prev) => new Map(prev).set(key, token))
      const settle = () => setSendingKeys((prev) => {
        if (prev.get(key) !== token) return prev
        const next = new Map(prev)
        next.delete(key)
        return next
      })
      // A send that never settles stops holding questions after a while, not at reload (review of #2616).
      const timer = setTimeout(settle, SEND_HOLD_MAX_MS)
      return send(body, attachments, ...rest).finally(() => {
        clearTimeout(timer)
        settle()
      })
    }, [key])
  return {
    key,
    hold,
    track,
    composer: { draftKey: key, value: text, onValueChange: setText, images, onImagesChange: setImages },
  }
}

/** What a chat's Composer is bound to: its text and attachments, per chat. */
export type ChatComposerBinding = ReturnType<typeof useChatComposer>['composer']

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
