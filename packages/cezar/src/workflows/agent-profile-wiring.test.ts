import { buildChildEnv } from '../core/agent-env.ts';
import * as trackerAccess from '../server/tracker/task-access.ts';
import { TrackerAgentBindingError } from '../server/tracker/agent-credentials.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { agentAccountsPath } from '../paths.ts';
import { mergeWriteAgentAccounts } from '../workspace/agent-accounts.ts';
import { registerProject } from '../workspace/projects.ts';
import { RunManager } from './run.ts';
import { RUN_SCOPED_ENV } from './run-env-keys.ts';

const trackerAssociation = { kind: 'jira' as const, connectionId: 'c', source: { id: 'cloud', webUrl: 'https://example.atlassian.net' }, externalId: '1', externalName: 'Sam' };

/**
 * Which agent account a STEP spawns under (spec 2026-07-29-agent-profiles).
 *
 * Exercised at the `agentEnvForStep` seam rather than through a real run: the point under test is
 * the resolution order and the exact variable handed to the child, and a full dry-run would prove
 * neither (the mock CLI does not echo its environment).
 */
describe('RunManager agent-profile resolution', () => {
  const savedHome = process.env.CEZ_HOME;
  const savedApiUrl = process.env.CEZ_API_URL;
  const savedBin = process.env.CEZ_BIN;
  let home: string;
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;

  /** The private seam — same access pattern the auto-naming tests use. */
  type Seam = {
    agentEnvForStep(
      runId: string,
      backend: 'claude' | 'codex' | 'opencode',
      options?: { generateFollowups?: boolean; recordedProfileId?: string },
    ): Promise<{ env: Record<string, string>; trackerContext?: string; profileId: string }>;
  };
  const seam = () => manager as unknown as Seam;

  beforeEach(async () => {
    // A cockpit task's own address must not leak into the zero-config env these tests pin.
    vi.stubEnv('CEZ_API_URL', undefined);
    vi.stubEnv('CEZ_BIN', undefined);
    // Host config an agent inherits (CEZ_* rides through): a suite run inside a task with it on
    // must still see the zero-config env pinned below.
    vi.stubEnv('CEZ_AGENT_OTEL_CONTEXT', undefined);
    home = mkdtempSync(join(realpathSync(tmpdir()), 'cez-profile-wiring-home-'));
    repoRoot = mkdtempSync(join(realpathSync(tmpdir()), 'cez-profile-wiring-repo-'));
    process.env.CEZ_HOME = home;
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    await registerProject(repoRoot);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    store.flush();
    for (const dir of [home, repoRoot]) rmSync(dir, { recursive: true, force: true });
    if (savedHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = savedHome;
    if (savedApiUrl === undefined) delete process.env.CEZ_API_URL;
    else process.env.CEZ_API_URL = savedApiUrl;
    if (savedBin === undefined) delete process.env.CEZ_BIN;
    else process.env.CEZ_BIN = savedBin;
  });

  const addAccount = async (id: string, provider: 'claude' | 'codex', dir: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), '{}', 'utf8');
    await mergeWriteAgentAccounts((store) => {
      store.accounts.push({ id, provider, configDir: dir, label: id, addedAt: '' });
    });
  };

  const selectAccount = async (provider: 'claude' | 'codex', id: string) => {
    await mergeWriteAgentAccounts((store) => {
      const root = realpathSync(repoRoot);
      store.selections[root] = { ...store.selections[root], [provider]: id };
    });
  };

  const newRun = (over: Parameters<RunManager['startRun']>[1] = { task: 't' }) =>
    store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: over.task,
      runner: over.runner,
      agentProfile: over.agentProfile,
      steps: [{ id: 'work', name: 'work', kind: 'agent' }],
    });

  it('keeps the automation CLI reachable when Dispatch is disabled globally and for the run (#2382)', async () => {
    vi.stubEnv('CEZ_DISPATCH', '0');
    vi.stubEnv('CEZ_AUTOMATIONS', '1');
    vi.stubEnv('CEZ_API_URL', 'http://127.0.0.1:3456');
    const run = newRun();
    store.updateRun(run.id, { dispatchAuthorized: false });

    const { env } = await seam().agentEnvForStep(run.id, 'claude');

    expect(env.CEZ_API_URL).toBe('http://127.0.0.1:3456');
  });

  it('creates the dispatch tree dir before an env names it (#1485)', async () => {
    const run = newRun();
    store.updateRun(run.id, { dispatch: { rootRunId: run.id } });
    const { env } = await seam().agentEnvForStep(run.id, 'claude');
    expect(env.CEZ_TREE_DIR).toBe(join(repoRoot, '.ai/cezar/dispatch', run.id));
    expect(existsSync(env.CEZ_TREE_DIR!)).toBe(true);
  });

  it('keeps tracker context and scoped access on steps and continuations when Dispatch is denied (#2382)', async () => {
    vi.stubEnv('CEZ_API_URL', 'http://127.0.0.1:3456');
    vi.stubEnv('CEZ_BIN', '/synthetic/cezar.js');
    const read = vi.spyOn(trackerAccess, 'trackerTaskContext').mockResolvedValue({ issueId: '100', statusId: 'todo', fetchedAt: new Date().toISOString(), comments: [], transitions: [], limitations: [], item: { kind: 'issue', id: 'SAM-1', title: 'Example', body: 'Current requirements', bodyTruncated: false, unsupportedContent: false, url: 'https://example.com', labels: [], author: '', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', status: 'To Do' } });
    const run = newRun();
    store.updateRun(run.id, { status: 'running', dispatchAuthorized: false, automationTracker: { automationId: 'a', automationRevision: 1, receiptId: 'r', provider: 'jira', key: 'SAM-1', issueId: '100', association: trackerAssociation, access: { version: 1, writes: [] }, url: 'https://example.com' } });
    const first = await seam().agentEnvForStep(run.id, 'claude');
    // The context rides in a file the note points at, never inline in the prompt or argv.
    const contextFile = join(repoRoot, '.ai/cezar/runs', `${run.id}.tracker-context.json`);
    expect(first.trackerContext).toContain(contextFile);
    expect(first.trackerContext).not.toContain('Current requirements');
    expect(JSON.parse(readFileSync(contextFile, 'utf8')).item.body).toBe('Current requirements');
    expect(first.env.CEZ_API_URL).toBe('http://127.0.0.1:3456');
    expect(first.env.JIRA_API_TOKEN).toBeUndefined();
    expect(first.env.LINEAR_API_KEY).toBeUndefined();
    expect(manager.trackerTaskForCapability(first.env.CEZ_TRACKER_CAPABILITY)?.id).toBe(run.id);
    expect(manager.trackerTaskForCapability('forged')).toBeUndefined();
    expect(store.appendEvent(run.id, { type: 'note', message: first.env.CEZ_TRACKER_CAPABILITY! }).message).toBe('[REDACTED]');
    const resumed = await seam().agentEnvForStep(run.id, 'claude', { recordedProfileId: 'default' });
    expect(read).toHaveBeenCalledTimes(2);
    expect(manager.trackerTaskForCapability(first.env.CEZ_TRACKER_CAPABILITY)).toBeUndefined();
    expect(manager.trackerTaskForCapability(resumed.env.CEZ_TRACKER_CAPABILITY)?.id).toBe(run.id);
    const active = (manager as unknown as { active: Map<string, unknown> }).active;
    active.set(run.id, {});
    const parallelA = await seam().agentEnvForStep(run.id, 'claude');
    const parallelB = await seam().agentEnvForStep(run.id, 'codex');
    expect(manager.trackerTaskForCapability(parallelA.env.CEZ_TRACKER_CAPABILITY)?.id).toBe(run.id);
    expect(manager.trackerTaskForCapability(parallelB.env.CEZ_TRACKER_CAPABILITY)?.id).toBe(run.id);
    active.set(run.id, {});
    expect(manager.trackerTaskForCapability(parallelA.env.CEZ_TRACKER_CAPABILITY)).toBeUndefined();
    active.delete(run.id);
    store.updateRun(run.id, { status: 'done' });
    expect(manager.trackerTaskForCapability(resumed.env.CEZ_TRACKER_CAPABILITY)).toBeUndefined();
  });

  it('preserves a waiting live session grant across another tracker launch', async () => {
    vi.stubEnv('CEZ_API_URL', 'http://127.0.0.1:3456');
    vi.stubEnv('CEZ_BIN', '/synthetic/cezar.js');
    vi.spyOn(trackerAccess, 'trackerTaskContext').mockRejectedValue(new TrackerAgentBindingError('Offline'));
    const active = (manager as unknown as { active: Map<string, unknown> }).active;
    const start = () => {
      const run = newRun();
      store.updateRun(run.id, { status: 'running', automationTracker: { automationId: 'a', automationRevision: 1, receiptId: 'r', provider: 'jira', key: 'SAM-1', issueId: '100', association: trackerAssociation, access: { version: 1, writes: [] }, url: 'https://example.com' } });
      active.set(run.id, { cancelled: false, cwd: repoRoot, currentStepId: 'work', session: { open: true, sendMessage: () => true } });
      return run;
    };
    const first = start();
    const token = (await seam().agentEnvForStep(first.id, 'claude')).env.CEZ_TRACKER_CAPABILITY;
    expect(manager.trackerTaskForCapability(token)?.id).toBe(first.id);
    store.updateRun(first.id, { status: 'waiting' });
    expect(manager.trackerTaskForCapability(token)).toBeUndefined();
    await seam().agentEnvForStep(start().id, 'claude');
    const delivery = manager as unknown as { deliverMessage(id: string, content: { type: 'text'; text: string }[], userAuthored: boolean): boolean };
    expect(delivery.deliverMessage(first.id, [{ type: 'text', text: 'continue' }], false)).toBe(true);
    expect(manager.trackerTaskForCapability(token)?.id).toBe(first.id);
    active.set(first.id, {});
    expect(manager.trackerTaskForCapability(token)).toBeUndefined();
    active.clear();
  });

  it('does not forward or persist an inherited capability in an unbound nested run', async () => {
    const parentGrant = '11111111-1111-4111-8111-11111111111122222222-2222-4222-8222-222222222222';
    vi.stubEnv('CEZ_TRACKER_CAPABILITY', parentGrant);
    const nestedStore = RunStore.open(join(repoRoot, 'nested/.ai/cezar'));
    const nestedManager = new RunManager(nestedStore, repoRoot);
    const run = nestedStore.createRun({ title: 'unbound', workflow: 'quick-task', task: 't', steps: [] });
    const profile = await (nestedManager as unknown as Seam).agentEnvForStep(run.id, 'codex');
    expect(buildChildEnv({ backend: 'codex', extraEnv: profile.env }).CEZ_TRACKER_CAPABILITY).toBeUndefined();
    expect(nestedStore.appendEvent(run.id, { type: 'note', message: parentGrant }).message).toBe('[REDACTED]');
    nestedStore.flush();
  });

  it.each(['normal', 'delete', 'replace'])('fences delayed tracker context on %s', async action => {
    vi.stubEnv('CEZ_API_URL', 'http://127.0.0.1:3456');
    vi.stubEnv('CEZ_BIN', '/synthetic/cezar.js');
    const read = vi.spyOn(trackerAccess, 'trackerTaskContext').mockResolvedValue({ issueId: '100', statusId: 'todo', fetchedAt: new Date().toISOString(), comments: [], transitions: [], limitations: [], item: { kind: 'issue', id: 'SAM-1', title: 'Example', body: 'Current requirements', bodyTruncated: false, unsupportedContent: false, url: 'https://example.com', labels: [], author: '', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', status: 'To Do' } });
    const run = newRun();
    store.updateRun(run.id, { status: 'running', automationTracker: { automationId: 'a', automationRevision: 1, receiptId: 'r', provider: 'jira', key: 'SAM-1', issueId: '100', association: trackerAssociation, access: { version: 1, writes: [] }, url: 'https://example.com' } });

    let release!: (value: Awaited<ReturnType<typeof trackerAccess.trackerTaskContext>>) => void;
    let entered!: () => void;
    const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
    const snapshot = await read.getMockImplementation()!('ignored', store.getRun(run.id)!.automationTracker!);
    read.mockImplementation(() => { entered(); return new Promise(resolve => { release = resolve; }); });
    const active = (manager as unknown as { active: Map<string, unknown> }).active;
    active.set(run.id, { cancelled: false, interrupt() {} });
    const pending = seam().agentEnvForStep(run.id, 'claude');
    await enteredPromise;
    if (action === 'delete') {
      expect(await manager.cancelAndWait(run.id)).toBe(true);
      expect(store.deleteRun(run.id)).toBe(true);
    }
    if (action === 'replace') active.set(run.id, {});
    release(snapshot);
    const result = await pending;
    if (action !== 'normal') expect(result.env.CEZ_TRACKER_CAPABILITY).toBeUndefined();
    const contextFile = join(repoRoot, '.ai/cezar/runs', `${run.id}.tracker-context.json`);
    if (action !== 'normal') expect(() => readFileSync(contextFile, 'utf8')).toThrow();
    else expect(JSON.parse(readFileSync(contextFile, 'utf8')).item.body).toBe('Current requirements');
  });

  it('starts and continues a legacy or unreadable tracker run with a note instead of failing', async () => {
    vi.stubEnv('CEZ_API_URL', 'http://127.0.0.1:3456');
    vi.stubEnv('CEZ_BIN', '/synthetic/cezar.js');
    const legacy = newRun();
    store.updateRun(legacy.id, { automationTracker: { automationId: 'a', automationRevision: 1, receiptId: 'r', provider: 'jira', key: 'SAM-1', url: 'https://example.com' } });
    for (const options of [{}, { recordedProfileId: 'default' }]) {
      const profile = await seam().agentEnvForStep(legacy.id, 'claude', options);
      expect(profile.env.CEZ_TRACKER_CAPABILITY).toBeUndefined();
      expect(profile.trackerContext).toContain('before mediated tracker access');
      expect(profile.trackerContext).not.toContain('tracker read');
    }
    vi.spyOn(trackerAccess, 'trackerTaskContext').mockRejectedValue(new TrackerAgentBindingError('Tracker offline.'));
    const offline = newRun();
    store.updateRun(offline.id, { status: 'running', automationTracker: { automationId: 'a', automationRevision: 1, receiptId: 'r', provider: 'jira', key: 'SAM-1', issueId: '100', association: trackerAssociation, access: { version: 1, writes: [] }, url: 'https://example.com' } });
    const profile = await seam().agentEnvForStep(offline.id, 'claude', { recordedProfileId: 'default' });
    expect(profile.trackerContext).toContain('Tracker context is unavailable: Tracker offline.');
    // Still able to retry the read once the tracker is back.
    expect(profile.env.CEZ_TRACKER_CAPABILITY).toBeDefined();
  });

  it('does not resolve tracker access for ordinary or dry runs', async () => {
    const read = vi.spyOn(trackerAccess, 'trackerTaskContext');
    const run = newRun();
    expect((await seam().agentEnvForStep(run.id, 'claude')).env.JIRA_API_TOKEN).toBeUndefined();
    vi.stubEnv('CEZ_DRY_RUN', '1');
    store.updateRun(run.id, { automationTracker: { automationId: 'a', automationRevision: 1, receiptId: 'r', provider: 'jira', key: 'SAM-1', url: 'https://example.com' } });
    expect((await seam().agentEnvForStep(run.id, 'claude')).env.CEZ_TRACKER_CAPABILITY).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('redacts turn context before a late title update outlives secret cleanup', async () => {
    const run = newRun();
    const token = 'synthetic-private-value';
    const basic = Buffer.from(`mail@example.com:${token}`).toString('base64');
    store.registerRunSecrets(run.id, [token, basic]);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve });
    const namer = vi.spyOn(manager as unknown as { maybeRefreshTitle(id: string, text: string): Promise<void> }, 'maybeRefreshTitle')
      .mockImplementation(async (id, text) => {
        await pending;
        store.updateRun(id, { titleSummary: text });
      });
    try {
      const recording = manager.recordTurnEnd(run.id, `${token} Basic ${basic}`);
      store.clearRunSecrets(run.id);
      release();
      await recording;
      expect(store.getRun(run.id)?.titleSummary).toBe('[REDACTED] Basic [REDACTED]');
    } finally { release(); namer.mockRestore(); }
  });

  it('adds NOTHING for the default account — the zero-config env is untouched', async () => {
    const run = newRun();
    const { env, profileId } = await seam().agentEnvForStep(run.id, 'claude');
    expect(profileId).toBe('default');
    // The base run env only: the handoff contract (spec 007) plus the task-scoped
    // temp directory (#785), artifacts directory, related-tests record and cezar's own binary, plus
    // the heavy-run shims' PATH and Claude env file. No ACCOUNT variable, which is this test's subject.
    expect(Object.keys(env).sort()).toEqual([
      'CEZAR_TASK_TAG',
      'CEZ_ARTIFACTS_DIR',
      'CEZ_BIN',
      'CEZ_HANDOFF_FILE',
      'CEZ_HOME_ID',
      'CEZ_INSTANCE_PID',
      'CEZ_INSTANCE_START',
      'CEZ_RUN_TOKEN',
      'CEZ_TASK_ID',
      'CEZ_TEST_COMMAND_FILE',
      'CEZ_TODOS_FILE',
      'CLAUDE_ENV_FILE',
      'PATH',
      'TEMP',
      'TMP',
      'TMPDIR',
    ]);
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(env.CODEX_HOME).toBeUndefined();
  });

  it('keeps the run token out of the transcript', async () => {
    const run = newRun();
    const { env } = await seam().agentEnvForStep(run.id, 'claude');
    expect(env.CEZ_RUN_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    const event = store.appendEvent(run.id, { type: 'note', message: `token ${env.CEZ_RUN_TOKEN}` });
    expect(JSON.stringify(event)).not.toContain(env.CEZ_RUN_TOKEN);
    // The token alone is no credential: the session is not wrapped as an API-key session.
    expect(store.publicationForRun(run.id)?.hasRegisteredCredentials).toBe(false);
  });

  it('labels the agent\'s own telemetry with the run only when CEZ_AGENT_OTEL_CONTEXT is on', async () => {
    const run = newRun();
    store.updateRun(run.id, {
      issueNumber: 612,
      branch: 'cez/612-sync',
      automation: { automationId: 'a', automationRevision: 1, receiptId: 'r', event: 'issue.labeled', githubUrl: 'https://github.com/acme/loyai/issues/612' },
    });
    const off = await seam().agentEnvForStep(run.id, 'codex');
    expect(off.env.OTEL_RESOURCE_ATTRIBUTES).toBeUndefined();
    vi.stubEnv('CEZ_AGENT_OTEL_CONTEXT', '1');
    const on = await (manager as unknown as { agentEnvForStep(id: string, b: 'codex', o: { stepId: string }): Promise<{ env: Record<string, string> }> })
      .agentEnvForStep(run.id, 'codex', { stepId: 'work' });
    expect(on.env.OTEL_RESOURCE_ATTRIBUTES).toBe(
      `cezar.task_id=${run.id},cezar.repo=acme/loyai,cezar.issue=612,cezar.workflow=quick-task,cezar.step=work,cezar.branch=cez/612-sync`,
    );
    // The curated env hands it to the child: an explicit per-launch value, not a host var.
    expect(buildChildEnv({ backend: 'codex', extraEnv: on.env, source: { PATH: '/bin' } }).OTEL_RESOURCE_ATTRIBUTES)
      .toBe(on.env.OTEL_RESOURCE_ATTRIBUTES);
  });

  it('every CEZ_* key a run hands its agent is one the test suite drops at load', async () => {
    // Else a suite run inside a task inherits it and a spawned mock writes into the outer run.
    const { env } = await seam().agentEnvForStep(newRun().id, 'claude');
    const keys = Object.keys(env).filter((key) => key.startsWith('CEZ_'));
    expect(keys.filter((key) => !RUN_SCOPED_ENV.includes(key))).toEqual([]);
    // A routine's run adds its manager's env: those keys must be dropped too.
    manager.setRoutineManagerProbe(() => ({ managerId: 'm1', goalId: 'g1' }));
    const routine = (await seam().agentEnvForStep(newRun().id, 'claude')).env;
    expect(routine.CEZ_MANAGER_ID).toBe('m1');
    const routineKeys = Object.keys(routine).filter((key) => key.startsWith('CEZ_'));
    expect(routineKeys.filter((key) => !RUN_SCOPED_ENV.includes(key))).toEqual([]);
  });

  it('points the CLI at the project\'s account and reports the id to record', async () => {
    await addAccount('work', 'claude', join(home, 'claude-klaudiusz'));
    await selectAccount('claude', 'work');
    const run = newRun();
    const { env, profileId } = await seam().agentEnvForStep(run.id, 'claude');
    expect(profileId).toBe('work');
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(home, 'claude-klaudiusz'));
    // The handoff plumbing still rides along — the account is additive, not a replacement.
    expect(env.CEZ_TASK_ID).toBe(run.id);
    if (process.platform === 'linux' || process.platform === 'darwin') {
      expect(env.CEZ_INSTANCE_START).toMatch(/^\d+$/);
    }
  });

  it('resolves each step of a MIXED-backend workflow against its own provider', async () => {
    await addAccount('work', 'claude', join(home, 'claude-klaudiusz'));
    await addAccount('cx', 'codex', join(home, 'codex-klaudiusz'));
    await selectAccount('claude', 'work');
    await selectAccount('codex', 'cx');
    const run = newRun();

    const claudeStep = await seam().agentEnvForStep(run.id, 'claude');
    const codexStep = await seam().agentEnvForStep(run.id, 'codex');

    expect(claudeStep.env).toMatchObject({ CLAUDE_CONFIG_DIR: join(home, 'claude-klaudiusz') });
    expect(claudeStep.env.CODEX_HOME).toBeUndefined();
    expect(codexStep.env).toMatchObject({ CODEX_HOME: join(home, 'codex-klaudiusz') });
    expect(codexStep.env.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it('lets the composer override the project — but only for the run\'s OWN runner', async () => {
    await addAccount('work', 'claude', join(home, 'claude-klaudiusz'));
    await addAccount('client', 'claude', join(home, 'claude-client'));
    await addAccount('cx', 'codex', join(home, 'codex-klaudiusz'));
    await selectAccount('claude', 'work');
    await selectAccount('codex', 'cx');
    const run = newRun({ task: 't', runner: 'claude', agentProfile: 'client' });

    // The run's runner takes the override…
    expect((await seam().agentEnvForStep(run.id, 'claude')).profileId).toBe('client');
    // …a step on a different backend does not: "use my other Claude login" says nothing about
    // which Codex account a mixed workflow should bill.
    expect((await seam().agentEnvForStep(run.id, 'codex')).profileId).toBe('cx');
  });

  it('a RECORDED step profile wins over everything — resume must not follow a changed default', async () => {
    await addAccount('work', 'claude', join(home, 'claude-klaudiusz'));
    const run = newRun();
    // The project has since been switched to the personal account, but the session this
    // continuation resumes lives in the work account's own `sessions/` folder.
    const resolved = await seam().agentEnvForStep(run.id, 'claude', { recordedProfileId: 'work' });
    expect(resolved.profileId).toBe('work');
    expect(resolved.env.CLAUDE_CONFIG_DIR).toBe(join(home, 'claude-klaudiusz'));
  });

  it('degrades a deleted account to the default rather than failing the run', async () => {
    await addAccount('work', 'claude', join(home, 'claude-klaudiusz'));
    await selectAccount('claude', 'work');
    await mergeWriteAgentAccounts((store) => {
      store.accounts = [];
    });
    const run = newRun();
    const { env, profileId } = await seam().agentEnvForStep(run.id, 'claude');
    expect(profileId).toBe('default');
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it('degrades to the default when the accounts file is unreadable', async () => {
    writeFileSync(agentAccountsPath(), '{ not json', 'utf8');
    const run = newRun();
    expect((await seam().agentEnvForStep(run.id, 'claude')).profileId).toBe('default');
  });
});
