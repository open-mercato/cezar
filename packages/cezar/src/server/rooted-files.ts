import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

interface RootedPreview {
  size: number;
  binary: boolean;
  tooLarge: boolean;
  bytes?: Buffer;
}

interface RootedFilesBinding {
  readRootedPreview(root: string, path: string, limit: number, includeBinary: boolean): Promise<RootedPreview>;
}

const require = createRequire(import.meta.url);
const addon = fileURLToPath(new URL(`../../dist/native/rooted-files-${process.platform}-${process.arch}.node`, import.meta.url));

export function hasRootedFileReader(): boolean {
  return existsSync(addon);
}

export async function readRootedFilePreview(
  root: string,
  path: string,
  limit: number,
  includeBinary: boolean,
): Promise<RootedPreview | undefined> {
  if (!hasRootedFileReader()) return undefined;
  const binding: RootedFilesBinding = require(addon);
  return binding.readRootedPreview(root, path, limit, includeBinary);
}
