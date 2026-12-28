import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Records every `gh` argv; `answer` is its stdout, or null for a failed spawn. */
const gh = vi.hoisted(() => ({ calls: [] as string[], answer: null as string | null }));
vi.mock('node:child_process', async (importOriginal) => {
  const { promisify } = await import('node:util');
  const execFile = (file: string, args: string[], _opts: unknown, done: (error: Error | null, stdout: string, stderr: string) => void) => {
    if (file !== 'gh') return done(new Error('not a repository'), '', '');
    gh.calls.push(args.join(' '));
    return gh.answer === null ? done(new Error('gh: HTTP 500'), '', 'gh: HTTP 500') : done(null, gh.answer, '');
  };
  // Real `execFile` promisifies to `{ stdout, stderr }`; a plain function would not.
  Object.assign(execFile, {
    [promisify.custom]: (file: string, args: string[], opts: unknown) =>
      new Promise((resolve, reject) => execFile(file, args, opts, (error, stdout, stderr) => (error ? reject(error) : resolve({ stdout, stderr })))),
  });
  return { ...await importOriginal<typeof import('node:child_process')>(), execFile };
});

import { forgeTasks } from './index.ts';

const HEAD = 'a'.repeat(40);

describe('forgeTasks', () => {
  const dryRun = process.env.CEZ_DRY_RUN;
  beforeEach(() => {
    delete process.env.CEZ_DRY_RUN;
    gh.calls.length = 0;
    gh.answer = null;
  });
  afterEach(() => {
    if (dryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = dryRun;
  });

  it('sends a comment to the kind it names', async () => {
    const forge = forgeTasks('/repo/tasks');
    await forge.comment('pr', 7, 'hello');
    await forge.comment('issue', 8, 'hello');
    expect(gh.calls).toEqual(['pr comment 7 --body hello', 'issue comment 8 --body hello']);
  });

  it('marks ready before editing labels and reviewers', async () => {
    gh.answer = '';
    expect(await forgeTasks('/repo/tasks').updatePR(7, { ready: true, addLabels: ['bug'], reviewers: ['reviewer'] })).toEqual({ ok: true });
    expect(gh.calls).toEqual(['pr ready 7', 'pr edit 7 --add-label bug --add-reviewer reviewer']);
  });

  it('answers "cannot tell", never a verdict, when gh fails', async () => {
    const forge = forgeTasks('/repo/tasks');
    expect(await forge.branchHasOpenPr('cez/example')).toBeNull();
    expect(await forge.prEndState(7)).toBeNull();
    expect(await forge.prWatchView(7)).toBeNull();
    expect(await forge.prWatchFingerprint(7)).toBeNull();
    expect(await forge.prHeadChecks(7, HEAD)).toEqual({ kind: 'unavailable' });
  });

  it('knows whether a branch still has an open PR', async () => {
    const forge = forgeTasks('/repo/tasks');
    gh.answer = '[{"number":7}]';
    expect(await forge.branchHasOpenPr('cez/example')).toBe(true);
    gh.answer = '[]';
    expect(await forge.branchHasOpenPr('cez/example')).toBe(false);
    expect(gh.calls[0]).toBe('pr list --head cez/example --state open --json number --limit 1');
    // An option-like branch never reaches gh.
    expect(await forge.branchHasOpenPr('--web')).toBeNull();
    expect(gh.calls).toHaveLength(2);
  });

  it('names the ref GitHub keeps for a PR head', () => {
    expect(forgeTasks('/repo/tasks').prHeadRef(7)).toBe('refs/pull/7/head');
  });
});
