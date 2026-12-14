import type { Skill } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { queryKeys } from '@/api/queries'
import { chatDraftKey, writeChatDraft } from '@/lib/chat-drafts'
import { MANAGER_COMMANDS } from '@/lib/managers'
import { QuoteChips } from '@/routes/task-thread/diff-comment-chips'

import { defineScenarios } from '../../../design/types'
import { Composer, type ComposerProps } from './composer'
import type { PendingAttachment } from './composer-attachments'
import { BackToDraft, HeldQuestionsHint, useChatComposer } from './held-draft'

// Synthetic fixtures only: a made-up widget repository and its skills.
const SHORT_DRAFT = 'Looks good. Can you also add a test for the empty-input case?'
const LONG_DRAFT = [
  'Two follow-ups before this merges:',
  '',
  '1. The tokenizer still accepts a trailing comma in widget lists; reject it with the same error the parser uses.',
  '2. Rename `tmpBuf` to `tokenBuffer` everywhere in src/widgets/parser.ts.',
  '',
  'Then rerun the parser tests and paste the summary here. If anything else fails, stop and tell me before fixing it, because the fixtures under test/widgets are shared with the docs build.',
  '',
  'Thanks!',
].join('\n')

const SKILLS: Skill[] = [
  { name: 'review-widget', description: 'Review a widget change against the style guide', body: '', path: '.ai/skills/review-widget.md', source: 'ai' },
  { name: 'release-notes', description: 'Draft release notes from merged pull requests', body: '', path: '.ai/skills/release-notes.md', source: 'ai' },
  { name: 'qa-browser', description: 'Headless browser QA of the changed screens', body: '', path: '~/.agents/skills/qa-browser.md', source: 'global' },
  { name: 'refactor-plan', description: 'Plan a refactor before touching code', body: '', path: '~/.agents/skills/refactor-plan.md', source: 'global' },
]
const FILES = ['src/widgets/parser.ts', 'src/widgets/tokenizer.ts', 'test/widgets/parser.test.ts', 'docs/widgets.md']

const swatch = (hue: number) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 60%)"/><stop offset="1" stop-color="hsl(${hue + 40} 70% 35%)"/></linearGradient></defs><rect width="96" height="96" fill="url(#g)"/><rect x="14" y="18" width="68" height="10" rx="3" fill="white" opacity=".7"/><rect x="14" y="36" width="48" height="8" rx="3" fill="white" opacity=".5"/><rect x="14" y="52" width="58" height="8" rx="3" fill="white" opacity=".5"/></svg>`)}`
const ATTACHMENTS: PendingAttachment[] = [
  { name: 'screenshot.png', isImage: true, mediaType: 'image/png', data: 'iVBORw0KGgo=', preview: swatch(200) },
  { name: 'pasted image', isImage: true, mediaType: 'image/png', data: 'iVBORw0KGgo=', preview: swatch(320) },
  { name: 'widget-spec.md', originalName: 'widget-spec.md', isImage: false, mediaType: 'text/markdown', data: 'IyBXaWRnZXQ=' },
  { name: 'parser-failure-log-from-the-nightly-run.txt', isImage: false, mediaType: 'text/plain', data: 'ZmFpbA==' },
]

const utf8Base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)))
const SPEC_MD = ['# Widget parser', '', 'Nested groups must not overflow the stack.', '', '- Reject an unclosed group with a clear error', '- Keep the error message shared with the tokenizer', '', '```ts', "parse('(a, (b, c))')", '```'].join('\n')
const LONG_LOG = Array.from({ length: 600 }, (_, i) => `[nightly] step ${String(i + 1).padStart(3, '0')}: widget parser suite passed in ${(i % 9) + 1}ms`).join('\n')
const PREVIEWABLE: PendingAttachment[] = [
  { name: 'screenshot.png', isImage: true, mediaType: 'image/png', data: 'iVBORw0KGgo=', preview: swatch(200) },
  { name: 'widget-spec.md', originalName: 'widget-spec.md', isImage: false, mediaType: 'text/plain', data: utf8Base64(SPEC_MD) },
  { name: 'nightly-run.log', originalName: 'nightly-run.log', isImage: false, mediaType: 'text/plain', data: utf8Base64(LONG_LOG) },
]

// Opens one attachment's preview once mounted, so the dialog shows without a click.
function OpenPreviewOnMount({ name, children }: { name: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const raf = requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>(`[aria-label="Preview ${name}"]`)?.click())
    return () => cancelAnimationFrame(raf)
  }, [name])
  return <div ref={ref}>{children}</div>
}

const never = () => new Promise<never>(() => {})
const delivered = () => new Promise<void>((resolve) => setTimeout(resolve, 600))

type Act = 'none' | 'slash' | 'mention' | 'send' | 'queue' | 'fail'

/** The real Composer with a draft and one scripted action after mount (open a menu, send, queue). */
function Harness({ text: initialText = '', images: initialImages = [], act = 'none', ...props }: Partial<ComposerProps> & { text?: string; images?: PendingAttachment[]; act?: Act }) {
  // A menu opens on typing: start one character short and type the last one after mount.
  const menu = act === 'slash' || act === 'mention'
  const [text, setText] = useState(menu ? initialText.slice(0, -1) : initialText)
  const [images, setImages] = useState(initialImages)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (menu) {
      const field = root.current?.querySelector('textarea')
      if (!field) return
      field.focus()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, initialText)
      field.dispatchEvent(new Event('input', { bubbles: true }))
      return
    }
    if (act === 'none') return
    const send = () => root.current?.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.click()
    const timer = setTimeout(() => {
      send()
      // A follow-up typed while the first message is still on its way: Send queues it.
      if (act === 'queue') {
        setText('And bump the widget version once the tests pass.')
        setTimeout(send, 50)
      }
    }, 50)
    return () => clearTimeout(timer)
  }, [act, initialText, menu])
  const onSubmit = props.onSubmit
    ?? (act === 'send' || act === 'queue' ? never
      : act === 'fail' ? () => Promise.reject(new Error('Could not reach the agent — your message is back in the box.'))
      : delivered)
  return (
    // A menu opens above the box: leave it room inside the cell.
    <div ref={root} className={menu ? 'max-w-3xl px-4 pt-72 pb-4' : 'max-w-3xl p-4'}>
      <Composer
        {...props}
        value={text}
        onValueChange={setText}
        images={images}
        onImagesChange={setImages}
        onSubmit={onSubmit}
        sendShortcut={props.sendShortcut ?? '↵'}
        getMentionCandidates={props.getMentionCandidates ?? (() => FILES)}
      />
    </div>
  )
}

/** A chat's reply box as the goal and workspace chats bind it: the real `useChatComposer` store,
 *  so a draft written to storage comes back on mount, and a question waits behind it. */
function HeldDraftHarness({ chatKey, questions = 0, peeking = false }: { chatKey: string; questions?: number; peeking?: boolean }) {
  const chat = useChatComposer(chatKey, questions > 0 ? 'question-1' : undefined)
  return (
    <div className="flex max-w-3xl flex-col gap-1 p-4">
      <Composer dictation={false} {...chat.composer} onSubmit={chat.track(() => delivered())} placeholder="Write about the widget release" sendShortcut="↵" />
      {peeking ? <BackToDraft onBack={() => {}} /> : chat.hold.held ? <HeldQuestionsHint count={questions} onOpen={chat.hold.open} /> : null}
    </div>
  )
}

const seedSkills = (queryClient: QueryClient) => {
  queryClient.setQueryData(queryKeys.skills, SKILLS)
  queryClient.setQueryData(queryKeys.uiState, {})
}
const restoredKey = (id: string) => chatDraftKey.workspace(`design-${id}`)
const restore = (id: string, text: string) => () => writeChatDraft(restoredKey(id), text)
const quotes = [
  { kind: 'quote' as const, id: 'q1', excerpt: 'The parser now rejects trailing commas in widget lists.', body: 'Does this also cover nested lists?' },
  { kind: 'quote' as const, id: 'q2', excerpt: 'I left the tokenizer untouched.', body: '' },
]
const managerProps = {
  dictation: false,
  slashCommands: MANAGER_COMMANDS,
  placeholder: 'Message Release desk, or / for commands',
  ariaLabel: 'Message Release desk',
} satisfies Partial<ComposerProps>

export default defineScenarios({
  component: 'Composer',
  tags: ['editor', 'input', 'chat', 'menu'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api: () => undefined,
  scenarios: [
    { id: 'reply-draft', label: 'Short reply typed', group: 'Ready', seed: seedSkills, render: () => <Harness text={SHORT_DRAFT} /> },
    { id: 'blank', label: 'Nothing typed yet', group: 'Ready', seed: seedSkills, render: () => <Harness /> },
    { id: 'long-draft', label: 'Long multi-line draft', group: 'Ready', seed: seedSkills, render: () => <Harness text={LONG_DRAFT} /> },

    { id: 'attachments', label: 'Images and files attached', group: 'Attachments', seed: seedSkills, render: () => <Harness text="Here is what the widget looks like now." images={ATTACHMENTS} /> },
    { id: 'attachments-only', label: 'Attachments, no text', group: 'Attachments', seed: seedSkills, render: () => <Harness images={ATTACHMENTS.slice(0, 2)} /> },
    { id: 'preview-image', label: 'Image preview open', group: 'Attachments', seed: seedSkills, wrap: (children) => <OpenPreviewOnMount name="screenshot.png">{children}</OpenPreviewOnMount>, render: () => <Harness images={PREVIEWABLE} /> },
    { id: 'preview-text', label: 'Text file preview open', group: 'Attachments', seed: seedSkills, wrap: (children) => <OpenPreviewOnMount name="widget-spec.md">{children}</OpenPreviewOnMount>, render: () => <Harness images={PREVIEWABLE} /> },
    { id: 'preview-long-text', label: 'Long log preview, cut at 20 KB', group: 'Attachments', seed: seedSkills, wrap: (children) => <OpenPreviewOnMount name="nightly-run.log">{children}</OpenPreviewOnMount>, render: () => <Harness images={PREVIEWABLE} /> },

    { id: 'slash-skills', label: '/ skills menu', group: 'Autocomplete', seed: seedSkills, render: () => <Harness text="/" act="slash" /> },
    { id: 'slash-filtered', label: '/ skills, filtered', group: 'Autocomplete', seed: seedSkills, render: () => <Harness text="/re" act="slash" /> },
    { id: 'mention-files', label: '@ file mentions', group: 'Autocomplete', seed: seedSkills, render: () => <Harness text="Look at @" act="mention" /> },
    { id: 'slash-no-match', label: '/ with no match', group: 'Autocomplete', seed: seedSkills, render: () => <Harness text="/zzz" act="slash" /> },

    { id: 'agent-working', label: 'Agent working, box blank (Stop)', group: 'Agent running', seed: seedSkills, render: () => <Harness stop={{ label: 'Stop the run', onStop: () => {} }} placeholder="Message the agent — / for skills, @ for files…" /> },
    { id: 'agent-working-draft', label: 'Agent working, reply typed (Stop + Send)', group: 'Agent running', seed: seedSkills, render: () => <Harness text={SHORT_DRAFT} stop={{ label: 'Stop the run', onStop: () => {} }} /> },
    { id: 'stopping', label: 'Stop pressed', group: 'Agent running', seed: seedSkills, render: () => <Harness stop={{ label: 'Stop the run', onStop: () => {}, pending: true }} /> },

    { id: 'sending', label: 'Sending…', group: 'Sending', seed: seedSkills, render: () => <Harness text={SHORT_DRAFT} act="send" /> },
    { id: 'queued', label: 'Follow-up queued behind a send', group: 'Sending', seed: seedSkills, render: () => <Harness text={SHORT_DRAFT} act="queue" /> },

    { id: 'session-closed', label: 'Session closed', group: 'Disabled', seed: seedSkills, render: () => <Harness disabled disabledReason="Session closed — no session to resume." /> },
    { id: 'provider-missing', label: 'No agent provider', group: 'Disabled', seed: seedSkills, render: () => <Harness disabled disabledReason="Connect an agent provider before starting a task." sendLabel="Start" sendAriaLabel="Start task" /> },
    { id: 'submit-blocked', label: 'Draft kept, send blocked', group: 'Disabled', seed: seedSkills, render: () => <Harness text={SHORT_DRAFT} submitDisabled /> },

    { id: 'restored-draft', label: 'Draft restored from an earlier visit', group: 'Held draft', seed: restore('restored', LONG_DRAFT), render: () => <HeldDraftHarness chatKey={restoredKey('restored')} /> },
    { id: 'question-held', label: 'A question waits behind the draft', group: 'Held draft', seed: restore('held', SHORT_DRAFT), render: () => <HeldDraftHarness chatKey={restoredKey('held')} questions={1} /> },
    { id: 'questions-held', label: 'Two questions waiting', group: 'Held draft', seed: restore('held-2', SHORT_DRAFT), render: () => <HeldDraftHarness chatKey={restoredKey('held-2')} questions={2} /> },
    { id: 'back-to-draft', label: 'Question opened early: back to the draft', group: 'Held draft', seed: restore('peek', SHORT_DRAFT), render: () => <HeldDraftHarness chatKey={restoredKey('peek')} peeking /> },

    // The manager chat renders this Composer inline (manager-chat.tsx) with these props.
    { id: 'manager-commands', label: 'Manager: / commands', group: 'Manager chat', render: () => <Harness {...managerProps} text="/" act="slash" /> },
    { id: 'manager-quotes', label: 'Manager: quoted passages', group: 'Manager chat', render: () => <Harness {...managerProps} draftItems={<QuoteChips comments={quotes} onRemove={() => {}} />} allowEmptySubmit /> },
    { id: 'manager-inactive', label: 'Manager: inactive, reactivate on send', group: 'Manager chat', render: () => <Harness {...managerProps} text="Check the nightly build again." placeholder="Release desk is inactive — write anyway; sending reactivates it" sendLabel="Reactivate and send" sendAriaLabel="Reactivate and send" /> },
    { id: 'manager-working', label: 'Manager: turn running (Stop)', group: 'Manager chat', render: () => <Harness {...managerProps} stop={{ label: 'Stop', onStop: () => {} }} /> },
    { id: 'send-failed', label: 'Send failed, draft restored', group: 'Errors', seed: seedSkills, render: () => <Harness text={SHORT_DRAFT} act="fail" /> },
  ],
})
