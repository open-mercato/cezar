import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { Skill } from '@open-mercato/cezar-api-client'
import { onDangerToast, resetToasts, Toaster } from '@/components/ui/toaster'

import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  type AttachmentsChangeReason,
  type PendingAttachment,
} from './composer-attachments'
import { resetStaging } from './attachment-staging'
import { Composer, type ComposerProps } from './composer'
import { decodeTextPreview, TEXT_PREVIEW_LIMIT } from './attachment-preview'

beforeAll(() => {
  // cmdk scrolls the selected item into view; jsdom has no scrollIntoView.
  Element.prototype.scrollIntoView = vi.fn()
})

beforeEach(() => {
  // cmdk sizes its list with a ResizeObserver; jsdom has none and never resizes anything.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  resetToasts()
  resetStaging()
  vi.unstubAllGlobals()
})

const SKILLS: Skill[] = [
  { name: 'global-deploy', description: 'Deploy from anywhere', body: '', path: '/g/global-deploy.md', source: 'global' },
  { name: 'om-fix', description: 'Fix an issue', body: '', path: '/p/om-fix.md', source: 'ai' },
  { name: 'om-review', body: '', path: '/p/om-review.md', source: 'cezar' },
]

/** The composer fetches `/api/v1/skills` (only once `/` has been typed) and `/api/v1/ui-state`
 *  (#519: the autocomplete's usage order + bump). `uiState: null` answers the GET with a 404
 *  (the "ui-state unavailable" case); PUT bodies are recorded in `uiStatePuts`. */
function stubSkillsFetch(uiState: Record<string, unknown> | null = {}, skills = SKILLS) {
  const uiStatePuts: unknown[] = []
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/v1/ui-state')) {
      if ((init?.method ?? 'GET') === 'PUT') uiStatePuts.push(JSON.parse(String(init?.body)))
      const status = uiState === null ? 404 : 200
      const body = uiState === null ? JSON.stringify({ error: 'nope' }) : JSON.stringify(uiState)
      return Promise.resolve(
        new Response(body, { status, headers: { 'content-type': 'application/json' } }),
      )
    }
    const body = url.includes('/api/v1/skills') ? JSON.stringify(skills) : '[]'
    return Promise.resolve(
      new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
    )
  })
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, uiStatePuts }
}

function renderComposer(
  props: Partial<ComposerProps> = {},
  uiState: Record<string, unknown> | null = {},
  skills = SKILLS,
) {
  const { fetchMock, uiStatePuts } = stubSkillsFetch(uiState, skills)
  const onSubmit = vi.fn(() => Promise.resolve({}))
  render(
    <QueryClientProvider client={createQueryClient()}>
      <Composer onSubmit={onSubmit} {...props} />
      <Toaster />
    </QueryClientProvider>,
  )
  return {
    onSubmit,
    fetchMock,
    uiStatePuts,
    textarea: screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement,
  }
}

const type = (textarea: HTMLTextAreaElement, value: string) =>
  fireEvent.change(textarea, { target: { value } })

const pngFile = (name = 'shot.png', bytes: number[] = [1, 2, 3]) =>
  new File([new Uint8Array(bytes)], name, { type: 'image/png' })

const textFile = (name: string, type: string, body = 'hello') =>
  new File([body], name, { type })

const paste = (textarea: HTMLTextAreaElement, files: File[]) =>
  fireEvent.paste(textarea, {
    clipboardData: {
      // `kind` is what a real DataTransferItem carries and what the composer filters on (#950):
      // a pasted `.md` is a file item whose type is not `image/*`.
      items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    },
  })

describe('submit shortcuts', () => {
  it('starts as a compact one-row phone input and restores the desktop minimum at md', () => {
    const { textarea } = renderComposer()
    const classes = textarea.className.split(/\s+/)

    expect(textarea.rows).toBe(1)
    expect(classes).toContain('min-h-11')
    expect(classes).toContain('md:min-h-[54px]')
    expect(classes).toContain('text-base')
    expect(classes).toContain('md:text-sm')
  })

  it('oneRow keeps a compact phone input on one row with an icon-only Send, at 16px', () => {
    const { textarea } = renderComposer({ compact: true, oneRow: true })
    type(textarea, 'draft')
    const send = screen.getByLabelText('Send')
    const row = document.querySelector('[data-slot="composer-compact-row"]')!.className.split(/\s+/)
    const field = textarea.className.split(/\s+/)

    expect(row).toContain('flex-nowrap')
    expect(field).toEqual(expect.arrayContaining(['max-md:flex-1', 'max-md:order-none', 'text-base']))
    expect(field).not.toContain('max-md:text-ui')
    expect(send.className.split(/\s+/)).toContain('max-md:w-10')
    expect(send.textContent).toBe('')
  })

  it('a compact composer without oneRow still wraps and labels its phone Send', () => {
    const { textarea } = renderComposer({ compact: true })
    type(textarea, 'draft')
    expect(document.querySelector('[data-slot="composer-compact-row"]')!.className.split(/\s+/)).not.toContain('flex-nowrap')
    expect(screen.getByLabelText('Send').textContent).toBe('Send')
  })

  it('autosizing while typing keeps the surrounding scroller where it was', () => {
    const { textarea } = renderComposer()
    const scroller = textarea.parentElement!
    let top = 500
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v } })
    // The browser's clamp: measuring the collapsed `auto` box shrinks the scroller's content.
    Object.defineProperty(textarea, 'scrollHeight', {
      configurable: true,
      get: () => {
        if (textarea.style.height === 'auto') top = 0
        return 120
      },
    })
    type(textarea, 'line one\nline two')
    expect(textarea.style.height).toBe('120px')
    expect(top).toBe(500)
  })

  it('Enter sends the trimmed text and clears optimistically', async () => {
    const { onSubmit, textarea } = renderComposer()
    type(textarea, '  hello agent  ')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('hello agent', [])
    expect(textarea.value).toBe('')
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
  })

  it('Shift+Enter does NOT send — it is the newline', () => {
    const { onSubmit, textarea } = renderComposer()
    type(textarea, 'line one')
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(textarea.value).toBe('line one')
  })

  it('⌘↵ and Ctrl+↵ both send (the cross-platform chord)', async () => {
    const { onSubmit, textarea } = renderComposer()
    type(textarea, 'one')
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    // One send at a time — wait the first out before the second chord.
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    type(textarea, 'two')
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })
    expect(onSubmit).toHaveBeenNthCalledWith(1, 'one', [])
    expect(onSubmit).toHaveBeenNthCalledWith(2, 'two', [])
  })

  it('empty text sends nothing, and the send button is disabled', () => {
    const { onSubmit, textarea } = renderComposer()
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSubmit).not.toHaveBeenCalled()
    expect((screen.getByLabelText('Send') as HTMLButtonElement).disabled).toBe(true)
  })

  it('the send button sends too', () => {
    const { onSubmit, textarea } = renderComposer()
    type(textarea, 'via button')
    fireEvent.click(screen.getByLabelText('Send'))
    expect(onSubmit).toHaveBeenCalledWith('via button', [])
  })

  it('IME composition: the Enter that commits a candidate never sends', () => {
    const { onSubmit, textarea } = renderComposer()
    type(textarea, 'にほん')
    expect(fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true })).toBe(true)
    // Safari reports the committing Enter with isComposing already false, but keyCode 229.
    expect(fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 })).toBe(true)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('desktop: the soft keyboard (a touch laptop) shows Send, and the field says Enter sends', () => {
    const { textarea } = renderComposer()
    expect(textarea.getAttribute('enterkeyhint')).toBe('send')
    expect(textarea.getAttribute('aria-keyshortcuts')).toContain('Enter')
    expect(document.getElementById(textarea.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Enter sends. Shift+Enter adds a new line.',
    )
  })
})

describe('on a phone Enter is a newline, and only Send sends', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      media: query,
      matches: query === '(pointer: coarse) and (hover: none)',
      addEventListener() {},
      removeEventListener() {},
    }))
  })

  it.each([false, true])('Enter and Shift+Enter leave the newline to the browser (compact: %s)', (compact) => {
    const { onSubmit, textarea } = renderComposer({ compact })
    type(textarea, 'line one')
    // Not prevented: the textarea inserts the newline itself.
    expect(fireEvent.keyDown(textarea, { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })).toBe(true)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(textarea.value).toBe('line one')
  })

  it('the Send button still sends, and a hardware keyboard sends with ⌘↵', async () => {
    const { onSubmit, textarea } = renderComposer({ compact: true })
    type(textarea, 'tapped')
    fireEvent.click(screen.getByLabelText('Send'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('tapped', []))
    type(textarea, 'chord')
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })
    expect(onSubmit).toHaveBeenLastCalledWith('chord', [])
  })

  it('the soft keyboard shows a return key and the field says how to send', async () => {
    const { textarea } = renderComposer({ sendShortcut: '↵' })
    expect(textarea.getAttribute('enterkeyhint')).toBe('enter')
    expect(textarea.getAttribute('aria-keyshortcuts')).toBe('Meta+Enter Control+Enter')
    expect(document.getElementById(textarea.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Return adds a new line. Use the Send button to send.',
    )
    type(textarea, 'hi')
    fireEvent.focus(screen.getByLabelText('Send'))
    // The tooltip names the chord, not the Enter that no longer sends.
    expect((await screen.findAllByText(/^(⌘↵|Ctrl\+↵)$/)).length).toBeGreaterThan(0)
  })
})

describe('focus never falls to the page', () => {
  it('a keyboard press on Send hands focus back to the field', () => {
    const { textarea } = renderComposer({ compact: true })
    type(textarea, 'by keyboard')
    const send = screen.getByLabelText('Send')
    send.focus()
    fireEvent.click(send)
    expect(document.activeElement).toBe(textarea)
  })

  it('Stop hands focus back to the field', () => {
    const onStop = vi.fn()
    const { textarea } = renderComposer({ stop: { label: 'Stop', onStop } })
    const stop = screen.getByLabelText('Stop')
    stop.focus()
    fireEvent.click(stop)
    expect(onStop).toHaveBeenCalled()
    expect(document.activeElement).toBe(textarea)
  })

  it('removing a focused thumbnail focuses the next one, then the field', async () => {
    const { textarea } = renderComposer()
    fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('a.png'), pngFile('b.png')] } })
    await screen.findByLabelText('Remove b.png')
    const first = screen.getByLabelText('Remove a.png')
    first.focus()
    fireEvent.click(first)
    expect(document.activeElement).toBe(screen.getByLabelText('Remove b.png'))
    fireEvent.click(screen.getByLabelText('Remove b.png'))
    expect(document.activeElement).toBe(textarea)
  })

  it('clicking a thumbnail opens its preview and keeps the attachment', async () => {
    const { textarea } = renderComposer()
    fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('a.png')] } })
    fireEvent.click(await screen.findByLabelText('Preview a.png'))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.querySelector('img[alt="a.png"]')).toBeTruthy()
    expect(screen.getByLabelText('Remove a.png')).toBeTruthy()
  })

  it('ignores a file dropped onto an open preview', async () => {
    const { textarea } = renderComposer()
    fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('a.png')] } })
    fireEvent.click(await screen.findByLabelText('Preview a.png'))
    const dialog = await screen.findByRole('dialog')
    const root = document.querySelector<HTMLElement>('[data-slot="composer"]')!
    fireEvent.dragEnter(dialog, { dataTransfer: { files: [pngFile('b.png')], types: ['Files'] } })
    expect(root.dataset.dragging).toBeUndefined()
    fireEvent.drop(dialog, { dataTransfer: { files: [pngFile('b.png')] } })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByLabelText('Remove b.png')).toBeNull()
    expect(screen.getAllByLabelText(/^Remove /)).toHaveLength(1)
  })

  it('closing the preview returns focus to the field, so Esc-and-keep-typing works', async () => {
    const { textarea } = renderComposer()
    fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('a.png')] } })
    textarea.focus()
    fireEvent.click(await screen.findByLabelText('Preview a.png'))
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(textarea)
  })

  it('on a touch screen, closing the preview returns focus to the thumbnail, not the keyboard-raising field', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      media: query,
      matches: query === '(pointer: coarse) and (hover: none)',
      addEventListener() {},
      removeEventListener() {},
    }))
    const { textarea } = renderComposer()
    fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('a.png')] } })
    fireEvent.click(await screen.findByLabelText('Preview a.png'))
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(screen.getByLabelText('Preview a.png'))
  })

  it('releases the previewed attachment once the close animation has run', async () => {
    const { textarea } = renderComposer()
    paste(textarea, [textFile('notes.md', 'text/markdown', '# synthetic release check')])
    fireEvent.click(await screen.findByLabelText('Preview notes.md'))
    expect((await screen.findByRole('dialog')).textContent).toContain('# synthetic release check')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[data-slot="attachment-preview"]')).toBeNull())
    expect(document.body.textContent).not.toContain('# synthetic release check')
    // The attachment itself stays staged: closing the preview is not removing it.
    expect(screen.getByLabelText('Remove notes.md')).toBeTruthy()
  })

  it('says a binary file has no preview', async () => {
    const { textarea } = renderComposer()
    paste(textarea, [textFile('report.pdf', 'application/pdf', '%PDF')])
    fireEvent.click(await screen.findByLabelText('Preview report.pdf'))
    expect((await screen.findByRole('dialog')).textContent).toContain('No preview for this file type')
  })

  it('cuts a long text preview at 20 KB and says so', async () => {
    const { textarea } = renderComposer()
    paste(textarea, [textFile('build.log', 'text/plain', 'x'.repeat(TEXT_PREVIEW_LIMIT + 500))])
    fireEvent.click(await screen.findByLabelText('Preview build.log'))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.querySelector('pre')!.textContent).toHaveLength(TEXT_PREVIEW_LIMIT)
    expect(dialog.querySelector('[data-slot="attachment-preview-truncated"]')).toBeTruthy()
  })

  it('previews a text attachment\'s contents', async () => {
    const { textarea } = renderComposer()
    paste(textarea, [textFile('notes.md', 'text/markdown', '# synthetic heading')])
    fireEvent.click(await screen.findByLabelText('Preview notes.md'))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('# synthetic heading')
    expect(dialog.querySelector('[data-slot="attachment-preview-truncated"]')).toBeNull()
    expect(screen.getByLabelText('Remove notes.md')).toBeTruthy()
  })

  it('removing a thumbnail while typing keeps focus in the field', async () => {
    const { textarea } = renderComposer()
    fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('a.png'), pngFile('b.png')] } })
    await screen.findByLabelText('Remove b.png')
    textarea.focus()
    const thumb = screen.getByLabelText('Remove a.png')
    // The press keeps focus in the field (#2030), so the click lands with the textarea focused.
    expect(fireEvent.mouseDown(thumb)).toBe(false)
    fireEvent.click(thumb)
    expect(screen.queryByLabelText('Remove a.png')).toBeNull()
    expect(document.activeElement).toBe(textarea)
  })
})

describe('pressing a composer button keeps focus in the field (first-tap Send on phones)', () => {
  it.each([false, true])('Send keeps focus, sends and clears — the keyboard stays up (compact: %s)', async (compact) => {
    const { onSubmit, textarea } = renderComposer({ compact })
    textarea.focus()
    type(textarea, 'from the phone')
    const send = screen.getByLabelText('Send')
    // fireEvent returns false when the default (moving focus to the button) was prevented.
    expect(fireEvent.mouseDown(send)).toBe(false)
    fireEvent.click(send)
    expect(onSubmit).toHaveBeenCalledWith('from the phone', [])
    expect(textarea.value).toBe('')
    expect(document.activeElement).toBe(textarea)
    await waitFor(() => expect((screen.getByLabelText('Send') as HTMLButtonElement).disabled).toBe(true))
    expect(document.activeElement).toBe(textarea)
  })

  it('the attach button keeps focus too, from the press on its icon', () => {
    const { textarea } = renderComposer({ attachments: true, compact: true })
    textarea.focus()
    const icon = screen.getByLabelText('Attach files').querySelector('svg')!
    expect(fireEvent.mouseDown(icon)).toBe(false)
    expect(document.activeElement).toBe(textarea)
  })

  it('leaves the press alone when the field is not focused, and in the field itself', () => {
    const { textarea } = renderComposer()
    type(textarea, 'x')
    expect(fireEvent.mouseDown(screen.getByLabelText('Send'))).toBe(true)
    textarea.focus()
    // Placing the caret and selecting text are the field's own mousedown.
    expect(fireEvent.mouseDown(textarea)).toBe(true)
  })
})

describe('failure restores the draft (nothing the user typed is ever lost)', () => {
  it('rejection → danger toast with the server words + the text back in the box', async () => {
    const onSubmit = vi.fn(() => Promise.reject(new Error('session closed — the agent is no longer listening')))
    const { textarea } = renderComposer({ onSubmit })
    type(textarea, 'my careful reply')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(textarea.value).toBe('') // optimistic
    await waitFor(() => expect(textarea.value).toBe('my careful reply'))
    expect(screen.getByText('session closed — the agent is no longer listening')).toBeTruthy()
  })

  it('text typed while the failed send was in flight is kept below the restored draft', async () => {
    let reject!: (reason: Error) => void
    const onSubmit = vi.fn(() => new Promise((_, rej) => (reject = rej)))
    const { textarea } = renderComposer({ onSubmit })
    type(textarea, 'first message')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    type(textarea, 'meanwhile')
    reject(new Error('boom'))
    await waitFor(() => expect(textarea.value).toBe('first message\nmeanwhile'))
  })
})

describe('a send pressed while the previous one is in flight queues — never silently ignored', () => {
  function deferredSubmit() {
    const settle: Array<{ resolve: () => void; reject: (e: Error) => void }> = []
    const onSubmit = vi.fn(
      () => new Promise<void>((resolve, reject) => settle.push({ resolve, reject })),
    )
    return { onSubmit, settle }
  }

  it('Enter while busy keeps the draft, marks Send busy and queued, then sends it once the first lands', async () => {
    const { onSubmit, settle } = deferredSubmit()
    const { textarea } = renderComposer({ onSubmit })
    type(textarea, 'first')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    type(textarea, 'second')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    const send = screen.getByLabelText('Send') as HTMLButtonElement
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(textarea.value).toBe('second')
    expect(send.disabled).toBe(false)
    expect(send.getAttribute('aria-busy')).toBe('true')
    expect(send.dataset.queued).toBe('true')
    expect(screen.getByRole('status').textContent).toMatch(/Queued/)

    settle[0]!.resolve()
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2))
    expect(onSubmit).toHaveBeenLastCalledWith('second', [])
    expect(textarea.value).toBe('')
    settle[1]!.resolve()
    await waitFor(() => expect(send.getAttribute('aria-busy')).toBeNull())
    expect(onSubmit).toHaveBeenCalledTimes(2)
  })

  it('a tap on Send while busy queues the same way', async () => {
    const { onSubmit, settle } = deferredSubmit()
    const { textarea } = renderComposer({ onSubmit })
    type(textarea, 'first')
    fireEvent.click(screen.getByLabelText('Send'))
    type(textarea, 'second')
    fireEvent.click(screen.getByLabelText('Send'))
    settle[0]!.resolve()
    await waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith('second', []))
  })

  it('a failed first send cancels the queue and restores both, in order, for the user to re-send', async () => {
    const { onSubmit, settle } = deferredSubmit()
    const { textarea } = renderComposer({ onSubmit })
    type(textarea, 'first')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    type(textarea, 'second')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    settle[0]!.reject(new Error('boom'))
    await waitFor(() => expect(textarea.value).toBe('first\nsecond'))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('Send').dataset.queued).toBeUndefined()
  })
})

describe('attachments — attach, paste, thumbnails, caps (legacy parity)', () => {
  it('attachments off: a dropped file is swallowed, not opened by the browser', () => {
    const { textarea } = renderComposer({ attachments: false })
    expect(fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('shot.png')] } })).toBe(false)
    expect(screen.queryByLabelText('Remove shot.png')).toBeNull()
  })

  it('dragging files over the composer highlights it until they leave or land', () => {
    const { textarea } = renderComposer()
    const root = document.querySelector<HTMLElement>('[data-slot="composer"]')!
    fireEvent.dragEnter(textarea, { dataTransfer: { types: ['Files'] } })
    expect(root.dataset.dragging).toBe('true')
    fireEvent.dragLeave(textarea)
    expect(root.dataset.dragging).toBeUndefined()
    fireEvent.dragEnter(textarea, { dataTransfer: { types: ['Files'] } })
    fireEvent.drop(textarea, { dataTransfer: { files: [] } })
    expect(root.dataset.dragging).toBeUndefined()
    // Dragged text is not an attachment.
    fireEvent.dragEnter(textarea, { dataTransfer: { types: ['text/plain'] } })
    expect(root.dataset.dragging).toBeUndefined()
  })

  it('pasted screenshots become removable thumbnails and ride the submit', async () => {
    const { onSubmit, textarea } = renderComposer()
    paste(textarea, [pngFile('shot.png', [9, 9])])
    const thumb = await screen.findByLabelText('Remove pasted image')
    expect(thumb).toBeTruthy()

    type(textarea, 'see screenshot')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    // Clipboard images can carry a browser-generated filename; it must not reach the library.
    // The default fetch stub cannot stage, so the bytes ride inline — the fallback path.
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith('see screenshot', [
        { mediaType: 'image/png', data: btoa(String.fromCharCode(9, 9)) },
      ]),
    )
    // Sent images leave the tray with the optimistic clear.
    await waitFor(() => expect(screen.queryByLabelText('Remove pasted image')).toBeNull())
  })

  it('a single paste adds exactly ONE thumbnail under StrictMode (#double-paste regression)', async () => {
    // StrictMode double-invokes state updaters in dev; the earlier addFiles ran its async encode
    // inside the setImages updater, so one paste appended the image twice. Render under
    // StrictMode to lock the fix in.
    const onSubmit = vi.fn(() => Promise.resolve({}))
    stubSkillsFetch()
    render(
      <React.StrictMode>
        <QueryClientProvider client={createQueryClient()}>
          <Composer onSubmit={onSubmit} />
          <Toaster />
        </QueryClientProvider>
      </React.StrictMode>,
    )
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    paste(textarea, [pngFile('once.png')])
    await screen.findByLabelText('Remove pasted image')
    expect(screen.getAllByLabelText(/^Remove /)).toHaveLength(1)
  })

  it('an image alone (no text) is sendable — the server accepts either', async () => {
    const { onSubmit, textarea } = renderComposer()
    paste(textarea, [pngFile()])
    await screen.findByLabelText('Remove pasted image')
    fireEvent.click(screen.getByLabelText('Send'))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith('', [expect.objectContaining({ mediaType: 'image/png' })]),
    )
  })

  /** Telemetry 7054e5f2: an attachment is uploaded when attached, and the message names it. */
  it('stages an attachment when it is attached and sends a reference', async () => {
    const { onSubmit, textarea, fetchMock } = renderComposer()
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      Promise.resolve(
        new Response(
          String(input).includes('/api/v1/workspace/uploads')
            ? JSON.stringify({ uploadId: 'a'.repeat(24), mediaType: 'image/png', bytes: 1 })
            : '{}',
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    )
    fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('shot.png')] } })
    await screen.findByLabelText('Remove shot.png')
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/v1/workspace/uploads'))).toBe(true),
    )
    fireEvent.click(screen.getByLabelText('Send'))
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith('', [{ uploadId: 'a'.repeat(24), name: 'shot.png' }]),
    )
  })

  it('clicking a thumbnail removes exactly that image', async () => {
    const { textarea } = renderComposer()
    fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('a.png'), pngFile('b.png')] } })
    await screen.findByLabelText('Remove b.png')
    fireEvent.click(screen.getByLabelText('Remove a.png'))
    expect(screen.queryByLabelText('Remove a.png')).toBeNull()
    expect(screen.getByLabelText('Remove b.png')).toBeTruthy()
  })

  it('an image past the count cap is refused with a toast naming it', async () => {
    const { textarea } = renderComposer()
    const names = Array.from({ length: MAX_ATTACHMENTS }, (_, i) => `${i}.png`)
    fireEvent.drop(textarea, { dataTransfer: { files: names.map((n) => pngFile(n)) } })
    await screen.findByLabelText(`Remove ${names.at(-1)}`)
    paste(textarea, [pngFile('extra.png')])
    expect(await screen.findByText(`“extra.png” skipped — max ${MAX_ATTACHMENTS} attachments per message`)).toBeTruthy()
    expect(screen.queryByLabelText('Remove extra.png')).toBeNull()
  })

  /** #950 — the same road, for a file that has nothing to preview. */
  it('a pasted markdown file becomes a named chip and rides the submit', async () => {
    const { onSubmit, textarea } = renderComposer()
    paste(textarea, [textFile('brief.md', 'text/markdown', '# hi')])
    await screen.findByLabelText('Remove brief.md')
    const chip = screen.getByLabelText('Preview brief.md')
    // A chip, not a thumbnail: there is nothing to look at.
    expect(chip.querySelector('img')).toBeNull()
    expect(chip.textContent).toContain('brief.md')

    type(textarea, 'read this')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    // The filename rides along since #929 — it is what the attachment library files the copy
    // under, and the only handle the agent gets on a file it never sees the bytes of.
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith('read this', [
        { mediaType: 'text/markdown', data: btoa('# hi'), name: 'brief.md' },
      ]),
    )
  })

  it('a dropped PDF and a ZIP are both taken (telemetry 48850f4a)', async () => {
    const { textarea } = renderComposer()
    paste(textarea, [
      textFile('report.pdf', 'application/pdf', '%PDF'),
      textFile('payload.zip', 'application/zip', 'PK'),
    ])
    await screen.findByLabelText('Remove report.pdf')
    expect(await screen.findByLabelText('Remove payload.zip')).toBeTruthy()
    expect(screen.queryByText(/not a supported attachment/)).toBeNull()
  })

  // telemetry 159014d3: a dropped folder's `arrayBuffer()` rejects with NotFoundError, which went
  // unhandled — the attachment vanished silently and an unhandledrejection was reported.
  it('a file that cannot be read is refused with a toast, not an unhandled rejection', async () => {
    const { textarea } = renderComposer()
    const folder = pngFile('Screenshots')
    Object.defineProperty(folder, 'arrayBuffer', {
      value: () => Promise.reject(new DOMException('The object can not be found here.', 'NotFoundError')),
    })
    const reported: string[] = []
    const off = onDangerToast((message) => reported.push(message))
    paste(textarea, [folder])
    expect(await screen.findByText('“Screenshots” could not be read — a folder, or a file that no longer exists')).toBeTruthy()
    expect(reported).toEqual([])
    off()
  })

  it('an oversized image is refused with the 5 MB toast', async () => {
    const { textarea } = renderComposer()
    const big = pngFile('huge.png')
    Object.defineProperty(big, 'size', { value: MAX_ATTACHMENT_BYTES + 1 })
    // A limit the user can act on, not a failure: never an error report (telemetry eab86832).
    const reported: string[] = []
    const off = onDangerToast((message) => reported.push(message))
    paste(textarea, [big])
    expect(await screen.findByText('“huge.png” is too large (max 5 MB)')).toBeTruthy()
    expect(screen.queryByLabelText('Remove huge.png')).toBeNull()
    expect(reported).toEqual([])
    off()
  })
})

describe('the controlled-images seam (#939)', () => {
  /**
   * The one change in the draft-persistence diff that can break a surface nobody edited: `/new`
   * keeps its images UNCONTROLLED (multi-MB base64 has no business in localStorage), so the new
   * seam must behave exactly like the text one — pass both or neither.
   */
  it('stays uncontrolled when no images props are given — the /new case, pinned', async () => {
    const { onSubmit, textarea } = renderComposer()
    fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('local.png', [7])] } })
    await screen.findByLabelText('Remove local.png')

    fireEvent.click(screen.getByLabelText('Send'))
    // `pngFile` always names its file (#960), so the wire carries it — unrelated to what this
    // test is actually pinning (the uncontrolled `/new` seam).
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith('', [
        { mediaType: 'image/png', data: btoa(String.fromCharCode(7)), name: 'local.png' },
      ]),
    )
  })

  /** A host that really owns the array, the way the thread does — a spy that swallows the
   *  callback would leave the composer reading a prop that never moves. */
  function renderControlled(onSubmit: ComposerProps['onSubmit']) {
    const seen: PendingAttachment[][] = []
    const reasons: AttachmentsChangeReason[] = []
    function Host() {
      const [images, setImages] = React.useState<PendingAttachment[]>([HELD])
      return (
        <Composer
          onSubmit={onSubmit}
          images={images}
          onImagesChange={(next, reason) => {
            seen.push(next)
            reasons.push(reason)
            setImages(next)
          }}
        />
      )
    }
    stubSkillsFetch()
    render(
      <QueryClientProvider client={createQueryClient()}>
        <Host />
        <Toaster />
      </QueryClientProvider>,
    )
    return {
      seen,
      reasons,
      textarea: screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement,
    }
  }

  const HELD: PendingAttachment = {
    mediaType: 'image/png',
    data: 'AAA',
    name: 'restored.png',
    preview: 'data:image/png;base64,AAA',
    isImage: true,
    id: 'img1',
  }

  it('renders the host\'s images and routes every add and remove through the callback', async () => {
    const { seen, reasons, textarea } = renderControlled(vi.fn(() => Promise.resolve({})))

    // The host's array is what renders — a restored draft's thumbnail comes back with it.
    expect(screen.getByLabelText('Remove restored.png')).toBeTruthy()

    fireEvent.drop(textarea, { dataTransfer: { files: [pngFile('new.png')] } })
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(seen.at(-1)).toEqual([HELD, expect.objectContaining({ name: 'new.png' })])

    fireEvent.click(screen.getByLabelText('Remove restored.png'))
    expect(seen.at(-1)).toEqual([expect.objectContaining({ name: 'new.png' })])
    expect(reasons.every((reason) => reason === 'edit')).toBe(true)
  })

  it('carries the host\'s attachments into submit and clears them optimistically', async () => {
    const onSubmit = vi.fn(() => Promise.resolve({}))
    const { seen, reasons } = renderControlled(onSubmit)

    fireEvent.click(screen.getByLabelText('Send'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('', [{ mediaType: 'image/png', data: 'AAA' }]))
    expect(seen.at(-1)).toEqual([])
    // The clear is TAGGED, because the host cannot otherwise tell it from the user removing the
    // last thumbnail — and the two differ: a message in flight keeps its bytes until it lands.
    expect(reasons.at(-1)).toBe('submit')
  })

  it('restores the host\'s attachments when the send is rejected', async () => {
    let reject!: (error: Error) => void
    const onSubmit = vi.fn(() => new Promise((_resolve, r) => { reject = r }))
    const { seen } = renderControlled(onSubmit)

    fireEvent.click(screen.getByLabelText('Send'))
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    reject(new Error('session closed'))

    // Back through the same seam, exactly once and with its id intact — so the host's draft
    // still names bytes the server is holding.
    await waitFor(() => expect(seen.at(-1)).toEqual([HELD]))
  })
})

describe('/ skills autocomplete (#380)', () => {
  it('opens at a word boundary, fetches skills lazily, lists project skills first and bold', async () => {
    const { fetchMock, textarea } = renderComposer()
    // No `/` yet — no skills fetch.
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/v1/skills'))).toHaveLength(0)

    type(textarea, 'please /')
    const items = await screen.findAllByText(/om-fix|om-review|global-deploy/)
    expect(items.length).toBeGreaterThanOrEqual(3)
    const rendered = [...document.querySelectorAll('[data-slot="composer-menu-item"]')]
    expect(rendered.map((el) => el.getAttribute('data-emphasized'))).toEqual(['true', 'true', null])
    expect(rendered[0]!.textContent).toContain('om-fix')
    expect(rendered[2]!.textContent).toContain('global-deploy')
  })

  it('labels missing shared skills and still lets users complete the skill name in their draft', async () => {
    const missing: Skill = { name: 'om-auto-review-pr', body: '', path: '/p/om-auto-review-pr.md', source: 'ai', missingShared: true }
    const { onSubmit, textarea } = renderComposer({}, {}, [...SKILLS, missing])
    type(textarea, '/om-auto')

    await screen.findByRole('option', { name: /om-auto-review-pr\s*Shared skill missing/ })
    fireEvent.keyDown(textarea, { key: 'Enter' })

    expect(textarea.value).toBe('/om-auto-review-pr ')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('the menu is clamped to the popper available height (mobile keyboard, #mobile-kb)', async () => {
    const { textarea } = renderComposer()
    type(textarea, '/')
    await screen.findByText('om-fix')
    const menu = document.querySelector('[data-slot="composer-menu"]')!
    // The clamp keeps the list inside the room Radix measures within the visual viewport,
    // which the open keyboard shrinks.
    expect(menu.className).toContain('--radix-popover-content-available-height')
  })

  it('mid-word slashes (URLs) never open the menu', () => {
    const { textarea } = renderComposer()
    type(textarea, 'see https://example.com/x')
    expect(document.querySelector('[data-slot="composer-menu"]')).toBeNull()
  })

  it('typing narrows the list without reordering project-first', async () => {
    const { textarea } = renderComposer()
    type(textarea, '/deploy')
    await screen.findByText('global-deploy')
    const rendered = [...document.querySelectorAll('[data-slot="composer-menu-item"]')]
    expect(rendered).toHaveLength(1)
  })

  it('Enter inserts the selection at the caret and closes the menu', async () => {
    const { onSubmit, textarea } = renderComposer()
    type(textarea, 'run /omf')
    await screen.findByText('om-fix')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(textarea.value).toBe('run /om-fix ')
    expect(textarea.selectionStart).toBe('run /om-fix '.length)
    expect(document.querySelector('[data-slot="composer-menu"]')).toBeNull()
    // The Enter was a pick, not a send.
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('arrow keys move the selection; Enter takes the highlighted one', async () => {
    const { textarea } = renderComposer()
    type(textarea, '/om')
    await screen.findByText('om-fix')
    fireEvent.keyDown(textarea, { key: 'ArrowDown' })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(textarea.value).toBe('/om-review ')
  })

  it('scrolls the newly selected item into view on arrow navigation', async () => {
    const scrolled: (string | null)[] = []
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this.getAttribute('data-value'))
    }) as unknown as typeof Element.prototype.scrollIntoView
    const { textarea } = renderComposer()
    type(textarea, '/om')
    await screen.findByText('om-fix')
    scrolled.length = 0
    fireEvent.keyDown(textarea, { key: 'ArrowDown' })
    const selected = document.querySelector(
      '[data-slot="composer-menu"] [cmdk-item][data-selected="true"]',
    )
    expect(scrolled.at(-1)).toBe(selected?.getAttribute('data-value'))
  })

  it('clicking an item inserts it too', async () => {
    const { textarea } = renderComposer()
    type(textarea, '/om')
    const item = await screen.findByText('om-review')
    fireEvent.click(item.closest('[data-slot="composer-menu-item"]') as HTMLElement)
    expect(textarea.value).toBe('/om-review ')
  })

  it('Escape closes the menu and keeps the text; Enter then sends the raw text', async () => {
    const { onSubmit, textarea } = renderComposer()
    type(textarea, '/om')
    await screen.findByText('om-fix')
    fireEvent.keyDown(textarea, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[data-slot="composer-menu"]')).toBeNull())
    expect(textarea.value).toBe('/om')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('/om', [])
  })

  it('Escape with no menu open unfocuses the composer and keeps the draft', async () => {
    const { textarea } = renderComposer()
    textarea.focus()
    type(textarea, '/om')
    await screen.findByText('om-fix')
    // First Escape is the menu's…
    fireEvent.keyDown(textarea, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[data-slot="composer-menu"]')).toBeNull())
    expect(document.activeElement).toBe(textarea)
    // …the next gives the keyboard back to the page.
    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(document.activeElement).not.toBe(textarea)
    expect(textarea.value).toBe('/om')
  })

  it('Escape mid-IME composition only cancels the composition', () => {
    const { textarea } = renderComposer()
    textarea.focus()
    fireEvent.keyDown(textarea, { key: 'Escape', isComposing: true })
    expect(document.activeElement).toBe(textarea)
  })

  it('a completed token (trailing space) closes the menu', async () => {
    const { textarea } = renderComposer()
    type(textarea, '/om')
    await screen.findByText('om-fix')
    type(textarea, '/om-fix done')
    await waitFor(() => expect(document.querySelector('[data-slot="composer-menu"]')).toBeNull())
  })

  it('autocompleteSkills={false} keeps / as plain text', () => {
    const { textarea } = renderComposer({ autocompleteSkills: false })
    type(textarea, '/om')
    expect(document.querySelector('[data-slot="composer-menu"]')).toBeNull()
  })
})

describe('/ autocomplete usage order and pick bump (#519)', () => {
  const menuNames = () =>
    [...document.querySelectorAll('[data-slot="composer-menu-item"]')].map(
      (el) => el.querySelector('span')?.textContent,
    )

  it('orders the list most-used first, across localities', async () => {
    const { textarea } = renderComposer({}, { skillUsage: { 'global-deploy': 4, 'om-review': 1 } })
    type(textarea, '/')
    await screen.findByText('om-fix')
    // Once ui-state resolves, the used skills lead regardless of locality; unused project
    // skills follow, per the #519 tier order.
    await waitFor(() => expect(menuNames()).toEqual(['global-deploy', 'om-review', 'om-fix']))
  })

  it('picking a skill bumps its skillUsage count (the whole map, shallow-merge safe)', async () => {
    const { textarea, uiStatePuts } = renderComposer({}, { skillUsage: { 'global-deploy': 4 } })
    type(textarea, '/')
    await screen.findByText('om-fix')
    // The visible reorder proves the ui-state query resolved — the bump guard is now open.
    await waitFor(() => expect(menuNames()[0]).toBe('global-deploy'))
    type(textarea, '/omf')
    await waitFor(() => expect(menuNames()).toEqual(['om-fix']))
    fireEvent.keyDown(textarea, { key: 'Enter' })
    await waitFor(() => expect(uiStatePuts).toHaveLength(1))
    // The WHOLE updated map, never one entry — the PUT merge is shallow (#408).
    expect(uiStatePuts[0]).toEqual({ skillUsage: { 'global-deploy': 4, 'om-fix': 1 } })
  })

  it('ui-state unavailable → the pick still completes but never PUTs a wiped map', async () => {
    const { textarea, uiStatePuts } = renderComposer({}, null)
    type(textarea, 'run /omf')
    await screen.findByText('om-fix')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(textarea.value).toBe('run /om-fix ')
    expect(uiStatePuts).toHaveLength(0)
  })

  it('an @ mention pick never touches skillUsage', async () => {
    const { textarea, uiStatePuts } = renderComposer(
      { getMentionCandidates: () => ['src/app.ts'] },
      { skillUsage: {} },
    )
    type(textarea, 'see @app')
    await screen.findByText('src/app.ts')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(textarea.value).toBe('see @src/app.ts ')
    expect(uiStatePuts).toHaveLength(0)
  })
})

describe('@ file mentions — the provider seam (R5 upgrades the source, not the composer)', () => {
  it('lists and inserts the provider paths, fuzzy-filtered', async () => {
    const { textarea } = renderComposer({
      getMentionCandidates: () => ['src/server/server.ts', 'README.md'],
    })
    type(textarea, 'fix @readme')
    await screen.findByText('README.md')
    expect(screen.queryByText('src/server/server.ts')).toBeNull()
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(textarea.value).toBe('fix @README.md ')
  })

  it('a provider with nothing yet says so honestly instead of faking results', async () => {
    const { textarea } = renderComposer({ getMentionCandidates: () => [] })
    type(textarea, '@x')
    expect(
      await screen.findByText(/No files seen in this session yet/),
    ).toBeTruthy()
  })

  it('without a provider, @ stays plain text — no empty menu', () => {
    const { textarea } = renderComposer()
    type(textarea, '@x')
    expect(document.querySelector('[data-slot="composer-menu"]')).toBeNull()
  })
})

describe('quick replies (legacy Alt+A / Alt+C)', () => {
  it('Alt+A sends "Yes, approved." and Alt+C sends "Continue." without touching the draft', async () => {
    let finishFirstDelivery = () => {}
    const firstDelivery = new Promise<void>((resolve) => {
      finishFirstDelivery = resolve
    })
    const onSubmit = vi
      .fn()
      .mockImplementationOnce(() => firstDelivery)
      .mockResolvedValue(undefined)
    const { textarea } = renderComposer({ quickReplies: true, onSubmit })
    type(textarea, 'draft in progress')
    fireEvent.keyDown(window, { code: 'KeyA', altKey: true })
    expect(onSubmit).toHaveBeenCalledWith('Yes, approved.', [], { quickReply: true })
    expect(textarea.value).toBe('draft in progress')
    expect(screen.getByLabelText('Send').getAttribute('aria-busy')).toBe('true')

    // One send at a time: settle the first delivery, then wait for send to re-enable before
    // exercising the second shortcut. A resolved-by-default mock can make this wait pass before
    // React ever commits the busy state, racing the second keydown against a stale closure.
    finishFirstDelivery()
    await waitFor(() => expect(screen.getByLabelText('Send').getAttribute('aria-busy')).toBeNull())
    fireEvent.keyDown(window, { code: 'KeyC', altKey: true })
    expect(onSubmit).toHaveBeenCalledWith('Continue.', [], { quickReply: true })
  })

  /** ⌥ is a CHARACTER modifier on macOS: ⌥C types `ć` on a Polish layout (`ç` on a US one) and
   *  ⌥A types `ą`/`å` — each arriving with the very `event.code` this shortcut matches on. Typed
   *  into the composer, that fired "Continue." at the agent and `preventDefault` swallowed the
   *  letter. Someone with a caret in the textarea is writing, not reaching for an accelerator. */
  it('leaves an Alt-composed character alone while the caret is in an editable', () => {
    const { textarea, onSubmit } = renderComposer({ quickReplies: true })
    type(textarea, 'popraw to')
    const delivered = fireEvent.keyDown(textarea, { code: 'KeyC', key: 'ć', altKey: true })
    expect(onSubmit).not.toHaveBeenCalled()
    // Not prevented either — the browser still gets to insert the character.
    expect(delivered).toBe(true)
    fireEvent.keyDown(textarea, { code: 'KeyA', key: 'ą', altKey: true })
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('does nothing without the flag, with other modifiers, or while disabled', () => {
    const { onSubmit } = renderComposer({ quickReplies: true, disabled: true })
    fireEvent.keyDown(window, { code: 'KeyA', altKey: true })
    fireEvent.keyDown(window, { code: 'KeyA', altKey: true, ctrlKey: true })
    expect(onSubmit).not.toHaveBeenCalled()
    cleanup()

    const second = renderComposer() // no quickReplies flag
    fireEvent.keyDown(window, { code: 'KeyA', altKey: true })
    expect(second.onSubmit).not.toHaveBeenCalled()
  })
})

describe('disabled state', () => {
  it('disables everything and explains itself in the placeholder', () => {
    renderComposer({
      disabled: true,
      disabledReason: 'Session closed — no session to resume.',
    })
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(true)
    expect(textarea.placeholder).toBe('Session closed — no session to resume.')
    expect((screen.getByLabelText('Send') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByLabelText('Attach files') as HTMLButtonElement).disabled).toBe(true)
  })

  /** `allowEmptySubmit` is the thread's Continue: an empty draft is a meaningful action there
   *  (reopen the session on the engine's own "Continue."), so the send button stays live. */
  it('allowEmptySubmit lets an empty draft submit — and disabled still wins over it', () => {
    const { onSubmit } = renderComposer({ allowEmptySubmit: true })
    const send = screen.getByLabelText('Send') as HTMLButtonElement
    expect(send.disabled).toBe(false)
    fireEvent.click(send)
    expect(onSubmit).toHaveBeenCalledWith('', [])
    cleanup()

    renderComposer({ allowEmptySubmit: true, disabled: true })
    expect((screen.getByLabelText('Send') as HTMLButtonElement).disabled).toBe(true)
  })

  it('the mic is hidden entirely when the Web Speech API is absent — no fake button', () => {
    renderComposer()
    expect(screen.queryByText('Dictation')).toBeNull()
  })

  it.each([false, true])('a host can omit dictation and its language option (compact: %s)', (compact) => {
    const recognition = vi.fn()
    vi.stubGlobal('SpeechRecognition', recognition)
    renderComposer({ compact, dictation: false, options: { rows: [{ id: 'host', label: 'Host option', control: <button>Choose</button> }] } })
    expect(screen.queryByRole('button', { name: 'Start dictation' })).toBeNull()
    if (!compact) {
      fireEvent.click(screen.getByRole('button', { name: 'Options' }))
      expect(screen.getByText('Host option')).toBeTruthy()
      expect(screen.queryByRole('combobox', { name: 'Dictation language' })).toBeNull()
    }
    expect(recognition).not.toHaveBeenCalled()
  })
})

describe('host seams (R4: the /new hero)', () => {
  it('controlled value: the parent owns the text, and every edit flows through onValueChange', async () => {
    const changes: string[] = []
    stubSkillsFetch()
    const onSubmit = vi.fn(() => Promise.resolve({}))
    const { rerender } = render(
      <QueryClientProvider client={createQueryClient()}>
        <Composer onSubmit={onSubmit} value="from the draft" onValueChange={(t) => changes.push(t)} />
        <Toaster />
      </QueryClientProvider>,
    )
    const textarea = screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement
    expect(textarea.value).toBe('from the draft')

    type(textarea, 'edited')
    expect(changes).toEqual(['edited'])
    // Still parent-owned: without a rerender the visible value stays the prop's.
    rerender(
      <QueryClientProvider client={createQueryClient()}>
        <Composer onSubmit={onSubmit} value="edited" onValueChange={(t) => changes.push(t)} />
        <Toaster />
      </QueryClientProvider>,
    )
    // The optimistic clear on send reaches the parent too.
    fireEvent.keyDown(screen.getByLabelText('Reply to the agent'), { key: 'Enter' })
    expect(changes).toEqual(['edited', ''])
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('edited', []))
  })

  it('a rejected send restores the draft through onValueChange (controlled mode loses nothing)', async () => {
    const changes: string[] = []
    stubSkillsFetch()
    const onSubmit = vi.fn(() => Promise.reject(new Error('server said no')))
    // A REAL controlled parent: state wired both ways, like the /new draft store.
    function Host() {
      const [text, setText] = React.useState('precious words')
      return (
        <Composer
          onSubmit={onSubmit}
          value={text}
          onValueChange={(next) => {
            changes.push(next)
            setText(next)
          }}
        />
      )
    }
    render(
      <QueryClientProvider client={createQueryClient()}>
        <Host />
        <Toaster />
      </QueryClientProvider>,
    )
    fireEvent.keyDown(screen.getByLabelText('Reply to the agent'), { key: 'Enter' })
    // Optimistic clear, then the restore once the server rejected.
    await waitFor(() => expect(changes).toEqual(['', 'precious words']))
    expect((screen.getByLabelText('Reply to the agent') as HTMLTextAreaElement).value).toBe('precious words')
  })

  it('renders footerStart and footerEnd in the footer bar, and honors sendAriaLabel', () => {
    renderComposer({
      footerStart: <button type="button">a pill</button>,
      footerEnd: <kbd>⌘↵</kbd>,
      sendAriaLabel: 'Start task',
    })
    expect(document.querySelector('[data-slot="composer-footer-start"]')?.textContent).toBe('a pill')
    expect(document.querySelector('[data-slot="composer-footer-end"]')?.textContent).toBe('⌘↵')
    expect(screen.getByLabelText('Start task')).toBeTruthy()
    expect(screen.queryByLabelText('Send')).toBeNull()
  })

  it('keeps Options and Send in ONE control row, and drops the panel below the trigger', async () => {
    renderComposer({
      footerStart: <button type="button">a pill</button>,
      options: { eyebrow: 'Options · remembered for repo', rows: [{ id: 'mode', label: 'Mode', control: <button type="button">supervised</button> }] },
      sendAriaLabel: 'Start task',
    })
    // The row is the one flex container the pills, the trigger and Send all belong to: the pills
    // are its items one by one (no block wrapper to wrap as a unit), the trailing group holds
    // Options with Send pinned to its right (#composer-row-wrap).
    const row = document.querySelector('[data-slot="composer-controls"]') as HTMLElement
    const trigger = screen.getByRole('button', { name: 'Options' })
    const send = screen.getByLabelText('Start task')
    expect(row.contains(trigger)).toBe(true)
    expect(row.contains(send)).toBe(true)
    expect(document.querySelector('[data-slot="composer-footer-start"]')?.className).toBe('contents')
    const end = document.querySelector('[data-slot="composer-controls-end"]') as HTMLElement
    expect(end.contains(trigger)).toBe(true)
    expect(end.contains(send)).toBe(true)
    expect(trigger.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('a pill').compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.click(trigger)
    const panel = await screen.findByRole('dialog', { name: 'Options' })
    await waitFor(() => expect(panel.getAttribute('data-side')).toBe('bottom'))
    expect(panel.getAttribute('data-align')).toBe('start')
    expect(panel.querySelector('[data-slot="composer-options-eyebrow"]')?.textContent).toBe('Options · remembered for repo')
    // A labelled row: the label column first, the control beside it.
    const option = panel.querySelector('[data-option="mode"]') as HTMLElement
    expect(option.children[0]?.textContent).toBe('Mode')
    expect(option.children[1]?.textContent).toBe('supervised')
  })

  it('names the submit chord in the send button tooltip, not on the button', async () => {
    const { textarea } = renderComposer({ sendShortcut: '↵' })
    fireEvent.change(textarea, { target: { value: 'hi' } })
    const send = screen.getByLabelText('Send')
    expect(send.textContent).toBe('')
    fireEvent.focus(send)
    // The hint beside the button is decoration (`aria-hidden`); the tooltip carries the name.
    expect(document.querySelector('[data-slot="composer-send-hint"]')?.textContent).toBe('↵')
    const tooltip = (await screen.findAllByText('↵')).map((el) => el.closest('[data-slot="composer-send-shortcut"]')).find(Boolean)
    expect(tooltip?.textContent).toBe('Send↵')
  })

  it('autoFocus puts the caret in the textarea on mount (⌘N lands ready to type)', () => {
    const { textarea } = renderComposer({ autoFocus: true })
    expect(document.activeElement).toBe(textarea)
  })

  it('without autoFocus the composer never steals focus', () => {
    const { textarea } = renderComposer()
    expect(document.activeElement).not.toBe(textarea)
  })
})

describe('restOnPhone — an idle empty box rests on one line on a phone', () => {
  const root = () => document.querySelector('[data-slot="composer"]') as HTMLElement
  const footerStart = () => document.querySelector('[data-slot="composer-footer-start"]') as HTMLElement

  it('rests until the field is focused, and rests again once focus leaves an empty box', () => {
    const { textarea } = renderComposer({ restOnPhone: true, footerStart: <span>engine</span> })
    expect(root().hasAttribute('data-composer-resting')).toBe(true)
    expect(footerStart().className).toContain('max-md:hidden')

    fireEvent.focus(textarea)
    expect(root().hasAttribute('data-composer-resting')).toBe(false)
    expect(footerStart().className).not.toContain('max-md:hidden')

    fireEvent.blur(textarea, { relatedTarget: null })
    expect(root().hasAttribute('data-composer-resting')).toBe(true)
  })

  it('never rests over a draft, and stays off without the prop', () => {
    const { textarea } = renderComposer({ restOnPhone: true })
    fireEvent.focus(textarea)
    type(textarea, 'half a thought')
    fireEvent.blur(textarea, { relatedTarget: null })
    expect(root().hasAttribute('data-composer-resting')).toBe(false)
    cleanup()
    renderComposer()
    expect(root().hasAttribute('data-composer-resting')).toBe(false)
  })

  it('a tap on Send while resting does not reflow the box first', () => {
    renderComposer({ restOnPhone: true, allowEmptySubmit: true })
    fireEvent.focus(screen.getByRole('button', { name: 'Send' }))
    expect(root().hasAttribute('data-composer-resting')).toBe(true)
  })
})

describe('decodeTextPreview', () => {
  const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)))

  it('drops a multibyte character cut at the limit instead of mangling it', () => {
    // 'é' is two bytes; one byte short of the limit puts its second byte past the cut.
    const preview = decodeTextPreview({ mediaType: 'text/plain', data: b64('a'.repeat(TEXT_PREVIEW_LIMIT - 1) + 'é' + 'tail') })!
    expect(preview.truncated).toBe(true)
    expect(preview.text).toBe('a'.repeat(TEXT_PREVIEW_LIMIT - 1))
    expect(preview.text).not.toContain('\uFFFD')
  })

  it('keeps a short file whole', () => {
    expect(decodeTextPreview({ mediaType: 'text/plain', data: b64('héllo') })).toEqual({ text: 'héllo', truncated: false })
  })

  it('has no text preview for a binary type', () => {
    expect(decodeTextPreview({ mediaType: 'application/pdf', data: b64('%PDF') })).toBeNull()
  })
})
