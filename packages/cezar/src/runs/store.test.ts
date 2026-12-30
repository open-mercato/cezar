import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { threadId } from 'node:worker_threads';
import { hostname, tmpdir, uptime } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentTaskPr } from '../attention/list.ts';
import { readRunIndexFromDisk } from './run-index.ts';
import { prCheckoutDir, reconcileLoadedRun, RunStore } from './store.ts';
import { setConfiguredRunRetention } from './history-pools.ts';

import type { RunRecord } from './store.ts';

/** A minimal pre-#389 record, exactly as an old runs.json holds it — no
 *  titleSummary, no diffStat. Loading it must keep working (additive proof). */
const LEGACY_RUN = {
  id: 'legacy-1',
  title: 'fix the login bug',
  workflow: 'quick-task',
  task: 'fix the login bug',
  status: 'done',
  createdAt: '2026-01-01T00:00:00.000Z',
  tokensUsed: 0,
  archived: false,
  steps: [],
};

describe('RunStore — uncreatable data dir (telemetry 5af5aec6)', () => {
  let parent: string;

  beforeEach(() => {
    parent = mkdtempSync(join(tmpdir(), 'cez-store-ro-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(parent, { recursive: true, force: true });
  });

  it('opens a working in-memory store instead of throwing, and persists once the dir becomes creatable', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A FILE where `.ai` should be: mkdir fails on every platform and as root, like EPERM did.
    const blocker = join(parent, '.ai');
    writeFileSync(blocker, '');
    const dataDir = join(blocker, 'cezar');

    const store = RunStore.open(dataDir);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('task history in this project will not be saved'));
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] });
    const live: unknown[] = [];
    store.on('event', (e) => live.push(e));
    expect(() => store.appendEvent(run.id, { type: 'note', text: 'one' })).not.toThrow();
    expect(live).toHaveLength(1);
    expect(store.getRun(run.id)?.id).toBe(run.id);

    rmSync(blocker);
    store.appendEvent(run.id, { type: 'note', text: 'two' });
    expect(readFileSync(join(dataDir, 'runs', `${run.id}.ndjson`), 'utf8')).toContain('"text":"two"');
  });

  // chmod cannot deny root, and Windows ignores the write bit on files.
  const canDenyWrites = process.platform !== 'win32' && process.getuid?.() !== 0;

  it.skipIf(!canDenyWrites)('degrades to live-only when an event file stops being writable mid-session (telemetry 73c6e796)', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dataDir = join(parent, 'cezar');
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] });
    const eventsFile = join(dataDir, 'runs', `${run.id}.ndjson`);
    // A read-only event file: the append is refused with EACCES, as macOS refused it with EPERM.
    writeFileSync(eventsFile, '');
    chmodSync(eventsFile, 0o444);
    const live: unknown[] = [];
    store.on('event', (e) => live.push(e));

    expect(() => store.appendEvent(run.id, { type: 'user-message', text: 'one' })).not.toThrow();
    expect(() => store.appendEvent(run.id, { type: 'note', text: 'two' })).not.toThrow();
    expect(live).toHaveLength(2);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('events stay live-only'));

    chmodSync(eventsFile, 0o644);
    store.appendEvent(run.id, { type: 'note', text: 'three' });
    expect(readFileSync(eventsFile, 'utf8')).toContain('"text":"three"');
  });

  it('still throws when the project itself is gone — only a refused write degrades (#1105)', () => {
    const dataDir = join(parent, 'cezar');
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] });
    rmSync(dataDir, { recursive: true, force: true });

    expect(() => store.appendEvent(run.id, { type: 'note', text: 'late' })).toThrow(/ENOENT/);
  });
});

describe('RunStore — directional usage persistence', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('round-trips a fresh Continue step through runs.json, and drops an unreadable marker', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [{ id: 'task', name: 'Task', kind: 'agent' }] });
    store.addStep(run.id, { id: 'continue-1', name: 'Continue', kind: 'agent', freshContext: true });
    store.updateStep(run.id, 'continue-1', { freshPrompt: 'Re-review PR 7' });
    store.flush();

    expect(RunStore.open(dataDir).getRun(run.id)?.steps[1]).toMatchObject({ freshContext: true, freshPrompt: 'Re-review PR 7' });

    const file = join(dataDir, 'runs.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"freshContext":true', '"freshContext":"yes"'));
    const salvaged = RunStore.open(dataDir).getRun(run.id);
    expect(salvaged?.steps[1]?.freshContext).toBeUndefined();
    expect(salvaged?.steps[1]?.freshPrompt).toBe('Re-review PR 7');
  });

  it('round-trips step checkpoints and complete run aggregates through runs.json', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({
      title: 'metered task',
      workflow: 'quick-task',
      task: 'metered task',
      reasoningEffort: 'high',
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent' }],
    });
    store.updateStep(run.id, 'task', {
      iterations: 1,
      reasoningEffort: 'medium',
      inputTokens: 120,
      outputTokens: 30,
      usageInvocationsStarted: 1,
      usageInvocationsObserved: 1,
      usageTurnsStarted: 1,
      usageTurnsRecorded: 1,
      usageInvocationEpoch: 1,
    });
    expect(store.getRun(run.id)).toMatchObject({ inputTokens: 120, outputTokens: 30, reasoningEffort: 'high' });
    store.flush();

    const reopened = RunStore.open(dataDir).getRun(run.id);
    expect(reopened).toMatchObject({ inputTokens: 120, outputTokens: 30, reasoningEffort: 'high' });
    expect(reopened?.steps[0]).toMatchObject({
      inputTokens: 120,
      outputTokens: 30,
      usageInvocationsStarted: 1,
      usageInvocationsObserved: 1,
      usageTurnsStarted: 1,
      usageTurnsRecorded: 1,
      usageInvocationEpoch: 1,
      reasoningEffort: 'medium',
    });
  });

  it('merges live gauge readings onto the record and round-trips them', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 'live', workflow: 'quick-task', task: 'live', steps: [] });
    const limits = [{ window: 'five_hour', utilization: 0.2, resetsAt: '2026-10-23T10:00:00.000Z' }];
    store.setLiveUsage(run.id, { limits });
    store.setLiveUsage(run.id, { contextTokens: 5000 });
    store.setLiveUsage(run.id, { contextWindow: 200000 });
    expect(store.getRun(run.id)?.liveUsage).toMatchObject({ limits, contextTokens: 5000, contextWindow: 200000 });
    store.flush();
    expect(RunStore.open(dataDir).getRun(run.id)?.liveUsage).toMatchObject({ limits, contextTokens: 5000 });
  });

  it('keeps per-request and per-turn token splits off the record (they are manager turn stats)', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 'live', workflow: 'quick-task', task: 'live', steps: [] });
    store.setLiveUsage(run.id, { contextTokens: 5000, cacheWriteTokens: 4000 });
    store.setLiveUsage(run.id, { turnTokens: { cacheReadTokens: 1, cacheWriteTokens: 2, outputTokens: 3 } });
    expect(store.getRun(run.id)?.liveUsage).toEqual({ contextTokens: 5000, at: expect.any(String) });
  });

  it('keeps aggregates absent for old records and incomplete invocation or turn checkpoints', () => {
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([LEGACY_RUN]), 'utf8');
    expect(RunStore.open(dataDir).getRun(LEGACY_RUN.id)?.inputTokens).toBeUndefined();

    const store = RunStore.open(dataDir);
    const run = store.createRun({
      title: 'partial task',
      workflow: 'quick-task',
      task: 'partial task',
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent' }],
    });
    store.updateStep(run.id, 'task', {
      iterations: 1,
      inputTokens: 10,
      outputTokens: 2,
      usageInvocationsStarted: 2,
      usageInvocationsObserved: 1,
      usageTurnsStarted: 1,
      usageTurnsRecorded: 1,
    });
    expect(store.getRun(run.id)?.inputTokens).toBeUndefined();
    store.updateStep(run.id, 'task', { usageInvocationsObserved: 2, usageTurnsStarted: 2 });
    expect(store.getRun(run.id)?.inputTokens).toBeUndefined();
  });

  it('sums cache tokens only when the input and output totals are complete', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({
      title: 'cached task',
      workflow: 'quick-task',
      task: 'cached task',
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent' }],
    });
    store.updateStep(run.id, 'task', {
      iterations: 1,
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 50,
      cacheCreationTokens: 5,
      usageInvocationsStarted: 2,
      usageInvocationsObserved: 1,
      usageTurnsStarted: 1,
      usageTurnsRecorded: 1,
    });
    expect(store.getRun(run.id)).toMatchObject({ inputTokens: undefined, cacheReadTokens: undefined, cacheCreationTokens: undefined });
    store.updateStep(run.id, 'task', { usageInvocationsObserved: 2 });
    expect(store.getRun(run.id)).toMatchObject({ inputTokens: 10, cacheReadTokens: 50, cacheCreationTokens: 5 });
  });
});

describe('RunStore — workflow retry accounting (#1300)', () => {
  let dataDir: string;
  const legacyCheck = {
    id: 'verify',
    name: 'Verify the task',
    kind: 'check',
    status: 'failed',
    iterations: 1,
    tokensUsed: 0,
  };

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('round-trips a consumed check retry through runs.json', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({
      title: 'bounded retry',
      workflow: 'checked-task',
      task: 'verify the task',
      steps: [{ id: 'verify', name: 'Verify the task', kind: 'check' }],
    });
    store.updateStep(run.id, 'verify', { retriesUsed: 1 });
    store.flush();

    const reopened = RunStore.open(dataDir).getRun(run.id);
    expect(reopened).toBeDefined();
    expect(reopened?.steps[0]?.retriesUsed).toBe(1);
  });

  it('keeps legacy checks readable without materializing retry accounting', () => {
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([{ ...LEGACY_RUN, steps: [legacyCheck] }]), 'utf8');

    const reopened = RunStore.open(dataDir).getRun(LEGACY_RUN.id);
    expect(reopened).toBeDefined();
    expect(reopened?.steps[0]?.iterations).toBe(1);
    expect(reopened?.steps[0]?.retriesUsed).toBeUndefined();
  });

  it.each([-1, 1.5, '1'])('salvages invalid retry accounting %j without evicting records', (retriesUsed) => {
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([
      { ...LEGACY_RUN, id: 'invalid-retries', steps: [{ ...legacyCheck, retriesUsed }] },
      { ...LEGACY_RUN, id: 'valid-retries', steps: [{ ...legacyCheck, retriesUsed: 1 }] },
    ]), 'utf8');

    const reopened = RunStore.open(dataDir);
    expect(reopened.getRun('invalid-retries')).toBeDefined();
    expect(reopened.getRun('invalid-retries')?.steps[0]?.iterations).toBe(1);
    expect(reopened.getRun('invalid-retries')?.steps[0]?.retriesUsed).toBeUndefined();
    expect(reopened.getRun('valid-retries')?.steps[0]?.retriesUsed).toBe(1);
  });
});

describe('RunStore — titleSummary + diffStat (#389)', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('round-trips the new fields through runs.json', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({
      title: 'fix the login bug',
      workflow: 'quick-task',
      task: 'fix the login bug',
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent' }],
    });
    store.updateRun(run.id, {
      titleSummary: 'Catch AuthError in the login handler',
      diffStat: { adds: 10, dels: 2, files: 3 },
    });
    store.flush();

    const reopened = RunStore.open(dataDir);
    const loaded = reopened.getRun(run.id);
    expect(loaded?.titleSummary).toBe('Catch AuthError in the login handler');
    expect(loaded?.diffStat).toEqual({ adds: 10, dels: 2, files: 3 });
  });

  it('round-trips the repointed flag, and keeps it absent when it was never set (#751)', () => {
    const store = RunStore.open(dataDir);
    const narrowed = store.createRun({ title: 'review pr 694', workflow: 'quick-task', task: 'review', steps: [] });
    const normal = store.createRun({ title: 'fix the login bug', workflow: 'quick-task', task: 'fix', steps: [] });
    store.updateRun(narrowed.id, { diffStat: { adds: 1, dels: 0, files: 1, repointed: true } });
    store.updateRun(normal.id, { diffStat: { adds: 10, dels: 2, files: 3 } });
    store.flush();

    const reopened = RunStore.open(dataDir);
    expect(reopened.getRun(narrowed.id)?.diffStat).toEqual({ adds: 1, dels: 0, files: 1, repointed: true });
    // The un-narrowed shape must survive byte-identically — no `repointed: false`
    // materialized into the record of every task that behaved.
    expect(reopened.getRun(normal.id)?.diffStat).toEqual({ adds: 10, dels: 2, files: 3 });
    expect(reopened.getRun(normal.id)?.diffStat).not.toHaveProperty('repointed');
  });

  it('still loads a pre-#751 diffStat that has no repointed key', () => {
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([{ ...LEGACY_RUN, diffStat: { adds: 4, dels: 1, files: 2 } }]),
      'utf8',
    );
    const run = RunStore.open(dataDir).getRun('legacy-1');
    expect(run?.diffStat).toEqual({ adds: 4, dels: 1, files: 2 });
    expect(run?.diffStat?.repointed).toBeUndefined();
  });

  it('still loads an old runs.json that predates the fields', () => {
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([LEGACY_RUN]), 'utf8');
    const store = RunStore.open(dataDir);
    const run = store.getRun('legacy-1');
    expect(run).toBeDefined();
    expect(run?.title).toBe('fix the login bug');
    expect(run?.titleSummary).toBeUndefined();
    expect(run?.diffStat).toBeUndefined();
    expect(run?.generateFollowups).toBeUndefined();
    expect(run?.reasoningEffort).toBeUndefined();
    // Retention field (#483) is additive: a record without it parses and reads undefined.
    expect(run?.worktreeReclaimedAt).toBeUndefined();
  });

  it('round-trips worktreeReclaimedAt and lets updateRun clear it (retention #483)', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.updateRun(run.id, { worktreeReclaimedAt: '2026-07-18T00:00:00.000Z' });
    store.flush();

    const reopened = RunStore.open(dataDir);
    expect(reopened.getRun(run.id)?.worktreeReclaimedAt).toBe('2026-07-18T00:00:00.000Z');
    // Re-materialization clears the stamp so retention sees the run again.
    reopened.updateRun(run.id, { worktreeReclaimedAt: undefined });
    reopened.flush();
    expect(RunStore.open(dataDir).getRun(run.id)?.worktreeReclaimedAt).toBeUndefined();
  });

  it("round-trips activity:'monitoring' and lets updateRun clear it (#490)", () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    // A fresh record has no activity (additive/optional).
    expect(run.activity).toBeUndefined();
    store.updateRun(run.id, { status: 'running', activity: 'monitoring' });
    store.flush();

    const reopened = RunStore.open(dataDir, { keepLive: true });
    expect(reopened.getRun(run.id)?.activity).toBe('monitoring');
    // Resume/terminal transitions clear it back to a plain running/other state.
    reopened.updateRun(run.id, { status: 'running', activity: undefined });
    reopened.flush();
    expect(RunStore.open(dataDir, { keepLive: true }).getRun(run.id)?.activity).toBeUndefined();
  });

  it('round-trips the monitoring deadline and clears monitoring state on terminal writes', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 'monitor', task: 'monitor', workflow: 'quick-task', steps: [] });
    const deadline = '2026-07-25T10:15:00.000Z';
    store.updateRun(run.id, { status: 'running', activity: 'monitoring', monitoringWakeAt: deadline });
    expect(store.getRun(run.id)?.monitoringWakeAt).toBe(deadline);
    store.updateRun(run.id, { status: 'done' });
    expect(store.getRun(run.id)).toMatchObject({ status: 'done' });
    expect(store.getRun(run.id)?.activity).toBeUndefined();
    expect(store.getRun(run.id)?.monitoringWakeAt).toBeUndefined();
  });

  it('clears process-local wake-cap display state when records reopen', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 'monitor', task: 'monitor', workflow: 'quick-task', steps: [] });
    store.updateRun(run.id, { status: 'running', activity: 'monitoring', monitoringWakeCapReached: true });
    store.flush();
    const reopened = RunStore.open(dataDir, { keepLive: true }).getRun(run.id);
    expect(reopened?.activity).toBe('monitoring');
    expect(reopened?.monitoringWakeCapReached).toBeUndefined();
  });

  it('salvages a malformed wake deadline and stale terminal monitoring activity', () => {
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([{
      ...LEGACY_RUN,
      activity: 'monitoring',
      monitoringWakeAt: 'not-a-date',
    }]), 'utf8');
    const loaded = RunStore.open(dataDir).getRun(LEGACY_RUN.id);
    expect(loaded?.status).toBe('done');
    expect(loaded?.activity).toBeUndefined();
    expect(loaded?.monitoringWakeAt).toBeUndefined();
  });

  it('still loads an old runs.json that predates activity (#490)', () => {
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([LEGACY_RUN]), 'utf8');
    const store = RunStore.open(dataDir);
    expect(store.getRun('legacy-1')?.activity).toBeUndefined();
  });

  it('rejects an unknown activity value at the schema boundary (#490)', () => {
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([{ ...LEGACY_RUN, id: 'bad-activity', status: 'running', activity: 'bogus' }]),
      'utf8',
    );
    // A corrupt/unknown activity must not smuggle a run in with an invalid value:
    // the schema drops the bad record (degrade-to-fresh), so it does not load.
    const store = RunStore.open(dataDir);
    expect(store.getRun('bad-activity')?.activity).not.toBe('bogus');
  });

  it('persists an explicit follow-up opt-out while omission stays compatible', () => {
    const store = RunStore.open(dataDir);
    const disabled = store.createRun({
      title: 'quiet task',
      workflow: 'quick-task',
      task: 'quiet task',
      generateFollowups: false,
      steps: [],
    });
    const defaulted = store.createRun({
      title: 'default task',
      workflow: 'quick-task',
      task: 'default task',
      steps: [],
    });
    store.flush();

    const reopened = RunStore.open(dataDir);
    expect(reopened.getRun(disabled.id)?.generateFollowups).toBe(false);
    expect(reopened.getRun(defaulted.id)?.generateFollowups).toBeUndefined();
  });

  it('round-trips the autonomous flag while omission stays compatible (#489)', () => {
    const store = RunStore.open(dataDir);
    const autonomous = store.createRun({
      title: 'autonomous task',
      workflow: 'quick-task',
      task: 'autonomous task',
      autonomous: true,
      steps: [],
    });
    const interactive = store.createRun({
      title: 'interactive task',
      workflow: 'quick-task',
      task: 'interactive task',
      steps: [],
    });
    store.flush();

    const reopened = RunStore.open(dataDir);
    expect(reopened.getRun(autonomous.id)?.autonomous).toBe(true);
    // Absent = falsy = "not autonomous" — old records and interactive runs alike.
    expect(reopened.getRun(interactive.id)?.autonomous).toBeUndefined();
  });

  it('updateRun fans the new fields out on the run channel (the SSE feed)', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    const seen: Array<{ titleSummary?: string }> = [];
    store.on('run', (r: { titleSummary?: string }) => seen.push({ titleSummary: r.titleSummary }));
    store.updateRun(run.id, { titleSummary: 'A real summary of the turn' });
    expect(seen.at(-1)?.titleSummary).toBe('A real summary of the turn');
  });
});

describe('RunStore — PR auto-link only on real creation (#fake-pr)', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const freshRun = () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    return { store, run };
  };

  it('does NOT adopt a PR URL the agent merely reviewed/referenced', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Reviewed https://github.com/open-mercato/cezar/pull/1 — looks good, no changes needed.',
    } as never);
    expect(store.getRun(run.id)?.pullRequestUrl).toBeUndefined();
  });

  it('adopts a PR URL when the agent actually created one', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Opened a draft pull request: https://github.com/open-mercato/cezar/pull/42',
    } as never);
    expect(store.getRun(run.id)?.pullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/42');
  });

  it('recognizes the raw `gh pr create` output form', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: '$ gh pr create --draft\nhttps://github.com/open-mercato/cezar/pull/7',
    } as never);
    expect(store.getRun(run.id)?.pullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/7');
  });

  it('spots creation reported through a v2 tool item (nested under `item`)', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'item.completed',
      item: {
        kind: 'tool',
        id: 't1',
        name: 'Bash',
        toolKind: 'execute',
        title: 'Ran gh pr create',
        status: 'completed',
        input: { command: 'gh pr create --draft --title "fix"' },
        output: 'https://github.com/open-mercato/cezar/pull/9',
      },
    });
    expect(store.getRun(run.id)?.pullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/9');
  });

  it('adopts the CREATED PR, not one referenced earlier in the same event (#495)', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result:
        'Read the linked PR https://github.com/open-mercato/cezar/pull/1 for context, then ' +
        'opened a draft pull request: https://github.com/open-mercato/cezar/pull/500',
    } as never);
    // The first URL in the text is the referenced one — the created URL wins.
    expect(store.getRun(run.id)?.pullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/500');
  });

  it('falls back to the URL before the phrase when gh prints it first', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'https://github.com/open-mercato/cezar/pull/321\nDraft pull request created.',
    } as never);
    expect(store.getRun(run.id)?.pullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/321');
  });

  // The claim must come from something that can speak FOR this run. Verbatim from the task that
  // wrote this guard: it dumped ANOTHER run's stored events while investigating them, and the
  // dump contained that run's `"title": "Ran gh pr create …"` next to its PR URL — so this run
  // adopted a PR in a different repository as its own, forever (the first created URL wins).
  it('does not believe a creation phrase that arrives inside tool OUTPUT', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'item.completed',
      item: {
        kind: 'tool',
        id: 't1',
        name: 'Bash',
        toolKind: 'execute',
        title: 'Ran python3 - <<PY … PY',
        status: 'completed',
        input: { command: 'python3 - <<PY\nprint(open("other-run.ndjson").read())\nPY' },
        output:
          '{"type":"item.completed","item":{"kind":"tool","title":"Ran gh pr create --repo o/other …",' +
          '"output":"https://github.com/o/other/pull/5366"}}',
      },
    });
    const loaded = store.getRun(run.id);
    expect(loaded?.pullRequestUrl).toBeUndefined();
    // Still a PR URL the conversation mentioned, so the referenced tier keeps it as a candidate —
    // that tier is allowed to be wrong about a subject, never about authorship.
    expect(loaded?.referencedPrCandidates).toEqual(['https://github.com/o/other/pull/5366']);
  });

  it('does not believe a creation phrase the agent merely WROTE into a file', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'item.completed',
      item: {
        kind: 'tool',
        id: 't2',
        name: 'Edit',
        toolKind: 'edit',
        title: 'packages/cezar/src/runs/store.test.ts',
        status: 'completed',
        input: {
          new_string: "result: 'Opened a draft pull request: https://github.com/open-mercato/cezar/pull/42'",
        },
      },
    });
    expect(store.getRun(run.id)?.pullRequestUrl).toBeUndefined();
  });

  it('still adopts the PR from a real `gh pr create`, whose URL only appears in the output', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'item.completed',
      item: {
        kind: 'tool',
        id: 't3',
        name: 'Bash',
        toolKind: 'execute',
        title: 'Ran gh pr create --repo open-mercato/cezar --base main --head cez/x --title "fix…',
        status: 'completed',
        input: { command: 'gh pr create --repo open-mercato/cezar --base main' },
        output: 'https://github.com/open-mercato/cezar/pull/901',
      },
    });
    expect(store.getRun(run.id)?.pullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/901',
    );
  });
});

describe('RunStore — secret redaction before persistence (#427)', () => {
  let dataDir: string;
  const saved = { GITHUB_TOKEN: process.env.GITHUB_TOKEN, CEZ_REDACT_SECRETS: process.env.CEZ_REDACT_SECRETS };
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const eventsFile = (dir: string, id: string) => readFileSync(join(dir, 'runs', `${id}.ndjson`), 'utf8');

  it('scrubs a host secret value from the NDJSON transcript', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.appendEvent(run.id, {
      type: 'tool-result',
      result: 'printenv output: GITHUB_TOKEN=gho_thisisarealsecrettoken123456',
    } as never);
    const raw = eventsFile(dataDir, run.id);
    expect(raw).not.toContain('gho_thisisarealsecrettoken123456');
    expect(raw).toContain('[REDACTED]');
  });

  it('scrubs managed credentials in nested tool input property names on disk and live', () => {
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    const key = 'synthetic-managed-credential-for-store';
    store.registerRunSecrets(run.id, [key]);
    const live: unknown[] = [];
    store.on('event', (event) => live.push(event));
    store.appendEvent(run.id, {
      type: 'item.started',
      item: {
        id: 'tool', kind: 'tool', name: 'Bash', toolKind: 'execute', title: 'Run a command', status: 'running',
        input: { entries: [{ [`header-${key}`]: 'value', ordinary: true }] },
      },
    });

    const expected = { item: { input: { entries: [{ 'header-[REDACTED]': 'value', ordinary: true }] } } };
    const raw = eventsFile(dataDir, run.id);
    expect(raw).not.toContain(key);
    expect(JSON.parse(raw.trim())).toMatchObject(expected);
    expect(live).toEqual([{ runId: run.id, event: expect.objectContaining({ item: expect.objectContaining(expected.item) }) }]);
  });

  it('preserves protocol fields and discriminants on disk and live with overlapping short keys', () => {
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.registerRunSecrets(run.id, ['type', 'text', 'tool', 'input', 'kind', 'end_turn', 'output']);
    const live: unknown[] = [];
    store.on('event', ({ event }) => live.push(event));
    const input = { entries: [{ type: 'text', 'kind-input': 'tool' }] };
    const safeInput = { entries: [{ '[REDACTED]': '[REDACTED]', '[REDACTED]-[REDACTED]': '[REDACTED]' }] };
    const call = { type: 'tool-call', id: 'a', tool: 'Bash', input };
    const item = { kind: 'tool', id: 'a', toolKind: 'execute', name: 'Bash', title: 'Run a command', status: 'running', input };
    const delta = { type: 'item.delta', itemId: 'a', field: 'output', delta: 'input' };
    const end = { type: 'session.ended', reason: 'end_turn' };
    store.appendEvent(run.id, call);
    store.appendEvent(run.id, { type: 'item.started', item });
    store.emitEphemeral(run.id, delta);
    store.appendEvent(run.id, end);

    const safeCall = { ...call, input: safeInput };
    const safeItem = { type: 'item.started', item: { ...item, input: safeInput } };
    expect(live).toMatchObject([safeCall, safeItem, { ...delta, delta: '[REDACTED]' }, end]);
    expect(eventsFile(dataDir, run.id).trim().split('\n').map(line => JSON.parse(line)))
      .toMatchObject([safeCall, safeItem, end]);
  });

  it('preserves the fixed install-skills note action on disk and live while scrubbing its text', () => {
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    const action = 'install-skills';
    store.registerRunSecrets(run.id, [action]);
    const live: unknown[] = [];
    store.on('event', ({ event }) => live.push(event));
    const note = { type: 'note', action, message: `Example: ${action}`, skillNames: [action] };
    store.appendEvent(run.id, note);

    const expected = { ...note, message: 'Example: [REDACTED]', skillNames: ['[REDACTED]'] };
    expect(live).toMatchObject([expected]);
    expect(JSON.parse(eventsFile(dataDir, run.id).trim())).toMatchObject(expected);
  });

  it('scrubs a token shape even when it never lived in cezar’s env', () => {
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.appendEvent(run.id, {
      type: 'tool-result',
      result: 'cat ~/.aws: AKIAIOSFODNN7EXAMPLE and sk-ant-api03-abcdefghijklmnopqrst',
    } as never);
    const raw = eventsFile(dataDir, run.id);
    expect(raw).not.toMatch(/AKIA|sk-ant/);
  });

  it('CEZ_REDACT_SECRETS=0 opts out (escape hatch)', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    process.env.CEZ_REDACT_SECRETS = '0';
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.appendEvent(run.id, {
      type: 'tool-result',
      result: 'GITHUB_TOKEN=gho_thisisarealsecrettoken123456',
    } as never);
    expect(eventsFile(dataDir, run.id)).toContain('gho_thisisarealsecrettoken123456');
  });

  /**
   * #427 review: redaction reached the NDJSON but not runs.json. `titleSummary`
   * is derived from the RAW first agent turn and `error` from raw process
   * output, so a token the agent echoed was `[REDACTED]` in the transcript and
   * verbatim in the file the "no secrets in state files" rule names explicitly.
   */
  it('scrubs a host secret from titleSummary and error before runs.json is written', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.updateRun(run.id, {
      titleSummary: 'Set GITHUB_TOKEN=gho_thisisarealsecrettoken123456 in CI',
      error: 'auth failed for gho_thisisarealsecrettoken123456',
    });
    store.flush();

    expect(store.getRun(run.id)?.error).toBe('auth failed for [REDACTED]');
    const raw = readFileSync(join(dataDir, 'runs.json'), 'utf8');
    expect(raw).not.toContain('gho_thisisarealsecrettoken123456');
    expect(raw).toContain('[REDACTED]');
    // …and it survives the round-trip scrubbed (reopening rewrites `error` on
    // an unfinished run — the raw-file assertion above is what covers it).
    expect(RunStore.open(dataDir).getRun(run.id)?.titleSummary).toBe('Set GITHUB_TOKEN=[REDACTED] in CI');
  });

  it('scrubs a token shape from a user-supplied title too', () => {
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.updateRun(run.id, { title: 'rotate ghp_0123456789abcdefghijABCDEFGHIJ0123' });
    expect(store.getRun(run.id)?.title).toBe('rotate [REDACTED]');
  });

  it('leaves ordinary record fields alone', () => {
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.updateRun(run.id, {
      titleSummary: 'Catch AuthError in the login handler',
      status: 'done',
      diffStat: { adds: 1, dels: 2, files: 3 },
    });
    const loaded = store.getRun(run.id);
    expect(loaded?.titleSummary).toBe('Catch AuthError in the login handler');
    expect(loaded?.status).toBe('done');
    expect(loaded?.diffStat).toEqual({ adds: 1, dels: 2, files: 3 });
  });

  /**
   * #456 review: redaction covered the run-level `error` but not the STEP-level
   * one, and `run.ts` feeds the SAME `err.message` string to both — so a token
   * was `[REDACTED]` in `runs.json`'s `error` and verbatim in
   * `steps[].error` one field away. `touch()` fans the record out over SSE too,
   * so it also reached the browser.
   */
  it('scrubs a host secret from steps[].error before runs.json is written', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 'task',
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent' }],
    });
    // Exactly what run.ts does on a failed step: raw err.message straight in.
    store.updateStep(run.id, 'task', {
      status: 'failed',
      error: 'auth failed for gho_thisisarealsecrettoken123456',
    });
    store.flush();

    expect(store.getRun(run.id)?.steps[0]?.error).toBe('auth failed for [REDACTED]');
    const raw = readFileSync(join(dataDir, 'runs.json'), 'utf8');
    expect(raw).not.toContain('gho_thisisarealsecrettoken123456');
    expect(raw).toContain('[REDACTED]');
    // Survives a reopen — the scrub happened on the way in, not on read.
    expect(RunStore.open(dataDir).getRun(run.id)?.steps[0]?.error).toBe('auth failed for [REDACTED]');
  });

  it('leaves non-error step fields untouched (no over-redaction)', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 'task',
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent' }],
    });
    store.updateStep(run.id, 'task', { status: 'done', sessionId: 'sess-123', backend: 'codex', tokensUsed: 42 });
    const step = store.getRun(run.id)?.steps[0];
    expect(step?.status).toBe('done');
    expect(step?.sessionId).toBe('sess-123');
    expect(step?.backend).toBe('codex');
    expect(step?.tokensUsed).toBe(42);
  });

  it('CEZ_REDACT_SECRETS=0 opts steps[].error out too', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    process.env.CEZ_REDACT_SECRETS = '0';
    const store = RunStore.open(dataDir);
    const run = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 'task',
      steps: [{ id: 'task', name: 'Do the task', kind: 'agent' }],
    });
    store.updateStep(run.id, 'task', { error: 'gho_thisisarealsecrettoken123456' });
    expect(store.getRun(run.id)?.steps[0]?.error).toBe('gho_thisisarealsecrettoken123456');
  });

  /** #456 review: `updateRun` scrubbed `title` but `createRun` stored it raw. */
  it('scrubs a host secret from the title at creation time', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({
      title: 'rotate gho_thisisarealsecrettoken123456',
      workflow: 'w',
      task: 'task',
      steps: [],
    });
    expect(run.title).toBe('rotate [REDACTED]');
    store.flush();
    expect(readFileSync(join(dataDir, 'runs.json'), 'utf8')).not.toContain(
      'gho_thisisarealsecrettoken123456',
    );
  });

  /** `task` is the user's own prompt and is replayed into `{{task}}` when a
   *  queued run is revived (#367) — scrubbing it would corrupt the revived run,
   *  so it stays verbatim by design. Pinning that decision. */
  it('leaves the task prompt unredacted (re-enqueue must replay it verbatim)', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'deploy the thing', steps: [] });
    expect(store.getRun(run.id)?.task).toBe('deploy the thing');
  });

  /** A queued fresh Continue's `freshPrompt` is scrubbed on write like `error` (#2513 follow-up). */
  it('redacts a secret in a fresh Continue step\'s freshPrompt, in memory, in runs.json and after a reopen', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] });
    store.addStep(run.id, { id: 'continue-1', name: 'Continue', kind: 'agent', freshContext: true });
    store.updateStep(run.id, 'continue-1', { freshPrompt: 'use gho_thisisarealsecrettoken123456 to re-review' });
    expect(store.getRun(run.id)?.steps[0]?.freshPrompt).toBe('use [REDACTED] to re-review');
    store.flush();
    expect(readFileSync(join(dataDir, 'runs.json'), 'utf8')).not.toContain('gho_thisisarealsecrettoken123456');
    expect(RunStore.open(dataDir).getRun(run.id)?.steps[0]?.freshPrompt).toBe('use [REDACTED] to re-review');
  });

  it('redacts a secret in an agent switch\'s saved continuation prompt, in runs.json and after a reopen', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'deploy with gho_thisisarealsecrettoken123456', steps: [] });
    store.updateRun(run.id, { agentSwitch: {
      summary: 'Switched to Codex', continuationStepId: 'continue-1',
      continuationInput: { prompt: 'use gho_thisisarealsecrettoken123456 next', attachmentUrls: ['/images/a.png'] },
    } });
    expect(store.getRun(run.id)?.agentSwitch?.continuationInput).toEqual({ prompt: 'use [REDACTED] next', attachmentUrls: ['/images/a.png'] });
    store.flush();
    expect(readFileSync(join(dataDir, 'runs.json'), 'utf8')).not.toContain('use gho_thisisarealsecrettoken123456');
    const reopened = RunStore.open(dataDir).getRun(run.id);
    expect(reopened?.agentSwitch).toMatchObject({ summary: 'Switched to Codex', continuationStepId: 'continue-1', continuationInput: { prompt: 'use [REDACTED] next' } });
    // `task` stays verbatim: it is replayed into every dequeue, not only a restart.
    expect(reopened?.task).toBe('deploy with gho_thisisarealsecrettoken123456');
  });

  it('CEZ_REDACT_SECRETS=0 opts runs.json out as well', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    process.env.CEZ_REDACT_SECRETS = '0';
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.updateRun(run.id, { titleSummary: 'gho_thisisarealsecrettoken123456' });
    expect(store.getRun(run.id)?.titleSummary).toBe('gho_thisisarealsecrettoken123456');
  });

  it('does not disturb a PR URL (redaction leaves non-secrets intact)', () => {
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Opened a draft pull request: https://github.com/open-mercato/cezar/pull/42',
    } as never);
    expect(store.getRun(run.id)?.pullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/42');
  });
});

describe('RunStore — referenced-PR discovery (#407, spec 2026-07-16-pr-autodiscovery)', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const freshRun = (task = 'task') => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task, steps: [] });
    return { store, run };
  };

  it('adopts the referenced tier for a reviewed PR — without touching the created tier', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Reviewed https://github.com/open-mercato/cezar/pull/1 — looks good.',
    });
    const loaded = store.getRun(run.id);
    expect(loaded?.pullRequestUrl).toBeUndefined();
    expect(loaded?.referencedPullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/1');
  });

  it('sees PR URLs nested in v2 message items', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'item.completed',
      item: {
        kind: 'message',
        id: 'm1',
        role: 'assistant',
        text: 'Working on https://github.com/open-mercato/cezar/pull/4170 now.',
      },
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/4170',
    );
  });

  it('ignores reasoning items — thinking text speculates about PRs it never touches', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'item.completed',
      item: {
        kind: 'reasoning',
        id: 'r1',
        text: 'Maybe similar to https://github.com/open-mercato/cezar/pull/99?',
      },
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBeUndefined();
  });

  it('clears the referenced tier when a second distinct PR makes the subject ambiguous', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'See https://github.com/open-mercato/cezar/pull/1',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/1',
    );
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Also related: https://github.com/open-mercato/cezar/pull/2',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBeUndefined();
  });

  it('disambiguates several referenced PRs by the number named in the task prompt', () => {
    const { store, run } = freshRun('om-auto-review-pr 4170');
    store.appendEvent(run.id, {
      type: 'result',
      result:
        'Reviewing https://github.com/open-mercato/cezar/pull/4170; it supersedes https://github.com/open-mercato/cezar/pull/12.',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/4170',
    );
  });

  it('disambiguates by a PR number the prompt names as a pasted URL, not just a bare number', () => {
    const { store, run } = freshRun('review https://github.com/open-mercato/cezar/pull/3777 please');
    store.appendEvent(run.id, {
      type: 'result',
      result: 'It supersedes https://github.com/open-mercato/cezar/pull/12.',
    });
    // Two candidates now (3777 seeded from the prompt, 12 from the event); the
    // prompt names 3777 even though it only appears inside the URL path.
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/3777',
    );
  });

  it('does not treat a substring of a longer number as a prompt match', () => {
    const { store, run } = freshRun('om-auto-review-pr 4170');
    store.appendEvent(run.id, {
      type: 'result',
      result:
        'https://github.com/open-mercato/cezar/pull/170 and https://github.com/open-mercato/cezar/pull/70',
    });
    // Neither 170 nor 70 is named (only "4170" is in the prompt) → ambiguous.
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBeUndefined();
  });

  it('the created tier still wins and stops discovery', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Opened a draft pull request: https://github.com/open-mercato/cezar/pull/42',
    });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Compare with https://github.com/open-mercato/cezar/pull/50',
    });
    const loaded = store.getRun(run.id);
    expect(loaded?.pullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/42');
    expect(loaded?.referencedPullRequestUrl).toBeUndefined();
  });

  it('seeds the referenced tier from a PR URL pasted into the task prompt', () => {
    const { store, run } = freshRun('review https://github.com/open-mercato/cezar/pull/3777 please');
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/3777',
    );
  });

  it('round-trips the new fields through runs.json and keeps loading old files', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'See https://github.com/open-mercato/cezar/pull/1',
    });
    store.flush();
    const reopened = RunStore.open(dataDir);
    expect(reopened.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/1',
    );
    expect(reopened.getRun(run.id)?.referencedPrCandidates).toEqual([
      'https://github.com/open-mercato/cezar/pull/1',
    ]);
    // legacy record without the fields still parses (see LEGACY_RUN above)
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([LEGACY_RUN]), 'utf8');
    const legacyStore = RunStore.open(dataDir);
    expect(legacyStore.getRun('legacy-1')?.referencedPullRequestUrl).toBeUndefined();
    expect(legacyStore.getRun('legacy-1')?.referencedIssueCandidates).toBeUndefined();
  });
});

describe('RunStore — agent-declared marker refs (spec 2026-07-18-task-ref-markers)', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const freshRun = (task = 'task') => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task, steps: [] });
    return { store, run };
  };

  it('keeps earlier PR associations when a follow-up declaration arrives', () => {
    const { store, run } = freshRun('Address GitHub pull request #4326');
    store.applyMarkerRefs(run.id, { pr: 4326 });
    store.applyMarkerRefs(run.id, { pr: 5366 });
    expect(store.getRun(run.id)?.prRefs?.map((ref) => ref.number)).toEqual([4326, 5366]);
    expect(store.getRun(run.id)?.prNumber).toBe(4326);
  });

  it('deduplicates repeated declarations and preserves a URL when it arrives later', () => {
    const { store, run } = freshRun();
    store.applyMarkerRefs(run.id, { pr: 42 });
    store.recordPrRef(run.id, {
      number: 42,
      url: 'https://github.com/open-mercato/cezar/pull/42',
      origin: 'marker',
    });
    expect(store.getRun(run.id)?.prRefs).toHaveLength(1);
    expect(store.getRun(run.id)?.prRefs?.[0]?.url).toBe('https://github.com/open-mercato/cezar/pull/42');
  });

  it('declaring a PR again (CEZ:PR) makes it the task’s current PR (spec 2026-11-23-needs-you-triage)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-20T10:00:00.000Z'));
      const { store, run } = freshRun();
      store.applyMarkerRefs(run.id, { pr: 10 });
      vi.setSystemTime(new Date('2026-11-21T10:00:00.000Z'));
      store.recordPrRef(run.id, { number: 11, url: 'https://github.com/o/r/pull/11', origin: 'created' });
      expect(currentTaskPr(store.getRun(run.id)!)).toBe(11);
      vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'));
      store.applyMarkerRefs(run.id, { pr: 10 });
      expect(store.getRun(run.id)?.prRefs?.find((ref) => ref.number === 10)?.at).toBe('2026-11-22T10:00:00.000Z');
      expect(currentTaskPr(store.getRun(run.id)!)).toBe(10);
      // A patch re-sending the created URL is not a new declaration.
      vi.setSystemTime(new Date('2026-11-23T10:00:00.000Z'));
      store.updateRun(run.id, { pullRequestUrl: 'https://github.com/o/r/pull/11' });
      expect(currentTaskPr(store.getRun(run.id)!)).toBe(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves legacy scalar associations before a replacement patch is applied', () => {
    const { store, run } = freshRun();
    store.updateRun(run.id, { pullRequestUrl: 'https://github.com/o/r/pull/7' });
    store.updateRun(run.id, { pullRequestUrl: 'https://github.com/o/r/pull/8' });
    expect(store.getRun(run.id)?.prRefs?.map((ref) => ref.number)).toEqual([7, 8]);
  });

  it('keeps same-number PRs from different repositories as separate links', () => {
    const { store, run } = freshRun();
    store.recordPrRef(run.id, { number: 7, url: 'https://github.com/o/r/pull/7', origin: 'created' });
    store.recordPrRef(run.id, { number: 7, url: 'https://github.com/other/r/pull/7', origin: 'marker' });
    expect(store.getRun(run.id)?.prRefs?.map((ref) => ref.url)).toEqual([
      'https://github.com/o/r/pull/7',
      'https://github.com/other/r/pull/7',
    ]);
  });

  it('marker numbers land on the record and persist', () => {
    const { store, run } = freshRun();
    store.applyMarkerRefs(run.id, { pr: 442, issue: 433 });
    store.flush();
    const loaded = RunStore.open(dataDir).getRun(run.id);
    expect(loaded?.prNumber).toBe(442);
    expect(loaded?.issueNumber).toBe(433);
    expect(loaded?.markerRefs).toEqual({ pr: 442, issue: 433 });
  });

  it('a declared PR picks the matching candidate among several — where fuzzy resolution gave up', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result:
        'Comparing https://github.com/open-mercato/cezar/pull/500 with https://github.com/open-mercato/cezar/pull/777',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBeUndefined(); // ambiguous
    store.applyMarkerRefs(run.id, { pr: 500 });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/500',
    );
  });

  it('a declared PR clears a fuzzily-adopted chip that contradicts it (the #777 failure)', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Related work: https://github.com/open-mercato/cezar/pull/777',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/777',
    );
    store.applyMarkerRefs(run.id, { pr: 500 });
    const loaded = store.getRun(run.id);
    expect(loaded?.referencedPullRequestUrl).toBeUndefined();
    expect(loaded?.prNumber).toBe(500);
  });

  it('later candidates resolve against the declared number, not the fuzzy rules', () => {
    const { store, run } = freshRun();
    store.applyMarkerRefs(run.id, { pr: 500 });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'See https://github.com/open-mercato/cezar/pull/777 for prior art.',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBeUndefined();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Now updating https://github.com/open-mercato/cezar/pull/500.',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/500',
    );
  });

  it('an issue-only declaration leaves the referenced tier alone', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'See https://github.com/open-mercato/cezar/pull/777',
    });
    store.applyMarkerRefs(run.id, { issue: 500 });
    const loaded = store.getRun(run.id);
    expect(loaded?.referencedPullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/777');
    expect(loaded?.issueNumber).toBe(500);
    expect(loaded?.prNumber).toBeUndefined();
  });

  it('the created tier is untouched by markers', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Opened a draft pull request: https://github.com/open-mercato/cezar/pull/42',
    });
    store.applyMarkerRefs(run.id, { pr: 500 });
    expect(store.getRun(run.id)?.pullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/42',
    );
  });

  it('an empty declaration is a no-op', () => {
    const { store, run } = freshRun();
    store.applyMarkerRefs(run.id, {});
    expect(store.getRun(run.id)?.markerRefs).toBeUndefined();
  });

  // Verbatim from the run that reported it: a task opened on open-mercato#4326 pushed a
  // fix as its own #5366 and re-declared with the new number, as the marker contract asks. Both
  // PRs are true, and the record has a field for each — but feeding the re-declaration to the
  // referenced tier cleared #4326 (no candidate ends in /5366), so the cockpit painted one chip.
  it('a declaration naming the PR the task CREATED keeps the PR it is about', () => {
    const { store, run } = freshRun('Address GitHub pull request #4326');
    store.applyMarkerRefs(run.id, { pr: 4326 });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Reviewing https://github.com/open-mercato/open-mercato/pull/4326.',
    });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Ran gh pr create … → https://github.com/open-mercato/open-mercato/pull/5366',
    });
    store.applyMarkerRefs(run.id, { pr: 5366 });

    const loaded = store.getRun(run.id);
    expect(loaded?.pullRequestUrl).toBe('https://github.com/open-mercato/open-mercato/pull/5366');
    expect(loaded?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/open-mercato/pull/4326',
    );
    // The compatibility projection follows the created tier; the about PR remains in prRefs.
    expect(loaded?.prNumber).toBe(5366);
    expect(loaded?.markerRefs?.pr).toBe(5366);
  });

  it('restores the about-PR when the declaration arrives BEFORE the creation evidence', () => {
    const { store, run } = freshRun('Address GitHub pull request #4326');
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Reviewing https://github.com/open-mercato/open-mercato/pull/4326.',
    });
    store.applyMarkerRefs(run.id, { pr: 5366 });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBeUndefined(); // nothing created yet
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Ran gh pr create … → https://github.com/open-mercato/open-mercato/pull/5366',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/open-mercato/pull/4326',
    );
  });

  it('still fills an unknown prNumber from a declaration that names the created PR', () => {
    const { store, run } = freshRun('ship the devices work');
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Created a pull request: https://github.com/open-mercato/cezar/pull/42',
    });
    store.applyMarkerRefs(run.id, { pr: 42 });
    expect(store.getRun(run.id)?.prNumber).toBe(42);
  });

  it('heals a record already written by the bug, on load', () => {
    // Exactly the shape the bug left on disk: the created PR, the declaration that named it, the
    // about-PR still sitting in the working set, and the chip it should have painted gone.
    const { store, run } = freshRun('Address GitHub pull request #4326');
    store.updateRun(run.id, {
      pullRequestUrl: 'https://github.com/open-mercato/open-mercato/pull/5366',
      referencedPullRequestUrl: undefined,
      referencedPrCandidates: ['https://github.com/open-mercato/open-mercato/pull/4326'],
      markerRefs: { pr: 5366 },
      prNumber: 5366,
    });
    store.flush();
    expect(RunStore.open(dataDir).getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/open-mercato/pull/4326',
    );
  });

  it('never resurrects a chip a live declaration deliberately cleared', () => {
    // The other direction of the heal, and the one that would quietly undo "no chip beats a wrong
    // chip": here the declaration names a PR this run did NOT create, so it still owns the
    // referenced tier and its contradiction with the candidate must survive a reload.
    const { store, run } = freshRun('task');
    store.updateRun(run.id, {
      referencedPullRequestUrl: undefined,
      referencedPrCandidates: ['https://github.com/open-mercato/cezar/pull/777'],
      markerRefs: { pr: 500 },
    });
    store.flush();
    expect(RunStore.open(dataDir).getRun(run.id)?.referencedPullRequestUrl).toBeUndefined();
  });

  it('never takes a referenced PR away from a record whose candidates no longer explain it', () => {
    const { store, run } = freshRun('task');
    store.updateRun(run.id, {
      referencedPullRequestUrl: 'https://github.com/open-mercato/cezar/pull/777',
      referencedPrCandidates: undefined,
      markerRefs: { pr: 777 },
    });
    store.flush();
    expect(RunStore.open(dataDir).getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/777',
    );
  });

  it('a declaration naming some OTHER PR stays alongside the created PR', () => {
    const { store, run } = freshRun('task');
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Created a pull request: https://github.com/open-mercato/cezar/pull/42',
    });
    store.applyMarkerRefs(run.id, { pr: 500 });
    const loaded = store.getRun(run.id);
    // Created provenance is stronger than a later marker; both remain reachable in prRefs.
    expect(loaded?.prNumber).toBe(42);
    expect(loaded?.prRefs?.map((ref) => ref.number)).toEqual([42, 500]);
    expect(loaded?.referencedPullRequestUrl).toBeUndefined(); // no candidate ends in /500
  });
});

describe('RunStore — referenced-issue discovery (spec 2026-07-21-report-ref-discovery)', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const freshRun = (task = 'task') => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task, steps: [] });
    return { store, run };
  };

  it('adopts a single issue link and seeds issueNumber', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Fixing https://github.com/open-mercato/cezar/issues/433 now.',
    });
    const loaded = store.getRun(run.id);
    expect(loaded?.referencedIssueUrl).toBe('https://github.com/open-mercato/cezar/issues/433');
    expect(loaded?.issueNumber).toBe(433);
  });

  it('keeps issue links from tool output display-only until the agent names them', () => {
    const { store, run } = freshRun();
    const issueUrl = 'https://github.com/open-mercato/cezar/issues/99';
    store.appendEvent(run.id, {
      type: 'item.completed',
      item: {
        kind: 'tool',
        id: 't1',
        name: 'Bash',
        toolKind: 'execute',
        title: 'Ran gh pr view',
        status: 'completed',
        input: { command: 'gh pr view 1' },
        output: `PR body: Fixes ${issueUrl}`,
      },
    });
    expect(store.getRun(run.id)?.referencedIssueUrl).toBe(issueUrl);
    expect(store.getRun(run.id)?.issueNumber).toBeUndefined();

    store.appendEvent(run.id, {
      type: 'result',
      result: `This run is about ${issueUrl}.`,
    });
    expect(store.getRun(run.id)?.issueNumber).toBe(99);
  });

  it('seeds an issue link while the run is still queued', () => {
    const { store, run } = freshRun('Fix https://github.com/open-mercato/cezar/issues/554');
    const loaded = store.getRun(run.id);
    expect(loaded?.status).toBe('queued');
    expect(loaded?.referencedIssueUrl).toBe('https://github.com/open-mercato/cezar/issues/554');
    expect(loaded?.issueNumber).toBe(554);
  });

  it('tracks issues independently of a created PR', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result:
        'Opened a draft pull request: https://github.com/open-mercato/cezar/pull/42 closing https://github.com/open-mercato/cezar/issues/7',
    });
    const loaded = store.getRun(run.id);
    expect(loaded?.pullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/42');
    expect(loaded?.referencedIssueUrl).toBe('https://github.com/open-mercato/cezar/issues/7');
    expect(loaded?.issueNumber).toBe(7);
  });

  it('round-trips issue candidates and still loads a record written before those fields existed', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result:
        'See https://github.com/open-mercato/cezar/issues/1 and https://github.com/open-mercato/cezar/issues/2',
    });
    store.flush();
    const reopened = RunStore.open(dataDir);
    expect(reopened.getRun(run.id)?.referencedIssueCandidates).toEqual([
      'https://github.com/open-mercato/cezar/issues/1',
      'https://github.com/open-mercato/cezar/issues/2',
    ]);

    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([LEGACY_RUN]), 'utf8');
    expect(RunStore.open(dataDir).getRun('legacy-1')?.referencedIssueCandidates).toBeUndefined();
  });

  it('ambiguity clears the chip and takes back the number the janitor seeded', () => {
    const { store: firstStore, run } = freshRun();
    firstStore.appendEvent(run.id, {
      type: 'result',
      result: 'See https://github.com/open-mercato/cezar/issues/1',
    });
    expect(firstStore.getRun(run.id)?.issueNumber).toBe(1);
    firstStore.flush();
    const store = RunStore.open(dataDir, { keepLive: true });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Also https://github.com/open-mercato/cezar/issues/2',
    });
    const loaded = store.getRun(run.id);
    expect(loaded?.referencedIssueUrl).toBeUndefined();
    expect(loaded?.issueNumber).toBeUndefined();
  });

  it('ambiguity preserves a prompt-derived issueNumber equal to the previous resolution', () => {
    const { store, run } = freshRun('port the fix from issue 12 into issue 433');
    store.updateRun(run.id, { issueNumber: 12 });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'See https://github.com/open-mercato/cezar/issues/12',
    });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Also https://github.com/open-mercato/cezar/issues/433',
    });
    const loaded = store.getRun(run.id);
    expect(loaded?.referencedIssueUrl).toBeUndefined();
    expect(loaded?.issueNumber).toBe(12);
  });

  it('disambiguates several issue links by the number named in the task prompt', () => {
    const { store, run } = freshRun('om-auto-fix-issue 433');
    store.appendEvent(run.id, {
      type: 'result',
      result:
        'Working https://github.com/open-mercato/cezar/issues/433, related to https://github.com/open-mercato/cezar/issues/12.',
    });
    expect(store.getRun(run.id)?.referencedIssueUrl).toBe(
      'https://github.com/open-mercato/cezar/issues/433',
    );
  });

  it('a declared CEZ:ISSUE filters the candidates and owns issueNumber', () => {
    const { store, run } = freshRun();
    store.appendEvent(run.id, {
      type: 'result',
      result:
        'See https://github.com/open-mercato/cezar/issues/1 and https://github.com/open-mercato/cezar/issues/2',
    });
    store.applyMarkerRefs(run.id, { issue: 2 });
    const loaded = store.getRun(run.id);
    expect(loaded?.referencedIssueUrl).toBe('https://github.com/open-mercato/cezar/issues/2');
    expect(loaded?.issueNumber).toBe(2);
  });

  it('keeps the issue candidate working set capped at eight distinct links', () => {
    const { store, run } = freshRun();
    for (let n = 1; n <= 9; n += 1) {
      store.appendEvent(run.id, {
        type: 'result',
        result: `See https://github.com/open-mercato/cezar/issues/${n}`,
      });
    }
    expect(store.getRun(run.id)?.referencedIssueCandidates).toHaveLength(8);
    expect(store.getRun(run.id)?.referencedIssueUrl).toBeUndefined();
    expect(store.getRun(run.id)?.issueNumber).toBeUndefined();
  });

  it('never overwrites a marker-owned issueNumber from a stray link', () => {
    const { store, run } = freshRun();
    store.applyMarkerRefs(run.id, { issue: 500 });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Mentioned in https://github.com/open-mercato/cezar/issues/9',
    });
    expect(store.getRun(run.id)?.issueNumber).toBe(500);
  });
});

describe("RunStore — a task never adopts another repository's ref (#945)", () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-repo-scope-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const HANDLE = { owner: 'open-mercato', name: 'cezar' };

  /** A store that already knows which repository it is, as the background arming leaves it. */
  const scopedRun = (task = 'task', handle: typeof HANDLE | null = HANDLE) => {
    const store = RunStore.open(dataDir);
    store.setRepoHandle(handle);
    const run = store.createRun({ title: 't', workflow: 'w', task, steps: [] });
    return { store, run };
  };

  it('drops a lone foreign PR the prompt never named — the reported defect', () => {
    // "assessing Phase 0 SQL safety": a research task cites one upstream PR, and the
    // one-distinct-candidate rule made it the task's identity.
    const { store, run } = scopedRun('assessing Phase 0 SQL safety');
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Migration safety is discussed in https://github.com/supabase/cli/pull/6056.',
    });
    const loaded = store.getRun(run.id);
    expect(loaded?.referencedPullRequestUrl).toBeUndefined();
    // Collected as evidence all the same — the guard changes what is PROMOTED, never what is
    // recorded (the #526 rule).
    expect(loaded?.referencedPrCandidates).toEqual(['https://github.com/supabase/cli/pull/6056']);
  });

  it('drops a lone foreign issue AND refuses to seed issueNumber from it', () => {
    const { store, run } = scopedRun('assessing Phase 0 SQL safety');
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Tracked upstream as https://github.com/supabase/cli/issues/6056.',
    });
    const loaded = store.getRun(run.id);
    expect(loaded?.referencedIssueUrl).toBeUndefined();
    expect(loaded?.issueNumber).toBeUndefined();
    expect(loaded?.referencedIssueCandidates).toEqual([
      'https://github.com/supabase/cli/issues/6056',
    ]);
  });

  it('keeps a foreign PR the task prompt itself names — the #819 cross-repo case', () => {
    const { store, run } = scopedRun(
      'om-auto-fix-pr https://github.com/open-mercato/open-mercato/pull/1977',
    );
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Working on https://github.com/open-mercato/open-mercato/pull/1977 now.',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/open-mercato/pull/1977',
    );
  });

  it('corroboration accepts the bare owner/repo, not only a pasted URL', () => {
    const { store, run } = scopedRun('port the fix over to open-mercato/open-mercato');
    store.appendEvent(run.id, {
      type: 'result',
      result: 'See https://github.com/open-mercato/open-mercato/pull/1977.',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/open-mercato/pull/1977',
    );
  });

  it("leaves the project's own PRs alone — the ordinary #407 path", () => {
    const { store, run } = scopedRun();
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Reviewed https://github.com/open-mercato/cezar/pull/407 — looks good.',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/407',
    );
  });

  it('matches the handle case-insensitively', () => {
    const { store, run } = scopedRun('task', { owner: 'Open-Mercato', name: 'Cezar' });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'See https://github.com/open-mercato/cezar/pull/407.',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/open-mercato/cezar/pull/407',
    );
  });

  it('an unknown handle keeps pre-#945 behavior — degrade, never fail', () => {
    // No `gh`, no remote, a non-git root, hosted mode: `resolveRepoHandle` answers null and the
    // foreign URL is adopted exactly as it was before this guard existed.
    const { store, run } = scopedRun('assessing Phase 0 SQL safety', null);
    store.appendEvent(run.id, {
      type: 'result',
      result: 'Migration safety is discussed in https://github.com/supabase/cli/pull/6056.',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/supabase/cli/pull/6056',
    );
  });

  it('a store that was never armed keeps pre-#945 behavior too', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.appendEvent(run.id, {
      type: 'result',
      result: 'See https://github.com/supabase/cli/pull/6056.',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(
      'https://github.com/supabase/cli/pull/6056',
    );
  });

  it('vetoes a foreign URL a CEZ:PR marker declared', () => {
    // The marker owns the resolution, but it can only ever pick from the candidate list — and a
    // foreign candidate is not adoptable, so the chip stays empty rather than pointing away.
    const { store, run } = scopedRun('task');
    store.appendEvent(run.id, {
      type: 'result',
      result: 'See https://github.com/supabase/cli/pull/6056.',
    });
    store.applyMarkerRefs(run.id, { pr: 6056 });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBeUndefined();
  });

  describe('healing records the un-scoped rule already poisoned', () => {
    /** Persist one record, then reopen and arm — what a cockpit restart does. */
    const reopenArmed = (
      record: Partial<RunRecord> & { task: string },
      handle: typeof HANDLE | null = HANDLE,
    ) => {
      const seed = RunStore.open(dataDir);
      const run = seed.createRun({ title: 't', workflow: 'w', task: record.task, steps: [] });
      seed.updateRun(run.id, record);
      seed.flush();

      const reopened = RunStore.open(dataDir);
      // Snapshot the VALUE, not the record: `getRun` hands back the live object the sweep
      // mutates in place, so holding the reference would show the healed state either way.
      const before = reopened.getRun(run.id)?.referencedPullRequestUrl;
      reopened.setRepoHandle(handle);
      return { before, after: reopened.getRun(run.id) };
    };

    it('drops a stored foreign referencedPullRequestUrl when the handle arrives', () => {
      const { before, after } = reopenArmed({
        task: 'assessing Phase 0 SQL safety',
        referencedPullRequestUrl: 'https://github.com/supabase/cli/pull/6056',
        referencedPrCandidates: ['https://github.com/supabase/cli/pull/6056'],
      });
      // Before arming, the poisoned value is still there — the heal is not a load-time rewrite.
      expect(before).toBe('https://github.com/supabase/cli/pull/6056');
      expect(after?.referencedPullRequestUrl).toBeUndefined();
      // Evidence survives the heal — only the conclusion drawn from it was wrong.
      expect(after?.referencedPrCandidates).toEqual(['https://github.com/supabase/cli/pull/6056']);
    });

    it('keeps a stored foreign URL the prompt corroborates', () => {
      const { after } = reopenArmed({
        task: 'om-auto-fix-pr https://github.com/open-mercato/open-mercato/pull/1977',
        referencedPullRequestUrl: 'https://github.com/open-mercato/open-mercato/pull/1977',
      });
      expect(after?.referencedPullRequestUrl).toBe(
        'https://github.com/open-mercato/open-mercato/pull/1977',
      );
    });

    it("keeps a stored URL from the project's own repo", () => {
      const { after } = reopenArmed({
        task: 'task',
        referencedPullRequestUrl: 'https://github.com/open-mercato/cezar/pull/407',
      });
      expect(after?.referencedPullRequestUrl).toBe('https://github.com/open-mercato/cezar/pull/407');
    });

    it('revokes an issueNumber this janitor seeded from the dropped URL', () => {
      const { after } = reopenArmed({
        task: 'assessing Phase 0 SQL safety',
        referencedIssueUrl: 'https://github.com/supabase/cli/issues/6056',
        issueNumber: 6056,
        referencedIssueNumberSeeded: true,
      });
      expect(after?.referencedIssueUrl).toBeUndefined();
      expect(after?.issueNumber).toBeUndefined();
      expect(after?.referencedIssueNumberSeeded).toBeUndefined();
    });

    it('leaves an issueNumber it did NOT seed alone', () => {
      // The prompt, the namer or a CEZ:ISSUE marker owns that number — dropping the foreign URL
      // must not take it with them.
      const { after } = reopenArmed({
        task: 'fix issue 42',
        referencedIssueUrl: 'https://github.com/supabase/cli/issues/6056',
        issueNumber: 42,
      });
      expect(after?.referencedIssueUrl).toBeUndefined();
      expect(after?.issueNumber).toBe(42);
    });

    it('a null handle heals nothing — there is nothing to prove foreign against', () => {
      const { after } = reopenArmed(
        {
          task: 'assessing Phase 0 SQL safety',
          referencedPullRequestUrl: 'https://github.com/supabase/cli/pull/6056',
        },
        null,
      );
      expect(after?.referencedPullRequestUrl).toBe('https://github.com/supabase/cli/pull/6056');
    });

    it('is one-directional — it never invents an association', () => {
      // A record with candidates but no resolution stays unresolved: the sweep only ever clears.
      const { after } = reopenArmed({
        task: 'task',
        referencedPullRequestUrl: undefined,
        referencedPrCandidates: [
          'https://github.com/open-mercato/cezar/pull/1',
          'https://github.com/supabase/cli/pull/6056',
        ],
      });
      expect(after?.referencedPullRequestUrl).toBeUndefined();
    });

    it('emits the corrected record so an open cockpit repaints', () => {
      const seed = RunStore.open(dataDir);
      const run = seed.createRun({
        title: 't',
        workflow: 'w',
        task: 'assessing Phase 0 SQL safety',
        steps: [],
      });
      seed.updateRun(run.id, {
        referencedPullRequestUrl: 'https://github.com/supabase/cli/pull/6056',
      });
      const seen: string[] = [];
      seed.on('run', (r: RunRecord) => seen.push(r.id));
      seed.setRepoHandle(HANDLE);
      expect(seen).toContain(run.id);
    });
  });

  it('does not rescue a candidate today’s rule already calls ambiguous', () => {
    // Strictly subtractive: two candidates, one foreign, still resolves to nothing. Filtering the
    // list before resolving would have promoted the local one — a wider change than the fix needs.
    const { store, run } = scopedRun('task');
    store.appendEvent(run.id, {
      type: 'result',
      result:
        'Compare https://github.com/open-mercato/cezar/pull/1 with https://github.com/supabase/cli/pull/6056.',
    });
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBeUndefined();
  });
});

describe('RunStore — seq survives a restart (#424 symptom class)', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-seq-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('continues numbering above the NDJSON max after reopen, so replayed clients keep receiving', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] });
    store.appendEvent(run.id, { type: 'note', message: 'one' });
    store.appendEvent(run.id, { type: 'note', message: 'two' });
    store.flush();

    // A client that replayed the file now dedups with maxSeq = 2. A restarted
    // process restarting seqs at 1 would have every resumed event dropped.
    const reopened = RunStore.open(dataDir, { keepLive: true });
    const resumed = reopened.appendEvent(run.id, { type: 'note', message: 'after restart' });
    expect(resumed.seq).toBe(3);
    const seqs = reopened.readEvents(run.id).map((e) => e.seq);
    expect(seqs).toEqual([1, 2, 3]);
  });

  it('starts at 1 for a run with no event file', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] });
    expect(store.appendEvent(run.id, { type: 'note', message: 'first' }).seq).toBe(1);
  });
});

describe('RunStore — provider authorization callouts', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-provider-auth-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('persists the structured provider-auth-required event without vendor error text', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] });

    store.appendEvent(run.id, {
      type: 'provider-auth-required',
      provider: 'claude',
      authFailureId: 'auth-incident-1',
      stepId: 'implementation',
    });

    expect(store.readEvents(run.id)).toEqual([expect.objectContaining({
      type: 'provider-auth-required',
      provider: 'claude',
      authFailureId: 'auth-incident-1',
      stepId: 'implementation',
    })]);
    expect(JSON.stringify(store.readEvents(run.id))).not.toContain('OAuth');
    expect(JSON.stringify(store.readEvents(run.id))).not.toContain('token');
  });
});

/** #472 — the queued prompt stack. Additive optional field, and (like `task`)
 *  deliberately outside `redactPatch`'s field list. */
describe('RunStore — queuedMessages (#472)', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    delete process.env.GITHUB_TOKEN;
    delete process.env.CEZ_REDACT_SECRETS;
  });

  it('parses a runs.json written before the field existed', () => {
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([LEGACY_RUN]));
    const store = RunStore.open(dataDir);
    const run = store.getRun('legacy-1');
    expect(run).toBeDefined();
    // `undefined` reads as an empty stack — no migration, no default to write back.
    expect(run?.queuedMessages).toBeUndefined();
  });

  it('round-trips a record carrying the stack', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'ship it', steps: [] });
    store.updateRun(run.id, {
      queuedMessages: [
        { id: 'm1', text: 'and update the changelog', createdAt: '2026-07-21T10:00:00.000Z' },
        {
          id: 'm2',
          text: 'see this mock',
          images: [`/api/v1/runs/${run.id}/images/pasted-1.png`],
          createdAt: '2026-07-21T10:01:00.000Z',
        },
      ],
    });
    store.flush();

    const reopened = RunStore.open(dataDir);
    const stack = reopened.getRun(run.id)?.queuedMessages;
    expect(stack).toHaveLength(2);
    expect(stack?.[0]).toEqual({
      id: 'm1',
      text: 'and update the changelog',
      createdAt: '2026-07-21T10:00:00.000Z',
    });
    expect(stack?.[1]?.images).toEqual([`/api/v1/runs/${run.id}/images/pasted-1.png`]);
  });

  /** The `task` rule (above) extended to the stack: these strings are replayed
   *  into `{{task}}` verbatim at dequeue, so redacting one would corrupt the run. */
  it('leaves a secret in a stacked message verbatim, exactly as it leaves `task`', () => {
    process.env.GITHUB_TOKEN = 'gho_thisisarealsecrettoken123456';
    delete process.env.CEZ_REDACT_SECRETS;
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'deploy', steps: [] });
    store.updateRun(run.id, {
      queuedMessages: [
        { id: 'm1', text: 'use gho_thisisarealsecrettoken123456', createdAt: '2026-07-21T10:00:00.000Z' },
      ],
    });
    expect(store.getRun(run.id)?.queuedMessages?.[0]?.text).toBe(
      'use gho_thisisarealsecrettoken123456',
    );
  });
});

describe('RunStore — read receipts (#unread-done-items)', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  /** Create a run and drive it to a terminal status with a finishedAt, the way the run manager
   *  does — so the read/unread rule has a real "finished" instant to compare against. The instant
   *  is safely in the past: `setRead`/`markAllRead` stamp `seenAt` from the real wall clock, so a
   *  future `finishedAt` would make a just-read run compare as still-unread. */
  const FINISHED_AT = '2020-01-01T00:00:00.000Z';
  function finishedRun(store: RunStore, status: 'done' | 'failed' | 'cancelled'): string {
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] });
    store.updateRun(run.id, { status, finishedAt: FINISHED_AT });
    return run.id;
  }

  it('setRead stamps seenAt, round-trips, and returns the record', () => {
    const store = RunStore.open(dataDir);
    const id = finishedRun(store, 'done');
    expect(store.getRun(id)?.seenAt).toBeUndefined();

    const updated = store.setRead(id);
    expect(updated?.seenAt).toBeDefined();
    store.flush();

    expect(RunStore.open(dataDir).getRun(id)?.seenAt).toBe(updated?.seenAt);
  });

  it('setRead returns undefined for an unknown id', () => {
    const store = RunStore.open(dataDir);
    expect(store.setRead('nope')).toBeUndefined();
  });

  it('setUnread clears the receipt, round-trips, and returns the record (#775)', () => {
    const store = RunStore.open(dataDir);
    const id = finishedRun(store, 'done');
    store.setRead(id);
    expect(store.getRun(id)?.seenAt).toBeDefined();

    const updated = store.setUnread(id);
    // Cleared, not blanked: `isUnread` and the store's own `markAllRead` both key on the
    // field being ABSENT, so an empty-string receipt would read as "seen at the epoch".
    expect(updated?.seenAt).toBeUndefined();
    expect(Object.hasOwn(updated!, 'seenAt')).toBe(false);
    store.flush();

    expect(RunStore.open(dataDir).getRun(id)?.seenAt).toBeUndefined();
  });

  it('setUnread is idempotent on an already-unread run', () => {
    const store = RunStore.open(dataDir);
    const id = finishedRun(store, 'done');

    expect(store.setUnread(id)?.seenAt).toBeUndefined();
    expect(store.setUnread(id)?.seenAt).toBeUndefined();
  });

  it('setUnread returns undefined for an unknown id', () => {
    const store = RunStore.open(dataDir);
    expect(store.setUnread('nope')).toBeUndefined();
  });

  it('a run put back to unread is counted again by the next markAllRead sweep', () => {
    // The point of clearing rather than flagging: the run rejoins the unread population every
    // other reader already computes, so the badge, the sweep and the marker all agree again.
    const store = RunStore.open(dataDir);
    const id = finishedRun(store, 'done');
    store.setRead(id);
    expect(store.markAllRead()).toBe(0);

    store.setUnread(id);
    expect(store.markAllRead()).toBe(1);
    expect(store.getRun(id)?.seenAt).toBeDefined();
  });

  it('still loads an old runs.json with no seenAt (additive)', () => {
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([LEGACY_RUN]), 'utf8');
    expect(RunStore.open(dataDir).getRun('legacy-1')?.seenAt).toBeUndefined();
  });

  it('markAllRead stamps only unread done/failed runs and returns the count', () => {
    const store = RunStore.open(dataDir);
    const doneUnread = finishedRun(store, 'done');
    const failedUnread = finishedRun(store, 'failed');
    const cancelled = finishedRun(store, 'cancelled');
    const alreadyRead = finishedRun(store, 'done');
    store.setRead(alreadyRead);
    const running = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] }).id;

    expect(store.markAllRead()).toBe(2);
    expect(store.getRun(doneUnread)?.seenAt).toBeDefined();
    expect(store.getRun(failedUnread)?.seenAt).toBeDefined();
    // Cancelled and still-running runs are never unread, so they stay untouched.
    expect(store.getRun(cancelled)?.seenAt).toBeUndefined();
    expect(store.getRun(running)?.seenAt).toBeUndefined();

    // Idempotent: a second sweep finds nothing left unread.
    expect(store.markAllRead()).toBe(0);
  });

  it('archiving retires a pending usage-limit resume — one run and in bulk', () => {
    // Archiving is how a user resigns from a task, so an archived run can never carry a promise
    // to resume itself (spec 2026-08-03-auto-resume-after-usage-limit). The rule lives in the
    // store because the "Archive finished" SWEEP never goes through the archive route, and a
    // user who archives fifty finished tasks has resigned from all fifty.
    const store = RunStore.open(dataDir);
    const limited = () => {
      const id = finishedRun(store, 'failed');
      store.updateRun(id, {
        autoResumeAt: '2026-08-03T18:41:48.000Z',
        autoResumeAttempts: 2,
      });
      return id;
    };
    const one = limited();
    store.setArchived(one, true);
    expect(store.getRun(one)?.autoResumeAt).toBeUndefined();
    expect(store.getRun(one)?.autoResumeAttempts).toBeUndefined();

    const swept = limited();
    expect(store.archiveFinished()).toBeGreaterThanOrEqual(1);
    expect(store.getRun(swept)?.archived).toBe(true);
    expect(store.getRun(swept)?.autoResumeAt).toBeUndefined();

    // Un-archiving restores the task, never the promise — that would resume a task the user
    // has already walked away from once.
    store.setArchived(one, false);
    expect(store.getRun(one)?.autoResumeAt).toBeUndefined();
  });

  it('markAllRead skips archived runs, exactly as the cockpit rule does', () => {
    // `isUnread()` (web/src/lib/read-state.ts) treats an archived run as never unread —
    // archiving is a stronger "done with this" than reading. The sweep has to agree, or the
    // count it answers would exceed the unread badge the user clicked, and archived history
    // would take a pointless write and `run` broadcast on every sweep.
    const store = RunStore.open(dataDir);
    const archived = finishedRun(store, 'done');
    store.setArchived(archived, true);
    const active = finishedRun(store, 'done');

    expect(store.markAllRead()).toBe(1);
    expect(store.getRun(active)?.seenAt).toBeDefined();
    expect(store.getRun(archived)?.seenAt).toBeUndefined();
  });

  it('markAllRead skips a run waiting out a usage limit, exactly as the cockpit rule does (#803)', () => {
    // The drift this pins: `isUnread()` (web/src/lib/read-state.ts) gained an `isScheduledResume`
    // exclusion with the auto-resume work — a `failed` run with a pending `autoResumeAt` is not a
    // done item, so it wears no marker and the nav badge does not count it — and this sweep never
    // gained the matching clause. The user-visible symptom: "Mark all read" silently stamped a
    // task the UI never presented as unread, and reported a count larger than the badge showed.
    const store = RunStore.open(dataDir);
    const scheduled = finishedRun(store, 'failed');
    store.updateRun(scheduled, { autoResumeAt: '2026-08-03T18:41:48.000Z', autoResumeAttempts: 1 });
    const ordinary = finishedRun(store, 'done');

    // The count is the badge's number: one, not two.
    expect(store.markAllRead()).toBe(1);
    expect(store.getRun(ordinary)?.seenAt).toBeDefined();
    expect(store.getRun(scheduled)?.seenAt).toBeUndefined();
  });

  it('markAllRead stamps the same run once its resume is no longer pending (#803)', () => {
    // The exclusion is about the APPOINTMENT, not the failure: clear the schedule and the run is
    // an ordinary unread `failed` done item again. Without this, the clause above would be
    // indistinguishable from "never stamp a failed run", which is a different (wrong) rule.
    const store = RunStore.open(dataDir);
    const id = finishedRun(store, 'failed');
    store.updateRun(id, { autoResumeAt: '2026-08-03T18:41:48.000Z' });
    expect(store.markAllRead()).toBe(0);

    store.updateRun(id, { autoResumeAt: undefined });
    expect(store.markAllRead()).toBe(1);
    expect(store.getRun(id)?.seenAt).toBeDefined();
  });
});

describe('RunStore — waitingSince', () => {
  let dataDir: string;
  const AT = '2026-10-05T10:00:00.000Z';
  const ask = (requestId: string) => ({ requestId, askedAt: AT, questions: [{ question: 'Which?' }] }) as RunRecord['attentionRequest'];

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-waiting-'));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(AT) });
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const later = (ms: number) => vi.setSystemTime(Date.parse(AT) + ms);
  const parked = (store: RunStore): string => {
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] });
    store.updateRun(run.id, { status: 'waiting' });
    return run.id;
  };

  it('stamps entering `waiting`, and holds through writes that are not a new wait', () => {
    const store = RunStore.open(dataDir);
    const id = parked(store);
    expect(store.getRun(id)?.waitingSince).toBe(AT);
    later(1000);
    store.updateRun(id, { status: 'waiting', activity: undefined });
    store.updateRun(id, { error: 'noise' });
    expect(store.getRun(id)?.waitingSince).toBe(AT);
  });

  it('a new wait gets a new stamp, after a turn or on a new question', () => {
    const store = RunStore.open(dataDir);
    const id = parked(store);
    later(1000);
    store.updateRun(id, { status: 'running' });
    expect(store.getRun(id)?.waitingSince).toBeUndefined();
    store.updateRun(id, { status: 'waiting', attentionRequest: ask('one') });
    const second = store.getRun(id)?.waitingSince;
    expect(second).not.toBe(AT);
    later(2000);
    store.updateRun(id, { status: 'waiting', attentionRequest: ask('two') });
    expect(store.getRun(id)?.waitingSince).not.toBe(second);
  });

  it('survives the session closing on the question, and goes with the answer or a plain failure', () => {
    const store = RunStore.open(dataDir);
    const id = parked(store);
    later(1000);
    const closedAt = new Date().toISOString();
    store.updateRun(id, { status: 'failed', finishedAt: closedAt, awaitingAnswerSince: closedAt });
    store.flush();
    expect(store.getRun(id)?.waitingSince).toBe(AT);
    expect(RunStore.open(dataDir, { keepLive: true }).getRun(id)?.waitingSince).toBe(AT);
    store.updateRun(id, { status: 'queued' });
    expect(store.getRun(id)?.waitingSince).toBeUndefined();

    const other = parked(store);
    store.updateRun(other, { status: 'failed' });
    expect(store.getRun(other)?.waitingSince).toBeUndefined();
  });

  it('a legacy wait with no stamp is closed at its last step, not its start', () => {
    const run = {
      ...RunStore.open(dataDir).createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] }),
      status: 'waiting' as const,
      startedAt: AT,
      steps: [{ id: 's', name: 's', kind: 'agent' as const, status: 'waiting' as const, iterations: 1, tokensUsed: 0, startedAt: AT, finishedAt: '2026-10-05T10:05:00.000Z' }],
    } as RunRecord;
    reconcileLoadedRun(run);
    expect(run.finishedAt).toBe('2026-10-05T10:05:00.000Z');
  });

  it('goes when the task is archived, with the question it belonged to', () => {
    const store = RunStore.open(dataDir);
    const id = parked(store);
    store.updateRun(id, { status: 'failed', finishedAt: AT, awaitingAnswerSince: AT });
    store.setArchived(id, true);
    expect(store.getRun(id)?.waitingSince).toBeUndefined();
  });
});

/**
 * `awaitingAnswerSince`: a `failed` run whose session closed on an unanswered `CEZ:ASK`. The
 * cockpit keeps it under "needs you", so the store owns the invariant that only a `failed` run
 * carries it — a Continue, a Finish, a cancel, an archive and a reload all retire it on their own.
 */
describe('RunStore — awaitingAnswerSince', () => {
  let dataDir: string;
  const AT = '2026-10-05T10:00:00.000Z';

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-awaiting-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const awaiting = (store: RunStore): string => {
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] });
    store.updateRun(run.id, { status: 'failed', finishedAt: AT, awaitingAnswerSince: AT });
    return run.id;
  };

  it('survives a failed-to-failed write and a reload', () => {
    const store = RunStore.open(dataDir);
    const id = awaiting(store);
    store.updateRun(id, { status: 'failed', error: 'still unanswered' });
    expect(store.getRun(id)?.awaitingAnswerSince).toBe(AT);
    store.flush();
    expect(RunStore.open(dataDir, { keepLive: true }).getRun(id)?.awaitingAnswerSince).toBe(AT);
  });

  it.each(['running', 'queued', 'waiting', 'done', 'review', 'cancelled'] as const)(
    'is retired when the run moves to %s',
    (status) => {
      const store = RunStore.open(dataDir);
      const id = awaiting(store);
      store.updateRun(id, { status });
      expect(store.getRun(id)?.awaitingAnswerSince).toBeUndefined();
    },
  );

  it('is retired by archiving that one run', () => {
    const store = RunStore.open(dataDir);
    const one = awaiting(store);
    store.setArchived(one, true);
    expect(store.getRun(one)?.awaitingAnswerSince).toBeUndefined();
  });

  it('is a gate the "Archive finished" sweep leaves alone, like review', () => {
    const store = RunStore.open(dataDir);
    const open = awaiting(store);
    const outcome = store.createRun({ title: 'o', workflow: 'quick-task', task: 'o', steps: [] });
    store.updateRun(outcome.id, { status: 'failed', finishedAt: AT });
    expect(store.archiveFinished()).toBe(1);
    expect(store.getRun(outcome.id)?.archived).toBe(true);
    expect(store.getRun(open)?.archived).toBe(false);
    expect(store.getRun(open)?.awaitingAnswerSince).toBe(AT);
  });

  it('markAllRead leaves an awaiting run alone, exactly as the cockpit rule does', () => {
    const store = RunStore.open(dataDir);
    const id = awaiting(store);
    expect(store.markAllRead()).toBe(0);
    expect(store.getRun(id)?.seenAt).toBeUndefined();
  });

  it('a reader that does not recover turns a waiting ASK park into an awaiting failure', () => {
    const store = RunStore.open(dataDir);
    const parked = store.createRun({ title: 'p', workflow: 'quick-task', task: 'p', steps: [] });
    store.updateRun(parked.id, { status: 'waiting', askParked: true });
    const plain = store.createRun({ title: 'w', workflow: 'quick-task', task: 'w', steps: [] });
    store.updateRun(plain.id, { status: 'waiting' });
    store.flush();

    const reopened = RunStore.open(dataDir);
    expect(reopened.getRun(parked.id)?.status).toBe('failed');
    // Stamped from `finishedAt`, so repeated cold reads agree on the instant.
    expect(reopened.getRun(parked.id)?.awaitingAnswerSince).toBe(reopened.getRun(parked.id)?.finishedAt);
    expect(reopened.getRun(parked.id)?.askParked).toBeUndefined();
    expect(reopened.getRun(plain.id)?.status).toBe('failed');
    expect(reopened.getRun(plain.id)?.awaitingAnswerSince).toBeUndefined();
  });

  it('a cold read of any wait lands on the same instant every time', () => {
    const store = RunStore.open(dataDir);
    const asked = store.createRun({ title: 'q', workflow: 'quick-task', task: 'q', steps: [] });
    store.updateRun(asked.id, {
      status: 'waiting',
      attentionRequest: { requestId: 'q1', askedAt: AT, questions: [{ question: 'Which?' }] } as RunRecord['attentionRequest'],
    });
    store.flush();

    const read = () => readRunIndexFromDisk(dataDir).find((run) => run.id === asked.id);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 1000 });
    const first = read();
    vi.setSystemTime(Date.now() + 60_000);
    const second = read();
    vi.useRealTimers();
    // A native question is a question to a cold reader too, the way `recover()` reads it.
    expect(first?.awaitingAnswerSince).toBeDefined();
    expect(first?.waitingSince).toBe(store.getRun(asked.id)?.waitingSince);
    expect(second?.finishedAt).toBe(first?.finishedAt);
  });

  it('a record older than `waitingSince` still reads the same way twice', () => {
    const store = RunStore.open(dataDir);
    const parked = store.createRun({ title: 'p', workflow: 'quick-task', task: 'p', steps: [] });
    store.updateRun(parked.id, { status: 'waiting', askParked: true });
    store.flush();
    const path = join(dataDir, 'runs.json');
    const legacy = (JSON.parse(readFileSync(path, 'utf8')) as Array<Record<string, unknown>>).map(({ waitingSince: _dropped, ...rest }) => rest);
    writeFileSync(path, JSON.stringify(legacy));

    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(AT) });
    const first = readRunIndexFromDisk(dataDir)[0];
    vi.setSystemTime(Date.parse(AT) + 60_000);
    const second = readRunIndexFromDisk(dataDir)[0];
    vi.useRealTimers();
    expect(first?.awaitingAnswerSince).toBeDefined();
    expect(second?.awaitingAnswerSince).toBe(first?.awaitingAnswerSince);
  });

  it('drops a stray value from a non-failed record on load', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] });
    store.updateRun(run.id, { status: 'done', finishedAt: AT });
    store.flush();
    const path = join(dataDir, 'runs.json');
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Array<Record<string, unknown>>;
    raw.find((r) => r.id === run.id)!.awaitingAnswerSince = AT;
    writeFileSync(path, JSON.stringify(raw));
    expect(RunStore.open(dataDir).getRun(run.id)?.awaitingAnswerSince).toBeUndefined();
  });
});

describe('RunStore — the legacy `claude-cli` runner id (#547)', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('loads a record carrying `claude-cli` and folds it to `claude`', () => {
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([
        {
          ...LEGACY_RUN,
          runner: 'claude-cli',
          steps: [
            {
              id: 'task',
              name: 'Do the task',
              kind: 'agent',
              status: 'done',
              iterations: 1,
              tokensUsed: 0,
              sessionId: 'sess-1',
              backend: 'claude-cli',
            },
          ],
        },
      ]),
      'utf8',
    );

    const run = RunStore.open(dataDir).getRun('legacy-1');
    // Parsed, not dropped — and normalized, so no consumer sees a fourth runner id.
    expect(run?.runner).toBe('claude');
    expect(run?.steps[0]?.backend).toBe('claude');
  });

  it('does not let one `claude-cli` record evict the rest of runs.json', () => {
    // The regression this guards: the loader `safeParse`s the WHOLE array, so before #547 a
    // single record carrying the legacy id took every other run in the file down with it —
    // the exact failure mode BACKWARD_COMPATIBILITY.md §3 warns about.
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([
        { ...LEGACY_RUN, id: 'legacy-cli', runner: 'claude-cli' },
        { ...LEGACY_RUN, id: 'modern', runner: 'codex' },
      ]),
      'utf8',
    );

    const store = RunStore.open(dataDir);
    expect(store.getRun('legacy-cli')?.runner).toBe('claude');
    expect(store.getRun('modern')?.runner).toBe('codex');
  });

  it('a `cursor` record and a `claude-cli` record round-trip together — neither evicts the file (#807)', () => {
    // The regression this guards: widening `storedRunnerSchema` for the fourth backend without
    // keeping the legacy `claude-cli` member (or vice versa) would make one of the two records
    // a parse failure, and since the loader `safeParse`s the WHOLE array, that drops every run
    // in the file — not just the one carrying the id neither side kept.
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([
        { ...LEGACY_RUN, id: 'legacy-cli', runner: 'claude-cli' },
        { ...LEGACY_RUN, id: 'cursor-run', runner: 'cursor' },
      ]),
      'utf8',
    );

    const store = RunStore.open(dataDir);
    expect(store.getRun('legacy-cli')?.runner).toBe('claude');
    expect(store.getRun('cursor-run')?.runner).toBe('cursor');
  });

  it('rewrites the folded id on the next save, so the narrowing is one-way', () => {
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([{ ...LEGACY_RUN, runner: 'claude-cli' }]),
      'utf8',
    );

    const store = RunStore.open(dataDir);
    store.updateRun('legacy-1', { title: 'touched' });
    store.flush();

    // The index is re-serialized from the PARSED records, so `claude-cli` is gone from disk.
    const onDisk = readFileSync(join(dataDir, 'runs.json'), 'utf8');
    expect(onDisk).not.toContain('claude-cli');
    expect(JSON.parse(onDisk)[0].runner).toBe('claude');
  });

  it('persists and reloads a `pi` run, index and step alike (#387)', () => {
    // `storedRunnerSchema` derives from `RUNNER_IDS` rather than re-listing the ids, so a new
    // runner is readable the moment it is registered. Without this, a completed pi run would
    // fail the whole-array parse on the next boot and take every other run down with it.
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([
        {
          ...LEGACY_RUN,
          runner: 'pi',
          steps: [
            {
              id: 'task',
              name: 'Do the task',
              kind: 'agent',
              status: 'done',
              iterations: 1,
              tokensUsed: 0,
              sessionId: 'pi-sess-1',
              backend: 'pi',
            },
          ],
        },
      ]),
      'utf8',
    );

    const run = RunStore.open(dataDir).getRun('legacy-1');
    expect(run?.runner).toBe('pi');
    expect(run?.steps[0]?.backend).toBe('pi');
  });

  it('still rejects a runner id that is not a legacy spelling of a real backend', () => {
    // Widening the READ side is not an invitation to accept anything: an unknown id is still
    // a parse failure, which is what keeps the enum meaningful.
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([{ ...LEGACY_RUN, runner: 'no-such-runner' }]),
      'utf8',
    );
    expect(RunStore.open(dataDir).getRun('legacy-1')).toBeUndefined();
  });
});

describe('RunStore — per-record salvage of records this version cannot read (Phase 0, #581)', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const readable = { ...LEGACY_RUN, id: 'good-1', createdAt: '2026-01-02T00:00:00.000Z' };
  // A record a NEWER cezar wrote: a runner id and a field this version has never heard of.
  const unreadable = { ...LEGACY_RUN, id: 'future-1', runner: 'no-such-runner', createdAt: '2026-01-03T00:00:00.000Z', novelField: { nested: true } };
  const write = (entries: unknown[]) => writeFileSync(join(dataDir, 'runs.json'), JSON.stringify(entries), 'utf8');
  const onDisk = (): Array<Record<string, unknown>> => JSON.parse(readFileSync(join(dataDir, 'runs.json'), 'utf8'));

  it('loads the records it can read, keeps the other one unread, and writes it back verbatim in order', () => {
    write([unreadable, readable]);
    const store = RunStore.open(dataDir);
    expect(store.getRun('good-1')?.id).toBe('good-1');
    expect(store.getRun('future-1')).toBeUndefined();
    expect(store.listRuns().map((r) => r.id)).toEqual(['good-1']);
    expect(store.getIndexReadHealth()).toEqual({ state: 'complete', omittedRuns: 1, reason: 'Some task records could not be read by this server' });

    store.createRun({ title: 'new', workflow: 'quick-task', task: 'new', steps: [] });
    store.flush();
    const saved = onDisk();
    expect(saved.map((r) => r.id)).toEqual([expect.any(String), 'future-1', 'good-1']); // createdAt-descending
    expect(saved.find((r) => r.id === 'future-1')).toEqual(unreadable); // byte-for-byte the element that came in
  });

  it('deleteRun removes a salvaged record and its companions, and it stays gone after the next save', async () => {
    write([unreadable, readable]);
    const store = RunStore.open(dataDir); // creates <dataDir>/runs
    writeFileSync(join(dataDir, 'runs', 'future-1.ndjson'), '{"type":"note"}\n', 'utf8');
    mkdirSync(join(prCheckoutDir(dataDir, 'future-1'), 'tree'), { recursive: true });
    expect(store.deleteRun('future-1')).toBe(true);
    expect(existsSync(join(dataDir, 'runs', 'future-1.ndjson'))).toBe(false);
    // A review's exported PR goes with the task, off the event loop.
    await vi.waitFor(() => expect(existsSync(prCheckoutDir(dataDir, 'future-1'))).toBe(false));
    store.flush();
    expect(onDisk().map((r) => r.id)).toEqual(['good-1']);
    expect(store.deleteRun('future-1')).toBe(false);
  });

  it('retention counts salvaged records, so the pool is bounded by the same caps as the file', () => {
    // MAX_RUNS_KEPT is 300: 300 readable records newer than two salvaged ones push both out.
    const many = Array.from({ length: 300 }, (_, i) => ({
      ...LEGACY_RUN,
      id: `live-${String(i).padStart(3, '0')}`,
      createdAt: `2026-02-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
    }));
    const oldSalvaged = [
      { ...unreadable, id: 'future-old-a', createdAt: '2025-12-01T00:00:00.000Z' },
      { ...unreadable, id: 'future-old-b', createdAt: '2025-12-02T00:00:00.000Z' },
    ];
    write([...oldSalvaged, ...many]);
    const store = RunStore.open(dataDir);
    // Pools count settled runs, so the new run takes its slot when it settles.
    const created = store.createRun({ title: 'new', workflow: 'quick-task', task: 'new', steps: [] });
    store.updateRun(created.id, { status: 'done' });
    store.flush();
    const ids = onDisk().map((r) => r.id);
    expect(ids).not.toContain('future-old-a');
    expect(ids).not.toContain('future-old-b');
    expect(ids).toHaveLength(300);
  });

  it('drops an element with no usable id/createdAt and counts it, instead of failing the whole file', () => {
    write([readable, { runner: 'no-such-runner', title: 'no header' }, { id: 'no-created-at', title: 'x' }]);
    const store = RunStore.open(dataDir);
    expect(store.listRuns().map((r) => r.id)).toEqual(['good-1']);
    expect(store.getIndexReadHealth().omittedRuns).toBe(2);
    store.flush();
    expect(onDisk().map((r) => r.id)).toEqual(['good-1']);
  });

  it('carries over a record another (newer) process wrote that this version cannot read', () => {
    write([readable]);
    const store = RunStore.open(dataDir);
    // The other process appends a record while this store is open.
    write([unreadable, readable]);
    store.createRun({ title: 'mine', workflow: 'quick-task', task: 'mine', steps: [] });
    store.flush();
    expect(onDisk().find((r) => r.id === 'future-1')).toEqual(unreadable);
  });
});

describe('RunStore — promotedAt ("Run First")', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const newRun = (store: RunStore): string =>
    store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] }).id;

  it('round-trips while the run stays queued', () => {
    const store = RunStore.open(dataDir);
    const id = newRun(store);
    store.updateRun(id, { status: 'queued', promotedAt: '2026-09-23T10:00:00.000Z' });
    store.updateRun(id, { title: 'renamed' });
    store.flush();
    // `keepLive` — the recovering open RunManager uses; a plain reader fails queued runs.
    expect(RunStore.open(dataDir, { keepLive: true }).getRun(id)?.promotedAt).toBe('2026-09-23T10:00:00.000Z');
  });

  it.each(['running', 'cancelled', 'failed', 'waiting', 'review', 'done'] as const)(
    'is retired when the run leaves the queue (%s), so a later re-queue lands at the tail',
    (status) => {
      const store = RunStore.open(dataDir);
      const id = newRun(store);
      store.updateRun(id, { status: 'queued', promotedAt: '2026-09-23T10:00:00.000Z' });
      store.updateRun(id, { status });
      expect(store.getRun(id)?.promotedAt).toBeUndefined();
      store.updateRun(id, { status: 'queued' });
      expect(store.getRun(id)?.promotedAt).toBeUndefined();
      store.flush();
      const persisted = JSON.parse(readFileSync(join(dataDir, 'runs.json'), 'utf8')) as Array<
        Record<string, unknown>
      >;
      expect(persisted.find((entry) => entry.id === id)).not.toHaveProperty('promotedAt');
    },
  );
});

describe('RunStore — promotedAt across a non-recovering load', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('a reader that fails interrupted queued runs also retires their "Run First" mark', () => {
    const store = RunStore.open(dataDir);
    const id = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] }).id;
    store.updateRun(id, { status: 'queued', promotedAt: '2026-09-23T10:00:00.000Z' });
    store.flush();

    const reader = RunStore.open(dataDir);
    expect(reader.getRun(id)?.status).toBe('failed');
    expect(reader.getRun(id)?.promotedAt).toBeUndefined();
    // …while the recovering open keeps it for RunManager.recover to honor.
    expect(RunStore.open(dataDir, { keepLive: true }).getRun(id)?.promotedAt).toBe('2026-09-23T10:00:00.000Z');
  });
});

describe('RunStore — pinned tasks (#935)', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const newRun = (store: RunStore): string =>
    store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] }).id;

  it('setPinned stamps the pin, round-trips it, and returns the record', () => {
    const store = RunStore.open(dataDir);
    const id = newRun(store);
    expect(store.getRun(id)?.pinned).toBeUndefined();

    const updated = store.setPinned(id, true);
    expect(updated?.pinned).toBe(true);
    expect(updated?.pinnedAt).toBeDefined();

    store.flush();
    expect(RunStore.open(dataDir).getRun(id)?.pinned).toBe(true);
  });

  it('unpinning DELETES both keys rather than writing pinned:false', () => {
    // The compatibility promise (BACKWARD_COMPATIBILITY.md §3): an unpinned record is
    // byte-identical to one written by a cezar that never heard of pins.
    const store = RunStore.open(dataDir);
    const id = newRun(store);
    store.setPinned(id, true);
    store.setPinned(id, false);
    store.flush();

    const persisted = JSON.parse(readFileSync(join(dataDir, 'runs.json'), 'utf8')) as Array<
      Record<string, unknown>
    >;
    const record = persisted.find((entry) => entry.id === id);
    expect(record).toBeDefined();
    expect(record).not.toHaveProperty('pinned');
    expect(record).not.toHaveProperty('pinnedAt');
  });

  it('is idempotent and unconditional — every status can be pinned', () => {
    const store = RunStore.open(dataDir);
    const id = newRun(store);
    store.updateRun(id, { status: 'running' });
    expect(store.setPinned(id, true)?.pinned).toBe(true);
    expect(store.setPinned(id, true)?.pinned).toBe(true);
    // Unpinning something that was never pinned is legal too, and changes nothing.
    const other = newRun(store);
    expect(store.setPinned(other, false)?.pinned).toBeUndefined();
  });

  it('answers undefined for a run it does not know', () => {
    expect(RunStore.open(dataDir).setPinned('no-such-run', true)).toBeUndefined();
  });

  it('archiving clears the pin — one run and in bulk', () => {
    // Archiving IS resigning from a task, so the pin goes with it. In the store rather than in
    // the route for the same reason the auto-resume rule is: the "Archive finished" sweep never
    // goes through a route.
    const store = RunStore.open(dataDir);
    const one = newRun(store);
    store.setPinned(one, true);
    store.setArchived(one, true);
    expect(store.getRun(one)?.pinned).toBeUndefined();
    expect(store.getRun(one)?.pinnedAt).toBeUndefined();

    const swept = newRun(store);
    store.updateRun(swept, { status: 'done', finishedAt: '2026-08-29T10:00:00.000Z' });
    store.setPinned(swept, true);
    expect(store.archiveFinished()).toBeGreaterThanOrEqual(1);
    expect(store.getRun(swept)?.archived).toBe(true);
    expect(store.getRun(swept)?.pinned).toBeUndefined();

    // Un-archiving restores the task, never the pin — the same rule the pending resume follows.
    store.setArchived(one, false);
    expect(store.getRun(one)?.pinned).toBeUndefined();
  });

  it('loads a record written before pins existed, and one hand-edited to carry them', () => {
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([
        { ...LEGACY_RUN, id: 'no-pin' },
        { ...LEGACY_RUN, id: 'hand-pinned', pinned: true, pinnedAt: '2026-08-29T10:00:00.000Z' },
      ]),
      'utf8',
    );

    const store = RunStore.open(dataDir);
    expect(store.getRun('no-pin')?.pinned).toBeUndefined();
    expect(store.getRun('hand-pinned')?.pinned).toBe(true);
  });
});

describe('RunStore — a save never drops another process’s runs', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const newRun = (store: RunStore, title: string): string =>
    store.createRun({ title, workflow: 'quick-task', task: title, steps: [] }).id;

  const idsOnDisk = (): string[] =>
    (JSON.parse(readFileSync(join(dataDir, 'runs.json'), 'utf8')) as RunRecord[]).map((r) => r.id);

  const recordOnDisk = (id: string): RunRecord | undefined =>
    (JSON.parse(readFileSync(join(dataDir, 'runs.json'), 'utf8')) as RunRecord[]).find(
      (r) => r.id === id,
    );

  it('keeps the run a second process started — the cockpit-plus-`cezar run` case', () => {
    // The reported symptom exactly: a cockpit is already open (store A) when a headless
    // `cezar run` (store B) opens the same data directory and starts a task. A's next save
    // used to serialize its own map over the whole file, so B's run left an .ndjson behind
    // with nothing in the index pointing at it.
    const cockpit = RunStore.open(dataDir);
    const fromCockpit = newRun(cockpit, 'started in the cockpit');
    cockpit.flush();

    const headless = RunStore.open(dataDir);
    const fromHeadless = newRun(headless, 'started by cezar run');
    headless.flush();

    cockpit.updateRun(fromCockpit, { status: 'running' });
    cockpit.flush();

    expect(idsOnDisk()).toEqual(expect.arrayContaining([fromCockpit, fromHeadless]));
  });

  it('adopts an id it has never seen and keeps its own version of one it holds', () => {
    const store = RunStore.open(dataDir);
    const mine = newRun(store, 'mine');
    store.flush();

    // Another process rewrote the index: a staler copy of a run we hold, plus one we have
    // never heard of.
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([
        { ...LEGACY_RUN, id: mine, title: 'a staler copy from the other process' },
        { ...LEGACY_RUN, id: 'foreign-1', title: 'only the other process knows this one' },
      ]),
      'utf8',
    );
    store.flush();

    expect(recordOnDisk(mine)?.title).toBe('mine');
    expect(recordOnDisk('foreign-1')?.title).toBe('only the other process knows this one');
  });

  it('does not lose our runs to an index it cannot parse', () => {
    const store = RunStore.open(dataDir);
    const mine = newRun(store, 'mine');
    writeFileSync(join(dataDir, 'runs.json'), '{ this is not json', 'utf8');
    store.flush();

    expect(idsOnDisk()).toContain(mine);
  });

  it('keeps an adopted run across later saves, not only the save that adopted it', () => {
    // `saveNow` skips re-reading an index it recognizes as its own last write, so what it
    // remembered has to include the records it adopted — otherwise the second save drops the
    // foreign run again and the bug comes back one tick later.
    const store = RunStore.open(dataDir);
    const mine = newRun(store, 'mine');
    store.flush();

    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([{ ...LEGACY_RUN, id: 'foreign-1' }]),
      'utf8',
    );
    store.flush();
    expect(idsOnDisk()).toEqual(expect.arrayContaining([mine, 'foreign-1']));

    store.updateRun(mine, { status: 'running' });
    store.flush();
    expect(idsOnDisk()).toEqual(expect.arrayContaining([mine, 'foreign-1']));
  });

  it('picks up a write that lands after our own save', () => {
    // The other half of that cache: a signature that no longer matches must force the re-read.
    const store = RunStore.open(dataDir);
    const mine = newRun(store, 'mine');
    store.flush();

    const onDisk = JSON.parse(readFileSync(join(dataDir, 'runs.json'), 'utf8')) as RunRecord[];
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([...onDisk, { ...LEGACY_RUN, id: 'arrived-later' }]),
      'utf8',
    );

    store.updateRun(mine, { status: 'running' });
    store.flush();
    expect(idsOnDisk()).toEqual(expect.arrayContaining([mine, 'arrived-later']));
  });

  it('one unreadable row on disk costs only itself', () => {
    // Records are validated one at a time here, unlike `open()`'s whole-array parse, so a single
    // hand-mangled row does not take the other process's good records down with it.
    const store = RunStore.open(dataDir);
    const mine = newRun(store, 'mine');
    writeFileSync(
      join(dataDir, 'runs.json'),
      JSON.stringify([{ id: 'garbage', title: 42 }, { ...LEGACY_RUN, id: 'foreign-1' }]),
      'utf8',
    );
    store.flush();

    expect(idsOnDisk()).toEqual(expect.arrayContaining([mine, 'foreign-1']));
    expect(idsOnDisk()).not.toContain('garbage');
  });

  it('a deleted run stays deleted — the merge never resurrects it', () => {
    // The one way this merge could be worse than the bug it fixes: the index we re-read is
    // the one WE wrote a moment ago, so a deletion would come straight back as a record
    // whose event file `deleteRun` has already removed.
    const store = RunStore.open(dataDir);
    const kept = newRun(store, 'kept');
    const doomed = newRun(store, 'doomed');
    store.flush();

    expect(store.deleteRun(doomed)).toBe(true);
    store.flush();
    expect(idsOnDisk()).toEqual([kept]);

    // And it stays gone on every later save, not just the one that removed it.
    store.updateRun(kept, { status: 'running' });
    store.flush();
    expect(idsOnDisk()).toEqual([kept]);
  });

  it('emits one deletion event when retention prunes a run', () => {
    const store = RunStore.open(dataDir);
    const deleted: string[] = [];
    store.on('deleted', (id: string) => deleted.push(id));
    const oldest = newRun(store, 'oldest');
    store.getRun(oldest)!.createdAt = '2000-01-01T00:00:00.000Z';
    // Live runs are pinned against retention; only a settled run can be pruned.
    store.getRun(oldest)!.status = 'done';

    for (let index = 0; index < 301; index++) store.updateRun(newRun(store, `retained-${index}`), { status: 'done' });

    expect(store.getRun(oldest)).toBeUndefined();
    expect(deleted.filter((id) => id === oldest)).toEqual([oldest]);
  });
});

const SAVE_DEBOUNCE_WINDOW_MS = 1_000;

describe('RunStore — seq rehydration from the persisted high-water mark', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-lastseq-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A run whose creation save already landed, so a later explicit save is the only thing left. */
  function savedRun(store: RunStore): RunRecord {
    const run = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] });
    vi.advanceTimersByTime(SAVE_DEBOUNCE_WINDOW_MS);
    return run;
  }

  it('numbers above an ephemeral frame a client already saw, which the transcript never recorded', () => {
    vi.useFakeTimers();
    const store = RunStore.open(dataDir);
    const run = savedRun(store);
    store.appendEvent(run.id, { type: 'note', message: 'one' });
    const delta = store.emitEphemeral(run.id, { type: 'item.delta', delta: 'x' });
    store.flush();

    const reopened = RunStore.open(dataDir, { keepLive: true });
    expect(reopened.appendEvent(run.id, { type: 'note', message: 'after restart' }).seq).toBe(delta.seq + 1);
  });

  it('does not schedule an index save for a stream that dirties nothing else', () => {
    vi.useFakeTimers();
    const store = RunStore.open(dataDir);
    const run = savedRun(store);
    const saveNow = vi.spyOn(store as unknown as { saveNow: (...args: unknown[]) => void }, 'saveNow');

    for (let index = 0; index < 60; index += 1) {
      store.appendEvent(run.id, { type: 'note', message: `n${index}` });
      store.emitEphemeral(run.id, { type: 'item.delta', delta: 'x' });
    }
    vi.advanceTimersByTime(SAVE_DEBOUNCE_WINDOW_MS * 6);

    expect(saveNow).not.toHaveBeenCalled();
    store.flush();
    expect(saveNow).toHaveBeenCalledTimes(1);
  });

  it('resumes from the record and the transcript tail without re-reading the whole transcript', () => {
    vi.useFakeTimers();
    const store = RunStore.open(dataDir);
    const run = savedRun(store);
    for (let index = 0; index < 50; index += 1) store.appendEvent(run.id, { type: 'note', message: `n${index}` });
    store.flush();

    const reopened = RunStore.open(dataDir, { keepLive: true });
    const readEvents = vi.spyOn(reopened, 'readEvents');
    expect(reopened.appendEvent(run.id, { type: 'note', message: 'after restart' }).seq).toBe(51);
    expect(readEvents).not.toHaveBeenCalled();
  });

  it('trusts the transcript tail over a record saved before the last appends', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] });
    store.appendEvent(run.id, { type: 'note', message: 'one' });
    store.flush();
    const events = join(dataDir, 'runs', `${run.id}.ndjson`);
    for (let seq = 2; seq <= 5; seq += 1) {
      appendFileSync(events, `${JSON.stringify({ seq, ts: 'x', type: 'note', message: String(seq) })}\n`);
    }
    appendFileSync(events, '{"seq":6,"ty');

    const reopened = RunStore.open(dataDir, { keepLive: true });
    expect(reopened.getRun(run.id)?.lastSeq).toBe(1);
    expect(reopened.appendEvent(run.id, { type: 'note', message: 'after crash' }).seq).toBe(6);
  });

  it('falls back to the full transcript maximum for a record written before lastSeq existed', () => {
    const lines = [9, 4].map((seq) => JSON.stringify({ seq, ts: 'x', type: 'note', message: String(seq) }));
    writeFileSync(join(dataDir, 'runs.json'), JSON.stringify([LEGACY_RUN]));
    mkdirSync(join(dataDir, 'runs'), { recursive: true });
    writeFileSync(join(dataDir, 'runs', `${LEGACY_RUN.id}.ndjson`), `${lines.join('\n')}\n`);

    const store = RunStore.open(dataDir);
    expect(store.appendEvent(LEGACY_RUN.id, { type: 'note', message: 'next' }).seq).toBe(10);
  });
});

describe('RunStore — runs.json encoding', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-encoding-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('writes compact by default, both on the debounce and on a plain flush', () => {
    vi.useFakeTimers();
    try {
      const store = RunStore.open(dataDir);
      store.createRun({ title: 't', workflow: 'w', task: 't', steps: [{ id: 's1', name: 'Agent', kind: 'agent' }] });
      vi.advanceTimersByTime(SAVE_DEBOUNCE_WINDOW_MS);

      const indexPath = join(dataDir, 'runs.json');
      expect(readFileSync(indexPath, 'utf8')).not.toContain('\n');

      store.flush();
      const plainFlush = readFileSync(indexPath, 'utf8');
      expect(plainFlush).not.toContain('\n');
      expect(JSON.parse(plainFlush)).toEqual(JSON.parse(JSON.stringify(store.listRuns())));
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes indented only when the shutdown flush asks for it', () => {
    const store = RunStore.open(dataDir);
    store.createRun({ title: 't', workflow: 'w', task: 't', steps: [{ id: 's1', name: 'Agent', kind: 'agent' }] });
    store.flush({ pretty: true });

    const indexPath = join(dataDir, 'runs.json');
    const flushed = readFileSync(indexPath, 'utf8');
    expect(flushed).toContain('\n  ');
    expect(JSON.parse(flushed)).toEqual(JSON.parse(JSON.stringify(store.listRuns())));
  });
});

describe('RunStore — janitor cost once its answer is settled (#540)', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-janitor-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const issue = (n: number) => `https://github.com/o/r/issues/${n}`;

  function settledRun(task = 'task') {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task, steps: [] });
    store.updateRun(run.id, { pullRequestUrl: 'https://github.com/o/r/pull/1' });
    for (let n = 1; n <= 8; n += 1) store.appendEvent(run.id, { type: 'note', message: `see ${issue(n)}` });
    return { store, run };
  }

  it('skips the haystack once the PR is adopted and the issue working set is capped', () => {
    const { store, run } = settledRun();
    const before = structuredClone(store.getRun(run.id));
    const track = vi.spyOn(store as unknown as { trackReferencedIssues: () => boolean }, 'trackReferencedIssues');

    store.appendEvent(run.id, { type: 'text', text: `now ${issue(9)}` });

    expect(track).not.toHaveBeenCalled();
    expect({ ...store.getRun(run.id), lastSeq: before?.lastSeq }).toEqual(before);
  });

  it('keeps scanning at both caps while no PR was created (#2773)', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    for (let n = 1; n <= 8; n += 1) {
      store.appendEvent(run.id, {
        type: 'note',
        message: `see https://github.com/o/r/pull/${n} and ${issue(n)}`,
      });
    }
    expect(store.getRun(run.id)?.pullRequestUrl).toBeUndefined();
    expect(store.getRun(run.id)?.referencedPrCandidates).toHaveLength(8);
    const trackPrs = vi.spyOn(store as unknown as { trackReferencedPrs: () => boolean }, 'trackReferencedPrs');
    const trackIssues = vi.spyOn(store as unknown as { trackReferencedIssues: () => boolean }, 'trackReferencedIssues');

    store.appendEvent(run.id, { type: 'text', text: `new ${issue(9)} and https://github.com/o/r/pull/9` });

    expect(trackPrs).toHaveBeenCalled();
    expect(trackIssues).toHaveBeenCalled();
    expect(store.getRun(run.id)?.referencedPrCandidates).toHaveLength(8);
  });

  it('keeps seeding issueNumber while a resolved issue has none, even at the cap', () => {
    const { store, run } = settledRun('fix #3');
    expect(store.getRun(run.id)?.referencedIssueUrl).toBe(issue(3));
    store.updateRun(run.id, { issueNumber: undefined });

    store.appendEvent(run.id, { type: 'text', text: `working on ${issue(3)}` });

    expect(store.getRun(run.id)?.issueNumber).toBe(3);
  });

  it('keeps a repo handle that lands after settling in force for later events', () => {
    const { store, run } = settledRun('fix #3');
    store.appendEvent(run.id, { type: 'text', text: `working on ${issue(3)}` });
    expect(store.getRun(run.id)).toMatchObject({ referencedIssueUrl: issue(3), issueNumber: 3 });

    store.setRepoHandle({ owner: 'open-mercato', name: 'cezar' });
    store.appendEvent(run.id, { type: 'text', text: `still on ${issue(3)}` });

    expect(store.getRun(run.id)?.referencedIssueUrl).toBeUndefined();
    expect(store.getRun(run.id)?.issueNumber).toBeUndefined();
  });

  it('bounds how much of a tool input it searches for references', () => {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] });
    store.appendEvent(run.id, {
      type: 'item.completed',
      item: { kind: 'tool', id: 'w1', status: 'completed', input: { content: `${'x'.repeat(10_000)} ${issue(7)}` } },
    });
    store.appendEvent(run.id, {
      type: 'item.completed',
      item: { kind: 'tool', id: 'w2', status: 'completed', input: { command: `gh issue view ${issue(8)}` } },
    });

    expect(store.getRun(run.id)?.referencedIssueCandidates).toEqual([issue(8)]);
  });
});

describe('RunStore — pruning spares live runs (telemetry 73c6e796)', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-prune-'));
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('keeps an old running parent and its dispatch root when new runs push it past the cap', () => {
    const store = RunStore.open(dataDir);
    let clock = Date.parse('2026-01-01T00:00:00.000Z');
    const create = (title: string) => {
      vi.setSystemTime((clock += 1_000));
      return store.createRun({ title, workflow: 'quick-task', task: title, steps: [] });
    };
    const root = create('root');
    const parent = create('parent');
    const stale = create('stale done run');
    store.updateRun(root.id, { status: 'review', dispatch: { rootRunId: root.id } });
    store.updateRun(parent.id, { status: 'running', dispatch: { rootRunId: root.id, parentRunId: root.id } });
    store.updateRun(stale.id, { status: 'done' });
    for (let i = 0; i < 300; i++) store.updateRun(create(`filler ${i}`).id, { status: 'done' });

    expect(store.getRun(parent.id)).toBeDefined();
    expect(store.getRun(root.id)).toBeDefined();
    expect(store.getRun(stale.id)).toBeUndefined();
    // The dispatch path's next write after creating a child: it threw `unknown run` before.
    expect(() => store.appendEvent(parent.id, { type: 'note', message: 'dispatched' })).not.toThrow();
  });

  it('CEZ_RUNS_KEEP lowers how many settled runs the index keeps', () => {
    process.env.CEZ_RUNS_KEEP = '5';
    try {
      const store = RunStore.open(dataDir);
      let clock = Date.parse('2026-01-01T00:00:00.000Z');
      for (let i = 0; i < 20; i++) {
        vi.setSystemTime((clock += 1_000));
        store.updateRun(store.createRun({ title: `r${i}`, workflow: 'quick-task', task: 't', steps: [] }).id, {
          status: 'done',
        });
      }
      expect(store.listRuns().length).toBe(5);
    } finally {
      delete process.env.CEZ_RUNS_KEEP;
    }
  });

  it('keeps regular and automation tasks in separate pools', () => {
    process.env.CEZ_RUNS_KEEP = '3';
    process.env.CEZ_AUTOMATION_RUNS_KEEP = '2';
    try {
      const store = RunStore.open(dataDir);
      let clock = Date.parse('2026-01-01T00:00:00.000Z');
      const make = (title: string, automation: boolean) => {
        vi.setSystemTime((clock += 1_000));
        const run = store.createRun({ title, workflow: 'quick-task', task: 't', steps: [] });
        // The automation launcher writes provenance right after `createRun`, before the run settles.
        if (automation) {
          store.updateRun(run.id, {
            automationTrigger: { automationId: 'a1', automationRevision: 1, receiptId: `r-${title}`, trigger: 'schedule', occurrenceAt: '2026-01-01T00:00:00.000Z' },
          });
        }
        store.updateRun(run.id, { status: 'done' });
        return run.id;
      };
      const manual = [make('m0', false), make('m1', false), make('m2', false)];
      const autos = Array.from({ length: 20 }, (_, i) => make(`a${i}`, true));
      for (const id of manual) expect(store.getRun(id)).toBeDefined();
      expect(autos.filter((id) => store.getRun(id)).length).toBe(2);
      // A child an automation's task dispatched belongs to the automation pool too.
      vi.setSystemTime((clock += 1_000));
      const child = store.createRun({ title: 'child', workflow: 'quick-task', task: 't', steps: [] });
      store.updateRun(child.id, { dispatch: { rootRunId: autos[19]! } });
      store.updateRun(child.id, { status: 'done' });
      for (const id of manual) expect(store.getRun(id)).toBeDefined();
      const newRegular = make('m3', false);
      expect(store.getRun(newRegular)).toBeDefined();
      expect(store.getRun(manual[0]!)).toBeUndefined();
    } finally {
      delete process.env.CEZ_RUNS_KEEP;
      delete process.env.CEZ_AUTOMATION_RUNS_KEEP;
    }
  });

  it('workspace retention settings win over the env', () => {
    process.env.CEZ_RUNS_KEEP = '50';
    setConfiguredRunRetention({ regular: 4 });
    try {
      const store = RunStore.open(dataDir);
      let clock = Date.parse('2026-01-01T00:00:00.000Z');
      for (let i = 0; i < 10; i++) {
        vi.setSystemTime((clock += 1_000));
        store.updateRun(store.createRun({ title: `r${i}`, workflow: 'quick-task', task: 't', steps: [] }).id, { status: 'done' });
      }
      expect(store.listRuns().length).toBe(4);
    } finally {
      delete process.env.CEZ_RUNS_KEEP;
      setConfiguredRunRetention({});
    }
  });

  it('never prunes a pinned run past CEZ_RUNS_KEEP', () => {
    process.env.CEZ_RUNS_KEEP = '5';
    try {
      const store = RunStore.open(dataDir);
      let clock = Date.parse('2026-01-01T00:00:00.000Z');
      vi.setSystemTime((clock += 1_000));
      const keep = store.createRun({ title: 'pinned', workflow: 'quick-task', task: 't', steps: [] });
      store.updateRun(keep.id, { status: 'done' });
      store.setPinned(keep.id, true);
      for (let i = 0; i < 20; i++) {
        vi.setSystemTime((clock += 1_000));
        store.updateRun(store.createRun({ title: `r${i}`, workflow: 'quick-task', task: 't', steps: [] }).id, {
          status: 'done',
        });
      }
      expect(store.getRun(keep.id)?.pinned).toBe(true);
    } finally {
      delete process.env.CEZ_RUNS_KEEP;
    }
  });
});

describe('RunStore — index lock failures', () => {
  let dataDir: string;
  beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'cez-store-lock-')); });
  afterEach(() => { vi.restoreAllMocks(); rmSync(dataDir, { recursive: true, force: true }); });

  it('fails closed on a malformed live ticket, retaining ordinary writes and rolling back strict creation', () => {
    const store = RunStore.open(dataDir);
    const ordinary = store.createRun({ title: 'ordinary', workflow: 'test', task: 'test', steps: [] });
    const directory = join(dataDir, 'runs', '.index-writers');
    mkdirSync(directory);
    const malformed = join(directory, `${process.pid}-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.ticket`);
    writeFileSync(malformed, 'invalid');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => store.flush()).not.toThrow();
    expect(error).toHaveBeenCalled();
    expect(store.getRun(ordinary.id)).toBe(ordinary);
    const strict = store.createRun({ title: 'strict', workflow: 'test', task: 'test', steps: [] });
    expect(() => store.flushCreatedRun(strict)).toThrow('Could not persist');
    expect(store.getRun(strict.id)).toBeUndefined();
    rmSync(malformed);
    store.flush({ throwOnError: true });
    expect(RunStore.open(dataDir, { keepLive: true }).listRuns().map(run => run.id)).toEqual([ordinary.id]);
    // Failure left no deletion tombstone: a caller may retry the reserved ID.
    const retry = store.createRun({ id: strict.id, title: 'retry', workflow: 'test', task: 'test', steps: [] });
    expect(() => store.flushCreatedRun(retry)).not.toThrow();
    expect(RunStore.open(dataDir, { keepLive: true }).getRun(strict.id)?.title).toBe('retry');
  });

  it('handles an unwritable lock location as an ordinary save failure and a strict creation failure', () => {
    const store = RunStore.open(dataDir);
    // A real filesystem error, independent of chmod/root privileges in the test runner.
    writeFileSync(join(dataDir, 'runs', '.index-writers'), 'not a directory');
    const run = store.createRun({ title: 'strict', workflow: 'test', task: 'test', steps: [] });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => store.flush()).not.toThrow();
    expect(store.getRun(run.id)).toBe(run);
    expect(() => store.flushCreatedRun(run)).toThrow('Could not persist');
    expect(store.getRun(run.id)).toBeUndefined();
  });

  // A crashed writer's ticket whose PID is now live again must not block every later save.
  const boot = () => {
    try { return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch {
      return `~${Math.round(Date.now() / 1000 - uptime())}`;
    }
  };
  const ticketFor = (pid: number, thread: number, fields: Record<string, unknown> = {}) => {
    const directory = join(dataDir, 'runs', '.index-writers');
    mkdirSync(directory, { recursive: true });
    const path = join(directory, `${pid}-${thread}-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.ticket`);
    writeFileSync(path, JSON.stringify({ n: 1, host: hostname(), ...(ns ? { ns } : {}), boot: boot(), ...fields }));
    return path;
  };
  const ns = (() => { try { return readlinkSync('/proc/self/ns/pid'); } catch { return undefined; } })();
  const otherBootFormat = () => (boot().startsWith('~') ? '00000000-0000-0000-0000-000000000000' : '~1');
  const liveProcess = () => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });

  it('reaps a ticket left by an earlier process that had this same PID', () => {
    const store = RunStore.open(dataDir);
    const leftover = ticketFor(process.pid, threadId);
    const run = store.createRun({ title: 'after restart', workflow: 'test', task: 'test', steps: [] });
    expect(() => store.flushCreatedRun(run)).not.toThrow();
    expect(existsSync(leftover)).toBe(false);
    expect(RunStore.open(dataDir, { keepLive: true }).getRun(run.id)?.title).toBe('after restart');
  });

  it.skipIf(!existsSync('/proc/self/stat'))('reaps a ticket whose PID now names a different live process', () => {
    const other = liveProcess();
    try {
      const store = RunStore.open(dataDir);
      // The start time the dead writer recorded cannot match the process now holding its PID.
      const leftover = ticketFor(other.pid!, 0, { start: '1' });
      const run = store.createRun({ title: 'reused pid', workflow: 'test', task: 'test', steps: [] });
      expect(() => store.flushCreatedRun(run)).not.toThrow();
      expect(existsSync(leftover)).toBe(false);
    } finally { other.kill('SIGKILL'); }
  });

  it('reaps a ticket from an earlier boot whose PID is live again, on any platform', () => {
    const other = liveProcess();
    try {
      const store = RunStore.open(dataDir);
      const leftover = ticketFor(other.pid!, 0, { boot: boot().startsWith('~') ? '~1' : '00000000-0000-0000-0000-000000000000' });
      const run = store.createRun({ title: 'after reboot', workflow: 'test', task: 'test', steps: [] });
      expect(() => store.flushCreatedRun(run)).not.toThrow();
      expect(existsSync(leftover)).toBe(false);
    } finally { other.kill('SIGKILL'); }
  });

  // PIDs mean nothing in another process view: another container's PID 1 is not this cezar's.
  it.each<[string, () => string]>([
    ['another host', () => ticketFor(process.pid, threadId, { host: `not-${hostname()}` })],
    ...(ns ? [['another PID namespace on this hostname', () => ticketFor(process.pid, threadId, { ns: 'pid:[1]' })] as [string, () => string]] : []),
    ['a peer with the other boot-id format', () => ticketFor(process.pid, threadId, { boot: otherBootFormat() })],
    ['another live thread of this process', () => ticketFor(process.pid, threadId + 1)],
  ])('never reaps a ticket from %s', (_, make) => {
    const store = RunStore.open(dataDir);
    const live = make();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = store.createRun({ title: 'blocked', workflow: 'test', task: 'test', steps: [] });
    expect(() => store.flushCreatedRun(run)).toThrow('Could not persist');
    expect(existsSync(live)).toBe(true);
    store.flush();
    expect(String(vi.mocked(console.error).mock.calls.at(-1)?.[0])).toContain('.index-writers');
  });

  it('reaps a ticket power loss left empty long ago, and still fails closed on a fresh one', () => {
    const store = RunStore.open(dataDir);
    const empty = ticketFor(process.pid, threadId + 1);
    writeFileSync(empty, '');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = store.createRun({ title: 'after power loss', workflow: 'test', task: 'test', steps: [] });
    expect(() => store.flushCreatedRun(run)).toThrow('Could not persist');
    const old = (Date.now() - 6 * 60_000) / 1000;
    utimesSync(empty, old, old);
    const retry = store.createRun({ id: run.id, title: 'after power loss', workflow: 'test', task: 'test', steps: [] });
    expect(() => store.flushCreatedRun(retry)).not.toThrow();
    expect(existsSync(empty)).toBe(false);
  });

  it('reaps an abandoned ticket from another process view, e.g. before a container restart', () => {
    const store = RunStore.open(dataDir);
    const leftover = ticketFor(process.pid, threadId, { host: `not-${hostname()}`, ...(ns ? { ns: 'pid:[1]' } : {}) });
    const old = (Date.now() - 6 * 60_000) / 1000;
    utimesSync(leftover, old, old);
    const run = store.createRun({ title: 'after container restart', workflow: 'test', task: 'test', steps: [] });
    expect(() => store.flushCreatedRun(run)).not.toThrow();
    expect(existsSync(leftover)).toBe(false);
  });
});

describe('step tool-policy persistence', () => {
  it('round-trips effective grants while keeping older steps without a policy readable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-step-policy-'));
    try {
      const store = RunStore.open(dir);
      const record = store.createRun({ title: 'restricted', workflow: 'nested', task: 'read', steps: [{ id: 'nested::read', name: 'Read', kind: 'agent' }] });
      const policy = { allowedTools: ['Read', 'Bash'], bashAllowlist: ['gh pr diff'], enforceReadOnly: true };
      store.updateStep(record.id, 'nested::read', { toolPolicy: policy });
      store.flush();
      const reopened = RunStore.open(dir);
      expect(reopened.getRun(record.id)?.steps[0]?.toolPolicy).toEqual(policy);
      reopened.flush();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('keeps a run whose stored policy carries a key from a newer cezar, dropping only that key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-step-policy-'));
    try {
      const step = { id: 'read', name: 'Read', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, toolPolicy: { allowedTools: ['Read'], futureKey: true } };
      writeFileSync(join(dir, 'runs.json'), JSON.stringify([{ ...LEGACY_RUN, steps: [step] }]), 'utf8');
      const store = RunStore.open(dir);
      expect(store.getRun(LEGACY_RUN.id)?.steps[0]?.toolPolicy).toEqual({ allowedTools: ['Read'] });
      store.flush();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('declared PR past the candidate cap (#2773)', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-pr-cap-'));
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  const pr = (n: number, repo = 'o/r') => `https://github.com/${repo}/pull/${n}`;

  function surveyedRun() {
    const store = RunStore.open(dataDir);
    const run = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    for (let n = 1; n <= 8; n += 1) store.appendEvent(run.id, { type: 'text', text: `see ${pr(n)}` });
    return { store, run };
  }

  const marker = (store: RunStore, id: string) => store.getRun(id)?.prRefs?.find((r) => r.origin === 'marker');

  it('resolves a URL printed before the declaration', () => {
    const { store, run } = surveyedRun();
    store.appendEvent(run.id, { type: 'tool-result', result: pr(99) });
    store.appendEvent(run.id, { type: 'text', text: `see ${pr(100)}` });

    store.applyMarkerRefs(run.id, { pr: 99 });

    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(pr(99));
    expect(marker(store, run.id)?.url).toBe(pr(99));
    expect(store.getRun(run.id)?.pullRequestUrl).toBeUndefined();
  });

  it('resolves a URL printed after the declaration', () => {
    const { store, run } = surveyedRun();
    store.applyMarkerRefs(run.id, { pr: 99 });

    store.appendEvent(run.id, { type: 'text', text: `see ${pr(99)}` });

    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBe(pr(99));
    expect(marker(store, run.id)?.url).toBe(pr(99));
  });

  it('keeps the survey guard without a declaration', () => {
    const { store, run } = surveyedRun();
    store.appendEvent(run.id, { type: 'text', text: `see ${pr(99)}` });

    expect(store.getRun(run.id)?.referencedPrCandidates).toHaveLength(8);
    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBeUndefined();
  });

  it('drops a marker URL once the repo handle proves it foreign', () => {
    const { store, run } = surveyedRun();
    store.appendEvent(run.id, { type: 'text', text: `see ${pr(99, 'x/other')}` });
    store.applyMarkerRefs(run.id, { pr: 99 });

    store.setRepoHandle({ owner: 'o', name: 'r' });

    expect(store.getRun(run.id)?.referencedPullRequestUrl).toBeUndefined();
    expect(marker(store, run.id)?.url).toBeUndefined();
  });
});

describe('RunStore — dirtyIds fast-path saves', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'cez-store-dirty-'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const indexPath = () => join(dataDir, 'runs.json');
  const readDiskRuns = (): RunRecord[] => JSON.parse(readFileSync(indexPath(), 'utf8')) as RunRecord[];
  const diskRun = (id: string): RunRecord | undefined => readDiskRuns().find((r) => r.id === id);
  const dirtyIdsOf = (store: RunStore): Set<string> => (store as unknown as { dirtyIds: Set<string> }).dirtyIds;

  it('skips JSON.stringify for unchanged runs on debounced and explicit fast-path saves while keeping byte-for-byte output parity', () => {
    vi.useFakeTimers();
    const store = RunStore.open(dataDir);
    const runs: RunRecord[] = [];
    for (let i = 0; i < 40; i += 1) {
      runs.push(store.createRun({
        title: `task-${i}`,
        workflow: 'quick-task',
        task: `do work ${i}`,
        steps: [{ id: 's1', name: 'Agent', kind: 'agent' }],
      }));
    }
    store.flush();
    expect(dirtyIdsOf(store).size).toBe(0);

    const target = runs[17]!;
    const untouchedIds = new Set(runs.filter((r) => r.id !== target.id).map((r) => r.id));

    store.updateStep(target.id, 's1', { status: 'running', iterations: 1, tokensUsed: 250, costUsd: 0.05 });
    store.setLiveUsage(target.id, { contextTokens: 1200 });
    expect([...dirtyIdsOf(store)]).toEqual([target.id]);

    const origStringify = JSON.stringify;
    const serializedRunIds: string[] = [];
    vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, replacer?: unknown, space?: unknown) => {
      if (value && typeof value === 'object' && !Array.isArray(value) && 'id' in value && 'workflow' in value) {
        serializedRunIds.push(String((value as { id: unknown }).id));
      }
      return origStringify(value, replacer as never, space as never);
    }) as typeof JSON.stringify);

    // Debounced fast-path save: only the dirty run should be serialized.
    vi.advanceTimersByTime(SAVE_DEBOUNCE_WINDOW_MS);

    expect(serializedRunIds).toContain(target.id);
    expect(serializedRunIds.some((id) => untouchedIds.has(id))).toBe(false);
    expect(dirtyIdsOf(store).size).toBe(0);

    // Exact byte-for-byte parity with a full sorted serialization.
    const expectedOrder = [...store.listRuns()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    expect(readFileSync(indexPath(), 'utf8')).toBe(origStringify(expectedOrder));

    // Subsequent no-op flush with 0 dirty runs serializes zero RunRecords.
    serializedRunIds.length = 0;
    store.flush();
    expect(serializedRunIds).toEqual([]);
    expect(readFileSync(indexPath(), 'utf8')).toBe(origStringify(expectedOrder));

    // `pretty: true` still writes indented JSON and leaves dirtyIds clean.
    store.updateRun(target.id, { title: 'pretty-updated' });
    store.flush({ pretty: true });
    expect(dirtyIdsOf(store).size).toBe(0);
    const prettyRaw = readFileSync(indexPath(), 'utf8');
    expect(prettyRaw).toContain('\n  ');
    expect(diskRun(target.id)?.title).toBe('pretty-updated');
  });

  it('marks dirty and persists every mutating RunStore operation on the fast path', () => {
    const store = RunStore.open(dataDir);
    const seed = store.createRun({
      title: 'seed',
      workflow: 'quick-task',
      task: 'seed task',
      steps: [{ id: 's1', name: 'Agent', kind: 'agent' }],
    });
    store.flush(); // Establishes lastWrite so every subsequent flush uses mergeWithOwnWrite.

    // createRun
    const created = store.createRun({
      title: 'created',
      workflow: 'quick-task',
      task: 'work on repo',
      steps: [{ id: 's1', name: 'Agent', kind: 'agent' }],
    });
    expect(dirtyIdsOf(store).has(created.id)).toBe(true);
    store.flush();
    expect(diskRun(created.id)?.title).toBe('created');

    // updateRun (including tags & dispatch)
    store.updateRun(created.id, {
      title: 'updated',
      tags: [{ id: 't1', name: 'backend', color: 'blue' }],
      dispatch: {
        rootRunId: seed.id,
        parentRunId: seed.id,
        kind: 'implement',
      },
    });
    expect(dirtyIdsOf(store).has(created.id)).toBe(true);
    store.flush();
    expect(diskRun(created.id)?.title).toBe('updated');
    expect(diskRun(created.id)?.tags?.[0]?.name).toBe('backend');
    expect(diskRun(created.id)?.dispatch?.parentRunId).toBe(seed.id);

    // replacePendingSteps
    expect(store.replacePendingSteps(created.id, [{ id: 'r1', name: 'Replaced', kind: 'agent' }])).toBe(true);
    store.flush();
    expect(diskRun(created.id)?.steps.map((s) => s.id)).toEqual(['r1']);

    // addStep
    store.addStep(created.id, { id: 'r2', name: 'Follow-up', kind: 'agent' });
    store.flush();
    expect(diskRun(created.id)?.steps.map((s) => s.id)).toEqual(['r1', 'r2']);

    // updateStep
    store.updateStep(created.id, 'r1', { status: 'done', iterations: 2, tokensUsed: 500, costUsd: 0.12, sessionId: 'sess-secret-token' });
    store.flush();
    expect(diskRun(created.id)?.tokensUsed).toBe(500);
    expect(diskRun(created.id)?.costUsd).toBe(0.12);

    // registerManagedRunSecret (populates step.publicSessionId when sessionId contains the secret)
    store.registerManagedRunSecret(created.id, 'secret-token');
    store.flush();
    expect(diskRun(created.id)?.steps[0]?.publicSessionId).toBeTruthy();

    // setLiveUsage & clearLiveUsage
    store.setLiveUsage(created.id, { contextTokens: 4321 });
    store.flush();
    expect(diskRun(created.id)?.liveUsage?.contextTokens).toBe(4321);
    store.clearLiveUsage(created.id);
    store.flush();
    expect(diskRun(created.id)?.liveUsage).toBeUndefined();

    // setPinned (true / false)
    store.setPinned(created.id, true);
    store.flush();
    expect(diskRun(created.id)?.pinned).toBe(true);
    store.setPinned(created.id, false);
    store.flush();
    expect(diskRun(created.id)?.pinned).toBeUndefined();

    // setRead & setUnread
    store.setRead(created.id);
    store.flush();
    expect(diskRun(created.id)?.seenAt).toBeTruthy();
    store.setUnread(created.id);
    store.flush();
    expect(diskRun(created.id)?.seenAt).toBeUndefined();

    // recordTaskAsk, flagTaskAsks, parkTaskAsks, reopenTaskAsks (non-touch path!), closeTaskAsks
    const askAt = new Date().toISOString();
    store.recordTaskAsk(created.id, {
      requestId: 'ask-1',
      askedAt: askAt,
      questions: [{ header: 'Choice', question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    });
    store.flush();
    expect(diskRun(created.id)?.asks).toHaveLength(1);

    store.flagTaskAsks(created.id, (a) => a.requestId === 'ask-1', { why: 'replied-in-chat', detail: 'new reply', since: askAt });
    store.flush();
    expect(diskRun(created.id)?.asks?.[0]?.stale?.why).toBe('replied-in-chat');

    store.parkTaskAsks(created.id, (a) => a.requestId === 'ask-1');
    store.flush();
    expect(diskRun(created.id)?.asks?.[0]?.closed?.reason).toBe('retracted');

    store.reopenTaskAsks(created.id, (a) => a.requestId === 'ask-1');
    expect(dirtyIdsOf(store).has(created.id)).toBe(true);
    store.flush();
    expect(diskRun(created.id)?.asks?.[0]?.closed).toBeUndefined();

    store.closeTaskAsks(created.id, (a) => a.requestId === 'ask-1', { reason: 'answered', at: askAt, answer: 'Yes' });
    store.flush();
    expect(diskRun(created.id)?.asks?.[0]?.closed?.reason).toBe('answered');

    // pushAskNote & takeAskNotes
    store.pushAskNote(created.id, 'remember this');
    store.flush();
    expect(diskRun(created.id)?.askNotes).toEqual(['remember this']);
    expect(store.takeAskNotes(created.id)).toEqual(['remember this']);
    store.flush();
    expect(diskRun(created.id)?.askNotes).toBeUndefined();

    // appendEvent (lastSeq + reported model + janitor referenced PR/issue)
    store.appendEvent(created.id, { type: 'session.started', stepId: 'r1', backend: 'claude', model: 'claude-sonnet-4-6' });
    store.appendEvent(created.id, { type: 'text', text: 'checking https://github.com/other/repo/pull/77 and https://github.com/other/repo/issues/88' });
    const ephemeral = store.emitEphemeral(created.id, { type: 'item.delta', delta: 'chunk' });
    expect(dirtyIdsOf(store).has(created.id)).toBe(true);
    store.flush();
    const afterEvents = diskRun(created.id);
    expect(afterEvents?.lastSeq).toBe(ephemeral.seq);
    expect(afterEvents?.actualModel).toBe('claude-sonnet-4-6');
    expect(afterEvents?.referencedPullRequestUrl).toBe('https://github.com/other/repo/pull/77');
    expect(afterEvents?.referencedIssueUrl).toBe('https://github.com/other/repo/issues/88');

    // setRepoHandle (rescoping foreign referenced URLs)
    store.setRepoHandle({ owner: 'my-org', name: 'my-repo' });
    store.flush();
    expect(diskRun(created.id)?.referencedPullRequestUrl).toBeUndefined();
    expect(diskRun(created.id)?.referencedIssueUrl).toBeUndefined();

    // applyMarkerRefs & recordPrRef
    store.applyMarkerRefs(created.id, { pr: 42, issue: 19 });
    store.flush();
    expect(diskRun(created.id)?.prNumber).toBe(42);
    expect(diskRun(created.id)?.issueNumber).toBe(19);
    store.recordPrRef(created.id, { number: 43, url: 'https://github.com/my-org/my-repo/pull/43', origin: 'created' });
    store.flush();
    expect(diskRun(created.id)?.prNumber).toBe(43);

    // markAllRead & archiveFinished & setArchived
    store.updateRun(created.id, { status: 'done', finishedAt: '2026-08-29T10:00:00.000Z' });
    store.flush();
    expect(store.markAllRead()).toBe(1);
    store.flush();
    expect(diskRun(created.id)?.seenAt).toBeTruthy();

    expect(store.archiveFinished()).toBe(1);
    store.flush();
    expect(diskRun(created.id)?.archived).toBe(true);

    store.setArchived(created.id, false);
    store.flush();
    expect(diskRun(created.id)?.archived).toBe(false);

    // deleteRun removes run from disk and clears dirtyIds
    store.updateRun(created.id, { title: 'about-to-delete' });
    expect(dirtyIdsOf(store).has(created.id)).toBe(true);
    expect(store.deleteRun(created.id)).toBe(true);
    expect(dirtyIdsOf(store).has(created.id)).toBe(false);
    store.flush();
    expect(diskRun(created.id)).toBeUndefined();
    expect(diskRun(seed.id)?.id).toBe(seed.id);
  });

  it('marks reconciled runs dirty at open so their persisted baseline updates on first save', () => {
    const runningRecord = {
      ...LEGACY_RUN,
      id: 'interrupted-1',
      status: 'running',
      activity: 'monitoring',
      steps: [{ id: 's1', name: 'Agent', kind: 'agent', status: 'running', iterations: 1, tokensUsed: 0 }],
    };
    const doneRecord = { ...LEGACY_RUN, id: 'done-1', status: 'done' };
    writeFileSync(indexPath(), JSON.stringify([runningRecord, doneRecord]), 'utf8');

    const store = RunStore.open(dataDir);
    expect(dirtyIdsOf(store).has('interrupted-1')).toBe(true);
    expect(dirtyIdsOf(store).has('done-1')).toBe(false);
    expect(store.getRun('interrupted-1')?.status).toBe('failed');

    store.flush();
    expect(dirtyIdsOf(store).size).toBe(0);
    expect(diskRun('interrupted-1')?.status).toBe('failed');

    // Another process later revives `interrupted-1` on disk. Because `store`'s persisted baseline
    // was updated to the post-reconcile snapshot on flush, a subsequent cross-process merge must
    // preserve the foreign revival rather than re-applying the old reconcile diff.
    const onDisk = readDiskRuns().map((r) => (r.id === 'interrupted-1' ? { ...r, status: 'running', error: undefined } : r));
    writeFileSync(indexPath(), JSON.stringify(onDisk), 'utf8');

    store.updateRun('done-1', { title: 'local-edit' });
    store.flush();
    expect(diskRun('done-1')?.title).toBe('local-edit');
    expect(diskRun('interrupted-1')?.status).toBe('running');
  });

  it('falls back to mergeWithIndexOnDisk on disk stamp mismatch and preserves foreign edits across later fast-path saves', () => {
    const store = RunStore.open(dataDir);
    const r1 = store.createRun({ title: 'r1-v1', workflow: 'quick-task', task: 't1', steps: [] });
    const r2 = store.createRun({ title: 'r2-v1', workflow: 'quick-task', task: 't2', steps: [] });
    store.flush();

    // Another process edits r2 and adds r3 on disk, changing indexStamp.
    const foreignEdited = [
      ...readDiskRuns().map((r) => (r.id === r2.id ? { ...r, title: 'r2-from-other-process' } : r)),
      { ...LEGACY_RUN, id: 'foreign-r3', title: 'r3-from-other-process' },
    ];
    writeFileSync(indexPath(), JSON.stringify(foreignEdited), 'utf8');

    // Local edit to r1 triggers slow-path mergeWithIndexOnDisk.
    store.updateRun(r1.id, { title: 'r1-v2' });
    store.flush();
    expect(diskRun(r1.id)?.title).toBe('r1-v2');
    expect(diskRun(r2.id)?.title).toBe('r2-from-other-process');
    expect(diskRun('foreign-r3')?.title).toBe('r3-from-other-process');

    // Subsequent fast-path save touching only r1 must keep r2's foreign edit and r3 verbatim.
    store.updateRun(r1.id, { title: 'r1-v3' });
    store.flush();
    expect(diskRun(r1.id)?.title).toBe('r1-v3');
    expect(diskRun(r2.id)?.title).toBe('r2-from-other-process');
    expect(diskRun('foreign-r3')?.title).toBe('r3-from-other-process');

    // Subsequent fast-path save touching a different field on r2 merges onto r2's foreign title.
    store.setPinned(r2.id, true);
    store.flush();
    expect(diskRun(r2.id)?.title).toBe('r2-from-other-process');
    expect(diskRun(r2.id)?.pinned).toBe(true);
  });

  it('retains dirtyIds when a save fails and flushes them on retry, while rolling back failed strict creation', () => {
    const store = RunStore.open(dataDir);
    const r1 = store.createRun({ title: 'r1-initial', workflow: 'quick-task', task: 't1', steps: [] });
    const r2 = store.createRun({ title: 'r2-initial', workflow: 'quick-task', task: 't2', steps: [] });
    store.flush();

    store.updateRun(r1.id, { title: 'r1-pending-retry' });
    expect(dirtyIdsOf(store).has(r1.id)).toBe(true);

    // Block index writes with a malformed live ticket so saveNow() fails before rename.
    const lockDir = join(dataDir, 'runs', '.index-writers');
    mkdirSync(lockDir, { recursive: true });
    const blocker = join(lockDir, `${process.pid}-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.ticket`);
    writeFileSync(blocker, 'corrupt-ticket');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    store.flush();
    expect(errorSpy).toHaveBeenCalled();
    expect(dirtyIdsOf(store).has(r1.id)).toBe(true);
    expect(diskRun(r1.id)?.title).toBe('r1-initial');

    // Failed flushCreatedRun rolls back only the unpublished run from runs and dirtyIds.
    const strict = store.createRun({ title: 'strict-fail', workflow: 'quick-task', task: 'strict', steps: [] });
    expect(() => store.flushCreatedRun(strict)).toThrow('Could not persist');
    expect(dirtyIdsOf(store).has(strict.id)).toBe(false);
    expect(dirtyIdsOf(store).has(r1.id)).toBe(true);

    // Clear the lock failure and retry: r1's pending edit persists cleanly.
    rmSync(blocker);
    store.flush();
    expect(dirtyIdsOf(store).size).toBe(0);
    expect(diskRun(r1.id)?.title).toBe('r1-pending-retry');
    expect(diskRun(r2.id)?.title).toBe('r2-initial');
    expect(diskRun(strict.id)).toBeUndefined();
  });
});
