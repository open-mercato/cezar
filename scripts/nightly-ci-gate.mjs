#!/usr/bin/env node
// Verifies that main's tip commit already has a green `ci.yml` push run before
// nightly.yml builds and publishes it. Replaces the serial in-job verification
// (typecheck + test:unit + full `npm test`) that grew past the 30-minute timeout.
//
// Polls with a bounded wait when `ci.yml` is still queued/running for `GITHUB_SHA`.
// Always writes outputs (`ok`, `reason`, `conclusion`, `run_url`, `waited_minutes`)
// to `$GITHUB_OUTPUT` so the workflow summary can explain what happened, then exits
// non-zero whenever `ok=false` (failed, cancelled/superseded, missing, different
// commit, or timed out) so a skipped publish never shows a green check.

import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEFAULT_WORKFLOW = 'ci.yml';
export const DEFAULT_BRANCH = 'main';
export const DEFAULT_MAX_WAIT_MS = 15 * 60 * 1000;
export const DEFAULT_POLL_INTERVAL_MS = 30 * 1000;
export const DEFAULT_NO_RUN_GRACE_MS = 60 * 1000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30 * 1000;
export const DEFAULT_API_BASE = 'https://api.github.com';
export const DEFAULT_SERVER_URL = 'https://github.com';

const TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_CONSECUTIVE_TRANSIENT_ERRORS = 3;
const SAFE_TOKEN_RE = /^[a-z_]+$/;
const SAFE_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

/**
 * Validates a workflow status/conclusion token against `/^[a-z_]+$/` so untrusted
 * HTTP response strings never flow raw into `$GITHUB_OUTPUT`.
 */
export function sanitizeConclusion(value, fallback = 'unknown') {
  return typeof value === 'string' && SAFE_TOKEN_RE.test(value) ? value : fallback;
}

/**
 * Builds a workflow run URL from the repository slug and numeric run id instead of
 * trusting the API response's `html_url` string.
 */
export function buildRunUrl({ repo, runId, serverUrl = DEFAULT_SERVER_URL }) {
  const numericId = typeof runId === 'number' ? runId : Number(runId);
  if (!Number.isSafeInteger(numericId) || numericId <= 0) return '';
  if (typeof repo !== 'string' || !SAFE_REPO_RE.test(repo)) return '';
  if (repo.split('/').some((segment) => segment === '.' || segment === '..')) return '';
  return `${serverUrl.replace(/\/$/, '')}/${repo}/actions/runs/${numericId}`;
}

/**
 * Classifies the workflow runs for one `(sha, branch)` push.
 *
 * Returns one of:
 * - `{ state: 'passed', run }` — at least one completed push run succeeded
 * - `{ state: 'pending', run }` — no run succeeded yet, and at least one is still active
 * - `{ state: 'failed', run }` — every run finished without succeeding (latest run reported)
 * - `{ state: 'missing' }` — no matching push run exists yet
 */
export function evaluateWorkflowRuns(runs, { sha, branch = DEFAULT_BRANCH }) {
  const matching = runs
    .filter((run) => run && run.head_sha === sha && run.event === 'push' && run.head_branch === branch)
    .sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? ''));

  if (matching.length === 0) {
    return { state: 'missing' };
  }

  const green = matching.find((run) => run.status === 'completed' && run.conclusion === 'success');
  if (green) {
    return { state: 'passed', run: green };
  }

  const active = matching.find((run) => run.status !== 'completed');
  if (active) {
    return { state: 'pending', run: active };
  }

  return { state: 'failed', run: matching[0] };
}

/**
 * Fetches `ci.yml` push runs for `sha` on `branch` from the GitHub REST API.
 */
export async function fetchWorkflowRuns({
  repo,
  sha,
  token,
  workflow = DEFAULT_WORKFLOW,
  branch = DEFAULT_BRANCH,
  apiBase = DEFAULT_API_BASE,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  fetchImpl = fetch,
}) {
  const params = new URLSearchParams({
    head_sha: sha,
    event: 'push',
    branch,
    per_page: '20',
  });
  const url = `${apiBase.replace(/\/$/, '')}/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?${params}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'cezar-nightly-ci-gate',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(requestTimeoutMs) });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const error = new Error(
      `GitHub API ${response.status} querying ${workflow} runs for ${sha.slice(0, 12)}: ${body.slice(0, 300)}`,
    );
    error.status = response.status;
    throw error;
  }
  const data = await response.json();
  return Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
}

/**
 * Polls until `ci.yml` succeeds, fails, or exceeds the wait window.
 */
export async function waitForGreenMainCi({
  repo,
  sha,
  token,
  workflow = DEFAULT_WORKFLOW,
  branch = DEFAULT_BRANCH,
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  noRunGraceMs = DEFAULT_NO_RUN_GRACE_MS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  apiBase = DEFAULT_API_BASE,
  serverUrl = DEFAULT_SERVER_URL,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  log = (msg) => console.log(msg),
}) {
  const startedAt = now();
  let consecutiveErrors = 0;
  let lastPending = null;
  const waitedMinutesSinceStart = () => Math.max(0, Math.round((now() - startedAt) / 60_000));

  for (;;) {
    let runs;
    try {
      runs = await fetchWorkflowRuns({
        repo,
        sha,
        token,
        workflow,
        branch,
        apiBase,
        requestTimeoutMs,
        fetchImpl,
      });
      consecutiveErrors = 0;
    } catch (error) {
      const isAbort = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      const transient = isAbort || TRANSIENT_STATUSES.has(error?.status) || error?.status === undefined;
      consecutiveErrors += 1;
      const elapsedMs = now() - startedAt;
      if (isAbort && elapsedMs >= maxWaitMs) {
        const waitedMinutes = waitedMinutesSinceStart();
        const conclusion = lastPending ? sanitizeConclusion(lastPending.status, 'in_progress') : 'timed_out';
        const runUrl = lastPending ? buildRunUrl({ repo, runId: lastPending.id, serverUrl }) : '';
        log(`GitHub API request timed out after ${Math.round(elapsedMs / 1000)}s total wait.`);
        return {
          ok: false,
          reason: 'timed_out',
          conclusion,
          runUrl,
          waitedMinutes,
        };
      }
      if (!transient || (!isAbort && consecutiveErrors >= MAX_CONSECUTIVE_TRANSIENT_ERRORS) || elapsedMs >= maxWaitMs) {
        throw error;
      }
      const waitMs = Math.min(pollIntervalMs, Math.max(0, maxWaitMs - elapsedMs));
      log(`Transient GitHub API error (${error.message}); retrying in ${Math.ceil(waitMs / 1000)}s...`);
      await sleep(waitMs);
      continue;
    }

    const verdict = evaluateWorkflowRuns(runs, { sha, branch });
    const shortSha = sha.slice(0, 12);

    if (verdict.state === 'passed') {
      const runUrl = buildRunUrl({ repo, runId: verdict.run.id, serverUrl });
      const conclusion = sanitizeConclusion(verdict.run.conclusion, 'success');
      log(`CI (${workflow}) passed for ${branch} at ${shortSha}: ${runUrl || verdict.run.id}`);
      return {
        ok: true,
        reason: 'passed',
        conclusion,
        runUrl,
        waitedMinutes: waitedMinutesSinceStart(),
      };
    }

    if (verdict.state === 'failed') {
      const runUrl = buildRunUrl({ repo, runId: verdict.run.id, serverUrl });
      const conclusion = sanitizeConclusion(verdict.run.conclusion, 'failure');
      const reason = conclusion === 'cancelled' ? 'superseded' : 'failed';
      log(
        reason === 'superseded'
          ? `CI (${workflow}) for ${branch} at ${shortSha} was cancelled (superseded): ${runUrl || verdict.run.id}`
          : `CI (${workflow}) for ${branch} at ${shortSha} finished with "${conclusion}": ${runUrl || verdict.run.id}`,
      );
      return {
        ok: false,
        reason,
        conclusion,
        runUrl,
        waitedMinutes: waitedMinutesSinceStart(),
      };
    }

    const elapsedMs = now() - startedAt;

    if (verdict.state === 'missing') {
      if (elapsedMs >= noRunGraceMs || elapsedMs >= maxWaitMs) {
        log(`No ${workflow} push run found for ${branch} at ${shortSha}.`);
        return {
          ok: false,
          reason: 'no_run',
          conclusion: '',
          runUrl: '',
          waitedMinutes: waitedMinutesSinceStart(),
        };
      }
      const remainingMs = Math.min(noRunGraceMs - elapsedMs, maxWaitMs - elapsedMs);
      const waitMs = Math.min(pollIntervalMs, Math.max(0, remainingMs));
      log(`No ${workflow} push run yet for ${shortSha}; waiting ${Math.ceil(waitMs / 1000)}s...`);
      await sleep(waitMs);
      continue;
    }

    // verdict.state === 'pending'
    lastPending = verdict.run;
    const pendingStatus = sanitizeConclusion(verdict.run.status, 'in_progress');
    const pendingRunUrl = buildRunUrl({ repo, runId: verdict.run.id, serverUrl });
    if (elapsedMs >= maxWaitMs) {
      log(
        `CI (${workflow}) for ${branch} at ${shortSha} is still "${pendingStatus}" after ${Math.round(elapsedMs / 1000)}s: ${pendingRunUrl || verdict.run.id}`,
      );
      return {
        ok: false,
        reason: 'timed_out',
        conclusion: pendingStatus,
        runUrl: pendingRunUrl,
        waitedMinutes: waitedMinutesSinceStart(),
      };
    }

    const waitMs = Math.min(pollIntervalMs, Math.max(0, maxWaitMs - elapsedMs));
    log(
      `CI (${workflow}) for ${branch} at ${shortSha} is "${pendingStatus}"; polling again in ${Math.ceil(waitMs / 1000)}s...`,
    );
    await sleep(waitMs);
  }
}

const SAFE_RUN_URL_RE = /^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/actions\/runs\/\d+$/;

export function formatGithubOutput(result) {
  const ok = result.ok ? 'true' : 'false';
  const reason = sanitizeConclusion(result.reason, 'unknown');
  const conclusion = result.conclusion === '' ? '' : sanitizeConclusion(result.conclusion, 'unknown');
  const runUrl = typeof result.runUrl === 'string' && SAFE_RUN_URL_RE.test(result.runUrl) ? result.runUrl : '';
  const rawMinutes = Number(result.waitedMinutes);
  const waitedMinutes = Number.isFinite(rawMinutes) && rawMinutes >= 0 ? Math.round(rawMinutes) : 0;
  return [
    `ok=${ok}`,
    `reason=${reason}`,
    `conclusion=${conclusion}`,
    `run_url=${runUrl}`,
    `waited_minutes=${waitedMinutes}`,
  ].join('\n') + '\n';
}

export function formatFailureMessage(result, { sha, workflow = DEFAULT_WORKFLOW, branch = DEFAULT_BRANCH }) {
  const shortSha = String(sha ?? '').slice(0, 12);
  const runSuffix = result.runUrl ? ` (${result.runUrl})` : '';
  switch (result.reason) {
    case 'failed':
      return `Nightly NOT published: ${workflow} for ${branch} at ${shortSha} finished with "${result.conclusion}"${runSuffix}`;
    case 'superseded':
      return `Nightly NOT published: ${workflow} for ${branch} at ${shortSha} was cancelled (superseded by a newer push)${runSuffix}`;
    case 'timed_out':
      return `Nightly NOT published: ${workflow} for ${branch} at ${shortSha} was still "${result.conclusion}" after waiting ${result.waitedMinutes ?? 0} minute(s)${runSuffix}`;
    case 'no_run':
      return `Nightly NOT published: no ${workflow} push run was found for ${branch} at ${shortSha} (missing or only ran for a different commit)`;
    default:
      return `Nightly NOT published: ${workflow} for ${branch} at ${shortSha} is not green (${result.reason})${runSuffix}`;
  }
}

export async function runCli({
  env = process.env,
  writeOutput = (file, content) => appendFileSync(file, content, 'utf8'),
  logError = (msg) => console.error(msg),
  waitForCi = waitForGreenMainCi,
} = {}) {
  const repo = env.GITHUB_REPOSITORY ?? '';
  const sha = env.GITHUB_SHA ?? '';
  if (!repo || !sha) {
    logError('nightly-ci-gate: GITHUB_REPOSITORY and GITHUB_SHA are required.');
    return 1;
  }
  const workflow = env.CI_WORKFLOW || DEFAULT_WORKFLOW;
  const branch = env.CI_BRANCH || DEFAULT_BRANCH;
  const result = await waitForCi({
    repo,
    sha,
    token: env.GITHUB_TOKEN ?? '',
    workflow,
    branch,
    maxWaitMs: parseSecondsEnv('CI_MAX_WAIT_SECONDS', DEFAULT_MAX_WAIT_MS, env),
    pollIntervalMs: parseSecondsEnv('CI_POLL_INTERVAL_SECONDS', DEFAULT_POLL_INTERVAL_MS, env),
    noRunGraceMs: parseSecondsEnv('CI_NO_RUN_GRACE_SECONDS', DEFAULT_NO_RUN_GRACE_MS, env),
    apiBase: env.GITHUB_API_URL || DEFAULT_API_BASE,
    serverUrl: env.GITHUB_SERVER_URL || DEFAULT_SERVER_URL,
  });
  if (env.GITHUB_OUTPUT) {
    writeOutput(env.GITHUB_OUTPUT, formatGithubOutput(result));
  }
  if (!result.ok) {
    logError(`::error::${formatFailureMessage(result, { sha, workflow, branch })}`);
    return 1;
  }
  return 0;
}

function parseSecondsEnv(name, fallbackMs, env = process.env) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid ${name}: "${raw}"`);
  }
  return parsed * 1000;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const exitCode = await runCli();
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
