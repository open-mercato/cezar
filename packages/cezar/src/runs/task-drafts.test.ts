import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { questionPreviewSchema, type ManagerAsk, type QuestionPreviewItem, type TaskAskRecord } from '@open-mercato/cezar-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { askWithTaskDrafts, draftsReportFrom, readTaskDrafts, type DraftsRun } from './task-drafts.ts';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});

const PR_URL = 'https://github.com/acme/widget/pull/12';
const CARD: ManagerAsk = {
  about: [{ task: 'acme/r1' }],
  questions: [{ header: 'Post 12', question: 'Post the draft review on [[pr:acme/12]]?', options: [{ label: 'Post' }, { label: 'Leave it' }] }],
};
const ITEMS = [
  { id: 'a', file: 'src/widget.ts', line: 42, severity: 'important', body: 'Keep this text.  \n\n  This line is indented.', hunk: '@@ -4 +4 @@' },
  { id: 'b', file: 'src/widget.ts', line: 49, body: 'Use the saved value.' },
  { id: 'c', file: 'src/counter.ts', line: 12, body: 'Handle zero.' },
  { id: 'd', file: 'src/panel.ts', line: 23, body: 'Close the panel after saving.' },
] satisfies QuestionPreviewItem[];
const PREVIEW = { kind: 'review', body: 'Review overview.\n', items: ITEMS, prUrl: PR_URL } as const;

const JUDGE = [
  'Verdict: changes — the widget can reset.',
  '',
  '## Findings',
  '- `src/widget.ts:42` — **important** shows the default on reload.',
  '- `src/badge.tsx:7` — (nit) unused import.',
  '',
  '## Draft inline review comments',
  '### 1. `src/widget.ts:42`',
  '> The widget resets on reload.  ',
  '>',
  '> Move the read after restoration:',
  '> ```ts',
  '>   restoreWidget();',
  '> ```',
  '```diff',
  '@@ -40,3 +40,3 @@',
  '-const count = 0;',
  '```',
  '',
  '### 2. `src/counter.ts:12` (nit)',
  '> Keep the saved count.',
  '',
  '## Summary',
  'The suggested comments are ready.',
].join('\n');

function taskCard(extra: Partial<TaskAskRecord> = {}): TaskAskRecord {
  return {
    requestId: 'req-1', askedAt: '2026-01-02T03:04:05.000Z', cardId: 'post',
    questions: [{ header: 'Review', question: 'Post the inline review comments?', options: [{ label: 'Post' }, { label: 'Skip' }] }],
    ...extra,
  };
}

function marker(id: string, preview: unknown): string {
  return `CEZ:ASK ${JSON.stringify({ id, questions: taskCard().questions, preview })}`;
}

describe('drafts-extract: stored review previews', () => {
  let dataDir: string;
  const run = (extra: Partial<DraftsRun> = {}): DraftsRun => ({
    id: 'r1', createdAt: '2026-01-02T03:04:05.000Z', workflow: 'review-pr', referencedPullRequestUrl: PR_URL, ...extra,
  });
  const put = (path: string, text: string) => {
    const file = join(dataDir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  const event = (text: string, seq: number, stepId = 'judge') =>
    `${JSON.stringify({ type: 'text', text, stepId, seq, ts: '2026-01-02T03:04:05.000Z' })}\n`;
  const read = (record = run(), card = CARD) => readTaskDrafts('acme', dataDir, record, card);

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-drafts-extract-'));
    vi.mocked(open).mockClear();
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  it('uses the linked task’s open four-item preview ahead of prose and the original judge summary', async () => {
    put('runs/r1.ndjson', event(JUDGE, 1));
    const record = run({
      asks: [taskCard({ preview: { ...PREVIEW, items: ITEMS }, about: [{ pr: 12 }] })],
      graphState: { loops: {}, taken: [], outputs: { judge: { verdict: 'changes', summary: JUDGE } } },
    });
    const recovered = await askWithTaskDrafts(CARD, [{ projectId: 'acme', dataDir, runs: () => [record] }]);
    expect(recovered.preview).toEqual({ ...PREVIEW, report: 'acme/r1' });
    expect(questionPreviewSchema.safeParse(recovered.preview).success).toBe(true);
    const explicit = { ...CARD, preview: { summary: 'The card already says what to post.' } };
    expect(await askWithTaskDrafts(explicit, [])).toBe(explicit);
  });

  it('reads the drafts a dispatched child stored, under the child’s report, at the root’s reviewed commit', async () => {
    const head = 'a'.repeat(40);
    const root = run({ prHead: { number: 12, headSha: head } } as Partial<DraftsRun>);
    const child = run({
      id: 'r1-child', dispatch: { rootRunId: 'r1', parentRunId: 'r1' },
      asks: [taskCard({ preview: PREVIEW, about: [{ pr: 12 }] })],
    });
    const recovered = await askWithTaskDrafts(CARD, [{ projectId: 'acme', dataDir, runs: () => [root, child] }]);
    expect(recovered.preview).toEqual({ ...PREVIEW, report: 'acme/r1-child', reviewHeadSha: head });
  });

  it('picks the newest drafts across the review’s dispatch tree', async () => {
    const older = { ...PREVIEW, body: 'Older root drafts.\n' };
    const newer = { ...PREVIEW, body: 'Newer child drafts.\n' };
    const root = run({ asks: [taskCard({ preview: older, about: [{ pr: 12 }], askedAt: '2026-01-02T04:00:00.000Z' })] });
    const child = run({
      id: 'r1-child', createdAt: '2026-01-02T04:30:00.000Z', dispatch: { rootRunId: 'r1', parentRunId: 'r1' },
      asks: [taskCard({ preview: newer, about: [{ pr: 12 }], askedAt: '2026-01-02T05:00:00.000Z' })],
    });
    const sources = (runs: DraftsRun[]) => [{ projectId: 'acme', dataDir, runs: () => runs }];
    expect((await askWithTaskDrafts(CARD, sources([root, child]))).preview).toMatchObject({ body: newer.body, report: 'acme/r1-child' });
    // The root re-asked after its child: its drafts are the newest now.
    const reasked = run({ asks: [taskCard({ preview: older, about: [{ pr: 12 }], askedAt: '2026-01-02T06:00:00.000Z' })] });
    expect((await askWithTaskDrafts(CARD, sources([reasked, child]))).preview).toMatchObject({ body: older.body, report: 'acme/r1' });
  });

  it('never takes the drafting task from a [[task:…]] chip in the card text', async () => {
    const record = run({ asks: [taskCard({ preview: PREVIEW, about: [{ pr: 12 }] })] });
    const chipOnly: ManagerAsk = { questions: CARD.questions.map((question) => ({ ...question, question: 'Post the drafts from [[task:acme/r1]] on [[pr:acme/12]]?' })) };
    expect(await askWithTaskDrafts(chipOnly, [{ projectId: 'acme', dataDir, runs: () => [record] }])).toBe(chipOnly);
  });

  it('credits no run with drafts its own ask says came from another task', async () => {
    const foreign = taskCard({ preview: PREVIEW, about: [{ pr: 12 }], questions: [{ header: 'Review', question: 'Post the review from [[task:acme/other]]?', options: [{ label: 'Post' }, { label: 'Skip' }] }] });
    expect(await read(run({ asks: [foreign] }))).toBeUndefined();
  });

  describe('a card that names only its PR', () => {
    const prCard: ManagerAsk = {
      about: [{ pr: 12 }],
      questions: [{ header: 'Review', question: 'What should happen with this PR’s review drafts?', options: [{ label: 'Post' }, { label: 'Leave it' }] }],
    };

    it('reads the drafts a dispatched child of the review that names the PR wrote', async () => {
      const root = run({ id: 'rev' });
      const child = run({
        id: 'rev-child', referencedPullRequestUrl: undefined, dispatch: { rootRunId: 'rev', parentRunId: 'rev' },
        asks: [taskCard({ preview: { kind: 'review', body: 'Child drafts.\n', items: ITEMS } })],
      });
      const other = run({ id: 'unrelated', referencedPullRequestUrl: 'https://github.com/acme/widget/pull/99' });
      const recovered = await askWithTaskDrafts(prCard, [{ projectId: 'acme', dataDir, runs: () => [other, root, child] }]);
      expect(recovered.preview).toMatchObject({ body: 'Child drafts.\n', report: 'acme/rev-child', prUrl: PR_URL });
    });

    it('finds a review of a PR in a repository other than the project’s', async () => {
      const elsewhere = 'https://github.com/upstream-org/upstream-widget/pull/12';
      const review = run({ id: 'rev', referencedPullRequestUrl: elsewhere, asks: [taskCard({ preview: { ...PREVIEW, prUrl: elsewhere } })] });
      const recovered = await askWithTaskDrafts(prCard, [{ projectId: 'acme', dataDir, runs: () => [review] }]);
      expect(recovered.preview).toMatchObject({ report: 'acme/rev', prUrl: elsewhere });
    });

    it('borrows nothing when the number names PRs in two repositories', async () => {
      const a = run({ id: 'a', asks: [taskCard({ preview: PREVIEW })] });
      const b = run({ id: 'b', referencedPullRequestUrl: 'https://github.com/other-org/gadget/pull/12', asks: [taskCard({ preview: { ...PREVIEW, prUrl: 'https://github.com/other-org/gadget/pull/12' } })] });
      expect(await askWithTaskDrafts(prCard, [{ projectId: 'acme', dataDir, runs: () => [a, b] }])).toEqual({ ...prCard, draftsLookup: 'ambiguous' });
    });

    it('never borrows newer drafts from a run that records the number without its repository', async () => {
      const mine = run({ id: 'mine', asks: [taskCard({ preview: { kind: 'review', body: 'Drafts for this repository.\n', items: ITEMS }, askedAt: '2026-01-02T04:00:00.000Z' })] });
      // The same number in another project's repository, known only as "#12": no URL, no repository.
      const bare = run({
        id: 'bare', referencedPullRequestUrl: undefined, markerRefs: { pr: 12 },
        asks: [taskCard({ preview: { kind: 'review', body: 'Drafts for another repository.\n', items: ITEMS }, askedAt: '2026-01-02T05:00:00.000Z' })],
      });
      const sources = [{ projectId: 'acme', dataDir, runs: () => [mine] }, { projectId: 'other', dataDir, runs: () => [bare] }];
      const recovered = await askWithTaskDrafts(prCard, sources);
      expect(recovered.preview).toMatchObject({ body: 'Drafts for this repository.\n', report: 'acme/mine', prUrl: PR_URL });
      expect(await askWithTaskDrafts(prCard, [sources[1]!])).toBe(prCard);
    });

    it('reads a blind card’s drafts once, not on every read of it', async () => {
      put('runs/memo.ndjson', event(JUDGE, 1));
      const review = run({ id: 'memo', graphState: { loops: {}, taken: [], outputs: { judge: { verdict: 'changes', summary: JUDGE } } } });
      const sources = [{ projectId: 'acme', dataDir, runs: () => [review] }];
      const first = await askWithTaskDrafts(prCard, sources);
      expect(first.preview).toMatchObject({ report: 'acme/memo' });
      const opened = vi.mocked(open).mock.calls.length;
      expect(opened).toBeGreaterThan(0);
      expect((await askWithTaskDrafts(prCard, sources)).preview).toEqual(first.preview);
      expect(vi.mocked(open).mock.calls.length).toBe(opened);
    });

    it('drops a stored lookup verdict and finds the drafts once the number is unambiguous', async () => {
      const review = run({ id: 'again', asks: [taskCard({ preview: PREVIEW })] });
      const stale = { ...prCard, draftsLookup: 'ambiguous' as const };
      const recovered = await askWithTaskDrafts(stale, [{ projectId: 'acme', dataDir, runs: () => [review] }]);
      expect(recovered.draftsLookup).toBeUndefined();
      expect(recovered.preview).toMatchObject({ report: 'acme/again', prUrl: PR_URL });
    });
  });

  it('reads the judge summary when nothing newer is stored and uses the entire draft section over the findings', async () => {
    const record = run({ graphState: { loops: {}, taken: [], outputs: { judge: { verdict: 'changes', summary: JUDGE } } } });
    const preview = await read(record);
    expect(preview).toMatchObject({
      kind: 'review', report: 'acme/r1', prUrl: PR_URL,
      recommendation: { state: 'request-changes', reason: 'the widget can reset.' },
    });
    expect(preview?.items).toEqual([
      { id: expect.any(String), file: 'src/widget.ts', line: 42, severity: 'important', body: 'The widget resets on reload.  \n\nMove the read after restoration:\n```ts\n  restoreWidget();\n```', hunk: '@@ -40,3 +40,3 @@\n-const count = 0;' },
      { id: expect.any(String), file: 'src/counter.ts', line: 12, severity: 'nit', body: 'Keep the saved count.' },
    ]);
  });

  it('keeps the diff side and rationale with the original ID of a stored review comment', async () => {
    put('artifacts/r1/review.json', JSON.stringify({
      report: 'acme/r1',
      comments: [{ id: 'legacy-id', path: 'src/old.ts', line: 42, side: 'LEFT', why: 'The old branch handled cancellation.', body: 'Keep cancellation.' }],
    }));
    expect((await read())?.items).toEqual([
      { id: 'legacy-id', file: 'src/old.ts', line: 42, side: 'LEFT', why: 'The old branch handled cancellation.', body: 'Keep cancellation.' },
    ]);
  });

  it('recovers a trailing explicit legacy marker from the assistant messages', async () => {
    put('runs/r1.ndjson', event(`${JUDGE}\n${marker('post', PREVIEW)}`, 1) + event(JUDGE, 2));
    expect(await read()).toEqual({ ...PREVIEW, report: 'acme/r1' });

    const bodyOnly = { kind: 'review', body: 'Approve with this exact review body.\n' };
    put('runs/r1.ndjson', event(marker('post', bodyOnly), 1));
    expect(await read()).toMatchObject(bodyOnly);
  });

  it('keeps task-authored positions when relaying an explicit preview', async () => {
    const preview = { ...PREVIEW, items: ITEMS.map(({ id: _id, ...item }) => item) };
    put('runs/r1.ndjson', event(marker('post', preview), 1));
    expect(await read()).toEqual({ ...preview, report: 'acme/r1' });
    const record = run({ asks: [taskCard({ preview })] });
    expect(await read(record)).toEqual({ ...preview, report: 'acme/r1' });
  });

  it('keeps generated IDs across reordering and omissions, including comments at the same line', async () => {
    const first = { file: 'src/widget.ts', line: 42, body: 'Restore the saved value.' };
    const second = { ...first, body: 'Check the value on reload.' };
    const omitted = { ...first, line: 17 };
    const save = (...items: QuestionPreviewItem[]) => put('artifacts/r1/review.json', JSON.stringify({ items }));
    save(omitted, first, second, first);
    const record = run();
    const original = await read(record);
    const ids = original?.items?.map((item) => item.id) ?? [];
    expect(original?.recoveredItems).toBe(true);
    expect(questionPreviewSchema.safeParse(original).success).toBe(true);
    expect(ids).toHaveLength(4);
    expect(ids.every((id) => typeof id === 'string')).toBe(true);
    expect(new Set(ids).size).toBe(4);

    save(second, first, omitted, first);
    expect((await read(record))?.items?.map((item) => item.id)).toEqual([ids[2], ids[1], ids[0], ids[3]]);
    save(first, second);
    expect((await read(record))?.items?.map((item) => item.id)).toEqual([ids[1], ids[2]]);
  });

  it('skips closed and unrelated stored cards, including their legacy markers', async () => {
    put('runs/r1.ndjson', event(marker('old', PREVIEW), 1) + event(marker('other-pr', { ...PREVIEW, prUrl: PR_URL.replace('/12', '/13') }), 2));
    const record = run({ asks: [
      taskCard({ cardId: 'old', preview: { ...PREVIEW, items: ITEMS }, closed: { reason: 'dismissed', at: '2026-01-02T04:00:00Z' } }),
      taskCard({ cardId: 'other-pr', preview: { items: ITEMS }, about: [{ pr: 13 }] }),
      taskCard({ cardId: 'other-task', preview: { items: ITEMS, report: 'acme/r2' } }),
      taskCard({ cardId: 'settings', preview: { items: [{ body: 'A settings choice.' }] }, questions: [{ header: 'Scope', question: 'Which setting?', options: [] }] }),
    ] });
    expect(await read(record)).toBeUndefined();
    expect(await read(record, { ...CARD, about: [{ task: 'acme/r1', ask: 'old' }] })).toBeUndefined();
    expect(await read(record, { ...CARD, about: [{ task: 'acme/r1', ask: 'gone' }] })).toBeUndefined();
  });

  it('does not borrow a preview after a newer blind marker or withdrawal in the legacy transcript', async () => {
    put('runs/r1.ndjson', event(marker('post', PREVIEW), 1) + event(marker('post', undefined), 2));
    expect(await read()).toBeUndefined();
    put('runs/r1.ndjson', event(marker('post', PREVIEW), 1) + event('CEZ:ASK-CLOSE post The draft changed.', 2));
    expect(await read()).toBeUndefined();
  });

  it('requires the destination project, PR number, repository and task to agree', async () => {
    put('runs/r1.ndjson', event(JUDGE, 1));
    const sources = [{ projectId: 'acme', dataDir, runs: () => [run()] }];
    for (const card of [
      { ...CARD, about: [{ task: 'elsewhere/r1' }] },
      { ...CARD, about: [{ task: 'acme/r2' }] },
      { ...CARD, about: [{ task: 'acme/r1' }, { pr: 13 }] },
      { ...CARD, questions: CARD.questions.map((question) => ({ ...question, question: 'Post the draft review on [[pr:elsewhere/12]]?' })) },
    ]) {
      expect(await askWithTaskDrafts(card, sources)).toBe(card);
    }
    const otherRepo = { ...PREVIEW, prUrl: 'https://github.com/elsewhere/other/pull/12' };
    expect(await read(run({ asks: [taskCard({ preview: { ...otherRepo, items: ITEMS } })] }))).not.toMatchObject(otherRepo);
    put('runs/r1.ndjson', '');
    put('artifacts/r1/review-report.md', `# Review of PR #13\n\n${JUDGE}`);
    expect(await read()).toBeUndefined();
    put('artifacts/r1/review-report.md', `# Review of [[task:acme/r2]]\n\n${JUDGE}`);
    expect(await read()).toBeUndefined();
  });

  it('uses review assets before handoff and step results and validates their metadata', async () => {
    put('runs/r1.ndjson', event('Done.', 1));
    put('runs/r1.handoff.md', `# Handoff\n\n## Resume notes\n${JUDGE}`);
    expect((await read())?.items).toHaveLength(2);
    put('artifacts/r1/review-report.md', JUDGE);
    put('artifacts/r1/review.json', JSON.stringify({
      verdict: 'approve', prUrl: PR_URL, summary: 'Looks fine.',
      links: [{ label: 'Bad link', url: 'file:///unrelated' }],
      comments: [{ path: 'src/widget.ts', line: '9', comment: '  Leave this as written.\n', severity: 'x'.repeat(25), diff_hunk: '@@ -9 +9 @@' }],
    }));
    expect(await read()).toEqual({
      kind: 'review', report: 'acme/r1', prUrl: PR_URL, summary: 'Looks fine.', recoveredItems: true,
      recommendation: { state: 'approve', reason: 'Looks fine.' },
      items: [{ id: expect.any(String), file: 'src/widget.ts', line: 9, body: '  Leave this as written.\n', hunk: '@@ -9 +9 @@' }],
    });
    put('artifacts/r1/review.json', JSON.stringify({ prUrl: 'https://github.com/acme/widget/pull/23', items: ITEMS }));
    expect((await read())?.items).toHaveLength(2);
  });

  it('leaves prose, nested checkout diff and impact findings without publish previews', async () => {
    put('runs/r1.ndjson', event('Draft notes only.\n- src/notes.ts:1 — We could mention this later.', 1, 'task'));
    put('artifacts/r1/review.json', JSON.stringify({ schema_version: 4, findings: ITEMS }));
    put('artifacts/r1/review-report.md', 'Checkout evidence:\n```diff\n## Draft comments\nsrc/widget.ts:1 — an example from the checkout\n```');
    const record = run({
      graphState: { loops: {}, taken: [], outputs: { checkout: { diff: JUDGE }, correctness: { summary: JUDGE } } },
    });
    expect(await read(record)).toBeUndefined();
    const planning = { ...CARD, questions: [{ header: 'Plan', question: 'Approve merging [[pr:acme/12]]?', options: [] }] };
    expect(await askWithTaskDrafts(planning, [{ projectId: 'acme', dataDir, runs: () => [record] }])).toBe(planning);
  });

  it('rejects oversized bodies or duplicate supplied IDs and preserves valid supplied IDs', async () => {
    const save = (items: unknown[]) => put('artifacts/r1/review.json', JSON.stringify({ items }));
    save([{ file: 'src/widget.ts', line: 42, body: 'x'.repeat(8001) }, ITEMS[0]]);
    expect(await read()).toBeUndefined();
    save([{ id: 'a', body: 'A' }, { id: 'a', body: 'B' }]);
    expect(await read()).toBeUndefined();
    save([{ id: '2', body: 'A' }, { body: 'B' }]);
    expect((await read())?.items?.map((item) => item.id)).toEqual(['2', expect.any(String)]);
  });

  it('memoizes recovery and invalidates when files, snapshots or cards change', async () => {
    const record = run();
    const card = { ...CARD, id: 'post-a' };
    const report = (body: string) => JSON.stringify({ items: [{ body }] });
    expect(await read(record, card)).toBeUndefined();
    const file = put('artifacts/r1/review.json', report('First body.'));
    const mtime = new Date('2026-01-02T03:04:05.000Z');
    utimesSync(file, mtime, mtime);
    const first = await read(record, card);
    expect(first?.items?.[0]?.body).toBe('First body.');
    expect(await read(record, card)).toEqual(first);
    expect(await read({ ...record }, { ...card })).toEqual(first);
    expect(open).toHaveBeenCalledTimes(1);

    put('artifacts/r1/review.json', report('Other body.'));
    utimesSync(file, mtime, mtime);
    expect((await read(record, card))?.items?.[0]?.body).toBe('Other body.');
    expect(open).toHaveBeenCalledTimes(2);
    expect((await read({ ...record, createdAt: '2026-01-02T03:04:06.000Z' }, card))?.items?.[0]?.body).toBe('Other body.');
    expect(open).toHaveBeenCalledTimes(3);
    expect((await read(record, { ...card, id: 'post-b' }))?.items?.[0]?.body).toBe('Other body.');
    expect(open).toHaveBeenCalledTimes(4);

    // A later explicit ASK takes precedence over the same files without opening them.
    record.asks = [taskCard({ preview: { ...PREVIEW, items: ITEMS } })];
    expect(await read(record, card)).toEqual({ ...PREVIEW, report: 'acme/r1' });
    expect(open).toHaveBeenCalledTimes(4);
  });

  it('invalidates on summary changes within the same run and a newer explicit transcript marker', async () => {
    put('runs/r1.ndjson', event('Done.', 1));
    const outputs = { judge: { verdict: 'changes' as const, summary: JUDGE } };
    const record = run({ graphState: { loops: {}, taken: [], outputs } });
    expect((await read(record))?.items?.[1]?.body).toBe('Keep the saved count.');
    outputs.judge.summary = JUDGE.replace('Keep the saved count.', 'Restore the saved count.');
    expect((await read(record))?.items?.[1]?.body).toBe('Restore the saved count.');

    put('runs/r1.ndjson', event('Done.', 1) + event(marker('post', PREVIEW), 2));
    expect(await read(record)).toEqual({ ...PREVIEW, report: 'acme/r1' });
  });

  it('skips symlinks, special files and oversized artifacts', async () => {
    const outside = put('unrelated/notes.md', JUDGE);
    mkdirSync(join(dataDir, 'artifacts'), { recursive: true });
    put('unrelated/review-report.md', JUDGE);
    const dir = join(dataDir, 'artifacts/r1');
    symlinkSync(dirname(outside), dir, 'dir');
    expect(await read()).toBeUndefined();
    rmSync(dir);
    mkdirSync(dir);
    symlinkSync(outside, join(dir, 'review-report.md'));
    expect(await read()).toBeUndefined();
    if (process.platform !== 'win32') {
      execFileSync('mkfifo', [join(dir, 'review.json')], { timeout: 1_000 });
      expect(await read()).toBeUndefined();
    }
    rmSync(join(dir, 'review-report.md'));
    const large = put('artifacts/r1/review-report.md', JUDGE);
    const record = run();
    expect((await read(record))?.items).toHaveLength(2);
    truncateSync(large, 2 * 1024 * 1024);
    expect(await read(record)).toBeUndefined();
    rmSync(large);
    symlinkSync(outside, large);
    expect(await read(record)).toBeUndefined();
  });
});

describe('draftsReportFrom', () => {
  const root = { id: 'root' } as DraftsRun;
  const child = { id: 'child', dispatch: { rootRunId: 'root', parentRunId: 'root' } } as DraftsRun;
  const other = { id: 'other' } as DraftsRun;
  const runs = new Map([root, child, other].map((run) => [run.id, run]));
  const find = (id: string) => runs.get(id);
  const preview = (report?: string) => ({ kind: 'review' as const, body: 'Synthetic summary.', ...(report ? { report } : {}) });

  it('keeps a report in the drafting run’s dispatch tree and points any other at the drafting run', () => {
    expect(draftsReportFrom(preview('widget/child'), 'widget', root, find).report).toBe('widget/child');
    expect(draftsReportFrom(preview('widget/root'), 'widget', child, find).report).toBe('widget/root');
    for (const report of ['widget/other', 'widget/missing', 'gadget/child', undefined]) {
      expect(draftsReportFrom(preview(report), 'widget', root, find).report).toBe('widget/root');
    }
  });
});
