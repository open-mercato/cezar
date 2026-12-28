import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// Contracts of the release-line workflows (docs/publishing.md § Release lines) that a YAML edit
// can break without any script test noticing.

const root = new URL('../../../../', import.meta.url);
const load = (rel: string) => parse(readFileSync(new URL(rel, root), 'utf8')) as Record<string, any>;
const text = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const RELEASE_WORKFLOWS = ['release.yml', 'release-cut.yml', 'release-publish.yml', 'backport.yml'];
const steps = (wf: Record<string, any>) => Object.values(wf.jobs as Record<string, any>).flatMap((j) => j.steps as any[]);

describe('release workflows', () => {
  it('gates preview publication on the adapter tests and pack matrix', () => {
    const wf = load('.github/workflows/ci.yml');
    expect(wf.jobs['publish-snapshot'].needs).toContain('chat-plugins');
    expect(wf.jobs['chat-plugins'].steps.some((step: any) => String(step.run).includes('test:pack'))).toBe(true);
  });

  it.each(RELEASE_WORKFLOWS)('%s writes only with the release App token, never a fallback', (file) => {
    const src = text(`.github/workflows/${file}`);
    expect(src).not.toMatch(/secrets\.RELEASE_TOKEN/);
    // A PR or tag made with GITHUB_TOKEN starts no workflow: a silent fallback ships PRs without CI.
    expect(src).not.toMatch(/github\.token|secrets\.GITHUB_TOKEN/);
  });

  it('publishes from the tag push, at the tagged commit, one run at a time', () => {
    const wf = load('.github/workflows/release-publish.yml');
    expect(wf.on.push.tags).toEqual(['v*']);
    expect(wf.concurrency.group).toBe('release-publish');
    const checkout = steps(wf).find((s) => String(s.uses).startsWith('actions/checkout@'));
    // npm provenance attests the run's own commit; checking anything else out would lie.
    expect(checkout.with?.ref).toBeUndefined();
    expect(wf.jobs.publish.permissions['id-token']).toBe('write');
    expect(wf.jobs.publish.environment).toBe('production');
  });

  it('keeps publishing out of the Release workflow', () => {
    const wf = load('.github/workflows/release.yml');
    expect(wf.permissions['id-token']).toBeUndefined();
    expect(wf.jobs.release.permissions).toBeUndefined();
    expect(text('.github/workflows/release.yml')).not.toMatch(/scripts\/release\.mjs/);
    // "Re-run jobs" replays the dispatch SHA; the line's tip is what an earlier attempt bumped.
    const checkout = steps(wf).find((s) => String(s.uses).startsWith('actions/checkout@'));
    expect(checkout.with.ref).toBe('${{ github.ref_name }}');
  });

  it('backports from a scan in the repository context, so fork PRs are covered', () => {
    const wf = load('.github/workflows/backport.yml');
    // A fork's PR event carries no secrets: merges (push) and the schedule must reach it instead.
    expect(wf.on.push.branches).toEqual(['main']);
    expect(wf.on.schedule).toHaveLength(1);
    expect(wf.on.pull_request_target).toBeUndefined();
    expect(String(wf.jobs.queue.if)).toMatch(/head\.repo\.full_name == github\.repository/);
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
    // Only runs that scan share the group: a no-op run must not displace a waiting scan.
    expect(String(wf.concurrency.group)).toMatch(/head\.repo\.full_name == github\.repository[\s\S]*'backport' \|\| format\('backport-noop-/);
    // A fork has no release App: its scheduled and push runs must skip, not fail (#1628 for nightly).
    expect(String(wf.jobs.queue.if)).toMatch(/^github\.repository == 'open-mercato\/cezar' &&/);
    expect(String(wf.concurrency.group)).toMatch(/github\.repository == 'open-mercato\/cezar' &&[\s\S]*'backport' \|\|/);
    const action = steps(wf).find((s) => String(s.uses).startsWith('korthout/backport-action@'));
    expect(action.with.source_pr_number).toBe('${{ matrix.pr }}');
    expect(action.with.target_branches).toBe('${{ matrix.target }}');
    expect(String(action.with.copy_labels_pattern)).not.toMatch(/qa-approved/);
  });

  it('gates nightly publishing on green main CI rather than re-running the full suite serially', () => {
    const wf = load('.github/workflows/nightly.yml');
    const job = wf.jobs.nightly;
    expect(wf.concurrency.group).toBe('nightly');
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
    expect(job['timeout-minutes']).toBe(30);
    expect(job.if).toBe("github.repository == 'open-mercato/cezar' && github.ref == 'refs/heads/main'");
    expect(job.permissions).toEqual({
      contents: 'read',
      actions: 'read',
      'id-token': 'write',
    });
    const jobSteps = job.steps as Array<Record<string, any>>;
    const checkout = jobSteps.find((s) => String(s.uses).startsWith('actions/checkout@'));
    // npm provenance attests the run's own commit; checking anything else out would lie.
    expect(checkout?.with?.ref).toBeUndefined();
    const gate = jobSteps.find((s) => s.id === 'ci');
    expect(gate?.['continue-on-error']).toBeFalsy();
    expect(String(gate?.run).trim()).toBe('node scripts/nightly-ci-gate.mjs');
    // Must not re-run the full serial vitest suite that blew past the 30-minute job timeout.
    expect(jobSteps.some((s) => typeof s.run === 'string' && /\bnpm test\b/.test(s.run))).toBe(false);
    // Keeps build, packaged CLI E2E, and provenance-attested publish gated on the CI check.
    const gatedCondition = "steps.decide.outputs.publish == 'true' && steps.ci.outputs.ok == 'true'";
    for (const name of ['Install dependencies', 'Build application', 'Run packaged CLI E2E tests', 'Publish nightly']) {
      const step = jobSteps.find((s) => s.name === name);
      expect(step, `missing step: ${name}`).toBeDefined();
      expect(step?.if).toBe(gatedCondition);
    }
    const summary = jobSteps.find((s) => s.name === 'Write workflow summary');
    expect(summary?.if).toBe("always() && steps.decide.outputs.publish != ''");
    expect(summary?.run).toContain('Nightly NOT published');
    expect(summary?.run).toContain('nothing published');
  });
});

describe('npm trusted publishing', () => {
  const all = readdirSync(new URL('.github/workflows/', root)).filter((f) => f.endsWith('.yml'));

  it('hands no workflow an npm publish token', () => {
    for (const file of all) {
      const src = text(`.github/workflows/${file}`);
      expect(src, file).not.toMatch(/secrets\.NPM_TOKEN/);
      if (file !== 'npm-preview-cleanup.yml') expect(src, file).not.toMatch(/NODE_AUTH_TOKEN|NPM_CLEANUP_TOKEN/);
    }
  });

  it.each([
    ['ci.yml', 'publish-snapshot', 'NPM_PUBLISH_PREVIEWS'],
    ['nightly.yml', 'nightly', 'NPM_PUBLISH_NIGHTLY'],
  ])('%s publishes with OIDC, and only once its variable says npm trusts it', (file, job, variable) => {
    const { permissions, steps: jobSteps } = load(`.github/workflows/${file}`).jobs[job];
    expect(permissions['id-token']).toBe('write');
    const publish = jobSteps.find((s: any) => String(s.run).includes('release-snapshot.mjs'));
    expect(publish.env.DRY_RUN_FLAG).toBe(`\${{ vars.${variable} != 'true' && '--dry-run' || '' }}`);
    expect(publish.run).toBe('node scripts/release-snapshot.mjs ${DRY_RUN_FLAG:+"$DRY_RUN_FLAG"}');
  });

  it('keeps the cleanup token away from pull request code', () => {
    const wf = load('.github/workflows/npm-preview-cleanup.yml');
    expect(wf.on).toEqual({ pull_request_target: { types: ['closed'] } });
    expect(wf.permissions).toEqual({ contents: 'read' });
    const job = wf.jobs['drop-dist-tag'];
    expect(job.permissions).toBeUndefined();
    expect(job.environment).toBe('npm-cleanup');
    expect(job.if).toContain('github.event.pull_request.base.ref == github.event.repository.default_branch');
    const checkouts = job.steps.filter((s: any) => String(s.uses).startsWith('actions/checkout@'));
    expect(checkouts.map((s: any) => s.with.ref)).toEqual(['${{ github.event.repository.default_branch }}']);
    // Everything after the token check skips when the secret is missing.
    for (const step of job.steps.slice(1)) expect(step.if).toBe("steps.token.outputs.configured == 'true'");
  });
});

describe('workflow hardening', () => {
  const all = readdirSync(new URL('.github/workflows/', root)).filter((f) => /\.ya?ml$/.test(f));
  const expectPinned = (rel: string) => {
    for (const line of text(rel).match(/^\s*(?:- )?uses: \S+@.*$/gm) ?? []) expect(line, rel).toMatch(/@[0-9a-f]{40} # \S+/);
  };
  /** Jobs that can reach a secret, an environment or a write token. */
  const privileged = () =>
    all.flatMap((file) => {
      const wf = load(`.github/workflows/${file}`);
      return Object.entries(wf.jobs as Record<string, any>)
        .filter(([, job]) => job.environment || Object.values(job.permissions ?? {}).includes('write') || /secrets\s*[.[]/.test(JSON.stringify(job)))
        .map(([id, job]) => ({ file, wf, id, job }));
    });

  it.each(all)('%s: read-only by default, secrets behind an environment, actions pinned', (file) => {
    const wf = load(`.github/workflows/${file}`);
    expect(wf.permissions).toEqual({ contents: 'read' });
    // `workflow_run` hands a privileged token to a run a pull request started.
    expect(Object.keys(wf.on)).not.toContain('workflow_run');
    if (file !== 'npm-preview-cleanup.yml') expect(Object.keys(wf.on)).not.toContain('pull_request_target');
    for (const [id, job] of Object.entries(wf.jobs as Record<string, any>)) {
      // A repository secret is readable by an edited workflow on any branch; an environment's is not.
      if (/secrets\s*[.[](?!GITHUB_TOKEN)/.test(JSON.stringify(job))) expect(job.environment, id).toBeTruthy();
    }
    expectPinned(`.github/workflows/${file}`);
  });

  it('pins the actions composite actions use', () => {
    const dir = new URL('.github/actions/', root);
    const files = existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((f) => /(^|[\\/])action\.ya?ml$/.test(f)) : [];
    for (const file of files) expectPinned(`.github/actions/${file}`);
  });

  it('passes expressions to privileged scripts through env, never inline', () => {
    for (const { file, id, job } of privileged()) {
      for (const step of job.steps) expect(`${step.run ?? ''}${step.with?.script ?? ''}`, `${file} ${id}: ${step.name}`).not.toContain('${{');
    }
  });

  it('gives every script a privileged job runs the workflow owners', () => {
    const owners = '@open-mercato/deploy-admins';
    const rules = text('.github/CODEOWNERS').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s+/));
    // Every rule is an anchored path; the last match wins.
    const ownersOf = (path: string) => rules.filter(([p]) => `/${path}`.startsWith(p!)).at(-1)?.slice(1).join(' ');
    const paths = new Set(['.github/workflows/ci.yml', '.github/actions/x/action.yml', '.github/CODEOWNERS', 'scripts/lib/github.mts', 'packages/cezar/src/release/stable.ts']);
    for (const { wf, job } of privileged()) {
      for (const step of job.steps) {
        const cwd = String(step['working-directory'] ?? '').replace(/\$\{\{ env\.(\w+) \}\}/, (_, name) => wf.env[name]);
        for (const [script] of String(step.run ?? '').matchAll(/[\w./-]*\bscripts\/[\w./-]+\.(?:m?[jt]s|sh|swift)\b/g)) paths.add(posix.join(cwd, script));
      }
    }
    expect(paths).toContain('packages/desktop/scripts/desktop-release-gates.mjs');
    expect(paths).toContain('packages/mobile/scripts/check-release.mjs');
    for (const path of paths) expect(ownersOf(path), path).toBe(owners);
  });

  it('starts no release or publish job in a fork', () => {
    for (const [file, id] of [['release.yml', 'release'], ['release-cut.yml', 'cut'], ['release-publish.yml', 'publish'], ['desktop-release.yml', 'prepare'], ['mobile-release.yml', 'version'], ['npm-preview-cleanup.yml', 'drop-dist-tag'], ['ci.yml', 'publish-snapshot']] as const) {
      expect(String(load(`.github/workflows/${file}`).jobs[id].if), file).toContain('!github.event.repository.fork');
    }
  });

  it('updates only its own preview comment, not one that copies the marker', () => {
    const step = load('.github/workflows/ci.yml').jobs['publish-snapshot'].steps.find((s: any) => s.name === 'Comment preview on PR');
    const find = /comments\.find\((.*)\);/.exec(step.with.script)?.[1];
    const isOwn = new Function('marker', `return ${find}`)('<!-- m -->') as (c: unknown) => boolean;
    const body = '<!-- m --> preview';
    expect(isOwn({ body, user: { login: 'github-actions[bot]', type: 'Bot' } })).toBe(true);
    expect(isOwn({ body, user: { login: 'someone', type: 'User' } })).toBe(false);
    expect(isOwn({ body, user: null })).toBe(false);
  });

  it('keeps the release App key on main and the release lines', () => {
    for (const [file, ids] of [['release.yml', ['release']], ['release-cut.yml', ['cut']], ['backport.yml', ['queue', 'backport']]] as const) {
      const { jobs } = load(`.github/workflows/${file}`);
      for (const id of ids) expect(jobs[id].environment).toEqual({ name: 'release-automation', deployment: false });
    }
    // The environment refuses other branches, so a merge into one must skip instead of failing.
    expect(String(load('.github/workflows/backport.yml').jobs.queue.if)).toMatch(/base\.ref == 'main' \|\|\s+startsWith\(github\.event\.pull_request\.base\.ref, 'release\/v'\)/);
  });
});

describe('.github/release.yml', () => {
  it('parses, and lists every exclusion and category label as a YAML list', () => {
    const config = load('.github/release.yml').changelog;
    expect(config.exclude.labels).toContain('skip-changelog');
    expect(Array.isArray(config.exclude.authors)).toBe(true);
    for (const category of config.categories) {
      expect(typeof category.title).toBe('string');
      expect(Array.isArray(category.labels)).toBe(true);
    }
    expect(config.categories.at(-1).labels).toEqual(['*']);
  });
});
