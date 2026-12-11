import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AttachmentPreview, type AttachmentPreviewItem } from './attachment-preview'

afterEach(cleanup)

const items: AttachmentPreviewItem[] = [
  { key: 'a', name: 'pasted image', isImage: true, src: 'data:image/png;base64,AA==' },
  { key: 'b', name: 'brief.md', isImage: false },
  { key: 'c', name: 'shot.png', isImage: true, src: 'data:image/png;base64,BB==' },
]

const lightbox = () => document.querySelector('[data-slot="image-lightbox"]')
const shownSrc = () => lightbox()?.querySelector('img')?.getAttribute('src')

describe('AttachmentPreview', () => {
  it('labels removable images `image #N`, files by name, and removes by chip', () => {
    const onRemove = vi.fn()
    render(<AttachmentPreview items={items} onRemove={onRemove} />)
    const chips = screen.getAllByRole('button', { name: /^Remove / })
    expect(chips.map((chip) => chip.textContent)).toEqual(['image #1', 'brief.md', 'image #2'])
    expect(screen.getAllByRole('button', { name: /^Preview image #/ })).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Remove shot.png' }))
    expect(onRemove).toHaveBeenCalledWith(2, expect.any(HTMLElement))
  })

  it('a thumbnail opens the lightbox; arrows step through images; Escape closes', () => {
    render(<AttachmentPreview items={items} onRemove={() => {}} />)
    expect(lightbox()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Preview image #2' }))
    expect(shownSrc()).toBe('data:image/png;base64,BB==')
    fireEvent.keyDown(lightbox()!, { key: 'ArrowRight' })
    expect(shownSrc()).toBe('data:image/png;base64,AA==')
    fireEvent.click(screen.getByRole('button', { name: 'Previous image' }))
    expect(shownSrc()).toBe('data:image/png;base64,BB==')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(lightbox()).toBeNull()
  })

  it('read-only: images are thumbnails, files are download links, no remove chips', () => {
    render(
      <AttachmentPreview
        slots={{ file: 'user-file' }}
        items={[
          { key: 'x', name: 'shot.png', isImage: true, src: '/run-assets/shot.png' },
          { key: 'y', name: 'out.txt', isImage: false, href: '/run-assets/out.txt', download: true },
        ]}
      />,
    )
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
    expect(document.querySelector('[data-slot="user-file"]')?.getAttribute('href')).toBe('/run-assets/out.txt')
    fireEvent.click(screen.getByRole('button', { name: 'Preview image #1' }))
    expect(shownSrc()).toBe('/run-assets/shot.png')
    expect(screen.queryByRole('button', { name: 'Next image' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }))
    expect(lightbox()).toBeNull()
  })
})
