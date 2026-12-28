import { toast } from '@/components/ui/toaster'

import { defineScenarios } from '../../../design/types'
import type { ReviewItem } from './diff-comments'
import { QuoteJumpContext, ReviewCommentsBlock } from './review-comments-block'

// Synthetic fixtures only: a made-up widget task.
const quote = (excerpt: string, body: string, ref?: number): ReviewItem => ({
  path: '', label: '', side: 'new', quote: true, excerpt, body, ...(ref !== undefined ? { ref } : {}),
})
const QUOTE = quote('I left the docs build untouched.', 'Please regenerate the docs too.', 12)
const LINE: ReviewItem = {
  path: 'src/widgets/parser.ts', label: 'line 42', line: 42, side: 'new',
  excerpt: 'throw new Error("bad list")', body: 'Use the shared error message here.',
}
const LONG = quote(
  'The parser now rejects a trailing comma in a widget list and names the line it found it on.\nNested lists go through the same check, so the tokenizer no longer needs its own copy.',
  '', 30,
)

const view = (items: ReviewItem[], canJump = true) => (
  <QuoteJumpContext.Provider value={canJump ? () => toast('Jumps to the quoted message') : undefined}>
    <div className="max-w-xl"><ReviewCommentsBlock items={items} taskLinks={false} /></div>
  </QuoteJumpContext.Provider>
)

export default defineScenarios({
  component: 'ReviewCommentsBlock',
  tags: ['chat', 'card'],
  scenarios: [
    { id: 'quote', label: 'Quote with a note', group: 'Reply quotes', render: () => view([QUOTE]) },
    { id: 'quotes', label: 'Several quotes', group: 'Reply quotes', render: () => view([QUOTE, LONG]) },
    { id: 'no-ref', label: 'Sent without a message number', group: 'Reply quotes', render: () => view([quote(QUOTE.excerpt, QUOTE.body)]) },
    { id: 'mixed', label: 'Quote and a diff line', group: 'With other comments', render: () => view([QUOTE, LINE]) },
  ],
})
