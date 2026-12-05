import { constants } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const control = vi.hoisted(() => ({
  path: '', replacement: '', replaceOnOpen: 0, deleteOnOpen: 0, opens: 0, closes: 0, failOpenOn: 0, failStat: false, failReadOnOpen: 0,
  appendAfterStat: '',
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
        if (control.failStat) return Promise.reject(new Error('metadata failed'));
        return originalStat(...statArgs).then(async info => {
          const append = control.appendAfterStat;
          control.appendAfterStat = '';
          if (append) await fs.appendFile(control.path, append);
          return control.nonRegular ? Object.assign(info, { isFile: () => false }) : info;
        });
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

import { decodeLiveCursor, readRunHistoryPage } from './event-history.ts';

let dir = '';
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  Object.assign(control, { path: '', replacement: '', replaceOnOpen: 0, deleteOnOpen: 0, opens: 0, closes: 0, failOpenOn: 0, failStat: false, failReadOnOpen: 0, appendAfterStat: '' });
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
  it.each(['newest', 'newer'] as const)('keeps %s page events and resume metadata at one size', async direction => {
    await setup();
    const firstEvent = { seq: 1, ts: 'x', type: 'note', message: 'old' };
    const initialSize = Buffer.byteLength(JSON.stringify(firstEvent) + '\n');
    control.appendAfterStat = JSON.stringify({ ...firstEvent, seq: 2, message: 'appended' }) + '\n';
    const cursor = direction === 'newer'
      ? Buffer.from(JSON.stringify({ v: 1, kind: 'page', direction, fileSize: 0, boundarySeq: 0 })).toString('base64url')
      : undefined;

    const page = await readRunHistoryPage(control.path, cursor);

    expect(page.events).toEqual([firstEvent]);
    expect(page.asOfSeq).toBe(1);
    expect(decodeLiveCursor(page.liveCursor)).toMatchObject({ offset: initialSize, boundarySeq: 1 });
    expect(control.opens).toBe(1);
  });
  it('sizes the opened replacement and returns its cursor', async () => {
    await setup();
    const replacement = { seq: 99, ts: 'x', type: 'note', message: 'replacement'.repeat(1000) };
    const contents = JSON.stringify(replacement) + '\n';
    await writeFile(control.replacement, contents);
    control.replaceOnOpen = 1;

    const page = await readRunHistoryPage(control.path);

    expect(page.events).toEqual([replacement]);
    expect(page.asOfSeq).toBe(99);
    expect(decodeLiveCursor(page.liveCursor)).toMatchObject({
      offset: Buffer.byteLength(contents),
      boundarySeq: 99,
    });
    expect(control.opens).toBe(1);
    expect(control.closes).toBe(1);
  });

  it('returns an empty page when the path disappears before opening', async () => {
    await setup();
    control.deleteOnOpen = 1;
    expect((await readRunHistoryPage(control.path)).events).toEqual([]);
    expect(control.closes).toBe(0);
  });

  it('surfaces an unexpected open error', async () => {
    await setup();
    control.failOpenOn = 1;
    await expect(readRunHistoryPage(control.path)).rejects.toMatchObject({ code: 'EMFILE' });
    expect(control.closes).toBe(0);
  });

  it('closes the descriptor for an empty history', async () => {
    await setup();
    await writeFile(control.path, '');
    expect((await readRunHistoryPage(control.path)).events).toEqual([]);
    expect(control.opens).toBe(1);
    expect(control.closes).toBe(1);
  });

  it('opens the descriptor in nonblocking mode', async () => {
    await setup();
    await readRunHistoryPage(control.path);
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
    expect(control.openFlags).toEqual([flags]);
  });

  it('ignores non-regular descriptors and closes them', async () => {
    await setup();
    control.nonRegular = true;
    control.failReadOnOpen = 1;
    const page = await readRunHistoryPage(control.path);
    expect(page.asOfSeq).toBe(0);
    expect(page.events).toEqual([]);
    expect(control.opens).toBe(1);
    expect(control.closes).toBe(1);
  });

  it('closes the descriptor when metadata fails', async () => {
    await setup();
    control.failStat = true;
    await expect(readRunHistoryPage(control.path)).rejects.toThrow('metadata failed');
    expect(control.closes).toBe(1);
  });

  it('closes the descriptor when reading fails', async () => {
    await setup();
    control.failReadOnOpen = 1;
    await expect(readRunHistoryPage(control.path)).rejects.toThrow('read failed');
    expect(control.opens).toBe(1);
    expect(control.closes).toBe(1);
  });

  it('preserves an empty response for a missing history', async () => {
    await setup();
    await rm(control.path);
    expect((await readRunHistoryPage(control.path)).events).toEqual([]);
  });
});
