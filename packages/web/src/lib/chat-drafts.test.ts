import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'

import type { PendingAttachment } from '@/components/composer/composer-attachments'

import {
  carryChatDraft,
  chatDraftKey,
  forgetGoalDrafts,
  forgetTaskDrafts,
  hydrateChatAttachments,
  markChatDraftSynced,
  readChatAttachments,
  readChatDraft,
  readChatDraftStamp,
  resetChatDraftMemory,
  settleChatDraftCarries,
  writeChatAttachments,
  writeChatDraft,
  writeChatDraftStamp,
} from './chat-drafts'
import { createFakeIndexedDb, type FakeIndexedDb } from './fake-indexed-db.fixtures'

const shot = (name: string, data = 'QUFB'): PendingAttachment => ({
  mediaType: 'image/png',
  data,
  name,
  preview: `data:image/png;base64,${data}`,
  isImage: true,
})

const goal = chatDraftKey.goal('ws', 'g1')
const card = chatDraftKey.goalQuestion(goal, 'q1')

afterEach(() => {
  localStorage.clear()
  resetChatDraftMemory()
  vi.unstubAllGlobals()
})

describe('IndexedDB attachments', () => {
  let idb: FakeIndexedDb
  const rows = () => idb.stores.get('attachments') ?? new Map<string, unknown>()

  beforeEach(() => {
    idb = createFakeIndexedDb()
    vi.stubGlobal('indexedDB', idb.factory)
    resetChatDraftMemory()
  })

  it('persists a list and hydrates it after a reload', async () => {
    writeChatAttachments(goal, [shot('one.png')])
    await waitFor(() => expect(rows().get(goal)).toEqual([shot('one.png')]))

    resetChatDraftMemory()
    expect(readChatAttachments(goal)).toEqual([])
    await hydrateChatAttachments(goal)
    expect(readChatAttachments(goal)).toEqual([shot('one.png')])
  })

  it('a carry right after a reload waits for hydration instead of deleting the saved images', async () => {
    writeChatAttachments(card, [shot('saved.png')])
    await waitFor(() => expect(rows().get(card)).toBeDefined())
    resetChatDraftMemory()
    const release = idb.pauseReads()

    expect(carryChatDraft(card, goal)).toBe(true)
    // Nothing is read yet, so nothing may be written over.
    expect(rows().get(card)).toEqual([shot('saved.png')])
    release()
    await settleChatDraftCarries()

    expect(readChatAttachments(goal)).toEqual([shot('saved.png')])
    expect(readChatAttachments(card)).toEqual([])
    await waitFor(() => expect(rows().get(goal)).toEqual([shot('saved.png')]))
    expect(rows().has(card)).toBe(false)
  })

  it('a carry merges into the target’s saved images rather than overwriting them', async () => {
    writeChatAttachments(goal, [shot('target.png', 'VFZW')])
    await waitFor(() => expect(rows().get(goal)).toBeDefined())
    resetChatDraftMemory()
    const release = idb.pauseReads()
    writeChatAttachments(card, [shot('incoming.png')])

    carryChatDraft(card, goal)
    release()
    await settleChatDraftCarries()

    expect(readChatAttachments(goal)).toEqual([shot('target.png', 'VFZW'), shot('incoming.png')])
    await waitFor(() => expect(rows().get(goal)).toEqual([shot('target.png', 'VFZW'), shot('incoming.png')]))
  })

  it('leaves attachments on the source when told the target cannot send them', async () => {
    writeChatDraft(goal, 'a note')
    writeChatAttachments(goal, [shot('kept.png')])
    expect(carryChatDraft(goal, card, { attachments: false })).toBe(true)
    expect(readChatDraft(card)).toBe('a note')
    expect(readChatAttachments(card)).toEqual([])
    expect(readChatAttachments(goal)).toEqual([shot('kept.png')])
  })

  it('forgets a deleted goal’s and a deleted task’s stored attachments, and nothing else', async () => {
    const task = chatDraftKey.task('p1', 'r1')
    const otherTask = chatDraftKey.task('p1', 'r2')
    for (const key of [goal, card, task, otherTask]) writeChatAttachments(key, [shot(`${key}.png`)])
    await waitFor(() => expect(rows().size).toBe(4))

    forgetGoalDrafts('ws', 'g1')
    forgetTaskDrafts('p1', 'r1')

    await waitFor(() => expect([...rows().keys()]).toEqual([otherTask]))
    expect(readChatAttachments(task)).toEqual([])
    expect(readChatAttachments(otherTask)).toHaveLength(1)
  })
})

describe('localStorage fallback (no IndexedDB)', () => {
  const stored = () => JSON.parse(localStorage.getItem(`cez-chat-draft-attachments:${goal}`) ?? 'null') as PendingAttachment[] | null

  it('saves the part of an oversized list that fits, so an older list never comes back', () => {
    writeChatAttachments(goal, [shot('old-a.png'), shot('old-b.png')])
    const big = 'A'.repeat(150 * 1024) // data and preview: about 300 KB each
    writeChatAttachments(goal, [shot('new-a.png', big), shot('new-b.png', big)])
    expect(stored()?.map((item) => item.name)).toEqual(['new-a.png'])

    resetChatDraftMemory()
    expect(readChatAttachments(goal).map((item) => item.name)).toEqual(['new-a.png'])
  })

  it('removes the saved list when not even one attachment fits', () => {
    writeChatAttachments(goal, [shot('old.png')])
    writeChatAttachments(goal, [shot('huge.png', 'A'.repeat(600 * 1024))])
    expect(stored()).toBeNull()
    resetChatDraftMemory()
    expect(readChatAttachments(goal)).toEqual([])
  })
})

describe('draft stamps', () => {
  it('marks an edit synced only when no newer edit followed it', () => {
    const key = chatDraftKey.task('p1', 'r1')
    writeChatDraftStamp(key, { at: 200, synced: false })
    markChatDraftSynced(key, 100)
    expect(readChatDraftStamp(key)).toEqual({ at: 200, synced: false })
    markChatDraftSynced(key, 250)
    expect(readChatDraftStamp(key)).toEqual({ at: 200, synced: true })
    forgetTaskDrafts('p1', 'r1')
    expect(readChatDraftStamp(key)).toBeUndefined()
  })
})
