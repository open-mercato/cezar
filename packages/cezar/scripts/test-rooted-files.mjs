import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addonName, hostVariant } from './rooted-files-targets.mjs';

const require = createRequire(import.meta.url);
const variant = hostVariant();
const expected = process.argv[2] ?? variant;
assert.equal(variant, expected);
const { readRootedPreview } = require(`../dist/native/${addonName(variant)}`);
const root = await mkdtemp(join(tmpdir(), 'cez-rooted-native-'));
try {
  await writeFile(join(root, 'notes.txt'), 'hello');
  await writeFile(join(root, 'image.png'), Buffer.from([137, 80, 78, 71, 0]));
  const text = await readRootedPreview(root, 'notes.txt', 5, false);
  assert.deepEqual(text.bytes, Buffer.from('hello'));
  assert.equal(text.tooLarge, false);
  const oversized = await readRootedPreview(root, 'notes.txt', 4, false);
  assert.equal(oversized.tooLarge, true);
  assert.equal(oversized.bytes, undefined);
  const image = await readRootedPreview(root, 'image.png', 5, true);
  assert.equal(image.binary, true);
  assert.deepEqual(image.bytes, Buffer.from([137, 80, 78, 71, 0]));
  await assert.rejects(readRootedPreview(root, 'absent.txt', 5, false));
  console.log(`Rooted Files smoke passed on ${variant} with Node ${process.version}`);
} finally {
  await rm(root, { recursive: true, force: true });
}
