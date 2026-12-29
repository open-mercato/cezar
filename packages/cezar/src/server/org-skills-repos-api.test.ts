import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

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

describe('skills of an added repository', () => {
  it('lists every skill as importable, and drops one the project turned off from the catalog', async () => {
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
    } finally {
      store.flush();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
