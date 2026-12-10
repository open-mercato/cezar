import { execFile, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildChildEnv } from '../core/agent-env.ts';
import { taskIdFromEnviron } from '../core/task-processes.ts';
import { RunStore } from '../runs/store.ts';
import { SecretStore } from '../workspace/secrets.ts';
import { CHECK_CONTEXT_VARS, RunManager } from './run.ts';
import { workflowStepSchema, type WorkflowDef } from './types.ts';

// Secret fixtures assert exact check output; developer login profiles must not
// add stderr or alter cwd. Keep real Bash/stdio/env and production -lc behavior.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (file: string, args: readonly string[], options?: SpawnOptions) => actual.spawn(
      file,
      file === 'bash' && args[0] === '-lc' ? ['--noprofile', '--norc', ...args] : args,
      options ?? {},
    ),
  };
});

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

/**
 * Project and workspace secrets reach CHECK steps only (spec 2026-10-10-project-secrets-vault-options,
 * superseding the `check-env` half of 2026-10-06-agentic-e2e-checks Phase 1).
 *
 * The old advice — export the e2e model key before starting cezar — put the key in
 * `process.env`, where `buildChildEnv`'s prefix matching handed `ANTHROPIC_API_KEY` to every
 * Claude Code session and silently switched it to API billing. These tests pin the replacement:
 * the check sees the value, no agent env can, and a failing check's output is scrubbed before it
 * becomes the next agent prompt.
 */
describe('project and workspace secrets in check steps', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let secrets: SecretStore;
  let stdinLog: string;
  /** Per test, so each case starts with no store of its own — `CEZ_HOME` is one sandbox for the
   *  whole vitest worker, and a shared id would let one case read the previous one's file. */
  let project: string;
  let scope: { kind: 'project'; projectId: string; root: string };
  const workspace = { kind: 'workspace' } as const;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-secrets-'));
    project = `secrets-${randomUUID()}`;
    scope = { kind: 'project', projectId: project, root: repoRoot };
    for (const key of ['CEZ_DRY_RUN', 'CEZ_MOCK_STDIN_FILE']) savedEnv[key] = process.env[key];
    process.env.CEZ_DRY_RUN = '1';
    stdinLog = join(repoRoot, '.mock-stdin.ndjson');
    process.env.CEZ_MOCK_STDIN_FILE = stdinLog;
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    secrets = new SecretStore(process.env, { keychain: async () => null });
    manager = new RunManager(store, repoRoot, { projectId: project, secrets });
  });

  afterEach(async () => {
    manager.dispose();
    // The workspace file is shared by every case in this worker: leave it as found.
    for (const name of Object.keys((await secrets.read(workspace)).values)) await secrets.unset(workspace, name);
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const settle = async (id: string): Promise<void> => {
    const terminal = new Set(['done', 'review', 'failed', 'cancelled']);
    const deadline = Date.now() + 25_000;
    while (!terminal.has(store.getRun(id)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error('run did not finish in time');
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  const checkOutputs = (id: string): string[] =>
    readFileSync(join(repoRoot, '.ai/cezar/runs', `${id}.ndjson`), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; text?: string })
      .filter((event) => event.type === 'check-output')
      .map((event) => event.text ?? '');

  const notes = (id: string): string[] =>
    readFileSync(join(repoRoot, '.ai/cezar/runs', `${id}.ndjson`), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; message?: string })
      .filter((event) => event.type === 'note')
      .map((event) => event.message ?? '');

  const checkOnly = (command: string, extra: Partial<WorkflowDef['steps'][number]> = {}): WorkflowDef => ({
    name: 'implement-and-check',
    source: 'file',
    steps: [
      { id: 'implement', name: 'Implement', prompt: '{{task}}' },
      { id: 'verify', name: 'Verify', command, ...extra },
    ],
  });

  it('hands a stored project secret to the check step', async () => {
    await secrets.set(scope, 'E2E_FLAG', 'on');
    const record = manager.startRun(checkOnly('echo "flag=$E2E_FLAG"'), { task: 'mock:done go', worktree: false });
    await settle(record.id);

    expect(store.getRun(record.id)?.status).toBe('done');
    expect(checkOutputs(record.id)).toEqual(['flag=on']);
  }, 30_000);

  it('does not resolve or expose stored secrets for an untrusted fork check', async () => {
    await secrets.set(scope, 'FORK_TEST_KEY', 'synthetic-vault-credential');
    const resolveSecrets = vi.spyOn(secrets, 'resolve');
    const record = store.createRun({ title: 'fork', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
    store.updateRun(record.id, { untrustedHead: true });
    const env = await (manager as unknown as {
      checkStepEnv(runId: string, state: { cwd: string }, step: { id: string }, emit: () => void): Promise<NodeJS.ProcessEnv>;
    }).checkStepEnv(record.id, { cwd: repoRoot }, { id: 'verify' }, () => undefined);
    expect(resolveSecrets).not.toHaveBeenCalled();
    expect(env).not.toHaveProperty('FORK_TEST_KEY');
  });

  it('hands a workspace secret too, the project\'s winning on a shared name, and withholds other audiences', async () => {
    // Short values on purpose: anything at or above `MIN_SECRET_LEN` is redacted from the transcript
    // this test reads back (pinned below, in the scrubbing case).
    await secrets.set(workspace, 'SHARED', 'from-ws');
    await secrets.set(workspace, 'WS_ONLY', 'ws-only');
    await secrets.set(workspace, 'LLM_KEY', 'cezar-only-key-value', ['cezar']);
    await secrets.set(scope, 'SHARED', 'from-proj');
    const record = manager.startRun(checkOnly('echo "$SHARED/$WS_ONLY/${LLM_KEY:-unset}"'), { task: 'mock:done go', worktree: false });
    await settle(record.id);

    expect(checkOutputs(record.id)).toEqual(['from-proj/ws-only/unset']);
  }, 30_000);

  it('honours the step\'s secrets: binding — exactly those, renamed on request, the rest said on the step', async () => {
    await secrets.set(scope, 'E2E_KEY', 'bound-key');
    await secrets.set(scope, 'OTHER', 'not-bound-value');
    await secrets.set(scope, 'LLM_KEY', 'cezar-only-key-value', ['cezar']);
    const record = manager.startRun(
      checkOnly('echo "${AI_GATEWAY_API_KEY:-unset}/${E2E_KEY:-unset}/${OTHER:-unset}/${LLM_KEY:-unset}"', {
        secrets: [{ name: 'E2E_KEY', as: 'AI_GATEWAY_API_KEY' }, 'LLM_KEY', 'MISSING'],
      }),
      { task: 'mock:done go', worktree: false },
    );
    await settle(record.id);

    expect(checkOutputs(record.id)).toEqual(['bound-key/unset/unset/unset']);
    expect(notes(record.id)).toEqual(expect.arrayContaining([
      'secret LLM_KEY is not available to checks (audiences: cezar)',
      'secret MISSING is not stored for this project or workspace',
    ]));
  }, 30_000);

  it('refuses secrets: on an agent step at load time — YAML cannot route a secret to a backend', () => {
    expect(workflowStepSchema.safeParse({ id: 'verify', command: 'true', secrets: ['E2E_KEY'] }).success).toBe(true);
    const refused = workflowStepSchema.safeParse({ id: 'implement', prompt: '{{task}}', secrets: ['E2E_KEY'] });
    expect(refused.success).toBe(false);
    expect(JSON.stringify(refused.error?.issues)).toContain('check steps only');
    expect(workflowStepSchema.safeParse({ id: 'verify', command: 'true', secrets: ['PATH'] }).success).toBe(false);
    expect(workflowStepSchema.safeParse({ id: 'verify', command: 'true', secrets: [] }).success).toBe(false);
  });

  it('never puts a secret where an agent env can see it', async () => {
    const key = 'sk-ant-api03-checkonlycheckonlycheckonly';
    await secrets.set(scope, 'ANTHROPIC_API_KEY', key);
    await secrets.set(scope, 'FOO', 'check-only-value');
    const record = manager.startRun(checkOnly('test "$FOO" = check-only-value'), {
      task: 'mock:done go',
      worktree: false,
    });
    await settle(record.id);

    // The check got both; the run passed only because `FOO` was there.
    expect(store.getRun(record.id)?.status).toBe('done');
    // The regression pin: nothing reached `process.env`, so no backend's prefix curation
    // (claude: ANTHROPIC_*, codex: OPENAI_*, opencode/pi: the multi-provider list) can pass it on.
    expect(process.env.ANTHROPIC_API_KEY).not.toBe(key);
    expect(process.env.FOO).toBeUndefined();
    for (const backend of ['claude', 'codex', 'opencode'] as const) {
      const env = buildChildEnv({ backend });
      expect(env.ANTHROPIC_API_KEY).not.toBe(key);
      expect(env.FOO).toBeUndefined();
    }
  }, 30_000);

  it('scrubs a failing check\'s output before it becomes the next agent prompt', async () => {
    const credential = 'e2e-credential-value-0123456789';
    const token = 'sk-ant-api03-leakedleakedleakedleaked';
    await secrets.set(scope, 'E2E_GATEWAY_KEY', credential);
    const workflow: WorkflowDef = {
      name: 'implement-and-check',
      source: 'file',
      steps: [
        { id: 'implement', name: 'Implement', prompt: '{{task}}' },
        {
          id: 'verify',
          name: 'Verify',
          command: `echo "auth failed with $E2E_GATEWAY_KEY and ${token}"; exit 1`,
          onFail: { retry: 'implement', max: 1 },
        },
      ],
    };
    const record = manager.startRun(workflow, { task: 'mock:done fix it', worktree: false });
    await settle(record.id);

    const prompts = readFileSync(stdinLog, 'utf8')
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as { userText: string }).userText);
    const retried = prompts.find((text) => text.includes('A verification command failed'));
    expect(retried).toBeDefined();
    expect(retried).toContain('[REDACTED]');
    expect(retried).not.toContain(credential);
    expect(retried).not.toContain(token);
  }, 40_000);

  it('without a secret store the check runs with the server env, unchanged', async () => {
    process.env.CEZ_GUARD_PROBE_FOR_CHECKS = 'server-value';
    try {
      const record = manager.startRun(checkOnly('echo "$CEZ_GUARD_PROBE_FOR_CHECKS"'), {
        task: 'mock:done go',
        worktree: false,
      });
      await settle(record.id);
      expect(store.getRun(record.id)?.status).toBe('done');
      expect(checkOutputs(record.id)).toEqual(['server-value']);
      // Nothing stored is the ordinary case: it degrades silently, with no note to explain.
      expect(notes(record.id).filter((note) => note.includes('secret'))).toEqual([]);
    } finally {
      delete process.env.CEZ_GUARD_PROBE_FOR_CHECKS;
    }
  }, 30_000);

  it('says so on the step when it found a store it could not use', async () => {
    // A store written for a DIFFERENT project root — a moved checkout, a changed symlink. It
    // reads as empty by design, and the value is write-only, so without this note the user sees
    // an empty `secrets list` and cannot tell "never stored" from "stored but ignored".
    const elsewhere = mkdtempSync(join(tmpdir(), 'cez-secrets-elsewhere-'));
    try {
      await secrets.set({ ...scope, root: elsewhere }, 'E2E_FLAG', 'on');
      const record = manager.startRun(checkOnly('echo "flag=$E2E_FLAG"'), { task: 'mock:done go', worktree: false });
      await settle(record.id);

      expect(store.getRun(record.id)?.status).toBe('done');
      expect(checkOutputs(record.id)).toEqual(['flag=']);
      expect(notes(record.id).some((note) => /project secrets skipped — the store belongs to another project root/.test(note))).toBe(true);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  }, 30_000);
});

/**
 * The run context a check step gets (spec 2026-10-06-agentic-e2e-checks Phase 2): what it is
 * verifying, where, which attempt this is, and a cache shared across the project's worktrees.
 */
describe('run context for check steps', () => {
  const PROJECT = 'check-context-project';
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-check-context-'));
    for (const key of ['CEZ_DRY_RUN', 'CEZ_RUN_ID', 'CEZ_GITHUB_NUMBER', 'CEZ_PROJECT_ID']) savedEnv[key] = process.env[key];
    process.env.CEZ_DRY_RUN = '1';
    // What a cezar started inside another cezar task inherits: it must never leak through.
    process.env.CEZ_RUN_ID = 'outer-task';
    process.env.CEZ_GITHUB_NUMBER = '999';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot, { projectId: PROJECT });
  });

  afterEach(() => {
    manager.dispose();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const contextOf = (runId: string, stepId: string, cwd: string) =>
    (manager as unknown as {
      checkStepEnv(runId: string, state: { cwd: string }, step: { id: string }, emit: () => void): Promise<NodeJS.ProcessEnv>;
    }).checkStepEnv(runId, { cwd }, { id: stepId }, () => undefined);

  it.each([false, true])('strips inherited API account credentials from checks (untrustedHead=%s)', async untrustedHead => {
    const inherited = {
      cezAr_endpoint_api_key: 'synthetic-parent-codex-key',
      CEZAR_ENDPOINT_ACCOUNT: 'parent-codex',
      cezar_managed_anthropic_key: '1',
      ANTHROPIC_API_KEY: 'synthetic-parent-claude-key',
      ANTHROPIC_AUTH_TOKEN: 'synthetic-parent-claude-token',
      ANTHROPIC_BASE_URL: 'https://parent.example.test',
    };
    for (const [name, value] of Object.entries(inherited)) vi.stubEnv(name, value);
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-host-key');
    try {
      const record = store.createRun({ title: 't', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
      store.updateRun(record.id, { untrustedHead });
      const env = await contextOf(record.id, 'verify', repoRoot);
      for (const name of Object.keys(inherited)) expect(env).not.toHaveProperty(name);
      // A fork head's check gets essential variables only (GHSA-rwmp-5wfq-rhxw); a trusted one
      // loses credential-shaped host names unless CEZ_ENV_PASSTHROUGH keeps them (#1182).
      expect(env.OPENAI_API_KEY).toBeUndefined();
      vi.stubEnv('CEZ_ENV_PASSTHROUGH', 'OPENAI_API_KEY');
      const kept = await contextOf(record.id, 'verify', repoRoot);
      expect(kept.OPENAI_API_KEY).toBe(untrustedHead ? undefined : 'synthetic-host-key');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('tags a check for the leftover-process reaper without handing it CEZ_TASK_ID (#2467)', async () => {
    vi.stubEnv('CEZ_TASK_ID', 'parent-task');
    vi.stubEnv('CEZAR_TASK_TAG', 'parent-task,h,1,s');
    try {
      const record = store.createRun({ title: 't', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
      const env = await contextOf(record.id, 'verify', repoRoot);
      expect(env).not.toHaveProperty('CEZ_TASK_ID');
      const blob = Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\0');
      expect(taskIdFromEnviron(blob)).toBe(record.id);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([false, true])('strips inherited tracker capability from checks (untrustedHead=%s)', async untrustedHead => {
    const names = ['CEZ_TRACKER_CAPABILITY', 'cez_tracker_capability', 'NORMAL_HOST_SETTING'];
    const previous = names.map(name => process.env[name]);
    try {
      process.env.CEZ_TRACKER_CAPABILITY = 'parent-task-grant';
      process.env.cez_tracker_capability = 'mixed-case-parent-grant';
      process.env.NORMAL_HOST_SETTING = 'preserve-check-env';
      const record = store.createRun({ title: 't', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
      store.updateRun(record.id, { untrustedHead });
      const env = await contextOf(record.id, 'verify', repoRoot);
      expect(env).not.toHaveProperty('CEZ_TRACKER_CAPABILITY');
      expect(env).not.toHaveProperty('cez_tracker_capability');
      expect(env.PATH).toBe(process.env.PATH);
      expect(env.NORMAL_HOST_SETTING).toBe(untrustedHead ? undefined : 'preserve-check-env');
      expect(env.CEZ_RUN_ID).toBe(record.id);
      expect(process.env.CEZ_TRACKER_CAPABILITY).toBe('parent-task-grant');
    } finally {
      names.forEach((name, index) => {
        if (previous[index] === undefined) delete process.env[name];
        else process.env[name] = previous[index];
      });
    }
  });

  it('withholds host credentials, arbitrary variables and passthrough switches from fork checks', async () => {
    const blocked = [
      'GITHUB_TOKEN', 'gh_token', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY',
      'AWS_SESSION_TOKEN', 'BUSINESS_SIGNING_VALUE', 'CEZ_PRIVATE_KEY',
      'CEZ_AGENT_ENV_FULL', 'CEZ_ENV_PASSTHROUGH', 'NODE_OPTIONS',
      'BASH_ENV', 'ENV', 'SSH_AUTH_SOCK', 'npm_config_token',
    ];
    try {
      for (const name of blocked) vi.stubEnv(name, 'synthetic-host-credential');
      vi.stubEnv('CEZ_AGENT_ENV_FULL', '1');
      vi.stubEnv('CEZ_ENV_PASSTHROUGH', blocked.join(','));
      vi.stubEnv('LC_ALL', 'C');
      const record = store.createRun({ title: 'fork', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
      store.updateRun(record.id, { untrustedHead: true });
      const env = await contextOf(record.id, 'verify', repoRoot);
      for (const name of blocked) expect(env, name).not.toHaveProperty(name);
      expect(env.PATH).toBe(process.env.PATH);
      expect(env.HOME).toBe(process.env.HOME);
      expect(env.LC_ALL).toBe('C');
      expect(env.CEZ_RUN_ID).toBe(record.id);
      expect(env.CEZ_PROJECT_ID).toBe(PROJECT);
      expect(env.CEZ_WORKTREE).toBe(repoRoot);
      expect(process.env.GITHUB_TOKEN).toBe('synthetic-host-credential');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([false, true])('runs real Bash with the appropriate environment and startup mode (untrustedHead=%s)', async untrustedHead => {
    const hook = join(repoRoot, 'bash-env');
    writeFileSync(hook, 'export PROFILE_SENTINEL=from-startup-hook\n');
    try {
      vi.stubEnv('GITHUB_TOKEN', 'synthetic-host-credential');
      vi.stubEnv('BASH_ENV', hook);
      const record = store.createRun({ title: 'check', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
      store.updateRun(record.id, { untrustedHead });
      const command = 'printf "%s/%s/" "${GITHUB_TOKEN:-absent}" "${PROFILE_SENTINEL:-absent}"; if shopt -q login_shell; then printf login; else printf plain; fi';
      const result = await (manager as unknown as {
        runCheckStep(runId: string, state: { cwd: string; cancelled: boolean }, step: { id: string; command: string }, emit: () => void): Promise<{ ok: boolean; output: string; exitCode: number }>;
      }).runCheckStep(record.id, { cwd: repoRoot, cancelled: false }, { id: 'verify', command }, () => undefined);
      expect(result).toMatchObject({
        ok: true,
        exitCode: 0,
        timedOut: false,
        recordedTests: '',
        output: untrustedHead ? 'absent/absent/plain' : 'synthetic-host-credential/from-startup-hook/login',
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.skipIf(process.platform === 'win32').each([false, true])('isolates the process group of an actual check (untrustedHead=%s)', async untrustedHead => {
    const record = store.createRun({ title: 'check group', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
    store.updateRun(record.id, { untrustedHead });
    const result = await (manager as unknown as {
      runCheckStep(runId: string, state: { cwd: string; cancelled: boolean }, step: { id: string; command: string }, emit: () => void): Promise<{ ok: boolean; output: string }>;
    }).runCheckStep(record.id, { cwd: repoRoot, cancelled: false }, {
      id: 'verify', command: 'printf "%s " "$$"; ps -o pgid= -p $$',
    }, () => undefined);
    expect(result.ok).toBe(true);
    const [pid, group] = result.output.trim().split(/\s+/);
    expect(pid).toMatch(/^\d+$/);
    expect(group).toBe(pid);
  });

  it('sets every run variable on a worktree run, and nothing GitHub- or PR-only', async () => {
    const record = manager.startRun(
      {
        name: 'implement-and-check',
        source: 'file',
        steps: [
          { id: 'implement', name: 'Implement', prompt: '{{task}}' },
          { id: 'verify', name: 'Verify', command: 'env | grep "^CEZ_" | sort > "$CEZ_WORKTREE/../check-env.txt" # reads CEZ_DIFF_BASE' },
        ],
      },
      { task: 'mock:done go' },
    );
    const terminal = new Set(['done', 'review', 'failed', 'cancelled']);
    const deadline = Date.now() + 25_000;
    while (!terminal.has(store.getRun(record.id)?.status ?? '')) {
      if (Date.now() > deadline) throw new Error('run did not finish in time');
      await new Promise((r) => setTimeout(r, 100));
    }
    const finished = store.getRun(record.id)!;
    expect(['done', 'review']).toContain(finished.status);
    const seen = Object.fromEntries(
      readFileSync(join(finished.worktreePath!, '..', 'check-env.txt'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    expect(seen).toMatchObject({
      CEZ_RUN_ID: record.id,
      CEZ_PROJECT_ID: PROJECT,
      CEZ_WORKTREE: finished.worktreePath,
      CEZ_BRANCH: finished.branch,
      CEZ_BASE: finished.baseBranch,
      CEZ_STEP_ID: 'verify',
      CEZ_ATTEMPT: '1',
      CEZ_TEST_COMMAND_FILE: join(repoRoot, '.ai/cezar', 'artifacts', record.id, '.test-command'),
    });
    expect(seen.CEZ_SHARED_CACHE_DIR).toBe(join(process.env.CEZ_HOME!, 'cache', PROJECT));
    // A check that reads it gets the task's diff anchor as a commit (the Run tests check, templates.ts).
    expect(seen.CEZ_DIFF_BASE).toMatch(/^[0-9a-f]{40}$/);
    // Absent, not empty — including the stale values this process inherited. Driven off
    // `CHECK_CONTEXT_VARS` rather than a second hand-written list, so a name added to the strip
    // list without a value cannot quietly stop being asserted here.
    const expected = new Set(Object.keys(seen));
    for (const name of CHECK_CONTEXT_VARS) {
      if (expected.has(name)) continue;
      expect(seen).not.toHaveProperty(name);
    }
    for (const name of ['CEZ_GITHUB_REPO', 'CEZ_GITHUB_NUMBER', 'CEZ_GITHUB_EVENT', 'CEZ_PR_HEAD_SHA', 'CEZ_PR_HEAD_REF', 'CEZ_PR_BASE_REF']) {
      expect(seen).not.toHaveProperty(name);
    }
  }, 40_000);

  /**
   * `CEZ_PROJECT_ID` is the one context name that is also a documented CLI *input*
   * (BACKWARD_COMPATIBILITY.md §1 — it is how `cez task`/`cez automation` address a cockpit), so
   * the strip must not reach it on a run that cannot replace it. The headless `cezar run` path
   * builds its manager without a projectId; stripping there left `CEZ_API_URL` in place while
   * `cez task create` silently fell back to the cockpit's boot project.
   */
  it('forwards an inherited CEZ_PROJECT_ID when the run has no project of its own', async () => {
    process.env.CEZ_PROJECT_ID = 'operators-choice';
    const projectless = new RunManager(store, repoRoot);
    try {
      const record = store.createRun({ title: 't', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
      const env = await (projectless as unknown as {
        checkStepEnv(runId: string, state: { cwd: string }, step: { id: string }, emit: () => void): Promise<NodeJS.ProcessEnv>;
      }).checkStepEnv(record.id, { cwd: repoRoot }, { id: 'verify' }, () => undefined);
      expect(env.CEZ_PROJECT_ID).toBe('operators-choice');
      // No project means no per-project cache, and the run's own ids still replace the inherited
      // ones — the forwarding is the single exception, not a hole in the strip.
      expect(env).not.toHaveProperty('CEZ_SHARED_CACHE_DIR');
      expect(env.CEZ_RUN_ID).toBe(record.id);
    } finally {
      projectless.dispose();
    }
  });

  it('replaces an inherited CEZ_PROJECT_ID when the run does have a project', async () => {
    process.env.CEZ_PROJECT_ID = 'operators-choice';
    const record = store.createRun({ title: 't', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
    expect((await contextOf(record.id, 'verify', repoRoot)).CEZ_PROJECT_ID).toBe(PROJECT);
  });

  /**
   * The id becomes a path segment, so it is re-validated where that happens — the same guard
   * `workspace/secrets.ts` applies before building `~/.cezar/secrets/<projectId>.json`. No
   * caller can produce this id today (the workspace schema drops it, `allocateProjectSlug`
   * cannot emit it); the point is that a `recursive` mkdir is not where we want to find out.
   */
  it('omits the cache directory rather than escaping the cezar home on a non-slug project id', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
    const escaping = new RunManager(store, repoRoot, { projectId: '../../escape' });
    try {
      const env = await (escaping as unknown as {
        checkStepEnv(runId: string, state: { cwd: string }, step: { id: string }, emit: () => void): Promise<NodeJS.ProcessEnv>;
      }).checkStepEnv(record.id, { cwd: repoRoot }, { id: 'verify' }, () => undefined);
      expect(env).not.toHaveProperty('CEZ_SHARED_CACHE_DIR');
    } finally {
      escaping.dispose();
    }
  });

  it('adds the GitHub provenance of an automation run', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
    store.updateRun(record.id, {
      automation: {
        automationId: 'a1',
        automationRevision: 1,
        receiptId: 'r1',
        event: 'pull_request.opened',
        githubUrl: 'https://github.com/acme/shop/pull/42',
      },
    });
    const env = await contextOf(record.id, 'verify', repoRoot);
    expect(env).toMatchObject({ CEZ_GITHUB_REPO: 'acme/shop', CEZ_GITHUB_NUMBER: '42', CEZ_GITHUB_EVENT: 'pull_request.opened' });
    expect(env).not.toHaveProperty('CEZ_BRANCH');
  });

  it('counts the attempt from the step\'s own iterations', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
    store.updateStep(record.id, 'verify', { iterations: 3 });
    expect((await contextOf(record.id, 'verify', repoRoot)).CEZ_ATTEMPT).toBe('3');
  });

  it('shares one 0700 cache directory per project, and a different one per project', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
    const first = (await contextOf(record.id, 'verify', repoRoot)).CEZ_SHARED_CACHE_DIR!;
    const second = (await contextOf(record.id, 'verify', repoRoot)).CEZ_SHARED_CACHE_DIR!;
    expect(second).toBe(first);
    expect(statSync(first).mode & 0o777).toBe(0o700);
    const other = new RunManager(store, repoRoot, { projectId: 'another-project' });
    try {
      const theirs = await (other as unknown as {
        checkStepEnv(runId: string, state: { cwd: string }, step: { id: string }, emit: () => void): Promise<NodeJS.ProcessEnv>;
      }).checkStepEnv(record.id, { cwd: repoRoot }, { id: 'verify' }, () => undefined);
      expect(theirs.CEZ_SHARED_CACHE_DIR).not.toBe(first);
    } finally {
      other.dispose();
    }
  });
});
