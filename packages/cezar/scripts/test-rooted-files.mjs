import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addonName, hostVariant } from './rooted-files-targets.mjs';

const require = createRequire(import.meta.url);
const variant = hostVariant();
const expected = process.argv[2] ?? variant;
assert.equal(variant, expected);
const { readValidatedPreview } = require(`../dist/native/${addonName(variant)}`);
async function identity(path) {
  const { dev, ino } = await stat(path, { bigint: true });
  return `${BigInt.asUintN(64, dev)}:${BigInt.asUintN(64, ino)}`;
}

const root = await mkdtemp(join(tmpdir(), 'cez-rooted-native-'));
try {
  await writeFile(join(root, 'notes.txt'), 'hello');
  await writeFile(join(root, 'image.png'), Buffer.from([137, 80, 78, 71, 0]));
  const rootIdentity = await identity(root);
  const notes = { root: rootIdentity, file: await identity(join(root, 'notes.txt')) };
  const imageIdentity = { root: rootIdentity, file: await identity(join(root, 'image.png')) };
  const text = await readValidatedPreview(root, 'notes.txt', 5, false, notes);
  assert.deepEqual(text.bytes, Buffer.from('hello'));
  assert.equal(text.tooLarge, false);
  const oversized = await readValidatedPreview(root, 'notes.txt', 4, false, notes);
  assert.equal(oversized.tooLarge, true);
  assert.equal(oversized.bytes, undefined);
  const image = await readValidatedPreview(root, 'image.png', 5, true, imageIdentity);
  assert.equal(image.binary, true);
  assert.deepEqual(image.bytes, Buffer.from([137, 80, 78, 71, 0]));
  await assert.rejects(readValidatedPreview(root, 'absent.txt', 5, false, notes));
  await assert.rejects(readValidatedPreview(root, 'notes.txt', 5, false, imageIdentity));
  await assert.rejects(readValidatedPreview(root, 'notes.txt', 5, false, { ...notes, root: notes.file }));
  console.log(`Rooted Files smoke passed on ${variant} with Node ${process.version}`);
} finally {
  await rm(root, { recursive: true, force: true });
}
