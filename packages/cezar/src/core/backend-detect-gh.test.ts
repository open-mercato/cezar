import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeGh } from './backend-detect.ts';

/** #2842: a wrapper that keeps the token to itself must still read as signed in. */
describe.skipIf(process.platform === 'win32')('the gh probe with CEZ_GH_BIN', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cez-gh-probe-'));
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    [0, true],
    [1, false],
  ])('asks `auth status`: exit %i reads available=%s', async (code, available) => {
    const own = mkdtempSync(join(tmpdir(), 'cez-gh-probe-'));
    const bin = join(own, 'gh-wrapper');
    writeFileSync(bin, `#!/bin/sh\n[ "$*" = "auth status" ] && exit ${code}\nexit 9\n`, { mode: 0o755 });
    vi.stubEnv('CEZ_GH_BIN', bin);
    try {
      expect((await probeGh()).available).toBe(available);
    } finally {
      rmSync(own, { recursive: true, force: true });
    }
  });
});
