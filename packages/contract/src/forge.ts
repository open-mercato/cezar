/** What the cockpit calls things on a code host, and how that host spells its links. */
const FORGES = {
  github: {
    host: 'github.com', change: 'pull', issue: 'issues',
    terms: { name: 'GitHub', cli: 'gh', change: 'pull request', changes: 'pull requests', changeShort: 'PR', changeRef: '#', issueRef: '#' },
  },
} as const;

export type ForgeKind = keyof typeof FORGES;
export type ForgeTerms = (typeof FORGES)[ForgeKind]['terms'];

/** `undefined` for a kind this build does not know, which a newer server can still send. */
export function forgeTerms(kind: ForgeKind): ForgeTerms | undefined {
  return FORGES[kind]?.terms;
}

/** Regex source for the path before a pull request's or issue's number, for patterns over free text. */
export const CHANGE_PATH = String.raw`\/${FORGES.github.change}\/`;
export const ISSUE_PATH = String.raw`\/${FORGES.github.issue}\/`;

/**
 * Regex source of a link on the public host. Groups: repository URL, path word (`isChangePathWord`), number.
 * TODO(GitLab phase 3): chat chips must accept the project's own host (GitHub Enterprise, GitLab), not github.com alone.
 */
export const FORGE_LINK = String.raw`(https:\/\/${FORGES.github.host.replace('.', String.raw`\.`)}\/[^\s/]+\/[^\s/]+)\/(${FORGES.github.change}|${FORGES.github.issue})\/(\d+)`;
export const isChangePathWord = (word: string | undefined): boolean => word === FORGES.github.change;

export const repoWebUrl = (repo: { host: string; owner: string; repo: string }): string => `https://${repo.host}/${repo.owner}/${repo.repo}`;
export const changeUrl = (repoUrl: string, number: number | string): string => `${repoUrl}/${FORGES.github.change}/${number}`;
export const issueUrl = (repoUrl: string, number: number | string): string => `${repoUrl}/${FORGES.github.issue}/${number}`;

const CHANGE_URL_NUMBER = /\/(?:pull|merge_requests)\/(\d+)(?:[/?#]|$)/;
/** The number in one pull or merge request URL, whatever follows it. Not for free text. */
export function changeUrlNumber(url: string | undefined): number | undefined {
  const number = Number(CHANGE_URL_NUMBER.exec(url ?? '')?.[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

const CHANGE_URL = new RegExp(String.raw`^(https?:\/\/[^?#]+?)${CHANGE_PATH}(\d+)\/?$`, 'i');
/** A pull request's own page, split into its repository and number. A subpage or query is not one. */
export function parseChangeUrl(url: string | undefined): { repoUrl: string; number: number } | undefined {
  const match = CHANGE_URL.exec(url ?? '');
  return match ? { repoUrl: match[1]!, number: Number(match[2]) } : undefined;
}
