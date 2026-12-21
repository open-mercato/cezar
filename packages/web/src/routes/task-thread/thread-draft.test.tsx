import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { setApiScope, type DraftEntry, type RunDraftsResponse } from '@open-mercato/cezar-api-client'
import {
  toAttachmentInput,
  type PendingAttachment,
} from '@/components/composer/composer-attachments'

import { chatDraftKey, readChatAttachments, readChatDraft, readChatDraftStamp, resetChatDraftMemory } from '@/lib/chat-drafts'
import { createFakeIndexedDb } from '@/lib/fake-indexed-db.fixtures'
import { DRAFT_WRITE_DEBOUNCE_MS, useDraft } from './thread-draft'

/**
 * `useDraft` (#939) — the four rules that decide whether a half-written message survives:
 * seed once and never fight the typist, write behind one debounce, flush on the way out, and
 * clear only when the message really went.
 */

const fetchMock = vi.fn<typeof fetch>()

interface Call {
  method: string
  url: string
  body: unknown
}

let calls: Call[]
/** What `GET /runs/:id/drafts` answers, per run. */
let stored: Record<string, RunDraftsResponse>
/** What the per-image blob GET answers, per image id; anything unnamed gets the PNG default. */
let storedBlobs: Record<string, { id: string; mediaType: string; name: string; bytes: number; data: string }>
/** When set, the draft GET waits on it — the "slow fetch, user typed first" case. */
let holdGet: Promise<void> | null
/** When set, every image upload waits on it — the "left before the upload finished" case. */
let holdUpload: Promise<void> | null
/** When set, every draft WRITE rejects — the silent-failure case the hook promises to survive. */
let failWrites: boolean

beforeEach(() => {
  calls = []
  stored = {}
  storedBlobs = {}
  holdGet = null
  holdUpload = null
  failWrites = false
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined
    calls.push({ method, url, body })
    const listing = /^\/api\/v1(?:\/p\/[^/]+)?\/runs\/([^/]+)\/drafts$/.exec(url)
    if (listing && method === 'GET') {
      if (holdGet !== null) await holdGet
      return json(stored[listing[1]!] ?? { surfaces: {} })
    }
    if (/\/drafts\/[^/]+\/images$/.test(url) && method === 'POST') {
      if (holdUpload !== null) await holdUpload
      return json({ id: 'img1', mediaType: 'image/png', name: 'shot.png', bytes: 12 })
    }
    const blob = /\/drafts\/[^/]+\/images\/([^/]+)$/.exec(url)
    if (blob && method === 'GET') {
      const id = blob[1]!
      return json(
        storedBlobs[id] ?? { id, mediaType: 'image/png', name: 'shot.png', bytes: 12, data: 'AAA' },
      )
    }
    // Every other route is a draft write; the real one echoes the entry it stored.
    if (failWrites) throw new Error('write refused')
    const written = (body ?? {}) as { text?: string; images?: string[] }
    return json({
      text: written.text ?? '',
      images: (written.images ?? []).map((id) => ({ id, mediaType: 'image/png', name: 'shot.png', bytes: 12 })),
      updatedAt: '2026-08-30T00:00:00.000Z',
    } satisfies DraftEntry)
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  setApiScope(null)
  localStorage.clear()
  resetChatDraftMemory()
  fetchMock.mockReset()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function wrapper() {
  const client = createQueryClient()
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

const entry = (text: string, images: DraftEntry['images'] = []): DraftEntry => ({
  text,
  images,
  updatedAt: '2026-08-30T00:00:00.000Z',
})

const writes = () => calls.filter((c) => c.method === 'PUT')

describe('useDraft', () => {
  it('seeds the input from the stored draft', async () => {
    stored.r1 = { surfaces: { composer: entry('half a sentence') } }
    const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })

    await waitFor(() => expect(result.current.text).toBe('half a sentence'))
    expect(result.current.hasDraft).toBe(true)
  })

  it('starts empty when the task has no draft', async () => {
    const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.text).toBe('')
    expect(writes()).toHaveLength(0)
  })

  it('survives a body that is not a draft listing — the input just stays empty', async () => {
    // Untrusted input: a proxy, an older server, a hand-edited file. Degrading is the rule; the
    // alternative here is a TypeError thrown inside a passive effect, which takes the thread down.
    stored.r1 = { surfaces: { composer: { nonsense: true } } } as unknown as RunDraftsResponse
    const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })

    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.text).toBe('')
    expect(result.current.images).toEqual([])
  })

  it('writes ONCE after the typing pause, not once per keystroke', async () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })

    for (const text of ['h', 'he', 'hel', 'hell', 'hello']) {
      act(() => result.current.setText(text))
      await act(() => vi.advanceTimersByTimeAsync(DRAFT_WRITE_DEBOUNCE_MS / 5))
    }
    expect(writes()).toHaveLength(0)

    await act(() => vi.advanceTimersByTimeAsync(DRAFT_WRITE_DEBOUNCE_MS))
    expect(writes()).toHaveLength(1)
    expect(writes()[0]).toMatchObject({
      url: '/api/v1/runs/r1/drafts/composer',
      body: { text: 'hello', images: [] },
    })
  })

  it('a late GET never overwrites what the user already typed', async () => {
    stored.r1 = { surfaces: { composer: entry('what the server remembered') } }
    let release!: () => void
    holdGet = new Promise<void>((resolve) => {
      release = resolve
    })
    const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })

    // The answer is still in flight; the user is already typing.
    act(() => result.current.setText('what the user is typing'))
    await act(async () => {
      release()
      await holdGet
    })

    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current.text).toBe('what the user is typing')
  })

  it('a GET still in flight when typing began never becomes the text a later remount restores', async () => {
    vi.useFakeTimers()
    stored.r1 = { surfaces: { composer: entry('what the server remembered') } }
    let release!: () => void
    holdGet = new Promise<void>((resolve) => {
      release = resolve
    })
    // One client across both mounts — the same cache the cockpit keeps while you visit another
    // task and come back.
    const client = createQueryClient()
    const shared = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )

    const first = renderHook(() => useDraft('r1', 'composer'), { wrapper: shared })
    act(() => first.result.current.setText('what the user typed'))
    // The stale answer lands AFTER the user started typing, and the write lands after that.
    await act(async () => {
      release()
      await holdGet
    })
    await act(() => vi.advanceTimersByTimeAsync(DRAFT_WRITE_DEBOUNCE_MS))
    first.unmount()

    holdGet = null
    const second = renderHook(() => useDraft('r1', 'composer'), { wrapper: shared })
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(second.result.current.text).toBe('what the user typed')
  })

  it('a GET that lands after a clear() does not re-seed the surface the user just resolved', async () => {
    // Cancelling a restored editor the moment it arrives: `clear()` resolves the surface, but the
    // initial GET is still in flight and React Query replaces the cache wholesale when it settles.
    // Without `clear()` claiming the seed, the seeding effect fires against that superseded
    // listing and puts the text back into an editor the user just dismissed.
    stored.r1 = { surfaces: { composer: entry('what the server remembered') } }
    // The clear's own empty PUT fails, which the hook is explicitly built to tolerate (a read-only
    // repo, a full disk) — so its response cannot be what corrects the cache. Only the seed claim
    // stands between the in-flight GET and the text coming back.
    failWrites = true
    let release!: () => void
    holdGet = new Promise<void>((resolve) => {
      release = resolve
    })
    const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })

    act(() => result.current.clear())
    await act(async () => {
      release()
      await holdGet
    })

    await waitFor(() => expect(result.current.ready).toBe(true))
    // The seeding effect runs after the render that made the answer available, so asserting
    // straight off `ready` would read the state one render too early and pass either way.
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.text).toBe('')
    expect(result.current.hasDraft).toBe(false)
  })

  it('flushes the pending write on unmount — a route change must not drop the last edit', async () => {
    vi.useFakeTimers()
    const { result, unmount } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })

    act(() => result.current.setText('typed, then left'))
    expect(writes()).toHaveLength(0)

    unmount()
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(writes()).toHaveLength(1)
    expect(writes()[0]?.body).toMatchObject({ text: 'typed, then left' })
  })

  it('flushes with keepalive when the tab is hidden mid-sentence', async () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
    act(() => result.current.setText('closing the laptop'))

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(writes()).toHaveLength(1)
    expect(fetchMock.mock.calls.at(-1)?.[1]).toMatchObject({ keepalive: true })
  })

  it('sends a long draft as an ordinary request — `keepalive` would reject it outright', async () => {
    // Fetch caps the TOTAL body of in-flight `keepalive` requests at 64 KiB and REJECTS past it,
    // so flagging a long draft `keepalive` makes the one draft most worth saving the one that is
    // guaranteed not to be. `DRAFT_TEXT_MAX` is 100 000 characters — this is reachable by typing.
    vi.useFakeTimers()
    const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
    act(() => result.current.setText('x'.repeat(70_000)))

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(writes()).toHaveLength(1)
    expect(fetchMock.mock.calls.at(-1)?.[1]).toMatchObject({ keepalive: false })
  })

  it('switching to another task shows THAT task\'s draft, never the previous one\'s', async () => {
    stored.r1 = { surfaces: { composer: entry('task one') } }
    stored.r2 = { surfaces: { composer: entry('task two') } }
    const { result, rerender } = renderHook(({ id }: { id: string }) => useDraft(id, 'composer'), {
      wrapper: wrapper(),
      initialProps: { id: 'r1' },
    })
    await waitFor(() => expect(result.current.text).toBe('task one'))

    rerender({ id: 'r2' })
    // Never the previous task's text, not even for one frame.
    expect(result.current.text).not.toBe('task one')
    await waitFor(() => expect(result.current.text).toBe('task two'))
  })

  it('carries a pending write across a task switch instead of dropping it', async () => {
    vi.useFakeTimers()
    const { result, rerender } = renderHook(({ id }: { id: string }) => useDraft(id, 'composer'), {
      wrapper: wrapper(),
      initialProps: { id: 'r1' },
    })
    act(() => result.current.setText('unfinished on task one'))

    rerender({ id: 'r2' })
    await act(() => vi.advanceTimersByTimeAsync(0))

    expect(writes()).toEqual([
      expect.objectContaining({
        url: '/api/v1/runs/r1/drafts/composer',
        body: { text: 'unfinished on task one', images: [] },
      }),
    ])
  })

  describe('submit', () => {
    it('clears the draft once the message has really landed', async () => {
      vi.useFakeTimers()
      const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      act(() => result.current.setText('a reply'))

      await act(async () => {
        await result.current.submit(async () => 'sent')
      })

      expect(result.current.text).toBe('')
      // The clear is an empty PUT — the server's own "emptied means deleted" rule.
      expect(writes().at(-1)?.body).toEqual({ text: '', images: [] })
    })

    it('holds the optimistic clear back: a failed send leaves the draft written', async () => {
      vi.useFakeTimers()
      const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      act(() => result.current.setText('a reply that will not land'))

      await act(async () => {
        // What the composer does: clear optimistically, then call the host's submit.
        result.current.setText('')
        await result.current
          .submit(async () => {
            throw new Error('session closed')
          })
          .catch(() => {})
        // …and restore, exactly as `restoreOnError` does.
        result.current.setText('a reply that will not land')
      })
      await act(() => vi.advanceTimersByTimeAsync(DRAFT_WRITE_DEBOUNCE_MS))

      expect(writes().at(-1)?.body).toMatchObject({ text: 'a reply that will not land' })
      expect(result.current.text).toBe('a reply that will not land')
    })
  })

  describe('attachments', () => {
    const pasted: PendingAttachment = {
      mediaType: 'image/png',
      data: 'AAA',
      name: 'shot.png',
      preview: 'data:image/png;base64,AAA',
      isImage: true,
    }

    it('uploads on attach and names the stored id in the next write', async () => {
      const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(result.current.ready).toBe(true))

      act(() => result.current.setImages([pasted]))

      await waitFor(() => expect(result.current.images[0]?.id).toBe('img1'))
      await waitFor(() => expect(writes().at(-1)?.body).toMatchObject({ images: ['img1'] }))
    })

    it('removing a thumbnail deletes its blob, but the clear before a send does not', async () => {
      const held: PendingAttachment = { ...pasted, id: 'img1' }
      const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(result.current.ready).toBe(true))
      act(() => result.current.setImages([held]))
      act(() => result.current.setText('with a screenshot'))

      // A thumbnail click, with text still in the box: the bytes are not coming back.
      act(() => result.current.setImages([]))
      await waitFor(() =>
        expect(
          calls.some(
            (c) => c.method === 'DELETE' && c.url === '/api/v1/runs/r1/drafts/composer/images/img1',
          ),
        ).toBe(true),
      )

      // The composer's optimistic clear says so ("submit") and must NOT delete, or a rejected
      // send would come back without its attachments.
      calls.length = 0
      act(() => result.current.setImages([held]))
      act(() => result.current.setText(''))
      act(() => result.current.setImages([], 'submit'))
      expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    })

    it('deletes the blob of the LAST thumbnail removed from an images-only draft', async () => {
      // The regression this pins: while the send-clear was inferred from "the array went empty and
      // the text is already empty", a draft that never had text lost the distinction — removing its
      // last thumbnail looked exactly like a send, so the blob was left to the server's orphan
      // sweep and its ten-minute grace window rather than deleted now.
      const held: PendingAttachment = { ...pasted, id: 'img1' }
      const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(result.current.ready).toBe(true))
      act(() => result.current.setImages([held]))

      act(() => result.current.setImages([]))

      await waitFor(() =>
        expect(
          calls.some(
            (c) => c.method === 'DELETE' && c.url === '/api/v1/runs/r1/drafts/composer/images/img1',
          ),
        ).toBe(true),
      )
    })

    it('rehydrates a stored attachment into a thumbnail on return', async () => {
      stored.r1 = {
        surfaces: {
          composer: entry('with a screenshot', [
            { id: 'img1', mediaType: 'image/png', name: 'shot.png', bytes: 12 },
          ]),
        },
      }
      const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })

      await waitFor(() => expect(result.current.images).toHaveLength(1))
      expect(result.current.images[0]).toMatchObject({
        id: 'img1',
        name: 'shot.png',
        preview: 'data:image/png;base64,AAA',
      })
    })

    /**
     * The draft store keeps one name per blob — the chip's label — while the composer keeps two:
     * the label, and `originalName`, the filename the upload actually carried, which is the only
     * one that goes on the wire and the only one the attachment library files a copy under (#929).
     * Restoring the label alone loses that distinction, and the loss is silent: the chip still
     * reads `alpha-brief.pdf` while the message ships no name at all.
     */
    it('a restored file attachment still sends the filename it arrived with', async () => {
      storedBlobs.doc1 = {
        id: 'doc1',
        mediaType: 'application/pdf',
        name: 'alpha-brief.pdf',
        bytes: 12,
        data: 'AAA',
      }
      stored.r1 = {
        surfaces: {
          composer: entry('about the brief', [
            { id: 'doc1', mediaType: 'application/pdf', name: 'alpha-brief.pdf', bytes: 12 },
          ]),
        },
      }
      const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })

      await waitFor(() => expect(result.current.images).toHaveLength(1))
      expect(toAttachmentInput(result.current.images[0]!)).toMatchObject({ name: 'alpha-brief.pdf' })
    })

    it('a restored paste does NOT send the generated chip label as a filename', async () => {
      // `pasted.md` is what the composer shows for an upload that carried no name of its own.
      // Sending it would file the library entry the library exists to replace.
      storedBlobs.doc1 = {
        id: 'doc1',
        mediaType: 'text/markdown',
        name: 'pasted.md',
        bytes: 12,
        data: 'AAA',
      }
      stored.r1 = {
        surfaces: {
          composer: entry('pasted some notes', [
            { id: 'doc1', mediaType: 'text/markdown', name: 'pasted.md', bytes: 12 },
          ]),
        },
      }
      const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })

      await waitFor(() => expect(result.current.images).toHaveLength(1))
      expect(result.current.images[0]).toMatchObject({ name: 'pasted.md' })
      expect(toAttachmentInput(result.current.images[0]!)).not.toHaveProperty('name')
    })
  })

  describe('when it is switched off', () => {
    it('reads nothing and writes nothing', async () => {
      const { result } = renderHook(() => useDraft('r1', 'composer', { enabled: false }), {
        wrapper: wrapper(),
      })
      act(() => result.current.setText('typed into an inert surface'))
      await waitFor(() => expect(result.current.ready).toBe(true))

      expect(calls).toHaveLength(0)
      expect(result.current.text).toBe('typed into an inert surface')
    })
  })

  describe('local persistence across task switch and reload', () => {
    it('restores text and attachments per task across switches and reload even when server writes fail', async () => {
      failWrites = true
      const shot: PendingAttachment = {
        mediaType: 'image/png',
        data: 'QUFB',
        name: 'trace.png',
        preview: 'data:image/png;base64,QUFB',
        isImage: true,
      }

      const first = renderHook(({ id }: { id: string }) => useDraft(id, 'composer'), {
        wrapper: wrapper(),
        initialProps: { id: 'r1' },
      })
      act(() => {
        first.result.current.setText('draft for task one')
        first.result.current.setImages([shot])
      })

      // Switch to another task and draft there too.
      first.rerender({ id: 'r2' })
      expect(first.result.current.text).toBe('')
      expect(first.result.current.images).toEqual([])
      act(() => first.result.current.setText('draft for task two'))

      // Switch back to task one: both text and attachment return immediately.
      first.rerender({ id: 'r1' })
      expect(first.result.current.text).toBe('draft for task one')
      expect(first.result.current.images).toEqual([shot])
      // Let the cached server copy (which never got the write) apply: the local draft must survive it.
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(first.result.current.text).toBe('draft for task one')
      expect(first.result.current.images.map((image) => image.name)).toEqual(['trace.png'])
      first.unmount()

      // Simulate a full page reload (fresh QueryClient + cleared in-memory draft cache).
      resetChatDraftMemory()
      const reloaded = renderHook(({ id }: { id: string }) => useDraft(id, 'composer'), {
        wrapper: wrapper(),
        initialProps: { id: 'r1' },
      })
      expect(reloaded.result.current.text).toBe('draft for task one')
      expect(reloaded.result.current.images.map((image) => image.name)).toEqual(['trace.png'])
      reloaded.rerender({ id: 'r2' })
      expect(reloaded.result.current.text).toBe('draft for task two')
      expect(reloaded.result.current.images).toEqual([])
    })

    it('restores a synced draft when switching back from a task with no draft', async () => {
      const view = renderHook(({ id }: { id: string }) => useDraft(id, 'composer'), {
        wrapper: wrapper(),
        initialProps: { id: 'r1' },
      })
      act(() => view.result.current.setText('typed on task one'))
      await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
      await waitFor(() => expect(Object.keys(localStorage).filter((k) => k.startsWith('cez-chat-draft:'))).toEqual([]))
      view.rerender({ id: 'r2' })
      await waitFor(() => expect(calls.some((c) => c.method === 'GET' && c.url.includes('/runs/r2/'))).toBe(true))
      view.rerender({ id: 'r1' })
      await waitFor(() => expect(view.result.current.text).toBe('typed on task one'))
    })

    it('drops the browser copy once the server holds the draft, so a later server draft wins after a reload', async () => {
      const first = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      act(() => first.result.current.setText('typed on this computer'))
      await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
      await waitFor(() => expect(Object.keys(localStorage).filter((k) => k.startsWith('cez-chat-draft:'))).toEqual([]))
      first.unmount()

      // Another device replaced the draft; this browser reloads with no unsynced edits of its own.
      stored.r1 = { surfaces: { composer: { text: 'edited on the phone', images: [], updatedAt: '2026-08-30T01:00:00.000Z' } } }
      resetChatDraftMemory()
      const reloaded = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(reloaded.result.current.text).toBe('edited on the phone'))
    })
  })

  describe('the browser copy is an offline fallback, not a rival to the server', () => {
    const localKey = chatDraftKey.task('default', 'r1', 'composer')
    const typeAndLeave = async (text: string) => {
      const first = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(first.result.current.ready).toBe(true))
      act(() => first.result.current.setText(text))
      first.unmount()
      await waitFor(() => expect(writes()).toHaveLength(1))
      // A reload: fresh query cache, fresh in-memory draft cache, the browser storage kept.
      resetChatDraftMemory()
    }

    it('server cleared, local stale: a copy the server already had gives way to the empty listing', async () => {
      await typeAndLeave('sent from another device later')
      // Once the server held it, the browser copy was dropped: nothing local can outrank the server.
      await waitFor(() => expect(readChatDraft(localKey)).toBe(''))
      stored.r1 = { surfaces: {} }

      const reloaded = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(reloaded.result.current.text).toBe(''))
      expect(readChatDraft(localKey)).toBe('')
      await new Promise((resolve) => setTimeout(resolve, DRAFT_WRITE_DEBOUNCE_MS + 50))
      // The stale words were never written back over the server.
      expect(writes().filter((c) => (c.body as { text?: string }).text === 'sent from another device later')).toHaveLength(1)
    })

    it('server newer than local: the other device’s draft wins over an unsent local edit', async () => {
      failWrites = true
      await typeAndLeave('older offline words')
      expect(readChatDraftStamp(localKey)?.synced).toBe(false)
      failWrites = false
      stored.r1 = {
        surfaces: { composer: { text: 'newer words', images: [], updatedAt: new Date(Date.now() + 60_000).toISOString() } },
      }

      const reloaded = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(reloaded.result.current.text).toBe('newer words'))
      expect(readChatDraft(localKey)).toBe('newer words')
      await new Promise((resolve) => setTimeout(resolve, DRAFT_WRITE_DEBOUNCE_MS + 50))
      expect(writes().filter((c) => (c.body as { text?: string }).text === 'older offline words')).toHaveLength(1)
    })

    it('an unsent local edit is kept and pushed while the server has not changed since it', async () => {
      stored.r1 = { surfaces: { composer: entry('what the server had before') } }
      failWrites = true
      await typeAndLeave('written offline')
      failWrites = false

      const reloaded = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(writes().at(-1)?.body).toMatchObject({ text: 'written offline' }))
      expect(reloaded.result.current.text).toBe('written offline')
      await waitFor(() => expect(readChatDraft(localKey)).toBe(''))
      expect(readChatDraftStamp(localKey)).toBeUndefined()
    })

    it('one clock: a server change wins even when its time reads older than the local edit', async () => {
      stored.r1 = { surfaces: { composer: entry('the base version') } }
      failWrites = true
      await typeAndLeave('stale offline words')
      expect(readChatDraftStamp(localKey)?.base).toBe('2026-08-30T00:00:00.000Z')
      failWrites = false
      // The phone edited it; the server's clock runs years behind this browser's.
      stored.r1 = { surfaces: { composer: { text: 'phone words', images: [], updatedAt: '2020-01-01T00:00:00.000Z' } } }

      const reloaded = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(reloaded.result.current.text).toBe('phone words'))
      await new Promise((resolve) => setTimeout(resolve, DRAFT_WRITE_DEBOUNCE_MS + 50))
      expect(writes().filter((c) => (c.body as { text?: string }).text === 'stale offline words')).toHaveLength(1)
    })

    it('keeps an attachment whose upload never finished when switching back to its task', async () => {
      let finishUpload!: () => void
      holdUpload = new Promise<void>((resolve) => {
        finishUpload = resolve
      })
      const shot: PendingAttachment = { mediaType: 'image/png', data: 'QUFB', name: 'trace.png', isImage: true }
      const view = renderHook(({ id }: { id: string }) => useDraft(id, 'composer'), {
        wrapper: wrapper(),
        initialProps: { id: 'r1' },
      })
      await waitFor(() => expect(view.result.current.ready).toBe(true))
      act(() => {
        view.result.current.setText('words with a screenshot')
        view.result.current.setImages([shot])
      })
      view.rerender({ id: 'r2' }) // leaves before the upload answers; the text still syncs
      await waitFor(() => expect(writes().some((c) => (c.body as { text?: string }).text === 'words with a screenshot')).toBe(true))
      finishUpload()

      view.rerender({ id: 'r1' })
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(view.result.current.text).toBe('words with a screenshot')
      expect(view.result.current.images.map((image) => image.name)).toEqual(['trace.png'])
      expect(readChatAttachments(localKey).map((image) => image.name)).toEqual(['trace.png'])
      // …and it is uploaded again, so the server copy catches up.
      await waitFor(() => expect(view.result.current.images[0]?.id).toBe('img1'))
    })

    it('a seed survives a re-run that cancels its wait for saved attachments', async () => {
      const idb = createFakeIndexedDb()
      vi.stubGlobal('indexedDB', idb.factory)
      stored.r1 = { surfaces: { composer: entry('first listing') } }
      const client = createQueryClient()
      const local = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
      const release = idb.pauseReads()
      const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: local })
      await waitFor(() => expect(client.getQueryData(['default', 'runs', 'drafts', 'r1'])).toBeDefined())
      // The listing changes while the seed waits on IndexedDB: the effect re-runs and cancels it.
      act(() => {
        client.setQueryData(['default', 'runs', 'drafts', 'r1'], { surfaces: { composer: entry('second listing') } })
      })
      release()
      await waitFor(() => expect(result.current.text).toBe('second listing'))
    })

    it('a keystroke rewrites the text, not the attachment list', async () => {
      const idb = createFakeIndexedDb()
      vi.stubGlobal('indexedDB', idb.factory)
      const shot: PendingAttachment = { mediaType: 'image/png', data: 'QUFB', name: 'trace.png', isImage: true }
      const { result } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(result.current.ready).toBe(true))
      act(() => result.current.setImages([shot]))
      await waitFor(() => expect(idb.stores.get('attachments')?.get(localKey)).toBeDefined())
      idb.stores.get('attachments')!.set(localKey, 'sentinel')
      act(() => result.current.setText('one more word'))
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(idb.stores.get('attachments')!.get(localKey)).toBe('sentinel')
    })

    it('hydrates attachments from IndexedDB after a reload while offline', async () => {
      const idb = createFakeIndexedDb()
      vi.stubGlobal('indexedDB', idb.factory)
      failWrites = true
      const shot: PendingAttachment = { mediaType: 'image/png', data: 'QUFB', name: 'trace.png', isImage: true }
      const first = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(first.result.current.ready).toBe(true))
      act(() => first.result.current.setImages([shot]))
      await waitFor(() => expect(idb.stores.get('attachments')?.get(localKey)).toBeDefined())
      first.unmount()
      resetChatDraftMemory()
      expect(readChatAttachments(localKey)).toEqual([])
      fetchMock.mockImplementation(async () => {
        throw new Error('offline')
      })

      const reloaded = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(reloaded.result.current.images.map((image) => image.name)).toEqual(['trace.png']))
    })
  })

  describe('project routing', () => {
    it('a project switch sends the leaving draft’s writes to the project it was typed in', async () => {
      setApiScope('alpha')
      const shot: PendingAttachment = { mediaType: 'image/png', data: 'QUFB', name: 'trace.png', isImage: true }
      const { result, rerender } = renderHook(() => useDraft('r1', 'composer'), { wrapper: wrapper() })
      await waitFor(() => expect(result.current.ready).toBe(true))

      act(() => result.current.setImages([shot]))
      await waitFor(() => expect(result.current.images[0]?.id).toBe('img1'))
      act(() => result.current.setImages([]))
      act(() => result.current.setText('typed in alpha'))

      setApiScope('beta')
      rerender()
      expect(result.current.text).toBe('')

      await waitFor(() => expect(writes().some((c) => (c.body as { text?: string }).text === 'typed in alpha')).toBe(true))
      const alpha = '/api/v1/p/alpha/runs/r1/drafts/composer'
      expect(calls.find((c) => c.method === 'POST')?.url).toBe(`${alpha}/images`)
      expect(calls.find((c) => c.method === 'DELETE')?.url).toBe(`${alpha}/images/img1`)
      expect(writes().find((c) => (c.body as { text?: string }).text === 'typed in alpha')?.url).toBe(alpha)
      expect(calls.filter((c) => c.method !== 'GET').every((c) => c.url.startsWith('/api/v1/p/alpha/'))).toBe(true)
    })
  })
})
