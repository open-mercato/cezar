#!/usr/bin/env node
// Verifies that main's tip commit already has a green `ci.yml` push run before
// nightly.yml builds and publishes it. Replaces the serial in-job verification
// (typecheck + test:unit + full `npm test`) that grew past the 30-minute timeout.
//
// Polls with a bounded wait when `ci.yml` is still queued/running for `GITHUB_SHA`.
// Exits 0 with `ok=false` when CI failed, timed out, or never ran for the commit so
// nightly.yml can skip publishing cleanly with a clear step summary. Exits non-zero
// only on unexpected API/configuration failures (e.g. missing `actions: read`).

import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEFAULT_WORKFLOW = 'ci.yml';
export const DEFAULT_BRANCH = 'main';
export const DEFAULT_MAX_WAIT_MS = 15 * 60 * 1000;
export const DEFAULT_POLL_INTERVAL_MS = 30 * 1000;
export const DEFAULT_NO_RUN_GRACE_MS = 60 * 1000;
export const DEFAULT_API_BASE = 'https://api.github.com';

const TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_CONSECUTIVE_TRANSIENT_ERRORS = 3;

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
  const response = await fetchImpl(url, { headers });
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
  apiBase = DEFAULT_API_BASE,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  log = (msg) => console.log(msg),
}) {
  const startedAt = now();
  let consecutiveErrors = 0;

  for (;;) {
    let runs;
    try {
      runs = await fetchWorkflowRuns({ repo, sha, token, workflow, branch, apiBase, fetchImpl });
      consecutiveErrors = 0;
    } catch (error) {
      const transient = TRANSIENT_STATUSES.has(error?.status) || error?.status === undefined;
      consecutiveErrors += 1;
      const elapsedMs = now() - startedAt;
      if (!transient || consecutiveErrors >= MAX_CONSECUTIVE_TRANSIENT_ERRORS || elapsedMs >= maxWaitMs) {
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
      log(`CI (${workflow}) passed for ${branch} at ${shortSha}: ${verdict.run.html_url ?? verdict.run.id}`);
      return {
        ok: true,
        reason: 'passed',
        conclusion: verdict.run.conclusion ?? 'success',
        runUrl: verdict.run.html_url ?? '',
      };
    }

    if (verdict.state === 'failed') {
      const conclusion = verdict.run.conclusion ?? 'failure';
      log(`CI (${workflow}) for ${branch} at ${shortSha} finished with "${conclusion}": ${verdict.run.html_url ?? verdict.run.id}`);
      return {
        ok: false,
        reason: 'failed',
        conclusion,
        runUrl: verdict.run.html_url ?? '',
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
        };
      }
      const remainingMs = Math.min(noRunGraceMs - elapsedMs, maxWaitMs - elapsedMs);
      const waitMs = Math.min(pollIntervalMs, Math.max(0, remainingMs));
      log(`No ${workflow} push run yet for ${shortSha}; waiting ${Math.ceil(waitMs / 1000)}s...`);
      await sleep(waitMs);
      continue;
    }

    // verdict.state === 'pending'
    if (elapsedMs >= maxWaitMs) {
      log(
        `CI (${workflow}) for ${branch} at ${shortSha} is still "${verdict.run.status}" after ${Math.round(elapsedMs / 1000)}s: ${verdict.run.html_url ?? verdict.run.id}`,
      );
      return {
        ok: false,
        reason: 'timed_out',
        conclusion: verdict.run.status ?? 'in_progress',
        runUrl: verdict.run.html_url ?? '',
      };
    }

    const waitMs = Math.min(pollIntervalMs, Math.max(0, maxWaitMs - elapsedMs));
    log(
      `CI (${workflow}) for ${branch} at ${shortSha} is "${verdict.run.status}"; polling again in ${Math.ceil(waitMs / 1000)}s...`,
    );
    await sleep(waitMs);
  }
}

export function formatGithubOutput(result) {
  const safe = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ');
  return [
    `ok=${result.ok ? 'true' : 'false'}`,
    `reason=${safe(result.reason)}`,
    `conclusion=${safe(result.conclusion)}`,
    `run_url=${safe(result.runUrl)}`,
  ].join('\n') + '\n';
}

function parseSecondsEnv(name, fallbackMs) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid ${name}: "${raw}"`);
  }
  return parsed * 1000;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const sha = process.env.GITHUB_SHA ?? '';
  if (!repo || !sha) {
    console.error('nightly-ci-gate: GITHUB_REPOSITORY and GITHUB_SHA are required.');
    process.exit(1);
  }
  const result = await waitForGreenMainCi({
    repo,
    sha,
    token: process.env.GITHUB_TOKEN ?? '',
    workflow: process.env.CI_WORKFLOW || DEFAULT_WORKFLOW,
    branch: process.env.CI_BRANCH || DEFAULT_BRANCH,
    maxWaitMs: parseSecondsEnv('CI_MAX_WAIT_SECONDS', DEFAULT_MAX_WAIT_MS),
    pollIntervalMs: parseSecondsEnv('CI_POLL_INTERVAL_SECONDS', DEFAULT_POLL_INTERVAL_MS),
    noRunGraceMs: parseSecondsEnv('CI_NO_RUN_GRACE_SECONDS', DEFAULT_NO_RUN_GRACE_MS),
    apiBase: process.env.GITHUB_API_URL || DEFAULT_API_BASE,
  });
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, formatGithubOutput(result), 'utf8');
  }
}
