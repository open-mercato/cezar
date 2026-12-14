import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunSpec } from '../core/agent-runner.ts';
import { RunStore } from '../runs/store.ts';
import { RunManager } from './run.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

const agent = vi.hoisted(() => ({ specs: [] as AgentRunSpec[], sent: [] as unknown[] }));

vi.mock('../core/runner-factory.ts', () => ({
  createRunner: () => ({
    backend: 'claude' as const,
    run: async () => ({ text: '', toolCalls: [], tokensUsed: 0 }),
    startSession: (spec: AgentRunSpec) => {
      agent.specs.push(spec);
      const afterCheck = agent.specs.length === 2;
      return {
        result: Promise.resolve({ text: 'ok', toolCalls: [], tokensUsed: 0 }),
        sendMessage: (blocks: unknown) => {
          if (!afterCheck) return false;
          agent.sent.push(blocks);
          return true;
        },
        end: () => {},
        interrupt: () => {},
        open: afterCheck,
      };
    },
    interrupt: async () => {},
  }),
}));

describe('a message sent while a check step runs (#1487)', { timeout: 30_000 }, () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager | undefined;
  let release: string;

  beforeEach(async () => {
    agent.specs.length = 0;
    agent.sent.length = 0;
    repoRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cez-check-message-')));
    release = join(repoRoot, 'release');
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    writeFileSync(release, '');
    manager?.dispose();
    manager = undefined;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('accepts it, shows it in the thread and hands it to the next agent step', async () => {
    const wait = `node -e "const f=require('fs');const t=setInterval(()=>{if(f.existsSync(process.argv[1])){clearInterval(t)}},50)" ${JSON.stringify(release)}`;
    const record = manager!.startRun(
      {
        name: 'gated',
        source: 'file',
        steps: [
          { id: 'a', name: 'A', prompt: '{{task}}' },
          { id: 'gate', name: 'Gate', command: wait },
          { id: 'b', name: 'B', prompt: 'next' },
        ],
      },
      { task: 'go', runner: 'claude' },
    );
    const status = () => store.getRun(record.id)?.steps.find((s) => s.id === 'gate')?.status;
    await expect.poll(status, { timeout: 15_000 }).toBe('running');

    const content = [{ type: 'text' as const, text: "don't touch module X" }];
    expect(manager!.sendMessage(record.id, content)).toBe(false);
    expect(manager!.deferMessage(record.id, content, { userReply: true })).toBe(true);
    expect(existsSync(release)).toBe(false);
    expect(store.readEvents(record.id).map((e) => String(e.message))).toContain(
      "message held while “Gate” runs, the agent gets it afterwards: don't touch module X",
    );

    writeFileSync(release, '');
    await expect.poll(() => agent.sent.length, { timeout: 15_000 }).toBe(1);
    expect(JSON.stringify(agent.sent[0])).toContain("don't touch module X");
  });
});
