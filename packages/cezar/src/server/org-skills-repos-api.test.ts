<<<<<<< HEAD
import { mkdtempSync, rmSync } from 'node:fs';
=======
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
>>>>>>> 94d02cc (fix(skills): refresh one skill repository and show its version and dates (#3185))
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';
import type { Skill, SkillRepo } from '@open-mercato/cezar-contract';

describe('PUT /workspace/config orgSkillsRepos', () => {
  let repoRoot: string;
  let store: RunStore;
  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-org-skills-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
  });
  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });
  const put = (body: unknown) => {
    const app = createApp({ repoRoot, store, manager: {} as RunManager, version: 'test' });
    return apiRequest(app, '/api/v1/workspace/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  };

  it('stores a repo list, defaulting the ref, and clears it with []', async () => {
    const saved = await put({ orgSkillsRepos: [{ repo: 'acme/skills' }] });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { orgSkillsRepos: unknown }).orgSkillsRepos).toEqual([{ repo: 'acme/skills', ref: 'main' }]);
    const cleared = await put({ orgSkillsRepos: [] });
    expect(((await cleared.json()) as { orgSkillsRepos: unknown }).orgSkillsRepos).toEqual([]);
  });

  it('keeps unknown keys on entries it replaces', async () => {
    const saved = await put({ orgSkillsRepos: [{ repo: 'acme/skills', ref: 'main', future: 'kept' }] });
    expect(((await saved.json()) as { orgSkillsRepos: unknown }).orgSkillsRepos).toEqual([
      { repo: 'acme/skills', ref: 'main', future: 'kept' },
    ]);
  });

  it('rejects a transport-helper repo and an option-shaped ref', async () => {
    expect((await put({ orgSkillsRepos: [{ repo: 'ext::sh -c id' }] })).status).toBe(400);
    expect((await put({ orgSkillsRepos: [{ repo: 'acme/skills', ref: '--output=x' }] })).status).toBe(400);
    // Relative local paths resolve per process; the setting is global.
    expect((await put({ orgSkillsRepos: [{ repo: './skills' }] })).status).toBe(400);
    expect((await put({ orgSkillsRepos: [{ repo: '../skills' }] })).status).toBe(400);
    expect((await put({ orgSkillsRepos: [{ repo: '/abs/skills' }] })).status).toBe(200);
  });
});
<<<<<<< HEAD
=======

describe('skills of an added repository', () => {
  it('lists, turns off and refreshes the skills of an added repository', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cez-org-skills-home-'));
    // The bare clone cache lives under the home directory.
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('CEZ_HOME', join(home, 'cez-home'));
    const source = join(home, 'added-skills');
    for (const name of ['guided-plan', 'other-skill']) {
      mkdirSync(join(source, 'skills', name), { recursive: true });
      writeFileSync(join(source, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\nBody\n`);
    }
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: source });
    const commitAt = (date: string) => {
      git('add', '-A');
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'change'], {
        cwd: source, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      });
    };
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');

    const root = join(home, 'project');
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    writeFileSync(join(root, '.ai/cezar/config.json'), JSON.stringify({ skillsRepos: [] }));
    const store = RunStore.open(join(root, '.ai/cezar'));
    try {
      const app = createApp({ repoRoot: root, store, manager: {} as RunManager, version: 'test' });
      const put = (path: string, body: unknown) =>
        apiRequest(app, path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const team = async (path: string) =>
        ((await (await apiRequest(app, path)).json()) as Array<{ name: string; source: string; added?: true }>)
          .filter((skill) => skill.source === 'team');

      expect((await put('/api/v1/workspace/config', { orgSkillsRepos: [{ repo: source }] })).status).toBe(200);
      expect((await team('/api/v1/skills?wait=1')).map((skill) => skill.name)).toEqual(['guided-plan', 'other-skill']);

      expect((await put('/api/v1/ui-state', { disabledSkills: ['guided-plan'] })).status).toBe(200);
      expect((await team('/api/v1/skills')).map((skill) => skill.name)).toEqual(['other-skill']);
      expect((await team('/api/v1/skills/importable')).map(({ name, added }) => ({ name, added }))).toEqual([
        { name: 'guided-plan', added: true },
        { name: 'other-skill', added: true },
      ]);

      await put('/api/v1/ui-state', { disabledSkills: [] });
      expect((await team('/api/v1/skills')).map((skill) => skill.name)).toEqual(['guided-plan', 'other-skill']);

      // ---- refreshing one repository ----
      await put('/api/v1/ui-state', { disabledSkills: ['guided-plan'] });
      const refresh = async (ref = 'main', repo = source) => {
        const res = await apiRequest(app, '/api/v1/skills/repos/refresh', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repo, ref }),
        });
        return { status: res.status, body: (await res.json()) as SkillRepo };
      };
      const head = () => git('rev-parse', 'HEAD').toString().trim();
      const [before] = (await (await apiRequest(app, '/api/v1/skills/repos?wait=1')).json()) as SkillRepo[];
      expect(before).toMatchObject({ repo: source, ref: 'main', added: true, commit: head() });
      expect(before!.committedAt).toBeTruthy();
      expect(before!.refreshedAt).toBeTruthy();

      mkdirSync(join(source, 'skills/new-skill/references'), { recursive: true });
      writeFileSync(join(source, 'skills/new-skill/SKILL.md'), '---\nname: new-skill\nversion: 1.10\n---\nBody\n');
      writeFileSync(join(source, 'skills/new-skill/references/a.md'), 'one\n');
      rmSync(join(source, 'skills/other-skill'), { recursive: true });
      commitAt('2026-02-01T10:00:00+00:00');
      writeFileSync(join(source, 'skills/new-skill/references/a.md'), 'two\n');
      commitAt('2026-02-02T10:00:00+00:00');
      const refreshed = await refresh();
      expect(refreshed.status).toBe(200);
      expect(refreshed.body).toMatchObject({ commit: head(), committedAt: expect.stringContaining('2026-02-02T10:00:00') });
      expect(refreshed.body.error).toBeUndefined();
      // The off choice stays, the new skill is on, the removed one is gone from both lists.
      expect((await team('/api/v1/skills')).map((skill) => skill.name)).toEqual(['new-skill']);
      const importable = (await (await apiRequest(app, '/api/v1/skills/importable')).json()) as Skill[];
      expect(importable.map((skill) => skill.name)).toEqual(['guided-plan', 'new-skill']);
      // A change to a supporting file counts as a change of the skill.
      expect(importable[1]).toMatchObject({ version: '1.10', team: { updatedAt: expect.stringContaining('2026-02-02T10:00:00') } });
      expect(importable[0]!.team!.updatedAt).not.toContain('2026-02-0');

      // A force-push is followed.
      git('reset', '-q', '--hard', 'HEAD~1');
      expect((await refresh()).body).toMatchObject({ commit: head() });

      // A deleted branch and an unreachable remote both keep the version in use.
      const kept = head();
      git('checkout', '-q', '-b', 'other');
      git('branch', '-q', '-D', 'main');
      const deleted = (await refresh()).body;
      expect(deleted).toMatchObject({ commit: kept, error: 'Branch "main" no longer exists in this repository.' });
      expect((await team('/api/v1/skills')).map((skill) => skill.name)).toEqual(['new-skill']);
      renameSync(source, `${source}-gone`);
      expect((await refresh()).body).toMatchObject({ commit: kept, refreshedAt: deleted.refreshedAt, error: expect.stringContaining('not found') });
      expect((await team('/api/v1/skills')).map((skill) => skill.name)).toEqual(['new-skill']);
      renameSync(`${source}-gone`, source);
      git('branch', 'main');
      expect((await refresh()).body.error).toBeUndefined();

      // Only a configured repository can be refreshed.
      expect((await refresh('main', join(home, 'elsewhere'))).status).toBe(404);
      expect((await refresh('other')).status).toBe(404);
    } finally {
      store.flush();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
>>>>>>> 94d02cc (fix(skills): refresh one skill repository and show its version and dates (#3185))
