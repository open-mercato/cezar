import { z } from 'zod';

export const forgeKindSchema = z.enum(['github', 'gitlab']);
export type ForgeKind = z.infer<typeof forgeKindSchema>;

/** What the cockpit calls things on a code host, and how that host spells its links. */
const FORGES = {
  github: {
    host: 'github.com', change: 'pull', issue: 'issues',
    terms: { name: 'GitHub', cli: 'gh', change: 'pull request', changes: 'pull requests', changeShort: 'PR', changeRef: '#', issueRef: '#' },
  },
  gitlab: {
    host: 'gitlab.com', change: 'merge_requests', issue: 'issues',
    terms: { name: 'GitLab', cli: 'glab', change: 'merge request', changes: 'merge requests', changeShort: 'MR', changeRef: '!', issueRef: '#' },
  },
} as const satisfies Record<ForgeKind, unknown>;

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

/** A code host's address: a server name (`gitlab` alone is one on an internal network), with a port when it has one. Never a path: GitLab under a subpath is not supported. */
const FORGE_HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;
const withoutDefaultPort = (host: string): string => host.replace(/:443$/, '');
export const forgeHostSchema = z.string().regex(FORGE_HOST).transform(withoutDefaultPort);

/** The server in whatever was pasted: a full link, an SSH address or a bare host. May still not be a valid host. */
export function forgeHostOf(input: string): string {
  const bare = input.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]*@/, '');
  return withoutDefaultPort((/^[^/:?#]*(?::\d+(?=$|[/?#]))?/.exec(bare)?.[0] ?? '').toLowerCase());
}

/** A project's own code host, kept only when it differs from what cezar detects. `none` = it has no code host. */
export const forgeSettingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('github'), host: forgeHostSchema }),
  z.object({ kind: z.literal('gitlab'), host: forgeHostSchema }),
  z.object({ kind: z.literal('none') }),
]);
export type ForgeSetting = z.infer<typeof forgeSettingSchema>;

/** `GET /code-host`: what a project's git remote says, and what the user chose instead. */
export const codeHostResponseSchema = z.object({
  /** `null` without a remote cezar can read a server from. `path` keeps every GitLab subgroup. */
  remote: z.object({ host: z.string(), path: z.string() }).nullable(),
  detected: z.object({ kind: forgeKindSchema, host: z.string(), via: z.enum(['remote', 'gh', 'glab', 'server', 'choice']) }).nullable(),
  setting: forgeSettingSchema.nullable(),
  /** Another project on this server already established that it has no supported code host. */
  detectedNone: z.literal(true).optional(),
  /** An unknown server is checked in the background, then can be identified on the project's Now page. */
  question: z.enum(['checking', 'ask']).optional(),
  /** The project's remote is eligible for a new check through the guarded POST. */
  probeNeeded: z.literal(true).optional(),
});
export type CodeHostResponse = z.infer<typeof codeHostResponseSchema>;

/** `POST /code-host/check` — a POST because it runs `glab` against the named server. */
export const codeHostCheckInputSchema = z.object({ host: forgeHostSchema, refresh: z.boolean().optional() });
export type CodeHostCheckInput = z.infer<typeof codeHostCheckInputSchema>;

/** Whether cezar can read this project on that GitLab server. `text` is one finished line. */
export const codeHostCheckSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), text: z.string() }),
  z.object({
    ok: z.literal(false),
    code: z.enum(['no-remote', 'remote', 'missing', 'outdated', 'signed-out', 'no-access', 'not-gitlab', 'unreachable']),
    text: z.string(),
    help: z.string(),
    /** What to run on the computer cezar runs on. */
    command: z.string().optional(),
  }),
]);
export type CodeHostCheck = z.infer<typeof codeHostCheckSchema>;

/** `POST /code-host/login`: a one-time code, or with `token` a personal access token `glab` then keeps. */
export const codeHostLoginInputSchema = z.object({
  host: forgeHostSchema,
  token: z.string().trim().min(8).max(512).regex(/^\S+$/).optional(),
});
export type CodeHostLoginInput = z.infer<typeof codeHostLoginInputSchema>;

/** `POST/GET/DELETE /code-host/login`: signing `glab` in to one GitLab server from the cockpit. */
export const codeHostLoginStateSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('idle') }),
  z.object({ status: z.literal('starting'), host: z.string() }),
  z.object({ status: z.literal('pending'), host: z.string(), code: z.string(), url: z.string() }),
  /** This server or `glab` has no one-time codes: create a token at `url` and paste it. */
  z.object({ status: z.literal('token'), host: z.string(), url: z.string(), error: z.string().optional() }),
  z.object({ status: z.literal('done'), host: z.string(), login: z.string().optional() }),
  z.object({ status: z.literal('failed'), host: z.string(), error: z.string() }),
]);
export type CodeHostLoginState = z.infer<typeof codeHostLoginStateSchema>;
