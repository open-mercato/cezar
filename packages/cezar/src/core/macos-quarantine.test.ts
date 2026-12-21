import { chmodSync, existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearMacOsQuarantineCache,
  isMacOsQuarantined,
  isUnapprovedQuarantineValue,
  macOsQuarantineHint,
  noteMacOsExecutableRan,
} from './macos-quarantine.ts';
import { execFileSync } from './process-launch.ts';

/** Minimal 64-bit little-endian Mach-O magic header (`0xcffaedfe`, MH_MAGIC_64). */
const MACHO_64_HEADER = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00, 0x00, 0x00]);

describe('macos-quarantine', () => {
  const dirs: string[] = [];

  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-quarantine-'));
    dirs.push(dir);
    return dir;
  };

  beforeEach(() => {
    clearMacOsQuarantineCache();
  });

  afterEach(() => {
    clearMacOsQuarantineCache();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('classifies com.apple.quarantine hex flags using bit 0x0040 (approved)', () => {
    // Homebrew Cask and browser downloads start with 0x0040 clear.
    expect(isUnapprovedQuarantineValue('0181;6afc1ba0;Homebrew\\x20Cask;5EC07D33-5CF8-42DC-A7C0-F6734B2FDAF1')).toBe(true);
    expect(isUnapprovedQuarantineValue('0081;6afc1ba0;Safari;')).toBe(true);
    expect(isUnapprovedQuarantineValue('0083;6afc1ba0;;')).toBe(true);

    // Once approved in Gatekeeper, macOS sets bit 0x0040 (0181 -> 01c1, 0081 -> 00c1).
    expect(isUnapprovedQuarantineValue('01c1;6afc1ba0;;5EC07D33-5CF8-42DC-A7C0-F6734B2FDAF1')).toBe(false);
    expect(isUnapprovedQuarantineValue('00c1;6afc1ba0;;')).toBe(false);
    expect(isUnapprovedQuarantineValue('0040;6afc1ba0;;')).toBe(false);

    // Zero or malformed values fail open.
    expect(isUnapprovedQuarantineValue('0000;6afc1ba0;;')).toBe(false);
    expect(isUnapprovedQuarantineValue('')).toBe(false);
    expect(isUnapprovedQuarantineValue('not-hex;6afc1ba0;;')).toBe(false);
  });

  it('is a no-op outside darwin', () => {
    const dir = makeTempDir();
    const bin = join(dir, 'codex');
    writeFileSync(bin, MACHO_64_HEADER);
    chmodSync(bin, 0o755);
    const readQuarantineAttr = vi.fn(() => '0181;6afc1ba0;;');

    expect(isMacOsQuarantined('codex', { platform: 'linux', env: { PATH: dir }, readQuarantineAttr })).toBe(false);
    expect(isMacOsQuarantined('codex', { platform: 'win32', env: { PATH: dir }, readQuarantineAttr })).toBe(false);
    expect(readQuarantineAttr).not.toHaveBeenCalled();
  });

  it('skips non-Mach-O scripts without reading xattrs', () => {
    const dir = makeTempDir();
    const script = join(dir, 'codex');
    writeFileSync(script, '#!/usr/bin/env node\nconsole.log("1.0.0")\n');
    chmodSync(script, 0o755);
    const readQuarantineAttr = vi.fn(() => '0181;6afc1ba0;;');

    expect(isMacOsQuarantined('codex', { platform: 'darwin', env: { PATH: dir }, readQuarantineAttr })).toBe(false);
    expect(readQuarantineAttr).not.toHaveBeenCalled();
  });

  it('detects quarantined Mach-O binaries through symlinks, caches by (ino, ctimeMs), and self-heals on change', () => {
    const dir = makeTempDir();
    const realBin = join(dir, 'codex-real');
    const linkBin = join(dir, 'codex');
    writeFileSync(realBin, MACHO_64_HEADER);
    chmodSync(realBin, 0o755);
    symlinkSync(realBin, linkBin);

    let attr: string | null = '0181;6afc1ba0;Homebrew\\x20Cask;UUID';
    let ino = 1001;
    let ctimeMs = 1_700_000_000_000;
    const readQuarantineAttr = vi.fn(() => attr);
    const stat = () => ({ ino, ctimeMs });
    const opts = { platform: 'darwin' as const, env: { PATH: dir }, readQuarantineAttr, stat };

    // First check reads xattr and reports quarantined.
    expect(isMacOsQuarantined('codex', opts)).toBe(true);
    expect(readQuarantineAttr).toHaveBeenCalledTimes(1);

    // Same (ino, ctimeMs) hits cache without re-reading xattr.
    expect(isMacOsQuarantined('codex', opts)).toBe(true);
    expect(readQuarantineAttr).toHaveBeenCalledTimes(1);

    // User approves binary in Gatekeeper: macOS sets bit 0x0040 and bumps ctimeMs.
    attr = '01c1;6afc1ba0;;UUID';
    ctimeMs += 1_000;
    expect(isMacOsQuarantined('codex', opts)).toBe(false);
    expect(readQuarantineAttr).toHaveBeenCalledTimes(2);

    // Binary replaced (e.g. brew upgrade) with new inode and fresh unapproved quarantine.
    attr = '0181;6afc1bb0;Homebrew\\x20Cask;UUID2';
    ino += 1;
    expect(isMacOsQuarantined('codex', opts)).toBe(true);
    expect(readQuarantineAttr).toHaveBeenCalledTimes(3);
  });

  it('fails open without pinning the cache when xattr reading throws', () => {
    const dir = makeTempDir();
    const bin = join(dir, 'codex');
    writeFileSync(bin, MACHO_64_HEADER);
    chmodSync(bin, 0o755);

    let calls = 0;
    const readQuarantineAttr = vi.fn(() => {
      calls += 1;
      if (calls === 1) throw new Error('xattr timeout');
      return '0181;6afc1ba0;;';
    });
    const opts = {
      platform: 'darwin' as const,
      env: { PATH: dir },
      readQuarantineAttr,
      stat: () => ({ ino: 42, ctimeMs: 1_000 }),
    };

    expect(isMacOsQuarantined('codex', opts)).toBe(false);
    expect(isMacOsQuarantined('codex', opts)).toBe(true);
    expect(readQuarantineAttr).toHaveBeenCalledTimes(2);
  });

  it('stops blocking a quarantined binary a sign-in ran to a clean exit, across restarts, until it changes', () => {
    const dir = makeTempDir();
    const bin = join(dir, 'codex');
    writeFileSync(bin, MACHO_64_HEADER);
    chmodSync(bin, 0o755);
    let ino = 7;
    let ctimeMs = 1_000;
    const opts = {
      platform: 'darwin' as const,
      env: { PATH: dir },
      // Homebrew Cask's flags: never approved, yet the CLI runs without a prompt.
      readQuarantineAttr: () => '0181;6afc1ba0;;SYNTHETIC-UUID',
      stat: () => ({ ino, ctimeMs }),
      ranStorePath: join(dir, 'ran.json'),
    };

    expect(isMacOsQuarantined('codex', opts)).toBe(true);
    noteMacOsExecutableRan('codex', opts);
    expect(isMacOsQuarantined('codex', opts)).toBe(false);

    // A restarted server reads it back from disk.
    clearMacOsQuarantineCache();
    expect(isMacOsQuarantined('codex', opts)).toBe(false);

    // An upgrade is a different file: the guard applies again.
    ino += 1;
    ctimeMs += 1;
    expect(isMacOsQuarantined('codex', opts)).toBe(true);
  });

  it('remembers nothing outside darwin or for a missing binary', () => {
    const dir = makeTempDir();
    const ranStorePath = join(dir, 'ran.json');
    noteMacOsExecutableRan('codex', { platform: 'linux', env: { PATH: dir }, ranStorePath });
    noteMacOsExecutableRan('codex', { platform: 'darwin', env: { PATH: dir }, ranStorePath });
    expect(existsSync(ranStorePath)).toBe(false);
  });

  it('keeps host directory paths out of user-facing hints', () => {
    const hint = macOsQuarantineHint('/Users/alice/.local/bin/codex');
    expect(hint).toContain('`codex`');
    expect(hint).toContain('Gatekeeper');
    expect(hint).not.toContain('alice');
    expect(hint).not.toContain('/Users/');
  });

  it('gives a command that can be pasted when the CLI is found by name', () => {
    expect(macOsQuarantineHint('codex')).toContain('`xattr -d com.apple.quarantine "$(command -v codex)"`');
    expect(macOsQuarantineHint('/opt/tools/codex')).toContain('`xattr -d com.apple.quarantine <path to codex>`');
  });

  it.runIf(process.platform === 'darwin')(
    'reads real macOS com.apple.quarantine xattrs and invalidates on xattr updates',
    () => {
      const dir = makeTempDir();
      const bin = join(dir, 'codex');
      writeFileSync(bin, MACHO_64_HEADER);
      chmodSync(bin, 0o755);

      // No xattr yet -> not quarantined.
      expect(isMacOsQuarantined(bin)).toBe(false);

      // Attach unapproved quarantine attribute -> ctime updates, cache invalidates, returns true.
      execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0181;6afc1ba0;Homebrew\\x20Cask;TEST-UUID', bin]);
      expect(isMacOsQuarantined(bin)).toBe(true);

      // Approve attribute (bit 0x0040 set) -> ctime updates, cache invalidates, returns false.
      execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '01c1;6afc1ba0;;TEST-UUID', bin]);
      expect(isMacOsQuarantined(bin)).toBe(false);

      // Remove attribute -> still false.
      execFileSync('/usr/bin/xattr', ['-d', 'com.apple.quarantine', bin]);
      expect(isMacOsQuarantined(bin)).toBe(false);
    },
  );
});
