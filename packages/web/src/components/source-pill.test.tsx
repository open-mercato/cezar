import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Skill, WorkflowDef } from '@open-mercato/cezar-api-client'
import { SourcePill } from './source-pill'

afterEach(cleanup)
Element.prototype.scrollIntoView ??= () => {}

const renderPill = (source: { source: 'skill' | 'workflow'; ref: string } | null) =>
  render(<SourcePill source={source} ready skills={[]} skillUsage={undefined} workflows={[]} onPick={vi.fn()} />)

const hint = () => document.querySelector('[data-slot="source-pill-hint"]')

describe('SourcePill hover hint', () => {
  it('a chosen source says how to drop it: pick it again, or press ✕', async () => {
    renderPill({ source: 'skill', ref: 'om-review' })
    const pill = document.querySelector('[data-slot="source-pill"]') as HTMLElement
    fireEvent.pointerEnter(pill)
    await waitFor(() => expect(hint()?.textContent).toContain('Pick it again, or press ✕, to run without it'))
    fireEvent.pointerLeave(pill)
    await waitFor(() => expect(hint()).toBeNull())
  })

  it('hover only: focus alone opens no hint (the menu hands focus back to the pill)', () => {
    renderPill({ source: 'skill', ref: 'om-review' })
    fireEvent.focus(document.querySelector('[data-slot="source-pill"]') as HTMLElement)
    expect(hint()).toBeNull()
  })

  it('an empty pill has nothing to drop, so no hint', () => {
    renderPill(null)
    fireEvent.pointerEnter(document.querySelector('[data-slot="source-pill"]') as HTMLElement)
    expect(hint()).toBeNull()
  })
})

describe('SourcePill search mode vs browse mode', () => {
  const skills: Skill[] = [
    {
      name: 'om-auto-review-pr',
      path: '/repo/.agents/skills/om-auto-review-pr/SKILL.md',
      source: 'agents',
      description: 'Runs checks on a pull request and posts comments',
      body: '',
    },
    {
      name: 'om-auto-fix-issue',
      path: '/repo/.agents/skills/om-auto-fix-issue/SKILL.md',
      source: 'agents',
      description: 'Fix an issue; runs om-fix internally',
      body: '',
    },
    {
      name: 'om-fix',
      path: '/home/.agents/skills/om-fix/SKILL.md',
      source: 'global',
      description: 'Apply the minimal fix',
      body: '',
    },
    {
      name: 'om-spec-writing',
      path: '/repo/.agents/skills/om-spec-writing/SKILL.md',
      source: 'agents',
      description: 'Write a feature specification',
      body: '',
    },
  ]
  const workflows: WorkflowDef[] = [
    { name: 'fix-and-verify', source: 'file', description: 'Fix and verify', steps: [] },
  ]
  const skillUsage = { 'om-auto-review-pr': 20, 'om-auto-fix-issue': 15 }

  const headings = () => [...document.querySelectorAll('[cmdk-group-heading]')].map((h) => h.textContent)
  const optionRefs = () =>
    [...document.querySelectorAll('[data-slot="source-option"]')].map(
      (o) => o.getAttribute('data-source-ref') ?? o.getAttribute('data-source-kind'),
    )

  it('shows Most used when browse-opened, then switches to a flat relevance-ranked list on typing', async () => {
    render(
      <SourcePill
        source={null}
        ready
        skills={skills}
        skillUsage={skillUsage}
        workflows={workflows}
        onPick={vi.fn()}
      />,
    )

    fireEvent.click(document.querySelector('[data-slot="source-pill"]') as HTMLElement)
    const input = await screen.findByPlaceholderText('search skills & workflows…')

    // Browse mode: grouped tiers with Most used first.
    expect(headings()).toEqual(['Most used', 'Project skills', 'Workflows', 'Global'])
    expect(optionRefs()).toEqual([
      'none',
      'om-auto-review-pr',
      'om-auto-fix-issue',
      'om-spec-writing',
      'fix-and-verify',
      'om-fix',
    ])

    // Typing "om-fix": Most used heading disappears, exact name match leads even though
    // om-auto-fix-issue is heavily used and om-fix is global.
    fireEvent.change(input, { target: { value: 'om-fix' } })
    await waitFor(() => expect(headings()).toEqual([]))
    expect(optionRefs()).toEqual(['om-fix', 'om-auto-fix-issue'])

    // Typing "spec": om-auto-review-pr must NOT survive via scattered subsequence in its description.
    fireEvent.change(input, { target: { value: 'spec' } })
    await waitFor(() => expect(optionRefs()).toEqual(['om-spec-writing']))
    expect(headings()).toEqual([])

    // Clearing the query restores browse mode with Most used.
    fireEvent.change(input, { target: { value: '' } })
    await waitFor(() => expect(headings()).toEqual(['Most used', 'Project skills', 'Workflows', 'Global']))
  })
})
