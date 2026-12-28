import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

/** #2057: from a source checkout, the CEZ_BIN an agent is handed must run under plain `node`. */
it('a source-run `cezar run` hands out a CEZ_BIN plain node can run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cez-bin-source-'));
  try {
    const repo = join(dir, 'repo');
    const workflows = join(repo, '.ai', 'cezar', 'workflows');
    mkdirSync(workflows, { recursive: true });
    const handoff = join(dir, 'handoff.md');
    writeFileSync(handoff, '# H\n\n## Progress log\n\n## Resume notes\n');
    writeFileSync(
      join(workflows, 'probe.yaml'),
      `name: probe\nsteps:\n  - id: probe\n    command: CEZ_HANDOFF_FILE='${handoff}' node "$CEZ_BIN" handoff resume probe-notes\n`,
    );
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    git('init', '-b', 'main');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-m', 'init');

    const tsxUrl = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const env: NodeJS.ProcessEnv = { ...process.env, CEZ_HOME: join(dir, 'home'), CEZ_DRY_RUN: '1', CEZ_TELEMETRY: '0', CEZ_SKILLS_AUTO_UPDATE: '0' };
    delete env.CEZ_BIN;
    const result = spawnSync(
      process.execPath,
      ['--import', tsxUrl, fileURLToPath(new URL('./index.ts', import.meta.url)), 'run', 'probe', '--workflow', 'probe', '--repo', repo],
      { cwd: repo, env, encoding: 'utf8', timeout: 60_000 },
    );

    expect(readFileSync(handoff, 'utf8'), result.stdout + result.stderr).toContain('probe-notes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 90_000);
