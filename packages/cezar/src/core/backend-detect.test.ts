import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every probe spawns through execFile; count the spawns instead of running real CLIs.
const spawns = vi.hoisted(() => ({ calls: [] as Array<{ file: string; args: string[] }>, fail: new Set<string>() }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: (file: string, args: string[], _opts: unknown, cb: (err: Error | null, out?: { stdout: string; stderr: string }) => void) => {
      spawns.calls.push({ file, args });
      if (file.includes('fake-pi') && !spawns.fail.has('pi')) cb(null, { stdout: '1.2.3\n', stderr: '' });
      else if (file === 'gh') cb(null, { stdout: 'token\n', stderr: '' });
      else cb(new Error('ENOENT'));
    },
  };
});

const { AGENT_VERSION_TTL_MS, detectEnvironment, invalidateEnvironment } = await import('./backend-detect.ts');

const PI = '/fake-pi/bin/pi';
const piSpawns = () => spawns.calls.filter((call) => call.file.includes('fake-pi')).length;
const ghSpawns = () => spawns.calls.filter((call) => call.file === 'gh').length;
const pi = async () => (await detectEnvironment()).find((check) => check.name === 'pi');

describe('detectEnvironment reuses agent CLI --version answers', () => {
  const saved = { bin: process.env.CEZ_PI_BIN, dry: process.env.CEZ_DRY_RUN };
  beforeEach(() => {
    delete process.env.CEZ_DRY_RUN;
    process.env.CEZ_PI_BIN = PI;
    spawns.calls.length = 0;
    spawns.fail.clear();
    invalidateEnvironment();
  });
  afterEach(() => {
    vi.useRealTimers();
    if (saved.bin === undefined) delete process.env.CEZ_PI_BIN;
    else process.env.CEZ_PI_BIN = saved.bin;
    if (saved.dry === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = saved.dry;
  });

  it('spawns an installed agent CLI once across repeated health reads', async () => {
    expect(await pi()).toMatchObject({ available: true, version: '1.2.3' });
    expect(await pi()).toMatchObject({ available: true, version: '1.2.3' });
    await Promise.all([pi(), pi()]);
    expect(piSpawns()).toBe(1);
  });

  it('still probes gh on every read, so a gh sign-in shows up on the next tick', async () => {
    await pi();
    await pi();
    expect(ghSpawns()).toBe(2);
  });

  it('never keeps a failed probe: a CLI installed from a terminal is seen on the next read', async () => {
    spawns.fail.add('pi');
    expect(await pi()).toMatchObject({ available: false });
    spawns.fail.clear();
    expect(await pi()).toMatchObject({ available: true, version: '1.2.3' });
    expect(piSpawns()).toBe(2);
  });

  it('re-probes once the answer is older than the TTL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await pi();
    vi.setSystemTime(Date.now() + AGENT_VERSION_TTL_MS + 1);
    await pi();
    expect(piSpawns()).toBe(2);
  });

  it('re-probes after invalidateEnvironment (an install or update ended)', async () => {
    await pi();
    invalidateEnvironment();
    await pi();
    expect(piSpawns()).toBe(2);
  });
});
