import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PENDING_ASK_MAX_QUESTIONS, type DispatchInput, type RunDispatch } from '@open-mercato/cezar-contract';
import { handoffPath } from '../handoff.ts';
import { runRecordSchema, RunStore, type RunRecord } from '../runs/store.ts';
import { mergeWriteAgentAccounts } from '../workspace/agent-accounts.ts';
import { removeApiKeyAccount, saveApiKeyAccount } from '../workspace/agent-api-keys.ts';
import { WorkspaceSemaphore, type WorkspaceResourceLimits } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

/**
 * Task dispatch's ENGINE (spec `.ai/specs/2026-09-10-dispatch.md`), driven end to end through the
 * dry-run mock: a task that dispatches, refusals that are answers rather than crashes, the budget
 * brakes, the cancel cascade, the settle→parent report, the tree directory, and the Guard.
 *
 * Everything here is gated twice — dispatch on (the default) AND a `dispatch` on the record — so the last
 * describe block is the counterweight: the same turns on a run with no `dispatch` must behave
 * exactly as they did before this feature existed.
 *
 * The runs are real: real worktrees off a real temp repository, because the fork point IS the
 * feature and a `worktree: false` fixture could not observe it.
 */
describe('the dispatch engine (spec 2026-09-10-dispatch)', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const started: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};

  const SINGLE_STEP: WorkflowDef = {
    name: '(planned)',
    source: 'built-in',
    steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
  };

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-dispatch-'));
    for (const key of ['CEZ_DRY_RUN', 'CEZ_DISPATCH', 'CEZ_AUTOMATIONS', 'CEZ_API_URL', 'CEZ_WEBHOOKS', 'CEZ_CODEX_BIN']) savedEnv[key] = process.env[key];
    delete process.env.CEZ_WEBHOOKS;
    process.env.CEZ_DRY_RUN = '1';
    process.env.CEZ_DISPATCH = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = boot();
    started.length = 0;
  });

  afterEach(async () => {
    for (const id of started) manager.cancel(id);
    // Cancellation interrupts the agent process, but the terminal lifecycle and its final
    // writes happen asynchronously. Do not remove the repository while a dispatched child is
    // still finishing inside it — under a full-suite load that races the recursive delete and
    // surfaces as ENOTEMPTY (#986).
    const deadline = Date.now() + 10_000;
    while (store.listRuns().some(({ id }) => manager.isActive(id))) {
      if (Date.now() >= deadline) throw new Error('timed out waiting for dispatch runs to stop');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    manager.dispose();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /** A manager with its own semaphore, so a test can decide how much of the tree may run. */
  const boot = (limits: Partial<WorkspaceResourceLimits> = {}): RunManager =>
    new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: limits }) });

  /** Re-boot the manager with different limits (before anything has started). */
  const reboot = (limits: Partial<WorkspaceResourceLimits>): void => {
    manager.dispose();
    manager = boot(limits);
  };

  const start = (task: string, dispatch?: RunDispatch, extra: Record<string, unknown> = {}): RunRecord => {
    const record = manager.startRun(SINGLE_STEP, { task, ...(dispatch ? { dispatch } : {}), ...extra });
    started.push(record.id);
    return record;
  };

  const waitFor = async (id: string, pred: (r: RunRecord | undefined) => boolean, ms = 20_000) => {
    const deadline = Date.now() + ms;
    while (!pred(store.getRun(id))) {
      if (Date.now() > deadline) throw new Error(`condition not met in time for ${id}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  const notes = (id: string): string[] =>
    store
      .readEvents(id)
      .filter((event) => event.type === 'note')
      .map((event) => String((event as { message?: unknown }).message ?? ''));

  const childrenOf = (parentId: string): RunRecord[] =>
    store.listRuns().filter((r) => r.dispatch?.parentRunId === parentId);

  const settled = (r: RunRecord | undefined): boolean =>
    r !== undefined && ['done', 'review', 'failed', 'cancelled'].includes(r.status);

  /** Everything the mock has been handed on stdin so far — '' before its first session opens. */
  const stdin = (file: string): string => {
    try {
      return readFileSync(file, 'utf8');
    } catch {
      return '';
    }
  };

  /** The full inbound message containing `needle` (the scripted replies only echo a slice). */
  const delivered = (file: string, needle: string): string | undefined =>
    stdin(file)
      .trim()
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as { userText: string })
      .find((entry) => entry.userText.includes(needle))?.userText;

  const activeState = (id: string) =>
    (manager as unknown as {
      active: Map<string, { monitoringWakeTimer?: NodeJS.Timeout }>;
    }).active.get(id);

  it('refuses unauthorized child creation before any run, tree, git or budget mutation (#2382)', async () => {
    reboot({ maxParallel: 0 });
    const parent = start('use subagents', undefined, { dispatchAuthorized: false });
    store.updateRun(parent.id, { dispatch: { rootRunId: parent.id, budgetUsd: 10 } });
    const before = JSON.stringify(store.listRuns());
    const refs = (await run('git', ['show-ref'], { cwd: repoRoot })).stdout;
    expect(refusal(parent.id, order('child', { max_cost: 2 }))).toContain('disabled for this automation run');
    expect(JSON.stringify(store.listRuns())).toBe(before);
    expect(existsSync(treeDirOf(parent.id))).toBe(false);
    expect((await run('git', ['show-ref'], { cwd: repoRoot })).stdout).toBe(refs);
    expect(RunStore.open(join(repoRoot, '.ai/cezar')).getRun(parent.id)?.dispatchAuthorized).toBe(false);
  });

  it('withholds creation capability but retains shared transport and existing child report instructions (#2382)', () => {
    reboot({ maxParallel: 0 });
    process.env.CEZ_API_URL = 'http://127.0.0.1:4321';
    process.env.CEZ_AUTOMATIONS = '0';
    const parent = start('denied', undefined, { dispatchAuthorized: false });
    const seam = manager as unknown as {
      agentEnv(id: string): Record<string, string>;
      prepareDispatchSession(id: string, state: { dispatchPrompt?: string }): void;
    };
    expect(seam.agentEnv(parent.id).CEZ_API_URL).toBe('');
    expect(seam.agentEnv(parent.id).CEZ_BIN).toBeTruthy();
    process.env.CEZ_AUTOMATIONS = '1';
    expect(seam.agentEnv(parent.id).CEZ_API_URL).toBe(process.env.CEZ_API_URL);
    process.env.CEZ_AUTOMATIONS = '0';
    const child = store.createRun({ title: 'old child', workflow: '(planned)', task: 'report', steps: [] });
    store.updateRun(child.id, { dispatch: { rootRunId: parent.id, parentRunId: parent.id, kind: 'review' } });
    const state: { dispatchPrompt?: string } = {};
    seam.prepareDispatchSession(child.id, state);
    expect(state.dispatchPrompt).toContain('task report');
    expect(state.dispatchPrompt).toContain('Your KIND is review');
    expect(state.dispatchPrompt).not.toContain('task create');
    expect(seam.agentEnv(child.id).CEZ_API_URL).toBe(process.env.CEZ_API_URL);
  });

  it('denies legacy children with missing roots while preserving their reports (#2382)', () => {
    reboot({ maxParallel: 0 });
    const child = start('retained old child', { rootRunId: 'missing-root', parentRunId: 'missing-root' });
    expect(refusal(child.id, order('grandchild'))).toContain('disabled for this automation run');
    expect(manager.recordReport(child.id, { status: 'done', result: 'complete', evidence: [], side_effects: [], errors: [], suggestions: [] })).toBe(true);
    expect(store.listRuns()).toHaveLength(1);
  });

  it('denies malformed stored authorization without dropping a run (#2382)', () => {
    reboot({ maxParallel: 0 });
    const parent = start('malformed authorization');
    const parsed = runRecordSchema.parse({ ...parent, dispatchAuthorized: 'true' });
    expect(parsed.dispatchAuthorized).toBe(false);
    store.updateRun(parent.id, { dispatchAuthorized: parsed.dispatchAuthorized });
    expect(refusal(parent.id, order('child'))).toContain('disabled for this automation run');
  });

  it('retains default-on ordinary tasks, explicit grants, and saved legacy automation intent (#2382)', () => {
    reboot({ maxParallel: 0 });
    const ordinary = start('ordinary');
    const enabled = start('enabled automation', undefined, { dispatchAuthorized: true });
    const legacy = start('old enabled automation');
    store.updateRun(legacy.id, { automation: { automationId: 'a', automationRevision: 1, receiptId: 'r', event: 'issue.opened', githubUrl: 'https://github.com/a/b/issues/1' }, dispatch: { rootRunId: legacy.id, intent: {} } });
    for (const parent of [ordinary, enabled, legacy]) {
      const child = dispatchOk(parent.id, order('child'));
      started.push(child.id);
      expect(store.getRun(child.id)?.dispatchAuthorized).toBe(true);
    }
  });

  it('fails closed for legacy automation provenance and fences existing descendants, but preserves graph fan-out and reports (#2382)', () => {
    reboot({ maxParallel: 0 });
    const legacy = start('old automation');
    store.updateRun(legacy.id, { automationTrigger: { automationId: 'a', automationRevision: 1, receiptId: 'r', trigger: 'schedule', occurrenceAt: new Date().toISOString() } });
    expect(refusal(legacy.id, order('child'))).toContain('disabled for this automation run');
    const graph = manager.dispatch(legacy.id, order('graph node'), { workflow: SINGLE_STEP });
    if ('refused' in graph) throw new Error(graph.refused);
    started.push(graph.id);
    expect(store.getRun(graph.id)?.dispatchAuthorized).toBe(false);
    expect(refusal(graph.id, order('grandchild'))).toContain('disabled for this automation run');
    // A pre-fix child with no grant is fenced by its root too.
    store.updateRun(graph.id, { dispatchAuthorized: undefined });
    expect(refusal(graph.id, order('grandchild'))).toContain('disabled for this automation run');
    expect(manager.recordReport(graph.id, { status: 'done', result: 'node complete', evidence: [], side_effects: [], errors: [], suggestions: [] })).toBe(true);
  });

  /** A root's dispatch record — it names itself. */
  const rootOf = (id: string, budgetUsd?: number): RunDispatch => ({
    rootRunId: id,
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
  });
  const childOf = (rootId: string, parentId = rootId): RunDispatch => ({ rootRunId: rootId, parentRunId: parentId });
  const treeDirOf = (rootId: string) => join(repoRoot, '.ai/cezar/dispatch', rootId);
  const order = (objective: string, extra: Partial<DispatchInput> = {}): DispatchInput => ({ objective, ...extra });
  /** Start a root that parks as a monitor, so dispatches against it are observable. */
  const parkedRoot = async (budgetUsd?: number): Promise<RunRecord> => {
    const record = start('mock:monitoring waiting on my tasks');
    store.updateRun(record.id, { dispatch: rootOf(record.id, budgetUsd) });
    await waitFor(record.id, (r) => r?.activity === 'monitoring');
    return record;
  };
  const dispatchOk = (parentId: string, input: DispatchInput): { id: string; branch?: string } => {
    const outcome = manager.dispatch(parentId, input);
    if ('refused' in outcome) throw new Error(`dispatch refused: ${outcome.refused}`);
    return outcome;
  };
  const refusal = (parentId: string, input: DispatchInput): string => {
    const outcome = manager.dispatch(parentId, input);
    if (!('refused' in outcome)) throw new Error('expected a refusal');
    return outcome.refused;
  };

  // ---- dispatch ------------------------------------------------------------------------------

  describe('dispatch()', () => {
    it('preserves an explicit empty child tool grant instead of restoring unrestricted defaults', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = await parkedRoot();
      const child = dispatchOk(parent.id, order('mock:done no tools', { allowed_tools: [], runner: 'codex' }));
      expect(store.getRun(child.id)?.workflowDef?.steps[0]?.allowedTools).toEqual([]);
      expect(store.getRun(child.id)?.dispatch?.verification).toBe(true);
    }, 40_000);

    it('persists verification purpose independently of the title or tool grant', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = await parkedRoot();
      const created = dispatchOk(parent.id, order('mock:done QA', { title: 'Badge integration', verification: true, allowed_tools: ['Bash'] }));
      const record = runRecordSchema.parse(store.getRun(created.id));
      expect(record.dispatch?.verification).toBe(true);
      expect(record.task).toContain('- Purpose: verification');
    }, 40_000);

    it('creates a child forked off the parent branch, with its order, budget and tree files', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = await parkedRoot(20);
      const created = dispatchOk(parent.id, order('mock:done take the left flank', {
        title: 'Take the left flank',
        scope: 'src/left/**',
        max_cost: 2.5,
        success_criteria: 'the left half compiles and its tests pass',
        retry_limit: 1,
      }));
      const child = store.getRun(created.id);
      expect(child?.title).toBe('Take the left flank');
      expect(child?.dispatch).toEqual({ rootRunId: parent.id, parentRunId: parent.id, budgetUsd: 2.5 });
      expect(child?.autonomous).toBe(true);
      // The child forks off the PARENT's branch, which is what `execute()` reads.
      expect(child?.baseBranch).toBe(store.getRun(parent.id)?.branch);
      expect(child?.baseBranch).toMatch(/^cez\//);
      // The task order the child receives — its own scope, the fork point, its files.
      expect(child?.task).toContain('## Task order');
      expect(child?.task).toContain('- Scope: src/left/**');
      expect(child?.task).toContain('- Max cost: $2.50');
      expect(child?.task).toContain(`- Ordered by: run ${parent.id}`);
      expect(child?.task).toContain('brief.md');
      expect(child?.task).not.toContain('{{TREE_PATHS}}');
      const dir = join(treeDirOf(parent.id), 'units', created.id.slice(0, 8));
      expect(readFileSync(join(dir, 'order.md'), 'utf8')).toContain('Take the left flank');
      expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toContain('## Suggestions for the root');
      expect(readFileSync(join(treeDirOf(parent.id), 'brief.md'), 'utf8')).toContain('waiting on my tasks');
      expect(readFileSync(join(treeDirOf(parent.id), 'ledger.jsonl'), 'utf8')).toContain('"type":"dispatch"');
      // The parent's transcript says who it dispatched.
      expect(notes(parent.id).some((n) => n.startsWith('dispatched "Take the left flank"'))).toBe(true);
    }, 40_000);

    it('makes a plain task a root on its first dispatch — no record needed up front', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = start('mock:monitoring plain task');
      await waitFor(parent.id, (r) => r?.activity === 'monitoring');
      expect(store.getRun(parent.id)?.dispatch).toBeUndefined();
      const created = dispatchOk(parent.id, order('mock:done a piece'));
      expect(store.getRun(parent.id)?.dispatch).toEqual({ rootRunId: parent.id });
      expect(store.getRun(created.id)?.dispatch?.rootRunId).toBe(parent.id);
    }, 40_000);

    it('parks the dispatching task as a monitor when its turn ends, surrendering its slot', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const stdinFile = join(repoRoot, 'mock-stdin-dispatch.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;
      // A two-second turn: long enough to dispatch from "inside" it.
      const parent = start('mock:pause plan the work', undefined, { autonomous: true });
      await waitFor(parent.id, () => stdin(stdinFile).includes('plan the work'));
      dispatchOk(parent.id, order('mock:done a piece'));
      // The turn ends plainly; the dispatch makes it a monitoring park, not a nudge.
      await waitFor(parent.id, (r) => r?.activity === 'monitoring');
      expect(store.getRun(parent.id)?.status).toBe('running');
      expect(activeState(parent.id)?.monitoringWakeTimer).toBeDefined();
    }, 40_000);

    it('refuses a fifth child in flight, with the reason', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = await parkedRoot(20);
      for (let i = 0; i < 4; i += 1) {
        const child = store.createRun({ title: `in flight ${i}`, workflow: '(planned)', task: 't', steps: [] });
        store.updateRun(child.id, { status: 'running', dispatch: childOf(parent.id) });
      }
      const reason = refusal(parent.id, order('one more'));
      expect(reason).toContain('the cap is 4');
      expect(childrenOf(parent.id)).toHaveLength(4);
      expect(notes(parent.id).some((n) => n.includes('dispatch refused') && n.includes('the cap is 4'))).toBe(true);
    }, 40_000);

    it('refuses a dispatch under a paused automation\'s tree, and allows it once re-enabled or for Run now (#1980)', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = await parkedRoot();
      const trigger = { automationId: 'auto-1', automationRevision: 1, receiptId: 'r1', occurrenceAt: '2026-11-04T15:00:00.000Z' };
      store.updateRun(parent.id, { dispatchAuthorized: true, automationTrigger: { ...trigger, trigger: 'schedule' } });
      // A queued descendant of that tree is held too: the root decides, not the direct parent.
      const child = store.createRun({ title: 'descendant', workflow: '(planned)', task: 't', steps: [] });
      store.updateRun(child.id, { status: 'running', dispatch: childOf(parent.id) });
      let paused = true;
      const opts = { automationPaused: (id: string) => id === 'auto-1' && paused };
      for (const id of [parent.id, child.id]) {
        const outcome = manager.dispatch(id, order('replace the cancelled work'), opts);
        expect('refused' in outcome && outcome.refused).toContain('automation that launched this task tree is paused');
      }
      expect(childrenOf(child.id)).toHaveLength(0);
      expect(notes(parent.id).some((n) => n.includes('dispatch refused') && n.includes('paused'))).toBe(true);
      // Without the hook (graph nodes, headless runs) nothing changes.
      expect('refused' in manager.dispatch(parent.id, order('mock:done unhooked'))).toBe(false);
      paused = false;
      expect('refused' in manager.dispatch(child.id, order('mock:done resumed'), opts)).toBe(false);
      paused = true;
      store.updateRun(parent.id, { automationTrigger: { ...trigger, trigger: 'manual' } });
      expect('refused' in manager.dispatch(child.id, order('mock:done by hand'), opts)).toBe(false);
    }, 40_000);

    it('refuses a child that would overspend the parent, and hands an uncapped child the remainder', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = await parkedRoot(1);
      expect(refusal(parent.id, order('too rich', { max_cost: 2.5 }))).toMatch(/only \$[\d.]+ of the budget is left/);
      const created = dispatchOk(parent.id, order('mock:done fits'));
      // The uncapped child gets the whole remainder — one child at a time, nobody to share with.
      const remainder = store.getRun(created.id)?.dispatch?.budgetUsd ?? 0;
      expect(remainder).toBeGreaterThan(0.5);
      expect(remainder).toBeLessThanOrEqual(1);
      expect(refusal(parent.id, order('nothing left'))).toContain('no budget left');
    }, 40_000);

    it('releases a settled child’s unspent budget to the parent', async () => {
      // Default slots: the parked parent and its child must both be able to run.
      const parent = await parkedRoot(5);
      // Titled: the report quotes the title, and a `mock:done` in it would settle the parent's mock
      // before the second dispatch below.
      const first = dispatchOk(parent.id, order('mock:done quick', { max_cost: 4, title: 'quick' }));
      expect(refusal(parent.id, order('second', { max_cost: 3 }))).toMatch(/only \$[\d.]+ of the budget is left/);
      await waitFor(first.id, settled);
      // The first child settled far under its cap (a dry run costs cents at most), so its
      // reservation flows back and a second child of the same size fits.
      const second = dispatchOk(parent.id, order('mock:done second', { max_cost: 3 }));
      expect(store.getRun(second.id)?.dispatch?.budgetUsd).toBe(3);
    }, 60_000);

    it('honours the user’s intent: a lower in-flight cap, a total cap, and child defaults', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = await parkedRoot(20);
      store.updateRun(parent.id, {
        dispatch: { ...rootOf(parent.id, 20), intent: { maxSubtasks: 3, inFlight: 2, runner: 'codex', model: 'gpt-5', budgetUsd: 1.5 } },
      });
      // Two children in flight fill the USER's cap of 2, well under the engine's 4.
      for (let i = 0; i < 2; i += 1) {
        const child = store.createRun({ title: `in flight ${i}`, workflow: '(planned)', task: 't', steps: [] });
        store.updateRun(child.id, { status: 'running', dispatch: childOf(parent.id) });
      }
      expect(refusal(parent.id, order('a third at once'))).toContain('the cap is 2 per task (set by the user)');
      // With one settled, a third child fits in flight but is the tree's third and last.
      const [first] = childrenOf(parent.id);
      store.updateRun(first!.id, { status: 'done' });
      const third = dispatchOk(parent.id, order('the last one'));
      const record = store.getRun(third.id);
      // Defaults from the intent fill what the order left out.
      expect(record?.runner).toBe('codex');
      expect(record?.model).toBe('gpt-5');
      expect(record?.dispatch?.budgetUsd).toBe(1.5);
      // A fourth breaks the total cap, whatever is in flight.
      store.updateRun(third.id, { status: 'done' });
      expect(refusal(parent.id, order('one too many'))).toContain('the user capped it at 3');
      // An order that names its own runner, model and budget wins over the defaults.
      store.updateRun(parent.id, { dispatch: { ...rootOf(parent.id, 20), intent: { runner: 'codex', model: 'gpt-5', budgetUsd: 1.5 } } });
      const explicit = dispatchOk(parent.id, order('explicit', { runner: 'claude', model: 'opus', max_cost: 3 }));
      expect(store.getRun(explicit.id)?.runner).toBe('claude');
      expect(store.getRun(explicit.id)?.model).toBe('opus');
      expect(store.getRun(explicit.id)?.dispatch?.budgetUsd).toBe(3);
    }, 40_000);

    it('a child on another runner does not inherit the parent’s or the intent’s model (telemetry 43bdda11)', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = await parkedRoot(20);
      store.updateRun(parent.id, { runner: 'codex', model: 'gpt-5.6-luna' });
      // Same runner: the parent's model still follows.
      const same = dispatchOk(parent.id, order('same runner', { max_cost: 1 }));
      expect(store.getRun(same.id)?.runner).toBe('codex');
      expect(store.getRun(same.id)?.model).toBe('gpt-5.6-luna');
      store.updateRun(same.id, { status: 'done' });
      // `--runner claude` with no `--model`: Claude picks its own default.
      const switched = dispatchOk(parent.id, order('switched runner', { runner: 'claude', max_cost: 1 }));
      expect(store.getRun(switched.id)?.runner).toBe('claude');
      expect(store.getRun(switched.id)?.model).toBeUndefined();
      store.updateRun(switched.id, { status: 'done' });
      // An intent model belongs to the intent's runner, not to an order that names another.
      store.updateRun(parent.id, { dispatch: { ...rootOf(parent.id, 20), intent: { runner: 'codex', model: 'gpt-5.6-terra' } } });
      const fromIntent = dispatchOk(parent.id, order('intent runner', { max_cost: 1 }));
      expect(store.getRun(fromIntent.id)?.model).toBe('gpt-5.6-terra');
      store.updateRun(fromIntent.id, { status: 'done' });
      const overIntent = dispatchOk(parent.id, order('over the intent', { runner: 'claude', max_cost: 1 }));
      expect(store.getRun(overIntent.id)?.model).toBeUndefined();
    }, 40_000);

    it('a child inherits the parent’s account on the same runner, and --account overrides it (#1744)', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = await parkedRoot(20);
      store.updateRun(parent.id, { runner: 'codex', agentProfile: 'work' });
      const same = dispatchOk(parent.id, order('same runner', { max_cost: 1 }));
      expect(store.getRun(same.id)?.agentProfile).toBe('work');
      const picked = dispatchOk(parent.id, order('picked', { account: 'other', max_cost: 1 }));
      expect(store.getRun(picked.id)?.agentProfile).toBe('other');
      const switched = dispatchOk(parent.id, order('other runner', { runner: 'claude', max_cost: 1 }));
      expect(store.getRun(switched.id)?.agentProfile).toBeUndefined();
    }, 40_000);

    it('refuses an explicit --model its runner cannot run, and leaves matching pairs alone (#1578)', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const parent = await parkedRoot(20);
      store.updateRun(parent.id, { runner: 'codex', model: 'gpt-5.6-terra' });
      const before = store.listRuns().length;
      expect(refusal(parent.id, order('bad pair', { runner: 'claude', model: 'gpt-5.6-terra', max_cost: 1 }))).toContain('does not belong to runner "claude"');
      // The inherited runner is judged too: a codex parent with a claude model.
      expect(refusal(parent.id, order('inherited runner', { model: 'claude-opus-5-5', max_cost: 1 }))).toContain('does not belong to runner "codex"');
      expect(store.listRuns()).toHaveLength(before);
      const ok = dispatchOk(parent.id, order('good pair', { runner: 'codex', model: 'gpt-5.6-terra', max_cost: 1 }));
      expect(store.getRun(ok.id)?.model).toBe('gpt-5.6-terra');
      store.updateRun(ok.id, { status: 'done' });
      const noModel = dispatchOk(parent.id, order('no model', { runner: 'claude', max_cost: 1 }));
      expect(store.getRun(noModel.id)?.runner).toBe('claude');
    }, 40_000);

    it('a root started with an intent runs in a worktree even when the composer opted out, and its prompt carries the intent block', async () => {
      const record = start('mock:monitoring the user asked for a fan-out', undefined, { worktree: false, dispatchIntent: { maxSubtasks: 5 } });
      await waitFor(record.id, (r) => r?.activity === 'monitoring');
      const stored = store.getRun(record.id);
      expect(stored?.dispatch).toEqual({ rootRunId: record.id, intent: { maxSubtasks: 5 } });
      expect(stored?.worktree).toBeUndefined();
      expect(stored?.branch).toBeTruthy();
      expect(notes(record.id).some((n) => n.startsWith('worktree on'))).toBe(true);
    }, 40_000);

    it('refuses against a settled parent and while the feature is off', async () => {
      const parent = store.createRun({ title: 'done', workflow: 'quick-task', task: 't', steps: [] });
      store.updateRun(parent.id, { status: 'done', dispatch: rootOf(parent.id) });
      expect(refusal(parent.id, order('late'))).toContain('already settled');
      process.env.CEZ_DISPATCH = '0';
      expect(refusal(parent.id, order('off'))).toContain('CEZ_DISPATCH=0');
    });
  });

  // ---- reports and the settle→parent wake ----------------------------------------------------

  describe('reports', () => {
    it('does not report an idle-closed ask early, then reports exactly once after Continue settles it', async () => {
      const stdinFile = join(repoRoot, 'mock-stdin-ask-settle.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;

      const parent = await parkedRoot();
      const child = start('mock:ask which library?', childOf(parent.id), { autonomous: true });
      await waitFor(child.id, (r) => r?.status === 'waiting');

      const live = (manager as unknown as {
        active: Map<string, { idleClosed?: boolean; session?: { end(): void } }>;
      }).active.get(child.id);
      live!.idleClosed = true;
      live!.session!.end();
      await waitFor(child.id, (r) => r?.status === 'failed' && r.awaitingAnswerSince !== undefined);
      await waitFor(child.id, (r) => !manager.isActive(r?.id ?? child.id));
      expect(notes(parent.id).some((note) => note.includes('report received from task'))).toBe(false);

      expect(manager.continueRun(child.id, { text: 'mock:done use zod' })).toEqual({ ok: true });
      await waitFor(child.id, (r) => r?.status === 'done' || r?.status === 'review');
      await waitFor(parent.id, () => stdin(stdinFile).includes('Report from task'), 40_000);
      const reportNotes = notes(parent.id).filter((note) => note.includes('report received from task'));
      expect(reportNotes).toHaveLength(1);
      expect(store.getRun(child.id)?.awaitingAnswerSince).toBeUndefined();
    }, 60_000);

    it('reports an unanswered child exactly once when cancellation explicitly retires it', async () => {
      const stdinFile = join(repoRoot, 'mock-stdin-ask-cancel.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;

      const parent = await parkedRoot();
      const child = start('mock:ask which library?', childOf(parent.id), { autonomous: true });
      await waitFor(child.id, (r) => r?.status === 'waiting');
      expect(manager.cancel(child.id)).toBe(true);
      await waitFor(child.id, (r) => r?.status === 'cancelled');
      await waitFor(parent.id, (r) => (r?.dispatch?.pendingReports?.length ?? 0) === 1, 40_000);
      const reportNotes = notes(parent.id).filter((note) => note.includes('report received from task'));
      expect(reportNotes).toHaveLength(1);
      expect(stdin(stdinFile)).not.toContain('Report from task'); // cancellation never wakes a parent
      expect(store.getRun(child.id)?.awaitingAnswerSince).toBeUndefined();
    }, 60_000);

    it('reports an unanswered child exactly once when Finish explicitly retires it', async () => {
      const parent = await parkedRoot();
      const child = start('mock:ask which library?', childOf(parent.id), { autonomous: true });
      await waitFor(child.id, (r) => r?.status === 'waiting');
      expect(manager.finish(child.id)).toBe(true);
      await waitFor(child.id, (r) => r?.status === 'done' || r?.status === 'review');
      await waitFor(parent.id, () => notes(parent.id).some((note) => note.includes('report received from task')), 40_000);
      const reportNotes = notes(parent.id).filter((note) => note.includes('report received from task'));
      expect(reportNotes).toHaveLength(1);
      expect(store.getRun(child.id)?.awaitingAnswerSince).toBeUndefined();
    }, 60_000);

    it('records a child’s own report and delivers it into the parent’s open session at settle', async () => {
      const stdinFile = join(repoRoot, 'mock-stdin.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;

      const parent = await parkedRoot();
      const child = start('mock:pause mock:done take the left flank', childOf(parent.id));
      await waitFor(child.id, (r) => r?.status === 'running');
      expect(
        manager.recordReport(child.id, {
          status: 'done',
          result: 'Took the left flank; the login handler now answers 401.',
          evidence: ['npm test -- auth → 12 passed'],
          side_effects: [],
          errors: [],
          suggestions: [],
          verdict: undefined,
        }),
      ).toBe(true);
      await waitFor(child.id, settled, 40_000);

      await waitFor(parent.id, () => stdin(stdinFile).includes('Report from task'));
      const text = delivered(stdinFile, 'Report from task');
      expect(text).toContain(`"${store.getRun(child.id)?.title}"`);
      expect(text).toContain(child.id);
      expect(text).toContain('status done');
      expect(text).toContain('evidence: npm test -- auth → 12 passed');
      // The branch is what makes a report actionable — it is what the parent has to merge.
      expect(text).toContain(`branch ${store.getRun(child.id)?.branch}`);
      // Delivering wakes the monitor: it is working again, not parked.
      expect(store.getRun(parent.id)?.activity).toBeUndefined();
      expect(notes(parent.id).some((n) => n.startsWith('report received from task'))).toBe(true);
      // Persist-then-ACK: the live session taking it retires the pending entry.
      await waitFor(parent.id, (r) => (r?.dispatch?.pendingReports?.length ?? 0) === 0);
      // And the tree directory has the report file.
      expect(readFileSync(join(treeDirOf(parent.id), 'units', child.id.slice(0, 8), 'report.md'), 'utf8')).toContain('"status": "done"');
    }, 60_000);

    it('refuses a report from a run outside any tree', () => {
      const plain = store.createRun({ title: 'plain', workflow: 'quick-task', task: 't', steps: [] });
      expect(manager.recordReport(plain.id, { status: 'done', result: 'x', evidence: [], side_effects: [], errors: [], suggestions: [] })).toBe(false);
    });

    it('uses the parent credential context for child state, prompts and tree files', async () => {
      const parent = await parkedRoot();
      const key = 'synthetic-dispatch-order-key';
      store.registerManagedRunSecret(parent.id, key);
      const dispatched = manager.dispatch(parent.id, {
        objective: `${'x'.repeat(112)} ${key}\nImplement the fixture.`,
        scope: `Scope ${key}`,
        success_criteria: `Success ${key}`,
        required_evidence: `Evidence ${key}`,
        allowed_tools: ['Read'],
      });
      expect('id' in dispatched).toBe(true);
      if (!('id' in dispatched)) return;
      started.push(dispatched.id);
      const record = store.getRun(dispatched.id);
      const orderFile = readFileSync(join(treeDirOf(parent.id), 'units', dispatched.id.slice(0, 8), 'order.md'), 'utf8');
      expect(record?.title).toBe('x'.repeat(112));
      expect(record?.workflowDef?.steps[0]?.allowedTools).toEqual(['Read']);
      expect(record?.task).toContain('Implement the fixture.');
      expect(record?.task).toContain('Evidence [REDACTED]');
      expect(orderFile).toContain('Success [REDACTED]');
      expect(JSON.stringify(record)).not.toContain(key);
      expect(orderFile).not.toContain(key);
    });

    it.each(['--tools', '--model'] as const)('rejects a credential-bearing %s before it reaches child state', (flag) => {
      const parent = store.createRun({ title: 'parent', workflow: 'w', task: 'work', steps: [] });
      const key = 'synthetic-control-key';
      store.registerManagedRunSecret(parent.id, key);
      const dispatched = manager.dispatch(parent.id, {
        objective: 'continue work',
        ...(flag === '--tools' ? { allowed_tools: [`Bash(fixtures/${key})`] } : { model: `custom-${key}` }),
      });
      if ('id' in dispatched) started.push(dispatched.id);
      expect(dispatched).toEqual({ refused: `dispatch received a credential in ${flag}` });
      expect(childrenOf(parent.id)).toEqual([]);
      expect(notes(parent.id).join('\n')).not.toContain(key);
    });

    it.each(['explicit report', 'handoff fallback'] as const)('sanitizes a managed credential before publishing the %s', async (source) => {
      const dataDir = join(repoRoot, '.ai/cezar');
      const stdinFile = join(repoRoot, 'mock-stdin-dispatch-publication.ndjson');
      for (const name of ['CEZ_MOCK_STDIN_FILE', 'CEZ_REDACT_SECRETS']) savedEnv[name] = process.env[name];
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;
      process.env.CEZ_REDACT_SECRETS = '0';
      const key = 'fixture-dispatch-"credential';
      const endpoint = 'https://gateway.example.test';
      const account = {
        id: source === 'explicit report' ? 'dispatch-explicit-fixture' : 'dispatch-fallback-fixture',
        provider: 'claude' as const,
        path: join(repoRoot, '.agent-fixture'),
        addedAt: '2026-12-03T00:00:00.000Z',
      };
      mkdirSync(account.path);
      await saveApiKeyAccount(account, { endpoint, key }, { endpoint, models: [], auth: 'bearer', state: 'connected' }, async () => {
        await mergeWriteAgentAccounts((registry) => {
          registry.accounts.push({
            id: account.id, provider: account.provider, configDir: account.path, label: 'Fixture',
            addedAt: account.addedAt, managed: true, apiKeyAccount: true,
          });
        });
      });

      try {
        const parent = await parkedRoot();
        const child = start('mock:pause mock:done publication fixture work', childOf(parent.id), { agentProfile: account.id });
        await waitFor(child.id, () => stdin(stdinFile).includes('publication fixture work'));
        if (source === 'explicit report') {
          expect(manager.recordReport(child.id, {
            status: 'done',
            result: `Finished ${key}`,
            evidence: [JSON.stringify({ diagnostic: key })],
            side_effects: [key], errors: [key], suggestions: [key], recommended_next_action: key,
            verdict: 'approve',
          })).toBe(true);
          const report = store.getRun(child.id)?.dispatch?.report;
          expect(report).toMatchObject({ status: 'done', verdict: 'approve', result: 'Finished [REDACTED]' });
          expect(JSON.stringify(report)).not.toContain('fixture-dispatch-');
          store.flush();
          expect(readFileSync(join(dataDir, 'runs.json'), 'utf8')).not.toContain('fixture-dispatch-');
        } else {
          writeFileSync(handoffPath(dataDir, child.id), `## Resume notes\n\nFinished ${key}\n`);
        }

        await waitFor(child.id, settled, 40_000);
        await waitFor(parent.id, () => stdin(stdinFile).includes('Report from task'));
        const text = delivered(stdinFile, 'Report from task');
        expect(text).toContain('Finished [REDACTED]');
        expect(text).not.toContain('fixture-dispatch-');
        const reportFile = readFileSync(join(treeDirOf(parent.id), 'units', child.id.slice(0, 8), 'report.md'), 'utf8');
        expect(reportFile).toContain('Finished [REDACTED]');
        expect(reportFile).not.toContain('fixture-dispatch-');
      } finally {
        await removeApiKeyAccount(account, async () => {
          await mergeWriteAgentAccounts((registry) => {
            registry.accounts = registry.accounts.filter(({ id }) => id !== account.id);
          });
        });
      }
    }, 60_000);

    it('persists a pending report for a parent with no session, and flushes it into its next prompt', async () => {
      const stdinFile = join(repoRoot, 'mock-stdin-flush.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;

      // A parent that already FINISHED: no session, so the report can only be persisted.
      const parent = start('mock:done first pass');
      store.updateRun(parent.id, { dispatch: rootOf(parent.id) });
      await waitFor(parent.id, settled);
      const child = start('mock:done take the right flank', childOf(parent.id));
      await waitFor(child.id, settled);
      // Rung 4 of the delivery ladder: a finished parent is continued with the report.
      await waitFor(parent.id, () => stdin(stdinFile).includes('Report from task'), 40_000);
      const text = delivered(stdinFile, 'Report from task');
      expect(text).toContain(child.id);
    }, 60_000);

    // spec 2026-11-04-idle-closed-attention-state § Revision: an idle park reopens on a report too.
    it('reopens an idle-parked parent with a child’s report', async () => {
      const stdinFile = join(repoRoot, 'mock-stdin-idle.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;

      const parent = start('mock:done first pass');
      store.updateRun(parent.id, { dispatch: rootOf(parent.id) });
      await waitFor(parent.id, settled);
      await waitFor(parent.id, () => !manager.isActive(parent.id));
      // The record an idle close leaves: still `waiting`, no process.
      store.updateRun(parent.id, { status: 'waiting' });
      store.updateRun(parent.id, { status: 'waiting', idleClosedAt: new Date().toISOString() });
      expect(store.getRun(parent.id)?.idleClosedAt).toBeDefined();

      const child = start('mock:done take the right flank', childOf(parent.id));
      await waitFor(child.id, settled);
      await waitFor(parent.id, () => stdin(stdinFile).includes('Report from task'), 40_000);
      expect(delivered(stdinFile, 'Report from task')).toContain(child.id);
      expect(store.getRun(parent.id)?.idleClosedAt).toBeUndefined();
    }, 60_000);

    it('forwards a settled child’s suggestions to the root’s inbox', async () => {
      const parent = await parkedRoot();
      const child = start('mock:pause mock:done take the right flank', childOf(parent.id));
      await waitFor(child.id, (r) => r?.status === 'running');
      manager.recordReport(child.id, {
        status: 'done',
        result: 'done',
        evidence: [],
        side_effects: [],
        errors: [],
        suggestions: ['split billing out of this order — it is a task of its own'],
      });
      await waitFor(child.id, settled, 40_000);
      const files = readdirSync(join(treeDirOf(parent.id), 'inbox', 'root'));
      const suggestion = files.find((name) => name.includes('suggestions'));
      expect(suggestion).toBeTruthy();
      expect(readFileSync(join(treeDirOf(parent.id), 'inbox', 'root', suggestion!), 'utf8')).toContain('split billing out of this order');
    }, 60_000);
  });

  // ---- the tree directory (the filesystem channel) -------------------------------------------

  describe('the tree directory', () => {
    it('wakes a parked parent when a file lands in its inbox', async () => {
      const stdinFile = join(repoRoot, 'mock-stdin-inbox.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;

      const parent = await parkedRoot();
      // A child whose turn ends is the SIGNAL: it wrote into the root's inbox, then finished.
      const inbox = join(treeDirOf(parent.id), 'inbox', 'root');
      mkdirSync(inbox, { recursive: true });
      writeFileSync(join(inbox, 'scope-question.md'), '# Scope\n\nMay I touch billing?\n');
      const child = start('mock:done take the left flank', childOf(parent.id));
      await waitFor(child.id, settled);
      await waitFor(parent.id, () => stdin(stdinFile).includes('Tree inbox'));
      expect(delivered(stdinFile, 'Tree inbox')).toContain(join(inbox, 'scope-question.md'));
      expect(store.getRun(parent.id)?.dispatch?.inboxSeenAt).toBeTruthy();
      expect(notes(parent.id).some((n) => n.includes('new tree inbox message'))).toBe(true);
    }, 60_000);

    it('hands a working task its own inbox at turn end instead of parking it', async () => {
      const stdinFile = join(repoRoot, 'mock-stdin-own-inbox.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;
      const root = store.createRun({ title: 'root', workflow: 'quick-task', task: 'hold', steps: [] });
      store.updateRun(root.id, { status: 'waiting', dispatch: rootOf(root.id) });
      const child = start('mock:pause work on it', childOf(root.id), { autonomous: true });
      await waitFor(child.id, () => stdin(stdinFile).includes('work on it'));
      const inbox = join(treeDirOf(root.id), 'inbox', child.id.slice(0, 8));
      mkdirSync(inbox, { recursive: true });
      writeFileSync(join(inbox, 'from-parent.md'), '# Redirect\n\nStop at the API layer.\n');
      await waitFor(child.id, settled, 40_000);
      expect(store.getRun(child.id)?.status).toBe('done'); // the mock answers a digest with DONE
      expect(delivered(stdinFile, '## Tree inbox')).toContain('from-parent.md');
      expect(notes(child.id).some((n) => n.startsWith('tree inbox digest delivered into the session at turn end'))).toBe(true);
    }, 60_000);

    // #997: the Guard park wins over an inbox delivery even when task-reference lines trail the
    // marker. The guard runs BEFORE the ask is resolved and a delivery auto-continues the turn,
    // so reading the raw text there let a sibling's message answer the question instead of the
    // human — and suppressed the ask card the normalization had just recovered.
    it('keeps a Guard question ahead of an inbox delivery when task references trail it', async () => {
      const stdinFile = join(repoRoot, 'mock-stdin-own-inbox-ask-refs.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;
      const root = store.createRun({ title: 'root', workflow: 'quick-task', task: 'hold', steps: [] });
      store.updateRun(root.id, { status: 'waiting', dispatch: rootOf(root.id) });
      const child = start('mock:pause mock:ask-refs which library?', childOf(root.id), { autonomous: true });
      await waitFor(child.id, () => stdin(stdinFile).includes('which library?'));
      const inbox = join(treeDirOf(root.id), 'inbox', child.id.slice(0, 8));
      mkdirSync(inbox, { recursive: true });
      writeFileSync(join(inbox, 'from-parent.md'), '# Redirect\n\nStop at the API layer.\n');
      await waitFor(child.id, (r) => r?.status === 'waiting', 40_000);
      expect(store.getRun(child.id)?.dispatch?.pendingAsk?.questions).toHaveLength(1);
      expect(notes(child.id).some((n) => n.startsWith('tree inbox digest delivered into the session at turn end'))).toBe(false);
    }, 60_000);

    it('keeps an inbox delivery ahead of a monitoring park at turn end', async () => {
      const stdinFile = join(repoRoot, 'mock-stdin-own-inbox-monitoring.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;
      const root = store.createRun({ title: 'root', workflow: 'quick-task', task: 'hold', steps: [] });
      store.updateRun(root.id, { status: 'waiting', dispatch: rootOf(root.id) });
      const child = start('mock:pause mock:monitoring keep watching', childOf(root.id), { autonomous: true });
      await waitFor(child.id, () => stdin(stdinFile).includes('keep watching'));
      const inbox = join(treeDirOf(root.id), 'inbox', child.id.slice(0, 8));
      mkdirSync(inbox, { recursive: true });
      writeFileSync(join(inbox, 'from-parent.md'), '# Redirect\n\nKeep going with the parent\'s latest instruction.\n');

      // The note is persisted immediately after sendMessage accepts the delivery, while the
      // mock's stdin writer may flush its JSON line a tick later. Wait for the actual inbound
      // evidence before asking `delivered` to parse the file; otherwise the regression itself
      // races the fixture and can report a false failure under suite load.
      await waitFor(child.id, () => stdin(stdinFile).includes('## Tree inbox'), 40_000);
      expect(delivered(stdinFile, '## Tree inbox')).toContain('from-parent.md');
      expect(notes(child.id).some((n) => n.startsWith('tree inbox digest delivered into the session at turn end'))).toBe(true);
      expect(store.getRun(child.id)?.activity).toBeUndefined();
    }, 60_000);

    it('tells a parked parent, through its inbox, that a child is blocked on the Guard', async () => {
      const stdinFile = join(repoRoot, 'mock-stdin-blocked.ndjson');
      savedEnv.CEZ_MOCK_STDIN_FILE = process.env.CEZ_MOCK_STDIN_FILE;
      process.env.CEZ_MOCK_STDIN_FILE = stdinFile;
      const parent = await parkedRoot();
      const child = start('mock:ask which library?', childOf(parent.id), { autonomous: true });
      await waitFor(child.id, (r) => r?.status === 'waiting');
      expect(store.getRun(child.id)?.dispatch?.pendingAsk?.questions).toHaveLength(1);
      expect(store.getRun(child.id)?.attentionRequest?.requestId).toBe(store.getRun(child.id)?.dispatch?.pendingAsk?.requestId);
      const rootInbox = join(treeDirOf(parent.id), 'inbox', 'root');
      const blocked = readdirSync(rootInbox).find((name) => name.includes('blocked-on-a-guard'));
      expect(blocked).toBeTruthy();
      await waitFor(parent.id, () => stdin(stdinFile).includes('## Tree inbox'));
      expect(store.getRun(child.id)?.status).toBe('waiting'); // nothing answered its question
    }, 60_000);
  });

  // ---- the pending question (the Guard) ------------------------------------------------------

  describe('pendingAsk', () => {
    it('native attention persists a snapshot without Guard routing or waking the parent', async () => {
      const parent = await parkedRoot();
      delete process.env.CEZ_DRY_RUN;
      process.env.CEZ_CODEX_BIN = join(import.meta.dirname, '../core/__fixtures__/codex/mock-codex-app-server.mjs');
      const child = start('mock:native-codex-ask choose a library', childOf(parent.id), { runner: 'codex' });
      await waitFor(child.id, (r) => r?.status === 'waiting');
      // Any later parent wake/continuation must still use the bundled dry-run runner.
      process.env.CEZ_DRY_RUN = '1';
      const parked = store.getRun(child.id);
      expect(parked?.attentionRequest?.questions.length).toBeGreaterThan(0);
      expect(parked?.dispatch?.pendingAsk).toBeUndefined();
      const rootInbox = join(treeDirOf(parent.id), 'inbox', 'root');
      expect(existsSync(rootInbox) && readdirSync(rootInbox).some((name) => name.includes('blocked-on-a-guard'))).toBe(false);
      expect(store.getRun(parent.id)?.activity).toBe('monitoring');
      expect(manager.sendMessage(child.id, [{ type: 'text', text: 'Library: Vitest' }])).toBe(true);
      expect(store.getRun(child.id)?.attentionRequest).toBeUndefined();
    }, 40_000);

    it('records a dispatched run’s question when it parks and clears it when an answer is delivered', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const record = start('mock:ask which library?', rootOf('m8'), { autonomous: true });
      await waitFor(record.id, (r) => r?.status === 'waiting');
      expect(store.getRun(record.id)?.dispatch?.pendingAsk?.questions).toHaveLength(1);
      expect(manager.sendMessage(record.id, [{ type: 'text', text: 'mock:done use date-fns' }])).toBe(true);
      expect(store.getRun(record.id)?.dispatch?.pendingAsk).toBeUndefined();
      await waitFor(record.id, settled);
    }, 40_000);

    // A card may now carry up to ASK_MAX_QUESTIONS, but this RECORD field may not: it is read
    // back by an all-or-nothing index parser, so an over-long list in a fresh `runs.json` would
    // cost an older cezar every task in the project, not just the park.
    it('truncates a six-question park to the record’s bound and counts the rest', async () => {
      const parent = await parkedRoot();
      const child = start('mock:ask-many pick a path', childOf(parent.id), { autonomous: true });
      await waitFor(child.id, (r) => r?.status === 'waiting');
      const parked = store.getRun(child.id);
      expect(parked?.dispatch?.pendingAsk?.questions).toHaveLength(PENDING_ASK_MAX_QUESTIONS);
      expect(parked?.dispatch?.pendingAsk?.omittedQuestions).toBe(6 - PENDING_ASK_MAX_QUESTIONS);
      // The point of the truncation: the record still parses, so the index keeps every task.
      expect(runRecordSchema.safeParse(parked).success).toBe(true);
      // Nothing is hidden from the parent — the Guard inbox message is a file under no schema.
      const rootInbox = join(treeDirOf(parent.id), 'inbox', 'root');
      const guard = readdirSync(rootInbox).find((name) => name.includes('blocked-on-a-guard'));
      expect(guard).toBeTruthy();
      const body = readFileSync(join(rootInbox, guard!), 'utf8');
      for (let index = 0; index < 6; index += 1) {
        expect(body).toContain(`Decision ${index} — which way?`);
      }
    }, 60_000);
  });

  // ---- brakes -------------------------------------------------------------------------------

  it('parks an over-budget run at waiting — no autonomous nudge, no wake timer', async () => {
    reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
    const record = start('mock:monitoring keep going', rootOf('m6', 0), { autonomous: true });
    await waitFor(record.id, (r) => r?.status === 'waiting');
    expect(store.getRun(record.id)?.dispatch?.overBudget).toBe(true);
    expect(store.getRun(record.id)?.activity).toBeUndefined();
    expect(activeState(record.id)?.monitoringWakeTimer).toBeUndefined();
    expect(notes(record.id).some((n) => n.startsWith('budget spent'))).toBe(true);
  }, 40_000);

  it('cancels a whole subtree, deepest first', async () => {
    const root = start('mock:monitoring hold', rootOf('m7'));
    await waitFor(root.id, (r) => r?.activity === 'monitoring');
    const child = store.createRun({ title: 'child', workflow: '(planned)', task: 't', steps: [] });
    store.updateRun(child.id, { status: 'waiting', dispatch: childOf(root.id) });
    const grandchild = store.createRun({ title: 'grandchild', workflow: '(planned)', task: 't', steps: [] });
    store.updateRun(grandchild.id, { status: 'queued', dispatch: { rootRunId: root.id, parentRunId: child.id } });
    // Queued in the manager's own queue so `cancel` has something to drop.
    (manager as unknown as { queue: string[] }).queue.push(grandchild.id);
    expect(manager.cancel(root.id)).toBe(true);
    expect(store.getRun(grandchild.id)?.status).toBe('cancelled');
    await waitFor(root.id, (r) => r?.status === 'cancelled');
  }, 40_000);

  it('stops only the selected run when requested by scoped checklist removal', async () => {
    const root = start('mock:monitoring hold', rootOf('removal'));
    await waitFor(root.id, (run) => run?.activity === 'monitoring');
    const child = store.createRun({ title: 'Unrelated work', workflow: '(planned)', task: 't', steps: [] });
    store.updateRun(child.id, { status: 'queued', dispatch: childOf(root.id) });
    (manager as unknown as { queue: string[] }).queue.push(child.id);
    expect(manager.cancel(root.id, { onlyRun: true })).toBe(true);
    await waitFor(root.id, (run) => run?.status === 'cancelled');
    expect(store.getRun(child.id)?.status).not.toBe('cancelled');
  }, 40_000);

  // ---- the Guard: an autonomous dispatched run never answers its own CEZ:ASK ------------------

  describe('the Guard', () => {
    it('parks a dispatched run at waiting with the ask card instead of nudging it onward', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const record = start('mock:ask which library?', rootOf('m9'), { autonomous: true });
      await waitFor(record.id, (r) => r?.status === 'waiting');
      expect(notes(record.id).some((n) => n.includes('autonomous — continuing'))).toBe(false);
    }, 40_000);

    it('leaves a NON-dispatch autonomous run auto-continuing, exactly as before', async () => {
      reboot({ maxParallel: 1, maxMonitoringSessions: 0 });
      const record = start('mock:ask mock:autonomous which library?', undefined, { autonomous: true });
      await waitFor(record.id, settled);
      expect(notes(record.id).some((n) => n.includes('autonomous — continuing'))).toBe(true);
    }, 40_000);
  });

  // ---- the counterweight ---------------------------------------------------------------------

  describe('a run with no dispatch is untouched', () => {
    it('settles the way it always did, with no tree directory and no dispatch env', async () => {
      const record = start('mock:done plain task');
      await waitFor(record.id, settled);
      expect(store.getRun(record.id)?.dispatch).toBeUndefined();
      expect(existsSync(join(repoRoot, '.ai/cezar/dispatch'))).toBe(false);
    }, 40_000);
  });
});
