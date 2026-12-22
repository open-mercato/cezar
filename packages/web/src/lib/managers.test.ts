import { afterEach, describe, expect, it } from 'vitest'
import type { ManagerMessage } from '@open-mercato/cezar-api-client'

import {
  followedCountRows,
  idleReasonLabel,
  nextWakeLabel,
  liveAuthFailures,
  managerReplyAnnouncement,
  accessLabel,
  managerAttention,
  managersAttention,
  actionConfirms,
  actionTitle,
  clearManagerOrigins,
  cronLabel,
  isManagerPathname,
  managerRowPreview,
  managerMessageTime,
  managerTimeLabel,
  parseManagerCommand,
  parseManagerText,
  managerReferences,
  parseReferenceLink,
  PR_LINK_PREFIX,
  projectsLabel,
  resolveManagerOrigin,
  cardedTasks,
  checkFailureCause,
  everyLabel,
  jobCadenceLabel,
  lastCheckResult,
  managerRailSummary,
  needsYouCount,
  needsYouLabel,
  nextCheckLabel,
  streamingReply,
  turnKindLabel,
  watchingLine,
  inlineReferenceText,
  parseInlineReferences,
} from './managers'
import { assistantMessage, managerFixture, userMessage } from '@/routes/manager/manager-fixtures'

afterEach(clearManagerOrigins)

describe('isManagerPathname', () => {
  it.each([
    ['/manager', true],
    ['/manager/new', true],
    ['/manager/global', true],
    ['/managers', false],
    ['/p/manager', false],
    ['/', false],
  ])('%s → %s', (path, expected) => expect(isManagerPathname(path)).toBe(expected))
})

describe('managerMessageTime', () => {
  const now = new Date(2026, 9, 31, 12, 0)

  it('shows the hour today, and the day with it before that', () => {
    expect(managerMessageTime(new Date(2026, 9, 31, 7, 34).toISOString(), now)).toMatch(/7:34/)
    expect(managerMessageTime(new Date(2026, 9, 31, 7, 34).toISOString(), now)).not.toMatch(/Oct/)
    expect(managerMessageTime(new Date(2026, 9, 30, 23, 5).toISOString(), now)).toMatch(/Oct 30.*11:05|Oct 30.*23:05/)
  })

  it('stays silent on a time it cannot read', () => {
    expect(managerMessageTime('nonsense', now)).toBe('')
  })
})

describe('accessLabel', () => {
  it('names write and read-only, and counts a mix', () => {
    expect(accessLabel(['write', 'write'])).toBe('write')
    expect(accessLabel(['read', 'read'])).toBe('read-only')
    expect(accessLabel(['read', 'write', 'write'])).toBe('1 read-only')
    expect(accessLabel([])).toBe('')
  })
})

describe('managerAttention', () => {
  const counts = (unread: number, pendingActions = 0, pendingQuestions = 0) => ({ unread, pendingActions, pendingQuestions })

  it('tells a waiting approval or question from plain news', () => {
    expect(managerAttention(counts(0))).toBeNull()
    expect(managerAttention(counts(3))).toBe('unread')
    expect(managerAttention(counts(3, 1))).toBe('needs-you')
    expect(managerAttention(counts(0, 0, 1))).toBe('needs-you')
  })

  it('takes the strongest reason across managers', () => {
    expect(managersAttention(undefined)).toBeNull()
    expect(managersAttention([counts(0), counts(2)])).toBe('unread')
    expect(managersAttention([counts(2), counts(0, 1)])).toBe('needs-you')
  })
})

describe('parseManagerText', () => {
  it('links project/N for a connected project, leaving markers, unknown projects and bare numbers alone', () => {
    const named = [{ id: 'fe-1', name: 'frontends' }]
    expect(parseManagerText('Assess frontends/2902 vs 2894, other/5 and [[pr:fe-1/3]]', [], named)).toEqual([
      { kind: 'markdown', text: 'Assess [#2902](#cez-issue/fe-1/2902) vs 2894, other/5 and [#3](#cez-pr/fe-1/3)' },
    ])
  })

  it('keeps a markdown link target intact, but links a parenthesised project/N', () => {
    const named = [{ id: 'fe-1', name: 'frontends' }]
    expect(parseManagerText('[see](frontends/12) or (frontends/2902)', [], named)).toEqual([
      { kind: 'markdown', text: '[see](frontends/12) or ([#2902](#cez-issue/fe-1/2902))' },
    ])
  })

  it('makes a task alone on its line a card, and keeps the text around it', () => {
    expect(parseManagerText('Before\n\n[[task:alpha/run-1]]\n\nAfter')).toEqual([
      { kind: 'markdown', text: 'Before' },
      { kind: 'task', projectId: 'alpha', runId: 'run-1' },
      { kind: 'markdown', text: 'After' },
    ])
  })

  it('takes a bulleted task line as a card and several tokens as several cards', () => {
    expect(parseManagerText('- [[task:a/1]] [[task:b/2]]')).toEqual([
      { kind: 'task', projectId: 'a', runId: '1' },
      { kind: 'task', projectId: 'b', runId: '2' },
    ])
  })

  it('keeps inline references inside their sentence as links', () => {
    const [segment] = parseManagerText('Merged [[pr:alpha/12]] and [[task:beta/r2]] today')
    expect(segment).toEqual({
      kind: 'markdown',
      text: 'Merged [#12](#cez-pr/alpha/12) and [task](#cez-task/beta/r2) today',
    })
  })

  it('follows the block that names a task with its card, once per task', () => {
    const text = 'Started [[task:a/1]] for you.\nStill going.\n\nThat [[task:a/1]] again.\n\n[[task:a/1]]\n\nDone.'
    const kinds = parseManagerText(text).map((segment) => segment.kind)
    expect(kinds).toEqual(['markdown', 'task', 'markdown', 'markdown'])
  })

  it('keeps a list whole and puts its cards after it', () => {
    expect(parseManagerText('- one [[task:a/1]]\n- two [[task:a/2]]\n\nEnd')).toEqual([
      { kind: 'markdown', text: '- one [task](#cez-task/a/1)\n- two [task](#cez-task/a/2)' },
      { kind: 'task', projectId: 'a', runId: '1' },
      { kind: 'task', projectId: 'a', runId: '2' },
      { kind: 'markdown', text: 'End' },
    ])
  })

  it('cards a task the agent started without naming it', () => {
    const started = { summary: 'cez-manager task create --project a "x"', output: '[[task:a/9]]' }
    expect(parseManagerText('On it.', [started]).at(-1)).toEqual({ kind: 'task', projectId: 'a', runId: '9' })
    expect(parseManagerText('On it [[task:a/9]].', [started]).filter((segment) => segment.kind === 'task')).toHaveLength(1)
  })

  it('never cards what other commands printed, or a failed start', () => {
    const pasted = { summary: 'gh pr view 3', output: '[[task:a/9]]' }
    const failed = { summary: 'cez-manager task create "x"', output: '[[task:a/9]]', isError: true }
    expect(parseManagerText('Hi', [pasted, failed]).map((segment) => segment.kind)).toEqual(['markdown'])
  })

  describe('bare references', () => {
    const one = [{ id: 'alpha', repoUrl: 'https://github.com/o/alpha' }]
    const text = (line: string, projects = one) => (parseManagerText(line, [], projects)[0] as { text: string }).text

    it('bubbles #123 against the only connected project, as a PR when the sentence says so', () => {
      expect(text('Q11, #1821: long')).toBe('Q11, [#1821](#cez-issue/alpha/1821): long')
      expect(text('see PR #7')).toBe('see PR [#7](#cez-pr/alpha/7)')
    })

    it('takes the project a token named over guessing', () => {
      expect(text('[[pr:beta/1]] and #2', [])).toBe('[#1](#cez-pr/beta/1) and [#2](#cez-issue/beta/2)')
    })

    it('still bubbles when it cannot tell the repository', () => {
      expect(text('fixes #5', [])).toBe('fixes [#5](#cez-issue/_/5)')
    })

    it('turns a connected repository URL into the bubble and leaves a foreign one', () => {
      expect(text('https://github.com/o/alpha/pull/9')).toBe('[#9](#cez-pr/alpha/9)')
      expect(text('https://github.com/x/y/pull/9')).toBe('https://github.com/x/y/pull/9')
    })

    it('leaves code, links, headings and fragments alone', () => {
      expect(text('run `#12` now')).toBe('run `#12` now')
      expect(text('[#12](https://a.b/c)')).toBe('[#12](https://a.b/c)')
      expect(text('https://a.b/c#12')).toBe('https://a.b/c#12')
      expect(text('&#39; x')).toBe('&#39; x')
    })
  })

  it('leaves fenced code literal', () => {
    const text = '```\n[[task:a/1]]\n```'
    expect(parseManagerText(text)).toEqual([{ kind: 'markdown', text }])
  })

  it('hides a half-streamed token rather than flashing brackets', () => {
    expect(parseManagerText('Working on [[task:alp')).toEqual([{ kind: 'markdown', text: 'Working on' }])
    expect(parseManagerText('Hello [[')).toEqual([{ kind: 'markdown', text: 'Hello' }])
  })

  it('leaves ordinary double brackets alone mid-text', () => {
    expect(parseManagerText('see [[wiki]] page')).toEqual([{ kind: 'markdown', text: 'see [[wiki]] page' }])
  })

  it('round-trips an encoded project id', () => {
    const [segment] = parseManagerText('x [[pr:my%20proj/3]] y')
    const href = /\((#[^)]+)\)/.exec((segment as { text: string }).text)?.[1]
    expect(parseReferenceLink(href, PR_LINK_PREFIX)).toEqual({ projectId: 'my%20proj', id: '3' })
  })

  it('a malformed reference in agent text is a plain link, not a crash', () => {
    expect(parseReferenceLink(`${PR_LINK_PREFIX}%zz/3`, PR_LINK_PREFIX)).toBeNull()
    expect(managerReferences([{ kind: 'markdown', text: '[x](#cez-pr/%zz/3)' }])).toEqual([])
  })
})

describe('parseManagerCommand', () => {
  it('recognizes only a whole-message command', () => {
    expect(parseManagerCommand('/status')?.prompt).toContain('status')
    expect(parseManagerCommand(' /stop ')?.name).toBe('stop')
    expect(parseManagerCommand('/status please')).toBeNull()
    expect(parseManagerCommand('/unknown')).toBeNull()
    expect(parseManagerCommand('status')).toBeNull()
  })

  it('leaves /check and /stop to their routes', () => {
    expect(parseManagerCommand('/check')?.prompt).toBeUndefined()
    expect(parseManagerCommand('/stop')?.prompt).toBeUndefined()
  })
})

describe('labels', () => {
  it('names the cadence', () => {
    expect([0, 15, 60, 240, 1440].map(cronLabel)).toEqual(['Off', '15 min', '1 hour', '4 hours', '1 day'])
  })

  it('names the projects', () => {
    const names = (id: string) => (id === 'a' ? 'Alpha' : undefined)
    expect(projectsLabel('all', names)).toBe('All projects')
    expect(projectsLabel(['a'], names)).toBe('Alpha')
    expect(projectsLabel(['gone'], names)).toBe('gone')
    expect(projectsLabel(['a', 'b'], names)).toBe('2 projects')
  })

  it('walks clock, yesterday, weekday, date', () => {
    const now = new Date(2026, 9, 31, 12, 0)
    expect(managerTimeLabel(new Date(2026, 9, 31, 7, 34).toISOString(), now)).toMatch(/7:34/)
    expect(managerTimeLabel(new Date(2026, 9, 30, 23, 0).toISOString(), now)).toBe('Yesterday')
    expect(managerTimeLabel(new Date(2026, 9, 27, 9, 0).toISOString(), now)).toBe(
      new Date(2026, 9, 27).toLocaleDateString([], { weekday: 'long' }),
    )
    expect(managerTimeLabel(new Date(2026, 8, 1).toISOString(), now)).not.toBe('')
    expect(managerTimeLabel(undefined, now)).toBe('')
    expect(managerTimeLabel('nope', now)).toBe('')
  })

  it('titles an action', () => {
    expect(actionTitle({ type: 'merge-pr', projectId: 'a', number: 3 })).toBe('Merge #3')
    expect(actionTitle({ type: 'enable-automation', projectId: 'a', automationId: 'x', name: 'Nightly' })).toBe(
      'Enable automation Nightly',
    )
  })

  it('leads a row with what waits on the user', () => {
    expect(managerRowPreview(managerFixture({ pendingActions: 2, preview: 'hi' }))).toBe('2 approvals waiting')
    // One open card may hold several questions: it counts answers, not questions.
    expect(managerRowPreview(managerFixture({ pendingQuestions: 1, pendingActions: 1 }))).toBe('Waiting for your answer')
    expect(managerRowPreview(managerFixture({ pendingQuestions: 2 }))).toBe('Waiting for 2 answers')
    expect(managerRowPreview(managerFixture({ preview: 'hi' }))).toBe('hi')
    expect(managerRowPreview(managerFixture({ status: 'working' }))).toBe('Working…')
    expect(managerRowPreview(managerFixture())).toBe('No messages yet')
  })
})

describe('resolveManagerOrigin', () => {
  it('survives the task tabs, whose URLs carry no router state', () => {
    expect(resolveManagerOrigin('r1', null)).toBeUndefined()
    expect(resolveManagerOrigin('r1', { manager: { id: 'g', name: 'Global' } })).toEqual({ id: 'g', name: 'Global' })
    expect(resolveManagerOrigin('r1', null)).toEqual({ id: 'g', name: 'Global' })
    expect(resolveManagerOrigin('r2', null)).toBeUndefined()
  })

  it('ignores malformed state', () => {
    expect(resolveManagerOrigin('r3', { manager: { id: 1 } })).toBeUndefined()
  })
})

describe('actionConfirms', () => {
  it('fails safe: a missing setting, a missing key and any non-false value confirm', () => {
    expect(actionConfirms(undefined, 'merge-pr')).toBe(true)
    expect(actionConfirms({}, 'merge-pr')).toBe(true)
    expect(actionConfirms({ 'merge-pr': true }, 'merge-pr')).toBe(true)
    expect(actionConfirms({ 'merge-pr': 'false' as never }, 'merge-pr')).toBe(true)
  })

  it('confirms an unknown type even when it is stored as off', () => {
    expect(actionConfirms({ 'delete-branch': false }, 'delete-branch')).toBe(true)
  })

  it('skips the step only for the type switched off', () => {
    const setting = { 'add-job': false }
    expect(actionConfirms(setting, 'add-job')).toBe(false)
    expect(actionConfirms(setting, 'merge-pr')).toBe(true)
    expect(actionConfirms(setting, 'enable-automation')).toBe(true)
  })

  it('lets connector calls skip the step like the other known types', () => {
    expect(actionConfirms({ 'connector-call': false }, 'connector-call')).toBe(false)
    expect(actionConfirms(undefined, 'connector-call')).toBe(true)
  })
})

describe('actionTitle', () => {
  it('names a connector call by its server name, else its key', () => {
    const call = { type: 'connector-call', connector: 'claude_ai_Gmail', tool: 'send_message', args: {} } as const
    expect(actionTitle(call)).toBe('claude_ai_Gmail: send_message')
    expect(actionTitle({ ...call, connectorName: 'claude.ai Gmail' })).toBe('claude.ai Gmail: send_message')
  })
})

describe('managerReplyAnnouncement', () => {
  const reply = (over: Record<string, unknown>) =>
    ({ id: 'a', seq: 1, at: '2026-10-31T12:00:00Z', kind: 'assistant', turn: 'chat', streaming: false, commands: [], text: '', ...over }) as Parameters<typeof managerReplyAnnouncement>[1]

  it('says the gist as plain text: no markdown, tokens or code', () => {
    expect(managerReplyAnnouncement('Ops', reply({ text: '## Done\n\nMerged [[pr:p/12]] and started [[task:p/r1]]. See [docs](https://x).\n\n```ts\nconst a = 1\n```' })))
      .toBe('Ops replied: Done Merged #12 and started a task. See docs. code')
  })

  it('cuts a long reply at a word', () => {
    const said = managerReplyAnnouncement('Ops', reply({ text: 'word '.repeat(100) }))
    expect(said.length).toBeLessThan(230)
    expect(said.endsWith('word…')).toBe(true)
  })

  it('names a failure, a stop and open questions', () => {
    expect(managerReplyAnnouncement('Ops', reply({ error: 'Boom' }))).toBe('Ops failed: Boom')
    expect(managerReplyAnnouncement('Ops', reply({ text: '', stopped: true }))).toBe('Ops replied. Response stopped.')
    const ask = { questions: [{ header: 'A', question: 'A?', options: [] }, { header: 'B', question: 'B?', options: [] }] }
    expect(managerReplyAnnouncement('Ops', reply({ text: 'Two things.', ask }))).toBe('Ops replied: Two things. 2 questions for you.')
  })
})

describe('the screen around the chat', () => {
  const now = new Date('2026-10-31T09:00:00.000Z')

  it('counts and words what needs the user', () => {
    expect(needsYouCount(managerFixture({ pendingActions: 2, pendingQuestions: 1 }))).toBe(3)
    expect(needsYouLabel(managerFixture({ pendingActions: 2, pendingQuestions: 1 }))).toBe('2 approvals · 1 question')
    expect(needsYouLabel(managerFixture({ pendingActions: 1 }))).toBe('1 approval')
    expect(needsYouLabel(managerFixture({ pendingQuestions: 2 }))).toBe('2 questions')
    expect(needsYouLabel(managerFixture())).toBe('')
  })

  it('maps a failed check to a cause the card can say, and offers another account only when that helps', () => {
    expect(checkFailureCause('claude CLI exited with code 1')).toMatchObject({ kind: 'exit', switchAccount: false })
    expect(checkFailureCause('claude CLI exited with code 1').sentence).toContain('exited with code 1')
    expect(checkFailureCause('You have hit your usage limit until 14:00 · claude CLI exit 1')).toMatchObject({ kind: 'usage', switchAccount: true })
    expect(checkFailureCause('Not logged in. Run claude login')).toMatchObject({ kind: 'auth', switchAccount: true })
    expect(checkFailureCause('fetch failed: ECONNREFUSED 127.0.0.1:443')).toMatchObject({ kind: 'network', switchAccount: false })
    expect(checkFailureCause('something odd')).toMatchObject({ kind: 'unknown', switchAccount: false })
  })

  it('says what a turn works on', () => {
    expect(turnKindLabel(undefined)).toBe('')
    expect(turnKindLabel({ turn: 'watch' })).toBe('the watch check')
    expect(turnKindLabel({ turn: 'job', jobName: 'Nightly' })).toBe('the job Nightly')
    expect(turnKindLabel({ turn: 'job' })).toBe('a job')
    expect(turnKindLabel({ turn: 'chat' })).toBe('your message')
    expect(streamingReply([assistantMessage(1, { turn: 'watch', streaming: true }), userMessage(2)])?.turn).toBe('watch')
    expect(streamingReply([assistantMessage(1)])).toBeUndefined()
  })

  it('counts down to the next check', () => {
    expect(nextCheckLabel('2026-10-31T09:09:00.000Z', now)).toBe('in 9 min')
    expect(nextCheckLabel('2026-10-31T08:59:00.000Z', now)).toBe('now')
    expect(nextCheckLabel('2026-10-31T13:00:00.000Z', now)).toBe('in 4 h')
    expect(nextCheckLabel(undefined, now)).toBe('')
    expect(nextCheckLabel('nope', now)).toBe('')
  })

  it('writes the header line from what the manager watches', () => {
    expect(watchingLine({ names: ['cezar', 'om-skills'], access: ['write', 'write'], cronMinutes: 15, nextCheckAt: '2026-10-31T09:09:00.000Z', now }))
      .toBe('Watching cezar, om-skills · write · every 15 min · next check in 9 min')
    expect(watchingLine({ names: ['a', 'b', 'c', 'd'], access: ['write', 'read', 'read', 'read'], cronMinutes: 60, now }))
      .toBe('Watching 4 projects · mixed · every 1 hour')
    expect(watchingLine({ names: ['a'], access: ['read'], cronMinutes: 0, nextCheckAt: '2026-10-31T09:09:00.000Z', now }))
      .toBe('Watching a · read-only · checks off')
    expect(watchingLine({ names: [], access: [], cronMinutes: 15, now })).toBe('Watching nothing yet · every 15 min')
  })

  it('sums the rail footer without claiming a spend it does not have', () => {
    expect(managerRailSummary([managerFixture(), managerFixture({ connectedProjectIds: ['beta', 'gamma'] })])).toBe('2 managers · 3 projects watched')
    expect(managerRailSummary([managerFixture({ connectedProjectIds: ['alpha'] })])).toBe('1 manager · 1 project watched')
  })

  it('names a job cadence', () => {
    expect(everyLabel(15)).toBe('every 15 min')
    expect(everyLabel(60)).toBe('hourly')
    expect(everyLabel(120)).toBe('every 2 hours')
    expect(everyLabel(1440)).toBe('daily')
    expect(jobCadenceLabel({ everyMinutes: 60 })).toBe('hourly')
    expect(jobCadenceLabel({ everyMinutes: 60, schedules: [{ type: 'cron', expr: '30 8 * * 1' }], timeZone: 'Europe/Lisbon' })).toBe('Mondays at 08:30 (Europe/Lisbon)')
  })

  it('lists the tasks the replies carded, newest first and once each', () => {
    expect(cardedTasks([
      assistantMessage(1, { text: '[[task:alpha/one]]' }),
      assistantMessage(2, { text: 'Started [[task:alpha/two]] and [[task:alpha/one]] again.' }),
      assistantMessage(3, { text: '', commands: [{ id: 'c', tool: 'Bash', summary: 'cez-manager task create', output: '[[task:beta/three]]' }] }),
    ])).toEqual([{ projectId: 'beta', runId: 'three' }, { projectId: 'alpha', runId: 'two' }, { projectId: 'alpha', runId: 'one' }])
  })

  it('reads the last check off the transcript only when it can', () => {
    const at = '2026-10-31T09:18:00.000Z'
    expect(lastCheckResult([assistantMessage(2, { turn: 'watch', at: '2026-10-31T09:18:30.000Z' })], at, false)).toBe('reported')
    expect(lastCheckResult([assistantMessage(2, { turn: 'watch', at: '2026-10-31T09:18:30.000Z', error: 'boom' })], at, false)).toBe('failed')
    // A reply from the check before it: not this one.
    expect(lastCheckResult([assistantMessage(2, { turn: 'watch', at: '2026-10-31T09:00:00.000Z' })], at, true)).toBe('quiet')
    expect(lastCheckResult([{ ...userMessage(1), at: '2026-10-31T09:00:00.000Z' }], at, false)).toBe('quiet')
    expect(lastCheckResult([assistantMessage(2, { at: '2026-10-31T09:19:00.000Z' })], at, false)).toBeUndefined()
    expect(lastCheckResult([], at, false)).toBeUndefined()
    expect(lastCheckResult([], undefined, true)).toBeUndefined()
  })
})

describe('parseInlineReferences', () => {
  const projects = [{ id: 'alpha', repoUrl: 'https://github.com/o/alpha' }, { id: 'beta' }]

  it('still chips a number inside markdown link syntax, since card text is plain', () => {
    expect(parseInlineReferences('See [PR #12](https://example.com/pull/12)', [{ id: 'alpha' }])).toEqual([
      { kind: 'text', text: 'See [PR ' },
      { kind: 'pr', projectId: 'alpha', number: 12 },
      { kind: 'text', text: '](https://example.com/pull/12)' },
    ])
  })

  it('splits markers out of plain text', () => {
    expect(parseInlineReferences('Assess [[pr:alpha/2897]] for [[task:beta/run-1]].', projects)).toEqual([
      { kind: 'text', text: 'Assess ' },
      { kind: 'pr', projectId: 'alpha', number: 2897 },
      { kind: 'text', text: ' for ' },
      { kind: 'task', projectId: 'beta', runId: 'run-1' },
      { kind: 'text', text: '.' },
    ])
  })

  it('resolves a bare #N against the project the text names, and leaves plain numbers alone', () => {
    expect(parseInlineReferences('[[issue:beta/3]] then PR #12, not 2896', projects)).toEqual([
      { kind: 'issue', projectId: 'beta', number: 3 },
      { kind: 'text', text: ' then PR ' },
      { kind: 'pr', projectId: 'beta', number: 12 },
      { kind: 'text', text: ', not 2896' },
    ])
  })

  it('reads an approval title "Merge of beta#12" as a pull request: only a PR merges', () => {
    expect(parseInlineReferences('Merge of beta#12', projects)).toEqual([
      { kind: 'text', text: 'Merge of ' },
      { kind: 'pr', projectId: 'beta', number: 12 },
    ])
  })

  it('keeps a bare #N as words when no single project owns it', () => {
    expect(parseInlineReferences('Merge #12?', projects)).toEqual([{ kind: 'text', text: 'Merge #12?' }])
  })

  it('turns a connected GitHub URL into a chip', () => {
    expect(parseInlineReferences('See https://github.com/o/alpha/pull/7', projects)).toEqual([
      { kind: 'text', text: 'See ' },
      { kind: 'pr', projectId: 'alpha', number: 7 },
    ])
  })

  it('falls back to the words for an unknown project or a malformed number', () => {
    expect(parseInlineReferences('[[pr:gone/12]] [[issue:alpha/x1]] [[task:gone/abcdef1234]]', projects)).toEqual([
      { kind: 'text', text: '#12 issue x1 task abcdef12' },
    ])
    expect(inlineReferenceText('Assess [[pr:gone/12]]')).toBe('Assess #12')
  })

  it('resolves project/N and project#N for a connected project, by id or name, and nothing else', () => {
    const named = [{ id: 'fe-1', name: 'frontends' }, { id: 'beta' }]
    expect(parseInlineReferences('Should I assess frontends/2902 and check whether it makes 2894 unnecessary?', named)).toEqual([
      { kind: 'text', text: 'Should I assess ' },
      { kind: 'issue', projectId: 'fe-1', number: 2902 },
      { kind: 'text', text: ' and check whether it makes 2894 unnecessary?' },
    ])
    expect(parseInlineReferences('PR Beta#7', named)).toEqual([{ kind: 'text', text: 'PR ' }, { kind: 'pr', projectId: 'beta', number: 7 }])
    // Unknown projects, paths, URLs and dates stay words.
    for (const text of ['Assess other/2902', 'see src/frontends/2902', 'https://x.dev/frontends/12', 'on 2026/11', 'frontends/2902/files']) {
      expect(parseInlineReferences(text, named)).toEqual([{ kind: 'text', text }])
    }
  })

  it('leaves a name two connected projects share as words, unless an id says which', () => {
    const clones = [{ id: 'fe-1', name: 'frontends' }, { id: 'fe-2', name: 'frontends' }]
    expect(parseInlineReferences('Assess frontends/2902', clones)).toEqual([{ kind: 'text', text: 'Assess frontends/2902' }])
    expect(parseManagerText('Assess frontends/2902', [], clones)).toEqual([{ kind: 'markdown', text: 'Assess frontends/2902' }])
    expect(parseInlineReferences('Assess fe-2/2902', clones)).toEqual([
      { kind: 'text', text: 'Assess ' },
      { kind: 'issue', projectId: 'fe-2', number: 2902 },
    ])
  })
})

describe('liveAuthFailures (spec 2026-11-18-inline-account-reconnect)', () => {
  it('keeps the newest failure per account', () => {
    const failed = (id: string, provider: 'claude' | 'codex', profileId: string): ManagerMessage =>
      ({ id, seq: 0, at: '', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [], error: 'x', authFailure: { provider, profileId } })
    const live = liveAuthFailures([failed('a', 'claude', 'work'), failed('b', 'codex', 'default'), failed('c', 'claude', 'work')])
    expect([...live].sort()).toEqual(['b', 'c'])
  })

  it('a reconnect retires the older failures of that account; watch and job turns never go live', () => {
    const failed = (id: string, turn: 'chat' | 'watch' = 'chat'): ManagerMessage =>
      ({ id, seq: 0, at: '', kind: 'assistant', text: '', turn, streaming: false, commands: [], error: 'x', authFailure: { provider: 'claude', profileId: 'work' } })
    const reconnected: ManagerMessage = { id: 'r', seq: 0, at: '', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [], reconnectedAt: 't', reconnectedFrom: { provider: 'claude', profileId: 'work' } }
    expect([...liveAuthFailures([failed('a'), reconnected])]).toEqual([])
    expect([...liveAuthFailures([failed('a'), reconnected, failed('b')])]).toEqual(['b'])
    expect([...liveAuthFailures([failed('w', 'watch')])]).toEqual([])
  })
})

describe('parseManagerText: a CEZ:ASK line no card was made from (PR 4242)', () => {
  const stored = 'The re-review recommends approving.\n\nCEZ:ASK {"id":"pr-4242-final-post","preview":{"items":[{"body":"Core uses `const` (`\\"apiAlias\\": {\\"type\\": \\"string\\"}`)."}]},"questions":[{"header":"4242 post","question":"Approve [[pr:shop/4242]]?","options":[{"label":"Yes"},{"label":"No"}]}]}'

  it('renders only the stored prose', () => {
    expect(parseManagerText(stored)).toEqual([{ kind: 'markdown', text: 'The re-review recommends approving.' }])
  })

  it('takes a payload wrapped over lines, and keeps prose after it', () => {
    const segments = parseManagerText('Hi.\nCEZ:ASK {"questions":[\n{"header":"A"}]}\nAfter it.')
    expect(segments).toEqual([
      { kind: 'markdown', text: 'Hi.\nAfter it.' },
    ])
  })

  it('leaves a mention in a sentence or fenced code and hides a CEZ:ASK-CLOSE directive', () => {
    expect(parseManagerText('I wrote CEZ:ASK {} by mistake.').map((segment) => segment.kind)).toEqual(['markdown'])
    expect(parseManagerText('```\nconst marker = 1\nCEZ:ASK {"a":1}\n```').map((segment) => segment.kind)).toEqual(['markdown'])
    // A fence that holds nothing but a directive is the directive, wrapped (item-c466d0).
    expect(parseManagerText('```\nCEZ:ASK {"a":1}\n```')).toEqual([])
    expect(parseManagerText('CEZ:ASK-CLOSE old done')).toEqual([])
  })
})

describe('idle status labels (#3026)', () => {
  const now = new Date('2026-12-22T12:00:00.000Z')
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString()

  it('names the source and the time of a scheduled wake', () => {
    expect(nextWakeLabel({ at: at(12), source: 'watch' }, now)).toBe('check in 12 min')
    expect(nextWakeLabel({ at: at(180), source: 'goal-routine' }, now)).toBe('goal routine in 3 h')
    expect(nextWakeLabel({ at: at(30), source: 'usage-limit-reset' }, now)).toBe('limit reset in 30 min')
  })

  it('says event-driven and unknown outright instead of inventing a time', () => {
    expect(nextWakeLabel({ source: 'event-driven' }, now)).toBe('Event-driven, no set time')
    expect(nextWakeLabel({ source: 'unknown' }, now)).toBe('Unknown')
    expect(nextWakeLabel({ source: 'job' }, now)).toBe('Unknown')
  })

  it('keeps waiting for a human apart from monitoring and lists only non-zero counts', () => {
    expect(followedCountRows({ waitingForHuman: 2, monitoring: 1, queued: 0, running: 0, unknown: 1 })).toEqual([
      { label: 'Waiting for a human', count: 2 },
      { label: 'Monitoring an external event', count: 1 },
      { label: 'Unknown', count: 1 },
    ])
    expect(idleReasonLabel('monitoring')).not.toBe(idleReasonLabel('waiting-for-you'))
  })
})
