import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/api/client'
import { toast } from '@/components/ui/toaster'
import { queueRaceToast } from './use-start-run-now'

vi.mock('@/components/ui/toaster', () => ({ toast: vi.fn() }))

describe('queueRaceToast', () => {
  beforeEach(() => vi.mocked(toast).mockClear())

  it('refreshes and marks a 409 expected, so it is not reported as a crash', () => {
    const refresh = vi.fn()
    queueRaceToast(new ApiError(409, 'run is not queued'), refresh)
    expect(refresh).toHaveBeenCalledOnce()
    expect(toast).toHaveBeenCalledWith('run is not queued', { tone: 'danger', expected: true })
  })

  it('keeps a real failure reported', () => {
    const refresh = vi.fn()
    queueRaceToast(new ApiError(500, 'boom'), refresh)
    expect(refresh).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('boom', { tone: 'danger' })
  })
})
