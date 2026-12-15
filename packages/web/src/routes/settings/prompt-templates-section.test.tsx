import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { queryKeys } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import { Toaster, resetToasts } from '@/components/ui/toaster'
import { DEFAULT_PROMPT_TEMPLATES, type PromptTemplate } from '@/lib/prompt-templates'
import { PromptTemplatesSection } from './prompt-templates-section'

/**
 * Settings → Prompt templates (#413): the round-trip against a stubbed `/api/v1/ui-state` — an
 * untouched repo shows the built-ins with nothing persisted yet, edits are local until Save,
 * and Save PATCHes only this session's edits (#2749); the stub merges them like the server does.
 */

let requests: Array<{ method: string; url: string; body?: unknown }> = []
/** What the stubbed server has stored: lets a test change it behind the form's back. */
let stored: Record<string, unknown> = {}
let lastSaved: PromptTemplate[] | undefined

/** The server's merge (`PATCH /ui-state/prompt-templates`), in miniature. */
function applyPatch(current: Record<string, unknown>, patch: { upsert?: PromptTemplate[]; remove?: string[]; seed?: PromptTemplate[] }) {
  const base = Array.isArray(current.promptTemplates) ? (current.promptTemplates as PromptTemplate[]) : (patch.seed ?? [])
  const removed = new Set(patch.remove ?? [])
  const ups = new Map((patch.upsert ?? []).map((t) => [t.id, t]))
  const next = base.filter((t) => !removed.has(t.id)).map((t) => ups.get(t.id) ?? t)
  const have = new Set(next.map((t) => t.id))
  for (const t of ups.values()) if (!have.has(t.id)) next.push(t)
  return next
}

/** Two skills, deliberately global-first, so the project-first grouping rule (#377) is visible. */
const SKILLS = [
  { name: 'g-review', description: 'Global review', body: '', path: '/g/g-review', source: 'global' },
  { name: 'om-fix', description: 'Fix an issue', body: '', path: '/p/om-fix', source: 'ai' },
]

function serve(uiState: Record<string, unknown> = {}, skills: unknown[] = SKILLS) {
  requests = []
  stored = uiState
  lastSaved = undefined
  // The skills picker is cmdk, which sizes its list with a ResizeObserver and scrolls the active
  // item into view; jsdom has neither (same stubs as command-palette.test.tsx / github.test.tsx).
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  Element.prototype.scrollIntoView = vi.fn()
  const json = (payload: unknown) =>
    new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined
      requests.push({ method, url, body })
      if (url === '/api/v1/ui-state' && method === 'GET') return json(stored)
      if (url === '/api/v1/ui-state/prompt-templates' && method === 'PATCH') {
        lastSaved = applyPatch(stored, body as never)
        stored = { ...stored, promptTemplates: lastSaved }
        return json(stored)
      }
      if (url === '/api/v1/ui-state' && method === 'PUT')
        return json({ ...uiState, ...(body as Record<string, unknown>) })
      if (url.startsWith('/api/v1/skills')) return json(skills)
      return new Promise<never>(() => {})
    }),
  )
}

function renderSection(client = createQueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <PromptTemplatesSection />
      <Toaster />
    </QueryClientProvider>,
  )
}

const putBody = () => (lastSaved ? { promptTemplates: lastSaved as unknown[] } : undefined)
const patchBody = () =>
  requests.find((r) => r.method === 'PATCH')?.body as
    | { upsert?: PromptTemplate[]; remove?: string[] }
    | undefined
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-slot="prompt-template-row"]')]
const saveButton = () => document.querySelector<HTMLButtonElement>('[data-action="prompt-templates-save"]')!
const addButton = () => document.querySelector<HTMLButtonElement>('[data-action="prompt-template-add"]')!
const resetButton = () => document.querySelector<HTMLButtonElement>('[data-action="prompt-templates-reset"]')!

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('the prompt templates section', () => {
  it('an untouched ui-state renders the built-in templates, Save disabled (nothing edited yet)', async () => {
    serve()
    renderSection()

    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))
    expect(rows().map((row) => row.dataset.template)).toEqual(
      DEFAULT_PROMPT_TEMPLATES.map((t) => t.id),
    )
    expect(saveButton().disabled).toBe(true)
  })

  it('a persisted custom list wins over the built-ins at boot', async () => {
    serve({ promptTemplates: [{ id: 'custom-1', label: 'My snippet', text: 'Custom instructions.' }] })
    renderSection()

    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]?.dataset.template).toBe('custom-1')
  })

  it('editing a template label enables Save; Save PUTs the whole edited list', async () => {
    serve()
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    const firstLabelInput = rows()[0]!.querySelector<HTMLInputElement>(
      '[data-slot="prompt-template-label-input"]',
    )!
    fireEvent.change(firstLabelInput, { target: { value: 'Renamed template' } })
    expect(saveButton().disabled).toBe(false)

    fireEvent.click(saveButton())
    await waitFor(() => expect(putBody()).toBeDefined())
    expect(putBody()?.promptTemplates).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length)
    expect((putBody()?.promptTemplates?.[0] as { label: string }).label).toBe('Renamed template')
    expect(await screen.findByText('Prompt templates saved')).toBeTruthy()
  })

  it('removing a template drops its row and Save persists the shorter list', async () => {
    serve()
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    fireEvent.click(rows()[0]!.querySelector('[data-action="prompt-template-remove"]')!)
    expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length - 1)

    fireEvent.click(saveButton())
    await waitFor(() => expect(putBody()?.promptTemplates).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length - 1))
  })

  it('adding a template requires both a label and text before the Add button enables', async () => {
    serve()
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    expect(addButton().disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('New template label'), { target: { value: 'Ship it' } })
    expect(addButton().disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('New template text'), {
      target: { value: 'Ship the change once green.' },
    })
    expect(addButton().disabled).toBe(false)

    fireEvent.click(addButton())
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length + 1))
    expect(screen.getByDisplayValue('Ship it')).toBeTruthy()
    // The mini-form clears after adding.
    expect(screen.getByLabelText('New template label')).toHaveProperty('value', '')

    fireEvent.click(saveButton())
    await waitFor(() => expect(putBody()?.promptTemplates).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length + 1))
  })

  it('filling both new template fields enables Save directly without clicking Add template', async () => {
    serve()
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    expect(saveButton().disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('New template label'), { target: { value: 'Direct save' } })
    expect(saveButton().disabled).toBe(true)
    expect(document.querySelector('[data-slot="prompt-templates-invalid"]')).not.toBeNull()

    fireEvent.change(screen.getByLabelText('New template text'), {
      target: { value: 'Save this without clicking Add template first.' },
    })
    expect(saveButton().disabled).toBe(false)
    expect(document.querySelector('[data-slot="prompt-templates-invalid"]')).toBeNull()

    fireEvent.click(saveButton())
    await waitFor(() => expect(putBody()?.promptTemplates).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length + 1))
    expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length + 1)
    expect(screen.getByDisplayValue('Direct save')).toBeTruthy()
    expect(screen.getByLabelText('New template label')).toHaveProperty('value', '')
    expect(screen.getByLabelText('New template text')).toHaveProperty('value', '')
    await waitFor(() => expect(saveButton().disabled).toBe(true))
  })

  it('a half-filled new template draft blocks Save even when an existing template is edited', async () => {
    serve()
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    const firstLabelInput = rows()[0]!.querySelector<HTMLInputElement>(
      '[data-slot="prompt-template-label-input"]',
    )!
    fireEvent.change(firstLabelInput, { target: { value: 'Renamed template' } })
    expect(saveButton().disabled).toBe(false)

    fireEvent.change(screen.getByLabelText('New template label'), { target: { value: 'Half-filled' } })
    expect(saveButton().disabled).toBe(true)
    expect(document.querySelector('[data-slot="prompt-templates-invalid"]')?.textContent).toBe(
      'Finish or clear the new template to save.',
    )
  })

  it('input typed while a direct Save is in flight survives the save (QA step 13 on #2742)', async () => {
    serve()
    // Hold the PATCH open so the test can type while the save is pending.
    const served = globalThis.fetch
    let releasePatch: () => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'PATCH') await new Promise<void>((resolve) => (releasePatch = resolve))
        return served(input, init)
      }),
    )
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    fireEvent.change(screen.getByLabelText('New template label'), { target: { value: 'First draft' } })
    fireEvent.change(screen.getByLabelText('New template text'), { target: { value: 'First text.' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(saveButton().disabled).toBe(true))

    const firstLabelInput = rows()[0]!.querySelector<HTMLInputElement>('[data-slot="prompt-template-label-input"]')!
    fireEvent.change(firstLabelInput, { target: { value: 'Renamed while saving' } })
    fireEvent.change(screen.getByLabelText('New template label'), { target: { value: 'Second draft' } })
    fireEvent.change(screen.getByLabelText('New template text'), { target: { value: 'Second text.' } })

    await act(async () => releasePatch())
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length + 1))
    expect(putBody()?.promptTemplates).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length + 1)
    expect(screen.getByDisplayValue('First draft')).toBeTruthy()
    expect(screen.getByDisplayValue('Renamed while saving')).toBeTruthy()
    expect(screen.getByLabelText('New template label')).toHaveProperty('value', 'Second draft')
    expect(screen.getByLabelText('New template text')).toHaveProperty('value', 'Second text.')
    await waitFor(() => expect(saveButton().disabled).toBe(false))
  })

  it('two Save activations in the same tick save the draft once (QA re-run on #2742)', async () => {
    serve()
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    fireEvent.change(screen.getByLabelText('New template label'), { target: { value: 'Once' } })
    fireEvent.change(screen.getByLabelText('New template text'), { target: { value: 'Only once.' } })
    const button = saveButton()
    act(() => {
      button.click()
      button.click()
    })

    await waitFor(() => expect(saveButton().disabled).toBe(true))
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1)
    expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length + 1)
    expect(screen.getAllByDisplayValue('Once')).toHaveLength(1)
  })

  it('a failed direct Save keeps the draft in the New template fields', async () => {
    serve()
    const served = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'PATCH' ? new Response('{"error":"boom"}', { status: 500 }) : served(input, init),
      ),
    )
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    fireEvent.change(screen.getByLabelText('New template label'), { target: { value: 'Kept draft' } })
    fireEvent.change(screen.getByLabelText('New template text'), { target: { value: 'Kept text.' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(saveButton().disabled).toBe(false))
    expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length)
    expect(screen.getByLabelText('New template label')).toHaveProperty('value', 'Kept draft')
    expect(screen.getByLabelText('New template text')).toHaveProperty('value', 'Kept text.')
  })

  it('clearing a label disables Save again and shows the "needs both" validation message', async () => {
    serve()
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    const firstLabelInput = rows()[0]!.querySelector<HTMLInputElement>(
      '[data-slot="prompt-template-label-input"]',
    )!
    fireEvent.change(firstLabelInput, { target: { value: '' } })
    expect(saveButton().disabled).toBe(true)
    expect(document.querySelector('[data-slot="prompt-templates-invalid"]')).not.toBeNull()
  })

  it('Reset to defaults restores the built-ins locally (still requires Save to persist)', async () => {
    serve({ promptTemplates: [{ id: 'custom-1', label: 'My snippet', text: 'Custom instructions.' }] })
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.click(resetButton())
    expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length)
    expect(saveButton().disabled).toBe(false) // differs from the persisted (custom) list

    fireEvent.click(saveButton())
    await waitFor(() => expect(putBody()?.promptTemplates).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))
  })

  it('a save failure surfaces as a toast', async () => {
    requests = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url === '/api/v1/ui-state' && method === 'GET')
          return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
        if (url === '/api/v1/ui-state/prompt-templates' && method === 'PATCH')
          return new Response(JSON.stringify({ error: 'disk full' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          })
        return new Promise<never>(() => {})
      }),
    )
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    fireEvent.click(rows()[0]!.querySelector('[data-action="prompt-template-remove"]')!)
    fireEvent.click(saveButton())
    expect(await screen.findByText('disk full')).toBeTruthy()
  })
})

// ---- assigning templates to skills (#413 follow-up) ---------------------------------------------

describe('assigning a template to a skill', () => {
  const trigger = (row: HTMLElement) =>
    row.querySelector<HTMLButtonElement>('[data-slot="prompt-template-skills-trigger"]')!
  const option = (name: string) =>
    document.querySelector<HTMLElement>(`[data-slot="prompt-template-skill-option"][data-skill="${name}"]`)

  /** Open the picker. The trigger is disabled until /api/v1/skills answers, so wait it out first —
   *  a click on a disabled button is silently a no-op. */
  const openPicker = async (row: HTMLElement) => {
    await waitFor(() => expect(trigger(row).disabled).toBe(false))
    fireEvent.click(trigger(row))
    await waitFor(() =>
      expect(document.querySelector('[data-slot="prompt-template-skill-option"]')).not.toBeNull(),
    )
  }

  /** Toggling keeps the popover open (multi-select), so only open when it is not already showing. */
  const assign = async (row: HTMLElement, name: string) => {
    if (option(name) === null) await openPicker(row)
    fireEvent.click(option(name)!)
  }

  it('lists skills project-first and bold, matching every other skill picker (#377)', async () => {
    serve()
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    await openPicker(rows()[0]!)
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="prompt-template-skill-option"]')).toHaveLength(2),
    )
    const options = [...document.querySelectorAll<HTMLElement>('[data-slot="prompt-template-skill-option"]')]
    // Served global-first; rendered project-first.
    expect(options.map((o) => o.dataset.skill)).toEqual(['om-fix', 'g-review'])
    expect(options[0]?.querySelector('.font-semibold')).not.toBeNull()
    expect(options[1]?.querySelector('.font-semibold')).toBeNull()
  })

  it('lists most-used skills first, across localities (#519)', async () => {
    // g-review is global but USED — it now leads the unused project skill om-fix.
    serve({ skillUsage: { 'g-review': 3 } })
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    await openPicker(rows()[0]!)
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="prompt-template-skill-option"]')).toHaveLength(2),
    )
    const options = [...document.querySelectorAll<HTMLElement>('[data-slot="prompt-template-skill-option"]')]
    expect(options.map((o) => o.dataset.skill)).toEqual(['g-review', 'om-fix'])
  })

  it('a query filters the Most used tier too — not just the rest of the catalog (#668)', async () => {
    // g-review is promoted into Most used by usage; a query for "fix" must still hide it.
    serve({ skillUsage: { 'g-review': 3 } })
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    await openPicker(rows()[0]!)
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="prompt-template-skill-option"]')).toHaveLength(2),
    )

    const searchInput = document.querySelector<HTMLInputElement>('[placeholder="search skills…"]')!
    fireEvent.change(searchInput, { target: { value: 'fix' } })

    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="prompt-template-skill-option"]')).toHaveLength(1),
    )
    expect(option('om-fix')).not.toBeNull()
    // The frequently-used g-review must be gone even though it sits in the Most used tier.
    expect(option('g-review')).toBeNull()
  })

  it('assigning shows a chip and Save PUTs the skills alongside the template', async () => {
    serve()
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    await assign(rows()[0]!, 'om-fix')
    await waitFor(() =>
      expect(rows()[0]!.querySelector('[data-slot="prompt-template-skill-chip"][data-skill="om-fix"]')).not.toBeNull(),
    )

    fireEvent.click(saveButton())
    await waitFor(() => expect(putBody()).toBeDefined())
    expect(putBody()?.promptTemplates?.[0]).toMatchObject({ id: 'add-tests', skills: ['om-fix'] })
    // Only the edited row gains an assignment.
    expect(putBody()?.promptTemplates?.[1]).not.toHaveProperty('skills')
  })

  it('the chip unassigns, and doing so leaves NO empty skills key behind', async () => {
    serve({
      promptTemplates: [{ id: 'a', label: 'A', text: 'Do A.', skills: ['om-fix'] }],
    })
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(1))

    fireEvent.click(rows()[0]!.querySelector('[data-slot="prompt-template-skill-chip"]')!)
    await waitFor(() =>
      expect(rows()[0]!.querySelector('[data-slot="prompt-template-skill-chip"]')).toBeNull(),
    )

    fireEvent.click(saveButton())
    await waitFor(() => expect(putBody()).toBeDefined())
    expect(putBody()?.promptTemplates?.[0]).toEqual({ id: 'a', label: 'A', text: 'Do A.' })
  })

  it('assign-then-unassign is not an edit — the form goes back to clean', async () => {
    serve({ promptTemplates: [{ id: 'a', label: 'A', text: 'Do A.' }] })
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(saveButton().disabled).toBe(true)

    await assign(rows()[0]!, 'om-fix')
    await waitFor(() => expect(saveButton().disabled).toBe(false))

    await assign(rows()[0]!, 'om-fix')
    // Back to `{id,label,text}` with no phantom `skills: []` making it look dirty forever.
    await waitFor(() => expect(saveButton().disabled).toBe(true))
  })

  it('a template can be assigned to several skills at once', async () => {
    serve({ promptTemplates: [{ id: 'a', label: 'A', text: 'Do A.' }] })
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(1))

    await assign(rows()[0]!, 'om-fix')
    await assign(rows()[0]!, 'g-review')

    fireEvent.click(saveButton())
    await waitFor(() => expect(putBody()).toBeDefined())
    expect(putBody()?.promptTemplates?.[0]).toMatchObject({ skills: ['om-fix', 'g-review'] })
  })

  it('says so, rather than rendering nothing, when there are no skills to assign', async () => {
    serve({}, [])
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))

    await waitFor(() => expect(trigger(rows()[0]!).disabled).toBe(true))
    expect(trigger(rows()[0]!).textContent).toContain('no skills found')
  })

  it('renders as a settings card: Reset lives in the header, chips are the shared Chip, no native titles', async () => {
    serve()
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(DEFAULT_PROMPT_TEMPLATES.length))
    const card = document.querySelector('[data-slot="prompt-templates-section"] [data-slot="settings-card"]')!
    expect(card).not.toBeNull()
    expect(card.querySelector('header [data-action="prompt-templates-reset"]')).not.toBeNull()
    expect(card.querySelectorAll('[data-slot="form-row"]').length).toBeGreaterThanOrEqual(3)
    expect(document.querySelector('[title]')).toBeNull()
    expect(rows()[0]!.querySelector('[data-slot="prompt-template-skills-trigger"]')?.getAttribute('aria-label')).toContain('automatically with a skill')
    expect(rows()[0]!.querySelector('[data-action="prompt-template-remove"]')?.textContent).toContain('Remove')
  })

  it('Save sends only this session’s edits, so a stale session keeps another session’s template (#2749)', async () => {
    serve({ promptTemplates: [{ id: 'a', label: 'A', text: 'Do A.' }] })
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(1))

    // Session B saves a new template while this (stale) session still holds only `a`.
    stored = {
      promptTemplates: [
        { id: 'a', label: 'A', text: 'Do A.' },
        { id: 'b', label: 'From session B', text: 'Do B.' },
      ],
    }

    fireEvent.change(screen.getByLabelText('New template label'), { target: { value: 'From session A' } })
    fireEvent.change(screen.getByLabelText('New template text'), { target: { value: 'Do A2.' } })
    fireEvent.click(addButton())
    fireEvent.click(saveButton())

    await waitFor(() => expect(putBody()).toBeDefined())
    expect(patchBody()?.upsert).toHaveLength(1)
    expect(patchBody()?.remove).toEqual([])
    expect(putBody()?.promptTemplates?.map((t) => (t as PromptTemplate).label)).toEqual([
      'A',
      'From session B',
      'From session A',
    ])
    // The form adopts session B's template instead of showing a list that lacks it.
    await waitFor(() => expect(screen.getByDisplayValue('From session B')).toBeTruthy())
    expect(saveButton().disabled).toBe(true)
  })

  it('a ui-state refetch while the form is open does not turn another session’s template into a removal (#2749)', async () => {
    serve({ promptTemplates: [{ id: 'a', label: 'A', text: 'Do A.' }] })
    const client = createQueryClient()
    renderSection(client)
    await waitFor(() => expect(rows()).toHaveLength(1))

    // Session B saves `b`; this session's ui-state query then refetches (reconnect, another view's
    // invalidation) while its form still holds the list it loaded.
    stored = {
      promptTemplates: [
        { id: 'a', label: 'A', text: 'Do A.' },
        { id: 'b', label: 'From session B', text: 'Do B.' },
      ],
    }
    await act(() => client.refetchQueries({ queryKey: queryKeys.uiState }))

    fireEvent.change(screen.getByLabelText('New template label'), { target: { value: 'From session A' } })
    fireEvent.change(screen.getByLabelText('New template text'), { target: { value: 'Do A2.' } })
    fireEvent.click(addButton())
    fireEvent.click(saveButton())

    await waitFor(() => expect(putBody()).toBeDefined())
    expect(patchBody()?.remove).toEqual([])
    expect(putBody()?.promptTemplates?.map((t) => (t as PromptTemplate).label)).toEqual([
      'A',
      'From session B',
      'From session A',
    ])
  })

  it('direct Save of a new draft keeps another session’s template and clears the draft (#2742 + #2749)', async () => {
    serve({ promptTemplates: [{ id: 'a', label: 'A', text: 'Do A.' }] })
    renderSection()
    await waitFor(() => expect(rows()).toHaveLength(1))

    stored = {
      promptTemplates: [
        { id: 'a', label: 'A', text: 'Do A.' },
        { id: 'b', label: 'From session B', text: 'Do B.' },
      ],
    }

    fireEvent.change(screen.getByLabelText('New template label'), { target: { value: 'Direct from A' } })
    fireEvent.change(screen.getByLabelText('New template text'), { target: { value: 'Direct A.' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(putBody()).toBeDefined())
    expect(patchBody()?.upsert).toHaveLength(1)
    expect(patchBody()?.remove).toEqual([])
    expect(putBody()?.promptTemplates?.map((t) => (t as PromptTemplate).label)).toEqual([
      'A',
      'From session B',
      'Direct from A',
    ])
    await waitFor(() => expect(screen.getByDisplayValue('From session B')).toBeTruthy())
    expect(screen.getByDisplayValue('Direct from A')).toBeTruthy()
    expect(screen.getByLabelText('New template label')).toHaveProperty('value', '')
    expect(screen.getByLabelText('New template text')).toHaveProperty('value', '')
    await waitFor(() => expect(saveButton().disabled).toBe(true))
  })
})
