import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addonName, hostVariant, targets } from './rooted-files-targets.mjs';

const source = fileURLToPath(new URL('../native/rooted-files/', import.meta.url));
const destination = fileURLToPath(new URL('../dist/native/', import.meta.url));
const target = join(source, 'target');
const libraries = {
  darwin: 'libcezar_rooted_files.dylib',
  linux: 'libcezar_rooted_files.so',
  win32: 'cezar_rooted_files.dll',
};
const [flag, explicitVariant, ...extra] = process.argv.slice(2);
if (extra.length || (flag !== undefined && (flag !== '--target' || !explicitVariant))) {
  throw new Error('Usage: build-rooted-files.mjs [--target <variant>]');
}
const variant = explicitVariant ?? hostVariant();
const targetName = Object.hasOwn(targets, variant) ? targets[variant] : undefined;
if (!targetName) throw new Error(`Unsupported rooted Files build target: ${variant}`);
const library = libraries[variant.split('-')[0]];
const subcommand = explicitVariant && variant.startsWith('linux-') ? 'zigbuild' : 'build';
const buildArgs = explicitVariant ? ['--target', targetName] : [];
const targetOutput = explicitVariant ? join(target, targetName.split('.')[0]) : target;
const env = variant.endsWith('-musl')
  ? { ...process.env, RUSTFLAGS: [process.env.RUSTFLAGS, '-C target-feature=-crt-static'].filter(Boolean).join(' ') }
  : process.env;

const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
const rustupCargo = join(homedir(), '.cargo', 'bin', cargo);
const result = spawnSync(existsSync(rustupCargo) ? rustupCargo : cargo, [
  subcommand, '--locked', '--release', '--manifest-path', join(source, 'Cargo.toml'), '--target-dir', target, ...buildArgs,
], { stdio: 'inherit', env });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

mkdirSync(destination, { recursive: true });
const addon = join(destination, addonName(variant));
const temporary = `${addon}.${process.pid}.tmp`;
try {
  copyFileSync(join(targetOutput, 'release', library), temporary);
  renameSync(temporary, addon);
} finally {
  rmSync(temporary, { force: true });
}
