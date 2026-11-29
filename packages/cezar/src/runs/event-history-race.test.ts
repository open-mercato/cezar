import { constants } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const control = vi.hoisted(() => ({
  path: '', replacement: '', replaceOnOpen: 0, deleteOnOpen: 0, opens: 0, closes: 0, failOpenOn: 0, failStat: false, failStatOnOpen: 0, failReadOnOpen: 0,
  openFlags: [] as (string | number | undefined)[], nonRegular: false,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      if (args[0] !== control.path) return fs.open(...args);
      control.opens++;
      control.openFlags.push(args[1]);
      if (control.opens === control.failOpenOn) {
        throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
      }
      if (control.opens === control.replaceOnOpen) await fs.rename(control.replacement, control.path);
      if (control.opens === control.deleteOnOpen) await fs.rm(control.path);
      const handle = await fs.open(...args);
      const opening = control.opens;
      const originalStat = handle.stat.bind(handle);
      const originalRead = handle.read.bind(handle);
      const originalClose = handle.close.bind(handle);
      handle.stat = ((...statArgs: Parameters<typeof handle.stat>) => {
        if (control.failStat || control.failStatOnOpen === opening) return Promise.reject(new Error('metadata failed'));
        return originalStat(...statArgs).then(info =>
          control.nonRegular ? Object.assign(info, { isFile: () => false }) : info,
        );
      }) as typeof handle.stat;
      handle.read = ((...readArgs: Parameters<typeof handle.read>) => {
        if (control.failReadOnOpen === opening) return Promise.reject(new Error('read failed'));
        return originalRead(...readArgs);
      }) as typeof handle.read;
      handle.close = async () => { control.closes++; return originalClose(); };
      return handle;
    },
  };
});

import { readRunHistoryPage } from './event-history.ts';

let dir = '';
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  Object.assign(control, { path: '', replacement: '', replaceOnOpen: 0, deleteOnOpen: 0, opens: 0, closes: 0, failOpenOn: 0, failStat: false, failStatOnOpen: 0, failReadOnOpen: 0 });
  control.openFlags.length = 0;
  control.nonRegular = false;
});

async function setup() {
  dir = await mkdtemp(join(tmpdir(), 'cez-history-race-'));
  control.path = join(dir, 'events.ndjson');
  control.replacement = join(dir, 'replacement.ndjson');
  await writeFile(control.path, JSON.stringify({ seq: 1, ts: 'x', type: 'note', message: 'old' }) + '\n');
}

describe('event history file identity', () => {
  for (const [reader, openIndex] of [['high-water tail', 1], ['reverse page', 2]] as const) {
    it(`sizes the opened replacement in the ${reader} reader`, async () => {
      await setup();
      const replacement = { seq: 99, ts: 'x', type: 'note', message: 'replacement'.repeat(1000) };
      await writeFile(control.replacement, JSON.stringify(replacement) + '\n');
      control.replaceOnOpen = openIndex;
      const page = await readRunHistoryPage(control.path);
      if (openIndex === 1) expect(page.asOfSeq).toBe(99);
      expect(page.events).toEqual([replacement]);
      expect(control.closes).toBe(control.opens);
    });

    it(`returns an empty page when the path disappears at ${reader} open`, async () => {
      await setup();
      control.deleteOnOpen = openIndex;
      expect((await readRunHistoryPage(control.path)).events).toEqual([]);
      expect(control.closes).toBe(openIndex - 1);
    });
  }

  it.each([1, 2])('surfaces an unexpected open error from reader %s', async opening => {
    await setup();
    control.failOpenOn = opening;
    await expect(readRunHistoryPage(control.path)).rejects.toMatchObject({ code: 'EMFILE' });
    expect(control.closes).toBe(opening - 1);
  });

  it('closes both descriptors for empty histories', async () => {
    await setup();
    await writeFile(control.path, '');
    expect((await readRunHistoryPage(control.path)).events).toEqual([]);
    expect(control.opens).toBe(2);
    expect(control.closes).toBe(2);
  });

  it('opens both history descriptors in nonblocking mode', async () => {
    await setup();
    await readRunHistoryPage(control.path);
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
    expect(control.openFlags).toEqual([flags, flags]);
  });

  it('ignores non-regular descriptors and closes them', async () => {
    await setup();
    control.nonRegular = true;
    control.failReadOnOpen = 1;
    const page = await readRunHistoryPage(control.path);
    expect(page.asOfSeq).toBe(0);
    expect(page.events).toEqual([]);
    expect(control.opens).toBe(2);
    expect(control.closes).toBe(2);
  });

  it('closes the descriptor when metadata fails', async () => {
    await setup();
    control.failStat = true;
    await expect(readRunHistoryPage(control.path)).rejects.toThrow('metadata failed');
    expect(control.closes).toBe(1);
  });

  it('closes both descriptors when reverse-page metadata fails', async () => {
    await setup();
    control.failStatOnOpen = 2;
    await expect(readRunHistoryPage(control.path)).rejects.toThrow('metadata failed');
    expect(control.opens).toBe(2);
    expect(control.closes).toBe(2);
  });

  it.each([1, 2])('closes every opened descriptor when reader %s fails to read', async opening => {
    await setup();
    control.failReadOnOpen = opening;
    await expect(readRunHistoryPage(control.path)).rejects.toThrow('read failed');
    expect(control.opens).toBe(opening);
    expect(control.closes).toBe(opening);
  });

  it('preserves an empty response for a missing history', async () => {
    await setup();
    await rm(control.path);
    expect((await readRunHistoryPage(control.path)).events).toEqual([]);
  });
});
