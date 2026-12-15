/** JSON merge patch (RFC 7396): how an edited scenario travels in URLs, the CLI and `__cezDesign.set`. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export type MergePatch = { [key: string]: JsonValue }

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function cloneJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

/** Apply `patch` to `target` (non-mutating). A non-object patch replaces the target. */
export function applyMergePatch<T>(target: T, patch: unknown): T {
  if (!isPlainObject(patch)) return cloneJson(patch) as T
  const out: Record<string, unknown> = isPlainObject(target) ? { ...(target as Record<string, unknown>) } : {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key]
    else out[key] = applyMergePatch(out[key], value)
  }
  return out as T
}

/**
 * A patch whose only key is `$data` replaces the scenario's data wholesale: the escape hatch for
 * edits a merge patch cannot express (a value set to `null`, or the data itself becoming `null`).
 */
export const WHOLE_DATA_KEY = '$data'

/** Apply a scenario edit: `{ $data: … }` replaces, anything else merges per RFC 7396. */
export function applyDataPatch<T>(data: T, patch: MergePatch): T {
  if (Object.keys(patch).length === 1 && WHOLE_DATA_KEY in patch) return cloneJson(patch[WHOLE_DATA_KEY]) as T
  return applyMergePatch(data, patch)
}

/** The edit that turns a scenario's `from` data into `to`, or `undefined` when they are equal. */
export function diffDataPatch(from: unknown, to: unknown): MergePatch | undefined {
  const patch = diffMergePatch(from, to)
  if (patch === undefined) return undefined
  if (isPlainObject(patch) && JSON.stringify(applyMergePatch(from, patch)) === JSON.stringify(to)) return patch
  return { [WHOLE_DATA_KEY]: cloneJson(to) as JsonValue }
}

/**
 * The smallest merge patch turning `from` into `to`, or `undefined` when they are equal.
 * Arrays are replaced whole (RFC 7396 has no array diff). A `null` leaf in `to` cannot be
 * expressed as a merge on an object (null means delete); `diffDataPatch` falls back to `$data`.
 */
export function diffMergePatch(from: unknown, to: unknown): JsonValue | undefined {
  if (isPlainObject(from) && isPlainObject(to)) {
    const out: Record<string, JsonValue> = {}
    let changed = false
    for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
      const a = from[key]
      const b = to[key]
      if (b === undefined) {
        if (a !== undefined) {
          out[key] = null
          changed = true
        }
        continue
      }
      if (b === null && a !== null) return cloneJson(to) as JsonValue
      const d = diffMergePatch(a, b)
      if (d !== undefined) {
        out[key] = d
        changed = true
      }
    }
    return changed ? out : undefined
  }
  if (JSON.stringify(from) === JSON.stringify(to)) return undefined
  return to === undefined ? null : (cloneJson(to) as JsonValue)
}

/** Dotted paths a patch touches (`mergeState.isDraft`), for "changed" markers. */
export function patchPaths(patch: unknown, prefix: string[] = []): string[] {
  if (prefix.length === 0 && isPlainObject(patch) && Object.keys(patch).length === 1 && WHOLE_DATA_KEY in patch) return ['(all data)']
  if (!isPlainObject(patch)) return prefix.length ? [prefix.join('.')] : []
  return Object.entries(patch).flatMap(([key, value]) =>
    isPlainObject(value) ? patchPaths(value, [...prefix, key]) : [[...prefix, key].join('.')],
  )
}

/** Parse a `--patch` / `?patch=` value: a JSON object, or an error message. */
export function parsePatch(raw: string | null | undefined): { patch?: MergePatch; error?: string } {
  if (raw === null || raw === undefined || raw.trim() === '') return {}
  try {
    const value: unknown = JSON.parse(raw)
    if (!isPlainObject(value)) return { error: 'patch must be a JSON object (RFC 7396 merge patch)' }
    return { patch: value as MergePatch }
  } catch (error) {
    return { error: `patch is not valid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
}
