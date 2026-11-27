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
