import { describe, expect, it, vi } from 'vitest';

const root = new URL('../../../../', import.meta.url);
const { buildRunUrl, evaluateWorkflowRuns, formatGithubOutput, sanitizeConclusion, waitForGreenMainCi } = (await import(
  new URL('scripts/nightly-ci-gate.mjs', root).href
)) as {
  buildRunUrl: (opts: { repo: string; runId: unknown; serverUrl?: string }) => string;
  evaluateWorkflowRuns: (
    runs: Array<Record<string, unknown>>,
    opts: { sha: string; branch?: string },
  ) => { state: string; run?: Record<string, unknown> };
  formatGithubOutput: (result: {
    ok: boolean;
    reason: string;
    conclusion: string;
    runUrl: string;
    waitedMinutes?: number;
  }) => string;
  sanitizeConclusion: (value: unknown, fallback?: string) => string;
  waitForGreenMainCi: (opts: Record<string, unknown>) => Promise<{
    ok: boolean;
    reason: string;
    conclusion: string;
    runUrl: string;
    waitedMinutes: number;
  }>;
};

const SHA = 'caece76ba3d61e71a367d817f8a04fc6ce039b63';
const makeRun = (overrides: Record<string, unknown> = {}) => ({
  id: 50660443082,
  head_sha: SHA,
  event: 'push',
  head_branch: 'main',
  status: 'completed',
  conclusion: 'success',
  html_url: 'https://github.com/open-mercato/cezar/actions/runs/50660443082',
  created_at: '2026-12-20T18:02:36Z',
  ...overrides,
});

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

describe('evaluateWorkflowRuns', () => {
  it('accepts a completed successful push run on main for the exact SHA', () => {
    const verdict = evaluateWorkflowRuns([makeRun()], { sha: SHA });
    expect(verdict.state).toBe('passed');
    expect(verdict.run?.id).toBe(50660443082);
  });

  it('ignores workflow_dispatch, pull_request, other branches, and other SHAs', () => {
    const verdict = evaluateWorkflowRuns(
      [
        makeRun({ event: 'workflow_dispatch' }),
        makeRun({ event: 'pull_request' }),
        makeRun({ head_branch: 'develop' }),
        makeRun({ head_sha: '0000000000000000000000000000000000000000' }),
      ],
      { sha: SHA },
    );
    expect(verdict.state).toBe('missing');
  });

  it('reports pending when a push run is still queued or in progress', () => {
    const verdict = evaluateWorkflowRuns(
      [makeRun({ status: 'in_progress', conclusion: null })],
      { sha: SHA },
    );
    expect(verdict.state).toBe('pending');
  });

  it('reports failed with the newest completed run when none succeeded', () => {
    const verdict = evaluateWorkflowRuns(
      [
        makeRun({ id: 1, conclusion: 'cancelled', created_at: '2026-12-20T17:00:00Z' }),
        makeRun({ id: 2, conclusion: 'failure', created_at: '2026-12-20T18:00:00Z' }),
      ],
      { sha: SHA },
    );
    expect(verdict.state).toBe('failed');
    expect(verdict.run?.id).toBe(2);
    expect(verdict.run?.conclusion).toBe('failure');
  });
});

describe('waitForGreenMainCi', () => {
  it('returns ok=true immediately when main CI already succeeded', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ workflow_runs: [makeRun()] }));
    const sleep = vi.fn();

    const result = await waitForGreenMainCi({
      repo: 'open-mercato/cezar',
      sha: SHA,
      token: 'tok',
      fetchImpl,
      sleep,
      log: () => {},
    });

    expect(result).toEqual({
      ok: true,
      reason: 'passed',
      conclusion: 'success',
      runUrl: 'https://github.com/open-mercato/cezar/actions/runs/50660443082',
      waitedMinutes: 0,
    });
    expect(sleep).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toContain(`/repos/open-mercato/cezar/actions/workflows/ci.yml/runs?`);
    expect(url).toContain(`head_sha=${SHA}`);
    expect(url).toContain('event=push');
    expect(url).toContain('branch=main');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('polls an in-progress run until it succeeds', async () => {
    let clock = 0;
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ workflow_runs: [makeRun({ status: 'in_progress', conclusion: null })] }))
      .mockResolvedValueOnce(jsonResponse({ workflow_runs: [makeRun({ status: 'completed', conclusion: 'success' })] }));
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });

    const result = await waitForGreenMainCi({
      repo: 'open-mercato/cezar',
      sha: SHA,
      token: 'tok',
      maxWaitMs: 60_000,
      pollIntervalMs: 10_000,
      fetchImpl,
      sleep,
      now: () => clock,
      log: () => {},
    });

    expect(result.ok).toBe(true);
    expect(result.reason).toBe('passed');
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(10_000);
  });

  it('returns ok=false with reason=failed immediately on a failed run', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ workflow_runs: [makeRun({ conclusion: 'failure' })] }),
    );
    const sleep = vi.fn();

    const result = await waitForGreenMainCi({
      repo: 'open-mercato/cezar',
      sha: SHA,
      token: 'tok',
      fetchImpl,
      sleep,
      log: () => {},
    });

    expect(result).toEqual({
      ok: false,
      reason: 'failed',
      conclusion: 'failure',
      runUrl: 'https://github.com/open-mercato/cezar/actions/runs/50660443082',
      waitedMinutes: 0,
    });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('reports a cancelled run as reason=superseded without publishing', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ workflow_runs: [makeRun({ conclusion: 'cancelled' })] }),
    );
    const sleep = vi.fn();

    const result = await waitForGreenMainCi({
      repo: 'open-mercato/cezar',
      sha: SHA,
      token: 'tok',
      fetchImpl,
      sleep,
      log: () => {},
    });

    expect(result).toEqual({
      ok: false,
      reason: 'superseded',
      conclusion: 'cancelled',
      runUrl: 'https://github.com/open-mercato/cezar/actions/runs/50660443082',
      waitedMinutes: 0,
    });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('builds runUrl from the numeric id (ignoring html_url) and validates conclusion tokens', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        workflow_runs: [
          makeRun({
            id: 987654321,
            conclusion: 'bad\nvalue',
            html_url: 'https://evil.example/injected\nok=true',
          }),
        ],
      }),
    );

    const result = await waitForGreenMainCi({
      repo: 'open-mercato/cezar',
      sha: SHA,
      token: 'tok',
      fetchImpl,
      sleep: vi.fn(),
      log: () => {},
    });

    expect(result).toEqual({
      ok: false,
      reason: 'failed',
      conclusion: 'failure',
      runUrl: 'https://github.com/open-mercato/cezar/actions/runs/987654321',
      waitedMinutes: 0,
    });
    expect(sanitizeConclusion('timed_out')).toBe('timed_out');
    expect(sanitizeConclusion('BAD-TOKEN', 'unknown')).toBe('unknown');
    expect(buildRunUrl({ repo: 'open-mercato/cezar', runId: 'not-a-number' })).toBe('');
    expect(buildRunUrl({ repo: '../escape', runId: 123 })).toBe('');
  });

  it('returns ok=false with reason=timed_out when CI stays pending past maxWaitMs', async () => {
    let clock = 0;
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({ workflow_runs: [makeRun({ status: 'in_progress', conclusion: null })] }),
    );
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });

    const result = await waitForGreenMainCi({
      repo: 'open-mercato/cezar',
      sha: SHA,
      token: 'tok',
      maxWaitMs: 30_000,
      pollIntervalMs: 15_000,
      fetchImpl,
      sleep,
      now: () => clock,
      log: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('timed_out');
    expect(result.conclusion).toBe('in_progress');
    expect(result.waitedMinutes).toBe(1);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('retries per-request TimeoutError aborts and ends in timed_out within maxWaitMs', async () => {
    const timeoutErr = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

    // Transient abort recovers on the next poll
    let clock = 0;
    const recoverFetch = vi
      .fn()
      .mockRejectedValueOnce(timeoutErr())
      .mockResolvedValueOnce(jsonResponse({ workflow_runs: [makeRun()] }));
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const recovered = await waitForGreenMainCi({
      repo: 'open-mercato/cezar',
      sha: SHA,
      token: 'tok',
      maxWaitMs: 120_000,
      pollIntervalMs: 30_000,
      fetchImpl: recoverFetch,
      sleep,
      now: () => clock,
      log: () => {},
    });
    expect(recovered.ok).toBe(true);
    expect(sleep).toHaveBeenCalledTimes(1);

    // Repeated aborts end cleanly in timed_out once maxWaitMs elapses
    let abortClock = 0;
    const alwaysAbort = vi.fn().mockRejectedValue(timeoutErr());
    const abortSleep = vi.fn(async (ms: number) => {
      abortClock += ms;
    });
    const timedOut = await waitForGreenMainCi({
      repo: 'open-mercato/cezar',
      sha: SHA,
      token: 'tok',
      maxWaitMs: 120_000,
      pollIntervalMs: 30_000,
      fetchImpl: alwaysAbort,
      sleep: abortSleep,
      now: () => abortClock,
      log: () => {},
    });
    expect(timedOut).toEqual({
      ok: false,
      reason: 'timed_out',
      conclusion: 'timed_out',
      runUrl: '',
      waitedMinutes: 2,
    });
    expect(abortSleep).toHaveBeenCalledTimes(4);
  });

  it('waits the grace window for a missing run, then returns ok=false with reason=no_run', async () => {
    let clock = 0;
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ workflow_runs: [] }));
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });

    const result = await waitForGreenMainCi({
      repo: 'open-mercato/cezar',
      sha: SHA,
      token: 'tok',
      maxWaitMs: 90_000,
      pollIntervalMs: 15_000,
      noRunGraceMs: 30_000,
      fetchImpl,
      sleep,
      now: () => clock,
      log: () => {},
    });

    expect(result).toEqual({ ok: false, reason: 'no_run', conclusion: '', runUrl: '', waitedMinutes: 1 });
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('retries transient 5xx responses and throws on 403 permission errors', async () => {
    let clock = 0;
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const transientFetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ message: 'bad gateway' }, 502))
      .mockResolvedValueOnce(jsonResponse({ workflow_runs: [makeRun()] }));

    const recovered = await waitForGreenMainCi({
      repo: 'open-mercato/cezar',
      sha: SHA,
      token: 'tok',
      maxWaitMs: 60_000,
      pollIntervalMs: 5_000,
      fetchImpl: transientFetch,
      sleep,
      now: () => clock,
      log: () => {},
    });
    expect(recovered.ok).toBe(true);

    const forbiddenFetch = vi.fn().mockResolvedValue(jsonResponse({ message: 'Forbidden' }, 403));
    await expect(
      waitForGreenMainCi({
        repo: 'open-mercato/cezar',
        sha: SHA,
        token: 'tok',
        fetchImpl: forbiddenFetch,
        sleep,
        now: () => clock,
        log: () => {},
      }),
    ).rejects.toThrow(/GitHub API 403/);
  });

  it('formats GITHUB_OUTPUT lines cleanly and rejects untrusted values', () => {
    expect(
      formatGithubOutput({
        ok: true,
        reason: 'passed',
        conclusion: 'success',
        runUrl: 'https://github.com/open-mercato/cezar/actions/runs/50660443082',
        waitedMinutes: 4,
      }),
    ).toBe(
      'ok=true\nreason=passed\nconclusion=success\nrun_url=https://github.com/open-mercato/cezar/actions/runs/50660443082\nwaited_minutes=4\n',
    );
    expect(
      formatGithubOutput({
        ok: false,
        reason: 'bad\nreason',
        conclusion: 'BAD!',
        runUrl: 'https://evil.example/not-a-run',
        waitedMinutes: -5,
      }),
    ).toBe('ok=false\nreason=unknown\nconclusion=unknown\nrun_url=\nwaited_minutes=0\n');
  });
});
