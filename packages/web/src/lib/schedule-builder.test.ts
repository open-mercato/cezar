import { describe, expect, it } from 'vitest'

import type { AutomationSchedule } from '@open-mercato/cezar-api-client'
import {
  compileBuilder,
  cronLinesOf,
  cronTextOf,
  decompile,
  defaultBuilder,
  scheduleForInterval,
  schedulesFromCronText,
  withMode,
} from './schedule-builder'

const base = defaultBuilder()

describe('schedule builder', () => {
  it('stores the legacy shape when one fits', () => {
    expect(base.mode).toBe('daily')
    expect(compileBuilder(base)).toEqual([{ type: 'daily', hour: 9, minute: 0 }])
    expect(compileBuilder({ ...base, days: [1, 2, 3, 4, 5], times: ['07:30'] })).toEqual([{ type: 'weekdays', hour: 7, minute: 30 }])
    expect(compileBuilder({ ...base, mode: 'every', every: 120, window: false, everyDays: [0, 1, 2, 3, 4, 5, 6] })).toEqual([{ type: 'hours', every: 2 }])
  })

  it('keeps one legacy schedule per time when each fits', () => {
    expect(compileBuilder({ ...base, times: ['09:00', '17:30'] })).toEqual([{ type: 'daily', hour: 9, minute: 0 }, { type: 'daily', hour: 17, minute: 30 }])
    expect(compileBuilder({ ...base, days: [1, 3], times: ['09:00', '17:00'] })).toEqual([{ type: 'cron', expr: '0 9,17 * * 1,3' }])
  })

  it('compiles cron for what the legacy shapes cannot hold', () => {
    expect(cronLinesOf({ ...base, times: ['09:00', '17:30'] })).toEqual(['0 9 * * *', '30 17 * * *'])
    expect(cronLinesOf({ ...base, mode: 'monthly', doms: [], lastDay: true, times: ['18:00'] })).toEqual(['0 18 L * *'])
    expect(cronLinesOf({ ...base, mode: 'monthly', doms: [1, 15], lastDay: true, months: [1, 4, 7, 10] })).toEqual(['0 9 1,15,L 1,4,7,10 *'])
    expect(cronLinesOf({ ...base, mode: 'every', every: 15, window: true, from: 9, to: 18 })).toEqual(['*/15 9-17 * * 1-5'])
    expect(cronLinesOf({ ...base, mode: 'every', every: 120, from: 8, to: 19, everyDays: [0, 1, 2, 3, 4, 5, 6] })).toEqual(['0 8-18/2 * * *'])
  })

  it('decompiles what it compiled', () => {
    const states = [
      { ...base, days: [1, 3], times: ['09:00', '17:30'] },
      { ...base, mode: 'daily' as const, times: ['06:00', '12:00', '18:00'] },
      { ...base, mode: 'monthly' as const, doms: [], lastDay: true, times: ['18:00'] },
      { ...base, mode: 'monthly' as const, doms: [1], months: [1, 4, 7, 10] },
      { ...base, mode: 'every' as const, every: 15 },
      { ...base, mode: 'every' as const, every: 240, window: false, everyDays: [0, 1, 2, 3, 4, 5, 6] },
    ]
    for (const state of states) {
      const schedules = compileBuilder(state)
      const back = decompile(schedules)
      expect(back, JSON.stringify(state)).not.toBeNull()
      expect(compileBuilder(back!)).toEqual(schedules)
    }
  })

  it('opens every legacy shape in the builder', () => {
    const legacy: AutomationSchedule[] = [
      { type: 'daily', hour: 4, minute: 0 },
      { type: 'weekdays', hour: 9, minute: 0 },
      { type: 'weekly', day: 5, hour: 16, minute: 0 },
      { type: 'hours', every: 6 },
      { type: 'once', date: '2027-03-01', hour: 23, minute: 0 },
    ]
    for (const schedule of legacy) expect(compileBuilder(decompile([schedule])!)).toEqual([schedule])
  })

  it('opens old weekday schedules and custom weekday lists in Daily', () => {
    expect(decompile([{ type: 'weekdays', hour: 9 }])).toMatchObject({ mode: 'daily', days: [1, 2, 3, 4, 5] })
    expect(decompile([{ type: 'weekly', day: 5, hour: 9 }])).toMatchObject({ mode: 'daily', days: [5] })
    expect(decompile([{ type: 'cron', expr: '0 9 * * 1,3' }])).toMatchObject({ mode: 'daily', days: [1, 3] })
  })

  it('keeps long hour steps and explicit windows in Every', () => {
    for (const every of [8, 12] as const) {
      const saved = [{ type: 'hours', every } satisfies AutomationSchedule]
      const editor = decompile(saved)!
      expect(editor).toMatchObject({ mode: 'every', every: every * 60, window: false })
      expect(compileBuilder(editor)).toEqual(saved)
    }
    const saved = [{ type: 'cron', expr: '0 8-11/3 * * 1-5' } satisfies AutomationSchedule]
    const editor = decompile(saved)!
    expect(editor).toMatchObject({ mode: 'every', every: 180, window: true, from: 8, to: 12, everyDays: [1, 2, 3, 4, 5] })
    expect(compileBuilder(editor)).toEqual(saved)
  })

  it('answers null for a schedule the builder cannot show', () => {
    expect(decompile([{ type: 'cron', expr: '0 9 1 * 1' }])).toBeNull()
    expect(decompile([{ type: 'cron', expr: '7 */2 * * *' }])).toBeNull()
    expect(decompile([])).toBeNull()
  })

  it('round-trips the cron field and names the bad line', () => {
    const schedules = compileBuilder({ ...base, days: [1, 3], times: ['09:00', '17:30'] })
    expect(cronTextOf(schedules)).toBe('0 9 * * 1,3\n30 17 * * 1,3')
    expect(schedulesFromCronText('0 9 * * 1,3\n30 17 * * 1,3')).toEqual({ schedules })
    expect(schedulesFromCronText('0 9 * * *\nnope')).toEqual({ error: expect.stringMatching(/^line 2: /) })
    expect(schedulesFromCronText('  ')).toEqual({ error: 'Add at least one cron line.' })
  })

  it('keeps the time when switching mode and fills a date for once', () => {
    const once = withMode({ ...base, times: ['08:15', '17:00'] }, 'once', '2027-01-05')
    expect(once).toMatchObject({ mode: 'once', date: '2027-01-05', times: ['08:15'] })
    expect(compileBuilder(once)).toEqual([{ type: 'once', date: '2027-01-05', hour: 8, minute: 15 }])
  })

  it('maps an interval job to its nearest schedule', () => {
    expect(scheduleForInterval(15)).toEqual([{ type: 'cron', expr: '*/15 * * * *' }])
    expect(scheduleForInterval(1440)).toEqual([{ type: 'daily', hour: 9, minute: 0 }])
    expect(scheduleForInterval(180)).toEqual([{ type: 'hours', every: 3 }])
  })
})
