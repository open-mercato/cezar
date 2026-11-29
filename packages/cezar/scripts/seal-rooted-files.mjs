import { lstatSync, writeFileSync } from 'node:fs';
import { expectedAddons, requiredMarker } from './rooted-files-targets.mjs';

const directory = new URL('../dist/native/', import.meta.url);
for (const name of expectedAddons) {
  const file = lstatSync(new URL(name, directory), { throwIfNoEntry: false });
  if (!file?.isFile() || file.size === 0) throw new Error(`Missing or invalid rooted Files artifact: ${name}`);
}

// Only distribution builds set this marker. A published CLI must refuse a
// file read if its selected native addon is missing, rather than retry by path.
writeFileSync(new URL(requiredMarker, directory), '', { flag: 'a' });
