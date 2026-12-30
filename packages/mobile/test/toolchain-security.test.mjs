import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const mobile = createRequire(new URL('../package.json', import.meta.url));
const cli = createRequire(mobile.resolve('@capacitor/cli/package.json'));
const rimraf = createRequire(cli.resolve('rimraf/package.json'));
const glob = createRequire(rimraf.resolve('glob/package.json'));
const semver = cli('semver');
const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));

// Dependabot 152 / GHSA-4fq2-59rh-c7cw requires tar 8.1.9 or newer. Keep the existing glob and minimatch floors.
for (const [name, floor, parent] of [
  ['tar', '8.1.9', cli],
  ['glob', '14.0.6', rimraf],
  ['minimatch', '11.0.8', glob],
]) {
  test(`${name}: patched locked and parent-resolved installed copies`, () => {
    const copies = Object.entries(lock.packages)
      .filter(([path]) => path.endsWith(`node_modules/${name}`));
    assert.ok(copies.length > 0, `missing ${name} lock entry`);
    for (const [path, entry] of copies) {
      assert.ok(semver.gte(entry.version, floor), `${path}@${entry.version} requires >=${floor}`);
    }
    const installed = parent(`${name}/package.json`);
    assert.ok(semver.gte(installed.version, floor), `${name}@${installed.version} requires >=${floor}`);
    assert.ok(copies.some(([, entry]) => entry.version === installed.version));
  });
}

test('patched chain stays inside every existing parent range', () => {
  for (const [parent, name] of [[cli, 'rimraf'], [cli, 'tar'], [rimraf, 'glob'], [glob, 'minimatch']]) {
    const parentPackage = parent('./package.json');
    const dependency = parent(`${name}/package.json`);
    assert.ok(semver.satisfies(dependency.version, parentPackage.dependencies[name]),
      `${parentPackage.name} -> ${name}@${dependency.version} outside ${parentPackage.dependencies[name]}`);
  }
});

test('Capacitor cleanup dependencies select and remove only matching files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'cez-mobile-glob-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'build'));
  await writeFile(join(root, 'build', 'old.txt'), 'old');
  await writeFile(join(root, 'build', 'keep.json'), '{}');
  const { glob: find } = rimraf('glob');
  const matches = await find('build/*.txt', { cwd: root });
  assert.deepEqual(matches, ['build/old.txt']);
  assert.equal(glob('minimatch').minimatch(matches[0], 'build/*.txt'), true);
  await cli('rimraf').rimraf(matches.map((path) => join(root, path)));
  assert.deepEqual(await readdir(join(root, 'build')), ['keep.json']);
});

test('Capacitor archive dependency preserves ordinary files across pack and extract', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'cez-mobile-tar-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'input'));
  await mkdir(join(root, 'output'));
  await writeFile(join(root, 'input', 'capacitor.config.json'), '{"appId":"test.cezar"}\n');
  const tar = cli('tar');
  const archive = join(root, 'template.tar');
  await tar.c({ cwd: join(root, 'input'), file: archive }, ['capacitor.config.json']);
  await tar.x({ cwd: join(root, 'output'), file: archive });
  assert.equal(await readFile(join(root, 'output', 'capacitor.config.json'), 'utf8'),
    '{"appId":"test.cezar"}\n');
});
