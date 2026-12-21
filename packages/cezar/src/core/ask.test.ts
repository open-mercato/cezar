import { describe, expect, it } from 'vitest';

import {
  ASK_MAX_OPTIONS,
  parseAskCloseMarkers,
  stripAskCloseMarkers,
  ASK_MAX_QUESTIONS,
  ASK_OPTION_LABEL_MAX,
  ASK_QUESTION_MAX,
  askMarkerAttempted,
  ASK_MAX_CARDS,
  askVisibleText,
  describeAskIssues,
  hasAskMarkerLine,
  mergeAskRequests,
  parseAskMarker,
  parseAskMarkerResult,
  parseAskRequest,
  salvagePreview,
  splitAskMarkers,
  stripAskMarker,
  type AskQuestion,
  type AskRequest,
} from './ask.ts';
import { PR_466_CARD, PR_4242_CARD, PR_4242_REPLY } from './__fixtures__/ask-pr-4242.ts';

/** A distinct, well-formed question — so a count test can only fail on the count. */
function question(index: number): AskQuestion {
  return {
    header: `H${index}`,
    question: `Question ${index}?`,
    options: [{ label: 'yes' }, { label: 'no' }],
  };
}

const valid: AskRequest = {
  questions: [
    {
      header: 'Library',
      question: 'Which date library should I standardize on?',
      options: [
        { label: 'date-fns', description: 'Tree-shakeable' },
        { label: 'Luxon', description: 'Immutable, tz-aware' },
      ],
    },
  ],
};

describe('parseAskRequest', () => {
  it('accepts a well-formed single-question request', () => {
    expect(parseAskRequest(valid)).toEqual(valid);
  });

  it('accepts several questions with multiSelect and optional descriptions', () => {
    const req = {
      questions: [
        {
          id: 'q1',
          header: 'Sections',
          question: 'Which sections?',
          multiSelect: true,
          options: [{ label: 'Profile' }, { label: 'Billing' }],
        },
        {
          header: 'Theme',
          question: 'Which theme?',
          options: [{ label: 'Light' }, { label: 'Dark' }, { label: 'System' }],
        },
      ],
    };
    expect(parseAskRequest(req)).toEqual(req);
  });

  it('rejects an empty questions array', () => {
    expect(parseAskRequest({ questions: [] })).toBeNull();
  });

  // The cap used to be 4, for parity with AskUserQuestion. A live run lost its question to
  // that: five legitimate decisions, whole payload refused, raw JSON shown to the user.
  it('accepts the five-question card the old cap refused', () => {
    const req = { questions: Array.from({ length: 5 }, (_, i) => question(i)) };
    expect(parseAskRequest(req)).toEqual(req);
  });

  it('accepts a card at exactly ASK_MAX_QUESTIONS', () => {
    const req = { questions: Array.from({ length: ASK_MAX_QUESTIONS }, (_, i) => question(i)) };
    expect(parseAskRequest(req)?.questions).toHaveLength(ASK_MAX_QUESTIONS);
  });

  // Distinct questions, so this can only fail on the count — the old version passed five
  // copies of one question, which the uniqueness refinement rejected on its own.
  it('rejects more than ASK_MAX_QUESTIONS questions', () => {
    const questions = Array.from({ length: ASK_MAX_QUESTIONS + 1 }, (_, i) => question(i));
    expect(parseAskRequest({ questions })).toBeNull();
  });

  it('rejects a question with fewer than 2 options', () => {
    expect(
      parseAskRequest({
        questions: [{ header: 'H', question: 'Q?', options: [{ label: 'only' }] }],
      }),
    ).toBeNull();
  });

  it('accepts a question with more than 4 options, up to ASK_MAX_OPTIONS', () => {
    const options = Array.from({ length: ASK_MAX_OPTIONS }, (_, i) => ({ label: `opt${i}` }));
    const req = { questions: [{ header: 'H', question: 'Q?', options }] };
    expect(parseAskRequest(req)?.questions[0]?.options).toHaveLength(ASK_MAX_OPTIONS);
  });

  it('rejects a question with more than ASK_MAX_OPTIONS options', () => {
    const options = Array.from({ length: ASK_MAX_OPTIONS + 1 }, (_, i) => ({ label: `opt${i}` }));
    expect(parseAskRequest({ questions: [{ header: 'H', question: 'Q?', options }] })).toBeNull();
  });

  it('rejects a header longer than 12 chars', () => {
    expect(
      parseAskRequest({
        questions: [
          { header: 'thirteen char', question: 'Q?', options: [{ label: 'a' }, { label: 'b' }] },
        ],
      }),
    ).toBeNull();
  });

  it('rejects non-unique option labels within a question', () => {
    expect(
      parseAskRequest({
        questions: [
          { header: 'H', question: 'Q?', options: [{ label: 'same' }, { label: 'same' }] },
        ],
      }),
    ).toBeNull();
  });

  it('rejects non-unique question texts', () => {
    const q = valid.questions[0];
    expect(parseAskRequest({ questions: [q, { ...q }] })).toBeNull();
  });

  it('rejects unknown top-level and per-option keys (strict)', () => {
    expect(parseAskRequest({ questions: valid.questions, extra: 1 })).toBeNull();
    expect(
      parseAskRequest({
        questions: [
          {
            header: 'H',
            question: 'Q?',
            options: [
              { label: 'a', color: 'red' },
              { label: 'b' },
            ],
          },
        ],
      }),
    ).toBeNull();
  });

  it('rejects non-object input', () => {
    expect(parseAskRequest(null)).toBeNull();
    expect(parseAskRequest('CEZ:ASK')).toBeNull();
    expect(parseAskRequest(42)).toBeNull();
  });
});

const askJson = JSON.stringify(valid);

describe('parseAskMarker', () => {
  it('extracts a valid request from a trailing CEZ:ASK marker', () => {
    const turn = `Here are the options.\nCEZ:ASK ${askJson}`;
    expect(parseAskMarker(turn)).toEqual(valid);
  });

  it('tolerates trailing whitespace/newlines after the JSON', () => {
    expect(parseAskMarker(`text\nCEZ:ASK ${askJson}\n  \n`)).toEqual(valid);
  });

  it('returns null when there is no marker', () => {
    expect(parseAskMarker('just a normal answer, no marker')).toBeNull();
  });

  it('returns null on malformed JSON', () => {
    expect(parseAskMarker('CEZ:ASK {not json')).toBeNull();
  });

  it('returns null when the JSON is valid but fails the schema', () => {
    expect(parseAskMarker('CEZ:ASK {"questions":[]}')).toBeNull();
  });

  it('normalizes bounded presentation drift without changing the choices', () => {
    const description = 'd'.repeat(300);
    const payload = {
      transportHint: 'render as chips',
      questions: [
        {
          header: 'Implementation path',
          question: 'Which implementation should I use?',
          multiSelect: false,
          presentation: 'compact',
          options: [
            { label: 'Minimal', description, recommended: true },
            { label: 'Expanded', description: 'Touch the wider surface' },
          ],
        },
      ],
    };
    const result = parseAskMarkerResult(`CEZ:ASK ${JSON.stringify(payload)}`);
    expect(result).toMatchObject({
      kind: 'valid',
      normalized: true,
      request: {
        questions: [
          {
            header: 'Implementati',
            question: 'Which implementation should I use?',
            options: [
              { label: 'Minimal', description: 'd'.repeat(280) },
              { label: 'Expanded', description: 'Touch the wider surface' },
            ],
          },
        ],
      },
    });
  });

  it('ignores a marker that is not at the end of the turn', () => {
    expect(parseAskMarker(`CEZ:ASK ${askJson}\nand then more text after`)).toBeNull();
  });
});

describe('parseAskMarkerResult diagnostics', () => {
  it('distinguishes ordinary prose from malformed JSON', () => {
    expect(parseAskMarkerResult('ordinary prose')).toEqual({ kind: 'none' });
    expect(parseAskMarkerResult('CEZ:ASK {not json')).toMatchObject({ kind: 'invalid-json' });
  });

  it('reports the zod path for a hard structural failure', () => {
    const result = parseAskMarkerResult('CEZ:ASK {"questions":[]}');
    expect(result).toMatchObject({ kind: 'invalid-structure' });
    if (result.kind === 'invalid-structure') expect(result.issues[0]?.path).toEqual(['questions']);
  });

  it('never drops options to force an over-cap request to validate', () => {
    const payload = {
      questions: [
        {
          header: 'Choice',
          question: 'Which?',
          options: Array.from({ length: ASK_MAX_OPTIONS + 1 }, (_, i) => ({ label: `opt${i}` })),
        },
      ],
    };
    expect(parseAskMarkerResult(`CEZ:ASK ${JSON.stringify(payload)}`)).toMatchObject({
      kind: 'invalid-structure',
    });
  });
});

// #936 — the single most common way an agent mangles a hand-written one-line
// JSON blob is dropping a trailing closer (or being cut off by an output-token
// limit). That used to die at `JSON.parse` and throw away a fully-formed card.
// A bounded closer repair sits under the schema: it appends the missing `}`/`]`
// and re-parses, but refuses anything that is not ONLY missing closers.
describe('parseAskMarkerResult — bounded closer repair (#936)', () => {
  // Verbatim from the issue: valid in every field, one `}` short of parsing.
  const truncated =
    'CEZ:ASK {"questions":[{"header":"Lint scope","question":"#95 is an issue, so there is nothing to merge on it directly. How much of the lint backlog should I do and land now?","multiSelect":false,"options":[{"label":"First slice only","description":"The 4 inline-JSX strings (likely untranslated text AGENTS.md forbids) plus the 4 i18next import warnings. One small, reviewable PR I can land today."},{"label":"Rule by rule","description":"A series of PRs, one rule group at a time, lowering the cap as each goes green. Slowest, but each behaviour change stays legible in review."},{"label":"Whole backlog","description":"All 101 to zero and the rules promoted back to error in one PR. Touches ~50 files of working code; highest risk of a silent behaviour change."}]}]';

  it('recovers the real payload that was one closing brace short', () => {
    const result = parseAskMarkerResult(truncated);
    expect(result).toMatchObject({ kind: 'valid', normalized: false, repaired: true });
    if (result.kind !== 'valid') return;
    expect(result.request.questions).toHaveLength(1);
    expect(result.request.questions[0]!.header).toBe('Lint scope');
    expect(result.request.questions[0]!.options.map((o) => o.label)).toEqual([
      'First slice only',
      'Rule by rule',
      'Whole backlog',
    ]);
  });

  it('repairs several missing closers at once, innermost first', () => {
    const result = parseAskMarkerResult(
      'CEZ:ASK {"questions":[{"header":"H","question":"Q?","options":[{"label":"a"},{"label":"b"}',
    );
    expect(result).toMatchObject({ kind: 'valid', repaired: true });
  });

  it('marks an already-valid payload as not repaired (identical path to before)', () => {
    expect(parseAskMarkerResult(`CEZ:ASK ${askJson}`)).toMatchObject({
      kind: 'valid',
      normalized: false,
      repaired: false,
    });
  });

  // The guards. Each of these is a stream that lost more than its closers, so
  // repairing it would invent a question the agent never finished asking.
  it('refuses a payload cut mid-string', () => {
    expect(
      parseAskMarkerResult(
        'CEZ:ASK {"questions":[{"header":"H","question":"Q?","options":[{"label":"a"},{"label":"b',
      ),
    ).toMatchObject({ kind: 'invalid-json' });
  });

  it('refuses a payload that ends after a comma or a colon', () => {
    expect(
      parseAskMarkerResult('CEZ:ASK {"questions":[{"header":"H","question":"Q?"},'),
    ).toMatchObject({ kind: 'invalid-json' });
    expect(parseAskMarkerResult('CEZ:ASK {"questions":')).toMatchObject({ kind: 'invalid-json' });
  });

  it('refuses a mismatched closer', () => {
    expect(
      parseAskMarkerResult('CEZ:ASK {"questions":[{"header":"H","question":"Q?","options":[}'),
    ).toMatchObject({ kind: 'invalid-json' });
  });

  it('refuses an already-balanced payload that fails to parse for another reason', () => {
    // A trailing comma — balanced, so there is nothing for the repair to add.
    expect(parseAskMarkerResult('CEZ:ASK {"questions":[],}')).toMatchObject({
      kind: 'invalid-json',
    });
  });

  it('refuses prose that merely happens to end in a closer', () => {
    expect(parseAskMarkerResult('CEZ:ASK see the options above }')).toMatchObject({
      kind: 'invalid-json',
    });
  });

  it('is not fooled by braces or escaped quotes inside string values', () => {
    const result = parseAskMarkerResult(
      'CEZ:ASK {"questions":[{"header":"H","question":"Use {a: 1} or \\"b\\"?","options":[{"label":"{a: 1}"},{"label":"\\"b\\""}]}]',
    );
    expect(result).toMatchObject({ kind: 'valid', repaired: true });
    if (result.kind === 'valid')
      expect(result.request.questions[0]!.options.map((o) => o.label)).toEqual(['{a: 1}', '"b"']);
  });

  // The repair fixes syntax only. The schema stays exactly as strict as it was:
  // a truncation that eats options past the 2-option minimum still degrades.
  it('still rejects a repaired payload that fails the schema', () => {
    expect(
      parseAskMarkerResult('CEZ:ASK {"questions":[{"header":"H","question":"Q?","options":[]'),
    ).toMatchObject({ kind: 'invalid-structure' });
  });

  it('still normalizes presentation drift in a repaired payload', () => {
    const result = parseAskMarkerResult(
      'CEZ:ASK {"questions":[{"header":"thirteen char","question":"Q?","options":[{"label":"a"},{"label":"b"}]}]',
    );
    expect(result).toMatchObject({ kind: 'valid', normalized: true, repaired: true });
    if (result.kind === 'valid') expect(result.request.questions[0]!.header).toBe('thirteen cha');
  });
});

describe('marker anchoring (last occurrence, trailing control lines)', () => {
  it('anchors on the LAST keyword occurrence so earlier prose cannot hijack the marker', () => {
    const text = `As CEZ:ASK requires, I stop here.\n\nCEZ:ASK ${askJson}`;
    expect(parseAskMarkerResult(text).kind).toBe('valid');
    expect(stripAskMarker(text)).toBe('As CEZ:ASK requires, I stop here.');
  });

  it('tolerates a trailing CEZ:DONE line after the payload', () => {
    expect(parseAskMarkerResult(`Pick one.\nCEZ:ASK ${askJson}\nCEZ:DONE`).kind).toBe('valid');
  });

  it('peels several trailing control lines, blank lines and indentation included', () => {
    const text = `Pick one.\nCEZ:ASK ${askJson}\n\n  CEZ:MONITORING  \n\nCEZ:DONE\n`;
    expect(parseAskMarkerResult(text).kind).toBe('valid');
  });

  it('keeps a control word that shares a line with other text', () => {
    expect(parseAskMarkerResult(`CEZ:ASK ${askJson} CEZ:DONE`).kind).toBe('invalid-json');
  });

  // CodeQL js/redos (#10): the old anchored regex backtracked cubically over trailing newlines —
  // 4,000 of them took ~13 s, 8,000 took 85 s, all of it on the server's event loop.
  it('trims a turn ending in thousands of blank lines in linear time', () => {
    const text = `CEZ:ASK {${'\n'.repeat(4000)}x`;
    const started = performance.now();
    expect(parseAskMarkerResult(text).kind).toBe('invalid-json');
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('reads a keyword inside a line as prose, and one that opens a line as a broken marker', () => {
    expect(parseAskMarkerResult('I might use CEZ:ASK later on.').kind).toBe('none');
    expect(parseAskMarkerResult('Done.\nCEZ:ASK later on.').kind).toBe('invalid-json');
  });
});

// A manager's 830-character question (five reply drafts, quotes, PR markers) was refused as
// `invalid-structure` and reached the chat as raw `CEZ:ASK` JSON.
describe('a long manager question', () => {
  const draft = (n: number) =>
    `${n}) Reply to [[pr:shopware/2909]] thread ${n}: "Thanks — I moved the check into the service and kept the old path behind the flag, see the latest push."`;
  const longQuestion = `I drafted replies to every open review thread on [[pr:shopware/2909]]. Post all of them as written? ${[1, 2, 3, 4, 5].map(draft).join(' ')}`;
  const payload = {
    id: 'pr-2909-replies-all',
    about: [{ pr: 2909 }],
    questions: [
      { header: 'Replies', question: longQuestion, options: [{ label: 'Post all' }, { label: 'Let me edit' }] },
      { header: 'Resolve', question: 'Resolve the threads after posting on [[pr:shopware/2909]]?', options: [{ label: 'Yes' }, { label: 'No' }] },
    ],
  };
  const turn = `Here are the drafts.\nCEZ:ASK ${JSON.stringify(payload)}`;

  it('renders as a card with its full text, id and about', () => {
    expect(askVisibleText(longQuestion).length).toBeGreaterThan(400);
    const result = parseAskMarkerResult(turn);
    expect(result).toMatchObject({ kind: 'valid', normalized: false });
    const request = parseAskMarker(turn)!;
    expect(request.id).toBe('pr-2909-replies-all');
    expect(request.about).toEqual([{ pr: 2909 }]);
    expect(request.questions[0]!.question).toBe(longQuestion);
    expect(stripAskMarker(turn)).toBe('Here are the drafts.');
  });

  it('clips a question past the cap with an ellipsis, never refusing it, and keeps the full text in the transcript', () => {
    const huge = `${'Draft "reply" for [[pr:shopware/2909]]. '.repeat(120)}End?`;
    const text = `Drafts.\nCEZ:ASK ${JSON.stringify({ ...payload, questions: [{ ...payload.questions[0]!, question: huge }, payload.questions[1]!] })}`;
    const request = parseAskMarker(text)!;
    expect(request.questions).toHaveLength(2);
    expect(request.questions[0]!.question.endsWith('…')).toBe(true);
    expect(askVisibleText(request.questions[0]!.question).length).toBeLessThanOrEqual(ASK_QUESTION_MAX);
    expect(stripAskMarker(text)).toBe(`Drafts.\n\n${huge}`);
  });

  it('leaves a prose mention followed by non-object JSON as written', () => {
    for (const text of ['It emitted CEZ:ASK "card"', 'Asked CEZ:ASK 2']) {
      expect(parseAskMarkerResult(text).kind).toBe('none');
      expect(stripAskMarker(text)).toBe(text);
    }
    expect(parseAskMarkerResult('CEZ:ASK null').kind).toBe('invalid-json');
    expect(stripAskMarker('CEZ:ASK null')).toBe('CEZ:ASK null');
    expect(askMarkerAttempted('It emitted CEZ:ASK "card"')).toBe(false);
    expect(askMarkerAttempted('Asked CEZ:ASK 2')).toBe(false);
    // A broken marker line the turn ends on is still a card attempt (the compaction case, #955).
    expect(askMarkerAttempted('CEZ:ASK null')).toBe(true);
    expect(askMarkerAttempted('CEZ:ASK not-json\nand then more prose')).toBe(false);
    expect(askMarkerAttempted('Pick.\nCEZ:ASK \n{"questions": [')).toBe(true);
  });

  it('treats only a CEZ:ASK the turn ends on as a card attempt', () => {
    const prose = [
      'Use CEZ:ASK {"questions":[]} for questions.',
      'Pick.\nCEZ:ASK {"questions":[]} is the format I meant.',
    ];
    for (const text of prose) {
      expect(askMarkerAttempted(text)).toBe(false);
      expect(stripAskMarker(text)).toBe(text);
    }
    expect(askMarkerAttempted('Pick.\nCEZ:ASK {"questions":[]}\nCEZ:DONE')).toBe(true);
    expect(askMarkerAttempted('Pick.\n  CEZ:ASK {"questions":[{"header":"a}"')).toBe(true);
  });

  it('names the refused field for the agent', () => {
    const refused = `CEZ:ASK ${JSON.stringify({ ...payload, questions: [{ ...payload.questions[0]!, options: [{ label: 'Only one' }] }] })}`;
    expect(describeAskIssues(parseAskMarkerResult(refused))).toMatch(/^questions\.0\.options: /);
    expect(stripAskMarker(refused)).not.toContain('CEZ:ASK');
  });
});

describe('stripAskMarker', () => {
  it('removes a trailing CEZ:ASK marker for display', () => {
    expect(stripAskMarker(`Pick one.\nCEZ:ASK ${askJson}`)).toBe('Pick one.');
  });

  it('leaves text without a marker untouched', () => {
    expect(stripAskMarker('no marker here')).toBe('no marker here');
  });

  // An invalid payload never becomes an ask card, so stripping it would delete the agent's question
  // with nothing to replace it — but its raw JSON is protocol, not prose. It becomes readable text.
  it('replaces a marker whose JSON is valid but fails the schema with readable prose', () => {
    expect(stripAskMarker('Pick one.\nCEZ:ASK {"questions":[]}')).toBe('Pick one.\n\n_(The question card could not be shown.)_');
    const refused = 'Pick one.\nCEZ:ASK ' + JSON.stringify({
      questions: [{ header: 'Lib', question: 'Which "one"?', options: [{ label: 'A', description: 'first' }, { label: 'A' }] }],
    });
    expect(stripAskMarker(refused)).toBe('Pick one.\n\n**Lib** — Which "one"?\n- A — first\n- A');
  });

  it('strips a marker after safely clipping an over-length presentation header', () => {
    const nearValid =
      'Zanim pójdziemy dalej:\nCEZ:ASK ' +
      JSON.stringify({
        questions: [
          {
            header: 'thirteen char', // 13 chars > the 12-char cap
            question: 'Który wariant?',
            options: [{ label: 'A' }, { label: 'B' }],
          },
        ],
      });
    expect(stripAskMarker(nearValid)).toBe('Zanim pójdziemy dalej:');
  });

  it('keeps a marker whose payload is not valid JSON at all', () => {
    const invalid = 'Pick one.\nCEZ:ASK {"questions": [}';
    expect(stripAskMarker(invalid)).toBe(invalid);
  });

  // #936 — a repaired payload renders a card, so its raw marker must go with
  // it. The old regex required a trailing `}`; a payload missing that brace
  // ends on `]` and would have left ~760 characters of JSON under the card.
  it('strips a marker whose payload was repaired and ends on a bracket', () => {
    const repaired =
      'Pick one.\nCEZ:ASK {"questions":[{"header":"H","question":"Q?","options":[{"label":"a"},{"label":"b"}]}]';
    expect(parseAskMarker(repaired)).not.toBeNull();
    expect(stripAskMarker(repaired)).toBe('Pick one.');
  });

  it('keeps a marker whose payload lost more than its closers', () => {
    const cut = 'Pick one.\nCEZ:ASK {"questions":[{"header":"H","question":"Q?","options":[{"label":"a';
    expect(stripAskMarker(cut)).toBe(cut);
  });
});

// The marker is detected on the ASSEMBLED turn text, which is how it stays
// uniform across all three backends: claude emits assistant text as whole
// blocks, while codex and opencode stream it as deltas that can split the
// marker across many `text` events. run.ts accumulates `turnText += event.text`
// and parses the concatenation — so a marker chopped into arbitrary chunks
// (the codex/opencode case) still resolves. #473 cross-backend guarantee.
describe('parseAskMarker — backend-agnostic assembly (codex/opencode delta streaming)', () => {
  it('detects a marker even when the agent text arrived in many delta chunks', () => {
    const full = `Let me confirm the approach.\n\nCEZ:ASK ${askJson}`;
    // Emulate a delta backend: split into 7-char chunks and reassemble, as
    // run.ts does across successive v1 `text` events.
    const chunks: string[] = [];
    for (let i = 0; i < full.length; i += 7) chunks.push(full.slice(i, i + 7));
    const assembled = chunks.join('');
    expect(chunks.length).toBeGreaterThan(1);
    expect(parseAskMarker(assembled)).toEqual(valid);
  });
});

describe('card id, about and CEZ:ASK-CLOSE (Questions inbox spec)', () => {
  const q = { header: 'Merge', question: 'Merge it?', options: [{ label: 'Yes' }, { label: 'No' }] };

  it('keeps a valid card id and about', () => {
    const ask = parseAskMarker(`CEZ:ASK ${JSON.stringify({ id: 'merge-2891', about: [{ pr: 2891 }, { task: 'cezar/abc', ask: 'base' }], questions: [q] })}`);
    expect(ask?.id).toBe('merge-2891');
    expect(ask?.about).toEqual([{ pr: 2891 }, { task: 'cezar/abc', ask: 'base' }]);
  });

  it('drops an invalid id or about rather than the card', () => {
    const ask = parseAskMarker(`CEZ:ASK ${JSON.stringify({ id: 'has spaces', about: [{ pr: 'x' }], questions: [q] })}`);
    expect(ask?.questions).toHaveLength(1);
    expect(ask?.id).toBeUndefined();
    expect(ask?.about).toBeUndefined();
  });

  it('parses close markers on their own lines, with an optional reason', () => {
    const text = 'Done.\nCEZ:ASK-CLOSE design-v2 superseded by v3\n  CEZ:ASK-CLOSE Release\nnot a marker: CEZ:ASK-CLOSE x';
    expect(parseAskCloseMarkers(text)).toEqual([{ id: 'design-v2', reason: 'superseded by v3' }, { id: 'Release' }]);
    expect(stripAskCloseMarkers(text)).toBe('Done.\n\nnot a marker: CEZ:ASK-CLOSE x');
  });

  it('a close marker is not an ask marker', () => {
    expect(parseAskMarker('CEZ:ASK-CLOSE design-v2')).toBeNull();
  });

  it('a card followed by a close line still parses, and the close still applies', () => {
    const text = `New card.\nCEZ:ASK ${JSON.stringify({ id: 'design-v3', questions: [q] })}\nCEZ:ASK-CLOSE design-v2 superseded\nCEZ:DONE`;
    expect(parseAskMarkerResult(text).kind).toBe('valid');
    expect(parseAskMarker(text)?.id).toBe('design-v3');
    expect(parseAskCloseMarkers(text)).toEqual([{ id: 'design-v2', reason: 'superseded' }]);
  });
});

describe('reference markers in card text', () => {
  const pr = (n: number) => `[[pr:a-rather-long-project-slug/${n}]]`;
  const ask = (q: string, label: string, description?: string): unknown => ({
    questions: [{
      header: 'Dependabot',
      question: q,
      options: [{ label, ...(description === undefined ? {} : { description }) }, { label: 'Skip' }],
    }],
  });

  it('reads a marker as the chip it becomes', () => {
    expect(askVisibleText(`Start ${pr(2897)} and [[issue:p/12]] in [[task:p/abcdef12-3456]]?`))
      .toBe('Start #2897 and #12 in task abcdef12?');
    expect(askVisibleText('[[issue:p/abc]] and [[pr:p/x1]]')).toBe('issue abc and PR x1');
  });

  it('accepts markers in the question, a label and a description', () => {
    const request = ask(`Assess ${pr(2897)} and ${pr(2896)}?`, `Assess ${pr(2897)}`, `Opens a task for ${pr(2897)}`);
    expect(parseAskRequest(request)).toEqual(request);
  });

  it('measures the limits on the visible text, not the raw markers', () => {
    // 4 visible-char marker (#123) + the rest = the cap: the raw label is far over it but reads as the cap.
    const label = `${pr(123)}${'x'.repeat(ASK_OPTION_LABEL_MAX - 4)}`;
    expect(label.length).toBeGreaterThan(ASK_OPTION_LABEL_MAX);
    expect(parseAskRequest(ask('Which?', label))).not.toBeNull();
    expect(parseAskRequest(ask('Which?', `${label}y`))).toBeNull();
    const question = `${'q'.repeat(ASK_QUESTION_MAX - 5)}${pr(1234)}`;
    expect(parseAskRequest(ask(question, 'Go'))).not.toBeNull();
    expect(parseAskRequest(ask(`${question}?`, 'Go'))).toBeNull();
  });

  it('accepts an option label up to ASK_OPTION_LABEL_MAX and keeps it exact (#2658)', () => {
    expect(ASK_OPTION_LABEL_MAX).toBeGreaterThan(60);
    const label = `${'a'.repeat(ASK_OPTION_LABEL_MAX - 14)} (recommended)`;
    expect(label).toHaveLength(ASK_OPTION_LABEL_MAX);
    const parsed = parseAskRequest(ask('Which?', label));
    expect(parsed?.questions[0]?.options?.[0]?.label).toBe(label);
    expect(parseAskRequest(ask('Which?', `${label}!`))).toBeNull();
  });

  it('still bounds the raw payload', () => {
    expect(parseAskRequest(ask('Which?', `[[pr:${'p'.repeat(ASK_OPTION_LABEL_MAX * 4)}/1]]`))).toBeNull();
  });

  it('clips an over-long description without cutting a marker in half', () => {
    const description = `${'d'.repeat(275)}${pr(28970)} and more`;
    const result = parseAskMarkerResult(`CEZ:ASK ${JSON.stringify(ask('Which?', 'Go', description))}`);
    expect(result).toMatchObject({ kind: 'valid', normalized: true });
    const clipped = result.kind === 'valid' ? result.request.questions[0]!.options[0]!.description : undefined;
    expect(clipped).toBe('d'.repeat(275));
  });

  it('keeps a marker that fits whole when clipping', () => {
    const description = `${'d'.repeat(270)}${pr(2897)}${'e'.repeat(20)}`;
    const result = parseAskMarkerResult(`CEZ:ASK ${JSON.stringify(ask('Which?', 'Go', description))}`);
    const clipped = result.kind === 'valid' ? result.request.questions[0]!.options[0]!.description : undefined;
    expect(clipped).toBe(`${'d'.repeat(270)}${pr(2897)}${'e'.repeat(5)}`);
    expect(askVisibleText(clipped!)).toHaveLength(280);
  });
});

describe('a CEZ:ASK preview (what a publishing question would publish)', () => {
  const card = (preview: unknown) => `Drafts ready.\nCEZ:ASK ${JSON.stringify({
    id: 'post',
    preview,
    questions: [{ header: '466 POST', question: 'Post the review?', options: [{ label: 'Comment only (recommended)' }, { label: 'Don’t post' }] }],
  })}`;

  it('parses the preview with its items, hunks and recommendation', () => {
    const preview = {
      kind: 'review',
      summary: 'One bug, one nit.',
      recommendation: { state: 'comment', reason: 'Nothing blocks the merge.' },
      items: [
        { file: 'src/a.ts', line: 12, body: 'Off by one.', hunk: '@@ -10,2 +10,2 @@\n-a\n+b', severity: 'important' },
        { id: 'n1', file: 'src/b.ts', line: 3, body: 'Rename.', severity: 'nit' },
      ],
      prUrl: 'https://github.com/o/r/pull/466',
    };
    const result = parseAskMarkerResult(card(preview));
    expect(result).toMatchObject({ kind: 'valid', normalized: false, request: { preview } });
  });

  it('drops a malformed preview, never the card', () => {
    const result = parseAskMarkerResult(card({ items: [{ body: '' }], prUrl: 'javascript:x' }));
    expect(result.kind).toBe('valid');
    if (result.kind !== 'valid') return;
    expect(result.normalized).toBe(true);
    expect(result.request.preview).toBeUndefined();
    expect(result.request.questions[0]?.header).toBe('466 POST');
  });

  it('an old card without a preview parses as before', () => {
    const result = parseAskMarkerResult(card(undefined));
    expect(result).toMatchObject({ kind: 'valid', normalized: false });
    if (result.kind === 'valid') expect(result.request.preview).toBeUndefined();
  });
});

describe('PR 4242: stacked cards and a preview with an empty body', () => {
  it('turns both stacked CEZ:ASK lines into cards and leaves no JSON in the text', () => {
    const { text, results } = splitAskMarkers(PR_4242_REPLY);
    expect(text).toBe('The re-review of [[pr:shop/4242]] recommends approving.');
    expect(results.map((result) => (result.kind === 'valid' ? result.request.id : result.kind))).toEqual(['pr-4242-final-post', 'pr-466-rereview-post']);
  });

  it('keeps the review preview of the 4242 card: summary, recommendation, every item, the PR link', () => {
    const [first] = splitAskMarkers(PR_4242_REPLY).results;
    expect(first?.kind).toBe('valid');
    if (first?.kind !== 'valid') return;
    const { body: _empty, ...rest } = PR_4242_CARD.preview;
    expect(first.request.preview).toEqual(rest);
    expect(first.request.questions[0]?.options).toHaveLength(4);
  });

  it('a lone 4242 line parses as before, with its preview salvaged', () => {
    const result = parseAskMarkerResult(`Ready.\nCEZ:ASK ${JSON.stringify(PR_4242_CARD)}`);
    expect(result.kind === 'valid' && result.request.preview?.items).toHaveLength(3);
  });

  it('salvages a preview field by field and item by item', () => {
    expect(salvagePreview({ summary: 'S', body: '', recommendation: { state: 'lgtm', reason: 'Fine.' }, items: [{ body: '' }, { body: 'Keep', line: -1, severity: 'a-very-long-severity-label-here' }] }))
      .toEqual({ summary: 'S', recommendation: { reason: 'Fine.' }, items: [{ id: '2', body: 'Keep', severity: 'a-very-long-severity-lab' }] });
    expect(salvagePreview({ body: '' })).toBeUndefined();
    expect(salvagePreview('nope')).toBeUndefined();
  });

  it('keeps a recommended review state written in GitHub spelling', () => {
    const card = (state: string) => parseAskMarkerResult(`Ready.\nCEZ:ASK ${JSON.stringify({
      questions: [{ header: 'Post', question: 'Post the review?', options: [{ label: 'Post selected' }, { label: 'Discard' }] }],
      preview: { kind: 'review', recommendation: { state, reason: 'The new operation lacks a 401.' }, items: [{ id: 'a', body: 'Add a 401.' }] },
    })}`);
    for (const [state, expected] of [['request_changes', 'request-changes'], ['REQUEST_CHANGES', 'request-changes'],
      ['CHANGES_REQUESTED', 'request-changes'], ['APPROVED', 'approve'], ['Comment', 'comment']] as const) {
      const result = card(state);
      expect(result.kind === 'valid' && result.request.preview?.recommendation).toEqual({ state: expected, reason: 'The new operation lacks a 401.' });
    }
    expect(salvagePreview({ recommendation: { state: 'lgtm', reason: 'Fine.' } })).toEqual({ recommendation: { reason: 'Fine.' } });
  });

  it('one stacked card leaves the text exactly as stripAskMarker does', () => {
    const one = `Pick.\nCEZ:ASK ${JSON.stringify(PR_466_CARD)}`;
    expect(splitAskMarkers(one).text).toBe(stripAskMarker(one));
    const broken = 'Pick.\nCEZ:ASK {"questions": [}';
    expect(splitAskMarkers(broken)).toMatchObject({ text: broken, results: [{ kind: 'invalid-json' }] });
    expect(splitAskMarkers('No card here.')).toEqual({ text: 'No card here.', results: [] });
  });
});

describe('review of #2616: stacked card parsing', () => {
  const card = (id: string, question = `Question ${id}?`) =>
    `CEZ:ASK ${JSON.stringify({ id, questions: [{ header: id.slice(0, 12), question, options: [{ label: 'yes' }, { label: 'no' }] }] })}`;
  const ids = (results: ReturnType<typeof splitAskMarkers>['results']) =>
    results.map((result) => (result.kind === 'valid' ? result.request.id : result.kind));

  it('keeps reading the cards above a broken middle line, which stays as written', () => {
    const turn = ['Two questions.', card('a'), 'CEZ:ASK {"questions": [}', card('c')].join('\n');
    const { text, results } = splitAskMarkers(turn);
    expect(ids(results)).toEqual(['a', 'invalid-json', 'c']);
    expect(text).toBe('Two questions.\nCEZ:ASK {"questions": [}');
  });

  it('splits a card that sits on its own line with prose after it, once the turn ended on a card', () => {
    const turn = ['Intro.', card('a'), 'Some prose between.', card('c')].join('\n');
    const { text, results } = splitAskMarkers(turn);
    expect(ids(results)).toEqual(['a', 'c']);
    expect(text).toBe('Intro.\n\nSome prose between.');
    // A turn that ends on prose still has no card (#2586).
    expect(splitAskMarkers([card('a'), 'Thanks!'].join('\n')).results).toEqual([]);
    // A card line with prose after its JSON on the same line is not a card.
    const inline = [`${card('a')} is how I ask.`, card('c')].join('\n');
    expect(ids(splitAskMarkers(inline).results)).toEqual(['c']);
  });

  it('refuses the cards past ASK_MAX_CARDS as prose instead of leaving their JSON', () => {
    const cards = Array.from({ length: ASK_MAX_CARDS + 2 }, (_, index) => card(`k${index}`));
    const { text, results } = splitAskMarkers(cards.join('\n'));
    expect(results).toHaveLength(ASK_MAX_CARDS + 2);
    expect(results.slice(0, 2).map((result) => result.kind)).toEqual(['invalid-structure', 'invalid-structure']);
    expect(describeAskIssues(results[0]!)).toContain(`at most ${ASK_MAX_CARDS} cards`);
    expect(results.slice(2).every((result) => result.kind === 'valid')).toBe(true);
    expect(text).not.toContain('CEZ:ASK');
    expect(text).toContain('Question k0?');
  });

  it('anchors only on a CEZ:ASK that opens a line, never one inside a question text', () => {
    const inner = card('a', 'Should the agent reply with CEZ:ASK {"questions":[]} here?');
    expect(parseAskMarkerResult(`Pick.\n${inner}`)).toMatchObject({ kind: 'valid', request: { id: 'a' } });
    expect(splitAskMarkers([inner, card('b')].join('\n')).results.map((result) => result.kind)).toEqual(['valid', 'valid']);
    expect(askMarkerAttempted(`Pick.\n${inner}`)).toBe(true);
    expect(stripAskMarker(`Pick.\n${inner}`)).toBe('Pick.');
    expect(hasAskMarkerLine('Use CEZ:ASK {} for questions.')).toBe(false);
    expect(hasAskMarkerLine('Use it.\n  CEZ:ASK {}')).toBe(true);
  });

  it('still reads a card the turn ends on after prose on the same line, as main did', () => {
    const line = card('m');
    const text = `Some prose. ${line}`;
    expect(parseAskMarkerResult(text)).toMatchObject({ kind: 'valid', request: { id: 'm' } });
    expect(askMarkerAttempted(text)).toBe(true);
    expect(stripAskMarker(text)).toBe('Some prose.');
    expect(parseAskMarkerResult(`${text}\nCEZ:DONE`)).toMatchObject({ kind: 'valid', request: { id: 'm' } });
    // A failing line-start marker above it does not hide it, and the stack above still splits.
    const split = splitAskMarkers(`${card('a')}\nThen, more. ${card('b')}`);
    expect(split.results.map((result) => (result.kind === 'valid' ? result.request.id : result.kind))).toEqual(['a', 'b']);
    // Its own question text quoting `CEZ:ASK {` never anchors the parse.
    const quoting = card('q', 'Reply with CEZ:ASK {"questions":[]} here?');
    expect(parseAskMarkerResult(`Prose. ${quoting}`)).toMatchObject({ kind: 'valid', request: { id: 'q' } });
    // A mid-line mention the text does not end on stays prose.
    expect(parseAskMarkerResult('Use CEZ:ASK {} for questions.').kind).toBe('none');
  });
});

describe('review of #2616: preview item ids', () => {
  it('pins each item to its position in the agent list when an earlier item is dropped', () => {
    const preview = salvagePreview({ items: [{ body: 'One' }, { body: '' }, { body: 'Three' }, { id: 'x', body: 'Four' }] });
    expect(preview?.items).toEqual([{ id: 'p1', body: 'One' }, { id: 'p3', body: 'Three' }, { id: 'x', body: 'Four' }]);
  });

  it('replaces only a colliding id, never every id', () => {
    const preview = salvagePreview({ items: [{ id: 'a', body: 'One' }, { id: 'a', body: 'Two' }, { id: 'b', body: 'Three' }] });
    expect(preview?.items).toEqual([{ id: 'a', body: 'One' }, { id: '2', body: 'Two' }, { id: 'b', body: 'Three' }]);
  });

  it('never hands a position that an explicit id already holds', () => {
    const preview = salvagePreview({ items: [{ id: '2', body: 'One' }, { body: 'Two' }, { id: '2', body: 'Three' }] });
    const got = preview?.items?.map((item) => item.id);
    // Each item that needs an id keeps its own position (Three is the agent's item 3), never a number.
    expect(got).toEqual(['2', 'p2', 'p3']);
  });

  it('gives an id-less item beside an explicit numeric id a `p` id, never a number it shares', () => {
    const preview = salvagePreview({ items: [{ body: 'One' }, { id: '1', body: 'Two' }] });
    expect(preview?.items?.map((item) => item.id)).toEqual(['p1', '1']);
  });

  it('gives every id-less item of a valid mixed preview a `p` id, skipping one already taken', () => {
    const preview = salvagePreview({ items: [{ body: 'x' }, { id: '1', body: 'y' }, { id: 'p3', body: 'z' }, { body: 'w' }] });
    expect(preview?.items?.map((item) => item.id)).toEqual(['p1', '1', 'p3', 'p4']);
  });

  it('keeps numeric positions when no item has an id', () => {
    expect(salvagePreview({ items: [{ body: 'One' }, { body: 'Two' }] })?.items).toEqual([{ body: 'One' }, { body: 'Two' }]);
    const salvaged = salvagePreview({ items: [{ body: 'One' }, { body: '' }, { body: 'Three' }] });
    expect(salvaged?.items).toEqual([{ body: 'One' }, { id: '3', body: 'Three' }]);
  });
});

describe('mergeAskRequests (a task run raises one card)', () => {
  const one = (id: string, questions: AskQuestion[], extra: Partial<AskRequest> = {}): AskRequest => ({ id, questions, ...extra });

  it('keeps every question of every card, the last card naming the merged one', () => {
    const merged = mergeAskRequests([one('a', [question(1), { ...question(2), id: 'scope' }]), one('b', [{ ...question(3), id: 'scope' }, question(1)])]);
    expect(merged?.id).toBe('b');
    expect(merged?.questions.map((q) => q.question)).toEqual(['Question 1?', 'Question 2?', 'Question 3?']);
    expect(merged?.questions.map((q) => q.id)).toEqual([undefined, 'scope', undefined]);
    expect(parseAskRequest(merged)).not.toBeNull();
  });

  it('keeps every card\'s about, so the merged card still closes when an earlier card\'s work ends', () => {
    const merged = mergeAskRequests([
      one('a', [question(1)], { about: [{ pr: 1 }, { issue: 2 }] }),
      one('b', [question(2)], { about: [{ pr: 1 }, { pr: 3 }] }),
    ]);
    expect(merged?.about).toEqual([{ issue: 2 }, { pr: 1 }, { pr: 3 }]);
    expect(parseAskRequest(merged)).not.toBeNull();
    const many = mergeAskRequests([
      one('a', [question(1)], { about: [1, 2, 3, 4, 5].map((pr) => ({ pr })) }),
      one('b', [question(2)], { about: [{ pr: 9 }] }),
    ]);
    expect(many?.about).toHaveLength(5);
    expect(many?.about).toContainEqual({ pr: 9 });
  });

  it('returns the lone card untouched, and null for none', () => {
    const lone = one('a', [question(1)]);
    expect(mergeAskRequests([lone])).toBe(lone);
    expect(mergeAskRequests([])).toBeNull();
  });
});

describe('weak-model payload repair (#3002)', () => {
  const quoted = askJson.replace(/"question":"([^"]*)"/, '"question":"Which „$1" fits?"');
  it('reads a card with trailing junk after the closing brace', () => {
    expect(parseAskMarker(`Intro\nCEZ:ASK ${askJson} |`)).toEqual(valid);
    const { text, results } = splitAskMarkers(`Intro\nCEZ:ASK ${askJson}|`);
    expect(results[0]?.kind).toBe('valid');
    expect(text).toBe('Intro');
  });
  it('escapes an unescaped inner ASCII quote when the schema then accepts it', () => {
    expect(quoted).not.toBe(askJson);
    expect(() => JSON.parse(quoted)).toThrow();
    const card = parseAskMarker(`CEZ:ASK ${quoted} |`);
    expect(card?.questions[0]?.question).toContain('„');
  });
  it('still refuses a repaired payload the schema rejects', () => {
    const bad = '{"questions":[{"header":"h","question":"a „b" c","options":[{"label":"only"}]}]} |';
    expect(parseAskMarker(`CEZ:ASK ${bad}`)).toBeNull();
    expect(parseAskMarkerResult(`CEZ:ASK ${bad}`).kind).toBe('invalid-json');
  });
});
