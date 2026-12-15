/** Print a JSON-like value as a TypeScript literal in the house style (single quotes, trailing commas). */
export function tsLiteral(value: unknown, indent = 0): string {
  const pad = '  '.repeat(indent)
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (typeof value === 'string') return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n')}'`
  if (typeof value !== 'object') return String(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    if (value.every((v) => v === null || typeof v !== 'object')) {
      const flat = `[${value.map((v) => tsLiteral(v)).join(', ')}]`
      if (flat.length <= 80) return flat
    }
    return `[\n${value.map((v) => `${pad}  ${tsLiteral(v, indent + 1)},`).join('\n')}\n${pad}]`
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined)
  if (entries.length === 0) return '{}'
  const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : tsLiteral(k))
  const flat = `{ ${entries.map(([k, v]) => `${key(k)}: ${tsLiteral(v)}`).join(', ')} }`
  if (flat.length <= 80 && !flat.includes('\n')) return flat
  return `{\n${entries.map(([k, v]) => `${pad}  ${key(k)}: ${tsLiteral(v, indent + 1)},`).join('\n')}\n${pad}}`
}

/** One `scenarios: [ … ]` entry for a data-driven scenario, ready to paste into the module. */
export function scenarioSnippet(opts: { id: string; label: string; data: unknown }): string {
  return `    {\n      id: ${tsLiteral(opts.id)},\n      label: ${tsLiteral(opts.label)},\n      data: ${tsLiteral(opts.data, 3)},\n    },`
}
