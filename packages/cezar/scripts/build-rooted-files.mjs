import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addonName, hostVariant, requiredMarker, targets } from './rooted-files-targets.mjs';

const source = fileURLToPath(new URL('../native/rooted-files/', import.meta.url));
const destination = fileURLToPath(new URL('../dist/native/', import.meta.url));
const target = join(source, 'target');
const libraries = {
  darwin: 'libcezar_rooted_files.dylib',
  linux: 'libcezar_rooted_files.so',
  win32: 'cezar_rooted_files.dll',
};
const [flag, explicitVariant, ...extra] = process.argv.slice(2);
const optional = flag === '--optional' && explicitVariant === undefined;
if (extra.length || (flag !== undefined && !optional && (flag !== '--target' || !explicitVariant))) {
  throw new Error('Usage: build-rooted-files.mjs [--optional | --target <variant>]');
}
const variant = explicitVariant ?? hostVariant();
const addon = join(destination, addonName(variant));
if (!explicitVariant && existsSync(join(destination, requiredMarker)) && existsSync(addon)) process.exit(0);

function unavailable(reason) {
  if (!optional) throw new Error(reason);
  console.warn(`Rooted Files addon build skipped. ${reason}`);
  process.exit(0);
}

const targetName = Object.hasOwn(targets, variant) ? targets[variant] : undefined;
if (!targetName) unavailable(`Unsupported platform ${variant}.`);
const library = libraries[variant.split('-')[0]];
const subcommand = explicitVariant && variant.startsWith('linux-') ? 'zigbuild' : 'build';
// Build for the Node process that will load the addon, even when Cargo has a
// different default target. Only zigbuild accepts the GNU libc version suffix.
const rustTarget = targetName.split('.')[0];
const buildTarget = subcommand === 'zigbuild' ? targetName : rustTarget;
const env = variant.endsWith('-musl')
  ? { ...process.env, RUSTFLAGS: [process.env.RUSTFLAGS, '-C target-feature=-crt-static'].filter(Boolean).join(' ') }
  : process.env;

const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
const rustupCargo = join(homedir(), '.cargo', 'bin', cargo);
const result = spawnSync(existsSync(rustupCargo) ? rustupCargo : cargo, [
  subcommand, '--locked', '--release', '--manifest-path', join(source, 'Cargo.toml'), '--target-dir', target,
  '--target', buildTarget,
], { stdio: 'inherit', env, ...(optional ? { timeout: 120_000 } : {}) });
if (result.error) unavailable(result.error.message);
if (result.status !== 0) unavailable('Cargo failed to build the native reader.');

const compiled = join(target, rustTarget, 'release', library);
const temporary = `${addon}.${process.pid}.tmp`;
try {
  mkdirSync(destination, { recursive: true });
  if (existsSync(addon) && readFileSync(addon).equals(readFileSync(compiled))) process.exit(0);
  try {
    copyFileSync(compiled, temporary);
    renameSync(temporary, addon);
  } finally {
    rmSync(temporary, { force: true });
  }
} catch (error) {
  unavailable(error.message);
}
