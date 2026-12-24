import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AutomationConversionProposal } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import type { AutomationDefinition, AutomationLogRecord } from './types.ts';
import { AutomationConversionStore } from './conversion-store.ts';
import { collectRunCommands, computeAutomationCost, computeManagerJobCost, extractRunCommands, SIGNAL_MIN_TOKENS_PER_WEEK } from './conversion-signals.ts';
import { logRoundKind } from './log-outcome.ts';
import { buildConverterPrompt } from './conversion-prompt.ts';
import { prepareEnv } from './prepare.ts';

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cez-conv-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function baseDefinition(overrides: Partial<AutomationDefinition> = {}): AutomationDefinition {
  return {
    id: 'auto-1',
    revision: 3,
    name: 'Nightly dependency audit',
    enabled: true,
    kind: 'schedule',
    schedule: { type: 'daily', hour: 3, minute: 0 },
    task: {
      prompt: 'Run npm audit and open a PR if needed.',
      workflow: 'quick-task',
    },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRun(id: string, tokensUsed: number, msg: string, createdAt: string): RunRecord {
  return {
    id,
    task: 'Audit',
    workflow: 'quick-task',
    status: 'done',
    createdAt,
    startedAt: createdAt,
    finishedAt: createdAt,
    tokensUsed,
    steps: [],
    titleSummary: msg,
  } as unknown as RunRecord;
}

function makeLog(seq: number, ts: string, runId: string | undefined, result: AutomationLogRecord['result'] = 'launched', extra: Partial<AutomationLogRecord> = {}): AutomationLogRecord {
  return {
    seq,
    ts,
    automationId: 'auto-1',
    revision: 3,
    result,
    ...(runId ? { runId } : {}),
    ...extra,
  };
}

describe('AutomationConversionStore', () => {
  it('stores, reads, deletes proposals and tracks converter runs', () => {
    const dir = makeTmpDir();
    const store = new AutomationConversionStore(dir);
    expect(store.getProposal('auto-1')).toBeNull();

    store.setActiveConverter('auto-1', {
      runId: 'run-conv-1',
      projectId: 'proj-1',
      startedAt: '2026-12-18T10:00:00.000Z',
      branch: 'cez/conv-1',
    });
    expect(store.isConverterRun('run-conv-1')).toBe(true);
    expect(store.isConverterRun('run-other')).toBe(false);

    const proposal: AutomationConversionProposal = {
      automationId: 'auto-1',
      baseRevision: 3,
      choice: 'gate',
      summary: 'Run npm audit first; only start the agent when high advisories exist.',
      change: { prepare: { run: 'npm audit --json', output: 'json', agentWhen: 'always' }, prompt: 'Fix {{script.output}}' },
      replay: [{ occurrenceAt: '2026-12-17T03:00:00.000Z', actual: 'nothing', predicted: 'nothing' }],
      estimate: { tokensPerOccurrenceNow: 40000, tokensPerOccurrenceAfter: [5000, 10000], agentRunsPerWeekAfter: 1, confidence: 'high' },
      risks: ['Needs registry access.'],
      sideEffects: false,
      converterRunId: 'run-conv-1',
      createdAt: '2026-12-18T10:05:00.000Z',
    };
    store.setProposal(proposal);
    expect(store.getProposal('auto-1')?.choice).toBe('gate');
    expect(store.getActiveConverter('auto-1')).toBeNull();
    expect(store.isConverterRun('run-conv-1')).toBe(true);

    store.deleteForAutomation('auto-1');
    expect(store.getProposal('auto-1')).toBeNull();
    expect(store.isConverterRun('run-conv-1')).toBe(false);
  });

  it('prunes a deleted job’s keys only when told which jobs still exist', () => {
    const store = new AutomationConversionStore(makeTmpDir())
    const record = { previous: { prompt: 'p' }, appliedAt: '2026-12-18T10:00:00.000Z', appliedRevision: 1, choice: 'trim' as const, proposalRunId: 'r1' };
    store.setJobConversion('job~m1~kept', record);
    store.setJobConversion('job~m1~gone', record);
    store.setDismissedUntil('job~m1~gone', '2027-01-01T00:00:00.000Z');
    store.pruneMissingAutomations(new Set());
    expect(store.getJobConversion('job~m1~gone')).not.toBeNull();
    store.pruneMissingAutomations(new Set(), new Set(['job~m1~kept']));
    expect(store.getJobConversion('job~m1~kept')).not.toBeNull();
    expect(store.getJobConversion('job~m1~gone')).toBeNull();
    expect(store.getDismissedUntil('job~m1~gone')).toBeUndefined();
  });

  it('degrades corrupt JSON to empty state', () => {
    const dir = makeTmpDir();
    const store = new AutomationConversionStore(dir);
    writeFileSync(store.filePath, '{not-valid-json', 'utf8');
    expect(store.getProposal('auto-1')).toBeNull();
  });
});

describe('computeAutomationCost', () => {
  const now = Date.parse('2026-12-18T12:00:00.000Z');

  it('fires often-idle signal and suggestion when costly and repetitive', () => {
    const def = baseDefinition();
    const runs: RunRecord[] = [];
    const logs: AutomationLogRecord[] = [];
    for (let i = 0; i < 6; i++) {
      const ts = new Date(now - (i + 1) * 24 * 60 * 60_000).toISOString();
      const id = `run-${i}`;
      runs.push(makeRun(id, 30_000, i === 0 ? 'Opened PR to bump package.' : 'No advisories found. Nothing to do.', ts));
      logs.push(makeLog(i + 1, ts, id));
    }
    const cost = computeAutomationCost({ definition: def, logs, runs, now, timeZone: 'UTC' });
    expect(cost.tokensThisWeek).toBe(180_000);
    expect(cost.nothingShare).toBe(83);
    expect(cost.signal?.kind).toBe('often-idle');
    expect(cost.signal?.suggest).toContain('Ran 6 times in two weeks');
  });

  it('returns null signal when weekly tokens are below 20k threshold', () => {
    const def = baseDefinition();
    const runs = [
      makeRun('r1', 2_000, 'Nothing to do', '2026-12-17T03:00:00.000Z'),
      makeRun('r2', 2_000, 'Nothing to do', '2026-12-16T03:00:00.000Z'),
    ];
    const logs = [
      makeLog(1, '2026-12-16T03:00:00.000Z', 'r2'),
      makeLog(2, '2026-12-17T03:00:00.000Z', 'r1'),
    ];
    const cost = computeAutomationCost({ definition: def, logs, runs, now, timeZone: 'UTC' });
    expect(cost.tokensThisWeek).toBeLessThan(SIGNAL_MIN_TOKENS_PER_WEEK);
    expect(cost.signal).toBeNull();
  });

  it('counts consecutive script failures after conversion and builds pre/post trend', () => {
    const def = baseDefinition({
      prepare: { run: 'sh check.sh', agentWhen: 'failure' },
      conversion: {
        previous: { prompt: 'Old prompt' },
        appliedAt: '2026-12-14T00:00:00.000Z',
        appliedRevision: 3,
        choice: 'script',
        proposalRunId: 'conv-1',
      },
    });
    const runs = [
      makeRun('r0', 40_000, 'Done', '2026-12-12T03:00:00.000Z'),
      makeRun('r1', 42_000, 'Fallback', '2026-12-15T03:00:00.000Z'),
      makeRun('r2', 41_000, 'Fallback', '2026-12-16T03:00:00.000Z'),
      makeRun('r3', 39_000, 'Fallback', '2026-12-17T03:00:00.000Z'),
    ];
    const logs = [
      makeLog(1, '2026-12-12T03:00:00.000Z', 'r0'),
      makeLog(2, '2026-12-15T03:00:00.000Z', 'r1', 'launched', { script: { verdict: 'failed', exitCode: 1, durationMs: 100, stderrTail: 'HTTP 401' } }),
      makeLog(3, '2026-12-16T03:00:00.000Z', 'r2', 'launched', { script: { verdict: 'failed', exitCode: 1, durationMs: 100, stderrTail: 'HTTP 401' } }),
      makeLog(4, '2026-12-17T03:00:00.000Z', 'r3', 'launched', { script: { verdict: 'failed', exitCode: 1, durationMs: 100, stderrTail: 'HTTP 401' } }),
    ];
    const cost = computeAutomationCost({ definition: def, logs, runs, now, timeZone: 'UTC' });
    expect(cost.consecutiveScriptFailures).toBe(3);
    expect(cost.lastScriptError).toBe('HTTP 401');
    expect(cost.trend.runs.filter((p) => !p.postConversion)).toHaveLength(1);
    expect(cost.trend.runs.filter((p) => p.postConversion && p.failed)).toHaveLength(3);
  });

  it('stops counting consecutiveScriptFailures at conversion.appliedAt and falls back when stderrTail is whitespace', () => {
    const def = baseDefinition({
      prepare: { run: 'sh check.sh', agentWhen: 'failure' },
      conversion: {
        previous: { prompt: 'Old prompt' },
        appliedAt: '2026-12-16T12:00:00.000Z',
        appliedRevision: 4,
        choice: 'script',
        proposalRunId: 'conv-fix',
      },
    });
    const logs = [
      makeLog(1, '2026-12-14T03:00:00.000Z', undefined, 'failed', { script: { verdict: 'failed', exitCode: 1, durationMs: 50, stderrTail: 'old err 1' } }),
      makeLog(2, '2026-12-15T03:00:00.000Z', undefined, 'failed', { script: { verdict: 'failed', exitCode: 1, durationMs: 50, stderrTail: 'old err 2' } }),
      makeLog(3, '2026-12-16T03:00:00.000Z', undefined, 'failed', { script: { verdict: 'failed', exitCode: 1, durationMs: 50, stderrTail: 'old err 3' } }),
      makeLog(4, '2026-12-17T03:00:00.000Z', undefined, 'failed', { reason: 'script exited non-zero', script: { verdict: 'failed', exitCode: 2, durationMs: 50, stderrTail: '   \n  ' } }),
    ];
    const cost = computeAutomationCost({ definition: def, logs, runs: [], now, timeZone: 'UTC' });
    expect(cost.consecutiveScriptFailures).toBe(1);
    expect(cost.lastScriptError).toBe('script exited non-zero');
  });

  it('extracts commands from hyphenated tool-call events and fires repeated-collection and mechanical-outcome signals', () => {
    const events = [
      { type: 'tool-call', id: '1', tool: 'Bash', input: { command: 'npm outdated --json\necho done' } },
      { type: 'tool-call', id: '2', tool: 'Bash', input: { command: 'git status' } },
    ] as any;
    expect(extractRunCommands(events)).toEqual(['npm outdated --json', 'git status']);

    const def = baseDefinition();
    const runs = [
      makeRun('r1', 30_000, 'Opened PR 1', '2026-12-15T03:00:00.000Z'),
      makeRun('r2', 30_000, 'Opened PR 2', '2026-12-16T03:00:00.000Z'),
      makeRun('r3', 30_000, 'Opened PR 3', '2026-12-17T03:00:00.000Z'),
    ];
    const logs = [
      makeLog(1, '2026-12-15T03:00:00.000Z', 'r1'),
      makeLog(2, '2026-12-16T03:00:00.000Z', 'r2'),
      makeLog(3, '2026-12-17T03:00:00.000Z', 'r3'),
    ];
    const repeatedCmds = new Map([
      ['r1', ['npm outdated --json', 'gh pr create']],
      ['r2', ['npm outdated --json', 'gh pr create']],
      ['r3', ['npm outdated --json', 'gh pr create']],
    ]);
    const cost1 = computeAutomationCost({ definition: def, logs, runs, commandsByRunId: repeatedCmds, now, timeZone: 'UTC' });
    expect(cost1.signal?.kind).toBe('repeated-collection');

    const mechCmds = new Map([
      ['r1', ['custom-sync --apply', 'notify-team']],
      ['r2', ['custom-sync --apply', 'notify-team']],
      ['r3', ['custom-sync --apply', 'notify-team']],
    ]);
    const cost2 = computeAutomationCost({ definition: def, logs, runs, commandsByRunId: mechCmds, now, timeZone: 'UTC' });
    expect(cost2.signal?.kind).toBe('mechanical-outcome');
  });

  it('fires a high-cost signal for an expensive routine that acts on every run', () => {
    const def = baseDefinition({ schedule: { type: 'hours', every: 1 } });
    const runs: RunRecord[] = [];
    const logs: AutomationLogRecord[] = [];
    for (let i = 0; i < 10; i += 1) {
      const ts = new Date(now - (i + 1) * 60 * 60_000).toISOString();
      runs.push(makeRun(`h${i}`, 2_400_000, `Opened PR ${i}`, ts));
      logs.push(makeLog(i + 1, ts, `h${i}`));
    }
    const cost = computeAutomationCost({ definition: def, logs, runs, commandsByRunId: new Map(), now, timeZone: 'UTC' });
    expect(cost.nothingShare).toBe(0);
    expect(cost.signal).toEqual({ kind: 'high-cost', reason: 'Uses about 24 M tokens a week.' });

    // A rarely-run but heavy routine is caught by the per-run bound.
    const sparse = computeAutomationCost({
      definition: def,
      logs: logs.slice(0, 2).map((l, i) => ({ ...l, ts: new Date(now - (i + 8) * 24 * 60 * 60_000).toISOString() })),
      runs: runs.slice(0, 2).map((r) => ({ ...r, tokensUsed: 400_000 })),
      now,
      timeZone: 'UTC',
    });
    expect(sparse.signal?.kind).toBe('high-cost');
    expect(sparse.signal?.reason).toBe('Uses about 400 k tokens a run.');
  });

  describe('a script gate that starts an agent', () => {
    // A round every 5 minutes: 572 rounds this week, 40 of them found work and started a review task.
    const gate = (agentTokens: number) => {
      const def = baseDefinition({
        schedule: { type: 'cron', expr: '*/5 * * * *' },
        prepare: { run: 'node scripts/sample-gate.mjs', output: 'json', agentWhen: 'output' },
      } as Partial<AutomationDefinition>);
      const runs: RunRecord[] = [];
      const logs: AutomationLogRecord[] = [];
      for (let i = 0; i < 572; i += 1) {
        const ts = new Date(now - (i + 1) * 5 * 60_000).toISOString();
        // The newest rounds are quiet: the 40 agent runs sit further back.
        if (i >= 20 && i < 60) {
          runs.push(makeRun(`review-${i}`, agentTokens, 'No issues found.', ts));
          logs.push(makeLog(i + 1, ts, `review-${i}`, 'launched', { script: { verdict: 'work', exitCode: 0 } } as Partial<AutomationLogRecord>));
        } else {
          logs.push(makeLog(i + 1, ts, undefined, 'nothing-to-do'));
        }
      }
      // One review dispatched a sub-task: its tokens belong to this routine too.
      runs.push({ ...makeRun('review-20-child', 20_000, 'Fixed a finding.', runs[0]!.createdAt), dispatch: { parentRunId: 'review-20' } } as RunRecord);
      return computeAutomationCost({ definition: def, logs, runs, commandsByRunId: new Map(), now, timeZone: 'UTC' });
    };

    it('counts the agent tasks it started, per agent run, and the quiet checks as nothing to do', () => {
      const cost = gate(130_000);
      expect(cost.tokensThisWeek).toBe(40 * 130_000 + 20_000);
      expect(cost.tokensPerRun).toBe(Math.round((40 * 130_000 + 20_000) / 40));
      expect(cost.perAgentRun).toBe(true);
      // 532 of 572 rounds were quiet; the 40 that started an agent did something.
      expect(cost.nothingShare).toBe(93);
      expect(cost.perWeek).toBe(572);
    });

    it('counts every round of the week in runsThisWeek, quiet checks included at 0 tokens', () => {
      const def = baseDefinition({ prepare: { run: 'node scripts/sample-gate.mjs', output: 'json', agentWhen: 'output' } } as Partial<AutomationDefinition>);
      const at = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
      const logs = [
        makeLog(1, at(1), 'review-a', 'launched', { script: { verdict: 'work', exitCode: 0 } } as Partial<AutomationLogRecord>),
        makeLog(2, at(2), undefined, 'nothing-to-do'),
        makeLog(3, at(3), undefined, 'nothing-to-do'),
        makeLog(4, at(4), undefined, 'nothing-to-do'),
        // Older than the week: not counted.
        makeLog(5, at(8 * 24), undefined, 'nothing-to-do'),
      ];
      const cost = computeAutomationCost({ definition: def, logs, runs: [makeRun('review-a', 60_000, 'Fixed one finding.', at(1))], commandsByRunId: new Map(), now, timeZone: 'UTC' });
      expect(cost.runsThisWeek).toBe(4);
      expect(cost.tokensThisWeek).toBe(60_000);
    });

    it('keeps per agent run from older runs in a quiet week, and says when there are none', () => {
      const def = baseDefinition({ prepare: { run: 'node scripts/sample-gate.mjs', output: 'json', agentWhen: 'output' } } as Partial<AutomationDefinition>);
      const quietWeek = Array.from({ length: 300 }, (_, i) => makeLog(1_000 + i, new Date(now - (i + 1) * 20 * 60_000).toISOString(), undefined, 'nothing-to-do'));
      const olderAgent = [0, 1].map((i) => makeLog(10 + i, new Date(now - (9 + i) * 24 * 60 * 60_000).toISOString(), `older-${i}`, 'launched', { script: { verdict: 'work', exitCode: 0 } } as Partial<AutomationLogRecord>));
      const runs = [makeRun('older-0', 300_000, 'Reviewed.', olderAgent[0]!.ts), makeRun('older-1', 500_000, 'Reviewed.', olderAgent[1]!.ts)];
      const cost = computeAutomationCost({ definition: def, logs: [...quietWeek, ...olderAgent], runs, now, timeZone: 'UTC' });
      expect(cost.nothingShare).toBe(100);
      expect(cost.tokensPerRun).toBe(400_000);
      expect(cost.agentRunsSampled).toBe(2);
      expect(cost.signal).toEqual({ kind: 'high-cost', reason: 'Uses about 400 k tokens each time the agent starts.' });

      const none = computeAutomationCost({ definition: def, logs: quietWeek, runs: [], now, timeZone: 'UTC' });
      expect(none.tokensPerRun).toBe(0);
      expect(none.agentRunsSampled).toBe(0);
      expect(none.perAgentRun).toBe(true);
    });

    it('judges agent runs from before the gate by what they did, not as gate rounds', () => {
      const appliedAt = new Date(now - 2 * 24 * 60 * 60_000).toISOString();
      const def = baseDefinition({
        prepare: { run: 'node scripts/sample-gate.mjs', output: 'json', agentWhen: 'output' },
        conversion: { appliedAt, choice: 'gate', previous: {}, appliedRevision: 3 },
      } as unknown as Partial<AutomationDefinition>);
      const before = [3, 4, 5].map((d) => makeLog(d, new Date(now - d * 24 * 60 * 60_000).toISOString(), `agent-${d}`));
      const after = [makeLog(10, new Date(now - 24 * 60 * 60_000).toISOString(), 'gate-1', 'launched', { script: { verdict: 'work', exitCode: 0 } } as Partial<AutomationLogRecord>),
        makeLog(11, new Date(now - 60 * 60_000).toISOString(), undefined, 'nothing-to-do')];
      const runs = [
        ...before.map((row) => makeRun(row.runId!, 90_000, 'Nothing to do.', row.ts)),
        makeRun('gate-1', 30_000, 'Nothing to do.', after[0]!.ts),
      ];
      const cost = computeAutomationCost({ definition: def, logs: [...before, ...after], runs, now, timeZone: 'UTC' });
      // Per agent run counts only the gate's own agent run.
      expect(cost.tokensPerRun).toBe(30_000);
      // The three older agent runs found nothing; the gate's run did something; one quiet check.
      expect(cost.nothingShare).toBe(80);
    });

    it('says the agent has not run since the script was added when only older agent runs exist', () => {
      const appliedAt = new Date(now - 2 * 24 * 60 * 60_000).toISOString();
      const def = baseDefinition({
        prepare: { run: 'node scripts/sample-gate.mjs', output: 'json', agentWhen: 'output' },
        conversion: { appliedAt, choice: 'gate', previous: {}, appliedRevision: 3 },
      } as unknown as Partial<AutomationDefinition>);
      const before = [3, 4].map((d) => makeLog(d, new Date(now - d * 24 * 60 * 60_000).toISOString(), `agent-${d}`));
      const quiet = makeLog(10, new Date(now - 60 * 60_000).toISOString(), undefined, 'nothing-to-do');
      const runs = before.map((row) => makeRun(row.runId!, 90_000, 'Reviewed.', row.ts));
      const cost = computeAutomationCost({ definition: def, logs: [...before, quiet], runs, now, timeZone: 'UTC' });
      expect(cost.agentRunsSampled).toBe(0);
      expect(cost.agentRunsBeforeScript).toBe(true);
      // With no agent run anywhere the card keeps "No agent runs yet".
      expect(computeAutomationCost({ definition: def, logs: [quiet], runs: [], now, timeZone: 'UTC' }).agentRunsBeforeScript).toBeUndefined();
    });

    it('counts a round whose polling lease another process held as quiet', () => {
      const def = baseDefinition({ prepare: { run: 'node scripts/sample-gate.mjs', output: 'json', agentWhen: 'output' } } as Partial<AutomationDefinition>);
      const logs = [
        makeLog(1, new Date(now - 3 * 60 * 60_000).toISOString(), 'gate-1', 'launched', { script: { verdict: 'work', exitCode: 0 } } as Partial<AutomationLogRecord>),
        // The runner logs a round whose lease another process held as a skip with no task.
        makeLog(2, new Date(now - 2 * 60 * 60_000).toISOString(), undefined, 'skipped', { reason: 'Another launch held the automation lease after the script finished.', script: { verdict: 'work', exitCode: 0, agentStarted: false } } as Partial<AutomationLogRecord>),
      ];
      const cost = computeAutomationCost({ definition: def, logs, runs: [makeRun('gate-1', 30_000, 'Reviewed.', logs[0]!.ts)], now, timeZone: 'UTC' });
      expect(logRoundKind(logs[1]!)).toBe('quiet');
      expect(cost.nothingShare).toBe(50);
    });

    it('does not nudge a gate for its weekly total, only for an expensive agent run', () => {
      expect(gate(130_000).signal).toBeNull();
      expect(gate(400_000).signal).toEqual({ kind: 'high-cost', reason: 'Uses about 401 k tokens each time the agent starts.' });
    });
  });

  it('skips a row whose run another automation or receipt started, like the Runs list', () => {
    const def = baseDefinition();
    const ts = (d: number) => new Date(now - d * 24 * 60 * 60_000).toISOString();
    const logs = [makeLog(1, ts(1), 'own', 'launched', { receiptId: 'rcpt-1' }), makeLog(2, ts(2), 'foreign', 'launched', { receiptId: 'rcpt-2' }), makeLog(3, ts(3), 'reused', 'launched', { receiptId: 'rcpt-3' })];
    const runs = [
      { ...makeRun('own', 40_000, 'Opened a PR.', ts(1)), automation: { automationId: 'auto-1', receiptId: 'rcpt-1' } },
      { ...makeRun('foreign', 900_000, 'Opened a PR.', ts(2)), automation: { automationId: 'auto-2', receiptId: 'rcpt-2' } },
      { ...makeRun('reused', 900_000, 'Opened a PR.', ts(3)), automation: { automationId: 'auto-1', receiptId: 'rcpt-other' } },
    ] as unknown as RunRecord[];
    const cost = computeAutomationCost({ definition: def, logs, runs, now, timeZone: 'UTC' });
    expect(cost.tokensThisWeek).toBe(40_000);
    expect(cost.perWeek).toBe(1);
  });

  it('counts a multi-project routine’s runs in the project that printed them, with their sub-tasks', () => {
    const def = baseDefinition({ projects: ['home', 'other'] } as Partial<AutomationDefinition>);
    const ts = new Date(now - 24 * 60 * 60_000).toISOString();
    const logs = [makeLog(1, ts, 'here'), makeLog(2, ts, 'there', 'launched', { projectId: 'other' })];
    const home = [makeRun('here', 10_000, 'Done.', ts)];
    const other = [makeRun('there', 50_000, 'Done.', ts), { ...makeRun('there-child', 5_000, 'Done.', ts), dispatch: { parentRunId: 'there' } } as RunRecord];
    const cost = computeAutomationCost({ definition: def, logs, runs: home, runsInProject: (pid) => (pid === 'other' ? other : undefined), now, timeZone: 'UTC' });
    expect(cost.tokensThisWeek).toBe(65_000);
    // Without the other project's runs, its round reads 0 tokens.
    expect(computeAutomationCost({ definition: def, logs, runs: home, now, timeZone: 'UTC' }).tokensThisWeek).toBe(10_000);
  });

  it('counts only the run’s own tokens for a row whose project is gone, never this project’s sub-tasks', () => {
    const def = baseDefinition({ projects: ['home'] } as Partial<AutomationDefinition>);
    const ts = new Date(now - 24 * 60 * 60_000).toISOString();
    // The run id is found here, beside a child that is not its own.
    const home = [makeRun('shared-id', 12_000, 'Done.', ts), { ...makeRun('local-child', 900_000, 'Done.', ts), dispatch: { parentRunId: 'shared-id' } } as RunRecord];
    const logs = [makeLog(1, ts, 'shared-id', 'launched', { projectId: 'gone-project' })];
    const cost = computeAutomationCost({ definition: def, logs, runs: home, runsInProject: (pid) => (pid === 'home' ? home : undefined), now, timeZone: 'UTC' });
    expect(cost.tokensThisWeek).toBe(12_000);
  });

  it('starts the trend at the start of the week holding the two-week edge', () => {
    const def = baseDefinition();
    // 2026-12-18 is a Friday: two weeks back is Friday 2026-12-04, whose week starts Monday 2026-11-30.
    const days = [1, 15, 17, 19];
    const logs = days.map((d, i) => makeLog(i + 1, new Date(now - d * 24 * 60 * 60_000).toISOString(), `r-${d}`));
    const runs = logs.map((row) => makeRun(row.runId!, 1_000, 'Done.', row.ts));
    const cost = computeAutomationCost({ definition: def, logs: Array.from({ length: 40 }, (_, i) => makeLog(100 + i, new Date(now - 60_000 * (i + 1)).toISOString(), undefined, 'no-match')).concat(logs), runs, now, timeZone: 'UTC' });
    const weekOf = (iso: string) => cost.trend.weeks.find((w) => w.at.startsWith(iso))?.tokens;
    expect(weekOf('2026-11-30')).toBe(2_000);
    expect(cost.trend.weeks.some((w) => w.at < '2026-11-30')).toBe(false);
  });

  it('collects commands from workflow step child runs so signals 2 and 3 fire', () => {
    const root = (id: string, ts: string) => makeRun(id, 30_000, `Opened PR ${id}`, ts);
    const child = (id: string, parent: string, ts: string) =>
      ({ ...makeRun(id, 0, 'step', ts), title: 'collect', dispatch: { rootRunId: parent, parentRunId: parent, kind: 'implement' } }) as unknown as RunRecord;
    const ts = ['2026-12-15T03:00:00.000Z', '2026-12-16T03:00:00.000Z', '2026-12-17T03:00:00.000Z'];
    const runs = ts.flatMap((t, i) => [root(`w${i}`, t), child(`w${i}-a`, `w${i}`, t), child(`w${i}-b`, `w${i}`, t)]);
    const events = new Map<string, any[]>();
    for (let i = 0; i < 3; i += 1) {
      // Root has no tool calls of its own; one child is linked via step-start, one only via dispatch.
      events.set(`w${i}`, [{ type: 'step-start', stepId: 'gather', name: 'Gather', childRunId: `w${i}-a` }]);
      events.set(`w${i}-a`, [{ type: 'tool-call', tool: 'Bash', input: { command: 'gh pr list --json number' } }]);
      events.set(`w${i}-b`, [{ type: 'tool-call', tool: 'Bash', input: { command: 'gh pr comment 1 --body ok' } }]);
    }
    const source = { readEvents: (id: string) => events.get(id) ?? [], listRuns: () => runs };
    const collected = collectRunCommands(source as any, 'w0');
    expect(collected.rootCommands).toEqual([]);
    expect(collected.commands).toEqual(['gh pr list --json number', 'gh pr comment 1 --body ok']);
    expect(collected.steps.map((s) => s.label)).toEqual(['Gather', 'collect']);
    expect(collectRunCommands(source as any, 'w0', 1).commands).toEqual(['gh pr list --json number']);

    const commandsByRunId = new Map(ts.map((_, i) => [`w${i}`, collectRunCommands(source as any, `w${i}`).commands]));
    const logs = ts.map((t, i) => makeLog(i + 1, t, `w${i}`));
    const cost = computeAutomationCost({ definition: baseDefinition(), logs, runs, commandsByRunId, now, timeZone: 'UTC' });
    expect(cost.signal?.kind).toBe('repeated-collection');

    // Mechanical outcome: the same non-read-only commands, again only in the child runs.
    for (let i = 0; i < 3; i += 1) {
      events.set(`w${i}-a`, [{ type: 'tool-call', tool: 'Bash', input: { command: 'custom-sync --apply' } }]);
      events.set(`w${i}-b`, [{ type: 'tool-call', tool: 'Bash', input: { command: 'notify-team --channel ops' } }]);
    }
    const mech = new Map(ts.map((_, i) => [`w${i}`, collectRunCommands(source as any, `w${i}`).commands]));
    expect(mech.get('w1')).toEqual(['custom-sync --apply', 'notify-team --channel ops']);
    const cost2 = computeAutomationCost({ definition: baseDefinition(), logs, runs, commandsByRunId: mech, now, timeZone: 'UTC' });
    expect(cost2.signal?.kind).toBe('mechanical-outcome');
  });
});

describe('computeManagerJobCost', () => {
  const now = Date.parse('2026-12-18T12:00:00.000Z');
  const day = (n: number) => new Date(now - n * 24 * 60 * 60_000).toISOString();

  it('counts each job turn’s own tokens plus its started tasks once, and fires high-cost', () => {
    const task = makeRun('task-1', 900_000, 'Opened PR', day(1));
    const cost = computeManagerJobCost({
      jobId: 'job-1',
      now,
      timeZone: 'UTC',
      runs: [1, 2, 3, 4, 5, 6].map((n) => ({
        id: `m${n}`,
        at: day(n),
        text: `Reviewed ${n} PRs and left comments.`,
        tokensUsed: 300_000,
        // The same task listed twice is counted once.
        startedTasks: n <= 2 ? [{ key: 'proj-1/task-1', run: task }] : [],
      })),
    });
    expect(cost.tokensThisWeek).toBe(6 * 300_000 + 900_000);
    expect(cost.tokensPerRun).toBe(Math.round((6 * 300_000 + 900_000) / 6));
    expect(cost.nothingShare).toBe(0);
    expect(cost.signal).toEqual({ kind: 'high-cost', reason: 'Uses about 2.7 M tokens a week.' });
    expect(cost.estimated).toBe(false);
  });

  it('flags turns recorded without tokens as estimated and skips a still-streaming turn', () => {
    const cost = computeManagerJobCost({
      jobId: 'job-1',
      now,
      timeZone: 'UTC',
      runs: [
        { id: 'live', at: day(0), text: '', streaming: true },
        { id: 'old', at: day(2), text: 'Nothing new to review.' },
        { id: 'new', at: day(1), text: 'Nothing new to review.', tokensUsed: 12_000 },
      ],
    });
    expect(cost.runsSampled).toBe(2);
    expect(cost.tokensThisWeek).toBe(12_000);
    expect(cost.estimated).toBe(true);
    expect(cost.signal).toBeNull();
  });

  it('says "about" when an untokenized turn this week sits beyond the 10 sampled turns', () => {
    const recent = Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, at: new Date(now - (i + 1) * 60 * 60_000).toISOString(), text: 'Reviewed.', tokensUsed: 5_000 }));
    const cost = computeManagerJobCost({
      jobId: 'job-1',
      now,
      timeZone: 'UTC',
      runs: [...recent, { id: 'older', at: day(3), text: 'Reviewed.' }],
    });
    expect(cost.runsSampled).toBe(10);
    expect(cost.tokensThisWeek).toBe(50_000);
    expect(cost.estimated).toBe(true);

    const allTokenized = computeManagerJobCost({ jobId: 'job-1', now, timeZone: 'UTC', runs: [...recent, { id: 'old', at: day(20), text: 'Reviewed.' }] });
    expect(allTokenized.estimated).toBe(false);
  });
});

describe('buildConverterPrompt & prepareEnv', () => {
  it('includes verbatim converter instruction and propose command', () => {
    const prompt = buildConverterPrompt({
      automationId: 'auto-1',
      definition: baseDefinition(),
      runs: [],
      stats14d: { totalOccurrences: 0, agentRuns: 0, tokensTotal: 0 },
    });
    expect(prompt).toContain('You are making a recurring routine cheaper without changing what it does.');
    expect(prompt).toContain('automation propose auto-1 --file proposal.json');
    // Each step is reported, so the Cost section can highlight it.
    expect(prompt).toContain('automation progress auto-1 <n>');
    expect(prompt).toContain('6. Estimating tokens');
    expect(prompt).toContain('## 14-day stats');
    // A job's numbers cover its sampled turns, and say so.
    const job = buildConverterPrompt({
      automationId: 'job~m1~j1',
      definition: baseDefinition(),
      runs: [],
      stats14d: { label: 'Over the 10 sampled turns', totalOccurrences: 10, agentRuns: 10, tokensTotal: 900_000 },
    });
    expect(job).toContain('## Over the 10 sampled turns');
    expect(job).not.toContain('14-day stats');
    expect(prompt).toContain('Limited history');
  });

  it('asks for the script as a committed file in any language, run by its interpreter, never inline', () => {
    const prompt = buildConverterPrompt({
      automationId: 'auto-1',
      definition: baseDefinition(),
      runs: [],
      stats14d: { totalOccurrences: 0, agentRuns: 0, tokensTotal: 0 },
      revisionNote: 'Write the script in TypeScript.',
    });
    expect(prompt).toContain('**The script is a file.**');
    expect(prompt).toContain('`node .ai/cezar/scripts/x.ts`');
    expect(prompt).toContain('`python3 .ai/cezar/scripts/x.py`');
    expect(prompt).toContain('git add -f .ai/cezar/scripts/<file>');
    expect(prompt).toContain('$CEZ_SCRIPTS_DIR');
    expect(prompt).toContain('Never put a script\'s body in the command');
    expect(prompt).not.toContain('Prefer one inline command');
    expect(prompt).not.toContain('POSIX-sh or bash');
    expect(prompt).toContain('"scriptFiles"');
  });

  it('leans toward a cron schedule with a script check, and offers it to event-triggered routines', () => {
    const schedule = buildConverterPrompt({
      automationId: 'auto-1',
      definition: baseDefinition(),
      runs: [],
      stats14d: { totalOccurrences: 0, agentRuns: 0, tokensTotal: 0 },
    });
    expect(schedule).toContain('**Prefer a schedule with a script check.**');
    expect(schedule).not.toContain('**Event or poll trigger:**');

    const poll = buildConverterPrompt({
      automationId: 'auto-2',
      definition: baseDefinition({ id: 'auto-2', kind: 'github', events: ['pull_request.opened'], schedule: undefined } as Partial<AutomationDefinition>),
      runs: [],
      stats14d: { totalOccurrences: 0, agentRuns: 0, tokensTotal: 0 },
    });
    expect(poll).toContain('**Event or poll trigger:**');
    expect(poll).toContain('change.schedules');
    expect(poll).not.toContain('You may only propose `trim` or `keep`');
  });

  it('gives the converter the step workflow and each step run’s commands', () => {
    const prompt = buildConverterPrompt({
      automationId: 'auto-1',
      definition: baseDefinition({ task: { prompt: 'Review open PRs.', workflow: 'review-flow' } }),
      workflow: { name: 'review-flow', steps: [{ id: 'gather', prompt: 'Collect PRs' }, { id: 'review', prompt: 'Review them' }] },
      runs: [{
        occurrenceAt: '2026-12-17T03:00:00.000Z',
        result: 'launched',
        runId: 'w1',
        commands: [],
        steps: [{ runId: 'w1-a', label: 'Gather', commands: ['gh pr list --json number'] }],
      }],
      stats14d: { totalOccurrences: 1, agentRuns: 1, tokensTotal: 2_400_000 },
    });
    expect(prompt).toContain('**Workflow routine.**');
    expect(prompt).toContain('## Workflow "review-flow" steps');
    expect(prompt).toContain('"id": "gather"');
    expect(prompt).toContain('- Step "Gather" (run w1-a) commands (1):');
    expect(prompt).toContain('`gh pr list --json number`');
  });

  it('sets CEZ_REPLAY=1 only when replay is true, plus CEZ_API_URL and CEZ_PROJECT_ID', () => {
    const normal = prepareEnv({
      prepare: {},
      automationId: 'auto-1',
      automationName: 'Audit',
      occurrenceAt: '2026-12-18T03:00:00.000Z',
      projectDir: '/tmp/proj',
      stateDir: '/tmp/state',
      projectId: 'proj-1',
      apiUrl: 'http://127.0.0.1:4321',
    });
    expect(normal.CEZ_REPLAY).toBeUndefined();
    expect(normal.CEZ_API_URL).toBe('http://127.0.0.1:4321');
    expect(normal.CEZ_PROJECT_ID).toBe('proj-1');

    const replaying = prepareEnv({
      prepare: {},
      automationId: 'auto-1',
      automationName: 'Audit',
      occurrenceAt: '2026-12-18T03:00:00.000Z',
      projectDir: '/tmp/proj',
      stateDir: '/tmp/state',
      replay: true,
    });
    expect(replaying.CEZ_REPLAY).toBe('1');
  });
});
