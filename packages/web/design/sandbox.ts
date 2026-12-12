/**
 * Browser APIs an opaque-origin page (the Assets sandbox, `file://`) denies, stubbed for design mode
 * only so a component that reaches for them renders and clicks like it does in the cockpit.
 */

type LockCallback = (lock: { name: string; mode: 'exclusive' | 'shared' } | null) => unknown

/**
 * An in-page `navigator.locks`: the sandbox throws on `request`, and design frames never share a
 * lock with another tab, so a per-name promise chain is the whole contract.
 */
export function createDesignLocks() {
  const tails = new Map<string, Promise<unknown>>()
  return {
    request(name: string, optionsOrCallback: object | LockCallback, maybeCallback?: LockCallback): Promise<unknown> {
      const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback as LockCallback : maybeCallback!
      const mode = typeof optionsOrCallback === 'object' && (optionsOrCallback as { mode?: string }).mode === 'shared' ? 'shared' : 'exclusive'
      const run = (tails.get(name) ?? Promise.resolve()).catch(() => {}).then(() => callback({ name, mode }))
      tails.set(name, run)
      return run
    },
    query: async () => ({ held: [], pending: [] }),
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
