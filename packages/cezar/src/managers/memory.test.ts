import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MANAGER_MEMORY_LIMITS, putManagerMemoryInputSchema } from '@open-mercato/cezar-contract';
import { claudeAutoMemory, memoryBytes, memoryCompaction, readMemory, removeMemoryEntry, renderMemory, setMemoryEntry, writeMemory, type MemoryFile } from './memory.ts';

const AT = '2026-11-21T08:00:00.000Z';

describe('manager memory', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cez-memory-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const set = (file: MemoryFile, key: string, text: string) => setMemoryEntry(file, key, { kind: 'feedback', text }, AT, 'user');

  it('replaces by key and keeps the order', () => {
    const one = set({ entries: [] }, 'a', 'Open full PRs') as MemoryFile;
    const two = set(one, 'b', 'HTML design first') as MemoryFile;
    const three = set(two, 'a', 'Open full PRs, never drafts') as MemoryFile;
    expect(three.entries.map((entry) => [entry.key, entry.text])).toEqual([['a', 'Open full PRs, never drafts'], ['b', 'HTML design first']]);
  });

  it('refuses a near-duplicate under another key, naming the key', () => {
    const one = set({ entries: [] }, 'a', 'Open full PRs.') as MemoryFile;
    expect(set(one, 'b', 'open FULL prs')).toEqual({ error: 'memory "a" already says this: replace that key instead', status: 409 });
  });

  it('refuses a write past the budget and names the longest entries', () => {
    let file: MemoryFile = { entries: [] };
    for (let i = 0; i < MANAGER_MEMORY_LIMITS.entries; i++) file = set(file, `k${i}`, `fact number ${i}`) as MemoryFile;
    const refused = set(file, 'one-more', 'past the budget');
    expect(refused).toMatchObject({ status: 409 });
    expect('error' in refused && refused.error).toContain('Longest rules: k10');
    expect(memoryBytes(file.entries)).toBeLessThanOrEqual(MANAGER_MEMORY_LIMITS.bytes);
    expect(file.entries).toHaveLength(40);
  });

  it('reviews existing rules by source and formatted length without exposing why or instruction text', () => {
    let file: MemoryFile = { entries: [] };
    file = setMemoryEntry(file, 'weekly', { kind: 'feedback', text: 'Write reports every week', why: 'Fixture reason' }, AT, 'user') as MemoryFile;
    file = set(file, 'unicode', '字'.repeat(30)) as MemoryFile;
    const review = memoryCompaction(file, [{ label: 'Goal scope', text: 'Write reports every week. Fixture scope detail.' }]);
    expect(review.duplicates).toEqual([{ source: 'Goal scope', keys: ['weekly'] }]);
    expect(review.longest.map(({ key }) => key)).toEqual(['unicode', 'weekly']);
    expect(review.entries[0]).toEqual({ key: 'weekly', kind: 'feedback', text: 'Write reports every week' });
    expect(JSON.stringify(review)).not.toContain('Fixture scope detail');
    expect(JSON.stringify(review)).not.toContain('Fixture reason');
    expect(file.entries[0]?.why).toBe('Fixture reason');
    const shortened = set(file, 'weekly', 'Write weekly reports') as MemoryFile;
    expect(shortened.entries[0]?.why).toBe('Fixture reason');
  });

  it('counts UTF-8 bytes of the rendered rules at the 6,144-byte boundary, excluding why', () => {
    let file: MemoryFile = { entries: [] };
    // Nine 615-byte lines, a 600-byte last line, and nine line breaks.
    for (let i = 0; i < 9; i++) file = set(file, `k${i}`, `${i}${'界'.repeat(199)}`) as MemoryFile;
    const text = `9${'界'.repeat(194)}`;
    const why = '理'.repeat(600);
    const result = setMemoryEntry(file, 'k9', { kind: 'feedback', text, why }, AT, 'user');
    if ('error' in result) throw new Error(result.error);
    expect(result.entries.at(-1)?.why).toBe(why);
    expect(memoryBytes(result.entries)).toBe(6144);
    expect(set(result, 'k9', `${text}x`)).toMatchObject({ status: 409 });
  });

  it('removes, and answers 404 for an unknown key', () => {
    const one = set({ entries: [] }, 'a', 'x') as MemoryFile;
    expect(removeMemoryEntry(one, 'a')).toEqual({ entries: [] });
    expect(removeMemoryEntry(one, 'z')).toMatchObject({ status: 404 });
  });

  it('round-trips the file, drops a bad entry and keeps the rest', () => {
    writeMemory(dir, { entries: [{ key: 'a', kind: 'pointer', text: 'tracking #2363', updatedAt: AT, source: 'user' }], imported: { at: AT, count: 0 } });
    expect(readMemory(dir)?.entries).toHaveLength(1);
    writeFileSync(join(dir, 'memory.json'), JSON.stringify({ entries: [{ key: 'BAD KEY' }, { key: 'b', kind: 'decision', text: 'ok', updatedAt: AT, source: 'user' }] }));
    expect(readMemory(dir)?.entries.map((entry) => entry.key)).toEqual(['b']);
    expect(readMemory(join(dir, 'missing'))).toBeUndefined();
  });

  it('keeps previously stored entries and their full why notes without a migration', () => {
    const old: MemoryFile = { entries: [
      { key: 'a', kind: 'decision', text: 'Use UTC dates', why: 'r'.repeat(200), updatedAt: AT, source: 'user' },
      { key: 'b', kind: 'pointer', text: 'Read the offline guide', why: 'Has setup steps', updatedAt: '2026-11-20T08:00:00.000Z', source: 'import' },
    ], imported: { at: AT, count: 1 } };
    const path = join(dir, 'memory.json');
    const original = JSON.stringify(old);
    writeFileSync(path, original);
    expect(readMemory(dir)).toEqual(old);
    expect(readFileSync(path, 'utf8')).toBe(original);
    const updated = set(readMemory(dir)!, 'c', 'Keep examples short') as MemoryFile;
    writeMemory(dir, updated);
    expect(readMemory(dir)?.entries.slice(0, 2)).toEqual(old.entries);
  });

  it('accepts and stores a 600-character why and refuses a longer new note', () => {
    const why = '理'.repeat(600);
    const input = putManagerMemoryInputSchema.parse({ kind: 'feedback', text: 'Use UTC dates', why, source: 'manager' });
    expect(putManagerMemoryInputSchema.safeParse({ ...input, why: `${why}r` }).success).toBe(false);
    const file = setMemoryEntry({ entries: [] }, 'a', input, AT, input.source) as MemoryFile;
    writeMemory(dir, file);
    expect(readMemory(dir)?.entries[0]?.why).toBe(why);
  });

  it('renders only the rule fields under the existing heading, and nothing when empty', () => {
    expect(renderMemory([])).toBe('');
    expect(renderMemory([{ key: 'a', kind: 'feedback', text: 'Full PRs', why: 'drafts stall', updatedAt: AT, source: 'user' }]))
      .toBe('What the user asked you to remember (your memory; keep it current with `cez-manager memory`):\n- Full PRs [feedback: a]');
  });

  it('imports Claude Code’s auto-memory files, MEMORY.md excluded', () => {
    const workdir = '/Users/someone/.cezar/managers/m1/workdir';
    const memoryDir = join(dir, 'projects', workdir.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
    mkdirSync(memoryDir, { recursive: true });
    const longWhy = 'r'.repeat(601);
    writeFileSync(join(memoryDir, 'MEMORY.md'), '- [Full PRs](full-prs.md)\n');
    writeFileSync(join(memoryDir, 'full-prs.md'), '---\nname: full-prs\ndescription: "Open full PRs, not drafts"\nmetadata:\n  type: feedback\n---\n\nBody.\n**Why:** reviews start sooner.\n');
    writeFileSync(join(memoryDir, 'stack.md'), `---\nname: Mobile stack\ndescription: fixes go into the owning PR\ntype: project\n---\n\n**Why:** ${longWhy}\n`);
    expect(claudeAutoMemory(workdir, dir, AT)).toEqual([
      { key: 'full-prs', kind: 'feedback', text: 'Open full PRs, not drafts', why: 'reviews start sooner.', updatedAt: AT, source: 'import' },
      { key: 'mobile-stack', kind: 'pointer', text: 'fixes go into the owning PR', why: `${longWhy.slice(0, 599)}…`, updatedAt: AT, source: 'import' },
    ]);
    expect(claudeAutoMemory('/nowhere', dir, AT)).toEqual([]);
  });
});
