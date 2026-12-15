import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { worktreeFileChanges } from '../git-worktree.ts';
import type { RunRecord } from '../runs/store.ts';
import { taskAssets, taskMessages, taskReadDirs } from './task-reads.ts';

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'cez-task-reads-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });

describe('task reads', () => {
  it('task log keeps the newest matching messages, oldest first, trimmed', () => {
    const dataDir = temp();
    mkdirSync(join(dataDir, 'runs'));
    const lines = [
      { type: 'user-message', text: 'Add two scenarios', ts: 't0' },
      { type: 'tool-call', name: 'Read' },
      { type: 'text', text: 'Added Ready', ts: 't1' },
      { type: 'text', text: `Start ${'x'.repeat(3_000)} final answer`, ts: 't2' },
      { type: 'text', text: 'Added Blocked scenario', ts: 't3' },
    ];
    writeFileSync(join(dataDir, 'runs', 'r1.ndjson'), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
    const all = taskMessages(dataDir, 'r1');
    expect(all.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'assistant', 'assistant']);
    expect(all.messages[2]).toMatchObject({ truncated: true });
    expect(all.messages[2]!.text.length).toBeLessThan(1_600);
    // An assistant message keeps its conclusion, and a short head for context.
    expect(all.messages[2]!.text.startsWith('Start ')).toBe(true);
    expect(all.messages[2]!.text.endsWith(' final answer')).toBe(true);
    const grep = taskMessages(dataDir, 'r1', { grep: 'SCENARIO', limit: 1 });
    expect(grep).toEqual({ runId: 'r1', messages: [{ role: 'assistant', text: 'Added Blocked scenario', at: 't3' }], omitted: 1 });
    expect(taskMessages(dataDir, 'missing')).toEqual({ runId: 'missing', messages: [] });
  });

  it('task assets carry an absolute path to Read', async () => {
    const dataDir = temp();
    const dir = join(dataDir, 'artifacts', 'r1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'design.html'), '<title>Synthetic page</title><p>hi</p>');
    const assets = await taskAssets(dataDir, 'r1');
    expect(assets).toEqual([expect.objectContaining({ name: 'design.html', kind: 'html', title: 'Synthetic page', path: join(dir, 'design.html') })]);
    expect(await taskAssets(dataDir, 'none')).toEqual([]);
  });

  it('read dirs add task worktrees and assets only when they live outside the project root', () => {
    const root = temp();
    const outside = temp();
    mkdirSync(join(root, '.ai', 'cezar', 'worktrees'), { recursive: true });
    const tree = join(outside, 'tree');
    mkdirSync(tree);
    const runs = () => [{ id: 'r1', worktreePath: join(root, '.ai', 'cezar', 'worktrees', 'r1') }, { id: 'r2', worktreePath: tree }, { id: 'r3', worktreePath: join(outside, 'gone') }] as RunRecord[];
    expect(taskReadDirs({ root, runs })).toEqual([tree]);
    const dataDir = join(outside, 'data');
    mkdirSync(join(dataDir, 'artifacts'), { recursive: true });
    expect(taskReadDirs({ root, dataDir, runs })).toEqual([join(dataDir, 'artifacts'), tree]);
  });

  it('changed files cover committed, uncommitted and untracked work without touching the index', async () => {
    const repo = temp();
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'kept.txt'), 'one\n');
    writeFileSync(join(repo, 'edited.txt'), 'one\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'checkout', '-qb', 'cez/task');
    writeFileSync(join(repo, 'committed.txt'), 'new\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'work');
    writeFileSync(join(repo, 'edited.txt'), 'two\n');
    writeFileSync(join(repo, 'untracked.txt'), 'draft\n');
    const changes = await worktreeFileChanges(repo, 'main', { taskBranch: 'cez/task' });
    expect(changes?.files).toEqual([
      { path: 'committed.txt', status: 'A' },
      { path: 'edited.txt', status: 'M' },
      { path: 'untracked.txt', status: '?' },
    ]);
    expect(changes?.head).toMatch(/^[0-9a-f]{40}$/);
    expect(git(repo, 'status', '--porcelain')).toContain('?? untracked.txt');
  });
});
