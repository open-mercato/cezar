import { describe, expect, it } from 'vitest'

import { parseChatMessage } from './chat-message-parser'

const markdown = (text: string) => ({ kind: 'markdown', text })
const parse = (text: string, options?: { user?: boolean; streaming?: boolean }) =>
  parseChatMessage(text, [], [], options)

describe('chat directive filtering', () => {
  it.each([
    'CEZ:ASK {"questions":[]}',
    '  CEZ:ASK-CLOSE api-key-design Design approved',
    'CEZ:VERDICT = needs_changes',
    'MANAGER:IMPORTANT: A short headline',
    'MANAGER:QUIET',
    'CEZ:PR=2616',
    'CEZ:ISSUE=12',
    'CEZ:TITLE=updating the transcript',
    'CEZ:DONE',
    'CEZ:MONITORING',
    'PR_NUMBER=2616',
    'PR_URL=https://github.com/acme/shop/pull/2616',
    'ISSUE_NUMBER=12',
  ])('hides %s while keeping neighboring Markdown', (directive) => {
    expect(parse(`**Before.**\n${directive}\n\n- After.`)).toEqual([
      markdown('**Before.**\n\n- After.'),
    ])
  })

  it.each(['CEZ:DONE', 'CEZ:MONITORING', 'CEZ:VERDICT:approved'])('hides the terminal inline %s', (directive) => {
    expect(parse(`Status updated. ${directive}`)).toEqual([markdown('Status updated.')])
  })

  it('hides multiline and stacked asks, even when their JSON contains backticks, braces or escaped quotes', () => {
    const first = JSON.stringify({ questions: [{ question: 'Does `{ "` work?', options: [{ label: 'Yes' }, { label: 'No' }] }] }, null, 2)
    const second = JSON.stringify({ questions: [{ question: 'Ship [[pr:shop/12]]?' }] })
    expect(parse(`Before.\nCEZ:ASK ${first}\nCEZ:ASK ${second}\nAfter.`)).toEqual([
      markdown('Before.\nAfter.'),
    ])
  })

  it('hides a terminal inline ask ahead of trailing control lines', () => {
    expect(parse('Ready. CEZ:ASK {\n"questions": []\n}\nCEZ:ASK-CLOSE old replaced\nCEZ:DONE')).toEqual([
      markdown('Ready.'),
    ])
  })

  it('keeps prose around a broken ask without showing its source', () => {
    expect(parse('Before.\nCEZ:ASK {broken\nAfter.\nCEZ:ASK not-json')).toEqual([
      markdown('Before.\nAfter.'),
    ])
  })

  it.each([
    'CEZ:A',
    'CEZ:ASK-C',
    'CEZ:ASK ',
    'CEZ:ASK {"questions":[\n{"header":"Build',
    'CEZ:VERDICT =',
    'CEZ:PR=',
    'CEZ:ISS',
    'CEZ:TITLE=',
    'CEZ:DO',
    'CEZ:MONITOR',
    'MANAGER:IMP',
    'MANAGER:QUI',
  ])('suppresses an incomplete streaming line %j', (partial) => {
    expect(parse(`Preparing.\n${partial}`, { streaming: true })).toEqual([markdown('Preparing.')])
  })

  it.each(['Ready. CEZ:AS', 'Ready. CEZ:ASK {\n  "questions": ['])('suppresses a trailing partial inline ask %j', (partial) => {
    expect(parse(partial, { streaming: true })).toEqual([markdown('Ready.')])
  })

  it('keeps directives mentioned mid-sentence and ordinary prose (item-c466d0)', () => {
    const prose = [
      'I wrote CEZ:ASK {} by mistake.',
      'The marker is CEZ:DONE, written alone on a line.',
      'PR: #12 (link: https://example.com/pull/12)',
    ].join('\n')
    const [result] = parse(prose)
    expect(result).toEqual(markdown(prose.replace('#12', '[#12](#cez-issue/_/12)')))
  })

  it('never shows a line that starts with a directive, known or not (item-c466d0)', () => {
    const text = [
      'Before.',
      'CEZ:ASK handles questions.',
      'CEZ:PR=<number>',
      'CEZ:REPORT {"madeUp":true}',
      'MANAGER:SOMETHING-NEW',
      'CEZ:',
      'After.',
    ].join('\n')
    const systemNote = { kind: 'note', tone: 'system', text: 'System note' }
    expect(parse(text)).toEqual([
      markdown('Before.'),
      systemNote,
      systemNote,
      systemNote,
      markdown('After.'),
    ])
  })

  it('keeps inline code and fences with real code, drops a fence that only wraps directives', () => {
    const examples = [
      '`CEZ:DONE` and ``CEZ:ASK {"questions":[`placeholder`]}``',
      '',
      '```text',
      'run this first',
      'CEZ:ISSUE=12',
      '```',
      '',
      '`example',
      'CEZ:ASK-CLOSE old',
      'as literal code`',
    ].join('\n')
    const wrapped = ['', '~~~', 'MANAGER:IMPORTANT literal', '~~~', '', '```', 'CEZ:ASK {"questions":[]}', '```'].join('\n')
    expect(parse(`${examples}\n${wrapped}\nCEZ:DONE`)).toEqual([markdown(examples)])
  })

  it('keeps a fenced example with code even after a stray backtick run in the preceding prose', () => {
    const text = 'An unmatched ``` example.\n```text\n# the card line\nCEZ:ASK {"questions":[]}\n```'
    expect(parse(`${text}\nCEZ:DONE`)).toEqual([markdown(text)])
  })

  it('preserves verbatim user-authored directives', () => {
    const text = 'CEZ:ASK-CLOSE old\nCEZ:ASK {"questions":[]}\nCEZ:DONE'
    expect(parse(text, { user: true })).toEqual([markdown(text)])
  })

  it('preserves real task cards and ignores references hidden inside directive payloads', () => {
    const text = 'Review PR #12.\nCEZ:ASK {"question":"See [[task:hidden/private]]"}\n\n[[task:shop/build]]'
    expect(parse(text)).toEqual([
      markdown('Review PR [#12](#cez-pr/shop/12).'),
      { kind: 'task', projectId: 'shop', runId: 'build' },
    ])
  })
})

describe('markdown links next to PR references', () => {
  const projects = [{ id: 'shop', repoUrl: 'https://github.com/example-org/example-repo' }]
  const parseIn = (text: string) => parseChatMessage(text, [], projects)
  const url = 'https://github.com/example-org/example-repo/pull/123'

  it('keeps a link whose text names a PR as one link, never a chip between brackets', () => {
    const text = `See [PR #123](${url}) for details.`
    expect(parse(text)).toEqual([markdown(text)])
    expect(parseIn(text)).toEqual([markdown(text)])
  })

  it('keeps a link whose whole text is the number', () => {
    const text = `Merged [#123](${url}).`
    expect(parseIn(text)).toEqual([markdown(text)])
  })

  it('keeps a link with a title and a repo-qualified number in its text', () => {
    const text = `Opened [shop#123 (draft)](${url} "the PR") today.`
    expect(parseIn(text)).toEqual([markdown(text)])
  })

  it('still turns a bare number and a bare GitHub URL into chips', () => {
    expect(parseIn('Fixed in PR #123.')).toEqual([markdown('Fixed in PR [#123](#cez-pr/shop/123).')])
    expect(parseIn(`Opened ${url} today.`)).toEqual([markdown('Opened [#123](#cez-pr/shop/123) today.')])
  })

  it('chips a bare number beside a link on the same line', () => {
    expect(parseIn(`See [PR #123](${url}), and #124.`)).toEqual([markdown(`See [PR #123](${url}), and [#124](#cez-issue/shop/124).`)])
  })

  it('keeps links in list items', () => {
    const text = `Done:\n- [PR #123](${url})\n- See [#124](${url.replace('123', '124')}) and PR #125`
    expect(parseIn(text)).toEqual([markdown(`Done:\n- [PR #123](${url})\n- See [#124](${url.replace('123', '124')}) and PR [#125](#cez-pr/shop/125)`)])
  })

  it('keeps inline code literal, links and numbers inside it included', () => {
    const text = `Write \`[PR #123](${url})\` or \`#123\` to link it.`
    expect(parseIn(text)).toEqual([markdown(text)])
  })

  it('still chips a marker followed by parentheses', () => {
    expect(parseIn('Shipped [[pr:shop/12]](merged).')).toEqual([markdown('Shipped [#12](#cez-pr/shop/12)(merged).')])
  })

  it('keeps nested brackets, parentheses in the URL and images whole', () => {
    for (const text of [
      'Read [see [docs] #12](https://example.com/docs) first.',
      'Read [PR #12](https://example.com/wiki/Foo_(bar)) first.',
      'Look: ![alt #12](https://example.com/shot.png)',
    ]) expect(parseIn(text)).toEqual([markdown(text)])
  })

  it('leaves an autolink to a GitHub PR as the link it is', () => {
    const text = `Opened <${url}> today.`
    expect(parseIn(text)).toEqual([markdown(text)])
  })

  it('keeps reference-style links and their definitions whole', () => {
    const text = `See [PR #123][pr] and [#124][].\n\n[pr]: ${url}\n[PR #125]: ${url.replace('123', '125')} "PR #125"`
    expect(parseIn(text)).toEqual([markdown(text)])
  })
})
