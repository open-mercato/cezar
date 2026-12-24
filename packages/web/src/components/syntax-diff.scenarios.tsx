import { defineScenarios } from '../../design/types'
import { SyntaxDiff } from './syntax-diff'

const BEFORE = `// Gate: refuse a task whose changed files touch a locked folder.
import { readFileSync } from 'node:fs'

const LOCKED = ['infra/', 'billing/']
const MAX_FILES = 40

function check(paths: string[]): boolean {
  if (paths.length === 0) return true
  if (paths.length > MAX_FILES) return false
  return !paths.some((p) => LOCKED.some((dir) => p.startsWith(dir)))
}

const input = readFileSync(0, 'utf8').split('\\n')
const ok = check(input)
console.log(ok ? 'pass' : 'fail')
process.exit(ok ? 0 : 1)`

const AFTER = `// Gate: refuse a task whose changed files touch a locked folder.
import { readFileSync } from 'node:fs'

/** Folders nobody edits without a second reviewer. */
const LOCKED = ['infra/', 'billing/', 'auth/keys/']
const MAX_FILES = 40

function check(paths: string[]): boolean {
  if (paths.length === 0) return true
  if (paths.length > MAX_FILES) return false
  return !paths.some((p) => LOCKED.some((dir) => p.startsWith(dir)))
}

const input = readFileSync(0, 'utf8').split('\\n').filter(Boolean)
const ok = check(input)
console.log(ok ? 'pass' : 'fail')
process.exit(ok ? 0 : 1)`

const LONG_BEFORE = Array.from({ length: 40 }, (_, i) => `step_${i + 1}() { echo "widget ${i + 1}"; }`).join('\n')
const LONG_AFTER = LONG_BEFORE.replace('widget 5"', 'gadget 5"').replace('widget 33"', 'gadget 33" # renamed')

const SHELL_BEFORE = `#!/bin/bash
set -e
DAYS=7
find "$CACHE_DIR" -mtime +"$DAYS" -delete`
const SHELL_AFTER = `#!/bin/bash
set -euo pipefail
# Keep a fortnight of caches.
DAYS=14
find "$CACHE_DIR" -type f -mtime +"$DAYS" -delete`

export default defineScenarios({
  component: 'SyntaxDiff',
  tags: ['diff', 'code'],
  widths: [375, 1280],
  scenarios: [
    { id: 'gate-edit', label: 'TypeScript gate edited', group: 'Changed', render: () => <SyntaxDiff before={BEFORE} after={AFTER} lang="typescript" /> },
    { id: 'shell', label: 'Shell script edited', group: 'Changed', render: () => <SyntaxDiff before={SHELL_BEFORE} after={SHELL_AFTER} lang="shellscript" /> },
    { id: 'folded', label: 'Long file, unchanged runs folded', group: 'Changed', render: () => <SyntaxDiff before={LONG_BEFORE} after={LONG_AFTER} lang="shellscript" /> },
    { id: 'new-file', label: 'First version', group: 'Changed', render: () => <SyntaxDiff before="" after={AFTER} lang="typescript" /> },
    { id: 'no-changes', label: 'No changes', group: 'Empty', render: () => <SyntaxDiff before={AFTER} after={AFTER} lang="typescript" /> },
  ],
})
