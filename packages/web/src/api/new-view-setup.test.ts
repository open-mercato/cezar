import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./queries', () => ({ useHealth: () => ({ data: undefined }) }))
vi.mock('./client', () => ({ cez: {}, unwrap: vi.fn() }))

import { subscribeSortJobEvents, type SortJob } from './new-view-setup'

class FakeEventSource {
  static instances: FakeEventSource[] = []
  readonly listeners = new Map<string, Set<EventListener>>()
  closed = false
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this)
  }
  addEventListener(type: string, listener: EventListener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(listener)
  }
  removeEventListener(type: string, listener: EventListener) {
    this.listeners.get(type)?.delete(listener)
  }
  close() {
    this.closed = true
  }
  emit(data: string) {
    for (const listener of this.listeners.get('job') ?? []) listener({ data } as MessageEvent<string> as unknown as Event)
  }
}

const job: SortJob = { status: 'running', readUpto: 1, readTotal: 4, parallel: 2, goals: [], recentTitles: [], notes: [] }

describe('subscribeSortJobEvents', () => {
  beforeEach(() => {
    FakeEventSource.instances = []
    vi.stubGlobal('EventSource', FakeEventSource)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shares one EventSource across subscribers and closes it with the last one', () => {
    const a = vi.fn()
    const b = vi.fn()
    const offA = subscribeSortJobEvents(a)
    const offB = subscribeSortJobEvents(b)
    expect(FakeEventSource.instances).toHaveLength(1)
    const source = FakeEventSource.instances[0]!
    source.emit(JSON.stringify(job))
    expect(a).toHaveBeenCalledWith(job)
    expect(b).toHaveBeenCalledWith(job)

    offA()
    offA() // a second unsubscribe is a no-op, never closes the stream under b
    expect(source.closed).toBe(false)
    offB()
    expect(source.closed).toBe(true)

    const offC = subscribeSortJobEvents(vi.fn())
    expect(FakeEventSource.instances).toHaveLength(2)
    offC()
  })

  it('drops frames that are not valid JSON or not a sort job', () => {
    const listener = vi.fn()
    const off = subscribeSortJobEvents(listener)
    const source = FakeEventSource.instances[0]!
    source.emit('{nope')
    source.emit(JSON.stringify({ status: 'bogus' }))
    expect(listener).not.toHaveBeenCalled()
    off()
  })
})
