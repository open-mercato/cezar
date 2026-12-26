import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ForgeSetting, RunRecord } from '@open-mercato/cezar-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Real git, fake `gh`: every `gh` start is recorded with what it was pointed at, then answered with `gh.answer`. */
const gh = vi.hoisted(() => ({
  calls: [] as { args: string[]; host?: string; repo?: string }[],
  answer: '' as string | ((args: string[]) => string),
}));
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  type Done = (error: Error | null, stdout: string, stderr: string) => void;
  const execFile = (file: string, args: string[], opts: { env?: NodeJS.ProcessEnv }, done: Done) => {
    if (file !== 'gh') return real.execFile(file, args, opts as never, done as never);
    gh.calls.push({ args, host: opts.env?.GH_HOST, repo: opts.env?.GH_REPO });
    return done(null, typeof gh.answer === 'string' ? gh.answer : gh.answer(args), '');
  };
  Object.assign(execFile, {
    [promisify.custom]: (file: string, args: string[], opts: never) =>
      new Promise((resolve, reject) => execFile(file, args, opts, (error, stdout, stderr) => (error ? reject(error) : resolve({ stdout, stderr })))),
  });
  return { ...real, execFile };
});

import { resetGithubHostsCache } from '../../github-hosts.ts';
import type { ApprovedReview } from '../../managers/review-publish-receipts.ts';
import { workspaceConfigPath } from '../../paths.ts';
import { RunStore } from '../../runs/store.ts';
import { isKnownGithubHost } from '../../workspace/forge-setting.ts';
import { checkoutPr, parsePrUrl, type Exec } from '../../workflows/pr-checkout.ts';
import type { RunManager } from '../../workflows/run.ts';
import { apiRequest } from '../loopback-request.testkit.ts';
import { createApp } from '../server.ts';
import { ghTarget, prRepoArgs } from './github.ts';
import { reviewThreadTarget } from './github-review-threads.ts';
import { forgeReads, forgeReviews, forgeStatuses, forgeTasks, forgetForgeProject, resolveForge } from './index.ts';
import { createReviewPublishTask, resolveReviewPublishTarget, reviewRemoteTargets } from './review-publish-task.ts';

const VARS = ['CEZ_HOME', 'CEZ_DRY_RUN', 'CEZ_REMOTE', 'GH_HOST', 'GH_REPO', 'GH_CONFIG_DIR',
  'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'] as const;
const PR = { host: 'github.example.com', owner: 'acme', repo: 'widget', number: 7 };

describe('what gh is asked under the Code host setting', () => {
  const saved = Object.fromEntries(VARS.map((name) => [name, process.env[name]]));
  let dir: string;
  let root: string;

  const save = (forge?: ForgeSetting) => {
    writeFileSync(workspaceConfigPath(), JSON.stringify({ projects: [{ id: 'widget', root, ...(forge ? { forge } : {}) }] }));
    forgetForgeProject(root);
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'cez-code-host-')));
    root = mkdtempSync(join(dir, 'repo-'));
    for (const name of VARS) delete process.env[name];
    process.env.CEZ_HOME = mkdtempSync(join(dir, 'home-'));
    process.env.GH_CONFIG_DIR = mkdtempSync(join(dir, 'gh-'));
    resetGithubHostsCache();
    git('init', '-q');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
    gh.calls.length = 0;
    gh.answer = 'acme/widget';
  });
  afterEach(() => {
    for (const name of VARS) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    resetGithubHostsCache();
    rmSync(dir, { recursive: true, force: true });
  });

  /** One call through every method of the four resolvers that could start `gh`. */
  const useEverything = async () => {
    const run = { id: 'r1', prNumber: 7 } as RunRecord;
    const [reads, tasks, statuses, reviews] = [forgeReads(root), forgeTasks(root), forgeStatuses(root), forgeReviews(root)];
    await reads.listItems();
    await reads.searchItems('pr', 'fix');
    await reads.comments('pr', 7);
    await reads.prChecks([7]);
    await reads.refStatuses({ prs: [7] });
    await reads.prDiff(7);
    await tasks.createPR({ branch: 'cez/x', title: 't', body: 'b' } as never);
    await tasks.updatePR(7, { ready: true });
    await tasks.comment('pr', 7, 'hello');
    await tasks.resolvePrTarget({ branch: 'cez/x' } as never);
    await tasks.findBranchPr({ branch: 'cez/x' } as never);
    await tasks.branchHasOpenPr('cez/x');
    await tasks.repoHandle();
    await tasks.prEndState(7);
    await tasks.prHeadChecks(7, 'a'.repeat(40));
    await tasks.prWatchView(7);
    await tasks.prWatchFingerprint(7);
    await tasks.prRoutingInfo(7);
    await tasks.prHeadSha(7);
    await statuses.projectRepo();
    await statuses.refreshExact([7], PR);
    await statuses.branchPrs(['cez/x']);
    await reviews.comments(7);
    await reviews.threads(run);
  };

  it.each<ForgeSetting>([{ kind: 'gitlab', host: 'git.example.com' }, { kind: 'none' }])(
    'starts no gh from any resolver for %o, even on a github.com remote', async (setting) => {
      git('remote', 'add', 'origin', 'git@github.com:acme/widget.git');
      save(setting);
      expect(forgeReads(root).kind).toBe(setting.kind === 'gitlab' ? 'gitlab' : 'github');
      await useEverything();
      expect(await forgeReads(root).listItems()).toMatchObject({ available: false, issues: [], prs: [] });
      expect(await forgeTasks(root).comment('pr', 7, 'hello')).toMatchObject({ ok: false });
      expect(await forgeStatuses(root).projectRepo()).toBeUndefined();
      expect(await forgeReviews(root).threads({ id: 'r1' } as RunRecord)).toMatchObject({ available: false });
      expect(await reviewRemoteTargets(root, 7)).toEqual([]);
      expect(await resolveReviewPublishTarget({ root, run: { id: 'r1' } as RunRecord } as never, 7, 'https://github.com/acme/widget/pull/7')).toHaveProperty('error');
      expect(gh.calls).toEqual([]);

      // The same calls do reach gh once the setting is gone.
      save();
      await forgeTasks(root).repoHandle();
      expect(gh.calls).toEqual([{ args: ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], host: undefined, repo: undefined }]);
    });

  it.each([
    ['enterprise.example.test', 'GH_ENTERPRISE_TOKEN'],
    ['enterprise.example.test', 'GITHUB_ENTERPRISE_TOKEN'],
    ['fixture.ghe.com', 'GH_TOKEN'],
    ['fixture.ghe.com', 'GITHUB_TOKEN'],
  ])('keeps hosted GitHub flows on detected %s with %s and no override or GH_HOST', async (host, token) => {
    process.env.CEZ_REMOTE = '1';
    process.env[token] = 'synthetic-token';
    const remote = `https://${host}/acme/widget.git`;
    git('remote', 'add', 'origin', remote);
    if (!host.endsWith('.ghe.com')) writeFileSync(join(process.env.GH_CONFIG_DIR!, 'hosts.yml'), `${host}:\n  user: fixture\n`);

    const empty = { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
    gh.answer = (args) => args[0] === 'api'
      ? JSON.stringify({ data: { repository: { issues: empty, pullRequests: empty } } })
      : 'acme/widget';
    const dataDir = join(root, '.ai/cezar');
    const store = RunStore.open(dataDir);
    try {
      const app = createApp({ repoRoot: root, store, manager: { isActive: () => false } as unknown as RunManager, version: '0.0.0-test' });
      expect(await (await apiRequest(app, '/api/v1/github')).json()).toMatchObject({ available: true, prs: [] });
      expect(gh.calls.map((call) => call.host)).toEqual([host, host]);

      const prUrl = `https://${host}/acme/widget/pull/7`;
      const head = 'a'.repeat(40);
      const pr = parsePrUrl(prUrl);
      expect(pr).toMatchObject({ host, number: 7 });
      const runCheckout = vi.fn<Exec>(async (bin, args) => {
        let stdout = '';
        if (bin === 'gh') stdout = args[1] === 'view' ? JSON.stringify({ url: prUrl, headRefOid: head }) : 'Fixture diff';
        else if (args[0] === 'config' && args[1] === '--get-regexp') stdout = `remote.origin.url ${remote}`;
        else if (args[0] === 'rev-parse' && args[1] === '--verify') stdout = head;
        return { ok: true, stdout, stderr: '' };
      });
      expect(await checkoutPr({ cwd: root, dir: join(dir, 'checkout'), pr: pr!, refPrefix: 'refs/cezar/pr-checkouts/fixture', exec: runCheckout }))
        .toMatchObject({ checkedOut: true, head });
      expect(runCheckout).toHaveBeenCalledWith('gh', expect.arrayContaining(['--repo', `${host}/acme/widget`]), expect.any(Object));

      const run = { id: 'fixture-review', prNumber: 7, referencedPullRequestUrl: prUrl } as RunRecord;
      expect(await reviewThreadTarget(root, run)).toMatchObject({ available: true, target: { host, url: prUrl } });
      const reviewUrl = `${prUrl}#pullrequestreview-88`;
      const submittedAt = '2026-01-02T10:00:00.000Z';
      const endpoint = 'repos/acme/widget/pulls/7';
      const request = vi.fn(async (_host: string, method: 'GET' | 'POST', path: string, _body?: object) => {
        if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });
        if (method === 'POST' && path === `${endpoint}/reviews`) return JSON.stringify({ id: 88 });
        if (path === `${endpoint}/reviews/88`) return JSON.stringify({
          id: 88, state: 'APPROVED', commit_id: head, body: null, submitted_at: submittedAt, html_url: reviewUrl,
        });
        if (path === `${endpoint}/reviews/88/comments?per_page=100`) return '[]';
        throw new Error(`Unexpected fixture request ${method} ${path}`);
      });
      const approval: ApprovedReview = {
        receipt: {
          status: 'posting', action: 'approve', projectId: 'fixture', attemptId: '4c51df71-3ec9-4bb3-8151-de693518763e',
          startedAt: submittedAt, prNumber: 7, prUrl, headSha: head, liveHead: true, commentCount: 0, includesBody: false,
        },
        preview: { kind: 'review', prUrl },
        answer: 'Publish: Post selected\nPost items: none · state: approve · body: skip',
      };
      const posting = createReviewPublishTask(request);
      expect(await posting.run({ root, dataDir, projectId: 'fixture', run }, approval, async () => () => true))
        .toEqual({ reviewUrl, submittedAt });
      expect(request).toHaveBeenCalledWith(host, 'POST', `${endpoint}/reviews`, { commit_id: head, event: 'APPROVE' });
    } finally {
      store.flush();
    }
  });

  describe('GitHub on another host than the git remote', () => {
    const SLUG = 'github.example.com/acme/widget';
    beforeEach(() => {
      git('remote', 'add', 'origin', 'git@ssh.example.com:acme/widget.git');
      save({ kind: 'github', host: 'github.example.com' });
    });

    it('names the repository on every call, since gh cannot find it from the remote', async () => {
      await forgeTasks(root).repoHandle();
      await forgeTasks(root).comment('pr', 7, 'hello');
      await forgeTasks(root).branchHasOpenPr('cez/x');
      expect(gh.calls.map((call) => call.args.slice(0, 3))).toEqual([['repo', 'view', SLUG], ['pr', 'comment', '7'], ['pr', 'list', '--head']]);
      expect(gh.calls.every((call) => call.host === 'github.example.com' && call.repo === SLUG)).toBe(true);
    });

    it('does so through the driver, and from a task worktree', async () => {
      const driver = resolveForge({ root, branch: 'main', remote: 'git@ssh.example.com:acme/widget.git' })!;
      await driver.detect();
      expect(gh.calls[0]).toEqual({ args: ['repo', 'view', SLUG, '--json', 'nameWithOwner'], host: 'github.example.com', repo: SLUG });
      const worktree = join(root, '.ai/cezar/worktrees/0a1b');
      git('worktree', 'add', '-q', '--detach', worktree);
      await forgeTasks(worktree).comment('pr', 7, 'hello');
      expect(gh.calls.at(-1)).toMatchObject({ host: 'github.example.com', repo: SLUG });
    });

    it('opens the pull request there', async () => {
      expect(await prRepoArgs(root, 'origin', 'origin', 'cez/x')).toEqual(['--repo', SLUG, '--head', 'cez/x']);
    });

    it('rechecks a cached gh target before using a new enterprise token on the saved host', async () => {
      process.env.CEZ_REMOTE = '1';
      writeFileSync(join(process.env.GH_CONFIG_DIR!, 'hosts.yml'), 'github.example.com:\n  user: fixture\n');
      const tasks = forgeTasks(root);
      expect(await tasks.repoHandle()).toEqual({ owner: 'acme', name: 'widget' });
      expect(gh.calls[0]?.host).toBe('github.example.com');

      process.env.GH_HOST = 'operator.example.test';
      process.env.GH_ENTERPRISE_TOKEN = 'synthetic-enterprise-token';
      await expect(ghTarget(root, ['repo', 'view'])).rejects.toThrow('GH_HOST');
      expect(await tasks.comment('pr', 7, 'Fixture')).toMatchObject({ ok: false, error: expect.stringContaining('GH_HOST') });
      expect(gh.calls).toHaveLength(1);
    });

    it('refuses a saved PR host for checkout after it leaves the hosted gh configuration', async () => {
      process.env.CEZ_REMOTE = '1';
      const hosts = join(process.env.GH_CONFIG_DIR!, 'hosts.yml');
      writeFileSync(hosts, 'github.example.com:\n  user: fixture\n');
      const url = 'https://github.example.com/acme/widget/pull/7';
      const pr = parsePrUrl(url);
      expect(pr).toMatchObject({ number: 7 });

      writeFileSync(hosts, '');
      resetGithubHostsCache();
      expect(isKnownGithubHost('github.example.com')).toBe(false);
      expect(parsePrUrl(url)).toBeUndefined();
      process.env.GH_ENTERPRISE_TOKEN = 'synthetic-enterprise-token';
      process.env.GH_HOST = 'operator.example.test';
      const run = vi.fn();
      expect(await checkoutPr({ cwd: root, dir: join(dir, 'checkout'), pr: pr!, refPrefix: 'refs/cezar/pr-checkouts/fixture', exec: run }))
        .toMatchObject({ checkedOut: false, problems: [expect.stringContaining('GH_HOST')] });
      expect(run).not.toHaveBeenCalled();
    });

    it('keeps the registered subfolder’s setting after the host cache expires', async () => {
      const project = join(root, 'component');
      mkdirSync(project);
      writeFileSync(workspaceConfigPath(), JSON.stringify({ projects: [{ id: 'widget', root: project, forge: { kind: 'github', host: 'github.example.com' } }] }));
      const now = vi.spyOn(Date, 'now').mockReturnValue(0);
      try {
        const driver = resolveForge({ root, branch: 'main', remote: 'git@ssh.example.com:acme/widget.git' }, false, project)!;
        await driver.comments('issue', 7);
        now.mockReturnValue(61_000);
        await driver.comments('issue', 7, { refresh: true });
        expect(gh.calls.at(-1)).toMatchObject({ host: 'github.example.com', repo: SLUG });
      } finally {
        now.mockRestore();
      }
    });

    it('knows the host though gh does not list it', async () => {
      gh.answer = `https://${SLUG}`;
      expect(isKnownGithubHost('github.example.com')).toBe(true);
      expect(isKnownGithubHost('ssh.example.com')).toBe(false);
      expect(await forgeStatuses(root).projectRepo()).toEqual({ host: 'github.example.com', owner: 'acme', repo: 'widget' });
      expect(await reviewRemoteTargets(root, 7)).toMatchObject([{ url: `https://${SLUG}/pull/7` }]);
      expect(await reviewThreadTarget(root, { id: 'r1', prNumber: 7 } as RunRecord)).toMatchObject({ available: true, target: PR });
    });

    it('uses a newly saved host at once', async () => {
      await forgeTasks(root).comment('pr', 7, 'hello');
      save({ kind: 'github', host: 'ghe.example.com' });
      await forgeTasks(root).comment('pr', 7, 'hello');
      expect(gh.calls.map((call) => call.host)).toEqual(['github.example.com', 'ghe.example.com']);
    });
  });
});
