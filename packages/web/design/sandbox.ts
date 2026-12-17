/**
 * Browser APIs an opaque-origin page (the Assets sandbox, `file://`) denies, stubbed for design mode
 * only so a component that reaches for them renders and clicks like it does in the cockpit.
 */

type LockMode = 'exclusive' | 'shared'
type LockCallback = (lock: { name: string; mode: LockMode } | null) => unknown
interface LockOptions { mode?: LockMode; ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal }

/**
 * An in-page `navigator.locks`: the sandbox throws on `request`, and a design page never shares a
 * lock with another tab. Shared and exclusive modes, `ifAvailable` and `signal` behave as specified;
 * `steal` is granted at once without aborting the holder.
 */
export function createDesignLocks() {
  const held = new Map<string, { mode: LockMode; count: number }>()
  const queues = new Map<string, Array<{ mode: LockMode; grant: () => void }>>()
  const compatible = (name: string, mode: LockMode) => {
    const lock = held.get(name)
    return !lock || (lock.mode === 'shared' && mode === 'shared')
  }
  // A new request also waits behind queued ones, so an exclusive waiter is not starved.
  const free = (name: string, mode: LockMode) => compatible(name, mode) && !queues.get(name)?.length
  const release = (name: string) => {
    const lock = held.get(name)!
    if (--lock.count === 0) held.delete(name)
    const queue = queues.get(name) ?? []
    while (queue.length && compatible(name, queue[0]!.mode)) queue.shift()!.grant()
    if (!queue.length) queues.delete(name)
  }
  return {
    request(name: string, optionsOrCallback: LockOptions | LockCallback | undefined, maybeCallback?: LockCallback): Promise<unknown> {
      const options = (typeof optionsOrCallback === 'function' ? undefined : optionsOrCallback) ?? {}
      const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback!
      const mode = options.mode ?? 'exclusive'
      const { signal } = options
      // The same refusals as the real API.
      if (mode !== 'exclusive' && mode !== 'shared') return Promise.reject(new TypeError(`'${String(mode)}' is not a valid lock mode.`))
      if (typeof callback !== 'function') return Promise.reject(new TypeError('A lock request needs a callback.'))
      if (String(name).startsWith('-')) return Promise.reject(new DOMException('Lock names starting with "-" are reserved.', 'NotSupportedError'))
      if (options.steal && (mode === 'shared' || options.ifAvailable || signal)) {
        return Promise.reject(new DOMException('steal cannot be combined with a shared mode, ifAvailable or a signal.', 'NotSupportedError'))
      }
      if (options.ifAvailable && signal) return Promise.reject(new DOMException('ifAvailable cannot be combined with a signal.', 'NotSupportedError'))
      const aborted = () => signal?.reason ?? new DOMException('The lock request was aborted.', 'AbortError')
      if (signal?.aborted) return Promise.reject(aborted())
      return new Promise((resolve, reject) => {
        const grant = () => {
          const lock = held.get(name)
          if (lock && !options.steal) lock.count++
          else held.set(name, { mode, count: (lock?.count ?? 0) + 1 })
          Promise.resolve().then(() => callback({ name, mode })).then(resolve, reject).finally(() => release(name))
        }
        if (options.steal || free(name, mode)) return grant()
        if (options.ifAvailable) return void Promise.resolve().then(() => callback(null)).then(resolve, reject)
        const entry = { mode, grant }
        queues.set(name, [...(queues.get(name) ?? []), entry])
        signal?.addEventListener('abort', () => {
          const queue = queues.get(name)
          if (!queue?.includes(entry)) return
          queue.splice(queue.indexOf(entry), 1)
          if (!queue.length) queues.delete(name)
          reject(aborted())
        }, { once: true })
      })
    },
    query: async () => ({
      held: [...held].map(([name, lock]) => ({ name, mode: lock.mode })),
      pending: [...queues].flatMap(([name, queue]) => queue.map((entry) => ({ name, mode: entry.mode }))),
    }),
    /** Names with a held or queued lock (tests: the maps clean up after release). */
    size: () => held.size + queues.size,
  }
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length() {
    return this.map.size
  }
  clear() {
    this.map.clear()
  }
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value))
  }
}

/** Install the stubs on a window: always the Locks API, sessionStorage only when reading it throws. */
export function installSandboxStubs(win: Window = window): void {
  try {
    Object.defineProperty(win.navigator, 'locks', { configurable: true, value: createDesignLocks() })
  } catch {
    // A navigator that refuses the property keeps its own.
  }
  try {
    void win.sessionStorage.length
  } catch {
    try {
      Object.defineProperty(win, 'sessionStorage', { configurable: true, value: new MemoryStorage() })
    } catch {
      // Left as is: every cockpit reader already guards sessionStorage.
    }
  }
}
