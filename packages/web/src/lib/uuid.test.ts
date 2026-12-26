import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from './uuid'

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('randomUUID', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('falls back to getRandomValues when crypto.randomUUID is missing (insecure context)', () => {
    vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) })
    const a = randomUUID()
    expect(a).toMatch(V4)
    expect(randomUUID()).not.toBe(a)
  })

  it('uses the native one when present', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'native' })
    expect(randomUUID()).toBe('native')
  })
})
