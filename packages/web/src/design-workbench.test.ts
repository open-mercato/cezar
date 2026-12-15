import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { addressCommand, addressQuery, isNavigation, parseAddress, shellQuote } from '../design/address'
import { cloneItem, getAt, setAt } from '../design/controls-panel'
import { applyDataPatch, applyMergePatch, diffDataPatch, diffMergePatch, parsePatch, patchPaths } from '../design/patch'
import { activeOption, formFromJsonSchema, formFromZod, schemaIssue } from '../design/schema-form'
import { scenarioSnippet, tsLiteral } from '../design/snippet'
import { fuzzyMatch } from '../design/switcher'

describe('design merge patches', () => {
  const base = { mergeState: { isDraft: false, checks: [{ name: 'ci', state: 'SUCCESS' }] }, title: 'x', note: 'keep' }

  it('round-trips a diff through apply, replacing arrays whole and deleting removed keys', () => {
    const edited = { mergeState: { isDraft: true, checks: [{ name: 'ci', state: 'FAILURE' }] }, title: 'x' }
    const patch = diffMergePatch(base, edited)
    expect(patch).toEqual({ mergeState: { isDraft: true, checks: [{ name: 'ci', state: 'FAILURE' }] }, note: null })
    expect(applyMergePatch(base, patch)).toEqual(edited)
    expect(base.mergeState.isDraft).toBe(false)
    expect(diffMergePatch(base, structuredClone(base))).toBeUndefined()
  })

  it('falls back to a whole-data $data edit when a value or the data becomes null, since null means delete', () => {
    const nested = diffDataPatch({ a: { b: 1 }, c: 2 }, { a: null, c: 2 })
    expect(nested).toEqual({ $data: { a: null, c: 2 } })
    expect(applyDataPatch({ a: { b: 1 }, c: 2 }, nested!)).toEqual({ a: null, c: 2 })
    expect(patchPaths(nested)).toEqual(['(all data)'])

    const toNull = diffDataPatch({ a: 1 }, null)
    expect(applyDataPatch({ a: 1 }, toNull!)).toBeNull()
    const fromNull = diffDataPatch(null, { a: 1 })
    expect(applyDataPatch(null, fromNull!)).toEqual({ a: 1 })

    expect(diffDataPatch({ a: { b: 1 } }, { a: { b: 2 } })).toEqual({ a: { b: 2 } })
    expect(diffDataPatch({ a: 1 }, { a: 1 })).toBeUndefined()
  })

  it('lists dotted paths and parses only JSON objects', () => {
    expect(patchPaths({ mergeState: { isDraft: true }, note: null })).toEqual(['mergeState.isDraft', 'note'])
    expect(parsePatch('{"a":1}').patch).toEqual({ a: 1 })
    expect(parsePatch('[1]').error).toBeTruthy()
    expect(parsePatch('{nope').error).toBeTruthy()
    expect(parsePatch(null)).toEqual({})
  })
})

describe('design address', () => {
  it('parses and rebuilds the URL, including the patch', () => {
    const search = '?component=GithubMergeBox&scenario=ready&themes=dark,light&widths=375,768&patch=%7B%22a%22%3A1%7D'
    const address = parseAddress(search)
    expect(address).toEqual({ component: 'GithubMergeBox', scenario: 'ready', themes: ['dark', 'light'], widths: [375, 768], patch: { a: 1 } })
    expect(parseAddress(`?${addressQuery(address)}`)).toEqual(address)
    expect(parseAddress('?themes=sepia&widths=-1,abc&patch=nope')).toEqual({})
  })

  it('carries a stacked group in the URL, as navigation, and as --group in the command', () => {
    const address = parseAddress('?component=SampleBox&scenario=all&group=loading-errors')
    expect(address).toEqual({ component: 'SampleBox', scenario: 'all', group: 'loading-errors' })
    expect(parseAddress(`?${addressQuery(address)}`)).toEqual(address)
    expect(isNavigation({ component: 'SampleBox', scenario: 'all' }, address)).toBe(true)
    expect(addressCommand(address)).toBe('npm run design -- SampleBox --group loading-errors')
  })

  it('treats only component, scenario or group changes as navigation', () => {
    const at = { component: 'A', scenario: 'ready' }
    expect(isNavigation(at, { ...at, widths: [375] })).toBe(false)
    expect(isNavigation(at, { ...at, patch: { x: 1 } })).toBe(false)
    expect(isNavigation(at, { component: 'a', scenario: 'ready' })).toBe(false)
    expect(isNavigation(at, { ...at, scenario: 'error' })).toBe(true)
    expect(isNavigation(at, { component: 'B', scenario: 'ready' })).toBe(true)
  })

  it('prints the headless command that reproduces an address, shell-quoting the patch', () => {
    expect(addressCommand({ component: 'GithubMergeBox', scenario: 'ready', patch: { note: "it's" }, widths: [375] }, { sheet: 'out.png' })).toBe(
      `npm run design -- GithubMergeBox --scenario ready --patch '{"note":"it'\\''s"}' --widths 375 --sheet out.png`,
    )
    expect(addressCommand({ component: 'X', scenario: 'all' })).toBe('npm run design -- X')
  })

  it('shell-quotes every value it interpolates', () => {
    expect(shellQuote('GithubMergeBox')).toBe('GithubMergeBox')
    expect(shellQuote('shots/a-1.png')).toBe('shots/a-1.png')
    expect(shellQuote('a b')).toBe("'a b'")
    expect(shellQuote('375,768')).toBe('375,768')
    expect(addressCommand({ component: 'Box', themes: ['dark', 'light'], widths: [375, 768] })).toBe('npm run design -- Box --themes dark,light --widths 375,768')
    expect(shellQuote("x; rm -rf ~ 'y'")).toBe(`'x; rm -rf ~ '\\''y'\\'''`)
    expect(addressCommand({ component: 'Box$(id)', scenario: 'has space' }, { sheet: 'my sheet.png' })).toBe(
      "npm run design -- 'Box$(id)' --scenario 'has space' --sheet 'my sheet.png'",
    )
  })
})

describe('design controls from a zod schema', () => {
  const schema = z
    .discriminatedUnion('available', [
      z.object({ available: z.literal(true), state: z.enum(['open', 'closed']), body: z.string(), count: z.number().int(), tags: z.array(z.string()) }),
      z.object({ available: z.literal(false), reason: z.string() }),
    ])
    .nullable()

  it('turns a nullable discriminated union into labelled options with a null choice', () => {
    const node = formFromZod(schema)
    expect(node.kind).toBe('union')
    if (node.kind !== 'union') return
    expect(node.options.map((o) => o.label)).toEqual(['available: true', 'available: false', 'null'])
    expect(activeOption(node, null)).toBe(2)
    expect(activeOption(node, { available: false, reason: 'x' })).toBe(1)
    const ready = node.options[0]!.node
    expect(ready.kind).toBe('object')
    if (ready.kind !== 'object') return
    const kinds = Object.fromEntries(ready.fields.map((f) => [f.key, f.node]))
    expect(kinds.state).toEqual({ kind: 'enum', values: ['open', 'closed'] })
    expect(kinds.body).toEqual({ kind: 'string', long: true })
    expect(kinds.count).toEqual({ kind: 'number', integer: true })
    expect(kinds.tags?.kind).toBe('array')
  })

  it('handles multi-type and null-only JSON Schema types without recursing forever', () => {
    expect(formFromJsonSchema({ type: ['null'] })).toEqual({ kind: 'enum', values: [null] })
    const multi = formFromJsonSchema({ type: ['string', 'number'] })
    expect(multi.kind).toBe('union')
    if (multi.kind === 'union') expect(multi.options.map((o) => o.node.kind)).toEqual(['string', 'number'])
    const nullable = formFromJsonSchema({ type: ['string', 'number', 'null'] })
    expect(nullable.kind).toBe('union')
    if (nullable.kind === 'union') {
      expect(nullable.options).toHaveLength(3)
      expect(activeOption(nullable, null)).toBe(2)
      expect(activeOption(nullable, 3)).toBe(1)
    }
  })

  it('reports the first schema issue as a path and message', () => {
    expect(schemaIssue(schema, null)).toBeUndefined()
    expect(schemaIssue(z.object({ n: z.number() }), { n: 'x' })).toMatch(/^n: /)
  })

  it('edits nested values immutably and clones list items with unique keys', () => {
    const value = { a: { b: [{ name: 'typecheck' }] } }
    const next = setAt(value, ['a', 'b', 0, 'name'], 'lint') as typeof value
    expect(getAt(next, ['a', 'b', 0, 'name'])).toBe('lint')
    expect(value.a.b[0]!.name).toBe('typecheck')
    expect(setAt({ a: 1, b: 2 }, ['a'], undefined)).toEqual({ b: 2 })
    const list = [{ name: 'typecheck' }, { name: 'typecheck-2' }]
    expect(cloneItem(list[1], list)).toEqual({ name: 'typecheck-3' })
  })
})

describe('design snippets and search', () => {
  it('prints a data scenario in the house style', () => {
    expect(tsLiteral({ a: "it's", 'b-c': [1, null] })).toBe(`{ a: 'it\\'s', 'b-c': [1, null] }`)
    expect(scenarioSnippet({ id: 'draft', label: 'Draft', data: { isDraft: true } })).toBe(
      "    {\n      id: 'draft',\n      label: 'Draft',\n      data: { isDraft: true },\n    },",
    )
  })

  it('ranks substring hits ahead of scattered subsequence hits', () => {
    expect(fuzzyMatch('merge', 'GithubMergeBox')?.score).toBe(6)
    expect(fuzzyMatch('gmb', 'GithubMergeBox')!.score).toBeGreaterThanOrEqual(100)
    expect(fuzzyMatch('zzz', 'GithubMergeBox')).toBeNull()
  })
})
