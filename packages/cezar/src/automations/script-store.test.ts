import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  adoptPrepareScripts,
  attachStoreRemote,
  findScriptCopies,
  prepareScriptRefs,
  readStoreFile,
  runsProjectScript,
  scriptsDir,
  settledPush,
  storeFileAt,
  storeFiles,
  storeGitStatus,
  storeHistory,
  writeStoreFile,
} from './script-store.ts';
import { changedPin, pinPrepare } from './prepare.ts';

const you = { kind: 'you' as const, label: 'you' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'cez-scripts-'));
  rmSync(scriptsDir(), { recursive: true, force: true });
});
afterEach(async () => {
  await settledPush();
  rmSync(scratch, { recursive: true, force: true });
  rmSync(scriptsDir(), { recursive: true, force: true });
});

function project(): string {
  const root = join(scratch, 'repo');
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'README.md'), 'demo\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  return root;
}

describe('routine scripts store', () => {
  it('commits each write with its author and keeps the history and the previous version', async () => {
    const first = await writeStoreFile('demo/check.sh', 'echo one\n', you);
    expect(first).toMatch(/^[0-9a-f]{40}$/);
    expect(await writeStoreFile('demo/check.sh', 'echo one\n', you)).toBeUndefined();
    await writeStoreFile('demo/check.sh', 'echo two\n', { kind: 'manager', label: 'manager demo' }, 'Tighten the check');
    const history = await storeHistory('demo/check.sh');
    expect(history.map((c) => [c.message, c.author.kind])).toEqual([['Tighten the check', 'manager'], ['Add check.sh', 'you']]);
    expect(await storeFileAt('demo/check.sh', history[0]!.sha)).toEqual({ content: 'echo two\n', previous: 'echo one\n' });
    expect((await storeFiles()).map((f) => [f.path, f.lastCommit?.message])).toEqual([['demo/check.sh', 'Tighten the check']]);
  });

  it('refuses paths outside a project folder', async () => {
    await expect(writeStoreFile('../escape.sh', 'x', you)).rejects.toThrow();
    await expect(writeStoreFile('demo/.git/config', 'x', you)).rejects.toThrow();
    await expect(writeStoreFile('flat.sh', 'x', you)).rejects.toThrow();
  });

  it('moves a project script into the store and rewrites the command', async () => {
    const root = project();
    mkdirSync(join(root, '.ai', 'cezar', 'scripts'), { recursive: true });
    writeFileSync(join(root, '.ai', 'cezar', 'scripts', 'gate.sh'), 'exit 0\n');
    const prepare = { run: 'bash .ai/cezar/scripts/gate.sh --quiet' };
    expect(runsProjectScript(prepare.run, root)).toBe(true);
    const adopted = await adoptPrepareScripts(prepare, { root, project: 'demo', author: you });
    expect(adopted).toMatchObject({ moved: ['demo/gate.sh'], missing: [] });
    expect(adopted.prepare.run).toBe('bash "$CEZ_SCRIPTS_DIR/demo/gate.sh" --quiet');
    expect(readStoreFile('demo/gate.sh')?.toString()).toBe('exit 0\n');
    expect(runsProjectScript(adopted.prepare.run, root)).toBe(false);
    expect(prepareScriptRefs(adopted.prepare.run, root)).toEqual([{ kind: 'store', path: 'demo/gate.sh', exists: true }]);
  });

  it('restores a missing script from a task worktree, then from a branch', async () => {
    const root = project();
    const inner = '.ai/cezar/scripts/gate.sh';
    const worktree = join(root, '.ai', 'cezar', 'worktrees', 'task-1', '.ai', 'cezar', 'scripts');
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, 'gate.sh'), 'echo from worktree\n');
    git(root, 'checkout', '-q', '-b', 'cez/task-2');
    mkdirSync(join(root, '.ai', 'cezar', 'scripts'), { recursive: true });
    writeFileSync(join(root, inner), 'echo from branch\n');
    git(root, 'add', '-f', inner);
    git(root, 'commit', '-q', '-m', 'add gate');
    git(root, 'checkout', '-q', 'main');
    expect(existsSync(join(root, inner))).toBe(false);

    const copies = await findScriptCopies(root, inner);
    expect(copies.map((c) => [c.source, c.ref, c.content])).toEqual([
      ['worktree', 'task-1', 'echo from worktree\n'],
      ['branch', 'cez/task-2', 'echo from branch\n'],
    ]);
    expect(prepareScriptRefs(`bash ${inner}`, root)).toEqual([{ kind: 'project', path: inner, exists: false }]);

    const fromBranch = await adoptPrepareScripts({ run: `bash ${inner}` }, { root, project: 'demo', author: you, copy: copies[1]! });
    expect(readStoreFile(fromBranch.moved[0]!)?.toString()).toBe('echo from branch\n');
  });

  it('reports a missing script with no copy and leaves the command alone', async () => {
    const root = project();
    const adopted = await adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/none.sh' }, { root, project: 'demo', author: you });
    expect(adopted).toEqual({ prepare: { run: 'bash .ai/cezar/scripts/none.sh' }, moved: [], missing: ['.ai/cezar/scripts/none.sh'] });
  });

  it('pins a stored script and sees a change to it', async () => {
    const root = project();
    await writeStoreFile('demo/gate.sh', 'exit 0\n', you);
    const pinned = await pinPrepare({ run: 'bash "$CEZ_SCRIPTS_DIR/demo/gate.sh"' }, root);
    expect(pinned.pins).toEqual([{ path: '~scripts/demo/gate.sh', sha256: expect.any(String) }]);
    expect(changedPin(pinned, root)).toBeUndefined();
    await writeStoreFile('demo/gate.sh', 'exit 1\n', { kind: 'task', label: 'task demo' });
    expect(changedPin(pinned, root)).toMatchObject({ path: '~scripts/demo/gate.sh', approvedSha256: pinned.pins![0]!.sha256 });
  });

  it('attaches a local folder, pushes each commit to its branch and reports what is unpushed', async () => {
    const target = join(scratch, 'backup');
    mkdirSync(target);
    git(target, 'init', '-q', '-b', 'main');
    await writeStoreFile('demo/gate.sh', 'exit 0\n', you);
    expect(await attachStoreRemote({ kind: 'local', target })).toEqual({ ok: true });
    expect(git(target, 'show', 'cezar-scripts:demo/gate.sh')).toBe('exit 0\n');

    await writeStoreFile('tests/gate.test.sh', 'bash demo/gate.sh\n', you);
    await settledPush();
    expect(git(target, 'show', 'cezar-scripts:tests/gate.test.sh')).toBe('bash demo/gate.sh\n');
    expect(await storeGitStatus()).toMatchObject({ kind: 'local', branch: 'cezar-scripts', autoPush: true, ahead: 0, behind: 0, unpushed: [] });
  });

  it('refuses a folder that is not a repository and an option-like address', async () => {
    expect(await attachStoreRemote({ kind: 'local', target: scratch })).toMatchObject({ ok: false });
    expect(await attachStoreRemote({ kind: 'remote', target: '--upload-pack=x' })).toMatchObject({ ok: false });
    expect(readFileSync(join(scriptsDir(), '.git', 'config'), 'utf8')).not.toContain('[remote');
  });
});
