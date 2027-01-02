import { onAccountWorked } from '../core/account-reconnected.ts';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProviderAuthService,
  type ProviderId,
  type RunProviderCommand,
} from '../core/provider-auth.ts';
import { RunStore } from '../runs/store.ts';
import {
  ProviderRuntimeAuthObserver,
  recoverWithProviderRuntimeAuthObservation,
  watchProviderRuntimeAuthFailures,
} from './provider-auth-runtime.ts';

// `resolveClaudeBin` probes the real machine for an install that is off PATH, so the claude
// executable these cases assert on would otherwise be whatever the DEVELOPER has. Pinned to the
// env-only resolution so the suite reads the same on every host; `claude-bin.test.ts` tests
// discovery for real.
vi.mock('../core/claude-bin.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/claude-bin.ts')>()),
  resolveClaudeBin: () => process.env.CEZ_CLAUDE_BIN ?? 'claude',
}));

// Junie has no read-only auth-status command, so `ProviderAuthService` probes it through a real
// ACP session instead of `runCommand`. Left unmocked, every status probe in this suite spawned a
// real `junie` process (#M3 review). Every test here expects junie 'connected'.
vi.mock('../core/junie-auth-probe.ts', () => ({
  probeJunieAuthentication: vi.fn(async () => ({ connected: true })),
}));

const CONNECTED_OUTPUT: Record<ProviderId, string> = {
  claude: '{"loggedIn":true}',
  codex: 'Logged in using ChatGPT',
  opencode: [
    '┌  Credentials ~/.local/share/opencode/auth.json',
    '●  Anthropic oauth',
    '└  1 credential',
  ].join('\n'),
  cursor: JSON.stringify({
    status: 'authenticated',
    isAuthenticated: true,
    userInfo: { email: 'dev@example.com' },
  }),
  pi: 'provider  model  context  max-out  thinking  images\nanthropic  claude  200K  64K  yes  yes',
  // junie never reaches `runCommand`/`parse` at all — `probe()` special-cases it onto
  // `probeJunieAuthentication` (mocked above), so this value is only here to satisfy
  // `Record<ProviderId, string>` and is never read.
  junie: 'Junie version: 26.9.22 (3419.7)',
  // Copilot's probe drives its ACP server, so its "connected" evidence is the `session/new`
  // answer (`.ai/runs/2026-09-27-copilot-cli-runner/copilot-acp-notes.md`).
  copilot: '{"jsonrpc":"2.0","id":1,"result":{"sessionId":"3f1b6f2e-0000-4000-8000-1f2e3d4c5b6a"}}',
  omp: '18.4.2',
  antigravity: 'Please sign in',
  // `gemini --version`; connected-ness comes from the credentials it can see (gemini-credentials.ts).
  gemini: '0.60.0',
  kimi: 'kimi-code  type=oauth  models=3  source=default',
};

const providerForExecutable = (executable: string): ProviderId => {
  if (executable === 'claude' || executable === 'codex' || executable === 'opencode' || executable === 'pi' || executable === 'junie' || executable === 'copilot' || executable === 'omp' || executable === 'kimi') return executable;
  if (executable === 'agent') return 'cursor';
  if (executable === 'gemini') return 'gemini';
  throw new Error(`unexpected executable: ${executable}`);
};

/** A service whose Claude CLI agrees the credentials are gone, so the latch's self-check confirms
 *  the rejection instead of clearing it. */
function loggedOutClaudeProviderAuth(createAuthFailureId: () => string = () => 'auth-incident-1'): ProviderAuthService {
  return new ProviderAuthService({
    platform: 'linux',
    runCommand: vi.fn<RunProviderCommand>(async (executable) => (
      executable === 'claude'
        ? { stdout: '{"loggedIn":false}', stderr: '', exitCode: 1 }
        : { stdout: CONNECTED_OUTPUT[providerForExecutable(executable)], stderr: '', exitCode: 0 }
    )),
    createAuthFailureId,
  });
}

describe('watchProviderRuntimeAuthFailures', () => {
  let root: string;
  let store: RunStore;
  let providerAuth: ProviderAuthService;
  const unwatchers: Array<() => void> = [];
  const savedDryRun = process.env.CEZ_DRY_RUN;
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  let ompAgentDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-provider-auth-runtime-'));
    store = RunStore.open(join(root, '.ai/cezar'));
    delete process.env.CEZ_DRY_RUN;
    // omp reads its login evidence off the host: pin an agent.db so the suite is hermetic.
    ompAgentDir = mkdtempSync(join(tmpdir(), 'cez-omp-agent-'));
    writeFileSync(join(ompAgentDir, 'agent.db'), '');
    process.env.PI_CODING_AGENT_DIR = ompAgentDir;
    const runCommand = vi.fn<RunProviderCommand>(async (executable) => ({
      stdout: CONNECTED_OUTPUT[providerForExecutable(executable)],
      stderr: '',
      exitCode: 0,
    }));
    providerAuth = new ProviderAuthService({
      platform: 'linux',
      runCommand,
      createAuthFailureId: () => 'auth-incident-1',
    });
  });

  afterEach(() => {
    for (const unwatch of unwatchers.splice(0)) unwatch();
    store.flush();
    rmSync(root, { recursive: true, force: true });
    rmSync(ompAgentDir, { recursive: true, force: true });
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
  });

  const watch = () => {
    const onInvalidated = vi.fn();
    unwatchers.push(watchProviderRuntimeAuthFailures(store, providerAuth, onInvalidated));
    return onInvalidated;
  };

  it('reports the account of a turn that answered, and of no other', () => {
    watch();
    const worked = vi.fn();
    unwatchers.push(onAccountWorked(worked));
    const run = store.createRun({ title: 't', workflow: 'quick-task', task: 'work', runner: 'codex', steps: [] });

    store.appendEvent(run.id, { type: 'turn.completed', turnId: 't1', stopReason: 'error' });
    expect(worked).not.toHaveBeenCalled();
    store.appendEvent(run.id, { type: 'turn.completed', turnId: 't2', stopReason: 'end_turn' });
    expect(worked).toHaveBeenCalledWith({ provider: 'codex', profileId: 'default' });
  });

  it('invalidates the step backend for an auth error in a mixed-provider run', () => {
    const onInvalidated = watch();
    const run = store.createRun({
      title: 'mixed',
      workflow: 'mixed',
      task: 'work',
      runner: 'claude',
      steps: [{ id: 'implement', name: 'Implement', kind: 'agent' }],
    });
    store.updateStep(run.id, 'implement', { backend: 'codex' });

    store.appendEvent(run.id, {
      type: 'error',
      stepId: 'implement',
      message: 'authentication failed with HTTP 401',
    });

    expect(onInvalidated).toHaveBeenCalledWith({
      provider: 'codex',
      status: 'disconnected',
      hint: expect.any(String),
      authFailureId: 'auth-incident-1',
    });
    expect(store.readEvents(run.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'provider-auth-required',
        provider: 'codex',
        authFailureId: 'auth-incident-1',
        stepId: 'implement',
      }),
    ]));
  });

  it.each(['error', 'session.error'])('latches the %s session account even when a sibling last wrote the council step', (type) => {
    const onInvalidated = watch();
    const run = store.createRun({ title: 'council', workflow: 'harness-fix-issue', task: 'work', runner: 'codex',
      steps: [{ id: 'review', name: 'Review', kind: 'agent' }] });
    store.updateStep(run.id, 'review', { backend: 'codex', profileId: 'wrong-account' });
    store.appendEvent(run.id, { type, stepId: 'review', sessionKey: 'claude-reviewer', backend: 'claude', profileId: 'work',
      message: 'OAuth session expired and could not be refreshed' });
    expect(providerAuth.peekProfileStatus('claude', 'work')).toMatchObject({ status: 'disconnected' });
    expect(providerAuth.peekProfileStatus('codex', 'wrong-account')?.status).not.toBe('disconnected');
    expect(onInvalidated).not.toHaveBeenCalled();
    expect(store.readEvents(run.id).filter((event) => event.type === 'provider-auth-required'))
      .toEqual([expect.objectContaining({ provider: 'claude', profileId: 'work' })]);
  });

  it('credits a completed council turn to its session account even when a sibling last wrote the step', () => {
    watch();
    const worked = vi.fn();
    unwatchers.push(onAccountWorked(worked));
    const run = store.createRun({ title: 'council', workflow: 'harness-fix-issue', task: 'work', runner: 'codex',
      steps: [{ id: 'review', name: 'Review', kind: 'agent' }] });
    store.updateStep(run.id, 'review', { backend: 'codex', profileId: 'sibling' });
    store.appendEvent(run.id, { type: 'turn.completed', turnId: 't1', stopReason: 'end_turn', stepId: 'review',
      sessionKey: 'claude-reviewer', backend: 'claude', profileId: 'work' });
    expect(worked).toHaveBeenCalledExactlyOnceWith({ provider: 'claude', profileId: 'work' });
  });

  it('uses the reviewer default login instead of a named sibling account', () => {
    const onInvalidated = watch();
    const run = store.createRun({ title: 'council', workflow: 'harness-fix-issue', task: 'work', runner: 'codex',
      steps: [{ id: 'review', name: 'Review', kind: 'agent' }] });
    store.updateStep(run.id, 'review', { backend: 'codex', profileId: 'wrong-account' });
    store.appendEvent(run.id, { type: 'error', stepId: 'review', sessionKey: 'claude-reviewer', backend: 'claude', profileId: 'default',
      message: 'OAuth session expired and could not be refreshed' });
    expect(onInvalidated).toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude', status: 'disconnected' }));
    expect(store.readEvents(run.id).find((event) => event.type === 'provider-auth-required'))
      .not.toHaveProperty('profileId');
  });

  it('falls back to the run backend when the event has no matching step', () => {
    const onInvalidated = watch();
    const run = store.createRun({
      title: 'fallback',
      workflow: 'quick-task',
      task: 'work',
      runner: 'opencode',
      steps: [{ id: 'work', name: 'Work', kind: 'agent' }],
    });

    store.appendEvent(run.id, {
      type: 'error',
      stepId: 'missing',
      message: 'unauthorized credential returned HTTP 401',
    });

    expect(onInvalidated).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'opencode',
      status: 'disconnected',
    }));
  });

  it('treats a legacy run with no backend as Claude', () => {
    const onInvalidated = watch();
    const run = store.createRun({
      title: 'legacy',
      workflow: 'quick-task',
      task: 'work',
      steps: [],
    });

    store.appendEvent(run.id, {
      type: 'error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });

    expect(onInvalidated).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'claude',
      status: 'disconnected',
    }));
  });

  it.each(['error', 'session.error', 'note'])(
    'observes auth failures carried by %s events',
    (type) => {
      const onInvalidated = watch();
      const run = store.createRun({
        title: type,
        workflow: 'quick-task',
        task: 'work',
        runner: 'codex',
        steps: [],
      });

      store.appendEvent(run.id, {
        type,
        message: 'OAuth access token is invalid',
      });

      expect(onInvalidated).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'codex',
        status: 'disconnected',
      }));
    },
  );

  // a driver note quoting an advisor's 401 latched the run's Claude login.
  it('never latches a provider from a harness driver note, only from its sessions', () => {
    const onInvalidated = watch();
    const run = store.createRun({ title: 'harness', workflow: 'harness-fix-issue', task: 'work', runner: 'claude', steps: [] });

    store.appendEvent(run.id, {
      type: 'note',
      origin: 'driver',
      message: 'advisor council produced no result (401 Unauthorized: invalid API key)',
    });
    expect(onInvalidated).not.toHaveBeenCalled();

    store.appendEvent(run.id, { type: 'note', message: 'claude: OAuth access token is invalid' });
    expect(onInvalidated).toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude', status: 'disconnected' }));
  });

  it('ignores unrelated errors and non-message events', () => {
    const onInvalidated = watch();
    const run = store.createRun({
      title: 'ignore',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });

    store.appendEvent(run.id, {
      type: 'error',
      message: 'the compiler rejected this TypeScript program',
    });
    store.appendEvent(run.id, {
      type: 'error',
      text: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });
    store.appendEvent(run.id, {
      type: 'tool.result',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });

    expect(onInvalidated).not.toHaveBeenCalled();
  });

  it('leaves the login connected when parallel Claude runs race on the OAuth refresh', () => {
    const onInvalidated = watch();
    const run = store.createRun({ title: 'race', workflow: 'quick-task', task: 'work', runner: 'claude', steps: [] });

    store.appendEvent(run.id, {
      type: 'error',
      message: 'Failed to authenticate: OAuth access token could not be refreshed: another Claude Code process is holding the refresh lock',
    });

    expect(onInvalidated).not.toHaveBeenCalled();
    expect(store.readEvents(run.id).some((event) => event.type === 'provider-auth-required')).toBe(false);
  });

  it('appends one safe task event when v1 and v2 report the same provider failure', () => {
    const onInvalidated = watch();
    const run = store.createRun({
      title: 'duplicate',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });

    store.appendEvent(run.id, {
      type: 'error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });
    store.appendEvent(run.id, {
      type: 'session.error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });

    expect(onInvalidated).toHaveBeenCalledTimes(1);
    const required = store.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required');
    expect(required).toHaveLength(1);
    const { seq: _seq, ts: _ts, ...safe } = required[0]!;
    expect(safe).toEqual({
      type: 'provider-auth-required',
      provider: 'claude',
      authFailureId: 'auth-incident-1',
    });
  });

  it('does not reread the transcript for repeated auth-shaped events', () => {
    const onInvalidated = watch();
    const run = store.createRun({
      title: 'no transcript scan',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });
    const readEvents = vi.spyOn(store, 'readEvents');

    store.appendEvent(run.id, {
      type: 'error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });
    readEvents.mockClear();
    for (const type of ['session.error', 'note', 'error']) {
      store.appendEvent(run.id, {
        type,
        message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
      });
    }

    expect(readEvents).not.toHaveBeenCalled();
    expect(onInvalidated).toHaveBeenCalledTimes(1);
    expect(store.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required')).toHaveLength(1);
  });

  it('retains dedupe across reopening a transcript under one observer', () => {
    providerAuth = loggedOutClaudeProviderAuth();
    const onInvalidated = vi.fn();
    const observer = new ProviderRuntimeAuthObserver(providerAuth, onInvalidated);
    const run = store.createRun({
      title: 'reopen',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });
    observer.watch(store);
    store.appendEvent(run.id, {
      type: 'error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });
    store.flush();

    const reopened = RunStore.open(store.getDataDir());
    observer.watch(reopened);
    reopened.appendEvent(run.id, {
      type: 'session.error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });

    expect(reopened.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required')).toHaveLength(1);
  });

  it('does not seed the cache from an older persisted incident', () => {
    providerAuth = loggedOutClaudeProviderAuth(() => 'fresh-incident');
    const observer = new ProviderRuntimeAuthObserver(providerAuth, vi.fn());
    const run = store.createRun({
      title: 'cold cache',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });
    store.appendEvent(run.id, {
      type: 'provider-auth-required',
      provider: 'claude',
      authFailureId: 'old-incident',
    });
    observer.watch(store);
    store.appendEvent(run.id, {
      type: 'error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });

    expect(store.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required'))
      .toEqual([
        expect.objectContaining({ authFailureId: 'old-incident' }),
        expect.objectContaining({ authFailureId: 'fresh-incident' }),
      ]);
  });

  it('records a new incident after the previous latch is cleared', () => {
    let incident = 0;
    providerAuth = loggedOutClaudeProviderAuth(() => `incident-${++incident}`);
    const observer = new ProviderRuntimeAuthObserver(providerAuth, vi.fn());
    const run = store.createRun({
      title: 'new incident',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });
    observer.watch(store);
    const authEvent = {
      type: 'error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    };
    store.appendEvent(run.id, authEvent);
    expect(providerAuth.clearRuntimeAuthFailure('claude', 'incident-1')).toBe(true);
    store.appendEvent(run.id, { ...authEvent, type: 'session.error' });

    expect(store.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required'))
      .toEqual([
        expect.objectContaining({ authFailureId: 'incident-1' }),
        expect.objectContaining({ authFailureId: 'incident-2' }),
      ]);
  });

  it('keeps copied run ids in different transcript directories independent', () => {
    providerAuth = loggedOutClaudeProviderAuth();
    const onInvalidated = vi.fn();
    const observer = new ProviderRuntimeAuthObserver(providerAuth, onInvalidated);
    const run = store.createRun({
      title: 'copied id',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });
    store.flush();
    const otherRoot = mkdtempSync(join(tmpdir(), 'cez-provider-auth-other-'));
    const otherDataDir = join(otherRoot, '.ai/cezar');
    try {
      const otherStore = RunStore.open(otherDataDir);
      copyFileSync(join(store.getDataDir(), 'runs.json'), join(otherDataDir, 'runs.json'));
      const copiedStore = RunStore.open(otherDataDir);
      observer.watch(store);
      observer.watch(copiedStore);
      for (const watchedStore of [store, copiedStore]) {
        watchedStore.appendEvent(run.id, {
          type: 'error',
          message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
        });
      }
      expect(copiedStore.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required')).toHaveLength(1);
      expect(store.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required')).toHaveLength(1);
      otherStore.flush();
    } finally {
      rmSync(otherRoot, { recursive: true, force: true });
    }
  });

  it('clears only the deleted transcript keys', () => {
    providerAuth = loggedOutClaudeProviderAuth();
    const observer = new ProviderRuntimeAuthObserver(providerAuth, vi.fn());
    const run = store.createRun({
      title: 'deleted',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });
    observer.watch(store);
    store.appendEvent(run.id, {
      type: 'error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });
    store.flush();
    const runsIndex = readFileSync(join(store.getDataDir(), 'runs.json'), 'utf8');
    expect(store.deleteRun(run.id)).toBe(true);

    // Reintroduce the same run id as a fresh transcript after deletion. Cleanup must permit the
    // incident marker to be recorded again, while the observer remains the same instance.
    writeFileSync(join(store.getDataDir(), 'runs.json'), runsIndex, 'utf8');
    const reopened = RunStore.open(store.getDataDir());
    observer.watch(reopened);
    reopened.appendEvent(run.id, {
      type: 'session.error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });

    expect(reopened.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required')).toHaveLength(1);
  });

  it('rolls back a failed append and suppresses reentrant duplicates', () => {
    providerAuth = loggedOutClaudeProviderAuth();
    const onInvalidated = vi.fn();
    const unwatch = watchProviderRuntimeAuthFailures(store, providerAuth, onInvalidated);
    const run = store.createRun({
      title: 'rollback',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });
    const message = 'Failed to authenticate. API Error: 401 OAuth token has been revoked.';
    const originalAppend = store.appendEvent.bind(store);
    const append = vi.spyOn(store, 'appendEvent')
      .mockImplementationOnce(() => {
        store.emit('event', { runId: run.id, event: { seq: 1, ts: new Date().toISOString(), type: 'error', message } });
        throw new Error('simulated append failure');
      })
      .mockImplementation((runId, event) => originalAppend(runId, event));

    expect(() => store.emit('event', { runId: run.id, event: { seq: 1, ts: new Date().toISOString(), type: 'error', message } }))
      .toThrow('simulated append failure');
    store.emit('event', { runId: run.id, event: { seq: 2, ts: new Date().toISOString(), type: 'error', message } });

    expect(append).toHaveBeenCalledTimes(2);
    expect(store.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required')).toHaveLength(1);
    unwatch();
  });

  it('records the current incident on each affected task but invalidates the workspace once', () => {
    const onInvalidated = watch();
    const first = store.createRun({
      title: 'first',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });
    const second = store.createRun({
      title: 'second',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });

    for (const run of [first, second]) {
      store.appendEvent(run.id, {
        type: 'error',
        message: 'Failed to authenticate. API Error: 401 OAuth access token has been revoked.',
      });
    }

    expect(onInvalidated).toHaveBeenCalledTimes(1);
    for (const run of [first, second]) {
      expect(store.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required'))
        .toEqual([expect.objectContaining({
          provider: 'claude',
          authFailureId: 'auth-incident-1',
        })]);
    }
  });

  describe('a rejection on a named agent account (telemetry 9e4a95db)', () => {
    const MESSAGE = 'claude: Failed to authenticate: OAuth session expired and could not be refreshed';

    it('latches the account the step ran on, never the default login', async () => {
      const onProviderStatus = watch();
      const verifying = vi.spyOn(providerAuth, 'verifyRuntimeAuthFailure');
      const run = store.createRun({
        title: 'work account',
        workflow: 'quick-task',
        task: 'work',
        runner: 'claude',
        steps: [{ id: 'work', name: 'Work', kind: 'agent' }],
      });
      store.updateStep(run.id, 'work', { backend: 'claude', profileId: 'work' });

      store.appendEvent(run.id, { type: 'error', stepId: 'work', message: MESSAGE });

      // The default login's card is never told it was rejected, and is never self-checked.
      expect(onProviderStatus).not.toHaveBeenCalled();
      expect(verifying).not.toHaveBeenCalled();
      await expect(providerAuth.status()).resolves.toMatchObject({
        providers: expect.arrayContaining([{ provider: 'claude', status: 'connected' }]),
      });
      expect(providerAuth.peekProfileStatus('claude', 'work')).toMatchObject({
        provider: 'claude',
        status: 'disconnected',
        authFailureId: 'auth-incident-1',
        profileId: 'work',
      });
      expect(store.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required'))
        .toEqual([expect.objectContaining({ provider: 'claude', profileId: 'work', stepId: 'work' })]);
    });

    it('falls back to the run override when no step recorded an account', () => {
      const onProviderStatus = watch();
      const run = store.createRun({
        title: 'override',
        workflow: 'quick-task',
        task: 'work',
        runner: 'claude',
        agentProfile: 'work',
        steps: [],
      });

      store.appendEvent(run.id, { type: 'error', message: MESSAGE });

      expect(onProviderStatus).not.toHaveBeenCalled();
      expect(providerAuth.peekProfileStatus('claude', 'work')).toMatchObject({ status: 'disconnected' });
    });

    // `claude auth status` answers `loggedIn: true` from the dead token still on disk, so the
    // account's probes (here: every CLI connected) must not lift it until the user rechecks.
    it('keeps a dead login latched through automatic probes until the user rechecks', async () => {
      watch();
      const run = store.createRun({
        title: 'dead refresh token',
        workflow: 'quick-task',
        task: 'work',
        runner: 'claude',
        steps: [{ id: 'work', name: 'Work', kind: 'agent' }],
      });
      store.updateStep(run.id, 'work', { backend: 'claude', profileId: 'work' });
      store.appendEvent(run.id, { type: 'error', stepId: 'work', message: MESSAGE });

      // The action gate's verify-before-refuse: evict, then probe.
      providerAuth.forgetProfileStatus('claude', 'work');
      await expect(providerAuth.profileStatus('claude', { id: 'work', configDir: '/accounts/work' }))
        .resolves.toMatchObject({ status: 'disconnected', authFailureId: 'auth-incident-1' });

      // The pane's Check again.
      providerAuth.forgetProfileStatus('claude', 'work');
      providerAuth.recheckProfileAuthFailure('claude', 'work');
      await expect(providerAuth.profileStatus('claude', { id: 'work', configDir: '/accounts/work' }))
        .resolves.toEqual({ provider: 'claude', status: 'connected', profileId: 'work' });
    });

    it('still lifts an ordinary rejection on the next connected probe', async () => {
      watch();
      const run = store.createRun({
        title: 'transient',
        workflow: 'quick-task',
        task: 'work',
        runner: 'claude',
        agentProfile: 'work',
        steps: [],
      });
      store.appendEvent(run.id, { type: 'error', message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.' });

      await expect(providerAuth.profileStatus('claude', { id: 'work', configDir: '/accounts/work' }))
        .resolves.toMatchObject({ status: 'connected' });
    });

    it('treats an explicit default account as the default login', () => {
      const onProviderStatus = watch();
      const run = store.createRun({
        title: 'default',
        workflow: 'quick-task',
        task: 'work',
        runner: 'claude',
        steps: [{ id: 'work', name: 'Work', kind: 'agent' }],
      });
      store.updateStep(run.id, 'work', { backend: 'claude', profileId: 'default' });

      store.appendEvent(run.id, { type: 'error', stepId: 'work', message: MESSAGE });

      expect(onProviderStatus).toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude', status: 'disconnected' }));
    });
  });

  describe('the latch checks itself against the CLI before it stands', () => {
    const failing = (store_: RunStore, runner: ProviderId = 'claude') => {
      const run = store_.createRun({
        title: 'self-check',
        workflow: 'quick-task',
        task: 'work',
        runner,
        steps: [],
      });
      store_.appendEvent(run.id, {
        type: 'error',
        message: 'Failed to authenticate. API Error: 401 OAuth access token has been revoked.',
      });
      return run;
    };

    it('announces the recovery when the credentials were never gone', async () => {
      const onProviderStatus = watch();
      const verifying = vi.spyOn(providerAuth, 'verifyRuntimeAuthFailure');

      failing(store);
      await verifying.mock.results[0]!.value;

      expect(onProviderStatus.mock.calls.map(([status]) => status)).toEqual([
        expect.objectContaining({ provider: 'claude', status: 'disconnected' }),
        { provider: 'claude', status: 'connected' },
      ]);
      await expect(providerAuth.status()).resolves.toMatchObject({
        providers: expect.arrayContaining([
          expect.objectContaining({ provider: 'claude', status: 'connected' }),
        ]),
      });
    });

    it('leaves the latch standing when the CLI confirms the logout', async () => {
      providerAuth = loggedOutClaudeProviderAuth();
      const onProviderStatus = watch();
      const verifying = vi.spyOn(providerAuth, 'verifyRuntimeAuthFailure');

      failing(store);
      await verifying.mock.results[0]!.value;

      expect(onProviderStatus).toHaveBeenCalledTimes(1);
      expect(onProviderStatus).toHaveBeenCalledWith(expect.objectContaining({
        provider: 'claude',
        status: 'disconnected',
        authFailureId: 'auth-incident-1',
      }));
      await expect(providerAuth.status()).resolves.toMatchObject({
        providers: expect.arrayContaining([
          expect.objectContaining({ provider: 'claude', status: 'disconnected' }),
        ]),
      });
    });

    it('does not self-check away a login the vendor called dead (telemetry 9e4a95db)', async () => {
      // Every CLI answers connected — exactly what `claude auth status` says with a dead refresh token.
      const onProviderStatus = watch();
      const verifying = vi.spyOn(providerAuth, 'verifyRuntimeAuthFailure');
      const run = store.createRun({ title: 'dead', workflow: 'quick-task', task: 'work', runner: 'claude', steps: [] });

      store.appendEvent(run.id, {
        type: 'error',
        message: 'claude: Failed to authenticate: OAuth session expired and could not be refreshed',
      });
      await verifying.mock.results[0]!.value;
      // A later ordinary auth line under the same incident does not soften it.
      store.appendEvent(run.id, { type: 'note', message: 'unauthorized: 401 token expired' });

      expect(onProviderStatus).toHaveBeenCalledTimes(1);
      await expect(providerAuth.status({ refresh: true })).resolves.toMatchObject({
        providers: expect.arrayContaining([
          expect.objectContaining({ provider: 'claude', status: 'disconnected', authFailureId: 'auth-incident-1' }),
        ]),
      });
      await expect(providerAuth.verifyRuntimeAuthFailure('claude')).resolves.toBeNull();

      // Settings' Try again is the user's word that they signed in again.
      expect(providerAuth.clearRuntimeAuthFailure('claude', 'auth-incident-1')).toBe(true);
      await expect(providerAuth.status({ refresh: true })).resolves.toMatchObject({
        providers: expect.arrayContaining([{ provider: 'claude', status: 'connected' }]),
      });
    });

    it('self-checks once for a burst of auth-shaped lines under one latch', async () => {
      watch();
      const verifying = vi.spyOn(providerAuth, 'verifyRuntimeAuthFailure');
      const run = failing(store);

      // Same run, same incident: the second and third line describe the latch already standing.
      for (const type of ['session.error', 'note']) {
        store.appendEvent(run.id, { type, message: 'unauthorized: 401 token expired' });
      }
      await verifying.mock.results[0]!.value;

      expect(verifying).toHaveBeenCalledTimes(1);
    });

    it('keeps the task transcript record of what the runner reported', async () => {
      watch();
      const verifying = vi.spyOn(providerAuth, 'verifyRuntimeAuthFailure');
      const run = failing(store);
      await verifying.mock.results[0]!.value;

      // Recovery repairs workspace status, not history: the task still shows why it stopped.
      expect(store.readEvents(run.id).filter(({ type }) => type === 'provider-auth-required'))
        .toEqual([expect.objectContaining({ provider: 'claude', authFailureId: 'auth-incident-1' })]);
    });
  });

  it('unsubscribes cleanly', () => {
    const onInvalidated = vi.fn();
    const unwatch = watchProviderRuntimeAuthFailures(store, providerAuth, onInvalidated);
    const run = store.createRun({
      title: 'unsubscribed',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });

    unwatch();
    expect(store.listenerCount('event')).toBe(0);
    expect(store.listenerCount('deleted')).toBe(0);
    store.appendEvent(run.id, {
      type: 'error',
      message: 'Failed to authenticate. API Error: 401 OAuth token has been revoked.',
    });

    expect(onInvalidated).not.toHaveBeenCalled();
  });

  it('deduplicates observation when startup and app construction watch the same store', () => {
    const onInvalidated = vi.fn();
    const observer = new ProviderRuntimeAuthObserver(providerAuth, onInvalidated);
    const run = store.createRun({
      title: 'deduplicated',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });

    observer.watch(store);
    observer.watch(store);
    store.appendEvent(run.id, {
      type: 'error',
      message: 'Failed to authenticate. API Error: 401 OAuth access token has been revoked.',
    });

    expect(onInvalidated).toHaveBeenCalledTimes(1);
  });

  it('attaches boot-store observation before recovery can emit an auth failure', async () => {
    const run = store.createRun({
      title: 'boot recovery',
      workflow: 'quick-task',
      task: 'work',
      runner: 'claude',
      steps: [],
    });
    // A CLI that agrees the credentials are gone, so the self-check leaves the latch standing and
    // this case stays about its own subject: observation is attached BEFORE recovery runs.
    providerAuth = loggedOutClaudeProviderAuth();
    const observer = new ProviderRuntimeAuthObserver(providerAuth, vi.fn());

    await recoverWithProviderRuntimeAuthObservation(
      store,
      async () => {
        store.appendEvent(run.id, {
          type: 'error',
          message: 'Failed to authenticate. API Error: 401 OAuth access token has been revoked.',
        });
      },
      observer,
    );

    await expect(providerAuth.status().then(({ providers }) => providers[0]))
      .resolves.toMatchObject({ provider: 'claude', status: 'disconnected' });
  });
});
