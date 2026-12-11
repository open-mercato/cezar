import { promisify } from 'node:util';
import { githubReviewPrRef, QUICK_TASKS_GOAL, type Goal } from '@open-mercato/cezar-contract';

import { execFile } from '../core/process-launch.ts';

import { parseRemote, type ParsedRemote } from '../git-remotes.ts';
import { remoteHoldsRepo } from '../workflows/pr-checkout.ts';
import type { RunRecord } from '../runs/store.ts';
import { prTie, type ManagerProjectSource } from './snapshot.ts';

/**
 * "review #484" or "review <PR url>" said to Do something or the workspace chat (item-7fb3fc): the
 * goal that owns that PR takes it, else a review goal, else Quick tasks, and the task runs in the
 * project whose GitHub remote owns the PR's repo, with the review workflow.
 */
export interface PrReview {
  number: number;
  /** Present when the text gave a URL; else built from the project's remote. */
  url?: string;
  repo?: { host: string; owner: string; repo: string };
}

export const REVIEW_WORKFLOW = 'review-pr';

const REVIEW = /^\s*(?:(?:please|kindly|can you|could you)\s+)?(?:re-?)?review\b/i;
const NUMBER = /^\s*(?:(?:please|kindly|can you|could you)\s+)?(?:re-?)?review\s+(?:(?:the\s+)?(?:pr|pull request)\s*)?#?(\d+)\b/i;
const URL = /https?:\/\/[^\s)>\]]+\/pull\/\d+\/?/i;

/** The PR a review request names on its first line, or undefined when it is not one. */
export function parsePrReview(text: string): PrReview | undefined {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? '';
  if (!REVIEW.test(line)) return undefined;
  const url = URL.exec(line)?.[0];
  const ref = url ? githubReviewPrRef(url) : undefined;
  if (ref) return { number: ref.number, url: ref.url, repo: { host: ref.host, owner: ref.owner, repo: ref.repo } };
  const number = Number(NUMBER.exec(line)?.[1]);
  return Number.isSafeInteger(number) && number > 0 ? { number } : undefined;
}

/**
 * A review given by URL, also as the bare URL a review-pr task carries: the PR whose repo picks the
 * project the review runs in.
 */
export function prReviewOf(text: string, workflow?: string): PrReview | undefined {
  const said = parsePrReview(text);
  if (said || workflow !== REVIEW_WORKFLOW) return said;
  const ref = githubReviewPrRef(URL.exec(text.trim().split(/\r?\n/, 1)[0] ?? '')?.[0]);
  return ref ? { number: ref.number, url: ref.url, repo: { host: ref.host, owner: ref.owner, repo: ref.repo } } : undefined;
}

/** A forge remote; `url` is the remote as written, so an SSH host alias still matches. */
export type ProjectRemote = ParsedRemote & { url?: string };

const run = promisify(execFile);
const remoteCache = new Map<string, { at: number; remotes: ProjectRemote[] }>();

/** A project's forge remotes, read from git (no network), cached for a minute. */
export async function projectRemotes(root: string): Promise<ProjectRemote[]> {
  const hit = remoteCache.get(root);
  if (hit && Date.now() - hit.at < 60_000) return hit.remotes;
  const out = await run('git', ['-C', root, 'remote', '-v'], { timeout: 5_000 }).then((result) => result.stdout, () => '');
  const remotes = out.split('\n').flatMap((line) => {
    const url = line.split(/\s+/)[1] ?? '';
    const parsed = parseRemote(url);
    return parsed ? [{ ...parsed, url }] : [];
  });
  remoteCache.set(root, { at: Date.now(), remotes });
  return remotes;
}

type Repo = { host: string; owner: string; repo: string };
const same = (a: Repo, b: Repo) =>
  a.host.toLowerCase() === b.host.toLowerCase() && a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();
/** 2: a remote IS the repo on its own host; 1: through an SSH host alias; 0: none (a fork alone is not the repo). */
const holds = (remotes: readonly ProjectRemote[], repo: Repo) => Math.max(0, ...remotes.map((remote) => {
  const match = remote.url ? remoteHoldsRepo(remote.url, repo) : same(remote, repo) ? 'exact' : undefined;
  return match === 'exact' ? 2 : match === 'alias' ? 1 : 0;
}));

/** The available project whose remote holds `repo`, an exact remote before an alias, else undefined. */
export async function projectHoldingRepo<S extends ManagerProjectSource>(
  repo: Repo, sources: readonly S[], remotesOf: (root: string) => Promise<ProjectRemote[]> = projectRemotes,
): Promise<S | undefined> {
  const ranked = await Promise.all(sources.filter((source) => source.available)
    .map(async (source) => ({ source, rank: holds(await remotesOf(source.root), repo) })));
  const best = Math.max(0, ...ranked.map(({ rank }) => rank));
  return best ? ranked.find(({ rank }) => rank === best)?.source : undefined;
}

/**
 * Where a task that reviews a PR by URL runs (item-2d27cf): the named project when its remote holds
 * the PR's repo, else the project that does, else the named one. Any other task stays where it was named.
 */
export async function prReviewHome(
  input: { projectId: string; task?: string; workflow?: string }, sources: readonly ManagerProjectSource[],
  remotesOf: (root: string) => Promise<ProjectRemote[]> = projectRemotes,
): Promise<string> {
  const repo = prReviewOf(input.task ?? '', input.workflow)?.repo;
  if (!repo) return input.projectId;
  // Named first, so it wins a tie with another project holding the repo just as well.
  const ordered = [...sources].sort((a, b) => Number(b.id === input.projectId) - Number(a.id === input.projectId));
  return (await projectHoldingRepo(repo, ordered, remotesOf))?.id ?? input.projectId;
}

const tied = (run: RunRecord, number: number) => prTie(run, number) !== undefined || run.prNumber === number || run.prHead?.number === number;

/**
 * The project the review runs in: the one whose remote owns the URL's repo; for a bare number, the
 * one with a task on that PR, else the only GitHub project, else the first. Its PR URL comes with it.
 */
export async function prReviewProject(
  pr: PrReview,
  sources: readonly ManagerProjectSource[],
  remotesOf: (root: string) => Promise<ProjectRemote[]> = projectRemotes,
): Promise<{ projectId: string; url?: string } | undefined> {
  if (pr.repo) {
    const owner = await projectHoldingRepo(pr.repo, sources, remotesOf);
    return owner ? { projectId: owner.id, ...(pr.url ? { url: pr.url } : {}) } : undefined;
  }
  const usable = sources.filter((source) => source.available);
  const withRemotes = await Promise.all(usable.map(async (source) => ({ source, remotes: await remotesOf(source.root) })));
  const github = withRemotes.filter(({ remotes }) => remotes.some((remote) => remote.host.includes('github')));
  const chosen = withRemotes.find(({ source }) => source.runs().some((candidate) => tied(candidate, pr.number)))
    ?? (github.length === 1 ? github[0] : undefined)
    ?? withRemotes[0];
  if (!chosen) return undefined;
  const remote = chosen.remotes.find((candidate) => candidate.host.includes('github'));
  return { projectId: chosen.source.id, ...(remote ? { url: `https://${remote.host}/${remote.owner}/${remote.repo}/pull/${pr.number}` } : {}) };
}

const routable = (goal: Goal) => goal.status === 'active' && goal.title !== QUICK_TASKS_GOAL.title;
const mentionsPr = (text: string, pr: PrReview) =>
  new RegExp(`(?:^|[^\\w/])#${pr.number}(?!\\d)|/pull/${pr.number}(?!\\d)`).test(text) || Boolean(pr.url && text.includes(pr.url));

/** The goal whose tasks in that project, or checklist (a goal of that project), reference the PR; newest first. */
export function prOwnerGoal(goals: readonly Goal[], pr: PrReview, projectId: string, runs: readonly RunRecord[]): Goal | undefined {
  const byId = new Map(runs.map((candidate) => [candidate.id, candidate]));
  return [...goals].filter(routable).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).find((goal) =>
    goal.taskRefs.some((ref) => ref.projectId === projectId && (() => { const found = byId.get(ref.runId); return found ? tied(found, pr.number) : false; })())
    || ((!goal.projects?.length || goal.projects.includes(projectId)) && (goal.checklist?.mine ?? []).some((item) => mentionsPr(item.title, pr))));
}

/** The workspace's goal for reviews: "Keep pull requests reviewed", "PR reviews". */
export function reviewGoal(goals: readonly Goal[]): Goal | undefined {
  return goals.filter(routable).find((goal) => /\b(?:re-?)?reviews?(?:ed|ing)?\b/i.test(goal.title));
}
