import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  adoptPrepareScripts,
  attachStoreRemote,
  converterScriptSource,
  credentialHelpers,
  findScriptCopies,
  prepareScriptRefs,
  readStoreFile,
  runsProjectScript,
  scriptsDir,
  scrubUrls,
  sha256,
  settledPush,
  storeFileAt,
  storeFiles,
  storeGitStatus,
  storeHelpers,
  storeHistory,
  writeStoreFile,
  writeStoreFiles,
} from './script-store.ts';
import { carryScriptPins, changedPin, pinPrepare, prepareFilesNow } from './prepare.ts';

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
    expect(await prepareScriptRefs(adopted.prepare.run, root)).toEqual([{ kind: 'store', path: 'demo/gate.sh', exists: true }]);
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
    expect(await prepareScriptRefs(`bash ${inner}`, root)).toEqual([{ kind: 'project', path: inner, exists: false }]);

    const fromBranch = await adoptPrepareScripts({ run: `bash ${inner}` }, { root, project: 'demo', author: you, copy: { path: inner, copy: copies[1]! } });
    expect(readStoreFile(fromBranch.moved[0]!)?.toString()).toBe('echo from branch\n');
  });

  it('never takes another task’s copy on its own: a missing script stays missing until the user restores one', async () => {
    const root = project();
    const other = join(root, '.ai/cezar/worktrees/task-9/.ai/cezar/scripts');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'gate.sh'), 'echo other task\n');
    const adopted = await adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/gate.sh' }, { root, project: 'demo', author: you });
    expect(adopted.missing).toEqual(['.ai/cezar/scripts/gate.sh']);
    expect(readStoreFile('demo/gate.sh')).toBeUndefined();
  });

  it('applies a picked copy only to the script it was found for', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'b.sh'), 'echo b\n');
    const copy = { id: 'worktree:task-1', source: 'worktree' as const, ref: 'task-1', sha256: 'f'.repeat(64), size: 7, content: 'echo a\n' };
    const adopted = await adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/a.sh && bash .ai/cezar/scripts/b.sh' }, { root, project: 'demo', author: you, copy: { path: '.ai/cezar/scripts/a.sh', copy } });
    expect(adopted.prepare.run).toBe('bash "$CEZ_SCRIPTS_DIR/demo/a.sh" && bash "$CEZ_SCRIPTS_DIR/demo/b.sh"');
    expect(readStoreFile('demo/a.sh')?.toString()).toBe('echo a\n');
    expect(readStoreFile('demo/b.sh')?.toString()).toBe('echo b\n');
  });

  it('rewrites only words that are exactly the script path', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.sh'), 'echo a\n');
    const cases: Array<[string, string]> = [
      ['bash .ai/cezar/scripts/a.sh > .ai/cezar/scripts/a.sh.out', 'bash "$CEZ_SCRIPTS_DIR/demo/a.sh" > .ai/cezar/scripts/a.sh.out'],
      ['bash ".ai/cezar/scripts/a.sh"', 'bash "$CEZ_SCRIPTS_DIR/demo/a.sh"'],
      ['bash -c "bash .ai/cezar/scripts/a.sh"', 'bash -c "bash .ai/cezar/scripts/a.sh"'],
      ['FOO=.ai/cezar/scripts/a.sh cmd', 'FOO=.ai/cezar/scripts/a.sh cmd'],
      ['cat x > .ai/cezar/scripts/a.sh', 'cat x > .ai/cezar/scripts/a.sh'],
    ];
    for (const [run, expected] of cases) {
      expect((await adoptPrepareScripts({ run }, { root, project: 'demo', author: you })).prepare.run).toBe(expected);
    }
  });

  it('moves the sibling files a script loads, and refuses one that reaches outside its folder', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'main.sh'), 'source "$(dirname "$0")/lib.sh"\nhello\n');
    writeFileSync(join(dir, 'lib.sh'), 'hello() { echo hi; }\n');
    writeFileSync(join(dir, 'unrelated.sh'), 'echo no\n');
    const adopted = await adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/main.sh' }, { root, project: 'demo', author: you });
    expect(adopted.moved).toEqual(['demo/main.sh']);
    expect(readStoreFile('demo/lib.sh')?.toString()).toBe('hello() { echo hi; }\n');
    expect(readStoreFile('demo/unrelated.sh')).toBeUndefined();

    writeFileSync(join(dir, 'up.sh'), 'source "$(dirname "$0")/../shared/lib.sh"\n');
    await expect(adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/up.sh' }, { root, project: 'demo', author: you, strict: true })).rejects.toThrow(/up\.sh line 1 reaches above its own folder/);
  });

  it('takes a converter’s own worktree copy over the checkout, and never another task’s', async () => {
    const root = project();
    const inner = '.ai/cezar/scripts/gate.sh';
    mkdirSync(join(root, '.ai/cezar/scripts'), { recursive: true });
    writeFileSync(join(root, inner), 'echo stale\n');
    for (const [id, body] of [['conv-1', 'echo converter\n'], ['task-9', 'echo other\n']]) {
      mkdirSync(join(root, '.ai/cezar/worktrees', id!, '.ai/cezar/scripts'), { recursive: true });
      writeFileSync(join(root, '.ai/cezar/worktrees', id!, inner), body!);
    }
    const adopted = await adoptPrepareScripts({ run: `bash ${inner}` }, { root, project: 'demo', author: you, from: { runId: 'conv-1' } });
    expect(readStoreFile(adopted.moved[0]!)?.toString()).toBe('echo converter\n');
    expect(await converterScriptSource(root, inner, { runId: 'conv-2', branches: ['cez/none'] })).toBeUndefined();
  });

  it('reports a missing script with no copy and leaves the command alone', async () => {
    const root = project();
    const adopted = await adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/none.sh' }, { root, project: 'demo', author: you });
    expect(adopted).toEqual({ prepare: { run: 'bash .ai/cezar/scripts/none.sh' }, moved: [], moves: [], missing: ['.ai/cezar/scripts/none.sh'], notMoved: [] });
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

  it('refuses credentials in an address and hides them in what it shows', async () => {
    expect(await attachStoreRemote({ kind: 'remote', target: 'https://token123@example.com/demo/scripts.git' })).toMatchObject({ ok: false, error: expect.stringContaining('credentials') });
    expect(await attachStoreRemote({ kind: 'remote', target: 'ssh://user:secret@example.com/demo.git' })).toMatchObject({ ok: false });
    expect(scrubUrls('fatal: unable to access https://token123@example.com/x.git')).toBe('fatal: unable to access https://***@example.com/x.git');
  });

  it('refuses to run git when the store config would run a command', async () => {
    await writeStoreFile('demo/gate.sh', 'exit 0\n', you);
    const configPath = join(scriptsDir(), '.git', 'config');
    writeFileSync(configPath, `${readFileSync(configPath, 'utf8')}[core]\n\tfsmonitor = touch /tmp/never\n`);
    await expect(writeStoreFile('demo/gate.sh', 'exit 1\n', you)).rejects.toThrow(/core\.fsmonitor/);
  });

  it('refuses a key on the section header line, a config.worktree and any key off the allow-list', async () => {
    await writeStoreFile('demo/gate.sh', 'exit 0\n', you);
    const configPath = join(scriptsDir(), '.git', 'config');
    const clean = readFileSync(configPath, 'utf8');
    const refused = async (extra: string, pattern: RegExp) => {
      writeFileSync(configPath, clean + extra);
      await expect(writeStoreFile('demo/gate.sh', `echo ${Math.random()}\n`, you)).rejects.toThrow(pattern);
      writeFileSync(configPath, clean);
    };
    await refused('[credential] helper = !touch /tmp/never\n', /credential\.helper/);
    await refused('[diff]\n\texternal = touch /tmp/never\n', /diff\.external/);
    await refused('[core]\n\tworktree = /tmp\n', /core\.worktree/);
    await refused('[extensions]\n\tworktreeConfig = true\n', /extensions\.worktreeconfig/i);
    await refused('[remote "origin"]\n\turl = /tmp/elsewhere\n', /not the repository you attached/);
    writeFileSync(join(scriptsDir(), '.git', 'config.worktree'), '[core]\n\tfsmonitor = touch /tmp/never\n');
    await expect(writeStoreFile('demo/gate.sh', 'exit 2\n', you)).rejects.toThrow(/config\.worktree/);
    rmSync(join(scriptsDir(), '.git', 'config.worktree'));
    expect(await writeStoreFile('demo/gate.sh', 'exit 3\n', you)).toMatch(/^[0-9a-f]{40}$/);
  });

  it('refuses a commondir and pins the store’s git dir, so a filter elsewhere never runs', async () => {
    await writeStoreFile('demo/gate.sh', 'exit 0\n', you);
    const other = join(scratch, 'elsewhere');
    const marker = join(scratch, 'filter-ran');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'config'), `[filter "f"]\n\tclean = touch ${marker}; cat\n`);
    writeFileSync(join(scriptsDir(), '.gitattributes'), '* filter=f\n');
    writeFileSync(join(scriptsDir(), '.git', 'commondir'), other);
    await expect(writeStoreFile('demo/gate.sh', 'exit 1\n', you)).rejects.toThrow(/commondir/);
    expect(existsSync(marker)).toBe(false);
    rmSync(join(scriptsDir(), '.git', 'commondir'));
    expect(await writeStoreFile('demo/gate.sh', 'exit 2\n', you)).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(marker)).toBe(false);
  });

  it('keeps a store created with sha256 objects usable', async () => {
    const dir = scriptsDir();
    mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', '--object-format=sha256'], { cwd: dir });
    expect(await writeStoreFile('demo/gate.sh', 'exit 0\n', you)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('masks credentials in URLs but not a plain ssh user', () => {
    expect(scrubUrls('ssh://git@example.com/demo.git')).toBe('ssh://git@example.com/demo.git');
    expect(scrubUrls('ssh://user:secret@example.com/demo.git')).toBe('ssh://user:***@example.com/demo.git');
    expect(scrubUrls('https://token123@example.com/x.git')).toBe('https://***@example.com/x.git');
  });

  it('moves helpers from subfolders, pins them, and sees a change to one', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(join(dir, 'lib'), { recursive: true });
    writeFileSync(join(dir, 'main.sh'), 'DIR="$(cd "$(dirname "$0")" && pwd)"\nsource "$DIR/lib/util.sh"\nhello\n');
    writeFileSync(join(dir, 'lib', 'util.sh'), 'hello() { echo hi; }\n');
    const adopted = await adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/main.sh' }, { root, project: 'demo', author: you });
    expect(adopted.moves.map((m) => [m.from, m.to, m.of])).toEqual([
      ['.ai/cezar/scripts/main.sh', 'demo/main.sh', undefined],
      ['.ai/cezar/scripts/lib/util.sh', 'demo/lib/util.sh', 'demo/main.sh'],
    ]);
    const pinned = await pinPrepare(adopted.prepare, root);
    expect(pinned.pins!.map((p) => p.path).sort()).toEqual(['~scripts/demo/lib/util.sh', '~scripts/demo/main.sh']);
    await writeStoreFile('demo/lib/util.sh', 'hello() { echo changed; }\n', { kind: 'task', label: 'task demo' });
    expect(changedPin(pinned, root)).toMatchObject({ path: '~scripts/demo/lib/util.sh' });
  });

  it('carries a moved helper into the pins of an approved routine', async () => {
    const pinned = { run: 'bash x', pins: [{ path: '.ai/cezar/scripts/main.sh', sha256: 'a'.repeat(64) }] };
    const carried = carryScriptPins(pinned, [
      { from: '.ai/cezar/scripts/main.sh', to: 'demo/main.sh', sha256: 'b'.repeat(64) },
      { from: '.ai/cezar/scripts/lib.sh', to: 'demo/lib.sh', sha256: 'c'.repeat(64), of: 'demo/main.sh' },
    ]);
    expect(carried.pins).toEqual([{ path: '~scripts/demo/main.sh', sha256: 'a'.repeat(64) }, { path: '~scripts/demo/lib.sh', sha256: 'c'.repeat(64) }]);
  });

  it('refuses a script whose helper cannot be found, naming it', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'main.sh'), 'source "$(dirname "$0")/lib.sh"\nsource "$(dirname "$0")/lib/gone.sh"\n');
    writeFileSync(join(dir, 'lib.sh'), 'true\n');
    await expect(adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/main.sh' }, { root, project: 'demo', author: you, strict: true })).rejects.toThrow(/lib\/gone\.sh/);
    expect(readStoreFile('demo/main.sh')).toBeUndefined();
    const kept = await adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/main.sh' }, { root, project: 'demo', author: you });
    expect(kept.prepare.run).toBe('bash .ai/cezar/scripts/main.sh');
    expect(kept.notMoved).toEqual([{ path: '.ai/cezar/scripts/main.sh', reason: expect.stringContaining('lib/gone.sh') }]);
  });

  it('keeps a repo-root script in the project with the reason, and refuses it only on an explicit move', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'main.sh'), 'set -e\nROOT="$(cd "$(dirname "$0")/../.." && pwd)"\nsource "$ROOT/tools/x.sh"\n');
    writeFileSync(join(dir, 'plain.sh'), 'echo plain\n');
    const run = 'bash .ai/cezar/scripts/main.sh && bash .ai/cezar/scripts/plain.sh';
    const adopted = await adoptPrepareScripts({ run }, { root, project: 'demo', author: you });
    expect(adopted.prepare.run).toBe('bash .ai/cezar/scripts/main.sh && bash "$CEZ_SCRIPTS_DIR/demo/plain.sh"');
    expect(adopted.notMoved).toEqual([{ path: '.ai/cezar/scripts/main.sh', reason: expect.stringMatching(/main\.sh line 2 reaches above its own folder/) }]);
    expect((await prepareScriptRefs(adopted.prepare.run, root)).find((ref) => ref.kind === 'project')).toMatchObject({ notMoved: expect.stringContaining('line 2') });
    await expect(adoptPrepareScripts({ run }, { root, project: 'demo', author: you, strict: true })).rejects.toThrow(/main\.sh line 2/);
    expect(readStoreFile('demo/main.sh')).toBeUndefined();
  });

  it('keeps a script that loads a parent-folder file in the project on create, naming the line', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'up.sh'), 'set -e\nsource ../lib.sh\n');
    writeFileSync(join(dir, 'up.js'), "const x = require('../x');\n");
    const adopted = await adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/up.sh && node .ai/cezar/scripts/up.js' }, { root, project: 'demo', author: you });
    expect(adopted.prepare.run).toBe('bash .ai/cezar/scripts/up.sh && node .ai/cezar/scripts/up.js');
    expect(adopted.notMoved.map((n) => n.reason)).toEqual([expect.stringMatching(/up\.sh line 2 reaches above/), expect.stringMatching(/up\.js line 1 reaches above/)]);
    expect((await prepareScriptRefs(adopted.prepare.run, root)).map((ref) => ref.notMoved)).toEqual([expect.stringContaining('line 2'), expect.stringContaining('line 1')]);
  });

  it('reads only dirname of the script’s own path as its folder', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'out.sh'), 'source "$(dirname "$0")/lib.sh"\nTARGET="$1"\nOUT=$(dirname "$TARGET")\necho done > "$OUT/x"\n');
    writeFileSync(join(dir, 'lib.sh'), 'true\n');
    const adopted = await adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/out.sh build/report' }, { root, project: 'demo', author: you });
    expect(adopted.notMoved).toEqual([]);
    expect(readStoreFile('demo/lib.sh')?.toString()).toBe('true\n');
    expect(adopted.prepare.run).toBe('bash "$CEZ_SCRIPTS_DIR/demo/out.sh" build/report');
  });

  it('writes nothing when an explicit move refuses one of two scripts', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fine.sh'), 'echo fine\n');
    writeFileSync(join(dir, 'up.sh'), 'source ../lib.sh\n');
    await expect(adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/fine.sh && bash .ai/cezar/scripts/up.sh' }, { root, project: 'demo', author: you, strict: true })).rejects.toThrow(/up\.sh line 1/);
    expect(readStoreFile('demo/fine.sh')).toBeUndefined();
    expect(await storeHistory()).toEqual([]);
  });

  it('reads helpers outside the store when its config is refused', async () => {
    const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_SYSTEM };
    const global = join(scratch, 'global.gitconfig');
    const included = join(scratch, 'remote-only.gitconfig');
    writeFileSync(included, '[credential]\n\thelper = remote-only-helper\n');
    writeFileSync(global, `[includeIf "hasconfig:remote.*.url:https://example.com/**"]\n\tpath = ${included}\n`);
    process.env.GIT_CONFIG_GLOBAL = global;
    process.env.GIT_CONFIG_SYSTEM = join(scratch, 'no-system.gitconfig');
    try {
      await writeStoreFile('demo/gate.sh', 'exit 0\n', you);
      git(scriptsDir(), 'config', 'remote.other.url', 'https://example.com/sample/scripts.git');
      expect((await credentialHelpers()).map(([, value]) => value)).not.toContain('remote-only-helper');
    } finally {
      for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_SYSTEM', saved.system]] as const) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it('moves helpers loaded through dirname --, realpath and readlink -f', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(dir, { recursive: true });
    const forms = ['$(dirname -- "$0")', '$(dirname "$(realpath "$0")")', '$(dirname "$(readlink -f "$0")")'];
    for (const [i, form] of forms.entries()) {
      writeFileSync(join(dir, `main${i}.sh`), `HERE="${form}"\nsource "$HERE/lib${i}.sh"\n`);
      writeFileSync(join(dir, `lib${i}.sh`), `echo ${i}\n`);
    }
    writeFileSync(join(dir, 'gone.sh'), 'source "$(dirname -- "$0")/missing.sh"\n');
    const run = 'bash .ai/cezar/scripts/main0.sh && bash .ai/cezar/scripts/main1.sh && bash .ai/cezar/scripts/main2.sh && bash .ai/cezar/scripts/gone.sh';
    expect((await prepareScriptRefs(run, root)).map((ref) => ref.notMoved)).toEqual([undefined, undefined, undefined, expect.stringContaining('missing.sh')]);
    const adopted = await adoptPrepareScripts({ run }, { root, project: 'demo', author: you });
    expect(adopted.moves.filter((m) => m.of).map((m) => m.to).sort()).toEqual(['demo/lib0.sh', 'demo/lib1.sh', 'demo/lib2.sh']);
    expect(adopted.notMoved.map((n) => n.path)).toEqual(['.ai/cezar/scripts/gone.sh']);
  });

  it('agrees with the move: a dot argument is no source, and the 20-file cap shows on the card', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(join(dir, 'lib'), { recursive: true });
    writeFileSync(join(dir, 'copy.sh'), 'ls . ..\ncp -r . ../out\n');
    writeFileSync(join(dir, 'many.sh'), Array.from({ length: 21 }, (_, i) => `source "$(dirname "$0")/lib/h${i}.sh"`).join('\n') + '\n');
    for (let i = 0; i < 21; i++) writeFileSync(join(dir, 'lib', `h${i}.sh`), `echo ${i}\n`);
    const run = 'bash .ai/cezar/scripts/copy.sh && bash .ai/cezar/scripts/many.sh';
    const card = (await prepareScriptRefs(run, root)).map((ref) => ref.notMoved);
    const adopted = await adoptPrepareScripts({ run }, { root, project: 'demo', author: you });
    expect(card).toEqual([undefined, expect.stringContaining('more than 20 files')]);
    expect(adopted.moved).toEqual(['demo/copy.sh']);
    expect(adopted.notMoved).toEqual([{ path: '.ai/cezar/scripts/many.sh', reason: card[1] }]);
  });

  it('leaves the store as it was when writing one of the moved files fails', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.sh'), 'echo a\n');
    writeFileSync(join(dir, 'b.sh'), 'echo b\n');
    await writeStoreFile('other/keep.sh', 'echo keep\n', you);
    mkdirSync(join(scriptsDir(), 'demo', 'b.sh'), { recursive: true });
    await expect(adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/a.sh && bash .ai/cezar/scripts/b.sh' }, { root, project: 'demo', author: you })).rejects.toThrow();
    expect(readStoreFile('demo/a.sh')).toBeUndefined();
    expect((await storeHistory()).map((c) => c.message)).toEqual(['Add keep.sh']);
  });

  it('reads credential helpers again when the attached-remote record changes', async () => {
    const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_SYSTEM };
    const global = join(scratch, 'global.gitconfig');
    const included = join(scratch, 'remote-only.gitconfig');
    writeFileSync(included, '[credential]\n\thelper = remote-only-helper\n');
    writeFileSync(global, `[includeIf "hasconfig:remote.*.url:https://example.com/**"]\n\tpath = ${included}\n`);
    process.env.GIT_CONFIG_GLOBAL = global;
    process.env.GIT_CONFIG_SYSTEM = join(scratch, 'no-system.gitconfig');
    try {
      await writeStoreFile('demo/gate.sh', 'exit 0\n', you);
      const record = join(dirname(scriptsDir()), 'scripts-remote.json');
      writeFileSync(record, JSON.stringify({ url: 'https://example.com/sample/scripts.git' }));
      git(scriptsDir(), 'config', 'remote.origin.url', 'https://example.com/sample/scripts.git');
      expect((await credentialHelpers()).map(([, value]) => value)).toContain('remote-only-helper');
      // Only the record changes: the store's config no longer matches what was attached.
      writeFileSync(record, JSON.stringify({ url: 'https://example.com/another/scripts-repository.git' }));
      expect((await credentialHelpers()).map(([, value]) => value)).not.toContain('remote-only-helper');
    } finally {
      for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_SYSTEM', saved.system]] as const) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it('pauses a routine whose stored script loads more helpers than the cap', async () => {
    const root = project();
    const lines = Array.from({ length: 21 }, (_, i) => `source "$(dirname "$0")/lib/h${i}.sh"`);
    await writeStoreFiles([{ path: 'demo/main.sh', content: `${lines.join('\n')}\n` }, ...Array.from({ length: 21 }, (_, i) => ({ path: `demo/lib/h${i}.sh`, content: `h${i}\n` }))], you, 'Add helpers');
    const pinned = { run: 'bash "$CEZ_SCRIPTS_DIR/demo/main.sh"' };
    expect(storeHelpers('demo/main.sh')).toHaveLength(21);
    const approved = { ...pinned, pins: [{ path: '~scripts/demo/main.sh', sha256: sha256(readStoreFile('demo/main.sh')!) }, ...storeHelpers('demo/main.sh').slice(0, 20).map((path) => ({ path: `~scripts/${path}`, sha256: sha256(readStoreFile(path)!) }))] };
    expect(changedPin(approved, root)).toMatchObject({ path: expect.stringMatching(/^~scripts\/demo\/lib\/h\d+\.sh$/), currentSha256: expect.any(String) });
    expect(changedPin(approved, root)?.approvedSha256).toBeUndefined();
  });

  it('matches includeIf hasconfig on the store’s remote when it reads credential helpers', async () => {
    const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_SYSTEM };
    const global = join(scratch, 'global.gitconfig');
    const included = join(scratch, 'remote-only.gitconfig');
    writeFileSync(included, '[credential]\n\thelper = remote-only-helper\n');
    writeFileSync(global, `[includeIf "hasconfig:remote.*.url:https://example.com/**"]\n\tpath = ${included}\n`);
    process.env.GIT_CONFIG_GLOBAL = global;
    process.env.GIT_CONFIG_SYSTEM = join(scratch, 'no-system.gitconfig');
    try {
      await writeStoreFile('demo/gate.sh', 'exit 0\n', you);
      expect((await credentialHelpers()).map(([, value]) => value)).not.toContain('remote-only-helper');
      // As attaching does: the remote, and the record of what the user attached.
      writeFileSync(join(dirname(scriptsDir()), 'scripts-remote.json'), JSON.stringify({ url: 'https://example.com/sample/scripts.git' }));
      git(scriptsDir(), 'config', 'remote.origin.url', 'https://example.com/sample/scripts.git');
      expect((await credentialHelpers()).map(([, value]) => value)).toContain('remote-only-helper');
    } finally {
      for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_SYSTEM', saved.system]] as const) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it('moves and pins helpers a script reaches by a glob or through the scripts folder', async () => {
    const root = project();
    const dir = join(root, '.ai/cezar/scripts');
    mkdirSync(join(dir, 'lib'), { recursive: true });
    writeFileSync(join(dir, 'main.sh'), 'DIR="$(dirname "$0")"\nfor f in "$DIR"/lib/*.sh; do source "$f"; done\n');
    writeFileSync(join(dir, 'lib', 'a.sh'), 'a() { :; }\n');
    writeFileSync(join(dir, 'lib', 'b.sh'), 'b() { :; }\n');
    const adopted = await adoptPrepareScripts({ run: 'bash .ai/cezar/scripts/main.sh' }, { root, project: 'demo', author: you });
    expect(adopted.moves.map((m) => m.to).sort()).toEqual(['demo/lib/a.sh', 'demo/lib/b.sh', 'demo/main.sh']);
    await writeStoreFile('other/shared.sh', 'echo shared\n', you);
    await writeStoreFile('demo/main.sh', `${readStoreFile('demo/main.sh')}bash "$CEZ_SCRIPTS_DIR/other/shared.sh"\n`, you);
    expect(storeHelpers('demo/main.sh').sort()).toEqual(['demo/lib/a.sh', 'demo/lib/b.sh', 'other/shared.sh']);
    const pinned = await pinPrepare(adopted.prepare, root);
    await writeStoreFile('other/shared.sh', 'echo changed\n', { kind: 'task', label: 'task demo' });
    expect(changedPin(pinned, root)).toMatchObject({ path: '~scripts/other/shared.sh' });
    const files = await prepareFilesNow(pinned, root);
    expect(files.find((file) => file.path === '~scripts/other/shared.sh')).toMatchObject({ changed: true });
    expect(files.map((file) => file.path)).toContain('~scripts/demo/lib/b.sh');
  });

  it('re-adds system, URL-scoped and included credential helpers, and sees a config change', async () => {
    const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_SYSTEM };
    const global = join(scratch, 'global.gitconfig');
    const system = join(scratch, 'system.gitconfig');
    const included = join(scratch, 'included.gitconfig');
    writeFileSync(system, '[credential]\n\thelper = sys-helper\n');
    writeFileSync(included, '[credential]\n\thelper = included-helper\n');
    writeFileSync(global, `[credential "https://example.com"]\n\thelper =\n\thelper = !scoped-helper\n[include]\n\tpath = ${included}\n`);
    process.env.GIT_CONFIG_GLOBAL = global;
    process.env.GIT_CONFIG_SYSTEM = system;
    try {
      const helpers = await credentialHelpers();
      expect(helpers).toEqual(expect.arrayContaining([
        ['credential.helper', 'sys-helper'],
        ['credential.https://example.com.helper', ''],
        ['credential.https://example.com.helper', '!scoped-helper'],
        ['credential.helper', 'included-helper'],
      ]));
      const order = helpers.map(([, value]) => value);
      expect(order.indexOf('sys-helper')).toBeLessThan(order.indexOf('!scoped-helper'));
      writeFileSync(included, '[credential]\n\thelper = newer-helper\n');
      expect((await credentialHelpers()).map(([, value]) => value)).toContain('newer-helper');
    } finally {
      for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_SYSTEM', saved.system]] as const) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it('refuses a folder that is not a repository and an option-like address', async () => {
    expect(await attachStoreRemote({ kind: 'local', target: scratch })).toMatchObject({ ok: false });
    expect(await attachStoreRemote({ kind: 'remote', target: '--upload-pack=x' })).toMatchObject({ ok: false });
    expect(readFileSync(join(scriptsDir(), '.git', 'config'), 'utf8')).not.toContain('[remote');
  });
});
