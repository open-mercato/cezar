import { z } from 'zod'

import { defineScenarios } from '../../../design/types'
import { Markdown } from './markdown'

const dataSchema = z.object({
  text: z.string(),
  variant: z.enum(['chat', 'document']).optional(),
  inline: z.boolean().optional(),
  breaks: z.boolean().optional(),
})
type Data = z.infer<typeof dataSchema>

const REPLY = `Done — the widget parser now streams tokens instead of buffering the whole file.

- \`parseToken()\` stops at \`maxDepth\` and reports **one** error per unclosed group
- the tokenizer reuses its scratch buffer, so large inputs allocate ~40% less
- benchmarks live in \`bench/parser.bench.ts\`

Next I'd _split_ the renderer the same way; say the word and I'll start.`

const CODE = `The fix guards the recursion:

\`\`\`ts
export function parseToken(input: string, depth = 0): Token {
  if (depth > MAX_DEPTH) throw new WidgetSyntaxError(\`groups nested deeper than \${MAX_DEPTH}\`, { at: input.length })
  return input.startsWith('(') ? parseGroup(input.slice(1), depth + 1) : parseAtom(input)
}
\`\`\`

Run it with:

\`\`\`bash
npm test -- packages/widgets/src/internal/expressions/recursive-descent/stream-tokenizer-adapter.integration.test.ts --testTimeout=30000
\`\`\`

A one-liner: \`const total = widgets.reduce((sum, widget) => sum + widget.weight, 0)\`.`

const TABLE = `| Benchmark | Before | After | Change |
| --- | ---: | ---: | :---: |
| parse small widget | 0.42 ms | 0.18 ms | −57% |
| parse 10k nested groups | 312 ms | 96 ms | −69% |
| tokenize streaming-adapter-with-a-very-long-fixture-name.json | 1.9 s | 1.1 s | −42% |
| render gadget tree | 18 ms | 18 ms | — |`

const LINKS = `Opened [PR #20101](https://github.com/acme/widget/pull/20101). The failing job is here:
https://github.com/acme/widget/actions/runs/1234567890/job/9876543210?pr=20101&check_suite_focus=true#step:7:142

Spec: [widget expression grammar](https://example.com/docs/widgets/expressions/recursive-descent/grammar-and-error-recovery-strategy-for-nested-groups).`

const LISTS = `1. Reproduce the overflow
   - feed \`((((…\` 10 000 deep
   - watch the stack trace
2. Guard the recursion
   1. add \`MAX_DEPTH\`
   2. throw a typed error
3. Ship it

- [x] parser guard
- [x] regression test
- [ ] renderer split

> **Note:** the renderer still buffers; that's the follow-up.`

const DOCUMENT = `# Widget parser handoff

## What changed

The parser streams tokens and refuses groups deeper than \`MAX_DEPTH\`.

## Open questions

1. Should \`MAX_DEPTH\` be configurable per widget?
2. Do we keep the buffered path for the legacy gadget exporter?

---

See \`docs/widgets.md\` for the grammar.`

const md = (text: string, extra: Partial<Data> = {}): Data => ({ text, ...extra })

export default defineScenarios<Data>({
  component: 'Markdown',
  tags: ['markdown', 'code', 'table', 'chat'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  controls: {
    schema: dataSchema,
    render: (data) => (
      <div className="p-4 text-sm">
        <Markdown {...(data.variant ? { variant: data.variant } : {})} inline={data.inline ?? false} breaks={data.breaks ?? false}>
          {data.text}
        </Markdown>
      </div>
    ),
  },
  scenarios: [
    { id: 'reply', label: 'Agent reply with a list and inline code', group: 'Chat', data: md(REPLY) },
    { id: 'user-breaks', label: 'User message (hard line breaks)', group: 'Chat', data: md('Can you look at the parser?\nIt overflows on nested groups.\nThanks!', { breaks: true }) },
    { id: 'inline', label: 'Inline (one line in a card)', group: 'Chat', data: md('Merge **PR #20101** after `npm test` is green — see [the run](https://example.com/run/1).', { inline: true }) },
    { id: 'code-blocks', label: 'Code blocks and a long command', group: 'Rich content', data: md(CODE) },
    { id: 'table', label: 'Wide table', group: 'Rich content', data: md(TABLE) },
    { id: 'lists', label: 'Nested and task lists, quote', group: 'Rich content', data: md(LISTS) },
    { id: 'long-links', label: 'Long links and bare URLs', group: 'Long content', data: md(LINKS) },
    { id: 'document', label: 'Document variant with headings', group: 'Long content', data: md(DOCUMENT, { variant: 'document' }) },
  ],
})
