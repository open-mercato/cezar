import { afterEach, describe, expect, it, vi } from 'vitest'

import { messageInputSchema } from '@open-mercato/cezar-api-client'

import { ARTIFACT_STEP_NOTE_MAX, localIso, stepUpdatesMessage, type StepUpdate } from './artifact-bridge'
import { PENDING_STEPS_MAX, dropPendingSteps, holdStepReport, readPendingSteps } from './pending-steps'

const AT = localIso(Date.now() - 60_000)
const update = (step: string, extra: Partial<StepUpdate> = {}): StepUpdate => ({ plan: 'p', step, status: 'done', at: AT, ...extra })

afterEach(() => sessionStorage.clear())

describe('pending step updates', () => {
  it('keeps the latest report per step, apart per task and asset, and null withdraws it', () => {
    holdStepReport('t1', 'a.html', update('one'))
    holdStepReport('t1', 'a.html', update('two'))
    holdStepReport('t1', 'a.html', update('one', { status: 'failed', note: 'no mail' }))
    expect(readPendingSteps('t1', 'a.html')).toEqual([update('one', { status: 'failed', note: 'no mail' }), update('two')])
    expect(readPendingSteps('t1', 'b.html')).toEqual([])
    expect(readPendingSteps('t2', 'a.html')).toEqual([])
    holdStepReport('t1', 'a.html', { plan: 'p', step: 'one', status: null })
    expect(readPendingSteps('t1', 'a.html')).toEqual([update('two')])
  })

  it('stamps a report without a time on receipt, and a repeat of it does not move the time', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-29T13:03:12Z') })
    try {
      const report = { plan: 'p', step: 'one', status: 'done' } as const
      const first = localIso(Date.now())
      holdStepReport('t6', 'a.html', report)
      vi.advanceTimersByTime(60_000)
      holdStepReport('t6', 'a.html', report)
      expect(readPendingSteps('t6', 'a.html')).toEqual([{ ...report, at: first }])
      holdStepReport('t6', 'a.html', { ...report, status: 'failed' })
      expect(readPendingSteps('t6', 'a.html')).toEqual([{ ...report, status: 'failed', at: localIso(Date.now()) }])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a step changed while its update was being sent stays held', () => {
    holdStepReport('t3', 'a.html', update('one'))
    holdStepReport('t3', 'a.html', update('two'))
    const sent = readPendingSteps('t3', 'a.html')
    holdStepReport('t3', 'a.html', update('one', { status: 'failed' }))
    dropPendingSteps('t3', 'a.html', sent)
    expect(readPendingSteps('t3', 'a.html')).toEqual([update('one', { status: 'failed' })])
  })

  it('survives a cockpit reload and drops stored entries that do not validate', async () => {
    holdStepReport('t4', 'a.html', update('one'))
    const key = 'cez-asset-steps:t4:a.html'
    const stored = JSON.parse(sessionStorage.getItem(key)!) as unknown[]
    sessionStorage.setItem(key, JSON.stringify([...stored, { plan: 'p', step: 'bad id', status: 'done' }, 7, null]))
    vi.resetModules()
    const reloaded = await import('./pending-steps')
    expect(reloaded.readPendingSteps('t4', 'a.html')).toEqual([update('one')])
  })

  it('stops at the cap, where the longest list still fits one message', () => {
    const id = (n: number) => `${n}`.padEnd(128, 'x')
    const note = '"'.repeat(ARTIFACT_STEP_NOTE_MAX)
    for (let n = 0; n <= PENDING_STEPS_MAX; n += 1) holdStepReport('t5', 'a.html', { plan: id(0), step: id(n), status: 'skipped', note, at: AT })
    const held = readPendingSteps('t5', 'a.html')
    expect(held).toHaveLength(PENDING_STEPS_MAX)
    expect(messageInputSchema.safeParse({ text: stepUpdatesMessage('a.html', held) }).success).toBe(true)
  })
})
