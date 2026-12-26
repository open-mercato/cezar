import { describe, expect, it } from 'vitest'
import { ApiError } from '@/api/client'
import { isExpectedRefusal, isQueueFull, MAX_QUEUED_MESSAGES } from '@/api/expected-refusal'

describe('isExpectedRefusal', () => {
  it('treats a 409 precondition and the queued cap as expected', () => {
    expect(isExpectedRefusal(new ApiError(409, 'run is active — cancel it first'))).toBe(true)
    expect(isExpectedRefusal(new ApiError(400, 'too many queued messages — 20 message limit'))).toBe(true)
  })
  it('keeps real failures reportable', () => {
    expect(isExpectedRefusal(new ApiError(400, 'bad body'))).toBe(false)
    expect(isExpectedRefusal(new ApiError(500, 'boom'))).toBe(false)
    expect(isExpectedRefusal(new Error('x'))).toBe(false)
  })
})

describe('isQueueFull', () => {
  const stack = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i) }))
  it('is full only for a queued run at the cap', () => {
    expect(isQueueFull({ status: 'queued', queuedMessages: stack(MAX_QUEUED_MESSAGES) })).toBe(true)
    expect(isQueueFull({ status: 'queued', queuedMessages: stack(MAX_QUEUED_MESSAGES - 1) })).toBe(false)
    expect(isQueueFull({ status: 'running', queuedMessages: stack(MAX_QUEUED_MESSAGES) })).toBe(false)
    expect(isQueueFull({ status: 'queued' })).toBe(false)
  })
})
