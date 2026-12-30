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
/** What each 1Password Environment holds, per GitHub environment (docs/desktop-release.md § Credential Broker). */
const BROKER_SECRETS: Record<string, string[]> = {
  'release-automation': ['RELEASE_APP_PRIVATE_KEY'],
  production: ['RELEASE_APP_PRIVATE_KEY', 'CEZ_TELEMETRY_SERVICE'],
  nightly: ['CEZ_TELEMETRY_SERVICE'],
  'desktop-release': [
    'APPLE_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD', 'APPLE_SIGNING_IDENTITY', 'APPLE_ID', 'APPLE_PASSWORD', 'APPLE_TEAM_ID',
    'SIGNPATH_API_TOKEN', 'SIGNPATH_ORGANIZATION_ID', 'ASC_KEY_P8', 'ASC_KEY_ID', 'ASC_ISSUER_ID',
    'CEZ_TELEMETRY_SERVICE', 'RELEASE_APP_PRIVATE_KEY',
  ],
};
const steps = (wf: Record<string, any>) => Object.values(wf.jobs as Record<string, any>).flatMap((j) => j.steps as any[]);

describe('release workflows', () => {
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
    // Only for 1Password: npm trusts the file release-publish.yml, so this identity cannot publish.
    expect(wf.jobs.release.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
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

  it('hands no workflow an npm token', () => {
    for (const file of all) {
      expect(text(`.github/workflows/${file}`), file).not.toMatch(/NODE_AUTH_TOKEN|NPM_\w*TOKEN/);
    }
  });

  it('lets only the nightly and release workflows mint an npm identity', () => {
    // npm trusts a workflow FILE, whatever branch it runs from: a publish path in a workflow that
    // runs pull request code would let anyone who can push a branch publish any version or tag.
    const publishers = all.filter((file) => {
      const wf = load(`.github/workflows/${file}`);
      return steps(wf).some((s) => /release-snapshot\.mjs|release\.mts|npm (?:stage )?publish/.test(String(s.run)));
    });
    expect(publishers).toEqual(['nightly.yml', 'release-publish.yml']);
    for (const file of publishers) {
      const { on } = load(`.github/workflows/${file}`);
      expect(Object.keys(on), file).not.toContain('pull_request');
      expect(on.push?.branches, file).toBeUndefined();
    }
  });

  it('gives ci.yml no publish job, no OIDC identity and no write permission', () => {
    const wf = load('.github/workflows/ci.yml');
    expect(Object.keys(wf.jobs)).not.toContain('publish-snapshot');
    for (const [id, job] of Object.entries(wf.jobs as Record<string, any>)) {
      expect(Object.values(job.permissions ?? {}), id).not.toContain('write');
    }
    expect(text('.github/workflows/ci.yml')).not.toMatch(/id-token|write-all|registry-url|NPM_PUBLISH/);
  });

  it('publishes nightlies with OIDC from its own environment, unless the kill switch is set', () => {
    const { permissions, environment, steps: jobSteps } = load('.github/workflows/nightly.yml').jobs.nightly;
    // npm matches the environment name, and its branch policy is what keeps other branches out.
    expect(environment).toBe('nightly');
    expect(permissions['id-token']).toBe('write');
    const publish = jobSteps.find((s: any) => String(s.run).includes('release-snapshot.mjs'));
    expect(publish.env.DRY_RUN_FLAG).toBe("${{ vars.NPM_PUBLISH_NIGHTLY == 'false' && '--dry-run' || '' }}");
    expect(publish.run).toBe('node scripts/release-snapshot.mjs ${DRY_RUN_FLAG:+"$DRY_RUN_FLAG"}');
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
    expect(Object.keys(wf.on)).not.toContain('pull_request_target');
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
    for (const [file, id] of [['release.yml', 'release'], ['release-cut.yml', 'cut'], ['release-publish.yml', 'publish'], ['desktop-release.yml', 'prepare'], ['mobile-release.yml', 'version']] as const) {
      expect(String(load(`.github/workflows/${file}`).jobs[id].if), file).toContain('!github.event.repository.fork');
    }
  });

  it('reaches 1Password only through Credential Broker, before dependency code runs', () => {
    const loads: Record<string, number> = {};
    for (const file of all) {
      // The Android job keeps its own secrets in the environment `mobile-release`.
      const allowed = file === 'mobile-release.yml' ? /^(OP_INTEGRATION_KEY|ANDROID_\w+|PLAY_\w+|GOOGLE_\w+|GITHUB_TOKEN)$/ : /^(OP_INTEGRATION_KEY|GITHUB_TOKEN)$/;
      for (const [id, job] of Object.entries(load(`.github/workflows/${file}`).jobs as Record<string, any>)) {
        for (const [, name] of JSON.stringify(job).matchAll(/\bsecrets\s*\.\s*(\w+)/g)) expect(name, `${file} ${id}`).toMatch(allowed);
        const loaded = job.steps.filter((s: any) => String(s.uses).startsWith('1password/'));
        if (!loaded.length) continue;
        loads[file] = (loads[file] ?? 0) + 1;
        expect(loaded, `${file} ${id}`).toHaveLength(1);
        expect(job.permissions['id-token'], `${file} ${id}`).toBe('write');
        expect(loaded[0].uses).toMatch(/^1password\/load-secrets-action@[0-9a-f]{40}$/);
        expect(loaded[0].with).toEqual({ 'export-env': false });
        // The action refuses to mix these three with a service account token.
        expect(loaded[0].env).toEqual({
          OP_WORKLOAD_ID: '${{ vars.OP_WORKLOAD_ID }}',
          OP_ENVIRONMENT_ID: '${{ vars.OP_ENVIRONMENT_ID }}',
          OP_INTEGRATION_KEY: '${{ secrets.OP_INTEGRATION_KEY }}',
        });
        const at = job.steps.indexOf(loaded[0]);
        const install = job.steps.findIndex((s: any) => /\bnpm ci\b/.test(String(s.run)));
        // The desktop and iOS jobs install their build tool first, so its scripts end before the load.
        if (install !== -1 && !/^(desktop|mobile)-/.test(file)) expect(at, `${file} ${id}`).toBeLessThan(install);
        // A misspelled output is an empty string, which only fails in the middle of a release.
        for (const [, step, name] of JSON.stringify(job).matchAll(/steps\.(\w+)\.outputs\.((?:RELEASE_APP|CEZ|APPLE|SIGNPATH|ASC)_\w+)/g)) {
          expect(step, `${file} ${id} ${name}`).toBe(loaded[0].id);
          expect(BROKER_SECRETS[(job.environment.name ?? job.environment) as string], `${file} ${id}`).toContain(name);
        }
      }
    }
    expect(loads).toEqual({
      'backport.yml': 2, 'desktop-homebrew.yml': 1, 'desktop-release.yml': 1, 'mobile-release.yml': 1,
      'nightly.yml': 1, 'release-cut.yml': 1, 'release-publish.yml': 1, 'release.yml': 1,
    });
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
