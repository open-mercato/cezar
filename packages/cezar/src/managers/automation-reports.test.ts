import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationDefinition } from '@open-mercato/cezar-contract';
import type { RunRecord, RunStore } from '../runs/store.ts';
import type { AutomationRunReport, GoalRoutineRunReport } from './engine.ts';
import { condenseRunText, finalAssistantText, runAsksForAction, watchAutomationReports } from './automation-reports.ts';

describe('automation reports', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-automation-reports-unit-'));
    mkdirSync(join(dataDir, 'runs'));
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  it('reads the last assistant message whole, without CEZ control lines', () => {
    const lines = [
      { type: 'text', text: 'first draft', seq: 1 },
      { type: 'tool-call', tool: 'Bash', seq: 2 },
      { type: 'text', text: `# Brief\n${'x'.repeat(3_000)}\nCEZ:ROUTINE-FOLLOW-UP {"state":"action","key":"library-card","title":"Renew the card","evidence":"It expires Friday."}\nCEZ:TITLE=brief\nCEZ:DONE`, seq: 3 },
      { type: 'done', seq: 4 },
    ];
    writeFileSync(join(dataDir, 'runs', 'r1.ndjson'), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
    expect(finalAssistantText(dataDir, 'r1')).toBe(`# Brief\n${'x'.repeat(3_000)}`);
    expect(finalAssistantText(dataDir, 'missing')).toBeUndefined();
  });

  it('reports a settled linked run once per outcome, never history, children or a cancel', async () => {
    const store = Object.assign(new EventEmitter(), { listRuns: () => [{ id: 'old', status: 'running' }] }) as unknown as RunStore;
    const reports: AutomationRunReport[] = [];
    const definition = { id: 'a1', name: 'Brief', report: { managerId: 'm1', mode: 'post-result' } } as AutomationDefinition;
    const unlinked = { id: 'a2', name: 'Plain' } as AutomationDefinition;
    let answer: ReturnType<Parameters<typeof watchAutomationReports>[0]['report']> = 'posted';
    const unlink = vi.fn();
    const off = watchAutomationReports({
      projectId: () => 'alpha',
      dataDir,
      store,
      automation: (id) => (id === 'a1' ? definition : id === 'a2' ? unlinked : undefined),
      report: (input) => { reports.push(input); return answer; },
      unlink,
      enabled: () => true,
    });
    const trigger = (automationId: string): Partial<RunRecord> => ({ automationTrigger: { automationId, automationRevision: 1, receiptId: 'r', trigger: 'schedule', occurrenceAt: '' } });
    const emit = (run: Partial<RunRecord>) => store.emit('run', { finishedAt: '2026-11-12T07:50:00.000Z', ...run } as RunRecord);
    emit({ id: 'new', status: 'running', ...trigger('a1') });
    emit({ id: 'new', status: 'review', ...trigger('a1') });
    emit({ id: 'new', status: 'done', ...trigger('a1') });
    emit({ id: 'plain', status: 'running', ...trigger('a2') });
    emit({ id: 'plain', status: 'done', ...trigger('a2') });
    emit({ id: 'child', status: 'running', ...trigger('a1'), dispatch: { parentRunId: 'new' } as RunRecord['dispatch'] });
    emit({ id: 'child', status: 'done', ...trigger('a1'), dispatch: { parentRunId: 'new' } as RunRecord['dispatch'] });
    emit({ id: 'stopped', status: 'running', ...trigger('a1') });
    emit({ id: 'stopped', status: 'cancelled', ...trigger('a1') });
    emit({ id: 'old', status: 'failed', error: 'Not logged in', ...trigger('a1') });
    await vi.waitFor(() => expect(reports).toHaveLength(2));
    expect(reports.map(({ runId, outcome, reason }) => ({ runId, outcome, reason }))).toEqual([
      { runId: 'new', outcome: 'success', reason: undefined },
      { runId: 'old', outcome: 'failure', reason: 'Not logged in' },
    ]);
    expect(reports[0]?.attentionKeys).toContain('task-finished:alpha:new:2026-11-12T07:50:00.000Z');
    answer = 'gone';
    emit({ id: 'later', status: 'running', ...trigger('a1') });
    emit({ id: 'later', status: 'done', ...trigger('a1') });
    await vi.waitFor(() => expect(unlink).toHaveBeenCalledWith('a1'));
    off();
    expect(store.listenerCount('run')).toBe(0);
  });

  it('routes a goal routine to its goal: summary by default, a saved choice kept, cancels and manual runs too', async () => {
    const store = Object.assign(new EventEmitter(), { listRuns: () => [] }) as unknown as RunStore;
    const goalReports: GoalRoutineRunReport[] = [];
    const workspace: AutomationRunReport[] = [];
    const definitions: Record<string, AutomationDefinition> = {
      fresh: { id: 'fresh', name: 'Daily notes brief' } as AutomationDefinition,
      quiet: { id: 'quiet', name: 'Quiet', report: { managerId: 'm1', mode: 'none' } } as AutomationDefinition,
      plain: { id: 'plain', name: 'Plain', report: { managerId: 'm1', mode: 'post-result' } } as AutomationDefinition,
    };
    writeFileSync(join(dataDir, 'runs', 'r1.ndjson'), `${JSON.stringify({ type: 'text', text: 'Filed 3 notes.\nCEZ:DONE' })}\n`);
    const off = watchAutomationReports({
      projectId: () => 'alpha',
      dataDir,
      store,
      automation: (id) => definitions[id],
      report: (input) => { workspace.push(input); return 'posted'; },
      goalOf: (projectId, automationId) => (projectId === 'alpha' && automationId !== 'plain' ? { managerId: 'm1', goalId: 'daily' } : undefined),
      reportGoal: (input) => { goalReports.push(input); return 'posted'; },
      unlink: vi.fn(),
      enabled: () => true,
    });
    const trigger = (automationId: string, kind: 'schedule' | 'manual' = 'schedule'): Partial<RunRecord> => ({ automationTrigger: { automationId, automationRevision: 1, receiptId: 'r', trigger: kind, occurrenceAt: '' } });
    const settle = (id: string, status: RunRecord['status'], automationId: string, kind?: 'schedule' | 'manual') => {
      store.emit('run', { id, status: 'running', ...trigger(automationId, kind) } as RunRecord);
      store.emit('run', { id, status, finishedAt: '2026-12-02T07:50:00.000Z', ...trigger(automationId, kind) } as RunRecord);
    };
    settle('r1', 'review', 'fresh', 'manual');
    settle('r2', 'cancelled', 'fresh');
    settle('r3', 'done', 'quiet');
    settle('r4', 'cancelled', 'plain');
    settle('r5', 'done', 'plain');
    await vi.waitFor(() => expect(goalReports).toHaveLength(3));
    await vi.waitFor(() => expect(workspace).toHaveLength(1));
    expect(goalReports.map(({ runId, goalId, mode, outcome, text }) => ({ runId, goalId, mode, outcome, text }))).toEqual([
      { runId: 'r1', goalId: 'daily', mode: 'post-result', outcome: 'success', text: 'Filed 3 notes.' },
      { runId: 'r2', goalId: 'daily', mode: 'post-result', outcome: 'cancelled', text: undefined },
      { runId: 'r3', goalId: 'daily', mode: 'none', outcome: 'success', text: undefined },
    ]);
    // A routine no goal links keeps the workspace report, and a cancel there stays unreported.
    expect(workspace.map(({ runId }) => runId)).toEqual(['r5']);
    off();
  });

  it('hands a routine task waiting on a question to its manager once per question, whatever the report mode', async () => {
    const store = Object.assign(new EventEmitter(), { listRuns: () => [] }) as unknown as RunStore;
    const definitions: Record<string, AutomationDefinition> = {
      failures: { id: 'failures', name: 'Nightly', report: { managerId: 'm1', mode: 'notify-on-failure' } } as AutomationDefinition,
      goal: { id: 'goal', name: 'Goal routine' } as AutomationDefinition,
      plain: { id: 'plain', name: 'Unlinked' } as AutomationDefinition,
    };
    const followed: Array<[string | undefined, string, string]> = [];
    const off = watchAutomationReports({
      projectId: () => 'alpha',
      dataDir,
      store,
      automation: (id) => definitions[id],
      report: () => 'posted',
      goalOf: (_projectId, automationId) => (automationId === 'goal' ? { managerId: 'm2', goalId: 'g1' } : undefined),
      followWait: (managerId, projectId, run) => { followed.push([managerId, projectId, run.id]); },
      unlink: vi.fn(),
      enabled: () => true,
    });
    const ask = (requestId: string) => ({ requestId, cardId: 'cezar-next-step', questions: [{ header: 'Next step', question: 'How should it go on?', options: [{ label: 'A' }, { label: 'B' }] }], askedAt: '2026-12-02T07:50:00.000Z' });
    const wait = (id: string, automationId: string, requestId?: string) => store.emit('run', {
      id, status: 'waiting', automationTrigger: { automationId, automationRevision: 1, receiptId: 'r', trigger: 'schedule', occurrenceAt: '' },
      ...(requestId ? { askParked: true, asks: [ask(requestId)] } : {}),
    } as unknown as RunRecord);
    wait('w1', 'failures');
    wait('w1', 'failures', 'q1');
    wait('w1', 'failures', 'q1');
    wait('w2', 'goal', 'q2');
    wait('w3', 'plain', 'q3');
    await vi.waitFor(() => expect(followed).toHaveLength(3));
    // An unlinked routine still hands its wait over: the engine gives it to the project's workspace.
    expect(followed).toEqual([['m1', 'alpha', 'w1'], ['m2', 'alpha', 'w2'], [undefined, 'alpha', 'w3']]);
    off();
  });

  it('condenses a run to a few lines and spots an ask', () => {
    expect(condenseRunText('## Today\n\n```\ncode\n```\n- a\n- b')).toBe('Today\n- a\n- b');
    expect(condenseRunText('1\n2\n3\n4\n5')).toBe('1\n2\n3\n4\n…');
    expect(condenseRunText(`${'x'.repeat(200)}`)).toBe(`${'x'.repeat(159)}…`);
    expect(condenseRunText('  \n')).toBeUndefined();
    expect(runAsksForAction('Filed 3 notes.')).toBe(false);
    expect(runAsksForAction('Should I archive them?')).toBe(true);
    expect(runAsksForAction('Action required: renew the token.')).toBe(true);
    expect(runAsksForAction('Please confirm the new folder.')).toBe(true);
    expect(runAsksForAction(undefined)).toBe(false);
  });

  it('condenses to valid markdown: closes a cut code span and never cuts a table', () => {
    // The cut lands inside a code span: it is closed after the ellipsis, not left open.
    const span = condenseRunText(`Notes are in \`/tmp/${'a'.repeat(200)}\` for later.`)!;
    expect(span.endsWith('…`')).toBe(true);
    expect(span.match(/`/g)).toHaveLength(2);
    // A table past the line budget is left out whole; an ellipsis stands in and the text after it stays.
    const lead = 'Two items need a look.';
    const table = '| Item | Note |\n|---|---|\n| one | first |\n| two | second |';
    expect(condenseRunText(`${lead}\nBoth are new.\n\n${table}\n\nDone.`)).toBe(`${lead}\nBoth are new.\n\n…\n\nDone.`);
    // A table that fits stays whole, set apart by blank lines from the text around it.
    const small = '| Item |\n|---|';
    expect(condenseRunText(`${lead}\n${small}\nDone.`)).toBe(`${lead}\n\n${small}\n\nDone.`);
    expect(condenseRunText(`${lead}\n${small}\nDone.\nMore.`)).toBe(`${lead}\n\n${small}\n\nDone.\n…`);
    // Two tables stay two tables; the one that does not fit goes, and the ellipsis stays out of the first.
    expect(condenseRunText(`${lead}\n${small}\n\n| a |\n|---|\n| b |`)).toBe(`${lead}\n\n${small}\n\n…`);
  });

  it('keeps what follows a table that opens the message and does not fit', () => {
    // A left-out table and a cut tail each get their ellipsis; the text between them stays.
    expect(condenseRunText('A.\nB.\nC.\n| a |\n|---|\n| b |\nD.\nE.')).toBe('A.\nB.\nC.\n\n…\n\nD.\n…');
    const long = '| A |\n|---|\n| 1 |\n| 2 |\n| 3 |';
    expect(condenseRunText(`${long}\n\nFiled two notes.\nSkipped one.`)).toBe('…\n\nFiled two notes.\nSkipped one.');
    // A row over the line limit is never cut mid-row.
    expect(condenseRunText(`| ${'x'.repeat(200)} |\n|---|\n\nAll done.`)).toBe('…\n\nAll done.');
  });

  it('pairs code spans the way markdown does', () => {
    const pad = 'w'.repeat(150);
    // An escaped backtick and a lone one open nothing: no closer is added.
    expect(condenseRunText(`a \\\` b ${pad} tail of the line that is cut`)).toMatch(/[^`]…$/);
    expect(condenseRunText(`it's 5\` off ${pad} tail of the line that is cut`)).toMatch(/[^`]…$/);
    // A double-backtick span is closed with its own fence.
    expect(condenseRunText(`see \`\`${pad}a\`b and more\`\` after`)).toMatch(/…``$/);
    // A cut inside the opening run drops the span instead of leaving a stray backtick.
    const opening = `${'w'.repeat(158)}\`\`code\`\` after`;
    expect(condenseRunText(opening)).toBe(`${'w'.repeat(158)}…`);
  });

  it('needs matching header and delimiter cells for a table, and keeps a backslash a cut code span ends on', () => {
    // Two header cells over a one-cell delimiter is not a GFM table: plain lines, nothing dropped.
    expect(condenseRunText('Intro.\n| a | b |\n|---|\n| c |')).toBe('Intro.\n| a | b |\n|---|\n| c |');
    // Inside a code span a backslash is literal, so the cut keeps it before the ellipsis.
    const cut = condenseRunText(`see \`${'w'.repeat(153)}\\tail and more\` after`)!;
    expect(cut.endsWith('\\…`')).toBe(true);
  });

  it('knows GFM tables without outer pipes and inside a blockquote', () => {
    const bare = 'Item | Note\n--- | ---\none | first\ntwo | second';
    expect(condenseRunText(`Intro.\n${bare}`)).toBe('Intro.\n\n…');
    const quoted = '> | Item |\n> |---|';
    expect(condenseRunText(`Intro.\n${quoted}\nAfter.`)).toBe(`Intro.\n\n${quoted}\n\nAfter.`);
    // A `---` under a line is a heading underline, not a table.
    expect(condenseRunText('Title | sub\n---\nBody.')).toBe('Title | sub\n---\nBody.');
  });
});
