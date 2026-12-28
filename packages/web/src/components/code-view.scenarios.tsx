import { defineScenarios } from '../../design/types'
import { CodeView } from './code-view'

const GATE_TS = `#!/usr/bin/env -S node --experimental-strip-types
// Gate: refuse a task whose changed files touch a locked folder.
// Reads the changed paths on stdin, one per line, and exits 1 on a hit.
import { readFileSync } from 'node:fs'

/** Folders nobody edits without a second reviewer. */
const LOCKED = ['infra/', 'billing/', 'auth/keys/']
const MAX_FILES = 40

interface Verdict {
  ok: boolean
  reason?: string
}

function check(paths: string[]): Verdict {
  // An empty change set always passes.
  if (paths.length === 0) return { ok: true }
  if (paths.length > MAX_FILES) {
    return { ok: false, reason: \`\${paths.length} files changed, the cap is \${MAX_FILES}\` }
  }
  const hit = paths.find((p) => LOCKED.some((dir) => p.startsWith(dir)))
  return hit ? { ok: false, reason: \`\${hit} is in a locked folder\` } : { ok: true }
}

const input = readFileSync(0, 'utf8').split('\\n').filter(Boolean)
const verdict = check(input)
/* Print one line the cockpit shows next to the gate. */
console.log(verdict.ok ? 'pass' : \`fail: \${verdict.reason}\`)
process.exit(verdict.ok ? 0 : 1)`

const SHELL = `#!/bin/bash
# Nightly: prune build caches older than a week.
set -euo pipefail

CACHE_DIR="\${CACHE_DIR:-$HOME/.cache/widget}"
DAYS=7

if [ ! -d "$CACHE_DIR" ]; then
  echo "nothing to prune" # first run on this machine
  exit 0
fi

find "$CACHE_DIR" -type f -mtime +"$DAYS" -print -delete | wc -l`

const PYTHON = `#!/usr/bin/env python3
"""Summarise a test report into one line."""
import json
import sys


def summary(report: dict) -> str:
    # Count outcomes; skipped tests never fail a gate.
    passed = sum(1 for t in report["tests"] if t["outcome"] == "passed")
    failed = len(report["tests"]) - passed
    return f"{passed} passed, {failed} failed"


if __name__ == "__main__":
    print(summary(json.load(sys.stdin)))`

const LONG_LINE = `// One line well past any screen width, to show wrapping and sideways scrolling.
const MESSAGE = 'The widget pipeline finished its nightly pass over every gadget in the sample catalogue and found nothing to report, so this line keeps going simply to prove that a long string wraps cleanly onto the next line instead of pushing the block wider than the page.'
export default MESSAGE`

const BIG = Array.from({ length: 1600 }, (_, i) => `entry-${String(i + 1).padStart(4, '0')}: widget ${i % 7} -> gadget ${i % 11}`).join('\n')

export default defineScenarios({
  component: 'CodeView',
  tags: ['code', 'button'],
  widths: [375, 1280],
  scenarios: [
    { id: 'gate-ts', label: 'TypeScript gate script', group: 'Highlighted', render: () => <CodeView text={GATE_TS} lang="typescript" /> },
    { id: 'shell', label: 'Shell script', group: 'Highlighted', render: () => <CodeView text={SHELL} lang="shellscript" /> },
    { id: 'python', label: 'Python script', group: 'Highlighted', render: () => <CodeView text={PYTHON} lang="python" /> },
    { id: 'long-line', label: 'Long line, wrapped', group: 'Long content', render: () => <CodeView text={LONG_LINE} lang="typescript" /> },
    { id: 'big-plain', label: 'Big file (1,600 lines, plain)', group: 'Long content', render: () => <CodeView text={BIG} lang="yaml" /> },
    { id: 'unknown', label: 'Unknown language', group: 'Plain', render: () => <CodeView text={'widget=1\ngadget=2'} lang={null} /> },
  ],
})
