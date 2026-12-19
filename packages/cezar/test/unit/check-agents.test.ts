import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// A variable specifier keeps tsc from demanding types for the plain-JS script.
const script = resolve(import.meta.dirname, '../../../../scripts/check-agents.mjs');
const { checkAgents } = (await import(pathToFileURL(script).href)) as { checkAgents(root: string): string[] };

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'check-agents-'));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

const skill = (name: string) => `---\nname: ${name}\ndescription: does a thing\n---\nBody\n`;

test('a clean tree has no findings', () => {
  const root = tree({
    'AGENTS.md': 'See [docs](docs/a.md#x), [web](https://x.dev), [site](/docs/route), `packages/p/src/i.ts`, `docs/`.\n',
    'docs/a.md': '# a\n',
    'packages/p/src/i.ts': '',
    '.ai/skills/s/SKILL.md': skill('s'),
  });
  try { assert.deepEqual(checkAgents(root), []); } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reports dead links and dead repo paths as path:line: message', () => {
  const root = tree({
    'AGENTS.md': 'ok\n[gone](docs/missing.md)\nsee `packages/p/gone.ts` and `scripts/x.mjs`\n',
    'docs/site/AGENTS.md': '[up](../../AGENTS.md) [bad](../nope.md)\n',
    'packages/p/scripts/x.mjs': '',
  });
  try {
    assert.deepEqual(checkAgents(root), [
      'AGENTS.md:2: broken link: docs/missing.md',
      'AGENTS.md:3: path does not exist: packages/p/gone.ts',
      'docs/site/AGENTS.md:1: broken link: ../nope.md',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ignores fenced code, globs, placeholders, runtime state and build output', () => {
  const root = tree({
    'AGENTS.md': '```\n`packages/fenced/gone.ts`\n```\n`packages/*/src` `docs/...` `.ai/cezar/config.json` `packages/p/dist/` `.ai/qa/test-env.json`\n',
  });
  try { assert.deepEqual(checkAgents(root), []); } finally { rmSync(root, { recursive: true, force: true }); }
});

test('SKILL.md needs name and description frontmatter', () => {
  const root = tree({
    '.ai/skills/none/SKILL.md': '# no frontmatter\n',
    '.agents/skills/half/SKILL.md': '---\nname: half\n---\n',
    '.agents/skills/e2e/SKILL.md': `${skill('e2e')}\`docs/reference/cli.mdx\`\n`,
  });
  try {
    assert.deepEqual(checkAgents(root).sort(), [
      '.agents/skills/half/SKILL.md:1: frontmatter is missing "description"',
      '.ai/skills/none/SKILL.md:1: missing frontmatter (name, description)',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the CLI prints findings and exits 1, or exits 0 when clean', () => {
  const dirty = tree({ 'AGENTS.md': '[x](nope.md)\n' });
  const clean = tree({ 'AGENTS.md': 'fine\n' });
  try {
    const bad = spawnSync(process.execPath, [script, dirty], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /^AGENTS\.md:1: broken link: nope\.md$/m);
    assert.equal(spawnSync(process.execPath, [script, clean]).status, 0);
  } finally {
    rmSync(dirty, { recursive: true, force: true });
    rmSync(clean, { recursive: true, force: true });
  }
});
