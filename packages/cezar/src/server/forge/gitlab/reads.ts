import { z } from 'zod';
import { hostedGitlabHostAllowed } from '../../../gitlab-hosts.ts';
import { getRepoInfo } from '../../git.ts';
import { boundPrDiff, PR_DIFF_FILE_CAP } from '../pr-diff.ts';
import { closedReads } from '../closed.ts';
import {
  ForgePrNotFoundError,
  type ForgeComment, type ForgeCommentsData, type ForgeItem, type ForgeListCursors, type ForgeListData, type ForgePrChange,
  type ForgePrDiffResult, type ForgeReads, type ForgeSearchData,
} from '../types.ts';
import { glab, glabEnv, glabFailure, gitlabProject, isItemNotFound, isNotFound } from './cli.ts';
import { mockGitlabReads } from './mock.ts';
import { HOSTED_GITLAB_HOST_REFUSAL } from './probe.ts';

/**
 * A GitLab project's issues and merge requests, read with the user's own `glab` sign-in. Every read
 * degrades to `available: false` with a reason, like the GitHub ones. Checks, chip states, review
 * threads and attachments answer "not yet".
 */

const NOT_YET = 'cezar can’t read this from GitLab yet';
const CACHE_MS = 60_000;
const CACHE_MAX = 50;
const LIST_MAX = 1000;
const PAGE_MAX = 100;
const SEARCH_MAX = 50;
const BODY_CAP = 8_000;
const COMMENTS_CAP = 200;
const NOTE_PAGES = 5;
const SLOW_CALL_MS = 30_000;

const LIST_QUERY = `
query ($path: ID!, $withIssues: Boolean!, $withMrs: Boolean!, $issuesSize: Int, $mrsSize: Int, $issuesAfter: String, $mrsAfter: String) {
  project(fullPath: $path) {
    issues(state: opened, first: $issuesSize, after: $issuesAfter, sort: CREATED_DESC) @include(if: $withIssues) {
      count
      nodes { iid title author { username } createdAt labels(first: 20) { nodes { title color } } webUrl userNotesCount assignees(first: 10) { nodes { username } pageInfo { hasNextPage } } }
      pageInfo { hasNextPage endCursor }
    }
    mergeRequests(state: opened, first: $mrsSize, after: $mrsAfter, sort: CREATED_DESC) @include(if: $withMrs) {
      count
      nodes { iid title author { username } createdAt labels(first: 20) { nodes { title color } } webUrl userNotesCount draft diffStatsSummary { additions deletions } sourceProjectId targetProjectId allowCollaboration }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const userSchema = z.object({ username: z.string() }).nullish();
const nodeSchema = z.object({
  iid: z.coerce.number().int().positive(),
  title: z.string(),
  author: userSchema,
  createdAt: z.string(),
  labels: z.object({ nodes: z.array(z.object({ title: z.string(), color: z.string() })) }).nullish(),
  webUrl: z.string(),
  userNotesCount: z.number().nullish(),
});
const issueNodeSchema = nodeSchema.extend({
  assignees: z.object({ nodes: z.array(z.object({ username: z.string() })), pageInfo: z.object({ hasNextPage: z.boolean() }) }).nullish(),
});
const mrNodeSchema = nodeSchema.extend({
  draft: z.boolean().nullish(),
  diffStatsSummary: z.object({ additions: z.number(), deletions: z.number() }).nullish(),
  sourceProjectId: z.number().nullish(),
  targetProjectId: z.number().nullish(),
  allowCollaboration: z.boolean().nullish(),
});
const connection = <T extends z.ZodType>(node: T) => z.object({
  count: z.number(),
  nodes: z.array(node),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
});
/** Issues or merge requests can be switched off for a project: that side is then `null`, and empty. */
const listSchema = z.object({
  data: z.object({
    project: z.object({
      issues: connection(issueNodeSchema).nullish(),
      mergeRequests: connection(mrNodeSchema).nullish(),
    }).nullable(),
  }),
});

const restItemSchema = z.object({
  iid: z.number().int().positive(),
  title: z.string(),
  author: userSchema,
  created_at: z.string(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string(), color: z.string() })])).default([]),
  web_url: z.string(),
  user_notes_count: z.number().nullish(),
  description: z.string().nullish(),
  draft: z.boolean().nullish(),
  assignees: z.array(z.object({ username: z.string() })).nullish(),
  source_project_id: z.number().nullish(),
  target_project_id: z.number().nullish(),
  allow_collaboration: z.boolean().nullish(),
  sha: z.string().nullish(),
});
const noteSchema = z.object({
  id: z.number(),
  body: z.string(),
  author: z.object({ username: z.string(), avatar_url: z.string().nullish() }).nullish(),
  created_at: z.string(),
  system: z.boolean().default(false),
  position: z.object({ new_path: z.string().nullish(), old_path: z.string().nullish(), new_line: z.number().nullish(), old_line: z.number().nullish() }).nullish(),
});
const diffSchema = z.object({
  old_path: z.string(),
  new_path: z.string(),
  diff: z.string().nullish(),
  new_file: z.boolean().default(false),
  renamed_file: z.boolean().default(false),
  deleted_file: z.boolean().default(false),
  collapsed: z.boolean().nullish(),
  too_large: z.boolean().nullish(),
});

/** A read that ends in one sentence for the user. */
class GitlabUnavailable extends Error {}
/** The project is there, this issue or merge request is not. */
class GitlabItemNotFound extends Error {}

interface Project {
  host: string;
  path: string;
  /** `glab api`, for a REST path under this project or `graphql` with its fields. */
  api(path: string, opts?: { fields?: string[]; timeout?: number }): Promise<unknown>;
}

async function openProject(root: string, host: string, hosted: boolean): Promise<Project> {
  const repo = await gitlabProject(root, (await getRepoInfo(root, { allowUnborn: true }))?.remote, host);
  if ('ok' in repo) throw new GitlabUnavailable(repo.text);
  if (hosted && !hostedGitlabHostAllowed(host, repo.host)) throw new GitlabUnavailable(HOSTED_GITLAB_HOST_REFUSAL);
  const { env, tokenVar } = glabEnv(host);
  return {
    host,
    path: repo.path,
    async api(path, { fields = [], timeout } = {}) {
      const target = path === 'graphql' ? path : `projects/${encodeURIComponent(repo.path)}/${path}`;
      try {
        return JSON.parse(await glab(root, ['api', target, '--hostname', host, ...fields], env, timeout));
      } catch (error) {
        if (error instanceof SyntaxError) throw new GitlabUnavailable(`${host} doesn’t answer like GitLab`);
        if (isItemNotFound(error)) throw new GitlabItemNotFound();
        if (isNotFound(error)) throw new GitlabUnavailable(`No access to ${repo.path}`);
        throw new GitlabUnavailable(glabFailure(error, host, tokenVar).text);
      }
    },
  };
}

function reasonOf(error: unknown): string {
  if (error instanceof GitlabUnavailable) return error.message;
  return error instanceof z.ZodError ? 'GitLab answered with something cezar can’t read' : 'GitLab could not be read';
}

const hexColor = (color: string) => (/^#?[0-9a-f]{6}$/i.test(color) ? color.replace('#', '').toLowerCase() : undefined);

function labelNames(labels: Array<{ name: string; color: string }>, colors: Record<string, string>): string[] {
  for (const { name, color } of labels) {
    const hex = hexColor(color);
    if (hex && !colors[name]) colors[name] = hex;
  }
  return labels.map(({ name }) => name);
}

/** A fork's branch takes a push only when its author allows it. */
const pushable = (source?: number | null, target?: number | null, allowed?: boolean | null) =>
  (source == null || target == null ? {} : { pushable: source === target || allowed === true });

function itemOfNode(kind: 'issue' | 'pr', node: z.infer<typeof issueNodeSchema> & z.infer<typeof mrNodeSchema>, colors: Record<string, string>): ForgeItem {
  const names = labelNames((node.labels?.nodes ?? []).map(({ title, color }) => ({ name: title, color })), colors);
  const base = {
    kind, number: node.iid, title: node.title, author: node.author?.username ?? '?', createdAt: node.createdAt,
    url: node.webUrl, comments: node.userNotesCount ?? 0,
  };
  if (kind === 'issue') {
    return {
      ...base,
      labels: names,
      ...(node.assignees ? { assignees: node.assignees.nodes.map(({ username }) => username) } : {}),
      ...(node.assignees?.pageInfo.hasNextPage ? { assigneesTruncated: true } : {}),
    };
  }
  return {
    ...base,
    labels: [...names, ...(node.draft ? ['draft'] : [])],
    isDraft: node.draft ?? false,
    ...(node.diffStatsSummary ? { additions: node.diffStatsSummary.additions, deletions: node.diffStatsSummary.deletions } : {}),
    ...pushable(node.sourceProjectId, node.targetProjectId, node.allowCollaboration),
    checks: null,
  };
}

function itemOfRest(kind: 'issue' | 'pr', row: z.infer<typeof restItemSchema>, colors: Record<string, string>): ForgeItem {
  const names = labelNames(row.labels.map((label) => (typeof label === 'string' ? { name: label, color: '' } : label)), colors);
  const base = {
    kind, number: row.iid, title: row.title, author: row.author?.username ?? '?', createdAt: row.created_at,
    body: (row.description ?? '').slice(0, BODY_CAP), url: row.web_url, comments: row.user_notes_count ?? 0,
  };
  if (kind === 'issue') return { ...base, labels: names, ...(row.assignees ? { assignees: row.assignees.map(({ username }) => username) } : {}) };
  return {
    ...base,
    labels: [...names, ...(row.draft ? ['draft'] : [])],
    isDraft: row.draft ?? false,
    ...pushable(row.source_project_id, row.target_project_id, row.allow_collaboration),
    checks: null,
  };
}

interface Side { cursor?: string; done: boolean; total?: number; items: ForgeItem[] }

async function readList(project: Project, limit: number, cursors: ForgeListCursors): Promise<ForgeListData> {
  const colors: Record<string, string> = {};
  const issues: Side = { done: cursors.issuesDone === true, items: [], ...(cursors.issuesCursor ? { cursor: cursors.issuesCursor } : {}) };
  const prs: Side = { done: cursors.prsDone === true, items: [], ...(cursors.prsCursor ? { cursor: cursors.prsCursor } : {}) };
  const more = (side: Side) => !side.done && side.items.length < limit;
  const variables = (name: 'issues' | 'mrs', side: Side) => (more(side)
    ? ['-F', `${name}Size=${Math.min(PAGE_MAX, limit - side.items.length)}`, ...(side.cursor ? ['-f', `${name}After=${side.cursor}`] : [])]
    : []);
  const take = <T extends z.infer<typeof nodeSchema>>(side: Side, page: { count: number; nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor?: string | null } } | null | undefined, item: (node: T) => ForgeItem) => {
    side.total = page?.count ?? 0;
    side.items.push(...(page?.nodes ?? []).map(item));
    if (page?.pageInfo.endCursor) side.cursor = page.pageInfo.endCursor;
    side.done = !page?.pageInfo.hasNextPage || page.nodes.length === 0;
  };
  while (more(issues) || more(prs)) {
    const [withIssues, withMrs] = [more(issues), more(prs)];
    const answer = listSchema.parse(await project.api('graphql', {
      fields: ['-f', `query=${LIST_QUERY}`, '-f', `path=${project.path}`, '-F', `withIssues=${withIssues}`, '-F', `withMrs=${withMrs}`,
        ...variables('issues', issues), ...variables('mrs', prs)],
      timeout: limit > PAGE_MAX ? SLOW_CALL_MS : undefined,
    }));
    const found = answer.data.project;
    if (!found) throw new GitlabUnavailable(`No access to ${project.path}`);
    if (withIssues) take(issues, found.issues, (node) => itemOfNode('issue', node, colors));
    if (withMrs) take(prs, found.mergeRequests, (node) => itemOfNode('pr', node, colors));
  }
  return {
    available: true,
    repo: project.path,
    syncedAt: new Date().toISOString(),
    issues: issues.items,
    prs: prs.items,
    labelColors: colors,
    ...(issues.total !== undefined ? { issuesTotal: issues.total } : {}),
    ...(prs.total !== undefined ? { prsTotal: prs.total } : {}),
    issuesNextCursor: issues.done ? null : (issues.cursor ?? null),
    prsNextCursor: prs.done ? null : (prs.cursor ?? null),
  };
}

async function readSearch(project: Project, kind: 'issue' | 'pr', query: string, limit: number): Promise<ForgeSearchData> {
  const labelColors: Record<string, string> = {};
  const list = async (filter: Record<string, string>) => {
    const params = new URLSearchParams({ state: 'all', with_labels_details: 'true', per_page: String(limit), ...filter });
    const rows = z.array(restItemSchema).parse(await project.api(`${kind === 'pr' ? 'merge_requests' : 'issues'}?${params}`));
    return rows.map((row) => itemOfRest(kind, row, labelColors));
  };
  const number = /^[#!]?(\d+)$/.exec(query)?.[1];
  if (number) {
    const items = await list({ 'iids[]': String(Number(number)) });
    if (items.length > 0) return { available: true, items, labelColors };
  }
  const items = await list({ search: query, in: 'title,description' });
  return { available: true, items, truncated: items.length >= limit, labelColors };
}

/** Uploads are written relative to the project and need its sign-in, so an image becomes a link. */
function withUploadLinks(body: string, project: Project): string {
  return body.replace(/!?(\[[^\]]*\])\(\/uploads\/([^)\s]+)\)(?:\{[^}\n]*\})?/g, (_all, label: string, file: string) =>
    `${label === '[]' ? '[Attachment]' : label}(https://${project.host}/${project.path}/uploads/${file})`);
}

function commentOf(note: z.infer<typeof noteSchema>, itemUrl: string, project: Project): ForgeComment {
  const at = note.position;
  const line = at?.new_line ?? at?.old_line;
  const where = at ? `On \`${at.new_path ?? at.old_path ?? '?'}\`${line ? ` line ${line}` : ''}:\n\n` : '';
  const avatar = note.author?.avatar_url;
  return {
    id: note.id,
    author: note.author?.username ?? '?',
    ...(avatar?.startsWith('https://') ? { avatarUrl: avatar } : {}),
    createdAt: note.created_at,
    body: (where + withUploadLinks(note.body, project)).slice(0, BODY_CAP),
    kind: 'comment',
    url: `${itemUrl}#note_${note.id}`,
  };
}

async function readComments(project: Project, kind: 'issue' | 'pr', number: number): Promise<ForgeCommentsData> {
  const base = `${kind === 'pr' ? 'merge_requests' : 'issues'}/${number}`;
  const readNotes = async () => {
    const notes: z.infer<typeof noteSchema>[] = [];
    for (let page = 1; page <= NOTE_PAGES; page++) {
      const rows = z.array(noteSchema).parse(await project.api(`${base}/notes?sort=asc&order_by=created_at&per_page=${PAGE_MAX}&page=${page}`));
      notes.push(...rows.filter((row) => !row.system));
      if (rows.length < PAGE_MAX) return { notes, truncated: notes.length > COMMENTS_CAP };
      if (notes.length >= COMMENTS_CAP) break;
    }
    return { notes, truncated: true };
  };
  const [item, { notes, truncated }] = await Promise.all([project.api(base).then((row) => restItemSchema.parse(row)), readNotes()]);
  return {
    available: true,
    comments: notes.slice(0, COMMENTS_CAP).map((note) => commentOf(note, item.web_url, project)),
    ...(truncated ? { truncated } : {}),
    detail: { body: withUploadLinks(item.description ?? '', project) },
  };
}

function changeOf(row: z.infer<typeof diffSchema>): ForgePrChange {
  const text = row.diff ?? '';
  const start = /^@@ /m.exec(text)?.index;
  const patch = start === undefined ? undefined : text.slice(start);
  const lines = patch?.split('\n') ?? [];
  const cut = row.too_large === true || row.collapsed === true;
  return {
    path: row.new_path,
    ...(row.renamed_file ? { previousPath: row.old_path } : {}),
    status: row.new_file ? 'added' : row.deleted_file ? 'removed' : row.renamed_file ? 'renamed' : 'modified',
    additions: lines.filter((line) => line.startsWith('+')).length,
    deletions: lines.filter((line) => line.startsWith('-')).length,
    ...(patch !== undefined ? { patch }
      : cut ? { patchUnavailableReason: 'too-large', truncated: true }
      : { patchUnavailableReason: /^Binary files /m.test(text) ? 'binary' : 'not-provided' }),
  };
}

async function readDiff(project: Project, number: number, cached: (head: string) => ForgePrDiffResult | undefined): Promise<ForgePrDiffResult> {
  let head: string | null | undefined;
  try {
    head = restItemSchema.parse(await project.api(`merge_requests/${number}`)).sha;
  } catch (error) {
    if (error instanceof GitlabItemNotFound) throw new ForgePrNotFoundError(`Merge request !${number} was not found`);
    throw error;
  }
  if (!head) return { available: false, reason: 'This merge request has no commits yet' };
  const hit = cached(head);
  if (hit) return hit;
  const rows: z.infer<typeof diffSchema>[] = [];
  try {
    for (let page = 1; page <= PR_DIFF_FILE_CAP / PAGE_MAX; page++) {
      const next = z.array(diffSchema).parse(await project.api(`merge_requests/${number}/diffs?per_page=${PAGE_MAX}&page=${page}`, { timeout: SLOW_CALL_MS }));
      rows.push(...next);
      if (next.length < PAGE_MAX) break;
    }
  } catch (error) {
    if (error instanceof GitlabItemNotFound) return { available: false, reason: `Changes need GitLab 15.7 or newer on ${project.host}` };
    throw error;
  }
  return boundPrDiff(number, head, rows.map(changeOf));
}

class Cache<T> {
  private readonly entries = new Map<string, { at: number; value: T; size: number }>();
  /** `size`: a longer list answers a shorter ask. */
  get(key: string, size = 0): T | undefined {
    const hit = this.entries.get(key);
    return hit && Date.now() - hit.at < CACHE_MS && hit.size >= size ? hit.value : undefined;
  }
  set(key: string, value: T, size = 0): void {
    this.entries.delete(key);
    this.entries.set(key, { at: Date.now(), value, size });
    while (this.entries.size > CACHE_MAX) this.entries.delete(this.entries.keys().next().value!);
  }
  clear(): void {
    this.entries.clear();
  }
}
const lists = new Cache<ForgeListData>();
const threads = new Cache<ForgeCommentsData>();
const diffs = new Cache<ForgePrDiffResult>();

/** Called when the sign-in changed: every cached answer was read as someone else. */
export function clearGitlabReads(): void {
  lists.clear();
  threads.clear();
  diffs.clear();
}

export function createGitlabReads(root: string, host: string, hosted = process.env.CEZ_REMOTE === '1'): ForgeReads {
  if (process.env.CEZ_DRY_RUN === '1') return mockGitlabReads(host);
  const keyOf = (project: Project, ...rest: Array<string | number | boolean>) => [root, host, project.path, ...rest].join('\0');
  return {
    ...closedReads('gitlab', NOT_YET),
    async listItems({ refresh = false, limit = 30, cursors = {} } = {}) {
      const capped = Math.min(Math.max(limit, 1), LIST_MAX);
      try {
        const project = await openProject(root, host, hosted);
        const key = keyOf(project, cursors.issuesCursor ?? '', cursors.prsCursor ?? '', cursors.issuesDone === true, cursors.prsDone === true);
        const hit = refresh ? undefined : lists.get(key, capped);
        if (hit) return hit;
        const data = await readList(project, capped, cursors);
        lists.set(key, data, capped);
        return data;
      } catch (error) {
        return { available: false, reason: reasonOf(error), issues: [], prs: [] };
      }
    },
    async searchItems(kind, query, { limit = SEARCH_MAX } = {}) {
      const text = query.trim();
      if (text === '') return { available: true, items: [] };
      try {
        return await readSearch(await openProject(root, host, hosted), kind, text, Math.min(Math.max(limit, 1), SEARCH_MAX));
      } catch (error) {
        return { available: false, reason: reasonOf(error), items: [] };
      }
    },
    async comments(kind, number, { refresh = false } = {}) {
      try {
        const project = await openProject(root, host, hosted);
        const key = keyOf(project, kind, number);
        const hit = refresh ? undefined : threads.get(key);
        if (hit) return hit;
        const data = await readComments(project, kind, number);
        threads.set(key, data);
        return data;
      } catch (error) {
        const reason = error instanceof GitlabItemNotFound ? `${kind === 'pr' ? 'Merge request !' : 'Issue #'}${number} was not found` : reasonOf(error);
        return { available: false, reason, comments: [] };
      }
    },
    async prDiff(number, { refresh = false } = {}) {
      try {
        const project = await openProject(root, host, hosted);
        const data = await readDiff(project, number, (head) => (refresh ? undefined : diffs.get(keyOf(project, number, head))));
        if (data.available) diffs.set(keyOf(project, number, data.headSha), data);
        return data;
      } catch (error) {
        if (error instanceof ForgePrNotFoundError) throw error;
        return { available: false, reason: reasonOf(error) };
      }
    },
  };
}
