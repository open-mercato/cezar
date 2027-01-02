import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeTempDir } from '../test-fixtures/remove-temp-dir.testkit.ts';
import type { ContentBlock } from '../core/agent-runner.ts';
import { parseAskMarker } from '../core/ask.ts';
import type { UiEvent } from '../core/ui-events.ts';
import { ClaudeCliRunner } from '../core/claude-cli-runner.ts';
import { createWorktree, removeWorktree } from '../git-worktree.ts';
import { agentTmpRoots } from '../runs/agent-tmpdir.ts';
import { RunStore, type RunRecord, type StepState } from '../runs/store.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { parseTaskMarkers } from '../runs/task-markers.ts';
import { bareDirFor } from '../skills-remote.ts';
import {
  appendTurnText,
  endsWithDoneMarker,
  endsWithMonitoringMarker,
  harnessInfrastructureToolFailure,
  reasoningEffortIssue,
  resolveStepReasoningEffort,
  RunManager,
  turnEndMarkerText,
} from './run.ts';
import type { WorkflowDef } from './types.ts';
import { track } from '../telemetry.ts';

// A spy, inert like the real `track` without consent — lets skill provisioning assert its signal.
vi.mock('../telemetry.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), track: vi.fn() }));

type UsageAccountingHarness = {
  beginUsageInvocation(runId: string, state: Record<string, unknown>, stepId: string): void;
  handleRunnerUiEvent(
    runId: string,
    state: Record<string, unknown>,
    sink: { handle(event: UiEvent): void },
    event: UiEvent,
  ): void;
};

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

/**
 * DISPOSE — why every teardown below ends its manager.
 *
 * A `RunManager` owns process-lifetime timers, the queue watchdog
 * (`QUEUE_WATCHDOG_MS`, 60 s) above all. An undisposed one keeps ticking for the
 * remainder of the file, long after its `repoRoot` was `rmSync`'d, and the sweep
 * that then revives a still-`queued` run writes its lifecycle event into a
 * directory that no longer exists — an unhandled rejection that fails the whole
 * file with every test passing. Latent until this file grew past the watchdog's
 * first tick, which is exactly why it is fixed here rather than left for the
 * next test to trip over. `dispose()` clears the timers and touches no session.
 */

const TURN_TEXT =
  "I'll catch the AuthError in the login handler so wrong passwords answer 401.\n\nDetails follow.";

describe('appendTurnText', () => {
  it.each(['initial execution', 'resumed execution'])(
    'preserves a marker boundary before later commentary during %s',
    () => {
      const turnText = appendTurnText(
        'Issue claimed.\n\nCEZ:PR=635\nCEZ:TITLE=linking per-project limits',
        'The verification gate confirms the defect.',
      );

      expect(turnText).toContain('CEZ:TITLE=linking per-project limits\nThe verification');
      expect(turnText).not.toContain('limitsThe');
      expect(parseTaskMarkers(turnText).title).toBe('linking per-project limits');
    },
  );

  it('matches runner result assembly for empty blocks and multiple complete text blocks', () => {
    expect(appendTurnText('', 'first')).toBe('first');
    expect(appendTurnText('first', '')).toBe('first');
    expect(appendTurnText(appendTurnText('', 'first'), 'second')).toBe('first\nsecond');
  });
});

describe('harnessInfrastructureToolFailure', () => {
  it('stops deterministic E2BIG shell failures for small commands', () => {
    expect(
      harnessInfrastructureToolFailure(
        "E2BIG: argument list too long, posix_spawn '/bin/zsh'",
        3,
      ),
    ).toMatch(/stopped to prevent repeated paid retries/);
  });

  it('does not classify an actually oversized command or an ordinary tool failure', () => {
    expect(
      harnessInfrastructureToolFailure(
        "E2BIG: argument list too long, posix_spawn '/bin/zsh'",
        70 * 1024,
      ),
    ).toBeNull();
    expect(harnessInfrastructureToolFailure('exit 1', 3)).toBeNull();
  });
});

describe('turn-end markers tolerate trailing task references (#997)', () => {
  const ask =
    'CEZ:ASK {"questions":[{"header":"Scope","question":"Which scope?","options":[{"label":"Narrow"},{"label":"Wide"}]}]}';

  it.each([
    'finished\nCEZ:DONE\nCEZ:PR=42',
    'finished\nCEZ:DONE\nCEZ:ISSUE=997',
    'finished\nCEZ:DONE\nCEZ:TITLE=closing the issue',
  ])('normalizes DONE before trailing references: %s', (turn) => {
    expect(endsWithDoneMarker(turn)).toBe(true);
  });

  it('normalizes ASK before trailing references so the card parser still sees it', () => {
    const normalized = turnEndMarkerText(`Need a decision.\n${ask}\nCEZ:ISSUE=997`);
    expect(parseAskMarker(normalized)).not.toBeNull();
  });

  it.each([
    'finished\nCEZ:DONE\nthen continued working',
    'Need a decision.\nCEZ:ASK {"questions":[]}\nCEZ:ISSUE=997\nthen continued working',
    'I will emit CEZ:DONE and CEZ:PR=42 in the next turn.',
  ])('does not strip or promote marker-like prose: %s', (turn) => {
    expect(turnEndMarkerText(turn)).toBe(turn);
  });
});

describe('RunManager directional usage accounting', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let internal: UsageAccountingHarness;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-usage-accounting-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 0 } }),
    });
    internal = manager as unknown as UsageAccountingHarness;
  });

  afterEach(() => {
    manager.dispose(); // see DISPOSE at the top of this file
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  function fixture() {
    const run = store.createRun({
      title: 'usage',
      workflow: 'quick-task',
      task: 'usage',
      steps: [{ id: 'work', name: 'Work', kind: 'agent' }],
    });
    store.updateStep(run.id, 'work', { iterations: 1, status: 'running' });
    const state: Record<string, unknown> = { cancelled: false, interrupt: () => undefined, cwd: repoRoot };
    const sink = { handle: (_event: UiEvent) => undefined };
    return { run, state, sink };
  }

  it('deduplicates starts and completions while summing multiple turns in one invocation', () => {
    const { run, state, sink } = fixture();
    internal.beginUsageInvocation(run.id, state, 'work');
    const started: UiEvent = { type: 'turn.started', turnId: 'turn_1' };
    internal.handleRunnerUiEvent(run.id, state, sink, started);
    internal.handleRunnerUiEvent(run.id, state, sink, started);
    const completed: UiEvent = {
      type: 'turn.completed',
      turnId: 'turn_1',
      stopReason: 'end_turn',
      usage: { input: 10, output: 2, total: 12 },
    };
    internal.handleRunnerUiEvent(run.id, state, sink, completed);
    internal.handleRunnerUiEvent(run.id, state, sink, completed);
    internal.handleRunnerUiEvent(run.id, state, sink, { type: 'turn.started', turnId: 'turn_2' });
    internal.handleRunnerUiEvent(run.id, state, sink, {
      type: 'turn.completed',
      turnId: 'turn_2',
      stopReason: 'end_turn',
      usage: { input: 5, output: 1, total: 6 },
    });

    expect(store.getRun(run.id)?.steps[0]).toMatchObject({
      usageInvocationsStarted: 1,
      usageInvocationsObserved: 1,
      usageTurnsStarted: 2,
      usageTurnsRecorded: 2,
      inputTokens: 15,
      outputTokens: 3,
    });
    expect(store.getRun(run.id)).toMatchObject({ inputTokens: 15, outputTokens: 3 });
  });

  it('keeps the run aggregate absent after a pre-turn failure even when a later invocation is metered', () => {
    const { run, state, sink } = fixture();
    internal.beginUsageInvocation(run.id, state, 'work');
    // The first startSession attempt fails before emitting turn.started.
    internal.beginUsageInvocation(run.id, state, 'work');
    internal.handleRunnerUiEvent(run.id, state, sink, { type: 'turn.started', turnId: 'turn_1' });
    internal.handleRunnerUiEvent(run.id, state, sink, {
      type: 'turn.completed',
      turnId: 'turn_1',
      stopReason: 'end_turn',
      usage: { input: 8, output: 2, total: 10 },
    });

    expect(store.getRun(run.id)?.steps[0]).toMatchObject({
      usageInvocationsStarted: 2,
      usageInvocationsObserved: 1,
      usageTurnsStarted: 1,
      usageTurnsRecorded: 1,
      inputTokens: 8,
      outputTokens: 2,
    });
    expect(store.getRun(run.id)?.inputTokens).toBeUndefined();
    expect(store.getRun(run.id)?.outputTokens).toBeUndefined();
  });

  it('writes each completeness checkpoint before launching or forwarding its boundary event', () => {
    const { run, state } = fixture();
    store.flush();

    internal.beginUsageInvocation(run.id, state, 'work');
    expect(RunStore.open(join(repoRoot, '.ai/cezar')).getRun(run.id)?.steps[0]).toMatchObject({
      usageInvocationsStarted: 1,
    });

    const persistedAtSink: StepState[] = [];
    const sink = {
      handle: (_event: UiEvent) => {
        const persisted = RunStore.open(join(repoRoot, '.ai/cezar')).getRun(run.id)?.steps[0];
        if (persisted) persistedAtSink.push(persisted);
      },
    };
    internal.handleRunnerUiEvent(run.id, state, sink, { type: 'turn.started', turnId: 'turn_1' });
    internal.handleRunnerUiEvent(run.id, state, sink, {
      type: 'turn.completed',
      turnId: 'turn_1',
      stopReason: 'end_turn',
      usage: { input: 8, output: 2, total: 10 },
    });

    expect(persistedAtSink[0]).toMatchObject({
      usageInvocationsObserved: 1,
      usageTurnsStarted: 1,
    });
    expect(persistedAtSink[1]).toMatchObject({
      usageTurnsRecorded: 1,
      inputTokens: 8,
      outputTokens: 2,
    });
  });

  it('tracks an unmetered turn without recording it and ignores a completion that never started', () => {
    const { run, state, sink } = fixture();
    internal.beginUsageInvocation(run.id, state, 'work');
    internal.handleRunnerUiEvent(run.id, state, sink, {
      type: 'turn.completed',
      turnId: 'ghost',
      stopReason: 'end_turn',
      usage: { input: 99, output: 9, total: 108 },
    });
    internal.handleRunnerUiEvent(run.id, state, sink, { type: 'turn.started', turnId: 'turn_1' });
    internal.handleRunnerUiEvent(run.id, state, sink, {
      type: 'turn.completed',
      turnId: 'turn_1',
      stopReason: 'end_turn',
    });
    expect(store.getRun(run.id)?.steps[0]).toMatchObject({
      usageInvocationsStarted: 1,
      usageInvocationsObserved: 1,
      usageTurnsStarted: 1,
    });
    expect(store.getRun(run.id)?.steps[0]?.usageTurnsRecorded).toBeUndefined();
    expect(store.getRun(run.id)?.inputTokens).toBeUndefined();
  });
});

it('parallel variants ignore a worktree opt-out and retain isolated mode', () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'cez-variant-isolation-'));
  const store = RunStore.open(join(repoRoot, '.ai/cezar'));
  try {
    const manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 0 } }),
    });
    const records = manager.startVariants(
      {
        name: 'quick-task',
        description: 'x',
        source: 'built-in',
        steps: [{ id: 'work', name: 'Work', prompt: '{{task}}' }],
      },
      { task: 'compare approaches', worktree: false },
      2,
    );

    expect(records.map((record) => record.worktree)).toEqual([undefined, undefined]);
  } finally {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/**
 * Turn-end bookkeeping (#389, task auto-naming spec) against a REAL fixture
 * repo: `recordTurnEnd` is the exact method both agent-event paths fire on
 * `turn-end`, driven directly here because a live agent session is the only
 * other way to reach it. The suite-wide CEZ_AUTONAME=0 (vitest.setup.ts) keeps
 * the namer (an LLM call) out of these fixtures — titles are ONLY ever
 * namer-owned or user-owned now, never derived from turn text.
 */
describe('RunManager.recordTurnEnd', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-turnend-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\ntwo\nthree\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterAll(() => {
    manager.dispose(); // see DISPOSE at the top of this file
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /** A run with a real worktree forked off main, holding an edit + a new file. */
  async function makeWorktreeRun(): Promise<RunRecord> {
    const record = store.createRun({ title: 'fix the login bug', workflow: 'quick-task', task: 'fix the login bug', steps: [] });
    const wt = await createWorktree(repoRoot, record.id, 'main');
    store.updateRun(record.id, { worktreePath: wt.path, branch: wt.branch, baseBranch: wt.baseBranch });
    writeFileSync(join(wt.path, 'a.txt'), 'one\nTWO\nthree\n'); // 1 add, 1 del
    writeFileSync(join(wt.path, 'new.txt'), 'x\ny\n'); // 2 adds, untracked
    return store.getRun(record.id) as RunRecord;
  }

  it('computes a real diffStat and never derives a title from turn text', async () => {
    const record = await makeWorktreeRun();
    await manager.recordTurnEnd(record.id, TURN_TEXT);

    const after = store.getRun(record.id);
    // The agent's words are not a title source (they produced "Reading the
    // handoff…"-class titles) — naming is the namer's job, or the user's.
    expect(after?.titleSummary).toBeUndefined();
    expect(after?.diffStat).toEqual({ adds: 3, dels: 1, files: 2 });

    // Second turn: the diff stat keeps refreshing.
    writeFileSync(join(store.getRun(record.id)!.worktreePath!, 'more.txt'), 'z\n');
    await manager.recordTurnEnd(record.id, 'Now I rewrote everything from scratch with a different approach.');
    const later = store.getRun(record.id);
    expect(later?.titleSummary).toBeUndefined();
    expect(later?.diffStat).toEqual({ adds: 4, dels: 1, files: 3 });
  });

  /**
   * #751: `recordTurnEnd` is the ONE place `RunRecord.diffStat` is written, so it
   * is also the one place `run.branch` has to reach `worktreeShortstat` — without
   * it, a review/QA run that checked another branch out into its worktree stores
   * that branch's whole diff as this task's work.
   */
  it('stores only the uncommitted diff when the agent repointed the worktree HEAD', async () => {
    const record = await makeWorktreeRun();
    const wt = record.worktreePath as string;

    // A branch with real commits on it, checked out into the task's worktree —
    // exactly what a `review/pr-NNN` or QA run does.
    await run('git', ['checkout', '-q', '-b', 'someone-elses-branch'], { cwd: wt });
    writeFileSync(join(wt, 'theirs.txt'), 'a\nb\nc\nd\ne\nf\n'); // 6 lines that are NOT this task's
    await run('git', ['add', '-A'], { cwd: wt });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'their work'], { cwd: wt });
    writeFileSync(join(wt, 'mine.txt'), 'z\n'); // the 1 line this task produced

    await manager.recordTurnEnd(record.id, TURN_TEXT);

    // 1 uncommitted line, flagged — not the 6 committed ones the foreign branch carries
    // (which, with `a.txt`'s edit and `new.txt`, would have read `+10 −1 / 4 files`).
    expect(store.getRun(record.id)?.diffStat).toEqual({
      adds: 1,
      dels: 0,
      files: 1,
      repointed: true,
    });
  });

  it('drops the repointed flag again once HEAD returns to the task branch', async () => {
    const record = await makeWorktreeRun();
    const wt = record.worktreePath as string;
    await run('git', ['checkout', '-q', '-b', 'a-detour'], { cwd: wt });
    await manager.recordTurnEnd(record.id, TURN_TEXT);
    expect(store.getRun(record.id)?.diffStat?.repointed).toBe(true);

    // `updateRun` replaces `diffStat` wholesale, so a stale `repointed: true` can
    // never outlive the repoint that caused it.
    await run('git', ['checkout', '-q', record.branch as string], { cwd: wt });
    await manager.recordTurnEnd(record.id, TURN_TEXT);
    const after = store.getRun(record.id);
    expect(after?.diffStat).toEqual({ adds: 3, dels: 1, files: 2 });
    expect(after?.diffStat).not.toHaveProperty('repointed');
  });

  it('never overwrites a user-edited title (PATCH sets titleSummary too)', async () => {
    const record = await makeWorktreeRun();
    // What PATCH /api/v1/runs/:id does on a rename:
    store.updateRun(record.id, { title: 'My name', titleSummary: 'My name', titleOrigin: 'user' });
    await manager.recordTurnEnd(record.id, TURN_TEXT);
    expect(store.getRun(record.id)?.titleSummary).toBe('My name');
  });

  it('skips diffStat for a worktree-less run, and never throws', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'do the thing', steps: [] });
    await expect(manager.recordTurnEnd(record.id, TURN_TEXT)).resolves.toBeUndefined();
    const after = store.getRun(record.id);
    expect(after?.titleSummary).toBeUndefined();
    expect(after?.diffStat).toBeUndefined();
  });

  it('is a quiet no-op for an unknown run', async () => {
    await expect(manager.recordTurnEnd('nope', TURN_TEXT)).resolves.toBeUndefined();
  });

  it('applies in-band CEZ markers from the turn text (spec 2026-07-18-task-ref-markers)', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'implement comment threads', steps: [] });
    await manager.recordTurnEnd(
      record.id,
      'Progress so far.\nCEZ:PR=500\nCEZ:ISSUE=433\nCEZ:TITLE=implementing comment threads\nMore to come.',
    );
    const after = store.getRun(record.id);
    expect(after?.prNumber).toBe(500);
    expect(after?.issueNumber).toBe(433);
    expect(after?.markerRefs).toEqual({ pr: 500, issue: 433 });
    // The declared title lands number-prefixed, marker-owned.
    expect(after?.titleSummary).toBe('500: implementing comment threads');
    expect(after?.titleOrigin).toBe('marker');
  });

  it('hands each CEZ:NOTIFY line of the turn to RunStore.notifyManager', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    const notified: unknown[] = [];
    store.on('notify', (_run, input) => notified.push(input));
    await manager.recordTurnEnd(record.id, 'Pushed.\nCEZ:NOTIFY {"kind":"conflict-free","pr":12,"head":"abc1234"}\nCEZ:NOTIFY {"kind":"bogus"}\nCEZ:MONITORING');
    expect(notified).toEqual([{ kind: 'conflict-free', pr: 12, head: 'abc1234' }]);
  });

  it('a marker title never overwrites a user rename — but the numbers still land', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.updateRun(record.id, { title: 'My name', titleSummary: 'My name', titleOrigin: 'user' });
    await manager.recordTurnEnd(record.id, 'CEZ:PR=500\nCEZ:TITLE=implementing comment threads');
    const after = store.getRun(record.id);
    expect(after?.titleSummary).toBe('My name');
    expect(after?.titleOrigin).toBe('user');
    expect(after?.prNumber).toBe(500);
  });

  it('the first marker title sticks — a later CEZ:TITLE does not rename the task', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    await manager.recordTurnEnd(record.id, 'CEZ:TITLE=adding comment threads');
    await manager.recordTurnEnd(record.id, 'CEZ:TITLE=fixing the sse watchdog');
    const after = store.getRun(record.id);
    expect(after?.titleSummary).toBe('adding comment threads');
    expect(after?.titleOrigin).toBe('marker');
  });

  it('a CEZ:TITLE after the namer settled the title does not rename the task (#1252)', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    store.updateRun(record.id, { titleSummary: 'fixing the sse watchdog', titleOrigin: 'auto', titleSettled: true });
    await manager.recordTurnEnd(record.id, 'CEZ:TITLE=carrying forward a pr');
    const after = store.getRun(record.id);
    expect(after?.titleSummary).toBe('fixing the sse watchdog');
    expect(after?.titleOrigin).toBe('auto');
  });

  it('a junk CEZ:TITLE never blanks the title', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    await manager.recordTurnEnd(record.id, 'CEZ:PR=500\nCEZ:TITLE=...');
    const after = store.getRun(record.id);
    expect(after?.titleSummary).toBeUndefined();
    expect(after?.titleOrigin).toBeUndefined();
    expect(after?.prNumber).toBe(500); // the number still lands
  });

  it('prose that merely mentions a marker changes nothing', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    await manager.recordTurnEnd(record.id, 'I will emit CEZ:PR=442 once the PR exists.');
    const after = store.getRun(record.id);
    expect(after?.markerRefs).toBeUndefined();
    expect(after?.prNumber).toBeUndefined();
    expect(after?.titleSummary).toBeUndefined();
  });
});

/**
 * `continueRun` runner/model override (#401): the follow-up composer can pick which backend and
 * model reopen the session. The override is persisted as the run's current backend BEFORE the
 * continuation is scheduled (so `runContinuation` reads it off the record); omitted fields
 * preserve the run's current choice. We stub the private continuation so no live session
 * starts — the assertion is only the synchronous record persistence.
 */
describe('RunManager.continueRun override', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-continue-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    // No live agent — we only assert the synchronous persistence continueRun does before it
    // hands off to the (stubbed) continuation.
    (manager as unknown as { runContinuation: () => Promise<void> }).runContinuation = async () => {};
  });

  afterEach(() => {
    manager.dispose(); // see DISPOSE at the top of this file
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /** A finished run with a resumable session on the `claude`/`sonnet` backend. */
  function resumableRun(): string {
    const record = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 't',
      runner: 'claude',
      model: 'sonnet',
      steps: [{ id: 's1', name: 'Work', kind: 'agent' }],
    });
    store.updateRun(record.id, { status: 'done', finishedAt: new Date().toISOString() });
    store.updateStep(record.id, 's1', { sessionId: 'sess-1' });
    return record.id;
  }

  function resumableCodexRun(): string {
    const record = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 't',
      runner: 'codex',
      model: 'gpt-5.1-codex',
      reasoningEffort: 'medium',
      steps: [{ id: 's1', name: 'Work', kind: 'agent' }],
    });
    store.updateRun(record.id, { status: 'done', finishedAt: new Date().toISOString() });
    store.updateStep(record.id, 's1', { sessionId: 'sess-1', backend: 'codex', reasoningEffort: 'high' });
    return record.id;
  }

  it('persists a runner + model override as the run current backend', () => {
    const id = resumableRun();
    expect(manager.continueRun(id, { runner: 'codex', model: 'gpt-5.1-codex' })).toEqual({ ok: true });
    const after = store.getRun(id);
    expect(after?.runner).toBe('codex');
    expect(after?.model).toBe('gpt-5.1-codex');
  });

  it('starts fresh when Continue switches to a backend that does not own the session', () => {
    const id = resumableRun();
    const calls: unknown[][] = [];
    (manager as unknown as { runContinuation: (...args: unknown[]) => Promise<void> }).runContinuation = async (...args) => {
      calls.push(args);
    };

    expect(manager.continueRun(id, { runner: 'codex' })).toEqual({ ok: true });
    expect(calls[0]?.[2]).toBeUndefined();
    expect(calls[0]?.[3]).toBe('codex');
  });

  it('resumes when Continue stays on the backend that owns the session', () => {
    const id = resumableRun();
    store.updateStep(id, 's1', { backend: 'claude' });
    const calls: unknown[][] = [];
    (manager as unknown as { runContinuation: (...args: unknown[]) => Promise<void> }).runContinuation = async (...args) => {
      calls.push(args);
    };

    expect(manager.continueRun(id, { runner: 'claude' })).toEqual({ ok: true });
    expect(calls[0]?.[2]).toBe('sess-1');
    expect(calls[0]?.[3]).toBe('claude');
  });

  it('an omitted override preserves the run current backend/model (backward compat)', () => {
    const id = resumableRun();
    expect(manager.continueRun(id, { text: 'keep going' })).toEqual({ ok: true });
    const after = store.getRun(id);
    expect(after?.runner).toBe('claude');
    expect(after?.model).toBe('sonnet');
  });

  it('inherits the latest Codex step effort, then persists an override or explicit reset', () => {
    const id = resumableCodexRun();
    // A Continue refuses while the previous one is still starting; the real one clears this on launch.
    const internals = manager as unknown as { starting: Set<string>; runContinuation: (runId: string) => Promise<void> };
    internals.runContinuation = async (runId) => {
      internals.starting.delete(runId);
    };
    const settle = () => {
      store.updateRun(id, { status: 'done', finishedAt: new Date().toISOString() });
    };
    expect(manager.continueRun(id)).toEqual({ ok: true });
    expect(store.getRun(id)?.steps.find((step) => step.id === 'continue-1')?.reasoningEffort).toBe('high');
    expect(store.getRun(id)?.reasoningEffort).toBe('medium');
    settle();

    expect(manager.continueRun(id, { reasoningEffort: 'low' })).toEqual({ ok: true });
    expect(store.getRun(id)?.reasoningEffort).toBe('low');
    expect(store.getRun(id)?.steps.find((step) => step.id === 'continue-2')?.reasoningEffort).toBe('low');
    settle();

    expect(manager.continueRun(id, { reasoningEffort: '' })).toEqual({ ok: true });
    expect(store.getRun(id)?.reasoningEffort).toBeUndefined();
    expect(store.getRun(id)?.steps.find((step) => step.id === 'continue-3')?.reasoningEffort).toBeUndefined();
  });

  it('rejects an explicit effort for a continuation on a runner without an effort control', () => {
    const id = resumableRun();
    expect(manager.continueRun(id, { runner: 'opencode', reasoningEffort: 'high' })).toEqual({
      ok: false,
      error: 'reasoning effort is only supported by the Codex and Claude runners',
    });
    expect(store.getRun(id)?.steps).toHaveLength(1);
  });

  it('carries an explicit effort onto a Claude continuation (#808)', () => {
    const id = resumableRun();
    expect(manager.continueRun(id, { reasoningEffort: 'max' })).toEqual({ ok: true });
    expect(store.getRun(id)?.reasoningEffort).toBe('max');
    expect(store.getRun(id)?.steps.find((step) => step.id === 'continue-1')?.reasoningEffort).toBe('max');
  });

  it('clears inherited effort when Continue changes the runner', () => {
    const id = resumableCodexRun();
    expect(manager.continueRun(id, { runner: 'claude' })).toEqual({ ok: true });
    expect(store.getRun(id)?.reasoningEffort).toBeUndefined();
    expect(store.getRun(id)?.steps.find((step) => step.id === 'continue-1')?.reasoningEffort).toBeUndefined();
  });

  it('strips model and effort inputs before a locked run is persisted', () => {
    const savedLock = process.env.CEZ_AGENT_MODELS_LOCKED;
    process.env.CEZ_AGENT_MODELS_LOCKED = '1';
    const lockedManager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 0 } }),
    });
    try {
      const run = lockedManager.startRun(
        { name: 'locked', source: 'built-in', steps: [{ id: 'work', prompt: '{{task}}' }] },
        { task: 'do it', runner: 'codex', model: 'gpt-5.1-codex', reasoningEffort: 'high' },
      );
      expect(run.model).toBeUndefined();
      expect(run.reasoningEffort).toBeUndefined();
    } finally {
      lockedManager.dispose();
      if (savedLock === undefined) delete process.env.CEZ_AGENT_MODELS_LOCKED;
      else process.env.CEZ_AGENT_MODELS_LOCKED = savedLock;
    }
  });

  it("an empty model clears the pin so the runner picks the model (auto)", () => {
    const id = resumableRun();
    manager.continueRun(id, { model: '' });
    expect(store.getRun(id)?.model).toBeUndefined();
    // Runner untouched → the run keeps its backend.
    expect(store.getRun(id)?.runner).toBe('claude');
  });

  it("rejects a model that is recognizably another runner's preset (no corruption persisted)", () => {
    const id = resumableRun();
    // The review's corruption case (#401): a codex preset landing on a claude continuation.
    const result = manager.continueRun(id, { model: 'gpt-5.1-codex' });
    expect(result).toEqual({ ok: false, error: "model 'gpt-5.1-codex' is not a claude model" });
    expect(store.getRun(id)?.model).toBe('sonnet');
    expect(store.getRun(id)?.runner).toBe('claude');
  });

  it('a runner-only switch clears the previous backend model pin instead of carrying it over', () => {
    const id = resumableRun(); // claude/sonnet
    // The composer sends only `runner` when the user switches backend without touching the
    // model pill (it displays `auto` at that point). The inherited `sonnet` pin belongs to
    // claude and must not reach the codex runner via `runContinuation`'s `model: record.model`.
    expect(manager.continueRun(id, { runner: 'codex' })).toEqual({ ok: true });
    const after = store.getRun(id);
    expect(after?.runner).toBe('codex');
    expect(after?.model).toBeUndefined();
  });

  it("a runner-only switch drops a pin that is not provably the target's (telemetry 8e1173b1)", () => {
    const record = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 't',
      runner: 'claude',
      model: 'my-org/custom-tune',
      steps: [{ id: 's1', name: 'Work', kind: 'agent' }],
    });
    store.updateRun(record.id, { status: 'done', finishedAt: new Date().toISOString() });
    store.updateStep(record.id, 's1', { sessionId: 'sess-1' });
    // Nobody picked this gateway id for codex; the composer already shows `auto` after a switch.
    expect(manager.continueRun(record.id, { runner: 'codex' })).toEqual({ ok: true });
    expect(store.getRun(record.id)?.model).toBeUndefined();
  });

  it("a runner-only switch keeps a pin native to the target, and an explicit pick always wins", () => {
    const record = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 't',
      runner: 'opencode',
      model: 'anthropic/claude-sonnet-5',
      steps: [{ id: 's1', name: 'Work', kind: 'agent' }],
    });
    store.updateRun(record.id, { status: 'done', finishedAt: new Date().toISOString() });
    store.updateStep(record.id, 's1', { sessionId: 'sess-1' });
    expect(manager.continueRun(record.id, { runner: 'claude' })).toEqual({ ok: true });
    expect(store.getRun(record.id)?.model).toBe('anthropic/claude-sonnet-5');
  });

  it('a runner-only switch never carries an Antigravity model name to another backend, or back', () => {
    // The live failure: agy signed out, the cockpit fell back to claude, and the run's
    // `Gemini 3.8 Flash (High)` pin reached `claude --model`.
    const record = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 't',
      runner: 'antigravity',
      model: 'Gemini 3.8 Flash (High)',
      steps: [{ id: 's1', name: 'Work', kind: 'agent' }],
    });
    store.updateRun(record.id, { status: 'done', finishedAt: new Date().toISOString() });
    store.updateStep(record.id, 's1', { sessionId: 'sess-1', backend: 'antigravity' });
    expect(manager.continueRun(record.id, { runner: 'claude' })).toEqual({ ok: true });
    expect(store.getRun(record.id)?.runner).toBe('claude');
    expect(store.getRun(record.id)?.model).toBeUndefined();

    const id = resumableRun(); // claude/sonnet
    expect(manager.continueRun(id, { runner: 'antigravity' })).toEqual({ ok: true });
    expect(store.getRun(id)?.model).toBeUndefined();
  });

  it('a runner-only continue on the SAME backend keeps the pin (no spurious clear)', () => {
    const id = resumableRun(); // claude/sonnet
    expect(manager.continueRun(id, { runner: 'claude' })).toEqual({ ok: true });
    expect(store.getRun(id)?.model).toBe('sonnet');
  });

  it('guards legacy records too — no persisted runner resolves to claude, like runContinuation', () => {
    const record = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [{ id: 's1', name: 'Work', kind: 'agent' }] });
    store.updateRun(record.id, { status: 'done', finishedAt: new Date().toISOString() });
    store.updateStep(record.id, 's1', { sessionId: 'sess-1' });
    const result = manager.continueRun(record.id, { model: 'gpt-5.1-codex' });
    expect(result.ok).toBe(false);
    expect(store.getRun(record.id)?.model).toBeUndefined();
  });

  it('keeps free-form model ids working — only cross-runner presets are rejected', () => {
    const id = resumableRun();
    expect(manager.continueRun(id, { model: 'my-custom-alias' })).toEqual({ ok: true });
    expect(store.getRun(id)?.model).toBe('my-custom-alias');
  });

  /* Agent accounts (spec 2026-07-29-agent-profiles): a follow-up may switch login as well as
     backend — and a session id only resolves inside the config dir that created it. */

  it('persists the picked account as the run current one', () => {
    const id = resumableRun();
    expect(manager.continueRun(id, { agentProfile: 'klaudiusz' })).toEqual({ ok: true });
    expect(store.getRun(id)?.agentProfile).toBe('klaudiusz');
    // Nothing else moves: the account is its own axis.
    expect(store.getRun(id)?.runner).toBe('claude');
    expect(store.getRun(id)?.model).toBe('sonnet');
  });

  it('starts fresh when Continue switches to another login of the same agent', () => {
    const id = resumableRun();
    store.updateStep(id, 's1', { backend: 'claude', profileId: 'default' });
    const calls: unknown[][] = [];
    (manager as unknown as { runContinuation: (...args: unknown[]) => Promise<void> }).runContinuation = async (...args) => {
      calls.push(args);
    };

    expect(manager.continueRun(id, { agentProfile: 'klaudiusz' })).toEqual({ ok: true });
    // `claude --resume <id>` under another login would find nothing and silently open a fresh
    // conversation, so the session id is deliberately not passed.
    expect(calls[0]?.[2]).toBeUndefined();
    expect(calls[0]?.[3]).toBe('claude');
  });

  it('resumes when the picked account is the one that owns the session', () => {
    const id = resumableRun();
    store.updateStep(id, 's1', { backend: 'claude', profileId: 'klaudiusz' });
    const calls: unknown[][] = [];
    (manager as unknown as { runContinuation: (...args: unknown[]) => Promise<void> }).runContinuation = async (...args) => {
      calls.push(args);
    };

    expect(manager.continueRun(id, { agentProfile: 'klaudiusz' })).toEqual({ ok: true });
    expect(calls[0]?.[2]).toBe('sess-1');
  });

  it('treats a step that recorded no account as the discovered one', () => {
    // Pre-accounts sessions ran under whatever `agentHomePaths()` finds, so re-picking `default`
    // is not a switch and must still resume.
    const id = resumableRun();
    store.updateStep(id, 's1', { backend: 'claude' });
    const calls: unknown[][] = [];
    (manager as unknown as { runContinuation: (...args: unknown[]) => Promise<void> }).runContinuation = async (...args) => {
      calls.push(args);
    };

    expect(manager.continueRun(id, { agentProfile: 'default' })).toEqual({ ok: true });
    expect(calls[0]?.[2]).toBe('sess-1');
  });

  it('an omitted account never resumes a session another login owns', () => {
    // Live run eab924c7: a Continue switched the run to `default` in a fresh session that
    // recorded no session id, so the next plain Continue found the ORIGINAL step's session and
    // resumed it under the account the user had switched away from.
    const id = resumableRun();
    store.updateStep(id, 's1', { backend: 'claude', profileId: 'klaudiusz' });
    store.updateRun(id, { agentProfile: 'default' });
    const calls: unknown[][] = [];
    (manager as unknown as { runContinuation: (...args: unknown[]) => Promise<void> }).runContinuation = async (...args) => {
      calls.push(args);
    };

    expect(manager.continueRun(id, { text: 'follow-up' })).toEqual({ ok: true });
    expect(calls[0]?.[2]).toBeUndefined();
    expect(store.getRun(id)?.agentProfile).toBe('default');
  });

  it('an omitted account preserves the one the run is on (backward compat)', () => {
    const id = resumableRun();
    store.updateRun(id, { agentProfile: 'klaudiusz' });
    expect(manager.continueRun(id, { text: 'keep going' })).toEqual({ ok: true });
    expect(store.getRun(id)?.agentProfile).toBe('klaudiusz');
  });

  it('a runner switch drops the previous agent account instead of carrying it over', () => {
    // An account belongs to ONE agent: a claude login says nothing about which codex account
    // should run, and leaving it on the record would re-apply it if a later Continue switched back.
    const id = resumableRun();
    store.updateRun(id, { agentProfile: 'klaudiusz' });
    expect(manager.continueRun(id, { runner: 'codex' })).toEqual({ ok: true });
    expect(store.getRun(id)?.agentProfile).toBeUndefined();
  });

  it('keeps the account when the continuation stays on the same agent', () => {
    const id = resumableRun();
    store.updateRun(id, { agentProfile: 'klaudiusz' });
    expect(manager.continueRun(id, { runner: 'claude' })).toEqual({ ok: true });
    expect(store.getRun(id)?.agentProfile).toBe('klaudiusz');
  });

  it('refuses to continue a run with no resumable session (no override persisted)', () => {
    const record = store.createRun({ title: 't', workflow: 'quick-task', task: 't', runner: 'claude', steps: [] });
    store.updateRun(record.id, { status: 'done' });
    const result = manager.continueRun(record.id, { runner: 'codex' });
    expect(result.ok).toBe(false);
    expect(store.getRun(record.id)?.runner).toBe('claude');
  });
});

describe('reasoning effort resolution', () => {
  const workflow: WorkflowDef = {
    name: 'mixed',
    source: 'built-in',
    steps: [
      { id: 'claude', prompt: '{{task}}', runner: 'claude' },
      { id: 'codex', prompt: '{{task}}', runner: 'codex' },
    ],
  };

  it('prefers a step override and never leaks the run selection onto another runner', () => {
    expect(resolveStepReasoningEffort({ runner: 'codex', reasoningEffort: 'high' }, 'codex', 'medium')).toBe('high');
    expect(resolveStepReasoningEffort({ runner: 'codex' }, 'claude', 'medium')).toBeUndefined();
    expect(resolveStepReasoningEffort({ runner: 'claude' }, 'codex', 'medium')).toBeUndefined();
    expect(resolveStepReasoningEffort({ runner: 'opencode', reasoningEffort: 'high' }, 'opencode', 'medium')).toBeUndefined();
  });

  it('lets a Claude task and a Claude step carry an effort (#808)', () => {
    expect(resolveStepReasoningEffort({}, 'claude', 'max')).toBe('max');
    expect(resolveStepReasoningEffort({ reasoningEffort: 'low' }, 'claude', 'max')).toBe('low');
    expect(reasoningEffortIssue(workflow, 'claude', 'high')).toBeUndefined();
    expect(
      reasoningEffortIssue({ steps: [{ id: 'plan', prompt: '{{task}}', reasoningEffort: 'xhigh' }] }, 'claude', undefined),
    ).toBeUndefined();
  });

  it('lets an antigravity step carry an effort, applied as a model variant and never passed to the runner', () => {
    const step = { id: 'agy', prompt: '{{task}}', runner: 'antigravity' as const, reasoningEffort: 'high' };
    expect(reasoningEffortIssue({ steps: [step] }, 'claude', undefined)).toBeUndefined();
    expect(resolveStepReasoningEffort(step, 'claude', undefined)).toBeUndefined();
  });

  it('rejects only the values no step could ever apply — an effortless task runner, or step', () => {
    expect(reasoningEffortIssue(workflow, 'opencode', 'high')).toBe(
      'reasoning effort is only supported by the Codex and Claude runners',
    );
    expect(
      reasoningEffortIssue(
        { steps: [{ id: 'oc', prompt: '{{task}}', runner: 'opencode', reasoningEffort: 'high' }] },
        'claude',
        undefined,
      ),
    ).toBe('step "oc": reasoning effort is only supported by the Codex and Claude runners');
  });

  /**
   * A run-level effort that no step ends up reading is redundant, not invalid, and the two are
   * indistinguishable from here: `inheritsRunEffort` used to fail the whole run for either, which
   * killed legal configurations before any agent spawned. Being overridable is what a default IS.
   */
  it('accepts a run-level effort every Codex step shadows, and one no step inherits', () => {
    // Every agent step pins its own valid Codex effort — the run-level `high` is simply the
    // default they each override. This used to be a terminal `failed`.
    expect(
      reasoningEffortIssue(
        {
          steps: [
            { id: 'a', prompt: '{{task}}', runner: 'codex', reasoningEffort: 'low' },
            { id: 'b', prompt: '{{task}}', runner: 'codex', reasoningEffort: 'medium' },
          ],
        },
        'codex',
        'high',
      ),
    ).toBeUndefined();
    // A Codex task whose only agent step delegates to Claude: the effort applies to nothing, but
    // nothing about it is unsafe either, so the run proceeds at the step's native default.
    expect(
      reasoningEffortIssue(
        { steps: [{ id: 'claude', prompt: '{{task}}', runner: 'claude' }] },
        'codex',
        'high',
      ),
    ).toBeUndefined();
  });
});

/**
 * Optional review gate (#489, spec 2026-07-18-optional-review-gate): the
 * terminal `settleSuccess` transition parks a changed run at `review` ONLY when
 * the gate is enabled (config toggle over `CEZ_REVIEW_GATE`, default off) and the
 * run is not autonomous. Driven directly through the private `settleSuccess`
 * (the same method `execute`, `runContinuation`, and `recover`'s waiting-run path
 * all call) against a real fixture worktree.
 */
describe('RunManager.settleSuccess — optional review gate', () => {
  const savedGate = process.env.CEZ_REVIEW_GATE;
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-reviewgate-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\ntwo\nthree\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterAll(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    if (savedGate === undefined) delete process.env.CEZ_REVIEW_GATE;
    else process.env.CEZ_REVIEW_GATE = savedGate;
  });

  afterEach(() => {
    manager.dispose(); // see DISPOSE at the top of this file
    delete process.env.CEZ_REVIEW_GATE;
    // Reset the config file each test so config.reviewGate never leaks across cases.
    rmSync(join(repoRoot, '.ai/cezar', 'config.json'), { force: true });
  });

  /** A fresh run + worktree holding a real diff (edit + new file) vs main. */
  async function changedRun(autonomous?: boolean): Promise<RunRecord> {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'task', autonomous, steps: [] });
    const wt = await createWorktree(repoRoot, record.id, 'main');
    // No active generation: model recover() settling an open interactive session.
    store.updateRun(record.id, { status: 'waiting', worktreePath: wt.path, branch: wt.branch, baseBranch: wt.baseBranch });
    writeFileSync(join(wt.path, 'a.txt'), 'one\nTWO\nthree\n');
    writeFileSync(join(wt.path, 'new.txt'), 'x\n');
    return store.getRun(record.id) as RunRecord;
  }

  /** A fresh run + worktree with no changes vs main (empty diff). */
  async function cleanRun(): Promise<RunRecord> {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    const wt = await createWorktree(repoRoot, record.id, 'main');
    // No active generation: model recover() settling an open interactive session.
    store.updateRun(record.id, { status: 'waiting', worktreePath: wt.path, branch: wt.branch, baseBranch: wt.baseBranch });
    return store.getRun(record.id) as RunRecord;
  }

  const settle = (id: string) => (manager as unknown as { settleSuccess(id: string): Promise<boolean> }).settleSuccess(id);

  it('gate off (default) + changes → done, diff left in the worktree', async () => {
    const record = await changedRun();
    await settle(record.id);
    expect(store.getRun(record.id)?.status).toBe('done');
    expect(store.getRun(record.id)?.completionReason).toBe('completed');
  });

  it('gate on (env) + non-autonomous + changes → review', async () => {
    process.env.CEZ_REVIEW_GATE = '1';
    const record = await changedRun();
    await settle(record.id);
    expect(store.getRun(record.id)?.status).toBe('review');
  });

  it('gate on + autonomous + changes → done (autonomous wins — the #489 fix)', async () => {
    process.env.CEZ_REVIEW_GATE = '1';
    const record = await changedRun(true);
    await settle(record.id);
    expect(store.getRun(record.id)?.status).toBe('done');
  });

  it('gate on + no changes → done (the diff check stays first)', async () => {
    process.env.CEZ_REVIEW_GATE = '1';
    const record = await cleanRun();
    store.setLifecycleObserver(() => undefined);
    await settle(record.id);
    expect(store.getRun(record.id)?.status).toBe('done');
    expect(store.getRun(record.id)?.completionReason).toBe('no_changes');
  });
});

/**
 * Regression for #410: the GitHub tab's "Hand over" panel lets a user select
 * several skills at once, which become one agent step per skill (spec 008 —
 * `skillChainSteps` / `skillsToSteps`) in a single run. The reported bug was
 * that only the FIRST selected skill actually did anything — the run finished
 * right after it, with the second skill's step marked `done` despite never
 * doing real work. It wasn't dropped when the step list was built (both steps
 * are present and the engine's loop does iterate over both, proven below);
 * the root cause was that every step got the identical task text and shared
 * one run-level handoff journal, so the LAST step's fresh session — the only
 * one that honors `CEZ:DONE` as an early-completion signal — could read an
 * earlier step's own "done" report and conclude the whole run was already
 * finished, ending its first turn with the marker before doing its own
 * step's work. The fix (`chainStepNote`, `workflows/types.ts`) tells every
 * step of a chain which position it holds and that an earlier step's
 * completion isn't its own — this end-to-end run proves both effects: both
 * steps really execute (their mock sessions both leave a trace in the
 * worktree), and the note text actually reaches the second step's prompt.
 */
describe('a chain of 2 selected skills runs BOTH steps, in order (#410)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-410-'));
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterAll(() => {
    manager.dispose(); // see DISPOSE at the top of this file
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('runs both skill steps to completion, and the second step\'s prompt carries the chain guard', async () => {
    // Exactly the shape `githubRunBody` / `skillChainSteps` build for 2
    // selected skills: one agent step per skill, every step's prompt just
    // `{{task}}` — no per-step differentiation from the GUI side.
    const workflow: WorkflowDef = {
      name: '(planned)',
      source: 'built-in',
      steps: [
        { id: 'om-auto-review-pr', name: 'om-auto-review-pr', skill: 'om-auto-review-pr', prompt: '{{task}}' },
        { id: 'om-auto-verify-pr-ui', name: 'om-auto-verify-pr-ui', skill: 'om-auto-verify-pr-ui', prompt: '{{task}}' },
      ],
    };
    // `mock:done` makes the mock's turn end with CEZ:DONE — needed so the
    // last (interactive) step closes itself and the run reaches a terminal
    // status instead of parking at `waiting` for a real reply.
    const record = manager.startRun(workflow, { task: 'mock:done fix the PR', worktree: false });

    const terminal = new Set(['done', 'review', 'failed', 'cancelled']);
    const deadline = Date.now() + 20_000;
    while (!terminal.has(store.getRun(record.id)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error('run did not finish in time');
      await new Promise((r) => setTimeout(r, 100));
    }

    const finished = store.getRun(record.id);
    expect(finished?.worktree).toBe(false);
    expect(finished?.worktreePath).toBeUndefined();
    expect(finished?.baseBranch).toMatch(/^[0-9a-f]{40}$/);
    // Neither step failed or was skipped — the reported bug looked exactly
    // like this from the RunRecord's point of view (both `done`) while the
    // second step's session had done nothing; the assertion below on
    // `notes.md` is what actually distinguishes a real run from a no-op one.
    expect(finished?.steps.map((s) => ({ id: s.id, status: s.status }))).toEqual([
      { id: 'om-auto-review-pr', status: 'done' },
      { id: 'om-auto-verify-pr-ui', status: 'done' },
    ]);

    // The mock leaves a `notes.md` trace on its first turn, once per spawned
    // session (`scripts/mock-claude.mjs`) — one line per step that actually
    // ran, in order, holding the head of that step's userText.
    //
    // Assert only on the note's opening sentence: it proves the guard reached
    // the right step's prompt with the right numbering, and stays inside the
    // mock's fixed userText slice however the wording grows later. The note's
    // full text is pinned in `test/unit/workflow-types.test.ts`.
    const notes = readFileSync(join(repoRoot, 'notes.md'), 'utf8').trim().split('\n');
    expect(notes.length).toBe(2);
    expect(notes[0]).toContain('you are running step 1 of 2');
    expect(notes[1]).toContain('you are running step 2 of 2');
  }, 30_000);
});

/**
 * Bundled directory skills materialize into the run cwd (spec
 * 2026-07-24-vendored-cez-skills): the SKILL.md body is injected into the
 * prompt as always, but the companion files (references/, scripts/, assets/)
 * and the `requires:` closure must land on disk where the session can read
 * them — `<cwd>/.claude/skills/<name>/`. This is the exact gap that broke
 * run 9788d87f: only team-repo skills used to materialize, so the vendored
 * runtime was body-only and the setup skill stopped at "not installed".
 */
describe('a bundled directory skill materializes with its requires closure into the run cwd', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-bundled-run-'));
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    savedEnv.CEZ_MULTI_MODEL = process.env.CEZ_MULTI_MODEL;
    process.env.CEZ_MULTI_MODEL = '1';
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  it('copies the vendored cez-setup-harness tree and its requires into .claude/skills', async () => {
    const workflow: WorkflowDef = {
      name: '(planned)',
      source: 'built-in',
      steps: [{ id: 'task', name: 'cez-setup-harness', skill: 'cez-setup-harness', prompt: '{{task}}' }],
    };
    const record = manager.startRun(workflow, { task: 'mock:done configure the harness', worktree: false });

    const terminal = new Set(['done', 'review', 'failed', 'cancelled']);
    const deadline = Date.now() + 20_000;
    while (!terminal.has(store.getRun(record.id)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error('run did not finish in time');
      await new Promise((r) => setTimeout(r, 100));
    }

    for (const name of ['cez-setup-harness', 'cez-harness']) {
      expect(existsSync(join(repoRoot, '.claude', 'skills', name, 'SKILL.md'))).toBe(true);
    }
    expect(existsSync(join(repoRoot, '.claude', 'skills', 'om-code-review', 'SKILL.md'))).toBe(false);
    expect(existsSync(join(repoRoot, '.claude', 'skills', 'cez-setup-pipeline', 'SKILL.md'))).toBe(false);
    expect(existsSync(join(repoRoot, '.claude', 'skills', 'cez-harness', 'scripts', 'harness.mjs'))).toBe(true);
  }, 30_000);
});

/**
 * The other half of #410's contract: the note exists to explain a step
 * boundary, so a workflow with only ONE agent step must not get it — its
 * prompt stays exactly what the author wrote. Check steps are shell commands,
 * not sessions, so they don't make a chain no matter how many surround the
 * agent step. This is the README's canonical `implement` + `verify` shape, the
 * one most user workflows are built from, and the note's first cut fired on
 * all of them (`steps.length` counted the check) — telling a lone step that
 * "an earlier step" may have reported its work done, when there was none.
 */
describe('a single agent step plus a check step gets NO chain note (#410)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-410-single-'));
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterAll(() => {
    manager.dispose(); // see DISPOSE at the top of this file
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("leaves the lone agent step's prompt untouched", async () => {
    // README.md's documented workflow, with a check that passes so the run
    // reaches a terminal state without looping back.
    const workflow: WorkflowDef = {
      name: 'implement-verify',
      source: 'file',
      steps: [
        { id: 'implement', skill: 'project-conventions', prompt: '{{task}}' },
        { id: 'verify', command: 'true', onFail: { retry: 'implement', max: 2 } },
      ],
    };
    const record = manager.startRun(workflow, { task: 'mock:done fix the login bug', worktree: false });

    const terminal = new Set(['done', 'review', 'failed', 'cancelled']);
    const deadline = Date.now() + 20_000;
    while (!terminal.has(store.getRun(record.id)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error('run did not finish in time');
      await new Promise((r) => setTimeout(r, 100));
    }

    expect(store.getRun(record.id)?.steps.map((s) => ({ id: s.id, status: s.status }))).toEqual([
      { id: 'implement', status: 'done' },
      { id: 'verify', status: 'done' },
    ]);

    // One session ran, and its userText is the task text alone — no chain
    // note, no "an earlier step" premise, no skill named as the step's goal.
    const notes = readFileSync(join(repoRoot, 'notes.md'), 'utf8').trim().split('\n');
    expect(notes.length).toBe(1);
    expect(notes[0]).toContain('mock:done fix the login bug');
    expect(notes[0]).not.toContain('chain of');
    expect(notes[0]).not.toContain('earlier step');
    expect(notes[0]).not.toContain('project-conventions');
  }, 30_000);
});

/** spec 2026-10-19-repo-git-sync: an in-place run with `newBranch` forks the checkout itself. */
describe('worktree off + newBranch switches the repo checkout to a branch off base', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const savedDryRun = process.env.CEZ_DRY_RUN;
  const workflow: WorkflowDef = {
    name: 'quick-task',
    source: 'built-in',
    steps: [{ id: 'work', name: 'Work', prompt: '{{task}}' }],
  };
  const settle = async (id: string) => {
    const deadline = Date.now() + 20_000;
    while (!['done', 'review', 'failed', 'cancelled'].includes(store.getRun(id)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error('run did not finish in time');
      await new Promise((r) => setTimeout(r, 100));
    }
    return store.getRun(id);
  };

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-inplace-branch-'));
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, '.gitignore'), '.ai/\nnotes.md\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    // The checkout stands on another branch: the new one still forks from `main`.
    await run('git', ['checkout', '-q', '-b', 'elsewhere'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'x.txt'), 'x\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'elsewhere only'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ baseBranch: 'main' }));
    manager = new RunManager(store, repoRoot);
  });

  afterAll(async () => {
    manager.dispose();
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    store.flush();
    await removeTempDir(repoRoot);
  });

  it('creates the named branch from base, records it, and keeps it out of the worktree path', async () => {
    const record = manager.startRun(workflow, {
      task: 'mock:done tweak',
      worktree: false,
      newBranch: true,
      branch: 'feat/tweak',
    });
    const done = await settle(record.id);
    expect(done).toMatchObject({ worktree: false, inPlaceBranch: true, branch: 'feat/tweak' });
    expect(done?.worktreePath).toBeUndefined();
    const head = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoRoot })).stdout.trim();
    expect(head).toBe('feat/tweak');
    const mainSha = (await run('git', ['rev-parse', 'main'], { cwd: repoRoot })).stdout.trim();
    expect(done?.baseBranch).toBe(mainSha);
  }, 30_000);

  it('without newBranch an in-place run leaves the checkout where it is', async () => {
    await run('git', ['checkout', '-q', 'elsewhere'], { cwd: repoRoot });
    const record = manager.startRun(workflow, { task: 'mock:done look', worktree: false });
    const done = await settle(record.id);
    expect(done?.inPlaceBranch).toBeUndefined();
    expect(done?.branch).toBeUndefined();
    const head = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoRoot })).stdout.trim();
    expect(head).toBe('elsewhere');
  }, 30_000);
});

/**
 * the stale-base note (run 9788d87f) belongs to harness runs, whose start already
 * gates on it. An ordinary run keeps main's path — no extra git call, no note — even when the
 * configured base is not the remote default.
 */
describe('an ordinary run with a non-default configured base', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const savedDryRun = process.env.CEZ_DRY_RUN;

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-stale-note-'));
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    await run('git', ['branch', 'develop'], { cwd: repoRoot });
    await run('git', ['remote', 'add', 'origin', 'https://example.invalid/owner/repo.git'], { cwd: repoRoot });
    await run('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: repoRoot });
    await run('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ baseBranch: 'develop' }));
    manager = new RunManager(store, repoRoot);
  });

  afterAll(async () => {
    manager.dispose();
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    store.flush();
    await removeTempDir(repoRoot);
  });

  it('emits no stale-base note', async () => {
    const record = manager.startRun(
      { name: 'quick-task', source: 'built-in', steps: [{ id: 'work', name: 'Work', prompt: '{{task}}' }] },
      { task: 'mock:done tweak', worktree: true },
    );
    const deadline = Date.now() + 20_000;
    while (!['done', 'review', 'failed', 'cancelled'].includes(store.getRun(record.id)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error('run did not finish in time');
      await new Promise((r) => setTimeout(r, 100));
    }
    const events = readFileSync(join(repoRoot, '.ai/cezar/runs', `${record.id}.ndjson`), 'utf8');
    expect(events).toContain('worktree on');
    expect(events).not.toContain('is not the remote default');
  }, 30_000);
});

/**
 * Regression for #1079: command steps can mutate tracked files, but those
 * mutations are verification residue rather than agent work. The agent's
 * checkpoint must remain recoverable while the check artifact stays available
 * in the worktree but does not land in the branch's autosave history.
 */
describe('check-step mutations stay out of autosave commits (#1079)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const savedDryRun = process.env.CEZ_DRY_RUN;

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-1079-'));
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'debug_test.txt'), 'base\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterAll(() => {
    manager.dispose();
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('keeps the tracked check artifact out of the autosave commit', async () => {
    const record = manager.startRun(
      {
        name: 'implement-verify',
        source: 'built-in',
        steps: [
          { id: 'implement', name: 'Implement', prompt: '{{task}}' },
          {
            id: 'verify',
            name: 'Verify',
            command: "printf 'debug from check\\n' >> debug_test.txt; printf 'generated by check\\n' > generated_check.txt",
          },
        ],
      },
      { task: 'mock:done make the change' },
    );

    const terminal = new Set(['done', 'review', 'failed', 'cancelled']);
    const deadline = Date.now() + 20_000;
    while (!terminal.has(store.getRun(record.id)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error('run did not finish in time');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const finished = store.getRun(record.id);
    expect(finished?.status).toBe('done');
    expect(finished?.worktreePath).toBeTruthy();
    const worktreePath = finished?.worktreePath as string;
    const { stdout: subjects } = await run('git', ['log', '--format=%s', '-5'], { cwd: worktreePath });
    expect(subjects.trim().split('\n')).toEqual(['cezar autosave (turn end)', 'base']);
    const { stdout: files } = await run('git', ['show', '--format=', '--name-only', 'HEAD'], { cwd: worktreePath });
    expect(files.trim().split('\n')).toEqual(['notes.md']);
    expect(readFileSync(join(worktreePath, 'debug_test.txt'), 'utf8')).toBe('base\ndebug from check\n');
    expect(readFileSync(join(worktreePath, 'generated_check.txt'), 'utf8')).toBe('generated by check\n');

    await removeWorktree(repoRoot, worktreePath, finished?.branch);
  }, 30_000);
});

/**
 * #490 — the `CEZ:MONITORING` marker parks a still-working turn-end as
 * `running`/`activity:'monitoring'` (a non-attention state) instead of
 * `waiting`, while a markerless turn-end still parks as `waiting`. Resuming
 * clears the activity. Driven dry through the mock (`mock:monitoring`).
 */
describe('CEZ:MONITORING parks as running/monitoring, not waiting (#490)', () => {
  // Fresh repo + manager per test: these runs PARK (they never reach a terminal
  // status), and a `worktree:false` parked run holds the exclusive repo-root
  // lock — so a shared manager would starve the next test. Isolation avoids that.
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let currentId: string | undefined;
  const savedEnv: Record<string, string | undefined> = {};
  const SINGLE_STEP: WorkflowDef = {
    name: 'quick-task',
    source: 'built-in',
    steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
  };

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-490-'));
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    currentId = undefined;
  });

  afterEach(() => {
    if (currentId) manager.cancel(currentId); // release the session + repo lock
    manager.dispose(); // see DISPOSE at the top of this file — after the cancel it enables
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const waitFor = async (id: string, pred: (r: RunRecord | undefined) => boolean, ms = 15_000) => {
    const deadline = Date.now() + ms;
    while (!pred(store.getRun(id))) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  it('a CEZ:MONITORING turn-end parks the run as running/monitoring', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:monitoring keep going', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.activity === 'monitoring');
    const parked = store.getRun(record.id);
    expect(parked?.status).toBe('running'); // a sub-state of running, NOT waiting
    expect(parked?.activity).toBe('monitoring');
    const state = (manager as unknown as { active: Map<string, { idleTimer?: NodeJS.Timeout }> }).active.get(record.id);
    expect(state?.idleTimer).toBeUndefined(); // durable monitors do not inherit the 15-minute user-wait timer
  }, 30_000);

  /**
   * #810 — the regression the two 0.9.2 reports describe. #661 removed the 15-minute
   * idle timer from the monitoring branch and replaced it with a wake timer that
   * defaulted OFF, so a zero-config parked monitor had NO timer at all and cezar has no
   * other resume path (no process-exit callback, no CI webhook, no sub-agent-completion
   * event). It sat in `monitoring` until a human typed something. A default manager must
   * therefore publish a wake deadline: the run has to be able to resume itself.
   */
  it('a parked monitor schedules its own re-check under the zero-config default (#810)', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:monitoring keep going', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.activity === 'monitoring');
    await waitFor(record.id, (r) => Boolean(r?.monitoringWakeAt));
    const parked = store.getRun(record.id);
    const deadline = Date.parse(String(parked?.monitoringWakeAt));
    expect(Number.isNaN(deadline)).toBe(false);
    expect(deadline).toBeGreaterThan(Date.now()); // a real future re-check, not a stale stamp
    const state = (manager as unknown as {
      active: Map<string, { idleTimer?: NodeJS.Timeout; monitoringWakeTimer?: NodeJS.Timeout }>;
    }).active.get(record.id);
    expect(state?.monitoringWakeTimer).toBeDefined();
    expect(state?.idleTimer).toBeUndefined(); // still no user-wait timeout — #661's fix stands
  }, 30_000);

  it('park mode remains reachable as an explicit operator choice (#810)', async () => {
    manager.dispose();
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { monitoringWakeIntervalMinutes: null } }),
    });
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:monitoring keep going', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.activity === 'monitoring');
    expect(store.getRun(record.id)?.monitoringWakeAt).toBeUndefined();
    const state = (manager as unknown as {
      active: Map<string, { monitoringWakeTimer?: NodeJS.Timeout }>;
    }).active.get(record.id);
    expect(state?.monitoringWakeTimer).toBeUndefined();
  }, 30_000);

  it('optionally wakes a parked monitor without fabricating a user message', async () => {
    manager.dispose();
    const semaphore = new WorkspaceSemaphore({ initial: { monitoringWakeIntervalMinutes: 0.001 } });
    manager = new RunManager(store, repoRoot, { semaphore });
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:monitoring keep going', worktree: false });
    currentId = record.id;
    await waitFor(record.id, () => {
      const path = join(repoRoot, '.ai/cezar/runs', `${record.id}.ndjson`);
      if (!existsSync(path)) return false;
      const ndjson = readFileSync(path, 'utf8');
      return ndjson.includes('automatic monitoring wake-up (1/40)');
    });
    const events = readFileSync(join(repoRoot, '.ai/cezar/runs', `${record.id}.ndjson`), 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line) as { type: string; message?: string });
    expect(events.some((event) => event.type === 'note' && event.message?.includes('(1/40)'))).toBe(true);
    expect(events.some((event) => event.type === 'user-message')).toBe(false);
  }, 30_000);

  it('does not spend wake-ups on a monitor supervising in-flight children', async () => {
    // The orchestrator shape: a commander parks on CEZ:MONITORING while its dispatched
    // subtasks work. Their settle reports wake it; a timed re-check only burns a turn and
    // one of the 40 wake-ups — at the 5-minute default a healthy supervision drained the
    // cap in ~3h. The timer must re-arm without waking or counting while children fly.
    manager.dispose();
    const semaphore = new WorkspaceSemaphore({ initial: { monitoringWakeIntervalMinutes: 0.001 } });
    manager = new RunManager(store, repoRoot, { semaphore });
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:monitoring keep going', worktree: false });
    currentId = record.id;
    const child = store.createRun({ title: 'subtask', workflow: 'quick-task', task: 'child work', steps: [] });
    store.updateRun(child.id, { status: 'running', dispatch: { rootRunId: record.id, parentRunId: record.id } });
    const notes = () =>
      store.readEvents(record.id).filter((e) => e.type === 'note').map((e) => String(e.message));

    await waitFor(record.id, () => notes().some((m) => m.includes('wake-ups paused while subtasks are running')));
    // Many timer periods (60ms each) pass: none wakes the run or advances the counter.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(notes().filter((m) => m.includes('wake-ups paused'))).toHaveLength(1);
    expect(notes().some((m) => m.includes('automatic monitoring wake-up ('))).toBe(false);
    expect(store.getRun(record.id)?.activity).toBe('monitoring');

    // The last child leaves flight WITHOUT a report reaching the parent (the cancelled-alone
    // case): the timer is still armed, so its next fire wakes the run exactly as before.
    store.updateRun(child.id, { status: 'cancelled' });
    await waitFor(record.id, () => notes().some((m) => m.includes('automatic monitoring wake-up (1/40)')));
  }, 30_000);

  it('wakes a monitor whose only child is WAITING on a human (#1198 review m4)', async () => {
    // A child parked on its own CEZ:ASK will not settle — and so will not report — until someone
    // answers it. It must not pause the parent's timer, or the tree has no on-by-default exit.
    manager.dispose();
    const semaphore = new WorkspaceSemaphore({ initial: { monitoringWakeIntervalMinutes: 0.001 } });
    manager = new RunManager(store, repoRoot, { semaphore });
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:monitoring keep going', worktree: false });
    currentId = record.id;
    const child = store.createRun({ title: 'subtask', workflow: 'quick-task', task: 'child work', steps: [] });
    store.updateRun(child.id, { status: 'waiting', dispatch: { rootRunId: record.id, parentRunId: record.id } });
    const notes = () =>
      store.readEvents(record.id).filter((e) => e.type === 'note').map((e) => String(e.message));
    await waitFor(record.id, () => notes().some((m) => m.includes('automatic monitoring wake-up (1/40)')));
    expect(notes().some((m) => m.includes('wake-ups paused'))).toBe(false);
  }, 30_000);

  it('a markerless turn-end still parks as waiting with no activity', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'just do the thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(store.getRun(record.id)?.activity).toBeUndefined();
  }, 30_000);

  it('strips the CEZ:MONITORING marker from server-emitted v1 text events', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:monitoring keep going', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.activity === 'monitoring');
    // v1 `text` events are stripped server-side (like CEZ:DONE); v2 message items carry
    // the raw text and the thread reducer strips it on display (thread-state.test.ts).
    const ndjson = readFileSync(join(repoRoot, '.ai/cezar/runs', `${record.id}.ndjson`), 'utf8');
    const v1Text = ndjson
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((e) => e.type === 'text');
    expect(v1Text.length).toBeGreaterThan(0);
    expect(v1Text.some((e) => String(e.text).includes('CEZ:MONITORING'))).toBe(false);
  }, 30_000);

  it('resuming a monitoring run clears the activity', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:monitoring keep going', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.activity === 'monitoring');
    // A user reply (no marker) resumes the run: the follow-up turn re-parks as
    // plain `waiting`, and the monitoring activity is gone.
    expect(manager.sendMessage(record.id, [{ type: 'text', text: 'thanks, carry on' }])).toBe(true);
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(store.getRun(record.id)?.activity).toBeUndefined();
  }, 30_000);
});

/**
 * #933 — a task that had fanned work out to its own sub-agents showed as "needs you",
 * with the "paused, waiting for your reply" footer and a browser notification.
 *
 * The handoff contract asks the agent to declare its subject PR/issue "as soon as you
 * know", and said nothing about ordering, so `CEZ:MONITORING` followed by `CEZ:PR=…`
 * is a shape agents really emit. The `$`-anchored test then missed the marker and the
 * turn fell through to the `waiting` default — indistinguishable in the cockpit from a
 * genuine user-blocking pause.
 *
 * Unit-level here rather than only through a parked run, because the property that
 * matters is a SUPERSET claim (`BACKWARD_COMPATIBILITY.md` §8: an already-emitted
 * `CEZ:MONITORING` must keep meaning what it meant), and that is a claim about the
 * predicate, not about one transcript.
 */
describe('endsWithMonitoringMarker tolerates trailing task-reference lines (#933)', () => {
  /** The pre-#933 predicate, kept verbatim as the baseline the new one must not shrink. */
  const oldPredicate = (turnText: string) => /CEZ:MONITORING\s*$/.test(turnText.trimEnd());

  const PARKS_MONITORING = [
    ['the plain marker', 'dispatched 3 sub-agents; waiting on them\nCEZ:MONITORING'],
    ['the marker with trailing whitespace', 'still working\nCEZ:MONITORING   \n\n'],
    ['the marker followed by a PR declaration', 'opened the PR\nCEZ:MONITORING\nCEZ:PR=4242'],
    [
      'the marker followed by every task-reference marker',
      'fanned out\n\nCEZ:MONITORING\nCEZ:PR=42\nCEZ:ISSUE=9\nCEZ:TITLE=waiting on sub-agents',
    ],
    ['a blank line between the marker and the references', 'x\nCEZ:MONITORING\n\nCEZ:PR=42'],
  ] as const;

  const PARKS_WAITING = [
    ['a markerless turn', 'Which of these two should I do first?'],
    ['task references with no marker at all', 'Opened the PR.\nCEZ:PR=42'],
    ['a marker with prose after it', 'CEZ:MONITORING\nactually, one question first: which branch?'],
    ['the marker merely mentioned in prose', 'I will emit CEZ:MONITORING next time, but now I need you.'],
  ] as const;

  it.each(PARKS_MONITORING)('detects %s', (_name, turnText) => {
    expect(endsWithMonitoringMarker(turnText)).toBe(true);
  });

  it.each(PARKS_WAITING)('still parks waiting for %s', (_name, turnText) => {
    expect(endsWithMonitoringMarker(turnText)).toBe(false);
  });

  it('is a strict superset of the pre-#933 predicate', () => {
    for (const [, turnText] of [...PARKS_MONITORING, ...PARKS_WAITING]) {
      if (oldPredicate(turnText)) expect(endsWithMonitoringMarker(turnText)).toBe(true);
    }
  });

  /**
   * The widening is deliberately narrow: only whole `CEZ:(PR|ISSUE|TITLE)=` lines are
   * peeled off the end. A reference line in the MIDDLE of a turn is prose as far as the
   * turn-end decision is concerned and must survive — which is why the pattern carries no
   * `/m` flag (with it, `$` matches every line end).
   */
  it('only peels task-reference lines off the END of the turn', () => {
    expect(turnEndMarkerText('CEZ:PR=42\nand then I kept working')).toBe(
      'CEZ:PR=42\nand then I kept working',
    );
    expect(turnEndMarkerText('done\nCEZ:PR=42')).toBe('done');
  });

  it('peels a trailing CEZ:NOTIFY line too, so the end marker before it still counts', () => {
    const notify = 'CEZ:NOTIFY {"kind":"ready-for-merge","pr":12,"head":"abc1234"}';
    expect(turnEndMarkerText(`pushed\nCEZ:MONITORING\n${notify}`)).toBe('pushed\nCEZ:MONITORING');
    expect(turnEndMarkerText(`merged\nCEZ:DONE\n${notify}\nCEZ:PR=12`)).toBe('merged\nCEZ:DONE');
    expect(endsWithMonitoringMarker(`pushed\nCEZ:MONITORING\n${notify}`)).toBe(true);
  });
});

/**
 * The same regression driven end-to-end, at BOTH turn-end call sites — `runAgentStep`
 * (a run's first session) and `runContinuation` (every Continue after it). AGENTS.md is
 * explicit that these two near-identical handlers are where "a lifecycle change applied
 * to one of them ships half a fix", so both are pinned.
 */
describe('a turn that parks on its sub-agents while declaring its PR is not "needs you" (#933)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let currentId: string | undefined;
  const savedEnv: Record<string, string | undefined> = {};
  const SINGLE_STEP: WorkflowDef = {
    name: 'quick-task',
    source: 'built-in',
    steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
  };

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-933-'));
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    currentId = undefined;
  });

  afterEach(() => {
    if (currentId) manager.cancel(currentId);
    manager.dispose();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const waitFor = async (id: string, pred: (r: RunRecord | undefined) => boolean, ms = 15_000) => {
    const deadline = Date.now() + ms;
    while (!pred(store.getRun(id))) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  /** Either park is terminal for this turn, so waiting on "parked at all" makes the
   *  pre-fix failure an assertion on `waiting` rather than a 15-second timeout. */
  const hasParked = (r: RunRecord | undefined) => r?.activity === 'monitoring' || r?.status === 'waiting';

  it('parks running/monitoring at the first-session turn-end (runAgentStep)', async () => {
    const record = manager.startRun(SINGLE_STEP, {
      task: 'mock:monitoring-refs fan the work out',
      worktree: false,
    });
    currentId = record.id;
    await waitFor(record.id, hasParked);
    const parked = store.getRun(record.id);
    expect(parked?.status).toBe('running'); // NOT 'waiting' — no "needs you", no notification
    expect(parked?.activity).toBe('monitoring');
    // …and the references that used to bury the marker are still consumed, not swallowed:
    // the widening peels them off the DETECTION text only, never off the parsed turn text.
    expect(parked?.prNumber).toBe(4242);
  }, 30_000);

  // a concurrent council reviewer never takes the singular session slot, so its
  // error interrupted whatever held that slot instead, and the failed session itself lived on.
  it('interrupts a concurrent harness phase whose session reports an error', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'just do the thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const internals = manager as unknown as {
      active: Map<string, unknown>;
      runAgentStep: (...args: unknown[]) => Promise<string | null>;
    };
    const started = Date.now();
    const failure = await internals.runAgentStep.call(
      manager,
      record.id,
      internals.active.get(record.id),
      { id: 'review-r1', name: 'Reviewer', prompt: 'mock:auth-error' },
      { task: 'x', worktree: false },
      [],
      null,
      false,
      () => undefined,
      undefined,
      'claude',
      undefined,
      undefined,
      [],
      undefined,
      { concurrent: true, resultPath: join(repoRoot, 'phase-review-result.json'), timeoutMs: 20_000 },
    );
    expect(failure).toMatch(/authenticate/i);
    expect(Date.now() - started).toBeLessThan(2_000);
    // The error interrupted whichever session held the slot — here the parked task's own.
    expect(store.getRun(record.id)?.status).toBe('waiting');
  }, 40_000);

  it('parks running/monitoring at the continuation turn-end (runContinuation)', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'just do the thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting'); // a markerless first turn: unchanged
    expect(manager.sendMessage(record.id, [{ type: 'text', text: 'mock:monitoring-refs keep going' }])).toBe(true);
    // The declared PR is recorded by the SECOND turn's `recordTurnEnd`, which the handler
    // fires before the park decision — so this settles the turn without waiting on the
    // outcome under test, and the pre-fix failure is an assertion, not a timeout.
    await waitFor(record.id, (r) => r?.prNumber === 4242);
    const parked = store.getRun(record.id);
    expect(parked?.status).toBe('running');
    expect(parked?.activity).toBe('monitoring');
    expect(parked?.prNumber).toBe(4242);
  }, 30_000);

  it('keeps the marker out of the v1 transcript when references follow it', async () => {
    const record = manager.startRun(SINGLE_STEP, {
      task: 'mock:monitoring-refs fan the work out',
      worktree: false,
    });
    currentId = record.id;
    await waitFor(record.id, hasParked);
    const v1Text = readFileSync(join(repoRoot, '.ai/cezar/runs', `${record.id}.ndjson`), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; text?: string })
      .filter((event) => event.type === 'text');
    expect(v1Text.length).toBeGreaterThan(0);
    expect(v1Text.some((event) => String(event.text).includes('CEZ:MONITORING'))).toBe(false);
    expect(v1Text.some((event) => String(event.text).includes('CEZ:PR='))).toBe(false);
  }, 30_000);
});

/**
 * #473 — the `CEZ:ASK` marker parks a turn-end as `waiting` (attention, NOT
 * monitoring) AND emits an `ask.requested` v2 event so the cockpit renders a
 * structured question as clickable chips. The marker is stripped from the v1
 * text; a markerless turn raises no ask. Driven dry through the mock
 * (`mock:ask`).
 */
describe('CEZ:ASK parks as waiting and emits ask.requested (#473)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let currentId: string | undefined;
  const savedEnv: Record<string, string | undefined> = {};
  const SINGLE_STEP: WorkflowDef = {
    name: 'quick-task',
    source: 'built-in',
    steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
  };
  /**
   * A NON-final agent step followed by a check — the shape #917 is about. The
   * check `false` is what makes a park provable rather than incidental: before
   * the fix the workflow advanced straight into it, failed it, and recorded the
   * whole run as failed while the question was still on the user's screen. So
   * `verify: pending` can only mean the workflow genuinely stopped at the ask.
   */
  const BLOCKING_CHECK: WorkflowDef = {
    name: 'implement-verify',
    source: 'built-in',
    steps: [
      { id: 'implement', name: 'Implement', prompt: '{{task}}' },
      { id: 'verify', name: 'Verify', command: 'false' },
    ],
  };
  /** The same shape with a check that passes — for the paths that must NOT park,
   *  where the proof is the workflow running all the way through. */
  const PASSING_CHECK: WorkflowDef = {
    ...BLOCKING_CHECK,
    steps: [BLOCKING_CHECK.steps[0]!, { id: 'verify', name: 'Verify', command: 'true' }],
  };

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-473-'));
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    currentId = undefined;
  });

  afterEach(() => {
    if (currentId) manager.cancel(currentId);
    manager.dispose(); // see DISPOSE at the top of this file — after the cancel it enables
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const waitFor = async (id: string, pred: (r: RunRecord | undefined) => boolean, ms = 15_000) => {
    const deadline = Date.now() + ms;
    while (!pred(store.getRun(id))) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  const readEvents = (id: string): Array<Record<string, unknown>> =>
    readFileSync(join(repoRoot, '.ai/cezar/runs', `${id}.ndjson`), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

  const steps = (id: string) => store.getRun(id)?.steps.map((s) => ({ id: s.id, status: s.status }));

  it('a CEZ:ASK turn-end parks the run as waiting (attention) and emits ask.requested', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask which library?', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const parked = store.getRun(record.id);
    expect(parked?.status).toBe('waiting'); // attention — NOT running/monitoring
    expect(parked?.activity).toBeUndefined();
    const asks = readEvents(record.id).filter((e) => e.type === 'ask.requested');
    expect(asks).toHaveLength(1);
    expect(typeof asks[0]!.requestId).toBe('string');
    const questions = asks[0]!.questions as Array<{ header: string; options: unknown[] }>;
    expect(questions[0]!.header).toBe('Library');
    expect(questions[0]!.options).toHaveLength(2);
    expect(parked?.attentionRequest?.requestId).toBe(asks[0]!.requestId);
    expect(parked?.attentionRequest?.questions[0]?.options).toHaveLength(2);
  }, 30_000);

  it('preserves the default 15-minute plain-wait expiry safeguard (#992)', () => {
    vi.useFakeTimers();
    const record = store.createRun({
      title: 'idle timeout',
      workflow: 'quick-task',
      task: 'idle timeout',
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    });
    const ended = vi.fn();
    const state = {
      cancelled: false,
      session: { open: true, end: ended },
    } as never;
    const internals = manager as unknown as {
      armIdleTimer: (runId: string, state: never) => void;
    };

    internals.armIdleTimer(record.id, state);
    vi.advanceTimersByTime(14 * 60_000);
    expect(ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(ended).toHaveBeenCalledOnce();
    expect((state as { idleClosed?: boolean }).idleClosed).toBe(true);
    // An idle close is housekeeping: the thread keeps ending on its last real message.
    expect(store.readEvents(record.id).some((event) => String((event as { message?: unknown }).message).includes('inactivity'))).toBe(false);
    vi.useRealTimers();
  });

  it('honors a configured 30-minute timeout instead of the old hard-coded 15 (#992)', () => {
    manager.dispose();
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { idleTimeoutMinutes: 30 } }),
    });
    const record = store.createRun({
      title: 'configured idle timeout',
      workflow: 'quick-task',
      task: 'configured idle timeout',
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    });
    const ended = vi.fn();
    const state = { cancelled: false, session: { open: true, end: ended } } as never;
    const internals = manager as unknown as {
      armIdleTimer: (runId: string, state: never) => void;
    };
    vi.useFakeTimers();
    internals.armIdleTimer(record.id, state);
    vi.advanceTimersByTime(15 * 60_000);
    expect(ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15 * 60_000);
    expect(ended).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('explicit Finish wins when ordinary inactivity already fired', () => {
    vi.useFakeTimers();
    const record = store.createRun({
      title: 'finish after idle',
      workflow: 'quick-task',
      task: 'finish after idle',
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    });
    const ended = vi.fn();
    const state = { cancelled: false, session: { open: true, end: ended } } as never;
    const active = (manager as unknown as { active: Map<string, typeof state> }).active;
    active.set(record.id, state);
    try {
      (manager as unknown as { armIdleTimer: (runId: string, state: never) => void }).armIdleTimer(record.id, state);
      vi.advanceTimersByTime(15 * 60_000);
      expect((state as { idleClosed?: boolean }).idleClosed).toBe(true);
      expect(manager.finish(record.id)).toBe(true);
      expect((state as { idleClosed?: boolean }).idleClosed).toBeUndefined();
    } finally {
      active.delete(record.id);
      vi.useRealTimers();
    }
  });

  it('explicit Finish wins when an ASK park watchdog already fired', () => {
    vi.useFakeTimers();
    const record = store.createRun({
      title: 'finish after ask idle',
      workflow: 'quick-task',
      task: 'finish after ask idle',
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    });
    const ended = vi.fn();
    const state = { cancelled: false, askPark: 'waiting', session: { open: true, end: ended } } as never;
    const active = (manager as unknown as { active: Map<string, typeof state> }).active;
    active.set(record.id, state);
    try {
      (manager as unknown as { armIdleTimer: (runId: string, state: never) => void }).armIdleTimer(record.id, state);
      vi.advanceTimersByTime(15 * 60_000);
      expect((state as { idleClosed?: boolean }).idleClosed).toBe(true);
      expect(manager.finish(record.id)).toBe(true);
      expect((state as { idleClosed?: boolean }).idleClosed).toBeUndefined();
      expect((state as { askPark?: string }).askPark).toBe('abandoned');
    } finally {
      active.delete(record.id);
      vi.useRealTimers();
    }
  });

  describe('Finish while the session is settling (telemetry 6a3cecee)', () => {
    const createWaiting = (title: string) => {
      const record = store.createRun({ title, workflow: 'quick-task', task: title, steps: [{ id: 'task', name: 'Task', kind: 'agent' }] });
      store.updateRun(record.id, { status: 'waiting' });
      return record;
    };
    const activeMap = () => (manager as unknown as { active: Map<string, object> }).active;
    const lifecycleMessages = (id: string) =>
      readEvents(id).filter((event) => event.type === 'lifecycle').map((event) => event.message);

    it('a closed-but-unsettled session takes Finish as the settlement intent instead of a 409', () => {
      const record = createWaiting('closing');
      const state = { cancelled: false, sessionEverOpened: true, idleClosed: true, askPark: 'waiting', session: { open: false } };
      activeMap().set(record.id, state);
      try {
        expect(manager.finish(record.id)).toBe(true);
        expect(state.idleClosed).toBeUndefined();
        expect(state.askPark).toBe('abandoned');
        // A repeat click is the same request, not a second event.
        expect(manager.finish(record.id)).toBe(true);
        expect(lifecycleMessages(record.id).filter((m) => m === 'finished by user while the session was closing')).toHaveLength(1);
      } finally {
        activeMap().delete(record.id);
      }
    });

    it('a run that is already done answers Finish as a no-op success (stale button)', () => {
      const record = createWaiting('already done');
      store.updateRun(record.id, { status: 'done' });
      expect(manager.finish(record.id)).toBe(true);
      expect(store.getRun(record.id)?.status).toBe('done');
    });

    it('a failed run still refuses Finish', () => {
      const record = createWaiting('failed');
      store.updateRun(record.id, { status: 'failed' });
      expect(manager.finish(record.id)).toBe(false);
    });

    it('also covers the gap after teardown cleared the session object', () => {
      const record = createWaiting('torn down');
      activeMap().set(record.id, { cancelled: false, sessionEverOpened: true });
      try {
        expect(manager.finish(record.id)).toBe(true);
      } finally {
        activeMap().delete(record.id);
      }
    });

    it('accepts a review that is still unwinding once the engine lets go', () => {
      const record = createWaiting('review unwinding');
      store.updateRun(record.id, { status: 'review' });
      const state = { cancelled: false, sessionEverOpened: true };
      activeMap().set(record.id, state);
      expect(manager.finish(record.id)).toBe(true);
      expect(store.getRun(record.id)?.status).toBe('review');
      (manager as unknown as { dropActive: (id: string, s: object) => void }).dropActive(record.id, state);
      expect(store.getRun(record.id)?.status).toBe('done');
      expect(store.getRun(record.id)?.completionReason).toBe('accepted');
    });

    it('a repeated End session that lands after the review settle does not accept the review', () => {
      const record = createWaiting('double click');
      const end = vi.fn();
      const session = { open: true, end };
      const state = { cancelled: false, sessionEverOpened: true, session };
      activeMap().set(record.id, state);
      expect(manager.finish(record.id)).toBe(true);
      expect(end).toHaveBeenCalledOnce();
      session.open = false;
      store.updateRun(record.id, { status: 'review' });
      expect(manager.finish(record.id)).toBe(true);
      (manager as unknown as { dropActive: (id: string, s: object) => void }).dropActive(record.id, state);
      expect(store.getRun(record.id)?.status).toBe('review');
    });

    it('still refuses a cancelled run and a run that never opened a session', () => {
      const cancelled = createWaiting('cancelled');
      const fresh = createWaiting('never opened');
      activeMap().set(cancelled.id, { cancelled: true, sessionEverOpened: true });
      activeMap().set(fresh.id, { cancelled: false });
      try {
        expect(manager.finish(cancelled.id)).toBe(false);
        expect(manager.finish(fresh.id)).toBe(false);
      } finally {
        activeMap().delete(cancelled.id);
        activeMap().delete(fresh.id);
      }
    });

    it('a Finish that lands while the idle settle checks the review gate still wins', async () => {
      const record = createWaiting('finish mid gate');
      const state = { cancelled: false, sessionEverOpened: true, idleClosed: true as boolean | undefined };
      activeMap().set(record.id, state);
      const internals = manager as unknown as {
        reviewGateApplies: (id: string) => Promise<boolean>;
        idleClosedFails: (id: string, s: object) => Promise<boolean>;
      };
      internals.reviewGateApplies = async () => {
        expect(manager.finish(record.id)).toBe(true);
        return false;
      };
      try {
        expect(await internals.idleClosedFails(record.id, state)).toBe(false);
      } finally {
        activeMap().delete(record.id);
      }
    });
  });

  it('keeps the configured timeout armed at both new-run and reply continuation parks (#992)', async () => {
    manager.dispose();
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { idleTimeoutMinutes: 30 } }),
    });
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask choose a path', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const active = (manager as unknown as {
      active: Map<string, { idleTimer?: NodeJS.Timeout }>;
    }).active;
    expect(active.get(record.id)?.idleTimer).toBeDefined();
    expect(manager.sendMessage(record.id, [{ type: 'text', text: 'continue' }])).toBe(true);
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(active.get(record.id)?.idleTimer).toBeDefined();
  }, 30_000);

  it.each([0, null])('does not arm the plain-wait timeout when configured as %s (#992)', (minutes) => {
    manager.dispose();
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { idleTimeoutMinutes: minutes } }),
    });
    const ended = vi.fn();
    const state = { cancelled: false, session: { open: true, end: ended } } as never;
    const record = store.createRun({
      title: 'no idle timeout',
      workflow: 'quick-task',
      task: 'no idle timeout',
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    });
    const internals = manager as unknown as {
      armIdleTimer: (runId: string, state: never) => void;
    };
    vi.useFakeTimers();
    internals.armIdleTimer(record.id, state);
    vi.advanceTimersByTime(24 * 60 * 60_000);
    expect(ended).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('closes a followed task\'s parked session a minute after it parks; an unfollowed task and a dispatched child keep the full timeout', () => {
    manager.dispose();
    manager = new RunManager(store, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { idleTimeoutMinutes: 15 } }),
    });
    const make = (title: string) => store.createRun({ title, workflow: 'quick-task', task: title, steps: [{ id: 'task', name: 'Task', kind: 'agent' }] });
    const followed = make('followed task');
    const mine = make('unfollowed task');
    const child = make('dispatched child');
    const review = make('review park');
    store.updateRun(child.id, { dispatch: { parentRunId: followed.id, rootRunId: followed.id } } as never);
    store.updateRun(review.id, { reviewParked: true } as never);
    manager.setFollowedProbe((runId) => runId === followed.id || runId === child.id || runId === review.id);
    const internals = manager as unknown as { armIdleTimer: (runId: string, state: never) => void };
    const ends = { followed: vi.fn(), mine: vi.fn(), child: vi.fn(), review: vi.fn() };
    vi.useFakeTimers();
    try {
      internals.armIdleTimer(followed.id, { cancelled: false, session: { open: true, end: ends.followed } } as never);
      internals.armIdleTimer(mine.id, { cancelled: false, session: { open: true, end: ends.mine } } as never);
      internals.armIdleTimer(child.id, { cancelled: false, session: { open: true, end: ends.child } } as never);
      internals.armIdleTimer(review.id, { cancelled: false, session: { open: true, end: ends.review } } as never);
      vi.advanceTimersByTime(59_000);
      expect(ends.followed).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1_000);
      // Off: it reported to its manager, so the process goes; a message or Continue reopens it.
      expect(ends.followed).toHaveBeenCalledTimes(1);
      expect(ends.mine).not.toHaveBeenCalled();
      expect(ends.child).not.toHaveBeenCalled();
      expect(ends.review).not.toHaveBeenCalled();
      vi.advanceTimersByTime(14 * 60_000);
      expect(ends.mine).toHaveBeenCalledTimes(1);
      expect(ends.child).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an intermediate CEZ:ASK pauses before the following check', async () => {
    const record = manager.startRun(BLOCKING_CHECK, { task: 'mock:ask choose a path', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');

    const parked = store.getRun(record.id);
    expect(parked?.status).toBe('waiting');
    expect(parked?.askParked).toBe(true); // the durable half — `recover()`'s only signal
    expect(steps(record.id)).toEqual([
      { id: 'implement', status: 'waiting' },
      { id: 'verify', status: 'pending' },
    ]);
    expect(readEvents(record.id).filter((event) => event.type === 'ask.requested')).toHaveLength(1);
  }, 30_000);

  it('answering an intermediate CEZ:ASK resumes the workflow through the following check', async () => {
    const record = manager.startRun(PASSING_CHECK, { task: 'mock:ask choose a path', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');

    expect(manager.sendMessage(record.id, [{ type: 'text', text: 'date-fns' }])).toBe(true);
    await waitFor(record.id, (r) => r?.status === 'done');
    expect(steps(record.id)).toEqual([
      { id: 'implement', status: 'done' },
      { id: 'verify', status: 'done' },
    ]);
    expect(store.getRun(record.id)?.askParked).toBeUndefined();
    expect(manager.isActive(record.id)).toBe(false);
  }, 30_000);

  /**
   * A parked step can wake WITHOUT cezar delivering anything: Claude Code re-invokes the model
   * itself when a background command or sub-agent it started finishes. Writing straight into the
   * session reproduces that — `manager.sendMessage`, the only path that clears the park, never
   * runs. A later turn that declares `CEZ:DONE` must still finish the step and run the next one,
   * not be settled as a question nobody answered (live run 2c2d2e34).
   */
  it('a self-woken intermediate monitoring park that ends with CEZ:DONE resumes the workflow', async () => {
    const record = manager.startRun(PASSING_CHECK, { task: 'mock:monitoring keep going', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.activity === 'monitoring');

    const live = (manager as unknown as {
      active: Map<string, { session?: { sendMessage(content: { type: 'text'; text: string }[]): boolean } }>;
    }).active.get(record.id);
    expect(live?.session?.sendMessage([{ type: 'text', text: 'mock:done background task finished' }])).toBe(true);

    await waitFor(record.id, (r) => r?.status === 'done' || r?.status === 'failed');
    expect(store.getRun(record.id)?.status).toBe('done');
    expect(steps(record.id)).toEqual([
      { id: 'implement', status: 'done' },
      { id: 'verify', status: 'done' },
    ]);
    expect(manager.isActive(record.id)).toBe(false);
  }, 30_000);

  /**
   * The park has to have EXITS, not just an entrance. Everything below drives one
   * of them: without them a run parked at an intermediate ask could never be
   * cancelled, finished or settled once its session closed, and — never reaching
   * `dropActive` — held a `maxParallel` slot for the lifetime of the process.
   * `isActive` is the observable proxy for that leak: it reads the same `active`
   * registry `busySlots()` counts.
   */
  it('cancelling a run parked at an intermediate ask settles it as cancelled and frees the slot', async () => {
    const record = manager.startRun(BLOCKING_CHECK, { task: 'mock:ask choose a path', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');

    expect(manager.cancel(record.id)).toBe(true);
    await waitFor(record.id, (r) => r?.status === 'cancelled');
    expect(steps(record.id)).toEqual([
      { id: 'implement', status: 'cancelled' },
      { id: 'verify', status: 'pending' },
    ]);
    await vi.waitFor(() => expect(manager.isActive(record.id)).toBe(false), { timeout: 15_000 });
  }, 30_000);

  /** The control for the case above: the same cancel on the FINAL interactive
   *  step, whose `waiting` predates #917 and must be unaffected by it. */
  it('cancelling a run parked at a final interactive ask still settles as cancelled', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask which library?', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(store.getRun(record.id)?.askParked).toBe(true); // final ASK parks for idle settlement too

    expect(manager.cancel(record.id)).toBe(true);
    await waitFor(record.id, (r) => r?.status === 'cancelled');
    await vi.waitFor(() => expect(manager.isActive(record.id)).toBe(false), { timeout: 15_000 });
  }, 30_000);

  it('settles an unanswered final interactive ask as failed when its idle session closes', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask which library?', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(store.getRun(record.id)?.askParked).toBe(true);

    const live = (manager as unknown as {
      active: Map<string, { session?: { end(): void; readonly open: boolean } }>;
    }).active.get(record.id);
    expect(live?.session?.open).toBe(true);
    live!.session!.end();

    await waitFor(record.id, (r) => r?.status === 'failed');
    expect(store.getRun(record.id)?.error).toContain('before the question was answered');
  }, 30_000);

  /** Idle park (spec 2026-11-04-idle-closed-attention-state § Revision): an idle close frees the
   *  process and the slot, and nothing else — the record keeps the state the user last saw. */
  const idleClose = async (id: string): Promise<void> => {
    const live = (manager as unknown as {
      active: Map<string, { idleClosed?: boolean; session?: { end(): void } }>;
    }).active.get(id)!;
    live.idleClosed = true;
    live.session!.end();
    await vi.waitFor(() => expect(manager.isActive(id)).toBe(false), { timeout: 15_000 });
  };

  it('keeps an ordinary final wait waiting when inactivity closes the session, and a message reopens it', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'just do the thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const before = store.getRun(record.id)!;

    await idleClose(record.id);
    const parked = store.getRun(record.id)!;
    // What a client reads is the pre-close state: no failure, no error, the same wait.
    expect(parked).toMatchObject({ status: 'waiting', waitingSince: before.waitingSince });
    expect(parked.error).toBeUndefined();
    expect(parked.finishedAt).toBeUndefined();
    expect(parked.idleClosedAt).toBeDefined();
    expect(parked.steps[0]?.status).toBe('waiting');
    expect(readEvents(record.id).some((e) => e.type === 'lifecycle' && /fail|inactivity/.test(String(e.message)))).toBe(false);

    // The composer's ordinary message (`POST /messages` → `sendMessage`) reopens it like Continue.
    expect(manager.sendMessage(record.id, [{ type: 'text', text: 'mock:done carry on' }])).toBe(true);
    await waitFor(record.id, (r) => r?.status === 'done' || r?.status === 'review');
    const resumed = store.getRun(record.id)!;
    expect(resumed.idleClosedAt).toBeUndefined();
    expect(resumed.steps.map((step) => step.status)).toEqual(['done', 'done']);
    expect(resumed.steps[1]?.sessionId).toBe(parked.steps[0]?.sessionId);
  }, 40_000);

  it('Cancel and Finish settle an idle park without a live session', async () => {
    const cancelled = manager.startRun(SINGLE_STEP, { task: 'just do the thing', worktree: false });
    currentId = cancelled.id;
    await waitFor(cancelled.id, (r) => r?.status === 'waiting');
    await idleClose(cancelled.id);
    expect(manager.cancel(cancelled.id)).toBe(true);
    expect(store.getRun(cancelled.id)).toMatchObject({ status: 'cancelled' });
    expect(store.getRun(cancelled.id)?.idleClosedAt).toBeUndefined();

    const finished = manager.startRun(SINGLE_STEP, { task: 'just do the thing', worktree: false });
    currentId = finished.id;
    await waitFor(finished.id, (r) => r?.status === 'waiting');
    await idleClose(finished.id);
    expect(manager.finish(finished.id)).toBe(true);
    await waitFor(finished.id, (r) => r?.status === 'done');
    expect(store.getRun(finished.id)?.steps[0]?.status).toBe('done');
  }, 40_000);

  it('an idle close never moves a final wait with changes to review', async () => {
    process.env.CEZ_REVIEW_GATE = '1';
    try {
      const record = manager.startRun(SINGLE_STEP, { task: 'just do the thing' });
      currentId = record.id;
      await waitFor(record.id, (r) => r?.status === 'waiting');
      const worktreePath = store.getRun(record.id)?.worktreePath;
      expect(worktreePath).toBeTruthy();
      writeFileSync(join(worktreePath!, 'a.txt'), 'one\nchanged\n');

      await idleClose(record.id);
      expect(store.getRun(record.id)?.status).toBe('waiting');
      expect(store.getRun(record.id)?.idleClosedAt).toBeDefined();
    } finally {
      delete process.env.CEZ_REVIEW_GATE;
    }
  }, 30_000);

  it('keeps an unanswered final ask waiting on the user after the idle close, until the answer reopens it', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask which library?', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const question = store.getRun(record.id)!.attentionRequest;

    await idleClose(record.id);
    const parked = store.getRun(record.id)!;
    expect(parked).toMatchObject({ status: 'waiting', askParked: true, attentionRequest: question });
    expect(parked.awaitingAnswerSince).toBeUndefined();
    expect(parked.error).toBeUndefined();

    expect(manager.sendMessage(record.id, [{ type: 'text', text: 'mock:done use zod' }])).toBe(true);
    await waitFor(record.id, (r) => r?.status === 'done' || r?.status === 'review');
    expect(store.getRun(record.id)?.askParked).toBeUndefined();
  }, 40_000);

  it('keeps an unanswered ask awaiting the user when the parked session fails instead of idling out', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask which library?', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const live = (manager as unknown as {
      active: Map<string, { session?: { sendMessage(content: { type: 'text'; text: string }[]): boolean } }>;
    }).active.get(record.id)!;
    // A raw write (no `deliverMessage`, so the question stays pending) whose turn errors out —
    // the session dies with the question still open.
    expect(live.session!.sendMessage([{ type: 'text', text: 'mock:auth-error' }])).toBe(true);
    await waitFor(record.id, (r) => r?.status === 'failed');
    expect(store.getRun(record.id)?.awaitingAnswerSince).toBeDefined();
    expect(store.getRun(record.id)?.idleClosedAt).toBeUndefined();
  }, 40_000);

  it('keeps an ask raised on a continuation waiting on the user after its idle close', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'do the first thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(manager.finish(record.id)).toBe(true); // continueRun only accepts a terminal run
    await waitFor(record.id, (r) => ['done', 'review'].includes(r?.status ?? ''));
    await vi.waitFor(() => expect(manager.isActive(record.id)).toBe(false), { timeout: 15_000 });
    expect(manager.continueRun(record.id, { text: 'mock:ask which library?' })).toEqual({ ok: true });
    await waitFor(record.id, (r) => r?.status === 'waiting');

    await idleClose(record.id);
    expect(store.getRun(record.id)).toMatchObject({ status: 'waiting', askParked: true });
    expect(store.getRun(record.id)?.awaitingAnswerSince).toBeUndefined();
    expect(store.getRun(record.id)?.idleClosedAt).toBeDefined();
  }, 40_000);

  /**
   * The continuation twin of #1282. A session can wake WITHOUT cezar delivering anything (Claude
   * Code re-invokes the model when a background command finishes), so `sendMessage` — which clears
   * the park — never runs. A later turn that asks nothing must retire the earlier question, or the
   * idle close would report a task that stopped asking as still waiting on the user.
   */
  it('a self-woken continuation turn that asks nothing retires the earlier question', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'do the first thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(manager.finish(record.id)).toBe(true);
    await waitFor(record.id, (r) => ['done', 'review'].includes(r?.status ?? ''));
    await vi.waitFor(() => expect(manager.isActive(record.id)).toBe(false), { timeout: 15_000 });
    expect(manager.continueRun(record.id, { text: 'mock:ask which library?' })).toEqual({ ok: true });
    await waitFor(record.id, (r) => r?.status === 'waiting' && r.askParked === true);

    const live = (manager as unknown as {
      active: Map<string, {
        askPark?: string;
        idleClosed?: boolean;
        session?: { end(): void; sendMessage(content: { type: 'text'; text: string }[]): boolean };
      }>;
    }).active.get(record.id)!;
    expect(live.askPark).toBe('waiting');
    const asksBefore = readEvents(record.id).filter((e) => e.type === 'ask.requested').length;
    expect(live.session!.sendMessage([{ type: 'text', text: 'background task finished, nothing to ask' }])).toBe(true);
    // The raw write bypasses `deliverMessage`, so the record never leaves `waiting`; the retired
    // durable park is what shows the self-woken turn ended.
    await waitFor(record.id, (r) => r?.status === 'waiting' && r.askParked === undefined);
    expect(live.askPark).toBeUndefined();
    expect(readEvents(record.id).filter((e) => e.type === 'ask.requested')).toHaveLength(asksBefore);

    await idleClose(record.id);
    // The continuation's idle close parks it too, with no question left to answer.
    expect(store.getRun(record.id)).toMatchObject({ status: 'waiting' });
    expect(store.getRun(record.id)?.error).toBeUndefined();
    expect(store.getRun(record.id)?.askParked).toBeUndefined();
    expect(store.getRun(record.id)?.idleClosedAt).toBeDefined();
    // …and Continue reopens it, retiring the marker.
    expect(manager.continueRun(record.id, { text: 'mock:done finish it' })).toEqual({ ok: true });
    await waitFor(record.id, (r) => r?.status === 'done' || r?.status === 'review');
    expect(store.getRun(record.id)?.idleClosedAt).toBeUndefined();
  }, 40_000);

  it('a later real failure is not stamped by an idle flag a review-gate pass left behind', async () => {
    // The walk can carry `idleClosed` past the idle settle (the review gate kept the node) and
    // then fail for a real reason — a missing verdict, a check. That is a failure, not an idle close.
    const internals = manager as unknown as {
      executeGraph: (runId: string, state: { idleClosed?: boolean }) => Promise<string | null>;
    };
    vi.spyOn(internals, 'executeGraph').mockImplementation(async (_runId, state) => {
      state.idleClosed = true;
      return 'no verdict — expected one of CEZ:VERDICT pass';
    });
    const record = manager.startRun(SINGLE_STEP, { task: 'just do the thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'failed');
    expect(store.getRun(record.id)?.error).toContain('no verdict');
    expect(store.getRun(record.id)?.idleClosedAt).toBeUndefined();
  }, 30_000);

  it('a real runner error is a failure, not an idle close', async () => {
    // Not an auth rejection: that parks the run instead (spec 2026-11-18-inline-account-reconnect).
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:credit', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'failed');
    expect(store.getRun(record.id)?.idleClosedAt).toBeUndefined();
  }, 30_000);

  it('clears stale inactivity evidence when a continuation answer arrives', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'just do the thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');

    const active = (manager as unknown as {
      active: Map<string, { idleClosed?: boolean }>;
    }).active.get(record.id)!;
    active.idleClosed = true;
    expect(manager.sendMessage(record.id, [{ type: 'text', text: 'mock:done finish it' }])).toBe(true);

    await waitFor(record.id, (r) => r?.status === 'done');
    expect(manager.isActive(record.id)).toBe(false);
  }, 30_000);

  it('cancelling an active run before its session opens is durable and releases the slot', () => {
    const record = store.createRun({
      title: 'startup cancellation',
      workflow: 'quick-task',
      task: 'startup cancellation',
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    });
    store.updateRun(record.id, { status: 'running', currentStepId: 'task' });
    store.updateStep(record.id, 'task', { status: 'running', startedAt: new Date().toISOString() });
    const state = {
      cancelled: false,
      interrupt: () => undefined,
      interruptHandlers: new Set<() => void>(),
      liveSessions: new Set(),
      cwd: repoRoot,
    };
    const internals = manager as unknown as {
      active: Map<string, typeof state>;
    };
    internals.active.set(record.id, state);

    expect(manager.cancel(record.id)).toBe(true);
    expect(store.getRun(record.id)).toMatchObject({ status: 'cancelled', currentStepId: undefined });
    expect(store.getRun(record.id)?.steps[0]).toMatchObject({ status: 'cancelled' });
    expect(manager.isActive(record.id)).toBe(false);
  });

  it('does not let late cleanup from a cancelled owner remove a replacement owner', () => {
    const record = store.createRun({
      title: 'late cleanup',
      workflow: 'quick-task',
      task: 'late cleanup',
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    });
    const oldToken = Symbol('old-owner');
    const newToken = Symbol('new-owner');
    const oldState = {
      ownerToken: oldToken,
      cancelled: false,
      interrupt: () => undefined,
      interruptHandlers: new Set<() => void>(),
      liveSessions: new Set(),
      cwd: repoRoot,
      sessionEverOpened: true,
      session: { open: true, result: new Promise<never>(() => {}), interrupt: () => undefined, hardStop: () => undefined },
    };
    const newState = {
      ownerToken: newToken,
      cancelled: false,
      interrupt: () => undefined,
      interruptHandlers: new Set<() => void>(),
      liveSessions: new Set(),
      cwd: repoRoot,
      sessionEverOpened: true,
    };
    const internals = manager as unknown as {
      active: Map<string, unknown>;
      dropActive: (runId: string, expectedState?: typeof oldState) => void;
      failOwnedContinuation: (runId: string, ownerToken: symbol, message: string) => void;
    };
    internals.active.set(record.id, oldState);
    expect(manager.cancel(record.id)).toBe(true);
    expect(internals.active.get(record.id)).toBe(oldState); // live sessions retain the slot during grace
    internals.active.set(record.id, newState);

    internals.failOwnedContinuation(record.id, oldToken, 'late startup failure');
    internals.dropActive(record.id, oldState);

    expect(internals.active.get(record.id)).toBe(newState);
    expect(store.getRun(record.id)?.status).toBe('cancelled');
  });

  it('leaves the drop to teardown when the session closed during the cancel grace', async () => {
    const record = store.createRun({
      title: 'closed in grace',
      workflow: 'quick-task',
      task: 'closed in grace',
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    });
    const state: { session?: unknown } & Record<string, unknown> = {
      ownerToken: Symbol('grace-owner'),
      cancelled: false,
      interrupt: () => undefined,
      interruptHandlers: new Set<() => void>(),
      liveSessions: new Set(),
      cwd: repoRoot,
      sessionEverOpened: true,
      session: { open: true, result: new Promise<never>(() => {}), interrupt: () => undefined, hardStop: () => undefined },
    };
    const internals = manager as unknown as { active: Map<string, unknown>; dropActive: (runId: string, expected?: unknown) => void };
    internals.active.set(record.id, state);
    vi.useFakeTimers();
    try {
      expect(manager.cancel(record.id)).toBe(true);
      state.session = undefined;
      await vi.advanceTimersByTimeAsync(1_100);
      expect(manager.isActive(record.id)).toBe(true);
    } finally {
      vi.useRealTimers();
      internals.dropActive(record.id, state);
    }
  });

  describe('a cancelled session whose result never settles (#1929)', () => {
    const cancelledRun = () => {
      const record = store.createRun({
        title: 'capacity error',
        workflow: 'quick-task',
        task: 'capacity error',
        runner: 'codex',
        steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
      });
      store.updateRun(record.id, { status: 'running', currentStepId: 'task' });
      store.updateStep(record.id, 'task', { status: 'running', sessionId: 'thread-1', startedAt: new Date().toISOString() });
      return record.id;
    };
    const hangingSession = (opts: { exitsOnHardStop: boolean }) => {
      let markExited: () => void = () => undefined;
      let settle: () => void = () => undefined;
      const session = {
        open: false,
        result: new Promise<void>((resolve) => { settle = resolve; }),
        processExited: new Promise<void>((resolve) => { markExited = resolve; }),
        hardStops: 0,
        interrupt: () => undefined,
        hardStop: () => {
          session.hardStops += 1;
          if (opts.exitsOnHardStop) markExited();
        },
      };
      return { session, settle: () => settle() };
    };
    const register = (id: string, session: object, ownerToken = Symbol('owner')) => {
      const state = { ownerToken, cancelled: false, interrupt: () => undefined, interruptHandlers: new Set(), liveSessions: new Set(), cwd: repoRoot, sessionEverOpened: true, session };
      (manager as unknown as { active: Map<string, unknown> }).active.set(id, state);
      return state;
    };

    it('frees the run once the backend process has exited, so Continue is not refused', async () => {
      vi.useFakeTimers();
      try {
        const id = cancelledRun();
        const { session } = hangingSession({ exitsOnHardStop: true });
        register(id, session);

        expect(manager.cancel(id)).toBe(true);
        expect(manager.isActive(id)).toBe(true); // the grace window still holds the slot
        await vi.advanceTimersByTimeAsync(1_000);

        expect(session.hardStops).toBe(1);
        expect(store.getRun(id)?.status).toBe('cancelled');
        expect(manager.isActive(id)).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('starts a Continue posted after the cancel once the exited process releases the run', async () => {
      vi.useFakeTimers();
      try {
        const id = cancelledRun();
        const { session } = hangingSession({ exitsOnHardStop: true });
        const state = register(id, session);
        manager.cancel(id);
        expect(manager.continueRun(id, { text: 'go on' })).toEqual({ ok: true }); // queued behind the drop
        await vi.advanceTimersByTimeAsync(1_000);

        expect((manager as unknown as { active: Map<string, unknown> }).active.get(id)).not.toBe(state);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the slot while the backend process is still alive', async () => {
      vi.useFakeTimers();
      try {
        const id = cancelledRun();
        const { session } = hangingSession({ exitsOnHardStop: false });
        register(id, session);

        manager.cancel(id);
        await vi.advanceTimersByTimeAsync(60_000);

        expect(session.hardStops).toBe(1);
        expect(manager.isActive(id)).toBe(true);
        // Continue is accepted but queued behind the drop, which never comes while the provider lives.
        expect(manager.continueRun(id, { text: 'go on' })).toEqual({ ok: true });
        expect(manager.isActive(id)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    // #2524: removing a project cancels its stranded runs and disposes the manager in one tick.
    it('still hard-stops a cancelled agent when the manager is disposed inside the grace window', async () => {
      vi.useFakeTimers();
      try {
        const id = cancelledRun();
        const { session } = hangingSession({ exitsOnHardStop: false });
        register(id, session);

        manager.cancel(id);
        manager.dispose();
        await vi.advanceTimersByTimeAsync(1_000);

        expect(session.hardStops).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not hard-stop a cancelled agent that exited on its own before the grace ran out', async () => {
      vi.useFakeTimers();
      try {
        const id = cancelledRun();
        const { session, settle } = hangingSession({ exitsOnHardStop: false });
        register(id, session);

        manager.cancel(id);
        manager.dispose();
        settle();
        await vi.advanceTimersByTimeAsync(1_000);

        expect(session.hardStops).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('lets a late result from the released session leave a replacement owner alone', async () => {
      vi.useFakeTimers();
      try {
        const id = cancelledRun();
        const { session, settle } = hangingSession({ exitsOnHardStop: true });
        register(id, session);
        manager.cancel(id);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(manager.isActive(id)).toBe(false);

        const replacement = register(id, { open: true, result: new Promise<never>(() => {}), interrupt: () => undefined });
        settle();
        await vi.advanceTimersByTimeAsync(0);

        expect((manager as unknown as { active: Map<string, unknown> }).active.get(id)).toBe(replacement);
        expect(store.getRun(id)?.status).toBe('cancelled');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('keeps a live hanging session counted until interrupt teardown, then reaps it', async () => {
    const record = store.createRun({
      title: 'hanging session',
      workflow: 'quick-task',
      task: 'hanging session',
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    });
    const fixture = join(process.cwd(), 'packages/cezar/src/core/__fixtures__/claude/stub-ignores-eof-and-sigterm.mjs');
    let sawText: () => void = () => undefined;
    const textSeen = new Promise<void>((resolve) => { sawText = resolve; });
    const session = new ClaudeCliRunner({ bin: fixture, timeoutMs: 0 }).startSession(
      { userPrompt: 'hang', cwd: repoRoot },
      (event) => { if (event.type === 'text') sawText(); },
    );
    await textSeen;
    const state = {
      ownerToken: Symbol('live-owner'),
      cancelled: false,
      interrupt: () => session.interrupt(),
      interruptHandlers: new Set<() => void>(),
      liveSessions: new Set(),
      cwd: repoRoot,
      session,
      sessionEverOpened: true,
    };
    const internals = manager as unknown as { active: Map<string, unknown>; waiting: Set<string> };
    internals.active.set(record.id, state);
    internals.waiting.add(record.id);
    store.updateRun(record.id, { status: 'running', currentStepId: 'task' });
    store.updateStep(record.id, 'task', { status: 'running' });

    expect(manager.cancel(record.id)).toBe(true);
    expect(manager.isActive(record.id)).toBe(true);
    // The grace timer has fired, but the SIGTERM-ignoring child is still alive:
    // its old generation must retain the slot and cannot admit this owner yet.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(manager.isActive(record.id)).toBe(true);
    const replacement = {
      ownerToken: Symbol('replacement-owner'),
      cancelled: false,
      interrupt: () => undefined,
      interruptHandlers: new Set<() => void>(),
      liveSessions: new Set(),
      cwd: repoRoot,
      sessionEverOpened: true,
    };
    internals.active.set(record.id, replacement);
    await session.result;
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    // Late old-session settlement cannot release the same-id replacement.
    expect(internals.active.get(record.id)).toBe(replacement);
    internals.active.delete(record.id);
    internals.waiting.delete(record.id);
  }, 15_000);

  it('finishing a run parked at an intermediate ask ends it like any other Finish', async () => {
    const record = manager.startRun(BLOCKING_CHECK, { task: 'mock:ask choose a path', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');

    expect(manager.finish(record.id)).toBe(true);
    await waitFor(record.id, (r) => r?.status === 'done');
    // Finish is "stop here", not an answer: the step it parked on is accepted,
    // and the check it never reached stays honestly pending rather than running.
    expect(steps(record.id)).toEqual([
      { id: 'implement', status: 'done' },
      { id: 'verify', status: 'pending' },
    ]);
    expect(store.getRun(record.id)?.error).toBeUndefined();
    expect(manager.isActive(record.id)).toBe(false);
  }, 30_000);

  it('a parked session that closes unanswered settles as failed, not as a success', async () => {
    const record = manager.startRun(BLOCKING_CHECK, { task: 'mock:ask choose a path', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');

    // Exactly what `armIdleTimer` does after 15 minutes of silence, and what the
    // runner's wall clock amounts to — a close with no answer behind it. Driven
    // directly because neither timeout is reachable inside a test's patience.
    const live = (manager as unknown as {
      active: Map<string, { session?: { end(): void; readonly open: boolean } }>;
    }).active.get(record.id);
    expect(live?.session?.open).toBe(true);
    live!.session!.end();

    await waitFor(record.id, (r) => r?.status === 'failed');
    const settled = store.getRun(record.id);
    expect(settled?.error).toContain('before the question was answered');
    expect(steps(record.id)).toEqual([
      { id: 'implement', status: 'failed' },
      { id: 'verify', status: 'pending' },
    ]);
    expect(settled?.askParked).toBeUndefined();
    expect(manager.isActive(record.id)).toBe(false);
  }, 30_000);

  /**
   * A malformed marker cannot become an ask card, so parking an intermediate step
   * on one would halt an autonomous workflow on a question nobody can see. It
   * degrades to the diagnostic note it already left and the workflow carries on —
   * unlike the final interactive step, which parks either way (test above).
   */
  it('a malformed intermediate CEZ:ASK leaves the workflow running', async () => {
    const record = manager.startRun(PASSING_CHECK, { task: 'mock:ask-bad choose', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'done');
    expect(steps(record.id)).toEqual([
      { id: 'implement', status: 'done' },
      { id: 'verify', status: 'done' },
    ]);
    const events = readEvents(record.id);
    expect(events.some((event) => event.type === 'ask.requested')).toBe(false);
    expect(
      events.filter((e) => e.type === 'note' && String(e.message).includes('not valid JSON')),
    ).toHaveLength(1);
  }, 30_000);

  /**
   * The intermediate park meets `#autonomous` (#967). Widening `waiting` brings the
   * park under `tryAutonomousNudge`, and that is the deliberate choice: an
   * autonomous run has nobody to answer, so parking it mid-workflow would strand it
   * on a question no one will read — worse than the pre-#917 behaviour, which at
   * least kept going. The nudge outranks a mid-workflow ask exactly as it already
   * outranks a final one, and the pair below pins BOTH halves of that: the override,
   * and the backstop that still parks an agent who cannot be nudged past the
   * question.
   */
  it('an autonomous run is nudged past an intermediate ask instead of parking on it', async () => {
    const record = manager.startRun(PASSING_CHECK, {
      task: 'mock:autonomous mock:ask choose a path',
      worktree: false,
      autonomous: true,
    });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'done');

    expect(steps(record.id)).toEqual([
      { id: 'implement', status: 'done' },
      { id: 'verify', status: 'done' },
    ]);
    // Never parked, and never left a durable park behind for `recover()` to find.
    expect(store.getRun(record.id)?.askParked).toBeUndefined();
    const notes = readEvents(record.id).filter((e) => e.type === 'note').map((e) => String(e.message));
    expect(notes.some((m) => m.includes('continuing without pausing'))).toBe(true);
    // The question must still leave a trace even though nothing parked on it.
    expect(notes.some((m) => m.includes('question overridden by the auto-continue nudge'))).toBe(true);
  }, 40_000);

  it('an autonomous run parks on an intermediate ask it is nudged past and repeats', async () => {
    const record = manager.startRun(BLOCKING_CHECK, {
      task: 'mock:autonomous mock:ask-repeat choose a path',
      worktree: false,
      autonomous: true,
    });
    currentId = record.id;
    // The nudge overrides the first ask; the agent asks the SAME thing again, which
    // `lastOverriddenAsk` recognises as a blocker no nudge can clear — so it parks.
    await waitFor(record.id, (r) => r?.status === 'waiting');

    expect(store.getRun(record.id)?.askParked).toBe(true);
    expect(steps(record.id)).toEqual([
      { id: 'implement', status: 'waiting' },
      { id: 'verify', status: 'pending' },
    ]);
    expect(
      readEvents(record.id).some(
        (e) => e.type === 'note' && String(e.message).includes('asked again after a nudge'),
      ),
    ).toBe(true);
  }, 40_000);

  /**
   * Session teardown for intermediate steps moved out of all four runners'
   * `autoEndAfterFirstTurn` and into the turn-end handler. A regression there
   * does not fail loudly — it hangs every multi-step workflow on its first agent
   * step — so the ordinary markerless case is pinned directly.
   */
  it('a markerless intermediate step still closes its session and advances', async () => {
    const record = manager.startRun(PASSING_CHECK, { task: 'just do the thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'done');
    expect(steps(record.id)).toEqual([
      { id: 'implement', status: 'done' },
      { id: 'verify', status: 'done' },
    ]);
    expect(manager.isActive(record.id)).toBe(false);
  }, 30_000);

  it('strips the CEZ:ASK marker from server-emitted v1 text events', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask pick one', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const v1Text = readEvents(record.id).filter((e) => e.type === 'text');
    expect(v1Text.length).toBeGreaterThan(0);
    expect(v1Text.some((e) => String(e.text).includes('CEZ:ASK'))).toBe(false);
  }, 30_000);

  it('normalizes a near-valid presentation-only marker into exactly one ask card', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask-near choose', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const events = readEvents(record.id);
    const asks = events.filter((event) => event.type === 'ask.requested');
    expect(asks).toHaveLength(1);
    const questions = asks[0]!.questions as Array<{
      header: string;
      options: Array<{ label: string; description?: string }>;
    }>;
    expect(questions[0]!.header).toBe('Implementati');
    expect(questions[0]!.options[0]).toEqual({ label: 'Minimal', description: 'd'.repeat(280) });
    expect(events.filter((event) => event.type === 'text').some((event) => String(event.text).includes('CEZ:ASK'))).toBe(false);
  }, 30_000);

  // The 4-question / 4-option caps came from AskUserQuestion parity, and a live run paid for
  // them: five legitimate decisions, payload refused, questions shown to the user as raw JSON.
  it('renders a card past the old 4/4 caps — six questions, six options', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask-many choose', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const events = readEvents(record.id);
    const asks = events.filter((event) => event.type === 'ask.requested');
    expect(asks).toHaveLength(1);
    const questions = asks[0]!.questions as Array<{ options: unknown[] }>;
    expect(questions).toHaveLength(6);
    expect(questions[0]!.options).toHaveLength(6);
    // A rendered card replaces the marker; a refused one used to leave it in the text.
    expect(events.filter((e) => e.type === 'text').some((e) => String(e.text).includes('CEZ:ASK'))).toBe(false);
  }, 30_000);

  it('a markerless turn-end raises no ask.requested', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'just do the thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(readEvents(record.id).some((e) => e.type === 'ask.requested')).toBe(false);
  }, 30_000);

  it('a malformed CEZ:ASK degrades gracefully: parks waiting, no ask card', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask-bad choose', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const parked = store.getRun(record.id);
    expect(parked?.status).toBe('waiting'); // still parks — never worse than the prose fallback
    expect(parked?.activity).toBeUndefined();
    const events = readEvents(record.id);
    expect(events.some((e) => e.type === 'ask.requested')).toBe(false);
    const rejections = events.filter((e) => e.type === 'note' && String(e.message).includes('not valid JSON'));
    expect(rejections).toHaveLength(1);
    // The question was lost outright — the note must not render as the dimmest
    // line in the thread (#936). Nothing else pins this field on the wire.
    expect(rejections[0]!.tone).toBe('danger');
  }, 30_000);

  // Regression (blank-question bug): valid JSON that fails the ask schema used
  // to be STRIPPED from the v1 text while emitting no ask.requested — the
  // question vanished from the transcript entirely. It must leave readable text
  // behind (never the raw `CEZ:ASK` JSON) and still park the run `waiting`.
  it('a schema-invalid CEZ:ASK leaves readable text, not its JSON — no card will ever render it', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask-invalid choose', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const events = readEvents(record.id);
    expect(events.some((e) => e.type === 'ask.requested')).toBe(false);
    const rejections = events.filter((e) => e.type === 'note' && String(e.message).includes('failed validation'));
    expect(rejections).toHaveLength(1);
    expect(rejections[0]!.tone).toBe('danger'); // see the malformed case above
    const assistantText = events.filter((e) => e.type === 'text').map((e) => String(e.text));
    expect(assistantText.some((text) => text.includes('CEZ:ASK'))).toBe(false);
    expect(assistantText.some((text) => text.includes('The question card could not be shown.'))).toBe(true);
  }, 30_000);

  it('a CEZ:ASK mentioned mid-sentence adds no warning and keeps its text (#2586)', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask-prose choose', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const events = readEvents(record.id);
    expect(events.some((e) => e.type === 'note' && String(e.message).includes('structured question'))).toBe(false);
    const assistantText = events.filter((e) => e.type === 'text').map((e) => String(e.text));
    expect(assistantText.some((text) => text.includes('I wrote CEZ:ASK {"questions":[]} by mistake'))).toBe(true);
  }, 30_000);

  // Review of #2616: a task run used to raise only the last stacked card, and a broken middle
  // line or a `CEZ:ASK` inside a question's own text lost the cards above it.
  it('stacked CEZ:ASK lines raise one card with every question; a broken line is stripped and noted', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask-stack choose', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    const events = readEvents(record.id);
    const asks = events.filter((e) => e.type === 'ask.requested');
    expect(asks).toHaveLength(1);
    expect((asks[0]!.questions as Array<{ question: string }>).map((q) => q.question)).toEqual([
      'Ship the scope fix? It says CEZ:ASK in passing.',
      'Update the docs too?',
    ]);
    expect(events.filter((e) => e.type === 'note' && String(e.message).includes('not valid JSON'))).toHaveLength(1);
    const assistantText = events.filter((e) => e.type === 'text').map((e) => String(e.text)).join('\n');
    expect(assistantText).not.toContain('CEZ:ASK');
    expect(assistantText).not.toContain('"questions"');
  }, 30_000);

  // #936 — a payload one closing brace short used to die at `JSON.parse` and
  // throw away a fully-formed card: no chips, the raw JSON left in the
  // transcript, and a dim note where the question should have been. The closer
  // repair recovers the card; the recovery is audited with its own note, and
  // the raw marker (which ends on `]`) is stripped along with it.
  it('a CEZ:ASK missing its final brace still renders one card, notes the recovery, and strips the marker', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'mock:ask-truncated choose', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(store.getRun(record.id)?.status).toBe('waiting');
    const events = readEvents(record.id);
    const asks = events.filter((e) => e.type === 'ask.requested');
    expect(asks).toHaveLength(1);
    const questions = asks[0]!.questions as Array<{ header: string; options: unknown[] }>;
    expect(questions[0]!.header).toBe('Lint scope');
    expect(questions[0]!.options).toHaveLength(3);
    expect(store.getRun(record.id)?.attentionRequest?.requestId).toBe(asks[0]!.requestId);
    const recoveries = events.filter(
      (e) => e.type === 'note' && String(e.message).includes('recovered from an unbalanced'),
    );
    expect(recoveries).toHaveLength(1);
    // The raw payload is stripped along with the card, so this note is the only
    // trace of the repair — it must not whisper (#936).
    expect(recoveries[0]!.tone).toBe('danger');
    expect(events.some((e) => e.type === 'note' && String(e.message).includes('ignored'))).toBe(false);
    expect(events.filter((e) => e.type === 'text').some((e) => String(e.text).includes('CEZ:ASK'))).toBe(false);
  }, 30_000);

  // The same recovery on the OTHER turn-end handler. `runContinuation`'s is
  // hand-duplicated from `runAgentStep`'s — AGENTS.md's standing warning that a
  // lifecycle change applied to one of them ships half a fix. Both now route
  // through `resolveAskTurn`; this pins that they stay indistinguishable.
  it('recovers a truncated CEZ:ASK on a continuation turn identically', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'do the first thing', worktree: false });
    currentId = record.id;
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(manager.finish(record.id)).toBe(true); // continueRun only accepts a terminal run
    await waitFor(record.id, (r) => ['done', 'review'].includes(r?.status ?? ''));
    expect(manager.continueRun(record.id, { text: 'mock:ask-truncated choose' })).toEqual({ ok: true });
    await waitFor(record.id, (r) => r?.status === 'waiting');

    const events = readEvents(record.id);
    const asks = events.filter((e) => e.type === 'ask.requested');
    expect(asks).toHaveLength(1); // the first turn carried no marker
    const questions = asks[0]!.questions as Array<{ header: string; options: unknown[] }>;
    expect(questions[0]!.header).toBe('Lint scope');
    expect(questions[0]!.options).toHaveLength(3);
    expect(store.getRun(record.id)?.attentionRequest?.requestId).toBe(asks[0]!.requestId);
    const recoveries = events.filter(
      (e) => e.type === 'note' && String(e.message).includes('recovered from an unbalanced'),
    );
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]!.tone).toBe('danger');
    expect(String(recoveries[0]!.stepId)).toMatch(/^continue-/); // the continuation handler, not the step one
    expect(events.some((e) => e.type === 'note' && String(e.message).includes('ignored'))).toBe(false);
    expect(events.filter((e) => e.type === 'text').some((e) => String(e.text).includes('CEZ:ASK'))).toBe(false);
  }, 40_000);
});

/**
 * #917 — restart recovery over a run parked mid-workflow on a `CEZ:ASK`.
 *
 * A run-level `waiting` used to mean one thing, "the final interactive step is
 * open for follow-ups", where marking the open step done and settling as a
 * success is exactly right. A mid-workflow park widens that meaning: the later
 * steps are still `pending`, so the same settlement would badge a workflow that
 * stopped at its first question as a finished one. `askParked` is the durable
 * signal that tells the two apart, since the in-memory park dies with the
 * process. No spawning here — a workspace capped at 0 keeps the queue frozen.
 */
describe('recover() over a mid-workflow ask park (#917)', () => {
  let repoRoot: string;
  let store: RunStore;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-917-recover-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /** A two-step run persisted exactly as a park leaves it on disk. */
  const parkedRun = (askParked: boolean): string => {
    const { id } = store.createRun({
      title: 't',
      workflow: 'implement-verify',
      task: 'mock:ask choose a path',
      steps: [
        { id: 'implement', name: 'Implement', kind: 'agent' },
        { id: 'verify', name: 'Verify', kind: 'check' },
      ],
    });
    store.updateStep(id, 'implement', { status: 'waiting' });
    store.updateRun(id, { status: 'waiting', currentStepId: 'implement', askParked: askParked || undefined });
    return id;
  };

  const recover = async (against: RunStore = store) => {
    const manager = new RunManager(against, repoRoot, {
      semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 0 } }),
    });
    await manager.recover();
    manager.dispose(); // see DISPOSE at the top of this file
  };

  it('does not report the interrupted workflow as a successful run', async () => {
    const id = parkedRun(true);
    await recover();

    const recovered = store.getRun(id);
    expect(recovered?.status).toBe('failed');
    expect(recovered?.error).toContain('waiting for an answer');
    // The check never ran, and recovery must not pretend otherwise.
    expect(recovered?.steps.map((s) => s.status)).toEqual(['failed', 'pending']);
    expect(recovered?.askParked).toBeUndefined();
    // A restart does not answer the question: the task keeps reading as "needs you".
    expect(recovered?.awaitingAnswerSince).toEqual(recovered?.finishedAt);
  });

  /**
   * The same thing across the process boundary the field exists for. The case
   * above recovers against the SAME in-memory store that wrote the park, so
   * `reconcileLoadedRun` — the one function that could retire `askParked` on the
   * way back in — never runs on it. A real restart re-reads `runs.json` from
   * disk, so that is what this drives: flush, reopen with `keepLive: true` (what
   * the server does), and only then recover.
   */
  it('reads the park back off disk and still does not report success', async () => {
    const id = parkedRun(true);
    store.flush();

    const raw = JSON.parse(readFileSync(join(repoRoot, '.ai/cezar/runs.json'), 'utf8')) as Array<
      Record<string, unknown>
    >;
    expect(raw.find((r) => r.id === id)).toHaveProperty('askParked', true);

    const reopened = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
    expect(reopened.getRun(id)?.askParked).toBe(true); // survived reconcileLoadedRun
    await recover(reopened);

    const recovered = reopened.getRun(id);
    expect(recovered?.status).toBe('failed');
    expect(recovered?.error).toContain('waiting for an answer');
    expect(recovered?.steps.map((s) => s.status)).toEqual(['failed', 'pending']);
  });

  /** The control: the same `waiting` WITHOUT the park marker is the pre-#917
   *  meaning — a finished interactive session — and still settles as success. */
  it('still settles an ordinary waiting run as a success', async () => {
    const id = parkedRun(false);
    await recover();

    const recovered = store.getRun(id);
    expect(recovered?.status).toBe('done');
    expect(recovered?.steps.map((s) => s.status)).toEqual(['done', 'pending']);
    expect(recovered?.awaitingAnswerSince).toBeUndefined();
  });

  /** Records written before #917 have no `askParked` key at all — they must keep
   *  reading as the interactive park they were, not drop out of `runs.json`. */
  it('reads a pre-#917 record with no askParked key unchanged', () => {
    const id = parkedRun(false);
    store.flush();
    const raw = JSON.parse(readFileSync(join(repoRoot, '.ai/cezar/runs.json'), 'utf8')) as Array<
      Record<string, unknown>
    >;
    expect(raw.find((r) => r.id === id)).not.toHaveProperty('askParked');
    expect(RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true }).getRun(id)?.status).toBe('waiting');
  });
});

/**
 * #472 — `persistAttachment` must work with no `ActiveRun`, because a queued run has
 * none. The counter moved to `RunManager.queuedImageSeq`, seeded from the highest
 * numeric suffix on disk rather than the file count.
 */
describe('RunManager.persistAttachment without a session (#472)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const PNG = Buffer.from('fake-png-bytes').toString('base64');

  type PersistFn = (
    runId: string,
    mediaType: string,
    data: string,
    namePrefix?: string,
  ) => { name: string; url: string; path: string } | null;
  const persist = (id: string, prefix?: string) =>
    (manager as unknown as { persistAttachment: PersistFn }).persistAttachment(id, 'image/png', PNG, prefix);
  const imagesDir = (id: string) => join(repoRoot, '.ai/cezar', 'runs', `${id}-images`);

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-persist-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    manager.dispose(); // see DISPOSE at the top of this file
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('persists two attachments with no ActiveRun and gives them distinct names', () => {
    const first = persist('run-a', 'pasted');
    const second = persist('run-a', 'pasted');
    expect(first?.name).toBe('pasted-1.png');
    expect(second?.name).toBe('pasted-2.png');
    expect(first?.url).toBe('/api/v1/runs/run-a/images/pasted-1.png');
  });

  /** The count-based bug this replaces: one file on disk named `pasted-3.png` is a
   *  count of 1, so a counting seed would issue `pasted-2.png` — a number BELOW a
   *  live one. Seeding from the highest suffix yields 4. */
  it('seeds from the highest existing suffix, not the file count', () => {
    mkdirSync(imagesDir('run-b'), { recursive: true });
    writeFileSync(join(imagesDir('run-b'), 'pasted-3.png'), 'x');
    expect(persist('run-b', 'pasted')?.name).toBe('pasted-4.png');
  });

  /** `screenshot-*` and `pasted-*` share one numbering space. */
  it('shares one numbering space across screenshot- and pasted- prefixes', () => {
    mkdirSync(imagesDir('run-c'), { recursive: true });
    writeFileSync(join(imagesDir('run-c'), 'screenshot-7.png'), 'x');
    expect(persist('run-c', 'pasted')?.name).toBe('pasted-8.png');
  });

  /** A stale seed (in-memory map ahead of/behind disk) must never overwrite: the
   *  exclusive-create flag makes it retry onto the next free suffix. */
  it('retries past a pre-existing file rather than overwriting it', () => {
    mkdirSync(imagesDir('run-d'), { recursive: true });
    // Force a stale counter: the map says 0, but pasted-1 already exists.
    writeFileSync(join(imagesDir('run-d'), 'pasted-1.png'), 'original');
    (manager as unknown as { queuedImageSeq: Map<string, number> }).queuedImageSeq.set('run-d', 0);

    const saved = persist('run-d', 'pasted');
    expect(saved?.name).toBe('pasted-2.png');
    expect(readFileSync(join(imagesDir('run-d'), 'pasted-1.png'), 'utf8')).toBe('original');
  });
});

/**
 * #472 — the queued-stack mutators. Driven against a directly-seeded
 * `pendingJobs` so the mutators are tested independently of scheduling; the real
 * dequeue path is covered end-to-end by the `hydrateQueuedInput` suite.
 */
describe('RunManager queued-stack mutators (#472)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const PNG = Buffer.from('png').toString('base64');

  const WORKFLOW: WorkflowDef = {
    name: '(planned)',
    source: 'built-in',
    steps: [{ id: 'task', name: 'Do the task', prompt: '{{task}}' }],
  };

  const text = (t: string): ContentBlock[] => [{ type: 'text', text: t }];
  const image = (): ContentBlock => ({
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: PNG },
  });

  /** Seed a run that the engine still holds as queued. */
  const seedQueued = (task = 'ship it') => {
    const record = store.createRun({ title: 't', workflow: 'w', task, steps: [] });
    (
      manager as unknown as {
        pendingJobs: Map<string, { workflow: WorkflowDef; input: { task: string } }>;
      }
    ).pendingJobs.set(record.id, { workflow: WORKFLOW, input: { task } });
    return record;
  };
  const dequeue = (id: string) =>
    (manager as unknown as { pendingJobs: Map<string, unknown> }).pendingJobs.delete(id);
  const imagesDir = (id: string) => join(repoRoot, '.ai/cezar', 'runs', `${id}-images`);

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-stack-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    manager.dispose(); // see DISPOSE at the top of this file
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('appends messages in order while queued', () => {
    const r = seedQueued();
    const first = manager.enqueueMessage(r.id, text('also update the changelog'));
    const second = manager.enqueueMessage(r.id, text('and bump the version'));
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(store.getRun(r.id)?.queuedMessages?.map((m) => m.text)).toEqual([
      'also update the changelog',
      'and bump the version',
    ]);
  });

  it('persists attached images and records their URLs', () => {
    const r = seedQueued();
    const msg = manager.enqueueMessage(r.id, [image(), { type: 'text', text: 'like this' }]);
    expect(msg?.images).toEqual([`/api/v1/runs/${r.id}/images/pasted-1.png`]);
    expect(existsSync(join(imagesDir(r.id), 'pasted-1.png'))).toBe(true);
  });

  it('keeps the reasoning effort when a queued run or a usage-limit resume rebuilds its input from the record', () => {
    const r = store.createRun({ title: 'effort', workflow: 'quick-task', task: 'goal', steps: [], runner: 'codex', reasoningEffort: 'high' });
    const internals = manager as unknown as { workflowInput(run: typeof r): { reasoningEffort?: string } };
    expect(internals.workflowInput(r).reasoningEffort).toBe('high');
  });

  it('a restart continuation puts the latest instructions ahead of the original objective', async () => {
    const r = store.createRun({ title: 'changed course', workflow: 'quick-task', task: 'Research only. Do not change product code, push, or open a PR.', steps: [] });
    store.updateRun(r.id, { status: 'queued' });
    // What the session saw: the user's later messages, and an earlier restart's own opening.
    store.appendEvent(r.id, { type: 'user-message', text: 'Good findings. Now implement the fix.' });
    store.appendEvent(r.id, { type: 'user-message', text: 'The cezar process restarted while you were working on this task. Read the handoff file (CEZ_HANDOFF_FILE) to recover context, then continue the task from where you left off.\n\nThe task:\n\nResearch only.' });
    store.appendEvent(r.id, { type: 'user-message', text: 'Then open a ready-for-review PR.' });
    const internals = manager as unknown as {
      hydrateQueuedContinuation(runId: string, continuation: { stepId: string; sessionId: string | undefined; backend: 'claude'; prompt: string; images: ContentBlock[] }): { prompt: string };
    };
    const { prompt } = internals.hydrateQueuedContinuation(r.id, { stepId: 'continue-1', sessionId: 's', backend: 'claude', prompt: 'restart recovery', images: [] });

    expect(prompt).not.toContain('Current task');
    const original = prompt.indexOf('Research only.');
    const implement = prompt.indexOf('Good findings. Now implement the fix.');
    const pr = prompt.indexOf('Then open a ready-for-review PR.');
    expect(original).toBeGreaterThan(-1);
    expect(implement).toBeGreaterThan(original);
    expect(pr).toBeGreaterThan(implement);
    expect(prompt).toContain('the later instructions below replace it wherever they differ');
    expect(prompt).toContain('the last one is the latest you were following');
    // cezar's own restart opening is not an instruction.
    expect(prompt.match(/cezar process restarted/g)).toBeNull();
  });

  it('hydrates edits and stacked messages into a queued restart continuation', async () => {
    const r = store.createRun({
      title: 'interrupted task',
      workflow: 'quick-task',
      task: 'original recovery goal',
      steps: [],
    });
    store.updateRun(r.id, { status: 'queued' });

    type PendingContinuation = {
      stepId: string;
      sessionId: string | undefined;
      backend: 'claude';
      prompt: string;
      images: ContentBlock[];
    };
    const internals = manager as unknown as {
      pendingContinuations: Map<string, PendingContinuation>;
      queue: string[];
      pump(): Promise<void>;
      runContinuation(
        runId: string,
        stepId: string,
        sessionId: string | undefined,
        backend: 'claude',
        prompt: string,
        images: ContentBlock[],
        persistedImages: ContentBlock[],
        persistedAttachments: Array<{ name: string; url: string; path: string }>,
      ): Promise<void>;
    };
    internals.pendingContinuations.set(r.id, {
      stepId: 'continue-1',
      sessionId: 'session-interrupted',
      backend: 'claude',
      prompt: 'restart recovery',
      images: [],
    });
    internals.queue.push(r.id);

    expect(manager.editTask(r.id, 'amended recovery goal')).toBe(true);
    expect(
      manager.enqueueMessage(r.id, [image(), { type: 'text', text: 'also verify the queue' }]),
    ).not.toBeNull();

    let delivered:
      | {
          prompt: string;
          images: ContentBlock[];
          persistedImages: ContentBlock[];
          persistedAttachments: Array<{ name: string; url: string; path: string }>;
        }
      | undefined;
    internals.runContinuation = async (
      _runId,
      _stepId,
      _sessionId,
      _backend,
      prompt,
      images,
      persistedImages,
      persistedAttachments,
    ) => {
      delivered = { prompt, images, persistedImages, persistedAttachments };
    };
    await internals.pump();

    expect(delivered?.prompt).toBe(
      'restart recovery\n\n' +
        'The task as first given — the later instructions below replace it wherever they differ:\n\namended recovery goal\n\n' +
        'Sent while the task was stopped, oldest first — these are the newest instructions and win over everything above:\n\nalso verify the queue',
    );
    expect(delivered?.images).toEqual([]);
    expect(delivered?.persistedImages).toEqual([image()]);
    expect(delivered?.persistedAttachments).toEqual([
      {
        name: 'pasted-1.png',
        url: `/api/v1/runs/${r.id}/images/pasted-1.png`,
        path: join(imagesDir(r.id), 'pasted-1.png'),
      },
    ]);
    expect(readdirSync(imagesDir(r.id))).toEqual(['pasted-1.png']);
    expect(internals.pendingContinuations.has(r.id)).toBe(false);
    expect(manager.editTask(r.id, 'too late')).toBe(false);
  });

  it('refuses every mutation once the run has been dequeued', () => {
    const r = seedQueued();
    const msg = manager.enqueueMessage(r.id, text('while queued'))!;
    dequeue(r.id);

    expect(manager.enqueueMessage(r.id, text('too late'))).toBeNull();
    expect(manager.editQueuedMessage(r.id, msg.id, { text: 'too late' })).toBeNull();
    expect(manager.removeQueuedMessage(r.id, msg.id)).toBe(false);
    expect(manager.editTask(r.id, 'too late')).toBe(false);
    // …and the stack is untouched by the refused calls.
    expect(store.getRun(r.id)?.queuedMessages?.map((m) => m.text)).toEqual(['while queued']);
  });

  it('edits a message in place, keeping its id and createdAt', () => {
    const r = seedQueued();
    const msg = manager.enqueueMessage(r.id, text('typo here'))!;
    const edited = manager.editQueuedMessage(r.id, msg.id, { text: 'fixed now' })!;
    expect(edited.id).toBe(msg.id);
    expect(edited.createdAt).toBe(msg.createdAt);
    expect(store.getRun(r.id)?.queuedMessages).toEqual([edited]);
  });

  it('keeps existing attachments when an edit only changes the text', () => {
    const r = seedQueued();
    const msg = manager.enqueueMessage(r.id, [image(), { type: 'text', text: 'typo' }])!;
    const file = join(imagesDir(r.id), 'pasted-1.png');

    const edited = manager.editQueuedMessage(r.id, msg.id, { text: 'fixed' })!;

    expect(edited.images).toEqual(msg.images);
    expect(existsSync(file)).toBe(true);
  });

  it('returns null when the message id is unknown', () => {
    const r = seedQueued();
    expect(manager.editQueuedMessage(r.id, 'nope', { text: 'x' })).toBeNull();
    expect(manager.removeQueuedMessage(r.id, 'nope')).toBe(false);
  });

  it('removes a message and unlinks its orphaned images', () => {
    const r = seedQueued();
    const msg = manager.enqueueMessage(r.id, [image()])!;
    const file = join(imagesDir(r.id), 'pasted-1.png');
    expect(existsSync(file)).toBe(true);

    expect(manager.removeQueuedMessage(r.id, msg.id)).toBe(true);
    expect(store.getRun(r.id)?.queuedMessages).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });

  /** Never delete a file another entry still points at. */
  it('keeps an image that a surviving message still references', () => {
    const r = seedQueued();
    const first = manager.enqueueMessage(r.id, [image()])!;
    const shared = first.images![0]!;
    // A second entry deliberately pointing at the same file.
    const second = manager.enqueueMessage(r.id, text('see above'))!;
    store.updateRun(r.id, {
      queuedMessages: store
        .getRun(r.id)!
        .queuedMessages!.map((m) => (m.id === second.id ? { ...m, images: [shared] } : m)),
    });

    manager.removeQueuedMessage(r.id, first.id);
    expect(existsSync(join(imagesDir(r.id), 'pasted-1.png'))).toBe(true);
  });

  /** Same rule against the initial prompt's own attachments. */
  it('keeps an image still referenced by taskImages', () => {
    const r = seedQueued();
    const msg = manager.enqueueMessage(r.id, [image()])!;
    store.updateRun(r.id, { taskImages: [msg.images![0]!] });

    manager.removeQueuedMessage(r.id, msg.id);
    expect(existsSync(join(imagesDir(r.id), 'pasted-1.png'))).toBe(true);
  });

  it('edits the task and re-derives the heuristic title and refs', () => {
    const r = seedQueued('fix the thing');
    expect(manager.editTask(r.id, 'fix the login bug in issue #123')).toBe(true);
    const updated = store.getRun(r.id)!;
    expect(updated.task).toBe('fix the login bug in issue #123');
    expect(updated.title).not.toBe('t');
    expect(updated.issueNumber).toBe(123);
  });

  /** Hand-edited titles always win (#389). */
  it('leaves a user-owned title alone when the task is edited', () => {
    const r = seedQueued('fix the thing');
    store.updateRun(r.id, { titleSummary: 'My own title', titleOrigin: 'user' });
    manager.editTask(r.id, 'completely different task now');
    expect(store.getRun(r.id)?.titleSummary).toBe('My own title');
    expect(store.getRun(r.id)?.title).toBe('t');
  });

  it('defers a message only while the run is starting up', () => {
    const r = seedQueued();
    const starting = (manager as unknown as { starting: Set<string> }).starting;

    // Not starting yet → the ladder falls through to 409.
    expect(manager.deferMessage(r.id, text('nope'))).toBe(false);

    starting.add(r.id);
    expect(manager.deferMessage(r.id, text('buffer me'))).toBe(true);
    expect(
      (manager as unknown as { deferredMessages: Map<string, ContentBlock[][]> }).deferredMessages.get(
        r.id,
      ),
    ).toHaveLength(1);
  });

  /**
   * The sub-window that `starting` alone misses: `execute()` drops the run from
   * `starting` as soon as it builds the ActiveRun, seconds before the backend is
   * spawned. A message arriving there must still buffer, not 409.
   */
  it('still defers after `starting` is cleared but before the session opens', () => {
    const r = seedQueued();
    (manager as unknown as { active: Map<string, unknown> }).active.set(r.id, {
      cancelled: false,
      sessionEverOpened: undefined,
    });
    expect(manager.deferMessage(r.id, text('mid-spawn'))).toBe(true);
  });

  /**
   * Review fix: `flushDeferred` used to drop its buffer before sending, so a message the
   * session refused was silently lost — precisely the failure `deferMessage` exists to
   * prevent. Anything unsent must stay buffered for the next session that opens.
   */
  it('re-buffers a deferred message the session refuses, instead of dropping it', () => {
    const r = seedQueued();
    const starting = (manager as unknown as { starting: Set<string> }).starting;
    const buffer = (manager as unknown as { deferredMessages: Map<string, ContentBlock[][]> })
      .deferredMessages;

    starting.add(r.id);
    manager.deferMessage(r.id, text('buffer me'));
    expect(buffer.get(r.id)).toHaveLength(1);

    // Flush with no open session — `sendMessage` refuses.
    ;(manager as unknown as { flushDeferred(id: string): void }).flushDeferred(r.id);
    expect(buffer.get(r.id)).toHaveLength(1);

    // Now a session that accepts it: the buffer drains.
    const delivered: ContentBlock[][] = [];
    (manager as unknown as { sendMessage(id: string, c: ContentBlock[]): boolean }).sendMessage = (
      _id,
      content,
    ) => {
      delivered.push(content);
      return true;
    };
    ;(manager as unknown as { flushDeferred(id: string): void }).flushDeferred(r.id);
    expect(delivered).toHaveLength(1);
    expect(buffer.has(r.id)).toBe(false);
  });

  /** A live owner between sessions defers (1408d7cb); an open session or a cancelled owner does not. */
  it('defers across a session gap, never past an open session or a cancel', () => {
    const r = seedQueued();
    const active = (manager as unknown as { active: Map<string, unknown> }).active;
    active.set(r.id, { cancelled: false, sessionEverOpened: true });
    expect(manager.deferMessage(r.id, text('between steps'))).toBe(true);
    active.set(r.id, { cancelled: false, sessionEverOpened: true, session: { open: true } });
    expect(manager.deferMessage(r.id, text('live'))).toBe(false);
    active.set(r.id, { cancelled: true, sessionEverOpened: true });
    expect(manager.deferMessage(r.id, text('too late'))).toBe(false);
  });
});

/**
 * #472 — `hydrateQueuedInput`. The seam that makes the RECORD the single source
 * of truth for a queued run's prompt, and the guards that keep it from
 * compounding on restart.
 */
describe('RunManager.hydrateQueuedInput (#472)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;

  type Hydrate = (runId: string, input: { task: string }) => {
    task: string;
    images?: ContentBlock[];
    stackedImages?: ContentBlock[];
  };
  const hydrate = (id: string, task: string) =>
    (manager as unknown as { hydrateQueuedInput: Hydrate }).hydrateQueuedInput(id, { task });

  const stack = (id: string, ...messages: Array<{ text: string; images?: string[] }>) =>
    store.updateRun(id, {
      queuedMessages: messages.map((m, i) => ({
        id: `m${i}`,
        text: m.text,
        ...(m.images ? { images: m.images } : {}),
        createdAt: `2026-07-21T10:0${i}:00.000Z`,
      })),
    });

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-hydrate-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    manager.dispose(); // see DISPOSE at the top of this file
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('folds the task and every stacked message, in order, blank-line joined', () => {
    const r = store.createRun({ title: 't', workflow: 'w', task: 'build the thing', steps: [] });
    stack(r.id, { text: 'also update the changelog' }, { text: 'and bump the version' });

    expect(hydrate(r.id, r.task).task).toBe(
      'build the thing\n\nalso update the changelog\n\nand bump the version',
    );
  });

  it('leaves the input untouched when nothing is stacked', () => {
    const r = store.createRun({ title: 't', workflow: 'w', task: 'build the thing', steps: [] });
    expect(hydrate(r.id, r.task).task).toBe('build the thing');
  });

  /**
   * The compounding guard. Hydration composes from `run.task` + the stack and
   * never writes the folded string back, so a restart cannot re-append. Without
   * this rule every recovery would grow the prompt without bound.
   */
  it('never writes the folded prompt back to the record, and is idempotent', () => {
    const r = store.createRun({ title: 't', workflow: 'w', task: 'build the thing', steps: [] });
    stack(r.id, { text: 'also update the changelog' });

    const once = hydrate(r.id, r.task).task;
    const twice = hydrate(r.id, r.task).task;
    const thrice = hydrate(r.id, hydrate(r.id, r.task).task).task;

    expect(twice).toBe(once);
    // Even feeding an already-folded string back in yields the same result —
    // the helper reads `run.task`, not whatever `input.task` happens to hold.
    expect(thrice).toBe(once);
    // …and the record itself is byte-identical to what the user typed.
    expect(store.getRun(r.id)?.task).toBe('build the thing');
    expect(store.getRun(r.id)?.queuedMessages).toHaveLength(1);
  });

  it('re-encodes stacked attachments from disk into stackedImages', () => {
    const r = store.createRun({ title: 't', workflow: 'w', task: 'look at this', steps: [] });
    const dir = join(repoRoot, '.ai/cezar', 'runs', `${r.id}-images`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'pasted-1.png'), 'the-bytes');
    stack(r.id, { text: 'see the mock', images: [`/api/v1/runs/${r.id}/images/pasted-1.png`] });

    const images = hydrate(r.id, r.task).stackedImages;
    expect(images).toHaveLength(1);
    expect(images?.[0]).toMatchObject({
      type: 'image',
      source: { media_type: 'image/png', data: Buffer.from('the-bytes').toString('base64') },
    });
  });

  it('re-encodes initial task images from disk after a queued-run restart (#612)', () => {
    const r = store.createRun({ title: 't', workflow: 'w', task: 'look at this', steps: [] });
    const dir = join(repoRoot, '.ai/cezar', 'runs', `${r.id}-images`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'pasted-1.png'), 'the-task-bytes');
    store.updateRun(r.id, { taskImages: [`/api/v1/runs/${r.id}/images/pasted-1.png`] });

    expect(hydrate(r.id, r.task).images).toEqual([
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/png',
          data: Buffer.from('the-task-bytes').toString('base64'),
        },
      },
    ]);
  });

  /**
   * #950 — the re-read branches on the NAME, not on the list. A `.pdf` sitting in the same
   * `images` list as a screenshot must come back as a path only: re-encoding it into a base64
   * image block would compose a message no backend can accept, and would put the whole document
   * into the prompt on the one path (restart) where nobody is watching.
   */
  it('never re-encodes a non-image attachment into an image block on restart', () => {
    const r = store.createRun({ title: 't', workflow: 'w', task: 'read the brief', steps: [] });
    const dir = join(repoRoot, '.ai/cezar', 'runs', `${r.id}-images`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'pasted-1.png'), 'the-task-bytes');
    writeFileSync(join(dir, 'pasted-2.pdf'), '%PDF-1.4 the-document-bytes');
    store.updateRun(r.id, {
      taskImages: [
        `/api/v1/runs/${r.id}/images/pasted-1.png`,
        `/api/v1/runs/${r.id}/images/pasted-2.pdf`,
      ],
    });

    const images = hydrate(r.id, r.task).images;
    expect(images).toHaveLength(1);
    expect(images?.[0]).toMatchObject({ type: 'image', source: { media_type: 'image/png' } });
    expect(JSON.stringify(images)).not.toContain(Buffer.from('%PDF-1.4 the-document-bytes').toString('base64'));
  });

  /** Degrade, never fail the boot (AGENTS.md). */
  it('skips an unreadable attachment, notes it, and still starts', () => {
    const r = store.createRun({ title: 't', workflow: 'w', task: 'look at this', steps: [] });
    stack(r.id, { text: 'see the mock', images: [`/api/v1/runs/${r.id}/images/gone-1.png`] });

    const hydrated = hydrate(r.id, r.task);
    expect(hydrated.task).toBe('look at this\n\nsee the mock');
    expect(hydrated.stackedImages).toBeUndefined();
    expect(store.readEvents(r.id).some((e) => e.type === 'note' && String(e.message).includes('gone-1.png'))).toBe(true);
  });

  /** A file has no bytes to fail on — it is only ever `stat`ed — so it needs its own case: a
   *  deleted `.md` must be dropped and noted, not handed to the agent as a path to nothing. */
  it('notes a non-image attachment whose file is gone instead of naming a dead path', () => {
    const r = store.createRun({ title: 't', workflow: 'w', task: 'read the brief', steps: [] });
    stack(r.id, { text: 'see the brief', images: [`/api/v1/runs/${r.id}/images/pasted-7.md`] });

    const hydrated = hydrate(r.id, r.task);
    expect(hydrated.stackedImages).toBeUndefined();
    expect(store.readEvents(r.id).some((e) => e.type === 'note' && String(e.message).includes('pasted-7.md'))).toBe(true);
  });
});

/**
 * #472 end-to-end: the amended prompt must actually reach the backend. This is
 * the regression the whole feature turns on — an edit that "works" in the UI but
 * never reaches the agent. `maxParallel: 1` holds the second run in the queue
 * long enough to stack onto it.
 */
describe('queued stacking reaches the backend (#472)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const savedEnv: Record<string, string | undefined> = {};

  const WORKFLOW: WorkflowDef = {
    name: '(planned)',
    source: 'built-in',
    steps: [{ id: 'task', name: 'Do the task', prompt: '{{task}}' }],
  };

  beforeAll(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-472-e2e-'));
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    // One slot, so the second run demonstrably waits in the queue.
    writeFileSync(join(repoRoot, '.ai/cezar', 'config.json'), JSON.stringify({ maxParallel: 1 }));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterAll(() => {
    manager.dispose(); // see DISPOSE at the top of this file
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    // A settling dry-run session may still write under `.ai/cezar` under full-suite load (ENOTEMPTY).
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('delivers the task plus every stacked message, with the edit applied', async () => {
    const first = manager.startRun(WORKFLOW, { task: 'mock:done occupy the slot', worktree: false });
    const second = manager.startRun(WORKFLOW, { task: 'mock:done original prompt', worktree: false });

    // The second run is holding in the queue — amend it there.
    expect(store.getRun(second.id)?.status).toBe('queued');
    const typo = manager.enqueueMessage(second.id, [{ type: 'text', text: 'STACKEDONE with a typo' }]);
    expect(typo).not.toBeNull();
    manager.enqueueMessage(second.id, [{ type: 'text', text: 'STACKEDTWO' }]);
    // …and fix the first one before it starts.
    manager.editQueuedMessage(second.id, typo!.id, { text: 'STACKEDONE corrected' });

    const terminal = new Set(['done', 'review', 'failed', 'cancelled']);
    const deadline = Date.now() + 40_000;
    while (!terminal.has(store.getRun(second.id)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error('queued run did not finish in time');
      await new Promise((r) => setTimeout(r, 100));
    }

    // The mock records the head of each session's userText, one line per spawned
    // session. The second run's line must carry the folded prompt.
    const notes = readFileSync(join(repoRoot, 'notes.md'), 'utf8').trim().split('\n');
    const line = notes.find((n) => n.includes('original prompt'));
    expect(line).toBeDefined();
    expect(line).toContain('STACKEDONE corrected');
    expect(line).toContain('STACKEDTWO');
    // The typo never reached the backend.
    expect(line).not.toContain('with a typo');
    // Order is preserved: task, then the stack.
    expect(line!.indexOf('original prompt')).toBeLessThan(line!.indexOf('STACKEDONE corrected'));
    expect(line!.indexOf('STACKEDONE corrected')).toBeLessThan(line!.indexOf('STACKEDTWO'));

    // And the record still holds the two parts separately — never the folded string.
    expect(store.getRun(second.id)?.task).toBe('mock:done original prompt');
    expect(store.getRun(second.id)?.queuedMessages).toHaveLength(2);
  }, 60_000);
});

/**
 * #472 — the restart path. `recover()` rebuilds a queued run's input through the
 * same helper `pump()` uses, so the stack survives a restart; and because
 * hydration always composes from `run.task`, it lands exactly once no matter how
 * many times the process restarts.
 */
describe('recover() carries the queued stack exactly once (#472)', () => {
  let repoRoot: string;
  let store: RunStore;

  const WORKFLOW = {
    name: '(planned)',
    source: 'built-in' as const,
    steps: [{ id: 'task', name: 'Do the task', prompt: '{{task}}' }],
  };

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-recover-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('folds once across repeated recoveries', async () => {
    const r = store.createRun({ title: 't', workflow: '(planned)', task: 'the original task', steps: [] });
    store.updateRun(r.id, {
      status: 'queued',
      workflowDef: WORKFLOW,
      queuedMessages: [
        { id: 'm1', text: 'the stacked bit', createdAt: '2026-07-21T10:00:00.000Z' },
      ],
    });

    const expected = 'the original task\n\nthe stacked bit';
    const jobsOf = (m: RunManager) =>
      (m as unknown as { pendingJobs: Map<string, { input: { task: string } }> }).pendingJobs;

    // Two successive restarts, each re-adopting the same record.
    for (let restart = 0; restart < 2; restart += 1) {
      const manager = new RunManager(store, repoRoot);
      // Keep the run parked in the queue: recover() pushes and pumps, but with the
      // job still pending we can read exactly what it rebuilt.
      await manager.recover();
      expect(jobsOf(manager).get(r.id)?.input.task).toBe(expected);
      // The record is never rewritten — that is what stops the compounding.
      expect(store.getRun(r.id)?.task).toBe('the original task');
    }
  });
});

describe('native Codex requestUserInput parks and resumes the run (#565)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let runId: string | undefined;
  const savedDryRun = process.env.CEZ_DRY_RUN;
  const savedCodexBin = process.env.CEZ_CODEX_BIN;
  const workflow: WorkflowDef = {
    name: 'quick-task', source: 'built-in', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
  };

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-565-'));
    delete process.env.CEZ_DRY_RUN;
    // Resolved from this file, not the cwd: the fixture is a sibling of the source under test,
    // so the path holds wherever vitest is invoked from and survives the tree moving.
    process.env.CEZ_CODEX_BIN = join(import.meta.dirname, '../core/__fixtures__/codex/mock-codex-app-server.mjs');
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    if (runId) manager.cancel(runId);
    manager.dispose(); // see DISPOSE at the top of this file — after the cancel it enables
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN; else process.env.CEZ_DRY_RUN = savedDryRun;
    if (savedCodexBin === undefined) delete process.env.CEZ_CODEX_BIN; else process.env.CEZ_CODEX_BIN = savedCodexBin;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const waitFor = async (predicate: () => boolean, ms = 15_000) => {
    const deadline = Date.now() + ms;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  it('persists the ask, parks immediately, then routes the answer to the pending RPC', async () => {
    const record = manager.startRun(workflow, {
      task: 'mock:native-codex-ask choose a library', runner: 'codex', worktree: false,
    });
    runId = record.id;
    await waitFor(() => store.getRun(record.id)?.status === 'waiting');
    const eventsPath = join(repoRoot, '.ai/cezar/runs', `${record.id}.ndjson`);
    expect(readFileSync(eventsPath, 'utf8')).toContain('"type":"ask.requested"');
    expect(store.getRun(record.id)?.attentionRequest?.questions.length).toBeGreaterThan(0);
    expect(manager.sendMessage(record.id, [{ type: 'text', text: 'Library: Vitest' }])).toBe(true);
    await waitFor(() => readFileSync(eventsPath, 'utf8').includes('"type":"turn-end"'));
    expect(store.getRun(record.id)?.status).toBe('waiting');
    expect(store.getRun(record.id)?.attentionRequest).toBeUndefined();
  }, 30_000);
});

/**
 * #955 — a Codex turn that ended ONLY because the app-server compacted its own context is
 * not the user being handed the next action. Before this, both turn-end handlers read it as
 * one: a long Luna task hit `Compacted context`, was parked under **Needs you** mid-work,
 * and a "Continue" that the app-server then refused left the run reading as `running`
 * forever, because `sendMessage` had already answered `true`.
 *
 * Driven end to end through the real Codex runner against the mock app-server (the #565
 * shape), because the whole defect lives in the seam between them. No redacted Luna trace
 * was obtainable, so the fixture is built from the documented wire contract and scripts all
 * three post-compaction follow-up shapes the issue lists as open questions — see the header
 * of `mock-codex-app-server.mjs`.
 */
describe('a context-compaction boundary keeps the run working (#955)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let runId: string | undefined;
  const savedDryRun = process.env.CEZ_DRY_RUN;
  const savedCodexBin = process.env.CEZ_CODEX_BIN;
  const SINGLE_STEP: WorkflowDef = {
    name: 'quick-task', source: 'built-in', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
  };

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-955-'));
    delete process.env.CEZ_DRY_RUN;
    process.env.CEZ_CODEX_BIN = join(import.meta.dirname, '../core/__fixtures__/codex/mock-codex-app-server.mjs');
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    runId = undefined;
  });

  afterEach(async () => {
    const active = manager as unknown as {
      active: Map<string, { session?: { result: Promise<unknown>; interrupt(): void } }>;
    };
    try {
      if (runId) {
        manager.cancel(runId);
        // Cancellation marks the run immediately, but the session's result owns the
        // final event delivery. Await it before removing the fixture so a late `done`
        // cannot append into a vanished store (#1105).
        const session = active.active.get(runId)?.session;
        if (session) await session.result;
      }
    } finally {
      manager.dispose(); // see DISPOSE at the top of this file — after the cancel it enables
      if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN; else process.env.CEZ_DRY_RUN = savedDryRun;
      if (savedCodexBin === undefined) delete process.env.CEZ_CODEX_BIN; else process.env.CEZ_CODEX_BIN = savedCodexBin;
      store.flush();
      rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  const waitFor = async (predicate: () => boolean, ms = 20_000) => {
    const deadline = Date.now() + ms;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  const eventsOf = (id: string) => {
    const path = join(repoRoot, '.ai/cezar/runs', `${id}.ndjson`);
    if (!existsSync(path)) return [] as Array<Record<string, string>>;
    return readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, string>);
  };
  /** How many times cezar continued the run across a compaction boundary. */
  const continuations = (id: string) =>
    eventsOf(id).filter((e) => e.type === 'note' && e.message?.includes('continuing on the same thread')).length;

  const start = (task: string) => {
    const record = manager.startRun(SINGLE_STEP, { task, runner: 'codex', worktree: false });
    runId = record.id;
    return record.id;
  };

  it('stays Working and continues ONCE instead of parking under Needs you', async () => {
    // `-hold` opens the recovered turn and never ends it, so the state under assertion
    // cannot drift out from under the test: the run is mid-turn, which is the whole point.
    const id = start('mock:compaction-hold refactor the parser');
    await waitFor(() => continuations(id) === 1);

    const parked = store.getRun(id);
    expect(parked?.status).toBe('running'); // NOT `waiting` — nothing is being asked of the user
    expect(parked?.activity).toBeUndefined(); // and not a monitor either
    expect(eventsOf(id).some((e) => e.type === 'user-message')).toBe(false); // no fabricated user turn
    expect(continuations(id)).toBe(1);
  }, 40_000);

  it('a successful post-compaction turn finishes the run with no human in the loop', async () => {
    const id = start('mock:compaction refactor the parser');
    await waitFor(() => ['done', 'review'].includes(store.getRun(id)?.status ?? ''));

    expect(continuations(id)).toBe(1); // exactly one, not a loop
    expect(eventsOf(id).some((e) => e.type === 'text' && e.text?.includes('Refactor finished'))).toBe(true);
  }, 40_000);

  it('an ordinary markerless codex turn still parks as waiting', async () => {
    // The control: the park this fix must NOT widen. Same runner, same handler, no boundary.
    const id = start('check the working tree');
    await waitFor(() => store.getRun(id)?.status === 'waiting');
    expect(continuations(id)).toBe(0);
  }, 40_000);

  it('CEZ:DONE before the compaction still closes the session', async () => {
    const id = start('mock:compaction-done wrap it up');
    await waitFor(() => ['done', 'review'].includes(store.getRun(id)?.status ?? ''));
    expect(continuations(id)).toBe(0);
    expect(eventsOf(id).some((e) => e.type === 'lifecycle' && e.message?.includes('goal achieved'))).toBe(true);
  }, 40_000);

  it('CEZ:MONITORING before the compaction still parks as running/monitoring', async () => {
    const id = start('mock:compaction-monitor kicked the build off');
    await waitFor(() => store.getRun(id)?.activity === 'monitoring');
    expect(store.getRun(id)?.status).toBe('running');
    expect(continuations(id)).toBe(0);
  }, 40_000);

  it('CEZ:MONITORING followed by a task-reference line still parks as monitoring (#933)', async () => {
    // The marker reading the monitoring decision uses (trailing `CEZ:PR=` lines stripped) must
    // also be the one that decides the turn spoke — otherwise the boundary continues a monitor.
    const id = start('mock:compaction-monitor-ref kicked the build off');
    await waitFor(() => store.getRun(id)?.activity === 'monitoring');
    expect(store.getRun(id)?.status).toBe('running');
    expect(continuations(id)).toBe(0);
  }, 40_000);

  it('a MALFORMED CEZ:ASK before the compaction still parks, so the question is not buried', async () => {
    // The marker raises no ask card, so nothing downstream would show that a question was
    // asked at all — continuing here would answer it on the user's behalf and lose it.
    const id = start('mock:compaction-badask which database?');
    await waitFor(() => store.getRun(id)?.status === 'waiting');

    expect(continuations(id)).toBe(0);
    expect(
      eventsOf(id).some((e) => e.type === 'note' && e.message?.includes('CEZ:ASK payload is not valid JSON')),
    ).toBe(true);
  }, 40_000);

  it('bounds repeated compaction and then parks for the user', async () => {
    // The spin the bound exists for: every turn ends at a boundary and nothing progresses.
    const id = start('mock:compaction-repeat refactor the parser');
    await waitFor(() => store.getRun(id)?.status === 'waiting');

    expect(continuations(id)).toBe(3); // MAX_COMPACTION_CONTINUES, then it stops
    const capped = eventsOf(id).filter(
      (e) => e.type === 'note' && e.message?.includes('turns in a row with no progress'),
    );
    expect(capped).toHaveLength(1); // said once, not on every later boundary
    expect(capped[0]?.tone).toBe('danger');
  }, 60_000);

  it('a refused post-compaction follow-up fails the run visibly instead of leaving a zombie', async () => {
    const id = start('mock:compaction-reject refactor the parser');
    await waitFor(() => store.getRun(id)?.status === 'failed');

    expect(store.getRun(id)?.error).toContain('busy compacting context');
    expect(eventsOf(id).some((e) => e.type === 'error' && e.message?.includes('busy compacting context'))).toBe(true);
  }, 40_000);

  it('cancellation still wins over a continued turn', async () => {
    const id = start('mock:compaction-hold refactor the parser');
    await waitFor(() => continuations(id) === 1);

    manager.cancel(id);
    await waitFor(() => store.getRun(id)?.status === 'cancelled');
    expect(continuations(id)).toBe(1); // the cancel ends it; no further continuation
  }, 40_000);

  it("a CHILD thread's compaction never continues the parent (#600 holds)", async () => {
    const id = start('mock:child-compaction fan out');
    await waitFor(() => store.getRun(id)?.status === 'waiting');

    // The parent ended on its own message, so the boundary was never the parent's.
    expect(continuations(id)).toBe(0);
    expect(eventsOf(id).some((e) => e.type === 'text' && e.text?.includes('after the sub-agent compacted'))).toBe(true);
  }, 40_000);

  it('applies on the CONTINUATION turn-end too, not just a fresh run', async () => {
    // The half-fix AGENTS.md warns about: `runAgentStep` and `runContinuation` are
    // hand-duplicated, so a fresh run could recover while every Continue kept the bug.
    const id = start('check the working tree');
    await waitFor(() => store.getRun(id)?.status === 'waiting');
    expect(manager.finish(id)).toBe(true);
    await waitFor(() => ['done', 'review'].includes(store.getRun(id)?.status ?? ''));

    expect(manager.continueRun(id, { text: 'mock:compaction-hold keep going' })).toEqual({ ok: true });
    await waitFor(() => continuations(id) === 1);
    expect(store.getRun(id)?.status).toBe('running');
  }, 60_000);
});

/**
 * #811 — registry `/skill` expansion on the CONTINUATION path.
 *
 * `expandRegistrySlashSkill` (#676) reads `state.skills`, which only `execute` ever
 * populated. `runContinuation` builds its OWN `ActiveRun`, so a Reply into a finished
 * run — and every restart recovery, which routes through `continueRun` — expanded
 * against an empty registry and handed the raw `/om-...` to the backend, which answered
 * "Unknown skill". Two seams have to hold: the continuation's opening prompt (the
 * session's `userPrompt`, which never passes through `deliverMessage`) and the
 * follow-ups delivered into that same session.
 *
 * The mock CLI echoes the prompt it received (`Okay — looking into: …`), so the
 * transcript is a faithful witness of what actually reached the backend.
 */
describe('registry /skill expansion survives a continuation (#811)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let runId: string | undefined;
  let savedDryRun: string | undefined;
  const SINGLE_STEP: WorkflowDef = {
    name: 'quick-task',
    source: 'built-in',
    steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
  };

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-811-'));
    savedDryRun = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    mkdirSync(join(repoRoot, '.ai/cezar/skills'), { recursive: true });
    writeFileSync(
      join(repoRoot, '.ai/cezar/skills/demo-review.md'),
      '---\nname: demo-review\ndescription: Review a diff.\n---\n\nRun the demo review playbook.\n',
    );
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    runId = undefined;
  });

  afterEach(() => {
    if (runId) manager.cancel(runId);
    manager.dispose(); // see DISPOSE at the top of this file — after the cancel it enables
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const eventsOf = (id: string) =>
    readFileSync(join(repoRoot, '.ai/cezar/runs', `${id}.ndjson`), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; text?: string; message?: string; stepId?: string });

  const waitFor = async (predicate: () => boolean, ms = 20_000) => {
    const deadline = Date.now() + ms;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  /** A finished run, ready for the cockpit's Reply composer. The dry-run mock ends its
   *  turn with no marker, so the run parks at `waiting` with the session open — closing
   *  it is what a user pressing Finish does, and `continueRun` only accepts a run that
   *  reached a terminal status. */
  const finishedRun = async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'do the first thing', worktree: false });
    runId = record.id;
    await waitFor(() => store.getRun(record.id)?.status === 'waiting');
    expect(manager.finish(record.id)).toBe(true);
    await waitFor(() => ['done', 'review'].includes(store.getRun(record.id)?.status ?? ''));
    return record.id;
  };

  it("expands the continuation's OPENING prompt before it becomes the session userPrompt", async () => {
    const id = await finishedRun();
    expect(manager.continueRun(id, { text: '/demo-review look at the diff' })).toEqual({ ok: true });
    await waitFor(() =>
      eventsOf(id).some((e) => e.stepId === 'continue-1' && e.type === 'text' && e.text?.includes('looking into')),
    );

    const echoed = eventsOf(id).find(
      (e) => e.stepId === 'continue-1' && e.type === 'text' && e.text?.includes('looking into'),
    );
    // The backend saw the expanded skill prompt, NOT a bare slash command it would
    // reject as an unknown skill.
    expect(echoed?.text).toContain('Selected skill: /demo-review');
    expect(echoed?.text).not.toContain('/demo-review look at the diff');

    // Delivery-only: the transcript still shows what the user actually typed.
    const typed = eventsOf(id).find((e) => e.type === 'user-message' && e.stepId === 'continue-1');
    expect(typed?.text).toBe('/demo-review look at the diff');
  }, 40_000);

  it('an account-switching Continue records its session, so the NEXT Continue stays on that account', async () => {
    // Live run eab924c7: the switch opened a fresh session that recorded no id (Claude emits
    // no `session` event), and the following Continue resumed the original step's session —
    // under the login the user had switched away from.
    const id = await finishedRun();
    const original = store.getRun(id)?.steps.find((s) => s.id === 'task');
    store.updateStep(id, 'task', { profileId: 'klaudiusz' });
    expect(manager.continueRun(id, { agentProfile: 'default' })).toEqual({ ok: true });
    await waitFor(() => store.getRun(id)?.status === 'waiting');
    const fresh = store.getRun(id)?.steps.find((s) => s.id === 'continue-1');
    expect(fresh?.sessionId).toBeDefined();
    expect(fresh?.sessionId).not.toBe(original?.sessionId);
    expect(fresh?.profileId).toBe('default');

    expect(manager.finish(id)).toBe(true);
    await waitFor(() => ['done', 'review'].includes(store.getRun(id)?.status ?? ''));
    expect(manager.continueRun(id, { text: 'follow-up' })).toEqual({ ok: true });
    await waitFor(() => store.getRun(id)?.status === 'waiting');
    const next = store.getRun(id)?.steps.find((s) => s.id === 'continue-2');
    expect(next?.sessionId).toBe(fresh?.sessionId);
    expect(next?.profileId).toBe('default');
  }, 40_000);

  it('a fresh Continue that fails before spawning leaves no session id to resume', async () => {
    // The pinned id is recorded before the preflight; a turn that never spawned created no
    // conversation, so the next Continue must not try to `--resume` it.
    const id = await finishedRun();
    // #999 moved agent scratch out of the checkout, so occupying `.ai/cezar/tmp`
    // no longer breaks anything. Break the preflight where it now lives: the
    // run's hashed project namespace, held by a FILE so mkdir cannot pass it.
    for (const ns of agentTmpRoots(join(repoRoot, '.ai/cezar'))) {
      mkdirSync(dirname(ns), { recursive: true });
      rmSync(ns, { recursive: true, force: true });
      writeFileSync(ns, 'not a directory', 'utf8');
    }
    expect(manager.continueRun(id, { runner: 'codex' })).toEqual({ ok: true });
    await waitFor(() => store.getRun(id)?.status === 'failed');
    const failed = store.getRun(id)?.steps.find((s) => s.id === 'continue-1');
    expect(failed?.status).toBe('failed');
    expect(failed?.sessionId).toBeUndefined();
  }, 40_000);

  it('expands a FOLLOW-UP delivered into the reopened continuation session', async () => {
    const id = await finishedRun();
    expect(manager.continueRun(id, { text: 'keep going' })).toEqual({ ok: true });
    await waitFor(() => store.getRun(id)?.status === 'waiting');

    expect(manager.sendMessage(id, [{ type: 'text', text: '/demo-review now review it' }])).toBe(true);
    await waitFor(() =>
      eventsOf(id).filter((e) => e.type === 'text' && e.text?.includes('Selected skill: /demo-review')).length > 0,
    );
    expect(
      eventsOf(id).some((e) => e.type === 'text' && e.text?.includes('Selected skill: /demo-review')),
    ).toBe(true);
  }, 40_000);

  it('leaves an unknown slash command untouched so backend-native commands still work', async () => {
    const id = await finishedRun();
    expect(manager.continueRun(id, { text: '/compact please' })).toEqual({ ok: true });
    await waitFor(() =>
      eventsOf(id).some((e) => e.stepId === 'continue-1' && e.type === 'text' && e.text?.includes('looking into')),
    );
    const echoed = eventsOf(id).find(
      (e) => e.stepId === 'continue-1' && e.type === 'text' && e.text?.includes('looking into'),
    );
    expect(echoed?.text).toContain('/compact please');
  }, 40_000);
});

/**
 * #278 — registry `/skill` expansion on a FRESH run's OPENING prompt.
 *
 * A task STARTED with `/om-...` as its first message is delivered straight to
 * `startSession` inside `execute`, never through `deliverMessage`, and #811 only
 * patched the continuation seam. So the opening prompt leaked the raw slash to the
 * backend, which answered "Unknown command" even though Cezar lists the skill.
 *
 * The mock CLI echoes the prompt it received (`Okay — looking into: …`), so the
 * transcript is a faithful witness of what actually reached the backend.
 */
describe("registry /skill expansion on a fresh run's opening prompt (#278)", () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let runId: string | undefined;
  let savedDryRun: string | undefined;
  let teamRepo: string | undefined;
  const SINGLE_STEP: WorkflowDef = {
    name: 'quick-task',
    source: 'built-in',
    steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
  };

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-278-'));
    savedDryRun = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    mkdirSync(join(repoRoot, '.ai/cezar/skills'), { recursive: true });
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ skillsRepos: [] }));
    writeFileSync(
      join(repoRoot, '.ai/cezar/skills/demo-review.md'),
      '---\nname: demo-review\ndescription: Review a diff.\n---\n\nRun the demo review playbook.\n',
    );
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    runId = undefined;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (runId) manager.cancel(runId);
    manager.dispose();
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    if (teamRepo) {
      rmSync(bareDirFor(teamRepo), { recursive: true, force: true });
      rmSync(teamRepo, { recursive: true, force: true });
      teamRepo = undefined;
    }
  });

  // Tolerant of the pre-first-event window: the run's ndjson does not exist until
  // the engine writes its first event, and this describe polls events directly
  // (no store-status gate first), so a missing file is simply "no events yet".
  const eventsOf = (id: string) => {
    let raw: string;
    try {
      raw = readFileSync(join(repoRoot, '.ai/cezar/runs', `${id}.ndjson`), 'utf8').trim();
    } catch {
      return [] as { type: string; text?: string; stepId?: string }[];
    }
    if (!raw) return [] as { type: string; text?: string; stepId?: string }[];
    return raw.split('\n').map((line) => JSON.parse(line) as { type: string; text?: string; stepId?: string });
  };

  const waitFor = async (predicate: () => boolean, ms = 20_000) => {
    const deadline = Date.now() + ms;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  it('expands the opening prompt before it reaches the backend', async () => {
    const record = manager.startRun(SINGLE_STEP, {
      task: '/demo-review look at the diff',
      worktree: false,
    });
    runId = record.id;
    await waitFor(() =>
      eventsOf(record.id).some(
        (e) => e.stepId === 'task' && e.type === 'text' && e.text?.includes('looking into'),
      ),
    );

    const echoed = eventsOf(record.id).find(
      (e) => e.stepId === 'task' && e.type === 'text' && e.text?.includes('looking into'),
    );
    // The backend saw the expanded skill prompt, NOT the bare slash command it would
    // reject as an unknown command.
    expect(echoed?.text).toContain('Selected skill: /demo-review');
    expect(echoed?.text).not.toContain('/demo-review look at the diff');
  }, 40_000);

  // PR #2013: a `/command` buffered before the session opens is flushed before `session.started`
  // arrives, so the step's own backend — not the task's — must already be the one that picks its variant.
  it("a /command buffered before a step's session opens is delivered on that step's backend", async () => {
    mkdirSync(join(repoRoot, '.claude/commands'), { recursive: true });
    writeFileSync(join(repoRoot, '.claude/commands/rv.md'), 'review $ARGUMENTS\n');
    vi.mocked(track).mockClear();
    const record = manager.startRun(
      { name: 'claude-step', source: 'built-in', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}', runner: 'claude' }] },
      { task: 'do the first thing', worktree: false, runner: 'codex' },
    );
    runId = record.id;
    // What `deferMessage` buffers while the run starts up; seeded directly to skip the race for that window.
    (manager as unknown as { deferredMessages: Map<string, ContentBlock[][]> }).deferredMessages.set(record.id, [
      [{ type: 'text', text: '/rv the diff' }],
    ]);
    // The backend the variant pick reads (`deliverMessage`), as it stands when the buffer flushes.
    const internals = manager as unknown as {
      active: Map<string, { sessionBackend?: string }>;
      sendMessage(id: string, content: ContentBlock[]): boolean;
    };
    const seen: Array<string | undefined> = [];
    const send = internals.sendMessage.bind(manager);
    internals.sendMessage = (id, content) => {
      seen.push(internals.active.get(id)?.sessionBackend);
      return send(id, content);
    };
    await waitFor(() => eventsOf(record.id).some((e) => e.type === 'text' && e.text?.includes('Selected skill: /rv')));
    expect(seen[0]).toBe('claude');
    // The install trails delivery; let its `skill_used` land here, not in the next test's count.
    await waitFor(() => vi.mocked(track).mock.calls.some(([event]) => event === 'skill_used'));
  }, 40_000);

  it("installs the slash skill and the companion it names into the task's worktree", async () => {
    // The worktree is a fresh checkout: neither skill is in it unless cezar puts it there,
    // and the agent then answers "Unknown skill" / "companion not installed".
    writeFileSync(
      join(repoRoot, '.ai/cezar/skills/demo-review.md'),
      '---\nname: demo-review\ndescription: Review a diff.\n---\n\nRun the `demo-engine` skill verbatim.\n',
    );
    writeFileSync(join(repoRoot, '.ai/cezar/skills/demo-engine.md'), '---\nname: demo-engine\n---\n\nEngine.\n');
    vi.mocked(track).mockClear();
    const record = manager.startRun(SINGLE_STEP, { task: '/demo-review 12', worktree: true });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((e) => e.stepId === 'task' && e.type === 'text'));
    const wt = store.getRun(record.id)!.worktreePath!;
    for (const dir of ['.claude/skills', '.agents/skills']) {
      expect(readFileSync(join(wt, dir, 'demo-review/SKILL.md'), 'utf8')).toContain('demo-engine');
      expect(readFileSync(join(wt, dir, 'demo-engine/SKILL.md'), 'utf8')).toContain('Engine.');
    }
    expect(vi.mocked(track)).toHaveBeenCalledWith('skills_provisioned', { label: 'installed', value: 2 });
    // The selected skill counts once, under its source: a repo skill's own name stays local.
    const used = vi.mocked(track).mock.calls.filter(([event]) => event === 'skill_used');
    expect(used).toEqual([['skill_used', { label: 'repo' }]]);
  }, 40_000);

  it("copies no step-skill directory into the user's own checkout on an in-place run", async () => {
    // A bundled directory skill: in a worktree its references/ must land beside the run; in place
    // the copy would shadow the real skill and edit the user's info/exclude. Bundled skills are
    // discoverable only while multi-model is on.
    vi.stubEnv('CEZ_MULTI_MODEL', '1');
    const STEP_SKILL: WorkflowDef = {
      name: 'skill-step',
      source: 'built-in',
      steps: [{ id: 'task', name: 'Task', skill: 'cez-fix', prompt: '{{task}}' }],
    };
    const record = manager.startRun(STEP_SKILL, { task: 'fix it', worktree: false });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((e) => e.stepId === 'task' && e.type === 'text'));
    expect(existsSync(join(repoRoot, '.claude/skills/cez-fix'))).toBe(false);
    const exclude = join(repoRoot, '.git', 'info', 'exclude');
    expect(existsSync(exclude) ? readFileSync(exclude, 'utf8') : '').not.toContain('cez-fix');

    manager.cancel(record.id);
    const isolated = manager.startRun(STEP_SKILL, { task: 'fix it', worktree: true });
    runId = isolated.id;
    await waitFor(() => eventsOf(isolated.id).some((e) => e.stepId === 'task' && e.type === 'text'));
    const wt = store.getRun(isolated.id)!.worktreePath!;
    expect(existsSync(join(wt, '.claude/skills/cez-fix/references'))).toBe(true);
  }, 60_000);
  it('installs a skill the task names in prose, not only as a leading /name', async () => {
    // "Run demo-review on PR 12" names the skill without a slash: the agent still goes looking for it.
    writeFileSync(
      join(repoRoot, '.ai/cezar/skills/demo-review.md'),
      '---\nname: demo-review\n---\n\nRun the `demo-engine` skill verbatim.\n',
    );
    writeFileSync(join(repoRoot, '.ai/cezar/skills/demo-engine.md'), '---\nname: demo-engine\n---\n\nEngine.\n');
    const record = manager.startRun(SINGLE_STEP, { task: 'Run demo-review on PR 12', worktree: true });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((e) => e.stepId === 'task' && e.type === 'text'));
    const wt = store.getRun(record.id)!.worktreePath!;
    expect(readFileSync(join(wt, '.claude/skills/demo-review/SKILL.md'), 'utf8')).toContain('demo-engine');
    expect(readFileSync(join(wt, '.claude/skills/demo-engine/SKILL.md'), 'utf8')).toContain('Engine.');
  }, 40_000);

  it("installs the shared skill, not the repo's extension of it, under the shared name", async () => {
    // Open Mercato's layout: `.ai/skills/<name>` extends the shared skill installed in `.agents/skills`.
    // Shadowed by the extension, the agent reported "shared skill isn't installed locally".
    mkdirSync(join(repoRoot, '.ai/skills/om-demo'), { recursive: true });
    writeFileSync(
      join(repoRoot, '.ai/skills/om-demo/SKILL.md'),
      '---\nname: om-demo\ndescription: Repo-local extension of the shared `om-demo` skill.\n---\n\nExtension rules.\n',
    );
    mkdirSync(join(repoRoot, '.agents/skills/om-demo'), { recursive: true });
    writeFileSync(
      join(repoRoot, '.agents/skills/om-demo/SKILL.md'),
      '---\nname: om-demo\n---\n\nShared workflow. Apply `.ai/skills/om-demo/SKILL.md` when present.\n',
    );
    const record = manager.startRun(SINGLE_STEP, { task: '/om-demo 12', worktree: true });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((e) => e.stepId === 'task' && e.type === 'text'));
    const wt = store.getRun(record.id)!.worktreePath!;
    for (const dir of ['.claude/skills', '.agents/skills']) {
      expect(readFileSync(join(wt, dir, 'om-demo/SKILL.md'), 'utf8')).toContain('Shared workflow.');
    }
  }, 40_000);

  it('installs a repo skill whose text says it "extends the shared" something else, and never stalls on it', async () => {
    mkdirSync(join(repoRoot, '.ai/skills/button-rules'), { recursive: true });
    writeFileSync(
      join(repoRoot, '.ai/skills/button-rules/SKILL.md'),
      '---\nname: button-rules\ndescription: Use when a change extends the shared Button component.\n---\n\nRules.\n',
    );
    const record = manager.startRun(SINGLE_STEP, { task: '/button-rules 12', worktree: true });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((e) => e.stepId === 'task' && e.type === 'text'));
    const wt = store.getRun(record.id)!.worktreePath!;
    expect(readFileSync(join(wt, '.claude/skills/button-rules/SKILL.md'), 'utf8')).toContain('Rules.');
    expect(eventsOf(record.id).some((e) => e.type === 'note' && String((e as { message?: unknown }).message).includes('not installed'))).toBe(false);
  }, 40_000);

  it('names the repo extension to the agent when the extended skill is only mentioned in prose', async () => {
    // The shared body never points at `.ai/skills/om-quiet/`, so nothing else would tell the agent.
    mkdirSync(join(repoRoot, '.ai/skills/om-quiet'), { recursive: true });
    writeFileSync(join(repoRoot, '.ai/skills/om-quiet/SKILL.md'), '---\nname: om-quiet\n---\n\nThis file extends the shared `om-quiet` skill.\n');
    mkdirSync(join(repoRoot, '.agents/skills/om-quiet'), { recursive: true });
    writeFileSync(join(repoRoot, '.agents/skills/om-quiet/SKILL.md'), '---\nname: om-quiet\n---\n\nShared workflow.\n');
    const record = manager.startRun(SINGLE_STEP, { task: 'run om-quiet for PR 3', worktree: true });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((e) => e.stepId === 'task' && e.type === 'text'));
    expect(eventsOf(record.id).some((e) => e.type === 'text' && e.text?.includes('This repository extends the `om-quiet` skill'))).toBe(true);
  }, 40_000);

  it('tells the agent and the transcript when only the extension of a shared skill exists', async () => {
    // No team repo to repair from: the run must say so instead of letting the agent improvise.
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ skillsRepos: [] }));
    mkdirSync(join(repoRoot, '.ai/skills/om-lonely'), { recursive: true });
    writeFileSync(
      join(repoRoot, '.ai/skills/om-lonely/SKILL.md'),
      '---\nname: om-lonely\n---\n\nThis file extends the shared `om-lonely` skill.\n',
    );
    const record = manager.startRun(SINGLE_STEP, { task: 'run om-lonely for PR 3', worktree: true });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((e) => e.stepId === 'task' && e.type === 'text'));
    expect(
      eventsOf(record.id).some(
        (e) => e.type === 'note' && String((e as { message?: unknown }).message).includes('shared skill om-lonely is unavailable'),
      ),
    ).toBe(true);
    const wt = store.getRun(record.id)!.worktreePath!;
    expect(existsSync(join(wt, '.claude/skills/om-lonely'))).toBe(false);
  }, 40_000);

  it('loads a cold team catalog and installs a prose-requested shared skill with its companion', async () => {
    teamRepo = mkdtempSync(join(tmpdir(), 'cez-278-team-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: teamRepo });
    for (const [name, body] of [
      ['om-review-fixture', 'Run the `om-review-engine-fixture` skill.'],
      ['om-review-engine-fixture', 'Review engine instructions.'],
    ] as const) {
      const dir = join(teamRepo, 'skills', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\n---\n\n${body}\n`);
    }
    await run('git', ['add', '-A'], { cwd: teamRepo });
    await run('git', [...GIT_ID, 'commit', '-qm', 'team skills'], { cwd: teamRepo });
    writeFileSync(join(repoRoot, '.ai/cezar/config.json'), JSON.stringify({ skillsRepos: [{ repo: teamRepo, ref: 'main' }] }));

    const record = manager.startRun(SINGLE_STEP, { task: 'Review PR 12. Run om-review-fixture.', worktree: true, runner: 'codex' });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((event) => event.type === 'text' && event.text?.includes('om-review-fixture')));
    const worktree = store.getRun(record.id)!.worktreePath!;
    for (const dir of ['.claude/skills', '.agents/skills']) {
      expect(readFileSync(join(worktree, dir, 'om-review-fixture/SKILL.md'), 'utf8')).toContain('om-review-engine-fixture');
      expect(readFileSync(join(worktree, dir, 'om-review-engine-fixture/SKILL.md'), 'utf8')).toContain('Review engine instructions.');
    }
  }, 40_000);

  it('offers install in the task transcript when a fresh workspace lacks the requested skill and extension', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: '/om-unavailable-fixture 12', worktree: true });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((event) => event.type === 'text' && event.text?.includes('looking into')));
    expect(eventsOf(record.id)).toContainEqual(expect.objectContaining({
      type: 'note', action: 'install-skills', tone: 'danger', skillNames: ['om-unavailable-fixture'],
    }));
    expect(eventsOf(record.id).some((event) => event.type === 'text' && event.text?.includes('User request:\n/om-unavailable-fixture'))).toBe(true);
  }, 40_000);

  it('recognizes a quoted slash skill before the catalog has loaded', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'Please use the `/om-quoted-fixture` skill', worktree: true });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((event) => event.type === 'text' && event.text?.includes('looking into')));
    expect(eventsOf(record.id)).toContainEqual(expect.objectContaining({ action: 'install-skills', skillNames: ['om-quoted-fixture'] }));
  }, 40_000);

  it.each([
    'Run the `om-engine-fixture` skill.',
    'Companion skills, each invoked verbatim: `om-engine-fixture` (the handoff).',
  ])('offers repair for a missing Open Mercato companion named as %s', async (body) => {
    writeFileSync(join(repoRoot, '.ai/cezar/skills/om-root-fixture.md'), body);
    const record = manager.startRun(SINGLE_STEP, { task: 'Use om-root-fixture', worktree: true });
    runId = record.id;
    await waitFor(() => eventsOf(record.id).some((event) => event.type === 'text' && event.text?.includes('looking into')));
    expect(eventsOf(record.id)).toContainEqual(expect.objectContaining({ action: 'install-skills', skillNames: ['om-engine-fixture'] }));
  }, 40_000);

  it('warns before handing a missing skill request to the existing session', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'Start a session', worktree: true });
    runId = record.id;
    await waitFor(() => store.getRun(record.id)?.status === 'waiting');
    expect(manager.sendMessage(record.id, [{ type: 'text', text: 'Run om-live-missing-fixture next' }])).toBe(true);
    await waitFor(() => eventsOf(record.id).some((event) => event.type === 'text' && event.text?.includes('Run om-live-missing-fixture next')));
    expect(eventsOf(record.id)).toContainEqual(expect.objectContaining({
      type: 'note', action: 'install-skills', message: expect.stringContaining('om-live-missing-fixture'),
    }));
  }, 40_000);

  it('does not reopen a finished task when an accepted message is still preparing skills', async () => {
    const record = manager.startRun(SINGLE_STEP, { task: 'Start a session', worktree: true });
    runId = record.id;
    await waitFor(() => store.getRun(record.id)?.status === 'waiting');
    const internals = manager as unknown as {
      active: Map<string, { idleClosed?: boolean; session: { end(): void }; skillMessageDelivery?: Promise<void> }>;
      provisionTaskSkills(): Promise<{ installed: string[]; missingShared: string[]; guidance: string[] }>;
    };
    const state = internals.active.get(record.id)!;
    type Preparation = Awaited<ReturnType<typeof internals.provisionTaskSkills>>;
    let resolvePreparation!: (result: Preparation) => void;
    const prepare = new Promise<Preparation>((resolve) => { resolvePreparation = resolve; });
    const delayed = vi.spyOn(internals, 'provisionTaskSkills').mockReturnValueOnce(prepare);
    try {
      const text = 'Run om-pending-fixture now';
      expect(manager.sendMessage(record.id, [{ type: 'text', text }])).toBe(true);
      await waitFor(() => delayed.mock.calls.length === 1);
      // Simulate a session that has already closed when Finish is pressed.
      state.idleClosed = true;
      state.session.end();
      await waitFor(() => !manager.isActive(record.id));
      expect(store.getRun(record.id)?.idleClosedAt).toBeDefined();
      expect(manager.finish(record.id)).toBe(true);
      await waitFor(() => store.getRun(record.id)?.status === 'done');
      resolvePreparation({ installed: [], missingShared: [], guidance: [] });
      await state.skillMessageDelivery;
      expect(eventsOf(record.id).filter((event) => event.type === 'user-message' && event.text === text)).toHaveLength(1);
      expect(store.getRun(record.id)?.steps.map((step) => step.id)).toEqual(['task']);
    } finally {
      resolvePreparation({ installed: [], missingShared: [], guidance: [] });
      delayed.mockRestore();
    }
  }, 40_000);

  it('reports where a task came from and which workflow it ran, never a custom name', () => {
    vi.mocked(track).mockClear();
    const sid = '0192f0e0-0000-7000-8000-000000000000';
    manager.cancel(manager.startRun(SINGLE_STEP, { task: 'from the cockpit', worktree: false, deviceSid: sid }).id);
    expect(vi.mocked(track)).toHaveBeenCalledWith('task_origin', { label: 'cockpit' }, { sid });
    expect(vi.mocked(track)).toHaveBeenCalledWith('workflow_used', { label: 'quick-task' }, { sid });
    runId = manager.startRun({ ...SINGLE_STEP, name: 'acme-secret-flow', source: 'file' }, { task: 'mine', worktree: false }).id;
    expect(vi.mocked(track)).toHaveBeenCalledWith('task_origin', { label: 'api' }, { sid: undefined });
    expect(vi.mocked(track)).toHaveBeenCalledWith('workflow_used', { label: 'custom' }, { sid: undefined });
  });

  it("writes no skill copies into the user's own checkout on an in-place run", async () => {
    // In place the cwd IS the checkout, whose skill dirs `discoverSkills` reads ahead of the
    // builtin — a written-out copy would shadow the real skill for good.
    const savedApiUrl = process.env.CEZ_API_URL;
    process.env.CEZ_API_URL = 'http://127.0.0.1:1';
    try {
      const record = manager.startRun(SINGLE_STEP, { task: '/create-cezar-automation daily', worktree: false });
      runId = record.id;
      await waitFor(() => eventsOf(record.id).some((e) => e.stepId === 'task' && e.type === 'text'));
      for (const dir of ['.claude/skills', '.agents/skills']) {
        expect(existsSync(join(repoRoot, dir, 'create-cezar-automation'))).toBe(false);
      }
      // cezar's own skill is public, so it is counted by name.
      expect(vi.mocked(track)).toHaveBeenCalledWith('skill_used', { label: 'create-cezar-automation' });
    } finally {
      if (savedApiUrl === undefined) delete process.env.CEZ_API_URL;
      else process.env.CEZ_API_URL = savedApiUrl;
    }
  }, 40_000);

  it('leaves an unknown slash command untouched so backend-native commands still work', async () => {
    vi.mocked(track).mockClear();
    const record = manager.startRun(SINGLE_STEP, { task: '/compact please', worktree: false });
    runId = record.id;
    await waitFor(() =>
      eventsOf(record.id).some(
        (e) => e.stepId === 'task' && e.type === 'text' && e.text?.includes('looking into'),
      ),
    );
    const echoed = eventsOf(record.id).find(
      (e) => e.stepId === 'task' && e.type === 'text' && e.text?.includes('looking into'),
    );
    expect(echoed?.text).toContain('/compact please');
    // A backend's own command is not a missing skill.
    expect(vi.mocked(track)).not.toHaveBeenCalledWith('skills_provisioned', expect.anything());
    expect(vi.mocked(track)).not.toHaveBeenCalledWith('skill_used', expect.anything());
  }, 40_000);
});
