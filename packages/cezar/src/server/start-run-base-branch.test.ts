import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRunInputSchema, isValidGitRefName } from '@open-mercato/cezar-contract';
import { RunStore } from '../runs/store.ts';
import type { RunManager, StartRunInput } from '../workflows/run.ts';
import { createApp } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { connectedProviderAuth } from './provider-auth.testkit.ts';

/** `POST /api/v1/runs` `baseBranch` (#2660): resolved at creation, 4xx when unknown. */
describe('POST /api/v1/runs baseBranch', () => {
  let repoRoot: string;
  let store: RunStore;
  let inputs: StartRunInput[];
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-basebranch-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repoRoot });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    git('branch', 'feature/x');
    const dataDir = join(repoRoot, '.ai/cezar');
    mkdirSync(dataDir, { recursive: true });
    store = RunStore.open(dataDir);
    inputs = [];
    const manager = {
      startRun: (_w: unknown, input: StartRunInput) => {
        inputs.push(input);
        return store.createRun({ title: 't', workflow: '(planned)', task: input.task, steps: [] });
      },
    } as unknown as RunManager;
    app = createApp({ repoRoot, store, manager, version: '0.0.0-test', providerAuth: connectedProviderAuth() });
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const post = (body: unknown) =>
    apiRequest(app, '/api/v1/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const base = { task: 'go', steps: [{ id: 'work', prompt: '{{task}}' }] };

  it('resolves an existing branch and hands the resolved ref to startRun', async () => {
    const res = await post({ ...base, baseBranch: 'feature/x' });
    expect(res.status).toBe(201);
    expect(inputs[0]?.forkBase).toBe('feature/x');
  });

  it('an unknown branch is a 400 and creates nothing', async () => {
    const res = await post({ ...base, baseBranch: 'nope' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('nope');
    expect(inputs).toHaveLength(0);
  });

  it('refuses baseBranch without a worktree', async () => {
    expect((await post({ ...base, baseBranch: 'feature/x', worktree: false })).status).toBe(400);
    expect((await post({ ...base, baseBranch: 'feature/x', readOnly: true })).status).toBe(400);
    expect(inputs).toHaveLength(0);
  });

  it('omitting it leaves forkBase unset', async () => {
    expect((await post(base)).status).toBe(201);
    expect(inputs[0]?.forkBase).toBeUndefined();
  });

  it('rejects malformed ref names at the contract', async () => {
    for (const bad of ['--upload-pack=x', 'a..b', 'a b', 'a@{1}', 'x/', 'a.lock', '/x', '']) {
      expect(isValidGitRefName(bad), bad).toBe(false);
      expect(createRunInputSchema.safeParse({ ...base, baseBranch: bad }).success, bad).toBe(false);
    }
    expect(isValidGitRefName('cez/ab12cd34')).toBe(true);
    expect((await post({ ...base, baseBranch: '-x' })).status).toBe(400);
  });
});
