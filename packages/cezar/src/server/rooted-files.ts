import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

interface RootedPreview {
  size: number;
  binary: boolean;
  tooLarge: boolean;
  bytes?: Buffer;
}

interface PreviewIdentity {
  root: string;
  file: string;
}

interface RootedFilesBinding {
  readValidatedPreview(
    root: string, path: string, limit: number, includeBinary: boolean, identity: PreviewIdentity,
  ): Promise<RootedPreview>;
}

const require = createRequire(import.meta.url);
const directory = new URL('../../dist/native/', import.meta.url);
let addon: string | undefined;
let binding: RootedFilesBinding | undefined;

function platformAddon(): string {
  if (addon !== undefined) return addon;
  const report = process.platform === 'linux'
    ? process.report.getReport() as { header: { glibcVersionRuntime?: string } }
    : undefined;
  const libc = report ? (report.header.glibcVersionRuntime ? '-gnu' : '-musl') : '';
  addon = fileURLToPath(new URL(`rooted-files-${process.platform}-${process.arch}${libc}.node`, directory));
  return addon;
}

export class RootedFilesUnavailableError extends Error {
  constructor() {
    super('File previews are unavailable because the native reader could not be loaded');
  }
}

export async function readRootedFilePreview(
  root: string,
  path: string,
  limit: number,
  includeBinary: boolean,
  identity: PreviewIdentity,
): Promise<RootedPreview> {
  const filename = platformAddon();
  if (!existsSync(filename)) throw new RootedFilesUnavailableError();
  try {
    binding ??= require(filename) as RootedFilesBinding;
  } catch {
    throw new RootedFilesUnavailableError();
  }
  // An addon from an older build cannot enforce the captured identities.
  if (typeof binding.readValidatedPreview !== 'function') throw new RootedFilesUnavailableError();
  return binding.readValidatedPreview(root, path, limit, includeBinary, identity);
}
