import type { RunRecord, WorktreeEntry } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { recordedStageFiles, renderCardGlob, resolveGlob } from './stage-artifacts'

const tree: Record<string, WorktreeEntry> = {
  '.ai/specs': {
    type: 'dir',
    path: '.ai/specs',
    entries: [
      { name: '2026-11-01-other', type: 'dir' },
      { name: '2026-11-24-implement-gemini', type: 'dir' },
    ],
  },
  '.ai/specs/2026-11-24-implement-gemini/spec.md': { type: 'file', path: '.ai/specs/2026-11-24-implement-gemini/spec.md', size: 1, binary: false, tooLarge: false },
  'README.md': { type: 'file', path: 'README.md', size: 1, binary: false, tooLarge: false },
}
const list = async (path: string) => tree[path] ?? null

describe('stage artifacts (framework-board D14)', () => {
  it('fills {{card.<field>}} from the card and leaves unknown fields as written', () => {
    expect(renderCardGlob('.ai/specs/*-{{card.slug}}/spec.md', { slug: 'implement-gemini' })).toBe('.ai/specs/*-implement-gemini/spec.md')
    expect(renderCardGlob('x/{{ card.nope }}.md', {})).toBe('x/{{ card.nope }}.md')
  })

  it('resolves a glob to the real file through directory listings', async () => {
    expect(await resolveGlob('.ai/specs/*-implement-gemini/spec.md', list)).toBe('.ai/specs/2026-11-24-implement-gemini/spec.md')
    expect(await resolveGlob('README.md', list)).toBe('README.md')
    expect(await resolveGlob('.ai/specs/*-other/spec.md', list)).toBeNull()
    expect(await resolveGlob('**/spec.md', list)).toBeNull()
    expect(await resolveGlob('.ai/specs/*-{{card.slug}}/spec.md', list)).toBeNull()
  })

  it('reads the paths stage.exit recorded', () => {
    const run = { graphState: { outputs: { 'spec-exit': { files: 'a.md\nb.md' } } } } as unknown as RunRecord
    expect(recordedStageFiles(run, 'spec')).toEqual(['a.md', 'b.md'])
    expect(recordedStageFiles(run, 'build')).toBeUndefined()
  })
})

describe('StageArtifactRows', () => {
  it('reads a produced file in a sheet, without leaving the wizard', async () => {
    const { render, screen, fireEvent } = await import('@testing-library/react')
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
    const { MemoryRouter } = await import('react-router')
    const client = await import('@/api/client')
    const { vi } = await import('vitest')
    const { StageArtifactRows } = await import('./stage-artifacts')
    const React = await import('react')
    vi.spyOn(client, 'getRunFile').mockResolvedValue({ type: 'file', path: 'a/spec.md', size: 9, binary: false, tooLarge: false, content: '# The spec' })
    const run = {
      id: 'r1',
      worktreePath: '/w',
      card: { fields: {} },
      graphState: { outputs: { 'spec-exit': { files: 'a/spec.md' } } },
    } as never
    render(
      React.createElement(QueryClientProvider, { client: new QueryClient() },
        React.createElement(MemoryRouter, null, React.createElement('ul', null, React.createElement(StageArtifactRows, { run, stage: 'spec', globs: ['a/*.md'] })))),
    )
    fireEvent.click(screen.getByRole('button', { name: 'a/spec.md' }))
    expect(await screen.findByRole('heading', { name: 'The spec' })).toBeTruthy()
  })
})

describe('StageArtifactRows — a produced folder', () => {
  it('lists screenshots as thumbnails and opens one in the same sheet', async () => {
    const { render, screen, fireEvent } = await import('@testing-library/react')
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
    const { MemoryRouter } = await import('react-router')
    const client = await import('@/api/client')
    const { vi } = await import('vitest')
    const { StageArtifactRows } = await import('./stage-artifacts')
    const React = await import('react')
    vi.spyOn(client, 'getRunFile').mockResolvedValue({ type: 'dir', path: 'm/screenshots', entries: [{ name: 'ready.png', type: 'file' }] })
    const run = { id: 'r1', worktreePath: '/w', card: { fields: {} }, graphState: { outputs: { 'mockup-exit': { files: 'm/screenshots' } } } } as never
    render(
      React.createElement(QueryClientProvider, { client: new QueryClient() },
        React.createElement(MemoryRouter, null, React.createElement('ul', null, React.createElement(StageArtifactRows, { run, stage: 'mockup', globs: ['m/screenshots'] })))),
    )
    fireEvent.click(screen.getByRole('button', { name: 'm/screenshots' }))
    fireEvent.click(await screen.findByRole('button', { name: /ready\.png/ }))
    expect((await screen.findByRole('img', { name: 'm/screenshots/ready.png' })).getAttribute('src')).toContain('raw=1')
    expect(screen.getByRole('button', { name: '← Back' })).toBeTruthy()
  })
})
