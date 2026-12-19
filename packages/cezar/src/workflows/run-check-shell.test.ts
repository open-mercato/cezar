import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { spawnScriptMock, resolveCheckShellMock } = vi.hoisted(() => ({
  spawnScriptMock: vi.fn(),
  resolveCheckShellMock: vi.fn(() => 'bash'),
}));

vi.mock('../core/process-launch.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/process-launch.ts')>()),
  spawnScript: spawnScriptMock,
}));
vi.mock('./check-shell.ts', () => ({ resolveCheckShell: resolveCheckShellMock }));

import { spawnCheck } from './check-process.ts';

function fakeChild() {
  return Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() }),
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(),
  });
}

describe('check step shell boundary', () => {
  afterEach(() => {
    spawnScriptMock.mockReset();
    resolveCheckShellMock.mockReset();
    resolveCheckShellMock.mockReturnValue('bash');
  });

  it('spawns the resolved Windows Git Bash with the login args and cwd', () => {
    const gitBash = String.raw`C:\Program Files\Git\bin\bash.exe`;
    resolveCheckShellMock.mockReturnValue(gitBash);
    const child = fakeChild();
    spawnScriptMock.mockReturnValueOnce(child);
    const env = { PATH: 'x' };
    spawnCheck('echo ok', '/work', env, true);
    expect(spawnScriptMock).toHaveBeenCalledTimes(1);
    expect(spawnScriptMock).toHaveBeenCalledWith(gitBash, ['-lc', 'echo ok'], expect.objectContaining({ cwd: '/work', env }));
    child.emit('close', 0);
  });

  it('keeps bare bash and the untrusted-fork args where no Git Bash is selected (POSIX)', () => {
    const child = fakeChild();
    spawnScriptMock.mockReturnValueOnce(child);
    spawnCheck('echo ok', '/work', {}, false);
    expect(spawnScriptMock).toHaveBeenCalledWith('bash', ['--noprofile', '--norc', '-c', 'echo ok'], expect.objectContaining({ cwd: '/work' }));
    child.emit('close', 0);
  });
});
