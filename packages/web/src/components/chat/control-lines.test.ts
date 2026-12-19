import { CONTROL_DIRECTIVES, controlFreePreview, stripControlLines } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { parseChatMessage } from './chat-message-parser'

// item-c466d0: one registry, one parser, every surface. Nothing that starts a line with a
// directive is ever shown as text.
const FOLLOW_UP = 'CEZ:ROUTINE-FOLLOW-UP {"state":"action","key":"sso-21551-rufus-option-a-pr","title":"Open Rufus PR: support token carries user-verified (option A)","evidence":"User chose to do it themselves on 2026-12-08","owner":"user"}'

const SAMPLE: Record<string, string> = {
  'CEZ:ASK': 'CEZ:ASK {"questions":[{"header":"Pick","question":"Which?","options":[{"label":"a"},{"label":"b"}]}]}',
  'CEZ:ASK-CLOSE': 'CEZ:ASK-CLOSE db-choice no longer needed',
  'CEZ:DONE': 'CEZ:DONE',
  'CEZ:MONITORING': 'CEZ:MONITORING',
  'CEZ:VERDICT': 'CEZ:VERDICT approve',
  'CEZ:PR': 'CEZ:PR=2616',
  'CEZ:ISSUE': 'CEZ:ISSUE=45',
  'CEZ:TITLE': 'CEZ:TITLE=fixing control lines',
  'CEZ:REVIEW-RESULT': 'CEZ:REVIEW-RESULT 0e80b566-e879-432c-b6a8-16be37a8746b approve',
  'CEZ:REVIEW-ERROR': 'CEZ:REVIEW-ERROR 0e80b566-e879-432c-b6a8-16be37a8746b timed out',
  'CEZ:NOTIFY': 'CEZ:NOTIFY {"kind":"ready-for-merge","pr":12,"head":"abc1234"}',
  'CEZ:ROUTINE-FOLLOW-UP': FOLLOW_UP,
  'MANAGER:IMPORTANT': 'MANAGER:IMPORTANT',
  'MANAGER:QUIET': 'MANAGER:QUIET',
  PR_NUMBER: 'PR_NUMBER=12',
  ISSUE_NUMBER: 'ISSUE_NUMBER=7',
  PR_URL: 'PR_URL=https://github.com/o/r/pull/12',
}

const parse = (text: string) => parseChatMessage(text)

describe('control lines', () => {
  it('has a rendering sample for every registered directive', () => {
    expect(Object.keys(SAMPLE).sort()).toEqual(CONTROL_DIRECTIVES.map((directive) => directive.name).sort())
  })

  it.each(CONTROL_DIRECTIVES.map((directive) => [directive.name, directive.render] as const))('%s never shows as text (%s)', (name, render) => {
    for (const text of [`Before.\n${SAMPLE[name]}\nAfter.`, `${SAMPLE[name]}\nAfter.`, `Before.\n${SAMPLE[name]}`]) {
      const segments = parse(text)
      const prose = segments.filter((segment) => segment.kind === 'markdown').map((segment) => segment.text).join('\n')
      expect(prose).not.toContain(name)
      expect(prose).toMatch(/Before\.|After\./)
      const notes = segments.filter((segment) => segment.kind === 'note')
      expect(notes.map((note) => note.tone)).toEqual(render === 'note' ? ['follow-up'] : [])
    }
  })

  it('draws the routine follow-up as one calm line, owner "user" as yours', () => {
    expect(parse(`The PR is yours to open.\n${FOLLOW_UP}`)).toEqual([
      { kind: 'markdown', text: 'The PR is yours to open.' },
      { kind: 'note', tone: 'follow-up', text: 'Follow-up: Open Rufus PR: support token carries user-verified (option A) · yours' },
    ])
  })

  it('hides an unknown directive behind a system-note chip, never its text', () => {
    const segments = parse('Before.\nCEZ:SOMETHING-NEW {"secret":"x"}\nMANAGER:LATER\nAfter.')
    expect(segments).toEqual([
      { kind: 'markdown', text: 'Before.' },
      { kind: 'note', tone: 'system', text: 'System note' },
      { kind: 'note', tone: 'system', text: 'System note' },
      { kind: 'markdown', text: 'After.' },
    ])
  })

  it('takes a payload that wraps over several lines, and several directives in one message', () => {
    const wrapped = 'CEZ:ROUTINE-FOLLOW-UP {"state":"action",\n  "key":"k1",\n  "title":"Ship it",\n  "evidence":"seen"}'
    const text = `Top.\n${wrapped}\nMiddle.\n${FOLLOW_UP}\nCEZ:UNKNOWN-THING\nCEZ:DONE`
    expect(parse(text)).toEqual([
      { kind: 'markdown', text: 'Top.' },
      { kind: 'note', tone: 'follow-up', text: 'Follow-up: Ship it' },
      { kind: 'markdown', text: 'Middle.' },
      { kind: 'note', tone: 'follow-up', text: 'Follow-up: Open Rufus PR: support token carries user-verified (option A) · yours' },
      { kind: 'note', tone: 'system', text: 'System note' },
    ])
  })

  it('drops a fence that only wraps directives, keeps one with real code', () => {
    expect(parse(`Done.\n\`\`\`json\n${FOLLOW_UP}\n\`\`\``)).toEqual([
      { kind: 'markdown', text: 'Done.' },
      { kind: 'note', tone: 'follow-up', text: 'Follow-up: Open Rufus PR: support token carries user-verified (option A) · yours' },
    ])
    const code = '```sh\necho hi\nCEZ:DONE\n```'
    expect(parse(code)).toEqual([{ kind: 'markdown', text: code }])
  })

  it('keeps a directive mentioned inside a sentence or inline code', () => {
    const text = 'Routines write `CEZ:ROUTINE-FOLLOW-UP` lines; the CEZ:ASK card is separate.'
    expect(parse(text)).toEqual([{ kind: 'markdown', text }])
  })

  it('does not flash a system chip while a directive is still streaming in', () => {
    expect(parseChatMessage('Working.\nCEZ:ROUTINE-FO', [], [], { streaming: true })).toEqual([{ kind: 'markdown', text: 'Working.' }])
  })

  it('gives previews and notifications prose only', () => {
    expect(controlFreePreview(`${FOLLOW_UP}\nCEZ:MADE-UP x\nAll set.\nMANAGER:IMPORTANT`)).toBe('All set.')
    expect(stripControlLines('Only prose.')).toBe('Only prose.')
  })
})
