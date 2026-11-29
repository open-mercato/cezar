import { lstatSync, writeFileSync } from 'node:fs';
import { expectedAddons, requiredMarker } from './rooted-files-targets.mjs';

const directory = new URL('../dist/native/', import.meta.url);
for (const name of expectedAddons) {
  const file = lstatSync(new URL(name, directory), { throwIfNoEntry: false });
  if (!file?.isFile() || file.size === 0) throw new Error(`Missing or invalid rooted Files artifact: ${name}`);
}

// Only distribution builds set this marker. Host build hooks preserve sealed
// artifacts, and the pack check requires every supported variant in the tarball.
writeFileSync(new URL(requiredMarker, directory), '', { flag: 'a' });
