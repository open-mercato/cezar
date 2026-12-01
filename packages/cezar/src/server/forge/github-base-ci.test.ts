import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BASE_BRANCH_PATTERN,
  __clearBaseCiCacheForTests,
  fetchBaseCiStatus,
  fetchPrBaseCiVerdict,
  fetchPrBaseRef,
  summarizeBaseCi,
  type GhBaseCiRun,
} from './github-base-ci.ts';

let id = 0;
const runOf = (workflowName: string, createdAt: string, conclusion: string, status = 'completed'): GhBaseCiRun => ({
  databaseId: ++id,
  workflowName,
  status,
  conclusion,
  headSha: `sha-${id}`,
  createdAt,
  updatedAt: createdAt,
  url: `https://github.com/o/r/actions/runs/${id}`,
});

describe('summarizeBaseCi', () => {
  it('decides on the newest finished run, never a cancelled or running one', () => {
    // open-mercato's `main` on 2026-12-01: every push cancels the previous CI run.
    const runs = [
      runOf('CI', '2026-12-01T10:06:59Z', '', 'in_progress'),
      runOf('CI', '2026-12-01T10:02:34Z', 'cancelled'),
      runOf('CI', '2026-12-01T08:40:31Z', 'success'),
      runOf('CI', '2026-11-30T22:01:20Z', 'failure'),
    ];
    const { baseCi } = summarizeBaseCi('main', runs);
    expect(baseCi.state).toBe('passing');
    expect(baseCi.workflows).toEqual([expect.objectContaining({ name: 'CI', state: 'passing', running: true, completedAt: '2026-12-01T08:40:31Z' })]);
    expect(baseCi.workflows[0]).not.toHaveProperty('failingSince');
  });

  it('reports red since the oldest failure of the current streak, skipping cancelled runs', () => {
    const runs = [
      runOf('CI', '2026-11-30T22:01:20Z', 'failure'),
      runOf('CI', '2026-11-30T21:00:00Z', 'cancelled'),
      runOf('CI', '2026-11-30T18:29:15Z', 'timed_out'),
      runOf('CI', '2026-11-30T17:00:00Z', 'success'),
      runOf('CI', '2026-11-30T16:00:00Z', 'failure'),
    ];
    const { baseCi, failingRunIds } = summarizeBaseCi('main', runs);
    expect(baseCi.state).toBe('failing');
    expect(baseCi.workflows[0]).toMatchObject({ state: 'failing', failingSince: '2026-11-30T18:29:15Z', running: false });
    expect(failingRunIds.get('CI')).toBe(runs[0]?.databaseId);
  });

  it('fails the branch when any workflow fails, and ignores workflows that never decided', () => {
    const runs = [
      runOf('CI', '2026-12-01T09:00:00Z', 'success'),
      runOf('Lint', '2026-12-01T09:00:00Z', 'failure'),
      runOf('Snapshot', '2026-12-01T09:00:00Z', 'cancelled'),
      runOf('Labels', '2026-12-01T09:00:00Z', 'skipped'),
    ];
    const { baseCi } = summarizeBaseCi('main', runs);
    expect(baseCi.state).toBe('failing');
    expect(baseCi.workflows.map((w) => w.name)).toEqual(['CI', 'Lint']);
  });

  it('drops a workflow that has not run for a week before the newest run, so a retired one cannot pin the verdict', () => {
    const runs = [
      runOf('CI', '2026-12-01T09:00:00Z', 'success'),
      runOf('Old deploy', '2026-11-20T09:00:00Z', 'failure'),
      runOf('Weekly', '2026-11-25T09:00:00Z', 'failure'),
    ];
    const { baseCi } = summarizeBaseCi('main', runs);
    expect(baseCi.workflows.map((w) => w.name)).toEqual(['CI', 'Weekly']);
    expect(baseCi.state).toBe('failing');
  });

  it('is unknown with no decisive run at all', () => {
    expect(summarizeBaseCi('main', [runOf('CI', '2026-12-01T09:00:00Z', 'cancelled')]).baseCi.state).toBe('unknown');
    expect(summarizeBaseCi('main', []).baseCi).toMatchObject({ state: 'unknown', workflows: [] });
  });
});

describe('fetchBaseCiStatus', () => {
  const failingRuns = [runOf('CI', '2026-11-30T22:01:20Z', 'failure'), runOf('CI', '2026-11-30T20:00:00Z', 'success')];
  const jobs = { jobs: [{ name: 'build', conclusion: 'success' }, { name: 'ephemeral-integration (6/15)', conclusion: 'failure' }] };
  let calls: string[][];
  const runner = (answer: (args: string[]) => unknown) => async (args: string[]) => {
    calls.push(args);
    const out = answer(args);
    if (out instanceof Error) throw out;
    return typeof out === 'string' ? out : JSON.stringify(out);
  };
  const github = runner((args) => (args[0] === 'repo' ? 'main\n' : args[1] === 'list' ? failingRuns : jobs));

  beforeEach(() => {
    vi.stubEnv('CEZ_DRY_RUN', '');
    __clearBaseCiCacheForTests();
    calls = [];
  });
  afterEach(() => vi.unstubAllEnvs());

  it('resolves the default branch, reads push runs and the failing run’s jobs', async () => {
    const result = await fetchBaseCiStatus('/r', undefined, { run: github });
    expect(result).toMatchObject({ available: true, baseCi: { branch: 'main', state: 'failing' } });
    if (!result.available) throw new Error('unavailable');
    expect(result.baseCi.workflows[0]?.failedJobs).toEqual(['ephemeral-integration (6/15)']);
    const list = calls.find((args) => args[1] === 'list');
    expect(list).toEqual(expect.arrayContaining(['--branch=main', '--event=push']));
  });

  it('shares one read across callers within the cache window, and refresh bypasses it', async () => {
    await Promise.all([fetchBaseCiStatus('/r', 'main', { run: github }), fetchBaseCiStatus('/r', 'main', { run: github })]);
    await fetchBaseCiStatus('/r', 'main', { run: github });
    expect(calls.filter((args) => args[1] === 'list')).toHaveLength(1);
    await fetchBaseCiStatus('/r', 'main', { run: github, refresh: true });
    expect(calls.filter((args) => args[1] === 'list')).toHaveLength(2);
  });

  it('keeps the verdict when job names cannot be read', async () => {
    const result = await fetchBaseCiStatus('/r', 'main', {
      run: runner((args) => (args[1] === 'list' ? failingRuns : new Error('403'))),
    });
    expect(result).toMatchObject({ available: true, baseCi: { state: 'failing' } });
    if (result.available) expect(result.baseCi.workflows[0]).not.toHaveProperty('failedJobs');
  });

  it('degrades without throwing, and never caches the failure', async () => {
    const offline = runner(() => new Error('offline'));
    expect(await fetchBaseCiStatus('/r', 'main', { run: offline })).toEqual({ available: false, reason: 'GitHub Actions runs are unavailable' });
    expect(await fetchBaseCiStatus('/r', 'main', { run: runner(() => 'not json') })).toMatchObject({ available: false });
    expect(await fetchBaseCiStatus('/r', 'main', { run: github })).toMatchObject({ available: true });
  });

  it('refuses a branch name gh could read as a flag', async () => {
    expect(await fetchBaseCiStatus('/r', '--repo=x/y', { run: github })).toEqual({ available: false, reason: 'no base branch' });
    expect(calls).toEqual([]);
  });

  it('answers from the mock under CEZ_DRY_RUN=1 without running gh', async () => {
    vi.stubEnv('CEZ_DRY_RUN', '1');
    expect(await fetchBaseCiStatus('/r', 'main', { run: github })).toMatchObject({ available: true, baseCi: { state: 'passing' } });
    expect(calls).toEqual([]);
  });
});

describe('fetchPrBaseRef', () => {
  it('reads and caches a PR’s base branch; null on failure or a hostile name', async () => {
    let n = 0;
    const run = async () => { n += 1; return 'main\n'; };
    expect(await fetchPrBaseRef('/r', 11, run)).toBe('main');
    expect(await fetchPrBaseRef('/r', 11, run)).toBe('main');
    expect(n).toBe(1);
    expect(await fetchPrBaseRef('/r', 12, async () => { throw new Error('x'); })).toBeNull();
    expect(await fetchPrBaseRef('/r', 13, async () => '-x\n')).toBeNull();
  });
});

describe('fetchPrBaseCiVerdict', () => {
  beforeEach(() => {
    vi.stubEnv('CEZ_DRY_RUN', '');
    __clearBaseCiCacheForTests();
  });
  afterEach(() => vi.unstubAllEnvs());
  const answer = (runs: GhBaseCiRun[]) => async (args: string[]) =>
    args[0] === 'pr' ? 'main\n' : args[1] === 'list' ? JSON.stringify(runs) : JSON.stringify({ jobs: [] });

  it('reads the PR’s base and its verdict', async () => {
    expect(await fetchPrBaseCiVerdict('/r', 5, answer([runOf('CI', '2026-12-01T09:00:00Z', 'failure')]))).toEqual({ branch: 'main', state: 'failing' });
  });

  it('cannot tell when the base has no verdict, gh fails, or the run is dry', async () => {
    expect(await fetchPrBaseCiVerdict('/r', 5, answer([runOf('CI', '2026-12-01T09:00:00Z', 'cancelled')]))).toBeNull();
    __clearBaseCiCacheForTests();
    expect(await fetchPrBaseCiVerdict('/r', 5, async () => { throw new Error('offline'); })).toBeNull();
    vi.stubEnv('CEZ_DRY_RUN', '1');
    let calls = 0;
    expect(await fetchPrBaseCiVerdict('/r', 5, async () => { calls += 1; return 'main'; })).toBeNull();
    expect(calls).toBe(0);
  });
});

describe('BASE_BRANCH_PATTERN', () => {
  it('takes the branch names git allows and refuses flags and forbidden characters', () => {
    for (const ok of ['main', 'release/v1.2.x', 'feat/a+b', 'fix#12', 'zażółć']) expect(BASE_BRANCH_PATTERN.test(ok)).toBe(true);
    for (const bad of ['-x', '--repo=a/b', 'a b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[', 'a\\b', '']) expect(BASE_BRANCH_PATTERN.test(bad)).toBe(false);
  });
});
