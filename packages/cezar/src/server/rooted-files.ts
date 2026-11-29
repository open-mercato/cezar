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
const directory = new URL('../../dist/native/', import.meta.url);
const requiredMarker = new URL('rooted-files-required', directory);
let addon: string | undefined;

function platformAddon(): string {
  if (addon !== undefined) return addon;
  const report = process.platform === 'linux'
    ? process.report.getReport() as { header: { glibcVersionRuntime?: string } }
    : undefined;
  const libc = report ? (report.header.glibcVersionRuntime ? '-gnu' : '-musl') : '';
  addon = fileURLToPath(new URL(`rooted-files-${process.platform}-${process.arch}${libc}.node`, directory));
  return addon;
}

export function hasRootedFileReader(): boolean {
  return existsSync(platformAddon());
}

export async function readRootedFilePreview(
  root: string,
  path: string,
  limit: number,
  includeBinary: boolean,
): Promise<RootedPreview | undefined> {
  if (!hasRootedFileReader()) {
    if (existsSync(requiredMarker)) throw new Error('The installed rooted Files reader is unavailable on this platform');
    return undefined;
  }
  const binding: RootedFilesBinding = require(platformAddon());
  return binding.readRootedPreview(root, path, limit, includeBinary);
}
