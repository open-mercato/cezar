import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MANAGER_TURN_TOKEN_HEADER, githubMergeResponseSchema } from '@open-mercato/cezar-contract';
import { workspaceConfigPath } from '../paths.ts';
import { runInRelayScope } from '../relay/scope.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';
import type { ForgeDriver } from './forge/types.ts';
import { createReviewPublishTask } from './forge/review-publish-task.ts';

const mergeFixture = vi.hoisted(() => vi.fn<NonNullable<ForgeDriver['mergePR']>>());
/** Told each time the merge route has read a PR's merge state, just before it merges. */
const mergeStateRead = vi.hoisted(() => ({ hook: (_number: number) => {} }));
/** Replaces driver reads for one case. */
const forgeReadsFixture = vi.hoisted(() => ({ patch: undefined as Partial<ForgeDriver> | undefined }));
vi.mock('./forge/index.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./forge/index.ts')>();
  return { ...actual, resolveForge: (...args: Parameters<typeof actual.resolveForge>) => {
    const forge = actual.resolveForge(...args);
    if (forge && forgeReadsFixture.patch) return { ...forge, ...forgeReadsFixture.patch };
    if (!forge || !mergeFixture.getMockImplementation()) return forge;
    const prMergeState: ForgeDriver['prMergeState'] = forge.prMergeState
      ? async (number, opts) => {
        const state = await forge.prMergeState!(number, opts);
        mergeStateRead.hook(number);
        return state;
      }
      : undefined;
    return { ...forge, mergePR: mergeFixture, ...(prMergeState ? { prMergeState } : {}) };
  } };
});

const sameOrigin = {
  'content-type': 'application/json', host: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321',
  'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
};
const incoming = { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } };
const target = 'https://github.com/acme/demo/pull/128';
const dryRunHead = '0123456789abcdef0123456789abcdef01234567';

describe('the GitHub merge API', () => {
  let repoRoot: string;
  let fixtureDir: string;
  let store: RunStore;
  let app: Hono;
  const previousDryRun = process.env.CEZ_DRY_RUN;

  beforeAll(() => {
    process.env.CEZ_DRY_RUN = '1';
  });

  afterAll(() => {
    if (previousDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = previousDryRun;
  });

  beforeEach(() => {
    fixtureDir = mkdtempSync(join(realpathSync(tmpdir()), 'cez-ghmerge-'));
    repoRoot = join(fixtureDir, 'PrimaryRepo');
    vi.stubEnv('CEZ_HOME', join(fixtureDir, 'home'));
    mergeFixture.mockReset();
    forgeReadsFixture.patch = undefined;
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoRoot });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoRoot });
    execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoRoot });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/demo.git'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test' });
  });

  afterEach(() => {
    store.flush();
    rmSync(fixtureDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  const merge = (url = '/api/v1/github/prs/128/merge', headers = sameOrigin) => app.request(url, {
    method: 'POST', headers, body: JSON.stringify({ method: 'squash', expectedHeadSha: dryRunHead }),
  }, { incoming });

  it('returns fresh normalized state and performs an expected-head guarded merge', async () => {
    const stateResponse = await apiRequest(app, '/api/v1/github/prs/128/merge-state?refresh=1');
    expect(stateResponse.status).toBe(200);
    const state = (await stateResponse.json()) as {
      available: true;
      mergeState: { canMerge: boolean; canOverride: boolean; headSha: string; methods: string[] };
    };
    expect(state.mergeState).toMatchObject({ canMerge: true, canOverride: false, methods: ['squash', 'merge', 'rebase'] });

    const mergeResponse = await app.request('/api/v1/github/prs/128/merge', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', host: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321',
        'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
      },
      body: JSON.stringify({ method: 'squash', expectedHeadSha: state.mergeState.headSha }),
    }, { incoming: { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } } });
    expect(mergeResponse.status).toBe(200);
    expect(await mergeResponse.json()).toMatchObject({ merged: true, number: 128, method: 'squash' });
  });

  it('adds the author, reviewers and labels only when a card asks', async () => {
    const read = async (query: string) => (await apiRequest(app, `/api/v1/github/prs/128/merge-state${query}`)).json() as Promise<{ people?: { author: { login: string } } }>;
    expect((await read('')).people).toBeUndefined();
    expect((await read('?people=1')).people?.author.login).toBe('mock-author');
  });

  it('keeps the first value of a repeated people flag, like refresh', async () => {
    const read = async (query: string) => {
      const response = await apiRequest(app, `/api/v1/github/prs/128/merge-state${query}`);
      expect(response.status).toBe(200);
      return (await response.json() as { people?: unknown }).people;
    };
    expect(await read('?people=1&people=0&refresh=1&refresh=0')).toBeDefined();
    expect(await read('?people=0&people=1')).toBeUndefined();
  });

  it('adds the commits since a pinned head beside the people, and skips the count at the same head', async () => {
    const commitsSince = vi.fn(async () => ({ newCommits: 2 }));
    forgeReadsFixture.patch = { commitsSince };
    const read = async (since: string) => (await apiRequest(app, `/api/v1/github/prs/128/merge-state?people=1&since=${since}`)).json();
    expect(await read('f'.repeat(40))).toMatchObject({ available: true, newCommits: 2, people: { author: { login: 'mock-author' } } });
    expect(commitsSince).toHaveBeenCalledWith('f'.repeat(40), dryRunHead);
    commitsSince.mockClear();
    expect(await read(dryRunHead.toUpperCase())).not.toHaveProperty('newCommits');
    expect(commitsSince).not.toHaveBeenCalled();
  });

  it('does not look the people up when the merge state is unavailable', async () => {
    const prPeople = vi.fn<NonNullable<ForgeDriver['prPeople']>>();
    const unavailable = { available: false as const, reason: 'offline' };
    forgeReadsFixture.patch = { prMergeState: async () => unavailable, prPeople };
    const response = await apiRequest(app, '/api/v1/github/prs/128/merge-state?people=1');
    expect(await response.json()).toEqual(unavailable);
    expect(prPeople).not.toHaveBeenCalled();
  });

  it('rejects invalid input and stale heads without mutating', async () => {
    expect((await apiRequest(app, '/api/v1/github/prs/nope/merge-state')).status).toBe(400);
    const invalid = await apiRequest(app, '/api/v1/github/prs/128/merge', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4321' },
      body: JSON.stringify({ method: 'octopus', expectedHeadSha: 'bad' }),
    });
    expect(invalid.status).toBe(400);

    const stale = await runInRelayScope({ deviceId: 'fixture' }, () => apiRequest(app, '/api/v1/github/prs/128/merge', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4321' },
      body: JSON.stringify({ method: 'squash', expectedHeadSha: 'f'.repeat(40) }),
    }));
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'stale-head', current: { number: 128 } });
  });

  it('merges into one base branch one pull request at a time', async () => {
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let firstStarted!: () => void;
    const first = new Promise<void>((resolve) => { firstStarted = resolve; });
    // Once #129's route has read its base it merges within microtasks unless the lock holds it:
    // release #128 one macrotask later, so an unlocked #129 has started by then.
    mergeStateRead.hook = (number) => { if (number === 129) setImmediate(releaseFirst); };
    mergeFixture.mockImplementation(async (number) => {
      events.push(`start:${number}`);
      if (number === 128) {
        firstStarted();
        await firstHeld;
      }
      events.push(`end:${number}`);
      return { outcome: 'merged', merged: true, number, url: target, method: 'squash' };
    });
    try {
      const merging = merge('/api/v1/github/prs/128/merge');
      await first;
      // Both PRs share the dry-run base branch: the second waits for the first.
      await Promise.all([merging, merge('/api/v1/github/prs/129/merge')]);
    } finally {
      mergeStateRead.hook = () => {};
    }
    expect(events).toEqual(['start:128', 'end:128', 'start:129', 'end:129']);
  });

  it('on a hosted cockpit, checks the project’s own PR with its credentials, never the body’s url', async () => {
    vi.stubEnv('CEZ_REMOTE', '1');
    const canRead = vi.fn(async (url: string | undefined) => url === target);
    const forge = createReviewPublishTask((async () => { throw new Error('unused'); }) as never);
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test', reviewPublishTask: { ...forge, canRead } });
    mergeFixture.mockImplementation(async (number) => ({ outcome: 'merged', merged: true, number, url: target, method: 'squash' }) as never);
    const hosted = {
      'content-type': 'application/json', host: 'cockpit.fixture.invalid', origin: 'https://cockpit.fixture.invalid',
      'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
    };
    const send = (url: string) => app.request('/api/v1/github/prs/128/merge', {
      method: 'POST', headers: hosted, body: JSON.stringify({ method: 'squash', expectedHeadSha: dryRunHead, url }),
    });
    expect((await send('https://github.com/fixture-other/elsewhere/pull/9')).status).toBe(200);
    // mergePR is mocked: the body's url reaches it unchanged, and production mergePullRequest refuses a mismatch (409).
    expect(mergeFixture).toHaveBeenCalledExactlyOnceWith(128,
      expect.objectContaining({ url: 'https://github.com/fixture-other/elsewhere/pull/9' }), expect.any(Function));
    expect(canRead).toHaveBeenCalledExactlyOnceWith(target);
    canRead.mockResolvedValue(false);
    const refused = await send(target);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'Your computer is unavailable to merge this pull request.' });
  });

  it('keeps the existing origin guard in front of the merge mutation', async () => {
    const response = await merge(undefined, { ...sameOrigin, origin: 'http://127.0.0.1:4322' });
    expect(response.status).toBe(403);
  });

  it.each([{ 'x-forwarded-host': sameOrigin.host }, { [MANAGER_TURN_TOKEN_HEADER]: 'fixture' }])(
    'refuses a guarded write on a loopback connection with %j', async (headers) => {
      const { status } = await merge(undefined, { ...sameOrigin, ...headers });
      expect(status).toBe(403);
      expect(mergeFixture).not.toHaveBeenCalled();
    },
  );

  const register = (...roots: string[]) => {
    mkdirSync(join(fixtureDir, 'home'), { recursive: true });
    writeFileSync(workspaceConfigPath(), JSON.stringify({ projects: roots.map((root, index) => ({
      id: index === 0 ? 'fixture' : `fixture-${index}`, root,
    })) }));
  };

  const reportQueueAfterGuard = (beforeDispatch: () => void = () => {}) => mergeFixture.mockImplementation(async (number, _input, approve) => {
    beforeDispatch();
    return approve?.()
      ? { outcome: 'queued', merged: false, number, url: target }
      : { merged: false, status: 409, error: 'Merge approval expired.' };
  });

  it.each(['symlink', 'case variant'] as const)('accepts a registered boot path reached through a %s', async (kind) => {
    const alias = kind === 'symlink' ? join(fixtureDir, 'boot-link') : join(fixtureDir, 'primaryrepo');
    if (kind === 'symlink') symlinkSync(repoRoot, alias, 'junction');
    if (!existsSync(alias)) {
      // On a case-sensitive filesystem this spelling is a separate project.
      mkdirSync(alias);
      register(alias);
      app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test', bootProjectId: 'fixture' });
      reportQueueAfterGuard();
      expect((await merge()).status).toBe(409);
      return;
    }
    register(repoRoot);
    app = createApp({ repoRoot: alias, store, manager: {} as RunManager, version: '0.0.0-test' });
    reportQueueAfterGuard();
    const response = await merge('/api/v1/p/fixture/github/prs/128/merge');
    expect(response.status).toBe(200);
    expect(githubMergeResponseSchema.parse(await response.json())).toEqual({ outcome: 'queued', merged: false, number: 128, url: target });
  });

  it.each(['remapped', 'unregistered', 'symlink retargeted'] as const)('expires approval if the boot project is %s during preflight', async (change) => {
    const alternate = join(fixtureDir, 'other-repo');
    const alias = join(fixtureDir, 'boot-link');
    mkdirSync(alternate);
    symlinkSync(repoRoot, alias, 'junction');
    register(repoRoot);
    app = createApp({ repoRoot: alias, store, manager: {} as RunManager, version: '0.0.0-test', bootProjectId: 'fixture' });
    reportQueueAfterGuard(() => {
      if (change === 'remapped') register(alternate);
      else if (change === 'unregistered') register();
      else {
        rmSync(alias);
        symlinkSync(alternate, alias, 'junction');
      }
    });
    const response = await merge();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Merge approval expired.' });
    expect(mergeFixture).toHaveBeenCalledOnce();
  });
});
