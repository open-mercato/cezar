import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../native/rooted-files/', import.meta.url));
const destination = fileURLToPath(new URL('../dist/native/', import.meta.url));
const target = join(source, 'target');
const libraries = {
  darwin: 'libcezar_rooted_files.dylib',
  linux: 'libcezar_rooted_files.so',
  win32: 'cezar_rooted_files.dll',
};
const library = libraries[process.platform];
if (!library) throw new Error(`Unsupported rooted Files build platform: ${process.platform}`);

const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
const rustupCargo = join(homedir(), '.cargo', 'bin', cargo);
const result = spawnSync(existsSync(rustupCargo) ? rustupCargo : cargo, [
  'build', '--locked', '--release', '--manifest-path', join(source, 'Cargo.toml'), '--target-dir', target,
], { stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

mkdirSync(destination, { recursive: true });
const addon = join(destination, `rooted-files-${process.platform}-${process.arch}.node`);
const temporary = `${addon}.${process.pid}.tmp`;
try {
  copyFileSync(join(target, 'release', library), temporary);
  renameSync(temporary, addon);
} finally {
  rmSync(temporary, { force: true });
}
