import { z } from 'zod';
import type { GithubBaseCi, GithubBaseCiResponse, GithubBaseCiWorkflow } from '@open-mercato/cezar-contract';
import { runGh } from './github.ts';

/**
 * The base branch's CI verdict (spec 2026-12-01-base-branch-ci-status): the newest DECISIVE push
 * run per workflow. A repo whose CI cancels in-progress runs on every push (open-mercato: ~85% of
 * `main` runs) never has a verdict on its tip, so cancelled/skipped/running runs never decide.
 */

/** Push runs read per request — ~40 pushes on a two-workflow repo. */
export const BASE_CI_RUN_LIMIT = 100;
/** Failing workflows whose job names are read (one `gh run view` each). */
export const BASE_CI_JOB_READS = 3;
export const BASE_CI_JOBS_MAX = 20;
export const BASE_CI_CACHE_MS = 2 * 60_000;
const CACHE_MAX = 50;

/** A branch name safe to hand to `gh` — git's ref charset, never a leading dash. */
export const BASE_BRANCH_PATTERN = /^(?!-)[A-Za-z0-9._/-]{1,255}$/;

export const ghBaseCiRunSchema = z.object({
  databaseId: z.number(),
  workflowName: z.string().nullish(),
  name: z.string().nullish(),
  status: z.string().nullish(),
  conclusion: z.string().nullish(),
  headSha: z.string().nullish(),
  createdAt: z.string(),
  updatedAt: z.string().nullish(),
  url: z.string().nullish(),
});
export type GhBaseCiRun = z.infer<typeof ghBaseCiRunSchema>;

const ghJobsSchema = z.object({
  jobs: z.array(z.object({ name: z.string(), conclusion: z.string().nullish() })).nullish(),
});

const FAILING = new Set(['failure', 'timed_out', 'startup_failure']);
const verdictOf = (run: GhBaseCiRun): 'passing' | 'failing' | null => {
  const c = (run.conclusion ?? '').toLowerCase();
  if (c === 'success') return 'passing';
  return FAILING.has(c) ? 'failing' : null;
};

/** Pure: push runs (any order) → one verdict per workflow, plus the deciding run ids. */
export function summarizeBaseCi(
  branch: string,
  runs: GhBaseCiRun[],
  now = new Date(),
): { baseCi: GithubBaseCi; failingRunIds: Map<string, number> } {
  const byWorkflow = new Map<string, GhBaseCiRun[]>();
  for (const run of runs) {
    const name = run.workflowName || run.name || '';
    if (!name) continue;
    const list = byWorkflow.get(name) ?? [];
    list.push(run);
    byWorkflow.set(name, list);
  }
  const workflows: GithubBaseCiWorkflow[] = [];
  const failingRunIds = new Map<string, number>();
  for (const [name, list] of byWorkflow) {
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const decisiveAt = list.findIndex((run) => verdictOf(run) !== null);
    const decisive = list[decisiveAt];
    const state = decisive ? verdictOf(decisive) : null;
    if (!decisive || !state) continue;
    const running = list.slice(0, decisiveAt).some((run) => (run.status ?? '').toLowerCase() !== 'completed');
    let failingSince: string | undefined;
    if (state === 'failing') {
      failingRunIds.set(name, decisive.databaseId);
      for (const run of list.slice(decisiveAt)) {
        const verdict = verdictOf(run);
        if (verdict === 'passing') break;
        if (verdict === 'failing') failingSince = run.createdAt;
      }
    }
    workflows.push({
      name,
      state,
      runUrl: decisive.url ?? '',
      headSha: decisive.headSha ?? '',
      completedAt: decisive.updatedAt ?? decisive.createdAt,
      ...(failingSince ? { failingSince } : {}),
      running,
    });
  }
  workflows.sort((a, b) => a.name.localeCompare(b.name));
  const state = workflows.length === 0 ? 'unknown' : workflows.some((w) => w.state === 'failing') ? 'failing' : 'passing';
  return { baseCi: { branch, state, workflows, checkedAt: now.toISOString() }, failingRunIds };
}

/** Runs `gh` with the given arguments in the project; injected so the fetch is testable. */
export type GhRunner = (args: string[]) => Promise<string>;

const cache = new Map<string, { at: number; value: Promise<GithubBaseCiResponse> }>();
const defaultBranchCache = new Map<string, { at: number; branch: string }>();

export function __clearBaseCiCacheForTests(): void {
  cache.clear();
  defaultBranchCache.clear();
}

async function defaultBranch(repoRoot: string, run: GhRunner): Promise<string | null> {
  const hit = defaultBranchCache.get(repoRoot);
  if (hit && Date.now() - hit.at < 60 * 60_000) return hit.branch;
  const branch = (await run(['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'])).trim();
  if (!BASE_BRANCH_PATTERN.test(branch)) return null;
  defaultBranchCache.set(repoRoot, { at: Date.now(), branch });
  return branch;
}

async function readBaseCi(branch: string, run: GhRunner): Promise<GithubBaseCiResponse> {
  const raw = await run([
    'run', 'list', `--branch=${branch}`, '--event=push', `--limit=${BASE_CI_RUN_LIMIT}`,
    '--json', 'databaseId,workflowName,name,status,conclusion,headSha,createdAt,updatedAt,url',
  ]);
  const runs = z.array(ghBaseCiRunSchema).parse(JSON.parse(raw));
  const { baseCi, failingRunIds } = summarizeBaseCi(branch, runs);
  const reads = [...failingRunIds].slice(0, BASE_CI_JOB_READS);
  await Promise.all(reads.map(async ([name, id]) => {
    try {
      const jobs = ghJobsSchema.parse(JSON.parse(await run(['run', 'view', String(id), '--json', 'jobs']))).jobs ?? [];
      const failed = jobs.filter((job) => FAILING.has((job.conclusion ?? '').toLowerCase())).map((job) => job.name);
      const workflow = baseCi.workflows.find((w) => w.name === name);
      if (workflow) workflow.failedJobs = failed.slice(0, BASE_CI_JOBS_MAX);
    } catch {
      // Job names are detail; the verdict stands without them.
    }
  }));
  return { available: true, baseCi };
}

/**
 * The base branch's CI verdict, cached per project and branch for `BASE_CI_CACHE_MS` and shared
 * by concurrent callers, so a cockpit and every parked monitor cost one `gh run list`. Never
 * throws: `gh` missing, logged out or offline degrades to `{ available: false, reason }`.
 */
export async function fetchBaseCiStatus(
  repoRoot: string,
  branch?: string,
  options: { refresh?: boolean; run?: GhRunner } = {},
): Promise<GithubBaseCiResponse> {
  if (process.env.CEZ_DRY_RUN === '1') return mockBaseCi(branch ?? 'main');
  const run = options.run ?? ((args: string[]) => runGh(repoRoot, args));
  try {
    const target = branch ?? (await defaultBranch(repoRoot, run));
    if (!target || !BASE_BRANCH_PATTERN.test(target)) return { available: false, reason: 'no base branch' };
    const key = `${repoRoot}\0${target}`;
    const hit = cache.get(key);
    if (!options.refresh && hit && Date.now() - hit.at < BASE_CI_CACHE_MS) return await hit.value;
    const value = readBaseCi(target, run).catch((): GithubBaseCiResponse => {
      cache.delete(key); // a failure is never cached
      return { available: false, reason: 'GitHub Actions runs are unavailable' };
    });
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(key, { at: Date.now(), value });
    return await value;
  } catch {
    return { available: false, reason: 'GitHub Actions runs are unavailable' };
  }
}

/** The base branch a PR targets, for the monitoring watch; `null` when it cannot tell. */
const prBaseCache = new Map<string, string>();
export async function fetchPrBaseRef(repoRoot: string, pr: number, run?: GhRunner): Promise<string | null> {
  const key = `${repoRoot}\0${pr}`;
  const hit = prBaseCache.get(key);
  if (hit) return hit;
  try {
    const exec = run ?? ((args: string[]) => runGh(repoRoot, args));
    const base = (await exec(['pr', 'view', String(pr), '--json', 'baseRefName', '--jq', '.baseRefName'])).trim();
    if (!BASE_BRANCH_PATTERN.test(base)) return null;
    if (prBaseCache.size >= 500) prBaseCache.clear();
    prBaseCache.set(key, base);
    return base;
  } catch {
    return null;
  }
}

/** CEZ_DRY_RUN=1 — a green base so the offline cockpit shows the chip. */
function mockBaseCi(branch: string): GithubBaseCiResponse {
  const at = new Date(Date.now() - 60 * 60_000).toISOString();
  return {
    available: true,
    baseCi: {
      branch,
      state: 'passing',
      workflows: [{ name: 'CI', state: 'passing', runUrl: 'https://github.com/mock/repo/actions', headSha: 'f'.repeat(40), completedAt: at, running: false }],
      checkedAt: new Date().toISOString(),
    },
  };
}
