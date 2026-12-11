import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { RunManager, type RefKindProbe } from './run.ts';
import type { WorkflowDef } from './types.ts';

/**
 * #2587: the kind of a bare `#N` comes from the forge, never from the namer's guess. The dry-run
 * namer (mock-claude) always answers `pr: <number>`, so without the fix every case below stores
 * `prNumber` whatever the forge says. CEZ_AUTONAME=1 forces the namer under CEZ_DRY_RUN.
 */

const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
// No skill on the step, so `refineTaskRefs` leaves `#671` ambiguous.
const CHECK_ONLY: WorkflowDef = {
  name: 'check-only',
  source: 'built-in',
  steps: [{ id: 'check', command: 'node -e "process.exit(0)"' }],
};

const roots: string[] = [];
const savedEnv: Record<string, string | undefined> = {};

function fixtureRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'cez-ref-kind-'));
  roots.push(root);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', [...GIT_ID, 'commit', '--allow-empty', '-q', '-m', 'base'], { cwd: root });
  return root;
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

beforeEach(() => {
  for (const key of ['CEZ_DRY_RUN', 'CEZ_AUTONAME']) savedEnv[key] = process.env[key];
  process.env.CEZ_DRY_RUN = '1';
  process.env.CEZ_AUTONAME = '1';
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

/** Start `#671`, wait for both the namer's title and the forge answer, return the record. */
async function startAmbiguous(probe: RefKindProbe) {
  const root = fixtureRepo();
  const store = RunStore.open(join(root, '.ai/cezar'));
  let answered = false;
  const refKindProbe = vi.fn<RefKindProbe>(async (...args) => {
    try {
      return await probe(...args);
    } finally {
      answered = true;
    }
  });
  const manager = new RunManager(store, root, { refKindProbe });
  try {
    const record = manager.startRun(CHECK_ONLY, { task: '#671' });
    await waitFor(() => store.getRun(record.id)?.titleSummary === '671: implementing cr fixes', 'the namer title');
    await waitFor(() => answered, 'the forge answer');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(refKindProbe).toHaveBeenCalledWith(root, 671);
    return store.getRun(record.id);
  } finally {
    manager.dispose();
    store.flush();
  }
}

describe('the kind of an ambiguous task number (#2587)', () => {
  it('stores issueNumber when the forge says the number is an issue, whatever the namer guessed', async () => {
    const run = await startAmbiguous(async () => 'issue');
    expect(run?.issueNumber).toBe(671);
    expect(run?.prNumber).toBeUndefined();
  }, 30_000);

  it('stores prNumber when the forge says the number is a pull request', async () => {
    const run = await startAmbiguous(async () => 'pr');
    expect(run?.prNumber).toBe(671);
    expect(run?.issueNumber).toBeUndefined();
  }, 30_000);

  it('stores no kind when the forge cannot tell, and the title still leads with the number', async () => {
    const run = await startAmbiguous(async () => undefined);
    expect(run?.prNumber).toBeUndefined();
    expect(run?.issueNumber).toBeUndefined();
    expect(run?.titleSummary).toBe('671: implementing cr fixes');
  }, 30_000);

  it('asks the forge again when a queued prompt is edited to a bare number', async () => {
    const root = fixtureRepo();
    const store = RunStore.open(join(root, '.ai/cezar'));
    const refKindProbe = vi.fn<RefKindProbe>(async () => 'issue');
    const manager = new RunManager(store, root, { refKindProbe });
    try {
      const record = store.createRun({ title: 't', workflow: 'quick-task', task: 'tidy the docs', steps: [] });
      store.updateRun(record.id, { status: 'queued' });
      // What `startRun` leaves for a run the scheduler has not picked up yet.
      (manager as unknown as { pendingJobs: Map<string, unknown> }).pendingJobs.set(record.id, {
        workflow: CHECK_ONLY,
        input: { task: 'tidy the docs' },
      });

      expect(manager.editTask(record.id, '#88')).toBe(true);
      await waitFor(() => store.getRun(record.id)?.issueNumber === 88, 'the forge answer');
      expect(refKindProbe).toHaveBeenCalledWith(root, 88);
      expect(store.getRun(record.id)?.prNumber).toBeUndefined();
    } finally {
      manager.dispose();
      store.flush();
    }
  }, 30_000);
});
