import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { ScheduleEditor, type ScheduleValue } from './schedule-editor'

afterEach(cleanup)
// jsdom has no scrollIntoView; the Select and the zone list call it on open.
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })

/** The cockpit's Select and the zone popover alike: open by label, pick an option by name. */
async function pick(label: string, option: string) {
  fireEvent.click(screen.getByLabelText(label))
  fireEvent.click(await screen.findByRole('option', { name: option }))
  await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
}

// Monday 4 Jan 2027, 08:00Z — 09:00 in Warsaw.
const NOW = Date.UTC(2027, 0, 4, 8, 0)

function Harness({ initial, onValue, allowOnce }: { initial: ScheduleValue; onValue?: (value: ScheduleValue) => void; allowOnce?: boolean }) {
  const [value, setValue] = useState(initial)
  return <ScheduleEditor value={value} machineTimeZone="Europe/Warsaw" now={NOW} allowOnce={allowOnce} onChange={(next) => { setValue(next); onValue?.(next) }} />
}

const sentence = () => document.querySelector('[data-slot="schedule-sentence"]')?.textContent
const runs = () => [...document.querySelectorAll('[data-slot="schedule-run"]')].map((row) => row.textContent ?? '')
const openMachinery = () => fireEvent.click(screen.getByRole('button', { name: /Cron & time zone/ }))

describe('ScheduleEditor', () => {
  it('shows the sentence and the next five runs on top', () => {
    render(<Harness initial={{ schedules: [{ type: 'weekdays', hour: 9, minute: 0 }] }} />)
    expect(sentence()).toBe('Weekdays at 09:00')
    expect(runs()).toHaveLength(5)
    expect(runs()[0]).toContain('Tue 5 Jan, 09:00')
    expect(screen.getByText('Europe/Warsaw · this machine')).not.toBeNull()
  })

  it('selects days and shortcuts in one Daily mode and explains the result', () => {
    const onValue = vi.fn()
    render(<Harness initial={{ schedules: [{ type: 'daily', hour: 9, minute: 0 }] }} onValue={onValue} />)
    const modes = within(screen.getByRole('group', { name: 'Repeat' }))
    expect(modes.getAllByRole('button').map((button) => button.textContent)).toEqual(['Daily', 'Monthly', 'Every…'])
    const days = within(screen.getByRole('group', { name: 'Days of the week' }))
    expect(days.getAllByRole('button', { pressed: true })).toHaveLength(7)
    expect(sentence()).toBe('Every day at 09:00')

    fireEvent.click(screen.getByRole('button', { name: 'weekdays' }))
    expect(sentence()).toBe('Weekdays at 09:00')
    for (const name of ['Tuesday', 'Thursday', 'Friday']) fireEvent.click(days.getByRole('button', { name }))
    expect(sentence()).toBe('Mon, Wed at 09:00')
    expect(onValue).toHaveBeenLastCalledWith({ schedules: [{ type: 'cron', expr: '0 9 * * 1,3' }] })
    expect(modes.getByRole('button', { name: 'Daily', pressed: true })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'weekend' }))
    expect(days.getAllByRole('button', { pressed: true }).map((button) => button.getAttribute('aria-label'))).toEqual(['Saturday', 'Sunday'])
    expect(sentence()).toBe('Weekends at 09:00')
    for (const name of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) fireEvent.click(days.getByRole('button', { name }))
    expect(onValue).toHaveBeenLastCalledWith({ schedules: [{ type: 'daily', hour: 9, minute: 0 }] })
  })

  it('pinning the machine\'s own zone says it is pinned, and clearing it goes back to the machine', async () => {
    const onValue = vi.fn()
    render(<Harness initial={{ schedules: [{ type: 'daily', hour: 9, minute: 0 }] }} onValue={onValue} />)
    openMachinery()
    await pick('Time zone', 'Europe/Warsaw (pinned)')
    expect(onValue).toHaveBeenLastCalledWith({ schedules: [{ type: 'daily', hour: 9, minute: 0 }], timeZone: 'Europe/Warsaw' })
    expect(screen.getByText('Europe/Warsaw time · pinned')).not.toBeNull()
    expect(runs()[0]).not.toContain(' here')
    await pick('Time zone', 'This machine (Europe/Warsaw)')
    expect(onValue).toHaveBeenLastCalledWith({ schedules: [{ type: 'daily', hour: 9, minute: 0 }] })
    expect(screen.getByText('Europe/Warsaw · this machine')).not.toBeNull()
  })

  it('builds the last day of the month, and the preview walks February', () => {
    const onValue = vi.fn()
    render(<Harness initial={{ schedules: [{ type: 'daily', hour: 18, minute: 0 }] }} onValue={onValue} />)
    fireEvent.click(screen.getByRole('button', { name: 'Monthly' }))
    fireEvent.click(screen.getByRole('button', { name: 'Last day' }))
    fireEvent.click(screen.getByRole('button', { name: '1' }))
    expect(onValue).toHaveBeenLastCalledWith({ schedules: [{ type: 'cron', expr: '0 18 L * *' }] })
    expect(sentence()).toBe('On the last day of every month at 18:00')
    expect(runs()[1]).toContain('28 Feb')
  })

  it('edits the same schedule as cron, both ways', async () => {
    const onValue = vi.fn()
    render(<Harness initial={{ schedules: [{ type: 'weekdays', hour: 9, minute: 0 }] }} onValue={onValue} />)
    openMachinery()
    const box = screen.getByLabelText('Cron expressions') as HTMLTextAreaElement
    expect(box.value).toBe('0 9 * * 1-5')
    fireEvent.change(box, { target: { value: '*/15 9-17 * * 1-5' } })
    expect(onValue).toHaveBeenLastCalledWith({ schedules: [{ type: 'cron', expr: '*/15 9-17 * * 1-5' }] })
    expect(screen.getByLabelText('Interval').textContent).toBe('15 minutes')
    await pick('Interval', '30 minutes')
    expect(box.value).toBe('*/30 9-17 * * 1-5')
    fireEvent.change(box, { target: { value: '0 9 * * 1,3' } })
    expect(screen.getByRole('button', { name: 'Daily', pressed: true })).toBeTruthy()
    expect(within(screen.getByRole('group', { name: 'Days of the week' })).getAllByRole('button', { pressed: true }).map((button) => button.getAttribute('aria-label'))).toEqual(['Monday', 'Wednesday'])
    fireEvent.change(box, { target: { value: '0 9 1 1,4,7,10 *' } })
    expect(screen.getByRole('button', { name: 'Monthly', pressed: true })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Apr', pressed: true })).toBeTruthy()
  })

  it('keeps a cron the builder cannot show, and refuses a bad line without emitting', () => {
    const onValue = vi.fn()
    render(<Harness initial={{ schedules: [{ type: 'cron', expr: '0 9 1 * 1' }] }} onValue={onValue} />)
    expect(document.querySelector('[data-slot="schedule-custom"]')).not.toBeNull()
    const box = screen.getByLabelText('Cron expressions')
    fireEvent.change(box, { target: { value: '0 9 * *' } })
    expect(screen.getByRole('alert').textContent).toMatch(/cron needs 5/)
    expect(onValue).not.toHaveBeenCalled()
  })

  it('says why a schedule is refused: too often, or never', () => {
    render(<Harness initial={{ schedules: [{ type: 'cron', expr: '* * * * *' }] }} />)
    expect(screen.getAllByRole('alert')[0]?.textContent).toMatch(/more often than every 5 minutes/)
    cleanup()
    render(<Harness initial={{ schedules: [{ type: 'cron', expr: '0 9 30 2 *' }] }} />)
    expect(screen.getByRole('alert').textContent).toMatch(/never runs/)
    expect(runs()).toHaveLength(0)
  })

  it('pins a time zone and shows the machine time beside each run', async () => {
    const onValue = vi.fn()
    render(<Harness initial={{ schedules: [{ type: 'daily', hour: 9, minute: 0 }] }} onValue={onValue} />)
    openMachinery()
    await pick('Time zone', 'America/New_York')
    expect(onValue).toHaveBeenLastCalledWith({ schedules: [{ type: 'daily', hour: 9, minute: 0 }], timeZone: 'America/New_York' })
    expect(runs()[0]).toContain('15:00 here')
    await pick('Time zone', 'This machine (Europe/Warsaw)')
    expect(onValue).toHaveBeenLastCalledWith({ schedules: [{ type: 'daily', hour: 9, minute: 0 }] })
  })

  it('offers a one-time run in the footer where allowed', () => {
    render(<Harness allowOnce={false} initial={{ schedules: [{ type: 'hours', every: 4 }] }} />)
    openMachinery()
    expect(screen.queryByRole('button', { name: 'Run once instead' })).toBeNull()
    expect(sentence()).toBe('Every 4 hours')
    cleanup()
    const onValue = vi.fn()
    render(<Harness initial={{ schedules: [{ type: 'daily', hour: 9, minute: 0 }] }} onValue={onValue} />)
    openMachinery()
    fireEvent.click(screen.getByRole('button', { name: 'Run once instead' }))
    expect(screen.getByLabelText('Date')).toHaveProperty('value', '2027-01-05')
    expect(onValue).toHaveBeenLastCalledWith({ schedules: [{ type: 'once', date: '2027-01-05', hour: 9, minute: 0 }] })
    fireEvent.click(screen.getByRole('button', { name: 'Daily' }))
    expect(onValue).toHaveBeenLastCalledWith({ schedules: [{ type: 'daily', hour: 9, minute: 0 }] })
  })
})
