/**
 * A small in-memory IndexedDB for tests (jsdom has none): one database, string keys, async
 * callbacks like the real thing. `pauseReads()` holds every `get` until released, which is how a
 * test reproduces "the page reloaded and hydration has not answered yet".
 */
type Handler = ((this: unknown) => void) | null

class FakeRequest<T> {
  result!: T
  error: unknown = null
  onsuccess: Handler = null
  onerror: Handler = null
  onupgradeneeded: Handler = null
}

export interface FakeIndexedDb {
  factory: IDBFactory
  /** Every object store's rows, by store name. */
  stores: Map<string, Map<string, unknown>>
  /** Hold every read until the returned release runs. */
  pauseReads(): () => void
}

const clone = <T,>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T))

export function createFakeIndexedDb(): FakeIndexedDb {
  const stores = new Map<string, Map<string, unknown>>()
  let readGate: Promise<void> | null = null
  const later = (fn: () => void) => setTimeout(fn, 0)
  const succeed = <T,>(request: FakeRequest<T>, result: () => T) => {
    later(() => {
      request.result = result()
      request.onsuccess?.call(request)
    })
    return request
  }
  const objectStore = (name: string) => {
    const rows = stores.get(name)!
    return {
      get: (key: string) => {
        const request = new FakeRequest<unknown>()
        const gate = readGate ?? Promise.resolve()
        void gate.then(() => succeed(request, () => clone(rows.get(key))))
        return request
      },
      put: (value: unknown, key: string) => {
        rows.set(key, clone(value))
        return succeed(new FakeRequest<string>(), () => key)
      },
      delete: (key: string) => {
        rows.delete(key)
        return succeed(new FakeRequest<undefined>(), () => undefined)
      },
      getAllKeys: () => succeed(new FakeRequest<string[]>(), () => [...rows.keys()]),
    }
  }
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => {
      stores.set(name, new Map())
    },
    transaction: (name: string) => ({ objectStore: () => objectStore(name) }),
  }
  const factory = {
    open: () => {
      const request = new FakeRequest<typeof db>()
      later(() => {
        request.result = db
        request.onupgradeneeded?.call(request)
        request.onsuccess?.call(request)
      })
      return request
    },
  }
  return {
    factory: factory as unknown as IDBFactory,
    stores,
    pauseReads: () => {
      let release!: () => void
      readGate = new Promise<void>((resolve) => {
        release = () => {
          readGate = null
          resolve()
        }
      })
      return release
    },
  }
}
