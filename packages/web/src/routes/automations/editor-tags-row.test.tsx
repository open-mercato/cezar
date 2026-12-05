import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EditorTagsRow } from './editor-tags-row'

const registry = vi.hoisted(() => ({
  loaded: true as boolean,
  data: {
    tags: [{ id: 'tt-live00001', name: 'Release', color: 'green', createdAt: '2026-11-01T00:00:00.000Z' }],
    deletedIds: [] as string[],
  },
}))

vi.mock('@/api/task-tags', () => ({
  useActiveProjectId: () => 'proj',
  useTaskTags: () => ({ data: registry.loaded ? registry.data : undefined }),
  useCreateTaskTag: () => ({ mutate: vi.fn(), isPending: false }),
}))

// The picker's popover is not under test; the row's chips and the missing-tag line are.
vi.mock('@/components/task-tag-picker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/task-tag-picker')>()),
  TaskTagPicker: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

afterEach(() => {
  cleanup()
  registry.loaded = true
})

const swatch = (chip: Element) => chip.querySelector('span[aria-hidden="true"]')?.className ?? ''

describe('EditorTagsRow (spec 2026-11-23-automation-task-tags)', () => {
  it('paints a live tag in its color and a gone tag gray, with the missing-tag line', () => {
    const { container } = render(
      <EditorTagsRow
        tags={[{ id: 'tt-live00001', name: 'Release' }, { id: 'tt-gone00001', name: 'Old sprint' }]}
        onChange={() => undefined}
      />,
    )
    const chips = [...container.querySelectorAll('[data-slot="task-tag-chip"]')]
    expect(chips.map((chip) => chip.textContent)).toEqual(['Release', 'Old sprint'])
    expect(swatch(chips[0]!)).toContain('bg-tag-green')
    expect(swatch(chips[1]!)).toContain('bg-tag-gray')
    expect(container.querySelector('[data-slot="editor-tags-missing"]')?.textContent).toBe(
      "A gray tag doesn't exist in this project; runs start without it. Saving creates it unless you remove it here.",
    )
  })

  // QA on #2448: an unloaded or failed registry painted live tags gray and called them missing.
  it('calls no tag missing while the registry is not loaded', () => {
    registry.loaded = false
    const { container } = render(<EditorTagsRow tags={[{ id: 'tt-live00001', name: 'Release' }]} onChange={() => undefined} />)
    expect(container.querySelector('[data-slot="task-tag-chip"]')?.textContent).toBe('Release')
    expect(container.querySelector('[data-slot="editor-tags-missing"]')).toBeNull()
  })

  it('falls back to a live tag of the same name, and shows no missing line', () => {
    const { container } = render(<EditorTagsRow tags={[{ id: 'tt-other0001', name: 'release' }]} onChange={() => undefined} />)
    const chip = container.querySelector('[data-slot="task-tag-chip"]')!
    expect(chip.getAttribute('data-tag-id')).toBe('tt-live00001')
    expect(swatch(chip)).toContain('bg-tag-green')
    expect(container.querySelector('[data-slot="editor-tags-missing"]')).toBeNull()
  })

  it('removes a gray tag by position', () => {
    const onChange = vi.fn()
    const { getByRole } = render(
      <EditorTagsRow tags={[{ id: 'tt-live00001', name: 'Release' }, { name: 'Gone' }]} onChange={onChange} />,
    )
    fireEvent.click(getByRole('button', { name: 'Remove tag Gone' }))
    expect(onChange).toHaveBeenCalledWith([{ id: 'tt-live00001', name: 'Release' }])
  })
})
