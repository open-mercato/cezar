import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { addressCommand, addressQuery, indexCommand, parseAddress } from '../design/address'
import { categoryOf, DESIGN_TAGS, describeDesignTags, findComponents, tagIssues, topTags } from '../design/catalog'
import { readIndexFilters } from '../design/storage'
import { findScenarioFiles, readScenarioMeta } from '../design/vite.design.config'

const srcDir = resolve(__dirname)

describe('design component tags', () => {
  it('every scenario module declares 2–4 tags from the fixed set, readable from its text', () => {
    const files = findScenarioFiles(srcDir)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const rel = relative(srcDir, file)
      const tags = readScenarioMeta(file).tags
      // Discovery reads the literal, so a computed or missing `tags` fails here.
      expect(tagIssues(tags), `${rel}: add \`tags: [...]\` beside \`component\`, 2–4 of:\n${describeDesignTags()}`).toEqual([])
    }
  })

  it('rejects a missing, unknown or duplicated tag, and fewer than 2 or more than 4', () => {
    expect(tagIssues(undefined)).toHaveLength(1)
    expect(tagIssues([])).toHaveLength(1)
    expect(tagIssues(['card', 'widget'])).toEqual(['unknown tag "widget"'])
    expect(tagIssues(['card', 'card', 'button'])).toEqual(['duplicate tags'])
    expect(tagIssues(['card'])).toEqual(['1 tags: declare 2–4'])
    expect(tagIssues(['card', 'list', 'table', 'header', 'button'])).toEqual(['5 tags: declare 2–4'])
    expect(tagIssues(['card', 'button'])).toEqual([])
    expect(tagIssues(['card', 'list', 'table', 'button'])).toEqual([])
    expect(DESIGN_TAGS).toHaveLength(25)
  })

  const dir = mkdtempSync(join(tmpdir(), 'cez-design-tags-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('reads the module’s tags, not a `tags` key inside a scenario’s data', () => {
    const before = join(dir, 'before.scenarios.tsx')
    writeFileSync(before, `export default defineScenarios({\n  component: 'SampleCard',\n  tags: ['card', 'badge'],\n  scenarios: [{ id: 'ready', label: 'Ready', data: { tags: ['x'] } }],\n})\n`)
    expect(readScenarioMeta(before).tags).toEqual(['card', 'badge'])
    const after = join(dir, 'after.scenarios.tsx')
    writeFileSync(after, `export default defineScenarios({\n  component: 'SampleCard',\n  scenarios: [{ id: 'ready', label: 'Ready', data: { tags: ['x'] } }],\n  tags: ['list'],\n})\n`)
    expect(readScenarioMeta(after).tags).toEqual(['list'])
    const none = join(dir, 'none.scenarios.tsx')
    writeFileSync(none, `export default defineScenarios({\n  component: 'SampleCard',\n  scenarios: [{ id: 'ready', label: 'Ready', data: { tags: ['x'] } }],\n})\n`)
    expect(readScenarioMeta(none).tags).toBeUndefined()
  })

  it('reads tags only inside the defineScenarios call, not from a helper or export after it', () => {
    const trailing = join(dir, 'trailing.scenarios.tsx')
    writeFileSync(trailing, `export default defineScenarios({\n  component: 'SampleCard',\n  scenarios: [{ id: 'ready', label: 'Ready (draft)' }],\n})\nconst helper = { tags: ['dialog'] }\nexport const other = { tags: ['menu'] }\n`)
    expect(readScenarioMeta(trailing).tags).toBeUndefined()
    const noList = join(dir, 'no-list.scenarios.tsx')
    writeFileSync(noList, `export default defineScenarios({ component: 'SampleCard' })\nexport const other = { tags: ['menu'] }\n`)
    expect(readScenarioMeta(noList).tags).toBeUndefined()
  })
})

describe('design component index search', () => {
  const entries = [
    { component: 'MergeBox', file: 'routes/github/merge-box.scenarios.tsx', tags: ['card', 'button', 'status'] },
    { component: 'PrStatusChip', file: 'routes/github/pr-status-chip.scenarios.tsx', tags: ['badge', 'status'] },
    { component: 'NewTaskDialog', file: 'routes/tasks/new-task-dialog.scenarios.tsx', tags: ['dialog', 'form', 'editor'] },
    { component: 'ConfirmDeleteDialog', file: 'routes/settings/confirm-delete-dialog.scenarios.tsx', tags: ['dialog', 'button'] },
    { component: 'CardList', file: 'components/forms/card-list.scenarios.tsx', tags: ['list'] },
  ]
  const names = (hits: ReturnType<typeof findComponents>) => hits.map((h) => h.entry.component)

  it('takes the category from the scenario file’s folder', () => {
    expect(categoryOf('routes/github/merge-box.scenarios.tsx')).toBe('github')
    expect(categoryOf('loose.scenarios.tsx')).toBe('other')
    expect(categoryOf(undefined)).toBe('other')
  })

  it('filters by exact category and every selected tag', () => {
    expect(names(findComponents(entries, { category: 'github' }))).toEqual(['MergeBox', 'PrStatusChip'])
    expect(names(findComponents(entries, { tags: ['dialog'] }))).toEqual(['NewTaskDialog', 'ConfirmDeleteDialog'])
    expect(names(findComponents(entries, { tags: ['dialog', 'button'] }))).toEqual(['ConfirmDeleteDialog'])
    expect(names(findComponents(entries, { category: 'git' }))).toEqual([])
  })

  it('ranks name hits first, then category and tag prefixes, and says why', () => {
    // "card" is a name hit for CardList and a tag hit for MergeBox.
    const card = findComponents(entries, { q: 'card' })
    expect(names(card)).toEqual(['CardList', 'MergeBox'])
    expect(card[1]!.why).toEqual(['card'])
    expect(names(findComponents(entries, { q: 'dia' }))).toEqual(['NewTaskDialog', 'ConfirmDeleteDialog'])
    const github = findComponents(entries, { q: 'github badge' })
    expect(names(github)).toEqual(['PrStatusChip'])
    expect(github[0]!.why).toEqual(['in github', 'badge'])
    expect(names(findComponents(entries, { q: 'zzz' }))).toEqual([])
  })

  it('offers the most used tags first, ties in vocabulary order', () => {
    expect(topTags(entries, 3)).toEqual(['dialog', 'button', 'status'])
  })
})

describe('design index address and CLI', () => {
  it('round-trips the index filters through the URL', () => {
    const address = parseAddress('?q=dia&category=github&tags=card,status')
    expect(address).toEqual({ q: 'dia', category: 'github', tags: ['card', 'status'] })
    expect(parseAddress(`?${addressQuery(address)}`)).toEqual(address)
  })

  it('prints the CLI for the index filters', () => {
    expect(indexCommand({})).toBe('npm run design -- --list')
    expect(indexCommand({ category: 'github', tags: ['card'] })).toBe('npm run design -- --category github --tag card --sheet github-card.png --no-open')
    expect(addressCommand({ tags: ['dialog'] })).toBe('npm run design -- --tag dialog')
    // A category made of characters a file name drops still gets a usable sheet name.
    expect(indexCommand({ category: '__' })).toBe('npm run design -- --category __ --sheet components.png --no-open')
    expect(indexCommand({ category: '@@' })).toBe("npm run design -- --category '@@' --sheet components.png --no-open")
  })

  it('drops unknown tags from the URL and from stored filters', () => {
    expect(parseAddress('?tags=card,widget,card')).toEqual({ tags: ['card'] })
    expect(parseAddress('?tags=widget')).toEqual({})
    localStorage.setItem('cez-design:index-filters:v1', JSON.stringify({ q: 'x', category: 'github', tags: ['card', 'widget', 7, 'card'] }))
    expect(readIndexFilters()).toEqual({ q: 'x', category: 'github', tags: ['card'] })
    localStorage.clear()
  })
})
