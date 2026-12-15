import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { ApiRun, RunEvent } from '@open-mercato/cezar-api-client'
import bashAndScreenshot from '../../../../cezar/src/core/__fixtures__/claude/bash-and-screenshot.expected.json'
import failedAndDenied from '../../../../cezar/src/core/__fixtures__/claude/failed-and-denied.expected.json'
import textTurn from '../../../../cezar/src/core/__fixtures__/claude/text-turn.expected.json'
import thinkingEditWriteTodo from '../../../../cezar/src/core/__fixtures__/claude/thinking-edit-write-todo.expected.json'

import { buildTranscriptRows, mainTranscriptSections } from './session-transcript'
import { liveTurnStart } from './task-thread'
import { reduceThread } from './thread-state'

const fixtures: [string, RunEvent[]][] = [
  ...Object.entries({ bashAndScreenshot, failedAndDenied, textTurn, thinkingEditWriteTodo }).map(([name, events]): [string, RunEvent[]] => [
    name, events.map((event, index) => ({ seq: index + 1, ts: '2026-07-14T12:00:00.000Z', ...event }) as RunEvent),
  ]),
  ...['thread-run', 'subagents-run'].map((name): [string, RunEvent[]] => [
    name, readFileSync(resolve(import.meta.dirname, `../../../e2e/fixtures/${name}.ndjson`), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as RunEvent),
  ]),
]

// Exact reducer and row fingerprints across all prefixes and suffixes. Compared with
// main (48a65d4af), the two recorded runs also carry the owning stepId on each turn.
const baselines: Record<string, string> = {
  bashAndScreenshot: '706adf9b4174ec84f43664719bec12a7d91702f061a07645e1f42e8d247d5193',
  failedAndDenied: 'eaf60948e943cef9419e375eccda330cea8c9b158cc3fbca42daa480c7c1b528',
  textTurn: 'b1c8c2f0853be81c96a86519cd944716fc1f18b48eec712c2ccd1d1d940235ed',
  thinkingEditWriteTodo: '5fafff30bc900441ff7a135bdf1056d877cfdff738924e01b7c34634f4b36f7e',
  'thread-run': 'b4dd71c5fbdb759fdcfeb31d42e3f62c5ff872ff6b42702384e9aeebb32ceadc',
  'subagents-run': '50e61b2d27dc0c78ae405076e5bd4163ae8f3cde46424673bf25ec289a55f1e5',
}

describe('ordinary transcript compatibility', () => {
  it.each(fixtures)('guard: preserves exact turns, rows and clocks for every prefix and suffix of %s', (name, events) => {
    const run = { task: '', startedAt: '2026-07-14T09:00:00.000Z' } as ApiRun
    const digest = createHash('sha256')
    for (const activeTurn of [false, true]) {
      for (let cut = 0; cut <= events.length; cut += 1) {
        for (const window of [events.slice(0, cut), events.slice(cut)]) {
          const thread = reduceThread(window, { activeTurn, runner: 'claude' })
          const rows = buildTranscriptRows(mainTranscriptSections(run, thread), 'ordinary')
          digest.update(JSON.stringify({ thread, rows }))
          const last = thread.turns.at(-1)
          const expected = last === undefined ? run.startedAt
            : last.completed === undefined ? last.startedAt ?? run.startedAt : last.completed.ts ?? run.startedAt
          expect(liveTurnStart(run, thread)).toBe(expected)
        }
      }
    }
    expect(digest.digest('hex')).toBe(baselines[name])
  })
})
