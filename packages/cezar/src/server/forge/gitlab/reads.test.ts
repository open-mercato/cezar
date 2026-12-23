import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgeHosts } from '../../../workspace/forge-hosts.ts';
import { ForgePrNotFoundError } from '../types.ts';
import { clearGitlabReads, createGitlabReads } from './reads.ts';

/** A fake `glab` on PATH: it logs its arguments and plays the first answer whose key they contain. */
const FAKE = `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GLAB_LOG, JSON.stringify({ args, token: process.env.GITLAB_TOKEN || null }) + '\\n');
const line = args.join(' ');
const hit = JSON.parse(fs.readFileSync(process.env.FAKE_GLAB_ANSWERS, 'utf8')).find(([key]) => line.includes(key));
if (!hit) { process.stderr.write('glab: 404 Not Found (HTTP 404)'); process.exit(1); }
if (hit[1].fail) { process.stderr.write(hit[1].fail); process.exit(1); }
process.stdout.write(typeof hit[1] === 'string' ? hit[1] : JSON.stringify(hit[1]));
`;
const VARS = ['PATH', 'CEZ_DRY_RUN', 'GITLAB_TOKEN', 'GITLAB_ACCESS_TOKEN', 'OAUTH_TOKEN', 'GITLAB_HOST', 'GITLAB_URI', 'GITLAB_URL', 'GL_HOST', 'FAKE_GLAB_LOG', 'FAKE_GLAB_ANSWERS'] as const;
const HOST = 'git.example.com';
const WEB = `https://${HOST}/acme/platform/widget`;

const node = (iid: number, over: object = {}) => ({
  iid: String(iid), title: `Item ${iid}`, author: { username: 'ada' }, createdAt: '2026-01-02T03:04:05Z',
  labels: { nodes: [{ title: 'bug', color: '#D73A4A' }] }, webUrl: `${WEB}/-/issues/${iid}`, userNotesCount: 2, ...over,
});
const page = (nodes: object[], endCursor: string | null = null, count = nodes.length) => ({ count, nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } });
const mrNode = (iid: number, over: object = {}) => node(iid, {
  webUrl: `${WEB}/-/merge_requests/${iid}`, draft: false, diffStatsSummary: { additions: 4, deletions: 1 },
  sourceProjectId: 7, targetProjectId: 7, allowCollaboration: false, ...over,
});
const rest = (iid: number, over: object = {}) => ({
  iid, title: `Item ${iid}`, author: { username: 'ada' }, created_at: '2026-01-02T03:04:05Z', labels: ['bug'],
  web_url: `${WEB}/-/merge_requests/${iid}`, user_notes_count: 1, description: 'Body', ...over,
});

describe.skipIf(process.platform === 'win32')('createGitlabReads', () => {
  const saved = Object.fromEntries(VARS.map((name) => [name, process.env[name]]));
  let dir: string;
  let root: string;

  const answers = (...list: Array<[string, unknown]>) => writeFileSync(join(dir, 'answers.json'), JSON.stringify(list));
  const calls = () => readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { args: string[]; token: string | null });

  beforeEach(() => {
    for (const name of VARS) if (name !== 'PATH') delete process.env[name];
    dir = mkdtempSync(join(tmpdir(), 'cez-glab-reads-'));
    root = mkdtempSync(join(dir, 'repo-'));
    const bin = mkdtempSync(join(dir, 'bin-'));
    writeFileSync(join(bin, 'glab'), FAKE);
    chmodSync(join(bin, 'glab'), 0o755);
    writeFileSync(join(dir, 'calls.log'), '');
    process.env.PATH = `${bin}${delimiter}${saved.PATH}`;
    process.env.FAKE_GLAB_LOG = join(dir, 'calls.log');
    process.env.FAKE_GLAB_ANSWERS = join(dir, 'answers.json');
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['remote', 'add', 'origin', `git@${HOST}:acme/platform/widget.git`], { cwd: root });
    clearGitlabReads();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    for (const name of VARS) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const reads = () => createGitlabReads(root, HOST);

  it('lists both kinds by the whole project path, with totals, colors and cursors', async () => {
    answers(['graphql', { data: { project: {
      issues: page([node(5, { assignees: { nodes: [{ username: 'sam' }], pageInfo: { hasNextPage: true } } })], 'I1', 9),
      mergeRequests: page([mrNode(12), mrNode(11, { draft: true, sourceProjectId: 8 })]),
    } } }]);
    const data = await reads().listItems({ limit: 1 });
    expect(data).toMatchObject({ available: true, repo: 'acme/platform/widget', issuesTotal: 9, prsTotal: 2, issuesNextCursor: 'I1', prsNextCursor: null, labelColors: { bug: 'd73a4a' } });
    expect(data.issues[0]).toMatchObject({ kind: 'issue', number: 5, author: 'ada', labels: ['bug'], assignees: ['sam'], assigneesTruncated: true, comments: 2 });
    expect(data.prs[0]).toMatchObject({ kind: 'pr', number: 12, isDraft: false, additions: 4, deletions: 1, pushable: true, checks: null });
    expect(data.prs[1]).toMatchObject({ number: 11, isDraft: true, labels: ['bug', 'draft'], pushable: false });
    const [call] = calls();
    expect(call!.args).toEqual(expect.arrayContaining(['graphql', '--hostname', HOST, 'path=acme/platform/widget', 'issuesSize=1', 'mrsSize=1']));
  });

  it('asks only for the side that has more, from its cursor', async () => {
    answers(['graphql', { data: { project: { mergeRequests: page([mrNode(3)]) } } }]);
    const data = await reads().listItems({ limit: 5, cursors: { issuesDone: true, prsCursor: 'M1' } });
    expect(data.issues).toEqual([]);
    expect(data).not.toHaveProperty('issuesTotal');
    expect(calls()[0]!.args).toEqual(expect.arrayContaining(['withIssues=false', 'withMrs=true', 'mrsAfter=M1']));
  });

  it('reads a project with issues switched off as having none', async () => {
    answers(['graphql', { data: { project: { issues: null, mergeRequests: page([mrNode(3)]) } } }]);
    expect(await reads().listItems()).toMatchObject({ available: true, issues: [], issuesTotal: 0, prsTotal: 1 });
  });

  it('answers a repeated list from its cache until a refresh or a new sign-in', async () => {
    answers(['graphql', { data: { project: { issues: page([node(1)]), mergeRequests: page([]) } } }]);
    await reads().listItems({ limit: 30 });
    await reads().listItems({ limit: 20 });
    expect(calls()).toHaveLength(1);
    await reads().listItems({ limit: 30, refresh: true });
    expect(calls()).toHaveLength(2);
    clearGitlabReads();
    await reads().listItems({ limit: 30 });
    expect(calls()).toHaveLength(3);
  });

  it.each([
    ['no such project', { data: { project: null } }, 'No access to acme/platform/widget'],
    ['signed out', { fail: 'glab: 401 Unauthorized (HTTP 401)' }, `Not signed in to ${HOST}`],
    ['offline', { fail: 'dial tcp: no such host' }, `cezar can’t reach ${HOST}`],
    ['a proxy page', '<html></html>', `${HOST} doesn’t answer like GitLab`],
    ['an unknown shape', { data: { project: { issues: 3 } } }, 'GitLab answered with something cezar can’t read'],
  ])('says why the list is unavailable: %s', async (_name, answer, reason) => {
    answers(['graphql', answer]);
    expect(await reads().listItems()).toEqual({ available: false, reason, issues: [], prs: [] });
  });

  it('looks a number up directly, and falls back to a text search', async () => {
    answers(['iids%5B%5D=12', [rest(12, { state: 'merged' })]], ['iids%5B%5D=99', []], ['search=99', [rest(7, { title: 'Error 99' })]]);
    expect((await reads().searchItems('pr', '!12')).items.map(({ number }) => number)).toEqual([12]);
    expect(calls()).toHaveLength(1);
    expect((await reads().searchItems('pr', '99')).items.map(({ number }) => number)).toEqual([7]);
    expect(calls().at(-1)!.args[1]).toContain('state=all');
  });

  it('reads the discussion without GitLab’s own notes, and turns uploads into links', async () => {
    const note = (id: number, over: object = {}) => ({ id, body: `Note ${id}`, author: { username: 'sam', avatar_url: 'http://x/a.png' }, created_at: '2026-01-02T03:04:05Z', system: false, ...over });
    answers(
      ['merge_requests/12/notes', [note(1), note(2, { system: true }), note(3, { body: 'See ![shot](/uploads/ab/s.png){width=10}', position: { new_path: 'src/a.ts', new_line: 4 } })]],
      ['merge_requests/12', rest(12)],
    );
    const data = await reads().comments('pr', 12);
    expect(data.comments.map(({ id }) => id)).toEqual([1, 3]);
    expect(data.comments[0]).not.toHaveProperty('avatarUrl');
    expect(data.comments[0]!.url).toBe(`${WEB}/-/merge_requests/12#note_1`);
    expect(data.comments[1]!.body).toBe(`On \`src/a.ts\` line 4:\n\nSee [shot](${WEB}/uploads/ab/s.png)`);
    expect(data.detail?.body).toBe('Body');
  });

  it('says a discussion’s item does not exist', async () => {
    answers();
    expect(await reads().comments('issue', 404)).toMatchObject({ available: false, reason: 'Issue #404 was not found' });
  });

  it('reads a merge request’s changes, once per head', async () => {
    answers(
      ['merge_requests/12/diffs', [
        { old_path: 'a.ts', new_path: 'b.ts', renamed_file: true, diff: '--- a/a.ts\n+++ b/b.ts\n@@ -1 +1,2 @@\n-one\n+two\n+three\n' },
        { old_path: 'big.ts', new_path: 'big.ts', diff: '', too_large: true },
        { old_path: 'logo.png', new_path: 'logo.png', new_file: true, diff: 'Binary files /dev/null and b/logo.png differ\n' },
      ]],
      ['merge_requests/12', rest(12, { sha: 'abc123' })],
    );
    const data = await reads().prDiff(12);
    expect(data).toMatchObject({ available: true, headSha: 'abc123', additions: 2, deletions: 1 });
    expect(data.available && data.files).toMatchObject([
      { path: 'b.ts', previousPath: 'a.ts', status: 'renamed', additions: 2, deletions: 1 },
      { path: 'big.ts', patchUnavailableReason: 'too-large' },
      { path: 'logo.png', status: 'added', patchUnavailableReason: 'binary' },
    ]);
    await reads().prDiff(12);
    expect(calls().filter(({ args }) => args[1]!.includes('/diffs'))).toHaveLength(1);
  });

  it('tells a missing merge request from a server without the changes API', async () => {
    answers(['merge_requests/12/diffs', { fail: 'glab: 404 Not Found (HTTP 404)' }], ['merge_requests/12', rest(12, { sha: 'abc123' })]);
    await expect(reads().prDiff(13)).rejects.toThrow(ForgePrNotFoundError);
    expect(await reads().prDiff(12)).toEqual({ available: false, reason: `Changes need GitLab 15.7 or newer on ${HOST}` });
  });

  it('starts no glab for a remote on github.com, and none in a dry run', async () => {
    answers();
    execFileSync('git', ['remote', 'set-url', 'origin', 'git@github.com:acme/widget.git'], { cwd: root });
    expect(await reads().listItems()).toMatchObject({ available: false, reason: 'This project’s git remote is still on github.com' });
    process.env.CEZ_DRY_RUN = '1';
    expect((await reads().listItems()).available).toBe(true);
    expect(calls()).toEqual([]);
  });

  it.each([['glab', 'synthetic-token'], ['server', null]] as const)('gives the environment’s token to a server detected via %s: %s', async (via, token) => {
    vi.spyOn(forgeHosts, 'detect').mockReturnValue({ kind: 'gitlab', host: HOST, via });
    process.env.GITLAB_TOKEN = 'synthetic-token';
    answers(['graphql', { data: { project: { issues: page([]), mergeRequests: page([]) } } }]);
    await reads().listItems();
    expect(calls()[0]!.token).toBe(token);
  });
});
