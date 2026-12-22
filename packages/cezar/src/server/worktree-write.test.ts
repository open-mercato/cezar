import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { FILE_CONTENT_CAP, fileHash, readWorktreePath } from './git-changes.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';
import { STALE_BASE_ERROR, atomicReplace, writeWorktreeFile } from './worktree-write.ts';

/** Worktree-file editing (#530, spec 2026-07-20-worktree-file-editing): the write primitive and its route. */

let root: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cez-wwrite-'));
  outside = mkdtempSync(join(tmpdir(), 'cez-wwrite-out-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const put = (rel: string, body: string) => {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, body);
};
const hashOf = (body: string) => fileHash(Buffer.from(body));
const stray = (dir: string) => readdirSync(dir).filter((n) => n.includes('.cez-tmp-'));

describe('readWorktreePath — editing fields', () => {
  it('returns the byte hash, utf8 flag and absolute target; lossy content for non-UTF-8', async () => {
    put('a.txt', 'héllo\n');
    const ok = await readWorktreePath(root, 'a.txt');
    expect(ok).toMatchObject({ kind: 'file', utf8: true, hash: hashOf('héllo\n'), abs: join(root, 'a.txt'), content: 'héllo\n' });
    writeFileSync(join(root, 'latin.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9])); // "café" in latin-1: no NUL, invalid UTF-8
    const bad = await readWorktreePath(root, 'latin.txt');
    expect(bad).toMatchObject({ kind: 'file', utf8: false, binary: false });
    expect((bad as { content: string }).content).toContain('\uFFFD');
  });

  it('omits hash for binary and too-large files', async () => {
    writeFileSync(join(root, 'b.bin'), Buffer.from([1, 0, 2]));
    expect(await readWorktreePath(root, 'b.bin')).not.toHaveProperty('hash');
    put('big.txt', 'x'.repeat(50));
    expect(await readWorktreePath(root, 'big.txt', 10)).not.toHaveProperty('hash');
  });
});

describe('writeWorktreeFile', () => {
  it('writes, returns the new hash, keeps the mode and leaves no tmp file', async () => {
    put('src/a.ts', 'one\n');
    chmodSync(join(root, 'src/a.ts'), 0o755);
    const out = await writeWorktreeFile(root, 'src/a.ts', 'two\r\n', hashOf('one\n'));
    expect(out).toEqual({ ok: true, path: 'src/a.ts', size: 5, hash: hashOf('two\r\n'), baseHash: hashOf('one\n') });
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe('two\r\n'); // verbatim, no normalization
    expect(statSync(join(root, 'src/a.ts')).mode & 0o777).toBe(0o755);
    expect(stray(join(root, 'src'))).toEqual([]);
  });

  it('allows empty content', async () => {
    put('a.txt', 'x');
    expect((await writeWorktreeFile(root, 'a.txt', '', hashOf('x'))).ok).toBe(true);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('');
  });

  it('refuses a stale baseHash and leaves the file untouched', async () => {
    put('a.txt', 'agent wrote this');
    const out = await writeWorktreeFile(root, 'a.txt', 'mine', hashOf('what I opened'));
    expect(out).toEqual({ ok: false, error: STALE_BASE_ERROR });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('agent wrote this');
    expect(stray(root)).toEqual([]);
  });

  it('refuses when the file changes between the check and the rename', async () => {
    put('a.txt', 'one');
    const racing = await atomicReplace(join(root, 'a.txt'), Buffer.from('two'), 0o644, async () => STALE_BASE_ERROR);
    expect(racing).toEqual({ ok: false, error: STALE_BASE_ERROR });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('one');
    expect(stray(root)).toEqual([]);
  });

  it('refuses traversal, absolute paths and NUL', async () => {
    writeFileSync(join(outside, 'victim.txt'), 'safe');
    for (const rel of ['../x', `../${outside.split('/').pop()}/victim.txt`, outside + '/victim.txt', 'a\0b']) {
      const out = await writeWorktreeFile(root, rel, 'pwned', hashOf('safe'));
      expect(out.ok).toBe(false);
    }
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('safe');
  });

  it('refuses a symlink target and a symlinked parent directory, writing nothing outside', async () => {
    writeFileSync(join(outside, 'victim.txt'), 'safe');
    symlinkSync(join(outside, 'victim.txt'), join(root, 'link.txt'));
    symlinkSync(outside, join(root, 'linkdir'));
    expect((await writeWorktreeFile(root, 'link.txt', 'pwned', hashOf('safe'))).ok).toBe(false);
    expect((await writeWorktreeFile(root, 'linkdir/victim.txt', 'pwned', hashOf('safe'))).ok).toBe(false);
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('safe');
    expect(readdirSync(outside)).toEqual(['victim.txt']);
  });

  it('refuses .git and node_modules at ANY depth — which the resolver itself still reads', async () => {
    for (const rel of ['.git/config', 'sub/.git/config', 'sub/.git/hooks/pre-commit', 'node_modules/x/index.js', 'web/app/node_modules/x/index.js']) {
      put(rel, 'original');
      const out = await writeWorktreeFile(root, rel, 'pwned', hashOf('original'));
      expect(out.ok, rel).toBe(false);
      expect(readFileSync(join(root, rel), 'utf8')).toBe('original');
    }
    // Why the write has its own rule: the read allows a nested .git.
    expect((await readWorktreePath(root, 'sub/.git/config')).kind).toBe('file');
  });

  it('refuses a directory, a missing path (no creation), binary, non-UTF-8 and over-cap targets', async () => {
    mkdirSync(join(root, 'dir'));
    expect((await writeWorktreeFile(root, 'dir', 'x', hashOf(''))).ok).toBe(false);
    expect((await writeWorktreeFile(root, 'new.txt', 'x', hashOf(''))).ok).toBe(false);
    expect(readdirSync(root).includes('new.txt')).toBe(false);
    writeFileSync(join(root, 'b.bin'), Buffer.from([1, 0, 2]));
    expect((await writeWorktreeFile(root, 'b.bin', 'x', fileHash(Buffer.from([1, 0, 2])))).ok).toBe(false);
    const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
    writeFileSync(join(root, 'latin.txt'), latin);
    expect((await writeWorktreeFile(root, 'latin.txt', 'x', fileHash(latin))).ok).toBe(false);
    expect(readFileSync(join(root, 'latin.txt'))).toEqual(latin);
    put('a.txt', 'x');
    const big = await writeWorktreeFile(root, 'a.txt', 'y'.repeat(FILE_CONTENT_CAP + 1), hashOf('x'));
    expect(big.ok).toBe(false);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('x');
  });
});

describe('atomicReplace', () => {
  it('renaming onto a symlink replaces the link rather than following it', async () => {
    writeFileSync(join(outside, 'victim.txt'), 'safe');
    symlinkSync(join(outside, 'victim.txt'), join(root, 'a.txt'));
    expect((await atomicReplace(join(root, 'a.txt'), Buffer.from('new'), 0o644)).ok).toBe(true);
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('safe');
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('new');
  });
});

describe('PUT /api/v1/runs/:id/files', () => {
  let store: RunStore;
  let app: Hono;
  let runId: string;

  beforeEach(() => {
    store = RunStore.open(join(root, '.ai-data'));
    app = createApp({ repoRoot: root, store, manager: {} as unknown as RunManager, version: '0.0.0-test' });
    put('src/a.ts', 'one\n');
    const run = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] });
    store.updateRun(run.id, { worktreePath: root });
    runId = run.id;
  });
  afterEach(() => {
    store.flush();
    delete process.env.CEZ_NO_FILE_EDIT;
    delete process.env.CEZ_REMOTE;
  });

  const send = (path: string, body: unknown) =>
    apiRequest(app, `/api/v1/runs/${runId}/files?path=${encodeURIComponent(path)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

  it('GET carries hash/editable; PUT with that hash writes, returns the new token and records a metadata-only event', async () => {
    const got = (await (await apiRequest(app, `/api/v1/runs/${runId}/files?path=src%2Fa.ts`)).json()) as { hash: string; editable: boolean };
    expect(got).toMatchObject({ hash: hashOf('one\n'), editable: true });
    const res = await send('src/a.ts', { content: 'two\n', baseHash: got.hash });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ path: 'src/a.ts', size: 4, hash: hashOf('two\n') });
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe('two\n');
    const event = store.readEvents(runId).find((e) => e.type === 'file-edited');
    expect(event).toMatchObject({ path: 'src/a.ts', baseHash: hashOf('one\n'), hash: hashOf('two\n'), size: 4 });
    expect(event).not.toHaveProperty('content');
  });

  it('GET reports a non-editable file with its reason', async () => {
    writeFileSync(join(root, 'latin.txt'), Buffer.from([0x63, 0xe9]));
    const got = (await (await apiRequest(app, `/api/v1/runs/${runId}/files?path=latin.txt`)).json()) as { editable: boolean; editableReason: string };
    expect(got).toMatchObject({ editable: false, editableReason: 'not valid UTF-8' });
  });

  it('409s a stale baseHash and writes no event', async () => {
    const res = await send('src/a.ts', { content: 'two\n', baseHash: hashOf('old') });
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe(STALE_BASE_ERROR);
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe('one\n');
    expect(store.readEvents(runId).some((e) => e.type === 'file-edited')).toBe(false);
  });

  it('409s traversal, .git and a missing file; 400s a body without baseHash; 404s an unknown run', async () => {
    expect((await send('../x', { content: 'x', baseHash: hashOf('') })).status).toBe(409);
    put('sub/.git/config', 'c');
    expect((await send('sub/.git/config', { content: 'x', baseHash: hashOf('c') })).status).toBe(409);
    expect((await send('nope.txt', { content: 'x', baseHash: hashOf('') })).status).toBe(409);
    expect((await send('src/a.ts', { content: 'x' })).status).toBe(400);
    const unknown = await apiRequest(app, '/api/v1/runs/nope/files?path=a', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '', baseHash: 'h' }),
    });
    expect(unknown.status).toBe(404);
  });

  it('409s for an otherwise valid request under hosted mode and under the kill switch', async () => {
    const body = { content: 'two\n', baseHash: hashOf('one\n') };
    process.env.CEZ_REMOTE = '1';
    const hosted = await send('src/a.ts', body);
    expect(hosted.status).toBe(409);
    expect(await errorOf(hosted)).toMatch(/hosted mode/);
    delete process.env.CEZ_REMOTE;
    process.env.CEZ_NO_FILE_EDIT = '1';
    const killed = await send('src/a.ts', body);
    expect(killed.status).toBe(409);
    expect(await errorOf(killed)).toMatch(/CEZ_NO_FILE_EDIT/);
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe('one\n');
    delete process.env.CEZ_NO_FILE_EDIT;
    expect((await send('src/a.ts', body)).status).toBe(200);
  });

  it('409s a run with no worktree', async () => {
    const bare = store.createRun({ title: 't', workflow: 'w', task: 't', worktree: false, steps: [] });
    const res = await apiRequest(app, `/api/v1/runs/${bare.id}/files?path=src%2Fa.ts`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'x', baseHash: hashOf('one\n') }),
    });
    expect(res.status).toBe(409);
  });
});
