import { scheduleTimingIssue } from '@open-mercato/cezar-api-client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TOUCH_PRIMARY_QUERY } from '@/lib/enter-key'

import { fallbackEveryMinutes } from '@/lib/schedule-builder'
import { managerFixture } from './manager-fixtures'
import { jobIsValid, JobsDialog, ManagerSettings, PersonaDialog } from './manager-settings'

vi.mock('@open-mercato/cezar-api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@open-mercato/cezar-api-client')>()
  return { ...actual, scheduleTimingIssue: vi.fn(actual.scheduleTimingIssue) }
})

afterEach(cleanup)

describe('jobIsValid', () => {
  const job = { name: 'n', prompt: 'p', everyMinutes: 60, enabled: true }

  it('holds the contract\'s bounds', () => {
    expect(jobIsValid(job)).toBe(true)
    expect(jobIsValid({ ...job, name: ' ' })).toBe(false)
    expect(jobIsValid({ ...job, prompt: '' })).toBe(false)
    expect(jobIsValid({ ...job, everyMinutes: 4 })).toBe(false)
    expect(jobIsValid({ ...job, everyMinutes: 10_081 })).toBe(false)
    expect(jobIsValid({ ...job, everyMinutes: 7.5 })).toBe(false)
  })

  it('refuses a schedule that is too frequent, never runs or runs once', () => {
    expect(jobIsValid({ ...job, schedules: [{ type: 'cron', expr: '0 9 L * *' }] })).toBe(true)
    expect(jobIsValid({ ...job, schedules: [{ type: 'cron', expr: '* * * * *' }] })).toBe(false)
    expect(jobIsValid({ ...job, schedules: [{ type: 'cron', expr: '0 9 30 2 *' }] })).toBe(false)
    expect(jobIsValid({ ...job, schedules: [{ type: 'once', date: '2027-01-04', hour: 9, minute: 0 }] })).toBe(false)
  })
})

describe('fallbackEveryMinutes', () => {
  it('is the gap between the next two runs, clamped to the job range', () => {
    const now = Date.parse('2027-01-04T00:00:00Z')
    expect(fallbackEveryMinutes([{ type: 'cron', expr: '*/30 9-17 * * 1-5' }], now)).toBe(30)
    expect(fallbackEveryMinutes([{ type: 'cron', expr: '0 9 1 * *' }], now)).toBe(10_080)
  })
})

describe('JobsDialog', () => {
  const existing = { id: 'j1', name: 'Nightly', prompt: 'Summarize', everyMinutes: 1440, enabled: true, lastRunAt: 'x' }

  it('adds a job, keeps existing ids, and drops server-owned keys', async () => {
    const onSave = vi.fn(() => Promise.resolve())
    const onOpenChange = vi.fn()
    render(<JobsDialog manager={managerFixture({ jobs: [existing] })} open onOpenChange={onOpenChange} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add job' }))
    expect((screen.getByRole('button', { name: 'Save jobs' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getAllByLabelText('Job name')[1]!, { target: { value: 'Weekly' } })
    fireEvent.change(screen.getAllByLabelText('Job prompt')[1]!, { target: { value: 'Report' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save jobs' }))
    expect(onSave).toHaveBeenCalledWith([
      { id: 'j1', name: 'Nightly', prompt: 'Summarize', everyMinutes: 1440, enabled: true },
      { name: 'Weekly', prompt: 'Report', everyMinutes: 1440, schedules: [{ type: 'daily', hour: 9, minute: 0 }], enabled: true },
    ])
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('keeps an interval job as it is, and moves it onto the Builder on request', () => {
    const onSave = vi.fn(() => Promise.resolve())
    render(<JobsDialog manager={managerFixture({ jobs: [existing] })} open onOpenChange={vi.fn()} onSave={onSave} />)
    expect(document.querySelector('[data-slot="manager-job-interval"]')?.textContent).toContain('counted from its last run')
    fireEvent.click(screen.getByRole('button', { name: 'Set a schedule' }))
    expect(document.querySelector('[data-slot="schedule-editor"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save jobs' }))
    expect(onSave).toHaveBeenCalledWith([{ id: 'j1', name: 'Nightly', prompt: 'Summarize', everyMinutes: 1440, schedules: [{ type: 'daily', hour: 9, minute: 0 }], enabled: true }])
  })

  it('edits an interval job as an interval, and switches a scheduled job back to one', () => {
    const onSave = vi.fn(() => Promise.resolve())
    const scheduled = { ...existing, id: 'j2', name: 'Weekly', schedules: [{ type: 'cron' as const, expr: '0 9 * * 1' }], timeZone: 'Asia/Tokyo' }
    render(<JobsDialog manager={managerFixture({ jobs: [existing, scheduled] })} open onOpenChange={vi.fn()} onSave={onSave} />)
    const stepper = screen.getByLabelText('Job interval in minutes')
    fireEvent.change(stepper, { target: { value: '90' } })
    fireEvent.blur(stepper)
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    expect(screen.queryByRole('button', { name: 'Use an interval instead' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Cron & time zone/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Use an interval instead' }))
    expect(screen.getAllByLabelText('Job interval in minutes')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Save jobs' }))
    expect(onSave).toHaveBeenCalledWith([
      { id: 'j1', name: 'Nightly', prompt: 'Summarize', everyMinutes: 90, enabled: true },
      { id: 'j2', name: 'Weekly', prompt: 'Summarize', everyMinutes: 1440, enabled: true },
    ])
  })

  it('shows a scheduled job as its sentence and saves the pinned zone', () => {
    const onSave = vi.fn(() => Promise.resolve())
    const scheduled = { ...existing, schedules: [{ type: 'cron' as const, expr: '0 9 L * *' }], timeZone: 'Asia/Tokyo' }
    render(<JobsDialog manager={managerFixture({ jobs: [scheduled] })} open onOpenChange={vi.fn()} onSave={onSave} />)
    expect(document.querySelector('[data-slot="manager-job-when"]')?.textContent).toContain('On the last day of every month at 09:00 (Asia/Tokyo)')
    fireEvent.click(screen.getByRole('button', { name: 'Save jobs' }))
    expect(onSave).toHaveBeenCalledWith([{ id: 'j1', name: 'Nightly', prompt: 'Summarize', everyMinutes: 1440, schedules: [{ type: 'cron', expr: '0 9 L * *' }], timeZone: 'Asia/Tokyo', enabled: true }])
  })

  it('reuses schedule validation when typing job names and prompts', () => {
    const validate = vi.mocked(scheduleTimingIssue)
    validate.mockClear()
    const scheduled = { ...existing, schedules: [{ type: 'daily' as const, hour: 9 }], timeZone: 'UTC' }
    render(<JobsDialog manager={managerFixture({ jobs: [scheduled, { ...scheduled, id: 'j2' }] })} open onOpenChange={vi.fn()} onSave={vi.fn()} />)
    expect(validate).toHaveBeenCalledTimes(2)
    fireEvent.change(screen.getAllByLabelText('Job name')[0]!, { target: { value: 'Morning check' } })
    fireEvent.change(screen.getAllByLabelText('Job prompt')[1]!, { target: { value: 'Check the queue' } })
    expect(validate).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getAllByRole('button', { name: 'Change' })[0]!)
    fireEvent.click(screen.getByRole('button', { name: /Cron & time zone/ }))
    validate.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Use an interval instead' }))
    expect(validate).toHaveBeenCalledTimes(1)
  })

  it('removes a job', () => {
    const onSave = vi.fn(() => Promise.resolve())
    render(<JobsDialog manager={managerFixture({ jobs: [existing] })} open onOpenChange={vi.fn()} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove job' }))
    expect(screen.getByText('No jobs yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save jobs' }))
    expect(onSave).toHaveBeenCalledWith([])
  })

  it('stays open on a refused save', async () => {
    const onOpenChange = vi.fn()
    render(<JobsDialog manager={managerFixture()} open onOpenChange={onOpenChange} onSave={() => Promise.reject(new Error('no'))} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save jobs' }))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save jobs' }) as HTMLButtonElement).disabled).toBe(false))
    expect(onOpenChange).not.toHaveBeenCalled()
  })
})


describe('PersonaDialog', () => {
  it('saves a chosen mascot without changing its instructions or legacy avatar', async () => {
    const onSave = vi.fn(() => Promise.resolve())
    const manager = managerFixture({ avatar: 7, instructions: 'Review safely' })
    render(<PersonaDialog manager={manager} open onOpenChange={vi.fn()} onSave={onSave} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Reviewer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave).toHaveBeenCalledWith({ name: manager.name, instructions: 'Review safely', avatar: 7, mascot: 'reviewer' })
  })

  it('keeps an existing avatar when no mascot was selected', () => {
    const onSave = vi.fn(() => Promise.resolve())
    const manager = managerFixture({ avatar: 7 })
    render(<PersonaDialog manager={manager} open onOpenChange={vi.fn()} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave).toHaveBeenCalledWith({ name: manager.name, instructions: manager.instructions, avatar: 7 })
  })
})

describe('PersonaDialog on a phone', () => {
  it('keeps Save out of the scrolling body and the name first', () => {
    render(<PersonaDialog manager={managerFixture({ mascot: 'scout' })} open onOpenChange={() => {}} onSave={() => Promise.resolve()} />)
    const save = screen.getByRole('button', { name: 'Save' })
    const name = screen.getByRole('textbox', { name: 'Name' })
    const body = name.closest('.overflow-y-auto')
    expect(body).not.toBeNull()
    expect(body!.contains(save)).toBe(false)
    expect(body!.firstElementChild!.contains(name)).toBe(true)
    expect(body!.contains(screen.getByRole('textbox', { name: 'Instructions' }))).toBe(true)
  })

  it('opens as the approval sheet: pinned to the bottom below md, above the keyboard', () => {
    render(<PersonaDialog manager={managerFixture({ mascot: 'scout' })} open onOpenChange={() => {}} onSave={() => Promise.resolve()} />)
    const sheet = screen.getByRole('dialog')
    expect(sheet.dataset.slot).toBe('manager-persona-sheet')
    for (const token of ['max-md:bottom-[var(--kb,0px)]', 'max-md:rounded-b-none', 'max-md:data-[state=open]:slide-in-from-bottom', 'grid-rows-[auto_minmax(0,1fr)_auto]']) {
      expect(sheet.className).toContain(token)
    }
    expect(screen.getByRole('button', { name: 'Save' }).className).toContain('h-11')
  })

  function stubTouch(touch: boolean) {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: touch && query === TOUCH_PRIMARY_QUERY, media: query, addEventListener() {}, removeEventListener() {},
    }))
  }

  it('does not focus Name on a touch-primary device, so no keyboard covers the form', async () => {
    stubTouch(true)
    try {
      render(<PersonaDialog manager={managerFixture({ mascot: 'scout' })} open onOpenChange={() => {}} onSave={() => Promise.resolve()} />)
      const dialog = await screen.findByRole('dialog')
      await waitFor(() => expect(document.activeElement).toBe(dialog))
      expect(document.activeElement).not.toBe(screen.getByRole('textbox', { name: 'Name' }))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('still focuses Name with a mouse', async () => {
    stubTouch(false)
    try {
      render(<PersonaDialog manager={managerFixture({ mascot: 'scout' })} open onOpenChange={() => {}} onSave={() => Promise.resolve()} />)
      const name = screen.getByRole('textbox', { name: 'Name' })
      await waitFor(() => expect(document.activeElement).toBe(name))
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('ManagerSettings', () => {
  it('draws its actions as the same quiet rows as the pickers', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ManagerSettings manager={managerFixture()} onPatch={vi.fn()} /></QueryClientProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Manager settings' }))
    const picker = await screen.findByRole('button', { name: 'Watch check cadence' })
    expect(screen.getByRole('switch', { name: 'Cancel or switch any task' })).toBeTruthy()
    expect(screen.getByText('Cancel or switch any task').title).toContain('another vendor or use another account’s quota')
    const rows = ['Persona…', 'Jobs…', 'Connectors…', 'Check now', 'Delete…'].map((name) => screen.getByRole('button', { name }))
    for (const row of rows) {
      expect(row.dataset.slot).toBe('manager-menu-row')
      for (const token of ['min-h-8', 'pointer-coarse:min-h-11', 'px-1.5', 'text-sm', 'w-full']) expect(row.className).toContain(token)
      expect(row.querySelector('svg')).not.toBeNull()
    }
    expect(picker.className.split(' ').filter((token) => !rows[0]!.className.includes(token))).toEqual([])
  })

  it.each([
    ['Persona…', 'Cancel'],
    ['Jobs…', 'Cancel'],
    ['Delete…', 'Cancel'],
    ['Persona…', 'Escape'],
    ['Jobs…', 'Escape'],
    ['Delete…', 'Escape'],
  ])('returns focus to the settings button when %s closes on %s', async (item, how) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ManagerSettings manager={managerFixture()} onPatch={vi.fn()} /></QueryClientProvider>)
    const trigger = screen.getByRole('button', { name: 'Manager settings' })
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByRole('button', { name: item }))
    const dialog = await screen.findByRole(item === 'Delete…' ? 'alertdialog' : 'dialog')
    if (how === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' })
    else fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole(item === 'Delete…' ? 'alertdialog' : 'dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('counts granted connectors and opens their dialog', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const manager = managerFixture({ connectors: { a: { level: 'read' }, b: { level: 'off', tools: { t: 'deny' } } } })
      render(<QueryClientProvider client={client}><ManagerSettings manager={manager} onPatch={vi.fn()} /></QueryClientProvider>)
      fireEvent.click(screen.getByRole('button', { name: 'Manager settings' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Connectors (1)…' }))
      expect(await screen.findByRole('dialog', { name: 'Connectors' })).toBeTruthy()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
