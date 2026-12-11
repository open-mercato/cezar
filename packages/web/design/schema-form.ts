import { z } from 'zod'

/**
 * A control tree derived from a scenario module's zod schema through `z.toJSONSchema`, so the
 * panel needs no TypeScript compiler and no per-component control code.
 */
export type Scalar = string | number | boolean | null

export type FormNode =
  | { kind: 'boolean' }
  | { kind: 'enum'; values: Scalar[] }
  | { kind: 'string'; long: boolean }
  | { kind: 'number'; integer: boolean }
  | { kind: 'object'; fields: Array<{ key: string; node: FormNode; required: boolean }> }
  | { kind: 'array'; item: FormNode }
  | { kind: 'set'; values: string[] }
  | { kind: 'union'; options: Array<{ label: string; node: FormNode; match: (value: unknown) => boolean }> }
  | { kind: 'json' }

type JsonSchema = {
  type?: string | string[]
  enum?: Scalar[]
  const?: Scalar
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  anyOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  maxLength?: number
}

const LONG_KEY = /body|message|reason|summary|why|hunk|description|text/i

export function formFromZod(schema: z.ZodType): FormNode {
  try {
    return formFromJsonSchema(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema)
  } catch {
    return { kind: 'json' }
  }
}

export function formFromJsonSchema(s: JsonSchema, key = ''): FormNode {
  const branches = s.anyOf ?? s.oneOf
  if (branches) return unionNode(branches, key)
  if (s.const !== undefined) return { kind: 'enum', values: [s.const] }
  if (s.enum) return { kind: 'enum', values: [...s.enum] }
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : []
  if (types.length > 1) {
    const rest = types.filter((t) => t !== 'null')
    if (rest.length === 0) return { kind: 'enum', values: [null] }
    const inner = rest.length === 1 ? formFromJsonSchema({ ...s, type: rest[0] }, key) : unionNode(rest.map((t) => ({ ...s, type: t })), key)
    return types.includes('null') ? withNull(inner) : inner
  }
  switch (types[0]) {
    case 'null':
      return { kind: 'enum', values: [null] }
    case 'boolean':
      return { kind: 'boolean' }
    case 'string':
      return { kind: 'string', long: (s.maxLength ?? 0) >= 500 || LONG_KEY.test(key) }
    case 'number':
      return { kind: 'number', integer: false }
    case 'integer':
      return { kind: 'number', integer: true }
    case 'array': {
      const item = s.items ? formFromJsonSchema(s.items, key) : ({ kind: 'json' } as FormNode)
      if (item.kind === 'enum' && item.values.every((v) => typeof v === 'string')) return { kind: 'set', values: item.values as string[] }
      return { kind: 'array', item }
    }
    case 'object': {
      if (!s.properties) return { kind: 'json' }
      const required = new Set(s.required ?? [])
      return {
        kind: 'object',
        fields: Object.entries(s.properties).map(([k, v]) => ({ key: k, node: formFromJsonSchema(v, k), required: required.has(k) })),
      }
    }
    default:
      return { kind: 'json' }
  }
}

function withNull(inner: FormNode): FormNode {
  if (inner.kind === 'enum') return { kind: 'enum', values: [...inner.values, null] }
  if (inner.kind === 'boolean') return { kind: 'enum', values: [true, false, null] }
  const nullOption = { label: 'null', node: { kind: 'enum', values: [null] } as FormNode, match: (v: unknown) => v === null }
  if (inner.kind === 'union') return unionOf([...inner.options, nullOption])
  return unionOf([
    { label: 'null', node: { kind: 'enum', values: [null] }, match: (v) => v === null },
    { label: 'value', node: inner, match: (v) => v !== null },
  ])
}

function unionOf(options: Array<{ label: string; node: FormNode; match: (value: unknown) => boolean }>): FormNode {
  return { kind: 'union', options }
}

function unionNode(branches: JsonSchema[], key: string): FormNode {
  const nodes = branches.map((b) => formFromJsonSchema(b, key))
  // `X | null` stays a single control with a null choice.
  const nullIdx = nodes.findIndex((n) => n.kind === 'enum' && n.values.length === 1 && n.values[0] === null)
  if (nodes.length === 2 && nullIdx >= 0) return withNull(nodes[1 - nullIdx]!)
  // Scalar-only unions collapse into one enum.
  if (nodes.every((n) => n.kind === 'enum')) return { kind: 'enum', values: nodes.flatMap((n) => (n.kind === 'enum' ? n.values : [])) }
  // Flatten nested unions (e.g. a nullable discriminated union) into one segmented choice.
  const options = nodes.flatMap((node, i) =>
    node.kind === 'union' ? node.options : [{ label: branchLabel(branches[i]!, node, i), node, match: branchMatcher(branches[i]!, node) }],
  )
  return unionOf(options)
}

function discriminant(s: JsonSchema): [string, Scalar] | undefined {
  for (const [k, v] of Object.entries(s.properties ?? {})) if (v.const !== undefined) return [k, v.const]
  return undefined
}

function branchLabel(s: JsonSchema, node: FormNode, i: number): string {
  const d = discriminant(s)
  if (d) return `${d[0]}: ${String(d[1])}`
  if (node.kind === 'enum' && node.values.length === 1) return String(node.values[0])
  return Array.isArray(s.type) ? s.type.join('|') : (s.type ?? `option ${i + 1}`)
}

function branchMatcher(s: JsonSchema, node: FormNode): (value: unknown) => boolean {
  const d = discriminant(s)
  if (d) return (v) => typeof v === 'object' && v !== null && (v as Record<string, unknown>)[d[0]] === d[1]
  if (node.kind === 'enum') return (v) => node.values.includes(v as Scalar)
  if (node.kind === 'object') return (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
  if (node.kind === 'array' || node.kind === 'set') return Array.isArray
  if (node.kind === 'string') return (v) => typeof v === 'string'
  if (node.kind === 'number') return (v) => typeof v === 'number'
  if (node.kind === 'boolean') return (v) => typeof v === 'boolean'
  return () => false
}

/** A fresh value for a control that has none yet ("add", a new union branch). */
export function emptyValue(node: FormNode): unknown {
  switch (node.kind) {
    case 'boolean':
      return false
    case 'enum':
      return node.values[0] ?? null
    case 'string':
      return 'text'
    case 'number':
      return 1
    case 'object':
      return Object.fromEntries(node.fields.filter((f) => f.required).map((f) => [f.key, emptyValue(f.node)]))
    case 'array':
    case 'set':
      return []
    case 'union':
      return emptyValue(node.options[0]!.node)
    case 'json':
      return null
  }
}

export function activeOption(node: Extract<FormNode, { kind: 'union' }>, value: unknown): number {
  const i = node.options.findIndex((o) => o.match(value))
  return i >= 0 ? i : 0
}

/** First schema issue as `path: message`, or `undefined` when the value parses. */
export function schemaIssue(schema: z.ZodType, value: unknown): string | undefined {
  const res = schema.safeParse(value)
  if (res.success) return undefined
  const issue = res.error.issues[0]
  if (!issue) return 'invalid'
  return `${issue.path.length ? issue.path.join('.') : '(root)'}: ${issue.message}`
}
