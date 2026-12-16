import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const execFileMock = vi.fn();
const isMacOsQuarantinedMock = vi.fn<(executable: string) => boolean>(() => false);

vi.mock('./process-launch.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./process-launch.ts')>();
  const { promisify } = await import('node:util');
  const fake = Object.assign(
    (...args: unknown[]) => execFileMock(...args),
    {
      [promisify.custom]: (file: string, args: readonly string[]) => execFileMock(file, args),
    },
  );
  return { ...actual, execFile: fake };
});

vi.mock('./macos-quarantine.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./macos-quarantine.ts')>();
  return {
    ...actual,
    isMacOsQuarantined: (executable: string) => isMacOsQuarantinedMock(executable),
  };
});

import { detectEnvironment, invalidateEnvironment, MISSING_PROBE_TTL_MS } from './backend-detect.ts';

describe('backend-detect macOS Gatekeeper quarantine guard (#2801)', () => {
  beforeEach(() => {
    // Exercise the product path with the mocked launcher and quarantine check.
    vi.stubEnv('VITEST', undefined);
    vi.stubEnv('PATH', '');
    vi.stubEnv('CEZ_DRY_RUN', '');
    vi.stubEnv('CEZ_CODEX_BIN', 'codex');
    vi.stubEnv('CEZ_CLAUDE_BIN', 'claude');
    vi.stubEnv('CEZ_CURSOR_AGENT_BIN', 'cursor-agent');
    vi.stubEnv('CEZ_KIMI_BIN', 'kimi');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    execFileMock.mockReset();
    isMacOsQuarantinedMock.mockReset();
    isMacOsQuarantinedMock.mockReturnValue(false);
    invalidateEnvironment();
  });

  it('skips spawning --version for quarantined CLIs and reports an actionable hint', async () => {
    isMacOsQuarantinedMock.mockImplementation((executable) => executable === 'codex');
    execFileMock.mockImplementation(async (file: string) => {
      if (file === 'codex') throw new Error('quarantined codex must never be spawned');
      if (file === 'git') return { stdout: 'git version 2.45.0\n', stderr: '' };
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });

    const checks = await detectEnvironment();
    const codex = checks.find((check) => check.name === 'codex');
    const git = checks.find((check) => check.name === 'git');

    expect(codex).toEqual({
      name: 'codex',
      available: false,
      hint: expect.stringContaining('Gatekeeper'),
    });
    expect(git).toEqual({ name: 'git', available: true, version: 'git version 2.45.0' });
    expect(execFileMock.mock.calls.some(([file]) => file === 'codex')).toBe(false);
  });

  it('resumes probing codex once quarantine is cleared', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let quarantined = true;
    isMacOsQuarantinedMock.mockImplementation((executable) => quarantined && executable === 'codex');
    execFileMock.mockImplementation(async (file: string) => {
      if (file === 'codex') return { stdout: 'codex-cli 0.169.0\n', stderr: '' };
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });

    const first = await detectEnvironment();
    expect(first.find((check) => check.name === 'codex')?.available).toBe(false);
    expect(execFileMock.mock.calls.some(([file]) => file === 'codex')).toBe(false);

    quarantined = false;
    vi.setSystemTime(Date.now() + MISSING_PROBE_TTL_MS);
    const second = await detectEnvironment();
    expect(second.find((check) => check.name === 'codex')).toMatchObject({
      name: 'codex',
      available: true,
      version: 'codex-cli 0.169.0',
    });
    expect(execFileMock.mock.calls.some(([file]) => file === 'codex')).toBe(true);
  });
});
