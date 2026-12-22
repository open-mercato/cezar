import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { RunManager } from './run.ts';
import { computeCheckReuseKey } from './check-reuse.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' });

/** Opt-in reuse of a check step's own PASS within one task (#3027). */
describe('check step reuse', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: InstanceType<typeof RunManager>;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-check-reuse-'));
    git(repoRoot, 'init', '-q');
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    git(repoRoot, 'add', '-A');
    git(repoRoot, 'commit', '-qm', 'init');
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });
  afterEach(() => {
    manager.dispose();
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  type Step = { id: string; command: string; reuse?: object };
  type Internals = {
    runCheckStep(runId: string, state: object, step: Step, emit: (e: { type: string; message?: string; reused?: boolean }) => void): Promise<{ ok: boolean; output: string; exitCode: number }>;
  };
  const runs = () => join(repoRoot, '.runs');
  const count = () => (existsSync(runs()) ? readFileSync(runs(), 'utf8').split('\n').filter(Boolean).length : 0);

  const harness = () => {
    const r = store.createRun({ title: 't', workflow: 'w', task: 'x', steps: [{ id: 'verify', name: 'Verify', kind: 'check' }] });
    const state = { cwd: repoRoot };
    const check = async (step: Partial<Step> & { command?: string }) => {
      const notes: string[] = [];
      const events: { reused?: boolean }[] = [];
      const result = await (manager as unknown as Internals).runCheckStep(r.id, state, { id: 'verify', command: `echo x >> ${runs()}`, ...step }, (e) => {
        if (e.type === 'note' && e.message) notes.push(e.message);
        if (e.type === 'check-output') events.push(e);
      });
      return { ...result, notes, events };
    };
    return { check };
  };

  it('without `reuse` every run executes the command', async () => {
    const { check } = harness();
    await check({});
    await check({});
    expect(count()).toBe(2);
  }, 30_000);

  it('reuses a pass on identical inputs and says so, with the key', async () => {
    const { check } = harness();
    const reuse = { reuse: {} };
    // The check writes outside the tree (`.runs` is ignored), so the pre-run tree is stable.
    writeFileSync(join(repoRoot, '.gitignore'), '.runs\n');
    git(repoRoot, 'add', '-A');
    git(repoRoot, 'commit', '-qm', 'ignore');
    const first = await check(reuse);
    const second = await check(reuse);
    expect(first.ok && second.ok).toBe(true);
    expect(count()).toBe(1);
    const reuseNote = second.notes.find((n) => n.startsWith('check reuse: skipped re-running'));
    expect(reuseNote).toMatch(/key [0-9a-f]{64}/);
    expect(reuseNote).toContain('step "verify"');
    expect(second.events[0]?.reused).toBe(true);
    expect(first.events[0]?.reused).toBeUndefined();
  }, 30_000);

  it('re-runs when a file changes, including an untracked one', async () => {
    writeFileSync(join(repoRoot, '.gitignore'), '.runs\n');
    git(repoRoot, 'add', '-A');
    git(repoRoot, 'commit', '-qm', 'ignore');
    const { check } = harness();
    const reuse = { reuse: {} };
    await check(reuse);
    writeFileSync(join(repoRoot, 'a.txt'), 'two\n');
    await check(reuse);
    expect(count()).toBe(2);
    writeFileSync(join(repoRoot, 'new.txt'), 'untracked\n');
    await check(reuse);
    expect(count()).toBe(3);
    await check(reuse);
    expect(count()).toBe(3);
  }, 30_000);

  it('re-runs when the command changes', async () => {
    writeFileSync(join(repoRoot, '.gitignore'), '.runs\n');
    git(repoRoot, 'add', '-A');
    git(repoRoot, 'commit', '-qm', 'ignore');
    const { check } = harness();
    await check({ reuse: {} });
    await check({ reuse: {}, command: `echo y >> ${runs()}` });
    expect(count()).toBe(2);
  }, 30_000);

  it('never reuses a failure', async () => {
    writeFileSync(join(repoRoot, '.gitignore'), '.runs\n');
    git(repoRoot, 'add', '-A');
    git(repoRoot, 'commit', '-qm', 'ignore');
    const { check } = harness();
    const command = `echo x >> ${runs()}; exit 1`;
    expect((await check({ reuse: {}, command })).ok).toBe(false);
    expect((await check({ reuse: {}, command })).ok).toBe(false);
    expect(count()).toBe(2);
  }, 30_000);

  it('re-runs when a declared input or fingerprint changes, and when one cannot be read', async () => {
    writeFileSync(join(repoRoot, '.gitignore'), '.runs\nlock.json\nver\n');
    git(repoRoot, 'add', '-A');
    git(repoRoot, 'commit', '-qm', 'ignore');
    writeFileSync(join(repoRoot, 'lock.json'), '1');
    writeFileSync(join(repoRoot, 'ver'), 'v1');
    const { check } = harness();
    const reuse = { reuse: { inputs: ['lock.json'], fingerprint: 'cat ver' } };
    await check(reuse);
    await check(reuse);
    expect(count()).toBe(1);
    writeFileSync(join(repoRoot, 'lock.json'), '2');
    await check(reuse);
    expect(count()).toBe(2);
    writeFileSync(join(repoRoot, 'ver'), 'v2');
    await check(reuse);
    expect(count()).toBe(3);
    rmSync(join(repoRoot, 'lock.json'));
    await check(reuse);
    await check(reuse);
    expect(count()).toBe(5);
  }, 30_000);

  it('computes no key for an outside path, a failing fingerprint or a non-repo directory', async () => {
    const base = { cwd: repoRoot, command: 'x', declaredCommand: 'x', spec: {} };
    expect(await computeCheckReuseKey(base)).toMatch(/^[0-9a-f]{64}$/);
    expect(await computeCheckReuseKey({ ...base, spec: { inputs: ['../x'] } })).toBeNull();
    expect(await computeCheckReuseKey({ ...base, spec: { inputs: ['/etc/passwd'] } })).toBeNull();
    expect(await computeCheckReuseKey({ ...base, spec: { fingerprint: 'exit 3' } })).toBeNull();
    const plain = mkdtempSync(join(tmpdir(), 'cez-noreuse-'));
    try {
      mkdirSync(join(plain, 'd'));
      expect(await computeCheckReuseKey({ ...base, cwd: plain })).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});
