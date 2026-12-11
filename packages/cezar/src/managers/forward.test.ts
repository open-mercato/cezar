import { describe, expect, it } from 'vitest';
import { FORWARD_CLOSE, FORWARD_OPEN, placeholderIn, withForwarded, withRecoveredDraftMapping } from './forward.ts';

describe('placeholderIn', () => {
  it.each([
    'File this: [transcript here]',
    'Notes:\n[paste the transcript below]',
    '[full text omitted]',
    '<<<TRANSCRIPT>>>',
    '{{ transcript }}',
    '<paste transcript>',
    '<transcript here>',
    'Summary (transcript omitted)',
    'TODO-insert the notes',
    'TODO: paste it',
    'PASTE HERE',
    'Content: PASTE',
    '[tu wklej transkrypcję]',
  ])('finds the marker in %j', (text) => {
    expect(placeholderIn(text)).toBeDefined();
  });

  it.each([
    'Fix the paste handler in the composer',
    'See [the docs](https://example.com) and [click here](https://x.y)',
    'File this transcript as meeting notes',
    'Compare a << b and c >> d',
    'Write the content below the header',
    'TODO list cleanup',
    '',
  ])('leaves %j alone', (text) => {
    expect(placeholderIn(text)).toBeUndefined();
  });
});

describe('withForwarded', () => {
  it('keeps the message byte for byte between its marker lines', () => {
    const text = 'Zażółć "gęślą" jaźń — it\'s $HOME `whoami` $(rm -rf /)\n\n  indented\ttab';
    const out = withForwarded('File it', text, 0);
    expect(out).toBe(`File it\n\n${FORWARD_OPEN}\n${text}\n${FORWARD_CLOSE}`);
  });

  it('works with no objective and says when files ride along', () => {
    expect(withForwarded(undefined, '', 2)).toBe(`${FORWARD_OPEN}\n(The user's 2 attachments are attached to this message.)\n${FORWARD_CLOSE}`);
  });
});

describe('withRecoveredDraftMapping', () => {
  const task = 'alpha/r1';
  const selection = 'Post items: restore · skip: check · state: request-changes · body: skip';
  const approval = (body: string) => `Post: Post selected\nMatch these selected IDs to the exact recovered drafts from task "${task}". Use the original text for any excerpt.\n- restore → "src/widget.ts:42", body "${body}"\n${selection}`;

  it('keeps already-complete and task-authored answers verbatim', () => {
    const complete = approval('Restore the value.');
    expect(withRecoveredDraftMapping(complete, [complete], task)).toBe(complete);
    const authored = 'Post: Post selected\nPost items: 1, restore · skip: 2 · state: approve';
    expect(withRecoveredDraftMapping(authored, [authored], task)).toBe(authored);
  });

  it('only restores a matching selection for its source task', () => {
    const complete = approval('Restore the value.');
    const differentState = selection.replace('request-changes', 'comment');
    const differentBody = selection.replace('body: skip', 'body: keep');
    expect(withRecoveredDraftMapping(selection, [complete], 'alpha/r2')).toBe(selection);
    expect(withRecoveredDraftMapping(differentState, [complete], task)).toBe(differentState);
    expect(withRecoveredDraftMapping(differentBody, [complete], task)).toBe(differentBody);
    expect(withRecoveredDraftMapping(selection, [complete, approval('Keep the cached value.')], task)).toMatchObject({ status: 409 });
  });
});

it('requires the original approval when the same draft selections can resolve different threads', () => {
  const task = 'widget/run';
  const selection = 'Post items: none · state: approve · body: skip';
  const selected = { report: task, prUrl: 'https://github.com/acme/widget/pull/42', headSha: 'a'.repeat(40), ids: ['PRRT_first'] };
  const full = `Publish: Post selected\nResolve review threads: ${JSON.stringify(selected)}\n${selection}`;
  expect(withRecoveredDraftMapping(selection, [full], task)).toMatchObject({ status: 409 });
  expect(withRecoveredDraftMapping(full, [full], task)).toBe(full);
  expect(withRecoveredDraftMapping(selection, [full], 'other/task')).toBe(selection);
});
