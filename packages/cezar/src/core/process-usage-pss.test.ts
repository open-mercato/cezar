import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const exec = vi.hoisted(() => vi.fn());
const fsRead = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFile: exec }));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  readFile: fsRead,
}));

const MIB = 1024 * 1024;
const KB_PER_MIB = 1024;

// A node parent and 20 forked children, the shape measured on a Linux host: summed RSS
// 1944 MiB, summed PSS 1213 MiB. Every process maps the same node binary and libraries,
// which RSS counts 21 times and PSS splits between them.
const ROOT = 100;
const CHILDREN = Array.from({ length: 20 }, (_, i) => 101 + i);
let rssMib: Record<number, number>;
let pssMib: Record<number, number>;
let smapsError: Record<number, string>;

function psText(): string {
  const rows = [`${ROOT} 1 ${rssMib[ROOT]! * KB_PER_MIB} 1.0`, '999 1 512000 0.0'];
  for (const pid of CHILDREN) rows.push(`${pid} ${ROOT} ${rssMib[pid]! * KB_PER_MIB} 0.5`);
  return `${rows.join('\n')}\n`;
}

function smapsRollup(pid: number): string {
  const rssKb = rssMib[pid]! * KB_PER_MIB;
  const pssKb = pssMib[pid]! * KB_PER_MIB;
  return [
    '00400000-7ffc8a1f2000 ---p 00000000 00:00 0                          [rollup]',
    `Rss:              ${rssKb} kB`,
    `Pss:              ${pssKb} kB`,
    `Pss_Anon:         ${pssKb - 4096} kB`,
    'Pss_File:            4096 kB',
    'Pss_Shmem:              0 kB',
    'Shared_Clean:      40960 kB',
    '',
  ].join('\n');
}

const smapsReads = () => fsRead.mock.calls.filter(([path]) => String(path).endsWith('/smaps_rollup')).length;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  rssMib = { [ROOT]: 104 };
  pssMib = { [ROOT]: 53 };
  for (const pid of CHILDREN) {
    rssMib[pid] = 92;
    pssMib[pid] = 58;
  }
  smapsError = {};
  exec.mockReset();
  exec.mockImplementation((_cmd, _args, _opts, cb) => cb(null, psText()));
  fsRead.mockReset();
  fsRead.mockImplementation(async (path: string) => {
    const pid = Number(/^\/proc\/(\d+)\/smaps_rollup$/.exec(String(path))?.[1]);
    const code = smapsError[pid];
    if (code) throw Object.assign(new Error(code), { code });
    if (!(pid in pssMib)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return smapsRollup(pid);
  });
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function sampledTree() {
  const usage = await import('./process-usage.ts');
  usage.registerRunProcess('a', ROOT);
  await vi.advanceTimersByTimeAsync(0);
  const sample = usage.currentUsage('a');
  expect(sample).toEqual({ cpuPct: 11, rssBytes: 1944 * MIB, procCount: 21 });
  return { usage, sample: sample! };
}

describe('the memory guard figure for a process tree', () => {
  it('judges a tree of forked node processes by its PSS, not the RSS sum', async () => {
    const { usage, sample } = await sampledTree();
    // The RSS sum (1944 MiB) is over a 1500 MiB limit; what the tree holds (1213 MiB) is not.
    expect(await usage.guardedTreeBytes('a', sample, 1500 * MIB)).toBe(1213 * MIB);
    expect(smapsReads()).toBe(21);
    usage.unregisterRunProcess('a');
  });

  it('still reports a tree whose PSS is over the limit', async () => {
    const { usage, sample } = await sampledTree();
    expect(await usage.guardedTreeBytes('a', sample, 1000 * MIB)).toBe(1213 * MIB);
    usage.unregisterRunProcess('a');
  });

  it('reads nothing while the RSS sum is under the limit', async () => {
    const { usage, sample } = await sampledTree();
    expect(await usage.guardedTreeBytes('a', sample, 2000 * MIB)).toBe(1944 * MIB);
    expect(smapsReads()).toBe(0);
    usage.unregisterRunProcess('a');
  });

  it('keeps the RSS sum off Linux', async () => {
    const { usage, sample } = await sampledTree();
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
    expect(await usage.guardedTreeBytes('a', sample, 1500 * MIB)).toBe(1944 * MIB);
    expect(smapsReads()).toBe(0);
    usage.unregisterRunProcess('a');
  });

  it('keeps the RSS sum when a process cannot be read', async () => {
    const { usage, sample } = await sampledTree();
    smapsError[CHILDREN[3]!] = 'EACCES';
    expect(await usage.guardedTreeBytes('a', sample, 1500 * MIB)).toBe(1944 * MIB);
    usage.unregisterRunProcess('a');
  });

  it('keeps the RSS sum when the kernel has no smaps_rollup', async () => {
    const { usage, sample } = await sampledTree();
    smapsError[ROOT] = 'ENOENT';
    for (const pid of CHILDREN) smapsError[pid] = 'ENOENT';
    expect(await usage.guardedTreeBytes('a', sample, 1500 * MIB)).toBe(1944 * MIB);
    usage.unregisterRunProcess('a');
  });

  it('counts a child that exited after the ps snapshot as nothing', async () => {
    const { usage, sample } = await sampledTree();
    smapsError[CHILDREN[0]!] = 'ENOENT';
    expect(await usage.guardedTreeBytes('a', sample, 1500 * MIB)).toBe((1213 - 58) * MIB);
    usage.unregisterRunProcess('a');
  });

  it('keeps the RSS sum for a run it does not sample', async () => {
    const usage = await import('./process-usage.ts');
    const sample = { cpuPct: 1, rssBytes: 200 * MIB, procCount: 3 };
    expect(await usage.guardedTreeBytes('unknown', sample, 100 * MIB)).toBe(200 * MIB);
    expect(smapsReads()).toBe(0);
  });

  it('reuses a recent reading plus any RSS growth, and reads again once that passes the limit', async () => {
    const { usage, sample } = await sampledTree();
    expect(await usage.guardedTreeBytes('a', sample, 1500 * MIB)).toBe(1213 * MIB);
    expect(smapsReads()).toBe(21);

    // The root grows by 100 MiB: the last reading plus that growth is still under the limit.
    rssMib[ROOT] = 204;
    pssMib[ROOT] = 153;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await usage.guardedTreeBytes('a', usage.currentUsage('a')!, 1500 * MIB)).toBe(1313 * MIB);
    expect(smapsReads()).toBe(21);

    // Another 300 MiB would put the estimate over the limit, so the tree is read again.
    rssMib[ROOT] = 504;
    pssMib[ROOT] = 453;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await usage.guardedTreeBytes('a', usage.currentUsage('a')!, 1500 * MIB)).toBe(1613 * MIB);
    expect(smapsReads()).toBe(42);

    // A reading older than PSS_REUSE_MS is never reused.
    pssMib[ROOT] = 153;
    await vi.advanceTimersByTimeAsync(usage.PSS_REUSE_MS);
    expect(await usage.guardedTreeBytes('a', usage.currentUsage('a')!, 2000 * MIB)).toBe(1313 * MIB);
    expect(smapsReads()).toBe(63);
    usage.unregisterRunProcess('a');
  });

  it('reads a large tree a few processes at a time', async () => {
    const { usage, sample } = await sampledTree();
    const readNow = fsRead.getMockImplementation()!;
    let open = 0;
    let mostOpen = 0;
    fsRead.mockImplementation(async (path: string) => {
      open += 1;
      mostOpen = Math.max(mostOpen, open);
      await Promise.resolve();
      open -= 1;
      return readNow(path);
    });
    expect(await usage.guardedTreeBytes('a', sample, 1500 * MIB)).toBe(1213 * MIB);
    expect(smapsReads()).toBe(21);
    expect(mostOpen).toBe(usage.PSS_READ_CONCURRENCY);
    usage.unregisterRunProcess('a');
  });

  it('shares one reading between overlapping checks', async () => {
    const { usage, sample } = await sampledTree();
    const both = await Promise.all([
      usage.guardedTreeBytes('a', sample, 1500 * MIB),
      usage.guardedTreeBytes('a', sample, 1500 * MIB),
    ]);
    expect(both).toEqual([1213 * MIB, 1213 * MIB]);
    expect(smapsReads()).toBe(21);
    usage.unregisterRunProcess('a');
  });
});

describe('parseSmapsRollupPssKb', () => {
  it('reads the Pss line, not Pss_Anon or SwapPss', async () => {
    const { parseSmapsRollupPssKb } = await import('./process-usage.ts');
    expect(parseSmapsRollupPssKb('Rss: 10 kB\nPss_Anon: 3 kB\nSwapPss: 1 kB\nPss:   7 kB\n')).toBe(7);
    expect(parseSmapsRollupPssKb('')).toBeNull();
  });
});
